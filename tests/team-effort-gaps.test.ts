import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,test} from 'bun:test';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {terminalHostCodexArgs} from '../src/externalCliEffortHost';
import {terminalCliEffortHosts} from '../src/terminalCliEffortPolicy';
import {teamEffortDefaultLabel,teamExternalAutoEffort,teamExternalAutoEffortApplies} from '../src/teamEffortCatalog';
import {teamDesktopEffortRequestId,teamDesktopEffortStep,type TeamDesktopEffortHost} from '../src/teamDesktopEffort';
import {claudeDesktopConversationForCwd,codexDesktopConversationForCwd} from '../src/teamDesktopEffortRecords';
import {ComputerUseEffort} from '../src/computerUseEffort';
import {teamPanelView} from '../src/workroomTeamPanel';

// Gap 1 (2026-12-01): a Codex member on a terminal surface gets 「에포트 자동」's level only when this Mac's configured model is proven.
test('Codex without a chosen model rides the auto level only on a proven configured model that offers it',()=>{
  for(const surface of ['cmux','iterm','terminal','powershell','wsl']){
    expect(teamExternalAutoEffortApplies('codex',surface)).toBe(false);
    expect(teamExternalAutoEffortApplies('codex',surface,undefined,null)).toBe(false);
    expect(teamExternalAutoEffortApplies('codex',surface,undefined,['low','medium','high'])).toBe(true);
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'high'})).toBeNull();
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'high',codexConfigured:null})).toBeNull();
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'high',codexConfigured:['low','medium','high']})).toBe('high');
    // A configured model without that level gets none, and auto never asks above high.
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'high',codexConfigured:['low','medium']})).toBeNull();
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'xhigh',codexConfigured:['low','medium','high','xhigh']})).toBeNull();
    expect(teamEffortDefaultLabel('codex',surface,undefined,false)).toBe('effortAutoFirstCodex');
  }
  // A chosen catalog model is unchanged and ignores the config proof; surfaces that carry no level stay without one.
  expect(teamExternalAutoEffort({agent:'codex',surface:'orca-worktree',model:'gpt-6.1-sol',level:'low',codexConfigured:null})).toBe('low');
  for(const surface of ['app','herdr','herdr-app','paseo-app','internal']){
    expect(teamExternalAutoEffort({agent:'codex',surface,level:'high',codexConfigured:['low','medium','high']})).toBeNull();
    expect(teamEffortDefaultLabel('codex',surface,undefined,false)).not.toBe('effortAutoFirstCodex');
  }
  expect(teamEffortDefaultLabel('claude','cmux',undefined,false)).toBe('effortAutoFirst');
});

test('a team member started through the account shim is taken over by the terminal effort host, with the host\'s status line',()=>{
  for(const agent of ['codex','claude'] as const){
    const args=aiTerminalLaunchArgs(agent,'11111111-2222-4333-8444-555555555555','팀원 작업 지시',false,null,null,false,'high');
    expect(terminalCliEffortHosts({agent,args,env:{},platform:'darwin',interactive:true,mode:'auto'})).toBe(true);
    if(agent!=='codex')continue;
    expect(args).toContain('model_reasoning_effort="high"');
    const hosted=terminalHostCodexArgs(args);
    // The member's own status line (no thread-id) would win as the later -c; the host's line replaces it in place.
    const lines=hosted.filter(arg=>/^tui\.status_line=/.test(arg));
    expect(lines).toEqual(['tui.status_line=["model-with-reasoning","context-remaining","thread-id"]']);
    expect(hosted.length).toBe(args.length);
    expect(hosted).toContain('model_reasoning_effort="high"');
  }
  // A bare launch still gets the host's line first; a status line after `--` is message text, not an option.
  expect(terminalHostCodexArgs([])).toEqual(['-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]']);
  expect(terminalHostCodexArgs(['--','-c','tui.status_line=[]']).slice(0,2)).toEqual(['-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]']);
});

// Gap 2: desktop app members and the desktop effort helper path.
test('a desktop app member sends one boundary per conversation through the helper path, only when ready',async()=>{
  const queued:any[]=[];let why:any=null;
  const host:TeamDesktopEffortHost={readiness:()=>why,queue:(owner,input)=>{queued.push({owner,...input});return {};}};
  const base={teamId:'team_1',memberId:'m1',agent:'codex' as const,cwd:'/w/m1',task:'구현하기'};
  expect(await teamDesktopEffortStep(base,{host,find:()=>null})).toEqual({state:'app-direct',reason:'no-conversation'});
  expect(await teamDesktopEffortStep(base,{host:null,find:()=>'대화 A'})).toEqual({state:'app-direct',conversation:'대화 A',reason:'unsupported'});
  for(const reason of ['not-auto','helper-unavailable','stopped','no-grant'] as const){
    why=reason;expect(await teamDesktopEffortStep(base,{host,find:()=>'대화 A'})).toEqual({state:'app-direct',conversation:'대화 A',reason});
  }
  expect(queued).toEqual([]);
  why=null;
  expect(await teamDesktopEffortStep(base,{host,find:()=>'대화 A'})).toEqual({state:'auto',conversation:'대화 A'});
  expect(queued).toEqual([{owner:'team_1:m1',requestId:teamDesktopEffortRequestId('team_1','m1','대화 A'),phase:'implementation',context:'구현하기',
    bundleId:'com.openai.codex',conversation:'대화 A'}]);
  // Already sent for that conversation: nothing is sent again.
  expect(await teamDesktopEffortStep({...base,conversation:'대화 A',sent:'대화 A'},{host})).toEqual({state:'auto',conversation:'대화 A'});
  expect(queued).toHaveLength(1);
  const refusing:TeamDesktopEffortHost={readiness:()=>null,queue:()=>{throw Error('no');}};
  expect(await teamDesktopEffortStep({...base,conversation:'대화 B'},{host:refusing})).toEqual({state:'app-direct',conversation:'대화 B',reason:'refused'});
  expect(teamDesktopEffortRequestId('t','m','a')).toMatch(/^team_[0-9a-f]{32}$/);
});

