import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  compareBundleVersions, confirmThenRestartDesktopApp, decideDesktopAppFreshness, desktopAppRestartConfirmText,
  desktopAppRestartExceptionBody, desktopAppRestartHttpBody, desktopAppStaleFields, DESKTOP_APP_RESTART_NO_ANSWER, normalizeDesktopAppRestartResponse,
  normalizeStaleDesktopApp, parseLsappinfoBuild, parsePsAppRows, parsePsElapsedSeconds, probeDesktopAppFacts,
  readXmlPlistString, restartDesktopApp,
  type AppOpenOutcome, type AppQuitOutcome, type DesktopAppFacts, type DesktopAppProbeEffects, type PlistBundleInfo, type StaleDesktopApp,
} from '../src/desktopAppFreshness';
import {gracefulQuitScript} from '../src/desktopAppFreshnessHost';
import {codexDesktopLaunchNotice, codexDesktopLaunchSentence, codexOpenModeSummary} from '../src/codexDesktopProjectBinding';
import {projectCodexLaunchMessage, projectCodexPrimaryAction} from '../src/projectLaunchPolicy';
import {DesktopAppFreshnessNotice} from '../src/DesktopAppFreshnessNotice';

const root = join(import.meta.dir, '..');
const seoulDay = (ms: number) => new Intl.DateTimeFormat('ko-KR', {month: 'long', day: 'numeric', timeZone: 'Asia/Seoul'}).format(new Date(ms));
// The measured 3호 state, 2026-11-10: launched Nov 4 07:19:57, Sparkle staged 26.1029.61003 on Nov 6 07:36 (KST).
const NOV4 = Date.parse('2026-11-04T07:19:57+09:00');
const NOV6 = Date.parse('2026-11-06T07:37:01+09:00');
const NOV2 = Date.parse('2026-11-02T19:26:57+09:00');
const NOW = Date.parse('2026-11-10T13:30:00+09:00');

const installed = (build = '24141', shortVersion = '26.1027.61615', infoPlistMtimeMs: number | null = NOV2) => ({
  path: '/Applications/ChatGPT.app', bundleId: 'com.openai.codex', executable: 'ChatGPT', shortVersion, build, infoPlistMtimeMs,
});
const codexFacts = (over: Partial<DesktopAppFacts> = {}): DesktopAppFacts => ({
  platformSupported: true,
  installed: installed(),
  running: [{pid: 47721, startedAtMs: NOV4, build: '24141'}],
  pending: {mechanism: 'sparkle', shortVersion: '26.1029.61003', build: '24614', stagedAtMs: NOV6},
  ...over,
});

