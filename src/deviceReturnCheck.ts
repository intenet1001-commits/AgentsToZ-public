import type {DeviceBackupScanItem} from './deviceBackupScan';
import {BROWSER_PROFILE_LOGINS_LABEL,BROWSER_PROFILE_LOGINS_NOTE,DEVICE_CREDENTIAL_ROWS,deviceDecideAckText,type DeviceCredentialMove,type DeviceCredentialRowSpec} from './deviceKeyBackupCatalog';

/**
 * 반납 점검 (docs/handoffs/2026-12-12-device-migration.md §4-1): read-only, on the device being handed back. Everything here is
 * plain data so the screen and the sidecar share one rule for 「반납 준비 완료」 — it is shown only when every check is ✅.
 * No Node imports (the screen bundles this); the scan types are type-only.
 *
 * - 작업: from the device-backup scan (src/deviceBackupScan.ts) — uncommitted changes, commits not on a remote, branches with
 *   no remote at all, detached-HEAD worktrees whose commits are on no remote, stash entries, ignored secret-looking files
 *   (names only — they never reach a remote) and a scan that stopped at its limits. A project another registered one already
 *   covers (duplicate, or nested inside a registered repository) loses nothing; a missing folder or a nested folder whose
 *   outer repository is not registered could not be checked and is ⚠️ (2026-12-12).
 * - 장기기억: every registered long-term memory must have its last local content pushed (`lastSyncedHash` equals the content)
 *   and a GitHub address on its latest pushed cloud revision — the one the new device's 「장기기억에서 가져오기」 reads. A cloud
 *   read that failed is 「확인 못 함」, never ✅.
 * - 인증키: names and present/absent only. ✅ when there is nothing to move or the last saved 인증키 백업 파일 holds every key
 *   here now (per-key change markers, src/deviceKeyBackupHost.ts). A key whose keychain value is gone is shown, not counted.
 *   A `decide` row (what it is for is still the owner's call, D-3) is a question, not a permanent block (S4, 2026-12-12): the
 *   person acknowledges its sentence (`deviceDecideAckText` — names the row, says nothing moves), the sidecar records it with
 *   the time in `device-backup/return-check.json` (src/deviceReturnAcknowledgements.ts), and it can be undone. An
 *   acknowledgement counts only while its sentence is the row's sentence now: a row whose meaning changed asks again.
 * - 자리: this device must not hold a community seat (「비우기」 in 「아젠투지 대화 → 자리·선임」). A seat read that could not
 *   be confirmed is ⚠️. Not in the community is ⚠️ too until the person confirms it (2026-12-12): a seat is keyed by room and
 *   device and leaving the community does not remove it (only 「비우기」 does), so 「커뮤니티 밖」 cannot tell 「never seated」
 *   from 「left with a seat」 — the screen asks, and only that answer turns it ✅.
 * - 브라우저 프로필 로그인: informational — how many sites (addresses) have a saved login. They stay on this device and are not
 *   in the key file (owner decision 2026-12-12).
 * - 앱이 만든 파일 (2026-12-18, P1-7): on the owner's Mac all 76 git projects showed uncommitted changes and most of them were files
 *   AgentsToZ itself writes. When the scan lists each changed path (`changedPaths`, see {@link ReturnChangedPath}), the changes
 *   are sorted by who wrote them ({@link returnPathOrigin}): the person's files are named; files the app writes again on the new
 *   computer, and long-term memory files whose cloud backup is current, are not — a project with only those goes to a quiet group
 *   that says why. A file the app writes but that may hold the person's text too counts unless the scan proved it from the bytes.
 *   Without a path list (an older sidecar) the count rule stays: nothing is hidden.
 */

/**
 * One changed path of a worktree, from the scan: project-relative and `/`-separated, untracked files one by one; `xy` is its
 * `git status --porcelain=v1` code. `appWritten`: the scan proved from the bytes that only AgentsToZ changed it — a tracked change
 * by src/appGeneratedChanges.ts `classifyAppGeneratedChange`, an untracked marker file by {@link returnUntrackedMarkerFileIsApp}.
 */
export interface ReturnChangedPath {path:string;xy:string;appWritten?:boolean}
/** What the scan adds to a worktree for 반납 점검. Absent (an older sidecar) keeps the count rule. */
export interface ReturnScanWorktreePaths {changedPaths?:readonly ReturnChangedPath[]|null;changedPathsTruncated?:boolean}
/** A project's uncommitted changes, by who wrote them. Names are project-relative paths, never absolute. */
export interface ReturnWorkChanges {
  /** The person's changed files: the first few names, and how many in all. */
  user:string[];userCount:number;
  /** Files AgentsToZ writes whose change was not proven to be only the app's (the person's text may be mixed in). */
  unproven:string[];unprovenCount:number;
  /** Long-term memory files changed in the main checkout: carried by the memory's cloud backup, not by git. */
  memory:number;
  /** Changes proven to be AgentsToZ's own: written again on the new computer. */
  generated:number;
}

export interface ReturnWorkProject {
  name:string;state:DeviceBackupScanItem['state'];dirty:number;unpushed:number;localOnly:number;linkedWorktrees:number;unknown:boolean;
  /** Secret-looking ignored files, by name only (they never reach a remote), and how many in all. */
  ignoredSecretNames:string[];ignoredSecretCount:number;ignoredUnread:boolean;
  /** The scan stopped at its branch or worktree limit: only part was checked. */
  partial:boolean;
  /** Detached-HEAD worktrees with commits on no remote, and stash entries; null when git could not say. */
  detachedUnpushed:number|null;stashes:number|null;
  /** For a nested folder: whether a registered repository holds it (its scan covers this folder). */
  outerRegistered?:boolean;
  /** The registered project (port id): finds its long-term memory's backup state (ReturnMemoryItem.portIds). */
  portId?:string;
  /** Its uncommitted changes by who wrote them; absent or null: the scan listed no paths, so the count rule applies. */
  changes?:ReturnWorkChanges|null;
}
export interface ReturnMemoryItem {name:string;cloudBacked:boolean;/** null: the cloud revision could not be read. */hasGithub:boolean|null;
  /** The registered projects (port ids) that use this memory; an older sidecar sends none (their memory files then count). */
  portIds?:string[]}
export interface ReturnCredentialRow {id:string;present:boolean|null;/** Listed by its store, but the keychain value is gone. */missing?:number;
  /** Keys that can be carried (an older sidecar does not say). */count?:number|null}
