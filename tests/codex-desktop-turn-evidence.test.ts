import {afterEach, expect, test} from 'bun:test';
import {appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activeCodexDesktopTurn, activeCodexShellTurn, createCodexDesktopTurnBinder, selectLiveCodexConfiguration} from '../src/computerUseEffortCodexTurn';
import {createPaseoTurnBinder} from '../src/computerUseEffortPaseoTurn';

const THREAD = '01800000-0000-7000-8000-000000000001';
const PRIOR = '01800000-0000-7000-8000-000000000002';
const NEXT = '01800000-0000-7000-8000-000000000003';
const LATER = '01800000-0000-7000-8000-000000000004';
const HEADER = {id: THREAD, originator: 'Codex Desktop', model_provider: 'openai'};
const CHOICE = {model: 'Astra', modelId: 'gpt-6.2-astra', effort: 'high'} as const;
const timestamp = '2026-11-26T00:00:00Z';
const row = (type: string, payload: object) => JSON.stringify({timestamp, type, payload})+'\n';
const started = (turnId: string) => row('event_msg', {type: 'task_started', turn_id: turnId});
const context = (turnId: string, model: string, effort: string) => row('turn_context', {turn_id: turnId, model, effort});
const temporary: string[] = [];

test('Live automatic choice uses the visible, installed same-family pair and respects a pinned level',()=>{
  const reasoning=['low','medium','high'].map(effort=>({effort}));
  const astra={slug:'gpt-6.2-astra',display_name:'GPT-6.2-Astra',visibility:'list',supported_reasoning_levels:reasoning};
  const sol={slug:'gpt-6.2-sol',display_name:'GPT-6.2-Sol',visibility:'list',supported_reasoning_levels:reasoning};
  const current={model:sol.slug,effort:'medium'};
  const plan=(task:string,models:unknown[]= [sol,astra],state=current,allowModel=true)=>selectLiveCodexConfiguration(task,state,JSON.stringify({models}),allowModel);
  expect(plan('권한 격리 설계 검토')).toMatchObject({current:{model:sol.display_name,effort:'medium'},selection:{model:astra.display_name,modelId:astra.slug,effort:'high'}});
  expect(plan('오타만 수정',[sol,astra],{model:astra.slug,effort:'high'})?.selection).toEqual({model:sol.display_name,modelId:sol.slug,effort:'low'});
  expect(plan('설계 검토',[sol,{...astra,visibility:'hidden'}])?.selection.modelId).toBe(sol.slug);
  expect(plan('오타만 수정',[sol,astra],{model:astra.slug,effort:'xhigh'})).toBeNull();
  expect(plan('설계 검토',[{...sol,visibility:'hidden'},astra])).toBeNull();
  expect(plan('/status')).toBeNull();
  // 「모델 자동」 off (the default): the same requests change only the effort and keep the running model.
  expect(plan('권한 격리 설계 검토',[sol,astra],current,false)?.selection).toEqual({model:sol.display_name,modelId:sol.slug,effort:'high'});
  expect(plan('오타만 수정',[sol,astra],{model:astra.slug,effort:'high'},false)?.selection).toEqual({model:astra.display_name,modelId:astra.slug,effort:'low'});
  expect(selectLiveCodexConfiguration('권한 격리 설계 검토',current,JSON.stringify({models:[sol,astra]}))?.selection.modelId).toBe(sol.slug);
});
afterEach(() => { for(const path of temporary.splice(0)) rmSync(path, {recursive: true, force: true}); });

