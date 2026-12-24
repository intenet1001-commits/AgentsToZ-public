import { describe, expect, test } from 'bun:test';
import { REMOTE_CONTROL_MOBILE_JS } from '../src/remoteControlMobilePage';
import { REGISTERED_PROJECT_ACTIONS } from '../src/remoteControlCore';
import { phoneDateTime } from '../src/phoneTime';
import { communityFailureOnPhone, opsStatusText, remoteActionErrorHint, remoteControlActionConfirm, remoteControlActionDone, remoteControlActionLabel, remoteProjectStatusLabel, workroomSessionStateLabel } from '../src/remoteControlScreenText';
import { COMMUNITY_CONTROL_FAILURE_CODES, COMMUNITY_CONTROL_FALLBACK_TEXT, communityControlFailureText, communityControlSentences } from '../src/communityControlFailureText';

// The internet portal and the same-Wi-Fi QR page drew these separately and drifted (2026-10-07 audit).
describe('one set of words for both phone surfaces', () => {
  test('the complete generated LAN page script parses as JavaScript', () => {
    expect(() => new Function(REMOTE_CONTROL_MOBILE_JS)).not.toThrow();
  });
  test('the QR page embeds the exact functions the portal uses', () => {
    for (const [name, fn] of [['actionLabel', remoteControlActionLabel], ['statusLabel', remoteProjectStatusLabel],
      ['errorNextStep', remoteActionErrorHint], ['sessionStateLabel', workroomSessionStateLabel], ['opsStatusLine', opsStatusText],
      ['actionConfirm', remoteControlActionConfirm]] as const) {
      expect(REMOTE_CONTROL_MOBILE_JS).toContain(`const ${name}=${fn.toString()}`);
    }
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('ACTION_LABELS');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('ERROR_NEXT_STEPS');
  });

  test('the embedded functions run on their own — no module scope', () => {
    for (const fn of [remoteControlActionLabel, remoteProjectStatusLabel, remoteActionErrorHint, workroomSessionStateLabel, opsStatusText,
      remoteControlActionConfirm, remoteControlActionDone, communityFailureOnPhone]) {
      const isolated = new Function(`return (${fn.toString()})`)();
      expect(typeof isolated).toBe('function');
    }
    const label = new Function(`return (${remoteControlActionLabel.toString()})`)();
    expect(label('orca.open')).toBe('Orca localhost');
    expect(label('git.merge')).toBe('기본 브랜치에 Merge');
  });

  test('the portal lists the files a dirty-tree refusal names, like the QR page', () => {
    const portal = require('node:fs').readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8') as string;
    expect(portal).toContain('value instanceof RemoteControlRelayRequestError ? value.changedPaths.slice(0, 12) : []');
    expect(portal).toContain('data-testid="remote-alert-paths"');
  });

  test('what used to differ now reads the same everywhere', () => {
    expect(remoteProjectStatusLabel({ status: 'unknown', port: 5173 })).toBe('포트 5173 · 상태 확인 필요');
    expect(remoteProjectStatusLabel({ kind: 'worktree' })).toBe('워크트리 · 포트 없음');
    expect(workroomSessionStateLabel({ state: 'running' })).toBe('실행 중');
    expect(workroomSessionStateLabel({ state: 'exited', exitCode: 0 })).toBe('종료 0');
    expect(workroomSessionStateLabel({ state: 'exited' })).toBe('종료');
    // A closed session (세션 종료 / app shutdown: SIGTERM 143, SIGHUP 129, SIGINT 130) is 「닫힘」, not 「종료 143」 (iPhone 13 QA, 2026-12-20).
    for (const exitCode of [129, 130, 143]) expect(workroomSessionStateLabel({ state: 'exited', exitCode })).toBe('닫힘');
    expect(workroomSessionStateLabel({ state: 'exited', exitCode: 137 })).toBe('종료 137');
    expect(opsStatusText({ state: 'mystery', pendingCount: 2 })).toBe('상태 확인 필요 · 저장 후보 2개');
    expect(remoteActionErrorHint('GIT_WORKTREE_DIRTY')).toContain('Commit');
    expect(remoteActionErrorHint('SOMETHING_ELSE')).toBeNull();
    expect(remoteControlActionLabel('unknown.action')).toBe('unknown.action');
  });
});

