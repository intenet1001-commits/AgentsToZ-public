import {useCallback,useEffect,useRef,useState} from 'react';
import {isTauri} from './lib/env';
import {DEVICE_KEY_BACKUP_SOURCE_LABELS,DEVICE_KEY_IMPORT_DECISION_LABELS,type DeviceKeyBackupSourceId,type DeviceKeyImportDecision} from './deviceKeyBackupCatalog';
import type {DeviceReturnSeat} from './deviceReturnCheck';
import {confirmExportedKeyFile,DEVICE_KEY_SAVE_WORDS,DeviceKeyBackupOutcomeUnknown,DeviceKeyBackupRefusal,deviceKeyBackupRequest,deviceKeyImportHeadline,deviceKeyImportOutcomeLabel,deviceKeyImportReadBack,
  deviceKeyOwnerConfirmNote,deviceKeyPassphraseWeakness,deviceKeySourceNotes,saveExportedKeyFile,type DeviceKeyBackupStatus,type DeviceKeyExport,type DeviceKeyImportView} from './deviceKeyBackupClient';

/**
 * 「기기 백업·이식 → 인증키 파일」 (docs/claude/project-lifecycle.md 「인증키 백업 파일」).
 * - 만들기 (old device): the person's passphrase → one encrypted file (src/deviceKeyBackupCrypto.ts) saved where they choose.
 *   The owner confirms first, in the Mac app only: Touch ID, an Apple Watch or the Mac password (macOS device-owner policy,
 *   src-tauri/native/owner-auth/OwnerAuthBridge.m). Moves the API keys and the AgentsToZ-managed project GitHub tokens listed in
 *   src/deviceKeyBackupCatalog.ts — never device identity keys, Claude·Codex logins, gh's own login or the 「이 Mac 로그인」
 *   default, local data-encryption keys or browser profile logins. The file counts for 반납 점검 only after it was written
 *   to disk (`export-saved` with the export's single-use id); a cancelled save records nothing. A weak passphrase is warned
 *   about, never refused. On Windows the buttons are replaced by words: owner confirmation exists only in the Mac app (Touch ID
 *   or the Mac password; Windows Hello is not built yet).
 * - 지난 가져오기: on open, the server's recent import records (`imports`) — an import the app quit in the middle of, or
 *   whose answer was lost, is read back with its original requestId (「결과 확인」), never sent again under a new one. That
 *   read shows under the list and never touches the import in progress above (its 「결과 다시 읽기」 stays) — 2026-12-12.
 *   A running import reads 「아직 진행 중」, never 「마쳤습니다」.
 * - 가져오기 (new device): open the file with its passphrase (names only), decide each key that already exists here, then
 *   the owner's confirmation (Touch ID or the Mac password) and write. A clash is never overwritten without a choice; a result
 *   the bridge could not read is only re-read
 *   (「결과 다시 읽기」), never sent again on its own.
 * The passphrase and the file stay in this component's state only until the request ends; they are never logged.
 */
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const primary='min-h-11 rounded-xl bg-[var(--accent)] px-3 py-2 text-sm text-[var(--text-on-accent)] disabled:opacity-50';
const field='min-h-11 rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 text-base';
const fileDownloadsWork=()=>typeof window!=='undefined'&&!(window as {webkit?:{messageHandlers?:unknown}}).webkit?.messageHandlers;
const label=(id:string)=>DEVICE_KEY_BACKUP_SOURCE_LABELS[id as DeviceKeyBackupSourceId]??id;
const message=(e:unknown,fallback:string)=>e instanceof Error&&e.message?e.message:fallback;

interface InspectEntry {index:number;source:DeviceKeyBackupSourceId;name:string;exists:boolean|null;choices:DeviceKeyImportDecision[]}
type ImportView=DeviceKeyImportView;
const PAST_STATE_LABELS:Record<string,string>={interrupted:'앱이 꺼져 멈춤 — 결과 모름',running:'진행 중',done:'끝남'};

