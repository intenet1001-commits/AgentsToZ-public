import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { PaseoAgent } from '@getpaseo/client';
import { DaemonClient } from '@getpaseo/client/internal/daemon-client';
import { PASEO_AGENT_ID, paseoLoopbackEndpoint, readPaseoLocalServerId } from './livePaseoDesktop';
import { PASEO_WORKSPACE_ID } from './paseoLaunchProtocol';

const hour = 60 * 60_000;
const craftReads = new Set(['mcp__craft-anything__core_session_show', 'mcp__craft-anything__core_investigation_show']);
type Request = NonNullable<PaseoAgent['pendingPermissions']>[number];
type Row = Pick<PaseoAgent, 'id' | 'provider' | 'cwd' | 'workspaceId' | 'activeTurn' | 'status' | 'pendingPermissions'
  | 'archivedAt' | 'background' | 'internal' | 'providerUnavailable'>;
type Event = { state: string; requestId?: string; tool?: string };
interface Port {
  connect(): Promise<void>;
  serverId(): string | undefined;
  read(): Promise<Row | null>;
  wait(ms: number): Promise<void>;
  allow(id: string): Promise<{ agentId: string; requestId: string; resolution: object }>;
  close(): Promise<void>;
}
interface Options {
  open?: (url: string, agentId: string) => Port;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  emit?: (event: Event) => void;
}

function localPort(url: string, agentId: string): Port {
  const client = new DaemonClient({ url, clientId: randomUUID(), clientType: 'mcp', connectTimeoutMs: 3000,
    reconnect: { enabled: false } });
  return {
    connect: () => client.connect(),
    serverId: () => client.getLastServerInfoMessage()?.serverId,
    read: async () => (await client.fetchAgent({ agentId, timeout: 5000 }))?.agent ?? null,
    wait: async ms => { await client.waitForFinish(agentId, ms); },
    allow: id => client.respondToPermissionAndWait(agentId, id, { behavior: 'allow' }, 5000),
    close: () => client.close(),
  };
}

function policy(args: string[]) {
  const [agentId, ...flags] = args;
  if (!agentId || !PASEO_AGENT_ID.test(agentId)) return null;
  let file: string | undefined;
  let craft = false;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === '--craft-read-only' && !craft) craft = true;
    else if (flags[i] === '--edit-existing' && !file) {
      file = flags[++i];
      if (!file || !isAbsolute(file) || resolve(file) !== file) return null;
    } else return null;
  }
  return file || craft ? { agentId, file, craft } : null;
}

// Bind the parent directory. Claude may save via an atomic rename into that directory, so each
// operation rechecks the named entry as a current regular file with no links; it never opens it.
function identity(path: string, directory = false): string | null {
  try {
    if (realpathSync(path) !== path) return null;
    const stat = lstatSync(path, { bigint: true });
    if (!(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n)) return null;
    return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
  } catch { return null; }
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function permissionId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith('permission-') && PASEO_AGENT_ID.test(id.slice(11));
}
function toolLabel(name: string) {
  return ['Edit', 'Write', 'Bash', 'Read'].includes(name) || craftReads.has(name) ? name : 'other';
}

// Claude executes the original input for a plain one-time allow. Bind those exact values across
// snapshots. Never pass updatedInput, suggestions, actions, permanent rules or a new command.
function fingerprint(p: Request, file: string | undefined, craft: boolean): string | null {
  if (p.provider !== 'claude' || p.kind !== 'tool' || !permissionId(p.id) || p.actions?.length) return null;
  if (craft && craftReads.has(p.name)) {
    // Paseo 0.16 may preserve the input only in the unknown-tool detail. Accept an explicitly
    // present empty object from either representation. If both are sent, both must agree.
    const top = Object.hasOwn(p, 'input');
    const detail = p.detail;
    const empty = (x: unknown) => plain(x) && Object.keys(x).length === 0;
    if (top && !empty(p.input)) return null;
    if (detail !== undefined && (detail.type !== 'unknown' || !Object.hasOwn(detail, 'input') || !empty(detail.input))) return null;
    if (!top && detail === undefined) return null;
    return createHash('sha256').update(JSON.stringify([p.id, p.provider, p.name, p.metadata?.toolUseId ?? null, {}])).digest('hex');
  }
  if (!plain(p.input)) return null;
  const v = p.input;
  const keys = Object.keys(v).sort();
  if (!file || v.file_path !== file) return null;
  else if (p.name === 'Read') {
    if (keys.length !== 1 || keys[0] !== 'file_path') return null;
  } else if (p.name === 'Write') {
    if (keys.join() !== 'content,file_path' || typeof v.content !== 'string') return null;
  } else if (p.name === 'Edit') {
    if (typeof v.old_string !== 'string' || typeof v.new_string !== 'string' ||
      !(keys.join() === 'file_path,new_string,old_string' || keys.join() === 'file_path,new_string,old_string,replace_all' &&
        typeof v.replace_all === 'boolean')) return null;
  } else return null;
  return createHash('sha256').update(JSON.stringify([p.id, p.provider, p.kind, p.name,
    p.metadata?.toolUseId ?? null, keys.map(k => [k, v[k]])])).digest('hex');
}

