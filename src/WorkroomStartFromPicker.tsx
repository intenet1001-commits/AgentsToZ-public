import {useEffect, useRef, useState} from 'react';
import {requestWorkroomStartFromOptions, requestWorkroomStartFromWorktree} from './aiTerminalClient';
import {WORKROOM_START_FROM_FORK_UNCONFIRMED, type WorkroomStartFromOptions} from './workroomStartFrom';
import './WorkroomStartFromPicker.css';

export type WorkroomStartFromMode = 'folder' | 'worktree' | 'branch' | 'pr';

const MODES: {id: WorkroomStartFromMode; label: string; hint: string}[] = [
  {id: 'folder', label: '프로젝트 폴더', hint: '등록된 프로젝트 폴더에서 시작합니다'},
  {id: 'worktree', label: '기존 워크트리', hint: '이 프로젝트의 git worktree 중 하나에서 시작합니다'},
  {id: 'branch', label: '브랜치', hint: '브랜치를 워크트리로 열고 그곳에서 시작합니다'},
  {id: 'pr', label: 'PR', hint: 'GitHub PR을 새 워크트리로 가져와 그곳에서 시작합니다'},
];

/**
 * 「시작 위치」 in the desktop 「+ 새 세션」 card (src/workroomStartFrom.ts). It only chooses the session's target: the
 * ordinary 「시작」 then launches there. A branch or PR makes its worktree once, when the person presses the button —
 * never on its own, never again after an unclear answer (the same branch or PR reuses what was made).
 * The target always matches the mode: picking a mode returns the card to the project folder, and until that mode's own
 * choice is made (a worktree picked, a branch or PR fetched) `onWaiting(true)` holds 「시작」 back.
 */
