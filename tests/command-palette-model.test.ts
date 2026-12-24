import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  EXTRA_ACTIONS, RECENT_PROJECT_COUNT, buildPaletteRows, folderTail, matchPaletteProjects, movePaletteIndex, paletteActiveIndex, paletteEmptyText, paletteProjectFrom,
  paletteRowDisabledReason, paletteTabs, resolvePaletteActions,
  type PaletteActionStates, type PaletteProject, type PaletteSessionItem,
} from '../src/commandPaletteModel';

const project = (id: string, name: string, extra: Partial<PaletteProject> & {aiName?: string; searchAliases?: string[]} = {}): PaletteProject => {
  const {aiName, searchAliases, ...rest} = extra;
  return {id, name, folderPath: `/fixture/product/${name}`, ...rest, search: {id, name, aiName, searchAliases, folderPath: `/fixture/product/${name}`}};
};
const PROJECTS = [
  project('p1', '포트관리기', {lastActivity: 10, aiName: 'Port Manager App'}),
  project('p2', 'song-app', {lastActivity: 30, searchAliases: ['송앱']}),
  project('p3', 'ShadowLoop', {lastActivity: 20, running: true}),
  project('p4', 'old-one', {lastActivity: 1}),
  project('p5', 'vault', {lastActivity: 5, aiName: 'Song Vault'}),
  project('p6', 'r6', {lastActivity: 6}), project('p7', 'r7', {lastActivity: 7}), project('p8', 'r8', {lastActivity: 8}),
];
const BUILT_IN: PaletteActionStates = {'new-session': {}, 'new-project': {}, 'open-sessions': {}, 'ai-usage': {}, 'app-settings': {}, 'shortcuts': {}};
const ACTIONS = resolvePaletteActions(BUILT_IN);
const live = (key: string, title: string): PaletteSessionItem => ({key, kind: 'live', title, project: 'ShadowLoop', device: '이 Mac', status: '실행 중', at: 1});
const past = (key: string, title: string): PaletteSessionItem => ({key, kind: 'past', title, project: 'song-app', device: '이 Mac', status: '저장된 대화', at: 1});