export type DeviceReturnOwnerConfirm='available'|'app-only'|'mac-only';
/** A person's tick on a `decide` row: the exact sentence they confirmed and when. Never moves a value. */
export interface DeviceReturnAcknowledgement {rowId:string;text:string;at:string}
export interface DeviceReturnCheckData {
  scannedAt:string;
  /** Recorded acknowledgements (older sidecars: absent = none); null = the record could not be read. */
  acknowledgements?:DeviceReturnAcknowledgement[]|null;
  work:{projects:ReturnWorkProject[];truncated:boolean};
  memories:{items:ReturnMemoryItem[];unreadable:number;truncated?:boolean}|null;
  credentials:{rows:ReturnCredentialRow[];lastExport:{createdAt:string;coversAll:boolean}|null;needsFile:boolean;
    changed?:number;unverifiable?:number;ownerConfirm?:DeviceReturnOwnerConfirm}|null;
}
export type DeviceReturnSeat=
  |{state:'none'}
  |{state:'outside'}
  |{state:'seated';seatLabel:string;seat:string;candidate:boolean}
  |{state:'unknown';error:string};
export type BrowserProfileLoginCounts=
  |{state:'ok';profiles:{label:string;count:number}[];split?:BrowserProfileLoginSplit}
  |{state:'unsupported'}
  |{state:'unavailable'};

/** Per-profile counts beside the total (2026-12-12): a login naming several profiles counts under each. */
export type BrowserProfileLoginSplit={shared:number;defaultProfile:number;added:{profiles:number;count:number};chromeLinked:{profiles:number;count:number};unassigned:number;unrecorded:number};
/** Reads the Rust answer's added fields; null when the Mac's build does not send them (the line then keeps the total only). */
export function browserProfileLoginSplit(raw:unknown):BrowserProfileLoginSplit|null{
  if(!raw||typeof raw!=='object')return null;
  const r=raw as {byProfile?:unknown;unassigned?:unknown;unrecorded?:unknown};
  if(!Array.isArray(r.byProfile)||typeof r.unassigned!=='number'||typeof r.unrecorded!=='number')return null;
  const split:BrowserProfileLoginSplit={shared:0,defaultProfile:0,added:{profiles:0,count:0},chromeLinked:{profiles:0,count:0},unassigned:r.unassigned,unrecorded:r.unrecorded};
  for(const row of r.byProfile){
    const kind=(row as {kind?:unknown})?.kind,count=(row as {count?:unknown})?.count;
    if(typeof count!=='number'||!Number.isFinite(count)||count<0)continue;
    if(kind==='shared')split.shared+=count;
    else if(kind==='default')split.defaultProfile+=count;
    else if(kind==='added'){split.added.profiles++;split.added.count+=count;}
    else if(kind==='chrome-linked'){split.chromeLinked.profiles++;split.chromeLinked.count+=count;}
  }
  return split;
}
function browserSplitText(s:BrowserProfileLoginSplit):string{
  const parts:string[]=[];
  if(s.shared)parts.push(`모든 프로필 공용 ${s.shared}`);
  if(s.defaultProfile)parts.push(`기본 프로필 ${s.defaultProfile}`);
  if(s.added.count)parts.push(`추가 프로필 ${s.added.profiles}개에 ${s.added.count}`);
  if(s.chromeLinked.count)parts.push(`Chrome 연결 프로필 ${s.chromeLinked.profiles}개에 ${s.chromeLinked.count}`);
  if(s.unassigned)parts.push(`연결된 프로필 없음 ${s.unassigned}`);
  if(s.unrecorded)parts.push(`프로필 기록 전에 저장됨 ${s.unrecorded}`);
  return parts.length?` (프로필별: ${parts.join(' · ')} — 여러 프로필에 쓰는 로그인은 각각 셈)`:'';
}

/** A scanned worktree as 반납 점검 reads it: the scan's fields plus, from a scan that lists them, its changed paths. */
type ScanWorktree=DeviceBackupScanItem['worktrees'][number]&ReturnScanWorktreePaths;
type ScanPart=Pick<DeviceBackupScanItem,'name'|'state'|'branches'>&{worktrees:readonly ScanWorktree[]}&Partial<Pick<DeviceBackupScanItem,
  'ignoredSecretNames'|'ignoredSecretCount'|'ignoredScanComplete'|'branchesTruncated'|'worktreesTruncated'|'detachedUnpushed'|'stashCount'|'repoRoot'|'portId'>>;

/*
 * The exact paths AgentsToZ writes into a registered project, from their generators (2026-12-18). tests/device-return-check.test.ts
 * reads the generators' sources and src/appGeneratedChanges.ts and fails when a path is missing here.
 */
/**
 * Written whole on every memory save (project-memory-server.ts `ensureAdapters`: `adapterWholeFiles` + the mention skills —
 * the same list as src/appGeneratedChanges.ts FULL_FILE_PATHS). No edit to them survives the next save even on this computer,
 * and the new computer writes them again: by path alone they are the app's.
 */
export const RETURN_REGENERATED_FILES=['.agents/skills/project-memory/SKILL.md','.claude/skills/project-memory/SKILL.md',
  '.agents/skills/remember-session/SKILL.md','.claude/skills/remember-session/SKILL.md','.agents/rules/agentstoz-output-style.md',
  '.agents/skills/agentstoz-mentions/SKILL.md','.claude/skills/agentstoz-mentions/SKILL.md',
  '.agent-memory/activity-hook.sh','.agent-memory/activity-hook.ps1','.agent-memory/recovery-hook.py'] as const;
/** Generated files a memory save deletes (`ensureAdapters`: the old session-end skills only while they still hold the generated text, the v7 counter always). Only their deletion is the app's. */
export const RETURN_REMOVED_LEGACY_FILES=['.claude/skills/project-session-end/SKILL.md','.agents/skills/project-session-end/SKILL.md','.agent-memory/activity-count'] as const;
/**
 * Files that hold the person's text beside AgentsToZ marker blocks (project memory, shared output style, mentions, common
 * memory — project-memory-server.ts, common-memory-server.ts — and the tester block, scripts/agentstoz-maintainer.py `setup_plan`;
 * src/appGeneratedChanges.ts MARKER_FILES).
 */
export const RETURN_MARKER_FILES=['CLAUDE.md','AGENTS.md','GEMINI.md','.agentstoz/MAINTAINER.md','.agent/rules/agentstoz-test.md',
  '.agents/skills/agentstoz-test/SKILL.md','.claude/skills/agentstoz-test/SKILL.md'] as const;
