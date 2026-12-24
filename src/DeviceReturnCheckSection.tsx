import {useCallback,useEffect,useRef,useState} from 'react';
import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import {isTauri} from './lib/env';
import {readCommunitySeats} from './communitySeatClient';
import {DEVICE_CREDENTIAL_MOVE_LABELS,LOCAL_DATA_KEY_GROUPS,LOCAL_DATA_KEYS_NOT_MOVED_TEXT} from './deviceKeyBackupCatalog';
import {deviceCredentialTable,deviceReturnAckTime,deviceReturnDecisions,deviceReturnEndState,deviceReturnKeysAction,deviceReturnSeat,deviceReturnSections,browserProfileLoginSplit,SEAT_OUTSIDE_CONFIRM_TEXT,type BrowserProfileLoginCounts,type DeviceReturnAcknowledgement,type DeviceReturnCheckData,type DeviceReturnSeat} from './deviceReturnCheck';

/**
 * 「기기 백업·이식 → 반납 점검」 (docs/handoffs/2026-12-12-device-migration.md §4-1): read-only. Nothing here changes a project,
 * a key or a seat. 「반납 준비 완료」 appears only when every check is ✅ (src/deviceReturnCheck.ts).
 * - 작업·장기기억·인증키: `POST /api/device-backup {op:'return-check'}` (the device-backup bridge; app screen only).
 * - 자리: the community seats as the database has them now (src/communitySeatClient.ts `freshRead`); an answer that could not
 *   be confirmed is ⚠️. Not in the community is ⚠️ until the person ticks that this device never held a seat or that another Mac
 *   emptied it — leaving the community does not remove a seat (2026-12-12). The tick lives only in this screen.
 * - 브라우저 프로필 로그인: how many sites have a saved login, per profile, from Main (`browser_profile_login_counts`, keychain
 *   attributes only). They stay here.
 * A failed request shows ⚠️ 「확인하지 못함」 once the check ends, never 「확인하는 중」.
 * Credential rows carry a name and present/absent — never a value.
 * A 「decide」 key row (S4, 2026-12-12) is answered with one tick whose sentence names the row and says nothing moves
 * (`op:'return-ack'`, recorded with the time on this device, undone by unticking) — it never moves or reads a key.
 * The seat read is the panel's (`readSeat`), so switching to 「인증키 파일」 mid-read does not lose it (C-8).
 * The end box says, when ready, what was acknowledged, backed up where, not moved and left to do by hand on the new device;
 * when not, what is left in order (src/deviceReturnCheck.ts `deviceReturnEndState`).
 * 작업 (2026-12-18, P1-7): a project whose only changes are files AgentsToZ writes again (and memory files already in the cloud)
 * is not a ⚠️ line: it sits in a folded, quiet group that says why nothing is needed. A mixed project names the person's files only.
 */
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
const PROFILE_LABELS:Record<string,string>={default:'기본 프로필'};

export type ReturnCheckRequest=<T>(body:Record<string,unknown>)=>Promise<T>;
/** The fresh seat read 반납 점검 and the panel share (src/communitySeatClient.ts `freshRead`). */
export const readReturnSeat=():Promise<DeviceReturnSeat>=>readCommunitySeats().then(r=>deviceReturnSeat(r),(e:unknown):DeviceReturnSeat=>({state:'unknown',error:`자리를 읽지 못했습니다. ${e instanceof Error?e.message:''}`.trim()}));

async function readBrowserCounts():Promise<BrowserProfileLoginCounts>{
  if(!isTauri()||String(import.meta.env.DEV)==='true')return {state:'unsupported'};
  try{
    const r=await tauriInvoke<{profiles?:{key?:unknown;count?:unknown}[];byProfile?:unknown;unassigned?:unknown;unrecorded?:unknown}>('browser_profile_login_counts');
    const profiles=(r?.profiles??[]).flatMap(p=>typeof p.key==='string'&&typeof p.count==='number'?[{label:PROFILE_LABELS[p.key]??p.key,count:p.count}]:[]);
    const split=browserProfileLoginSplit(r);
    return split?{state:'ok',profiles,split}:{state:'ok',profiles};
  }catch(error){return {state:error==='unsupported'?'unsupported':'unavailable'};}
}

function EndList({title,items,ordered,testId}:{title:string;items:string[];ordered?:boolean;testId:string}){
  const List=ordered?'ol':'ul';
  return <div className="flex flex-col gap-1" data-testid={testId}>
    <p className="font-medium text-[var(--text-primary)]">{title}</p>
    <List className={`${ordered?'list-decimal':'list-disc'} pl-5 text-[var(--text-muted)]`}>{items.map(item=><li key={item}>{item}</li>)}</List>
  </div>;
}

