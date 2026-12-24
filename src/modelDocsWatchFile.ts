import {MODEL_DOCS_IDS_PER_PROVIDER_MAX,MODEL_DOCS_PROVIDERS,isModelDocsId,modelDocsProvider,type ModelDocsProviderId} from './modelPromptingDocs';
import {OFFICIAL_GUIDANCE_DOCS,isSha256,type OfficialGuidanceDoc} from './officialGuidanceDocs';

/**
 * Browser-safe shape of the model-docs watch file (src/modelDocsWatch.ts writes it in the app-data folder).
 * Agents may read it (src/promptClarityPolicy.ts points at it), so it holds only validated model ids, the
 * registry's own URLs, times and short error codes — nothing copied from a fetched page.
 */
export const MODEL_DOCS_WATCH_FILE='model-docs-watch.json';
export const MODEL_DOCS_NEW_MAX=50;

export type ModelDocsCheckError='network'|'http'|'redirect'|'too-large'|'no-models-found';
export interface ModelDocsProviderState{
  checkedAt:string|null;
  error:ModelDocsCheckError|null;
  /** Every id seen on the page so far (the first successful read is the silent baseline). */
  seen:string[];
  baselineAt:string|null;
}
export interface ModelDocsNewModel{
  provider:ModelDocsProviderId;
  id:string;
  firstSeenAt:string;
  modelsUrl:string;
  promptingUrl:string;
  /** Set when the person pressed 「확인했어요」 in the card; the entry stays as a record. */
  acknowledgedAt:string|null;
}
/** One official guidance page (src/officialGuidanceDocs.ts) as this device last read it: a fingerprint, never text. */
export type OfficialGuidanceCheckError='network'|'http'|'redirect'|'too-large'|'empty';
export interface OfficialGuidanceState{
  checkedAt:string|null;
  error:OfficialGuidanceCheckError|null;
  sha256:string|null;
  /** When this device first saw the current fingerprint differ from the reviewed one. */
  changedAt:string|null;
  /** 「확인했어요」 on this device for that fingerprint; a later edit shows again. */
  acknowledgedSha256:string|null;
}
export interface ModelDocsWatchState{
  version:1;
  checkedAt:string|null;
  providers:Partial<Record<ModelDocsProviderId,ModelDocsProviderState>>;
  newModels:ModelDocsNewModel[];
  /** Added later inside version 1: a file without it reads as no guidance checked yet. */
  guidance:Record<string,OfficialGuidanceState>;
}
export const EMPTY_MODEL_DOCS_WATCH_STATE:ModelDocsWatchState={version:1,checkedAt:null,providers:{},newModels:[],guidance:{}};

/** The page was edited after its registry review and this device has not acknowledged that edit. */
export function officialGuidanceNeedsReview(doc:OfficialGuidanceDoc,state:OfficialGuidanceState|undefined):boolean{
  return !!state?.sha256&&state.sha256!==doc.reviewedSha256&&state.sha256!==state.acknowledgedSha256;
}

const ERRORS:readonly ModelDocsCheckError[]=['network','http','redirect','too-large','no-models-found'];
const GUIDANCE_ERRORS:readonly OfficialGuidanceCheckError[]=['network','http','redirect','too-large','empty'];
const time=(value:unknown)=>typeof value==='string'&&value.length<=40&&!Number.isNaN(Date.parse(value))?value:null;

/** Anything malformed is dropped entry by entry; an unreadable file reads as empty. */
export function normalizeModelDocsWatchState(value:unknown):ModelDocsWatchState{
  const raw=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
  if(!raw||raw.version!==1)return structuredClone(EMPTY_MODEL_DOCS_WATCH_STATE);
  const providers:ModelDocsWatchState['providers']={};
  const rawProviders=raw.providers&&typeof raw.providers==='object'?raw.providers as Record<string,unknown>:{};
  for(const provider of MODEL_DOCS_PROVIDERS){
    const item=rawProviders[provider.id];
    if(!item||typeof item!=='object')continue;
    const entry=item as Record<string,unknown>;
    const seen=Array.isArray(entry.seen)?[...new Set(entry.seen.filter(id=>isModelDocsId(provider,id)))].slice(-MODEL_DOCS_IDS_PER_PROVIDER_MAX):[];
    providers[provider.id]={checkedAt:time(entry.checkedAt),error:ERRORS.includes(entry.error as ModelDocsCheckError)?entry.error as ModelDocsCheckError:null,
      seen,baselineAt:time(entry.baselineAt)};
  }
  const newModels:ModelDocsNewModel[]=[];
  for(const item of Array.isArray(raw.newModels)?raw.newModels:[]){
    const entry=item&&typeof item==='object'?item as Record<string,unknown>:null;
    const provider=entry?modelDocsProvider(String(entry.provider)):null;
    if(!entry||!provider||!isModelDocsId(provider,entry.id)||!time(entry.firstSeenAt))continue;
    if(newModels.some(model=>model.provider===provider.id&&model.id===entry.id))continue;
    newModels.push({provider:provider.id,id:entry.id,firstSeenAt:time(entry.firstSeenAt)!,modelsUrl:provider.modelsUrl,promptingUrl:provider.promptingUrl,
      acknowledgedAt:time(entry.acknowledgedAt)});
    if(newModels.length>=MODEL_DOCS_NEW_MAX)break;
  }
  const guidance:ModelDocsWatchState['guidance']={};
  const rawGuidance=raw.guidance&&typeof raw.guidance==='object'&&!Array.isArray(raw.guidance)?raw.guidance as Record<string,unknown>:{};
  for(const doc of OFFICIAL_GUIDANCE_DOCS){
    const entry=rawGuidance[doc.id]&&typeof rawGuidance[doc.id]==='object'?rawGuidance[doc.id] as Record<string,unknown>:null;
    if(!entry)continue;
    guidance[doc.id]={checkedAt:time(entry.checkedAt),error:GUIDANCE_ERRORS.includes(entry.error as OfficialGuidanceCheckError)?entry.error as OfficialGuidanceCheckError:null,
      sha256:isSha256(entry.sha256)?entry.sha256:null,changedAt:time(entry.changedAt),acknowledgedSha256:isSha256(entry.acknowledgedSha256)?entry.acknowledgedSha256:null};
  }
  return {version:1,checkedAt:time(raw.checkedAt),providers,newModels,guidance};
}

/** What the consent card shows. */
export interface ModelDocsSummary{
  reviewedAt:string;
  checkedAt:string|null;
  /** Providers whose last check failed, by name. */
  failing:string[];
  /** Not yet acknowledged, newest first, at most 10. */
  unacknowledged:Array<{provider:string;id:string;firstSeenAt:string;promptingUrl:string;modelsUrl:string}>;
  /** Official prompting guides edited after their review and not acknowledged here (src/officialGuidanceDocs.ts). */
  guidanceChanged:Array<{id:string;title:string;url:string;changedAt:string}>;
  /** Titles of guides whose last read failed. */
  guidanceFailing:string[];
}
