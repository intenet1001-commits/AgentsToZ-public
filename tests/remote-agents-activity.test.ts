import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {AiTerminalActivityEntry} from '../src/aiTerminalProtocol';
import type {MobileAgentRow} from '../src/mobileAgents';
import {normalizeMobileAgents} from '../src/mobileAgents';
import {
  fromMacState, overlayRemoteAgents, remoteAgentPresentation, remoteAgentsCountsText, remoteAgentsGroupCounts, remoteAgentsHaveWorkrooms,
  remoteAgentsWorkroomCounts, remoteAgentUnread,
} from '../src/remoteAgentsActivity';
import {workroomRemoteActivityAllowed, workroomScopeViaCommunity, workroomTabActivitySource} from '../src/workroomTabActivity';

const WR = (n: number) => `55555555-5555-4555-8555-5555555555${String(n).padStart(2, '0')}`;
const row = (ref: string, kind: MobileAgentRow['kind'], state: MobileAgentRow['state']): MobileAgentRow =>
  ({ref, kind, projectId: 'project-a-0001', project: 'A', agent: 'claude', surface: kind === 'workroom' ? 'workroom' : 'cmux', state, title: null, branch: null, ageSeconds: 30, open: kind === 'workroom' ? 'workroom' : 'window'});
const EXT = 'ag_' + 'a'.repeat(32);
const entry = (sessionId: string, state: string, since = 1_000, exact = true): AiTerminalActivityEntry => ({sessionId, state, since, exact});

