import type {DeviceBackupManifestItem} from './deviceBackupManifest';
import {powershellQuote} from './deviceGitRunner';
import {
  normalizeTransplantPlatform,transplantTargetFolderPath,validateTransplantRelPath,
  type DeviceTransplantCommandField,type DeviceTransplantPlatform,type DeviceTransplantTargetFolder,
} from './deviceTransplantPathMap';

/**
 * 기기 이식 7단계: 수동 체크리스트 (설계 §3 7단계). Pure: builds the list, runs nothing.
 *
 * Order is fixed (device-wide steps first, then per-project steps by project name), entries are deduped by `id`,
 * and the list is bounded (`DEVICE_TRANSPLANT_CHECKLIST_MAX`). Device-wide steps are never cut; when per-project
 * entries overflow, the tail is cut and one `truncated` entry says how many were left out.
 *
 * Secret files appear by NAME only (from the manifest's `ignoredSecretNames`); their contents never travel.
 * Run commands cleared for another OS are named by field, not by text (a terminal command can hold a token).
 * Linked worktrees are not recreated automatically; the list gives `git worktree add <path> <branch>` to run.
 */

export type DeviceTransplantChecklistKind=
  |'cli-login'|'supabase'|'agent-instructions'|'phone'|'ops-mcp'|'windows-build'|'windows-ops'|'personal-data'
  |'secret'|'run-command'|'lfs'|'submodule'|'worktree'|'truncated';

export interface DeviceTransplantChecklistEntry {
  /** Stable key, e.g. `cli:gh`, `secret:<itemKey>:<name>`. Unique within one checklist. */
  id:string;
  kind:DeviceTransplantChecklistKind;
  itemKey:string|null;
  project:string|null;
  /** Short Korean instruction. */
  title:string;
  /** A command to run, when one is known. Quoted for the target OS's shell. */
  command:string|null;
  /** Folder to run `command` in (the project's target folder), when it matters. */
  cwd:string|null;
  /** `done` only when the caller already knows the step is satisfied (e.g. opsReceiveReady is true). */
  state:'todo'|'done';
}

/** The manifest fields the checklist reads. A full `DeviceBackupManifestItem` fits. */
export type DeviceTransplantChecklistItem=Pick<DeviceBackupManifestItem,'itemKey'|'name'|'relPath'|'ignoredSecretNames'|'lfs'|'submodules'>&{
  worktrees:readonly Pick<DeviceBackupManifestItem['worktrees'][number],'key'|'relPath'|'branch'|'head'>[];
};

export type DeviceTransplantChecklistTarget=Pick<DeviceTransplantTargetFolder,'itemKey'|'folderPath'|'targetRootPath'|'clearedCommands'>;

export interface DeviceTransplantChecklistInput {
  sourcePlatform:string;targetPlatform:string;
  items:readonly DeviceTransplantChecklistItem[];
  /** Mapping results (folder, cleared commands). Items without one get no folder-bound commands. */
  targets?:readonly DeviceTransplantChecklistTarget[];
  /** Only items whose transplant is being run; default all. */
  includeItemKeys?:ReadonlySet<string>;
  /** What the target device already knows about itself. Unknown (null/undefined) stays `todo`. */
  targetState?:{signedBuild?:boolean|null;opsReceiveReady?:boolean|null};
}

export const DEVICE_TRANSPLANT_CHECKLIST_MAX=200;
const SECRETS_PER_ITEM=64;
const WORKTREES_PER_ITEM=16;
const SUBMODULE_SAMPLES=8;
const NAME_MAX=200;

const KIND_ORDER:readonly DeviceTransplantChecklistKind[]=[
  'cli-login','supabase','agent-instructions','phone','ops-mcp','windows-build','windows-ops','personal-data',
  'secret','run-command','lfs','submodule','worktree','truncated',
];
const GLOBAL_KINDS=new Set<DeviceTransplantChecklistKind>(['cli-login','supabase','agent-instructions','phone','ops-mcp','windows-build','windows-ops','personal-data']);

const CLI_LOGINS:readonly {cli:string;title:string;command:string|null}[]=[
  {cli:'gh',title:'GitHub CLI(gh)에 로그인하세요.',command:'gh auth login'},
  {cli:'claude',title:'Claude Code에 로그인하세요.',command:null},
  {cli:'codex',title:'Codex CLI에 로그인하세요.',command:'codex login'},
  {cli:'hermes',title:'Hermes에 로그인하세요.',command:null},
  {cli:'agy',title:'Antigravity(agy)에 로그인하세요.',command:null},
];

function osLabel(platform:DeviceTransplantPlatform):string{
  return platform==='win32'?'Windows':platform==='darwin'?'macOS':platform==='linux'?'Linux':'새 운영체제';
}

