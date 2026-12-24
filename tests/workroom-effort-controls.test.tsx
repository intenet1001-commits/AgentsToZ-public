/**
 * 「에포트 자동」 on screen (w16 Build B): the option next to bypass, the receipt next to the model/effort the CLI shows, and the
 * reader that asks the Mac. Nothing is shown before the Mac has answered, and nothing ever again after an older Mac refused.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {GUIDE_CONTENT} from '../src/guide/guideContent';
import {WorkroomEffortAdvice, WorkroomEffortBadge, WorkroomEffortOption, createWorkroomEffortReader, createWorkroomEffortRequest, type WorkroomEffortState, placeWorkroomSettingsPanel} from '../src/WorkroomEffortControls';
import {WORKROOM_EFFORT_ELSEWHERE, workroomEffortView, type WorkroomEffortView} from '../src/workroomEffortView';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {DesktopEffortBlockedChip, LaunchEffortControls, desktopEffortBlockOf, requestLaunchEffortRaise} from '../src/LaunchEffortControls';
import {APP_LANGUAGES, t, type Lang} from '../src/i18n';

const state = (over: Partial<WorkroomEffortState>): WorkroomEffortState => ({supported: true, auto: true, session: null, sessionId: null, busy: false, error: '', ...over});
// The platform is pinned to macOS unless a test asks for Windows: Bun reports the host's navigator.platform.
const option = (s: WorkroomEffortState, extra: Partial<React.ComponentProps<typeof WorkroomEffortOption>> = {}) =>
  renderToStaticMarkup(<WorkroomEffortOption state={s} onChange={() => {}} remote={false} windows={false} {...extra}/>);

test('before this Mac answers the menu says it is loading, and a failed read offers a retry — never an empty menu (ux-b, 2026-12-01)', () => {
  const loading=option(state({supported: null, auto: null}));
  expect(loading).toContain('data-testid="workroom-effort-loading"');expect(loading).toContain('불러오는 중');
  expect(loading).not.toContain('workroom-effort-mode');
  const failed=option(state({supported: null, auto: null, loadFailed: true}));
  expect(failed).toContain('data-testid="workroom-effort-load-failed"');expect(failed).toContain('다시 시도');
  // A Mac that does not know the setting says so in words instead of an empty container.
  const unsupported=option(state({supported: false, auto: null}));
  expect(unsupported).toContain('data-testid="workroom-effort-unsupported"');expect(unsupported).not.toContain('workroom-effort-mode');
});

test('global Workroom preference offers auto by default, recommendations and off with honest scope', () => {
  const html=option(state({}));
  expect(html).toContain('data-testid="workroom-effort-mode"');expect(html).toContain('data-help-key="workroom-effort-auto"');
  expect(html).toContain('value="auto" selected=""');
  for(const text of ['자동선택 (기본)','추천제공','미선택','낮음·보통·높음','후속 요청','연동된 외부 CLI','현재 세션에만','Codex · Claude Code · Hermes'])expect(html).toContain(text);
  expect(option(state({auto:false,mode:'recommend'}))).toContain('실제 강도는 직접 선택');
  expect(option(state({auto:false,mode:'off'}))).toContain('value="off" selected=""');
  expect(option(state({busy:true}))).toContain('disabled=""');expect(option(state({error:'저장 실패'}))).toContain('저장 실패');
  expect(option(state({}),{remote:true,deviceName:'아젠투지 1호'})).toContain('아젠투지 1호의 프로젝트 워크룸에 적용됩니다(Mac이면 연동된 외부 CLI에도');
});

// Real-device QA 2026-11-10 (L6): the notice said 「자동 ON … 자동 OFF를 선택하세요」 beside a picker whose choices are
// 자동선택·추천제공·미선택 — it named options the person could not find. It speaks the picker's own words.
test('the Workroom notice and the manual-level receipt name the picker’s choices, not ON/OFF', () => {
  for (const mode of ['auto', 'recommend', 'off'] as const) {
    const html = option(state({auto: mode === 'auto', mode}));
    expect(html).not.toMatch(/\b(ON|OFF)\b/);
    expect(html).toContain('자동선택은 수동 선택 후에도');
    expect(html).toContain('강도를 고정하려면 미선택을 고르세요');
  }
  const manual = renderToStaticMarkup(<WorkroomEffortBadge session={{agent: 'claude', manual: true, level: 'high', origin: 'launch'}}/>);
  expect(manual).toContain('자동선택이면 다음 요청에서');
  expect(manual).not.toMatch(/\b(ON|OFF)\b/);
});

test('a panel driving another community Mac shows that Mac’s setting read-only', () => {
  const html = option(state({auto: false}), {readOnly: WORKROOM_EFFORT_ELSEWHERE});
  expect(html).toContain('data-testid="workroom-effort-auto-readonly"');
  expect(html).toContain('에포트 미선택');
  expect(html).toContain(WORKROOM_EFFORT_ELSEWHERE);
  expect(html).not.toContain('type="checkbox"');
});

test('the receipt: badge and advice, both nothing without a decision', () => {
  const session = {agent: 'claude' as const, tier: 'high' as const, reason: 'concurrency' as const, level: 'high' as const, origin: 'launch' as const, manual: false};
  const badge = renderToStaticMarkup(<WorkroomEffortBadge session={session}/>);
  expect(badge).toContain('data-testid="workroom-effort-badge"');
  expect(badge).toContain('data-help-key="workroom-effort-badge"');
  expect(badge).toContain('에포트 자동 · 높음 (동시성)');
  expect(badge).toContain('data-effort-level="high"');
  expect(renderToStaticMarkup(<WorkroomEffortBadge session={null}/>)).toBe('');
  expect(renderToStaticMarkup(<WorkroomEffortBadge session={{agent: 'claude', manual: false}}/>)).toBe('');
  const advice = renderToStaticMarkup(<WorkroomEffortAdvice session={{...session, tier: 'medium', reason: 'standard', level: 'medium', advice: {tier: 'high', reason: 'design-review'}}}/>);
  expect(advice).toContain('data-testid="workroom-effort-advice"');
  expect(advice).toContain('이번 요청은 높음이 맞아 보입니다 (설계·리뷰) · 지금 보통 · 바꾸려면 「에포트 변경」');
  expect(renderToStaticMarkup(<WorkroomEffortAdvice session={session}/>)).toBe('');
});

test('both help keys have guide entries', () => {
  expect(GUIDE_CONTENT['workroom-effort-auto']?.title).toBe('워크룸 에포트 조정');
  expect(GUIDE_CONTENT['workroom-effort-badge']?.title).toBeTruthy();
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('extended local read negotiates max, older strict hosts fall back once, and writes never retry', async () => {
  const record = {sessionId:'session-1234',agent:'claude' as const,manual:false,level:'max' as const,origin:'launch' as const};
  const calls: unknown[] = [];
  let old = false;
  const request = createWorkroomEffortRequest(async raw => {
    const parsed = normalizeMobileWorkspaceRequest(raw);
    calls.push(parsed.workspace);
    if (old && parsed.workspace.effortExtended) throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
    return normalizeMobileWorkspaceResult({kind:'workspace',action:'workroom.effort',effort:workroomEffortView(true,record,'auto',parsed.workspace.effortExtended === true)});
  }, true);
  const input = {targetId:'project-1234',sessionId:'session-1234'};
  expect((await request(input)).session?.level).toBe('max');
  expect(calls).toHaveLength(1);
  old = true;
  expect((await request(input)).session?.level).toBeUndefined();
  expect(calls).toHaveLength(3);
  expect((calls[1] as {effortExtended?:boolean}).effortExtended).toBe(true);
  expect((calls[2] as {effortExtended?:boolean}).effortExtended).toBeUndefined();
  await request(input);
  expect(calls).toHaveLength(4);
  const failedWrites: unknown[] = [];
  const write = createWorkroomEffortRequest(async raw => {failedWrites.push(raw); throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');}, true);
  await expect(write({...input,mode:'off'})).rejects.toThrow();
  expect(failedWrites).toHaveLength(1);
  const legacy = workroomEffortView(true,record,'auto');
  expect(legacy.session?.level).toBeUndefined();
});
test('effortExtended: the strict normalizer takes only `true`, only on workroom.effort, and a reply carries no new key', () => {
  const request = (workspace: Record<string, unknown>) => ({operation: 'workspace', requestId: 'request-1234', targetId: 'project-1234', workspace});
  // Accepted with or without a session, for a read or a change, and kept as sent.
  for (const workspace of [{action: 'workroom.effort', effortModes: true, effortExtended: true},
    {action: 'workroom.effort', effortModes: true, effortExtended: true, sessionId: 'session-1234'},
    {action: 'workroom.effort', effortModes: true, effortExtended: true, mode: 'off'}])
    expect(normalizeMobileWorkspaceRequest(request(workspace)).workspace.effortExtended).toBe(true);
  expect(normalizeMobileWorkspaceRequest(request({action: 'workroom.effort', effortModes: true})).workspace.effortExtended).toBeUndefined();
  // Anything but `true`, or on any other action, is the same refusal an older host gives (so the reader's one fallback applies).
  for (const value of [false, 'true', 1, null, {}])
    expect(() => normalizeMobileWorkspaceRequest(request({action: 'workroom.effort', effortModes: true, effortExtended: value}))).toThrow('모바일 작업 요청 형식이 올바르지 않습니다.');
  for (const action of ['workroom.status', 'memory.status', 'workroom.save'])
    expect(() => normalizeMobileWorkspaceRequest(request({action, sessionId: 'session-1234', effortExtended: true}))).toThrow('모바일 작업 요청 형식이 올바르지 않습니다.');
  // The reply keeps its three keys; a pinned max survives only the negotiated reader, and an unknown session key is refused.
  const record = {sessionId: 'session-1234', agent: 'codex' as const, manual: false, level: 'ultra' as const, origin: 'launch' as const};
  expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: 'workroom.effort', effort: workroomEffortView(true, record, 'auto', true)}).effort?.session?.level).toBe('ultra');
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'workroom.effort', effort: {auto: true}, effortExtended: true})).toThrow();
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'workroom.effort', effort: {auto: true, session: {agent: 'codex', manual: false, pinned: 'max'}}})).toThrow();
  for (const level of ['xhigh', 'max', 'ultra'] as const) expect(workroomEffortView(true, {...record, level}, 'auto').session?.level).toBeUndefined();
});

test('a phone never asks for extended levels: only the Mac\'s own panel does, and a phone request carries no new key', async () => {
  const sent: unknown[] = [];
  const phone = createWorkroomEffortRequest(async raw => { sent.push(normalizeMobileWorkspaceRequest(raw).workspace); return normalizeMobileWorkspaceResult({kind: 'workspace', action: 'workroom.effort', effort: {auto: true}}); }, false);
  await phone({targetId: 'project-1234', sessionId: 'session-1234'});
  await phone({targetId: 'project-1234', mode: 'recommend'});
  expect(sent.every(workspace => !Object.hasOwn(workspace as object, 'effortExtended'))).toBe(true);
  // The panel asks for extended levels only when it is not a remote surface (src/AiTerminalPanel.tsx).
  const panel = await Bun.file(new URL('../src/AiTerminalPanel.tsx', import.meta.url)).text();
  expect(panel).toMatch(/useWorkroomEffort\(\{[^}]*extended:!remote\}\)/);
});

test('a mobile Workroom reads the local session change receipt and falls back only for a read',async()=>{
  const evidence={previousModel:'Sonnet 5.5',previousEffort:'medium',model:'Opus 5.5',effort:'high' as const,
    appliesFrom:'next-request' as const,verification:'cli-screen' as const,nextRequestWritten:true as const};
  const record={sessionId:'session-1234',agent:'claude' as const,manual:false};
  const calls:boolean[]=[];
  let legacy=false;
  const read=createWorkroomEffortRequest(async raw=>{
    const {workspace}=normalizeMobileWorkspaceRequest(raw);
    calls.push(!!workspace.effortTransition);
    if(legacy&&workspace.effortTransition)throw Error('모바일 작업 요청 형식이 올바르지 않습니다.');
    return normalizeMobileWorkspaceResult({kind:'workspace',action:'workroom.effort',
      effort:workroomEffortView(true,record,'auto',false,workspace.effortTransition?evidence:undefined)});
  },false,true);
  const input={targetId:'project-1234',sessionId:'session-1234'};
  expect((await read(input)).session?.transition).toEqual(evidence);
  legacy=true;
  expect((await read(input)).session?.transition).toBeUndefined();
  await read({...input,mode:'off'});
  expect(calls).toEqual([true,true,false,false]);
  expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'request-1234',...input,workspace:{action:'workroom.effort',mode:'off',effortModes:true,effortTransition:true}})).toThrow();
});
type ReaderInput = Parameters<Parameters<typeof createWorkroomEffortReader>[0]>[0];
function reader(answer: (input: ReaderInput) => Promise<WorkroomEffortView>, options: {readOnly?: boolean} = {}) {
  const calls: ReaderInput[] = [];
  const states: WorkroomEffortState[] = [];
  const r = createWorkroomEffortReader(input => { calls.push(input); return answer(input); }, s => states.push(s), options);
  return {r, calls, states};
}

test('the reader asks once at a time, folds overlapping asks into one more, and ignores an answer for a target it left', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const {r, calls} = reader(async input => { await gate; return {auto: true, session: input.sessionId ? {agent: 'claude', level: 'high', tier: 'high', reason: 'security', manual: false} : undefined}; });
  r.point({targetId: 'target-a', sessionId: 'session-a'});
  void r.read(); void r.read(); void r.read();
  expect(calls.length).toBe(1);
  r.point({targetId: 'target-b'});
  release(); await flush(); await flush();
  // The first answer belonged to session-a: its record is not shown for target-b, but the Mac's setting is.
  expect(r.state().auto).toBe(true);
  expect(calls.length).toBe(2);
  expect(calls[1]).toEqual({effortModes:true,targetId: 'target-b'});
  await flush();
  expect(r.state().session).toBeNull();
});

test('the record says which session it belongs to', async () => {
  const {r} = reader(async input => ({auto: true, ...(input.sessionId ? {session: {agent: 'codex' as const, manual: false, skipped: 'model-unknown' as const}} : {})}));
  r.point({targetId: 'target-a', sessionId: 'session-a'});
  await r.read();
  expect(r.state()).toMatchObject({sessionId: 'session-a', session: {agent: 'codex', skipped: 'model-unknown'}});
  r.point({targetId: 'target-a', sessionId: 'session-b'});
  expect(r.state()).toMatchObject({sessionId: null, session: null});
  r.point({targetId: 'target-a'});
  await r.read();
  expect(r.state()).toMatchObject({sessionId: null, session: null, auto: true});
});

test('an older Mac’s refusal hides everything for good — no retry loop; a network failure is not that', async () => {
  let mode: 'old' | 'down' = 'down';
  const {r, calls} = reader(async () => { throw new Error(mode === 'old' ? '모바일 작업 요청 형식이 올바르지 않습니다.' : 'Load failed'); });
  r.point({targetId: 'target-a'});
  await r.read();
  expect(r.state().supported).toBeNull();
  mode = 'old';
  await r.read();
  expect(r.state().supported).toBe(false);
  await r.read(); await r.read();
  expect(calls.length).toBe(2);
  await r.set(false);
  expect(calls.length).toBe(2);
});

test('a change is sent once, only after the Mac answered, and its failure says so without losing the shown value', async () => {
  let fail = false, auto = true;
  const {r, calls} = reader(async input => { if (input.set !== undefined) { if (fail) throw new Error('저장하지 못했습니다.'); auto = input.set; } return {auto}; });
  r.point({targetId: 'target-a'});
  await r.set(false);
  expect(calls.length).toBe(0); // not before the first answer
  await r.read();
  await Promise.all([r.set(false), r.set(false)]);
  expect(calls.filter(c => c.set !== undefined)).toEqual([{effortModes:true,targetId: 'target-a', set: false}]);
  expect(r.state()).toMatchObject({auto: false, busy: false, error: ''});
  fail = true;
  await r.set(true);
  expect(r.state()).toMatchObject({auto: false, busy: false, error: '저장하지 못했습니다.'});
});

test('a read-only reader never sends a change', async () => {
  const {r, calls} = reader(async () => ({auto: true}), {readOnly: true});
  r.point({targetId: 'target-a'});
  await r.read();
  await r.set(false);
  expect(calls).toEqual([{effortModes:true,targetId: 'target-a'}]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return {promise, resolve};
}

test('a read begun before a setting change cannot restore the old checkbox value', async () => {
  const oldRead = deferred<WorkroomEffortView>();
  let reads = 0;
  const {r} = reader(async input => input.set !== undefined ? {auto: input.set} : ++reads === 1 ? {auto: true} : oldRead.promise);
  r.point({targetId: 'target-a'});
  await r.read();
  const pending = r.read();
  await r.set(false);
  expect(r.state().auto).toBe(false);
  oldRead.resolve({auto: true});
  await pending;
  expect(r.state().auto).toBe(false);
});

test('replacing the Mac reader retires its pending response and queued refreshes', async () => {
  const oldRead = deferred<WorkroomEffortView>();
  const {r, calls, states} = reader(() => oldRead.promise);
  r.point({targetId: 'target-a', sessionId: 'session-a'});
  const pending = r.read();
  void r.read();
  r.dispose();
  const published = states.length;
  oldRead.resolve({auto: true, session: {agent: 'claude', level: 'high', manual: false}});
  await pending;
  await r.set(false);
  expect(states.length).toBe(published);
  expect(calls).toHaveLength(1);
});

const launch = (windows: boolean, lang: Lang = 'ko') =>
  renderToStaticMarkup(<LaunchEffortControls lang={lang} windows={windows} request={async () => 'auto'} requestDesktop={async () => 'auto'}/>);
const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

test('Run Tools presents the same three choices with platform-specific coverage', () => {
  const mac = launch(false), win = launch(true);
  for (const page of [mac,win]){
    for(const id of ['launch-effort-toggle','launch-effort-recommend','launch-effort-off','desktop-effort-auto','desktop-effort-recommend','desktop-effort-off'])
      expect(page).toContain(`data-testid="${id}"`);
    expect(page).toContain('<details');
  }
  // Review 2026-12-13 #7: the help says this Mac reads the request that just ended in those apps, and keeps no text.
  expect(mac).toContain('방금 끝난 요청을 직접 읽어(글은 저장하지 않음) 다음 요청의 에포트를');
  expect(mac).toContain('Claude 백그라운드(--bg)·Herdr·agy는 추천만');
  expect(win).toContain('이 PC에서는 앱 자동 조절을 지원하지 않아');
  expect(win).not.toContain('새로 연 창에서 Enter를 누를 때');
});

test('Run Tools offers the four auto-change scopes per surface and says the model scope is the whole Mac', () => {
  for (const {id} of APP_LANGUAGES) {
    const page = launch(false, id);
    for (const testId of ['launch-effort-model','desktop-effort-model','auto-change-scope-model-help'])
      expect(page).toContain(`data-testid="${testId}"`);
    for (const key of ['off','adviceOnly','effortAutoDefault','scopeModelEffort','scopeModelEffortDefault','scopeModelWholeMac'] as const)
      expect(page).toContain(html(t(id, key)));
    // The former separate 「모델 자동」 block is folded into the scopes (the component stays for the Workroom menu).
    expect(page).not.toContain('data-testid="model-auto-controls"');
    for (const key of ['scopeModelEffort','scopeModelWholeMac','scopeOtherSurfaceConfirm','scopeConfirmChange','scopeUnreadable'] as const)
      if (id !== 'ko') expect(t(id, key)).not.toBe(t('ko', key));
  }
  expect(t('ko','scopeModelWholeMac')).toContain('모델 범위는 이 Mac 전체');
  expect(t('ko','effortAutoDefault')).toBe('에포트만');
  expect(t('ko','scopeModelEffortDefault')).toBe('모델+에포트 · 기본');
  expect(t('ko','scopeModelEffort')).toBe('모델+에포트');
  expect(t('ko','scopeOtherSurfaceConfirm',{surfaces:'외부 앱 에포트',scope:'모델+에포트'})).toBe('모델 범위는 이 Mac 전체라서 외부 앱 에포트도 「모델+에포트」로 바뀝니다.');
});

test('every language carries the same platform split for the effort help', () => {
  for (const {id} of APP_LANGUAGES) {
    const mac = launch(false, id), win = launch(true, id);
    for (const key of ['effortCoverageDetails','effortAutoDefault','adviceOnly'] as const) {
      expect(mac).toContain(html(t(id, key)));
      expect(win).toContain(html(t(id, key)));
    }
    for (const [macKey, winKey] of [['effortWorkroomHelp', 'effortWorkroomHelpWindows'], ['effortMacHelp', 'effortWindowsHelp'], ['effortRemoteMacHelp', 'effortRemoteWindowsHelp'], ['desktopEffortHelp', 'desktopEffortHelpWindows']] as const) {
      expect(mac).toContain(html(t(id, macKey)));
      expect(mac).not.toContain(html(t(id, winKey)));
      expect(win).toContain(html(t(id, winKey)));
      expect(win).not.toContain(html(t(id, macKey)));
    }
  }
});

test('the Workroom setting on Windows names this PC and does not claim the external-CLI wrapper', () => {
  const win = option(state({}), {windows: true});
  expect(win).toContain('이 PC의 프로젝트 워크룸에 적용됩니다');
  expect(win).toContain('이 PC의 외부 CLI에는 아직 적용되지 않습니다');
  expect(win).toContain('작성칸 요청마다의 조절은 아직 확인 전입니다');
  expect(win).not.toContain('이 Mac');
  expect(win).not.toContain('연동된 외부 CLI');
  expect(option(state({}))).toContain('이 Mac의 프로젝트 워크룸과 연동된 외부 CLI');
  // Another device's sheet names that device whatever this one is. A phone does not learn the host's platform (no new
  // wire key), so it says both cases instead of claiming the macOS external-CLI wrapper for a Windows host.
  const remote = option(state({}), {remote: true, deviceName: '아젠투지 1호', windows: true});
  expect(remote).toContain('아젠투지 1호의 프로젝트 워크룸에 적용됩니다(Mac이면 연동된 외부 CLI에도 적용되고, Windows PC는 워크룸만)');
  expect(option(state({}), {remote: true})).toContain('연결한 기기의 프로젝트 워크룸에 적용됩니다');
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12) ────────────────────────────────────────────────
const optionWithRaise = (s: WorkroomEffortState, extra: Partial<React.ComponentProps<typeof WorkroomEffortOption>> = {}) => option(s, {onRaiseChange: () => {}, ...extra});

test('「더 올리기」: a checkbox under the mode, on by default, enabled in 자동선택 and 추천제공, in every language', () => {
  const on = optionWithRaise(state({raise: {mode: 'on'}}));
  expect(on).toContain('data-testid="workroom-effort-raise"');
  expect(on).toContain('data-help-key="workroom-effort-raise"');
  expect(on).toMatch(/<input[^>]*type="checkbox"[^>]*data-testid="workroom-effort-raise"[^>]*checked=""/);
  expect(on).not.toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*disabled/);
  expect(on).toContain(html("어려운 작업은 '높음'보다 더 올리기"));
  expect(on).toContain(html("켜 두면 어려운 작업은 '높음'보다 높은 xhigh·max까지 올립니다(사용량이 더 듭니다). 이 Mac의 워크룸 대화에만, 모델이 그 강도를 지원한다고 확인될 때만 적용됩니다. 꺼 두면 '높음'까지만 올립니다."));
  // It sits after the mode choice.
  expect(on.indexOf('data-testid="workroom-effort-mode"')).toBeLessThan(on.indexOf('data-testid="workroom-effort-raise"'));
  // The help text is tied to the box for a screen reader.
  const describedBy = /data-testid="workroom-effort-raise"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*data-testid="workroom-effort-raise"/.exec(on);
  expect(on).toContain(`id="${describedBy?.[1] ?? describedBy?.[2]}"`);
  const off = optionWithRaise(state({raise: {mode: 'off'}}));
  expect(off).not.toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*checked/);
  expect(optionWithRaise(state({auto: false, mode: 'recommend', raise: {mode: 'on'}}))).not.toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*disabled/);
  // 미선택 decides nothing, so there is nothing to raise; a write in progress also disables it. The choice stays visible.
  expect(optionWithRaise(state({auto: false, mode: 'off', raise: {mode: 'on'}}))).toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*disabled=""/);
  expect(optionWithRaise(state({busy: true, raise: {mode: 'on'}}))).toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*disabled=""/);
  for (const {id} of APP_LANGUAGES) {
    const page = optionWithRaise(state({raise: {mode: 'off', unreadable: true}}), {lang: id});
    for (const key of ['effortRaiseLabel', 'effortRaiseHelp', 'effortRaiseUnreadable'] as const) {
      expect(page).toContain(html(t(id, key)));
      expect(t(id, key).length).toBeGreaterThan(8);
      if (id !== 'ko') expect(t(id, key)).not.toBe(t('ko', key));
    }
    // The help says what turning it ON does, in every language (review 2026-12-12): the two levels by name, that it
    // costs more usage, and that it is the Workroom only — the same checkbox sits on the Run Tools row that also
    // covers external CLI windows, which never go above high.
    expect(t(id, 'effortRaiseHelp')).toContain('xhigh');
    expect(t(id, 'effortRaiseHelp')).toContain('max');
    expect(t(id, 'effortRaiseHelp')).toMatch(/워크룸|Workroom|ワークルーム|工作室/);
    expect(t(id, 'effortRaiseHelp')).toMatch(/사용량|usage|使用量|用量|uso|quota|Nutzungslimit/);
  }
  expect(t('ko', 'effortRaiseLabel')).toBe("어려운 작업은 '높음'보다 더 올리기");
  expect(t('ko', 'effortRaiseHelp')).toBe("켜 두면 어려운 작업은 '높음'보다 높은 xhigh·max까지 올립니다(사용량이 더 듭니다). 이 Mac의 워크룸 대화에만, 모델이 그 강도를 지원한다고 확인될 때만 적용됩니다. 꺼 두면 '높음'까지만 올립니다.");
  expect(GUIDE_CONTENT['workroom-effort-raise']?.title).toBe("어려운 작업은 '높음'보다 더 올리기");
});

test('「더 올리기」: nothing is shown for a Mac that did not answer it, on a read-only panel, or before the Mac answered; an unreadable file is said', () => {
  expect(optionWithRaise(state({}))).not.toContain('workroom-effort-raise');
  expect(optionWithRaise(state({raise: null}))).not.toContain('workroom-effort-raise');
  expect(option(state({raise: {mode: 'on'}}))).not.toContain('workroom-effort-raise');           // no way to change it: not shown
  expect(optionWithRaise(state({raise: {mode: 'on'}}), {readOnly: WORKROOM_EFFORT_ELSEWHERE})).not.toContain('workroom-effort-raise');
  expect(optionWithRaise(state({supported: null, auto: null, raise: {mode: 'on'}}))).not.toContain('workroom-effort-raise');
  expect(optionWithRaise(state({supported: false, auto: null, raise: {mode: 'on'}}))).not.toContain('workroom-effort-raise');
  const unreadable = optionWithRaise(state({raise: {mode: 'off', unreadable: true}}));
  expect(unreadable).toContain('data-testid="workroom-effort-raise-unreadable"');
  expect(unreadable).toContain('읽기 실패');
  expect(unreadable).not.toMatch(/<input[^>]*data-testid="workroom-effort-raise"[^>]*checked/);
  expect(optionWithRaise(state({raise: {mode: 'off'}}))).not.toContain('workroom-effort-raise-unreadable');
  // A menu without the option is, tag for tag, the menu before it existed apart from the one clause in the auto hint.
  expect(option(state({})).replace('(아래 「더 올리기」를 켜 두면 어려운 작업은 그보다 높게)', '')).not.toContain('더 올리기');
});

test('「더 올리기」: the receipt names the raised level and reasons, and says in its tooltip why a request stayed at high', () => {
  const raisedBadge = renderToStaticMarkup(<WorkroomEffortBadge session={{agent: 'claude', mode: 'auto', manual: false, tier: 'high', reason: 'security', level: 'xhigh', origin: 'launch',
    raise: {reasons: ['security', 'design-review'], level: 'xhigh', applied: true}}}/>);
  expect(raisedBadge).toContain('에포트 자동 · xhigh (보안·권한+설계·리뷰)');
  expect(raisedBadge).toContain('data-effort-level="xhigh"');
  expect(raisedBadge).not.toContain('data-effort-raise-held');
  const held = renderToStaticMarkup(<WorkroomEffortBadge session={{agent: 'claude', mode: 'auto', manual: false, tier: 'high', reason: 'security', level: 'high', origin: 'launch',
    raise: {reasons: ['security', 'design-review'], held: 'thinking-unknown'}}}/>);
  expect(held).toContain('에포트 자동 · 높음 (보안·권한)');
  expect(held).toContain('data-effort-raise-held="thinking-unknown"');
  expect(held).toContain(html("'높음'까지만 적용했습니다"));
  const plain = renderToStaticMarkup(<WorkroomEffortBadge session={{agent: 'claude', mode: 'auto', manual: false, tier: 'high', reason: 'security', level: 'high', origin: 'launch'}}/>);
  expect(plain).not.toContain('까지만 적용');
  // A phone has no hover: the same reason is also a line of its own under the footer (CSS shows it on touch screens only).
  const heldSession = {agent: 'claude' as const, mode: 'auto' as const, manual: false, tier: 'high' as const, reason: 'security' as const, level: 'high' as const, origin: 'runtime' as const,
    raise: {reasons: ['security' as const], held: 'cli-refused' as const}};
  const line = renderToStaticMarkup(<WorkroomEffortAdvice session={heldSession}/>);
  expect(line).toContain('data-testid="workroom-effort-raise-held"');
  expect(line).toContain('workroom-effort-raise-held');
  expect(line).toContain(html("CLI가 '높음'보다 높은 강도를 받지 않아"));
  // Advice, when there is any, is the one line shown; a session that was raised or wanted nothing more has none.
  expect(renderToStaticMarkup(<WorkroomEffortAdvice session={{...heldSession, seen: 'medium', advice: {tier: 'high', reason: 'security'}}}/>)).not.toContain('workroom-effort-raise-held');
  expect(renderToStaticMarkup(<WorkroomEffortAdvice session={{...heldSession, raise: {reasons: ['security'], level: 'xhigh', applied: true}}}/>)).toBe('');
  const css = readFileSync(new URL('../src/AiTerminalPanel.css', import.meta.url), 'utf8');
  expect(css).toMatch(/p\.workroom-effort-raise-held\s*\{\s*display:none;/);
  expect(css).toMatch(/@media \(max-width:640px\), \(pointer:coarse\) \{[^}]*p\.workroom-effort-raise-held\s*\{\s*display:block;/);
});

/** A Mac as the client sees it: the strict request normalizer, a host that may predate each opt-in, the strict result normalizer. */
function mac(options: {knows?: {raise?: boolean; transition?: boolean; extended?: boolean}; offers?: boolean} = {}) {
  const knows = {raise: true, transition: true, extended: true, ...options.knows};
  const sent: Record<string, unknown>[] = [];
  const saved = {mode: 'auto' as 'auto' | 'recommend' | 'off', raise: 'on' as 'on' | 'off'};
  const transport = async (raw: unknown) => {
    const {workspace} = normalizeMobileWorkspaceRequest(raw);
    sent.push({...workspace});
    if (workspace.effortRaise && !knows.raise || workspace.effortTransition && !knows.transition || workspace.effortExtended && !knows.extended) throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
    if (workspace.mode) saved.mode = workspace.mode;
    if (workspace.raise) saved.raise = workspace.raise;
    const record = workspace.sessionId ? {sessionId: workspace.sessionId, agent: 'claude' as const, manual: false, tier: 'high' as const, reason: 'security' as const, level: 'xhigh' as const, origin: 'launch' as const} : undefined;
    const raise = workspace.effortRaise && options.offers !== false ? {setting: {mode: saved.raise}, ...(record ? {session: {want: 'xhigh' as const, reasons: ['security' as const], level: 'xhigh' as const}} : {})} : undefined;
    return normalizeMobileWorkspaceResult({kind: 'workspace', action: 'workroom.effort', effort: workroomEffortView(saved.mode === 'auto', record, saved.mode, workspace.effortExtended === true, undefined, raise)});
  };
  return {transport, sent, saved};
}
const SESSION = {targetId: 'project-1234', sessionId: 'session-1234'};

