import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync,openSync,readSync,closeSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {IosAutomationError} from './iosAutomationContract';

export {IosAutomationError};

/**
 * iPhone UI 자동화 유지 (WebDriverAgent keep-alive).
 *
 * iOS asks for the iPhone passcode, on the iPhone, every time an XCTest runner turns UI automation on.
 * There is no Mac-side way around it. What does work is to start WebDriverAgent (WDA) once and keep that
 * runner alive: every later Appium session passes `appium:webDriverAgentUrl` and reuses it, so the passcode
 * is not asked again.
 *
 * Measured on 3호 (Xcode 26, iPhone 17 Pro iOS 26.6, 2026-11-23):
 * - `devicectl device process launch` of the runner crashes (no testmanagerd session). Only
 *   `xcodebuild test-without-building -xctestrun … -destination id=<udid>` starts it.
 * - `Running tests...` appears once the runner launched; WDA then prints
 *   `ServerURLHere->http://<ip>:<port><-ServerURLHere` after the person enters the passcode. Without the passcode
 *   xcodebuild ends ~60 s later with "Timed out while enabling automation mode".
 * - The port comes from the xctestrun's USE_PORT (8107 on that build, not WDA's default 8100). Never assume it.
 * - iOS 17+ needs no usbmux forwarder: `devicectl list devices` carries the CoreDevice tunnel address
 *   (connectionProperties.tunnelIPAddress), and `http://[<tunnel>]:<port>/status` answers directly.
 *
 * Survival is the point: if the sidecar killed WDA on shutdown or app update, the passcode would be asked again.
 * So xcodebuild runs detached in its own session/process group, writes to a log file (never a pipe to the
 * sidecar, which would break when the sidecar exits), and its pid/start time/udid/xctestrun/log path are kept
 * in `<appData>/ios-automation/state.json`. The sidecar shutdown path deliberately does NOT stop it. A new
 * sidecar re-adopts it on status: the pid must be alive, be an `xcodebuild test-without-building` for the same
 * udid and our own derived-data folder, lead its own process group, and have the recorded start time (pid
 * reuse fails that). Only a process that passes that check is ever signalled.
 *
 * Nothing restarts WDA by itself: a restart needs the passcode again, so it is always the person's choice.
 */

export type IosAutomationPhase='idle'|'starting'|'awaiting-passcode'|'running'|'passcode-timeout'|'failed';
export const IOS_AUTOMATION_PHASE_LABEL:Record<IosAutomationPhase,string>={
  idle:'대기',starting:'시작 중','awaiting-passcode':'iPhone에서 UI 자동화 승인 대기',running:'실행 중',
  'passcode-timeout':'UI 자동화 승인 시간 초과',failed:'실패',
};

export interface IosDevice{udid:string;name:string;model:string;deviceType:string;osVersion:string;connected:boolean;tunnelAddress:string|null}
export interface WdaProfile{name:string|null;team:string|null;expiresAt:string|null;allDevices:boolean;devices:string[]}
export interface WdaBuild{id:string;xctestrun:string;runnerApp:string;bundleId:string|null;port:number;profile:WdaProfile|null;modifiedAt:number}
export interface IosProcessInfo{pid:number;pgid:number;startedAt:string;command:string}
export interface IosAutomationRecord{version:1;pid:number;startedAt:string;udid:string;buildId:string;xctestrun:string;derivedDataPath:string;logPath:string;port:number;launchedAt:string;serverPort?:number}

