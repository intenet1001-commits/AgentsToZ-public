/**
 * The desktop Workroom's diff review and git flow (2026-12-01, mission 9). Opened from the turn timeline:
 * - a turn's file → that file's diff for the turn (against the commit the turn started from), with the turn's other files beside it;
 * - 「변경 사항」 → the session folder against HEAD (staged / unstaged / new) or against a base branch (picker), and the
 *   person's git actions beside it: stage / unstage a file, commit with a message, pull (fast-forward only), push (after a
 *   confirmation, never forced). Each action is one click and one request; an answer that did not arrive is shown as
 *   unknown with 「결과 확인」 — a read-only ask for that request id's receipt (never a run; after a sidecar restart it says
 *   there is no record) — and is never re-sent by itself.
 *
 * Read-only diffs come from the host's git (src/workroomGitReviewHost.ts) — no AI call. Long diffs are virtualized: only the
 * rows on screen are in the DOM. Desktop only; nothing here reaches a phone.
 */
import {WorkroomPathText} from './WorkroomPathText';
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode} from 'react';
import {
  readWorkroomGitDiff, readWorkroomGitStatus, readWorkroomTurnDiff, sendWorkroomGitAction, checkWorkroomGitReceipt, newWorkroomGitRequestId, WORKROOM_GIT_ACTION_LABEL,
  type WorkroomGitActionInput, type WorkroomGitAnswer,
} from './workroomGitReviewClient';
import {
  WORKROOM_GIT_REFUSAL_TEXT, WORKROOM_GIT_STATUS_TEXT, workroomGitShortHash,
  type WorkroomGitDiff, type WorkroomGitDiffRow, type WorkroomGitDiffSide, type WorkroomGitReceipt, type WorkroomGitReviewAction, type WorkroomGitStatus,
} from './workroomGitReviewProtocol';
import {WORKROOM_TURN_CHANGE_NOTE_TEXT, type WorkroomTurnChangedFile} from './workroomTurnChangesProtocol';
import './WorkroomGitReview.css';

export const WORKROOM_DIFF_ROW_PX = 20;
const OVERSCAN = 30;

// ---- syntax-light ---------------------------------------------------------------------------------------------------

const KEYWORDS = /^(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|import|from|export|default|class|interface|type|enum|extends|implements|async|await|new|try|catch|finally|throw|def|fn|pub|use|mod|struct|impl|match|trait|self|Self|true|false|null|undefined|None|True|False|in|of|as|is|not|and|or|lambda|yield|with|package|func|go|defer|static|public|private|protected|void|int|string|bool)$/;
const HASH_COMMENT = /\.(py|sh|bash|zsh|rb|ya?ml|toml|r|pl|conf|ini|dockerfile|mk)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.env[^/]*)$/i;
const NO_HIGHLIGHT = /\.(md|txt|json|lock|csv|svg|html?)$/i;
export type WorkroomDiffToken = {k: 'kw' | 'str' | 'com' | 'num' | null; s: string};
/** A cheap, per-line highlight: strings, comments, numbers and keywords. Never multi-line state — a diff row stands alone. */
export function workroomDiffTokens(text: string, path: string): WorkroomDiffToken[] {
  if (NO_HIGHLIGHT.test(path) || text.length > 600) return [{k: null, s: text}];
  const hash = HASH_COMMENT.test(path);
  const pattern = hash
    ? /(#.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\b\d[\d_.]*\b)|([A-Za-z_][A-Za-z0-9_]*)/g
    : /(\/\/.*$|\/\*.*?(?:\*\/|$)|^\s*\*.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\d_.]*\b)|([A-Za-z_$][A-Za-z0-9_$]*)/g;
  const out: WorkroomDiffToken[] = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    const kind: WorkroomDiffToken['k'] = match[1] ? 'com' : match[2] ? 'str' : match[3] ? 'num' : match[4] && KEYWORDS.test(match[4]) ? 'kw' : null;
    if (!kind) continue;
    if (at > last) out.push({k: null, s: text.slice(last, at)});
    out.push({k: kind, s: match[0]});
    last = at + match[0].length;
  }
  if (last < text.length) out.push({k: null, s: text.slice(last)});
  return out.length ? out : [{k: null, s: text}];
}

