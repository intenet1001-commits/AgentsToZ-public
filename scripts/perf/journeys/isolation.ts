/**
 * Journey scoring (M6) — proof that a set did not touch the person's real data (M6-DESIGN §3.4 「격리」).
 *
 * - Set snapshots: before and after a set, the name, mtime and size of every top-level entry of the real app data
 *   folder, `~/.claude`, `~/.codex`, `~/.gemini`, the Hermes home and the login keychain file. Any difference makes the
 *   set invalid. Another program (the installed app, another agent session) may change these folders at the same time,
 *   so a difference names the entries and a person checks the cause before the set is run again. Conservative on
 *   purpose: a false alarm loses a set, a miss is prevented.
 * - Per-run `lsof` samples of the runner and every descendant process (browsers, servers): any open file under those
 *   roots is a hit. `lsof` only sees what is open at that instant, so it is supporting evidence; the snapshot is the record.
 *
 * Only metadata is read (readdir + lstat). No file content.
 */
import {lstatSync, readdirSync, type Stats} from 'node:fs';
import {join} from 'node:path';

export interface SnapshotEntry { name: string; kind: 'file' | 'dir' | 'link' | 'other'; size: number; mtimeMs: number }
export type RootSnapshot = { state: 'present'; entries: SnapshotEntry[] } | { state: 'missing' } | { state: 'unreadable'; error: string };
export interface IsolationSnapshot { takenAt: string; roots: Record<string, RootSnapshot> }

/** The real-data roots a run must never touch (labels are home-relative so results carry no user name). */
export function isolationRoots(home: string): Record<string, string> {
  return {
    'app-data': join(home, 'Library', 'Application Support', 'com.portmanager.portmanager'),
    '~/.claude': join(home, '.claude'),
    '~/.codex': join(home, '.codex'),
    '~/.gemini': join(home, '.gemini'),
    '~/.hermes': join(home, '.hermes'),
    'login.keychain-db': join(home, 'Library', 'Keychains', 'login.keychain-db'),
  };
}

const kindOf = (stat: Stats): SnapshotEntry['kind'] => stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';

function snapshotRoot(path: string): RootSnapshot {
  let stat;
  try { stat = lstatSync(path); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {state: 'missing'} : {state: 'unreadable', error: String((error as NodeJS.ErrnoException).code ?? error)};
  }
  if (!stat.isDirectory()) return {state: 'present', entries: [{name: '.', kind: kindOf(stat), size: stat.size, mtimeMs: stat.mtimeMs}]};
  try {
    const entries = readdirSync(path).sort().map(name => {
      try { const s = lstatSync(join(path, name)); return {name, kind: kindOf(s), size: s.size, mtimeMs: s.mtimeMs}; }
      catch { return {name, kind: 'other' as const, size: -1, mtimeMs: -1}; }
    });
    return {state: 'present', entries: [{name: '.', kind: 'dir', size: stat.size, mtimeMs: stat.mtimeMs}, ...entries]};
  } catch (error) {
    return {state: 'unreadable', error: String((error as NodeJS.ErrnoException).code ?? error)};
  }
}

export function snapshotRoots(roots: Record<string, string>, takenAt = new Date().toISOString()): IsolationSnapshot {
  return {takenAt, roots: Object.fromEntries(Object.entries(roots).map(([label, path]) => [label, snapshotRoot(path)]))};
}

