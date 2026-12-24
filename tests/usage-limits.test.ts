/**
 * The phone's 사용량 tab (PLAN §11 M1): every registered account with its five-hour and seven-day window, through the
 * unadvertised `usage.limits` action. Older Macs refuse it and the phone falls back to the weekly-only reads.
 */
import {expect, test} from 'bun:test';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, type MobileWorkspaceRequest, type MobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {
  USAGE_LIMITS_ACTION, USAGE_LIMITS_V2_ACTION, fitUsageLimits, liveWindow, normalizeUsageLimits, normalizeExtendedUsageLimits, pickSessionWindow, pickMonthlyWindow, readUsageLimits, readExtendedUsageLimits, resetCountdown, usedPercent,
  usageWindowFromFile, type ExtendedUsageLimitRow, type UsageLimitRow,
} from '../src/usageLimits';
import {createAccountUsageReader, extendedUsageLimitRow, usageLimitRow} from '../src/weeklyAccountUsageHost';
import {CLAUDE_USAGE_NOT_CONNECTED} from '../src/claudeAccountWeeklyUsage';
import {HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';

const NOW = Date.parse('2026-11-29T07:00:00.000Z'), SEC = Math.floor(NOW / 1000);
const row = (over: Partial<UsageLimitRow> = {}): UsageLimitRow => ({provider: 'claude', label: '업무용', macDefault: true, state: 'ready',
  session: {remaining: 62.5, reset: SEC + 3 * 3600}, weekly: {remaining: 52, reset: SEC + 40 * 3600}, at: NOW - 60_000, ...over});

test('a row is exactly seven keys, its windows exactly two, and its state matches what it carries', () => {
  expect(normalizeUsageLimits([row(), row({provider: 'codex', session: null}), row({state: 'checking', session: null, weekly: null, at: null}),
    row({state: 'no-limits', session: null, weekly: null})])).toHaveLength(4);
  for (const bad of [
    {...row(), email: 'fixture@example.test'},
    {...row(), session: {remaining: 62.5, reset: null, used: 37.5}},
    row({session: {remaining: 101, reset: null}}),
    row({weekly: {remaining: 10, reset: -1}}),
    row({session: null, weekly: null}),
    row({state: 'checking'}),
    row({state: 'waiting', session: null, weekly: null}),
    row({provider: 'grok' as never}),
    row({label: ' 공백 '}),
  ]) expect(() => normalizeUsageLimits([bad])).toThrow();
  expect(() => normalizeUsageLimits(Array.from({length: 28}, () => row()))).toThrow();
});

test('the result is exclusive: only kind, action and usageLimits, and no other action may carry usageLimits', () => {
  const answer = {kind: 'workspace', action: USAGE_LIMITS_ACTION, usageLimits: [row()]};
  expect(normalizeMobileWorkspaceResult(answer).usageLimits).toEqual([row()]);
  expect(() => normalizeMobileWorkspaceResult({...answer, weeklyAccounts: []})).toThrow();
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'usage.weekly.accounts', weeklyAccounts: [], usageLimits: []})).toThrow();
  // The request takes no field: like `usage.weekly.accounts`.
  const request = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_limits_1', workspace: {action: USAGE_LIMITS_ACTION}};
  expect(normalizeMobileWorkspaceRequest(request)).toEqual(request as never);
  expect(() => normalizeMobileWorkspaceRequest({...request, workspace: {action: USAGE_LIMITS_ACTION, weeklyExtended: true}})).toThrow();
});

test('27 accounts with 64-character Korean names still fit the phone envelope, by shortening the names only', () => {
  const long = '가'.repeat(64);
  const rows = Array.from({length: 27}, (_, i) => row({label: long, provider: (['claude', 'codex', 'agy'] as const)[i % 3]}));
  const fitted = fitUsageLimits(rows);
  expect(fitted).toHaveLength(27);
  expect(fitted[0]!.label.endsWith('…')).toBe(true);
  expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: USAGE_LIMITS_ACTION, usageLimits: fitted}).usageLimits).toHaveLength(27);
  // A list that already fits is returned as it is.
  expect(fitUsageLimits([row()])).toEqual([row()]);
});