/** Hook settings the memory installers merge their own rows into (`ensureAdapters`; src/appGeneratedChanges.ts HOOK_JSON_FILES). */
export const RETURN_HOOK_FILES=['.claude/settings.json','.codex/hooks.json','.agents/hooks.json'] as const;
/**
 * The tester ensure's other files (scripts/agentstoz-maintainer.py `setup_plan`): the runner (a locally edited one is kept, so it
 * is the person's then), its metadata, `.agentstoz/.gitignore` and the shared scenario and persona packs (also kept when edited).
 * `.agentstoz/maintainer.json` is not here: the ensure creates it once and the project's own checks live in it.
 */
export const RETURN_TESTER_FILES=['scripts/agentstoz-maintainer.py','.agentstoz/tester-agent.json','.agentstoz/.gitignore',
  '.agentstoz/scenarios/common/conflict-markers.json','.agentstoz/scenarios/common/json-valid.json','.agentstoz/scenarios/common/python-syntax.json',
  '.agentstoz/personas/common/first-time-user.json','.agentstoz/personas/common/regular-user.json','.agentstoz/personas/common/returning-user.json'] as const;
/**
 * The long-term memory folder: the document and its notes, the journal and feedback, `config.json`, its `.gitignore`. The memory's
 * cloud backup carries it and 「장기기억에서 가져오기」 brings it back — not git — so its changes are the app's only while that
 * memory's backup is current, and only in the main checkout (the memory is read and written there, never in a linked worktree).
 */
export const RETURN_MEMORY_FOLDER='.agent-memory/';

/**
 * Who wrote one changed path: `generated` (the new computer writes it again), `memory` (the memory's cloud backup carries it),
 * `needs-proof` (an app file that may hold the person's text too: the app's only with the scan's byte proof) or `person`.
 * A conflict is always the person's to settle.
 */
export type ReturnPathOrigin='generated'|'memory'|'needs-proof'|'person';
const listed=(list:readonly string[],path:string)=>list.includes(path);
export function returnPathOrigin(path:string,xy:string):ReturnPathOrigin{
  if(/U/.test(xy)||xy==='AA'||xy==='DD')return 'person';
  if(listed(RETURN_REGENERATED_FILES,path))return 'generated';
  if(listed(RETURN_REMOVED_LEGACY_FILES,path)&&xy.includes('D'))return 'generated';
  if(path.startsWith(RETURN_MEMORY_FOLDER))return 'memory';
  if(listed(RETURN_MARKER_FILES,path)||listed(RETURN_HOOK_FILES,path)||listed(RETURN_TESTER_FILES,path))return 'needs-proof';
  return 'person';
}

const MARKER_FAMILIES=['shared-output-style','project-memory','tester','mentions','common-memory'] as const;
/** The front matter `setup_plan` writes before the tester block when it creates an agentstoz-test skill. */
const TESTER_SKILL_HEADING="---\nname: agentstoz-test\ndescription: Run this project's Python-first tests, inspect failures and verify requested fixes.\n---";
/**
 * Whether an untracked marker file holds nothing but what AgentsToZ writes when it creates one: its marker blocks and blank space
 * (and, for the two agentstoz-test skills, the front matter the tester writes). Malformed markers, or any other text, are the
 * person's. Pure, so the scan calls it on the bytes it read and only the verdict leaves the sidecar.
 */
export function returnUntrackedMarkerFileIsApp(path:string,text:string):boolean{
  if(!listed(RETURN_MARKER_FILES,path))return false;
  let rest=text.replace(/\r\n?/g,'\n');
  for(const family of MARKER_FAMILIES){
    const start=`<!-- AgentsToZ ${family}:start -->`,end=`<!-- AgentsToZ ${family}:end -->`;
    const starts=rest.split(start).length-1,ends=rest.split(end).length-1;
    if(starts!==ends||starts>1)return false;
    if(!starts)continue;
    const from=rest.indexOf(start),to=rest.indexOf(end);
    if(to<from)return false;
    rest=rest.slice(0,from)+rest.slice(to+end.length);
  }
  const left=rest.trim();
  return !left||(path.endsWith('/agentstoz-test/SKILL.md')&&left===TESTER_SKILL_HEADING);
}

/**
 * What the scan read to prove one changed AgentsToZ file ({@link returnChangeAppWritten}). Text is the file's UTF-8; each is
 * null when the file is missing, unreadable, a symlink or over 1 MB. Only the verdict leaves the sidecar, never the bytes.
 */
export interface ReturnAppFileRead {
  /** The working file's text, and the sha256 (hex) of its bytes. */
  working:string|null;workingSha256:string|null;
  /** HEAD's text, for a tracked change (null for an untracked file). */
  head:string|null;
  /** The working `.agentstoz/tester-agent.json`: where the tester records the hashes of the runner and packs it wrote. */
  testerMeta:string|null;
}
const RETURN_TESTER_RUNNER='scripts/agentstoz-maintainer.py',RETURN_TESTER_META='.agentstoz/tester-agent.json',RETURN_TESTER_IGNORE='.agentstoz/.gitignore';
/** The keys `setup_plan` writes into a new tester metadata file (`defaultProfile` only as its own default). */
const TESTER_META_KEYS=['schemaVersion','templateVersion','instructionVersion','minimumRunnerVersion','managedRunnerHash','defaultProfile','scenarioPack','personaPack'];
/** The lines AgentsToZ adds to `.agentstoz/.gitignore`: the tester (`setup_plan`) and the project goal (common-memory-server.ts `installProjectIntent`). */
const TESTER_IGNORE_LINES=['/maintainer/','project-intent.json'];
const jsonObject=(text:string|null):Record<string,unknown>|null=>{
  if(text===null)return null;
  try{const v=JSON.parse(text) as unknown;return v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;}catch{return null;}
};
/** The sha256 the tester recorded when it wrote this file: `managedRunnerHash`, `scenarioPack.hashes`, `personaPack.hashes`. */
function testerRecordedHash(meta:string|null,path:string):string|null{
  const doc=jsonObject(meta);
  if(!doc||doc.schemaVersion!==1)return null;
  if(path===RETURN_TESTER_RUNNER)return typeof doc.managedRunnerHash==='string'?doc.managedRunnerHash:null;
  const pack=path.startsWith('.agentstoz/scenarios/common/')?doc.scenarioPack:path.startsWith('.agentstoz/personas/common/')?doc.personaPack:null;
  const hash=pack&&typeof pack==='object'?((pack as {hashes?:Record<string,unknown>}).hashes??{})[path]:undefined;
  return typeof hash==='string'?hash:null;
}
const ignoreLines=(text:string)=>text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
/**
 * Whether one changed AgentsToZ file is the app's alone, from its bytes (2026-12-18), for what src/appGeneratedChanges.ts
 * `classifyAppGeneratedChange` (팀 작전) does not decide:
 * - the tester's runner and shared scenario/persona files: the sha256 the tester recorded in its metadata when it wrote them
 *   (it records the shipped text's hash, so a locally edited copy never matches);
 * - a new tester metadata file: only the keys the tester writes, `defaultProfile` only as `quick`;
 * - `.agentstoz/.gitignore`: nothing but the two lines AgentsToZ adds (and nothing of the old file removed);
 * - a new marker file: {@link returnUntrackedMarkerFileIsApp}.
 * Null: not decided here — a tracked marker file, hook file or tester metadata change goes to `classifyAppGeneratedChange`,
 * and an untracked hook file too, read as a change from `{}` (only this build's own rows then make it the app's).
 * Anything but an unstaged change (` M`) or a new file (`??`) is never the app's alone.
 */