/**
 * Quote one argument for the target shell, or null when no safe form exists. POSIX shells read single quotes literally.
 * Windows commands are for PowerShell, which also closes a quoted string on ‘ ’ ‚ ‛ (all doubled, as `'` is); a value
 * with cmd.exe's metacharacters (& | < > ^ %) or a line break gets no command at all, since cmd.exe has no single quotes.
 */
export function quoteTransplantShellArg(value:string,platform:DeviceTransplantPlatform):string|null{
  // eslint-disable-next-line no-control-regex
  if(/[\u0000-\u001f\u007f]/.test(value))return null;
  if(platform==='win32'){
    if(/[&|<>^%]/.test(value))return null;
    if(/^[A-Za-z0-9_./:\\@+=,-]+$/.test(value)&&!value.startsWith('-'))return value;
    return powershellQuote(value);
  }
  if(/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)&&!value.startsWith('-'))return value;
  return `'${value.replace(/'/g,"'\\''")}'`;
}

/** A secret name from the manifest, shown as a '/'-separated relative path; null when it is not a plain relative name. */
export function safeSecretName(name:unknown):string|null{
  if(typeof name!=='string')return null;
  const trimmed=name.trim();
  // eslint-disable-next-line no-control-regex
  if(!trimmed||trimmed.length>NAME_MAX||/[\u0000-\u001f\u007f]/.test(trimmed))return null;
  const rel=validateTransplantRelPath(trimmed);
  return rel.ok?rel.relPath:null;
}

