/**
 * The Screen-registered Workroom's oracle (docs/claude/screen-workroom.md, 「판정자」; design §4.4, C4).
 *
 * The sidecar never decides on its own whether a Screen-registered phone may use this Mac's Workroom: it asks the codesign-checked
 * AgentsToZ Screen binary, every time, through two CLI flags (contract (a) of src/screenWorkroomDirectContracts.ts):
 * - `--workroom-verdict` — the live verdict (Screen identity, epoch, power, safety, hold, the phone rows and their switches);
 * - `--workroom-host-statement` — the Screen identity's signature over one connection's handshake.
 *
 * The binary is checked the way src/workroomViewerScreenIdentity.ts checks it (realpath → `codesign --verify --strict -R <team
 * requirement>` → Info.plist capability) before each run; input goes on stdin, never argv; each run is limited to 1.5 s and
 * 64 KiB of output; the output is parsed strictly (unknown keys refused). A verdict or an unavailable outcome is cached for at
 * most five seconds; while any Screen-bound session lives the oracle polls every fifteen seconds with a fresh read and tells its
 * subscribers, which apply `screenWorkroomDisposition` (end / pause / read-only — the one order, defined in the contracts).
 *
 * Status files are never read (I10): only the signed binary's output counts. Errors carry a classification only — no path,
 * key, address or output text. Server-only.
 */
import { realpathSync } from 'node:fs';
import {
  SCREEN_WORKROOM_CLI_CAPABILITY_KEY,
  SCREEN_WORKROOM_CLI_CAPABILITY_VALUE,
  SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG,
  SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES,
  SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE,
  SCREEN_WORKROOM_CLI_TIMEOUT_MS,
  SCREEN_WORKROOM_CLI_VERDICT_FLAG,
  parseScreenWorkroomHostStatementOutput,
  parseScreenWorkroomVerdictOutput,
  screenWorkroomDisposition,
  serializeScreenWorkroomHostStatementInput,
  serializeScreenWorkroomVerdictRequest,
  type ScreenWorkroomDisposition,
  type ScreenWorkroomHostStatementRefusal,
  type ScreenWorkroomOracleOutcome,
  type ScreenWorkroomOracleUnavailableCause,
} from './screenWorkroomDirectContracts';
import type { ScreenWorkroomStatementFields } from './screenWorkroomDirectProtocol';

/** At most this long a request may rely on an earlier read (design §4.4: 「캐시 ≤5초」). */
export const SCREEN_WORKROOM_ORACLE_CACHE_MS = 5_000;
/** While any Screen-bound session lives (design §4.4: 「15초마다 폴링」). */
export const SCREEN_WORKROOM_ORACLE_POLL_MS = 15_000;

const SCREEN_BUNDLE = '/Applications/AgentsToZ Screen.app';
const SCREEN_EXECUTABLE = SCREEN_BUNDLE + '/Contents/MacOS/AgentsToZScreen';
/** The same designated requirement as src/workroomViewerScreenIdentity.ts: this bundle id, Developer ID, this team. */
const SCREEN_REQUIREMENT = 'identifier "com.intenet.agentstozbycs.screen" and anchor apple generic and '
  + 'certificate 1[field.1.2.840.113635.100.6.2.6] exists and '
  + 'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "DA8QKAQ2C9"';
/** codesign and plutil get more room than the CLI: they read the bundle, not the keychain. */
const CHECK_TIMEOUT_MS = 5_000;

export interface ScreenWorkroomCliResult {
  exitCode: number;
  stdout: string;
}

