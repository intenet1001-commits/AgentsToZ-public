import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Terminal} from '@xterm/xterm';
import type {AiTerminalTransport} from './aiTerminalClient';
import {aiTerminalSnapshotUnsupported, type AiTerminalSummary} from './aiTerminalProtocol';

export function BrowserHubChatOutput({session, terminal, visible, lang}: {
  session: AiTerminalSummary;
  terminal: AiTerminalTransport;
  visible: boolean;
  lang: string;
}) {
  const [output, setOutput] = useState('');
  const [failed, setFailed] = useState(false);
  const [ended, setEnded] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const {id, targetId, agent} = session;

  useLayoutEffect(() => {
    if (followEnd.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output]);

  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let cursor = 0;
    let snapshot = true;
    let screen: Terminal | undefined;
    let releaseWrite: (() => void) | undefined;

    const read = async () => {
      if (stopped) return;
      let delay = 1200;
      try {
        if (!document.hidden) {
          const answer = await terminal({
            operation:'read', requestId:crypto.randomUUID(), sessionId:id, after:cursor,
            ...(snapshot ? {snapshot:true as const} : {}),
          });
          if (stopped) return;
          const bound = answer.session;
          if (!bound || bound.id !== id || bound.targetId !== targetId || bound.agent !== agent) {
            throw new Error('The selected Workroom could not be confirmed.');
          }
          setFailed(false);
          setEnded(bound.state === 'exited');
          screen ??= new Terminal({cols:bound.cols, rows:bound.rows, scrollback:150, allowProposedApi:true});
          if (screen.cols !== bound.cols || screen.rows !== bound.rows) screen.resize(bound.cols, bound.rows);
          if (answer.truncated) {
            screen.reset();
            setOutput('');
          }
          const chunks = (answer.chunks ?? []).filter(chunk => chunk.seq > cursor);
          if (chunks.length) {
            const activeScreen = screen;
            await new Promise<void>(resolve => {
              releaseWrite = resolve;
              activeScreen.write(chunks.map(chunk => chunk.text).join(''), resolve);
            });
            releaseWrite = undefined;
            if (stopped) return;
            const buffer = activeScreen.buffer.active;
            const lines: string[] = [];
            for (let row = 0; row < buffer.length; row++) {
              const line = buffer.getLine(row);
              if (!line) continue;
              const text = line.translateToString(!buffer.getLine(row + 1)?.isWrapped);
              if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
              else lines.push(text);
            }
            setOutput(lines.join('\n').trimEnd());
          }
          cursor = answer.nextCursor ?? cursor;
          snapshot = snapshot && !!answer.hasMore;
          if (bound.state === 'exited' && !answer.hasMore) return;
          if (answer.hasMore) delay = 100;
        }
      } catch (error) {
        if (stopped) return;
        if (snapshot && aiTerminalSnapshotUnsupported(error)) {
          snapshot = false;
          delay = 0;
        } else {
          setFailed(true);
          delay = 3500;
        }
      }
      if (!stopped) timer = setTimeout(read, delay);
    };
    void read();
    return () => { stopped = true; clearTimeout(timer); releaseWrite?.(); screen?.dispose(); };
  }, [agent, id, targetId, terminal, visible]);

  const ko = lang === 'ko';
  return <div className="browser-hub-chat-output" data-testid="browser-hub-chat-output"
    aria-label={ko ? '워크룸 응답' : 'Workroom output'} role="region" tabIndex={0} ref={log}
    onScroll={event=>{
      const node = event.currentTarget;
      followEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
    }}>
    {failed && <p role="status">{ko ? '워크룸 응답을 확인하는 중입니다.' : 'Checking the Workroom connection.'}</p>}
    {ended && <p role="status">{ko ? '이 워크룸이 종료됐습니다.' : 'This Workroom has ended.'}</p>}
    {output ? <pre>{output}</pre> : !failed && !ended && <p>{ko ? '응답을 기다리는 중입니다.' : 'Waiting for a response.'}</p>}
  </div>;
}
