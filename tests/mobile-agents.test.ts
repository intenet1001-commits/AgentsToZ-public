import {describe,expect,test} from 'bun:test';
import {createMobileAgentInventoryReader,createMobileAgentsHost,managedExternalSession,mobileAgentOpenPlan,ownedSessions,readGitBranch,type MobileAgentGrant,type MobileAgentInventory} from '../src/mobileAgentsHost';
import {MOBILE_AGENT_OPEN_ACTION,MOBILE_AGENTS_ACTION,normalizeMobileAgentOpen,normalizeMobileAgents} from '../src/mobileAgents';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import type {ContextSession} from '../src/contextSessionMemoryPath';
import {managedSessionNumber} from '../src/managedSessionDirectory';
import type {PaseoLiveSession} from '../src/livePaseoDesktop';

const FP='a'.repeat(64);
function session(over:Partial<ContextSession>&{sessionId:string;cwd:string}):ContextSession {
  return {sourceAgent:'claude',modelId:null,modelName:null,windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,
    ageMs:30_000,state:'active',clientLabel:'Claude Code',surfaceKind:'terminal',surfaceLabel:'터미널',surfaceDetail:null,surfacePresence:'live',
    navigation:{available:false,kind:null,exact:false,actionLabel:null,detail:''},...over} as ContextSession;
}
const targets=[{targetId:'rt-app',cwd:'/w/app'},{targetId:'rt-nested',cwd:'/w/app/packages/ui'},{targetId:'rt-other',cwd:'/w/other'}];
const grant:MobileAgentGrant=new Map([['rt-app',{controlId:'ctl-app-0001',name:'AgentsToZ_byCS'}],['rt-nested',{controlId:'ctl-ui-00001',name:'UI'}]]);

function host(sessions:MobileAgentInventory['sessions'],over:Partial<Parameters<typeof createMobileAgentsHost>[0]>={}) {
  let n=0;const calls:string[]=[];
  const inventory:MobileAgentInventory={targets,sessions,canonical:p=>p};
  const h=createMobileAgentsHost({
    inventory:async()=>inventory,
    workrooms:async()=>({sessions:[{id:'wr-session-1',targetId:'rt-app',agent:'claude',createdAt:new Date(Date.now()-600_000).toISOString()},
      {id:'wr-session-2',targetId:'rt-other',agent:'codex',createdAt:new Date().toISOString()}],
      activity:[{sessionId:'wr-session-1',state:'needs-answer',since:Date.now()-5_000}]}),
    branch:cwd=>cwd.startsWith('/w/app')?'stability-fixes':null,
    navigate:async id=>{calls.push(`navigate:${id}`);return {success:true,exact:true};},
    revealOrcaFloating:async()=>{calls.push('orca-floating');return {success:true};},
    activateApp:async bundle=>{calls.push(`app:${bundle}`);return true;},
    screenFingerprint:async()=>FP,
    mint:()=>`ag_${(++n).toString(16).padStart(32,'0')}`,
    ...over,
  });
  return {h,calls,inventory};
}

test('a device-local managed number selects one exact desktop conversation within its registered project',async()=>{
  const nav={available:true,kind:'chatgpt-thread',exact:true,actionLabel:null,detail:''};
  const own=session({sessionId:'exact-codex',sourceAgent:'codex',cwd:'/w/app',surfaceKind:'desktop-app',threadTitle:'등록 프로젝트 작업',navigation:nav});
  const ownView=session({sessionId:'observed-only',cwd:'/w/app',threadTitle:'터미널에서 관찰'});
  const nested=session({sessionId:'another-codex',sourceAgent:'codex',cwd:'/w/app/packages/ui',surfaceKind:'desktop-app',threadTitle:'별도 프로젝트 작업',navigation:nav});
  const sent:unknown[]=[];
  const {h,inventory}=host([own,ownView,nested],{followupDesktop:async(owner,row,id,prompt,allowed,options)=>{
    expect(allowed()).toBe(true);
    sent.push({owner,row,id,prompt,options});
    return {read:()=>({accepted:true,completed:true,output:'정확한 대화 응답'})};
  }});
  const rootGrant:MobileAgentGrant=new Map([['rt-app',grant.get('rt-app')!]]);
  const project='rt-app',device='test-device';
  const number=(row:ReturnType<typeof ownedSessions>[number],from=device)=>managedSessionNumber(from,project,managedExternalSession(row,true)!);
  const visible=ownedSessions(inventory,grant);
  const [exact,terminal,other]=visible;
  const select=(id:string,input=inventory)=>h.resolveManagedFollowup(input,rootGrant,device,project,id);
  expect(h.supportsManagedFollowup(exact!,inventory)).toBe(true);
  expect(h.supportsManagedFollowup(terminal!,inventory)).toBe(false);
  expect(select(number(exact!,'other-device'))).toBeNull();
  expect(select(number(terminal!))).toBeNull();
  expect(select(number(other!))).toBeNull();
  expect(select(number(exact!),{...inventory,sessions:[own,own]})).toBeNull();
  expect(select(number(exact!),{...inventory,sessions:[own,{...nested,threadTitle:own.threadTitle}]})).toBeNull();
  const route=select(number(exact!))!;
  expect(route.bundleId).toBe('com.openai.codex');
  const turn=await route.send('local-caller','request-one','현재 대화 계속',()=>true,{configure:false});
  expect(turn?.read()).toMatchObject({accepted:true,completed:true,output:'정확한 대화 응답'});
  expect(sent).toEqual([{owner:'local-caller',row:{agent:'codex',sessionId:own.sessionId,targetId:project,
    title:own.threadTitle,cwd:'/w/app',projectCwd:'/w/app'},id:'request-one',prompt:'현재 대화 계속',options:{configure:false}}]);
});