// ---- the diff view --------------------------------------------------------------------------------------------------

/** Which rows a viewport of `height` px scrolled to `top` draws (with overscan): [first, end). */
export function workroomDiffWindow(rows: number, top: number, height: number, rowPx = WORKROOM_DIFF_ROW_PX, overscan = OVERSCAN): [number, number] {
  const first = Math.max(0, Math.floor(top / rowPx) - overscan);
  const end = Math.min(rows, Math.ceil((top + Math.max(height, rowPx)) / rowPx) + overscan);
  return [first, Math.max(first, end)];
}

function DiffRow({row, path, top}: {row: WorkroomGitDiffRow; path: string; top: number}) {
  const tokens = row.t === 'h' || row.t === 'n' ? null : workroomDiffTokens(row.s, path);
  return <div className={`workroom-diff-row workroom-diff-row--${row.t}`} style={{top}} data-row-kind={row.t}>
    <span className="workroom-diff-no" aria-hidden="true">{row.o ?? ''}</span>
    <span className="workroom-diff-no" aria-hidden="true">{row.n ?? ''}</span>
    <span className="workroom-diff-mark" aria-hidden="true">{row.t === 'a' ? '+' : row.t === 'd' ? '−' : row.t === 'n' ? '\\' : ''}</span>
    <code className="workroom-diff-code">{tokens ? tokens.map((token, i) => token.k ? <span key={i} className={`workroom-diff-tok--${token.k}`}>{token.s}</span> : token.s) : row.s}</code>
  </div>;
}

export function WorkroomDiffView({diff, testId = 'workroom-diff'}: {diff: WorkroomGitDiff; testId?: string}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({top: 0, height: 480});
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    node.scrollTop = 0;
    setView({top: 0, height: node.clientHeight || 480});
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setView(current => ({...current, height: node.clientHeight || current.height})));
    observer.observe(node);
    return () => observer.disconnect();
  }, [diff]);
  const [first, end] = workroomDiffWindow(diff.rows.length, view.top, view.height);
  const counts = diff.added !== null && diff.deleted !== null ? <span className="workroom-diff-counts"><span className="workroom-git-added">+{diff.added}</span> <span className="workroom-git-deleted">−{diff.deleted}</span></span> : null;
  const notes: string[] = [];
  if (diff.drifted) notes.push('턴이 끝난 뒤 이 파일이 다시 바뀌었습니다. 아래는 지금 내용을 턴 시작 커밋과 비교한 것입니다.');
  if (diff.carried) notes.push('턴 전부터 수정 중이던 파일이라 턴 전의 변경도 함께 보입니다.');
  if (diff.truncated) notes.push(`변경이 길어 처음 ${diff.rows.length.toLocaleString()}줄까지만 보여 줍니다.`);
  let body: ReactNode;
  if (diff.kind === 'text') {
    body = <div ref={scroller} className="workroom-diff-scroll" data-testid={`${testId}-scroll`} tabIndex={0} role="region" aria-label={`${diff.path} 변경 내용 ${diff.rows.length}줄`}
      onScroll={event => { const node = event.currentTarget; setView({top: node.scrollTop, height: node.clientHeight}); }}>
      <div className="workroom-diff-rows" style={{height: diff.rows.length * WORKROOM_DIFF_ROW_PX}} data-rows={diff.rows.length}>
        {diff.rows.slice(first, end).map((row, i) => <DiffRow key={first + i} row={row} path={diff.path} top={(first + i) * WORKROOM_DIFF_ROW_PX}/>)}
      </div>
    </div>;
  } else {
    const text = diff.kind === 'binary' ? '바이너리 파일이라 내용 비교를 보여 주지 않습니다.'
      : diff.kind === 'large' ? `파일이나 변경이 너무 커서 내용은 보여 주지 않습니다${diff.added !== null ? ` (+${diff.added} −${diff.deleted})` : ''}. 터미널이나 편집기에서 확인하세요.`
      : diff.kind === 'missing' ? (diff.untracked ? '파일이 지금 폴더에 없어 내용을 보여 줄 수 없습니다.' : '턴 전부터 있던 새 파일이 이 턴에 지워졌습니다. 내용은 남아 있지 않습니다.')
      : '비교 기준과 지금 내용이 같습니다.';
    body = <p className="workroom-diff-summary" data-testid={`${testId}-summary`} data-kind={diff.kind}>{text}</p>;
  }
  return <section className="workroom-diff" data-testid={testId} data-kind={diff.kind} aria-label={`${diff.path} 비교`}>
    <header className="workroom-diff-head">
      <span className="workroom-diff-path" title={diff.path}><bdi>{diff.path}</bdi></span>
      {counts}
      <span className="workroom-diff-against">기준: {diff.against}{diff.untracked ? ' · 새 파일' : ''}</span>
    </header>
    {notes.map(note => <p key={note} className="workroom-diff-note" role="note">{note}</p>)}
    {body}
  </section>;
}

