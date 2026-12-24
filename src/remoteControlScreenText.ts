/**
 * Words the two phone surfaces show for the same thing — the internet portal (React) and the
 * same-Wi-Fi QR page (`remoteControlMobilePage.ts`, plain JS). The QR page embeds these with
 * `fn.toString()`, so **each function must stand alone**: no imports, no module constants, no
 * helpers outside its own body.
 *
 * They lived twice and drifted (2026-10-07 audit): the Orca button read 「Orca 탭」 on one surface
 * and 「Orca localhost」 on the other, a
 * dirty-tree refusal told the QR page what to do but the portal nothing, the QR page's session list
 * said raw "codex · running", and an unknown OPS state printed "undefined" on the portal.
 */

/** Button label for a project action; unknown actions fall back to their id rather than a blank button. */
export function remoteControlActionLabel(action: string): string {
  const labels: Record<string, string> = {
    'ops.status': '운영기억 상태 확인', 'ops.memory.pending': '저장 후보 확인', 'ops.open': '아젠투지(OPS) 열기',
    start: '실행', stop: '중지', restart: '재실행',
    'folder.open': 'Finder',
    'localhost.open': '브라우저',
    'orca.open': 'Orca localhost',
    'agent.claude': 'Orca · Claude',
    'agent.codex': 'Orca · Codex',
    'agent.agy': 'Orca · Antigravity',
    'agent.hermes': 'Orca · Hermes',
    'app.codex': '최근 Codex 대화 다시 열기',
    'app.hermes': '최근 Hermes 대화 열기 요청',
    // Kept for old paired clients; current cards do not advertise this redundant entry point.
    // (app.claude is not offered anywhere any more — tests/remote-control-claude-cli.test.ts.)
    'claude.thread.start': 'Claude Code 원격 대화',
    'codex.thread.start': 'Mac의 Codex에서 새 대화 요청',
    'git.commit': 'Commit',
    'git.pull': 'Pull',
    'git.push': 'Push',
    'git.merge': '기본 브랜치에 Merge',
    'worktree.add': '+ 표준 Git 워크트리',
    'worktree.add.orca': '+ Orca 등록 워크트리',
  };
  return Object.prototype.hasOwnProperty.call(labels, action) ? labels[action]! : action;
}

/**
 * The confirm question for a project action — a sentence per action, not 「<button> 기능을 실행할까요?」, which read
 * 「Finder 기능을 실행할까요?」 and 「+ 표준 Git 워크트리 기능을 실행할까요?」 (2026-10-16 audit).
 */
export function remoteControlActionConfirm(action: string): string {
  const questions: Record<string, string> = {
    'ops.status': '운영기억 상태를 확인할까요?',
    'ops.memory.pending': '운영기억 저장 후보를 확인할까요?',
    'ops.open': 'Mac에서 아젠투지(OPS) 운영 프로젝트를 열까요?',
    start: 'Mac에서 이 프로젝트를 실행할까요?',
    stop: '실행 중인 서버를 중지할까요?',
    restart: '서버를 중지한 뒤 다시 실행할까요?',
    'folder.open': 'Mac의 Finder에서 이 폴더를 열까요?',
    'localhost.open': 'Mac의 브라우저에서 이 프로젝트의 localhost를 열까요?',
    'orca.open': 'Mac의 Orca에서 localhost 탭을 열까요?',
    'agent.claude': 'Mac의 Orca에서 Claude를 시작할까요?',
    'agent.codex': 'Mac의 Orca에서 Codex를 시작할까요?',
    'agent.agy': 'Mac의 Orca에서 Antigravity를 시작할까요?',
    'agent.hermes': 'Mac의 Orca에서 Hermes를 시작할까요?',
    'app.codex': 'Mac의 Codex 앱에서 이 프로젝트의 최근 대화를 다시 열까요?',
    'app.hermes': 'Mac의 Hermes Desktop에 이 프로젝트의 최근 대화를 열어 달라고 요청할까요?',
    'claude.thread.start': 'Mac에서 Claude Code 원격 대화를 시작할까요?',
    'codex.thread.start': 'Mac의 Codex 앱에서 이 프로젝트의 새 대화를 열까요?',
    'git.commit': '변경한 파일을 커밋할까요(git commit)?',
    'git.pull': '원격 저장소의 변경을 받아올까요(git pull)?',
    'git.push': '커밋을 원격 저장소에 올릴까요(git push)?',
    'git.merge': '이 브랜치를 기본 브랜치에 병합할까요(git merge)?',
    'worktree.add': '새 표준 Git 워크트리를 만들까요?',
    'worktree.add.orca': '새 Orca 등록 워크트리를 만들까요?',
  };
  return Object.prototype.hasOwnProperty.call(questions, action) ? questions[action]! : `「${action}」 동작을 실행할까요?`;
}

/**
 * What the Mac reported doing once it answered yes — not 「Pull 요청을 완료했습니다」 (a GitHub pull request?) or
 * 「Finder 요청을 완료했습니다」 (did a folder open?). An app the Mac only asks to open says so, not that it opened.
 */
export function remoteControlActionDone(action: string): string {
  const done: Record<string, string> = {
    'ops.status': '운영기억 상태를 확인했습니다.',
    'ops.memory.pending': '운영기억 저장 후보를 확인했습니다.',
    'ops.open': 'Mac에서 아젠투지(OPS) 운영 프로젝트를 열었습니다.',
    start: 'Mac에서 실행을 시작했습니다.',
    stop: '서버를 중지했습니다.',
    restart: 'Mac에서 재실행을 시작했습니다.',
    'folder.open': 'Mac의 Finder에서 폴더를 열었습니다.',
    'localhost.open': 'Mac의 브라우저에서 localhost를 열었습니다.',
    'orca.open': 'Mac의 Orca에서 localhost 탭을 열었습니다.',
    'agent.claude': 'Mac의 Orca에서 Claude를 시작했습니다.',
    'agent.codex': 'Mac의 Orca에서 Codex를 시작했습니다.',
    'agent.agy': 'Mac의 Orca에서 Antigravity를 시작했습니다.',
    'agent.hermes': 'Mac의 Orca에서 Hermes를 시작했습니다.',
    'app.codex': 'Mac의 Codex 앱에 최근 대화 열기를 요청했습니다. 실제 화면은 Mac에서 확인하세요.',
    'app.hermes': 'Mac의 Hermes Desktop에 최근 대화 열기를 요청했습니다. 실제 대화 선택은 Mac에서 확인하세요.',
    'claude.thread.start': 'Mac에서 Claude Code 원격 대화를 시작했습니다.',
    'codex.thread.start': '새 대화 요청을 처리했습니다. 이전에 결과를 확인하지 못한 요청을 복구했을 수 있으니 Mac의 Codex 프로젝트에서 확인하세요.',
    'git.commit': '커밋했습니다(git commit).',
    'git.pull': '원격 변경을 받아왔습니다(git pull).',
    'git.push': '원격 저장소에 올렸습니다(git push).',
    'git.merge': '기본 브랜치에 병합했습니다(git merge).',
    'worktree.add': '새 워크트리를 만들었습니다.',
    'worktree.add.orca': '새 Orca 워크트리를 만들었습니다.',
    // The QR page's own requests, which come back through the same result handler.
    'projects.list': '프로젝트 목록을 받았습니다.',
    'project.create': '새 프로젝트를 만들었습니다.',
  };
  return Object.prototype.hasOwnProperty.call(done, action) ? done[action]! : `「${action}」 요청을 마쳤습니다.`;
}

/** One line under a project card's title. */
export function remoteProjectStatusLabel(project: { status?: string; port?: number | null; kind?: string }): string {
  if (project.status === 'running') return project.port ? `실행 중 · 포트 ${project.port}` : '실행 중';
  if (project.status === 'stopped') return '중지됨';
  if (project.port) return `포트 ${project.port} · 상태 확인 필요`;
  return project.kind === 'worktree' ? '워크트리 · 포트 없음' : '프로젝트 폴더 · 포트 없음';
}

