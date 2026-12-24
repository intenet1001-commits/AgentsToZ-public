import {stringWidth} from 'bun';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';
import {cliInfoFromScreen,codexStatusEffortFromScreen} from './workroomCliCommands';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {reserveAgySettings, type AgyEffortSettings} from './agyEffortSettings';
import {claudeComposerRule} from './claudeAgentView';
import {workroomTurnStillRunning} from './workroomEffortTurnEnd';
import {hermesClassicComposerOnCursor} from './hermesClassicScreen';

export interface EffortFrame {rows: string[]; cursorRow: number; cursorCol: number; alternate: boolean; dimmedCursorTail?:true; italicCursorTail?:true; grayHintTail?:true; cursorHidden?:true}
export interface EffortRuntimeControl {
  agent: AiTerminalAgent;
  level: WorkroomEffortLevel;
  current?: string;
  read(): Promise<EffortFrame | null>;
  write(data: string): void | Promise<void>;
  active(): boolean;
  idle(): boolean;
  /** Claude's session-only picker was added in 2.1.257. Never use the persistent argument form. */
  claudeSessionPicker: boolean;
  /**
   * Claude only. The caller put a draft into Claude's own stash (Ctrl+S) before this change; Claude gives it back by
   * itself when a slash command closes (measured 2.1.331: 「draft restored」 where the level mark was). Returns the rows
   * above the composer when exactly that draft is in it again, else null. Then the receipt is read from those rows only:
   * the level mark is not drawn over a draft, and the draft's own words are never a receipt.
   */
  claudeDraftBack?: (frame: EffortFrame) => string[] | null;
  codexDefaultKeys: boolean;
  /** This Hermes installation recognizes --reasoning in the same session-only model command. */
  hermesSessionModelEffort?: true;
  /**
   * Antigravity: where its `/effort` pick saves the person's default model, put back right after the pick
   * (src/agyEffortSettings.ts). Without it nothing is typed into agy.
   */
  agySettings?: AgyEffortSettings | null;
  /** Exact native composer snapshot; Codex shortcuts may preserve a draft without clearing it. */
  codexComposerStable?(frame: EffortFrame): boolean;
  /** Current terminal width. Claude's slider footer wraps on a narrow screen, so its clipping depends on width too. */
  cols?: number;
  /** Where the CLI already refused its native control. Nothing is typed there again. */
  refusal?: EffortRefusal;
  /**
   * Escape, only to back out of a picker this control opened. Unlike `write` it is not gated on 「에포트 자동」, the input
   * revision or the policy that allowed the change: turning auto off while the slider was open left it open (journey ⑥
   * review, 2026-12-07). The caller still checks that it is the same running session. Without it Esc goes through `write`.
   */
  escape?(): Promise<void>;
  /** The CLI refused its native control in a way that will repeat there. The level did not move. */
  refused?(refusal: EffortRefusal): void;
  /**
   * 「더 올리기」, Claude only (review 2026-12-12): levels to take instead, in this order, when the slider this change
   * opened does not list `level` — xhigh for max, then the request's tier. One picker, no second attempt. `chose` is
   * called with the level taken (also when it is the level the session already runs at: then the picker is cancelled
   * and the answer is `unchanged`). Without `fallback` a missing level cancels the picker as before.
   */
  fallback?: readonly WorkroomEffortLevel[];
  chose?(level: WorkroomEffortLevel): void;
  timeoutMs?: number;
  sleep?(ms: number): Promise<void>;
}
/**
 * How long a whole-request submission waits for the CLI to show an empty, idle composer before an automatic change.
 * It must end well inside every client's wait (browser 15 s, app proxy and MCP 20 s) and the 30 s submission lifetime:
 * a 60 s wait held every write past them, so the request was never typed and its receipt fenced the composer (2026-10-30).
 */
export const WORKROOM_EFFORT_READY_WAIT_MS = 4_000;
/**
 * The keys and their proof share one deadline after the ready wait, and a cancel gets a short one of its own: three
 * separate 80-read waits after a failed `s` reached about 13.6 s of sleep alone, close to the browser's 15 s (2026-10-31 review).
 */
export const WORKROOM_EFFORT_CHANGE_WAIT_MS = 6_000;
export const WORKROOM_EFFORT_CANCEL_WAIT_MS = 1_500;
/**
 * Backing out of a native picker after a failed step: at most three Esc, each after a fresh read, inside this budget. Ready
 * 4 s + change 6 s + this 3 s stays under the browser's 15 s (journey ⑥, 2026-12-06).
 */
export const WORKROOM_EFFORT_BACKOUT_WAIT_MS = 3_000;
const NATIVE_PICKER_MAX_ESCAPES = 3;
/** How long a back-out keeps looking for a picker it has not seen yet before an empty composer counts as clean. */
export const NATIVE_PICKER_LATE_OPEN_MS = 1_000;
/** Reads of an in-between frame after an Esc before the back-out gives up (also bounded by its deadline): 3 s at 40 ms. */
const NATIVE_PICKER_SETTLE_READS = 75;
/**
 * Claude's slider clipped at this size or smaller (a narrower screen wraps its footer onto more rows), or Codex's
 * shortcuts unavailable for this model. Another model or a larger screen tries again.
 *
 * `declined`: Claude 2.1.337 asked 「Change effort level?」 (its prompt cache would be re-read) and the change was declined,
 * on this model (`null`: none on screen), last proven or honoured at `at`. In a warm conversation it asks on every request,
 * so declining it again typed `/effort⏎`, the arrows, `s` and two Esc into the CLI each time for nothing (desk-fix review,
 * 2026-12-07). While the model on screen is the same and the conversation has not been quiet for
 * `CLAUDE_EFFORT_DECLINE_HOLD_MS`, nothing is typed for an automatic change; each request that goes meanwhile warms the cache
 * again and moves `at`. Once quiet that long the change is tried again — before, one decline held for the rest of the
 * session (desk-fix review 2). A person's own choice does not read it (`effortRefusalForChoice`). Kept beside a clipped
 * size: the two are independent.
 */
export interface EffortRefusal {rows?: number; cols?: number; model?: string; declined?: {model: string | null; at: number}}
/**
 * How long a declined 「Change effort level?」 holds after the last request that went without the change. 2.1.337 asks only
 * while `promptCacheMayBeWarm` (its last response within the cache's life: 5 min, or 1 h where that cache is on — read from
 * the binary, 2026-12-07); this is the shorter. Where the cache lives an hour, a quiet spell in between costs one more decline.
 */
