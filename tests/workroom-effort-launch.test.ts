/**
 * 「에포트 자동」 at launch (w16): the real terminal service with a fake PTY. The host decides from the first request
 * and passes each CLI's own launch flag; restricted (CS duty), history resume, no-request and Antigravity launches
 * pass nothing. A 「다시 시작」 keeps the level the replaced session launched with, unless the person changed it.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService, type AiTerminalAuthority, type AiTerminalDependencies} from '../src/aiTerminalService';
import type {RuntimeCliAccounts} from '../src/cliAccountHostContract';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {submissionDigest} from '../src/workroomSubmissionProtocol';
import {codexEffortModel,type CodexEffortModel} from '../src/codexEffortModel';
import {HERMES_FIXTURE_READY} from './fixtures/hermes-ready-screen';
import {WORKROOM_EFFORT_RAISE_SETTING_FILE, createWorkroomEffortRaiseSetting} from '../src/workroomEffortRaiseSetting';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });
const TARGET = 'project-effort-1234';

function fixture(options: {auto?: boolean; env?: Record<string, string>; codex?: CodexEffortModel; journal?: boolean; codexCatalog?:{model:string;hidden?:string;conflictingProjectModel?:string;levels?:string[]};modelAuto?:boolean;jevEffort?:AiTerminalDependencies['jevEffort'];accounts?:RuntimeCliAccounts;
  /** 「더 올리기」: the real store on a scratch app-data folder. Left out, the host has no such option (as before it existed). */
  raise?: 'on' | 'off' | 'default' | 'unreadable'; mode?: 'auto' | 'recommend' | 'off'} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'effort-launch-'));
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  let auto = options.auto ?? true;
  let targetDirectory = dir;
  const spawns: string[][] = [];
  const proofs: {args: readonly string[]; launchModel?: string}[] = [];
  const children: {pid: number; exit(code: number): void}[] = [];
  let configPath:string|undefined;
  if(options.codexCatalog){
    const nativeHome=join(dir,'.codex-native'),projectSettings=join(dir,'.codex');
    mkdirSync(nativeHome);
    mkdirSync(join(dir,'.git'));
    configPath=join(nativeHome,'config.toml');
    writeFileSync(configPath,`model = "${options.codexCatalog.model}"\n`);
    if(options.codexCatalog.conflictingProjectModel){
      mkdirSync(projectSettings);
      writeFileSync(join(projectSettings,'config.toml'),`model = "${options.codexCatalog.conflictingProjectModel}"\n`);
    }
    const models=['gpt-6.2-sol','gpt-6.2-astra'].map(slug=>({slug,display_name:slug,visibility:options.codexCatalog?.hidden===slug?'hide':'list',
      supported_reasoning_levels:(options.codexCatalog?.levels??['low','medium','high']).map(effort=>({effort}))}));
    writeFileSync(join(nativeHome,'models_cache.json'),JSON.stringify({models}));
  }
  const appData = join(dir, 'app-data');
  const raise = options.raise ? createWorkroomEffortRaiseSetting(appData) : undefined;
  if (options.raise === 'on' || options.raise === 'off') raise!.setMode(options.raise);
  if (options.raise === 'unreadable') { mkdirSync(appData, {recursive: true}); writeFileSync(join(appData, WORKROOM_EFFORT_RAISE_SETTING_FILE), '{"version":1,"mode":"on"'); }
  let store: WorkroomConversationJournal | undefined;
  if (options.journal) { store = new WorkroomConversationJournal((mkdirSync(join(dir, 'journal'), {mode: 0o700}), join(dir, 'journal'))); cleanups.push(() => store!.close()); }
  const service = new AiTerminalService({
    jevEffort: options.jevEffort, accounts:options.accounts,
    ...(store ? {submissions: () => store!} : {}),
    resolveTarget: async id => { if (id !== TARGET) throw new Error('unregistered'); return {cwd: targetDirectory}; },
    executable: agent => `/fixture/bin/${agent}`, activitySampler: false,
    env: {HOME: dir, PATH: '/usr/bin', ...(configPath?{CODEX_HOME:join(dir,'.codex-native')}:{}), ...(options.env ?? {})},
    effortAuto: {get: () => auto, set: value => (auto = value), ...(options.mode ? {getMode: () => options.mode!} : {})},
    ...(raise ? {effortRaise: raise} : {}),
    modelAuto: {get: () => options.modelAuto ?? true},
    codexEffortModel: input => { proofs.push(input); return configPath?codexEffortModel({...input,managedConfigPath:join(dir,'managed.toml')}):
      options.codex ?? {ok: true, model: null, allowed: ['low', 'medium', 'high']}; },
    resume: async () => null,
    signalGroup: pid => children.find(child => child.pid === pid)?.exit(143),
    spawn: (args, spawnOptions: any) => {
      spawns.push(args);
      let settle!: (code: number) => void;
      const exited = new Promise<number>(resolve => { settle = resolve; });
      const child = {pid: 7_000_000 + spawns.length, exit: (code: number) => { spawnOptions.terminal.exit?.(); settle(code); }};
      // A Hermes request is typed into its composer once it is drawn (K-1): this fake shows the measured one.
      if (args.some(arg => arg.endsWith('/hermes'))) setTimeout(() => spawnOptions.terminal.data?.(null, new TextEncoder().encode(HERMES_FIXTURE_READY)), 5);
      children.push(child);
      return {pid: child.pid, exited, kill: () => child.exit(143), terminal: {write: (data: string) => Buffer.byteLength(data), resize() {}, close() {}}} as any;
    },
  });
  cleanups.push(() => service.shutdown());
  const start = async (agent: 'claude' | 'codex' | 'hermes' | 'agy', prompt?: string, extra: Record<string, unknown> = {}, authority?: AiTerminalAuthority) =>
    (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent, cols: 80, rows: 24, ...(prompt !== undefined ? {prompt} : {}), ...extra}, authority)).session!;
  const record = async (sessionId: string) => (await service.performEffort({operation: 'effort', sessionIds: [sessionId]})).effort.sessions[0]!;
  // 팀 작전 members start through the host-only options (src/workroomTeamHost.ts).
  const member = async (agent: 'claude' | 'codex' | 'hermes' | 'agy', prompt: string, launch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent, cols: 80, rows: 24, prompt, ...extra}, undefined, launch)).session!;
  /** What a screen that asked with `effortRaise` reads for the session (the record itself never carries the raise). */
  const view = (sessionId: string) => service.workspaceEffort({targetId: TARGET, sessionId, effortModes: true, effortExtended: true, effortRaise: true});
  return {service, spawns, proofs, start, member, record, view, raise, configPath, cwd: realpathSync(dir),
    setAuto: (value: boolean) => { auto = value; },
    moveTarget: () => { targetDirectory = join(dir, 'new-target'); mkdirSync(targetDirectory); },
  };
}
const flag = (args: string[] | undefined, name: string) => { const i = (args ?? []).indexOf(name); return i < 0 ? null : args![i + 1]; };

test('the app routes local launches through the same optional Jev callback for each native agent', async () => {
  const seen:string[]=[];
  const f=fixture({jevEffort:async(text,active)=>{
    expect(active?.()).toBe(true);
    seen.push(text);
    return 'low';
  }});
  const request='Find problems in the settings panel and fix the missing action.';
  for(const agent of ['claude','codex','hermes','agy'] as const){
    const session=await f.start(agent,request);
    expect(await f.record(session.id)).toMatchObject({tier:'low',level:'low'});
  }
  await f.start('claude','Review this destructive migration.');
  await f.member('claude',request,{automation:true});
  f.setAuto(false);
  await f.start('claude',request);
  expect(seen).toEqual([request,request,request,request]);
});

