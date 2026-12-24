import {execFile,spawn} from 'node:child_process';
import {closeSync,existsSync,mkdtempSync,openSync,readFileSync,rmSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseDevicectlDevices,type IosAutomationEffects,type IosProcessInfo} from './iosAutomationHost';

/** Fixed argv, bounded time and output. Nothing is interpolated into shell text. */
function run(file:string,args:string[],timeoutMs:number,env?:NodeJS.ProcessEnv):Promise<{code:number;stdout:string}>{
  return new Promise(resolve=>{
    execFile(file,args,{timeout:timeoutMs,env,maxBuffer:8*1024*1024,encoding:'utf8'},(error,stdout)=>{
      resolve({code:error?(typeof (error as any).code==='number'?(error as any).code:1):0,stdout:String(stdout??'')});
    });
  });
}

/** A paired iPhone can appear in the device list while CoreDevice still requires a recent local unlock. */
export function isDevicectlUnlockRequired(value:unknown):boolean{
  const reply=value as {info?:{outcome?:unknown};error?:{domain?:unknown;code?:unknown;userInfo?:{NSUnderlyingError?:{error?:{domain?:unknown;code?:unknown}}}}}|null;
  const error=reply?.error, pairing=error?.userInfo?.NSUnderlyingError?.error;
  return reply?.info?.outcome==='failed'&&error?.domain==='com.apple.dt.CoreDeviceError'&&error.code===10003
    &&pairing?.domain==='com.apple.dt.RemotePairingError'&&pairing.code===1016;
}

/** Parse the full start time from ps with LC_ALL=C. Localized rows cannot prove ownership. */
export function parsePsRows(text:string):IosProcessInfo[]{
  const rows:IosProcessInfo[]=[];
  for(const line of text.split('\n')){
    const m=/^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/.exec(line);
    if(m)rows.push({pid:Number(m[1]),pgid:Number(m[2]),startedAt:m[3]!.replace(/\s+/g,' '),command:m[4]!});
  }
  return rows;
}

const SKIP_DIRS=new Set(['node_modules','.git','Pods','target','dist','build-cache','.next','.turbo','.venv','venv','__pycache__','SourcePackages','Logs','Index.noindex','ModuleCache.noindex','Intermediates.noindex']);
const XCTESTRUN=/^WebDriverAgentRunner.*iphoneos.*\.xctestrun$/;

/** Bounded breadth-first search: depth and directory count are capped so a large project cannot stall the sidecar. */
export async function findWdaXctestruns(roots:readonly string[],options:{maxDepth?:number;maxDirs?:number}={}):Promise<string[]>{
  const maxDepth=options.maxDepth??7,maxDirs=options.maxDirs??3000;
  const found=new Set<string>();
  for(const root of roots){
    let queue:{dir:string;depth:number}[]=[{dir:root,depth:0}],visited=0;
    while(queue.length&&visited<maxDirs){
      const {dir,depth}=queue.shift()!;visited++;
      let entries;try{entries=await readdir(dir,{withFileTypes:true});}catch{continue;}
      for(const entry of entries){
        if(entry.isFile()&&XCTESTRUN.test(entry.name))found.add(join(dir,entry.name));
        else if(entry.isDirectory()&&depth<maxDepth&&!SKIP_DIRS.has(entry.name)&&!/\.(app|framework|xctest|xcodeproj|xcworkspace|dSYM|bundle)$/.test(entry.name))
          queue.push({dir:join(dir,entry.name),depth:depth+1});
      }
    }
  }
  return [...found];
}

/** Where a signed WDA build usually lives on a Mac, besides the folders the person chose and registered projects. */
export async function defaultWdaRoots(home=homedir()):Promise<string[]>{
  const roots=[join(home,'Library/Developer/AgentsToZ-WDA/Build/Products')];
  const derived=join(home,'Library/Developer/Xcode/DerivedData');
  try{for(const name of await readdir(derived))if(/^WebDriverAgent-/.test(name))roots.push(join(derived,name,'Build/Products'));}catch{}
  return roots.filter(existsSync);
}