export const CLAUDE_EFFORT_DECLINE_HOLD_MS = 5 * 60_000;
/** What a person's explicit choice honours: where the CLI cannot be driven, not an automatic decline of its question. */
export function effortRefusalForChoice(refusal: EffortRefusal | undefined): EffortRefusal | undefined {
  if (!refusal?.declined) return refusal;
  const {declined: _declined, ...rest} = refusal;
  return Object.keys(rest).length ? rest : undefined;
}
const sameClaudeModel = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
/** The composer was not proven empty and idle in time. Nothing was typed: the caller may go on without the change. */
export class WorkroomEffortNotReadyError extends Error {
  constructor() { super('현재 응답이 진행 중이거나 CLI 입력칸이 사용 중입니다. 입력 대기 상태에서 다시 보내세요. 작성한 요청은 유지했습니다.'); this.name = 'WorkroomEffortNotReadyError'; }
}
/** Three Esc did not close a picker this control opened. Nothing of the request was typed; the screen needs the person. */
export class WorkroomEffortPickerOpenError extends Error {
  constructor() { super('에포트 선택 화면을 닫지 못했습니다. 원본 워크룸에서 Esc로 닫고 입력칸이 빈 것을 확인한 뒤 다시 보내세요. 작성한 요청은 유지했습니다.'); this.name = 'WorkroomEffortPickerOpenError'; }
}
const LEVELS = ['low', 'medium', 'high'];
const CLAUDE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const levelWords = (row: string) => CLAUDE_LEVELS.filter(level => new RegExp('\\b'+level+'\\b','i').test(row));
/**
 * Claude 2.1.314 draws its slider where the composer was: a row that is only 「Effort」, 「Faster … Smarter」, the track
 * (「───▲───」) and right under it one row naming the model's levels (「low  medium  high  xhigh  max」); no composer row
 * below. A transcript row naming levels (`const LEVELS = ['low', 'medium', 'high'];`) or the 「◉ xhigh · /effort」 status
 * line is not the slider: matching either refused a valid change, or typed Escape into the composer when no slider
 * had opened (2026-10-31 review). The title and the track prove it is open; narrower than about 42 columns its rows are
 * cut at both sides (「aster … Smarte」, 「ow  medium  high  xhigh  ma」 at 40, measured 2026-10-31), so `levels` is null
 * unless the level row is whole enough to count arrows on. `top` is the title row; the footer is read from it down only.
 *
 * Claude 2.1.337 draws the same slider in a dialog on the normal buffer: a rule, the 「Effort」 title, a gap, then the body.
 * In a 79×10 Workroom that is taller than the screen, so the rule, the title and the gap went into scrollback while the
 * track, the levels and the session-only footer stayed (journey ⑥, 2026-12-06). Without its title the slider is the
 * bottom-most 「Faster … Smarter」 row with a track right under it (only 「─」 around one 「▲」, then 「Ultracode  off」
 * after a gap) and low, medium and high whole in the row under that; `top` is then that row.
 */
const COMPOSER_ROW = /^\s*[>›❯](?:\s|$)/;
const claudeTrack = (row: string) => /─▲|▲─/.test(row) && /^\s*[─▲]+(?:\s{2,}\S.*)?$/.test(row) && row.split('▲').length === 2;
function claudeSlider(f: EffortFrame): {top: number; levels: string[] | null} | null {
  const composerBelow = (index: number) => f.rows.slice(index + 1).some(row => COMPOSER_ROW.test(row));
  let top = -1;
  for (let i = f.rows.length - 1; i >= 0; i--) if (/^\s*Effort\s*$/.test(f.rows[i]!)) { top = i; break; }
  if (top >= 0 && !composerBelow(top)) {
    const track = f.rows.findIndex((row, i) => i > top && i <= top + 4 && /─▲|▲─/.test(row));
    if (track >= 0) {
      const words = levelWords(f.rows[track + 1] ?? '');
      return {top, levels: LEVELS.every(level => words.includes(level)) ? words : null};
    }
  }
  const faster = f.rows.findLastIndex(row => /\bFaster\b.*\bSmarter\b/.test(row));
  if (faster < 0 || composerBelow(faster) || !claudeTrack(f.rows[faster + 1] ?? '')) return null;
  const words = levelWords(f.rows[faster + 2] ?? '');
  return LEVELS.every(level => words.includes(level)) ? {top: faster, levels: words} : null;
}
/** A composer row (「❯ 」, 「› 」, 「> 」), not a dialog's highlighted option (「❯ 1. Yes, switch to medium」). */
const composerRow = (row: string) => COMPOSER_ROW.test(row) && !/^\s*[>›❯]\s*\d+\.\s/.test(row);
/**
 * Some row `marker` accepts with no composer row below it. A CLI draws its pickers and dialogs where its composer was, so
 * the same words above a composer are transcript (this repository's own fixtures quote the slider).
 */
export function markedWithoutComposerBelow(rows: readonly string[], marker: (row: string, index: number) => boolean): boolean {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (composerRow(rows[i]!)) return false;
    if (marker(rows[i]!, i)) return true;
  }
  return false;
}
/**
 * Whether a Claude effort picker is on screen at all, even one too clipped to drive — used only to decide whether to press
 * Esc and whether a fenced session may take a request again. Any of: the 「Effort」 title, 「Faster … Smarter」 (cut to
 * 「aster … Smarte」 on a narrow screen), the track, the footer with 「to adjust」 and 「Esc to cancel」 (wrapped over at most
 * three rows), or 2.1.337's 「Change effort level?」 dialog after `s` — its title, or its 「Yes, switch to <level>」 row when
 * the title is above a short screen. Each only with no composer below it. A cancelled one leaves its title in the
 * transcript above 「❯ /effort」 / 「⎿  Cancelled」; that is not open.
 */
export function claudeEffortPickerOpen(frame: EffortFrame | null): boolean {
  if (!frame) return false;
  const rows = frame.rows;
  return claudeSliderOverComposer(frame) || markedWithoutComposerBelow(rows, (row, index) => /^\s*Effort\s*$/.test(row)
    || /aster\s{2,}.*Smarte/.test(row)
    || /─▲|▲─/.test(row) && /^\s*[─▲]+(?:\s{2,}\S.*)?$/.test(row)
    || /\bto adjust\b/.test(row) && /\besc to cancel\b/i.test(rows.slice(index, index + 3).join(' '))
    || claudeEffortConfirmRow(row));
}
/**
 * Claude 2.1.353 with a turn still running (live on app 4820, 2026-12-20, Sonnet 5.5 during 「running Stop hooks… 7/8」):
 * `/effort⏎` opens the slider ABOVE the composer, which stays drawn under it — rule, 「Effort」, 「Faster … Smarter」, the
 * track, the level row, 「The default effort for this model」, the footer 「←/→ to adjust · s to use this session only ·
 * enter to save · esc to cancel」, a blank, then the composer's own rule and 「❯ 」. Idle, the same build draws it in place of
 * the composer (claudeSlider). Every reader above skipped anything with a composer below it, so this slider was never seen:
 * the change waited out and became OUTCOME_UNKNOWN, and the fence would have let the next request's letters into it.
 *
 * Only the whole block counts, right above the bottom composer's rule, and only while the screen says a turn still runs
 * (that is when Claude draws it this way; the stream then showed 「Cancelled」 in the footer and the plain composer — whether
 * the hooks' end or the team's close closed it is not proven). The same words quoted in a transcript above an idle composer
 * are not a slider.
 */
export function claudeSliderOverComposer(frame: EffortFrame | null): boolean {
  if (!frame || !workroomTurnStillRunning('claude', frame.rows)) return false;
  const rows = frame.rows;
  let composer = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (composerRow(rows[i]!)) { composer = i; break; }
  const rule = composer - 1;
  if (rule < 1 || !(/^\s*[─━]{5,}\s*$/.test(rows[rule]!) || claudeComposerRule(rows[rule]))) return false;
  let end = rule - 1;
  while (end >= 0 && !rows[end]!.trim()) end--;
  // The footer may wrap over up to three rows on a narrow screen.
  let start = -1;
  for (let i = end; i >= 0 && end - i < 3; i--) if (/\bto adjust\b/.test(rows[i]!)) { start = i; break; }
  if (start < 0 || !/\besc to cancel\b/i.test(rows.slice(start, end + 1).join(' '))) return false;
  let track = -1;
  for (let i = start - 1; i >= 0 && start - i <= 8; i--) if (claudeTrack(rows[i]!)) { track = i; break; }
  if (track < 1) return false;
  const words = levelWords(rows[track + 1] ?? '');
  if (!LEVELS.every(level => words.includes(level))) return false;
  return /\bFaster\b.*\bSmarter\b/.test(rows[track - 1]!)
    || rows.slice(Math.max(0, track - 4), track).some(row => /^\s*Effort\s*$/.test(row));
}
const claudeEffortConfirmRow = (row: string) => /^\s*Change effort level\?\s*$/.test(row)
  || /^\s*(?:[❯›>]\s*)?\d\.\s+Yes, switch to (?:low|medium|high|xhigh|max|auto)\s*$/.test(row);