test('「더 올리기」: the flag rides reads and the option’s own write — a mode write is the very bytes it was', async () => {
  const m = mac();
  const request = createWorkroomEffortRequest(m.transport, true, true, true);
  const read = await request(SESSION);
  expect(m.sent[0]).toEqual({action: 'workroom.effort', effortModes: true, effortExtended: true, effortTransition: true, sessionId: 'session-1234', effortRaise: true});
  expect(read.raise).toEqual({mode: 'on'});
  expect(read.session?.raise).toEqual({reasons: ['security'], level: 'xhigh', applied: true});
  await request({...SESSION, mode: 'recommend'});
  await request({targetId: 'project-1234', set: false});
  // Exactly what a client built before the option sends for the same writes.
  const before = mac(), old = createWorkroomEffortRequest(before.transport, true, true);
  await old({...SESSION, mode: 'recommend'});
  await old({targetId: 'project-1234', set: false});
  expect(m.sent.slice(1)).toEqual(before.sent);
  expect(JSON.stringify(m.sent.slice(1))).toBe(JSON.stringify(before.sent));
  for (const write of m.sent.slice(1)) { expect(write).not.toHaveProperty('effortRaise'); expect(write).not.toHaveProperty('raise'); }
  // The option's write: the flag and the value, no transition, never a mode beside it.
  const changed = await request({...SESSION, raise: 'off'});
  expect(m.sent.at(-1)).toEqual({action: 'workroom.effort', effortModes: true, effortExtended: true, sessionId: 'session-1234', effortRaise: true, raise: 'off'});
  expect(changed.raise).toEqual({mode: 'off'});
  expect(m.saved).toEqual({mode: 'recommend', raise: 'off'});
  // A client that never opts in sends what it always sent, for reads too.
  const legacy = mac(), plain = createWorkroomEffortRequest(legacy.transport, false);
  await plain(SESSION);
  expect(legacy.sent).toEqual([{action: 'workroom.effort', effortModes: true, sessionId: 'session-1234'}]);
});

