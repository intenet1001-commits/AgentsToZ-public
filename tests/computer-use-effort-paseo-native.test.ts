import {expect,test} from 'bun:test';
import type {PaseoAgent,PaseoAgentListOptions,PaseoAgentListResult} from '@getpaseo/client';
import {readPaseoThinkingReceipt,setPaseoThinkingForConversation,type PaseoEffortProvider,type PaseoThinkingAgent,type ReceiptBinding} from '../src/computerUseEffortPaseoNative';
import {readPaseoEffortAgents} from '../src/paseoEffortAgentDirectory';
const base:PaseoThinkingAgent={id:'qa',title:'Test',provider:'claude',model:'claude-haiku-5-5',cwd:'/qa',status:'idle',
 activeTurn:false,archived:false,internal:false,background:false,sessionId:'session',thinkingOptionId:'medium',effectiveThinkingOptionId:'medium'};
function fixture(patch:Partial<PaseoThinkingAgent>={}){
 let current={...base,...patch},listed=[current],connected=true,writes:string[]=[];
 const transport={serverId:'paseo-daemon',canWrite:()=>true,current:()=>connected,list:async()=>({agents:listed,complete:true}),read:async(_id:string)=>current,
  models:async(_cwd:string)=>[{id:'claude-haiku-5-5',label:'Haiku 5.5',levels:['low','medium','high']}],
  set:async(id:string,effort:string)=>{writes.push(id+'/'+effort);current={...current,thinkingOptionId:effort};return {type:'warning'};}};
 const authority={active:()=>true,authorize:async()=>true,runtime:async(_a:PaseoThinkingAgent)=>({model:'claude-haiku-5-5',effort:'medium'}),
  previousOwnEffort:(_a:PaseoThinkingAgent,_before:string)=>false,recordPending:(_change:ReceiptBinding,_previous:string)=>true};
 return {transport,authority,writes,setList:(v:PaseoThinkingAgent[])=>listed=v,replace:(a:Partial<PaseoThinkingAgent>)=>current={...current,...a},
  detach:()=>connected=false,run:(target:{title:string;effort:'low'|'medium'|'high';selfAgentId?:string;modelId?:string}={title:'Test',effort:'high'},ms?:number)=>
    setPaseoThinkingForConversation(transport,target,authority,ms)};
}

const pairModel='claude-sonnet-5-5';
const pairTarget={title:'Test',modelId:pairModel,effort:'high'} as const;
const pairReceipt={serverId:'paseo-daemon',agentId:'qa',sessionId:'session',title:'Test',model:base.model!,
 requestedModel:pairModel,requested:'high',previous:'medium'} as const;

test('Paseo validates the requested model and reserves both settings before one bundle command',async()=>{
 const f=fixture({status:'running',activeTurn:true});
 f.transport.models=async()=>[{id:pairModel,label:'Sonnet 5.5',levels:['high']}];
 let reserved=false;
 f.authority.recordPending=(change,previous)=>{
  expect({...change,previous}).toEqual(pairReceipt);
  return reserved=true;
 };
 const transport={...f.transport,applyPair:async(id:string,model:string,effort:string)=>{
  expect(reserved).toBe(true);
  f.writes.push([id,model,effort].join('/'));
  f.replace({model,thinkingOptionId:effort});
  return {type:'warning'};
 }};
 const target={...pairTarget,selfAgentId:'qa'};
 expect(await setPaseoThinkingForConversation(transport,target,f.authority)).toMatchObject({
  state:'confirmed',write:true,label:'Sonnet 5.5',change:{model:base.model,requestedModel:pairModel},appliesFrom:'next-request',
 });
 expect(f.writes).toEqual(['qa/'+pairModel+'/high']);
 expect(await readPaseoThinkingReceipt(transport,pairReceipt)).toMatchObject({state:'observed',configured:'high'});
});