test('a local launch waiting for Jev leaves the start queue free and shares its receipt with a retry', async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'high'>();
  const prompt = 'Find problems in the settings panel and fix the missing action.';
  let routed = 0;
  const f = fixture({
    jevEffort: async (_text: string, _active?: () => boolean, onWait?: () => void) => {
      routed++;
      onWait?.();
      entered.resolve();
      return decision.promise;
    },
  });
  const request = {operation:'start', requestId:crypto.randomUUID(), targetId:TARGET, agent:'claude', cols:80, rows:24, prompt};
  const first = f.service.perform(request);
  const retry = f.service.perform(request);
  await entered.promise;
  const other = f.start('codex', 'Fix the typo in README.');
  try {
    const session = await Promise.race([other, Bun.sleep(350).then(() => null)]);
    expect(session?.agent).toBe('codex');
    expect(f.spawns.map(args => args[0])).toEqual(['/fixture/bin/codex']);
  } finally {
    decision.resolve('high');
    await Promise.allSettled([first, retry, other]);
  }
  expect((await first).session?.id).toBe((await retry).session?.id);
  expect(f.spawns.map(args => args[0])).toEqual(['/fixture/bin/codex', '/fixture/bin/claude']);
  expect(flag(f.spawns[1], '--effort')).toBe('high');
  expect(routed).toBe(1);
});

test('a delayed first-request receipt rejects a replaced project before any CLI launch', async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'high'>();
  const f = fixture({journal:true, jevEffort:async (_text, _active, onWait) => {
    onWait?.();
    entered.resolve();
    return decision.promise;
  }});
  const text = 'Find problems in the settings panel and fix the missing action.\r';
  const bytes = new TextEncoder().encode(text);
  const request = {operation:'submission', requestId:crypto.randomUUID(), submission:{
    phase:'single', id:'queued-jev-scope', bytes:bytes.length, digest:submissionDigest(bytes),
    data:Buffer.from(bytes).toString('base64'), launch:{targetId:TARGET,agent:'claude',cols:80,rows:24},
  }};
  const pending = f.service.perform(request);
  await entered.promise;
  try {
    f.moveTarget();
  } finally {
    decision.resolve('high');
  }
  await expect(pending).rejects.toThrow('프로젝트 경로 또는 Git 연결이 변경되었습니다');
  await expect(f.service.perform(request)).rejects.toThrow('프로젝트 경로 또는 Git 연결이 변경되었습니다');
  const receipt = await f.service.perform({...request, requestId:crypto.randomUUID()});
  expect(receipt.submission).toMatchObject({state:'rejected'});
  expect(f.spawns).toHaveLength(0);
});

test('a queued Jev launch rechecks the running-session limit after another launch fills it', async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'high'>();
  const f = fixture({jevEffort:async (_text, _active, onWait) => {
    onWait?.();
    entered.resolve();
    return decision.promise;
  }});
  for (let index = 0; index < 11; index++) await f.start('codex');
  const pending = f.start('claude', 'Find problems in the settings panel and fix the missing action.');
  await entered.promise;
  const last = f.start('codex');
  try {
    expect((await Promise.race([last, Bun.sleep(350).then(() => null)]))?.agent).toBe('codex');
  } finally {
    decision.resolve('high');
  }
  await expect(pending).rejects.toThrow('최대 12개');
  expect(f.spawns).toHaveLength(12);
});

test('changing the project account while Jev is pending never launches the original prompt as the new account', async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'high'>();
  let accountId = 'fixture-first-account';
  const launches: string[] = [];
  const accounts: RuntimeCliAccounts = {
    store: {selected:() => accountId, record:() => ({agent:'claude'})},
    selection:() => { throw Error('selection display is outside this fixture'); },
    select:async () => { throw Error('selection command is outside this fixture'); },
    launch:async (_project, _agent, requested, env) => {
      const selected = requested ?? accountId;
      launches.push(selected);
      return {accountId:selected, label:selected, env, args:[]};
    },
    validateLaunch() {},
  };
  const f = fixture({accounts, jevEffort:async (_text, _active, onWait) => {
    onWait?.();
    entered.resolve();
    return decision.promise;
  }});
  const pending = f.start('claude', 'Find problems in the settings panel and fix the missing action.');
  await entered.promise;
  accountId = 'fixture-second-account';
  decision.resolve('high');
  await expect(pending).rejects.toThrow('워크룸 시작 계정이 변경되었습니다');
  expect(launches).toEqual(['fixture-first-account']);
  expect(f.spawns).toHaveLength(0);
  expect((await f.start('claude', 'Fix the typo in README.')).accountId).toBe('fixture-second-account');
});

test('a delayed decision from a previous Jev setting starts at the local tier', async () => {
  const entered = Promise.withResolvers<void>();
  const decision = Promise.withResolvers<'high'>();
  let epoch = 1;
  const jevEffort = Object.assign(async (_text:string, _active?:()=>boolean, onWait?:()=>void) => {
    onWait?.();
    entered.resolve();
    return decision.promise;
  }, {activeEpoch:()=>epoch});
  const f = fixture({jevEffort});
  const launch = f.start('claude', 'Find problems in the settings panel and fix the missing action.');
  await entered.promise;
  epoch++;
  decision.resolve('high');
  const session = await launch;
  expect(flag(f.spawns[0], '--effort')).toBe('medium');
  expect(await f.record(session.id)).toMatchObject({level:'medium'});
});

test('normal starts, restarts and saved resumes enforce approval policy instead of inheriting a global bypass', async () => {
  for (const agent of ['codex', 'claude'] as const) {
    const f = fixture();
    const first = await f.start(agent);
    await f.start(agent, undefined, {resumeFrom: first.id});
    await f.service.perform({operation:'start', requestId:crypto.randomUUID(), targetId:TARGET, agent, accountId:'host-default', cols:80, rows:24}, undefined,
      {historyResume:{logicalConversationId:crypto.randomUUID(), accountId:'host-default', cwd:f.cwd,
        resume:{agent, conversationId:crypto.randomUUID()}, validate:async()=>{}, launching:()=>{}}});
    expect(f.spawns).toHaveLength(3);
    for (const args of f.spawns) {
      expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
      expect(args).not.toContain('bypassPermissions');
      if (agent === 'codex') {
        expect(flag(args, '--ask-for-approval')).toBe('on-request');
        expect(flag(args, '--sandbox')).toBe('workspace-write');
      } else expect(flag(args, '--permission-mode')).toBe('default');
    }
  }
});

test('ON: a hard request starts Claude at high, a routine one at low, anything else at medium — before the prompt', async () => {
  const f = fixture();
  const hard = await f.start('claude', '두 창이 동시에 저장하면 데드락이 걸려요');
  expect(f.spawns[0]!.slice(1)).toEqual(['--session-id', hard.id, '--permission-mode', 'default', '--effort', 'high', '--', '두 창이 동시에 저장하면 데드락이 걸려요']);
  expect(await f.record(hard.id)).toMatchObject({sessionId: hard.id, agent: 'claude', tier: 'high', reason: 'concurrency', level: 'high', origin: 'launch', manual: false});
  await f.start('claude', 'fix the typo in README');
  expect(flag(f.spawns[1], '--effort')).toBe('low');
  await f.start('claude', 'add a settings toggle');
  expect(flag(f.spawns[2], '--effort')).toBe('medium');
  // The record never rides the wire summary: phone normalizers reject unknown keys.
  expect(Object.keys(hard)).not.toContain('effort');
});

test('OFF: no flag at all, and the record says why', async () => {
  const f = fixture({auto: false});
  const session = await f.start('claude', 'fix the deadlock');
  expect(f.spawns[0]!.includes('--effort')).toBe(false);
  expect(await f.record(session.id)).toMatchObject({skipped: 'off', manual: false});
  expect((await f.record(session.id)).level).toBeUndefined();
});

