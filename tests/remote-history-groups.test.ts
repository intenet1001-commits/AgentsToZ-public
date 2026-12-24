import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {filterRemoteHistory, groupRemoteHistory, remoteHistoryDayGroup, REMOTE_HISTORY_DAY_LABELS} from '../src/remoteHistoryGroups';
import {REMOTE_HISTORY_FILTER_EMPTY, REMOTE_HISTORY_FILTER_HINT, REMOTE_HISTORY_FILTER_LABEL, remoteHistoryRowLabels} from '../src/RemoteWorkroomHistoryPanel';

// Local times on purpose: 'today' is this device's calendar day.
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = local(2026, 12, 7, 9, 30);

describe('2026-12-07: the history day groups', () => {
  test('today is the same local calendar day; the week is the last 7 days; the rest is earlier', () => {
    expect(remoteHistoryDayGroup(new Date(local(2026, 12, 7, 0, 0)).toISOString(), NOW)).toBe('today');
    expect(remoteHistoryDayGroup(new Date(local(2026, 12, 7, 9, 29)).toISOString(), NOW)).toBe('today');
    // Just before midnight: yesterday, so within the week.
    expect(remoteHistoryDayGroup(local(2026, 12, 6, 23, 59), NOW)).toBe('week');
    expect(remoteHistoryDayGroup(local(2026, 11, 30, 9, 30), NOW)).toBe('week');
    expect(remoteHistoryDayGroup(local(2026, 11, 30, 9, 29), NOW)).toBe('earlier');
    expect(remoteHistoryDayGroup(local(2026, 10, 16), NOW)).toBe('earlier');
  });
  test('a Mac clock ahead of the phone still reads as today; a time that cannot be read is earlier', () => {
    expect(remoteHistoryDayGroup(NOW + 5 * 60_000, NOW)).toBe('today');
    expect(remoteHistoryDayGroup('not a time', NOW)).toBe('earlier');
  });
  test('groups keep the given order inside each group, come in the order 오늘 · 지난 7일 · 그 전, and empty ones are left out', () => {
    const items = [
      {id: 'a', at: local(2026, 12, 7, 9)}, {id: 'b', at: local(2026, 10, 1)}, {id: 'c', at: local(2026, 12, 7, 8)},
      {id: 'd', at: local(2026, 9, 1)},
    ];
    const groups = groupRemoteHistory(items, item => item.at, NOW);
    expect(groups.map(group => [group.label, group.items.map(item => item.id)])).toEqual([['오늘', ['a', 'c']], ['그 전', ['b', 'd']]]);
    expect(groupRemoteHistory([], () => 0, NOW)).toEqual([]);
    expect(Object.values(REMOTE_HISTORY_DAY_LABELS)).toEqual(['오늘', '지난 7일', '그 전']);
  });
});

describe('2026-12-07: the filter over the loaded rows', () => {
  const rows = [
    {title: '마이그레이션 검사 고치기', project: 'AgentsToZ_byCS', agent: 'Claude'},
    {title: 'Refactor the Outlook bridge', project: '블로그', agent: 'Codex'},
    {title: '', project: 'ShadowLoop', agent: 'Hermes'},
  ];
  const texts = (row: typeof rows[number]) => [row.title, row.project, row.agent];
  const titles = (query: string) => filterRemoteHistory(rows, query, texts).map(row => row.title || row.project);
  test('an empty query keeps every row', () => {
    expect(titles('')).toEqual(['마이그레이션 검사 고치기', 'Refactor the Outlook bridge', 'ShadowLoop']);
    expect(titles('   ')).toHaveLength(3);
  });
  test('title, project label and agent label; Hangul initials, the other keyboard layout and an English name typed in Hangul', () => {
    expect(titles('검사')).toEqual(['마이그레이션 검사 고치기']);
    expect(titles('ㅁㅇㄱ')).toEqual(['마이그레이션 검사 고치기']);
    expect(titles('블로그')).toEqual(['Refactor the Outlook bridge']);
    expect(titles('qmffhrm')).toEqual(['Refactor the Outlook bridge']);
    expect(titles('codex')).toEqual(['Refactor the Outlook bridge']);
    expect(titles('아웃룩')).toEqual(['Refactor the Outlook bridge']);
    expect(titles('섀도우루프')).toEqual(['ShadowLoop']);
    expect(titles('hermes')).toEqual(['ShadowLoop']);
    expect(titles('없는 대화')).toEqual([]);
  });
  test('labels are made from the full list first, so a filtered row keeps the label it had', () => {
    const at = new Date(NOW).toISOString();
    const full = [
      {id: 'c1', title: '같은 제목', agent: 'claude' as const, state: 'ended' as const, resumable: true, updatedAt: at, revision: 1},
      {id: 'c2', title: '같은 제목', agent: 'claude' as const, state: 'ended' as const, resumable: true, updatedAt: at, revision: 1},
      {id: 'c3', title: '다른 제목', agent: 'codex' as const, state: 'ended' as const, resumable: true, updatedAt: at, revision: 1},
    ];
    const labels = remoteHistoryRowLabels(full);
    const kept = filterRemoteHistory(full.map((row, index) => ({row, label: labels[index]!})), '같은', ({row}) => [row.title]);
    expect(kept.map(entry => entry.label)).toEqual([labels[0]!, labels[1]!]);
    expect(kept[1]!.label.endsWith('· 대화 2')).toBe(true);
  });
});

