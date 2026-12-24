import type {OpsSentRequest} from './opsSentLedgerModel';
import type {OpsThreadLink} from './opsRequestProtocol';
import type {WorkroomThreadMessage,WorkroomThreadState,WorkroomThreadSummary} from './workroomThreadProtocol';

/**
 * A device room follows the 업무 스레드 the other Mac's OPS opened for a task (2026-11-08, the person's request: a room's
 * instruction runs at the project Workroom level like work threads, and the room keeps up with it). The links come from
 * `{operation:'threads'}` (src/opsRequestDispatch.ts); each thread is then read and answered through the ordinary
 * community Workroom thread route, as the 업무 스레드 window does.
 *
 * Bounded on purpose — every read is a community round trip to that Mac:
 * - links are read by themselves only for the newest few rows a worker took up in the last two weeks; older rows read
 *   them on a button;
 * - a row whose worker is still at it reads its links again now and then (it may open a thread later); a finished row
 *   reads them once;
 * - a thread card reads itself while its Workroom is still going and stops once it has an outcome.
 */
export const OPS_ROOM_THREAD_AUTO_ROWS=5;
export const OPS_ROOM_THREAD_LINK_POLL_MS=30_000;
export const OPS_ROOM_THREAD_READ_MS=20_000;
export const OPS_ROOM_THREAD_PREVIEW=3;
const AUTO_AGE_MS=14*24*60*60*1000;
const TAKEN_UP=new Set(['running','needs-attention','completed']);
const WORKING=new Set(['starting','running','needs-attention']);

/** The request IDs whose links the room reads without a click: the newest rows a worker took up. `rows` is oldest first. */
export function opsRoomThreadAutoRows(rows:readonly OpsSentRequest[],now:number):Set<string>{
  const out=new Set<string>();
  for(let i=rows.length-1;i>=0&&out.size<OPS_ROOM_THREAD_AUTO_ROWS;i--){
    const row=rows[i]!,state=row.receipt?.state;
    if(state&&TAKEN_UP.has(state)&&now-row.createdAt<=AUTO_AGE_MS)out.add(row.requestId);
  }
  return out;
}

/** Whether the row's worker may still open a thread, so its links are worth reading again. */
export const opsRoomThreadLinksMayGrow=(row:OpsSentRequest)=>WORKING.has(String(row.receipt?.state));

/** What the room keeps of a links answer. An older Mac answers `supported:false`: it simply has no threads to show. */
export interface OpsRoomThreadLinks {threads:OpsThreadLink[];supported:boolean}
export function opsRoomThreadLinks(value:Record<string,unknown>,requestId:string):OpsRoomThreadLinks{
  if(value.requestId!==requestId||!Array.isArray(value.threads))throw Error('업무 스레드 목록을 확인하지 못했습니다.');
  return {threads:value.threads as OpsThreadLink[],supported:value.supported!==false};
}

/** A thread card reads itself only while its Workroom has no outcome yet. */
export const opsRoomThreadLive=(state:WorkroomThreadState)=>state==='starting'||state==='running'||state==='needs-answer'||state==='unknown';
/** A reply is possible until the thread is marked closed (an answer to a finished thread asks for follow-up work). */
export const opsRoomThreadReplyable=(state:WorkroomThreadState)=>state!=='closed';

/**
 * The thread waits on the CLI's own choice screen (a folder trust or approval menu the Mac captured as a system question),
 * not on the AI. A typed answer is refused there (workroomThreadService `reply`): it is chosen on that Mac's Workroom
 * screen. The same test as the 업무 스레드 window (CommunityWorkspace `nativeQuestion`), including the exit notice that
 * ends it. A new project's first run is where this shows up: the CLI has never seen the folder.
 */
export function opsRoomThreadNativeQuestion(thread:Pick<WorkroomThreadSummary,'state'|'sessionId'>,messages:readonly WorkroomThreadMessage[]):boolean{
  if(thread.state!=='needs-answer')return false;
  const sorted=[...messages].sort((a,b)=>a.seq-b.seq),question=sorted.findLast(m=>m.kind==='question');
  if(question?.role!=='system')return false;
  return !sorted.some(m=>m.role==='system'&&m.kind==='notice'&&m.id===`exit_${thread.sessionId}`&&m.seq>question.seq);
}

/** The latest few messages, oldest first, the way the thread itself reads. */
export function opsRoomThreadPreview(messages:readonly WorkroomThreadMessage[],limit=OPS_ROOM_THREAD_PREVIEW):WorkroomThreadMessage[]{
  return [...messages].sort((a,b)=>a.seq-b.seq).slice(-limit);
}
const KIND_LABEL:Record<WorkroomThreadMessage['kind'],string>={request:'요청',reply:'답변',progress:'진행',question:'질문',result:'결과',notice:'안내'};
export function opsRoomThreadMessageLabel(message:WorkroomThreadMessage):string{
  if(message.role==='user')return message.kind==='request'?'요청':'내 답변';
  return KIND_LABEL[message.kind]??'안내';
}
