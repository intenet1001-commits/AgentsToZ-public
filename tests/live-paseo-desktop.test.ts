import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,opendirSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {paseoLiveOpenUrl,readPaseoLiveConfiguration,readPaseoLiveSessions} from '../src/livePaseoDesktop';
import {openNativeProjectChat} from '../src/nativeProjectChat';
import {enablePaseoHermes,openPaseoProject,openRecentPaseoConversation,paseoNewestConversationLink,paseoProjectOptions,preparePaseoProjectOptions,reopenPaseoChat,startPaseoConversation,type PaseoProjectOpenDeps,type PaseoCliResult} from '../src/paseoProjectOpen';

const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
const now=Date.parse('2026-11-27T00:00:00Z');
const a='12345678-0000-4000-8000-000000000001',b='12345678-0000-4000-8000-000000000002';

function fixture(){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'atz-paseo-')));homes.push(home);
  const cwd=join(home,'프로젝트 폴더'),files=join(home,'agents','project');
  mkdirSync(cwd);mkdirSync(files,{recursive:true});
  writeFileSync(join(home,'server-id'),'srv_testHostA\n');
  const record=(id:string,extra:Record<string,unknown>={},directory=files)=>writeFileSync(join(directory,`${id}.json`),JSON.stringify({
    id,cwd,title:'Same title',provider:'codex',lastStatus:'running',lastActivityAt:new Date(now-1200).toISOString(),
    config:{model:'gpt-5.4',thinkingOptionId:'high',systemPrompt:'not mobile data'},
    runtimeInfo:{provider:'codex',model:'earlier-model'},launchEnv:{TOKEN:'fixture-secret'},...extra,
  }));
  return {home,cwd,files,record};
}

test('Paseo settings and navigation share the original local server, checkout and full agent ID',()=>{
  const f=fixture();
  f.record(a);f.record(b,{attentionReason:'permission'});
  const rows=readPaseoLiveSessions(f.home,now);
  expect(rows.map(row=>[row.sessionId,row.paseo.status])).toEqual([
    [`srv_testHostA:${a}`,'working'],[`srv_testHostA:${b}`,'needs-answer'],
  ]);
  expect(JSON.stringify(rows)).not.toContain('fixture-secret');
  expect(JSON.stringify(rows)).not.toContain('not mobile data');
  expect(rows[0]!.threadTitle).toBe('Paseo · Same title');
  expect(readPaseoLiveConfiguration(f.home,rows[0]!)).toEqual({model:'gpt-5.4',effort:'high'});
  expect(paseoLiveOpenUrl(f.home,rows[0]!)).toBe(`paseo://h/srv_testHostA/agent/${a}`);
  f.record(a,{cwd:f.home});
  expect(readPaseoLiveConfiguration(f.home,rows[0]!)).toBeNull();
  expect(paseoLiveOpenUrl(f.home,rows[0]!)).toBeNull();
  f.record(a);
  writeFileSync(join(f.home,'server-id'),'srv_testHostB');
  expect(paseoLiveOpenUrl(f.home,rows[0]!)).toBeNull();
});

test('Paseo roster ignores archives, background and symlink records and refuses duplicate stored IDs',()=>{
  const f=fixture(),duplicate=join(f.home,'agents','duplicate');
  mkdirSync(duplicate);
  f.record(a);f.record(a,{},duplicate);
  f.record(b,{archivedAt:new Date(now).toISOString()});
  f.record('12345678-0000-4000-8000-000000000003',{background:true});
  const hidden='12345678-0000-4000-8000-000000000004';
  symlinkSync(join(f.files,`${a}.json`),join(f.files,`${hidden}.json`));
  expect(readPaseoLiveSessions(f.home,now)).toEqual([]);
});

test('Paseo project open reopens the folder\'s newest conversation of any age, never another folder\'s',()=>{
  const {home,cwd,record}=fixture();
  expect(paseoNewestConversationLink(cwd,home)).toBeNull();
  record(a,{lastActivityAt:new Date(Date.now()-40*24*60*60_000).toISOString()});
  record(b,{cwd:home,lastActivityAt:new Date().toISOString()});
  expect(paseoNewestConversationLink(cwd,home)).toBe(`paseo://h/srv_testHostA/agent/${a}`);
  // The live list still keeps its one-day window.
  expect(readPaseoLiveSessions(home).map(row=>row.paseo.agentId)).toEqual([b]);
});

test('Paseo project and provider are matched before the global live list limit',()=>{
  const f=fixture();
  f.record(a,{provider:'hermes',lastActivityAt:new Date(now-60_000).toISOString()});
  f.record(b,{lastActivityAt:new Date(now-30_000).toISOString()});
  for(let index=0;index<70;index++){
    const id=`23456789-0000-4000-8000-${String(index).padStart(12,'0')}`;
    f.record(id,{cwd:f.home,provider:index%2===0?'hermes':'codex'});
  }
  expect(readPaseoLiveSessions(f.home,now)).toHaveLength(64);
  expect(readPaseoLiveSessions(f.home,now).some(row=>row.cwd===f.cwd)).toBe(false);
  expect(paseoNewestConversationLink(f.cwd,f.home,now,'hermes')).toBe(`paseo://h/srv_testHostA/agent/${a}`);
  expect(paseoNewestConversationLink(f.cwd,f.home,now)).toBe(`paseo://h/srv_testHostA/agent/${b}`);
});