/** 2.1.337's 「Change effort level?」 (binary: aPe kind "effort", 「Yes, switch to <level>」 / 「No, go back」) is on screen. */
const claudeEffortConfirmOpen = (frame: EffortFrame) => markedWithoutComposerBelow(frame.rows, claudeEffortConfirmRow);
/** The composer is empty and no effort picker of ours is open: what a fenced session needs before it takes a request again. */
export function claudePickerScreenClean(frame: EffortFrame | null): boolean {
  return !!frame && effortComposerEmpty(frame, 'claude') && !claudeEffortPickerOpen(frame);
}
/**
 * Backing out of a native picker this app opened after one of its steps failed (journey ⑥, 2026-12-06: the slider was left
 * open because only a recognised one was closed, and pressing Enter there would have saved the person's default). Up to
 * three Esc, each after a fresh read, never Enter or any other key:
 * - every read first asks `proven` (a cancel or a change the screen proves), then whether the composer is `back` with
 *   nothing open — `clean`, no key;
 * - Esc while a picker marker is visible (`open`), and on the first look also when the composer is not proven back —
 *   but never on a question screen that is not ours (a permission prompt's Esc denies it);
 * - a second or third Esc only on a positively open picker: a double Esc on Claude's empty composer opens its rewind list.
 * While the picker is `unseen` an empty composer is not yet `clean`: Claude empties it on `/effort⏎` and draws the slider
 * a moment later. Read in that gap, the screen looked clean, no Esc went out and the slider opened under the next request
 * (desk-fix review, 2026-12-07). Until `NATIVE_PICKER_LATE_OPEN_MS` has passed it keeps reading and closes one that appears.
 * After an Esc, a frame that is neither open nor back is a redraw in progress: it is read again, with no key, until the
 * deadline. `open`: still open after three. `unknown`: neither open nor back (after an Esc, still so at the deadline).
 */
export type NativePickerBackOut = 'unchanged' | 'applied' | 'clean' | 'open' | 'unknown';
export async function backOutNativePicker(o: {
  read(): Promise<EffortFrame | null>;
  escape(): Promise<void>;
  open(frame: EffortFrame): boolean;
  back(frame: EffortFrame): boolean;
  proven?(frame: EffortFrame): 'unchanged' | 'applied' | null;
  /** The picker this back-out closes has not been seen open yet (it may still be drawing). */
  unseen?(): boolean;
  sleep(ms: number): Promise<void>;
  deadline?: number;
}): Promise<NativePickerBackOut> {
  const started = Date.now();
  const deadline = o.deadline ?? started + WORKROOM_EFFORT_BACKOUT_WAIT_MS;
  const lateUntil = Math.min(deadline, started + NATIVE_PICKER_LATE_OPEN_MS);
  const look = async () => { try { return await o.read(); } catch { return null; } };
  const key = (f: EffortFrame) => `${f.rows.join('\n')}\n${f.cursorRow},${f.cursorCol}`;
  let escapes = 0, between = 0;
  for (;;) {
    const frame = await look();
    const proven = frame && o.proven?.(frame);
    if (proven) return proven;
    const open = !!frame && o.open(frame);
    if (frame && !open && o.back(frame)) {
      if (!escapes && o.unseen?.() && Date.now() < lateUntil) { await o.sleep(40); continue; }
      return 'clean';
    }
    if (!open && escapes) {
      // After an Esc, a frame that is neither the picker nor the composer is the CLI still redrawing (Ink can erase the
      // dialog and draw the composer over more than one write). It is waited out with no key until the deadline; giving
      // up on the first such frame refused requests whose cancel finished a moment later (desk-fix review, 2026-12-07).
      if (Date.now() < deadline && ++between < NATIVE_PICKER_SETTLE_READS) { await o.sleep(40); continue; }
      return 'unknown';
    }
    // Before any Esc (the first look, or a look while waiting for an unseen picker) also when the composer is not back.
    if (!open && !(frame && !workroomScreenAwaitsAnswer(frame.rows))) return 'unknown';
    if (escapes >= NATIVE_PICKER_MAX_ESCAPES) return 'open';
    try { await o.escape(); } catch { return open ? 'open' : 'unknown'; }
    escapes++; between = 0;
    // Let the CLI redraw before the next look, so a second Esc never lands on a picker that was already closing.
    const shown = key(frame!), until = Math.min(deadline, Date.now() + 1_000);
    for (let attempt = 0; attempt < 25; attempt++) {
      await o.sleep(40);
      const next = await look();
      if (next && key(next) !== shown || Date.now() >= until) break;
    }
  }
}
/**
 * Its footer 「←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel」 is the only proof that `s`
 * keeps the level for this session. It wraps on a narrow screen (60 columns: 「…s for this session」/「only…」) and is
 * cut off on a short one (12 rows or fewer, measured 2026-10-31 in a 105×11 Workroom), so rows are joined first.
 * 2.1.330 rewords it 「←/→ to adjust · s to use this session only · Enter to save · Esc to cancel」 (live, 2026-11-23): with
 * only the old wording every Claude change stopped at the slider and was cancelled, in Workrooms and terminals alike.
 */
export const claudeSessionOnlyHint = (rows: string[]) => /(?:^|[\s·])s\s+(?:for\s+|to\s+(?:use|save)\s+)?(?:(?:this|current)\s+)?session\s+only\b/i
  .test(rows.join(' ').replace(/\s+/g, ' '));
/**
 * Claude 2.1.346 with the slider already at max (real run 2026-12-13): 「←/→ to adjust · enter to use this session only ·
 * esc to cancel」 — no `s`, because max is never saved as a default. It proves the slider is open and drivable; `s` is typed
 * only once the footer of the level moved to says `s` again (a level below max draws 「s to use this session only · enter to
 * save」). Before this every lowering from an automatic max was cancelled and the request went on at max.
 */
export const claudeEnterSessionOnlyHint = (rows: string[]) => /\benter\s+to\s+use\s+(?:this\s+)?session\s+only\b/i
  .test(rows.join(' ').replace(/\s+/g, ' '));
/**
 * Codex 0.166 answers a reasoning shortcut it will not take with this info row and leaves the level as it was. Only a
 * row that is the whole sentence counts: streamed output quoting it (this repository's code and docs do) is not one.
 */
const CODEX_SHORTCUT_REFUSAL = /^\s*(?:[•·■▪◦-]\s*)?Reasoning shortcuts are (?:unavailable for ([\w.:/-]*\w)|disabled until startup completes)\.?\s*$/i;
const codexRefusals = (f: EffortFrame | null) => f?.rows.filter(row => CODEX_SHORTCUT_REFUSAL.test(row)) ?? [];
const CODEX_LEVELS = ['none','minimal','low','medium','high','xhigh','max','ultra'];
/**
 * The level Codex shows: its status line first. A frame drawn while the status line is redrawn has none, and then a
 * 「• Model changed to gpt-6.2-astra high」 receipt above would read as the level (real run 2026-12-13): no level then.
 */
const codexLevel = (rows: readonly string[]) => codexStatusEffortFromScreen(rows)
  ?? (rows.some(row => /Model changed to /.test(row)) ? undefined : cliInfoFromScreen('codex', rows).effort);
const AGY_LEVELS = ['minimal','low','medium','high','xhigh','max'];
/**
 * agy's `/effort` picker (1.5.15, 2026-11-23): a 「Set Effort」 row, a gauge 「◂  ●━━━●━━━◉───○  ▸」 whose ◉ is the level
 * picked so far (● before it, ○ after), the levels under it 「low  medium  high  xhigh」 (Argon and Flash end at high), and
 * 「Keyboard: ←/→ Effort  enter Select  esc Go Back」. Null unless all of it is whole, so arrows can be counted on it.
 */