export function returnChangeAppWritten(path:string,xy:string,read:ReturnAppFileRead):boolean|null{
  if(returnPathOrigin(path,xy)!=='needs-proof')return false;
  if(xy!==' M'&&xy!=='??')return false;
  if(path===RETURN_TESTER_RUNNER||path.startsWith('.agentstoz/scenarios/common/')||path.startsWith('.agentstoz/personas/common/')){
    const recorded=testerRecordedHash(read.testerMeta,path);
    return !!recorded&&!!read.workingSha256&&recorded.toLowerCase()===read.workingSha256.toLowerCase();
  }
  if(path===RETURN_TESTER_IGNORE){
    if(read.working===null)return false;
    const added=ignoreLines(read.working);
    if(xy==='??')return added.every(line=>TESTER_IGNORE_LINES.includes(line));
    if(read.head===null)return false;
    // Every line HEAD had is still there; every other line is one AgentsToZ adds.
    const before=ignoreLines(read.head);
    const rest=[...added];
    for(const line of before){const at=rest.indexOf(line);if(at<0)return false;rest.splice(at,1);}
    return rest.every(line=>TESTER_IGNORE_LINES.includes(line));
  }
  if(path===RETURN_TESTER_META){
    if(xy!=='??')return null;
    const doc=jsonObject(read.working);
    return !!doc&&doc.schemaVersion===1&&Object.keys(doc).every(key=>TESTER_META_KEYS.includes(key))
      &&(doc.defaultProfile===undefined||doc.defaultProfile==='quick');
  }
  if(listed(RETURN_MARKER_FILES,path)){
    if(xy!=='??')return null;
    return read.working!==null&&returnUntrackedMarkerFileIsApp(path,read.working);
  }
  return null;
}

const RETURN_PATHS_SHOWN=5;
/**
 * Sorts a project's changed paths (2026-12-18). Null when any dirty worktree has no complete list (an older sidecar, a list cut
 * at its limit, or an empty one): then nothing is hidden and the count rule applies.
 */
function summarizeReturnChanges(item:ScanPart):ReturnWorkChanges|null{
  if(item.state!=='ok')return null;
  const dirty=(item.worktrees??[]).filter(w=>w.dirty===true);
  if(!dirty.length)return null;
  const user=new Set<string>(),unproven=new Set<string>(),memory=new Set<string>(),generated=new Set<string>();
  for(const w of dirty){
    const paths=w.changedPaths;
    if(!Array.isArray(paths)||!paths.length||w.changedPathsTruncated===true)return null;
    for(const change of paths){
      if(!change||typeof change.path!=='string'||!change.path||typeof change.xy!=='string')return null;
      // Counted by path: the same file changed in two worktrees is one name on the screen.
      const origin=returnPathOrigin(change.path,change.xy);
      if(origin==='generated'||(origin==='needs-proof'&&change.appWritten===true))generated.add(change.path);
      else if(origin==='memory'&&w.main)memory.add(change.path);
      else if(origin==='person')user.add(change.path);
      else unproven.add(change.path);
    }
  }
  // A path that is the person's (or unproven) in one worktree is never also counted as the app's.
  for(const path of user)unproven.delete(path);
  for(const path of [...user,...unproven]){generated.delete(path);memory.delete(path);}
  return {user:[...user].slice(0,RETURN_PATHS_SHOWN),userCount:user.size,unproven:[...unproven].slice(0,RETURN_PATHS_SHOWN),unprovenCount:unproven.size,
    memory:memory.size,generated:generated.size};
}

/** One project's unbacked work, from the scan. Paths never leave this function's input, except project-relative names of changed files. */
export function summarizeReturnWork(item:ScanPart):ReturnWorkProject{
  const branches=item.branches??[],worktrees=item.worktrees??[],ok=item.state==='ok';
  const changes=summarizeReturnChanges(item);
  return {
    name:item.name,state:item.state,
    dirty:worktrees.filter(w=>w.dirty===true).length,
    unpushed:branches.filter(b=>b.upstream!==null&&(b.ahead===null||b.ahead>0)).length,
    localOnly:branches.filter(b=>b.upstream===null).length,
    linkedWorktrees:worktrees.filter(w=>!w.main).length,
    // A worktree whose status could not be read might hold changes.
    unknown:item.state==='error'||worktrees.some(w=>w.dirty===null),
    ignoredSecretNames:ok?[...(item.ignoredSecretNames??[])]:[],ignoredSecretCount:ok?item.ignoredSecretCount??0:0,
    ignoredUnread:ok&&item.ignoredScanComplete===false,
    partial:ok&&(item.branchesTruncated===true||item.worktreesTruncated===true),
    detachedUnpushed:ok?item.detachedUnpushed??null:0,stashes:ok?item.stashCount??null:0,
    // The port id only beside a path list: it finds the project's memory row (returnProjectMemoryBacked) when files are judged.
    ...(changes?{changes,...(item.portId?{portId:item.portId}:{})}:{}),
  };
}
/** Every scanned project; a nested folder learns whether a registered repository (main checkout or a linked worktree) holds it. */
export function summarizeReturnWorkItems(items:readonly ScanPart[]):ReturnWorkProject[]{
  const held=new Set<string>();
  for(const item of items){
    if((item.state==='ok'||item.state==='duplicate')&&item.repoRoot)held.add(item.repoRoot);
    for(const w of item.worktrees??[]){const path=(w as {path?:unknown}).path;if(typeof path==='string')held.add(path);}
  }
  return items.map(item=>{
    const summary=summarizeReturnWork(item);
    return item.state==='nested'?{...summary,outerRegistered:!!item.repoRoot&&held.has(item.repoRoot)}:summary;
  });
}
const SECRET_NAMES_SHOWN=5;
const named=(names:readonly string[],count:number)=>`${names.join(', ')}${count>names.length?` 외 ${count-names.length}개`:''}`;
/**
 * The project's line under 「백업 안 된 작업」, or null when nothing is left to do there. `memoryBacked`: whether the project's
 * long-term memory has its last content in the cloud ({@link returnProjectMemoryBacked}; null = could not tell) — changed memory
 * files are named only when it does not.
 */
