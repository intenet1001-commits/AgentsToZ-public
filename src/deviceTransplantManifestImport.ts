import {DEVICE_BACKUP_ITEM_MAX_BYTES,DEVICE_BACKUP_MAX_ITEMS,type DeviceBackupItemStatus,type DeviceBackupManifest,type DeviceBackupManifestItem,type DeviceBackupManifestStore,type DeviceBackupStatus} from './deviceBackupManifest';
import {deviceBackupRefPrefix,isDeviceBackupRef} from './deviceBackupPush';

/**
 * 백업 기록 내보내기·가져오기 (설계 §3 1단계, 2단계 — DB 매니페스트(1b)가 승인되기 전까지의 이동 수단).
 *
 * A backup travels from the old device to the new one as the manifest JSON file. The new device treats that file as
 * untrusted: {@link parseImportedManifest} accepts exactly `DeviceBackupManifest` version 1 and nothing else.
 * - Size: the whole text is capped before parsing; at most {@link DEVICE_BACKUP_MAX_ITEMS} items of 64KB each.
 * - Shape: every object has exactly its known keys (an unknown key, `__proto__` included, is refused), every value its type.
 * - Git: SHAs are 40 or 64 lowercase hex. `refPrefix` must be the one this backup's seat, time and ID produce, and every
 *   ref must be exactly `<refPrefix>/heads/<branch>`, `…/detached/<worktree>` or `…/wip/<worktree>`. Branch names follow
 *   `git check-ref-format` (no `..`, `@{`, `~^:?*[\`, spaces, control characters, leading `-`, `.lock`, …).
 * - Paths: '/'-separated relative paths only (`\` is read as `/` first). No absolute path, drive letter, `.`/`..` or
 *   empty component.
 * - Repositories: `github.com/<owner>/<repo>` (an `https://github.com/…` address is reduced to that key). A local
 *   repository (`file://…`, `file:<name>`) only with `allowLocal` (tests). A user name or password in an address refuses
 *   the whole file. Any other address refuses the file when its item says something was sent there (`pushed`,
 *   `unknown`, `failed`); a `skipped` item sent nothing anywhere, so its unusable address is dropped (null), never kept.
 * Errors carry a fixed code, a fixed Korean message and the field's schema path (key names and indexes only). A value
 * from the file is never put into an error. The result is a new, normalized, deep-frozen object.
 */
export const DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES=DEVICE_BACKUP_MAX_ITEMS*DEVICE_BACKUP_ITEM_MAX_BYTES+256*1024;

