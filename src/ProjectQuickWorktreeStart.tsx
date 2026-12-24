/**
 * 「+ 워크트리」 (M4 ⑤, 2026-12-05): from a project's sidebar row (or its detail header), a new worktree and a Workroom
 * session in two operations — this popover opens with a branch name already made, and one AI button creates the worktree
 * through the 「시작 위치」 host and opens the session there. An existing worktree can be picked instead (three).
 *
 * Safety (the host's rules, unchanged — src/workroomStartFromHost.ts): the workspace lease, the worktree budget (a warning
 * above the recommended count, no new worktree at the hard limit), the branch name check, reuse of a branch that already
 * has a worktree. On top of that, here:
 *  - an answer that did not arrive starts nothing and keeps the same branch name (src/workroomQuickBranch.ts), so pressing
 *    again asks with that name and the host reuses the worktree if it was made — no second worktree, no automatic resend.
 *    A definite refusal from the host (not a Git repository, the hard limit, a busy lease…) shows the host's sentence
 *    instead of 'unknown' (quickCreateFailure); a popover reopened while a create is still out says it is in flight;
 *  - a create still running when the popover closes keeps going and opens what was pressed; it never closes the popover
 *    open by then (another project's, or a reopen), and a failure it meets then goes to `onLateError`. While it is out
 *    only new worktrees wait: an existing worktree still starts, and the note says both (quickCreateBlock);
 *  - a kept name still asks at the hard limit: pressing again is a reuse the host answers before its limit check;
 *  - the session start is the shared tail (src/projectTargetOpen.ts) with its own uncertain-start fence.
 * Keyboard: the focus sits on the first control that can act — the primary AI, another AI, an existing worktree, the
 * name — else on the dialog itself, and moves again when that control turns off; never on <body>, which the sidebar's
 * Tab order cannot bring back here (the popover is portaled to the end of the page). Where the person puts it, and a
 * control they use, stays theirs: besides a control turning off, only an untouched name field the options make a
 * stand-in for a listed worktree moves, once.
 * This Mac's main window only: no remote DTO, no phone path. Pointer events only (Tauri swallows HTML5 drag).
 */
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {requestWorkroomStartFromOptions, requestWorkroomStartFromWorktree} from './aiTerminalClient';
import {launchChoiceLabel, launchChoiceTarget, WORKROOM_LAUNCH_CHOICES, type HermesVariant, type WorkroomLaunchChoice} from './hermesVariants';
import {useHermesVariants} from './hermesVariantsClient';
import {hermesVariantCopy} from './i18n';
import {useAppLanguage} from './useAppLanguage';
import {WorkroomBypassTag} from './WorkroomBypassTag';
import {splitWorkroomLaunchChoices, useWorkroomDefaultChoice, WORKROOM_LAUNCH_ALL_HIDDEN_TEXT} from './workroomDefaultAgent';
import {normalizeWorkroomBranchName, type WorkroomStartFromOptions, type WorkroomStartFromWorktree} from './workroomStartFrom';
import {quickBranchName, quickBranchPending, quickCreateBlock, quickCreateFailure, quickFlyingText, quickOptionsNotGit, quickStartWorktrees, quickUnknownLateText, quickUnknownText} from './workroomQuickBranch';
import './ProjectQuickWorktreeStart.css';

export interface ProjectQuickWorktreeStartProps {
  project: {id: string; name: string};
  /** The button that opened it: the popover sits next to it and does not close when it is pressed again. */
  anchor: HTMLElement | null;
  /** The AIs the person shows (src/launchAgentVisibility.ts). */
  shown?: (choice: WorkroomLaunchChoice) => boolean;
  /** The primary checkout's current branch, when this window knows it: a new branch starts from its HEAD. */
  baseBranch?: string | null;
  /** Starts (or reuses) the session in that target and opens it. */
  onOpen(targetId: string, label: string, agent: AiTerminalAgent, variant?: HermesVariant): Promise<unknown>;
  onClose(): void;
  /** A failure that arrives after this popover closed: no popover can show it, so the window says it (a toast). */
  onLateError?(message: string): void;
  /** 「승인 없이 실행」 is on: the AI buttons start without approvals, and a 「권한 우회」 tag says so beside them. */
  bypassPermissions?: boolean;
}

const testIdOf = (choice: string) => choice.replace(/[^a-z0-9]+/g, '-');
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