// ---- the dialog -----------------------------------------------------------------------------------------------------

export type WorkroomGitDialogMode =
  | {kind: 'turn'; startedAt: number; turnIndex: number; files: WorkroomTurnChangedFile[]; path: string}
  | {kind: 'changes'};

type Loaded<T> = {state: 'loading'} | {state: 'failed'} | {state: 'refused'; text: string} | {state: 'ready'; value: T};
const loaded = <T,>(answer: WorkroomGitAnswer | null, pick: (answer: WorkroomGitAnswer) => T | undefined): Loaded<T> => {
  if (!answer) return {state: 'failed'};
  if ('refusal' in answer) return {state: 'refused', text: `${WORKROOM_GIT_REFUSAL_TEXT[answer.refusal]}${answer.detail ? ` ${answer.detail}` : ''}`};
  const value = pick(answer);
  return value === undefined ? {state: 'failed'} : {state: 'ready', value};
};
const NOT_ASKED = '이 Mac의 워크룸 서버에 물어보지 못했습니다. 잠시 뒤 다시 눌러 보세요.';

function Loading<T>({value, children, testId}: {value: Loaded<T>; children: (value: T) => ReactNode; testId: string}) {
  if (value.state === 'loading') return <p className="workroom-git-note" role="status">불러오는 중…</p>;
  if (value.state === 'failed') return <p className="workroom-git-note" role="status" data-testid={`${testId}-failed`}>{NOT_ASKED}</p>;
  if (value.state === 'refused') return <p className="workroom-git-note workroom-git-note--refused" role="status" data-testid={`${testId}-refused`}>{value.text}</p>;
  return <>{children(value.value)}</>;
}

interface Pending {requestId: string; input: WorkroomGitActionInput; state: 'running' | 'unknown'}
interface ActionLog {at: number; action: WorkroomGitReviewAction; text: string; outcome: WorkroomGitReceipt['outcome'] | 'unknown'}

const receiptText = (receipt: WorkroomGitReceipt) => {
  const label = WORKROOM_GIT_ACTION_LABEL[receipt.action];
  if (receipt.outcome === 'done') return `${label} 완료${receipt.head ? ` · HEAD ${workroomGitShortHash(receipt.head)}` : ''}`;
  if (receipt.outcome === 'refused') return `${label} 안 함 — ${receipt.refusal ? WORKROOM_GIT_REFUSAL_TEXT[receipt.refusal] : ''}`;
  if (receipt.outcome === 'unknown') return `${label} 결과 미확정 — ${WORKROOM_GIT_REFUSAL_TEXT[receipt.refusal === 'running' || receipt.refusal === 'no-receipt' ? receipt.refusal : 'unknown-outcome']}`;
  return `${label} 실패 — ${receipt.output.split('\n').filter(Boolean).slice(-2).join(' ') || 'git이 실패했습니다.'}`;
};