export interface IosAutomationEffects{
  listDevices():Promise<IosDevice[]>;
  /** True only when CoreDevice explicitly requires the person to unlock this connected device. */
  requiresDeviceUnlock?(udid:string):Promise<boolean>;
  /** Bounded search for WDA xctestrun files under these roots (plus the effect's own default locations). */
  findXctestruns(roots:readonly string[]):Promise<string[]>;
  /** The xctestrun plist as JSON. */
  readXctestrun(path:string):Promise<unknown>;
  /** The runner's embedded.mobileprovision decoded to plist XML, or null. */
  readProvisioningProfile(runnerApp:string):Promise<string|null>;
  spawnXcodebuild(args:string[],logPath:string,cwd:string):Promise<number>;
  processInfo(pid:number):Promise<IosProcessInfo|null>;
  /** Every running `xcodebuild test-without-building`, ours or not. */
  listXcodebuildTests():Promise<IosProcessInfo[]>;
  /** The working folder of a running process (a relative `-xctestrun` is resolved against it), or null. */
  processCwd(pid:number):Promise<string|null>;
  signalGroup(pgid:number,signal:'SIGTERM'|'SIGKILL'):void;
  /** GET <url>/status answered like WDA. */
  probe(url:string):Promise<boolean>;
  now():number;
  sleep(ms:number):Promise<void>;
}

// ---------- pure parsing ----------

/** The path after `-xctestrun` in a `ps` command line; paths with spaces are not split by `ps`, so stop at ` -` . */
export function xctestrunArgument(command:string):string|null{
  const m=/(?:^|\s)-xctestrun\s+(.+?\.xctestrun)(?=\s+-|\s*$)/.exec(command);
  return m?m[1]!:null;
}

export interface XcodebuildLogFacts{launched:boolean;serverPort:number|null;automationTimeout:boolean;failure:string|null}
export function parseXcodebuildLog(text:string):XcodebuildLogFacts{
  const server=/ServerURLHere->https?:\/\/[^<\s]*?:(\d{2,5})\/?<-ServerURLHere/.exec(text);
  const port=server?Number(server[1]):null;
  const automationTimeout=/Timed out while enabling automation mode/i.test(text);
  let failure:string|null=null;
  const failed=/Testing failed:\s*\n([\s\S]{0,2000})/.exec(text);
  if(failed){
    const line=failed[1]!.split('\n').map(row=>row.trim()).find(row=>row.length>0)??'';
    failure=line.replace(/\s+/g,' ').slice(0,240)||'Testing failed';
  }else{
    const error=/^\s*(?:xcodebuild: error:|error:)\s*(.+)$/m.exec(text);
    if(error)failure=error[1]!.trim().slice(0,240);
  }
  // Recent Xcode versions prefix this line with the runner process and log category.
  const runnerStarted=/^[ \t]*(?:[^\r\n]*\bWebDriverAgentRunner(?:-Runner)?\[\d+:\d+\][ \t]+\[[^\]\r\n]+\][ \t]+)?Running tests\.\.\.[ \t]*\r?$/m.test(text);
  return {launched:runnerStarted||port!==null,serverPort:port&&port>0&&port<65536?port:null,automationTimeout,failure};
}

const plistValue=(xml:string,key:string)=>{
  const at=xml.indexOf(`<key>${key}</key>`);if(at<0)return null;
  return xml.slice(at+key.length+11).trimStart();
};
const xmlText=(value:string)=>value.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
/** Reads only the fields the decision needs from a decoded provisioning profile. */
export function parseProvisioningProfile(xml:string):WdaProfile{
  const string=(key:string)=>{const rest=plistValue(xml,key);const m=rest&&/^<string>([\s\S]*?)<\/string>/.exec(rest);return m?xmlText(m[1]!):null;};
  const date=(key:string)=>{const rest=plistValue(xml,key);const m=rest&&/^<date>([^<]+)<\/date>/.exec(rest);return m?m[1]!.trim():null;};
  const devicesBlock=plistValue(xml,'ProvisionedDevices');
  const array=devicesBlock&&/^<array>([\s\S]*?)<\/array>/.exec(devicesBlock);
  const devices=array?[...array[1]!.matchAll(/<string>([^<]+)<\/string>/g)].map(m=>m[1]!.trim()):[];
  const all=plistValue(xml,'ProvisionsAllDevices');
  return {name:string('Name'),team:string('TeamName'),expiresAt:date('ExpirationDate'),allDevices:!!all&&all.startsWith('<true'),devices};
}

