/**
 * Whether a Mac app is running right now, read without starting it (`lsappinfo find`). The phone's 「이 창 열기」 may
 * only switch to a window that already exists: a session whose app is not running has no window to bring forward, and a
 * phone press must never launch an app, install one, or open a download page on the Mac (2026-11-28 — the phone's
 * shared navigation still started the ChatGPT app through its `codex://` link and opened Orca's download page).
 *
 * `unknown` (lsappinfo failed or timed out) is not `running`: callers refuse on anything else.
 */
export const MAC_SESSION_APP_BUNDLES = {
  codex: 'com.openai.codex',
  cmux: 'com.cmuxterm.app',
  orca: 'com.stablyai.orca',
} as const;
export type MacSessionApp = keyof typeof MAC_SESSION_APP_BUNDLES;
export type MacAppPresence = 'running' | 'not-running' | 'unknown';
export interface MacAppPresenceDeps {
  platform: NodeJS.Platform;
  run(argv: readonly string[], timeoutMs: number): Promise<{code: number; stdout: string}>;
}

/** `lsappinfo find bundleid=…` exits 0 either way; a running app prints one `ASN:` line per process. */
export function macAppPresenceFromLsappinfo(result: {code: number; stdout: string} | null): MacAppPresence {
  if (!result || result.code !== 0) return 'unknown';
  const lines = result.stdout.split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length) return 'not-running';
  return lines.every(line => /^ASN:0x[0-9a-f]+-0x[0-9a-f]+-/i.test(line)) ? 'running' : 'unknown';
}

export async function macAppPresence(app: MacSessionApp, deps: MacAppPresenceDeps): Promise<MacAppPresence> {
  if (deps.platform !== 'darwin') return 'unknown';
  const result = await deps.run(['/usr/bin/lsappinfo', 'find', `bundleid=${MAC_SESSION_APP_BUNDLES[app]}`], 3_000).catch(() => null);
  return macAppPresenceFromLsappinfo(result);
}

export const bunMacAppPresenceDeps: MacAppPresenceDeps = {
  platform: process.platform,
  async run(argv, timeoutMs) {
    const child = Bun.spawn([...argv], {stdin: 'ignore', stdout: 'pipe', stderr: 'ignore'});
    const timer = setTimeout(() => child.kill(), timeoutMs);
    try {
      const stdout = await new Response(child.stdout).text();
      return {code: await child.exited, stdout};
    } finally { clearTimeout(timer); }
  },
};

/**
 * The bundle id of the app in front right now (`lsappinfo front`, then `lsappinfo info -only bundleid`), or null when it
 * cannot be read. Read-only: it never starts or raises an app.
 */
export async function frontmostBundleId(deps: MacAppPresenceDeps): Promise<string | null> {
  if (deps.platform !== 'darwin') return null;
  const front = await deps.run(['/usr/bin/lsappinfo', 'front'], 3_000).catch(() => null);
  const asn = front?.code === 0 ? /^ASN:0x[0-9a-f]+-0x[0-9a-f]+:?$/i.exec(front.stdout.trim())?.[0].replace(/:$/, '') : undefined;
  if (!asn) return null;
  const info = await deps.run(['/usr/bin/lsappinfo', 'info', '-only', 'bundleid', asn], 3_000).catch(() => null);
  const id = info?.code === 0 ? /"CFBundleIdentifier"="([A-Za-z0-9.-]{1,200})"/.exec(info.stdout)?.[1] : undefined;
  return id ?? null;
}