function fixture(meta: Record<string, unknown> = HEADER) {
  const root = mkdtempSync(join(tmpdir(), 'atz-codex-evidence-'));
  temporary.push(root);
  const full = join(root, 'rollout-2026-11-26-'+THREAD+'.jsonl');
  const index = join(root, 'session_index.jsonl');
  writeFileSync(index, JSON.stringify({id: THREAD, thread_name: 'Picker test'})+'\n');
  writeFileSync(full, row('session_meta', meta)+started(PRIOR)+context(PRIOR, 'gpt-6.2-sol', 'medium'));
  const catalog=join(root,'models_cache.json');
  const levels=['low','medium','high'].map(effort=>({effort}));
  writeFileSync(catalog,JSON.stringify({models:[
    {slug:'gpt-6.2-sol',display_name:'Sol',visibility:'list',supported_reasoning_levels:levels},
    {slug:CHOICE.modelId,display_name:CHOICE.model,visibility:'list',supported_reasoning_levels:levels},
  ]}));
  const bind = createCodexDesktopTurnBinder(root, async () => [{full, size: 0, mtimeMs: 0}]);
  return {index,full,catalog,bind,append:(value:string)=>appendFileSync(full,value)};
}

test('automatic selection rechecks the catalog and original turn and verifies the planned model',async()=>{
  const f=fixture(), binding=await f.bind('Picker test',{effort:'high'});
  if(typeof binding==='string')throw Error(binding);
  expect(binding.modelPair?.('high')?.selected).toEqual({model:CHOICE.model,modelId:CHOICE.modelId});
  const read=binding.mark(CHOICE)!;
  f.append(started(NEXT)+context(NEXT,'gpt-6.2-sol','high'));
  expect(read()).toMatchObject({state:'observed',matches:false,next:{model:'gpt-6.2-sol',effort:'high'}});
  expect(binding.mark(CHOICE)).toBeNull();

  const fresh=await f.bind('Picker test',{effort:'high'});
  if(typeof fresh==='string')throw Error(fresh);
  writeFileSync(f.catalog,JSON.stringify({models:[]}));
  expect(fresh.mark(CHOICE)).toBeNull();
});

test('readback reports the first next turn even if a later turn matches, and omits message payloads',async()=>{
  const f=fixture(), binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  expect(binding.starting).toMatchObject({model:'gpt-6.2-sol',effort:'medium',turnId:PRIOR});
  const read=binding.mark()!;
  expect(read()).toEqual({state:'awaiting-next-request'});
  f.append(context(PRIOR,'gpt-6.2-sol','high')+started(NEXT));
  const nextContext=context(NEXT,'gpt-6.2-sol','medium');
  f.append(nextContext.slice(0,-1));
  expect(read()).toEqual({state:'awaiting-next-request'});
  f.append('\n'+row('event_msg',{type:'user_message',message:'private message'})+started(LATER)+context(LATER,CHOICE.modelId,CHOICE.effort));
  expect(read()).toMatchObject({state:'observed',source:'codex-turn-context',matches:false,
    previous:{turnId:PRIOR,model:'gpt-6.2-sol',effort:'medium'},next:{turnId:NEXT,model:'gpt-6.2-sol',effort:'medium'}});
  expect(JSON.stringify(read())).not.toContain('private message');
});

test('confirm only the bound local Desktop turn after the cursor',async()=>{
  const f=fixture(), binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  const read=binding.mark()!;
  f.append(started(NEXT)+context(NEXT,CHOICE.modelId,CHOICE.effort));
  expect(read()).toMatchObject({state:'observed',matches:true,next:{turnId:NEXT,model:CHOICE.modelId,effort:CHOICE.effort}});
});

