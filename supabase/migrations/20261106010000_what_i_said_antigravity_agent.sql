-- 「내가 한 말」에 Antigravity(agy)를 세 번째 출처로 더한다(2026-11-06). (작성만 했고 적용은 사람이 한다)
--
-- 앱은 portmgr_what_i_said_agents()에 'antigravity'가 있을 때만 agy 프롬프트를 모으고 올린다. 원격 적재
-- 커서는 「원격에 있는 가장 큰 local_seq」라서, 원격이 거절한 행 뒤의 행을 올리면 그 행은 영영 빠진다.
-- 그래서 적용 전에는 agy 수집만 멈춰 있고 Claude·Codex 적재는 그대로다. 목록 RPC는 에이전트 거르기에
-- 'antigravity'를 받도록 다시 만든다(나머지는 src/whatISaidFeedKeySql.ts 의 현재 정의와 같다).
--
-- check 를 새로 걸 때 기존 행을 한 번 훑는다(전부 claude·codex 라 통과한다). 그동안 표를 잠그므로
-- 한가할 때 적용할 것.
begin;

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- Antigravity(agy)가 Claude·Codex에 더해졌다(2026-11-06). 열 check 의 이름은 Postgres가 붙인
-- portmgr_what_i_said_prompts_agent_check 이고, 그 전에 만든 표는 두 에이전트만 받는다.
alter table public.portmgr_what_i_said_prompts
  drop constraint if exists portmgr_what_i_said_prompts_agent_check;
alter table public.portmgr_what_i_said_prompts
  add constraint portmgr_what_i_said_prompts_agent_check
  check (agent in ('claude', 'codex', 'antigravity'));
-- 이 표가 실제로 받는 에이전트. 앱은 여기에 'antigravity'가 있을 때만 agy 프롬프트를 모으고 올린다 —
-- 적재 커서는 「원격에 있는 가장 큰 local_seq」라서, 원격이 거절한 행 뒤의 행을 올리면 그 행은 영영
-- 빠진다. 상수가 아니라 살아 있는 check 에서 읽으므로 check 만 되돌려도 답이 따라 바뀐다.
create or replace function public.portmgr_what_i_said_agents()
returns text[]
language sql stable security invoker
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce(array_agg(agent order by agent), '{}'::text[])
  from unnest(array['antigravity', 'claude', 'codex']::text[]) as agent
  where exists (
    select 1 from pg_constraint c
    where c.conrelid = 'public.portmgr_what_i_said_prompts'::regclass
      and c.conname = 'portmgr_what_i_said_prompts_agent_check'
      and position(quote_literal(agent) in pg_get_constraintdef(c.oid)) > 0
  );
$$;
revoke all on function public.portmgr_what_i_said_agents() from public, anon;
grant execute on function public.portmgr_what_i_said_agents() to authenticated, service_role;

