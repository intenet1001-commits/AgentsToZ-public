import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {ONBOARDING_OPERATION_LOCK} from './onboardingOperationLock';
import {withOwnedPortalFileLock} from './portalFileLock';
import {MAC_SETUP_DISK_FULL,MAC_SETUP_TOOLS,MAC_SETUP_SYSTEM_TOOLS,macSetupToolId,macSetupPending,macSetupPrerequisites,macSetupDependencies,macSetupTurn,type MacSetupToolId,type MacSetupRow,type MacSetupView,type MacSetupInventory,type MacSetupTurn} from './macSetupCatalog';

export interface MacSetupEffects {
  probe(id:MacSetupToolId,signal?:AbortSignal):Promise<MacSetupRow>;
  /** `turn` reports the person's turn (a fixed sentence) while an OS window waits for them, and null when it ends. */
  install(id:MacSetupToolId,signal:AbortSignal,turn?:(turn:MacSetupTurn|null)=>void):Promise<void>;
  /** Apple developer tools and Node.js behind one macOS password window. Optional: without it each is installed alone. */
  installSystem?(ids:MacSetupToolId[],signal:AbortSignal,turn?:(turn:MacSetupTurn|null)=>void):Promise<void>;
  launch(id:MacSetupToolId,signal:AbortSignal):Promise<void>;
}
/** Downloads that run at the same time while the person's turn waits. */
export const MAC_SETUP_PARALLEL=3;
const INSTALLING='AI가 공식 설치 파일로 설치하는 중이에요. 할 일이 생기면 맨 위 「지금 할 일」에 알려 드려요.';
const LATER='나중에 하기로 했어요. 「이어하기」를 누르면 이 단계부터 다시 해요.';
const withoutTurn=(row:MacSetupRow):MacSetupRow=>{const {turn:_turn,...rest}=row;return rest;};
type Stored=MacSetupView&{ownerPid?:number;cancelRequested?:boolean;requestKey?:string};
const alive=(pid:number|undefined)=>{if(!pid)return false;try{process.kill(pid,0);return true;}catch{return false;}};
/** One device queue. Only metadata is durable; commands, credentials and CLI output never enter it. */
export class MacSetupHost {
  private controller:AbortController|null=null;
  private readonly inventoryProbes=new Map<MacSetupToolId,Promise<MacSetupRow>>();
  private readonly rowControllers=new Map<MacSetupToolId,AbortController>();
  private readonly deferred=new Set<MacSetupToolId>();
  private readonly root:string;private readonly file:string;
  constructor(appDirectory:string,private readonly effects:MacSetupEffects,private readonly supported=process.platform==='darwin'){
    this.root=join(appDirectory,'mac-setup');this.file=join(this.root,'progress.json');
  }
  private read():Stored {
    const raw=readPrivateFileStrict(this.file);
    if(!raw){if(pathEntryExists(this.file))throw Error('MAC_SETUP_UNREADABLE');return {schemaVersion:1,recipe:1,revision:0,requestId:null,active:false,rows:MAC_SETUP_TOOLS.map(t=>({id:t.id,state:'unknown',message:'아직 확인하지 않았습니다.'})),updatedAt:Date.now()};}
    const d=JSON.parse(raw) as Stored;
    if(raw.length>24_000||d.schemaVersion!==1||d.recipe!==1||!Number.isSafeInteger(d.revision)||!Array.isArray(d.rows)||d.rows.length!==MAC_SETUP_TOOLS.length||new Set(d.rows.map(r=>r.id)).size!==d.rows.length||d.rows.some(r=>!macSetupToolId(r.id)||!['unknown','missing','installed','running','checking','installing','needs-action','failed','cancelled'].includes(r.state)||(r.turn!==undefined&&!macSetupTurn(r.turn))))throw Error('MAC_SETUP_RECORD');
    if(d.progress!==undefined){
      const {tools,pending}=d.progress??{};
      if(!Array.isArray(tools)||tools.length>MAC_SETUP_TOOLS.length||new Set(tools).size!==tools.length||!tools.every(macSetupToolId)
        ||!Array.isArray(pending)||pending.length>tools.length||new Set(pending).size!==pending.length||!pending.every(id=>tools.includes(id)))throw Error('MAC_SETUP_RECORD');
    }
    return d;
  }
  private save(d:Stored){d.revision++;d.updatedAt=Date.now();writePrivateFileAtomically(this.root,this.file,JSON.stringify(d));}
  status(){
    const d=this.read();
    if(d.active&&!alive(d.ownerPid)){
      d.active=false;
      d.rows=d.rows.map(r=>macSetupPending(r.state)?{...r,state:'needs-action',message:'앱이 다시 시작되었습니다. 다시 검사로 실제 결과를 확인한 뒤 이어가세요.'}:r);
    }
    // A person's turn exists only while its queue runs; a finished or interrupted queue never asks for it.
    if(!d.active)d.rows=d.rows.map(withoutTurn);
    const {ownerPid,cancelRequested,requestKey,...view}=d;return {supported:this.supported,view};
  }
  /** Inventory leaves the pending request, revision, and installation receipt intact. */
  async inventory(tool?:MacSetupToolId):Promise<MacSetupInventory>{
    const {view}=this.status();
    if(!this.supported||view.active)return {revision:view.revision,rows:[]};
    const ids=tool?[tool]:MAC_SETUP_TOOLS.map(t=>t.id);
    const rows=await Promise.all(ids.map(id=>this.inventoryProbe(id)));
    const latest=this.status().view;
    return {revision:view.revision,rows:latest.active||latest.revision!==view.revision?[]:rows};
  }
  private inventoryProbe(id:MacSetupToolId):Promise<MacSetupRow>{
    const running=this.inventoryProbes.get(id);
    if(running)return running;
    // Leave room for the result to cross the native bridge's ten-second read timeout.
    const signal=AbortSignal.timeout(6500);
    const failed:MacSetupRow={id,state:'failed',message:'이 Mac에서 확인하지 못했습니다. 설치·실행 다시 검사로 확인하세요.'};
    const probe=Promise.resolve()
      .then(()=>this.effects.probe(id,signal))
      .then(row=>signal.aborted?failed:row,()=>failed)
      .finally(()=>this.inventoryProbes.delete(id));
    this.inventoryProbes.set(id,probe);
    return probe;
  }
  async act(value:Record<string,unknown>){
    if(!this.supported)throw Error('MAC_ONLY');
    const {operation,expectedRevision,requestId,selected}=value;
    if(!['inspect','start','cancel','launch','focus','later'].includes(String(operation))||!Number.isSafeInteger(expectedRevision))throw Error('MAC_SETUP_REQUEST');
    if(operation!=='cancel'&&operation!=='later'&&(typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)))throw Error('MAC_SETUP_ID');
    const ids=selected as MacSetupToolId[]|undefined;
    if(operation==='start'||operation==='launch'||operation==='focus'||operation==='later')if(!Array.isArray(ids)||!ids.length||ids.length>MAC_SETUP_TOOLS.length||new Set(ids).size!==ids.length||ids.some(id=>!macSetupToolId(id)))throw Error('MAC_SETUP_SELECTION');
    mkdirSync(this.root,{recursive:true,mode:0o700});
    return withOwnedPortalFileLock(this.file+'.lock',()=>{
      const d=this.read();
      if(d.active&&!alive(d.ownerPid)){
        d.active=false;d.rows=d.rows.map(r=>macSetupPending(r.state)?{...r,state:'needs-action',message:'중단된 결과를 다시 확인해야 합니다.'}:r);
      }
      if(operation==='later'){
        // 나중에 하기: stop waiting for this one person's turn. The rest of the queue keeps going.
        // The row must still be waiting for the same action when the command arrives.
        const row=d.rows.find(r=>r.id===ids![0]),control=this.rowControllers.get(ids![0]!);
        if(ids!.length!==1||!d.active||!row?.turn?.later||!control)throw Error('MAC_SETUP_LATER');
        // The developer tools and Node.js share one job: deferring its turn defers both rows.
        for(const id of MAC_SETUP_SYSTEM_TOOLS.includes(ids![0]!)?MAC_SETUP_SYSTEM_TOOLS:[ids![0]!])this.deferred.add(id);
        control.abort();return this.status();
      }
      if(operation==='cancel'){
        // Progress can change while the person clicks. Only stop the request they saw.
        const matches=requestId===undefined?d.revision===expectedRevision:d.requestId===requestId;
        if(!matches)throw Error('MAC_SETUP_STALE');
        if(d.active){d.cancelRequested=true;this.save(d);this.controller?.abort();}
        return this.status();
      }
      const requestKey=createHash('sha256').update(JSON.stringify([operation,ids])).digest('hex');
      if(d.requestId===requestId){if(d.requestKey!==requestKey)throw Error('MAC_SETUP_REPLAY');return this.status();}
      if(d.revision!==expectedRevision)throw Error('MAC_SETUP_STALE');
      if(operation==='focus'){
        if(ids!.length!==1||!['codex-app','claude-app'].includes(ids![0]!)||!d.rows.some(r=>r.id===ids![0]&&r.state==='running'))throw Error('MAC_SETUP_HELPER');
        // Opening an already verified helper neither interrupts nor replays the installation queue.
        return this.effects.launch(ids![0]!,new AbortController().signal).then(()=>this.status());
      }
      if(d.active)throw Error('MAC_SETUP_ACTIVE');
      if(operation==='start'&&d.rows.some(r=>ids!.includes(r.id)&&r.state==='needs-action'))throw Error('MAC_SETUP_READBACK_REQUIRED');
      const workIds=operation==='start'?macSetupPrerequisites(ids!):ids??MAC_SETUP_TOOLS.map(t=>t.id);
      d.progress={tools:workIds,pending:[...workIds]};
      d.active=true;d.ownerPid=process.pid;d.cancelRequested=false;d.requestId=requestId as string;d.requestKey=requestKey;this.save(d);
      this.controller=new AbortController();
      // Admission is short even while OS approval, a download or an app launch is pending.
      void this.work(d,operation as string,workIds,this.controller.signal).catch(()=>{
        d.active=false;d.rows=d.rows.map(r=>macSetupPending(r.state)?{...r,state:'failed',message:'결과를 확인하지 못했습니다. 다시 검사하세요.'}:r);this.save(d);
      });
      return this.status();
    },{...ONBOARDING_OPERATION_LOCK,label:'Mac preparation admission'});
  }
  private async work(d:Stored,operation:string,selected:MacSetupToolId[],signal:AbortSignal){
    this.deferred.clear();
    const cancelled=()=>signal.aborted||this.read().cancelRequested===true;
    const update=(row:MacSetupRow)=>{
      d.cancelRequested=this.read().cancelRequested;
      d.rows=d.rows.map(previous=>previous.id===row.id?row:previous);
      if(d.progress&&!macSetupPending(row.state))d.progress.pending=d.progress.pending.filter(id=>id!==row.id);
      this.save(d);
    };
    const current=(id:MacSetupToolId)=>d.rows.find(r=>r.id===id)!;
    const label=(id:MacSetupToolId)=>MAC_SETUP_TOOLS.find(t=>t.id===id)!.label;
    const turn=(id:MacSetupToolId)=>(value:MacSetupTurn|null)=>{
      const row=current(id);
      // A late report after the row settled must not bring a finished turn back.
      if(row.state!=='installing')return;
      update(value?{...withoutTurn(row),turn:value}:withoutTurn(row));
    };
    const tools=MAC_SETUP_TOOLS.filter(t=>selected.includes(t.id)).map(t=>t.id);
    const results=new Map<MacSetupToolId,Promise<MacSetupRow>>();
    const system=tools.filter(id=>MAC_SETUP_SYSTEM_TOOLS.includes(id));
    let systemJob:Promise<void>|null=null;
    const installSystem=operation==='start'&&this.effects.installSystem&&system.length
      ?(own:AbortSignal,report:(t:MacSetupTurn|null)=>void)=>systemJob??=this.effects.installSystem!(system,own,report)
      :undefined;
    const one=async(id:MacSetupToolId,install?:(own:AbortSignal,report:(t:MacSetupTurn|null)=>void)=>Promise<void>):Promise<MacSetupRow>=>{
      if(cancelled())return current(id);
      for(const dep of macSetupDependencies(id)){
        const before=results.get(dep);if(!before||operation!=='start')continue;
        const ready=await before;
        if(ready.state!=='installed'&&!cancelled()){
          // The prerequisite waits for the person; this tool is not attempted and will follow on the next press.
          const probed=await this.effects.probe(id).catch(()=>null);
          const row:MacSetupRow=probed&&probed.state!=='missing'?probed:{id,state:'missing',message:`${label(dep)} 준비가 끝나면 설치해요. 「이어하기」를 누르면 이어서 해요.`};
          update(row);return row;
        }
      }
      const control=new AbortController(),abort=()=>control.abort();
      signal.addEventListener('abort',abort,{once:true});this.rowControllers.set(id,control);
      try{
        update({id,state:'checking',message:'실제 설치·실행 상태 확인 중…'});
        let row=await this.effects.probe(id);
        if(operation==='start'&&row.state==='missing'&&!cancelled()){
          update({id,state:'installing',message:INSTALLING});
          await (install?install(control.signal,turn(id)):this.effects.install(id,control.signal,turn(id)));
          control.signal.throwIfAborted();
          update({id,state:'checking',message:'설치를 마쳤습니다. 실제로 실행되는지 확인하고 있어요.'});
          row=await this.effects.probe(id,control.signal);
          control.signal.throwIfAborted();
          if(row.state==='missing')row={id,state:'needs-action',message:'공식 설치 화면을 마친 뒤 다시 검사하세요. 설치 완료로 처리하지 않았습니다.'};
        }
        if(operation!=='inspect'&&id.endsWith('-app')&&row.state==='installed'&&!cancelled()){
          update({id,state:'checking',message:'앱 첫 실행 확인 중… macOS 승인창을 확인하세요.'});
          await this.effects.launch(id,control.signal);row=await this.effects.probe(id);
          if(row.state!=='running')row={...row,state:'needs-action',message:'앱 실행을 아직 확인하지 못했습니다. macOS 승인과 앱 화면을 확인한 뒤 다시 검사하세요.'};
        }
        update(withoutTurn(row));return row;
      }catch(error){
        const stopped=cancelled(),later=!stopped&&this.deferred.has(id);
        const diskFull=error instanceof Error&&(error.message===MAC_SETUP_DISK_FULL||(error as NodeJS.ErrnoException).code==='ENOSPC');
        // A shared installer can fail for one row after it already installed this one: report what really runs.
        const probed=stopped?null:await this.effects.probe(id).catch(()=>null);
        const row:MacSetupRow=probed&&(probed.state==='installed'||probed.state==='running')?probed
          :later?{id,state:probed?.state==='needs-action'?'needs-action':'missing',message:LATER}
          :{id,state:stopped?'cancelled':'failed',message:stopped?'중지했습니다. 설치된 것은 보존합니다. 다시 검사한 뒤 이어가세요.':
            diskFull?'저장 공간이 부족해 설치를 마치지 못했습니다. Mac에서 공간을 확보한 뒤 이 화면의 설치 버튼을 다시 누르세요.':'설치·실행을 확인하지 못했습니다. 공식 안내와 OS 승인창을 확인한 뒤 다시 검사하세요.'};
        update(row);return row;
      }finally{signal.removeEventListener('abort',abort);if(this.rowControllers.get(id)===control)this.rowControllers.delete(id);}
    };
    // The person's lane: everything that may put a window in front of them, one at a time.
    // Developer tools and Node.js share one password window, so they run together inside it.
    const personTools=tools.filter(id=>system.includes(id)||id==='hermes-app');
    const personLane=(async()=>{
      await Promise.all(system.map(id=>{const job=one(id,installSystem);results.set(id,job);return job;}));
      if(personTools.includes('hermes-app')){const job=one('hermes-app');results.set('hermes-app',job);await job;}
    })();
    // The AI's lane: independent downloads first, so a slot never waits on the person's turn.
    const queue=tools.filter(id=>!personTools.includes(id)).sort((a,b)=>macSetupDependencies(a).length-macSetupDependencies(b).length);
    const aiLane=Promise.all(Array.from({length:Math.min(MAC_SETUP_PARALLEL,queue.length)},async()=>{
      while(queue.length){const id=queue.shift()!;const job=one(id);results.set(id,job);await job;}
    }));
    await Promise.all([personLane,aiLane]);
    d.active=false;this.save(d);this.controller=null;
  }
}
