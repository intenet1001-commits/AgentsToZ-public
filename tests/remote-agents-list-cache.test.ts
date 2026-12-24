import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  REMOTE_AGENTS_LIST_CACHE_PREFIX, REMOTE_AGENTS_LIST_CACHE_TTL_MS, forgetAllRemoteAgentsListCaches, forgetRemoteAgentsListCache,
  pruneRemoteAgentsListCaches, readRemoteAgentsListCache, remoteAgentsSavedNote, savedRemoteAgentRows, writeRemoteAgentsListCache,
} from '../src/remoteAgentsListCache';
import {MOBILE_AGENT_LIMIT, normalizeMobileAgents, type MobileAgentRow} from '../src/mobileAgents';
import {phoneDateTime} from '../src/phoneTime';

// iPhone, 2026-11-23: on a cold open the 홈 「에이전트」 list appeared after about 21 s. The last list each Mac gave is
// drawn at once, marked as saved, and replaced by the live one.

class MemoryStorage {
  readonly items = new Map<string, string>();
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
  removeItem(key: string) { this.items.delete(key); }
}

const NOW = Date.UTC(2026, 10, 24, 0, 0, 0);
const WORKROOM = '55555555-5555-4555-8555-555555555551';
const EXTERNAL = `ag_${'a'.repeat(32)}`;
const BACKGROUND = `ag_${'b'.repeat(32)}`;
const TITLE = '결제 오류 원인 찾기 — 비밀 메모';
const BRANCH = 'feature/secret-branch';
const rows: MobileAgentRow[] = normalizeMobileAgents({rows: [
  {ref: WORKROOM, kind: 'workroom', projectId: 'project-a-0001', project: '프로젝트 A', agent: 'claude', surface: 'workroom', state: 'needs-answer', title: TITLE, branch: BRANCH, ageSeconds: 30, open: 'workroom'},
  {ref: EXTERNAL, kind: 'external', projectId: 'project-b-0001', project: '프로젝트 B', agent: 'codex', surface: 'cmux', state: 'working', title: TITLE, branch: 'main', ageSeconds: 60, open: 'window'},
  {ref: BACKGROUND, kind: 'external', projectId: 'project-a-0001', project: '프로젝트 A', agent: 'claude', surface: 'background', state: 'idle', title: null, branch: null, ageSeconds: 7_200, open: 'screen'},
]}).rows;
const saved = [
  {kind: 'workroom', project: '프로젝트 A', agent: 'claude', surface: 'workroom', state: 'needs-answer', ageSeconds: 30},
  {kind: 'external', project: '프로젝트 B', agent: 'codex', surface: 'cmux', state: 'working', ageSeconds: 60},
  {kind: 'external', project: '프로젝트 A', agent: 'claude', surface: 'background', state: 'idle', ageSeconds: 7_200},
];

