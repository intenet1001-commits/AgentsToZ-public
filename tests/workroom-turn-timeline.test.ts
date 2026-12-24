import {describe, expect, test} from 'bun:test';
import {Terminal} from '@xterm/headless';
import {buildWorkroomTurnTimeline, findWorkroomTurnRow, workroomTurnDuration, workroomTurnNeedle, workroomTurnScreenRow, workroomTurnSummary, workroomTurnTime, type WorkroomTurnEvent} from '../src/workroomTurnModel';
import {recordWorkroomTurnActivity, recordWorkroomTurnRequest, workroomTurnLog, WORKROOM_TURN_LOG_KEY, WORKROOM_TURN_LOG_MAX_AGE_MS, WORKROOM_TURN_LOG_SESSIONS} from '../src/workroomTurnLog';
import {noteWorkroomRequest, workroomRequestPreview, WORKROOM_REQUEST_PREVIEW_KEY, WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS} from '../src/workroomRequestPreview';
import {peekWorkroomTurnJump, requestWorkroomTurnJump, takeWorkroomTurnJump} from '../src/workroomTurnJump';

const T = Date.UTC(2026, 11, 1, 5, 0, 0);
const ev = (state: WorkroomTurnEvent['state'], at: number, turn: number, exact = true, extra: Partial<WorkroomTurnEvent> = {}): WorkroomTurnEvent => ({state, since: T + at, turn, exact, ...extra});

