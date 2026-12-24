-- \u300C\uD638\u300D is a seat, not a device (PLAN 4-3, P1.5, 2026-11-29). A seat keeps its number, alias, room history and \uC120\uC784 place;
-- the device sitting in it can be replaced. The \uC120\uC784 lease (PLAN 4-1, P2 item 6) lets exactly one Mac judge \uC804\uCCB4\uBC29 posts
-- that name nobody. Both live beside the community and are reached only through portmgr_community_seat_call, which
-- checks the same device key, endpoint and membership as the CEO profile RPC.
create table if not exists public.portmgr_community_seats (
  seat_id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.portmgr_agent_dialogue_rooms(room_id),
  number integer not null check(number between 1 and 99),
  alias text check(alias is null or (length(btrim(alias)) between 1 and 40 and alias !~ '[[:cntrl:]]')),
  -- The device in the seat. Null: vacant (its device retired), so \u300C3\uD638\u300D never silently points at another device.
  device_id text,
  assigned_at timestamptz,
  created_at timestamptz not null default now(),
  unique(room_id, number)
);
create unique index if not exists portmgr_community_seats_device
  on public.portmgr_community_seats(room_id, device_id) where device_id is not null;
-- A device moved out of a seat. Kept so a room can still say \u300C\uC61B 3\uD638 \uAE30\uAE30\u300D and so a sender can refuse it by name.
create table if not exists public.portmgr_community_seat_retirements (
  room_id uuid not null references public.portmgr_agent_dialogue_rooms(room_id),
  device_id text not null, seat_id uuid not null, number integer not null,
  retired_at timestamptz not null default now(),
  primary key(room_id, device_id, seat_id)
);
create table if not exists public.portmgr_community_senior (
  room_id uuid primary key references public.portmgr_agent_dialogue_rooms(room_id),
  -- Seats in the order a person chose. The first live one is \uC120\uC784; the next ones are \uC120\uC784 \uB300\uD589.
  candidates uuid[] not null default '{}' check(cardinality(candidates) <= 16),
  candidates_revision uuid not null default gen_random_uuid(),
  holder_device_id text,
  -- A fencing token: it grows each time the lease changes hands, never on a renewal.
  epoch bigint not null default 0,
  expires_at timestamptz not null default '-infinity'
);
-- When each candidate last asked for the lease. \u300CA higher candidate is alive\u300D means it is asking now \u2014 a heartbeat alone
-- is not enough, or an older app (which never asks) would keep every lower candidate from standing in.
create table if not exists public.portmgr_community_senior_seen (
  room_id uuid not null references public.portmgr_agent_dialogue_rooms(room_id),
  device_id text not null, seen_at timestamptz not null default now(),
  primary key(room_id, device_id)
);
alter table public.portmgr_community_seats enable row level security;
alter table public.portmgr_community_senior_seen enable row level security;
alter table public.portmgr_community_seat_retirements enable row level security;
alter table public.portmgr_community_senior enable row level security;
revoke all on public.portmgr_community_seats, public.portmgr_community_seat_retirements, public.portmgr_community_senior,
  public.portmgr_community_senior_seen from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.portmgr_community_seats to service_role;
grant select, insert on public.portmgr_community_seat_retirements to service_role;
grant select, insert, update on public.portmgr_community_senior to service_role;
grant select, insert, update on public.portmgr_community_senior_seen to service_role;

