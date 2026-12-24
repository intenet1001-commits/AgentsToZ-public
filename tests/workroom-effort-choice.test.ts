/**
 * agentstoz_use_set_workroom_effort (MCP 1.81.0): a person's session-only effort choice for another Workroom session.
 *
 * Real AiTerminalService, real native effort control (src/workroomEffortRuntime.ts), real MCP mapping and host parser;
 * only the PTY is fake — no CLI, model, installed app, Keychain or shared setting file is touched (the effort setting is
 * a temporary file under the fixture directory and HOME points there too).
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {submitWorkroomDraft} from '../src/workroomSubmissionClient';
import {changeWorkroomEffort} from '../src/workroomEffortRuntime';
import {workroomEffortBadgeText} from '../src/workroomEffortView';
import {
  holdWorkroomEffortChoice, releaseWorkroomEffortChoice, workroomEffortChoiceLevels, workroomEffortChoiceView,
  workroomEffortRestartBase, type WorkroomEffortChoiceInput,
} from '../src/workroomEffortChoice';
import {noteWorkroomEffortRequest, observeWorkroomEffortScreen, workroomEffortRecord, type WorkroomEffortState} from '../src/workroomEffortSession';
import {agentsToZUseWorkroomEffort} from '../src/agentstozUseWorkroomEffort';
import {AgentsToZUseControlError, parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {AGENTSTOZ_USE_MCP_TOOLS, WORKROOM_EFFORT_ASK_TIMEOUT_MS, agentsToZUseMcpActionForTool, agentsToZUseMcpTimeoutMs, handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';

const cleanup: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });

// ---------------------------------------------------------------- pure rules

const base = (over: Partial<WorkroomEffortChoiceInput> = {}): WorkroomEffortChoiceInput => ({
  sessionId: 'session-choice-0001', agent: 'codex', pid: 4242, inputRevision: 3, running: true,
  rows: ['› Ask Codex to do anything', '', '  gpt-6.1-sol high · 100% context left'], hasScreen: true,
  restricted: false, envOverride: false, thinkingOff: false, support: {claudeSessionPicker: true, codexDefaultKeys: true}, ...over,
});

describe('which levels a person may choose', () => {
  test('Claude 2.1.333 after its banner scrolled away: the last model the screen showed, labelled last-observed (live 2026-12-01)', () => {
    // The live screen after two turns: no banner, no effort row, only the transcript and an empty composer.
    const rows = ['❯ concurrency design review, answer \'ok\' only', '', '⏺ ok', '', '✻ Baked for 23s · done 오후 3:21', '', '─'.repeat(40), '❯', '─'.repeat(40),
      '  AgentsToZ-Workroom-QA[master]', '  ⏸ manual mode on'];
    const claude = {agent: 'claude' as const, rows, state: {manual: false, seen: 'high'}};
    const unknown = workroomEffortChoiceView(base(claude));
    expect(unknown).not.toHaveProperty('model');
    expect(unknown.choices).toEqual(['low', 'medium', 'high']);
    const remembered = workroomEffortChoiceView(base({...claude, observedModel: 'Opus 5.5'}));
    expect(remembered).toMatchObject({model: 'Opus 5.5', modelFrom: 'last-observed', current: 'high', currentFrom: 'last-observed'});
    expect(remembered.choices).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(remembered.binding).not.toBe(unknown.binding);
    // What the screen shows now always wins over the remembered model.
    const banner = ['▝▜██████▀  Sonnet 5.5 with medium effort · Claude Ultra', ...rows];
    expect(workroomEffortChoiceView(base({...claude, rows: banner, observedModel: 'Opus 5.5'}))).toMatchObject({model: 'Sonnet 5.5', modelFrom: 'screen'});
  });

  test('per CLI and model, never a level the session cannot take', () => {
    expect(workroomEffortChoiceLevels({agent: 'claude', thinkingOff: false}, 'Opus 5.5')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(workroomEffortChoiceLevels({agent: 'claude', thinkingOff: false, launchModel: {model: 'claude-sonnet-5-5'}})).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    // An unidentified Claude model, or thinking off: only what every Claude model takes.
    expect(workroomEffortChoiceLevels({agent: 'claude', thinkingOff: false}, 'some-future-model')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'claude', thinkingOff: true}, 'Opus 5.5')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'codex', thinkingOff: false}, 'unknown-codex-model')).toEqual(['low', 'medium', 'high']);
    // Codex: extra levels only where its config proof names the very model the screen shows.
    const proof = {model: 'gpt-6.1-terra', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const};
    const terra = workroomEffortChoiceLevels({agent: 'codex', thinkingOff: false, codexProof: proof}, 'GPT-6.1-Terra');
    expect(terra.slice(0, 3)).toEqual(['low', 'medium', 'high']);
    expect(terra.length).toBeGreaterThan(3);
    expect(workroomEffortChoiceLevels({agent: 'codex', thinkingOff: false}, 'gpt-6.1-terra')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'codex', thinkingOff: false, codexProof: proof}, 'gpt-6.1-sol')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'codex', thinkingOff: false, codexProof: {model: null, allowed: ['low', 'medium', 'high']}}, 'gpt-6.1-terra')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'hermes', thinkingOff: false, launchModel: {model: 'claude-haiku-5-5', provider: 'anthropic'}})).toEqual([]);
    // Antigravity: low/medium/high from its own picker (a level its model lacks is cancelled there); an Orchestrator's
    // level is its planner's, set in /model.
    expect(workroomEffortChoiceLevels({agent: 'agy', thinkingOff: false}, 'Gemini 4 Neon')).toEqual(['low', 'medium', 'high']);
    expect(workroomEffortChoiceLevels({agent: 'agy', thinkingOff: false}, 'Orchestrator · Gemini 4 Neon')).toEqual([]);
  });

  test('refusals say why, in a fixed order, and offer nothing to pick', () => {
    const reason = (over: Partial<WorkroomEffortChoiceInput>) => workroomEffortChoiceView(base(over));
    expect(reason({running: false}).unsupportedReason).toBe('not-running');
    // Antigravity: only where this host can put back the default model its picker saves.
    expect(reason({agent: 'agy', rows: ['? for shortcuts      auto · Gemini 4 Neon · high']}).unsupportedReason).toBe('cli-control-unavailable');
    expect(reason({agent: 'agy', agySettings: true, rows: ['? for shortcuts      auto · Gemini 4 Neon · high']})).toMatchObject({supported: true, current: 'high', model: 'Gemini 4 Neon', choices: ['low', 'medium', 'high']});
    expect(reason({agent: 'agy', agySettings: true, rows: ['esc to cancel   auto · Orchestrator · Gemini 4 Neon · high']}).unsupportedReason).toBe('model-no-effort');
    expect(reason({restricted: true}).unsupportedReason).toBe('restricted');
    expect(reason({state: {manual: false, pinned: 'high', level: 'high'}}).unsupportedReason).toBe('team-pinned');
    const low = {manual:false,pinned:'low',level:'low'} as const;
    expect(reason({state:low}).unsupportedReason).toBe('team-pinned');
    expect(reason({effortHelper:true,state:low})).toMatchObject({unsupportedReason:'effort-helper', supported:false, choices:[]});
    expect(reason({agent: 'claude', envOverride: true, rows: []}).unsupportedReason).toBe('env-override');
    expect(reason({support: {claudeSessionPicker: true, codexDefaultKeys: false}}).unsupportedReason).toBe('cli-control-unavailable');
    expect(reason({agent: 'hermes', launchModel: {model: 'claude-haiku-5-5', provider: 'anthropic'}}).unsupportedReason).toBe('model-no-effort');
    expect(reason({hasScreen: false, rows: null}).unsupportedReason).toBe('screen-unavailable');
    // No level to count a change from or to read back: refused at the read, before the person is asked.
    expect(reason({rows: ['› Ask Codex to do anything']}).unsupportedReason).toBe('effort-not-shown');
    // An earlier unknown outcome on this process: refused at the read, naming the request to check.
    expect(reason({outcomeUnknown: 'choice-earlier-0001'})).toMatchObject({unsupportedReason: 'previous-outcome-unknown', originalRequestId: 'choice-earlier-0001', choices: []});
    expect(reason({running: false, outcomeUnknown: 'choice-earlier-0001'}).unsupportedReason).toBe('not-running');
    for (const over of [{running: false}, {agent: 'agy' as const}, {restricted: true}]) {
      const view = reason(over);
      expect(view.supported).toBe(false); expect(view.choices).toEqual([]); expect(view.unsupportedText).toBeTruthy();
    }
  });

  test('current says where it came from: the screen now, or the level last observed there', () => {
    expect(workroomEffortChoiceView(base({}))).toMatchObject({current: 'high', currentFrom: 'screen', supported: true});
    const launchModel = {model: 'gpt-6.1-sol'};
    const hidden = workroomEffortChoiceView(base({launchModel, rows: ['› Ask Codex to do anything'], state: {manual: false, seen: 'medium'}}));
    expect(hidden).toMatchObject({model: 'gpt-6.1-sol', current: 'medium', currentFrom: 'last-observed', supported: true});
    // The same model and level from the screen or from the last observation is the same binding.
    expect(hidden.binding).toBe(workroomEffortChoiceView(base({launchModel, rows: ['  gpt-6.1-sol medium · 100% context left'], state: {manual: false, seen: 'medium'}})).binding);
  });

  test('the binding changes with the process, account, model, shown effort, held choice or input — and with nothing else', () => {
    const binding = (over: Partial<WorkroomEffortChoiceInput>) => workroomEffortChoiceView(base(over)).binding;
    const first = binding({});
    expect(first).toMatch(/^[a-f0-9]{32}$/);
    expect(binding({})).toBe(first);
    // The same screen with other transcript rows above it does not move it.
    expect(binding({rows: ['• Ran tests', '› Ask Codex to do anything', '', '  gpt-6.1-sol high · 100% context left']})).toBe(first);
    for (const over of [
      {pid: 4243}, {sessionId: 'session-choice-0002'}, {accountId: 'acct-12345678'}, {inputRevision: 4},
      {rows: ['› Ask Codex to do anything', '', '  gpt-6.1-sol medium · 100% context left']},
      {rows: ['› Ask Codex to do anything', '', '  gpt-6.1-terra high · 100% context left']},
      {state: {manual: false, chosen: {level: 'high' as const, requestId: 'req-00000001', at: 'x', replaced: {}}}},
    ]) expect(binding(over)).not.toBe(first);
  });
});

describe('priority and lifetime of a held choice', () => {
  const auto = (): WorkroomEffortState => ({manual: false, tier: 'medium', reason: 'standard', level: 'medium', origin: 'launch', seen: 'medium'});

  test('holding replaces the automatic decision and the record carries no new key; release restores it', () => {
    const state = auto();
    holdWorkroomEffortChoice(state, 'high', 'req-hold-0001', '2026-11-03T00:00:00.000Z');
    expect(state).toMatchObject({level: 'high', origin: 'runtime', seen: 'high', manual: false, runtimeStatus: 'applied'});
    expect(state.tier).toBeUndefined();
    const record = workroomEffortRecord('session-choice-0001', 'codex', state);
    expect(Object.keys(record)).not.toContain('chosen');
    expect(Object.keys(record).sort()).toEqual(['agent', 'level', 'manual', 'origin', 'runtimeStatus', 'seen', 'sessionId']);
    // Shown like a pinned level: requested, and what the CLI shows.
    expect(workroomEffortBadgeText({...record, mode: 'auto'} as any)).toBe(`에포트 요청 · 높음 · CLI 표시 높음`);
    // A second choice keeps the first replaced decision, so a release restores the automatic one, not the first choice.
    holdWorkroomEffortChoice(state, 'low', 'req-hold-0002', '2026-11-03T00:00:01.000Z');
    releaseWorkroomEffortChoice(state);
    expect(state).toMatchObject({tier: 'medium', reason: 'standard', level: 'medium', origin: 'launch'});
    expect(state.chosen).toBeUndefined(); expect(state.runtimeStatus).toBeUndefined();
  });

  test('auto neither advises nor decides while a choice holds', () => {
    const state = auto();
    holdWorkroomEffortChoice(state, 'low', 'req-hold-0003', 'x');
    noteWorkroomEffortRequest(state, 'codex', '보안 취약점을 분석하고 전체 아키텍처를 다시 설계해 줘', true, 'x');
    expect(state.advice).toBeUndefined();
    expect(state.level).toBe('low');
  });

  test('a native change in the CLI wins: the choice ends and is recorded as the person\'s own setting', () => {
    const state = auto();
    holdWorkroomEffortChoice(state, 'high', 'req-hold-0004', 'x');
    observeWorkroomEffortScreen(state, 'codex', ['› Ask Codex to do anything', '  gpt-6.1-sol high · 100% context left']);
    expect(state.chosen?.level).toBe('high'); expect(state.manual).toBe(false);
    observeWorkroomEffortScreen(state, 'codex', ['› Ask Codex to do anything', '  gpt-6.1-sol low · 100% context left']);
    expect(state.chosen).toBeUndefined();
    expect(state.manual).toBe(true);
    expect(state.seen).toBe('low');
  });

  test('a restart plans from what the choice replaced; the live state keeps its choice', () => {
    const state = auto();
    holdWorkroomEffortChoice(state, 'high', 'req-hold-0005', 'x');
    const restart = workroomEffortRestartBase(state)!;
    expect(restart.chosen).toBeUndefined();
    expect(restart).toMatchObject({tier: 'medium', level: 'medium', origin: 'launch'});
    expect(state.chosen?.level).toBe('high');
    expect(workroomEffortRestartBase(undefined)).toBeUndefined();
  });
});

// ---------------------------------------------------------------- the host, with a fake PTY

const codexScreen = (level: string, composer = 'Ask Codex to do anything',model='gpt-6.1-sol') =>
  `\x1b[2J\x1b[H• Done.\r\n\r\n› ${composer}\r\n\r\n  ${model} ${level} · 100% context left\x1b[3;${composer === 'Ask Codex to do anything' ? 3 : 3 + composer.length}H`;
const CODEX_ORDER = ['low', 'medium', 'high', 'xhigh'];
type Respond = (text: string, emit: (screen: string) => void) => void;
/** Codex's native reasoning shortcuts: ESC , lowers one step, ESC . raises one, and the footer repaints. */
const codexCli = (start: string, options: {silent?: boolean} = {}) => {
  const cli = {level: start, respond: ((text, emit) => {
    if (text !== '\x1b,' && text !== '\x1b.') return;
    if (options.silent) return;
    cli.level = CODEX_ORDER[CODEX_ORDER.indexOf(cli.level) + (text === '\x1b,' ? -1 : 1)]!;
    emit(codexScreen(cli.level));
  }) as Respond};
  return cli;
};
const codexShortcuts = (start: string, options: {silent?: boolean} = {}): Respond => codexCli(start, options).respond;

