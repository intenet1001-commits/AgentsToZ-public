import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { checkRemoteHistoryResume, listRemoteHistory, listRemoteRecentHistory, remoteHistoryOutcomeMessage, resumeRemoteHistory, type RemoteHistoryTransport, type ResumedSessionBinding } from './remoteWorkroomHistoryClient';
import { olderHostRefused } from './remoteOlderHostRefusal';
import { RemoteWorkroomHistoryTurns } from './RemoteWorkroomHistoryTurns';
import {
  REMOTE_HISTORY_PENDING_EVENT, REMOTE_HISTORY_PENDING_PER_HOST, announceRemoteHistoryPending, clearPendingRemoteHistoryResume, orphanedRemoteHistoryResumes,
  pendingRemoteHistoryResumes, remoteHistorySentEarlier, type PendingRemoteHistoryResume, type RemoteHistoryRecentRow, type RemoteHistoryRow,
} from './workroomHistoryRemoteProtocol';
import { REMOTE_HISTORY_SCREEN_SENTENCE, remoteHistoryWhyPhrase } from './workroomRestartText';
// The portal mounts this beside AiTerminalPanel, not inside it; its layout lives in the same sheet (history section).
import './AiTerminalPanel.css';
import { aiTerminalAgentLabel } from './aiTerminalAgentLabel';
import { phoneDateTime } from './phoneTime';
import { filterRemoteHistory, groupRemoteHistory } from './remoteHistoryGroups';

/**
 * Phone Workroom history (`workroom-history-v1`). Reads when opened, when the open view changes connection/project,
 * or when explicitly refreshed. A Mac that does not advertise the feature gets nothing rendered (no error).
 */
const STATE_LABELS: Record<RemoteHistoryRow['state'], string> = { running: '실행 중', ended: '종료됨', detached: '앱 재시작으로 끊김' };
type PanelStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Project = { targetId: string; label: string };
const browserStorage = (): PanelStorage | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const readable = (error: unknown) => error instanceof Error && /[가-힣]/.test(error.message) ? error.message : '대화 기록을 확인하지 못했습니다.';
/** M5-4: the Macs (by pairing) that refused `history.turns.v1` in this page's life. Never asked again; memory only. */
const olderTurnsMacs = new Set<string>();
const recentRow = (row: RemoteHistoryRecentRow): RemoteHistoryRow => ({ id: row.id, title: row.title, agent: row.agent, state: row.state, resumable: row.resumable, updatedAt: row.updatedAt, revision: row.revision });

/** Keep ordinary rows concise. Equal titles/states in one minute need seconds;
 * exact ties get a local list number without exposing a conversation/provider id. */
export function remoteHistoryRowLabels(rows: readonly RemoteHistoryRow[]): string[] {
  const bases = rows.map(row => `${row.title || `${aiTerminalAgentLabel(row.agent)} 대화`} · ${STATE_LABELS[row.state]} · ${phoneDateTime(row.updatedAt)}`);
  const counts = (values: readonly string[]) => {
    const map = new Map<string, number>();
    for (const value of values) map.set(value, (map.get(value) ?? 0) + 1);
    return map;
  };
  const minutes = counts(bases);
  const precise = bases.map((base, index) => (minutes.get(base) ?? 0) > 1
    ? `${base}:${String(new Date(rows[index]!.updatedAt).getSeconds()).padStart(2, '0')}` : base);
  const duplicates = counts(precise), seen = new Map<string, number>();
  return precise.map(label => {
    if ((duplicates.get(label) ?? 0) < 2) return label;
    const number = (seen.get(label) ?? 0) + 1; seen.set(label, number);
    return `${label} · 대화 ${number}`;
  });
}

/** The filter over the rows this phone already loaded (2026-12-07): it never reads from the Mac. */
export const REMOTE_HISTORY_FILTER_LABEL = '불러온 대화에서 찾기';
export const REMOTE_HISTORY_FILTER_HINT = '이미 불러온 목록에서만 찾습니다.';
export const REMOTE_HISTORY_FILTER_EMPTY = '불러온 목록에 맞는 대화가 없습니다.';

