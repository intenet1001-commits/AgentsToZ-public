import {Settings} from 'lucide-react';
import {EFFORT_MODE_CHANGED,WORKROOM_EFFORT_MODES,WORKROOM_EFFORT_MODE_LABELS,type WorkroomEffortMode,type WorkroomEffortRaiseMode} from './workroomEffortMode';
import {t,type Lang} from './i18n';
import React, {useCallback, useEffect, useId, useRef, useState} from 'react';
import type {WorkroomTransport} from './WorkroomSessionFooter';
import {isWindowsClient} from './clientPlatform';
import {
  workroomEffortAdviceText,
  workroomEffortBadgeText,
  workroomEffortRaiseHeldText,
  workroomEffortUnsupported,
  workroomSelectionEvidenceText,
  type WorkroomEffortRaiseView,
  type WorkroomEffortSessionView,
  type WorkroomEffortView,
} from './workroomEffortView';

/**
 * 「에포트 자동」 on the Workroom screens (w16 Build B): the shared settings menu (the Mac's main window and pop-outs, the
 * phone's 「새 작업」 sheet), and the receipt beside the model/effort the CLI shows (the session footer — on the phone, inside
 * the full-screen session view). Everything asks the Mac through `workroom.effort` (src/workroomEffortView.ts): nothing is
 * shown before it answers, and an older Mac that refuses the action hides it for good — no retry loop, no error.
 */
export interface WorkroomEffortState {
  /** null: not answered yet; false: this Mac (or the Mac relaying to it) predates the feature. */
  supported: boolean | null;
  auto: boolean | null;
  mode?: WorkroomEffortMode | null;
  session: WorkroomEffortSessionView | null;
  /** The session `session` belongs to — a screen that moved on shows nothing until its own answer arrives. */
  sessionId: string | null;
  busy: boolean;
  error: string;
  /** The last read failed before any answer (a network failure, not a refusal): the settings menu offers 「다시 시도」. */
  loadFailed?: boolean;
  /**
   * 「더 올리기」 as the Mac answered it. null/absent: this Mac did not answer it (an older Mac, or a host without the
   * option) — the control is not shown.
   */
  raise?: WorkroomEffortRaiseView | null;
}
export const WORKROOM_EFFORT_INITIAL: WorkroomEffortState = {supported: null, auto: null, mode: null, session: null, sessionId: null, busy: false, error: '', loadFailed: false, raise: null};

type EffortRequest = (input: {targetId: string; sessionId?: string; set?: boolean; mode?: WorkroomEffortMode; effortModes?: true; raise?: WorkroomEffortRaiseMode}) => Promise<WorkroomEffortView>;
interface EffortTarget {targetId: string; sessionId?: string}

/**
 * Negotiate the newer parts only on a fresh read, newest first (「더 올리기」, then the transition, then the wider level
 * enum). Never retry a setting write. `effortRaise` rides reads and the 「더 올리기」 write only: a mode write is the
 * very bytes it was before the option existed.
 */
export function createWorkroomEffortRequest(transport: WorkroomTransport, extended: boolean, transitions = false, raise = false): EffortRequest {
  let extendedAvailable = extended;
  let transitionsAvailable = transitions;
  let raiseAvailable = raise;
  return async input => {
    const readOnly=input.set===undefined&&input.mode===undefined&&input.raise===undefined;
    // An older Mac refused the flag on a read: nothing to write to, and a write is never sent to find out.
    if(input.raise!==undefined&&!raiseAvailable)throw new Error('연결한 기기의 앱을 업데이트하면 이 설정을 바꿀 수 있습니다.');
    const ask = () => transport({operation: 'workspace', requestId: crypto.randomUUID(), targetId: input.targetId,
      workspace: {action: 'workroom.effort', effortModes: true, ...(extendedAvailable ? {effortExtended:true as const} : {}),
        ...(transitionsAvailable&&readOnly&&input.sessionId?{effortTransition:true as const}:{}),
        ...(input.mode ? {mode: input.mode} : {}), ...(input.sessionId ? {sessionId: input.sessionId} : {}), ...(input.set !== undefined ? {set: input.set} : {}),
        ...(raiseAvailable&&(readOnly||input.raise!==undefined)?{effortRaise:true as const}:{}),...(input.raise!==undefined?{raise:input.raise}:{})}});
    let result;
    for (;;) {
      try {result = await ask(); break;}
      catch (error) {
        if (!readOnly || !workroomEffortUnsupported(error)) throw error;
        if (raiseAvailable) raiseAvailable=false;
        else if (transitionsAvailable&&input.sessionId) transitionsAvailable=false;
        else if (extendedAvailable) extendedAvailable=false;
        else throw error;
      }
    }
    if (result.action !== 'workroom.effort' || !result.effort) throw new Error('에포트 자동 응답을 확인하지 못했습니다.');
    return result.effort;
  };
}