describe('staleness decision (injected clock, plist and process facts)', () => {
  test('the measured case: running since Nov 4 with a Sparkle update staged Nov 6 is stale and says so plainly', () => {
    const result = decideDesktopAppFreshness('codex', codexFacts(), seoulDay);
    expect(result).toMatchObject({state: 'stale', agent: 'codex', label: 'Codex 앱', pid: 47721, reasons: ['update-pending'],
      runningVersion: '24141', installedVersion: '26.1027.61615', pendingVersion: '26.1029.61003', restartable: true});
    expect(result.state === 'stale' && result.notice).toBe(
      'Codex 앱이 11월 4일부터 켜져 있어 11월 6일에 받아 둔 새 버전(26.1029.61003)이 아직 적용되지 않았습니다. 앱을 다시 시작하기 전에는 새 버전·새 모델이 보이지 않을 수 있습니다.');
  });
  test('a bundle replaced while running (launch-time build older than the installed one) is stale', () => {
    const result = decideDesktopAppFreshness('codex', codexFacts({installed: installed('24614', '26.1029.61003', NOV6), pending: null}), seoulDay);
    expect(result).toMatchObject({state: 'stale', reasons: ['installed-newer'], installedVersion: '26.1029.61003'});
    expect(result.state === 'stale' && result.notice).toBe(
      'Codex 앱이 11월 4일부터 켜져 있어 설치된 새 버전(26.1029.61003)이 아직 반영되지 않았습니다. 앱을 다시 시작하기 전에는 새 버전·새 모델이 보이지 않을 수 있습니다.');
  });
  test('a long uptime alone is never a notice; neither is a staged update that is not newer', () => {
    expect(decideDesktopAppFreshness('codex', codexFacts({pending: null}))).toEqual({agent: 'codex', state: 'fresh'});
    // Claude on 3호: ShipItState still points at the update it already installed.
    expect(decideDesktopAppFreshness('codex', codexFacts({pending: {mechanism: 'squirrel', shortVersion: '26.1027.61615', build: '24141', stagedAtMs: NOV6}}))).toEqual({agent: 'codex', state: 'fresh'});
    expect(decideDesktopAppFreshness('codex', codexFacts({pending: {mechanism: 'sparkle', shortVersion: null, build: '24000', stagedAtMs: NOV6}}))).toEqual({agent: 'codex', state: 'fresh'});
    // Non-numeric versions prove nothing.
    expect(decideDesktopAppFreshness('codex', codexFacts({pending: {mechanism: 'sparkle', shortVersion: 'beta', build: 'abc', stagedAtMs: NOV6}}))).toEqual({agent: 'codex', state: 'fresh'});
  });
  test('not running, unreadable process list, unreadable probe, not installed and other platforms claim nothing', () => {
    expect(decideDesktopAppFreshness('codex', codexFacts({running: []})).state).toBe('not-running');
    expect(decideDesktopAppFreshness('codex', codexFacts({running: null})).state).toBe('unknown');
    expect(decideDesktopAppFreshness('codex', {...codexFacts(), installed: null, unreadable: true}).state).toBe('unknown');
    expect(decideDesktopAppFreshness('codex', codexFacts({installed: null})).state).toBe('not-installed');
    expect(decideDesktopAppFreshness('codex', {platformSupported: false, installed: null, running: null, pending: null}).state).toBe('unsupported');
  });
  test('without a launch-time build, only an Info.plist rewritten more than a minute after launch counts — worded as a file change', () => {
    const unknownBuild = [{pid: 7, startedAtMs: NOV4, build: null}];
    expect(decideDesktopAppFreshness('codex', codexFacts({running: unknownBuild, pending: null, installed: installed('24141', '26.1027.61615', NOV4 + 30_000)})).state).toBe('fresh');
    const changed = decideDesktopAppFreshness('codex', codexFacts({running: unknownBuild, pending: null, installed: installed('24141', '26.1027.61615', NOV6)}), seoulDay);
    expect(changed).toMatchObject({state: 'stale', reasons: ['bundle-changed-after-launch']});
    expect(changed.state === 'stale' && changed.notice).toContain('그 뒤(11월 6일) 바뀐 앱 파일이 아직 반영되지 않았습니다');
    // A known launch-time build that equals the installed one outweighs a touched plist.
    expect(decideDesktopAppFreshness('codex', codexFacts({pending: null, installed: installed('24141', '26.1027.61615', NOV6)})).state).toBe('fresh');
  });
  test('two running copies: the oldest is described, but no restart is offered', () => {
    const result = decideDesktopAppFreshness('codex', codexFacts({running: [{pid: 9, startedAtMs: NOV6, build: '24141'}, {pid: 47721, startedAtMs: NOV4, build: '24141'}]}), seoulDay);
    expect(result).toMatchObject({state: 'stale', pid: 47721, restartable: false});
  });
  test('version comparison is dotted-numeric and refuses to guess', () => {
    expect(compareBundleVersions('24614', '24141')).toBe(1);
    expect(compareBundleVersions('4.23118.1', '4.23118.1')).toBe(0);
    expect(compareBundleVersions('1.136.1', '1.145.2')).toBe(-1);
    expect(compareBundleVersions('1.2', '1.2.0')).toBe(0);
    expect(compareBundleVersions('1.2b', '1.3')).toBeNull();
    expect(compareBundleVersions(null, '1')).toBeNull();
  });
});