drop function if exists public.portmgr_list_what_i_said_prompts(text[], text, text, text, integer);
create or replace function public.portmgr_list_what_i_said_prompts(
  p_memory_ids text[],
  p_query text default '',
  p_agent text default null,
  p_prompt_origin text default null,
  p_before_feed_seq text default null,
  p_limit integer default 50
)
returns table(
  id text,
  memory_id text,
  project_name text,
  device_id text,
  device_name text,
  feed_seq text,
  agent text,
  prompt_origin text,
  recorded_at timestamptz,
  body text,
  redaction_state text
)
language plpgsql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_query text := coalesce(p_query, '');
  -- '%'·'_'·'\'는 와일드카드가 아니라 사용자가 입력한 글자 그대로다.
  v_needle text := replace(replace(replace(lower(normalize(v_query, NFKC)), '\', '\\'), '%', '\%'), '_', '\_');
  v_before numeric := null;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  if p_memory_ids is null or cardinality(p_memory_ids) < 1 or cardinality(p_memory_ids) > 2048
     or octet_length(v_query) > 1024
     or (p_agent is not null and p_agent not in ('claude', 'codex', 'antigravity'))
     or (p_prompt_origin is not null and p_prompt_origin not in ('human', 'agentstoz', 'unknown'))
     or exists (
       select 1 from unnest(p_memory_ids) as value
       where value is null or btrim(value) = '' or char_length(value) > 512
     )
     or (p_before_feed_seq is not null
       and (p_before_feed_seq !~ '^[0-9]+$' or char_length(p_before_feed_seq) > 20)) then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_LIST_INPUT_INVALID';
  end if;
  if p_before_feed_seq is not null then v_before := p_before_feed_seq::numeric; end if;

  return query
  select p.id, p.memory_id, p.project_name, p.device_id, p.device_name,
         p.feed_seq::text, p.agent, p.prompt_origin, p.recorded_at, p.body, p.redaction_state
  from public.portmgr_what_i_said_prompts p
  where p.memory_id = any(p_memory_ids)
    and p.body is not null
    and p.redaction_state <> 'withheld'
    and (p_agent is null or p.agent = p_agent)
    and (p_prompt_origin is null or p.prompt_origin = p_prompt_origin)
    and (v_before is null or p.feed_seq < v_before)
    and (v_query = '' or lower(normalize(p.body, NFKC)) like ('%' || v_needle || '%') escape '\')
    and not exists (
      select 1 from public.portmgr_what_i_said_memory_policy mp
      where mp.memory_id = p.memory_id and mp.upload_excluded
    )
  order by p.feed_seq desc
  limit v_limit + 1;
end;
$$;
drop trigger if exists portmgr_what_i_said_prompts_exclusion_guard
  on public.portmgr_what_i_said_prompts;
drop trigger if exists portmgr_what_i_said_prompts_10_exclusion_guard
  on public.portmgr_what_i_said_prompts;
create trigger portmgr_what_i_said_prompts_10_exclusion_guard
  before insert or update on public.portmgr_what_i_said_prompts
  for each row execute function public.portmgr_what_i_said_reject_excluded_upload();

-- Exclusion means both "reject future rows" and "no existing remote rows".
-- Keep the policy update and all-device cleanup in one transaction so callers
-- can never receive a successful policy write paired with a failed delete.
create or replace function public.portmgr_set_what_i_said_memory_exclusion(
  p_memory_id text,
  p_excluded boolean
)
returns bigint
language plpgsql volatile security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_deleted bigint := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  if p_memory_id is null or btrim(p_memory_id) = '' or char_length(p_memory_id) > 512
     or p_excluded is null then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_MEMORY_POLICY_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('what-i-said-memory:' || btrim(p_memory_id), 0));
  insert into public.portmgr_what_i_said_memory_policy(
    memory_id, upload_excluded, excluded_at, updated_at
  ) values (
    btrim(p_memory_id), p_excluded, case when p_excluded then now() else null end, now()
  )
  on conflict (memory_id) do update
    set upload_excluded = excluded.upload_excluded,
        excluded_at = excluded.excluded_at,
        updated_at = excluded.updated_at;
  if p_excluded then
    delete from public.portmgr_what_i_said_prompts p
    where p.memory_id = btrim(p_memory_id);
    get diagnostics v_deleted = row_count;
  end if;
  return v_deleted;
end;
$$;

-- Remote-first deletion uses the same memory advisory lock as INSERT's
-- exclusion guard. This closes database-transaction races; the sidecar also
-- holds its app-data file lock through the following local purge so another
-- local process cannot re-upload a page in the commit-to-purge gap.
create or replace function public.portmgr_delete_what_i_said_prompts(
  p_memory_id text,
  p_device_id text default null,
  p_ids text[] default null,
  p_all_devices boolean default false
)
returns bigint
language plpgsql volatile security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_deleted bigint := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  if p_memory_id is null or btrim(p_memory_id) = '' or char_length(p_memory_id) > 512
     or p_all_devices is null
     or (not p_all_devices and (p_device_id is null or btrim(p_device_id) = ''))
     or (p_ids is not null and (
       cardinality(p_ids) = 0 or cardinality(p_ids) > 1000 or exists (
         select 1 from unnest(p_ids) as candidate(id)
         where candidate.id is null or candidate.id <> btrim(candidate.id)
           or candidate.id = '' or char_length(candidate.id) > 512
       )
     )) then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_REMOTE_DELETE_INVALID';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('what-i-said-memory:' || btrim(p_memory_id), 0));
  delete from public.portmgr_what_i_said_prompts p
  where p.memory_id = btrim(p_memory_id)
    and (p_all_devices or p.device_id = btrim(p_device_id))
    and (p_ids is null or p.id = any(p_ids));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

create table if not exists public.portmgr_what_i_said_feed_keys (
  -- 회전은 같은 키의 값만 바꾼다. token_hash 를 PK 로 두면 회전이 곧 신원 변경이라
  -- UI 가 손잡이를 잃고 "회전"이 사실상 "회수 후 재발급"이 된다.
  id uuid primary key default extensions.gen_random_uuid(),
  -- 나중에 어느 연결을 끊을지 고르는 유일한 근거다. 비면 고를 수 없다.
  label text not null check (char_length(btrim(label)) between 1 and 120),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  -- 재열람용 원문. 같은 RLS 뒤의 프롬프트 본문보다 덜 민감하다.
  token text not null check (token ~ '^[0-9a-f]{64}$'),
  -- null 이면 올라간 전부. 배열이면 그 장기기억만.
  allowed_memory_ids text[],
  daily_limit integer not null default 20000 check (daily_limit between 1 and 1000000),
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  rotated_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists idx_portmgr_what_i_said_feed_keys_active
  on public.portmgr_what_i_said_feed_keys(token_hash)
  where revoked_at is null;

-- 하루 사용량. 새어 나간 키가 조용히 전량을 긁어 가는 것을 막는 유일한 장치다.
create table if not exists public.portmgr_what_i_said_feed_key_usage (
  key_id uuid not null references public.portmgr_what_i_said_feed_keys(id) on delete cascade,
  usage_date date not null,
  rows_served bigint not null default 0,
  primary key (key_id, usage_date)
);

create or replace function public.portmgr_what_i_said_issue_feed_key(
  p_label text,
  p_token text,
  p_key_id uuid default null,
  p_allowed_memory_ids text[] default null,
  p_expires_at timestamptz default null
)
returns table(key_id uuid, key_label text, key_created_at timestamptz, key_rotated_at timestamptz)
language plpgsql volatile security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_hash text;
  v_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_TOKEN_INVALID';
  end if;
  if p_key_id is null and (p_label is null or char_length(btrim(p_label)) not between 1 and 120) then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_LABEL_INVALID';
  end if;
  v_hash := encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex');
  if p_key_id is null then
    insert into public.portmgr_what_i_said_feed_keys(label, token_hash, token, allowed_memory_ids, expires_at)
    values (btrim(p_label), v_hash, p_token, p_allowed_memory_ids, p_expires_at)
    returning id into v_id;
  else
    -- 회전은 제자리 UPDATE 다. 옛 해시가 살아남을 수 있는 경로를 만들지 않는다.
    update public.portmgr_what_i_said_feed_keys k
    set token_hash = v_hash,
        token = p_token,
        label = coalesce(nullif(btrim(coalesce(p_label, '')), ''), k.label),
        rotated_at = now(),
        revoked_at = null
    where k.id = p_key_id
    returning k.id into v_id;
    if v_id is null then
      raise exception using errcode = 'P0002', message = 'WHAT_I_SAID_KEY_NOT_FOUND';
    end if;
  end if;
  return query
    select k.id, k.label, k.created_at, k.rotated_at
    from public.portmgr_what_i_said_feed_keys k where k.id = v_id;
end;
$$;

create or replace function public.portmgr_what_i_said_revoke_feed_key(p_key_id uuid)
returns boolean
language plpgsql volatile security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_deleted integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  -- 회수는 행을 남기지 않는다. revoked_at 만 세우면 원문이 계속 남아 있어,
  -- "연결을 끊었다"고 믿는 사용자의 기대와 어긋난다.
  delete from public.portmgr_what_i_said_feed_keys k where k.id = p_key_id;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

-- Identity values are allocated before commit and therefore are not commit
-- ordered. Keep the existing GENERATED ALWAYS identity (schema compatibility),
-- but replace its final value with an O(1) nextval obtained while a transaction-
-- scoped lock is held. The unused default value creates a harmless gap; the
-- locked final values cannot be overtaken by a visible later transaction.
create or replace function public.portmgr_assign_what_i_said_feed_seq()
returns trigger
language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_sequence regclass;
begin
  perform pg_advisory_xact_lock(hashtextextended('what-i-said-feed-sequence-v1', 0));
  v_sequence := pg_get_serial_sequence('public.portmgr_what_i_said_prompts', 'feed_seq')::regclass;
  if v_sequence is null then
    raise exception using errcode = '55000', message = 'WHAT_I_SAID_FEED_SEQUENCE_UNAVAILABLE';
  end if;
  new.feed_seq := nextval(v_sequence);
  return new;
end;
$$;
drop trigger if exists portmgr_what_i_said_prompts_feed_sequence
  on public.portmgr_what_i_said_prompts;
drop trigger if exists portmgr_what_i_said_prompts_00_feed_sequence
  on public.portmgr_what_i_said_prompts;
-- PostgreSQL runs same-kind triggers alphabetically. Inserts must always take
-- the global commit-order lock before the per-memory exclusion lock; otherwise
-- two multi-memory transactions can invert those locks and deadlock.
create trigger portmgr_what_i_said_prompts_00_feed_sequence
  before insert on public.portmgr_what_i_said_prompts
  for each row execute function public.portmgr_assign_what_i_said_feed_seq();
revoke all on function public.portmgr_assign_what_i_said_feed_seq()
  from public, anon;
grant execute on function public.portmgr_assign_what_i_said_feed_seq()
  to authenticated, service_role;

drop function if exists public.portmgr_what_i_said_feed(text, bigint, integer);
drop function if exists public.portmgr_what_i_said_feed(text, text, integer);
create or replace function public.portmgr_what_i_said_feed(
  p_token text,
  p_after text default '0',
  p_limit integer default 100
)
returns table(
  feed_seq text,
  id text,
  memory_id text,
  project_name text,
  device_name text,
  agent text,
  prompt_origin text,
  recorded_at timestamptz,
  retention_until timestamptz,
  body text,
  projection_hash text,
  redaction_state text,
  redaction_reasons text[],
  truncated boolean,
  next_cursor text,
  daily_remaining bigint
)
language plpgsql volatile security definer
set search_path = pg_catalog, public, extensions, pg_temp
as $$
declare
  v_key public.portmgr_what_i_said_feed_keys%rowtype;
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 250);
  v_after bigint;
  v_used bigint;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_SERVICE_ROLE_REQUIRED';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_FEED_UNAUTHORIZED';
  end if;
  if p_after is null or p_after !~ '^[0-9]{1,19}$' then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_CURSOR_INVALID';
  end if;
  begin
    v_after := p_after::bigint;
  exception when numeric_value_out_of_range then
    raise exception using errcode = '22023', message = 'WHAT_I_SAID_CURSOR_INVALID';
  end;
  select * into v_key
  from public.portmgr_what_i_said_feed_keys k
  where k.token_hash = encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex')
    and k.revoked_at is null
  for update;
  -- 없는 키·회수된 키·만료된 키를 구분해 주지 않는다. 구분해 주면 키를 추측하는
  -- 쪽에 유효한 접두사를 알려 주는 셈이다.
  if not found or (v_key.expires_at is not null and v_key.expires_at <= now()) then
    raise exception using errcode = '42501', message = 'WHAT_I_SAID_FEED_UNAUTHORIZED';
  end if;

  insert into public.portmgr_what_i_said_feed_key_usage(key_id, usage_date, rows_served)
  values (v_key.id, current_date, 0)
  on conflict (key_id, usage_date) do nothing;
  select u.rows_served into v_used
  from public.portmgr_what_i_said_feed_key_usage u
  where u.key_id = v_key.id and u.usage_date = current_date
  for update;
  if v_used >= v_key.daily_limit then
    raise exception using errcode = '53400', message = 'WHAT_I_SAID_FEED_RATE_LIMITED';
  end if;
  -- The request limit may exceed today's remaining allowance. Cap the query,
  -- not merely the preflight check, so rows_served can never overshoot.
  v_limit := least(v_limit, (v_key.daily_limit - v_used)::integer);

  -- Select, charge, and return one MATERIALIZED page in one SQL statement.
  -- Separate count/max and return queries use different READ COMMITTED
  -- snapshots, so a concurrent commit can make the charged count, cursor, and
  -- returned rows disagree. The locked usage row serializes requests for this
  -- key and the page cap above prevents concurrent daily-limit overshoot.
  return query
    with selected as materialized (
      select p.feed_seq, p.id, p.memory_id, p.project_name, p.device_name, p.agent, p.prompt_origin,
             p.recorded_at, p.retention_until, p.body, p.projection_hash,
             p.redaction_state, p.redaction_reasons, p.truncated
      from public.portmgr_what_i_said_prompts p
      where p.feed_seq > v_after
        and (p.retention_until is null or p.retention_until > now())
        and (v_key.allowed_memory_ids is null or p.memory_id = any(v_key.allowed_memory_ids))
        and not exists (
          select 1 from public.portmgr_what_i_said_memory_policy mp
          where mp.memory_id = p.memory_id and mp.upload_excluded
        )
      order by p.feed_seq
      limit v_limit
    ), charged as (
      update public.portmgr_what_i_said_feed_key_usage u
      set rows_served = u.rows_served + (select count(*) from selected)
      where u.key_id = v_key.id and u.usage_date = current_date
      returning u.rows_served
    ), touched_key as (
      update public.portmgr_what_i_said_feed_keys k
      set last_used_at = now()
      where k.id = v_key.id
      returning k.id
    )
    select s.feed_seq::text, s.id, s.memory_id, s.project_name, s.device_name, s.agent, s.prompt_origin,
           s.recorded_at, s.retention_until, s.body, s.projection_hash,
           s.redaction_state, s.redaction_reasons, s.truncated,
           (max(s.feed_seq) over ())::text,
           (v_key.daily_limit - charged.rows_served)::bigint
    from selected s
    cross join charged
    cross join touched_key
    order by s.feed_seq;
end;
$$;

revoke all on function public.portmgr_what_i_said_feed(text, text, integer)
  from public, anon, authenticated;
grant execute on function public.portmgr_what_i_said_feed(text, text, integer) to service_role;
revoke all on function public.portmgr_set_what_i_said_memory_exclusion(text, boolean)
  from public, anon, authenticated;
grant execute on function public.portmgr_set_what_i_said_memory_exclusion(text, boolean) to service_role;
revoke all on function public.portmgr_set_what_i_said_capture_policy(text[], boolean, text, boolean)
  from public, anon, authenticated;
grant execute on function public.portmgr_set_what_i_said_capture_policy(text[], boolean, text, boolean)
  to service_role;
revoke all on function public.portmgr_list_what_i_said_prompts(text[], text, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.portmgr_list_what_i_said_prompts(text[], text, text, text, text, integer)
  to service_role;

commit;