describe('the last 에이전트 list each Mac gave this phone', () => {
  test('is kept per Mac, read back with when it was saved, and never shown for another Mac', () => {
    const storage = new MemoryStorage();
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + 5_000)).toEqual({agents: saved as never, savedAt: NOW});
    expect(readRemoteAgentsListCache(storage, 'host-2', NOW + 5_000)).toBeNull();
    // A second Mac's list sits beside the first; neither answers for the other.
    writeRemoteAgentsListCache(storage, 'host-2', rows.slice(2), NOW + 1_000);
    expect(readRemoteAgentsListCache(storage, 'host-2', NOW + 5_000)).toEqual({agents: saved.slice(2) as never, savedAt: NOW + 1_000});
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + 5_000)?.agents).toHaveLength(3);
    expect([...storage.items.keys()].sort()).toEqual([`${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-1`, `${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-2`]);
  });

  test('the live list replaces the saved one, an empty one too', () => {
    const storage = new MemoryStorage();
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    writeRemoteAgentsListCache(storage, 'host-1', rows.slice(1, 2), NOW + 20_000);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + 20_000)).toEqual({agents: saved.slice(1, 2) as never, savedAt: NOW + 20_000});
    writeRemoteAgentsListCache(storage, 'host-1', [], NOW + 40_000);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + 40_000)).toEqual({agents: [], savedAt: NOW + 40_000});
  });

  test('what is stored holds no conversation title, branch, session id, agent ref or project id', () => {
    const storage = new MemoryStorage();
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    const raw = storage.getItem(`${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-1`)!;
    for (const secret of [TITLE, '비밀', BRANCH, 'secret', WORKROOM, EXTERNAL, BACKGROUND, 'project-a-0001', 'project-b-0001', 'ag_', 'title', 'branch', 'ref', 'projectId']) {
      expect(raw.includes(secret)).toBe(false);
    }
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['agents', 'savedAt']);
    for (const agent of JSON.parse(raw).agents) expect(Object.keys(agent).sort()).toEqual(['ageSeconds', 'agent', 'kind', 'project', 'state', 'surface']);
  });

  test('the rows drawn from a saved copy name nothing a press could send', () => {
    const storage = new MemoryStorage();
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    const drawn = savedRemoteAgentRows(readRemoteAgentsListCache(storage, 'host-1', NOW)!);
    expect(drawn.map(row => row.project)).toEqual(['프로젝트 A', '프로젝트 B', '프로젝트 A']);
    for (const row of drawn) {
      expect(row.title).toBeNull();
      expect(row.branch).toBeNull();
      expect(row.projectId).toBe('');
      expect(row.ref).toMatch(/^saved-\d+$/);
    }
    // Such rows are not a list the Mac could have sent: the strict normalizer refuses them.
    expect(() => normalizeMobileAgents({rows: drawn})).toThrow();
  });

  test('is forgotten for one Mac when that Mac is removed, and for every Mac on sign-out', () => {
    const storage = new MemoryStorage();
    storage.setItem('agentstoz-remote-project-options:v1:host-1', '{"keep":true}');
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    writeRemoteAgentsListCache(storage, 'host-2', rows, NOW);
    forgetRemoteAgentsListCache(storage, 'host-1');
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW)).toBeNull();
    expect(readRemoteAgentsListCache(storage, 'host-2', NOW)?.agents).toHaveLength(3);
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    forgetAllRemoteAgentsListCaches(storage);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW)).toBeNull();
    expect(readRemoteAgentsListCache(storage, 'host-2', NOW)).toBeNull();
    // Only this cache's keys go.
    expect([...storage.items.keys()]).toEqual(['agentstoz-remote-project-options:v1:host-1']);
  });

  test('is not shown once it is a day old, or when it claims to be from the future', () => {
    const storage = new MemoryStorage();
    writeRemoteAgentsListCache(storage, 'host-1', rows, NOW);
    expect(REMOTE_AGENTS_LIST_CACHE_TTL_MS).toBe(24 * 60 * 60_000);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + REMOTE_AGENTS_LIST_CACHE_TTL_MS)?.agents).toHaveLength(3);
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW + REMOTE_AGENTS_LIST_CACHE_TTL_MS + 1)).toBeNull();
    expect(readRemoteAgentsListCache(storage, 'host-1', NOW - 60_001)).toBeNull();
  });

  test('a list past its day is deleted from storage, not only left unread — for every Mac, on the next open', () => {
    const storage = new MemoryStorage();
    storage.setItem('agentstoz-remote-project-options:v1:host-1', '{"keep":true}');
    writeRemoteAgentsListCache(storage, 'host-old', rows, NOW - REMOTE_AGENTS_LIST_CACHE_TTL_MS - 1);
    writeRemoteAgentsListCache(storage, 'host-edge', rows, NOW - REMOTE_AGENTS_LIST_CACHE_TTL_MS);
    writeRemoteAgentsListCache(storage, 'host-new', rows, NOW - 60_000);
    storage.setItem(`${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-broken`, 'not json');
    storage.setItem(`${REMOTE_AGENTS_LIST_CACHE_PREFIX}not a host id`, JSON.stringify({savedAt: NOW, agents: saved}));
    storage.setItem(`${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-titled`, JSON.stringify({savedAt: NOW, agents: [{...saved[0], title: TITLE}]}));
    pruneRemoteAgentsListCaches(storage, NOW);
    expect([...storage.items.keys()].sort()).toEqual([
      `${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-edge`,
      `${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-new`,
      'agentstoz-remote-project-options:v1:host-1',
    ]);
    expect(readRemoteAgentsListCache(storage, 'host-new', NOW)?.agents).toHaveLength(3);
    // Nothing to delete, and storage that refuses: no throw.
    pruneRemoteAgentsListCaches(storage, NOW);
    expect(storage.items.size).toBe(3);
    expect(() => pruneRemoteAgentsListCaches(null, NOW)).not.toThrow();
  });

  test('a record this module did not write shows nothing at all', () => {
    const storage = new MemoryStorage();
    const key = `${REMOTE_AGENTS_LIST_CACHE_PREFIX}host-1`;
    const put = (agents: unknown, savedAt: unknown = NOW) => storage.setItem(key, JSON.stringify({savedAt, agents}));
    const read = () => readRemoteAgentsListCache(storage, 'host-1', NOW);
    put(saved); expect(read()?.agents).toHaveLength(3);
    // One row with anything extra (a title someone slipped in) voids the record — never a partial list.
    put([saved[0], {...saved[1], title: TITLE}]); expect(read()).toBeNull();
    put([{...saved[0], ref: WORKROOM}]); expect(read()).toBeNull();
    put([{...saved[0], agent: 'unknown-ai'}]); expect(read()).toBeNull();
    put([{...saved[0], surface: 'cmux'}]); expect(read()).toBeNull();
    put([{...saved[1], state: 'needs-answer'}]); expect(read()).toBeNull();
    put([{...saved[0], ageSeconds: -1}]); expect(read()).toBeNull();
    put([{...saved[0], ageSeconds: 1.5}]); expect(read()).toBeNull();
    put([{...saved[0], project: 'a‮b'}]); expect(read()).toBeNull();
    put([{...saved[0], project: 'x'.repeat(81)}]); expect(read()).toBeNull();
    put(Array.from({length: MOBILE_AGENT_LIMIT + 1}, () => saved[2])); expect(read()).toBeNull();
    put('nope'); expect(read()).toBeNull();
    put(saved, 'yesterday'); expect(read()).toBeNull();
    storage.setItem(key, 'not json'); expect(read()).toBeNull();
    storage.setItem(key, 'null'); expect(read()).toBeNull();
    storage.setItem(key, JSON.stringify({savedAt: NOW, agents: saved, pad: 'x'.repeat(12_000)})); expect(read()).toBeNull();
  });

  test('a host id that is not an id is never a storage key, and refused storage reads as no list', () => {
    const storage = new MemoryStorage();
    for (const host of ['', 'a b', '../x', 'x'.repeat(81), 'host:1']) {
      writeRemoteAgentsListCache(storage, host, rows, NOW);
      expect(readRemoteAgentsListCache(storage, host, NOW)).toBeNull();
      forgetRemoteAgentsListCache(storage, host);
    }
    expect(storage.items.size).toBe(0);
    const refusing = {
      get length(): number { throw new Error('denied'); },
      key(): string | null { throw new Error('denied'); },
      getItem(): string | null { throw new Error('denied'); },
      setItem(): void { throw new Error('denied'); },
      removeItem(): void { throw new Error('denied'); },
    };
    expect(() => writeRemoteAgentsListCache(refusing, 'host-1', rows, NOW)).not.toThrow();
    expect(readRemoteAgentsListCache(refusing, 'host-1', NOW)).toBeNull();
    expect(() => forgetRemoteAgentsListCache(refusing, 'host-1')).not.toThrow();
    expect(() => forgetAllRemoteAgentsListCaches(refusing)).not.toThrow();
    expect(() => pruneRemoteAgentsListCaches(refusing, NOW)).not.toThrow();
    expect(readRemoteAgentsListCache(null, 'host-1', NOW)).toBeNull();
    expect(() => { writeRemoteAgentsListCache(null, 'host-1', rows, NOW); forgetRemoteAgentsListCache(undefined, 'host-1'); forgetAllRemoteAgentsListCaches(null); }).not.toThrow();
  });

  test('the note says where the list came from and when, in the words of the community list', () => {
    const savedAt = new Date(2026, 10, 23, 23, 10).getTime();
    const now = new Date(2026, 10, 24, 8, 30).getTime();
    const note = remoteAgentsSavedNote(savedAt, now);
    expect(note).toBe(`지난번에 받은 에이전트 목록입니다 (${phoneDateTime(savedAt, now)}) · 연결한 Mac이 새 목록을 보내면 바뀝니다.`);
    expect(note).toContain('11월 23일 23:10');
    expect(remoteAgentsSavedNote(Number.NaN, now)).toBe('지난번에 받은 에이전트 목록입니다 · 연결한 Mac이 새 목록을 보내면 바뀝니다.');
  });
});

