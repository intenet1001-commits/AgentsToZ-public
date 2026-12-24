/** r9 (2026-12-01): the phone's 「마지막 답만」 asks the Mac for the latest turn's answer as the CLI itself recorded it — Claude
 * Code's `end_turn` text, Codex's `task_complete` `last_agent_message` (src/aiTerminalActivity.ts) — before cutting a reply
 * block out of the screen rows (src/workroomLastReply.ts).
 *
 * A new workspace action with its own result key: an older phone never asks for it, so it never receives the key, and an
 * older Mac refuses the action, which the phone states as the reason it cut the reply from the screen. It reads and changes
 * nothing; the device grant that lets a phone read and type into the project's Workroom is the whole check (as `workroom.effort`). */
export const WORKROOM_REPLY_ACTION = 'workroom.reply' as const;
/** The reply's text budget, counted as the text's JSON-encoded UTF-8 bytes without the quotes: the workspace answer is
 * capped at 8,500 bytes of JSON on the wire, where a newline, quote or backslash takes 2 bytes and another control
 * character 6, so a code- or JSON-heavy answer measured by its raw bytes would overflow the envelope. */
export const WORKROOM_REPLY_TEXT_BYTES = 6000;

/** The bytes `c` takes inside a JSON string (UTF-8, escapes counted). */
function jsonBytes(c: string, encoder: TextEncoder): number {
  return encoder.encode(JSON.stringify(c)).length - 2;
}
/** The text's size as it travels: its JSON-encoded UTF-8 bytes without the surrounding quotes. */
export function workroomReplyWireBytes(text: string): number {
  return new TextEncoder().encode(JSON.stringify(text)).length - 2;
}

export function clipWorkroomReplyText(source: string, maxBytes = WORKROOM_REPLY_TEXT_BYTES): {text: string; truncated: boolean} {
  const encoder = new TextEncoder();
  let text = '', bytes = 0;
  for (const character of source) {
    bytes += jsonBytes(character, encoder);
    if (bytes > maxBytes) return {text, truncated: true};
    text += character;
  }
  return {text, truncated: false};
}

export interface WorkroomStructuredReply {
  /** The final public text only, never thinking, tool blocks or terminal rows. */
  text: string;
  /** The Mac cut the text at {@link WORKROOM_REPLY_TEXT_BYTES}; the rest is in the Workroom. */
  truncated: boolean;
  completedAt: string;
  /** False once a newer request went in: this is the earlier turn's answer, not the latest one. */
  current: boolean;
}

/** The Mac's side: the kept reply (AiTerminalService.workroomLastTurnReply) cut to the wire budget on a character boundary. */
export function workroomStructuredReplyWire(reply: {text: string; completedAt: number; current: boolean} | null): WorkroomStructuredReply | null {
  if (!reply || !reply.text.trim() || !Number.isFinite(reply.completedAt)) return null;
  const {text, truncated} = clipWorkroomReplyText(reply.text.trim());
  return {text, truncated, completedAt: new Date(reply.completedAt).toISOString(), current: reply.current};
}

/** The phone's side: exactly these four keys, or null (no exact turn end with text yet). */
export function normalizeWorkroomStructuredReply(value: unknown): WorkroomStructuredReply | null {
  if (value === null) return null;
  const fail = (): never => { throw new Error('마지막 답 응답 형식 오류'); };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some(k => !['text', 'truncated', 'completedAt', 'current'].includes(k))) return fail();
  if (typeof r.text !== 'string' || !r.text.trim() || workroomReplyWireBytes(r.text) > WORKROOM_REPLY_TEXT_BYTES) return fail();
  if (typeof r.truncated !== 'boolean' || typeof r.current !== 'boolean') return fail();
  if (typeof r.completedAt !== 'string' || r.completedAt.length > 40 || !Number.isFinite(Date.parse(r.completedAt))) return fail();
  return {text: r.text, truncated: r.truncated, completedAt: r.completedAt, current: r.current};
}
