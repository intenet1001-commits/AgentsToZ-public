import {stringWidth} from 'bun';

/**
 * Claude's Agent View (`claude agents`, what 「Claude 실행」 opens after `claude --bg` on macOS), read from the screen only.
 *
 * Measured on Claude Code 2.1.346 (2026-12-12, isolated tmux, 110×40, a scratch folder). Agent View draws on the alternate
 * screen:
 * - its header, under 「Claude Code v2.1.346」: 「▝▜██████▀  New sessions: Opus 5.5 · high effort · ~/…/proj」 — the model
 *   and level the NEXT dispatched session gets. The level belongs to this window only (`/effort` there says
 *   「for new sessions from this window (not saved)」), and a dispatched session's transcript carries it (`"effort":"low"`);
 * - the dispatch composer between two plain rules: 「❯ describe a task for a new session」 — 「❯」 + a PLAIN space (the
 *   session composer uses a no-break space), the placeholder grey (SGR 38;5;102), not dim, the cursor right after 「❯ 」;
 *   a typed request leaves the cursor at its end (「❯ fix the readme typo」, cursor 21); a wrapped one continues at column 0
 *   and Ctrl+U clears only part of it; a pasted block reads 「❯ [Pasted text #1 +3 lines]」;
 * - under the lower rule one footer row: 「? for shortcuts」, 「enter to create · esc twice to clear · ctrl+f to find」,
 *   「enter to open · space to reply · ctrl+x to remove · ? for shortcuts」, or a receipt
 *   「Effort set to low for new sessions from this window (not saved)」;
 * - list rows also start with 「❯ 」 (the selected session: 「❯ ✽ ok reply      Replied with …」), but never between rules;
 * - 「space to reply」 opens a boxed composer 「│ ❯ reply」 for an EXISTING session — not the dispatch composer;
 * - `/effort` + Enter opens a box (cursor hidden): 「│ Effort」 / 「│ for new sessions from this window · not saved」 /
 *   「│   low」 「│   medium」 「│ ❯ high」 「│   xhigh」 「│   max」 「│   default · Reset to configured default」 /
 *   「│ ↑/↓ to navigate · enter to select · esc to close」. Up at the top does not wrap.
 * - ⚠️ Ctrl+S here SWITCHES VIEWS (`?`: 「ctrl+s to switch views」) — it is not the draft stash of a Claude session.
 * Opening a session (Enter on the empty composer) shows the normal session screen in the same process: its banner
 * 「Opus 5.5 with low effort · Claude Ultra」, no 「New sessions:」 header, and an upper rule that carries the session's
 * name (「──…── ok reply ─」).
 */

export const CLAUDE_AGENT_VIEW_PLACEHOLDER = 'describe a task for a new session';
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ClaudeAgentViewLevel = typeof LEVELS[number];

type Frame = {rows: readonly string[]; cursorRow: number; cursorCol: number; alternate: boolean};

/** A plain composer rule. */
const plainRule = (row: string | undefined) => /^[─━]{8,}$/.test((row ?? '').trimEnd());

/**
 * A Claude composer rule: plain, or carrying the session's name at its right end as Claude 2.1.346 draws it over a session
 * opened from Agent View (「──…── ok reply ─」). A name has no rule characters of its own.
 */
export const claudeComposerRule = (row: string | undefined): boolean =>
  /^[─━]{8,}(?: [^─━\s](?:[^─━]*[^─━\s])? [─━]{1,4})?$/.test((row ?? '').trimEnd());

/** The header's model and level, from the top rows only: a transcript line quoting it is not a header. */
export function claudeAgentViewHeader(rows: readonly string[]): {model: string; effort: ClaudeAgentViewLevel | null} | null {
  for (const row of rows.slice(0, 8)) {
    const header = /^[\s▝▜█▀▐▛▌▘]*New sessions:\s+(.*)$/.exec(row);
    if (!header) continue;
    const parts = header[1]!.split(' · ').map(part => part.trim());
    const model = parts[0] ?? '';
    const level = /^(low|medium|high|xhigh|max) effort$/.exec(parts[1] ?? '')?.[1] as ClaudeAgentViewLevel | undefined;
    return model ? {model, effort: level ?? null} : null;
  }
  return null;
}

/** Agent View is on screen (its header, on the alternate screen). */
export const claudeAgentViewShown = (frame: {rows: readonly string[]; alternate?: boolean} | null | undefined): boolean =>
  !!frame && frame.alternate === true && claudeAgentViewHeader(frame.rows) !== null;

export type ClaudeAgentViewComposer =
  | {kind: 'empty'; rule: number}
  /** A request typed on one row with the cursor at its end: Ctrl+U clears it and a bracketed paste puts it back exactly. */
  | {kind: 'draft'; text: string; movable: true; rule: number}
  /** A request the screen does not show in full or that Ctrl+U would not clear whole. Its rows are read to judge only. */
  | {kind: 'draft'; text: string; movable: false; why: 'pasted' | 'wrapped' | 'cursor'; rule: number};

