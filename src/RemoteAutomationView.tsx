import {remoteStatusReachLine, type RemoteStatusAttention} from './remoteConnectionState';
import {ConnectMacInWorkroomButton} from './RemoteConnectMacAction';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {RefreshCw} from 'lucide-react';
import {automationCadence, automationPausable, HALL_REPORT_CADENCE, HALL_REPORT_CUSTOM_REVISION, pauseAutomation, readAutomationList, type AutomationList, type AutomationRow} from './automationList';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {phoneDateTime} from './phoneTime';
import type {TerminalSendOptions} from './remoteControlRelayController';
import {createUsageTabReader, statusNoProjectNote, usageCheckedLabel, type UsageTabMemory, type UsageTabState} from './RemoteUsageTab';
import {RemoteWorkroomScheduleManager,type RemoteScheduleMutationJournal} from './RemoteWorkroomScheduleManager';
import type {AiTerminalSummary} from './aiTerminalProtocol';

/**
 * 「현황 → 자동화」 (PLAN §11 M3, after Orca mobile's 자동화 screen): what the selected Mac runs by itself — workroom schedules,
 * 아젠투지봇 routines and the 전체방 six-hour hall report — each with its cadence, next run and state.
 * The summary uses `automation.list`; the paired device's Workroom schedules have their own management surface.
 */
export const AUTOMATION_KIND_LABEL: Record<AutomationRow['kind'], string> = {workroom: '워크룸 예약', bot: '아젠투지봇 루틴', hall: '전체방'};
export const AUTOMATION_STATE_LABEL: Record<AutomationRow['state'], string> = {active: '켜짐', paused: '일시 중지됨', 'needs-human': '확인 필요'};
export const AUTOMATION_OLD_MAC = 'Mac 앱을 업데이트하면 이 Mac이 스스로 하는 일(워크룸 예약·아젠투지봇 루틴·정기 업무보고)이 여기에 보입니다.';
export const AUTOMATION_NOTE = '여기서는 일시 중지만 · 다시 켜기는 Mac의 워크룸·아젠투지봇 화면에서(AI 작업이 다시 시작되므로)';
export const AUTOMATION_PAUSE_UNKNOWN = '일시 중지 결과를 확인하지 못했습니다 · 다시 보내지 않고 목록을 새로 읽었습니다.';
const AGENT_NAMES: Record<string, string> = {claude: 'Claude', codex: 'Codex', hermes: 'Hermes', agy: 'Antigravity'};

/** 「6시간마다 · Claude」, 「매일 06·12·18·24시 · 전체방」 — Orca's second line. */
export function automationLine(row: AutomationRow): string {
  let cadence = automationCadence(row.everyMinutes);
  if (row.kind === 'hall') cadence = row.revision === HALL_REPORT_CUSTOM_REVISION ? '지정 시각' : HALL_REPORT_CADENCE;
  // Existing hosts encode a zero interval as one minute. Repeating workroom schedules start at five minutes.
  else if (row.maxRuns === 1 || (row.kind === 'workroom' && row.everyMinutes === 1)) cadence = '한 번 실행';
  const who = row.kind === 'workroom' ? (row.agent ? AGENT_NAMES[row.agent] ?? row.agent : '워크룸') : AUTOMATION_KIND_LABEL[row.kind];
  return `${cadence} · ${who}`;
}

/** 「다음 11월 29일 18:00 · 3/10회」; nothing for a row with no next run and no count. */
export function automationNext(row: AutomationRow, now: number): string {
  const parts: string[] = [];
  if (row.nextAt !== null) parts.push(`다음 ${phoneDateTime(row.nextAt, now)}`);
  if (row.maxRuns !== null) parts.push(`${row.runs}/${row.maxRuns}회`);
  return parts.join(' · ');
}

export interface RemoteAutomationViewProps {
  list: AutomationList | null; busy: boolean; error: string; phoneOnline: boolean; macOnline: boolean; now: number; checkedAt: number | null;
  slow?: boolean; onRefresh: () => void; attention?: RemoteStatusAttention;
  /** 「일시 중지」 on a running workroom schedule or bot routine; absent while offline. `pausing` is the row being paused. */
  onPause?: (row: AutomationRow) => void; pausing?: string | null; notice?: string; workroomManagement?: ReactNode;
}