/** Ref names show by their position on the base list; the default first. */
function BasePicker({status, value, onChange}: {status: WorkroomGitStatus; value: string | null; onChange: (ref: string) => void}) {
  if (!status.bases.length) return <span className="workroom-git-note">비교할 브랜치가 없습니다.</span>;
  return <label className="workroom-git-base">
    <span>기준 브랜치</span>
    <select data-testid="workroom-git-base" value={value ?? status.defaultBase ?? status.bases[0]} onChange={event => onChange(event.target.value)}>
      {status.bases.map(ref => <option key={ref} value={ref}>{ref}{ref === status.defaultBase ? ' (기본)' : ''}</option>)}
    </select>
  </label>;
}

export function WorkroomGitDialog({sessionId, mode: initialMode, onClose}: {sessionId: string; mode: WorkroomGitDialogMode; onClose: () => void}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const [mode, setMode] = useState<WorkroomGitDialogMode>(initialMode);
  const [selected, setSelected] = useState<{path: string; side: WorkroomGitDiffSide} | null>(initialMode.kind === 'turn' ? {path: initialMode.path, side: 'head'} : null);
  const [diff, setDiff] = useState<Loaded<WorkroomGitDiff> | null>(null);
  const [status, setStatus] = useState<Loaded<WorkroomGitStatus> | null>(null);
  const [view, setView] = useState<'head' | 'base'>('head');
  const [base, setBase] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmPush, setConfirmPush] = useState(false);
  const [log, setLog] = useState<ActionLog[]>([]);
  const ask = useRef(0), diffAsk = useRef(0);

  useEffect(() => { const node = dialog.current; if (node && !node.open) { try { node.showModal(); } catch { node.setAttribute('open', ''); } } }, []);

  const loadStatus = useCallback((ref: string | null) => {
    const id = ++ask.current;
    setStatus({state: 'loading'});
    void readWorkroomGitStatus(sessionId, ref).then(answer => { if (id === ask.current) setStatus(loaded(answer, a => 'status' in a ? a.status : undefined)); });
  }, [sessionId]);
  useEffect(() => { if (mode.kind === 'changes') loadStatus(base); }, [mode.kind, base, loadStatus]);

  useEffect(() => {
    if (!selected) { setDiff(null); return; }
    const id = ++diffAsk.current;
    setDiff({state: 'loading'});
    const request = mode.kind === 'turn' ? readWorkroomTurnDiff(sessionId, mode.startedAt, selected.path)
      : readWorkroomGitDiff(sessionId, selected.path, selected.side, selected.side === 'base' ? base ?? (status?.state === 'ready' ? status.value.base?.ref ?? null : null) : null);
    void request.then(answer => { if (id === diffAsk.current) setDiff(loaded(answer, a => 'diff' in a ? a.diff : undefined)); });
    // status: only its base ref matters, read when the selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, mode, selected, base]);

  /** A click's action (new id) or 「결과 확인」 for a pending one (`check`: the read-only receipt ask — never the action again). */
  const run = (input: WorkroomGitActionInput, check?: string) => {
    if (pending?.state === 'running') return;
    const requestId = check ?? newWorkroomGitRequestId();
    setPending({requestId, input, state: 'running'});
    void (check ? checkWorkroomGitReceipt(sessionId, requestId, input.action) : sendWorkroomGitAction(sessionId, requestId, input)).then(answer => {
      if (!answer || !('receipt' in answer)) {
        // The answer did not arrive: unknown. Never re-sent here — 「결과 확인」 asks for this id's receipt on a click.
        setPending({requestId, input, state: 'unknown'});
        setLog(current => [{at: Date.now(), action: input.action, outcome: 'unknown' as const, text: `${WORKROOM_GIT_ACTION_LABEL[input.action]} 결과 미확정 — ${WORKROOM_GIT_REFUSAL_TEXT['unknown-outcome']}`}, ...current].slice(0, 20));
        return;
      }
      const receipt = answer.receipt;
      setPending(receipt.outcome === 'unknown' ? {requestId, input, state: 'unknown'} : null);
      setLog(current => [{at: receipt.at, action: receipt.action, outcome: receipt.outcome, text: receiptText(receipt)}, ...current].slice(0, 20));
      if (receipt.outcome === 'done' && receipt.action === 'commit') setMessage('');
      if (receipt.outcome !== 'refused' || receipt.refusal === 'not-listed') loadStatus(base);
      if (selected) setSelected({...selected});
    });
  };

  const close = () => { try { dialog.current?.close(); } catch { /* closed */ } onClose(); };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    // Inside the timeline or the session dialog: keys here are this dialog's, not theirs.
    event.stopPropagation();
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); close(); }
  };

  const ready = status?.state === 'ready' ? status.value : null;
  const blocked = ready ? ready.operation ? WORKROOM_GIT_REFUSAL_TEXT['in-progress'] : ready.conflicted ? WORKROOM_GIT_REFUSAL_TEXT.conflicted : null : null;
  const busy = pending?.state === 'running';
  const staged = ready ? ready.files.filter(file => file.staged !== '.' && file.staged !== '?').length : 0;

  const title = mode.kind === 'turn' ? `턴 ${mode.turnIndex}의 변경 내용` : '변경 사항';
  const turnList = mode.kind === 'turn' ? <ul className="workroom-git-files" aria-label={`턴 ${mode.turnIndex}에서 바뀐 파일`}>
    {mode.files.map(file => <li key={file.path}>
      <button type="button" className="workroom-git-file" data-testid="workroom-git-turn-file" aria-current={selected?.path === file.path ? 'true' : undefined}
        onClick={() => setSelected({path: file.path, side: 'head'})}>
        <span className="workroom-git-file-path" title={file.path}><WorkroomPathText path={file.path}/></span>
        <span className="workroom-git-file-meta">{file.added !== null && file.deleted !== null ? <><span className="workroom-git-added">+{file.added}</span> <span className="workroom-git-deleted">−{file.deleted}</span></> : null}
          {file.note ? <span className="workroom-git-file-note"> {WORKROOM_TURN_CHANGE_NOTE_TEXT[file.note]}</span> : null}</span>
      </button>
    </li>)}
  </ul> : null;

  const changes = mode.kind === 'changes' ? <Loading value={status ?? {state: 'loading'}} testId="workroom-git-status">{value => <>
    <div className="workroom-git-branch" data-testid="workroom-git-branch">
      <strong>{value.branch ?? `분리된 HEAD ${workroomGitShortHash(value.head)}`}</strong>
      {value.upstream ? <span> → {value.upstream}{value.ahead !== null ? ` · 앞섬 ${value.ahead} · 뒤처짐 ${value.behind}` : ''}</span> : <span> · 원격 추적 브랜치 없음</span>}
    </div>
    {blocked && <p className="workroom-git-note workroom-git-note--refused" role="alert" data-testid="workroom-git-blocked">{blocked}</p>}
    <div className="workroom-git-tabs" role="tablist" aria-label="비교 기준">
      <button type="button" role="tab" aria-selected={view === 'head'} data-testid="workroom-git-tab-head" onClick={() => { setView('head'); setSelected(null); }}>HEAD 대비 · {value.total}</button>
      <button type="button" role="tab" aria-selected={view === 'base'} data-testid="workroom-git-tab-base" onClick={() => { setView('base'); setSelected(null); }}>기준 브랜치 대비{value.base ? ` · ${value.base.total}` : ''}</button>
    </div>
    {view === 'base' && <div className="workroom-git-base-row">
      <BasePicker status={value} value={base ?? value.base?.ref ?? null} onChange={ref => { setBase(ref); setSelected(null); }}/>
      {value.base && <span className="workroom-git-note">공통 조상 {value.base.mergeBase ? workroomGitShortHash(value.base.mergeBase) : '없음'} · <span className="workroom-git-added">+{value.base.added}</span> <span className="workroom-git-deleted">−{value.base.deleted}</span></span>}
    </div>}
    {view === 'head'
      ? !value.files.length ? <p className="workroom-git-note" data-testid="workroom-git-clean">HEAD와 같습니다. 바뀐 파일이 없습니다.</p>
        : <ul className="workroom-git-files" aria-label="HEAD 대비 바뀐 파일">
          {value.files.map(file => {
            const isStaged = file.staged !== '.' && file.staged !== '?', isUnstaged = file.unstaged !== '.' || file.staged === '?';
            const letter = file.staged === '?' ? '?' : isUnstaged ? file.unstaged : file.staged;
            return <li key={file.path} className="workroom-git-file-row">
              <button type="button" className="workroom-git-file" data-testid="workroom-git-file" aria-current={selected?.path === file.path ? 'true' : undefined}
                onClick={() => setSelected({path: file.path, side: 'head'})}>
                <span className="workroom-git-letter" data-letter={letter} title={WORKROOM_GIT_STATUS_TEXT[letter]}>{letter === '?' ? 'N' : letter}</span>
                <span className="workroom-git-file-path" title={file.path}><WorkroomPathText path={file.path}/></span>
                <span className="workroom-git-file-meta">{file.added !== null && file.deleted !== null ? <><span className="workroom-git-added">+{file.added}</span> <span className="workroom-git-deleted">−{file.deleted}</span></> : null}
                  {isStaged ? <span className="workroom-git-staged-tag"> 스테이지됨</span> : null}</span>
              </button>
              {isUnstaged && <button type="button" className="workroom-git-mini" data-testid="workroom-git-stage" disabled={busy || !!blocked} aria-label={`${file.path} 스테이지`} onClick={() => run({action: 'stage', path: file.path})}>스테이지</button>}
              {isStaged && <button type="button" className="workroom-git-mini" data-testid="workroom-git-unstage" disabled={busy || !!blocked} aria-label={`${file.path} 스테이지 해제`} onClick={() => run({action: 'unstage', path: file.path})}>해제</button>}
            </li>;
          })}
          {value.total > value.files.length && <li className="workroom-git-note">외 {value.total - value.files.length}개</li>}
        </ul>
      : !value.base ? <p className="workroom-git-note">비교할 기준 브랜치가 없습니다.</p>
        : !value.base.files.length ? <p className="workroom-git-note" data-testid="workroom-git-base-clean">{value.base.ref}과 같습니다.</p>
        : <ul className="workroom-git-files" aria-label={`${value.base.ref} 대비 바뀐 파일`}>
          {value.base.files.map(file => <li key={file.path}>
            <button type="button" className="workroom-git-file" data-testid="workroom-git-base-file" aria-current={selected?.path === file.path ? 'true' : undefined}
              onClick={() => setSelected({path: file.path, side: 'base'})}>
              <span className="workroom-git-file-path" title={file.path}><WorkroomPathText path={file.path}/></span>
              <span className="workroom-git-file-meta">{file.added !== null && file.deleted !== null ? <><span className="workroom-git-added">+{file.added}</span> <span className="workroom-git-deleted">−{file.deleted}</span></> : '바이너리'}{file.untracked ? ' · 새 파일' : ''}</span>
            </button>
          </li>)}
        </ul>}
  </>}</Loading> : null;

  const ahead = ready?.ahead ?? null;
  const actions = mode.kind === 'changes' && ready ? <footer className="workroom-git-actions" aria-label="git 작업">
    <label className="workroom-git-message">
      <span>커밋 메시지 · 스테이지된 파일 {staged}개</span>
      <textarea data-testid="workroom-git-message" rows={2} value={message} maxLength={4000} placeholder="무엇을 왜 바꿨는지" onChange={event => setMessage(event.target.value)}
        onKeyDown={event => { if (event.key === 'Escape') return; event.stopPropagation(); }}/>
    </label>
    <div className="workroom-git-buttons">
      <button type="button" data-testid="workroom-git-commit" disabled={busy || !!blocked || !staged || !message.trim()} onClick={() => run({action: 'commit', message})}>커밋</button>
      <button type="button" data-testid="workroom-git-pull" disabled={busy || !!blocked || !ready.branch || !ready.hasOrigin} title="빨리 감기만 합니다(병합 커밋을 만들지 않음)" onClick={() => run({action: 'pull'})}>풀</button>
      <button type="button" data-testid="workroom-git-push" disabled={busy || !!blocked || !ready.branch || !ready.hasOrigin} onClick={() => setConfirmPush(true)}>푸시…</button>
    </div>
    {confirmPush && <div className="workroom-git-confirm" role="alertdialog" aria-label="푸시 확인" data-testid="workroom-git-push-confirm">
      <p>origin/{ready.branch}에 {ahead !== null ? `커밋 ${ahead}개를` : '이 브랜치를'} 푸시합니다. 강제 푸시는 하지 않습니다 — 원격이 앞서 있으면 git이 거절합니다.</p>
      <div className="workroom-git-buttons">
        <button type="button" data-testid="workroom-git-push-confirm-yes" onClick={() => { setConfirmPush(false); run({action: 'push', confirmed: true}); }}>푸시</button>
        <button type="button" data-testid="workroom-git-push-confirm-no" onClick={() => setConfirmPush(false)}>취소</button>
      </div>
    </div>}
    {pending?.state === 'running' && <p className="workroom-git-note" role="status" data-testid="workroom-git-running">{WORKROOM_GIT_ACTION_LABEL[pending.input.action]} 실행 중…</p>}
    {pending?.state === 'unknown' && <p className="workroom-git-note workroom-git-note--refused" role="status" data-testid="workroom-git-unknown">
      {WORKROOM_GIT_ACTION_LABEL[pending.input.action]} 결과를 확인하지 못했습니다. 자동으로 다시 보내지 않았습니다.
      <button type="button" className="workroom-git-mini" data-testid="workroom-git-check" onClick={() => run(pending.input, pending.requestId)}>결과 확인</button>
    </p>}
    {log.length > 0 && <ol className="workroom-git-log" aria-label="이 창에서 한 git 작업" data-testid="workroom-git-log">
      {log.map((entry, i) => <li key={`${entry.at}-${i}`} data-outcome={entry.outcome}>{entry.text}</li>)}
    </ol>}
  </footer> : null;

  return <dialog ref={dialog} className="workroom-git-dialog" data-testid="workroom-git-dialog" aria-label={title} data-workroom-local-escape=""
    onKeyDown={onKeyDown} onCancel={event => { event.preventDefault(); close(); }} onClick={event => event.stopPropagation()}>
    <header className="workroom-git-head">
      <h3>{title}</h3>
      {mode.kind === 'turn' && <button type="button" className="workroom-git-mini" data-testid="workroom-git-open-changes" onClick={() => { setMode({kind: 'changes'}); setSelected(null); }}>세션 전체 변경 사항</button>}
      {mode.kind === 'changes' && <button type="button" className="workroom-git-mini" data-testid="workroom-git-refresh" disabled={busy} onClick={() => loadStatus(base)}>새로 고침</button>}
      <button type="button" className="workroom-git-mini" data-testid="workroom-git-close" onClick={close} aria-label={`${title} 닫기`}>닫기</button>
    </header>
    <div className="workroom-git-body">
      <aside className="workroom-git-side">{turnList}{changes}</aside>
      <div className="workroom-git-main">
        {!selected ? <p className="workroom-git-note">왼쪽에서 파일을 고르면 변경 내용을 보여 줍니다. 읽기 전용이며 AI를 부르지 않습니다.</p>
          : <Loading value={diff ?? {state: 'loading'}} testId="workroom-diff">{value => <WorkroomDiffView diff={value}/>}</Loading>}
      </div>
    </div>
    {actions}
  </dialog>;
}

/** For the timeline: the dialog's state in one hook. */
export function useWorkroomGitDialog(): [WorkroomGitDialogMode | null, (mode: WorkroomGitDialogMode | null) => void] {
  const [mode, setMode] = useState<WorkroomGitDialogMode | null>(null);
  return useMemo(() => [mode, setMode], [mode]);
}
