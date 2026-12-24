import {remoteStatusReachLine, type RemoteStatusAttention} from './remoteConnectionState';
import {ConnectMacInWorkroomButton} from './RemoteConnectMacAction';
import {useEffect, useRef, useState} from 'react';
import {RefreshCw} from 'lucide-react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import type {TerminalSendOptions} from './remoteControlRelayController';
import {createUsageTabReader, statusNoProjectNote, usageCheckedLabel, type UsageTabMemory, type UsageTabState} from './RemoteUsageTab';
import {readWorkroomStats, statsDuration, STATS_AGENTS, type WorkroomStats} from './workroomStats';

/**
 * 「현황 → 통계」 (PLAN §11 M4): seven days of this Mac's workroom runs from its history journal — runs per day, per AI, and
 * time only for runs whose end was recorded (the screen says how many). Counts only; reads like the 자동화 view.
 */
export const STATS_OLD_MAC = 'Mac 앱을 업데이트하면 이 Mac 워크룸의 지난 7일 통계가 여기에 보입니다.';
export const STATS_AGENT_NAMES: Record<typeof STATS_AGENTS[number], string> = {claude: 'Claude', codex: 'Codex', hermes: 'Hermes', agy: 'Antigravity'};
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
/** 「월」 for a 'YYYY-MM-DD' day (read as a calendar date, not a moment). */
export function statsWeekday(day: string) { const [y, m, d] = day.split('-').map(Number); return WEEKDAY[new Date(y!, m! - 1, d!).getDay()]!; }

/** 「끝난 3번 기준 2시간 5분」, or why there is no time to show. */
export function statsTimeLine(stats: WorkroomStats) {
  if (!stats.runs) return '';
  if (!stats.ended) return '끝난 시각이 기록된 실행이 없어 시간은 세지 않았습니다.';
  const rest = stats.runs - stats.ended - stats.running;
  return `끝난 시각이 기록된 ${stats.ended}번 기준 ${statsDuration(stats.endedMinutes)}${rest > 0 ? ` · 앱 종료 등으로 끝난 시각이 없는 ${rest}번은 시간에서 뺐습니다` : ''}`;
}

export interface RemoteStatsViewProps {
  stats: WorkroomStats | null; busy: boolean; error: string; phoneOnline: boolean; macOnline: boolean; now: number; checkedAt: number | null;
  slow?: boolean; onRefresh: () => void; attention?: RemoteStatusAttention;
}

export function RemoteStatsView({stats, busy, error, phoneOnline, macOnline, attention, now, checkedAt, slow = false, onRefresh}: RemoteStatsViewProps) {
  const reach = remoteStatusReachLine(phoneOnline, macOnline, stats !== null, attention);
  const peak = stats ? Math.max(1, ...stats.days.map(d => d.runs)) : 1;
  const time = stats ? statsTimeLine(stats) : '';
  return <section className="workspace-stats" data-testid="remote-stats" aria-busy={busy}>
    <header className="workspace-usage-provider-head">
      <h3>지난 7일 워크룸{stats ? ` ${stats.runs}번` : ''}</h3>
      <span className="workspace-automation-tools">
        <small>{usageCheckedLabel(checkedAt, now)}</small>
        <button type="button" className="workspace-workroom-feed__refresh" aria-label="통계 새로고침" data-testid="remote-stats-refresh"
          disabled={busy || !phoneOnline || !macOnline} onClick={onRefresh}><RefreshCw aria-hidden="true" /></button>
      </span>
    </header>
    {reach && <p className="workspace-usage-status" role="status">{reach}</p>}
    {error && <p className="workspace-usage-status" role="alert">{error}</p>}
    {busy && slow && <p className="workspace-usage-status" role="status">Mac의 답을 기다리는 중입니다 · 이 휴대폰의 다른 요청이 먼저 처리되는 동안은 늦어질 수 있습니다.</p>}
    {stats === null && !error && <p className="workspace-usage-status" role="status">{busy ? '통계를 확인하는 중입니다' : 'Mac에 연결되면 통계를 확인합니다'}</p>}
    {stats !== null && <>
      <ol className="workspace-stats-days" aria-label="날짜별 실행 수">
        {stats.days.map(day => <li key={day.day} data-testid={`remote-stats-day-${day.day}`}>
          <span className="workspace-stats-count">{day.runs}</span>
          <span className="workspace-stats-bar" aria-hidden="true"><i style={{height: `${Math.round(day.runs / peak * 100)}%`}} /></span>
          <span className="workspace-stats-label">{statsWeekday(day.day)}</span>
        </li>)}
      </ol>
      {stats.runs > 0 ? <ul className="workspace-stats-agents" aria-label="AI별 실행 수">
        {STATS_AGENTS.filter(agent => stats.agents[agent] > 0).map(agent => <li key={agent} data-testid={`remote-stats-agent-${agent}`}>
          <strong>{STATS_AGENT_NAMES[agent]}</strong><span>{stats.agents[agent]}번</span></li>)}
      </ul> : <p className="workspace-usage-status" role="status">지난 7일 동안 이 Mac에서 연 워크룸이 없습니다.</p>}
      {stats.running > 0 && <p className="workspace-usage-status">지금 실행 중 {stats.running}개</p>}
      {time && <p className="workspace-usage-status" data-testid="remote-stats-time">{time}</p>}
      {stats.partial && <p className="workspace-usage-status" role="status">기록을 다 읽지 못했습니다 · 숫자는 읽은 만큼입니다.</p>}
      <p className="workspace-usage-status">워크룸 기록에서 센 숫자입니다 · 실행 한 번 = 시작·다시 시작·이어 열기 한 번</p>
    </>}
  </section>;
}