const MESSAGES={
  DEVICE_TRANSPLANT_IMPORT_NOT_TEXT:'가져올 백업 기록을 읽지 못했습니다.',
  DEVICE_TRANSPLANT_IMPORT_TOO_LARGE:'가져올 백업 기록이 너무 큽니다.',
  DEVICE_TRANSPLANT_IMPORT_NOT_JSON:'백업 기록 파일의 형식이 아닙니다.',
  DEVICE_TRANSPLANT_IMPORT_NOT_MANIFEST:'백업 기록 파일의 형식이 아닙니다.',
  DEVICE_TRANSPLANT_IMPORT_VERSION:'이 앱이 읽을 수 없는 백업 기록 버전입니다.',
  DEVICE_TRANSPLANT_IMPORT_UNKNOWN_KEY:'백업 기록에 알 수 없는 항목이 있어 가져오지 않았습니다.',
  DEVICE_TRANSPLANT_IMPORT_MISSING_KEY:'백업 기록에 빠진 항목이 있어 가져오지 않았습니다.',
  DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID:'백업 기록의 형식을 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_NOT_FINISHED:'아직 끝나지 않은 백업입니다. 끝난 백업을 고르세요.',
  DEVICE_TRANSPLANT_IMPORT_TOO_MANY_ITEMS:'한 백업에 담을 수 있는 프로젝트 수(256개)를 넘었습니다.',
  DEVICE_TRANSPLANT_IMPORT_ITEM_TOO_LARGE:'백업 항목 기록이 너무 큽니다.',
  DEVICE_TRANSPLANT_IMPORT_DUPLICATE:'백업 기록에 같은 항목이 두 번 있습니다.',
  DEVICE_TRANSPLANT_IMPORT_ID_INVALID:'백업 기록의 ID 형식을 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_TIME_INVALID:'백업 기록의 시각을 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_SHA_INVALID:'백업 기록의 커밋 ID를 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID:'백업 기록의 ref 위치가 이 백업과 맞지 않습니다.',
  DEVICE_TRANSPLANT_IMPORT_REF_INVALID:'백업 기록의 ref 이름을 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_BRANCH_INVALID:'백업 기록의 브랜치 이름을 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_PATH_INVALID:'백업 기록의 폴더 경로를 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_ROOT_UNKNOWN:'백업 기록의 폴더 위치를 확인하세요.',
  DEVICE_TRANSPLANT_IMPORT_REPO_CREDENTIALS:'저장소 주소에 로그인 정보가 들어 있어 가져오지 않았습니다.',
  DEVICE_TRANSPLANT_IMPORT_REPO_UNSUPPORTED:'GitHub 저장소가 아닌 항목이 있어 가져오지 않았습니다.',
  DEVICE_TRANSPLANT_IMPORT_REPO_LOCAL_NOT_ALLOWED:'원래 기기의 폴더를 가리키는 저장소는 가져올 수 없습니다.',
  DEVICE_TRANSPLANT_EXPORT_NOT_FOUND:'내보낼 백업 기록이 없습니다.',
  DEVICE_TRANSPLANT_EXPORT_NOT_FINISHED:'아직 끝나지 않은 백업은 내보낼 수 없습니다.',
  DEVICE_TRANSPLANT_EXPORT_INVALID:'다른 기기에서 읽을 수 없는 백업 기록이라 내보내지 않았습니다.',
} as const;
export type DeviceTransplantImportCode=keyof typeof MESSAGES;

export class DeviceTransplantImportError extends Error {
  /**
   * `field`: where in the file, as schema key names and indexes (`items[3].branches[0].ref`), never a value from it.
   * `reason`: for `DEVICE_TRANSPLANT_EXPORT_INVALID`, the import code the local record failed with.
   */
  constructor(readonly code:DeviceTransplantImportCode,readonly field:string|null=null,readonly reason:DeviceTransplantImportCode|null=null){
    super(MESSAGES[code]);this.name='DeviceTransplantImportError';
  }
}

export interface DeviceTransplantImportOptions {
  /** Accept `file://…` and `file:<name>` repositories. Tests only: another device cannot reach this device's folders. */
  allowLocal?:boolean;
}
export interface DeviceTransplantExport {fileName:string;text:string}

type Raw=Record<string,unknown>;
type Ctx={allowLocal:boolean;prefix:string;rootKeys:ReadonlySet<string>};

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_ANY_CASE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64=/^[0-9a-f]{64}$/;
const SHA=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SEAT=/^[a-z0-9][a-z0-9-]{0,39}$/;
/** Workspace root IDs (≤200 characters), profile IDs, GitHub repository node IDs. */
const ID_TOKEN=/^[A-Za-z0-9][A-Za-z0-9_=+/.:-]{0,199}$/;
const CODE=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const WORKTREE_KEY=/^(?:main|wt-[0-9a-f]{8})$/;
const ISO_TIME=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const GITHUB_SEGMENT=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const LOCAL_KEY=/^file:[A-Za-z0-9._-]{1,100}$/;
/** C0/C1 controls, zero-width and bidi controls, line separators, BOM: never in a name the screen shows. */
const UNSAFE_TEXT=/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

const MANIFEST_KEYS=['version','backupId','profileId','sourceDeviceId','seat','platform','appBuild','createdAt','finishedAt','status','planHash','refPrefix','roots','items','checklist'] as const;
const ITEM_KEYS=['itemKey','name','memoryId','rootKey','relPath','repoKey','visibility','repositoryId','defaultBranch','currentBranch','branches','worktrees','wip',
  'ignoredSecretNames','lfs','submodules','filters','memory','identity','authorWarning','blockedFiles','result','truncated'] as const;
