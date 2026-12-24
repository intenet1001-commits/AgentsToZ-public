import {expect,test} from 'bun:test';
import {desktopEffortHelperLine,desktopEffortSummary} from '../src/DesktopEffortPanel';

// The 「앱 에포트 자동 조절」 screen: one status line, one switch, one next step (2026-11-06).
test('the status line and next step follow the switch and say when a connection stopped',()=>{
  expect(desktopEffortSummary(null)).toEqual({line:'확인 중…',next:''});
  expect(desktopEffortSummary({automatic:{enabled:false,revision:0}}).line).toBe('꺼짐');
  expect(desktopEffortSummary({automatic:{enabled:false,revision:0}}).next).toContain('켜면(기본값)');
  // Review 2026-12-13 #7: turning it on also lets this Mac read the requests that ended in those apps (no text kept).
  expect(desktopEffortSummary({automatic:{enabled:false,revision:0}}).next).toContain('방금 끝난 요청을 직접 읽었을 때(글은 저장하지 않음)');
  expect(desktopEffortSummary({automatic:{enabled:true,revision:1},policies:[]}).line).toBe('켜짐 · 아직 요청한 AI 없음');
  const working=desktopEffortSummary({automatic:{enabled:true,revision:1},policies:[{connectionId:'a',enabled:true,bundleId:'com.openai.codex',conversation:'x',last:{phase:'verification',requested:'medium',state:'screen-observed'}}]});
  expect(working).toMatchObject({line:'켜짐 · AI 연결 1개가 사용 중',last:'최근: Codex · 검증 · 보통 · 화면에서 확인함'});
  const manual=desktopEffortSummary({automatic:{enabled:true,revision:1},policies:[{connectionId:'a',enabled:false,bundleId:'com.openai.codex',conversation:'x',stopReason:'manual-change'}]});
  expect(manual.line).toBe('켜짐 · 대화 1개가 멈춤');expect(manual.next).toContain('끄고 다시 켜세요');
  const unknown=desktopEffortSummary({automatic:{enabled:true,revision:1},policies:[{connectionId:'a',enabled:false,bundleId:'com.openai.codex',conversation:'x',stopReason:'unknown',last:{phase:'planning',requested:'high',state:'unknown'}}]});
  expect(unknown.line).toBe('켜짐 · AI 연결 1개가 멈춤');expect(unknown.next).toContain('결과를 모릅니다');
  // A passing stop (another conversation, a busy composer) is not the person's to fix: the next phase restarts it.
  expect(desktopEffortSummary({automatic:{enabled:true,revision:1},policies:[{connectionId:'a',enabled:false,bundleId:'com.openai.codex',conversation:'x',stopReason:'input-in-use'}]}).line).toBe('켜짐 · AI 연결 1개가 사용 중');
});

// 2026-11-14: on by default, and on is not the same as working — the line names the first missing precondition.
test('the line says what is missing, an unreadable file, a stopped conversation after its connection ended, and an expired input',()=>{
  const ready={platform:'supported',control:'available',access:'on',grantedConnections:1} as const;
  const on=(extra:object={})=>({automatic:{enabled:true,revision:0},readiness:ready,policies:[],...extra});
  expect(desktopEffortSummary(on({readiness:{...ready,platform:'unsupported'}})).line).toBe('켜짐 · 이 기기에서는 아직 지원하지 않음');
  expect(desktopEffortSummary(on({readiness:{...ready,platform:'unsupported'}})).next).toContain('워크룸');
  expect(desktopEffortSummary(on({readiness:{...ready,control:'unavailable'}})).line).toBe('켜짐 · 컴퓨터 유즈 준비 안 됨');
  const off=desktopEffortSummary(on({readiness:{...ready,access:'off'}}));expect(off.line).toBe('켜짐 · 컴퓨터 유즈가 꺼져 있음');expect(off.next).toContain('컴퓨터 유즈를 켜지는 않습니다');
  expect(desktopEffortSummary({automatic:{enabled:false,revision:0},setting:{source:'unreadable'}})).toEqual({line:'꺼짐 · 설정 파일을 읽지 못함',next:'설정 파일을 읽지 못해 꺼 두었습니다. 켜면 새로 저장합니다.'});
  expect(desktopEffortSummary(on()).line).toBe('켜짐 · 아직 요청한 AI 없음');
  expect(desktopEffortSummary(on({readiness:{...ready,grantedConnections:0}})).next).toContain('앱 안의 AI는 자기 앱을 바꾸지 않고, 도우미 워크룸(다른 회사 CLI)이 대신 바꿉니다');
  const gone=desktopEffortSummary(on({stoppedTargets:[{bundleId:'com.openai.codex',conversation:'x',reason:'manual-change'}]}));
  expect(gone.line).toBe('켜짐 · 대화 1개가 멈춤');
  // The same conversation seen by a live connection and in the kept list is one conversation.
  expect(desktopEffortSummary(on({stoppedTargets:[{bundleId:'com.openai.codex',conversation:'x',reason:'manual-change'}],policies:[{connectionId:'a',enabled:false,bundleId:'com.openai.codex',conversation:'x',stopReason:'manual-change'}]})).line).toBe('켜짐 · 대화 1개가 멈춤');
  const expired=desktopEffortSummary(on({policies:[{connectionId:'a',enabled:true,bundleId:'com.openai.codex',conversation:'x',last:{phase:'planning',requested:'high',state:'changing',expired:true}}]}));
  expect(expired.line).toBe('켜짐 · AI 연결 1개가 멈춤');expect(expired.next).toContain('영수증');
  expect(desktopEffortSummary(on({policies:[{connectionId:'a',enabled:true,bundleId:'com.openai.codex',conversation:'x',last:{phase:'planning',requested:'high',state:'changing'}}]})).line).toBe('켜짐 · AI 연결 1개가 사용 중');
});

