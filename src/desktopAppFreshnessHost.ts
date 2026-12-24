import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {macosAppInstallHelperEnv, MACOS_INSTALL_HELPER_PATH} from './macosAppInstallEnv';
import {
  DESKTOP_APPS, parseLsappinfoBuild, parsePsAppRows, probeDesktopAppFacts, readXmlPlistString,
  type AppOpenOutcome, type AppQuitOutcome, type DesktopAppAgent, type DesktopAppFacts, type DesktopAppProbeEffects, type PlistBundleInfo,
} from './desktopAppFreshness';

/**
 * The real, read-only effects behind src/desktopAppFreshness.ts, plus the two the confirmed restart uses (an AppleEvent
 * quit and `open -b`). Every child gets a Dock-like environment (src/macosAppInstallEnv.ts): `open` hands its own
 * environment to the app it starts, and the sidecar's carries PORTMGR_* tokens. All spawns are asynchronous and
 * bounded — a spawnSync here would stall every sidecar request.
 */

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,200}$/;

async function run(command: string[], timeoutMs: number): Promise<{exitCode: number | null; stdout: string; stderr: string} | null> {
  try {
    const child = Bun.spawn(command, {env: {PATH: MACOS_INSTALL_HELPER_PATH}, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'});
    // These are read-only helpers (ps, lsappinfo, plutil); ending a stuck one is safe.
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    try {
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return {exitCode: child.exitCode, stdout, stderr};
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

async function readBundleInfo(path: string): Promise<PlistBundleInfo | null> {
  let text: string;
  try {
    const bytes = readFileSync(path);
    if (bytes.length > 1_000_000) return null;
    text = bytes.toString('utf8');
  } catch { return null; }
  const keys = ['CFBundleIdentifier', 'CFBundleExecutable', 'CFBundleShortVersionString', 'CFBundleVersion'] as const;
  let values: (string | null)[];
  if (text.startsWith('<?xml') || text.startsWith('<plist')) {
    values = keys.map(key => readXmlPlistString(text, key));
  } else {
    // Binary plist: plutil reads one key at a time.
    values = await Promise.all(keys.map(async key => {
      const result = await run(['/usr/bin/plutil', '-extract', key, 'raw', '-o', '-', path], 2_000);
      return result?.exitCode === 0 && result.stdout.trim() ? result.stdout.trim() : null;
    }));
  }
  const [bundleId, executable, shortVersion, build] = values as [string | null, string | null, string | null, string | null];
  return {bundleId, executable, shortVersion, build};
}

export const realDesktopAppProbeEffects = (): DesktopAppProbeEffects => ({
  platform: process.platform,
  home: homedir(),
  now: () => Date.now(),
  exists: path => existsSync(path),
  mtimeMs: path => { try { return statSync(path).mtimeMs; } catch { return null; } },
  listDir: path => { try { return readdirSync(path); } catch { return null; } },
  readText: path => { try { const bytes = readFileSync(path); return bytes.length > 64_000 ? null : bytes.toString('utf8'); } catch { return null; } },
  readBundleInfo,
  listProcesses: async () => {
    const result = await run(['/bin/ps', '-axww', '-o', 'pid=,etime=,comm='], 5_000);
    if (!result || result.exitCode !== 0) return null;
    const rows = parsePsAppRows(result.stdout);
    return rows.length ? rows : null;
  },
  runningBuild: async pid => {
    const result = await run(['/usr/bin/lsappinfo', 'info', '-only', 'CFBundleVersion', String(pid)], 3_000);
    return result?.exitCode === 0 ? parseLsappinfoBuild(result.stdout) : null;
  },
});

export function readDesktopAppFacts(agent: DesktopAppAgent): Promise<DesktopAppFacts> {
  return probeDesktopAppFacts(agent, realDesktopAppProbeEffects());
}

/**
 * `if application id … is running then tell … to quit` — the ⌘Q AppleEvent. The `is running` guard matters: a bare
 * `tell application` would launch an app that already quit, only to quit it again. No signal is sent to the app.
 */
export function gracefulQuitScript(bundleId: string): string {
  if (!BUNDLE_ID.test(bundleId)) throw new Error('invalid bundle id');
  return `if application id "${bundleId}" is running then\n  tell application id "${bundleId}" to quit\nend if`;
}

export const DESKTOP_APP_QUIT_REPLY_DEADLINE_MS = 10_000;
export const DESKTOP_APP_OPEN_DEADLINE_MS = 10_000;

/**
 * Past the deadline osascript is not ended: the AppleEvent may still be delivered (the app may be asking the person,
 * or the Automation consent prompt may be showing). Only a 120 s backstop ends the helper — never the app.
 */
export async function quitMacAppGracefully(bundleId: string): Promise<AppQuitOutcome> {
  try {
    const child = Bun.spawn(['/usr/bin/osascript', '-e', gracefulQuitScript(bundleId)], {
      env: macosAppInstallHelperEnv(process.env), stdin: 'ignore', stdout: 'ignore', stderr: 'pipe',
    });
    const stderr = new Response(child.stderr).text().catch(() => '');
    const backstop = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 120_000);
    void child.exited.finally(() => clearTimeout(backstop));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      child.exited.then(code => code, () => null),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), DESKTOP_APP_QUIT_REPLY_DEADLINE_MS); }),
    ]);
    if (timer) clearTimeout(timer);
    if (exited === 'timeout') return {kind: 'timeout'};
    return {kind: 'exited', exitCode: exited, stderr: await stderr};
  } catch {
    return {kind: 'spawn-error'};
  }
}

export async function openMacAppByBundleId(bundleId: string): Promise<AppOpenOutcome> {
  if (!BUNDLE_ID.test(bundleId)) return {kind: 'spawn-error'};
  try {
    const child = Bun.spawn(['/usr/bin/open', '-b', bundleId], {env: macosAppInstallHelperEnv(process.env), stdin: 'ignore', stdout: 'ignore', stderr: 'ignore'});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exited = await Promise.race([
      child.exited.then(code => code, () => null),
      new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), DESKTOP_APP_OPEN_DEADLINE_MS); }),
    ]);
    if (timer) clearTimeout(timer);
    return exited === 'timeout' ? {kind: 'timeout'} : {kind: 'exited', exitCode: exited};
  } catch {
    return {kind: 'spawn-error'};
  }
}

export const desktopAppBundleId = (agent: DesktopAppAgent) => DESKTOP_APPS[agent].bundleId;