test('a model without the requested effort is refused before a Paseo receipt or mutation',async()=>{
 const f=fixture();
 f.transport.models=async()=>[{id:pairModel,label:'Sonnet 5.5',levels:['medium']}];
 f.authority.recordPending=()=>{throw Error('invalid pair was reserved');};
 const transport={...f.transport,applyPair:async()=>{f.writes.push('bundle');return null;}};
 expect(await setPaseoThinkingForConversation(transport,pairTarget,f.authority)).toEqual({state:'not-sent',reason:'option-unavailable'});
 expect(await f.run(pairTarget)).toEqual({state:'not-sent',reason:'daemon-unreadable'});
 expect(f.writes).toEqual([]);
});

test('Paseo binds a Codex pair and its receipt to the Codex provider even when the model is also visible elsewhere',async()=>{
 const f=fixture({provider:'codex',model:'gpt-5.5',status:'running',activeTurn:true});
 const receipt={serverId:'paseo-daemon',agentId:'qa',sessionId:'session',title:'Test',provider:'codex',
  model:'gpt-5.5',requestedModel:'gpt-6.2-sol',requested:'high',previous:'medium'} as const;
 f.authority.runtime=async()=>({model:'gpt-5.5',effort:'medium'});
 const providers:PaseoEffortProvider[]=[];
 let reserved=false;
 f.authority.recordPending=(change,previous)=>{
  expect({...change,previous}).toEqual(receipt);
  return reserved=true;
 };
 const transport={...f.transport,models:async(_cwd:string,provider:PaseoEffortProvider)=>{
  providers.push(provider);
  return [{id:'gpt-6.2-sol',label:'GPT-6.2-Sol',levels:['high']}];
 },applyPair:async(id:string,model:string,effort:string)=>{
  expect(reserved).toBe(true);
  f.writes.push([id,model,effort].join('/'));
  f.replace({model,thinkingOptionId:effort});
  return null;
 }};
 const target={title:'Test',selfAgentId:'qa',modelId:'gpt-6.2-sol',effort:'high'} as const;
 expect(await setPaseoThinkingForConversation(transport,{...target,provider:'claude'},f.authority))
  .toEqual({state:'not-sent',reason:'provider-unconfirmed'});
 expect(await setPaseoThinkingForConversation(transport,{...target,provider:'codex'},f.authority))
  .toMatchObject({state:'confirmed',write:true,change:{provider:'codex',model:'gpt-5.5',requestedModel:'gpt-6.2-sol'}});
 expect(providers).toEqual(['codex']);
 expect(f.writes).toEqual(['qa/gpt-6.2-sol/high']);
 expect(await readPaseoThinkingReceipt(transport,receipt)).toMatchObject({state:'observed',configured:'high'});
 expect(await readPaseoThinkingReceipt(transport,{...receipt,provider:undefined})).toEqual({state:'unavailable',reason:'target-unconfirmed'});
});