test('「더 올리기」: an older Mac refuses the flag on a read — it is dropped first, once, and the rest of the negotiation is unchanged', async () => {
  // A Mac one release back: knows transitions and the wider enum, not the option.
  const recent = mac({knows: {raise: false}}), request = createWorkroomEffortRequest(recent.transport, true, true, true);
  const view = await request(SESSION);
  expect(view.raise).toBeUndefined();
  expect(view.session?.level).toBe('xhigh');
  expect(recent.sent.map(w => [!!w.effortRaise, !!w.effortTransition, !!w.effortExtended])).toEqual([[true, true, true], [false, true, true]]);
  await request(SESSION);
  expect(recent.sent).toHaveLength(3);                       // remembered: no second probe
  expect(recent.sent[2]).not.toHaveProperty('effortRaise');
  // The control is gone, so there is nothing to write; a write is never sent to find out.
  await expect(request({...SESSION, raise: 'off'})).rejects.toThrow('업데이트');
  expect(recent.sent).toHaveLength(3);
  // The oldest Mac that still knows the action: every newer part is dropped in turn, newest first.
  const oldest = mac({knows: {raise: false, transition: false, extended: false}}), ask = createWorkroomEffortRequest(oldest.transport, true, true, true);
  expect((await ask(SESSION)).session?.level).toBeUndefined();
  expect(oldest.sent.map(w => [!!w.effortRaise, !!w.effortTransition, !!w.effortExtended])).toEqual([[true, true, true], [false, true, true], [false, false, true], [false, false, false]]);
  // A mode write to that Mac still goes out once, as before.
  await ask({...SESSION, mode: 'off'});
  expect(oldest.sent).toHaveLength(5);
  expect(oldest.sent[4]).toEqual({action: 'workroom.effort', effortModes: true, mode: 'off', sessionId: 'session-1234'});
});

