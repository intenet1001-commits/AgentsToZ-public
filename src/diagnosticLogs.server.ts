import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DIAGNOSTIC_NOTE_MAX_CHARS, type DiagnosticBundle, type DiagnosticSource } from './diagnosticLogBundle';
import type { DiagnosticDelivery } from './diagnosticLogsContract';

export * from './diagnosticLogBundle';

/**
 * 「개발자에게 로그 보내기」 (2026-11-22): this device's recent logs, redacted, go to the developer's VOC receiver
 * (`submit-voc-log` beside `submit-voc`) and land in `portmgr_voc_logs`, so an error seen on another device can be
 * read, fixed and rebuilt without that person describing it.
 *
 * Two steps on purpose: `prepare` gathers and redacts and the person reads exactly what will leave; `send` sends
 * that prepared text and nothing gathered later. The id is fixed at prepare time and the receiver stores an id once,
 * so pressing 「보내기」 again after an unknown outcome cannot store the bundle twice.
 */

const PREPARED_TTL_MS = 15 * 60_000;
const MAX_PREPARED = 4;
const LOCAL_COPIES_DIR = 'diagnostic-logs';
const MAX_LOCAL_COPIES = 10;

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---- prepared bundles: what the person previewed is what is sent ----

const prepared = new Map<string, { bundle: DiagnosticBundle; expiresAt: number }>();

export function rememberPreparedBundle(bundle: DiagnosticBundle, now = Date.now()): void {
  for (const [id, entry] of prepared) if (entry.expiresAt <= now) prepared.delete(id);
  while (prepared.size >= MAX_PREPARED) prepared.delete(prepared.keys().next().value as string);
  prepared.set(bundle.id, { bundle, expiresAt: now + PREPARED_TTL_MS });
}

export function preparedBundle(id: string, now = Date.now()): DiagnosticBundle | null {
  const entry = prepared.get(id);
  if (!entry) return null;
  if (entry.expiresAt <= now) { prepared.delete(id); return null; }
  return entry.bundle;
}

export function forgetPreparedBundle(id: string): void { prepared.delete(id); }

export function resetPreparedBundlesForTests(): void { prepared.clear(); }

/** A local copy with its delivery, so 「보냈는지」 is never a guess. Keeps the newest ten. */
export function saveLocalDiagnosticCopy(appDataDir: string, bundle: DiagnosticBundle, note: string,
  delivery: DiagnosticDelivery): string | null {
  try {
    const dir = join(appDataDir, LOCAL_COPIES_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = bundle.createdAt.replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
    const path = join(dir, `${stamp}-${bundle.id.slice(0, 8)}.txt`);
    const header = [`id: ${bundle.id}`, `created: ${bundle.createdAt}`, `app: ${bundle.appVersion}`, `os: ${bundle.osVersion}`,
      `delivery: ${JSON.stringify(delivery)}`, `sha256: ${bundle.sha256}`, `note: ${note.trim().slice(0, DIAGNOSTIC_NOTE_MAX_CHARS)}`, '', ''].join('\n');
    writeFileSync(path, header + bundle.content, { mode: 0o600 });
    const files = readdirSync(dir).filter(name => name.endsWith('.txt')).sort();
    for (const old of files.slice(0, Math.max(0, files.length - MAX_LOCAL_COPIES))) unlinkSync(join(dir, old));
    return path;
  } catch {
    return null;
  }
}

// ---- this Mac's sources ----

export function readFileTail(path: string, maxBytes: number): string | null {
  if (!existsSync(path)) return null;
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function newestFile(dir: string, pattern: RegExp): string | null {
  try {
    return readdirSync(dir).filter(name => pattern.test(name))
      .map(name => ({ path: join(dir, name), mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0]?.path ?? null;
  } catch {
    return null;
  }
}

async function run(command: string[], timeoutMs: number): Promise<string | null> {
  try {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'ignore', stdin: 'ignore' });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const text = await new Response(child.stdout).text();
    clearTimeout(timer);
    await child.exited;
    return text;
  } catch {
    return null;
  }
}

export async function macOSVersion(): Promise<string> {
  if (process.platform !== 'darwin') return `${process.platform} ${process.arch}`;
  const version = (await run(['/usr/bin/sw_vers', '-productVersion'], 5_000))?.trim();
  return `macOS ${version || '?'} (${process.arch})`;
}

const COMPONENTS: Array<[string, string[]]> = [
  ['AgentsToZ', ['/Applications/AgentsToZ_byCS.app']],
  ['Screen', ['~/Applications/AgentsToZ Screen.app', '/Applications/AgentsToZ Screen.app']],
  ['Viewer', ['~/Applications/AgentsToZ Viewer.app', '/Applications/AgentsToZ Viewer.app']],
  ['Control', ['/Applications/AgentsToZ Control.app', '~/Applications/AgentsToZ Control.app']],
];

async function componentVersions(home: string): Promise<string> {
  const lines: string[] = [];
  for (const [name, candidates] of COMPONENTS) {
    const path = candidates.map(c => c.replace(/^~/, home)).find(c => existsSync(join(c, 'Contents/Info.plist')));
    if (!path) { lines.push(`${name}: 설치 안 됨`); continue; }
    const version = (await run(['/usr/bin/plutil', '-extract', 'CFBundleVersion', 'raw', '-o', '-', join(path, 'Contents/Info.plist')], 5_000))?.trim();
    lines.push(`${name}: ${version || '?'}`);
  }
  return lines.join('\n');
}

export function macDiagnosticSources(input: { appDataDir: string; appVersion: string; home?: string; startedAt: number }): DiagnosticSource[] {
  const home = input.home ?? homedir();
  const sources: DiagnosticSource[] = [
    {
      name: '기기·버전', maxChars: 4_000,
      read: async () => [
        `앱: ${input.appVersion || '?'}`,
        `OS: ${await macOSVersion()}`,
        `로컬 API 실행: ${Math.round((Date.now() - input.startedAt) / 60_000)}분째`,
        process.platform === 'darwin' ? await componentVersions(home) : '',
      ].filter(Boolean).join('\n'),
    },
    { name: '로컬 API 로그', maxChars: 160_000, read: () => readFileTail(join(input.appDataDir, 'logs', 'api-sidecar.log'), 600_000) },
  ];
  if (process.platform === 'darwin') {
    sources.push({
      name: '최근 설치 로그', maxChars: 30_000,
      read: () => {
        const file = newestFile(join(home, 'Library/Logs/AgentsToZ_byCS'), /^install-.*\.log$/);
        return file ? readFileTail(file, 120_000) : null;
      },
    });
    sources.push({
      name: '화면 제어·뷰어·컨트롤 로그(최근 30분)', maxChars: 160_000,
      read: () => run(['/usr/bin/log', 'show', '--last', '30m', '--style', 'compact', '--info',
        '--predicate', 'subsystem BEGINSWITH "com.intenet.agentstozbycs"'], 25_000),
    });
  }
  return sources;
}