/** Runner app, bundle id and WDA port from an xctestrun (format 1 or 2). */
export function parseXctestrun(json:unknown,xctestrunPath:string):{runnerApp:string;bundleId:string|null;port:number}|null{
  if(!json||typeof json!=='object')return null;
  const root=json as Record<string,any>;
  const targets:any[]=Array.isArray(root.TestConfigurations)
    ?root.TestConfigurations.flatMap((c:any)=>Array.isArray(c?.TestTargets)?c.TestTargets:[])
    :Object.entries(root).filter(([key,value])=>!key.startsWith('__')&&value&&typeof value==='object').map(([,value])=>value);
  const target=targets.find(t=>typeof t?.TestHostPath==='string'&&/WebDriverAgentRunner/.test(String(t.TestHostPath)))??targets.find(t=>typeof t?.TestHostPath==='string');
  if(!target)return null;
  const testRoot=dirname(xctestrunPath);
  const runnerApp=String(target.TestHostPath).replace(/^__TESTROOT__/,testRoot);
  const env={...(target.TestingEnvironmentVariables??{}),...(target.EnvironmentVariables??{})};
  const raw=String(env.USE_PORT??'').trim();
  const port=/^\d{2,5}$/.test(raw)&&Number(raw)>0&&Number(raw)<65536?Number(raw):8100;
  const bundleId=typeof target.TestHostBundleIdentifier==='string'?target.TestHostBundleIdentifier:null;
  return {runnerApp,bundleId,port};
}

/** `xcrun devicectl list devices --json-output` → physical iOS devices. */
export function parseDevicectlDevices(json:unknown):IosDevice[]{
  const rows=(json as any)?.result?.devices;
  if(!Array.isArray(rows))return [];
  const out:IosDevice[]=[];
  for(const row of rows){
    const hw=row?.hardwareProperties??{},dp=row?.deviceProperties??{},cp=row?.connectionProperties??{};
    if(hw.platform!=='iOS'||hw.reality!=='physical'||typeof hw.udid!=='string')continue;
    const tunnel=typeof cp.tunnelIPAddress==='string'&&cp.tunnelIPAddress.trim()?cp.tunnelIPAddress.trim():null;
    out.push({udid:hw.udid,name:String(dp.name??hw.marketingName??'iPhone'),model:String(hw.marketingName??hw.productType??''),deviceType:String(hw.deviceType??'iPhone'),
      osVersion:String(dp.osVersionNumber??''),connected:cp.tunnelState==='connected'||typeof cp.transportType==='string',tunnelAddress:tunnel});
  }
  return out;
}

/** IPv6 (the CoreDevice tunnel) goes in brackets; an IPv4 or host name does not. */
export function wdaUrl(address:string,port:number):string{
  const host=address.includes(':')&&!address.startsWith('[')?`[${address}]`:address;
  return `http://${host}:${port}`;
}

export function buildUsability(build:WdaBuild,udid:string|null,now:number):{usable:boolean;reason:string|null}{
  if(!build.profile)return {usable:false,reason:'서명 프로필을 읽지 못했습니다'};
  const expires=build.profile.expiresAt?Date.parse(build.profile.expiresAt):NaN;
  if(!Number.isFinite(expires)||expires<=now)return {usable:false,reason:'서명 프로필이 만료되었습니다'};
  if(udid&&!build.profile.allDevices&&!build.profile.devices.includes(udid))return {usable:false,reason:'이 iPhone이 서명 프로필에 없습니다'};
  return {usable:true,reason:null};
}

export const buildIdFor=(xctestrun:string)=>createHash('sha256').update(xctestrun).digest('hex').slice(0,16);

export function xcodebuildArgs(xctestrun:string,udid:string,derivedDataPath:string):string[]{
  return ['test-without-building','-xctestrun',xctestrun,'-destination',`id=${udid}`,'-derivedDataPath',derivedDataPath];
}

