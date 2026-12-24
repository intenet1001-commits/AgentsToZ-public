import DeviceCloudBackupSection from './DeviceCloudBackupSection';
import DeviceGithubSyncSection from './DeviceGithubSyncSection';
import {useCallback,useEffect,useRef,useState} from 'react';
import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import {isTauri} from './lib/env';
import DeviceTransplantSection,{DeviceTransplantBridgeError,deviceTransplantRequest} from './DeviceTransplantSection';
import {DEVICE_TRANSPLANT_CLOSED_TEXT,DEVICE_TRANSPLANT_OPEN,deviceBackupExportable} from './deviceBackupGate';
import DeviceReturnCheckSection,{readReturnSeat} from './DeviceReturnCheckSection';
import DeviceKeyBackupSection from './DeviceKeyBackupSection';
import DeviceRestoreSection from './DeviceRestoreSection';
import type {DeviceReturnSeat} from './deviceReturnCheck';

/**
 * 「도구 및 설정 → 기기 백업·이식」 (src/deviceBackupRoutes.ts). Load it lazily —
 * `const DeviceBackupPanel = lazy(() => import('./DeviceBackupPanel'))` — never from a module that is always loaded.
 *
 * Preview → plan (the person's exclusions; the plan hash is what «백업 시작» confirms) → run → status. The packaged app
 * reaches the route through its own Tauri command `device_backup_request` (the remote-control capability, the route on the
 * management allowlist, and limits of its own: a preview scans every registered project, so the generic bridge's
 * 4KB / 10s / 1MB does not fit). `tauri dev` and the browser use the same-origin proxy.
 * The 「이식」 tab (src/DeviceTransplantSection.tsx) takes such a backup's exported file on the new device; 「내보내기」 here
 * (on the opened backup) saves that file for a finished backup the new device can read. Both follow the GitHub gate
 * (src/deviceBackupGate.ts): while it is closed the tab is disabled with one sentence and nothing offers 「내보내기」.
 * 기기 이전 (docs/handoffs/2026-12-12-device-migration.md): 「반납 점검」 is the first tab (read-only,
 * src/DeviceReturnCheckSection.tsx), 「인증키 파일」 makes and imports the passphrase-encrypted key file
 * (src/DeviceKeyBackupSection.tsx: owner confirmation in the Mac app — Touch ID or the Mac password) and 「새 기기 복원」 lists the
 * steps on the new device, key file and GitHub sign-in before any clone (src/DeviceRestoreSection.tsx). All of it is app-screen
 * only, like the backup itself. `initialTab` (Contract 2, 2026-12-18) lets the 「기기·동기화」 hub open 「반납 점검」 or 「새 기기 복원」.
 */
const PATH='/api/device-backup';
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm text-[var(--text-on-accent)] disabled:opacity-50';

type PreviewItem={itemKey:string;portId:string;name:string;state:string;busy:boolean;
  remote:{kind:string}|null;branches:unknown[];worktrees:{dirty:boolean}[];ignoredSecretNames:string[];ignoredSecretCount?:number;
  lfs:boolean;submodules:string[];approxSizeBytes:number|null;wipBlocked:string|null;authorWarning:'empty'|'no-domain'|'local-domain'|null};
type PlanItem={itemKey:string;portId:string;name:string;action:'backup'|'skip';reason:string|null;wip:boolean};
type Plan={planId:string;planHash:string;seat:string;expiresAt:string;items:PlanItem[]};
type ManifestItem={itemKey:string;name:string;repoKey:string|null;wip:{included:boolean;skipped:string|null};blockedFiles:{path:string;reason:string}[];
  result:{status:'pushed'|'skipped'|'failed'|'unknown';code:string|null};publicWithheld?:number};
type Manifest={backupId:string;seat:string;createdAt:string;status:string;planHash:string;items:ManifestItem[];checklist:string[]};
type Status={manifest:Manifest|null;running:boolean;interrupted:boolean;failure:{code:string;message:string}|null};
type Summary={backupId:string;seat:string;createdAt:string;status:string;itemCount:number;counts:Record<string,number>;interrupted?:boolean};

