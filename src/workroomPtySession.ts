import {createHash} from 'node:crypto';
import {terminalOutputPage} from './aiTerminalOutput';
import {stripViewerTerminalReplies, type ViewerReplyFilterState} from './aiTerminalReplyFilter';
import {AiTerminalScreen} from './aiTerminalScreen';
import {spawnWindowsPty} from './windowsPty';

const MAX_WRITE_BYTES = 24 * 1024;
// Allow worst-case JSON escaping of a complete bounded write and its envelope.
export const WORKROOM_PTY_MAX_REQUEST_BYTES = MAX_WRITE_BYTES * 6 + 1024;
const MAX_OUTPUT_CHARS = 1_000_000;
const MAX_RECEIPTS = 100_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const requestIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;

export interface WorkroomPtySessionConfig {
  cwd: string;
  argv: string[];
  env: Record<string, string>;
  cols: number;
  rows: number;
  requireController?: true;
  sessionFingerprint?: string;
}
export type WorkroomPtyOperation =
  | {operation: 'status' | 'close'}
  | {operation: 'claim'; controllerId: string; expectedEpoch: number}
  | {operation: 'read'; after: number; stable?: true}
  | {operation: 'write'; requestId: string; data: string}
  | {operation: 'receipt'; requestId: string}
  | {operation: 'resize'; cols: number; rows: number};
type Receipt = {hash: string; state: 'written' | 'unknown'};

type Terminal = {write(data: string): number; resize(cols: number, rows: number): void; close(): void};
// The pinned Bun types predate its POSIX terminal option.
const spawnTerminal = Bun.spawn as unknown as (argv: string[], options: {
  cwd: string;
  env: Record<string, string>;
  detached: true;
  terminal: {cols: number; rows: number; data: (terminal: Terminal, bytes: Uint8Array) => void; exit: () => void};
}) => Pick<Bun.Subprocess, 'pid' | 'exited' | 'exitCode'> & {terminal: Terminal};

type Signal = 'SIGTERM' | 'SIGKILL';
type SpawnOptions = Omit<Parameters<typeof spawnTerminal>[1], 'detached'>;
type Child = ReturnType<typeof spawnTerminal> & {signal(signal: Signal): void};