/**
 * The reader behind the hook, without React: one read at a time (asks that arrive meanwhile fold into one more), an answer for
 * a target it has left keeps only the Mac-wide setting, and a change is sent only after the Mac has answered, once at a time.
 */
export function createWorkroomEffortReader(request: EffortRequest, publish: (state: WorkroomEffortState) => void, options: {readOnly?: boolean} = {}) {
  let state: WorkroomEffortState = {...WORKROOM_EFFORT_INITIAL};
  let target: EffortTarget | null = null, key = '', inFlight = false, again = false, disposed = false, revision = 0;
  const keyOf = (t: EffortTarget | null) => t ? `${t.targetId}\n${t.sessionId ?? ''}` : '';
  const emit = (next: Partial<WorkroomEffortState>) => { if (disposed) return; state = {...state, ...next}; publish(state); };
  const ask = (t: EffortTarget, set?: boolean | WorkroomEffortMode, raise?: WorkroomEffortRaiseMode) => request({effortModes: true, targetId: t.targetId, ...(t.sessionId ? {sessionId: t.sessionId} : {}), ...(typeof set === 'boolean' ? {set} : set !== undefined ? {mode: set} : {}), ...(raise ? {raise} : {})});
  const read = async (): Promise<void> => {
    if (disposed || !target || state.supported === false) return;
    if (inFlight || state.busy) { again = true; return; }
    inFlight = true;
    const asked = key, t = target, readRevision = revision;
    try {
      const view = await ask(t);
      if (disposed || readRevision !== revision) return;
      // A read carries the 「더 올리기」 flag whenever this Mac accepts it, so an answer without it means «not offered here».
      const mac = {loadFailed: false, supported: true, auto: view.auto, mode: view.mode ?? (view.auto ? 'auto' : 'off'), raise: view.raise ?? null} as const;
      emit(asked === key ? {...mac, session: view.session ?? null, sessionId: view.session ? t.sessionId ?? null : null} : mac);
    } catch (error) {
      if (disposed || readRevision !== revision) return;
      // A network failure keeps what is shown and is asked again on the next event; only a refusal is final.
      if (workroomEffortUnsupported(error)) emit({supported: false, session: null, sessionId: null});
      else if (state.supported === null) emit({loadFailed: true});
    } finally {
      inFlight = false;
      if (!disposed && again && !state.busy) { again = false; await read(); }
    }
  };
  // One change at a time, sent once. A mode write does not carry the 「더 올리기」 flag, so its answer says nothing about
  // the option and what is shown stays; the option's own write answers with it.
  const change = async (auto: boolean | WorkroomEffortMode | undefined, raise?: WorkroomEffortRaiseMode): Promise<void> => {
    if (disposed || options.readOnly || !target || state.supported !== true || state.busy) return;
    if (raise !== undefined && !state.raise) return;
    const asked = key, t = target;
    revision++;
    emit({busy: true, error: ''});
    try {
      const view = await ask(t, auto, raise);
      emit({auto: view.auto, mode: view.mode ?? (view.auto ? 'auto' : 'off'), ...(view.raise ? {raise: view.raise} : {}), ...(asked === key ? {session: view.session ?? null, sessionId: view.session ? t.sessionId ?? null : null} : {})});
    } catch (error) {
      // A refused 「더 올리기」 write hides only that control: the mode above it was answered by this Mac and stays.
      if (workroomEffortUnsupported(error)) emit(raise !== undefined ? {raise: null} : {supported: false, session: null, sessionId: null});
      else emit({error: error instanceof Error && error.message ? error.message : raise !== undefined ? '「더 올리기」 설정을 바꾸지 못했습니다.' : '에포트 자동 설정을 바꾸지 못했습니다.'});
    } finally {
      emit({busy: false});
      if (!disposed && again && !inFlight) { again = false; await read(); }
    }
  };
  const set = (auto: boolean | WorkroomEffortMode): Promise<void> => change(auto);
  const setRaise = (mode: WorkroomEffortRaiseMode): Promise<void> => change(undefined, mode);
  return {
    state: () => state,
    /** A replaced/unmounted panel must never publish an old Mac’s response or drain queued reads. */
    dispose() { disposed = true; again = false; target = null; },
    /** Which project (and session, for its record) to ask through; the setting itself is the Mac's. */
    point(next: EffortTarget | null) {
      if (disposed) return;
      const nextKey = keyOf(next);
      if (nextKey === key) return;
      target = next; key = nextKey;
      if (state.session || state.sessionId) emit({session: null, sessionId: null});
    },
    read, set, setRaise,
  };
}

