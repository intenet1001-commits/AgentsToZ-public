import {timingSafeEqual} from 'node:crypto';
import {closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, writeFileSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {createWorkroomPtySession, WORKROOM_PTY_MAX_REQUEST_BYTES, type WorkroomPtyOperation, type WorkroomPtySessionConfig} from './workroomPtySession';

export type {WorkroomPtyOperation} from './workroomPtySession';

export const WORKROOM_PTY_OWNER_MODE = '--agentstoz-workroom-pty-owner';
const PROTOCOL = 'workroom-pty-owner-v1';
const ROUTE = 'http://workroom-pty-owner/v1';
const OWNER_HEADER = 'x-agentstoz-pty-owner';
const CONTROLLER_HEADER = 'x-agentstoz-pty-controller';
const BINDING_NAME = 'owner.json';
const MAX_BINDING_BYTES = 512;
const MAX_BOOT_BYTES = 128 * 1024;
const EXIT_READ_MS = 60_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface WorkroomPtyBinding {
  directory: string;
  ownerId: string;
  capability: string;
}
type Boot = WorkroomPtyBinding & WorkroomPtySessionConfig;
/** An authenticated refusal was received, so a caller can distinguish it from a lost reply. */
export class WorkroomPtyOwnerRefusal extends Error {}

export function isRetryableWorkroomPtyStatusError(error: unknown): boolean {
  return (error instanceof DOMException && error.name === 'TimeoutError')
    || (error instanceof TypeError && (error as NodeJS.ErrnoException).code === 'ECONNRESET');
}
export type WorkroomPtyOwnerReply = {protocol: typeof PROTOCOL; ownerId: string; error?: string; [key: string]: unknown};
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0');
const path = (value: unknown): value is string => text(value) && isAbsolute(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const validSize = (cols: unknown, rows: unknown) => integer(cols, 20, 300) && integer(rows, 5, 150);

function privateDirectory(directory: string): string {
  if (!path(directory)) throw Error('Invalid terminal directory');
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw Error('Terminal directory is not private');
  return realpathSync(directory);
}

function validateBinding(value: WorkroomPtyBinding): string {
  if (!text(value.ownerId) || !uuid.test(value.ownerId)
      || !text(value.capability) || !/^[a-f0-9]{64}$/.test(value.capability)) throw Error('Invalid terminal binding');
  const socket = join(privateDirectory(value.directory), 'owner.sock');
  if (Buffer.byteLength(socket) >= 104) throw Error('Terminal socket path is too long');
  return socket;
}

function validSessionBoot(value: Record<string, unknown>): boolean {
  return (value.requireController === undefined || value.requireController === true)
    && (value.requireController !== true || text(value.sessionFingerprint) && /^[a-f0-9]{64}$/.test(value.sessionFingerprint))
    && path(value.cwd) && Array.isArray(value.argv) && path(value.argv[0]) && value.argv.every(text)
    && object(value.env) && Object.entries(value.env).every(([name, setting]) => !!name && !/[=\0]/.test(name) && text(setting))
    && validSize(value.cols, value.rows);
}

async function readBoot(): Promise<Boot> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BOOT_BYTES) throw Error('Invalid terminal owner launch');
    chunks.push(bytes);
  }
  const boot: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!object(boot) || Object.keys(boot).length !== (boot.requireController === true ? 10 : 8)
      || !validSessionBoot(boot)) throw Error('Invalid terminal owner launch');
  return boot as unknown as Boot;
}