test('Codex’s five-hour window is picked by its length, from either slot; the weekly one never counts', () => {
  expect(pickSessionWindow({primary: {used_percent: 8, window_minutes: 300, resets_at: SEC + 100}, secondary: {used_percent: 92, window_minutes: 10080}}))
    .toEqual({remaining: 92, reset: SEC + 100});
  expect(pickSessionWindow({primary: {used_percent: 92, window_minutes: 10080}, secondary: {used_percent: 40.04, window_minutes: 300}}))
    .toEqual({remaining: 60, reset: null});
  expect(pickSessionWindow({primary: {used_percent: 92, window_minutes: 10080}})).toBeNull();
  expect(pickSessionWindow(null)).toBeNull();
  expect(usageWindowFromFile({remainingPercent: 62.5, resetsAt: SEC})).toEqual({remaining: 62.5, reset: SEC});
  expect(usageWindowFromFile({remainingPercent: '62'})).toBeNull();
  expect(usageWindowFromFile(null)).toBeNull();
});

test('one reader answers both views and starts a single Codex read per account', async () => {
  let codexReads = 0;
  const groups = (agent: 'claude' | 'codex' | 'agy') => agent === 'agy' ? [] : [{item: {id: agent === 'claude' ? HOST_CLI_ACCOUNT_ID : 'acct_codex_a', agent, label: '업무용'} as never,
    members: [agent === 'claude' ? HOST_CLI_ACCOUNT_ID : 'acct_codex_a'], macDefault: agent === 'claude'}];
  const reader = createAccountUsageReader({
    now: () => NOW, waitMs: 50, groups: groups as never, agy: () => null,
    claude: () => ({provider: 'claude', accountId: HOST_CLI_ACCOUNT_ID, state: 'ready', reason: '', checkedAt: new Date(NOW - 60_000).toISOString(),
      buckets: [{label: '주간', remainingPercent: 52, resetsAt: SEC + 40 * 3600}], session: {remaining: 62.5, reset: SEC + 3 * 3600}}),
    codex: async () => { codexReads++; return {state: 'ready', checkedAt: new Date(NOW).toISOString(), buckets: [{label: '주간', remainingPercent: 8, resetsAt: SEC + 7 * 3600}], session: {remaining: 100, reset: null}}; },
  });
  const limits = await reader.limits(), weekly = await reader.weekly();
  expect(codexReads).toBe(1);
  expect(limits).toEqual([
    {provider: 'claude', label: '이 Mac 원래 로그인', macDefault: true, state: 'ready', session: {remaining: 62.5, reset: SEC + 3 * 3600}, weekly: {remaining: 52, reset: SEC + 40 * 3600}, at: NOW - 60_000},
    {provider: 'codex', label: '업무용', macDefault: false, state: 'ready', session: {remaining: 100, reset: null}, weekly: {remaining: 8, reset: SEC + 7 * 3600}, at: NOW},
  ]);
  // The weekly view is the same seven keys as before: an older phone's reader does not see the five-hour window.
  expect(Object.keys(weekly[0]!).sort()).toEqual(['at', 'label', 'macDefault', 'provider', 'remaining', 'reset', 'state']);
  expect(normalizeUsageLimits(limits)).toEqual(limits);
});

// iPhone 13 (2026-12-12): a Claude folder that does not run our hook answered 「이 계정으로 Claude를 쓰면 표시됩니다」 while
// Claude was in use all day — using it never brings a figure. Not connected is 「확인 안 됨」 (the phone adds how to connect);
// a connected folder with no reading yet still waits.
test('a Claude account without the usage hook is not told to just use Claude', async () => {
  const groups = (agent: 'claude' | 'codex' | 'agy') => agent === 'claude' ? [{item: {id: HOST_CLI_ACCOUNT_ID, agent, label: ''} as never, members: [HOST_CLI_ACCOUNT_ID], macDefault: true}] : [];
  const read = (reason: string) => createAccountUsageReader({now: () => NOW, waitMs: 10, groups: groups as never, agy: () => null,
    claude: () => ({provider: 'claude', accountId: HOST_CLI_ACCOUNT_ID, state: 'waiting', reason, checkedAt: null, buckets: []}),
    codex: async () => { throw new Error('unused'); }});
  expect((await read(CLAUDE_USAGE_NOT_CONNECTED).limits())[0]!.state).toBe('unavailable');
  expect((await read(CLAUDE_USAGE_NOT_CONNECTED).weekly())[0]!.state).toBe('unavailable');
  expect((await read('이 계정으로 Claude를 쓰면 표시됩니다.').limits())[0]!.state).toBe('waiting');
});