/** Shown before an unsettled request is dropped from this phone. Dropping it changes nothing on the Mac. */
export const REMOTE_HISTORY_DISMISS_WARNING = '이 Mac이 이 대화를 이미 열었을 수 있습니다. 목록에서 지워도 Mac의 대화와 터미널은 그대로이고, 이 휴대폰은 그 결과를 더 이상 확인하지 않습니다. 같은 대화를 다시 열기 전에 워크룸 세션 목록을 먼저 확인하세요.';

/** What a person recognizes an unsettled request by — a loaded conversation's title, else the project it went to.
 *  Never the opaque ids. */
export function pendingResumeLabel(entry: PendingRemoteHistoryResume, rows: readonly RemoteHistoryRow[] | null, projects: readonly Project[]): string {
  const row = rows?.find(r => r.id === entry.conversationId);
  const project = entry.controlId ? projects.find(p => p.targetId === entry.controlId) : undefined;
  const what = row ? (row.title || `${aiTerminalAgentLabel(row.agent)} 대화`) : project ? `${project.label}의 대화` : '목록에 없는 대화 (다른 프로젝트 또는 이전 연결)';
  const at = entry.requestedAt ? phoneDateTime(entry.requestedAt) : '';
  return at ? `${what} · ${at}에 보낸 요청` : what;
}

/** Shown before 「이어 열기」 runs anything: what will open on the Mac. Confirmed on purpose, never by one double tap. */
export const REMOTE_HISTORY_RESUME_CONFIRM = '이 대화를 이 Mac에서 다시 엽니다. 그 AI의 CLI가 Mac에서 실행되고(권한 우회 없음), 열리면 워크룸 세션 목록에 나타납니다.';
/** A confirm tap this soon after arming is the second tap of a double tap on 「이어 열기」, not a decision. */
export const REMOTE_HISTORY_CONFIRM_GUARD_MS = 500;

/** Said instead of a status check for a request sent over an earlier pairing: the Mac keeps receipts by pairing, so no
 *  status through this one can reach it. */
export const REMOTE_HISTORY_EARLIER_PAIRING_HINT = '이전 연결로 보낸 요청 · 지금 연결로는 결과를 확인할 수 없습니다';

/** Every unsettled resume of this Mac, whether or not its conversation is on screen: check the result, or — after a
 *  confirmation that says the Mac may already have opened it — drop it from this phone. `orphans` lists the requests of
 *  Macs this phone no longer holds: they can only be dismissed. */
export function RemoteHistoryPendingList({ entries, rows, projects, pairing, orphans = false, busy, online, canCheck, confirming, onCheck, onAskDismiss, onDismiss, onCancelDismiss }: {
  entries: readonly PendingRemoteHistoryResume[]; rows: readonly RemoteHistoryRow[] | null; projects: readonly Project[];
  pairing?: string | null; orphans?: boolean;
  busy: boolean; online: boolean; canCheck: boolean; confirming: string | null;
  onCheck(entry: PendingRemoteHistoryResume): void; onAskDismiss(entry: PendingRemoteHistoryResume): void;
  onDismiss(entry: PendingRemoteHistoryResume): void; onCancelDismiss(): void;
}) {
  if (!entries.length) return null;
  return (
    <div className="ai-terminal-history-pending" data-testid={orphans ? 'remote-workroom-history-orphans' : 'remote-workroom-history-pending'}>
      {orphans
        ? <div className="ai-terminal-hint">이 휴대폰에 연결되어 있지 않은 Mac에 보낸 요청 {entries.length}건 · 결과를 확인할 수 없어 정리만 할 수 있습니다.</div>
        : <div className="ai-terminal-hint">결과 확인이 필요한 요청 {entries.length}건 · 다시 실행하지 않고 이 Mac의 결과만 확인합니다.</div>}
      {!orphans && entries.length >= REMOTE_HISTORY_PENDING_PER_HOST && <div className="ai-terminal-hint" role="status" data-testid="remote-workroom-history-pending-full">
        새 이어 열기는 이 목록에서 결과를 확인하거나 정리한 뒤에 보낼 수 있습니다.</div>}
      <ul className="ai-terminal-history-list">
        {entries.map(entry => <li key={entry.resumeRequestId} data-testid={orphans ? 'remote-workroom-history-orphan-row' : 'remote-workroom-history-pending-row'}>
          <span className="ai-terminal-history-title">{orphans ? pendingResumeLabel(entry, null, []) : pendingResumeLabel(entry, rows, projects)}</span>{' '}
          {orphans ? null : remoteHistorySentEarlier(entry, pairing)
            ? <span className="ai-terminal-hint" data-testid="remote-workroom-history-pending-earlier">{REMOTE_HISTORY_EARLIER_PAIRING_HINT}</span>
            : <button type="button" className="ai-terminal-btn" disabled={busy || !online || !canCheck} data-testid="remote-workroom-history-pending-check" onClick={() => onCheck(entry)}>결과 확인</button>}{' '}
          {confirming === entry.resumeRequestId
            ? <span className="ai-terminal-history-warning" role="alert" data-testid="remote-workroom-history-pending-dismiss-warning"><span>{REMOTE_HISTORY_DISMISS_WARNING}</span>{' '}
                <button type="button" className="ai-terminal-btn" disabled={busy} data-testid="remote-workroom-history-pending-dismiss-confirm" onClick={() => onDismiss(entry)}>확인하지 않고 지우기</button>{' '}
                <button type="button" className="ai-terminal-btn" onClick={onCancelDismiss}>취소</button>
              </span>
            : <button type="button" className="ai-terminal-btn" disabled={busy} data-testid="remote-workroom-history-pending-dismiss" onClick={() => onAskDismiss(entry)}>목록에서 지우기</button>}
        </li>)}
      </ul>
    </div>
  );
}

