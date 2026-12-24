import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createMobileAgentsHost,type MobileAgentGrant,type MobileAgentInventory} from '../src/mobileAgentsHost';
import {
  MOBILE_AGENT_SCREEN_ACTION,MOBILE_AGENT_SCREEN_BYTES,MOBILE_AGENT_SCREEN_COLS,MOBILE_AGENT_SCREEN_ROWS,MOBILE_AGENT_SCREEN_TEXT,
  mobileAgentScreenLines,mobileAgentScreenRow,normalizeMobileAgentScreen,
} from '../src/mobileAgents';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {readContextOrcaScreen} from '../src/contextOrcaCommand';
import {agentScreenSwipe} from '../src/RemoteAgentScreen';
import type {ContextSession} from '../src/contextSessionMemoryPath';

function session(over:Partial<ContextSession>&{sessionId:string;cwd:string}):ContextSession {
  return {sourceAgent:'claude',modelId:null,modelName:null,windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,
    ageMs:30_000,state:'active',clientLabel:'Claude Code',surfaceKind:'terminal',surfaceLabel:'터미널',surfaceDetail:null,surfacePresence:'live',
    navigation:{available:false,kind:null,exact:false,actionLabel:null,detail:''},...over} as ContextSession;
}
const targets=[{targetId:'rt-app',cwd:'/w/app'},{targetId:'rt-other',cwd:'/w/other'}];
const grant:MobileAgentGrant=new Map([['rt-app',{controlId:'ctl-app-0001',name:'App'}]]);
const NOW=Date.parse('2026-11-23T05:00:00.000Z');

function host(sessions:ContextSession[],over:Partial<Parameters<typeof createMobileAgentsHost>[0]>={}) {
  let n=0,t=NOW;const reads:string[]=[];
  const inventory:MobileAgentInventory={targets,sessions,canonical:p=>p};
  const h=createMobileAgentsHost({
    inventory:async()=>inventory,
    workrooms:async()=>({sessions:[{id:'wr-session-1',targetId:'rt-app',agent:'claude',createdAt:new Date(NOW).toISOString()},
      {id:'wr-session-2',targetId:'rt-other',agent:'codex',createdAt:new Date(NOW).toISOString()}],activity:[]}),
    branch:()=>null,
    navigate:async()=>({success:true,exact:true}),
    activateApp:async()=>true,
    screenFingerprint:async()=>null,
    readScreen:async(s,surface)=>{reads.push(`${surface}:${s.sessionId}`);return ['\u001b[1m● Done\u001b[0m','  ❯ ',''];},
    workroomScreen:async(id,target)=>{reads.push(`workroom:${id}:${target}`);return ['claude> hello','\u0007bell'];},
    mint:()=>`ag_${(++n).toString(16).padStart(32,'0')}`,
    now:()=>t,
    ...over,
  });
  return {h,reads,inventory,advance:(ms:number)=>{t+=ms;}};
}
const orca=session({sessionId:'s-orca',cwd:'/w/app',surfaceKind:'orca-worktree',navigation:{available:true,kind:'orca-worktree-terminal',exact:true,actionLabel:null,detail:''}});
const cmux=session({sessionId:'s-cmux',cwd:'/w/app',surfaceKind:'cmux'});
const desk=session({sessionId:'s-desk',cwd:'/w/app',surfaceKind:'desktop-app'});
const iterm=session({sessionId:'s-iterm',cwd:'/w/app',surfaceKind:'iterm'});