/** One per panel and Mac (a new transport — another Mac on the phone — starts over). */
export function useWorkroomEffort({transport, targetId, sessionId, visible, readOnly, extended = false}: {transport: WorkroomTransport; targetId: string | undefined; sessionId: string | undefined; visible: boolean; readOnly: boolean; extended?: boolean}) {
  const [state, setState] = useState<WorkroomEffortState>(WORKROOM_EFFORT_INITIAL);
  const readerRef = useRef<ReturnType<typeof createWorkroomEffortReader> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const visibleRef = useRef(visible); visibleRef.current = visible;
  // The effect owns its reader: replacing a transport (another Mac) or StrictMode's cleanup retires pending replies.
  useEffect(() => {
    const reader = createWorkroomEffortReader(createWorkroomEffortRequest(transport, extended, true, true), setState, {readOnly});
    readerRef.current = reader;
    setState(reader.state());
    return () => { reader.dispose(); clearTimeout(timer.current); if (readerRef.current === reader) readerRef.current = null; };
  }, [transport, readOnly, extended]);
  // Asked when the screen shows, the project or session changes, and the window comes back — no timer.
  useEffect(() => {
    const reader = readerRef.current;
    reader?.point(targetId ? {targetId, ...(sessionId ? {sessionId} : {})} : null);
    if (visible && targetId) void reader?.read();
  }, [transport, readOnly, targetId, sessionId, visible]);
  useEffect(() => {
    if (!visible) return;
    const again = () => { if (document.visibilityState !== 'hidden') void readerRef.current?.read(); };
    window.addEventListener('focus', again); window.addEventListener(EFFORT_MODE_CHANGED, again); document.addEventListener('visibilitychange', again);
    return () => { window.removeEventListener('focus', again); window.removeEventListener(EFFORT_MODE_CHANGED, again); document.removeEventListener('visibilitychange', again); };
  }, [visible]);
  /** After something the host notices a little later (the CLI's screen, a whole request): ask once, after `delayMs`. */
  const refresh = useCallback((delayMs = 0) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { if (visibleRef.current) void readerRef.current?.read(); }, delayMs);
  }, []);
  const set = useCallback((auto: boolean | WorkroomEffortMode) => { void readerRef.current?.set(auto).then(() => window.dispatchEvent(new Event(EFFORT_MODE_CHANGED))); }, []);
  const setRaise = useCallback((mode: WorkroomEffortRaiseMode) => { void readerRef.current?.setRaise(mode).then(() => window.dispatchEvent(new Event(EFFORT_MODE_CHANGED))); }, []);
  return {state, set, setRaise, refresh};
}

