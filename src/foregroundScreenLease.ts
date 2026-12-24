import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * One foreground screen at a time on this Mac.
 *
 * The native Workroom browser QA app (tests/workroom-browser-native.mjs) must
 * float, show and focus its own window — an occluded WKWebView stops producing
 * frames, so it cannot run in the background. During the 2026-12-01 live
 * desktop-effort test it took the front every few seconds and every screen
 * observation then failed with target-changed. Both sides take this lease: the
 * QA runner refuses to start while someone else holds it, and a person or agent
 * about to drive real apps holds it with `bun src/foregroundScreenLease.ts hold <label>`.
 * A lease whose holder process is gone is stale and is replaced.
 */
export const FOREGROUND_SCREEN_LEASE_PATH = join(tmpdir(), 'agentstoz-foreground-screen.json');

export type ForegroundScreenLease =
  | { ok: true; release(): void }
  | { ok: false; holder: string; pid: number };

const pidAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: string }).code === 'EPERM'; }
};

export function acquireForegroundScreenLease(label: string, options: {
  path?: string; pid?: number; alive?: (pid: number) => boolean;
} = {}): ForegroundScreenLease {
  const path = options.path ?? FOREGROUND_SCREEN_LEASE_PATH;
  const pid = options.pid ?? process.pid;
  const alive = options.alive ?? pidAlive;
  const body = JSON.stringify({ pid, label: label.slice(0, 120), since: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
      return { ok: true, release: () => {
        try { if (JSON.parse(readFileSync(path, 'utf8')).pid === pid) unlinkSync(path); } catch { /* already gone */ }
      } };
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
    }
    let held: { pid?: unknown; label?: unknown } = {};
    try { held = JSON.parse(readFileSync(path, 'utf8')); } catch { /* unreadable: treat as stale */ }
    const heldPid = typeof held.pid === 'number' && Number.isInteger(held.pid) ? held.pid : 0;
    if (heldPid > 0 && heldPid !== pid && alive(heldPid)) {
      return { ok: false, holder: typeof held.label === 'string' ? held.label : 'unknown', pid: heldPid };
    }
    try { unlinkSync(path); } catch { /* raced with another cleanup */ }
  }
  return { ok: false, holder: 'unknown', pid: 0 };
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'hold') {
    console.error('usage: bun src/foregroundScreenLease.ts hold <label>');
    process.exit(2);
  }
  const lease = acquireForegroundScreenLease(rest.join(' ') || 'screen test');
  if (!lease.ok) {
    console.error(`The foreground screen is already held by "${lease.holder}" (pid ${lease.pid}).`);
    process.exit(1);
  }
  console.log(`Holding the foreground screen lease (${FOREGROUND_SCREEN_LEASE_PATH}); press Ctrl-C to release.`);
  const stop = () => { lease.release(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  setInterval(() => {}, 1 << 30);
}
