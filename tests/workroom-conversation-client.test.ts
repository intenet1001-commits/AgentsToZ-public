import {test,expect} from 'bun:test';
import {pendingWorkroomResumes,savePendingWorkroomResume,clearPendingWorkroomResume,settleHeldWorkroomResume,workroomResumeStorage} from '../src/workroomConversationClient';
import {readFileSync} from 'node:fs';
import {normalizeWorkroomHistoryResult,WORKROOM_HISTORY_VERSION} from '../src/workroomConversationProtocol';

function memoryStorage(initial: [string, string][] = []): Storage {
  const values = new Map(initial);
  return {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => { values.clear(); },
  };
}
const ORIGINAL = {storeInstanceId:'original-store-id',conversationId:'original-conversation-id',requestId:'original-request-id'};
const LEGACY_KEY = 'agentstoz.workroom.pending-resumes.v1';

test('an unresolved receipt is replaced only after reviewing that exact request again', () => {
  const storage = memoryStorage();
  savePendingWorkroomResume(storage, ORIGINAL);
  expect(pendingWorkroomResumes(storage)).toEqual([ORIGINAL]);
  const next = {...ORIGINAL,requestId:'different-request-id'};
  expect(() => savePendingWorkroomResume(storage, next)).toThrow('이전 재개 결과');
  savePendingWorkroomResume(storage, next, ORIGINAL);
  expect(pendingWorkroomResumes(storage)).toEqual([next]);
  clearPendingWorkroomResume(storage, ORIGINAL);
  expect(pendingWorkroomResumes(storage)).toEqual([next]);
  const key = storage.key(0)!;
  storage.setItem(key, '{"prompt":"private"}');
  expect(() => pendingWorkroomResumes(storage)).toThrow();
  expect(() => savePendingWorkroomResume(storage, ORIGINAL)).toThrow();
});

test('an older open window migrates only validated receipts, clears its old copy, and cannot recreate a settled one', () => {
  const local = memoryStorage(), legacy = memoryStorage([[LEGACY_KEY, JSON.stringify([ORIGINAL])]]);
  expect(pendingWorkroomResumes(workroomResumeStorage(local, legacy))).toEqual([ORIGINAL]);
  expect(legacy.getItem(LEGACY_KEY)).toBeNull();
  clearPendingWorkroomResume(local, ORIGINAL);
  expect(pendingWorkroomResumes(workroomResumeStorage(local, legacy))).toEqual([]);
  legacy.setItem(LEGACY_KEY, '[{"path":"/private"}]');
  expect(() => workroomResumeStorage(local, legacy)).toThrow();
  expect(legacy.getItem(LEGACY_KEY)).not.toBeNull();
});

test('each request has its own key, and a full cache blocks new sends while existing receipts remain readable', () => {
  const storage = memoryStorage();
  for (let index = 0; index < 32; index++) {
    savePendingWorkroomResume(storage, {...ORIGINAL, conversationId:`conversation-${index}`, requestId:`request-id-${index}`});
  }
  expect(storage.length).toBe(32);
  expect(() => savePendingWorkroomResume(storage, ORIGINAL)).toThrow('먼저 확인');
  expect(pendingWorkroomResumes(storage)).toHaveLength(32);
  const receipt = pendingWorkroomResumes(storage)[0]!;
  clearPendingWorkroomResume(storage, receipt);
  expect(pendingWorkroomResumes(storage)).toHaveLength(31);
});
test('history results cannot introduce paths or unvalidated terminal summaries',()=>{
  const base={protocolVersion:WORKROOM_HISTORY_VERSION,storeInstanceId:'original-store-id'};
  expect(()=>normalizeWorkroomHistoryResult({...base,path:'/private'})).toThrow();
  expect(()=>normalizeWorkroomHistoryResult({...base,resume:{state:'completed',session:{id:'incomplete'}}})).toThrow();
  expect(()=>normalizeWorkroomHistoryResult({...base,resume:{state:'unknown',cwd:'/private'}})).toThrow();
  expect(normalizeWorkroomHistoryResult({...base,resume:{state:'unknown'}}).resume?.state).toBe('unknown');
});

test('a kept resume receipt is settled by one read-only status for the same request id, never a re-send', async () => {
  const storage = memoryStorage();
  const receipt = {storeInstanceId: 'store-instance-1', conversationId: 'conversation-1', requestId: 'request-id-0001'};
  const session = {id: 'session-0000001'} as never;
  const asked: unknown[] = [];
  const answer = (resume: unknown, store = receipt.storeInstanceId) => async (request: unknown) => { asked.push(request); return {storeInstanceId: store, resume} as never; };
  for (const [resume, kind, kept] of [
    [{state: 'unknown'}, 'unknown', true], [{state: 'not-recorded'}, 'not-recorded', true], [{state: 'rejected'}, 'rejected', false],
    [{state: 'completed'}, 'done', false], [{state: 'completed', session}, 'opened', false],
  ] as const) {
    savePendingWorkroomResume(storage, receipt);
    expect((await settleHeldWorkroomResume(storage, receipt, answer(resume))).kind).toBe(kind);
    expect(pendingWorkroomResumes(storage).length === 1).toBe(kept);
  }
  // Another store's answer says nothing about this request: the receipt stays.
  savePendingWorkroomResume(storage, receipt);
  expect((await settleHeldWorkroomResume(storage, receipt, answer({state: 'completed', session}, 'store-instance-2'))).kind).toBe('unknown');
  expect(pendingWorkroomResumes(storage)).toEqual([receipt]);
  expect(asked.every(request => (request as {operation: string; requestId: string}).operation === 'resume.status' && (request as {requestId: string}).requestId === receipt.requestId)).toBe(true);
  // The ⌘K finder (also in a pop-out, which has no 저장된 대화 panel) checks its own receipt.
  expect(readFileSync(new URL('../src/WorkroomSessionTabs.tsx', import.meta.url), 'utf8')).toContain('await settleHeldWorkroomResume(workroomResumeStorage(), held)');
});