test('Paseo Codex reads the first request after its change from the daemon-bound rollout',async()=>{
  const cwd='/paseo/fixture';
  const f=fixture({...HEADER,cwd,originator:'codex_cli_rs',source:'vscode'});
  const desktop=fixture();
  const agent={title:'Paseo Codex',provider:'codex',cwd,persistence:{provider:'codex',sessionId:THREAD,nativeHandle:THREAD}};
  let full=f.full;
  const bind=createPaseoTurnBinder('/unused-fixture-daemon','/unused-claude-projects',{
    readSessions:async()=>({complete:true,agents:[agent]}),recentCodex:async()=>[{full,size:0,mtimeMs:0}],
  });
  expect(await bind('Picker test',CHOICE)).toBe('target-unconfirmed');
  full=desktop.full;
  expect(await bind('Paseo Codex',CHOICE)).toBe('runtime-unavailable');
  full=f.full;
  agent.cwd='/different';
  expect(await bind('Paseo Codex',CHOICE)).toBe('runtime-unavailable');
  agent.cwd=cwd;
  const original=await bind('Paseo Codex',CHOICE);
  if(typeof original==='string')throw Error(original);
  expect(original.sessionId).toBe(THREAD);
  expect(original.starting.turnId).toBe(PRIOR);
  const read=original.mark()!;
  f.append(started(NEXT)+context(NEXT,'gpt-6.2-sol','medium')); // Old turn appended late.
  expect(read()).toEqual({state:'awaiting-next-request'});
  const newRow=(type:string,payload:object)=>JSON.stringify({timestamp:new Date(Date.now()+1000).toISOString(),type,payload})+'\n';
  f.append(newRow('event_msg',{type:'task_started',turn_id:LATER})+
    newRow('turn_context',{turn_id:LATER,model:CHOICE.modelId,effort:CHOICE.effort}));
  expect(read()).toMatchObject({state:'observed',matches:true,next:{turnId:LATER,model:CHOICE.modelId,effort:CHOICE.effort}});
  expect(original.mark()).toBeNull();
});

test('an unobservable first turn, truncated rollout or missing catalog option cannot prove a later turn',async()=>{
  const f=fixture(), binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  const read=binding.mark()!;
  f.append(started(NEXT)+started(LATER)+context(LATER,CHOICE.modelId,CHOICE.effort));
  expect(read()).toEqual({state:'unavailable',reason:'turn-context-unavailable'});
  const after=binding.mark()!;
  writeFileSync(f.full,'');
  expect(after()).toEqual({state:'unavailable',reason:'rollout-changed'});
  expect(await f.bind('Picker test',{...CHOICE,effort:'ultra'})).toBe('unsupported-option');
});

test('duplicate or renamed titles and another runtime provider are refused before selection',async()=>{
  const f=fixture(), binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  appendFileSync(f.index,JSON.stringify({id:LATER,thread_name:'Picker test'})+'\n');
  expect(binding.mark()).toBeNull();
  expect(await f.bind('Picker test',CHOICE)).toBe('target-unconfirmed');
  const foreign=fixture({...HEADER,model_provider:'custom'});
  expect(await foreign.bind('Picker test',CHOICE)).toBe('runtime-unavailable');
});


test('an in-flight turn remains bound after a large tool result passes the context out of the short tail',async()=>{
  const f=fixture();
  f.append(row('response_item',{type:'function_call_output',output:'x'.repeat(600*1024)}));
  const binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  expect(binding.starting).toMatchObject({turnId:PRIOR,effort:'medium'});
  const read=binding.mark()!;
  f.append(started(NEXT)+context(NEXT,CHOICE.modelId,CHOICE.effort));
  expect(read()).toMatchObject({state:'observed',matches:true});
});


test('an internally initiated turn does not claim the next composer request',async()=>{
  const f=fixture(),binding=await f.bind('Picker test',CHOICE);
  if(typeof binding==='string')throw Error(binding);
  const read=binding.mark()!;
  f.append(row('event_msg',{type:'task_started',turn_id:NEXT,
    turn_attribution:{parent_turn_id:PRIOR,turn_trigger:'delegation'}})+context(NEXT,CHOICE.modelId,CHOICE.effort));
  expect(read()).toEqual({state:'awaiting-next-request'});
  f.append(row('event_msg',{type:'task_started',turn_id:LATER,turn_attribution:{turn_trigger:'composer'}})
    +context(LATER,'gpt-6.2-sol','medium'));
  expect(read()).toMatchObject({state:'observed',matches:false,next:{turnId:LATER}});
});