const BRANCH_KEYS=['name','sha','upstream','ahead','ref'] as const;
const WORKTREE_KEYS=['key','relPath','branch','head','detachedRef','wipRef','wip','index','wipSkipped'] as const;
/** List caps are the writer's own (`boundManifestItem`, `finish`); a checklist line can name ten projects. */
const LIMITS={roots:64,checklist:64,branches:256,worktrees:16,secretNames:64,blockedFiles:32,submodules:32,name:1000,text:16_000,path:1024};

function fail(code:DeviceTransplantImportCode,field:string|null=null):never{throw new DeviceTransplantImportError(code,field||null);}
const at=(base:string,key:string|number)=>typeof key==='number'?`${base}[${key}]`:base?`${base}.${key}`:key;

function isPlainObject(value:unknown):value is Raw{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const proto=Object.getPrototypeOf(value);
  return proto===Object.prototype||proto===null;
}
/** Exactly these keys: an unknown one is refused without naming it, a missing one is named by its schema name. */
function record(value:unknown,field:string,required:readonly string[],optional:readonly string[]=[]):Raw{
  if(!isPlainObject(value))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  const allowed=new Set([...required,...optional]);
  for(const key of Object.keys(value))if(!allowed.has(key))fail('DEVICE_TRANSPLANT_IMPORT_UNKNOWN_KEY',field);
  for(const key of required)if(!Object.prototype.hasOwnProperty.call(value,key))fail('DEVICE_TRANSPLANT_IMPORT_MISSING_KEY',at(field,key));
  return value;
}
function list(value:unknown,field:string,max:number,tooMany:DeviceTransplantImportCode='DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID'):unknown[]{
  if(!Array.isArray(value))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  if(value.length>max)fail(tooMany,field);
  return value;
}
function nullable<T>(value:unknown,read:(v:unknown)=>T):T|null{return value===null?null:read(value);}
function bool(value:unknown,field:string):boolean{if(typeof value!=='boolean')fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);return value;}
function count(value:unknown,field:string):number{
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  return value;
}
function oneOf<T extends string>(value:unknown,field:string,allowed:readonly T[]):T{
  if(typeof value!=='string'||!(allowed as readonly string[]).includes(value))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  return value as T;
}
function matching(value:unknown,field:string,pattern:RegExp,code:DeviceTransplantImportCode='DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID'):string{
  if(typeof value!=='string'||!pattern.test(value))fail(code,field);
  return value;
}
/** Text a screen shows (names, file names, checklist lines): bounded, no control or direction-changing characters. */
function text(value:unknown,field:string,max:number):string{
  if(typeof value!=='string'||!value.trim()||value.length>max||UNSAFE_TEXT.test(value))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  return value;
}
function time(value:unknown,field:string):string{
  if(typeof value!=='string'||!ISO_TIME.test(value)||!Number.isFinite(Date.parse(value)))fail('DEVICE_TRANSPLANT_IMPORT_TIME_INVALID',field);
  return value;
}
const sha=(value:unknown,field:string)=>matching(value,field,SHA,'DEVICE_TRANSPLANT_IMPORT_SHA_INVALID');
const code=(value:unknown,field:string)=>matching(value,field,CODE);