export function DeviceBackupPlanView({plan,busy,onStart,onClose}:{plan:Plan;busy:boolean;onStart:()=>void;onClose:()=>void}){
  const eligible=plan.items.filter(item=>item.action==='backup');
  const skipped=plan.items.filter(item=>item.action==='skip');
  return (
    <div className="flex flex-col gap-2" data-testid="device-backup-plan-view">
      <p>백업할 프로젝트 {eligible.length}개 · 건너뛸 프로젝트 {skipped.length}개</p>
      {eligible.length===0&&<p role="status">이번 계획으로 백업할 수 있는 프로젝트가 없습니다. 아래에서 건너뛴 이유를 확인하세요.</p>}
      <div className="flex flex-wrap gap-2">
        {eligible.length>0&&<button type="button" className={primary} disabled={busy} onClick={onStart} data-testid="device-backup-start">이 계획으로 백업 시작</button>}
        <button type="button" className={button} disabled={busy} onClick={onClose}>계획 닫기</button>
      </div>
      {eligible.length>0&&<ul className="flex flex-col gap-1">
        {eligible.map(item=>(
          <li key={item.itemKey} className="flex flex-wrap gap-2">
            <span className="font-medium">{item.name}</span>
            <span className="text-[var(--text-muted)]">{item.wip?'브랜치와 작업 중 변경':'브랜치만'}</span>
          </li>
        ))}
      </ul>}
      {skipped.length>0&&<details>
        <summary className="cursor-pointer py-2">건너뛸 프로젝트와 이유 ({skipped.length}개)</summary>
        <ul className="flex flex-col gap-1">
          {skipped.map(item=>(
            <li key={item.itemKey} className="flex flex-wrap gap-2">
              <span className="font-medium">{item.name}</span>
              <span className="text-[var(--text-muted)]">{reason(item.reason)}</span>
            </li>
          ))}
        </ul>
      </details>}
      {eligible.length>0&&<p className="break-all text-xs text-[var(--text-muted)]">
        {new Date(plan.expiresAt).toLocaleTimeString()}까지 유효 · 계획 확인값 <code>{plan.planHash.slice(0,12)}</code>
      </p>}
    </div>
  );
}

/** Why an item is skipped or failed, in the screen's words. Unknown codes are shown as they are. */
export const DEVICE_BACKUP_REASONS:Record<string,string>={
  EXCLUDED:'제외함',FOLDER_MISSING:'폴더가 없음',NOT_GIT:'Git 저장소가 아님',NESTED_FOLDER:'다른 프로젝트 안의 폴더',
  DUPLICATE:'같은 저장소를 다른 프로젝트가 백업함',NO_REMOTE:'원격 저장소가 없음',REMOTE_AMBIGUOUS:'원격 저장소가 여럿이라 고르지 않음',
  REMOTE_UNSUPPORTED:'GitHub나 로컬 저장소가 아님',GITHUB_REFS_UNMEASURED:'GitHub 저장소는 숨은 백업을 먼저 실측해야 해서 아직 올리지 않음',REMOTE_UNSAFE_CONFIG:'저장소의 주소 재작성·인증 설정을 먼저 확인해야 함',
  SCAN_FAILED:'확인하지 못함',GITHUB_ACCOUNT_UNAVAILABLE:'이 프로젝트의 GitHub 계정을 확인하지 못함',LOCK_BUSY:'다른 작업이 이 폴더를 쓰는 중',
  BACKUP_FAILED:'백업하지 못함',NOTHING_TO_BACK_UP:'보낼 것이 없음',WORKTREE_CHANGED:'백업하는 동안 파일이 바뀜',
  RETRY_SHA_CHANGED:'다시 보낼 내용이 처음과 달라짐',SECRET_DETECTED:'비밀 값이 감지됨',OBJECT_TOO_LARGE:'95MB를 넘는 파일이 있음',
  SCAN_LIMIT:'검사 한도를 넘음',REF_CONFLICT:'같은 이름의 백업이 이미 다른 내용으로 있음',PUSH_REJECTED:'원격 저장소가 거절함',
  PUSH_OUTCOME_UNKNOWN:'결과를 확인하지 못함',PUSH_IN_FLIGHT:'보내는 도중에 멈춰 결과를 모름',REMOTE_UNREADABLE:'원격 저장소를 읽지 못해 보내지 않음',DEVICE_BACKUP_PUSH_UNSAFE:'허용되지 않은 전송 형식',
  PUBLIC_BRANCHES_WITHHELD:'공개 저장소라 원격에 아직 없는 브랜치는 올리지 않음',
  WIP_NOT_SELECTED:'작업 중 변경은 빼기로 함',WIP_LFS:'Git LFS를 써서 작업 중 변경은 뺌',WIP_FILTERS:'파일 변환 설정이 있어 작업 중 변경은 뺌',
  PUBLIC_REPOSITORY:'공개 저장소라 작업 중 변경은 올리지 않음',VISIBILITY_UNKNOWN:'공개 여부를 몰라 작업 중 변경은 올리지 않음',
  WIP_FILE_TOO_LARGE:'파일 크기 한도를 넘는 작업 중 변경 제외',WIP_TOO_LARGE:'작업 중 변경 총량이 한도를 넘어 제외',WIP_TOO_MANY_FILES:'작업 중 변경 파일이 너무 많아 제외',
  WIP_CONFLICTED:'충돌이 남아 있어 작업 중 변경은 뺌',WIP_UNREADABLE:'작업 중 변경을 읽지 못함',WIP_MISSING_WORKTREE:'워크트리 폴더가 없음',
};
const AUTHOR_WARNINGS:Record<string,string>={empty:'커밋 이메일이 비어 있습니다.','no-domain':'커밋 이메일에 도메인이 없습니다.','local-domain':'커밋 이메일이 이 기기 전용 주소입니다.'};
const RESULT_LABELS:Record<string,string>={pushed:'백업됨',skipped:'건너뜀',failed:'실패',unknown:'결과 확인 필요'};
const STATUS_LABELS:Record<string,string>={running:'진행 중',complete:'모두 백업함',partial:'일부만 백업함',failed:'백업하지 못함'};
/** A WKWebView shell (the iOS app) drops a blob download without a word; a browser saves it. Same test as the common-memory panel. */
const fileDownloadsWork=()=>typeof window!=='undefined'&&!(window as {webkit?:{messageHandlers?:unknown}}).webkit?.messageHandlers;
const reason=(code:string|null)=>code?DEVICE_BACKUP_REASONS[code]??code:'';
const resultTone=(status:string)=>status==='pushed'?'text-[var(--ok)]':status==='failed'?'text-[var(--danger)]':status==='unknown'?'text-[var(--warn)]':'text-[var(--text-muted)]';