test('an iPhone request is the first next turn even if a later desktop request matches', async () => {
  const f = fixture();
  const binding = await f.bind('Picker test', CHOICE);
  if (typeof binding === 'string') throw Error(binding);
  const read = binding.mark()!;
  f.append(row('event_msg', {type:'task_started', turn_id:NEXT,
    turn_attribution:{parent_turn_id:null, turn_trigger:'remote_ios'}})
    +context(NEXT, 'gpt-6.2-sol', 'medium')
    +started(LATER)+context(LATER, CHOICE.modelId, CHOICE.effort));
  expect(read()).toMatchObject({state:'observed', matches:false, next:{turnId:NEXT}});
});

test('a request whose trigger is user (Codex Desktop\'s current rollouts, 2026-12-13) is the person\'s next turn', async () => {
  const f = fixture();
  const binding = await f.bind('Picker test', CHOICE);
  if (typeof binding === 'string') throw Error(binding);
  const read = binding.mark()!;
  f.append(row('event_msg', {type:'task_started', turn_id:NEXT,
    turn_attribution:{parent_turn_id:null, turn_trigger:'user'}})
    +context(NEXT, CHOICE.modelId, CHOICE.effort));
  expect(read()).toMatchObject({state:'observed', matches:true, next:{turnId:NEXT}});
});

test('startup reports only the calling Desktop request and the first context, even after new output', async () => {
  const f = fixture();
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  f.append(context(PRIOR, CHOICE.modelId, CHOICE.effort)
    +row('event_msg', {type:'task_started', turn_id:NEXT,
      turn_attribution:{parent_turn_id:PRIOR, turn_trigger:'delegation'}})
    +context(NEXT, CHOICE.modelId, CHOICE.effort)
    +'{"partial":');
  expect(await activeCodexDesktopTurn(THREAD, recent)).toEqual({
    source:'codex-turn-context', model:'gpt-6.2-sol', effort:'medium',
  });
  expect(await activeCodexDesktopTurn(LATER, recent)).toBeNull();
  expect(await activeCodexDesktopTurn(THREAD, async () => [...await recent(), ...await recent()])).toBeNull();
  f.append('null}\n'+row('event_msg', {type:'task_complete',turn_id:PRIOR}));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  f.append(started(LATER));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
});

const userDesktopHeader = {...HEADER, source:'vscode', thread_source:'user'};
const userCliHeader = {...HEADER, originator:'codex-tui', source:'cli', thread_source:'user'};
const output = (size:number) => row('response_item', {type:'function_call_output', output:'x'.repeat(size)});

test('large CLI output preserves only the active initial pair, even with a later context for the same turn', async () => {
  const f = fixture(userCliHeader);
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  f.append(started(NEXT) + context(NEXT, 'gpt-6.3-astra', 'ultra'));
  f.append(output(9 * 1024 * 1024));
  f.append(context(NEXT, 'gpt-6.2-sol', 'low'));
  expect(await activeCodexShellTurn(THREAD, recent)).toEqual({
    source:'codex-turn-context', model:'gpt-6.3-astra', effort:'ultra',
  });
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  f.append(row('event_msg', {type:'turn_aborted', turn_id:NEXT}));
  expect(await activeCodexShellTurn(THREAD, recent)).toBeNull();
});

test('the Desktop request and its context can straddle read boundaries behind many completed outputs', async () => {
  const f = fixture(userDesktopHeader);
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  const start = started(NEXT);
  const pair = context(NEXT, CHOICE.modelId, CHOICE.effort);
  const split = (line:string, marker:string, trailing = 0) => {
    const after = line.length - line.indexOf(marker) - 4 + trailing;
    return line + output(512 * 1024 - after - output(0).length);
  };
  // Align the middle of each marker with a page boundary measured from EOF.
  const paddedPair = split(pair, 'turn_context');
  f.append(split(start, 'task_started', paddedPair.length % (512 * 1024)) + paddedPair);
  const page = output(512 * 1024 - output(0).length);
  for (let i=0; i<17; ++i) f.append(page);
  expect(await activeCodexDesktopTurn(THREAD, recent, NEXT)).toEqual({
    source:'codex-turn-context', model:CHOICE.modelId, effort:CHOICE.effort,
  });
  expect(await activeCodexDesktopTurn(THREAD, recent, PRIOR)).toBeNull();
  f.append(started(LATER));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
});

