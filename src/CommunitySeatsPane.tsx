import React,{useCallback,useEffect,useMemo,useState} from 'react';
import type {CommunityControlDevices} from './agentDialogueControlClient';
import {readCommunitySeats,readHallReportSchedule,writeCommunitySeats} from './communitySeatClient';
import {addWrite,aliasWrite,assignWrite,candidateChoices,candidatesWrite,createWrites,proposeSeats,removeWrite,vacateWrite,type SeatMember,type SeatWrite} from './communitySeatPlan';
import {seatLabel,seniorState,type CommunitySeat,type CommunitySeatReply} from './communitySeniorLease';
import {communityDeviceShortName} from './workroomDeviceLabel';
import {platformName} from './agentstozRooms';
import type {HallReportSchedule} from './hallReportSchedule';
import type {CommunityDevicePlatform} from './communityDevicePlatform';

/**
 * 「자리·선임」 (PLAN 4-3, 2026-11-29): seats are numbers, not devices — replacing a Mac keeps 3호 as 3호. Every change here
 * asks for the owner's Touch ID once (src-tauri/src/community_seat_write.rs); no AI tool or MCP can make one. The screen
 * reads the database each time it opens and after each change; it never guesses a seat.
 */
/** How long the app waits for the owner sheet — the same 120 s as src-tauri/src/community_seat_write.rs. */
export const OWNER_SHEET_SECONDS=120;
/** The 선임 order being edited but not saved, kept across the pane closing and opening (this window only). */
let unsavedOrder:{order:string[];revision:string}|null=null;