/** Identity, not just liveness: a reused pid or someone else's xcodebuild is never adopted or signalled. */
export function isOurXcodebuild(info:IosProcessInfo|null,record:IosAutomationRecord):boolean{
  if(!info||info.pid!==record.pid||info.pgid!==record.pid)return false;
  if(!record.startedAt||info.startedAt!==record.startedAt)return false;
  const c=info.command;
  return /\bxcodebuild\b/.test(c)&&c.includes('test-without-building')&&c.includes(`id=${record.udid}`)&&c.includes(record.derivedDataPath);
}

// ---------- host ----------

export interface IosAutomationStatus{
  supported:true;
  devices:IosDevice[];
  selectedUdid:string|null;
  builds:{id:string;xctestrun:string;port:number;expiresAt:string|null;team:string|null;usable:boolean;reason:string|null}[];
  selectedBuildId:string|null;
  folders:string[];
  phase:IosAutomationPhase;
  phaseLabel:string;
  /** WDA answering that this host did not start (another xcodebuild or a person's terminal). Reused, never stopped. */
  external:boolean;
  wdaUrl:string|null;
  reachable:boolean|null;
  startedAt:string|null;
  failure:string|null;
  nextStep:string;
  canStart:boolean;
  canStop:boolean;
  appium:Record<string,string>|null;
}


interface Settings{udid?:string;buildId?:string;folders?:string[]}
const DEVICE_CACHE_MS=4000;
const LOG_READ_LIMIT=4*1024*1024;

export class IosAutomationHost{
  private readonly dir:string;
  private builds:WdaBuild[]|null=null;
  private scanning:Promise<WdaBuild[]>|null=null;
  private devices:{at:number;rows:IosDevice[]}|null=null;
  private busy:Promise<unknown>=Promise.resolve();
  constructor(appDataDir:string,private readonly effects:IosAutomationEffects,private readonly roots:()=>Promise<string[]>|string[]=()=>[]){
    this.dir=join(appDataDir,'ios-automation');
  }
  private path(name:string){return join(this.dir,name);}
  private readJson<T>(name:string):T|null{try{return JSON.parse(readFileSync(this.path(name),'utf8')) as T;}catch{return null;}}
  private writeJson(name:string,value:unknown){mkdirSync(this.dir,{recursive:true});const tmp=this.path(`${name}.tmp`);writeFileSync(tmp,JSON.stringify(value,null,2));renameSync(tmp,this.path(name));}
  private settings():Settings{const s=this.readJson<Settings>('settings.json');return s&&typeof s==='object'?s:{};}
  record():IosAutomationRecord|null{
    const r=this.readJson<IosAutomationRecord>('state.json');
    return r&&r.version===1&&Number.isSafeInteger(r.pid)&&r.pid>1&&typeof r.udid==='string'&&typeof r.derivedDataPath==='string'?r:null;
  }
  private serial<T>(work:()=>Promise<T>):Promise<T>{const run=this.busy.then(work,work);this.busy=run.catch(()=>undefined);return run;}

  private async deviceRows(fresh=false){
    if(!fresh&&this.devices&&this.effects.now()-this.devices.at<DEVICE_CACHE_MS)return this.devices.rows;
    let rows:IosDevice[]=[];try{rows=await this.effects.listDevices();}catch{rows=[];}
    this.devices={at:this.effects.now(),rows};return rows;
  }
  private async scan():Promise<WdaBuild[]>{
    if(this.scanning)return this.scanning;
    this.scanning=(async()=>{
      let extra:string[]=[];try{extra=await this.roots();}catch{extra=[];}
      const roots=[...new Set([...(this.settings().folders??[]),...extra])];
      let files:string[]=[];try{files=await this.effects.findXctestruns(roots);}catch{files=[];}
      const builds:WdaBuild[]=[];
      for(const file of [...new Set(files)].slice(0,40)){
        try{
          const parsed=parseXctestrun(await this.effects.readXctestrun(file),file);if(!parsed)continue;
          const xml=await this.effects.readProvisioningProfile(parsed.runnerApp).catch(()=>null);
          let modifiedAt=0;try{modifiedAt=statSync(file).mtimeMs;}catch{}
          builds.push({id:buildIdFor(file),xctestrun:file,runnerApp:parsed.runnerApp,bundleId:parsed.bundleId,port:parsed.port,profile:xml?parseProvisioningProfile(xml):null,modifiedAt});
        }catch{/* An unreadable candidate is skipped, not fatal. */}
      }
      this.builds=builds.sort((a,b)=>b.modifiedAt-a.modifiedAt);
      return this.builds;
    })().finally(()=>{this.scanning=null;});
    return this.scanning;
  }
  private async knownBuilds(){return this.builds??await this.scan();}
  /** Read-only: the USE_PORT of the xctestrun a running `xcodebuild` was given. */
  private async externalRunnerPort(runner:IosProcessInfo):Promise<number|null>{
    const arg=xctestrunArgument(runner.command);if(!arg)return null;
    let file=arg;
    if(!isAbsolute(file)){const cwd=await this.effects.processCwd(runner.pid);if(!cwd)return null;file=join(cwd,file);}
    return parseXctestrun(await this.effects.readXctestrun(file),file)?.port??null;
  }

