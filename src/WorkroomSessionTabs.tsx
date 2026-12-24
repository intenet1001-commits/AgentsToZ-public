/**
 * The Workroom's session list (tab strip, sidebar, phone overview rows). Its own component so the activity snapshot it
 * reads re-renders these rows only — never the whole panel with its terminal.
 *
 * In a dedicated view wide enough for the rail (`grouped`), rows are grouped by project (first appearance, a stable
 * order: a row never moves under the pointer when its state changes) and each row shows its state by shape — a dot for
 * 「응답 필요」, a spinning ring for 「작업 중」, a check for 「완료」, an empty ring for 「대기」. The person is needed only
 * for 「응답 필요」, so only that is loud: a pill above the list counts it and ⌘J goes to the next such session.
 * ⌘1–9 picks the n-th row. Shortcuts listen only while `shortcuts` (a visible dedicated view) and on macOS.
 *
 * Activity is this Mac's own (`activityLocal`): another Mac's or a phone's rows keep running/ended only, and nothing
 * here adds a key to the session summary (the phone's normalizer rejects unknown keys).
 * A phone connected to its own Mac that advertises terminal-activity-v1 passes `remoteActivity` (its own snapshot read,
 * src/useRemoteWorkroomActivity.ts) with this phone's acknowledgments: the full-screen overview then orders rows
 * 응답 필요 → 작업 중 → 완료 → … and shows the 「응답 필요」 jump. A community device never passes it (stays neutral).
 */
import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import type {AiTerminalActivityEntry, AiTerminalSummary} from './aiTerminalProtocol';
import {orderRemoteSessions, remoteActivityPresentation, type RemoteActivityAcks} from './remoteWorkroomActivity';
import {useHeldRowOrder} from './useHeldRowOrder';
import {ChevronRight, Search} from 'lucide-react';
import {useWorkroomActivitySnapshot} from './useWorkroomActivity';
import {workroomActivityPresentation, type WorkroomActivityPresentation} from './workroomActivityView';
import {workroomSessionStateLabel} from './remoteControlScreenText';
import {workroomSessionStartedAt} from './workroomSessionLabel';
import {matchWorkroomFinderActions, matchWorkroomFinderLive, matchWorkroomFinderPast, orderWorkroomFinderItems, workroomFinderMatcher, workroomFinderPastCandidates, workroomFinderTokens, type WorkroomFinderAction} from './workroomFinderMatch';
import {requestWorkroomHistory, pendingWorkroomResumes, workroomResumeStorage, settleHeldWorkroomResume, type PendingWorkroomResume} from './workroomConversationClient';
import {WORKROOM_HISTORY_VERSION, type WorkroomConversation} from './workroomConversationProtocol';
import {resumeWorkroomConversation} from './WorkroomConversationPanel';
import {workroomRequestPreviews} from './workroomRequestPreview';
import {workroomTurnBrief} from './WorkroomTurnTimeline';
import {thisDevice,useSessionHoverCards} from './SessionHoverCard';
import {sessionHoverCard} from './sessionHoverCardModel';
import {lastWorkroomTurnChanges} from './workroomTurnChangesClient';
import './WorkroomSessionTabs.css';

