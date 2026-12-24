import { MANAGED_SESSION_NUMBER } from './mobileManagedIdentity';

const REQUEST_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const MESSAGE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type ManagedSessionMessageRequest =
  | { operation: 'bind' | 'inbox' }
  | { operation: 'wait'; waitMs: number }
  | { operation: 'send'; sessionNumber: string; requestId: string; text: string }
  | { operation: 'ack'; messageId: string };

export class ManagedSessionMessageError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

function invalid(): never {
  throw new ManagedSessionMessageError('MANAGED_SESSION_MESSAGE_INVALID', '세션 메시지 요청의 항목과 형식을 확인하세요.');
}

export function parseManagedSessionMessage(input: unknown): ManagedSessionMessageRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const row = input as Record<string, unknown>;
  const keys = Object.keys(row);
  if ((row.operation === 'bind' || row.operation === 'inbox') && keys.length === 1) {
    return { operation: row.operation };
  }
  if (row.operation === 'wait' && keys.every(key => key === 'operation' || key === 'waitMs')) {
    const waitMs = row.waitMs ?? 10_000;
    if (typeof waitMs !== 'number' || !Number.isSafeInteger(waitMs) || waitMs < 250 || waitMs > 12_000) return invalid();
    return { operation: 'wait', waitMs };
  }
  if (row.operation === 'ack' && keys.length === 2
    && typeof row.messageId === 'string' && MESSAGE_ID.test(row.messageId)) {
    return { operation: 'ack', messageId: row.messageId };
  }
  if (row.operation !== 'send' || keys.length !== 4 || typeof row.sessionNumber !== 'string'
    || !MANAGED_SESSION_NUMBER.test(row.sessionNumber) || typeof row.requestId !== 'string'
    || !REQUEST_ID.test(row.requestId) || typeof row.text !== 'string') return invalid();
  const message = row.text.replace(/\r\n?/g, '\n').trim();
  if (!message || Buffer.byteLength(message, 'utf8') > 8192 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(message)) {
    return invalid();
  }
  return { operation: 'send', sessionNumber: row.sessionNumber, requestId: row.requestId, text: message };
}