test('Paseo recent chat opens the registered checkout after hundreds of unrelated on-disk records',async()=>{
  const f=fixture(), root=join(f.home,'agents');
  const checkouts=new Map<string,string>();
  for(let i=0;i<24;i++){
    const cwd=join(f.home,`Paseo 프로젝트 ${i}`);
    const bucket=cwd.slice(1).replaceAll('/','-');
    mkdirSync(cwd);
    mkdirSync(join(root,bucket));
    checkouts.set(bucket,cwd);
  }
  const buckets=readdirSync(root).filter(name=>checkouts.has(name));
  const earlier=join(root,buckets[0]!), wanted=buckets.at(-1)!;
  const cwd=checkouts.get(wanted)!;
  for(let i=0;i<520;i++){
    const id=`33456789-0000-4000-8000-${String(i).padStart(12,'0')}`;
    f.record(id,{cwd:checkouts.get(buckets[0]!)},earlier);
  }
  f.record(a,{cwd,provider:'hermes'},join(root,wanted));
  f.record(b,{cwd},join(root,wanted));
  f.record('33456789-0000-4000-8000-000000000999',
    {cwd:checkouts.get(buckets[0]!),provider:'hermes',lastActivityAt:new Date(now-500).toISOString()},join(root,wanted));
  // The general inventory keeps its existing scan budget.
  expect(readPaseoLiveSessions(f.home,now).some(row=>row.cwd===cwd)).toBe(false);
  const {deps,calls}=fakePaseo(f.home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  const url=`paseo://h/srv_testHostA/agent/${a}`;
  expect(await openRecentPaseoConversation(cwd,deps,'hermes')).toMatchObject({ok:true,kind:'conversation',link:url});
  expect(calls).toEqual([{kind:'open',args:['-b','sh.paseo.desktop',url]}]);
  expect(await paseoProjectOptions(cwd,deps)).toMatchObject({recent:true});
});

test('a best-effort offline sample does not authorize opening a recent chat when the daemon is unavailable',async()=>{
  const f=fixture();
  const directory=join(f.home,'agents',f.cwd.slice(1).replaceAll('/','-'));
  mkdirSync(directory);
  const ids=Array.from({length:540},(_,index)=>`53456789-0000-4000-8000-${String(index).padStart(12,'0')}`);
  for(const id of ids){
    f.record(id,{provider:'hermes',lastActivityAt:new Date(now-60_000).toISOString()},directory);
    utimesSync(join(directory,`${id}.json`),(now-60_000)/1000,(now-60_000)/1000);
  }
  const wanted=readdirSync(directory).at(-1)!.slice(0,-5);
  f.record(wanted,{provider:'hermes',lastActivityAt:new Date(now-1000).toISOString()},directory);
  utimesSync(join(directory,`${wanted}.json`),(now-1000)/1000,(now-1000)/1000);
  f.record(b,{provider:'codex',lastActivityAt:new Date(now-500).toISOString()},directory);
  utimesSync(join(directory,`${b}.json`),(now-500)/1000,(now-500)/1000);
  const {deps,calls}=fakePaseo(f.home,{daemonUp:false,workspaces:[],projects:[]});
  const alias=join(f.home,'checkout alias');
  symlinkSync(f.cwd,alias);
  const link=`paseo://h/srv_testHostA/agent/${wanted}`;
  expect(await openRecentPaseoConversation(f.cwd,{...deps,now:()=>now},'hermes')).toMatchObject({ok:false,failed:'unknown'});
  expect(paseoNewestConversationLink(alias,f.home,now,'hermes')).toBe(link);
  expect(calls).toEqual([0,1].map(()=>({kind:'cli',args:['daemon','status','--json','--home',f.home]})));
});

type Call={kind:'cli'|'open';args:string[]};
for(const count of [540,4100])test(`a Paseo history with ${count} records resolves the latest provider chat on the exact daemon project`,async()=>{
  const f=fixture(),directory=join(f.home,'agents',f.cwd.slice(1).replaceAll('/','-'));
  mkdirSync(directory);
  for(let index=0;index<count;index++){
    const id=`62456789-0000-4000-8000-${String(index).padStart(12,'0')}`;
    f.record(id,{provider:'hermes',lastActivityAt:new Date(now-120_000).toISOString()},directory);
    utimesSync(join(directory,`${id}.json`),(now+60_000)/1000,(now+60_000)/1000);
  }
  const entries=opendirSync(directory);
  let wanted='';
  try{
    for(let next=entries.readSync();next;next=entries.readSync())wanted=next.name.slice(0,-5);
  }finally{entries.closeSync();}
  f.record(wanted,{provider:'hermes',lastActivityAt:new Date(now-500).toISOString()},directory);
  utimesSync(join(directory,`${wanted}.json`),(now-20_000)/1000,(now-20_000)/1000);
  writeFileSync(join(f.home,'config.json'),'{"daemon":{"listen":"127.0.0.1:6767"}}');
  const fake=fakePaseo(f.home,{daemonUp:true,workspaces:[f.cwd],projects:[f.cwd]});
  const projectKey='persisted-exact-project',project={projectKey};
  const pages:Array<{cursor?:string;keys?:string[];sort?:unknown}>=[];let fail=false;
  const snapshot=(id:string,cwd:string,provider:string,archivedAt:string|null=null)=>({project,agent:{
    id,cwd,provider,archivedAt,updatedAt:new Date(now-500).toISOString(),
  }});
  const deps:PaseoProjectOpenDeps={...fake.deps,now:()=>now,createLocalClient:()=>({
    connect:async()=>{if(fail)throw new Error('offline');},close:async()=>{},
    findWorkspace:async (id:string)=>({id,workspaceDirectory:f.cwd,project}),
    createAgent:async()=>{throw new Error('A recent lookup must not create an agent');},
    getLastServerInfoMessage:()=>({serverId:'srv_testHostA'}),
    fetchAgents:async ({page,filter,sort}:{page:{cursor?:string};filter:{projectKeys?:string[]};sort:unknown})=>{
      pages.push({cursor:page.cursor,keys:filter.projectKeys,sort});
      return page.cursor?{entries:[snapshot(wanted,f.cwd,'hermes')],pageInfo:{hasMore:false,nextCursor:null}}
        :{entries:[snapshot(a,f.home,'hermes'),snapshot(b,f.cwd,'codex'),
          snapshot('12345678-0000-4000-8000-000000000003',f.cwd,'hermes',new Date(now).toISOString())],
          pageInfo:{hasMore:true,nextCursor:'next'}};
    },
  } as unknown as ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>)};
  const link=`paseo://h/srv_testHostA/agent/${wanted}`;
  expect(await openRecentPaseoConversation(f.cwd,deps,'hermes')).toEqual({ok:true,kind:'conversation',link});
  expect(pages).toEqual([undefined,'next'].map(cursor=>({cursor,keys:[projectKey],sort:[{key:'updated_at',direction:'desc'}]})));
  expect(fake.calls).toEqual([{kind:'cli',args:['workspace','ls','--json','--home',f.home]},
    {kind:'open',args:['-b','sh.paseo.desktop',link]}]);
  fail=true;
  expect(await openRecentPaseoConversation(f.cwd,deps,'hermes')).toMatchObject({ok:false,failed:'unknown'});
  const native=await openNativeProjectChat(f.cwd,{surface:'paseo-app',agent:'hermes'},
    {platform:'darwin',paseo:deps,orca:null,orcaFolderKind:async()=> 'folder',normalizePath:realpathSync});
  expect(native).toMatchObject({status:503,body:{outcome:'unknown'}});
  expect(fake.calls.slice(2)).toEqual([0,1].map(()=>({kind:'cli',args:['daemon','status','--json','--home',f.home]})));
});

test('only explicit open starts a confirmed stopped local Paseo daemon and resumes the exact chat',async()=>{
  const f=fixture(),directory=join(f.home,'agents',f.cwd.slice(1).replaceAll('/','-'));
  mkdirSync(directory);
  for(let index=0;index<515;index++){
    f.record(`72456789-0000-4000-8000-${String(index).padStart(12,'0')}`,{provider:'hermes'},directory);
  }
  writeFileSync(join(f.home,'config.json'),'{"daemon":{"listen":"127.0.0.1:6767"}}');
  const project={projectKey:'exact-project'};
  const link=`paseo://h/srv_testHostA/agent/${a}`;
  const opens:string[][]=[];
  let running=false,statusServer='srv_otherHost',directoryReads=0,historyOpens=0;
  const deps:PaseoProjectOpenDeps={
    home:f.home,cli:'/Applications/Paseo.app/Contents/Resources/bin/paseo',now:()=>now,sleep:async()=>{},
    async runCli([group,command]){
      if(group==='daemon'&&command==='status'){
        return {code:0,stdout:JSON.stringify({home:f.home,localDaemon:running?'running':'stopped',serverId:statusServer})};
      }
      if(group==='workspace'&&command==='ls'&&running){
        return {code:0,stdout:JSON.stringify([{workspaceId:'wks_exact',cwd:f.cwd,isolation:'local'}])};
      }
      if(group==='workspace'&&command==='ls'||group==='provider'&&command==='ls')return {code:1,stdout:''};
      throw Error('A recent lookup must use read-only CLI commands');
    },
    async open(args){opens.push(args);if(args[0]==='-g')running=true;return 0;},
    createLocalClient:()=>({
      connect:async()=>{if(!running)throw Error('offline');},close:async()=>{},
      getLastServerInfoMessage:()=>({serverId:'srv_testHostA'}),
      async findWorkspace(id:string){expect(id).toBe('wks_exact');return {id,workspaceDirectory:f.cwd,project};},
      async fetchAgents({filter}:{filter:{projectKeys?:string[]}}){
        directoryReads++;
        expect(filter.projectKeys).toEqual([project.projectKey]);
        return {entries:[{agent:{id:a,cwd:f.cwd,provider:'hermes',updatedAt:new Date(now-500).toISOString()},project}],
          pageInfo:{hasMore:false,nextCursor:null}};
      },
      createAgent:async()=>{historyOpens++;throw Error('A recent lookup must not create an agent');},
    } as unknown as ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>),
  };
  expect(await paseoProjectOptions(f.cwd,deps)).toMatchObject({recentCheck:'unverified'});
  expect(await openRecentPaseoConversation(f.cwd,deps,'hermes')).toMatchObject({ok:false,failed:'unknown'});
  expect(opens).toEqual([]);
  statusServer='srv_testHostA';
  const native=()=>openNativeProjectChat(f.cwd,{surface:'paseo-app',agent:'hermes'},
    {platform:'darwin',paseo:deps,orca:null,orcaFolderKind:async()=> 'folder',normalizePath:realpathSync});
  const [first,second]=await Promise.all([native(),native()]);
  expect(first).toMatchObject({status:200,body:{sessionId:a,taskApplied:false}});
  expect(second).toEqual(first);
  expect(opens).toEqual([['-g','-b','sh.paseo.desktop'],['-b','sh.paseo.desktop',link]]);
  expect(directoryReads).toBe(1);
  expect(historyOpens).toBe(0);
});

function fakePaseo(home:string,state:{daemonUp:boolean;workspaces:string[];projects:string[];upAfterOpen?:boolean;createFails?:boolean;loadingReads?:number;runOutput?:PaseoCliResult}){
  const calls:Call[]=[];
  const deps={home,cli:'/Applications/Paseo.app/Contents/Resources/bin/paseo',
    async runCli(args:string[]):Promise<PaseoCliResult>{
      calls.push({kind:'cli',args});
      if(!state.daemonUp)return {code:1,stdout:''};
      const [kind,verb]=args;
      if(kind==='workspace'&&verb==='ls')return {code:0,stdout:JSON.stringify(state.workspaces.map((cwd,i)=>({workspaceId:`wks_${i}`,cwd,isolation:'local'})))};
      if(kind==='project'&&verb==='ls')return {code:0,stdout:JSON.stringify(state.projects.map(path=>({projectId:'prj',path})))};
      if(kind==='project'&&verb==='create'){if(state.createFails)return {code:1,stdout:''};state.projects.push(args[2]!);return {code:0,stdout:'{}'};}
      if(kind==='workspace'&&verb==='create'){state.workspaces.push(args[args.indexOf('--path')+1]!);return {code:0,stdout:'{}'};}
      if(kind==='provider'&&verb==='ls'){
        if(state.loadingReads){state.loadingReads--;return {code:0,stdout:JSON.stringify([{provider:'codex',status:'loading'}])};}
        return {code:0,stdout:JSON.stringify([{provider:'claude',label:'Claude',status:'available'},
          {provider:'codex',label:'Codex',status:'available'},{provider:'copilot',label:'Copilot',status:'unavailable'},{provider:'Bad Id',status:'available'}])};
      }
      if(kind==='run')return state.runOutput??{code:0,stdout:'12345678-0000-4000-8000-0000000000aa\n'};
      return {code:2,stdout:''};
    },
    async open(args:string[]){calls.push({kind:'open',args});if(state.upAfterOpen)state.daemonUp=true;return 0;},
    async sleep(){},
  };
  return {deps,calls};
}

test('Paseo project open registers a new folder through the daemon instead of the racy --open-project flag',async()=>{
  const {home,cwd}=fixture();
  const {deps,calls}=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[]});
  const result=await openPaseoProject(cwd,deps);
  expect(result).toMatchObject({ok:true,kind:'workspace',created:true});
  expect(calls.filter(c=>c.kind==='cli').map(c=>c.args.slice(0,2).join(' '))).toEqual(['workspace ls','daemon status','project ls','project create','workspace create','workspace ls']);
  expect(calls.find(c=>c.args[1]==='create'&&c.args[0]==='workspace')!.args).toEqual(
    ['workspace','create','--path',cwd,'--isolation','local','--no-background','--json','--home',home]);
  // One plain activation: no `-n` (another window) and no `--open-project`.
  expect(calls.filter(c=>c.kind==='open')).toEqual([{kind:'open',args:['-b','sh.paseo.desktop']}]);
});