describe('read-only fact parsing', () => {
  test('ps rows keep paths with spaces; etime forms parse; lsappinfo NULL is no build', () => {
    expect(parsePsElapsedSeconds('06-07:12:03')).toBe(6 * 86_400 + 7 * 3_600 + 12 * 60 + 3);
    expect(parsePsElapsedSeconds('10:00:11')).toBe(36_011);
    expect(parsePsElapsedSeconds('03:07')).toBe(187);
    expect(parsePsElapsedSeconds('soon')).toBeNull();
    expect(parsePsAppRows('  615 07-19:18:44 /Applications/Visual Studio Code.app/Contents/MacOS/Code\n47721 06-07:12:03 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT\ngarbage\n'))
      .toEqual([{pid: 615, elapsedSeconds: 7 * 86_400 + 19 * 3_600 + 18 * 60 + 44, command: '/Applications/Visual Studio Code.app/Contents/MacOS/Code'},
        {pid: 47721, elapsedSeconds: 6 * 86_400 + 7 * 3_600 + 12 * 60 + 3, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'}]);
    expect(parseLsappinfoBuild('"CFBundleVersion"="24141"\n')).toBe('24141');
    expect(parseLsappinfoBuild('"CFBundleVersion"=[ NULL ] \n')).toBeNull();
  });
  test('XML plist strings, entities decoded', () => {
    const xml = '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key>\n\t<string>com.openai.codex</string><key>CFBundleName</key><string>A &amp; B</string></dict></plist>';
    expect(readXmlPlistString(xml, 'CFBundleIdentifier')).toBe('com.openai.codex');
    expect(readXmlPlistString(xml, 'CFBundleName')).toBe('A & B');
    expect(readXmlPlistString(xml, 'CFBundleVersion')).toBeNull();
  });
});

/** An in-memory macOS: files, directories, mtimes and processes. */
function fakeMac(input: {files: Record<string, string>; bundles: Record<string, PlistBundleInfo>; mtimes?: Record<string, number>;
  processes?: {pid: number; elapsedSeconds: number; command: string}[] | null; builds?: Record<number, string | null>; platform?: string}): DesktopAppProbeEffects {
  const paths = [...Object.keys(input.files), ...Object.keys(input.bundles)];
  return {
    platform: input.platform ?? 'darwin', home: '/Users/me', now: () => NOW,
    exists: path => paths.includes(path),
    mtimeMs: path => input.mtimes?.[path] ?? null,
    listDir: path => {
      const prefix = `${path}/`;
      const names = new Set(paths.filter(p => p.startsWith(prefix)).map(p => p.slice(prefix.length).split('/')[0]!));
      return names.size ? [...names] : null;
    },
    readText: path => input.files[path] ?? null,
    readBundleInfo: async path => input.bundles[path] ?? null,
    listProcesses: async () => input.processes === undefined ? [] : input.processes,
    runningBuild: async pid => input.builds?.[pid] ?? null,
  };
}
const codexBundle: PlistBundleInfo = {bundleId: 'com.openai.codex', executable: 'ChatGPT', shortVersion: '26.1027.61615', build: '24141'};
const SPARKLE = '/Users/me/Library/Caches/com.openai.codex/org.sparkle-project.Sparkle/Installation';

describe('probe (fake filesystem and process list)', () => {
  test('finds the running main process (not helpers), its launch build, and the Sparkle-staged bundle', async () => {
    const staged = `${SPARKLE}/JzAtdaXbT/p2R873Akd/ChatGPT.app/Contents/Info.plist`;
    const facts = await probeDesktopAppFacts('codex', fakeMac({
      files: {[`${SPARKLE}/JzAtdaXbT/ED1BF07C.delta`]: 'x'},
      bundles: {'/Applications/ChatGPT.app/Contents/Info.plist': codexBundle,
        [staged]: {...codexBundle, shortVersion: '26.1029.61003', build: '24614'},
        // Another app's staged bundle in the same tree is not Codex's update.
        [`${SPARKLE}/zz/yy/Other.app/Contents/Info.plist`]: {bundleId: 'com.example.other', executable: 'O', shortVersion: '9', build: '99999'}},
      mtimes: {'/Applications/ChatGPT.app/Contents/Info.plist': NOV2, [staged]: NOV6},
      processes: [
        {pid: 47721, elapsedSeconds: (NOW - NOV4) / 1000, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'},
        {pid: 47805, elapsedSeconds: 100, command: '/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/156/Helpers/Codex (Service).app/Contents/MacOS/Codex (Service)'},
        {pid: 4587, elapsedSeconds: 100, command: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'},
      ],
      builds: {47721: '24141'},
    }));
    expect(facts).toEqual({platformSupported: true, installed: installed(), running: [{pid: 47721, startedAtMs: NOV4, build: '24141'}],
      pending: {mechanism: 'sparkle', shortVersion: '26.1029.61003', build: '24614', stagedAtMs: NOV6}});
    expect(decideDesktopAppFreshness('codex', facts, seoulDay).state).toBe('stale');
  });
  test('a full-archive Sparkle update keeps its build-date Info.plist mtime: 「받아 둔」 uses the time it was unpacked, not the build date', async () => {
    const stagingDir = `${SPARKLE}/Ab12Cd/Ef34Gh`;
    const staged = `${stagingDir}/ChatGPT.app/Contents/Info.plist`;
    const OCT29 = Date.parse('2026-10-29T03:00:00+09:00');
    const facts = await probeDesktopAppFacts('codex', fakeMac({
      files: {},
      bundles: {'/Applications/ChatGPT.app/Contents/Info.plist': codexBundle, [staged]: {...codexBundle, shortVersion: '26.1029.61003', build: '24614'}},
      // ditto/unzip restore the archive's mtimes on the files; the folder they were unpacked into is dated now.
      mtimes: {'/Applications/ChatGPT.app/Contents/Info.plist': NOV2, [staged]: OCT29, [stagingDir]: NOV6},
      processes: [{pid: 47721, elapsedSeconds: (NOW - NOV4) / 1000, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'}],
      builds: {47721: '24141'},
    }));
    expect(facts.pending?.stagedAtMs).toBe(NOV6);
    const decided = decideDesktopAppFreshness('codex', facts, seoulDay);
    expect(decided.state === 'stale' && decided.notice).toContain('11월 6일에 받아 둔 새 버전(26.1029.61003)');
  });
  test('Squirrel: a ShipIt state counts only when its update bundle still exists, targets this install and is newer', async () => {
    const shipIt = '/Users/me/Library/Caches/com.anthropic.claudefordesktop.ShipIt/ShipItState.plist';
    const claude: PlistBundleInfo = {bundleId: 'com.anthropic.claudefordesktop', executable: 'Claude', shortVersion: '4.23118.1', build: '4.23118.1'};
    const state = (update: string, target = 'file:///Applications/Claude.app/') => JSON.stringify({bundleIdentifier: 'com.anthropic.claudefordesktop',
      launchAfterInstallation: true, targetBundleURL: target, updateBundleURL: `file:///Users/me/Library/Caches/com.anthropic.claudefordesktop.ShipIt/${update}/Claude.app/`});
    const base = {'/Applications/Claude.app/Contents/Info.plist': claude};
    const processes = [{pid: 88795, elapsedSeconds: 600, command: '/Applications/Claude.app/Contents/MacOS/Claude'}];
    // The installed update leaves its state behind (measured on 3호): no claim.
    const leftover = await probeDesktopAppFacts('claude', fakeMac({files: {[shipIt]: state('update.hbDCr5x')}, bundles: base, processes, builds: {88795: '4.23118.1'}}));
    expect(leftover.pending).toBeNull();
    const pendingPath = '/Users/me/Library/Caches/com.anthropic.claudefordesktop.ShipIt/update.new1/Claude.app/Contents/Info.plist';
    const withUpdate = {...base, [pendingPath]: {...claude, shortVersion: '4.24000.0', build: '4.24000.0'}};
    const pending = await probeDesktopAppFacts('claude', fakeMac({files: {[shipIt]: state('update.new1')}, bundles: withUpdate, processes, builds: {88795: '4.23118.1'}, mtimes: {[shipIt]: NOV6}}));
    expect(pending.pending).toEqual({mechanism: 'squirrel', shortVersion: '4.24000.0', build: '4.24000.0', stagedAtMs: NOV6});
    const otherTarget = await probeDesktopAppFacts('claude', fakeMac({files: {[shipIt]: state('update.new1', 'file:///Users/me/Applications/Claude.app/')}, bundles: withUpdate, processes}));
    expect(otherTarget.pending).toBeNull();
  });
  test('an unreadable process list is unknown, not 「not running」; other platforms are unsupported', async () => {
    const facts = await probeDesktopAppFacts('codex', fakeMac({files: {}, bundles: {'/Applications/ChatGPT.app/Contents/Info.plist': codexBundle}, processes: null}));
    expect(facts.running).toBeNull();
    expect(decideDesktopAppFreshness('codex', facts).state).toBe('unknown');
    expect((await probeDesktopAppFacts('codex', fakeMac({files: {}, bundles: {}, platform: 'linux'}))).platformSupported).toBe(false);
  });
});

/** A simulated clock and app: the restart sees the app go away, the update install, and a new process come up. */
function simulatedRestart(script: {
  quit?: AppQuitOutcome; exitsAfterMs?: number | null; installsAfterMs?: number | null; open?: AppOpenOutcome; relaunchAfterMs?: number | null;
  before?: DesktopAppFacts;
}) {
  let now = NOW;
  const calls: string[] = [];
  let quitAt: number | null = null, openedAt: number | null = null;
  const before = script.before ?? codexFacts();
  const deps = {
    now: () => now,
    sleep: async (ms: number) => { now += ms; },
    facts: async (): Promise<DesktopAppFacts> => {
      calls.push('facts');
      if (quitAt === null) return before;
      const exited = script.exitsAfterMs !== null && now >= quitAt + (script.exitsAfterMs ?? 1_000);
      const installedNew = exited && script.installsAfterMs !== null && now >= quitAt + (script.installsAfterMs ?? 3_000);
      const relaunched = openedAt !== null && script.relaunchAfterMs !== null && now >= openedAt + (script.relaunchAfterMs ?? 1_000);
      return {
        platformSupported: true,
        installed: installedNew ? installed('24614', '26.1029.61003', now) : installed(),
        running: [...(exited ? [] : before.running!), ...(relaunched ? [{pid: 51000, startedAtMs: openedAt!, build: installedNew ? '24614' : '24141'}] : [])],
        pending: installedNew ? null : before.pending,
      };
    },
    quit: async (bundleId: string): Promise<AppQuitOutcome> => { calls.push(`quit:${bundleId}`); quitAt = now; return script.quit ?? {kind: 'exited', exitCode: 0, stderr: ''}; },
    open: async (bundleId: string): Promise<AppOpenOutcome> => { calls.push(`open:${bundleId}`); openedAt = now; return script.open ?? {kind: 'exited', exitCode: 0}; },
    formatDay: seoulDay,
  };
  return {deps, calls, elapsed: () => now - NOW};
}

describe('confirmation gate — nothing is read or quit without an explicit yes', () => {
  test('no confirm, a truthy non-true confirm, or no pid: refused before any read, quit or open', async () => {
    for (const confirm of [undefined, false, 'true', 1, {}]) {
      const sim = simulatedRestart({});
      const result = await restartDesktopApp({agent: 'codex', confirm, pid: 47721}, sim.deps);
      expect(result).toMatchObject({status: 'failed', code: 'DESKTOP_APP_RESTART_CONFIRMATION_REQUIRED', quit: 'not-attempted', reopen: 'not-attempted'});
      expect(sim.calls).toEqual([]);
    }
    const sim = simulatedRestart({});
    expect(await restartDesktopApp({agent: 'codex', confirm: true}, sim.deps)).toMatchObject({code: 'DESKTOP_APP_RESTART_TARGET_REQUIRED'});
    expect(sim.calls).toEqual([]);
    expect(desktopAppRestartHttpBody('codex', await restartDesktopApp({agent: 'codex'}, sim.deps))).toMatchObject({status: 428, body: {success: false}});
  });
  test('a different pid than the notice named, a fresh app, or two copies: refused without quitting', async () => {
    const other = simulatedRestart({});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 1234}, other.deps)).toMatchObject({code: 'DESKTOP_APP_RESTART_TARGET_CHANGED', quit: 'not-attempted'});
    expect(other.calls).toEqual(['facts']);
    const fresh = simulatedRestart({before: codexFacts({pending: null})});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, fresh.deps)).toMatchObject({code: 'DESKTOP_APP_RESTART_TARGET_CHANGED'});
    expect(fresh.calls).toEqual(['facts']);
    const two = simulatedRestart({before: codexFacts({running: [{pid: 47721, startedAtMs: NOV4, build: '24141'}, {pid: 9, startedAtMs: NOV6, build: '24141'}]})});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, two.deps)).toMatchObject({code: 'DESKTOP_APP_RESTART_AMBIGUOUS'});
    expect(two.calls).toEqual(['facts']);
  });
  test('the screen asks first: a declined (or failing) confirmation sends nothing; yes sends exactly one request', async () => {
    const stale = decideDesktopAppFreshness('codex', codexFacts(), seoulDay) as StaleDesktopApp;
    const sent: number[] = [];
    const restart = async (target: StaleDesktopApp) => { sent.push(target.pid); return {status: 'confirmed' as const, message: 'ok'}; };
    const asked: string[] = [];
    expect(await confirmThenRestartDesktopApp(stale, async message => { asked.push(message); return false; }, restart)).toBeNull();
    expect(await confirmThenRestartDesktopApp(stale, async () => { throw new Error('dialog'); }, restart)).toBeNull();
    expect(sent).toEqual([]);
    expect(asked[0]).toBe(desktopAppRestartConfirmText(stale));
    expect(asked[0]).toContain('Codex 앱을 종료한 뒤 다시 열까요?');
    expect(asked[0]).toContain('강제 종료는 하지 않습니다');
    expect(await confirmThenRestartDesktopApp(stale, async () => true, restart)).toEqual({status: 'confirmed', message: 'ok'});
    expect(sent).toEqual([47721]);
    // No answer is unknown, never retried.
    let attempts = 0;
    expect(await confirmThenRestartDesktopApp(stale, async () => true, async () => { attempts += 1; throw new Error('network'); })).toBe(DESKTOP_APP_RESTART_NO_ANSWER);
    expect(attempts).toBe(1);
    expect(await confirmThenRestartDesktopApp({...stale, restartable: false}, async () => true, restart)).toBeNull();
  });
  test('the notice renders its restart button without starting anything; two copies get manual guidance instead', () => {
    const stale = decideDesktopAppFreshness('codex', codexFacts(), seoulDay) as StaleDesktopApp;
    let calls = 0;
    const html = renderToStaticMarkup(React.createElement(DesktopAppFreshnessNotice, {stale, testId: 'n', restart: async () => { calls += 1; return {status: 'confirmed' as const, message: ''}; }}));
    expect(html).toContain('Codex 앱이 11월 4일부터 켜져 있어');
    expect(html).toContain('Codex 앱 다시 시작');
    expect(calls).toBe(0);
    const manual = renderToStaticMarkup(React.createElement(DesktopAppFreshnessNotice, {stale: {...stale, restartable: false}, testId: 'n', restart: async () => ({status: 'confirmed' as const, message: ''})}));
    expect(manual).not.toContain('Codex 앱 다시 시작');
    expect(manual).toContain('직접 종료한 뒤 다시 여세요');
  });
  test('the HTTP route answers an unconfirmed request before any lock, and no MCP tool, phone action or Workroom route reaches it', () => {
    const api = readFileSync(join(root, 'api-server.ts'), 'utf8');
    const route = api.slice(api.indexOf('url.pathname === "/api/desktop-app/restart"'), api.indexOf('url.pathname === "/api/open-code-app" && req.method === "POST"'));
    expect(route.indexOf('if (input?.confirm !== true)')).toBeGreaterThan(0);
    expect(route.indexOf('if (input?.confirm !== true)')).toBeLessThan(route.indexOf('withCodexProjectLaunchLock'));
    expect(route.indexOf('if (input?.confirm !== true)')).toBeLessThan(route.indexOf('desktopAppRestartsInFlight.add'));
    for (const file of ['agentstoz-use-mcp-server.ts', 'src/remoteControlCore.ts', 'src/workroomAppRoute.ts', 'src-tauri/src/lib.rs']) {
      expect(readFileSync(join(root, file), 'utf8')).not.toContain('desktop-app/restart');
    }
  });
});