const mark=(ok:boolean|null)=>ok===true?'✅':ok===false?'⚠️':'ℹ️';
const tone=(ok:boolean|null)=>ok===true?'text-[var(--ok)]':ok===false?'text-[var(--warn)]':'text-[var(--text-muted)]';

export interface DeviceReturnCheckInitial {data:DeviceReturnCheckData|null;seat:DeviceReturnSeat|null;browser:BrowserProfileLoginCounts|null;seatOutsideConfirmed?:boolean}

/** `initial` (tests and the rendered fixture): start from these answers and read nothing. */
export default function DeviceReturnCheckSection({request,onSeat,onOpenKeys,readSeat=readReturnSeat,initial}:{request:ReturnCheckRequest;onSeat?:(seat:DeviceReturnSeat)=>void;onOpenKeys?:()=>void;
  readSeat?:()=>Promise<DeviceReturnSeat>;initial?:DeviceReturnCheckInitial}){
  const [data,setData]=useState<DeviceReturnCheckData|null>(initial?.data??null);
  const [seat,setSeat]=useState<DeviceReturnSeat|null>(initial?.seat??null);
  const [browser,setBrowser]=useState<BrowserProfileLoginCounts|null>(initial?.browser??null);
  const [acking,setAcking]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [seatOutsideConfirmed,setSeatOutsideConfirmed]=useState(initial?.seatOutsideConfirmed??false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  const check=useCallback(async()=>{
    setBusy(true);setError(null);setFailed(false);
    const seatRead=readSeat();
    const browserRead=readBrowserCounts();
    try{
      const r=await request<{returnCheck:DeviceReturnCheckData}>({op:'return-check'});
      if(mounted.current)setData(r.returnCheck);
    }catch(e){if(mounted.current){setData(null);setFailed(true);setError(e instanceof Error&&e.message?e.message:'반납 점검을 하지 못했습니다.');}}
    const [s,b]=await Promise.all([seatRead,browserRead]);
    if(!mounted.current)return;
    setSeat(s);setBrowser(b);onSeat?.(s);setBusy(false);
  },[request,onSeat,readSeat]);
  const started=useRef(!!initial);
  useEffect(()=>{if(started.current)return;started.current=true;void check();},[check]);

  /** Record or undo one decide row's tick. Moves nothing; the answer is the record as the sidecar now holds it. */
  const acknowledge=async(rowId:string,text:string,acknowledged:boolean)=>{
    setAcking(rowId);setError(null);
    try{
      const r=await request<{acknowledgements:DeviceReturnAcknowledgement[]}>({op:'return-ack',rowId,text,acknowledged});
      if(mounted.current)setData(d=>d?{...d,acknowledgements:r.acknowledgements}:d);
    }catch(e){if(mounted.current)setError(e instanceof Error&&e.message?e.message:'확인을 저장하지 못했습니다.');}
    finally{if(mounted.current)setAcking(null);}
  };

  const result=deviceReturnSections(data,seat,browser,{failed:failed&&!busy,seatOutsideConfirmed});
  const {sections,ready}=result;
  const table=deviceCredentialTable(data?.credentials??null);
  const decisions=data?.credentials?deviceReturnDecisions(data.acknowledgements):[];
  const end=deviceReturnEndState(result,data,browser,{seat,seatOutsideConfirmed});

  return <div className="flex flex-col gap-3" data-testid="device-return-check">
    <p className="text-[var(--text-muted)]">반납하기 전에 이 기기에만 있는 것이 남지 않았는지 봅니다. 읽기만 하고, 프로젝트·키·자리는 바꾸지 않습니다.</p>
    {error&&<p role="alert" className="rounded-xl border border-[var(--danger)] px-3 py-2 text-[var(--danger)]">{error}</p>}
    {busy&&<p aria-live="polite" className="text-[var(--text-muted)]">확인하는 중…</p>}
    {!busy&&<div role="status" data-testid="device-return-ready" className={`flex flex-col gap-2 rounded-xl border px-3 py-2 ${ready?'border-[var(--ok)]':'border-[var(--line)]'}`}>
      <p className={`font-medium ${ready?'text-[var(--ok)]':'text-[var(--warn)]'}`}>{ready?'✅ 반납 준비 완료':'⚠️ 아직 반납 준비가 끝나지 않았습니다 — 남은 일을 차례로 정리하세요.'}</p>
      {end.ready?<>
        {end.acknowledged.length>0&&<EndList testId="device-return-end-acknowledged" title="확인하고 넘긴 것" items={end.acknowledged}/>}
        <EndList testId="device-return-end-backed-up" title="백업된 곳" items={end.backedUp}/>
        <EndList testId="device-return-end-not-moved" title="옮기지 않는 것 (이 기기에 남음)" items={end.notMoved}/>
        <EndList testId="device-return-end-by-hand" title="새 기기에서 직접 할 일" items={end.byHand} ordered/>
      </>:end.left.length>0&&<EndList testId="device-return-end-left" title="남은 일" items={end.left} ordered/>}
    </div>}
    <ul className="flex flex-col gap-2">
      {sections.map(s=><li key={s.id} className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2" data-testid={`device-return-${s.id}`}>
        <span><span aria-hidden="true">{mark(s.ok)} </span><span className="font-medium">{s.title}</span> <span className={tone(s.ok)}>{s.summary}</span></span>
        {s.lines.length>0&&<ul className="list-disc pl-5 text-[var(--text-muted)]">{s.lines.map(line=><li key={line}>{line}</li>)}</ul>}
        {s.quiet&&<details className="text-[var(--text-muted)]" data-testid="device-return-work-quiet">
          <summary className="min-h-11 cursor-pointer py-2">ℹ️ {s.quiet.title} {s.quiet.names.length}개 — 할 일 없음</summary>
          <p>{s.quiet.note}</p>
          <ul className="list-disc pl-5">{s.quiet.names.map((name,i)=><li key={`${name}-${i}`}>{name}</li>)}</ul>
        </details>}
        {s.id==='seat'&&seat?.state==='outside'&&<label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={seatOutsideConfirmed} onChange={e=>setSeatOutsideConfirmed(e.target.checked)} data-testid="device-return-seat-outside-confirm"/>{SEAT_OUTSIDE_CONFIRM_TEXT}</label>}
        {s.id==='credentials'&&<>
          <table className="w-full text-left text-[var(--text-muted)]" data-testid="device-return-credentials">
            <thead><tr><th className="py-1 font-medium">이름</th><th className="py-1 font-medium">이 기기</th><th className="py-1 font-medium">새 기기로</th></tr></thead>
            <tbody>{table.map(row=><tr key={row.id}>
              <td className="py-1 pr-2">{row.label}</td>
              <td className="py-1 pr-2">{row.state}</td>
              <td className="py-1">{DEVICE_CREDENTIAL_MOVE_LABELS[row.move]} — {row.note}</td>
            </tr>)}</tbody>
          </table>
          {decisions.length>0&&<ul className="flex flex-col gap-2" data-testid="device-return-decisions">
            {decisions.map(d=><li key={d.id} className="flex flex-col gap-1 rounded-xl border border-[var(--line)] px-3 py-2">
              <span className="font-medium">{d.label} — 무엇으로 둘지는 아직 정하지 않았습니다</span>
              {d.purpose&&<span className="text-[var(--text-muted)]">{d.purpose}</span>}
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={!!d.acknowledgedAt} disabled={!!acking||busy} onChange={e=>void acknowledge(d.id,d.ackText,e.target.checked)}
                  data-testid={`device-return-ack-${d.id}`}/>{d.ackText}</label>
              <span className="text-[var(--text-muted)]" data-testid={`device-return-ack-state-${d.id}`}>
                {acking===d.id?'저장하는 중…':d.acknowledgedAt?`${deviceReturnAckTime(d.acknowledgedAt)}에 확인함 · 체크를 풀면 되돌립니다. 값은 옮기지 않습니다.`:'체크해도 값은 옮기지 않습니다. 이 기기에 기록만 남깁니다.'}
              </span>
            </li>)}
          </ul>}
          <details className="text-[var(--text-muted)]" data-testid="device-return-local-data-keys">
            <summary className="min-h-11 cursor-pointer py-2">로컬 데이터 암호화 키 {LOCAL_DATA_KEY_GROUPS.reduce((n,g)=>n+g.keys.length,0)}개 — 무엇을 잠그나</summary>
            <p>{LOCAL_DATA_KEYS_NOT_MOVED_TEXT}</p>
            {LOCAL_DATA_KEY_GROUPS.map(g=><div key={g.title} className="mt-1">
              <p className="font-medium text-[var(--text-primary)]">{g.title}</p>
              <ul className="list-disc pl-5">{g.keys.map(k=><li key={k.service}>{k.protects} <span className="break-all font-mono text-xs">({k.service})</span></li>)}</ul>
            </div>)}
          </details>
          {/* On Windows the file cannot be made yet (owner confirmation is the Mac app's own — Touch ID or the Mac password;
              Windows Hello is not built): the row's lines say so (WINDOWS_KEY_FILE_TEXT) and no button leads to a tab that
              cannot do it. */}
          {deviceReturnKeysAction(data,s)==='open-keys'&&onOpenKeys&&<button type="button" className={button} onClick={onOpenKeys} data-testid="device-return-open-keys">인증키 파일 만들기</button>}
        </>}
      </li>)}
    </ul>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={busy} onClick={()=>void check()} data-testid="device-return-refresh">다시 확인</button>
    </div>
  </div>;
}