export function RemoteWorkroomHistoryPanel({ available, detail = false, visible, online, host, pairing = null, knownHosts, projects, transport, storage: suppliedStorage, onResumed, openRequest = 0, onPending, screenRegistered = false }: {
  available: boolean; visible: boolean; online: boolean; host: string;
  /** The Mac was opened by its Screen registration: it offers this device no history grant (v1), so a refusal is not turned
   *  into steps to allow one there (iPhone 13, TestFlight 4187, 2026-12-12). */
  screenRegistered?: boolean;
  /** The Mac advertises `workroom-restart-v1`: rows then say why they cannot be opened (`why`). Never asked of an older Mac. */
  detail?: boolean;
  /** This phone's current pairing with `host` (`remoteHistoryPairing`); null when it cannot be named. */
  pairing?: string | null;
  /** Every Mac this phone holds. Given, the unsettled requests of any other Mac are listed for a confirmed dismiss. */
  knownHosts?: readonly string[];
  projects: readonly Project[]; transport: RemoteHistoryTransport;
  /** This phone's place for unsettled requests; the browser's localStorage unless given. */
  storage?: PanelStorage | null;
  /** Selects the resumed session in the phone Workroom; answers whether its list held it. */
  onResumed?: (sessionId: string, isCurrent: () => boolean, binding: ResumedSessionBinding) => Promise<boolean>;
  /** Each new number opens the list (the phone's 「지난 대화」 chip, uxp-pb) and reads it if it was never read. */
  openRequest?: number;
  /** How many requests on this Mac still wait for their result (the chip says so while the list is folded). */
  onPending?: (count: number) => void;
}) {
  const store = suppliedStorage !== undefined ? suppliedStorage : browserStorage();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open); openRef.current = open;
  const [target, setTarget] = useState('');
  const controlId = target && projects.some(p => p.targetId === target) ? target : projects[0]?.targetId ?? '';
  // New ownership invalidates reads and decisions even when the Mac and control ID have the same names.
  const view = useMemo(() => ({host, controlId, pairing, visible, available, online}), [host, controlId, pairing, visible, available, online]);
  const currentView = useRef<typeof view | null>(view); currentView.current = view;
  const [page, setPage] = useState<{view: typeof view; rows: RemoteHistoryRow[]; nextBefore: string | null} | null>(null);
  const rows = page?.view === view ? page.rows : null;
  const nextBefore = page?.view === view ? page.nextBefore : null;
  const rowLabels = useMemo(() => remoteHistoryRowLabels(rows ?? []), [rows]);
  // M5-4: 「지난 대화」 opens on the Mac's recent ended conversations of every project this phone may use (`history.turns.v1`).
  // An older Mac refuses it once; then this panel is the per-project list it always was, with no 「기록 보기」.
  const turnsKey = `${host}\u0000${pairing ?? ''}`;
  const [, setRefusals] = useState(0);
  const turnsRefused = olderTurnsMacs.has(turnsKey);
  const [recentPage, setRecentPage] = useState<{key: string; rows: RemoteHistoryRecentRow[]} | null>(null);
  const recent = !turnsRefused && recentPage?.key === turnsKey && online && available && visible ? recentPage.rows : null;
  const recentLabels = useMemo(() => remoteHistoryRowLabels((recent ?? []).map(recentRow)), [recent]);
  const [viewing, setViewing] = useState<{key: string; id: string} | null>(null);
  // The filter over the loaded rows. The labels above are made from the FULL lists, so a filtered row keeps its label.
  const [query, setQuery] = useState('');
  const filterHintId = useId();
  const viewingId = viewing?.key === turnsKey ? viewing.id : null;
  const projectsRef = useRef(projects); projectsRef.current = projects;
  type Activity = { view: typeof view; kind: 'list' | 'action'; label: string; readAbort?: AbortController };
  const inFlight = useRef<Activity | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const active = activity?.view === view ? activity : null;
  const busy = active !== null;
  const begin = useCallback((kind: Activity['kind'], label: string) => {
    if (currentView.current !== view || !view.controlId || !view.online || !view.visible || !view.available || inFlight.current?.view === view) return;
    const operation: Activity = {view, kind, label, ...(kind === 'list' ? {readAbort: new AbortController()} : {})};
    inFlight.current = operation;
    setActivity(operation);
    return operation;
  }, [view]);
  const finish = useCallback((operation: Activity) => {
    if (inFlight.current !== operation) return;
    inFlight.current = null;
    if (currentView.current === operation.view) setActivity(null);
  }, []);
  const [confirming, setConfirming] = useState<string | null>(null);
  // When 「이어 열기」 armed the confirmation: the second tap of a double tap is ignored (it is not a decision).
  const armedAt = useRef(0);
  // Arming replaces the focused 「이어 열기」, so focus is placed on purpose (w5 review): into the confirmation sentence
  // when it opens, and back to that row's 「이어 열기」 after 「취소」 — never dropped to <body> for keyboard or VoiceOver.
  const warningRef = useRef<HTMLSpanElement | null>(null);
  const resumeButtons = useRef(new Map<string, HTMLButtonElement>());
  const refocusRow = useRef<string | null>(null);
  useEffect(() => {
    if (confirming) { warningRef.current?.focus(); return; }
    const row = refocusRow.current; refocusRow.current = null;
    if (row) resumeButtons.current.get(row)?.focus();
  }, [confirming]);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [notice, setNotice] = useState<{view: typeof view; text: string} | null>(null);
  const message = notice?.view === view ? notice.text : '';
  const setMessage = useCallback((text: string) => setNotice({view, text}), [view]);
  // Read at the first render too, so an unsettled request is visible before anything is loaded.
  const [savedPending, setPending] = useState<PendingRemoteHistoryResume[]>(() => store ? pendingRemoteHistoryResumes(store, host) : []);
  const pending = useMemo(() => savedPending.filter(entry => entry.host === host), [savedPending, host]);
  const knownKey = knownHosts ? JSON.stringify([...knownHosts, host]) : null;
  const readOrphans = useCallback(() => store && knownKey ? orphanedRemoteHistoryResumes(store, JSON.parse(knownKey) as string[]) : [], [knownKey, store]);
  const [orphans, setOrphans] = useState<PendingRemoteHistoryResume[]>(readOrphans);
  const pendingFor = useMemo(() => new Map(pending.map(p => [p.conversationId, p])), [pending]);
  const refreshPending = useCallback(() => { setPending(store ? pendingRemoteHistoryResumes(store, host) : []); setOrphans(readOrphans()); }, [host, readOrphans, store]);
  // A changed selection starts a new view; it never inherits an in-flight list or decision from the old one.
  useEffect(() => {
    currentView.current = view;
    setDismissing(null); setConfirming(null);
    return () => {
      if (currentView.current === view) currentView.current = null;
      if (inFlight.current?.view === view) inFlight.current.readAbort?.abort();
    };
  }, [view]);
  useEffect(() => { refreshPending(); }, [refreshPending]);
  // The restart banner saves and settles requests too (w14): read them again when it says so.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.addEventListener(REMOTE_HISTORY_PENDING_EVENT, refreshPending);
    return () => window.removeEventListener(REMOTE_HISTORY_PENDING_EVENT, refreshPending);
  }, [refreshPending]);

  const load = useCallback(async (before?: string) => {
    const operation = begin('list', '대화 기록을 불러오는 중…');
    if (!operation) return;
    // A refreshed list is a new decision: an armed 「이어 열기」 does not survive it.
    setMessage(''); setConfirming(null);
    try {
      const result = await listRemoteHistory(transport, controlId, before, detail, operation.readAbort?.signal);
      if (currentView.current !== view) return;
      setPage(current => ({view, rows: before && current?.view === view ? [...current.rows, ...result.records] : result.records, nextBefore: result.nextBefore}));
    } catch (error) { if (currentView.current === view) setMessage(readable(error)); }
    finally { finish(operation); if (currentView.current === view) refreshPending(); }
  }, [begin, controlId, detail, finish, refreshPending, setMessage, transport, view]);
  const loadRecent = useCallback(async () => {
    const operation = begin('list', '최근 지난 대화를 불러오는 중…');
    if (!operation) return;
    setMessage(''); setConfirming(null);
    let fallBack = false;
    try {
      const listed = await listRemoteRecentHistory(transport, controlId, projectsRef.current.map(p => p.targetId), operation.readAbort?.signal);
      if (currentView.current !== view) return;
      setRecentPage({key: turnsKey, rows: listed});
    } catch (error) {
      if (currentView.current !== view) return;
      // Refused by an older Mac: remembered, never asked again. Any other failure: the per-project list says its own.
      if (olderHostRefused(error)) { olderTurnsMacs.add(turnsKey); setRefusals(n => n + 1); }
      fallBack = true;
    } finally { finish(operation); if (currentView.current === view) refreshPending(); }
    if (fallBack && currentView.current === view) await load();
  }, [begin, controlId, finish, load, refreshPending, setMessage, transport, turnsKey, view]);
  const loadedView = useRef<typeof view | null>(null);
  useEffect(() => {
    if (!open || !view.online || !view.available || !view.visible || !view.controlId || loadedView.current === view) return;
    loadedView.current = view;
    // A project picked on purpose asks for that project's list; otherwise the recent list, where the Mac has it.
    if (!target && !olderTurnsMacs.has(turnsKey)) void loadRecent(); else void load();
  }, [open, load, loadRecent, target, turnsKey, view]);

  const isCurrent = () => openRef.current && currentView.current === view;
  const selectCurrent = (binding: ResumedSessionBinding) => onResumed
    ? (sessionId: string) => onResumed(sessionId, isCurrent, binding)
    : undefined;
  const resume = async (row: RemoteHistoryRow, rowControl: string = controlId) => {
    if (!store) { setMessage('이 브라우저에 요청을 기억할 수 없어 대화를 열지 않았습니다.'); return; }
    const operation = begin('action', '대화를 이어 여는 중…');
    if (!operation) return;
    setConfirming(null); setMessage('');
    try {
      const outcome = await resumeRemoteHistory({ transport, storage: store, host, controlId: rowControl, pairing, row, cols: 100, rows: 30, isCurrent });
      if (!isCurrent()) return;
      const text = await remoteHistoryOutcomeMessage(outcome, selectCurrent({ targetId: rowControl, agent: row.agent }));
      if (isCurrent()) setMessage(text);
    }
    catch (error) { if (isCurrent()) setMessage(readable(error)); }
    finally { finish(operation); if (currentView.current === view) refreshPending(); announceRemoteHistoryPending(); }
  };
  const check = async (entry: PendingRemoteHistoryResume) => {
    if (!store) return;
    const operation = begin('action', '대화 재개 결과를 확인하는 중…');
    if (!operation) return;
    setMessage(''); setDismissing(null);
    // Asks the project the request went to (loaded on this page or not); the current project only if the Mac refuses it.
    try {
      const outcome = await checkRemoteHistoryResume({ transport, storage: store, controlId, pairing, pending: entry });
      if (!isCurrent()) return;
      const originalRow = entry.controlId === controlId ? rows?.find(row => row.id === entry.conversationId) : undefined;
      const selectOriginal = entry.controlId ? selectCurrent({ targetId: entry.controlId, agent: originalRow?.agent }) : undefined;
      const text = await remoteHistoryOutcomeMessage(outcome, selectOriginal);
      if (isCurrent()) setMessage(text);
    }
    catch (error) { if (isCurrent()) setMessage(readable(error)); }
    finally { finish(operation); if (currentView.current === view) refreshPending(); announceRemoteHistoryPending(); }
  };
  const dismiss = (entry: PendingRemoteHistoryResume) => {
    if (!store) return;
    try { clearPendingRemoteHistoryResume(store, entry); setMessage('이 휴대폰의 목록에서 지웠습니다. Mac에서 이미 열렸다면 워크룸 세션 목록에 있습니다.'); }
    catch { setMessage('이 브라우저의 목록을 고치지 못했습니다. 요청은 그대로 남아 있습니다.'); }
    finally { setDismissing(null); refreshPending(); announceRemoteHistoryPending(); }
  };

  // The chip asks to open the list: the same as tapping its summary.
  const openSeen = useRef(openRequest);
  useEffect(() => {
    if (!openRequest || openRequest === openSeen.current) return;
    openSeen.current = openRequest;
    // Opening the disclosure triggers the same scoped read as tapping its summary.
    setOpen(true);
  }, [openRequest]);
  const onPendingRef = useRef(onPending); onPendingRef.current = onPending;
  useEffect(() => { onPendingRef.current?.(pending.length); }, [pending.length]);

  // One row's resume controls, in the recent list (its own project) and in a project's list alike. `place` keeps a row
  // armed in one list from arming the same conversation in the other.
  const rowActions = (row: RemoteHistoryRow, rowControl: string, place: 'list' | 'recent') => {
    const waiting = pendingFor.get(row.id), armed = `${place}:${row.id}`;
    return waiting
      ? remoteHistorySentEarlier(waiting, pairing)
        ? <span className="ai-terminal-hint">{REMOTE_HISTORY_EARLIER_PAIRING_HINT}</span>
        : <button type="button" className="ai-terminal-btn" disabled={busy || !online} data-testid="remote-workroom-history-check" onClick={() => void check(waiting)}>결과 확인</button>
      : !row.resumable ? <span className="ai-terminal-hint" data-testid="remote-workroom-history-why">{row.why ? remoteHistoryWhyPhrase(row.why) : '이어 열 수 없음'}</span>
      : confirming === armed
        // Its own block under the title, sentence first: the confirm is never where 「이어 열기」 was.
        ? <span className="ai-terminal-history-warning" role="group" aria-label="이어 열기 확인" data-testid="remote-workroom-history-resume-warning"><span ref={warningRef} tabIndex={-1}>{REMOTE_HISTORY_RESUME_CONFIRM}</span>{' '}
            <button type="button" className="ai-terminal-btn" disabled={busy || !online} data-testid="remote-workroom-history-confirm"
              onClick={() => { if (performance.now() - armedAt.current < REMOTE_HISTORY_CONFIRM_GUARD_MS) return; void resume(row, rowControl); }}>이 Mac에서 열기</button>{' '}
            <button type="button" className="ai-terminal-btn" data-testid="remote-workroom-history-resume-cancel" onClick={() => { refocusRow.current = armed; setConfirming(null); }}>취소</button>
          </span>
        : <button type="button" className="ai-terminal-btn" disabled={busy || !online} data-testid="remote-workroom-history-resume"
            ref={element => { if (element) resumeButtons.current.set(armed, element); else resumeButtons.current.delete(armed); }}
            onClick={() => { armedAt.current = performance.now(); setConfirming(armed); }}>이어 열기</button>;
  };
  const projectLabel = (control: string) => projects.find(p => p.targetId === control)?.label ?? '프로젝트';
  const titleOf = (row: {title: string; agent: RemoteHistoryRow['agent']}) => row.title || `${aiTerminalAgentLabel(row.agent)} 대화`;
  const now = Date.now();
  const shownRecent = recent ? filterRemoteHistory(recent.map((item, index) => ({item, label: recentLabels[index]!})), query,
    ({item}) => [titleOf(item), projectLabel(item.project), aiTerminalAgentLabel(item.agent)]) : null;
  const shownRows = rows ? filterRemoteHistory(rows.map((row, index) => ({row, label: rowLabels[index]!})), query,
    ({row}) => [titleOf(row), projectLabel(controlId), aiTerminalAgentLabel(row.agent)]) : null;
  const filterShown = !!recent?.length || !!rows?.length;
  const filtering = filterShown && !!query.trim();
  const permissionNeeded = /권한/.test(message) && /허용|없|필요/.test(message);
  if (!available || !visible) return null;
  const summaryLabel = `대화 기록 · 지난 워크룸 대화 이어 열기${pending.length ? ` · 결과 확인 필요 ${pending.length}건` : ''}`;
  return (
    <details className="ai-terminal-history" data-testid="remote-workroom-history" open={open}
      onToggle={event => {
        const next = event.currentTarget.open; openRef.current = next; setOpen(next);
        if (!next) { setConfirming(null); if (rows === null) loadedView.current = null; }
      }}>
      {/* One accessible name (iPhone 13: VoiceOver read this summary twice). WebKit exposes a <summary> as a control and its
          text as a second element beside it; the label names the control and the drawn text is hidden from assistive tech. */}
      <summary aria-label={summaryLabel}><span aria-hidden="true">{summaryLabel}</span></summary>
      <div className="ai-terminal-hint">이 Mac에 저장된 대화를 권한 우회 없이 다시 엽니다. 결과가 불확실하면 다시 실행하지 않고 「결과 확인」만 보여 줍니다.</div>
      {!online && <p role="status" className="ai-terminal-hint" data-testid="remote-workroom-history-offline">Mac과의 연결이 끊어졌습니다. 연결이 되면 대화 기록을 다시 불러옵니다.</p>}
      {!controlId && <p role="status" className="ai-terminal-hint" data-testid="remote-workroom-history-no-project">이 Mac에서 허용된 프로젝트가 없습니다. Mac에서 이 기기에 사용할 프로젝트를 허용한 뒤 다시 확인하세요.</p>}
      {active && <p role="status" className="ai-terminal-hint" data-testid="remote-workroom-history-progress" aria-live="polite">{active.label}</p>}
      <RemoteHistoryPendingList entries={pending} rows={rows} projects={projects} pairing={pairing} busy={busy} online={online} canCheck={!!controlId && !!store}
        confirming={dismissing} onCheck={entry => void check(entry)} onAskDismiss={entry => setDismissing(entry.resumeRequestId)}
        onDismiss={dismiss} onCancelDismiss={() => setDismissing(null)} />
      <RemoteHistoryPendingList orphans entries={orphans} rows={null} projects={[]} busy={busy} online={online} canCheck={false}
        confirming={dismissing} onCheck={() => {}} onAskDismiss={entry => setDismissing(entry.resumeRequestId)}
        onDismiss={dismiss} onCancelDismiss={() => setDismissing(null)} />
      {filterShown && <div className="ai-terminal-history-filter">
        <label className="ai-terminal-history-field"><span>{REMOTE_HISTORY_FILTER_LABEL}</span>
          <input className="ai-terminal-history-filter-input" type="search" value={query} data-testid="remote-workroom-history-filter"
            autoComplete="off" enterKeyHint="search" maxLength={80} aria-describedby={filterHintId}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="ai-terminal-hint" id={filterHintId}>{REMOTE_HISTORY_FILTER_HINT}</div>
        {filtering && !shownRecent?.length && !shownRows?.length && <div className="ai-terminal-hint" role="status" data-testid="remote-workroom-history-filter-empty">{REMOTE_HISTORY_FILTER_EMPTY}</div>}
      </div>}
      {recent && <div className="ai-terminal-history-recent" data-testid="remote-workroom-history-recent">
        <div className="ai-terminal-history-recent-head"><span className="ai-terminal-hint">최근 지난 대화 · 모든 프로젝트</span>
          <button type="button" className="ai-terminal-btn" disabled={busy || !online || !controlId} data-testid="remote-workroom-history-recent-refresh" onClick={() => void loadRecent()}>새로 고침</button></div>
        {recent.length === 0 && <div className="ai-terminal-hint">이 Mac에 저장된 지난 대화가 없습니다.</div>}
        {groupRemoteHistory(shownRecent ?? [], ({item}) => item.updatedAt, now).map(group => <section key={group.group} className="ai-terminal-history-group" data-group={group.group}>
          <h4 className="ai-terminal-history-group-head" data-testid="remote-workroom-history-group">{group.label}</h4>
          <ul className="ai-terminal-history-list">
          {group.items.map(({item, label}) => {
            const row = recentRow(item), shown = viewingId === item.id;
            return <li key={item.id} data-testid="remote-workroom-history-recent-row">
              <span className="ai-terminal-history-title"><span className="ai-terminal-history-recent-project">{projectLabel(item.project)}</span> · {label}</span>{' '}
              <button type="button" className="ai-terminal-btn" aria-expanded={shown} data-testid="remote-workroom-history-view"
                onClick={() => setViewing(shown ? null : {key: turnsKey, id: item.id})}>{shown ? '기록 닫기' : '기록 보기'}</button>{' '}
              {rowActions(row, item.project, 'recent')}
              {shown && <RemoteWorkroomHistoryTurns transport={transport} controlId={item.project} ask={{conversationId: item.id}} online={online}
                title={item.title || `${aiTerminalAgentLabel(item.agent)} 대화`} onClose={() => setViewing(null)}
                onOlderHost={() => { olderTurnsMacs.add(turnsKey); setRefusals(n => n + 1); }}/>}
            </li>;
          })}
          </ul>
        </section>)}
      </div>}
      <div className="ai-terminal-history-controls">
        <label className="ai-terminal-history-field"><span>프로젝트</span>
          <select className="ai-terminal-select" value={controlId} disabled={active?.kind === 'action' || !projects.length} data-testid="remote-workroom-history-project"
            onChange={event => { setTarget(event.target.value); setConfirming(null); setMessage(''); }}>
            {!projects.length && <option value="">허용된 프로젝트 없음</option>}
            {projects.map(project => <option key={project.targetId} value={project.targetId}>{project.label}</option>)}
          </select>
        </label>
        {/* A Screen-registered Mac refuses the history until a Workroom QR pairing allows it: once it said so, loading again only
            repeats the refusal (real iPhone 13, 2026-12-19). Another project in the list stays loadable — choosing one clears it. */}
        <button type="button" className="ai-terminal-btn" disabled={busy || !online || !controlId || (screenRegistered && permissionNeeded)} data-testid="remote-workroom-history-load" onClick={() => void load()}>
          {rows === null ? '불러오기' : '새로 고침'}
        </button>
      </div>
      {rows && rows.length === 0 && <div className="ai-terminal-hint">이 프로젝트에 저장된 워크룸 대화가 없습니다.</div>}
      {groupRemoteHistory(shownRows ?? [], ({row}) => row.updatedAt, now).map(group => <section key={group.group} className="ai-terminal-history-group" data-group={group.group}>
        <h4 className="ai-terminal-history-group-head" data-testid="remote-workroom-history-group">{group.label}</h4>
        <ul className="ai-terminal-history-list">
        {group.items.map(({row, label}) => {
          return <li key={row.id} data-testid="remote-workroom-history-row">
            <span className="ai-terminal-history-title">{label}</span>{' '}
            {rowActions(row, controlId, 'list')}
          </li>;
        })}
        </ul>
      </section>)}
      {nextBefore && <button type="button" className="ai-terminal-btn" disabled={busy || !online} onClick={() => void load(nextBefore)}>더 불러오기</button>}
      {message && <div className="ai-terminal-hint ai-terminal-history-message" role="status" data-testid="remote-workroom-history-message">{screenRegistered && permissionNeeded ? <span data-testid="remote-workroom-history-screen">{REMOTE_HISTORY_SCREEN_SENTENCE}</span> : message}{permissionNeeded && !screenRegistered && <div data-testid="remote-workroom-history-permission-help" aria-label="대화 기록 권한 안내"><ol><li>연결한 Mac에서 이 기기의 워크룸 권한 설정을 엽니다.</li><li>조회에는 ‘워크룸 대화 기록 보기’, 이어 열기에는 ‘저장된 대화 이어 열기’를 선택한 프로젝트에 허용합니다.</li></ol><button type="button" className="ai-terminal-btn" disabled={busy || !online || !controlId} onClick={()=>void load()}>권한 확인 후 다시 불러오기</button></div>}</div>}
    </details>
  );
}