describe('graceful restart (simulated clock) — 3-state, never a signal', () => {
  test('quit → wait for the app to close → wait for the staged update → open → new process on the new version: confirmed', async () => {
    const sim = simulatedRestart({exitsAfterMs: 2_000, installsAfterMs: 6_000, relaunchAfterMs: 1_500});
    const result = await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, sim.deps);
    expect(result).toMatchObject({status: 'confirmed', code: 'DESKTOP_APP_RESTARTED', quit: 'confirmed', reopen: 'confirmed',
      message: 'Codex 앱을 다시 시작했습니다 · 지금 버전 26.1029.61003.'});
    expect(result.freshness).toEqual({agent: 'codex', state: 'fresh'});
    // Opened only once the installer replaced the bundle, never before the old process was gone.
    const quit = sim.calls.indexOf('quit:com.openai.codex'), open = sim.calls.indexOf('open:com.openai.codex');
    expect(quit).toBeGreaterThan(0);
    expect(open).toBeGreaterThan(quit);
    expect(sim.calls.filter(call => call.startsWith('quit:') || call.startsWith('open:'))).toEqual(['quit:com.openai.codex', 'open:com.openai.codex']);
    expect(desktopAppRestartHttpBody('codex', result)).toEqual({status: 200, body: {success: true, verified: true, agent: 'codex',
      code: 'DESKTOP_APP_RESTARTED', quit: 'confirmed', reopen: 'confirmed', message: result.message}});
  });
  test('the quit script is the ⌘Q AppleEvent guarded by 「is running」 — it cannot launch an app that already quit', () => {
    expect(gracefulQuitScript('com.openai.codex')).toBe('if application id "com.openai.codex" is running then\n  tell application id "com.openai.codex" to quit\nend if');
    expect(() => gracefulQuitScript('com.openai.codex" to quit\ndo shell script "x')).toThrow();
    const host = readFileSync(join(root, 'src/desktopAppFreshnessHost.ts'), 'utf8');
    const quit = host.slice(host.indexOf('export async function quitMacAppGracefully'), host.indexOf('export async function openMacAppByBundleId'));
    expect(quit).not.toMatch(/SIGKILL|kill\(9\)|process\.kill/);
    // Only osascript's own 120 s backstop may be ended — and that is the helper, not the app.
    expect(quit.match(/\.kill\(/g)?.length).toBe(1);
    expect(quit).toContain('child.kill()');
  });
  test('Automation not allowed (-1743) or the person cancelled (-128): failed, nothing reopened', async () => {
    const denied = simulatedRestart({quit: {kind: 'exited', exitCode: 1, stderr: 'execution error: Not authorized to send Apple events to ChatGPT. (-1743)'}});
    const result = await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, denied.deps);
    expect(result).toMatchObject({status: 'failed', code: 'DESKTOP_APP_QUIT_NOT_AUTHORIZED', quit: 'failed', reopen: 'not-attempted'});
    expect(result.message).toContain('⌘Q로 직접 종료');
    expect(denied.calls.some(call => call.startsWith('open:'))).toBe(false);
    expect(desktopAppRestartHttpBody('codex', result)).toMatchObject({status: 409, body: {success: false, error: result.message}});
    const cancelled = simulatedRestart({quit: {kind: 'exited', exitCode: 1, stderr: 'User canceled. (-128)'}});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, cancelled.deps)).toMatchObject({status: 'failed', code: 'DESKTOP_APP_QUIT_CANCELED'});
  });
  test('the app never closes (a quit confirmation is showing): unknown — not killed, not reopened', async () => {
    const sim = simulatedRestart({exitsAfterMs: null});
    const result = await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, sim.deps);
    expect(result).toMatchObject({status: 'unknown', code: 'DESKTOP_APP_QUIT_UNCONFIRMED', quit: 'unconfirmed', reopen: 'not-attempted'});
    expect(result.message).toContain('강제로 종료하지 않았고 다시 열지도 않았습니다');
    expect(sim.calls.some(call => call.startsWith('open:'))).toBe(false);
    expect(desktopAppRestartHttpBody('codex', result)).toMatchObject({status: 200, body: {success: true, verified: false, warning: result.message}});
    // A quit whose AppleEvent reply is late is not a failure either: the wait decides.
    const late = simulatedRestart({quit: {kind: 'timeout'}, exitsAfterMs: 4_000});
    expect((await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, late.deps)).quit).toBe('confirmed');
  });
  test('the staged update does not install in time: reopened, but unknown — and it says the update is still waiting', async () => {
    const sim = simulatedRestart({installsAfterMs: null});
    const result = await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, sim.deps);
    expect(result).toMatchObject({status: 'unknown', code: 'DESKTOP_APP_RESTARTED_UPDATE_UNCONFIRMED', quit: 'confirmed', reopen: 'confirmed'});
    expect(result.message).toContain('새 버전 적용은 확인하지 못했습니다');
    expect(result.message).toContain('받아 둔 새 버전(26.1029.61003)이 아직 적용되지 않았습니다');
  });
  test('reopen fails: failed with where to open it; reopen silent: unknown', async () => {
    const failed = simulatedRestart({open: {kind: 'exited', exitCode: 1}});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, failed.deps)).toMatchObject({status: 'failed', code: 'DESKTOP_APP_REOPEN_FAILED', quit: 'confirmed', reopen: 'failed'});
    const silent = simulatedRestart({relaunchAfterMs: null});
    expect(await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, silent.deps)).toMatchObject({status: 'unknown', code: 'DESKTOP_APP_REOPEN_UNCONFIRMED', reopen: 'requested'});
  });
  test('a reused pid with another start time is not the old app; the whole restart stays inside the 75 s budget', async () => {
    const sim = simulatedRestart({exitsAfterMs: null, installsAfterMs: null, relaunchAfterMs: null});
    await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, sim.deps);
    expect(sim.elapsed()).toBeLessThanOrEqual(75_000);
    const reuse = simulatedRestart({});
    const facts = reuse.deps.facts;
    let quitSeen = false;
    reuse.deps.quit = async () => { quitSeen = true; return {kind: 'exited', exitCode: 0, stderr: ''}; };
    reuse.deps.facts = async () => quitSeen
      ? {...codexFacts({pending: null, installed: installed('24614', '26.1029.61003', NOW)}), running: [{pid: 47721, startedAtMs: reuse.deps.now() - 500, build: '24614'}]}
      : facts();
    const result = await restartDesktopApp({agent: 'codex', confirm: true, pid: 47721}, reuse.deps);
    expect(result.quit).toBe('confirmed');
  });
});