/** The global preference in Workroom settings. Nothing until the host has answered. */
export function WorkroomEffortOption({state, onChange, onRaiseChange, onRetry, remote, deviceName, readOnly, lang = 'ko', windows = isWindowsClient()}: {state: WorkroomEffortState; onChange: (auto: boolean | WorkroomEffortMode) => void;
  /** 「더 올리기」; without it (or when the Mac did not answer the option) the checkbox is not shown. */
  onRaiseChange?: (mode: WorkroomEffortRaiseMode) => void; onRetry?: () => void; remote: boolean; deviceName?: string; readOnly?: string; lang?: Lang;
  /** This device runs Windows: the external-CLI wrapper is macOS-only (src/externalCliEffortHost.ts), so only the Workroom applies. */
  windows?: boolean}) {
  const modeId=useId(),raiseHelpId=useId();
  // Never an empty menu (2026-12-01): a row while the Mac has not answered, and a way to ask again when it could not.
  const [late, setLate] = useState(false);
  const pending = state.supported === null || state.supported === true && state.auto === null;
  useEffect(() => { if (!pending) { setLate(false); return; } const timer = setTimeout(() => setLate(true), 8000); return () => clearTimeout(timer); }, [pending]);
  if (state.supported === false) return <p className="ai-terminal-hint" data-testid="workroom-effort-unsupported">이 기기의 워크룸에는 바꿀 수 있는 설정이 없습니다.</p>;
  if (pending) return state.loadFailed || late
    ? <p className="ai-terminal-hint workroom-settings-state" role="status" data-testid="workroom-effort-load-failed">설정을 불러오지 못했습니다 · <button type="button" className="ai-terminal-btn" onClick={() => { setLate(false); onRetry?.(); }}>다시 시도</button></p>
    : <p className="ai-terminal-hint workroom-settings-state" role="status" data-testid="workroom-effort-loading"><span className="workroom-settings-skeleton" aria-hidden="true"/>불러오는 중…</p>;
  if (state.auto === null) return null;
  const mode = state.mode ?? (state.auto ? 'auto' : 'off');
  if (readOnly) return <p className="ai-terminal-hint" data-testid="workroom-effort-auto-readonly">에포트 {WORKROOM_EFFORT_MODE_LABELS[mode]} — {readOnly}</p>;
  // A phone does not learn the host's platform (no new wire key), so the remote line names both cases.
  const where = remote ? `${deviceName || '연결한 기기'}의 프로젝트 워크룸에 적용됩니다(Mac이면 연동된 외부 CLI에도 적용되고, Windows PC는 워크룸만).`
    : windows ? '이 PC의 프로젝트 워크룸에 적용됩니다. 이 PC에서는 시작할 때 적용하고, 작성칸 요청마다의 조절은 아직 확인 전입니다. 이 PC의 외부 CLI에는 아직 적용되지 않습니다. 휴대폰에서 연 작업도 같은 설정을 따릅니다.'
    : '이 Mac의 프로젝트 워크룸과 연동된 외부 CLI에 공통으로 적용됩니다. 휴대폰에서 연 작업도 같은 설정을 따릅니다.';
  return <div className="ai-terminal-effort-option">
    <label data-help-key="workroom-effort-auto" htmlFor={modeId}>에포트 조정</label>
    <select id={modeId} aria-label="에포트 조정 모드" data-testid="workroom-effort-mode" value={mode} disabled={state.busy} onChange={event => onChange(event.target.value as WorkroomEffortMode)}>
      {WORKROOM_EFFORT_MODES.map(value => <option key={value} value={value}>{WORKROOM_EFFORT_MODE_LABELS[value]}{value === 'auto' ? ' (기본)' : ''}</option>)}
    </select>
    <p className="ai-terminal-hint">{mode === 'auto' ? '첫 요청과 후속 요청의 난이도에 따라 낮음·보통·높음 중에서 추론 강도를 자동으로 바꿉니다(아래 「더 올리기」를 켜 두면 어려운 작업은 그보다 높게). 응답을 중단하지 않고 입력 가능한 시점에 현재 세션에만 적용합니다.' : mode === 'recommend' ? '요청에 맞는 추론 강도를 추천합니다. 실제 강도는 직접 선택합니다.' : '자동 변경과 추천을 끄고 CLI에서 선택한 강도를 따릅니다.'}</p>
    <p className="ai-terminal-hint">{where} Codex · Claude Code · Hermes에 적용됩니다. 계정은 바꾸지 않고, 모델은 이 기기의 「모델 자동」이 켜져 있을 때만 이 세션에서 바꿉니다(기본 켜짐). {WORKROOM_EFFORT_MODE_LABELS.auto}은 수동 선택 후에도 다음 요청의 맥락에 따라 다시 조절합니다. 강도를 고정하려면 {WORKROOM_EFFORT_MODE_LABELS.off}을 고르세요.</p>
    {/* 「더 올리기」: its own choice under the mode, kept while the mode is off (it then changes nothing, so it is disabled). */}
    {state.raise && onRaiseChange && <>
      <label className="ai-terminal-effort-raise" data-help-key="workroom-effort-raise">
        <input type="checkbox" data-testid="workroom-effort-raise" aria-describedby={raiseHelpId} checked={state.raise.mode === 'on'}
          disabled={state.busy || mode === 'off'} onChange={event => onRaiseChange(event.target.checked ? 'on' : 'off')}/>
        <span>{t(lang, 'effortRaiseLabel')}</span>
      </label>
      <p className="ai-terminal-hint" id={raiseHelpId}>{t(lang, 'effortRaiseHelp')}</p>
      {state.raise.unreadable && <p className="ai-terminal-hint" role="status" data-testid="workroom-effort-raise-unreadable">{t(lang, 'effortRaiseUnreadable')}</p>}
    </>}
    {state.error && <p className="ai-terminal-error" role="alert" data-testid="workroom-effort-auto-error">{state.error}</p>}
  </div>;
}