function host(screen: string, options: {respond?: Respond; agent?: 'codex' | 'claude' | 'hermes' | 'agy'; env?: Record<string, string>; codexConversation?:string; resumedScreen?: string; shortWriteText?:string;hermesCatalog?:boolean;hermesSessionModelEffort?:true;codexCatalog?:boolean;onResume?:()=>void;beforeTaskWrite?:()=>void;modelAuto?:boolean;timeouts?:(number|undefined)[]} = {}) {
  const agent = options.agent ?? 'codex';
  const root = mkdtempSync(join(tmpdir(), 'effort-choice-'));
  if(options.hermesCatalog){
    const profile=join(root,'.hermes');mkdirSync(profile);
    writeFileSync(join(profile,'provider_models_cache.json'),JSON.stringify({anthropic:{at:Date.now()/1000,fp:'0'.repeat(16),models:['claude-opus-5-5','claude-sonnet-5-5']}}));
  }
  const store = new WorkroomConversationJournal(root), setting = createWorkroomEffortSetting(root);
  if(options.codexCatalog){
    const codexHome=join(root,'.codex');mkdirSync(codexHome);
    const models=['gpt-6.2-sol','gpt-6.2-astra'].map(slug=>({slug,display_name:slug,visibility:'list',supported_reasoning_levels:CODEX_ORDER.map(effort=>({effort}))}));
    writeFileSync(join(codexHome,'models_cache.json'),JSON.stringify({models}));
  }
  const clock = {now: 3_000_000};
  const writes: string[] = [];
  const launches:string[][]=[];
  let emit: (screen: string) => void = () => {};
  let pid = 720_000;
  const exits = new Map<number, () => void>();
  const service = new AiTerminalService({
    signalGroup: target => exits.get(target)?.(),
    submissions: () => store, effortAuto: setting, modelAuto: {get: () => options.modelAuto ?? true}, resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/' + agent,
    threadInput:async()=>{options.beforeTaskWrite?.();return undefined;},
    activitySampler: false, activityClock: () => clock.now, env: {HOME: root, PATH: '/usr/bin', ...options.env},
    resume: async () => {options.onResume?.();return options.codexConversation?{agent:'codex',conversationId:options.codexConversation}:null;},
    codexEffortModel: ({launchModel}) => ({ok: true, model: launchModel??'gpt-6.1-sol', allowed: ['low', 'medium', 'high']}),
    effortRuntimeSupport: () => ({claudeSessionPicker: agent === 'claude', codexDefaultKeys: agent === 'codex', hermesSessionModelEffort:options.hermesSessionModelEffort}),
    effortRuntime: control => (options.timeouts?.push(control.timeoutMs), changeWorkroomEffort({...control, idle: () => true})),
    spawn: (args, o: any) => {
      launches.push([...args]);
      let exit!: (n: number) => void;
      const exited = new Promise<number>(r => { exit = r; });
      emit = text => o.terminal.data(null, new TextEncoder().encode(text));
      const resumedModel=args.includes('resume')&&args.includes('-m')?args[args.indexOf('-m')+1]:undefined;
      const resumedLevel=args.find(arg=>arg.startsWith('model_reasoning_effort='))?.split('"')[1]??'high';
      queueMicrotask(() => emit(resumedModel?(options.resumedScreen??codexScreen(resumedLevel,undefined,resumedModel)):screen));
      const end = () => { o.terminal.exit?.(); exit(143); };
      exits.set(++pid, end);
      return {pid, exited, kill: end,
        terminal: {write: (text: string) => { writes.push(text); options.respond?.(text, emit); return text===options.shortWriteText?1:Buffer.byteLength(text); }, resize() {}, close() {}}} as any;
    },
  });
  cleanup.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  const start = async (resumeFrom?: string) => {
    const r = await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'project-choice-0001', agent, cols: 100, rows: 28, ...(resumeFrom ? {resumeFrom} : {})});
    await Bun.sleep(30);
    return r.session!;
  };
  const send = (sessionId: string, text: string, id: string) => submitWorkroomDraft({id, sessionId, text: text + '\r', prepared: () => {},
    request: r => service.perform({...r, requestId: crypto.randomUUID()})});
  const native = async (text: string) => { emit(text); clock.now += 50; await Bun.sleep(10); await service.sampleActivity(); };
  const record = async (sessionId: string) => (await service.performEffort({operation: 'effort', sessionIds: [sessionId]})).effort.sessions[0]!;
  const settle=async()=>{clock.now+=6000;await service.sampleActivity();};
  return {service, writes, launches, start, send, native, record, settle, root, emit: (text: string) => emit(text)};
}

