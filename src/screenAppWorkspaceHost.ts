/**
 * The Mac's half of 「등록된 Mac에서 설정 받기」 off the Mac's Wi‑Fi (2026-12-17, docs/claude/screen-workroom.md).
 *
 * A phone that holds only the web portal asks, through that page's existing relay session (the mobile workspace action
 * `app-workspace.statement`), for this Mac's app workspace. The values are public (the phone-connection QR's); what matters is
 * that the page cannot choose them. So this Mac has its Screen identity — the key the phone pinned when it registered with
 * Screen — sign them with the phone's nonce, through the codesign-verified Screen CLI `--workspace-statement`. The page and
 * the relay only carry the statement; the phone verifies it natively against its pinned key.
 *
 * Nothing here is secret, and nothing is authorised: no pairing, no session, no Face ID. A Screen from before the flag is never
 * run with it (any unknown flag opens Screen's menu app): its Info.plist must carry `AgentsToZWorkspaceStatement`.
 */
import {
  parseScreenAppWorkspaceNonce,
  parseScreenAppWorkspaceStatementOutput,
  parseScreenWorkroomAppWorkspace,
  SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY,
  SCREEN_APP_WORKSPACE_ACTION,
  SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG,
  SCREEN_APP_WORKSPACE_STATEMENT_LIFETIME_MS,
  serializeScreenAppWorkspaceStatementInput,
  type ScreenAppWorkspaceAnswer,
  type ScreenWorkroomAppWorkspace,
} from './screenWorkroomDirectProtocol';

export { SCREEN_APP_WORKSPACE_ACTION };
import { SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES, SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE, SCREEN_WORKROOM_CLI_TIMEOUT_MS } from './screenWorkroomDirectContracts';
import {
  checkInstalledScreenBinary,
  readInstalledScreenInfoKey,
  runScreenWorkroomCli,
  type ScreenWorkroomBinaryCheck,
  type ScreenWorkroomCliRun,
} from './screenWorkroomOracle';

export interface ScreenAppWorkspaceHostOptions {
  /** The public values this Mac's phone-connection QR would carry, or null (no Supabase project here). */
  workspace: () => ScreenWorkroomAppWorkspace | null;
  /** False on a development or test server: it never spawns Screen (as the Screen Workroom listener). */
  screenAllowed: boolean;
  now?: () => number;
  checkBinary?: ScreenWorkroomBinaryCheck;
  readInfoKey?: (key: string) => Promise<string | null>;
  run?: ScreenWorkroomCliRun;
}

/** `plutil` raw value of the capability key: a positive integer means this Screen knows `--workspace-statement`. */
export function screenKnowsWorkspaceStatement(raw: string | null): boolean {
  return /^[1-9][0-9]{0,8}$/.test(raw?.trim() ?? '');
}

/** How long one codesign + Info.plist check of the installed Screen is reused (a request per tap, not per Screen launch). */
export const SCREEN_APP_WORKSPACE_CHECK_CACHE_MS = 60_000;
/** At most this many signatures a minute, one at a time: a paired page could otherwise make the Screen sign in a loop. */
export const SCREEN_APP_WORKSPACE_RATE_PER_MINUTE = 6;

type Unavailable = Extract<ScreenAppWorkspaceAnswer, { unavailable: unknown }>['unavailable'];
type ScreenCheck = { ok: true; executable: string } | { ok: false; unavailable: Unavailable };

/**
 * This Mac's answers: the Screen check cached for a minute, one signature in flight, six a minute. A request beyond either
 * limit is `screen-unavailable` (the phone says so and keeps the QR); nothing is queued or retried here.
 */
export class ScreenAppWorkspaceHost {
  readonly #options: ScreenAppWorkspaceHostOptions;
  #check: { at: number; value: ScreenCheck } | null = null;
  #inFlight = false;
  #recent: number[] = [];

