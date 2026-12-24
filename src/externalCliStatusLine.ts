import {stringWidth} from 'bun';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {claudeAgentViewNoticeRow, claudeSessionFooterRow} from './claudeAgentView';

/** Where a host notice may go: a 1-based row, and the 1-based column it starts at (it runs to the end of that row). */
export type NoticeSpot = {row: number; col: number};
type NoticeFrame = {rows: readonly string[]; cursorRow: number; alternate: boolean};

/** A notice needs this many free cells to say anything; a narrower gap is left to the CLI. */
const MIN_NOTICE_CELLS = 24;
const CODEX_FOOTER = /^\s{2}\S.* · Context (?:100|[0-9]{1,2})% left(?: · |\s*$)/;

/**
 * The cells of the current screen that the CLI is not using, per CLI layout, or null when there is no such place (a
 * status message is then left out, and a notice that must be read is written the legacy way). `frame.rows` are the
 * right-trimmed rows of the host's own copy of the screen. Measured live on 2026-12-01 in an isolated tmux, 100×28:
 * - Claude 2.1.333 (main screen, relative moves): its cursor is parked on the row under the footer; the last row is free
 *   while the cursor is above it.
 * - Codex 0.170 (alternate screen by default, absolute moves; the same rows with --no-alt-screen): 「› composer」, one
 *   blank spacer row, the session status line 「  GPT-6.2-Sol high · Context 100% left · <thread>」 and the hint row. The
 *   rows above the composer are its history, so the only free row is that spacer — directly above the status line and
 *   below the cursor.
 * - Hermes 0.22 with OH-MY-HERMES 2.0.4 (alternate screen, the whole screen is its layout): 「─ ready │ opus 5.5 high …」,
 *   a rule, 「❯ composer」, a rule, and the bottom bar 「⚚ [OMH] v2.0.4 │ 0 agents • yolo mode: on」 on the last row, where
 *   its cursor also rests. The rows above are its output, so the notice goes right of the bottom bar after a two-cell gap.
 *   A Hermes with nothing on its last row has that row free (while the cursor is elsewhere).
 * - agy 1.5.20 (main screen, relative moves, grows downwards): a rule, 「> composer」, a rule and the footer
 *   「? for shortcuts      auto · Gemini 4 Neon · high」; the row right under its last drawn row is free until it grows.
 */
export function cliNoticeSpot(agent: AiTerminalAgent, frame: NoticeFrame | null, cols: number): NoticeSpot | null {
  if (!frame || frame.rows.length < 6 || cols < 20) return null;
  const rows = frame.rows, last = rows.length - 1;
  if (agent === 'claude') {
    // Agent View (`claude agents`, alternate screen) keeps a blank row above its dispatch composer. A session opened from
    // it uses every row to the bottom: the notice goes right of its first footer row 「  proj[master]」 (measured 2.1.346 —
    // written at the cursor, the old line was drawn over the composer's lower rule and stayed there).
    if (frame.alternate) {
      const row = claudeAgentViewNoticeRow(frame);
      if (row) return {row, col: 1};
      const footer = claudeSessionFooterRow(frame);
      if (footer === null) return null;
      const text = rows[footer]!.trimEnd(), col = text ? stringWidth(text) + 3 : 1;
      return cols - col + 1 >= MIN_NOTICE_CELLS ? {row: footer + 1, col} : null;
    }
    if (rows[last]!.trim() || frame.cursorRow >= last) return null;
    return {row: rows.length, col: 1};
  }
  if (agent === 'codex') {
    for (let index = last; index > frame.cursorRow + 1; index--) {
      if (!CODEX_FOOTER.test(rows[index]!)) continue;
      return rows[index - 1]!.trim() ? null : {row: index, col: 1};
    }
    return null;
  }
  if (agent === 'hermes') {
    const bar = rows[last]!.trimEnd();
    if (!bar) return frame.cursorRow < last ? {row: rows.length, col: 1} : null;
    const col = stringWidth(bar) + 3;
    return cols - col + 1 >= MIN_NOTICE_CELLS ? {row: rows.length, col} : null;
  }
  if (frame.alternate) return null;
  let bottom = last;
  while (bottom >= 0 && !rows[bottom]!.trim()) bottom--;
  return bottom >= frame.cursorRow && bottom < last ? {row: bottom + 2, col: 1} : null;
}