test('a task-aware Codex start selects the account-listed sibling and reasoning level only for that process',async()=>{
  for(const [model,prompt,selected,effort] of [
    ['gpt-6.2-sol','Diagnose a deadlock','gpt-6.2-astra','high'],
    ['gpt-6.2-astra','Fix the typo','gpt-6.2-sol','low'],
  ] as const){
    const f=fixture({codexCatalog:{model}});
    const persisted=readFileSync(f.configPath!,'utf8');
    const session=await f.start('codex',prompt);
    expect(f.spawns).toHaveLength(1);
    expect(flag(f.spawns[0],'-m')).toBe(selected);
    expect(f.spawns[0]).toContain(`model_reasoning_effort="${effort}"`);
    expect(f.spawns[0]?.at(-1)).toBe(prompt);
    expect(await f.record(session.id)).toMatchObject({level:effort,origin:'launch'});
    expect(readFileSync(f.configPath!,'utf8')).toBe(persisted);
    f.setAuto(false);
    await f.start('codex',prompt);
    expect(flag(f.spawns[1],'-m')).toBeNull();
  }
});

test('「모델 자동」 off (the default): a task-aware Codex start keeps the account model and still sizes the effort',async()=>{
  const f=fixture({codexCatalog:{model:'gpt-6.2-sol'},modelAuto:false});
  const session=await f.start('codex','Diagnose a deadlock');
  expect(flag(f.spawns[0],'-m')).toBeNull();
  expect(f.spawns[0]).toContain('model_reasoning_effort="high"');
  expect(await f.record(session.id)).toMatchObject({level:'high',origin:'launch'});
});

test('Codex preserves the account default when one model is hidden or the config layers disagree',async()=>{
  for(const settings of [{hidden:'gpt-6.2-astra'},{conflictingProjectModel:'gpt-6.2-astra'}]){
    const f=fixture({codexCatalog:{model:'gpt-6.2-sol',...settings}});
    await f.start('codex','Investigate a deadlock');
    expect(flag(f.spawns[0],'-m')).toBeNull();
    expect(f.spawns[0]).toContain('model_reasoning_effort="high"');
  }
  const fixed=fixture({codexCatalog:{model:'gpt-6.2-sol'}});
  await fixed.member('codex','Investigate a deadlock',{launchModel:{model:'gpt-6.2-sol'}});
  expect(flag(fixed.spawns[0],'-m')).toBe('gpt-6.2-sol');
});

test('no first request, a CLI command or an Antigravity model variant chosen at launch: no flag', async () => {
  const f = fixture();
  const empty = await f.start('claude');
  expect(f.spawns[0]!.includes('--effort')).toBe(false);
  expect(await f.record(empty.id)).toMatchObject({skipped: 'no-request'});
  const slash = await f.start('claude', '/compact');
  expect(f.spawns[1]!.includes('--effort')).toBe(false);
  expect(await f.record(slash.id)).toMatchObject({skipped: 'unclassified'});
  // agy 1.5.15's `--effort` is session-only and keeps the person's model family: auto passes it like Claude's.
  const agy = await f.start('agy', 'fix the deadlock');
  expect(f.spawns[2]!.slice(f.spawns[2]!.indexOf('--effort'), f.spawns[2]!.indexOf('--effort') + 2)).toEqual(['--effort', 'high']);
  expect(await f.record(agy.id)).toMatchObject({agent: 'agy', level: 'high', origin: 'launch'});
  // A model variant chosen at launch names its own level: auto adds nothing to it.
  const variant = await f.member('agy', 'fix the deadlock', {launchModel: {model: 'gemini-4-argon-high'}});
  expect(f.spawns[3]!.some(arg => /effort|reasoning/.test(arg))).toBe(false);
  expect(await f.record(variant.id)).toMatchObject({agent: 'agy', skipped: 'unsupported'});
});

test('Codex: -c model_reasoning_effort only for a proven catalog model; Hermes: chat --reasoning', async () => {
  const proven = fixture();
  await proven.start('codex', 'write the migration for the ports table');
  expect(proven.spawns[0]!).toContain('model_reasoning_effort="high"');
  expect(proven.spawns[0]!.indexOf('model_reasoning_effort="high"')).toBeLessThan(proven.spawns[0]!.indexOf('--'));
  const unknown = fixture({codex: {ok: false, why: 'model'}});
  const session = await unknown.start('codex', 'write the migration for the ports table');
  expect(unknown.spawns[0]!.some(arg => arg.includes('model_reasoning_effort'))).toBe(false);
  expect(await unknown.record(session.id)).toMatchObject({tier: 'high', skipped: 'model-unknown'});
  const hermes = fixture();
  await hermes.start('hermes', 'rename the variable');
  expect(hermes.spawns[0]!.slice(1, 5)).toEqual(['chat', '--cli', '--reasoning', 'low']);
  expect(hermes.spawns[0]!).not.toContain('--tui');
  expect(hermes.spawns[0]!.some(arg=>['--model','--provider','--yolo'].includes(arg))).toBe(false);
  const inherited = fixture({auto:false});
  await inherited.start('hermes', 'rename the variable');
  expect(inherited.spawns[0]!.slice(1)).not.toContain('--cli');
});

test('CLAUDE_CODE_EFFORT_LEVEL in the launch environment overrides the flag, so none is passed', async () => {
  const f = fixture({env: {CLAUDE_CODE_EFFORT_LEVEL: 'max'}});
  const session = await f.start('claude', 'fix the deadlock');
  expect(f.spawns[0]!.includes('--effort')).toBe(false);
  expect(await f.record(session.id)).toMatchObject({skipped: 'env-override'});
});

test('a restricted CS duty launch keeps its own rules; a history resume passes nothing', async () => {
  const f = fixture();
  const profile = {permissionMode: 'dontAsk' as const, tools: ['Read'], allowedTools: ['Read(./**)'], disallowedTools: []};
  const duty = (await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent: 'claude', cols: 80, rows: 24, prompt: 'fix the deadlock'}, undefined, {launchProfile: profile})).session!;
  expect(f.spawns[0]!.includes('--effort')).toBe(false);
  expect(await f.record(duty.id)).toMatchObject({skipped: 'restricted'});
  const resumed = (await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent: 'claude', cols: 80, rows: 24, accountId: 'host-default'}, undefined,
    {historyResume: {logicalConversationId: crypto.randomUUID(), accountId: 'host-default', cwd: f.cwd,
      resume: {agent: 'claude', conversationId: crypto.randomUUID()}, validate: async () => {}, launching: () => {}}})).session!;
  expect(f.spawns[1]!.includes('--effort')).toBe(false);
  expect(await f.record(resumed.id)).toMatchObject({skipped: 'history-resume'});
});

test('「다시 시작」 keeps the launch level; after the person changed effort it passes nothing', async () => {
  const f = fixture();
  const first = await f.start('claude', '왜 자꾸 빌드가 깨지지?');
  expect(flag(f.spawns[0], '--effort')).toBe('high');
  const second = await f.start('claude', undefined, {resumeFrom: first.id});
  expect(flag(f.spawns[1], '--effort')).toBe('high');
  expect(await f.record(second.id)).toMatchObject({tier: 'high', reason: 'unclear-failure', level: 'high', origin: 'restart', manual: false});
  // A native selection does not disable Auto; a restart reuses the prior task context.
  await f.service.perform({operation: 'input', requestId: crypto.randomUUID(), sessionId: second.id, data: '/effort\r'});
  expect(await f.record(second.id)).toMatchObject({manual: true});
  const third = await f.start('claude', undefined, {resumeFrom: second.id});
  expect(flag(f.spawns[2], '--effort')).toBe('high');
  expect(await f.record(third.id)).toMatchObject({manual: false, level: 'high'});
  // Turned OFF meanwhile: a restart of an auto session passes nothing either.
  const fourth = await f.start('claude', 'fix the deadlock');
  f.setAuto(false);
  await f.start('claude', undefined, {resumeFrom: fourth.id});
  expect(f.spawns[4]!.includes('--effort')).toBe(false);
});