export interface ScreenWorkroomCliRunInput {
  executable: string;
  flag: typeof SCREEN_WORKROOM_CLI_VERDICT_FLAG | typeof SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG | string;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

/** Runs the checked executable once. `'timeout'` when it did not finish in time (it is killed). */
export type ScreenWorkroomCliRun = (input: ScreenWorkroomCliRunInput) => Promise<ScreenWorkroomCliResult | 'timeout'>;

export type ScreenWorkroomBinaryCheck = () => Promise<
  | { ok: true; executable: string }
  | { ok: false; cause: Extract<ScreenWorkroomOracleUnavailableCause, 'not-installed' | 'signature' | 'capability-missing' | 'capability-newer'> }
>;

/** `plutil -extract … raw` output: exactly `1` is this version; a larger plain integer is a newer Screen; anything else is missing. */
export function checkScreenWorkroomCapability(raw: string | null): 'ok' | 'capability-missing' | 'capability-newer' {
  const value = raw?.trim() ?? '';
  if (value === SCREEN_WORKROOM_CLI_CAPABILITY_VALUE) return 'ok';
  if (/^[1-9][0-9]{0,8}$/.test(value) && Number(value) > Number(SCREEN_WORKROOM_CLI_CAPABILITY_VALUE)) return 'capability-newer';
  return 'capability-missing';
}

async function readLimited(stream: ReadableStream<Uint8Array>, maxBytes: number, signal: AbortSignal): Promise<{ text: string; cut: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cut = false;
  // A killed CLI's own child could hold the pipe open: stop reading when the time is up.
  const stop = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        total = maxBytes;
        cut = true;
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } catch {
    // Cancelled on timeout: what was read so far is never used.
  } finally {
    signal.removeEventListener('abort', stop);
    if (cut) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(bytes), cut };
}

/**
 * The default runner: spawns `executable flag`, writes stdin and closes it, reads at most `maxOutputBytes` of stdout (stderr is
 * discarded — it may name paths). Output past the limit kills the process and reports a failed exit, so it never parses.
 */
export const runScreenWorkroomCli: ScreenWorkroomCliRun = async input => {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, input.timeoutMs);
  try {
    const child = Bun.spawn([input.executable, input.flag], {
      stdin: 'pipe', stdout: 'pipe', stderr: 'ignore', signal: controller.signal, env: { PATH: '/usr/bin:/bin' },
    });
    try {
      child.stdin.write(input.stdin);
      await child.stdin.end();
    } catch { /* a CLI that exits before reading stdin still answers by its exit code */ }
    const output = await readLimited(child.stdout as ReadableStream<Uint8Array>, input.maxOutputBytes, controller.signal);
    if (timedOut) return 'timeout';
    if (output.cut) child.kill('SIGKILL');
    const exitCode = await child.exited;
    if (timedOut) return 'timeout';
    return { exitCode: output.cut ? -1 : exitCode, stdout: output.text };
  } catch {
    if (timedOut) return 'timeout';
    throw new Error('SCREEN_WORKROOM_CLI_SPAWN_FAILED');
  } finally {
    clearTimeout(timer);
  }
};

