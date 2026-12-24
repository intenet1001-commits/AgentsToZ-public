import {posix,win32} from 'node:path';

/**
 * 기기 이식 2단계: 폴더 매핑 (설계 §3 2단계).
 *
 * Pure functions. Nothing here reads or writes the disk or runs git; the only I/O is an optional injected
 * `DeviceTransplantTreeReader` (`git ls-tree -r <sha>` output) that `readTransplantTrees` calls when the engine passes one.
 *
 * - Source roots (manifest `roots`, names only) are paired with the target device's registered roots by name.
 *   A name match is only a suggestion; an item is not ready until a person confirmed its root (`choices`).
 * - `relPath` is checked before it is joined: '..', '.', absolute paths, drive letters, empty segments, NUL and
 *   control characters are refused, and '\' is read as '/'.
 * - On a Windows target the repository's paths are checked in advance (forbidden characters, reserved names,
 *   trailing dot or space, case-only collisions, MAX_PATH, symlinks, executable bits). Problems make the item
 *   `caution`; a person decides whether to continue. Nothing is changed or renamed.
 * - When the source and target OS differ, `commandPath` and `terminalCommand` are cleared and named for the checklist.
 * - A port that the target already uses (or that two transplanted items share) is reported, not changed.
 */

export type DeviceTransplantPlatform='darwin'|'win32'|'linux'|'unknown';
export type DeviceTransplantSeverity='blocked'|'caution'|'info';
export type DeviceTransplantMapStatus='ready'|'caution'|'blocked';

export type DeviceTransplantWarningCode=
  // relPath / root / folder (blocked)
  |'TRANSPLANT_RELPATH_MISSING'|'TRANSPLANT_RELPATH_EMPTY'|'TRANSPLANT_RELPATH_NUL'|'TRANSPLANT_RELPATH_CONTROL'
  |'TRANSPLANT_RELPATH_ABSOLUTE'|'TRANSPLANT_RELPATH_DRIVE'|'TRANSPLANT_RELPATH_EMPTY_SEGMENT'
  |'TRANSPLANT_RELPATH_TRAVERSAL'|'TRANSPLANT_RELPATH_DOT_SEGMENT'|'TRANSPLANT_RELPATH_GIT_DIR'|'TRANSPLANT_RELPATH_TOO_LONG'
  |'TRANSPLANT_RELPATH_INVALID_ON_TARGET'
  |'TRANSPLANT_ROOT_NOT_MAPPED'|'TRANSPLANT_ROOT_UNCONFIRMED'|'TRANSPLANT_ROOT_SKIPPED'|'TRANSPLANT_ROOT_PATH_INVALID'
  |'TRANSPLANT_TARGET_DUPLICATE'|'TRANSPLANT_TARGET_OUTSIDE_ROOT'
  // folder (caution)
  |'TRANSPLANT_TARGET_NESTED'|'TRANSPLANT_FOLDER_PATH_LONG'
  // repository paths on the target (caution unless noted)
  |'WIN_FORBIDDEN_CHAR'|'WIN_RESERVED_NAME'|'WIN_TRAILING_DOT_SPACE'|'WIN_PATH_TOO_LONG'|'WIN_SYMLINK'|'WIN_EXECUTABLE_BIT'
  |'WIN_AUTOCRLF_NOTE'/* info */|'CASE_COLLISION'|'TRANSPLANT_TREE_UNCHECKED'
  // run commands / ports
  |'COMMANDS_CLEARED'/* info */|'PORT_IN_USE'|'PORT_DUPLICATE_IN_TRANSPLANT';

export interface DeviceTransplantWarning {
  code:DeviceTransplantWarningCode;
  severity:DeviceTransplantSeverity;
  /** Short Korean sentence for the panel. */
  message:string;
  /** How many paths (or entries) had this problem. */
  count?:number;
  /** Up to `DEVICE_TRANSPLANT_SAMPLE_MAX` repository-relative paths or names, for the person to look at. */
  samples?:string[];
}

/** The manifest's `roots` row: names only, no absolute path. */
export interface DeviceTransplantSourceRoot {rootKey:string;name:string}
/** A root registered on the target device (`WorkspaceRootPathItem` shape). `path` is absolute on the target. */
export interface DeviceTransplantTargetRoot {id:string;name:string;path:string}