test('a phone (remote authority) and a launch submission follow this Mac\'s setting', async () => {
  const f = fixture({journal: true});
  const authority: AiTerminalAuthority = {owner: 'internet:phone-1234', targets: new Set([TARGET])};
  f.service.setRemoteAccess(authority.owner, true);
  await f.start('claude', 'Check the search endpoint for SQL injection', {}, authority);
  expect(flag(f.spawns[0], '--effort')).toBe('high');
  const text = 'fix the typo in README\r', bytes = new TextEncoder().encode(text);
  const launched = await f.service.perform({operation: 'submission', requestId: crypto.randomUUID(), submission: {phase: 'single', id: 'launch-effort', bytes: bytes.length, digest: submissionDigest(bytes),
    data: Buffer.from(bytes).toString('base64'), launch: {targetId: TARGET, agent: 'claude', cols: 80, rows: 24}}});
  expect(launched.submission?.state).toBe('written');
  expect(flag(f.spawns[1], '--effort')).toBe('low');
  f.setAuto(false);
  await f.start('claude', 'fix the deadlock', {}, authority);
  expect(f.spawns[2]!.includes('--effort')).toBe(false);
});

test('restart plan: the replaced launch\'s tier is kept and the CLI-side checks run again', async () => {
  const {planWorkroomEffort} = await import('../src/workroomEffortSession');
  const base = {auto: true, restricted: false, historyResume: false, envOverride: false};
  const unknownCodex = {tier: 'high' as const, reason: 'migration' as const, manual: false, skipped: 'model-unknown' as const};
  expect(planWorkroomEffort({...base, agent: 'codex', previous: unknownCodex, codexAllowed: () => ['low', 'medium', 'high']}))
    .toEqual({tier: 'high', reason: 'migration', manual: false, level: 'high', origin: 'restart'});
  expect(planWorkroomEffort({...base, agent: 'codex', previous: unknownCodex, codexAllowed: () => null})).toMatchObject({skipped: 'model-unknown'});
  expect(planWorkroomEffort({...base, agent: 'claude', previous: {tier: 'low', reason: 'typo', level: 'low', manual: false}, envOverride: true})).toMatchObject({skipped: 'env-override'});
  expect(planWorkroomEffort({...base, agent: 'claude', previous: {manual: false, skipped: 'unclassified'}})).toEqual({manual: false, skipped: 'unclassified'});
  expect(planWorkroomEffort({...base, agent: 'claude', previous: {manual: false, skipped: 'off'}})).toEqual({manual: false, skipped: 'no-request'});
  expect(planWorkroomEffort({...base, agent: 'claude', previous: {manual: true, seen: 'max'}})).toEqual({manual: false, skipped: 'no-request'});
});

test('「더 올리기」 restart plan: only a raise the replaced launch actually ran at is raised again, at that level (review 2026-12-12)', async () => {
  const {planWorkroomEffort} = await import('../src/workroomEffortSession');
  type Previous = NonNullable<Parameters<typeof planWorkroomEffort>[0]['previous']>;
  const base = {auto: true, restricted: false, historyResume: false, envOverride: false, agent: 'claude' as const, claudeRaise: {model: 'claude-opus-5-5', thinkingOff: false}};
  const high = {tier: 'high' as const, reason: 'concurrency' as const, manual: false}, reasons = ['concurrency' as const];
  const level = (previous: Previous, raise = true) => planWorkroomEffort({...base, raise, previous}).level;
  // Ran at max, and at xhigh: the restart starts there.
  expect(planWorkroomEffort({...base, raise: true, previous: {...high, level: 'max', origin: 'runtime', seen: 'max', raise: {want: 'max', reasons, level: 'max'}}}))
    .toEqual({...high, level: 'max', origin: 'restart', raise: {want: 'max', reasons, level: 'max'}});
  expect(level({...high, level: 'xhigh', origin: 'launch', raise: {want: 'xhigh', reasons, level: 'xhigh'}})).toBe('xhigh');
  // Wanted max, the CLI took xhigh (its slider had no max): xhigh again, not the max it wanted.
  expect(level({...high, level: 'xhigh', origin: 'runtime', seen: 'xhigh', raise: {want: 'max', reasons, level: 'xhigh'}})).toBe('xhigh');
  // Wanted more but stayed at high — held, refused, or resolved and never applied: the restart starts at high.
  for (const held of ['model-change', 'cli-refused', 'thinking-unknown', 'model-unknown'] as const)
    expect(level({...high, level: 'high', origin: 'runtime', seen: 'high', raise: {want: 'max', reasons, level: 'high', held}})).toBe('high');
  expect(level({...high, level: 'high', origin: 'runtime', seen: 'high', raise: {want: 'max', reasons, level: 'max'}})).toBe('high');
  expect(level({...high, level: 'medium', origin: 'launch', seen: 'medium', raise: {want: 'xhigh', reasons, level: 'xhigh'}})).toBe('high');
  // Raised, then the person lowered it themselves: their change is not undone by a restart.
  expect(level({...high, manual: true, level: 'max', origin: 'runtime', seen: 'medium', raise: {want: 'max', reasons, level: 'max'}})).toBe('high');
  expect(level({...high, level: 'max', origin: 'runtime', seen: 'medium', raise: {want: 'max', reasons, level: 'max'}})).toBe('high');
  // The option turned off meanwhile: high, as before.
  expect(level({...high, level: 'max', origin: 'runtime', seen: 'max', raise: {want: 'max', reasons, level: 'max'}}, false)).toBe('high');
});

/** 팀 작전 (src/workroomTeam.ts): the brief's shared rules mention security, merging and conflicts for every member. */
const BRIEF = '[AgentsToZ 팀 작전 · 팀원 m1]\n규칙: 보안 키를 유출하지 말고, 충돌은 리더가 해결합니다.';

test('explicit model-specific efforts reach each CLI and remain pinned on restart', async () => {
  const f = fixture({auto:false, codex:{ok:true,model:'gpt-6.1-sol',allowed:['low','medium','high','xhigh','max']}});
  const claude = await f.member('claude', BRIEF, {launchModel:{model:'claude-opus-5-5'},launchEffort:{pinned:'max'}});
  expect(flag(f.spawns[0], '--model')).toBe('claude-opus-5-5');
  expect(flag(f.spawns[0], '--effort')).toBe('max');
  await f.member('codex', BRIEF, {launchModel:{model:'gpt-6.1-sol'},launchEffort:{pinned:'xhigh'}});
  expect(f.spawns[1]).toContain('model_reasoning_effort="xhigh"');
  await f.member('agy', BRIEF, {launchModel:{model:'gemini-4-argon-high'},launchEffort:{pinned:'high'}});
  expect(flag(f.spawns[2], '--model')).toBe('gemini-4-argon-high');
  expect(flag(f.spawns[2], '--effort')).toBe('high');
  await f.start('claude', undefined, {resumeFrom:claude.id});
  expect(flag(f.spawns[3], '--effort')).toBe('max');
});