describe('「에이전트 화면」 on the Mac (agents.screen)', () => {
  test('Orca and cmux rows answer their terminal text, stripped and stamped', async () => {
    const {h,reads}=host([orca,cmux]);
    const {rows}=await h.list('phone-a',grant);
    const ref=(surface:string)=>rows.find(r=>r.surface===surface)!.ref;
    const shot=await h.screen('phone-a',{agentRef:ref('orca')},grant,()=>true);
    expect(shot).toEqual({status:'text',lines:['● Done','  ❯'],truncated:false,capturedAt:'2026-11-23T05:00:00.000Z'});
    expect((await h.screen('phone-a',{agentRef:ref('cmux')},grant,()=>true)).status).toBe('text');
    expect(reads).toEqual(['orca:s-orca','cmux:s-cmux']);
  });

  test('apps without a text screen are 「미리보기 없음」 and nothing is read', async () => {
    const {h,reads}=host([desk,iterm]);
    const {rows}=await h.list('phone-a',grant);
    for(const r of rows.filter(r=>r.kind==='external'))
      expect(await h.screen('phone-a',{agentRef:r.ref},grant,()=>true)).toEqual({status:'unavailable',reason:'no-preview',capturedAt:'2026-11-23T05:00:00.000Z'});
    expect(reads).toEqual([]);
    expect(MOBILE_AGENT_SCREEN_TEXT['no-preview']).toContain('미리보기 없음');
  });

  test('a generic agent CLI Workroom stays on this Mac: never listed, never read', async () => {
    const created=new Date(NOW).toISOString();
    const {h,reads}=host([],{workrooms:async()=>({sessions:[{id:'wr-session-1',targetId:'rt-app',agent:'claude',createdAt:created},
      {id:'wr-gemini-1',targetId:'rt-app',agent:'gemini',createdAt:created},{id:'wr-cursor-1',targetId:'rt-app',agent:'cursor',createdAt:created}],
      activity:[{sessionId:'wr-gemini-1',state:'needs-answer',since:NOW},{sessionId:'wr-session-1',state:'working',since:NOW}]})});
    const {rows}=await h.list('phone-a',grant);
    expect(rows.filter(r=>r.kind==='workroom').map(r=>r.ref)).toEqual(['wr-session-1']);
    expect(rows.some(r=>r.agent==='gemini'||r.agent==='other')).toBe(false);
    for(const sessionId of ['wr-gemini-1','wr-cursor-1'])
      expect(await h.screen('phone-a',{sessionId},grant,()=>true)).toEqual({status:'refused',code:'session-ended'});
    expect(reads).toEqual([]);
    expect((await h.screen('phone-a',{sessionId:'wr-session-1'},grant,()=>true)).status).toBe('text');
  });

  test('a read that gave nothing is `unreadable`, never an error', async () => {
    const {h}=host([orca],{readScreen:async()=>null});
    const {rows}=await h.list('phone-a',grant);
    expect(await h.screen('phone-a',{agentRef:rows.find(r=>r.kind==='external')!.ref},grant,()=>true)).toMatchObject({status:'unavailable',reason:'unreadable'});
    const failing=host([orca],{readScreen:async()=>{throw Error('orca down');}});
    const listed=await failing.h.list('phone-a',grant);
    expect(await failing.h.screen('phone-a',{agentRef:listed.rows.find(r=>r.kind==='external')!.ref},grant,()=>true)).toMatchObject({status:'unavailable',reason:'unreadable'});
  });

  test('a Workroom row reads its headless screen, only inside the grant', async () => {
    const {h,reads}=host([]);
    expect(await h.screen('phone-a',{sessionId:'wr-session-1'},grant,()=>true)).toEqual({status:'text',lines:['claude> hello','bell'],truncated:false,capturedAt:'2026-11-23T05:00:00.000Z'});
    expect(await h.screen('phone-a',{sessionId:'wr-session-2'},grant,()=>true)).toEqual({status:'refused',code:'session-moved'});
    expect(await h.screen('phone-a',{sessionId:'wr-missing-1'},grant,()=>true)).toEqual({status:'refused',code:'session-ended'});
    expect(reads).toEqual(['workroom:wr-session-1:rt-app']);
  });

  test('refs stay bound to one phone; viewing keeps the shown ref alive, a new list replaces it', async () => {
    const {h,advance}=host([orca]);
    const ref=(await h.list('phone-a',grant)).rows.find(r=>r.kind==='external')!.ref;
    expect(await h.screen('phone-b',{agentRef:ref},grant,()=>true)).toEqual({status:'refused',code:'ref-expired'});
    for(let i=0;i<5;i++){advance(60_000);expect((await h.screen('phone-a',{agentRef:ref},grant,()=>true)).status).toBe('text');}
    advance(121_000);
    expect(await h.screen('phone-a',{agentRef:ref},grant,()=>true)).toEqual({status:'refused',code:'ref-expired'});
    const fresh=(await h.list('phone-a',grant)).rows.find(r=>r.kind==='external')!.ref;
    expect(fresh).not.toBe(ref);
  });

  test('a session that moved out of the grant or ended is refused', async () => {
    const moving=host([orca]);
    const ref=(await moving.h.list('phone-a',grant)).rows.find(r=>r.kind==='external')!.ref;
    moving.inventory.sessions=[{...orca,cwd:'/w/other'}];
    expect(await moving.h.screen('phone-a',{agentRef:ref},grant,()=>true)).toEqual({status:'refused',code:'session-moved'});
    moving.inventory.sessions=[];
    expect(await moving.h.screen('phone-a',{agentRef:ref},grant,()=>true)).toEqual({status:'refused',code:'session-ended'});
  });

  test('one read per phone at a time', async () => {
    let release=()=>{};
    const {h}=host([],{workroomScreen:()=>new Promise(resolve=>{release=()=>resolve(['x']);})});
    const first=h.screen('phone-a',{sessionId:'wr-session-1'},grant,()=>true);
    await Bun.sleep(0);
    expect(await h.screen('phone-a',{sessionId:'wr-session-1'},grant,()=>true)).toEqual({status:'refused',code:'busy'});
    release();
    expect((await first).status).toBe('text');
  });

  test('a revoked phone gets nothing', async () => {
    const {h}=host([]);
    await expect(h.screen('phone-a',{sessionId:'wr-session-1'},grant,()=>false)).rejects.toThrow('권한');
  });
});

