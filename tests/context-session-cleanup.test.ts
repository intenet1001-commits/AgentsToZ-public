import {expect,test} from 'bun:test';
import {contextSnapshotKey,parseContextDismissals,withoutDismissedContextSessions,canBulkDismissContextSession,bulkContextCleanupPlan,bulkContextCleanupLabel} from '../src/contextSessionCleanup';
import {visibleContextSessions,contextSessionHistory} from '../src/contextSessionVisibility';
import type {ContextSession} from '../src/contextSessionMemoryPath';
const session=(over:Partial<ContextSession>={})=>({sourceAgent:'codex',sessionId:'session-user-001',capturedAt:'2026-10-26T01:00:00Z',state:'idle',surfacePresence:'not-applicable',...over}) as ContextSession;
test('internal reviews and workers never appear as user sessions or history; titles do not decide',()=>{
  const user=session({threadTitle:'Guardian review',threadSource:'user'}),guardian=session({threadSource:'guardian_review'}),worker=session({threadSource:'subagent'});
  expect(visibleContextSessions([user,guardian,worker])).toEqual([user]);
  expect(contextSessionHistory([{...guardian,state:'stale'},worker])).toEqual([]);
});
test('cleanup hides only the exact observation; fresh activity with the same context count reappears',()=>{
  const s=session(),keys=[contextSnapshotKey(s)!],newer=session({capturedAt:'2026-10-26T02:00:00Z'});
  expect(withoutDismissedContextSessions([s,newer],keys)).toEqual([newer]);
  expect(withoutDismissedContextSessions([session({sourceAgent:'claude'}),session({capturedAt:undefined})],keys)).toHaveLength(2);
});
test('bulk cleanup preserves active, verified live and unstamped records',()=>{
  expect(canBulkDismissContextSession(session())).toBe(true);
  for(const s of [session({state:'active'}),session({surfacePresence:'live'}),session({capturedAt:undefined})])expect(canBulkDismissContextSession(s)).toBe(false);
});
// 2026-11-04: two of the three rows 「지난 목록 정리」 would hide still had work to save. Hidden, they also left the
// dock's unsaved check (src/unsavedSessionMemory.ts reads only rows that are not dismissed), so 「모두 저장(N)」 and its
// notice went quiet while nothing had been saved.
test('bulk cleanup keeps every row whose project still has work to save, and says how many it kept',()=>{
  const plain=session({sessionId:'session-plain-01'}),unsaved=session({sessionId:'session-unsaved-01'}),otherUnsaved=session({sessionId:'session-unsaved-02',sourceAgent:'claude'}),busy=session({sessionId:'session-active-01',state:'active'});
  const folders:Record<string,string>={'session-plain-01':'/p/plain','session-unsaved-01':'/p/app','session-unsaved-02':'/p/app'};
  const plan=bulkContextCleanupPlan([plain,unsaved,otherUnsaved,busy],s=>folders[s.sessionId]??null,folder=>folder==='/p/app');
  expect(plan.clear.map(s=>s.sessionId)).toEqual(['session-plain-01']);
  expect(plan.keptUnsaved.map(s=>s.sessionId)).toEqual(['session-unsaved-01','session-unsaved-02']);
  expect(bulkContextCleanupLabel(plan)).toBe('지난 목록 정리 (1 · 저장 필요 2개 제외)');
  expect(bulkContextCleanupLabel(bulkContextCleanupPlan([plain],()=>null,()=>false))).toBe('지난 목록 정리 (1)');
  expect(bulkContextCleanupLabel(bulkContextCleanupPlan([unsaved],()=> '/p/app',()=>true))).toBe('지난 목록 정리 (저장 필요 1개 제외)');
  expect(bulkContextCleanupLabel(bulkContextCleanupPlan([],()=>null,()=>false))).toBe('지난 목록 정리');
  // A folder whose state is not read yet is not called saved: it is kept too, until the read says otherwise.
  const unknown=bulkContextCleanupPlan([unsaved],()=> '/p/app',()=>null);
  expect(unknown.clear).toEqual([]);expect(unknown.keptUnknown.map(s=>s.sessionId)).toEqual(['session-unsaved-01']);
  expect(bulkContextCleanupLabel(unknown)).toBe('지난 목록 정리 (확인 중 1개 제외)');
});
test('damaged and oversized display storage is bounded and safely ignored',()=>{
  expect(parseContextDismissals('{broken')).toEqual([]);
  expect(parseContextDismissals(JSON.stringify(Array.from({length:1000},(_,i)=>String(i))))).toHaveLength(256);
  expect(parseContextDismissals(JSON.stringify([null,1,'x','x','a'.repeat(513)]))).toEqual(['x']);
});