describe('the host applies a person\'s choice through the CLI\'s own session-only control', () => {
  test('「모델 자동」 off (the default): Live never resumes a Codex conversation on another model',async()=>{
    const f=host(codexScreen('medium',undefined,'gpt-6.2-sol'),{codexConversation:'019ed700-c0de-7c0d-8000-000000000043',codexCatalog:true,modelAuto:false});
    const start=await f.start();await f.settle();
    const authority={owner:'live-test-device',targets:new Set([start.targetId]),deviceConsentActive:()=>true};
    expect(await f.service.prepareLiveCodexTurn({requestId:'live-reviewed-model-off1',sessionId:start.id,targetId:start.targetId,
      text:'Investigate a deadlock\r',revision:0,authority})).toBeNull();
    expect(f.launches).toHaveLength(1);
    expect(f.writes).toEqual([]);
  });

  test('Live auto keeps the native Codex conversation and writes one reviewed instruction after the screen confirms the new model',async()=>{
    const conversation='019ed700-c0de-7c0d-8000-000000000042';
    const f=host(codexScreen('medium',undefined,'gpt-6.2-sol'),{codexConversation:conversation,codexCatalog:true});
    const start=await f.start();await f.settle();
    const authority={owner:'live-test-device',targets:new Set([start.targetId]),deviceConsentActive:()=>true};
    const request={requestId:'live-reviewed-model-0001',sessionId:start.id,targetId:start.targetId,text:'Investigate a deadlock\r',revision:0,authority};
    const applied=(await f.service.prepareLiveCodexTurn(request))!;
    expect(applied.sessionId).not.toBe(start.id);
    expect(applied.transition).toMatchObject({previousModel:'gpt-6.2-sol',previousEffort:'medium',model:'gpt-6.2-astra',effort:'high',verification:'cli-screen'});
    expect(f.launches[1]).toContain(conversation);
    expect(f.writes).toEqual([]);
    const repeat=(await f.service.prepareLiveCodexTurn(request))!;
    expect(repeat.sessionId).toBe(applied.sessionId);
    await expect(f.service.prepareLiveCodexTurn({...request,text:'Investigate a race condition\r'})).rejects.toMatchObject({code:'REQUEST_ID_CONFLICT'});
    for(const result of [applied,repeat])await f.service.submitReviewed(request.requestId,result.sessionId,request.text,result.revision,authority,[],result.beforeInput);
    expect(f.launches).toHaveLength(2);
    expect(f.writes.join('')).toBe(request.text);
    expect(f.service.workspaceEffort({targetId:start.targetId,sessionId:applied.sessionId,effortTransition:true}).session?.transition).toMatchObject({nextRequestWritten:true});
    expect((await f.service.effortChoice(applied.sessionId,start.targetId)).chosen).toBeUndefined();
  });

  test('Live auto does not close a Codex conversation if the device loses its grant while resolving the original session',async()=>{
    let granted=true;
    const f=host(codexScreen('medium',undefined,'gpt-6.2-sol'),{codexConversation:'019ed700-c0de-7c0d-8000-000000000042',codexCatalog:true,onResume:()=>{granted=false;}});
    const s=await f.start();await f.settle();
    await expect(f.service.prepareLiveCodexTurn({requestId:'live-model-revoked',sessionId:s.id,targetId:s.targetId,text:'Investigate a deadlock\r',revision:0,
      authority:{owner:'live-test-device',targets:new Set([s.targetId]),deviceConsentActive:()=>granted}})).rejects.toMatchObject({code:'NOT_SENT',typed:false});
    expect(f.launches).toHaveLength(1);expect(f.writes).toEqual([]);
    expect(f.service.inspectSession(s.id,s.targetId).state).toBe('running');
  });

  test('Live holds the original instruction on a Codex startup question and reads back the same automatic selection later',async()=>{
    const f=host(codexScreen('medium',undefined,'gpt-6.2-sol'),{codexConversation:'019ed700-c0de-7c0d-8000-000000000042',codexCatalog:true,
      resumedScreen:'\x1b[2J\x1b[H  Hooks need review\r\n\r\n› 1. Review hooks\r\n  2. Trust all\r\n  3. Continue without trusting'});
    const s=await f.start();await f.settle();
    const authority={owner:'live-test-device',targets:new Set([s.targetId]),deviceConsentActive:()=>true};
    let resumed:string|undefined;
    const request={requestId:'live-model-startup-question',sessionId:s.id,targetId:s.targetId,text:'Investigate a deadlock\r',revision:0,authority,
      onResumed:(id:string)=>{resumed=id;}};
    await expect(f.service.prepareLiveCodexTurn(request)).rejects.toMatchObject({code:'OUTCOME_UNKNOWN'});
    expect(resumed).toBe(f.service.continuationOf(s.id)!);
    expect(f.writes).toEqual([]);
    await f.native(codexScreen('high',undefined,'gpt-6.2-astra'));
    const confirmed=(await f.service.prepareLiveCodexTurn(request))!;
    expect(confirmed.sessionId).toBe(resumed!);
    expect(f.launches).toHaveLength(2);
    expect(f.writes).toEqual([]);
  });

  test.each(['anthropic','openrouter'])('a reviewed Hermes Live request leaves the active provider intact (%s)',async provider=>{
    let model='claude-opus-5-5',level='high',draft='';
    let history:string[]=[];
    const frame=()=>`\x1b[?1049h\x1b[2J\x1b[H${[...history,` ⚕ ${model} │ ctx --`,' ─ ready │ Hermes','───────',`❯ ${draft}`,'───────'].join('\r\n')}\x1b[${history.length+4};${draft.length+3}H`;
    const command='/model claude-sonnet-5-5 --provider anthropic --session --reasoning low';
    const f=host(frame(),{agent:'hermes',hermesCatalog:true,hermesSessionModelEffort:true,respond:(text,emit)=>{
      if(text!=='\r'){draft=text;emit(frame());return;}
      if(draft==='/status '){
        history=['Hermes CLI Status','Session ID: live_hermes_0001',`Model: ${model} (${provider})`,`Reasoning: ${level} (display: off)`,'Agent Running: No'];
      }else if(draft===command){
        model='claude-sonnet-5-5';level='low';history=[`model → ${model}`];
      }else if(draft==='/reasoning low'){
        level='low';history=["✓ Reasoning effort set to 'low' (session only — add --global to persist)"];
      }
      draft='';emit(frame());
    }});
    const s=await f.start();await f.settle();
    const authority={owner:'live-hermes-fixture',targets:new Set([s.targetId]),deviceConsentActive:()=>true};
    const send=()=>f.service.submitReviewed('live-hermes-auto-0001',s.id,'Fix the typo\r',0,authority);
    const receipt=await send();
    expect(await send()).toBeUndefined();
    expect(f.launches).toHaveLength(1);
    if(provider==='anthropic')expect(receipt).toMatchObject({model:'claude-sonnet-5-5',effort:'low',nextRequestWritten:true});
    expect(f.writes.filter(text=>text.startsWith('/model'))).toEqual(provider==='anthropic'?[command]:[]);
    expect(f.writes.filter(text=>text.startsWith('/reasoning'))).toEqual(provider==='anthropic'?[]:['/reasoning low']);
    expect(f.writes.filter(text=>text==='Fix the typo')).toHaveLength(1);
    if(provider==='anthropic')expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortTransition:true}).session?.transition)
      .toMatchObject({previousModel:'claude-opus-5-5',model:'claude-sonnet-5-5',effort:'low',nextRequestWritten:true});
  });

  test.each([false,true])('Antigravity Live applies the offered pair and protects the final composer (human input: %s)',async humanInput=>{
    const models=['Claude Opus 5.5','Claude Sonnet 5.5'],levels=['low','medium','high'];
    const enter='\r',down='\x1b[B',left='\x1b[D';
    const original='{"model":"Claude Opus 5.5 (Medium)","personal":true}\n';
    let model=0,level=2,index=0,pick=2,draft='',pickerOpen=false;
    const frame=()=>{
      const rows=pickerOpen?['Switch Model',
        ...models.map((label,i)=>(index===i?'> ':'  ')+label+(i===model?'    (current)':'')),
        '  Effort ◂ '+levels.map((_,i)=>i===pick?'◉':i<pick?'●':'○').join('━━━')+' ▸','  '+levels.join('        '),
        'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back']
        :['? for shortcuts    plan · '+models[model]+' · '+levels[level],'> '+draft];
      return '\x1b[2J\x1b[H'+rows.join('\r\n')+`\x1b[${rows.length};${draft.length+3}H`;
    };
    const f=host(frame(),{agent:'agy',env:{AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC:'1'},beforeTaskWrite:()=>{
      if(humanInput){draft='A person is editing this';f.emit(frame());}
    },respond:(text,emit)=>{
      if(pickerOpen){
        if(text===down)index++;
        else if(text===left)pick--;
        else if(text===enter){
          model=index;level=pick;pickerOpen=false;
          writeFileSync(settings,JSON.stringify({model:`${models[model]} (${levels[level]})`,personal:true}));
        }
      }else if(text===enter){
        if(draft==='/model')pickerOpen=true;
        else if(draft==='Fix the typo')expect(readFileSync(settings,'utf8')).toBe(original);
        draft='';
      }else draft=text;
      emit(frame());
    }});
    const dir=join(f.root,'.gemini','antigravity-cli'),settings=join(dir,'settings.json');
    mkdirSync(dir,{recursive:true});writeFileSync(settings,original);
    const s=await f.start();await f.settle();
    const authority={owner:'live-agy-fixture',targets:new Set([s.targetId]),deviceConsentActive:()=>true};
    const send=()=>f.service.submitReviewed('live-agy-auto-0001',s.id,'Fix the typo\r',0,authority);
    if(humanInput)await expect(send()).rejects.toThrow('원래 지시는 보내지 않았습니다');
    else{await send();await send();}
    expect(f.launches).toHaveLength(1);
    expect(f.writes.filter(text=>text==='Fix the typo')).toHaveLength(humanInput?0:1);
    expect(readFileSync(settings,'utf8')).toBe(original);
    const transition=f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortTransition:true}).session?.transition;
    expect(transition).toMatchObject({previousModel:'Claude Opus 5.5',model:'Claude Sonnet 5.5',effort:'low'});
    expect(transition?.nextRequestWritten).toBe(humanInput?undefined:true);
  });

  test('a Codex pair resumes the same proven conversation with process-local flags and no prompt',async()=>{
    const conversation='019ed700-c0de-7c0d-8000-000000000042';
    const f=host(codexScreen('medium'),{codexConversation:conversation}),s=await f.start();
    await f.settle();
    const read=await f.service.effortChoice(s.id,s.targetId);
    const request={sessionId:s.id,targetId:s.targetId,level:'high' as const,binding:read.binding,
      requestId:'codex-pair-0001',selection:{model:'GPT-6.1-Terra',modelId:'gpt-6.1-terra'}};
    const result=await f.service.chooseEffort(request);
    expect(result).toMatchObject({transition:{model:'gpt-6.1-terra',effort:'high',previousModel:'gpt-6.1-sol',previousEffort:'medium',appliesFrom:'next-request'}});
    expect(result.sessionId).not.toBe(s.id);
    const args=f.launches[1]!;
    expect(args.slice(args.indexOf('resume'),args.indexOf('resume')+2)).toEqual(['resume',conversation]);
    expect(args).toContain('gpt-6.1-terra');
    expect(args).toContain('model_reasoning_effort="high"');
    expect(f.writes).toEqual([]);
    const target={targetId:s.targetId,sessionId:result.sessionId!};
    expect(f.service.workspaceEffort(target).session?.transition).toBeUndefined();
    expect(f.service.workspaceEffort({...target,effortTransition:true}).session?.transition).toMatchObject({
      previousModel:'gpt-6.1-sol', previousEffort:'medium',model:'gpt-6.1-terra',effort:'high',verification:'cli-screen',
    });
    expect(f.service.workspaceEffort({...target,effortTransition:true}).session?.transition?.nextRequestWritten).toBeUndefined();
    // The MCP read carries the same transition as the panel's receipt.
    expect(f.service.effortReceipt(target.sessionId,target.targetId).session?.transition).toMatchObject({previousModel:'gpt-6.1-sol',model:'gpt-6.1-terra'});
    expect(await f.service.chooseEffort(request)).toEqual(result);
    expect(f.launches).toHaveLength(2);
    await f.settle();
    await f.send(target.sessionId,'계속 테스트해 줘.','codex-pair-next-0001');
    expect(f.service.workspaceEffort({...target,effortTransition:true}).session?.transition).toMatchObject({
      model:'gpt-6.1-terra',effort:'high',nextRequestWritten:true,
    });
  });

  test('a Codex pair without a proven saved conversation leaves the existing terminal running',async()=>{
    const f=host(codexScreen('medium')),s=await f.start();
    const read=await f.service.effortChoice(s.id,s.targetId);
    await expect(f.service.chooseEffort({sessionId:s.id,targetId:s.targetId,level:'high',binding:read.binding,
      requestId:'codex-pair-no-target',selection:{model:'GPT-6.1-Terra',modelId:'gpt-6.1-terra'}})).rejects.toMatchObject({code:'UNSUPPORTED',typed:false});
    expect(f.launches).toHaveLength(1);
    expect(f.writes).toEqual([]);
  });
  test('a Codex startup prompt can settle the original receipt after the selected pair becomes visible', async () => {
    const f = host(codexScreen('medium'), {
      codexConversation: '019ed700-c0de-7c0d-8000-000000000042',
      resumedScreen: '\x1b[2J\x1b[H  Hooks need review\r\n\r\n› 1. Review hooks',
    });
    const s = await f.start();
    await f.settle();
    const {binding} = await f.service.effortChoice(s.id, s.targetId);
    const request = {sessionId: s.id, targetId: s.targetId, binding, level: 'high' as const,
      requestId: 'codex-pair-late-readback', selection: {model: 'GPT-6.1-Terra', modelId: 'gpt-6.1-terra'}};

    await expect(f.service.chooseEffort(request)).rejects.toMatchObject({
      code: 'OUTCOME_UNKNOWN', originalRequestId: request.requestId,
    });
    await expect(f.service.chooseEffort(request)).rejects.toMatchObject({code: 'OUTCOME_UNKNOWN'});
    expect(f.launches).toHaveLength(2);
    expect(f.writes).toEqual([]);
    await f.native(codexScreen('high', undefined, 'gpt-6.1-terra'));

    const recovered = await f.service.chooseEffort(request);
    expect(recovered).toMatchObject({outcome: 'applied', transition: {
      id: request.requestId, model: 'gpt-6.1-terra', effort: 'high', previousModel: 'gpt-6.1-sol',
      previousEffort: 'medium', appliesFrom: 'next-request',
    }});
    expect(recovered.sessionId).not.toBe(s.id);
    const target = {sessionId: recovered.sessionId!, targetId: s.targetId};
    await f.settle();
    const owner = 'internet:late-readback-test';
    f.service.setRemoteAccess(owner, true);
    await f.service.perform({operation: 'input', requestId: 'codex-pair-late-mobile-input',
      sessionId: target.sessionId, data: 'Continue checking.\r'}, {owner, targets: new Set([target.targetId])});
    expect(f.service.workspaceEffort({...target, effortTransition: true}).session?.transition).toMatchObject({
      model: 'gpt-6.1-terra', effort: 'high', nextRequestWritten: true,
    });
    expect(f.launches).toHaveLength(2);
  }, 15_000);
  test('a partially written remote request cannot confirm mobile delivery after a selection',async()=>{
    const f=host(codexScreen('medium'),{codexConversation:'019ed700-c0de-7c0d-8000-000000000042',shortWriteText:'Continue checking.'});
    const start=await f.start();
    await f.settle();
    const binding=(await f.service.effortChoice(start.id,start.targetId)).binding;
    const choice=await f.service.chooseEffort({sessionId:start.id,targetId:start.targetId,level:'high',binding,
      requestId:'codex-pair-partial',selection:{model:'GPT-6.1-Terra',modelId:'gpt-6.1-terra'}});
    const target={sessionId:choice.sessionId!,targetId:start.targetId};
    const owner='internet:partial-write-test';
    f.service.setRemoteAccess(owner,true);
    await f.service.perform({operation:'input',requestId:'raw-input-partial',sessionId:target.sessionId,data:'Continue checking.\r'},
      {owner,targets:new Set([target.targetId])});
    expect(f.writes).toContain('Continue checking.');
    expect(f.service.workspaceEffort({...target,effortTransition:true}).session?.transition?.nextRequestWritten).toBeUndefined();
  });
  test('receipt saturation refuses new choices while an original applied ID never executes again',async()=>{
    const f=host(codexScreen('high'),{respond:codexShortcuts('high')}),s=await f.start();
    const choose=async(level:'high'|'medium',requestId:string)=>f.service.chooseEffort({sessionId:s.id,targetId:s.targetId,level,requestId,binding:(await f.service.effortChoice(s.id,s.targetId)).binding});
    await choose('high','capacity-held-seed');
    const original={sessionId:s.id,targetId:s.targetId,level:'medium' as const,requestId:'capacity-original',binding:(await f.service.effortChoice(s.id,s.targetId)).binding};
    const result=await f.service.chooseEffort(original);
    await choose('high','capacity-back-high');
    for(let i=0;i<509;i++)await choose('high',`capacity-held-${i}`);
    const before=[...f.writes];
    await expect(choose('medium','capacity-overflow')).rejects.toMatchObject({code:'BUSY',typed:false});
    expect(await f.service.chooseEffort(original)).toEqual(result);
    expect(f.writes).toEqual(before);expect((await f.service.effortChoice(s.id,s.targetId)).current).toBe('high');
  },20_000);
  test('read, then set: one native shortcut, a screen readback, and the choice holds with auto offered to release it', async () => {
    const timeouts: (number | undefined)[] = [];
    const f = host(codexScreen('high'), {respond: codexShortcuts('high'), timeouts}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    expect(read).toMatchObject({sessionId: s.id, agent: 'codex', supported: true, model: 'gpt-6.1-sol', current: 'high'});
    expect(read.choices).toEqual(expect.arrayContaining(['low', 'medium', 'high']));
    expect(read.choices).not.toContain('auto');
    const result = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'choice-apply-0001'});
    expect(result).toMatchObject({outcome: 'applied', requested: 'medium', readback: 'medium'});
    expect(f.writes).toEqual(['\x1b,']);
    // A person's pick waits the Workroom's short ready wait (4 s) for the CLI's turn to end.
    expect(timeouts).toEqual([4_000]);
    expect(result.view).toMatchObject({current: 'medium', chosen: 'medium'});
    expect(result.view.choices).toContain('auto');
    const record = await f.record(s.id);
    expect(record).toMatchObject({level: 'medium', origin: 'runtime', seen: 'medium', manual: false});
    expect(Object.keys(record)).not.toContain('chosen');

    // The same requestId answers with the recorded result and types nothing; reusing it for another level is refused.
    expect(await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'choice-apply-0001'})).toEqual(result);
    expect(f.writes).toEqual(['\x1b,']);
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'choice-apply-0001'}))
      .rejects.toMatchObject({code: 'REQUEST_ID_CONFLICT'});
    // The read's binding no longer describes this session (its effort and choice moved): refused before any key.
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'choice-stale-0001'}))
      .rejects.toMatchObject({code: 'BINDING_CHANGED', typed: false});
    expect(f.writes).toEqual(['\x1b,']);
    // Not offered by this session: refused before any key.
    const now = await f.service.effortChoice(s.id, s.targetId);
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'ultra', binding: now.binding, requestId: 'choice-level-0001'}))
      .rejects.toMatchObject({code: 'LEVEL_UNSUPPORTED'});
    expect(f.writes).toEqual(['\x1b,']);
  });

  test('a person typing in the composer stops the choice before any key; the read after it is a new binding', async () => {
    const f = host(codexScreen('high'), {respond: codexShortcuts('high')}), s = await f.start();
    f.emit(codexScreen('high', '고칠 내용 작성 중')); await Bun.sleep(20);
    const read = await f.service.effortChoice(s.id, s.targetId);
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'choice-busy-0001'}))
      .rejects.toMatchObject({code: 'NOT_READY', typed: false});
    expect(f.writes).toEqual([]);
    expect((await f.record(s.id)).level).not.toBe('low');
  }, 15_000);

  test('a key typed without a confirmed result: OUTCOME_UNKNOWN, never resent, and further choices on that CLI stop', async () => {
    const f = host(codexScreen('high'), {respond: codexShortcuts('high', {silent: true})}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    const first = f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'choice-unknown-0001'});
    await expect(first).rejects.toMatchObject({code: 'OUTCOME_UNKNOWN', typed: true, originalRequestId: 'choice-unknown-0001'});
    const typed = [...f.writes];
    expect(typed[0]).toBe('\x1b,');
    // The same requestId only reports the recorded outcome.
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'choice-unknown-0001'}))
      .rejects.toMatchObject({code: 'OUTCOME_UNKNOWN'});
    // The next read already says so, before the person is asked again.
    const again = await f.service.effortChoice(s.id, s.targetId);
    expect(again).toMatchObject({supported: false, unsupportedReason: 'previous-outcome-unknown', originalRequestId: 'choice-unknown-0001', choices: []});
    // A fresh request on the same CLI names the unknown one and types nothing.
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: again.binding, requestId: 'choice-unknown-0002'}))
      .rejects.toMatchObject({code: 'OUTCOME_UNKNOWN', typed: false, originalRequestId: 'choice-unknown-0001'});
    expect(f.writes).toEqual(typed);
    expect((await f.record(s.id)).runtimeStatus).toBe('unconfirmed');
  }, 20_000);

  test('auto skips a session while the person\'s choice holds, and decides again after auto releases it', async () => {
    const f = host(codexScreen('high'), {respond: codexShortcuts('high')}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    // Already at high: held without a key.
    expect(await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'high', binding: read.binding, requestId: 'choice-held-0001'}))
      .toMatchObject({outcome: 'held', readback: 'high'});
    expect(f.writes).toEqual([]);
    // A low-tier request: with the choice holding, nothing but the request is typed and no advice is left.
    expect(await f.send(s.id, 'git 상태만 알려줘', 'choice-held-send-0001')).toMatchObject({state: 'written'});
    expect(f.writes.join('')).toBe('git 상태만 알려줘\r');
    expect((await f.record(s.id)).advice).toBeUndefined();
    // Release with auto: nothing is typed, the CLI keeps high, and the next request is decided by auto again.
    f.emit(codexScreen('high')); await Bun.sleep(20);
    const held = await f.service.effortChoice(s.id, s.targetId);
    expect(held.choices).toContain('auto');
    const before = f.writes.length;
    expect(await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'auto', binding: held.binding, requestId: 'choice-release-0001'}))
      .toMatchObject({outcome: 'released', readback: 'high'});
    expect(f.writes.length).toBe(before);
    const released = await f.service.effortChoice(s.id, s.targetId);
    expect(released.chosen).toBeUndefined(); expect(released.choices).not.toContain('auto');
    expect(await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'auto', binding: released.binding, requestId: 'choice-release-0002'}))
      .toMatchObject({outcome: 'not-held'});
    expect(await f.send(s.id, 'git 상태만 알려줘', 'choice-held-send-0002')).toMatchObject({state: 'written'});
    expect(f.writes.slice(before)[0]).toBe('\x1b,');
  }, 20_000);

  test('a later native change in the CLI ends the choice; a restart starts from the Mac policy, not from the choice', async () => {
    const cli = codexCli('high');
    const f = host(codexScreen('high'), {respond: cli.respond}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'choice-native-0001'});
    // The person presses Codex's own shortcut: the footer shows low.
    cli.level = 'low';
    await f.native(codexScreen('low'));
    const after = await f.service.effortChoice(s.id, s.targetId);
    expect(after.chosen).toBeUndefined();
    expect(after.current).toBe('low');
    expect((await f.record(s.id)).manual).toBe(true);

    const again = await f.service.effortChoice(s.id, s.targetId);
    await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: again.binding, requestId: 'choice-native-0002'});
    expect((await f.service.effortChoice(s.id, s.targetId)).chosen).toBe('medium');
    const restarted = await f.start(s.id);
    expect(restarted.id).not.toBe(s.id);
    const fresh = await f.service.effortChoice(restarted.id, restarted.targetId);
    expect(fresh.chosen).toBeUndefined();
    expect(fresh.choices).not.toContain('auto');
    // The old process's binding never applies to the new one.
    await expect(f.service.chooseEffort({sessionId: restarted.id, targetId: restarted.targetId, level: 'low', binding: again.binding, requestId: 'choice-native-0003'}))
      .rejects.toMatchObject({code: 'BINDING_CHANGED'});
  }, 20_000);

  test('a Claude Workroom applies Auto to the original conversation before the reviewed request',async()=>{
    const clear='\x1b[2J\x1b[H',rule='─'.repeat(70);
    let model='Opus 5.5',level='medium',index=0;
    const rest=(draft='')=>clear+[
      ' ▐▛███▛█   Claude Code v2.1.332',`   ${model} · Claude Max`,
      `◉ ${level} · /effort`,rule,`❯ ${draft}`,rule,
    ].join('\r\n')+`\x1b[5;${draft.length+3}H`;
    const menu=()=>clear+[
      '  Select model',
      '    1. Default (recommended)  Opus 5.5 · Common default',
      `  ${index===0?'❯':' '} 2. Opus ✔  Opus 5.5 · Large tasks`,
      `  ${index===1?'❯':' '} 3. Sonnet  Sonnet 5.5 · Routine tasks`,
      `  ◐ ${level} effort (default) ←/→ to adjust`,
      '  s to use this session only · Enter to save · Esc to cancel',
    ].join('\r\n');
    const f=host(rest(),{agent:'claude',respond:(text,emit)=>{
      if(text==='/model')emit(rest(text));
      else if(text==='\r'&&model==='Opus 5.5')emit(menu());
      else if(text==='\x1b[B'){index=1;emit(menu());}
      else if(text==='\x1b[D'){level='low';emit(menu());}
      else if(text==='s'){model='Sonnet 5.5';emit(rest());}
    }});
    const session=await f.start();await f.settle();
    const result=await f.send(session.id,'Fix the typo','claude-auto-reviewed-model');
    expect(result.state).toBe('written');
    expect(f.writes.slice(0,5)).toEqual(['/model','\r','\x1b[B','\x1b[D','s']);
    expect(f.writes.slice(5).join('')).toBe('Fix the typo\r');
    expect(f.service.workspaceEffort({targetId:session.targetId,sessionId:session.id,effortTransition:true}).session?.transition)
      .toMatchObject({model:'Sonnet 5.5',previousModel:'Opus 5.5',effort:'low',previousEffort:'medium',nextRequestWritten:true});
    expect(f.launches).toHaveLength(1);
  });

  test('the session keeps the model its own banner showed after the banner scrolls away, and a newer banner replaces it',async()=>{
    const clear='\x1b[2J\x1b[H',rule='─'.repeat(70);
    const composer=(lines:string[])=>clear+[...lines,rule,'❯ ',rule].join('\r\n');
    const banner=(model:string)=>composer([' ▐▛███▛█   Claude Code v2.1.333',`▝▜██████▀  ${model} with high effort · Claude Ultra`]);
    const scrolled=composer(['⏺ ok','','✻ Baked for 23s']);
    const f=host(banner('Opus 5.5'),{agent:'claude'}),s=await f.start();
    // One sample tick reads the banner (#sample → #observeModel); then the banner is gone before the first read.
    await f.native(banner('Opus 5.5'));
    await f.native(scrolled);
    const first=await f.service.effortChoice(s.id,s.targetId);
    expect(first).toMatchObject({model:'Opus 5.5',modelFrom:'last-observed'});
    expect(first.choices).toEqual(['low','medium','high','xhigh','max']);
    await f.native(banner('Sonnet 4.6'));
    await f.native(scrolled);
    const second=await f.service.effortChoice(s.id,s.targetId);
    expect(second).toMatchObject({model:'Sonnet 4.6',modelFrom:'last-observed'});
    expect(second.choices).toEqual(['low','medium','high']);
  });

  test('transcript text quoting 「Set model to」 is never saved as the session model',async()=>{
    const clear='\x1b[2J\x1b[H',rule='─'.repeat(70);
    const composer=(lines:string[])=>clear+[...lines,rule,'❯ ',rule].join('\r\n');
    const f=host(composer([' ▐▛███▛█   Claude Code v2.1.333','▝▜██████▀  Sonnet 4.6 with high effort · Claude Ultra']),{agent:'claude'}),s=await f.start();
    await f.native(composer([' ▐▛███▛█   Claude Code v2.1.333','▝▜██████▀  Sonnet 4.6 with high effort · Claude Ultra']));
    // A diff of this very test file: the receipt text is quoted, not drawn by the CLI under its 「⎿」.
    await f.native(composer(['⏺ Update(tests/workroom-effort-choice.test.ts)',"    12 +      '⎿ Set model to Opus 5.5 for this session only with high effort',"]));
    await f.native(composer(['⏺ ok','','✻ Baked for 23s']));
    const read=await f.service.effortChoice(s.id,s.targetId);
    expect(read).toMatchObject({model:'Sonnet 4.6',modelFrom:'last-observed'});
    expect(read.choices).toEqual(['low','medium','high']);
  });

  test('「모델 자동」 off (the default): the same Claude Workroom changes only the effort, never opens `/model`',async()=>{
    const clear='\x1b[2J\x1b[H',rule='─'.repeat(70);
    let level='medium';
    const levels=['low','medium','high','xhigh','max'];
    const rest=(note='')=>clear+[' ▐▛███▛█   Claude Code v2.1.333','   Opus 5.5 · Claude Max',note,`◉ ${level} · /effort`,rule,'❯ ',rule].join('\r\n')+'\x1b[6;3H';
    const f=host(rest(),{agent:'claude',modelAuto:false,respond:(text,emit)=>{
      if(text==='/effort\r')emit(clear+'   Effort\r\n\r\n         Faster                             Smarter\r\n         ──────────▲───────────\r\n         low     medium     high     xhigh      max\r\n\r\n   ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel');
      else if(text==='\x1b[D'||text==='\x1b[C')level=levels[levels.indexOf(level)+(text==='\x1b[D'?-1:1)]!;
      else if(text==='s')emit(rest(`  ⎿ Set effort level to ${level} (this session only)`));
    }});
    const session=await f.start();await f.settle();
    const result=await f.send(session.id,'Fix the typo','claude-auto-effort-only');
    expect(result.state).toBe('written');
    expect(f.writes.some(w=>w==='/model')).toBe(false);
    expect(f.writes.slice(0,3)).toEqual(['/effort\r','\x1b[D','s']);
    expect(f.writes.slice(3).join('')).toBe('Fix the typo\r');
    expect(f.service.workspaceEffort({targetId:session.targetId,sessionId:session.id,effortTransition:true}).session?.transition)
      .toMatchObject({model:'Opus 5.5',effort:'low',previousEffort:'medium'});
  });

  test('Claude: the slider and `s` (this session only), never `/effort <level>`; an env override is refused before any key', async () => {
    const rule = '─'.repeat(70);
    const claudeRest = (level: string, note = '') => `\x1b[2J\x1b[H ▐▛███▛█   Claude Code v2.1.314\r\n   Opus 5.5 · Claude Max\r\n${note}\r\n                                        ◉ ${level} · /effort\r\n${rule}\r\n❯ \r\n${rule}\x1b[6;3H`;
    let level = 'xhigh';
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    const respond: Respond = (text, emit) => {
      if (text === '/effort\r') emit('\x1b[2J\x1b[H   Effort\r\n\r\n         Faster                             Smarter\r\n         ──────────────────────────────▲───────────\r\n         low     medium     high     xhigh      max\r\n\r\n   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel');
      else if (text === '\x1b[D' || text === '\x1b[C') level = levels[levels.indexOf(level) + (text === '\x1b[D' ? -1 : 1)]!;
      else if (text === 's') emit(claudeRest(level, `  ⎿ Set effort level to ${level} (this session only)`));
    };
    const f = host(claudeRest('xhigh'), {agent: 'claude', respond}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    expect(read).toMatchObject({supported: true, current: 'xhigh'});
    expect(read.choices).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    const result = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'choice-claude-0001'});
    expect(result).toMatchObject({outcome: 'applied', readback: 'medium'});
    expect(f.writes).toEqual(['/effort\r', '\x1b[D', '\x1b[D', 's']);
    expect(f.writes.some(w => /^\/effort\s+\S/.test(w))).toBe(false);
    expect(result).toMatchObject({readbackFrom: 'screen', transition: {
      id: 'choice-claude-0001', model: 'Opus 5.5', modelFrom: 'screen', previousEffort: 'xhigh', previousEffortFrom: 'screen',
      effort: 'medium', appliesFrom: 'next-request', verification: 'cli-screen',
    }});
    // Its own confirmation line is the new baseline, not a native change.
    await f.native(claudeRest('medium', '  ⎿ Set effort level to medium (this session only)'));
    expect((await f.service.effortChoice(s.id, s.targetId)).chosen).toBe('medium');
    // After a turn Claude hides its effort row: the level is the one last observed, and it says so.
    await f.native(`\x1b[2J\x1b[H ▐▛███▛█   Claude Code v2.1.314\r\n   Opus 5.5 · Claude Max\r\n\r\n${rule}\r\n❯ \r\n${rule}\x1b[5;3H`);
    const hidden = await f.service.effortChoice(s.id, s.targetId);
    expect(hidden).toMatchObject({current: 'medium', currentFrom: 'last-observed', chosen: 'medium', supported: true});
    const before = f.writes.length;
    expect(await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: hidden.binding, requestId: 'choice-claude-0003'}))
      .toMatchObject({outcome: 'held', readback: 'medium', readbackFrom: 'last-observed'});
    expect(f.writes.length).toBe(before);

    const g = host(claudeRest('xhigh'), {agent: 'claude', respond, env: {CLAUDE_CODE_EFFORT_LEVEL: 'high'}}), t = await g.start();
    const blocked = await g.service.effortChoice(t.id, t.targetId);
    expect(blocked).toMatchObject({supported: false, unsupportedReason: 'env-override', choices: []});
    await expect(g.service.chooseEffort({sessionId: t.id, targetId: t.targetId, level: 'low', binding: blocked.binding, requestId: 'choice-claude-0002'}))
      .rejects.toMatchObject({code: 'UNSUPPORTED'});
    expect(g.writes).toEqual([]);
  }, 20_000);

  test('another project\'s target is not this session', async () => {
    const f = host(codexScreen('high')), s = await f.start();
    await expect(f.service.effortChoice(s.id, 'project-other-0001')).rejects.toThrow();
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: 'project-other-0001', level: 'low', binding: 'a'.repeat(32), requestId: 'choice-other-0001'})).rejects.toThrow();
    expect(f.writes).toEqual([]);
  });
});