test('「더 올리기」: its write is sent once and never retried, whatever the Mac answers', async () => {
  const attempts: unknown[] = [];
  let fail: Error | null = null;
  const m = mac();
  const request = createWorkroomEffortRequest(async raw => { const {workspace} = normalizeMobileWorkspaceRequest(raw); if (workspace.raise && fail) { attempts.push(workspace); throw fail; } return m.transport(raw); }, true, true, true);
  await request(SESSION);
  for (const error of [new Error('모바일 작업 요청 형식이 올바르지 않습니다.'), new Error('Load failed'), new Error('「더 올리기」 설정을 저장하지 못했습니다.')]) {
    fail = error; attempts.length = 0;
    await expect(request({...SESSION, raise: 'off'})).rejects.toThrow(error.message);
    expect(attempts).toHaveLength(1);
  }
  expect(m.saved.raise).toBe('on');
});

test('「더 올리기」: the reader shows the Mac’s answer, keeps it across a mode change, and hides the control when the Mac does not offer it', async () => {
  const m = mac();
  const {r, states} = reader(createWorkroomEffortRequest(m.transport, true, true, true));
  const last = () => states.at(-1)!;
  r.point(SESSION);
  await r.read();
  expect(last()).toMatchObject({supported: true, mode: 'auto', raise: {mode: 'on'}, session: {raise: {level: 'xhigh', applied: true}}});
  // A mode write's answer says nothing about the option (the flag was not sent): what is shown stays.
  await r.set('recommend');
  expect(last()).toMatchObject({mode: 'recommend', raise: {mode: 'on'}, busy: false});
  await r.setRaise('off');
  expect(last()).toMatchObject({mode: 'recommend', raise: {mode: 'off'}, busy: false, error: ''});
  expect(m.saved).toEqual({mode: 'recommend', raise: 'off'});
  // One change at a time, each sent once.
  const before = m.sent.length;
  void r.setRaise('on'); void r.setRaise('off'); void r.set('auto');
  await flush(); await flush();
  expect(m.sent.length - before).toBe(1);
  expect(m.saved.raise).toBe('on');
  // A host that answers the flag without the option (no store): the control is not shown, and no write is sent.
  const none = mac({offers: false}), hidden = reader(createWorkroomEffortRequest(none.transport, true, true, true));
  hidden.r.point(SESSION);
  await hidden.r.read();
  expect(hidden.states.at(-1)).toMatchObject({supported: true, raise: null});
  await hidden.r.setRaise('off');
  expect(none.sent).toHaveLength(1);
  // An older Mac: the mode keeps working, the control is hidden.
  const old = mac({knows: {raise: false}}), older = reader(createWorkroomEffortRequest(old.transport, true, true, true));
  older.r.point(SESSION);
  await older.r.read();
  expect(older.states.at(-1)).toMatchObject({supported: true, mode: 'auto', raise: null});
  await older.r.setRaise('off');
  expect(old.sent.every(w => w.raise === undefined)).toBe(true);
  // A read-only reader (another community Mac's panel) never sends it.
  const elsewhere = mac(), readOnly = reader(createWorkroomEffortRequest(elsewhere.transport, true, true, true), {readOnly: true});
  readOnly.r.point(SESSION);
  await readOnly.r.read();
  await readOnly.r.setRaise('off');
  expect(elsewhere.sent.every(w => w.raise === undefined)).toBe(true);
  expect(elsewhere.saved.raise).toBe('on');
});

