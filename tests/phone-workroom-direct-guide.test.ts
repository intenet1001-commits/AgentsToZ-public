/**
 * 원격 작업 with no direct Mac connection (2026-12-06, package E). The owner's iPhones were paired to a Mac through the
 * community QR only; their 원격 작업 read as "unregistered" because the Workroom needs its own direct connection (외부 인터넷
 * QR + 6자리 승인). These checks keep the phone's guide honest:
 *   - the decision: sign-in first, then the community-only explanation, else the existing guide;
 *   - every Mac label the steps name exists on the Mac, spelled the same (rename one there, rename it here);
 *   - the guide only changes words: the community presence never feeds the direct-connection state, and the button is the
 *     existing in-page scanner (no new pairing path);
 *   - with no direct Mac, the sign-in screen is drawn before the guide on 원격 작업.
 * The browser journey is tests/remote-copy-states.e2e.mjs (workroom-community-only).
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  phoneWorkroomGuide, WORKROOM_COMMUNITY_STILL_WORKS, WORKROOM_RUNTIME_COMMUNITY_GUIDE, WORKROOM_RUNTIME_COMMUNITY_LABEL, WORKROOM_DIRECT_NEEDED_TITLE, WORKROOM_DIRECT_NEEDED_WHY,
  WORKROOM_DIRECT_PAIRING_STEPS, workroomViewOnlyNote, STORED_CONNECTIONS_RECHECKING, STORED_CONNECTIONS_RECHECKED_NONE,
} from '../src/remoteControlScreenText';

const src = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const PORTAL = src('src/remote-control-portal-main.tsx');

test('sign-in trouble comes first, then the community-only guide, else the existing guide', () => {
  for (const auth of ['signed-out', 'denied', 'verification-error'] as const) {
    expect(phoneWorkroomGuide({auth, savedWorkspace: 'empty', communityMacPaired: true})).toBe('login');
  }
  expect(phoneWorkroomGuide({auth: 'signed-in', savedWorkspace: 'empty', communityMacPaired: true})).toBe('community-only');
  // Another saved workspace may hold the direct connection, and a lookup still running or failed proves nothing.
  for (const savedWorkspace of ['available', 'checking', 'unconfirmed'] as const) {
    expect(phoneWorkroomGuide({auth: 'signed-in', savedWorkspace, communityMacPaired: true})).toBe('pair');
  }
  // An older app does not say (undefined); a phone without a community enrollment keeps the existing guide.
  expect(phoneWorkroomGuide({auth: 'signed-in', savedWorkspace: 'empty'})).toBe('pair');
  expect(phoneWorkroomGuide({auth: 'signed-in', savedWorkspace: 'empty', communityMacPaired: false})).toBe('pair');
});

test('the explanation says what the community covers and what the Workroom needs', () => {
  expect(WORKROOM_DIRECT_NEEDED_TITLE).toContain('직접 연결');
  // Review E2 (2026-12-06): the community sheet offers more than 대화·팀, and bare 「대화」 collides with 「대화 세션」 (the Workroom
  // list). Name the sheet's own buttons, without 「만」, and say that its 「대화 세션」 opens only after the direct connection.
  const sheet = src('mobile/ios/App/CommunityActionsView.swift');
  for (const label of ['AI에 맡기기', 'Mac 브라우저', '화면 보기', '팀 프로젝트']) {
    expect(WORKROOM_DIRECT_NEEDED_WHY).toContain(label);
    expect(sheet).toContain(label);
  }
  expect(sheet).toContain('Button("대화 세션"');
  for (const copy of [WORKROOM_DIRECT_NEEDED_WHY, WORKROOM_COMMUNITY_STILL_WORKS]) {
    expect(copy).not.toMatch(/기능만|대화·팀|대화\(OPS/);
    expect(copy.replaceAll('대화 세션', '')).not.toContain('대화');
  }
  expect(WORKROOM_DIRECT_NEEDED_WHY).toContain('워크룸(대화 세션)');
  expect(WORKROOM_COMMUNITY_STILL_WORKS).toContain('「대화 세션」은 직접 연결 뒤에 열립니다');
  expect(WORKROOM_DIRECT_NEEDED_WHY).toContain('Mac에서 한 번 승인한 직접 연결');
  expect(WORKROOM_COMMUNITY_STILL_WORKS).toContain('「＋ 커뮤니티 Mac · Face ID」');
  expect(PORTAL).toContain("runtimeCommunity ? WORKROOM_RUNTIME_COMMUNITY_LABEL : '＋ 커뮤니티 Mac · Face ID'");
  expect(PORTAL).toContain('runtimeCommunity ? WORKROOM_RUNTIME_COMMUNITY_GUIDE : WORKROOM_COMMUNITY_STILL_WORKS');
  expect(WORKROOM_RUNTIME_COMMUNITY_GUIDE).toContain(`「${WORKROOM_RUNTIME_COMMUNITY_LABEL}」`);
  expect(WORKROOM_RUNTIME_COMMUNITY_GUIDE).toContain('승인한 인터넷 워크룸');
  expect(WORKROOM_RUNTIME_COMMUNITY_GUIDE).not.toContain('커뮤니티 Mac · Face ID');
  expect(WORKROOM_DIRECT_PAIRING_STEPS).toHaveLength(3);
  expect(WORKROOM_DIRECT_PAIRING_STEPS[0]).toMatch(/^Mac: /);
  expect(WORKROOM_DIRECT_PAIRING_STEPS[1]).toMatch(/^휴대폰: /);
  expect(WORKROOM_DIRECT_PAIRING_STEPS[2]).toMatch(/^Mac: /);
});

test('every Mac label the steps name exists on the Mac, spelled the same', () => {
  const i18n = src('src/i18n.ts'), app = src('src/App.tsx'), dialog = src('src/InternetQrRemoteControlDialog.tsx');
  const [mac, , approve] = WORKROOM_DIRECT_PAIRING_STEPS;
  // 도구 및 설정 → 화면 공유·원격 접속 (the menu and its group, Korean copy).
  expect(mac.startsWith('Mac: 도구 및 설정 → 화면 공유·원격 접속 → ')).toBe(true);
  expect(i18n).toContain('"tools": "도구 및 설정"');
  expect(i18n).toContain("devices:'화면 공유·원격 접속'");
  expect(app).toContain("t(lang,'tools')");
  expect(app).toContain('title={workspaceToolsCopy(lang).devices}');
  const quoted = (text: string) => [...text.matchAll(/「([^」]+)」/g)].map(match => match[1]!);
  expect(quoted(mac)).toEqual(['이전 방식 QR 연결 · 기능 이전 중', '외부 인터넷 QR 원격제어 · 베타', '다른 기기 추가 (새 QR)', '외부 인터넷 원격제어 켜고 QR 발급']);
  expect(app).toContain("'이전 방식 QR 연결 · 기능 이전 중'");
  expect(i18n).toContain('"internetRemoteBeta": "외부 인터넷 QR 원격제어 · 베타"');
  expect(app).toContain("{t(lang,'internetRemoteBeta')}");
  for (const label of ['다른 기기 추가 (새 QR)', '외부 인터넷 원격제어 켜고 QR 발급']) expect(dialog).toContain(label);
  expect(quoted(approve)).toEqual(['승인 대기', '정확히 일치 — 승인']);
  expect(dialog).toContain('>승인 대기</h3>');
  expect(dialog).toMatch(/\n\s*정확히 일치 — 승인\n/);
  // The phone's own step names the guide's button.
  expect(quoted(WORKROOM_DIRECT_PAIRING_STEPS[1])).toEqual(['작업 기기 연결 · QR 스캔']);
  expect(PORTAL).toContain('data-testid="remote-view-only-scan" onClick={() => setShowScanner(true)}><ScanLine aria-hidden="true" />작업 기기 연결 · QR 스캔</button>');
});

test('the community presence only changes words: it never feeds the direct connection, and the button is the existing scan', () => {
  // Where the flag goes: its state, the native summary read, Home's line and the guide decision — nothing else.
  const uses = [...PORTAL.matchAll(/communityMacPaired/g)].length;
  expect(uses).toBe(5);
  expect([...PORTAL.matchAll(/setCommunityMacPaired\(/g)]).toHaveLength(2);
  expect(PORTAL).toContain("typeof summary?.communityMacPaired === 'boolean'");
  expect(PORTAL).toContain('phoneWorkroomGuide({auth: authState, savedWorkspace: savedAlternativeStatus, communityMacPaired})');
  // Home's line: the flag is one input of phoneHomeStatus beside the Screen-registered Mac (ef7533abe put the Screen
  // Workroom Mac names between them, so the call is read as a whole rather than as one adjacent run of arguments).
  const homeStart = PORTAL.indexOf('phoneHomeStatus({auth: authState');
  expect(homeStart).toBeGreaterThan(-1);
  const homeCall = PORTAL.slice(homeStart, PORTAL.indexOf('});', homeStart));
  expect(homeCall).toContain('screenMacRegistered,');
  expect(homeCall).toContain('communityMacPaired, phoneOnline,');
  for (const line of PORTAL.split('\n').filter(text => /const (hasDirectConnection|missingPairing|waiting) =/.test(text))) {
    expect(line).not.toContain('community');
  }
  // The steps are drawn from the shared list, followed by the one existing scan button.
  expect(PORTAL).toContain('{WORKROOM_DIRECT_PAIRING_STEPS.map(step => <li key={step}>{step}</li>)}');
  expect(PORTAL).toContain("empty: communityOnly ? WORKROOM_DIRECT_NEEDED_TITLE");
  expect(PORTAL).toContain('{communityOnly ? <p data-testid="remote-workroom-direct-needed">{WORKROOM_DIRECT_NEEDED_WHY}</p>');
});

test('with no direct Mac, 원격 작업 draws the sign-in before the guide', () => {
  expect(PORTAL).toContain('const noPairingScreen=screenWorkroomGuide?<>{screenWorkroomGuide}{signInGate}</>:<>{signInGate}{viewOnlyGuide}</>;');
  expect(PORTAL).toContain('{guideFirst&&noPairingScreen}');
  // The sign-in screens are one value used in both places (no copy that could drift).
  expect([...PORTAL.matchAll(/'내 개인 배포본으로 로그인'/g)]).toHaveLength(1);
  expect(PORTAL).toMatch(/\) : signInGate \? \(\n\s*signInGate\n/);
  const gate = PORTAL.slice(PORTAL.indexOf('const signInGate = '), PORTAL.indexOf('const guideFirst='));
  expect(gate).toContain("authState === 'verification-error' ? (");
  expect(gate).toContain(") : authState === 'denied' ? (");
  expect(gate).toContain(") : authState === 'signed-out' ? (");
  expect(gate.trimEnd().endsWith(') : null;')).toBe(true);
});

test('a Screen-registered Mac on this iPhone: its card first, the sign-in after it, and no gate in front of its Workroom', () => {
  // The card opens with Face ID alone (owner decision 2026-12-07), so it does not wait behind the member sign-in.
  expect(PORTAL).toContain('screenWorkroomGuide?<>{screenWorkroomGuide}{signInGate}</>');
  // It replaces the no-direct-Mac guide (「직접 연결된 Mac이 없습니다」, 「…각각 관리됩니다」) where it exists, and only there.
  expect(PORTAL).toContain('const viewOnlyGuide=screenWorkroomGuide||(');
  // A selected Screen-registered Mac is never put behind the sign-in screens.
  expect(PORTAL).toContain('const signInGate = selectedScreenDirect ? null : authState === ');
});

// Phone wave 2 (HT-02, 2026-12-07): a signed-in person with 143 projects and 77 bookmarks on screen read 「프로젝트·북마크·기록은
// 로그인하면 볼 수 있습니다」 on 워크룸, as if signed out. Signed in, the line says those tabs work now and only 워크룸 needs the Mac.
test('the no-direct-Mac guide tells a signed-in person their tabs already work', () => {
  expect(workroomViewOnlyNote('signed-in')).toBe('프로젝트·북마크·기록은 지금 볼 수 있습니다. 워크룸만 이 작업 공간에서 승인한 Mac 연결이 필요합니다.');
  for (const auth of ['checking', 'signed-out', 'denied', 'verification-error', 'unavailable'] as const)
    expect(workroomViewOnlyNote(auth)).toBe('프로젝트·북마크·기록은 로그인하면 볼 수 있습니다. 워크룸은 이 작업 공간에서 승인한 Mac 연결을 사용합니다.');
  expect(PORTAL).toContain(': <p data-testid="remote-view-only-note">{workroomViewOnlyNote(authState)}</p>}');
  expect(PORTAL).not.toContain('<p>프로젝트·북마크·기록은 로그인하면 볼 수 있습니다.');
});

// Phone wave 2 (HT-01, 2026-12-07): 「저장된 워크룸 연결 다시 확인」 swapped the whole tab for the 「보안 연결을 확인하고 있습니다」
// spinner, the guide came back from scratch with its disclosure shut, and nothing said the check ran or what it found.
test('rechecking from the guide keeps it on screen, open, and says what the check found', () => {
  expect(STORED_CONNECTIONS_RECHECKING).toBe('저장된 워크룸 연결을 다시 확인하고 있습니다…');
  expect(STORED_CONNECTIONS_RECHECKED_NONE).toBe('다시 확인했습니다 · 이 작업 공간에 직접 연결된 Mac이 없습니다');
  // A recheck while the guide is up leaves vaultRead settled, so `waiting` (the full-screen spinner) stays off.
  const recheck = PORTAL.slice(PORTAL.indexOf("const recheckStoredConnections = (origin: 'details' | 'guide' = 'guide') => {"), PORTAL.indexOf('const [authState, setAuthState]'));
  expect(recheck).toContain("setGuideRecheckOrigin(origin); setGuideRecheck('checking'); setVaultReadAttempt(previous => previous + 1); return;");
  expect(recheck.indexOf('guideRecheckRef.current')).toBeLessThan(recheck.indexOf("setVaultRead('reading')"));
  expect(PORTAL).toContain("setGuideRecheck(current => current === 'checking' ? 'done' : current);");
  expect(PORTAL).toContain('guideRecheckRef.current = missingPairing;');
  // The disclosure is controlled, so a re-render cannot shut it, and the result is said inside it.
  expect(PORTAL).toContain('<details className="remote-guide-fold" open={alreadyRegisteredOpen} onToggle={event => setAlreadyRegisteredOpen(event.currentTarget.open)}>');
  expect(PORTAL).toContain('data-testid="remote-recheck-status"');
  // Review 2026-12-07: the result is drawn once, beside the button that asked; it goes with the guide (no stale line on a later
  // guide); and a recheck keeps what the app's saved-workspace bridge said while it asks again (tests/remote-copy-states.e2e.mjs
  // workroom-recheck drives both bridged guides in both engines).
  expect(PORTAL).toContain("const recheckStatusAt = (origin: 'details' | 'guide') => guideRecheck !== 'idle' && guideRecheckOrigin === origin");
  expect(PORTAL).toContain("{recheckStatusAt('details')}");
  expect(PORTAL.split("{recheckStatusAt('guide')}").length - 1).toBe(2);
  expect(PORTAL).not.toContain('{recheckStatus}');
  expect(PORTAL).toContain("useEffect(() => { if (!missingPairing) setGuideRecheck('idle'); }, [missingPairing]);");
  expect(PORTAL).toContain("if (guideRecheck !== 'checking') setSavedAlternative('checking');");
});