/** The installed sidecar's private mode owns the PTY independently of its controller. */
export async function runWorkroomPtyOwner() {
  if (process.platform !== 'darwin') throw Error('Terminal owner requires macOS');
  process.umask(0o077);
  const startupTimer = setTimeout(() => process.stdin.destroy(), 5_000);
  let boot: Boot;
  try { boot = await readBoot(); } finally { clearTimeout(startupTimer); }
  const socket = validateBinding(boot);
  const directory = privateDirectory(boot.directory);
  closeSync(openSync(join(directory, 'owner.lock'), 'wx', 0o600));
  try { lstatSync(socket); throw Error('Terminal socket already exists'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }

  const bearer = Buffer.from('Bearer ' + boot.capability);
  const session = createWorkroomPtySession(boot);
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    server = Bun.serve({
      unix: socket, maxRequestBodySize: WORKROOM_PTY_MAX_REQUEST_BYTES,
      async fetch(request) {
        if (request.method !== 'POST' || request.url !== ROUTE) return new Response(null, {status: 404});
        const received = Buffer.from(request.headers.get('authorization') ?? '');
        if (received.length !== bearer.length || !timingSafeEqual(received, bearer)
            || request.headers.get(OWNER_HEADER) !== boot.ownerId) return new Response(null, {status: 403});
        const {body, status} = session.request(await request.json().catch(() => null), request.headers.get(CONTROLLER_HEADER));
        return Response.json({protocol: PROTOCOL, ownerId: boot.ownerId, ...body}, {status, headers: {'Cache-Control': 'no-store'}});
      },
    });
    // The next controller only needs this private directory. The launch arguments and environment stay in memory.
    writeFileSync(join(directory, BINDING_NAME), JSON.stringify({
      protocol: PROTOCOL, ownerId: boot.ownerId, capability: boot.capability,
    }), {flag: 'wx', mode: 0o600});
  } catch (error) {
    try { await server?.stop(true); } finally { session.abort(); }
    throw error;
  }
  const listener = server;
  let terminating = false;
  const terminate = () => {
    if (terminating) return;
    terminating = true;
    session.close();
    void listener.stop(true);
  };
  process.on('SIGTERM', terminate);
  process.on('SIGINT', terminate);
  await session.ended;
  setTimeout(() => void listener.stop(true), EXIT_READ_MS).unref();
}

const MAX_WORKER_REPLY_BYTES = 16 * 1024;
const workerBootFields = new Set(['ownerId', 'cwd', 'argv', 'env', 'cols', 'rows', 'requireController', 'sessionFingerprint']);

function workerFrames() {
  const stream = process.stdin[Symbol.asyncIterator]();
  let current = Buffer.alloc(0), offset = 0;
  async function read(length: number, allowEof = false) {
    const bytes = Buffer.alloc(length);
    let written = 0;
    while (written < length) {
      if (offset === current.length) {
        const next = await stream.next();
        if (next.done) {
          if (allowEof && written === 0) return null;
          throw Error('Incomplete Workroom worker frame');
        }
        current = Buffer.from(next.value);
        offset = 0;
      }
      const count = Math.min(length - written, current.length - offset);
      current.copy(bytes, written, offset, offset + count);
      offset += count;
      written += count;
    }
    return bytes;
  }
  return async (limit: number) => {
    const header = await read(4, true);
    if (!header) return null;
    const length = header.readUInt32BE();
    if (length < 1 || length > limit) throw Error('Invalid Workroom worker frame size');
    return read(length);
  };
}

function sendWorkerFrame(data: Record<string, unknown>): Promise<void> {
  const json = Buffer.from(JSON.stringify(data));
  if (json.length > MAX_WORKER_REPLY_BYTES) throw Error('Workroom worker reply too large');
  const frame = Buffer.alloc(4 + json.length);
  frame.writeUInt32BE(json.length);
  json.copy(frame, 4);
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(frame, error => error ? reject(error) : resolve());
  });
}