export function WorkroomStartFromPicker({projectTargetId: suppliedProject, target, busy, onTarget, onTargetsChanged, onWaiting}: {
  /**
   * The registered project of the card's current choice (its own id when it is a main checkout). Empty while a worktree
   * made here is not yet in the target list: the card keeps the project it had instead of closing.
   */
  projectTargetId: string;
  target: string;
  busy: boolean;
  onTarget(targetId: string): void;
  onTargetsChanged(): void;
  /** True while a non-folder mode has no choice of its own yet, or a worktree is being made: the card's 「시작」 waits. */
  onWaiting?(waiting: boolean): void;
}) {
  const [mode, setMode] = useState<WorkroomStartFromMode>('folder');
  const [options, setOptions] = useState<WorkroomStartFromOptions | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [branch, setBranch] = useState('');
  const [pr, setPr] = useState('');
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState(false);
  const [forkWarning, setForkWarning] = useState<{pr: number; message: string} | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  /** Bumped whenever the person changes the project or the mode: a worktree answer for an older choice is not applied. */
  const choice = useRef(0);
  const lastProject = useRef(suppliedProject);
  if (suppliedProject) lastProject.current = suppliedProject;
  const projectTargetId = suppliedProject || lastProject.current;

  useEffect(() => { choice.current++; setMode('folder'); setOptions(null); setNotice(''); setError(''); setLoadError(''); setChosen(false); setForkWarning(null); }, [projectTargetId]);
  useEffect(() => {
    if (mode === 'folder' || !projectTargetId) return;
    const mine = ++generation.current;
    setLoading(true); setLoadError('');
    requestWorkroomStartFromOptions(projectTargetId)
      .then(value => { if (mine === generation.current) setOptions(value); })
      .catch(reason => { if (mine === generation.current) setLoadError(reason instanceof Error ? reason.message : '시작 위치 정보를 읽지 못했습니다.'); })
      .finally(() => { if (mine === generation.current) setLoading(false); });
  }, [mode, projectTargetId, reload]);
  const waiting = !!projectTargetId && (creating || (mode !== 'folder' && !chosen));
  useEffect(() => { onWaiting?.(waiting); }, [waiting, onWaiting]);
  useEffect(() => () => onWaiting?.(false), [onWaiting]);

  if (!projectTargetId) return null;
  const pick = (next: WorkroomStartFromMode) => {
    choice.current++;
    setMode(next); setError(''); setNotice(''); setChosen(false); setForkWarning(null);
    // Every mode starts from the project folder: a worktree chosen or made under another mode never carries over.
    if (target !== projectTargetId) onTarget(projectTargetId);
  };
  const budget = options?.budget;
  const atLimit = !!budget && !budget.mayCreateNew;
  const create = async (request: {branch: string} | {pr: number; forkConfirmed?: true}) => {
    if (creating || busy) return;
    const project = projectTargetId;
    const mine = choice.current;
    setCreating(true); setError(''); setNotice(''); setChosen(false); setForkWarning(null);
    // Until this answers, the card targets the project folder, so a failure never leaves an older worktree selected.
    if (target !== project) onTarget(project);
    try {
      const result = await requestWorkroomStartFromWorktree({targetId: project, ...request});
      onTargetsChanged();
      // The person moved on (another project or mode) while this ran: the worktree exists, but the card is not switched.
      if (mine !== choice.current) return;
      onTarget(result.targetId);
      setChosen(true);
      setNotice(`${result.notice} 「시작」을 누르면 이 워크트리에서 세션을 엽니다.`);
      setReload(value => value + 1);
    } catch (reason) {
      if (mine !== choice.current) return;
      const code = (reason as {code?: unknown} | null)?.code;
      if (code === WORKROOM_START_FROM_FORK_UNCONFIRMED && 'pr' in request) setForkWarning({pr: request.pr, message: reason instanceof Error ? reason.message : ''});
      else setError(reason instanceof Error ? reason.message : '워크트리를 준비하지 못했습니다.');
    } finally { setCreating(false); }
  };
  const prNumber = /^\d{1,7}$/.test(pr.trim()) ? Number(pr.trim()) : 0;
  const ghReady = options?.github.state === 'ready';
  const disabled = busy || creating;

  return <div className="workroom-start-from" data-testid="workroom-start-from" data-mode={mode} data-waiting={waiting ? 'true' : 'false'}>
    <div className="workroom-start-from-modes" role="radiogroup" aria-label="시작 위치">
      <span className="workroom-start-from-caption" aria-hidden="true">시작 위치</span>
      {MODES.map(item => <button key={item.id} type="button" role="radio" aria-checked={mode === item.id} title={item.hint} disabled={disabled}
        className="workroom-start-from-mode" data-testid={`workroom-start-from-mode-${item.id}`} onClick={() => pick(item.id)}>{item.label}</button>)}
    </div>
    {mode !== 'folder' && loading && !options && <p className="ai-terminal-hint" role="status">워크트리 정보를 읽는 중…</p>}
    {mode !== 'folder' && loadError && <p className="ai-terminal-error" role="alert" data-testid="workroom-start-from-load-error">{loadError}</p>}
    {mode === 'worktree' && options && (options.worktrees.length
      ? <label className="workroom-start-from-row"><span>워크트리</span>
        <select className="ai-terminal-select" data-testid="workroom-start-from-worktree" disabled={disabled}
          value={options.worktrees.some(item => item.targetId === target) ? target : ''}
          onChange={event => { if (event.target.value) { onTarget(event.target.value); setChosen(true); setNotice(''); } }}>
          <option value="">워크트리 선택</option>
          {options.worktrees.map(item => <option key={item.targetId} value={item.targetId}>{item.branch ?? '분리된 워크트리'}{item.locked ? ' · 잠김' : ''}</option>)}
        </select></label>
      : <p className="ai-terminal-hint" data-testid="workroom-start-from-worktree-empty">이 프로젝트에 연결된 워크트리가 없습니다. 「브랜치」로 만들 수 있습니다.</p>)}
    {mode === 'branch' && options && <form className="workroom-start-from-row" onSubmit={event => { event.preventDefault(); if (branch.trim() && !atLimit) void create({branch: branch.trim()}); }}>
      <label><span className="ai-terminal-sr-only">브랜치 이름</span>
        <input className="workroom-start-from-input" data-testid="workroom-start-from-branch" value={branch} disabled={disabled} maxLength={120}
          placeholder="브랜치 이름 (예: fix/login)" autoComplete="off" spellCheck={false} onChange={event => setBranch(event.target.value)}/></label>
      <button type="submit" className="ai-terminal-btn ai-terminal-btn--small" data-testid="workroom-start-from-create" disabled={disabled || !branch.trim() || atLimit}>
        {creating ? '만드는 중…' : '워크트리 열기'}</button>
    </form>}
    {mode === 'pr' && options && (ghReady
      ? <form className="workroom-start-from-row" onSubmit={event => { event.preventDefault(); if (prNumber && !atLimit) void create({pr: prNumber}); }}>
        <label><span className="ai-terminal-sr-only">PR 번호</span>
          <input className="workroom-start-from-input" data-testid="workroom-start-from-pr" value={pr} disabled={disabled} inputMode="numeric" maxLength={8}
            placeholder="PR 번호 (예: 179)" autoComplete="off" onChange={event => { setPr(event.target.value.replace(/^#/, '')); setForkWarning(null); }}/></label>
        <button type="submit" className="ai-terminal-btn ai-terminal-btn--small" data-testid="workroom-start-from-pr-create" disabled={disabled || !prNumber || atLimit}>
          {creating ? '가져오는 중…' : 'PR 가져오기'}</button>
      </form>
      : <p className="ai-terminal-error" role="alert" data-testid="workroom-start-from-gh" data-state={options.github.state}>{options.github.message}</p>)}
    {mode === 'pr' && forkWarning && forkWarning.pr === prNumber && <div className="workroom-start-from-fork" role="alert" data-testid="workroom-start-from-fork">
      <p>{forkWarning.message}</p>
      <button type="button" className="ai-terminal-btn ai-terminal-btn--small" data-testid="workroom-start-from-fork-confirm" disabled={disabled || atLimit}
        onClick={() => void create({pr: forkWarning.pr, forkConfirmed: true})}>외부 PR 가져오기</button>
    </div>}
    {(mode === 'branch' || mode === 'pr') && budget && <p className={budget.state === 'ok' ? 'ai-terminal-hint' : 'workroom-start-from-budget'}
      role={budget.state === 'ok' ? undefined : 'status'} data-testid="workroom-start-from-budget" data-state={budget.state}>{budget.message}</p>}
    {mode === 'worktree' && budget && budget.state !== 'ok' && <p className="workroom-start-from-budget" data-testid="workroom-start-from-budget" data-state={budget.state}>{budget.message}</p>}
    {mode !== 'folder' && !chosen && !creating && options && <p className="ai-terminal-hint" data-testid="workroom-start-from-waiting">
      {mode === 'worktree' ? '워크트리를 고르면 「시작」할 수 있습니다.' : mode === 'branch' ? '「워크트리 열기」를 마치면 「시작」할 수 있습니다.' : 'PR을 가져오면 「시작」할 수 있습니다.'}</p>}
    {notice && <p className="ai-terminal-hint" role="status" data-testid="workroom-start-from-notice">{notice}</p>}
    {error && <p className="ai-terminal-error" role="alert" data-testid="workroom-start-from-error">{error}</p>}
  </div>;
}