/** Run only on explicit invocation, binding a one-hour watch to the currently active local Claude turn. */
export async function runPaseoTaskApproval(args: string[], home: string, cwd: string, options: Options = {}): Promise<number> {
  const emit = options.emit ?? (event => console.log(JSON.stringify(event)));
  const stop = (state: string, code = 1) => { emit({ state }); return code; };
  const selected = policy(args);
  if (!selected) return stop('invalid-arguments', 2);
  const { file, craft, agentId } = selected;
  const endpoint = paseoLoopbackEndpoint(home);
  const server = readPaseoLocalServerId(home);
  if (!endpoint || !server) return stop('unavailable');
  let folder: string;
  try { folder = realpathSync(cwd); } catch { return stop('unavailable'); }
  const directoryId = identity(folder, true);
  const parentId = file ? identity(dirname(file), true) : undefined;
  if (!directoryId || file && (!parentId || !identity(file))) return stop('unavailable');
  const port = (options.open ?? localPort)(endpoint, agentId);
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  const until = now() + hour;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const live = () => !closed && now() < until;
  const unavailable = (state: string): never => { throw new Error(state); };
  let workspace: string | undefined;
  let turn: string | undefined;
  const route = () => live() && port.serverId() === server && readPaseoLocalServerId(home) === server &&
    paseoLoopbackEndpoint(home) === endpoint && identity(folder, true) === directoryId &&
    (!file || identity(dirname(file), true) === parentId && !!identity(file));
  async function read() {
    if (!route()) unavailable(live() ? 'scope-changed' : 'expired');
    const row = await port.read();
    if (!route() || !row || row.id !== agentId || row.provider !== 'claude' || row.internal || row.background ||
      row.archivedAt || row.providerUnavailable || !row.workspaceId || !PASEO_WORKSPACE_ID.test(row.workspaceId) ||
      !isAbsolute(row.cwd) || realpathSync(row.cwd) !== folder || (workspace && workspace !== row.workspaceId)) {
      return unavailable(live() ? 'scope-changed' : 'expired');
    }
    if (row.activeTurn?.turnId && turn && row.activeTurn.turnId !== turn) unavailable('turn-changed');
    if (row.status === 'error') unavailable('failed');
    if (row.status === 'closed' || row.status === 'idle' && !row.pendingPermissions?.length) {
      if (turn && !row.pendingPermissions?.length) return null;
      unavailable('no-active-turn');
    }
    if (!row.activeTurn?.turnId) return unavailable('no-active-turn');
    turn = row.activeTurn.turnId;
    workspace = row.workspaceId;
    return row;
  }
  async function watch() {
    await port.connect();
    const seen = new Set<string>();
    let row = await read();
    if (!row) return 'no-active-turn';
    emit({state: 'watching'});
    while (live() && row) {
      const pending = row.pendingPermissions ?? [];
      if (pending.length > 128 || seen.size >= 1024) return 'limit-reached';
      const p = pending.find(candidate => !seen.has(candidate.id));
      if (!p) {
        if (pending.length) await sleep(Math.min(1000, Math.max(0, until - now())));
        else await port.wait(Math.min(30_000, Math.max(1, until - now())));
      } else {
        seen.add(p.id); // no replay even if the acknowledgement is lost or the ID's input changes
        const event = { ...(permissionId(p.id) ? { requestId: p.id } : {}), tool: toolLabel(p.name) };
        const expected = fingerprint(p, file, craft);
        if (!expected || pending.filter(q => q.id === p.id).length !== 1) emit({state: 'manual-review', ...event});
        else {
          const current = await read();
          const matches = current?.pendingPermissions?.filter(q => q.id === p.id) ?? [];
          if (!matches.length) {
            emit({state: 'request-gone', ...event});
            if (!current) return 'completed';
          } else if (matches.length === 1 && fingerprint(matches[0]!, file, craft) === expected && route()) {
            // The daemon correlates the resolution by agent and exact permission request. A vanished
            // item alone could have been denied by the person and is never counted as an approval.
            let resolutionState = 'unconfirmed';
            try {
              const receipt = await port.allow(p.id);
              if (live() && receipt.agentId === agentId && receipt.requestId === p.id && plain(receipt.resolution)) {
                if (Object.keys(receipt.resolution).length === 1 && receipt.resolution.behavior === 'allow') {
                  resolutionState = 'allowed-once-observed';
                } else if (receipt.resolution.behavior === 'deny' || receipt.resolution.behavior === 'allow') {
                  resolutionState = 'other-resolution-observed';
                }
              }
            } catch { /* Delivery is uncertain. Keep watching; never resend this ID. */ }
            if (closed) return 'expired';
            emit({state: resolutionState, ...event});
          } else emit({state: 'request-changed', ...event});
        }
      }
      row = await read();
    }
    return live() ? 'completed' : 'expired';
  }
  try {
    const state = await Promise.race([watch(), new Promise<string>(done => { timer = setTimeout(() => {
      closed = true; done('expired');
    }, hour); })]);
    return stop(state, state === 'completed' ? 0 : 1);
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    return stop(['scope-changed', 'turn-changed', 'failed', 'no-active-turn', 'expired'].includes(reason) ? reason : 'unavailable');
  } finally {
    closed = true;
    clearTimeout(timer);
    await port.close().catch(() => {});
  }
}
