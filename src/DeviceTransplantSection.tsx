import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import {isTauri} from './lib/env';
import type {DeviceTransplantImportSummary,DeviceTransplantPlanItem,DeviceTransplantPreviewItem,DeviceTransplantVerifyItem} from './deviceTransplantRoutes';
import type {DeviceTransplantRootPair,DeviceTransplantTargetRoot} from './deviceTransplantPathMap';
import type {DeviceTransplantChecklistEntry} from './deviceTransplantChecklist';
import type {DeviceTransplantRecord,DeviceTransplantSummary} from './deviceTransplantReceipts';
import {
  DEVICE_TRANSPLANT_CODE_TEXT,DEVICE_TRANSPLANT_FILE_MAX_BYTES,DEVICE_TRANSPLANT_FOLDER_TEXT,DEVICE_TRANSPLANT_ITEM_STATUS_TEXT,
  DEVICE_TRANSPLANT_MEMORY_TEXT,DEVICE_TRANSPLANT_MODE_TEXT,DEVICE_TRANSPLANT_PORT_TEXT,DEVICE_TRANSPLANT_STATUS_TEXT,DEVICE_TRANSPLANT_VERIFY_TEXT,
} from './deviceTransplantText';

/**
 * 「기기 백업·이식 → 이식」 (src/deviceTransplantRoutes.ts). Rendered only inside DeviceBackupPanel, which is loaded lazily.
 *
 * Import the backup file exported on the old device → preview (the person confirms each root pairing, ticks projects, may
 * pick another folder) → plan (its hash is what 「이 계획으로 이식 시작」 confirms) → run → receipts and the checklist →
 * 「다시 확인」 (read-only). Nothing here deletes, overwrites, pushes or runs a tester. The packaged app reaches the route
 * through its own Tauri command `device_transplant_request` (an imported backup file can be megabytes, past the generic
 * management bridge's limits); `tauri dev` and the browser use the same-origin proxy.
 */
const PATH='/api/device-transplant';
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm text-[var(--text-on-accent)] disabled:opacity-50';
const field='min-h-11 rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 text-base';
const SKIP='__skip';

type Preview={backup:DeviceTransplantImportSummary;roots:DeviceTransplantRootPair[];targetRoots:DeviceTransplantTargetRoot[];
  crossOs:boolean;sourcePlatform:string;targetPlatform:string;items:DeviceTransplantPreviewItem[]};
type Plan={planId:string;planHash:string;backupId:string;expiresAt:string;items:DeviceTransplantPlanItem[];checklist:DeviceTransplantChecklistEntry[]};
type Status={record:DeviceTransplantRecord|null;running:boolean;interrupted:boolean;resumable?:boolean;failure:{code:string;message:string}|null;checklist:DeviceTransplantChecklistEntry[]};
type Verify={transplantId:string;checkedAt:string;ok:boolean;items:DeviceTransplantVerifyItem[]};
type ListEntry=DeviceTransplantSummary&{interrupted:boolean};

export const transplantCodeText=(code:string|null)=>code?DEVICE_TRANSPLANT_CODE_TEXT[code]??code:'';
const PLATFORM_TEXT:Record<string,string>={darwin:'Mac',win32:'Windows',linux:'Linux'};
const platformText=(p:string)=>PLATFORM_TEXT[p]??p;
const itemTone=(status:string)=>status==='done'?'text-[var(--ok)]':status==='failed'?'text-[var(--danger)]':status==='unknown'||status==='partial'?'text-[var(--warn)]':'text-[var(--text-muted)]';
/** Why a moved (or partly moved) project has no project entry yet, and what to do. */
export const notRegisteredText=(item:{code:string|null;head:{code:string|null}|null})=>
  item.code==='CHECKOUT_MISSING'||item.head?.code==='CHECKOUT_FAILED'?DEVICE_TRANSPLANT_PORT_TEXT.notOpened:DEVICE_TRANSPLANT_PORT_TEXT.pending;
const warningTone=(severity:string)=>severity==='blocked'?'text-[var(--danger)]':severity==='caution'?'text-[var(--warn)]':'text-[var(--text-muted)]';

/** What the packaged app's bridge hands back when it cannot tell whether the route ran: never «safe to press again». */
export const DEVICE_TRANSPLANT_OUTCOME_UNKNOWN='기기 이식 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「기록 다시 읽기」로 상태를 확인하세요.';

