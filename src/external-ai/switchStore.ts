/**
 * One service's on/off switch. The file (`switch.json`) records what the person chose; `armed` and `epoch` live only in
 * memory, so a sidecar restart is never armed (T4: 「다시 켜기」 once after a restart). OFF never needs a proof and never
 * fails: disarm → abort in-flight calls → write off → else unlink → else memory only. Server-only.
 */
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {checkServiceDir,ensureServiceDir,externalAiFileIo,externalAiServiceDir,readPrivate,type ExternalAiFileIo} from './fsPrivate';
import type {ExternalAiServiceSpec,ExternalAiSwitchSource} from './protocol';

const MAX_SWITCH_BYTES=4096;
export interface SwitchSchema<F extends {mode:'on'|'off'; consentVersion:number}> {
  /** Exact keys, version 1, closed values; anything else is null (unreadable). */
  parse(raw:unknown):F|null;
  initial(now:number):F;
  serialize(file:F):string;
  /** A copy with a new mode / consent version and time. */
  with(file:F,change:{mode?:'on'|'off'; consentVersion?:number},now:number):F;
}
export type BaseSwitchFile={version:1; mode:'on'|'off'; consentVersion:number; updatedAt:string};
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const BASE_SWITCH_SCHEMA:SwitchSchema<BaseSwitchFile>={
  parse(raw){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
    const v=raw as Record<string,unknown>;
    if(Object.keys(v).sort().join(',')!=='consentVersion,mode,updatedAt,version')return null;
    if(v.version!==1||(v.mode!=='on'&&v.mode!=='off'))return null;
    if(typeof v.consentVersion!=='number'||!Number.isSafeInteger(v.consentVersion)||v.consentVersion<0||v.consentVersion>1000)return null;
    if(typeof v.updatedAt!=='string'||!ISO.test(v.updatedAt))return null;
    return {version:1,mode:v.mode,consentVersion:v.consentVersion,updatedAt:v.updatedAt};
  },
  initial:now=>({version:1,mode:'off',consentVersion:0,updatedAt:new Date(now).toISOString()}),
  serialize:file=>JSON.stringify({version:1,mode:file.mode,consentVersion:file.consentVersion,updatedAt:file.updatedAt}),
  with:(file,change,now)=>({version:1,mode:change.mode??file.mode,consentVersion:change.consentVersion??file.consentVersion,updatedAt:new Date(now).toISOString()}),
};

export type SwitchRead<F>={status:'missing'; file:null}|{status:'unreadable'; file:null}|{status:'ok'; file:F};

/** In-flight calls of one service. OFF aborts them all; Round 3 aborts one tag (Jev effort) on its own. */
export class ExternalAiAbortRegistry {
  private readonly entries=new Map<AbortSignal,{controller:AbortController; tag:string|null}>();
  signal(tag?:string):AbortSignal{
    const controller=new AbortController();this.entries.set(controller.signal,{controller,tag:tag??null});return controller.signal;
  }
  release(signal:AbortSignal){this.entries.delete(signal);}
  abortAll(){const all=[...this.entries.values()];this.entries.clear();for(const e of all)e.controller.abort();}
  abortTag(tag:string){for(const [s,e] of [...this.entries])if(e.tag===tag){this.entries.delete(s);e.controller.abort();}}
  size(){return this.entries.size;}
}

export class ExternalAiSwitch<F extends {mode:'on'|'off'; consentVersion:number}> {
  readonly aborts=new ExternalAiAbortRegistry();
  private isArmed=false;
  private epochValue=0;
  private readonly now:()=>number;
  private readonly io:ExternalAiFileIo;
  constructor(private readonly o:{appDataDir:string; spec:ExternalAiServiceSpec; schema:SwitchSchema<F>; now?:()=>number; io?:Partial<ExternalAiFileIo>}){
    this.now=o.now??Date.now;this.io={...externalAiFileIo,...o.io};
  }
  private get file(){return join(externalAiServiceDir(this.o.appDataDir,this.o.spec.id),'switch.json');}
  /** Never throws and never caches: every call reads the file again. */
  read():SwitchRead<F>{
    try{
      if(checkServiceDir(this.o.appDataDir,this.o.spec.id)==='missing')return {status:'missing',file:null};
      let s;try{s=lstatSync(this.file);}catch(error){
        if((error as {code?:string})?.code==='ENOENT')return {status:'missing',file:null};
        return {status:'unreadable',file:null};
      }
      if(!s.isFile()||s.isSymbolicLink()||s.size>MAX_SWITCH_BYTES)return {status:'unreadable',file:null};
      const raw=readPrivate(this.file);
      if(raw===null||raw.length>MAX_SWITCH_BYTES)return {status:'unreadable',file:null};
      const parsed=this.o.schema.parse(JSON.parse(raw));
      return parsed?{status:'ok',file:parsed}:{status:'unreadable',file:null};
    }catch{return {status:'unreadable',file:null};}
  }
  armed(){return this.isArmed;}
  epoch(){return this.epochValue;}
  private write(file:F){
    const dir=ensureServiceDir(this.o.appDataDir,this.o.spec.id);
    this.io.write(dir,this.file,this.o.schema.serialize(file));
  }
  private base():F{const r=this.read();return r.status==='ok'?r.file:this.o.schema.initial(this.now());}
  /** Owner path only (after an `ext-ai-v1` proof): write on with the consent version, then arm. A failed write never arms. */
  turnOn(consentVersion:number):void{
    this.write(this.o.schema.with(this.base(),{mode:'on',consentVersion},this.now()));
    this.isArmed=true;
  }
  /** 「다시 켜기」 after a restart. The caller checks the file is on, consent is current and a key is ready. */
  arm():void{this.isArmed=true;}
  acknowledge(version:number):void{this.write(this.o.schema.with(this.base(),{consentVersion:version},this.now()));}
  /** Always succeeds. The answer says how far the OFF reached the disk. */
  off(_source:ExternalAiSwitchSource):{persisted:'written'|'removed'|'memory'}{
    this.isArmed=false;this.epochValue+=1;
    this.aborts.abortAll();
    try{
      const r=this.read();
      const base=r.status==='ok'?r.file:this.o.schema.initial(this.now());
      this.write(this.o.schema.with(base,{mode:'off'},this.now()));
      return {persisted:'written'};
    }catch{}
    try{this.io.unlink(externalAiServiceDir(this.o.appDataDir,this.o.spec.id),this.file);return {persisted:'removed'};}catch{}
    return {persisted:'memory'};
  }
}