test('ambiguous latest records cannot fall back to an earlier active pair', async () => {
  for (const suffix of [
    started('invalid-turn'),
    started(NEXT).trimEnd(),
    row('event_msg', {type:'task_started'}),
    row('event_msg', {type:'task_started', turn_id:NEXT, turn_attribution:{turn_id:PRIOR}}) + context(NEXT, CHOICE.modelId, 'high'),
    row('session_meta', {...userCliHeader, id:LATER}),
    context(NEXT, CHOICE.modelId, CHOICE.effort),
  ]) {
    const f = fixture(userCliHeader);
    f.append(suffix);
    expect(await activeCodexShellTurn(THREAD, async () => [{full:f.full, size:0, mtimeMs:0}])).toBeNull();
  }
});

test('Desktop can only trace delegated records back to the exact named parent', async () => {
  const f = fixture(userDesktopHeader);
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  f.append(row('event_msg', {type:'task_started', turn_id:NEXT,
    turn_attribution:{parent_turn_id:LATER, turn_trigger:'delegation'}}) + context(NEXT, CHOICE.modelId, CHOICE.effort));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  expect(await activeCodexDesktopTurn(THREAD, recent, PRIOR)).toBeNull();
});

test('the current runtime stays unavailable beyond the bounded search', async () => {
  const f = fixture(userCliHeader);
  truncateSync(f.full, 129 * 1024 * 1024);
  f.append('\n' + context(PRIOR, CHOICE.modelId, CHOICE.effort));
  expect(await activeCodexShellTurn(THREAD, async () => [{full:f.full, size:0, mtimeMs:0}])).toBeNull();
});

function goalStarted(attribution: Record<string, unknown> = {}, root = PRIOR) {
  return row('event_msg', {type:'task_started', turn_id:NEXT, root_turn_id:root,
    turn_attribution:{turn_trigger:'goal', turn_id:NEXT, root_turn_id:root,
      parent_turn_id:PRIOR, initiating_agent_path:null, ...attribution}});
}

test('a Desktop goal continuation has its own current runtime but the next user request still owns the picker receipt', async () => {
  const f = fixture(userDesktopHeader);
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  const binding = await f.bind('Picker test', CHOICE);
  if (typeof binding === 'string') throw Error(binding);
  const read = binding.mark()!;
  f.append(row('event_msg', {type:'task_complete', turn_id:PRIOR}) + goalStarted());
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  f.append(context(NEXT, CHOICE.modelId, 'high') + context(NEXT, 'gpt-6.2-sol', 'low'));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toEqual({source:'codex-turn-context', model:CHOICE.modelId, effort:'high'});
  expect(read()).toEqual({state:'awaiting-next-request'});
  f.append(row('event_msg', {type:'turn_aborted', turn_id:NEXT}));
  expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  f.append(started(LATER) + context(LATER, 'gpt-6.2-sol', 'medium'));
  expect(read()).toMatchObject({state:'observed', matches:false, next:{turnId:LATER, model:'gpt-6.2-sol', effort:'medium'}});
});

test('a Desktop provider starts a new root goal turn without reporting another thread or changing the picker receipt', async () => {
  const f = fixture(userDesktopHeader);
  const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
  const binding = await f.bind('Picker test', CHOICE);
  if (typeof binding === 'string') throw Error(binding);
  const read = binding.mark()!;
  f.append(row('event_msg', {type:'task_complete', turn_id:PRIOR}) +
    goalStarted({parent_turn_id:null}, NEXT) + context(NEXT, CHOICE.modelId, 'high'));
  expect(await activeCodexDesktopTurn(THREAD, recent, NEXT)).toEqual({
    source:'codex-turn-context', model:CHOICE.modelId, effort:'high',
  });
  expect(await activeCodexDesktopTurn(THREAD, recent, PRIOR)).toBeNull();
  expect(read()).toEqual({state:'awaiting-next-request'});
  f.append(row('event_msg', {type:'task_complete', turn_id:NEXT}));
  expect(await activeCodexDesktopTurn(THREAD, recent, NEXT)).toBeNull();
});