/** The receipt beside the model/effort the CLI shows (the session footer). */
export function WorkroomEffortBadge({session}: {session: WorkroomEffortSessionView | null}) {
  const text = workroomEffortBadgeText(session ?? undefined);
  if (!text || !session) return null;
  const title = session.manual || session.skipped === 'manual'
    ? `직접 선택한 강도입니다. ${WORKROOM_EFFORT_MODE_LABELS.auto}이면 다음 요청에서 맥락에 따라 다시 조절합니다.`
    : '자동선택은 후속 요청마다 난이도를 다시 판단하고 입력 대기 시점에 강도를 바꿉니다. 옆의 「에포트」는 CLI 화면에 표시된 값입니다.';
  // Why a request that wanted more than high stayed at high (never a silent cap).
  const held = workroomEffortRaiseHeldText(session);
  return <span className="workroom-effort-badge" data-testid="workroom-effort-badge" data-help-key="workroom-effort-badge" title={held ? `${title} ${held}` : title}
    {...(session.raise?.held ? {'data-effort-raise-held': session.raise.held} : {})}
    {...(session.level ? {'data-effort-level': session.level} : {})} {...(session.manual ? {'data-effort-manual': 'true'} : {})}>{text}</span>;
}

/** A later whole request seemed to need another level — said under the footer; nothing is typed for the person. */
export function WorkroomEffortAdvice({session}: {session: WorkroomEffortSessionView | null}) {
  if(session?.transition)return <p className="workroom-effort-advice" data-testid="workroom-selection-transition" role="status">{workroomSelectionEvidenceText(session.transition)}</p>;
  const text = workroomEffortAdviceText(session ?? undefined);
  if (text) return <p className="workroom-effort-advice" data-testid="workroom-effort-advice" role="status">{text}</p>;
  // Why a request that wanted more stayed at high. The badge says it in its tooltip; a touch screen has no hover, so there
  // it is this line (shown by CSS on phones and coarse pointers only).
  const held = workroomEffortRaiseHeldText(session ?? undefined);
  return held ? <p className="workroom-effort-advice workroom-effort-raise-held" data-testid="workroom-effort-raise-held" role="status">{held}</p> : null;
}

/** The safe-area insets of this screen, read from the panel's `scroll-margin` (set to `env(safe-area-inset-*)` in the CSS):
 *  script cannot read `env()` itself, and a notch in landscape sat over a panel clamped only to 16px. */
function safeInsets(panel: HTMLElement) {
  const style = getComputedStyle(panel), px = (value: string) => Number.parseFloat(value) || 0;
  return {top: px(style.scrollMarginTop), right: px(style.scrollMarginRight), bottom: px(style.scrollMarginBottom), left: px(style.scrollMarginLeft)};
}