test('「더 올리기」: a failed write says so, keeps the shown value and the mode above it', async () => {
  const m = mac();
  let fail: Error | null = null;
  const {r, states} = reader(createWorkroomEffortRequest(async raw => { if (fail && normalizeMobileWorkspaceRequest(raw).workspace.raise) throw fail; return m.transport(raw); }, true, true, true));
  r.point(SESSION);
  await r.read();
  fail = new Error('「더 올리기」 설정을 저장하지 못했습니다. Mac에서 저장 공간과 앱 데이터 접근 권한을 확인한 뒤 다시 시도하세요.');
  await r.setRaise('off');
  expect(states.at(-1)).toMatchObject({supported: true, mode: 'auto', raise: {mode: 'on'}, busy: false});
  expect(states.at(-1)!.error).toContain('저장하지 못했습니다');
  // A Mac that stopped accepting the flag between the read and the write: only this control goes away.
  fail = new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
  await r.setRaise('off');
  expect(states.at(-1)).toMatchObject({supported: true, mode: 'auto', raise: null});
  expect(m.saved.raise).toBe('on');
});

test('「더 올리기」: the panel passes the option’s change handler and the app language, and both surfaces ask with the flag', async () => {
  const panel = await Bun.file(new URL('../src/AiTerminalPanel.tsx', import.meta.url)).text();
  expect(panel).toMatch(/<WorkroomEffortOption [^>]*onRaiseChange=\{effort\.setRaise\}[^>]*lang=\{appLang\}/);
  const controls = await Bun.file(new URL('../src/WorkroomEffortControls.tsx', import.meta.url)).text();
  expect(controls).toContain('createWorkroomEffortRequest(transport, extended, true, true)');
});

