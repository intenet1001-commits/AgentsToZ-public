/**
 * Canonical SQL for revision 6 community join tickets (docs/design/community-desktop-trust-2026-11-03.md).
 *
 * Identical to supabase/migrations/20261107010000_community_join_tickets.sql
 * (tests/community-join-ticket-sql.test.ts keeps them equal). It is part of the setup SQL so a freshly set-up
 * backend can issue the one-use ticket a new Mac needs to join by itself. Unlike the Screen push relay it needs
 * no publisher secret: the community Worker consumes tickets from whatever backend its SUPABASE_URL names.
 * A backend without it still works — the main app answers `backend-missing` and the Viewer asks for approval.
 */
export const COMMUNITY_JOIN_TICKET_SQL = `
-- A ticket names one community profile, one reviewed plan digest and one device; it lives ten minutes and is used once.
create table if not exists public.portmgr_community_join_tickets (
  ticket_id uuid primary key,
  profile_id uuid not null,
  plan_digest text not null check (plan_digest ~ '^[0-9a-f]{64}$'),
  device_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
create index if not exists portmgr_community_join_tickets_profile on public.portmgr_community_join_tickets (profile_id, created_at);
alter table public.portmgr_community_join_tickets enable row level security;
revoke all on public.portmgr_community_join_tickets from public, anon, authenticated;
grant select, insert, update, delete on public.portmgr_community_join_tickets to service_role;

-- Issued by a Mac's main app with the service key. At most 20 per profile an hour; day-old tickets are cleaned.
create or replace function public.portmgr_issue_community_join_ticket(p_profile uuid, p_digest text, p_device uuid)
returns uuid language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
declare v_ticket uuid := gen_random_uuid();
begin
  if auth.role() is distinct from 'service_role' then
    raise exception using errcode = '42501', message = 'COMMUNITY_JOIN_FORBIDDEN';
  end if;
  if p_profile is null or p_device is null or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'COMMUNITY_JOIN_INVALID';
  end if;
  delete from public.portmgr_community_join_tickets where expires_at < now() - interval '1 day';
  if (select count(*) from public.portmgr_community_join_tickets
       where profile_id = p_profile and created_at > now() - interval '1 hour') >= 20 then
    raise exception using errcode = '54000', message = 'COMMUNITY_JOIN_RATE_LIMITED';
  end if;
  insert into public.portmgr_community_join_tickets(ticket_id, profile_id, plan_digest, device_id, expires_at)
  values (v_ticket, p_profile, p_digest, p_device, now() + interval '10 minutes');
  return v_ticket;
end $$;

-- Consumed once by the community Worker: true only for a live, unused ticket of exactly that profile and digest.
-- Callable with the publishable key; the random ticket id and the digest are the only way to name a ticket.
create or replace function public.portmgr_consume_community_join_ticket(p_ticket uuid, p_profile uuid, p_digest text)
returns boolean language plpgsql security definer
set search_path = pg_catalog, public, pg_temp as $$
begin
  update public.portmgr_community_join_tickets set consumed_at = now()
   where ticket_id = p_ticket and profile_id = p_profile and plan_digest = p_digest
     and consumed_at is null and expires_at > now();
  return found;
end $$;
revoke all on function public.portmgr_issue_community_join_ticket(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.portmgr_issue_community_join_ticket(uuid, text, uuid) to service_role;
revoke all on function public.portmgr_consume_community_join_ticket(uuid, uuid, text) from public, authenticated;
grant execute on function public.portmgr_consume_community_join_ticket(uuid, uuid, text) to anon, service_role;
`;
