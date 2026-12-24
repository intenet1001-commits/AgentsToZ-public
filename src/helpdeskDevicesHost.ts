/**
 * Reads this device's Tailscale state for the helpdesk 「여러 기기」 stage — read-only (2026-11-15).
 * It runs one fixed binary with fixed arguments (`status --json`): no install, login, signup, `up` or settings change.
 */
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {
  HELPDESK_DEVICES_STATUS,
  summarizeTailscaleStatus,
  tailscaleWithoutStatus,
  type TailscaleView,
} from './helpdeskDevices';

const TIMEOUT_MS = 5000;
const STDOUT_LIMIT = 4 * 1024 * 1024;

/** Where the Tailscale CLI lives on each platform, the official app's own binary first. */
export function tailscaleCliCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform === 'darwin') return [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
  ];
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env.ProgramW6432, 'C:\\Program Files'].filter((root): root is string => !!root);
    return [...new Set(roots.map(root => join(root, 'Tailscale', 'tailscale.exe')))];
  }
  return ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/usr/sbin/tailscale'];
}

export interface TailscaleRun {exitCode: number | null; stdout: string; timedOut: boolean}
export type TailscaleRunner = (cli: string) => Promise<TailscaleRun>;

async function runTailscaleStatus(cli: string): Promise<TailscaleRun> {
  const child = Bun.spawn([cli, 'status', '--json'], {stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', windowsHide: true});
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, TIMEOUT_MS);
  try {
    const reader = child.stdout.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > STDOUT_LIMIT) { child.kill(); await reader.cancel(); break; }
      chunks.push(part.value);
    }
    const exitCode = await child.exited;
    return {exitCode, stdout: size > STDOUT_LIMIT ? '' : new TextDecoder().decode(Buffer.concat(chunks)), timedOut};
  } finally {
    clearTimeout(timer);
  }
}

/** What one read found, from a found CLI's answer. A non-JSON answer means the app or service is not running. */
export function tailscaleViewFromRun(run: TailscaleRun, checkedAt: number): TailscaleView {
  if (run.timedOut) return tailscaleWithoutStatus('unknown', checkedAt);
  try {
    const value = JSON.parse(run.stdout);
    if (value && typeof value === 'object' && typeof value.BackendState === 'string') return summarizeTailscaleStatus(value, checkedAt);
  } catch {
    /* fall through */
  }
  return tailscaleWithoutStatus('not-running', checkedAt);
}

export class HelpdeskDevicesHost {
  private reading: Promise<TailscaleView> | null = null;
  constructor(private readonly effects: {
    candidates?: () => string[];
    exists?: (path: string) => boolean;
    run?: TailscaleRunner;
    now?: () => number;
  } = {}) {}

  /** Only `{operation:'devices-status'}`. Concurrent asks share one read instead of starting another process. */
  async handle(body: unknown): Promise<TailscaleView> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('기기 연결 확인 요청을 확인하지 못했습니다.');
    const keys = Object.keys(body);
    if (keys.length !== 1 || (body as {operation?: unknown}).operation !== HELPDESK_DEVICES_STATUS)
      throw new Error('지원하지 않는 기기 연결 확인 요청입니다.');
    this.reading ??= this.read().finally(() => { this.reading = null; });
    return this.reading;
  }

  private async read(): Promise<TailscaleView> {
    const now = this.effects.now ?? Date.now, exists = this.effects.exists ?? existsSync;
    const cli = (this.effects.candidates ?? tailscaleCliCandidates)().find(path => exists(path));
    if (!cli) return tailscaleWithoutStatus('missing', now());
    try {
      return tailscaleViewFromRun(await (this.effects.run ?? runTailscaleStatus)(cli), now());
    } catch {
      return tailscaleWithoutStatus('unknown', now());
    }
  }
}