// Production audit 2026-10-16: confirms and notices were built by appending words to the button label —
// 「Finder 기능을 실행할까요?」, 「Pull 요청을 완료했습니다.」 (a GitHub pull request?), 「+ 표준 Git 워크트리 기능을 실행할까요?」,
// and on an English-region iPhone the OPS line read 「마지막 저장 10/16/2026, 2:04:05 PM」 inside a Korean sentence.
describe('a sentence per action, one date format', () => {
  test('every action a project card can offer has its own question and outcome', () => {
    for (const action of [...REGISTERED_PROJECT_ACTIONS, 'ops.status', 'ops.memory.pending', 'ops.open']) {
      const question = remoteControlActionConfirm(action);
      const done = remoteControlActionDone(action);
      expect(question).not.toContain('기능을 실행');
      expect(question).not.toContain(action);
      expect(question.endsWith('?')).toBe(true);
      expect(done).not.toContain('요청을 완료');
      expect(done).not.toContain(action);
      expect(question).not.toMatch(/^\+/);
    }
    expect(remoteControlActionConfirm('folder.open')).toContain('Finder에서');
    expect(remoteControlActionConfirm('git.pull')).toContain('(git pull)');
    expect(remoteControlActionDone('git.pull')).toContain('(git pull)');
    expect(remoteControlActionDone('folder.open')).toBe('Mac의 Finder에서 폴더를 열었습니다.');
    // An app the Mac only asks to open is not said to have opened.
    expect(remoteControlActionDone('app.codex')).toContain('요청했습니다');
    expect(remoteControlActionDone('app.hermes')).toContain('요청했습니다');
    // Unknown actions still say something true.
    expect(remoteControlActionConfirm('mystery.action')).toBe('「mystery.action」 동작을 실행할까요?');
    expect(remoteControlActionLabel('ops.open')).not.toContain('AgentsToZ OPS');
  });

  test('the QR page asks the same question, and names OPS the way the glossary does', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('actionConfirm(action)');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('" \uae30\ub2a5\uc744 \uc2e4\ud589\ud560\uae4c\uc694?"');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain(' 기능을 실행할까요?');
    expect(REMOTE_CONTROL_MOBILE_JS).not.toContain('"AgentsToZ OPS"');
  });

  test('new and recent Codex requests stay distinct without asserting an unreported creation result', () => {
    expect(remoteControlActionLabel('codex.thread.start')).toContain('새 대화 요청');
    expect(remoteControlActionLabel('app.codex')).toContain('최근 Codex 대화 다시 열기');
    const notice = remoteControlActionDone('codex.thread.start');
    expect(notice).toContain('이전에 결과를 확인하지 못한 요청을 복구했을 수');
    expect(notice).toContain('Mac의 Codex 프로젝트에서 확인');
    expect(notice).not.toContain('새 대화를 만들었습니다');
    expect(remoteControlActionDone('app.codex')).toContain('최근 대화 열기');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('이전 요청의 결과가 확인되지 않았다면 그 요청을 먼저 복구할 수 있습니다.');
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('Mac의 AgentsToZ를 최신으로 유지');
  });

  test('the OPS line uses the phone date format, whatever the device region', () => {
    const iso = '2026-10-16T05:04:05.000Z';
    const line = opsStatusText({ state: 'ready', pendingCount: 2, lastSavedAt: iso });
    expect(line.endsWith(`마지막 저장 ${phoneDateTime(iso)}`)).toBe(true);
    expect(line).not.toMatch(/AM|PM|오전|오후|:05$/);
    // The embedded copy gives the same line.
    const isolated = new Function(`return (${opsStatusText.toString()})`)();
    expect(isolated({ state: 'ready', pendingCount: 2, lastSavedAt: iso })).toBe(line);
    expect(opsStatusText({ state: 'ready', pendingCount: 0, lastSavedAt: 'not a date' })).toBe('운영기억 연결됨 · 저장 후보 0개');
  });

  // UX audit 2026-10-25: a local-only Mac read 「운영기억 연결됨」 like a shared one. The DTO already carried backend
  // and syncState; only this line ignored them. No DTO key is added.
  test('the OPS line says whether the memory is this Mac only or shared', () => {
    expect(opsStatusText({ state: 'ready', backend: 'app-data', syncState: 'not-configured', pendingCount: 1 })).toBe('운영기억 준비됨 · 이 Mac 전용 · 저장 후보 1개');
    expect(opsStatusText({ state: 'ready', backend: 'control-folder', syncState: 'current', pendingCount: 0 })).toBe('운영기억 연결됨 · 다른 Mac과 공유 · 저장 후보 0개');
    expect(opsStatusText({ state: 'ready', backend: 'control-folder', syncState: 'needs-attention', pendingCount: 0 })).toBe('운영기억 연결됨 · 동기화 확인 필요 · 저장 후보 0개');
    expect(opsStatusText({ state: 'ready', backend: 'control-folder', syncState: null, pendingCount: 0 })).toBe('운영기억 연결됨 · 저장 후보 0개');
    // Scope is only claimed for a ready memory.
    expect(opsStatusText({ state: 'needs-attention', backend: 'app-data', syncState: 'current', pendingCount: 0 })).toBe('연결 확인 필요 · 저장 후보 0개');
    expect(opsStatusText({ state: 'unconfigured', backend: null, syncState: null, pendingCount: 0 })).toBe('아젠투지 준비 필요 · 저장 후보 0개');
    const isolated = new Function(`return (${opsStatusText.toString()})`)();
    expect(isolated({ state: 'ready', backend: 'app-data', pendingCount: 1 })).toBe('운영기억 준비됨 · 이 Mac 전용 · 저장 후보 1개');
  });
});