/** A short ref name as `git check-ref-format --branch` would accept it (used for branches and upstreams). */
export function isValidImportedBranchName(name:unknown):name is string{
  if(typeof name!=='string'||!name||Buffer.byteLength(name,'utf8')>255)return false;
  if(UNSAFE_TEXT.test(name)||/[\s~^:?*[\\]/.test(name))return false;
  if(name.startsWith('-')||name==='HEAD'||name==='@'||name.includes('..')||name.includes('@{'))return false;
  if(name.startsWith('/')||name.endsWith('/')||name.endsWith('.')||name.includes('//'))return false;
  return name.split('/').every(part=>part.length>0&&!part.startsWith('.')&&!part.endsWith('.lock'));
}
function branch(value:unknown,field:string):string{
  if(!isValidImportedBranchName(value))fail('DEVICE_TRANSPLANT_IMPORT_BRANCH_INVALID',field);
  return value;
}

/**
 * A '/'-separated path relative to a workspace root. `\` (a Windows source) is read as `/` before checking, so
 * `a\..\b` is refused like `a/../b`. The empty path is the root itself.
 */
export function normalizeImportedRelPath(value:unknown):string|null{
  if(typeof value!=='string'||value.length>LIMITS.path)return null;
  const path=value.replace(/\\/g,'/');
  if(path==='')return '';
  if(UNSAFE_TEXT.test(path)||path.startsWith('/')||/^[A-Za-z]:/.test(path))return null;
  return path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..'&&part.length<=255)?path:null;
}
function relPath(value:unknown,field:string):string{
  const path=normalizeImportedRelPath(value);
  if(path===null)fail('DEVICE_TRANSPLANT_IMPORT_PATH_INVALID',field);
  return path;
}

type RepoClass={kind:'github'|'local';key:string}|{kind:'unsupported'};
/**
 * GitHub (`github.com/owner/repo`), local, or unsupported. A user name or password anywhere refuses the whole file:
 * the address is never classified, kept or shown.
 */
function classifyRepoKey(value:string,field:string):RepoClass{
  if(!value||value.length>512||/\s/.test(value)||UNSAFE_TEXT.test(value))return {kind:'unsupported'};
  if(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)){
    let url:URL;
    try{url=new URL(value);}catch{return /@/.test(value)?fail('DEVICE_TRANSPLANT_IMPORT_REPO_CREDENTIALS',field):{kind:'unsupported'};}
    if(url.username||url.password)fail('DEVICE_TRANSPLANT_IMPORT_REPO_CREDENTIALS',field);
    if(url.search||url.hash||value.includes('?')||value.includes('#'))return {kind:'unsupported'};
    if(url.protocol==='file:')return (url.host===''||url.host==='localhost')&&url.pathname.length>1?{kind:'local',key:value}:{kind:'unsupported'};
    if(url.protocol!=='https:'||url.hostname!=='github.com'||url.port)return {kind:'unsupported'};
    const m=/^\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.pathname);
    return m&&GITHUB_SEGMENT.test(m[1]!)&&GITHUB_SEGMENT.test(m[2]!)?{kind:'github',key:`github.com/${m[1]}/${m[2]}`}:{kind:'unsupported'};
  }
  // A key never carries a user: `tok@github.com/o/r` is a credential, not an address.
  if(value.includes('@'))fail('DEVICE_TRANSPLANT_IMPORT_REPO_CREDENTIALS',field);
  if(LOCAL_KEY.test(value))return {kind:'local',key:value};
  const m=/^github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(value);
  return m&&GITHUB_SEGMENT.test(m[1]!)&&GITHUB_SEGMENT.test(m[2]!)?{kind:'github',key:`github.com/${m[1]}/${m[2]}`}:{kind:'unsupported'};
}
function repoKey(value:unknown,field:string,status:DeviceBackupItemStatus,allowLocal:boolean):string|null{
  if(value===null)return null;
  if(typeof value!=='string')fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',field);
  const repo=classifyRepoKey(value,field);
  if(repo.kind==='github'||(repo.kind==='local'&&allowLocal))return repo.key;
  // Nothing of a skipped item went anywhere: an address this device cannot use is dropped rather than refused.
  if(status==='skipped')return null;
  return fail(repo.kind==='local'?'DEVICE_TRANSPLANT_IMPORT_REPO_LOCAL_NOT_ALLOWED':'DEVICE_TRANSPLANT_IMPORT_REPO_UNSUPPORTED',field);
}

function backupRef(value:unknown,field:string,expected:string):string{
  if(typeof value!=='string'||value!==expected||!isDeviceBackupRef(value))fail('DEVICE_TRANSPLANT_IMPORT_REF_INVALID',field);
  return value;
}

