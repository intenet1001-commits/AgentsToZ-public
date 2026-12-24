import {stringWidth} from 'bun';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {classifyWorkroomEffort, type WorkroomEffortTier} from './workroomEffortPolicy';
import {workroomEffortInputIsManual} from './workroomEffortSession';
import {changeWorkroomEffort, WorkroomEffortNotReadyError, effortComposerEmpty, hermesClassicBusy, hermesClassicComposerVisible, hermesClassicStash, hermesDraftAtCursor, type EffortFrame, type EffortRefusal, type EffortRuntimeControl} from './workroomEffortRuntime';
import {cliInfoFromScreen, hermesStatusBar} from './workroomCliCommands';
import {hermesClassicComposerAt} from './hermesClassicScreen';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {automaticAgyWorkroomModel, automaticClaudeWorkroomModel, configureWorkroomModel} from './workroomModelSelection';
import type {WorkroomModelSelection} from './workroomModelSelectionProtocol';
import type {WorkroomEffortMode} from './workroomEffortMode';
import {claudeAgentViewComposer, claudeAgentViewComposerEmpty, claudeAgentViewDraftIs, claudeAgentViewEffortBox,
  claudeAgentViewEffortCommandListed, claudeAgentViewHeader, claudeAgentViewModelBox, claudeAgentViewModelCommandListed, claudeAgentViewShown, claudeAgentViewTypedCommand, claudeComposerRule} from './claudeAgentView';

/** Only a complete, single visible composer line at its end is safe to move. */
export function externalCliPrompt(frame: EffortFrame | null, agent?: AiTerminalAgent): string | null {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return null;
  // Hermes's classic REPL: its composer row can carry stray status-bar cells past the text (src/workroomEffortRuntime.ts).
  if (agent === 'hermes') {
    const text = hermesDraftAtCursor(frame);
    if (text !== null) return text && !/[\x00-\x1f\x7f]/.test(text) && text.length <= 4000 ? text : null;
  }
  const line = frame.rows[frame.cursorRow] ?? '';
  // Claude draws its live composer as 「❯」 + NO-BREAK SPACE (U+00A0; history rows keep a plain space): measured on
  // 2.1.330, 2026-11-23. With a plain space only, no Claude request was ever read here and each went out unchanged.
  const prefix = /^\s*[›»❯>][ \u00a0]/.exec(line)?.[0];
  if (!prefix) return null;
  // After a paste 2.1.330 pads that row with blanks past the cursor (live, 2026-11-23): only blanks may follow it.
  const padded = line.replace(/[ \u00a0]+$/, '');
  const draft = stringWidth(line) === frame.cursorCol ? line : stringWidth(padded) === frame.cursorCol ? padded : null;
  if (draft === null) return null;
  const text = draft.slice(prefix.length);
  if (!text || /[\x00-\x1f\x7f]/.test(text) || text.length > 4000) return null;
  // A continuation below the active row is not a single-line draft.
  const next = frame.rows[frame.cursorRow + 1]?.trim() ?? '';
  if (next && !/^[─━╰└]/.test(next)) return null;
  return text;
}

/** A bounded, fully visible Codex composer. Its native shortcuts never edit this text. */
export function externalCodexDraft(frame: EffortFrame | null): {text: string; stable(next: EffortFrame | null): boolean} | null {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return null;
  let start = frame.cursorRow;
  while (start >= 0 && frame.cursorRow - start < 24 && !/^\s*› /.test(frame.rows[start] ?? '')) start--;
  if (start < 0 || frame.cursorRow - start >= 24) return null;
  const prefix = /^\s*› /.exec(frame.rows[start]!)![0];
  const width = stringWidth(prefix);
  let end = start + 1;
  while (end < frame.rows.length && end - start < 24 && new RegExp('^ {' + width + '}\\S|^ {' + width + '}.*\\S').test(frame.rows[end]!)) end++;
  if (frame.cursorRow >= end || frame.cursorCol < width || frame.cursorCol > stringWidth(frame.rows[frame.cursorRow]!)) return null;
  const following = frame.rows[end]?.trim() ?? '';
  if (following && !/^[─━╰└]/.test(following)) return null;
  const rows = frame.rows.slice(start,end);
  const text = rows.map((line,index) => line.slice(index === 0 ? prefix.length : width)).join('\n');
  if (!text.trim() || text.length > 8000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) return null;
  const cursorRow = frame.cursorRow, cursorCol = frame.cursorCol, alternate = frame.alternate;
  return {text, stable: next => !!next && !workroomScreenAwaitsAnswer(next.rows)
    && next.cursorRow === cursorRow && next.cursorCol === cursorCol && next.alternate === alternate
    && rows.every((line,index) => next.rows[start+index] === line)
    && (next.rows[end] ?? '') === (frame.rows[end] ?? '')};
}

/**
 * A Codex draft that may be taken out for `/model` and typed back: one row, the cursor at its end, plain words only (no
 * 「[Pasted Content …]」 or 「[Image …]」 placeholder, whose content the screen does not show), short enough that Codex keeps
 * a paste as text. Codex 0.170 has no stash: its Ctrl+U empties such a composer, and a bracketed paste of the same words
 * puts it back as it was (isolated tmux, 2026-12-01). Anything else keeps the effort-only shortcut path.
 */
