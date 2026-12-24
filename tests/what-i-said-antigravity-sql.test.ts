import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { MIGRATION_SQL } from '../src/schemaSql';
import { WHAT_I_SAID_FEED_KEY_SQL } from '../src/whatISaidFeedKeySql';
import { WHAT_I_SAID_AGENT_SQL, WHAT_I_SAID_REMOTE_SQL } from '../src/whatISaidRemoteSql';

const migration = readFileSync(
  new URL('../supabase/migrations/20261106010000_what_i_said_antigravity_agent.sql', import.meta.url),
  'utf8',
);

function listFunction(sql: string): string {
  const start = sql.indexOf('create or replace function public.portmgr_list_what_i_said_prompts(');
  expect(start).toBeGreaterThanOrEqual(0);
  return sql.slice(start, sql.indexOf('\nend;\n$$;', start));
}

/**
 * 2026-11-06: Antigravity (agy) became a third What-I-said source. The cloud copy's upload cursor is the highest
 * local_seq it holds, so the app must know the cloud accepts `antigravity` before it collects or uploads such a row.
 */
test('the cloud schema accepts Antigravity, and says so from the live check', () => {
  // Fresh installs and the forward migration carry the same fragment.
  expect(WHAT_I_SAID_REMOTE_SQL).toContain(WHAT_I_SAID_AGENT_SQL);
  expect(MIGRATION_SQL).toContain(WHAT_I_SAID_AGENT_SQL);
  expect(migration).toContain(WHAT_I_SAID_AGENT_SQL);
  expect(WHAT_I_SAID_REMOTE_SQL).toContain("agent text not null check (agent in ('claude', 'codex', 'antigravity'))");
  expect(WHAT_I_SAID_AGENT_SQL).toContain('drop constraint if exists portmgr_what_i_said_prompts_agent_check');
  expect(WHAT_I_SAID_AGENT_SQL).toContain("check (agent in ('claude', 'codex', 'antigravity'))");
  // The probe reads the constraint itself rather than a constant, so it cannot claim more than the table takes.
  expect(WHAT_I_SAID_AGENT_SQL).toContain('pg_get_constraintdef(c.oid)');
  expect(WHAT_I_SAID_AGENT_SQL).toContain('security invoker');
  expect(WHAT_I_SAID_AGENT_SQL).toContain('revoke all on function public.portmgr_what_i_said_agents() from public, anon;');
  expect(WHAT_I_SAID_AGENT_SQL).toContain('grant execute on function public.portmgr_what_i_said_agents() to authenticated, service_role;');
});

test('the list RPC filters by Antigravity, and the migration redeploys the current definition', () => {
  const canonical = listFunction(WHAT_I_SAID_FEED_KEY_SQL);
  expect(canonical).toContain("p_agent not in ('claude', 'codex', 'antigravity')");
  expect(listFunction(migration)).toBe(canonical);
  expect(migration.trimStart().startsWith('--')).toBe(true);
  expect(migration).toContain('begin;');
  expect(migration.trimEnd().endsWith('commit;')).toBe(true);
  expect(migration).toContain('grant execute on function public.portmgr_list_what_i_said_prompts(text[], text, text, text, text, integer)\n  to service_role;');
});