// ---------------------------------------------------------------- MCP tool, host parser and handler

describe('agentstoz_use_set_workroom_effort', () => {
  const map = (args: Record<string, unknown>) => agentsToZUseMcpActionForTool('agentstoz_use_set_workroom_effort', args, 'controller-id');

  test('its description fits what Claude Code keeps and says the person picks', () => {
    const tool = AGENTSTOZ_USE_MCP_TOOLS.find(t => t.name === 'agentstoz_use_set_workroom_effort')!;
    expect(tool.description.length).toBeLessThanOrEqual(2_000);
    for (const phrase of ['never your own', 'AskUserQuestion', 'never pick a level yourself', 'binding unchanged', 'fresh requestId',
      'never the global default, model or account', 'OUTCOME_UNKNOWN', 'do not resend', 'Desktop apps']) expect(tool.description).toContain(phrase);
    expect((tool.inputSchema as any).required).toEqual(['sessionId']);
    expect((tool.inputSchema as any).properties.level.enum).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    expect((tool.inputSchema as any).additionalProperties).toBe(false);
  });

  test('read and set map to one action the host parser accepts; anything else is refused', () => {
    const read = map({portId: 'study-id', sessionId: 'session_12345678'});
    expect(read).toEqual({action: 'set-workroom-effort', controllerPortId: 'controller-id', portId: 'study-id', sessionId: 'session_12345678'});
    expect(parseAgentsToZUseActionRequest(read)).toMatchObject({action: 'set-workroom-effort', sessionId: 'session_12345678', requestId: null});
    expect(parseAgentsToZUseActionRequest(read).effortLevel).toBeUndefined();
    const set = map({target: 'ops', sessionId: 'session_12345678', level: 'medium', binding: 'b'.repeat(32), requestId: 'choice-map-0001'});
    expect(set).toEqual({action: 'set-workroom-effort', controllerPortId: 'controller-id', target: 'ops', sessionId: 'session_12345678',
      level: 'medium', binding: 'b'.repeat(32), requestId: 'choice-map-0001'});
    expect(parseAgentsToZUseActionRequest(set)).toMatchObject({effortLevel: 'medium', effortBinding: 'b'.repeat(32), requestId: 'choice-map-0001', target: 'ops'});
    const selection={model:'Gemini 4 Carbon',modelId:'gemini-4-carbon-high',provider:'google'};
    const combined=map({target:'ops',sessionId:'session_12345678',level:'high',binding:'b'.repeat(32),requestId:'choice-map-pair',selection});
    expect(parseAgentsToZUseActionRequest(combined)).toMatchObject({effortLevel:'high',effortModel:selection});
    expect(agentsToZUseMcpTimeoutMs(set)).toBe(30_000);
    expect(agentsToZUseMcpTimeoutMs(read)).toBe(20_000);
    const refused = (body: Record<string, unknown>) => { try { parseAgentsToZUseActionRequest({action: 'set-workroom-effort', controllerPortId: 'controller-id', portId: 'study-id', sessionId: 'session_12345678', ...body}); } catch (error) { return (error as AgentsToZUseControlError).code; } return null; };
    expect(refused({level: 'turbo', binding: 'b'.repeat(32), requestId: 'choice-map-0002'})).toBe('AGENTSTOZ_USE_WORKROOM_EFFORT_INVALID');
    expect(refused({level: 'low', requestId: 'choice-map-0003'})).toBe('AGENTSTOZ_USE_WORKROOM_EFFORT_INVALID');
    expect(refused({level: 'low', binding: 'B'.repeat(32), requestId: 'choice-map-0004'})).toBe('AGENTSTOZ_USE_WORKROOM_EFFORT_INVALID');
    expect(refused({level: 'low', binding: 'b'.repeat(32)})).toBe('AGENTSTOZ_USE_WORKROOM_REQUEST_ID_INVALID');
    expect(refused({binding: 'b'.repeat(32)})).toBe('AGENTSTOZ_USE_WORKROOM_EFFORT_INVALID');
    expect(refused({requestId: 'choice-map-0005'})).toBe('AGENTSTOZ_USE_WORKROOM_EFFORT_INVALID');
    // No model, provider, account or arbitrary argument rides along: refused, not dropped.
    for (const extra of [{model: 'gpt-6.1-terra'}, {provider: 'openai'}, {accountId: 'acct-12345678'}, {agent: 'codex'}, {global: true}])
      expect(() => map({portId: 'study-id', sessionId: 'session_12345678', level: 'low', binding: 'b'.repeat(32), requestId: 'choice-map-0006', ...extra})).toThrow('unsupported arguments');
    expect(refused({accountId: 'acct-12345678', level: 'low', binding: 'b'.repeat(32), requestId: 'choice-map-0007'})).toBe('AGENTSTOZ_USE_ACCOUNT_INVALID');
    expect(() => map({sessionId: 'session_12345678'})).toThrow();
  });

  test('the handler refuses the caller\'s own session before reaching the host, and maps host refusals to typed codes', async () => {
    const calls: string[] = [];
    const fake = {
      effortChoice: async () => { calls.push('read'); return {sessionId: 's', agent: 'codex', supported: true, choices: ['low'], inputRevision: 1, binding: 'c'.repeat(32)} as any; },
      chooseEffort: async () => { calls.push('set'); const {WorkroomEffortChoiceError} = await import('../src/workroomEffortChoice'); throw new WorkroomEffortChoiceError('OUTCOME_UNKNOWN', 'unknown', true, 'choice-h-0001'); },
    };
    let self: unknown;
    try { await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-self-0001', targetId: 't'}, callerSessionId: 'session-self-0001'}); } catch (error) { self = error; }
    expect(self).toMatchObject({code: 'AGENTSTOZ_USE_WORKROOM_SELF_TARGET', status: 409});
    expect(calls).toEqual([]);
    const read = await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: 'session-self-0001'});
    expect(read.effect).toBe('read-only');
    expect(read.body.guidance).toContain('AskUserQuestion');
    let unknown: unknown;
    try { await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: null, level: 'low', binding: 'c'.repeat(32), requestId: 'choice-h-0001'}); } catch (error) { unknown = error; }
    expect(unknown).toMatchObject({code: 'AGENTSTOZ_USE_WORKROOM_EFFORT_OUTCOME_UNKNOWN', status: 409, details: {keysTyped: true, originalRequestId: 'choice-h-0001'}});
  });

  test('the read carries the panel receipt: Auto\'s decision and the last confirmed model/effort transition (live 2026-12-01)', async () => {
    const view = {sessionId: 's', agent: 'codex', supported: true, choices: ['low'], inputRevision: 1, binding: 'c'.repeat(32)} as any;
    const receiptView = {auto: true, mode: 'auto' as const, session: {agent: 'codex' as const, manual: false, mode: 'auto' as const,
      tier: 'high' as const, reason: 'concurrency' as const, level: 'high' as const, origin: 'runtime' as const, runtimeStatus: 'applied' as const, seen: 'high',
      transition: {model: 'gpt-6.2-astra', previousModel: 'GPT-6.2-Sol', effort: 'high' as const, previousEffort: 'medium',
        appliesFrom: 'next-request' as const, verification: 'cli-screen' as const}}};
    const asked: string[] = [];
    const fake = {effortChoice: async () => view, chooseEffort: async () => ({outcome: 'held' as const, requested: 'low' as const, view}),
      effortReceipt: (id: string) => { asked.push(id); return receiptView; }};
    const read = await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: null});
    expect(read.body.receipt).toMatchObject({auto: true, mode: 'auto',
      decision: {tier: 'high', reason: 'concurrency', level: 'high', origin: 'runtime', runtimeStatus: 'applied', manual: false},
      transition: {model: 'gpt-6.2-astra', previousModel: 'GPT-6.2-Sol', effort: 'high'}});
    expect((read.body.receipt as any).text).toContain('에포트 자동 변경');
    expect((read.body.receipt as any).transitionText).toContain('GPT-6.2-Sol');
    const set = await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: null,
      level: 'low', binding: 'c'.repeat(32), requestId: 'choice-receipt-0001'});
    expect(set.body.receipt).toBeDefined();
    expect(asked).toEqual(['session-other-0001', 'session-other-0001']);
    // An older host without the method, or one whose read throws, still answers the choice view alone.
    const old = await agentsToZUseWorkroomEffort({effortChoice: async () => view, chooseEffort: fake.chooseEffort}, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: null});
    expect(old.body).not.toHaveProperty('receipt');
    const broken = await agentsToZUseWorkroomEffort({...fake, effortReceipt: () => { throw Error('closing'); }}, {session: {id: 'session-other-0001', targetId: 't'}, callerSessionId: null});
    expect(broken.body).not.toHaveProperty('receipt');
    expect(broken.body.effort).toBe(view);
  });

  test('the handler preserves whether the readback was on screen or last observed', async () => {
    const view = {sessionId: 's', agent: 'claude', supported: true, choices: ['low'], inputRevision: 1, binding: 'c'.repeat(32)} as any;
    for (const source of ['screen', 'last-observed', undefined] as const) {
      const fake = {
        effortChoice: async () => view,
        chooseEffort: async () => ({outcome: 'held' as const, requested: 'low' as const, view,
          ...(source ? {readback: 'low', readbackFrom: source} : {})}),
      };
      const result = await agentsToZUseWorkroomEffort(fake, {session: {id: 'session-other-0001', targetId: 't'},
        callerSessionId: null, level: 'low', binding: 'c'.repeat(32), requestId: 'choice-readback-0001'});
      if (source) expect(result.body).toMatchObject({readback: 'low', readbackFrom: source});
      else { expect(result.body).not.toHaveProperty('readback'); expect(result.body).not.toHaveProperty('readbackFrom'); }
    }
  });
});