  private chooseDevice(devices:IosDevice[],record:IosAutomationRecord|null,requested?:string,preferRecord=true){
    const pick=(udid?:string)=>udid?devices.find(d=>d.udid===udid):undefined;
    const saved=pick(this.settings().udid),previous=pick(record?.udid);
    return pick(requested)??(preferRecord?previous??saved:saved??previous)??devices.find(d=>d.connected)??devices[0]??null;
  }
  private chooseBuild(builds:WdaBuild[],udid:string|null,requested?:string){
    const now=this.effects.now(),usable=(b:WdaBuild)=>buildUsability(b,udid,now).usable;
    if(requested){const b=builds.find(x=>x.id===requested);if(b)return b;}
    const saved=builds.find(b=>b.id===this.settings().buildId);
    return saved&&usable(saved)?saved:builds.find(usable)??saved??builds[0]??null;
  }
  private readLog(path:string){
    try{
      const size=statSync(path).size;
      if(size<=LOG_READ_LIMIT)return readFileSync(path,'utf8');
      // Head (launch/server line) and tail (the end) of a long log.
      const fd=openSync(path,'r');try{
        const half=LOG_READ_LIMIT/2,head=Buffer.alloc(half),tail=Buffer.alloc(half);
        readSync(fd,head,0,half,0);readSync(fd,tail,0,half,size-half);
        return head.toString('utf8')+'\n'+tail.toString('utf8');
      }finally{closeSync(fd);}
    }catch{return '';}
  }

  /** Adopted process phase from the record, liveness+identity and the log. */
  private async processPhase(record:IosAutomationRecord){
    let info=await this.effects.processInfo(record.pid).catch(()=>null);
    const facts=parseXcodebuildLog(this.readLog(record.logPath));
    // A missing ps row can be transient. Recheck a verified launch once before calling it exited.
    if(!info&&record.startedAt&&!facts.failure){
      await this.effects.sleep(100);
      info=await this.effects.processInfo(record.pid).catch(()=>null);
    }
    const alive=isOurXcodebuild(info,record);
    const serverPort=record.serverPort??facts.serverPort;
    if(facts.serverPort&&!record.serverPort){try{this.writeJson('state.json',{...record,serverPort:facts.serverPort});}catch{}}
    let phase:IosAutomationPhase,failure:string|null=null;
    if(alive)phase=serverPort?'running':facts.launched?'awaiting-passcode':'starting';
    else if(facts.automationTimeout){phase='passcode-timeout';failure=facts.failure;}
    else{phase='failed';failure=serverPort?'WDA가 종료되었습니다 (iPhone 연결이 끊겼거나 앱이 닫혔습니다)':facts.failure??'xcodebuild가 종료되었습니다';}
    return {alive,phase,failure,port:serverPort??record.port};
  }

