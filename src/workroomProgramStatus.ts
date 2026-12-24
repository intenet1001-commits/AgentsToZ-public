/**
 * What a program reports about itself through terminal escapes (S09), for CLIs that have no transcript the host can
 * read (generic CLIs, Hermes, agy). Pure and browser-safe; the headless screen (src/aiTerminalScreen.ts) registers the
 * handlers and the activity sampler (src/aiTerminalActivity.ts `workroomSampleInputs`) turns them into reducer inputs.
 *
 * - OSC 7501 (Program Status Protocol): `OSC 7501 ; key=value(:key=value)* ST`. `state` is idle | working | done |
 *   blocked | error | clear; `kind` (permission | question | auth) only with `blocked`; `msg`/`title` are base64 UTF-8.
 *   A report with an `id` is another record's (a child's), never the program's own: ignored. `?` (feature detection) is
 *   never answered — the host writes nothing back.
 * - OSC 9;4;st;pr (ConEmu/Windows Terminal progress): st 1–4 says the program is running something, 0 removes it.
 * - OSC 9 with a message (not `9;<number>`), OSC 777 `notify;…` and BEL: the program asked for attention. Their text is
 *   never kept.
 *
 * Calibrated nowhere yet: no recorded generic CLI emits these in tests/fixtures (they are standards that some CLIs speak).
 * So they only ever add proof the screen tier lacked: a blocked report is an exact question, a done report an exact turn
 * end, an error report a turn end with a reason; an attention ring only shortens the guessed turn end.
 */

export const WORKROOM_PROGRAM_REPORT_MAX = 4096;
/** Characters of a report's `msg`/`title` kept (one line). */
export const WORKROOM_PROGRAM_TEXT_MAX = 120;

export type WorkroomProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type WorkroomProgramWaitKind = 'permission' | 'question' | 'auth';
export interface WorkroomProgramReport {state: WorkroomProgramState; kind?: WorkroomProgramWaitKind; text?: string}

const STATES: readonly string[] = ['idle', 'working', 'done', 'blocked', 'error'];
const KINDS: readonly string[] = ['permission', 'question', 'auth'];
const KEY = /^[a-z]{1,16}$/;
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const INVISIBLE = /[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/** One line of at most `max` characters, invisible formatting removed (never half a surrogate pair). */
export function workroomOneLine(text: string, max = WORKROOM_PROGRAM_TEXT_MAX): string {
  return Array.from(text.replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}

function decode(value: string): string | null {
  if (!B64.test(value) || value.length > 2732) return null;
  const bare = value.replace(/=+$/, '');
  if (bare.length % 4 === 1) return null;
  try {
    const binary = atob(bare + '='.repeat((4 - (bare.length % 4)) % 4));
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
    return CONTROL.test(text) ? null : text;
  } catch { return null; }
}

/**
 * The payload between `7501;` and the terminator → the program's own report, `{state:'idle'}` for `clear`, or null
 * (a query, another record's report, malformed, over a limit). Never throws.
 */
export function parseWorkroomProgramReport(data: string): WorkroomProgramReport | null {
  try {
    if (typeof data !== 'string' || data.length > WORKROOM_PROGRAM_REPORT_MAX) return null;
    const pairs = new Map<string, string>();
    for (const raw of data.split(':')) {
      const eq = raw.indexOf('=');
      if (eq < 0) continue;
      const key = raw.slice(0, eq).trim(), value = raw.slice(eq + 1).trim();
      if (!KEY.test(key) || !VALUE.test(value)) continue;
      pairs.set(key, value);
    }
    const state = pairs.get('state');
    if (state === undefined || pairs.has('id')) return null;
    if (state === 'clear') return {state: 'idle'};
    if (!STATES.includes(state)) return null;
    const report: WorkroomProgramReport = {state: state as WorkroomProgramState};
    const kind = pairs.get('kind');
    if (state === 'blocked' && kind !== undefined && KINDS.includes(kind)) report.kind = kind as WorkroomProgramWaitKind;
    for (const key of ['msg', 'title']) {
      const value = pairs.get(key);
      if (value === undefined) continue;
      const text = decode(value);
      if (text === null) return null;
      const line = workroomOneLine(text);
      if (line && !report.text) report.text = line;
    }
    return report;
  } catch { return null; }
}

/** OSC 9 payload: a progress report (`4;st[;pr]` → running or not), a message (attention), or another numbered report (null). */
export function parseWorkroomOsc9(data: string): {progress: boolean} | {attention: true} | null {
  if (typeof data !== 'string') return null;
  const progress = /^4;([0-4])(?:;\d{0,3})?$/.exec(data);
  if (progress) return {progress: progress[1] !== '0'};
  if (/^\d+(?:;|$)/.test(data)) return null;
  return data.trim() ? {attention: true} : null;
}

/** OSC 777 payload: only `notify;…` asks for attention. */
export const workroomOsc777Attention = (data: string) => typeof data === 'string' && data.startsWith('notify;');

/** What the screen heard so far; counters only grow, so the sampler can tell what is new since its last look. */
export interface WorkroomProgramSignals {
  /** The latest own report and its sequence number (0: none yet). */
  report: WorkroomProgramReport | null;
  reportSeq: number;
  /** An OSC 9;4 progress bar is shown (the program runs something). */
  progress: boolean;
  /** Attention requests heard (BEL, OSC 9 message, OSC 777 notify). */
  attention: number;
}
export const emptyWorkroomProgramSignals = (): WorkroomProgramSignals => ({report: null, reportSeq: 0, progress: false, attention: 0});

/**
 * Whether visible rows changed in a way that means work, for CLIs with no transcript (S09): braille spinner cells
 * (U+2800–U+28FF), the classic `|/-\` spinner glyphs on their own, and a clock (`12:34` / `12:34:56`, a 1 Hz status
 * line) are blanked before comparing, so an idle animation never reads as sustained change.
 */
export function workroomRowsWorkKey(rows: readonly string[]): string {
  return rows.map(row => row
    .replace(/[\u2800-\u28ff]/g, ' ')
    .replace(/[◐◓◑◒●○◴◷◶◵✶✳✢✻✽·∙•]/g, ' ')
    .replace(/(^|\s)[|/\\-](?=\s|$)/g, '$1 ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, '#')
    .replace(/\b\d+(?:\.\d+)?\s?(?:s|ms|m|초|분)\b/g, '#')
    .replace(/\s+$/, '')).join('\n');
}