export function ProjectQuickWorktreeStart({project, anchor, shown, baseBranch, onOpen, onClose, onLateError, bypassPermissions = false}: ProjectQuickWorktreeStartProps) {
  const [lang] = useAppLanguage(), copy = hermesVariantCopy(lang);
  const preferred = useWorkroomDefaultChoice();
  const variants = useHermesVariants();
  const [options, setOptions] = useState<WorkroomStartFromOptions | null>(null);
  const [loadError, setLoadError] = useState('');
  const [notGit, setNotGit] = useState(false);
  useSyncExternalStore(quickBranchPending.subscribe, quickBranchPending.version, quickBranchPending.version);
  const pendingName = quickBranchPending.get(project.id), pendingState = quickBranchPending.state(project.id);
  const [branch, setBranch] = useState(() => pendingName ?? quickBranchName());
  const [existing, setExisting] = useState<WorkroomStartFromWorktree | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState<'create' | 'open' | null>(null);
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<CSSProperties>({visibility: 'hidden'});
  // A request still running after this popover closed must not close the one open then (another project's, or a reopen),
  // and what it has to say goes to the window instead.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const close = () => { if (mounted.current) onClose(); };
  const fail = (text: string) => { if (mounted.current) setError(text); else onLateError?.(`${project.name} · ${text}`); };

  const readOptions = (live: () => boolean = () => mounted.current) => requestWorkroomStartFromOptions(project.id)
    .then(value => { if (live()) { setOptions(value); setLoadError(''); setNotGit(false); } })
    .catch(reason => { if (live()) { setLoadError(errorText(reason) || '워크트리 정보를 읽지 못했습니다.'); setNotGit(quickOptionsNotGit(reason)); } });
  useEffect(() => {
    let live = true;
    void readOptions(() => live);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  // Next to the button, inside the window; above it when there is no room below.
  useLayoutEffect(() => {
    const measure = () => {
      const node = root.current; if (!node) return;
      const width = Math.min(380, window.innerWidth - 16);
      const box = anchor?.getBoundingClientRect() ?? {left: 8, right: 8 + width, top: 8, bottom: 8};
      const height = node.offsetHeight;
      const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
      const below = box.bottom + 6, above = box.top - 6 - height;
      const top = below + height <= window.innerHeight - 8 || above < 8 ? Math.max(8, Math.min(below, window.innerHeight - height - 8)) : above;
      setPlace({left, top, width});
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anchor, options, loadError, error, moreOpen, existing, pendingState]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target || root.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    // Escape gives the keyboard back to the button that opened it.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); anchor?.focus({preventScroll: true}); onClose(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [anchor, onClose]);

  const unavailable = (choice: string) => variants.items.some(item => item.choice === choice && !item.available);
  const {front, rest, allHidden} = splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, preferred, shown);
  const flying = pendingState === 'flying' && busy !== 'create';
  // The field still holds a kept name: pressing again asks to reuse that worktree (quickCreateBlock).
  const reuseKept = !!pendingName && pendingName === branch && (pendingState === 'unknown' || pendingState === 'made');
  const block = quickCreateBlock({existing: !!existing, notGit, flying, mayCreateNew: options ? options.budget.mayCreateNew : null, reuseKept});
  const atLimit = block === 'limit';

  // The keyboard's place: placed once the popover is visible (a `visibility:hidden` element refuses focus, and Enter
  // would then reach the sidebar button and close it again); placed again when the focused control turns off or goes
  // away (the options arrive at the limit, a create starts) or sits on the dialog itself while a control can act; after
  // 「⋯」, on the first revealed AI that can start. Where the person puts the keyboard, and a control they use, is final
  // (re-review 2026-12-06): the one other move — off the name field, taken only because no AI and no listed worktree
  // could act yet, to the worktree the options then list — happens at most once, when the options settle, and only while
  // the keyboard still sits on that automatic pick untouched. A key, typing, a pointer press or any other focus in the
  // popover ends the pick (`personActed`), and 「⋯」 ends the move.
  const placed = place.visibility !== 'hidden';
  const placedOnce = useRef(false);
  const autoFocus = useRef<HTMLElement | null>(null);
  const standInDone = useRef(false);
  const revealing = useRef(false);
  const optionsSettled = options !== null || loadError !== '';
  const unavailableKey = variants.items.filter(item => !item.available).map(item => item.choice).join(',');
  useEffect(() => {
    const node = root.current;
    if (!placed || !node) return;
    const usable = (selector: string) => [...node.querySelectorAll<HTMLButtonElement | HTMLInputElement>(selector)].find(element => !element.disabled) ?? null;
    const best = (): HTMLElement => usable('[data-quick-primary="true"]') ?? usable('.quick-worktree-ais button')
      ?? usable('[data-testid="quick-worktree-existing"]') ?? usable('[data-testid="quick-worktree-branch"]') ?? node;
    const put = (target: HTMLElement) => { autoFocus.current = target; if (document.activeElement !== target) target.focus({preventScroll: true}); };
    if (revealing.current && moreOpen) { revealing.current = false; standInDone.current = true; put(usable('[data-quick-revealed="true"]') ?? best()); return; }
    const active = document.activeElement as HTMLElement | null;
    const lost = !placedOnce.current || !active || active === document.body || active === node
      || (node.contains(active) && (active as HTMLButtonElement).disabled === true);
    const standIn = optionsSettled && !standInDone.current && !!active && active === autoFocus.current
      && active.matches('[data-testid="quick-worktree-branch"]');
    placedOnce.current = true;
    if (optionsSettled) standInDone.current = true;
    if (lost || standIn) put(best());
  }, [placed, block, busy, existing, moreOpen, options, optionsSettled, unavailableKey]);
  const personActed = () => { autoFocus.current = null; };

  const start = async (choice: WorkroomLaunchChoice) => {
    if (busy || block) return;
    setError('');
    const {agent, variant} = launchChoiceTarget(choice);
    if (existing) {
      setBusy('open');
      try { await onOpen(existing.targetId, `${project.name} · ${existing.branch ?? '분리된 워크트리'}`, agent, variant); close(); }
      catch (reason) { fail(errorText(reason)); }
      finally { if (mounted.current) setBusy(null); }
      return;
    }
    let name: string;
    try { name = normalizeWorkroomBranchName(branch); } catch (reason) { setError(errorText(reason)); return; }
    // Kept before asking: if the answer is lost, the next press asks with this same name.
    quickBranchPending.remember(project.id, name);
    setBusy('create');
    let made: {targetId: string; branch: string};
    try { made = await requestWorkroomStartFromWorktree({targetId: project.id, branch: name}); }
    catch (reason) {
      const failure = quickCreateFailure(reason);
      // A definite refusal: the host's own sentence, nothing was made. 'made' keeps the name so pressing again reuses it.
      if (failure === 'refused') quickBranchPending.forget(project.id);
      else quickBranchPending.settle(project.id, failure);
      if (mounted.current) {
        // 'unknown' has one sentence, the pending note under the name (it matches what pressing again does).
        setError(failure === 'unknown' ? '' : errorText(reason));
        setBusy(null);
      } else onLateError?.(`${project.name} · ${failure === 'unknown' ? quickUnknownLateText(name) : errorText(reason)}`);
      // A lost answer may still have made it: read the list again (a read, never a resend) so 「기존 워크트리」 is current.
      if (failure !== 'refused' && mounted.current) void readOptions();
      return;
    }
    quickBranchPending.forget(project.id);
    // Closed meanwhile: the person still asked for this session, so it opens (the shared tail focuses an open window).
    if (mounted.current) { setBranch(made.branch); setBusy('open'); }
    try { await onOpen(made.targetId, `${project.name} · ${made.branch}`, agent, variant); close(); }
    catch (reason) { fail(`워크트리 「${made.branch}」는 준비됐습니다. ${errorText(reason)}`); }
    finally { if (mounted.current) setBusy(null); }
  };
  const newName = () => { quickBranchPending.forget(project.id); setError(''); setExisting(null); setBranch(quickBranchName()); };

  const aiButton = (choice: WorkroomLaunchChoice, index: number) => {
    const label = launchChoiceLabel(choice);
    return <button key={choice} type="button" className={`quick-worktree-ai${index === 0 ? ' quick-worktree-ai--primary' : ''}`} data-testid={`quick-worktree-start-${testIdOf(choice)}`}
      data-quick-primary={index === 0 ? 'true' : undefined} data-quick-revealed={index >= front.length ? 'true' : undefined}
      disabled={!!busy || block !== null || unavailable(choice)}
      title={`${existing ? `워크트리 ${existing.branch ?? '분리된 워크트리'}` : '새 워크트리'}에서 ${label}로 작업을 시작합니다${bypassPermissions ? ' · 승인 없이 실행 (권한 우회)' : ''}`} onClick={() => void start(choice)}>
      {label}{index === 0 && preferred && preferred === choice ? <span className="quick-worktree-default"> · 기본</span> : null}
    </button>;
  };
  const worktrees = options ? quickStartWorktrees(options.worktrees) : [];
  const missing = [...front, ...(moreOpen ? rest : [])].flatMap(choice => variants.items.filter(item => item.choice === choice && !item.available));
  // The in-flight note stays whatever the field or the choice says (it is why new worktrees wait). The kept-name notes
  // point at pressing again, so they show only while that press is possible.
  const pendingNote = flying && pendingName ? <p className="quick-worktree-note" role="status" data-testid="quick-worktree-flying">{quickFlyingText(pendingName, worktrees.length > 0)}</p>
    : existing || pendingName !== branch || block ? null
    : pendingState === 'unknown' ? <p className="quick-worktree-note quick-worktree-note--warn" role="status" data-testid="quick-worktree-pending">
        {quickUnknownText(!!options && !options.budget.mayCreateNew)}</p>
    : pendingState === 'made' && !error ? <p className="quick-worktree-note quick-worktree-note--warn" role="status" data-testid="quick-worktree-made">
        「{pendingName}」 워크트리는 이미 있습니다. 아래 「기존 워크트리」에서 고르거나 같은 이름으로 다시 누르세요.</p>
    : null;
  return createPortal(<div ref={root} className="quick-worktree" data-testid="quick-worktree-popover" role="dialog" tabIndex={-1} aria-label={`${project.name} · 새 워크트리에서 작업`}
    style={{...place, position: 'fixed'}} onPointerDown={event => { event.stopPropagation(); personActed(); }}
    onKeyDown={personActed} onInput={personActed} onFocus={event => { if (event.target !== autoFocus.current) personActed(); }}>
    <header className="quick-worktree-head"><strong>{project.name}</strong><span>새 워크트리에서 작업</span></header>
    {existing
      ? <p className="quick-worktree-note" data-testid="quick-worktree-existing-chosen">기존 워크트리 <code>{existing.branch ?? '분리된 워크트리'}</code>에서 시작합니다.
          <button type="button" className="quick-worktree-link" onClick={() => setExisting(null)}>새 워크트리로</button></p>
      : <label className="quick-worktree-branch"><span>새 브랜치</span>
          <input data-testid="quick-worktree-branch" value={branch} maxLength={120} spellCheck={false} autoComplete="off" disabled={!!busy}
            onChange={event => { setBranch(event.target.value); setError(''); }}/>
          <button type="button" className="quick-worktree-link" data-testid="quick-worktree-new-name" disabled={!!busy || flying} onClick={newName}>새 이름</button>
        </label>}
    {!existing && !notGit && <p className="quick-worktree-note">{baseBranch ? <>메인 체크아웃의 지금 커밋(<code>{baseBranch}</code>)에서 갈라집니다.</> : '메인 체크아웃의 지금 커밋에서 갈라집니다.'}</p>}
    {pendingNote}
    {options && (options.budget.state !== 'ok' || atLimit) && <p className={`quick-worktree-note${atLimit ? ' quick-worktree-note--warn' : ''}`} role="status" data-testid="quick-worktree-budget">{options.budget.message}</p>}
    {loadError && <p className="quick-worktree-note quick-worktree-note--warn" role="status" data-testid="quick-worktree-load-error">{loadError}{notGit ? '' : ' 워크트리 한도는 만들 때 이 Mac이 다시 확인합니다.'}</p>}
    <div className="quick-worktree-ais" role="group" aria-label="시작할 AI">
      {front.map(aiButton)}
      {rest.length > 0 && !moreOpen && <button type="button" className="quick-worktree-ai quick-worktree-ai--more" data-testid="quick-worktree-more" aria-expanded="false"
        aria-label={`다른 AI ${rest.length}개 보기`} disabled={!!busy || block !== null} onClick={() => { revealing.current = true; setMoreOpen(true); }}>⋯</button>}
      {moreOpen && rest.map((choice, index) => aiButton(choice, front.length + index))}
      {bypassPermissions && <WorkroomBypassTag testId="quick-worktree-bypass"/>}
    </div>
    {allHidden && <p className="quick-worktree-note" data-testid="quick-worktree-all-hidden">{WORKROOM_LAUNCH_ALL_HIDDEN_TEXT}</p>}
    {missing.map(item => <p key={item.choice} className="quick-worktree-note" data-testid="quick-worktree-missing">{launchChoiceLabel(item.choice)}: {copy.missing.replace('{provider}', item.provider)}</p>)}
    {busy && <p className="quick-worktree-note" role="status">{busy === 'create' ? '워크트리를 만드는 중…' : '작업 세션을 여는 중…'}</p>}
    {error && <p className="quick-worktree-note quick-worktree-note--error" role="alert" data-testid="quick-worktree-error">{error}</p>}
    {worktrees.length > 0 && <div className="quick-worktree-existing" role="group" aria-label="기존 워크트리">
      <span className="quick-worktree-caption">기존 워크트리</span>
      {worktrees.map(item => <button key={item.targetId} type="button" className="quick-worktree-existing-item" data-testid="quick-worktree-existing" aria-pressed={existing?.targetId === item.targetId}
        disabled={!!busy} onClick={() => { setExisting(current => current?.targetId === item.targetId ? null : item); setError(''); }}>
        {item.branch ?? '분리된 워크트리'}{item.locked ? ' · 잠김' : ''}</button>)}
    </div>}
  </div>, document.body);
}
