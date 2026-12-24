/**
 * A Claude account's weekly figure is not limited to Workrooms (2026-11-24, the person: 「워크룸에 한정되면 안 되지」).
 * The status-line hook leaves one small file per CLI setup folder, wherever that Claude runs; the Mac shows it for the
 * account that owns the folder, while the folder still runs our hook and still holds the login this process first saw.
 */
import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {CLAUDE_ACCOUNT_OBSERVATION_MAX_AGE_MS, ClaudeAccountUsageReader, claudeAccountObservationFile, latestClaudeAccountUsage} from '../src/claudeAccountWeeklyUsage';
import {CliAccountManager} from '../src/cliAccountManager';
import {HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {CliAccountStore} from '../src/cliAccountStore';
import {weeklyAccountFigure} from '../src/weeklyAccountUsage';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import type {WorkroomWeeklyUsageResult} from '../src/workroomWeeklyUsageReader';

const repoRoot = join(import.meta.dir, '..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'atz-claude-account-weekly-'))); roots.push(root);
  const app = join(root, 'app'); mkdirSync(app, {mode: 0o700}); mkdirSync(join(root, '.claude'));
  const host = new WeeklyUsageHost({home: root, appDataDir: app, python: Bun.which('python3'), available: () => true, codex: async () => ({rateLimits: null})});
  return {root, app, host, settings: join(root, '.claude', 'settings.json')};
}
const account = () => `acct_${randomUUID()}`;
/** One status-line event of a Claude that runs outside any Workroom: only what a terminal session's environment has. */
async function event(command: string, percent: number, env: Record<string, string>, resetsAt?: number, fiveHour?: {used_percentage: number; resets_at?: number}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGENTSTOZ_|CLAUDE_|ANTHROPIC_)/.test(key))) as Record<string, string>;
  const payload = {session_id: randomUUID(), rate_limits: {seven_day: {used_percentage: 100 - percent, ...(resetsAt ? {resets_at: resetsAt} : {})}, ...(fiveHour ? {five_hour: fiveHour} : {})}, secret: 'DO-NOT-STORE'};
  const p = Bun.spawn(['/bin/sh', '-c', command], {stdin: new Blob([JSON.stringify(payload)]), stdout: 'pipe', stderr: 'pipe', env: {...clean, ...env}});
  await new Response(p.stdout).text(); return p.exited;
}
async function connected() {
  const f = fixture(); writeFileSync(f.settings, JSON.stringify({statusLine: {type: 'command', command: "printf 'original-line'"}}));
  await f.host.perform({operation: 'connect', provider: 'claude'});
  return {...f, command: JSON.parse(readFileSync(f.settings, 'utf8')).statusLine.command as string, accounts: join(f.host.root, 'accounts')};
}
const unix = process.platform !== 'win32' && !!Bun.which('python3');

