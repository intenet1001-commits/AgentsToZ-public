import {readWeeklyAccounts,weeklyAccountFigure,type WeeklyAccountRow} from './weeklyAccountUsage';
import {useEffect, useRef, useState} from 'react';
import {RefreshCw} from 'lucide-react';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {phoneDateTime} from './phoneTime';
import type {TerminalSendOptions} from './remoteControlRelayController';
import {codexWeeklyUsageNoDataState, weeklyBucketNames, weeklyBucketReset, weeklyResetNote, weeklyUsageCheckedAgo, weeklyUsageFigure} from './weeklyUsageDisplay';
import {
  WEEKLY_USAGE_REMOTE_PROVIDERS, readRemoteWeeklyUsage, remoteWeeklyUsageState, weeklyUsageUnsupported,
  type RemoteWeeklyProvider, type RemoteWeeklyUsageRow, type RemoteWeeklyUsageState,
} from './weeklyUsageRemote';

/**
 * 「주간 잔여」 at the end of the phone's Home tab: the selected Mac's weekly allowance per CLI, the same figure as that Mac's
 * dock (the lowest bucket). Read only, through `usage.weekly` (src/weeklyUsageRemote.ts): on mount, when the page comes back
 * into view, when the Mac or its first project changes, when the phone or the Mac comes back, and on 「새로고침」 — never on a
 * polling timer (the `workroom.effort` precedent; the Mac answers from a snapshot anyway). A local one-shot timer only updates
 * the age label when a Codex response without weekly data becomes stale. An older Mac's refusal hides the card for
 * that Mac for the rest of this page. Strings stay here, not in src/i18n.ts, like the rest of the Home section.
 */