function spawn(argv: string[], options: SpawnOptions): Child {
  if (process.platform === 'win32') {
    const child = spawnWindowsPty(argv, options);
    let exitCode: number | null = null;
    const exited = child.exited.then(code => { exitCode = code; return code; });
    return {pid: child.pid, terminal: child.terminal, exited, get exitCode() { return exitCode; },
      signal: signal => child.kill(signal)};
  }
  const child = spawnTerminal(argv, {...options, detached: true});
  return {pid: child.pid, terminal: child.terminal, exited: child.exited, get exitCode() { return child.exitCode; },
    signal(signal) {
      try { process.kill(-child.pid, signal); } catch { /* The launch group already exited. */ }
    }};
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && !value.includes('\0');
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const validSize = (cols: unknown, rows: unknown) => integer(cols, 20, 300) && integer(rows, 5, 150);

function operation(value: unknown): WorkroomPtyOperation | null {
  if (!object(value)) return null;
  const keys = Object.keys(value).length;
  const hasId = typeof value.requestId === 'string' && requestIdPattern.test(value.requestId);
  switch (value.operation) {
    case 'status': case 'close': return keys === 1 ? value as WorkroomPtyOperation : null;
    case 'claim': return keys === 3 && text(value.controllerId) && uuid.test(value.controllerId)
      && integer(value.expectedEpoch, 0, Number.MAX_SAFE_INTEGER - 1) ? value as WorkroomPtyOperation : null;
    case 'read': return (keys === 2 || keys === 3 && value.stable === true) && integer(value.after, 0, Number.MAX_SAFE_INTEGER) ? value as WorkroomPtyOperation : null;
    case 'resize': return keys === 3 && validSize(value.cols, value.rows) ? value as WorkroomPtyOperation : null;
    case 'receipt': return keys === 2 && hasId ? value as WorkroomPtyOperation : null;
    case 'write': return keys === 3 && hasId && typeof value.data === 'string' && value.data.length > 0
      && Buffer.byteLength(value.data) <= MAX_WRITE_BYTES ? value as WorkroomPtyOperation : null;
    default: return null;
  }
}

/** Owns one local terminal. Call request only from a transport that has authenticated its peer. */
export function createWorkroomPtySession(boot: WorkroomPtySessionConfig) {
  const decoder = new TextDecoder();
  const chunks: {seq: number; text: string}[] = [];
  const receipts = new Map<string, Receipt>();
  let cursor = 0, buffered = 0, closing = false, exitCode: number | null = null;
  let {cols, rows} = boot;
  let controllerId: string | null = null, controllerEpoch = 0;
  let terminal: Terminal | undefined;
  let disposed = false;
  let viewerPaste: ViewerReplyFilterState = {pasteOpen: false};
  const heldReplies: string[] = [];
  const screen = new AiTerminalScreen(cols, rows, undefined, data => {
    if (closing || !terminal) return;
    if (viewerPaste.pasteOpen) {
      heldReplies.push(data);
      if (heldReplies.length > 8) heldReplies.shift();
      return;
    }
    try { terminal.write(data); } catch { /* The child may have exited since it wrote the query. */ }
  });
  let endOutput!: () => void;
  const eof = new Promise<void>(resolve => { endOutput = resolve; });
  function append(data: string) {
    if (disposed) return;
    for (let offset = 0; offset < data.length;) {
      let end = Math.min(data.length, offset + 1024);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1]!)) end--;
      const part = data.slice(offset, end);
      chunks.push({seq: ++cursor, text: part});
      buffered += part.length;
      offset = end;
    }
    while (buffered > MAX_OUTPUT_CHARS) buffered -= chunks.shift()!.text.length;
    screen.write(data, cursor);
  }
  let child: Child;
  try {
    child = spawn(boot.argv, {
      cwd: boot.cwd, env: boot.env,
      terminal: {
        cols, rows,
        data: (_terminal, bytes) => append(decoder.decode(bytes, {stream: true})),
        exit: endOutput,
      },
    });
  } catch (error) {
    screen.dispose();
    throw error;
  }
  const pty = terminal = child.terminal;
  const reply = (body: Record<string, unknown>, status = 200) => ({body, status});
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  function disposeTerminal() {
    if (disposed) return;
    disposed = true;
    clearTimeout(killTimer);
    screen.dispose();
    pty.close();
  }

  function closeTerminal() {
    if (closing || child.exitCode !== null) return;
    closing = true;
    child.signal('SIGTERM');
    killTimer = setTimeout(() => { if (child.exitCode === null) child.signal('SIGKILL'); }, 500);
    killTimer.unref();
  }
  function write(requestId: string, data: string) {
    const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const previous = receipts.get(requestId);
    if (previous) return previous.hash === hash ? reply({state: previous.state}) : reply({error: 'id-reused'}, 409);
    if (closing || child.exitCode !== null) return reply({error: 'terminal-closed'}, 409);
    if (receipts.size >= MAX_RECEIPTS) return reply({error: 'receipt-limit'}, 429);
    const receipt: Receipt = {hash, state: 'unknown'};
    receipts.set(requestId, receipt);
    try {
      const nextPaste = {...viewerPaste};
      const input = stripViewerTerminalReplies(data, nextPaste, {ambiguousIsReply: screen.answeredPlainCursorRecently()});
      if (input && pty.write(input) !== Buffer.byteLength(input)) return reply({state: 'unknown'});
      viewerPaste = nextPaste;
      receipt.state = 'written';
      if (!viewerPaste.pasteOpen) {
        for (const response of heldReplies.splice(0)) pty.write(response);
      }
    } catch { /* An uncertain user write stays bound to its request ID. */ }
    return reply({state: receipt.state});
  }
  function request(value: unknown, requestController: string | null) {
    const op = operation(value);
    if (!op) return reply({error: 'invalid-operation'}, 400);
    if (boot.requireController && op.operation !== 'status' && op.operation !== 'claim'
      && (!controllerId || requestController !== controllerId))
      return reply({error: 'controller-replaced'}, 409);
    switch (op.operation) {
      case 'status': return reply({ownerPid: process.pid, childPid: child.pid, closing, exitCode, cursor, cols, rows, answersTerminalQueries: true, stableChunks: true, pasteOpen:viewerPaste.pasteOpen,
        ...(boot.requireController ? {controllerEpoch, sessionFingerprint: boot.sessionFingerprint} : {})});
      case 'claim':
        if (!boot.requireController) return reply({error: 'controller-unsupported'}, 409);
        if (closing || child.exitCode !== null) return reply({error: 'terminal-closed'}, 409);
        if (controllerId === op.controllerId && controllerEpoch === op.expectedEpoch + 1) return reply({controllerEpoch});
        if (controllerEpoch !== op.expectedEpoch) return reply({error: 'controller-replaced'}, 409);
        controllerId = op.controllerId;
        return reply({controllerEpoch: ++controllerEpoch});
      case 'read': return op.after <= cursor ? reply(op.stable
        ? {...terminalOutputPage(chunks, op.after, false), exitCode}
        : terminalOutputPage(chunks, op.after)) : reply({error: 'invalid-cursor'}, 409);
      case 'receipt': return reply({state: receipts.get(op.requestId)?.state ?? 'missing'});
      case 'write': return write(op.requestId, op.data);
      case 'resize':
        if (closing || child.exitCode !== null) return reply({error: 'terminal-closed'}, 409);
        pty.resize(op.cols, op.rows);
        cols = op.cols;
        rows = op.rows;
        screen.resize(cols, rows);
        return reply({resized: true});
      case 'close':
        closeTerminal();
        return reply({closing: true});
    }
  }

  const ended = child.exited.then(async code => {
    closing = true;
    clearTimeout(killTimer);
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([eof, new Promise(resolve => { drainTimer = setTimeout(resolve, 1_000); })]);
    clearTimeout(drainTimer);
    append(decoder.decode());
    disposeTerminal();
    exitCode = code;
  });

  return {
    request,
    ended,
    close: closeTerminal,
    abort() {
      closing = true;
      if (child.exitCode === null) child.signal('SIGKILL');
      disposeTerminal();
    },
  };
}