/** What the packaged app's bridge hands back when it cannot tell whether the route ran: never «safe to press again». */
export const DEVICE_BACKUP_OUTCOME_UNKNOWN='기기 백업 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「다시 확인」으로 상태를 확인하세요.';

/**
 * The words to show for a failed request. Tauri's `invoke` rejects with the command's `Err` string, not an Error, so a
 * plain `e instanceof Error` check would replace the bridge's 「보내지 못했습니다」 / 「결과를 확인하지 못했습니다」 with a generic
 * failure (integration review F1) — the one distinction that says whether pressing again is safe.
 */
export function deviceBackupErrorMessage(error:unknown,fallback:string):string{
  if(error instanceof Error&&error.message.trim())return error.message;
  if(typeof error==='string'&&error.trim())return error;
  return fallback;
}

/**
 * 「내보내기」 only reads a finished record (src/deviceTransplantRoutes.ts `export`), so when the bridge cannot say what
 * happened, pressing it again is safe — never the 「이식」 tab's 「다시 보내지 말고 「기록 다시 읽기」」, a button not on this tab
 * (integration review F2). The route's own refusals keep their words.
 */
export const DEVICE_BACKUP_EXPORT_NO_ANSWER='백업 기록을 내보내지 못했습니다 — AgentsToZ 로컬 API에서 답을 받지 못했습니다. 내보내기는 기록을 읽기만 하니 「내보내기」를 다시 눌러도 됩니다.';
export function deviceBackupExportErrorMessage(error:unknown):string{
  return error instanceof DeviceTransplantBridgeError?DEVICE_BACKUP_EXPORT_NO_ANSWER:deviceBackupErrorMessage(error,'백업 기록을 내보내지 못했습니다.');
}

type DeviceBackupInvoke=<R>(command:string,args:{body:Record<string,unknown>})=>Promise<R>;
/** The packaged app's own bridge (`device_backup_request`): its rejection keeps the bridge's words as an Error. */
export async function deviceBackupInvoke(body:Record<string,unknown>,invoke:DeviceBackupInvoke=tauriInvoke):Promise<{status:number;payload:unknown}>{
  let proxied:{status?:unknown;body?:unknown};
  try{proxied=await invoke<{status?:unknown;body?:unknown}>('device_backup_request',{body});}
  catch(error){throw new Error(deviceBackupErrorMessage(error,DEVICE_BACKUP_OUTCOME_UNKNOWN));}
  if(!proxied||typeof proxied.status!=='number')throw new Error('기기 백업 응답을 확인하지 못했습니다.');
  return {status:proxied.status,payload:proxied.body};
}