export function returnWorkProblem(p:ReturnWorkProject,memoryBacked:boolean|null=null):string|null{
  if(p.state==='duplicate')return null;
  if(p.state==='missing')return '프로젝트 폴더가 없음 — 이 기기에서 확인하지 못함 (옮겼거나 지웠다면 등록을 정리하세요)';
  if(p.state==='not-git')return '프로젝트 폴더가 Git 저장소가 아님 — 직접 옮기거나 저장소로 만드세요';
  if(p.state==='nested')return p.outerRegistered?null:'상위 Git 저장소가 등록되지 않아 확인하지 못함 — 상위 폴더를 직접 확인하세요';
  const parts:string[]=[];
  const c=p.changes;
  if(c){
    // Only what a person must still act on is named (2026-12-18): files the app writes again are left out of the line.
    if(c.userCount)parts.push(`아직 커밋하지 않은 변경 파일 ${c.userCount}개 (${named(c.user,c.userCount)})`);
    if(c.unprovenCount)parts.push(`직접 고친 내용이 있을 수 있는 AgentsToZ 설정 파일 ${c.unprovenCount}개 (${named(c.unproven,c.unprovenCount)}) — 고쳤다면 커밋하세요`);
    // The app's own changes need nothing only while the project's long-term memory is in the cloud.
    if((c.memory||c.generated)&&memoryBacked===false)parts.push(`장기기억 클라우드 백업이 최신이 아님${c.memory?` (바뀐 장기기억 파일 ${c.memory}개)`:''} — 장기기억 패널에서 Push`);
    else if(c.memory&&memoryBacked===null)parts.push(`장기기억 파일 ${c.memory}개가 바뀌었는데 클라우드 백업을 확인하지 못함 — 장기기억 패널에서 확인하세요`);
  }else if(p.dirty)parts.push(`커밋하지 않은 변경 (워크트리 ${p.dirty}곳)`);
  if(p.unpushed)parts.push(`원격에 안 올린 커밋이 있는 브랜치 ${p.unpushed}개`);
  if(p.localOnly)parts.push(`원격에 없는 브랜치 ${p.localOnly}개`);
  if(p.detachedUnpushed===null)parts.push('분리된 HEAD의 커밋을 확인하지 못함');
  else if(p.detachedUnpushed>0)parts.push(`분리된 HEAD에 원격에 없는 커밋 (워크트리 ${p.detachedUnpushed}곳)`);
  if(p.stashes===null)parts.push('stash를 확인하지 못함');
  else if(p.stashes>0)parts.push(`stash ${p.stashes}개 (원격에 올라가지 않음)`);
  if(p.ignoredSecretCount>0){
    const shown=p.ignoredSecretNames.slice(0,SECRET_NAMES_SHOWN),rest=p.ignoredSecretCount-shown.length;
    parts.push(`원격에 올라가지 않는 비밀 파일 ${p.ignoredSecretCount}개 (${shown.join(', ')}${rest>0?` 외 ${rest}개`:''}) — 직접 옮기세요`);
  }
  if(p.ignoredUnread)parts.push('무시된 비밀 파일 목록을 읽지 못함');
  if(p.partial)parts.push('브랜치·워크트리가 많아 일부만 확인함');
  if(p.unknown)parts.push('상태를 읽지 못함');
  return parts.length?parts.join(' · '):null;
}
/**
 * Whether a project's long-term memory has its last content in the cloud: the memory row that lists this project (`portIds`,
 * one row per memoryId). Null when it cannot be told — the memory half was not read, or no row names the project (an older
 * sidecar sends no `portIds`): its memory files then stay on the list.
 */
export function returnProjectMemoryBacked(p:ReturnWorkProject,memories:DeviceReturnCheckData['memories']):boolean|null{
  if(!memories||!p.portId)return null;
  const row=memories.items.find(m=>Array.isArray(m.portIds)&&m.portIds.includes(p.portId!));
  return row?row.cloudBacked:null;
}
/** A project with nothing to do whose only uncommitted changes are files the app writes again (or memory files already in the cloud). */
export function returnWorkQuiet(p:ReturnWorkProject,memoryBacked:boolean|null):boolean{
  return p.state==='ok'&&!!p.changes&&(p.changes.generated>0||p.changes.memory>0)&&returnWorkProblem(p,memoryBacked)===null;
}
/** The quiet group under 「백업 안 된 작업」 (2026-12-18): projects whose only changes need nothing from the person. */
export const RETURN_QUIET_TITLE='AgentsToZ 설정 파일만 바뀐 프로젝트';
export const RETURN_QUIET_NOTE='AgentsToZ가 만든 설정 파일은 새 컴퓨터에서 AgentsToZ가 다시 만들고, 장기기억 파일은 클라우드 백업으로 옮겨집니다. 따로 할 일은 없습니다.';
export function returnMemoryProblem(m:ReturnMemoryItem):string|null{
  const parts:string[]=[];
  if(!m.cloudBacked)parts.push('클라우드에 마지막 내용이 백업되지 않음 — 장기기억 패널에서 Push');
  if(m.hasGithub===false)parts.push('클라우드 기록에 GitHub 주소가 없어 새 기기에서 가져올 수 없음');
  if(m.hasGithub===null)parts.push('클라우드 기록을 읽지 못해 GitHub 주소를 확인 못 함');
  return parts.length?parts.join(' · '):null;
}

export interface DeviceReturnSection {id:'work'|'memories'|'credentials'|'seat'|'browser';title:string;ok:boolean|null;summary:string;lines:string[];
  /** 작업 only: the projects that need nothing because only AgentsToZ's own files changed ({@link returnWorkQuiet}). */
  quiet?:{title:string;note:string;names:string[]}}
export interface DeviceCredentialTableRow {id:string;label:string;present:boolean|null;missing:boolean;move:DeviceCredentialMove;note:string;
  /** What the 「이 기기」 column says. */state:string}