test('Paseo project open does not re-register a folder Paseo already has, and opens a conversation by deep link',async()=>{
  const f=fixture();
  const known=fakePaseo(f.home,{daemonUp:true,workspaces:[f.cwd],projects:[f.cwd]});
  expect(await openPaseoProject(f.cwd,known.deps)).toMatchObject({ok:true,kind:'workspace',created:false});
  expect(known.calls.some(c=>c.args[1]==='create')).toBe(false);
  f.record(a,{lastActivityAt:new Date(Date.now()-5*24*60*60_000).toISOString()});
  const withChat=fakePaseo(f.home,{daemonUp:false,workspaces:[],projects:[]});
  expect(await openPaseoProject(f.cwd,withChat.deps)).toEqual({ok:true,kind:'conversation',link:`paseo://h/srv_testHostA/agent/${a}`});
  expect(withChat.calls).toEqual([{kind:'open',args:['-b','sh.paseo.desktop',`paseo://h/srv_testHostA/agent/${a}`]}]);
});

test('Paseo project open starts a closed app, waits for its daemon, and reports instead of guessing',async()=>{
  const {home,cwd}=fixture();
  const late=fakePaseo(home,{daemonUp:false,upAfterOpen:true,workspaces:[],projects:[]});
  expect(await openPaseoProject(cwd,late.deps)).toMatchObject({ok:true,kind:'workspace',created:true});
  expect(late.calls[1]).toEqual({kind:'open',args:['-b','sh.paseo.desktop']});
  let clock=0;
  const dead=fakePaseo(home,{daemonUp:false,workspaces:[],projects:[]});
  const result=await openPaseoProject(cwd,{...dead.deps,now:()=>clock,sleep:async ms=>{clock+=ms;}});
  expect(result).toMatchObject({ok:false,failed:'unknown'});
  expect(dead.calls.some(c=>c.args[1]==='create')).toBe(false);
  const refused=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[],createFails:true});
  expect(await openPaseoProject(cwd,refused.deps)).toMatchObject({ok:false,failed:'unknown'});
  expect(refused.calls.some(c=>c.args[0]==='workspace'&&c.args[1]==='create')).toBe(false);
});

