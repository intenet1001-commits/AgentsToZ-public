/**
 * 「시간순」 — the 대화 세션 tab's second view (#4, 2026-12-06): every session on every listed device and this Mac's saved
 * conversations as one list, newest first, under 오늘 · 어제 · 이번 주 · 이전 (src/sessionHistoryModel.ts).
 *
 * Nothing here opens a session by itself: a live row goes back to the tab's `openSession` (fresh device read, owner check,
 * draft kept); a saved row's press opens its review (`resume.review`, which starts nothing) and only the review's
 * 「이어 열기」 executes — its receipt kept first, an unknown outcome never sent again (src/WorkroomConversationPanel.tsx).
 * A receipt left from an earlier resume is checked with one `resume.status` for the same request id.
 *
 * Saved conversations exist for this Mac only: the community refuses history reads by design, and the list says so.
 */
import React,{useCallback,useEffect,useRef,useState} from 'react';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import type {WorkroomActivityView} from './workroomActivityProtocol';
import type {WorkroomConversation,WorkroomHistoryResult} from './workroomConversationProtocol';
import {WORKROOM_RESUME_UNSETTLED_REASON} from './workroomConversationProtocol';
import {pendingWorkroomResumes,workroomResumeStorage,settleHeldWorkroomResume,type PendingWorkroomResume} from './workroomConversationClient';
import {SavedConversationTurns,executeWorkroomConversationResume,reviewWorkroomConversation,useWorkroomConversationPages} from './WorkroomConversationPanel';
import {workroomRequestPreviews} from './workroomRequestPreview';
import {lastWorkroomTurnChanges} from './workroomTurnChangesClient';
import {sessionDirectoryDeviceKey,type SessionDirectorySnapshot} from './workroomSessionDirectoryModel';
import {SESSION_HISTORY_STATUS_LABEL,sessionHistoryEmpty,sessionHistoryGroups,sessionHistoryLoading,sessionHistoryProblems,sessionHistoryRelative,sessionHistoryRows,sessionHistoryScopeNote,type SessionHistoryRow,type SessionHistorySavedRow} from './sessionHistoryModel';
import {sessionHoverCard,type SessionHoverCardInput} from './sessionHoverCardModel';
import {thisDevice,useSessionHoverCards} from './SessionHoverCard';
import './SessionHistoryList.css';

/** Rows drawn per 「더 보기」, the same as a saved-conversation page. */
export const SESSION_HISTORY_PAGE=50;
export const SESSION_HISTORY_REMOTE_NOTE='다른 기기의 저장된 대화는 그 기기에서만 볼 수 있습니다';
export const SESSION_HISTORY_OFFLINE_NOTE='다른 기기는 커뮤니티에 들어가면 함께 보입니다';

type Review=NonNullable<WorkroomHistoryResult['review']>;
type ReviewState={recordId:string;kind:'checking'}|{recordId:string;kind:'review';review:Review}|{recordId:string;kind:'held';receipt:PendingWorkroomResume}|{recordId:string;kind:'message';text:string};

export interface SessionHistoryListProps {
  visible:boolean;
  snapshots:readonly SessionDirectorySnapshot[];
  filter:string;
  query:string;
  activity:ReadonlyMap<string,WorkroomActivityView>;
  titles:ReadonlyMap<string,string>;
  opening:string;
  now:number;
  /** Community Macs that missed their heartbeats, by endpoint (the 기기별 view's own rule). */
  stale:Readonly<Record<string,string>>;
  /** Whether this Mac is inside the community: true/false from the last roster read, null when unknown or failed. */
  communityInside?:boolean|null;
  onOpenLive:(snapshot:SessionDirectorySnapshot,session:AiTerminalSummary,savedTitle?:string,newWindow?:boolean)=>void|Promise<void>;
  onRefreshDevice:(key:string)=>void;
  /** A saved conversation another screen asked for: its review opens (never an execute). */
  focusConversation?:{id:string;nonce:number}|null;
  onFocusConsumed?:(found:boolean)=>void;
}

const heldReceipt=(store:string,recordId:string)=>{
  try{return {receipt:pendingWorkroomResumes(workroomResumeStorage()).find(item=>item.conversationId===recordId&&item.storeInstanceId===store),readable:true};}
  catch{return {receipt:undefined,readable:false};}
};