test.skipIf(!unix)('a Claude outside any Workroom leaves its figure under its own setup folder, and nothing when its login is replaced', async () => {
  const f = await connected(), added = join(f.root, 'added'); mkdirSync(added, {mode: 0o700});
  expect(await event(f.command, 71, {HOME: f.root, CLAUDE_CONFIG_DIR: added})).toBe(0);
  expect(await event(f.command, 13, {HOME: f.root})).toBe(0);
  const own = JSON.parse(readFileSync(join(f.accounts, claudeAccountObservationFile(join(f.root, '.claude'))), 'utf8'));
  expect(own).toMatchObject({version: 1, provider: 'claude', configDirectory: join(f.root, '.claude'), buckets: [{label: '주간', remainingPercent: 13, resetsAt: null}]});
  const other = readFileSync(join(f.accounts, claudeAccountObservationFile(added)), 'utf8');
  expect(JSON.parse(other).buckets[0].remainingPercent).toBe(71);
  expect(other).not.toContain('DO-NOT-STORE');
  expect(Object.keys(JSON.parse(other)).sort()).toEqual(['buckets', 'checkedAt', 'configDirectory', 'provider', 'session', 'version']);
  // No five-hour window in the event: `session` is null, never a guess from the weekly figure.
  expect(JSON.parse(other).session).toBeNull();
  // An API key, a token or another provider is not that folder's login: its figure is not the account's.
  const keyed = join(f.root, 'keyed'); mkdirSync(keyed, {mode: 0o700});
  for (const name of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK']) await event(f.command, 50, {HOME: f.root, CLAUDE_CONFIG_DIR: keyed, [name]: 'x'});
  expect(existsSync(join(f.accounts, claudeAccountObservationFile(keyed)))).toBe(false);
  expect(readdirSync(f.accounts).filter(name => name.endsWith('.json'))).toHaveLength(2);
});

test.skipIf(!unix)('the Mac shows that figure for the account that owns the folder, only while the folder runs our hook and holds the same login', async () => {
  const f = await connected(), added = join(f.root, 'added'); mkdirSync(added, {mode: 0o700});
  const id = account(); let identity: string | null = 'login-1', hooked = true, skew = 0;
  const reader = new ClaudeAccountUsageReader({appDataDir: f.app, now: () => Date.now() + skew, connected: () => hooked,
    source: asked => asked === id ? {configDirectory: added, identity} : asked === HOST_CLI_ACCOUNT_ID ? {configDirectory: join(f.root, '.claude'), identity: 'mac-login'} : null});
  expect(reader.status(id)).toMatchObject({state: 'waiting', buckets: [], checkedAt: null, reason: '이 계정으로 Claude를 쓰면 표시됩니다.'});
  await event(f.command, 71, {HOME: f.root, CLAUDE_CONFIG_DIR: added}, Math.floor(Date.now() / 1000) + 3 * 86400);
  await event(f.command, 13, {HOME: f.root});
  const ready = reader.status(id);
  expect(ready).toMatchObject({provider: 'claude', accountId: id, state: 'ready', buckets: [{label: '주간', remainingPercent: 71}]});
  expect(ready.reason).toBe('이 계정으로 실행한 Claude에서 본 값입니다.');
  expect(reader.status(HOST_CLI_ACCOUNT_ID)).toMatchObject({state: 'ready', buckets: [{remainingPercent: 13}], reason: '이 Mac 원래 로그인으로 실행한 Claude에서 본 값입니다.'});
  expect(reader.status(account())).toMatchObject({state: 'waiting', buckets: []});
  // The folder no longer runs our hook, or holds no readable login: nothing is attributed.
  hooked = false; expect(reader.status(id)).toMatchObject({state: 'waiting', buckets: []}); hooked = true;
  identity = null; expect(reader.status(id).state).toBe('waiting'); identity = 'login-1';
  // Older than fifteen minutes is an earlier value; older than a week, or past its reset, is not this week's figure.
  skew = 20 * 60_000; expect(reader.status(id)).toMatchObject({state: 'stale', buckets: [{remainingPercent: 71}], reason: '이 계정으로 실행한 Claude에서 본 이전 값입니다.'});
  skew = 4 * 86400_000; expect(reader.status(id).state).toBe('waiting');
  skew = CLAUDE_ACCOUNT_OBSERVATION_MAX_AGE_MS + 60_000; expect(reader.status(HOST_CLI_ACCOUNT_ID).state).toBe('waiting');
  skew = 0; expect(reader.status(id).state).toBe('ready');
  // The login in the folder changed: what was seen before the change is not the new login's. Its next use gives a figure.
  identity = 'login-2'; expect(reader.status(id)).toMatchObject({state: 'waiting', buckets: []});
  expect(reader.status(id).state).toBe('waiting');
  await Bun.sleep(20); await event(f.command, 40, {HOME: f.root, CLAUDE_CONFIG_DIR: added});
  expect(reader.status(id)).toMatchObject({state: 'ready', buckets: [{remainingPercent: 40}]});
  // A file that names another folder, or one others can read, proves nothing.
  const path = join(f.accounts, claudeAccountObservationFile(added)), good = readFileSync(path, 'utf8');
  writeFileSync(path, JSON.stringify({...JSON.parse(good), configDirectory: join(f.root, '.claude')})); expect(reader.status(id).state).toBe('waiting');
  writeFileSync(path, good); expect(reader.status(id).state).toBe('ready');
  chmodSync(path, 0o644); expect(reader.status(id).state).toBe('waiting');
  expect(() => reader.status('not an account')).toThrow('사용량 조회 계정');
});

test('one figure per account, whichever saw it last; with neither, the wait is not limited to a Workroom', () => {
  const result = (over: Partial<WorkroomWeeklyUsageResult>): WorkroomWeeklyUsageResult => ({provider: 'claude', accountId: 'acct_a', state: 'waiting', reason: '워크룸 사용량 관측을 기다리고 있습니다.', buckets: [], checkedAt: null, ...over});
  const bucket = (remainingPercent: number) => [{label: '주간' as const, remainingPercent, resetsAt: null}];
  const workroom = result({state: 'ready', reason: 'w', buckets: bucket(30), checkedAt: '2026-11-24T00:10:00.000Z'});
  const own = result({state: 'ready', reason: 'a', buckets: bucket(20), checkedAt: '2026-11-24T00:20:00.000Z'});
  expect(latestClaudeAccountUsage(workroom, own)).toBe(own);
  expect(latestClaudeAccountUsage({...workroom, checkedAt: '2026-11-24T00:30:00.000Z'}, own).buckets[0]!.remainingPercent).toBe(30);
  expect(latestClaudeAccountUsage(workroom, result({}))).toBe(workroom);
  expect(latestClaudeAccountUsage(result({}), own)).toBe(own);
  const neither = latestClaudeAccountUsage(result({}), result({reason: '이 계정으로 Claude를 쓰면 표시됩니다.'}));
  expect(neither).toMatchObject({state: 'waiting', buckets: [], checkedAt: null, reason: '이 계정으로 Claude를 쓰면 표시됩니다.'});
  expect(neither.reason).not.toContain('워크룸');
  // What the phone and the dock say while waiting names Claude, not the Workroom.
  expect(weeklyAccountFigure({provider: 'claude', label: 'A', macDefault: false, state: 'waiting', remaining: null, reset: null, at: null}, Date.now())).toBe('Claude를 쓰면 표시');
});

test('the account manager names each Claude account’s setup folder and the login it holds, and nothing for an unknown account', async () => {
  const f = fixture(), store = new CliAccountStore(f.app), added = await store.create('claude', 'A', randomUUID());
  const manager = new CliAccountManager({store, executable: () => '/fixture/claude', probe: async () => 'signed-in', env: {HOME: f.root, PATH: '/usr/bin'}});
  expect(manager.claudeUsageSource(account())).toBeNull();
  expect(manager.claudeUsageSource(HOST_CLI_ACCOUNT_ID)).toEqual({configDirectory: join(f.root, '.claude'), identity: null});
  writeFileSync(join(f.root, '.claude.json'), JSON.stringify({oauthAccount: {accountUuid: 'uuid-mac'}}), {mode: 0o600});
  writeFileSync(join(store.directory(added.id), '.claude.json'), JSON.stringify({oauthAccount: {accountUuid: 'uuid-added'}}), {mode: 0o600});
  const mac = manager.claudeUsageSource(HOST_CLI_ACCOUNT_ID)!, other = manager.claudeUsageSource(added.id)!;
  expect(other.configDirectory).toBe(store.directory(added.id));
  expect(mac.identity).toMatch(/^[0-9a-f]{64}$/); expect(other.identity).toMatch(/^[0-9a-f]{64}$/);
  expect(mac.identity).not.toBe(other.identity);
  // A digest only: never the account id itself.
  expect(JSON.stringify([mac, other])).not.toContain('uuid-');
});

test('source contract: the Mac asks the combined reader everywhere it answers a Claude account’s figure', () => {
  const api = readFileSync(join(repoRoot, 'api-server.ts'), 'utf8');
  expect(api).toContain('const observed=latestClaudeAccountUsage(workroomWeeklyUsage.status(\'claude\',id),claudeAccountUsage.status(id));');
  // Without a hook or Workroom figure, the account's own `/usage` report (src/claudeUsageReport.ts, 2026-12-17).
  expect(api).toContain('const report=withClaudeUsageReport(observed,claudeUsageReport(id));');
  expect(api).toContain('claudeReport:()=>claudeUsageReport(HOST_CLI_ACCOUNT_ID),');
  expect(api).toContain('createAccountUsageReader({groups:usageAccountGroups,claude:claudeAccountWeekly,codex:codexAccountUsage,agy:agyAccountWeekly})');
  expect(api).toContain('claudeGroupObservation(group,claudeAccountWeekly)');
  expect(api.match(/workroomWeeklyUsage\.status\('claude'/g)).toHaveLength(1);
});

test('the dock runs in its own window too: every local route its components call is one that window may call', () => {
  // 「아젠투지 호출」 is a separate window the app lets call only a few routes. The account route is not one of them, so
  // the dock's account lines read 「계정 정보 확인 안 됨」 for ever there (2026-11-24, the person's screenshot).
  const rust = readFileSync(join(repoRoot, 'src-tauri/src/voice_popout.rs'), 'utf8');
  const allowed = rust.match(/if label==LABEL \{return matches!\(path,([^)]*)\)&&method=="POST";\}/)?.[1]?.match(/"[^"]+"/g)?.map(s => s.slice(1, -1)) ?? [];
  expect(allowed).toContain('/api/agent-runtime/weekly-usage');
  expect(allowed).not.toContain('/api/agent-runtime/terminals/accounts');
  expect(allowed.some(path => path.startsWith('/api/agent-runtime/terminals'))).toBe(false);
  const lib = readFileSync(join(repoRoot, 'src-tauri/src/lib.rs'), 'utf8');
  expect(lib).toContain('if path == PHONE_PILOT_PATH { return cfg!(target_os = "macos") && label == voice_popout::LABEL && method == "POST"; }');
  // Named routes only, so a new call cannot hide behind a built-up string.
  const routes: Record<string, string> = {WEEKLY_USAGE_PATH: '/api/agent-runtime/weekly-usage'};
  const calls: string[] = [];
  for (const file of readdirSync(join(repoRoot, 'src/components')).filter(name => /^Dock.*\.tsx$/.test(name)).map(name => join('src/components', name)).concat('src/VoicePopoutApp.tsx')) {
    for (const match of readFileSync(join(repoRoot, file), 'utf8').matchAll(/terminalLocalRequest\(\s*([^,)]+)/g)) calls.push(`${file}: ${match[1]!.trim()}`);
  }
  expect(calls.length).toBeGreaterThan(5);
  for (const call of calls) {
    const name = call.split(': ')[1]!;
    if (name === 'PHONE_PILOT_PATH') continue; // allowed for this window by its own line in lib.rs, checked above
    expect(routes[name], call).toBeDefined();
    expect(allowed, call).toContain(routes[name]!);
  }
  const usage = readFileSync(join(repoRoot, 'src/weeklyUsage.ts'), 'utf8');
  expect(usage).toContain("export const WEEKLY_USAGE_PATH='/api/agent-runtime/weekly-usage';");
  // The names come through the usage route: a read with exactly the agent, answering names, aliases and this Mac's default.
  const api = readFileSync(join(repoRoot, 'api-server.ts'), 'utf8'), start = api.indexOf("if(body?.operation==='account-choices'){"), block = api.slice(start, api.indexOf("if(body?.operation==='managed-accounts'){", start));
  expect(start).toBeGreaterThan(api.indexOf('if(url.pathname===WEEKLY_USAGE_PATH){'));
  expect(block).toContain("Object.keys(body).length!==2||!cliAccountAgent(body.agent)");
  expect(block).toContain('return Response.json({accounts,aliases:cliAccountManager.aliases(body.agent,accounts),defaults:cliAccountManager.defaults(body.agent,[])},{headers:noStore});');
  expect(block).not.toMatch(/manage\(|setMacDefault|create|remove|login/);
  expect(readFileSync(join(repoRoot, 'src/components/DockWeeklyUsage.tsx'), 'utf8')).toContain("terminalLocalRequest(WEEKLY_USAGE_PATH,{operation:'account-choices',agent})");
});

test.skipIf(!unix)('hook v6 keeps the five-hour window next to the weekly figure, and the account reader hands it on (사용량 tab)', async () => {
  const f = await connected(), reset = Math.floor(Date.now() / 1000) + 3 * 3600;
  expect(await event(f.command, 52, {HOME: f.root}, undefined, {used_percentage: 37.5, resets_at: reset})).toBe(0);
  const file = JSON.parse(readFileSync(join(f.accounts, claudeAccountObservationFile(join(f.root, '.claude'))), 'utf8'));
  expect(file.buckets).toEqual([{label: '주간', remainingPercent: 52, resetsAt: null}]);
  expect(file.session).toEqual({remainingPercent: 62.5, resetsAt: reset});
  // The Mac-wide file the dock reads carries it too, and its weekly buckets stay weekly-only.
  const mac = JSON.parse(readFileSync(join(f.host.root, 'claude.json'), 'utf8'));
  expect([mac.buckets.length, mac.session]).toEqual([1, {remainingPercent: 62.5, resetsAt: reset}]);
  const reader = new ClaudeAccountUsageReader({appDataDir: f.app, source: () => ({configDirectory: join(f.root, '.claude'), identity: 'login-a'}), connected: () => true});
  const read = reader.status(HOST_CLI_ACCOUNT_ID);
  expect([read.state, read.buckets[0]?.remainingPercent, read.session]).toEqual(['ready', 52, {remaining: 62.5, reset}]);
  // A malformed window is dropped on its own; the weekly figure still reads.
  const path = join(f.accounts, claudeAccountObservationFile(join(f.root, '.claude')));
  writeFileSync(path, JSON.stringify({...file, session: {remainingPercent: 140, resetsAt: reset}}), {mode: 0o600});
  const bad = reader.status(HOST_CLI_ACCOUNT_ID);
  expect([bad.state, bad.session]).toEqual(['ready', null]);
});