test('workers, inherited parent turns and malformed goal ancestry cannot supply the Desktop runtime', async () => {
  for (const meta of [
    {...userDesktopHeader, source:{subagent:{thread_spawn:{}}}},
    {...userDesktopHeader, thread_source:'subagent'},
  ]) {
    const f = fixture(meta);
    // A worker rollout can include the original unfinished human turn before its own goal record.
    f.append(goalStarted() + context(NEXT, CHOICE.modelId, 'high'));
    expect(await activeCodexDesktopTurn(THREAD, async () => [{full:f.full, size:0, mtimeMs:0}])).toBeNull();
    f.append(goalStarted({parent_turn_id:null}, NEXT) + context(NEXT, CHOICE.modelId, 'high'));
    expect(await activeCodexDesktopTurn(THREAD, async () => [{full:f.full, size:0, mtimeMs:0}])).toBeNull();
  }
  for (const [header, attribution] of [
    [HEADER, {}],
    [userDesktopHeader, {parent_turn_id:null}],
    [userDesktopHeader, {parent_turn_id:null, root_turn_id:NEXT}],
    [userDesktopHeader, {parent_turn_id:NEXT}],
    [userDesktopHeader, {turn_id:PRIOR}],
    [userDesktopHeader, {root_turn_id:LATER}],
    [userDesktopHeader, {initiating_agent_path:'/root'}],
    [userDesktopHeader, {turn_trigger:'delegation'}],
  ] as const) {
    const f = fixture(header);
    f.append(row('event_msg', {type:'task_complete', turn_id:PRIOR}) + goalStarted(attribution) + context(NEXT, CHOICE.modelId, 'high'));
    expect(await activeCodexDesktopTurn(THREAD, async () => [{full:f.full, size:0, mtimeMs:0}])).toBeNull();
  }
});

test('startup does not return context from a mismatched provider or conversation header', async () => {
  const foreign = fixture({...HEADER, model_provider:'custom'});
  const other = fixture({...HEADER, id:LATER});
  for (const f of [foreign, other]) {
    const recent = async () => [{full:f.full, size:0, mtimeMs:0}];
    expect(await activeCodexDesktopTurn(THREAD, recent)).toBeNull();
  }
});

// Codex renames a new chat after its first reply (live 2026-12-01: "say ok" → "Acknowledge with OK").
const OTHER = '01800000-0000-7000-8000-0000000000aa';
const userMessage = (text: string) => row('event_msg', {type: 'item_completed', item: {type: 'UserMessage', content: [{type: 'text', text}]}});
function renameFixture(rollouts: Array<{id: string; first?: string}>, indexRows: Array<{id: string; name: string}>) {
  const root = mkdtempSync(join(tmpdir(), 'atz-codex-rename-'));
  temporary.push(root);
  writeFileSync(join(root, 'session_index.jsonl'), indexRows.map(r => JSON.stringify({id: r.id, thread_name: r.name})+'\n').join(''));
  const files = rollouts.map(r => {
    const full = join(root, `rollout-2026-12-01T11-44-08-${r.id}.jsonl`);
    writeFileSync(full, row('session_meta', {...HEADER, id: r.id})+(r.first === undefined ? '' : userMessage(r.first+'\n'))+started(PRIOR)+context(PRIOR, 'gpt-6.2-sol', 'medium'));
    return {full, size: 0, mtimeMs: 0};
  });
  return {root, bind: createCodexDesktopTurnBinder(root, async () => files)};
}