test('「더 올리기」 in Run Tools: the same checkbox under the CLI surface, in every language, only when this host offers it', () => {
  // A static render shows the surface before any answer: no checkbox yet, and none under the desktop surface ever.
  for (const {id} of APP_LANGUAGES) {
    const page = renderToStaticMarkup(<LaunchEffortControls lang={id} windows={false} request={async () => 'auto'} requestDesktop={async () => 'auto'} requestRaise={async () => ({mode: 'on', unreadable: false})}/>);
    expect(page).not.toContain('launch-effort-raise');
  }
  expect(typeof requestLaunchEffortRaise).toBe('function');
});

// Effort coverage audit slice 1 (2026-12-12): desktop effort auto on but unable to act gets a chip on the desktop row that
// says what stopped and the one thing to do — 「quit and reopen」 when the Main link closed, not 「check Control」.
test('the desktop row reads why auto cannot act, and the chip says it in every language', () => {
  const on = {automatic: {enabled: true}};
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'supported', control: 'unavailable', access: 'on', restartRequired: true, blocked: 'restart-required'}})).toBe('restart-required');
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'supported', control: 'unavailable', access: 'on', restartRequired: false, blocked: 'control-unavailable'}})).toBe('control-unavailable');
  // An older host without `blocked` is read from its readiness fields.
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'supported', control: 'available', access: 'off'}})).toBe('access-off');
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'supported', control: 'available', access: 'on'}, setting: {stops: 'unreadable'}})).toBe('stops-unreadable');
  // Off, recommend (the switch is off then), ready, or an unsupported device: no chip.
  expect(desktopEffortBlockOf({automatic: {enabled: false}, readiness: {restartRequired: true, blocked: 'restart-required'}})).toBeUndefined();
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'supported', control: 'available', access: 'on', restartRequired: false, helper: 'ready'}})).toBeUndefined();
  expect(desktopEffortBlockOf({...on, readiness: {platform: 'unsupported', control: 'unavailable', access: 'off', blocked: 'unsupported'}})).toBeUndefined();
  expect(desktopEffortBlockOf(null)).toBeUndefined();
  for (const {id} of APP_LANGUAGES) {
    for (const [blocked, chip, help] of [['restart-required', 'desktopEffortBlockedRestart', 'desktopEffortBlockedRestartHelp'], ['control-unavailable', 'desktopEffortBlockedControl', 'desktopEffortBlockedControlHelp'],
      ['access-off', 'desktopEffortBlockedAccess', 'desktopEffortBlockedAccessHelp'], ['stops-unreadable', 'desktopEffortBlockedStops', 'desktopEffortBlockedStopsHelp']] as const) {
      const page = renderToStaticMarkup(<DesktopEffortBlockedChip lang={id} blocked={blocked}/>);
      expect(page).toContain('data-testid="desktop-effort-blocked-chip"');
      expect(page).toContain(html(t(id, chip)));expect(page).toContain(html(t(id, help)));
      if (id !== 'ko') {expect(t(id, chip)).not.toBe(t('ko', chip));expect(t(id, help)).not.toBe(t('ko', help));}
    }
    expect(t(id, 'desktopEffortBlockedRestartHelp')).toContain('⌘Q');
  }
  // The chip uses the warning token, never a colour literal.
  const source = readFileSync(new URL('../src/LaunchEffortControls.tsx', import.meta.url), 'utf8');
  expect(source.slice(source.indexOf('export function DesktopEffortBlockedChip'), source.indexOf('export const requestDesktopEffort'))).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