test('a window past its reset is dropped, and a reading with nothing left to show says so', () => {
  const base = {provider: 'claude' as const, label: '업무용', macDefault: false};
  expect(usageLimitRow(base, {state: 'ready', remaining: 40, reset: SEC - 10, at: NOW - 1000, session: {remaining: 70, reset: SEC + 60}}, NOW))
    .toEqual({...base, state: 'ready', session: {remaining: 70, reset: SEC + 60}, weekly: null, at: NOW - 1000});
  expect(usageLimitRow(base, {state: 'ready', remaining: 40, reset: SEC - 10, at: NOW - 1000, session: null}, NOW))
    .toEqual({...base, state: 'no-limits', session: null, weekly: null, at: NOW - 1000});
  expect(usageLimitRow(base, {state: 'waiting', remaining: null, reset: null, at: null, session: null}, NOW))
    .toEqual({...base, state: 'waiting', session: null, weekly: null, at: null});
  expect(liveWindow({remaining: 1, reset: SEC - 1}, NOW)).toBeNull();
});

test('the bar reads used percent and the reset reads as a countdown', () => {
  expect(usedPercent({remaining: 52, reset: null})).toBe(48);
  expect(usedPercent({remaining: 7.6, reset: null})).toBe(92);
  expect(resetCountdown(SEC + (40 * 60 + 5) * 60, NOW)).toBe('1일 16시간 뒤 초기화');
  expect(resetCountdown(SEC + (6 * 60 + 53) * 60 + 30, NOW)).toBe('6시간 53분 뒤 초기화');
  expect(resetCountdown(SEC + 30, NOW)).toBe('1분 뒤 초기화');
  expect(resetCountdown(SEC - 1, NOW)).toBe('초기화됨');
  expect(resetCountdown(null, NOW)).toBe('');
});

function gateway(over: {usageLimits?: () => Promise<UsageLimitRow[]>; usageLimitsV2?: () => Promise<ExtendedUsageLimitRow[]>; live?: () => boolean} = {}) {
  const calls = {forward: 0};
  return {calls, gateway: createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true,
    resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => ({targetIds: new Set(['runtime_1234']), workspaceScopes: [], isActive: over.live ?? (() => true), requestOwner: 'device_1234'}),
    perform: async () => { throw new Error('perform must not run'); },
    opsRuntimeTargetId: () => 'runtime_1234',
    forward: async () => { calls.forward++; throw new Error('forward must not run'); },
    ...(over.usageLimits ? {usageLimits: over.usageLimits} : {}),
    ...(over.usageLimitsV2 ? {usageLimitsV2: over.usageLimitsV2} : {}),
  })};
}
const ask: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_limits_1', workspace: {action: USAGE_LIMITS_ACTION}};

test('the Mac answers 사용량 for a phone holding a project, rechecks consent after the read, and keeps it off other Macs', async () => {
  const {gateway: ok} = gateway({usageLimits: async () => [row()]});
  expect(await ok(ask, [], 'owner')).toEqual({kind: 'workspace', action: USAGE_LIMITS_ACTION, usageLimits: [row()]});
  let live = true;
  const {gateway: revoked} = gateway({live: () => live, usageLimits: async () => { live = false; return [row()]; }});
  await expect(revoked(ask, [], 'owner')).rejects.toThrow('권한이 변경');
  // A host without the reader refuses it as an unknown action would be refused: the phone falls back to the weekly reads.
  const {gateway: old} = gateway();
  await expect(old(ask, [], 'owner')).rejects.toThrow('지원하지 않는 모바일 작업');
  // Through another AgentsToZ (a community device): refused, never forwarded.
  const {gateway: community, calls} = gateway({usageLimits: async () => [row()]});
  await expect(community({...ask, device: 'device_other'} as never, [], 'owner')).rejects.toThrow();
  expect(calls.forward).toBe(0);
});