export function CommunitySeatsPane({devices,selfName,selfPlatform}:{devices:CommunityControlDevices|null;selfName:string;selfPlatform:CommunityDevicePlatform|null}){
  const selfLabel=selfPlatform?`이 기기 · ${platformName(selfPlatform)}`:'이 기기';
  const [reply,setReply]=useState<CommunitySeatReply|null>(null),[canWrite,setCanWrite]=useState(false);
  const [loaded,setLoaded]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState('');
  // While the owner sheet is up: a countdown, so a sheet found late is not approved after the app stopped waiting (2026-11-29:
  // approved, yet «시간이 지나» — the sheet had sat behind other windows past the 120 s the app waits).
  const [waitUntil,setWaitUntil]=useState<number|null>(null),[,tick]=useState(0);
  useEffect(()=>{if(waitUntil===null)return;const t=setInterval(()=>tick(n=>n+1),1000);return ()=>clearInterval(t);},[waitUntil]);
  const secondsLeft=waitUntil===null?0:Math.max(0,Math.ceil((waitUntil-Date.now())/1000));
  const [schedule,setSchedule]=useState<HallReportSchedule|null|undefined>(undefined);
  const loadSchedule=useCallback(async()=>{
    try{setSchedule(await readHallReportSchedule());}
    catch{setSchedule(undefined);}
  },[]);
  const load=useCallback(async()=>{
    try{const r=await readCommunitySeats();setReply(r.seats);setCanWrite(r.canWrite);setError('');}
    catch(e){setError(`자리를 읽지 못했습니다. ${e instanceof Error?e.message:''}`);}
    finally{setLoaded(true);}
  },[]);
  useEffect(()=>{void load();void loadSchedule();},[load,loadSchedule]);

  const members=useMemo<SeatMember[]>(()=>{
    const list:SeatMember[]=[];
    if(devices?.deviceId)list.push({deviceId:devices.deviceId,name:selfName||'이 기기',canLead:true});
    for(const d of devices?.devices??[])if(!list.some(m=>m.deviceId===d.deviceId))
      list.push({deviceId:d.deviceId,name:d.displayName,canLead:d.platform!=='win32'&&d.platform!=='linux'});
    return list;
  },[devices,selfName]);
  const nameOf=(deviceId:string|null)=>{
    if(!deviceId)return null;
    const m=members.find(x=>x.deviceId===deviceId);
    if(!m)return '목록에 없는 기기';
    const name=communityDeviceShortName(m.name);
    return deviceId===devices?.deviceId?(selfName?`${name} · ${selfLabel}`:selfLabel):name;
  };
  const seats=reply?.seats??[];
  const unseated=members.filter(m=>!seats.some(s=>s.deviceId===m.deviceId));
  const {proposals,clashes}=useMemo(()=>proposeSeats(members,seats,reply?.retired??[]),[members,seats,reply?.retired]);

  const apply=async(writes:SeatWrite[],said:string)=>{
    if(busy)return;
    setBusy(true);setError('');setNote('');setWaitUntil(Date.now()+OWNER_SHEET_SECONDS*1000);
    try{
      const r=await writeCommunitySeats(writes);
      if(r.seats)setReply(r.seats);
      if(r.failed)setError(`${r.done?`${r.done}건은 바꿨고, `:''}${r.failed.error}`);
      else setNote(said);
      if(writes.some(w=>w.operation==='hall-schedule-save'))await loadSchedule();
      else if(!r.seats||r.failed)await load();
    }catch(e){setError(e instanceof Error?e.message:'자리를 바꾸지 못했습니다.');}
    finally{setBusy(false);setWaitUntil(null);}
  };

  const senior=seniorState(reply);
  const choices=reply?candidateChoices(reply,members):[];
  // An unsaved order outlives leaving the screen (2026-11-29: re-opening 「자리·선임」 dropped the filled-in order and left
  // 「순서 저장」 dimmed); it is dropped once the saved order changes underneath it.
  const [order,setOrderState]=useState<string[]|null>(null);
  const setOrder=(next:string[]|null)=>{setOrderState(next);unsavedOrder=next&&reply?{order:next,revision:reply.senior.revision}:null;};
  const candidates=order??reply?.senior.candidates??[];
  useEffect(()=>{
    if(!reply)return;
    if(unsavedOrder?.revision===reply.senior.revision)setOrderState(unsavedOrder.order);
    else{unsavedOrder=null;setOrderState(null);}
  },[reply?.senior.revision]);
  const move=(i:number,by:number)=>{const next=[...candidates];const [x]=next.splice(i,1);next.splice(i+by,0,x!);setOrder(next);};
  const seatById=(id:string)=>seats.find(s=>s.seatId===id)??null;

  const [adding,setAdding]=useState({number:'',alias:'',deviceId:''});
  const addNumber=Number(adding.number);
  const addValid=Number.isInteger(addNumber)&&addNumber>=1&&addNumber<=99&&!seats.some(s=>s.number===addNumber);

  return <section className="rooms-pane" data-testid="rooms-seats">
    <header className="rooms-pane__head"><div className="rooms-pane__title"><h2>자리·선임</h2>
      <p className="rooms-pane__sub">기기를 교체해도 3호는 3호로 남습니다. 자리를 변경하려면 설치한 Mac 앱에서 Touch ID나 Mac 암호로 확인합니다.</p></div></header>
    <div className="rooms-pane__body rooms-seats">
      {!loaded&&<p className="rooms-hint">자리를 읽고 있습니다…</p>}
      {loaded&&!reply&&!error&&<p className="rooms-hint" data-testid="rooms-seats-outside">커뮤니티에 입장해야 자리를 볼 수 있습니다.</p>}
      {loaded&&reply&&!canWrite&&<p className="rooms-hint" data-testid="rooms-seats-readonly">이 실행에서는 볼 수만 있습니다. 설치한 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인하고 바꿀 수 있습니다.</p>}
      {error&&<p className="rooms-hint rooms-hint--error" role="alert" data-testid="rooms-seats-error">{error}</p>}
      {note&&<p className="rooms-hint" role="status" data-testid="rooms-seats-note">{note}</p>}
      {busy&&waitUntil!==null&&<p className="rooms-hint" role="status" data-testid="rooms-seats-waiting">{secondsLeft>0
        ?`본인 확인 창(Touch ID·Mac 암호)을 기다리고 있습니다 — ${secondsLeft}초 안에 승인해 주세요. 창이 안 보이면 다른 창 뒤를 확인하세요.`
        :'확인 결과를 기다리고 있습니다…'}</p>}

      {reply&&<>
        <p className="rooms-seats__senior" data-testid="rooms-seats-senior">{senior.state==='off'?'선임 후보가 없습니다 — @ 없는 글은 물을 수 있는 OPS 모두에게 갑니다.'
          :senior.state==='asleep'?'선임 후보가 모두 꺼져 있습니다 — @ 없는 글은 보내지 않고 알려 드립니다.'
          :`지금 선임: ${senior.seat?seatLabel(senior.seat):nameOf(senior.deviceId)}${senior.seat&&senior.self?` · ${selfLabel}`:''}`}</p>

        {proposals.length>0&&<div className="rooms-seats__proposal" data-testid="rooms-seats-proposal">
          <p>지금 이름에서 읽은 자리입니다. 맞으면 한 번에 만듭니다.</p>
          <ul>{proposals.map(p=><li key={p.deviceId}>{p.number}호{p.alias?` · ${p.alias}`:''} ← {communityDeviceShortName(p.name)}</li>)}</ul>
          <button type="button" className="rooms-button rooms-button--primary" data-testid="rooms-seats-propose" disabled={busy||!canWrite}
            onClick={()=>void apply(createWrites(proposals),`자리 ${proposals.length}개를 만들었습니다.`)}>제안대로 자리 만들기 (Touch ID)</button>
        </div>}
        {clashes.length>0&&<p className="rooms-hint" data-testid="rooms-seats-clash">이름이 같은 번호를 쓰는 기기는 직접 앉혀 주세요: {clashes.join(' · ')}</p>}

        <table className="rooms-seats__table" data-testid="rooms-seats-table"><thead><tr><th>자리</th><th>기기</th><th>바꾸기</th></tr></thead>
          <tbody>{seats.length===0&&<tr><td colSpan={3} className="rooms-hint">아직 자리가 없습니다.</td></tr>}
            {seats.map(seat=><SeatRow key={seat.seatId} seat={seat} device={nameOf(seat.deviceId)} unseated={unseated} busy={busy||!canWrite}
              onWrite={(w,said)=>void apply([w],said)}/>)}</tbody></table>

        <form className="rooms-seats__add" data-testid="rooms-seats-add" onSubmit={e=>{e.preventDefault();if(addValid)void apply([addWrite(addNumber,adding.alias,adding.deviceId||null)],`${addNumber}호를 만들었습니다.`).then(()=>setAdding({number:'',alias:'',deviceId:''}));}}>
          <label>번호<input inputMode="numeric" aria-label="새 자리 번호" value={adding.number} onChange={e=>setAdding({...adding,number:e.target.value.replace(/\D/g,'').slice(0,2)})}/></label>
          <label>별칭<input aria-label="새 자리 별칭" maxLength={40} value={adding.alias} onChange={e=>setAdding({...adding,alias:e.target.value})}/></label>
          <label>기기<select aria-label="새 자리에 앉힐 기기" value={adding.deviceId} onChange={e=>setAdding({...adding,deviceId:e.target.value})}>
            <option value="">비워 두기</option>{unseated.map(m=><option key={m.deviceId} value={m.deviceId}>{communityDeviceShortName(m.name)}</option>)}</select></label>
          <button type="submit" className="rooms-button" disabled={busy||!canWrite||!addValid}>자리 추가</button>
        </form>

        <div className="rooms-seats__candidates" data-testid="rooms-seats-candidates">
          <h3>선임 후보 순서</h3>
          <p className="rooms-hint">켜져 있는 첫 후보가 선임입니다. 앞 후보가 다시 켜지면 다음 갱신에 넘겨받습니다. Windows는 후보가 될 수 없습니다.</p>
          <ol>{candidates.map((id,i)=>{const seat=seatById(id);return <li key={id} data-testid="rooms-seats-candidate">
            <span>{seat?seatLabel(seat):'없어진 자리'}{seat?.deviceId?` — ${nameOf(seat.deviceId)}`:' — 비어 있음'}</span>
            <button type="button" className="rooms-link" disabled={i===0} onClick={()=>move(i,-1)}>위로</button>
            <button type="button" className="rooms-link" disabled={i===candidates.length-1} onClick={()=>move(i,1)}>아래로</button>
            <button type="button" className="rooms-link" onClick={()=>setOrder(candidates.filter(c=>c!==id))}>빼기</button></li>;})}</ol>
          {choices.filter(s=>!candidates.includes(s.seatId)).map(s=><button key={s.seatId} type="button" className="rooms-button" data-testid="rooms-seats-candidate-add"
            onClick={()=>setOrder([...candidates,s.seatId])}>{seatLabel(s)} 후보로</button>)}
          <button type="button" className="rooms-button rooms-button--primary" data-testid="rooms-seats-candidates-save" disabled={busy||!canWrite||order===null}
            onClick={()=>reply&&void apply([candidatesWrite(reply,candidates)],'선임 후보 순서를 저장했습니다.')}>순서 저장 (Touch ID)</button>
        </div>

        {schedule!==undefined&&<HallReportScheduleForm key={schedule?.revision??'default'} schedule={schedule}
          disabled={busy||!canWrite} onSave={args=>void apply([{operation:'hall-schedule-save',args}],'정기 업무보고 시각을 저장했습니다.')}/>}

        {reply.retired.length>0&&<div className="rooms-seats__retired" data-testid="rooms-seats-retired"><h3>자리에서 물러난 기기</h3>
          <ul>{reply.retired.map(r=><li key={r.deviceId+r.retiredAt}>옛 {r.number}호 기기 — {nameOf(r.deviceId)} · 이 기기의 답이 아직 오면 그 기기 방에 남고, 새 {r.number}호로 다시 보내지 않습니다.</li>)}</ul></div>}
      </>}
    </div>
  </section>;
}