// The conversations a person changed by hand are kept in a file across restarts (2026-11-14); its state is said.
test('an unreadable stop record stops every conversation and says so; an unsaved one warns that a restart may lift it',()=>{
  const ready={platform:'supported',control:'available',access:'on',grantedConnections:1} as const;
  const on=(extra:object={})=>({automatic:{enabled:true,revision:0},readiness:ready,policies:[],...extra});
  const bad=desktopEffortSummary(on({setting:{source:'default',stops:'unreadable'}}));
  expect(bad.line).toBe('켜짐 · 멈춘 대화 기록을 읽지 못함');expect(bad.next).toContain('끄고 다시 켜면');
  // Off says off first; an unsupported device says that first.
  expect(desktopEffortSummary({automatic:{enabled:false,revision:0},setting:{source:'saved',stops:'unreadable'}}).line).toBe('꺼짐');
  expect(desktopEffortSummary(on({readiness:{...ready,platform:'unsupported'},setting:{source:'default',stops:'unreadable'}})).line).toBe('켜짐 · 이 기기에서는 아직 지원하지 않음');
  const stopped={stoppedTargets:[{bundleId:'com.openai.codex',conversation:'x',reason:'manual-change'}]};
  expect(desktopEffortSummary(on({...stopped,setting:{source:'default',stops:'unsaved'}})).next).toContain('앱을 다시 시작하면 풀릴 수 있습니다');
  expect(desktopEffortSummary(on({...stopped,setting:{source:'default',stops:'ok'}})).next).not.toContain('풀릴 수 있습니다');
});

test('the panel names the two helper Workrooms and their latest job only while effort auto can work',async()=>{
  const {desktopEffortHelperLine}=await import('../src/DesktopEffortPanel');
  const ready={platform:'supported',control:'available',access:'on',grantedConnections:0} as const;
  const helpers=[{agent:'claude',state:'running'},{agent:'codex',state:'stopped'}] as const;
  expect(desktopEffortHelperLine({automatic:{enabled:false,revision:0},helpers:[...helpers]})).toEqual({});
  const line=desktopEffortHelperLine({automatic:{enabled:true,revision:1},readiness:ready,helpers:[...helpers],
    helperJobs:[{helper:'codex',bundleId:'com.anthropic.claudefordesktop',phase:'planning',requested:'high',state:'held',reason:'target-not-front'}]});
  expect(line.helpers).toBe('앱 안의 AI 대신 바꾸는 도우미 워크룸: Claude CLI 대기 중 · Codex CLI 꺼짐(작업이 오면 시작)');
  expect(line.job).toBe('최근 도우미 작업: Claude · 계획 · 높음 · Codex CLI · 바꾸지 않음 (앱이 맨 앞에 없음)');
  // Orca 「변형 A」 holds (2026-12-05) are named, not left as a bare state.
  for(const [reason,label] of [['terminal-chat','Orca 터미널형 채팅이라 누르지 않음'],['saved-as-default','기본값으로 저장된다는 안내가 보여 멈춤']]){
    const held=desktopEffortHelperLine({automatic:{enabled:true,revision:1},readiness:ready,helpers:[...helpers],
      helperJobs:[{helper:'claude',bundleId:'com.stablyai.orca',phase:'implementation',requested:'low',state:'held',reason}]});
    expect(held.job).toEndWith(`(${label})`);
  }
  expect(desktopEffortHelperLine({automatic:{enabled:true,revision:1},readiness:{...ready,platform:'unsupported'},helpers:[...helpers]})).toEqual({});
});

