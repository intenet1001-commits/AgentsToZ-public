/**
 * The phone portal's Home (phone audit 2026-11-08, finding 2): one status line with one next step, the Macs listed with one
 * 「열기」 each, no buttons that only repeat the bottom tab bar, the weekly allowance once, and one VOC entry.
 * The browser journey is tests/remote-copy-states.e2e.mjs (home-status) and tests/remote-fleet-card.e2e.mjs.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';
import {phoneHomeStatus, type PhoneHomeStatusInput} from '../src/remoteControlScreenText';

const base: PhoneHomeStatusInput = {auth: 'signed-in', waiting: false, macs: 1, phoneOnline: true, relayUnreachable: false, state: 'online', macSilent: false, hostName: '아젠투지 1호'};
const line = (over: Partial<PhoneHomeStatusInput>) => phoneHomeStatus({...base, ...over});

test('a connected Mac is one short line with no button', () => {
  expect(line({})).toEqual({text: '아젠투지 1호 연결됨', tone: 'ok', action: null});
});

test('this phone first: offline or a relay it cannot reach is said before anything about the Mac', () => {
  expect(line({phoneOnline: false, state: 'error', auth: 'signed-out'}).text).toContain('휴대폰이 오프라인');
  expect(line({phoneOnline: false}).action).toBeNull();
  expect(line({relayUnreachable: true}).text).toContain('휴대폰 네트워크');
  expect(line({relayUnreachable: true}).text).not.toContain('연결됨');
});

test('sign-in trouble points to 원격 작업, where the sign-in screens are', () => {
  for (const auth of ['signed-out', 'denied', 'verification-error', 'unavailable'] as const) {
    const status = line({auth});
    expect(status.action?.kind).toBe('workroom');
    expect(status.text).not.toContain('연결됨');
  }
  expect(line({auth: 'signed-out'}).text).toBe('로그인이 필요합니다');
  expect(line({waiting: true, auth: 'checking'}).tone).toBe('busy');
});

test('no Mac yet, or a closed connection, offers the QR scan as the one button', () => {
  expect(line({macs: 0})).toMatchObject({tone: 'off', action: {kind: 'scan'}});
  expect(line({state: 'closed'})).toMatchObject({action: {kind: 'scan', label: 'QR 다시 스캔'}});
});

test('an existing native workspace has a recovery action before any QR prompt', () => {
  expect(line({macs: 0, savedWorkspace: 'checking'})).toMatchObject({tone: 'busy', action: null});
  expect(line({macs: 0, savedWorkspace: 'available'}).action).toEqual({kind: 'saved-workspaces', label: '다른 작업 공간으로 전환'});
  expect(line({macs: 0, savedWorkspace: 'unconfirmed'}).action?.kind).toBe('workroom');
  expect(line({macs: 0, savedWorkspace: 'empty'}).action?.kind).toBe('scan');
  expect(line({macs: 0, savedWorkspace: 'empty', screenMacRegistered: true})).toEqual({
    text:'화면용 Mac 등록됨 · 워크룸 연결은 확인되지 않았습니다', tone:'warn',
    action:{kind:'workroom', label:'워크룸 연결 확인'},
  });
  expect(line({macs: 0, savedWorkspace: 'available', screenMacRegistered: true}).action?.kind).toBe('saved-workspaces');
  expect(line({screenMacRegistered: true}).text).toBe('아젠투지 1호 연결됨');
  expect(line({macs: 0, savedWorkspace: 'available', auth: 'signed-out'}).action?.label).toBe('로그인');
  expect(line({savedWorkspace: 'available'}).action).toBeNull();
});

test('a Screen-registered Mac that opens with Face ID is Home\'s way in, not a warning about another workspace (iPhone 13, 2026-12-19)', () => {
  // The phone held another saved workspace and one Screen-registered Mac: Home said 「다른 작업 공간으로 전환」 in warning yellow.
  expect(line({macs: 0, savedWorkspace: 'available', screenWorkroomMacs: ['아젠투지 1호']})).toEqual({
    text: '아젠투지 1호 · 워크룸을 열면 생체 인증으로 연결합니다', tone: 'paused', action: {kind: 'screen-workroom', label: '워크룸 열기'},
  });
  for (const savedWorkspace of ['checking', 'empty', 'unconfirmed'] as const)
    expect(line({macs: 0, savedWorkspace, screenMacRegistered: true, screenWorkroomMacs: ['아젠투지 1호']}).action?.kind).toBe('screen-workroom');
  expect(line({macs: 0, savedWorkspace: 'empty', screenWorkroomMacs: ['아젠투지 1호', '아젠투지2호']})).toEqual({
    text: '등록한 Mac 2대 · 워크룸에서 골라 생체 인증으로 엽니다', tone: 'paused', action: {kind: 'workroom', label: '워크룸에서 고르기'},
  });
  // Blank names, an older app (none listed), a Mac already open, this phone's own trouble and the sign-in keep their lines.
  expect(line({macs: 0, savedWorkspace: 'available', screenWorkroomMacs: ['  ']}).action?.kind).toBe('saved-workspaces');
  expect(line({macs: 0, savedWorkspace: 'available', screenWorkroomMacs: []}).action?.kind).toBe('saved-workspaces');
  expect(line({screenWorkroomMacs: ['아젠투지 1호']}).text).toBe('아젠투지 1호 연결됨');
  expect(line({macs: 0, phoneOnline: false, screenWorkroomMacs: ['아젠투지 1호']}).text).toContain('휴대폰이 오프라인');
  expect(line({macs: 0, auth: 'signed-out', screenWorkroomMacs: ['아젠투지 1호']}).text).toBe('로그인이 필요합니다');
});

test('a community-only iPhone says why there is no Workroom and points to the direct-connection guide (2026-12-06)', () => {
  expect(line({macs: 0, savedWorkspace: 'empty', communityMacPaired: true})).toEqual({
    text: '이 iPhone에 커뮤니티 등록 기록이 있습니다 · 이 작업 공간의 Mac 직접 연결을 확인하세요', tone: 'warn',
    action: {kind: 'workroom', label: '직접 연결 안내'},
  });
  // It says more than a Screen registration does, so it wins over that line.
  expect(line({macs: 0, savedWorkspace: 'empty', communityMacPaired: true, screenMacRegistered: true}).action?.label).toBe('직접 연결 안내');
  // A saved workspace may hold the direct connection; the sign-in and this phone's own trouble still come first.
  expect(line({macs: 0, savedWorkspace: 'available', communityMacPaired: true}).action?.kind).toBe('saved-workspaces');
  expect(line({macs: 0, savedWorkspace: 'empty', communityMacPaired: true, auth: 'signed-out'}).text).toBe('로그인이 필요합니다');
  expect(line({macs: 0, savedWorkspace: 'empty', communityMacPaired: true, phoneOnline: false}).text).toContain('휴대폰이 오프라인');
  // A directly connected Mac is the Mac's line; an older app (undefined) or none keeps the QR scan.
  expect(line({communityMacPaired: true}).text).toBe('아젠투지 1호 연결됨');
  expect(line({macs: 0, savedWorkspace: 'empty', communityMacPaired: false}).action?.kind).toBe('scan');
  expect(line({macs: 0, savedWorkspace: 'empty'}).action?.kind).toBe('scan');
});

test('the Mac\'s own states name that Mac and never claim 「연결됨」', () => {
  expect(line({state: 'approval-required'}).text).toBe('아젠투지 1호에서 6자리 코드를 확인하세요');
  expect(line({state: 'approval-required'}).action).toEqual({kind: 'workroom', label: '코드 보기'});
  expect(line({state: 'connecting'}).text).toBe('아젠투지 1호에 연결하는 중입니다');
  expect(line({macSilent: true}).text).toBe('아젠투지 1호 응답 없음 · Mac을 깨우면 이어집니다');
  expect(line({state: 'error'}).action?.kind).toBe('workroom');
  expect(line({hostName: null, state: 'connecting'}).text).toBe('선택한 Mac에 연결하는 중입니다');
});

// ---- The Home section in the portal, read with the TypeScript parser. ----
const PORTAL = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
const file = ts.createSourceFile('remote-control-portal-main.tsx', PORTAL, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;
const opening = (node: Jsx) => ts.isJsxElement(node) ? node.openingElement : node;
const attr = (node: Jsx, name: string) => {
  for (const property of opening(node).attributes.properties) {
    if (!ts.isJsxAttribute(property) || property.name.getText(file) !== name || !property.initializer) continue;
    return ts.isStringLiteral(property.initializer) ? property.initializer.text : property.initializer.getText(file);
  }
  return null;
};
const elements = (root: ts.Node) => { const found: Jsx[] = []; const visit = (node: ts.Node) => { if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) found.push(node); ts.forEachChild(node, visit); }; visit(root); return found; };
const all = elements(file);
const homes = all.filter(node => (attr(node, 'className') ?? '').split(/\s+/).includes('workspace-home'));
const homeConnections = all.filter(node => attr(node, 'className') === 'workspace-home-connection');
const homeTabCondition = /^workspaceTab\s*===\s*'home'\s*&&/;

test('the Home section exists once', () => {
  expect(homes).toHaveLength(1);
  expect(homeConnections).toHaveLength(1);
  expect(homeConnections[0]!.parent.getText(file)).toMatch(homeTabCondition);
});

test('the weekly card is on Home and nowhere else', () => {
  const home = homes[0]!;
  const inside = elements(home);
  const status = all.filter(node => attr(node, 'data-testid') === 'remote-home-status');
  expect(status).toHaveLength(1);
  expect(elements(homeConnections[0]!)).toContain(status[0]!);
  expect(PORTAL).toContain('phoneHomeStatus({');
  const tags = inside.map(node => opening(node).tagName.getText(file));
  expect(tags.filter(tag => tag === 'RemoteFleetCard')).toHaveLength(1);
  // One card for one Mac. A second, folded copy on the Workroom tab showed the same figures one tab away; the person
  // asked for it to go (2026-11-24).
  const weeklyCards = all.filter(node => opening(node).tagName.getText(file) === 'RemoteWeeklyUsageCard');
  expect(weeklyCards).toHaveLength(1);
  expect(inside.filter(node => opening(node).tagName.getText(file) === 'RemoteWeeklyUsageCard')).toHaveLength(1);
  expect(all.filter(node => attr(node, 'aria-label') === '워크룸 주간 잔여')).toHaveLength(0);
  expect(PORTAL).not.toContain('workroom-usage-toggle');
  expect(PORTAL).not.toContain('workroomUsageOpen');
  expect(home.parent.getText(file)).toMatch(homeTabCondition);
});

test('no Home button only repeats a bottom tab (one way to each place)', () => {
  const home = homes[0]!;
  const text = home.getText(file);
  // A button that only switches tab: its whole onClick is `() => navigateWorkspace('<tab>')`. The status line's next step
  // goes to 원격 작업 too, but for a reason it names (로그인, 코드 보기 …) — that one is allowed, by its test id.
  const tabOnly = [...elements(homeConnections[0]!), ...elements(home)].filter(node => /^\(\)\s*=>\s*navigateWorkspace\('[a-z]+'\)$/.test((attr(node, 'onClick') ?? '').replace(/^\{|\}$/g, '').trim()));
  expect(tabOnly.map(node => attr(node, 'data-testid'))).toEqual(['remote-home-status-action']);
  expect(text).not.toContain('프로젝트 현황</button>');
  expect(text).not.toContain('기록 찾기</button>');
  expect(text).not.toContain('원격 작업 이어가기</button>');
});

test('one VOC entry: the header button (its sheet holds the Mac\'s inbox too)', () => {
  const voc = all.filter(node => /openVocHub\(/.test(attr(node, 'onClick') ?? ''));
  expect(voc.map(node => attr(node, 'data-testid'))).toEqual(['remote-voc-open']);
  expect(PORTAL).not.toContain('remote-voc-inbox-entry');
});

test('「지난 대화」 on Home (2026-12-07): opens 대화 기록 itself — a specific panel, not only a tab — and only where the Mac has it', () => {
  const home = homes[0]!;
  const buttons = elements(home).filter(node => attr(node, 'data-testid') === 'remote-home-past-conversations');
  expect(buttons).toHaveLength(1);
  const button = buttons[0]!;
  // In the quick actions, drawn only when the Mac advertises workroom-history-v1.
  let holder: ts.Node = button.parent;
  while (!ts.isJsxElement(holder)) holder = holder.parent;
  expect(attr(holder as Jsx, 'className')).toBe('workspace-quick-actions');
  expect(button.parent.getText(file)).toMatch(/^historyAvailable&&<button/);
  expect(attr(button, 'onClick')).toBe('{openPastConversationsFromHome}');
  // The same words as the Workroom chip, with the pending count when there is one.
  expect(button.getText(file)).toContain('지난 대화{historyPending?<b data-testid="remote-home-past-pending"> · 확인 필요 {historyPending}</b>:null}');
  const opener = PORTAL.slice(PORTAL.indexOf('const openPastConversationsFromHome=()=>{'));
  const body = opener.slice(0, opener.indexOf('};') + 2);
  const order = ["communityDeviceRefNow.current='';setCommunityDevice(null);setCommunityProjects(null);setCommunityOpsWanted(0);",
    "setRemotePane('workroom');", "navigateWorkspace('workroom');", 'openPastConversations();'].map(part => body.indexOf(part));
  expect(order.every(index => index > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  // The tap leaves a request pending for this Mac; it is asked when 대화 기록 is shown, however late (review 2026-12-07: a frame
  // budget alone gave up while the module, the catalog or the Mac's state held the panel back, and it then stayed closed).
  expect(PORTAL).toContain("const openPastConversations=()=>{\n    setMoreOpen(true);setPastConversationsWanted(selectedHostId??'');");
  // Locked (2026-12-12): the same pending request, and the Workroom's own authenticate card brought into view — the tap asks
  // nothing of Face ID by itself (only the card's button does).
  const pastTap = PORTAL.slice(PORTAL.indexOf('const openPastConversations=()=>{'), PORTAL.indexOf('useEffect(()=>{', PORTAL.indexOf('const openPastConversations=()=>{')));
  expect(pastTap).toContain('if(selectedReauth)whenElementPresent(()=>document.querySelector<HTMLElement>(\'[data-testid="remote-screen-workroom-reauth"]\')');
  expect(pastTap).not.toContain('openScreenWorkroom');
  const wanted = PORTAL.slice(PORTAL.indexOf('if(pastConversationsWanted===null)return;'));
  const effect = wanted.slice(0, wanted.indexOf('},[pastConversationsWanted,pastConversationsShown,selectedHostId,workspaceTab,remotePane]);'));
  expect(effect.length).toBeGreaterThan(100);
  // Dropped (never opened later) when the person left the Workroom list or the Mac changed; waits while it is not shown.
  expect(effect).toMatch(/^if\(pastConversationsWanted===null\)return;[\s\S]*if\(pastConversationsWanted!==\(selectedHostId\?\?''\)\|\|workspaceTab!=='workroom'\|\|remotePane!=='workroom'\)\{setPastConversationsWanted\(null\);return;\}\s*if\(!pastConversationsShown\)return;/);
  expect(effect).toContain('setHistoryOpenRequest(value=>value+1);');
  expect(effect).toContain('whenElementPresent(');
  expect(effect).toContain('[data-testid="remote-workroom-history"]');
  expect(effect).toContain('setPastConversationsWanted(null);\n    });');
  expect(effect).not.toMatch(/transport|sendTerminal|history\.list/);
  // 「Shown」 is exactly when the history panel renders: its module, this Mac's pane (no community device), and its own `visible`.
  expect(PORTAL).toContain("const pastConversationsShown=!!AiTerminalPanel&&directWorkroomOpen&&workroomPaneVisible&&!communityDevice&&historyAvailable&&status.state==='online'&&!loadingAll;");
  expect(PORTAL).toContain("const visible=workspaceTab==='workroom'&&remotePane==='workroom'&&status.state==='online';");
  expect(PORTAL).toMatch(/<RemoteWorkroomHistoryPanel available=\{historyAvailable\}[^>]*visible=\{visible&&!loadingAll\}/);
  expect(PORTAL).toContain('{directWorkroomOpen && <div className={`remote-panel remote-workroom-content');
  expect(PORTAL).toContain('{AiTerminalPanel&&(workroomPaneVisible||openedWorkroomPanel.current)?(()=>{');
  expect(PORTAL).toContain('if(communityDevice)return <AiTerminalPanel');
  // Choosing 대화 기록 on Home forgets this Mac's unused open-session record, before the Workroom (and its w11 restore) shows.
  expect(body).toContain('if(selectedHostId)forgetOpenWorkroomSession(workroomOpenSessionStorage(),selectedHostId);');
  expect(body.indexOf('forgetOpenWorkroomSession(')).toBeLessThan(body.indexOf("navigateWorkspace('workroom');"));
});

// Review 2026-12-08: while Face ID is due on a Screen-registered Mac its reads are refused on this phone, so the last-seen stamp
// freezes and Home said 「<Mac> 응답 없음 · Mac을 깨우면 이어집니다」 with no action — sending the person to the Mac instead of to
// the Workroom's Face ID card.
test('Face ID due on the selected Mac is said as that, with the way to the card — before a silent Mac, after this phone', () => {
  const due = line({reauth: true, macSilent: true});
  // Paused and resumable, in a neutral tone (2026-12-12): not a warning about the connection.
  expect(due.text).toBe('아젠투지 1호 잠겨 있음 · 워크룸을 열면 생체 인증으로 이어 엽니다');
  expect(due.text).not.toContain('응답 없음');
  expect(due.text).not.toContain('깨우면');
  expect(due.tone).toBe('paused');
  expect(due.action).toEqual({kind: 'workroom', label: '이어 열기'});
  // This phone's own network still explains it first; a closed or connecting session keeps its own words.
  expect(line({reauth: true, phoneOnline: false}).text).toContain('휴대폰이 오프라인');
  expect(line({reauth: true, relayUnreachable: true}).text).toContain('휴대폰 네트워크');
  expect(line({reauth: true, state: 'connecting'}).text).toBe('아젠투지 1호에 연결하는 중입니다');
  expect(line({reauth: false, macSilent: true}).text).toBe('아젠투지 1호 응답 없음 · Mac을 깨우면 이어집니다');
  // The portal passes the selected Mac's attention, which it already keeps (no DTO key).
  expect(PORTAL).toContain("reauth: selectedReauth && status.state !== 'closed'});");
});

// The Workroom toolbar's liveness line (not hidden behind 「더보기」 while the Mac looks silent) named a silent Mac too.
test('the Workroom toolbar line says Face ID is due, not 「N분째 응답 없음」', () => {
  const toolbar = PORTAL.slice(PORTAL.indexOf('data-testid="remote-host-liveness"'), PORTAL.indexOf('data-testid="remote-refresh"'));
  expect(toolbar).toContain("data-reach={macReach ?? (selectedReauth ? 'reauth' : hostSilent(status.hostLastSeenAt) ? 'mac-silent' : 'checked')}");
  expect(toolbar).toContain('selectedReauth ? <LockKeyhole aria-hidden="true" />');
  expect(toolbar).toContain('selectedReauth ? SCREEN_REAUTH_HOST_LINE : hostLiveness(status.hostLastSeenAt)');
  // This phone's network still comes first.
  expect(toolbar.indexOf('macReach ? phoneOfflineHostLine(macReach)')).toBeGreaterThan(-1);
  expect(toolbar.indexOf('macReach ? phoneOfflineHostLine(macReach)')).toBeLessThan(toolbar.indexOf('SCREEN_REAUTH_HOST_LINE'));
  const css = readFileSync(join(import.meta.dir, '../src/remote-control-portal.css'), 'utf8');
  expect(css).toContain('.remote-toolbar div[data-reach="reauth"] { color: var(--ink-2); }');
});

// iPhone 13, build 4194: the same lock read 「아젠투지 1호에 연결하지 못했습니다」 on Home, because a request that outlived its
// envelope while the app was away had left the controller in its error state. A lock is a pause, not a failed connection.
test('a lock that left the controller in its error state is still said as the lock; a real connection error keeps its words', () => {
  const locked = line({reauth: true, state: 'error'});
  expect(locked.text).toBe('아젠투지 1호 잠겨 있음 · 워크룸을 열면 생체 인증으로 이어 엽니다');
  expect(locked.tone).toBe('paused');
  expect(locked.action).toEqual({kind: 'workroom', label: '이어 열기'});
  expect(locked.text).not.toMatch(/연결하지 못했습니다|오류|끊/);
  // Unchanged without the lock, and while this phone's network is the reason.
  expect(line({state: 'error'})).toEqual({text: '아젠투지 1호에 연결하지 못했습니다', tone: 'warn', action: {kind: 'workroom', label: '자세히'}});
  expect(line({reauth: true, state: 'error', phoneOnline: false}).text).toContain('휴대폰이 오프라인');
  expect(line({relayUnreachable: true}).text).toBe('휴대폰 네트워크를 확인하세요 · 릴레이에 닿지 않습니다');
});