test('the member conversation comes only from one matching local record in its own folder',()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-team-desktop-'));
  try{
    const codexHome=join(dir,'codex');mkdirSync(codexHome);
    const id1='aaaaaaaa-1111-4111-8111-111111111111',id2='bbbbbbbb-2222-4222-8222-222222222222';
    const rollout=(id:string,cwd:string,originator='Codex Desktop')=>{const p=join(codexHome,`rollout-2026-12-01T00-00-00-${id}.jsonl`);
      writeFileSync(p,JSON.stringify({type:'session_meta',payload:{id,cwd,originator}})+'\n');return p;};
    const r1=rollout(id1,'/w/m1'),r2=rollout(id2,'/w/other');
    writeFileSync(join(codexHome,'session_index.jsonl'),JSON.stringify({id:id1,thread_name:'팀원 대화'})+'\n'+JSON.stringify({id:id2,thread_name:'다른 대화'})+'\n');
    expect(codexDesktopConversationForCwd(codexHome,[r1,r2],'/w/m1')).toBe('팀원 대화');
    expect(codexDesktopConversationForCwd(codexHome,[r1,r2],'/w/none')).toBeNull();
    // A CLI rollout in the same folder is not the app's conversation; two app threads there are no match.
    const cli=rollout('cccccccc-3333-4333-8333-333333333333','/w/m1','codex_cli_rs');
    expect(codexDesktopConversationForCwd(codexHome,[r1,cli],'/w/m1')).toBe('팀원 대화');
    const r3=rollout('dddddddd-4444-4444-8444-444444444444','/w/m1');
    expect(codexDesktopConversationForCwd(codexHome,[r1,r3],'/w/m1')).toBeNull();

    const transcript=(id:string,cwd:string,title:string,entrypoint='claude-desktop')=>{const p=join(dir,id+'.jsonl');
      writeFileSync(p,[{type:'custom-title',customTitle:title,sessionId:id},{type:'user',sessionId:id,entrypoint,isSidechain:false,cwd}].map(r=>JSON.stringify(r)+'\n').join(''));return p;};
    const t1=transcript(id1,'/w/m1','클로드 팀원'),t2=transcript(id2,'/w/m1','CLI 세션','cli');
    expect(claudeDesktopConversationForCwd([t1,t2],'/w/m1')).toBe('클로드 팀원');
    expect(claudeDesktopConversationForCwd([t1],'/w/other')).toBeNull();
    const t3=transcript('eeeeeeee-5555-4555-8555-555555555555','/w/m1','또 다른');
    expect(claudeDesktopConversationForCwd([t1,t3],'/w/m1')).toBeNull();
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the team boundary goes through the existing helper path and is refused while the switch is off',()=>{
  const off=new ComputerUseEffort(()=>1,false);
  expect(()=>off.queueTeamMemberBoundary('team:t:m',{requestId:'team_0123456789abcdef',phase:'implementation',context:'x',bundleId:'com.openai.codex',conversation:'대화'})).toThrow();
  const noHelper=new ComputerUseEffort(()=>1,true);
  expect(()=>noHelper.queueTeamMemberBoundary('team:t:m',{requestId:'team_0123456789abcdef',phase:'implementation',context:'x',bundleId:'com.openai.codex',conversation:'대화'})).toThrow();
});

test('the runtime gate: no helper, no team boundary; nothing is queued or asked for',async()=>{
  const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
  const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
  const requests:any[]=[];
  const runtime=new ComputerUseRuntime({available:false,dispose(){},async request(body:any){requests.push(body);return {success:false};}} as any,new ComputerUseRecovery(':memory:'),{});
  try{
    const why=runtime.teamDesktopEffortReadiness('com.openai.codex','대화');
    expect(['unsupported','helper-unavailable','not-auto']).toContain(why!);
    expect(()=>runtime.queueTeamDesktopEffort('team_1:m1',{requestId:'team_0123456789abcdef',phase:'implementation',context:'x',bundleId:'com.openai.codex',conversation:'대화'})).toThrow();
    expect(requests).toEqual([]);
  }finally{runtime.dispose();}
});

test('the member row learns only whether a desktop app member is handed to the helper',()=>{
  const member={id:'m1',name:'A',agent:'codex',task:'t',branch:'b',state:'working',surface:'app',sessionId:null,session:null,lastOutputAt:null,git:null};
  const team=(m:object)=>({id:'team_1',title:'T',goal:'g',state:'active',leader:{sessionId:'s',agent:'claude'},createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z',settled:0,members:[m]});
  const view=(m:object)=>(teamPanelView(team(m) as any,'s') as any).members[0];
  expect(view({...member,desktopEffort:{state:'auto',conversation:'대화',sent:'대화'}}).desktopEffort).toBe('auto');
  expect(view({...member,desktopEffort:{state:'app-direct',reason:'no-grant'}}).desktopEffort).toBe('app-direct');
  expect(view(member).desktopEffort).toBeUndefined();
  // The conversation name itself never reaches the strip.
  expect(JSON.stringify(view({...member,desktopEffort:{state:'auto',conversation:'비밀 대화'}}))).not.toContain('비밀 대화');
});