test('a team member\'s pinned effort is passed whatever the Mac setting, kept by a restart and reported as a level without a tier', async () => {
  const f = fixture({auto: false});
  const pinned = await f.member('claude', BRIEF, {launchEffort: {pinned: 'low'}});
  expect(flag(f.spawns[0], '--effort')).toBe('low');
  const record = await f.record(pinned.id);
  expect(record).toMatchObject({level: 'low', origin: 'launch', manual: false});
  expect(record.tier).toBeUndefined();
  expect(Object.keys(record)).not.toContain('pinned');
  const restarted = await f.start('claude', undefined, {resumeFrom: pinned.id});
  expect(flag(f.spawns[1], '--effort')).toBe('low');
  expect(await f.record(restarted.id)).toMatchObject({level: 'low', origin: 'restart'});
  // A pinned Antigravity level is passed only by the host's team launch path.
  await f.member('agy', BRIEF, {launchEffort: {pinned: 'high'}});
  expect(flag(f.spawns[2], '--effort')).toBe('high');
  await expect(f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent: 'claude', cols: 80, rows: 24, resumeFrom: restarted.id},
    undefined, {launchEffort: {pinned: 'high'}})).rejects.toThrow('에포트 지정은 이 Mac의 새 워크룸 시작에만');
});

test('a team member on 「자동」 is classified by its task, not by the brief\'s shared rules', async () => {
  const f = fixture();
  await f.member('claude', BRIEF, {launchEffort: {requestText: 'rename the variable'}});
  expect(flag(f.spawns[0], '--effort')).toBe('low');
  await f.member('claude', BRIEF, {launchEffort: {requestText: 'fix the deadlock in the queue'}});
  expect(flag(f.spawns[1], '--effort')).toBe('high');
  // Without the task text the brief alone decides (its 보안 cue): the reason launchEffort carries the task.
  await f.start('claude', BRIEF);
  expect(flag(f.spawns[2], '--effort')).toBe('high');
});

test('Codex: a model the app chose is the one proven for effort; an unproven one passes no flag even when pinned', async () => {
  const f = fixture();
  await f.member('codex', BRIEF, {launchModel: {model: 'gpt-6.1-sol'}, launchEffort: {pinned: 'high'}});
  expect(f.proofs.at(-1)).toMatchObject({launchModel: 'gpt-6.1-sol'});
  expect(f.proofs.at(-1)!.args).not.toContain('-m');
  expect(f.spawns[0]!).toContain('model_reasoning_effort="high"');
  expect(flag(f.spawns[0], '-m')).toBe('gpt-6.1-sol');
  const unproven = fixture({codex: {ok: false, why: 'model'}});
  await expect(unproven.member('codex', BRIEF, {launchModel: {model: 'gpt-next-preview'}, launchEffort: {pinned: 'high'}})).rejects.toThrow('고정 에포트');
  expect(unproven.spawns).toHaveLength(0);
  const env = fixture({env: {CLAUDE_CODE_EFFORT_LEVEL: 'max'}});
  await expect(env.member('claude', BRIEF, {launchEffort: {pinned: 'medium'}})).rejects.toThrow('고정 에포트');
  expect(env.spawns).toHaveLength(0);
  const noThinking = fixture({env: {CLAUDE_CODE_DISABLE_THINKING: '1'}});
  await expect(noThinking.member('claude', BRIEF, {launchModel:{model:'claude-opus-5-5'}, launchEffort:{pinned:'max'}})).rejects.toThrow('thinking');
  expect(noThinking.spawns).toHaveLength(0);
});

test('Hermes with a known model and provider passes only a level its adapter carries (v0.20.5): Haiku on anthropic gets none', async () => {
  const haiku = {model: 'claude-haiku-5-5', provider: 'anthropic'};
  // 자동: anthropic_adapter.py sends no reasoning for a «haiku» model, so the badge must not claim a level was applied.
  const f = fixture();
  const auto = await f.member('hermes', BRIEF, {launchModel: haiku, launchEffort: {requestText: 'fix the deadlock in the queue'}});
  expect(f.spawns[0]!).not.toContain('--reasoning');
  expect(flag(f.spawns[0], '-m')).toBe('claude-haiku-5-5');
  const record = await f.record(auto.id);
  expect(record).toMatchObject({tier: 'high', skipped: 'model-unknown'});
  expect(record.level).toBeUndefined();
  // A restart keeps the same model, so it still passes nothing.
  await f.start('hermes', undefined, {resumeFrom: auto.id});
  expect(f.spawns[1]!).not.toContain('--reasoning');
  // A pin the adapter would drop is refused at start, like Codex's unproven model.
  await expect(f.member('hermes', BRIEF, {launchModel: haiku, launchEffort: {pinned: 'high'}})).rejects.toThrow('고정 에포트');
  expect(f.spawns).toHaveLength(2);
  // The same provider's Opus carries low…max verbatim, and a model on another provider keeps low/medium/high.
  await f.member('hermes', BRIEF, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}, launchEffort: {pinned: 'max'}});
  expect(flag(f.spawns[2], '--reasoning')).toBe('max');
  await f.member('hermes', BRIEF, {launchModel: {model: 'claude-haiku-5-5', provider: 'openrouter'}, launchEffort: {requestText: 'rename the variable'}});
  expect(flag(f.spawns[3], '--reasoning')).toBe('low');
  // Hermes on its configured model (unknown here) is unchanged: 자동 still passes its level.
  await f.start('hermes', 'rename the variable');
  expect(flag(f.spawns[4], '--reasoning')).toBe('low');
});

test('아젠투지봇 「알아서」: Claude auto mode and Codex never-ask in its sandbox, kept by a restart, refused elsewhere', async () => {
  const f = fixture();
  const claude = await f.member('claude', 'hello', {launchApproval: 'auto'});
  await f.start('claude', undefined, {resumeFrom: claude.id});
  await f.member('codex', 'hello', {launchApproval: 'auto'});
  expect(flag(f.spawns[0], '--permission-mode')).toBe('auto');
  expect(flag(f.spawns[1], '--permission-mode')).toBe('auto');
  expect(flag(f.spawns[2], '--ask-for-approval')).toBe('never');
  expect(flag(f.spawns[2], '--sandbox')).toBe('workspace-write');
  for (const args of f.spawns) {
    expect(args).not.toContain('bypassPermissions');
    expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox');
  }
  await expect(f.member('hermes', 'hello', {launchApproval: 'auto'})).rejects.toThrow('알아서');
  await expect(f.member('agy', 'hello', {launchApproval: 'auto'})).rejects.toThrow('알아서');
  await expect(f.member('claude', 'hello', {launchApproval: 'auto'}, {bypassPermissions: true})).rejects.toThrow('알아서');
  await expect(f.member('claude', 'hello', {launchApproval: 'never'})).rejects.toThrow('알아서');
  // Without the option nothing changes.
  await f.start('claude', 'plain');
  expect(flag(f.spawns.at(-1), '--permission-mode')).toBe('default');
});

// 「Hermes」 (2026-12-06): this Mac's panels reuse another Hermes session for a plain press only when the host names it plain
// (aiTerminalService.hermesPlainSessions, read through the local variants path). Plain is what the start recorded: no launch
// model of any kind, no restricted profile, and started by this Mac's person — not its automation, a community work thread or
// another community device. A restart keeps each of these.
test('plain Hermes: a start with no launch model is named plain, from this Mac or a phone; a variant or another AI never is', async () => {
  const f = fixture();
  const authority: AiTerminalAuthority = {owner: 'internet:phone-1234', targets: new Set([TARGET])};
  f.service.setRemoteAccess(authority.owner, true);
  const local = await f.start('hermes');
  const phone = await f.start('hermes', 'rename the variable', {}, authority);
  const variant = await f.start('hermes', undefined, {hermesVariant: 'codex'}, authority);
  await f.start('claude', 'rename the variable');
  expect(f.service.hermesPlainSessions()).toEqual([local.id, phone.id]);
  expect(f.service.hermesVariantSessions()).toEqual([{sessionId: variant.id, variant: 'codex'}]);
  // Only a running session is named: an ended one is never reused.
  await f.service.perform({operation: 'close', requestId: crypto.randomUUID(), sessionId: local.id});
  expect(f.service.hermesPlainSessions()).toEqual([phone.id]);
});