/** Every difference between two snapshots, as `label/name: what changed`. Empty means clean. Pure. */
export function compareSnapshots(before: IsolationSnapshot, after: IsolationSnapshot): string[] {
  const changes: string[] = [];
  for (const label of new Set([...Object.keys(before.roots), ...Object.keys(after.roots)])) {
    const a = before.roots[label];
    const b = after.roots[label];
    if (!a || !b) { changes.push(`${label}: root ${a ? 'removed from' : 'added to'} the snapshot`); continue; }
    if (a.state !== b.state) { changes.push(`${label}: ${a.state} → ${b.state}`); continue; }
    if (a.state !== 'present' || b.state !== 'present') continue;
    const left = new Map(a.entries.map(entry => [entry.name, entry]));
    const right = new Map(b.entries.map(entry => [entry.name, entry]));
    for (const [name, entry] of left) {
      const other = right.get(name);
      if (!other) { changes.push(`${label}/${name}: removed`); continue; }
      const what = [entry.kind !== other.kind && 'kind', entry.size !== other.size && 'size', entry.mtimeMs !== other.mtimeMs && 'mtime'].filter(Boolean);
      if (what.length) changes.push(`${label}/${name}: ${what.join('+')}`);
    }
    for (const name of right.keys()) if (!left.has(name)) changes.push(`${label}/${name}: added`);
  }
  return changes;
}

/** Paths among `openFiles` that lie under any root (pure). */
export function forbiddenHits(openFiles: readonly string[], roots: readonly string[]): string[] {
  return openFiles.filter(path => roots.some(root => path === root || path.startsWith(`${root}/`)));
}

const SYSTEM_PATH = {PATH: '/usr/bin:/bin:/usr/sbin:/sbin'};

/** The process and all its descendants (pgrep -P, breadth first). */
export function descendantPids(pid: number): number[] {
  const all = [pid];
  for (let i = 0; i < all.length && all.length < 512; i += 1) {
    const out = Bun.spawnSync(['/usr/bin/pgrep', '-P', String(all[i])], {stdout: 'pipe', stderr: 'ignore', env: SYSTEM_PATH}).stdout.toString();
    for (const line of out.split('\n')) { const child = Number(line.trim()); if (Number.isInteger(child) && child > 0 && !all.includes(child)) all.push(child); }
  }
  return all;
}

/**
 * PIDs from `ps eww -o pid=,command=` output whose environment carries exactly `HOME=<home>` (pure). WebKit's
 * Networking/WebContent/GPU helpers are XPC services that launchd starts (PPID 1), so a descendant walk misses them;
 * they inherit the browser's environment, and the isolated HOME is unique to this runner (review R4).
 */
export function helperPidsFromPs(psOutput: string, home: string): number[] {
  const pids: number[] = [];
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s/.exec(line);
    if (!match) continue;
    if (!` ${line} `.includes(` HOME=${home} `)) continue;
    pids.push(Number(match[1]));
  }
  return pids;
}

/** Helper processes of a browser installed in `installDir` that run with the isolated HOME (macOS `ps eww`). */
export function browserHelperPids(installDir: string, home: string): number[] {
  const candidates = Bun.spawnSync(['/usr/bin/pgrep', '-f', installDir], {stdout: 'pipe', stderr: 'ignore', env: SYSTEM_PATH}).stdout.toString()
    .split('\n').map(line => Number(line.trim())).filter(pid => Number.isInteger(pid) && pid > 0);
  if (!candidates.length) return [];
  const out = Bun.spawnSync(['/bin/ps', 'eww', '-o', 'pid=,command=', '-p', candidates.join(',')], {stdout: 'pipe', stderr: 'ignore', env: SYSTEM_PATH}).stdout.toString();
  return helperPidsFromPs(out, home);
}

/** Files under the roots that any of the processes holds open right now. */
export function lsofSample(pids: readonly number[], roots: readonly string[]): { pids: number; hits: string[] } {
  if (!pids.length) return {pids: 0, hits: []};
  const out = Bun.spawnSync(['/usr/sbin/lsof', '-n', '-P', '-p', pids.join(','), '-Fn'], {stdout: 'pipe', stderr: 'ignore', env: SYSTEM_PATH}).stdout.toString();
  const files = out.split('\n').filter(line => line.startsWith('n/')).map(line => line.slice(1));
  return {pids: pids.length, hits: [...new Set(forbiddenHits(files, roots))]};
}