export function RemoteAutomationView({list, busy, error, phoneOnline, macOnline, attention, now, checkedAt, slow = false, onRefresh, onPause, pausing = null, notice = '', workroomManagement}: RemoteAutomationViewProps) {
  const reach = remoteStatusReachLine(phoneOnline, macOnline, list !== null, attention);
  return <section className="workspace-automation" data-testid="remote-automation" aria-busy={busy}>
    <header className="workspace-usage-provider-head">
      <h3>예약됨 {list ? list.rows.length : ''}</h3>
      <span className="workspace-automation-tools">
        <small>{usageCheckedLabel(checkedAt, now)}</small>
        <button type="button" className="workspace-workroom-feed__refresh" aria-label="자동화 새로고침" data-testid="remote-automation-refresh"
          disabled={busy || !phoneOnline || !macOnline} onClick={onRefresh}><RefreshCw aria-hidden="true" /></button>
      </span>
    </header>
    {reach && <p className="workspace-usage-status" role="status">{reach}</p>}
    {error && <p className="workspace-usage-status" role="alert">{error}</p>}
    {notice && <p className="workspace-usage-status" role="status" data-testid="remote-automation-notice">{notice}</p>}
    {workroomManagement}
    <p className="workspace-usage-status">{workroomManagement ? '아젠투지봇 루틴을 다시 켜려면 Mac에서 설정하세요.' : AUTOMATION_NOTE}</p>
    {busy && slow && <p className="workspace-usage-status" role="status">Mac의 답을 기다리는 중입니다 · 이 휴대폰의 다른 요청이 먼저 처리되는 동안은 늦어질 수 있습니다.</p>}
    {list === null && !error && <p className="workspace-usage-status" role="status">{busy ? '자동화를 확인하는 중입니다' : 'Mac에 연결되면 자동화를 확인합니다'}</p>}
    {list !== null && !list.rows.length && <p className="workspace-usage-status" role="status">이 Mac에 켜 둔 예약이 없습니다.</p>}
    {list !== null && list.rows.length > 0 && <ul className="workspace-automation-list">
      {list.rows.map(row => {
        const next = automationNext(row, now);
        return <li key={`${row.kind}-${row.id}`} className="workspace-automation-row" data-state={row.state} data-kind={row.kind} data-testid={`remote-automation-${row.kind}-${row.id}`}>
          <div className="workspace-automation-main">
            <strong>{row.title}</strong>
            <span>{automationLine(row)}</span>
            {next && <span>{next}</span>}
            {row.note && <small>{row.note}</small>}
          </div>
          <span className="workspace-automation-side">
            <span className="workspace-automation-state" data-state={row.state}>{AUTOMATION_STATE_LABEL[row.state]}</span>
            {onPause && automationPausable(row) && <button type="button" className="remote-secondary" data-testid={`remote-automation-pause-${row.id}`}
              disabled={pausing !== null || busy || !phoneOnline || !macOnline} onClick={() => onPause(row)}>{pausing === row.id ? '멈추는 중…' : '일시 중지'}</button>}
          </span>
        </li>;
      })}
    </ul>}
    {list?.partial && <p className="workspace-usage-status" role="status">일부를 읽지 못했거나 다 싣지 못했습니다 · 전부는 Mac에서 보세요.</p>}
    {!!list?.ended && <p className="workspace-usage-status">끝난 예약 {list.ended}개는 Mac에 남아 있습니다.</p>}
  </section>;
}

const PAGE_MEMORY: UsageTabMemory<AutomationList> = {answers: new Map(), oldHosts: new Set()};
const INITIAL: UsageTabState<AutomationList> = {host: '', rows: null, busy: false, error: '', oldMac: false};

