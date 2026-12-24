/**
 * M5-6: the Mac's encrypted 14-day Workroom turn store (src/workroomTurnStore.ts) and its sink — design §10.1 ①–⑫.
 * A temp APP_DATA_DIR, a fake key provider (a Map-like slot that can say «none» or throw, counting calls), a fake clock and
 * a fake tmutil (calls recorded only). No real Keychain, tmutil, CLI, app, phone or network.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WorkroomTurnSink, WorkroomTurnStore, WORKROOM_TURN_KEY_HOLD_MS, WORKROOM_TURN_STORE_DIR, WORKROOM_TURN_STORE_KEY_NAMESPACE,
  WORKROOM_TURN_STORE_RETENTION_MS, workroomTurnRowId, workroomTurnSegmentKey, type WorkroomTmutil, type WorkroomTurnSegment,
} from '../src/workroomTurnStore';
import type { WorkroomHistoryTurnRow } from '../src/workroomHistoryTurnsHost';
import type { PromptGuideKeyProvider } from '../src/promptGuideKeyProvider';
import { WorkroomConversationJournal } from '../src/workroomConversationJournal';
import { WorkroomConversationService } from '../src/workroomConversationService';
import { workroomSessionContext } from '../src/workroomConversationIdentity';
import { WorkroomPhoneTurnsRecorder } from '../src/workroomPhoneTurnsRecorder';
import { WorkroomTurnChanges, WORKROOM_TURN_CHANGE_READ_WAIT_MS, type WorkroomTurnGitRun, type WorkroomTurnGitRunner } from '../src/workroomTurnChanges';
import type { WorkroomSessionContext } from '../src/workroomConversationHost';
import type { AiTerminalAgent } from '../src/aiTerminalProtocol';

const DAY = 24 * 3600_000;
const directories: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* closed */ } } for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The Keychain as the store sees it: survives «reboots» (new store instances), can be missing or locked. */
function keychain(initial: Buffer | null = null) {
  const slot = { key: initial, locked: false, reads: 0, creates: 0 };
  const keys: PromptGuideKeyProvider = {
    async read() { slot.reads++; if (slot.locked) throw new Error('locked'); return slot.key ? Buffer.from(slot.key) : null; },
    async create() { slot.creates++; slot.key = randomBytes(32); return Buffer.from(slot.key); },
  };
  return { slot, keys };
}

