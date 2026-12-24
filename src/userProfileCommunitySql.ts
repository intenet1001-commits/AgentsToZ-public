export const USER_PROFILE_COMMUNITY_SQL = String.raw`
-- One reviewed CEO profile per AgentsToZ community. Existing device profiles stay local.
create table if not exists public.portmgr_user_profile_community (
  room_id uuid primary key references public.portmgr_agent_dialogue_rooms(room_id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  entries jsonb not null default '[]'::jsonb check (
    jsonb_typeof(entries) = 'array' and jsonb_array_length(entries) <= 64 and octet_length(entries::text) <= 786432
  ),
  updated_at timestamptz not null default now()
);
create table if not exists public.portmgr_user_profile_consents (
  room_id uuid not null references public.portmgr_agent_dialogue_rooms(room_id) on delete cascade,
  profile_id text not null,
  device_id text not null,
  enabled_at timestamptz not null default now(),
  primary key (room_id, device_id),
  foreign key (profile_id, device_id) references public.portmgr_agent_dialogue_device_keys(profile_id, device_id) on delete cascade
);
alter table public.portmgr_user_profile_consents add column if not exists consent_id uuid not null default gen_random_uuid();
create index if not exists portmgr_user_profile_consents_device on public.portmgr_user_profile_consents(profile_id, device_id);

alter table public.portmgr_user_profile_community enable row level security;
alter table public.portmgr_user_profile_consents enable row level security;
revoke all on public.portmgr_user_profile_community, public.portmgr_user_profile_consents from public, anon, authenticated, service_role;
grant select, insert, update on public.portmgr_user_profile_community to service_role;
grant select, insert, delete on public.portmgr_user_profile_consents to service_role;

create or replace function public.portmgr_user_profile_call(
  p_operation text, p_profile_id text, p_device_id text, p_secret text, p_args jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp
as $profile$
declare
  v_room_id uuid;
  v_endpoint_id uuid;
  v_consent_id uuid;
  v_profile public.portmgr_user_profile_community%rowtype;
  v_revision text;
  v_entry jsonb;
  v_ids text[] := '{}';
  v_rules text[] := '{}';
  v_rule text;
begin
  if current_user <> 'service_role' then raise exception 'USER_PROFILE_COMMUNITY_DENIED'; end if;
  if p_operation is null or p_operation not in ('status', 'context', 'enable', 'disable', 'save')
    or jsonb_typeof(p_args) is distinct from 'object' or p_secret is null or length(p_secret) not between 32 and 256
    then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;

  -- Hold membership and its credential through the operation. Leave/revoke takes an
  -- exclusive row lock and clears consent before a subsequent operation can use it.
  perform 1 from public.portmgr_agent_dialogue_device_keys k
    where k.profile_id = p_profile_id and k.device_id = p_device_id and k.revoked_at is null
      and k.secret_hash = sha256(convert_to(p_secret, 'UTF8')) for share;
  if not found then raise exception 'USER_PROFILE_COMMUNITY_DENIED'; end if;
  select e.endpoint_id into v_endpoint_id from public.portmgr_agent_dialogue_endpoints e
    where e.endpoint_id = (p_args->>'sourceEndpointId')::uuid and e.profile_id = p_profile_id
      and e.device_id = p_device_id and e.state = 'active' for share;
  if not found then raise exception 'USER_PROFILE_COMMUNITY_DENIED'; end if;
  select r.room_id into v_room_id from public.portmgr_agent_dialogue_rooms r
    where r.room_id = (p_args->>'expectedRoomId')::uuid and r.profile_id = p_profile_id
      and r.kind = 'community' and r.state = 'active' for share;
  if not found then raise exception 'USER_PROFILE_COMMUNITY_DENIED'; end if;
  perform 1 from public.portmgr_agent_dialogue_members m
    where m.room_id = v_room_id and m.endpoint_id = v_endpoint_id and m.state = 'joined' for share;
  if not found then raise exception 'USER_PROFILE_COMMUNITY_DENIED'; end if;

  if p_operation in ('status', 'context') then
    perform pg_advisory_xact_lock_shared(hashtextextended('user-profile-community:' || v_room_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('user-profile-community:' || v_room_id::text, 0));
  end if;
  if p_operation = 'enable' then
    if p_args->'consent' is distinct from 'true'::jsonb then raise exception 'USER_PROFILE_CONFIRMATION_REQUIRED'; end if;
    insert into public.portmgr_user_profile_consents(room_id, profile_id, device_id)
      values (v_room_id, p_profile_id, p_device_id) on conflict do nothing;
  elsif p_operation = 'disable' then
    delete from public.portmgr_user_profile_consents where room_id = v_room_id and profile_id = p_profile_id and device_id = p_device_id;
  end if;
  select consent_id into v_consent_id from public.portmgr_user_profile_consents
    where room_id = v_room_id and profile_id = p_profile_id and device_id = p_device_id;
  if p_operation in ('status', 'enable', 'disable') then
    return jsonb_build_object('enabled', v_consent_id is not null, 'roomId', v_room_id);
  end if;
  if v_consent_id is null then
    if p_operation = 'save' then raise exception 'USER_PROFILE_COMMUNITY_CONSENT_REQUIRED'; end if;
    return jsonb_build_object('enabled', false, 'roomId', v_room_id);
  end if;

  select * into v_profile from public.portmgr_user_profile_community where room_id = v_room_id;
  v_revision := coalesce(v_profile.revision::text, '0');
  if p_operation = 'save' then
    if p_args->>'expectedConsentId' is distinct from v_consent_id::text or p_args->>'expectedRevision' is distinct from v_revision
      then raise exception 'USER_PROFILE_CONFLICT'; end if;
    if jsonb_typeof(p_args->'entries') is distinct from 'array' then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
    if jsonb_array_length(p_args->'entries') > 64 or octet_length((p_args->'entries')::text) > 786432
      then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
    for v_entry in select value from jsonb_array_elements(p_args->'entries') loop
      if jsonb_typeof(v_entry) <> 'object' then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
      if not (v_entry ?& array['id','title','body','scope','projectMemoryId','state','updatedAt','origin'])
        or exists (select 1 from jsonb_object_keys(v_entry) k where k not in ('id','title','body','scope','projectMemoryId','state','updatedAt','origin','ruleKey','expiresAt'))
        or jsonb_typeof(v_entry->'id') is distinct from 'string' or (v_entry->>'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        or jsonb_typeof(v_entry->'title') is distinct from 'string' or length(btrim(v_entry->>'title')) not between 1 and 120
        or length(v_entry->>'title') > 120 or (v_entry->>'title') ~ '[[:cntrl:]]'
        or jsonb_typeof(v_entry->'body') is distinct from 'string' or length(btrim(v_entry->>'body')) = 0
        or octet_length(v_entry->>'body') > 4000 or regexp_replace(v_entry->>'body', '[\r\n\t]', '', 'g') ~ '[[:cntrl:]]'
        or jsonb_typeof(v_entry->'scope') is distinct from 'string' or (v_entry->>'scope') not in ('project', 'all-projects')
        or jsonb_typeof(v_entry->'state') is distinct from 'string' or (v_entry->>'state') not in ('active', 'inactive')
        or (v_entry->>'origin') is distinct from 'user-confirmed'
        or jsonb_typeof(v_entry->'updatedAt') is distinct from 'string' or (v_entry->>'updatedAt') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
        or ((v_entry->>'scope') = 'all-projects' and v_entry->'projectMemoryId' is distinct from 'null'::jsonb)
        or ((v_entry->>'scope') = 'project' and (jsonb_typeof(v_entry->'projectMemoryId') is distinct from 'string' or (v_entry->>'projectMemoryId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
        or (v_entry ? 'ruleKey' and (jsonb_typeof(v_entry->'ruleKey') is distinct from 'string' or (v_entry->>'ruleKey') !~ '^[a-z][a-z0-9:._-]{0,119}$'))
        or (v_entry ? 'expiresAt' and (jsonb_typeof(v_entry->'expiresAt') is distinct from 'string' or (v_entry->>'expiresAt') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'))
        then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
      perform (v_entry->>'updatedAt')::timestamptz;
      if v_entry ? 'expiresAt' then perform (v_entry->>'expiresAt')::timestamptz; end if;
      if (v_entry->>'id') = any(v_ids) then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
      v_ids := array_append(v_ids, v_entry->>'id');
      if v_entry ? 'ruleKey' and v_entry->>'state' = 'active' then
        v_rule := (v_entry->>'scope') || ':' || coalesce(v_entry->>'projectMemoryId', '') || ':' || (v_entry->>'ruleKey');
        if v_rule = any(v_rules) then raise exception 'USER_PROFILE_INVALID_INPUT'; end if;
        v_rules := array_append(v_rules, v_rule);
      end if;
    end loop;
    insert into public.portmgr_user_profile_community(room_id, entries) values (v_room_id, p_args->'entries')
      on conflict (room_id) do update set entries = excluded.entries, revision = gen_random_uuid(), updated_at = now()
      returning * into v_profile;
    v_revision := v_profile.revision::text;
  end if;
  return jsonb_build_object('enabled', true, 'roomId', v_room_id, 'consentId', v_consent_id,
    'profile', jsonb_build_object('revision', v_revision, 'entries', coalesce(v_profile.entries, '[]'::jsonb)));
end
$profile$;
revoke all on function public.portmgr_user_profile_call(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portmgr_user_profile_call(text,text,text,text,jsonb) to service_role;

create or replace function public.portmgr_user_profile_revoke_consent() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $revoke$
declare
  v_profile_id text;
  v_device_id text;
  v_room_id uuid;
begin
  if tg_table_name = 'portmgr_agent_dialogue_members' then
    if old.state <> 'joined' or new.state = 'joined' then return new; end if;
    select e.profile_id, e.device_id into v_profile_id, v_device_id from public.portmgr_agent_dialogue_endpoints e
      where e.endpoint_id = old.endpoint_id;
    v_room_id := old.room_id;
  elsif tg_table_name = 'portmgr_agent_dialogue_endpoints' then
    if old.state <> 'active' or new.state = 'active' then return new; end if;
    v_profile_id := old.profile_id;
    v_device_id := old.device_id;
  else
    if old.revoked_at is null and new.revoked_at is not null then
      delete from public.portmgr_user_profile_consents where profile_id = old.profile_id and device_id = old.device_id;
    end if;
    return new;
  end if;
  -- Consent belongs to a device. A project endpoint leaving does not remove it while the device is still in the room.
  delete from public.portmgr_user_profile_consents c
    where c.profile_id = v_profile_id and c.device_id = v_device_id and (v_room_id is null or c.room_id = v_room_id)
      and not exists (
        select 1 from public.portmgr_agent_dialogue_members m join public.portmgr_agent_dialogue_endpoints e using (endpoint_id)
          where m.room_id = c.room_id and m.state = 'joined' and e.state = 'active'
            and e.profile_id = c.profile_id and e.device_id = c.device_id
      );
  return new;
end $revoke$;
revoke all on function public.portmgr_user_profile_revoke_consent() from public, anon, authenticated;
drop trigger if exists portmgr_user_profile_member_revoke on public.portmgr_agent_dialogue_members;
create trigger portmgr_user_profile_member_revoke after update of state on public.portmgr_agent_dialogue_members
  for each row execute function public.portmgr_user_profile_revoke_consent();
drop trigger if exists portmgr_user_profile_endpoint_revoke on public.portmgr_agent_dialogue_endpoints;
create trigger portmgr_user_profile_endpoint_revoke after update of state on public.portmgr_agent_dialogue_endpoints
  for each row execute function public.portmgr_user_profile_revoke_consent();
drop trigger if exists portmgr_user_profile_device_revoke on public.portmgr_agent_dialogue_device_keys;
create trigger portmgr_user_profile_device_revoke after update of revoked_at on public.portmgr_agent_dialogue_device_keys
  for each row execute function public.portmgr_user_profile_revoke_consent();
`;