describe('search', () => {
  test('Hangul initials, either keyboard layout, aliases and the AI name all find a project', () => {
    expect(matchPaletteProjects(PROJECTS, 'ㅍㅌ').map(p => p.id)).toEqual(['p1']);
    expect(matchPaletteProjects(PROJECTS, 'vhxm').map(p => p.id)).toEqual(['p1']); // 「포트」 typed on an English layout
    expect(matchPaletteProjects(PROJECTS, '송앱').map(p => p.id)).toEqual(['p2']);
    expect(matchPaletteProjects(PROJECTS, 'port manager').map(p => p.id)).toEqual(['p1']);
  });

  test('a match on the visible name ranks above one on another name, then the most recent first', () => {
    // 「song」: song-app by name, vault by its AI name 「Song Vault」.
    expect(matchPaletteProjects(PROJECTS, 'song').map(p => p.id)).toEqual(['p2', 'p5']);
    expect(matchPaletteProjects(PROJECTS, '').map(p => p.id).slice(0, 3)).toEqual(['p2', 'p3', 'p1']);
  });

  test('a project linked to long-term memory shows and is found by the name the sidebar shows, and still by its own', () => {
    const linked = paletteProjectFrom({id: 'm1', name: 'raw-port-name', folderPath: '/fixture/product/raw', searchAliases: ['별칭']}, '공통기억이름', 42);
    expect(linked.name).toBe('공통기억이름');
    expect(linked.lastActivity).toBe(42);
    const list = [linked, ...PROJECTS];
    expect(matchPaletteProjects(list, '공통기억').map(p => p.id)).toEqual(['m1']);
    expect(matchPaletteProjects(list, 'raw-port').map(p => p.id)).toEqual(['m1']);
    expect(matchPaletteProjects(list, '별칭').map(p => p.id)).toEqual(['m1']);
    const plain = paletteProjectFrom({id: 'u1', name: 'plain', worktreePath: '/fixture/wt', folderPath: '/fixture/main', isRunning: true}, undefined, 0);
    expect([plain.name, plain.folderPath, plain.running, plain.lastActivity]).toEqual(['plain', '/fixture/wt', true, undefined]);
    // The App builds palette rows from the sidebar's names, not the raw port name.
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    expect(/paletteProjectFrom\(project, sharedProjectNames\.get\(project\.id\)/.test(app)).toBe(true);
  });
});

describe('「전체」 order', () => {
  const sessions = [past('a', 'song 지난 대화'), live('b', 'song 작업')];

  test('nothing typed: running sessions, then the most recent projects, then actions — no past conversations', () => {
    const rows = buildPaletteRows({tab: 'all', query: '', projects: PROJECTS, actions: ACTIONS, sessions});
    expect(rows.map(row => row.kind)).toEqual(['session', ...Array(RECENT_PROJECT_COUNT).fill('project'), ...ACTIONS.map(() => 'action')]);
    expect(rows[0]).toMatchObject({kind: 'session', session: {key: 'b'}});
    expect(rows.some(row => row.kind === 'session' && row.session.kind === 'past')).toBe(false);
  });

  test('with a query: live, projects, actions, then past conversations', () => {
    const rows = buildPaletteRows({tab: 'all', query: 'song', projects: PROJECTS, actions: ACTIONS, sessions});
    expect(rows.map(row => row.key)).toEqual(['session:b', 'project:p2', 'project:p5', 'session:a']);
  });

  test('without a session source there is no 세션 tab and no session rows', () => {
    expect(paletteTabs(false)).toEqual(['all', 'projects', 'actions']);
    expect(paletteTabs(true)).toEqual(['all', 'projects', 'sessions', 'actions']);
    expect(buildPaletteRows({tab: 'all', query: '', projects: PROJECTS, actions: ACTIONS}).some(row => row.kind === 'session')).toBe(false);
  });

  test('each tab keeps to its kind; the action tab searches labels, hints and keywords', () => {
    expect(new Set(buildPaletteRows({tab: 'projects', query: '', projects: PROJECTS, actions: ACTIONS}).map(r => r.kind))).toEqual(new Set(['project']));
    expect(buildPaletteRows({tab: 'projects', query: '', projects: PROJECTS, actions: ACTIONS})).toHaveLength(PROJECTS.length);
    expect(buildPaletteRows({tab: 'actions', query: '테마', projects: PROJECTS, actions: ACTIONS}).map(r => r.key)).toEqual(['action:app-settings']);
    expect(buildPaletteRows({tab: 'actions', query: 'ㅅㅇㄹ', projects: PROJECTS, actions: ACTIONS}).map(r => r.key)).toEqual(['action:ai-usage']);
    expect(buildPaletteRows({tab: 'sessions', query: '', projects: PROJECTS, actions: ACTIONS, sessions}).map(r => r.key)).toEqual(['session:b', 'session:a']);
  });
});

describe('actions', () => {
  test('the catalog order, built-in ones only, until the integration passes the extra ones', () => {
    expect(ACTIONS.map(a => a.id)).toEqual(['new-session', 'new-project', 'open-sessions', 'ai-usage', 'app-settings', 'shortcuts']);
    for (const id of EXTRA_ACTIONS) expect(ACTIONS.some(a => a.id === id)).toBe(false);
    const wired = resolvePaletteActions({...BUILT_IN, history: {}, automations: {disabledReason: '자동화 목록을 읽는 중입니다'}, 'worktree-cleanup': {}});
    expect(wired.map(a => a.id)).toEqual(['new-session', 'new-project', 'open-sessions', 'history', 'automations', 'worktree-cleanup', 'ai-usage', 'app-settings', 'shortcuts']);
  });

  test('a disabled action stays listed with its reason; a blank reason does not disable it', () => {
    const actions = resolvePaletteActions({'new-session': {disabledReason: '  다른 창이 열려 있어 지금은 열 수 없습니다 '}, 'ai-usage': {disabledReason: '   '}});
    expect(actions.map(a => [a.id, a.disabledReason])).toEqual([['new-session', '다른 창이 열려 있어 지금은 열 수 없습니다'], ['ai-usage', null]]);
    const rows = buildPaletteRows({tab: 'actions', query: '', projects: [], actions});
    expect(rows.map(paletteRowDisabledReason)).toEqual(['다른 창이 열려 있어 지금은 열 수 없습니다', null]);
  });
});

describe('screen helpers', () => {
  test('folder tail, wrap-around movement and empty lines', () => {
    expect(folderTail('/Users/x/product/AgentsToZ_byCS')).toBe('product/AgentsToZ_byCS');
    expect(folderTail('C:\\work\\repo\\app')).toBe('repo/app');
    expect(folderTail(undefined)).toBe('');
    expect(movePaletteIndex(0, -1, 3)).toBe(2);
    expect(movePaletteIndex(2, 1, 3)).toBe(0);
    expect(movePaletteIndex(-1, 1, 3)).toBe(0);
    expect(movePaletteIndex(0, 1, 0)).toBe(-1);
    expect(paletteEmptyText('all', ' 없는거 ')).toBe('‘없는거’와 맞는 항목이 없습니다');
    expect(paletteEmptyText('projects', '')).toBe('등록된 프로젝트가 없습니다');
  });
});

describe('the highlight follows its row', () => {
  // CommandPalette.tsx:72 used to reset the highlight to 0 whenever the row count changed, so a session streaming in above
  // the highlighted row made Enter run a different row than the one on screen.
  test('the pinned row keeps the highlight when rows are added or removed above it', () => {
    expect(paletteActiveIndex(['a', 'b', 'c'], 'b', 1)).toBe(1);
    expect(paletteActiveIndex(['new1', 'new2', 'a', 'b', 'c'], 'b', 1)).toBe(3);
    expect(paletteActiveIndex(['b', 'c'], 'b', 1)).toBe(0);
  });
  test('a row that left gives the highlight to the nearest index; an empty list has none; nothing pinned starts at the top', () => {
    expect(paletteActiveIndex(['a', 'c', 'd'], 'b', 1)).toBe(1);
    expect(paletteActiveIndex(['a'], 'b', 4)).toBe(0);
    expect(paletteActiveIndex([], 'b', 1)).toBe(-1);
    expect(paletteActiveIndex(['a', 'b'], null, 0)).toBe(0);
    expect(paletteActiveIndex(['a', 'b'], null, -1)).toBe(0);
  });
  test('only shown rows count: a pinned row pushed past the page falls back to the nearest shown index', () => {
    expect(paletteActiveIndex(['x', 'y', 'a', 'b'], 'b', 1, 2)).toBe(1);
    expect(paletteActiveIndex(['x', 'b', 'a'], 'b', 0, 2)).toBe(1);
  });
  test('the palette pins by key and no longer resets on a row-count change', () => {
    const palette = readFileSync(new URL('../src/CommandPalette.tsx', import.meta.url), 'utf8');
    expect(palette).not.toContain('setActive(rows.length ? 0 : -1)');
    expect(palette).toContain('paletteActiveIndex(rowKeys, current.key, current.index, shown.length)');
    expect(palette).not.toMatch(/useEffect\([^;]*\[resetKey, rows\.length\]/);
  });
});

describe('the seam carries screen text only', () => {
  // A session row holds what the palette shows plus an opaque key. The source keeps device and session IDs on its side,
  // so the palette can neither send a Workroom DTO nor open a remote session around the session directory.
  test('a session item has exactly the display keys', () => {
    const source = readFileSync(new URL('../src/commandPaletteModel.ts', import.meta.url), 'utf8');
    // The declared interface itself, not a fixture: a field added to it (a device or session ID) fails here.
    const body = /export interface PaletteSessionItem \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    const fields = [...body.matchAll(/^\s*(\w+)\??\s*:/gm)].map(match => match[1]).sort();
    expect(fields).toEqual(['at', 'device', 'key', 'kind', 'project', 'status', 'title']);
    expect(/\[\s*\w+\s*:/.test(body)).toBe(false); // no index signature (an `extends` clause leaves `body` empty)
    const palette = readFileSync(new URL('../src/CommandPalette.tsx', import.meta.url), 'utf8');
    for (const text of [source, palette]) {
      expect(text).not.toContain('aiTerminalProtocol');
      expect(text).not.toContain('terminalLocalRequest');
      expect(text).not.toContain('communityTerminalTransport');
      expect(text).not.toMatch(/\bfetch\(/);
    }
  });
});