describe('where the saved list is written, shown and forgotten', () => {
  const list = readFileSync(join(import.meta.dir, '..', 'src', 'RemoteAgentsList.tsx'), 'utf8');
  const portal = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');

  test('the list saves each live answer and forgets on a permission refusal or an older Mac', () => {
    expect(list).toContain('writeRemoteAgentsListCache(agentsStorage(),host,next.rows,next.at)');
    expect(list).toMatch(/message===MOBILE_AGENTS_PERMISSION\)\{lastLists\.delete\(host\);forgetRemoteAgentsListCache\(agentsStorage\(\),host\);setSnapshot\(null\);\}/);
    expect(list).toMatch(/olderMac\(cause\)\)\{forgetRemoteAgentsListCache\(agentsStorage\(\),host\);setUnsupported\(true\);return;\}/);
  });

  test('a saved row is disabled and its press sends nothing', () => {
    expect(list).toMatch(/disabled=\{saved\|\|/);
    expect(list).toContain('if(saved)return;');
    expect(list).toMatch(/if\(snapshot\?\.saved\|\|[^)\n]+\)return;/);
  });

  test('the list deletes expired copies once per page before it reads its own', () => {
    const body = list.slice(list.indexOf('function savedSnapshot('));
    expect(body).toMatch(/if\(!savedListsPruned\)\{savedListsPruned=true;pruneRemoteAgentsListCaches\(storage,now\);\}\s*const saved=readRemoteAgentsListCache\(storage,host,now\);/);
  });

  test('the portal forgets one Mac with its other local data, when that Mac ends the session, and every Mac on sign-out', () => {
    const forgetOne = portal.slice(portal.indexOf('const forgetHostLocally = async'));
    expect(forgetOne.slice(0, forgetOne.indexOf('};'))).toContain('forgetRemoteAgentsListCache(portalLocalStorage(), hostId);');
    // No session left to resume (revoked or expired on the Mac, or this phone's own disconnect): the saved list goes with the sealed session.
    expect(portal).toContain('else { forgetRemoteAgentsListCache(portalLocalStorage(), hostId); await sessionVaultRef.current?.clearHost(hostId); }');
    expect(portal).toContain("if (authState === 'signed-out' || authState === 'denied') forgetAllRemoteAgentsListCaches(portalLocalStorage());");
  });
});
