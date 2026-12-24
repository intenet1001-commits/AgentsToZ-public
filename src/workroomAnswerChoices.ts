/**
 * The Workroom answer card (ux-a, 2026-12-01): when a session waits for an answer, the CLI prints a numbered list such as
 * `1. 예   2. 예, 이 세션 동안 묻지 않기   3. 아니요`. This pure parser reads the bottom of that screen and returns the options
 * so the desktop panel can show one labeled button per option. A button sends the same single digit key the existing
 * 1/2/3 keys send — never a paste (CLAUDE.md: keys are never turned into a paste).
 *
 * Only the list nearest the bottom of the screen counts: a numbered list higher up in the AI's own output is not a
 * question. Options must start at 1 and run without gaps, or nothing is returned.
 */
export interface WorkroomAnswerChoice {
  /** The digit key that picks this option. */
  key: string;
  label: string;
  tone: 'primary' | 'secondary' | 'plain';
}
export interface WorkroomAnswerPrompt {
  /** The question line just above the options, when there is one. */
  question: string;
  choices: WorkroomAnswerChoice[];
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
// A marker: an optional cursor glyph, a digit 1–9, then `.` or `)` and a space. It starts a line or follows a space.
const MARKER = /(^|\s)([❯›>▶➜→●○◉*]\s*)?([1-9])[.)]\s+/g;
/** A line that is itself a question or a y/n prompt: a list above it is not what the session is asking. */
const QUESTION = /([?？]|\(y\/n\)|\[y\/n\]|\(yes\/no\))\s*$/i;
/**
 * Lines that may sit under a real menu: box borders and key-hint rows. A key-hint row is short and names a key
 * (「Esc to cancel」, 「Enter to confirm · Esc to exit」, 「↑↓ 이동」). A verb alone is prose
 * (「I will now select the files and confirm.」), and anything else means the list is not the question.
 */
const BORDER = /^[\s─━═╰╯╭╮└┘┌┐├┤┬┴┼·•…]*$/;
const KEY_NAME = /\b(esc|escape|enter|return|tab|space|ctrl|shift|arrow keys?)\b|[↑↓←→⏎↵]|방향키/i;
const MAX_HINT = 100;
/** The CLI is working (「✻ Working… (esc to interrupt)」): a list still drawn above it was already answered. */
const WORKING = /to interrupt|interrupt\)|중단하려면/i;
const isHint = (line: string) => BORDER.test(line) || line.trim().length <= MAX_HINT && KEY_NAME.test(line) && !WORKING.test(line);
const BOX = /[│┃║╎╏┆┇┊┋|]/g;
/** How many lines without an option may sit under the list (hints such as "Esc to cancel") before it no longer counts. */
const TRAILING_LINES = 6;
const SCAN_LINES = 40;
const MAX_LABEL = 80;

export function stripTerminalText(text: string): string {
  return text.replace(ANSI, '').replace(/\r(?!\n)/g, '');
}

interface LineOptions {
  options: {key: string; label: string}[];
  /** Text before the first marker on that line (a question sharing the line), trimmed. */
  prefix: string;
  /** A cursor glyph (❯ › > …) sits on one of the options — the CLI is drawing a selectable menu. */
  cursor: boolean;
}

function optionsOf(line: string): LineOptions {
  const clean = line.replace(BOX, ' ');
  const found: {key: string; start: number; end: number}[] = [];
  let cursor = false;
  MARKER.lastIndex = 0;
  for (let match = MARKER.exec(clean); match; match = MARKER.exec(clean)) {
    if (match[2]) cursor = true;
    found.push({key: match[3]!, start: match.index + match[1]!.length, end: match.index + match[0].length});
  }
  const prefix = found.length ? clean.slice(0, found[0]!.start).trim() : '';
  const options = found.map((item, index) => {
    const raw = clean.slice(item.end, index + 1 < found.length ? found[index + 1]!.start : undefined);
    const label = raw.replace(/\s{2,}/g, ' ').trim();
    return {key: item.key, label: label.length > MAX_LABEL ? label.slice(0, MAX_LABEL - 1) + '…' : label};
  }).filter(option => option.label.length > 0);
  return {options, prefix, cursor};
}