/** What to do about a refusal the Mac sent; null when the message already says enough. */
export function remoteActionErrorHint(code: string): string | null {
  const hints: Record<string, string> = {
    GIT_WORKTREE_DIRTY: '이 프로젝트 카드의 Commit 버튼으로 먼저 커밋한 뒤 다시 시도하세요.',
    WORKTREE_SOURCE_DIRTY: '이 프로젝트 카드의 Commit 버튼으로 먼저 커밋한 뒤 다시 시도하세요.',
    DETACHED_HEAD: 'Mac에서 브랜치를 체크아웃한 뒤 다시 시도하세요.',
    ACTION_IN_PROGRESS: '진행 중인 작업이 끝난 뒤 다시 시도하세요.',
    RATE_LIMITED: '잠시 뒤 자동으로 다시 시도합니다. 목록이 짧아 보이면 상태 새로고침을 누르세요.',
    SESSION_DISCONNECTED: '요청 도중 연결이 끊겨 실행하지 않았습니다. 상태를 새로고침한 뒤 다시 누르세요.',
    PROJECT_NOT_FOUND: 'Mac의 AgentsToZ 앱에서 이 프로젝트가 등록되어 있는지 확인하세요.',
    ORCA_WORKTREE_CREATE_NOT_VERIFIED: 'Mac에서 Orca 상태를 확인한 뒤 다시 시도하세요.',
    CODEX_PROJECT_SESSION_NOT_FOUND: '위의 새 Codex 대화 만들기를 사용하세요.',
    HERMES_PROJECT_SESSION_NOT_FOUND: '아래 Orca에서 열기의 Hermes 버튼으로 새 세션을 시작하세요.',
  };
  return Object.prototype.hasOwnProperty.call(hints, code) ? hints[code]! : null;
}

/**
 * A community refusal the Mac sent, said from the phone's side (M1, 2026-11-05). The Mac's sentences
 * (`communityControlSentences()` in communityControlFailureText.ts, passed in because this function must stand alone)
 * say 「이 기기」 for the Mac itself; on a phone that reads as the phone. Only those exact sentences are rewritten: any
 * other text, including the gateway's own 「이 기기」 that does mean the phone, comes back unchanged. The rewrite names
 * the Mac and the device, the gate, and the next step, and says that a 관리 기기 approves. Cloudflare is named only
 * when the Mac really failed to reach the relay.
 */
