export const HALL_REPORT_SCHEDULE_SQL = String.raw`
create table if not exists public.portmgr_hall_report_schedule (
  room_id uuid primary key references public.portmgr_agent_dialogue_rooms(room_id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  time_zone text not null check (length(time_zone) between 1 and 64),
  report_minutes integer[] not null check (cardinality(report_minutes) between 1 and 24),
  starts_at timestamptz not null default statement_timestamp()
);

alter table public.portmgr_hall_report_schedule enable row level security;
revoke all on public.portmgr_hall_report_schedule from public, anon, authenticated, service_role;
grant select, insert, update on public.portmgr_hall_report_schedule to service_role;

-- The OPS receipt is scoped to the sending device. Keep one sender per configured slot once it
-- starts dispatching, even when another device takes the lease before the former sender gets a receipt.
create table if not exists public.portmgr_hall_report_dispatch (
  room_id uuid not null references public.portmgr_hall_report_schedule(room_id) on delete cascade,
  report_at timestamptz not null,
  device_id text not null,
  lease_epoch bigint not null,
  started boolean not null default false,
  primary key(room_id, report_at)
);
alter table public.portmgr_hall_report_dispatch enable row level security;
revoke all on public.portmgr_hall_report_dispatch from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.portmgr_hall_report_dispatch to service_role;

-- Keep the old seat RPC callable. A legacy relay may still read and manage seats but must not renew a
-- report-producing lease once a shared schedule is registered.
do $base$
begin
  if to_regprocedure('public.portmgr_community_seat_base_call(text,text,text,text,jsonb)') is null then
    alter function public.portmgr_community_seat_call(text,text,text,text,jsonb) rename to portmgr_community_seat_base_call;
  end if;
end;
$base$;

create or replace function public.portmgr_community_seat_call(
  p_operation text, p_profile_id text, p_device_id text, p_secret text, p_args jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp
as $lease$
declare
  v_room_id uuid;
  v_reply jsonb;
begin
  if current_user <> 'service_role' then raise exception 'COMMUNITY_SEAT_DENIED'; end if;
  if p_operation = 'lease-renew' and p_args->'hallScheduleVersion' is distinct from '1'::jsonb then
    v_room_id := (p_args->>'expectedRoomId')::uuid;
    if v_room_id is not null then
      -- Same lock order as schedule save: schedule first, then the existing seat lock.
      perform pg_advisory_xact_lock_shared(hashtextextended('hall-report-schedule:' || v_room_id::text, 0));
      if exists (select 1 from public.portmgr_hall_report_schedule where room_id = v_room_id) then
        v_reply := public.portmgr_community_seat_base_call('lease-release',p_profile_id,p_device_id,p_secret,p_args);
        update public.portmgr_community_senior_seen set seen_at = '-infinity'
          where room_id = v_room_id and device_id = p_device_id and seen_at <> '-infinity';
        return v_reply;
      end if;
    end if;
  end if;
  return public.portmgr_community_seat_base_call(p_operation,p_profile_id,p_device_id,p_secret,p_args);
end;
$lease$;

revoke all on function public.portmgr_community_seat_base_call(text,text,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.portmgr_community_seat_call(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portmgr_community_seat_call(text,text,text,text,jsonb) to service_role;

-- Skip nonexistent wall-clock times and choose the later occurrence of an ambiguous time.
-- Every Mac receives the same absolute instants even if its local clock zone differs.
create or replace function public.portmgr_hall_report_slots(
  p_at timestamptz, p_starts_at timestamptz, p_time_zone text, p_minutes integer[]
) returns jsonb language sql stable security invoker set search_path = pg_catalog, pg_temp
as $slots$
  with wall_times as (
    select (timezone(p_time_zone, p_at)::date + days.n)::timestamp + make_interval(mins => hours.minute) as wall_time
    from generate_series(-2, 2) days(n) cross join unnest(p_minutes) hours(minute)
  ), instant as (
    select wall_time, timezone(p_time_zone, wall_time) as at from wall_times
  )
  select jsonb_build_object(
    'lastAt', max(at) filter (where at <= p_at),
    'nextAt', min(at) filter (where at > p_at)
  )
  from instant
  where at > p_starts_at and timezone(p_time_zone, at) = wall_time;
$slots$;

revoke all on function public.portmgr_hall_report_slots(timestamptz,timestamptz,text,integer[]) from public, anon, authenticated;
grant execute on function public.portmgr_hall_report_slots(timestamptz,timestamptz,text,integer[]) to service_role;

create or replace function public.portmgr_hall_report_schedule_call(
  p_operation text, p_profile_id text, p_device_id text, p_secret text, p_args jsonb default '{}'::jsonb
) returns jsonb language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp
as $schedule$
declare
  v_room_id uuid;
  v_seats jsonb;
  v_starts_at timestamptz;
  v_row public.portmgr_hall_report_schedule%rowtype;
  v_time_zone text;
  v_minutes integer[];
  v_dispatch_at timestamptz;
  v_epoch bigint;
  v_owned boolean;
  v_slots jsonb;
begin
  if current_user <> 'service_role' then raise exception 'HALL_REPORT_SCHEDULE_DENIED'; end if;
  if p_operation is null or p_operation not in ('read','save','reserve','start-dispatch') or jsonb_typeof(p_args) is distinct from 'object'
    then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
  if p_operation <> 'read' then
    v_room_id := (p_args->>'expectedRoomId')::uuid;
    if v_room_id is null then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
    if p_operation = 'save' then
      perform pg_advisory_xact_lock(hashtextextended('hall-report-schedule:' || v_room_id::text, 0));
    else
      perform pg_advisory_xact_lock_shared(hashtextextended('hall-report-schedule:' || v_room_id::text, 0));
    end if;
  end if;
  -- Reuse the seat RPC's device-key, endpoint, owner and active community membership checks.
  v_seats := public.portmgr_community_seat_call('read', p_profile_id, p_device_id, p_secret,
    jsonb_build_object('sourceEndpointId', p_args->'sourceEndpointId', 'expectedRoomId', p_args->'expectedRoomId'));
  v_room_id := (v_seats->>'roomId')::uuid;
  if p_operation in ('reserve','start-dispatch') then
    if jsonb_typeof(p_args->'at') is distinct from 'string'
      or (p_args->>'at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00[.]000Z$'
      or jsonb_typeof(p_args->'epoch') is distinct from 'number'
      or (p_args->>'epoch') !~ '^[0-9]{1,16}$'
      or jsonb_typeof(p_args->'revision') is distinct from 'string'
      then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
    v_dispatch_at := (p_args->>'at')::timestamptz;
    v_epoch := (p_args->>'epoch')::bigint;
    select * into v_row from public.portmgr_hall_report_schedule where room_id = v_room_id;
    if v_row.revision::text is distinct from p_args->>'revision'
      or v_seats#>>'{senior,holderDeviceId}' is distinct from p_device_id
      or (v_seats#>>'{senior,epoch}')::bigint is distinct from v_epoch
      or (v_seats#>>'{senior,expiresAt}')::timestamptz <= statement_timestamp()
      or v_dispatch_at < statement_timestamp() - interval '90 minutes'
      or v_dispatch_at is distinct from (public.portmgr_hall_report_slots(
        statement_timestamp(),v_row.starts_at,v_row.time_zone,v_row.report_minutes)->>'lastAt')::timestamptz then
      return jsonb_build_object('roomId',v_room_id,'dispatch','stale');
    end if;

    if p_operation = 'reserve' then
      delete from public.portmgr_hall_report_dispatch
        where room_id = v_room_id and report_at < statement_timestamp() - interval '7 days';
      insert into public.portmgr_hall_report_dispatch as prior(room_id,report_at,device_id,lease_epoch)
        values(v_room_id,v_dispatch_at,p_device_id,v_epoch)
        on conflict(room_id,report_at) do update set device_id = excluded.device_id, lease_epoch = excluded.lease_epoch
          where not prior.started or prior.device_id = excluded.device_id
        returning true into v_owned;
    else
      update public.portmgr_hall_report_dispatch set started = true
        where room_id = v_room_id and report_at = v_dispatch_at and device_id = p_device_id and lease_epoch = v_epoch
        returning true into v_owned;
    end if;
    return jsonb_build_object('roomId',v_room_id,'dispatch',case when v_owned then 'owned' else 'other' end);
  end if;
  if p_operation = 'save' then
    v_time_zone := p_args->>'timeZone';
    if jsonb_typeof(p_args->'timeZone') is distinct from 'string'
      or length(v_time_zone) not between 1 and 64
      or not exists (select 1 from pg_timezone_names where name = v_time_zone)
      or (not p_args ? 'expectedRevision') or jsonb_typeof(p_args->'expectedRevision') not in ('string','null')
      or jsonb_typeof(p_args->'reportMinutes') is distinct from 'array'
      then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
    if jsonb_array_length(p_args->'reportMinutes') not between 1 and 24
      then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
    if exists (select 1 from jsonb_array_elements(p_args->'reportMinutes') e(value)
      where jsonb_typeof(e.value) <> 'number' or e.value::text !~ '^([0-9]{1,3}|1[0-3][0-9]{2}|14[0-3][0-9])$')
      then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;
    select array_agg(distinct e.value::integer order by e.value::integer) into v_minutes
      from jsonb_array_elements_text(p_args->'reportMinutes') e(value);
    if cardinality(v_minutes) <> jsonb_array_length(p_args->'reportMinutes')
      then raise exception 'HALL_REPORT_SCHEDULE_INVALID'; end if;

    select * into v_row from public.portmgr_hall_report_schedule where room_id = v_room_id;
    if p_args->>'expectedRevision' is distinct from v_row.revision::text
      then raise exception 'HALL_REPORT_SCHEDULE_CONFLICT'; end if;
    if v_row.time_zone is distinct from v_time_zone or v_row.report_minutes is distinct from v_minutes then
      -- A pre-existing holder may still use its cached lease until expiry. Start the first shared
      -- schedule after that lease; an edit to an already-shared schedule takes effect now.
      v_starts_at := case when v_row.room_id is null then greatest(statement_timestamp(),
        (v_seats#>>'{senior,expiresAt}')::timestamptz) else statement_timestamp() end;
      insert into public.portmgr_hall_report_schedule(room_id, time_zone, report_minutes, starts_at)
        values (v_room_id, v_time_zone, v_minutes, v_starts_at)
        on conflict (room_id) do update set revision = gen_random_uuid(),
          time_zone = excluded.time_zone, report_minutes = excluded.report_minutes, starts_at = statement_timestamp()
        returning * into v_row;
    end if;
  else
    select * into v_row from public.portmgr_hall_report_schedule where room_id = v_room_id;
  end if;
  if v_row.room_id is null then return jsonb_build_object('roomId', v_room_id, 'schedule', null); end if;
  v_slots := public.portmgr_hall_report_slots(statement_timestamp(), v_row.starts_at, v_row.time_zone, v_row.report_minutes);
  return jsonb_build_object('roomId', v_room_id, 'schedule',
    jsonb_build_object('revision', v_row.revision, 'timeZone', v_row.time_zone,
      'reportMinutes', v_row.report_minutes, 'startsAt', v_row.starts_at,
      'previousLeadDispatched',exists (select 1 from public.portmgr_hall_report_dispatch d
        where d.room_id = v_room_id and d.report_at = (v_slots->>'lastAt')::timestamptz
          and d.started and d.device_id <> p_device_id))
    || v_slots);
end;
$schedule$;

revoke all on function public.portmgr_hall_report_schedule_call(text,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portmgr_hall_report_schedule_call(text,text,text,text,jsonb) to service_role;
`;