/** Runs behind the native Windows broker's inherited streams. The broker owns peer authentication and lifetime. */
export async function runWindowsWorkroomPtyWorker() {
  if (process.platform !== 'win32' || process.argv.length !== 3 || process.stdin.isTTY || process.stdout.isTTY)
    throw Error('The Workroom worker requires private inherited streams on Windows');
  const read = workerFrames();
  const startup = setTimeout(() => process.stdin.destroy(), 5_000);
  let input: Buffer | null;
  try { input = await read(MAX_BOOT_BYTES); } finally { clearTimeout(startup); }
  const boot: unknown = input && JSON.parse(input.toString('utf8'));
  if (!object(boot) || Object.keys(boot).length !== workerBootFields.size
      || !Object.keys(boot).every(key => workerBootFields.has(key))
      || !text(boot.ownerId) || !uuid.test(boot.ownerId) || boot.requireController !== true || !validSessionBoot(boot))
    throw Error('Invalid Workroom worker launch');

  const ownerId = boot.ownerId;
  const session = createWorkroomPtySession(boot as unknown as WorkroomPtySessionConfig);
  let expire: ReturnType<typeof setTimeout> | undefined;
  void session.ended.then(() => {
    expire = setTimeout(() => process.stdin.destroy(), EXIT_READ_MS);
    expire.unref();
  }, () => process.stdin.destroy(Error('Workroom worker terminal ended unexpectedly')));
  try {
    await sendWorkerFrame({protocol: PROTOCOL, ownerId, ready: true, pid: process.pid});
    for (;;) {
      const frame = await read(WORKROOM_PTY_MAX_REQUEST_BYTES);
      if (!frame) break;
      let request: unknown;
      try { request = JSON.parse(frame.toString('utf8')); } catch { request = null; }
      if (!object(request) || Object.keys(request).length !== 2 || !Object.hasOwn(request, 'operation')
          || (request.controllerId !== null && (!text(request.controllerId) || !uuid.test(request.controllerId)))) {
        await sendWorkerFrame({protocol: PROTOCOL, ownerId, status: 400, error: 'invalid-worker-request'});
        continue;
      }
      const {body, status} = session.request(request.operation, request.controllerId);
      await sendWorkerFrame({protocol: PROTOCOL, ownerId, status, ...body});
    }
  } finally {
    clearTimeout(expire);
    session.abort();
  }
}

/** Read a binding from a directory selected by the controller's local, trusted session record. */
export function loadWorkroomPtyBinding(directory: string): WorkroomPtyBinding {
  const root = privateDirectory(directory);
  const descriptor = openSync(join(root, BINDING_NAME), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.mode & 0o077
        || stat.size > MAX_BINDING_BYTES) throw Error('Terminal binding is not private');
    const bytes = Buffer.alloc(MAX_BINDING_BYTES + 1);
    const length = readSync(descriptor, bytes, 0, bytes.length, 0);
    if (length > MAX_BINDING_BYTES) throw Error('Invalid terminal binding');
    const saved: unknown = JSON.parse(bytes.toString('utf8', 0, length));
    if (!object(saved) || saved.protocol !== PROTOCOL || !text(saved.ownerId) || !text(saved.capability))
      throw Error('Invalid terminal binding');
    const binding = {directory: root, ownerId: saved.ownerId, capability: saved.capability};
    validateBinding(binding);
    return binding;
  } finally {
    closeSync(descriptor);
  }
}

/** A controller can reconstruct this client after a process or app replacement. */
export function connectWorkroomPtyOwner(binding: WorkroomPtyBinding, controllerId?: string) {
  const unix = validateBinding(binding);
  const {ownerId, capability} = binding;
  if (controllerId !== undefined && !uuid.test(controllerId)) throw Error('Invalid terminal controller');
  return async (op: WorkroomPtyOperation): Promise<WorkroomPtyOwnerReply> => {
    const stat = lstatSync(unix);
    if (!stat.isSocket() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw Error('Terminal socket is not private');
    const response = await fetch(ROUTE, {
      unix, method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2_000),
      headers: {authorization: 'Bearer ' + capability, [OWNER_HEADER]: ownerId, 'content-type': 'application/json',
        ...(controllerId ? {[CONTROLLER_HEADER]: controllerId} : {})},
      body: JSON.stringify(op),
    });
    const result: unknown = await response.json().catch(error => {
      if (op.operation === 'status' && isRetryableWorkroomPtyStatusError(error)) throw error;
      return null;
    });
    if (!object(result) || result.protocol !== PROTOCOL || result.ownerId !== ownerId) throw Error('Terminal owner identity could not be confirmed');
    if (!response.ok) throw new WorkroomPtyOwnerRefusal(typeof result.error === 'string' ? result.error : 'Terminal owner refused request');
    return result as WorkroomPtyOwnerReply;
  };
}