test('plain Hermes: a team member, pinned or not, an OPS worker and a restart of one are never named plain', async () => {
  const f = fixture();
  await f.member('hermes', BRIEF, {launchModel: {model: 'claude-haiku-5-5', provider: 'openrouter'}, launchEffort: {requestText: 'rename the variable'}});
  await f.member('hermes', BRIEF, {launchEffort: {requestText: 'rename the variable'}});
  const worker = await f.member('hermes', 'OPS 작업', {opsWorker: true});
  await f.member('hermes', 'OPS 작업', {opsWorker: 'ceo'});
  await f.start('hermes', undefined, {resumeFrom: worker.id});
  // An effort helper and an outside OPS question are Claude's or Codex's only: no such Hermes session exists.
  await expect(f.member('hermes', 'help', {effortHelper: true})).rejects.toThrow('에포트 도우미');
  await expect(f.member('hermes', 'question', {opsWorker: 'question'})).rejects.toThrow('OPS 질문');
  expect(f.spawns).toHaveLength(5);
  expect(f.service.hermesPlainSessions()).toEqual([]);
  // A pinned model that is not a variant's preset is not a variant either.
  expect(f.service.hermesVariantSessions()).toEqual([]);
  const plain = await f.start('hermes');
  expect(f.service.hermesPlainSessions()).toEqual([plain.id]);
  // What an MCP start reads about its caller (api-server.ts start-workroom-session): the worker's AI is automation, the
  // person's own session is not, and an unknown session is never taken for automation.
  expect(f.service.isForeignLaunch(worker.id)).toBe(true);
  expect(f.service.isForeignLaunch(plain.id)).toBe(false);
  expect(f.service.isForeignLaunch('no-such-session')).toBe(false);
});

test('plain Hermes: an 아젠투지봇, a community work thread and another community device start plain Hermes, none named plain', async () => {
  const f = fixture();
  await f.member('hermes', '봇 대화', {automation: true});
  const thread = await f.start('hermes', undefined, {bypassPermissions: false},
    {owner: 'thread:thread-1', targets: new Set([TARGET]), isActive: () => true, deviceConsentActive: () => true});
  await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: TARGET, agent: 'hermes', cols: 80, rows: 24},
    undefined, {receiptOwner: 'community:0b6c3f2e-6a4d-4c1e-9f5e-2d7a1b3c4d5e'});
  // Restarted from this Mac, the thread's session is still the thread's.
  await f.start('hermes', undefined, {resumeFrom: thread.id});
  expect(f.spawns).toHaveLength(4);
  // Each runs plain Hermes: no provider or model was pinned.
  for (const args of f.spawns) expect([flag(args, '--provider'), flag(args, '-m')]).toEqual([null, null]);
  expect(f.service.hermesPlainSessions()).toEqual([]);
  expect(f.service.hermesVariantSessions()).toEqual([]);
  const plain = await f.start('hermes');
  expect(f.service.hermesPlainSessions()).toEqual([plain.id]);
});

test('plain Hermes: a restarted variant keeps its variant, and a restarted plain session stays plain', async () => {
  const f = fixture();
  const authority: AiTerminalAuthority = {owner: 'internet:phone-1234', targets: new Set([TARGET])};
  f.service.setRemoteAccess(authority.owner, true);
  const variant = await f.start('hermes', undefined, {hermesVariant: 'claude'}, authority);
  const plain = await f.start('hermes');
  const variantAgain = await f.start('hermes', undefined, {resumeFrom: variant.id});
  const plainAgain = await f.start('hermes', undefined, {resumeFrom: plain.id});
  expect(flag(f.spawns[2], '--provider')).toBe('anthropic');
  expect(flag(f.spawns[3], '--provider')).toBeNull();
  expect(f.service.hermesVariantSessions()).toContainEqual({sessionId: variantAgain.id, variant: 'claude'});
  expect(f.service.hermesPlainSessions()).toEqual([plainAgain.id]);
});

