import {useEffect, useRef, useState} from 'react';
import {Monitor, RefreshCw, Terminal} from 'lucide-react';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {launchChoiceLabel, launchChoiceTarget, WORKROOM_LAUNCH_CHOICES, type HermesVariant, type WorkroomLaunchChoice} from './hermesVariants';
import {readWorkroomDefaultChoice, splitWorkroomLaunchChoices, useWorkroomDefaultChoice, WORKROOM_LAUNCH_ALL_HIDDEN_TEXT} from './workroomDefaultAgent';
import {useHermesVariants} from './hermesVariantsClient';
import {hermesVariantCopy} from './i18n';
import {useAppLanguage} from './useAppLanguage';
import {projectCodexLaunchMessage, projectCodexPrimaryAction, type ProjectCodexConnectionState, type ProjectCodexLaunchResult} from './projectLaunchPolicy';
import {CODEX_WINDOWS_REGISTRATION_GUIDANCE, codexDesktopLaunchSentence} from './codexDesktopProjectBinding';
import {normalizeStaleDesktopApp, type DesktopAppRestartOutcome, type StaleDesktopApp} from './desktopAppFreshness';
import {DesktopAppFreshnessNotice} from './DesktopAppFreshnessNotice';

/**
 * Two explicit destinations. Mounting reads metadata only and never launches AI. The Codex button continues the
 * latest project conversation (「이어 열기」); 「Codex 앱에서 새 대화」 is the separate `mode: 'new'` path. When the running
 * Codex app is older than its installed or downloaded version (src/desktopAppFreshness.ts), the section says so and
 * offers a restart that asks first and never runs by itself.
 *
 * The Workroom AI starts as the person's 「워크룸 새 세션 AI」 (src/workroomDefaultAgent.ts, Codex when unset) and follows a
 * change of that setting until they pick one here (M4 ⑤, 2026-12-05). `oneClick` (a worktree row) shows one button per AI —
 * the default first, two more, the rest behind 「⋯」 — so a worktree session is one press; it always opens in the
 * Workroom, whatever the external terminal setting.
 */