function agyPicker(f: EffortFrame): {levels: string[]; selected: number} | null {
  let title = -1;
  for (let i = f.rows.length - 1; i >= 0; i--) if (/^\s*Set Effort\s*$/.test(f.rows[i]!)) { title = i; break; }
  if (title < 0) return null;
  const gauge = f.rows.findIndex((row, i) => i > title && i <= title + 3 && row.includes('◉') && /^[\s◂▸●◉○━─]+$/.test(row));
  if (gauge < 0) return null;
  const levels = (f.rows[gauge + 1] ?? '').trim().split(/\s+/);
  if (!levels.length || levels.some(word => !AGY_LEVELS.includes(word))) return null;
  const markers = [...f.rows[gauge]!].filter(ch => ch === '●' || ch === '◉' || ch === '○');
  if (markers.length !== levels.length || markers.filter(ch => ch === '◉').length !== 1) return null;
  if (!f.rows.slice(gauge).some(row => /←\/→\s*Effort/.test(row))) return null;
  return {levels, selected: markers.indexOf('◉')};
}
/**
 * Whether agy's 「Set Effort」 picker is on screen at all, even with its title above a short screen: the title, the gauge
 * (only ◂ ▸ ● ◉ ○ ━ ─, one ◉) or the 「Keyboard: ←/→ Effort … esc Go Back」 footer, with no composer below it. Only for backing out.
 */
export function agyPickerOpen(frame: EffortFrame): boolean {
  return markedWithoutComposerBelow(frame.rows, row => /^\s*Set Effort\s*$/.test(row)
    || row.split('◉').length === 2 && /^[\s◂▸●◉○━─]+$/.test(row)
    || /←\/→\s*Effort\b.*\besc Go Back\b/i.test(row));
}
const HERMES_HINTS = new Set([
  'Try "explain this codebase"', 'Try "write a test for…"', 'Try "refactor the auth module"',
  'Try "/help" for commands', 'Try "fix the lint errors"', 'Try "how does the config loader work?"',
]);
/** The TUI hides its hardware cursor while drawing a placeholder. Require its ready/composer geometry. */
function hermesComposerRow(frame: EffortFrame): number | null {
  if (!frame.alternate) return null;
  let row = -1;
  for (let i = frame.rows.length - 1; i >= 0; i--) if (/^\s*❯(?:\s|$)/.test(frame.rows[i]!)) { row = i; break; }
  if (row < 2 || !/^\s*[─━]{5,}\s*$/.test(frame.rows[row - 1] ?? '')
      || !/^\s*[─━]\s+\S.*[│|]/.test(frame.rows[row - 2] ?? '')
      || !/^\s*[─━]{5,}\s*$/.test(frame.rows[row + 1] ?? '')) return null;
  return row;
}
/**
 * Hermes's classic REPL redraws its status bar by cell difference and leaves a few of that bar's cells — the last letter
 * of 「voice off」, of the folder name — on the composer row two rows below, far right of the text (Hermes with OMH 2.0.4,
 * measured in a PTY and in tmux, 2026-11-23). Where one falls depends on the bar's width at that moment — right after a
 * thirty-column draft too. The composer text is therefore what lies between the prompt and the cursor, when after the
 * cursor there are only blanks and such single stray cells, each standing alone at least eight columns from the next.
 * Null when the cursor is not at the end of one composer line (a draft it cannot read whole goes on unchanged). A word
 * after the cursor is never a stray; a lone letter left right of a cursor moved back is the one case read as one.
 */
export function hermesDraftAtCursor(frame: EffortFrame | null): string | null {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return null;
  const row = hermesComposerRow(frame);
  if (row === null || frame.cursorRow !== row) return null;
  const line = frame.rows[row]!.replace(/[│┃]\s*$/, '');
  const prefix = /^\s*❯ /.exec(line)?.[0];
  if (!prefix) return null;
  let width = 0, index = 0;
  for (const ch of line) { if (width >= frame.cursorCol) break; width += stringWidth(ch); index += ch.length; }
  if (width !== frame.cursorCol || index < prefix.length) return null;
  if (!hermesStraysOnly(line.slice(index))) return null;
  return line.slice(prefix.length, index);
}
/** Blanks, or blanks with single stray cells (no word), each at least eight columns from the next. */
function hermesStraysOnly(rest: string): boolean {
  return /^(?:\s+\S(?=\s|$))?(?:\s{8,}\S(?=\s|$))*\s*$/.test(rest);
}
/** An empty Hermes composer: a blank row or one of its hints, either followed only by such stray cells. */
function hermesComposerBlank(frame: EffortFrame, row: number): boolean {
  if (frame.cursorRow === row) return hermesDraftAtCursor(frame) === '';
  const content = frame.rows[row]!.replace(/[│┃]\s*$/, '').replace(/^\s*❯/, '');
  if (hermesStraysOnly(content)) return true;
  const trimmed = content.trimStart();
  const hint = [...HERMES_HINTS].find(text => trimmed.startsWith(text));
  if (hint && hermesStraysOnly(trimmed.slice(hint.length))) return true;
  // Its hints rotate (「Turn these notes into a to-do list」 is on no list — a Workroom's request then waited out its four
  // seconds and went on unchanged, live 2026-11-23). What tells a hint from a draft is the cursor: Hermes hides it and parks
  // it below while it draws a hint, and shows it on the composer row after a draft (tmux cursor_flag 0 vs 1, same day).
  if (!frame.cursorHidden) return false;
  const phrase = /^\S+(?: \S+)*/.exec(trimmed)?.[0] ?? '';
  return phrase.length <= 120 && hermesStraysOnly(trimmed.slice(phrase.length));
}
function hermesReady(frame: EffortFrame): boolean {
  const row = hermesComposerRow(frame);
  return row !== null && /^\s*[─━]\s+ready\s*[│|]/i.test(frame.rows[row - 2] ?? '');
}
export function workroomSettingsIdle(c: EffortRuntimeControl, frame: EffortFrame): boolean {
  if (c.agent === 'hermes' && hermesComposerRow(frame) !== null) return hermesReady(frame);
  // Hermes 1.0's classic layout says idle on its own screen (src/hermesClassicScreen.ts): a running turn shows `☤ ❯ ` and its
  // status on the top rule, a command or question a glyph before `❯`. Raw PTY quiet is late there: ~2 s after a turn ends it
  // repaints its hint as a suggested next prompt (「❯ Give a short code example …  Tab」, real PTY 2026-12-21), so the
  // tracker's quiet came 5–6 s after the turn — past a person's ready wait, and 「에포트 자동」 never changed the level after
  // a turn. 0.20.5 drew `❯ ` while busy too, so it keeps the tracker. A draft (our own command) may stand in the composer.
  if (c.agent === 'hermes' && !frame.alternate && hermesClassicComposerOnCursor(frame)?.layout === 'status-below')
    return hermesClassicComposerVisible(frame);
  // The tracker is not enough for Claude: its transcript ends the turn while the turn's Stop hooks still run, over an
  // empty composer (live 2.1.353, 2026-12-20: a team phase boundary 70 ms after the member's report typed `/effort⏎` there,
  // the slider opened above the composer and the receipt was OUTCOME_UNKNOWN). Its own screen must say the turn ended.
  return c.idle() && !(c.agent === 'claude' && workroomTurnStillRunning('claude', frame.rows));
}
/**
 * Hermes takes typed input (K-1: its first request is typed, never `chat -q`, which is one-shot). Measured on the
 * installed 0.20.5, 2026-11-04: the TUI draws its composer while it is still 「forging session…」, so only its 「ready」
 * status counts; the classic CLI (`--cli`, normal screen) draws `❯ ` between two rules under its ⚕ status bar only once
 * its input loop runs, with the cursor right after the marker while the composer is empty. Hermes 1.0.x (installed 1.0.7,
 * real PTY 2026-12-21) draws that bar BELOW the composer instead — rule, `❯ <hint>`, rule, ` ☤ <model> · ctx … · …` — and
 * splits its fields with 「·」; it too appears only with the composer, once input is taken (~3 s after spawn on that Mac).
 * Reading only the 0.20.5 layout made every `--cli` Workroom start wait out its 12 s and drop its first request.
 */