  async status(input:{udid?:string;buildId?:string}={}):Promise<IosAutomationStatus>{
    const record=this.record();
    const [devices,builds,previous]=await Promise.all([
      this.deviceRows(),this.knownBuilds(),record?this.processPhase(record):null,
    ]);
    const device=this.chooseDevice(devices,record,input.udid,previous?.alive??false);
    const udid=device?.udid??null;
    const build=this.chooseBuild(builds,udid,input.buildId);
    const now=this.effects.now();
    const buildRows=builds.map(b=>({id:b.id,xctestrun:b.xctestrun,port:b.port,expiresAt:b.profile?.expiresAt??null,team:b.profile?.team??null,...buildUsability(b,udid,now)}));
    const ours=record&&record.udid===udid?record:null;
    let phase:IosAutomationPhase='idle',failure:string|null=null,port=build?.port??null,external=false;
    if(ours&&previous){phase=previous.phase;failure=previous.failure;port=previous.port;}
    const tunnel=device?.tunnelAddress??null;
    let url=tunnel&&port?wdaUrl(tunnel,port):null;
    let reachable:boolean|null=null,externalRunner=false;
    if(ours){
      if(url&&phase==='running')reachable=await this.effects.probe(url).catch(()=>false);
    }else if(udid&&device?.connected){
      // A WDA someone else started (a terminal, another tool) is reported and reused, never stopped or replaced.
      const runners=(await this.effects.listXcodebuildTests().catch(()=>[] as IosProcessInfo[])).filter(p=>p.command.includes(`id=${udid}`));
      externalRunner=runners.length>0;
      // The port of a runner started elsewhere is in its own xctestrun, which need not be one this Mac's scan found
      // (3호 2026-11-23: a WDA started from a terminal served on 8107 while the status said 「시작 중」 with no address).
      const runnerPorts:number[]=[];
      for(const runner of runners.slice(0,3)){
        const port=await this.externalRunnerPort(runner).catch(()=>null);
        if(port!==null)runnerPorts.push(port);
      }
      if(tunnel){
        const ports=[...new Set([...runnerPorts,build?.port,...builds.map(b=>b.port)].filter((p):p is number=>typeof p==='number'))].slice(0,externalRunner?6:1);
        for(const candidate of ports){
          const candidateUrl=wdaUrl(tunnel,candidate);
          if(await this.effects.probe(candidateUrl).catch(()=>false)){url=candidateUrl;reachable=true;external=true;phase='running';break;}
        }
      }
      if(externalRunner&&!external){external=true;phase='starting';}
    }
    const usable=build?buildUsability(build,udid,now):null;
    const running=phase==='running';
    const ready=running&&reachable===true;
    const phaseLabel=running&&!ready?(reachable===false?'WDA 연결 확인 필요':'WDA 연결 확인 중'):IOS_AUTOMATION_PHASE_LABEL[phase];
    const canStop=!!ours&&previous?.alive===true;
    const otherActive=!!previous?.alive&&!ours;
    const nextStep=otherActive?'이 Mac에서 다른 iPhone의 WDA가 실행 중입니다. 이미 시작한 WDA를 먼저 멈추세요.'
      :this.nextStep({device,build,usable,phase,external,reachable,failure,builds:builds.length});
    const canStart=!previous?.alive&&!external&&!!device?.connected&&!!usable?.usable;
    return {supported:true,devices,selectedUdid:udid,builds:buildRows,selectedBuildId:build?.id??null,folders:this.settings().folders??[],
      phase,phaseLabel,
      external,wdaUrl:ready?url:null,reachable:running?reachable:null,startedAt:ours?.launchedAt??null,failure,nextStep,canStart,canStop,
      appium:ready&&url&&udid?{platformName:'iOS','appium:automationName':'XCUITest','appium:udid':udid,'appium:webDriverAgentUrl':url}:null};
  }

