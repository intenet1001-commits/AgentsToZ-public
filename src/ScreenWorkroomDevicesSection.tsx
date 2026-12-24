import { confirmAction } from './confirmAction';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck, Smartphone, Unplug } from 'lucide-react';
import { AgentRuntimeClient } from './agentRuntimeClient';
import { readInternetApprovalPreset } from './internetApprovalPreset';
import { MOBILE_WORKSPACE_SCOPE_LABELS, type MobileWorkspaceScope } from './mobileWorkspaceProtocol';
import { screenWorkroomApi, type ScreenWorkroomApi } from './qrRemoteControlClient';
import {
  SCREEN_WORKROOM_SCOPE_FEATURES,
  SCREEN_WORKROOM_SECTION_TITLE,
  SCREEN_WORKROOM_UNNAMED,
  screenWorkroomDraftFor,
  screenWorkroomScopeArgs,
  screenWorkroomScopeWidens,
  type ScreenWorkroomScopeDraft,
  type ScreenWorkroomSessionRow,
  type ScreenWorkroomStatus,
} from './screenWorkroomScope';
import { workroomApprovalOptions, type WorkroomScopeOption } from './workroomApprovalScope';

/**
 * 「화면 등록으로 연결된 기기」 (C7, docs/claude/screen-workroom.md): the Workroom sessions phones opened under their AgentsToZ
 * Screen registration. Each row has the device name the Screen verdict gives, its start time, 「끊기」 (that session ends; the
 * registration stays) and its scope. Narrowing saves directly; widening goes through the app's Touch ID command (owner
 * decision 12). The dialog draws nothing here where the Screen-registered Workroom is not supported.
 */
export const SCREEN_WORKROOM_STATUS_POLL_MS = 10_000;

type Notice = { kind: 'success' | 'error'; message: string } | null;
export interface ScreenWorkroomEditing {
  sessionId: string;
  draft: ScreenWorkroomScopeDraft;
  options: WorkroomScopeOption[];
  optionsNotice: string;
  widens: boolean;
}
export interface ScreenWorkroomDevicesViewProps {
  status: ScreenWorkroomStatus | null;
  error: string;
  notice: Notice;
  busy: boolean;
  editing: ScreenWorkroomEditing | null;
  onDisconnect(row: ScreenWorkroomSessionRow): void;
  onEdit(row: ScreenWorkroomSessionRow): void;
  onCancelEdit(): void;
  onDraftChange(draft: ScreenWorkroomScopeDraft): void;
  onSave(): void;
  onTurnOff(row: ScreenWorkroomSessionRow): void;
}

const readableTime = (value: string): string => {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '확인할 수 없음';
};
const readableError = (error: unknown): string => (
  error instanceof Error && error.message.trim() ? error.message : '화면 등록 워크룸 요청을 완료하지 못했습니다.'
);
const displayName = (row: ScreenWorkroomSessionRow) => row.name.trim() || SCREEN_WORKROOM_UNNAMED;
const buttonClass = 'flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border px-3 text-xs disabled:cursor-wait disabled:opacity-40';
const neutralButton = `${buttonClass} border-[rgb(var(--surface-highlight-rgb))]/10 bg-[rgb(var(--surface-highlight-rgb))]/[0.03] text-zinc-200 hover:bg-[rgb(var(--surface-highlight-rgb))]/[0.06]`;
const dangerButton = `${buttonClass} border-red-300/15 bg-red-300/[0.04] text-red-100 hover:bg-red-300/[0.08]`;

