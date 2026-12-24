import { execFile } from 'node:child_process';
import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { posixShellQuote } from './deviceGitRunner';
import { resolveCodexDesktopAccessibilityHelper } from './codexDesktopProjectSubmit';
import { EXTERNAL_PROVIDER_APPS, parseOmherAgent, type ExternalProviderApp, type ExternalProviderAppLaunch, type OmherAgent, type OmherAutoCreateReason } from './externalProviderApps';
import { latestOmherTerminal, openOmherAgentTerminal, type OmherHelperExit } from './omherNewTerminal';
import { readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';

export { latestOmherTerminal } from './omherNewTerminal';

function run(program: string, args: string[], home: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { env: { HOME: home, PATH: '/usr/bin:/bin' }, cwd: home, encoding: 'utf8', timeout, maxBuffer: 128 * 1024 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

async function installedProviderApp(app: ExternalProviderApp, home: string): Promise<{ bundle: string; binary: string; listTerminals: boolean } | null> {
  const { bundleId, bundleName, executable } = EXTERNAL_PROVIDER_APPS[app];
  for (const root of ['/Applications', join(home, 'Applications')]) {
    const bundle = join(root, bundleName);
    const binary = join(bundle, 'Contents/MacOS', executable);
    try {
      if (!statSync(binary).isFile()) continue;
      accessSync(binary, constants.X_OK);
      const plist = join(bundle, 'Contents/Info.plist');
      const actual = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist], home, 1500);
      if (actual.trim() !== bundleId) continue;
      let listTerminals = false;
      if (app === 'omher') {
        const version = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist], home, 1500).catch(() => '');
        const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
        if (match) {
          const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
          listTerminals = major > 1 || (major === 1 && (minor > 3 || (minor === 3 && patch >= 6)));
        }
      }
      return { bundle, binary, listTerminals };
    } catch { /* Check the other standard installation directory. */ }
  }
  return null;
}

/** The bundled helper's `omher-new-terminal` (src-tauri/native/codex-accessibility-helper/omher_terminal.c). A helper
 * that never started did nothing, so it reads as an older helper (exit 64), not as an unknown outcome. */
export function omherHelperRunner(helper: string, bundle: string, home: string) {
  return (cwd: string, agent: OmherAgent) => new Promise<OmherHelperExit>(resolve => {
    execFile(helper, ['omher-new-terminal', '--app', bundle, '--folder', cwd, '--agent', agent],
      { env: { HOME: home, PATH: '/usr/bin:/bin' }, cwd: '/', encoding: 'utf8', timeout: 25_000, maxBuffer: 16 * 1024 },
      (error, stdout) => {
        if (!error) return resolve({ stdout, code: 0 });
        const failure = error as NodeJS.ErrnoException & { code?: unknown; signal?: string | null; killed?: boolean };
        if (typeof failure.code === 'string') return resolve({ stdout: '', code: 64 });
        resolve({ stdout: String(stdout ?? ''), code: typeof failure.code === 'number' ? failure.code : null,
          signal: failure.signal ?? null, timedOut: failure.killed === true });
      });
  });
}