test('a never-indexed new chat follows its rename only through its own first message, and never between two', async () => {
  const f = renameFixture([{id: THREAD, first: 'say ok'}, {id: OTHER, first: 'something else'}], [{id: THREAD, name: 'Acknowledge with OK'}]);
  expect(await f.bind.followRename!('say ok', 'Acknowledge with OK')).toBe(THREAD);
  expect(await f.bind.followRename!('say hi', 'Acknowledge with OK')).toBeNull();
  expect(await f.bind.followRename!('say ok', 'Unknown title')).toBeNull();
  expect(await f.bind.followRename!('Acknowledge with OK', 'Acknowledge with OK')).toBeNull();

  const twins = renameFixture([{id: THREAD, first: 'say ok'}, {id: OTHER, first: 'say ok'}], [{id: THREAD, name: 'Acknowledge with OK'}]);
  expect(await twins.bind.followRename!('say ok', 'Acknowledge with OK')).toBeNull();
});

test('an indexed rename is followed only when the old title belonged to that thread alone', async () => {
  const f = renameFixture([{id: THREAD}], [{id: THREAD, name: 'Picker test'}, {id: THREAD, name: 'Picker test renamed'}]);
  expect(await f.bind.followRename!('Picker test', 'Picker test renamed')).toBe(THREAD);
  const shared = renameFixture([{id: THREAD}, {id: OTHER}],
    [{id: THREAD, name: 'Picker test'}, {id: OTHER, name: 'Picker test'}, {id: OTHER, name: 'Other now'}, {id: THREAD, name: 'Picker test renamed'}]);
  expect(await shared.bind.followRename!('Picker test', 'Picker test renamed')).toBeNull();
});

test('a binding keeps reading its own thread after that thread alone is renamed', async () => {
  const f = renameFixture([{id: THREAD}], [{id: THREAD, name: 'Picker test'}]);
  const binding = await f.bind('Picker test', {effort: 'high'});
  if (typeof binding === 'string') throw Error(binding);
  appendFileSync(join(f.root, 'session_index.jsonl'), JSON.stringify({id: THREAD, thread_name: 'Picker test renamed'})+'\n');
  expect(binding.mark()).not.toBeNull();
  appendFileSync(join(f.root, 'session_index.jsonl'), JSON.stringify({id: OTHER, thread_name: 'Picker test'})+'\n');
  expect(binding.mark()).toBeNull();
});

test('a user Codex TUI reports only its own live pair to the shell, never to Desktop control', async () => {
  const f=fixture(userCliHeader);
  const recent=async()=>[{full:f.full, size:0, mtimeMs:0}];
  expect(await activeCodexShellTurn(THREAD,recent)).toEqual({source:'codex-turn-context',model:'gpt-6.2-sol',effort:'medium'});
  expect(await activeCodexDesktopTurn(THREAD,recent)).toBeNull();
  expect(await f.bind('Picker test',{effort:'high'})).toBe('runtime-unavailable');
  expect(await activeCodexShellTurn(NEXT,recent)).toBeNull();
  expect(await activeCodexShellTurn(THREAD,async()=>[...await recent(),...await recent()])).toBeNull();
  f.append(row('event_msg',{type:'task_complete',turn_id:PRIOR}));
  expect(await activeCodexShellTurn(THREAD,recent)).toBeNull();
  f.append(started(NEXT)+context(NEXT,'gpt-6.2-astra','high'));
  expect(await activeCodexShellTurn(THREAD,recent)).toMatchObject({effort:'high'});
  f.append(row('event_msg',{type:'task_started',turn_id:LATER,turn_attribution:{turn_trigger:'agent',parent_turn_id:NEXT}}));
  expect(await activeCodexShellTurn(THREAD,recent)).toBeNull();
  for (const other of [{source:'exec'},{model_provider:'other'},{originator:'proxy'},{thread_source:'agent'}]) {
    const {full}=fixture({...userCliHeader,...other});
    expect(await activeCodexShellTurn(THREAD,async()=>[{full,size:0,mtimeMs:0}])).toBeNull();
  }
});