/**
 * A short host notice on cells the CLI is not using (cliNoticeSpot), for a CLI that repaints its own screen.
 *
 * Measured on Claude 2.1.333 (2026-12-01, isolated tmux): the host's old notice — 「\r\nAgentsToZ: …\r\n」 written at the
 * cursor — lands on the composer's lower rule and the footer. Claude redraws only the cells it believes changed, so the
 * notice was either wiped at once (a change that worked left 「Ag」 and a stray rule + 「❯」 pair in the transcript) or
 * stayed as rubbish over the footer (「작Effort」 on the next slider). Either way the person could not read it. Hermes
 * (prompt_toolkit) showed the same: the line was drawn over its composer rule.
 *
 * The notice is drawn with save-cursor / absolute position / restore-cursor, so the cursor and the CLI's row arithmetic
 * are untouched (none of the four CLIs uses save/restore cursor itself — their raw streams were checked).
 *
 * Claude (`redrawAfterOutput`): the notice is taken off before every chunk of CLI output, so the terminal is exactly what
 * the CLI believes whenever the CLI's bytes are applied, and put back right after it — its last row stays free.
 *
 * Codex, Hermes and agy repaint something every second or faster (a clock, a spinner) and draw into the rows next to the
 * notice as they work; taking it off before every chunk made it blink (Hermes, live). So it is taken off only before a
 * chunk that can move rows or clear the screen (shiftsRows: a line feed, a scroll, an insert/delete of lines, a scroll
 * region, a screen switch or erase), and the host checks its own copy of the screen after the output (`place`): cells of
 * the notice the CLI wrote on are given back as the CLI's text, and the notice is drawn again where cells are free.
 *
 * Nothing is injected while a chunk has ended inside an escape sequence or a multi-byte character.
 */
export class TerminalStatusLine {
  #text: string | null = null;
  #until = 0;
  /** Where the notice should be (or the last row when no spot was given). */
  #spot: NoticeSpot | null = null;
  /** Where it is drawn now, or null. */
  #drawn: NoticeSpot | null = null;
  /** 0 ground, 1 after ESC, 2 inside CSI, 3 inside an OSC/DCS/APC/PM string, 4 ESC inside such a string. */
  #state = 0;
  #utf8 = 0;
  /** Output that moves no rows went over the drawn notice since the host last looked: those cells may be the CLI's now. */
  #touched = false;
  readonly #redrawAfterOutput: boolean;
  constructor(private readonly io: {write(data: string): void; rows(): number; cols(): number; now(): number},
    options: {redrawAfterOutput?: boolean} = {}) {
    this.#redrawAfterOutput = options.redrawAfterOutput ?? true;
  }