export async function launchExternalProviderApp(app: ExternalProviderApp, home: string, cwd?: string,
  options: { agent?: OmherAgent } = {}): Promise<{ launch: ExternalProviderAppLaunch; reason?: OmherAutoCreateReason }> {
  if (options.agent !== undefined && (!parseOmherAgent(options.agent) || !cwd)) throw new Error('omher에서 열 AI와 프로젝트를 확인하세요.');
  const installed = await installedProviderApp(app, home);
  if (!installed) throw new Error(`${EXTERNAL_PROVIDER_APPS[app].label}을 찾지 못했습니다. 설치 위치를 확인하세요.`);
  if (options.agent && cwd) {
    // An omher that cannot list its terminals cannot confirm a new one either: the folder dialog's steps, as before.
    if (!installed.listTerminals) return { launch: 'folder-required' };
    const helper = resolveCodexDesktopAccessibilityHelper();
    const result = await openOmherAgentTerminal(realpathSync(cwd), home, options.agent, {
      listTerminals: async () => JSON.parse(await run(installed.binary, ['ls', '--json'], home, 2000)) as unknown,
      openOmher: async link => { await run('/usr/bin/open', ['-a', installed.bundle, ...(link ? [link] : [])], home, 5000); },
      runHelper: helper ? omherHelperRunner(helper, installed.bundle, home) : null,
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      now: () => Date.now(),
    });
    return result.launch === 'folder-required' ? { launch: result.launch, ...(result.reason ? { reason: result.reason } : {}) }
      : { launch: result.launch };
  }
  let terminal: string | null = null;
  if (installed.listTerminals && cwd) {
    try {
      const rows: unknown = JSON.parse(await run(installed.binary, ['ls', '--json'], home, 2000));
      terminal = latestOmherTerminal(rows, realpathSync(cwd), home, realpathSync);
    } catch { /* Older builds can still open the app's own folder picker. */ }
  }
  if (cwd && !terminal) return { launch: 'folder-required' };
  const args = ['-a', installed.bundle];
  if (terminal) args.push(`omher://terminal/${terminal}`);
  try {
    await run('/usr/bin/open', args, home, 5000);
    return { launch: terminal ? 'terminal-requested' : 'app-requested' };
  } catch { return { launch: 'unconfirmed' }; }
}

/** Omher's local bots are Hermes profiles with a config.yaml. Read names only. */
export function localOmherProfiles(home: string): string[] {
  const hermesHome = join(home, '.hermes');
  const hasConfig = (folder: string) => {
    try { return lstatSync(folder).isDirectory() && lstatSync(join(folder, 'config.yaml')).isFile(); }
    catch { return false; }
  };
  let names: string[] = [];
  const profiles = join(hermesHome, 'profiles');
  try {
    if (lstatSync(hermesHome).isDirectory() && lstatSync(profiles).isDirectory()) {
      names = readdirSync(profiles, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name !== 'default'
          && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(entry.name) && hasConfig(join(profiles, entry.name)))
        .map(entry => entry.name).sort();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return hasConfig(hermesHome) ? ['default', ...names] : names;
}

export function omherProfileCommand(home: string, cwd: string, profile: unknown, omh: string | null): string {
  if (typeof profile !== 'string' || !localOmherProfiles(home).includes(profile)) {
    throw new Error('이 Mac에서 선택한 Hermes 프로필을 찾지 못했습니다.');
  }
  if (!omh || !isAbsolute(omh)) throw new Error('이 Mac에서 oh-my-hermes CLI(omh)를 찾지 못했습니다.');
  const hermesHome = profile === 'default' ? join(home, '.hermes') : join(home, '.hermes', 'profiles', profile);
  if ([cwd, omh, hermesHome].some(path => /[\x00-\x1f\x7f]/.test(path))) {
    throw new Error('이 프로젝트에서 터미널에 붙여넣을 실행 명령을 만들 수 없습니다.');
  }
  const args = ['/usr/bin/env', `HERMES_HOME=${hermesHome}`, omh, '--hermes-home', hermesHome];
  return `cd -- ${posixShellQuote(cwd)} && ${args.map(posixShellQuote).join(' ')}`;
}

export function projectOmherProfile(appDataDir: string, targetId: string, update?: { profile: string | null }): string | null {
  const path = join(appDataDir, `omher-profile-v1-${targetId}.json`);
  if (update) {
    writePrivateFileAtomically(appDataDir, path, JSON.stringify(update.profile));
    return update.profile;
  }
  const saved = readPrivateFileStrict(path);
  const profile: unknown = saved === null ? null : JSON.parse(saved);
  return typeof profile === 'string' ? profile : null;
}