// ---------------------------------------------------------------- ask=true: the person picks in the client's own form

describe('ask=true shows the choices to the person through MCP elicitation and applies only their pick', () => {
  const view = {sessionId: 'session_12345678', agent: 'codex', supported: true, model: 'gpt-6.1-sol', current: 'high', currentFrom: 'screen',
    choices: ['low', 'medium', 'high'], inputRevision: 2, binding: 'd'.repeat(32)};
  /** A fake host: reads answer the view, sets record what they were asked. */
  const fakeHost = (readGate?:()=>Promise<void>, read: Record<string, unknown> = view) => {
    const calls: any[] = [];
    const initialRead = Promise.withResolvers<void>();
    const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
      const body: any = await request.json(); calls.push(body);
      expect(body.action).toBe('set-workroom-effort');
      if (body.level === undefined) {
        initialRead.resolve();
        await readGate?.();
        return Response.json({success: true, performed: true, effect: 'read-only', effort: read, guidance: 'x'});
      }
      return Response.json({success: true, performed: true, effect: 'set-workroom-effort', outcome: 'applied', requested: body.level, readback: body.level, readbackFrom: 'screen', effort: {...view, current: body.level, chosen: body.level}});
    }});
    cleanup.push(() => server.stop(true));
    return {calls, initialRead: initialRead.promise, endpoint: `http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  };
  const startMcp = (endpoint: string) => {
    const home = mkdtempSync(join(tmpdir(), 'effort-ask-mcp-'));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts')], {
      cwd: join(import.meta.dir, '..'),
      env: {...process.env, HOME: home, APP_DATA_DIR: join(home, 'app-data'), AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller', AGENTSTOZ_USE_ENDPOINT: endpoint},
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    });
    cleanup.push(async () => { try { child.kill(); } catch {} await child.exited.catch(() => undefined); rmSync(home, {recursive: true, force: true}); });
    const lines: any[] = [];
    const waiters: {match: (line: any) => boolean; resolve: (line: any) => void}[] = [];
    void (async () => {
      const decoder = new TextDecoder(); let buffer = '';
      for await (const chunk of child.stdout) {
        buffer += decoder.decode(chunk, {stream: true});
        while (buffer.includes('\n')) {
          const at = buffer.indexOf('\n'), line = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
          lines.push(line);
          for (const waiter of waiters.splice(0)) if (waiter.match(line)) waiter.resolve(line); else waiters.push(waiter);
        }
      }
    })();
    const next = async (match: (line: any) => boolean): Promise<any> => {
      const found = lines.find(match); if (found) return Promise.resolve(found);
      const observed = Promise.withResolvers<any>();
      const waiter = {match, resolve: observed.resolve};
      waiters.push(waiter);
      const timer = setTimeout(() => observed.reject(new Error(`MCP line missing after ${lines.length} local fixture messages`)), 15_000);
      try {
        return await Promise.race([observed.promise, child.exited.then(code => { throw new Error(`MCP fixture exited with ${code}`); })]);
      } finally {
        clearTimeout(timer);
        const index = waiters.indexOf(waiter);
        if (index !== -1) waiters.splice(index, 1);
      }
    };
    const write = (message: Record<string, unknown>) => child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', ...message})}\n`);
    const call = (id: number, args: Record<string, unknown>) => write({id, method: 'tools/call', params: {name: 'agentstoz_use_set_workroom_effort', arguments: args}});
    const reply = async (id: number) => (await next(line => line.id === id && 'result' in line)).result;
    return {lines, next, write, call, reply};
  };
  const elicitation = (line: any) => line.method === 'elicitation/create';

  test('cancelling the parent call retires its form and a late accept cannot dispatch a change',async()=>{
    const host=fakeHost(),mcp=startMcp(host.endpoint);
    mcp.write({id:1,method:'initialize',params:{capabilities:{elicitation:{}}}});await mcp.reply(1);
    mcp.call(2,{portId:'study-id',sessionId:'session_12345678',ask:true});
    const form=await mcp.next(elicitation);
    mcp.write({id:2,method:'ping'});
    expect((await mcp.next(line=>line.id===2&&line.error)).error.code).toBe(-32600);
    mcp.write({method:'notifications/cancelled',params:{requestId:2,reason:'person cancelled parent'}});
    await mcp.next(line=>line.method==='notifications/cancelled'&&line.params?.requestId===form.id);
    expect((await mcp.reply(2)).structuredContent.personChoice).toBe('cancelled');
    mcp.write({id:form.id,result:{action:'accept',content:{level:'medium'}}});
    mcp.write({id:3,method:'ping'});await mcp.reply(3);
    expect(host.calls.filter(c=>c.level!==undefined)).toEqual([]);
  },20_000);

  test('parent cancellation during the initial host read never opens a later form',async()=>{
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
    const host=fakeHost(()=>gate),mcp=startMcp(host.endpoint);
    mcp.write({id:1,method:'initialize',params:{capabilities:{elicitation:{}}}});await mcp.reply(1);
    mcp.call(2,{portId:'study-id',sessionId:'session_12345678',ask:true});
    await host.initialRead;
    expect(host.calls).toHaveLength(1);
    mcp.write({method:'notifications/cancelled',params:{requestId:2}});
    mcp.write({id:3,method:'ping'});await mcp.reply(3);release();
    expect((await mcp.reply(2)).structuredContent.personChoice).toBe('cancelled');
    expect(mcp.lines.some(elicitation)).toBe(false);expect(host.calls.filter(c=>c.level!==undefined)).toEqual([]);
  },20_000);

  test('a Hermes whose level is unknown (Auto, no first request) is offered with 「현재 수준 모름 · Hermes 기본값」, never a made-up level', async () => {
    const unknown = {sessionId: 'session_12345678', agent: 'hermes', supported: true, model: 'claude-opus-5-5', currentFrom: 'unknown',
      choices: ['low', 'medium', 'high', 'xhigh', 'max'], inputRevision: 0, binding: 'e'.repeat(32)};
    const host = fakeHost(undefined, unknown), mcp = startMcp(host.endpoint);
    mcp.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {elicitation: {}}, clientInfo: {name: 'claude-code'}}});
    await mcp.reply(1);
    mcp.call(2, {portId: 'study-id', sessionId: 'session_12345678', ask: true});
    const asked = await mcp.next(elicitation);
    expect(asked.params.message).toContain('지금: 현재 수준 모름 · Hermes 기본값');
    expect(asked.params.requestedSchema.properties.level.enum).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    mcp.write({id: asked.id, result: {action: 'accept', content: {level: 'high'}}});
    expect((await mcp.reply(2)).structuredContent).toMatchObject({personChoice: 'chosen', outcome: 'applied', readback: 'high'});
    expect(host.calls.filter(c => c.level !== undefined).map(c => [c.level, c.binding])).toEqual([['high', 'e'.repeat(32)]]);
  }, 20_000);

  test('accept: one form with the session\'s own levels, then one set with the read\'s binding and a fresh requestId', async () => {
    const host = fakeHost(), mcp = startMcp(host.endpoint);
    mcp.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {elicitation: {}}, clientInfo: {name: 'claude-code'}}});
    await mcp.reply(1);
    mcp.call(2, {portId: 'study-id', sessionId: 'session_12345678', ask: true});
    const asked = await mcp.next(elicitation);
    expect(typeof asked.id).toBe('string');
    expect(asked.params.requestedSchema).toEqual({type: 'object', required: ['level'], properties: {level: {type: 'string', title: '에포트',
      enum: ['low', 'medium', 'high'], enumNames: ['낮음 (low)', '보통 (medium)', '높음 (high)']}}});
    expect(asked.params.message).toContain('지금: high');
    expect(asked.params.message).toContain('전역 기본값·모델·계정은 바뀌지 않습니다');
    // While the person decides, nothing is set and other calls on this connection still answer.
    expect(host.calls.map(c => c.level)).toEqual([undefined]);
    mcp.call(3, {portId: 'study-id', sessionId: 'session_12345678'});
    expect((await mcp.reply(3)).structuredContent.effort.binding).toBe('d'.repeat(32));
    mcp.write({id: asked.id, result: {action: 'accept', content: {level: 'medium'}}});
    const result = (await mcp.reply(2)).structuredContent;
    expect(result).toMatchObject({personChoice: 'chosen', outcome: 'applied', readback: 'medium'});
    expect(result.requestId).toMatch(/^ask-[a-f0-9]{24}$/);
    const set = host.calls.filter(c => c.level !== undefined);
    expect(set).toEqual([expect.objectContaining({level: 'medium', binding: 'd'.repeat(32), requestId: result.requestId, portId: 'study-id', sessionId: 'session_12345678'})]);
    expect(set[0]).not.toHaveProperty('ask');
  }, 20_000);

  test('decline or cancel changes nothing; a level the session does not offer is refused; ask carries no level of the AI', async () => {
    const host = fakeHost(), mcp = startMcp(host.endpoint);
    mcp.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {elicitation: {}}}});
    await mcp.reply(1);
    /** The next form after the ones already answered. */
    const form = (n: number) => mcp.next(line => elicitation(line) && mcp.lines.filter(elicitation).indexOf(line) === n);
    for (const [n, id, action, expected] of [[0, 2, 'decline', 'declined'], [1, 3, 'cancel', 'cancelled']] as const) {
      mcp.call(id, {portId: 'study-id', sessionId: 'session_12345678', ask: true});
      const asked = await form(n);
      mcp.write({id: asked.id, result: {action}});
      expect((await mcp.reply(id)).structuredContent).toMatchObject({personChoice: expected, effort: {current: 'high'}});
    }
    mcp.call(4, {portId: 'study-id', sessionId: 'session_12345678', ask: true});
    const asked = await form(2);
    mcp.write({id: asked.id, result: {action: 'accept', content: {level: 'ultra'}}});
    const refused = await mcp.reply(4);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain('nothing was changed');
    mcp.call(5, {portId: 'study-id', sessionId: 'session_12345678', ask: true, level: 'low'});
    expect((await mcp.reply(5)).content[0].text).toContain('the person picks');
    expect(host.calls.filter(c => c.level !== undefined)).toEqual([]);
  }, 20_000);

  test('no answer in time: nothing is set and the read comes back as timeout', async () => {
    const host = fakeHost();
    const env = {...process.env, AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller', AGENTSTOZ_USE_ENDPOINT: host.endpoint};
    const asked: any[] = [];
    const client = {elicit: async (params: Record<string, unknown>, timeoutMs: number) => { asked.push({params, timeoutMs}); return null; }};
    await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 1, method: 'initialize', params: {capabilities: {elicitation: {}}}}, env);
    try {
      const response: any = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: {name: 'agentstoz_use_set_workroom_effort', arguments: {portId: 'study-id', sessionId: 'session_12345678', ask: true}}}, env, client);
      expect(response.result.structuredContent).toMatchObject({personChoice: 'timeout', effort: {current: 'high'}});
      expect(asked).toHaveLength(1);
      expect(asked[0].timeoutMs).toBe(WORKROOM_EFFORT_ASK_TIMEOUT_MS);
      expect(host.calls.filter(c => c.level !== undefined)).toEqual([]);
    } finally {
      await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 3, method: 'initialize', params: {}}, env);
    }
  });

  test('a client without forms gets ask-unavailable and the AskUserQuestion fallback; no form is sent', async () => {
    const host = fakeHost(), mcp = startMcp(host.endpoint);
    mcp.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {elicitation: {url: {}}}}});
    await mcp.reply(1);
    mcp.call(2, {portId: 'study-id', sessionId: 'session_12345678', ask: true});
    const result = (await mcp.reply(2)).structuredContent;
    expect(result).toMatchObject({personChoice: 'ask-unavailable', effort: {choices: ['low', 'medium', 'high']}});
    expect(result.guidance).toContain('AskUserQuestion');
    expect(mcp.lines.some(elicitation)).toBe(false);
    expect(host.calls.filter(c => c.level !== undefined)).toEqual([]);
  }, 20_000);
});

describe('a team phase boundary waits for the member\'s turn to end (live 2.1.353, 2026-12-20)', () => {
  test('readyWaitMs reaches the native control, bounded by the AI-written turn-end wait; Codex still changes through its shortcut', async () => {
    const timeouts: (number | undefined)[] = [];
    const f = host(codexScreen('high'), {respond: codexShortcuts('high'), timeouts}), s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    const result = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'team-phase:t:m1:r1', readyWaitMs: 25_000});
    expect(result).toMatchObject({outcome: 'applied', readback: 'medium', transition: {appliesFrom: 'next-request', verification: 'cli-screen'}});
    expect(f.writes).toEqual(['\x1b,']);
    const again = await f.service.effortChoice(s.id, s.targetId);
    await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: again.binding, requestId: 'team-phase:t:m1:r2', readyWaitMs: 10 * 60_000});
    expect(timeouts).toEqual([25_000, 25_000]);
  });
});