  get active(): boolean {return this.#text !== null;}

  /** Its time is up; with `redrawAfterOutput` off, the host takes it off with `place` once it has looked at the screen. */
  get expired(): boolean {return this.#text !== null && this.io.now() >= this.#until;}

  /** Where the notice is drawn now (1-based), or null. */
  get drawn(): NoticeSpot | null {return this.#drawn;}

  /** Shows `message` for `ms` at `spot` (the last row when omitted); a newer one replaces it. */
  show(message: string, ms: number, spot?: NoticeSpot): void {
    this.#erase();
    this.#text = message.replace(/[\x00-\x1f\x7f]/g, ' ');
    this.#until = this.io.now() + ms;
    this.#spot = spot ?? null;
    this.#draw();
  }

  /**
   * The host looked at its copy of the screen. `taken` is what the CLI has in the cells the notice is drawn on, when it
   * wrote anything there (that text goes back, without its colours); `spot` is where the notice may be now, or null.
   */
  place(spot: NoticeSpot | null, taken: string | null = null): void {
    if (taken !== null) this.giveBack(taken);
    this.#touched = false;
    if (this.#text === null) return;
    if (this.io.now() >= this.#until) {this.clear(); return;}
    if (!spot) {this.#erase(); this.#spot = null; return;}
    // Drawn again even where it already is: the CLI may have erased that row without writing on it.
    if (this.#drawn && (this.#drawn.row !== spot.row || this.#drawn.col !== spot.col)) this.#erase();
    this.#spot = spot;
    this.#draw();
  }

  /** Writes `taken` (the CLI's text, from the host's copy of the screen) over the drawn notice's cells: they are the CLI's again. */
  giveBack(taken: string): void {
    if (!this.#drawn || !this.#clean) return;
    this.io.write(`\x1b7\x1b[${this.#drawn.row};${this.#drawn.col}H\x1b[0m${erase(this.#drawn)}${taken.replace(/[\x00-\x1f\x7f]/g, ' ')}\x1b8`);
    this.#drawn = null;
    this.#touched = false;
  }

  /**
   * This chunk would take the notice off (it moves rows), but output since the host last looked may have written the
   * CLI's own text into the notice's cells: a blank erase would delete that text from the person's terminal, and a CLI
   * that draws by diff never repaints it. The host then reads its copy of the screen as it stands before this chunk and
   * gives those cells back (`giveBack`) before passing the chunk on (noticeOutput).
   */
  needsLookBefore(bytes: Uint8Array): boolean {
    return !this.#redrawAfterOutput && this.#touched && this.#drawn !== null && this.#clean && shiftsRows(bytes, this.#state);
  }

  /** Call before the CLI's bytes go to the terminal. */
  before(bytes?: Uint8Array): void {
    if (this.#redrawAfterOutput || !bytes || shiftsRows(bytes, this.#state)) this.#erase();
    else if (this.#drawn) this.#touched = true;
  }

  /** Call after the CLI's bytes went to the terminal. */
  after(bytes: Uint8Array): void {
    this.#scan(bytes);
    if (this.#text === null || !this.#redrawAfterOutput) return;
    if (this.io.now() >= this.#until) {this.#text = null; return;}
    this.#draw();
  }

  /** A timer's look: takes an expired notice off. */
  tick(): void {
    if (this.expired) this.clear();
  }

  /** Takes the notice off (a resize, the end of the session, the CLI using that row). */
  clear(): void {
    this.#text = null;
    this.#erase();
  }

  get #clean(): boolean {return this.#state === 0 && this.#utf8 === 0;}

  #draw(): void {
    if (this.#text === null || !this.#clean) return;
    const rows = this.io.rows(), cols = this.io.cols();
    if (rows < 6 || cols < 20) return;
    const spot = this.#spot ?? {row: rows, col: 1};
    if (spot.row > rows || spot.col < 1 || cols - spot.col < 2) return;
    let text = '';
    for (const char of ' ' + this.#text) {
      if (stringWidth(text + char) > cols - spot.col - 1) {text += '…'; break;}
      text += char;
    }
    // Save cursor (and attributes), the spot, default attributes, erase to the end of the row, dim text, restore.
    this.io.write(`\x1b7\x1b[${spot.row};${spot.col}H\x1b[0m${erase(spot)}\x1b[2m${text}\x1b[0m\x1b8`);
    this.#drawn = spot;
  }

  #erase(): void {
    if (!this.#drawn || !this.#clean) return;
    this.io.write(`\x1b7\x1b[${this.#drawn.row};${this.#drawn.col}H\x1b[0m${erase(this.#drawn)}\x1b8`);
    this.#drawn = null;
    this.#touched = false;
  }

  /** Where the CLI's stream stands at the end of this chunk: only between whole sequences may the host write. */
  #scan(bytes: Uint8Array): void {
    let state = this.#state, utf8 = this.#utf8;
    for (const byte of bytes) {
      if (utf8 > 0 && (byte & 0xc0) === 0x80) {utf8--; continue;}
      utf8 = 0;
      if (state === 0) {
        if (byte === 0x1b) state = 1;
        else if (byte >= 0xf0) utf8 = 3; else if (byte >= 0xe0) utf8 = 2; else if (byte >= 0xc0) utf8 = 1;
      } else if (state === 1) {
        // ESC [ → CSI; ESC ] P ^ _ X → a string; ESC ( ) * + and the like take one more byte, read as a final below.
        state = byte === 0x5b ? 2 : byte === 0x5d || byte === 0x50 || byte === 0x5e || byte === 0x5f || byte === 0x58 ? 3
          : byte >= 0x20 && byte <= 0x2f ? 1 : 0;
      } else if (state === 2) {
        if (byte >= 0x40 && byte <= 0x7e) state = 0;
      } else if (state === 3) {
        if (byte === 0x07) state = 0; else if (byte === 0x1b) state = 4;
      } else {
        state = byte === 0x5c ? 0 : byte === 0x1b ? 4 : 3;
      }
    }
    this.#state = state; this.#utf8 = utf8;
  }
}

/**
 * Passes each chunk of CLI output to the terminal (`apply` writes it to the host's copy of the screen and to the person's
 * terminal) around the notice, in order. Normally at once; when the chunk would take the notice off over cells the CLI
 * may have written on since the last look (needsLookBefore), it first reads the host's copy as it stands before this
 * chunk (`readFrame` waits for every earlier chunk to be parsed) and gives those cells back, and later chunks wait their
 * turn behind it. A copy that cannot be read falls back to the plain erase.
 */
export function noticeOutput(line: TerminalStatusLine, readFrame: () => Promise<{rows: readonly string[]} | null>,
  apply: (bytes: Uint8Array) => void): (bytes: Uint8Array) => void {
  let queue: Promise<void> | null = null;
  const pass = (bytes: Uint8Array) => {line.before(bytes); apply(bytes); line.after(bytes);};
  return bytes => {
    if (!queue && !line.needsLookBefore(bytes)) {pass(bytes); return;}
    const run = async () => {
      if (line.needsLookBefore(bytes)) {
        const frame = await readFrame().catch(() => null);
        // Checked again: a look while waiting may already have given the cells back or moved the notice.
        const drawn = line.drawn;
        if (frame && drawn && line.needsLookBefore(bytes)) {
          const taken = cellsFrom(frame.rows[drawn.row - 1] ?? '', drawn.col);
          if (taken.trim()) line.giveBack(taken);
        }
      }
      pass(bytes);
    };
    const next: Promise<void> = (queue ?? Promise.resolve()).then(run, run);
    queue = next;
    void next.finally(() => {if (queue === next) queue = null;}).catch(() => {});
  };
}

/**
 * Whether a chunk can move what is on the screen to other rows, or clear it: then the notice must be off when the chunk
 * is applied, or it would be carried into the CLI's rows. `state` is where the stream stood before the chunk.
 */
export function shiftsRows(bytes: Uint8Array, state = 0): boolean {
  let params = '';
  for (const byte of bytes) {
    if (state === 0) {
      if (byte === 0x0a || byte === 0x0b || byte === 0x0c) return true;
      if (byte === 0x1b) state = 1;
    } else if (state === 1) {
      // ESC D (index), E (next line), M (reverse index), c (reset).
      if (byte === 0x44 || byte === 0x45 || byte === 0x4d || byte === 0x63) return true;
      state = byte === 0x5b ? 2 : byte === 0x5d || byte === 0x50 || byte === 0x5e || byte === 0x5f || byte === 0x58 ? 3
        : byte >= 0x20 && byte <= 0x2f ? 1 : 0;
      params = '';
    } else if (state === 2) {
      if (byte >= 0x40 && byte <= 0x7e) {
        // CSI S/T scroll, L/M insert/delete lines, r scroll region, J erase in display, h/l of a screen switch.
        if ('STLMrJ'.includes(String.fromCharCode(byte))) return true;
        if ((byte === 0x68 || byte === 0x6c) && /^\?(?:.*;)?(?:47|1047|1049)(?:;|$)/.test(params)) return true;
        state = 0;
      } else params += String.fromCharCode(byte);
    } else if (state === 3) {
      if (byte === 0x07) state = 0; else if (byte === 0x1b) state = 4;
    } else {
      state = byte === 0x5c ? 0 : byte === 0x1b ? 4 : 3;
    }
  }
  return false;
}

/** The text of `row` from 1-based terminal column `col`, by cell width (a wide character cut in half becomes a space). */
export function cellsFrom(row: string, col: number): string {
  let width = 0, index = 0;
  for (const char of row) {
    if (width >= col - 1) break;
    width += stringWidth(char); index += char.length;
  }
  return width > col - 1 ? ' ' + row.slice(index) : row.slice(index);
}

/** A whole row is erased as before; a spot inside a row only to its end, so the CLI's text left of it stays. */
const erase = (spot: NoticeSpot) => spot.col === 1 ? '\x1b[2K' : '\x1b[K';

/**
 * Where a host notice goes, given the frame it would be drawn over (cliNoticeSpot decides the free cells):
 * - `line`: there is a free spot — the notice is drawn there (TerminalStatusLine);
 * - `cursor`: the old 「AgentsToZ: …」 line at the cursor;
 * - `later`: a change report on agy or classic Hermes while no spot is free. A line at the cursor there moves their own
 *   row count two rows off for the rest of the session (measured 2026-12-01), so the report is kept and drawn once a spot
 *   is free again — a level or model that really changed is never left unsaid;
 * - `none`: a status line that only had a free spot to offer.
 */
export function hostNoticeRoute(input: {
  agent: string;
  frame: {rows: readonly string[]; cursorRow: number; alternate?: boolean} | null;
  message: string;
  /** Whether the notice must reach the person even without a free spot. */
  fallback: boolean;
  cols?: number;
}): 'line' | 'cursor' | 'later' | 'none' {
  const {frame} = input;
  if (cliNoticeSpot(input.agent as AiTerminalAgent, frame && {...frame, alternate: !!frame.alternate}, input.cols ?? 100)) return 'line';
  if (!input.fallback) return 'none';
  if (frame && !frame.alternate && (input.agent === 'agy' || input.agent === 'hermes') && hostChangeReport(input.message)) return 'later';
  return 'cursor';
}

/** A report of what the host did to the session's level or model (not a warning, not the request's own words). */
export const hostChangeReport = (message: string) => /^(?:에포트 자동 조절|모델·에포트 자동 조절|권장 에포트)/.test(message);
