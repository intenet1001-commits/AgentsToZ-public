/**
 * 「에포트 자동」 on screen (w16 Build B): one pure module turns the host's record into the badge, the advice line and the
 * options-button suffix, and checks what a Mac answers. The same strings show on the Mac (main window, pop-out) and on
 * the phone (「새 작업」 sheet, full-screen session view), so they are fixed here.
 */
import {expect, test} from 'bun:test';
import {AI_TERMINAL_REQUEST_INVALID_CODE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from '../src/aiTerminalProtocol';
import {
  WORKROOM_EFFORT_COMMUNITY_REFUSAL,
  normalizeWorkroomEffortView,
  workroomEffortAdviceText,
  workroomEffortBadgeText,
  workroomEffortOptionsSuffix,
  workroomEffortRaiseHeldText,
  workroomEffortUnsupported,
  workroomEffortView,
  type WorkroomEffortSessionView,
} from '../src/workroomEffortView';

const session = (over: Partial<WorkroomEffortSessionView>): WorkroomEffortSessionView => ({agent: 'claude', manual: false, ...over});

test('the badge says what the session was started with, and why', () => {
  const rows: [Partial<WorkroomEffortSessionView>, string | null][] = [
    [{tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch'}, '에포트 자동 · 높음 (동시성)'],
    [{tier: 'high', reason: 'security', level: 'high', origin: 'launch'}, '에포트 자동 · 높음 (보안·권한)'],
    [{tier: 'high', reason: 'migration', level: 'high', origin: 'launch'}, '에포트 자동 · 높음 (데이터 마이그레이션)'],
    [{tier: 'high', reason: 'unclear-failure', level: 'high', origin: 'launch'}, '에포트 자동 · 높음 (원인 불명 실패)'],
    [{tier: 'high', reason: 'design-review', level: 'high', origin: 'restart'}, '에포트 자동 · 높음 (설계·리뷰)'],
    [{tier: 'medium', reason: 'standard', level: 'medium', origin: 'launch'}, '에포트 자동 · 보통'],
    [{tier: 'low', reason: 'typo', level: 'low', origin: 'launch'}, '에포트 자동 · 낮음 (오타)'],
    [{tier: 'low', reason: 'wording', level: 'low', origin: 'launch'}, '에포트 자동 · 낮음 (문구)'],
    [{tier: 'low', reason: 'rename', level: 'low', origin: 'launch'}, '에포트 자동 · 낮음 (이름 바꾸기)'],
    [{tier: 'low', reason: 'translate', level: 'low', origin: 'launch'}, '에포트 자동 · 낮음 (번역)'],
    [{tier: 'low', reason: 'format', level: 'low', origin: 'launch'}, '에포트 자동 · 낮음 (서식)'],
    // The CLI clamped it: shown, not «fixed».
    [{tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch', seen: 'medium'}, '에포트 자동 · 높음 (동시성) · CLI 표시 medium'],
    [{tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch', seen: 'high'}, '에포트 자동 · 높음 (동시성)'],
    // The person took over: auto stopped for this session, whatever it started with.
    [{tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch', manual: true}, '에포트 직접 설정 · 다음 요청에서 자동 판단'],
    [{manual: true, skipped: 'manual'}, '에포트 직접 설정 · 다음 요청에서 자동 판단'],
    [{skipped: 'off'}, '에포트 미선택 · CLI 기본값'],
    [{skipped: 'no-request'}, '에포트 자동 · 첫 요청이 없어 CLI 기본값'],
    [{skipped: 'unclassified'}, '에포트 자동 · 명령으로 시작해 CLI 기본값'],
    [{agent: 'agy', skipped: 'unsupported'}, '에포트 자동 · Antigravity는 지원 안 함'],
    [{skipped: 'restricted'}, '에포트 자동 · 대직 세션은 적용 안 함'],
    [{skipped: 'history-resume'}, '에포트 자동 · 기록에서 이어 열어 CLI 기본값'],
    [{tier: 'high', reason: 'security', skipped: 'env-override'}, '에포트 자동 · CLAUDE_CODE_EFFORT_LEVEL 설정이 우선'],
    [{agent: 'codex', tier: 'high', reason: 'security', skipped: 'model-unknown'}, '에포트 자동 · 모델을 확인하지 못해 CLI 기본값'],
    // A level without a tier was pinned by the person (팀 작전 member); the Mac's mode does not apply to it.
    [{level: 'high', origin: 'launch'}, '에포트 요청 · 높음 · 적용 확인 전'],
    [{level: 'low', origin: 'restart', mode: 'off'}, '에포트 요청 · 낮음 · 적용 확인 전'],
    [{level: 'max', seen: 'high', origin: 'launch'}, '에포트 요청 · max · CLI 표시 높음'],
    [{level: 'max', seen: 'max', origin: 'launch'}, '에포트 요청 · max · CLI 표시 max'],
    [{level: 'medium', origin: 'launch', manual: true}, '에포트 직접 설정'],
    // A session with no decision at all says nothing.
    [{}, null],
  ];
  for (const [over, text] of rows) expect(workroomEffortBadgeText(session(over))).toBe(text);
  expect(workroomEffortBadgeText(undefined)).toBeNull();
});

test('advice names the level a request needs, what runs now and how this CLI changes it — nothing is typed for the person', () => {
  const advice = (agent: WorkroomEffortSessionView['agent'], over: Partial<WorkroomEffortSessionView> = {}) =>
    workroomEffortAdviceText(session({agent, tier: 'medium', reason: 'standard', level: 'medium', origin: 'launch', advice: {tier: 'high', reason: 'design-review'}, ...over}));
  expect(advice('claude')).toBe('이번 요청은 높음이 맞아 보입니다 (설계·리뷰) · 지금 보통 · 바꾸려면 「에포트 변경」');
  expect(advice('codex')).toBe('이번 요청은 높음이 맞아 보입니다 (설계·리뷰) · 지금 보통 · 바꾸려면 「모델·에포트 변경」');
  expect(advice('hermes')).toBe('이번 요청은 높음이 맞아 보입니다 (설계·리뷰) · 지금 보통 · 바꾸려면 터미널에서 /reasoning');
  // What the CLI shows wins over the launch level; a word outside the three tiers is shown as the CLI wrote it.
  expect(advice('claude', {seen: 'xhigh', advice: {tier: 'low', reason: 'typo'}})).toBe('이번 요청은 낮음이 맞아 보입니다 (오타) · 지금 xhigh · 바꾸려면 「에포트 변경」');
  expect(advice('claude', {level: undefined, tier: undefined, reason: undefined, skipped: 'no-request', advice: {tier: 'low', reason: 'standard'}}))
    .toBe('이번 요청은 낮음이 맞아 보입니다 · 바꾸려면 「에포트 변경」');
  expect(workroomEffortAdviceText(session({manual: true, advice: {tier: 'high', reason: 'security'}}))).toBeNull();
  expect(workroomEffortAdviceText(session({agent: 'agy', advice: {tier: 'high', reason: 'security'}}))).toBeNull();
  expect(workroomEffortAdviceText(session({level: 'high'}))).toBeNull();
  expect(workroomEffortAdviceText(undefined)).toBeNull();
});

test('under Auto, advice states only that Auto did not change the effort — never 「입력 대기」 nor an applied level; recommend reads as before', () => {
  // The request went at the CLI's xhigh (no idle composer within 4 s, or the CLI cannot be switched at run time).
  const sent = session({mode: 'auto', tier: 'high', reason: 'design-review', level: 'high', origin: 'launch', seen: 'xhigh', advice: {tier: 'medium', reason: 'standard'}});
  expect(workroomEffortBadgeText(sent)).toBe('에포트 자동 · 이번 요청은 변경 안 함');
  expect(workroomEffortAdviceText(sent)).toBe('에포트는 지금 xhigh 그대로입니다 · 이번 요청의 권장 보통으로 바꾸지 않았습니다 · 바꾸려면 「에포트 변경」');
  expect(workroomEffortAdviceText({...sent, runtimeStatus: 'unsupported', agent: 'codex', advice: {tier: 'high', reason: 'security'}}))
    .toBe('에포트는 지금 xhigh 그대로입니다 · 이번 요청의 권장 높음 (보안·권한)으로 바꾸지 않았습니다 · 바꾸려면 「모델·에포트 변경」');
  expect(workroomEffortAdviceText(session({mode: 'auto', skipped: 'no-request', advice: {tier: 'low', reason: 'typo'}})))
    .toBe('에포트는 지금 그대로입니다 · 이번 요청의 권장 낮음 (오타)으로 바꾸지 않았습니다 · 바꾸려면 「에포트 변경」');
  // Still changing, or refused: those keep their own words, and the advice stays a suggestion.
  expect(workroomEffortBadgeText({...sent, runtimeStatus: 'deferred'})).toBe('에포트 자동 변경 · 입력 대기');
  expect(workroomEffortBadgeText({...sent, runtimeStatus: 'unconfirmed'})).toBe('에포트 자동 변경 · 확인 필요');
  expect(workroomEffortAdviceText({...sent, runtimeStatus: 'unconfirmed'})).toBe('이번 요청은 보통이 맞아 보입니다 · 지금 xhigh · 바꾸려면 「에포트 변경」');
  // Applied: no advice, and the badge names the level Auto set.
  expect(workroomEffortBadgeText(session({mode: 'auto', tier: 'medium', reason: 'standard', level: 'medium', origin: 'runtime', seen: 'medium', runtimeStatus: 'applied'}))).toBe('에포트 자동 변경 · 보통');
  // An override that forbids the change keeps its reason in the badge.
  expect(workroomEffortBadgeText(session({mode: 'auto', tier: 'high', reason: 'security', skipped: 'env-override', advice: {tier: 'low', reason: 'typo'}}))).toBe('에포트 자동 · CLAUDE_CODE_EFFORT_LEVEL 설정이 우선');
  // Recommend and an older peer (no mode) read exactly as before.
  expect(workroomEffortAdviceText({...sent, mode: 'recommend'})).toBe('이번 요청은 보통이 맞아 보입니다 · 지금 xhigh · 바꾸려면 「에포트 변경」');
  expect(workroomEffortBadgeText({...sent, mode: 'recommend', skipped: 'recommend'})).toBe('에포트 추천제공');
  expect(workroomEffortAdviceText({...sent, mode: undefined})).toBe('이번 요청은 보통이 맞아 보입니다 · 지금 xhigh · 바꾸려면 「에포트 변경」');
  expect(workroomEffortBadgeText({...sent, mode: undefined})).toBe('에포트 자동 · 높음 (설계·리뷰) · CLI 표시 xhigh');
});

test('the options button says whether auto is on only once the Mac has answered', () => {
  expect(workroomEffortOptionsSuffix(true, true)).toBe(' · 에포트 자동');
  expect(workroomEffortOptionsSuffix(true, false)).toBe(' · 에포트 자동 꺼짐');
  expect(workroomEffortOptionsSuffix(null, null)).toBe('');
  expect(workroomEffortOptionsSuffix(false, null)).toBe('');
});

test('the wire view is strict: exactly these keys and values, nothing a phone could not render', () => {
  expect(normalizeWorkroomEffortView({auto: true})).toEqual({auto: true});
  const full = {auto: false, session: {agent: 'codex', tier: 'high', reason: 'security', level: 'high', origin: 'restart', seen: 'high', manual: false, advice: {tier: 'low', reason: 'typo'}}};
  expect(normalizeWorkroomEffortView(full)).toEqual(full as never);
  expect(normalizeWorkroomEffortView({auto: true, session: {agent: 'agy', skipped: 'unsupported', manual: false}})).toEqual({auto: true, session: {agent: 'agy', skipped: 'unsupported', manual: false}});
  const bad: unknown[] = [
    null, [], {}, {auto: 'yes'}, {auto: true, extra: 1},
    {auto: true, session: {agent: 'claude'}}, // manual is required
    {auto: true, session: {agent: 'gpt', manual: false}},
    {auto: true, session: {agent: 'claude', manual: false, tier: 'max'}},
    {auto: true, session: {agent: 'claude', manual: false, level: 'turbo'}},
    {auto: true, session: {agent: 'claude', manual: false, reason: 'because'}},
    {auto: true, session: {agent: 'claude', manual: false, skipped: 'later'}},
    {auto: true, session: {agent: 'claude', manual: false, origin: 'voice'}},
    {auto: true, session: {agent: 'claude', manual: false, seen: 'High Effort'}},
    {auto: true, session: {agent: 'claude', manual: false, seen: 'x'.repeat(17)}},
    {auto: true, session: {agent: 'claude', manual: false, advice: {tier: 'high'}}},
    {auto: true, session: {agent: 'claude', manual: false, advice: {tier: 'high', reason: 'security', at: '2026-10-16T00:00:00Z'}}},
    {auto: true, session: {agent: 'claude', manual: false, sessionId: 'session-1234'}},
    {auto: true, session: {agent: 'claude', manual: false, phraseLines: []}},
  ];
  for (const value of bad) expect(() => normalizeWorkroomEffortView(value)).toThrow();
});

test('the host view drops what stays on the Mac (session id, advice time, change-line baseline) and a seen word it cannot vouch for', () => {
  const view = workroomEffortView(true, {sessionId: 'session-1234', agent: 'claude', tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch',
    seen: 'high', manual: false, advice: {tier: 'low', reason: 'typo', at: '2026-10-16T00:00:00Z'}});
  expect(view).toEqual({auto: true, session: {agent: 'claude', tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch', seen: 'high', manual: false, advice: {tier: 'low', reason: 'typo'}}});
  expect(normalizeWorkroomEffortView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  expect(workroomEffortView(false, {sessionId: 'session-1234', agent: 'claude', manual: false, seen: 'Very High'} as never).session).toEqual({agent: 'claude', manual: false});
  expect(workroomEffortView(false)).toEqual({auto: false});
});

test('an older Mac or sidecar is recognised by its refusal — never by a network failure', () => {
  for (const message of ['모바일 작업 요청 형식이 올바르지 않습니다.', '지원하지 않는 모바일 작업입니다.', '원격 터미널 요청이 올바르지 않습니다.',
    '터미널 요청 형식이 올바르지 않습니다.', AI_TERMINAL_UNKNOWN_REQUEST_ERROR])
    expect(workroomEffortUnsupported(new Error(message))).toBe(true);
  expect(workroomEffortUnsupported(Object.assign(new Error('x'), {code: AI_TERMINAL_REQUEST_INVALID_CODE}))).toBe(true);
  for (const error of [new Error('Load failed'), new Error('모바일 조회 요청이 많습니다. 잠시 후 다시 확인하세요.'), new Error(WORKROOM_EFFORT_COMMUNITY_REFUSAL), null, 'text'])
    expect(workroomEffortUnsupported(error)).toBe(false);
});

test('rolling upgrades keep legacy phone responses within the old strict effort schema', () => {
  const record = {sessionId:'session-legacy',agent:'codex' as const,manual:false,level:'high' as const,origin:'runtime' as const,runtimeStatus:'applied' as const};
  expect(workroomEffortView(true,record)).toEqual({auto:true,session:{agent:'codex',level:'high',manual:false}});
  expect(workroomEffortView(true,record,'auto').session).toMatchObject({mode:'auto',origin:'runtime',runtimeStatus:'applied'});
  expect(workroomEffortView(false,{...record,skipped:'recommend'}).session).not.toHaveProperty('skipped');
  expect(workroomEffortView(false,{...record,skipped:'recommend'},'recommend').session).toHaveProperty('skipped','recommend');
  const extended = {...record,agent:'claude' as const,level:'max' as const,origin:'launch' as const};
  expect(workroomEffortView(true,extended,'auto').session).not.toHaveProperty('level');
  const local = workroomEffortView(true,extended,'auto',true);
  expect(local.session?.level).toBe('max');
  expect(workroomEffortBadgeText(local.session)).toBe('에포트 요청 · max · 적용 확인 전');
  expect(normalizeWorkroomEffortView(local)).toEqual(local);
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12) ────────────────────────────────────────────────
test('「더 올리기」: the badge names the raised level and every reason; a level held at high keeps its badge and says why', () => {
  const raisedTo = (over: Partial<WorkroomEffortSessionView>) => session({mode: 'auto', tier: 'high', reason: 'security', origin: 'launch', ...over});
  expect(workroomEffortBadgeText(raisedTo({level: 'xhigh', raise: {reasons: ['security', 'design-review'], level: 'xhigh', applied: true}})))
    .toBe('에포트 자동 · xhigh (보안·권한+설계·리뷰)');
  expect(workroomEffortBadgeText(raisedTo({level: 'max', origin: 'runtime', seen: 'max', runtimeStatus: 'applied', reason: 'concurrency',
    raise: {reasons: ['concurrency', 'security', 'migration'], level: 'max', applied: true}}))).toBe('에포트 자동 변경 · max (동시성+보안·권한+데이터 마이그레이션)');
  // A reader that did not negotiate the wider level enum gets no `level` above high: the badge still reads the raise.
  expect(workroomEffortBadgeText(raisedTo({raise: {reasons: ['security'], level: 'xhigh', applied: true}}))).toBe('에포트 자동 · xhigh (보안·권한)');
  // The CLI shows something else than what was applied: said beside it, as for every other level.
  expect(workroomEffortBadgeText(raisedTo({level: 'xhigh', seen: 'high', raise: {reasons: ['security'], level: 'xhigh', applied: true}}))).toBe('에포트 자동 · xhigh (보안·권한) · CLI 표시 high');
  // Wanted, but not what the session runs at (not applied): the session's own level and reason.
  expect(workroomEffortBadgeText(raisedTo({level: 'high', raise: {reasons: ['security', 'migration'], level: 'xhigh'}}))).toBe('에포트 자동 · 높음 (보안·권한)');
  const held = raisedTo({level: 'high', raise: {reasons: ['security', 'migration'], held: 'thinking-unknown'}});
  expect(workroomEffortBadgeText(held)).toBe('에포트 자동 · 높음 (보안·권한)');
  expect(workroomEffortRaiseHeldText(held)).toBe("이 Claude 모델에서는 '높음'보다 올려도 되는지 확인하지 못해 '높음'까지만 적용했습니다.");
  expect(workroomEffortRaiseHeldText(raisedTo({level: 'high', raise: {reasons: ['security'], held: 'model-unknown'}}))).toContain('지원하는지 확인하지 못해');
  expect(workroomEffortRaiseHeldText(raisedTo({level: 'high', raise: {reasons: ['security'], held: 'model-change'}}))).toContain('모델을 함께 바꿔');
  expect(workroomEffortRaiseHeldText(raisedTo({level: 'xhigh', raise: {reasons: ['security'], level: 'xhigh', applied: true}}))).toBeNull();
  expect(workroomEffortRaiseHeldText(raisedTo({level: 'high'}))).toBeNull();
  expect(workroomEffortRaiseHeldText(undefined)).toBeNull();
  // A pin or a person's choice is not Auto's, raise or not.
  expect(workroomEffortBadgeText(session({level: 'xhigh', seen: 'xhigh'}))).toBe('에포트 요청 · xhigh · CLI 표시 xhigh');
});

test('「더 올리기」: advice names the level the ladder resolved and all its reasons; a held one stays at 높음', () => {
  const advised = session({agent: 'codex', mode: 'recommend', skipped: 'recommend', tier: 'high', reason: 'concurrency', seen: 'medium', advice: {tier: 'high', reason: 'concurrency'},
    raise: {reasons: ['concurrency', 'security'], level: 'xhigh'}});
  expect(workroomEffortAdviceText(advised)).toBe('이번 요청은 xhigh가 맞아 보입니다 (동시성+보안·권한) · 지금 보통 · ' + workroomEffortAdviceText({...advised, raise: undefined})!.split(' · ').at(-1));
  expect(workroomEffortAdviceText({...advised, raise: {reasons: ['concurrency', 'security'], held: 'model-unknown'}})).toContain('이번 요청은 높음이 맞아 보입니다 (동시성)');
  // Under Auto: the change was not made, and the level it would have been is named.
  const notChanged = workroomEffortAdviceText({...advised, mode: 'auto', skipped: undefined, level: 'medium'})!;
  expect(notChanged).toContain('이번 요청의 권장 xhigh (동시성+보안·권한)로 바꾸지 않았습니다');
  // Advice for a lower tier is never touched by a raise left on the record.
  expect(workroomEffortAdviceText({...advised, advice: {tier: 'low', reason: 'typo'}})).toContain('낮음');
  expect(workroomEffortAdviceText({...advised, advice: {tier: 'low', reason: 'typo'}})).not.toContain('xhigh');
});

test('「더 올리기」: the host view carries it only for a reader that asked — without the flag every byte is what it was', () => {
  const record = {sessionId: 'session-1234', agent: 'codex' as const, tier: 'high' as const, reason: 'concurrency' as const, level: 'xhigh' as const, origin: 'runtime' as const,
    runtimeStatus: 'applied' as const, seen: 'xhigh', manual: false};
  const wanted = {want: 'xhigh' as const, reasons: ['concurrency' as const, 'security' as const], level: 'xhigh' as const};
  // The four shapes a reader may ask for, before the option existed (these strings are the old answers).
  expect(JSON.stringify(workroomEffortView(true, record))).toBe('{"auto":true,"session":{"agent":"codex","tier":"high","reason":"concurrency","seen":"xhigh","manual":false}}');
  expect(JSON.stringify(workroomEffortView(true, record, 'auto'))).toBe('{"auto":true,"mode":"auto","session":{"agent":"codex","mode":"auto","tier":"high","reason":"concurrency","origin":"runtime","runtimeStatus":"applied","seen":"xhigh","manual":false}}');
  expect(JSON.stringify(workroomEffortView(true, record, 'auto', true))).toBe('{"auto":true,"mode":"auto","session":{"agent":"codex","mode":"auto","tier":"high","reason":"concurrency","level":"xhigh","origin":"runtime","runtimeStatus":"applied","seen":"xhigh","manual":false}}');
  expect(JSON.stringify(workroomEffortView(false))).toBe('{"auto":false}');
  // An explicit `undefined` for the new parameter is the same as leaving it out.
  expect(JSON.stringify(workroomEffortView(true, record, 'auto', true, undefined, undefined))).toBe(JSON.stringify(workroomEffortView(true, record, 'auto', true)));
  // Asked with the flag: the Mac's option, and the session's raise.
  const on = {setting: {mode: 'on' as const}};
  expect(workroomEffortView(true, undefined, 'auto', true, undefined, on)).toEqual({auto: true, mode: 'auto', raise: {mode: 'on'}});
  expect(workroomEffortView(false, undefined, 'off', true, undefined, {setting: {mode: 'off', unreadable: true}})).toEqual({auto: false, mode: 'off', raise: {mode: 'off', unreadable: true}});
  const applied = workroomEffortView(true, record, 'auto', true, undefined, {...on, session: wanted});
  expect(applied.session?.raise).toEqual({reasons: ['concurrency', 'security'], level: 'xhigh', applied: true});
  // A reader without the wider enum: no level above high, the raise still says what runs.
  const narrow = workroomEffortView(true, record, 'auto', false, undefined, {...on, session: wanted});
  expect(narrow.session).not.toHaveProperty('level');
  expect(narrow.session?.raise).toEqual({reasons: ['concurrency', 'security'], level: 'xhigh', applied: true});
  expect(workroomEffortBadgeText(narrow.session)).toBe('에포트 자동 변경 · xhigh (동시성+보안·권한)');
  // Applied only while the session runs at the very level the ladder resolved.
  expect(workroomEffortView(true, {...record, level: 'max'}, 'auto', true, undefined, {...on, session: wanted}).session?.raise).toEqual({reasons: ['concurrency', 'security'], level: 'xhigh'});
  expect(workroomEffortView(true, {...record, level: 'high'}, 'auto', true, undefined, {...on, session: wanted}).session?.raise).toEqual({reasons: ['concurrency', 'security'], level: 'xhigh'});
  // A pinned level (no tier) that happens to equal it is not Auto's doing.
  const {tier: _tier, reason: _reason, ...pinned} = record;
  expect(workroomEffortView(true, pinned, 'auto', true, undefined, {...on, session: wanted}).session?.raise).toEqual({reasons: ['concurrency', 'security'], level: 'xhigh'});
  // Held: no level, the reason it stayed.
  expect(workroomEffortView(true, {...record, level: 'high'}, 'auto', true, undefined, {...on, session: {want: 'max', reasons: ['migration'], level: 'high', held: 'thinking-unknown'}}).session?.raise)
    .toEqual({reasons: ['migration'], held: 'thinking-unknown'});
  // Every answer the host builds passes the strict reader, and survives JSON unchanged.
  for (const view of [applied, narrow, workroomEffortView(true, undefined, 'auto', true, undefined, on),
    workroomEffortView(true, {...record, level: 'high'}, 'auto', true, undefined, {setting: {mode: 'off', unreadable: true}}),
    workroomEffortView(true, {...record, level: 'high'}, 'auto', true, undefined, {...on, session: {want: 'max', reasons: ['migration'], level: 'high', held: 'model-change'}})])
    expect(normalizeWorkroomEffortView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  // The host-only `want` never leaves the Mac.
  expect(JSON.stringify(applied)).not.toContain('want');
  // A reader that did not ask, on a session Auto raised (review 2026-12-12): no new key — and what it reads stays true.
  const unasked = {session: wanted};
  expect(JSON.stringify(workroomEffortView(true, record, undefined, false, undefined, unasked)))
    .toBe('{"auto":true,"session":{"agent":"codex","tier":"high","reason":"concurrency","level":"high","seen":"xhigh","manual":false}}');
  const older = workroomEffortView(true, record, 'auto', false, undefined, unasked);
  expect(older.session).not.toHaveProperty('raise');expect(older).not.toHaveProperty('raise');
  expect(workroomEffortBadgeText(older.session)).toBe('에포트 자동 변경 · 높음 (동시성) · CLI 표시 xhigh');
  expect(normalizeWorkroomEffortView(JSON.parse(JSON.stringify(older)))).toEqual(older);
  // A reader with the wide enum reads the level as it is, and nothing else changes for it.
  expect(JSON.stringify(workroomEffortView(true, record, 'auto', true, undefined, unasked))).toBe(JSON.stringify(workroomEffortView(true, record, 'auto', true)));
  // Not Auto's level (a pin, a held raise, a level the session is not at): nothing is made up for the narrow reader.
  expect(workroomEffortView(true, pinned, 'auto', false, undefined, unasked).session).not.toHaveProperty('level');
  expect(workroomEffortView(true, {...record, level: 'max'}, 'auto', false, undefined, unasked).session).not.toHaveProperty('level');
  // Advice that exists only because of the raise (the CLI is at 높음, the request wanted xhigh) is not sent to it: it would
  // read 「지금 높음 … 권장 높음」. A reader that asked keeps it, and so does a session without a raise.
  const advised = {...record, level: 'high' as const, seen: 'high', skipped: 'recommend' as const, advice: {tier: 'high' as const, reason: 'concurrency' as const, at: '2026-12-12T00:00:00.000Z'}};
  expect(workroomEffortView(false, advised, 'recommend', true, undefined, unasked).session).not.toHaveProperty('advice');
  expect(workroomEffortView(false, advised, 'recommend', true, undefined, {...on, session: wanted}).session?.advice).toEqual({tier: 'high', reason: 'concurrency'});
  expect(workroomEffortView(false, advised, 'recommend', true).session?.advice).toEqual({tier: 'high', reason: 'concurrency'});
  expect(workroomEffortView(false, {...advised, seen: 'medium'}, 'recommend', true, undefined, unasked).session?.advice).toEqual({tier: 'high', reason: 'concurrency'});
});

test('「더 올리기」: the strict reader accepts exactly the new keys and values, and rejects everything else', () => {
  const base = {agent: 'claude', manual: false, tier: 'high', reason: 'security', level: 'xhigh'};
  const ok: unknown[] = [
    {auto: true, raise: {mode: 'on'}}, {auto: false, raise: {mode: 'off'}}, {auto: true, mode: 'auto', raise: {mode: 'off', unreadable: true}},
    {auto: true, raise: {mode: 'on'}, session: {...base, raise: {reasons: ['security'], level: 'xhigh', applied: true}}},
    {auto: true, raise: {mode: 'on'}, session: {...base, raise: {reasons: ['security', 'concurrency', 'migration', 'unclear-failure', 'design-review'], level: 'max'}}},
    {auto: true, raise: {mode: 'on'}, session: {...base, level: 'high', raise: {reasons: ['security'], held: 'thinking-unknown'}}},
    {auto: true, raise: {mode: 'on'}, session: {...base, level: 'high', raise: {reasons: ['security'], held: 'model-unknown'}}},
    {auto: true, raise: {mode: 'on'}, session: {...base, level: 'high', raise: {reasons: ['security'], held: 'model-change'}}},
    // The option was turned off after the session's last request: its record still says what that request got.
    {auto: true, raise: {mode: 'off'}, session: {...base, raise: {reasons: ['security'], level: 'xhigh', applied: true}}},
  ];
  for (const value of ok) expect(normalizeWorkroomEffortView(value)).toEqual(value as never);
  const raise = {mode: 'on'};
  const bad: unknown[] = [
    {auto: true, raise: 'on'}, {auto: true, raise: {}}, {auto: true, raise: {mode: 'auto'}}, {auto: true, raise: {mode: true}}, {auto: true, raise: null}, {auto: true, raise: []},
    {auto: true, raise: {mode: 'on', unreadable: true}},      // unreadable is always off
    {auto: true, raise: {mode: 'off', unreadable: false}}, {auto: true, raise: {mode: 'off', unreadable: 'yes'}},
    {auto: true, raise: {mode: 'on', source: 'file'}}, {auto: true, raise: {mode: 'on', updatedAt: '2026-12-12T00:00:00Z'}},
    {auto: true, raiseMode: 'on'},
    // A session raise without the Mac's option beside it.
    {auto: true, session: {...base, raise: {reasons: ['security'], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {}}}, {auto: true, raise, session: {...base, raise: null}}, {auto: true, raise, session: {...base, raise: 'xhigh'}},
    {auto: true, raise, session: {...base, raise: {level: 'xhigh'}}},                                    // reasons are required
    {auto: true, raise, session: {...base, raise: {reasons: [], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: 'security', level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['standard'], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['typo'], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security', 'security'], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security', 'concurrency', 'migration', 'unclear-failure', 'design-review', 'security'], level: 'xhigh'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security']}}},                             // neither a level nor a reason it was held
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'xhigh', held: 'model-unknown'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'high'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'ultra'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], held: 'because'}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], held: 'thinking-unknown', applied: true}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'xhigh', applied: false}}},
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'xhigh', want: 'max'}}}, // host-only
    {auto: true, raise, session: {...base, raise: {reasons: ['security'], level: 'xhigh', model: 'Opus 5.5'}}},
  ];
  for (const value of bad) expect(() => normalizeWorkroomEffortView(value)).toThrow();
});

test('an ultrathink request (owner decision 2026-12-13) reads on every reader as plain 높음 — no reason value an older strict reader rejects', () => {
  // A phone, a pop-out or another community Mac built before the decision rejects an unknown reason, and with it the whole
  // answer. The wire keeps to the reasons every reader knows: the session's reason is left out and the advice says only the tier.
  const record = {sessionId: 'session-ultra', agent: 'claude' as const, tier: 'high' as const, reason: 'ultrathink' as const, level: 'high' as const,
    origin: 'launch' as const, seen: 'high', manual: false, advice: {tier: 'high' as const, reason: 'ultrathink' as const, at: '2026-12-13T00:00:00Z'}};
  for (const view of [workroomEffortView(true, record), workroomEffortView(true, record, 'auto', true)]) {
    expect(JSON.stringify(view)).not.toContain('ultrathink');
    expect(view.session?.tier).toBe('high');
    expect(view.session?.advice).toEqual({tier: 'high', reason: 'standard'});
    expect(normalizeWorkroomEffortView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  }
  const launched = workroomEffortView(true, {...record, advice: undefined}, 'auto');
  expect(normalizeWorkroomEffortView(JSON.parse(JSON.stringify(launched)))).toEqual(launched);
  expect(workroomEffortBadgeText(launched.session)).toBe('에포트 자동 · 높음');
});