describe('the screen text stays inside one reply', () => {
  test('rows lose escapes, control and bidi characters and are capped in columns', () => {
    expect(mobileAgentScreenRow('\u001b[31mred\u001b[0m\tx‮  ')).toBe('red  x');
    expect(mobileAgentScreenRow('\u001b]0;title\u0007prompt')).toBe('prompt');
    expect([...mobileAgentScreenRow('가'.repeat(400))].length).toBe(MOBILE_AGENT_SCREEN_COLS);
  });
  test('the newest rows are kept within the row and byte caps', () => {
    const many=Array.from({length:300},(_,i)=>`${i} `+'한'.repeat(150));
    const {lines,truncated}=mobileAgentScreenLines(many);
    expect(truncated).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(MOBILE_AGENT_SCREEN_ROWS);
    expect(lines.at(-1)!.startsWith('299 ')).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(lines)).length).toBeLessThanOrEqual(MOBILE_AGENT_SCREEN_BYTES+2);
    const reply=normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_AGENT_SCREEN_ACTION,
      agentScreen:{status:'text',lines,truncated,capturedAt:new Date(NOW).toISOString()}});
    expect(new TextEncoder().encode(JSON.stringify(reply)).length).toBeLessThanOrEqual(8500);
    expect(mobileAgentScreenLines(['a','','',''])).toEqual({lines:['a'],truncated:false});
  });
});

describe('the wire', () => {
  const req=(workspace:Record<string,unknown>)=>({operation:'workspace',requestId:'req-0000001',targetId:'ctl-app-0001',workspace:{action:MOBILE_AGENT_SCREEN_ACTION,...workspace}});
  test('a request names exactly one row', () => {
    expect(normalizeMobileWorkspaceRequest(req({agentRef:'ag_'+'0'.repeat(32)}))).toBeTruthy();
    expect(normalizeMobileWorkspaceRequest(req({sessionId:'wr-session-1'}))).toBeTruthy();
    expect(()=>normalizeMobileWorkspaceRequest(req({}))).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest(req({agentRef:'ag_'+'0'.repeat(32),sessionId:'wr-session-1'}))).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest(req({agentRef:'wr-session-1'}))).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest(req({sessionId:'ag_'+'0'.repeat(32)}))).toThrow();
    expect(()=>normalizeMobileWorkspaceRequest(req({sessionId:'wr-session-1',query:'x'}))).toThrow();
    expect(workspaceScope(MOBILE_AGENT_SCREEN_ACTION)).toBeNull();
  });
  test('replies are strict', () => {
    const at='2026-11-23T05:00:00.000Z';
    expect(normalizeMobileAgentScreen({status:'text',lines:['ok'],truncated:false,capturedAt:at}).status).toBe('text');
    expect(()=>normalizeMobileAgentScreen({status:'text',lines:['\u001b[1mraw'],truncated:false,capturedAt:at})).toThrow();
    expect(()=>normalizeMobileAgentScreen({status:'text',lines:Array(81).fill('x'),truncated:false,capturedAt:at})).toThrow();
    expect(()=>normalizeMobileAgentScreen({status:'text',lines:['ok'],truncated:false,capturedAt:at,extra:1})).toThrow();
    expect(()=>normalizeMobileAgentScreen({status:'unavailable',reason:'capture',capturedAt:at})).toThrow();
    expect(()=>normalizeMobileAgentScreen({status:'refused',code:'request-reused'})).toThrow();
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_AGENT_SCREEN_ACTION,agentScreen:{status:'refused',code:'busy'},agents:{rows:[]}})).toThrow();
    expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'agents.list',agents:{rows:[]},agentScreen:{status:'refused',code:'busy'}})).toThrow();
  });
  test('the phone reads it in the background and treats an older Mac\'s refusal as expected', () => {
    const r=req({sessionId:'wr-session-1'}) as never;
    expect(isBackgroundTerminalRequest(r)).toBe(true);
    expect(readOnlyTerminalProbe(r)).toBe(true);
  });
});