export function SessionHistoryList(props:SessionHistoryListProps){
  const pages=useWorkroomConversationPages(props.visible);
  const local=props.snapshots.find(snapshot=>snapshot.device.local);
  const previews=local?workroomRequestPreviews():undefined;
  const rows=sessionHistoryRows({snapshots:props.snapshots,records:pages.loaded?pages.records:null,activity:props.activity,titles:props.titles,previews,query:props.query,filter:props.filter});
  // Not `useIncrementalRender`: its limit is clamped to the rows read so far, so a 「더 보기」 that also reads the next
  // saved page would leave the new rows behind a second click. This window grows by a page and restarts on a new search.
  const shownKey=`${props.filter}:${props.query}`;
  const [shown,setShown]=useState({key:shownKey,limit:SESSION_HISTORY_PAGE});
  const limit=shown.key===shownKey?shown.limit:SESSION_HISTORY_PAGE;
  useEffect(()=>{setShown(current=>current.key===shownKey?current:{key:shownKey,limit:SESSION_HISTORY_PAGE});},[shownKey]);
  const groups=sessionHistoryGroups(rows.slice(0,limit),props.now);
  const [review,setReview]=useState<ReviewState|null>(null);
  const [turnsShown,setTurnsShown]=useState('');
  const [busy,setBusy]=useState('');
  const busyRef=useRef(false);
  const hover=useSessionHoverCards({placement:'below'});
  const listRef=useRef<HTMLDivElement>(null);

  const run=useCallback(async(recordId:string,job:()=>Promise<void>)=>{
    if(busyRef.current)return;busyRef.current=true;setBusy(recordId);
    try{await job();}catch(error){setReview({recordId,kind:'message',text:error instanceof Error?error.message:String(error)});}
    finally{busyRef.current=false;setBusy('');}
  },[]);
  // A press on a saved row: its review only — `resume.review` starts nothing. A receipt kept from an earlier resume is
  // checked first, never sent again.
  const openReview=useCallback((record:WorkroomConversation)=>{
    const store=pages.store;
    if(!store)return;
    const held=heldReceipt(store,record.id);
    if(!held.readable){setReview({recordId:record.id,kind:'message',text:'보관한 재개 요청을 확인하지 못했습니다. 현재 터미널과 세션 목록을 먼저 확인하세요.'});return;}
    if(held.receipt){setReview({recordId:record.id,kind:'held',receipt:held.receipt});return;}
    setReview({recordId:record.id,kind:'checking'});
    void run(record.id,async()=>{setReview({recordId:record.id,kind:'review',review:await reviewWorkroomConversation(store,record)});});
  },[pages.store,run]);
  const opened=async(record:WorkroomConversation,session:AiTerminalSummary)=>{
    setReview(null);void pages.reload();
    if(local)await props.onOpenLive(local,session,record.title||undefined);
  };
  const execute=(record:WorkroomConversation,checked:Review)=>run(record.id,async()=>{
    const outcome=await executeWorkroomConversationResume(pages.store,record,checked);
    if(outcome.kind==='opened'){await opened(record,outcome.session);return;}
    if(outcome.kind==='review'){setReview({recordId:record.id,kind:'review',review:outcome.review});return;}
    setReview({recordId:record.id,kind:'message',text:outcome.message});
    if(outcome.kind==='done')void pages.reload();
  });
  const check=(record:WorkroomConversation,receipt:PendingWorkroomResume)=>run(record.id,async()=>{
    const settled=await settleHeldWorkroomResume(workroomResumeStorage(),receipt);
    if(settled.kind==='opened'){await opened(record,settled.session);return;}
    setReview({recordId:record.id,kind:'message',text:settled.kind==='done'?'이 요청은 이미 실행됐습니다. 세션 목록을 확인하세요.'
      :settled.kind==='rejected'?'이전 재개는 CLI를 실행하기 전에 중단됐습니다. 다시 고르면 검토합니다.'
      :settled.kind==='not-recorded'?'이전 재개 요청은 실행된 기록이 없습니다. 「기기별」 보기의 저장된 대화에서 다시 검토할 수 있습니다.'
      :'이전 재개 결과가 아직 확정되지 않았습니다. 요청을 다시 보내지 않았습니다.'});
    if(settled.kind==='done'||settled.kind==='rejected')void pages.reload();
  });

  // Another screen asked for this saved conversation: its review opens once the page holding it has been read. A row past
  // the drawn window grows the window to it first (review B-4), so the review is never opened out of sight; the row is
  // focused once it is drawn.
  const focus=props.focusConversation;
  const focusRow=useRef<string|null>(null);
  useEffect(()=>{
    if(!focus||!props.visible||!pages.loaded)return;
    const index=rows.findIndex(item=>item.kind==='saved'?item.record.id===focus.id:item.record?.id===focus.id);
    const target=index<0?undefined:rows[index]!;
    if(target){
      const needed=Math.ceil((index+1)/SESSION_HISTORY_PAGE)*SESSION_HISTORY_PAGE;
      setShown(current=>{const prior=current.key===shownKey?current.limit:SESSION_HISTORY_PAGE;return prior>=needed&&current.key===shownKey?current:{key:shownKey,limit:Math.max(prior,needed)};});
      if(target.kind==='saved')openReview(target.record);
      focusRow.current=target.key;
    }
    props.onFocusConsumed?.(!!target);
  },[focus?.nonce,props.visible,pages.loaded]); // eslint-disable-line react-hooks/exhaustive-deps -- once per request
  useEffect(()=>{
    const key=focusRow.current;if(!key)return;
    const element=listRef.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`);
    if(element){focusRow.current=null;element.focus();}
  });

  const cardOf=(row:SessionHistoryRow):SessionHoverCardInput=>{
    const base={title:row.title,project:row.project,worktree:row.worktree,device:row.local?{local:true as const}:{local:false as const,label:row.deviceLabel},branch:row.branch};
    if(row.kind==='saved')return {...base,kind:'saved',stateLabel:SESSION_HISTORY_STATUS_LABEL.saved,at:row.record.updatedAt||row.record.createdAt,account:row.record.accountLabel};
    return {...base,kind:'live',stateLabel:row.presentation.label,at:row.session.createdAt,activity:row.activity??null,
      turnChanges:row.local?lastWorkroomTurnChanges(row.session.id):null,account:row.session.accountLabel,...(row.local?{hint:'⌥ 클릭: 새 창으로'}:{})};
  };
  const snapshotOf=(row:SessionHistoryRow)=>props.snapshots.find(snapshot=>sessionDirectoryDeviceKey(snapshot.device)===row.deviceKey);
  const empty=sessionHistoryEmpty(rows,{observed:!!local?.observedAt,failed:!!local?.error,savedLoaded:pages.loaded,query:props.query});
  const loading=sessionHistoryLoading(props.snapshots)||pages.loading;
  // Every device whose read failed, this Mac included (review B-3), with its 「다시 확인」 — as the 기기별 view says it.
  const problems=sessionHistoryProblems(props.snapshots,props.stale);
  // Saved pages matter only where this Mac's rows are shown. One 「더 보기」 draws the next 50 rows and, at the end of what
  // was read, reads the next saved page (never on a timer or a scroll).
  const savedMore=pages.hasMore&&(props.filter==='all'||props.filter==='local');
  const canMore=limit<rows.length||savedMore;
  const more=()=>{setShown({key:shownKey,limit:limit+SESSION_HISTORY_PAGE});if(savedMore&&limit+SESSION_HISTORY_PAGE>=rows.length)void pages.more();};

  const reviewFor=(row:SessionHistorySavedRow)=>{
    if(review?.recordId!==row.record.id)return null;
    const record=row.record,working=busy===record.id;
    const close=<button type="button" className="session-directory-button session-directory-button--ghost" data-testid="session-history-review-close" disabled={working} onClick={()=>setReview(null)}>닫기</button>;
    return <div className="session-history-review" role="region" aria-label={`${row.title} 이어 열기 검토`} data-testid="session-history-review" aria-busy={working||undefined}>
      {review.kind==='checking'&&<p role="status">이어 열 수 있는지 확인하는 중…</p>}
      {review.kind==='held'&&<><p>이전 재개 결과를 먼저 확인하세요. 요청은 다시 보내지 않습니다.</p><div className="session-history-review-actions">
        <button type="button" className="session-directory-button session-directory-button--primary" data-testid="session-history-check" disabled={working} onClick={()=>void check(record,review.receipt)}>재개 결과 확인</button>{close}</div></>}
      {review.kind==='review'&&(review.review.available
        ?<><p>{row.project} · {record.agent} — 같은 대화를 이어 엽니다. 이어 열면 이 Mac에서 CLI가 다시 시작됩니다.</p><div className="session-history-review-actions">
          <button type="button" className="session-directory-button session-directory-button--primary" data-testid="session-history-resume" disabled={working} onClick={()=>void execute(record,review.review)}>이어 열기</button>{close}</div></>
        :<><p>{review.review.reason||'지금은 이 대화를 이어 열 수 없습니다.'}</p>{review.review.reason===WORKROOM_RESUME_UNSETTLED_REASON&&<p className="session-directory-footnote">「기기별」 보기의 저장된 대화에서 확인할 수 있습니다.</p>}<div className="session-history-review-actions">{close}</div></>)}
      {review.kind==='message'&&<><p role="status" data-testid="session-history-review-message">{review.text}</p><div className="session-history-review-actions">{close}</div></>}
    </div>;
  };

  return <div className="session-history" data-testid="session-history" ref={listRef}>
    <p className="session-history-note" data-testid="session-history-scope-note">{sessionHistoryScopeNote({remote:props.snapshots.some(snapshot=>!snapshot.device.local),inside:props.communityInside??null})==='join'?SESSION_HISTORY_OFFLINE_NOTE:SESSION_HISTORY_REMOTE_NOTE}</p>
    {problems.map(snapshot=>{
      const key=sessionDirectoryDeviceKey(snapshot.device),lastSeen=snapshot.device.local?undefined:props.stale[snapshot.device.endpointId];
      return <p key={key} className="session-directory-notice" role="status" data-testid="session-history-device-problem">
        {snapshot.error?<>{snapshot.device.label} 확인 실패: {snapshot.error}{snapshot.observedAt?' 이전 목록을 표시합니다.':''} </>:<>{snapshot.device.label}이(가) 응답하지 않습니다({lastSeen}). </>}
        <button type="button" className="session-directory-button" onClick={()=>props.onRefreshDevice(key)}>다시 확인</button></p>;
    })}
    {pages.error&&<p className="session-directory-notice" role="status" data-testid="session-history-saved-error">저장된 대화를 불러오지 못했습니다 · <button type="button" className="session-directory-button" data-testid="session-history-saved-retry" disabled={pages.loading} onClick={()=>void pages.reload()}>다시 시도</button></p>}
    {loading&&rows.length>0&&<p className="session-history-loading" role="status">세션을 불러오는 중…</p>}
    {empty==='loading'&&<p role="status">세션을 불러오는 중…</p>}
    {empty==='unknown'&&!pages.error&&<p role="status">저장된 대화를 불러오는 중…</p>}
    {empty==='none'&&<p className="session-history-empty" data-testid="session-history-empty">아직 작업 세션이 없습니다 — 「새 세션」으로 시작하세요</p>}
    {empty==='no-match'&&<p className="session-history-empty" data-testid="session-history-empty">‘{props.query.trim()}’와 맞는 세션이 없습니다</p>}
    {groups.map(group=><section key={group.id} className="session-history-group" data-testid="session-history-group" data-group={group.id} aria-label={`${group.title} ${group.rows.length}개`}>
      <h4>{group.title}</h4>
      <ul>{group.rows.map(row=>{
        const meta=[`${row.project}${row.worktree?' · 워크트리':''}`,row.local?thisDevice():row.deviceLabel,row.branch??''].filter(Boolean);
        const content=<>
          <span className="session-history-dot" data-status={row.status} aria-hidden="true"/>
          <span className="session-history-text"><span className="session-history-title" data-testid="session-history-title">{row.title}</span>
            {row.requestPreview&&<small className="session-history-preview">{row.requestPreview}</small>}
            <small className="session-history-meta" data-testid="session-history-meta">{meta.join(' · ')}</small></span>
          <span className="session-history-time" data-testid="session-history-time">{sessionHistoryRelative(row.at,props.now)}</span>
          <span className="session-history-chip" data-status={row.status} data-testid="session-history-status">{SESSION_HISTORY_STATUS_LABEL[row.status]}</span>
        </>;
        const anchor=hover.anchor(row.key,()=>sessionHoverCard(cardOf(row),{thisDevice:thisDevice(),now:props.now}));
        if(row.kind==='live'){
          const snapshot=snapshotOf(row);
          return <li key={row.key}><button type="button" className="session-history-row" data-testid="session-history-row" data-kind="live" data-row-key={row.key} data-status={row.status}
            disabled={!!props.opening||!snapshot} {...anchor} onClick={event=>{if(snapshot)void props.onOpenLive(snapshot,row.session,row.record?.title||undefined,event.altKey);}}>{content}</button></li>;
        }
        const viewing=turnsShown===row.record.id;
        return <li key={row.key} className="session-history-saved">
          <div className="session-history-saved-line">
            <button type="button" className="session-history-row" data-testid="session-history-row" data-kind="saved" data-row-key={row.key} data-status={row.status} data-conversation-id={row.record.id}
              aria-expanded={review?.recordId===row.record.id} disabled={!!busy&&busy!==row.record.id} {...anchor} onClick={()=>openReview(row.record)}>{content}</button>
            <button type="button" className="session-directory-button session-directory-button--ghost" data-testid="session-history-view" aria-expanded={viewing} onClick={()=>setTurnsShown(shown=>shown===row.record.id?'':row.record.id)}>{viewing?'접기':'보기'}</button>
          </div>
          {reviewFor(row)}
          {viewing&&<SavedConversationTurns conversationId={row.record.id} sessionId={row.record.sessionId} live={undefined} onOpen={session=>local?props.onOpenLive(local,session,row.record.title||undefined):undefined}/>}
        </li>;
      })}</ul>
    </section>)}
    {canMore&&<div className="incremental-list-more" data-testid="session-history-more"><button type="button" disabled={pages.loading} onClick={more}>더 보기 · {Math.min(limit,rows.length).toLocaleString('ko-KR')}/{rows.length.toLocaleString('ko-KR')}{savedMore?'+':''}</button></div>}
    {hover.card}
  </div>;
}