export async function deviceBackupRequest<T>(body:Record<string,unknown>):Promise<T>{
  let status:number,payload:unknown;
  if(isTauri()&&String(import.meta.env.DEV)!=='true'){
    ({status,payload}=await deviceBackupInvoke(body));
  }else{
    const response=await fetch(PATH,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    status=response.status;payload=await response.json().catch(()=>({}));
  }
  const value=(payload&&typeof payload==='object'?payload:{}) as {error?:unknown};
  if(status<200||status>=300)throw new Error(typeof value.error==='string'&&value.error?value.error:`기기 백업 요청에 실패했습니다. (${status})`);
  return payload as T;
}

/**
 * The panel's tabs (Contract 2, 2026-12-18): the 「기기·동기화」 hub opens 「이 컴퓨터를 새 컴퓨터로 옮기기」 on `return` and
 * 「쓰던 컴퓨터에서 옮겨오기」 on `restore`.
 */
export type DeviceBackupPanelTab='return'|'keys'|'github-sync'|'backup'|'transplant'|'restore';
type PanelTab=DeviceBackupPanelTab;
const TABS:readonly (readonly [PanelTab,string])[]=[['return','반납 점검'],['keys','인증키 파일'],['github-sync','GitHub 커밋 동기화'],['backup','암호화 백업·복원'],['transplant','이식'],['restore','새 기기 복원']];
/** The tab to open: a closed 「이식」 (its gate, src/deviceBackupGate.ts) or an unknown value opens the default 「반납 점검」. */
export function deviceBackupOpenTab(tab:DeviceBackupPanelTab|undefined):DeviceBackupPanelTab{
  if(!tab||!TABS.some(([key])=>key===tab))return 'return';
  return tab==='transplant'&&!DEVICE_TRANSPLANT_OPEN?'return':tab;
}

/**
 * `onOpenMemoryImport`: the App's 「프로젝트 추가 → 장기기억에서 가져오기」 (several memories at once), for 「새 기기 복원」.
 * `initialTab`: the tab shown first (default 「반납 점검」); a later different value switches to it. `onOpenGithubSignIn`: the
 * app's GitHub sign-in (앱 설정 → 계정 → 서비스 계정) for 「새 기기 복원」's GitHub step, when the host can open it.
 */
export default function DeviceBackupPanel({onOpenMemoryImport,initialTab,onOpenGithubSignIn}:{onOpenMemoryImport?:()=>void;initialTab?:DeviceBackupPanelTab;onOpenGithubSignIn?:()=>void}={}){
  const [tab,setTab]=useState<PanelTab>(()=>deviceBackupOpenTab(initialTab));
  const [cloudMode,setCloudMode]=useState<'backup'|'restore'>('backup');
  const shownInitial=useRef(initialTab);
  useEffect(()=>{if(shownInitial.current===initialTab)return;shownInitial.current=initialTab;setTab(deviceBackupOpenTab(initialTab));},[initialTab]);
  const [seat,setSeat]=useState<DeviceReturnSeat|null>(null);
  // C-8 (S4, 2026-12-12): the seat read belongs to the panel, not the 반납 점검 tab — a read still going when the person opens
  // 「인증키 파일」 used to be dropped with the unmounted tab, and the key file was named after no seat. One read at a time: the
  // key tab waits for the read 반납 점검 started (it opens first) and never starts a second one while it runs.
  const seatRead=useRef<Promise<DeviceReturnSeat>|null>(null);
  const readSeat=useCallback(()=>{
    const read=readReturnSeat();
    seatRead.current=read;
    void read.then(s=>{if(mounted.current&&seatRead.current===read)setSeat(s);});
    return read;
  },[]);
  const [exported,setExported]=useState<{backupId:string;text:string}|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const [preview,setPreview]=useState<PreviewItem[]|null>(null);
  const [exclude,setExclude]=useState<Set<string>>(new Set());
  const [wipOff,setWipOff]=useState<Set<string>>(new Set());
  const [plan,setPlan]=useState<Plan|null>(null);
  const [backupId,setBackupId]=useState<string|null>(null);
  const [status,setStatus]=useState<Status|null>(null);
  const [history,setHistory]=useState<Summary[]>([]);
  const [historyBefore,setHistoryBefore]=useState<string|null>(null);
  const historyPaged=useRef(false);
  const [retry,setRetry]=useState<Set<string>>(new Set());
  const [follow,setFollow]=useState(0);
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  // The status loop stopped on a failed read (the run may still be going): 「다시 확인」 follows it again.
  const [statusLost,setStatusLost]=useState(false);
  const statusLostRef=useRef(false);
  const markStatusLost=useCallback((lost:boolean)=>{statusLostRef.current=lost;setStatusLost(lost);},[]);
  const mounted=useRef(true);
  // StrictMode runs this cleanup once in dev and sets up again: the setup must turn it back on.
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  const act=useCallback(async(label:string,work:()=>Promise<void>)=>{
    setBusy(label);setError(null);
    try{await work();}catch(e){if(mounted.current)setError(deviceBackupErrorMessage(e,'기기 백업 요청에 실패했습니다.'));}
    finally{if(mounted.current)setBusy(null);}
  },[]);
  const loadHistory=useCallback(async()=>{
    const r=await deviceBackupRequest<{backups:Summary[];nextBefore?:string|null;running:string|null}>({op:'list'});
    if(!mounted.current)return;
    setHistory(current=>historyPaged.current
      ? [...r.backups,...current.filter(item=>!r.backups.some(fresh=>fresh.backupId===item.backupId))]
      : r.backups);
    if(!historyPaged.current)setHistoryBefore(r.nextBefore??null);
    // After a failed status read the loop has stopped and a set backupId alone would not restart it: follow again — the run
    // still going, or the followed one, whose last status may still say 「진행 중」. Otherwise pick up a run only when
    // nothing is followed yet.
    if(statusLostRef.current){markStatusLost(false);if(r.running)setBackupId(r.running);setFollow(n=>n+1);return;}
    if(r.running)setBackupId(current=>current??r.running);
  },[markStatusLost]);
  const loadOlderHistory=()=>act('이전 백업을 읽는 중',async()=>{
    if(!historyBefore)return;
    const r=await deviceBackupRequest<{backups:Summary[];nextBefore:string|null}>({op:'list',before:historyBefore});
    if(!mounted.current)return;
    historyPaged.current=true;
    setHistory(current=>[...current,...r.backups.filter(item=>!current.some(existing=>existing.backupId===item.backupId))]);
    setHistoryBefore(r.nextBefore);
  });
  const refresh=useCallback(()=>act('미리보기 확인 중',async()=>{
    // The backup list first (it is quick): a run still going is followed again even when the slow preview then fails.
    await loadHistory();
    const r=await deviceBackupRequest<{preview:{items:PreviewItem[]}}>({op:'preview'});
    if(!mounted.current)return;
    setPreview(r.preview.items);setPlan(null);
  }),[act,loadHistory]);
  // The scan reads every registered project: only when the backup tab is first shown.
  const scanned=useRef(false);
  useEffect(()=>{if(tab!=='backup'||scanned.current)return;scanned.current=true;void refresh();},[tab,refresh]);

  // The file the new device's 「이식」 tab imports (src/deviceTransplantRoutes.ts `export`).
  const exportBackup=(id:string)=>act('내보내는 중',async()=>{
    setNotice(null);
    let r:{fileName:string;text:string};
    try{r=await deviceTransplantRequest<{fileName:string;text:string}>({op:'export',backupId:id});}
    catch(e){throw new Error(deviceBackupExportErrorMessage(e));}
    if(isTauri()){
      const {save}=await import('@tauri-apps/plugin-dialog');
      const path=await save({defaultPath:r.fileName,filters:[{name:'JSON',extensions:['json']}]});
      if(!path)return;
      const {writeTextFile}=await import('@tauri-apps/plugin-fs');
      await writeTextFile(path,r.text);
      if(mounted.current)setNotice('백업 기록을 파일로 저장했습니다. 새 기기의 「이식」에서 이 파일을 가져오세요.');
      return;
    }
    if(!fileDownloadsWork()){if(mounted.current)setExported({backupId:id,text:r.text});return;}
    const url=URL.createObjectURL(new Blob([r.text],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download=r.fileName;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    if(mounted.current)setNotice('백업 기록 파일을 내려받았습니다. 새 기기의 「이식」에서 이 파일을 가져오세요.');
  });

  // Follow a running backup; stop when it finishes or the panel closes.
  useEffect(()=>{
    if(!backupId||tab!=='backup')return;
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    const tick=async()=>{
      try{
        const next=await deviceBackupRequest<Status>({op:'status',backupId});
        if(stopped||!mounted.current)return;
        markStatusLost(false);setStatus(next);
        if(next.running){timer=setTimeout(tick,2000);return;}
        await loadHistory();
      }catch(e){if(!stopped&&mounted.current){markStatusLost(true);setError(deviceBackupErrorMessage(e,'백업 상태를 확인하지 못했습니다.'));}}
    };
    void tick();
    return ()=>{stopped=true;if(timer)clearTimeout(timer);};
  },[backupId,follow,loadHistory,markStatusLost,tab]);

  const makePlan=()=>act('계획 만드는 중',async()=>{
    const r=await deviceBackupRequest<Plan>({op:'plan',exclude:[...exclude],wipOff:[...wipOff]});
    if(mounted.current)setPlan(r);
  });
  const start=(resume?:{backupId:string;retry:string[]})=>act('백업 시작하는 중',async()=>{
    // A resume needs a fresh plan with the same hash (the same projects and choices as the first run).
    const current=resume?await deviceBackupRequest<Plan>({op:'plan',exclude:[...exclude],wipOff:[...wipOff]}):plan;
    if(!current)throw new Error('먼저 백업 계획을 확인하세요.');
    const r=await deviceBackupRequest<{backupId:string}>({op:'run',planId:current.planId,planHash:current.planHash,
      ...(resume?{backupId:resume.backupId,retryUnknownItemKeys:resume.retry}:{})});
    if(!mounted.current)return;
    setPlan(null);setRetry(new Set());setStatus(null);setBackupId(r.backupId);setFollow(n=>n+1);
  });

  const toggle=(set:Set<string>,key:string,update:(next:Set<string>)=>void)=>{const next=new Set(set);if(next.has(key))next.delete(key);else next.add(key);update(next);setPlan(null);};
  const manifest=status?.manifest??null;
  const unknownItems=manifest?.items.filter(i=>i.result.status==='unknown')??[];
  const running=!!status?.running;

  return (
    <section className="flex flex-col gap-4 text-sm text-[var(--text-primary)]" data-testid="device-backup-panel" aria-label="기기 백업·이식">
      <header className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">기기 백업·이식</h2>
        <p className="text-[var(--text-muted)]">
          GitHub 백업은 프로젝트의 브랜치와 작업 중 변경을 암호화합니다. 새 컴퓨터에서 백업 파일과 비밀번호로 각 시점의 상태를 가져올 수 있습니다.
          숨은 Git ref를 쓰는 기존 방식은 지금은 로컬 저장소 원격만 올립니다. 그 방식은 공개 저장소에는 원격에 아직 없는 브랜치도 올리지 않습니다.
        </p>
      </header>

      <div role="tablist" aria-label="기기 백업·이식" className="flex flex-wrap gap-2">
        {TABS.map(([key,label])=>{
          const closed=key==='transplant'&&!DEVICE_TRANSPLANT_OPEN;
          return <button key={key} type="button" role="tab" aria-selected={tab===key} className={tab===key?primary:button} disabled={closed}
            aria-describedby={closed?'device-transplant-closed':undefined} onClick={()=>setTab(key)} data-testid={`device-backup-tab-${key}`}>{label}</button>;
        })}
      </div>
      {!DEVICE_TRANSPLANT_OPEN&&<p id="device-transplant-closed" className="text-[var(--text-muted)]" data-testid="device-transplant-closed">{DEVICE_TRANSPLANT_CLOSED_TEXT}</p>}

      {tab==='transplant'&&DEVICE_TRANSPLANT_OPEN&&<DeviceTransplantSection/>}
      {tab==='return'&&<DeviceReturnCheckSection request={deviceBackupRequest} readSeat={readSeat} onOpenKeys={()=>setTab('keys')}/>}
      {tab==='keys'&&<DeviceKeyBackupSection seat={seat} onNeedSeat={()=>{if(!seatRead.current)void readSeat();}}/>}
      {tab==='restore'&&<>
        <DeviceCloudBackupSection mode="restore" onOpenGithubSignIn={onOpenGithubSignIn} request={deviceBackupRequest} describeReason={reason}/>
        <DeviceRestoreSection onOpenMemoryImport={onOpenMemoryImport} onOpenKeys={()=>setTab('keys')} onOpenTransplant={()=>setTab('transplant')} onOpenGithubSignIn={onOpenGithubSignIn}/>
      </>}

      {tab==='github-sync'&&<DeviceGithubSyncSection request={deviceBackupRequest} onOpenGithubSignIn={onOpenGithubSignIn}/>}
      {tab==='backup'&&<>
      <div className="flex flex-wrap gap-2" aria-label="암호화 백업 또는 복원">
        <button type="button" aria-pressed={cloudMode==='backup'} className={cloudMode==='backup'?primary:button} onClick={()=>setCloudMode('backup')}>백업하기</button>
        <button type="button" aria-pressed={cloudMode==='restore'} className={cloudMode==='restore'?primary:button} onClick={()=>setCloudMode('restore')}>복원하기</button>
      </div>
      <DeviceCloudBackupSection key={cloudMode} mode={cloudMode} onOpenGithubSignIn={onOpenGithubSignIn} request={deviceBackupRequest} describeReason={reason}/>
      <h3 className="font-semibold">로컬 원격 저장소 백업</h3>
      <p className="text-[var(--text-muted)]">백업할 때마다 이 기기의 날짜와 시각을 기록합니다. 같은 저장소에 이미 있는 데이터는 재사용하고 바뀐 내용만 추가합니다.</p>
      {error&&<p role="alert" className="rounded-xl border border-[var(--danger)] px-3 py-2 text-[var(--danger)]">{error}</p>}
      {busy&&<p aria-live="polite" className="text-[var(--text-muted)]">{busy}…</p>}
      {notice&&<p role="status" className="text-[var(--ok)]">{notice}</p>}

      {/* 「다시 확인」 stays reachable when the status read failed mid-run: the last status still says 「진행 중」. */}
      {(!running||statusLost)&&<div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!!busy} onClick={()=>void refresh()} data-testid="device-backup-refresh">다시 확인</button>
        {!running&&<button type="button" className={button} disabled={!!busy||!preview?.length} onClick={()=>void makePlan()} data-testid="device-backup-plan">백업 계획 보기</button>}
      </div>}

      {history.length>0&&(
        <details className="rounded-xl border border-[var(--line)] px-3 py-2">
          <summary className="min-h-11 cursor-pointer py-2">지난 백업</summary>
          <ul className="flex flex-col gap-1">
            {history.map(h=>(
              <li key={h.backupId} className="flex flex-wrap items-center gap-2">
                <button type="button" className="min-h-11 text-left underline-offset-2 hover:underline" onClick={()=>{setStatus(null);setRetry(new Set());setBackupId(h.backupId);setFollow(n=>n+1);}}>
                  기기 {h.seat} · {new Date(h.createdAt).toLocaleString()} · {h.interrupted?'멈춤 — 이어서 실행 가능':STATUS_LABELS[h.status]??h.status} · 백업됨 {h.counts.pushed??0} / {h.itemCount}
                </button>
              </li>
            ))}
          </ul>
          {historyBefore&&<button type="button" className={button} disabled={!!busy} onClick={()=>void loadOlderHistory()}>이전 백업 더 보기</button>}
        </details>
      )}

      {preview&&!plan&&!running&&(
        <ul className="flex flex-col gap-2" data-testid="device-backup-preview">
          {preview.length===0&&<li className="text-[var(--text-muted)]">폴더가 있는 등록 프로젝트가 없습니다.</li>}
          {preview.map(item=>{
            const dirty=item.worktrees.filter(w=>w.dirty).length;
            return (
              <li key={item.itemKey} className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" checked={!exclude.has(item.itemKey)} onChange={()=>toggle(exclude,item.itemKey,setExclude)} disabled={!!busy}/>
                    <span className="font-medium">{item.name}</span>
                  </label>
                  <label className="flex min-h-11 items-center gap-2 text-[var(--text-muted)]">
                    <input type="checkbox" checked={!wipOff.has(item.itemKey)&&!item.wipBlocked} onChange={()=>toggle(wipOff,item.itemKey,setWipOff)} disabled={!!busy||!!item.wipBlocked||exclude.has(item.itemKey)}/>
                    작업 중 변경 포함
                  </label>
                </div>
                <p className="text-[var(--text-muted)]">
                  {item.state!=='ok'?reason(({missing:'FOLDER_MISSING','not-git':'NOT_GIT',nested:'NESTED_FOLDER',duplicate:'DUPLICATE'} as Record<string,string>)[item.state]??'SCAN_FAILED')
                    :`원격 ${item.remote?.kind==='github'?'GitHub':item.remote?.kind==='file'?'로컬 저장소':'없음'} · 브랜치 ${item.branches.length}개 · 워크트리 ${item.worktrees.length}개${dirty?` (변경 있음 ${dirty})`:''}`}
                  {item.busy?' · 다른 작업이 쓰는 중':''}
                  {item.lfs?' · Git LFS':''}{item.submodules.length?` · 서브모듈 ${item.submodules.length}개`:''}
                </p>
                {item.ignoredSecretNames.length>0&&<p className="text-[var(--warn)]">올리지 않는 비밀 파일: {item.ignoredSecretNames.join(', ')}</p>}
                {item.authorWarning&&<p className="text-[var(--warn)]">{AUTHOR_WARNINGS[item.authorWarning]} 새 기기에서 GitHub 계정과 이어지는 주소로 맞추세요.</p>}
              </li>
            );
          })}
        </ul>
      )}

      {plan&&!running&&<DeviceBackupPlanView plan={plan} busy={!!busy}
        onStart={()=>void start()} onClose={()=>setPlan(null)}/>}

      {(running||manifest||status?.failure)&&(
        <div className="flex flex-col gap-2" data-testid="device-backup-status">
          <p className="font-medium">
            {running?'백업하는 중입니다. 이 화면을 닫아도 계속됩니다.':manifest?STATUS_LABELS[manifest.status]??manifest.status:'백업을 시작하지 못했습니다.'}
            {status?.interrupted?' — 앱이 꺼져 멈췄습니다. 같은 계획으로 이어서 실행할 수 있습니다.':''}
          </p>
          {manifest&&<p className="text-[var(--text-muted)]">기기 {manifest.seat} · {new Date(manifest.createdAt).toLocaleString()}</p>}
          {status?.failure&&<p className="text-[var(--danger)]">{status.failure.message}</p>}
          {manifest&&<ul className="flex flex-col gap-1">
            {manifest.items.map(item=>(
              <li key={item.itemKey} className="flex flex-col">
                <span><span className="font-medium">{item.name}</span> {running&&item.result.code==='PUSH_IN_FLIGHT'
                    ?<span className="text-[var(--text-muted)]">보내는 중</span>
                    :<><span className={resultTone(item.result.status)}>{RESULT_LABELS[item.result.status]}</span>
                      {item.result.code?<span className="text-[var(--text-muted)]"> — {reason(item.result.code)}</span>:null}</>}
                  {item.result.status==='pushed'&&item.wip.skipped?<span className="text-[var(--text-muted)]"> · {reason(item.wip.skipped)}</span>:null}
                  {item.result.status==='pushed'&&item.publicWithheld?<span className="text-[var(--warn)]"> · 공개 저장소라 원격에 아직 없는 브랜치 {item.publicWithheld}개는 올리지 않음</span>:null}</span>
                {item.blockedFiles.length>0&&<span className="text-[var(--warn)]">막은 파일: {item.blockedFiles.map(f=>`${f.path} (${f.reason})`).join(', ')}</span>}
                {item.result.status==='unknown'&&!running&&(
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" checked={retry.has(item.itemKey)} onChange={()=>{const next=new Set(retry);if(next.has(item.itemKey))next.delete(item.itemKey);else next.add(item.itemKey);setRetry(next);}}/>
                    확인했습니다. 같은 내용으로 다시 보냅니다
                  </label>
                )}
              </li>
            ))}
          </ul>}
          {manifest&&!running&&(status?.interrupted||retry.size>0)&&(
            <button type="button" className={button} disabled={!!busy} onClick={()=>void start({backupId:manifest.backupId,retry:[...retry].filter(k=>unknownItems.some(i=>i.itemKey===k))})} data-testid="device-backup-resume">
              {retry.size?(status?.interrupted?'고른 항목을 다시 보내고 이어서 실행':'고른 항목만 다시 보내기'):'이어서 실행'}
            </button>
          )}
          {manifest&&manifest.checklist.length>0&&!running&&(
            <div className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2">
              <p className="font-medium">새 기기에서 직접 할 일</p>
              <ul className="list-disc pl-5 text-[var(--text-muted)]">{manifest.checklist.map(line=><li key={line}>{line}</li>)}</ul>
            </div>
          )}
          {/* Only a finished backup the new device can read: never one that sent only local remotes (integration review F1). */}
          {manifest&&!running&&manifest.status!=='running'&&deviceBackupExportable(manifest.items)&&(
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={button} disabled={!!busy} onClick={()=>void exportBackup(manifest.backupId)} data-testid="device-backup-export">내보내기</button>
                <span className="text-[var(--text-muted)]">새 기기의 「이식」에서 가져올 백업 기록 파일을 저장합니다.</span>
              </div>
              {exported?.backupId===manifest.backupId&&(
                <div className="flex w-full flex-col gap-2">
                  <p className="text-[var(--text-muted)]">이 화면에서는 파일로 저장할 수 없어 내용을 그대로 보여 줍니다. 복사해서 새 기기로 옮기세요.</p>
                  <textarea readOnly rows={4} className="rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 font-mono text-base" aria-label="내보낸 백업 기록" value={exported.text} onFocus={e=>e.currentTarget.select()}/>
                  <button type="button" className={button} onClick={()=>setExported(null)}>닫기</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      </>}
    </section>
  );
}
