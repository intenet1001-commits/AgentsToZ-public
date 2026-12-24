import { accessSync, constants, statSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  herdrCliCandidates,
  parseHerdrProcessRows,
  type HerdrCliResult,
  type HerdrCliRunner,
  type HerdrProcessRow,
} from './herdrLaunch';
import { MACOS_INSTALL_HELPER_PATH, macosAppInstallHelperEnv } from './macosAppInstallEnv';

export function resolveHerdrCli(home: string, pathEnv: string | undefined): string | null {
  for (const candidate of herdrCliCandidates(home, pathEnv)) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  return null;
}

/**
 * The CLI only talks to the server's socket, so it needs no more than HOME (the socket lives under
 * ~/.config/herdr) and a PATH. Keeping the rest out means a sidecar started inside a Herdr pane
 * cannot steer these calls to another session with its inherited HERDR_* values.
 */
export function herdrCliEnv(
  bin: string,
  source: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env = macosAppInstallHelperEnv(source);
  env.PATH = `${dirname(bin)}:${MACOS_INSTALL_HELPER_PATH}`;
  const configHome = source.XDG_CONFIG_HOME;
  if (typeof configHome === 'string' && configHome.startsWith('/')) env.XDG_CONFIG_HOME = configHome;
  return env;
}

export function createHerdrCliRunner(bin: string, env: Record<string, string>): HerdrCliRunner {
  return async (args, timeoutMs): Promise<HerdrCliResult> => {
    const child = Bun.spawn([bin, ...args], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(9); } catch { /* already gone */ }
    }, timeoutMs);
    try {
      const [stdout, stderr] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { exitCode: timedOut ? null : child.exitCode, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function listProcessesWithPs(): Promise<HerdrProcessRow[] | null> {
  try {
    const child = Bun.spawn(['/bin/ps', '-axww', '-o', 'pid=,ppid=,args='], {
      env: { PATH: MACOS_INSTALL_HELPER_PATH },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => { try { child.kill(9); } catch { /* gone */ } }, 5_000);
    const stdout = await new Response(child.stdout).text();
    await child.exited;
    clearTimeout(timer);
    if (child.exitCode !== 0) return null;
    const rows = parseHerdrProcessRows(stdout);
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

export async function activateMacApp(appPath: string): Promise<boolean> {
  if (!appPath.endsWith('.app')) return false;
  try {
    const child = Bun.spawn(['/usr/bin/open', '-a', appPath], {
      env: { PATH: MACOS_INSTALL_HELPER_PATH },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(5_000).then(() => false)]);
    return exited && child.exitCode === 0;
  } catch {
    return false;
  }
}

export function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function herdrClientWindowScript(bin: string): string {
  const quoted = `'${bin.replace(/'/g, `'\\''`)}'`;
  return `tell application "Terminal"\n  activate\n  do script ${appleScriptString(`exec ${quoted}`)}\nend tell`;
}

/**
 * Opens Terminal running `herdr`. osascript gets a Dock-like environment: when Terminal is not yet
 * running, the app it launches — and therefore the Herdr server and every pane — must not inherit
 * this sidecar's environment (same rule as src/macosAppInstallEnv.ts).
 * Like the other terminal launches, a slow answer is "unverified", not a failure.
 */
export async function openHerdrClientWindow(
  bin: string,
  source: Readonly<Record<string, string | undefined>>,
  deadlineMs = 4_000,
): Promise<{ verified: boolean; warning?: string }> {
  const child = Bun.spawn(['/usr/bin/osascript', '-e', herdrClientWindowScript(bin)], {
    env: macosAppInstallHelperEnv(source),
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const settled = await Promise.race([child.exited.then(() => true), Bun.sleep(deadlineMs).then(() => false)]);
  if (settled) {
    const stderr = (await new Response(child.stderr).text()).trim();
    if (child.exitCode !== 0) throw new Error(stderr || `터미널 자동화 실패 (exit ${child.exitCode})`);
    return { verified: true };
  }
  const backstop = setTimeout(() => { try { child.kill(9); } catch { /* gone */ } }, 120_000);
  void Promise.all([child.exited, new Response(child.stderr).text().catch(() => '')])
    .catch(() => undefined)
    .finally(() => clearTimeout(backstop));
  return {
    verified: false,
    warning: `Terminal이 ${Math.round(deadlineMs / 1000)}초 안에 응답하지 않아 Herdr 창이 열렸는지 확인하지 못했습니다.`,
  };
}

// ── The Herdr app (src/herdrAppLaunch.ts) and the in-app `herdr` install (src/herdrInstall.ts) ──

/** The Herdr app whose binary (its `herdr-app` CLI) exists and runs, or null. */
export function resolveHerdrApp(candidates: readonly string[]): { appPath: string; binary: string } | null {
  for (const appPath of candidates) {
    const binary = `${appPath}/Contents/MacOS/Herdr`;
    try {
      if (!statSync(binary).isFile()) continue;
      accessSync(binary, constants.X_OK);
      return { appPath, binary };
    } catch { /* not here */ }
  }
  return null;
}

/** GET with a timeout and a size cap; the body is read in chunks so an oversized one stops early. */
export async function fetchBytesBounded(url: string, maxBytes: number, timeoutMs: number): Promise<Uint8Array> {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('파일이 너무 큽니다.');
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new Error('파일이 너무 큽니다.'); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out;
}

/**
 * Writes the binary beside `destination`, then hard-links it into place: `link` fails when anything is already there,
 * so a `herdr` the person installed meanwhile is never replaced. The temporary name is removed either way.
 */
export async function placeExecutableNoClobber(destination: string, bytes: Uint8Array): Promise<'placed' | 'exists'> {
  const { mkdirSync, writeFileSync, linkSync, unlinkSync, chmodSync } = await import('node:fs');
  const dir = dirname(destination);
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  const temp = `${dir}/.herdr-install-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  writeFileSync(temp, bytes, { mode: 0o755, flag: 'wx' });
  try {
    chmodSync(temp, 0o755);
    try { linkSync(temp, destination); return 'placed'; } catch (error: any) {
      if (error?.code === 'EEXIST') return 'exists';
      throw error;
    }
  } finally {
    try { unlinkSync(temp); } catch { /* gone */ }
  }
}

export async function herdrBinaryVersion(binary: string, source: Readonly<Record<string, string | undefined>>): Promise<string | null> {
  const result = await createHerdrCliRunner(binary, macosAppInstallHelperEnv(source))(['--version'], 10_000).catch(() => null);
  if (!result || result.exitCode !== 0) return null;
  return result.stdout.split('\n')[0]?.trim() || null;
}
