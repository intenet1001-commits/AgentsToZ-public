import {randomUUID} from 'node:crypto';
import {lstatSync,opendirSync,realpathSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {DaemonClient} from '@getpaseo/client/internal/daemon-client';
import {readLocalMetadataFile} from './localMetadataFile';
import {PASEO_AGENT_ID,PASEO_DESKTOP_BUNDLE,PASEO_OPTION_ID,paseoLoopbackEndpoint,readPaseoLocalServerId} from './livePaseoDesktop';
import {readPaseoEffortAgents} from './paseoEffortAgentDirectory';
import {hostRequestTier,type DesktopTurnPoller,type HostTurn} from './computerUseEffortHostTrigger';
import type {EffortAttentionCode} from './computerUseEffortAttention';
import {claudeSessionTranscripts,createClaudeDesktopTurnBinder} from './computerUseEffortClaudeTurn';
import {bindPaseoCodexTurn,isCodexEffortThreadId,type BindCodexDesktopTurn} from './computerUseEffortCodexTurn';
import {isPaseoEffortProvider} from './computerUseEffortPaseoNative';
import type {RecentSessionFile} from './recentSessionFiles';

/**
 * 앱 에포트 자동 조절 slice 2 for Paseo desktop (effort coverage audit 2c, 2026-12-13).
 *
 * Paseo keeps each conversation as an agent of its local daemon (`Paseo Daemon`, a child of `Paseo Supervisor`, itself a child of
 * /Applications/Paseo.app — read on this Mac 2026-12-13, `~/.paseo/paseo.pid` says `desktopManaged:true`). Two read-only sources,
 * both on this Mac and without any credential:
 * - `~/.paseo/agents/<project>/<agentId>.json`: the daemon's per-agent record (the same files the live list reads,
 *   src/livePaseoDesktop.ts). Its `lastUserMessageAt` moves when a request is sent: that is the cheap trigger (a stat per file
 *   per scan, a read only when the file changed).
 * - The daemon's loopback WebSocket (`daemon.listen` in `~/.paseo/config.json`, 127.0.0.1 only), which AgentsToZ already reads
 *   for the live list and replies (src/livePaseoRemote.ts) with no credential: `fetch_agents` (status, title, updatedAt),
 *   `agent.timeline.list_prompts` (the latest prompt's seq and time) and one canonical timeline entry at that seq (the
 *   `user_message` with its words and `turnId`). Nothing is written: no send, no cancel, no setting, no attention change.
 *
 * A request counts once its agent is `idle` again (its turn ended) and the prompt the daemon lists is the one the record
 * announced (same time within PROMPT_MATCH_MS). The words are classified here and dropped; only the tier leaves this module.
 * The visible name is the agent's title, only when no other listed agent has it and the list was complete. Linked remote hosts
 * (an SSH host's agents shown in this Paseo) are not followed: their records are not on this Mac.
 */
export interface PaseoAgentView{id:string;status:string;running:boolean;title:string;lastUserMessageAt:number;updatedAt:number}
export interface PaseoRequestView{turnId:string;at:number;text:string}
export interface PaseoTurnDaemon{
  /** One read-only look at the local daemon. `agents`: every listed (not archived, internal or background) agent; `complete`:
   *  the list was not cut. `prompts`: for each asked agent that is idle, its latest prompt. null: the daemon was not readable. */
  read(agentIds:readonly string[]):Promise<{agents:readonly PaseoAgentView[];complete:boolean;prompts:ReadonlyMap<string,PaseoRequestView>}|null>;
}
/** A record file's facts the trigger needs (never its config, prompt or environment). */
export interface PaseoAgentRecord{id:string;lastUserMessageAt:number;changed:string}

/** The listed prompt and the record's `lastUserMessageAt` are written by the same send (6 ms apart on this Mac). */
export const PASEO_PROMPT_MATCH_MS=2_000;
/** How often a request still running is looked at again when its record did not change meanwhile. */
export const PASEO_RECHECK_MS=30_000;
/** A request this old (since it was sent) is no longer waited for. */
export const PASEO_PENDING_MS=2*60*60_000;
/** Daemon reads that fail in a row before the request is given up and the person is told (「앱 기록을 읽지 못함」). */
export const PASEO_UNREADABLE_TRIES=3;
const MAX_ENTRIES=512,MAX_PENDING=8,RECORD_BYTES=64*1024,DAEMON_MS=6_000;

const object=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const time=(value:unknown)=>typeof value==='string'?Date.parse(value):NaN;
function localDirectory(path:string):boolean{try{return lstatSync(path).isDirectory()&&realpathSync(path)===path;}catch{return false;}}

/** The local per-agent records (bounded), with a change mark per file; a record that changed is read again. */
export function paseoAgentRecordReader(home:string):()=>PaseoAgentRecord[]{
  const seen=new Map<string,{mark:string;record:PaseoAgentRecord|null}>();
  return ()=>{
    const root=join(home,'agents'),out:PaseoAgentRecord[]=[],live=new Set<string>();
    if(!isAbsolute(home)||!localDirectory(root))return [];
    let remaining=MAX_ENTRIES;
    try{
      const directories=opendirSync(root);
      try{
        while(remaining>0){
          const entry=directories.readSync();if(!entry)break;remaining--;
          const directory=join(root,entry.name);
          if(!entry.isDirectory()||!localDirectory(directory))continue;
          const files=opendirSync(directory);
          try{
            while(remaining>0){
              const file=files.readSync();if(!file)break;remaining--;
              const id=file.name.slice(0,-5);
              if(!file.isFile()||!file.name.endsWith('.json')||!PASEO_AGENT_ID.test(id))continue;
              const path=join(directory,file.name),stat=lstatSync(path,{throwIfNoEntry:false});
              if(!stat?.isFile())continue;
              const mark=`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;live.add(path);
              let known=seen.get(path);
              if(known?.mark!==mark){
                let record:PaseoAgentRecord|null=null;
                try{
                  const row=object(JSON.parse(readLocalMetadataFile(path,RECORD_BYTES)??'null'));
                  const at=time(row?.lastUserMessageAt);
                  if(row&&row.id===id&&row.internal!==true&&row.background!==true&&row.archivedAt==null&&Number.isFinite(at))
                    record={id,lastUserMessageAt:at,changed:mark};
                }catch{record=null;}
                known={mark,record};seen.set(path,known);
              }
              if(known.record)out.push(known.record);
            }
          }finally{files.closeSync();}
        }
      }finally{directories.closeSync();}
    }catch{return [];}
    for(const path of seen.keys())if(!live.has(path))seen.delete(path);
    // An agent with two record files (moved between projects) is not followed: which one is current is not proven.
    const count=new Map<string,number>();for(const r of out)count.set(r.id,(count.get(r.id)??0)+1);
    return out.filter(r=>count.get(r.id)===1);
  };
}

type LocalDaemon={root:DaemonClient;current:()=>boolean};
/** One short read-only session with this Mac's Paseo daemon: the loopback endpoint and server id from `~/.paseo`, the daemon
 *  must say it is that server before and after. null: not readable (not running, another server, too slow, an error). */
async function withLocalPaseoDaemon<T>(home:string,read:(daemon:LocalDaemon)=>Promise<T>):Promise<T|null>{
  const url=paseoLoopbackEndpoint(home),self=readPaseoLocalServerId(home);
  if(!url||!self)return null;
  const root=new DaemonClient({url,clientId:randomUUID(),clientType:'mcp',connectTimeoutMs:3000,reconnect:{enabled:false}});
  const current=()=>root.isConnected&&root.getLastServerInfoMessage()?.serverId===self
    &&readPaseoLocalServerId(home)===self&&paseoLoopbackEndpoint(home)===url;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const run=async()=>{
    await root.connect();
    if(!current())return null;
    const value=await read({root,current});
    return current()?value:null;
  };
  try{return await Promise.race([run(),new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),DAEMON_MS);})]);}
  catch{return null;}
  finally{clearTimeout(timer);void root.close().catch(()=>{});}
}
async function listedAgents({root,current}:LocalDaemon){
  const agents=await readPaseoEffortAgents(options=>root.fetchAgents(options),current);
  return agents&&{agents,complete:true};
}

/** The production daemon read for the host trigger: read-only requests only. */
export function localPaseoTurnDaemon(home:string):PaseoTurnDaemon{
  return {
    read(agentIds){
      return withLocalPaseoDaemon(home,async daemon=>{
        const listed=await listedAgents(daemon);
        if(!listed)return null;
        const agents:PaseoAgentView[]=listed.agents.map(agent=>({id:agent.id,status:String(agent.status),running:!!agent.activeTurn,
          title:typeof agent.title==='string'?agent.title.trim():'',lastUserMessageAt:time(agent.lastUserMessageAt),updatedAt:time(agent.updatedAt)}));
        const prompts=new Map<string,PaseoRequestView>(),{root}=daemon;
        for(const id of agentIds){
          const agent=agents.find(a=>a.id===id);
          if(!agent||agent.status!=='idle'||agent.running)continue;
          const index=await root.listAgentTimelinePrompts(id);
          const last=index.prompts.at(-1);
          if(index.error||index.agentId!==id||!last||!Number.isSafeInteger(last.seq)||last.seq<1)continue;
          const page=await root.fetchAgentTimeline(id,{direction:'after',cursor:{epoch:index.epoch,seq:last.seq-1},limit:1,projection:'canonical'});
          const entry=page.entries[0],item=entry?.item;
          if(page.error||page.staleCursor||page.agentId!==id||page.epoch!==index.epoch||!entry||entry.seqStart!==last.seq
            ||item?.type!=='user_message'||typeof item.text!=='string'||typeof entry.turnId!=='string'||!entry.turnId)continue;
          prompts.set(id,{turnId:entry.turnId,at:time(last.timestamp),text:item.text});
        }
        return {agents,complete:listed.complete,prompts};
      });
    },
  };
}

/**
 * The provider of the Paseo conversation shown under `title`, from this Mac's daemon (read-only): exactly one listed agent has
 * that title and the list is complete; else null. Paseo's composer shows the provider only as an icon, so a helper cannot read
 * it as text (the 2026-12-12 hold: 「provider-unconfirmed」 on an Opus chat); the daemon's agent record names it ("claude").
 */
export function localPaseoProviderByTitle(home:string):(title:string)=>Promise<string|null>{
  return async title=>{
    const wanted=title.trim();
    if(!wanted)return null;
    return await withLocalPaseoDaemon(home,async daemon=>{
      const listed=await listedAgents(daemon);
      if(!listed)return null;
      const same=listed.agents.filter(agent=>typeof agent.title==='string'&&agent.title.trim()===wanted);
      const provider=same.length===1?same[0]!.provider:null;
      return typeof provider==='string'&&PASEO_OPTION_ID.test(provider)?provider:null;
    });
  };
}

type PaseoListedSession={title?:string|null;provider:string;cwd?:string;
  persistence?:{provider?:string;sessionId:string;nativeHandle?:string}|null};
type ReadPaseoSessions=()=>Promise<{agents:readonly PaseoListedSession[];complete:boolean}|null>;

/** The complete local daemon list supplies the Claude session ID. A transcript title alone does not bind it. */
export function paseoSessionForTitle(agents:readonly PaseoListedSession[],complete:boolean,title:string){
  const wanted=title.trim();
  if(!complete||!wanted)return null;
  const matches=agents.filter(agent=>agent.title?.trim()===wanted);
  const agent=matches.length===1?matches[0]:undefined;
  if(!agent||!isPaseoEffortProvider(agent.provider))return null;
  const handle=agent.persistence;
  if(!handle||!isCodexEffortThreadId(handle.sessionId)
    ||(handle.provider!==undefined&&handle.provider!==agent.provider))return null;
  if(agent.provider==='codex'&&(handle.provider!=='codex'
    ||(handle.nativeHandle!==undefined&&handle.nativeHandle!==handle.sessionId)))return null;
  return agents.filter(row=>row.provider===agent.provider&&row.persistence?.sessionId===handle.sessionId).length===1
    ?{id:handle.sessionId,provider:agent.provider,cwd:agent.cwd}:null;
}

/** Bind a uniquely named Paseo conversation through its confirmed daemon, then through exactly one provider transcript. */
export function createPaseoTurnBinder(home:string,projectsRoot:string,options:{
  readSessions?:ReadPaseoSessions;recentCodex?:()=>Promise<RecentSessionFile[]>;
}={}):BindCodexDesktopTurn{
  const readSessions=options.readSessions??(()=>withLocalPaseoDaemon(home,listedAgents));
  return async(conversation,selection)=>{
    const listed=await readSessions().catch(()=>null);
    const session=listed&&paseoSessionForTitle(listed.agents,listed.complete,conversation);
    if(!session)return 'target-unconfirmed';
    if(session.provider==='codex'){
      if(!session.cwd||!isAbsolute(session.cwd)||!options.recentCodex)return 'runtime-unavailable';
      return bindPaseoCodexTurn({id:session.id,cwd:session.cwd},selection,options.recentCodex);
    }
    const id=session.id;
    let initial=claudeSessionTranscripts(projectsRoot,id)??undefined;
    if(!initial?.length)return 'runtime-unavailable';
    if(initial.length!==1)return 'target-unconfirmed';
    const binding=await createClaudeDesktopTurnBinder(()=>[],'paseo',{recordTitled:()=>{
      const paths=initial??claudeSessionTranscripts(projectsRoot,id);
      initial=undefined;
      return paths?.length===1?paths:[];
    }})(conversation,selection);
    return typeof binding==='string'?binding:{...binding,sessionId:id};
  };
}

/** The prefix used by foreground turns. A matching local record is still required to distinguish the person's send. */
export const PASEO_FOREGROUND_TURN='foreground-turn-';
type Pending={userAt:number;changed:string;checkedAt:number;checkedMark?:string;failures:number};

/** The Paseo desktop app's requests for the host trigger (src/computerUseEffortHostTrigger.ts `DesktopTurnPoller`). */
export function paseoDesktopTurnPoller(records:()=>readonly PaseoAgentRecord[],daemon:PaseoTurnDaemon,now:()=>number=Date.now):DesktopTurnPoller{
  const known=new Map<string,number>(),pending=new Map<string,Pending>(),names=new Map<string,string|null>();
  let startedAt:number|undefined,namesAt=-Infinity;
  return {
    bundleId:PASEO_DESKTOP_BUNDLE,
    reset(){known.clear();pending.clear();names.clear();startedAt=undefined;namesAt=-Infinity;},
    name(record){return names.get(record)??null;},
    async poll(waiting){
      const at=now(),first=startedAt===undefined;startedAt??=at;
      let rows:readonly PaseoAgentRecord[]=[];
      try{rows=records();}catch{rows=[];}
      const present=new Set<string>();
      for(const row of rows){
        present.add(row.id);
        const before=known.get(row.id);known.set(row.id,row.lastUserMessageAt);
        // The first poll is the baseline; a record first seen later (a new chat) counts only for a request sent since.
        const fresh=before===undefined?!first&&row.lastUserMessageAt>=startedAt:row.lastUserMessageAt>before;
        if(fresh)pending.set(row.id,{userAt:row.lastUserMessageAt,changed:row.changed,checkedAt:-Infinity,failures:0});
        else{const p=pending.get(row.id);if(p)p.changed=row.changed;}
      }
      for(const id of known.keys())if(!present.has(id))known.delete(id);
      for(const [id,p] of pending)if(!present.has(id)||at-p.userAt>PASEO_PENDING_MS)pending.delete(id);
      // A request is looked at again when its record changes (whenever Paseo rewrites it), else every PASEO_RECHECK_MS.
      const due=[...pending].filter(([,p])=>p.checkedMark!==p.changed||at-p.checkedAt>=PASEO_RECHECK_MS).slice(0,MAX_PENDING).map(([id])=>id);
      const naming=waiting.length>0&&at-namesAt>=10_000;
      if(!due.length&&!naming)return [];
      let read:Awaited<ReturnType<PaseoTurnDaemon['read']>>=null;
      try{read=await daemon.read(due);}catch{read=null;}
      const out:{record:string;turn?:HostTurn;note?:EffortAttentionCode}[]=[];
      if(!read){
        for(const id of due){
          const p=pending.get(id)!;p.checkedAt=at;p.checkedMark=p.changed;
          if(++p.failures>=PASEO_UNREADABLE_TRIES){pending.delete(id);out.push({record:id,note:'record-unreadable'});}
        }
        return out;
      }
      namesAt=at;
      const titles=new Map<string,number>();
      for(const agent of read.agents)if(agent.title)titles.set(agent.title,(titles.get(agent.title)??0)+1);
      names.clear();
      for(const agent of read.agents)names.set(agent.id,read.complete&&agent.title&&titles.get(agent.title)===1?agent.title:null);
      for(const id of due){
        const p=pending.get(id)!;p.checkedAt=at;p.checkedMark=p.changed;p.failures=0;
        const agent=read.agents.find(a=>a.id===id);
        // Gone from the list (archived, removed) or ended in an error: nothing to decide from.
        if(!agent||agent.status!=='idle'&&agent.status!=='running'&&agent.status!=='initializing'){pending.delete(id);continue;}
        if(agent.status!=='idle'||agent.running)continue;
        pending.delete(id);
        const request=read.prompts.get(id);
        // The listed prompt must be the one the record announced, and the agent's own latest; otherwise it is not guessed.
        // An MCP send with no local user-send timestamp was excluded in the measured fixture even with a foreground ID.
        // The timestamp comparison is evidence for this request, with no guarantee of authorship in a previously used chat.
        if(!request||!request.turnId.startsWith(PASEO_FOREGROUND_TURN)||!Number.isFinite(agent.lastUserMessageAt)||Math.abs(request.at-agent.lastUserMessageAt)>PASEO_PROMPT_MATCH_MS
          ||agent.lastUserMessageAt<p.userAt-PASEO_PROMPT_MATCH_MS||!Number.isFinite(agent.updatedAt))continue;
        const tier=hostRequestTier(request.text);
        if(tier)out.push({record:id,turn:{turnId:request.turnId,tier,endedAt:Math.max(agent.updatedAt,request.at)}});
      }
      return out;
    },
  };
}
