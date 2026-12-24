/**
 * The 선임 lease from this Mac's side (PLAN 4-1, P2 item 6, 2026-11-29). The installed app's sidecar asks for the lease every
 * 20 s while it is in a community; the database decides who holds it (src/communitySeatSql.ts). Everything else reads the
 * last answer: the 전체방 router sends a post that names nobody to the holder. Browser-safe types only; no node imports.
 */
import type {InboxHealth,MainLinkHealth} from './deviceHealth';

export const SENIOR_LEASE_TICK_MS=20_000;
/** After 「the migration is not applied」 the lease is asked again this much later, not every tick. */
export const SENIOR_LEASE_SCHEMA_RETRY_MS=10*60_000;
/** A read older than this says nothing about who leads now (the lease itself lasts 60 s). */
export const SENIOR_SNAPSHOT_FRESH_MS=75_000;

export interface CommunitySeat {seatId:string;number:number;alias:string|null;deviceId:string|null;assignedAt:string|null}
export interface CommunitySeatRetired {deviceId:string;seatId:string;number:number;retiredAt:string}
export interface CommunitySeatReply {
  roomId:string;deviceId:string;seats:CommunitySeat[];retired:CommunitySeatRetired[];
  senior:{candidates:string[];revision:string;holderDeviceId:string|null;epoch:number;expiresAt:string|null};
}
/**
 * - `off`: nobody is listed as 선임 — a post that names nobody goes to every OPS that can answer, as before.
 * - `held`: a Mac leads; `self` when it is this one.
 * - `asleep`: candidates are listed but none is asking for the lease (all off).
 */
export type SeniorState=
  |{state:'off'}
  |{state:'asleep';seat:CommunitySeat|null}
  |{state:'held';deviceId:string;self:boolean;seat:CommunitySeat|null;epoch:number};

const text=(v:unknown,max=200)=>typeof v==='string'&&v.length<=max?v:null;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The database's answer, read strictly: a malformed one is no answer. */
export function normalizeCommunitySeatReply(value:unknown):CommunitySeatReply|null{
  const v=value as Record<string,any>|null;
  if(!v||typeof v!=='object'||!UUID.test(String(v.roomId))||!text(v.deviceId)||!Array.isArray(v.seats)||!v.senior||typeof v.senior!=='object')return null;
  const seats:CommunitySeat[]=[];
  for(const s of v.seats){
    if(!s||!UUID.test(String(s.seatId))||!Number.isInteger(s.number)||s.number<1||s.number>99)return null;
    seats.push({seatId:s.seatId,number:s.number,alias:text(s.alias,40),deviceId:text(s.deviceId),assignedAt:text(s.assignedAt,64)});
  }
  const retired:CommunitySeatRetired[]=(Array.isArray(v.retired)?v.retired:[]).flatMap((r:any)=>
    r&&text(r.deviceId)&&UUID.test(String(r.seatId))&&Number.isInteger(r.number)?[{deviceId:r.deviceId,seatId:r.seatId,number:r.number,retiredAt:String(r.retiredAt??'')}]:[]);
  const sr=v.senior,candidates=Array.isArray(sr.candidates)?sr.candidates.filter((c:unknown)=>UUID.test(String(c))):[];
  if(!UUID.test(String(sr.revision))||!Number.isSafeInteger(Number(sr.epoch)))return null;
  return {roomId:v.roomId,deviceId:v.deviceId,seats,retired,
    senior:{candidates,revision:sr.revision,holderDeviceId:text(sr.holderDeviceId),epoch:Number(sr.epoch),expiresAt:text(sr.expiresAt,64)}};
}

/**
 * The seat screen's and 반납 점검's fresh read (the route's `seats` with `fresh:true`), told apart (2026-12-12):
 * - `outside`: this device is in no community (`COMMUNITY_SEAT_COMMUNITY_REQUIRED`) — it holds no seat to give back;
 * - `read`: the database answered and the answer parsed;
 * - `malformed`: it answered something that did not parse — the last snapshot says nothing about now.
 * Any other failure throws as before. `accept` keeps a parsed answer as the lease's snapshot.
 */
export type CommunitySeatFreshRead='read'|'outside'|'malformed';
export async function freshCommunitySeatRead(read:()=>Promise<unknown>,accept:(value:unknown)=>CommunitySeatReply|null):Promise<CommunitySeatFreshRead>{
  let value:unknown;
  try{value=await read();}
  catch(error){if((error as {code?:unknown}|null)?.code==='COMMUNITY_SEAT_COMMUNITY_REQUIRED')return 'outside';throw error;}
  return accept(value)?'read':'malformed';
}

