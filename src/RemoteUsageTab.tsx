import {remoteStatusReachLine, type RemoteStatusAttention} from './remoteConnectionState';
import {ConnectMacInWorkroomButton} from './RemoteConnectMacAction';
import {useEffect, useRef, useState} from 'react';
import {RefreshCw} from 'lucide-react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {phoneDateTime} from './phoneTime';
import type {TerminalSendOptions} from './remoteControlRelayController';
import {RemoteWeeklyUsageCard, WEEKLY_USAGE_CONNECT_HINT} from './RemoteWeeklyUsageCard';
import {readExtendedUsageLimits, liveWindow, resetCountdown, usedPercent, type UsageLimitRow, type UsageLimitViewRow, type UsageWindow} from './usageLimits';
import {weeklyUsageUnsupported} from './weeklyUsageRemote';

/**
 * 「사용량」 tab (PLAN §11 M1, after Orca mobile's 사용량 screen): every CLI account registered on the selected Mac, each with
 * its five-hour, seven-day and (Codex) explicit 30-day window. Every registered account, with the default marked 「Mac 기본」.
 * Probe usage.limits.v2 first; older Macs keep usage.limits, or the weekly card when neither action is supported.
 *
 * Reads on opening the tab, coming back to the page, a Mac change and 「새로고침」 — never on a periodic timer. The one exception
 * (2026-12-12, iPhone 13): a Mac answers a Codex account 「checking」 when that read takes over a second, and the card stayed
 * 「Mac이 확인하는 중입니다」 until 새로고침; such an answer is asked again after 4 s, at most three times. An automatic read
 * within 10 s of the last answer for that Mac is skipped. One read at a time, and a request whose outcome is unknown is not
 * sent again by itself (it is a read; the next open or 「새로고침」 asks anew). Strings stay here like the rest of the phone.
 */