export function answerChoiceTone(key: string, label: string): WorkroomAnswerChoice['tone'] {
  if (/don'?t ask|do not ask|always|묻지 않|다시 묻지|항상|모두 허용/i.test(label)) return 'secondary';
  return key === '1' ? 'primary' : 'plain';
}

/** Reads the numbered options at the bottom of a screen. `screen` may hold ANSI codes. Null when there is no list. */
export function parseWorkroomAnswerChoices(screen: string | readonly string[]): WorkroomAnswerPrompt | null {
  const lines = (typeof screen === 'string' ? stripTerminalText(screen).split(/\r?\n/) : screen.map(stripTerminalText))
    .map(line => line.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  const tail = lines.slice(-SCAN_LINES);
  const picked = new Map<string, string>();
  let trailing = 0, started = false, questionAt = -1, cursor = false, inlineQuestion = '';
  for (let i = tail.length - 1; i >= 0; i--) {
    const line = tail[i]!;
    const {options, prefix, cursor: onCursor} = optionsOf(line);
    if (options.length) {
      // A key already seen lower down belongs to a later list: an earlier one ends here.
      if (options.some(option => picked.has(option.key))) { questionAt = i; break; }
      // Text sharing the line with the options must be the question itself (「계속할까요? 1. 예 2. 아니요」);
      // 「Steps 1. build 2. test」 is the AI's own prose.
      if (prefix && !QUESTION.test(prefix)) return null;
      for (const option of options) picked.set(option.key, option.label);
      if (onCursor) cursor = true;
      started = true;
      if (prefix) { inlineQuestion = prefix; break; }
      continue;
    }
    if (!started) {
      if (!line.trim()) continue;
      // Under a real menu sit only key hints and borders. A different question or any other line below the list
      // (「Proceed with this plan? (y/n)」) means the numbered lines are the AI's output, not the choices.
      if (QUESTION.test(line) || !isHint(line.replace(BOX, ' '))) return null;
      if (++trailing > TRAILING_LINES) return null;
      continue;
    }
    // Inside a list: a blank line or an indented description line may sit between options.
    if (!line.trim() || /^\s{3,}\S/.test(line) && !/[?？]\s*$/.test(line)) continue;
    questionAt = i;
    break;
  }
  if (picked.size < 2) return null;
  const keys = [...picked.keys()].sort();
  if (keys[0] !== '1' || keys.some((key, index) => Number(key) !== index + 1)) return null;
  const question = questionAt >= 0 ? tail[questionAt]!.replace(BOX, ' ').replace(/^\s*[?？❯›>●]\s*/, '').trim() : inlineQuestion;
  // A menu is either drawn with a cursor on an option, or asked by a line ending in a question mark. 「Plan:」 over
  // a numbered list is neither.
  if (!cursor && !/[?？]\s*$/.test(question)) return null;
  return {
    question: question.length > 160 ? question.slice(0, 159) + '…' : question,
    choices: keys.map(key => ({key, label: picked.get(key)!, tone: answerChoiceTone(key, picked.get(key)!)})),
  };
}

/**
 * Whether the desktop answer card may move keyboard focus to option 1. Only when the question arrives while the keyboard
 * is not in use: a focused text field (the composer, even when empty), the terminal (xterm's helper textarea) or raw input
 * means the next Enter, Space or digit belongs to what the person is doing — on option 1 it would send 「1」. Pure.
 */
export function workroomAnswerCardTakesFocus(input: {
  /** The session turned to needs-answer while shown (not the first look at a session already waiting). */
  arrived: boolean;
  rawInput: boolean;
  draft: string;
  /** `document.activeElement`: its tag name, whether it is editable, and whether it sits inside the terminal (`.xterm`). */
  focusedTag: string;
  focusedEditable: boolean;
  focusedInTerminal: boolean;
}): boolean {
  if (!input.arrived || input.rawInput || input.draft.trim()) return false;
  const tag = input.focusedTag.toUpperCase();
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !input.focusedEditable && !input.focusedInTerminal;
}

/**
 * The phone hides its answer card once an option was tapped, until the question changes. Two questions in a row can
 * parse to the same question and labels (consecutive permission dialogs: 「Do you want to proceed? 1. Yes 2. No」), and
 * the screen between them — erased and drawn again inside one read — is never seen. So the marker also keeps what the
 * bottom of the screen said when the option was tapped (the command or file the dialog names sits above the question):
 * the same parsed prompt under different text is a new question, once the tapped key has had time to reach the CLI.
 */
export interface WorkroomAnsweredMarker {key: string; context: string; at: number}
export const WORKROOM_ANSWER_SETTLE_MS = 1_500;
/** The bottom of the screen the parser reads, as text: what a question is asked about. Pure. */
export function workroomAnswerContext(screen: string | readonly string[]): string {
  const lines = (typeof screen === 'string' ? stripTerminalText(screen).split(/\r?\n/) : screen.map(stripTerminalText)).map(line => line.replace(/\s+$/, ''));
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  return lines.slice(-SCAN_LINES).join('\n');
}
/** Whether the card for `key` stays hidden: the tapped question is still the one on screen. Pure. */
export function workroomAnswerStillAnswered(marker: WorkroomAnsweredMarker | null, key: string, context: string, now: number): boolean {
  if (!marker || !key || marker.key !== key) return false;
  return marker.context === context || now - marker.at < WORKROOM_ANSWER_SETTLE_MS;
}