describe('2026-12-07: the panel draws the groups and the filter, and the filter never reads', () => {
  const source = readFileSync(new URL('../src/RemoteWorkroomHistoryPanel.tsx', import.meta.url), 'utf8');
  test('copy, test ids, and the labels computed on the full lists before filtering', () => {
    expect(REMOTE_HISTORY_FILTER_LABEL).toBe('불러온 대화에서 찾기');
    expect(REMOTE_HISTORY_FILTER_HINT).toBe('이미 불러온 목록에서만 찾습니다.');
    expect(REMOTE_HISTORY_FILTER_EMPTY).toBe('불러온 목록에 맞는 대화가 없습니다.');
    expect(source).toContain('type="search" value={query} data-testid="remote-workroom-history-filter"');
    expect(source).toContain('const rowLabels = useMemo(() => remoteHistoryRowLabels(rows ?? []), [rows]);');
    expect(source).toContain('const recentLabels = useMemo(() => remoteHistoryRowLabels((recent ?? []).map(recentRow)), [recent]);');
    expect(source).toContain('filterRemoteHistory(recent.map((item, index) => ({item, label: recentLabels[index]!})), query,');
    expect(source).toContain('filterRemoteHistory(rows.map((row, index) => ({row, label: rowLabels[index]!})), query,');
    for (const id of ['remote-workroom-history-recent-row', 'remote-workroom-history-row', 'remote-workroom-history-view']) expect(source).toContain(`data-testid="${id}"`);
    // The filter's only handler sets the query: no read, no paging.
    expect(source).toContain('onChange={event => setQuery(event.target.value)} />');
    expect(source).not.toMatch(/setQuery\([^)]*\)[^;\n]*(load|listRemote)/);
    // Resume keeps its confirm guard; no one-tap clear was added.
    expect(source).toContain('if (performance.now() - armedAt.current < REMOTE_HISTORY_CONFIRM_GUARD_MS) return;');
  });
  test('the filter field is 16px and 44px on a phone, in rules that reach the history beside the panel; tokens only', () => {
    const css = readFileSync(new URL('../src/AiTerminalPanel.css', import.meta.url), 'utf8');
    const start = css.indexOf('@media (max-width: 640px), (pointer: coarse) {\n  .ai-terminal-history');
    const phone = css.slice(start, css.indexOf('\n}', start));
    expect(phone).toContain(':is(.ai-terminal-panel, .ai-terminal-history) .ai-terminal-history-filter-input { min-height: 44px; font-size: 16px; }');
    const block = css.slice(css.indexOf('/* 2026-12-07: the loaded rows under'), css.indexOf('/* A phone in either orientation: 44pt targets.'));
    expect(block).toContain(':is(.ai-terminal-panel, .ai-terminal-history) .ai-terminal-history-filter-input {');
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
  test('closed, nothing about the filter renders and nothing is read', async () => {
    let reads = 0;
    const html = renderToStaticMarkup(createElement((await import('../src/RemoteWorkroomHistoryPanel')).RemoteWorkroomHistoryPanel, {
      available: true, visible: true, online: true, host: 'host-0123456789', projects: [{targetId: 'control_1234', label: '프로젝트'}],
      transport: async () => { reads += 1; throw new Error('unused'); }, storage: null,
    }));
    expect(html).not.toContain('remote-workroom-history-filter');
    expect(reads).toBe(0);
  });
});
