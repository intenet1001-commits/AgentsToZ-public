import {createHash} from 'node:crypto';
import {lstatSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {withLocalRegularFile} from './localMetadataFile';
import {parseChatGptThreadTitles} from './contextSessionMetadata';
import {isInternalContextSessionSource} from './contextSessionVisibility';
import {classifyWorkroomEffort,workroomEffortBoost,workroomEffortRequestText,type WorkroomEffortTier} from './workroomEffortPolicy';
import {CLAUDE_EFFORT_APP,CODEX_EFFORT_APP,ORCA_EFFORT_APP} from './computerUseEffortDesktopSelection';
import {codexUserRequest} from './computerUseEffortCodexTurn';
import {claudeHumanRequest,type ClaudeTranscriptFront} from './computerUseEffortClaudeTurn';
import type {EffortAttentionCode} from './computerUseEffortAttention';

/**
 * 앱 에포트 자동 조절 — 아젠투지가 스스로 경계를 넣는다 (effort coverage audit slice 2, 2026-12-13).
 *
 * A desktop app conversation used to change its effort only when the AI inside it sent a boundary in time; a conversation
 * whose AI did not (or could not: no AgentsToZ MCP there) never changed. AgentsToZ already reads those apps' own local records
 * for next-turn proof (src/computerUseEffortCodexTurn.ts, src/computerUseEffortClaudeTurn.ts). This module follows the same
 * records for a request the person sent and that has ended, classifies the request locally (classifyWorkroomEffort — no AI
 * call), and hands the tier to the existing helper path (ComputerUseRuntime.queueHostDesktopEffort → queueHostBoundary), so
 * the change applies from that conversation's next request.
 *
 * - The request's text is read into memory only to classify it at the row it appears in; only the tier is kept (no text in
 *   the job, the ledger, a log or a file).
 * - Each ended request is acted on at most once: its key (app, record, turn) is remembered, and its requestId is derived from
 *   app, conversation and turn, so the effort workflow finds the same job for it. A result that is not known is never resent.
 * - Only requests that ended after AgentsToZ began reading (and within FRESH_MS) count: the first read of a file is its
 *   baseline, and turning desktop auto off forgets everything, so turning it on again starts afresh.
 * - The conversation's visible name is taken only where the record proves it: one record, one current title, no other
 *   record with that title among all the app's records the index knows (not only the followed ones; a title row is
 *   searched through the whole file). Orca's chats share a project's name, so an Orca request is never named. Until then
 *   the request waits up to NAME_WAIT_MS (a new chat is named after its first reply); after that it is held with
 *   「대화 이름을 확인하지 못함」 in the attention ledger, never guessed.
 * - The request is handed over once its turn has ended, so the conversation's AI is idle: the helper still checks on screen
 *   that it is not running, that the composer is empty, the picker closed and the app in front, and holds otherwise.
 */
/** `boost`: the request needs more than high (workroomEffortBoost); used only while the Mac's 「더 올리기」 is on. */
export interface HostTurn{turnId:string;tier:WorkroomEffortTier;boost?:'xhigh'|'max';endedAt:number}
/** What a reader keeps for one record file between reads (never a request's text). */
export interface HostRecordState{record?:string;ignored?:boolean;pending?:{turnId:string;tier?:WorkroomEffortTier;boost?:'xhigh'|'max';startedAt:number};title?:string;
  /** Claude transcripts: a row of this reader's front was seen (a transcript of another front never counts for a name). */
  front?:boolean}
export interface DesktopTurnReader{
  readonly bundleId:string;
  /** Recent record files of this app, newest first. */
  files():Promise<readonly string[]>|readonly string[];
  /** First sight of a file: its record id, or null to leave the file alone (another app's, an internal thread). */
  open(path:string):string|null;
  /** Complete rows appended since the last read (the first read: the file's tail). Returns the requests that ended. */
  rows(lines:readonly string[],state:HostRecordState):HostTurn[];
  /** The record's visible conversation name, only when proven unique; else null. `all`: every record this reader follows. */
  name(state:HostRecordState,all:readonly HostRecordState[]):string|null;
}
/**
 * A record source that is not a growing file: Paseo keeps each conversation as an agent of its local daemon
 * (src/computerUseEffortPaseoTurn.ts). Polled on every scan; it keeps its own baseline (the first poll returns nothing).
 */
export interface DesktopTurnPoller{
  readonly bundleId:string;
  /** Requests that ended since the last poll (`turn`), or a request that could not be read (`note`). `record` is the
   *  conversation's stable id. `waiting`: this poller's records still waiting for a proven name (refresh their names). */
  poll(waiting:readonly string[]):Promise<readonly {record:string;turn?:HostTurn;note?:EffortAttentionCode}[]>;
  /** The record's visible name from the poller's latest read, only when proven unique; else null. */
  name(record:string):string|null;
  /** Forget everything (desktop auto turned off): the next poll is a new baseline. */
  reset():void;
}
export interface DesktopHostEffortTarget{
  /** Desktop auto is on here (ComputerUseRuntime.hostDesktopEffortActive). Off: nothing is read and everything is forgotten. */
  active():boolean;
  queue(input:{requestId:string;bundleId:string;conversation:string;level:WorkroomEffortTier;boost?:'xhigh'|'max'}):unknown;
  note(input:{code:EffortAttentionCode;bundleId:string;conversation?:string}):void;
}

/** One request's requestId: the same app, conversation and turn always give the same id (never resent). */
export function hostTurnRequestId(bundleId:string,conversation:string,turnId:string):string{
  return 'host_'+createHash('sha256').update(JSON.stringify([bundleId,conversation,turnId])).digest('hex').slice(0,32);
}
/** The tier a request asks for, read from its text only here; null for nothing to decide from (a slash command, empty). */
export function hostRequestTier(text:string):WorkroomEffortTier|null{return classifyWorkroomEffort(workroomEffortRequestText(text))?.tier??null;}
/** The tier and, for a high request that needs more, its boost (xhigh/max). Null for nothing to decide from. */
export function hostRequestLevel(text:string):{tier:WorkroomEffortTier;boost?:'xhigh'|'max'}|null{
  const words=workroomEffortRequestText(text),tier=classifyWorkroomEffort(words)?.tier;
  if(!tier)return null;
  const boost=tier==='high'?workroomEffortBoost(words)?.level:undefined;
  return {tier,...(boost?{boost}:{})};
}
/** A request's level on its pending turn. The latest message of the turn decides (2026-12-16: a Codex Desktop turn ran for two
 *  hours while the person sent six more messages into it; the first message alone sized the next request). */
function setLevel(pending:NonNullable<HostRecordState['pending']>,text:string){
  const level=hostRequestLevel(text);if(!level)return;
  pending.tier=level.tier;if(level.boost)pending.boost=level.boost;else delete pending.boost;
}

const TAIL_BYTES=256*1024,READ_CAP=8*1024*1024,KEPT_KEYS=1024,KEPT_FILES=64;
/** A request that ended longer ago than this is not acted on (a file first seen late, a long gap between reads). */
export const HOST_TURN_FRESH_MS=10*60_000;
/** How long an ended request waits for its conversation's name to be proven. */
export const HOST_TURN_NAME_WAIT_MS=45_000;
/** The recent-files list is read at most this often; between, only the files already followed are checked. */
export const HOST_TURN_DISCOVER_MS=60_000;

/** `head`: first seen after the baseline, so the whole file is new to the trigger and its first read starts at byte 0. */
type Followed={reader:DesktopTurnReader;path:string;device:number;inode:number;offset:number;partial?:boolean;head?:boolean;state:HostRecordState};
/** `owner`: the followed file's key or the poller's record key; a newer request of the same owner replaces its wait. */
type Waiting={owner:string;bundleId:string;name:()=>string|null;turn:HostTurn;until:number;record?:string};

function readRange(fd:number,offset:number,size:number):Buffer|null{
  const bytes=Buffer.alloc(size);
  for(let read=0;read<size;){const n=readSync(fd,bytes,read,size-read,offset+read);if(!n)return null;read+=n;}
  return bytes;
}

export class DesktopEffortHostTrigger{
  private followed=new Map<string,Followed>();
  private handled:string[]=[];private handledSet=new Set<string>();
  private waiting:Waiting[]=[];
  private startedAt?:number;private discoveredAt=-Infinity;private scanning=false;private baselined=false;
  constructor(private readers:readonly DesktopTurnReader[],private target:DesktopHostEffortTarget,private now:()=>number=Date.now,
    private pollers:readonly DesktopTurnPoller[]=[]){}
  /** Forget everything: the next read is a new baseline. */
  reset(){
    this.followed.clear();this.handled=[];this.handledSet.clear();this.waiting=[];this.startedAt=undefined;this.discoveredAt=-Infinity;this.baselined=false;
    for(const poller of this.pollers){try{poller.reset();}catch{/* a poller that cannot reset starts afresh on its own */}}
  }
  /** One pass: new rows of the followed files, then the requests that ended. Never overlaps itself. */
  async scan():Promise<void>{
    if(this.scanning)return;
    let active=false;try{active=this.target.active();}catch{active=false;}
    if(!active){this.reset();return;}
    this.scanning=true;
    try{
      const now=this.now();this.startedAt??=now;
      if(now-this.discoveredAt>=HOST_TURN_DISCOVER_MS){this.discoveredAt=now;await this.discover();}
      for(const followed of [...this.followed.values()]){
        let turns:HostTurn[]=[];
        try{turns=this.follow(followed);}catch{turns=[];}
        const fresh=turns.filter(turn=>turn.endedAt>=this.startedAt!&&this.now()-turn.endedAt<=HOST_TURN_FRESH_MS);
        // Only the latest request of a record decides its next one; earlier ones in the same read are passed over.
        for(const turn of fresh.slice(0,-1))this.remember(this.key(followed,turn));
        const latest=fresh.at(-1);
        if(latest&&!this.handledSet.has(this.key(followed,latest))){
          this.remember(this.key(followed,latest));
          const owner=JSON.stringify([followed.reader.bundleId,followed.path]),{reader,state}=followed;
          this.wait({owner,bundleId:reader.bundleId,turn:latest,until:this.now()+HOST_TURN_NAME_WAIT_MS,
            name:()=>reader.name(state,[...this.followed.values()].filter(f=>f.reader===reader).map(f=>f.state))});
        }
      }
      for(const poller of this.pollers){
        let rows:readonly {record:string;turn?:HostTurn;note?:EffortAttentionCode}[]=[];
        const waiting=this.waiting.filter(w=>w.bundleId===poller.bundleId&&w.record!==undefined).map(w=>w.record!);
        try{rows=await poller.poll(waiting);}catch{rows=[];}
        for(const row of rows){
          if(row.note){try{this.target.note({code:row.note,bundleId:poller.bundleId});}catch{/* the ledger is best effort */}continue;}
          const turn=row.turn;
          if(!turn||turn.endedAt<this.startedAt!||this.now()-turn.endedAt>HOST_TURN_FRESH_MS)continue;
          const key=JSON.stringify([poller.bundleId,row.record,turn.turnId]);
          if(this.handledSet.has(key))continue;
          this.remember(key);
          this.wait({owner:JSON.stringify([poller.bundleId,'record',row.record]),bundleId:poller.bundleId,record:row.record,turn,
            until:this.now()+HOST_TURN_NAME_WAIT_MS,name:()=>poller.name(row.record)});
        }
      }
      this.settleWaiting();
    }finally{this.scanning=false;}
  }
  private key(f:Followed,turn:HostTurn){return JSON.stringify([f.reader.bundleId,f.state.record??f.path,turn.turnId]);}
  private wait(entry:Waiting){this.waiting=this.waiting.filter(w=>w.owner!==entry.owner);this.waiting.push(entry);}
  private remember(key:string){
    if(this.handledSet.has(key))return;
    this.handled.push(key);this.handledSet.add(key);
    while(this.handled.length>KEPT_KEYS)this.handledSet.delete(this.handled.shift()!);
  }
  private settleWaiting(){
    const still:Waiting[]=[];
    for(const w of this.waiting){
      let name:string|null=null;
      try{name=w.name();}catch{name=null;}
      if(name){
        // Handed over once. The effort workflow records its own refusals; an error here is not retried.
        try{const queued=this.target.queue({requestId:hostTurnRequestId(w.bundleId,name,w.turn.turnId),bundleId:w.bundleId,conversation:name,level:w.turn.tier,...(w.turn.boost?{boost:w.turn.boost}:{})});
          if(queued instanceof Promise)queued.catch(()=>{/* recorded or unknown: never resent */});}catch{/* recorded or unknown: never resent */}
      }else if(this.now()>=w.until){
        try{this.target.note({code:'conversation-unconfirmed',bundleId:w.bundleId});}catch{/* the ledger is best effort */}
      }else still.push(w);
    }
    this.waiting=still;
  }
  private async discover(){
    for(const reader of this.readers){
      let files:readonly string[]=[];
      try{files=(await reader.files()).slice(0,KEPT_FILES);}catch{continue;}
      const keep=new Set(files);
      for(const [key,f] of this.followed)if(f.reader===reader&&!keep.has(f.path)&&!this.waiting.some(w=>w.owner===key))this.followed.delete(key);
      for(const path of files){
        const key=JSON.stringify([reader.bundleId,path]);
        if(this.followed.has(key))continue;
        let record:string|null=null;try{record=reader.open(path);}catch{record=null;}
        const state:HostRecordState=record?{record}:{ignored:true};
        // A file of the baseline starts at its tail: its requests ended before AgentsToZ began reading. A file first seen later is
        // read from its start (real run v4351, 2026-12-13: a new Codex chat's record was ~300 KB before its first request ended,
        // its tools and instructions written first, so a tail read began after the request's start and the request was lost).
        // A resumed old chat entering the list is read whole too, up to READ_CAP; its old requests are past FRESH_MS.
        this.followed.set(key,{reader,path,device:-1,inode:-1,offset:-1,...(this.baselined?{head:true}:{}),state});
      }
    }
    this.baselined=true;
  }
  /** Reads the rows appended since the last read (whole rows only) and hands them to the reader. */
  private follow(f:Followed):HostTurn[]{
    if(f.state.ignored)return [];
    // Most followed files did not grow since the last read: a stat, not an open (the scan runs every few seconds).
    if(f.offset>=0){const seen=lstatSync(f.path,{throwIfNoEntry:false});if(seen&&seen.dev===f.device&&seen.ino===f.inode&&seen.size===f.offset)return [];}
    const lines=withLocalRegularFile(f.path,(fd,stat)=>{
      if(f.offset<0||stat.dev!==f.device||stat.ino!==f.inode||stat.size<f.offset){
        f.device=stat.dev;f.inode=stat.ino;f.offset=f.head&&f.offset<0?0:Math.max(0,stat.size-TAIL_BYTES);f.head=undefined;f.state.pending=undefined;f.partial=f.offset>0;
      }
      // A burst larger than the cap (a huge tool output) is skipped: its request, if any, is passed over, never guessed.
      if(stat.size-f.offset>READ_CAP){f.offset=stat.size-READ_CAP;f.state.pending=undefined;f.partial=true;}
      if(stat.size===f.offset)return [];
      const start=f.offset,bytes=readRange(fd,start,stat.size-start);
      if(!bytes)return [];
      const end=bytes.lastIndexOf(10);
      if(end<0)return [];
      const rows=bytes.subarray(0,end).toString('utf8').split('\n');
      // A read that does not begin at a row boundary drops its first, partial row.
      if(f.partial){rows.shift();f.partial=false;}
      f.offset=start+end+1;
      return rows;
    });
    return lines&&lines.length?f.reader.rows(lines,f.state):[];
  }
}

type Row=Record<string,any>;
const parse=(line:string):Row|null=>{try{const v=JSON.parse(line);return v&&typeof v==='object'&&!Array.isArray(v)?v:null;}catch{return null;}};
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timeOf=(row:Row)=>typeof row.timestamp==='string'?Date.parse(row.timestamp):NaN;
const textParts=(content:unknown)=>typeof content==='string'?content:Array.isArray(content)
  ?content.map(part=>part&&typeof part==='object'&&(part as Row).type==='text'&&typeof (part as Row).text==='string'?(part as Row).text as string:'').join(''):'';

const CODEX_MARKERS=['"task_started"','"task_complete"','"turn_aborted"','"UserMessage"','"user_message"'];
const INDEX_LIMIT=4*1024*1024;
/**
 * Codex Desktop rollouts (`~/.codex/sessions`): a request is a `task_started` the person triggered (src/computerUseEffortCodexTurn.ts
 * `codexUserRequest`), its words the `UserMessage` item of that turn, and its end `task_complete` (an aborted turn is passed
 * over). The visible name is the thread's current title in `session_index.jsonl`, only when no other thread has it — the same
 * proof the turn binder uses for the opposite direction.
 */
export function codexDesktopTurnReader(codexHome:string,recent:()=>Promise<readonly {full:string}[]>):DesktopTurnReader{
  const indexPath=join(codexHome,'session_index.jsonl');
  return {
    bundleId:CODEX_EFFORT_APP,
    files:async()=>(await recent()).map(file=>file.full),
    open(path){
      return withLocalRegularFile(path,(fd,stat)=>{
        const head=readRange(fd,0,Math.min(stat.size,256*1024));const first=head?head.indexOf(10):-1;
        const row=first<0?null:parse(head!.subarray(0,first).toString('utf8')),meta=row?.payload;
        if(row?.type!=='session_meta'||!meta||meta.originator!=='Codex Desktop'||meta.model_provider!=='openai'
          ||typeof meta.id!=='string'||!UUID.test(meta.id)||isInternalContextSessionSource(meta.source)||isInternalContextSessionSource(meta.thread_source))return null;
        return meta.id as string;
      });
    },
    rows(lines,state){
      const ended:HostTurn[]=[];
      for(const line of lines){
        if(!CODEX_MARKERS.some(marker=>line.includes(marker)))continue;
        const row=parse(line),payload=row?.payload;
        if(row?.type!=='event_msg'||!payload||typeof payload!=='object')continue;
        if(payload.type==='task_started'){
          state.pending=codexUserRequest(payload)&&typeof payload.turn_id==='string'&&UUID.test(payload.turn_id)?{turnId:payload.turn_id,startedAt:timeOf(row)}:undefined;
        }else if(payload.type==='item_completed'&&payload.item?.type==='UserMessage'){
          if(state.pending&&payload.turn_id===state.pending.turnId)setLevel(state.pending,textParts(payload.item.content));
        }else if(payload.type==='user_message'&&typeof payload.message==='string'){
          if(state.pending&&(payload.turn_id===undefined||payload.turn_id===state.pending.turnId))setLevel(state.pending,payload.message);
        }else if(payload.type==='task_complete'||payload.type==='turn_aborted'){
          const pending=state.pending;
          if(pending&&payload.turn_id===pending.turnId){
            state.pending=undefined;
            const endedAt=timeOf(row!);
            if(payload.type==='task_complete'&&pending.tier&&Number.isFinite(endedAt))ended.push({turnId:pending.turnId,tier:pending.tier,...(pending.boost?{boost:pending.boost}:{}),endedAt});
          }
        }
      }
      return ended;
    },
    name(state){
      if(!state.record)return null;
      const index=withLocalRegularFile(indexPath,(fd,stat)=>stat.size<=INDEX_LIMIT?readRange(fd,0,stat.size)?.toString('utf8')??null:null);
      if(!index||!index.endsWith('\n'))return null;
      const titles=parseChatGptThreadTitles(index),title=titles.get(state.record);
      if(!title)return null;
      return [...titles.values()].filter(other=>other===title).length===1?title:null;
    },
  };
}

const CLAUDE_ROW=/"type"\s*:\s*"(?:custom-title|user|assistant)"/;
/** Bounds of the name proof's whole-file title read (review 2026-12-13, finding 1). */
const HEAD_BYTES=256*1024,TITLE_CHUNK=1024*1024;
export const CLAUDE_TITLE_FILE_CAP=128*1024*1024;
const TITLE_MARK=Buffer.from('"custom-title"'),NEWLINE=10,ENTRYPOINT=/"entrypoint"\s*:\s*"([a-z0-9_-]{1,40})"/i;
/** What the name proof keeps per transcript (never a request's text): its front from the head, then its latest title. */
type TitleScan={device:number;inode:number;offset:number;front?:string|null;title?:string;unread?:boolean};
/**
 * The front of a transcript and its current `custom-title`, read once per file and then only its appended bytes.
 * The front is the first `"entrypoint"` in the head (null: none in a file no larger than the head, so not a conversation).
 * The title is searched through the whole file, not only a tail: a long conversation's title row is far from its end.
 * `unread`: the file could not be read, its head names no front, or it is larger than CLAUDE_TITLE_FILE_CAP.
 */
function scanTitle(path:string,sessionId:string,wanted:string,cache:Map<string,TitleScan>):TitleScan{
  const known=cache.get(path);
  const next=withLocalRegularFile(path,(fd,stat):TitleScan=>{
    let scan:TitleScan=known&&known.device===stat.dev&&known.inode===stat.ino&&stat.size>=known.offset?{...known}:{device:stat.dev,inode:stat.ino,offset:0};
    if(scan.front===undefined){
      // Most heads name their front in the first row: a small read first, the whole head only when needed.
      let found:RegExpExecArray|null=null;
      for(const size of [Math.min(stat.size,16*1024),Math.min(stat.size,HEAD_BYTES)]){
        const head=readRange(fd,0,size);
        found=head&&ENTRYPOINT.exec(head.toString('utf8'));
        if(found||size===stat.size)break;
      }
      if(found)scan.front=found[1]!;
      else if(stat.size<=HEAD_BYTES)return {device:stat.dev,inode:stat.ino,offset:0};
      else return {device:stat.dev,inode:stat.ino,offset:0,unread:true};
    }
    // Another front's transcript (a CLI session) is never read past its head.
    if(scan.front!==wanted)return scan;
    if(stat.size>CLAUDE_TITLE_FILE_CAP)return {...scan,unread:true};
    // Only whole rows: the search stops at the last newline and resumes there next time.
    while(scan.offset<stat.size){
      const size=Math.min(TITLE_CHUNK,stat.size-scan.offset),bytes=readRange(fd,scan.offset,size);
      if(!bytes)return {...scan,unread:true};
      const end=bytes.lastIndexOf(NEWLINE);
      if(end<0){if(size<TITLE_CHUNK)break;return {...scan,unread:true};}
      for(let at=bytes.indexOf(TITLE_MARK);at>=0&&at<end;at=bytes.indexOf(TITLE_MARK,at+1)){
        const from=bytes.lastIndexOf(NEWLINE,at)+1,to=bytes.indexOf(NEWLINE,at);
        const row=parse(bytes.subarray(from,to).toString('utf8'));
        if(row?.type==='custom-title'&&row.sessionId===sessionId&&typeof row.customTitle==='string'&&row.customTitle.trim())scan.title=row.customTitle;
        at=to;
      }
      scan.offset+=end+1;
    }
    return scan;
  });
  // An unread result is not kept: the next proof reads that file afresh (a file over the cap costs only its head).
  if(next&&!next.unread){cache.set(path,next);return next;}
  cache.delete(path);
  return next??{device:-1,inode:-1,offset:0,unread:true};
}
/**
 * Claude Code transcripts written by the Claude desktop app (`"entrypoint":"claude-desktop"`) or by Orca's structured Claude
 * chats (`"entrypoint":"orca"`), the same files the next-turn binder reads (src/computerUseEffortClaudeTurn.ts). A request is
 * a main-chain `user` row the person sent (`claudeHumanRequest`); it has ended at the first main-chain `assistant` row of that
 * front whose `stop_reason` is set and is not `tool_use` (`end_turn` on this Mac's transcripts, 2026-12-13).
 *
 * The visible name (review 2026-12-13, finding 1): only the newest 64 transcripts are followed for requests, but a name is
 * proven against every transcript `all` lists (the Claude session index, 512): the record's latest `custom-title`, read through
 * the whole file, and no other transcript of the same front with that title. A transcript of that front whose title cannot be
 * read (too large, unreadable) proves nothing, so no name. Orca's chats of one project share its name as their title, so a
 * title never tells which Orca chat is in front: an Orca request is never named here (held as 「대화 이름을 확인하지 못함」).
 */
export function claudeTranscriptTurnReader(front:ClaudeTranscriptFront,recent:()=>readonly string[],all:()=>readonly string[]=recent):DesktopTurnReader{
  // Most followed transcripts are another front's (CLI sessions): their rows are skipped before they are parsed.
  const own=new RegExp(`"entrypoint"\\s*:\\s*"${front}"|"custom-title"`);
  const paths=new Map<string,string>(),titles=new Map<string,TitleScan>();
  const idOf=(path:string)=>path.split('/').pop()?.replace(/\.jsonl$/,'')??'';
  return {
    bundleId:front==='orca'?ORCA_EFFORT_APP:CLAUDE_EFFORT_APP,
    files:()=>recent(),
    open(path){const id=idOf(path);if(!UUID.test(id))return null;paths.set(id,path);return id;},
    rows(lines,state){
      const ended:HostTurn[]=[];
      for(const line of lines){
        if(!own.test(line)||!CLAUDE_ROW.test(line))continue;
        const row=parse(line);
        if(!row||row.sessionId!==state.record)continue;
        if(row.type==='custom-title'){if(typeof row.customTitle==='string'&&row.customTitle.trim())state.title=row.customTitle;continue;}
        if(row.entrypoint!==front||row.isSidechain!==false)continue;
        state.front=true;
        if(row.type==='user'){
          if(claudeHumanRequest(row,front)){const level=hostRequestLevel(textParts(row.message?.content));
            state.pending={turnId:typeof row.uuid==='string'&&UUID.test(row.uuid)?row.uuid:'',tier:level?.tier,...(level?.boost?{boost:level.boost}:{}),startedAt:timeOf(row)};}
          continue;
        }
        const stop=row.message?.stop_reason,pending=state.pending;
        if(row.type!=='assistant'||typeof stop!=='string'||stop==='tool_use'||!pending)continue;
        state.pending=undefined;
        const endedAt=timeOf(row);
        if(pending.turnId&&pending.tier&&Number.isFinite(endedAt))ended.push({turnId:pending.turnId,tier:pending.tier,...(pending.boost?{boost:pending.boost}:{}),endedAt});
      }
      return ended;
    },
    name(state){
      if(front==='orca'||!state.front||!state.record)return null;
      const path=paths.get(state.record);if(!path)return null;
      const mine=scanTitle(path,state.record,front,titles);
      if(mine.unread||mine.front!==front||!mine.title)return null;
      let listed:readonly string[]=[];
      try{listed=all();}catch{return null;}
      const keep=new Set(listed);keep.add(path);
      for(const key of titles.keys())if(!keep.has(key))titles.delete(key);
      for(const other of listed){
        if(other===path)continue;
        const id=idOf(other);if(!UUID.test(id))continue;
        const scan=scanTitle(other,id,front,titles);
        if(scan.front!==front&&!scan.unread)continue;
        // A transcript of this front (or one whose front cannot be read) without a readable title proves nothing.
        if(scan.unread||scan.title===mine.title)return null;
      }
      return mine.title;
    },
  };
}