describe('shared reads of the external agent inventory',()=>{
  test('concurrent phones share one scan and each sees only its own grants',async()=>{
    let reads=0,complete:()=>void=()=>{};
    const barrier=new Promise<void>(resolve=>{complete=resolve;});
    const sessions=[session({sessionId:'one',cwd:'/w/app'}),session({sessionId:'two',cwd:'/w/other'})];
    const inventory=createMobileAgentInventoryReader(()=> 'one-generation',async()=>{
      reads++;
      await barrier;
      return {targets,sessions,canonical:(p:string)=>p};
    });
    const {h}=host(sessions,{inventory});
    const otherGrant:MobileAgentGrant=new Map([['rt-other',{controlId:'ctl-other-01',name:'Other'}]]);
    const a=h.list('phone-a',grant,'external'),b=h.list('phone-b',otherGrant,'external');
    expect(reads).toBe(1);
    complete();
    const [left,right]=await Promise.all([a,b]);
    expect(left.rows.map(row=>row.projectId)).toEqual(['ctl-app-0001']);
    expect(right.rows.map(row=>row.projectId)).toEqual(['ctl-other-01']);
    expect(left.rows[0]?.ref).not.toBe(right.rows[0]?.ref);
    await h.list('phone-a',grant,'external');
    expect(reads).toBe(2);
  });

  test('a newer registration has its own scan and cannot receive a stale result',async()=>{
    let generation='old';
    const gates=new Map<string,(value:string)=>void>();
    const read=createMobileAgentInventoryReader(()=>generation,revision=>new Promise<string>(resolve=>{gates.set(revision,resolve);}));
    const stale=read();
    generation='new';
    const current=read();
    gates.get('old')!('old agents');
    await expect(stale).rejects.toThrow('목록이 변경');
    expect(read()).toBe(current);
    gates.get('new')!('new agents');
    expect(await current).toBe('new agents');
    expect(read()).not.toBe(current);
    gates.get('new')!('refreshed');
  });
});