/** Capability-bearing variables never reach xcodebuild or the test runner. */
function childEnv(){
  const env:Record<string,string>={};
  for(const [name,value] of Object.entries(process.env)){
    if(value===undefined)continue;
    if(/^(PORTMGR_|AGENTSTOZ_)|CAPABILITY|SERVICE_ROLE|_TOKEN$|_SECRET$|API_KEY$/.test(name))continue;
    env[name]=value;
  }
  return env;
}

export function createIosAutomationEffects(home=homedir()):IosAutomationEffects{
  const psEnv={...process.env,LC_ALL:'C'};
  return {
    async listDevices(){
      const dir=mkdtempSync(join(tmpdir(),'atz-devicectl-'));
      try{
        const out=join(dir,'devices.json');
        await run('/usr/bin/xcrun',['devicectl','list','devices','--json-output',out],20_000);
        return parseDevicectlDevices(JSON.parse(readFileSync(out,'utf8')));
      }catch{return [];}finally{rmSync(dir,{recursive:true,force:true});}
    },
    async requiresDeviceUnlock(udid){
      const dir=mkdtempSync(join(tmpdir(),'atz-devicectl-lock-'));
      try{
        const out=join(dir,'lock.json');
        await run('/usr/bin/xcrun',['devicectl','device','info','lockState','--device',udid,'--timeout','5','--json-output',out],7_000,childEnv());
        return isDevicectlUnlockRequired(JSON.parse(readFileSync(out,'utf8')));
      }catch{return false;}finally{rmSync(dir,{recursive:true,force:true});}
    },
    async findXctestruns(roots){return findWdaXctestruns([...await defaultWdaRoots(home),...roots]);},
    async readXctestrun(path){
      const r=await run('/usr/bin/plutil',['-convert','json','-o','-',path],5000);
      if(r.code!==0)throw Error('XCTESTRUN_UNREADABLE');
      return JSON.parse(r.stdout);
    },
    async readProvisioningProfile(runnerApp){
      const profile=join(runnerApp,'embedded.mobileprovision');
      if(!existsSync(profile))return null;
      const r=await run('/usr/bin/security',['cms','-D','-i',profile],5000);
      return r.code===0&&r.stdout.includes('<plist')?r.stdout:null;
    },
    async spawnXcodebuild(args,logPath,cwd){
      // Detached: its own session and process group, so neither the sidecar's exit nor its group signal reaches it.
      // Output goes to a file, never a pipe the sidecar holds.
      const fd=openSync(logPath,'a');
      try{
        const child=spawn('/usr/bin/xcodebuild',args,{cwd,env:childEnv(),detached:true,stdio:['ignore',fd,fd]});
        const pid=await new Promise<number>((resolve,reject)=>{
          child.once('error',reject);
          child.once('spawn',()=>child.pid?resolve(child.pid):reject(Error('XCODEBUILD_SPAWN')));
        });
        child.unref();
        return pid;
      }finally{closeSync(fd);}
    },
    async processInfo(pid){
      const r=await run('/bin/ps',['-o','pid=,pgid=,lstart=,command=','-p',String(pid)],3000,psEnv);
      return r.code===0?parsePsRows(r.stdout).find(row=>row.pid===pid)??null:null;
    },
    async listXcodebuildTests(){
      const r=await run('/bin/ps',['-axo','pid=,pgid=,lstart=,command='],5000,psEnv);
      return parsePsRows(r.stdout).filter(row=>/\bxcodebuild\b/.test(row.command)&&row.command.includes('test-without-building'));
    },
    async processCwd(pid){
      const r=await run('/usr/sbin/lsof',['-a','-p',String(pid),'-d','cwd','-Fn'],3000);
      if(r.code!==0)return null;
      const line=r.stdout.split('\n').find(l=>l.startsWith('n/'));
      return line?line.slice(1):null;
    },
    signalGroup(pgid,signal){if(pgid>1)process.kill(-pgid,signal);},
    async probe(url){
      try{
        const response=await fetch(`${url}/status`,{signal:AbortSignal.timeout(1500)});
        if(!response.ok)return false;
        const body=await response.json().catch(()=>null) as {value?:{ready?:unknown}}|null;
        return body?.value?.ready===true;
      }catch{return false;}
    },
    now:()=>Date.now(),
    sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
  };
}