/**
 * The words to show for a failed request. The bridge `device_transplant_request` answers like the backup tab's: Tauri's
 * `invoke` rejects with the command's `Err` string (「보내지 못했습니다」 or 「결과를 확인하지 못했습니다」), not an Error, so a plain
 * `e instanceof Error` check would hide the one distinction that says whether pressing again is safe.
 */
export function deviceTransplantErrorMessage(error:unknown,fallback:string):string{
  if(error instanceof Error&&error.message.trim())return error.message;
  if(typeof error==='string'&&error.trim())return error;
  return fallback;
}

/**
 * The packaged bridge rejected: nothing was sent, or the outcome is unknown. Its words are the 「이식」 tab's (src-tauri/src/lib.rs
 * `device_transplant_failure_message`, which names 「기록 다시 읽기」). A caller elsewhere that sends a read-only op — the backup
 * tab's 「내보내기」 — tells this apart and says its own words instead (integration review F2).
 */
export class DeviceTransplantBridgeError extends Error {constructor(message:string){super(message);this.name='DeviceTransplantBridgeError';}}

type DeviceTransplantInvoke=<R>(command:string,args:{body:Record<string,unknown>})=>Promise<R>;
/** The packaged app's own bridge (`device_transplant_request`): its rejection keeps the bridge's words as an Error. */
export async function deviceTransplantInvoke(body:Record<string,unknown>,invoke:DeviceTransplantInvoke=tauriInvoke):Promise<{status:number;payload:unknown}>{
  let proxied:{status?:unknown;body?:unknown};
  try{proxied=await invoke<{status?:unknown;body?:unknown}>('device_transplant_request',{body});}
  catch(error){throw new DeviceTransplantBridgeError(deviceTransplantErrorMessage(error,DEVICE_TRANSPLANT_OUTCOME_UNKNOWN));}
  if(!proxied||typeof proxied.status!=='number')throw new Error('기기 이식 응답을 확인하지 못했습니다.');
  return {status:proxied.status,payload:proxied.body};
}

