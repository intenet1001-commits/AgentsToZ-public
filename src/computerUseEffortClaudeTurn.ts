import {lstatSync,opendirSync,readSync,realpathSync} from 'node:fs';
import {basename,isAbsolute,join} from 'node:path';
import {withLocalRegularFile,withoutDatalessMaterialization} from './localMetadataFile';
import {DESKTOP_EFFORT_LEVELS} from './computerUseEffortProtocol';
import {automaticClaudeModelPair} from './workroomModelSelection';
import type {WorkroomEffortTier} from './workroomEffortPolicy';
import type {BindCodexDesktopTurn,CodexTurnReadback} from './computerUseEffortCodexTurn';
import {orcaEvidenceMismatch,type OrcaNextTurnEvidence} from './orcaNextTurnEvidence';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const WINDOW=256*1024;
function rows(fd:number,start:number,length:number) {
  const data=Buffer.alloc(length);
  for(let n=0;n<length;){
    const read=readSync(fd,data,n,length-n,start+n);
    if(!read)return [];
    n+=read;
  }
  const lines=data.toString('utf8').split('\n');
  lines.pop();
  if(start&&length===WINDOW)lines.shift();
  return lines;
}
function event(line:string) {
  if(!/"type"\s*:\s*"(?:custom-title|user|assistant)"/.test(line))return null;
  try{return JSON.parse(line);}catch{return null;}
}
/**
 * Which Claude front end wrote the transcript. Claude Code's desktop app tags its rows `"entrypoint":"claude-desktop"` and a
 * person's request `turnOrigin:"human"` + `clientPlatform:"desktop_app"`. Orca's structured Claude chats drive Claude Code
 * through its SDK: rows are tagged `"entrypoint":"orca"`, and a request the person typed is a `user` row with
 * `turnOrigin:"sdk"`, no `isMeta` and no `toolUseResult` (tool results are `user` rows too). Measured on this Mac's own Orca
 * transcripts (2026-12-01, 8 recent files): every assistant row carries `perTurnEffort` and `message.model`, every chat a
 * `custom-title` row with its sessionId.
 */
export type ClaudeTranscriptFront='claude-desktop'|'orca'|'paseo';
const SOURCE={'claude-desktop':'claude-desktop-transcript','orca':'claude-orca-transcript','paseo':'claude-paseo-transcript'} as const;
// Paseo's Claude SDK emits sdk-cli, shared with other SDK callers. Only Paseo's own agent-to-session binding proves it.
const entrypointFor=(front:ClaudeTranscriptFront)=>front==='paseo'?'sdk-cli':front;
/**
 * A request the person sent. Orca: a `user` row with `turnOrigin:"sdk"` and no tool result. The Claude desktop app: its rows
 * carry `origin.kind` (read on this Mac's transcripts 2026-12-13: `human` for a typed request, `task-notification` for
 * scheduled or task rows) — v2.1.237 has only that, v2.1.284 adds `turnOrigin:"human"`, and `clientPlatform:"desktop_app"`
 * (which this used to require) appears only on a scheduled row. Without `origin`, `turnOrigin:"human"` decides. Also the
 * host trigger's test for a person's request (src/computerUseEffortHostTrigger.ts).
 */
export function claudeHumanRequest(row:any,front:ClaudeTranscriptFront):boolean{
  if(row?.type!=='user'||row.isMeta||row.toolUseResult!==undefined)return false;
  const kind=row.origin&&typeof row.origin==='object'?row.origin.kind:undefined;
  if(front==='orca'||front==='paseo')return row.turnOrigin==='sdk'&&(kind===undefined||kind==='human');
  return kind!==undefined?kind==='human':row.turnOrigin==='human';
}
const humanRequest=claudeHumanRequest;
function turn(row:any,id:string,front:ClaudeTranscriptFront){
  if(row?.sessionId!==id||row.entrypoint!==entrypointFor(front)||row.isSidechain!==false
    ||row.type!=='assistant'||row.madeBy!=='model'||!UUID.test(row.uuid??''))return null;
  const {model}=row.message??{};
  const effort=row.perTurnEffort??row.effort;
  const observedAt=Date.parse(row.timestamp);
  if(typeof model!=='string'||!/^claude-[a-z0-9._-]{1,100}$/i.test(model)
    ||!(DESKTOP_EFFORT_LEVELS as readonly unknown[]).includes(effort)||!Number.isFinite(observedAt))return null;
  return {turnId:row.uuid as string,model,effort:effort as string,observedAt};
}
/** `proven`: the app's own record names this transcript for the title (Orca or Paseo), so a transcript with no `custom-title` row
 *  is accepted — one with a different `custom-title` never is. */
