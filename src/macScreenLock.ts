/**
 * Whether this Mac's screen is locked right now, read from `ioreg -n Root -d1` (no prompt, no Keychain, ~20 ms).
 *
 * Used for one sentence only (iPhone QA 2026-11-10): AgentsToZ Control answers `community-authorization-refused` when
 * its community key cannot sign, and the key is Secure-Enclave `WhenUnlockedThisDeviceOnly` — so on a locked Mac every
 * community request was refused while the phone told the person to check that Control is on (it was). The answer
 * names the lock only when this read says so; it never decides anything about access.
 */
export type MacScreenLockRunner = () => Promise<string | null>;

/**
 * The console session of `uid` in `ioreg -n Root -d1` text: true when it carries `"CGSSessionScreenIsLocked"=Yes`,
 * false when the session is there without it, null when this uid has no console session in the text (or no text).
 * macOS writes the key only while the screen is locked (an unlocked session has no such key at all).
 */
export function screenLockedFromIoreg(text: string | null, uid: number): boolean | null {
  if (!text || !Number.isSafeInteger(uid) || uid < 0) return null;
  const line = text.split('\n').find(row => row.includes('"IOConsoleUsers"'));
  if (!line) return null;
  for (const match of line.matchAll(/\{([^{}]*)\}/g)) {
    const session = match[1]!;
    if (!new RegExp(`"kCGSSessionUserIDKey"=${uid}(?![0-9])`).test(session)) continue;
    return /"CGSSessionScreenIsLocked"=Yes/.test(session);
  }
  return null;
}

const runIoreg: MacScreenLockRunner = async () => {
  if (typeof Bun === 'undefined') return null;
  const child = Bun.spawn(['/usr/sbin/ioreg', '-n', 'Root', '-d1'], {stdin: 'ignore', stdout: 'pipe', stderr: 'ignore'});
  const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, 1_500);
  try {
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? text.slice(0, 256 * 1024) : null;
  } catch { return null; } finally { clearTimeout(timer); }
};

/**
 * A cached reader: one `ioreg` at a time, its answer reused for `cacheMs` (the inbox poll can hit the refusal every few
 * seconds while the Mac stays locked). Anything but macOS, or any failure, reads as null — unknown, never "unlocked".
 */
export function createMacScreenLockProbe(options: {run?: MacScreenLockRunner; uid?: number; platform?: string; now?: () => number; cacheMs?: number} = {}): () => Promise<boolean | null> {
  const run = options.run ?? runIoreg, now = options.now ?? Date.now, cacheMs = options.cacheMs ?? 10_000;
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1);
  const platform = options.platform ?? process.platform;
  let cached: {at: number; value: boolean | null} | null = null;
  let inFlight: Promise<boolean | null> | null = null;
  return () => {
    if (platform !== 'darwin') return Promise.resolve(null);
    if (cached && now() - cached.at < cacheMs) return Promise.resolve(cached.value);
    if (inFlight) return inFlight;
    inFlight = run().then(text => screenLockedFromIoreg(text, uid), () => null).then(value => {
      cached = {at: now(), value};
      return value;
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
}