class MemoryStorage {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(key: string) { return this.map.get(key) ?? null; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  removeItem(key: string) { this.map.delete(key); }
  setItem(key: string, value: string) { this.map.set(key, value); }
}

describe('buildWorkroomTurnTimeline', () => {
  test('one row per request, with when, how long and how it ended', () => {
    const turns = buildWorkroomTurnTimeline({
      events: [ev('starting', 0, 0), ev('idle', 2_000, 0), ev('working', 10_000, 1), ev('turn-finished', 143_000, 1),
        ev('idle', 150_000, 1), ev('working', 200_000, 2), ev('needs-answer', 230_000, 2)],
      requests: [{at: T + 9_900, line: '로그인 오류 문구를 고쳐 줘'}, {at: T + 199_950, line: '테스트도 돌려 줘'}],
    });
    expect(turns.map(t => [t.index, t.request, t.outcome, t.endedAt === null ? null : t.endedAt - t.startedAt])).toEqual([
      [1, '로그인 오류 문구를 고쳐 줘', 'finished', 133_000],
      [2, '테스트도 돌려 줘', 'needs-answer', null],
    ]);
    expect(workroomTurnDuration(turns[0]!)).toBe('2분 13초');
    expect(workroomTurnDuration(turns[1]!)).toBeNull();
  });

  test('an answered question resumes the same turn; a screen-only «working» never starts one', () => {
    const turns = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('needs-answer', 5_000, 1), ev('working', 9_000, 1, false),
      ev('turn-finished', 20_000, 1), ev('working', 60_000, 1, false), ev('turn-finished', 90_000, 1, false)], requests: []});
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toBe('finished');
    expect(turns[0]!.request).toBeNull();
  });

  test('a quiet-screen end reopens when output resumes, and takes the later exact end', () => {
    // working(exact) → quiet 3 s «finished»(inexact) → output resumes «working»(inexact) → transcript end (exact) 5 min in.
    const turns = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 20_000, 1, false),
      ev('working', 25_000, 1, false), ev('turn-finished', 300_000, 1)], requests: []});
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toBe('finished');
    expect(turns[0]!.endedAt! - turns[0]!.startedAt).toBe(300_000);
    expect(turns[0]!.endExact).toBe(true);
    expect(workroomTurnDuration(turns[0]!)).toBe('5분');
    // While output resumed and no end has been seen yet, it is running again, not «완료».
    const running = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 20_000, 1, false), ev('working', 25_000, 1, false)], requests: []});
    expect([running[0]!.outcome, running[0]!.endedAt]).toEqual(['running', null]);
    // An exact end straight after a quiet end (no resumed output in between) moves the end to the exact one.
    const moved = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 20_000, 1, false), ev('turn-finished', 40_000, 1)], requests: []});
    expect([moved[0]!.endedAt! - moved[0]!.startedAt, moved[0]!.endExact]).toEqual([40_000, true]);
    // A question asked after a quiet end reopens it as needing an answer.
    const asked = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 20_000, 1, false), ev('needs-answer', 30_000, 1, false)], requests: []});
    expect([asked[0]!.outcome, asked[0]!.endedAt]).toEqual(['needs-answer', null]);
    // A new request (exact «working») closes that chance: the quiet end stays with the first turn.
    const next = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 20_000, 1, false), ev('working', 60_000, 2),
      ev('turn-finished', 90_000, 2)], requests: []});
    expect(next.map(t => [t.outcome, t.endedAt! - t.startedAt, t.endExact])).toEqual([['finished', 20_000, false], ['finished', 30_000, true]]);
  });

  test('exit while working: a failure code is an error, anything else interrupted', () => {
    const error = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('exited', 4_000, 1, true, {exitCode: 2, cause: 'exit'})], requests: []});
    expect(error[0]!.outcome).toBe('error');
    for (const exit of [{exitCode: 0, cause: 'exit' as const}, {exitCode: null, cause: 'shutdown' as const}, {exitCode: 1, cause: 'restart' as const}, {exitCode: 137, cause: 'close' as const}]) {
      const turns = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('exited', 4_000, 1, true, exit)], requests: []});
      expect(turns[0]!.outcome).toBe('interrupted');
      expect(turns[0]!.endedAt).toBe(T + 4_000);
    }
    // An exit with no turn open adds nothing.
    expect(buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 1_000, 1), ev('exited', 4_000, 1, true, {exitCode: 1, cause: 'exit'})], requests: []})[0]!.outcome).toBe('finished');
  });

  test('nothing is guessed: an unseen end has no outcome, a request with no transition stands alone', () => {
    const turns = buildWorkroomTurnTimeline({
      events: [ev('working', 10_000, 1), ev('working', 50_000, 3), ev('turn-finished', 70_000, 3)],
      requests: [{at: T, line: '처음 요청'}, {at: T + 9_000, line: '두 번째'}, {at: T + 49_000, line: '세 번째'}],
    });
    expect(turns.map(t => [t.request, t.outcome, t.endedAt])).toEqual([
      ['처음 요청', null, null], ['두 번째', null, null], ['세 번째', 'finished', T + 70_000],
    ]);
  });

  test('a request is not matched to a turn far from it', () => {
    const turns = buildWorkroomTurnTimeline({events: [ev('working', 600_000, 1)], requests: [{at: T, line: '오래전 요청'}]});
    expect(turns.map(t => t.request)).toEqual(['오래전 요청', null]);
  });

  test('duplicate transitions (snapshot and event log) count once; order is by time', () => {
    const turns = buildWorkroomTurnTimeline({events: [ev('turn-finished', 9_000, 1), ev('working', 1_000, 1), ev('working', 1_000, 1), ev('turn-finished', 9_000, 1)], requests: []});
    expect(turns).toHaveLength(1);
    expect(turns[0]!.outcome).toBe('finished');
  });

  test('a quiet-screen end is marked approximate; same requests count from the end', () => {
    const turns = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('turn-finished', 45_000, 1, false), ev('working', 60_000, 2), ev('turn-finished', 61_000, 2)],
      requests: [{at: T, line: '계속'}, {at: T + 60_000, line: '계속'}]});
    expect(workroomTurnDuration(turns[0]!)).toBe('약 45초');
    expect(turns.map(t => t.laterSameRequest)).toEqual([1, 0]);
    expect(workroomTurnSummary(turns[1]!, T + 70_000)).toContain('턴 2 · 계속');
    expect(workroomTurnSummary(turns[1]!, T + 70_000)).toContain('완료');
  });

  test('durations and times read naturally', () => {
    expect(workroomTurnDuration({startedAt: 0, endedAt: 3_725_000, endExact: true})).toBe('1시간 2분');
    expect(workroomTurnDuration({startedAt: 0, endedAt: 120_000, endExact: true})).toBe('2분');
    const at = new Date(2026, 10, 30, 9, 5).getTime();
    expect(workroomTurnTime(at, new Date(2026, 10, 30, 23, 0).getTime())).toBe('09:05');
    expect(workroomTurnTime(at, new Date(2026, 11, 1, 1, 0).getTime())).toBe('11월 30일 09:05');
  });
});