function unique(values:readonly string[],field:string){if(new Set(values).size!==values.length)fail('DEVICE_TRANSPLANT_IMPORT_DUPLICATE',field);}

function readItem(raw:unknown,f:string,ctx:Ctx):DeviceBackupManifestItem{
  const r=record(raw,f,ITEM_KEYS,['publicWithheld']);
  const res=record(r.result,at(f,'result'),['status','code','verifiedAt']);
  const status=oneOf<DeviceBackupItemStatus>(res.status,at(at(f,'result'),'status'),['pushed','skipped','failed','unknown']);
  const result={status,code:nullable(res.code,v=>code(v,at(at(f,'result'),'code'))),verifiedAt:nullable(res.verifiedAt,v=>time(v,at(at(f,'result'),'verifiedAt')))};
  const rootKey=nullable(r.rootKey,v=>matching(v,at(f,'rootKey'),ID_TOKEN));
  if(rootKey!==null&&!ctx.rootKeys.has(rootKey))fail('DEVICE_TRANSPLANT_IMPORT_ROOT_UNKNOWN',at(f,'rootKey'));
  const bf=at(f,'branches');
  const branches=list(r.branches,bf,LIMITS.branches).map((value,i)=>{
    const b=record(value,at(bf,i),BRANCH_KEYS),name=branch(b.name,at(at(bf,i),'name'));
    return {name,sha:sha(b.sha,at(at(bf,i),'sha')),upstream:nullable(b.upstream,v=>branch(v,at(at(bf,i),'upstream'))),
      ahead:nullable(b.ahead,v=>count(v,at(at(bf,i),'ahead'))),ref:backupRef(b.ref,at(at(bf,i),'ref'),`${ctx.prefix}/heads/${name}`)};
  });
  unique(branches.map(b=>b.name),bf);
  const wf=at(f,'worktrees');
  const worktrees=list(r.worktrees,wf,LIMITS.worktrees).map((value,i)=>{
    const w=record(value,at(wf,i),WORKTREE_KEYS),g=(k:string)=>at(at(wf,i),k),key=matching(w.key,g('key'),WORKTREE_KEY);
    const row={key,relPath:nullable(w.relPath,v=>relPath(v,g('relPath'))),branch:nullable(w.branch,v=>branch(v,g('branch'))),head:nullable(w.head,v=>sha(v,g('head'))),
      detachedRef:nullable(w.detachedRef,v=>backupRef(v,g('detachedRef'),`${ctx.prefix}/detached/${key}`)),
      wipRef:nullable(w.wipRef,v=>backupRef(v,g('wipRef'),`${ctx.prefix}/wip/${key}`)),
      wip:nullable(w.wip,v=>sha(v,g('wip'))),index:nullable(w.index,v=>sha(v,g('index'))),wipSkipped:nullable(w.wipSkipped,v=>code(v,g('wipSkipped')))};
    // What the backup writes together is read together: a ref without its commit (or the reverse) is not a backup.
    if(row.detachedRef!==null&&row.head===null)fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',g('head'));
    if((row.wipRef===null)!==(row.wip===null)||(row.wip===null)!==(row.index===null))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',g('wip'));
    return row;
  });
  unique(worktrees.map(w=>w.key),wf);
  const wipRaw=record(r.wip,at(f,'wip'),['included','skipped']);
  const wip={included:bool(wipRaw.included,at(at(f,'wip'),'included')),skipped:nullable(wipRaw.skipped,v=>code(v,at(at(f,'wip'),'skipped')))};
  if(wip.included!==worktrees.some(w=>w.wipRef!==null))fail('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID',at(at(f,'wip'),'included'));
  const mem=record(r.memory,at(f,'memory'),['tracking']);
  const sf=at(f,'ignoredSecretNames'),blf=at(f,'blockedFiles'),smf=at(f,'submodules');
  const item:DeviceBackupManifestItem={
    itemKey:matching(r.itemKey,at(f,'itemKey'),HEX64,'DEVICE_TRANSPLANT_IMPORT_ID_INVALID'),
    name:text(r.name,at(f,'name'),LIMITS.name),
    memoryId:nullable(r.memoryId,v=>matching(v,at(f,'memoryId'),UUID_ANY_CASE,'DEVICE_TRANSPLANT_IMPORT_ID_INVALID').toLowerCase()),
    rootKey,relPath:nullable(r.relPath,v=>relPath(v,at(f,'relPath'))),
    repoKey:repoKey(r.repoKey,at(f,'repoKey'),status,ctx.allowLocal),
    visibility:nullable(r.visibility,v=>oneOf(v,at(f,'visibility'),['PRIVATE','PUBLIC','LOCAL'] as const)),
    repositoryId:nullable(r.repositoryId,v=>matching(v,at(f,'repositoryId'),ID_TOKEN)),
    defaultBranch:nullable(r.defaultBranch,v=>branch(v,at(f,'defaultBranch'))),
    currentBranch:nullable(r.currentBranch,v=>branch(v,at(f,'currentBranch'))),
    branches,worktrees,wip,
    ignoredSecretNames:list(r.ignoredSecretNames,sf,LIMITS.secretNames).map((v,i)=>text(v,at(sf,i),LIMITS.path)),
    lfs:bool(r.lfs,at(f,'lfs')),
    submodules:list(r.submodules,smf,LIMITS.submodules).map((v,i)=>text(v,at(smf,i),LIMITS.path)),
    filters:bool(r.filters,at(f,'filters')),
    memory:{tracking:oneOf(mem.tracking,at(at(f,'memory'),'tracking'),['tracked','untracked','ignored','absent'] as const)},
    identity:nullable(r.identity,v=>oneOf(v,at(f,'identity'),['person','fallback'] as const)),
    authorWarning:nullable(r.authorWarning,v=>code(v,at(f,'authorWarning'))),
    blockedFiles:list(r.blockedFiles,blf,LIMITS.blockedFiles).map((v,i)=>{
      const b=record(v,at(blf,i),['path','reason']);
      return {path:text(b.path,at(at(blf,i),'path'),LIMITS.path),reason:code(b.reason,at(at(blf,i),'reason'))};
    }),
    result,
    truncated:bool(r.truncated,at(f,'truncated')),
  };
  if(r.publicWithheld!==undefined)item.publicWithheld=count(r.publicWithheld,at(f,'publicWithheld'));
  if(Buffer.byteLength(JSON.stringify(item),'utf8')>DEVICE_BACKUP_ITEM_MAX_BYTES)fail('DEVICE_TRANSPLANT_IMPORT_ITEM_TOO_LARGE',f);
  return item;
}