/**
 * The dispatch composer, or null where an Enter is not a dispatch this code may size: Agent View is not on screen, the
 * cursor is elsewhere (the reply box, the `/effort` box, a list), a mention list is open at the cursor (Enter picks from
 * it), or a backslash before the cursor makes Enter a line break. `rule` is the index of its upper rule.
 */
export function claudeAgentViewComposer(frame: Frame | null | undefined): ClaudeAgentViewComposer | null {
  if (!frame || !claudeAgentViewShown(frame)) return null;
  const rows = frame.rows;
  let start = frame.cursorRow;
  while (start >= 1 && frame.cursorRow - start < 8 && !(/^❯[ \u00a0]/.test(rows[start] ?? '') && plainRule(rows[start - 1]))) start--;
  if (start < 1 || frame.cursorRow - start >= 8 || !/^❯[ \u00a0]/.test(rows[start] ?? '') || !plainRule(rows[start - 1])) return null;
  let end = start + 1;
  while (end < rows.length && end - start < 8 && !plainRule(rows[end])) end++;
  if (!plainRule(rows[end]) || frame.cursorRow >= end) return null;
  const lines = rows.slice(start, end).map(row => row.replace(/[ \u00a0]+$/, ''));
  const first = lines[0]!.slice(2), rule = start - 1;
  if (lines.length === 1 && frame.cursorRow === start && frame.cursorCol === 2 && (!first || first === CLAUDE_AGENT_VIEW_PLACEHOLDER))
    return {kind: 'empty', rule};
  // For judging only: a soft wrap drops the blank it broke at.
  const text = [first, ...lines.slice(1)].join(' ').trim();
  if (!text || text.length > 8000 || /[\x00-\x1f\x7f]/.test(text)) return null;
  const line = lines[frame.cursorRow - start] ?? '';
  const before = [...line].reduce((taken, char) => stringWidth(taken + char) <= frame.cursorCol ? taken + char : taken, '');
  if (before.endsWith('\\') || /(?:^|[\s\u00a0])@\S*$/.test(before)) return null;
  if (/\[(?:Pasted text|Image) #\d+/.test(text)) return {kind: 'draft', text, movable: false, why: 'pasted', rule};
  if (lines.length > 1) return {kind: 'draft', text, movable: false, why: 'wrapped', rule};
  if (frame.cursorRow !== start || frame.cursorCol !== stringWidth('❯ ' + first)) return {kind: 'draft', text, movable: false, why: 'cursor', rule};
  return {kind: 'draft', text: first, movable: true, rule};
}

/** The dispatch composer stands empty (its placeholder, the cursor right after 「❯ 」). */
export const claudeAgentViewComposerEmpty = (frame: Frame | null | undefined): boolean => claudeAgentViewComposer(frame)?.kind === 'empty';

/** Exactly `text` on one row of the dispatch composer, the cursor at its end. */
export const claudeAgentViewDraftIs = (frame: Frame | null | undefined, text: string): boolean => {
  const composer = claudeAgentViewComposer(frame);
  return composer?.kind === 'draft' && composer.movable && composer.text === text;
};

/** The `/effort` box: its rows in order (「default」 for the reset row) and the one the marker is on. */
export function claudeAgentViewEffortBox(frame: {rows: readonly string[]} | null | undefined): {levels: string[]; marked: number} | null {
  if (!frame) return null;
  const rows = frame.rows;
  const title = rows.findIndex(row => /^│ Effort\s*│?$/.test(row.trimEnd()));
  if (title < 0 || !/^│ for new sessions from this window · not saved\b/.test(rows[title + 1] ?? '')) return null;
  const levels: string[] = [], marked: number[] = [];
  for (let index = title + 2; index < rows.length && index - title < 14; index++) {
    const row = rows[index]!;
    if (/^│ ↑\/↓ to navigate · enter to select · esc to close\b/.test(row)) {
      return marked.length === 1 && levels.length ? {levels, marked: marked[0]!} : null;
    }
    const item = /^│ ([❯ ]) (low|medium|high|xhigh|max|default)\b/.exec(row);
    if (item) {if (item[1] === '❯') marked.push(levels.length); levels.push(item[2]!);}
  }
  return null;
}

/**
 * Agent View's own `/model` box (Claude Code 2.1.346, real run 2026-12-13, isolated tmux 110×40): 「│ Model」 /
 * 「│ for new sessions from this window · not saved」 / 「│ ❯ opus · For complex work and everyday tasks」 「│   fable · …」
 * 「│   sonnet · Most efficient for simpler tasks」 「│   haiku · …」 then full model IDs and 「│   ↓ 7 more」 /
 * 「│ ↑/↓ to navigate · enter to select · esc to close」. The marker opens on the model new sessions get now; Enter on a row
 * sets it for this window only (「Model set to sonnet for new sessions from this window (not saved)」, ~/.claude/settings.json
 * unchanged) and puts the header's level back to that model's default (Opus → high, Sonnet → medium). Returns the rows'
 * names (the text before 「 · 」) as drawn and the one the marker is on.
 */
export function claudeAgentViewModelBox(frame: {rows: readonly string[]} | null | undefined): {names: string[]; marked: number} | null {
  if (!frame) return null;
  const rows = frame.rows;
  const title = rows.findIndex(row => /^│ Model\s*│?$/.test(row.trimEnd()));
  if (title < 0 || !/^│ for new sessions from this window · not saved\b/.test(rows[title + 1] ?? '')) return null;
  const names: string[] = [], marked: number[] = [];
  for (let index = title + 2; index < rows.length && index - title < 20; index++) {
    const row = rows[index]!;
    if (/^│ ↑\/↓ to navigate · enter to select · esc to close\b/.test(row)) {
      return marked.length === 1 && names.length ? {names, marked: marked[0]!} : null;
    }
    const item = /^│ ([❯ ]) ([a-z0-9][a-z0-9.-]*) · /.exec(row);
    if (item) {if (item[1] === '❯') marked.push(names.length); names.push(item[2]!);}
  }
  return null;
}

/**
 * `/model` is typed and the slash menu marks Agent View's own `/model` — 「❯ /model   model · Set model for new sessions from
 * this window (not saved)」. The menu also lists the session's 「/model   command · Switch model (currently Opus 5.5)」,
 * whose picker can save a default: only the marked Agent View row lets Enter through.
 */
export const claudeAgentViewModelCommandListed = (frame: Frame | null | undefined): boolean =>
  claudeAgentViewTypedCommand(frame) === '/model'
  && frame!.rows.some(row => /^\s*❯\s*\/model\s+model · Set model for new sessions from this window\b/.test(row));

/**
 * The slash command typed in the dispatch composer (「❯ /eff」, the cursor at its end), or null. The slash menu may sit
 * next to it, so only the cursor's row and the rule above it are read.
 */
export function claudeAgentViewTypedCommand(frame: Frame | null | undefined): string | null {
  if (!frame || !claudeAgentViewShown(frame) || !plainRule(frame.rows[frame.cursorRow - 1])) return null;
  const typed = /^❯[ \u00a0](\/[a-z-]*)[ \u00a0]*$/.exec(frame.rows[frame.cursorRow] ?? '')?.[1];
  return typed && frame.cursorCol === 2 + typed.length ? typed : null;
}

/**
 * `/effort` is typed and the slash menu marks Agent View's own `/effort` — 「❯ /effort   command · Set effort for new
 * sessions from this window (not saved)」, not a session's — so Enter opens its box.
 */
export const claudeAgentViewEffortCommandListed = (frame: Frame | null | undefined): boolean =>
  claudeAgentViewTypedCommand(frame) === '/effort'
  && frame!.rows.some(row => /^\s*❯\s*\/effort\s+command · Set effort for new sessions from this window\b/.test(row));

/**
 * Where a host notice may go in Agent View (1-based): the blank row right above the dispatch composer's upper rule — Agent
 * View keeps one there under its list and its hint. Null when that row holds anything or no composer holds the cursor
 * (the `/effort` box, the reply box).
 */
export function claudeAgentViewNoticeRow(frame: {rows: readonly string[]; cursorRow: number; alternate?: boolean} | null | undefined): number | null {
  if (!frame || !claudeAgentViewShown(frame)) return null;
  const rows = frame.rows;
  let start = frame.cursorRow;
  while (start >= 1 && frame.cursorRow - start < 8 && !(/^❯[ \u00a0]/.test(rows[start] ?? '') && plainRule(rows[start - 1]))) start--;
  if (start < 2 || frame.cursorRow - start >= 8 || !/^❯[ \u00a0]/.test(rows[start] ?? '') || !plainRule(rows[start - 1])) return null;
  return rows[start - 2]!.trim() ? null : start - 1;
}

/**
 * A session opened from Agent View draws on the alternate screen down to the last row — its composer between
 * claudeComposerRule rules, then 「  proj[master]」 and 「  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents」 — so the
 * main-screen notice row (the last one, free under a normal session) is not free. The first footer row's right side is.
 * Returns that row's 0-based index, or null where no session composer holds the cursor (a slider, a dialog, Agent View).
 */
export function claudeSessionFooterRow(frame: {rows: readonly string[]; cursorRow: number} | null | undefined): number | null {
  if (!frame || claudeAgentViewHeader(frame.rows)) return null;
  const rows = frame.rows;
  let start = frame.cursorRow;
  while (start >= 1 && frame.cursorRow - start < 24 && !(/^❯[  ]/.test(rows[start] ?? '') && claudeComposerRule(rows[start - 1]))) start--;
  if (start < 1 || frame.cursorRow - start >= 24 || !/^❯[  ]/.test(rows[start] ?? '') || !claudeComposerRule(rows[start - 1])) return null;
  let end = start + 1;
  while (end < rows.length && end - start < 24 && !plainRule(rows[end])) end++;
  return plainRule(rows[end]) && frame.cursorRow < end && end + 1 < rows.length ? end + 1 : null;
}