describe('findWorkroomTurnRow', () => {
  const rows = (lines: (string | [string, boolean])[]) => lines.map(line => typeof line === 'string' ? {text: line, wrapped: false} : {text: line[0], wrapped: line[1]});
  test('finds the request across a soft wrap and collapsed spaces', () => {
    const screen = rows(['> hello', '', '> 로그인 화면의   오류 ', ['문구를 고쳐 줘', true], '⏺ 고쳤습니다']);
    const hit = findWorkroomTurnRow(screen, '로그인 화면의 오류 문구를 고쳐 줘');
    expect(hit?.row).toBe(2);
    expect(hit?.column).toBe(2);
  });
  test('counts repeated requests from the end, and says not found instead of guessing', () => {
    const screen = rows(['> 계속', 'a', '> 계속', 'b', '> 계속']);
    expect(findWorkroomTurnRow(screen, '계속', 0)?.row).toBe(4);
    expect(findWorkroomTurnRow(screen, '계속', 2)?.row).toBe(0);
    expect(findWorkroomTurnRow(screen, '계속', 3)).toBeNull();
    expect(findWorkroomTurnRow(screen, '없는 요청')).toBeNull();
    expect(findWorkroomTurnRow(screen, '')).toBeNull();
  });
  test('full-width Hangul is measured in cells across a soft wrap (real xterm buffer)', async () => {
    const term = new Terminal({cols: 30, rows: 10, allowProposedApi: true});
    const request = '로그인 오류 문구를 고쳐 줘 그리고 테스트도';
    await new Promise<void>(resolve => term.write(`> ${request}\r\n⏺ 고쳤습니다\r\n`, resolve));
    const b = term.buffer.active;
    const screen = Array.from({length: b.length}, (_, i) => workroomTurnScreenRow(b.getLine(i), term.cols));
    expect(screen[1]!.wrapped).toBe(true);
    const hit = findWorkroomTurnRow(screen, request);
    // «> » takes cells 0-1; the request takes 43 cells (18 Hangul × 2 + 6 spaces + …) across two rows.
    expect(hit).not.toBeNull();
    expect([hit!.row, hit!.column]).toEqual([0, 2]);
    // The cells xterm's select(column, row, length) would cover hold the whole request and nothing more
    // (headless has no select(), so walk the same linear cell range: `cols` cells per row).
    let selected = '';
    for (let n = 0; n < hit!.length; n++) {
      const x = (hit!.column + n) % term.cols, y = hit!.row + Math.floor((hit!.column + n) / term.cols);
      const cell = b.getLine(y)!.getCell(x)!;
      if (cell.getWidth()) selected += cell.getChars() || ' ';
    }
    expect(selected.replace(/\s+/g, ' ').trim()).toBe(request);
    expect(hit!.length).toBeGreaterThan([...request].length);
    // An ASCII prefix plus Hangul on one row: the column is the cell, not the string index.
    const hangulFirst = findWorkroomTurnRow(screen, '고쳤습니다');
    expect([hangulFirst!.row, hangulFirst!.column, hangulFirst!.length]).toEqual([2, 2, 10]);
    term.dispose();
  });
  test('the preview cut («…») is not part of the needle', () => {
    expect(workroomTurnNeedle('아주 긴 요청…')).toBe('아주 긴 요청');
    expect([...workroomTurnNeedle('가'.repeat(100))]).toHaveLength(40);
  });
});

