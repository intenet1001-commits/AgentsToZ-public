import React, {useCallback, useEffect, useRef, useState} from 'react';
import {requestControlProfile} from './controlProfileClient';
import type {DotLocalStatus} from './dotLocalConnection';

const button = 'min-h-11 sm:min-h-9 rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--hover)] disabled:opacity-50';
const label = {off: '연결 안 됨', pending: '첫 조회 대기 중', verified: '조회 확인됨', blocked: '확인 필요'};

export function DotLocalConnectionRow() {
  const [status, setStatus] = useState<DotLocalStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [confirm, setConfirm] = useState(false);
  const [ended, setEnded] = useState(false);
  const copyAttempt = useRef(0);
  const active = useRef<AbortController | null>(null);
  const background = useRef<AbortController | null>(null);

  const run = useCallback(async (operation: 'status' | 'connect' | 'disconnect', revision?: string) => {
    if (active.current) return;
    background.current?.abort();
    ++copyAttempt.current;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setConfirm(false);
    setError('');
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await requestControlProfile('dot-local', {operation, revision}, controller.signal);
      if (active.current !== controller) return;
      if (!response.dot || !Object.hasOwn(label, response.dot.state)) throw Error();
      setStatus(response.dot);
      setCopy('idle');
      setEnded(operation === 'disconnect' && response.dot.state === 'off');
    } catch {
      if (active.current !== controller) return;
      setStatus(null);
      setEnded(false);
      setError('연결 상태를 확인할 수 없습니다. 상태를 다시 확인하세요.');
    } finally {
      clearTimeout(timer);
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }, []);
  useEffect(() => {
    void run('status');
    return () => { ++copyAttempt.current; active.current?.abort(); active.current = null; };
  }, [run]);

  // Look for the first successful local query only while this row is visible.
  useEffect(() => {
    if (status?.state !== 'pending' || confirm || copy === 'manual') return;
    let attempts = 0;
    const timer = setInterval(async () => {
      if (++attempts >= 30) clearInterval(timer);
      if (document.hidden || active.current || background.current) return;
      const controller = new AbortController();
      background.current = controller;
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const {dot} = await requestControlProfile('dot-local', {operation: 'status'}, controller.signal);
        if (dot && Object.hasOwn(label, dot.state) && !controller.signal.aborted && !active.current && (dot.revision !== status.revision || dot.state !== 'pending')) {
          ++copyAttempt.current;
          setStatus(dot);
          setCopy('idle');
        }
      } catch { /* Preserve the disconnect button and the explicit refresh action. */ }
      finally {
        clearTimeout(timeout);
        if (background.current === controller) background.current = null;
      }
    }, 3000);
    return () => { clearInterval(timer); background.current?.abort(); };
  }, [status, confirm, copy]);

  async function copySetup() {
    if (!status?.setup) return;
    const attempt = ++copyAttempt.current;
    let copied = false;
    try { await navigator.clipboard.writeText(status.setup); copied = true; }
    catch { /* Show selectable text for WebViews that deny clipboard access. */ }
    if (attempt === copyAttempt.current) setCopy(copied ? 'copied' : 'manual');
  }

  return <div className="mt-2 min-w-0 rounded-lg border border-[var(--line)] p-3 text-xs" data-testid="dot-local">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <strong className="text-sm">ChatGPT Dot · 이 기기 조회</strong>
        <p role="status" className="mt-1 break-words">{status ? label[status.state] : busy ? '상태 확인 중…' : '상태 미확인'}
          {status?.lastUsedAt && ` · 마지막 조회 ${new Date(status.lastUsedAt).toLocaleString('ko-KR')}`}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {status?.state === 'off' && <button type="button" className={button} disabled={busy || !!status.message}
          onClick={() => void run('connect', status.revision)}>연결 시작</button>}
        {status?.setup && <button type="button" className={button} disabled={busy} onClick={() => void copySetup()}>연결 글 복사</button>}
        <button type="button" className={button} disabled={busy} onClick={() => void run('status')}>상태 확인</button>
        {status && status.state !== 'off' && !confirm && <button type="button" className={button} disabled={busy}
          onClick={() => setConfirm(true)}>연결 끊기</button>}
      </div>
    </div>
    {error && <p role="alert" className="mt-2 text-red-500">{error}</p>}
    {status?.message && <p className="mt-2">{status.message}</p>}
    {status && <div className="mt-2 space-y-1 break-words leading-relaxed">
      {confirm ? <>
        <p>이 기기의 Dot 조회를 끊으면 이전 연결 글은 더 이상 작동하지 않습니다. 다른 기기와 일반 MCP 연결은 유지됩니다.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => setConfirm(false)}>취소</button>
          <button type="button" className={button} onClick={() => void run('disconnect', status.revision)}>이 기기 조회 끊기</button>
        </div>
      </> : ended ? <p role="status">이 기기 조회를 끊었습니다. 이전 연결 글은 만료됐습니다.</p>
        : status.state === 'off' ? <p>이 기기의 빌드, 등록 프로젝트 수와 세션 상태를 조회합니다. 기기마다 따로 연결하세요.</p>
        : status.state === 'pending' ? <p>이 기기({status.machine})의 ChatGPT 앱에서 같은 Dot → 기기를 열고 접근 권한을 확인하세요. 연결 글을 복사해 그 Dot에 보내면 첫 조회를 확인합니다.</p>
        : status.state === 'verified' && <p>이 기기에서 연결 글의 명령이 실행됐습니다. Dot의 현재 온라인 상태는 ChatGPT에서 확인하세요.</p>}
      {status.setup && copy === 'copied' && <p role="status">복사했습니다. 같은 Dot의 대화에 붙여넣어 보내세요.</p>}
      {status.setup && copy === 'manual' && <label>아래 연결 글을 직접 복사하세요.
        <textarea className="mt-1 w-full rounded border border-[var(--line)] bg-transparent p-2" readOnly rows={5}
          value={status.setup} onFocus={e => e.target.select()} /></label>}
      <p>연결을 끊어도 ChatGPT의 파일·앱 접근 권한은 남습니다. 완전히 끊으려면 ChatGPT 앱 → Dot → 기기에서 이 컴퓨터의 접근 권한도 철회하세요.</p>
    </div>}
  </div>;
}