export function codexDraftMovable(frame: EffortFrame | null, text: string): boolean {
  if (!frame || text.includes('\n') || !text.trim() || text.length > 400 || /\[(?:Pasted|Image)\b/i.test(text)) return false;
  const row = frame.rows[frame.cursorRow] ?? '';
  const prefix = /^\s*› /.exec(row)?.[0];
  return !!prefix && row.slice(prefix.length).trimEnd() === text && frame.cursorCol === stringWidth(prefix) + stringWidth(text);
}

/**
 * A Claude draft the single-line reader will not move: one wrapped over several rows, or one holding a pasted block or an
 * image. Before 2026-11-24 every such request went out unchanged — and a request longer than one terminal row is the
 * ordinary case (live, v3074: 「오타 확인만…」 was lowered, the two-row request after it stayed at low).
 *
 * The rows are read for sizing and for comparing, never to type back: a soft wrap drops the blank it broke at, and a
 * placeholder such as 「[Pasted text #1 +120 lines]」 stands for content the screen does not show. Claude's own stash
 * (Ctrl+S, `chat:stash`) takes the draft and gives back 「the stashed text, cursor position, pasted content, and input
 * mode」 (code.claude.com/docs/en/interactive-mode), so the draft is moved by the CLI that owns it.
 * Measured on 2.1.331 (2026-11-24, isolated tmux, 100 columns): the composer sits between two full-width rules, its
 * first row is 「❯」+U+00A0, continuation rows are indented two cells, and the text area is 96 cells (150 unbroken
 * letters break after the 96th). Ctrl+S empties it with 「draft stashed」 where the 「● level · /effort」 mark was; Ctrl+S on
 * the empty composer gives the same rows and cursor back; and after a slash command closes (`/help`, Esc) Claude gives
 * the draft back by itself with 「draft restored」.
 */
export function externalClaudeDraft(frame: EffortFrame | null): {
  text: string;
  /** The same draft, rows and cursor, is in the composer. */
  stable(next: EffortFrame | null): boolean;
  /** The rows above the composer when the same draft is in it, else null. */
  above(next: EffortFrame | null): string[] | null;
} | null {
  const found = claudeComposer(frame);
  if (!found) return null;
  const {rows, cursorOffset, cursorCol, width} = found;
  const held = /\[(?:Pasted text|Image) #\d+/.test(rows[0]!);
  if (rows.length < 2 && !held) return null; // one plain row is the single-line reader's
  // A backslash before the cursor makes Enter a line break, not a send.
  const before = [...rows[cursorOffset]!].reduce((taken, char) => stringWidth(taken + char) <= cursorCol ? taken + char : taken, '');
  if (before.endsWith('\\')) return null;
  // A mention being typed at the cursor has its own list open: there Enter picks from the list.
  if (/(?:^|[\s\u00a0])@\S*$/.test(before)) return null;
  // For sizing only. A row filled to the text area's edge broke inside a word; a shorter one broke at a blank.
  const text = rows.map((row, index) => row.slice(2) + (index < rows.length - 1 ? stringWidth(row) >= width - 3 ? '' : ' ' : '')).join('').trim();
  if (!text || text.length > 8000 || /[\x00-\x1f\x7f]/.test(text)) return null;
  const same = (next: EffortFrame | null) => {
    const now = claudeComposer(next);
    return now && now.cursorOffset === cursorOffset && now.cursorCol === cursorCol && now.rows.length === rows.length
      && now.rows.every((row, index) => row === rows[index]) ? now : null;
  };
  return {text, stable: next => !!same(next), above: next => {
    const now = same(next);
    return now ? next!.rows.slice(0, now.start - 1) : null;
  }};
}

function claudeComposer(frame: EffortFrame | null): {rows: string[]; cursorOffset: number; cursorCol: number; width: number; start: number} | null {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return null;
  const rule = (row: string | undefined) => /^[─━]{8,}$/.test((row ?? '').trimEnd());
  let start = frame.cursorRow;
  while (start >= 0 && frame.cursorRow - start < 24 && !/^❯[ \u00a0]/.test(frame.rows[start] ?? '')) start--;
  // The live composer sits right under its rule; a 「❯ …」 row of the transcript does not. Over a session opened from
  // Agent View that rule carries the session's name (claudeComposerRule).
  if (start < 1 || frame.cursorRow - start >= 24 || !claudeComposerRule(frame.rows[start - 1])) return null;
  let end = start + 1;
  while (end < frame.rows.length && end - start < 24 && !rule(frame.rows[end])) end++;
  if (!rule(frame.rows[end]) || frame.cursorRow >= end) return null;
  // Blanks drawn past the text (a restored draft is padded like a pasted one) are not part of it.
  const rows = frame.rows.slice(start, end).map(row => row.replace(/[ \u00a0]+$/, ''));
  if (rows.slice(1).some(row => row && !row.startsWith('  '))) return null;
  if (frame.cursorCol < 2 || frame.cursorCol > stringWidth(rows[frame.cursorRow - start]!)) return null;
  return {rows, cursorOffset: frame.cursorRow - start, cursorCol: frame.cursorCol, width: stringWidth(frame.rows[start - 1]!.trimEnd()), start};
}

const composerRule = (row: string | undefined) => /^\s*[─━]{5,}\s*$/.test(row ?? '');
/** The rows of a composer block from its first row `start` down to (not including) the next rule, cursor inside. */
function composerBlock(frame: EffortFrame, start: number, continuation: RegExp): string[] | null {
  let end = start + 1;
  while (end < frame.rows.length && end - start < 24 && !composerRule(frame.rows[end])) end++;
  if (!composerRule(frame.rows[end]) || frame.cursorRow < start || frame.cursorRow >= end) return null;
  const rows = frame.rows.slice(start, end).map(row => row.replace(/[  ]+$/, ''));
  if (rows.length < 2 || rows.slice(1).some(row => row && !continuation.test(row))) return null;
  if (frame.cursorCol > stringWidth(rows[frame.cursorRow - start]!)) return null;
  return rows;
}
function startAbove(frame: EffortFrame, first: RegExp): number {
  let start = frame.cursorRow;
  while (start >= 0 && frame.cursorRow - start < 24 && !first.test(frame.rows[start] ?? '')) start--;
  return start < 0 || frame.cursorRow - start >= 24 ? -1 : start;
}

/**
 * A request over several rows in a composer that has no stash of its own — agy, and Hermes's TUI. Read for the
 * level judgement only: it is never typed back, and the CLI keeps it as it is.
 *
 * agy 1.5.20 (isolated tmux, 2026-12-01): its composer sits between two full-width rules, the first row 「> 」, the
 * rows after it (Ctrl+J, Alt+Enter, Shift+Enter, a wrap) indented two cells, normal screen. Its shortcuts (`?`) list
 * undo and a kill ring but no stash, and `/effort` can only be typed into the composer the request is in — so there is
 * no way to change its level and give the request back exactly (a pasted block or an image is not text on the screen).
 * Hermes's TUI (the default `hermes` of OMH 0.22.2, alternate screen): 「 ❯ 」 under 「─ ready │ …」 and a rule, the
 * rows after it indented three cells; its composer has undo but no stash (ui-tui/src/components/textInput.tsx).
 */
export function externalMultilineDraft(frame: EffortFrame | null, agent: AiTerminalAgent): string | null {
  if (!frame || workroomScreenAwaitsAnswer(frame.rows)) return null;
  let rows: string[] | null = null, prefix = 0;
  if (agent === 'agy' && !frame.alternate) {
    const start = startAbove(frame, /^> /);
    if (start < 1 || !composerRule(frame.rows[start - 1])) return null;
    rows = composerBlock(frame, start, /^ {2}/); prefix = 2;
  } else if (agent === 'hermes' && frame.alternate) {
    const start = startAbove(frame, /^ ❯ /);
    if (start < 2 || !composerRule(frame.rows[start - 1]) || !/^\s*[─━]\s+\S.*[│|]/.test(frame.rows[start - 2] ?? '')) return null;
    rows = composerBlock(frame, start, /^ {3}/); prefix = 3;
  }
  if (!rows) return null;
  const text = rows.map(row => row.slice(prefix)).join('\n').trim();
  return text && text.length <= 8000 && !/[\x00-\x09\x0b-\x1f\x7f]/.test(text) ? text : null;
}

/**
 * What the person typed into the composer since it was last seen empty — kept by the host, which every key passes through
 * (src/externalCliEffortHost.ts). Plain text only: printable characters, Backspace, and a bracketed paste without a line
 * break or any other control character. Any other key (Alt/Shift+Enter, Ctrl+J, an arrow or history key, Tab, a Ctrl
 * chord, Escape) or a held Enter makes it unknown until the composer is seen empty again. Unknown is `null`.
 */
export class ExternalCliTypedText {
  #text: string | null = null;
  /** The composer was seen empty with no key in flight. */
  empty(): void { this.#text = ''; }
  /** Something went in whose effect on the composer is not plain text. */
  unknown(): void { this.#text = null; }
  input(chunk: string): void {
    if (this.#text === null) return;
    const paste = /^\x1b\[200~([^]*)\x1b\[201~$/.exec(chunk);
    let text = this.#text;
    for (const ch of paste ? paste[1]! : chunk) {
      if (!paste && (ch === '\x7f' || ch === '\b')) { text = [...text].slice(0, -1).join(''); continue; }
      if (/[\x00-\x1f\x7f-\x9f]/.test(ch)) { this.#text = null; return; }
      text += ch;
    }
    this.#text = text.length <= 4000 ? text : null;
  }
  get text(): string | null { return this.#text; }
}

/**
 * A single-line request the composer word-wrapped over several rows (agy, Hermes's TUI — composers without a stash), read
 * as the exact text the person typed. Two proofs, both required, else null and the request goes on as typed:
 * - `typed` (ExternalCliTypedText): since the composer was last empty only plain text went in — no key that makes a line
 *   break, recalls history or moves the cursor — so the composer holds one line;
 * - the rows are exactly that text, broken where the next word (or, inside a word wider than the row, the next
 *   character) no longer fit the composer's text width, the blank it broke at not drawn, and the cursor after its end.
 * The rows alone can never be typed back: a wrap drops the blank it broke at, and a real line break looks the same.
 * Measured 2026-12-13, isolated tmux: Hermes OMH 0.22.2 TUI 「 ❯ 」 + rows indented three cells, text width = its upper
 * rule's length − 5 (144 at 150 columns, 94 at 100, 75 at 81); agy 1.5.27 「> 」 + rows indented two cells, text width =
 * rule length − 3 (147 at 150, 97 at 100). Ctrl+U on either empties the whole wrapped draft.
 */
export function externalSoftWrappedDraft(frame: EffortFrame | null, agent: AiTerminalAgent, typed: string | null): string | null {
  if (!frame || typed === null || !typed.trim() || typed.length > 4000 || /[\x00-\x1f\x7f-\x9f]/.test(typed)
    || workroomScreenAwaitsAnswer(frame.rows)) return null;
  let start: number, prefix: number, slack: number, continuation: RegExp;
  if (agent === 'agy' && !frame.alternate) {
    start = startAbove(frame, /^> /);
    if (start < 1 || !composerRule(frame.rows[start - 1])) return null;
    prefix = 2; slack = 3; continuation = /^ {2}/;
  } else if (agent === 'hermes' && frame.alternate) {
    start = startAbove(frame, /^ ❯ /);
    if (start < 2 || !composerRule(frame.rows[start - 1]) || !/^\s*[─━]\s+\S.*[│|]/.test(frame.rows[start - 2] ?? '')) return null;
    prefix = 3; slack = 5; continuation = /^ {3}/;
  } else return null;
  const rows = composerBlock(frame, start, continuation);
  if (!rows) return null;
  const width = stringWidth(frame.rows[start - 1]!.trimEnd()) - slack;
  const segments = rows.map(row => row.slice(prefix));
  if (frame.cursorRow !== start + rows.length - 1 || frame.cursorCol !== prefix + stringWidth(segments.at(-1)!)) return null;
  let at = 0;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    if (!segment || /^\s/.test(segment) || stringWidth(segment) > width || !typed.startsWith(segment, at)) return null;
    at += segment.length;
    const next = segments[index + 1];
    if (next === undefined) break;
    if (typed[at] === ' ') {
      const word = /^\S+/.exec(next)?.[0];
      if (!word || stringWidth(segment) + 1 + stringWidth(word) <= width) return null;
      at += 1;
    } else {
      const char = [...next][0];
      if (!char || stringWidth(segment) + stringWidth(char) <= width) return null;
    }
  }
  return at === typed.length ? typed : null;
}

/**
 * Hermes's classic REPL (`hermes --cli`, prompt_toolkit, normal screen): a request over several rows. Its composer has
 * a stash of its own — Ctrl+S parks the draft (text, cursor at its end, attached images) and Ctrl+S on the empty
 * composer gives it back when it is the only one parked (hermes_cli/prompt_stash.py `resolve_ctrl_s`); while parked the
 * empty composer reads 「Ctrl+S to restore: …」 and the status bar ends 「· 📌 1」. Measured on OMH v0.22.2
 * (2026-12-01, isolated tmux, 100 columns): 「 ☤ claude-opus-5-5 │ ctx -- │ …」, a rule, 「❯ 」 + the first row, the rows
 * after it (Alt+Enter) unindented at column 0, a rule. The rows are for judging and comparing only, never typed back.
 */
export function externalHermesClassicDraft(frame: EffortFrame | null): {
  text: string;
  /** Another draft is already parked (「📌 n」 on the status bar). */
  parked: boolean;
  stable(next: EffortFrame | null): boolean;
  /** The rows above the composer (its status bar included): the draft's own words are not a level or a receipt. */
  above(frame: EffortFrame): string[];
} | null {
  const found = hermesClassicComposer(frame);
  if (!found) return null;
  const {rows, cursorOffset, cursorCol} = found;
  const text = [rows[0]!.slice(2), ...rows.slice(1)].join('\n').trim();
  if (!text || text.length > 8000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) return null;
  const {barOffset} = found;
  return {text, parked: /📌/.test(found.bar), stable: next => {
    const now = hermesClassicComposer(next);
    return !!now && now.cursorOffset === cursorOffset && now.cursorCol === cursorCol && now.rows.length === rows.length
      && now.rows.every((row, index) => row === rows[index]);
  }, above: next => {
    // Hermes 1.0 draws its footer (the model) below the composer: it is read with the rows above, never the draft's own.
    const start = next.cursorRow - cursorOffset;
    const above = next.rows.slice(0, Math.max(0, start - 1));
    return barOffset > 0 ? [...above, next.rows[start + barOffset] ?? ''] : above;
  }};
}
/**
 * What a person typed into Hermes 1.0's classic composer while a turn runs (`☤ ❯ `, either layout, one row or several), read
 * for the judgement only: 1.0 shows the running turn in its prompt, so nothing is parked or retyped under it.
 */
export function externalHermesBusyDraft(frame: EffortFrame | null): string | null {
  if (!frame || frame.alternate || workroomScreenAwaitsAnswer(frame.rows)) return null;
  const start = startAbove(frame, /^☤ ❯ /);
  const found = start < 0 ? null : hermesClassicComposerAt(frame.rows, start);
  if (!found || found.prompt !== 'busy' || frame.cursorRow >= found.end) return null;
  // Its busy placeholder is drawn in italics with the cursor right after the prompt: that is no draft.
  if (frame.cursorRow === start && frame.cursorCol === found.promptWidth) return null;
  const rows = frame.rows.slice(start, found.end).map(row => row.trimEnd());
  const text = [rows[0]!.slice(found.promptWidth), ...rows.slice(1)].join('\n').trim();
  return text && text.length <= 8000 && !/[\x00-\x09\x0b-\x1f\x7f]/.test(text) ? text : null;
}
/**
 * Either layout (src/hermesClassicScreen.ts): 0.20.5's bar above the composer, or Hermes 1.0's footer below it (its top rule
 * bare or carrying the session title). Only at the idle prompt `❯ `: while a turn runs (`☤ ❯ `) Ctrl+S is never pressed.
 */
function hermesClassicComposer(frame: EffortFrame | null): {rows: string[]; cursorOffset: number; cursorCol: number; bar: string; barOffset: number} | null {
  if (!frame || frame.alternate || workroomScreenAwaitsAnswer(frame.rows)) return null;
  const start = startAbove(frame, /^❯ /);
  const found = start < 0 ? null : hermesClassicComposerAt(frame.rows, start);
  if (!found || found.prompt !== 'idle' || found.top === 'busy') return null;
  const rows = composerBlock(frame, start, /^/);
  if (!rows) return null;
  return {rows, cursorOffset: frame.cursorRow - start, cursorCol: frame.cursorCol, bar: frame.rows[found.bar]!, barOffset: found.bar - start};
}

/**
 * Claude is in the middle of a turn — its answer, a tool, or the Stop hooks after it. Measured on 2.1.333 (2026-12-01,
 * isolated tmux): a spinner row 「✽ Osmosing… (running Stop hooks… 6/8 · 13s · ↓ 67 tokens)」 stands above the composer's
 * upper rule for as long as the turn runs (a finished one reads 「✻ Cogitated for 22s · done 오전 10:04」), and the footer
 * says 「· esc to interrupt」 — but only while the composer is empty: with a request typed it shows the level mark instead.
 * An Enter then is Claude's own queue (the request waits for the turn); `/effort` cannot be run for it. Before this was
 * read the host cleared the request, waited two seconds for a quiet screen that never came, put the request back and
 * dropped the Enter — the person had to press it again and the level never changed.
 */
export function claudeTurnRunning(frame: {rows: readonly string[]; cursorRow: number} | null | undefined): boolean {
  if (!frame) return false;
  const rule = (row: string | undefined) => /^[─━]{8,}$/.test((row ?? '').trimEnd());
  // The upper rule may carry the session's name (a session opened from Agent View, 2.1.346).
  let top = frame.cursorRow;
  while (top >= 0 && frame.cursorRow - top < 26 && !claudeComposerRule(frame.rows[top])) top--;
  if (top < 0 || !claudeComposerRule(frame.rows[top])) return false;
  let bottom = frame.cursorRow + 1;
  while (bottom < frame.rows.length && bottom - frame.cursorRow < 26 && !rule(frame.rows[bottom])) bottom++;
  // Footer rows only: an answer quoting 「esc to interrupt」 sits above the composer.
  if (frame.rows.slice(bottom + 1).some(row => /(?:^|\s)esc to interrupt\b/i.test(row))) return true;
  // The spinner row and, under it, blanks and at most a 「⎿ Tip: …」 that may wrap (indented rows). The first row that
  // starts at the left edge decides: the spinner, or a transcript row (「⏺ …」, 「❯ …」, 「✻ Worked for 26s · done …」).
  for (let row = top - 1; row >= 0 && top - row <= 6; row--) {
    const line = frame.rows[row]!;
    if (/^[·✢✣✤✥✦✧✳✴✵✶✷✸✹✺✻✼✽*∗+]\s\S+…(?:\s+\(.*)?\s*$/.test(line)) return true;
    if (line.trim() && !/^\s/.test(line)) return false;
  }
  return false;
}

/**
 * Claude can take `/model` now: no turn running, the composer empty, and its 「● level · /effort」 mark drawn under it —
 * `configureWorkroomModel` reads the level it starts from in that mark. Measured on 2.1.346 (2026-12-13, isolated tmux,
 * 150 columns): after Ctrl+U the composer row and the mark are drawn in the same repaint.
 */
export function claudeModelReady(frame: EffortFrame | null): boolean {
  return !!frame && !claudeTurnRunning(frame) && effortComposerEmpty(frame, 'claude') && !!cliInfoFromScreen('claude', frame.rows).effort;
}

export interface ExternalCliEffortControl extends Omit<EffortRuntimeControl, 'level' | 'current'> {
  mode(): WorkroomEffortMode;
  /**
   * The Mac's 「모델 자동」 switch (src/workroomModelAutoSetting.ts), read at each Enter. Omitted or false: only the effort
   * changes, never the model — the default since 2026-12-01.
   */
  modelAuto?(): boolean;
  allowed(model: string | undefined, level: WorkroomEffortTier): boolean;
  hermesModelForEffort?(model: string, level: WorkroomEffortTier): WorkroomModelSelection | null;
  /** Codex: the same-generation sibling in Codex's own catalog (src/codexEffortModel.ts `codexAutomaticSibling`), or null. */
  codexModelForEffort?(model: string, level: WorkroomEffortTier): WorkroomModelSelection | null;
  /** The model ID behind a Hermes TUI status-bar label (src/hermesEffortModel.ts), or null when not one ID. Display only. */
  hermesModelId?(label: string, rows: readonly string[]): string | null;
  paste(text: string): Promise<void>;
  /**
   * agy and Hermes's TUI: the text typed since the composer was last seen empty, when only plain text went in
   * (ExternalCliTypedText), else null. Without it a request the composer wrapped goes out unchanged.
   */
  typed?(): string | null;
  notice(message: string): void;
  /**
   * A one-line sign for a request that went out as typed: why auto left the level alone. Without it those cases are
   * silent — and a session whose requests all need the level it already has looks as if auto were not running at all
   * (the owner's report, 2026-12-01). The host draws it where the CLI's own screen is not disturbed.
   */
  status?(message: string): void;
}

/** No transcript, prompt log, timer or global CLI setting. The terminal remains the native CLI. */
export class ExternalCliEffort {
  #failedDraft: string | null = null;
  /**
   * The level this CLI's screen last showed (a footer, a 「Set effort level to …」 receipt), or the one just applied — as a
   * Workroom keeps `seen`. Claude 2.1.330 draws 「● high · /effort」 only above an empty composer, never while a request is
   * typed, so at Enter the screen alone had no level and every Claude request went out unchanged (live, 2026-11-23).
   */
  #seen: string | undefined;
  #seenModel: string | undefined;
  /**
   * Hermes TUI: the model its status bar names (an ID when `hermesModelId` resolves the label), for the notice only. It
   * never chooses a model change — that path proves itself on the classic `/status` panel, which the TUI does not draw.
   */
  #barModel: string | undefined;
  /**
   * The level the Hermes TUI status bar showed in its last reading — kept apart from `#seen` (a receipt, a classic
   * `/status` or our own change). A bar without a level (medium or unset) or with another model clears it, so an unknown
   * level is set once and proven by its receipt instead of being kept from an older bar.
   */
  #barEffort: string | undefined;
  /** Hermes TUI label → model ID (null: none or more than one), so a look at the screen does not read the catalog again. */
  #barIds = new Map<string, string | null>();
  /**
   * The Hermes TUI status bar is evidence of the level only until this session's level is known otherwise: a
   * `/reasoning` receipt, a classic `/status` panel or our own change. Hermes may never redraw it after one (live,
   * 2026-12-01: 「/reasoning low」 → receipt 「reasoning: low」, bar still 「high」), and once the receipt scrolls away the
   * bar would put the old level back.
   */
  #barStale = false;
  /**
   * Where this CLI refused its native control in a way that repeats (src/workroomEffortRuntime.ts `EffortRefusal`): a
   * slider clipped at this size, or Claude 2.1.337's 「Change effort level?」 declined on this model. Without it the decline
   * was typed again at every Enter of a warm conversation (desk-fix review, 2026-12-07). Kept for this terminal only.
   */
  #refusal: EffortRefusal | undefined;
  constructor(private readonly control: ExternalCliEffortControl) {}
  /** The host's look at the screen between requests (src/externalCliEffortHost.ts). Reads only; never types. */
  observe(frame: {rows: readonly string[]; alternate?: boolean} | null | undefined): void {
    if (!frame) return;
    // Agent View's header is the level of the NEXT session it creates, not of a session typed into here. A session opened
    // from it shows its own banner, which is read then; a level kept from another session would be the wrong one.
    if (this.control.agent === 'claude' && claudeAgentViewShown(frame)) {this.#seen = undefined; this.#seenModel = undefined; return;}
    const {effort,model} = cliInfoFromScreen(this.control.agent, frame.rows);
    if (effort) {this.#seen = effort; this.#barStale = true;}
    if (model) this.#seenModel = model;
    this.#readHermesBar(frame.rows);
  }
  /** `retry` looks again for a label that had no ID (once per request): its banner or `/status` row may be on screen now. */
  #hermesId(label: string, rows: readonly string[], retry: boolean): string | null {
    const known = this.#barIds.get(label);
    if (known !== undefined && (known !== null || !retry)) return known;
    const id = this.control.hermesModelId?.(label, rows) ?? null;
    if (this.#barIds.size >= 32) this.#barIds.clear();
    this.#barIds.set(label, id);
    return id;
  }
  #readHermesBar(rows: readonly string[], retry = false): void {
    if (this.control.agent !== 'hermes') return;
    const bar = hermesStatusBar(rows);
    if (!bar) return;
    let {label, effort} = bar;
    // A model whose own label ends in a level word (「openai/o3-mini-high」 → 「o3 mini high」): the word is its name, and
    // the bar then shows no level at all. Read the level only when the whole segment is no model's label.
    if (effort && this.#hermesId(`${label} ${effort}`, rows, retry)) {label = `${label} ${effort}`; effort = undefined;}
    this.#barModel = this.#hermesId(label, rows, retry) ?? label;
    this.#barEffort = effort;
  }
  /**
   * Codex sibling model, this session only: the draft out (Ctrl+U), `/model` → the sibling → the level → `s` (never Enter,
   * which saves config.toml), the draft typed back, then the request sent once. True when it went out on the new model.
   * False: nothing was switched and the same draft is back. Throws (the draft back, or its words in the notice) otherwise.
   */
  async #codexSibling(draft: NonNullable<ReturnType<typeof externalCodexDraft>>, text: string, choice: WorkroomModelSelection,
    model: string, tier: WorkroomEffortTier, current: string | undefined): Promise<boolean> {
    const c = this.control;
    const sleep = c.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const active = () => c.active() && c.mode() === 'auto';
    if (!active() || !draft.stable(await c.read())) throw Error('Codex 입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인하세요.');
    await c.write('\x15');
    let empty = false;
    for (let i = 0; i < 40 && !empty; i++) {empty = effortComposerEmpty(await c.read(), 'codex'); if (!empty) await sleep(25);}
    if (!empty) {
      if (draft.stable(await c.read())) return false;
      throw Error(`Codex 입력칸을 확인하지 못했습니다. 입력칸에 보존할 요청: ${text}`);
    }
    let pair: Awaited<ReturnType<typeof configureWorkroomModel>> | undefined, failure: unknown;
    try {
      let observed: EffortFrame | null = null;
      pair = await configureWorkroomModel({...c, level:tier, current, timeoutMs:6000, active,
        read:async () => observed = await c.read(),
        // Codex says 「esc to interrupt」 while a turn runs; our own typing redraws the PTY, so its quiet second never comes.
        idle:() => !!observed && !observed.rows.some(row => /esc to interrupt/i.test(row))}, choice, {expectedModel:model});
    } catch (error) {failure = error ?? Error('Codex의 세션 전용 모델 변경을 확인하지 못했습니다.');}
    // The draft goes back whatever happened, and only into an empty composer.
    let back = false;
    for (let i = 0; i < 40 && !back; i++) {back = effortComposerEmpty(await c.read(), 'codex'); if (!back) await sleep(25);}
    if (back) {
      await c.paste(text);
      back = false;
      for (let i = 0; i < 40 && !back; i++) {back = externalCodexDraft(await c.read())?.text === text; if (!back) await sleep(25);}
    }
    if (!back) throw Error(`Codex 입력칸에 요청을 되돌리지 못했습니다. 입력칸에 보존할 요청: ${text}`);
    if (failure) throw failure;
    if (!pair || typeof pair === 'string') return false;
    this.#seen = pair.effort; this.#seenModel = pair.model; this.#barStale = true;
    c.notice(`모델·에포트 자동 조절 · ${pair.previousModel} / ${pair.previousEffort} → ${pair.model} / ${pair.effort} · 이 요청부터, 이 세션에만`);
    if (!active()) throw Error('Codex 입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인하세요.');
    await c.write('\r');
    return true;
  }
  /**
   * Enter in Claude's Agent View (`claude agents`, src/claudeAgentView.ts): a request typed in its dispatch composer becomes
   * a NEW background session at the level its header names (「New sessions: Opus 5.5 · high effort」). That level is set
   * with Agent View's own `/effort` box — for this window only, not saved — and the session's transcript carries it.
   *
   * Only a request typed on one row with the cursor at its end is moved (Ctrl+U clears it whole, a bracketed paste puts it
   * back exactly); a pasted block, a wrapped request or a cursor elsewhere goes out as it is, with a sign. Every step is
   * read back from the screen: the box's marker (not a count of key presses), the header after the choice, the request in
   * the composer before the person's Enter is passed on. Anything not confirmed stops the dispatch, puts the request back
   * and says so — the person presses Enter again. Ctrl+S is never pressed here: in Agent View it switches views.
   */
  async #agentViewEnter(frame: EffortFrame): Promise<void> {
    const c = this.control;
    this.#seen = undefined; this.#seenModel = undefined;
    const composer = claudeAgentViewComposer(frame);
    // The reply box, a list, a mention list, an empty composer (Enter opens the selected session): not a dispatch.
    if (!composer || composer.kind === 'empty') {await c.write('\r'); return;}
    const text = composer.text;
    if (text === this.#failedDraft) {this.#failedDraft = null; await c.write('\r'); return;}
    if (c.mode() === 'off' || workroomEffortInputIsManual(c.agent, text)) {await c.write('\r'); return;}
    const auto = c.mode() === 'auto', header = claudeAgentViewHeader(frame.rows)!, current = header.effort;
    // A pasted block shows only 「[Pasted text #1 +3 lines]」: its words are not on screen to judge, and it cannot be moved.
    if (!composer.movable && composer.why === 'pasted') {
      if (auto) c.status?.(`에포트 자동 · 붙여넣은 내용은 화면에서 읽을 수도 옮길 수도 없어 ${current ?? '현재 단계'} 그대로 보냈습니다`);
      await c.write('\r'); return;
    }
    const decision = classifyWorkroomEffort(text);
    if (!decision) {await c.write('\r'); return;}
    const tier = decision.tier;
    if (!current) {
      if (auto) c.status?.(`에포트 자동 · Agent View 머리말에서 새 세션 단계를 읽지 못해 그대로 보냈습니다 (요청 판정 ${tier})`);
      await c.write('\r'); return;
    }
    // 「모델 자동」 (F7, real run 2026-12-13): Agent View's own `/model` box sets the model for new sessions from this window
    // only, as its `/effort` box does the level — the same Sonnet/Opus sibling a session gets, from a level auto may move.
    let modelAuto = false;
    try {modelAuto = !!c.modelAuto?.();} catch {/* unreadable: the model is left alone */}
    const modelChoice = modelAuto && auto && ['low', 'medium', 'high'].includes(current) ? automaticClaudeWorkroomModel(header.model, tier) : null;
    const modelAllowed = !!modelChoice && c.allowed(modelChoice.model, tier);
    if (current === tier && !modelAllowed) {if (auto) c.status?.(`에포트 자동 · ${tier} 유지`); await c.write('\r'); return;}
    if (!modelAllowed && !c.allowed(header.model, tier)) {
      if (auto) c.status?.(`에포트 자동 · 이 모델·설정에서는 ${tier}(으)로 바꿀 수 없어 ${current} 그대로 보냈습니다`);
      await c.write('\r'); return;
    }
    if (c.mode() === 'recommend') {c.notice(`권장 에포트: ${tier} · 현재 ${current} (Agent View 새 세션)`); await c.write('\r'); return;}
    if (!composer.movable) {
      const why = composer.why === 'wrapped' ? '여러 줄 요청은 바꿀 수 없어' : '커서가 요청 끝에 있지 않아';
      c.status?.(`에포트 자동 · ${why} ${current} 그대로 보냈습니다 (요청 판정 ${tier})`);
      await c.write('\r'); return;
    }
    const sleep = c.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const active = () => c.active() && c.mode() === 'auto';
    const waitFor = async (ok: (next: EffortFrame | null) => boolean, reads = 40) => {
      for (let i = 0; i < reads; i++) {
        const next = await c.read();
        if (ok(next)) return next;
        await sleep(25);
      }
      return null;
    };
    const key = async (data: string) => {
      if (!active()) throw Error('입력이 바뀌어 자동 변경을 멈췄습니다');
      await c.write(data);
    };
    let changed = false, modelChanged = false;
    try {
      const before = await c.read();
      if (!active() || !claudeAgentViewDraftIs(before, text)) {await c.write('\r'); return;}
      await key('\x15'); // Ctrl+U: the row clears whole (measured: a one-row request only).
      if (!await waitFor(claudeAgentViewComposerEmpty)) {
        // The key can be rebound: with the request exactly as it was, nothing was moved.
        if (claudeAgentViewDraftIs(await c.read(), text)) {
          c.status?.(`에포트 자동 · 입력칸을 비우지 못해 ${current} 그대로 보냈습니다 (요청 판정 ${tier})`);
          await c.write('\r'); return;
        }
        throw Error('입력칸을 비운 것을 확인하지 못했습니다');
      }
      // The model first: choosing one puts the header's level back to that model's default, so the level follows.
      let level: string | null = current;
      if (modelAllowed) {
        await key('/model');
        if (!await waitFor(claudeAgentViewModelCommandListed)) throw Error('Agent View의 /model 명령을 확인하지 못했습니다');
        await key('\r');
        let models = claudeAgentViewModelBox(await waitFor(next => claudeAgentViewModelBox(next) !== null, 60));
        if (!models) throw Error('모델 선택 상자를 확인하지 못했습니다');
        const want = modelChoice!.model.split(' ')[0]!.toLowerCase();
        const target = models.names.indexOf(want);
        if (target < 0) throw Error(`모델 선택 상자에 ${want}가 없습니다`);
        for (let step = 0; models.marked !== target; step++) {
          if (step >= models.names.length) throw Error('모델 선택 상자의 표시가 예상대로 움직이지 않았습니다');
          const from = models.marked, to = from + (target > from ? 1 : -1);
          await key(target > from ? '\x1b[B' : '\x1b[A');
          const moved = claudeAgentViewModelBox(await waitFor(next => {
            const now = claudeAgentViewModelBox(next);
            return !now || now.marked !== from;
          }));
          if (!moved || moved.marked !== to || moved.names.join() !== models.names.join()) throw Error('모델 선택 상자의 표시가 예상대로 움직이지 않았습니다');
          models = moved;
        }
        await key('\r');
        const switched = await waitFor(next => !claudeAgentViewModelBox(next) && claudeAgentViewHeader(next?.rows ?? [])?.model === modelChoice!.model
          && claudeAgentViewComposerEmpty(next), 60);
        if (!switched) throw Error(`머리말에서 ${modelChoice!.model}를 확인하지 못했습니다`);
        modelChanged = true;
        level = claudeAgentViewHeader(switched.rows)?.effort ?? null;
      }
      if (level !== tier) {
        await key('/effort');
        if (!await waitFor(claudeAgentViewEffortCommandListed)) throw Error('Agent View의 /effort 명령을 확인하지 못했습니다');
        await key('\r');
        let box = claudeAgentViewEffortBox(await waitFor(next => claudeAgentViewEffortBox(next) !== null, 60));
        if (!box) throw Error('에포트 선택 상자를 확인하지 못했습니다');
        const target = box.levels.indexOf(tier);
        if (target < 0) throw Error(`선택 상자에 ${tier}가 없습니다`);
        // One key at a time, each read back: the marker must move exactly one row the way it was sent.
        for (let step = 0; box.marked !== target; step++) {
          if (step >= box.levels.length) throw Error('선택 상자의 표시가 예상대로 움직이지 않았습니다');
          const from = box.marked, to = from + (target > from ? 1 : -1);
          await key(target > from ? '\x1b[B' : '\x1b[A');
          const moved = claudeAgentViewEffortBox(await waitFor(next => {
            const now = claudeAgentViewEffortBox(next);
            return !now || now.marked !== from;
          }));
          if (!moved || moved.marked !== to || moved.levels.join() !== box.levels.join()) throw Error('선택 상자의 표시가 예상대로 움직이지 않았습니다');
          box = moved;
        }
        await key('\r');
        const set = await waitFor(next => !claudeAgentViewEffortBox(next) && claudeAgentViewHeader(next?.rows ?? [])?.effort === tier
          && claudeAgentViewComposerEmpty(next), 60);
        if (!set) throw Error(`머리말에서 ${tier}를 확인하지 못했습니다`);
      }
      changed = true;
      c.notice(modelChanged
        ? `모델·에포트 자동 조절 · Agent View 새 세션 · ${header.model} · ${current} → ${modelChoice!.model} · ${tier} · 이 창에서 만드는 새 세션에 적용(저장 안 됨)`
        : `에포트 자동 조절 · Agent View 새 세션 · ${header.model} · ${current} → ${tier} · 이 창에서 만드는 새 세션에 적용(저장 안 됨)`);
      if (!active()) throw Error('입력이 바뀌어 자동 전송을 멈췄습니다');
      await c.paste(text);
      if (!await waitFor(next => claudeAgentViewDraftIs(next, text))) throw Error('입력칸에 요청이 그대로 돌아온 것을 확인하지 못했습니다');
      if (!active()) throw Error('입력이 바뀌어 자동 전송을 멈췄습니다');
      await c.write('\r');
    } catch (error) {
      this.#failedDraft = text;
      const reason = error instanceof Error ? error.message : String(error);
      const back = await this.#agentViewRestore(text).catch(() => false);
      const level = changed ? `새 세션 단계는 ${tier}(으)로 바꿨지만`
        : modelChanged ? `새 세션 모델은 ${modelChoice!.model}(으)로 바꿨지만 단계를 바꾸지 못해` : '새 세션 단계를 바꾸지 못해';
      // Never sent on the person's behalf: what happened to the level is uncertain, so the person decides.
      if (back) c.notice(`Agent View ${level} 요청을 보내지 않았습니다 (${reason}). 요청은 입력칸에 그대로 있습니다 — 확인한 뒤 Enter를 눌러 주세요.`);
      else c.notice(`Agent View 자동 변경이 중단됐습니다 (${reason}). 입력칸에 보존할 요청: ${text}`);
    }
  }

  /**
   * After a stopped change, the person's request goes back into the dispatch composer: the `/effort` box is closed with
   * one Escape (only while it is on screen — on Agent View itself Escape quits), our own `/effort` is cleared, and the
   * request is pasted into an empty composer. Anything else on the composer is the person's and is left alone.
   */
  async #agentViewRestore(text: string): Promise<boolean> {
    const c = this.control;
    const sleep = c.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const waitFor = async (ok: (next: EffortFrame | null) => boolean, reads = 40) => {
      for (let i = 0; i < reads; i++) {
        const next = await c.read();
        if (ok(next)) return next;
        await sleep(25);
      }
      return null;
    };
    let frame = await c.read();
    if ((claudeAgentViewEffortBox(frame) || claudeAgentViewModelBox(frame)) && claudeAgentViewShown(frame)) {
      if (c.escape) await c.escape(); else await c.write('\x1b');
      frame = await waitFor(next => !claudeAgentViewEffortBox(next) && !claudeAgentViewModelBox(next));
      if (!frame) return false;
    }
    if (!claudeAgentViewShown(frame)) return false;
    if (claudeAgentViewDraftIs(frame, text)) return true;
    const typed = claudeAgentViewTypedCommand(frame);
    if (typed && ('/effort'.startsWith(typed) || '/model'.startsWith(typed))) {
      await c.write('\x15');
      frame = await waitFor(claudeAgentViewComposerEmpty);
    }
    if (!claudeAgentViewComposerEmpty(frame)) return false;
    await c.paste(text);
    return !!await waitFor(next => claudeAgentViewDraftIs(next, text));
  }

  async enter(): Promise<void> {
    const c = this.control;
    const frame = await c.read();
    // Agent View (`claude agents`): its own dispatch composer and its own `/effort` box, never a session's keys.
    if (c.agent === 'claude' && claudeAgentViewShown(frame)) return this.#agentViewEnter(frame!);
    const draft = c.agent === 'codex' ? externalCodexDraft(frame) : null;
    const held = c.agent === 'claude' ? externalClaudeDraft(frame) : null;
    const parked = c.agent === 'hermes' ? externalHermesClassicDraft(frame) : null;
    const hermesBusy = c.agent === 'hermes' && !parked ? externalHermesBusyDraft(frame) : null;
    const single = draft || held || parked || hermesBusy !== null ? null : externalCliPrompt(frame, c.agent);
    // Read to judge only: agy and Hermes's TUI have no stash, so nothing can be changed under such a request.
    const several = draft || held || parked || single !== null ? null : externalMultilineDraft(frame, c.agent);
    // One line the composer only wrapped, proven by what the person typed: changed and typed back like a short one.
    const wrapped = several === null ? null : externalSoftWrappedDraft(frame, c.agent, c.typed?.() ?? null);
    const judgedOnly = wrapped === null ? several : null;
    const text = draft?.text ?? held?.text ?? parked?.text ?? hermesBusy ?? single ?? wrapped ?? judgedOnly;
    if (text === this.#failedDraft) {this.#failedDraft=null; await c.write('\r'); return;}
    if (c.mode() === 'off' || !text || workroomEffortInputIsManual(c.agent,text)) {await c.write('\r'); return;}
    const decision = classifyWorkroomEffort(text);
    // Over a held Claude draft the level is read from the rows above it: the draft's own words are not a level.
    const screen = frame && cliInfoFromScreen(c.agent, held?.above(frame) ?? parked?.above(frame) ?? frame.rows);
    const shown = screen?.effort;
    if (shown) {this.#seen = shown; this.#barStale = true;}
    else if (frame) this.#readHermesBar(frame.rows, true);
    // The bar's level counts only until a receipt, a classic `/status` or our own change says otherwise.
    const current = shown || this.#seen || (this.#barStale ? undefined : this.#barEffort);
    // Hermes's classic REPL shows its level only in a `/reasoning` receipt, never at start, and its TUI's status bar leaves
    // medium and an unset level out: an unknown level is set once, and its own receipt is the proof
    // (src/workroomEffortRuntime.ts). Others go on unchanged without a level to start from.
    const unknownHermes = !current && c.agent === 'hermes';
    if (!decision || !current && !unknownHermes || current && !['none','minimal','low','medium','high','xhigh','max','ultra'].includes(current)) {
      if (decision && c.mode() === 'auto') c.status?.(`에포트 자동 · 현재 단계를 화면에서 확인하지 못해 그대로 보냈습니다 (요청 판정 ${decision.tier})`);
      await c.write('\r'); return;
    }
    const model = screen?.model ?? this.#seenModel;
    let modelAuto = false;
    try {modelAuto = !!c.modelAuto?.();} catch {/* unreadable: the model is left alone */}
    const modelChoice = !modelAuto ? null : c.agent === 'claude' && c.claudeSessionPicker && current && ['low','medium','high'].includes(current)
      ? automaticClaudeWorkroomModel(model,decision.tier)
      : c.agent === 'hermes' && c.hermesSessionModelEffort && model
        ? c.hermesModelForEffort?.(model,decision.tier)
        : c.agent === 'agy' && c.agySettings && model && current && ['low','medium','high'].includes(current)
          ? automaticAgyWorkroomModel(model,decision.tier)
          // Codex: only over a draft its own Ctrl+U clears and a paste puts back exactly (`codexDraftMovable`).
          : c.agent === 'codex' && c.codexDefaultKeys && draft && codexDraftMovable(frame, draft.text) && model && current
            && ['low','medium','high'].includes(current) ? c.codexModelForEffort?.(model,decision.tier) ?? null : null;
    if (!modelChoice && current === decision.tier) {
      if (c.mode() === 'auto') c.status?.(`에포트 자동 · ${decision.tier} 유지`);
      await c.write('\r'); return;
    }
    if (!c.allowed(model,decision.tier)) {
      if (c.mode() === 'auto') c.status?.(`에포트 자동 · 이 모델·설정에서는 ${decision.tier}(으)로 바꿀 수 없어 ${current ?? '현재 단계'} 그대로 보냈습니다`);
      await c.write('\r'); return;
    }
    /**
     * Why 「모델 자동」 left the model as it was when it had a model to move to (null: it moved, or had none to move to). Said
     * once, in the one notice of this request: before 2026-12-13 a model left by the gate or by the picker was silent, and
     * the person saw only 「high → low」 on a model 「모델 자동」 should have changed (live, Claude 2.1.346).
     */
    let modelLeft: string | null = null;
    const modelPicker = c.agent === 'claude' ? 'Claude의 /model 선택창' : c.agent === 'codex' ? 'Codex의 /model 선택창' : c.agent === 'agy' ? 'Antigravity의 모델 선택창' : 'Hermes의 /model';
    const leftWhy = () => modelLeft && modelChoice ? `${model} 그대로 (${modelChoice.model} 전환 안 됨: ${modelLeft})` : null;
    const leftNote = () => leftWhy() ? ` · 모델은 ${leftWhy()}` : '';
    const reportChange = () => c.notice(`에포트 자동 조절 · ${model ?? this.#barModel ?? c.agent} · ${current ?? '이전 강도 미확인'} → ${decision.tier} · 이 세션에 적용됨${leftNote()}`);
    /** The effort was not moved either (already at the tier, or the request came back under a closed picker). */
    const reportModelLeft = (level: string | undefined) => {
      if (leftWhy()) c.notice(`모델 자동 · ${leftWhy()} · 에포트 ${level ?? '현재 단계'} 그대로`);
    };
    if (c.mode() === 'recommend') {c.notice(`권장 에포트: ${decision.tier}${current ? ` · 현재 ${current}` : ''}`); await c.write('\r'); return;}
    const unchanged = (why: string) => c.status?.(`에포트 자동 · ${why} ${current ?? '현재 단계'} 그대로 보냈습니다 (요청 판정 ${decision.tier})${leftNote()}`);
    if (judgedOnly !== null) {unchanged('여러 줄 요청은 바꿀 수 없어'); await c.write('\r'); return;}
    // Ctrl+S on an empty composer opens a list instead of giving one draft back when another is already parked.
    if (parked?.parked) {unchanged('Hermes 보관함(Ctrl+S)에 다른 요청이 있어'); await c.write('\r'); return;}
    // A turn is running: Enter is Claude's own queue. Nothing is cleared, stashed or typed — the request goes out once, as it is.
    if (c.agent === 'claude' && claudeTurnRunning(frame)) {unchanged('응답이 진행 중이라'); await c.write('\r'); return;}
    // Hermes 1.0 says so in its own prompt (`☤ ❯ `): its busy input handling takes the request, and no key is pressed for it.
    if (hermesBusy !== null) {unchanged('응답이 진행 중이라'); await c.write('\r'); return;}
    /**
     * The control left Claude exactly as it was (see `adjust`). Then the request goes out once, unchanged, with a sign —
     * before 2026-12-01 it was put back and the Enter dropped, so the person had to press it a second time.
     */
    let untouched = false;
    const adjust = async (claudeDraftBack?:EffortRuntimeControl['claudeDraftBack']) => {
      const input:EffortRuntimeControl = {...c,level:decision.tier,current,claudeDraftBack,active:()=>c.active()&&c.mode()==='auto',
        refusal:this.#refusal,refused:refusal=>{this.#refusal=refusal;}};
      if (c.agent === 'claude') {
        // Claude's own screen says whether a turn runs. A second of PTY silence (the Workroom's rule) is never reached
        // where a background task, a timer or a status line keeps repainting, and it cost every request a second.
        let last: EffortFrame | null = null;
        input.read = async () => last = await c.read();
        input.idle = () => !!last && !claudeTurnRunning(last);
      } else if (parked) {
        // Hermes draws its parked-draft hint only while no turn runs, and the caller saw it before this: from then on the
        // composer under its status bar (our own command in it included) is enough. Its one-second clock never lets the
        // PTY fall quiet for a second.
        let last: EffortFrame | null = null;
        input.read = async () => last = await c.read();
        input.idle = () => !!last && (hermesClassicStash(last) !== null || hermesClassicComposerVisible(last));
      }
      if(modelChoice&&model){
        const sleep=c.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
        // The alternate Hermes TUI has its own ready line. Classic Hermes (and agy) need a quiet frame before any settings
        // input. Claude is ready by its own screen, as for its effort change below: no turn running, the composer empty
        // and its 「● level · /effort」 mark drawn. A second of PTY silence was the gate here too, with 1.2 s to reach it:
        // every measured run needed 13 of its 16 tries, and one repaint by Claude in that window left the model without a
        // word while only the effort changed (live 2.1.346, 2026-12-13: Opus 5.5 kept for a low request; reproduced by a
        // terminal resize 0.4 s after Enter).
        const ready=async()=>{
          if(c.agent!=='claude')return c.idle();
          await input.read();
          return input.idle()&&claudeModelReady(lastRead);
        };
        let lastRead:EffortFrame|null=null;
        if(c.agent==='claude'){const read=input.read;input.read=async()=>lastRead=await read();}
        let ok=!!(c.agent==='hermes'&&frame?.alternate);
        for(let attempt=0;!ok&&attempt<(c.agent==='claude'?40:16)&&input.active();attempt++){ok=await ready();if(!ok)await sleep(c.agent==='claude'?50:75);}
        if(!ok)modelLeft=c.agent==='claude'?'Claude 화면이 준비되지 않음':'CLI 화면이 조용해지지 않음';
        if(input.active()&&ok){
          let observed:EffortFrame|null=null;
          const pair=await configureWorkroomModel({...input,timeoutMs:4500,
            // Opening a picker redraws the PTY. While the input host holds Enter, use its Claude busy marker
            // after the first quiet frame so the redraw of our own /model command does not block the commit.
            read:async()=>observed=await input.read(),
            idle:()=>!!observed&&(c.agent==='claude'
              ?!observed.rows.some(row=>/esc to interrupt/i.test(row))
              :c.agent==='agy'?observed.rows.some(row=>/^\s*\? for shortcuts\b/.test(row))
              // Our own CLI commands redraw the classic Hermes footer. The exact command, active input and composer
              // still have to match, and /status reports an idle agent on the same session before and after mutation.
              :c.idle()||hermesClassicComposerVisible(observed)),
          },modelChoice,{expectedModel:model});
          if(typeof pair!=='string'){
            this.#seen=pair.effort;this.#seenModel=pair.model;this.#barStale=true;
            c.notice(`모델·에포트 자동 조절 · ${pair.previousModel} / ${pair.previousEffort} → ${pair.model} / ${pair.effort} · 이 세션의 다음 요청부터${pair.cacheReread?' · 대화 기록을 새 모델로 한 번 다시 읽습니다':''}`);
            return true;
          }
          modelLeft=pair==='unsupported'?`${modelPicker}을 확인하지 못함`:`${modelPicker}에서 이 세션 전용으로 고르지 못함`;
          if(pair==='unchanged'&&claudeDraftBack){
            const restored=await input.read();
            // Claude gave the stashed request back when its picker closed: the effort cannot be typed under it now.
            if(restored&&claudeDraftBack(restored)){reportModelLeft(current);return true;}
          }
        }
      }
      // A cancelled or unsupported model picker leaves its original configuration.
      if(current===decision.tier){reportModelLeft(current);return true;}
      let r: Awaited<ReturnType<typeof changeWorkroomEffort>>;
      try {r=await changeWorkroomEffort({...input,timeoutMs:2000});}
      catch (error) {
        // Not ready: thrown before anything was typed for the control.
        if ((c.agent === 'claude' || parked) && error instanceof WorkroomEffortNotReadyError) {untouched = true; return false;}
        throw error;
      }
      // 'unsupported' typed nothing; 'unchanged' is a cancel the screen proved (the level as before, the composer back).
      if(r!=='applied'){untouched = c.agent === 'claude' || !!parked; return false;}
      this.#seen=decision.tier;this.#barStale=true;reportChange();
      return true;
    };
    if (draft) {
      try {
        let codexDraft = draft;
        if (modelChoice && model) {
          if (await this.#codexSibling(draft, text, modelChoice, model, decision.tier, current)) return;
          modelLeft = `${modelPicker}에서 이 세션 전용으로 고르지 못함`;
          // Not switched, the draft typed back exactly: the effort shortcut works on it as before.
          const again = externalCodexDraft(await c.read());
          if (!again || again.text !== text) throw Error(`Codex 입력칸을 확인하지 못해 요청을 전송하지 않았습니다. 입력칸에 보존할 요청: ${text}`);
          codexDraft = again;
          if (current === decision.tier) {reportModelLeft(current); await c.write('\r'); return;}
        }
        if (!c.active() || !codexDraft.stable(await c.read())) throw Error('Codex 입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인하세요.');
        const changed = await changeWorkroomEffort({...c,level:decision.tier,current,timeoutMs:2000,
          codexComposerStable: next => codexDraft.stable(next),active:() => c.active() && c.mode() === 'auto'});
        if (changed === 'applied') {this.#seen = decision.tier;this.#barStale = true;reportChange();}
        if (changed !== 'applied' || !c.active() || !codexDraft.stable(await c.read())) throw Error('Codex 자동 변경을 확인하지 못해 요청을 전송하지 않았습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
        await c.write('\r');
      } catch (error) {this.#failedDraft=text;c.notice(error instanceof Error ? error.message : String(error));}
      return;
    }
    if (held) {
      const sleep = c.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
      let stashed = false;
      try {
        // Ctrl+S switches views in Agent View (`claude agents`): never pressed unless this frame is a session's own screen.
        const before = await c.read();
        if (!c.active() || !held.stable(before) || claudeAgentViewShown(before)) {await c.write('\r'); return;}
        await c.write('\x13'); // Ctrl+S: Claude's own stash. It keeps the text, the cursor and any pasted content.
        let empty = false;
        for (let i = 0; i < 20 && !empty; i++) {
          empty = effortComposerEmpty(await c.read(), c.agent);
          if (!empty) await sleep(25);
        }
        if (!empty) {
          // The key can be rebound or unbound (keybindings.json): with the draft exactly as it was, nothing was moved.
          if (held.stable(await c.read())) {await c.write('\r'); return;}
          throw Error('CLI 입력칸 상태를 확인하지 못했습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
        }
        stashed = true;
        let confirmed=false, failure: unknown;
        try {confirmed=await adjust(next=>held.above(next));}
        catch (error) {failure = error ?? Error('이 CLI의 세션 전용 에포트 제어를 확인하지 못했습니다.');}
        // The draft comes back first, whatever the slider did. Claude gives it back by itself when a slash command
        // closes; where none ran (nothing to change, a refusal, an early stop) the key is pressed — once, and only on a
        // composer seen empty for a while: with the draft already back the same key would stash it again.
        let back = false, pressed = false, emptyReads = 0;
        for (let i = 0; i < 100 && !back; i++) {
          const now = await c.read();
          back = held.stable(now);
          if (back) break;
          emptyReads = effortComposerEmpty(now, c.agent) ? emptyReads + 1 : 0;
          if (!pressed && emptyReads >= 24 && !claudeAgentViewShown(now)) {await c.write('\x13'); pressed = true;}
          await sleep(25);
        }
        if (!back) throw Error('보관한 요청이 입력칸에 돌아온 것을 확인하지 못했습니다. 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.');
        stashed = false;
        if (failure) throw failure;
        if (!confirmed && !untouched) throw Error('이 CLI의 세션 전용 에포트 제어를 확인하지 못했습니다.');
        if (!c.active()) throw Error('입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
        if (!confirmed) unchanged('단계를 바꾸지 못해');
        await c.write('\r');
      } catch (error) {
        this.#failedDraft = text;
        if (stashed) c.notice('자동 변경이 중단됐습니다. 요청은 Claude가 보관하고 있습니다 — 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.');
        c.notice(error instanceof Error ? error.message : String(error));
        // The intercepted Enter is never replayed after an uncertain native write.
      }
      return;
    }
    if (parked) {
      const sleep = c.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
      let stashed = false;
      /** Waits for the parked draft to stand in the composer again, exactly as it was. */
      const backAgain = async (reads: number) => {
        for (let i = 0; i < reads; i++) {
          if (parked.stable(await c.read())) return true;
          await sleep(25);
        }
        return false;
      };
      /**
       * Hermes reads an Enter that comes within 50 ms of a change to the composer as a line break inside a paste, not a
       * send (`_RAPID_INPUT_ENTER_WINDOW_S`, hermes_cli/cli_tui_mixin.py). Measured 2026-12-01: an Enter 27 ms after the
       * draft came back added a new line under it and nothing went out. So the draft has to stand still first.
       */
      const hermesSettled = async () => {
        await sleep(250);
        if (!parked.stable(await c.read())) throw Error('입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
      };
      try {
        if (!c.active() || !parked.stable(await c.read())) {await c.write('\r'); return;}
        await c.write('\x13'); // Ctrl+S: Hermes's own stash. It keeps the text and any attached image.
        let state: 'one' | 'many' | null = null;
        for (let i = 0; i < 120 && !state; i++) {
          const now = await c.read();
          state = hermesClassicStash(now);
          // The key did nothing (rebound, or a modal took it): with the draft as it was, nothing was moved.
          if (!state && i >= 20 && parked.stable(now)) {unchanged('입력칸을 보관하지 못해'); await c.write('\r'); return;}
          if (!state) await sleep(25);
        }
        // Another draft was parked after all (the bar cut short before its 「📌」): Ctrl+S now opens Hermes's list, and
        // nothing is pressed blind in a list this code has not measured. This request is the newest in it — said once,
        // without the single-draft 「Ctrl+S gives it back」 notice, which is not true of a list.
        if (state === 'many') throw Error('자동 변경이 중단됐습니다. 요청은 Hermes 보관함 목록의 맨 위에 있습니다 — 빈 입력칸에서 Ctrl+S로 목록을 열고 Enter를 누르면 돌아옵니다.');
        stashed = true;
        if (state !== 'one') {
          // Parked, but no idle hint: a turn runs. One Ctrl+S gives the single draft back; then the request goes out
          // once, as typed — Hermes's own busy input handling takes it. Only on its busy placeholder, read now: an
          // approval or a question raised meanwhile (Hermes blanks the composer for it), a command still running, or a
          // first Ctrl+S never seen to land is not pressed into — the draft stays parked and the notice says where.
          if (!hermesClassicBusy(await c.read())) throw Error('Hermes 화면을 확인하지 못해 키를 더 누르지 않았습니다.');
          await c.write('\x13');
          if (!await backAgain(80)) throw Error('보관한 요청이 입력칸에 돌아온 것을 확인하지 못했습니다. 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.');
          stashed = false;
          await hermesSettled();
          unchanged('응답이 진행 중이라');
          await c.write('\r'); return;
        }
        let confirmed = false, failure: unknown;
        try {confirmed = await adjust();}
        catch (error) {failure = error ?? Error('이 CLI의 세션 전용 에포트 제어를 확인하지 못했습니다.');}
        // The draft comes back first, whatever `/reasoning` did — and only onto the empty, idle composer that shows this
        // single parked draft: anywhere else the same key would park something else.
        let back = false, pressed = false;
        for (let i = 0; i < 160 && !back; i++) {
          const now = await c.read();
          back = parked.stable(now);
          if (back) break;
          if (!pressed && hermesClassicStash(now) === 'one') {await c.write('\x13'); pressed = true;}
          await sleep(25);
        }
        if (!back) throw Error('보관한 요청이 입력칸에 돌아온 것을 확인하지 못했습니다. 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.');
        stashed = false;
        if (failure) throw failure;
        if (!confirmed && !untouched) throw Error('이 CLI의 세션 전용 에포트 제어를 확인하지 못했습니다.');
        await hermesSettled();
        if (!c.active()) throw Error('입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
        if (!confirmed) unchanged('단계를 바꾸지 못해');
        await c.write('\r');
      } catch (error) {
        this.#failedDraft = text;
        if (stashed) c.notice('자동 변경이 중단됐습니다. 요청은 Hermes가 보관하고 있습니다 — 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.');
        c.notice(error instanceof Error ? error.message : String(error));
        // The intercepted Enter is never replayed after an uncertain native write.
      }
      return;
    }
    // A wrapped request is read back by the same proof: the text it is, word-wrapped at the composer's width.
    const readSingle = (next: EffortFrame | null) => externalCliPrompt(next, c.agent) ?? (wrapped !== null ? externalSoftWrappedDraft(next, c.agent, text) : null);
    let cleared = false, clearSent = false;
    try {
      if (!c.active()) {await c.write('\r'); return;}
      const latest = await c.read();
      if (readSingle(latest) !== text) {await c.write('\r'); return;}
      await c.write('\x15'); // Ctrl-U, only at the verified end of a complete single line.
      clearSent = true;
      // Classic Hermes can display the cleared composer on its next one-second clock redraw.
      const clearReads = c.agent === 'hermes' ? 60 : 20;
      for (let i = 0; i < clearReads && c.active(); i++) {
        if (effortComposerEmpty(await c.read(), c.agent)) {cleared = true; break;}
        await (c.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(25);
      }
      if (!cleared) throw Error('CLI 입력칸 비우기를 확인하지 못했습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
      const adjusted = await adjust();
      if (!adjusted && !untouched) throw Error('이 CLI의 세션 전용 에포트 제어를 확인하지 못했습니다.');
      await c.paste(text);
      cleared = false;
      // Claude 2.1.330 redraws a paste later than the paste's own wait: one read too soon found the composer still empty
      // and held a request whose text was already back (live, 2026-11-23). Wait for exactly that text, never another.
      let back = false;
      for (let i = 0; i < 40 && c.active(); i++) {
        if (readSingle(await c.read()) === text) {back = true; break;}
        await (c.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(25);
      }
      if (back && c.agent === 'hermes') {
        // Within 50 ms of a change Hermes's classic REPL reads Enter as a line break (see the parked path above).
        await (c.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(250);
        back = readSingle(await c.read()) === text;
      }
      if (!back || !c.active()) throw Error('입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
      if (!adjusted) unchanged('단계를 바꾸지 못해');
      await c.write('\r');
    } catch (error) {
      this.#failedDraft = text;
      if (cleared) {
        // Restore only to an empty composer; never confirm an unknown picker or approval.
        if (effortComposerEmpty(await c.read(), c.agent)) await c.paste(text);
        else c.notice('자동 변경이 중단됐습니다. 입력칸에 보존할 요청: ' + text);
      } else if (clearSent) {
        // Ctrl-U went out but an empty composer was never proven: the request may be gone from it. Say it in full.
        c.notice('자동 변경이 중단됐습니다. 입력칸에 보존할 요청: ' + text);
      }
      c.notice(error instanceof Error ? error.message : String(error));
      // The intercepted Enter is never replayed after an uncertain native write.
    }
  }
}

export const externalCliEffortAgent = (value: string): value is AiTerminalAgent => ['codex','claude','hermes','agy'].includes(value);