test('Paseo project open keeps the old launch only when the app has no CLI',async()=>{
  const {home,cwd}=fixture();
  const {deps,calls}=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[]});
  expect(await openPaseoProject(cwd,{...deps,cli:null})).toEqual({ok:true,kind:'legacy'});
  expect(calls).toEqual([{kind:'open',args:['-n','-b','sh.paseo.desktop','--args','--open-project',cwd]}]);
});

test('Paseo chooser offers the folder\'s recent conversation and only the available providers',async()=>{
  const f=fixture();
  const fake=fakePaseo(f.home,{daemonUp:true,workspaces:[],projects:[]});
  expect(await paseoProjectOptions(f.cwd,fake.deps)).toEqual({recent:false,providers:[{id:'claude',label:'Claude'},{id:'codex',label:'Codex'}]});
  expect(await openRecentPaseoConversation(f.cwd,fake.deps)).toMatchObject({ok:false,failed:'not-opened'});
  f.record(a,{lastActivityAt:new Date(Date.now()-60_000).toISOString()});
  expect((await paseoProjectOptions(f.cwd,fake.deps)).recent).toBe(true);
  expect(await openRecentPaseoConversation(f.cwd,fake.deps)).toEqual({ok:true,kind:'conversation',link:`paseo://h/srv_testHostA/agent/${a}`});
});

test('Paseo chooser reports a failed provider check and can connect before creating anything',async()=>{
  const f=fixture();
  const {deps,calls}=fakePaseo(f.home,{daemonUp:false,upAfterOpen:true,loadingReads:2,workspaces:[],projects:[]});
  f.record(a,{lastActivityAt:new Date(Date.now()-60_000).toISOString()});
  expect(await paseoProjectOptions(f.cwd,deps)).toEqual({recent:true,providers:[],providerCheck:'unavailable'});
  expect(calls.map(c=>c.kind)).toEqual(['cli']);
  expect(await preparePaseoProjectOptions(f.cwd,deps)).toMatchObject({
    recent:true,providers:[{id:'claude'},{id:'codex'}],
  });
  expect(calls.map(call=>call.args.slice(0,2))).toEqual([
    ['provider','ls'],['workspace','ls'],['-g','-b'],['workspace','ls'],['provider','ls'],['provider','ls'],['provider','ls'],
  ]);
});

test('Paseo MCP waits for a loading provider before sending the first message once',async()=>{
  const {home,cwd}=fixture();
  const {deps,calls}=fakePaseo(home,{daemonUp:true,loadingReads:2,workspaces:[cwd],projects:[cwd]});
  expect(await startPaseoConversation(cwd,{provider:'codex',task:'첫 메시지'},deps,{verifyProvider:true}))
    .toMatchObject({ok:true,kind:'conversation'});
  expect(calls.filter(call=>call.args[0]==='provider')).toHaveLength(3);
  expect(calls.filter(call=>call.args[0]==='run')).toHaveLength(1);
});

test('Paseo enables its bundled Hermes provider on request while preserving the existing configuration',async()=>{
  const {home,cwd}=fixture();
  const resources=join(home,'Paseo.app','Contents','Resources');
  const plugin=join(resources,'builtin-plugins','hermes-provider');
  mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'paseo-plugin.json'),'{}');
  const config=join(home,'config.json');
  const prior={version:1,other:{flag:true},agents:{providers:{codex:{enabled:true},hermes:{enabled:false,options:{mode:'custom'}}}}};
  writeFileSync(config,JSON.stringify(prior));
  let enabled=false,checksSinceReload=0;
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  const deps={...fake.deps,cli:join(resources,'bin','paseo'),hermesCli:'/fixture/hermes',
    async runCli(args:string[]){
      if(args[0]==='reload'){enabled=true;return {code:0,stdout:'{}'};}
      if(args[0]==='provider'&&args[1]==='ls'&&enabled&&++checksSinceReload>1)return {code:0,stdout:JSON.stringify([{provider:'hermes',label:'Hermes',status:'available'}])};
      return fake.deps.runCli(args);
    }};
  expect((await paseoProjectOptions(cwd,deps)).hermesSetup).toBe(true);
  expect(JSON.parse(readFileSync(config,'utf8'))).toEqual(prior);
  expect(await enablePaseoHermes(cwd,deps)).toEqual({recent:false,providers:[{id:'hermes',label:'Hermes'}]});
  expect(checksSinceReload).toBe(2);
  expect(JSON.parse(readFileSync(config,'utf8'))).toEqual({
    ...prior,agents:{providers:{codex:{enabled:true},hermes:{enabled:true,options:{mode:'custom'},command:['/fixture/hermes','acp']}}},
  });
  expect((await startPaseoConversation(cwd,{provider:'hermes',task:'첫 메시지'},deps)).ok).toBe(true);
  expect(fake.calls.find(call=>call.args[0]==='run')?.args).toContain('hermes');
});