export function hermesFirstRequestReady(frame: EffortFrame | null): boolean {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return false;
  if (frame.alternate) return hermesReady(frame);
  return frame.cursorCol === 2 && hermesClassicIdleComposer(frame)
    && !frame.rows.slice(frame.cursorRow + 1).some(row => /^❯(?:\s|$)/.test(row));
}

/**
 * The cursor stands in Hermes's classic composer (src/hermesClassicScreen.ts, either layout) and Hermes is idle there: its
 * prompt is a bare `❯ ` and its top rule carries no running turn. A modal prompt (`⚠ ❯ `, `? ❯ `, `🔐 ❯ ` …) or `☤ ❯ ` is not.
 */
function hermesClassicIdleComposer(frame: EffortFrame): boolean {
  const found = hermesClassicComposerOnCursor(frame);
  return !!found && found.prompt === 'idle' && found.top !== 'busy';
}
/**
 * Hermes's classic composer, empty with parked drafts: 「❯ Ctrl+S to restore: <preview>」 (one parked — Ctrl+S gives it
 * back) or 「❯ Ctrl+S to browse 2 stashed drafts」 (several — Ctrl+S opens a list). Hermes draws this hint only when no
 * turn and no command runs (its busy text comes first, hermes_cli/cli_tui_mixin.py), so it also says Hermes is idle.
 * Under Hermes 1.0's footer the screen counts the footer's 「📌」 as one cell where Hermes counts two (Unicode 6 widths):
 * right after Ctrl+S the cursor stands at column 1 and the next redraw may eat the blank after `❯` (real PTY 2026-12-21).
 */
export function hermesClassicStash(frame: EffortFrame | null): 'one' | 'many' | null {
  if (!frame || frame.alternate || workroomScreenAwaitsAnswer(frame.rows)) return null;
  const found = hermesClassicComposerOnCursor(frame);
  if (!found || found.prompt !== 'idle' || found.top === 'busy') return null;
  const line = frame.rows[frame.cursorRow] ?? '';
  const below = found.layout === 'status-below';
  if (frame.cursorCol !== 2 && !(below && frame.cursorCol === 1)) return null;
  const gap = below ? ' ?' : ' ';
  return new RegExp(`^❯${gap}Ctrl\\+S to restore: \\S`).test(line) ? 'one'
    : new RegExp(`^❯${gap}Ctrl\\+S to browse \\d+ stashed drafts\\s*$`).test(line) ? 'many' : null;
}

/**
 * Hermes's classic composer, empty while a turn runs. 0.20.5: `❯ ` and its busy placeholder 「msg=interrupt · /queue · /bg ·
 * /steer · Ctrl+C cancel」 (hermes_cli/cli_tui_mixin.py `_tui_placeholder_text`, `cli.tui.placeholder_busy`; every locale
 * keeps the three commands). 1.0.x: the prompt `☤ ❯ ` and, in its default layout, 「type to redirect this turn · Tab queues it
 * for after」 (`cli.modern.placeholder_busy_*`, localized, drawn as a placeholder in italics; real PTY 2026-12-21). Only these,
 * never an empty row: during an approval Hermes leaves the composer blank.
 */
export function hermesClassicBusy(frame: EffortFrame | null): boolean {
  if (!frame || frame.alternate || workroomScreenAwaitsAnswer(frame.rows)) return false;
  const found = hermesClassicComposerOnCursor(frame);
  if (!found || found.prompt === 'modal' || frame.cursorCol !== found.promptWidth) return false;
  const line = frame.rows[frame.cursorRow] ?? '';
  const tail = line.slice(found.promptWidth).trim();
  const commands = /^\S+ · \/queue · \/bg · \/steer(?: · |$)/.test(tail);
  if (found.prompt === 'idle') return found.layout === 'status-above' && commands;
  return !!tail && (commands || !!frame.italicCursorTail || !!frame.dimmedCursorTail);
}

/** Hermes's idle classic composer is on screen with the cursor in it (either layout; a draft may be in it). */
export function hermesClassicComposerVisible(frame:EffortFrame):boolean {
  return !workroomScreenAwaitsAnswer(frame.rows) && hermesClassicIdleComposer(frame);
}

/** Codex 0.166 marks its composer 「»」 at `ultra` and 「›」 at every other level (measured 2026-10-31, same binary). */
function composerText(line: string): string {
  return line.replace(/[│┃]\s*$/, '').replace(/^\s*[>›»❯]\s*/, '').trimEnd();
}
export function effortComposerEmpty(frame: EffortFrame | null, agent?: AiTerminalAgent): boolean {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return false;
  if (agent === 'hermes') {
    const row = hermesComposerRow(frame);
    if (row !== null) return hermesComposerBlank(frame, row);
  }
  // Classic Hermes with a parked draft: its hint stands in the empty composer.
  if (agent === 'hermes' && hermesClassicStash(frame)) return true;
  const line = frame.rows[frame.cursorRow] ?? '';
  // Classic Hermes is empty only at its bare idle prompt: never at `☤ ❯ ` (a turn runs) or a modal prompt — `⚠ ❯ ` blanks the
  // composer for an approval, and a blank composer would read as empty below.
  if (agent === 'hermes' && !frame.alternate) {
    const classic = hermesClassicComposerOnCursor(frame);
    if (classic ? classic.prompt !== 'idle' || classic.top === 'busy' : /^\S{1,2} ❯(?:\s|$)/.test(line)) return false;
  }
  const marker = /[>›»❯]/.exec(line);
  if (!marker || frame.cursorCol < marker.index + 1 || frame.cursorCol > marker.index + 3) return false;
  const tail=line.slice(marker.index+1).trim();
  // Hermes classic styles empty rotating hints in italics. Its edited input is never italic.
  // Either layout (src/hermesClassicScreen.ts): 0.20.5's bar above the composer, or Hermes 1.0's footer below it.
  if(agent==='hermes'&&!frame.alternate&&frame.italicCursorTail&&hermesFirstRequestReady(frame)&&tail.length<=150
    &&(tail==='Type / to browse commands, or Ctrl+P for the palette'
      ||!/interrupt|ctrl\+|transcrib|recording|password|secret|press enter|to submit|processing|stash/i.test(tail)))return true;
  // A native placeholder is drawn dimmed with the cursor right after 「❯ 」/「› 」; a draft, even the same words, is not dim
  // or has the cursor after it. Claude: its 「Try "…"」 hint and, since 2.1.314, the next-prompt suggestion it shows after
  // every turn — one row between the composer rules. Codex 0.166: 「Ask a follow-up question」 after the first turn.
  const placeholder=!!frame.dimmedCursorTail&&frame.cursorCol===marker.index+2&&line[marker.index+1]!==undefined&&!line[marker.index+1]!.trim();
  // A session opened from Agent View (2.1.346) names itself on the upper rule (claudeComposerRule).
  const claudeTryHint=frame.grayHintTail&&line.startsWith('❯\u00a0')&&frame.cursorCol===2
    &&!frame.cursorHidden&&/^Try "[^"\r\n]{1,190}"$/.test(tail);
  if(agent==='claude'&&(placeholder||claudeTryHint)&&tail.length<=200
      &&(/^\s*[─━]{5,}\s*$/.test(frame.rows[frame.cursorRow-1]??'')||claudeComposerRule(frame.rows[frame.cursorRow-1]))
      &&/^\s*[─━]{5,}\s*$/.test(frame.rows[frame.cursorRow+1]??''))return true;
  if(agent==='codex'&&placeholder&&/^ask a follow-up question$/i.test(tail))return true;
  // agy 1.5.15 shows its mode's hint in an empty composer, cursor right after 「> 」: 「Auto mode: edits & safe commands
  // auto-approved (shift+tab to cycle)」, 「Plan mode: research & plan only (…)」, 「Accept-edits mode: file edits
  // auto-approved (…)」. It is drawn in a colour (SGR 38;5;109), not dimmed — measured in tmux 2026-11-23. Read as a
  // draft, a Workroom's first request after start waited out its 4 seconds and went on at the launch level. Its default
  // mode shows a bare 「>」. A person's own text has the cursor after it.
  if(agent==='agy'&&tail.length<=200&&frame.cursorCol===marker.index+2&&line[marker.index+1]===' '
      &&(placeholder||/^[A-Z][a-z]+(?:-[a-z]+)? mode: [^()]{1,120} \(shift\+tab to cycle\)$/.test(tail)))return true;
  return !tail || /^(?:ask codex to do anything|type your message|send a message|implement \{feature\}|find and fix a bug in @filename|improve documentation in @filename|explain this codebase|write tests for @filename)[.…]*$/i.test(tail);
}
/**
 * `unchanged`: keys reached the CLI but it cancelled or refused the change, and the screen proves the level is still the
 * one it had and the composer is empty again. The request may go on at that level.
 */