/**
 * The words under the passphrase about the seat the file names (C-8, S4 2026-12-12). `null` seat = still being read: the file
 * is not made yet, so it never carries a wrong or missing seat by accident. Every other state says what the file will say.
 */
export function deviceKeySeatNote(seat:DeviceReturnSeat|null):string{
  if(!seat)return '자리를 확인하는 중입니다 — 끝나면 파일에 만든 자리를 적습니다.';
  if(seat.state==='seated')return `파일에 「${seat.seat}에서 만듦」이 적힙니다.`;
  if(seat.state==='none')return '이 기기는 자리에 앉아 있지 않아 파일에 만든 자리를 적지 않습니다.';
  if(seat.state==='outside')return '커뮤니티 밖이라 자리를 확인할 수 없어 파일에 만든 자리를 적지 않습니다.';
  return '자리를 확인하지 못해 파일에 만든 자리를 적지 않습니다 — 「반납 점검」에서 「다시 확인」하면 적힙니다.';
}

export default function DeviceKeyBackupSection({seat,onNeedSeat}:{seat:DeviceReturnSeat|null;onNeedSeat?:()=>void}){
  const seatLabel=seat?.state==='seated'?seat.seat:null;
  useEffect(()=>{if(!seat)onNeedSeat?.();},[seat,onNeedSeat]);
  const [status,setStatus]=useState<DeviceKeyBackupStatus|null>(null);
  const [busy,setBusy]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState<string|null>(null);
  const [pass,setPass]=useState(''),[pass2,setPass2]=useState('');
  const [exportedText,setExportedText]=useState<string|null>(null);
  const [fileText,setFileText]=useState<string|null>(null),[fileName,setFileName]=useState('');
  const [importPass,setImportPass]=useState('');
  const [inspected,setInspected]=useState<{createdSeat:string|null;createdAt:string;entries:InspectEntry[]}|null>(null);
  const [decisions,setDecisions]=useState<Record<number,DeviceKeyImportDecision>>({});
  const [pending,setPending]=useState<{requestId:string;unknown:boolean}|null>(null);
  /** The import started (or re-read) from this screen: `from` says whether this answer is that run's own or a record of it. */
  const [result,setResult]=useState<(ImportView&{from:'run'|'record'})|null>(null);
  const [past,setPast]=useState<ImportView[]>([]);
  /** A record read from 「지난 가져오기」 — kept apart from `result` and `pending` so it never hides the import in progress. */
  const [pastResult,setPastResult]=useState<ImportView|null>(null);
  /** An export shown or downloaded without a save sheet: recorded only when the person says it is saved. */
  const [unsaved,setUnsaved]=useState<DeviceKeyExport|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  const act=useCallback(async(what:string,work:()=>Promise<void>)=>{
    setBusy(what);setError(null);setNotice(null);
    try{await work();}catch(e){if(mounted.current)setError(message(e,'인증키 백업 요청에 실패했습니다.'));}
    finally{if(mounted.current)setBusy(null);}
  },[]);
  const loadStatus=useCallback(()=>act('확인하는 중',async()=>{
    const s=await deviceKeyBackupRequest<DeviceKeyBackupStatus>('status',{});if(mounted.current)setStatus(s);
    // For a screen reopened after the app quit mid-import or after an answer was lost: the records the sidecar kept.
    const listed=await deviceKeyBackupRequest<{imports:ImportView[]}>('imports',{}).catch(()=>({imports:[] as ImportView[]}));
    if(mounted.current)setPast(Array.isArray(listed.imports)?listed.imports.slice(0,5):[]);
  }),[act]);
  const started=useRef(false);
  useEffect(()=>{if(started.current)return;started.current=true;void loadStatus();},[loadStatus]);

  const ownerNote=status?deviceKeyOwnerConfirmNote(status.ownerConfirm):null;
  const canOwner=status?.ownerConfirm==='available';
  const windows=status?.ownerConfirm==='mac-only';
  const passProblem=pass.length>0&&pass.length<10?'암호는 10자 이상으로 정하세요.':pass2&&pass!==pass2?'두 암호가 다릅니다.':null;
  const passWeak=passProblem?null:deviceKeyPassphraseWeakness(pass);

  const readStatus=()=>deviceKeyBackupRequest<DeviceKeyBackupStatus>('status',{});
  const refreshStatus=async()=>{const s=await readStatus();if(mounted.current)setStatus(s);};
  const confirmSaved=(exportId:string)=>deviceKeyBackupRequest('export-saved',{exportId});
  const makeFile=()=>act('Touch ID나 Mac 암호로 확인한 뒤 파일을 만드는 중',async()=>{
    const r=await deviceKeyBackupRequest<DeviceKeyExport>('export',{passphrase:pass,createdSeat:seatLabel});
    if(!mounted.current)return;
    setPass('');setPass2('');
    if(isTauri()){
      const outcome=await saveExportedKeyFile(r,{
        pick:async defaultPath=>{const {save}=await import('@tauri-apps/plugin-dialog');return save({defaultPath,filters:[{name:'AgentsToZ 인증키 백업',extensions:['json']}]});},
        write:async(path,text)=>{const {writeTextFile}=await import('@tauri-apps/plugin-fs');await writeTextFile(path,text);},
        confirm:confirmSaved,status:readStatus,
      });
      if(mounted.current){
        if(outcome==='write-failed'||outcome==='saved-refused')setError(DEVICE_KEY_SAVE_WORDS[outcome]);
        else setNotice(outcome==='saved'?`인증키 ${r.total}개를 담은 ${DEVICE_KEY_SAVE_WORDS.saved}`:DEVICE_KEY_SAVE_WORDS[outcome]);
      }
    }else{
      // No save sheet here: whether the file reached the disk is the person's word — recorded only when they say so.
      if(fileDownloadsWork()){
        const url=URL.createObjectURL(new Blob([r.text],{type:'application/json'}));
        const a=document.createElement('a');a.href=url;a.download=r.fileName;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }else if(mounted.current)setExportedText(r.text);
      if(mounted.current){setUnsaved({...r,text:''});setNotice(`인증키 ${r.total}개를 담은 파일을 만들었습니다. 저장한 것을 확인한 뒤 「저장했음」을 누르면 반납 점검에 반영합니다.`);}
    }
    await refreshStatus();
  });
  const markSaved=()=>act('반납 점검에 반영하는 중',async()=>{
    if(!unsaved)return;
    // The id is single-use: a press after an answer was lost is refused even though the first one recorded it, so the outcome
    // is read against status's last file (confirmExportedKeyFile) instead of trusting the refusal (2026-12-12). An unanswered
    // confirm keeps the button; a definite refusal of an export that is not the last file removes it (it can never count).
    const outcome=await confirmExportedKeyFile(unsaved,{confirm:confirmSaved,status:readStatus});
    if(!mounted.current)return;
    if(outcome==='recorded'){setUnsaved(null);setExportedText(null);setNotice(`인증키 ${unsaved.total}개를 담은 ${DEVICE_KEY_SAVE_WORDS.saved}`);}
    else if(outcome==='refused'){setUnsaved(null);setError(DEVICE_KEY_SAVE_WORDS['saved-refused']);}
    else setError(DEVICE_KEY_SAVE_WORDS['saved-not-recorded']);
    await refreshStatus();
  });

  const pickFile=async(file:File)=>{
    setInspected(null);setDecisions({});setResult(null);setPending(null);
    if(file.size>1024*1024){setError('인증키 백업 파일이 너무 큽니다.');return;}
    setFileText(await file.text());setFileName(file.name);
  };
  const openFile=()=>act('파일을 여는 중',async()=>{
    if(!fileText)return;
    const r=await deviceKeyBackupRequest<{createdSeat:string|null;createdAt:string;entries:InspectEntry[]}>('inspect',{fileText,passphrase:importPass});
    if(!mounted.current)return;
    setInspected(r);setDecisions({});setResult(null);setPending(null);
  });
  const undecided=inspected?.entries.filter(e=>e.exists!==false&&!decisions[e.index])??[];
  const runImport=(requestId:string)=>act('Touch ID나 Mac 암호로 확인한 뒤 가져오는 중',async()=>{
    if(!fileText||!inspected)return;
    setPending({requestId,unknown:false});
    try{
      const r=await deviceKeyBackupRequest<ImportView>('import',{fileText,passphrase:importPass,requestId,
        decisions:Object.entries(decisions).map(([index,decision])=>({index:Number(index),decision}))});
      if(!mounted.current)return;
      // The same request is still running (sent twice): only its record is read from here on.
      if(r.state==='running'){setPending({requestId,unknown:true});setNotice('같은 가져오기가 아직 진행 중입니다 — 끝난 뒤 「결과 다시 읽기」로 확인하세요.');return;}
      setResult({...r,from:'run'});setPending(null);setImportPass('');
    }catch(e){
      if(e instanceof DeviceKeyBackupOutcomeUnknown){if(mounted.current)setPending({requestId,unknown:true});throw e;}
      if(mounted.current)setPending(null);
      if(e instanceof DeviceKeyBackupRefusal&&e.code==='KEY_BACKUP_DECISION_REQUIRED'){
        // Something here changed since the file was opened: open it again so every clash gets a choice.
        await openFile();throw e;
      }
      throw e;
    }
  });
  /** A past import from the list: read with its own requestId — an unknown one is never sent again under a new id. */
  /** Both read-backs go through deviceKeyImportReadBack: a past record never touches the import in progress. */
  const applyReadBack=(kind:'past'|'reread',r:ImportView)=>{
    const next=deviceKeyImportReadBack({pending,result,pastResult,notice:null},kind,r);
    setPending(next.pending);setResult(next.result);setPastResult(next.pastResult);if(next.notice)setNotice(next.notice);
  };
  const readPast=(requestId:string)=>act('결과를 읽는 중',async()=>{
    const r=await deviceKeyBackupRequest<ImportView>('import-status',{requestId});
    if(!mounted.current)return;
    applyReadBack('past',r);
  });
  const reread=()=>act('결과를 다시 읽는 중',async()=>{
    if(!pending)return;
    const r=await deviceKeyBackupRequest<ImportView>('import-status',{requestId:pending.requestId});
    if(!mounted.current)return;
    applyReadBack('reread',r);
  });

  return <div className="flex flex-col gap-4" data-testid="device-key-backup">
    <p className="text-[var(--text-muted)]">
      이 기기에만 있는 API 키와 프로젝트 GitHub 토큰(AgentsToZ가 관리하는 계정만)을 정한 암호로 잠근 파일 하나로 옮깁니다. USB·클라우드 드라이브·메신저로 옮기고, 암호는 따로 전하세요.
      서버에는 아무것도 올리지 않습니다. 기기 신원 키·Claude·Codex 로그인·브라우저 프로필 로그인은 넣지 않습니다.
      gh CLI 자체 로그인과 「이 Mac 로그인」 기본 GitHub 계정도 넣지 않습니다 — 새 기기에서 다시 로그인하세요.
    </p>
    {error&&<p role="alert" className="rounded-xl border border-[var(--danger)] px-3 py-2 text-[var(--danger)]">{error}</p>}
    {busy&&<p aria-live="polite" className="text-[var(--text-muted)]">{busy}…</p>}
    {notice&&<p role="status" className="text-[var(--ok)]">{notice}</p>}
    {ownerNote&&<p className="text-[var(--warn)]" data-testid="device-key-owner-note">{ownerNote}</p>}

    <section className="flex flex-col gap-2 rounded-xl border border-[var(--line)] px-3 py-2" aria-label="인증키 백업 파일 만들기">
      <h3 className="font-medium">파일 만들기 (쓰던 기기)</h3>
      {status&&<ul className="text-[var(--text-muted)]" data-testid="device-key-status">
        {status.sources.map(s=>{const notes=deviceKeySourceNotes(s);return <li key={s.id}>{label(s.id)}: {s.present===null?'확인하지 못함':s.present?`있음${s.count&&s.count>1?` (${s.count}개)`:''}`:'없음'}{notes.length?` — ${notes.join(' · ')}`:''}</li>;})}
        <li>{status.lastExport?`마지막으로 저장한 파일: ${new Date(status.lastExport.createdAt).toLocaleString()}${status.lastExport.coversAll?' — 지금 있는 키가 모두 들어 있음':' — 그 뒤에 키가 바뀌었거나 확인할 수 없음'}`:'아직 저장한 파일 없음'}</li>
      </ul>}
      <label className="flex flex-col gap-1">암호 (10자 이상)
        <input type="password" autoComplete="new-password" className={field} value={pass} onChange={e=>setPass(e.target.value)} disabled={!!busy} data-testid="device-key-pass"/></label>
      <label className="flex flex-col gap-1">암호 한 번 더
        <input type="password" autoComplete="new-password" className={field} value={pass2} onChange={e=>setPass2(e.target.value)} disabled={!!busy} data-testid="device-key-pass2"/></label>
      {passProblem&&<p className="text-[var(--warn)]">{passProblem}</p>}
      {passWeak&&<p className="text-[var(--warn)]" data-testid="device-key-pass-weak">{passWeak}</p>}
      <p className="text-[var(--text-muted)]">암호를 잊으면 이 파일은 아무도 열 수 없습니다.</p>
      <p className="text-[var(--text-muted)]" data-testid="device-key-seat-note">{deviceKeySeatNote(seat)}</p>
      <div className="flex flex-wrap gap-2">
        {windows
          ?<p className="text-[var(--warn)]" data-testid="device-key-export-windows">Windows에서는 아직 인증키 파일을 만들 수 없습니다 — 쓰던 Mac에서 만드세요.</p>
          :<button type="button" className={primary} disabled={!!busy||!canOwner||!seat||pass.length<10||pass!==pass2} onClick={()=>void makeFile()} data-testid="device-key-export">Touch ID나 Mac 암호로 확인하고 파일 만들기</button>}
        {unsaved&&<button type="button" className={button} disabled={!!busy} onClick={()=>void markSaved()} data-testid="device-key-mark-saved">저장했음 — 반납 점검에 반영</button>}
      </div>
      {exportedText&&<div className="flex flex-col gap-2">
        <p className="text-[var(--text-muted)]">이 화면에서는 파일로 저장할 수 없어 암호화된 내용을 그대로 보여 줍니다. 복사해서 옮기세요.</p>
        <textarea readOnly rows={4} className="rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 font-mono text-base" aria-label="암호화된 인증키 백업 파일" value={exportedText} onFocus={e=>e.currentTarget.select()}/>
        <button type="button" className={button} onClick={()=>setExportedText(null)}>닫기</button>
      </div>}
    </section>

    <section className="flex flex-col gap-2 rounded-xl border border-[var(--line)] px-3 py-2" aria-label="인증키 백업 파일 가져오기">
      <h3 className="font-medium">파일 가져오기 (새 기기)</h3>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} disabled={!!busy||!!pending} onClick={()=>fileInput.current?.click()} data-testid="device-key-pick">파일 고르기</button>
        <span className="text-[var(--text-muted)]">{fileName||'고른 파일 없음'}</span>
      </div>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void pickFile(file);}}/>
      <label className="flex flex-col gap-1">파일 암호
        <input type="password" autoComplete="off" className={field} value={importPass} onChange={e=>setImportPass(e.target.value)} disabled={!!busy||!!pending} data-testid="device-key-import-pass"/></label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={!!busy||!!pending||!fileText||!importPass} onClick={()=>void openFile()} data-testid="device-key-inspect">파일 열어 보기</button>
      </div>
      {inspected&&<div className="flex flex-col gap-2" data-testid="device-key-inspected">
        <p className="text-[var(--text-muted)]">{inspected.createdSeat?`${inspected.createdSeat}에서 `:''}{new Date(inspected.createdAt).toLocaleString()}에 만든 파일 · 키 {inspected.entries.length}개</p>
        <ul className="flex flex-col gap-1">{inspected.entries.map(e=><li key={e.index} className="flex flex-col gap-1">
          <span><span className="font-medium">{label(e.source)}</span> · {e.name} — {e.exists===false?'새로 저장':e.exists?'이 기기에 같은 이름이 있음':'이 기기 상태를 확인하지 못함'}</span>
          {e.exists!==false&&<div className="flex flex-wrap gap-3" role="radiogroup" aria-label={`${e.name} 처리 방법`}>
            {e.choices.map(choice=><label key={choice} className="flex min-h-11 items-center gap-2">
              <input type="radio" name={`device-key-${e.index}`} checked={decisions[e.index]===choice} disabled={!!busy||!!pending}
                onChange={()=>setDecisions(d=>({...d,[e.index]:choice}))}/>{DEVICE_KEY_IMPORT_DECISION_LABELS[choice]}</label>)}
          </div>}
        </li>)}</ul>
        {undecided.length>0&&<p className="text-[var(--warn)]">이미 있는 키 {undecided.length}개를 어떻게 할지 고르세요. 고르기 전에는 아무것도 바꾸지 않습니다.</p>}
        <div className="flex flex-wrap gap-2">
          {!pending&&!result&&(windows
            ?<p className="text-[var(--warn)]" data-testid="device-key-import-windows">Windows에서는 아직 인증키 파일을 가져올 수 없습니다 — 소유자 확인은 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로만 할 수 있습니다.</p>
            :<button type="button" className={primary} disabled={!!busy||!canOwner||undecided.length>0||!importPass} onClick={()=>void runImport(crypto.randomUUID())} data-testid="device-key-import">Touch ID나 Mac 암호로 확인하고 가져오기</button>)}
          {pending?.unknown&&<button type="button" className={button} disabled={!!busy} onClick={()=>void reread()} data-testid="device-key-reread">결과 다시 읽기</button>}
          {pending&&!pending.unknown&&!busy&&<button type="button" className={button} disabled={!canOwner} onClick={()=>void runImport(pending.requestId)} data-testid="device-key-import-same">같은 요청으로 다시 가져오기</button>}
        </div>
      </div>}
      {past.length>0&&<div className="flex flex-col gap-1" data-testid="device-key-past">
        <p className="font-medium">지난 가져오기</p>
        <ul className="flex flex-col gap-1">{past.map(p=><li key={p.requestId} className="flex flex-wrap items-center gap-2">
          <span className={p.state==='done'?'text-[var(--text-muted)]':'text-[var(--warn)]'}>{p.startedAt?new Date(p.startedAt).toLocaleString():''} · {PAST_STATE_LABELS[p.state]??p.state}</span>
          <button type="button" className={button} disabled={!!busy} onClick={()=>void readPast(p.requestId)} data-testid="device-key-past-read">결과 확인</button>
        </li>)}</ul>
      </div>}
      {pastResult&&<div className="flex flex-col gap-1" data-testid="device-key-past-result">
        <p className="font-medium">{deviceKeyImportHeadline(pastResult,'record')}</p>
        <ul className="text-[var(--text-muted)]">{pastResult.results.map(r=><li key={r.index}>{label(r.source)} · {r.name}: {deviceKeyImportOutcomeLabel(r.outcome,pastResult.state)}</li>)}</ul>
        <button type="button" className={button} onClick={()=>setPastResult(null)}>닫기</button>
      </div>}
      {result&&<div className="flex flex-col gap-1" data-testid="device-key-result">
        <p className="font-medium">{deviceKeyImportHeadline(result,result.from)}</p>
        <ul className="text-[var(--text-muted)]">{result.results.map(r=><li key={r.index}>{label(r.source)} · {r.name}: {deviceKeyImportOutcomeLabel(r.outcome,result.state)}</li>)}</ul>
        <p className="text-[var(--text-muted)]">가져온 GitHub 계정은 「프로젝트 CLI 계정」에서 확인한 뒤 프로젝트에 다시 연결하세요.</p>
      </div>}
    </section>
  </div>;
}
