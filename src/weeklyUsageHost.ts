import {closeSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readlinkSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {WorkroomPushChoice} from './workroomPush';
import {withOwnedPortalFileLock} from './portalFileLock';
import {RELEASED_WEEKLY_USAGE_HOOK_SHA256,WEEKLY_USAGE_HOOK} from './weeklyUsageHook';
import {readLocalMetadataFile} from './localMetadataFile';
import {normalizeWeeklyUsageItems,normalizeWeeklyUsageRequest,weeklyBuckets,type WeeklyUsage,type WeeklyUsageRequest} from './weeklyUsage';
import {AGY_KEYCHAIN_FILE} from './cliAccountAgy';
import {assertWeeklyWorkAllowed, emptyWeeklyStopSettings, normalizeWeeklyStopSettings, weeklyStopDecision,
  type WeeklyStopSettings, type WeeklyStopContext, type WeeklyStopDecision, type WeeklyWorkStop} from './weeklyWorkStop';
import {MAC_DEVELOPER_TOOLS_MISSING_MESSAGE} from './macDeveloperToolsGuard';
import type {ClaudeUsageReading} from './claudeUsageReport';
type Provider='claude'|'agy';
export async function readWeeklyUsageRequest(request:Request):Promise<WeeklyUsageRequest>{
 const reader=request.body?.getReader();let size=0;const parts:Uint8Array[]=[];let timer:ReturnType<typeof setTimeout>|undefined;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{void reader?.cancel().catch(()=>{});reject(Error('사용량 요청 수신 시간이 초과됐습니다.'));},2000);});
 try{if(reader)while(true){const part=await Promise.race([reader.read(),deadline]);if(part.done)break;size+=part.value.byteLength;if(size>1024){void reader.cancel();throw Error('사용량 요청이 너무 큽니다.');}parts.push(part.value);}
  return normalizeWeeklyUsageRequest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))));
 }finally{if(timer)clearTimeout(timer);reader?.releaseLock();}
}
const quote=(s:string)=>`'${s.replaceAll("'","'\\''")}'`;
function safeDir(path:string,privateDir=false){
 const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||process.platform!=='win32'&&(s.uid!==process.getuid?.()||s.mode&(privateDir?0o077:0o022)))throw Error('사용량 연결 폴더의 안전성을 확인하지 못했습니다.');
}
function read(path:string):string|null {
 let s;try{s=lstatSync(path);}catch(e:any){if(e.code==='ENOENT')return null;throw e;}
 safeDir(dirname(path));
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>65536||process.platform!=='win32'&&(s.uid!==process.getuid?.()||s.mode&0o022))throw Error('사용량 연결 설정이 안전한 일반 파일이 아닙니다.');
 const text=readLocalMetadataFile(path,65536);if(text===null)throw Error('사용량 연결 설정을 안전하게 읽지 못했습니다.');return text;
}
function atomic(path:string,text:string){
 const temp=path+'.'+randomUUID()+'.tmp';
 try{const fd=openSync(temp,'wx',0o600);try{writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,path);}finally{if(existsSync(temp))unlinkSync(temp);}
}
function agyKeychainEpoch(home:string,managed:boolean):string{
 const link=join(home,'Library','Keychains','login.keychain-db');
 if(managed&&readlinkSync(link)!==AGY_KEYCHAIN_FILE)throw Error('Antigravity 계정 키체인이 변경되었습니다.');
 const item=lstatSync(realpathSync(link),{bigint:true});
 if(!item.isFile()||item.uid!==BigInt(process.getuid!())||(item.mode&0o022n)!==0n)throw Error('Antigravity 계정 키체인을 확인하지 못했습니다.');
 return [item.dev,item.ino,item.mtimeNs/1_000_000n,item.ctimeNs/1_000_000n,item.size].join(':');
}
export class WeeklyUsageHost implements WeeklyWorkStop {
 readonly root:string;
 #statusFlight:Promise<WeeklyUsage[]>|null=null;
 #stopSnapshot:{items:WeeklyUsage[];at:number}|null=null;
 constructor(private readonly deps:{appDataDir:string;home:string;
  /**
   * The python3 the status line runs. A function is asked each time: on a Mac without Apple developer tools it answers
   * null instead of the /usr/bin/python3 stub (an installer window on every refresh), and starts answering once they
   * are installed (src/macDeveloperToolsGuard.ts).
   */
  python:string|null|(()=>string|null);
  /** Why `python` is null on this Mac: the developer tools are missing. Only changes the refusal sentence. */
  developerToolsMissing?:()=>boolean;available:(provider:Provider)=>boolean;codex:()=>Promise<{rateLimits:unknown;checkedAt?:string;source?:string}>;
  /** 「휴대폰 알림」 (src/weeklyUsagePushHost.ts): every reading goes to it; absent where AgentsToZ Screen cannot exist. */
  alerts?:{observe(items:WeeklyUsage[]):Promise<unknown>;perform(request:Extract<WeeklyUsageRequest,{operation:'alerts'}>):Promise<unknown>};
  /** 「워크룸 알림」 (src/workroomPushHost.ts): only the switch lives on this route; absent where AgentsToZ Screen cannot exist. */
  workroomAlerts?:{perform(request:{enabled?:boolean;kinds?:WorkroomPushChoice[];quiet?:{start:number;end:number}|null}):Promise<unknown>};
  /** This Mac's own banner (src/deviceNotifyBannerHost.ts); absent where there is none (Windows). */
  banner?:{status():{available:boolean};show(event:import('./deviceNotifyBanner').DeviceBannerEvent,input:{label?:string;exact?:boolean}):Promise<{shown:boolean;reason?:string}>};
  /** This Mac app's host for 「AI가 답을 기다릴 때」 (src/deviceNotifyMacHost.ts); absent where there is none (Windows). */
  macNotices?:{sync(settings:import('./deviceNotify').DeviceNotifySettings):unknown;take(request:{boot?:string;after?:number;waitMs?:number}):Promise<unknown>};
  /** Grok Bot's own reading (src/grokBotWeeklyUsage.ts), or null when Grok Bot is not on this Mac — then there is no Grok row. */
  grok?:()=>WeeklyUsage|null;
  /** This Mac login's last Claude `/usage` reading (src/claudeUsageReport.ts), asked only when the status-line hook has no figure. Never waits. */
  claudeReport?:()=>ClaudeUsageReading|null}){this.root=join(deps.appDataDir,'weekly-usage');}
 private settings(provider:Provider){return provider==='claude'?join(this.deps.home,'.claude','settings.json'):join(this.deps.home,'.gemini','antigravity-cli','settings.json');}
 private python(){const python=this.deps.python;return typeof python==='function'?python():python;}
 private command(provider:Provider,managedHome?:string){return `${quote(this.python()??'python3')} -I ${quote(join(this.root,'statusline-v1.py'))} ${provider} ${quote(this.root)}${managedHome?' '+quote(managedHome):''}`;}
 private previous(provider:Provider,path=join(this.root,provider+'-previous.json')){
  if(!existsSync(this.root))return null;safeDir(this.root,true);const v=JSON.parse(read(path)??'null');
  return v?.version===1&&Object.hasOwn(v,'statusLine')&&(v.statusLine===null||typeof v.statusLine==='object'&&!Array.isArray(v.statusLine))?v:null;
 }
 private owns(provider:Provider,command:unknown,previous:any,managedHome?:string){return typeof command==='string'&&(command===this.command(provider,managedHome)||command===previous?.installedCommand);}
 private canConnect(provider:Provider){return process.platform!=='win32'&&!!this.python()&&this.deps.available(provider);}
 private local(provider:Provider):WeeklyUsage {
  let connected=false,buckets:WeeklyUsage['buckets']=[],checkedAt:string|null=null;
  try{const config=JSON.parse(read(this.settings(provider))??'{}');const previous=this.previous(provider);connected=!!previous&&this.owns(provider,config.statusLine?.command,previous);if(connected){safeDir(this.root,true);const v=JSON.parse(read(join(this.root,provider+'.json'))??'null');
   if(v?.version===1&&v.provider===provider&&typeof v.checkedAt==='string'&&Number.isFinite(Date.parse(v.checkedAt))&&Array.isArray(v.buckets)){
    buckets=v.buckets.slice(0,8).filter((b:any)=>b&&['주간','Gemini','Claude/GPT','추가 한도'].includes(b.label)&&typeof b.remainingPercent==='number'&&Number.isFinite(b.remainingPercent)&&b.remainingPercent>=0&&b.remainingPercent<=100&&(b.resetsAt===null||typeof b.resetsAt==='number'&&Number.isFinite(b.resetsAt))).map((b:any)=>({label:b.label,remainingPercent:b.remainingPercent,resetsAt:b.resetsAt}));checkedAt=v.checkedAt;
   }
  }}catch{/* A missing/unsafe snapshot is unknown, never 0 or 100. */}
  return {provider,buckets,checkedAt,source:buckets.length?'statusline':'unavailable',connected,canConnect:this.canConnect(provider)};
 }
 agyAccountStatus(home:string,managed:boolean,now=Date.now()):WeeklyUsage{
  const row:WeeklyUsage={provider:'agy',buckets:[],checkedAt:null,source:'unavailable',connected:false,canConnect:process.platform==='darwin'&&this.canConnect('agy')};
  try{
   const canonical=realpathSync(home),settings=managed?this.agyManagedSettings(canonical):this.settings('agy'),dir=dirname(settings);
   const config=JSON.parse(read(settings)??'{}');
   const previous=this.previous('agy',managed?join(dir,'.agentstoz-weekly-previous.json'):undefined);
   row.connected=!!previous&&config.statusLine?.enabled!==false&&this.owns('agy',config.statusLine?.command,previous,managed?canonical:undefined);
   if(!row.connected||read(join(this.root,'statusline-v1.py'))!==WEEKLY_USAGE_HOOK)return row;
   const epoch=agyKeychainEpoch(canonical,managed);
   const path=managed?join(dir,'.agentstoz-weekly-usage.json'):join(this.root,'agy-account.json');
   const info=lstatSync(path);
   if(!info.isFile()||info.nlink!==1||info.mode&0o077||info.size>4096)return row;
   const snapshot=JSON.parse(read(path)??'null'),at=Date.parse(snapshot?.checkedAt);
   if(snapshot?.version!==1||snapshot.home!==canonical||snapshot.epoch!==epoch||agyKeychainEpoch(canonical,managed)!==epoch||
     !Number.isFinite(at)||at>now+60_000||now-at>7*24*3600_000||at<(previous.connectedAt??0))return row;
   row.buckets=(normalizeWeeklyUsageItems([{provider:'agy',buckets:snapshot.buckets}])[0]?.buckets??[])
    .filter(bucket=>bucket.resetsAt===null||bucket.resetsAt*1000>now);
   if(row.buckets.length){row.checkedAt=new Date(at).toISOString();row.source='statusline';}
  }catch{/* Unreadable, changed or stale login evidence never supplies a figure. */}
  return row;
 }
 private agyManagedSettings(home:string,create=false){
  safeDir(home,true);
  const gemini=join(home,'.gemini'),dir=join(gemini,'antigravity-cli');
  for(const folder of [gemini,dir]){
   if(create)try{mkdirSync(folder,{mode:0o700});}catch(error:any){if(error.code!=='EEXIST')throw error;}
   safeDir(folder);
  }
  return join(dir,'settings.json');
 }
 async configureAgyAccount(home:string,enabled:boolean,authorized:()=>boolean=()=>true){
  if(process.platform!=='darwin')throw Error('Antigravity 계정별 사용량 연결은 macOS에서 지원합니다.');
  if(!authorized())throw Error('등록된 Antigravity 계정을 선택하세요.');
  const canonical=realpathSync(home),path=this.agyManagedSettings(canonical,enabled);
  return this.#configure(enabled?'connect':'disconnect','agy',path,canonical,authorized);
 }
 /** The global opt-in and this session's actual settings must still point to our unmodified hook. Host-only. */
 workroomCaptureConnected(configDirectory:string):boolean {
  try{
   if(!isAbsolute(configDirectory)||!this.local('claude').connected||read(join(this.root,'statusline-v1.py'))!==WEEKLY_USAGE_HOOK)return false;
   safeDir(configDirectory);
   const path=join(configDirectory,'settings.json'),host=this.settings('claude'),entry=lstatSync(path);
   const hostSettings=JSON.parse(read(host)??'{}');if(hostSettings.statusLine?.enabled===false)return false;
   // Shared account settings are allowed only when the link resolves to the exact safe original settings file.
   const source=entry.isSymbolicLink()?(realpathSync(path)===realpathSync(host)?host:null):path;
   if(!source)return false;
   const settings=JSON.parse(read(source)??'{}');return settings.statusLine?.enabled!==false&&this.owns('claude',settings.statusLine?.command,this.previous('claude'));
  }catch{return false;}
 }
 #hookChecked=false;
 /** An unmodified older app copy of the hook is replaced in place: same path, so the CLI setting is untouched. A file
  *  the app did not write (any other hash) is left alone; the next 「사용량 연결」 rewrites it. Once per process. */
 upgradeHook(){
  if(this.#hookChecked)return;
  try{
   const path=join(this.root,'statusline-v1.py');
   if(existsSync(this.root)){safeDir(this.root,true);const text=read(path);
    if(text!==null&&text!==WEEKLY_USAGE_HOOK&&RELEASED_WEEKLY_USAGE_HOOK_SHA256.includes(createHash('sha256').update(text,'utf8').digest('hex')))atomic(path,WEEKLY_USAGE_HOOK);}
   this.#hookChecked=true;
  }catch{/* Unsafe or unreadable: keep the installed hook. */}
 }
 async #readStatus():Promise<WeeklyUsage[]>{
  this.upgradeHook();
  const codex:WeeklyUsage={provider:'codex',buckets:[],checkedAt:null,source:'unavailable',connected:true,canConnect:false};
  try{const v=await this.deps.codex();codex.buckets=weeklyBuckets('codex',v.rateLimits);codex.checkedAt=v.checkedAt??null;codex.source=v.source==='session-log'?'statusline':'live';}catch{/* Provider is offline or not signed in. */}
  let grok:WeeklyUsage|null=null;try{grok=this.deps.grok?.()??null;}catch{/* An unreadable Grok Bot cache is no row, never a failed answer. */}
  const claude=this.local('claude');
  // A Claude without our hook (its own status line, or a hook that has not written yet) still has its CLI's /usage report.
  if(!claude.buckets.length)try{const report=this.deps.claudeReport?.();if(report){claude.buckets=[report.weekly];claude.checkedAt=report.checkedAt;claude.source='live';}}catch{/* No figure, never a failed answer. */}
  const items=[claude,codex,this.local('agy'),...(grok?[grok]:[])];
  // Nothing waits on it: the alert state is stored and handed over in its own queue, and a failure there is not this answer's.
  void this.deps.alerts?.observe(items).catch(()=>{});
  return items;
 }
 status():Promise<WeeklyUsage[]>{
  if(this.#statusFlight)return this.#statusFlight;
  this.#statusFlight=this.#readStatus().then(items=>{this.#stopSnapshot={items,at:Date.now()};return items;}).finally(()=>{this.#statusFlight=null;});
  return this.#statusFlight;
 }
 stopSettings():WeeklyStopSettings {
  if(!existsSync(this.root))return emptyWeeklyStopSettings();
  safeDir(this.root,true);
  const value=read(join(this.root,'work-stop-v1.json'));
  return value===null?emptyWeeklyStopSettings():normalizeWeeklyStopSettings(JSON.parse(value));
 }
 async #saveStop(request:Extract<WeeklyUsageRequest,{operation:'set-stop'}>){
  if(!existsSync(this.root))mkdirSync(this.root,{mode:0o700});safeDir(this.root,true);
  return withOwnedPortalFileLock(join(this.root,'work-stop-v1.lock'),async()=>{
   const current=this.stopSettings();
   if(current.revision!==request.expectedRevision)throw Error('다른 창에서 중단 기준이 변경되었습니다. 새로고침 후 비교하세요. 작성한 값은 유지됩니다.');
   const settings=normalizeWeeklyStopSettings({...current,revision:randomUUID(),rules:{...current.rules,[request.provider]:request.rule}});
   atomic(join(this.root,'work-stop-v1.json'),JSON.stringify(settings)+'\n');
   return {stopSettings:settings};
  },{attempts:3,retryMs:50,label:'weekly work stop'});
 }
 async evaluate(context:WeeklyStopContext):Promise<WeeklyStopDecision>{
  const initial=weeklyStopDecision(this.stopSettings(),context,[]);
  if(initial.state==='off'||initial.state==='excluded')return initial;
  if(!this.#stopSnapshot||Date.now()-this.#stopSnapshot.at>=5_000)await this.status();
  // Re-read after the quota await: another window may have changed the policy.
  return weeklyStopDecision(this.stopSettings(),context,this.#stopSnapshot?.items??[]);
 }
 async prepare(context:WeeklyStopContext):Promise<()=>void>{
  assertWeeklyWorkAllowed(await this.evaluate(context));
  // Synchronous final fence also covers policy changes during launch prep or paste settling.
  return ()=>assertWeeklyWorkAllowed(weeklyStopDecision(this.stopSettings(),context,this.#stopSnapshot?.items??[]));
 }
 async perform(request:WeeklyUsageRequest){
  if(request.operation==='status')return {items:await this.status(),stopSettings:this.stopSettings()};
  if(request.operation==='alerts'){if(!this.deps.alerts)throw Error('이 기기에서는 휴대폰 알림을 쓸 수 없습니다.');return this.deps.alerts.perform(request);}
  if(request.operation==='workroom-alerts'){if(!this.deps.workroomAlerts)throw Error('이 기기에서는 워크룸 알림을 쓸 수 없습니다.');return this.deps.workroomAlerts.perform('quiet' in request?{quiet:request.quiet}:'kinds' in request?{kinds:request.kinds}:request.enabled===undefined?{}:{enabled:request.enabled});}
  if(request.operation==='device-banner'){if(!this.deps.banner)throw Error('이 기기에서는 Mac 배너를 쓸 수 없습니다.');return {banner:request.event?await this.deps.banner.show(request.event,{label:request.label,exact:request.exact}):this.deps.banner.status()};}
  if(request.operation==='device-notify'||request.operation==='device-notices'){
   if(!this.deps.macNotices)throw Error('이 기기에서는 앱이 Mac 알림을 보낼 수 없습니다.');
   if(request.operation==='device-notify')return this.deps.macNotices.sync(request.settings);
   const {operation:_operation,...take}=request;return this.deps.macNotices.take(take);
  }
  if(request.operation==='set-stop')return this.#saveStop(request);
  return this.#configure(request.operation,request.provider,this.settings(request.provider));
 }
 async #configure(operation:'connect'|'disconnect',provider:Provider,path:string,managedHome?:string,authorized:()=>boolean=()=>true){
  if(operation==='connect'&&!this.canConnect(provider))throw Error(this.deps.developerToolsMissing?.()?MAC_DEVELOPER_TOOLS_MISSING_MESSAGE:'이 기기의 CLI와 Python 연결을 확인하지 못했습니다.');
  const dir=dirname(path),backup=managedHome?join(dir,'.agentstoz-weekly-previous.json'):join(this.root,provider+'-previous.json');
  safeDir(dir);
  return withOwnedPortalFileLock(path+'.agentstoz-usage.lock',async()=>{
   if(!authorized())throw Error('등록된 Antigravity 계정을 선택하세요.');
   const before=read(path),config=JSON.parse(before??'{}');
   if(!config||typeof config!=='object'||Array.isArray(config)||config.statusLine&&(typeof config.statusLine!=='object'||Array.isArray(config.statusLine)))throw Error('기존 CLI 상태줄 설정을 확인하지 못했습니다.');
   const previous=this.previous(provider,backup),own=this.owns(provider,config.statusLine?.command,previous,managedHome);
   if(operation==='connect'){
    if(!existsSync(this.root))mkdirSync(this.root,{mode:0o700});safeDir(this.root,true);
    if(own&&!previous)throw Error('원래 상태줄을 복원할 자료가 없습니다. 기존 설정을 유지합니다.');
    if(!own&&typeof config.statusLine?.command==='string'&&config.statusLine.command.includes(join(this.root,'statusline-v1.py')))throw Error('현재 상태줄이 기존 사용량 연결을 참조하고 있습니다. 설정을 먼저 확인하세요.');
    atomic(join(this.root,'statusline-v1.py'),WEEKLY_USAGE_HOOK);
    const command=this.command(provider,managedHome);
    atomic(backup,JSON.stringify({version:1,statusLine:own?previous.statusLine:config.statusLine??null,installedCommand:command,
      ...(provider==='agy'?{connectedAt:own?previous.connectedAt??0:Date.now()}:{})}));
    config.statusLine={...config.statusLine,type:'command',command,...(provider==='agy'?{enabled:true,...(!config.statusLine?.command||config.statusLine.enabled===false?{stack_with_default:true}:{})}:{})};
   }else{
    if(!own)return {connected:false}; // An external edit is never overwritten.
    safeDir(this.root,true);if(!previous)throw Error('원래 상태줄 설정을 복원할 자료가 없습니다.');
    if(previous.statusLine===null)delete config.statusLine;else config.statusLine=previous.statusLine;
   }
   if(read(path)!==before)throw Error('CLI 설정이 변경됐습니다. 다시 확인해 주세요.');
   atomic(path,JSON.stringify(config,null,2)+'\n');return {connected:operation==='connect'};
  },{attempts:3,retryMs:50,label:'weekly usage settings'});
 }
}
