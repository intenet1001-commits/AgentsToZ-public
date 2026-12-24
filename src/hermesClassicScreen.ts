/**
 * Hermes's classic CLI (`hermes chat --cli`, prompt_toolkit on the normal screen — the form every Workroom start with an
 * effort level uses), read around one composer. Two layouts exist, and every reader here takes both:
 *
 * - `status-above` — Hermes 0.20.5 (measured 2026-11-04) and 1.0.x with `display.cli_layout: classic`: its status bar
 *   ` ⚕ <model> │ ctx -- │ 0s`, a rule, `❯ ` + the draft, a rule. 1.0.x joins the bar's fields with 「 │ 」 from 76 columns
 *   and with 「 · 」 below that (hermes_cli/cli_status_bar_mixin.py).
 * - `status-below` — Hermes 1.0.x's default 「modern」 layout (installed 1.0.7, real PTY 2026-12-21,
 *   tests/fixtures/hermes-107-screens.ts): a top rule, `❯ ` + the draft, a rule, then — under any completion rows — its
 *   footer ` ☤ <model> · ctx -- · …` (after a turn ` ☤ <model> · 46.3K/1M · …`), the last row it draws. The top rule is bare
 *   before the first turn, ends with the session's title after it (「──── Count from 1 to 40 ─」), and starts with the live
 *   turn status while one runs (「── ⠦ Working… · 0s ──…」; hermes_cli/cli_modern_layout.py `top_rule_fragments`).
 *
 * The prompt itself says Hermes's state (hermes_cli/cli_tui_mixin.py `_get_tui_prompt_fragments`): `❯ ` idle, `☤ ❯ ` while a
 * turn runs (1.0.x, both layouts), and a glyph before it in every modal state — `⚠ ❯ ` approval or confirm, `? ❯ ` question,
 * `✎ ❯ ` free answer, `🔐 ❯ ` password, `🔑 ❯ ` secret, `⚙ ❯ ` connecting, a spinner frame while a command runs. Only `❯ ` is
 * ever an idle composer. 0.20.5 drew `❯ ` while busy too, with its 「msg=interrupt · /queue …」 placeholder.
 */
export type HermesClassicLayout = 'status-above' | 'status-below';
export type HermesClassicPrompt = 'idle' | 'busy' | 'modal';
export interface HermesClassicComposer {
  layout: HermesClassicLayout;
  prompt: HermesClassicPrompt;
  /** Cells the prompt takes before the draft: 2 for `❯ `, 4 for `☤ ❯ `. */
  promptWidth: number;
  /** The rule above the composer: bare, carrying the session title, or carrying a running turn's status. */
  top: 'plain' | 'titled' | 'busy';
  /** The row of the status bar (above) or of the footer (below). */
  bar: number;
  /** The rule that closes the composer. */
  end: number;
}

export const hermesClassicRule = (row: string | undefined) => /^\s*[─━]{5,}\s*$/.test(row ?? '');
/** The status bar or footer: ` ⚕|☤ <model>` and then a field separator or nothing (a narrow bar with only the model). */
const HERMES_BAR = /^\s*[⚕☤]\s+[^\s❯]+(?:\s+[│|·](?:\s|$)|\s*$)/;
export const hermesClassicBar = (row: string | undefined) => HERMES_BAR.test(row ?? '');
/**
 * `❯ `, `☤ ❯ ` or a modal glyph and `❯ `, at column 0. The blank after `❯` may be missing on the screen: its Unicode 6 widths
 * count the footer's 「📌」 as one cell where Hermes counts two, and the redraw after Ctrl+S lands one column left (real PTY).
 */
const PROMPT = /^(?:(\S{1,2}) )?❯/;

function topRule(row: string | undefined): HermesClassicComposer['top'] | null {
  const line = (row ?? '').trimEnd();
  if (/^\s*[─━]{5,}$/.test(line)) return 'plain';
  if (/^[─━]{3,} \S(?:.*\S)? [─━]$/.test(line)) return 'titled';
  // 「── ⠦ Working… · 0s ───── title ─」; the screen may draw 「──⠦⠇ (≋) preparing… ──」 while the spinner moves.
  if (/^[─━]{1,2} ?[^\s─━].*[─━]$/.test(line)) return 'busy';
  return null;
}

/**
 * The classic composer whose first row is `start`, in either layout, or null. Its rows run to the first full rule below
 * (24 at most); `prompt` is read from the first row.
 */
export function hermesClassicComposerAt(rows: readonly string[], start: number): HermesClassicComposer | null {
  const first = PROMPT.exec(rows[start] ?? '');
  if (!first || start < 1) return null;
  const glyph = first[1];
  const prompt: HermesClassicPrompt = glyph === undefined ? 'idle' : glyph === '☤' ? 'busy' : 'modal';
  let end = start + 1;
  while (end < rows.length && end - start < 24 && !hermesClassicRule(rows[end])) end++;
  if (!hermesClassicRule(rows[end])) return null;
  const promptWidth = glyph === undefined ? 2 : 4;
  if (hermesClassicRule(rows[start - 1]) && hermesClassicBar(rows[start - 2]))
    return {layout: 'status-above', prompt, promptWidth, top: 'plain', bar: start - 2, end};
  const top = topRule(rows[start - 1]);
  if (!top) return null;
  // The footer is the last row Hermes draws: completion rows may stand between it and the rule, nothing after it.
  for (let bar = end + 1; bar < rows.length && bar - end <= 12; bar++) {
    if (hermesClassicRule(rows[bar])) return null;
    if (!hermesClassicBar(rows[bar])) continue;
    return rows.slice(bar + 1).every(row => !row.trim()) ? {layout: 'status-below', prompt, promptWidth, top, bar, end} : null;
  }
  return null;
}

/** The one-row composer under the cursor (its own row, the closing rule right below it). */
export function hermesClassicComposerOnCursor(frame: {rows: readonly string[]; cursorRow: number; alternate: boolean}): HermesClassicComposer | null {
  if (frame.alternate) return null;
  const found = hermesClassicComposerAt(frame.rows, frame.cursorRow);
  return found && found.end === frame.cursorRow + 1 ? found : null;
}

/**
 * Hermes 1.0.x shows a running turn in its prompt: `☤ ❯ ` (the busy placeholder, or what a person types meanwhile) over the
 * closing rule, in either layout. Rows only: the newest composer on screen decides.
 */
export function hermesClassicTurnRunning(rows: readonly string[]): boolean {
  for (let row = rows.length - 1; row >= 1; row--) {
    if (!PROMPT.test(rows[row]!)) continue;
    const found = hermesClassicComposerAt(rows, row);
    if (found) return found.prompt === 'busy';
  }
  return false;
}
