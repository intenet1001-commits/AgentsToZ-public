import { useEffect, useRef, useState } from 'react';
import { terminalLocalRequest } from './aiTerminalClient';
import { EXTERNAL_PROVIDER_APPS_PATH, OMHER_AGENT_LABEL, omherAutoCreateReasonText, type OmherAgent, type OmherAutoCreateReason } from './externalProviderApps';

type BotStatus = { profiles: string[]; selected: string | null };
const button = 'min-h-9 rounded-lg border border-[var(--line)] px-3 py-1 text-sm disabled:opacity-50';
const profileLabel = (name: string) => name === 'default' ? 'Hermes (기본 프로필)' : name;

/** `reason`: why AgentsToZ could not make the agent terminal itself (src/omherNewTerminal.ts) — one line above the steps. */
export function OmherProjectBotDialog({ targetId, label, folderPath, agent, reason, onClose }: { targetId: string; label: string; folderPath?: string; agent?: OmherAgent; reason?: OmherAutoCreateReason; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [choice, setChoice] = useState('');
  const [message, setMessage] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const folderMenuOpen = reason === 'folder-not-recent-open';

  const request = (body: object, signal?: AbortSignal) =>
    terminalLocalRequest(EXTERNAL_PROVIDER_APPS_PATH, { app: 'omher', targetId, ...body }, signal);
  const update = (next: BotStatus) => {
    setStatus(next);
    const initial = next.selected ?? 'default';
    setChoice(next.profiles.includes(initial) ? initial : '');
  };
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    void terminalLocalRequest(EXTERNAL_PROVIDER_APPS_PATH, { app: 'omher', targetId, operation: 'bots' }, controller.signal)
      .then(update).catch(error => { if (!controller.signal.aborted) setMessage(error.message || '로컬 봇을 읽지 못했습니다.'); });
    return () => controller.abort();
  }, [targetId]);

  async function register(profile: string | null) {
    setBusy(true);
    setMessage('');
    setCommand('');
    try {
      const next = await request({ operation: 'register-bot', profile }) as BotStatus;
      update(next);
      setMessage(profile ? `${profileLabel(profile)} 봇을 이 프로젝트에 등록했습니다.` : '이 프로젝트의 봇 등록을 해제했습니다.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '봇 등록을 저장하지 못했습니다.');
    } finally { setBusy(false); }
  }

  async function openFolder(path: string) {
    setBusy(true);
    setMessage('');
    try {
      const copied = await navigator.clipboard?.writeText(path).then(() => true, () => false);
      const { launch } = await terminalLocalRequest(EXTERNAL_PROVIDER_APPS_PATH, { app: 'omher' });
      const selectFolder = copied ? '복사한 폴더 경로를 사용하세요.' : '위 폴더 경로를 사용하세요.';
      if (agent) {
        const pasted = copied ? '폴더 경로를 복사했습니다.' : '폴더 경로를 복사하지 못했습니다. 위 경로를 직접 선택해 복사하세요.';
        setMessage(launch === 'app-requested' ? `${pasted} omher에서 폴더와 터미널을 선택하세요.` : `${pasted} omher를 직접 열고 폴더와 터미널을 선택하세요.`);
        return;
      }
      setMessage(launch === 'app-requested'
        ? `omher에서 New terminal을 열고 ${selectFolder}`
        : `omher를 직접 열고 New terminal에서 ${selectFolder}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'omher를 열지 못했습니다.');
    } finally { setBusy(false); }
  }

  async function openWithProfile() {
    setBusy(true);
    setMessage('');
    setCommand('');
    try {
      const result = await request({ operation: 'bot-command', profile: choice }) as { command: string };
      setCommand(result.command);
      const copied = await navigator.clipboard?.writeText(result.command).then(() => true, () => false);
      const { launch } = await terminalLocalRequest(EXTERNAL_PROVIDER_APPS_PATH, { app: 'omher' });
      const paste = copied ? '복사된 실행 명령을 붙여넣으세요.' : '아래 실행 명령을 복사해 붙여넣으세요.';
      setMessage(launch === 'app-requested'
        ? `omher의 New terminal에서 Terminal을 고른 뒤 ${paste}`
        : `omher를 열고 New terminal에서 Terminal을 고른 뒤 ${paste}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'omher를 열지 못했습니다.');
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} aria-labelledby="omher-bot-title" onCancel={onClose}
    className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(34rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg-card)] p-5 text-[var(--ink)] backdrop:bg-black/50">
    <div className="flex items-center justify-between gap-4">
      <h2 id="omher-bot-title" className="text-base font-semibold">{folderPath ? 'omher에서 폴더 열기' : 'omher 봇'}</h2>
      <button type="button" className={button} onClick={onClose}>닫기</button>
    </div>
    <p className="mt-2 break-words text-sm">{label}</p>
    {folderPath && agent && <div className="mt-3 space-y-2" data-testid="omher-agent-steps">
      {reason && <p className="text-sm" data-testid="omher-auto-reason">{omherAutoCreateReasonText(reason, agent)}</p>}
      <code aria-label="omher에서 열 폴더 경로"
        className="block select-all break-all rounded-lg border border-[var(--line)] px-3 py-2 font-mono text-sm">{folderPath}</code>
      <button type="button" className={button} disabled={busy}
        onClick={() => void openFolder(folderPath)}>폴더 경로 복사하고 omher 열기</button>
      <p className="text-sm">
        {folderMenuOpen ? '폴더 선택 창에서' : 'omher의 New terminal(+) → Choose folder…에서'} ⌘⇧G로 경로를 붙여넣은 뒤 「{OMHER_AGENT_LABEL[agent]}」를 고르세요.
      </p>
    </div>}
    {folderPath && !agent && <div className="mt-3 space-y-2">
      <p className="text-sm">이 폴더의 기존 터미널을 찾지 못했습니다. omher의 New terminal에서 폴더를 선택할 수 있습니다.</p>
      <code aria-label="omher에서 열 폴더 경로"
        className="block select-all break-all rounded-lg border border-[var(--line)] px-3 py-2 font-mono text-sm">{folderPath}</code>
      <button type="button" className={button} disabled={busy}
        onClick={() => void openFolder(folderPath)}>폴더 경로 복사하고 omher 열기</button>
    </div>}
    <p className="mt-3 text-sm">프로필을 골라 이 프로젝트에서 OMH를 시작할 수 있습니다.</p>
    {!status && !message && <p role="status" className="mt-2 text-sm">로컬 Hermes 프로필을 확인하는 중…</p>}
    {status && <div className="mt-4 space-y-3">
      {status.selected && <p className="text-sm">등록한 봇 · {profileLabel(status.selected)}
        {!status.profiles.includes(status.selected) && ' · 이 Mac에서 프로필을 찾을 수 없음'}</p>}
      {status.profiles.length > 0 ? <label className="flex items-center gap-3 text-sm">
        Hermes 프로필
        <select className={button} value={choice} disabled={busy} onChange={event => {
          setChoice(event.target.value);
          setCommand('');
          setMessage('');
        }}>
          <option value="">프로필 선택</option>
          {status.profiles.map(profile => <option key={profile} value={profile}>{profileLabel(profile)}</option>)}
        </select>
      </label> : <p className="text-sm">omher에서 먼저 로컬 봇을 준비한 뒤 다시 여세요.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || !choice}
          onClick={() => void openWithProfile()}>실행 명령 복사하고 omher 열기</button>
        <button type="button" className={button} disabled={busy || !choice || status.selected === choice}
          onClick={() => void register(choice)}>이 프로젝트에 등록</button>
        {status.selected &&
          <button type="button" className={button} disabled={busy} onClick={() => void register(null)}>등록 해제</button>
        }
      </div>
    </div>}
    {command && <textarea aria-label="OMH 실행 명령" readOnly value={command} rows={3}
      onFocus={event => event.currentTarget.select()} className={`${button} mt-3 w-full font-mono`}/>}
    {message && <p role="status" className="mt-3 text-sm">{message}</p>}
  </dialog>;
}