describe('「에이전트」 on the phone', () => {
  test('an incomplete project scan keeps exact checkout sessions and rejects an uncertain nested owner',async()=>{
    const codex=(id:string,cwd:string)=>session({sessionId:id,cwd,sourceAgent:'codex',surfaceKind:'desktop-app',threadTitle:id,
      navigation:{available:true,kind:'chatgpt-thread',exact:true,actionLabel:null,detail:''}});
    const sessions=[codex('exact-thread','/w/app'),codex('nested-thread','/w/app/packages/ui/src'),codex('other-thread','/w/other')];
    const {h,inventory}=host(sessions);
    const initial=await h.list('phone',grant,'external');
    const nested=initial.rows.find(row=>row.title==='nested-thread')!;
    expect(nested.projectId).toBe('ctl-ui-00001');

    inventory.complete=false;
    inventory.targets=targets.filter(target=>target.targetId!=='rt-nested');
    expect(await h.managedExternalIdentity('phone',nested.ref,'rt-nested',grant,()=>true)).toBeNull();
    const {rows}=await h.list('phone',grant,'external');
    expect(rows.map(row=>row.title)).toEqual(['exact-thread']);
    expect(await h.managedExternalIdentity('phone',rows[0]!.ref,'rt-app',grant,()=>true))
      .toMatchObject({targetId:'rt-app',route:{surface:'codex-app',threadId:'exact-thread'}});
  });

  test.each(['local','linked'] as const)('shows a verified Paseo reply without opening the %s conversation',async route=>{
    const original:PaseoLiveSession={...session({sessionId:'srv_test:original',cwd:'/w/app',surfaceKind:'desktop-app'}),
      sourceAgent:'paseo',cwd:'/w/app',paseo:{serverId:'srv_test',agentId:'original',provider:'claude',status:'needs-answer',
        ...(route==='local'?{recordPath:'/store/original'}:{linked:{registrationId:'route',workspaceId:'wks_original',targetId:'rt-app',configuration:null}})}};
    let allowed=true,working=false,revokeDuringRead=false;
    const {h,calls}=host([original],{readPaseoReply:async(row,targetId,active)=>{
      expect(row).toBe(original);
      expect(targetId).toBe('rt-app');
      expect(active()).toBe(true);
      if(revokeDuringRead)allowed=false;
      return working?{state:'working'}:{state:'completed',output:'first line\nsecond line'};
    }});
    const [row]=(await h.list('phone',grant,'external')).rows;
    expect(row?.state).toBe('needs-answer');
    const screen=(owner='phone')=>h.screen(owner,{agentRef:row!.ref},grant,()=>allowed);
    expect(await screen('other-phone')).toEqual({status:'refused',code:'ref-expired'});
    expect(await screen()).toMatchObject({status:'text',lines:['first line','second line']});
    expect(await h.paseoReply('phone',row!.ref,grant,()=>allowed)).toEqual({state:'completed',output:'first line\nsecond line'});
    working=true;
    expect(await screen()).toMatchObject({status:'text',lines:['Paseo의 원래 대화가 작업 중입니다.']});
    revokeDuringRead=true;
    expect(await screen()).toEqual({status:'refused',code:'ref-expired'});
    expect(calls).toEqual([]);
  });

  test('SSH-linked Paseo follows the explicit project grant and refuses a replaced workspace route',async()=>{
    const original:PaseoLiveSession={...session({sessionId:'srv_remote1:session',cwd:'/w/other',surfaceKind:'desktop-app'}),
      sourceAgent:'paseo',cwd:'/w/other',threadTitle:'Paseo · 원래 대화',surfaceDetail:'아젠투지 1호',
      paseo:{serverId:'srv_remote1',agentId:'session',provider:'codex',status:'idle',
        linked:{registrationId:'original-route',workspaceId:'wks_remote',targetId:'rt-app',configuration:null}}};
    const calls:string[]=[];
    const {h}=host([original],{
      branch:()=>{throw Error('A remote path cannot be read through this Mac');},
      followupPaseo:async(_owner,{session,targetId})=>{
        calls.push(`${targetId}/${session.paseo.linked?.workspaceId}`);
        return undefined;
      },
    });
    const otherGrant:MobileAgentGrant=new Map([['rt-other',{controlId:'ctl-other-01',name:'Other'}]]);
    expect((await h.list('phone-other',otherGrant,'external')).rows).toHaveLength(0);
    const {rows}=await h.list('phone',grant,'external');
    expect(rows).toEqual([expect.objectContaining({projectId:'ctl-app-0001',agent:'codex',title:'Paseo · 아젠투지 1호 · 원래 대화',branch:null})]);
    const follow=(requestId:string)=>h.followup('phone',rows[0]!.ref,requestId,'원래 대화에서 이어서 정리해줘',grant,()=>true);
    await follow('original-request');
    original.paseo.linked!.registrationId='replaced-route';
    await expect(follow('later-request')).rejects.toThrow('대화 또는 프로젝트 연결');
    expect(calls).toEqual(['rt-app/wks_remote']);
  });

  test('Paseo lists the registered checkout and reads and opens only the bound native agent',async()=>{
    const make=(id:string,cwd:string):PaseoLiveSession=>({...session({sessionId:`srv_test:${id}`,cwd,surfaceKind:'desktop-app'}),
      sourceAgent:'paseo',cwd,threadTitle:'Paseo · 같은 제목',paseo:{serverId:'srv_test',agentId:id,provider:'codex',recordPath:`/store/${id}`,status:'idle'}});
    const original=make('original','/w/app/packages/ui'),decoy=make('other-project','/w/other');
    const opened:string[]=[];
    const {h}=host([original,decoy],{
      navigatePaseoDesktop:async(row,allowed)=>{expect(allowed()).toBe(true);opened.push(row.sessionId);return true;},
      paseoDesktopConfiguration:row=>{expect(row).toBe(original);return {model:'gpt-5.4',effort:'high'};},
    });
    const {rows}=await h.list('phone-a',grant,'external');
    expect(rows).toEqual([expect.objectContaining({projectId:'ctl-ui-00001',agent:'codex',title:'Paseo · 같은 제목',state:'idle',open:'app'})]);
    const row=rows[0]!;
    expect(h.supportsDesktopConfiguration(row)).toBe(true);
    expect(h.supportsNativeCodexEffort(row)).toBe(false);
    await expect(h.codexEffortTarget('phone-a',row.ref,grant,()=>true)).rejects.toThrow();
    expect(h.supportsFollowup(row)).toBe(false);
    await expect(h.desktopSessionConfiguration('phone-b',row.ref,grant,()=>true)).rejects.toThrow();
    expect(await h.desktopSessionConfiguration('phone-a',row.ref,grant,()=>true)).toEqual({model:'gpt-5.4',current:'high',title:'Paseo · 같은 제목'});
    const open=()=>h.open('phone-a',row.ref,'one-open',grant,()=>true);
    expect(await open()).toMatchObject({status:'opened',brought:'app'});
    expect(await open()).toMatchObject({status:'opened',brought:'app'});
    expect(opened).toEqual([original.sessionId]);
    original.cwd='/w/other';
    await expect(h.desktopSessionConfiguration('phone-a',row.ref,grant,()=>true)).rejects.toThrow();
  });

  test('a failed Paseo navigation never opens the standalone provider app',async()=>{
    const row:PaseoLiveSession={...session({sessionId:'srv_one:thread',cwd:'/w/app',threadTitle:'Paseo · 원래 대화',surfaceKind:'desktop-app'}),
      sourceAgent:'paseo',cwd:'/w/app',paseo:{serverId:'srv_one',agentId:'thread',provider:'claude',recordPath:'/store/thread',status:'idle'}};
    let fallback=0;
    const {h}=host([row],{navigatePaseoDesktop:async()=>false,activateApp:async()=>{fallback++;return true;}});
    const pick=(await h.list('phone',grant,'external')).rows[0]!;
    expect(pick.agent).toBe('claude');
    expect(await h.open('phone',pick.ref,'paseo-open',grant,()=>true)).toMatchObject({status:'opened',brought:'screen'});
    expect(fallback).toBe(0);
  });

  test('Live follow-up uses the listed Paseo agent ID within the caller’s registered project',async()=>{
    const paseos=['first','second'].map(id=>({...session({sessionId:'srv_one:'+id,cwd:'/w/app',threadTitle:'Paseo · 같은 대화',surfaceKind:'desktop-app'}),
      sourceAgent:'paseo' as const,cwd:'/w/app',paseo:{serverId:'srv_one',agentId:id,provider:'codex',recordPath:'/store/'+id,status:'idle' as const}}));
    const calls:string[]=[];
    const {h}=host(paseos,{followupPaseo:async(owner,{session,targetId},requestId,_text,active)=>{
      expect(active()).toBe(true);
      calls.push([owner,targetId,session.paseo.agentId,requestId].join('/'));
      return undefined;
    }});
    const {rows}=await h.list('phone',grant,'external');
    expect(h.supportsFollowup(rows[1]!)).toBe(true);
    const submit=(owner:string)=>h.followup(owner,rows[1]!.ref,'one-request','원래 대화에 전달해줘',grant,()=>true);
    await expect(submit('another-phone')).rejects.toThrow();
    await submit('phone');
    expect(calls).toEqual(['phone/rt-app/second/one-request']);
    paseos[1]!.paseo.provider='claude';
    await expect(submit('phone')).rejects.toThrow('대화 또는 프로젝트 연결');
    paseos[1]!.paseo.provider='codex';
    paseos[1]!.cwd='/w/other';
    await expect(submit('phone')).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  test('a voice follow-up keeps the exact Orca session and refuses another owner or a moved project',async()=>{
    const calls:string[][]=[];
    const {h,inventory}=host([session({sessionId:'s-orca',cwd:'/w/app',surfaceKind:'orca-worktree'})],{
      followupOrca:async(id,requestId,text,allowed)=>{expect(allowed()).toBe(true);calls.push([id,requestId,text]);},
    });
    const row=(await h.list('live-caller',grant)).rows.find(entry=>entry.kind==='external')!;
    const requestId=crypto.randomUUID();
    const follow=(owner:string,allowed=()=>true)=>h.followup(owner,row.ref,requestId,'이 변경을 이어서 확인해줘',grant,allowed);
    await expect(follow('other-phone')).rejects.toThrow();
    await expect(follow('live-caller',()=>false)).rejects.toThrow();
    await follow('live-caller');
    expect(calls).toEqual([['s-orca',requestId,'이 변경을 이어서 확인해줘']]);
    inventory.sessions[0]!.cwd='/w/other';
    await expect(follow('live-caller')).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  test('one list holds the Workrooms and the other apps\' agents of the phone\'s projects only', async () => {
    const {h}=host([
      session({sessionId:'s-orca',cwd:'/w/app',surfaceKind:'orca-worktree',threadTitle:'Fix the shield\u202e over the window',ageMs:20_000,
        navigation:{available:true,kind:'orca-worktree-terminal',exact:true,actionLabel:null,detail:''}}),
      session({sessionId:'s-nested',cwd:'/w/app/packages/ui/src',surfaceKind:'iterm',ageMs:2*3600_000,state:'idle'}),
      session({sessionId:'s-other',cwd:'/w/other',surfaceKind:'cmux'}),
      session({sessionId:'s-loose',cwd:'/tmp/x'}),
      session({sessionId:'s-in-workroom',cwd:'/w/app',workroomSessionId:'wr-session-1',threadTitle:'워크룸 안의 대화'}),
      session({sessionId:'s-old',cwd:'/w/app',ageMs:25*3600_000,state:'stale'}),
    ]);
    const {rows}=await h.list('phone-a',grant);
    expect(rows.map(r=>[r.kind,r.project,r.state,r.surface,r.open])).toEqual([
      ['workroom','AgentsToZ_byCS','needs-answer','workroom','workroom'],
      ['external','AgentsToZ_byCS','working','orca','window'],
      ['external','UI','idle','iterm','app'],
    ]);
    expect(rows[0]).toMatchObject({ref:'wr-session-1',projectId:'ctl-app-0001',title:'워크룸 안의 대화',branch:'stability-fixes',agent:'claude'});
    expect(rows[1]!.title).toBe('Fix the shield over the window');
    expect(rows[2]!.projectId).toBe('ctl-ui-00001');
    expect(normalizeMobileAgents({rows})).toEqual({rows});
  });

  test('external-only lookup skips Workrooms and resolves each shared project path once per lookup',async()=>{
    const paths:string[]=[],branches:string[]=[];
    const sessions=Array.from({length:12},(_,i)=>session({sessionId:`s-shared-${i}`,cwd:'/w/app',threadTitle:`Shared ${i}`}));
    const {h}=host(sessions,{
      inventory:async()=>({targets,sessions,canonical:path=>{paths.push(path);return path;}}),
      workrooms:async()=>{throw Error('External-only lookup should not read Workrooms');},
      branch:path=>{branches.push(path);return 'main';},
    });
    const result=await h.list('live-caller',grant,'external');
    expect(result.rows).toHaveLength(sessions.length);
    expect(result.rows.every(row=>row.kind==='external'&&row.projectId==='ctl-app-0001')).toBe(true);
    expect(paths).toEqual(targets.map(row=>row.cwd));
    expect(branches).toEqual(['/w/app']);
  });

  test('enriches and mints only the freshest rows that fit a large inventory reply',async()=>{
    const num=200,branches:string[]=[];
    let minted=0;
    const sessions=Array.from({length:num},(_,i)=>session({
      sessionId:`large-${i}`,cwd:`/w/app/checkouts/${i}`,threadTitle:`Conversation ${i}`,ageMs:(num-i)*10_000,
    }));
    const {h}=host(sessions,{
      branch:cwd=>{branches.push(cwd);return '검증'.repeat(40);},
      mint:()=>`ag_${(++minted).toString(16).padStart(32,'0')}`,
    });
    const {rows}=await h.list('live-caller',grant,'external');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.title).toBe('Conversation 199');
    expect(rows.at(-1)?.title).toBe(`Conversation ${num-rows.length}`);
    expect(minted).toBeLessThanOrEqual(rows.length+1);
    expect(branches.length).toBe(minted);
  });

  test('same-title Claude Desktop chats keep their own exact native targets',async()=>{
    const sent:string[]=[];
    const rows=['one','two'].map((id,index)=>session({
      sessionId:id,cwd:'/w/app',surfaceKind:'desktop-app',threadTitle:'작업 검토',ageMs:index*1000,
      navigation:{available:true,kind:'claude-desktop-thread',exact:true,actionLabel:null,detail:''},
    }));
    const claudeDesktopSettings=new Map([
      ['one',{model:'claude-opus-5-5',effort:'medium'}],['two',{model:'claude-sonnet-5-5',effort:'high'}],
    ]);
    const {h}=host(rows,{inventory:async()=>({targets,sessions:rows,claudeDesktopSettings,canonical:p=>p}),
      followupDesktop:async(_owner,row)=>{sent.push(row.sessionId);return undefined;},
    });
    const listed=(await h.list('live-caller',grant,'external')).rows;
    expect(listed).toHaveLength(2);
    for(const row of listed){
      expect(h.supportsFollowup(row)).toBe(true);
      await h.followup('live-caller',row.ref,crypto.randomUUID(),'원래 업무 계속',grant,()=>true);
    }
    const read=(index:number,owner='live-caller')=>h.desktopSessionConfiguration(owner,listed[index]!.ref,grant,()=>true);
    expect(await read(0)).toMatchObject({model:'claude-opus-5-5',current:'medium'});
    expect(await read(1)).toMatchObject({model:'claude-sonnet-5-5',current:'high'});
    await expect(read(0,'other-phone')).rejects.toThrow();
    rows[1]!.cwd='/w/other';
    await expect(read(1)).rejects.toThrow('프로젝트 연결이 변경');
    expect(sent).toEqual(['one','two']);
  });

  test('Hermes can draft to the registered project conversation and does not follow a moved session',async()=>{
    const native={...session({sessionId:'hermes-session-one',cwd:'/w/app',surfaceKind:'desktop-app',threadTitle:'Hermes 작업'}),sourceAgent:'hermes' as const};
    const sent:string[]=[];
    const {h}=host([],{
      inventory:async()=>({targets,sessions:[native],canonical:p=>p}),
      hermesDesktopConfiguration:(id,cwd)=>{expect([id,cwd]).toEqual(['hermes-session-one','/w/app']);return {model:'fixture-model',effort:'ultra'};},
      followupDesktop:async(_owner,row)=>{sent.push(row.agent+':'+row.sessionId+':'+row.projectCwd);return undefined;},
    });
    const row=(await h.list('phone-a',grant,'external')).rows[0]!;
    expect(row).toMatchObject({agent:'hermes',kind:'external',projectId:'ctl-app-0001'});
    expect(h.supportsFollowup(row)).toBe(true);
    const read=()=>h.desktopSessionConfiguration('phone-a',row.ref,grant,()=>true);
    expect(await read()).toEqual({title:'Hermes 작업',model:'fixture-model',current:'ultra'});
    await h.followup('phone-a',row.ref,'hermes-input-01','기존 업무 이어서 확인',grant,()=>true);
    native.cwd='/w/other';
    await expect(read()).rejects.toThrow('프로젝트 연결이 변경');
    await expect(h.followup('phone-a',row.ref,'hermes-input-02','기존 업무 이어서 확인',grant,()=>true)).rejects.toThrow('대화 또는 프로젝트 연결');
    expect(sent).toEqual(['hermes:hermes-session-one:/w/app']);
  });

  test('a press brings the exact window, else the app, then hands the Viewer this Mac\'s Screen', async () => {
    const {h,calls}=host([
      session({sessionId:'s-cmux',cwd:'/w/app',surfaceKind:'cmux',navigation:{available:true,kind:'cmux-surface',exact:true,actionLabel:null,detail:''}}),
      session({sessionId:'s-term',cwd:'/w/app',surfaceKind:'terminal'}),
      session({sessionId:'s-bg',cwd:'/w/app',surfaceKind:'claude-bg-agent'}),
    ]);
    const {rows}=await h.list('phone-a',grant);
    const by=(id:string)=>rows.find(r=>r.kind==='external'&&r.surface===id)!.ref;
    expect(await h.open('phone-a',by('cmux'),'req-00000001',grant,()=>true)).toEqual({status:'opened',brought:'window',screenFingerprint:FP});
    expect(await h.open('phone-a',by('terminal'),'req-00000002',grant,()=>true)).toEqual({status:'opened',brought:'app',screenFingerprint:FP});
    expect(await h.open('phone-a',by('background'),'req-00000003',grant,()=>true)).toEqual({status:'opened',brought:'screen',screenFingerprint:FP});
    expect(calls).toEqual(['navigate:s-cmux','app:com.apple.Terminal']);
    // The same request answers once: a retry never switches windows again.
    expect(await h.open('phone-a',by('cmux'),'req-00000001',grant,()=>true)).toMatchObject({brought:'window'});
    expect(calls.length).toBe(2);
    expect(await h.open('phone-a',by('terminal'),'req-00000001',grant,()=>true)).toEqual({status:'refused',code:'request-reused'});
  });

  test('a failed exact Codex desktop link does not activate the generic Codex app', async () => {
    const codex=session({sessionId:'desktop-thread',sourceAgent:'codex',cwd:'/w/app',surfaceKind:'desktop-app',
      navigation:{available:true,kind:'chatgpt-thread',exact:true,actionLabel:null,detail:''}});
    const attempted:string[]=[];
    const {h,calls}=host([codex],{navigate:async(id,agent)=>{
      attempted.push(`${agent}:${id}`);
      return {success:false};
    }});
    const row=(await h.list('phone-a',grant,'external')).rows[0]!;
    expect(row.open).toBe('window');
    expect(await h.open('phone-a',row.ref,'req-00000001',grant,()=>true)).toEqual({status:'opened',brought:'screen',screenFingerprint:FP});
    expect(attempted).toEqual(['codex:desktop-thread']);
    expect(calls).toEqual([]);
  });

  test('an observed Codex desktop conversation without an exact route never activates the generic app', async () => {
    const codex=session({sessionId:'desktop-observed',sourceAgent:'codex',cwd:'/w/app',surfaceKind:'desktop-app'});
    const {h,calls}=host([codex]);
    const row=(await h.list('phone-a',grant,'external')).rows[0]!;
    expect(row.open).toBe('screen');
    expect(await h.open('phone-a',row.ref,'req-00000001',grant,()=>true)).toEqual({status:'opened',brought:'screen',screenFingerprint:FP});
    expect(calls).toEqual([]);
  });

  test('reads the Screen identity while opening the Mac app and checks the grant before returning it', async () => {
    let proceed!: () => void, identityStarted!: () => void, openStarted!: () => void;
    const identityReady = new Promise<void>(resolve => { identityStarted = resolve; });
    const appOpening = new Promise<void>(resolve => { openStarted = resolve; });
    const hold = new Promise<void>(resolve => { proceed = resolve; });
    const {h}=host([session({sessionId:'s-terminal',cwd:'/w/app',surfaceKind:'terminal'})],{
      activateApp:async()=>{openStarted();await hold;return true;},
      screenFingerprint:async()=>{identityStarted();await hold;return FP;},
    });
    const ref=(await h.list('phone-a',grant)).rows.find(row=>row.kind==='external')!.ref;
    let allowed=true;
    const opening=h.open('phone-a',ref,'req-screen-recheck',grant,()=>allowed);
    try {
      await Promise.all([identityReady,appOpening]);
      allowed=false;
    } finally { proceed(); }
    await expect(opening).rejects.toThrow('모바일 작업 권한이 변경되었습니다.');
  });

  test('a window the Mac could not prove falls back to its app, and the Viewer still opens', async () => {
    const {h,calls}=host([session({sessionId:'s-orca',cwd:'/w/app',surfaceKind:'orca-worktree',navigation:{available:true,kind:'orca-worktree-terminal',exact:true,actionLabel:null,detail:''}})],
      {navigate:async()=>({success:false})});
    const {rows}=await h.list('phone-a',grant);
    expect(await h.open('phone-a',rows.find(r=>r.kind==='external')!.ref,'req-00000004',grant,()=>true)).toEqual({status:'opened',brought:'app',screenFingerprint:FP});
    expect(calls).toEqual(['app:com.stablyai.orca']);
  });

  test('refs belong to one phone and one list, and an open re-reads the session', async () => {
    const sessions=[session({sessionId:'s-term',cwd:'/w/app'})];
    const {h,inventory}=host(sessions);
    const ref=(await h.list('phone-a',grant)).rows.find(r=>r.kind==='external')!.ref;
    expect(await h.open('phone-b',ref,'req-00000005',grant,()=>true)).toEqual({status:'refused',code:'ref-expired'});
    const narrower:MobileAgentGrant=new Map([['rt-nested',grant.get('rt-nested')!]]);
    expect(await h.open('phone-a',ref,'req-00000006',narrower,()=>true)).toEqual({status:'refused',code:'session-moved'});
    (inventory as unknown as {sessions:ContextSession[]}).sessions=[];
    expect(await h.open('phone-a',ref,'req-00000007',grant,()=>true)).toEqual({status:'refused',code:'session-ended'});
    (inventory as unknown as {sessions:ContextSession[]}).sessions=sessions;
    const fresh=(await h.list('phone-a',grant)).rows.find(r=>r.kind==='external')!.ref;
    expect(await h.open('phone-a',ref,'req-00000008',grant,()=>true)).toEqual({status:'refused',code:'ref-expired'});
    await expect(h.open('phone-a',fresh,'req-00000009',grant,()=>false)).rejects.toThrow();
  });

  test('a long list stays inside one reply', async () => {
    const many=Array.from({length:60},(_,i)=>session({sessionId:`s-${i}`,cwd:'/w/app',threadTitle:'한글 제목 '.repeat(30),ageMs:i*1000}));
    const {h}=host(many);
    const {rows}=await h.list('phone-a',grant);
    expect(rows.length).toBeGreaterThan(5);
    const reply=normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_AGENTS_ACTION,agents:{rows}});
    expect(new TextEncoder().encode(JSON.stringify(reply)).length).toBeLessThanOrEqual(8500);
  });

  test('the wire is strict both ways', () => {
    const good={ref:'ag_'+'0'.repeat(32),kind:'external',projectId:'ctl-app-0001',project:'P',agent:'claude',surface:'terminal',state:'idle',title:null,branch:null,ageSeconds:1,open:'app'};
    expect(normalizeMobileAgents({rows:[good]}).rows).toHaveLength(1);
    expect(()=>normalizeMobileAgents({rows:[{...good,extra:1}]})).toThrow();
    expect(()=>normalizeMobileAgents({rows:[{...good,open:'workroom'}]})).toThrow();
    expect(()=>normalizeMobileAgents({rows:[{...good,state:'needs-answer'}]})).toThrow();
    expect(()=>normalizeMobileAgents({rows:[{...good,title:'a\nb'}]})).toThrow();
    expect(()=>normalizeMobileAgents({rows:[{...good,kind:'workroom'}]})).toThrow();
    expect(()=>normalizeMobileAgentOpen({status:'opened',brought:'window',screenFingerprint:'zz'})).toThrow();
    expect(normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'req-0000001',targetId:'ctl-app-0001',workspace:{action:MOBILE_AGENT_OPEN_ACTION,agentRef:good.ref}})).toBeTruthy();
    expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'req-0000001',targetId:'ctl-app-0001',workspace:{action:MOBILE_AGENT_OPEN_ACTION,agentRef:'wr-session-1'}})).toThrow();
    expect(workspaceScope(MOBILE_AGENTS_ACTION)).toBeNull();
  });

  test('what a press does follows what the Mac can name', () => {
    const s=(nav:ContextSession['navigation'])=>session({sessionId:'x',cwd:'/w/app',navigation:nav});
    expect(mobileAgentOpenPlan(s({available:true,kind:'chatgpt-thread',exact:true,actionLabel:null,detail:''}),'desktop-app','codex')).toBe('window');
    expect(mobileAgentOpenPlan(s({available:true,kind:'orca-floating-workspace',exact:false,actionLabel:null,detail:''}),'orca','claude')).toBe('app');
    expect(mobileAgentOpenPlan(s({available:true,kind:'claude-agent-view',exact:false,actionLabel:null,detail:''}),'unknown','claude')).toBe('screen');
    expect(mobileAgentOpenPlan(s(undefined),'vscode','claude')).toBe('app');
    expect(mobileAgentOpenPlan(s(undefined),'unknown','claude')).toBe('screen');
  });

  test('the branch is read from .git, a linked worktree included', () => {
    const files:Record<string,string>={'/r/.git/HEAD':'ref: refs/heads/main\n','/wt/.git':'gitdir: /r/.git/worktrees/wt\n','/r/.git/worktrees/wt/HEAD':'ref: refs/heads/claude/agents\n','/d/.git/HEAD':'0123456789abcdef0123456789abcdef01234567\n'};
    const read=(p:string)=>files[p]??null;
    expect(readGitBranch('/r/src/deep',read)).toBe('main');
    expect(readGitBranch('/wt',read)).toBe('claude/agents');
    expect(readGitBranch('/d',read)).toBe('0123456');
    expect(readGitBranch('/none',read)).toBeNull();
  });
});