describe('「에이전트」 with terminal-activity-v1 laid over (remoteAgentsActivity)', () => {
  // The Mac's list: its own grouping (needs-answer, working, idle). turn-finished arrives as idle there.
  const rows = [row(WR(1), 'workroom', 'working'), row(EXT, 'external', 'working'), row(WR(2), 'workroom', 'idle'), row(WR(3), 'workroom', 'needs-answer'), row(WR(4), 'workroom', 'idle')];

  test('no snapshot: null, so the list reads exactly as before (an older Mac, a saved list, before the first look)', () => {
    expect(overlayRemoteAgents(rows, null, {})).toBeNull();
  });

  test('the feed labels and order: 응답 필요 → 작업 중 → 완료 → 응답 멈춤, then 대기 apart; stable within a state', () => {
    const activity = new Map([entry(WR(1), 'needs-answer'), entry(WR(2), 'turn-finished'), entry(WR(3), 'working'), entry(WR(4), 'turn-finished', 1_000, false)].map(e => [e.sessionId, e]));
    const overlay = overlayRemoteAgents(rows, activity, {})!;
    expect(overlay.active.map(r => r.ref)).toEqual([WR(1), EXT, WR(3), WR(2), WR(4)]);
    expect(overlay.idle).toEqual([]);
    expect(overlay.active.map(r => overlay.presentation.get(r.ref)?.label ?? 'external')).toEqual(['응답 필요', 'external', '작업 중', '완료', '응답 멈춤']);
    // Another app's agent keeps the Mac's own label: no presentation for it.
    expect(overlay.presentation.has(EXT)).toBe(false);
  });

  test('a finished turn acknowledged on this phone reads 대기 and leaves 활동 중; a later turn is new again', () => {
    const activity = new Map([[WR(2), entry(WR(2), 'turn-finished', 5_000)]]);
    const acked = overlayRemoteAgents(rows, activity, {[WR(2)]: 5_000})!;
    expect(acked.presentation.get(WR(2))?.label).toBe('대기');
    expect(acked.idle.map(r => r.ref)).toContain(WR(2));
    const later = overlayRemoteAgents(rows, new Map([[WR(2), entry(WR(2), 'turn-finished', 9_000)]]), {[WR(2)]: 5_000})!;
    expect(later.presentation.get(WR(2))?.label).toBe('완료');
    expect(later.active.map(r => r.ref)).toContain(WR(2));
  });

  test('응답 필요 is never acknowledged away', () => {
    expect(remoteAgentPresentation(row(WR(1), 'workroom', 'idle'), entry(WR(1), 'needs-answer', 5), {[WR(1)]: 99}).label).toBe('응답 필요');
  });

  test('a Workroom the snapshot does not name keeps the Mac\'s list state; an unknown state reads 실행 중', () => {
    expect(remoteAgentPresentation(row(WR(9), 'workroom', 'needs-answer'), undefined, {}).label).toBe('응답 필요');
    expect(remoteAgentPresentation(row(WR(9), 'workroom', 'idle'), undefined, {}).label).toBe('대기');
    expect(remoteAgentPresentation(row(WR(9), 'workroom', 'idle'), entry(WR(9), 'a-new-state'), {}).label).toBe('실행 중');
  });

  test('a Workroom that ended since the list was read is in neither group and is named for a list re-read', () => {
    // An exited working row and an exited idle row; an external row whose ref matches nothing is untouched.
    const activity = new Map([entry(WR(1), 'exited'), entry(WR(2), 'exited'), entry(WR(3), 'working')].map(e => [e.sessionId, e]));
    const overlay = overlayRemoteAgents(rows, activity, {})!;
    expect(overlay.ended).toEqual([WR(1), WR(2)]);
    expect(overlay.active.map(r => r.ref)).toEqual([EXT, WR(3)]);
    expect(overlay.idle.map(r => r.ref)).toEqual([WR(4)]);
    expect(overlay.presentation.has(WR(1))).toBe(false);
    expect([...overlay.presentation.values()].some(p => p.group === 'ended')).toBe(false);
    expect(overlayRemoteAgents(rows, new Map(), {})!.ended).toEqual([]);
  });

  test('the list re-reads agents.list when rows ended, and a throwing terminal transport reads as a rejection', () => {
    const source = readFileSync(join(import.meta.dir, '../src/RemoteAgentsList.tsx'), 'utf8');
    expect(source).toMatch(/overlay\.ended\.join/);
    expect(source).toMatch(/rereadFor\.current=endedKey;readRef\.current\(\)/);
    expect(source).toMatch(/Promise\.resolve\(\)\.then\(\(\)=>send\(/);
  });

  test('the list is asked about the feature only when it holds a Workroom', () => {
    expect(remoteAgentsHaveWorkrooms([row(EXT, 'external', 'idle')])).toBe(false);
    expect(remoteAgentsHaveWorkrooms(rows)).toBe(true);
  });

  test('the agents.list DTO is unchanged: a row with an activity key is still refused by the phone normalizer', () => {
    const good = {rows: [row(WR(1), 'workroom', 'working')]};
    expect(normalizeMobileAgents(good).rows).toHaveLength(1);
    expect(() => normalizeMobileAgents({rows: [{...row(WR(1), 'workroom', 'working'), activity: 'turn-finished'}]})).toThrow();
  });
});

describe('「활동 중」 counts, 「안 읽음만」 and the Mac\'s Workroom counts (2026-12-07)', () => {
  const rows = [row(WR(1), 'workroom', 'working'), row(EXT, 'external', 'working'), row(WR(2), 'workroom', 'idle'), row(WR(3), 'workroom', 'needs-answer'),
    row(WR(4), 'workroom', 'idle'), row(WR(5), 'workroom', 'working'), row(WR(6), 'workroom', 'working')];
  const EXT_Q = 'ag_' + 'b'.repeat(32);
  const activity = new Map([entry(WR(1), 'needs-answer'), entry(WR(2), 'turn-finished'), entry(WR(3), 'working'), entry(WR(4), 'turn-finished', 1_000, false),
    entry(WR(5), 'a-new-state'), entry(WR(6), 'working')].map(e => [e.sessionId, e]));

  test('one count line in the feed\'s order, zeros left out, no 대기 or 종료; another app\'s row counts by the Mac\'s state', () => {
    const overlay = overlayRemoteAgents(rows, activity, {})!;
    const counts = remoteAgentsGroupCounts(overlay.active, overlay.presentation);
    expect(counts.map(c => c.group)).toEqual(['needs-answer', 'working', 'finished', 'stopped', 'running']);
    expect(remoteAgentsCountsText(counts)).toBe('응답 필요 1 · 작업 중 3 · 완료 1 · 응답 멈춤 1 · 실행 중 1');
    // A list with only working rows says only that.
    expect(remoteAgentsCountsText(remoteAgentsGroupCounts([row(WR(1), 'workroom', 'working')], new Map()))).toBe('작업 중 1');
    // 대기 (an idle row) is never counted, and an empty list says nothing.
    expect(remoteAgentsGroupCounts([row(WR(9), 'workroom', 'idle')], null)).toEqual([]);
    expect(remoteAgentsGroupCounts([], null)).toEqual([]);
  });

  test('without an overlay every row reads the Mac\'s state (an older Mac, a saved list)', () => {
    const plain = rows.filter(r => r.state !== 'idle');
    expect(remoteAgentsCountsText(remoteAgentsGroupCounts(plain, null))).toBe('응답 필요 1 · 작업 중 4');
    expect(fromMacState({state: 'needs-answer'}).group).toBe('needs-answer');
  });

  test('unread: 응답 필요, 완료 and 응답 멈춤 only; another app\'s row when the Mac says it needs an answer', () => {
    const overlay = overlayRemoteAgents(rows, activity, {})!;
    const unread = overlay.active.filter(r => remoteAgentUnread(r, overlay.presentation)).map(r => r.ref);
    expect(unread).toEqual([WR(1), WR(2), WR(4)]);
    expect(remoteAgentUnread(row(EXT, 'external', 'working'), overlay.presentation)).toBe(false);
    expect(remoteAgentUnread(row(EXT_Q, 'external', 'needs-answer'), overlay.presentation)).toBe(true);
    // A finished turn acknowledged on this phone reads 대기: no longer unread.
    const acked = overlayRemoteAgents(rows, activity, {[WR(2)]: 1_000})!;
    expect(remoteAgentUnread(row(WR(2), 'workroom', 'idle'), acked.presentation)).toBe(false);
    // Without an overlay, a Workroom row the Mac lists as 답 필요 is unread; working is not.
    expect(remoteAgentUnread(row(WR(3), 'workroom', 'needs-answer'), null)).toBe(true);
    expect(remoteAgentUnread(row(WR(1), 'workroom', 'working'), null)).toBe(false);
    // An external row's ref never borrows a Workroom presentation.
    expect(remoteAgentUnread(row(EXT, 'external', 'working'), new Map([[EXT, {group: 'finished', label: '완료', tone: 'finished'}]]))).toBe(false);
  });

  test('the Mac\'s Workroom counts come from the overlay\'s Workroom rows only; null without an overlay', () => {
    const overlay = overlayRemoteAgents([...rows, row(EXT_Q, 'external', 'needs-answer')], activity, {})!;
    expect(remoteAgentsWorkroomCounts(overlay)).toEqual({needsAnswer: 1, finished: 1, stopped: 1, working: 2});
    expect(remoteAgentsWorkroomCounts(null)).toBeNull();
    expect(remoteAgentsWorkroomCounts(overlayRemoteAgents([row(WR(1), 'workroom', 'idle')], new Map(), {}))).toEqual({needsAnswer: 0, finished: 0, stopped: 0, working: 0});
  });

  test('the list: filter before the held order, 대기 중 hidden, the screen walks the filtered rows, 기다리는 작업 unfiltered', () => {
    const source = readFileSync(join(import.meta.dir, '../src/RemoteAgentsList.tsx'), 'utf8');
    const filter = source.indexOf('const listedActive=unreadOnly?allActive.filter(r=>remoteAgentUnread(r,overlay?.presentation)):allActive;');
    expect(filter).toBeGreaterThan(0);
    expect(source.indexOf('useHeldRowOrder(listedActive')).toBeGreaterThan(filter);
    expect(source).toContain('const unreadOnly=unreadOnlyOn&&!!liveRows;');
    expect(source).toContain('const idle=unreadOnly?[]:idleRows;');
    expect(source).toContain('const ordered=[...active,...shownIdle];');
    // 기다리는 작업 stays on the overlay as it is.
    expect(source).toContain('const waitingRows:RemoteAgentWaitingRow[]=(overlay?overlay.active:liveRows??[])');
    expect(source).toContain("export const AGENTS_UNREAD_ONLY_KEY='agentstoz.agents.unreadOnly.v1';");
    expect(source).toContain('title="이 휴대폰에서 아직 열지 않은 응답 필요·완료·응답 멈춤만 봅니다"');
    expect(source).toContain('안 읽은 것만 보는 중 · 나머지 {hiddenByUnread}개 숨김');
    expect(source).toContain('확인할 응답·완료가 없습니다.');
    // The filter only hides: nothing acknowledges or clears in its path.
    const toggle = source.slice(source.indexOf('const chooseUnreadOnly='), source.indexOf('\n', source.indexOf('const chooseUnreadOnly=')));
    expect(toggle).not.toMatch(/acknowledge|writeCleared|setCleared/);
    // Lifted by a JSON string, never by identity.
    expect(source).toContain('useEffect(()=>{onStatesRef.current?.(host,statesKey?JSON.parse(statesKey) as RemoteAgentsMacStates:null);},[host,statesKey]);');
  });
});

describe('T9 — which states a session tab strip may show (workroomTabActivity)', () => {
  const features = ['terminal-submission-v1', 'terminal-activity-v1'];

  test('the person\'s own remote Mac with the feature shows badges', () => {
    expect(workroomRemoteActivityAllowed({remote: true, sessionScope: 'host-a', features})).toBe(true);
    expect(workroomTabActivitySource({remote: true, sessionScope: 'host-a', remoteAdvertised: true})).toBe('remote');
  });

  test('a remote Mac without the feature shows none (and so is never asked)', () => {
    expect(workroomRemoteActivityAllowed({remote: true, sessionScope: 'host-a', features: ['terminal-submission-v1']})).toBe(false);
    expect(workroomRemoteActivityAllowed({remote: true, sessionScope: 'host-a', features: undefined})).toBe(false);
    expect(workroomTabActivitySource({remote: true, sessionScope: 'host-a', remoteAdvertised: false})).toBe('none');
  });

  test('community stays neutral even if a device advertised the feature', () => {
    for (const scope of ['community:dev-1', 'community-thread:dev-1', 'directory:dev-1']) {
      expect(workroomScopeViaCommunity(scope)).toBe(true);
      expect(workroomRemoteActivityAllowed({remote: true, sessionScope: scope, features})).toBe(false);
      expect(workroomTabActivitySource({remote: true, sessionScope: scope, remoteAdvertised: true})).toBe('none');
    }
    expect(workroomTabActivitySource({remote: false, sessionScope: 'community:dev-1', remoteAdvertised: false})).toBe('none');
  });

  test('this Mac\'s own sessions read the local board (app, pop-out, local directory dialog)', () => {
    for (const scope of ['local', 'directory:local', 'popout']) expect(workroomTabActivitySource({remote: false, sessionScope: scope, remoteAdvertised: false})).toBe('local');
    expect(workroomScopeViaCommunity('directory:local')).toBe(false);
  });

  test('the panel reads activity only through this rule (no ad-hoc scope test left)', () => {
    const panel = readFileSync(join(import.meta.dir, '../src/AiTerminalPanel.tsx'), 'utf8');
    expect(panel).toContain('setActivitySupported(workroomRemoteActivityAllowed({remote,sessionScope,features:r.features}))');
    expect(panel).toContain("activityLocal={workroomTabActivitySource({remote,sessionScope,remoteAdvertised:activitySupported})==='local'}");
    // The community executor's allow-list is not widened by this mission.
    const control = readFileSync(join(import.meta.dir, '../src/agentDialogueControl.ts'), 'utf8');
    const allow = /AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS[^\n]*/.exec(control)?.[0] ?? '';
    expect(allow).not.toContain('activity');
  });
});