function cursor(path:string,expectedTitle:string,front:ClaudeTranscriptFront,proven=false) {
  const id=basename(path,'.jsonl');
  if(!UUID.test(id))return null;
  return withLocalRegularFile(path,(fd,stat)=>{
    const boundary=Buffer.alloc(1);
    if(!stat.size||readSync(fd,boundary,0,1,stat.size-1)!==1||boundary[0]!==10)return null;
    const start=Math.max(0,stat.size-WINDOW);
    const events=rows(fd,start,stat.size-start).map(event);
    const title=events.findLast(row=>row?.type==='custom-title'&&row.sessionId===id)?.customTitle;
    const latest=events.map(row=>turn(row,id,front)).findLast(Boolean);
    const bound=(front!=='paseo'||proven)&&(title===expectedTitle||proven&&title===undefined);
    return bound&&latest?{id,inode:stat.ino,device:stat.dev,offset:stat.size,latest}:null;
  });
}

const uid=process.getuid?.();
/** Project folders looked through for one session id; a larger `~/.claude/projects` is not scanned (the answer is unknown). */
const MAX_PROJECT_FOLDERS=4096;
const absent=(error:unknown)=>{const code=(error as NodeJS.ErrnoException)?.code;return code==='ENOENT'||code==='ENOTDIR';};
/**
 * Every transcript of one Claude Code session under `projectsRoot` (`~/.claude/projects/<folder>/<sessionId>.jsonl`), for a
 * caller that binds only on exactly one. Read-only: one `lstat` per folder, no file is opened or downloaded. null: not
 * known — the root is not this user's local folder, the id is not a UUID, the folders exceed the bound, a folder holding the
 * id is a link or not this user's, the file is not this user's regular file, or a look failed for another reason.
 */
export function claudeSessionTranscripts(projectsRoot:string,sessionId:string):string[]|null{
  if(!isAbsolute(projectsRoot)||!UUID.test(sessionId))return null;
  try{return withoutDatalessMaterialization(()=>{
    const root=lstatSync(projectsRoot);
    if(!root.isDirectory()||uid!==undefined&&root.uid!==uid)return null;
    // Same rule as the Claude desktop probe (src/liveClaudeDesktop.ts): the root may sit under a linked folder, never be one.
    const canonicalRoot=realpathSync(projectsRoot),paths:string[]=[],folders=opendirSync(canonicalRoot);
    try{
      for(let seen=0;;seen++){
        const entry=folders.readSync();
        if(!entry)break;
        if(seen>=MAX_PROJECT_FOLDERS)return null;
        const folder=join(canonicalRoot,entry.name),path=join(folder,`${sessionId}.jsonl`);
        let file;
        try{file=lstatSync(path);}catch(error){if(absent(error))continue;return null;}
        // Found through a link or in someone else's folder: whether it is another copy of the same file is not known.
        const holder=lstatSync(folder);
        if(!holder.isDirectory()||uid!==undefined&&holder.uid!==uid||realpathSync(folder)!==folder)return null;
        if(!file.isFile()||uid!==undefined&&file.uid!==uid)return null;
        paths.push(path);
      }
    }finally{folders.closeSync();}
    return paths;
  });}catch{return null;}
}

export interface ClaudeTurnBinderOptions{
  /** Orca only: the chat's session record and a restart after `since` for this Claude session (src/orcaNextTurnEvidence.ts). */
  evidence?:(claudeSessionId:string,since:number)=>OrcaNextTurnEvidence;
  now?:()=>number;
  /** The app's own session records with exactly this visible title, as transcript paths. A conversation idle for hours on a
   *  busy Mac falls out of the newest 64 transcripts (2026-12-14: 617 newer sessions since 11:39), and without these its
   *  automatic model pair and next-turn readback silently go missing. Candidates only — the transcript must still match. */
  titled?:(conversation:string)=>readonly string[];
  /** Transcript paths the app's own record ties to exactly this title (Orca: src/orcaNextTurnEvidence.ts). Read only when no
   *  transcript carries the title itself; such a path may lack a `custom-title` row but must not carry another one. */
  recordTitled?:(conversation:string)=>readonly string[];
}
/** Binds only a unique local desktop transcript with an exact visible title and native runtime metadata. `front` picks
 *  the Claude desktop app's transcripts (default) or Orca's Claude chats; a transcript of the other front never matches. */
