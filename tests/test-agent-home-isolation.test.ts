import {expect,test} from 'bun:test';
// Not imported from the preload: importing it would clear them itself and hide a missing bunfig preload.
const AGENT_HOME_VARIABLES = ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'HERMES_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'];

// Regression (2026-12-14): a verify run from a Codex shell wrote the real ~/.codex/config.toml through CODEX_HOME.
test('agent home variables never reach a test or a child it spawns', async () => {
  for (const name of AGENT_HOME_VARIABLES) expect(process.env[name]).toBeUndefined();
  const child = Bun.spawn(['/usr/bin/env'], {env: {...process.env, HOME: '/tmp/scratch-home'}, stdout: 'pipe'});
  const out = await new Response(child.stdout).text();
  await child.exited;
  for (const name of AGENT_HOME_VARIABLES) expect(out).not.toMatch(new RegExp(`^${name}=`, 'm'));
});
