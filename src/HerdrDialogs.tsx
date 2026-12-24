import {useEffect, useState} from 'react';
import {X as XIcon} from 'lucide-react';
import type {HerdrAppTarget} from './herdrAppLaunch';

/**
 * Two small dialogs for Herdr (2026-11-06):
 * - HerdrInstallDialog: the `herdr` TUI is missing — install it from the app after the person confirms
 *   (src/herdrInstall.ts), then run what they pressed.
 * - HerdrAppChoiceDialog: 「Herdr 앱에서 열기」 — which AI to open in the Herdr app (src/herdrAppLaunch.ts).
 */
const dialogClass = 'fixed inset-0 bg-[var(--dialog-scrim)] backdrop-blur-sm z-[70] flex items-center justify-center p-4';
const cardClass = 'bg-[var(--bg-card)] rounded-xl border border-zinc-700/60 w-full max-w-sm p-5 space-y-4 shadow-[var(--dialog-shadow)]';
const choiceClass = 'w-full px-4 py-2.5 text-sm text-zinc-200 bg-[rgb(var(--surface-highlight-rgb))]/[0.04] hover:bg-[rgb(var(--surface-highlight-rgb))]/[0.08] border border-[rgb(var(--surface-highlight-rgb))]/10 rounded-lg transition-colors disabled:opacity-50';
const primaryClass = 'w-full px-4 py-2.5 text-sm font-semibold text-emerald-200 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-400/30 rounded-lg transition-colors disabled:opacity-50';

/** Escape closes, like the app's other dialogs — but not while an install is being written. */
function useEscape(onClose: () => void, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, enabled]);
}

function Header({id, title, detail, onClose}: {id: string; title: string; detail?: string; onClose(): void}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <h3 id={id} className="text-[var(--text-primary)] font-semibold text-sm">{title}</h3>
        {detail && <p className="text-zinc-500 text-[10px] mt-1 font-mono break-all">{detail}</p>}
      </div>
      <button type="button" onClick={onClose} className="p-1 text-zinc-500 hover:text-[var(--text-primary)] rounded" aria-label="닫기">
        <XIcon className="w-4 h-4" />
      </button>
    </div>
  );
}

type InstallState =
  | {phase: 'checking'}
  | {phase: 'ready'; version: string; source: string; destination: string}
  | {phase: 'installing'; version: string}
  | {phase: 'error'; message: string; version?: string; source?: string; destination?: string};

