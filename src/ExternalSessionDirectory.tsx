import React,{useEffect,useRef,useState} from 'react';
import {ArrowUpRight} from 'lucide-react';
import {contextSessionApiBase,navigateContextSession} from './contextSessionClient';
import {visibleContextSessions} from './contextSessionVisibility';
import {withoutDismissedContextSessions,useContextDismissals} from './contextSessionCleanup';
import type {ContextSession} from './contextSessionMemoryPath';

const MAX_ROWS = 20;
const agentLabel = (session:ContextSession) => session.sourceAgent === 'claude' ? 'Claude Code' : 'Codex';
const rowTitle = (session:ContextSession) => session.threadTitle?.trim() || agentLabel(session);

export function ExternalSessionDirectory({visible,query}:{visible:boolean;query:string}) {
  const [expanded,setExpanded]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const [sessions,setSessions]=useState<ContextSession[]|null>(null);
  const [readError,setReadError]=useState('');
  const [opening,setOpening]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  const lock=useRef(false);
  const dismissals=useContextDismissals();

  useEffect(()=>{
    if(!visible||!expanded)return;
    const request=new AbortController();
    setReadError('');
    let closed=false;
    const timeout=setTimeout(()=>request.abort(),12_000);
    void (async()=>{
      try {
        const response=await fetch(`${contextSessionApiBase()}/api/context-usage`,{signal:request.signal});
        const body=await response.json();
        if(!response.ok||!Array.isArray(body.sessions))throw Error('이 Mac의 외부 세션 목록을 확인하지 못했습니다.');
        if(!closed)setSessions(body.sessions);
      } catch(error) {
        if(!closed)setReadError(error instanceof Error ? error.message : '외부 세션 목록을 확인하지 못했습니다.');
      } finally {clearTimeout(timeout);}
    })();
    return()=>{closed=true;clearTimeout(timeout);request.abort();};
  },[visible,expanded,refresh]);

  const search=query.trim().toLocaleLowerCase();
  const rows=withoutDismissedContextSessions(visibleContextSessions(sessions),dismissals)
    .filter(session=>!session.workroomSessionId&&['claude','codex'].includes(session.sourceAgent)&&session.navigation
      &&[rowTitle(session),agentLabel(session),session.surfaceLabel].join(' ').toLocaleLowerCase().includes(search))
    .slice(0,MAX_ROWS);

  async function open(session:ContextSession) {
    if(lock.current||!session.navigation?.available||!session.navigation.exact)return;
    lock.current=true;setOpening(session.sessionId);setNotice('');
    try {
      const result=await navigateContextSession(session);
      setNotice(result.exact ? (result.message||'기존 세션의 창을 열었습니다.') : '개별 세션의 창을 확인하지 못했습니다.');
    } catch(error) {
      setNotice(error instanceof Error ? error.message : '기존 세션의 창을 열지 못했습니다.');
    } finally {lock.current=false;setOpening(null);}
  }

  return <details className="session-directory-saved" data-testid="session-directory-external" onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>외부 앱 세션</summary>
    {expanded&&<div className="session-directory-project-body">
      <button type="button" className="session-directory-button" onClick={()=>setRefresh(value=>value+1)}>외부 세션 새로고침</button>
      {readError&&<p role="alert">{readError}</p>}
      {!sessions&&!readError&&<p role="status">외부 세션을 불러오는 중…</p>}
      {sessions&&!rows.length&&!readError&&<p>표시할 외부 앱 세션이 없습니다.</p>}
      {rows.map(session=>{const exact=session.navigation?.available&&session.navigation.exact;
        const description=`${agentLabel(session)} · ${session.surfaceLabel||'창 미확인'}`;
        return exact?<button key={`${session.sourceAgent}:${session.sessionId}`} data-testid="session-directory-external-open" type="button" className="session-directory-row" disabled={!!opening||!!readError} onClick={()=>void open(session)}>
          <span className="session-directory-row-text"><strong>{rowTitle(session)}</strong><small>{description}</small></span><ArrowUpRight size={15}/>
        </button>:<div key={`${session.sourceAgent}:${session.sessionId}`} className="session-directory-row">
          <span className="session-directory-row-text"><strong>{rowTitle(session)}</strong><small>{description} · {session.navigation?.detail||'개별 창을 확인할 수 없습니다.'}</small></span>
        </div>;
      })}
      {notice&&<p role="status" className="session-directory-notice">{notice}</p>}
    </div>}
  </details>;
}
