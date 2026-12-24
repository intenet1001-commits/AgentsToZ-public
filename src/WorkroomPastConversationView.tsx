import { useCallback, useEffect, useRef, useState } from 'react';
import { RemoteWorkroomHistoryTurns } from './RemoteWorkroomHistoryTurns';
import { requestWorkroomHistory } from './workroomConversationClient';
import { WORKROOM_HISTORY_VERSION, type WorkroomConversation } from './workroomConversationProtocol';
import type { WorkroomHistoryTurns } from './workroomHistoryTurnsProtocol';
import { aiTerminalAgentLabel } from './aiTerminalAgentLabel';
import './RemoteWorkroomHistoryTurns.css';

/** M5-5: the Mac's own record of a saved conversation, every segment with its answers (the local `turns` operation). */
export async function readLocalWorkroomTurns(conversationId: string, before?: string): Promise<WorkroomHistoryTurns> {
  const result = await requestWorkroomHistory({ protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'turns', conversationId, ...(before ? { before } : {}) });
  if (!result.turns) throw new Error('대화 기록 응답을 확인하세요.');
  return result.turns;
}

/**
 * M5-5: 「지난 대화 보기」 in the terminal's place — read-only. Its 「이어 열기」 is the ⌘K finder's own resume (review →
 * execute → status, a held request is checked and never resent); the finder's words come back here as the notice.
 */
export function WorkroomPastConversationView({ record, projectLabel, onResume, onClose }: {
  record: WorkroomConversation; projectLabel: string;
  onResume: (report: (text: string) => void) => Promise<void>;
  onClose: () => void;
}) {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const box = useRef<HTMLElement>(null);
  // Opened from the rail or ⌘K: focus comes here so Escape closes it and a screen reader announces it.
  useEffect(() => { live.current = true; box.current?.focus(); return () => { live.current = false; }; }, []);
  const read = useCallback((before: string | undefined) => readLocalWorkroomTurns(record.id, before), [record.id]);
  const resume = async () => {
    if (busy) return;
    setBusy(true); setNotice('');
    try { await onResume(text => { if (live.current) setNotice(text); }); }
    finally { if (live.current) setBusy(false); }
  };
  const title = record.title || `${projectLabel} · ${aiTerminalAgentLabel(record.agent)}`;
  // Escape closes this view only: the marker and preventDefault keep a directory Workroom's dialog (its `cancel`) open.
  return <section ref={box} tabIndex={-1} className="workroom-past-view" data-testid="workroom-past-view" aria-label={`지난 대화 · ${title}`} data-workroom-local-escape=""
    // A click here is not a click on the terminal: the surface would move focus to the composer.
    onClick={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); onClose(); } }}>
    <header className="workroom-past-view-head">
      <div className="workroom-past-view-title"><strong>{title}</strong><small>{projectLabel} · {aiTerminalAgentLabel(record.agent)} · 읽기 전용</small></div>
      {record.agent !== 'hermes' && record.agent !== 'agy' && <button type="button" className="ai-terminal-btn" data-testid="workroom-past-view-resume" disabled={busy} onClick={() => void resume()}>
        {busy ? '이어 여는 중…' : '이어 열기'}</button>}
      <button type="button" className="ai-terminal-btn" data-testid="workroom-past-view-close" onClick={onClose}>닫기</button>
    </header>
    {notice && <p className="workroom-history-turns-note" role="status" data-testid="workroom-past-view-notice">{notice}</p>}
    <div className="workroom-past-view-body">
      <RemoteWorkroomHistoryTurns bare online read={read} readKey={`local:${record.id}`}/>
    </div>
  </section>;
}