export type DeviceTransplantRootPairState='confirmed'|'suggested'|'unmatched'|'skipped';
export interface DeviceTransplantRootPair {
  sourceRootKey:string;sourceName:string;
  targetRootId:string|null;targetName:string|null;targetPath:string|null;
  state:DeviceTransplantRootPairState;
  /** Why the pair is `unmatched`: no same-name root, more than one, or the chosen id is not registered. */
  reason:'NO_SAME_NAME'|'AMBIGUOUS_NAME'|'CHOICE_UNKNOWN'|null;
}

/** Repository path from `git ls-tree -r`; `mode` is null when only names were listed (`--name-only`). */
export interface DeviceTransplantTreeEntry {path:string;mode:string|null}
/** Injected reader: returns `git ls-tree -r <sha>` output (text) or parsed entries for one item. */
export type DeviceTransplantTreeReader=(request:{itemKey:string;sha:string})=>Promise<string|readonly DeviceTransplantTreeEntry[]>;

export interface DeviceTransplantSourceCommands {commandPath?:string|null;terminalCommand?:string|null}
export type DeviceTransplantCommandField='commandPath'|'terminalCommand';

export interface DeviceTransplantItemInput {
  itemKey:string;name:string;
  rootKey:string|null;relPath:string|null;
  /** A folder a person picked instead of the manifest's place (e.g. after TARGET_NOT_EMPTY). Counts as confirmed. */
  override?:{targetRootId:string;relPath:string}|null;
  commands?:DeviceTransplantSourceCommands|null;
  port?:number|null;
}
export interface DeviceTransplantExistingPort {id?:string|null;name?:string|null;port?:number|null}

export interface DeviceTransplantMapInput {
  sourcePlatform:string;targetPlatform:string;
  roots:readonly DeviceTransplantRootPair[];
  /** Target roots, needed only to resolve `override.targetRootId`. */
  targetRoots?:readonly DeviceTransplantTargetRoot[];
  items:readonly DeviceTransplantItemInput[];
  existingPorts?:readonly DeviceTransplantExistingPort[];
  /** itemKey → repository paths; null means the reader failed. Missing on a Windows target means unchecked. */
  trees?:ReadonlyMap<string,readonly DeviceTransplantTreeEntry[]|null>;
}

export interface DeviceTransplantTargetFolder {
  itemKey:string;name:string;
  /** Absolute folder on the target, or null when the place could not be computed. */
  folderPath:string|null;
  /** The source rootKey the folder came from (null for an item with no place). */
  rootKey:string|null;
  targetRootId:string|null;targetRootPath:string|null;
  /** Normalized '/'-separated relative path actually used (override or manifest). */
  relPath:string|null;
  status:DeviceTransplantMapStatus;
  warnings:DeviceTransplantWarning[];
  /** Run commands for the new registration. Null when cleared or absent. */
  commands:{commandPath:string|null;terminalCommand:string|null};
  /** Fields cleared because the OS differs; the checklist names them. */
  clearedCommands:DeviceTransplantCommandField[];
  port:number|null;
}

export interface DeviceTransplantMapping {
  sourcePlatform:DeviceTransplantPlatform;targetPlatform:DeviceTransplantPlatform;crossOs:boolean;
  roots:DeviceTransplantRootPair[];
  items:DeviceTransplantTargetFolder[];
  counts:Record<DeviceTransplantMapStatus,number>;
}

export const DEVICE_TRANSPLANT_SAMPLE_MAX=8;
export const DEVICE_TRANSPLANT_RELPATH_MAX=1024;
/** MAX_PATH is 260 including the terminating NUL, so 259 characters is the longest usable path. */
export const WINDOWS_MAX_PATH_CHARS=259;
/** CreateDirectory leaves room for an 8.3 file name: a folder longer than 248 characters fails without long paths. */
export const WINDOWS_MAX_DIR_CHARS=248;
const TREE_ENTRY_MAX=200_000;

export function normalizeTransplantPlatform(value:string|null|undefined):DeviceTransplantPlatform{
  return value==='darwin'||value==='win32'||value==='linux'?value:'unknown';
}
/** Different, or either side unknown (conservative: OS-specific commands are cleared). */
export function isCrossOsTransplant(source:string|null|undefined,target:string|null|undefined):boolean{
  const s=normalizeTransplantPlatform(source),t=normalizeTransplantPlatform(target);
  return s==='unknown'||t==='unknown'||s!==t;
}

// ── roots ────────────────────────────────────────────────────────────────────

function rootNameKey(name:string):string{return name.normalize('NFC').trim().toLowerCase();}

/**
 * Pair each source root with a target root by name. `choices` holds what a person picked, by source rootKey:
 * a target root id confirms that pair, null skips the root. Without a choice a unique same-name root is only `suggested`.
 */
