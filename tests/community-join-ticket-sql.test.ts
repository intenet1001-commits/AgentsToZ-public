import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { COMMUNITY_JOIN_TICKET_SQL } from '../src/communityJoinTicketSql';
import { MIGRATION_SQL } from '../src/schemaSql';

// A freshly set-up backend must be able to issue the one-use ticket a new Mac needs to join by itself; the
// migration alone reached only the publisher's live database (verify caught it, 2026-11-07).
test('setup SQL carries the community join tickets, identical to their migration', () => {
  const migration = readFileSync(new URL('../supabase/migrations/20261107010000_community_join_tickets.sql', import.meta.url), 'utf8');
  expect(COMMUNITY_JOIN_TICKET_SQL).toBe(migration);
  expect(MIGRATION_SQL).toContain(COMMUNITY_JOIN_TICKET_SQL);
});

test('the ticket table stays service-role only and the consume function is the only anon entry', () => {
  const sql = COMMUNITY_JOIN_TICKET_SQL;
  expect(sql).toContain('alter table public.portmgr_community_join_tickets enable row level security;');
  expect(sql).toContain('revoke all on public.portmgr_community_join_tickets from public, anon, authenticated;');
  expect(sql).not.toMatch(/create policy/i);
  expect(sql).toContain('grant execute on function public.portmgr_issue_community_join_ticket(uuid, text, uuid) to service_role;');
  expect(sql).toContain('grant execute on function public.portmgr_consume_community_join_ticket(uuid, uuid, text) to anon, service_role;');
});