export async function deviceTransplantRequest<T>(body:Record<string,unknown>):Promise<T>{
  let status:number,payload:unknown;
  if(isTauri()&&String(import.meta.env.DEV)!=='true'){
    ({status,payload}=await deviceTransplantInvoke(body));
  }else{
    const response=await fetch(PATH,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    status=response.status;payload=await response.json().catch(()=>({}));
  }
  const value=(payload&&typeof payload==='object'?payload:{}) as {error?:unknown};
  if(status<200||status>=300)throw new Error(typeof value.error==='string'&&value.error?value.error:`기기 이식 요청에 실패했습니다. (${status})`);
  return payload as T;
}

function Checklist({entries}:{entries:DeviceTransplantChecklistEntry[]}){
  if(!entries.length)return null;
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2" data-testid="device-transplant-checklist">
      <p className="font-medium">이 기기에서 직접 할 일</p>
      <ul className="flex flex-col gap-1">
        {entries.map(entry=>(
          <li key={entry.id} className={entry.state==='done'?'text-[var(--text-muted)]':''}>
            {entry.project?<span className="font-medium">{entry.project} · </span>:null}{entry.title}{entry.state==='done'?' (됨)':''}
            {entry.command&&<code className="mt-1 block break-all rounded-lg border border-[var(--line)] px-2 py-1 font-mono text-xs">{entry.command}</code>}
            {entry.cwd&&<span className="block break-all text-xs text-[var(--text-muted)]">폴더: {entry.cwd}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function DeviceTransplantSection(){
  const [imports,setImports]=useState<DeviceTransplantImportSummary[]>([]);
  const [history,setHistory]=useState<ListEntry[]>([]);
  const [backupId,setBackupId]=useState<string|null>(null);
  const [preview,setPreview]=useState<Preview|null>(null);
  const [rootChoices,setRootChoices]=useState<Record<string,string|null>>({});
  const [overrides,setOverrides]=useState<Record<string,{targetRootId:string;relPath:string}>>({});
  const [drafts,setDrafts]=useState<Record<string,{targetRootId:string;relPath:string}>>({});
  const [picked,setPicked]=useState<Record<string,boolean>>({});
  const [plan,setPlan]=useState<Plan|null>(null);
  const [resumeId,setResumeId]=useState<string|null>(null);
  const [transplantId,setTransplantId]=useState<string|null>(null);
  const [status,setStatus]=useState<Status|null>(null);
  const [verify,setVerify]=useState<Verify|null>(null);
  const [follow,setFollow]=useState(0);
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const mounted=useRef(true);
  // StrictMode runs this cleanup once in dev and sets up again: the setup must turn it back on.
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  const act=useCallback(async(label:string,work:()=>Promise<void>)=>{
    setBusy(label);setError(null);
    try{await work();}catch(e){if(mounted.current)setError(deviceTransplantErrorMessage(e,'기기 이식 요청에 실패했습니다.'));}
    finally{if(mounted.current)setBusy(null);}
  },[]);
  const loadList=useCallback(async()=>{
    const r=await deviceTransplantRequest<{transplants:ListEntry[];running:string|null;imports:DeviceTransplantImportSummary[]}>({op:'list'});
    if(!mounted.current)return;
    setHistory(r.transplants);setImports(r.imports);if(r.running)setTransplantId(current=>current??r.running);
  },[]);
  useEffect(()=>{void act('기록 확인 중',loadList);},[act,loadList]);

  const loadPreview=useCallback(async(id:string,choices:Record<string,string|null>,changed:Record<string,{targetRootId:string;relPath:string}>)=>{
    const r=await deviceTransplantRequest<Preview>({op:'preview',backupId:id,rootChoices:choices,overrides:changed});
    if(!mounted.current)return;
    setPreview(r);setPlan(null);
  },[]);
  const openBackup=(id:string)=>act('미리보기 확인 중',async()=>{
    setBackupId(id);setRootChoices({});setOverrides({});setDrafts({});setPicked({});setResumeId(null);setVerify(null);
    await loadPreview(id,{},{});
  });
  const importFile=(file:File)=>act('백업 기록 가져오는 중',async()=>{
    if(file.size>DEVICE_TRANSPLANT_FILE_MAX_BYTES)throw new Error('백업 기록 파일이 너무 큽니다.');
    const r=await deviceTransplantRequest<{imported:DeviceTransplantImportSummary;saved:boolean}>({op:'import',text:await file.text()});
    if(!mounted.current)return;
    setBackupId(r.imported.backupId);setRootChoices({});setOverrides({});setDrafts({});setPicked({});setResumeId(null);setVerify(null);
    await loadPreview(r.imported.backupId,{},{});
    await loadList();
  });
  const chooseRoot=(sourceRootKey:string,value:string)=>{
    if(!backupId)return;
    const next={...rootChoices};
    if(value==='')delete next[sourceRootKey];else next[sourceRootKey]=value===SKIP?null:value;
    setRootChoices(next);
    void act('미리보기 확인 중',()=>loadPreview(backupId,next,overrides));
  };
  const applyOverride=(itemKey:string,value:{targetRootId:string;relPath:string}|null)=>{
    if(!backupId)return;
    const next={...overrides};
    if(value)next[itemKey]=value;else delete next[itemKey];
    setOverrides(next);
    void act('미리보기 확인 중',()=>loadPreview(backupId,rootChoices,next));
  };
  const included=useCallback((item:DeviceTransplantPreviewItem)=>item.selectable&&(picked[item.itemKey]??item.defaultInclude),[picked]);
  const includeKeys=useMemo(()=>preview?preview.items.filter(included).map(i=>i.itemKey):[],[preview,included]);

  const makePlan=()=>act('계획 만드는 중',async()=>{
    if(!backupId)throw new Error('먼저 백업 기록을 고르세요.');
    const r=await deviceTransplantRequest<Plan>({op:'plan',backupId,rootChoices,overrides,include:includeKeys});
    if(mounted.current)setPlan(r);
  });
  const start=()=>act('이식 시작하는 중',async()=>{
    if(!plan)throw new Error('먼저 이식 계획을 확인하세요.');
    const r=await deviceTransplantRequest<{transplantId:string}>({op:'run',planId:plan.planId,planHash:plan.planHash,...(resumeId?{transplantId:resumeId}:{})});
    if(!mounted.current)return;
    // The preview described the folders before this run; it is stale the moment the run starts.
    setPlan(null);setPreview(null);setResumeId(null);setStatus(null);setVerify(null);setTransplantId(r.transplantId);setFollow(n=>n+1);
  });
  // Resume: the same backup's preview again, the unfinished projects ticked; the person confirms a new plan.
  const prepareResume=(record:DeviceTransplantRecord)=>act('미리보기 확인 중',async()=>{
    const same=backupId===record.backupId;
    const choices=same?rootChoices:{},changed=same?overrides:{};
    if(!same){setBackupId(record.backupId);setRootChoices({});setOverrides({});setDrafts({});}
    // Not done, or done but not registered yet (an app quit during steps 4–5): the engine skips a done item without git.
    const unfinished=Object.fromEntries(record.items.filter(i=>i.status!=='done'||!i.registration).map(i=>[i.itemKey,true] as const));
    setPicked(unfinished);
    await loadPreview(record.backupId,choices,changed);
    if(mounted.current)setResumeId(record.transplantId);
  });
  const reload=()=>act('기록 확인 중',async()=>{
    await loadList();
    if(mounted.current)setFollow(n=>n+1);
  });
  const recheck=(id:string)=>act('다시 확인하는 중',async()=>{
    const r=await deviceTransplantRequest<Verify>({op:'verify',transplantId:id});
    if(mounted.current)setVerify(r);
  });

  // Follow a running transplant; stop when it finishes or the panel closes.
  useEffect(()=>{
    if(!transplantId)return;
    let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
    const tick=async()=>{
      try{
        const next=await deviceTransplantRequest<Status>({op:'status',transplantId});
        if(stopped||!mounted.current)return;
        setStatus(next);
        if(next.running){timer=setTimeout(tick,2000);return;}
        await loadList();
      }catch(e){if(!stopped&&mounted.current)setError(deviceTransplantErrorMessage(e,'이식 상태를 확인하지 못했습니다.'));}
    };
    void tick();
    return ()=>{stopped=true;if(timer)clearTimeout(timer);};
  },[transplantId,follow,loadList]);

  const record=status?.record??null;
  const running=!!status?.running;
  const planned=plan?plan.items.filter(i=>i.action==='transplant').length:0;
  const resumable=!!record&&!running&&(status?.resumable??(status?.interrupted||record.items.some(i=>i.status==='unknown')));

  return (
    <div className="flex flex-col gap-4" data-testid="device-transplant-section">
      <p className="text-[var(--text-muted)]">
        옛 기기에서 내보낸 백업 기록 파일로 이 기기에 프로젝트를 옮깁니다. 빈 폴더나 새 폴더에만 받고, 내용이 있는 폴더는 덮어쓰지 않습니다.
        이미 있는 같은 저장소는 현재 브랜치와 작업 파일을 그대로 두고 브랜치만 더합니다. 커밋하지 않은 작업은 따로 브랜치로만 받아 두고 적용하지 않습니다.
      </p>

      {error&&<p role="alert" className="rounded-xl border border-[var(--danger)] px-3 py-2 text-[var(--danger)]">{error}</p>}
      {busy&&<p aria-live="polite" className="text-[var(--text-muted)]">{busy}…</p>}

      {/* 「기록 다시 읽기」 stays reachable while a run shows: after a request whose outcome is unknown, or a failed status read, it
          reads the list and follows the transplant again (read-only — it never sends a run). */}
      <div className="flex flex-wrap gap-2">
        {!running&&<button type="button" className={button} disabled={!!busy} onClick={()=>fileInput.current?.click()} data-testid="device-transplant-import">백업 기록 파일 가져오기</button>}
        {!running&&imports.length>0&&(
          <select className={field} aria-label="가져온 백업 기록" value={backupId??''} disabled={!!busy} onChange={e=>{if(e.target.value)void openBackup(e.target.value);}} data-testid="device-transplant-imports">
            <option value="">가져온 백업 기록 {imports.length}개</option>
            {imports.map(i=><option key={i.backupId} value={i.backupId}>{i.seat} · {platformText(i.platform)} · {new Date(i.createdAt).toLocaleString()} · 프로젝트 {i.pushedCount}/{i.itemCount}</option>)}
          </select>
        )}
        <button type="button" className={button} disabled={!!busy} onClick={()=>void reload()} data-testid="device-transplant-reload">기록 다시 읽기</button>
      </div>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void importFile(file);}}/>

      {preview&&!plan&&!running&&(
        <div className="flex flex-col gap-3" data-testid="device-transplant-preview">
          <p>옛 기기 {preview.backup.seat} ({platformText(preview.sourcePlatform)}) · {new Date(preview.backup.createdAt).toLocaleString()}에 백업 · 프로젝트 {preview.backup.itemCount}개</p>
          {preview.crossOs&&<p className="text-[var(--warn)]">주의: {platformText(preview.sourcePlatform)}에서 {platformText(preview.targetPlatform)}(으)로 옮깁니다. 실행 명령은 옮기지 않고, 파일 이름이 이 기기에서 쓸 수 없는지 확인합니다.</p>}

          {preview.roots.length>0&&(
            <div className="flex flex-col gap-2 rounded-xl border border-[var(--line)] px-3 py-2">
              <p className="font-medium">루트 폴더 짝짓기</p>
              {preview.targetRoots.length===0&&<p className="text-[var(--warn)]">이 기기에 등록한 루트 폴더가 없습니다. 먼저 루트 폴더를 등록하세요.</p>}
              {preview.roots.map(pair=>{
                const chosen=Object.prototype.hasOwnProperty.call(rootChoices,pair.sourceRootKey)?rootChoices[pair.sourceRootKey]:undefined;
                const value=chosen===null?SKIP:chosen??pair.targetRootId??'';
                return (
                  <div key={pair.sourceRootKey} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{pair.sourceName}</span>
                    <span className="text-[var(--text-muted)]">→</span>
                    <select className={field} aria-label={`${pair.sourceName}를 받을 루트 폴더`} value={value} disabled={!!busy} onChange={e=>chooseRoot(pair.sourceRootKey,e.target.value)}>
                      <option value="">고르지 않음</option>
                      {preview.targetRoots.map(r=><option key={r.id} value={r.id}>{r.name} ({r.path})</option>)}
                      <option value={SKIP}>이 루트는 옮기지 않음</option>
                    </select>
                    {pair.state==='suggested'&&<button type="button" className={button} disabled={!!busy} onClick={()=>chooseRoot(pair.sourceRootKey,pair.targetRootId!)}>맞습니다</button>}
                    {pair.state==='suggested'&&<span className="text-[var(--warn)]">이름이 같은 루트입니다. 맞는지 확인하세요.</span>}
                    {pair.state==='unmatched'&&<span className="text-[var(--warn)]">짝지을 루트를 고르세요.</span>}
                  </div>
                );
              })}
            </div>
          )}

          <ul className="flex flex-col gap-2">
            {preview.items.map(item=>{
              const draft=drafts[item.itemKey]??overrides[item.itemKey]??{targetRootId:item.targetRootId??preview.targetRoots[0]?.id??'',relPath:item.relPath??''};
              return (
                <li key={item.itemKey} className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2">
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="checkbox" checked={included(item)} disabled={!!busy||!item.selectable} onChange={()=>{setPicked({...picked,[item.itemKey]:!included(item)});setPlan(null);}}/>
                    <span className="font-medium">{item.name}</span>
                    {item.mapStatus==='caution'&&item.selectable&&<span className="text-[var(--warn)]">주의</span>}
                  </label>
                  <p className="break-all text-[var(--text-muted)]">{item.folderPath??'폴더를 아직 정하지 못했습니다.'}</p>
                  <p className="text-[var(--text-muted)]">
                    {item.reason?transplantCodeText(item.reason):DEVICE_TRANSPLANT_FOLDER_TEXT[item.folderState]??item.folderState}
                    {` · 브랜치 ${item.branches}개`}{item.wipBranches?` · 커밋 안 한 작업 ${item.wipBranches}개(브랜치로만 받음)`:''}
                    {item.linkedWorktrees?` · 워크트리 ${item.linkedWorktrees}개(직접 다시 만들기)`:''}{item.hasMemory?' · 장기기억 있음':''}
                  </p>
                  {item.warnings.map(w=>(
                    <p key={w.code} className={warningTone(w.severity)}>
                      {w.severity==='caution'?'주의: ':''}{w.message}{w.count?` (${w.count}개)`:''}{w.samples?.length?` — ${w.samples.join(', ')}`:''}
                    </p>
                  ))}
                  {item.secretNames.length>0&&<p className="text-[var(--warn)]">따로 옮길 비밀 파일: {item.secretNames.join(', ')}</p>}
                  {preview.targetRoots.length>0&&item.backupStatus==='pushed'&&(
                    <details>
                      <summary className="min-h-11 cursor-pointer py-2 text-[var(--text-muted)]">다른 폴더에 받기</summary>
                      <div className="flex flex-wrap items-center gap-2">
                        <select className={field} aria-label={`${item.name}를 받을 루트 폴더`} value={draft.targetRootId} disabled={!!busy}
                          onChange={e=>setDrafts({...drafts,[item.itemKey]:{...draft,targetRootId:e.target.value}})}>
                          {preview.targetRoots.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
                        </select>
                        <input className={field} aria-label={`${item.name}의 폴더 이름`} value={draft.relPath} disabled={!!busy}
                          onChange={e=>setDrafts({...drafts,[item.itemKey]:{...draft,relPath:e.target.value}})}/>
                        <button type="button" className={button} disabled={!!busy||!draft.targetRootId||!draft.relPath.trim()} onClick={()=>applyOverride(item.itemKey,{targetRootId:draft.targetRootId,relPath:draft.relPath.trim()})}>이 폴더로</button>
                        {overrides[item.itemKey]&&<button type="button" className={button} disabled={!!busy} onClick={()=>{const next={...drafts};delete next[item.itemKey];setDrafts(next);applyOverride(item.itemKey,null);}}>원래 자리로</button>}
                      </div>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!!busy||includeKeys.length===0} onClick={()=>void makePlan()} data-testid="device-transplant-plan">이식 계획 보기</button>
            <button type="button" className={button} disabled={!!busy||!backupId} onClick={()=>{if(backupId)void act('미리보기 확인 중',()=>loadPreview(backupId,rootChoices,overrides));}}>미리보기 새로고침</button>
          </div>
        </div>
      )}

      {plan&&!running&&(
        <div className="flex flex-col gap-2" data-testid="device-transplant-plan-view">
          <p>옮길 프로젝트 {planned}개 · 건너뛸 프로젝트 {plan.items.length-planned}개 · 계획은 {new Date(plan.expiresAt).toLocaleTimeString()}까지 유효합니다.</p>
          <ul className="flex flex-col gap-1">
            {plan.items.map(item=>(
              <li key={item.itemKey} className="flex flex-col">
                <span><span className="font-medium">{item.name}</span> <span className="text-[var(--text-muted)]">
                  {item.action==='transplant'?DEVICE_TRANSPLANT_FOLDER_TEXT[item.folderState]??item.folderState:`건너뜀 — ${transplantCodeText(item.reason)}`}</span></span>
                {item.action==='transplant'&&item.folderPath&&<span className="break-all text-xs text-[var(--text-muted)]">{item.folderPath}</span>}
              </li>
            ))}
          </ul>
          <Checklist entries={plan.checklist}/>
          <p className="break-all font-mono text-xs text-[var(--text-muted)]">계획 확인값 {plan.planHash.slice(0,12)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={!!busy||planned===0} onClick={()=>void start()} data-testid="device-transplant-start">
              {resumeId?'이 계획으로 이어서 실행':'이 계획으로 이식 시작'}
            </button>
            <button type="button" className={button} disabled={!!busy} onClick={()=>setPlan(null)}>계획 닫기</button>
          </div>
        </div>
      )}

      {(running||record||status?.failure)&&(
        <div className="flex flex-col gap-2" data-testid="device-transplant-status">
          <p className="font-medium">
            {running?'옮기는 중입니다. 이 화면을 닫아도 계속됩니다.':record?DEVICE_TRANSPLANT_STATUS_TEXT[record.status]??record.status:'이식을 시작하지 못했습니다.'}
            {status?.interrupted?' — 앱이 꺼져 멈췄습니다. 이어서 실행할 수 있습니다.':''}
          </p>
          {status?.failure&&<p className="text-[var(--danger)]">{status.failure.message}</p>}
          {record&&<ul className="flex flex-col gap-2">
            {record.items.map(item=>(
              <li key={item.itemKey} className="flex flex-col">
                <span><span className="font-medium">{item.name}</span> <span className={itemTone(item.status)}>{DEVICE_TRANSPLANT_ITEM_STATUS_TEXT[item.status]??item.status}</span>
                  {item.code?<span className="text-[var(--text-muted)]"> — {transplantCodeText(item.code)}</span>:null}</span>
                {item.mode&&(item.status==='done'||item.status==='partial')&&(
                  <span className="text-[var(--text-muted)]">
                    {DEVICE_TRANSPLANT_MODE_TEXT[item.mode]} · 브랜치 {item.createdBranches}개 만듦
                    {item.restoreBranches?` · 이 기기의 브랜치와 달라 복원 브랜치 ${item.restoreBranches}개로 받음`:''}
                    {item.wipBranches?` · 커밋 안 한 작업 브랜치 ${item.wipBranches}개(적용하지 않음)`:''}
                  </span>
                )}
                {item.head&&!item.head.ok&&item.head.code&&<span className="text-[var(--warn)]">{transplantCodeText(item.head.code)}</span>}
                {item.registration&&<span className="text-[var(--text-muted)]">{DEVICE_TRANSPLANT_PORT_TEXT[item.registration.port]}</span>}
                {!item.registration&&!running&&(item.status==='done'||item.status==='partial')&&(
                  <span className="text-[var(--warn)]" data-testid="device-transplant-not-registered">{notRegisteredText(item)}</span>
                )}
                {item.registration&&item.registration.memory!=='none'&&<span className="text-[var(--text-muted)]">{DEVICE_TRANSPLANT_MEMORY_TEXT[item.registration.memory]}</span>}
              </li>
            ))}
          </ul>}
          {record&&!running&&(
            <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={!!busy} onClick={()=>void recheck(record.transplantId)} data-testid="device-transplant-verify">다시 확인</button>
              {resumable&&<button type="button" className={button} disabled={!!busy} onClick={()=>void prepareResume(record)} data-testid="device-transplant-resume">이어서 실행</button>}
            </div>
          )}
          {verify&&verify.transplantId===record?.transplantId&&(
            <div className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2" data-testid="device-transplant-verify-result">
              <p className={verify.ok?'font-medium text-[var(--ok)]':'font-medium text-[var(--warn)]'}>
                {verify.ok?'옮긴 프로젝트가 모두 백업과 같습니다.':'확인할 것이 있습니다.'} ({new Date(verify.checkedAt).toLocaleTimeString()})
              </p>
              <ul className="flex flex-col gap-1">
                {verify.items.map(v=>(
                  <li key={v.itemKey} className="flex flex-col">
                    <span className="font-medium">{v.name}</span>
                    {v.folder==='not-transplanted'&&<span className="text-[var(--text-muted)]">{DEVICE_TRANSPLANT_VERIFY_TEXT.notTransplanted}</span>}
                    {v.folder==='unknown'&&<span className="text-[var(--warn)]">{DEVICE_TRANSPLANT_VERIFY_TEXT.folderUnknown}</span>}
                    {v.refs&&<span className={v.refs.ok?'text-[var(--ok)]':'text-[var(--warn)]'}>
                      {v.refs.ok?DEVICE_TRANSPLANT_VERIFY_TEXT.refsOk(v.refs.total):`${DEVICE_TRANSPLANT_VERIFY_TEXT.refsFailed(v.refs.failed)} ${v.refs.codes.map(transplantCodeText).join(' ')}`}</span>}
                    {v.registered!==null&&v.folder!=='not-transplanted'&&<span className={v.registered?'text-[var(--text-muted)]':'text-[var(--warn)]'}>
                      {v.registered?DEVICE_TRANSPLANT_VERIFY_TEXT.registered:DEVICE_TRANSPLANT_VERIFY_TEXT.notRegistered}</span>}
                    {v.memory&&v.memory!=='none'&&<span className={v.memory==='match'||v.memory==='left'?'text-[var(--text-muted)]':'text-[var(--warn)]'}>{DEVICE_TRANSPLANT_VERIFY_TEXT.memory[v.memory]}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!running&&<Checklist entries={status?.checklist??[]}/>}
        </div>
      )}

      {history.length>0&&(
        <details className="rounded-xl border border-[var(--line)] px-3 py-2">
          <summary className="min-h-11 cursor-pointer py-2">지난 이식 {history.length}개</summary>
          <ul className="flex flex-col gap-1">
            {history.map(h=>(
              <li key={h.transplantId}>
                <button type="button" className="min-h-11 text-left underline-offset-2 hover:underline" onClick={()=>{setStatus(null);setVerify(null);setTransplantId(h.transplantId);setFollow(n=>n+1);}}>
                  {new Date(h.createdAt).toLocaleString()} · {h.sourceSeat} · {h.interrupted?'멈춤 — 이어서 실행 가능':DEVICE_TRANSPLANT_STATUS_TEXT[h.status]??h.status} · 옮김 {h.counts.done??0} / {h.itemCount}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
