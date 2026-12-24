import {createHash} from 'node:crypto';
import {isWorkroomTurnEffort, isWorkroomTurnModel, type WorkroomTurnRuntime} from './workroomTurnRuntime';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_UNTERMINATED_BYTES = 64 * 1024;
const utf8 = new TextDecoder('utf-8', {fatal: true});

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Whole submissions only. Slash commands and ambiguous terminal editing have no text identity. */
export function codexWorkroomRequestDigest(data: string): string | null {
  if (!data.endsWith('\r')) return null;
  const text = data.slice(0, -1);
  if (!text.trim() || /^[\s]*[\/!]/.test(text) || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return null;
  return digest(text);
}

function fields(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Reads only new, contiguous provider bytes from a resolved writer's exact pre-submit file offset. */
export class CodexWorkroomRequestRuntime {
  #tail: Buffer = Buffer.alloc(0);
  #turnId?: string;
  #model: string | null = null;
  #effort: string | null = null;
  #matched = false;
  #closed = false;

  constructor(private readonly threadId: string, private readonly requestDigest: string) {}

  get active(): {turnId: string; runtime: WorkroomTurnRuntime} | undefined {
    if (!this.#closed && this.#matched && this.#turnId && (this.#model || this.#effort))
      return {turnId: this.#turnId, runtime: {model: this.#model, effort: this.#effort}};
  }

  get closed(): boolean { return this.#closed; }

  append(bytes: Buffer): void {
    if (this.#closed || !bytes.length) return;
    const pending = Buffer.concat([this.#tail, bytes]);
    let offset = 0;
    while (!this.#closed) {
      const nextLine = pending.indexOf(10, offset);
      if (nextLine < 0) break;
      const line = pending.subarray(offset, nextLine);
      offset = nextLine + 1;
      if (!line.length) continue;
      try { this.#record(fields(JSON.parse(utf8.decode(line)))); }
      catch { this.#closed = true; }
    }
    const rest = pending.length - offset;
    if (rest > MAX_UNTERMINATED_BYTES) this.#closed = true;
    this.#tail = this.#closed || rest === 0 ? Buffer.alloc(0) : Buffer.from(pending.subarray(offset));
  }

  #record(record: Record<string, unknown> | null): void {
    if (!record) { this.#closed = true; return; }
    const type = record.type;
    const payload = fields(record.payload);
    if (!payload) return;
    const action = payload.type;
    const rawTurn = payload.turn_id;
    const turnId = typeof rawTurn === 'string' && UUID.test(rawTurn) ? rawTurn : undefined;
    if (type === 'event_msg' && action === 'task_started') {
      const attribution = fields(payload.turn_attribution);
      const trigger = attribution?.turn_trigger;
      if (!turnId || this.#turnId || attribution?.parent_turn_id != null || (trigger != null && trigger !== 'composer')
        || (payload.root_turn_id != null && payload.root_turn_id !== turnId)
        || (payload.turn_attribution != null && !attribution)) this.#closed = true;
      else this.#turnId = turnId;
      return;
    }
    if (type === 'event_msg' && (action === 'task_complete' || action === 'turn_aborted' || action === 'thread_rolled_back')) {
      this.#closed = true;
      return;
    }
    if (type === 'turn_context') {
      if (!turnId || turnId !== this.#turnId) { this.#closed = true; return; }
      const model = isWorkroomTurnModel(payload.model) ? payload.model : null;
      const effort = isWorkroomTurnEffort(payload.effort) ? payload.effort : null;
      if ((this.#model && model && this.#model !== model) || (this.#effort && effort && this.#effort !== effort)) this.#closed = true;
      this.#model ??= model;
      this.#effort ??= effort;
      return;
    }
    if (type !== 'event_msg') return;
    const item = fields(payload.item);
    if (action !== 'item_completed' || item?.type !== 'UserMessage') return;
    if (!turnId || turnId !== this.#turnId || payload.thread_id !== this.threadId || this.#matched || !Array.isArray(item.content)) {
      this.#closed = true;
      return;
    }
    const content: string[] = [];
    for (const value of item.content) {
      const part = fields(value);
      if (!part || (part.type !== 'text' && part.type !== 'Text') || typeof part.text !== 'string') { this.#closed = true; return; }
      content.push(part.text);
    }
    if (digest(content.join('')) === this.requestDigest) this.#matched = true;
    else this.#closed = true;
  }
}