test('the relay treats it as a background read an older Mac may refuse', () => {
  expect(isBackgroundTerminalRequest(ask)).toBe(true);
  expect(readOnlyTerminalProbe(ask)).toBe(true);
});

test('the phone asks once per Mac and remembers an older Mac’s refusal; any other failure is not taken as old', async () => {
  const old = new Set<string>();
  let sent = 0;
  const refuse = async () => { sent++; throw new Error('지원하지 않는 모바일 작업입니다.'); };
  expect(await readUsageLimits(refuse, 'control_1234', 'host_a', old)).toBeNull();
  expect(await readUsageLimits(refuse, 'control_1234', 'host_a', old)).toBeNull();
  expect([sent, [...old]]).toEqual([1, ['host_a']]);
  await expect(readUsageLimits(async () => { throw new Error('휴대폰이 오프라인입니다'); }, 'control_1234', 'host_b', old)).rejects.toThrow('오프라인');
  expect(old.has('host_b')).toBe(false);
  const answer: MobileWorkspaceResult = {kind: 'workspace', action: USAGE_LIMITS_ACTION, usageLimits: [row()]};
  expect(await readUsageLimits(async () => answer, 'control_1234', 'host_c', old)).toEqual([row()]);
});

test('30-day Codex windows are picked strictly by duration, never as a week or five-hour window', () => {
  const rateLimits = {primary: {used_percent: 25, window_minutes: 10080}, secondary: {used_percent: 12.5, window_minutes: 43200, resets_at: SEC + 86400}};
  expect(pickMonthlyWindow(rateLimits)).toEqual({remaining:87.5,reset:SEC+86400});
  expect(pickMonthlyWindow({primary:rateLimits.primary})).toBeNull();
  expect(pickSessionWindow(rateLimits)).toBeNull();
  const base={provider:'codex' as const,label:'Go',macDefault:false};
  const figure={state:'no-weekly' as const,remaining:null,reset:null,at:NOW,session:null,monthly:pickMonthlyWindow(rateLimits),source:'live' as const};
  expect(usageLimitRow(base,figure,NOW)).toEqual({...base,state:'no-limits',session:null,weekly:null,at:NOW});
  const extended=extendedUsageLimitRow(base,figure,NOW);
  expect(extended).toEqual({...base,state:'ready',session:null,weekly:null,monthly:{remaining:87.5,reset:SEC+86400},source:'live',at:NOW});
  expect(normalizeExtendedUsageLimits([extended])).toEqual([extended]);
  expect(()=>normalizeUsageLimits([extended])).toThrow();
  expect(()=>normalizeExtendedUsageLimits([{...extended,provider:'claude'}])).toThrow();
  expect(()=>normalizeExtendedUsageLimits([{...extended,source:'statusline'}])).toThrow();
  expect(extendedUsageLimitRow(base,figure,NOW+86400_000)).toMatchObject({state:'no-limits',monthly:null});
});