export const KEYCHAIN_VALUE_MISSING_TEXT='키체인에 값이 없음 · 이 항목은 옮길 수 없음';
/**
 * One row's 「이 기기」 words. Only some keys of a list missing their keychain value says how many — the others still move in
 * the file (finding, 2026-12-12); all of them missing is the whole-row sentence.
 */
export function deviceCredentialState(row:ReturnCredentialRow|undefined):string{
  const missing=row?.missing??0,count=row?.count;
  if(missing>0){
    if(typeof count==='number'&&count>0)return `있음 (${count}개) · ${missing}개는 ${KEYCHAIN_VALUE_MISSING_TEXT}`;
    return KEYCHAIN_VALUE_MISSING_TEXT;
  }
  if(row?.present===true)return typeof count==='number'&&count>1?`있음 (${count}개)`:'있음';
  return row?.present===false?'없음':'확인 안 함';
}
export function deviceCredentialTable(data:DeviceReturnCheckData['credentials'],catalog:readonly DeviceCredentialRowSpec[]=DEVICE_CREDENTIAL_ROWS):DeviceCredentialTableRow[]{
  return catalog.map(spec=>{
    const row=data?.rows.find(r=>r.id===spec.id);
    return {id:spec.id,label:spec.label,move:spec.move,note:spec.note,present:row?.present??null,missing:(row?.missing??0)>0,state:deviceCredentialState(row)};
  });
}
/**
 * The words for the key file on Windows (P1-8, 2026-12-18): owner confirmation there is the Mac app's own (Touch ID, Apple Watch
 * or the Mac password — macOS `LAPolicyDeviceOwnerAuthentication`, src-tauri/native/owner-auth/OwnerAuthBridge.m); Windows Hello
 * is not built yet. Never name Touch ID alone: a Mac without Touch ID confirms with its password.
 */
export const WINDOWS_KEY_FILE_TEXT='Windows에서는 아직 인증키 파일을 만들 수 없습니다 — 소유자 확인은 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로만 할 수 있습니다(Windows Hello는 다음 단계).';
export function browserLoginsLine(counts:BrowserProfileLoginCounts|null):string{
  if(!counts||counts.state==='unavailable')return `${BROWSER_PROFILE_LOGINS_LABEL}: ${BROWSER_PROFILE_LOGINS_NOTE} · 개수를 읽지 못함`;
  if(counts.state==='unsupported')return `${BROWSER_PROFILE_LOGINS_LABEL}: ${BROWSER_PROFILE_LOGINS_NOTE} · 이 기기에서는 개수를 셀 수 없음`;
  // The count is of sites (addresses) with a saved login, not of logins (one site may hold several accounts).
  // With the per-profile split the original single row (every login under 「기본 프로필」) is the total, not the default profile.
  const per=!counts.profiles.length?'로그인을 저장한 사이트 없음'
    :counts.split?`로그인 저장한 사이트(주소) 모두 ${counts.profiles.reduce((n,p)=>n+p.count,0)}개`
    :counts.profiles.map(p=>`${p.label} 로그인 저장한 사이트(주소) ${p.count}개`).join(', ');
  return `${BROWSER_PROFILE_LOGINS_LABEL}: ${BROWSER_PROFILE_LOGINS_NOTE} · ${per}${counts.split&&counts.profiles.length?browserSplitText(counts.split):''}`;
}
/** What the credentials row offers: open the key tab, say Windows cannot make the file yet, or nothing. */
export function deviceReturnKeysAction(data:DeviceReturnCheckData|null,section:DeviceReturnSection|undefined):'open-keys'|'windows'|null{
  if(!data?.credentials||!section||section.ok!==false||!data.credentials.needsFile)return null;
  return data.credentials.ownerConfirm==='mac-only'?'windows':'open-keys';
}