// 범위 울타리 (2026-12-05): a setting nobody asked for changed — that conversation stops like a person's own change.
// Review E-4: the stop lasts a restart and only off → on lifts it. E-11/F5: it is said in its own stop's words.
test('a conversation the scope fence stopped is counted once, survives a restart, and is said in its stop\'s own words',()=>{
  const on=(extra:object={})=>({automatic:{enabled:true,revision:0},policies:[],...extra});
  const fencedBy=(cause?:'changed'|'unread'|'restored',extra:object={})=>desktopEffortSummary(on({
    stoppedTargets:[{bundleId:'com.stablyai.orca',conversation:'x',reason:'scope-changed',...(cause?{cause}:{})}],
    policies:[{connectionId:'a',enabled:false,bundleId:'com.stablyai.orca',conversation:'x',stopReason:'scope-changed'}],...extra}));
  const changed=fencedBy('changed');
  expect(changed.line).toBe('켜짐 · 대화 1개가 멈춤');
  expect(changed.next).toStartWith('설정 파일이나 Orca 설정이 예상과 다르게 바뀐 것이 보여');
  expect(changed.next).toContain('끄고 다시 켜세요');
  expect(changed.next).toContain('이 기록은 앱을 다시 시작해도 남습니다.');
  expect(changed.next).not.toContain('다시 시작하면 풀리고');
  const unread=fencedBy('unread');
  expect(unread.next).toStartWith('클릭 뒤 설정 파일이나 Orca 설정을 다시 읽지 못해(바뀌었는지는 모릅니다)');
  expect(unread.next).not.toContain('예상과 다르게');
  const restored=fencedBy('restored');
  expect(restored.next).toStartWith('앱을 다시 시작하기 전에 멈춘 대화라(이유는 남기지 않음)');
  expect(restored.next).not.toContain('예상과 다르게');
  // An older host that sends no cause: said without claiming either.
  expect(fencedBy().next).toStartWith('설정 파일이나 Orca 설정이 예상과 다르게 바뀌었거나 클릭 뒤 다시 읽지 못해');
  // A stops file that could not be saved may be lifted by a restart, and says so instead.
  const unsaved=fencedBy('changed',{setting:{source:'memory',stops:'unsaved'}});
  expect(unsaved.next).toContain('앱을 다시 시작하면 풀릴 수 있습니다');
  expect(unsaved.next).not.toContain('다시 시작해도 남습니다');
  const both=desktopEffortSummary(on({stoppedTargets:[{bundleId:'com.openai.codex',conversation:'y',reason:'manual-change'},{bundleId:'com.stablyai.orca',conversation:'x',reason:'scope-changed',cause:'changed'}],
    setting:{source:'memory',stops:'unsaved'}}));
  expect(both.line).toBe('켜짐 · 대화 2개가 멈춤');
  expect(both.next).toContain('사람이 직접 바꾼');expect(both.next).toContain('예상과 다르게 바뀐');
  expect(both.next.split('앱을 다시 시작하면 풀릴 수 있습니다').length).toBe(2);
});

test('the latest helper job stopped by the scope fence is labelled with that stop\'s own words',()=>{
  const job=(cause?:'changed'|'unread'|'restored')=>desktopEffortHelperLine({automatic:{enabled:true,revision:0},helpers:[{agent:'claude',state:'running'}],
    stoppedTargets:cause?[{bundleId:'com.stablyai.orca',conversation:'x',reason:'scope-changed',cause}]:[],
    helperJobs:[{helper:'claude',bundleId:'com.stablyai.orca',conversation:'x',phase:'handoff',requested:'low',state:'held',reason:'scope-changed'}]}).job;
  expect(job('changed')).toContain('(설정이 예상과 다르게 바뀌어 멈춤)');
  expect(job('unread')).toContain('(설정을 다시 확인하지 못해 멈춤)');
  expect(job('restored')).toContain('(앱을 다시 시작하기 전에 멈춤(이유는 남기지 않음))');
  for(const cause of ['unread','restored'] as const)expect(job(cause)).not.toContain('예상과 다르게');
  // No stop to read the cause from (an older host, or the switch was turned off since): no cause is claimed.
  expect(job()).toContain('(설정이 바뀌었거나 확인하지 못해 멈춤)');
});

