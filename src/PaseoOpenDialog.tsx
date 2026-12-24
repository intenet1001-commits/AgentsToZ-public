import { useEffect, useRef, useState } from 'react';
import { X as XIcon } from 'lucide-react';
import {parsePaseoChatReceipt,type PaseoChatReceipt} from './paseoLaunchProtocol';

/**
 * 「Paseo 앱에서 열기」 chooser (src/paseoProjectOpen.ts): the folder's recent Paseo conversation, or a new one.
 * The new-chat action sends the person's first message. An already created chat is recovered by its exact receipt.
 * When submission is uncertain, the same dialog keeps the draft and blocks another send.
 */
type Options = {
  recent: boolean;
  recentCheck?: 'unverified';
  hermesSetup?: boolean;
  hermesConfigured?: boolean;
  providers: { id: string; label: string }[];
  providerCheck?: 'unavailable' | 'cli-missing' | 'loading';
};
const readOptions = (body: Options): Options => ({
  recent: body.recent === true,
  recentCheck: body.recentCheck === 'unverified' ? body.recentCheck : undefined,
  providers: Array.isArray(body.providers) ? body.providers : [],
  hermesSetup: body.hermesSetup === true,
  hermesConfigured: body.hermesConfigured === true,
  providerCheck: body.providerCheck,
});
type OpenRequest = {choice:'recent'} | {choice:'new';provider:string;task:string}
  | {choice:'reopen-chat';retryChat:PaseoChatReceipt};
type OpenIssue = {message:string;holdDraft:boolean;retryChat:PaseoChatReceipt|null;checkFirstMessage:boolean};

type Props = {
  baseUrl: string;
  portId: string;
  projectName: string;
  workingPath: string;
  onClose: () => void;
  onOpened: (message: string) => void;
  onFailed: (error: Error) => void;
};