test('Paseo follows a cold Hermes ACP initialization error with only one additional diagnostic',async()=>{
  const {home,cwd}=fixture();
  const resources=join(home,'Paseo.app','Contents','Resources');
  const plugin=join(resources,'builtin-plugins','hermes-provider');
  mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'paseo-plugin.json'),'{}');
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  let clock=now,reloads=0,diagnostics=0;
  const readyAt=now+17_000;
  const deps={...fake.deps,cli:join(resources,'bin','paseo'),hermesCli:'/fixture/hermes',now:()=>clock,
    sleep:async(ms:number)=>{clock+=ms;},
    async runCli(args:string[]){
      if(args[0]==='reload'){reloads++;return {code:0,stdout:'{}'};}
      if(args[0]==='provider'&&args[1]==='diagnostic'){diagnostics++;return {code:0,stdout:'{}'};}
      if(args[0]==='provider'&&args[1]==='ls'&&reloads>0)return {code:0,stdout:JSON.stringify([
        {provider:'codex',label:'Codex',status:'available'},
        {provider:'hermes',label:'Hermes',enabled:'Enabled',status:clock>=readyAt&&diagnostics===2?'available':'error'},
      ])};
      return fake.deps.runCli(args);
    }};
  expect(await enablePaseoHermes(cwd,deps)).toEqual({recent:false,providers:[{id:'codex',label:'Codex'},{id:'hermes',label:'Hermes'}]});
  expect(clock).toBe(readyAt);
  expect(reloads).toBe(1);
  expect(diagnostics).toBe(2);
  expect(fake.calls.some(call=>call.args[0]==='run')).toBe(false);
});

test('Paseo retries a missed Hermes config reload without rewriting the saved config',async()=>{
  const {home,cwd}=fixture();
  const resources=join(home,'Paseo.app','Contents','Resources');
  const plugin=join(resources,'builtin-plugins','hermes-provider');
  mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'paseo-plugin.json'),'{}');
  const config=join(home,'config.json');
  writeFileSync(config,JSON.stringify({version:1,agents:{providers:{hermes:{command:['/fixture/hermes-custom','acp']}}}}));
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  let reloads=0;
  const deps={...fake.deps,cli:join(resources,'bin','paseo'),hermesCli:'/fixture/hermes',
    async runCli(args:string[]){
      if(args[0]==='reload')return ++reloads===1?{code:1,stdout:''}:{code:0,stdout:'{}'};
      if(args[0]==='provider'&&args[1]==='ls'&&reloads===2)return {code:0,stdout:JSON.stringify([
        {provider:'hermes',label:'Hermes',enabled:'Enabled',status:'available'},
      ])};
      return fake.deps.runCli(args);
    }};
  expect(await enablePaseoHermes(cwd,deps)).toMatchObject({ok:false,failed:'unknown',hermesConfigured:true});
  const written=readFileSync(config,'utf8');
  const inode=statSync(config).ino;
  expect(await enablePaseoHermes(cwd,deps)).toEqual({recent:false,providers:[{id:'hermes',label:'Hermes'}]});
  expect(reloads).toBe(2);
  expect(readFileSync(config,'utf8')).toBe(written);
  expect(statSync(config).ino).toBe(inode);
  expect(JSON.parse(written).agents.providers.hermes.command).toEqual(['/fixture/hermes-custom','acp']);
});

test('Paseo rechecks a saved Hermes registration without overwriting settings or reloading the daemon',async()=>{
  const {home,cwd}=fixture();
  const resources=join(home,'Paseo.app','Contents','Resources');
  const plugin=join(resources,'builtin-plugins','hermes-provider');
  mkdirSync(plugin,{recursive:true});
  writeFileSync(join(plugin,'paseo-plugin.json'),'{}');
  const config=join(home,'config.json');
  const previous=JSON.stringify({version:1,agents:{providers:{hermes:{
    enabled:true,command:['/fixture/hermes-custom','acp'],
  }}}});
  writeFileSync(config,previous);
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  let clock=now,ready=false;
  let modelConfigured=false;
  let diagnostics=0;
  const deps={...fake.deps,cli:join(resources,'bin','paseo'),hermesCli:'/fixture/hermes',now:()=>clock,
    sleep:async(ms:number)=>{clock+=ms;},
    async runCli(args:string[]){
      if(args[0]==='provider'&&args[1]==='diagnostic'){diagnostics++;ready=modelConfigured;return {code:0,stdout:'{}'};}
      if(args[0]==='provider'&&args[1]==='ls')return {code:0,stdout:JSON.stringify([
        {provider:'hermes',label:'Hermes',enabled:'Enabled',status:ready?'available':modelConfigured?'loading':'error'},
      ])};
      return fake.deps.runCli(args);
    }};
  expect(await paseoProjectOptions(cwd,deps)).toEqual({recent:false,providers:[],hermesConfigured:true});
  expect(await enablePaseoHermes(cwd,deps)).toMatchObject({ok:false,failed:'unknown',
    hermesConfigured:true,note:expect.stringContaining('Hermes 다시 확인')});
  expect(clock-now).toBe(30_000);
  modelConfigured=true;
  expect(await enablePaseoHermes(cwd,deps)).toEqual({recent:false,providers:[{id:'hermes',label:'Hermes'}]});
  expect(diagnostics).toBe(3);
  expect(fake.calls.some(call=>call.args[0]==='reload'||call.args[0]==='run')).toBe(false);
  expect(readFileSync(config,'utf8')).toBe(previous);
});

test('A new Paseo conversation starts in the folder\'s own workspace with the message after --, then opens by deep link',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[]});
  const result=await startPaseoConversation(cwd,{provider:'claude',task:'--dangerously-skip-permissions 테스트 실행해줘'},fake.deps);
  expect(result).toEqual({ok:true,kind:'conversation',link:'paseo://h/srv_testHostA/agent/12345678-0000-4000-8000-0000000000aa'});
  const run=fake.calls.find(c=>c.args[0]==='run')!.args;
  expect(run).toEqual(['run','--no-wait','-q','--provider','claude','--workspace','wks_0','--cwd',cwd,'--home',home,'--','--dangerously-skip-permissions 테스트 실행해줘']);
  // Registered once, before the run; the deep link is the only open.
  expect(fake.calls.filter(c=>c.args[1]==='create').map(c=>c.args[0])).toEqual(['project','workspace']);
  expect(fake.calls.filter(c=>c.kind==='open').map(c=>c.args)).toEqual([['-b','sh.paseo.desktop','paseo://h/srv_testHostA/agent/12345678-0000-4000-8000-0000000000aa']]);
});