function ScopeEditor({ row, editing, busy, onCancelEdit, onDraftChange, onSave, onTurnOff }: {
  row: ScreenWorkroomSessionRow; editing: ScreenWorkroomEditing; busy: boolean;
} & Pick<ScreenWorkroomDevicesViewProps, 'onCancelEdit' | 'onDraftChange' | 'onSave' | 'onTurnOff'>) {
  const { draft, options } = editing;
  const toggle = (feature: MobileWorkspaceScope, checked: boolean) => onDraftChange({
    ...draft,
    workspaceScopes: checked ? [...new Set([...draft.workspaceScopes, feature])] : draft.workspaceScopes.filter(value => value !== feature),
  });
  const selectId = `screen-workroom-scope-${row.sessionId}`;
  return (
    <div data-testid="screen-workroom-scope-editor" className="mt-3 rounded-xl border border-[rgb(var(--surface-highlight-rgb))]/[0.08] bg-[var(--bg-deep)] p-3">
      <label htmlFor={selectId} className="block text-xs font-medium text-zinc-300">허용할 프로젝트</label>
      <select
        id={selectId}
        data-testid="screen-workroom-scope-target"
        value={draft.scope}
        onChange={event => onDraftChange({ ...draft, scope: event.target.value })}
        disabled={busy || options.length === 0}
        className="mt-2 min-h-11 w-full rounded-xl border border-[rgb(var(--surface-highlight-rgb))]/10 bg-[var(--bg-deep)] px-3 text-base text-zinc-100 disabled:opacity-50 sm:text-sm"
      >
        <option value="">프로젝트 선택</option>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      {editing.optionsNotice && <p className="m-0 mt-2 text-xs leading-5 text-amber-100">{editing.optionsNotice}</p>}
      <fieldset className="m-0 mt-3 border-0 p-0">
        <legend className="text-xs font-medium text-zinc-300">허용할 기능</legend>
        <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
          {SCREEN_WORKROOM_SCOPE_FEATURES.map(feature => (
            <label key={feature} className="flex min-h-9 items-center gap-2 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={draft.workspaceScopes.includes(feature)}
                onChange={event => toggle(feature, event.target.checked)}
                disabled={busy}
              />
              {MOBILE_WORKSPACE_SCOPE_LABELS[feature]}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="m-0 mt-2 text-[11px] leading-4 text-zinc-400">
        파일·예약·외부 AI 세션·대화 기록 권한은 화면 등록 기기에 주지 않습니다.
      </p>
      {editing.widens && (
        <p data-testid="screen-workroom-scope-touch-id" className="m-0 mt-2 flex items-start gap-2 text-xs leading-5 text-amber-100">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          넓히는 저장은 이 Mac의 Touch ID(또는 Apple Watch)로 확인합니다.
        </p>
      )}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button type="button" data-testid="screen-workroom-scope-save" onClick={onSave} disabled={busy || !draft.scope}
          className={`${buttonClass} border-teal-300/20 bg-teal-300/[0.07] font-semibold text-teal-100 hover:bg-teal-300/[0.11]`}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : editing.widens ? <ShieldCheck className="h-4 w-4" aria-hidden="true" /> : null}
          {editing.widens ? 'Touch ID로 확인하고 저장' : '저장'}
        </button>
        <button type="button" data-testid="screen-workroom-scope-cancel" onClick={onCancelEdit} disabled={busy} className={neutralButton}>취소</button>
        {row.scope && (
          <button type="button" data-testid="screen-workroom-scope-off" onClick={() => onTurnOff(row)} disabled={busy} className={dangerButton}>범위 끄기</button>
        )}
      </div>
    </div>
  );
}

/** Presentational; the container below reads and writes through `screenWorkroomApi`. */
export function ScreenWorkroomDevicesView(props: ScreenWorkroomDevicesViewProps) {
  const { status, error, notice, busy, editing } = props;
  if (!status?.supported) return null;
  return (
    <section data-testid="screen-workroom-devices" aria-labelledby="screen-workroom-devices-title"
      className="mb-4 rounded-2xl border border-[rgb(var(--surface-highlight-rgb))]/[0.08] bg-[rgb(var(--surface-highlight-rgb))]/[0.02] p-4 sm:p-5">
      <h3 id="screen-workroom-devices-title" className="m-0 flex items-center gap-2 text-sm font-semibold text-zinc-100">
        <Smartphone className="h-4 w-4 shrink-0" aria-hidden="true" />{SCREEN_WORKROOM_SECTION_TITLE} · {status.sessions.length}
      </h3>
      {status.running ? (
        <p data-testid="screen-workroom-listener-on" className="m-0 mt-1 text-xs leading-5 text-zinc-400">
          같은 Wi‑Fi에서 기다리는 중입니다. 휴대폰의 AgentsToZ Screen에서 이 Mac의 워크룸을 열면 여기에 나타납니다.
        </p>
      ) : (
        <p data-testid="screen-workroom-listener-off" className="m-0 mt-1 text-xs leading-5 text-zinc-400">
          Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 ‘워크룸에도 쓰기’를 켠 기기가 없어 기다리지 않습니다.
        </p>
      )}
      {notice && (
        <p role={notice.kind === 'error' ? 'alert' : 'status'} data-testid="screen-workroom-notice"
          className={`m-0 mt-2 text-xs leading-5 ${notice.kind === 'error' ? 'text-red-200' : 'text-teal-100'}`}>{notice.message}</p>
      )}
      {error && !notice && <p role="alert" className="m-0 mt-2 text-xs leading-5 text-red-200">{error}</p>}
      {status.sessions.length === 0 ? (
        <p className="m-0 mt-3 text-xs leading-5 text-zinc-500">아직 연결된 기기가 없습니다.</p>
      ) : (
        <ul className="m-0 mt-3 space-y-2 p-0" role="list">
          {status.sessions.map(row => (
            <li key={row.sessionId} data-testid="screen-workroom-session" className="min-w-0 rounded-xl border border-[rgb(var(--surface-highlight-rgb))]/[0.07] bg-[rgb(var(--surface-shade-rgb))]/10 p-3">
              <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-zinc-100">{displayName(row)}</div>
                  <div className="mt-1 text-[11px] leading-4 text-zinc-400">
                    시작 {readableTime(row.startedAt)} · {row.scope
                      ? `프로젝트 ${row.scope.targetIds.length}개 · 기능 ${row.scope.workspaceScopes.length}개`
                      : '워크룸 범위를 아직 고르지 않았습니다'}
                  </div>
                  {row.gate === 'read-only' && (
                    <div className="mt-1 text-[11px] leading-4 text-amber-100">읽기만 — Mac에서 화면 제어를 잠시 막아 두어 목록과 화면 읽기만 됩니다.</div>
                  )}
                  {row.gate === 'paused' && (
                    <div className="mt-1 text-[11px] leading-4 text-amber-100">멈춤 — 화면 제어가 지금 워크룸을 열 수 없는 상태라 요청을 실행하지 않습니다.</div>
                  )}
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button type="button" data-testid="screen-workroom-scope-edit" onClick={() => props.onEdit(row)}
                    disabled={busy || editing?.sessionId === row.sessionId} className={neutralButton}>범위 바꾸기</button>
                  <button type="button" data-testid="screen-workroom-disconnect" aria-label={`${displayName(row)} 워크룸 연결 끊기`}
                    onClick={() => props.onDisconnect(row)} disabled={busy} className={dangerButton}>
                    <Unplug className="h-4 w-4" aria-hidden="true" />끊기
                  </button>
                </div>
              </div>
              {editing?.sessionId === row.sessionId && (
                <ScopeEditor row={row} editing={editing} busy={busy} onCancelEdit={props.onCancelEdit}
                  onDraftChange={props.onDraftChange} onSave={props.onSave} onTurnOff={props.onTurnOff} />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function widensFor(row: ScreenWorkroomSessionRow | undefined, draft: ScreenWorkroomScopeDraft, options: WorkroomScopeOption[]): boolean {
  if (!row) return false;
  try { return screenWorkroomScopeWidens(row.scope, screenWorkroomScopeArgs(row.sessionId, row.grantRevision, draft, options)); }
  catch { return row.scope === null; }
}

export function ScreenWorkroomDevicesSection({ api = screenWorkroomApi }: { api?: ScreenWorkroomApi }) {
  const [status, setStatus] = useState<ScreenWorkroomStatus | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusyState] = useState(false);
  const busyRef = useRef(false);
  const [editing, setEditing] = useState<ScreenWorkroomEditing | null>(null);
  const setBusy = (value: boolean) => { busyRef.current = value; setBusyState(value); };

  const refresh = useCallback(async () => {
    try { setStatus(await api.status()); setError(''); }
    catch (reason) { setError(readableError(reason)); }
  }, [api]);

  useEffect(() => {
    let stopped = false;
    const poll = () => { if (!stopped && !document.hidden && !busyRef.current) void refresh(); };
    poll();
    const timer = window.setInterval(poll, SCREEN_WORKROOM_STATUS_POLL_MS);
    document.addEventListener('visibilitychange', poll);
    return () => { stopped = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', poll); };
  }, [refresh]);

  // A session that ended closes its editor.
  useEffect(() => {
    if (editing && status && !status.sessions.some(row => row.sessionId === editing.sessionId)) setEditing(null);
  }, [status, editing]);

  const run = async (work: () => Promise<ScreenWorkroomStatus>, success: string) => {
    if (busyRef.current) return;
    setBusy(true);
    setNotice(null);
    try { setStatus(await work()); setNotice({ kind: 'success', message: success }); setEditing(null); }
    catch (reason) { setNotice({ kind: 'error', message: readableError(reason) }); }
    finally { setBusy(false); }
  };

  const onDisconnect = async (row: ScreenWorkroomSessionRow) => {
    if (busyRef.current || !(await confirmAction(`${displayName(row)} 워크룸 연결을 끊을까요? 화면 제어 등록은 그대로이고, 휴대폰에서 다시 열 수 있습니다.`))) return;
    await run(() => api.disconnect(row.sessionId), `${displayName(row)} 워크룸 연결을 끊었습니다.`);
  };

  const onEdit = async (row: ScreenWorkroomSessionRow) => {
    if (busyRef.current) return;
    setBusy(true);
    setNotice(null);
    try {
      const approval = workroomApprovalOptions(await new AgentRuntimeClient().targets());
      const draft = screenWorkroomDraftFor(row.scope, readInternetApprovalPreset(), approval.options);
      setEditing({ sessionId: row.sessionId, draft, options: approval.options, optionsNotice: approval.notice, widens: widensFor(row, draft, approval.options) });
    } catch (reason) {
      setNotice({ kind: 'error', message: readableError(reason) });
    } finally { setBusy(false); }
  };

  const onDraftChange = (draft: ScreenWorkroomScopeDraft) => setEditing(current => current && ({
    ...current, draft, widens: widensFor(status?.sessions.find(row => row.sessionId === current.sessionId), draft, current.options),
  }));

  const onSave = async () => {
    const row = status?.sessions.find(item => item.sessionId === editing?.sessionId);
    if (!editing || !row) return;
    let args;
    try { args = screenWorkroomScopeArgs(row.sessionId, row.grantRevision, editing.draft, editing.options); }
    catch (reason) { setNotice({ kind: 'error', message: readableError(reason) }); return; }
    const widens = screenWorkroomScopeWidens(row.scope, args);
    await run(() => api.saveScope(args, widens), widens ? '이 기기의 워크룸 범위를 넓혔습니다.' : '이 기기의 워크룸 범위를 저장했습니다.');
  };

  const onTurnOff = async (row: ScreenWorkroomSessionRow) => {
    if (busyRef.current || !(await confirmAction(`${displayName(row)}의 워크룸 범위를 끌까요? 연결은 남지만 프로젝트 작업은 할 수 없습니다.`))) return;
    await run(() => api.saveScope(screenWorkroomScopeArgs(row.sessionId, row.grantRevision, null, []), false), '이 기기의 워크룸 범위를 껐습니다.');
  };

  return (
    <ScreenWorkroomDevicesView
      status={status} error={error} notice={notice} busy={busy} editing={editing}
      onDisconnect={row => void onDisconnect(row)} onEdit={row => void onEdit(row)} onCancelEdit={() => setEditing(null)}
      onDraftChange={onDraftChange} onSave={() => void onSave()} onTurnOff={row => void onTurnOff(row)}
    />
  );
}
