/**
 * Journey scoring (M6) — one runner at a time (M6-DESIGN §3.4 「직렬」).
 *
 * The lock file holds the PID of the runner that owns it. A live holder refuses the start. A lock left by a dead PID
 * is NOT reclaimed: a person removes it after checking nothing is still running (the same stance as the workspace lock).
 */
import {mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

export type LockResult =
  | { ok: true; release: () => void }
  | { ok: false; reason: 'held'; pid: number }
  | { ok: false; reason: 'stale'; pid: number | null };

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export function acquireLock(path: string, pid = process.pid, alive: (pid: number) => boolean = pidAlive): LockResult {
  mkdirSync(dirname(path), {recursive: true});
  try {
    writeFileSync(path, `${pid}\n`, {flag: 'wx', mode: 0o600});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    let holder: number | null = null;
    try { const value = Number(readFileSync(path, 'utf8').trim()); holder = Number.isInteger(value) && value > 0 ? value : null; } catch {}
    if (holder !== null && alive(holder)) return {ok: false, reason: 'held', pid: holder};
    return {ok: false, reason: 'stale', pid: holder};
  }
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      // Only remove the file while it still names us.
      try { if (readFileSync(path, 'utf8').trim() === String(pid)) unlinkSync(path); } catch {}
    },
  };
}