test('A new Paseo conversation refuses bad input and never guesses or resends an unclear start',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd],runOutput:{code:0,stdout:'Agent started\n'}});
  expect(await startPaseoConversation(cwd,{provider:'claude',task:'   '},fake.deps)).toMatchObject({ok:false,failed:'not-opened'});
  expect(await startPaseoConversation(cwd,{provider:'--yolo',task:'hi'},fake.deps)).toMatchObject({ok:false,failed:'not-opened'});
  expect(fake.calls).toEqual([]);
  expect(await startPaseoConversation(cwd,{provider:'codex',task:'hi'},fake.deps)).toMatchObject({ok:false,failed:'unknown'});
  expect(fake.calls.filter(c=>c.args[0]==='run')).toHaveLength(1);
  expect(fake.calls.some(c=>c.kind==='open')).toBe(false);
  expect(await startPaseoConversation(cwd,{provider:'codex',task:'hi'},{...fake.deps,cli:null})).toMatchObject({ok:false,failed:'not-opened'});
});

test('opening Paseo from MCP without a task makes one empty chat for a new project and reopens it',async()=>{
  const {home,cwd,record}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  const requests:Parameters<Client['createAgent']>[0][]=[];
  let saved:Awaited<ReturnType<Client['createAgent']>>|undefined;
  const paseo:PaseoProjectOpenDeps={...fake.deps,now:()=>now,createLocalClient:()=>({
    connect:async()=>{},close:async()=>{},
    getLastServerInfoMessage:()=>({serverId:'srv_testHostA',features:{creationLifecycle:true}} as ReturnType<Client['getLastServerInfoMessage']>),
    findWorkspace:async id=>({id,workspaceDirectory:cwd,background:false} as Awaited<ReturnType<Client['findWorkspace']>>),
    createAgent:async spec=>{
      requests.push(spec);
      saved={id:spec.agentId,workspaceId:'wks_0',cwd,provider:'codex'} as Awaited<ReturnType<Client['createAgent']>>;
      record(saved.id);
      throw Error('The daemon committed the empty chat and its reply was lost');
    },
    fetchAgent:async input=>saved&&saved.id===(typeof input==='string'?input:input.agentId)?{agent:saved,project:null}:null,
    fetchAgentTimeline:async()=>{throw Error('An empty chat should need no prompt receipt');},
  } as Client)};
  const open=()=>openNativeProjectChat(cwd,{surface:'paseo-app',agent:'codex'},
    {platform:'darwin',paseo,orca:null,orcaFolderKind:async()=> 'folder',normalizePath:realpathSync});
  const [first,concurrent]=await Promise.all([open(),open()]);
  expect(first).toMatchObject({status:200,body:{success:true,taskApplied:false,chatKind:'paseo'}});
  expect(concurrent).toEqual(first);
  expect(await open()).toEqual(first);
  expect(requests).toHaveLength(1);
  expect(requests[0]).not.toHaveProperty('initialPrompt');
  expect(requests[0]).not.toHaveProperty('clientMessageId');
  const [created]=requests;
  expect(fake.calls.filter(call=>call.kind==='open').map(call=>call.args)).toEqual(
    Array.from({length:2},()=>['-b','sh.paseo.desktop',`paseo://h/srv_testHostA/agent/${created?.agentId}`]));
  expect(fake.calls.some(call=>call.args[0]==='run')).toBe(false);
});

test('a blank Paseo chat requires a local daemon without falling back to a launch prompt or changing projects',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[]});
  const native=await openNativeProjectChat(cwd,{surface:'paseo-app',agent:'codex'},
    {platform:'darwin',paseo:fake.deps,orca:null,orcaFolderKind:async()=> 'folder',normalizePath:realpathSync});
  expect(native).toMatchObject({status:409,body:{outcome:'not-opened',error:expect.stringContaining('빈 채팅')}});
  expect(fake.calls.map(call=>call.args.slice(0,2).join(' '))).toEqual(['workspace ls','provider ls','daemon status']);
});

test('concurrent first chats use one daemon-opened workspace and each first prompt is sent once',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[],projects:[]});
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  const opened:string[]=[],writes:Parameters<Client['createAgent']>[0][]=[];
  const workspace={id:'wks_one',workspaceDirectory:cwd,background:false} as Awaited<ReturnType<Client['findWorkspace']>>;
  const deps:PaseoProjectOpenDeps={...fake.deps,createLocalClient:()=>({
    connect:async()=>{},
    close:async()=>{},
    getLastServerInfoMessage:()=>({serverId:'srv_testHostA'} as ReturnType<Client['getLastServerInfoMessage']>),
    openProject:async (directory:string)=>{
      opened.push(directory);
      await Bun.sleep(10);
      return {workspace,error:null,requestId:'workspace-request'};
    },
    findWorkspace:async id=>id===workspace?.id?workspace:null,
    createAgent:async spec=>{
      writes.push(spec);
      return {id:spec.agentId,workspaceId:spec.workspaceId,cwd,provider:'codex'} as Awaited<ReturnType<Client['createAgent']>>;
    },
  } as Client)};
  const results=await Promise.all([
    startPaseoConversation(cwd,{provider:'codex',task:'첫 대화'},deps),
    startPaseoConversation(cwd,{provider:'codex',task:'두 번째 대화'},deps),
  ]);
  expect(opened).toEqual([cwd]);
  expect(fake.calls.some(call=>call.args[1]==='create')).toBe(false);
  expect(writes.map(write=>write.initialPrompt).sort()).toEqual(['두 번째 대화','첫 대화']);
  expect(new Set(writes.map(write=>write.workspaceId))).toEqual(new Set(['wks_one']));
  expect(new Set(results.map(result=>result.ok&&result.kind==='conversation'?result.link:null)).size).toBe(2);
  expect(results.every(result=>result.ok&&result.kind==='conversation')).toBe(true);
});

