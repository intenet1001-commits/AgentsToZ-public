import {afterEach,describe,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {HostSummary,PaseoClient} from '@getpaseo/client';
import {paseoLiveOpenUrl,readPaseoLiveSessions} from '../src/livePaseoDesktop';
import {isLinkedPaseoWorkspace,readLinkedPaseoLiveSessions,readPaseoLiveReply} from '../src/livePaseoRemote';

const localServer='srv_localhost',server='srv_uno_remote',workspace='wks_uno';
const agentId='78dae76e-3821-4ddb-8964-b3cbdb386334',target='project-one';
const cwd='/srv/projects/main';
const now=Date.parse('2026-11-27T12:00:00Z');
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});

function fixture(){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'paseo-ssh-')));
  homes.push(home);
  writeFileSync(join(home,'server-id'),localServer);
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  const host:HostSummary={registrationId:'reg_one',serverId:server,label:'아젠투지 1호',enabled:true,status:'online',
    source:{id:'fixture',key:'fixture'},metadata:{'agentstoz.workspaces':JSON.stringify({[workspace]:target})},
    lastOnlineAt:null,nextRetryAt:null,error:null,targetDescription:'for-testing-only'};
  const directory={self:{serverId:localServer,label:'local'},hosts:[host]};
  const agent={id:agentId,workspaceId:workspace,cwd,title:'원래 대화',provider:'codex',model:'gpt-6.2-sol',
    thinkingOptionId:'medium',updatedAt:new Date(now-1000).toISOString(),status:'idle',pendingPermissions:[]};
  const agents=[{agent}];
  const originalPrompt={turnId:'one-turn',seqStart:1,seqEnd:1,item:{type:'user_message',text:'private source prompt'}};
  const originalReply={turnId:'one-turn',seqStart:2,seqEnd:2,item:{type:'assistant_message',text:'verified reply'}};
  const timeline={agentId,entries:[originalPrompt,originalReply],staleCursor:false};
  const finish={status:'idle',lastMessage:'verified reply'};
  const readHooks={afterHistory:()=>{}};

  const workspaces=[{id:workspace,workspaceDirectory:cwd,background:false,archivingAt:null}];
  const access:{opened:string[];closed:number;released:number}={opened:[],closed:0,released:0};
  const agentHandle=(serverId:string)=>({id:agentId,address:{serverId},refresh:async()=>({agent:{...agent}}),
    waitForFinish:async()=>finish,timeline:{refetch:async()=>{readHooks.afterHistory();return timeline;}}});
  const root={
    connect:async()=>{},
    close:async()=>{access.closed++;},
    agents:{ref:()=>agentHandle(localServer)},
    hosts:{list:async()=>directory,client:async(serverId:string)=>{
      access.opened.push(serverId);
      return {dispose:async()=>{access.released++;},workspaces:{list:async()=>({entries:workspaces}),ref:()=>({refresh:async()=>workspaces[0]})},
        agents:{list:async()=>({entries:agents}),ref:()=>agentHandle(serverId)}};
    }},
  } as unknown as PaseoClient;
  const read=(targets=[target])=>readLinkedPaseoLiveSessions(home,new Set(targets),now,()=>root);
  return {home,host,agent,agents,workspaces,directory,access,root,read,timeline,finish,readHooks};
}

describe('Live link to a Paseo SSH workspace',()=>{
  test('the registered server and exact remote workspace produce a scoped project session',async()=>{
    const f=fixture();
    const sessions=await f.read();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({sessionId:`${server}:${agentId}`,cwd,surfaceDetail:'아젠투지 1호',
      paseo:{serverId:server,agentId,linked:{targetId:target,workspaceId:workspace,registrationId:'reg_one',
        configuration:{model:'gpt-6.2-sol',effort:'medium'}}}});
    expect(paseoLiveOpenUrl(f.home,sessions[0]!)).toBe(`paseo://h/${server}/agent/${agentId}`);
    expect(await isLinkedPaseoWorkspace(f.root,sessions[0]!,localServer)).toBe(true);
    f.host.metadata['agentstoz.workspaces']=JSON.stringify({[workspace]:'project-two'});
    expect(await isLinkedPaseoWorkspace(f.root,sessions[0]!,localServer)).toBe(false);
    expect(f.access).toEqual({opened:[server],closed:1,released:1});
  });

  test('unmapped projects and ambiguous routes are skipped without contacting SSH',async()=>{
    const f=fixture();
    expect(await f.read(['project-two'])).toEqual([]);
    f.directory.hosts.push({...f.host,registrationId:'reg_other'});
    expect(await f.read()).toEqual([]);
    expect(f.access.opened).toEqual([]);
  });

  test('similar paths, unlinked workspaces, hidden agents and duplicate IDs stay out of the live list',async()=>{
    const f=fixture();
    f.agent.cwd='/srv/projects/main-other';
    expect(await f.read()).toEqual([]);
    f.agent.cwd=cwd;
    f.agent.workspaceId='wks_unregistered';
    expect(await f.read()).toEqual([]);
    f.agent.workspaceId=workspace;
    f.workspaces[0]!.background=true;
    expect(await f.read()).toEqual([]);
    f.workspaces[0]!.background=false;
    f.agents.push({agent:{...f.agent,workspaceId:'wks_decoy'}});
    expect(await f.read()).toEqual([]);
  });
});