describe('the gateway', () => {
  const bindings=[{controlId:'ctl-app-0001',target:{internalId:'x',name:'App'}}] as never;
  const gateway=(agents:Record<string,unknown>,targetsHeld=['rt-app'])=>createMobileWorkspaceGateway({terminal:async()=>{throw Error('no');},active:()=>true,
    resolve:async()=>[{controlId:'ctl-app-0001',runtimeTargetId:'rt-app'}],
    consent:async()=>({targetIds:new Set(targetsHeld),workspaceScopes:[],requestOwner:'device-1',isActive:()=>true}) as never,
    agents:{list:async()=>({rows:[]}),open:async()=>({status:'opened',brought:'app',screenFingerprint:null}),...agents},
    forward:async()=>{throw Error('no');},opsRuntimeTargetId:()=>'rt-ops'} as never);
  const request={operation:'workspace',requestId:'req-0000001',targetId:'ctl-app-0001',workspace:{action:MOBILE_AGENT_SCREEN_ACTION,sessionId:'wr-session-1'}} as never;
  test('passes the grant and the row, and answers the reply', async () => {
    const seen:unknown[]=[];
    const g=gateway({screen:async(owner:string,row:unknown,held:MobileAgentGrant)=>{seen.push([owner.includes('device-1'),row,[...held.keys()]]);return {status:'refused',code:'busy'};}});
    expect(await g(request,bindings,'owner')).toEqual({kind:'workspace',action:MOBILE_AGENT_SCREEN_ACTION,agentScreen:{status:'refused',code:'busy'}});
    expect(seen).toEqual([[true,{sessionId:'wr-session-1'},['rt-app']]]);
  });
  test('a Mac without the reader answers like an older Mac; a phone holding nothing or a forwarded request is refused', async () => {
    await expect(gateway({})(request,bindings,'owner')).rejects.toThrow('업데이트');
    const screen=async()=>({status:'refused',code:'busy'});
    await expect(gateway({screen},[])(request,bindings,'owner')).rejects.toThrow('허용된 프로젝트');
    await expect(gateway({screen})(request,bindings,'owner',()=>true,'device-ref' as never)).rejects.toThrow('그 Mac을 골라');
  });
});

describe('Orca read: the conversation\'s own terminal or nothing', () => {
  const state={tabs:[{id:'tab-1',worktreeId:'wt-1',panes:[{paneKey:'pane-1',providerSessionId:'s-orca'}]}]};
  test('no capture, no CLI or an unproven handle answer null', async () => {
    const base={snapshot:()=>null,sessionState:()=>({kind:'ok',state}) as const,currentClaudeSession:()=>null,
      cli:()=>'/orca',run:async()=>({ok:true,result:{}}),lock:<T,>(w:()=>Promise<T>)=>w()};
    expect(await readContextOrcaScreen(base,'s-orca')).toBeNull();
    expect(await readContextOrcaScreen({...base,snapshot:()=>({launchContext:{orcaPaneKey:'pane-1',orcaWorktreeId:'wt-1'}}),cli:()=>null},'s-orca')).toBeNull();
    const calls:string[][]=[];
    expect(await readContextOrcaScreen({...base,snapshot:()=>({launchContext:{orcaPaneKey:'pane-1',orcaWorktreeId:'wt-1'}}),run:async(_c,args)=>{calls.push(args);return {ok:false};}},'s-orca')).toBeNull();
    expect(calls.some(a=>a.includes('send'))).toBe(false);
  });
});

describe('the phone view', () => {
  test('only a clear sideways move switches the agent', () => {
    expect(agentScreenSwipe(-80,10)).toBe(1);
    expect(agentScreenSwipe(80,-10)).toBe(-1);
    expect(agentScreenSwipe(40,0)).toBe(0);
    expect(agentScreenSwipe(-80,70)).toBe(0);
  });
  test('the view polls on strings, stops when hidden, and the list pauses while it is open', () => {
    const view=readFileSync(new URL('../src/RemoteAgentScreen.tsx',import.meta.url),'utf8');
    expect(view).toContain('},[ref,kind,online]);');
    expect(view).toContain("document.hidden");
    expect(view).toContain('AGENT_SCREEN_REFRESH_MS');
    expect(view).toContain('onPointerUp');
    const list=readFileSync(new URL('../src/RemoteAgentsList.tsx',import.meta.url),'utf8');
    expect(list).toContain('viewingRef.current');
    expect(list).toContain('<RemoteAgentScreen');
    expect(list).toContain('setScreenSupported(false)');
    const css=readFileSync(new URL('../src/remote-control-portal.css',import.meta.url),'utf8');
    expect(css).toMatch(/\.remote-agent-screen \{ position:fixed; z-index:1100;/);
    expect(css).toMatch(/\.remote-agent-screen__body \{[^}]*touch-action:pan-y/);
    expect(css).toMatch(/\.remote-agent-screen__icon \{[^}]*width:44px; height:44px/);
  });
});