async function runTool(command: string[]): Promise<string | null> {
  try {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'ignore', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    const [output, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return exitCode === 0 ? output.trim() : null;
  } catch {
    return null;
  }
}

/** One integer key of the installed Screen's Info.plist (`plutil -extract … raw`), or null. Read after `checkInstalledScreenBinary`. */
export async function readInstalledScreenInfoKey(key: string): Promise<string | null> {
  if (process.platform !== 'darwin' || !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(key)) return null;
  return runTool(['/usr/bin/plutil', '-extract', key, 'raw', SCREEN_BUNDLE + '/Contents/Info.plist']);
}

/** This Mac's genuine Screen helper, or why not. Never a supplied path (I10). */
export const checkInstalledScreenBinary: ScreenWorkroomBinaryCheck = async () => {
  if (process.platform !== 'darwin') return { ok: false, cause: 'not-installed' };
  try {
    if (realpathSync(SCREEN_BUNDLE) !== SCREEN_BUNDLE || realpathSync(SCREEN_EXECUTABLE) !== SCREEN_EXECUTABLE) return { ok: false, cause: 'not-installed' };
  } catch {
    return { ok: false, cause: 'not-installed' };
  }
  if (await runTool(['/usr/bin/codesign', '--verify', '--strict', '-R=' + SCREEN_REQUIREMENT, SCREEN_BUNDLE]) === null) return { ok: false, cause: 'signature' };
  const capability = checkScreenWorkroomCapability(await runTool(['/usr/bin/plutil', '-extract', SCREEN_WORKROOM_CLI_CAPABILITY_KEY, 'raw', SCREEN_BUNDLE + '/Contents/Info.plist']));
  if (capability !== 'ok') return { ok: false, cause: capability };
  return { ok: true, executable: SCREEN_EXECUTABLE };
};

export type ScreenWorkroomHostStatementResult =
  | { kind: 'signed'; macFp: string; sig: string }
  | { kind: 'refused'; code: ScreenWorkroomHostStatementRefusal }
  | { kind: 'unavailable'; cause: ScreenWorkroomOracleUnavailableCause };

export interface ScreenWorkroomOracleOptions {
  run?: ScreenWorkroomCliRun;
  checkBinary?: ScreenWorkroomBinaryCheck;
  now?: () => number;
  /** Default true. Tests drive polls themselves. */
  autoPoll?: boolean;
  setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export type ScreenWorkroomOracleListener = (outcome: ScreenWorkroomOracleOutcome) => void | Promise<void>;

export class ScreenWorkroomOracle {
  readonly #run: ScreenWorkroomCliRun;
  readonly #checkBinary: ScreenWorkroomBinaryCheck;
  readonly #now: () => number;
  readonly #setTimer: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  readonly #clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  readonly #listeners = new Set<ScreenWorkroomOracleListener>();
  #cached: ScreenWorkroomOracleOutcome | null = null;
  #inFlight: Promise<ScreenWorkroomOracleOutcome> | null = null;
  #polling = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #pollWork: Promise<void> = Promise.resolve();
  #disposed = false;

  constructor(options: ScreenWorkroomOracleOptions = {}) {
    this.#run = options.run ?? runScreenWorkroomCli;
    this.#checkBinary = options.checkBinary ?? checkInstalledScreenBinary;
    this.#now = options.now ?? Date.now;
    this.#setTimer = options.setTimer ?? setTimeout;
    this.#clearTimer = options.clearTimer ?? clearTimeout;
  }

  /** The last outcome read (no run), or null. For display only — decisions call `outcome()`. */
  peek(): ScreenWorkroomOracleOutcome | null {
    return this.#cached;
  }

  /**
   * The current outcome: a cached one at most `SCREEN_WORKROOM_ORACLE_CACHE_MS` old, or a fresh read. Concurrent callers share
   * one run. `fresh` skips the cache (a poll, an authorize).
   */
  outcome(options: { fresh?: boolean } = {}): Promise<ScreenWorkroomOracleOutcome> {
    const cached = this.#cached;
    if (!options.fresh && cached && this.#now() - cached.at < SCREEN_WORKROOM_ORACLE_CACHE_MS && this.#now() >= cached.at) {
      return Promise.resolve(cached);
    }
    if (this.#inFlight) return this.#inFlight;
    const work = this.#read().then(outcome => {
      this.#cached = outcome;
      return outcome;
    }).finally(() => { if (this.#inFlight === work) this.#inFlight = null; });
    this.#inFlight = work;
    return work;
  }

  async #read(): Promise<ScreenWorkroomOracleOutcome> {
    const unavailable = (cause: ScreenWorkroomOracleUnavailableCause): ScreenWorkroomOracleOutcome => ({ kind: 'unavailable', cause, at: this.#now() });
    const binary = await this.#checkBinary().catch(() => ({ ok: false as const, cause: 'not-installed' as const }));
    if (!binary.ok) return unavailable(binary.cause);
    let result: ScreenWorkroomCliResult | 'timeout';
    try {
      result = await this.#run({
        executable: binary.executable, flag: SCREEN_WORKROOM_CLI_VERDICT_FLAG, stdin: serializeScreenWorkroomVerdictRequest(),
        timeoutMs: SCREEN_WORKROOM_CLI_TIMEOUT_MS, maxOutputBytes: SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES,
      });
    } catch {
      return unavailable('exit');
    }
    if (result === 'timeout') return unavailable('timeout');
    if (result.exitCode !== 0) return unavailable('exit');
    try {
      return { kind: 'verdict', verdict: parseScreenWorkroomVerdictOutput(result.stdout), at: this.#now() };
    } catch {
      return unavailable('malformed');
    }
  }

  /**
   * The Screen identity's signature over one connection's statement. Never cached: each connection has its own nonce and
   * ephemerals. A signature must come with exit 0 and a refusal with exit 3; any other pairing is `malformed`. The caller
   * checks that `macFp` is the Mac the listener is bound to before using the signature.
   */
  async hostStatement(fields: ScreenWorkroomStatementFields & { hostKey: string }): Promise<ScreenWorkroomHostStatementResult> {
    let stdin: string;
    try {
      stdin = await serializeScreenWorkroomHostStatementInput(fields);
    } catch {
      return { kind: 'unavailable', cause: 'malformed' };
    }
    const binary = await this.#checkBinary().catch(() => ({ ok: false as const, cause: 'not-installed' as const }));
    if (!binary.ok) return { kind: 'unavailable', cause: binary.cause };
    let result: ScreenWorkroomCliResult | 'timeout';
    try {
      result = await this.#run({
        executable: binary.executable, flag: SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG, stdin,
        timeoutMs: SCREEN_WORKROOM_CLI_TIMEOUT_MS, maxOutputBytes: SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES,
      });
    } catch {
      return { kind: 'unavailable', cause: 'exit' };
    }
    if (result === 'timeout') return { kind: 'unavailable', cause: 'timeout' };
    if (result.exitCode !== 0 && result.exitCode !== SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE) return { kind: 'unavailable', cause: 'exit' };
    try {
      const parsed = parseScreenWorkroomHostStatementOutput(result.stdout);
      if ((parsed.kind === 'signed') !== (result.exitCode === 0)) return { kind: 'unavailable', cause: 'malformed' };
      return parsed;
    } catch {
      return { kind: 'unavailable', cause: 'malformed' };
    }
  }

  /** Every poll's outcome goes to each listener. Returns the unsubscribe. A throwing listener does not stop the others. */
  subscribe(listener: ScreenWorkroomOracleListener): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  /** On while at least one Screen-bound session lives; off otherwise (no background spawns for an idle Mac). */
  setPolling(active: boolean): void {
    if (this.#disposed) return;
    if (active === this.#polling) return;
    this.#polling = active;
    if (active) this.#scheduleNext();
    else if (this.#timer) { this.#clearTimer(this.#timer); this.#timer = null; }
  }

  /** Resolves once the poll that is running (if any) has told every listener. For tests and an orderly shutdown. */
  settled(): Promise<void> {
    return this.#pollWork;
  }

  dispose(): void {
    this.#disposed = true;
    this.#polling = false;
    if (this.#timer) this.#clearTimer(this.#timer);
    this.#timer = null;
    this.#listeners.clear();
  }

  #scheduleNext(): void {
    if (this.#timer) this.#clearTimer(this.#timer);
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      this.#pollWork = this.#pollOnce().finally(() => { if (this.#polling && !this.#disposed) this.#scheduleNext(); });
    }, SCREEN_WORKROOM_ORACLE_POLL_MS);
  }

  async #pollOnce(): Promise<void> {
    if (this.#disposed) return;
    const outcome = await this.outcome({ fresh: true });
    for (const listener of [...this.#listeners]) {
      try {
        await listener(outcome);
      } catch {
        // One listener's failure must not leave another session unended (or stop the next poll).
      }
    }
  }
}

/** The disposition of each live session under one outcome, by session id (the contracts' order, applied per session). */
export function screenWorkroomSessionDispositions(
  outcome: ScreenWorkroomOracleOutcome,
  sessions: Iterable<{ sessionId: string; deviceFp: string; macFp: string; epoch: number }>,
): Map<string, ScreenWorkroomDisposition> {
  const result = new Map<string, ScreenWorkroomDisposition>();
  for (const session of sessions) result.set(session.sessionId, screenWorkroomDisposition(outcome, session));
  return result;
}
