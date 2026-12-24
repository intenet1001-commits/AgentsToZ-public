import {terminalLocalRequest} from './aiTerminalClient';
import {WORKROOM_HISTORY_PATH,WORKROOM_HISTORY_VERSION,normalizeWorkroomHistoryRequest,normalizeWorkroomHistoryResult,type WorkroomConversation,type WorkroomHistoryRequest,type WorkroomHistoryResult} from './workroomConversationProtocol';
import type {AiTerminalSummary} from './aiTerminalProtocol';

export const requestWorkroomHistory=async(request:WorkroomHistoryRequest,signal?:AbortSignal)=>normalizeWorkroomHistoryResult(await terminalLocalRequest(WORKROOM_HISTORY_PATH,normalizeWorkroomHistoryRequest(request),signal));
export const WORKROOM_TITLE_CHANGED='agentstoz:workroom-title-changed';

export async function readWorkroomSessionRecords(sessions:{sessionId:string;targetId:string}[]){
  const result=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'sessions.get',sessions});
  if(!result.records||result.records.some(record=>!sessions.some(item=>item.sessionId===record.sessionId&&item.targetId===record.targetId)))
    throw Error('현재 프로젝트의 세션을 확인하지 못했습니다.');
  return {store:result.storeInstanceId,records:result.records};
}

export async function renameWorkroomConversation(storeInstanceId:string,record:WorkroomConversation,title:string,requestId:string){
  const value=await requestWorkroomHistory({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'rename',storeInstanceId,
    conversationId:record.id,expectedRevision:record.revision,requestId,title:title.trim()});
  if(value.storeInstanceId!==storeInstanceId||value.record?.id!==record.id||value.record.targetId!==record.targetId
    ||value.record.title!==title.trim())throw Error('대화 이름 변경 결과를 확인하지 못했습니다. 현재 이름을 다시 확인하세요.');
  window.dispatchEvent(new Event(WORKROOM_TITLE_CHANGED));
  return value.record;
}
export interface PendingWorkroomResume {storeInstanceId:string;conversationId:string;requestId:string}
const LEGACY_RESUME_KEY = 'agentstoz.workroom.pending-resumes.v1';
const RESUME_KEY_PREFIX = 'agentstoz.workroom.pending-resume.v2.';
const RESUMES_CHANGED = 'agentstoz:workroom-resumes-changed';
const MAX_PENDING_RESUMES = 32;
const UNREADABLE_RESUMES = '보관한 재개 요청을 확인하지 못했습니다. 현재 터미널과 대화 기록을 먼저 확인하세요.';

const valid = (value: unknown): value is PendingWorkroomResume => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const record = value as Record<string, unknown>;
  return ['storeInstanceId', 'conversationId', 'requestId'].every(key => {
    const id = record[key];
    return typeof id === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(id);
  });
};
const receiptKey = (receipt: PendingWorkroomResume) => RESUME_KEY_PREFIX + receipt.storeInstanceId + '.' + receipt.requestId;

function readResume(storage: Pick<Storage, 'getItem'>, key: string): PendingWorkroomResume | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) return null;
    if (raw.length > 1024) throw new Error();
    const receipt: unknown = JSON.parse(raw);
    if (!valid(receipt) || receiptKey(receipt) !== key) throw new Error();
    return receipt;
  } catch { throw new Error(UNREADABLE_RESUMES); }
}

/** Workroom history is local to this installation; keep only opaque receipts in its persistent webview storage. */
export function workroomResumeStorage(storage: Storage = localStorage, legacy: Storage = sessionStorage): Storage {
  try {
    const raw = legacy.getItem(LEGACY_RESUME_KEY);
    if (raw === null) return storage;
    if (raw.length > 20_000) throw new Error();
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > MAX_PENDING_RESUMES || !rows.every(valid)) throw new Error();
    for (const receipt of rows) {
      const key = receiptKey(receipt);
      const current = readResume(storage, key);
      if (current && current.conversationId !== receipt.conversationId) throw new Error();
      if (!current) storage.setItem(key, JSON.stringify(receipt));
    }
    legacy.removeItem(LEGACY_RESUME_KEY);
    if (rows.length) announceResumes();
    return storage;
  } catch { throw new Error(UNREADABLE_RESUMES); }
}