export function seniorState(reply:CommunitySeatReply|null):SeniorState{
  if(!reply||!reply.senior.candidates.length)return {state:'off'};
  const seatOf=(deviceId:string|null)=>reply.seats.find(s=>s.deviceId!==null&&s.deviceId===deviceId)??null;
  const h=reply.senior.holderDeviceId;
  if(!h){
    const first=reply.seats.find(s=>s.seatId===reply.senior.candidates[0])??null;
    return {state:'asleep',seat:first};
  }
  return {state:'held',deviceId:h,self:h===reply.deviceId,seat:seatOf(h),epoch:reply.senior.epoch};
}
/** 「1호」, or the seat's alias with its number: 「3호 · 회사」. */
export function seatLabel(seat:CommunitySeat):string{return seat.alias?`${seat.number}호 · ${seat.alias}`:`${seat.number}호`;}

/**
 * How long a Mac that leads keeps the lease while it cannot show it receives (2026-12-06, D1). A refused inbox read that the
 * next 3-second poll gets past is routine, and handing the lease on for one leaves the room with no 선임 (every post that names
 * nobody refused) until this Mac asks again, while each lower candidate waits out the SQL's 45 s `v_alive`.
 */
export const SENIOR_UNSTEADY_GRACE_MS=45_000;
/**
 * Whether this Mac can do a 선임's work now (2026-12-06, F3): take the posts that name nobody and ask for the hall report.
 * Both need its own OPS to receive — the Main link Main serves still open, and its control inbox read inside the community
 * over the relay. On 12-05 a Mac whose Main link closed at an app update kept the lease for ~85 minutes while it could hear
 * nothing; the Main link is not re-made until the app is reopened.
 * - `ready`: it can.
 * - `deaf`: not until the app is reopened — the Main link is not ready (closed, absent or going away), or the inbox is read
 *   only from the database (no Control link at start). A lead hands the lease on at once.
 * - `unsteady`: may pass by itself — no inbox read yet, not inside the room on the last read, or the last 'agent' inbox read
 *   was refused. A lead keeps the lease for SENIOR_UNSTEADY_GRACE_MS; a Mac that does not lead does not ask for it.
 * OPS work, the 선임's work, arrives on the 'agent' inbox (only remote Teams uses 'teams'), so a refused 'teams' read alone
 * changes nothing here, though /api/device-health still says it cannot receive everything.
 */
export type SeniorEligibility='ready'|'unsteady'|'deaf';
export function seniorEligibility(input:{mainLink:MainLinkHealth;inbox:InboxHealth;shuttingDown?:boolean}):SeniorEligibility{
  if(input.shuttingDown===true||input.mainLink!=='ready'||input.inbox.via==='database')return 'deaf';
  if(input.inbox.state!=='inside'||input.inbox.via!=='relay')return 'unsteady';
  return input.inbox.failed.some(purpose=>purpose!=='teams')?'unsteady':'ready';
}