export function HerdrInstallDialog({baseUrl, onClose, onInstalled}: {baseUrl: string; onClose(): void; onInstalled(message: string): void}) {
  const [state, setState] = useState<InstallState>({phase: 'checking'});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({phase: 'checking'});
    void (async () => {
      try {
        const res = await fetch(`${baseUrl}/api/herdr/install`);
        const data = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok || data?.success !== true) { setState({phase: 'error', message: data?.error ?? `HTTP ${res.status}`}); return; }
        // Someone installed it in between: nothing to ask, just run what was pressed.
        if (data.installed === true) { onInstalled(`Herdr가 이미 설치되어 있습니다 (${data.path}).`); return; }
        setState({phase: 'ready', version: String(data.version), source: String(data.source), destination: String(data.destination)});
      } catch (error) {
        if (alive) setState({phase: 'error', message: error instanceof Error ? error.message : String(error)});
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, attempt]);

  const install = async () => {
    if (state.phase !== 'ready') return;
    const shown = state;
    setState({phase: 'installing', version: shown.version});
    try {
      const res = await fetch(`${baseUrl}/api/herdr/install`, {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({expectedVersion: shown.version}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) { setState({phase: 'error', message: data?.error ?? '새 버전이 나왔습니다. 다시 확인하세요.'}); return; }
      if (!res.ok || data?.success !== true) { setState({...shown, phase: 'error', message: data?.error ?? `HTTP ${res.status}`}); return; }
      onInstalled(data.outcome === 'installed'
        ? `Herdr ${data.version}을(를) ${shown.destination}에 설치했습니다.`
        : `Herdr가 이미 설치되어 있습니다 (${data.path}).`);
    } catch (error) {
      setState({...shown, phase: 'error', message: error instanceof Error ? error.message : String(error)});
    }
  };

  const busy = state.phase === 'checking' || state.phase === 'installing';
  useEscape(onClose, state.phase !== 'installing');
  return (
    <div data-testid="herdr-install-dialog" className={dialogClass} role="dialog" aria-modal="true" aria-labelledby="herdr-install-title"
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div className={cardClass}>
        <Header id="herdr-install-title" title="Herdr 설치" onClose={() => { if (state.phase !== 'installing') onClose(); }} />
        <p className="text-xs text-zinc-400 leading-5">
          Herdr(터미널 버전)가 이 Mac에 없습니다. 설치하면 누른 실행을 바로 이어 갑니다.
        </p>
        {state.phase === 'checking' && <p data-testid="herdr-install-checking" className="text-xs text-zinc-500">herdr.dev에서 최신 릴리스를 확인하는 중…</p>}
        {(state.phase === 'ready' || (state.phase === 'error' && state.version)) && (
          <dl data-testid="herdr-install-plan" className="text-xs text-zinc-300 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-zinc-500">버전</dt><dd>{(state as any).version}</dd>
            <dt className="text-zinc-500">출처</dt><dd className="font-mono break-all">{(state as any).source}</dd>
            <dt className="text-zinc-500">위치</dt><dd className="font-mono break-all">{(state as any).destination}</dd>
          </dl>
        )}
        {state.phase !== 'checking' && (
          <p className="text-[11px] text-zinc-500 leading-5">
            herdr.dev의 공식 릴리스 정보에 적힌 SHA-256으로 파일을 확인한 뒤 넣습니다. 이미 그 자리에 파일이 있으면 덮어쓰지 않습니다.
          </p>
        )}
        {state.phase === 'error' && <p data-testid="herdr-install-error" role="alert" className="text-xs text-[var(--danger)] leading-5">{state.message}</p>}
        <div className="grid gap-2">
          {state.phase === 'error' && !state.version
            ? <button type="button" data-testid="herdr-install-retry" className={choiceClass} onClick={() => setAttempt(n => n + 1)}>다시 확인</button>
            : <button type="button" data-testid="herdr-install-confirm" autoFocus className={primaryClass} disabled={state.phase !== 'ready'} onClick={() => void install()}>
                {state.phase === 'installing' ? `Herdr ${state.version} 설치 중…` : '설치하고 계속하기'}
              </button>}
          {state.phase === 'error' && state.version && (
            <button type="button" data-testid="herdr-install-recheck" className={choiceClass} onClick={() => setAttempt(n => n + 1)}>다시 확인</button>
          )}
          <button type="button" className={choiceClass} disabled={state.phase === 'installing'} onClick={onClose}>취소</button>
        </div>
      </div>
    </div>
  );
}

/**
 * 「macOS 확인 대기」 — the app was asked to open and macOS has not started it yet (its own first-run confirmation for a
 * downloaded app). Nothing was created and no instruction was sent, so 「계속 열기」 repeats the very same request:
 * same folder, same AI, same instruction. It never makes a second space or resends an instruction whose result is
 * already unknown — this state exists only where the launch was definitively refused before anything ran.
 */
export function HerdrAppConfirmWaitDialog({message, detail, onContinue, onClose}: {
  message: string; detail?: string; onContinue(): void; onClose(): void;
}) {
  useEscape(onClose);
  return (
    <div data-testid="herdr-app-confirm-wait" className={dialogClass} role="dialog" aria-modal="true" aria-labelledby="herdr-app-confirm-title"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={cardClass}>
        <Header id="herdr-app-confirm-title" title="macOS 확인을 기다립니다" detail={detail} onClose={onClose} />
        <p role="status" className="text-xs text-zinc-400 leading-5">{message}</p>
        <div className="grid gap-2">
          <button type="button" data-testid="herdr-app-confirm-continue" autoFocus className={primaryClass} onClick={onContinue}>
            확인했어요 · 계속 열기
          </button>
          <button type="button" className={choiceClass} onClick={onClose}>나중에</button>
        </div>
      </div>
    </div>
  );
}

export interface HerdrAppChoice {target: HerdrAppTarget; label: string}
export function HerdrAppChoiceDialog({workingPath, choices, onPick, onClose}: {
  workingPath: string; choices: readonly HerdrAppChoice[];
  onPick(target: HerdrAppTarget, newSpace: boolean, task: string): void; onClose(): void;
}) {
  const [newSpace, setNewSpace] = useState(false);
  /** Herdr's own `task` field delivers this with the terminal it makes — see src/herdrAppLaunch.ts. */
  const [task, setTask] = useState('');
  useEscape(onClose);
  return (
    <div data-testid="herdr-app-choice-dialog" className={dialogClass} role="dialog" aria-modal="true" aria-labelledby="herdr-app-choice-title"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={cardClass}>
        <Header id="herdr-app-choice-title" title="Herdr 앱에서 열기" detail={workingPath} onClose={onClose} />
        <p className="text-xs text-zinc-400 leading-5">
          이 폴더의 공간이 Herdr 앱에 이미 있으면 그 공간에 새 탭으로 열고, 없으면 새 공간을 만듭니다. Herdr 앱이 꺼져 있으면 먼저 엽니다.
        </p>
        <div className="grid gap-2">
          {choices.map((choice, index) => (
            <button key={choice.target} type="button" data-testid={`herdr-app-open-${choice.target}`} autoFocus={index === 0}
              className={choice.target === 'terminal' ? choiceClass : primaryClass}
              onClick={() => onPick(choice.target, newSpace, choice.target === 'terminal' ? '' : task.trim())}>
              {choice.label}
            </button>
          ))}
        </div>
        <label className="grid gap-1 text-xs text-zinc-400">
          처음 보낼 지시 (선택)
          <textarea data-testid="herdr-app-task" rows={2} value={task} onChange={event => setTask(event.target.value)}
            placeholder="예: 이 워크트리의 빌드 실패 원인을 찾아 줘"
            className="w-full px-2 py-1.5 text-xs text-zinc-200 bg-zinc-950 border border-zinc-700 rounded-md placeholder:text-[var(--text-dim)] focus:outline-none focus:border-blue-500" />
          <span className="text-[10px] text-zinc-500">여기 적은 글은 이 폴더로 새로 여는 탭에만 전달됩니다. 「프로젝트 공간만 열기」는 지시를 보내지 않습니다.</span>
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-400">
          <input type="checkbox" data-testid="herdr-app-new-space" checked={newSpace} onChange={event => setNewSpace(event.target.checked)} />
          기존 공간 대신 새 공간으로 열기
        </label>
      </div>
    </div>
  );
}