/** A branch name safe to put on a command line: no option look-alike, no control characters, git's basic rules. */
export function safeBranchName(name:string|null|undefined):string|null{
  if(!name||name.length>NAME_MAX||name.startsWith('-')||name.startsWith('/')||name.endsWith('/')||name.endsWith('.lock')||name.endsWith('.'))return null;
  // eslint-disable-next-line no-control-regex
  if(/[\u0000- \u007f~^:?*[\\]/.test(name)||name.includes('..')||name.includes('@{')||name.includes('//'))return null;
  return name;
}

function worktreeTargetPath(wtRelPath:string|null,target:DeviceTransplantChecklistTarget|undefined,platform:DeviceTransplantPlatform):string|null{
  if(!wtRelPath||!target?.targetRootPath)return null;
  const rel=validateTransplantRelPath(wtRelPath);
  if(!rel.ok)return null;
  // The manifest keeps worktree paths relative to a source root; the project's own root is the best guess.
  return transplantTargetFolderPath(target.targetRootPath,rel.segments,platform);
}

/** Code-unit order, so the list does not depend on the device's locale. */
function cmp(a:string,b:string):number{return a<b?-1:a>b?1:0;}

function fieldLabel(field:DeviceTransplantCommandField):string{return field==='commandPath'?'.command 파일 경로':'터미널 실행 명령';}

/** Build the manual checklist for one transplant. Deterministic for the same input. */
export function buildTransplantChecklist(input:DeviceTransplantChecklistInput):DeviceTransplantChecklistEntry[]{
  const source=normalizeTransplantPlatform(input.sourcePlatform),target=normalizeTransplantPlatform(input.targetPlatform);
  const targets=new Map((input.targets??[]).map(t=>[t.itemKey,t] as const));
  const entries:DeviceTransplantChecklistEntry[]=[];
  const add=(e:Omit<DeviceTransplantChecklistEntry,'state'|'cwd'|'command'|'itemKey'|'project'>&Partial<DeviceTransplantChecklistEntry>)=>
    entries.push({itemKey:null,project:null,command:null,cwd:null,state:'todo',...e});

  for(const cli of CLI_LOGINS)add({id:`cli:${cli.cli}`,kind:'cli-login',title:cli.title,command:cli.command});
  add({id:'supabase:check',kind:'supabase',title:'이 기기의 Supabase 연결이 살아 있는지 확인하세요.'});
  add({id:'agent-instructions:consent',kind:'agent-instructions',title:'「AI 공통 지침」을 이 기기에서 다시 고르세요.'});
  add({id:'phone:pair',kind:'phone',title:'휴대폰을 이 기기와 다시 연결하세요.'});
  add({id:'ops-mcp:reconnect',kind:'ops-mcp',title:'외부 앱의 OPS MCP 연결을 이 기기로 다시 맺으세요.'});
  if(target==='win32'){
    const s=input.targetState??{};
    add({id:'windows:signed-build',kind:'windows-build',title:'서명된 Windows 빌드가 설치됐는지 확인하세요.',state:s.signedBuild===true?'done':'todo'});
    add({id:'windows:ops-receive',kind:'windows-ops',title:'OPS 받기(opsReceiveReady)가 켜졌는지 확인하세요. 자리를 옮기기 전에 필요합니다.',state:s.opsReceiveReady===true?'done':'todo'});
  }
  add({id:'personal-data:not-moved',kind:'personal-data',title:'사용자 프로필과 「내가 한 말」은 옮기지 않았습니다. 옛 기기에 남아 있습니다.'});

  const seenItems=new Set<string>();
  const items=input.items.filter(i=>{
    if(seenItems.has(i.itemKey))return false;seenItems.add(i.itemKey);
    return !input.includeItemKeys||input.includeItemKeys.has(i.itemKey);
  });
  for(const item of items){
    const t=targets.get(item.itemKey),folder=t?.folderPath??null,project=item.name;
    const base={itemKey:item.itemKey,project};
    const names=[...new Set(item.ignoredSecretNames.map(safeSecretName).filter((n):n is string=>n!==null))].sort().slice(0,SECRETS_PER_ITEM);
    for(const name of names)add({...base,id:`secret:${item.itemKey}:${name}`,kind:'secret',title:`비밀 파일 「${name}」을 직접 다시 만드세요.`,cwd:folder});
    const cleared=[...new Set(t?.clearedCommands??[])].sort();
    if(cleared.length)add({...base,id:`run-command:${item.itemKey}`,kind:'run-command',cwd:folder,
      title:`${osLabel(target)}에 맞게 실행 명령을 다시 적으세요(${cleared.map(fieldLabel).join('·')}). ${osLabel(source)}에서 쓰던 값은 옮기지 않았습니다.`});
    if(item.lfs)add({...base,id:`lfs:${item.itemKey}`,kind:'lfs',title:'Git LFS 파일을 받으세요.',command:'git lfs pull',cwd:folder});
    if(item.submodules.length){
      const shown=[...new Set(item.submodules)].sort().slice(0,SUBMODULE_SAMPLES);
      const more=new Set(item.submodules).size-shown.length;
      add({...base,id:`submodule:${item.itemKey}`,kind:'submodule',command:'git submodule update --init --recursive',cwd:folder,
        title:`서브모듈을 받으세요(${shown.join(', ')}${more>0?` 외 ${more}개`:''}).`});
    }
    const linked=item.worktrees.filter(w=>w.key!=='main').slice(0,WORKTREES_PER_ITEM);
    for(const wt of linked){
      const path=worktreeTargetPath(wt.relPath,t,target);
      const branch=safeBranchName(wt.branch);
      const head=wt.head&&/^[0-9a-f]{7,64}$/.test(wt.head)?wt.head:null;
      let command:string|null=null;
      const quotedPath=path?quoteTransplantShellArg(path,target):null,quotedBranch=branch?quoteTransplantShellArg(branch,target):null;
      if(quotedPath&&quotedBranch)command=`git worktree add ${quotedPath} ${quotedBranch}`;
      else if(quotedPath&&!wt.branch&&head)command=`git worktree add --detach ${quotedPath} ${head}`;
      const label=branch??(head?head.slice(0,8):wt.key);
      add({...base,id:`worktree:${item.itemKey}:${wt.key}`,kind:'worktree',command,cwd:folder,
        title:command?`연결된 워크트리(${label})가 필요하면 다시 만드세요. 경로를 확인하세요.`:`연결된 워크트리(${label})가 필요하면 직접 다시 만드세요.`});
    }
  }

  const unique=new Map<string,DeviceTransplantChecklistEntry>();
  for(const e of entries)if(!unique.has(e.id))unique.set(e.id,e);
  const rank=(k:DeviceTransplantChecklistKind)=>KIND_ORDER.indexOf(k);
  const sorted=[...unique.values()].map((e,i)=>({e,i})).sort((a,b)=>{
    const ga=GLOBAL_KINDS.has(a.e.kind),gb=GLOBAL_KINDS.has(b.e.kind);
    if(ga!==gb)return ga?-1:1;
    if(ga)return rank(a.e.kind)-rank(b.e.kind)||a.i-b.i;
    return cmp(a.e.project??'',b.e.project??'')||cmp(a.e.itemKey??'',b.e.itemKey??'')
      ||rank(a.e.kind)-rank(b.e.kind)||cmp(a.e.id,b.e.id);
  }).map(x=>x.e);
  if(sorted.length<=DEVICE_TRANSPLANT_CHECKLIST_MAX)return sorted;
  const kept=sorted.slice(0,DEVICE_TRANSPLANT_CHECKLIST_MAX-1);
  const left=sorted.length-kept.length;
  kept.push({id:'truncated',kind:'truncated',itemKey:null,project:null,command:null,cwd:null,state:'todo',
    title:`항목이 많아 ${left}개를 줄였습니다. 프로젝트별 백업 기록에서 나머지를 확인하세요.`});
  return kept;
}