/**
 * Where the open panel goes. A popover under the summary, kept 16px inside the screen's safe area. `reserve` (the phone's
 * session list, 2026-12-12): the panel spans the header it sits in and the header grows by the panel's height, so it takes
 * the room above the device chips and 「모든 프로젝트」 instead of covering them — they move down and stay tappable.
 */
export function placeWorkroomSettingsPanel(input: {summary: {left: number; bottom: number}; header: {left: number; width: number} | null;
  panelHeight: number; viewport: {width: number; height: number}; insets: {top: number; right: number; bottom: number; left: number}}) {
  const {summary, header, viewport, insets} = input;
  const minLeft = 16 + insets.left, maxRight = viewport.width - 16 - insets.right;
  const minTop = 16 + insets.top, maxBottom = viewport.height - 16 - insets.bottom;
  const height = Math.min(input.panelHeight, viewport.height * .7);
  if (header) {
    const left = Math.max(minLeft, header.left), width = Math.max(0, Math.min(header.left + header.width, maxRight) - left);
    return {left, top: Math.max(minTop, summary.bottom + 6), width, height};
  }
  const width = Math.max(0, Math.min(360, maxRight - minLeft));
  return {left: Math.max(minLeft, Math.min(summary.left, maxRight - width)), top: Math.max(minTop, Math.min(summary.bottom + 6, maxBottom - height)), width, height};
}

/** The shared preference lives outside project launch permissions. */
export function WorkroomSettings({children,onOpen,iconOnly=false,reserve=false}:{children:React.ReactNode;onOpen?:()=>void;iconOnly?:boolean;
  /** Push what follows the header down instead of covering it (the phone's session list). */reserve?:boolean}) {
  const root=useRef<HTMLDetailsElement>(null),body=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if(!open)return;
    const header=reserve?root.current?.parentElement??null:null;
    const place=()=>{const host=root.current,panel=body.current;if(!host||!panel)return;
      const box=host.getBoundingClientRect(),room=header?.getBoundingClientRect();
      const spot=placeWorkroomSettingsPanel({summary:{left:box.left,bottom:box.bottom},header:room?{left:room.left,width:room.width}:null,
        panelHeight:panel.scrollHeight,viewport:{width:window.innerWidth,height:window.innerHeight},insets:safeInsets(panel)});
      panel.style.left=spot.left+'px';panel.style.top=spot.top+'px';panel.style.width=spot.width+'px';
      if(header)header.style.setProperty('--workroom-settings-reserve',Math.ceil(panel.getBoundingClientRect().height+6)+'px');};
    const outside=(e:PointerEvent)=>{if(root.current&&!root.current.contains(e.target as Node))root.current.open=false;};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.isComposing&&e.keyCode!==229&&root.current?.open){e.preventDefault();e.stopPropagation();root.current.open=false;root.current.querySelector('summary')?.focus();}};
    // The content can change after opening (불러오는 중 → 다시 시도): place it again when its size changes.
    const resized=typeof ResizeObserver==='function'?new ResizeObserver(()=>place()):null;if(body.current)resized?.observe(body.current);
    place();document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',escape,true);window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
    return()=>{resized?.disconnect();header?.style.removeProperty('--workroom-settings-reserve');document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true);window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
  },[open,reserve]);
  // Native <details> opens before React's toggle/effect attaches the document listener. Handle a
  // keyboard Escape within the control synchronously, so the parent session does not close first.
  return <details ref={root} className="workroom-settings" data-testid="workroom-settings" onToggle={event=>{setOpen(event.currentTarget.open);if(event.currentTarget.open)onOpen?.();}} onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing&&event.keyCode!==229&&event.currentTarget.open){event.preventDefault();event.stopPropagation();event.currentTarget.open=false;event.currentTarget.querySelector('summary')?.focus();}}}><summary aria-label={iconOnly?"워크룸 설정":undefined} title={iconOnly?"워크룸 설정":undefined}>{iconOnly?<Settings size={17} aria-hidden="true"/>:"워크룸 설정"}</summary><div ref={body} className="workroom-settings-body">{children}</div></details>;
}