const scheduleTime=(minutes:number)=>`${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
function HallReportScheduleForm({schedule,disabled,onSave}:{schedule:HallReportSchedule|null;disabled:boolean;onSave:(args:Record<string,unknown>)=>void}){
  const [times,setTimes]=useState((schedule?.reportMinutes??[0,360,720,1080]).map(scheduleTime).join(', '));
  const [zone,setZone]=useState(()=>schedule?.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone);
  const values=times.split(',').map(time=>time.trim());
  const reportMinutes=values.map(time=>{
    if(!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time))return NaN;
    const [hour,minute]=time.split(':').map(Number);
    return hour!*60+minute!;
  }).sort((a,b)=>a-b);
  const timeZone=zone.trim();
  const valid=reportMinutes.length<=24&&reportMinutes.every(Number.isInteger)&&new Set(reportMinutes).size===reportMinutes.length
    &&timeZone.length>0&&timeZone.length<=64;
  return <form className="rooms-seats__candidates" data-testid="rooms-hall-schedule" onSubmit={event=>{
    event.preventDefault();
    if(valid&&!disabled)onSave({expectedRevision:schedule?.revision??null,timeZone,reportMinutes});
  }}>
    <h3>정기 업무보고 시각</h3>
    <p className="rooms-hint">이 커뮤니티의 선임 Mac이 아래 시각마다 지난 6시간과 이후 계획을 보고합니다. 지정 일정을 읽을 수 있는 Mac이 선임을 맡습니다.</p>
    <div className="rooms-seats__add">
      <label>매일 보고 시각<input value={times} maxLength={166} onChange={event=>setTimes(event.target.value)}
        placeholder="06:00, 12:00, 18:00" disabled={disabled}/></label>
      <label>시간대<input value={zone} maxLength={64} onChange={event=>setZone(event.target.value)}
        placeholder="Asia/Seoul" disabled={disabled}/></label>
      <button type="submit" className="rooms-button rooms-button--primary" disabled={disabled||!valid}>보고 시각 저장 (Touch ID)</button>
    </div>
    {!valid&&<p className="rooms-hint">시각을 24시간제로 입력하고 쉼표로 구분하세요. 같은 시각은 한 번만 입력하세요.</p>}
  </form>;
}

function SeatRow({seat,device,unseated,busy,onWrite}:{seat:CommunitySeat;device:string|null;unseated:readonly SeatMember[];busy:boolean;onWrite:(w:SeatWrite,said:string)=>void}){
  const [alias,setAlias]=useState(seat.alias??'');
  useEffect(()=>{setAlias(seat.alias??'');},[seat.alias]);
  return <tr data-testid="rooms-seat" data-seat={seat.number}>
    <td><strong>{seat.number}호</strong>
      <input className="rooms-seats__alias" aria-label={`${seat.number}호 별칭`} maxLength={40} value={alias} placeholder="별칭" onChange={e=>setAlias(e.target.value)}/>
      {alias.trim()!==(seat.alias??'')&&<button type="button" className="rooms-link" disabled={busy} onClick={()=>onWrite(aliasWrite(seat,alias),`${seat.number}호 별칭을 바꿨습니다.`)}>별칭 저장</button>}</td>
    <td>{device??<span className="rooms-hint">비어 있음</span>}</td>
    <td className="rooms-seats__actions">
      <select aria-label={`${seat.number}호에 앉힐 기기`} disabled={busy||unseated.length===0} value="" onChange={e=>{if(e.target.value)onWrite(assignWrite(seat,e.target.value),`${seat.number}호에 다른 기기를 앉혔습니다.`);}}>
        <option value="">{seat.deviceId?'다른 기기로 바꾸기…':'기기 앉히기…'}</option>
        {unseated.map(m=><option key={m.deviceId} value={m.deviceId}>{communityDeviceShortName(m.name)}</option>)}</select>
      {seat.deviceId?<button type="button" className="rooms-link" disabled={busy} onClick={()=>onWrite(vacateWrite(seat),`${seat.number}호를 비웠습니다.`)}>비우기</button>
        :<button type="button" className="rooms-link" disabled={busy} onClick={()=>onWrite(removeWrite(seat),`${seat.number}호를 없앴습니다.`)}>자리 없애기</button>}
    </td>
  </tr>;
}