const NAMES: Record<RemoteWeeklyProvider, string> = {claude: 'Claude', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Bot'};
export const WEEKLY_USAGE_CONNECT_HINT = 'Mac 호출창 → 열린 세션에서 「사용량 연결」';
export const WEEKLY_USAGE_ACCOUNT_NOTE = '이 Mac의 CLI 계정 기준 · 열린 세션과 다를 수 있음';
/** The note once Grok Bot's row is on the card: its figure is that app's account on the Mac, not a CLI's (the dock's 「최근 CLI·앱 기준」). */
export const WEEKLY_USAGE_ACCOUNT_NOTE_WITH_APP = '이 Mac의 CLI·앱 계정 기준 · 열린 세션과 다를 수 있음';
/**
 * Grok Bot's line (2026-11-14): its figure is the last one the Grok Bot app read on that Mac (src/grokBotWeeklyUsage.ts), so it
 * changes only when Grok Bot reads its usage again, and there is nothing to connect from here.
 */
export const WEEKLY_USAGE_GROK_SOURCE = 'Grok Bot 앱 기준';
export const WEEKLY_USAGE_GROK_UNKNOWN = 'Mac의 Grok Bot이 사용량을 읽으면 표시됩니다';
/** An automatic read (mount, return, reconnect) within this long of the last answer for that Mac is skipped; 「새로고침」 is not. */
export const WEEKLY_USAGE_AUTO_READ_GAP_MS = 10_000;
/**
 * What 「새로고침」 did. The phone always asks the Mac, but the Mac answers from its snapshot and re-reads only when that is 30 s
 * old (src/weeklyUsageRemoteHost.ts), and a Claude/Antigravity figure changes only when that CLI reports through its status
 * line. Each manual refresh says whether anything new came back and the footer shows when the Mac checked.
 */
export const WEEKLY_USAGE_REFRESHED_NEW = '새로고침했습니다 · Mac이 새로 확인한 값입니다.';
export const WEEKLY_USAGE_REFRESHED_SAME = '새로고침했지만 값이 그대로입니다 · Mac은 30초 안의 새로고침이나 새 확인이 늦을 때 직전 값을 보내고, Claude·Antigravity 값은 그 CLI를 쓸 때 바뀝니다.';
/** Past this long without an answer the card says it is still waiting, and why it can be slow. */
export const WEEKLY_USAGE_SLOW_MS = 8_000;
export const WEEKLY_USAGE_SLOW = 'Mac의 답을 기다리는 중입니다 · 이 휴대폰의 다른 요청이 먼저 처리되는 동안은 늦어질 수 있습니다.';

/** Whether an answer carries anything the last one for that Mac did not: a later check time, or other figures. */
export function weeklyUsageAnswerAdvanced(previous: readonly RemoteWeeklyUsageRow[] | undefined, next: readonly RemoteWeeklyUsageRow[]): boolean {
  if (!previous || previous.length !== next.length) return true;
  return next.some(row => {
    const before = previous.find(candidate => candidate.provider === row.provider);
    if (!before) return true;
    const at = Date.parse(row.checkedAt ?? ''), was = Date.parse(before.checkedAt ?? '');
    if (Number.isFinite(at) && (!Number.isFinite(was) || at > was)) return true;
    return JSON.stringify([row.buckets, row.source, row.connected]) !== JSON.stringify([before.buckets, before.source, before.connected]);
  });
}

function latestWeeklyCheck(rows: readonly RemoteWeeklyUsageRow[] | null): number | null {
  let latest: number | null = null;
  for (const row of rows ?? []) {
    const at = Date.parse(row.checkedAt ?? '');
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

export function remoteWeeklyUsageAgo(checkedAt: string | null, now: number): string {
  return weeklyUsageCheckedAgo(checkedAt, now);
}

export interface WeeklyUsageCardLine {provider: RemoteWeeklyProvider; name: string; state: RemoteWeeklyUsageState; figure: string; detail: string; low: boolean; remaining?: number}
/**
 * One line per CLI, always in claude/codex/agy order: a figure, or why there is none and what would give one. Grok Bot comes
 * last and only when the Mac sent its row (a Mac with Grok Bot, answering a phone that asked for it) — like the Mac dock.
 */
export function weeklyUsageCardLines(rows: readonly RemoteWeeklyUsageRow[], now: number): WeeklyUsageCardLine[] {
  const providers: readonly RemoteWeeklyProvider[] = rows.some(r => r.provider === 'grok') ? [...WEEKLY_USAGE_REMOTE_PROVIDERS, 'grok'] : WEEKLY_USAGE_REMOTE_PROVIDERS;
  return providers.map(provider => {
    const row = rows.find(r => r.provider === provider), name = NAMES[provider];
    if (!row) return {provider, name, state: 'unavailable', figure: '확인 안 됨', detail: '', low: false};
    const state = remoteWeeklyUsageState(row, now);
    if (provider === 'grok') return grokLine(row, state, now);
    if (state === 'ready' || state === 'stale') {
      // The same figure as the Mac dock: a bucket past its reset is counted, never the figure.
      const figure = weeklyUsageFigure(row.buckets, now), lowest = figure.lowest;
      const when = state === 'stale' ? `이전 값 · ${remoteWeeklyUsageAgo(row.checkedAt, now)}${weeklyResetNote(figure)}`
        : lowest?.resetsAt != null ? `${phoneDateTime(lowest.resetsAt * 1000, now)} 초기화` : '초기화 시각 미제공';
      if (!lowest) return {provider, name, state, figure: '초기화됨', detail: when, low: false};
      const names = weeklyBucketNames(row.buckets, resetsAt => phoneDateTime(resetsAt * 1000, now));
      const several = row.buckets.length > 1;
      const list = row.buckets.map((b, i) => `${names[i]} ${weeklyBucketReset(b, now) ? '초기화됨' : `${b.remainingPercent}%`}`).join(' · ');
      const detail = [...(several ? [list] : []), when].join(' · ');
      return {provider, name, state, figure: `${figure.holding > 1 ? '최소 ' : ''}${lowest.remainingPercent}% 남음`, detail, low: lowest.remainingPercent < 15, remaining: lowest.remainingPercent};
    }
    const noDataState = codexWeeklyUsageNoDataState(row, now);
    if (noDataState) return {provider, name, state: noDataState === 'stale' ? 'stale' : state, figure: '주간 자료 없음', detail: `Codex 응답에 주간 자료가 없습니다 · ${noDataState === 'stale' ? '이전 확인 · ' : ''}${remoteWeeklyUsageAgo(row.checkedAt, now)} 확인`, low: false};
    // A Codex read failure is separate from a live response with no weekly data.
    if (provider === 'codex') return {provider, name, state: 'unavailable', figure: '확인 안 됨', detail: 'Mac의 Codex 로그인·네트워크를 확인하세요', low: false};
    if (!row.connected) return {provider, name, state, figure: '연결 안 됨', detail: WEEKLY_USAGE_CONNECT_HINT, low: false};
    if (state === 'waiting') return {provider, name, state, figure: '활동 대기', detail: '연결됨 · 다음 CLI 활동부터 표시됩니다', low: false};
    return {provider, name, state, figure: '주간 자료 없음', detail: 'CLI 상태줄에 주간 한도가 아직 없습니다', low: false};
  });
}

/** Grok Bot's line: the CLI figure rules, its own source, and no 「사용량 연결」 — Grok Bot reads its usage itself. */
function grokLine(row: RemoteWeeklyUsageRow, state: RemoteWeeklyUsageState, now: number): WeeklyUsageCardLine {
  const base = {provider: 'grok' as const, name: NAMES.grok, state};
  if (state !== 'ready' && state !== 'stale') return {...base, state: 'unavailable', figure: '확인 안 됨', detail: `${WEEKLY_USAGE_GROK_SOURCE} · ${WEEKLY_USAGE_GROK_UNKNOWN}`, low: false};
  const figure = weeklyUsageFigure(row.buckets, now), lowest = figure.lowest;
  const when = state === 'stale' ? `이전 값 · ${remoteWeeklyUsageAgo(row.checkedAt, now)}${figure.reset ? ' · Grok Bot이 다시 읽을 때 갱신' : ''}`
    : lowest?.resetsAt != null ? `${phoneDateTime(lowest.resetsAt * 1000, now)} 초기화` : '초기화 시각 미제공';
  if (!lowest) return {...base, figure: '초기화됨', detail: `${when} · ${WEEKLY_USAGE_GROK_SOURCE}`, low: false};
  return {...base, figure: `${lowest.remainingPercent}% 남음`, detail: `${when} · ${WEEKLY_USAGE_GROK_SOURCE}`, low: lowest.remainingPercent < 15, remaining: lowest.remainingPercent};
}

/** One row of the card: a CLI's line, or one registered account's own figure. `quiet` rows have no figure to show. */
export interface WeeklyUsageCardRow extends WeeklyUsageCardLine {key: string; quiet: boolean}
const ACCOUNT_FIGURE_OLD_MS = 15 * 60_000;
const lineHasFigure = (line: WeeklyUsageCardLine) => line.remaining !== undefined || line.figure === '초기화됨';

function accountCardRow(account: WeeklyAccountRow, index: number, now: number): WeeklyUsageCardRow {
  const provider = account.provider as RemoteWeeklyProvider;
  const base = {key: `account:${index}`, provider, name: `${NAMES[provider]} · ${account.label}`};
  const mac = account.macDefault ? ['Mac 기본'] : [];
  if (account.state !== 'ready') return {...base, state: 'unavailable', figure: weeklyAccountFigure(account, now), detail: mac.join(''), low: false, quiet: true};
  const old = now - account.at! > ACCOUNT_FIGURE_OLD_MS, over = account.reset !== null && account.reset * 1000 <= now;
  const when = old ? `이전 값 · ${remoteWeeklyUsageAgo(new Date(account.at!).toISOString(), now)}`
    : !over && account.reset !== null ? `${phoneDateTime(account.reset * 1000, now)} 초기화` : `${phoneDateTime(account.at!, now)} 확인`;
  const detail = [...mac, when].join(' · ');
  if (over) return {...base, state: old ? 'stale' : 'ready', figure: '초기화됨', detail, low: false, quiet: false};
  return {...base, state: old ? 'stale' : 'ready', figure: `${account.remaining}% 남음`, detail, low: account.remaining! < 15, remaining: account.remaining!, quiet: false};
}

/**
 * The card's rows, CLI by CLI in claude/codex/agy/grok order, every row in one shape (name, 「N% 남음」, bar, one small line).
 * An account's own figure stands for its CLI. Where no account has one, the Mac's CLI line is shown instead: on the iPhone
 * (2026-11-24) Claude had no number at all, because its one account had no figure of its own and the CLI line the Mac
 * dock shows was hidden. An account with nothing to add to that line (the only one, or one the Mac cannot read) is left out.
 */
export function weeklyUsageCardRows(rows: readonly RemoteWeeklyUsageRow[] | null, accounts: readonly WeeklyAccountRow[] | null | undefined, now: number): WeeklyUsageCardRow[] {
  const lines = rows?.length ? weeklyUsageCardLines(rows, now) : [], out: WeeklyUsageCardRow[] = [];
  const listed = (accounts ?? []).map((account, index) => ({account, index}));
  for (const provider of [...WEEKLY_USAGE_REMOTE_PROVIDERS, 'grok'] as const) {
    const line = lines.find(candidate => candidate.provider === provider), own = listed.filter(entry => entry.account.provider === provider);
    const sent = !!rows?.some(row => row.provider === provider);
    const ready = own.some(entry => entry.account.state === 'ready');
    const showLine = !!line && (!own.length || !ready && (lineHasFigure(line) || sent && own.every(entry => entry.account.state === 'unsupported')));
    if (line && showLine) out.push({...line, key: `cli:${provider}`, quiet: !lineHasFigure(line)});
    for (const {account, index} of own) {
      if (account.state !== 'ready' && showLine && (account.state === 'unsupported' || provider !== 'agy' && own.length === 1)) continue;
      out.push(accountCardRow(account, index, now));
    }
  }
  return out;
}

export interface RemoteWeeklyUsageViewProps {
  hostName: string;
  /** null: nothing answered for this Mac yet; []: the Mac has not finished its first read. */
  rows: readonly RemoteWeeklyUsageRow[] | null;
  accounts?:readonly WeeklyAccountRow[]|null;
  readAt: number | null; busy: boolean; error: string;
  phoneOnline: boolean; macOnline: boolean; now: number;
  /** The outcome of the last 「새로고침」, until the next read starts. */
  refreshed?: RemoteWeeklyUsageRefreshed;
  /** A read has been waiting longer than `WEEKLY_USAGE_SLOW_MS`. */
  slow?: boolean;
  onRefresh(): void;
}

/** Presentation only. What is shown while offline is the last answer, said as such — never as current. */
export function RemoteWeeklyUsageView({hostName, rows, accounts, readAt, busy, error, phoneOnline, macOnline, now, refreshed = null, slow = false, onRefresh}: RemoteWeeklyUsageViewProps) {
  const reach = !phoneOnline ? 'phone' : !macOnline ? 'mac' : null;
  const received = readAt !== null ? phoneDateTime(readAt, now) : '';
  const latestCheck = latestWeeklyCheck(rows);
  const checked = latestCheck !== null ? phoneDateTime(latestCheck, now) : '';
  const reachLine = reach === 'phone' ? '휴대폰이 오프라인입니다' : reach === 'mac' ? 'Mac이 응답하지 않습니다' : '';
  const cardRows = weeklyUsageCardRows(rows, accounts, now);
  return <div className="workspace-weekly" data-testid="remote-weekly-usage" role="group" aria-label="주간 잔여 사용량">
    <div className="workspace-weekly-head">
      <h3>주간 잔여 <span>· {hostName || '연결한 Mac'}</span></h3>
      <button type="button" className="workspace-weekly-refresh" data-testid="remote-weekly-usage-refresh" aria-label="주간 잔여 새로고침" title="주간 잔여 새로고침"
        disabled={busy || !!reach} onClick={onRefresh}><RefreshCw aria-hidden="true"/></button>
    </div>
    {reach && <p className="workspace-weekly-reach" role="status" data-testid="remote-weekly-usage-offline">
      {rows?.length ? `${reachLine} · 아래는 ${received}에 받은 값입니다.` : `${reachLine} · 주간 잔여를 확인하지 못했습니다.`}</p>}
    {cardRows.length ? <ul className="workspace-weekly-rows" aria-label="CLI·계정별 주간 잔여">{cardRows.map(line =>
      <li key={line.key} className="workspace-weekly-row" data-provider={line.provider} data-state={line.state} data-low={line.low ? 'true' : undefined} data-quiet={line.quiet ? 'true' : undefined}>
        <strong>{line.name}</strong><span className="workspace-weekly-figure">{line.figure}</span>
        {line.remaining !== undefined && <progress className="workspace-weekly-progress" max={100} value={line.remaining} aria-label={`${line.name} 주간 잔여${line.state === 'stale' ? ' 이전 값' : ''}`} />}
        {line.detail && <small>{line.detail}</small>}
      </li>)}</ul> : null}
    {rows === null ? (!reach && !error && <p className="workspace-weekly-empty" role="status">Mac에서 주간 잔여를 확인하는 중입니다…</p>)
      : !rows.length && !accounts?.length ? <p className="workspace-weekly-empty" role="status" data-testid="remote-weekly-usage-pending">Mac이 아직 사용량을 읽는 중입니다. 잠시 후 새로고침하세요.</p> : null}
    {error && <p className="workspace-weekly-error" role="status" data-testid="remote-weekly-usage-error">{error}</p>}
    {!reach && busy && slow && <p className="workspace-weekly-refreshed" role="status" data-testid="remote-weekly-usage-slow">{WEEKLY_USAGE_SLOW}</p>}
    {!reach && !busy && !error && refreshed && <p className="workspace-weekly-refreshed" role="status" data-testid="remote-weekly-usage-refreshed" data-refreshed={refreshed}>
      {refreshed === 'new' ? WEEKLY_USAGE_REFRESHED_NEW : WEEKLY_USAGE_REFRESHED_SAME}</p>}
    <p className="workspace-weekly-note">{rows?.some(row => row.provider === 'grok') ? WEEKLY_USAGE_ACCOUNT_NOTE_WITH_APP : WEEKLY_USAGE_ACCOUNT_NOTE}{checked && !reach ? ` · ${checked} 확인` : ''}</p>
  </div>;
}

/** 'new': the Mac sent something newer; 'same': it sent what this page already had; null: no manual refresh to report. */
export type RemoteWeeklyUsageRefreshed = 'new' | 'same' | null;
export interface RemoteWeeklyUsageCardState {host: string; rows: RemoteWeeklyUsageRow[] | null; accounts?:WeeklyAccountRow[]|null; readAt: number | null; busy: boolean; error: string; unsupported: boolean; refreshed: RemoteWeeklyUsageRefreshed}
export const REMOTE_WEEKLY_USAGE_INITIAL: RemoteWeeklyUsageCardState = {host: '', rows: null, readAt: null, busy: false, error: '', unsupported: false, refreshed: null};
/** What this page remembers per Mac: the last answer (shown again while a new one is read) and which Macs refused. */
export interface RemoteWeeklyUsageMemory {answers: Map<string, {rows: RemoteWeeklyUsageRow[]; accounts?:WeeklyAccountRow[]|null; readAt: number}>; refused: Set<string>}
const PAGE_MEMORY: RemoteWeeklyUsageMemory = {answers: new Map(), refused: new Set()};
const readable = (error: unknown) => error instanceof Error && /[가-힣]/.test(error.message) ? error.message : '주간 잔여를 확인하지 못했습니다.';

/**
 * The reader behind the card, without React: one read at a time (a read asked meanwhile runs once after it, and an automatic
 * one for the Mac just answered is dropped), answers kept per Mac, an answer for a Mac the card has left only remembered.
 * A failure keeps what is shown; only an older Mac's refusal is final for that Mac.
 */
export function createRemoteWeeklyUsageReader(request: (controlId: string, pressed: boolean) => Promise<RemoteWeeklyUsageRow[]>, publish: (state: RemoteWeeklyUsageCardState) => void,
  options: {memory?: RemoteWeeklyUsageMemory; now?: () => number; accounts?:(targetId:string,host:string,pressed:boolean)=>Promise<WeeklyAccountRow[]|null>} = {}) {
  const memory = options.memory ?? PAGE_MEMORY, now = options.now ?? Date.now;
  let state: RemoteWeeklyUsageCardState = {...REMOTE_WEEKLY_USAGE_INITIAL};
  let target: {host: string; controlId: string} | null = null, inFlight = false, queued: {host: string; manual: boolean} | null = null, disposed = false;
  const emit = (next: Partial<RemoteWeeklyUsageCardState>) => { if (disposed) return; state = {...state, ...next}; publish(state); };
  const remembered = (host: string): Partial<RemoteWeeklyUsageCardState> => {
    const answer = memory.answers.get(host);
    return {host, rows: answer?.rows ?? null, accounts:answer?.accounts??null, readAt: answer?.readAt ?? null, unsupported: memory.refused.has(host), refreshed: null};
  };
  const read = async (manual = false): Promise<void> => {
    if (disposed || !target || memory.refused.has(target.host)) return;
    if (inFlight) { queued = {host: target.host, manual: manual || queued?.host === target.host && queued.manual}; return; }
    const asked = target, last = memory.answers.get(asked.host);
    if (!manual && last && now() - last.readAt < WEEKLY_USAGE_AUTO_READ_GAP_MS) return;
    inFlight = true;
    emit({busy: true, error: '', refreshed: null});
    try {
      const rows = await request(asked.controlId, manual);
      // With no earlier answer for this Mac on this page there is nothing to compare: the new 「확인」 time is the outcome, and
      // 「Mac이 새로 확인한 값」 would claim a fresh read the phone cannot tell from an old snapshot (shown as 「이전 값」).
      const before = memory.answers.get(asked.host)?.rows;
      let accounts:WeeklyAccountRow[]|null=null,accountError='';
      if(options.accounts && !disposed && target===asked){
        try{accounts=await options.accounts(asked.controlId,asked.host,manual);}
        catch{accountError='계정별 주간 잔여를 확인하지 못했습니다. 새로고침으로 다시 확인하세요.';}
      }
      const refreshed: RemoteWeeklyUsageRefreshed = manual && before ? weeklyUsageAnswerAdvanced(before, rows)||JSON.stringify(last?.accounts??null)!==JSON.stringify(accounts) ? 'new' : 'same' : null;
      memory.answers.set(asked.host, {rows,accounts,readAt:now()});
      if (target?.host === asked.host) emit({...remembered(asked.host), error:accountError, refreshed});
    } catch (error) {
      if (weeklyUsageUnsupported(error)) {
        memory.refused.add(asked.host); memory.answers.delete(asked.host);
        if (target?.host === asked.host) emit({...remembered(asked.host), error: ''});
      } else if (target?.host === asked.host) emit({error: readable(error)});
    } finally {
      inFlight = false;
      emit({busy: false});
      const next = queued; queued = null;
      if (!disposed && next && target?.host === next.host && (next.manual || next.host !== asked.host)) await read(next.manual);
    }
  };
  return {
    state: () => state,
    dispose() { disposed = true; queued = null; target = null; },
    /** The Mac to read, and the project (any one this phone was shown there) the read is carried by. */
    point(next: {host: string; controlId: string} | null) {
      if (disposed || target?.host === next?.host && target?.controlId === next?.controlId) return;
      target = next;
      emit(next ? {...remembered(next.host), error: ''} : {...REMOTE_WEEKLY_USAGE_INITIAL, busy: inFlight});
    },
    read,
  };
}

/** Whether the card can be drawn at all: the workspace feature, a host, and a project to ask through (without one the reader points
 * nowhere and the card stays empty). Shared with Home's summary so the two cannot disagree (HT-04 review). A Mac that refuses the
 * weekly read is learned only by asking, so that case is not covered here. */
export function remoteWeeklyUsageCardMayShow({available, host, controlId}: {available: boolean; host: string; controlId: string}): boolean {
  return available && !!host && !!controlId;
}

/** Home's 「더 보기」 summary (TestFlight 3921 HT-04): names 주간 잔여 only when the card can be drawn; otherwise the fold holds just
 * the prompt chips. The chips come from the member's account, so without a confirmed sign-in (`prompts` false) the fold holds
 * a line saying so in their place and the summary does not promise them (build 4048 audit, D15). */
export function remoteHomeMoreSummary(card: {available: boolean; host: string; controlId: string}, prompts = true): string {
  const weekly = remoteWeeklyUsageCardMayShow(card);
  if (!prompts) return weekly ? '이 Mac의 주간 잔여' : '자주 쓰는 프롬프트 · 로그인 필요';
  return weekly ? '이 Mac의 주간 잔여 · 자주 쓰는 프롬프트' : '자주 쓰는 프롬프트';
}

export function RemoteWeeklyUsageCard({available, macOnline, phoneOnline, host, hostName, controlId, transport, showUnsupported = false, hold = false}: {
  /** The Mac answers workspace requests at all (`workspace-v1`). */
  available: boolean;
  macOnline: boolean; phoneOnline: boolean;
  /** The selected Mac's relay host id; '' when none. */
  host: string; hostName: string;
  /** The first project shown for that Mac — a string, never the projects array (it is a new array every status poll). */
  controlId: string;
  /** A cold open's first reads come first (src/remoteColdStart.ts step 5): the card reads once this is false. */
  hold?: boolean;
  transport: (request: MobileWorkspaceRequest, options?: TerminalSendOptions) => Promise<MobileWorkspaceResult>;
  showUnsupported?: boolean;
}) {
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const [state, setState] = useState<RemoteWeeklyUsageCardState>(REMOTE_WEEKLY_USAGE_INITIAL);
  const [, setAgeRevision] = useState(0);
  const [slow, setSlow] = useState(false);
  const reader = useRef<ReturnType<typeof createRemoteWeeklyUsageReader> | null>(null);
  useEffect(() => {
    const oldHosts=new Set<string>();
    const created = createRemoteWeeklyUsageReader((id, pressed) => {
      // Bind both the extended request and its possible fallback to the selected connection.
      const send = transportRef.current;
      return readRemoteWeeklyUsage(request => send(request, pressed ? {pressed: true} : undefined), id);
    }, setState,{accounts:(id,host,pressed)=>{
      const send=transportRef.current;
      return readWeeklyAccounts(request=>send(request,pressed?{pressed:true}:undefined),id,host,oldHosts);
    }});
    reader.current = created;
    return () => { created.dispose(); if (reader.current === created) reader.current = null; };
  }, []);
  useEffect(() => { reader.current?.point(host && controlId ? {host, controlId} : null); }, [host, controlId]);
  const ready = available && macOnline && phoneOnline && !!host && !!controlId && !hold;
  useEffect(() => { if (ready) void reader.current?.read(); }, [ready, host, controlId]);
  useEffect(() => {
    const codex = state.rows?.find(row => row.provider === 'codex');
    const now = Date.now();
    if (!codex || codexWeeklyUsageNoDataState(codex, now) !== 'current') return;
    const delay = Date.parse(codex.checkedAt!) + 15 * 60_000 + 1 - now;
    const timer = setTimeout(() => setAgeRevision(revision => revision + 1), delay);
    return () => clearTimeout(timer);
  }, [state.rows, state.host]);
  // One one-shot timer per read: past WEEKLY_USAGE_SLOW_MS the card says it is still waiting (QA 2026-11-10: over 20 s).
  useEffect(() => {
    setSlow(false);
    if (!state.busy) return;
    const timer = setTimeout(() => setSlow(true), WEEKLY_USAGE_SLOW_MS);
    return () => clearTimeout(timer);
  }, [state.busy]);
  useEffect(() => {
    if (!ready) return;
    const back = () => { if (document.visibilityState === 'visible') void reader.current?.read(); };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [ready]);
  if (!remoteWeeklyUsageCardMayShow({available, host, controlId}) || state.host !== host) return null;
  if (state.unsupported) return showUnsupported ? <p role="status">이 Mac은 주간 잔여 조회를 지원하지 않습니다.</p> : null;
  return <RemoteWeeklyUsageView hostName={hostName} rows={state.rows} accounts={state.accounts} readAt={state.readAt} busy={state.busy} error={state.error}
    phoneOnline={phoneOnline} macOnline={macOnline} now={Date.now()} refreshed={state.refreshed} slow={slow && state.busy} onRefresh={() => void reader.current?.read(true)}/>;
}