export interface WorkroomSessionTabsProps {
  sessions: AiTerminalSummary[];
  /** Drawn in the same row as 「세션 찾기」 on the full-screen overview (the phone portal's 「지난 대화」, uxp-pb fix). */
  finderAside?: React.ReactNode;
  selected: string;
  fullscreen: boolean;
  grouped: boolean;
  activityLocal: boolean;
  shortcuts: boolean;
  deviceLabel: string;
  labelOf: (sessionId: string) => string | undefined;
  ownerOf: (targetId: string) => string;
  projectOf: (targetId: string) => string | undefined;
  projectGroupOf?: (targetId: string) => string;
  isOps: (targetId: string) => boolean;
  onOpen: (session: AiTerminalSummary) => void;
  /** The phone's snapshot of its own Mac (terminal-activity-v1); null/absent keeps running/ended only. */
  remoteActivity?: ReadonlyMap<string, AiTerminalActivityEntry> | null;
  remoteAcks?: RemoteActivityAcks;
  /** The desktop rail (ux-a): an ended row offers 「다시 열기」 (the panel's 다시 시작 path). */
  onReopen?: (session: AiTerminalSummary) => void;
  /**
   * This Mac's past conversations in the ⌘K finder (2026-12-01): present only where the local history can be read. Enter
   * on one resumes it through the 저장된 대화 path (one execute, its receipt kept; an unknown outcome is never sent again).
   */
  onPastResumed?: (session: AiTerminalSummary) => void;
  /** M5-5: open a saved conversation read-only in the terminal's place (the rail's 「지난 대화」 row, ⌥↩ in ⌘K). `resume`
   *  is the finder's own resume; its words go to `report`. */
  onPastView?: (past: {record: WorkroomConversation; resume: (report: (text: string) => void) => Promise<void>}) => void;
  /** The saved conversation shown read-only now (its rail row is the selected one). */
  pastViewing?: string;
  /** r5: sessions whose Workroom browser waits for the person (request-human, the sensitive gate, a page dialog). The rail
   *  row shows a small chip while the id is in the set; the set is the host's own wait, so it clears when the wait ends. */
  browserWaiting?: {ids: ReadonlySet<string>; label: string; tip: string};
  /**
   * The desktop rail's session actions in the ⌘K finder (wr-actions, 2026-12-01): the panel's own controls, so ⌘K, a few
   * letters and Enter run 다시 시작, 보기 바꾸기 and the rest without the mouse. Absent on the phone and in the strip layout.
   */
  actions?: readonly WorkroomFinderAction[];
  /** #8: the project's current branch for the rail's hover card (the project list's `branch`); absent → no branch line. */
  branchOf?: (targetId: string) => string | null | undefined;
}

// The finder's matching lives in src/workroomFinderMatch.ts (B0, 2026-12-06) so the main window's palette shares it.
export {matchWorkroomFinderActions, type WorkroomFinderAction} from './workroomFinderMatch';

/** The rail's word for an ended row (ux-a): how it ended, not 「종료 0」. A closed session (signal 129/130/143, as in
 *  `workroomSessionStateLabel`) is 「닫힘」, not 「오류로 종료」. Pure. */
export function workroomEndedRowLabel(exitCode: number | null | undefined): string {
  if (exitCode === 129 || exitCode === 130 || exitCode === 143) return '닫힘';
  return exitCode === 0 ? '정상 종료' : typeof exitCode === 'number' ? '오류로 종료' : '종료됨';
}
type FinderItem = {kind: 'live'; session: AiTerminalSummary; requestPreview?: string} | {kind: 'action'; action: WorkroomFinderAction} | {kind: 'past'; record: WorkroomConversation; requestPreview?: string};
const pastTime = (value: string) => { const at = new Date(value); return Number.isFinite(at.getTime()) ? at.toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : ''; };

interface Group {targetId: string; title: string; ops: boolean; sessions: AiTerminalSummary[]}