  constructor(options: ScreenAppWorkspaceHostOptions) { this.#options = options; }

  async answer(nonce: string): Promise<ScreenAppWorkspaceAnswer> {
    const checkedNonce = parseScreenAppWorkspaceNonce(nonce);
    const now = (this.#options.now ?? Date.now)();
    this.#recent = this.#recent.filter(at => now - at < 60_000);
    if (this.#inFlight || this.#recent.length >= SCREEN_APP_WORKSPACE_RATE_PER_MINUTE) return { v: 1, unavailable: 'screen-unavailable' };
    this.#inFlight = true;
    this.#recent.push(now);
    try {
      return await readScreenAppWorkspaceAnswer(checkedNonce, { ...this.#options, screenCheck: () => this.#screenCheck() });
    } finally {
      this.#inFlight = false;
    }
  }

  async #screenCheck(): Promise<ScreenCheck> {
    const now = (this.#options.now ?? Date.now)();
    if (this.#check && now - this.#check.at >= 0 && now - this.#check.at < SCREEN_APP_WORKSPACE_CHECK_CACHE_MS) return this.#check.value;
    const value = await checkScreen(this.#options);
    this.#check = { at: now, value };
    return value;
  }
}

async function checkScreen(options: ScreenAppWorkspaceHostOptions): Promise<ScreenCheck> {
  const binary = await (options.checkBinary ?? checkInstalledScreenBinary)().catch(() => ({ ok: false as const, cause: 'not-installed' as const }));
  if (!binary.ok) return { ok: false, unavailable: binary.cause === 'capability-missing' ? 'screen-outdated' : 'screen-unavailable' };
  const capability = await (options.readInfoKey ?? readInstalledScreenInfoKey)(SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY).catch(() => null);
  if (!screenKnowsWorkspaceStatement(capability)) return { ok: false, unavailable: 'screen-outdated' };
  return { ok: true, executable: binary.executable };
}

/** One answer for one nonce, no cache or limit (`ScreenAppWorkspaceHost` adds them). Never throws after the nonce check: a
 *  doubtful step is `screen-unavailable` (never a statement made up here). */
export async function readScreenAppWorkspaceAnswer(nonce: string,
  options: ScreenAppWorkspaceHostOptions & { screenCheck?: () => Promise<ScreenCheck> }): Promise<ScreenAppWorkspaceAnswer> {
  const unavailable = (code: Unavailable): ScreenAppWorkspaceAnswer => ({ v: 1, unavailable: code });
  const checkedNonce = parseScreenAppWorkspaceNonce(nonce);
  let workspace: ScreenWorkroomAppWorkspace;
  try {
    const raw = options.workspace();
    if (!raw) return unavailable('no-workspace');
    workspace = parseScreenWorkroomAppWorkspace(raw);
  } catch {
    return unavailable('no-workspace');
  }
  if (!options.screenAllowed) return unavailable('screen-unavailable');
  const screen = await (options.screenCheck ?? (() => checkScreen(options)))();
  if (!screen.ok) return unavailable(screen.unavailable);
  // Taken after the checks, just before the Screen starts; the CLI accepts ±15 s of its own clock (load, a slow spawn).
  const issuedAt = Math.floor((options.now ?? Date.now)());
  const expiresAt = issuedAt + SCREEN_APP_WORKSPACE_STATEMENT_LIFETIME_MS;
  let stdin: string;
  try { stdin = serializeScreenAppWorkspaceStatementInput({ nonce: checkedNonce, workspace, issuedAt, expiresAt }); } catch { return unavailable('no-workspace'); }
  let result: Awaited<ReturnType<ScreenWorkroomCliRun>>;
  try {
    result = await (options.run ?? runScreenWorkroomCli)({ executable: screen.executable, flag: SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG, stdin,
      timeoutMs: SCREEN_WORKROOM_CLI_TIMEOUT_MS, maxOutputBytes: SCREEN_WORKROOM_CLI_MAX_OUTPUT_BYTES });
  } catch {
    return unavailable('screen-unavailable');
  }
  if (result === 'timeout' || (result.exitCode !== 0 && result.exitCode !== SCREEN_WORKROOM_CLI_REFUSED_EXIT_CODE)) return unavailable('screen-unavailable');
  try {
    const output = parseScreenAppWorkspaceStatementOutput(result.stdout);
    if ((output.kind === 'signed') !== (result.exitCode === 0)) return unavailable('screen-unavailable');
    if (output.kind === 'refused') return unavailable(output.code === 'no-enabled-phone' ? 'no-enabled-phone' : 'screen-unavailable');
    return { v: 1, macFp: output.macFp, nonce: checkedNonce, ...workspace, issuedAt, expiresAt, sig: output.sig };
  } catch {
    return unavailable('screen-unavailable');
  }
}