test('a rejected Paseo bundle can leave a partial change and its receipt needs both values',async()=>{
 const f=fixture();
 f.transport.models=async()=>[{id:pairModel,label:'Sonnet 5.5',levels:['high']}];
 const transport={...f.transport,applyPair:async()=>{
  f.writes.push('bundle');
  f.replace({model:pairModel});
  throw Error('effort rejected after changing model');
 }};
 expect(await setPaseoThinkingForConversation(transport,pairTarget,f.authority)).toMatchObject({state:'unknown',partial:true});
 expect(await readPaseoThinkingReceipt(transport,pairReceipt)).toEqual({state:'partial',model:pairModel,configured:'medium'});
 f.replace({model:base.model,thinkingOptionId:'high'});
 expect(await readPaseoThinkingReceipt(transport,pairReceipt)).toEqual({state:'partial',model:base.model,configured:'high'});
 f.replace({model:pairModel});
 expect(await readPaseoThinkingReceipt(transport,pairReceipt)).toMatchObject({state:'observed',configured:'high'});
 expect(f.writes).toEqual(['bundle']);
});
test('writes the option once and reads back the configured and effective levels',async()=>{
 const f=fixture(),outcome=await f.run();
 expect(f.writes).toEqual(['qa/high']);
 expect(outcome).toMatchObject({state:'confirmed',change:{requested:'high'},write:true,effective:'medium',notice:'warning',appliesFrom:'next-request'});
});
test('wrong provider, duplicate title or native session, and an unsupported effort never dispatch',async()=>{
 for(const type of ['provider','title','session','option']){
  const f=fixture(type==='provider'?{provider:'other-provider'}:{});
  if(type==='title')f.setList([base,{...base,id:'different',sessionId:'another'}]);
  if(type==='session')f.setList([base,{...base,id:'different',title:'other'}]);
  if(type==='option')f.transport.models=async()=>[{id:'claude-haiku-5-5',label:'Haiku 5.5',levels:['low','medium']}];
  expect((await f.run()).state).toBe('not-sent');expect(f.writes).toEqual([]);
 }
});
test('the original authorized source must name the same running conversation',async()=>{
 const f=fixture({status:'running',activeTurn:true});
 expect(await f.run()).toMatchObject({state:'not-sent',reason:'conversation-running'});
 expect(await f.run({title:'Test',effort:'high',selfAgentId:'wrong'})).toMatchObject({state:'not-sent',reason:'target-unconfirmed'});
 expect(await f.run({title:'Test',effort:'high',selfAgentId:'qa'})).toMatchObject({state:'confirmed',write:true});
});
test('never overrides person-selected effort or a value that changed during admission',async()=>{
 const f=fixture({thinkingOptionId:'xhigh'});
 expect(await f.run()).toMatchObject({state:'not-sent',reason:'preserved-current'});
 const g=fixture();
 g.authority.authorize=async()=>{g.replace({thinkingOptionId:'low'});return true;};
 expect(await g.run()).toMatchObject({state:'not-sent',reason:'manual-change'});
 expect(g.writes).toEqual([]);
});
test('when approval resolves after the deadline, no late native command is sent',async()=>{
 const f=fixture();
 let allow!: (v:boolean)=>void;
 f.authority.authorize=()=>new Promise(resolve=>{allow=resolve;});
 expect(await f.run(undefined,25)).toMatchObject({state:'not-sent',reason:'access-changed'});
 allow(true);
 await Bun.sleep(1);
 expect(f.writes).toEqual([]);
});
test('a lost reply after calling the setter is unknown and must never fall through',async()=>{
 const f=fixture();
 f.transport.set=async(id:string,effort:string)=>{f.writes.push(id+'/'+effort);throw Error('connection closed after dispatch');};
 expect(await f.run()).toMatchObject({state:'unknown',change:{agentId:'qa',requested:'high'}});
 expect(f.writes).toEqual(['qa/high']);
});
test('the timeout during a write returns an unknown outcome even if the write eventually finishes',async()=>{
 const f=fixture();let finish!: (value:{type:string})=>void;
 f.transport.set=(id:string,effort:string)=>{f.writes.push(id+'/'+effort);return new Promise(resolve=>{finish=resolve;});};
 expect(await f.run(undefined,25)).toMatchObject({state:'unknown',change:{agentId:'qa'}});
 finish({type:'warning'});
 await Bun.sleep(1);
 expect(f.writes).toEqual(['qa/high']);
});
test('a new daemon cannot settle the old command',async()=>{
 const f=fixture();
 const native=f.transport.set;
 f.transport.set=async(id:string,effort:string)=>{const result=await native(id,effort);f.detach();return result;};
 expect(await f.run()).toMatchObject({state:'unknown',change:{agentId:'qa'}});
});


test('closed conversations and off never reach the model or dispatch paths',async()=>{
 const f=fixture({status:'closed'});
 expect(await f.run()).toMatchObject({state:'not-sent',reason:'target-unconfirmed'});
 expect(await f.run({title:'Test',effort:'off' as never})).toMatchObject({state:'not-sent',reason:'option-unavailable'});
 expect(f.writes).toEqual([]);
});