/** Stable grouping by registered project, with each row retaining its original checkout. */
export function workroomSessionGroups(
  sessions: readonly AiTerminalSummary[],
  projectOf: (targetId: string) => string | undefined,
  isOps: (targetId: string) => boolean,
  projectGroupOf: (targetId: string) => string = targetId => targetId,
): Group[] {
  const groups = new Map<string, Group>();
  for (const session of sessions) {
    const targetId = projectGroupOf(session.targetId);
    let group = groups.get(targetId);
    if (!group) {
      group = {targetId, title: projectOf(targetId) ?? '프로젝트', ops: isOps(targetId), sessions: []};
      groups.set(targetId, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}

/** The row's name under its project heading: the project prefix is already the heading. Pure. */
export function workroomRowName(label: string, project: string): string {
  const prefix = `${project} · `;
  return label.startsWith(prefix) && label.length > prefix.length ? label.slice(prefix.length) : label;
}

/** The next 「응답 필요」 after the selected row, wrapping; null when none. Pure. */
export function nextNeedsAnswer(ordered: readonly {id: string}[], selected: string, needs: (id: string) => boolean): string | null {
  if (!ordered.length) return null;
  const start = ordered.findIndex(s => s.id === selected);
  for (let step = 1; step <= ordered.length; step++) {
    const candidate = ordered[(start + step + ordered.length) % ordered.length]!;
    if (needs(candidate.id)) return candidate.id;
  }
  return null;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * What choosing a past conversation does (M5 review R9): ⌥ (⌥↩, ⌥click) only ever views it read-only — where this window
 * cannot show it, nothing but a notice; it never resumes, which would start a CLI. A plain choice resumes it, as before.
 */
export function workroomPastChoice(alt: boolean, canView: boolean): 'view' | 'no-view' | 'resume' {
  return alt ? canView ? 'view' : 'no-view' : 'resume';
}

/**
 * Whether ⌘1–9, ⌘K or a click opens `target` (M5 review R8): another session, the full-screen overview, or the session in
 * view while a past conversation covers it (choosing it brings it back); not the one already shown.
 */
export function workroomChoiceOpens(target: string, selected: string, options: {fullscreen: boolean; pastViewing?: string}): boolean {
  return options.fullscreen || target !== selected || !!options.pastViewing;
}

export function WorkroomSessionTabs(props: WorkroomSessionTabsProps) {
  const {sessions: listed, finderAside, selected, fullscreen, grouped, activityLocal, shortcuts, deviceLabel, labelOf, ownerOf, projectOf, projectGroupOf, isOps, onOpen, remoteActivity, remoteAcks, onReopen, onPastResumed, onPastView, pastViewing, browserWaiting, actions, branchOf} = props;
  const snapshot = useWorkroomActivitySnapshot();
  // #8: the rail's rows show a hover card instead of a title tip (desktop only; the card reads what is already here).
  const hover = useSessionHoverCards({placement: 'beside', enabled: grouped});
  const remote = !activityLocal && remoteActivity ? remoteActivity : null;
  const acks = remoteAcks ?? {};
  // Only the full-screen overview reorders by state; a rail keeps its stable order (a row never moves under the pointer).
  // The overview does too while a finger is on it (and a moment after): a 5 s look never swaps the row being tapped.
  const reorders = !!remote && fullscreen && !grouped;
  const held = useHeldRowOrder(reorders ? orderRemoteSessions(listed, remote!, acks) : listed);
  const sessions = held.rows as AiTerminalSummary[];
  const presentation = (s: AiTerminalSummary): WorkroomActivityPresentation | null => activityLocal ? workroomActivityPresentation(s.state, snapshot.sessions.get(s.id) ?? null)
    : remote ? remoteActivityPresentation(s, remote.get(s.id), acks) : null;
  const groups = useMemo(() => grouped ? workroomSessionGroups(sessions, projectOf, isOps, projectGroupOf) : null, [grouped, sessions, projectOf, isOps, projectGroupOf]);
  const ordered = groups ? groups.flatMap(g => g.sessions) : sessions;
  const needs = (id: string) => (activityLocal ? snapshot.sessions.get(id)?.state === 'needs-answer' : remote?.get(id)?.state === 'needs-answer') && sessions.some(s => s.id === id && s.state === 'running');
  const attention = grouped || (remote && fullscreen) ? ordered.filter(s => needs(s.id)).length : 0;
  const mac = shortcuts && isMac();
  const finder = useRef<HTMLDialogElement>(null);
  const finderInput = useRef<HTMLInputElement>(null);
  const finderPreviews = useRef<ReturnType<typeof workroomRequestPreviews> | undefined>(undefined);
  const tabs = useRef<HTMLDivElement>(null);
  const finderTitle = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [past, setPast] = useState<{store: string; records: WorkroomConversation[]} | null>(null);
  const [finderNotice, setShownNotice] = useState('');
  const setFinderNotice = setShownNotice;
  const resuming = useRef(false);
  const [resumingId, setResumingId] = useState('');
  const loadPast = () => {
    if (!onPastResumed) return;
    void requestWorkroomHistory({protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'list', archived: false})
      .then(result => { if (result.records) setPast({store: result.storeInstanceId, records: result.records}); })
      .catch(() => { /* the finder still lists live sessions */ });
  };
  // M5-5: the wide rail ends with 「지난 대화」 — the five latest saved conversations that are not running and not open here.
  // Read when the rail appears, when the window is shown again and when the session list changes; never on a timer.
  const railPastShown = !!grouped && !!onPastView && !!onPastResumed;
  const listedKey = listed.map(session => `${session.id}:${session.state}`).join(',');
  useEffect(() => {
    if (!railPastShown) return;
    loadPast();
    const onVisible = () => { if (document.visibilityState === 'visible') loadPast(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [railPastShown, listedKey]); // eslint-disable-line react-hooks/exhaustive-deps -- loadPast reads the latest props
  const railPast = railPastShown ? workroomFinderPastCandidates(past?.records ?? [], listed)
    .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)).slice(0, 5) : [];
  // A directory Workroom lives in its own dialog. Only a different modal should take its shortcuts.
  const anotherModal = () => {
    const active = document.activeElement?.closest('dialog[open]');
    return active ? !active.contains(tabs.current) : Array.from(document.querySelectorAll('dialog[open]')).some(dialog => !dialog.contains(tabs.current));
  };
  const showFinder = () => {
    if (!finder.current || finder.current.open || anotherModal()) return;
    finderPreviews.current = activityLocal ? workroomRequestPreviews() : undefined;
    setQuery('');setActive(0);setFinderNotice('');loadPast();
    finder.current.showModal();
    finderInput.current?.focus();
  };
  const tokens = workroomFinderTokens(query);
  // A worktree session is also found by the name of the registered project it belongs to.
  const parentName = (targetId: string) => {
    const parent = projectGroupOf?.(targetId);
    return parent && parent !== targetId ? projectOf(parent) : undefined;
  };
  const requestPreviews = activityLocal ? finderPreviews.current : undefined;
  const previewOf = requestPreviews ? (sessionId: string) => requestPreviews.get(sessionId) : undefined;
  const matchesWithKeyboard = workroomFinderMatcher(tokens, 'keyboard');
  const matchesExact = workroomFinderMatcher(tokens, 'exact');
  const liveMatches = grouped || fullscreen ? matchWorkroomFinderLive(ordered, session => [labelOf(session.id), projectOf(session.targetId), parentName(session.targetId), session.agent,
    presentation(session)?.label ?? workroomSessionStateLabel(session)].join(' '), fullscreen ? matchesWithKeyboard : matchesExact, previewOf) : [];
  // Only this Mac provides saved conversations. A currently open session already has a live result.
  const pastMatches = matchWorkroomFinderPast(past?.records ?? [], listed,
    record => [record.title, projectOf(record.targetId), parentName(record.targetId), record.agent].join(' '), matchesWithKeyboard, previewOf);
  // Live sessions first (⌘K, a name, Enter still opens it), then this session's actions, then past conversations. With an
  // empty query (M5-5) past conversations come before the actions: right after a restart nothing runs, so ⌘K → Enter
  // reopens the latest one; the matcher is unchanged.
  const actionMatches = actions?.length ? matchWorkroomFinderActions(actions, tokens) : [];
  const actionItems = actionMatches.map(action => ({kind: 'action' as const, action}));
  const items: FinderItem[] = orderWorkroomFinderItems<FinderItem, FinderItem, FinderItem>(tokens, liveMatches, actionItems, pastMatches);
  const firstOf = (kind: FinderItem['kind']) => items.findIndex(item => item.kind === kind);
  const current = Math.min(active, Math.max(0, items.length - 1));
  const choose = (session: AiTerminalSummary) => {
    finder.current?.close();
    if (workroomChoiceOpens(session.id, selected, {fullscreen, pastViewing})) onOpen(session);
  };
  const unrecordedPast = useRef('');
  const resumePast = async (record: WorkroomConversation, report?: (text: string) => void) => {
    if (resuming.current || !past || !onPastResumed) return;
    const setFinderNotice = (text: string) => { setShownNotice(text); report?.(text); };
    // A request whose outcome is still unknown is never sent again from here. Its result is read here instead (one
    // `resume.status` for the same request id): this window may be a pop-out, which has no 저장된 대화 panel to check it in.
    let held: PendingWorkroomResume | undefined, unreadable = false;
    try { held = pendingWorkroomResumes(workroomResumeStorage()).find(receipt => receipt.conversationId === record.id && receipt.storeInstanceId === past.store); } catch { unreadable = true; }
    if (unreadable) { setFinderNotice('보관한 재개 요청을 확인하지 못했습니다. 현재 터미널과 세션 목록을 먼저 확인하세요.'); return; }
    resuming.current = true; setResumingId(record.id); setFinderNotice(held ? '이전 재개 결과를 확인하는 중…' : '이어 여는 중…');
    try {
      if (held) {
        // No execution receipt on the Mac, and the person chose this conversation again after reading that: review afresh
        // (the review replaces the earlier one) and open. Anything else is settled by the status alone.
        const again = unrecordedPast.current === held.requestId;
        const settled = again ? {kind: 'not-recorded' as const} : await settleHeldWorkroomResume(workroomResumeStorage(), held);
        if (settled.kind === 'opened') { finder.current?.close(); onPastResumed(settled.session); return; }
        if (settled.kind === 'done') { setFinderNotice('이 요청은 이미 실행됐습니다. 세션 목록을 확인하세요.'); loadPast(); return; }
        if (settled.kind === 'rejected') { setFinderNotice('이전 재개는 CLI를 실행하기 전에 중단됐습니다. 다시 고르면 이어 엽니다.'); return; }
        if (settled.kind === 'unknown') { setFinderNotice('이전 재개 결과가 아직 확정되지 않았습니다. 요청을 다시 보내지 않았습니다. 세션 목록을 확인한 뒤 다시 골라 결과를 조회하세요.'); return; }
        if (!again) { unrecordedPast.current = held.requestId; setFinderNotice('이전 재개 요청은 실행된 기록이 없습니다. 한 번 더 고르면 다시 검토한 뒤 이어 엽니다.'); return; }
        unrecordedPast.current = '';
      }
      const outcome = await resumeWorkroomConversation(past.store, record, workroomResumeStorage(), held);
      if (outcome.kind === 'opened') { finder.current?.close(); onPastResumed(outcome.session); return; }
      setFinderNotice(outcome.kind === 'review' ? outcome.review.reason || '지금은 이 대화를 이어 열 수 없습니다.'
        : outcome.kind === 'unknown' ? '재개 결과를 확인하지 못했습니다. 요청은 다시 보내지 않습니다. 이 대화를 다시 고르면 같은 요청의 결과를 조회합니다.' : outcome.message);
      loadPast();
    } catch (error) { setFinderNotice(error instanceof Error ? error.message : String(error)); }
    finally { resuming.current = false; setResumingId(''); }
  };
  // The read-only view keeps its 「이어 열기」 after this list re-renders: it always runs the latest resume.
  const resumeLatest = useRef(resumePast); resumeLatest.current = resumePast;
  const runAction = (action: WorkroomFinderAction) => {
    if (action.disabledReason) { setFinderNotice(action.disabledReason); return; }
    // Close first: focus goes back where it was, and an action's own confirmation (다시 시작, 세션 종료) is not under this modal.
    finder.current?.close();
    action.run();
  };
  // ⌥↩ / ⌥click on a past conversation opens it read-only; a plain choice resumes it as before.
  const viewPast = (record: WorkroomConversation) => {
    if (!onPastView) return false;
    finder.current?.close();
    onPastView({record, resume: report => resumeLatest.current(record, report)});
    return true;
  };
  const choosePast = (record: WorkroomConversation, alt: boolean) => {
    const choice = workroomPastChoice(alt, !!onPastView);
    if (choice === 'view') viewPast(record);
    else if (choice === 'resume') void resumePast(record);
    else setFinderNotice('여기서는 지난 대화를 읽기 전용으로 볼 수 없습니다. 이어 열려면 ⌥ 없이 고르세요.');
  };
  const chooseItem = (item: FinderItem | undefined, alt = false) => { if (!item) return; if (item.kind === 'live') choose(item.session); else if (item.kind === 'action') runAction(item.action); else choosePast(item.record, alt); };
  const optionId = (index: number) => `${finderTitle}-option-${index}`;
  const finderLabel = actions?.length ? '세션·동작·지난 대화 찾기' : onPastResumed ? '세션이나 지난 대화 찾기' : '프로젝트·에이전트·상태 검색';

  // The handler reads the latest rows through a ref, so a snapshot change never re-registers it.
  const latest = useRef({ordered, selected, needs, onOpen, grouped, showFinder, anotherModal, pastViewing});
  latest.current = {ordered, selected, needs, onOpen, grouped, showFinder, anotherModal, pastViewing};
  useEffect(() => {
    if (!shortcuts || !isMac()) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;
      const {ordered: rows, selected: current, needs: isNeeded, onOpen: open, grouped: hasRail, showFinder: show, anotherModal: blocked, pastViewing: viewing} = latest.current;
      if (blocked()) return;
      if (event.code === 'KeyK' && hasRail) {
        event.preventDefault();
        event.stopPropagation();
        show();
        return;
      }
      // `code`, not `key`: with the Korean input source ⌘J reports 「ㅓ」.
      const digit = /^Digit([1-9])$/.exec(event.code);
      let target: AiTerminalSummary | undefined;
      if (digit) target = rows[Number(digit[1]) - 1];
      else if (event.code === 'KeyJ') { const id = nextNeedsAnswer(rows, current, isNeeded); target = id ? rows.find(s => s.id === id) : undefined; }
      else return;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      if (workroomChoiceOpens(target.id, current, {fullscreen: false, pastViewing: viewing})) open(target);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shortcuts]);

  const jump = () => {
    const id = nextNeedsAnswer(ordered, selected, needs);
    const target = id ? ordered.find(s => s.id === id) : undefined;
    if (target) onOpen(target);
  };

  const row = (s: AiTerminalSummary, index: number, group?: Group) => {
    const shown = presentation(s);
    const tone = s.state === 'running' ? shown?.tone ?? 'unknown' : 'ended';
    const state = s.state === 'running' && shown ? shown.label : grouped ? workroomEndedRowLabel(s.exitCode) : workroomSessionStateLabel(s);
    const label = labelOf(s.id) ?? '';
    const checkout = group && s.targetId !== group.targetId ? projectOf(s.targetId) : undefined;
    const rowLabel = group ? workroomRowName(label, checkout ?? group.title) : label;
    const key = mac && index < 9 ? index + 1 : null;
    const owner = ownerOf(s.targetId);
    const card = grouped ? hover.anchor(s.id, () => sessionHoverCard({
      title: label || s.agent, project: group?.title ?? projectOf(s.targetId), worktree: checkout ? {name: checkout} : null,
      device: activityLocal ? {local: true} : {local: false, label: deviceLabel}, branch: branchOf?.(s.targetId), kind: 'live', stateLabel: state, at: s.createdAt,
      activity: activityLocal ? snapshot.sessions.get(s.id) ?? null : null, turnChanges: activityLocal ? lastWorkroomTurnChanges(s.id) : null, account: s.accountLabel,
    }, {thisDevice: thisDevice()})) : undefined;
    // The rail is one Tab stop (ux-a): the selected row, or the first, takes Tab; ↑/↓ move between rows.
    const stop = grouped ? (s.id === selected || (!ordered.some(item => item.id === selected) && index === 0) ? 0 : -1) : undefined;
    const tab = <button role="tab" aria-selected={s.id === selected && !pastViewing} key={s.id} data-session-id={s.id} data-tone={tone} aria-haspopup={fullscreen ? 'dialog' : undefined} tabIndex={stop}
      aria-keyshortcuts={key ? `Meta+${key}` : undefined}
      title={card ? undefined : [owner, checkout, workroomSessionStartedAt(s.createdAt) || '시작 시각 확인 불가'].filter(Boolean).join(' · ')} {...card} onClick={() => onOpen(s)}
      className={`ai-terminal-tab${s.state === 'running' ? '' : ' ai-terminal-tab--ended'}${checkout ? ' ai-terminal-tab--checkout' : ''}`}>
      <span className={`ai-terminal-dot${s.state === 'running' ? ' ai-terminal-dot--running' : ''}`} data-tone={tone} aria-hidden="true"/>
      <span className={`ai-terminal-tab-owner${group || (fullscreen && owner === deviceLabel) ? ' ai-terminal-sr-only' : ''}`}>{owner}</span>
      {fullscreen ? <span className="ai-terminal-tab-label">{label}</span>
        : group ? <span className="ai-terminal-tab-label">
          {(checkout || label !== rowLabel) && <span className="ai-terminal-sr-only">{group.title} · </span>}
          {checkout ? <><span className="ai-terminal-tab-checkout-title">{rowLabel}</span><small className="ai-terminal-tab-checkout-name">{checkout}</small></> : rowLabel}
        </span> : label}
      {fullscreen && <span className="ai-terminal-tab-break" aria-hidden="true"/>}
      <span className="ai-terminal-tab-state">{state}</span>
      {grouped && browserWaiting?.ids.has(s.id) && <span className="ai-terminal-tab-browser-wait" data-testid="workroom-rail-browser-waiting" title={browserWaiting.tip}>{browserWaiting.label}<span className="ai-terminal-sr-only"> · {browserWaiting.tip}</span></span>}
      {key && <kbd className="ai-terminal-tab-key" aria-hidden="true">⌘{key}</kbd>}
      {fullscreen && <><span className="ai-terminal-tab-time">{workroomSessionStartedAt(s.createdAt)}</span><ChevronRight size={16} className="ai-terminal-tab-open" aria-hidden="true"/></>}
    </button>;
    if (!grouped || !onReopen || s.state === 'running') return tab;
    return <div key={s.id} className="ai-terminal-tab-row" role="presentation">{tab}
      <button type="button" className="ai-terminal-tab-action" data-testid="workroom-reopen-session" tabIndex={-1} title="같은 프로젝트·AI로 다시 엽니다 (Claude Code·Codex는 이전 대화를 이어서)" onClick={() => onReopen(s)}>다시 열기</button></div>;
  };
  const roveRows = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!grouped || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')) return;
    const rows = [...(tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || !rows.length) return;
    event.preventDefault();
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : (at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    for (const row of rows) row.tabIndex = row === rows[to] ? 0 : -1;
    rows[to]!.focus();
  };

  let index = 0;
  return <>
    {(grouped || fullscreen && sessions.length > 0) && (() => {
      const trigger = <button type="button" className="ai-terminal-session-finder-trigger" onClick={showFinder}
        aria-haspopup="dialog" aria-keyshortcuts={mac ? 'Meta+K' : undefined}>
        <Search size={14} aria-hidden="true"/><span>세션 찾기</span>{mac && <kbd aria-hidden="true">⌘K</kbd>}
      </button>;
      return fullscreen && finderAside ? <div className="ai-terminal-session-finder-row" data-testid="workroom-session-finder-row">{trigger}{finderAside}</div> : trigger;
    })()}
    {(grouped || fullscreen && sessions.length > 0) && <dialog ref={finder} className="ai-terminal-session-finder" aria-labelledby={finderTitle}
      onKeyDown={event=>{
        if(event.key!=='Escape'||event.nativeEvent.isComposing||event.keyCode===229)return;
        event.preventDefault();
        event.stopPropagation();
        finder.current?.close();
      }}>
      <header><h3 id={finderTitle}>세션 찾기</h3><button type="button" onClick={() => finder.current?.close()}>닫기</button></header>
      <input ref={finderInput} type="search" role="combobox" aria-expanded={items.length > 0} aria-controls={`${finderTitle}-list`} aria-autocomplete="list"
        aria-activedescendant={items.length ? optionId(current) : undefined} aria-label={finderLabel} placeholder={actions?.length ? '세션, 동작(다시 시작·보기·글자 크기…), 지난 대화' : onPastResumed ? '세션이나 지난 대화 찾기' : '프로젝트, 에이전트, 상태'}
        value={query} onChange={event => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!items.length) return;
            const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, current + 1) : Math.max(0, current - 1);
            setActive(next);
            document.getElementById(optionId(next))?.scrollIntoView({block: 'nearest'});
            return;
          }
          if (event.key !== 'Enter' || !items.length) return;
          event.preventDefault();
          chooseItem(items[current], event.altKey);
        }}/>
      {items.length ? <ul id={`${finderTitle}-list`} role="listbox" aria-label={actions?.length ? '찾은 세션·동작·지난 대화' : '찾은 세션과 지난 대화'}>
        {items.map((item, index) => {
          const first = index === firstOf('past');
          if (item.kind === 'action') {
            const action = item.action;
            return <React.Fragment key={`action:${action.id}`}>
              {index === firstOf('action') && <li role="presentation" className="ai-terminal-finder-group" data-testid="workroom-finder-actions-heading">동작</li>}
              <li id={optionId(index)} role="option" aria-selected={index === current} aria-disabled={action.disabledReason ? true : undefined} data-kind="action"
                data-action-id={action.id} data-danger={action.danger ? '' : undefined} data-testid="workroom-finder-action"
                aria-keyshortcuts={action.shortcut ? action.shortcut.replace('⌘', 'Meta+').replace('Ctrl+', 'Control+') : undefined}
                onPointerMove={() => { if (index !== current) setActive(index); }} onClick={() => runAction(action)}>
                <span>{action.label}{action.shortcut && <kbd aria-hidden="true">{action.shortcut}</kbd>}</span>
                {action.disabledReason && <small>{action.disabledReason}</small>}
              </li>
            </React.Fragment>;
          }
          // Not data-session-id: within the panel that marks a session's row, tab or view, and the closed finder is mounted
          // before them — the full-screen view's focus return (AiTerminalPanel) would land on this hidden option.
          if (item.kind === 'live') return <li key={item.session.id} id={optionId(index)} role="option" aria-selected={index === current} data-kind="live" data-finder-session-id={item.session.id}
            onPointerMove={() => { if (index !== current) setActive(index); }} onClick={() => choose(item.session)}>
            <span>{labelOf(item.session.id) ?? item.session.agent}</span>
            <small>{[presentation(item.session)?.label ?? workroomSessionStateLabel(item.session), tokens.length ? item.requestPreview : undefined].filter(Boolean).join(' · ')}</small>
          </li>;
          const record = item.record, project = projectOf(record.targetId) ?? '등록 해제된 프로젝트';
          return <React.Fragment key={record.id}>
            {first && <li role="presentation" className="ai-terminal-finder-group" data-testid="workroom-finder-past-heading">지난 대화</li>}
            <li id={optionId(index)} role="option" aria-selected={index === current} aria-busy={resumingId === record.id || undefined} data-kind="past" data-testid="workroom-finder-past"
              onPointerMove={() => { if (index !== current) setActive(index); }} onClick={event => choosePast(record, event.altKey)}>
              <span>{record.title || `${project} · ${record.agent}`}</span>
              <small>{[project, pastTime(record.updatedAt || record.createdAt), workroomTurnBrief(record.sessionId), item.requestPreview].filter(Boolean).join(' · ')}</small>
              {onPastView && <small className="ai-terminal-finder-hint" data-testid="workroom-finder-past-view-hint" aria-hidden="true">⌥↩ 기록 보기</small>}
            </li>
          </React.Fragment>;
        })}
      </ul> : <p role="status">{actions?.length ? '해당하는 세션·동작·지난 대화가 없습니다.' : onPastResumed ? '해당하는 세션이나 지난 대화가 없습니다.' : '해당하는 세션이 없습니다.'}</p>}
      {finderNotice && <p role="status" className="ai-terminal-finder-notice" data-testid="workroom-finder-notice">{finderNotice}</p>}
    </dialog>}
    {attention > 0 && <button type="button" className="ai-terminal-attention" data-testid="workroom-attention-jump" aria-keyshortcuts={mac ? 'Meta+J' : undefined} onClick={jump}>
      <span className="ai-terminal-dot" data-tone="needs-answer" aria-hidden="true"/>
      <span>응답 필요 <strong>{attention}</strong></span>
      {mac && <kbd className="ai-terminal-tab-key" aria-hidden="true">⌘J</kbd>}
    </button>}
    <div ref={tabs} className="ai-terminal-tabs" role="tablist" aria-label={`${deviceLabel}의 터미널 세션`} data-grouped={groups ? '' : undefined} onKeyDown={roveRows} {...(reorders ? held.handlers : {})}>
      {groups ? groups.map(group => <div key={group.targetId} className="ai-terminal-tab-group" role="presentation">
        <div className="ai-terminal-tab-group-title" aria-hidden="true"><span>{group.title}</span>{group.ops && <span className="ai-terminal-tab-group-badge">총괄</span>}</div>
        {group.sessions.map(s => row(s, index++, group))}
      </div>) : sessions.map(s => row(s, index++))}
      {railPast.length > 0 && <div className="ai-terminal-tab-group ai-terminal-tab-group--past" role="presentation" data-testid="workroom-rail-past">
        <div className="ai-terminal-tab-group-title" aria-hidden="true"><span>지난 대화</span></div>
        {railPast.map((record, i) => {
          const project = projectOf(record.targetId) ?? '등록 해제된 프로젝트';
          // One button per row, nothing inside it to press: a click opens the read-only view, never a resume.
          return <button role="tab" type="button" key={`past:${record.id}`} aria-selected={pastViewing === record.id} tabIndex={ordered.length === 0 && i === 0 ? 0 : -1}
            data-testid="workroom-rail-past-row" data-tone="ended" className="ai-terminal-tab ai-terminal-tab--ended ai-terminal-tab--past"
            title={`${project} · ${record.agent} · 읽기 전용으로 기록 보기`} onClick={() => viewPast(record)}>
            <span className="ai-terminal-dot" data-tone="ended" aria-hidden="true"/>
            <span className="ai-terminal-tab-label">{record.title || `${project} · ${record.agent}`}<span className="ai-terminal-sr-only"> · 지난 대화 기록 보기</span></span>
            <span className="ai-terminal-tab-state">{pastTime(record.updatedAt || record.createdAt)}</span>
          </button>;
        })}
      </div>}
    </div>
    {hover.card}
  </>;
}