  private nextStep(s:{device:IosDevice|null;build:WdaBuild|null;usable:{usable:boolean;reason:string|null}|null;phase:IosAutomationPhase;external:boolean;reachable:boolean|null;failure:string|null;builds:number}):string{
    if(s.phase==='running'){
      if(s.reachable===false)return 'WDA가 응답하지 않습니다 — iPhone 잠금을 풀고 USB 연결을 확인하세요.';
      if(s.reachable===null)return 'iPhone의 USB 연결 주소를 확인 중입니다. 주소가 표시되면 Appium에서 사용할 수 있습니다.';
      return s.external?'다른 곳에서 시작한 WDA가 실행 중입니다. 이 주소를 그대로 쓰세요.':'Appium에 이 주소를 webDriverAgentUrl로 넣으세요. iOS에서 다시 승인을 요청하면 iPhone에서 확인하세요.';
    }
    if(s.phase==='awaiting-passcode')return 'iPhone에서 「Enable UI Automation」을 누르세요. 암호를 요청하면 iPhone에서 입력하세요.';
    if(s.phase==='starting'&&s.external)return '다른 곳에서 시작한 xcodebuild가 이 iPhone에서 실행 중입니다. iPhone에서 승인하거나 그 실행을 끝내세요.';
    if(s.phase==='starting')return 'WDA를 iPhone에서 여는 중입니다. iPhone에 UI 자동화 승인 화면이 나타나면 승인하세요.';
    if(s.phase==='passcode-timeout')return 'iPhone 잠금을 푼 뒤 다시 시작하세요. 기기에 UI 자동화 승인 화면이 뜨면 승인하세요.';
    if(!s.device)return 'USB로 iPhone을 연결하세요.';
    if(!s.device.connected)return 'iPhone을 USB로 연결하고 잠금을 푸세요.';
    if(!s.builds)return '서명된 WDA 빌드가 없습니다 — 빌드가 있는 폴더를 고르세요.';
    if(!s.usable?.usable)return `${s.usable?.reason??'쓸 수 있는 WDA 빌드가 없습니다'} — 다른 빌드 폴더를 고르세요.`;
    if(s.phase==='failed'){
      if(/(?:Unable to find a destination matching|Timed out waiting for all destinations)/i.test(s.failure??''))
        return 'Xcode가 선택한 iPhone에서 테스트를 시작하지 못했습니다. USB 연결과 iPhone의 컴퓨터 신뢰를 확인한 후 다시 찾으세요.';
      return 'WDA가 실행되지 않았습니다. 아래 Xcode 오류를 확인한 뒤 다시 시작하세요.';
    }
    return '시작을 누른 뒤 iPhone에서 UI 자동화를 승인하세요.';
  }

  select(input:{udid?:string;buildId?:string}){
    const s=this.settings();this.writeJson('settings.json',{...s,...(input.udid?{udid:input.udid}:{}),...(input.buildId?{buildId:input.buildId}:{})});
  }
  async addFolder(folder:string){
    let dir=false;try{dir=statSync(folder).isDirectory();}catch{}
    if(!dir)throw new IosAutomationError('폴더를 찾지 못했습니다.','IOS_AUTOMATION_FOLDER_MISSING');
    const s=this.settings();const folders=[folder,...(s.folders??[]).filter(f=>f!==folder)].slice(0,8);
    this.writeJson('settings.json',{...s,folders});
    this.builds=null;await this.scan();
  }
  async rescan(){this.builds=null;this.devices=null;await this.scan();}