describe('the gateway', () => {
  const bindings=[{controlId:'ctl-app-0001',target:{internalId:'x',name:'AgentsToZ_byCS'}},{controlId:'ctl-ui-00001',target:{internalId:'y',name:'UI'}}] as never;
  const gateway=(over:{targets?:string[];forwarded?:boolean}={})=>{
    const seen:unknown[]=[];
    const g=createMobileWorkspaceGateway({terminal:async()=>{throw Error('no');},active:()=>true,
      resolve:async()=>[{controlId:'ctl-app-0001',runtimeTargetId:'rt-app'},{controlId:'ctl-ui-00001',runtimeTargetId:'rt-nested'}],
      consent:async()=>({targetIds:new Set(over.targets??['rt-app','rt-nested']),workspaceScopes:[],requestOwner:'device-1',isActive:()=>true}) as never,
      agents:{list:async(_o:string,grant:MobileAgentGrant)=>{seen.push([...grant]);return {rows:[]};},open:async()=>({status:'opened',brought:'app',screenFingerprint:null})},
      forward:async()=>{throw Error('no');},opsRuntimeTargetId:()=>'rt-ops'} as never);
    return {g,seen};
  };
  const list={operation:'workspace',requestId:'req-0000001',targetId:'ctl-app-0001',workspace:{action:MOBILE_AGENTS_ACTION}} as never;
  test('lists over every project this phone holds, named as the phone names them', async () => {
    const {g,seen}=gateway();
    expect(await g(list,bindings,'owner')).toEqual({kind:'workspace',action:MOBILE_AGENTS_ACTION,agents:{rows:[]}});
    expect(seen).toEqual([[['rt-app',{controlId:'ctl-app-0001',name:'AgentsToZ_byCS'}],['rt-nested',{controlId:'ctl-ui-00001',name:'UI'}]]]);
  });
  test('lists only the held projects whichever project the request names, and refuses a phone holding none or a request passed on from another Mac', async () => {
    const narrow=gateway({targets:['rt-nested']});
    await narrow.g(list,bindings,'owner');
    expect(narrow.seen).toEqual([[['rt-nested',{controlId:'ctl-ui-00001',name:'UI'}]]]);
    await expect(gateway({targets:[]}).g(list,bindings,'owner')).rejects.toThrow('허용된 프로젝트');
    await expect(gateway().g(list,bindings,'owner',()=>true,'device-ref' as never)).rejects.toThrow('그 Mac을 골라');
  });
});