export async function changeWorkroomEffort(c: EffortRuntimeControl): Promise<'applied' | 'unsupported' | 'unchanged'> {
  if (!['codex', 'claude', 'hermes', 'agy'].includes(c.agent)) return 'unsupported';
  if (c.agent === 'agy' && !c.agySettings) return 'unsupported';
  if (c.agent === 'claude' && !c.claudeSessionPicker || c.agent === 'codex' && !c.codexDefaultKeys) return 'unsupported';
  if (c.agent === 'hermes') {
    const initial = await c.read();
    // A noninteractive wrapper has no native composer. Never hold its request waiting for a TUI it does not have.
    if (!initial || !effortComposerEmpty(initial, c.agent) && hermesComposerRow(initial) === null && !hermesClassicComposerOnCursor(initial)
        && !/Hermes Agent|Reasoning effort/i.test(initial.rows.join('\n'))) return 'unsupported';
  }
  const sleep = c.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const check = () => { if (!c.active()) throw Error('워크룸 입력·에포트 설정이 변경되었습니다. 작성한 요청은 유지했습니다.'); };
  const idle = (f: EffortFrame) => c.agent === 'codex' || workroomSettingsIdle(c, f);
  const composerReady = (f: EffortFrame | null) => !!f && (c.agent === 'codex' && c.codexComposerStable
    ? !workroomScreenAwaitsAnswer(f.rows) && c.codexComposerStable(f) : effortComposerEmpty(f, c.agent));
  let frame: EffortFrame | null = null;
  const deadline = Date.now() + (c.timeoutMs ?? 60000);
  // Codex's native shortcut can configure the next turn while the current turn is running.
  // Claude/Hermes slash commands wait for the current response without interrupting it.
  do {
    check(); frame = await c.read();
    // Hermes TUI repaints its idle clock: raw PTY quiet may never arrive. Its native ready
    // status plus bounded composer geometry is a stronger idle proof than that heuristic.
    if (composerReady(frame) && idle(frame!)) break;
    if (frame && workroomScreenAwaitsAnswer(frame.rows)) throw Error('CLI의 승인·선택 화면에서는 에포트를 자동 변경하지 않습니다. 원본 워크룸을 확인하세요. 작성한 요청은 유지했습니다.');
    // An effort the CLI does not show can never be changed below, so waiting for its composer only delays the request
    // (the caller still proves the composer empty before the request is typed).
    if (c.agent !== 'hermes' && frame && !(cliInfoFromScreen(c.agent, frame.rows).effort ?? c.current)) return 'unsupported';
    if (Date.now() >= deadline) throw new WorkroomEffortNotReadyError();
    await sleep(100);
  } while (true);
  const before = (c.agent === 'codex' ? codexLevel(frame!.rows) : cliInfoFromScreen(c.agent, frame!.rows).effort) ?? c.current;
  if (before === c.level) return 'applied';
  const r = c.refusal;
  // The conversation is still warm on the model whose question was declined: nothing is typed, and the request that goes now
  // keeps it warm, so the hold starts again from here.
  const now = Date.now();
  if (c.agent === 'claude' && r?.declined && now - r.declined.at < CLAUDE_EFFORT_DECLINE_HOLD_MS
      && sameClaudeModel(r.declined.model, cliInfoFromScreen('claude', frame!.rows).model)) {
    c.refused?.({...r, declined: {model: r.declined.model, at: now}});
    return 'unsupported';
  }
  if (r && (c.agent === 'claude' && (r.rows !== undefined || r.cols !== undefined)
        && (r.rows === undefined || frame!.rows.length <= r.rows) && (r.cols === undefined || c.cols !== undefined && c.cols <= r.cols)
      // The footer reads 「GPT-6.1-Sol high」 where the refusal says 「gpt-6.1-sol」 (live 0.166, 2026-10-31).
      || c.agent === 'codex' && r.model !== undefined && cliInfoFromScreen('codex', frame!.rows).model?.toLowerCase() === r.model.toLowerCase())) return 'unsupported';
  if (c.agent !== 'hermes' && (!before || !(c.agent === 'codex' ? CODEX_LEVELS : c.agent === 'agy' ? AGY_LEVELS : CLAUDE_LEVELS).includes(before))) return 'unsupported';
  // An Orchestrator's level is its planner's, set in /model, not /effort.
  if (c.agent === 'agy' && /^Orchestrator\b/i.test(cliInfoFromScreen('agy', frame!.rows).model ?? '')) return 'unsupported';
  const changeDeadline = Date.now() + WORKROOM_EFFORT_CHANGE_WAIT_MS;
  const wait = async (predicate: (f: EffortFrame) => boolean, until = changeDeadline): Promise<EffortFrame> => {
    for (let attempt = 0; attempt < 80 && (attempt === 0 || Date.now() < until); attempt++) {
      check(); const next = await c.read();
      if (c.agent === 'codex' && c.codexComposerStable && !composerReady(next)) throw Error('Codex 입력이 변경되어 자동 조절을 멈췄습니다. 요청은 전송하지 않았습니다.');
      if (next && predicate(next)) return next;
      await sleep(40);
    }
    throw Error('에포트 자동 변경 결과를 확인하지 못했습니다. 원본 워크룸을 확인하세요. 작성한 요청은 유지했습니다.');
  };
  const write = async (data: string) => {
    check();
    if (c.agent === 'codex' && c.codexComposerStable && !composerReady(await c.read())) throw Error('Codex 입력이 변경되어 자동 조절을 멈췄습니다. 요청은 전송하지 않았습니다.');
    check(); await c.write(data); check();
  };
  const escape = async () => { if (c.escape) await c.escape(); else await c.write('\x1b'); };
  /**
   * A picker left open after a failed step fenced the Workroom: the request stayed unsent and the person met the slider
   * (2026-10-31, v1594; again 2026-12-06, journey ⑥, with its title above a short screen). Every failure after the
   * app's own `/effort⏎` backs out (`backOutNativePicker`): Esc cancels without saving anything (「⎿  Cancelled」, measured
   * in Claude 2.1.314 and 2.1.337). Only a cancel the screen proves — no picker, the composer empty, and 「⎿  Cancelled」
   * right under the newest 「❯ /effort」 or the level back at `before` — lets the request go on unchanged. 2.1.333 and later
   * draw no level row after a cancel, so that receipt is the proof there. A cancel counts only after this picker was seen
   * open: a CLI that never answered `/effort⏎` shows the same empty composer and level, and its slider could still open
   * under the request's own keys — so the back-out keeps looking for it a moment (`unseen`) and closes one that appears.
   * Anything else keeps the original refusal.
   */
  const claudeDraftAbove = (f: EffortFrame) => claudeEffortPickerOpen(f) ? null : c.claudeDraftBack?.(f) ?? null;
  const claudeSettled = (f: EffortFrame, level: string | undefined) => {
    if (effortComposerEmpty(f, 'claude')) return cliInfoFromScreen('claude', f.rows).effort === level;
    const above = claudeDraftAbove(f);
    return !!above && cliInfoFromScreen('claude', above).effort === level;
  };
  const claudeCancelProven = (f: EffortFrame) => {
    if (claudeEffortPickerOpen(f)) return false;
    const rows = effortComposerEmpty(f, 'claude') ? f.rows : claudeDraftAbove(f);
    if (!rows) return false;
    const echo = rows.findLastIndex(row => /^\s*❯\s*\/effort\s*$/.test(row));
    if (echo >= 0 && /^\s*⎿\s+Cancelled\s*$/.test(rows[echo + 1] ?? '') && !rows.slice(echo + 1).some(row => /Set effort (?:level )?to\b/.test(row))) return true;
    return cliInfoFromScreen('claude', rows).effort === before;
  };
  // The level Claude's slider is driven to: `c.level`, or the `fallback` level it lists when it does not list that one.
  let claudeLevel: WorkroomEffortLevel = c.level;
  const backOutClaude = async (error: unknown, step: {sPressed: boolean; pickerSeen: boolean; overTurn?: boolean}): Promise<'unchanged' | 'applied'> => {
    let escaped = false;
    const outcome = await backOutNativePicker({read: () => c.read(), escape: async () => { await escape(); escaped = true; }, sleep,
      open: f => { const open = claudeEffortPickerOpen(f); if (open) step.pickerSeen = true; return open; },
      unseen: () => !step.pickerSeen,
      back: f => effortComposerEmpty(f, 'claude') || !!claudeDraftAbove(f),
      proven: f => step.sPressed && !claudeEffortPickerOpen(f) && claudeSettled(f, claudeLevel) ? 'applied'
        : step.pickerSeen && claudeCancelProven(f) ? 'unchanged'
        // The slider over a running turn (claudeSliderOverComposer) was never driven: no arrow, `s` or Enter reached it, so
        // once our Esc closed it and the composer is empty again nothing changed — its footer shows no level to compare.
        : step.overTurn && escaped && !step.sPressed && !claudeEffortPickerOpen(f) && effortComposerEmpty(f, 'claude') ? 'unchanged' : null});
    if (outcome === 'open') throw new WorkroomEffortPickerOpenError();
    if (outcome !== 'unchanged' && outcome !== 'applied') throw error;
    return outcome;
  };
  if (c.agent === 'codex') {
    // Native non-persistent shortcuts, proven in codex-cli 0.163.0 reasoning_shortcuts.rs.
    let current = before!;
    for (let step = 0; step < CODEX_LEVELS.length && current !== c.level; step++) {
      const direction = CODEX_LEVELS.indexOf(c.level) > CODEX_LEVELS.indexOf(current) ? 1 : -1;
      const refusals = codexRefusals(await c.read()).length;
      await write(direction > 0 ? '\x1b.' : '\x1b,');
      const next = await wait(f => { const level = codexLevel(f.rows); return !!level && level !== current || codexRefusals(f).length > refusals; });
      const refusal = codexRefusals(next);
      if (refusal.length > refusals) {
        // 「Reasoning shortcuts are unavailable for gpt-6.1-sol」 (2026-10-31): nothing moved. Only a first refusal with the
        // level still `before` and the composer as it was lets the request go on; a later one leaves a partial change.
        // A shortcut that did apply repaints the footer a moment later, so the level is read once more after a pause.
        const bad = (f: EffortFrame | null) => !f || codexLevel(f.rows) !== before || !composerReady(f);
        if (step > 0 || bad(next)) throw Error('Codex 에포트 변경이 예상과 다릅니다. 작성한 요청은 유지했습니다.');
        await sleep(200); check();
        if (bad(await c.read())) throw Error('Codex 에포트 변경이 예상과 다릅니다. 작성한 요청은 유지했습니다.');
        const model = CODEX_SHORTCUT_REFUSAL.exec(refusal.at(-1)!)![1];
        if (model) c.refused?.({model});
        check(); return 'unchanged';
      }
      const observed = codexLevel(next.rows) ?? '';
      const rank=CODEX_LEVELS.indexOf(observed), previous=CODEX_LEVELS.indexOf(current), target=CODEX_LEVELS.indexOf(c.level);
      if (rank < 0 || (rank-previous)*direction <= 0 || (target-rank)*direction < 0) throw Error('Codex 에포트 변경이 예상과 다릅니다. 작성한 요청은 유지했습니다.');
      current = observed;
    }
    if (current !== c.level) throw Error('Codex 에포트 자동 변경을 완료하지 못했습니다. 작성한 요청은 유지했습니다.');
  } else if (c.agent === 'claude') {
    // The slider draws as one frame, so an open slider without its footer after this many reads is clipped, not late.
    const clipped = Error('에포트 선택 화면의 「이 세션만」 안내가 화면에 보이지 않습니다. 작성한 요청은 유지했습니다.');
    // 2.1.337 asks 「Change effort level?」 after `s` when the prompt cache may be warm. It is declined: Esc is its
    // 「No, go back」 to the slider, whose Esc cancels; Enter would take the highlighted 「Yes」 and is never typed.
    // Confirming it is the owner's call, not this fix's. A proven decline is remembered for this model (`declined`).
    const confirmAsked = Error('Claude가 에포트 변경 확인을 물어 변경하지 않았습니다. 작성한 요청은 유지했습니다.');
    // 2.1.353 drew the slider over a turn that was still running (claudeSliderOverComposer). It is never driven: a change
    // there would race the turn's own end. Esc closes it below and the level stays as it was.
    const overTurn = Error('Claude의 턴이 아직 끝나지 않은 화면에 에포트 선택 화면이 열려 변경하지 않았습니다. 작성한 요청은 유지했습니다.');
    let opened = false, withoutHint = 0;
    const step: {sPressed: boolean; pickerSeen: boolean; overTurn?: boolean} = {sPressed: false, pickerSeen: false}, seen: {rows?: number; narrow?: boolean} = {};
    const key = async (data: string, sent?: () => void) => { check(); await c.write(data); sent?.(); check(); };
    try {
      await key('/effort\r', () => { opened = true; });
      const picker = await wait(f => {
        if (claudeSliderOverComposer(f)) { step.pickerSeen = true; step.overTurn = true; throw overTurn; }
        const open = claudeSlider(f);
        if (open?.levels && (claudeSessionOnlyHint(f.rows.slice(open.top)) || claudeEnterSessionOnlyHint(f.rows.slice(open.top)))) return step.pickerSeen = true;
        // Open but not drivable: the footer below the screen, its rows cut at the sides, or too little of it to read.
        if (!open && !claudeEffortPickerOpen(f)) { withoutHint = 0; return false; }
        step.pickerSeen = true;
        seen.rows = f.rows.length; seen.narrow = !!open && !open.levels;
        if (++withoutHint >= 25) throw clipped;
        return false;
      });
      if (workroomScreenAwaitsAnswer(picker.rows) && !/\beffort\b/i.test(picker.rows.join('\n'))) throw Error('에포트 선택 화면을 확인하지 못했습니다.');
      // Read the model's actual picker labels from the slider's own level row; xhigh/max vary by model.
      const available = claudeSlider(picker)!.levels!;
      // 「더 올리기」: a slider without the level takes the next one the caller allows, and the caller is told which.
      const listed = available.includes(c.level) ? c.level : c.fallback?.find(next => available.includes(next));
      if (listed && listed !== c.level) { claudeLevel = listed; c.chose?.(listed); }
      // Not listed at all, or the session already runs at the best level it lists: nothing to move — cancelled below.
      if (!available.includes(before!) || !listed || listed === before) throw Error('현재 모델의 에포트 선택 항목을 확인하지 못했습니다.');
      const delta = available.indexOf(listed) - available.indexOf(before!);
      for (let arrow = 0; arrow < Math.abs(delta); arrow++) await key(delta > 0 ? '\x1b[C' : '\x1b[D');
      // Opened at max (its footer has no `s`): `s` only once the slider has moved off max and its footer offers `s` again.
      if (!claudeSessionOnlyHint(picker.rows.slice(claudeSlider(picker)!.top))) {
        let reads = 0;
        await wait(f => {
          const open = claudeSlider(f);
          if (open?.levels && claudeSessionOnlyHint(f.rows.slice(open.top))) return true;
          if (++reads >= 25) throw clipped;
          return false;
        });
      }
      await key('s', () => { step.sPressed = true; }); // session only; Enter and `/effort <level>` would persist another session's default.
      // A slider slow to open must not leave `s` a single read before Escape is typed behind it.
      await wait(f => { if (claudeEffortConfirmOpen(f)) throw confirmAsked; return claudeSettled(f, claudeLevel); }, Math.max(changeDeadline, Date.now() + 1_000));
    } catch (error) {
      if (!opened) throw error;
      const outcome = await backOutClaude(error, step);
      if (outcome === 'unchanged') {
        // Cut at the sides: only the width matters. Footer below the screen or the title above it: the height and the width.
        const r: EffortRefusal | null = error !== clipped || seen.rows === undefined ? null : seen.narrow ? (c.cols ? {cols: c.cols} : null)
          : {rows: seen.rows, ...(c.cols ? {cols: c.cols} : {})};
        if (r) c.refused?.({...(c.refusal?.declined ? {declined: c.refusal.declined} : {}), ...r});
        else if (error === confirmAsked) c.refused?.({...c.refusal, declined: {model: cliInfoFromScreen('claude', frame!.rows).model ?? null, at: Date.now()}});
        check(); return 'unchanged';
      }
    }
  } else if (c.agent === 'agy') {
    const settings = c.agySettings!;
    const model=cliInfoFromScreen('agy',frame!.rows).model;
    if(!model)return 'unsupported';
    const release = reserveAgySettings(settings);
    if (!release) return 'unsupported';
    try {
      const saved = settings.snapshot();
      if (!saved) return 'unsupported';
      const command = '/effort';
      const ownDraft = (f: EffortFrame) => {
        if (workroomScreenAwaitsAnswer(f.rows)) return false;
        const line = f.rows[f.cursorRow] ?? '';
        const prefix = /^\s*>\s/.exec(line)?.[0];
        return prefix !== undefined && line.slice(prefix.length).trimEnd() === command && f.cursorCol === prefix.length + command.length;
      };
      await write(command);
      await wait(ownDraft);
      const ready = await c.read();
      if (!ready || !ownDraft(ready)) throw Error('Antigravity 입력칸이 변경되었습니다. 작성한 요청은 유지했습니다.');
      // Its pick also saves the default model: from here on it is put back whatever happens below.
      let failure: unknown, committed=false, entered=false, shown=false;
      try {
        check(); await c.write('\r'); entered = true; check();
        const picker = await wait(f => !!agyPicker(f));
        shown = true;
        const open = agyPicker(picker)!;
        const cancel = async (error: unknown) => {
          await write('\x1b');
          try { await wait(f => !agyPicker(f) && effortComposerEmpty(f, 'agy') && cliInfoFromScreen('agy', f.rows).effort === before, Date.now() + WORKROOM_EFFORT_CANCEL_WAIT_MS); }
          catch { throw error; }
          return 'unchanged' as const;
        };
        if (open.levels[open.selected] !== before) return await cancel(Error('Antigravity 에포트 선택 화면의 현재 값이 상태 줄과 다릅니다. 작성한 요청은 유지했습니다.'));
        // A level this model does not offer (gpt-oss: medium only) stays as it is.
        if (!open.levels.includes(c.level)) return await cancel(Error('이 모델에는 그 에포트가 없습니다.'));
        const delta = open.levels.indexOf(c.level) - open.selected;
        for (let step = 0; step < Math.abs(delta); step++) await write(delta > 0 ? '\x1b[C' : '\x1b[D');
        try { await wait(f => { const p = agyPicker(f); return !!p && p.levels[p.selected] === c.level; }); }
        catch (error) { return await cancel(error); }
        committed=true;
        await write('\r');
        await wait(f => {
          const info=cliInfoFromScreen('agy',f.rows);
          return !agyPicker(f)&&effortComposerEmpty(f,'agy')&&info.model===model&&info.effort===c.level;
        });
      } catch (error) {
        failure = error;
        // Never leave its picker open: Esc is its 「Go Back」, and it confirms nothing. Like Claude's (journey ⑥): not gated
        // on 「에포트 자동」, and whether or not its 「Set Effort」 title is on screen (a short screen pushes it off).
        try {
          if (entered && !committed) await backOutNativePicker({read: () => c.read(), escape, sleep,
            open: f => { const open = agyPickerOpen(f); if (open) shown = true; return open; }, unseen: () => !shown,
            back: f => effortComposerEmpty(f, 'agy')});
          else if (c.active() && (await c.read())?.rows.some(row => /^\s*Set Effort\s*$/.test(row))) await c.write('\x1b');
        } catch { /* reported below */ }
      } finally {
        try { if(committed)settings.restore(saved,{model,label:model,effort:c.level}); }
        catch { throw Error(`Antigravity가 에포트를 고르며 저장한 기본 모델을 되돌리지 못했습니다. ${settings.path}의 "model"을 확인하세요. 작성한 요청은 유지했습니다.`); }
      }
      if (failure) throw failure;
    } finally { release(); }
  } else {
    const command = `/reasoning ${c.level}`; // no --global; Hermes keeps the change in this session.
    const ownDraft = (f: EffortFrame) => {
      if (workroomScreenAwaitsAnswer(f.rows)) return false;
      // The classic REPL's row may carry stray status-bar cells past the text (hermesDraftAtCursor).
      if (hermesComposerRow(f) !== null) return hermesDraftAtCursor(f) === command;
      const line = f.rows[f.cursorRow] ?? '';
      const prefix = /^\s*[>›»❯]\s*/.exec(line)?.[0];
      return prefix !== undefined && composerText(line) === command && f.cursorCol === prefix.length + command.length;
    };
    // A text+CR packet is treated as pasted text by the current TUI. Observe our exact draft
    // before a separate Enter; never confirm a changed draft, menu or approval dialog.
    await write(command);
    const staged = await wait(ownDraft);
    // The classic prompt can render the draft before prompt_toolkit finishes the paste.
    if (!staged.alternate) await sleep(300);
    const ready = await c.read();
    if (!ready || !ownDraft(ready) || !idle(ready)) throw Error('Hermes 입력칸이 변경되었습니다. 작성한 요청은 유지했습니다.');
    await write('\r');
    await wait(f => effortComposerEmpty(f, 'hermes') && cliInfoFromScreen('hermes', f.rows).effort === c.level);
  }
  check(); return 'applied';
}