test('reads a locally registered Paseo conversation without SSH and refuses a changed checkout',async()=>{
  const f=fixture();
  const project=join(f.home,'project'),records=join(f.home,'agents','project');
  mkdirSync(project);
  mkdirSync(records,{recursive:true});
  const recordPath=join(records,agentId+'.json');
  f.agent.cwd=project;
  writeFileSync(recordPath,JSON.stringify({...f.agent,lastStatus:'idle'}));
  const [local]=readPaseoLiveSessions(f.home,now);
  expect(local?.paseo.linked).toBeUndefined();
  const read=()=>readPaseoLiveReply(f.home,local!,target,()=>true,()=>f.root);
  expect(await read()).toEqual({state:'completed',output:'verified reply'});
  expect(f.access).toEqual({opened:[],closed:1,released:0});
  f.readHooks.afterHistory=()=>{f.agent.workspaceId='wks_replaced';};
  expect(await read()).toEqual({state:'unconfirmed'});
  f.readHooks.afterHistory=()=>{writeFileSync(recordPath,JSON.stringify({...f.agent,provider:'claude',lastStatus:'idle'}));};
  expect(await read()).toBeNull();
});

test('redacts a credential before it can be split at the latest reply limit',async()=>{
  const f=fixture();
  const [session]=await f.read();
  const secret='sk-'+'z'.repeat(6000);
  const tail='x'.repeat(7500);
  const reply='token: '+secret+' '+tail;
  f.timeline.entries[1]!.item.text=reply;
  f.finish.lastMessage=reply;
  expect(await readPaseoLiveReply(f.home,session!,target,()=>true,()=>f.root))
    .toEqual({state:'completed',output:'token: [redacted] '+tail});
});


describe('the latest linked Paseo reply',()=>{
  test('returns the exact finished remote turn without returning the user prompt',async()=>{
    const f=fixture();
    const [session]=await f.read();
    const reply=await readPaseoLiveReply(f.home,session!,target,()=>true,()=>f.root);
    expect(reply).toEqual({state:'completed',output:'verified reply'});
    expect(f.access).toEqual({opened:[server,server],closed:2,released:2});
  });
  test('withholds another turn, stale history and a reply superseded while reading',async()=>{
    const f=fixture();
    const [session]=await f.read();
    const read=()=>readPaseoLiveReply(f.home,session!,target,()=>true,()=>f.root);
    f.timeline.entries[1]!.turnId='another-turn';
    expect(await read()).toEqual({state:'unconfirmed'});
    f.timeline.entries[1]!.turnId='one-turn';
    f.timeline.staleCursor=true;
    expect(await read()).toEqual({state:'unconfirmed'});
    f.timeline.staleCursor=false;
    f.readHooks.afterHistory=()=>{f.agent.updatedAt=new Date(now).toISOString();};
    expect(await read()).toEqual({state:'unconfirmed'});
  });
  test('reads working status but discards the result when its project mapping or grant changes',async()=>{
    const f=fixture();
    const [session]=await f.read();
    let allowed=true;
    const read=()=>readPaseoLiveReply(f.home,session!,target,()=>allowed,()=>f.root);
    f.agent.status='running';
    expect(await read()).toEqual({state:'working'});
    f.agent.status='error';
    expect(await read()).toEqual({state:'failed'});
    f.agent.status='idle';
    f.readHooks.afterHistory=()=>{allowed=false;};
    expect(await read()).toBeNull();
    allowed=true;
    f.readHooks.afterHistory=()=>{f.host.metadata['agentstoz.workspaces']=JSON.stringify({[workspace]:'project-two'});};
    expect(await read()).toBeNull();
  });
});