/** One `decide` row and whether its current sentence is acknowledged (and when). */
export interface DeviceReturnDecision {id:string;label:string;purpose:string|null;ackText:string;acknowledgedAt:string|null}
export function deviceReturnDecisions(acks:readonly DeviceReturnAcknowledgement[]|null|undefined,catalog:readonly DeviceCredentialRowSpec[]=DEVICE_CREDENTIAL_ROWS):DeviceReturnDecision[]{
  return catalog.filter(s=>s.move==='decide').map(spec=>{
    const ackText=deviceDecideAckText(spec);
    // Only the sentence shown now counts: an acknowledgement of an older wording is not an answer to this one.
    const ack=(acks??[]).find(a=>a.rowId===spec.id&&a.text===ackText);
    return {id:spec.id,label:spec.label,purpose:spec.purpose??null,ackText,acknowledgedAt:ack?.at??null};
  });
}
/** 「12월 12일 14:05」 in this device's time; the raw text when it is not a time. */
export function deviceReturnAckTime(iso:string):string{
  const d=new Date(iso);
  if(Number.isNaN(d.getTime()))return iso;
  return `${d.getMonth()+1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}

/**
 * The screen's sections and whether the device is ready to hand back. `ok:null` means not read yet (never ready).
 * `o.failed`: the request for 작업·장기기억·인증키 failed — those show ⚠️ 「확인하지 못함」, not 「확인하는 중」.
 */
export const SEAT_OUTSIDE_CONFIRM_TEXT='이 기기는 커뮤니티 자리에 앉은 적이 없거나, 다른 Mac에서 이 기기의 자리를 비웠음을 확인했습니다';
export function deviceReturnSections(data:DeviceReturnCheckData|null,seat:DeviceReturnSeat|null,browser:BrowserProfileLoginCounts|null,
  o:{failed?:boolean;catalog?:readonly DeviceCredentialRowSpec[];/** The person's answer to 「커뮤니티 밖」 (see 자리 above). */seatOutsideConfirmed?:boolean}={}):{sections:DeviceReturnSection[];ready:boolean}{
  const catalog=o.catalog??DEVICE_CREDENTIAL_ROWS;
  const sections:DeviceReturnSection[]=[];
  if(!data){
    sections.push(o.failed
      ?{id:'work',title:'백업 안 된 작업',ok:false,summary:'반납 점검을 하지 못해 작업·장기기억·인증키를 확인하지 못함 — 「다시 확인」을 누르세요',lines:[]}
      :{id:'work',title:'백업 안 된 작업',ok:null,summary:'확인하는 중',lines:[]});
  }else{
    const quiet:string[]=[];
    const problems=data.work.projects.flatMap(p=>{
      const backed=returnProjectMemoryBacked(p,data.memories);
      if(returnWorkQuiet(p,backed)){quiet.push(p.name);return [];}
      const why=returnWorkProblem(p,backed);return why?[`${p.name}: ${why}`]:[];
    });
    if(data.work.truncated)problems.push('등록 프로젝트가 너무 많아 일부만 확인함');
    sections.push({id:'work',title:'백업 안 된 작업',ok:problems.length===0,
      summary:problems.length?`확인할 항목 ${problems.length}개`
        :quiet.length?`프로젝트 ${data.work.projects.length}개 — 옮길 작업은 모두 원격에 있음 · ${RETURN_QUIET_TITLE} ${quiet.length}개는 할 일 없음`
        :`프로젝트 ${data.work.projects.length}개 모두 원격에 있음`,
      lines:problems,...(quiet.length?{quiet:{title:RETURN_QUIET_TITLE,note:RETURN_QUIET_NOTE,names:quiet}}:{})});
    const memories=data.memories;
    if(!memories)sections.push({id:'memories',title:'장기기억',ok:false,summary:'장기기억 상태를 읽지 못함',lines:[]});
    else{
      const lines=memories.items.flatMap(m=>{const why=returnMemoryProblem(m);return why?[`${m.name}: ${why}`]:[];});
      if(memories.unreadable)lines.push(`장기기억 ${memories.unreadable}개는 상태를 읽지 못함`);
      if(memories.truncated)lines.push('등록 프로젝트가 너무 많아 장기기억은 일부만 확인함');
      sections.push({id:'memories',title:'장기기억',ok:lines.length===0,
        summary:lines.length?`확인할 장기기억 항목 ${lines.length}개`:memories.items.length?`장기기억 ${memories.items.length}개 모두 클라우드 백업·GitHub 주소 있음`:'장기기억이 있는 프로젝트 없음',lines});
    }
    const c=data.credentials;
    const rowOf=(id:string)=>c?.rows.find(r=>r.id===id);
    const unread=!c||catalog.some(s=>s.move==='file'&&rowOf(s.id)?.present===null);
    const lines:string[]=[];
    for(const spec of catalog){
      if(spec.move==='file'&&(rowOf(spec.id)?.missing??0)>0)lines.push(`${spec.label}: ${deviceCredentialState(rowOf(spec.id))}`);
    }
    const decisions=deviceReturnDecisions(data.acknowledgements,catalog);
    if(data.acknowledgements===null&&decisions.length)lines.push('확인 기록을 읽지 못했습니다 — 아래 확인을 다시 체크하세요');
    for(const d of decisions)lines.push(d.acknowledgedAt
      ?`${d.label}: ${deviceReturnAckTime(d.acknowledgedAt)}에 확인함 — 값은 옮기지 않음`
      :`${d.label}: 용도 확인 필요 — 아래 확인을 체크하기 전에는 반납 준비 완료로 보지 않음 (값은 옮기지 않음)`);
    const undecided=decisions.some(d=>!d.acknowledgedAt);
    if(c?.unverifiable)lines.push(`값이 바뀌었는지 확인할 수 없는 키 ${c.unverifiable}개 — 「인증키 파일」에서 파일을 다시 만드세요`);
    if(c&&c.needsFile&&c.ownerConfirm==='mac-only')lines.push(WINDOWS_KEY_FILE_TEXT);
    const keyOk=!!c&&!unread&&!c.needsFile&&!undecided;
    sections.push({id:'credentials',title:'인증키',ok:keyOk,
      summary:!c?'인증키 상태를 읽지 못함':unread?'일부 인증키를 확인하지 못함'
        :c.needsFile?(c.changed?'마지막 인증키 백업 파일 뒤에 키가 바뀜 — 「인증키 파일」에서 다시 만드세요'
          :c.lastExport?'마지막 인증키 백업 파일 뒤에 키가 바뀌었거나 확인할 수 없음 — 「인증키 파일」에서 다시 만드세요'
          :'인증키 백업 파일을 아직 만들지 않음(또는 저장하지 않음) — 「인증키 파일」에서 만드세요')
        // No file and nothing to move must not read as 「the keys are in the file」 (finding, 2026-12-12).
        :undecided?(c.lastExport?'옮길 키는 파일에 있음 · 용도 확인이 필요한 항목이 남음':'옮길 인증키 없음 · 용도 확인이 필요한 항목이 남음')
        :c.lastExport?'인증키 백업 파일에 지금 있는 키가 모두 들어 있음':'옮길 인증키 없음',lines});
  }
  if(!seat)sections.push({id:'seat',title:'자리',ok:null,summary:'확인하는 중',lines:[]});
  else if(seat.state==='seated')sections.push({id:'seat',title:'자리',ok:false,
    summary:`이 기기는 ${seat.seatLabel} 자리에 있음${seat.candidate?' · 선임 후보':''}`,lines:['반납 전에 「아젠투지 대화 → 자리·선임」에서 이 자리를 「비우기」 하세요 (Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인). 새 기기가 오면 「바꾸기」로 앉힙니다.']});
  else if(seat.state==='unknown')sections.push({id:'seat',title:'자리',ok:false,summary:'자리를 확인하지 못함',lines:[seat.error]});
  else if(seat.state==='outside')sections.push(o.seatOutsideConfirmed
    ?{id:'seat',title:'자리',ok:true,summary:'커뮤니티 밖 · 자리 없음을 확인함(직접 확인)',lines:[]}
    :{id:'seat',title:'자리',ok:false,summary:'커뮤니티에 연결돼 있지 않아 자리를 확인할 수 없음',lines:[
      '커뮤니티를 나가도 자리는 지워지지 않습니다. 이 기기가 자리에 앉은 적이 있다면 커뮤니티에 있는 다른 Mac의 「아젠투지 대화 → 자리·선임」에서 이 기기의 자리를 「비우기」 하세요.',
      `그런 다음, 또는 자리에 앉은 적이 없다면 아래 「${SEAT_OUTSIDE_CONFIRM_TEXT}」를 체크하세요.`]});
  else sections.push({id:'seat',title:'자리',ok:true,summary:'이 기기에 붙은 자리 없음',lines:[]});
  // Informational: never decides readiness (the logins stay here by design; deleting this device's data is a separate step).
  sections.push({id:'browser',title:BROWSER_PROFILE_LOGINS_LABEL,ok:null,summary:browserLoginsLine(browser),lines:[]});
  const ready=sections.filter(s=>s.id!=='browser').every(s=>s.ok===true);
  return {sections,ready};
}

/**
 * The end of 반납 점검, in plain words (S4, 2026-12-12). Ready: what the person acknowledged, what is backed up where, what does
 * not move, and what they still do by hand on the new device — in that order. Not ready: exactly what is left, section by
 * section in the screen's order (작업 → 장기기억 → 인증키 → 자리). Built from the same sections, so it can never say more
 * than they do.
 */
export type DeviceReturnEndState=
  |{ready:true;acknowledged:string[];backedUp:string[];notMoved:string[];byHand:string[]}
  |{ready:false;left:string[]};
export function deviceReturnEndState(result:{sections:DeviceReturnSection[];ready:boolean},data:DeviceReturnCheckData|null,browser:BrowserProfileLoginCounts|null,
  o:{catalog?:readonly DeviceCredentialRowSpec[];seat?:DeviceReturnSeat|null;seatOutsideConfirmed?:boolean}={}):DeviceReturnEndState{
  const catalog=o.catalog??DEVICE_CREDENTIAL_ROWS;
  if(!result.ready||!data){
    const left=result.sections.filter(s=>s.id!=='browser'&&s.ok!==true)
      .map(s=>`${s.title}: ${s.ok===null?'확인하는 중':s.summary}`);
    return {ready:false,left};
  }
  const decisions=deviceReturnDecisions(data.acknowledgements,catalog);
  const acknowledged=decisions.flatMap(d=>d.acknowledgedAt?[`${d.ackText} (${deviceReturnAckTime(d.acknowledgedAt)})`]:[]);
  if(o.seat?.state==='outside'&&o.seatOutsideConfirmed)acknowledged.push(`${SEAT_OUTSIDE_CONFIRM_TEXT} (이 화면에서 체크)`);
  const projects=data.work.projects.filter(p=>p.state!=='duplicate').length;
  const memories=data.memories?.items.length??0;
  const c=data.credentials!;
  const backedUp=[
    projects?`프로젝트 ${projects}개: 브랜치와 커밋이 모두 각 프로젝트의 원격 저장소에 있음`:'등록 프로젝트 없음',
    memories?`장기기억 ${memories}개: 클라우드에 백업됨 · 새 기기는 GitHub 주소로 가져옴`:'장기기억이 있는 프로젝트 없음',
    c.lastExport?`인증키: ${deviceReturnAckTime(c.lastExport.createdAt)}에 저장한 인증키 백업 파일에 옮길 키가 모두 들어 있음 — 그 파일과 암호를 새 기기로 가져가세요`:'인증키: 옮길 키 없음',
  ];
  const sites=browser?.state==='ok'?browser.profiles.reduce((n,p)=>n+p.count,0):null;
  const quiet=result.sections.find(s=>s.id==='work')?.quiet?.names.length??0;
  const notMoved=[
    ...catalog.filter(r=>r.move==='excluded'||r.move==='never').map(r=>`${r.label} — ${r.note}`),
    sites===0?null:`${BROWSER_PROFILE_LOGINS_LABEL}${sites?` (사이트 ${sites}곳)`:''} — ${BROWSER_PROFILE_LOGINS_NOTE}`,
    quiet?`${RETURN_QUIET_TITLE} ${quiet}개의 바뀐 설정 파일 — 새 컴퓨터에서 AgentsToZ가 다시 만듦`:null,
  ].filter((line):line is string=>!!line);
  const relogin=catalog.filter(r=>r.move==='relogin'&&r.id!=='gh-login').map(r=>r.label);
  // The safe order (2026-12-18): the key file and the GitHub sign-in before anything is cloned — the import clones without
  // asking (GIT_TERMINAL_PROMPT=0), so a private repository fails on a computer not yet signed in to GitHub.
  const github=catalog.find(r=>r.id==='gh-login');
  const byHand=[
    ...(c.lastExport?['「기기 백업·이식 → 인증키 파일 → 가져오기」로 파일을 넣고 암호를 입력합니다 (Mac의 AgentsToZ 앱에서만 — Windows는 아직 안 됨)']:[]),
    ...(github&&(memories||projects)?['장기기억과 프로젝트를 받기 전에 「앱 설정 → 계정 → 서비스 계정」에서 GitHub에 로그인합니다 (비공개 저장소는 이 로그인이 있어야 받을 수 있음)']:[]),
    ...(memories?['「프로젝트 추가 → 장기기억에서 가져오기」로 장기기억을 가져옵니다']:[]),
    ...(projects?['프로젝트를 각 원격 저장소에서 받습니다']:[]),
    ...(relogin.length?[`다시 로그인합니다: ${relogin.join(' · ')}`]:[]),
    ...(sites!==0?['AgentsToZ 브라우저에서 쓰던 사이트에 다시 로그인합니다']:[]),
    '커뮤니티에 들어간 뒤, 다른 Mac의 「아젠투지 대화 → 자리·선임」에서 「바꾸기」로 새 기기를 자리에 앉힙니다',
  ];
  return {ready:true,acknowledged,backedUp,notMoved,byHand};
}

type SeatReply={deviceId:string;seats:{seatId:string;number:number;alias:string|null;deviceId:string|null}[];senior:{candidates:string[]}};
/**
 * The seat facts from the sidecar's fresh seat read (src/communitySeatClient.ts `readCommunitySeats`) — never a guess:
 * - `freshRead:'outside'`: this device is not in the community now — which says nothing about a seat it may still hold, so
 *   the screen asks the person (deviceReturnSections `seatOutsideConfirmed`).
 * - `freshRead:'read'` with a reply: that reply decides.
 * - anything else (a reply that did not parse, no fresh read, an older sidecar without `freshRead`): ⚠️ 확인 못 함 — a stale
 *   or missing snapshot never turns into 「no seat」.
 */
export function deviceReturnSeat(read:{seats:SeatReply|null;freshRead?:string}|null):DeviceReturnSeat{
  if(read?.freshRead==='outside')return {state:'outside'};
  const reply=read?.freshRead==='read'?read.seats:null;
  if(!reply)return {state:'unknown',error:read?.freshRead==='malformed'?'자리 응답을 해석하지 못했습니다. 「다시 확인」을 누르세요.':'자리를 새로 읽지 못했습니다. 「다시 확인」을 누르세요.'};
  const mine=reply.seats.find(s=>s.deviceId===reply.deviceId);
  if(!mine)return {state:'none'};
  return {state:'seated',seatLabel:`${mine.number}호${mine.alias?` (${mine.alias})`:''}`,seat:`${mine.number}호`,candidate:reply.senior.candidates.includes(mine.seatId)||reply.senior.candidates.includes(reply.deviceId)};
}