function deepFreeze<T>(value:T):T{
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const inner of Object.values(value))deepFreeze(inner);Object.freeze(value);}
  return value;
}

/**
 * Read an exported backup record from another device. Throws {@link DeviceTransplantImportError} for anything that is
 * not exactly a finished version-1 manifest. The returned object is new, normalized and deep-frozen.
 */
export function parseImportedManifest(input:unknown,options:DeviceTransplantImportOptions={}):Readonly<DeviceBackupManifest>{
  if(typeof input!=='string')fail('DEVICE_TRANSPLANT_IMPORT_NOT_TEXT');
  if(Buffer.byteLength(input,'utf8')>DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES)fail('DEVICE_TRANSPLANT_IMPORT_TOO_LARGE');
  let parsed:unknown;
  try{parsed=JSON.parse(input.charCodeAt(0)===0xfeff?input.slice(1):input);}catch{fail('DEVICE_TRANSPLANT_IMPORT_NOT_JSON');}
  if(!isPlainObject(parsed))fail('DEVICE_TRANSPLANT_IMPORT_NOT_MANIFEST');
  if(parsed.version!==1)fail('DEVICE_TRANSPLANT_IMPORT_VERSION','version');
  const r=record(parsed,'',MANIFEST_KEYS);
  const backupId=matching(r.backupId,'backupId',UUID,'DEVICE_TRANSPLANT_IMPORT_ID_INVALID');
  const status=oneOf<DeviceBackupStatus>(r.status,'status',['running','complete','partial','failed']);
  if(status==='running')fail('DEVICE_TRANSPLANT_IMPORT_NOT_FINISHED','status');
  const seat=matching(r.seat,'seat',SEAT);
  const createdAt=time(r.createdAt,'createdAt');
  let prefix:string;
  try{prefix=deviceBackupRefPrefix(seat,createdAt,backupId);}catch{return fail('DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID','refPrefix');}
  // The prefix is recomputed, not trusted: every ref below must sit under this backup's own place.
  if(r.refPrefix!==prefix)fail('DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID','refPrefix');
  const roots=list(r.roots,'roots',LIMITS.roots).map((value,i)=>{
    const root=record(value,at('roots',i),['rootKey','name']);
    return {rootKey:matching(root.rootKey,at(at('roots',i),'rootKey'),ID_TOKEN),name:text(root.name,at(at('roots',i),'name'),LIMITS.name)};
  });
  unique(roots.map(root=>root.rootKey),'roots');
  const ctx:Ctx={allowLocal:options.allowLocal===true,prefix,rootKeys:new Set(roots.map(root=>root.rootKey))};
  const items=list(r.items,'items',DEVICE_BACKUP_MAX_ITEMS,'DEVICE_TRANSPLANT_IMPORT_TOO_MANY_ITEMS').map((value,i)=>readItem(value,at('items',i),ctx));
  unique(items.map(item=>item.itemKey),'items');
  const manifest:DeviceBackupManifest={
    version:1,backupId,
    profileId:nullable(r.profileId,v=>matching(v,'profileId',ID_TOKEN,'DEVICE_TRANSPLANT_IMPORT_ID_INVALID')),
    sourceDeviceId:nullable(r.sourceDeviceId,v=>matching(v,'sourceDeviceId',UUID_ANY_CASE,'DEVICE_TRANSPLANT_IMPORT_ID_INVALID')),
    seat,platform:oneOf(r.platform,'platform',['darwin','win32','linux'] as const),
    appBuild:nullable(r.appBuild,v=>count(v,'appBuild')),
    createdAt,finishedAt:time(r.finishedAt,'finishedAt'),
    status,planHash:matching(r.planHash,'planHash',HEX64),refPrefix:prefix,roots,items,
    checklist:list(r.checklist,'checklist',LIMITS.checklist).map((v,i)=>text(v,at('checklist',i),LIMITS.text)),
  };
  return deepFreeze(manifest);
}