test('plain Hermes: an automatic launch model is Codex\'s only, so the same task-aware Hermes start gets none and stays plain', async () => {
  const f = fixture({codexCatalog: {model: 'gpt-6.2-sol'}});
  await f.start('codex', 'Diagnose a deadlock');
  expect(flag(f.spawns[0], '-m')).toBe('gpt-6.2-astra');
  const hermes = await f.start('hermes', 'Diagnose a deadlock');
  expect(flag(f.spawns[1], '-m')).toBeNull();
  expect(f.service.hermesPlainSessions()).toEqual([hermes.id]);
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12) ────────────────────────────────────────────────
const TWO = 'RLS 정책을 바꾸는 마이그레이션에서 두 창이 동시에 저장하면 데드락이 걸려요';   // three categories, no depth cue → xhigh
const DEEP = '이 데드락의 근본 원인을 끝까지 찾아줘';                                      // one category + depth → xhigh
const MOST = '이 데드락 최대한 깊게 분석해줘';                                             // explicit max + one category → max
const PLAIN = '두 창이 동시에 저장하면 데드락이 걸려요';                                   // high, nothing more
const OPUS = {launchModel: {model: 'claude-opus-5-5'}};
const XHIGH_CODEX: CodexEffortModel = {ok: true, model: 'gpt-6.2-sol', allowed: ['low', 'medium', 'high', 'xhigh']};

test('「더 올리기」 ON: Claude on a model that keeps thinking on starts above high only for a request that needs it', async () => {
  const f = fixture({raise: 'default'});
  const two = await f.member('claude', TWO, OPUS);
  expect(flag(f.spawns[0], '--effort')).toBe('xhigh');
  expect(await f.record(two.id)).toMatchObject({tier: 'high', reason: 'concurrency', level: 'xhigh', origin: 'launch', manual: false});
  expect(f.view(two.id)).toMatchObject({raise: {mode: 'on'}, session: {tier: 'high', level: 'xhigh', raise: {reasons: ['concurrency', 'security', 'migration'], level: 'xhigh', applied: true}}});
  await f.member('claude', DEEP, OPUS);
  expect(flag(f.spawns[1], '--effort')).toBe('xhigh');
  const most = await f.member('claude', MOST, OPUS);
  expect(flag(f.spawns[2], '--effort')).toBe('max');
  expect(f.view(most.id).session?.raise).toEqual({reasons: ['concurrency'], level: 'max', applied: true});
  // A high request with nothing more, a medium and a low one are exactly what they were.
  const plain = await f.member('claude', PLAIN, OPUS);
  expect(flag(f.spawns[3], '--effort')).toBe('high');
  expect(f.view(plain.id).session?.raise).toBeUndefined();
  await f.member('claude', '이 함수 꼼꼼히 설명해줘', OPUS);
  expect(flag(f.spawns[4], '--effort')).toBe('medium');
  await f.member('claude', '오타를 꼼꼼히 고쳐줘', OPUS);
  expect(flag(f.spawns[5], '--effort')).toBe('low');
  // Nothing was saved by reading the default, and the record on the wire summary still has no effort key.
  expect(f.raise!.read()).toEqual({mode: 'on', source: 'default'});
  expect(Object.keys(two)).not.toContain('effort');
});

test('「더 올리기」 ON: Claude without proof that thinking stays on never goes above high, and says why', async () => {
  // The person's own default model is not known at launch.
  const unknown = fixture({raise: 'on'});
  const session = await unknown.start('claude', TWO);
  expect(flag(unknown.spawns[0], '--effort')).toBe('high');
  expect(await unknown.record(session.id)).toMatchObject({tier: 'high', level: 'high', origin: 'launch'});
  expect(unknown.view(session.id).session?.raise).toEqual({reasons: ['concurrency', 'security', 'migration'], held: 'thinking-unknown'});
  // A model whose thinking can be turned off, an alias, and Haiku.
  for (const model of ['claude-opus-4-8', 'claude-opus-5', 'opus', 'claude-haiku-5-5']) {
    const f = fixture({raise: 'on'});
    const s = await f.member('claude', MOST, {launchModel: {model}});
    expect(flag(f.spawns[0], '--effort')).toBe('high');
    expect(f.view(s.id).session?.raise).toEqual({reasons: ['concurrency'], held: 'thinking-unknown'});
  }
  // The launch environment disables thinking: the measured failure case, never risked.
  for (const env of [{CLAUDE_CODE_DISABLE_THINKING: '1'}, {MAX_THINKING_TOKENS: '0'}] as Record<string, string>[]) {
    const f = fixture({raise: 'on', env});
    const s = await f.member('claude', MOST, OPUS);
    expect(flag(f.spawns[0], '--effort')).toBe('high');
    expect(f.view(s.id).session?.raise).toEqual({reasons: ['concurrency'], held: 'thinking-unknown'});
  }
  // CLAUDE_CODE_EFFORT_LEVEL still overrides everything: no flag at all.
  const env = fixture({raise: 'on', env: {CLAUDE_CODE_EFFORT_LEVEL: 'low'}});
  await env.member('claude', MOST, OPUS);
  expect(env.spawns[0]!.includes('--effort')).toBe(false);
});

test('「더 올리기」 OFF, unreadable or absent on the host: every launch is argument for argument what it was', async () => {
  const baseline: Record<string, string[][]> = {};
  for (const raise of [undefined, 'off', 'unreadable', 'on'] as const) {
    const f = fixture({...(raise ? {raise} : {}), codex: XHIGH_CODEX});
    const ids: string[] = [];
    ids.push((await f.member('claude', MOST, OPUS)).id);
    ids.push((await f.member('codex', TWO, {})).id);
    ids.push((await f.member('hermes', MOST, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}})).id);
    ids.push((await f.start('agy', TWO)).id);
    // Session ids differ per launch; everything else is compared.
    baseline[raise ?? 'absent'] = f.spawns.map((args, i) => args.map(arg => arg === ids[i] ? '<session>' : arg));
    if (raise !== 'on') for (const id of ids) {
      expect((await f.record(id)).level).toBe('high');
      expect(f.view(id).session?.raise).toBeUndefined();
    }
    if (raise === 'unreadable') expect(f.view(ids[0]!).raise).toEqual({mode: 'off', unreadable: true});
    if (raise === 'off') expect(f.view(ids[0]!).raise).toEqual({mode: 'off'});
    if (raise === undefined) expect(f.view(ids[0]!).raise).toBeUndefined();
  }
  expect(baseline.off).toEqual(baseline.absent!);
  expect(baseline.unreadable).toEqual(baseline.absent!);
  expect(flag(baseline.absent![0], '--effort')).toBe('high');
  expect(baseline.absent![1]).toContain('model_reasoning_effort="high"');
  expect(flag(baseline.absent![2], '--reasoning')).toBe('high');
  // ON differs only in the level words.
  expect(flag(baseline.on![0], '--effort')).toBe('max');
  expect(baseline.on![1]).toContain('model_reasoning_effort="xhigh"');
  expect(flag(baseline.on![2], '--reasoning')).toBe('max');
  expect(baseline.on![3]).toEqual(baseline.absent![3]!);
  const words = (args: string[]) => args.map(arg => arg.replace(/\b(?:xhigh|max)\b/, 'high'));
  expect(baseline.on!.map(words)).toEqual(baseline.absent!.map(words));
});

test('「더 올리기」 ON: Codex gets only a level its config proof names for the model — max → xhigh → high', async () => {
  const xhigh = fixture({raise: 'on', codex: XHIGH_CODEX, modelAuto: false});
  const a = await xhigh.start('codex', TWO);
  expect(xhigh.spawns[0]!).toContain('model_reasoning_effort="xhigh"');
  expect(xhigh.view(a.id).session).toMatchObject({level: 'xhigh', raise: {level: 'xhigh', applied: true}});
  // Asked for the most, the model offers xhigh: one step down, never a level it does not list.
  const b = await xhigh.start('codex', MOST);
  expect(xhigh.spawns[1]!).toContain('model_reasoning_effort="xhigh"');
  expect(xhigh.view(b.id).session?.raise).toEqual({reasons: ['concurrency'], level: 'xhigh', applied: true});
  const all = fixture({raise: 'on', codex: {ok: true, model: 'gpt-5.6', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']}, modelAuto: false});
  await all.start('codex', MOST);
  expect(all.spawns[0]!).toContain('model_reasoning_effort="max"');
  await all.start('codex', TWO);
  expect(all.spawns[1]!).toContain('model_reasoning_effort="xhigh"');
  expect(all.spawns.flat().some(arg => arg.includes('ultra'))).toBe(false);
  // A model that lists nothing above high stays at high and says so.
  const plain = fixture({raise: 'on', modelAuto: false});
  const c = await plain.start('codex', MOST);
  expect(plain.spawns[0]!).toContain('model_reasoning_effort="high"');
  expect(plain.view(c.id).session).toMatchObject({level: 'high', raise: {reasons: ['concurrency'], held: 'model-unknown'}});
  // An unproven model passes no flag at all, as before.
  const unproven = fixture({raise: 'on', codex: {ok: false, why: 'model'}});
  const d = await unproven.start('codex', MOST);
  expect(unproven.spawns[0]!.some(arg => arg.includes('model_reasoning_effort'))).toBe(false);
  expect(await unproven.record(d.id)).toMatchObject({tier: 'high', skipped: 'model-unknown'});
});

test('「더 올리기」 and the model (real run F3, 2026-12-13): the model moves up first, then the raise is resolved for the new model', async () => {
  const levels = ['low', 'medium', 'high', 'xhigh'];
  // The account model is the one a high request would get anyway: no model change, so the raise applies.
  const same = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-astra', levels}});
  const kept = await same.start('codex', 'Diagnose a deadlock thoroughly');
  expect(flag(same.spawns[0], '-m')).toBeNull();
  expect(same.spawns[0]).toContain('model_reasoning_effort="xhigh"');
  expect(same.view(kept.id).session?.raise).toEqual({reasons: ['concurrency'], level: 'xhigh', applied: true});
  // 「모델 자동」 picks the sibling for this request; the raise is proven again for the sibling (its own config proof), not
  // capped at high — before 2026-12-13 a model change held it at high ('model-change').
  const moved = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-sol', levels}});
  const session = await moved.start('codex', 'Diagnose a deadlock thoroughly');
  expect(flag(moved.spawns[0], '-m')).toBe('gpt-6.2-astra');
  expect(moved.spawns[0]).toContain('model_reasoning_effort="xhigh"');
  expect(moved.view(session.id).session).toMatchObject({level: 'xhigh', raise: {reasons: ['concurrency'], level: 'xhigh', applied: true}});
  // The sibling's proof lists nothing above high: the request gets the new model at high, and says why.
  const flat = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-sol', levels: ['low', 'medium', 'high']}});
  const flatSession = await flat.start('codex', 'Diagnose a deadlock thoroughly');
  expect(flag(flat.spawns[0], '-m')).toBe('gpt-6.2-astra');
  expect(flat.spawns[0]).toContain('model_reasoning_effort="high"');
  expect(flat.view(flatSession.id).session).toMatchObject({level: 'high', raise: {reasons: ['concurrency'], held: 'model-unknown'}});
  // With 「모델 자동」 off, 「더 올리기」 still moves a raised request UP to the larger sibling (owner decision 2026-12-12).
  const off = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-sol', levels}, modelAuto: false});
  await off.start('codex', 'Diagnose a deadlock thoroughly');
  expect(flag(off.spawns[0], '-m')).toBe('gpt-6.2-astra');
  expect(off.spawns[0]).toContain('model_reasoning_effort="xhigh"');
  // …but never for a request that is not raised, and never down: a plain high request keeps the account model.
  const plain = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-sol', levels}, modelAuto: false});
  await plain.start('codex', '두 창이 동시에 저장하면 데드락이 걸려요');
  expect(flag(plain.spawns[0], '-m')).toBeNull();
  const routine = fixture({raise: 'on', codexCatalog: {model: 'gpt-6.2-astra', levels}, modelAuto: false});
  await routine.start('codex', '오타를 고쳐줘');
  expect(flag(routine.spawns[0], '-m')).toBeNull();
  // 「더 올리기」 off and 「모델 자동」 off: nothing moves.
  const none = fixture({raise: 'off', codexCatalog: {model: 'gpt-6.2-sol', levels}, modelAuto: false});
  await none.start('codex', 'Diagnose a deadlock thoroughly');
  expect(flag(none.spawns[0], '-m')).toBeNull();
});

test('「더 올리기」 ON: Hermes only on a model and provider this app chose; Antigravity is not raised', async () => {
  const f = fixture({raise: 'on'});
  await f.member('hermes', MOST, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}});
  expect(flag(f.spawns[0], '--reasoning')).toBe('max');
  await f.member('hermes', TWO, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}});
  expect(flag(f.spawns[1], '--reasoning')).toBe('xhigh');
  // Another provider's adapter carries low/medium/high only.
  const other = await f.member('hermes', MOST, {launchModel: {model: 'claude-opus-5-5', provider: 'openrouter'}});
  expect(flag(f.spawns[2], '--reasoning')).toBe('high');
  expect(f.view(other.id).session?.raise).toEqual({reasons: ['concurrency'], held: 'model-unknown'});
  // Hermes on its own configured model: unknown here, so high.
  const own = await f.start('hermes', MOST);
  expect(flag(f.spawns[3], '--reasoning')).toBe('high');
  expect(f.view(own.id).session?.raise).toEqual({reasons: ['concurrency'], held: 'model-unknown'});
  const agy = await f.start('agy', MOST);
  expect(flag(f.spawns[4], '--effort')).toBe('high');
  expect(f.view(agy.id).session?.raise).toEqual({reasons: ['concurrency'], held: 'model-unknown'});
});