function fixture(options: { key?: Buffer | null; platform?: string; tmutilOk?: boolean; excluded?: boolean; limits?: { rows?: number; bytes?: number } } = {}) {
  const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-turn-store-'))); directories.push(appDataDir);
  let clock = Date.parse('2026-12-01T00:00:00.000Z');
  const kc = keychain(options.key === undefined ? randomBytes(32) : options.key);
  const tmutilCalls: string[][] = [];
  const tmutil: WorkroomTmutil = async args => { tmutilCalls.push(args); return { ok: options.tmutilOk ?? true, stdout: args[0] === 'isexcluded' && options.excluded ? `[Excluded]    ${args[1]}` : '' }; };
  const open = () => {
    const store = new WorkroomTurnStore({ appDataDir, keys: kc.keys, now: () => clock, platform: options.platform ?? 'darwin', tmutil, pruneEveryMs: 0, limits: options.limits });
    closers.push(() => store.close());
    return store;
  };
  return { appDataDir, kc, tmutilCalls, open, advance: (ms: number) => { clock += ms; }, at: () => clock, set: (ms: number) => { clock = ms; } };
}
const segment = (sessionId: string = randomUUID(), conversationId: string = randomUUID()): WorkroomTurnSegment => ({ conversationId, sessionId });
const turn = (startedAt: number, extra: Partial<WorkroomHistoryTurnRow> = {}): WorkroomHistoryTurnRow => ({
  request: `요청 ${startedAt}`, startedAt, endedAt: startedAt + 5000, endExact: true, outcome: 'finished', files: 1, answer: `답 ${startedAt}`, ...extra,
});
const bytes = (path: string) => readFileSync(path);
const has = (file: Buffer, text: string | Uint8Array) => file.includes(typeof text === 'string' ? Buffer.from(text, 'utf8') : Buffer.from(text));
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('① ② the file holds no plaintext, and a row opens only in its own place', () => {
  test('requests, answers, conversation and session ids never appear in the file bytes', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const at = f.at() - 60_000;
    await store.write(seg, [turn(at, { request: '비밀요청-ALPHA-7731', answer: '비밀답변-BRAVO-9912' }), turn(at + 10_000, { request: 'plain request DELTA-4410', answer: 'plain answer ECHO-5521' })]);
    const file = bytes(store.path);
    for (const secret of ['비밀요청-ALPHA-7731', '비밀답변-BRAVO-9912', 'DELTA-4410', 'ECHO-5521', seg.conversationId, seg.sessionId]) expect(has(file, secret)).toBe(false);
    expect((await store.read(seg))).toEqual({ state: 'ok', turns: [turn(at, { request: '비밀요청-ALPHA-7731', answer: '비밀답변-BRAVO-9912' }), turn(at + 10_000, { request: 'plain request DELTA-4410', answer: 'plain answer ECHO-5521' })] });
    // The plaintext columns: two hashes, an ordinal, two times, a byte count.
    const db = new Database(store.path, { readonly: true });
    const row = db.query('SELECT * FROM turn_rows ORDER BY started_at LIMIT 1').get() as Record<string, unknown>;
    db.close();
    expect(Object.keys(row).sort()).toEqual(['body', 'bytes', 'expires_at', 'nonce', 'row_id', 'segment_key', 'started_at', 'tag', 'turn_ordinal']);
    expect(row.segment_key).toBe(workroomTurnSegmentKey(seg.sessionId));
    expect(row.row_id).toBe(workroomTurnRowId(seg.sessionId, at, 0));
  });
  test('swapped bodies, a row moved to another conversation or segment, or a changed time do not open — skipped, never «locked»', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const at = f.at() - 60_000, three = [turn(at), turn(at + 10_000), turn(at + 20_000)];
    await store.write(seg, three);
    const db = new Database(store.path);
    const rows = db.query('SELECT row_id,nonce,body,tag FROM turn_rows ORDER BY started_at').all() as { row_id: string; nonce: Uint8Array; body: Uint8Array; tag: Uint8Array }[];
    const put = db.query('UPDATE turn_rows SET nonce=?,body=?,tag=? WHERE row_id=?');
    put.run(rows[1]!.nonce, rows[1]!.body, rows[1]!.tag, rows[0]!.row_id);
    put.run(rows[0]!.nonce, rows[0]!.body, rows[0]!.tag, rows[1]!.row_id);
    db.close();
    expect(await store.read(seg)).toEqual({ state: 'ok', turns: [three[2]!] });
    // The same rows read as another conversation's, or moved under another session of this one: nothing opens.
    expect(await store.read({ ...seg, conversationId: randomUUID() })).toEqual({ state: 'none' });
    const other = segment(randomUUID(), seg.conversationId), moved = new Database(store.path);
    moved.query('UPDATE turn_rows SET segment_key=?').run(workroomTurnSegmentKey(other.sessionId)); moved.close();
    expect(await store.read(other)).toEqual({ state: 'none' });
    const back = new Database(store.path); back.query('UPDATE turn_rows SET segment_key=?').run(workroomTurnSegmentKey(seg.sessionId)); back.close();
    expect(await store.read(seg)).toEqual({ state: 'ok', turns: [three[2]!] });
    // A changed plaintext time is caught by the AAD.
    const db2 = new Database(store.path); db2.query('UPDATE turn_rows SET started_at=started_at+1 WHERE row_id=?').run(rows[2]!.row_id); db2.close();
    expect(await store.read(seg)).toEqual({ state: 'none' });
    expect(store.state).toBe('ready');
  });
});