// iPhone 13 (2026-12-12): the session list's 워크룸 설정 covered the device chips and 「모든 프로젝트」, and a popover clamped
// to 16px sat under the notch in landscape.
describe('워크룸 설정 panel placement', () => {
  const none = {top: 0, right: 0, bottom: 0, left: 0};
  test('a popover stays 16px inside the safe area on every side', () => {
    const landscape = placeWorkroomSettingsPanel({summary: {left: 20, bottom: 60}, header: null, panelHeight: 300,
      viewport: {width: 844, height: 390}, insets: {top: 0, right: 47, bottom: 21, left: 47}});
    expect(landscape.left).toBe(63);
    expect(landscape.left + landscape.width).toBeLessThanOrEqual(844 - 47 - 16);
    expect(landscape.top + landscape.height).toBeLessThanOrEqual(390 - 21 - 16);
    const right = placeWorkroomSettingsPanel({summary: {left: 800, bottom: 60}, header: null, panelHeight: 200,
      viewport: {width: 844, height: 390}, insets: {top: 0, right: 47, bottom: 21, left: 47}});
    expect(right.left + right.width).toBe(844 - 47 - 16);
    expect(placeWorkroomSettingsPanel({summary: {left: 200, bottom: 60}, header: null, panelHeight: 200, viewport: {width: 390, height: 844}, insets: none}))
      .toEqual({left: 16, top: 66, width: 358, height: 200});
  });
  test('reserve: the panel spans the header row and starts under it, never above the summary', () => {
    const spot = placeWorkroomSettingsPanel({summary: {left: 230, bottom: 120}, header: {left: 18, width: 354}, panelHeight: 180,
      viewport: {width: 390, height: 844}, insets: none});
    expect(spot).toEqual({left: 18, top: 126, width: 354, height: 180});
    // A header wider than the safe area is cut to it.
    const wide = placeWorkroomSettingsPanel({summary: {left: 600, bottom: 80}, header: {left: 0, width: 844}, panelHeight: 180,
      viewport: {width: 844, height: 390}, insets: {top: 0, right: 47, bottom: 21, left: 47}});
    expect(wide.left).toBe(63);
    expect(wide.left + wide.width).toBe(844 - 47 - 16);
  });
});