test('「더 올리기」: a pin always wins, and a restart keeps what the replaced launch wanted while the option is still on', async () => {
  const f = fixture({raise: 'on'});
  // A person's pin (a team member's level) is never raised or lowered by the option.
  const pinned = await f.member('claude', MOST, {...OPUS, launchEffort: {pinned: 'medium'}});
  expect(flag(f.spawns[0], '--effort')).toBe('medium');
  expect(f.view(pinned.id).session?.raise).toBeUndefined();
  // A team member on 「자동」 is classified by its task text.
  await f.member('claude', BRIEF, {...OPUS, launchEffort: {requestText: MOST}});
  expect(flag(f.spawns[1], '--effort')).toBe('max');
  const first = await f.member('claude', TWO, OPUS);
  expect(flag(f.spawns[2], '--effort')).toBe('xhigh');
  const second = await f.start('claude', undefined, {resumeFrom: first.id});
  expect(flag(f.spawns[3], '--effort')).toBe('xhigh');
  expect(await f.record(second.id)).toMatchObject({tier: 'high', level: 'xhigh', origin: 'restart'});
  expect(f.view(second.id).session?.raise).toEqual({reasons: ['concurrency', 'security', 'migration'], level: 'xhigh', applied: true});
  // Turned off meanwhile: the restart is back at high, with nothing said about a raise.
  f.raise!.setMode('off');
  const third = await f.start('claude', undefined, {resumeFrom: second.id});
  expect(flag(f.spawns[4], '--effort')).toBe('high');
  expect(await f.record(third.id)).toMatchObject({tier: 'high', level: 'high', origin: 'restart'});
  expect(f.view(third.id)).toMatchObject({raise: {mode: 'off'}});
  expect(f.view(third.id).session?.raise).toBeUndefined();
  // And on again: read for every decision, no restart of the app needed.
  f.raise!.setMode('on');
  const fourth = await f.member('claude', DEEP, OPUS);
  expect(flag(f.spawns[5], '--effort')).toBe('xhigh');
  expect(Object.keys(await f.record(fourth.id))).not.toContain('raise');
});

test('「더 올리기」: a phone start follows this Mac’s option, and recommend mode passes no flag but advises the raised level', async () => {
  const f = fixture({raise: 'on', codex: XHIGH_CODEX, modelAuto: false});
  const authority: AiTerminalAuthority = {owner: 'internet:phone-1234', targets: new Set([TARGET])};
  f.service.setRemoteAccess(authority.owner, true);
  await f.start('codex', TWO, {}, authority);
  expect(f.spawns[0]!).toContain('model_reasoning_effort="xhigh"');
  const advise = fixture({raise: 'on', mode: 'recommend', codex: XHIGH_CODEX, modelAuto: false});
  const session = await advise.start('codex', TWO);
  expect(advise.spawns[0]!.some(arg => arg.includes('model_reasoning_effort'))).toBe(false);
  expect(advise.view(session.id).session).toMatchObject({skipped: 'recommend', advice: {tier: 'high', reason: 'concurrency'}, raise: {reasons: ['concurrency', 'security', 'migration'], level: 'xhigh'}});
  expect(advise.view(session.id).session?.raise?.applied).toBeUndefined();
  // Mode off: no decision at all, option or not.
  const off = fixture({raise: 'on', mode: 'off', codex: XHIGH_CODEX});
  const none = await off.start('codex', TWO);
  expect(off.spawns[0]!.some(arg => arg.includes('model_reasoning_effort'))).toBe(false);
  expect(off.view(none.id).session?.raise).toBeUndefined();
});

test('「더 올리기」: a team member on 「자동」 in this Mac’s Workroom follows the option; a start another device asked for never does', async () => {
  const f = fixture({raise: 'on', codex: XHIGH_CODEX, modelAuto: false});
  // The member's task text decides, exactly as it decides the tier.
  const member = await f.member('claude', BRIEF, {...OPUS, launchEffort: {requestText: TWO}});
  expect(flag(f.spawns[0], '--effort')).toBe('xhigh');
  expect(f.view(member.id).session?.raise).toEqual({reasons: ['concurrency', 'security', 'migration'], level: 'xhigh', applied: true});
  // Another community device's request arrives with that device's own policy: auto still applies, at most high.
  const policy = async () => ({mode: 'auto' as const, isAuthorized: () => true, beforeEffect: async () => true});
  const remote = await f.member('codex', TWO, {effortPolicy: policy, receiptOwner: 'community:0b6c3f2e-6a4d-4c1e-9f5e-2d7a1b3c4d5e'});
  expect(f.spawns[1]!).toContain('model_reasoning_effort="high"');
  expect(await f.record(remote.id)).toMatchObject({tier: 'high', level: 'high'});
  expect(f.view(remote.id).session?.raise).toBeUndefined();
  const remoteClaude = await f.member('claude', TWO, {...OPUS, effortPolicy: policy});
  expect(flag(f.spawns[2], '--effort')).toBe('high');
  expect(f.view(remoteClaude.id).session?.raise).toBeUndefined();
  // The same Codex start from this Mac's own person is raised.
  await f.start('codex', TWO);
  expect(f.spawns[3]!).toContain('model_reasoning_effort="xhigh"');
});