export const USAGE_PROVIDER_NAMES: Record<UsageLimitRow['provider'], string> = {claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity'};
export const USAGE_TAB_AUTO_READ_GAP_MS = 10_000;
export const USAGE_TAB_STALE_MS = 15 * 60_000;
/** A Mac answers a Codex account 「checking」 when its read takes over a second; the phone asks again this often, this many times. */
export const USAGE_TAB_FOLLOW_UP_MS = 4_000;
export const USAGE_TAB_FOLLOW_UPS = 3;
export const usageRowsPending = (rows: UsageLimitRow[]) => rows.some(row => row.state === 'checking');
export const USAGE_TAB_OLD_MAC = 'Mac 앱을 업데이트하면 계정마다 5시간·7일 사용량이 여기에 보입니다. 지금은 주간 잔여만 보입니다.';
export const USAGE_TAB_NOTE = '연결한 Mac에 등록한 CLI 계정 기준 · 막대는 쓴 양 · 아래에 남은 양과 초기화 시각';

export function usageCheckedLabel(at: number | null, now: number): string {
  if (at === null) return '';
  const ago = Math.max(0, now - at);
  if (ago < 60_000) return '방금 확인';
  if (ago < 60 * 60_000) return `${Math.floor(ago / 60_000)}분 전 확인`;
  return `${phoneDateTime(at, now)} 확인`;
}

/** Why an account has no bars, and what would give it some. */
export function usageRowNote(row: UsageLimitRow, now: number): string {
  switch (row.state) {
    case 'ready': return now - (row.at ?? now) > USAGE_TAB_STALE_MS ? `이전 값 · ${usageCheckedLabel(row.at, now)}` : '';
    case 'no-limits': return `${'monthly' in row?'유효한 5시간·7일·30일 한도가 확인되지 않았습니다':'이 계정의 응답에 5시간·7일 한도가 없습니다'} · ${usageCheckedLabel(row.at, now)}`;
    case 'checking': return 'Mac이 확인하는 중입니다';
    case 'waiting': return row.provider === 'agy' ? '이 계정으로 Antigravity를 쓰면 표시됩니다' : '이 계정으로 Claude를 쓰면 표시됩니다';
    case 'unsupported': return '이 계정은 계정별 조회를 지원하지 않습니다';
    case 'unavailable': return row.provider === 'codex' ? 'Mac의 Codex 로그인·네트워크를 확인하세요' : row.provider === 'claude' && 'monthly' in row ? 'Mac의 Claude CLI 로그인·/usage 응답을 확인하세요' : `확인 안 됨 · ${WEEKLY_USAGE_CONNECT_HINT}`;
  }
}

/** The bar's colour follows what is left (Orca: green, then red near the end); its length is what was used. */
export function usageTone(window: UsageWindow): 'ok' | 'warn' | 'danger' {
  return window.remaining < 15 ? 'danger' : window.remaining < 50 ? 'warn' : 'ok';
}

function UsageBar({name, window, label, now}: {name: string; window: UsageWindow | null; label: string; now: number}) {
  const active = liveWindow(window, now);
  const used = active ? usedPercent(active) : null;
  const reset = window ? resetCountdown(window.reset, now) : '';
  const date = window?.reset == null ? '' : phoneDateTime(window.reset * 1000, now);
  return <div className="workspace-usage-bar-row">
    <span className="workspace-usage-bar-name">{label}</span>
    {/* No figure is no meter: WebKit gave a meter without aria-valuenow its midpoint, and VoiceOver read 「자료 없음」 as 50%
        (real iPhone 13, 2026-12-19). The label alone says it. */}
    <div className="workspace-usage-bar" {...(used === null ? {role: 'img'} : {role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': used})}
      aria-label={`${name} ${label} 사용${used === null ? ' 자료 없음' : ` ${used}%`}`} data-tone={active ? usageTone(active) : 'none'}>
      {used !== null && <span style={{width: `${used}%`}} />}
    </div>
    <span className="workspace-usage-bar-value">{used === null ? '—' : `${used}%`}</span>
    {(active || reset) && <small className="workspace-usage-bar-reset">{active ? `${active.remaining}% 남음` : ''}{active && reset ? ' · ' : ''}{date ? `${date} · ` : ''}{reset}</small>}
  </div>;
}

export interface RemoteUsageViewProps {
  hostName: string; rows: UsageLimitViewRow[] | null; busy: boolean; error: string; phoneOnline: boolean; macOnline: boolean; now: number;
  slow?: boolean; onRefresh: () => void; attention?: RemoteStatusAttention;
}

export function RemoteUsageView({hostName, rows, busy, error, phoneOnline, macOnline, attention, now, slow = false, onRefresh}: RemoteUsageViewProps) {
  const reach = remoteStatusReachLine(phoneOnline, macOnline, rows !== null, attention);
  const providers = (['claude', 'codex', 'agy'] as const).filter(provider => rows?.some(row => row.provider === provider));
  return <section className="workspace-usage" data-testid="remote-usage" aria-busy={busy}>
    <header className="workspace-usage-head">
      <div>
        <p className="workspace-usage-host" data-online={macOnline && phoneOnline}><span aria-hidden="true" />{hostName || '연결한 Mac'}</p>
        <small>{USAGE_TAB_NOTE}</small>
      </div>
      <button type="button" className="workspace-workroom-feed__refresh" aria-label="사용량 새로고침" data-testid="remote-usage-refresh"
        disabled={busy || !phoneOnline || !macOnline} onClick={onRefresh}><RefreshCw aria-hidden="true" /></button>
    </header>
    {reach && <p className="workspace-usage-status" role="status">{reach}</p>}
    {error && <p className="workspace-usage-status" role="alert">{error}</p>}
    {busy && slow && <p className="workspace-usage-status" role="status">Mac의 답을 기다리는 중입니다 · 이 휴대폰의 다른 요청이 먼저 처리되는 동안은 늦어질 수 있습니다.</p>}
    {rows === null && !error && <p className="workspace-usage-status" role="status">{busy ? '사용량을 확인하는 중입니다' : 'Mac에 연결되면 사용량을 확인합니다'}</p>}
    {rows !== null && !rows.length && <p className="workspace-usage-status" role="status">이 Mac에 등록한 CLI 계정이 없습니다.</p>}
    {providers.map(provider => {
      const own = rows!.filter(row => row.provider === provider);
      const latest = own.reduce<number | null>((best, row) => row.at !== null && (best === null || row.at > best) ? row.at : best, null);
      return <div className="workspace-usage-provider" key={provider} data-provider={provider}>
        <div className="workspace-usage-provider-head"><h3>{USAGE_PROVIDER_NAMES[provider]}</h3><small>{usageCheckedLabel(latest, now)}</small></div>
        {own.map((row, index) => {
          const name = `${USAGE_PROVIDER_NAMES[provider]} ${row.label}`, note = usageRowNote(row, now);
          const provenance = row.source === 'live' ? 'CLI 직접 조회' : row.source === 'statusline' ? '상태줄 관측' : '조회 출처 미제공';
          return <article className="workspace-usage-account" key={`${provider}-${index}`} data-state={row.state} data-testid={`remote-usage-${provider}-${index}`}>
            <div className="workspace-usage-account-head">
              <strong>{row.label}</strong>
              {row.macDefault && <span className="workspace-usage-badge">Mac 기본</span>}
            </div>
            {row.state === 'ready' && <>
              <UsageBar name={name} window={row.session} label="5시간" now={now} />
              <UsageBar name={name} window={row.weekly} label="7일" now={now} />
              {row.monthly && <UsageBar name={name} window={row.monthly} label="30일" now={now} />}
            </>}
            {row.at !== null && <p className="workspace-usage-note" data-testid="remote-usage-source">{provenance} · {phoneDateTime(row.at, now)} 확인</p>}
            {note && <p className="workspace-usage-note">{note}</p>}
          </article>;
        })}
      </div>;
    })}
  </section>;
}

export interface UsageTabState<T = UsageLimitRow[]> {host: string; rows: T | null; busy: boolean; error: string; oldMac: boolean}
const INITIAL: UsageTabState<never> = {host: '', rows: null, busy: false, error: '', oldMac: false};
export interface UsageTabMemory<T = UsageLimitRow[]> {answers: Map<string, {rows: T; readAt: number}>; oldHosts: Set<string>}
const PAGE_MEMORY: UsageTabMemory<UsageLimitViewRow[]> = {answers: new Map(), oldHosts: new Set()};
const LEGACY_LIMIT_HOSTS = new Set<string>();
const readable = (error: unknown) => error instanceof Error && /[가-힣]/.test(error.message) ? error.message : '사용량을 확인하지 못했습니다.';

/**
 * The reader behind the tab, without React: the weekly card's rules (src/RemoteWeeklyUsageCard.tsx) for `usage.limits`, and
 * for `automation.list` (src/RemoteAutomationView.tsx) with its own page memory.
 */
export function createUsageTabReader<T = UsageLimitRow[]>(request: (controlId: string, host: string, oldHosts: Set<string>, pressed: boolean) => Promise<T | null>,
  publish: (state: UsageTabState<T>) => void, options: {memory?: UsageTabMemory<T>; now?: () => number;
    /** An answer the Mac is still completing (a Codex row 「checking」): asked again by itself, a few times at most. */
    pending?: (rows: T) => boolean; schedule?: (run: () => void, ms: number) => () => void} = {}) {
  const memory = options.memory ?? (PAGE_MEMORY as unknown as UsageTabMemory<T>), now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); });
  let state: UsageTabState<T> = {...INITIAL}, target: {host: string; controlId: string} | null = null;
  let inFlight = false, queued: {host: string; manual: boolean} | null = null, disposed = false;
  // Follow-ups for a pending answer: one at a time, USAGE_TAB_FOLLOW_UPS per opening of a Mac, reset by a manual read.
  let followUps = 0, cancelFollowUp: (() => void) | null = null;
  const stopFollowUp = () => { cancelFollowUp?.(); cancelFollowUp = null; };
  const emit = (next: Partial<UsageTabState<T>>) => { if (disposed) return; state = {...state, ...next}; publish(state); };
  const remembered = (host: string): Partial<UsageTabState<T>> => ({host, rows: memory.answers.get(host)?.rows ?? null, oldMac: memory.oldHosts.has(host)});
  const read = async (manual = false, followUp = false): Promise<void> => {
    if (disposed || !target || memory.oldHosts.has(target.host)) return;
    if (inFlight) { if (!followUp) queued = {host: target.host, manual: manual || queued?.host === target.host && queued.manual}; return; }
    const asked = target, last = memory.answers.get(asked.host);
    if (!manual && !followUp && last && now() - last.readAt < USAGE_TAB_AUTO_READ_GAP_MS) return;
    if (manual) followUps = 0;
    stopFollowUp();
    inFlight = true;
    emit({busy: true, error: ''});
    try {
      const rows = await request(asked.controlId, asked.host, memory.oldHosts, manual);
      if (rows) memory.answers.set(asked.host, {rows, readAt: now()});
      if (target?.host === asked.host) emit({...remembered(asked.host), error: ''});
      if (rows && options.pending?.(rows) && followUps < USAGE_TAB_FOLLOW_UPS && target?.host === asked.host && !disposed) {
        followUps++;
        cancelFollowUp = schedule(() => { cancelFollowUp = null; if (target?.host === asked.host) void read(false, true); }, USAGE_TAB_FOLLOW_UP_MS);
      }
    } catch (error) {
      if (weeklyUsageUnsupported(error)) memory.oldHosts.add(asked.host);
      if (target?.host === asked.host) emit(weeklyUsageUnsupported(error) ? remembered(asked.host) : {error: readable(error)});
    } finally {
      inFlight = false;
      emit({busy: false});
      const next = queued; queued = null;
      if (!disposed && next && target?.host === next.host && (next.manual || next.host !== asked.host)) await read(next.manual);
    }
  };
  return {
    state: () => state,
    dispose() { disposed = true; queued = null; target = null; stopFollowUp(); },
    point(next: {host: string; controlId: string} | null) {
      if (disposed || target?.host === next?.host && target?.controlId === next?.controlId) return;
      target = next; stopFollowUp(); followUps = 0;
      emit(next ? {...remembered(next.host), error: ''} : {...INITIAL, busy: inFlight});
    },
    read,
    /** An answer that came another way (the fresh list a pause returns): kept like a read's answer, shown when it is this Mac's. */
    accept(host: string, rows: T) {
      if (disposed) return;
      memory.answers.set(host, {rows, readAt: now()});
      if (target?.host === host) emit({...remembered(host), error: ''});
    },
  };
}

/**
 * Both sides answer but this connection has no project to ask through (audit 2026-12-08). 사용량·통계 are read per project
 * (`workspace` + targetId), so the reader has no target: the refresh stayed enabled and did nothing, under 「Mac에 연결되면…」
 * while the Mac was connected. Once the Mac's list has come in empty it is the 자동화 view's sentence; before that the phone
 * cannot know the list is empty, so it says only what it waits for. '' when this is not that state.
 */
export const STATUS_NO_PROJECT = '이 연결에서 조회할 프로젝트가 없습니다. Mac의 원격제어 설정에서 이 휴대폰에 허용한 프로젝트를 확인하세요.';
export function statusNoProjectNote(what: '사용량' | '통계' | '자동화', input: {controlId: string; phoneOnline: boolean; macOnline: boolean; projectsReceived: boolean}): string {
  if (input.controlId || !input.phoneOnline || !input.macOnline) return '';
  return input.projectsReceived ? STATUS_NO_PROJECT : `프로젝트 목록을 받으면 ${what}${what === '사용량' ? '을' : '를'} 확인합니다`;
}

export function RemoteUsageTab({available, macOnline, phoneOnline, attention, host, hostName, controlId, projectsReceived = true, transport}: {
  available: boolean; macOnline: boolean; phoneOnline: boolean; attention?: RemoteStatusAttention; host: string; hostName: string;
  /** The first project shown for that Mac — a string, never the projects array (a new array every status poll). */
  controlId: string;
  /** The Mac's project list has come in (`projectListReceived`): an empty `controlId` then means no project, not 「not yet」. */
  projectsReceived?: boolean;
  transport: (request: MobileWorkspaceRequest, options?: TerminalSendOptions) => Promise<MobileWorkspaceResult>;
}) {
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const [state, setState] = useState<UsageTabState<UsageLimitViewRow[]>>(INITIAL);
  const [slow, setSlow] = useState(false);
  const [, setMinute] = useState(0);
  const reader = useRef<ReturnType<typeof createUsageTabReader<UsageLimitViewRow[]>> | null>(null);
  useEffect(() => {
    const created = createUsageTabReader((id, hostId, oldHosts, pressed) => {
      const send = transportRef.current;
      return readExtendedUsageLimits(request => send(request, pressed ? {pressed: true} : undefined), id, hostId, oldHosts, LEGACY_LIMIT_HOSTS);
    }, setState, {memory: PAGE_MEMORY, pending: usageRowsPending});
    reader.current = created;
    return () => { created.dispose(); if (reader.current === created) reader.current = null; };
  }, []);
  useEffect(() => { reader.current?.point(host && controlId ? {host, controlId} : null); }, [host, controlId]);
  const ready = available && macOnline && phoneOnline && !!host && !!controlId;
  useEffect(() => { if (ready) void reader.current?.read(); }, [ready, host, controlId]);
  useEffect(() => {
    if (!ready) return;
    const back = () => { if (document.visibilityState === 'visible') void reader.current?.read(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [ready]);
  useEffect(() => {
    setSlow(false);
    if (!state.busy) return;
    const timer = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(timer);
  }, [state.busy]);
  // The countdowns are minutes: one local timer per minute while the tab is open re-renders them. It asks the Mac nothing.
  useEffect(() => {
    const timer = setInterval(() => setMinute(minute => minute + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!available || !host) return <section className="workspace-usage" data-testid="remote-usage"><p className="workspace-usage-status" role="status">Mac에 연결되면 사용량을 볼 수 있습니다.</p>{!host&&<ConnectMacInWorkroomButton />}</section>;
  const noProject = statusNoProjectNote('사용량', {controlId, phoneOnline, macOnline, projectsReceived});
  if (noProject) return <section className="workspace-usage" data-testid="remote-usage">
    <p className="workspace-usage-status" role="status" data-testid="remote-usage-no-project">{noProject}</p></section>;
  if (state.host === host && state.oldMac) return <section className="workspace-usage" data-testid="remote-usage">
    <p className="workspace-usage-status" role="status" data-testid="remote-usage-old-mac">{USAGE_TAB_OLD_MAC}</p>
    <RemoteWeeklyUsageCard available={available} macOnline={macOnline} phoneOnline={phoneOnline} host={host} hostName={hostName} controlId={controlId} transport={transport} showUnsupported />
  </section>;
  return <RemoteUsageView hostName={hostName} rows={state.host === host ? state.rows : null} busy={state.busy} error={state.error}
    phoneOnline={phoneOnline} macOnline={macOnline} attention={attention} now={Date.now()} slow={slow && state.busy} onRefresh={() => void reader.current?.read(true)} />;
}
