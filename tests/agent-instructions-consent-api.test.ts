import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {resolveAppDataDir} from '../src/appDataDir';
import {installDeviceSharedOutputStyle} from '../src/agentOutputStyleInstaller';
import {installAgentsToZInvocation} from '../src/agentstozInvocationInstaller';
import {AGENT_INSTRUCTIONS_CONSENT_FILE} from '../src/agentInstructionsConsent';
import {AGENT_INSTRUCTIONS_PATH} from '../src/agentInstructionsProtocol';
import {startTestApiServer} from './startTestApiServer';

const roots: string[] = [];
const children: Bun.Subprocess[] = [];
const CAPABILITY = 'c'.repeat(64);
afterEach(async () => {
  for (const child of children.splice(0)) { try { child.kill(); } catch {} await child.exited.catch(() => undefined); }
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

/** A disposable person: its own HOME and app data, the bundled sidecar's capability, the real startup sync. */
function person() {
  const home = mkdtempSync(join(tmpdir(), 'agentstoz-agent-instructions-api-'));
  roots.push(home);
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, {recursive: true});
  for (const command of ['codex', 'claude', 'agentstoz-use-mcp']) {
    const path=join(bin,command);
    writeFileSync(path,'#!/bin/sh\nexit 1\n'); chmodSync(path,0o755);
  }
  const env: Record<string, string | undefined> = {
    ...process.env, PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, HOME: home, HERMES_HOME: undefined,
    APPDATA: join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: join(home, '.config'), NODE_ENV: 'test', PORT: '9000',
    PORTMGR_ALLOWED_ORIGINS: '', PORTMGR_BUNDLED_SIDECAR: '1', PORTMGR_PARENT_PID: String(process.pid),
    PORTMGR_AGENT_RUNTIME_CAPABILITY: CAPABILITY, AGENTSTOZ_SKIP_HERMES_SYNC: '1', AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC: undefined,
    AGENTSTOZ_USE_MCP_PATH: join(bin,'agentstoz-use-mcp'), AGENTSTOZ_SKIP_MCP_CONNECTION_SYNC: '1',
  };
  env.APP_DATA_DIR = resolveAppDataDir(process.platform, env as NodeJS.ProcessEnv, home);
  mkdirSync(env.APP_DATA_DIR, {recursive: true});
  writeFileSync(join(env.APP_DATA_DIR, 'ports.json'), '[]');
  return {home, appData: env.APP_DATA_DIR, env};
}
async function boot(env: Record<string, string | undefined>) {
  const started = await startTestApiServer({cwd: join(import.meta.dir, '..'), env});
  children.push(started.child);
  return started.baseUrl;
}
async function stop() { for (const child of children.splice(0)) { child.kill(); await child.exited.catch(() => undefined); } }
async function call(baseUrl: string, body: unknown, options: {capability?: string | null; method?: string; query?: string} = {}) {
  const headers: Record<string, string> = {Origin: 'http://tauri.localhost', 'Content-Type': 'application/json'};
  if (options.capability !== null) headers['X-AgentsToZ-Agent-Runtime-Capability'] = options.capability ?? CAPABILITY;
  const method = options.method ?? 'POST';
  const response = await fetch(`${baseUrl}${AGENT_INSTRUCTIONS_PATH}${options.query ?? ''}`, {method, headers, ...(method === 'POST' ? {body: JSON.stringify(body)} : {})});
  return {status: response.status, body: await response.json().catch(() => ({})) as any};
}
const claude = (home: string) => join(home, '.claude', 'CLAUDE.md');

test.skipIf(process.platform==='win32')('the combined opt-in registers just the selected AI, and a conflict keeps the skill result', async () => {
  const {home, appData, env} = person();
  const config=join(home,'.claude.json');
  const initial={mcpServers:{other:{command:'/fixture/other',args:[]}},theme:'keep'};
  writeFileSync(config,JSON.stringify(initial));
  const baseUrl=await boot(env);
  const status=await call(baseUrl,{operation:'status',mcpAgent:'claude'});
  expect(status.body).toMatchObject({decided:false,mcp:{agent:'claude',state:'not-configured',skillInstalled:false}});
  expect(JSON.parse(readFileSync(config,'utf8'))).toEqual(initial);
  expect(existsSync(claude(home))).toBe(false);
  const request={operation:'apply',integration:true,englishTranslation:false,mcpAgent:'claude'};
  expect((await call(baseUrl,request,{capability:null})).status).toBe(403);
  expect((await call(baseUrl,{...request,integration:false})).status).toBe(409);
  expect((await call(baseUrl,{...request,mcpAgent:'hermes'})).status).toBe(409);
  expect(existsSync(join(appData,AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);

  const configured=await call(baseUrl,request);
  expect(configured.body).toMatchObject({installed:{integration:true,englishTranslation:false},mcp:{agent:'claude',state:'configured',skillInstalled:true}});
  expect(JSON.parse(readFileSync(config,'utf8'))).toEqual({...initial,mcpServers:{...initial.mcpServers,
    agentstoz_use:{command:join(home,'.agentstoz','bin','agentstoz-use-mcp'),args:[]}}});
  expect(existsSync(join(home,'.codex','config.toml'))).toBe(false);
  const claudeSkill=join(home,'.claude','skills','agentstoz','SKILL.md');
  expect(existsSync(claudeSkill)).toBe(true);
  rmSync(claudeSkill);
  expect((await call(baseUrl,{operation:'status',mcpAgent:'claude'})).body).toMatchObject({
    installed:{integration:true},mcp:{agent:'claude',state:'configured',skillInstalled:false},
  });
  expect((await call(baseUrl,{operation:'status',mcpAgent:'codex'})).body).toMatchObject({
    mcp:{agent:'codex',state:'not-configured',skillInstalled:true},
  });
  expect(existsSync(claudeSkill)).toBe(false);

  const foreign=JSON.stringify({...initial,mcpServers:{...initial.mcpServers,agentstoz_use:{command:'/fixture/replaced-by-user'}}});
  writeFileSync(config,foreign);
  expect((await call(baseUrl,request)).body).toMatchObject({installed:{integration:true},mcp:{agent:'claude',state:'needs-attention',skillInstalled:true}});
  expect(readFileSync(config,'utf8')).toBe(foreign);
},60_000);

test('a fresh HOME boots with nothing installed; consent, removal and a restart after off go through the app route only', async () => {
  const {home, appData, env} = person();
  writeFileSync(join(home, 'keep.md'), 'unrelated\n');
  let baseUrl = await boot(env);
  // The startup sync has run by the time the server answers; it wrote nothing into the AI config.
  expect(existsSync(claude(home))).toBe(false);
  expect(existsSync(join(home, '.claude', 'skills', 'agentstoz'))).toBe(false);
  expect(existsSync(join(home, '.codex', 'AGENTS.md'))).toBe(false);
  expect(existsSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);

  // Only this device's app (its runtime capability) may read or change the choice; an AI's curl may not.
  for (const capability of [null, 'd'.repeat(64)]) expect((await call(baseUrl, {operation: 'apply', integration: true, englishTranslation: true}, {capability})).status).toBe(403);
  expect((await call(baseUrl, {}, {method: 'GET'})).status).toBe(403);
  expect((await call(baseUrl, {}, {query: '?x=1'})).status).toBe(403);
  expect(existsSync(claude(home))).toBe(false);

  const status = await call(baseUrl, {operation: 'status'});
  expect(status.status).toBe(200);
  expect(status.body).toMatchObject({decided: false, installed: {integration: false, englishTranslation: false}});
  expect((await call(baseUrl, {operation: 'apply', integration: true})).status).toBe(409);

  const on = await call(baseUrl, {operation: 'apply', integration: true, englishTranslation: false});
  expect(on.status).toBe(200);
  expect(on.body).toMatchObject({decided: true, integration: 'on', englishTranslation: 'off', installed: {integration: true, englishTranslation: false}});
  expect(readFileSync(claude(home), 'utf8')).toContain('<!-- AgentsToZ invocation:start -->');
  expect(readFileSync(claude(home), 'utf8')).not.toContain('English translation:');
  expect(readFileSync(claude(home), 'utf8')).toContain('## Planning in hours');
  expect(existsSync(join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md'))).toBe(true);

  const off = await call(baseUrl, {operation: 'remove'});
  expect(off.body).toMatchObject({decided: true, integration: 'off', englishTranslation: 'off', installed: {integration: false, englishTranslation: false}});
  expect(readFileSync(claude(home), 'utf8')).toBe('');
  expect(existsSync(join(home, '.claude', 'skills', 'agentstoz'))).toBe(false);

  // Restart: the startup sync reads «off» and puts nothing back.
  await stop();
  baseUrl = await boot(env);
  expect(readFileSync(claude(home), 'utf8')).toBe('');
  expect(existsSync(join(home, '.claude', 'skills', 'agentstoz'))).toBe(false);
  expect((await call(baseUrl, {})).body).toMatchObject({decided: true, integration: 'off'});
  expect(readFileSync(join(home, 'keep.md'), 'utf8')).toBe('unrelated\n');
}, 60_000);

test('a HOME that already ran AgentsToZ boots unchanged and is recorded as grandfathered', async () => {
  const {home, appData, env} = person();
  writeFileSync(join(home, 'seed.txt'), '');
  mkdirSync(join(home, '.claude'), {recursive: true});
  writeFileSync(claude(home), '# Owner rules\n');
  installDeviceSharedOutputStyle({home});
  installAgentsToZInvocation({home});
  const files = [claude(home), join(home, '.codex', 'AGENTS.md'), join(home, '.gemini', 'GEMINI.md'), join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md'), join(home, '.claude', 'commands', 'agentstoz.md')];
  const before = files.map(path => readFileSync(path, 'utf8'));
  const baseUrl = await boot(env);
  expect(files.map(path => readFileSync(path, 'utf8'))).toEqual(before);
  expect(JSON.parse(readFileSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE), 'utf8'))).toMatchObject({version: 1, mode: 'on', englishTranslation: 'on', source: 'grandfathered'});
  expect((await call(baseUrl, {})).body).toMatchObject({decided: true, integration: 'on', englishTranslation: 'on', source: 'grandfathered', installed: {integration: true, englishTranslation: true}});
}, 60_000);