export function createClaudeDesktopTurnBinder(recent:()=>readonly string[],front:ClaudeTranscriptFront='claude-desktop',options:ClaudeTurnBinderOptions={}):BindCodexDesktopTurn{
  const matching=(conversation:string):{paths:string[];proven:boolean}=>{
    let titled:readonly string[]=[];
    try{titled=options.titled?.(conversation).slice(0,8)??[];}catch{titled=[];}
    const paths=front==='paseo'?[]:[...new Set([...recent().slice(0,64),...titled])].filter(path=>cursor(path,conversation,front));
    if(paths.length||!options.recordTitled)return {paths,proven:false};
    let recorded:readonly string[]=[];
    try{recorded=options.recordTitled(conversation).slice(0,2);}catch{recorded=[];}
    return {paths:[...new Set(recorded)].filter(path=>cursor(path,conversation,front,true)),proven:true};
  };
  return async(conversation,selection)=>{
    const {paths,proven}=matching(conversation);
    if(paths.length!==1)return 'target-unconfirmed';
    const path=paths[0]!;
    const original=cursor(path,conversation,front,proven);
    if(!original)return 'runtime-unavailable';
    // shown: a model this host confirmed on screen after the last turn (「Opus 5.5」) — the pair then starts from it.
    const modelPair=(tier:WorkroomEffortTier,shown?:string)=>automaticClaudeModelPair(shown??original.latest.model,tier);
    return {starting:original.latest,...(front==='paseo'?{}:{modelPair}),mark(automaticSelection,shown){
      const mark=cursor(path,conversation,front,proven);
      if(!mark||mark.inode!==original.inode||mark.device!==original.device||mark.offset<original.offset)return null;
      if(automaticSelection||front==='paseo'){
        const current=matching(conversation).paths;
        if(current.length!==1||current[0]!==path)return null;
      }
      if(automaticSelection){
        const pair=modelPair(automaticSelection.effort as WorkroomEffortTier,shown);
        if(mark.latest.turnId!==original.latest.turnId||pair?.selected.modelId!==automaticSelection.modelId
          ||pair.selected.model!==automaticSelection.model)return null;
      }
      const expected=automaticSelection??selection,since=(options.now??Date.now)();
      // Orca: the record and a restart are read once, with the transcript's next turn, and reported beside it.
      const withEvidence=(readback:CodexTurnReadback):CodexTurnReadback=>{
        if(readback.state!=='observed'||front!=='orca'||!options.evidence)return readback;
        let evidence:OrcaNextTurnEvidence={};
        try{evidence=options.evidence(mark.id,since);}catch{evidence={};}
        const transcript=readback.matches?[]:['transcript' as const],mismatch=[...transcript,...orcaEvidenceMismatch(evidence,expected)];
        return {...readback,matches:mismatch.length===0,...(Object.keys(evidence).length?{evidence}:{}),...(mismatch.length?{mismatch}:{})};
      };
      let settled:CodexTurnReadback|undefined;
      return ()=>{
        if(settled)return settled;
        const result=withLocalRegularFile<CodexTurnReadback>(path,(fd,stat)=>{
          if(mark.inode!==stat.ino||mark.device!==stat.dev||mark.offset>stat.size)return {state:'unavailable',reason:'rollout-changed'};
          const length=stat.size-mark.offset;
          if(length>=WINDOW)return {state:'unavailable',reason:'observation-limit'};
          const events=rows(fd,mark.offset,length).map(event);
          if(front==='paseo'){
            const title=events.findLast(row=>row?.type==='custom-title'&&row.sessionId===mark.id)?.customTitle;
            if(title!==undefined&&title!==conversation)return {state:'unavailable',reason:'turn-context-unavailable'};
          }
          let human=false,paseoRequestAt:number|undefined;
          for(const row of events){
            if(row?.sessionId!==mark.id||row.entrypoint!==entrypointFor(front)||row.isSidechain!==false)continue;
            if(humanRequest(row,front)){
              if(front==='paseo'){
                // The SDK can flush the still-running request after the setting write. Its request timestamp predates the mark.
                const requestAt=Date.parse(row.timestamp);
                if(!Number.isFinite(requestAt)||requestAt<=since)continue;
                paseoRequestAt=requestAt;
              }
              if(human)return {state:'unavailable',reason:'turn-context-unavailable'};
              human=true;
            }
            const next=human?turn(row,mark.id,front):null;
            if(next&&next.observedAt>=mark.latest.observedAt&&(paseoRequestAt===undefined||next.observedAt>=paseoRequestAt)){
              if(front==='paseo'){
                const current=matching(conversation).paths;
                if(current.length!==1||current[0]!==path)return {state:'unavailable',reason:'turn-context-unavailable'};
              }
              return {state:'observed',source:SOURCE[front],
                previous:mark.latest,next,matches:(expected.modelId===undefined||next.model===expected.modelId)&&next.effort===expected.effort};
            }
          }
          return {state:'awaiting-next-request'};
        })??{state:'unavailable' as const,reason:'rollout-changed' as const};
        if(result.state!=='awaiting-next-request')settled=withEvidence(result);
        return settled??result;
      };
    }};
  };
}