test('no native write can run before the pending receipt was recorded',async()=>{
 const f=fixture(),native=f.transport.set;
 let marker=false;
 f.authority.recordPending=()=>{marker=true;return true;};
 f.transport.set=async(id,effort)=>{expect(marker).toBe(true);return native(id,effort);};
 expect((await f.run()).state).toBe('confirmed');
 const g=fixture();
 g.authority.recordPending=()=>{throw Error('disk write failed');};
 expect(await g.run()).toEqual({state:'not-sent',reason:'receipt-unavailable'});
 expect(g.writes).toEqual([]);
});


test('reads the original outcome after a reconnect without replaying the write',async()=>{
 const f=fixture();
 const receipt={serverId:'paseo-daemon',agentId:'qa',sessionId:'session',title:'Test',model:'claude-haiku-5-5',requested:'high' as const};
 expect(await readPaseoThinkingReceipt(f.transport,receipt)).toEqual({state:'pending',configured:'medium'});
 f.replace({thinkingOptionId:'high',effectiveThinkingOptionId:'medium'});
 expect(await readPaseoThinkingReceipt(f.transport,receipt)).toEqual({state:'observed',configured:'high',effective:'medium'});
 expect(await readPaseoThinkingReceipt({...f.transport,serverId:'different'},receipt)).toEqual({state:'unavailable',reason:'target-unconfirmed'});
 f.setList([base,{...base,id:'duplicate',title:'another title'}]);
 expect(await readPaseoThinkingReceipt(f.transport,receipt)).toEqual({state:'unavailable',reason:'target-unconfirmed'});
 expect(f.writes).toEqual([]);
});

function directoryAgent(number:number,patch:Partial<PaseoAgent>={}):PaseoAgent{
 return {id:'12345678-0000-4000-8000-'+String(number).padStart(12,'0'),...patch} as PaseoAgent;
}

function directoryPage(agents:PaseoAgent[],nextCursor:string|null):Pick<PaseoAgentListResult,'entries'|'pageInfo'>{
 return {entries:agents.map(agent=>({agent})) as PaseoAgentListResult['entries'],
  pageInfo:{hasMore:nextCursor!==null,nextCursor,prevCursor:null}};
}

test('Paseo effort includes later pages in its uniqueness check',async()=>{
 const first=Array.from({length:200},(_,index)=>directoryAgent(index));
 const target=directoryAgent(200,{title:'Later conversation'});
 const queries:PaseoAgentListOptions[]=[];
 const agents=await readPaseoEffortAgents(async query=>{
  queries.push(query);
  return query.page?.cursor?directoryPage([target,directoryAgent(201,{internal:true})],null):directoryPage(first,'next');
 },()=>true);
 expect(agents).toEqual([...first,target]);
 expect(queries.map(query=>query.page)).toEqual([{limit:200,cursor:undefined},{limit:200,cursor:'next'}]);
 expect(queries.map(query=>query.sort)).toEqual([
  [{key:'created_at',direction:'desc'}],[{key:'created_at',direction:'desc'}],
 ]);
});

test('Paseo refuses a partial directory after a cursor problem, repeated agents, or its page budget',async()=>{
 const first=directoryPage([directoryAgent(0)],'first');
 const endings=[
  directoryPage([directoryAgent(1)],'first'),
  directoryPage([directoryAgent(0)],null),
  directoryPage([],'second'),
  {...directoryPage([directoryAgent(1)],null),pageInfo:{hasMore:true,nextCursor:null,prevCursor:null}},
 ];
 for(const invalidEnd of endings){
  expect(await readPaseoEffortAgents(async query=>query.page?.cursor?invalidEnd:first,()=>true)).toBeNull();
 }
 let calls=0;
 expect(await readPaseoEffortAgents(async()=>directoryPage([directoryAgent(++calls)],String(calls)),()=>true)).toBeNull();
 expect(calls).toBe(3);
});

test('Paseo drops all pages if its local daemon changes during the read',async()=>{
 let current=true;
 let calls=0;
 const agents=await readPaseoEffortAgents(async()=>{
  calls++;
  if(calls===2)current=false;
  return directoryPage([directoryAgent(calls)],calls===1?'next':null);
 },()=>current);
 expect(agents).toBeNull();
 expect(calls).toBe(2);
});