export function pendingWorkroomResumes(storage: Pick<Storage, 'length' | 'key' | 'getItem'>): PendingWorkroomResume[] {
  const rows: PendingWorkroomResume[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(RESUME_KEY_PREFIX)) continue;
    const receipt = readResume(storage, key);
    if (receipt) rows.push(receipt);
  }
  return rows;
}

function announceResumes(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RESUMES_CHANGED));
}

/** Same-window writes and writes by another Workroom window both update the open history. */
export function subscribePendingWorkroomResumes(refresh: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(RESUME_KEY_PREFIX)) refresh();
  };
  window.addEventListener(RESUMES_CHANGED, refresh);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(RESUMES_CHANGED, refresh);
    window.removeEventListener('storage', onStorage);
  };
}

export function savePendingWorkroomResume(storage: Storage, receipt: PendingWorkroomResume, replaces?: PendingWorkroomResume): void {
  if (!valid(receipt)) throw new Error('대화 재개 요청을 확인하세요.');
  const key = receiptKey(receipt);
  const current = readResume(storage, key);
  if (current?.conversationId === receipt.conversationId) return;
  if (current) throw new Error(UNREADABLE_RESUMES);
  const rows = pendingWorkroomResumes(storage);
  const sameConversation = (row: PendingWorkroomResume) =>
    row.storeInstanceId === receipt.storeInstanceId && row.conversationId === receipt.conversationId;
  const replaced = replaces && sameConversation(replaces) ? rows.find(row => sameConversation(row) && row.requestId === replaces.requestId) : undefined;
  if (rows.some(row => sameConversation(row) && row.requestId !== replaced?.requestId)) {
    throw new Error('이 대화의 이전 재개 결과를 먼저 확인하세요.');
  }
  if (rows.length >= MAX_PENDING_RESUMES && !replaced) throw new Error('결과 확인이 필요한 재개 요청을 먼저 확인하세요.');
  // Each request has its own key; writes from two windows cannot replace the other request's receipt.
  storage.setItem(key, JSON.stringify(receipt));
  if (replaced) storage.removeItem(receiptKey(replaced));
  announceResumes();
}

export function clearPendingWorkroomResume(storage: Pick<Storage, 'getItem' | 'removeItem'>, receipt: PendingWorkroomResume): void {
  const key = receiptKey(receipt);
  if (readResume(storage, key)?.conversationId !== receipt.conversationId) return;
  storage.removeItem(key);
  announceResumes();
}

/**
 * What a kept resume receipt turned out to be — one read-only `resume.status` for the same request id, never a re-send.
 * `opened`/`done`/`rejected` settle it (the receipt is cleared); `not-recorded` and `unknown` keep it.
 * The ⌘K finder uses this (2026-12-01): a pop-out has no 저장된 대화 panel, so a receipt kept there could otherwise only
 * block that conversation until the window closed.
 */
export type HeldWorkroomResume =
  | {kind:'opened';session:AiTerminalSummary}
  | {kind:'done'|'rejected'|'not-recorded'|'unknown'};
export async function settleHeldWorkroomResume(storage:Pick<Storage,'getItem'|'removeItem'>,receipt:PendingWorkroomResume,
  ask:(request:WorkroomHistoryRequest)=>Promise<WorkroomHistoryResult>=requestWorkroomHistory):Promise<HeldWorkroomResume>{
  const value=await ask({protocolVersion:WORKROOM_HISTORY_VERSION,operation:'resume.status',storeInstanceId:receipt.storeInstanceId,requestId:receipt.requestId});
  if(value.storeInstanceId!==receipt.storeInstanceId||!value.resume)return {kind:'unknown'};
  const state=value.resume.state;
  if(state==='completed'){clearPendingWorkroomResume(storage,receipt);return value.resume.session?{kind:'opened',session:value.resume.session}:{kind:'done'};}
  if(state==='rejected'){clearPendingWorkroomResume(storage,receipt);return {kind:'rejected'};}
  return {kind:state==='not-recorded'?'not-recorded':'unknown'};
}