const PAGE_MEMORY: UsageTabMemory<WorkroomStats> = {answers: new Map(), oldHosts: new Set()};
const INITIAL: UsageTabState<WorkroomStats> = {host: '', rows: null, busy: false, error: '', oldMac: false};

export function RemoteStatsTab({available, macOnline, phoneOnline, attention, host, controlId, projectsReceived = true, transport}: {
  available: boolean; macOnline: boolean; phoneOnline: boolean; attention?: RemoteStatusAttention; host: string; controlId: string;
  /** The Mac's project list has come in: an empty `controlId` then means no project, not 「not yet」 (src/RemoteUsageTab.tsx). */
  projectsReceived?: boolean;
  transport: (request: MobileWorkspaceRequest, options?: TerminalSendOptions) => Promise<MobileWorkspaceResult>;
}) {
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const [state, setState] = useState<UsageTabState<WorkroomStats>>(INITIAL);
  const [slow, setSlow] = useState(false);
  const [, setMinute] = useState(0);
  const reader = useRef<ReturnType<typeof createUsageTabReader<WorkroomStats>> | null>(null);
  useEffect(() => {
    const created = createUsageTabReader<WorkroomStats>((id, hostId, oldHosts, pressed) => {
      const send = transportRef.current;
      return readWorkroomStats(request => send(request, pressed ? {pressed: true} : undefined), id, hostId, oldHosts);
    }, setState, {memory: PAGE_MEMORY});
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
  useEffect(() => {
    const timer = setInterval(() => setMinute(minute => minute + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!available || !host) return <section className="workspace-stats" data-testid="remote-stats"><p className="workspace-usage-status" role="status">Mac에 연결되면 통계를 볼 수 있습니다.</p>{!host&&<ConnectMacInWorkroomButton />}</section>;
  const noProject = statusNoProjectNote('통계', {controlId, phoneOnline, macOnline, projectsReceived});
  if (noProject) return <section className="workspace-stats" data-testid="remote-stats">
    <p className="workspace-usage-status" role="status" data-testid="remote-stats-no-project">{noProject}</p></section>;
  if (state.host === host && state.oldMac) return <section className="workspace-stats" data-testid="remote-stats">
    <p className="workspace-usage-status" role="status" data-testid="remote-stats-old-mac">{STATS_OLD_MAC}</p></section>;
  const mine = state.host === host;
  return <RemoteStatsView stats={mine ? state.rows : null} busy={state.busy} error={state.error} phoneOnline={phoneOnline} macOnline={macOnline} attention={attention}
    now={Date.now()} checkedAt={mine ? PAGE_MEMORY.answers.get(host)?.readAt ?? null : null} slow={slow && state.busy} onRefresh={() => void reader.current?.read(true)} />;
}
