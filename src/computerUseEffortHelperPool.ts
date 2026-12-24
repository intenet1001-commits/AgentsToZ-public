import {EFFORT_HELPERS,effortHelperJobInstruction,type EffortHelperAgent,type EffortHelperDelivery,type EffortHelperDispatcher,type EffortHelperJobView} from './computerUseEffortHelper';

/**
 * The two 에포트 도우미 Workrooms in OPS (src/computerUseEffortHelper.ts): one Claude CLI and one Codex CLI, kept up
 * while desktop effort auto can work on this Mac (the person's choice, 2026-11-16: «상시로 2개 떠있게 … 하는 일은 단순한데»).
 *
 * An idle helper is started without a prompt, so it makes no model call until a job comes; every job carries the whole
 * role. A helper that is not running is started with its job as the launch prompt (the CLI shows a trust or login screen
 * first, if any, and only then reads it), never typed into a CLI that is still starting. Nothing is typed into a screen
 * that waits for an answer (a trust, permission or login question): that job is not sent.
 *
 * A helper that ended (the person closed it, or it crashed) is started again only when a job needs it or the switch is
 * turned on again — there is no timer that restarts what a person closed. Delivery outcomes are never retried: the
 * effort service (computerUseEffort.ts) counts an unknown one as sent and a new phase makes a new job.
 */
export interface EffortHelperPoolDeps{
  /** Null when helpers can work here (macOS, Control, Computer Use and the effort switch on); else why not, for the person. */
  ready():string|null;
  /** The OPS project's id, or null without a ready OPS folder. */
  ops():string|null;
  start(agent:EffortHelperAgent,targetId:string,prompt?:string):Promise<string>;
  running(sessionId:string):boolean;
  /** True when the session's screen waits for an answer (trust, permission, login) or cannot be read. */
  awaitsAnswer(sessionId:string,targetId:string):Promise<boolean>;
  /** Types the text and Enter as one host submission; throws with `code` …NOT_SENT when nothing was typed. */
  send(sessionId:string,text:string,submissionId:string):Promise<void>;
  close(sessionId:string):Promise<void>;
  id():string;
  now?():number;
  sleep?(ms:number):Promise<void>;
}
/** A CLI started without a prompt is not typed into before this: its input box may not be drawn yet. */
export const EFFORT_HELPER_BOOT_MS=20_000;
type Slot={sessionId?:string;targetId?:string;starting?:Promise<string|null>;error?:string;startedAt?:number;startedOnce?:boolean};
export class EffortHelperPool implements EffortHelperDispatcher{
  private slots=new Map<EffortHelperAgent,Slot>(EFFORT_HELPERS.map(agent=>[agent,{}]));
  constructor(private deps:EffortHelperPoolDeps){}
  private now(){return this.deps.now?.()??Date.now();}
  /** Why a boundary cannot be handed over now (said to the asking AI instead of making a job that would only fail). */
  unavailable():string|null{
    const ready=this.deps.ready();if(ready)return ready;
    return this.deps.ops()?null:'OPS 운영 폴더가 없어 도우미 워크룸을 열 수 없습니다. 이 대화의 에포트는 사람이 바꿉니다.';
  }
  owns(sessionId:string){return [...this.slots.values()].some(s=>s.sessionId===sessionId);}
  status(){return EFFORT_HELPERS.map(agent=>{const s=this.slots.get(agent)!;
    const state=s.starting?'starting':s.sessionId&&this.deps.running(s.sessionId)?'running':'stopped';
    return {agent,state,...(state==='running'&&s.sessionId?{sessionId:s.sessionId}:{}),...(s.error?{error:s.error}:{})};});}
  /**
   * Starts every helper that is not running, without a job (the switch was turned on). With `boot` (the app's own retries
   * after launch) a helper that already started once is left alone: if the person closed it, it stays closed.
   * Returns why a helper could not start (not ready here, or its start failed), or null when both are up.
   */
  async ensure(options:{boot?:boolean}={}):Promise<string|null>{
    const why=this.unavailable();if(why)return why;
    await Promise.all(EFFORT_HELPERS.map(agent=>options.boot&&this.slots.get(agent)!.startedOnce?null:this.running(agent)??this.start(agent)));
    const failed=EFFORT_HELPERS.map(agent=>this.slots.get(agent)!).find(s=>!s.startedOnce&&s.error);
    return failed?.error??null;
  }
  /** True once each helper has started since the app launched (the boot retries stop). */
  booted(){return EFFORT_HELPERS.every(agent=>this.slots.get(agent)!.startedOnce);}
  /** The switch went off, or the app stops: the helpers close (their memory is not saved — they hold nothing to keep). */
  async stop(){
    await Promise.all(EFFORT_HELPERS.map(async agent=>{const s=this.slots.get(agent)!;const id=s.sessionId;s.sessionId=undefined;s.targetId=undefined;
      if(id&&this.deps.running(id))await this.deps.close(id).catch(()=>{});}));
  }
  private running(agent:EffortHelperAgent){const s=this.slots.get(agent)!;return s.sessionId&&this.deps.running(s.sessionId)?s.sessionId:null;}
  private start(agent:EffortHelperAgent,prompt?:string):Promise<string|null>{
    const s=this.slots.get(agent)!;if(s.starting)return s.starting;
    const targetId=this.deps.ops();if(!targetId)return Promise.resolve(null);
    s.starting=this.deps.start(agent,targetId,prompt).then(id=>{s.sessionId=id;s.targetId=targetId;s.error=undefined;s.startedAt=this.now();s.startedOnce=true;return id;},
      error=>{s.error=error instanceof Error?error.message.slice(0,200):String(error).slice(0,200);return null;}).finally(()=>{s.starting=undefined;});
    return s.starting;
  }
  async dispatch(job:EffortHelperJobView):Promise<EffortHelperDelivery>{
    if(this.unavailable())return 'not-sent';
    const s=this.slots.get(job.helper)!,text=effortHelperJobInstruction(job.jobId);
    // An idle start already on its way: wait for it (and any that began meanwhile), then type as into a running helper.
    // No await lies between this loop and the start below, so a start without the job cannot slip in between.
    while(s.starting)await s.starting;
    const id=this.running(job.helper);
    if(!id){
      // Started with the job as its launch prompt: the start itself is the delivery.
      const started=await this.start(job.helper,text);
      return started?'sent':'not-sent';
    }
    const boot=EFFORT_HELPER_BOOT_MS-(this.now()-(s.startedAt??0));
    if(boot>0)await (this.deps.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms))))(boot);
    if(!this.deps.running(id))return 'not-sent';
    if(await this.deps.awaitsAnswer(id,s.targetId!).catch(()=>true))return 'not-sent';
    try{await this.deps.send(id,text,this.deps.id());return 'sent';}
    catch(error){return (error as {code?:string})?.code==='AGENTSTOZ_USE_WORKROOM_INSTRUCTION_NOT_SENT'?'not-sent':'unknown';}
  }
}
