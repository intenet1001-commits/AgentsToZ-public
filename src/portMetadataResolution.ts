import {githubRepositoryUrls} from './githubUrls';
import {portFenceGeneration} from './portDurableFence';
import {findPortUploadMetadataConflicts,PORT_UPLOAD_FIELD_LABELS,type PortUploadMetadataField,type PortUploadMetadataRow} from './portUploadConflict';

/**
 * K-2c: one project's 「프로젝트 정보 차이」 resolved field by field (docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md K).
 *
 * Pure plan, no I/O. The app applies it in this order, and only after the person confirmed every choice:
 *  1. `patch` and `memo` go to this Mac first (the remote values the person chose, and any field only the remote had —
 *     this Mac never knew it, so it is adopted rather than sent back empty, exactly as a conflict-free Pull would);
 *  2. only when a field keeps this Mac's value (`pushLocal`) is the merged row uploaded once, carrying `expectedGeneration`:
 *     the remote generation that was compared. The durable-fence RPC refuses it if the remote moved again since.
 * Nothing here retries, and choosing the remote side never writes to Supabase.
 */
export type PortMetadataChoice='local'|'remote';
export interface PortMetadataResolutionPlan{
  /** Fields to set on this Mac's row (remote values chosen, plus remote-only fields this Mac lacked). */
  patch:Record<string,unknown>;
  /** The remote memo, when the person chose it. */
  memo?:{content:string;updatedAt:string};
  /** True when at least one field keeps this Mac's value: Supabase must receive the merged row. */
  pushLocal:boolean;
  /** The reviewed remote generation; the upload is a compare-and-set against it. */
  expectedGeneration:string;
  /** The merged row (this Mac's row with `patch` and the chosen memo), for the upload. */
  next:PortUploadMetadataRow;
}

const TEXT_FIELDS=['name','commandPath','terminalCommand','folderPath','worktreeParentId','deployUrl','manualPath','logFilePath','category','description'] as const;
type TextField=typeof TEXT_FIELDS[number];

function remoteValue(remote:PortUploadMetadataRow,field:PortUploadMetadataField):Record<string,unknown>{
  if(field==='githubUrls'){const urls=githubRepositoryUrls(remote);return urls.length?{githubUrl:urls[0],githubUrls:urls}:{githubUrl:'',githubUrls:[]};}
  if(field==='port')return {port:remote.port??undefined};
  if(field==='favorite')return {favorite:remote.favorite??false};
  if(field==='name'){
    const name=remote.name??'';
    if(!name.trim())throw new Error('프로젝트명은 비울 수 없습니다. 이 기기 값을 고르세요.');
    return {name};
  }
  // The portal clears optional text to NULL; the desktop editor keeps '' for a clear.
  return {[field]:(remote[field as TextField]??'') as string};
}

export function planPortMetadataResolution(input:{
  local:PortUploadMetadataRow;remote:PortUploadMetadataRow;
  /** The differing fields as findPortUploadMetadataConflicts reported them for this project. */
  fields:readonly PortUploadMetadataField[];
  choices:Readonly<Record<string,PortMetadataChoice>>;
}):PortMetadataResolutionPlan{
  const {local,remote,fields,choices}=input;
  if(local.id!==remote.id)throw new Error('같은 프로젝트의 두 값만 비교할 수 있습니다.');
  if(!fields.length||fields.some(field=>choices[field]!=='local'&&choices[field]!=='remote'))
    throw new Error('모든 항목에서 이 기기 값 또는 원격 값을 고르세요.');
  const patch:Record<string,unknown>={};
  let memo:PortMetadataResolutionPlan['memo'];
  for(const field of fields){
    if(choices[field]!=='remote')continue;
    if(field==='memo'){memo={content:remote.memo??'',updatedAt:remote.memoUpdatedAt??new Date(0).toISOString()};continue;}
    Object.assign(patch,remoteValue(remote,field));
  }
  // A field only the remote has was never a difference: adopt it, as a conflict-free Pull would (mergePortUploadFields).
  for(const field of Object.keys(PORT_UPLOAD_FIELD_LABELS) as PortUploadMetadataField[]){
    if(fields.includes(field)||field==='memo')continue;
    if(field==='githubUrls'){
      if(githubRepositoryUrls(local).length===0&&!Array.isArray(local.githubUrls)&&local.githubUrl!==''&&githubRepositoryUrls(remote).length)Object.assign(patch,remoteValue(remote,field));
      continue;
    }
    const known=field==='port'?local.port!=null:field==='favorite'?local.favorite!=null:local[field as TextField]!=null;
    const offered=field==='port'?remote.port!=null:field==='favorite'?remote.favorite!=null:remote[field as TextField]!=null&&remote[field as TextField]!=='';
    if(!known&&offered)Object.assign(patch,remoteValue(remote,field));
  }
  const pushLocal=fields.some(field=>choices[field]==='local');
  const expectedGeneration=portFenceGeneration(remote.syncGeneration??'0');
  const next:PortUploadMetadataRow={...local,...patch,...(memo?{memo:memo.content,memoUpdatedAt:memo.updatedAt}:{}),syncGeneration:expectedGeneration};
  return {patch,...(memo?{memo}:{}),pushLocal,expectedGeneration,next};
}

type ReviewedRows={local:PortUploadMetadataRow;remote:PortUploadMetadataRow;fields:readonly PortUploadMetadataField[]};
/**
 * After one project's values moved (a refused resolution), the review is rebuilt for that project from its fresh rows
 * while every other project keeps the rows the person is reviewing. The app derives its display from `local`/`remote`, so
 * each conflict must find its own two rows there (rebuilding with the refreshed project's rows only crashed the panel).
 */
export function refreshPortMetadataReview(stored:ReadonlyMap<string,ReviewedRows>,projectId:string,freshLocal:PortUploadMetadataRow,freshRemote:PortUploadMetadataRow){
  const others=[...stored].filter(([id])=>id!==projectId);
  const refreshed=findPortUploadMetadataConflicts([freshLocal],[freshRemote]);
  const conflicts=[...others.map(([id,row])=>({id,fields:[...row.fields]})),...refreshed].sort((left,right)=>left.id.localeCompare(right.id));
  return {
    local:[...others.map(([,row])=>row.local),...(refreshed.length?[freshLocal]:[])],
    remote:[...others.map(([,row])=>row.remote),...(refreshed.length?[freshRemote]:[])],
    conflicts,
  };
}
/** Choices for the other projects survive a refresh of one; that project's choices referred to values no longer shown. */
export function keptPortMetadataChoices<T>(choices:Readonly<Record<string,T>>,projectId:string):Record<string,T>{
  const next={...choices};delete next[projectId];return next;
}