test('v2 is an independent read-only action, preserves v1 and rejects extra fields or revoked consent', async () => {
  const extended:ExtendedUsageLimitRow={...row({provider:'codex',session:null,weekly:null}),monthly:{remaining:87.5,reset:SEC+86400},source:'live'};
  const askV2={...ask,workspace:{action:USAGE_LIMITS_V2_ACTION}};
  expect(normalizeMobileWorkspaceRequest(askV2)).toEqual(askV2);
  const reply:MobileWorkspaceResult={kind:'workspace',action:USAGE_LIMITS_V2_ACTION,usageLimits:[extended]};
  expect(normalizeMobileWorkspaceResult(reply)).toEqual(reply);
  expect(()=>normalizeMobileWorkspaceResult({...reply,action:USAGE_LIMITS_ACTION})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({...reply,usageLimits:[{...extended,email:'hidden'}]})).toThrow();
  const {gateway:ok}=gateway({usageLimitsV2:async()=>[extended],usageLimits:async()=>[row()]});
  expect(await ok(askV2,[],'owner')).toEqual(reply);
  expect(await ok(ask,[],'owner')).toEqual({kind:'workspace',action:USAGE_LIMITS_ACTION,usageLimits:[row()]});
  expect(isBackgroundTerminalRequest(askV2)).toBe(true);
  expect(readOnlyTerminalProbe(askV2)).toBe(true);
  let live=true;
  const {gateway:revoked}=gateway({live:()=>live,usageLimitsV2:async()=>{live=false;return [extended];}});
  await expect(revoked(askV2,[],'owner')).rejects.toThrow('권한이 변경');
  const {gateway:community,calls}=gateway({usageLimitsV2:async()=>[extended]});
  await expect(community({...askV2,device:'device_other'} as never,[],'owner')).rejects.toThrow();
  expect(calls.forward).toBe(0);
  const fitted=fitUsageLimits(Array.from({length:27},()=>({...extended,label:'가'.repeat(64)})));
  expect(fitted).toHaveLength(27);
  expect(normalizeMobileWorkspaceResult({...reply,usageLimits:fitted}).usageLimits).toHaveLength(27);
});

test('new phone falls back only after an old Mac refusal and remembers the legacy action',async()=>{
  const old=new Set<string>(),legacy=new Set<string>(),actions:string[]=[];
  const send=async (request:MobileWorkspaceRequest):Promise<MobileWorkspaceResult>=>{
    actions.push(request.workspace.action);
    if(request.workspace.action===USAGE_LIMITS_V2_ACTION)throw Error('지원하지 않는 모바일 작업입니다.');
    return {kind:'workspace',action:USAGE_LIMITS_ACTION,usageLimits:[row()]};
  };
  expect(await readExtendedUsageLimits(send,'control_1234','a',old,legacy)).toEqual([row()]);
  expect(await readExtendedUsageLimits(send,'control_1234','a',old,legacy)).toEqual([row()]);
  expect(actions).toEqual([USAGE_LIMITS_V2_ACTION,USAGE_LIMITS_ACTION,USAGE_LIMITS_ACTION]);
  await expect(readExtendedUsageLimits(async()=>{throw Error('network timeout');},'control_1234','b',old,legacy)).rejects.toThrow('network timeout');
  expect(legacy.has('b')).toBe(false);
});

test('Claude pending fallback is checking, and the same cached Codex read serves v1 and v2',async()=>{
  let reads=0, checking=true;
  const groups=(agent:'claude'|'codex'|'agy')=>agent==='agy'?[]:[{item:{id:agent,agent,label:'계정'} as never,members:[agent],macDefault:false}];
  const reader=createAccountUsageReader({groups,now:()=>NOW,agy:()=>null,
    claude:()=>checking?{provider:'claude',accountId:'claude',state:'waiting',reason:CLAUDE_USAGE_NOT_CONNECTED,buckets:[],checkedAt:null,reportChecking:true}:
      {provider:'claude',accountId:'claude',state:'ready',reason:'',buckets:[{label:'주간',remainingPercent:79,resetsAt:SEC+3600}],checkedAt:new Date(NOW).toISOString(),source:'live'},
    codex:async()=>{reads++;return {state:'no-weekly',buckets:[],checkedAt:new Date(NOW).toISOString(),monthly:{remaining:92,reset:SEC+86400}};}});
  expect((await reader.limits()).map(r=>r.state)).toEqual(['checking','no-limits']);
  checking=false;
  const rows=await reader.extended();
  expect(rows[0]).toMatchObject({state:'ready',source:'live',weekly:{remaining:79}});
  expect(rows[1]).toMatchObject({state:'ready',source:'live',monthly:{remaining:92}});
  expect(reads).toBe(1);
});