describe('③ ④ a missing or another key never replaces the store’s key', () => {
  test('an existing store whose key is gone is locked: no key is made, the file is unchanged, pruning goes on', async () => {
    const f = fixture(), first = f.open(), seg = segment();
    await first.write(seg, [turn(f.at() - 60_000)]); first.close();
    f.kc.slot.key = null; // the Keychain entry is gone
    const before = sha(join(f.appDataDir, WORKROOM_TURN_STORE_DIR, 'turns.sqlite'));
    const second = f.open();
    await second.write(seg, [turn(f.at() - 30_000)]);
    expect(await second.read(seg)).toEqual({ state: 'locked' });
    expect(second.state).toBe('locked');
    expect(f.kc.slot.creates).toBe(0); // no key is ever made over an existing store
    expect(sha(second.path)).toBe(before);
    f.advance(15 * DAY);
    expect(second.prune()).toBe(1);
  });
  test('another key is «locked»; 「지우고 새로 시작」 removes the file only and never writes a key', async () => {
    const f = fixture(), first = f.open(), seg = segment();
    await first.write(seg, [turn(f.at() - 60_000)]); first.close();
    f.kc.slot.key = randomBytes(32); // another key under the same name (a restored or replaced Keychain)
    const second = f.open();
    expect(await second.read(seg)).toEqual({ state: 'locked' });
    await second.write(seg, [turn(f.at() - 30_000)]);
    expect(await second.read(seg)).toEqual({ state: 'locked' });
    const creates = f.kc.slot.creates, key = Buffer.from(f.kc.slot.key!);
    await second.resetFile();
    expect(second.state).toBe('empty');
    expect(lstatSync(second.root).isDirectory()).toBe(true);
    await second.write(seg, [turn(f.at() - 10_000)]);
    expect(await second.read(seg)).toEqual({ state: 'ok', turns: [turn(f.at() - 10_000)] });
    expect(f.kc.slot.creates).toBe(creates);
    expect(f.kc.slot.key!.equals(key)).toBe(true);
  });
  test('a first write with no key anywhere makes one key, under the lock', async () => {
    const f = fixture({ key: null }), store = f.open(), seg = segment();
    expect(await store.read(seg)).toEqual({ state: 'none' }); // reading never makes a key
    expect(f.kc.slot.creates).toBe(0);
    await store.write(seg, [turn(f.at() - 1000)]);
    expect(f.kc.slot.creates).toBe(1);
    expect((await store.read(seg)).state).toBe('ok');
  });
  // 2026-12-06: a create that failed (no default keychain under a scratch HOME) went again at every turn's end, and on a Mac
  // each attempt opened one more keychain window.
  test('a create that fails is not tried again for a minute; then a write makes the key', async () => {
    const f = fixture({ key: null }), store = f.open(), seg = segment();
    const makeKey = f.kc.keys.create.bind(f.kc.keys);
    let attempts = 0, failing = true;
    f.kc.keys.create = async () => { attempts++; if (failing) throw new Error('fixture: no default keychain'); return makeKey(); };
    await store.write(seg, [turn(f.at() - 3000)]);
    expect(attempts).toBe(1);
    await store.write(seg, [turn(f.at() - 2000)]);
    f.advance(59_000);
    await store.write(seg, [turn(f.at() - 1000)]);
    expect(attempts).toBe(1);
    failing = false;
    f.advance(2_000);
    await store.write(seg, [turn(f.at() - 1000)]);
    expect(attempts).toBe(2);
    expect((await store.read(seg)).state).toBe('ok');
  });
});

describe('⑤ ⑥ every turn expires on its own day, without the key, and leaves no ciphertext behind', () => {
  test('a 15-day segment: day 1 goes, day 15 stays; 14 days − 1 ms stays, + 1 ms goes; the key may throw', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const day1 = f.at();
    const t1 = turn(day1, { endedAt: day1 });
    await store.write(seg, [t1]);
    f.advance(14 * DAY - 1); // the session still runs; its memory still holds day 1
    const day15 = f.at();
    const t15 = turn(day15, { endedAt: day15 });
    await store.write(seg, [t1, t15]);
    expect(store.prune()).toBe(0);
    expect((await store.read(seg)) as unknown).toEqual({ state: 'ok', turns: [t1, t15] });
    f.kc.slot.locked = true; f.advance(2); // 14 days + 1 ms after day 1; the Keychain is locked
    const fresh = f.open(); // opening prunes
    expect(fresh.prune()).toBe(0);
    store.close();
    f.kc.slot.locked = false;
    expect(await f.open().read(seg)).toEqual({ state: 'ok', turns: [t15] });
    // The memory still holds day 1: writing the session again never brings it back.
    const again = f.open();
    await again.write(seg, [t1, t15]);
    expect(await again.read(seg)).toEqual({ state: 'ok', turns: [t15] });
  });
  test('after pruning, the expired rows’ nonce, tag and body bytes are gone from the file, and the file shrank', async () => {
    const f = fixture(), store = f.open(), old = segment(), kept = segment();
    const at = f.at();
    const many = Array.from({ length: 60 }, (_, i) => turn(at + i * 1000, { endedAt: at + i * 1000, answer: `오래된 답 ${i} `.repeat(120) }));
    await store.write(old, many);
    const db = new Database(store.path, { readonly: true });
    const sealed = db.query('SELECT nonce,body,tag FROM turn_rows').all() as { nonce: Uint8Array; body: Uint8Array; tag: Uint8Array }[];
    db.close();
    f.advance(10 * DAY);
    await store.write(kept, [turn(f.at(), { endedAt: f.at() })]);
    const before = statSync(store.path).size;
    f.advance(5 * DAY);
    expect(store.prune()).toBe(60);
    const file = bytes(store.path);
    expect(file.length).toBeLessThan(before);
    for (const row of sealed) { expect(has(file, row.body)).toBe(false); expect(has(file, row.tag)).toBe(false); expect(has(file, row.nonce)).toBe(false); }
    expect((await store.read(kept)).state).toBe('ok');
  });
});

