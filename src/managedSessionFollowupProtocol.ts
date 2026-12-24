import {MANAGED_SESSION_NUMBER} from './mobileManagedIdentity';

const REQUEST_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const INVALID_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

interface Address {sessionNumber: string; requestId: string}
export type ManagedSessionFollowupRequest =
  | ({operation: 'send'; text: string} & Address)
  | ({operation: 'result'; waitMs?: number} & Address);

export class ManagedSessionFollowupError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message); }
}

export function parseManagedSessionFollowup(input: unknown): ManagedSessionFollowupRequest {
  const invalid = () => new ManagedSessionFollowupError(
    'MANAGED_SESSION_FOLLOWUP_INVALID', '기존 세션 번호, 요청 ID와 지시 내용을 확인하세요.',
  );
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const row = input as Record<string, unknown>;
  if (typeof row.sessionNumber !== 'string' || !MANAGED_SESSION_NUMBER.test(row.sessionNumber)
    || typeof row.requestId !== 'string' || !REQUEST_ID.test(row.requestId)) throw invalid();
  const address = {sessionNumber: row.sessionNumber, requestId: row.requestId};
  if (row.operation === 'result' && Object.keys(row).every(key=>['operation','sessionNumber','requestId','waitMs'].includes(key))) {
    if (row.waitMs === undefined) return {operation:'result', ...address};
    if (typeof row.waitMs !== 'number' || !Number.isSafeInteger(row.waitMs) || row.waitMs < 0 || row.waitMs > 10_000) throw invalid();
    return {operation:'result', ...address, waitMs:row.waitMs};
  }
  if (row.operation !== 'send' || Object.keys(row).length !== 4 || typeof row.text !== 'string') throw invalid();
  const text = row.text.replace(/\r\n?/gu, '\n').trim();
  if (!text || text.startsWith('/') || INVALID_CONTROL.test(text) || Buffer.byteLength(text) > 4000) throw invalid();
  return {operation: 'send', ...address, text};
}
