/**
 * 「이번 턴 변경」 strip (M4 ⑥, 2026-12-05): the model picks only the latest ended turn's own answer, and the client keeps the
 * last answer per session in memory so the strip shows files without a second ask. src/workroomTurnEndStripModel.ts,
 * src/workroomTurnChangesClient.ts.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {askWorkroomTurnChanges, lastWorkroomTurnChanges, loadWorkroomTurnChanges, setWorkroomTurnChangesTransportForTests, subscribeWorkroomTurnChanges,
  WORKROOM_TURN_CHANGE_MEMORY_SESSIONS, WORKROOM_TURN_CHANGE_RETRY_MS} from '../src/workroomTurnChangesClient';
import {workroomTurnEndStrip, WORKROOM_TURN_END_STRIP_FILES} from '../src/workroomTurnEndStripModel';
import {WORKROOM_TURN_CHANGE_SKIP_TEXT, type WorkroomTurnChangeSummary} from '../src/workroomTurnChangesProtocol';
import {recordWorkroomTurnActivity, WORKROOM_TURN_LOG_KEY} from '../src/workroomTurnLog';
import type {WorkroomTurn} from '../src/workroomTurnModel';

const T = Date.UTC(2026, 11, 5, 5, 0, 0);
const SESSION = 'session-strip-0001';
const turn = (index: number, startedAt: number, endedAt: number | null, outcome: WorkroomTurn['outcome']): WorkroomTurn =>
  ({key: `${startedAt}:${index}`, index, request: null, startedAt, endedAt, endExact: true, outcome, laterSameRequest: 0, changes: null});
const files = (n: number) => Array.from({length: n}, (_, i) => ({path: `src/file-${i + 1}.ts`, added: i, deleted: 1}));
const summary = (startedAt: number, at: number, n: number, extra: Partial<WorkroomTurnChangeSummary> = {}): WorkroomTurnChangeSummary =>
  ({startedAt, at, files: n, added: 12, deleted: 4, exactLines: true, committed: false, list: files(Math.min(n, 50)), ...(n > 50 ? {truncated: true} : {}), ...extra});

afterEach(() => setWorkroomTurnChangesTransportForTests(null));

describe('workroomTurnEndStrip', () => {
  test('only the latest turn, only once it ended, only with an answer taken at or after that end', () => {
    const ended = [turn(1, T, T + 60_000, 'finished'), turn(2, T + 90_000, T + 150_000, 'finished')];
    const answers = [summary(T, T + 60_100, 2), summary(T + 90_000, T + 150_200, 3)];
    const strip = workroomTurnEndStrip(SESSION, ended, answers);
    expect(strip).toMatchObject({kind: 'files', turnIndex: 2, startedAt: T + 90_000, key: `${SESSION}:${T + 90_000}:${T + 150_000}`, label: '파일 3개 · +12 −4', more: 0});
    expect(strip?.kind === 'files' && strip.shown.map(file => file.path)).toEqual(['src/file-1.ts', 'src/file-2.ts', 'src/file-3.ts']);
    // A newer turn running, or waiting for an answer: no strip (the earlier turn's files are in the timeline).
    expect(workroomTurnEndStrip(SESSION, [...ended, turn(3, T + 200_000, null, 'running')], answers)).toBeNull();
    expect(workroomTurnEndStrip(SESSION, [...ended, turn(3, T + 200_000, null, 'needs-answer')], answers)).toBeNull();
    // An end with no recorded outcome is not a seen end.
    expect(workroomTurnEndStrip(SESSION, [turn(1, T, T + 10, null)], answers)).toBeNull();
    // The count was taken before this end (a reopened turn's earlier count): not this end's, so nothing.
    expect(workroomTurnEndStrip(SESSION, [turn(2, T + 90_000, T + 900_000, 'finished')], answers)).toBeNull();
    // No answer yet, or none for this turn.
    expect(workroomTurnEndStrip(SESSION, ended, null)).toBeNull();
    expect(workroomTurnEndStrip(SESSION, ended, [summary(T, T + 60_100, 2)])).toBeNull();
    expect(workroomTurnEndStrip(SESSION, [], answers)).toBeNull();
  });

  test('a turn that changed nothing, or a folder outside git, shows nothing; any other skip shows the host\'s own sentence', () => {
    const ended = [turn(1, T, T + 60_000, 'finished')];
    expect(workroomTurnEndStrip(SESSION, ended, [summary(T, T + 60_000, 0, {list: []})])).toBeNull();
    expect(workroomTurnEndStrip(SESSION, ended, [{startedAt: T, at: T + 60_000, skipped: 'not-git'}])).toBeNull();
    for (const skipped of ['too-many', 'huge', 'timeout', 'switched'] as const)
      expect(workroomTurnEndStrip(SESSION, ended, [{startedAt: T, at: T + 60_000, skipped}])).toEqual(
        {kind: 'skipped', key: `${SESSION}:${T}:${T + 60_000}`, turnIndex: 1, startedAt: T, text: WORKROOM_TURN_CHANGE_SKIP_TEXT[skipped]});
    // An interrupted or failed turn still changed files: the strip is about the folder, not the outcome.
    expect(workroomTurnEndStrip(SESSION, [turn(1, T, T + 60_000, 'interrupted')], [summary(T, T + 60_000, 1)])?.kind).toBe('files');
  });

  test(`at most ${WORKROOM_TURN_END_STRIP_FILES} files; the rest are counted, the list's cut included; lower-bound totals say so`, () => {
    const ended = [turn(1, T, T + 60_000, 'finished')];
    const nine = workroomTurnEndStrip(SESSION, ended, [summary(T, T + 60_000, 9)]);
    expect(nine?.kind === 'files' && [nine.shown.length, nine.more, nine.files.length]).toEqual([6, 3, 9]);
    const many = workroomTurnEndStrip(SESSION, ended, [summary(T, T + 60_000, 80)]);
    expect(many?.kind === 'files' && [many.shown.length, many.more]).toEqual([6, 74]);
    const lower = workroomTurnEndStrip(SESSION, ended, [summary(T, T + 60_000, 2, {exactLines: false, committed: true})]);
    expect(lower).toMatchObject({label: '파일 2개 · +12 −4 이상', exactLines: false, committed: true});
  });
});

describe('the last answer in this window', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const reply = (sessionId: string, turns: WorkroomTurnChangeSummary[]) => ({turnChanges: {sessionId, turns}});

  test('an ask fills it once per end; the strip and the drawer seeing the same end ask the host once', async () => {
    let calls = 0;
    setWorkroomTurnChangesTransportForTests(async sessionId => { calls++; return reply(sessionId, [summary(T, T + 60_100, 3)]); });
    let heard = 0;
    const off = subscribeWorkroomTurnChanges(() => heard++);
    try {
      const later: number[] = [];
      // The strip's useWorkroomTurns and the drawer's both call this for the same end.
      askWorkroomTurnChanges(SESSION, [{startedAt: T, endedAt: T + 60_000}], (_w, ms) => later.push(ms));
      askWorkroomTurnChanges(SESSION, [{startedAt: T, endedAt: T + 60_000}], (_w, ms) => later.push(ms));
      await settle();
      expect([calls, later, heard]).toEqual([1, [], 1]);
      expect(lastWorkroomTurnChanges(SESSION)?.[0]?.list?.map(file => file.path)).toEqual(['src/file-1.ts', 'src/file-2.ts', 'src/file-3.ts']);
      expect(lastWorkroomTurnChanges('session-other-0001')).toBeNull();
    } finally { off(); }
  });

  test('a count still missing gets the one later ask, never a third; a failed ask keeps the previous answer', async () => {
    let calls = 0, answer: () => unknown = () => reply(SESSION, []);
    setWorkroomTurnChangesTransportForTests(async () => { calls++; return answer(); });
    const later: (() => void)[] = [];
    askWorkroomTurnChanges(SESSION, [{startedAt: T, endedAt: T + 60_000}], work => later.push(work));
    await settle();
    expect([calls, later.length]).toEqual([1, 1]);
    answer = () => reply(SESSION, [summary(T, T + 60_100, 2)]);
    later[0]!();
    await settle();
    expect([calls, later.length, lastWorkroomTurnChanges(SESSION)?.length]).toEqual([2, 1, 1]);
    answer = () => { throw new Error('offline'); };
    expect(await loadWorkroomTurnChanges(SESSION)).toBeNull();
    expect(lastWorkroomTurnChanges(SESSION)?.[0]?.files).toBe(2);
    expect(WORKROOM_TURN_CHANGE_RETRY_MS).toBe(6_000);
  });

  test(`at most ${WORKROOM_TURN_CHANGE_MEMORY_SESSIONS} sessions are kept, the least recently answered goes first; a reset forgets all`, async () => {
    setWorkroomTurnChangesTransportForTests(async sessionId => reply(sessionId, [summary(T, T + 1, 1)]));
    for (let i = 0; i <= WORKROOM_TURN_CHANGE_MEMORY_SESSIONS; i++) await loadWorkroomTurnChanges(`session-cap-${String(i).padStart(4, '0')}`);
    expect(lastWorkroomTurnChanges('session-cap-0000')).toBeNull();
    expect(lastWorkroomTurnChanges(`session-cap-${String(WORKROOM_TURN_CHANGE_MEMORY_SESSIONS).padStart(4, '0')}`)).not.toBeNull();
    setWorkroomTurnChangesTransportForTests(null);
    expect(lastWorkroomTurnChanges('session-cap-0001')).toBeNull();
  });

  test('paths stay in memory: browser storage keeps only the numbers', async () => {
    const map = new Map<string, string>();
    const store = {get length() { return map.size; }, clear: () => map.clear(), getItem: (k: string) => map.get(k) ?? null, key: (i: number) => [...map.keys()][i] ?? null,
      removeItem: (k: string) => { map.delete(k); }, setItem: (k: string, v: string) => { map.set(k, v); }};
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {value: store, configurable: true, writable: true});
    try {
      const now = Date.now();
      recordWorkroomTurnActivity([{sessionId: SESSION, state: 'working', since: now - 60_000, turn: 1, exact: true},
        {sessionId: SESSION, state: 'turn-finished', since: now - 1_000, turn: 1, exact: true}], now, store as unknown as Storage);
      setWorkroomTurnChangesTransportForTests(async () => reply(SESSION, [{...summary(now - 60_000, now - 900, 1), list: [{path: 'src/secret-plan.ts', added: 3, deleted: 0}]}]));
      await loadWorkroomTurnChanges(SESSION);
      expect(lastWorkroomTurnChanges(SESSION)?.[0]?.list?.[0]?.path).toBe('src/secret-plan.ts');
      const raw = map.get(WORKROOM_TURN_LOG_KEY) ?? '';
      expect(raw).toContain('"changes"');
      expect(raw).not.toContain('secret-plan');
    } finally {
      if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete (globalThis as {localStorage?: unknown}).localStorage;
    }
  });
});

// Review 2026-12-05: in a narrow or short pop-out the strip covered most of the terminal (69–86%) and pushed 닫기 under its own
// scroll; closing dropped the keyboard to <body>; nothing announced it, and the composer keeps Tab, so no key reached it.
// The screen checks are tests/workroom-turn-end-strip.e2e.mjs (700×560, 640×700, ⌘K); this keeps the shape they rely on.
describe('the strip on a short surface and from the keyboard (source shape)', () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
  test('a share of the surface: half at most (narrow: 45%), the list scrolls under a header that holds 닫기', () => {
    const css = read('WorkroomTurnEndStrip.css');
    expect(css).toContain('max-height:min(calc(100% - 16px), max(50%, 128px))');
    expect(css).toMatch(/@media \(max-width:760px\) \{ \.workroom-turn-end-strip \{[^}]*max-height:max\(45%, 72px\)/);
    expect(css).toMatch(/\.workroom-turn-end-strip-list \{[^}]*min-height:0; overflow:auto;/);
    const strip = read('WorkroomTurnEndStrip.tsx');
    expect(strip).toContain('{closeButton}\n      </header>');
    expect(strip).not.toContain('<footer');
    expect(strip).toContain('<li className="workroom-turn-end-strip-more-row">');
  });
  test('it says so politely, gives the keyboard back on close, and the ⌘K finder leads to its files', () => {
    const strip = read('WorkroomTurnEndStrip.tsx');
    expect(strip).toContain('role="status" aria-live="polite" data-testid="workroom-turn-end-strip-live"');
    expect(strip).toContain('const close = () => { dismiss(view.key); onDismiss?.(); };');
    const panel = read('AiTerminalPanel.tsx');
    expect(panel).toContain('onDismiss={turnEndDismissed} onShownChange={setTurnEndShown}');
    expect(panel).toContain("...(turnsAvailable&&turnEndShown?[{id:'turn-end-files',label:'이번 턴 변경 파일로 이동'");
    expect(panel).toContain('else terminalComposer.current?.focus({preventScroll:true});');
    // The first file, not 닫기 (which comes first in the strip, in its header).
    expect(panel).toContain(`const focusTurnEndFiles=()=>(panel.current?.querySelector<HTMLElement>('[data-testid="workroom-turn-end-strip-file"]')??`);
  });
});