describe('⑦ ⑧ the ceiling and the folder', () => {
  test('over 40,000 rows (here 5) or 64 MB (here 1 B), the rows that would expire first go first — never the write’s own', async () => {
    const f = fixture({ limits: { rows: 5 } }), store = f.open(), a = segment(), b = segment();
    const at = f.at() - 3600_000;
    const turnsA = [0, 1, 2].map(i => turn(at + i * 60_000, { endedAt: at + i * 60_000 }));
    await store.write(a, turnsA);
    const turnsB = [3, 4, 5].map(i => turn(at + i * 60_000, { endedAt: at + i * 60_000 }));
    await store.write(b, turnsB);
    expect(store.evicted).toBe(1);
    expect(await store.read(a)).toEqual({ state: 'ok', turns: turnsA.slice(1) });
    expect(await store.read(b)).toEqual({ state: 'ok', turns: turnsB });
    const g = fixture({ limits: { bytes: 1 } }), small = g.open(), c = segment(), d = segment();
    const at2 = g.at() - 3600_000, ten = Array.from({ length: 10 }, (_, i) => turn(at2 + i * 1000, { endedAt: at2 + i * 1000 }));
    await small.write(c, ten);
    expect(small.evicted).toBe(0); // a write's own rows are never its eviction
    expect(await small.read(c)).toEqual({ state: 'ok', turns: ten });
    await small.write(d, [turn(at2 + 60_000, { endedAt: at2 + 60_000 })]);
    expect(small.evicted).toBe(10);
    expect(await small.read(c)).toEqual({ state: 'none' });
    expect((await small.read(d)).state).toBe('ok');
  });
  test('the folder is 0700 and the file 0600; a link, a hard link, a shared folder are refused', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    await store.write(seg, [turn(f.at() - 1000)]);
    expect(statSync(store.root).mode & 0o777).toBe(0o700);
    expect(statSync(store.path).mode & 0o777).toBe(0o600);
    // A hard link to the file.
    linkSync(store.path, join(f.appDataDir, 'copy.sqlite'));
    await expect(store.write(seg, [turn(f.at() - 500)])).rejects.toThrow('턴 기록 저장소의 접근 권한을 확인하세요.');
    rmSync(join(f.appDataDir, 'copy.sqlite'));
    // A folder others can read.
    chmodSync(store.root, 0o755);
    await expect(store.write(seg, [turn(f.at() - 400)])).rejects.toThrow('턴 기록 저장소의 접근 권한을 확인하세요.');
    chmodSync(store.root, 0o700);
    // The file as a link.
    const g = fixture(), linked = g.open();
    mkdirSync(linked.root, { mode: 0o700 });
    writeFileSync(join(g.appDataDir, 'elsewhere.sqlite'), '');
    symlinkSync(join(g.appDataDir, 'elsewhere.sqlite'), linked.path);
    await expect(linked.write(seg, [turn(g.at() - 1000)])).rejects.toThrow('턴 기록 저장소의 접근 권한을 확인하세요.');
    // The folder as a link.
    const h = fixture(), other = join(h.appDataDir, 'other'); mkdirSync(other, { mode: 0o700 });
    symlinkSync(other, join(h.appDataDir, WORKROOM_TURN_STORE_DIR));
    await expect(h.open().write(seg, [turn(h.at() - 1000)])).rejects.toThrow('턴 기록 저장소의 접근 권한을 확인하세요.');
  });
});