  start(input:{udid?:string;buildId?:string}={}):Promise<IosAutomationStatus>{
    return this.serial(async()=>{
      const record=this.record();
      if(record){
        const info=await this.effects.processInfo(record.pid).catch(()=>null);
        if(isOurXcodebuild(info,record))throw new IosAutomationError('이미 시작한 WDA가 있습니다 — 그 주소를 그대로 쓰거나 먼저 멈추세요.','IOS_AUTOMATION_ALREADY_RUNNING');
      }
      const devices=await this.deviceRows(true),builds=await this.knownBuilds();
      const device=this.chooseDevice(devices,null,input.udid);
      if(!device)throw new IosAutomationError('USB로 iPhone을 연결하세요.','IOS_AUTOMATION_NO_DEVICE');
      if(!device.connected)throw new IosAutomationError('iPhone을 USB로 연결하고 잠금을 푸세요.','IOS_AUTOMATION_DEVICE_OFFLINE');
      const build=this.chooseBuild(builds,device.udid,input.buildId);
      if(!build)throw new IosAutomationError('서명된 WDA 빌드가 없습니다 — 빌드가 있는 폴더를 고르세요.','IOS_AUTOMATION_NO_BUILD');
      const usable=buildUsability(build,device.udid,this.effects.now());
      if(!usable.usable)throw new IosAutomationError(`${usable.reason} — 다른 빌드 폴더를 고르세요.`,'IOS_AUTOMATION_BUILD_UNUSABLE');
      // Never start a second runner against a phone: it would end the first and ask the passcode again.
      const others=await this.effects.listXcodebuildTests().catch(()=>[] as IosProcessInfo[]);
      if(others.some(p=>p.command.includes(`id=${device.udid}`)))throw new IosAutomationError('다른 xcodebuild가 이 iPhone에서 이미 테스트를 실행 중입니다 — 그 WDA를 쓰거나 먼저 끝내세요.','IOS_AUTOMATION_EXTERNAL_RUNNER');
      if(device.tunnelAddress&&await this.effects.probe(wdaUrl(device.tunnelAddress,build.port)).catch(()=>false))
        throw new IosAutomationError('이 iPhone에서 WDA가 이미 응답합니다 — 그 주소를 그대로 쓰세요.','IOS_AUTOMATION_EXTERNAL_RUNNER');
      if(await this.effects.requiresDeviceUnlock?.(device.udid).catch(()=>false))
        throw new IosAutomationError('연결한 iPhone에서 잠금을 풀고 다시 시작하세요.','IOS_AUTOMATION_DEVICE_LOCKED');
      const safe=device.udid.replace(/[^A-Za-z0-9-]/g,'');
      const derivedDataPath=this.path(`derived-${safe}`),logPath=this.path(`wda-${safe}.log`);
      mkdirSync(derivedDataPath,{recursive:true});
      writeFileSync(logPath,'');
      const pid=await this.effects.spawnXcodebuild(xcodebuildArgs(build.xctestrun,device.udid,derivedDataPath),logPath,dirname(build.xctestrun));
      const next:IosAutomationRecord={version:1,pid,startedAt:'',udid:device.udid,buildId:build.id,xctestrun:build.xctestrun,derivedDataPath,logPath,port:build.port,launchedAt:new Date(this.effects.now()).toISOString()};
      // A process row is visible before the detached child finishes exec and joins its own group.
      for(let attempt=0;attempt<10;attempt++){
        const info=await this.effects.processInfo(pid).catch(()=>null);
        if(info&&isOurXcodebuild(info,{...next,startedAt:info.startedAt})){
          next.startedAt=info.startedAt;
          break;
        }
        if(attempt<9)await this.effects.sleep(100);
      }
      this.writeJson('state.json',next);
      this.select({udid:device.udid,buildId:build.id});
      return this.status({udid:device.udid,buildId:build.id});
    });
  }

  stop():Promise<IosAutomationStatus>{
    return this.serial(async()=>{
      const record=this.record();
      if(record){
        let info=await this.effects.processInfo(record.pid).catch(()=>null);
        if(isOurXcodebuild(info,record)){
          try{this.effects.signalGroup(record.pid,'SIGTERM');}catch{}
          for(let i=0;i<20;i++){await this.effects.sleep(250);info=await this.effects.processInfo(record.pid).catch(()=>null);if(!isOurXcodebuild(info,record))break;}
          if(isOurXcodebuild(info,record)){try{this.effects.signalGroup(record.pid,'SIGKILL');}catch{}}
        }
        // A process that is not ours (pid reused, or already gone) is left alone; only the record is cleared.
        rmSync(this.path('state.json'),{force:true});
      }
      return this.status(record?{udid:record.udid}:{});
    });
  }
}

