/**
 * 「연결한 Mac」 on the phone's Home (src/RemoteFleetCard.tsx): one row per Mac paired here with one 「열기」, always shown; read
 * only while 「자세히」 is open — terminal `list` for the running count, `usage.weekly` for the allowance of the Macs other than
 * the selected one (Home's 「주간 잔여」 card shows that one, once) — with an older Mac's refusal said as
 * 「업데이트 필요」 and community devices by name and kind only. The browser journey (three Macs, request counts, 44px targets)
 * is tests/remote-fleet-card.e2e.mjs.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// The repository root, not the process cwd: `bun run test` runs with `--cwd tests`.
const repo = (path: string) => join(import.meta.dir, '..', path);
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {AiTerminalRequest, AiTerminalResponse, AiTerminalSummary} from '../src/aiTerminalProtocol';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {
  RemoteFleetCard, createRemoteFleetReader, fleetCommunityListLine, fleetCommunityOthers, fleetFoldedNote, fleetPairedTwinWarning, fleetReadAtLine,
  fleetRoster, fleetSessionsText, fleetTwinWarning, fleetWeeklyText,
  type FleetMac, type FleetMacRead, type FleetReaderState,
} from '../src/RemoteFleetCard';
import {FLEET_CARD_TITLE, FLEET_NATIVE_LINKS_NOTE, FLEET_QUIET_NOT_READ, FLEET_UPDATE_REQUIRED} from '../src/remoteControlScreenText';
import {isBackgroundTerminalRequest} from '../src/remoteControlRelayController';

const NOW = Date.parse('2026-11-05T03:00:00.000Z');
const mac = (over: Partial<FleetMac> = {}): FleetMac => ({hostId: 'host-a', name: '아젠투지 1호', stateLabel: '연결됨', tone: 'online', heard: '응답 중 · 종단간 암호화', reach: 'ready', workspace: true, controlId: 'control_a', selected: false, ...over});
const session = (state: 'running' | 'exited', id: string) => ({sessionId: id, state} as unknown as AiTerminalSummary);
const weeklyRows = [{provider: 'claude', buckets: [{label: '주간', remainingPercent: 63, resetsAt: null}], checkedAt: new Date(NOW - 30_000).toISOString(), source: 'statusline', connected: true}];

function harness(answers: {list?: (host: string) => Promise<AiTerminalResponse>; weekly?: (host: string) => Promise<MobileWorkspaceResult>; community?: () => Promise<MobileWorkspaceResult>} = {}) {
  const sent: Array<{host: string; kind: string}> = [];
  let last: FleetReaderState | null = null;
  const reader = createRemoteFleetReader({
    now: () => NOW,
    send: async (host: string, request: AiTerminalRequest) => {
      sent.push({host, kind: request.operation});
      return answers.list ? answers.list(host) : {sessions: [session('running', 's1'), session('exited', 's2'), session('running', 's3')]} as AiTerminalResponse;
    },
    workspace: async (host: string, request: MobileWorkspaceRequest) => {
      const action = (request as {workspace: {action: string}}).workspace.action;
      sent.push({host, kind: action});
      if (action === 'community.status') return answers.community ? answers.community() : {kind: 'workspace', action: 'community.status', community: {devices: [{ref: '0123456789abcdef', name: '아젠투지 3호 / OPS', kind: 'ops'}]}} as unknown as MobileWorkspaceResult;
      return answers.weekly ? answers.weekly(host) : {kind: 'workspace', action: 'usage.weekly', weeklyUsage: weeklyRows} as unknown as MobileWorkspaceResult;
    },
  }, state => { last = state; });
  return {reader, sent, state: () => last ?? reader.state()};
}

test('a reachable Mac is asked once: list for the running count, then usage.weekly on its own control id', async () => {
  const {reader, sent, state} = harness();
  await reader.readMac(mac());
  expect(sent).toEqual([{host: 'host-a', kind: 'list'}, {host: 'host-a', kind: 'usage.weekly'}]);
  const read = state().macs['host-a']!;
  expect(read.sessions).toBe(2);
  expect(read.weeklyState).toBe('ready');
  expect(read.readAt).toBe(NOW);
  expect(fleetSessionsText(mac(), read)).toBe('2개 실행 중');
  expect(fleetWeeklyText(mac(), read, NOW)).toContain('63%');
});

test('both reads are background reads on the relay (a tap goes first) and change nothing', () => {
  expect(isBackgroundTerminalRequest({operation: 'list', requestId: 'r1'} as AiTerminalRequest)).toBe(true);
  expect(isBackgroundTerminalRequest({operation: 'workspace', requestId: 'r2', targetId: 'control_a', workspace: {action: 'usage.weekly'}} as unknown as AiTerminalRequest)).toBe(true);
});

test('an older Mac refusing usage.weekly says 「업데이트 필요」 and is never asked again on this page; its list still counts', async () => {
  const {reader, sent, state} = harness({weekly: async () => { throw new Error('지원하지 않는 모바일 작업입니다.'); }});
  await reader.readMac(mac());
  expect(state().macs['host-a']!.weeklyState).toBe('update-required');
  expect(fleetWeeklyText(mac(), state().macs['host-a'], NOW)).toBe(FLEET_UPDATE_REQUIRED);
  await reader.readMac(mac());
  // The one read asks with the extended-list flag (Grok Bot), then once without it after the refusal — and never again.
  expect(sent.filter(item => item.kind === 'usage.weekly')).toHaveLength(2);
  expect(sent.filter(item => item.kind === 'list')).toHaveLength(2);
  expect(state().macs['host-a']!.sessions).toBe(2);
});

test('a network failure is not a refusal: it is said on that row and asked again on the next refresh', async () => {
  let fail = true;
  const {reader, sent, state} = harness({weekly: async () => { if (fail) throw new Error('릴레이에 연결하지 못했습니다.'); return {kind: 'workspace', action: 'usage.weekly', weeklyUsage: weeklyRows} as unknown as MobileWorkspaceResult; }});
  await reader.readMac(mac());
  expect(state().macs['host-a']!.weeklyState).toBe('error');
  expect(fleetWeeklyText(mac(), state().macs['host-a'], NOW)).toBe('릴레이에 연결하지 못했습니다.');
  fail = false;
  await reader.readMac(mac());
  expect(sent.filter(item => item.kind === 'usage.weekly')).toHaveLength(2);
  expect(state().macs['host-a']!.weeklyState).toBe('ready');
});

test('one Mac failing leaves the others: each row keeps its own answer', async () => {
  const {reader, state} = harness({list: async host => { if (host === 'host-b') throw new Error('Mac이 응답하지 않습니다.'); return {sessions: [session('running', 'x')]} as AiTerminalResponse; }});
  await Promise.all([reader.readMac(mac()), reader.readMac(mac({hostId: 'host-b', controlId: 'control_b'}))]);
  expect(state().macs['host-a']!.sessions).toBe(1);
  expect(state().macs['host-b']!.sessions).toBeNull();
  expect(fleetSessionsText(mac({hostId: 'host-b'}), state().macs['host-b'])).toBe('Mac이 응답하지 않습니다.');
  // The other Mac's weekly read still ran.
  expect(state().macs['host-b']!.weeklyState).toBe('ready');
});

test('a Mac that does not speak workspace-v1 is not asked usage.weekly; one with no project shown here says why', async () => {
  const {reader, sent, state} = harness();
  await reader.readMac(mac({workspace: false}));
  expect(sent.map(item => item.kind)).toEqual(['list']);
  expect(state().macs['host-a']!.weeklyState).toBe('update-required');
  await reader.readMac(mac({hostId: 'host-c', controlId: ''}));
  expect(sent.filter(item => item.host === 'host-c').map(item => item.kind)).toEqual(['list']);
  expect(fleetWeeklyText(mac({controlId: ''}), state().macs['host-c'], NOW)).toContain('프로젝트가 없어');
});

test('a Mac being read is not asked twice at once (the answer on its way is the answer)', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const {reader, sent} = harness({list: async () => { await gate; return {sessions: []} as unknown as AiTerminalResponse; }});
  const first = reader.readMac(mac());
  await reader.readMac(mac());
  release();
  await first;
  expect(sent.filter(item => item.kind === 'list')).toHaveLength(1);
});

test('quiet and unreachable Macs are not guessed: they say why nothing was asked', () => {
  expect(fleetSessionsText(mac({reach: 'quiet'}), undefined)).toBe(FLEET_QUIET_NOT_READ);
  expect(fleetWeeklyText(mac({reach: 'long-quiet'}), undefined, NOW)).toBe(FLEET_QUIET_NOT_READ);
  expect(fleetSessionsText(mac({reach: 'not-online'}), undefined)).toBe('연결되면 확인합니다');
  expect(fleetSessionsText(mac(), undefined)).toBe('확인 전');
});

// 2026-11-08, iPhone 17 Pro: the note sent people to Home for shortcuts that live in the 「Mac 화면」 sheet.
test('the note names the sheet the shortcuts are in', () => {
  expect(FLEET_NATIVE_LINKS_NOTE).toContain('오른쪽 위 「Mac 화면」의 「승인·중단 바로 가기」');
  // A phone without the approval role sees the heading without 「승인」 (phone wave 2, 2026-12-07), and never 등록·승인 대기
  // there: the note says what each kind of phone opens, not one list for both (review 2026-12-07).
  expect(FLEET_NATIVE_LINKS_NOTE).toBe('관리 기기는 iOS 앱 오른쪽 위 「Mac 화면」의 「승인·중단 바로 가기」에서 등록·승인 대기와 원격 차단을, 다른 기기는 「중단 바로 가기」에서 원격 차단을 엽니다.');
  expect(FLEET_NATIVE_LINKS_NOTE).not.toContain('등록·승인 대기와 원격 차단은');
  expect(FLEET_NATIVE_LINKS_NOTE).not.toContain('앱 홈의');
});

// Phone audit 2026-11-08: the weekly allowance was on Home twice for the selected Mac (its card, and this list's row).
test('the selected Mac is listed but its weekly allowance is neither read nor shown here (Home\'s card has it)', async () => {
  const {reader, sent, state} = harness();
  await reader.readMac(mac({selected: true}));
  expect(sent).toEqual([{host: 'host-a', kind: 'list'}]);
  expect(state().macs['host-a']!.sessions).toBe(2);
  const html = renderToStaticMarkup(<RemoteFleetCard macs={[mac({selected: true}), mac({hostId: 'host-b', name: '2호'})]} phoneOnline
    community={null} knownCommunity={[]} send={async () => { throw new Error('no read'); }} workspace={async () => { throw new Error('no read'); }} onOpenWorkroom={() => undefined}/>);
  expect(html.match(/data-testid="remote-fleet-row"/g)).toHaveLength(2);
  expect(html).toContain('data-selected="true"');
});

test('community devices: name and kind only, and not the Macs already shown as rows', async () => {
  const {reader, state} = harness();
  const devices = await reader.readCommunity({hostId: 'host-a', opsControlId: 'control_ops'});
  expect(devices).toEqual([{ref: '0123456789abcdef', name: '아젠투지 3호 / OPS', kind: 'ops'}]);
  expect(state().communityHost).toBe('host-a');
  expect(fleetCommunityOthers([{ref: 'a'.repeat(16), name: '아젠투지 1호 / OPS', kind: 'ops'}, {ref: 'b'.repeat(16), name: '아젠투지 3호', kind: 'project'}], [mac()]))
    .toEqual([{ref: 'b'.repeat(16), name: '아젠투지 3호', kind: 'project'}]);
});

test('a failed community read keeps the last list (「not now」 is not 「nobody」)', async () => {
  let fail = false;
  const {reader, state} = harness({community: async () => { if (fail) throw new Error('커뮤니티에 연결하지 못했습니다.'); return {kind: 'workspace', action: 'community.status', community: {devices: [{ref: 'c'.repeat(16), name: '다른 기기', kind: 'ops'}]}} as unknown as MobileWorkspaceResult; }});
  await reader.readCommunity({hostId: 'host-a', opsControlId: 'control_ops'});
  fail = true;
  expect(await reader.readCommunity({hostId: 'host-a', opsControlId: 'control_ops'})).toBeNull();
  expect(state().community).toHaveLength(1);
  expect(state().communityError).toBe('커뮤니티에 연결하지 못했습니다.');
});

// Phone audit 2026-11-08: Home showed no Mac at all until 「기기 전체 브리핑」 was tapped open.
test('closed by default, every Mac is still listed with its state and one 「열기」 (44px), and nothing is read', () => {
  const opened: string[] = [];
  const element = <RemoteFleetCard macs={[mac(), mac({hostId: 'host-b', name: '2호', reach: 'quiet', tone: 'mac-silent', stateLabel: 'Mac 응답 없음'})]} phoneOnline
    community={null} knownCommunity={[]} send={async () => { throw new Error('no read while closed'); }} workspace={async () => { throw new Error('no read while closed'); }} onOpenWorkroom={host => opened.push(host)}/>;
  const html = renderToStaticMarkup(element);
  expect(html).toContain(FLEET_CARD_TITLE);
  expect(html).toContain('data-open="false"');
  expect(html.match(/data-testid="remote-fleet-row"/g)).toHaveLength(2);
  expect(html.match(/data-testid="remote-fleet-open"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="2호 열기"');
  expect(html).toContain('Mac 응답 없음');
  // What needs a read stays behind 「자세히」.
  expect(html).not.toContain('remote-fleet-sessions');
  expect(html).not.toContain('remote-fleet-weekly');
  expect(html).not.toContain('워크룸에서 세션 닫기');
  const css = readFileSync(repo('src/remote-control-portal.css'), 'utf8');
  expect(css).toMatch(/\.workspace-fleet-toggle \{[^}]*min-height:44px/);
  expect(css).toMatch(/\.workspace-fleet-open \{[^}]*min-height:44px/);
});

test('the card keys its reads on strings, never on the projects arrays (the list storm) and adds no protocol key', () => {
  const source = readFileSync(repo('src/RemoteFleetCard.tsx'), 'utf8');
  expect(source).toContain('[open, phoneOnline, readyKey]');
  expect(source).toContain('[open, communityKey]');
  expect(source).not.toMatch(/setInterval|setTimeout/);
  expect(source).not.toMatch(/localStorage|sessionStorage/);
  const portal = readFileSync(repo('src/remote-control-portal-main.tsx'), 'utf8');
  expect(portal).toContain('<RemoteFleetCard');
  // Only existing requests: terminal list, usage.weekly, community.status.
  expect(source).not.toMatch(/action:\s*'(?!community\.status)[a-z.]+'/);
});

// Phone audit 2026-11-08: two sentences under the list contradicted the page. 「iOS 앱 오른쪽 위 「Mac 화면」…」 was drawn in Safari,
// which has no such button, and 「공유 OPS 기억 후보는 Mac에서만 승인합니다」 sat above the portal's own 「저장」·「거절」 for
// those candidates (the host accepts `ops.memory.review` from a SAS-approved 개인 포털). The browser journey checks the note
// is absent in Safari (tests/remote-fleet-card.e2e.mjs).
test('the native-shortcut note is drawn only inside the iOS app, and the card never says OPS memory is Mac-only', () => {
  const source = readFileSync(repo('src/RemoteFleetCard.tsx'), 'utf8');
  expect(source).toContain('{inApp && <p className="workspace-weekly-note" data-testid="remote-fleet-native-note">{FLEET_NATIVE_LINKS_NOTE}</p>}');
  expect(source).toContain('inApp = false}: RemoteFleetCardProps');
  expect(source).not.toContain('FLEET_OPS_MEMORY_MAC_ONLY');
  expect(source).not.toContain('Mac에서만 승인');
  const portal = readFileSync(repo('src/remote-control-portal-main.tsx'), 'utf8');
  expect(portal).toContain("inApp={qrMismatchSurface()==='app'}");
  expect(portal).toContain("PORTAL_IS_BUNDLED || (window as Window & { agentstozNativeWorkroom?: boolean }).agentstozNativeWorkroom === true ? 'app' : 'browser'");
  // The behaviour the sentence contradicted stays: the portal still reviews candidates.
  expect(portal).toContain("controller.sendAction('ops.memory.review'");
  expect(portal).not.toContain('FLEET_OPS_MEMORY_MAC_ONLY');
  expect(portal).not.toContain('Mac에서만 승인');
});

// 2026-12-07: each Mac's Workroom states, display only — one inline badge on the folded row, nothing for a Mac with no entry,
// and no read or timer of the card's own.
test('the folded row carries one badge from the states it is given, and the card reads nothing for it', () => {
  const states = {
    'host-a': {needsAnswer: 0, finished: 0, stopped: 0, working: 2, readAt: NOW, failed: false},
    'host-b': {needsAnswer: 1, finished: 1, stopped: 0, working: 0, readAt: NOW, failed: false},
    'host-c': {needsAnswer: 0, finished: 0, stopped: 0, working: 0, readAt: null, failed: true},
    'host-d': {needsAnswer: 0, finished: 0, stopped: 0, working: 0, readAt: NOW, failed: false},
  };
  const html = renderToStaticMarkup(<RemoteFleetCard macs={[mac({selected: true}), mac({hostId: 'host-b', name: '2호'}), mac({hostId: 'host-c', name: '3호'}), mac({hostId: 'host-d', name: '4호'}), mac({hostId: 'host-e', name: '5호'})]} phoneOnline
    community={null} knownCommunity={[]} send={async () => { throw new Error('no read while closed'); }} workspace={async () => { throw new Error('no read while closed'); }} onOpenWorkroom={() => {}} states={states}/>);
  const badges = [...html.matchAll(/data-testid="remote-fleet-badge">([^<]*)</g)].map(match => match[1]);
  expect(badges).toEqual(['작업 중 2', '응답 필요 1', '상태 확인 못 함']);
  // One per row at most, after the state word, inside the name line; a row with a badge stays one line.
  expect(html.match(/data-badge="true"/g)).toHaveLength(3);
  expect(html).toMatch(/data-testid="remote-fleet-state">연결됨<\/span><span class="workspace-fleet-badge" data-tone="working" data-testid="remote-fleet-badge">작업 중 2</);
  // 「자세히」's 워크룸 상태 is behind the toggle.
  expect(html).not.toContain('remote-fleet-states');
  const css = readFileSync(repo('src/remote-control-portal.css'), 'utf8');
  expect(css).toMatch(/\.workspace-fleet-name\[data-badge\] \{ flex-wrap:nowrap; \}/);
  expect(css).toMatch(/\.workspace-fleet-badge \{[^}]*text-overflow:ellipsis[^}]*white-space:nowrap/);
  const source = readFileSync(repo('src/RemoteFleetCard.tsx'), 'utf8');
  expect(source).toContain('{workroom && <div><dt>워크룸 상태</dt><dd data-testid="remote-fleet-states">{fleetMacStatesText(workroom, now)}</dd></div>}');
  // The portal builds the record from what it read, memoized by a string, and lifts the selected Mac's like 기다리는 작업.
  const portal = readFileSync(repo('src/remote-control-portal-main.tsx'), 'utf8');
  expect(portal).toContain('const fleetStates=useMemo(()=>Object.fromEntries(JSON.parse(fleetStatesKey) as [string,FleetMacStates][]) as Record<string,FleetMacStates>,[fleetStatesKey]);');
  expect(portal).toContain('onStates={reportLocalStates}');
  expect(portal).toContain('states={fleetStates}');
});

// Review 2026-12-08: a Screen-registered Mac waiting for this person's Face ID tap has a frozen last-seen stamp (its bridge refuses
// every read before it leaves the phone), so its row said 「5분 넘게 조용합니다 · 절전·종료 상태이거나…」 beside 「다시 확인 필요」 and
// sent the person to the Mac instead of to the tap.
test('a Mac waiting for Face ID is its own reach: never 「5분 넘게 조용합니다」, and this phone\'s own network still comes first', async () => {
  const {fleetMacReach} = await import('../src/RemoteFleetCard');
  const base = {phoneOnline: true, relayUnreachable: false, state: 'online' as const, reauth: true, silent: true, silentLong: true};
  expect(fleetMacReach(base)).toBe('reauth');
  expect(fleetMacReach({...base, reauth: false})).toBe('long-quiet');
  expect(fleetMacReach({...base, reauth: false, silentLong: false})).toBe('quiet');
  expect(fleetMacReach({...base, reauth: false, silent: false, silentLong: false})).toBe('ready');
  expect(fleetMacReach({...base, phoneOnline: false})).toBe('phone-offline');
  expect(fleetMacReach({...base, relayUnreachable: true})).toBe('relay-unreachable');
  expect(fleetMacReach({...base, state: 'closed'})).toBe('not-online');
  expect(fleetMacReach({...base, state: 'connecting'})).toBe('reauth');
  const {SCREEN_REAUTH_HOST_LINE} = await import('../src/remoteConnectionState');
  const {FLEET_LONG_QUIET} = await import('../src/remoteControlScreenText');
  const html = renderToStaticMarkup(<RemoteFleetCard macs={[mac({reach: 'reauth', tone: 'reauth', stateLabel: '잠겨 있음 · 이어 열기', heard: SCREEN_REAUTH_HOST_LINE})]} phoneOnline
    community={null} knownCommunity={[]} send={async () => { throw new Error('no read'); }} workspace={async () => { throw new Error('no read'); }} onOpenWorkroom={() => undefined}/>);
  expect(html).toContain('data-reach="reauth"');
  expect(html).toContain('잠겨 있음 · 이어 열기');
  expect(html).not.toContain('remote-fleet-long-quiet');
  expect(html).not.toContain(FLEET_LONG_QUIET);
  expect(fleetSessionsText(mac({reach: 'reauth'}), undefined)).not.toBe(FLEET_QUIET_NOT_READ);
  // The portal computes every row's reach with it, from the attention it already keeps (no DTO key).
  const portal = readFileSync(repo('src/remote-control-portal-main.tsx'), 'utf8');
  expect(portal).toContain("const reach:FleetMac['reach']=fleetMacReach({phoneOnline,relayUnreachable:s.relayUnreachable,state:s.state,reauth:screenAttention[host.hostId]==='reauth',silent,silentLong:hostSilentLong(s.hostLastSeenAt)});");
  expect(portal).toContain("reach==='reauth'?SCREEN_REAUTH_HOST_LINE:hostLiveness(s.hostLastSeenAt)");
});

// Audit 2026-12-12 (A-3, A-4): the owner's phone showed 「아젠투지2호」 and 「아젠투지 2호」 as two devices, and a 「12:26 확인」
// that stayed for hours. One device is one row; two devices are never one row; an old reading says its age.
const community = (ref: string, name: string, over: {kind?: 'ops' | 'project'; platform?: 'darwin' | 'win32' | 'linux'} = {}) =>
  ({ref: ref.repeat(16).slice(0, 16), name, kind: over.kind ?? 'ops', ...(over.platform ? {platform: over.platform} : {})} as const);

test('the same device through two registries is one row: a connected Mac and the community row of the same name key', () => {
  const paired = [mac({hostId: 'host-1', name: '아젠투지 1호', selected: true}), mac({hostId: 'host-2', name: '아젠투지 2호'})];
  const listed = [community('a', '아젠투지2호 / 아젠투지(OPS)', {platform: 'win32'}), community('b', '아젠투지3호-회사 / 아젠투지(OPS)', {platform: 'darwin'})];
  const roster = fleetRoster(listed, paired);
  // 2호 is not drawn a second time; 3호 — not connected here — is the only other device.
  expect(roster.others.map(row => [row.label, row.twins, row.pairedTwin])).toEqual([['아젠투지3호-회사', 1, false]]);
  // The fold is by name, so the Mac's row says which community name it stands for when that name is written differently.
  expect(roster.folded).toEqual({'host-2': '아젠투지2호'});
  expect(fleetFoldedNote(roster.folded['host-2']!)).toBe('커뮤니티 목록의 「아젠투지2호」와 같은 이름으로 보고 한 줄로 표시합니다.');
  expect(roster.pairedTwins).toEqual({});
  expect(fleetTwinWarning(roster.others[0]!)).toBeNull();
  // Case, full-width forms and every kind of space fold the same way; the wrapper the older callers use agrees.
  for (const name of ['아젠투지 ２호', 'ａｇｅｎｔｓｔｏｚ 2호 / OPS', '아젠투지\u30002호 / blog'])
    expect(fleetCommunityOthers([community('c', name)], [mac({hostId: 'h', name: name.startsWith('ａ') ? 'AgentsToZ2호' : '아젠투지2호'})])).toEqual([]);
  // A different name stays: 「2호」 is not 「20호」, and punctuation is part of a name.
  expect(fleetCommunityOthers([community('d', '아젠투지20호'), community('e', '아젠투지2호-집')], paired)).toHaveLength(2);
  // A Mac whose own name holds 「 / 」 is matched by its whole name, not cut at the slash.
  expect(fleetRoster([community('f', '집 / 거실 Mac')], [mac({hostId: 'host-s', name: '집 / 거실 mac'})]).folded).toEqual({'host-s': '집 / 거실 Mac'});
});

test('two community devices with the same name key stay two rows, each warned and told apart', () => {
  const paired = [mac({hostId: 'host-1', name: '아젠투지 1호', selected: true})];
  const listed = [community('1', '아젠투지4호 / 아젠투지(OPS)', {platform: 'darwin'}), community('f', '아젠투지 4호 / 아젠투지(OPS)', {platform: 'win32'}), community('9', '아젠투지5호')];
  const roster = fleetRoster(listed, paired);
  expect(roster.others.map(row => [row.label, row.twins])).toEqual([['아젠투지4호', 2], ['아젠투지 4호', 2], ['아젠투지5호', 1]]);
  const warnings = roster.others.map(fleetTwinWarning);
  expect(warnings[0]).toBe('이름이 같은 기기가 2대 있습니다. 서로 다른 기기입니다 — macOS · 구분 1111');
  expect(warnings[1]).toBe('이름이 같은 기기가 2대 있습니다. 서로 다른 기기입니다 — Windows · 구분 ffff');
  expect(warnings[2]).toBeNull();
  // What tells them apart differs between the two, so a person cannot take one for the other without seeing it.
  expect(warnings[0]).not.toBe(warnings[1]);
  // Exactly the same written name twice: still two rows (the Mac lists one row per device), each with its own mark.
  const same = fleetRoster([community('2', '회사 Mac'), community('3', '회사 Mac')], paired).others;
  expect(same.map(row => fleetTwinWarning(row))).toEqual(['이름이 같은 기기가 2대 있습니다. 서로 다른 기기입니다 — OS 확인 전 · 구분 2222', '이름이 같은 기기가 2대 있습니다. 서로 다른 기기입니다 — OS 확인 전 · 구분 3333']);
});

test('a name is not an identity: nothing is hidden when the name alone cannot say which device a row is', () => {
  // Two community devices and a connected Mac under one key: neither community row is folded behind the Mac.
  const paired = [mac({hostId: 'host-2', name: '아젠투지 2호'})];
  const both = fleetRoster([community('a', '아젠투지2호', {platform: 'win32'}), community('b', '아젠투지 2호', {platform: 'win32'})], paired);
  expect(both.others).toHaveLength(2);
  expect(both.folded).toEqual({});
  expect(both.others.every(row => row.pairedTwin && row.twins === 2)).toBe(true);
  expect(fleetTwinWarning(both.others[0]!)).toBe('이름이 같은 기기가 2대 있습니다. 서로 다른 기기입니다(위에 연결한 Mac과도 이름이 같습니다) — Windows · 구분 aaaa');
  // Two Macs connected here under one key and one community row: the row is not assigned to either Mac.
  const twoMacs = [mac({hostId: 'host-x', name: '회사 Mac'}), mac({hostId: 'host-y', name: '회사 mac'})];
  const one = fleetRoster([community('c', '회사  MAC / 아젠투지(OPS)')], twoMacs);
  expect(one.others).toHaveLength(1);
  expect(one.folded).toEqual({});
  expect(one.pairedTwins).toEqual({'host-x': 2, 'host-y': 2});
  expect(fleetTwinWarning(one.others[0]!)).toBe('위에 연결한 Mac과 이름이 같습니다. 같은 기기인지 이 목록으로는 알 수 없습니다 — OS 확인 전 · 구분 cccc');
  expect(fleetPairedTwinWarning(2)).toBe('이름이 같은 Mac이 2대 연결돼 있습니다. 연결 상태를 보고 「열기」로 확인하세요.');
  // Names nobody wrote never match each other.
  expect(fleetRoster([community('d', ' ')], [mac({hostId: 'host-e', name: ''})]).others).toHaveLength(1);
});

test('two connected Macs with one name key each carry the warning, also while the card is folded', () => {
  const html = renderToStaticMarkup(<RemoteFleetCard macs={[mac({hostId: 'host-x', name: '회사 Mac'}), mac({hostId: 'host-y', name: '회사 mac'}), mac({hostId: 'host-z', name: '집 Mac'})]} phoneOnline
    community={null} knownCommunity={[]} send={async () => { throw new Error('no read'); }} workspace={async () => { throw new Error('no read'); }} onOpenWorkroom={() => {}}/>);
  expect(html.match(/data-testid="remote-fleet-paired-twin"/g)).toHaveLength(2);
  expect(html).toContain(fleetPairedTwinWarning(2));
  expect(html.match(/data-testid="remote-fleet-row"/g)).toHaveLength(3);
});

test('a stale reading shows its age: 「12:26 확인」 hours later is 「N시간 전 확인」 in the warning tone', () => {
  const read = Date.parse('2026-12-12T03:26:00.000Z'); // 12:26 in Seoul
  const at = (minutes: number) => read + minutes * 60_000;
  const clock = (value: number) => { const d = new Date(value); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  // Fresh: the clock time, as before.
  expect(fleetReadAtLine(mac(), read, at(1))).toEqual({text: `${clock(read)} 확인`, stale: false});
  expect(fleetReadAtLine(mac(), read, at(5))).toEqual({text: `${clock(read)} 확인`, stale: false});
  // Past five minutes the age leads and the line is marked stale; the clock time stays beside it.
  expect(fleetReadAtLine(mac(), read, at(6))).toEqual({text: `6분 전 확인 · ${clock(read)} · 새로 고침하면 다시 읽습니다`, stale: true});
  expect(fleetReadAtLine(mac(), read, at(3 * 60 + 10))).toEqual({text: `3시간 전 확인 · ${clock(read)} · 새로 고침하면 다시 읽습니다`, stale: true});
  // A Mac that is not reachable now: 「마지막 확인」, with the age once it is old.
  expect(fleetReadAtLine(mac({reach: 'quiet'}), read, at(2))).toEqual({text: `마지막 확인 ${clock(read)}`, stale: false});
  expect(fleetReadAtLine(mac({reach: 'long-quiet'}), read, at(42))).toEqual({text: `마지막 42분 전 확인 · ${clock(read)}`, stale: true});
  // The count read then is not the count now.
  const counted: FleetMacRead = {sessions: 2, sessionsError: '', weekly: null, weeklyState: 'unread', weeklyError: '', readAt: read, busy: false};
  expect(fleetSessionsText(mac(), counted, at(1))).toBe('2개 실행 중');
  expect(fleetSessionsText(mac(), counted, at(42))).toBe('2개 실행 중 (42분 전)');
  expect(fleetSessionsText(mac(), {...counted, sessions: 0}, at(180))).toBe('실행 중인 세션 없음 (3시간 전)');
  // The community list: silent while fresh, its age once old, and said plainly when this card never read it itself.
  expect(fleetCommunityListLine(read, at(2))).toBeNull();
  expect(fleetCommunityListLine(read, at(30))).toEqual({text: `목록 30분 전 확인 · ${clock(read)}`, stale: true});
  expect(fleetCommunityListLine(null, at(0))).toEqual({text: '앞서 이 화면에서 받은 목록입니다. 새로 고침하면 다시 읽습니다.', stale: false});
});

test('the roster and its ages cost no read: the card stamps its own community read and redraws on the page clock', async () => {
  const {reader, sent, state} = harness();
  expect(state().communityReadAt).toBeNull();
  reader.knownCommunity('host-a', [{ref: 'c'.repeat(16), name: '다른 기기', kind: 'ops'}]);
  // A list handed over by the Workroom tab has no read time of its own here.
  expect(state().communityReadAt).toBeNull();
  expect(sent).toEqual([]);
  await reader.readCommunity({hostId: 'host-a', opsControlId: 'control_ops'});
  expect(state().communityReadAt).toBe(NOW);
  expect(sent).toEqual([{host: 'host-a', kind: 'community.status'}]);
  const code = readFileSync(repo('src/RemoteFleetCard.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  // No timer of its own: the age moves with the `now` the page already ticks (useLinkClock), passed in as a prop.
  expect(code).not.toMatch(/setInterval|setTimeout/);
  expect(readFileSync(repo('src/remote-control-portal-main.tsx'), 'utf8')).toMatch(/<RemoteFleetCard[\s\S]{0,900}now=\{linkNow\}/);
  // The stale style is the warning token, not a colour literal.
  expect(code).toContain("readAt.stale ? ' workspace-fleet-warn' : ''");
  expect(readFileSync(repo('src/remote-control-portal.css'), 'utf8')).toMatch(/\.remote-checked-stale \{ color:var\(--warn\)/);
});