// Effort coverage audit slice 1 (2026-12-12): a closed Main link is not 「check Control」 — only reopening helps — and the
// panel lists the latest refusals and holds (app, conversation, phase, what, how often), never a request's text.
test('a closed Main link says reopen, not Control; the recent list shows the ledger newest first',async()=>{
  const {desktopEffortAttentionLines}=await import('../src/DesktopEffortPanel');
  const ready={platform:'supported',control:'unavailable',access:'on',grantedConnections:0,restartRequired:true,blocked:'restart-required'} as const;
  const closed=desktopEffortSummary({automatic:{enabled:true,revision:0},readiness:ready,policies:[]});
  expect(closed.line).toBe('켜짐 · 멈춤 — 앱 다시 열기 필요');
  expect(closed.next).toContain('⌘Q로 완전히 종료한 뒤 다시 여세요');
  expect(closed.next).not.toContain('컴퓨터 유즈 허용 보기');
  // A Mac that never had Control keeps the old advice.
  expect(desktopEffortSummary({automatic:{enabled:true,revision:0},readiness:{...ready,restartRequired:false,blocked:'control-unavailable'},policies:[]}).next).toContain('Control을 확인하세요');
  const attention=[
    {code:'restart-required',source:'boundary',bundleId:'sh.paseo.desktop',conversation:'로그인 버그',phase:'planning',firstAt:1,at:1,count:3},
    {code:'target-not-front',source:'team',bundleId:'com.openai.codex',conversation:'리팩터',phase:'implementation',firstAt:2,at:2,count:1},
    {code:'community-refused',source:'community',app:'workroom',firstAt:3,at:3,count:1},
  ] as const;
  const lines=desktopEffortAttentionLines({automatic:{enabled:true,revision:0},attention:attention as any},at=>`t${at}`);
  expect(lines[0]).toBe('t3 · 다른 기기의 워크룸 · 다른 기기 작업에 적용 못 함');
  expect(lines[1]).toBe('t2 · Codex · 「리팩터」 · 구현 · 앱이 맨 앞에 없음');
  expect(lines[2]).toBe('t1 · Paseo · 「로그인 버그」 · 계획 · 앱 다시 열기 필요 ×3');
  // A row AgentsToZ started from the person's own request has no work phase: 「요청」 (review 2026-12-13 #7).
  expect(desktopEffortAttentionLines({automatic:{enabled:true,revision:0},attention:[{code:'input-in-use',source:'host',bundleId:'sh.paseo.desktop',conversation:'리뷰',phase:'implementation',firstAt:1,at:1,count:2}] as any},at=>`t${at}`))
    .toEqual(['t1 · Paseo · 「리뷰」 · 요청 · 작성 중이라 보류 ×2']);
  // Shown with the switch off too, at most six rows.
  const many=Array.from({length:9},(_,i)=>({code:'target-not-front',source:'boundary',bundleId:'com.openai.codex',conversation:'c'+i,firstAt:i,at:i,count:1}));
  const off=desktopEffortAttentionLines({automatic:{enabled:false,revision:0},attention:many as any},at=>String(at));
  expect(off).toHaveLength(6);expect(off[0]).toStartWith('8 · ');
  expect(desktopEffortAttentionLines(null)).toEqual([]);
});

test('the panel offers targeted resume rather than advising a global reset when the host supports it',()=>{
 const summary=desktopEffortSummary({automatic:{enabled:true,revision:1},stoppedTargets:[
  {bundleId:'com.openai.codex',conversation:'같은 이름',reason:'manual-change',at:1,stopId:'a'.repeat(32)},
  {bundleId:'com.stablyai.orca',conversation:'같은 이름',reason:'scope-changed',cause:'restored',at:2,stopId:'b'.repeat(32)},
 ]});
 expect(summary.line).toBe('켜짐 · 대화 2개가 멈춤');
 expect(summary.next).toContain('다시 맡길 대화만 재개');
 expect(summary.next).not.toContain('끄고 다시');
});