describe('honest wording: continued vs new', () => {
  test('the default 「열기」 that reopened the latest thread says it continued that conversation, not that it opened a new one', () => {
    const reopened = codexDesktopLaunchNotice({projectApplied: true, mode: 'reopened'});
    expect(reopened).toEqual({severity: 'success', message: '새 대화가 아니라 이 프로젝트의 기존 Codex 대화를 이어서 열도록 Mac 앱에 요청했습니다'});
    expect(codexDesktopLaunchNotice({projectApplied: true, mode: 'new'}).message).toBe('새 Codex 대화를 Mac 앱에 열도록 요청했습니다');
    expect(codexDesktopLaunchNotice({projectApplied: true, mode: 'prepared'}).message).toContain('첫 Codex 대화를 새로 준비해');
    // An unconfirmed binding still warns, whatever the mode.
    expect(codexDesktopLaunchNotice({projectApplied: false, mode: 'reopened'}).severity).toBe('warning');
    expect(projectCodexLaunchMessage({mode: 'reopened', projectConfirmed: true, deliveryRequested: true, selectionVerified: false}))
      .toBe('새 대화가 아니라 이 프로젝트의 기존(가장 최근) Codex 대화를 이어서 열도록 Mac의 Codex 앱에 요청했습니다. 새로 시작하려면 「새 대화」를 누르세요.');
    expect(projectCodexLaunchMessage({mode: 'prepared', projectConfirmed: true, deliveryRequested: true, selectionVerified: false})).toContain('열기 요청을 보냈습니다');
    expect(codexOpenModeSummary('reopened', 'Demo')).toBe('Codex 앱에서 Demo의 기존 대화를 이어서 열도록 요청했습니다(새 대화가 아닙니다).');
    expect(codexOpenModeSummary('new', 'Demo')).toBe('Codex 앱에서 Demo 새 대화를 열도록 요청했습니다.');
    expect(codexOpenModeSummary(undefined, 'Demo')).toBeNull();
  });
  test('the 「새 대화」 status line is one sentence: a projectNote that already ends with a period gets no second one', () => {
    const note = '등록된 프로젝트 선택은 확인했지만, 새 채팅의 프로젝트 소속과 작업 폴더는 아직 확인되지 않았습니다.';
    expect(codexDesktopLaunchSentence({mode: 'new', projectApplied: false, projectNote: note})).toBe(note);
    expect(codexDesktopLaunchSentence({mode: 'new', projectApplied: true})).toBe('새 Codex 대화를 Mac 앱에 열도록 요청했습니다.');
    expect(codexDesktopLaunchSentence({mode: 'new', projectApplied: false})).toBe('Codex 앱 열기를 요청했지만 채팅의 프로젝트 소속과 작업 폴더는 확인되지 않았습니다.');
  });
  test('the default intent is unchanged and a clearly labeled 「새 대화」 path uses mode new', () => {
    expect(projectCodexPrimaryAction('found', true)).toEqual({label: 'Mac의 Codex 앱에서 이어 열기', enabled: true, intent: 'continue'});
    const app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
    expect(app).toContain("const result = await API.openCodeApp('codex', context.workingPath!, 'prepare');");
    const fresh = app.slice(app.indexOf('const newProjectCodexConversation'), app.indexOf('const restartStaleDesktopApp'));
    expect(fresh).toContain("API.openCodeApp('codex', context.workingPath!, 'new')");
    expect(fresh).toContain("result.mode !== 'new'");
    const actions = readFileSync(join(root, 'src/ProjectLaunchActions.tsx'), 'utf8');
    expect(actions).toContain("'Codex 앱에서 새 대화'");
    expect(actions).toContain("callbacks.current.onCodexNew!()");
    // MCP/OPS callers hear the same distinction and get the stale notice in `warnings`.
    const api = readFileSync(join(root, 'api-server.ts'), 'utf8');
    expect(api).toContain("'warning', 'staleAppNotice'].map(key => publicText(result[key]))");
    expect(api).toContain('codexOpenModeSummary(result.mode, project.projectName)');
  });
});