test('a lost directory-open reply uses only an exact unambiguous workspace readback',async()=>{
  const {home,cwd}=fixture();
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  for(const copies of [1,2]){
    const backing={daemonUp:true,workspaces:[] as string[],projects:[] as string[]};
    const fake=fakePaseo(home,backing);
    let opens=0,sends=0;
    const deps:PaseoProjectOpenDeps={...fake.deps,createLocalClient:()=>({
      connect:async()=>{},
      close:async()=>{},
      getLastServerInfoMessage:()=>({serverId:'srv_testHostA'} as ReturnType<Client['getLastServerInfoMessage']>),
      openProject:async directory=>{
        opens++;
        for(let i=0;i<copies;i++)backing.workspaces.push(directory);
        throw Error('Workspace opened, but its response was lost');
      },
      findWorkspace:async id=>({id,workspaceDirectory:cwd,background:false} as Awaited<ReturnType<Client['findWorkspace']>>),
      createAgent:async spec=>{
        sends++;
        return {id:spec.agentId,workspaceId:spec.workspaceId,cwd,provider:'codex'} as Awaited<ReturnType<Client['createAgent']>>;
      },
    })};
    const result=await startPaseoConversation(cwd,{provider:'codex',task:'recover once'},deps);
    expect(opens).toBe(1);
    expect(fake.calls.some(call=>call.args[1]==='create')).toBe(false);
    if(copies===1){
      expect(result).toMatchObject({ok:true,kind:'conversation'});
      expect(sends).toBe(1);
    }else{
      expect(result).toMatchObject({ok:false,failed:'unknown'});
      expect(sends).toBe(0);
    }
  }
});

test('the loopback daemon verifies the exact visible workspace, creates one chat with its existing provider default, and opens that ID',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  const writes:Parameters<Client['createAgent']>[0][]=[];
  const lifecycle:string[]=[];
  const deps:PaseoProjectOpenDeps={...fake.deps,createLocalClient:url=>{
    expect(url).toBe('ws://127.0.0.1:6767/ws');
    return {
      connect:async()=>{lifecycle.push('connect');},
      close:async()=>{lifecycle.push('close');},
      getLastServerInfoMessage:()=>({serverId:'srv_testHostA'} as ReturnType<Client['getLastServerInfoMessage']>),
      findWorkspace:async id=>({id,workspaceDirectory:cwd,background:false} as Awaited<ReturnType<Client['findWorkspace']>>),
      createAgent:async request=>{
        writes.push(request);
        return {id:request.agentId,workspaceId:request.workspaceId,cwd,provider:'codex'} as Awaited<ReturnType<Client['createAgent']>>;
      },
    };
  }};
  const result=await startPaseoConversation(cwd,{provider:'codex',task:'-- first message'},deps);
  expect(writes).toHaveLength(1);
  const id=writes[0]!.agentId;
  expect(writes[0]).toEqual({agentId:id,idempotencyKey:id,clientMessageId:id,workspaceId:'wks_0',
    cwd,provider:'codex',initialPrompt:'-- first message'});
  expect(result).toEqual({ok:true,kind:'conversation',link:`paseo://h/srv_testHostA/agent/${id}`});
  expect(fake.calls.filter(call=>call.kind==='open')).toEqual([{kind:'open',args:['-b','sh.paseo.desktop',`paseo://h/srv_testHostA/agent/${id}`]}]);
  expect(fake.calls.some(call=>call.args[0]==='run')).toBe(false);
  expect(lifecycle).toEqual(['connect','close']);
});

test('a foreign daemon or workspace never receives a message, and a lost create reply is not replayed through the CLI',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  let serverId='srv_foreignDevice',directory=cwd,sends=0;
  const deps:PaseoProjectOpenDeps={...fake.deps,
    runCli:args=>args[0]==='daemon'?Promise.resolve({code:0,stdout:JSON.stringify({serverId:'srv_testHostA',home,listen:'127.0.0.1:6767'})})
      :fake.deps.runCli(args),
    createLocalClient:()=>({
      connect:async()=>{},
      close:async()=>{},
      getLastServerInfoMessage:()=>({serverId} as ReturnType<Client['getLastServerInfoMessage']>),
      findWorkspace:async id=>({id,workspaceDirectory:directory} as Awaited<ReturnType<Client['findWorkspace']>>),
      createAgent:async()=>{sends++;throw Error('reply was lost');},
    }),
  };
  const request={provider:'codex',task:'first message'};
  expect(await startPaseoConversation(cwd,request,deps)).toMatchObject({ok:false,failed:'not-opened'});
  serverId='srv_testHostA';directory=home;
  expect(await startPaseoConversation(cwd,request,deps)).toMatchObject({ok:false,failed:'not-opened'});
  expect(sends).toBe(0);
  directory=cwd;
  expect(await startPaseoConversation(cwd,request,deps)).toMatchObject({ok:false,failed:'unknown'});
  expect(sends).toBe(1);
  expect(fake.calls.some(call=>call.kind==='open'||call.args[0]==='run')).toBe(false);
});

test('a legacy CLI receipt must be a single full ID and a verified submission is not retried when desktop dispatch fails',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd],runOutput:{code:0,stdout:`Workspace ${a} did not start`}});
  expect(await startPaseoConversation(cwd,{provider:'codex',task:'first message'},fake.deps))
    .toMatchObject({ok:false,failed:'unknown'});
  expect(fake.calls.some(call=>call.kind==='open')).toBe(false);
  const admitted=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  expect(await startPaseoConversation(cwd,{provider:'codex',task:'first message'},{...admitted.deps,open:async()=>1}))
    .toMatchObject({ok:false,failed:'unknown',note:expect.stringContaining('대화는 시작됐습니다'),
      retryChat:{serverId:'srv_testHostA',agentId:'12345678-0000-4000-8000-0000000000aa'}});

  expect(admitted.calls.filter(call=>call.args[0]==='run')).toHaveLength(1);
  const mcpLaunch = fakePaseo(home, {daemonUp: true, workspaces: [cwd], projects: [cwd]});
  const result = await openNativeProjectChat(cwd, {surface: 'paseo-app', agent: 'codex', task: 'first message'},
    {platform: 'darwin', paseo: {...mcpLaunch.deps, open: async () => 1}, orca: null,
     orcaFolderKind: async () => 'folder', normalizePath: value => value});
  expect(result).toMatchObject({status: 503, body: {success: false, performed: false, outcome: 'unknown',
    retryChat: {serverId: 'srv_testHostA', agentId: '12345678-0000-4000-8000-0000000000aa'}}});
  expect(mcpLaunch.calls.filter(call => call.args[0] === 'run')).toHaveLength(1);
});

