import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {matchWorkroomFinderActions, nextNeedsAnswer, workroomChoiceOpens, workroomPastChoice, workroomEndedRowLabel, workroomRowName, workroomSessionGroups, type WorkroomFinderAction} from '../src/WorkroomSessionTabs';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

const session = (id: string, targetId: string, agent: AiTerminalSummary['agent'] = 'claude'): AiTerminalSummary =>
  ({id, targetId, agent, state: 'running', createdAt: '2026-11-07T10:00:00.000Z', exitCode: null, cols: 120, rows: 32});
const label = (targetId: string) => ({app: 'AgentsToZ_byCS', shadow: 'ShadowLoop', ops: 'AgentsToZ-OPS'} as Record<string, string>)[targetId];

describe('Workroom session rail', () => {
  test('an ended row says how it ended; a closed one is 「닫힘」, not 「오류로 종료」 (2026-12-20)', () => {
    expect(workroomEndedRowLabel(0)).toBe('정상 종료');
    for (const code of [129, 130, 143]) expect(workroomEndedRowLabel(code)).toBe('닫힘');
    expect(workroomEndedRowLabel(1)).toBe('오류로 종료');
    expect(workroomEndedRowLabel(137)).toBe('오류로 종료');
    expect(workroomEndedRowLabel(null)).toBe('종료됨');
  });
  test('groups by project in first-appearance order and keeps each row in its own order', () => {
    const groups = workroomSessionGroups([session('a', 'app'), session('c', 'shadow'), session('b', 'app'), session('d', 'ops')], label, id => id === 'ops');
    expect(groups.map(g => [g.title, g.ops, g.sessions.map(s => s.id)])).toEqual([
      ['AgentsToZ_byCS', false, ['a', 'b']],
      ['ShadowLoop', false, ['c']],
      ['AgentsToZ-OPS', true, ['d']],
    ]);
  });

  test('groups a checkout with its registered project, keeping a different same-name project separate', () => {
    const project = (target: string) => target === 'checkout' ? 'Triage branch' : 'Shared name';
    const parent = (target: string) => target === 'checkout' ? 'canonical' : target;
    const sessions = [session('a', 'checkout'), session('b', 'unrelated'), session('c', 'canonical')];
    const groups = workroomSessionGroups(sessions, project, () => false, parent);
    expect(groups.map(group => [group.targetId, group.title, group.sessions.map(row => [row.id, row.targetId])])).toEqual([
      ['canonical', 'Shared name', [['a', 'checkout'], ['c', 'canonical']]],
      ['unrelated', 'Shared name', [['b', 'unrelated']]],
    ]);
  });

  test('a project the list does not know is still a group, never dropped', () => {
    expect(workroomSessionGroups([session('x', 'gone')], label, () => false).map(g => g.title)).toEqual(['프로젝트']);
  });

  test('the row reads as its agent under the project heading, and keeps an unrelated label whole', () => {
    expect(workroomRowName('AgentsToZ_byCS · codex #2', 'AgentsToZ_byCS')).toBe('codex #2');
    expect(workroomRowName('AgentsToZ_byCS · hermes · Claude', 'AgentsToZ_byCS')).toBe('hermes · Claude');
    expect(workroomRowName('ShadowLoop · claude', 'AgentsToZ_byCS')).toBe('ShadowLoop · claude');
    expect(workroomRowName('AgentsToZ_byCS · ', 'AgentsToZ_byCS')).toBe('AgentsToZ_byCS · ');
  });

  test('⌘J goes to the next 「응답 필요」 after the selected row, wrapping, and nowhere when none waits', () => {
    const rows = ['a', 'b', 'c', 'd'].map(id => ({id}));
    const waiting = new Set(['a', 'c']);
    expect(nextNeedsAnswer(rows, 'a', id => waiting.has(id))).toBe('c');
    expect(nextNeedsAnswer(rows, 'c', id => waiting.has(id))).toBe('a');
    expect(nextNeedsAnswer(rows, 'd', id => waiting.has(id))).toBe('a');
    expect(nextNeedsAnswer(rows, '', id => waiting.has(id))).toBe('a');
    expect(nextNeedsAnswer(rows, 'a', id => id === 'a')).toBe('a');
    expect(nextNeedsAnswer(rows, 'b', () => false)).toBeNull();
    expect(nextNeedsAnswer([], '', () => true)).toBeNull();
  });

  test('the shortcuts read the physical key (Korean input source) and only with ⌘ alone', () => {
    const source = readFileSync(new URL('../src/WorkroomSessionTabs.tsx', import.meta.url), 'utf8');
    expect(source).toContain("event.code === 'KeyJ'");
    expect(source).toContain('/^Digit([1-9])$/');
    expect(source).toContain('!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing');
  });

  test('M5 review R9: ⌥ on a past conversation only ever views it — where no view exists it does nothing, never a resume', () => {
    expect(workroomPastChoice(true, true)).toBe('view');
    expect(workroomPastChoice(true, false)).toBe('no-view');
    expect(workroomPastChoice(false, true)).toBe('resume');
    expect(workroomPastChoice(false, false)).toBe('resume');
    // Both the finder's ⌥↩ and a row's ⌥click go through it, and nothing else resumes after an ⌥ choice.
    const source = readFileSync(new URL('../src/WorkroomSessionTabs.tsx', import.meta.url), 'utf8');
    expect(source.match(/choosePast\(/g)?.length).toBe(2);
    expect(source).not.toContain('viewPast(item.record))) void resumePast');
    expect(source).not.toContain('viewPast(record))) void resumePast');
  });

  test('M5 review R8: ⌘1–9, ⌘K or a click on the session in view opens it again only when a past conversation covers it', () => {
    expect(workroomChoiceOpens('a', 'b', {fullscreen: false})).toBe(true);
    expect(workroomChoiceOpens('a', 'a', {fullscreen: false})).toBe(false);
    expect(workroomChoiceOpens('a', 'a', {fullscreen: false, pastViewing: 'past-blog'})).toBe(true);
    expect(workroomChoiceOpens('a', 'a', {fullscreen: true})).toBe(true);
  });

  test('the rail styles stay token-only (no colour literals)', () => {
    const css = readFileSync(new URL('../src/AiTerminalPanel.css', import.meta.url), 'utf8');
    const rail = css.slice(css.indexOf('/* ── Rail layout (2026-11-07)'));
    expect(rail.length).toBeGreaterThan(1000);
    expect(rail).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
  });
});

describe('⌘K finder actions (wr-actions)', () => {
  const act = (id: string, label: string, keywords = ''): WorkroomFinderAction => ({id, label, keywords, run: () => {}});
  const actions = [act('view-split', '보기: 나란히', 'view split 브라우저'), act('view-browser', '보기: 브라우저', 'view browser'), act('restart', '다시 시작', 'restart 재시작')];
  const ids = (tokens: string[]) => matchWorkroomFinderActions(actions, tokens).map(a => a.id);
  test('no words lists every action in the panel order', () => expect(ids([])).toEqual(['view-split', 'view-browser', 'restart']));
  test('a visible-name match comes before a keyword-only match', () => expect(ids(['브라우저'])).toEqual(['view-browser', 'view-split']));
  test('every word must match; English keywords find Korean actions', () => {
    expect(ids(['restart'])).toEqual(['restart']);
    expect(ids(['보기', 'split'])).toEqual(['view-split']);
    expect(ids(['다시', 'browser'])).toEqual([]);
  });
  test('the finder action CSS uses tokens only', () => {
    const css = readFileSync(new URL('../src/WorkroomSessionTabs.css', import.meta.url), 'utf8');
    expect(css).toContain('data-kind="action"');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/);
  });
  // 2026-12-06 tester: a live option tagged data-session-id came before the session's tab in the panel, so the full-screen
  // view's focus return (AiTerminalPanel, the first [data-session-id] match) and row lookups found the hidden finder option.
  test('a finder option names its session with its own attribute, never data-session-id', () => {
    const source = readFileSync(new URL('../src/WorkroomSessionTabs.tsx', import.meta.url), 'utf8');
    const options = source.split('\n').filter(line => line.includes('role="option"'));
    expect(options.length).toBeGreaterThan(0);
    for (const line of options) expect(line).not.toContain('data-session-id=');
    expect(source).toContain('data-finder-session-id={item.session.id}');
  });
});
