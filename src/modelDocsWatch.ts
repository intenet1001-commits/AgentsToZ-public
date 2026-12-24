import {lstatSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {MODEL_DOCS_IDS_PER_PROVIDER_MAX,MODEL_DOCS_PROVIDERS,MODEL_PROMPTING_DOCS_REVIEWED_AT,extractModelIds,isModelDocsHost,type ModelDocsProvider} from './modelPromptingDocs';
import {
  EMPTY_MODEL_DOCS_WATCH_STATE,MODEL_DOCS_NEW_MAX,MODEL_DOCS_WATCH_FILE,normalizeModelDocsWatchState,officialGuidanceNeedsReview,
  type ModelDocsCheckError,type ModelDocsSummary,type ModelDocsWatchState,
} from './modelDocsWatchFile';
import {officialGuidanceDocsFor} from './officialGuidanceDocs';
import {readOfficialGuidance} from './officialGuidanceFetch';

/**
 * Follows the providers' official model pages for 「프롬프트 자동 교정」 (src/promptClarityPolicy.ts).
 * Runs only while the person has that switch on, at most once a day, against the three fixed URLs in
 * src/modelPromptingDocs.ts. It sends nothing about the person: a plain GET with a product user agent.
 * The first good read of a page is a silent baseline; afterwards an id not seen before (and not in the
 * reviewed registry) becomes a 「새 모델」 entry the card shows until the person acknowledges it.
 * The same pass fingerprints the official prompting guides (src/officialGuidanceDocs.ts, purpose `prompting` only —
 * the eval pages are followed by `bun run eval`, not under this switch); one edited after its review is listed too.
 */
export const MODEL_DOCS_CHECK_INTERVAL_MS=24*60*60*1000;
/** The three pages are read in parallel, so 「지금 확인」 answers within the app's 15 s request limit. */
export const MODEL_DOCS_FETCH_TIMEOUT_MS=10_000;
export const MODEL_DOCS_PAGE_MAX_BYTES=4*1024*1024;
const FILE_MAX_BYTES=256*1024;

export type ModelDocsFetch=(url:string,init:{signal:AbortSignal;headers:Record<string,string>;redirect:'follow'})=>Promise<{ok:boolean;status:number;url:string;headers:{get(name:string):string|null};arrayBuffer():Promise<ArrayBuffer>}>;

export function readModelDocsWatchState(appDataDir:string):ModelDocsWatchState{
  try{
    const path=join(appDataDir,MODEL_DOCS_WATCH_FILE),stat=lstatSync(path);
    if(!stat.isFile()||stat.size>FILE_MAX_BYTES)return structuredClone(EMPTY_MODEL_DOCS_WATCH_STATE);
    return normalizeModelDocsWatchState(JSON.parse(readFileSync(path,'utf8')));
  }catch{return structuredClone(EMPTY_MODEL_DOCS_WATCH_STATE);}
}

function writeModelDocsWatchState(appDataDir:string,state:ModelDocsWatchState){
  mkdirSync(appDataDir,{recursive:true});
  const path=join(appDataDir,MODEL_DOCS_WATCH_FILE),temporary=`${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary,JSON.stringify(state,null,2),{mode:0o600});renameSync(temporary,path);
}

async function readPage(provider:ModelDocsProvider,fetcher:ModelDocsFetch):Promise<{ids:string[]}|{error:ModelDocsCheckError}>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),MODEL_DOCS_FETCH_TIMEOUT_MS);
  try{
    const response=await fetcher(provider.watchUrl,{signal:controller.signal,redirect:'follow',headers:{'user-agent':'AgentsToZ-model-docs-watch',accept:'text/markdown,text/html;q=0.9,*/*;q=0.5'}});
    if(!isModelDocsHost(provider,response.url||provider.watchUrl))return {error:'redirect'};
    if(!response.ok)return {error:'http'};
    if(Number(response.headers.get('content-length')??0)>MODEL_DOCS_PAGE_MAX_BYTES)return {error:'too-large'};
    const body=await response.arrayBuffer();
    if(body.byteLength>MODEL_DOCS_PAGE_MAX_BYTES)return {error:'too-large'};
    const ids=extractModelIds(provider,new TextDecoder().decode(body));
    return ids.length?{ids}:{error:'no-models-found'};
  }catch{return {error:'network'};}
  finally{clearTimeout(timer);}
}

/** One pass over every provider. A failure keeps what was known; it never clears the seen list. */
export async function runModelDocsCheck(input:{appDataDir:string;fetch:ModelDocsFetch;now?:()=>Date}):Promise<ModelDocsWatchState>{
  const now=(input.now??(()=>new Date()))().toISOString();
  const guides=officialGuidanceDocsFor('prompting');
  const [results,guideReads]=await Promise.all([Promise.all(MODEL_DOCS_PROVIDERS.map(provider=>readPage(provider,input.fetch))),
    Promise.all(guides.map(doc=>readOfficialGuidance(doc,input.fetch,MODEL_DOCS_FETCH_TIMEOUT_MS)))]);
  const state=readModelDocsWatchState(input.appDataDir);
  for(const [index,doc] of guides.entries()){
    const previous=state.guidance[doc.id]??{checkedAt:null,error:null,sha256:null,changedAt:null,acknowledgedSha256:null};
    const read=guideReads[index]!;
    if('error' in read){state.guidance[doc.id]={...previous,checkedAt:now,error:read.error};continue;}
    const changedAt=read.sha256===doc.reviewedSha256?null:read.sha256===previous.sha256?previous.changedAt??now:now;
    state.guidance[doc.id]={checkedAt:now,error:null,sha256:read.sha256,changedAt,acknowledgedSha256:previous.acknowledgedSha256};
  }
  for(const [index,provider] of MODEL_DOCS_PROVIDERS.entries()){
    const previous=state.providers[provider.id]??{checkedAt:null,error:null,seen:[],baselineAt:null};
    const result=results[index]!;
    if('error' in result){state.providers[provider.id]={...previous,checkedAt:now,error:result.error};continue;}
    const baseline=!previous.baselineAt;
    const known=new Set([...provider.knownModels,...previous.seen]);
    if(!baseline)for(const id of result.ids){
      if(known.has(id)||state.newModels.some(model=>model.provider===provider.id&&model.id===id))continue;
      state.newModels.unshift({provider:provider.id,id,firstSeenAt:now,modelsUrl:provider.modelsUrl,promptingUrl:provider.promptingUrl,acknowledgedAt:null});
    }
    const seen=[...previous.seen.filter(id=>!result.ids.includes(id)),...result.ids].slice(-MODEL_DOCS_IDS_PER_PROVIDER_MAX);
    state.providers[provider.id]={checkedAt:now,error:null,seen,baselineAt:previous.baselineAt??now};
  }
  state.newModels=state.newModels.slice(0,MODEL_DOCS_NEW_MAX);
  state.checkedAt=now;
  writeModelDocsWatchState(input.appDataDir,state);
  return state;
}

/** 「확인했어요」: every new model and edited guide shown so far is marked as seen by the person. */
export function acknowledgeModelDocs(appDataDir:string,now=new Date()):ModelDocsWatchState{
  const state=readModelDocsWatchState(appDataDir);
  const guides=officialGuidanceDocsFor('prompting').filter(doc=>officialGuidanceNeedsReview(doc,state.guidance[doc.id]));
  if(!state.newModels.some(model=>!model.acknowledgedAt)&&!guides.length)return state;
  state.newModels=state.newModels.map(model=>model.acknowledgedAt?model:{...model,acknowledgedAt:now.toISOString()});
  for(const doc of guides)state.guidance[doc.id]={...state.guidance[doc.id]!,acknowledgedSha256:state.guidance[doc.id]!.sha256};
  writeModelDocsWatchState(appDataDir,state);
  return state;
}

export function modelDocsSummary(state:ModelDocsWatchState):ModelDocsSummary{
  return {
    reviewedAt:MODEL_PROMPTING_DOCS_REVIEWED_AT,
    checkedAt:state.checkedAt,
    failing:MODEL_DOCS_PROVIDERS.filter(provider=>state.providers[provider.id]?.error).map(provider=>provider.name),
    unacknowledged:state.newModels.filter(model=>!model.acknowledgedAt).slice(0,10).map(model=>({
      provider:MODEL_DOCS_PROVIDERS.find(provider=>provider.id===model.provider)?.name??model.provider,
      id:model.id,firstSeenAt:model.firstSeenAt,promptingUrl:model.promptingUrl,modelsUrl:model.modelsUrl,
    })),
    guidanceChanged:officialGuidanceDocsFor('prompting').filter(doc=>officialGuidanceNeedsReview(doc,state.guidance[doc.id]))
      .map(doc=>({id:doc.id,title:doc.title,url:doc.url,changedAt:state.guidance[doc.id]!.changedAt??state.guidance[doc.id]!.checkedAt??''})),
    guidanceFailing:officialGuidanceDocsFor('prompting').filter(doc=>state.guidance[doc.id]?.error).map(doc=>doc.title),
  };
}

export function modelDocsCheckDue(state:ModelDocsWatchState,now=Date.now()):boolean{
  const last=state.checkedAt?Date.parse(state.checkedAt):Number.NaN;
  return Number.isNaN(last)||now-last>=MODEL_DOCS_CHECK_INTERVAL_MS||last>now;
}

/**
 * The sidecar's follower: a first look shortly after start, then every few hours it checks whether a day
 * has passed. `enabled` is read on every tick, so switching prompt clarity off stops it without a restart.
 */
export function startModelDocsWatch(input:{appDataDir:string;enabled:()=>boolean;fetch:ModelDocsFetch;firstDelayMs?:number;tickMs?:number;log?:(line:string)=>void}){
  let running=false,stopped=false;
  const tick=async()=>{
    if(stopped||running)return;
    try{
      if(!input.enabled()||!modelDocsCheckDue(readModelDocsWatchState(input.appDataDir)))return;
      running=true;
      const state=await runModelDocsCheck({appDataDir:input.appDataDir,fetch:input.fetch});
      const summary=modelDocsSummary(state),failing=[...summary.failing,...summary.guidanceFailing];
      input.log?.(`[model-docs] checked; ${summary.unacknowledged.length} new model(s), ${summary.guidanceChanged.length} edited guide(s) waiting${failing.length?`; failing: ${failing.join(', ')}`:''}`);
    }catch{input.log?.('[model-docs] check failed');}
    finally{running=false;}
  };
  const first=setTimeout(()=>void tick(),input.firstDelayMs??90_000);
  const interval=setInterval(()=>void tick(),input.tickMs??6*60*60*1000);
  (first as {unref?:()=>void}).unref?.();(interval as {unref?:()=>void}).unref?.();
  return {stop(){stopped=true;clearTimeout(first);clearInterval(interval);},checkNow:tick};
}