export function pairTransplantRoots(sourceRoots:readonly DeviceTransplantSourceRoot[],targetRoots:readonly DeviceTransplantTargetRoot[],
  choices:Readonly<Record<string,string|null>>={}):DeviceTransplantRootPair[]{
  const byId=new Map(targetRoots.map(r=>[r.id,r] as const));
  const seen=new Set<string>();const out:DeviceTransplantRootPair[]=[];
  for(const source of sourceRoots){
    if(seen.has(source.rootKey))continue;seen.add(source.rootKey);
    const base={sourceRootKey:source.rootKey,sourceName:source.name};
    if(Object.prototype.hasOwnProperty.call(choices,source.rootKey)){
      const chosen=choices[source.rootKey];
      if(chosen===null||chosen===undefined){out.push({...base,targetRootId:null,targetName:null,targetPath:null,state:'skipped',reason:null});continue;}
      const target=byId.get(chosen);
      out.push(target?{...base,targetRootId:target.id,targetName:target.name,targetPath:target.path,state:'confirmed',reason:null}
        :{...base,targetRootId:null,targetName:null,targetPath:null,state:'unmatched',reason:'CHOICE_UNKNOWN'});
      continue;
    }
    const exact=targetRoots.filter(r=>r.name===source.name);
    const loose=exact.length?exact:targetRoots.filter(r=>rootNameKey(r.name)===rootNameKey(source.name));
    if(loose.length===1){const t=loose[0]!;out.push({...base,targetRootId:t.id,targetName:t.name,targetPath:t.path,state:'suggested',reason:null});}
    else out.push({...base,targetRootId:null,targetName:null,targetPath:null,state:'unmatched',reason:loose.length?'AMBIGUOUS_NAME':'NO_SAME_NAME'});
  }
  return out;
}

// ── relPath ──────────────────────────────────────────────────────────────────

export type DeviceTransplantRelPathResult=
  |{ok:true;relPath:string;segments:string[]}
  |{ok:false;code:DeviceTransplantWarningCode;message:string};

const RELPATH_MESSAGES:Partial<Record<DeviceTransplantWarningCode,string>>={
  TRANSPLANT_RELPATH_MISSING:'백업에 이 프로젝트의 위치가 없습니다. 폴더를 직접 고르세요.',
  TRANSPLANT_RELPATH_EMPTY:'루트 폴더 자체에는 옮기지 않습니다. 하위 폴더를 고르세요.',
  TRANSPLANT_RELPATH_NUL:'폴더 경로에 쓸 수 없는 글자(NUL)가 있습니다.',
  TRANSPLANT_RELPATH_CONTROL:'폴더 경로에 쓸 수 없는 제어 문자가 있습니다.',
  TRANSPLANT_RELPATH_ABSOLUTE:'폴더 경로가 절대경로입니다. 루트 아래 상대경로만 씁니다.',
  TRANSPLANT_RELPATH_DRIVE:'폴더 경로에 드라이브 문자가 있습니다. 루트 아래 상대경로만 씁니다.',
  TRANSPLANT_RELPATH_EMPTY_SEGMENT:'폴더 경로에 빈 이름이 있습니다.',
  TRANSPLANT_RELPATH_TRAVERSAL:'폴더 경로에 「..」이 있어 루트 밖을 가리킬 수 있습니다.',
  TRANSPLANT_RELPATH_DOT_SEGMENT:'폴더 경로에 「.」만 있는 이름이 있습니다.',
  TRANSPLANT_RELPATH_GIT_DIR:'폴더 경로가 .git 폴더 안을 가리킵니다.',
  TRANSPLANT_RELPATH_TOO_LONG:'폴더 경로가 너무 깁니다.',
};
function relPathFail(code:DeviceTransplantWarningCode):DeviceTransplantRelPathResult{return {ok:false,code,message:RELPATH_MESSAGES[code]??'폴더 경로를 확인하세요.'};}