/** `agentstoz-backup-<seat>-<UTC>-<id8>.json`, from the backup's own ref place (no device or folder name). */
export function deviceTransplantExportFileName(manifest:Pick<DeviceBackupManifest,'seat'|'refPrefix'>):string{
  const tail=manifest.refPrefix.split('/').pop()??'backup';
  return `agentstoz-backup-${manifest.seat}-${tail}.json`;
}

/**
 * The file a person carries to the new device. Only a finished backup is exported, and only in the form the
 * importer accepts (the local record goes through {@link parseImportedManifest} first), so what leaves this device is
 * exactly what the other side will read. An ID the store refuses throws the store's own error.
 */
export function exportManifest(store:DeviceBackupManifestStore,backupId:string,options:DeviceTransplantImportOptions={}):DeviceTransplantExport{
  const manifest=store.read(backupId);
  if(!manifest)throw new DeviceTransplantImportError('DEVICE_TRANSPLANT_EXPORT_NOT_FOUND');
  if(manifest.status==='running')throw new DeviceTransplantImportError('DEVICE_TRANSPLANT_EXPORT_NOT_FINISHED','status');
  let normalized:Readonly<DeviceBackupManifest>;
  try{normalized=parseImportedManifest(JSON.stringify(manifest),options);}
  catch(error){
    if(error instanceof DeviceTransplantImportError)throw new DeviceTransplantImportError('DEVICE_TRANSPLANT_EXPORT_INVALID',error.field,error.code);
    throw error;
  }
  return {fileName:deviceTransplantExportFileName(normalized),text:`${JSON.stringify(normalized)}\n`};
}
