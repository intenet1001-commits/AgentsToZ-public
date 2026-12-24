import {join} from 'node:path';
import {orcaModelMatches,readSqliteCopy,type OrcaCopyOptions} from './effortScopeFence';

/**
 * 「다음 턴 증거」 for an Orca Claude chat (design §13.3, 2026-12-05). The Claude transcript (`claude-orca-transcript`) shows
 * the model and effort the next turn actually ran with. Two more sources say what Orca means to run, read only:
 *
 * - The session record: `agent-session-domain.db` `agent_session_records.record_json.options` — the chat's chosen model and
 *   effort, an intent that Orca applies when idle or before the next dispatch. Read from a copy (`readSqliteCopy`), never
 *   the original, and found by the Claude session the transcript binder already proved (the record's newest provider
 *   handle). Two records for one Claude session are not guessed between.
 * - A restart: `orca-provider-exec … claude … --resume=<Claude session>` carries `--model=`/`--effort=`. Applying a pick in
 *   place (`set_model`, `apply_flag_settings`) leaves the arguments as they were, so only a process that started after
 *   the click is evidence. `ps` gives its start to the second; one that started in the click's own second is not used.
 *
 * Only the model and effort strings leave this module. Nothing here writes anything but its own temporary copy.
 */
export const ORCA_SESSION_DOMAIN_DB='agent-session-domain.db';
export const defaultOrcaDataDir=(home:string)=>join(home,'Library','Application Support','orca');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export type OrcaChatOptions={model?:string;effort?:string};
export type OrcaSessionOptionsRead={state:'ok';options:OrcaChatOptions|null}|{state:'missing'}|{state:'unreadable';reason:string};

const value=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=100?v:undefined;
/** The newest provider handle of a record names this Claude session (Orca's own generated column reads the same path). */
function namesClaudeSession(record:any,claudeSessionId:string){
  if(!record||typeof record!=='object'||record.provider!=='claude'||!Array.isArray(record.providerHandleChain))return false;
  const handle=record.providerHandleChain.at(-1)?.handle;
  return !!handle&&(handle.sessionId===claudeSessionId||handle.nativeId===claudeSessionId);
}

/** The chosen model and effort of the Orca chat whose Claude session is `claudeSessionId`, from a copy of the domain database. */
export function readOrcaSessionOptions(dataDir:string,claudeSessionId:string,copy?:OrcaCopyOptions):OrcaSessionOptionsRead{
  if(!UUID.test(claudeSessionId))return {state:'ok',options:null};
  const read=readSqliteCopy(dataDir,ORCA_SESSION_DOMAIN_DB,database=>{
    // The id is a checked UUID, so the LIKE pattern has no wildcard of its own; each row is still parsed and checked.
    const rows=database.query('SELECT record_json FROM agent_session_records WHERE record_json LIKE ?').all(`%${claudeSessionId}%`) as {record_json:unknown}[];
    const matches=rows.flatMap(row=>{
      if(typeof row.record_json!=='string')return [];
      try{const record=JSON.parse(row.record_json);return namesClaudeSession(record,claudeSessionId)?[record]:[];}catch{return [];}
    });
    if(matches.length!==1)return null;
    const options=matches[0].options;
    if(!options||typeof options!=='object')return {};
    const model=value(options.model),effort=value(options.effort);
    return {...(model?{model}:{}),...(effort?{effort}:{})};
  },copy);
  return read.state==='ok'?{state:'ok',options:read.value}:read.state==='missing'?read:{state:'unreadable',reason:read.reason};
}

/**
 * The Claude session of the one Orca chat whose visible name is exactly `conversation`, from a copy of the domain database.
 * Claude Code 2.1.346 under Orca writes no `custom-title` row (only `ai-title`, its own summary), so the transcript alone
 * cannot prove which chat it is; Orca's own record can (`conversationName` → newest provider handle). Two records with the
 * name, a non-Claude record or a handle that is not a UUID give nothing (2026-12-14 21:00, v4422 real run: 「Effort QA Drum
 * Reversal」 ran Sonnet 5.5 · medium but its readback stayed runtime-adapter-unavailable). Only the session id leaves.
 */
export function readOrcaTitledClaudeSessions(dataDir:string,conversation:string,copy?:OrcaCopyOptions):string[]{
  if(!conversation||conversation.length>200)return [];
  const read=readSqliteCopy(dataDir,ORCA_SESSION_DOMAIN_DB,database=>{
    const rows=database.query("SELECT record_json FROM agent_session_records WHERE json_valid(record_json) AND json_extract(record_json,'$.conversationName') = ?").all(conversation) as {record_json:unknown}[];
    if(rows.length!==1||typeof rows[0]!.record_json!=='string')return [];
    let record:any;try{record=JSON.parse(rows[0]!.record_json as string);}catch{return [];}
    if(record?.provider!=='claude'||record.conversationName!==conversation||!Array.isArray(record.providerHandleChain))return [];
    const id=record.providerHandleChain.at(-1)?.handle?.sessionId;
    return typeof id==='string'&&UUID.test(id)?[id]:[];
  },copy);
  return read.state==='ok'?read.value:[];
}