// Review of the 2026-10-16 copy fixes: the same-Wi‑Fi QR page still built its outcome by appending 「 완료」 to the
// button label (「Pull 완료」, 「Mac의 Codex 앱에서 열기 완료」 for an app it only asked to open), and its session
// expiry and error-log times followed the device region (「최대 Oct 16, 2026, 02:04 PM까지」 inside Korean text).
// handleActionResult and recordError are lifted out of the shipped page and run against stubs.
describe('the QR page says what happened the way the portal does', () => {
  const lift = (from: string, to: string) => {
    const start = REMOTE_CONTROL_MOBILE_JS.indexOf(from);
    const end = REMOTE_CONTROL_MOBILE_JS.indexOf(to, start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return REMOTE_CONTROL_MOBILE_JS.slice(start, end);
  };
  // The embedded copies are checked to be these exact functions (above and below), so the source is used directly.

  function actionResult(action: string, message: Record<string, unknown>, state: {unlocked: boolean; cleared?: boolean} = { unlocked: false }) {
    const notices: string[] = [];
    const run = new Function('notices', 'action', 'message', 'state', `
      const actionLabel = ${remoteControlActionLabel.toString()}, opsStatusLine = ${opsStatusText.toString()};
      // What the page has under this name — nothing before the fix, so the lifted code shows what it really does.
      const actionDone = ${REMOTE_CONTROL_MOBILE_JS.includes('const actionDone=') ? remoteControlActionDone.toString() : 'undefined'};
      let lastActionName = actionLabel(action) || action, lastActionCode = action, lastRequestedPage = null;
      let inFlight = true, pendingActionId = 'request-current';
      let currentCodexNewIntent = { actionId: 'request-current' }, currentCodexControlId = 'control', codexAcknowledgingReview = false;
      let projects = [], nextProjectPage = null, totalProjectCount = 0, workspaceRootsRequested = true, currentProjectCreateIntent = null;
      const opsStatus = { textContent: '' }, RATE_LIMIT_RETRY_MS = 11000;
      const element = () => ({ replaceChildren() {}, append() {}, add() {}, value: '', hidden: false, textContent: '' });
      const document = { querySelector: element, createElement: element };
      function setBusy(value) { state.unlocked = !value; } function renderProjects() {} function updateProject() {} function recordError() { notices.push('error'); }
      function terminalReady() {} function showWorkspaceTab() {} function scheduleEnumerationRetry() {}
      function sendCodexFollowup(action, id) { notices.push('followup:' + action + ':' + id); return true; }
      function codexNewIntentStore() { return {complete() { state.cleared = true; }}; }
      function projectIntentStore() { return { complete() {} }; } function setTimeout() {} function sendAction() {}
      function notify(text) { notices.push(text); }
      ${lift('function handleActionResult(message) {', '/**\n * Resume an enumeration')}
      handleActionResult(message);
    `);
    run(notices, action, { type: 'action.result', actionId: 'request-current', ok: true, ...message }, state);
    return notices;
  }

  test('the QR page embeds the portal\'s outcome sentence', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(`const actionDone=${remoteControlActionDone.toString()}`);
  });

  test('a delayed reply cannot unlock or claim success for a newer request', () => {
    const state = { unlocked: false };
    expect(actionResult('codex.thread.start', { actionId: 'request-previous', project: null }, state)).toEqual([]);
    expect(state.unlocked).toBe(false);
    expect(actionResult('codex.thread.start', { actionId: 'request-current', project: null }, state)[0])
      .toBe('followup:codex.thread.ack.v2:request-current');
    expect(state.unlocked).toBe(true);
  });

  test('only an authenticated not-sent result clears the matching pending request', () => {
    const cancelled = {unlocked: false, cleared: false};
    actionResult('codex.thread.start', {ok: false, error: {code: 'CODEX_NEW_CHAT_NOT_SENT', message: 'not sent'}}, cancelled);
    expect(cancelled.cleared).toBe(true);
    const unknown = {unlocked: false, cleared: false};
    actionResult('codex.thread.start', {ok: false, error: {code: 'CODEX_FIRST_TURN_FAILED', message: 'unknown'}}, unknown);
    expect(unknown.cleared).toBe(false);
    const late = {unlocked: false, cleared: false};
    actionResult('codex.thread.start', {actionId: 'request-previous', ok: false, error: {code: 'CODEX_NEW_CHAT_NOT_SENT'}}, late);
    expect(late.cleared).toBe(false);
    expect(late.unlocked).toBe(false);
  });

  test('a project action, an OPS check and the list each say a sentence, not 「<label> 완료」', () => {
    const project = { controlId: 'C'.repeat(43), name: 'p', kind: 'main', status: 'stopped', actions: [] };
    for (const action of ['git.pull', 'folder.open', 'start', 'app.codex']) {
      const [notice] = actionResult(action, { project });
      expect(notice).toBe(remoteControlActionDone(action));
      expect(notice).not.toMatch(/ 완료$/);
    }
    // An app the Mac only asks to open is not said to have opened.
    expect(actionResult('app.codex', { project })[0]).toContain('요청했습니다');
    expect(actionResult('codex.thread.start', { project })[0]).toBe('followup:codex.thread.ack.v2:request-current');
    expect(actionResult('ops.status', { ops: { state: 'ready', pendingCount: 0, lastSavedAt: null } })[0]).toBe('운영기억 상태를 확인했습니다.');
    expect(actionResult('ops.memory.pending', { opsCandidates: { candidates: [] } })[0]).toBe('운영기억 저장 후보를 확인했습니다.');
    const listed = actionResult('projects.list', { projects: [project], page: 0, nextPage: null, projectCount: 1 });
    expect(listed[0]).not.toContain('projects.list');
    expect(listed[0]).not.toMatch(/ 완료$/);
  });

  test('the QR page\'s dates are the phone format, not the device region\'s', () => {
    const items: { textContent: string }[][] = [];
    const run = new Function('items', `
      const phoneDate = ${REMOTE_CONTROL_MOBILE_JS.includes('const phoneDate=') ? phoneDateTime.toString() : 'undefined'}, errorNextStep = () => null;
      const element = () => { const node = { children: [], textContent: '', className: '', append(...c) { node.children.push(...c); }, hidden: true }; return node; };
      const errorLog = element(), errorItems = { prepend(item) { items.push(item.children); }, children: [] };
      const document = { createElement: element };
      const MAX_ERROR_ENTRIES = 20;
      ${lift('function recordError(context, error) {', '\n}\n') + '\n}'}
      recordError('Pull', { code: 'X', message: 'm' });
    `);
    run(items);
    const head = items[0]?.[0]?.textContent ?? '';
    expect(head).toBe(`${phoneDateTime(Date.now())} · Pull`);
    // The session expiry (「최대 … 까지」) uses it too: nothing on the page follows the device region any more.
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(`const phoneDate=${phoneDateTime.toString()}`);
    expect(REMOTE_CONTROL_MOBILE_JS).not.toMatch(/toLocale(?:Time|Date)?String\(undefined/);
  });
});

// M1 (2026-11-05): the phone gets a community refusal only as the Mac's sentence (terminal.result carries no code), and
// the Mac says 「이 기기」 for itself — on a phone that read as the phone. 3호's 「에이전트 통신」 approval was the case.
describe('a community refusal is said from the phone\'s side', () => {
  const sentences = communityControlSentences();
  const names = { mac: '3호', peer: '1호' };

  test('every sentence a Mac can send has a phone sentence that names the Mac or the device', () => {
    // The codes, the three older prefix/fallback sentences, and the one wording variant (Phase 1 C7 `not-connected`).
    expect(Object.keys(sentences).length).toBe(COMMUNITY_CONTROL_FAILURE_CODES.length + 4);
    expect(Object.keys(sentences).filter(key => !COMMUNITY_CONTROL_FAILURE_CODES.includes(key)).sort())
      .toEqual(['COMMUNITY_COMPONENT_NOT_CONNECTED', 'COMMUNITY_CONTROL_FALLBACK', 'COMMUNITY_CONTROL_IDENTITY', 'COMMUNITY_CONTROL_PEER']);
    for (const [code, list] of Object.entries(sentences)) for (const message of list) {
      const said = communityFailureOnPhone(message, names, sentences);
      expect(said, code).not.toBe(message);
      expect(said, code).not.toContain('이 기기');
      expect(said, code).toMatch(/연결한 Mac\(3호\)|상대 기기\(1호\)/);
      expect(said, code).not.toMatch(/기기을|기기과|Mac\(3호\)가|Mac\(3호\)를/);
      // Cloudflare is named only when the Mac really failed to reach the relay (the unclassified fallback no longer blames it).
      expect(said.includes('Cloudflare'), code).toBe(code === 'COMMUNITY_RELAY_UNREACHABLE');
    }
  });

  test('the gate, the device and the next step are in one sentence; approval is a 관리 기기\'s', () => {
    const agent = communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED', 'agent')!, names, sentences);
    expect(agent).toBe('연결한 Mac(3호)에 「에이전트 통신」 기능이 승인되지 않았습니다. 그 Mac의 AgentsToZ Viewer 「커뮤니티 기기 등록·승인」에서 「에이전트 통신」을 요청하고 관리 기기에서 승인하세요.');
    expect(communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED', 'teams')!, names, sentences)).toContain('「Teams 작업」을 요청하고');
    expect(communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_PEER_UNAVAILABLE', 'agent')!, names, sentences))
      .toBe('상대 기기(1호)가 커뮤니티 등록을 마치지 않았거나 「에이전트 통신」이 승인되지 않았습니다. 상대 기기(1호)의 「커뮤니티 기기 등록·승인」을 확인하세요.');
    expect(communityFailureOnPhone(communityControlFailureText('COMMUNITY_RELAY_UNREACHABLE')!, names, sentences))
      .toBe('연결한 Mac(3호)이 커뮤니티 중계(Cloudflare)에 연결하지 못했습니다. 그 Mac의 네트워크를 확인한 뒤 다시 보내세요.');
    expect(communityFailureOnPhone(COMMUNITY_CONTROL_FALLBACK_TEXT, names, sentences)).toBe('연결한 Mac(3호)의 커뮤니티 요청이 실패했습니다. 그 Mac의 커뮤니티 간편 등록 상태와 네트워크를 확인하세요.');
  });

  // Phase 1 C7: a runtime build whose Control has not connected to the person's own community. The Mac keeps the enrollment
  // code but sends this sentence; the phone names that Mac and its own helpdesk.
  test('not connected to my own community is said as that Mac\'s one helpdesk step', () => {
    const mac = communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED', 'agent', 'not-connected')!;
    expect(mac).toBe('이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.');
    expect(sentences.COMMUNITY_COMPONENT_NOT_CONNECTED).toEqual([mac]);
    expect(communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED', 'teams', 'not-connected')).toBe(mac);
    expect(communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED')).not.toBe(mac);
    expect(communityFailureOnPhone(mac, names, sentences))
      .toBe('연결한 Mac(3호)은 아직 내 커뮤니티에 연결되지 않았습니다. 그 Mac의 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.');
    expect(communityFailureOnPhone(mac, {}, sentences))
      .toBe('연결한 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 그 Mac의 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하면 켜집니다.');
    // Today's enrollment sentence is still said as before.
    expect(communityFailureOnPhone(communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED')!, names, sentences)).toContain('커뮤니티 간편 등록을 마치지 않았습니다');
  });

  // 2026-11-06 on 3호: Control's local off is undone only by a new owner-reviewed revision, never a Control toggle
  // (native/computer-use CommunityControlService.disable), so neither surface may send the person to Control for it.
  test('a local off points to a new registration and approval, not to a toggle in Control', () => {
    const mac = communityControlFailureText('COMMUNITY_COMPONENT_LOCAL_OFF')!;
    expect(mac).toBe('이 기기에서 커뮤니티 연결이 꺼졌습니다. 다시 켜려면 AgentsToZ Viewer의 「커뮤니티 기기 등록·승인」에서 등록을 다시 요청하고 관리 기기에서 승인하세요.');
    expect(communityFailureOnPhone(mac, names, sentences))
      .toBe('연결한 Mac(3호)에서 커뮤니티 연결이 꺼졌습니다. 다시 켜려면 그 Mac의 AgentsToZ Viewer 「커뮤니티 기기 등록·승인」에서 등록을 다시 요청하고 관리 기기에서 승인하세요.');
    for (const said of [mac, communityFailureOnPhone(mac, names, sentences)]) expect(said).not.toContain('Control에서');
  });

  test('anything else, including the phone\'s own 「이 기기」, is left exactly as it came', () => {
    for (const message of [
      'Mac의 외부 인터넷 QR 원격제어에서 이 기기에 아젠투지 총괄(OPS) 프로젝트를 허용하세요.',
      '이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다. Mac에서 범위를 허용하세요.',
      '등록한 기기에 다시 연결하세요.',
      `${communityControlFailureText('COMMUNITY_RELAY_UNREACHABLE')} `,
      '',
    ]) expect(communityFailureOnPhone(message, names, sentences)).toBe(message);
    expect(communityFailureOnPhone('x', names, {})).toBe('x');
  });

  test('a missing or odd name still reads; a name cannot break the sentence', () => {
    const refusal = communityControlFailureText('COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED')!;
    expect(communityFailureOnPhone(refusal, {}, sentences)).toStartWith('연결한 Mac이 커뮤니티 간편 등록을 마치지 않았습니다.');
    const odd = communityFailureOnPhone(refusal, { mac: '작업실)\n가짜(' + 'x'.repeat(80) }, sentences);
    expect(odd).toStartWith('연결한 Mac(작업실 가짜 ');
    expect(odd).not.toContain('\n');
    expect(odd.slice(0, odd.indexOf('이 커뮤니티')).length).toBeLessThanOrEqual('연결한 Mac()'.length + 40);
  });

  test('the QR page embeds the same function and the Mac\'s sentences; the portal uses it on every community path', () => {
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(`const communityFailureText=${communityFailureOnPhone.toString()}`);
    expect(REMOTE_CONTROL_MOBILE_JS).toContain(`const MAC_COMMUNITY_SENTENCES=${JSON.stringify(sentences)}`);
    expect(REMOTE_CONTROL_MOBILE_JS).toContain('terminalError.textContent=communityFailureText(error.message,');
    const read = (path: string) => require('node:fs').readFileSync(new URL(path, import.meta.url), 'utf8') as string;
    const portal = read('../src/remote-control-portal-main.tsx'), panel = read('../src/RemoteCommunityPanel.tsx');
    expect(portal).toContain('{phoneCommunityText(communityProjectsError,status.hostName,communityDeviceLabel(communityDevice.name))}');
    for (const transport of ['deviceTerminalTransport', 'deviceWorkroomTransport']) {
      const start = portal.indexOf(`const ${transport}=useCallback(`);
      const end = portal.indexOf('\n  },[', start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      expect(portal.slice(start, end)).toContain('throw phoneCommunityError(error,hostNameRef.current,peer);');
    }
    expect(portal).toContain('hostName={status.hostName}/>');
    expect(panel).toContain('{communityFailureOnPhone(error,{mac:hostName},MAC_COMMUNITY_SENTENCES)}');
    // The Mac keeps one copy of each sentence: the older prefix rules read the shared constants, not literals.
    const host = read('../src/agentDialogueHost.ts');
    expect(host).toContain("code.includes('IDENTITY_')?COMMUNITY_CONTROL_IDENTITY_TEXT");
    expect(host).not.toContain("'이 기기의 커뮤니티 등록과 AgentsToZ 프로필을 확인하세요.'");
  });
});