test('a failed MCP open of an existing chat returns its receipt without starting a conversation', async () => {
  const {home, cwd, record} = fixture();
  record(a, {provider: 'codex'});
  const fake = fakePaseo(home, {daemonUp: true, workspaces: [cwd], projects: [cwd]});
  const result = await openNativeProjectChat(cwd, {surface: 'paseo-app', agent: 'codex'},
    {platform: 'darwin', paseo: {...fake.deps, open: async () => {throw Error('window dispatch failed');}}, orca: null,
     orcaFolderKind: async () => 'folder', normalizePath: value => value});
  expect(result).toMatchObject({status: 503, body: {success: false, performed: false, outcome: 'unknown',
    error: 'Paseo의 창 열기 응답을 확인하지 못했습니다.',
    retryChat: {serverId: 'srv_testHostA', agentId: a}}});
  expect(fake.calls.some(call => call.args[0] === 'run' || call.args[1] === 'create')).toBe(false);
});

test('reopening a known Paseo chat reads its original server, agent and workspace before opening',async()=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  const receipt={serverId:'srv_testHostA',agentId:a};
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  const reads:string[]=[];
  let identity={id:a,cwd,workspaceId:'wks_0',archivedAt:null as string|null};
  let placement=cwd;
  const deps:PaseoProjectOpenDeps={...fake.deps,createLocalClient:()=>({
    connect:async()=>{},close:async()=>{},
    getLastServerInfoMessage:()=>({serverId:receipt.serverId} as ReturnType<Client['getLastServerInfoMessage']>),
    fetchAgent:async request=>{
      reads.push(typeof request==='string'?request:request.agentId);
      return {agent:identity} as Awaited<ReturnType<NonNullable<Client['fetchAgent']>>>;
    },
    findWorkspace:async id=>{
      reads.push(id);
      return {id,workspaceDirectory:placement} as Awaited<ReturnType<Client['findWorkspace']>>;
    },
    createAgent:async()=>{throw Error('A recovery must not create a new agent');},
  })};
  expect(await reopenPaseoChat(cwd,receipt,deps)).toEqual({ok:true,kind:'conversation',link:`paseo://h/srv_testHostA/agent/${a}`});
  expect(reads).toEqual([a,'wks_0']);
  expect(await reopenPaseoChat(cwd,{...receipt,serverId:'srv_testHostB'},deps)).toMatchObject({ok:false});
  expect(await reopenPaseoChat(cwd,{...receipt,task:'repeat'},deps)).toMatchObject({ok:false});
  expect(reads).toEqual([a,'wks_0']);
  placement=home;
  expect(await reopenPaseoChat(cwd,receipt,deps)).toMatchObject({ok:false});
  placement=cwd;
  identity={...identity,cwd:home};
  expect(await reopenPaseoChat(cwd,receipt,deps)).toMatchObject({ok:false});
  identity={...identity,cwd,id:b};
  expect(await reopenPaseoChat(cwd,receipt,deps)).toMatchObject({ok:false});
  identity={...identity,id:a,archivedAt:new Date(now).toISOString()};
  expect(await reopenPaseoChat(cwd,receipt,deps)).toMatchObject({ok:false});
  expect(fake.calls.filter(call=>call.kind==='open')).toHaveLength(1);
  expect(fake.calls.some(call=>call.args[0]==='run'||call.args[1]==='create')).toBe(false);
});

test.each([
  {scenario:'recovers the exact first message after a dropped reply',lostReply:true,turnId:'provider-turn',workspaceId:'wks_0',expected:'accepted'},
  {scenario:'reports an unconfirmed first message when the provider refuses it',lostReply:false,turnId:null,workspaceId:'wks_0',expected:'unconfirmed'},
  {scenario:'keeps an agent in a different workspace closed',lostReply:true,turnId:'provider-turn',workspaceId:'other',expected:'unknown'},
])('Paseo $scenario without sending again',async({lostReply,turnId,workspaceId,expected})=>{
  const {home,cwd}=fixture();
  const fake=fakePaseo(home,{daemonUp:true,workspaces:[cwd],projects:[cwd]});
  writeFileSync(join(home,'config.json'),JSON.stringify({daemon:{listen:'127.0.0.1:6767'}}));
  type Client=ReturnType<NonNullable<PaseoProjectOpenDeps['createLocalClient']>>;
  let createdId='',connections=0,sends=0,reads=0;
  const task='처음 메시지는 한 번만';
  const agent=()=>({id:createdId,workspaceId,cwd,provider:'codex'}) as Awaited<ReturnType<Client['createAgent']>>;
  const deps:PaseoProjectOpenDeps={...fake.deps,createLocalClient:()=>({
    connect:async()=>{connections++;},close:async()=>{},
    getLastServerInfoMessage:()=>({serverId:'srv_testHostA',features:{creationLifecycle:true}} as ReturnType<Client['getLastServerInfoMessage']>),
    findWorkspace:async id=>({id,workspaceDirectory:cwd,background:false} as Awaited<ReturnType<Client['findWorkspace']>>),
    createAgent:async request=>{
      createdId=request.agentId??'';sends++;
      if(lostReply)throw Error('WebSocket closed before the reply');
      return agent();
    },
    fetchAgent:async (input:{agentId:string}|string)=>{
      expect(typeof input==='string'?input:input.agentId).toBe(createdId);
      return {agent:agent(),project:null};
    },
    fetchAgentTimeline:async id=>{
      reads++;
      expect(id).toBe(createdId);
      return {agentId:id,projection:'projected',epoch:'current-timeline',hasNewer:false,hasOlder:false,
        entries:[{provider:'codex',turnId,item:{type:'user_message',text:task,clientMessageId:createdId}}]};
    },
  }) as Client};
  const result=await startPaseoConversation(cwd,{provider:'codex',task},deps);
  if(expected==='unknown'){
    expect(result).toMatchObject({ok:false,failed:'unknown'});
    expect(fake.calls.filter(c=>c.kind==='open')).toHaveLength(0);
  }else{
    expect(result).toEqual({ok:true,kind:'conversation',link:`paseo://h/srv_testHostA/agent/${createdId}`,
      ...(expected==='unconfirmed'?{taskNote:expect.stringContaining('첫 메시지 접수')}: {})});
    expect(fake.calls.filter(c=>c.kind==='open')).toHaveLength(1);
  }
  expect({connections,sends,reads}).toEqual({connections:2,sends:1,reads:expected==='unknown'?0:1});
  expect(fake.calls.some(c=>c.args[0]==='run')).toBe(false);
});