export interface SeniorLeaseDeps {
  call(operation:'read'|'lease-renew'|'lease-release'):Promise<unknown>;
  /**
   * Only the installed app's sidecar that can receive asks for the lease (seniorEligibility); otherwise it only reads.
   * `true`/`false` stand for `ready`/`deaf`: a dev server, which never takes OPS work, answers false.
   */
  canLead():SeniorEligibility|boolean;
  now?():number;
  log?(line:string):void;
}
export class CommunitySeniorLease {
  private reply:CommunitySeatReply|null=null;private at=0;private retryAt=0;private running:Promise<void>|null=null;
  private leading=false;
  /** When this Mac was first seen `unsteady` with no `ready` look since; null otherwise. */
  private unsteadySince:number|null=null;
  constructor(private readonly deps:SeniorLeaseDeps){}
  private now(){return this.deps.now?.()??Date.now();}
  /**
   * Whether this Mac may ask for the lease, or keep the one it holds (`holds`), now. `deaf` never. `unsteady` only to keep a
   * held lease, until every look for SENIOR_UNSTEADY_GRACE_MS has been unsteady; one `ready` look starts that count again.
   */
  private mayLead(holds:boolean):boolean{
    const answer=this.deps.canLead(),eligibility:SeniorEligibility=answer===true?'ready':answer===false?'deaf':answer;
    if(eligibility!=='unsteady'){this.unsteadySince=null;return eligibility==='ready';}
    const now=this.now();this.unsteadySince??=now;
    return holds&&now-this.unsteadySince<SENIOR_UNSTEADY_GRACE_MS;
  }
  /** The last answer while it is fresh; null outside a community, before the first answer, or when it is stale. */
  snapshot():CommunitySeatReply|null{return this.reply&&this.now()-this.at<=SENIOR_SNAPSHOT_FRESH_MS?this.reply:null;}
  state():SeniorState{return seniorState(this.snapshot());}
  /** Keep a reply another path read (a seat change on the app screen), so the router sees it at once. */
  accept(value:unknown){const r=normalizeCommunitySeatReply(value);if(r){this.reply=r;this.at=this.now();}return r;}
  /**
   * Whether this Mac may act as 선임 at this moment: it holds the lease by the last fresh answer and can still lead. A passing
   * blip keeps it true, so the hall report's `active()` does not turn its fan-out targets into unknown outcomes for one poll.
   */
  leadsNow():boolean{const s=this.state();return s.state==='held'&&s.self&&this.mayLead(true);}
  tick():Promise<void>{
    if(this.running)return this.running;
    this.running=(async()=>{
      if(this.now()<this.retryAt)return;
      try{
        const canLead=this.mayLead(this.leading);
        // A Mac that holds the lease but can no longer receive hands it on now (deaf, or unsteady past the grace), instead of
        // keeping it renewed or making the next candidate wait for it to run out. A failed release is asked again on the next
        // tick: the read below still names this Mac, so `leading` stays true.
        if(!canLead&&this.leading){
          try{await this.deps.call('lease-release');this.leading=false;this.deps.log?.('[Senior] 이 Mac은 지금 다른 기기의 작업을 받을 수 없어 선임을 내려놓았습니다');}
          catch{/* It runs out by itself within a minute. */}
        }
        const r=normalizeCommunitySeatReply(await this.deps.call(canLead?'lease-renew':'read'));
        if(!r){this.reply=null;return;}
        this.reply=r;this.at=this.now();
        const lead=r.senior.holderDeviceId===r.deviceId;
        if(lead!==this.leading){this.leading=lead;this.deps.log?.(`[Senior] ${lead?'이 Mac이 선임입니다':'이 Mac은 선임이 아닙니다'} (epoch ${r.senior.epoch})`);}
      }catch(error){
        const code=(error as {code?:string})?.code;
        if(code==='COMMUNITY_SEAT_COMMUNITY_REQUIRED'||code==='COMMUNITY_SEAT_DENIED'){this.reply=null;return;}
        if(code==='COMMUNITY_SEAT_SCHEMA_UPGRADE_REQUIRED'){this.reply=null;this.retryAt=this.now()+SENIOR_LEASE_SCHEMA_RETRY_MS;return;}
        // A failed read keeps the last answer until it goes stale; nothing else changes.
      }
    })().finally(()=>{this.running=null;});
    return this.running;
  }
  /** On shutdown: hand the lease on now instead of making the next candidate wait for it to run out. */
  async release(){
    if(!this.leading)return;
    try{await this.deps.call('lease-release');}catch{/* It runs out by itself within a minute. */}
    this.leading=false;
  }
}

/**
 * What a post that names nobody carries to the 선임's OPS (PLAN 4-1, P2 item 5). The receiving OPS is told it judges for the
 * whole 전체방: answer, or hand parts to other OPS — at most three hand-offs for one post — and a question stays read-only.
 * The cap is the 선임's instruction; the receiving Mac does not count the hand-offs.
 */
export const SENIOR_HANDOFF_LIMIT=3;
export function seniorPostHeader(mode:'ask'|'task'):string{
  return `[전체방 · 선임에게 온 글 — 이 Mac의 아젠투지가 선임으로서 받습니다. 직접 답하거나, 필요하면 다른 기기 OPS에 나눠 맡기세요(이 글 하나에 최대 ${SENIOR_HANDOFF_LIMIT}번, 넘으면 멈추고 사람에게 물어보세요).${mode==='ask'?' 질문이므로 읽기 전용으로 답하세요.':''}]\n`;
}
export function seniorPostText(mode:'ask'|'task',text:string):string{return seniorPostHeader(mode)+text;}
/** The room shows only what the person wrote. */
export function seniorPostWords(text:string):string{
  const m=/^\[전체방 · 선임에게 온 글 — [^\n]*\]\n/.exec(text);
  return m?text.slice(m[0].length):text;
}