describe('workroomTurnLog', () => {
  test('records transitions once and requests in order, on this device only', () => {
    const store = new MemoryStorage() as unknown as Storage;
    const entry = {sessionId: 'session-0000001', state: 'working' as const, since: T, turn: 1, exact: true};
    recordWorkroomTurnActivity([entry, entry, {...entry, state: 'exited', since: T + 5, exitCode: 3, cause: 'exit'}], T, store);
    recordWorkroomTurnRequest('session-0000001', '첫 줄\n둘째 줄', T - 1, store);
    const log = workroomTurnLog('session-0000001', store, T + 10);
    expect(log.events).toEqual([{state: 'working', since: T, turn: 1, exact: true}, {state: 'exited', since: T + 5, turn: 1, exact: true, exitCode: 3, cause: 'exit'}]);
    expect(log.requests).toEqual([{at: T - 1, line: '첫 줄'}]);
    expect(buildWorkroomTurnTimeline(log)[0]!.outcome).toBe('error');
  });
  test('an unchanged page writes nothing; old sessions fall off; broken storage reads as empty', () => {
    const store = new MemoryStorage();
    let writes = 0;
    const set = store.setItem.bind(store);
    store.setItem = (key: string, value: string) => { writes++; set(key, value); };
    const entry = {sessionId: 'session-0000001', state: 'idle' as const, since: T, turn: 0, exact: true};
    recordWorkroomTurnActivity([entry], T, store as unknown as Storage);
    recordWorkroomTurnActivity([entry], T + 1, store as unknown as Storage);
    expect(writes).toBe(1);
    for (let i = 0; i < WORKROOM_TURN_LOG_SESSIONS + 5; i++) recordWorkroomTurnRequest(`session-${String(i).padStart(7, '0')}`, '요청', T + i, store as unknown as Storage);
    expect(Object.keys(JSON.parse(store.getItem(WORKROOM_TURN_LOG_KEY)!))).toHaveLength(WORKROOM_TURN_LOG_SESSIONS);
    store.map.set(WORKROOM_TURN_LOG_KEY, '{not json');
    expect(workroomTurnLog('session-0000001', store as unknown as Storage)).toEqual({events: [], requests: []});
    expect(workroomTurnLog('session-0000001', null)).toEqual({events: [], requests: []});
  });
});

describe('workroomTurnJump', () => {
  test('one pending jump, taken once, dropped when stale or without a request', () => {
    expect(requestWorkroomTurnJump('session-1', {request: null, laterSameRequest: 0, index: 1}, T)).toBe(false);
    expect(requestWorkroomTurnJump('session-1', {request: '요청', laterSameRequest: 0, index: 2}, T)).toBe(true);
    expect(peekWorkroomTurnJump('session-2', T)).toBeNull();
    expect(takeWorkroomTurnJump('session-1', T + 1)?.index).toBe(2);
    expect(takeWorkroomTurnJump('session-1', T + 2)).toBeNull();
    requestWorkroomTurnJump('session-1', {request: '요청', laterSameRequest: 0, index: 3}, T);
    expect(takeWorkroomTurnJump('session-1', T + 60_000)).toBeNull();
  });
});