export function ProjectLaunchActions({projectKey, testId, onWorkroom, loadCodex, onCodex, onCodexNew, onRestartApp, confirm, oneClick = false, shown}: {
  projectKey: string;
  testId: string;
  /** 「Hermes · Claude」/「Hermes · Codex」 (src/hermesVariants.ts) pass the variant; every other AI passes none. */
  onWorkroom(agent: AiTerminalAgent, variant?: HermesVariant): Promise<unknown>;
  loadCodex(): Promise<{
    recentState: Exclude<ProjectCodexConnectionState, 'checking'>;
    appAvailable: boolean;
    appFreshness?: unknown;
    manualProjectRegistrationRequired?: boolean;
  }>;
  onCodex(): Promise<ProjectCodexLaunchResult & {appFreshness?: unknown}>;
  /** A new Codex conversation (`mode: 'new'`), never the latest thread. */
  onCodexNew?(): Promise<{projectApplied?: unknown; projectNote?: unknown; mode?: unknown; appFreshness?: unknown}>;
  onRestartApp?(stale: StaleDesktopApp): Promise<DesktopAppRestartOutcome>;
  /** Injected by fixtures; the app uses the native confirmation (src/confirmAction.ts). */
  confirm?(message: string): Promise<boolean>;
  /** One button per AI instead of the AI list and 「워크룸에서 작업」. */
  oneClick?: boolean;
  /** The AIs the person shows (src/launchAgentVisibility.ts); oneClick only. */
  shown?(choice: WorkroomLaunchChoice): boolean;
}) {
  const [lang] = useAppLanguage(), copy = hermesVariantCopy(lang);
  const preferred = useWorkroomDefaultChoice();
  const [choice, setChoice] = useState<string>(() => readWorkroomDefaultChoice() ?? 'codex');
  // The setting is followed only until the person picks an AI here.
  const picked = useRef(false);
  useEffect(() => { if (!picked.current && preferred) setChoice(preferred); }, [preferred]);
  const [moreOpen, setMoreOpen] = useState(false);
  // oneClick: which AI button was pressed, so only that one says 「연결 중…」. 「⋯」 goes away when pressed, so it hands the
  // focus to the first AI it revealed that can start (an AI without a credential is off), else to the first AI that can.
  const [pressed, setPressed] = useState<string | null>(null);
  const revealing = useRef(false);
  const actions = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!moreOpen || !revealing.current) return;
    revealing.current = false;
    const usable = (selector: string) => [...(actions.current?.querySelectorAll<HTMLButtonElement>(selector) ?? [])].find(button => !button.disabled);
    (usable('[data-revealed="true"]') ?? usable('[data-choice]') ?? usable('button'))?.focus({preventScroll: true});
  }, [moreOpen]);
  const variants = useHermesVariants();
  const [connection, setConnection] = useState<ProjectCodexConnectionState>('checking');
  const [appAvailable, setAppAvailable] = useState(true);
  const [registrationRequired, setRegistrationRequired] = useState(false);
  const [busy, setBusy] = useState<'workroom' | 'codex' | 'codex-new' | null>(null);
  const [stale, setStale] = useState<StaleDesktopApp | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const callbacks = useRef({onWorkroom, loadCodex, onCodex, onCodexNew});
  callbacks.current = {onWorkroom, loadCodex, onCodex, onCodexNew};
  const generation = useRef(0);
  const inFlight = useRef(false);
  useEffect(() => {
    let active = true;
    generation.current += 1;
    setConnection('checking'); setRegistrationRequired(false);
    setError(''); setMessage(''); setBusy(null); setStale(null); inFlight.current = false;
    void callbacks.current.loadCodex().then(result => {
      if (active) {
        setConnection(result.recentState);
        setAppAvailable(result.appAvailable);
        setRegistrationRequired(result.manualProjectRegistrationRequired === true);
        setStale(normalizeStaleDesktopApp(result.appFreshness));
      }
    }).catch(reason => {
      if (active) { setConnection('unavailable'); setError(reason instanceof Error ? reason.message : String(reason)); }
    });
    return () => { active = false; generation.current += 1; };
  }, [projectKey, refresh]);
  const action = registrationRequired && appAvailable
    ? {label: 'Codex에 폴더 추가 후 확인', enabled: true, intent: 'check' as const}
    : projectCodexPrimaryAction(connection, appAvailable);
  const buttonStyle = {font: 'inherit', fontSize: 13, minHeight: 44, padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border-mild)', background: 'var(--bg-card)', color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7, cursor: 'pointer'} as const;
  const run = async (destination: 'workroom' | 'codex' | 'codex-new', chosen: string = choice) => {
    if (inFlight.current) return;
    if (destination === 'codex' && action.intent === 'check') { setRefresh(value => value + 1); return; }
    inFlight.current = true;
    const current = generation.current;
    setBusy(destination); setError(''); setMessage('');
    try {
      if (destination === 'workroom') { const target = launchChoiceTarget(chosen); await callbacks.current.onWorkroom(target.agent, target.variant); }
      else if (destination === 'codex-new') {
        const result = await callbacks.current.onCodexNew!();
        if (current === generation.current) {
          setMessage(codexDesktopLaunchSentence(result));
          const seen = normalizeStaleDesktopApp(result.appFreshness); if (seen) setStale(seen);
        }
      } else {
        const result = await callbacks.current.onCodex();
        if (current === generation.current) {
          setConnection('found'); setMessage(projectCodexLaunchMessage(result));
          const seen = normalizeStaleDesktopApp(result.appFreshness); if (seen) setStale(seen);
        }
      }
    } catch (reason) {
      if (current === generation.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally { if (current === generation.current) { setBusy(null); inFlight.current = false; } }
  };
  return <section data-testid={testId} aria-label="프로젝트에서 작업 시작" style={{padding: 14, borderRadius: 10, border: '1px solid var(--border-mild)', background: 'var(--bg-card)', marginBottom: 12}}>
    <strong style={{fontSize: 13}}>이 프로젝트에서 작업</strong>
    <div ref={actions} style={{display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10}}>
      {oneClick ? (() => {
        const {front, rest} = splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, preferred, shown);
        // The first keeps the 「워크룸에서 작업」 test ID, so the click inventory (tests/click-sweep) keeps the same primary action.
        // The accessible name is the visible text (no aria-label), and only the pressed button reports that it is connecting.
        const one = (value: WorkroomLaunchChoice, index: number) => {
          const testIdOf = index === 0 ? `${testId}-workroom` : `${testId}-workroom-${value.replace(/[^a-z0-9]+/g, '-')}`;
          const item = variants.items.find(entry => entry.choice === value), label = launchChoiceLabel(value);
          const connecting = busy === 'workroom' && pressed === value;
          return <button key={value} type="button" data-testid={testIdOf} data-choice={value} data-revealed={index >= front.length ? 'true' : undefined} style={{...buttonStyle, ...(index === 0 ? {borderColor: 'var(--accent)'} : {})}}
            aria-busy={connecting || undefined} title={`이 워크트리의 워크룸에서 ${label}로 작업을 엽니다(외부 터미널 설정과 무관)`}
            disabled={busy !== null || (item ? !item.available : false)} onClick={() => { setPressed(value); void run('workroom', value); }}>
            <Terminal size={15}/>{connecting ? `워크룸 · ${label} 연결 중…` : `워크룸 · ${label}`}</button>;
        };
        return <>{front.map(one)}{rest.length > 0 && (moreOpen ? rest.map((value, index) => one(value, front.length + index))
          : <button type="button" data-testid={`${testId}-workroom-more`} style={buttonStyle} aria-expanded="false" aria-label={`워크룸에서 다른 AI ${rest.length}개 보기`} disabled={busy !== null} onClick={() => { revealing.current = true; setMoreOpen(true); }}>⋯</button>)}</>;
      })() : <>
      <select aria-label="워크룸에서 실행할 AI" value={choice} disabled={busy !== null} style={buttonStyle} onChange={event => { picked.current = true; setChoice(event.target.value); }}>
        {WORKROOM_LAUNCH_CHOICES.map(value => {
          const item = variants.items.find(entry => entry.choice === value);
          return <option key={value} value={value} disabled={item ? !item.available : false}>
            {launchChoiceLabel(value)}{item && !item.available ? ` · ${copy.missingShort.replace('{provider}', item.provider)}` : ''}
          </option>;
        })}
      </select>
      <button data-testid={`${testId}-workroom`} type="button" style={buttonStyle} disabled={busy !== null || variants.items.some(item => item.choice === choice && !item.available)} onClick={() => void run('workroom')}><Terminal size={15}/>{busy === 'workroom' ? '워크룸 연결 중…' : '워크룸에서 작업'}</button>
      </>}
      <button data-testid={`${testId}-codex`} data-codex-intent={action.intent} type="button" style={buttonStyle} disabled={busy !== null || !action.enabled}
        title={action.intent === 'continue' ? '이 프로젝트의 가장 최근 Codex 대화를 이어서 엽니다 — 새 대화가 아닙니다' : undefined}
        onClick={() => void run('codex')}><Monitor size={15}/>{busy === 'codex' ? 'Codex 앱 연결 중…' : action.label}</button>
      <button type="button" aria-label="Codex 앱 연결 상태 새로고침" title="앱 설치·프로젝트 연결 상태 다시 확인" style={buttonStyle} disabled={busy !== null || connection === 'checking'} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14}/></button>
      {onCodexNew && action.intent === 'continue' && <button data-testid={`${testId}-codex-new`} type="button" style={buttonStyle} disabled={busy !== null}
        title="기존 대화를 이어 열지 않고 이 프로젝트의 새 Codex 대화를 엽니다" onClick={() => void run('codex-new')}><Monitor size={15}/>{busy === 'codex-new' ? 'Codex 새 대화 여는 중…' : 'Codex 앱에서 새 대화'}</button>}
    </div>
    <p style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '9px 0 0'}}>AgentsToZ 워크룸에서 작업합니다. 열린 세션은 이어서 사용하고, 기기별 목록은 작업 세션에서 확인합니다.</p>
    {oneClick && (() => {
      const {front, rest, allHidden} = splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, preferred, shown);
      const missing = [...front, ...(moreOpen ? rest : [])].flatMap(value => variants.items.filter(item => item.choice === value && !item.available));
      return <>
        {allHidden && <p data-testid={`${testId}-all-hidden`} style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '6px 0 0'}}>{WORKROOM_LAUNCH_ALL_HIDDEN_TEXT}</p>}
        {missing.map(item => <p key={item.choice} data-testid={`${testId}-hermes-variant`} role="status" style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '6px 0 0'}}>{launchChoiceLabel(item.choice)}: {copy.missing.replace('{provider}', item.provider)}</p>)}
      </>;
    })()}
    {!oneClick && (() => { const item = variants.items.find(entry => entry.choice === choice); return item && <p data-testid={`${testId}-hermes-variant`} role={item.available ? undefined : 'status'} style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '6px 0 0'}}>{item.available ? copy.hint.replace('{model}', item.model) : item.reason ?? copy.missing.replace('{provider}', item.provider)}</p>; })()}
    {registrationRequired && appAvailable && <p role="status" style={{fontSize: 12}}>{CODEX_WINDOWS_REGISTRATION_GUIDANCE}</p>}
    {!registrationRequired && connection === 'none' && <p style={{fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6, margin: '6px 0 0'}}>처음 열기는 프로젝트 연결용 첫 대화만 준비합니다. 파일·명령 작업 없이 준비됐다고만 답하는 고정 안내문을 1회 보내며, 실제 작업은 Mac의 Codex 앱에서 이어서 진행합니다.</p>}
    {!appAvailable && <p role="status" style={{fontSize: 12}}>이 Mac에서 Codex 앱 설치를 확인하지 못했습니다. 앱을 설치하거나 한 번 실행한 뒤 연결 상태를 새로고침하세요.</p>}
    {!registrationRequired && connection === 'unavailable' && !error && <p role="status" style={{fontSize: 12}}>프로젝트 연결 상태를 확인하지 못했습니다. Codex 앱을 연 뒤 다시 확인하세요.</p>}
    {error && <p role="alert" data-testid={`${testId}-error`} style={{fontSize: 12, lineHeight: 1.6, color: 'var(--danger)', marginBottom: 0}}>{error}</p>}
    {message && <p role="status" style={{fontSize: 12, lineHeight: 1.6, marginBottom: 0}}>{message}</p>}
    {stale && onRestartApp && <DesktopAppFreshnessNotice key={`${projectKey}:${stale.agent}:${stale.pid}`} stale={stale} testId={`${testId}-app-freshness`} restart={onRestartApp}
      {...(confirm ? {confirm} : {})} onSettled={outcome => { if (outcome.status === 'confirmed') setRefresh(value => value + 1); }}/>}
  </section>;
}