export type OrcaRestart={startedAt:number;model?:string;effort?:string};
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** `ps -axo lstart=,args=` start time ("Fri Dec  5 18:39:20 2026", local time) as epoch milliseconds. */
function lstart(text:string):number|null{
  const m=/^\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(text.trim());
  if(!m)return null;
  const month=MONTHS.indexOf(m[1]!);if(month<0)return null;
  const at=new Date(Number(m[6]),month,Number(m[2]),Number(m[3]),Number(m[4]),Number(m[5])).getTime();
  return Number.isFinite(at)?at:null;
}
const flag=(args:string[],name:string)=>{
  for(const [index,arg] of args.entries()){
    if(arg.startsWith(`--${name}=`))return arg.slice(name.length+3);
    if(arg===`--${name}`)return args[index+1];
  }
  return undefined;
};
/**
 * The newest `orca-provider-exec` for this Claude session that started after `since` (epoch ms), with its model and
 * effort arguments. A restart before the click runs the old values and is ignored; so is one in the click's own second.
 */
export function orcaProviderRestart(psOutput:string,claudeSessionId:string,since:number):OrcaRestart|null{
  if(!UUID.test(claudeSessionId))return null;
  let newest:OrcaRestart|null=null;
  for(const line of psOutput.split('\n')){
    const m=/^(\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}) +(.*)$/.exec(line.trim());
    if(!m)continue;
    const args=m[2]!.split(/\s+/);
    if(!args.some(arg=>/(?:^|\/)orca-provider-exec$/.test(arg))||!args.some(arg=>/(?:^|\/)claude$/.test(arg)))continue;
    if(flag(args,'resume')!==claudeSessionId)continue;
    const startedAt=lstart(m[1]!);
    if(startedAt===null||startedAt<=Math.floor(since/1000)*1000)continue;
    const model=value(flag(args,'model')),effort=value(flag(args,'effort'));
    if(!newest||startedAt>newest.startedAt)newest={startedAt,...(model?{model}:{}),...(effort?{effort}:{})};
  }
  return newest;
}

/** The `ps` listing for `orcaProviderRestart`. */
export const ORCA_PS_COMMAND=['/bin/ps','-axww','-o','lstart=,args='] as const;
/**
 * `ps` prints `lstart` in the process's locale: under ko_KR it is 「2026년 12월  5일 토요일 21시 50분 11초」, under de_DE
 * 「Sa.  5 Dez. 21:50:11 2026」, and no row matches (review E-5). The listing is always taken in the C locale; the time zone
 * stays the host's, which `lstart` above reads as local time.
 */
export const orcaPsEnv=(env:Record<string,string|undefined>)=>({...env,LC_ALL:'C',LC_TIME:'C',LANG:'C'});
export type OrcaPsSpawn=(command:string[],options:{env:Record<string,string|undefined>;stdout:'pipe';stderr:'ignore';timeout:number})=>{exitCode:number|null;stdout:{toString():string}};
/** The listing for the restart evidence, or null when `ps` did not answer. */
export function readOrcaProviderPs(spawn:OrcaPsSpawn=(command,options)=>Bun.spawnSync(command,options),env:Record<string,string|undefined>=process.env):string|null{
  const listed=spawn([...ORCA_PS_COMMAND],{env:orcaPsEnv(env),stdout:'pipe',stderr:'ignore',timeout:3000});
  return listed.exitCode===0?listed.stdout.toString():null;
}

export type OrcaNextTurnEvidence={record?:OrcaChatOptions;restart?:OrcaRestart};
export interface OrcaEvidenceSources{
  dataDir:string;
  /** `ps -axo lstart=,args=` output, or null when it could not be read. */
  ps:()=>string|null;
  copy?:OrcaCopyOptions;
}
/** Both extra sources for one Claude session; each is left out when it cannot be read or names nothing. */
export function orcaNextTurnEvidence(sources:OrcaEvidenceSources,claudeSessionId:string,since:number):OrcaNextTurnEvidence{
  const record=readOrcaSessionOptions(sources.dataDir,claudeSessionId,sources.copy);
  let ps:string|null=null;try{ps=sources.ps();}catch{ps=null;}
  const restart=ps===null?null:orcaProviderRestart(ps,claudeSessionId,since);
  return {...(record.state==='ok'&&record.options&&Object.keys(record.options).length?{record:record.options}:{}),...(restart?{restart}:{})};
}

/** Which sources disagree with what was asked: a model is compared by Orca's id-to-label match, an effort exactly. */
export function orcaEvidenceMismatch(evidence:OrcaNextTurnEvidence,expected:{modelId?:string;effort:string}):('record'|'restart')[]{
  const differs=(values?:OrcaChatOptions)=>!!values&&(values.effort!==undefined&&values.effort!==expected.effort
    ||expected.modelId!==undefined&&values.model!==undefined&&!orcaModelMatches(values.model,expected.modelId));
  return [...(differs(evidence.record)?['record' as const]:[]),...(differs(evidence.restart)?['restart' as const]:[])];
}
