import { readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { readLocalMetadataFile } from './localMetadataFile';
import { saveToken } from './memorySaveContract';
import type { OrcaSessionBinding } from './orcaSessionLookup';

export interface OrcaClaudeCurrentSession {
  sessionId: string;
  pid: number;
  processStart: string;
  idle: boolean;
}

const metadataLimit = 8192;
const sessionFile = /^[1-9][0-9]{0,9}\.json$/;
const flags = ['ORCA_PANE_KEY', 'ORCA_WORKTREE_ID'] as const;

function processMatches(pid: number, start: string, binding: OrcaSessionBinding): boolean {
  const env = { LC_ALL: 'C', TZ: 'UTC' };
  const target = String(pid);
  const identity = Bun.spawnSync(['/bin/ps', '-ww', '-p', target, '-o', 'uid=', '-o', 'lstart=', '-o', 'comm='],
    { env, timeout: 300, stderr: 'ignore' });
  if (!identity.success || identity.stdout.length > 4096) return false;
  const match = identity.stdout.toString().trim().match(/^(\d+)\s+(\S{3} \S{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.+)$/);
  if (!match || Number(match[1]) !== process.getuid?.() || match[2] !== start || basename(match[3]!) !== 'claude') return false;
  const args = Bun.spawnSync(['/bin/ps', '-ww', '-p', target, '-o', 'lstart=', '-o', 'command='],
    { env, timeout: 300, stderr: 'ignore' });
  if (!args.success || args.stdout.length > 256 * 1024) return false;
  const argumentsOnly = args.stdout.toString().trim();
  if (!argumentsOnly.startsWith(start + ' ')) return false;
  // Strip the actual argv before looking at environment keys. A prompt may
  // contain strings that look like the Orca environment assignments.
  const details = Bun.spawnSync(['/bin/ps', 'eww', '-p', target, '-o', 'lstart=', '-o', 'command='],
    { env, timeout: 300, stderr: 'ignore' });
  if (!details.success || details.stdout.length > 256 * 1024) return false;
  const combined = details.stdout.toString().trim();
  if (!combined.startsWith(argumentsOnly + ' ')) return false;
  const environment = combined.slice(argumentsOnly.length);
  return [binding.paneKey, binding.worktreeId].every((value, index) => {
    const label = ' ' + flags[index] + '=';
    const offset = environment.indexOf(label);
    if (offset < 0 || environment.indexOf(label, offset + label.length) >= 0) return false;
    const field = environment.slice(offset + label.length);
    return field === value || field.startsWith(value + ' ');
  });
}

/** Claude's per-process record changes on /clear before Orca's saved pane
 * state or the AgentsToZ statusline changes. Return only an exact local owner. */
export function readOrcaClaudeCurrentSession(binding: OrcaSessionBinding, cwd: string): OrcaClaudeCurrentSession | null {
  if (process.platform !== 'darwin' || !isAbsolute(cwd) || /[\r\n\0]/.test(cwd + binding.paneKey + binding.worktreeId)) return null;
  try {
    const directory = join(homedir(), '.claude', 'sessions');
    const files = readdirSync(directory, { withFileTypes: true }).filter(file => file.isFile() && sessionFile.test(file.name));
    if (files.length > 256) return null;
    const canonicalCwd = realpathSync(cwd);
    const candidates: OrcaClaudeCurrentSession[] = [];
    let matchingFolder = 0;
    for (const file of files) {
      const path = join(directory, file.name);
      const raw = readLocalMetadataFile(path, metadataLimit);
      if (!raw) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(raw); } catch { continue; }
      if (!row || row.kind !== 'interactive' || row.pidDomain !== 'darwin' || row.entrypoint !== 'cli'
        || row.cwd !== canonicalCwd || !saveToken(row.sessionId) || typeof row.procStart !== 'string'
        || row.pid !== Number(file.name.slice(0, -5))) continue;
      if (++matchingFolder > 8) return null;
      const pid = row.pid as number;
      if (!processMatches(pid, row.procStart, binding)) continue;
      if (readLocalMetadataFile(path, metadataLimit) !== raw) return null;
      candidates.push({ sessionId: row.sessionId, pid, processStart: row.procStart, idle: row.status === 'idle' });
    }
    return candidates.length === 1 ? candidates[0]! : null;
  } catch {
    return null;
  }
}