export function PaseoOpenDialog({ baseUrl, portId, projectName, workingPath, onClose, onOpened, onFailed }: Props) {
  const [options, setOptions] = useState<Options | null | 'failed'>(null);
  const [provider, setProvider] = useState('');
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [checkingHermes, setCheckingHermes] = useState(false);
  const [openIssue, setOpenIssue] = useState<OpenIssue|null>(null);
  const closed = useRef(false);
  const busyRef = useRef(false);

  useEffect(() => {
    closed.current = false;
    let cancelled = false;
    fetch(`${baseUrl}/api/paseo-project-options`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ portId }),
    }).then(res => res.json().then(body => ({ res, body }))).then(({ res, body }) => {
      if (cancelled) return;
      if (!res.ok || body.success !== true) throw new Error(body.error ?? `HTTP ${res.status}`);
      const next = readOptions(body);
      setOptions(next);
      setProvider(next.providers[0]?.id ?? '');
    }).catch(() => { if (!cancelled) setOptions('failed'); });
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => { cancelled = true; closed.current = true; window.removeEventListener('keydown', onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, portId]);

  const open = async (body: OpenRequest) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    if (body.choice !== 'reopen-chat') setOpenIssue(null);
    const checkFirstMessage = body.choice === 'new' || (body.choice === 'reopen-chat' && openIssue?.checkFirstMessage === true);
    const failed = (error:Error,outcome?:unknown,receipt?:PaseoChatReceipt|null) => {
      if (closed.current) return;
      if (body.choice === 'recent' && !receipt) {
        onFailed(error);
        onClose();
        return;
      }
      const retryChat = body.choice === 'reopen-chat' ? body.retryChat : receipt ?? null;
      setOpenIssue({message:error.message,holdDraft:retryChat !== null || outcome !== 'not-opened',retryChat,checkFirstMessage});
    };
    try {
      const res = await fetch(`${baseUrl}/api/open-paseo-project`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ portId, ...body }),
      });
      const outcome = await res.json().catch(() => ({}));
      if (closed.current) return;
      if (!res.ok || outcome.success !== true) {
        const receipt = body.choice === 'recent' || outcome.outcome === 'unknown' ? parsePaseoChatReceipt(outcome.retryChat) : null;
        failed(new Error(outcome.error ?? 'Paseo의 응답을 확인하지 못했습니다.'),outcome.outcome,receipt);
        return;
      }
      const message = body.choice === 'reopen-chat' ? (checkFirstMessage
        ? 'Paseo에 같은 대화 열기를 요청했습니다. 첫 메시지는 앱에서 확인하세요.' : 'Paseo에 같은 대화 열기를 요청했습니다.')
        : body.choice === 'recent' ? 'Paseo에 이 프로젝트의 최근 대화 열기를 요청했습니다.'
          : 'Paseo에 새 대화 열기를 요청했습니다.';
      onOpened(typeof outcome.note === 'string' ? outcome.note : message);
      onClose();
    } catch (error) {
      failed(error instanceof Error ? error : new Error(String(error)));
    } finally {
      busyRef.current = false;
      if (!closed.current) setBusy(false);
    }
  };

  const configure = async (choice: 'prepare-providers' | 'enable-hermes') => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setSetupError('');
    setCheckingHermes(choice === 'enable-hermes');
    try {
      const response = await fetch(`${baseUrl}/api/open-paseo-project`, {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({portId,choice}),
      });
      const result = await response.json();
      if (!response.ok || result.success !== true) {
        if (!closed.current && choice === 'enable-hermes' && result.hermesConfigured === true) {
          setOptions(current => current && current !== 'failed'
            ? {...current,hermesSetup:false,hermesConfigured:true} : current);
        }
        throw new Error(result.error ?? 'Paseo 연결 상태를 확인하지 못했습니다.');
      }
      const next = readOptions(result);
      if (choice === 'enable-hermes' && !next.providers.some(row => row.id === 'hermes'))
        throw new Error('Paseo에서 Hermes가 활성화됐는지 확인하지 못했습니다.');
      if (closed.current) return;
      setOptions(next);
      setProvider(current => choice === 'enable-hermes' ? 'hermes'
        : next.providers.some(row => row.id === current) ? current : next.providers[0]?.id ?? '');
    } catch (error) {
      if (!closed.current) setSetupError(error instanceof Error ? error.message : String(error));
    } finally {
      busyRef.current = false;
      if (!closed.current) {
        setBusy(false);
        setCheckingHermes(false);
      }
    }
  };

  const ready = options !== null && options !== 'failed';
  const holdDraft = openIssue?.holdDraft === true;
  const retryChat = openIssue?.retryChat;
  const showChoices = ready && !holdDraft;
  const canStart = showChoices && !busy && provider !== '' && task.trim() !== '';
  return (
    <div
      data-testid="paseo-open-dialog"
      className="fixed inset-0 bg-[var(--dialog-scrim)] backdrop-blur-sm z-[70] flex items-center justify-center p-4"
      role="dialog" aria-modal="true" aria-labelledby="paseo-open-title"
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      <div className="bg-[var(--bg-card)] rounded-xl border border-zinc-700/60 w-full max-w-sm p-5 space-y-4 shadow-[var(--dialog-shadow)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="paseo-open-title" className="text-[var(--text-primary)] font-semibold text-sm">Paseo에서 {projectName} 열기</h3>
            <p className="text-zinc-500 text-[10px] mt-1 font-mono break-all">{workingPath}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} className="p-1 text-zinc-500 hover:text-[var(--text-primary)] rounded" aria-label="닫기">
            <XIcon className="w-4 h-4" />
          </button>
        </div>
        {options === null && <p data-testid="paseo-open-checking" className="text-xs text-zinc-400">Paseo 대화와 AI를 확인하는 중…</p>}
        {(options === 'failed' || (showChoices && (options.providerCheck === 'unavailable' || options.providerCheck === 'loading'))) && (
          <div className="space-y-2">
            <p role="status" className="text-xs text-zinc-400">
              {ready && options.providerCheck === 'loading' ? 'Paseo가 AI 연결을 확인하고 있습니다.' : 'Paseo에 연결해 사용할 AI를 확인하세요.'}
            </p>
            <button type="button" data-testid="paseo-connect" disabled={busy} onClick={() => void configure('prepare-providers')}
              className="w-full px-4 py-2 text-sm rounded-lg border border-zinc-700/60 text-[var(--text-primary)] disabled:opacity-50">
              {busy ? 'Paseo 연결 중…' : ready && options.providerCheck === 'loading' ? 'AI 다시 확인' : 'Paseo 연결'}
            </button>
          </div>
        )}
        {showChoices && options.providerCheck === 'cli-missing' && (
          <p className="text-xs text-zinc-400">Paseo 앱을 설치하거나 업데이트하면 새 대화를 시작할 수 있습니다.</p>
        )}
        {showChoices && options.recentCheck === 'unverified' && (
          <p role="status" className="text-xs text-zinc-400">최신 대화를 확인하지 못했습니다. Paseo 연결을 확인한 뒤 다시 열 수 있습니다.</p>
        )}
        {showChoices && (options.recent || options.recentCheck === 'unverified') && (
          <button
            type="button" data-testid="paseo-open-recent" autoFocus disabled={busy}
            onClick={() => void open({ choice: 'recent' })}
            className="w-full px-4 py-2.5 text-sm text-zinc-200 bg-[rgb(var(--surface-highlight-rgb))]/[0.04] hover:bg-[rgb(var(--surface-highlight-rgb))]/[0.08] border border-[rgb(var(--surface-highlight-rgb))]/10 rounded-lg transition-colors disabled:opacity-50"
          >
            {options.recent ? '최근 Paseo 대화 열기' : '최근 Paseo 대화 다시 확인'}
          </button>
        )}
        {showChoices && (options.hermesSetup || options.hermesConfigured) && (
          <button type="button" data-testid="paseo-enable-hermes" disabled={busy} onClick={()=>void configure('enable-hermes')}
            className="w-full px-4 py-2 text-sm rounded-lg border border-zinc-700/60 text-[var(--text-primary)] disabled:opacity-50">
            <span aria-live="polite">{checkingHermes ? 'Hermes 연결 확인 중…' : options.hermesConfigured ? 'Hermes 다시 확인' : 'Paseo에 Hermes 추가'}</span>
          </button>
        )}
        {setupError && <p role="alert" className="text-xs text-red-300">{setupError}</p>}
        {openIssue && <div className="space-y-2">
          <div role="alert" className="text-xs text-red-300">
            <p>{openIssue.message}</p>
            {holdDraft && !retryChat && openIssue.checkFirstMessage && <p>Paseo에서 같은 프로젝트의 대화와 첫 메시지를 확인하세요.</p>}
          </div>
          {retryChat && <button type="button" disabled={busy}
            onClick={() => void open({choice:'reopen-chat',retryChat})}
            className="w-full px-4 py-2 text-sm rounded-lg border border-zinc-700/60 text-[var(--text-primary)] disabled:opacity-50">
            {busy ? '같은 대화를 여는 중…' : '같은 Paseo 대화 열기'}
          </button>}
        </div>}
        {showChoices && (!options.providerCheck || options.providers.length > 0) && (options.providers.length === 0 ? (
          <p data-testid="paseo-open-no-provider" className="text-xs text-zinc-400">Paseo에서 쓸 수 있는 AI가 없습니다. Paseo 설정에서 사용할 AI를 켜세요.</p>
        ) : (
          <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (canStart) void open({ choice: 'new', provider, task: task.trim() }); }}>
            <div className="flex items-center gap-2">
              <span className="text-xs text-zinc-400">새 Paseo 대화</span>
              <select
                data-testid="paseo-open-provider" value={provider} disabled={busy} onChange={event => setProvider(event.target.value)}
                className="ml-auto px-2 py-1 text-xs bg-[var(--bg-elevated)] border border-zinc-700/50 rounded text-[var(--text-primary)]"
                aria-label="Paseo AI"
              >
                {options.providers.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
              </select>
            </div>
            <textarea
              data-testid="paseo-open-task" value={task} disabled={busy} rows={3} maxLength={8000}
              autoFocus={!options.recent}
              onChange={event => setTask(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }}
              placeholder="이 폴더에서 시작할 대화의 첫 메시지"
              className="w-full px-3 py-2 bg-[var(--bg-elevated)] border border-zinc-700/50 rounded-lg text-sm text-[var(--text-primary)] placeholder-zinc-500 focus:outline-none"
            />
            <button
              type="submit" data-testid="paseo-open-new" disabled={!canStart}
              className="w-full px-4 py-2.5 text-sm font-semibold text-cyan-100 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-400/30 rounded-lg transition-colors disabled:opacity-50"
            >
              {busy ? '여는 중…' : '새 Paseo 대화 시작'}
            </button>
          </form>
        ))}
      </div>
    </div>
  );
}