create or replace function public.portmgr_community_seat_call(
  p_operation text, p_profile_id text, p_device_id text, p_secret text, p_args jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp
as $seat$
declare
  v_room_id uuid;
  v_endpoint_id uuid;
  v_seat public.portmgr_community_seats%rowtype;
  v_senior public.portmgr_community_senior%rowtype;
  v_ids uuid[];
  v_live boolean;
  v_rank integer;
  v_ttl constant interval := interval '60 seconds';
  -- A candidate counts as alive while it has asked for the lease this recently (it asks every 20 s).
  v_alive constant interval := interval '45 seconds';
begin
  if current_user <> 'service_role' then raise exception 'COMMUNITY_SEAT_DENIED'; end if;
  if p_operation is null or p_operation not in ('read','seat-create','seat-assign','seat-vacate','seat-remove','seat-alias',
      'senior-candidates','lease-renew','lease-release')
    or jsonb_typeof(p_args) is distinct from 'object' or p_secret is null or length(p_secret) not between 32 and 256
    then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
  perform 1 from public.portmgr_agent_dialogue_device_keys k
    where k.profile_id = p_profile_id and k.device_id = p_device_id and k.revoked_at is null
      and k.secret_hash = sha256(convert_to(p_secret, 'UTF8')) for share;
  if not found then raise exception 'COMMUNITY_SEAT_DENIED'; end if;
  select e.endpoint_id into v_endpoint_id from public.portmgr_agent_dialogue_endpoints e
    where e.endpoint_id = (p_args->>'sourceEndpointId')::uuid and e.profile_id = p_profile_id
      and e.device_id = p_device_id and e.state = 'active' for share;
  if not found then raise exception 'COMMUNITY_SEAT_DENIED'; end if;
  select r.room_id into v_room_id from public.portmgr_agent_dialogue_rooms r
    where r.room_id = (p_args->>'expectedRoomId')::uuid and r.profile_id = p_profile_id
      and r.kind = 'community' and r.state = 'active' for share;
  if not found then raise exception 'COMMUNITY_SEAT_DENIED'; end if;
  perform 1 from public.portmgr_agent_dialogue_members m
    where m.room_id = v_room_id and m.endpoint_id = v_endpoint_id and m.state = 'joined' for share;
  if not found then raise exception 'COMMUNITY_SEAT_DENIED'; end if;

  if p_operation = 'read' then
    perform pg_advisory_xact_lock_shared(hashtextextended('community-seat:' || v_room_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('community-seat:' || v_room_id::text, 0));
  end if;
  insert into public.portmgr_community_senior(room_id) values (v_room_id) on conflict do nothing;
  select * into v_senior from public.portmgr_community_senior where room_id = v_room_id;

  if p_operation in ('seat-create','seat-assign') and p_args ? 'deviceId' and p_args->'deviceId' <> 'null'::jsonb then
    -- Only a device that is in this community now, with its OPS endpoint, can sit in a seat.
    perform 1 from public.portmgr_agent_dialogue_members m
      join public.portmgr_agent_dialogue_endpoints e on e.endpoint_id = m.endpoint_id
      where m.room_id = v_room_id and m.state = 'joined' and e.state = 'active' and e.kind = 'ops'
        and e.profile_id = p_profile_id and e.device_id = p_args->>'deviceId';
    if not found then raise exception 'COMMUNITY_SEAT_DEVICE_NOT_MEMBER'; end if;
  end if;

  if p_operation = 'seat-create' then
    if jsonb_typeof(p_args->'number') is distinct from 'number' or (p_args->>'number')::numeric not between 1 and 99
      or (p_args->>'number')::numeric <> trunc((p_args->>'number')::numeric)
      or (p_args ? 'alias' and p_args->'alias' <> 'null'::jsonb and jsonb_typeof(p_args->'alias') <> 'string')
      then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
    if exists(select 1 from public.portmgr_community_seats where room_id = v_room_id and number = (p_args->>'number')::integer)
      then raise exception 'COMMUNITY_SEAT_NUMBER_TAKEN'; end if;
    if p_args->>'deviceId' is not null and exists(select 1 from public.portmgr_community_seats
        where room_id = v_room_id and device_id = p_args->>'deviceId')
      then raise exception 'COMMUNITY_SEAT_DEVICE_SEATED'; end if;
    insert into public.portmgr_community_seats(room_id, number, alias, device_id, assigned_at)
      values (v_room_id, (p_args->>'number')::integer, nullif(btrim(coalesce(p_args->>'alias','')),''),
        p_args->>'deviceId', case when p_args->>'deviceId' is null then null else now() end);
  elsif p_operation in ('seat-assign','seat-vacate','seat-remove','seat-alias') then
    select * into v_seat from public.portmgr_community_seats
      where seat_id = (p_args->>'seatId')::uuid and room_id = v_room_id for update;
    if not found then raise exception 'COMMUNITY_SEAT_NOT_FOUND'; end if;
    -- Compare, then swap: the person decided against the device they saw in the seat.
    if not (p_args ? 'expectedDeviceId') or (p_args->>'expectedDeviceId') is distinct from v_seat.device_id
      then raise exception 'COMMUNITY_SEAT_CONFLICT'; end if;
    if p_operation = 'seat-alias' then
      if p_args->'alias' <> 'null'::jsonb and jsonb_typeof(p_args->'alias') <> 'string' then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
      update public.portmgr_community_seats set alias = nullif(btrim(coalesce(p_args->>'alias','')),'') where seat_id = v_seat.seat_id;
    elsif p_operation = 'seat-remove' then
      -- A seat goes only once it is empty; its number then becomes free for a new device.
      if v_seat.device_id is not null then raise exception 'COMMUNITY_SEAT_OCCUPIED'; end if;
      delete from public.portmgr_community_seats where seat_id = v_seat.seat_id;
      update public.portmgr_community_senior set candidates = array_remove(candidates, v_seat.seat_id),
        candidates_revision = gen_random_uuid() where room_id = v_room_id and v_seat.seat_id = any(candidates);
    else
      if p_operation = 'seat-assign' and (p_args->>'deviceId') is null then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
      if p_operation = 'seat-assign' and exists(select 1 from public.portmgr_community_seats
          where room_id = v_room_id and device_id = p_args->>'deviceId' and seat_id <> v_seat.seat_id)
        then raise exception 'COMMUNITY_SEAT_DEVICE_SEATED'; end if;
      if v_seat.device_id is not null then
        insert into public.portmgr_community_seat_retirements(room_id, device_id, seat_id, number)
          values (v_room_id, v_seat.device_id, v_seat.seat_id, v_seat.number) on conflict do nothing;
        -- A retired device never keeps the senior lease.
        if v_senior.holder_device_id = v_seat.device_id then
          update public.portmgr_community_senior set holder_device_id = null, expires_at = '-infinity', epoch = epoch + 1
            where room_id = v_room_id returning * into v_senior;
        end if;
      end if;
      update public.portmgr_community_seats
        set device_id = case when p_operation = 'seat-assign' then p_args->>'deviceId' end,
            assigned_at = case when p_operation = 'seat-assign' then now() end
        where seat_id = v_seat.seat_id;
    end if;
  elsif p_operation = 'senior-candidates' then
    if (p_args->>'expectedRevision') is distinct from v_senior.candidates_revision::text then raise exception 'COMMUNITY_SEAT_CONFLICT'; end if;
    if jsonb_typeof(p_args->'seatIds') is distinct from 'array' or jsonb_array_length(p_args->'seatIds') > 16
      then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
    select coalesce(array_agg(value::uuid order by ordinality), '{}') into v_ids
      from jsonb_array_elements_text(p_args->'seatIds') with ordinality;
    if cardinality(v_ids) <> (select count(distinct x) from unnest(v_ids) x)
      or exists(select 1 from unnest(v_ids) x where not exists(select 1 from public.portmgr_community_seats s
        where s.seat_id = x and s.room_id = v_room_id))
      then raise exception 'COMMUNITY_SEAT_INVALID_INPUT'; end if;
    update public.portmgr_community_senior set candidates = v_ids, candidates_revision = gen_random_uuid()
      where room_id = v_room_id returning * into v_senior;
  elsif p_operation in ('lease-renew','lease-release') then
    -- Rank of this device among the candidates whose device can take OPS work (Windows is never the senior).
    select c.ord into v_rank from unnest(v_senior.candidates) with ordinality c(seat_id, ord)
      join public.portmgr_community_seats s on s.seat_id = c.seat_id
      where s.device_id = p_device_id;
    if p_operation = 'lease-release' then
      if v_senior.holder_device_id = p_device_id then
        update public.portmgr_community_senior set holder_device_id = null, expires_at = '-infinity', epoch = epoch + 1
          where room_id = v_room_id returning * into v_senior;
      end if;
    elsif v_rank is not null and not exists(select 1 from public.portmgr_agent_dialogue_endpoints e
        where e.endpoint_id = v_endpoint_id and e.platform in ('win32','linux')) then
      insert into public.portmgr_community_senior_seen(room_id, device_id) values (v_room_id, p_device_id)
        on conflict (room_id, device_id) do update set seen_at = now();
      -- Is a higher candidate asking too? Then this device yields: a holder steps down, a free lease waits for it.
      select exists(select 1 from unnest(v_senior.candidates) with ordinality c(seat_id, ord)
        join public.portmgr_community_seats s on s.seat_id = c.seat_id
        join public.portmgr_community_senior_seen w on w.room_id = v_room_id and w.device_id = s.device_id
        where c.ord < v_rank and w.seen_at > now() - v_alive)
        into v_live;
      if v_senior.holder_device_id = p_device_id then
        if v_live then
          update public.portmgr_community_senior set holder_device_id = null, expires_at = '-infinity', epoch = epoch + 1
            where room_id = v_room_id returning * into v_senior;
        else
          update public.portmgr_community_senior set expires_at = now() + v_ttl
            where room_id = v_room_id returning * into v_senior;
        end if;
      elsif not v_live and (v_senior.holder_device_id is null or v_senior.expires_at <= now()) then
        update public.portmgr_community_senior set holder_device_id = p_device_id, expires_at = now() + v_ttl, epoch = epoch + 1
          where room_id = v_room_id returning * into v_senior;
      end if;
    end if;
  end if;

  select * into v_senior from public.portmgr_community_senior where room_id = v_room_id;
  return jsonb_build_object('roomId', v_room_id,
    'seats', coalesce((select jsonb_agg(jsonb_build_object('seatId', s.seat_id, 'number', s.number, 'alias', s.alias,
        'deviceId', s.device_id, 'assignedAt', s.assigned_at) order by s.number)
      from public.portmgr_community_seats s where s.room_id = v_room_id), '[]'::jsonb),
    'retired', coalesce((select jsonb_agg(jsonb_build_object('deviceId', t.device_id, 'seatId', t.seat_id, 'number', t.number,
        'retiredAt', t.retired_at) order by t.retired_at desc)
      from (select * from public.portmgr_community_seat_retirements where room_id = v_room_id order by retired_at desc limit 64) t), '[]'::jsonb),
    'senior', jsonb_build_object('candidates', to_jsonb(v_senior.candidates), 'revision', v_senior.candidates_revision,
      'holderDeviceId', case when v_senior.expires_at > now() then v_senior.holder_device_id end,
      'epoch', v_senior.epoch, 'expiresAt', case when v_senior.expires_at > now() then v_senior.expires_at end));
end
$seat$;
revoke all on function public.portmgr_community_seat_call(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portmgr_community_seat_call(text,text,text,text,jsonb) to service_role;
