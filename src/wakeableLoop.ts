/**
 * A repeating job that an arrival can pull forward (Tailscale design C5, DESIGN §4.2-1).
 *
 * The community control poller and the OPS request tick used to wait out their period (0.6 s/3 s and 3 s) even when a
 * request from another Mac had just landed in this Mac's ledger. `wake()` runs the job now instead:
 *
 * - One run at a time. A wake during a run starts the next run as soon as this one ends: the run may have read its
 *   inbox before the new row was written. Wakes coalesce, so a burst of arrivals costs one extra run, not one each.
 * - A wake while waiting starts the run now, but never sooner than `minGapMs` after the last run ended, so a flood of
 *   arrivals cannot turn the loop into a busy loop.
 * - Before start() and after stop(), wake() does nothing.
 *
 * Exactly-once execution is not this loop's job: each row is claimed once in the ledger (`CommunityControlLedger.claim`,
 * the OPS store's queued state). This only decides when the job looks.
 */
export interface WakeableLoopTimers {
  set(run:()=>void,ms:number):unknown;
  clear(handle:unknown):void;
  now():number;
}

const realTimers:WakeableLoopTimers={
  set:(run,ms)=>{const timer=setTimeout(run,ms);(timer as {unref?:()=>void}).unref?.();return timer;},
  clear:handle=>clearTimeout(handle as ReturnType<typeof setTimeout>),
  now:()=>performance.now(),
};

export const WAKEABLE_LOOP_MIN_GAP_MS=50;

export class WakeableLoop {
  private timer:unknown=null;
  private dueAt:number|null=null;
  private running=false;
  private again=false;
  private started=false;
  private stopped=false;
  private lastEndedAt:number|null=null;
  /**
   * `run` reports its own failures (a throw is swallowed so the loop keeps going); `nextDelay` is the ordinary period,
   * read after each run.
   */
  constructor(private readonly run:()=>Promise<void>,private readonly nextDelay:()=>number,
    private readonly timers:WakeableLoopTimers=realTimers,private readonly minGapMs=WAKEABLE_LOOP_MIN_GAP_MS){}
  start(firstDelay:number):void{
    if(this.started||this.stopped)return;
    this.started=true;
    this.arm(firstDelay);
  }
  wake():void{
    if(!this.started||this.stopped)return;
    if(this.running){this.again=true;return;}
    const now=this.timers.now();
    const at=this.lastEndedAt===null?now:Math.max(now,this.lastEndedAt+this.minGapMs);
    if(this.timer!==null&&this.dueAt!==null&&this.dueAt<=at)return;
    this.arm(at-now);
  }
  stop():void{
    this.stopped=true;
    if(this.timer!==null)this.timers.clear(this.timer);
    this.timer=null;this.dueAt=null;
  }
  private arm(ms:number):void{
    if(this.timer!==null)this.timers.clear(this.timer);
    const delay=Math.max(0,ms);
    this.dueAt=this.timers.now()+delay;
    this.timer=this.timers.set(()=>{this.timer=null;this.dueAt=null;void this.tick();},delay);
  }
  private async tick():Promise<void>{
    if(this.stopped||this.running)return;
    this.running=true;this.again=false;
    try{await this.run();}catch{/* the job logs its own failures */}
    finally{this.running=false;this.lastEndedAt=this.timers.now();}
    if(this.stopped)return;
    const again=this.again;this.again=false;
    this.arm(again?this.minGapMs:this.nextDelay());
  }
}