describe('what the screens trust', () => {
  test('a stale record survives normalization; anything malformed is dropped, unknown keys are not kept', () => {
    const stale = decideDesktopAppFreshness('codex', codexFacts(), seoulDay) as StaleDesktopApp;
    const fields = desktopAppStaleFields(stale);
    expect(fields).toEqual({appFreshness: stale, staleAppNotice: stale.notice});
    expect(desktopAppStaleFields({agent: 'codex', state: 'fresh'})).toEqual({});
    expect(desktopAppStaleFields(null)).toEqual({});
    expect(normalizeStaleDesktopApp({...stale, extra: '/Users/me/secret'})).toEqual(stale);
    expect(normalizeStaleDesktopApp({...stale, agent: 'hermes'})).toBeNull();
    expect(normalizeStaleDesktopApp({...stale, pid: -1})).toBeNull();
    expect(normalizeStaleDesktopApp({...stale, notice: ''})).toBeNull();
    expect(normalizeStaleDesktopApp({...stale, reasons: ['old']})).toBeNull();
    expect(normalizeStaleDesktopApp({...stale, state: 'fresh'})).toBeNull();
    expect(normalizeStaleDesktopApp(null)).toBeNull();
  });
  test('an exception in the route is failed only before the quit went out; after it, unknown (the app may already be closed)', () => {
    const before = desktopAppRestartExceptionBody('codex', false);
    expect(before.status).toBe(500);
    expect(normalizeDesktopAppRestartResponse(before.status, before.body)).toMatchObject({status: 'failed', code: 'DESKTOP_APP_RESTART_FAILED'});
    expect(String(before.body.error)).toContain('아무것도 종료하지 않았습니다');
    const after = desktopAppRestartExceptionBody('codex', true);
    expect(after.status).toBe(200);
    expect(normalizeDesktopAppRestartResponse(after.status, after.body)).toMatchObject({status: 'unknown', code: 'DESKTOP_APP_RESTART_INTERRUPTED'});
    expect(String(after.body.warning)).toContain('자동으로 다시 시도하지 않습니다');
    // The route records the quit before it is sent and reports a throw through this one function.
    const api = readFileSync(join(root, 'api-server.ts'), 'utf8');
    const route = api.slice(api.indexOf('url.pathname === "/api/desktop-app/restart"'), api.indexOf('url.pathname === "/api/open-code-app" && req.method === "POST"'));
    expect(route).toContain('quit: (bundleId: string) => { quitSent = true; return quitMacAppGracefully(bundleId); }');
    expect(route).toContain('desktopAppRestartExceptionBody(agent, quitSent)');
    expect(route).not.toContain("code: 'DESKTOP_APP_RESTART_FAILED'");
  });
  test('restart answers map to the 3 states', () => {
    expect(normalizeDesktopAppRestartResponse(200, {success: true, verified: true, message: '다시 시작했습니다'})).toEqual({status: 'confirmed', message: '다시 시작했습니다'});
    expect(normalizeDesktopAppRestartResponse(200, {success: true, verified: false, warning: '확인 못 함', code: 'X'})).toEqual({status: 'unknown', code: 'X', message: '확인 못 함'});
    expect(normalizeDesktopAppRestartResponse(409, {success: false, error: '권한 없음'})).toEqual({status: 'failed', message: '권한 없음'});
    expect(normalizeDesktopAppRestartResponse(200, {success: true})).toEqual({status: 'unknown', message: '앱을 다시 시작했는지 확인하지 못했습니다.'});
    expect(DESKTOP_APP_RESTART_NO_ANSWER.status).toBe('unknown');
  });
});

describe('Workroom `@` app route receipt', () => {
  test('a stale app that received the hand-off is named in the receipt; nothing is added otherwise', async () => {
    const {normalizeWorkroomAppDispatchResult, workroomAppReceipt} = await import('../src/workroomAppRoute');
    const stale = decideDesktopAppFreshness('codex', codexFacts(), seoulDay) as StaleDesktopApp;
    const result = normalizeWorkroomAppDispatchResult(200, {success: true, projectApplied: true, ...desktopAppStaleFields(stale)});
    expect(result.staleAppNotice).toBe(stale.notice);
    expect(workroomAppReceipt({agent: 'codex', targetLabel: 'Demo', result, clipboard: 'copied', bypassRequested: false})).toEndWith(stale.notice);
    const plain = normalizeWorkroomAppDispatchResult(200, {success: true, projectApplied: true});
    expect(plain.staleAppNotice).toBeUndefined();
    expect(workroomAppReceipt({agent: 'codex', targetLabel: 'Demo', result: plain, clipboard: 'copied', bypassRequested: false})).not.toContain('켜져 있어');
  });
});