describe('⑨ ⑩ what the sink never writes', () => {
  function live(store: () => WorkroomTurnStore) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-turn-sink-'))); directories.push(root);
    const cwd = join(root, 'project'); mkdirSync(cwd);
    const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex') };
    let clock = Date.parse('2026-12-04T05:00:00.000Z');
    const now = () => new Date(clock).toISOString();
    const journal = new WorkroomConversationJournal(root, now, 'boot-aaaa-0001', { build: '700', pid: 4_000_000, alive: () => false, osBootedAt: () => clock - DAY });
    closers.push(() => journal.close());
    const service = new WorkroomConversationService({ appDataDir: root, journal, platform: 'darwin', contexts: () => [], tickMs: 0, now: () => clock,
      prepare: async () => { throw new Error('unused'); }, launch: async () => { throw new Error('unused'); } });
    closers.push(() => service.shutdown());
    const s = store();
    let recorder!: WorkroomPhoneTurnsRecorder;
    const sink = new WorkroomTurnSink({ store: s, segment: id => service.turnSegment(id), turns: async id => recorder.history(id), batchMs: 3600_000, followUpMs: [3600_000] });
    closers.push(() => sink.close());
    recorder = new WorkroomPhoneTurnsRecorder((id, urgent, ended) => sink.notify(id, urgent, ended));
    const context = (agent: AiTerminalAgent, extra: Partial<WorkroomSessionContext> = {}): WorkroomSessionContext => {
      const summary = { id: randomUUID(), targetId: 'project-target-001', agent, state: 'running' as const, createdAt: now(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default' };
      return { ...workroomSessionContext(summary, cwd, env, false, agent === 'claude' ? summary.id : undefined), ...extra };
    };
    const say = async (sessionId: string, request: string, answer: string, turnNo: number) => {
      const at = clock; clock += 1000;
      recorder.request(sessionId, request, at);
      recorder.observe({ sessionId, state: 'working', since: at + 10, turn: turnNo, exact: true } as any);
      clock += 5000;
      recorder.observe({ sessionId, state: 'turn-finished', since: clock, turn: turnNo, exact: true } as any);
      recorder.answer(sessionId, turnNo, answer);
      clock += 1000;
      await tick(); await sink.flush(sessionId);
    };
    return { journal, service, recorder, sink, store: s, context, say };
  }
  test('a line typed while the CLI asked a question, a restricted (USE) session and a generic CLI never reach the file', async () => {
    const f = fixture(), store = f.open(), w = live(() => store);
    const normal = w.context('claude'); w.service.started(normal);
    await w.say(normal.summary.id, '보통 요청 FOXTROT-1001', '보통 답 GOLF-2002', 1);
    // An answer to the CLI's own question (a code, a token): recorded nowhere.
    w.recorder.request(normal.summary.id, '질문에 답한 줄 HOTEL-3003', Date.now(), true);
    await tick(); await w.sink.flush(normal.summary.id);
    // USE: the service keeps no record of it; even a journal row marked restricted is refused by turnSegment.
    const use = w.context('claude', { restricted: true }); w.service.started(use);
    await w.say(use.summary.id, '제한 요청 INDIA-4004', '제한 답 JULIET-5005', 1);
    const marked = w.context('codex', { restricted: true }); w.journal.started(marked);
    expect(w.service.turnSegment(marked.summary.id)).toBeNull();
    await w.say(marked.summary.id, '제한 기록 KILO-6006', '제한 기록 답 LIMA-7007', 1);
    // A generic agent CLI.
    const generic = w.context('gemini' as AiTerminalAgent); w.service.started(generic);
    expect(w.service.turnSegment(generic.summary.id)).toBeNull();
    await w.say(generic.summary.id, '일반 CLI 요청 MIKE-8008', '일반 CLI 답 NOVEMBER-9009', 1);
    const file = bytes(store.path);
    expect(has(file, 'FOXTROT-1001')).toBe(false); // sealed, not plain
    for (const text of ['HOTEL-3003', 'INDIA-4004', 'JULIET-5005', 'KILO-6006', 'LIMA-7007', 'MIKE-8008', 'NOVEMBER-9009']) expect(has(file, text)).toBe(false);
    const db = new Database(store.path, { readonly: true });
    const keys = (db.query('SELECT DISTINCT segment_key FROM turn_rows').all() as { segment_key: string }[]).map(row => row.segment_key);
    db.close();
    expect(keys).toEqual([workroomTurnSegmentKey(normal.summary.id)]);
    const seg = w.service.turnSegment(normal.summary.id)!;
    const stored = await store.read(seg);
    expect(stored.state === 'ok' && stored.turns.map(t => [t.request, t.answer])).toEqual([['보통 요청 FOXTROT-1001', '보통 답 GOLF-2002']]);
  });
  test('R4: a resumed segment that sorts first (the clock went back) leaves the earlier segment’s turns readable', async () => {
    const f = fixture(), store = f.open(), w = live(() => store);
    const first = w.context('claude'); w.service.started(first);
    await w.say(first.summary.id, '첫 요청 OSCAR-1101', '첫 답 PAPA-2202', 1);
    const conversationId = w.journal.forSession(first.summary.id)!.id;
    w.journal.observe({ ...first, summary: { ...first.summary, state: 'exited' } }, null);
    // The Mac's clock went back an hour: the resumed session's start sorts before the first one's.
    const base = w.context('claude');
    const resumed = { ...base, summary: { ...base.summary, createdAt: new Date(Date.parse(first.summary.createdAt) - 3600_000).toISOString() } };
    w.service.started(resumed, conversationId);
    expect(w.journal.segmentsOf(conversationId).map(s => s.sessionId)).toEqual([resumed.summary.id, first.summary.id]);
    const stored = await store.read(w.service.turnSegment(first.summary.id)!);
    expect(stored.state === 'ok' && stored.turns.map(t => [t.request, t.answer])).toEqual([['첫 요청 OSCAR-1101', '첫 답 PAPA-2202']]);
  });
});

describe('R1 R2 the ceiling keeps the newest rows, and a trimmed memory never takes back what is stored', () => {
  /** The store's own measure, read beside it: live pages, the file, the row count. */
  const measure = (path: string) => {
    const db = new Database(path, { readonly: true });
    try {
      const pages = (db.query('PRAGMA page_count').get() as { page_count: number }).page_count;
      const free = (db.query('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
      const size = (db.query('PRAGMA page_size').get() as { page_size: number }).page_size;
      return { live: (pages - free) * size, file: pages * size, rows: (db.query('SELECT COUNT(*) AS n FROM turn_rows').get() as { n: number }).n };
    } finally { db.close(); }
  };
  test('R1: past the byte ceiling each write evicts only what it must — the newest rows stay and the count holds', async () => {
    const limit = 200_000, f = fixture({ limits: { bytes: limit } }), store = f.open();
    const at = f.at() - 3 * DAY, segs: WorkroomTurnSegment[] = [], counts: number[] = [];
    for (let i = 0; i < 160; i++) {
      const seg = segment(); segs.push(seg);
      await store.write(seg, [turn(at + i * 60_000, { endedAt: at + i * 60_000, answer: `답 ${String(i).padStart(3, '0')} `.repeat(330) })]);
      const m = measure(store.path); counts.push(m.rows);
      expect(m.live).toBeLessThanOrEqual(limit);
      expect(m.file).toBeLessThanOrEqual(limit); // the freed pages went back too
    }
    const crossed = counts.findIndex((n, i) => i > 0 && n <= counts[i - 1]!);
    expect(crossed).toBeGreaterThan(0);
    // Each later write adds a row and takes about one: the count holds instead of falling 10% a write.
    expect(Math.min(...counts.slice(crossed))).toBeGreaterThanOrEqual(Math.floor(counts[crossed]! * 0.8));
    for (const seg of segs.slice(-20)) expect((await store.read(seg)).state).toBe('ok');
    expect(await store.read(segs[0]!)).toEqual({ state: 'none' }); // the oldest went first
    // A running turn rewritten again and again at the ceiling: kept, and the count still holds.
    const running = segment(), startedAt = f.at() - 1000, before = measure(store.path).rows;
    for (let k = 0; k < 15; k++) { f.advance(1000); await store.write(running, [turn(startedAt, { endedAt: null, outcome: 'running', answer: null, request: `진행 ${k}` })]); }
    expect((await store.read(running)).state).toBe('ok');
    expect(measure(store.path).rows).toBeGreaterThanOrEqual(before - 2);
  });
  test('R2: answers past the memory’s 24 and file counts it dropped stay stored; a newer value still replaces one', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const at = f.at() - DAY;
    const all = Array.from({ length: 30 }, (_, i) => turn(at + i * 60_000, { endedAt: at + i * 60_000 + 5000, answer: `답 ${i}`, files: i }));
    // The recorder's view after each turn: answers for the last 24 only, file counts for the last 20.
    for (let n = 1; n <= all.length; n++)
      await store.write(seg, all.slice(0, n).map((t, i) => ({ ...t, answer: i < n - 24 ? null : t.answer, files: i < n - 20 ? null : t.files })));
    expect(await store.read(seg)).toEqual({ state: 'ok', turns: all });
    // After a restart (no digest memory) a session retired with its file counts forgotten keeps them too.
    const again = f.open();
    await again.write(seg, all.map((t, i) => ({ ...t, answer: i < 6 ? null : t.answer, files: null })));
    expect(await again.read(seg)).toEqual({ state: 'ok', turns: all });
    // Newer, non-null data still wins; a running turn's end and answer arrive.
    const later = f.at() - 1000;
    await again.write(seg, [...all.map((t, i) => i === 3 ? { ...t, answer: '고친 답 3', files: 9 } : t), turn(later, { endedAt: null, outcome: 'running', answer: null, files: null })]);
    await again.write(seg, [...all.map((t, i) => i === 3 ? { ...t, answer: null, files: null } : t), turn(later, { endedAt: later + 500, answer: '끝난 답', files: 2 })]);
    const read = await again.read(seg);
    expect(read.state === 'ok' && read.turns[3]).toEqual({ ...all[3]!, answer: '고친 답 3', files: 9 });
    expect(read.state === 'ok' && read.turns.at(-1)).toEqual(turn(later, { endedAt: later + 500, answer: '끝난 답', files: 2 }));
  });
});

describe('M5 review 2 F1: a count the turn model withdrew stays withdrawn', () => {
  test('a quiet end with 7 files, then reopened, then an exact end whose count was skipped: no file count is kept', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const at = f.at() - DAY;
    const quiet = turn(at, { endedAt: at + 60_000, endExact: false, files: 7, answer: '중간 답' });
    const reopened = turn(at, { endedAt: null, endExact: false, outcome: 'running', files: null, answer: null });
    const ended = turn(at, { endedAt: at + 200_000, endExact: true, files: null, answer: '끝난 답' });
    await store.write(seg, [quiet]);
    await store.write(seg, [reopened]);
    expect(await store.read(seg)).toEqual({ state: 'ok', turns: [reopened] });
    await store.write(seg, [ended]);
    expect(await store.read(seg)).toEqual({ state: 'ok', turns: [ended] });
    // A restart's store (no digest memory) agrees.
    const again = f.open();
    await again.write(seg, [ended]);
    expect(await again.read(seg)).toEqual({ state: 'ok', turns: [ended] });
  });
});

describe('M5 review 3 MR1: a count taken before the turn ended again is not that end’s', () => {
  test('quiet end (7 files), output again, an exact end whose comparison outlasts the read wait and then is skipped: null in memory, the store and after a restart', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    const sid = seg.sessionId, t0 = f.at() - DAY;
    let clock = t0, takes = 0, release: ((run: WorkroomTurnGitRun) => void) | null = null;
    const HEAD = 'a'.repeat(40);
    // A git that answers at once, except the exact end's picture (the third), which hangs until released.
    const run: WorkroomTurnGitRunner = async (_cwd, args) => {
      if (args.includes('rev-parse')) {
        takes++;
        if (takes === 3) return await new Promise<WorkroomTurnGitRun>(resolve => { release = resolve; });
        return { code: 0, stdout: `/x/.git\n${HEAD}` };
      }
      if (args.includes('--get-regexp')) return { code: 1, stdout: '' };
      if (args.includes('--numstat')) return { code: 0, stdout: takes >= 2 ? Array.from({ length: 7 }, (_, i) => `1\t0\tf${i}.ts`).join('\0') + '\0' : '' };
      return { code: 0, stdout: '' };
    };
    const changes = new WorkroomTurnChanges({ run, files: { signature: () => 's', size: () => null, lines: () => 1 }, now: () => clock, globalExcludes: null });
    const recorder = new WorkroomPhoneTurnsRecorder();
    // The host's order (src/aiTerminalService.ts): the recorder hears a transition first, then the file counter.
    // The clock stands at each transition while its pictures are taken (a git picture takes milliseconds).
    const event = (state: string, since: number, exact: boolean) => {
      clock = since;
      recorder.observe({ sessionId: sid, state, since, turn: 1, exact } as never);
      changes.observe(sid, '/x', { state, since, exact });
    };
    // What the store's sink does on a change: the memory with the counter's counts, written at once.
    const flush = async () => { const memory = recorder.history(sid, await changes.read(sid))!; await store.write(seg, memory); return memory; };
    const files = async (s = store) => { const read = await s.read(seg); return read.state === 'ok' ? read.turns.map(row => [row.endedAt, row.files]) : read.state; };

    event('working', t0, true);
    await changes.read(sid);
    event('turn-finished', t0 + 60_000, false);
    expect((await flush()).map(row => [row.endedAt, row.files])).toEqual([[t0 + 60_000, 7]]);
    expect(await files()).toEqual([[t0 + 60_000, 7]]);
    event('working', t0 + 70_000, false);
    await flush();
    event('turn-finished', t0 + 200_000, true);
    // The exact end's comparison is still running when the read gives up: the quiet end's 7 must not move to this end.
    const waited = Date.now();
    expect((await flush()).map(row => [row.endedAt, row.files])).toEqual([[t0 + 200_000, null]]);
    expect(Date.now() - waited).toBeGreaterThanOrEqual(WORKROOM_TURN_CHANGE_READ_WAIT_MS - 50);
    expect(await files()).toEqual([[t0 + 200_000, null]]);
    // The comparison lands skipped (git timed out).
    release!({ code: null, stdout: '', timedOut: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await changes.read(sid)).map(change => change.skipped ?? change.files)).toEqual(['timeout']);
    expect((await flush()).map(row => [row.endedAt, row.files])).toEqual([[t0 + 200_000, null]]);
    expect(await files()).toEqual([[t0 + 200_000, null]]);
    // A restart: this boot's memory is gone and the store answers alone.
    store.close();
    expect(await files(f.open())).toEqual([[t0 + 200_000, null]]);
  }, 20_000);
});