describe('turn timeline regressions (2026-12-01 review)', () => {
  test('two requests sent close together keep their own turns', () => {
    const turns = buildWorkroomTurnTimeline({
      events: [ev('working', 300, 1), ev('working', 2_300, 2), ev('turn-finished', 60_000, 2)],
      requests: [{at: T, line: 'A'}, {at: T + 2_000, line: 'B'}],
    });
    expect(turns.map(t => [t.request, t.outcome])).toEqual([['A', null], ['B', 'finished']]);
  });
  test('a note trailing its turn is taken only when it is nearer to that turn than to the next', () => {
    // The phone started turn 1 (no note here); this Mac's request at +2s belongs to the turn that starts at +2.3s.
    const turns = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('working', 2_300, 2)], requests: [{at: T + 2_000, line: 'Mac 요청'}]});
    expect(turns.map(t => t.request)).toEqual([null, 'Mac 요청']);
    expect(buildWorkroomTurnTimeline({events: [ev('working', 0, 1)], requests: [{at: T + 40, line: '늦은 기록'}]}).map(t => t.request)).toEqual(['늦은 기록']);
  });
  test('a line sent while the session was asking is an answer: no row, and no later turn claims it', () => {
    const turns = buildWorkroomTurnTimeline({
      events: [ev('working', 0, 1), ev('needs-answer', 5_000, 1, false), ev('working', 9_000, 2, false), ev('turn-finished', 20_000, 2), ev('working', 40_000, 3), ev('turn-finished', 90_000, 3)],
      requests: [{at: T - 100, line: '첫 요청'}, {at: T + 8_000, line: 'sk-secret-token-123'}],
    });
    expect(turns.map(t => [t.request, t.outcome])).toEqual([['첫 요청', 'finished'], [null, 'finished']]);
    // The question's end was not seen here, but a request starts right after the line: it is that turn's request.
    const unseen = buildWorkroomTurnTimeline({events: [ev('working', 0, 1), ev('needs-answer', 5_000, 1, false), ev('working', 60_300, 3)], requests: [{at: T + 60_000, line: '다음 요청'}]});
    expect(unseen.map(t => t.request)).toEqual([null, '다음 요청']);
  });
  test('a reset page marks a hole: the snapshot of a later turn does not end the turn last seen open', () => {
    const store = new MemoryStorage() as unknown as Storage, id = 'session-0000009';
    recordWorkroomTurnRequest(id, '첫 요청', T - 100, store);
    recordWorkroomTurnActivity([{sessionId: id, state: 'working', since: T, turn: 1, exact: true}], T, store);
    // Hours later the cursor fell out of the host's log: a snapshot only, 90 turns on.
    const later = T + 6 * 3_600_000;
    recordWorkroomTurnActivity([{sessionId: id, state: 'turn-finished', since: later, turn: 91, exact: true}], later, store, true);
    const log = workroomTurnLog(id, store, later);
    expect(log.gaps).toEqual([later]);
    const turns = buildWorkroomTurnTimeline(log);
    expect(turns.map(t => [t.request, t.outcome, t.endedAt])).toEqual([['첫 요청', null, null]]);
    // The drawer folds the live snapshot in as one more event: still no end.
    expect(buildWorkroomTurnTimeline({...log, events: [...log.events, {state: 'turn-finished', since: later, turn: 91, exact: true}]})[0]!.endedAt).toBeNull();
    // A reset snapshot with the same input revision is the same turn: it may end it.
    const same = new MemoryStorage() as unknown as Storage;
    recordWorkroomTurnActivity([{sessionId: id, state: 'working', since: T, turn: 1, exact: true}], T, same);
    recordWorkroomTurnActivity([{sessionId: id, state: 'turn-finished', since: T + 60_000, turn: 1, exact: true}], T + 60_000, same, true);
    expect(buildWorkroomTurnTimeline(workroomTurnLog(id, same, T + 60_000))[0]!.outcome).toBe('finished');
  });
  test('a quiet-screen end does not reopen an hour later', () => {
    const turns = buildWorkroomTurnTimeline({
      events: [ev('working', 0, 1), ev('turn-finished', 60_000, 1, false), ev('idle', 65_000, 1), ev('working', 3_600_000, 1, false), ev('turn-finished', 3_900_000, 1, false)],
      requests: [{at: T - 50, line: '첫 요청'}],
    });
    expect(turns).toHaveLength(1);
    expect([turns[0]!.outcome, turns[0]!.endedAt! - turns[0]!.startedAt]).toEqual(['finished', 60_000]);
  });
  test('the jump prefers the request at the start of its line over an echo inside a reply', () => {
    const rows = [{text: '> 로그인 오류 고쳐줘', wrapped: false}, {text: '', wrapped: false}, {text: '네, 말씀하신 로그인 오류 를 보겠습니다', wrapped: false}];
    expect(findWorkroomTurnRow(rows, '로그인 오류')?.row).toBe(0);
    // With no line-start hit the words still found are used, as before.
    expect(findWorkroomTurnRow(rows.slice(1), '로그인 오류')?.row).toBe(1);
  });
  test('a wide character pushed to the next row at an odd width leaves no space in the request', async () => {
    const request = '로그인오류문구를고쳐줘그리고테스트도돌려줘';
    for (const cols of [20, 21, 22, 23, 24, 25]) {
      const term = new Terminal({cols, rows: 10, allowProposedApi: true});
      await new Promise<void>(resolve => term.write(`> ${request}\r\n`, resolve));
      const b = term.buffer.active;
      const screen = Array.from({length: b.length}, (_, i) => workroomTurnScreenRow(b.getLine(i), term.cols));
      expect([cols, findWorkroomTurnRow(screen, request)?.row]).toEqual([cols, 0]);
      term.dispose();
    }
  });
  test('the caps drop old turns whole, say so, and the count matches the rows', () => {
    const store = new MemoryStorage() as unknown as Storage, id = 'session-0000010';
    for (let i = 0; i < 100; i++) {
      const at = T + i * 100_000;
      recordWorkroomTurnRequest(id, `req ${i}`, at - 10, store);
      recordWorkroomTurnActivity([
        {sessionId: id, state: 'working', since: at, turn: i * 2 + 1, exact: true}, {sessionId: id, state: 'needs-answer', since: at + 1_000, turn: i * 2 + 1, exact: false},
        {sessionId: id, state: 'working', since: at + 2_000, turn: i * 2 + 2, exact: false}, {sessionId: id, state: 'turn-finished', since: at + 3_000, turn: i * 2 + 2, exact: true},
        {sessionId: id, state: 'idle', since: at + 4_000, turn: i * 2 + 2, exact: true}, {sessionId: id, state: 'idle', since: at + 5_000, turn: i * 2 + 2, exact: true},
      ], at + 5_000, store);
    }
    const log = workroomTurnLog(id, store, T + 100 * 100_000);
    expect(log.trimmed).toBe(true);
    const turns = buildWorkroomTurnTimeline(log);
    expect(turns.length).toBeGreaterThan(20);
    expect(turns.filter(t => t.outcome === null || t.request === null)).toEqual([]);
    expect(turns[turns.length - 1]!.request).toBe('req 99');
  });
  test('an answer is never stored, and nothing older than the age limit stays', () => {
    const store = new MemoryStorage(), id = 'session-0000011';
    recordWorkroomTurnRequest(id, 'sk-secret-token-123', T, store as unknown as Storage, true);
    noteWorkroomRequest(id, 'sk-secret-token-123', T, store as unknown as Storage, true);
    expect(store.getItem(WORKROOM_TURN_LOG_KEY)).toBeNull();
    expect(store.getItem(WORKROOM_REQUEST_PREVIEW_KEY)).toBeNull();
    recordWorkroomTurnRequest(id, '오래된 요청', T, store as unknown as Storage);
    noteWorkroomRequest(id, '오래된 요청', T, store as unknown as Storage);
    expect(workroomTurnLog(id, store as unknown as Storage, T + 1).requests).toHaveLength(1);
    expect(workroomRequestPreview(id, store as unknown as Storage, T + 1)?.first).toBe('오래된 요청');
    expect(workroomTurnLog(id, store as unknown as Storage, T + WORKROOM_TURN_LOG_MAX_AGE_MS + 1)).toEqual({events: [], requests: []});
    expect(workroomRequestPreview(id, store as unknown as Storage, T + WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS + 1)).toBeNull();
    // The next write drops the old text from storage itself.
    const later = T + WORKROOM_TURN_LOG_MAX_AGE_MS + 2;
    recordWorkroomTurnRequest('session-0000012', '새 요청', later, store as unknown as Storage);
    noteWorkroomRequest('session-0000012', '새 요청', later, store as unknown as Storage);
    expect(store.getItem(WORKROOM_TURN_LOG_KEY)).not.toContain('오래된 요청');
    expect(store.getItem(WORKROOM_REQUEST_PREVIEW_KEY)).not.toContain('오래된 요청');
  });
});
