-- 「개발자에게 로그 보내기」 (2026-11-22): 기기의 최근 로그(가린 사본)를 받는 표와 RPC.
-- submit-voc-log Edge Function만 service_role로 쓴다. 하루 한도·차단 목록은 VOC와 같이 쓴다.
-- 같은 id를 다시 보내면 저장·집계하지 않고 duplicate로 답한다(결과를 모를 때의 재전송).

create table if not exists public.portmgr_voc_logs (
  id uuid primary key,
  received_at timestamptz not null default now(),
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  platform text not null check (platform in ('mac', 'windows', 'ios', 'web')),
  app_version text not null default '' check (char_length(app_version) <= 100),
  os_version text not null default '' check (char_length(os_version) <= 100),
  note text not null default '' check (char_length(note) <= 2000),
  sections jsonb not null default '[]'::jsonb,
  content text not null check (char_length(content) between 1 and 400000),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'open' check (status in ('open', 'reviewing', 'done', 'spam')),
  developer_note text not null default '' check (char_length(developer_note) <= 2000),
  handled_at timestamptz
);
create index if not exists idx_portmgr_voc_logs_status_received
  on public.portmgr_voc_logs(status, received_at desc);

create or replace function public.portmgr_submit_voc_log(
  p_id uuid, p_device_hash text, p_platform text, p_app_version text, p_os_version text,
  p_note text, p_sections jsonb, p_content text, p_content_sha256 text
)
returns table(accepted boolean, remaining integer, daily_limit integer, reason text)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_accepting boolean;
  v_daily_limit integer;
  v_count integer;
  v_block_scope text;
begin
  select accepting, daily_device_limit into v_accepting, v_daily_limit
  from public.portmgr_voc_settings where id = 'default';
  if not coalesce(v_accepting, false) then
    return query select false, 0, coalesce(v_daily_limit, 10), 'disabled'::text; return;
  end if;
  if p_device_hash is null or p_device_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid device hash';
  end if;
  select b.scope into v_block_scope from public.portmgr_voc_blocklist b
  where b.device_hash = p_device_hash and (b.expires_at is null or b.expires_at > now());
  if v_block_scope is not null then
    return query select false, 0, v_daily_limit, (v_block_scope || '_blocked')::text; return;
  end if;
  -- The device sends one prepared id; a resend after an unknown outcome is answered, not stored twice or counted.
  if exists (select 1 from public.portmgr_voc_logs l where l.id = p_id and l.device_hash = p_device_hash) then
    return query select true, 0, v_daily_limit, 'duplicate'::text; return;
  end if;
  if p_content is null or char_length(p_content) not between 1 and 400000 then
    raise exception using errcode = '22023', message = 'content must be 1..400000 characters';
  end if;
  insert into public.portmgr_voc_daily_usage(usage_date, device_hash, submission_count, updated_at)
  values (current_date, p_device_hash, 1, now())
  on conflict (usage_date, device_hash) do update
    set submission_count = public.portmgr_voc_daily_usage.submission_count + 1, updated_at = now()
    where public.portmgr_voc_daily_usage.submission_count < v_daily_limit
  returning submission_count into v_count;
  if v_count is null then
    return query select false, 0, v_daily_limit, 'rate_limited'::text; return;
  end if;
  insert into public.portmgr_voc_logs(id, device_hash, platform, app_version, os_version, note, sections, content, content_sha256)
  values (p_id, p_device_hash, p_platform, left(coalesce(p_app_version, ''), 100), left(coalesce(p_os_version, ''), 100),
          left(coalesce(p_note, ''), 2000), coalesce(p_sections, '[]'::jsonb), p_content, p_content_sha256);
  return query select true, greatest(v_daily_limit - v_count, 0), v_daily_limit, null::text;
end;
$$;

alter table public.portmgr_voc_logs enable row level security;
revoke all privileges on table public.portmgr_voc_logs from public, anon, authenticated;
grant select, insert, update, delete on table public.portmgr_voc_logs to service_role;
revoke all on function public.portmgr_submit_voc_log(uuid, text, text, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.portmgr_submit_voc_log(uuid, text, text, text, text, text, jsonb, text, text) to service_role;