describe('⑪ ⑫ Time Machine and the key’s lifetime', () => {
  test('the folder is excluded from Time Machine once when made; a failure still saves; each later boot checks first', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    expect(f.tmutilCalls).toEqual([]);
    await store.write(seg, [turn(f.at() - 1000)]); await tick();
    expect(f.tmutilCalls).toEqual([['addexclusion', store.root]]);
    expect(store.backupExcluded).toBe(true);
    const failing = fixture({ tmutilOk: false }), s2 = failing.open();
    await s2.write(seg, [turn(failing.at() - 1000)]); await tick();
    expect(s2.backupExcluded).toBe(false);
    expect((await s2.read(seg)).state).toBe('ok');
    // The next boot: asks first, adds only when missing.
    f.open(); await tick();
    expect(f.tmutilCalls.slice(1)).toEqual([['isexcluded', store.root], ['addexclusion', store.root]]);
    const seen = fixture({ excluded: true }), s3 = seen.open(); await s3.write(seg, [turn(seen.at() - 1000)]); await tick();
    const next = seen.open(); await tick();
    expect(seen.tmutilCalls).toEqual([['addexclusion', s3.root], ['isexcluded', s3.root]]);
    expect(next.backupExcluded).toBe(true);
    // Not a Mac: never called.
    const win = fixture({ platform: 'win32' }), s4 = win.open(); await s4.write(seg, [turn(win.at() - 1000)]); await tick();
    expect(win.tmutilCalls).toEqual([]);
  });
  test('the key is read once for every operation within 10 minutes of its last use, and once more after', async () => {
    const f = fixture(), store = f.open(), seg = segment();
    await store.write(seg, [turn(f.at() - 5000)]);
    await store.read(seg);
    f.advance(9 * 60_000);
    await store.write(seg, [turn(f.at() - 5000)]);
    f.advance(9 * 60_000);
    await store.read(seg);
    expect(f.kc.slot.reads).toBe(1);
    f.advance(WORKROOM_TURN_KEY_HOLD_MS);
    await store.read(seg);
    expect(f.kc.slot.reads).toBe(2);
    expect(f.kc.slot.creates).toBe(0);
  });
  test('a read that throws (a locked Keychain) is «locked» and not asked again for a minute; then the turns come back', async () => {
    const f = fixture(), first = f.open(), seg = segment();
    await first.write(seg, [turn(f.at() - 5000)]); first.close();
    f.kc.slot.locked = true;
    const store = f.open(), before = sha(store.path);
    expect(await store.read(seg)).toEqual({ state: 'locked' });
    f.kc.slot.locked = false;
    expect(await store.read(seg)).toEqual({ state: 'locked' });
    expect(f.kc.slot.creates).toBe(0);
    expect(sha(store.path)).toBe(before);
    f.advance(61_000);
    expect((await store.read(seg)).state).toBe('ok');
  });
  test('its own Keychain name, apart from every other store', () => {
    expect(WORKROOM_TURN_STORE_KEY_NAMESPACE.keychainService).toBe('com.portmanager.portmanager.workroom-turns.v1');
    expect(WORKROOM_TURN_STORE_RETENTION_MS).toBe(14 * DAY);
  });
});