export function RemoteAutomationTab({available, macOnline, phoneOnline, attention, host, controlId, projectsReceived = true, transport, projects, loadSessions, scheduleJournal, lockPrompt}: {
  available: boolean; macOnline: boolean; phoneOnline: boolean; attention?: RemoteStatusAttention; host: string; controlId: string;
  projectsReceived?: boolean;
  transport: (request: MobileWorkspaceRequest, options?: TerminalSendOptions) => Promise<MobileWorkspaceResult>;
  projects?: readonly {controlId:string;name:string}[];
  loadSessions?: ()=>Promise<AiTerminalSummary[]>;
  scheduleJournal?:RemoteScheduleMutationJournal;
  /**
   * The selected Mac is locked (Face ID due): the portal's authenticate card for 「워크룸 예약 관리」. While it is given the
   * button answers a tap by showing it in place — it used to be dead, with nothing said (iPhone 13, build 4194) — and the
   * manager takes its place once the Mac answers again, without another tap. Nothing is sent to the Mac before that.
   */
  lockPrompt?: ReactNode;
}) {
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const [state, setState] = useState<UsageTabState<AutomationList>>(INITIAL);
  const [slow, setSlow] = useState(false);
  const [, setMinute] = useState(0);
  const [pausing, setPausing] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [managing, setManaging] = useState(false);
  const reader = useRef<ReturnType<typeof createUsageTabReader<AutomationList>> | null>(null);
  useEffect(() => setNotice(''), [host]);
  useEffect(() => {
    const created = createUsageTabReader<AutomationList>((id, hostId, oldHosts, pressed) => {
      const send = transportRef.current;
      return readAutomationList(request => send(request, pressed ? {pressed: true} : undefined), id, hostId, oldHosts);
    }, setState, {memory: PAGE_MEMORY});
    reader.current = created;
    return () => { created.dispose(); if (reader.current === created) reader.current = null; };
  }, []);
  useEffect(() => { reader.current?.point(host && controlId ? {host, controlId} : null); }, [host, controlId]);
  const ready = available && macOnline && phoneOnline && !!host && !!controlId;
  const lastScheduleProjects=useRef<{host:string;controlId:string;projects:typeof projects}|null>(null);
  useEffect(() => {
    if(ready)lastScheduleProjects.current={host,controlId,projects};
  }, [ready,host,controlId,projects]);
  const last=lastScheduleProjects.current;
  const scheduleProjects=!ready&&last?.host===host&&last.controlId===controlId?last.projects:projects;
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
  if (!available || !host) return <section className="workspace-automation" data-testid="remote-automation"><p className="workspace-usage-status" role="status">Mac에 연결되면 자동화를 볼 수 있습니다.</p>{!host&&<ConnectMacInWorkroomButton />}</section>;
  const noProject = statusNoProjectNote('자동화', {controlId, phoneOnline, macOnline, projectsReceived});
  if (noProject) return <section className="workspace-automation" data-testid="remote-automation">
    <p className="workspace-usage-status" role="status" data-testid="remote-automation-no-project">{noProject}</p>
  </section>;
  if (state.host === host && state.oldMac) return <section className="workspace-automation" data-testid="remote-automation">
    <p className="workspace-usage-status" role="status" data-testid="remote-automation-old-mac">{AUTOMATION_OLD_MAC}</p></section>;
  const mine = state.host === host;
  const workroomManagement = scheduleProjects?.length && loadSessions && scheduleJournal ? <div className="workspace-schedule-entry">
    <button type="button" className="remote-secondary" data-testid="mobile-schedule-open" aria-expanded={managing}
      disabled={!managing&&!ready&&!lockPrompt} onClick={()=>setManaging(value=>!value)}>{managing?'예약 관리 접기':'워크룸 예약 관리'}</button>
    {managing&&!ready&&lockPrompt}
    {managing&&!(!ready&&lockPrompt)&&<RemoteWorkroomScheduleManager online={ready} projects={scheduleProjects} loadSessions={loadSessions} journal={scheduleJournal}
      send={request=>transportRef.current(request,{pressed:true})} onChanged={()=>void reader.current?.read(true)}/>}
  </div> : null;
  return <RemoteAutomationView list={mine ? state.rows : null} busy={state.busy} error={state.error} phoneOnline={phoneOnline} macOnline={macOnline} attention={attention}
    now={Date.now()} checkedAt={mine ? PAGE_MEMORY.answers.get(host)?.readAt ?? null : null} slow={slow && state.busy} onRefresh={() => { setNotice(''); void reader.current?.read(true); }}
    pausing={pausing} notice={notice} workroomManagement={workroomManagement} onPause={ready ? row => {
      // One press, one request: a pause whose answer did not come is not sent again — the list is read instead.
      if (pausing !== null || row.kind === 'hall') return;
      const asked = host;
      setPausing(row.id); setNotice('');
      void pauseAutomation(request => transportRef.current(request, {pressed: true}), controlId, {kind: row.kind, id: row.id, revision: row.revision})
        .then(list => { reader.current?.accept(asked, list); setNotice(`「${row.title}」을 일시 중지했습니다.`); })
        .catch(error => { setNotice(error instanceof Error && /변경되었|바뀌었|찾지 못|찾을 수 없/.test(error.message) ? `${error.message} 목록을 새로 읽었습니다.` : AUTOMATION_PAUSE_UNKNOWN); void reader.current?.read(true); })
        .finally(() => setPausing(null));
    } : undefined} />;
}
