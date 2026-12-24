import {existsSync,lstatSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {parsePaseoChatReceipt,type PaseoChatReceipt} from './paseoLaunchProtocol';
import {PASEO_AGENT_ID,PASEO_DESKTOP_BUNDLE,paseoDesktopAppCandidates,paseoLiveOpenUrl,paseoLoopbackEndpoint,paseoLoopbackUrl,readPaseoLiveSessionLookup,readPaseoLocalServerId} from './livePaseoDesktop';

/**
 * 「Paseo에서 열기」 for a registered project folder.
 *
 * Paseo 0.16.2's own `--open-project <path>` flag is not reliable enough to be the main path (measured 2026-12-05):
 * the window takes the pending path ~0.6 s after start, before the local daemon is connected, so the project add
 * fails and the app drops it without a word. With more than one saved host it also waits on a 「Choose host」 picker,
 * and every `open -n` while the app runs adds another window. So:
 *   1. the folder's newest Paseo conversation (any age) opens through its agent deep link — Paseo queues those until
 *      the window is ready, and no extra window is made;
 *   2. otherwise the daemon opens this exact directory as a visible local workspace, and the app is brought to the front;
 *      the bundled CLI still supports older local daemons without a confirmed loopback endpoint;
 *   3. only with no CLI does it fall back to the old `--open-project` launch.
 * The project-page chooser still offers either a recent conversation or starting a first message. MCP also opens a
 * blank conversation through the loopback daemon when it finds no recent one for the selected provider.
 */

export type PaseoCliResult={code:number|null;stdout:string};
type LocalPaseoClient=Pick<DaemonClient,'connect'|'close'|'getLastServerInfoMessage'|'findWorkspace'|'createAgent'>
  & Partial<Pick<DaemonClient,'openProject'|'fetchAgent'|'fetchAgentTimeline'|'fetchAgents'>>;
type LocalPaseoAgent=Awaited<ReturnType<LocalPaseoClient['createAgent']>>;
type LocalPaseoLaunch={agentId:string;taskNote?:string};

export interface PaseoProjectOpenDeps {
  createLocalClient?(url:string):LocalPaseoClient;
  home:string;
  /** The bundled `paseo` CLI, or null when the app is not in a usual place. */
  cli:string|null;
  hermesCli?:string|null;
  runCli(args:string[],timeoutMs:number):Promise<PaseoCliResult>;
  /** `/usr/bin/open` with these arguments; its exit code, or null when it was killed. */
  open(args:string[]):Promise<number|null>;
  sleep(ms:number):Promise<void>;
  now?:()=>number;
}
export type PaseoProjectOpenResult=
  |{ok:true;kind:'conversation';link:string;taskNote?:string}
  |{ok:true;kind:'workspace';created?:boolean;note:string}
  |{ok:true;kind:'legacy'}
  |{ok:false;failed:'not-opened'|'unknown';note:string;retryChat?:PaseoChatReceipt};

const CLI_TIMEOUT_MS=10_000;
const DAEMON_WAIT_MS=20_000;
const RUN_TIMEOUT_MS=30_000;
const LOCAL_RECEIPT_TIMEOUT_MS=6_000;
const YEAR_MS=366*24*60*60_000;
const RECENT_HISTORY_TIMEOUT_MS=5_000;
const RECENT_HISTORY_PAGES=8;
const HERMES_READINESS_TIMEOUT_MS=30_000;
const HERMES_READINESS_POLL_MS=1_000;
const HERMES_PROVIDER_READ_TIMEOUT_MS=2_000;

export function paseoCliCandidates(home:string):string[]{
  return paseoDesktopAppCandidates(home).map(app=>join(app,'Contents','Resources','bin','paseo'));
}

export function paseoLegacyOpenProjectCommand(cwd:string):string[]{
  return ['/usr/bin/open','-n','-b',PASEO_DESKTOP_BUNDLE,'--args','--open-project',cwd];
}

const real=(path:string)=>{try{return realpathSync(path);}catch{return null;}};

function storedRecentConversation(cwd:string,home:string,now:number,provider?:string){
  const {sessions,indexIncomplete}=readPaseoLiveSessionLookup(home,now,YEAR_MS,{cwd,provider});
  for(const session of sessions){
    const link=paseoLiveOpenUrl(home,session);
    if(link)return {link,indexIncomplete};
  }
  return {link:null,indexIncomplete};
}

/** Offline lookup. An incomplete directory is resolved with the daemon by the open flow. */
export function paseoNewestConversationLink(cwd:string,home:string,now=Date.now(),provider?:string):string|null{
  return storedRecentConversation(cwd,home,now,provider).link;
}

function jsonArray(stdout:string):Record<string,unknown>[]|null{
  try{const value=JSON.parse(stdout);return Array.isArray(value)?value.filter(row=>row&&typeof row==='object') as Record<string,unknown>[]:null;}
  catch{return null;}
}

async function listed(deps:PaseoProjectOpenDeps,kind:'workspace'|'project',timeout=CLI_TIMEOUT_MS){
  const result=await deps.runCli([kind,'ls','--json','--home',deps.home],timeout).catch(()=>null);
  return result?.code===0?jsonArray(result.stdout):null;
}

const hasProject=(rows:Record<string,unknown>[],cwd:string)=>rows.some(row=>typeof row.path==='string'&&real(row.path)===cwd);

const APP_MISSING='Paseo 앱을 열지 못했습니다. Paseo 앱이 설치되어 있는지 확인하세요.';
type Failure={ok:false;failed:'not-opened'|'unknown';note:string;hermesConfigured?:true};
const openFailed=(code:number|null,note=APP_MISSING):Failure=>({ok:false,failed:code===1?'not-opened':'unknown',note});
const unverifiedRecent=():Failure=>({ok:false,failed:'unknown',
  note:'Paseo의 최신 대화를 확인하지 못했습니다. Paseo 연결을 확인한 뒤 최근 대화를 다시 열어 주세요.'});
const WORKSPACE_ID=/^[A-Za-z0-9_-]{1,128}$/;
const workspaceIds=(rows:Record<string,unknown>[],cwd:string)=>rows.flatMap(row=>
  typeof row.workspaceId==='string'&&WORKSPACE_ID.test(row.workspaceId)&&typeof row.cwd==='string'&&real(row.cwd)===cwd
    &&(row.isolation===undefined||row.isolation==='local')&&!row.background&&!row.archivingAt?[row.workspaceId]:[]);
type LocalWorkspace={workspaceId:string;created?:boolean;serverId?:string};
type WorkspaceBinding={id:string;workspaceDirectory?:string;background?:boolean;internal?:boolean;archivingAt?:string|null};
const matchedWorkspace=(workspace:WorkspaceBinding|null|undefined,directory:string)=>workspace
  &&WORKSPACE_ID.test(workspace.id)&&!workspace.internal&&!workspace.background&&!workspace.archivingAt
  &&workspace.workspaceDirectory&&real(workspace.workspaceDirectory)===directory?workspace.id:null;
const workspaceOpens=new Map<string,Promise<LocalWorkspace|Failure>>();

/** The workspace list from the app's daemon; a closed app is started and its daemon awaited. */
async function daemonWorkspaces(deps:PaseoProjectOpenDeps,background=false):Promise<Record<string,unknown>[]|Failure>{
  const now=deps.now??Date.now;
  let workspaces=await listed(deps,'workspace');
  if(workspaces)return workspaces;
  const code=await deps.open([...(background?['-g']:[]),'-b',PASEO_DESKTOP_BUNDLE]);
  if(code!==0)return openFailed(code);
  const deadline=now()+DAEMON_WAIT_MS;
  while(!workspaces&&now()<deadline){await deps.sleep(1000);workspaces=await listed(deps,'workspace');}
  return workspaces??{ok:false,failed:'unknown',note:'Paseo 앱은 열었지만 Paseo 데몬이 응답하지 않습니다. 잠시 뒤 다시 시도하세요.'};
}

/** The desktop and MCP share preparations for the same directory, including old CLI-only installs. */
async function ensurePaseoWorkspace(cwd:string,deps:PaseoProjectOpenDeps):Promise<LocalWorkspace|Failure>{
  const directory=real(cwd);
  if(!directory)return {ok:false,failed:'not-opened',note:'이 프로젝트의 로컬 폴더를 확인하지 못했습니다.'};
  const key=JSON.stringify([deps.home,directory]);
  const inFlight=workspaceOpens.get(key);
  if(inFlight)return inFlight;
  const pending=openPaseoWorkspace(directory,deps);
  workspaceOpens.set(key,pending);
  try{return await pending;}finally{workspaceOpens.delete(key);}
}

async function openPaseoWorkspace(cwd:string,deps:PaseoProjectOpenDeps):Promise<LocalWorkspace|Failure>{
  const workspaces=await daemonWorkspaces(deps);
  if(!Array.isArray(workspaces))return workspaces;
  const known=workspaceIds(workspaces,cwd)[0];
  if(known)return {workspaceId:known,created:false};
  const server=readPaseoLocalServerId(deps.home);
  const endpoint=server?await localPaseoEndpoint(deps,server):null;
  if(server&&endpoint)return openLocalPaseoDirectory(cwd,endpoint,server,deps);
  const projects=await listed(deps,'project');
  if(!projects)return {ok:false,failed:'not-opened',note:'Paseo의 프로젝트 목록을 읽지 못해 아무것도 바꾸지 않았습니다.'};
  if(!hasProject(projects,cwd)){
    const added=await deps.runCli(['project','create',cwd,'--json','--home',deps.home],CLI_TIMEOUT_MS).catch(()=>null);
    if(added?.code!==0)return {ok:false,failed:'unknown',note:'Paseo에 프로젝트를 추가하지 못했습니다(결과 미확인). Paseo에서 확인한 뒤 다시 시도하세요.'};
  }
  await deps.runCli(['workspace','create','--path',cwd,'--isolation','local','--no-background','--json','--home',deps.home],CLI_TIMEOUT_MS).catch(()=>null);
  // Read back rather than trusting the exit code or the printed shape.
  const after=await listed(deps,'workspace');
  const made=after?workspaceIds(after,cwd)[0]:null;
  return made?{workspaceId:made,created:true}
    :{ok:false,failed:'unknown',note:'Paseo에 프로젝트는 추가했지만 작업공간이 확인되지 않았습니다. Paseo 왼쪽 목록을 확인하세요.'};
}

async function openConversation(link:string,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOpenResult>{
  let code: number|null = null;
  try {code=await deps.open(['-b',PASEO_DESKTOP_BUNDLE,link]);} catch { /* The chat receipt still identifies what to reopen. */ }
  if(code===0)return {ok:true,kind:'conversation',link};
  const parts=/^paseo:\/\/h\/([^/]+)\/agent\/([^/]+)$/.exec(link);
  const retryChat=parts&&parsePaseoChatReceipt({serverId:parts[1],agentId:parts[2]});
  const failure=code===1?openFailed(code):openFailed(code,'Paseo의 창 열기 응답을 확인하지 못했습니다.');
  return {...failure,...(retryChat?{retryChat}:{})};
}

/** No choice given (the Team `paseo-app` member and older callers): the newest conversation, else the registered workspace. */
export async function openPaseoProject(cwd:string,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOpenResult>{
  const recent=await findRecentConversation(cwd,deps,{startStoppedDaemon:true});
  if(recent===undefined)return unverifiedRecent();
  if(recent)return openConversation(recent,deps);
  if(!deps.cli){
    const code=await deps.open(paseoLegacyOpenProjectCommand(cwd).slice(1));
    return code===0?{ok:true,kind:'legacy'}:openFailed(code);
  }
  const workspace=await ensurePaseoWorkspace(cwd,deps);
  if('ok' in workspace)return workspace;
  const code=await deps.open(['-b',PASEO_DESKTOP_BUNDLE]);
  if(code!==0)return openFailed(code,'Paseo 앱을 앞으로 가져오지 못했습니다. Paseo 앱이 설치되어 있는지 확인하세요.');
  return {ok:true,kind:'workspace',...(workspace.created===undefined?{}:{created:workspace.created}),
    note:workspace.created?'Paseo에 이 프로젝트를 추가했습니다. 바로 열려면 「새 Paseo 대화」로 첫 메시지를 보내세요.'
      :'Paseo에서 이 프로젝트의 작업공간을 확인했습니다. 바로 열려면 「새 Paseo 대화」로 첫 메시지를 보내세요.'};
}

/** 「최근 Paseo 대화 열기」: only a conversation Paseo keeps for exactly this folder. */
export async function openRecentPaseoConversation(cwd:string,deps:PaseoProjectOpenDeps,provider?:string):Promise<PaseoProjectOpenResult>{
  const link=await findRecentConversation(cwd,deps,{provider,startStoppedDaemon:true});
  if(link===undefined)return unverifiedRecent();
  return link?openConversation(link,deps):{ok:false,failed:'not-opened',note:'이 프로젝트의 Paseo 대화를 찾지 못했습니다. 새 Paseo 대화로 시작하세요.'};
}

const chatOpens=new Map<string,Promise<PaseoProjectOpenResult>>();

/** A bare MCP open resumes the selected provider, or opens a blank chat without submitting a first message. */
export async function openPaseoProjectChat(cwd:string,provider:string,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOpenResult>{
  const directory=real(cwd);
  if(!directory)return {ok:false,failed:'not-opened',note:'이 프로젝트의 로컬 폴더를 확인하지 못했습니다.'};
  const key=JSON.stringify([deps.home,directory,provider]);
  const inFlight=chatOpens.get(key);
  if(inFlight)return inFlight;
  const open=async()=>{
    const link=await findRecentConversation(directory,deps,{provider,startStoppedDaemon:true});
    if(link===undefined)return unverifiedRecent();
    return link?openConversation(link,deps):startPaseoChat(directory,provider,undefined,deps,true);
  };
  const pending=open();
  chatOpens.set(key,pending);
  try{return await pending;}finally{chatOpens.delete(key);}
}

export const PASEO_TASK_MAX=8000;
const PROVIDER_ID=/^[a-z][a-z0-9-]{0,39}$/;
export interface PaseoProjectOptions {
  recent:boolean;
  recentCheck?:'unverified';
  providers:{id:string;label:string}[];
  hermesSetup?:true;
  hermesConfigured?:true;
  providerCheck?:'unavailable'|'cli-missing'|'loading';
}

async function readPaseoProviderRows(deps:PaseoProjectOpenDeps,timeoutMs=CLI_TIMEOUT_MS){
  const result=await deps.runCli(['provider','ls','--json','--home',deps.home],timeoutMs).catch(()=>null);
  return result?.code===0?jsonArray(result.stdout):null;
}

type PaseoRecentChoice=Pick<PaseoProjectOptions,'recent'|'recentCheck'>;
async function readPaseoRecentChoice(cwd:string,deps:PaseoProjectOpenDeps):Promise<PaseoRecentChoice>{
  const link=await findRecentConversation(cwd,deps);
  return {recent:!!link,...(link===undefined?{recentCheck:'unverified' as const}:{})};
}

function paseoOptionsForProviders({recent,recentCheck}:PaseoRecentChoice,rows:Record<string,unknown>[]|null,deps:PaseoProjectOpenDeps):PaseoProjectOptions{
  const recentChoice={recent,...(recentCheck?{recentCheck}:{})};
  if(!rows)return {...recentChoice,providers:[],providerCheck:'unavailable'};
  const providers=rows.flatMap(row=>typeof row.provider==='string'&&PROVIDER_ID.test(row.provider)&&row.status==='available'
    ?[{id:row.provider,label:typeof row.label==='string'&&row.label.trim()?row.label.trim().slice(0,40):row.provider}]:[]);
  const loading=rows.some(row=>row.status==='loading');
  const hermes=rows.find(row=>row.provider==='hermes');
  const hermesOffered=hermes?.status==='available'||hermes?.status==='loading';
  const hermesEnabled=hermes?.enabled===true||hermes?.enabled==='Enabled';
  const setup=canSetUpHermes(deps)&&!hermesOffered
    ? (hermesEnabled?{hermesConfigured:true as const}:{hermesSetup:true as const}) : {};
  return {...recentChoice,providers,...(loading?{providerCheck:'loading' as const}:{}),...setup};
}

/** What the 「Paseo 앱에서 열기」 chooser can offer: a recent conversation, and the providers Paseo reports available. */
export async function paseoProjectOptions(cwd:string,deps:PaseoProjectOpenDeps,waitForProviders=false):Promise<PaseoProjectOptions>{
  const now=deps.now??Date.now;
  const recent=await readPaseoRecentChoice(cwd,deps);
  if(!deps.cli)return {...recent,providers:[],providerCheck:'cli-missing'};
  let rows=await readPaseoProviderRows(deps);
  const deadline=now()+7_000;
  for(let attempt=0;waitForProviders&&attempt<8&&rows?.some(row=>row.status==='loading')&&now()+750<deadline;attempt++){
    await deps.sleep(750);
    const refreshed=await readPaseoProviderRows(deps,Math.max(100,deadline-now()));
    if(!refreshed)break;
    rows=refreshed;
  }
  return paseoOptionsForProviders(recent,rows,deps);
}

/** The chooser starts the daemon only after the person asks it to connect; this creates no workspace or agent. */
export async function preparePaseoProjectOptions(cwd:string,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOptions|Failure>{
  if(!deps.cli)return {ok:false,failed:'not-opened',note:'이 Mac의 Paseo 앱에서 paseo 명령을 찾지 못했습니다. Paseo를 업데이트하세요.'};
  const workspaces=await daemonWorkspaces(deps,true);
  if(!Array.isArray(workspaces))return workspaces;
  return paseoProjectOptions(cwd,deps,true);
}

function canSetUpHermes(deps:PaseoProjectOpenDeps):boolean{
  return !!deps.cli&&!!deps.hermesCli&&existsSync(join(dirname(dirname(deps.cli)),'builtin-plugins','hermes-provider','paseo-plugin.json'));
}

function configObject(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Paseo 설정 형식을 확인해 주세요.');
  return value as Record<string,unknown>;
}

/** Enable only Paseo's bundled Hermes provider, after the person selects this setup action. */
export async function enablePaseoHermes(cwd:string,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOptions|Failure>{
  if(!canSetUpHermes(deps))return {ok:false,failed:'not-opened',note:'Hermes CLI와 Hermes 제공자를 포함한 Paseo 앱이 필요합니다.'};
  const workspaces=await daemonWorkspaces(deps);
  if(!Array.isArray(workspaces))return workspaces;
  const recent=await readPaseoRecentChoice(cwd,deps);
  const rows=await readPaseoProviderRows(deps);
  const current=paseoOptionsForProviders(recent,rows,deps);
  if(current.providers.some(row=>row.id==='hermes'))return current;
  if(current.hermesConfigured||rows?.some(row=>row.provider==='hermes'&&row.status==='loading'))
    return checkConfiguredPaseoHermes(recent,deps);
  const path=join(deps.home,'config.json');
  const temp=join(deps.home,`.agentstoz-hermes-${randomUUID()}.tmp`);
  try{
    const file=lstatSync(path,{throwIfNoEntry:false});
    if(file&&(!file.isFile()||file.size>1_000_000))throw new Error('Paseo 설정 파일을 확인해 주세요.');
    const previous=file?readFileSync(path,'utf8'):null;
    const config:Record<string,unknown>=previous===null?{version:1}:configObject(JSON.parse(previous));
    const agents=config.agents===undefined?{}:configObject(config.agents);
    const providers=agents.providers===undefined?{}:configObject(agents.providers);
    const hermes=providers.hermes===undefined?{}:configObject(providers.hermes);
    if(hermes.enabled!==true||hermes.command===undefined){
      providers.hermes={...hermes,enabled:true,...(hermes.command===undefined?{command:[deps.hermesCli,'acp']}:{})};
      agents.providers=providers;
      config.agents=agents;
      writeFileSync(temp,JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
      const latest=lstatSync(path,{throwIfNoEntry:false});
      if((latest&&(!latest.isFile()||latest.size>1_000_000))||(latest?readFileSync(path,'utf8'):null)!==previous)
        throw new Error('다른 창에서 Paseo 설정을 바꿨습니다. 다시 확인해 주세요.');
      renameSync(temp,path);
    }
  }catch(error){
    return {ok:false,failed:'not-opened',note:error instanceof SyntaxError?'Paseo 설정 파일을 읽을 수 없습니다.':error instanceof Error&&!('code' in error)?error.message:'Paseo 설정을 저장하지 못했습니다.'};
  }finally{try{rmSync(temp,{force:true});}catch{/* Keep the setup result. */}}
  // The file can already be saved if a previous reload failed before the daemon reported Hermes.
  const reload=await deps.runCli(['reload','--json','--home',deps.home],CLI_TIMEOUT_MS).catch(()=>null);
  return reload?.code===0?checkConfiguredPaseoHermes(recent,deps):{
    ok:false,failed:'unknown',hermesConfigured:true,
    note:'Paseo에 Hermes 설정을 저장했습니다. Paseo에서 연결을 확인한 뒤 「Hermes 다시 확인」을 누르세요.',
  };
}

async function checkConfiguredPaseoHermes(recent:PaseoRecentChoice,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOptions|Failure>{
  const now=deps.now??Date.now;
  const deadline=now()+HERMES_READINESS_TIMEOUT_MS;
  const diagnostic=['provider','diagnostic','hermes','--json','--home',deps.home];
  let firstDiagnosticAnswered=false,retriedDiagnostic=false;
  // A successful CLI exit confirms the probe answered. The daemon catalog confirms provider readiness.
  void deps.runCli(diagnostic,HERMES_READINESS_TIMEOUT_MS).then(result=>{
    firstDiagnosticAnswered=result.code===0;
  },()=>undefined);
  const maxReads=Math.ceil(HERMES_READINESS_TIMEOUT_MS/HERMES_READINESS_POLL_MS);
  for(let read=0;read<maxReads&&now()<deadline;read++){
    const remaining=deadline-now();
    if(remaining<=0)break;
    const rows=await readPaseoProviderRows(deps,Math.min(HERMES_PROVIDER_READ_TIMEOUT_MS,remaining));
    const state=rows?.find(row=>row.provider==='hermes')?.status;
    if(state==='available')return paseoOptionsForProviders(recent,rows,deps);
    const afterRead=deadline-now();
    if(afterRead<=0)break;
    // Paseo's cold ACP probe can report an initialization error; one new diagnostic can use the now-warm provider.
    if(state==='error'&&firstDiagnosticAnswered&&!retriedDiagnostic){
      retriedDiagnostic=true;
      void deps.runCli(diagnostic,afterRead).catch(()=>null);
    }
    await deps.sleep(Math.min(HERMES_READINESS_POLL_MS,afterRead));
  }
  return {ok:false,failed:'unknown',hermesConfigured:true,
    note:'Hermes의 준비 상태를 아직 확인하지 못했습니다. 잠시 후 「Hermes 다시 확인」을 누르세요. 계속 대기 중이면 Hermes의 모델 연결 상태를 확인하세요.'};
}

const unknownLaunch=(task?:string):Failure=>({ok:false,failed:'unknown',note:task===undefined
  ?'Paseo의 새 채팅을 확인하지 못했습니다. 같은 프로젝트에서 열린 채팅을 확인하세요.'
  :'Paseo 대화 시작 결과를 확인하지 못했습니다. 다시 보내기 전에 Paseo의 같은 프로젝트 대화를 확인하세요.'});

async function readLocalPaseoStatus(deps:PaseoProjectOpenDeps,timeout:number)
  :Promise<{localDaemon?:unknown;serverId?:unknown;listen?:unknown}|null>{
  if(!deps.cli)return null;
  const status=await deps.runCli(['daemon','status','--json','--home',deps.home],timeout).catch(()=>null);
  if(status?.code!==0)return null;
  try{
    const reported=JSON.parse(status.stdout);
    return typeof reported?.home==='string'&&real(reported.home)===deps.home?reported:null;
  }catch{return null;}
}

/** Resolve a loopback endpoint for this Paseo home. Older versions can omit it from status. */
async function localPaseoEndpoint(deps:PaseoProjectOpenDeps,serverId:string,timeout=CLI_TIMEOUT_MS):Promise<string|null>{
  const configured=paseoLoopbackEndpoint(deps.home);
  if(configured)return configured;
  const reported=await readLocalPaseoStatus(deps,timeout);
  return reported?.serverId===serverId?paseoLoopbackUrl(reported.listen):null;
}

/** Reserve a separate deadline for readback. A disconnected creation can remain pending in the SDK. */
async function withLocalPaseoClient<T>(
  deps:PaseoProjectOpenDeps,url:string,serverId:string,timeout:number,
  operation:(client:LocalPaseoClient,sameServer:()=>boolean)=>Promise<T>,
):Promise<T|undefined>{
  const client=deps.createLocalClient?.(url)??new DaemonClient({url,clientId:randomUUID(),
    clientType:'mcp',connectTimeoutMs:4_000,reconnect:{enabled:false}});
  let active=true,timer:ReturnType<typeof setTimeout>|undefined;
  const sameServer=()=>active&&client.getLastServerInfoMessage()?.serverId===serverId&&readPaseoLocalServerId(deps.home)===serverId;
  const connected=async()=>{await client.connect();if(sameServer())return operation(client,sameServer);};
  try{
    return await Promise.race([connected(),new Promise<undefined>(resolve=>{
      timer=setTimeout(()=>{active=false;resolve(undefined);},timeout);
    })]);
  }catch{return undefined;}
  finally{active=false;if(timer)clearTimeout(timer);void client.close().catch(()=>{});}
}

async function recentProjectKeys(
  directory:string,deps:PaseoProjectOpenDeps,client:LocalPaseoClient,current:()=>boolean,remaining:()=>number,
  readyWorkspaces?:Record<string,unknown>[],
):Promise<string[]>{
  // The chat directory uses the workspace placement key, which may differ from the stored project key.
  const timeout=remaining();
  if(timeout<=0)return [];
  const workspaces=readyWorkspaces??await listed(deps,'workspace',timeout);
  if(!current())return [];
  const ids=workspaces?.flatMap(row=>typeof row.workspaceId==='string'&&WORKSPACE_ID.test(row.workspaceId)
    &&typeof row.cwd==='string'&&real(row.cwd)===directory&&!row.background&&!row.archivingAt?[row.workspaceId]:[])??[];
  if(ids.length>4)return [];
  const matching=await Promise.all(ids.map(id=>client.findWorkspace(id)));
  if(!current())return [];
  return [...new Set(matching.flatMap(row=>matchedWorkspace(row,directory)&&row?.project?.projectKey?[row.project.projectKey]:[]))];
}

/** A partial on-disk list needs the daemon's ordering before a chat can be opened. */
async function findRecentConversation(
  cwd:string,deps:PaseoProjectOpenDeps,{provider,startStoppedDaemon}:{provider?:string;startStoppedDaemon?:true}={},
):Promise<string|null|undefined>{
  const now=deps.now??Date.now;
  const stored=storedRecentConversation(cwd,deps.home,now(),provider);
  if(!stored.indexIncomplete)return stored.link;
  const directory=real(cwd),server=readPaseoLocalServerId(deps.home);
  if(!directory||!server)return undefined;
  const current=()=>readPaseoLocalServerId(deps.home)===server&&real(cwd)===directory;
  const result=await readRecentFromDaemon(cwd,directory,server,deps,provider);
  if(!current())return undefined;
  if(result!==undefined||!startStoppedDaemon)return result;

  // Inspection leaves the app offline. An explicit open can wake a confirmed stopped local daemon once.
  const status=await readLocalPaseoStatus(deps,RECENT_HISTORY_TIMEOUT_MS);
  if(status?.localDaemon!=='stopped'||(status.serverId!==undefined&&status.serverId!==server)||!current())return undefined;
  const ready=await daemonWorkspaces(deps,true);
  if(!Array.isArray(ready)||!current())return undefined;
  const reopened=await readRecentFromDaemon(cwd,directory,server,deps,provider,ready);
  return current()?reopened:undefined;
}

async function readRecentFromDaemon(
  cwd:string,directory:string,server:string,deps:PaseoProjectOpenDeps,provider?:string,readyWorkspaces?:Record<string,unknown>[],
):Promise<string|null|undefined>{
  const now=deps.now??Date.now;
  const deadline=performance.now()+RECENT_HISTORY_TIMEOUT_MS;
  const remaining=()=>Math.max(0,Math.ceil(deadline-performance.now()));
  const endpoint=await localPaseoEndpoint(deps,server,RECENT_HISTORY_TIMEOUT_MS);
  const timeout=remaining();
  if(!endpoint||timeout<=0)return undefined;
  const result=await withLocalPaseoClient(deps,endpoint,server,timeout,async(client,current)=>{
    if(!client.fetchAgents)return undefined;
    const projectKeys:string[]=await recentProjectKeys(directory,deps,client,current,remaining,readyWorkspaces).catch(()=>[]);
    if(!current())return undefined;
    let cursor:string|undefined;
    const seen=new Set<string>();
    for(let page=0;page<RECENT_HISTORY_PAGES;page++){
      const listing=await client.fetchAgents({
        filter:{...(projectKeys.length?{projectKeys}:{}),includeArchived:false,includeBackground:false},
        sort:[{key:'updated_at',direction:'desc'}],page:{limit:100,...(cursor?{cursor}:{})},
      });
      if(!current()||real(cwd)!==directory)return undefined;
      const checkedAt=now();
      for(const {agent,project} of listing.entries){
        const age=checkedAt-Date.parse(agent.updatedAt);
        if((!projectKeys.length||projectKeys.includes(project.projectKey))&&PASEO_AGENT_ID.test(agent.id)&&!agent.internal&&!agent.background
          &&agent.archivedAt==null&&(provider===undefined||agent.provider===provider)&&real(agent.cwd)===directory
          &&age>=0&&age<YEAR_MS)return `paseo://h/${server}/agent/${agent.id}`;
      }
      if(!listing.pageInfo.hasMore)return null;
      cursor=listing.pageInfo.nextCursor??undefined;
      if(!cursor||seen.has(cursor))return undefined;
      seen.add(cursor);
    }
    return undefined;
  });
  return readPaseoLocalServerId(deps.home)===server?result:undefined;
}

/** This daemon operation reuses the active workspace for an exact directory even across clients. */
async function openLocalPaseoDirectory(cwd:string,url:string,serverId:string,deps:PaseoProjectOpenDeps):Promise<LocalWorkspace|Failure>{
  const notOpened:Failure={ok:false,failed:'not-opened',note:'이 프로젝트의 로컬 Paseo 작업공간 연결을 확인하지 못했습니다.'};
  const uncertain:Failure={ok:false,failed:'unknown',note:'Paseo에서 이 프로젝트의 작업공간을 열었는지 확인하지 못했습니다. Paseo에서 확인한 뒤 다시 시도하세요.'};
  let requested=false;
  const opened=await withLocalPaseoClient<LocalWorkspace|Failure|undefined>(deps,url,serverId,CLI_TIMEOUT_MS,async(client,current)=>{
    if(!client.openProject||!current()||real(cwd)!==cwd)return notOpened;
    requested=true;
    const result=await client.openProject(cwd);
    if(!current()||real(cwd)!==cwd)return uncertain;
    const workspaceId=matchedWorkspace(result.workspace,cwd);
    return !result.error&&workspaceId?{workspaceId,serverId}:uncertain;
  });
  if(opened)return opened;
  if(!requested)return notOpened;
  // A disconnected reply may follow a committed registration. Recover only one exact visible workspace by reading it.
  if(readPaseoLocalServerId(deps.home)!==serverId)return uncertain;
  const listedAfter=await listed(deps,'workspace');
  const ids=listedAfter?workspaceIds(listedAfter,cwd):[];
  if(ids.length!==1)return uncertain;
  const id=ids[0]!;
  const verified=await withLocalPaseoClient(deps,url,serverId,LOCAL_RECEIPT_TIMEOUT_MS,async(client,current)=>{
    const workspace=await client.findWorkspace(id);
    return current()&&real(cwd)===cwd&&matchedWorkspace(workspace,cwd)===id;
  });
  return verified?{workspaceId:id,serverId}:uncertain;
}

async function firstLocalPromptAccepted(
  client:LocalPaseoClient,agentId:string,provider:string,task:string,current:()=>boolean,
):Promise<boolean>{
  if(!client.fetchAgentTimeline)return false;
  // Paseo 0.20.3's timeline endpoint serves its projected rows with the original user and turn IDs.
  let page=await client.fetchAgentTimeline(agentId,{projection:'projected',direction:'tail',limit:40,timeout:1_500});
  const epoch=page.epoch;
  if(!epoch||page.hasNewer)return false;
  for(let read=0;read<3;read++){
    if(!current()||page.agentId!==agentId||page.projection!=='projected'||page.error||page.gap||page.staleCursor||page.epoch!==epoch)return false;
    const message=page.entries.find(entry=>entry.item.type==='user_message'&&entry.item.clientMessageId===agentId);
    // Paseo also records rejected prompts. Only an accepted foreground prompt is recorded with a turn ID.
    if(message)return message.provider===provider&&!!message.turnId&&message.item.type==='user_message'&&message.item.text===task;
    if(!page.hasOlder||page.startCursor?.epoch!==epoch||read===2)return false;
    page=await client.fetchAgentTimeline(agentId,{projection:'projected',direction:'before',cursor:page.startCursor,limit:40,timeout:1_500});
  }
  return false;
}

/** The daemon's exact workspace lookup avoids Paseo 0.20.3's CLI text search by workspace ID. */
async function createLocalPaseoConversation(
  url:string,serverId:string,workspaceId:string,cwd:string,provider:string,task:string|undefined,deps:PaseoProjectOpenDeps,
):Promise<LocalPaseoLaunch|Failure>{
  const notSent:Failure={ok:false,failed:'not-opened',note:'이 프로젝트의 로컬 Paseo 작업공간 연결을 확인하지 못했습니다.'};
  const expectedDirectory=real(cwd);
  if(!expectedDirectory)return notSent;
  const agentId=randomUUID();
  const matchesAgent=(agent:LocalPaseoAgent|undefined)=>!!agent&&agent.id===agentId&&agent.workspaceId===workspaceId
    &&agent.provider===provider&&real(cwd)===expectedDirectory&&real(agent.cwd)===expectedDirectory&&!agent.internal&&!agent.background&&!agent.archivedAt;
  const matchesWorkspace=async(client:LocalPaseoClient,current:()=>boolean)=>{
    const workspace=await client.findWorkspace(workspaceId);
    return current()&&matchedWorkspace(workspace,expectedDirectory)===workspaceId&&real(cwd)===expectedDirectory;
  };
  let requested=false,tracksPrompt=false,promptStarted=false;
  const launch=await withLocalPaseoClient<LocalPaseoLaunch|Failure|undefined>(deps,url,serverId,RUN_TIMEOUT_MS,async(client,current)=>{
    if(!await matchesWorkspace(client,current)||!current())return notSent;
    tracksPrompt=task!==undefined&&client.getLastServerInfoMessage()?.features?.creationLifecycle===true;
    requested=true;
    const agent=await client.createAgent({agentId,idempotencyKey:agentId,workspaceId,cwd:expectedDirectory,provider,
      ...(task===undefined?{}:{clientMessageId:agentId,initialPrompt:task}),
      ...(tracksPrompt?{onEvent:snapshot=>{
        if(current()&&snapshot.kind==='agent'&&snapshot.idempotencyKey===agentId&&snapshot.phase==='prompt_started'
          &&matchesAgent(snapshot.agent))promptStarted=true;
      }}:{})});
    if(!current())return;
    if(!matchesAgent(agent))return unknownLaunch(task);
    if(!tracksPrompt||promptStarted)return {agentId};
    // The daemon can confirm the agent's creation even when its initial prompt failed.
  });
  if(launch)return launch;
  if(!requested)return notSent;
  if(task!==undefined&&!tracksPrompt)return unknownLaunch(task);
  // Reconnect for reads only. A lost reply must never run a second create or send.
  const recovered=await withLocalPaseoClient<LocalPaseoLaunch|undefined>(deps,url,serverId,LOCAL_RECEIPT_TIMEOUT_MS,async(client,current)=>{
    if(!client.fetchAgent||!await matchesWorkspace(client,current))return;
    const found=await client.fetchAgent({agentId,timeout:1_500});
    if(!current()||!matchesAgent(found?.agent))return;
    if(task===undefined)return {agentId};
    const accepted=promptStarted||await firstLocalPromptAccepted(client,agentId,provider,task,current).catch(()=>false);
    if(!current()||real(cwd)!==expectedDirectory)return;
    return {agentId,...(accepted?{}:{taskNote:'Paseo에 대화 열기를 요청했습니다. 첫 메시지 접수는 같은 대화에서 확인하세요.'})};
  });
  return recovered??unknownLaunch(task);
}

/** Open the exact chat named by an earlier receipt. This route only reads and opens. */
export async function reopenPaseoChat(cwd:string,receipt:unknown,deps:PaseoProjectOpenDeps):Promise<PaseoProjectOpenResult>{
  const missing:Failure={ok:false,failed:'not-opened',note:'이 프로젝트에서 같은 Paseo 대화를 확인하지 못했습니다.'};
  const target=parsePaseoChatReceipt(receipt),directory=real(cwd);
  if(!target||!directory||readPaseoLocalServerId(deps.home)!==target.serverId)return missing;
  const {serverId,agentId}=target;
  const endpoint=await localPaseoEndpoint(deps,serverId,LOCAL_RECEIPT_TIMEOUT_MS);
  if(!endpoint)return missing;
  const belongs=await withLocalPaseoClient(deps,endpoint,serverId,LOCAL_RECEIPT_TIMEOUT_MS,async(client,current)=>{
    const found=await client.fetchAgent?.({agentId,timeout:1_500});
    const agent=found?.agent;
    if(!current()||!agent||agent.id!==agentId||!agent.workspaceId||!WORKSPACE_ID.test(agent.workspaceId)
      ||agent.internal||agent.background||agent.archivedAt||real(agent.cwd)!==directory)return false;
    const workspace=await client.findWorkspace(agent.workspaceId);
    return current()&&real(cwd)===directory&&matchedWorkspace(workspace,directory)===agent.workspaceId;
  });
  if(!belongs||real(cwd)!==directory||readPaseoLocalServerId(deps.home)!==serverId)return missing;
  return openConversation(`paseo://h/${serverId}/agent/${agentId}`,deps);
}

/** Starts the person's first message in the exact local workspace and opens the resulting native chat. */
export async function startPaseoConversation(cwd:string,input:{provider:string;task:string},deps:PaseoProjectOpenDeps,options?:{verifyProvider?:boolean}):Promise<PaseoProjectOpenResult>{
  const task=input.task.trim();
  if(!task||task.length>PASEO_TASK_MAX)return {ok:false,failed:'not-opened',note:'첫 메시지를 확인하세요.'};
  return startPaseoChat(cwd,input.provider,task,deps,options?.verifyProvider===true);
}

async function startPaseoChat(cwd:string,provider:string,task:string|undefined,deps:PaseoProjectOpenDeps,verifyProvider:boolean):Promise<PaseoProjectOpenResult>{
  if(!PROVIDER_ID.test(provider))return {ok:false,failed:'not-opened',note:'Paseo AI를 확인하세요.'};
  if(!deps.cli)return {ok:false,failed:'not-opened',note:'이 Mac의 Paseo 앱에서 paseo 명령을 찾지 못했습니다. Paseo를 업데이트하세요.'};
  if(verifyProvider){
    const ready=await daemonWorkspaces(deps);
    if(!Array.isArray(ready))return ready;
    const {providers,providerCheck}=await paseoProjectOptions(cwd,deps,true);
    if(providerCheck&&!providers.some(row=>row.id===provider))
      return {ok:false,failed:'not-opened',note:'Paseo에서 선택한 AI의 연결을 아직 확인하지 못했습니다. Paseo에서 상태를 확인한 뒤 다시 시도하세요.'};
    if(!providers.some(row=>row.id===provider))
      return {ok:false,failed:'not-opened',note:'Paseo에서 선택한 AI를 실행할 수 없습니다. Paseo의 제공자 설정을 확인하세요.'};
  }
  // Only the loopback daemon can make a blank chat. Check it before registering a folder for that path.
  const blankUnsupported:Failure={ok:false,failed:'not-opened',note:'로컬 Paseo 연결을 확인하지 못해 빈 채팅을 열 수 없습니다. Paseo 앱의 연결을 확인하세요.'};
  const blankServer=task===undefined?readPaseoLocalServerId(deps.home):null;
  const blankEndpoint=blankServer?await localPaseoEndpoint(deps,blankServer):null;
  if(task===undefined&&!blankEndpoint)return blankUnsupported;
  const workspace=await ensurePaseoWorkspace(cwd,deps);
  if('ok' in workspace)return workspace;
  const server=readPaseoLocalServerId(deps.home);
  if(!server||(workspace.serverId&&workspace.serverId!==server)||(blankServer&&server!==blankServer))
    return task===undefined?blankUnsupported:{ok:false,failed:'not-opened',note:'확인한 로컬 Paseo 서버에 연결할 수 없어 메시지를 보내지 않았습니다.'};
  const endpoint=blankEndpoint??await localPaseoEndpoint(deps,server);
  let agentId:string,taskNote:string|undefined;
  if(endpoint){
    const started=await createLocalPaseoConversation(endpoint,server,workspace.workspaceId,cwd,provider,task,deps);
    if('ok' in started)return started;
    ({agentId,taskNote}=started);
  }else{
    if(task===undefined)return blankUnsupported;
    const started=await deps.runCli(['run','--no-wait','-q','--provider',provider,'--workspace',workspace.workspaceId,'--cwd',cwd,
      '--home',deps.home,'--',task],RUN_TIMEOUT_MS).catch(()=>null);
    agentId=started?.code===0?started.stdout.trim():'';
    if(!PASEO_AGENT_ID.test(agentId))return unknownLaunch(task);
  }
  if(readPaseoLocalServerId(deps.home)!==server)return unknownLaunch(task);
  const opened=await openConversation(`paseo://h/${server}/agent/${agentId}`,deps);
  if(opened.ok)return taskNote&&opened.kind==='conversation'?{...opened,taskNote}:opened;
  return {ok:false,failed:'unknown',retryChat:{serverId:server,agentId},note:task===undefined
    ?'Paseo에서 채팅을 만들었지만 창 열기를 확인하지 못했습니다. 같은 채팅을 다시 열 수 있습니다.'
    :taskNote?'Paseo 대화는 찾았습니다. 창 열기와 첫 메시지 접수를 확인하지 못했습니다.'
      :'Paseo 대화는 시작됐습니다. 창 열기를 확인하지 못했습니다.'};
}