/** Check and normalize a manifest relPath. '\' is read as '/'. Never returns a path that can leave the root. */
export function validateTransplantRelPath(relPath:string|null|undefined):DeviceTransplantRelPathResult{
  if(relPath===null||relPath===undefined)return relPathFail('TRANSPLANT_RELPATH_MISSING');
  if(typeof relPath!=='string')return relPathFail('TRANSPLANT_RELPATH_MISSING');
  if(relPath.includes('\0'))return relPathFail('TRANSPLANT_RELPATH_NUL');
  // eslint-disable-next-line no-control-regex
  if(/[\u0001-\u001f\u007f]/.test(relPath))return relPathFail('TRANSPLANT_RELPATH_CONTROL');
  if(relPath.length>DEVICE_TRANSPLANT_RELPATH_MAX)return relPathFail('TRANSPLANT_RELPATH_TOO_LONG');
  const normalized=relPath.replace(/\\/g,'/');
  if(normalized==='')return relPathFail('TRANSPLANT_RELPATH_EMPTY');
  if(normalized.startsWith('/'))return relPathFail('TRANSPLANT_RELPATH_ABSOLUTE');
  if(/^[A-Za-z]:/.test(normalized))return relPathFail('TRANSPLANT_RELPATH_DRIVE');
  const segments=normalized.split('/');
  if(segments.some(s=>s==='..'))return relPathFail('TRANSPLANT_RELPATH_TRAVERSAL');
  if(segments.some(s=>s===''))return relPathFail('TRANSPLANT_RELPATH_EMPTY_SEGMENT');
  if(segments.some(s=>s==='.'))return relPathFail('TRANSPLANT_RELPATH_DOT_SEGMENT');
  if(segments.some(s=>s.toLowerCase()==='.git'))return relPathFail('TRANSPLANT_RELPATH_GIT_DIR');
  return {ok:true,relPath:segments.join('/'),segments};
}

/** Whether `path` is absolute for the target OS (Windows: drive or UNC; others: '/'). */
export function isAbsoluteTargetPath(path:string,platform:DeviceTransplantPlatform):boolean{
  if(!path||path.includes('\0'))return false;
  if(platform==='win32')return /^[A-Za-z]:[\\/]/.test(path)||/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
  return path.startsWith('/');
}

/**
 * Join a target root and validated segments with the target OS's separator. Returns null when the root is not
 * absolute for that OS or the result would leave the root (it cannot, after validation; this is a second check).
 */
