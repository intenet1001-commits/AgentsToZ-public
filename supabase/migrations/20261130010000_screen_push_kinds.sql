
alter table public.portmgr_screen_push_requests drop constraint if exists portmgr_screen_push_requests_kind_check;
alter table public.portmgr_screen_push_requests add constraint portmgr_screen_push_requests_kind_check
  check (kind in ('register', 'unregister', 'notify', 'fetch', 'command', 'result', 'usage', 'live', 'workroom'));