export function communityFailureOnPhone(message: string, names: { mac?: string | null; peer?: string | null }, macSentences: Record<string, string[]>): string {
  let code = '';
  for (const key of Object.keys(macSentences)) if (Array.isArray(macSentences[key]) && macSentences[key]!.includes(message)) { code = key; break; }
  if (!code) return message;
  const clean = (value?: string | null) => String(value ?? '').replace(/[\u0000-\u001f\u007f()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const macName = clean(names.mac), peerName = clean(names.peer);
  const mac = macName ? `연결한 Mac(${macName})` : '연결한 Mac';
  const peer = peerName ? `상대 기기(${peerName})` : '상대 기기';
  const feature = message.includes('「Teams 작업」') ? '「Teams 작업」' : '「에이전트 통신」';
  const viewer = '그 Mac의 AgentsToZ Viewer 「커뮤니티 기기 등록·승인」';
  const text: Record<string, string> = {
    COMMUNITY_COMPONENT_MAIN_UNVERIFIED: `${mac}의 AgentsToZ Control 연결이 확인되지 않았습니다. 그 Mac에서 AgentsToZ를 다시 연 뒤 다시 보내세요.`,
    COMMUNITY_COMPONENT_REFUSED: `${mac}의 AgentsToZ Control이 커뮤니티 요청을 받지 않았습니다. 그 Mac에서 Control이 켜져 있는지 확인하세요.`,
    // Control is on and answered; its key did not sign. The lock is named only when that Mac read its own screen as locked.
    COMMUNITY_COMPONENT_SCREEN_LOCKED: `${mac}의 화면이 잠겨 있어 AgentsToZ Control이 커뮤니티 요청에 서명하지 못했습니다. 그 Mac의 잠금을 푼 뒤 다시 시도하세요.`,
    COMMUNITY_COMPONENT_SIGNATURE_REFUSED: `${mac}의 AgentsToZ Control이 켜져 있지만 커뮤니티 요청에 서명하지 않았습니다. 그 Mac의 화면이 잠겨 있으면 잠금을 푼 뒤 다시 시도하고, 계속되면 ${viewer}에서 승인 상태를 확인하세요.`,
    // R2: that Mac's Control could not read its own registration record; registering again is not the fix.
    COMMUNITY_COMPONENT_STORE_UNREADABLE: `${mac}의 AgentsToZ Control이 커뮤니티 등록 기록을 읽지 못했습니다. 다시 등록할 필요는 없습니다. 잠시 뒤 다시 시도하고, 계속되면 그 Mac의 메뉴 막대에서 AgentsToZ Control을 종료했다가 다시 연 뒤 다시 시도하세요.`,
    COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED: `${mac}이 커뮤니티 간편 등록을 마치지 않았습니다. ${viewer}에서 등록을 요청하고 관리 기기에서 승인하세요.`,
    // Phase 1 C7: that Mac's build reads its community from its own connection, which it has not made yet.
    COMMUNITY_COMPONENT_NOT_CONNECTED: `${mac}은 아직 내 커뮤니티에 연결되지 않았습니다. 그 Mac의 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.`,
    COMMUNITY_COMPONENT_LOCAL_OFF: `${mac}에서 커뮤니티 연결이 꺼졌습니다. 다시 켜려면 ${viewer}에서 등록을 다시 요청하고 관리 기기에서 승인하세요.`,
    COMMUNITY_COMPONENT_CONTEXT_INVALID: `${mac}의 커뮤니티 등록 정보를 확인하지 못했습니다. ${viewer}에서 등록 상태를 다시 확인하세요.`,
    COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED: `${mac}에 ${feature} 기능이 승인되지 않았습니다. ${viewer}에서 ${feature}을 요청하고 관리 기기에서 승인하세요.`,
    COMMUNITY_COMPONENT_NOT_AUTHORIZED: `${mac}의 커뮤니티 승인이 현재 등록과 맞지 않습니다. ${viewer}에서 다시 요청하고 관리 기기에서 승인하세요.`,
    COMMUNITY_ACCESS_UNAVAILABLE: `${mac}이 커뮤니티 승인 서버에 연결하지 못했습니다. 그 Mac의 네트워크를 확인한 뒤 다시 보내세요.`,
    COMMUNITY_ACCESS_REFUSED: `커뮤니티 승인 서버가 ${mac}의 요청을 받지 않았습니다. ${viewer}에서 등록 상태를 확인하세요.`,
    COMMUNITY_PEER_OFFLINE: `${peer}의 아젠투지 대화 연결이 오프라인입니다. 요청은 보내지 않았습니다. 그 기기의 연결을 확인한 뒤 같은 요청으로 다시 보내세요.`,
    COMMUNITY_HANDSHAKE_TIMEOUT: `${peer}가 인증된 대화 연결을 제때 열지 못했습니다. 요청은 보내지 않았습니다. 잠시 뒤 같은 요청으로 다시 보내세요.`,
    COMMUNITY_RELAY_UNREACHABLE: `${mac}이 커뮤니티 중계(Cloudflare)에 연결하지 못했습니다. 그 Mac의 네트워크를 확인한 뒤 다시 보내세요.`,
    COMMUNITY_RELAY_TICKET_REFUSED: `커뮤니티 중계가 ${mac}의 연결 권한을 받지 않았습니다. ${viewer}에서 승인 상태를 확인하세요.`,
    COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE: `${mac}이 커뮤니티 기기 목록을 확인하지 못했습니다. 잠시 뒤 다시 보내고, 계속되면 두 기기의 등록 상태를 확인하세요.`,
    COMMUNITY_COMPONENT_PEER_UNAVAILABLE: `${peer}가 커뮤니티 등록을 마치지 않았거나 ${feature}이 승인되지 않았습니다. ${peer}의 「커뮤니티 기기 등록·승인」을 확인하세요.`,
    COMMUNITY_CONTROL_IDENTITY: `${mac}의 커뮤니티 등록과 AgentsToZ 프로필을 확인하세요.`,
    COMMUNITY_CONTROL_PEER: `${peer}의 커뮤니티 등록과 연결 상태를 확인하세요.`,
    COMMUNITY_CONTROL_FALLBACK: `${mac}의 커뮤니티 요청이 실패했습니다. 그 Mac의 커뮤니티 간편 등록 상태와 네트워크를 확인하세요.`,
  };
  return Object.prototype.hasOwnProperty.call(text, code) ? text[code]! : message;
}

/**
 * 「실행 중」 or 「종료 N」 beside a Workroom session's name. A hang-up, interrupt or terminate signal (129, 130, 143) reads as
 * 「닫힘」: that is how the Workroom's own 세션 종료 and an app shutdown end a CLI, and the phone showed 「종료 143」 for a
 * session the person had just closed (iPhone 13 QA, 2026-12-20). Other codes stay visible. Self-contained: the QR page
 * embeds this function's source.
 */
export function workroomSessionStateLabel(session: { state?: string; exitCode?: number | null }): string {
  if (session.state === 'running') return '실행 중';
  if (session.exitCode === 129 || session.exitCode === 130 || session.exitCode === 143) return '닫힘';
  return typeof session.exitCode === 'number' ? `종료 ${session.exitCode}` : '종료';
}

/**
 * The OPS memory status line. An unknown state reads as 「상태 확인 필요」, never "undefined". The saved time is the
 * phone's one format (`phoneDateTime` in phoneTime.ts, written out here because the QR page embeds this alone —
 * a test keeps the two equal): `toLocaleString()` followed the device region and printed 「10/16/2026, 2:04:05 PM」.
 * A ready memory also says whether other Macs share it, from fields the DTO already carries (`backend`, `syncState`):
 * a local-only Mac used to read 「운영기억 연결됨」 as if it were shared (UX audit 2026-10-25).
 */
export function opsStatusText(ops: { state?: string; backend?: string | null; syncState?: string | null; pendingCount?: number; lastSavedAt?: string | null }): string {
  const labels: Record<string, string> = {
    ready: '운영기억 연결됨', preparing: '준비 중', 'needs-attention': '연결 확인 필요', unconfigured: '아젠투지 준비 필요',
  };
  let state = ops.state && Object.prototype.hasOwnProperty.call(labels, ops.state) ? labels[ops.state]! : '상태 확인 필요';
  if (ops.state === 'ready') {
    if (ops.backend === 'app-data') state = '운영기억 준비됨 · 이 Mac 전용';
    else if (ops.syncState === 'current') state += ' · 다른 Mac과 공유';
    else if (ops.syncState === 'needs-attention') state += ' · 동기화 확인 필요';
  }
  const at = ops.lastSavedAt ? new Date(ops.lastSavedAt) : null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const saved = at && !Number.isNaN(at.getTime())
    ? ` · 마지막 저장 ${at.getFullYear() !== new Date().getFullYear() ? `${at.getFullYear()}년 ` : ''}${at.getMonth() + 1}월 ${at.getDate()}일 ${pad(at.getHours())}:${pad(at.getMinutes())}`
    : '';
  return `${state} · 저장 후보 ${Number(ops.pendingCount) || 0}개${saved}`;
}

/**
 * The device list on the phone's Home (src/RemoteFleetCard.tsx, M2 · 2026-11-05; always shown since the phone audit of
 * 2026-11-08 — it used to be 「기기 전체 브리핑」, closed until tapped). Plain strings, not functions: the QR page does not show
 * this card, so nothing here is embedded with `fn.toString()`. The iOS app says some of the same things in Swift
 * (mobile/ios/App/ScreenMacsSection.swift); keep the wording together when one changes.
 */
export const FLEET_CARD_TITLE = '연결한 Mac';
/** A community device this phone did not pair with directly: the phone only knows its name and kind. */
export const FLEET_COMMUNITY_STATUS_HIDDEN = '상태는 그 기기에 연결해야 보입니다';
/**
 * The browser cannot open the iOS app's native screens (M4, links only). They sit in the app's 「Mac 화면」 sheet (top-right
 * toolbar of 「내 작업 공간」, mobile/ios/App/LANWorkroomView.swift), not on Home itself — the old 「iOS 앱 홈의」 sent people
 * looking in the wrong place (2026-11-08, iPhone 17 Pro).
 */
export const FLEET_NATIVE_LINKS_NOTE = '관리 기기는 iOS 앱 오른쪽 위 「Mac 화면」의 「승인·중단 바로 가기」에서 등록·승인 대기와 원격 차단을, 다른 기기는 「중단 바로 가기」에서 원격 차단을 엽니다.';
/**
 * The native 「Mac 화면」 sheet's sentence (mobile/ios ScreenMacsSection.swift, checked by tests/ios-fleet-ask-wiring.test.ts).
 * Not drawn by the web portal (phone audit 2026-11-08): the host accepts `ops.memory.review` from a SAS-approved 개인 포털
 * (src/remoteControlCore.ts, OPS_REVIEW_SAS_REQUIRED otherwise), and the portal's 「프로젝트 관리 › 아젠투지(OPS) 운영기억」
 * has 「저장」·「거절」 — so the card saying 「Mac에서만」 above those buttons contradicted them.
 */
export const FLEET_OPS_MEMORY_MAC_ONLY = '공유 OPS 기억 후보는 Mac에서만 승인합니다.';
/** A Mac whose last stamp is older than 60 s: nothing is asked of it (the controller refuses taps past this anyway). */
export const FLEET_QUIET_NOT_READ = '응답이 없어 묻지 않았습니다';
/** Five quiet minutes: asleep, quit, or this phone holds a host identity the Mac no longer uses. */
export const FLEET_LONG_QUIET = '5분 넘게 조용합니다 · 절전·종료 상태이거나 Mac에서 원격 제어를 다시 켰을 수 있습니다';
/** `usage.weekly` was refused: that Mac predates the action. */
export const FLEET_UPDATE_REQUIRED = '업데이트 필요';

/** The paired-or-not state of the phone portal's sign-in, as Home needs it (the portal's own `AuthState`). */
export type PhoneHomeAuth = 'checking' | 'signed-out' | 'signed-in' | 'denied' | 'verification-error' | 'unavailable';
export interface PhoneHomeStatusInput {
  auth: PhoneHomeAuth;
  /** Bootstrap, the membership check or a QR claim still running. */
  waiting: boolean;
  /** Macs paired for work on this phone. Native screen registration is separate. */
  macs: number;
  screenMacRegistered?: boolean;
  /**
   * Names of the Screen-registered Macs this app's bridge lists, each opening its Workroom with Face ID from the Workroom tab's
   * card. With none paired for work they are this phone's way in, so Home names them instead of a warning (2026-12-19).
   */
  screenWorkroomMacs?: readonly string[];
  /**
   * The iPhone app holds an accepted community enrollment (presence only, from the native registration summary). It never
   * opens a Workroom by itself — the line only says why there is none and what to do. Unknown (an older app) is undefined.
   */
  communityMacPaired?: boolean;
  /** Native lookup for a previous workspace that owns a separate browser store. */
  savedWorkspace?: 'checking' | 'available' | 'empty' | 'unconfirmed';
  phoneOnline: boolean;
  relayUnreachable: boolean;
  /** The selected Mac's controller state. */
  state: 'idle' | 'claiming' | 'approval-required' | 'connecting' | 'online' | 'closed' | 'error';
  /** The selected Mac stopped stamping the relay (`hostSilent`). */
  macSilent: boolean;
  /**
   * The selected Mac is Screen-registered and waits for this person's Face ID tap (its bridge refuses every call until then).
   * Its frozen last-seen is this phone's, so it is said before `macSilent` and points to the Workroom's card (2026-12-08).
   */
  reauth?: boolean;
  hostName: string | null;
}
/** `paused`: a state the person resumes (a Screen-registered Mac waiting for Face ID) — a neutral dot, not a warning. */
export type PhoneHomeStatusTone = 'ok' | 'busy' | 'warn' | 'off' | 'paused';
export interface PhoneHomeStatus {
  text: string;
  tone: PhoneHomeStatusTone;
  /** The one next step for the current connection state. */
  action: { kind: 'scan' | 'workroom' | 'saved-workspaces' | 'screen-workroom'; label: string } | null;
}

/**
 * Home's one status line (phone audit 2026-11-08): Home is the default tab, and it said nothing about the sign-in, a Mac
 * waiting for its six digits or a closed connection — those screens are on 원격 작업. This says where things stand in one
 * line and names the one next step. This phone's own trouble comes first (the Mac cannot be judged from an offline phone),
 * then the sign-in, then the Macs.
 */
export function phoneHomeStatus(input: PhoneHomeStatusInput): PhoneHomeStatus {
  const mac = input.hostName?.trim() || '선택한 Mac';
  const toWorkroom = (label: string) => ({ kind: 'workroom' as const, label });
  if (!input.phoneOnline) return { text: '휴대폰이 오프라인입니다 · 네트워크가 돌아오면 이어집니다', tone: 'warn', action: null };
  if (input.waiting) return { text: '보안 연결을 확인하는 중입니다', tone: 'busy', action: null };
  if (input.auth === 'unavailable') return { text: '이 배포본은 로그인 설정이 필요합니다', tone: 'off', action: toWorkroom('자세히') };
  if (input.auth === 'signed-out') return { text: '로그인이 필요합니다', tone: 'warn', action: toWorkroom('로그인') };
  if (input.auth === 'denied') return { text: '허용되지 않은 계정입니다', tone: 'warn', action: toWorkroom('다른 계정으로 로그인') };
  if (input.auth === 'verification-error') return { text: '로그인 확인을 마치지 못했습니다', tone: 'warn', action: toWorkroom('다시 확인') };
  if (input.macs === 0) {
    // A Mac registered for Screen opens its Workroom with one Face ID (real iPhone 13, 2026-12-19): Home said 「이 iPhone에 저장된
    // 다른 작업 공간이 있습니다 · 다른 작업 공간으로 전환」 in warning yellow while the Workroom tab's card opened that Mac in one tap.
    const screenMacs = (input.screenWorkroomMacs ?? []).map(name => name.trim()).filter(Boolean);
    if (screenMacs.length === 1) return { text: `${screenMacs[0]} · 워크룸을 열면 생체 인증으로 연결합니다`, tone: 'paused', action: { kind: 'screen-workroom', label: '워크룸 열기' } };
    if (screenMacs.length > 1) return { text: `등록한 Mac ${screenMacs.length}대 · 워크룸에서 골라 생체 인증으로 엽니다`, tone: 'paused', action: toWorkroom('워크룸에서 고르기') };
    if (input.savedWorkspace === 'checking') return { text: '저장된 작업 공간을 확인하는 중입니다', tone: 'busy', action: null };
    if (input.savedWorkspace === 'available') return { text: '이 iPhone에 저장된 다른 작업 공간이 있습니다', tone: 'warn', action: { kind: 'saved-workspaces', label: '다른 작업 공간으로 전환' } };
    if (input.savedWorkspace === 'unconfirmed') return { text: '저장된 작업 공간을 확인하지 못했습니다', tone: 'warn', action: toWorkroom('연결 확인') };
    if (input.communityMacPaired) {
      return { text: '이 iPhone에 커뮤니티 등록 기록이 있습니다 · 이 작업 공간의 Mac 직접 연결을 확인하세요', tone: 'warn', action: toWorkroom('직접 연결 안내') };
    }
    if (input.screenMacRegistered) {
      return { text: '화면용 Mac 등록됨 · 워크룸 연결은 확인되지 않았습니다', tone: 'warn', action: toWorkroom('워크룸 연결 확인') };
    }
    return { text: '워크룸에 연결한 Mac이 없습니다 · Mac의 QR을 스캔하세요', tone: 'off', action: { kind: 'scan', label: '작업 기기 연결 · QR 스캔' } };
  }
  if (input.state === 'approval-required') return { text: `${mac}에서 6자리 코드를 확인하세요`, tone: 'busy', action: toWorkroom('코드 보기') };
  if (input.state === 'connecting' || input.state === 'idle' || input.state === 'claiming') return { text: `${mac}에 연결하는 중입니다`, tone: 'busy', action: null };
  if (input.state === 'closed') return { text: `${mac} 연결이 끝났습니다 · QR을 다시 스캔하세요`, tone: 'off', action: { kind: 'scan', label: 'QR 다시 스캔' } };
  // A lock that outlived a request leaves the controller in its error state: that is still the lock, not a failed connection
  // (iPhone 13, build 4194 — Home said 「…에 연결하지 못했습니다」 for a Workroom waiting for Face ID). Said below, in its words.
  if (input.state === 'error' && !input.reauth) return { text: `${mac}에 연결하지 못했습니다`, tone: 'warn', action: toWorkroom('자세히') };
  if (input.relayUnreachable && input.state === 'online') return { text: '휴대폰 네트워크를 확인하세요 · 릴레이에 닿지 않습니다', tone: 'warn', action: null };
  if (input.reauth) return { text: `${mac} ${SCREEN_LOCK_WORD} · 워크룸을 열면 생체 인증으로 이어 엽니다`, tone: 'paused', action: toWorkroom('이어 열기') };
  if (input.macSilent) return { text: `${mac} 응답 없음 · Mac을 깨우면 이어집니다`, tone: 'warn', action: null };
  return { text: `${mac} 연결됨`, tone: 'ok', action: null };
}

/** One paired Mac as the 「작업」 lookup needs it: only what its status already holds (no read). */
export interface RemoteWorkHost {
  hostId: string;
  online: boolean;
  /** Every project page has come in (`nextPage === null`). */
  complete: boolean;
  projects: readonly { controlId: string; name: string; alias?: string | null; kind?: string }[];
}
export type RemoteWorkTarget =
  | { kind: 'open'; hostId: string; controlId: string }
  /** Show 원격 작업 › 프로젝트 관리 filtered by `query` (on `hostId` when one Mac holds every match) and say `text`. */
  | { kind: 'list'; hostId: string | null; query: string; text: string }
  /** No Mac is connected, but this device is registered with one for Screen: show 워크룸, where its 「…워크룸 열기」 is, and say `text`. */
  | { kind: 'screen-mac'; text: string }
  | { kind: 'no-mac'; text: string };

const workName = (value: string | null | undefined) => (value ?? '').normalize('NFC').trim().toLowerCase();

/**
 * 「작업」 on a synced project row (프로젝트·폴더 tab, src/portal-main.tsx) — phone audit 2026-11-08: it only switched to
 * 원격 작업 and said 「작업 기기와 해당 프로젝트를 선택하세요」, a dead end for the one thing the button promised. The row
 * names a project; the connected Macs' lists say where it is. One match opens its 워크룸; anything else says exactly what
 * to do next, with the list already filtered to that name. A worktree of the same name loses to the main checkout.
 *
 * `screenMacs` (iPhone 13, 2026-12-08): the Macs this device is registered with for Screen, as the 워크룸 guide lists them
 * while no Mac is connected. Such a Mac opens its Workroom with a biometric check and no QR, so 「QR을 스캔해…」 sent the
 * person to do what they did not need. The card's button asks for that check — pressing 「작업」 never raises it.
 */
export function remoteWorkTarget(name: string, hosts: readonly RemoteWorkHost[], screenMacs: readonly { name: string }[] = []): RemoteWorkTarget {
  const key = workName(name);
  const online = hosts.filter(host => host.online);
  if (!online.length) {
    if (!hosts.length && screenMacs.length) return { kind: 'screen-mac', text: screenMacs.length === 1
      ? `QR 없이 열 수 있습니다. 이 화면의 「${screenWorkroomCardTitle(screenMacs[0]!.name)}」를 누르면 Face ID 또는 Touch ID로 확인하고 워크룸을 엽니다. 그다음 「${name}」의 「작업」을 다시 누르세요.`
      : `QR 없이 열 수 있습니다. 화면 제어로 등록된 Mac ${screenMacs.length}대 중 「${name}」 프로젝트가 있는 Mac의 「워크룸 열기」를 이 화면에서 누르면 Face ID 또는 Touch ID로 확인하고 워크룸을 엽니다. 그다음 「작업」을 다시 누르세요.` };
    return { kind: 'no-mac', text: hosts.length
      ? `연결된 Mac이 없습니다. Mac이 연결되면 「${name}」의 「작업」을 다시 누르세요.`
      : '연결한 Mac이 없습니다. 홈에서 Mac의 QR을 스캔해 연결한 뒤 다시 누르세요.' };
  }
  const matches = online.flatMap(host => host.projects
    .filter(project => workName(project.name) === key || (!!project.alias && workName(project.alias) === key))
    .map(project => ({ hostId: host.hostId, project })));
  const main = matches.filter(match => match.project.kind !== 'worktree');
  const pool = main.length ? main : matches;
  if (pool.length === 1) return { kind: 'open', hostId: pool[0]!.hostId, controlId: pool[0]!.project.controlId };
  if (pool.length > 1) {
    const macs = new Set(pool.map(match => match.hostId));
    return macs.size === 1
      ? { kind: 'list', hostId: pool[0]!.hostId, query: name, text: `「${name}」 프로젝트가 ${pool.length}개입니다. 아래 목록에서 고른 뒤 「워크룸에서 작업」을 누르세요.` }
      : { kind: 'list', hostId: null, query: name, text: `「${name}」 프로젝트가 Mac ${macs.size}대에 있습니다. 위에서 Mac을 고른 뒤 목록에서 「워크룸에서 작업」을 누르세요.` };
  }
  const partial = online.find(host => !host.complete);
  return partial
    ? { kind: 'list', hostId: partial.hostId, query: name, text: `「${name}」 프로젝트를 아직 받은 목록에서 찾지 못했습니다. 아래 「전체 불러와서 필터링」으로 나머지를 받으세요.` }
    : { kind: 'list', hostId: null, query: name, text: `연결된 Mac에서 「${name}」 프로젝트를 찾지 못했습니다. 그 프로젝트가 있는 Mac을 연결하세요.` };
}

/**
 * The settings entry in the 프로젝트·폴더 and 기록 toolbar (src/portal-main.tsx) — iPhone 13, 2026-12-08: both said 「계정 자료
 * 설정」 and opened a dialog that, on the deployed portal and in the iPhone app, holds only the shared bookmarks and their sync
 * (the connection values are the build's). The label is what the dialog is there: 「북마크 설정」, the name the 북마크 tab's own
 * button already has for it (NAVIGATION-REVISION: 「…역할에 맞게 ‘북마크 설정’으로 정리한다」). null: nothing on that tab relates
 * to bookmarks, so there is no entry. A local page keeps 「계정 자료 설정」: there the same dialog holds this browser's registered
 * name and the data connection every tab reads through.
 */
export function catalogSettingsEntryLabel(tab: 'ports' | 'memories', deployed: boolean): string | null {
  if (!deployed) return '계정 자료 설정';
  return tab === 'ports' ? '북마크 설정' : null;
}

/**
 * 원격 작업 with no direct Mac connection (2026-12-06, package E). The owner's iPhones were paired to a Mac through the community
 * QR only, and 원격 작업 read as "unregistered": the community opens what the Mac allows on its sheet (AI에 맡기기, Mac 브라우저,
 * 화면 보기, 팀 프로젝트), never the Workroom — that needs
 * the one-time direct connection (외부 인터넷 QR + 6자리 승인 on the Mac, docs/claude/remote-control.md). Plain strings: the
 * same-Wi‑Fi QR page never shows this (it is a direct connection by definition), so nothing here is embedded with `toString()`.
 *
 * - `login`: not signed in (or the sign-in could not be confirmed) — the sign-in screen comes first, the guide after it.
 * - `community-only`: signed in, this iPhone holds a community enrollment, no direct connection and no other saved workspace.
 * - `pair`: everything else keeps the existing guide (nothing paired, or a saved workspace / Screen registration to check).
 */
export type PhoneWorkroomGuide = 'login' | 'community-only' | 'pair';
export function phoneWorkroomGuide(input: {
  auth: PhoneHomeAuth;
  savedWorkspace: 'checking' | 'available' | 'empty' | 'unconfirmed';
  /** From the native summary; undefined when the app does not say (an older build). */
  communityMacPaired?: boolean;
}): PhoneWorkroomGuide {
  if (input.auth === 'signed-out' || input.auth === 'denied' || input.auth === 'verification-error') return 'login';
  if (input.communityMacPaired === true && input.savedWorkspace === 'empty') return 'community-only';
  return 'pair';
}
/**
 * The line under the no-direct-Mac heading on 워크룸. Signed in, the catalog tabs already load, so it says that and names
 * the one thing 워크룸 alone needs (phone wave 2, HT-02 — 「로그인하면 볼 수 있습니다」 read as signed out).
 */
export function workroomViewOnlyNote(auth: PhoneHomeAuth): string {
  return auth === 'signed-in'
    ? '프로젝트·북마크·기록은 지금 볼 수 있습니다. 워크룸만 이 작업 공간에서 승인한 Mac 연결이 필요합니다.'
    : '프로젝트·북마크·기록은 로그인하면 볼 수 있습니다. 워크룸은 이 작업 공간에서 승인한 Mac 연결을 사용합니다.';
}
/**
 * Home's 「더 보기」 without the prompt chips (build 4048 audit, D15): the chips are read from the member's account, so a phone
 * that is signed out, refused, unconfirmed or on a deployment without a login server opened the fold onto nothing. This is
 * the line drawn in their place. It carries no button of its own: Home's status line, right above the fold, already names
 * that state and holds the one next step (`phoneHomeStatus`; Home keeps one way to each place). Null while signed in, and
 * while the sign-in is still being checked (nothing is known yet).
 */
export function homePromptsNote(auth: PhoneHomeAuth): string | null {
  if (auth === 'signed-out') return '자주 쓰는 프롬프트는 로그인하면 볼 수 있습니다.';
  if (auth === 'denied') return '자주 쓰는 프롬프트는 허용된 계정으로 로그인하면 볼 수 있습니다.';
  if (auth === 'verification-error') return '로그인 확인을 마치면 자주 쓰는 프롬프트를 볼 수 있습니다.';
  if (auth === 'unavailable') return '이 배포본은 로그인 설정이 없어 자주 쓰는 프롬프트를 볼 수 없습니다.';
  return null;
}
/**
 * 워크룸's 「더보기」 line names what the fold holds now (phone wave 2, HT-03): without a direct Mac there is no 대화 기록, no
 * 파일·변경 and no 업무 스레드, and it promised them. The portal passes the same conditions that draw each item.
 */
export function workroomMoreSummary(input: { history: boolean; threads: boolean; files: boolean; connection: boolean }): string {
  return [input.history && '대화 기록', input.threads && '업무 스레드', '아젠투지 대화', input.files && '파일·변경', input.connection && '연결 정보', '설정']
    .filter(Boolean).join(' · ');
}
/** 「연결 정보」: the Mac's status, refresh and the another-Mac scan come only with a direct Mac (HT-03). */
export function workroomConnectionInfoDesc(direct: boolean): string {
  return direct ? '연결 정보 — 이 Mac의 응답 상태와 새로고침, 다른 Mac 연결, 보안 안내' : '연결 정보 — 연결 복원과 보안 안내';
}
/** The no-direct-Mac guide's recheck, said in place while it reads and after (phone wave 2, HT-01). */
export const STORED_CONNECTIONS_RECHECKING = '저장된 워크룸 연결을 다시 확인하고 있습니다…';
export const STORED_CONNECTIONS_RECHECKED_NONE = '다시 확인했습니다 · 이 작업 공간에 직접 연결된 Mac이 없습니다';
export const WORKROOM_DIRECT_NEEDED_TITLE = '워크룸은 Mac 직접 연결이 필요합니다';
/**
 * Names what the community sheet (mobile/ios/App/CommunityActionsView.swift) actually offers, by its own button words, and
 * no 「만」: it is more than one feature, each only when that Mac allows it. Bare 「대화」 is avoided — 「대화 세션」 is the
 * Workroom's session list (docs/ui-glossary.md), which is exactly what the community does not open.
 */
export const WORKROOM_DIRECT_NEEDED_WHY =
  '이 iPhone에 커뮤니티 등록 기록이 있습니다. 커뮤니티에서 Mac이 허용한 기능(AI에 맡기기·Mac 브라우저·화면 보기·팀 프로젝트)을 확인하세요. 이 작업 공간의 워크룸(대화 세션)은 Mac에서 한 번 승인한 직접 연결이 있어야 열립니다.';
/**
 * The community features stay one tap away (the native sheet); the guide says so next to that button. That sheet also has a
 * 「대화 세션」 button, which leads back here until the direct connection exists — say so, so it is not read as a way in.
 */
export const WORKROOM_COMMUNITY_STILL_WORKS = '아래 「＋ 커뮤니티 Mac · Face ID」에서 현재 사용할 수 있는 기능을 확인하세요. 그 안의 「대화 세션」은 직접 연결 뒤에 열립니다.';
/**
 * A community Mac's tab chosen on a Mac opened by its Screen registration (iPhone 13, TestFlight 4187, 2026-12-12): that
 * connection never forwards to another Mac (`SCREEN_BOUND_FORWARD_REFUSED`), so the panel used to open, fail and show the
 * refusal as a red error with VOC buttons. Said calmly instead, with what does work.
 */
export const screenBoundCommunityWorkroomText = (device: string, nativeSheet: boolean) =>
  `화면 등록 연결로는 ${device}의 워크룸을 열 수 없습니다. ${nativeSheet ? `${device}에서 허용한 기능은 「＋ 커뮤니티 Mac · Face ID」에서 쓸 수 있고, ` : ''}${device}의 워크룸은 그 Mac을 이 iPhone에 직접 연결하면 열립니다.`;
export const WORKROOM_RUNTIME_COMMUNITY_LABEL = '내 커뮤니티 등록';
export const WORKROOM_RUNTIME_COMMUNITY_GUIDE = `먼저 Mac에서 승인한 인터넷 워크룸을 여세요. 그 워크룸의 「${WORKROOM_RUNTIME_COMMUNITY_LABEL}」에서 커뮤니티 등록 QR을 스캔하세요.`;
/**
 * The three steps of the direct connection, with the Mac's real labels (checked against src/App.tsx, src/i18n.ts and
 * src/InternetQrRemoteControlDialog.tsx by tests/phone-workroom-direct-guide.test.ts — rename one there, rename it here).
 * The phone's button is the existing in-page scanner (「작업 기기 연결 · QR 스캔」), then the existing SAS approval.
 */
export const WORKROOM_DIRECT_PAIRING_STEPS = [
  'Mac: 도구 및 설정 → 화면 공유·원격 접속 → 「이전 방식 QR 연결 · 기능 이전 중」 → 「외부 인터넷 QR 원격제어 · 베타」 → 「다른 기기 추가 (새 QR)」 (꺼져 있으면 「외부 인터넷 원격제어 켜고 QR 발급」)',
  '휴대폰: 아래 「작업 기기 연결 · QR 스캔」으로 Mac의 QR을 찍습니다.',
  'Mac: 「승인 대기」에 휴대폰의 6자리를 넣고 같으면 「정확히 일치 — 승인」을 누릅니다.',
] as const;
/**
 * 「앱을 열면 보던 세션으로」 (2026-12-07, src/remoteLastSessionReturn.ts): an opt-in in 「설정」, kept on this phone only. The
 * 30 minutes are the Workroom's own w11 restore window (`WORKROOM_OPEN_SESSION_TTL_MS`); this setting only takes Home there.
 */
export const RETURN_LAST_SESSION_LABEL = '앱을 열면 보던 세션으로';
export const RETURN_LAST_SESSION_HINT = '30분 안에 이 휴대폰에서 보던 워크룸 세션이 아직 실행 중이면 홈 대신 그 세션을 엽니다. 끝났으면 워크룸 세션 목록이 보입니다. 이 휴대폰에만 저장됩니다.';
/**
 * The Screen-registered Workroom card on 워크룸 (design §4.5, owner decisions 2026-12-07). A phone registered for Screen
 * (화면 제어) opens the Mac's Workroom with Face ID — no QR, no 6자리. Plain strings: only the bundled portal (the iPhone
 * app) has the bridge, so nothing here is embedded with `toString()`.
 */
export function screenWorkroomCardTitle(macName: string): string {
  return `화면 제어로 등록된 ${macName} — 워크룸 열기`;
}
/** Bonjour shows the Mac's Screen service and not its Workroom one: an old Mac app, or no phone switched on — the phone cannot tell which. */
export const SCREEN_WORKROOM_NOT_ADVERTISED_TEXT = 'Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다';
/** Close 1012 on a live connection: the Mac's Workroom restarted and its sessions went with it. Shown with a Face ID button. */
export const SCREEN_WORKROOM_RESTARTED_TEXT = 'Mac 앱이 다시 시작되어 다시 확인이 필요합니다';
/**
 * A Face ID rebind the Mac refused while it kept running (bridge `session-expired`, the same relay host key — 2026-12-12): the
 * session ended on the Mac, usually 60 minutes without use. Not 「Mac 앱이 다시 시작되어」: the owner saw that while the Mac app
 * had not restarted. A new session needs its own Face ID (one approval signs one authority), so the button asks again.
 */
export const SCREEN_WORKROOM_EXPIRED_TEXT = '오래 쓰지 않아 Mac이 이 워크룸 연결을 닫았습니다(Mac 앱은 그대로 켜져 있습니다). 아래 버튼을 누르면 생체 인증으로 새로 엽니다';
/**
 * A Face ID rebind refused as `session-unknown` where this phone has no record of the Mac run the session was made on (a
 * session from an older build): restart and expiry look the same from here, so the sentence names both.
 */
export const SCREEN_WORKROOM_SESSION_GONE_TEXT = 'Mac에 이 워크룸 연결이 남아 있지 않습니다 — Mac 앱이 다시 시작됐거나 오래 쓰지 않아 닫혔습니다. 아래 버튼을 누르면 생체 인증으로 새로 엽니다';
/**
 * A rebind the Mac answered with 「that session is not here」: what the card says, or null for any other reason (2026-12-12).
 * `session-expired` — the Mac kept running and closed it; `session-unknown` — this phone cannot tell restart from expiry;
 * `mac-restarted` — only when the new open that follows it at once could not even start.
 */
export function screenWorkroomRebindEndedText(reason: string): string | null {
  if (reason === 'session-expired') return SCREEN_WORKROOM_EXPIRED_TEXT;
  if (reason === 'session-unknown') return SCREEN_WORKROOM_SESSION_GONE_TEXT;
  if (reason === 'mac-restarted') return screenWorkroomOpenFailureText('mac-restarted');
  return null;
}
/**
 * Shown after the page opened a new session in place of one that could not continue — the Mac restarted (said before
 * Face ID), or this page knew the old one had passed the Mac's idle or absolute limit — with the one Face ID (2026-12-12).
 */
export function screenWorkroomReopenedText(why: 'restarted' | 'expired'): string {
  return why === 'restarted'
    ? 'Mac 앱이 다시 시작되어 워크룸을 새 연결로 열었습니다. 잠겨 있는 동안 보관한 요청은 보내지 않았습니다'
    : '오래 쓰지 않아 Mac이 닫은 연결 대신 워크룸을 새 연결로 열었습니다. 잠겨 있는 동안 보관한 요청은 보내지 않았습니다';
}
/**
 * Relaunch, or 10 minutes or more in the background: the next request waits for Face ID. The page cannot tell which biometric
 * the device has (the iPad mini is Touch ID), so no sentence names only one, nor only the iPhone. Paused, not broken
 * (2026-12-12): the Mac keeps the session; the person's own open of the Workroom (the tab, or the app's 「워크룸」 row) asks
 * once by itself, and this card's button asks again.
 */
export const SCREEN_WORKROOM_REAUTH_TEXT = '쉬는 동안 이 기기의 워크룸을 잠가 두었습니다. Mac의 작업은 그대로이고, Face ID 또는 Touch ID로 확인하면 이어 엽니다';
/**
 * Whether the person's own tap on the 워크룸 tab starts Face ID by itself (2026-12-12, owner report: a locked Workroom read as
 * 「안 붙음」 and took a second tap on a card). Only an explicit move onto 워크룸 from another tab — never a tap on the tab
 * already shown, a poll, a refresh or a page jump — and only for the selected Screen-registered Mac that is waiting for
 * Face ID, while this phone is online and nothing else is opening. Asked once per such tap; a cancelled prompt leaves the card
 * and its button. The app's 「워크룸」 row already opens through the same `open`.
 */
export function screenWorkroomOpensOnTabTap(input: { from: string; to: string; reauth: boolean; phoneOnline: boolean; opening: boolean }): boolean {
  return input.to === 'workroom' && input.from !== 'workroom' && input.reauth && input.phoneOnline && !input.opening;
}
/** `held` (or the Mac cannot be controlled right now): the session opens read-only. */
export const SCREEN_WORKROOM_HELD_TEXT = 'Mac에서 입력을 막아 두어 보기만 됩니다';
/** The Mac ended the session (revoked, switched off, Screen turned off by a person, expired). */
export const SCREEN_WORKROOM_ENDED_TEXT = 'Mac이 이 워크룸 연결을 끝냈습니다. 다시 열려면 아래 버튼을 누르세요';
export const SCREEN_WORKROOM_FACE_ID_BUTTON = '생체 인증으로 이어 열기';
/**
 * What a locked Mac's authenticate card says when the person tapped something that needs the Mac (iPhone 13, build 4194:
 * 「+ 새 작업」, 「지난 대화」 and 「워크룸 예약 관리」 did nothing and said nothing while 「워크룸 설정」 asked to authenticate).
 * The Mac's name goes before it in bold. The card and its button are the same ones everywhere — no other way to unlock.
 */
export const SCREEN_LOCK_NEEDS: Record<'settings' | 'schedule', string> = {
  settings: '의 설정을 보려면 먼저 인증하세요.',
  schedule: '의 워크룸 예약을 관리하려면 먼저 인증하세요.',
};
/** Said on the Workroom's card while 「지난 대화」 waits for the lock: the tap is kept (for this Mac, on this tab) and opens after it. */
export const SCREEN_LOCK_PAST_WAITING = '인증하면 지난 대화를 바로 엽니다.';
/**
 * The one way a locked Workroom is said (iPhone 13, build 4194: the same lock read 「잠겨 있음 · 이어 열기」 in the header,
 * 「… 연결 오류」 on the Mac tab, 「…에 연결하지 못했습니다」 on Home, 「연결이 끊겼습니다」 under the agents and 「Mac 연결 끊김」
 * under 아젠투지 라이브 — a lock read as a broken Mac). A Screen-registered Mac waiting for Face ID is paused, not faulty: every
 * place that speaks of it starts with `SCREEN_LOCK_WORD` and never with a connection error, also while the controller sits in
 * its error state because a request outlived its envelope during the lock. Real connection errors keep their own words.
 * No word names only Face ID: the iPad mini has Touch ID.
 */
export const SCREEN_LOCK_WORD = '잠겨 있음';
/** The header chip, the Workroom's device tab, the Home fleet row's chip and 현황's reach line. */
export const SCREEN_LOCK_STATE_LABEL = `${SCREEN_LOCK_WORD} · 이어 열기`;
/** The last-heard line (the Workroom toolbar, the Home fleet row): its last-seen stamp froze because this phone's reads were refused. */
export const SCREEN_LOCK_HOST_LINE = `${SCREEN_LOCK_WORD} · 생체 인증으로 이어 열기`;
/** A list read before the lock and kept on screen (Home's 에이전트, the Workroom feed, an agent's screen). */
export const SCREEN_LOCK_STALE_LIST = `${SCREEN_LOCK_WORD} · 생체 인증으로 이어 열면 다시 확인합니다.`;
/** Why a tap that needs the Mac waits (아젠투지 라이브's call button). */
export const SCREEN_LOCK_TAP_REASON = `${SCREEN_LOCK_WORD} · 워크룸에서 생체 인증으로 이어 연 뒤 다시 눌러 주세요.`;
/**
 * Where a Screen-registered Mac's notice (restarted, ended, an open that failed) is said (build 4048 audit, D17). The no-Mac
 * guide's card says it while that guide draws the Mac's card, and the Face ID card while the notice is about the selected Mac
 * waiting for it. With another Mac connected neither is on screen: the dropped Mac's Workroom became another Mac's with no word
 * and nothing to reopen it. 'own' is that case — 워크룸 draws the Mac's card by itself, with the notice and the same button
 * (the button is still the only thing that asks for Face ID).
 */
export function screenWorkroomNoticePlace(input: { noticeMacFp: string | null; guideDrawsMac: boolean; reauthMacFp: string | null }): 'none' | 'guide' | 'reauth' | 'own' {
  if (!input.noticeMacFp) return 'none';
  if (input.guideDrawsMac) return 'guide';
  return input.reauthMacFp === input.noticeMacFp ? 'reauth' : 'own';
}
/** The claim is approved by the Mac inside the claim itself (the biometric authority bound it): no 6자리 to wait for. */
export const SCREEN_WORKROOM_APPROVING_TEXT = 'Mac이 이 기기의 생체 인증 확인을 받는 중입니다';
/**
 * `REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED` (design §4.4, owner decision 6): the Mac keeps the session and refuses every request
 * until Screen is on and its remote-stop check passed; the banner goes once the Mac answers again. The Mac's refusal names no
 * reason, so the phone says the usual two.
 */
export const SCREEN_WORKROOM_PAUSED_BANNER = 'Mac의 화면 제어가 꺼져 있거나 원격 차단 확인 중이라 워크룸이 잠시 멈췄습니다';
/** The iPhone app could not reach the Mac (nothing was sent). Phase 1 is the same Wi‑Fi only (owner decision 10). */
export const SCREEN_WORKROOM_OUT_OF_REACH_BANNER = '지금 이 Mac에 닿지 않습니다. 워크룸은 Mac과 같은 Wi‑Fi에서만 열립니다';
/**
 * A failure on an open Screen-registered session, said once. `card`: the page's own card says it and offers the button (Face ID
 * due, a restarted Mac, an ended session) — no banner beside it. Otherwise `text` is the banner. null: not one of these; the
 * general wording applies (an unknown outcome keeps its own notice). Codes: contract (b), SCREEN_WORKROOM_BRIDGE_ERROR_CODES.
 */
export function screenWorkroomSessionNotice(code: string): { text: string; card: boolean } | null {
  switch (code) {
    case 'REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED': return { text: SCREEN_WORKROOM_PAUSED_BANNER, card: false };
    case 'RELAY_CONNECTION_FAILED': return { text: SCREEN_WORKROOM_OUT_OF_REACH_BANNER, card: false };
    case 'REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH': return { text: SCREEN_WORKROOM_REAUTH_TEXT, card: true };
    case 'REMOTE_CONTROL_SESSION_NOT_FOUND': return { text: SCREEN_WORKROOM_RESTARTED_TEXT, card: true };
    case 'REMOTE_CONTROL_SESSION_REVOKED': return { text: SCREEN_WORKROOM_ENDED_TEXT, card: true };
    default: return null;
  }
}
/** Equal to the controller's `REMOTE_CONTROL_RELAY_FALLBACK_ERROR` (tests/remote-control-screen-direct.test.ts keeps them equal). */
export const SCREEN_DIRECT_RELAY_FALLBACK_ERROR = '외부 원격제어 연결을 처리하지 못했습니다.';
/**
 * The status line of a Screen-registered session. Its own codes read as `screenWorkroomSessionNotice` says (card states: none).
 * The controller's fallback line stands for a bridge RELAY_* code it dropped. Until the session has opened (an authenticated
 * project page arrived — the controller sets `projectListReceived` with `online` and keeps it) it is never shown, whatever the
 * state: the controller itself moves a failed claim or first poll to 'error' (review B3, 2026-12-07), and the internet-relay
 * sentence is not this Mac's (owner decision 6). The opening state, or 「Mac 연결을 확인하지 못했습니다」, says it instead. Once
 * opened, the page's own error, re-reported by the next poll, says it in the phone's words (limit: docs/claude/screen-workroom.md).
 */
export function screenDirectStatusError(status: { error: string | null | undefined; state: string; projectListReceived: boolean }): string | null {
  const { error } = status;
  if (!error) return null;
  const notice = screenWorkroomSessionNotice(error);
  if (notice) return notice.card ? null : notice.text;
  const opened = status.state === 'online' || status.projectListReceived;
  if (error === SCREEN_DIRECT_RELAY_FALLBACK_ERROR && !opened) return null;
  return error;
}
export function screenWorkroomDiscoveryHint(discovery: 'workroom' | 'screen-only' | 'not-found'): string | null {
  return discovery === 'screen-only' ? 'Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다' : null;
}
/**
 * Why `open` did not open, said once per reason. The Mac's authenticated answers name what to change on the Mac; the phone's
 * own reasons say what the phone saw. An unauthenticated hint (`mac-unavailable`) is never put in the Mac's mouth.
 */
export function screenWorkroomOpenFailureText(reason: string): string {
  const texts: Record<string, string> = {
    'not-registered': '이 기기는 이 Mac의 화면 제어에 등록돼 있지 않습니다. Mac의 화면 제어에서 이 기기를 다시 등록하세요',
    // Where the switch is: the phone rows of 「고급 › iPhone·iPad 직접 등록 · QR」 in Screen's 「Mac 연결」 window — named from the
    // window, since the menu bar's own 「고급 › iPhone·iPad 직접 등록 · QR…」 opens the QR window, which has no switch (review B1).
    'not-enabled': 'Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다',
    'screen-off': 'Mac의 화면 제어가 꺼져 있습니다. Mac에서 화면 제어를 켠 뒤 다시 여세요',
    'screen-waiting': 'Mac의 화면 제어가 대기 중입니다. Mac에서 화면 제어를 켠 뒤 다시 여세요',
    'screen-starting': 'Mac의 화면 제어가 켜지는 중입니다. 잠시 후 다시 여세요',
    'screen-not-running': 'Mac에서 화면 제어 앱이 실행되고 있지 않습니다. Mac에서 화면 제어를 연 뒤 다시 여세요',
    'safety-not-ready': 'Mac이 원격 차단 확인을 마칠 때까지 잠시 멈춥니다',
    // Also an AgentsToZ older than Screen (capability-newer): the closed set cannot tell, so both apps (contract (d), C3).
    'screen-outdated': 'Mac의 아젠투지와 화면 제어 앱 버전이 맞지 않습니다. Mac에서 두 앱을 모두 최신으로 업데이트해 주세요',
    busy: 'Mac이 다른 연결을 처리하고 있습니다. 잠시 후 다시 여세요',
    'authority-invalid': 'Mac이 이 기기의 생체 인증 확인을 받아들이지 않았습니다. 다시 여세요',
    'session-unknown': SCREEN_WORKROOM_SESSION_GONE_TEXT,
    // The page opens a new session itself on this one (no Face ID was asked); said only if that new open could not start.
    'mac-restarted': 'Mac 앱이 다시 시작되어 이전 워크룸 연결은 끝났습니다. 다시 누르면 생체 인증으로 새로 엽니다',
    'session-expired': SCREEN_WORKROOM_EXPIRED_TEXT,
    // Cancelled, or a scan that was not recognized and whose prompt went away: both reach the page as this reason, and both
    // work on the next tap. Never 「쓸 수 없습니다」 for a device whose Face ID works (iPhone 13, 2026-12-08).
    'face-id-cancelled': '생체 인증을 마치지 못했습니다. 열려면 다시 누르세요',
    'key-storage-unavailable': '이 기기에 워크룸 암호화 키를 저장하지 못했습니다. 앱을 다시 열고 이 Mac의 워크룸을 눌러 주세요',
    // Only what the device itself reports: switched off or not set up, or locked out (too many failed tries). They read the
    // same to the page; the passcode unlocks the device only.
    'face-id-unavailable': '이 기기에서 Face ID 또는 Touch ID를 쓸 수 없습니다. 꺼져 있으면 설정에서 켜고, 여러 번 실패해 잠겼으면 기기 잠금을 암호로 한 번 푼 뒤 다시 여세요(워크룸은 암호로 열 수 없습니다)',
    'mac-unverified': '등록한 Mac인지 확인하지 못해 연결하지 않았습니다. 생체 인증은 묻지 않았습니다',
    'not-advertised': 'Mac 앱 업데이트가 필요하거나, 이 Mac에서 워크룸을 켠 기기가 없습니다',
    'mac-unavailable': '지금은 이 Mac의 워크룸에 연결할 수 없습니다. 잠시 후 다시 여세요',
    unreachable: '같은 Wi‑Fi에서 이 Mac을 찾지 못했습니다. Mac과 같은 Wi‑Fi에 있는지 확인하세요',
    // Cross-device approval (2026-12-17).
    'peer-not-enrolled': '이 기기는 아직 다른 기기 승인을 준비하지 않았습니다. 「다른 기기 승인 준비」를 한 번 눌러 주세요',
    'peer-unavailable': '지금 이 Mac에서 승인할 수 있는 다른 기기가 없습니다. Mac의 「다른 기기에서 생체 인증 승인」에서 승인 기기를 지정하세요',
    'peer-expired': '90초 안에 다른 기기에서 승인하지 않아 열지 않았습니다. 다시 요청하거나 이 기기의 생체 인증으로 여세요',
    'peer-cancelled': '다른 기기 승인 요청을 취소했습니다',
    'peer-unsupported': '이 Mac의 아젠투지는 다른 기기 승인을 아직 지원하지 않습니다. Mac 앱을 업데이트하세요',
  };
  return Object.prototype.hasOwnProperty.call(texts, reason) ? texts[reason]! : 'Mac의 워크룸을 열지 못했습니다. 잠시 후 다시 여세요';
}

/** Cross-device approval on the Screen workroom card (2026-12-17, docs/claude/screen-workroom.md 「다른 기기에서 승인」). */
export const SCREEN_WORKROOM_PEER_TEXT = Object.freeze({
  /** Shown when this phone holds a possession key the Mac bound and the Mac reports a designated approver. */
  openButton: '다른 기기에서 승인',
  /** The one local Face ID that binds this phone's possession key; offered while the Mac has approvers and the phone none. */
  enrollButton: '다른 기기 승인 준비',
  enrollHint: '한 번만 이 기기에서 생체 인증을 하면, 다음부터는 Mac 소유자가 지정한 다른 기기의 Face ID·Touch ID로도 이 워크룸을 열 수 있습니다',
  enrolled: '준비했습니다. 이제 「다른 기기에서 승인」으로 열 수 있습니다',
  waiting: '승인 기기에서 요청을 확인하고 생체 인증으로 승인하세요. 90초 안에 승인하지 않으면 요청이 사라집니다',
  cancel: '승인 요청 취소',
});

/**
 * The https web portal workspace has no Screen Workroom bridge (2026-12-17, iPhone 17 Pro, TestFlight 4583). When the iPhone
 * app says it holds a direct Screen registration (one boolean, nothing else), the page offers the switch to the app workspace.
 */
export const SCREEN_WORKROOM_APP_WORKSPACE_TEXT = Object.freeze({
  title: '이 iPhone에 화면 제어로 등록된 Mac이 있습니다',
  button: '앱 작업 공간에서 워크룸 열기',
  detail: '화면 제어로 등록한 Mac의 워크룸은 앱 작업 공간에서 열립니다. 전환해도 이 작업 공간의 로그인·연결 정보는 지워지지 않습니다.',
  /** Only when the app could not take the tap (not in front, page still loading); a missing app workspace is the app's own alert. */
  failed: '앱이 전환 창을 띄우지 못했습니다. 앱을 화면에 둔 채 다시 누르세요. 계속 안 되면 Mac의 휴대폰 연결 QR을 「연결 설정」 › 「다른 연결 QR 스캔」으로 찍으세요.',
});