export function transplantTargetFolderPath(rootPath:string,segments:readonly string[],platform:DeviceTransplantPlatform):string|null{
  if(!isAbsoluteTargetPath(rootPath,platform)||!segments.length)return null;
  const p=platform==='win32'?win32:posix;
  const root=p.normalize(platform==='win32'?rootPath.replace(/\//g,'\\'):rootPath);
  const joined=p.join(root,...segments);
  const rel=p.relative(root,joined);
  if(!rel||rel.startsWith('..')||p.isAbsolute(rel))return null;
  return joined;
}

// ── Windows / case checks on repository paths ────────────────────────────────

const WIN_FORBIDDEN=/[<>:"|?*\u0000-\u001f]/;
const WIN_RESERVED=/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i;

/** Windows refuses `CON`, `nul.txt`, `Aux.tar.gz`, `COM1 .log`: the part before the first dot, trailing spaces ignored. */
export function isWindowsReservedName(segment:string):boolean{
  const stem=segment.split('.')[0]!.replace(/[ ]+$/,'');
  return WIN_RESERVED.test(stem);
}
export function hasWindowsForbiddenChar(segment:string):boolean{return WIN_FORBIDDEN.test(segment);}
export function hasTrailingDotOrSpace(segment:string):boolean{return /[. ]$/.test(segment)&&segment!=='.'&&segment!=='..';}

/** git's own `is_ntfs_dotgit` short name: on NTFS with 8.3 names, `GIT~1` can be another repository's `.git`. */
export function isWindowsDotGitShortName(segment:string):boolean{return /^git~\d+$/i.test(segment.replace(/[. ]+$/,''));}

/** A folder segment the target OS cannot create. Used for relPath segments on a Windows target. */
function segmentInvalidOnWindows(segment:string):boolean{
  return hasWindowsForbiddenChar(segment)||isWindowsReservedName(segment)||hasTrailingDotOrSpace(segment);
}

/** Undo git's C-style quoting (`core.quotePath`): `"caf\303\251"` → `café`. Unquoted text is returned as is. */
export function unquoteGitPath(value:string):string{
  if(value.length<2||!value.startsWith('"')||!value.endsWith('"'))return value;
  const body=value.slice(1,-1);const bytes:number[]=[];
  const simple:Record<string,number>={a:7,b:8,t:9,n:10,v:11,f:12,r:13,'"':34,'\\':92};
  for(let i=0;i<body.length;i++){
    const ch=body[i]!;
    if(ch!=='\\'){for(const b of Buffer.from(ch,'utf8'))bytes.push(b);continue;}
    const next=body[i+1];
    if(next!==undefined&&/[0-7]/.test(next)){const oct=/^[0-7]{1,3}/.exec(body.slice(i+1))![0];bytes.push(parseInt(oct,8)&0xff);i+=oct.length;continue;}
    if(next!==undefined&&simple[next]!==undefined){bytes.push(simple[next]!);i++;continue;}
    bytes.push(92);
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Parse `git ls-tree -r [--name-only] [-z] <sha>` output. Lines with `<mode> <type> <sha>\t<path>` keep the mode;
 * name-only lines have mode null. Bounded to 200,000 entries.
 */
export function parseLsTreeOutput(text:string):DeviceTransplantTreeEntry[]{
  const records=text.includes('\0')?text.split('\0'):text.split(/\r?\n/);
  const zero=text.includes('\0');const out:DeviceTransplantTreeEntry[]=[];
  for(const record of records){
    if(!record)continue;
    if(out.length>=TREE_ENTRY_MAX)break;
    const m=/^([0-7]{6}) (\w+) ([0-9a-f]{7,64})\t([\s\S]*)$/.exec(record);
    const raw=m?m[4]!:record;
    out.push({path:zero?raw:unquoteGitPath(raw),mode:m?m[1]!:null});
  }
  return out;
}

function sampleList(values:Iterable<string>):string[]{
  const out:string[]=[];for(const v of values){if(out.length>=DEVICE_TRANSPLANT_SAMPLE_MAX)break;out.push(v);}return out;
}
function bucketWarning(code:DeviceTransplantWarningCode,severity:DeviceTransplantSeverity,message:string,paths:string[]):DeviceTransplantWarning|null{
  if(!paths.length)return null;
  return {code,severity,message,count:paths.length,samples:sampleList([...new Set(paths)].sort())};
}

/** Paths that differ only by case (or Unicode form) collapse into one on a case-insensitive file system. */
export function findCaseCollisions(paths:readonly string[]):string[][]{
  const groups=new Map<string,Set<string>>();
  for(const path of paths){
    const segments=path.replace(/\\/g,'/').split('/').filter(Boolean);
    for(let i=1;i<=segments.length;i++){
      const prefix=segments.slice(0,i).join('/');
      const key=prefix.normalize('NFC').toLowerCase();
      let set=groups.get(key);if(!set){set=new Set();groups.set(key,set);}
      set.add(prefix);
    }
  }
  const out:string[][]=[];
  for(const set of groups.values())if(set.size>1)out.push([...set].sort());
  // A colliding folder also makes every path under it collide; keep only the shortest colliding prefixes.
  out.sort((a,b)=>a[0]!.length-b[0]!.length||(a[0]!<b[0]!?-1:a[0]!>b[0]!?1:0));
  const kept:string[][]=[];
  for(const group of out){
    const key=group[0]!.normalize('NFC').toLowerCase();
    if(kept.some(k=>key.startsWith(k[0]!.normalize('NFC').toLowerCase()+'/')))continue;
    kept.push(group);
  }
  return kept;
}

/**
 * Check repository paths against the target OS. Windows: forbidden characters, reserved names, trailing dot or
 * space, case-only collisions, MAX_PATH including `folderPath`, symlinks, executable bits, and an autocrlf note.
 * macOS: case-only collisions (default APFS is case-insensitive). Linux: nothing.
 */
export function checkTreeForTarget(entries:readonly DeviceTransplantTreeEntry[],platform:DeviceTransplantPlatform,folderPath:string|null):DeviceTransplantWarning[]{
  const warnings:DeviceTransplantWarning[]=[];
  const push=(w:DeviceTransplantWarning|null)=>{if(w)warnings.push(w);};
  // Paths are git's own, '/'-separated. A '\\' is part of a name (Git for Windows refuses it), never a separator.
  const paths=entries.map(e=>e.path);
  if(platform==='win32'||platform==='darwin'){
    const collisions=findCaseCollisions(paths);
    if(collisions.length)warnings.push({code:'CASE_COLLISION',severity:'caution',
      message:'대소문자만 다른 경로가 있어 새 기기에서 하나로 겹칩니다.',count:collisions.length,samples:sampleList(collisions.map(g=>g.join(' ↔ ')))});
  }
  if(platform!=='win32')return warnings;
  const forbidden:string[]=[],reserved:string[]=[],trailing:string[]=[],tooLong:string[]=[],symlinks:string[]=[],exec:string[]=[];
  const base=folderPath?folderPath.replace(/[\\/]+$/,'').length+1:0;
  for(const entry of entries){
    const path=entry.path;
    const segments=path.split('/').filter(Boolean);
    if(segments.some(s=>hasWindowsForbiddenChar(s)||s.includes('\\')))forbidden.push(path);
    if(segments.some(isWindowsReservedName))reserved.push(path);
    if(segments.some(hasTrailingDotOrSpace))trailing.push(path);
    if(base+path.length>WINDOWS_MAX_PATH_CHARS)tooLong.push(path);
    if(entry.mode==='120000')symlinks.push(path);
    if(entry.mode==='100755')exec.push(path);
  }
  push(bucketWarning('WIN_FORBIDDEN_CHAR','caution','Windows에서 쓸 수 없는 글자(<>:"|?*\\)가 든 경로가 있습니다.',forbidden));
  push(bucketWarning('WIN_RESERVED_NAME','caution','Windows 예약 이름(CON·PRN·AUX·NUL·COM1~9·LPT1~9)을 쓰는 경로가 있습니다.',reserved));
  push(bucketWarning('WIN_TRAILING_DOT_SPACE','caution','이름 끝이 점이나 공백인 경로가 있습니다. Windows에서 만들 수 없습니다.',trailing));
  push(bucketWarning('WIN_PATH_TOO_LONG','caution',`폴더를 포함해 ${WINDOWS_MAX_PATH_CHARS + 1}자 이상인 경로가 있습니다. 이식은 긴 경로를 켜고 받지만, 받은 뒤 이 폴더에서 git을 쓰려면 core.longpaths를 켜세요.`,tooLong));
  push(bucketWarning('WIN_SYMLINK','caution','심볼릭 링크가 있습니다. core.symlinks가 꺼져 있으면 일반 파일로 바뀝니다.',symlinks));
  push(bucketWarning('WIN_EXECUTABLE_BIT','caution','실행 권한이 붙은 파일이 있습니다. Windows는 이 표시를 쓰지 않습니다.',exec));
  warnings.push({code:'WIN_AUTOCRLF_NOTE',severity:'info',message:'Windows의 core.autocrlf 설정에 따라 줄바꿈이 바뀌어 변경으로 보일 수 있습니다.'});
  return warnings;
}

/** Read `ls-tree` for each item through the injected reader, one at a time. A failure maps to null (unchecked). */
export async function readTransplantTrees(requests:readonly {itemKey:string;sha:string}[],reader:DeviceTransplantTreeReader):Promise<Map<string,readonly DeviceTransplantTreeEntry[]|null>>{
  const out=new Map<string,readonly DeviceTransplantTreeEntry[]|null>();
  for(const request of requests){
    if(out.has(request.itemKey))continue;
    if(!/^[0-9a-f]{7,64}$/.test(request.sha)){out.set(request.itemKey,null);continue;}
    try{
      const result=await reader({itemKey:request.itemKey,sha:request.sha});
      out.set(request.itemKey,typeof result==='string'?parseLsTreeOutput(result):result.slice(0,TREE_ENTRY_MAX).map(e=>({path:e.path,mode:e.mode??null})));
    }catch{out.set(request.itemKey,null);}
  }
  return out;
}

// ── commands and ports ───────────────────────────────────────────────────────

/** Clear OS-specific run commands when the OS differs. The cleared field names go to the checklist, not the text. */
export function transplantCommands(commands:DeviceTransplantSourceCommands|null|undefined,sourcePlatform:string,targetPlatform:string):
  {commands:{commandPath:string|null;terminalCommand:string|null};cleared:DeviceTransplantCommandField[]}{
  const commandPath=commands?.commandPath?.trim()?commands.commandPath:null;
  const terminalCommand=commands?.terminalCommand?.trim()?commands.terminalCommand:null;
  if(!isCrossOsTransplant(sourcePlatform,targetPlatform))return {commands:{commandPath,terminalCommand},cleared:[]};
  const cleared:DeviceTransplantCommandField[]=[];
  if(commandPath)cleared.push('commandPath');
  if(terminalCommand)cleared.push('terminalCommand');
  return {commands:{commandPath:null,terminalCommand:null},cleared};
}

export function validTransplantPort(port:unknown):number|null{
  return typeof port==='number'&&Number.isInteger(port)&&port>=1&&port<=65535?port:null;
}

/**
 * Ports that collide on the target: with a project already registered there (`PORT_IN_USE`) or between two
 * transplanted items (`PORT_DUPLICATE_IN_TRANSPLANT`). Returns itemKey → warnings. Nothing is changed.
 */
export function detectTransplantPortCollisions(items:readonly {itemKey:string;port?:number|null}[],existing:readonly DeviceTransplantExistingPort[]):Map<string,DeviceTransplantWarning[]>{
  const used=new Map<number,string[]>();
  for(const row of existing){const port=validTransplantPort(row.port);if(port===null)continue;const list=used.get(port)??[];list.push((row.name||row.id||'').trim()||'이름 없음');used.set(port,list);}
  const byPort=new Map<number,string[]>();
  for(const item of items){const port=validTransplantPort(item.port);if(port===null)continue;const list=byPort.get(port)??[];if(!list.includes(item.itemKey))list.push(item.itemKey);byPort.set(port,list);}
  const out=new Map<string,DeviceTransplantWarning[]>();
  const add=(key:string,w:DeviceTransplantWarning)=>{const list=out.get(key)??[];list.push(w);out.set(key,list);};
  for(const item of items){
    const port=validTransplantPort(item.port);if(port===null)continue;
    const owners=used.get(port);
    if(owners)add(item.itemKey,{code:'PORT_IN_USE',severity:'caution',message:`포트 ${port}번을 이 기기의 다른 프로젝트가 이미 씁니다.`,count:owners.length,samples:sampleList([...new Set(owners)].sort())});
    const siblings=byPort.get(port)!;
    if(siblings.length>1&&!out.get(item.itemKey)?.some(w=>w.code==='PORT_DUPLICATE_IN_TRANSPLANT'))
      add(item.itemKey,{code:'PORT_DUPLICATE_IN_TRANSPLANT',severity:'caution',message:`포트 ${port}번을 이번에 옮기는 다른 프로젝트도 씁니다.`,count:siblings.length});
  }
  return out;
}

// ── the whole mapping ────────────────────────────────────────────────────────

function statusOf(warnings:readonly DeviceTransplantWarning[]):DeviceTransplantMapStatus{
  if(warnings.some(w=>w.severity==='blocked'))return 'blocked';
  if(warnings.some(w=>w.severity==='caution'))return 'caution';
  return 'ready';
}
function blocked(code:DeviceTransplantWarningCode,message:string):DeviceTransplantWarning{return {code,severity:'blocked',message};}
function folderKey(path:string,platform:DeviceTransplantPlatform):string{
  const p=path.replace(/\\/g,'/').replace(/\/+$/,'');
  return platform==='win32'||platform==='darwin'?p.normalize('NFC').toLowerCase():p;
}

/**
 * Map every item to a target folder and collect its warnings. Deterministic: items keep their input order and
 * duplicate itemKeys after the first are dropped. A blocked item still shows `folderPath` when one could be computed.
 */
export function mapTransplantItems(input:DeviceTransplantMapInput):DeviceTransplantMapping{
  const sourcePlatform=normalizeTransplantPlatform(input.sourcePlatform),targetPlatform=normalizeTransplantPlatform(input.targetPlatform);
  const pairs=new Map(input.roots.map(r=>[r.sourceRootKey,r] as const));
  const targetRoots=new Map((input.targetRoots??[]).map(r=>[r.id,r] as const));
  const seen=new Set<string>();const uniqueItems=input.items.filter(i=>{if(seen.has(i.itemKey))return false;seen.add(i.itemKey);return true;});
  const ports=detectTransplantPortCollisions(uniqueItems,input.existingPorts??[]);
  const items:DeviceTransplantTargetFolder[]=uniqueItems.map(item=>{
    const warnings:DeviceTransplantWarning[]=[];
    let rootPath:string|null=null,rootId:string|null=null,relSource:string|null=item.relPath;
    if(item.override){
      const target=targetRoots.get(item.override.targetRootId);
      if(target){rootPath=target.path;rootId=target.id;}
      else warnings.push(blocked('TRANSPLANT_ROOT_NOT_MAPPED','고른 루트 폴더가 이 기기에 등록돼 있지 않습니다.'));
      relSource=item.override.relPath;
    }else if(item.rootKey===null){
      warnings.push(blocked('TRANSPLANT_RELPATH_MISSING','백업에 이 프로젝트의 위치가 없습니다. 폴더를 직접 고르세요.'));
    }else{
      const pair=pairs.get(item.rootKey);
      if(!pair||pair.state==='unmatched')warnings.push(blocked('TRANSPLANT_ROOT_NOT_MAPPED','원래 루트 폴더와 짝지을 루트가 이 기기에 없습니다.'));
      else if(pair.state==='skipped')warnings.push(blocked('TRANSPLANT_ROOT_SKIPPED','이 루트 폴더는 옮기지 않기로 했습니다.'));
      else{
        rootPath=pair.targetPath;rootId=pair.targetRootId;
        if(pair.state==='suggested')warnings.push(blocked('TRANSPLANT_ROOT_UNCONFIRMED','이름이 같은 루트에 짝지었습니다. 맞는지 확인하세요.'));
      }
    }
    let relPath:string|null=null,folderPath:string|null=null;
    if(!(item.rootKey===null&&!item.override)){
      const rel=validateTransplantRelPath(relSource);
      if(!rel.ok)warnings.push(blocked(rel.code,rel.message));
      else{
        relPath=rel.relPath;
        if(targetPlatform==='win32'&&rel.segments.some(isWindowsDotGitShortName))
          warnings.push(blocked('TRANSPLANT_RELPATH_GIT_DIR','폴더 경로가 .git 폴더 안을 가리킬 수 있습니다(GIT~1). 다른 폴더를 고르세요.'));
        else if(targetPlatform==='win32'&&rel.segments.some(segmentInvalidOnWindows))
          warnings.push(blocked('TRANSPLANT_RELPATH_INVALID_ON_TARGET','이 폴더 이름은 Windows에서 만들 수 없습니다. 다른 폴더를 고르세요.'));
        if(rootPath!==null){
          folderPath=transplantTargetFolderPath(rootPath,rel.segments,targetPlatform);
          if(folderPath===null)warnings.push(blocked('TRANSPLANT_ROOT_PATH_INVALID','이 기기의 루트 폴더 경로를 확인하세요.'));
          else if(targetPlatform==='win32'&&folderPath.length>WINDOWS_MAX_DIR_CHARS)
            warnings.push({code:'TRANSPLANT_FOLDER_PATH_LONG',severity:'caution',message:'폴더 경로가 길어 core.longpaths 없이는 만들지 못할 수 있습니다.'});
        }
      }
    }
    const tree=input.trees?.get(item.itemKey);
    if(tree)warnings.push(...checkTreeForTarget(tree,targetPlatform,folderPath));
    else if(targetPlatform==='win32')warnings.push({code:'TRANSPLANT_TREE_UNCHECKED',severity:'caution',message:'저장소의 파일 이름을 Windows 기준으로 확인하지 못했습니다.'});
    const {commands,cleared}=transplantCommands(item.commands,input.sourcePlatform,input.targetPlatform);
    if(cleared.length)warnings.push({code:'COMMANDS_CLEARED',severity:'info',message:'운영체제가 달라 실행 명령을 비웠습니다. 체크리스트에서 다시 적으세요.',count:cleared.length,samples:[...cleared]});
    warnings.push(...(ports.get(item.itemKey)??[]));
    return {itemKey:item.itemKey,name:item.name,folderPath,rootKey:item.override?null:item.rootKey,targetRootId:rootId,targetRootPath:rootPath,relPath,
      status:'ready',warnings,commands,clearedCommands:cleared,port:validTransplantPort(item.port)};
  });
  // Two items into one folder, or one inside another.
  const keyed=items.filter(i=>i.folderPath).map(i=>({item:i,key:folderKey(i.folderPath!,targetPlatform)}));
  for(const a of keyed){
    if(keyed.some(b=>b.item!==a.item&&b.key===a.key))a.item.warnings.push(blocked('TRANSPLANT_TARGET_DUPLICATE','다른 프로젝트와 같은 폴더로 옮기게 됩니다. 폴더를 바꾸세요.'));
    else{
      const outer=keyed.filter(b=>b.item!==a.item&&b.key!==a.key&&(a.key.startsWith(b.key+'/')||b.key.startsWith(a.key+'/')));
      if(outer.length)a.item.warnings.push({code:'TRANSPLANT_TARGET_NESTED',severity:'caution',message:'다른 프로젝트 폴더의 안이나 바깥 폴더로 옮기게 됩니다.',count:outer.length,samples:sampleList(outer.map(b=>b.item.name))});
    }
  }
  const counts={ready:0,caution:0,blocked:0};
  for(const item of items){item.status=statusOf(item.warnings);counts[item.status]++;}
  return {sourcePlatform,targetPlatform,crossOs:isCrossOsTransplant(input.sourcePlatform,input.targetPlatform),roots:[...input.roots],items,counts};
}
