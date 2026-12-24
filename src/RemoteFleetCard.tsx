import {useEffect, useRef, useState} from 'react';
import {ChevronDown, RefreshCw} from 'lucide-react';
import type {AiTerminalRequest, AiTerminalResponse} from './aiTerminalProtocol';
import {commonMemoryUuid} from './commonMemoryCrypto';
import type {MobileWorkspaceRequest, MobileWorkspaceResult} from './mobileWorkspaceProtocol';
import {phoneDateTime} from './phoneTime';
import {createRemoteCommunityDeviceReader,remoteCommunityWorkroomUnavailable,type RemoteCommunityDevice} from './remoteCommunity';
import {
  FLEET_CARD_TITLE, FLEET_COMMUNITY_STATUS_HIDDEN, FLEET_LONG_QUIET, FLEET_NATIVE_LINKS_NOTE,
  FLEET_QUIET_NOT_READ, FLEET_UPDATE_REQUIRED,
} from './remoteControlScreenText';
import {weeklyUsageCardLines} from './RemoteWeeklyUsageCard';
import {communityDeviceLabel,communityDeviceNameKey} from './workroomDeviceLabel';
import {deviceNameKey} from './deviceNameKey';
import {remoteCommunityTell} from './remoteCommunityTwins';
import {checkedLine,staleSuffix} from './readingFreshness';
import {HostGlyphIcon, HostLinkChip} from './RemoteHostGlyph';
import {fleetMacStateBadge, fleetMacStatesText, fleetMacStateTone, type FleetMacStates} from './remoteFleetActivity';
import type {HostGlyph, HostLinkView} from './remoteHostLink';
import {readRemoteWeeklyUsage, weeklyUsageUnsupported, WEEKLY_USAGE_UPDATE_REQUIRED, type RemoteWeeklyUsageRow} from './weeklyUsageRemote';

/**
 * 「연결한 Mac」 on the phone's Home (M2, DESIGN-multi-device-agent-management §7.3): one row per Mac this phone paired
 * with directly — its connection and last stamp (the host chip's own words, read from the status poll that already runs)
 * and one 「열기」 for its 원격 작업, always shown (phone audit 2026-11-08: the list was folded away as 「기기 전체 브리핑」,
 * so Home showed no Macs at all). 「자세히」 adds how many Workroom sessions run there (terminal `list`), the weekly
 * allowance of the other Macs (`usage.weekly`; the selected Mac's is Home's own 「주간 잔여」 card, shown once) and the
 * community's other devices by name and kind only. No protocol change: no new action, no new DTO key, no feature flag.
 *
 * One device, one row (2026-12-12, `fleetRoster`): a community row whose name has the same comparison key as a Mac connected
 * here (src/deviceNameKey.ts — 「아젠투지 2호」 and 「아젠투지2호」) is that Mac seen through the other list, and is not drawn
 * twice. That is the only fold. Two community devices with one name key stay two rows, each warned and told apart. A read
 * shown here says its age once it is five minutes old (src/readingFreshness.ts) — arithmetic on `readAt`, never a read.
 *
 * Reads: only while 「자세히」 is open — once per Mac when it opens (or when a Mac becomes reachable while it is open) and
 * on 「새로 고침」. Never on a timer, never while closed (the relay read budget, docs/claude/remote-relay.md), never of a Mac
 * that has been quiet for 60 s. Both reads change nothing and are background-classified by the relay controller
 * (`isBackgroundTerminalRequest`), so a tap elsewhere goes first. Effects are keyed on host-id strings, never on the
 * `projects` arrays, which are new every status poll (the `list` storm, docs/claude/workroom.md).
 */

/** The folded row's one word: a reachable Mac is 「연결됨」, or 「느림」 when its measured link is slow; any other state keeps
 *  its own words (「응답 없음」, 「오프라인」…). */
export function fleetStateWord(mac: Pick<FleetMac, 'reach' | 'stateLabel' | 'link'>): string {
  if (mac.reach === 'ready') return mac.link?.quality === 'slow' ? '느림' : mac.stateLabel;
  return mac.stateLabel;
}

/** Where a Mac stands, from the status the portal already polls: only 'ready' is asked anything. */
/** 'reauth' — a Screen-registered Mac waiting for this person's Face ID tap: not quiet, and never 「절전·종료 상태」 (2026-12-08). */
export type FleetMacReach = 'ready' | 'quiet' | 'long-quiet' | 'phone-offline' | 'relay-unreachable' | 'not-online' | 'reauth';
/**
 * Each row's reach, from what the portal already keeps: this phone's own network first (it explains any silence), then Face ID
 * due on a Screen-registered Mac (its bridge refuses every read before it leaves the phone, so the frozen last-seen stamp is this
 * phone's — never 「5분 넘게 조용합니다」, review 2026-12-08), then the session state and the Mac's own silence.
 */
export function fleetMacReach(input: {
  phoneOnline: boolean; relayUnreachable: boolean; state: string; reauth: boolean; silent: boolean; silentLong: boolean;
}): FleetMacReach {
  if (!input.phoneOnline) return 'phone-offline';
  if (input.relayUnreachable && input.state === 'online') return 'relay-unreachable';
  if (input.state !== 'closed' && input.reauth) return 'reauth';
  if (input.state !== 'online') return 'not-online';
  return input.silentLong ? 'long-quiet' : input.silent ? 'quiet' : 'ready';
}
export interface FleetMac {
  hostId: string;
  name: string;
  /** The same words and tone as that Mac's host chip (`connectionStateLabel` / `connectionStateTone`). */
  stateLabel: string;
  tone: string;
  /** The last-heard line (`hostLiveness`, or the phone-side line while this phone cannot reach the relay). */
  heard: string;
  reach: FleetMacReach;
  /** `workspace-v1` advertised; null while that Mac's features are not known yet. */
  workspace: boolean | null;
  /** Any project this phone was shown on that Mac — `usage.weekly` rides it. '' when none. */
  controlId: string;
  /** The Mac selected on this phone: its weekly allowance is Home's own card, so the list neither reads nor shows it. */
  selected: boolean;
  /** Its device glyph and measured link (src/remoteHostLink.ts) — page-local, from reads already made. */
  glyph?: HostGlyph;
  link?: HostLinkView;
}
export interface FleetCommunitySource {hostId: string; opsControlId: string}

export type FleetWeeklyState = 'unread' | 'ready' | 'update-required' | 'no-project' | 'error';
export interface FleetMacRead {
  /** Running Workroom sessions; null until a `list` has answered. */
  sessions: number | null;
  sessionsError: string;
  weekly: RemoteWeeklyUsageRow[] | null;
  weeklyState: FleetWeeklyState;
  weeklyError: string;
  readAt: number | null;
  busy: boolean;
}
export interface FleetReaderState {
  macs: Readonly<Record<string, FleetMacRead>>;
  community: RemoteCommunityDevice[] | null;
  /** Whose OPS gave that list: a list from the Mac selected before is not shown for the one selected now. */
  communityHost: string;
  communityError: string;
  communityBusy: boolean;
  /** When this card last read that list itself; null for a list it was only handed (the Workroom tab's, or this phone's cache). */
  communityReadAt: number | null;
}
export const FLEET_READER_INITIAL: FleetReaderState = {macs: {}, community: null, communityHost: '', communityError: '', communityBusy: false, communityReadAt: null};
const EMPTY_READ: FleetMacRead = {sessions: null, sessionsError: '', weekly: null, weeklyState: 'unread', weeklyError: '', readAt: null, busy: false};

export interface FleetReaderDeps {
  /** One request through that Mac's own relay controller. */
  send(hostId: string, request: AiTerminalRequest): Promise<AiTerminalResponse>;
  workspace(hostId: string, request: MobileWorkspaceRequest): Promise<MobileWorkspaceResult>;
  now?: () => number;
}
const readable = (error: unknown, fallback: string) => error instanceof Error && /[가-힣]/.test(error.message) ? error.message : fallback;

/**
 * The reads behind the card, without React. One read per Mac at a time (a second ask for a Mac being read is dropped — the
 * answer on its way is the answer); Macs are read side by side, each through its own controller. A Mac's failure stays on its
 * own row. An older Mac's refusal of `usage.weekly` is final for this page: 「업데이트 필요」, never asked again.
 */
export function createRemoteFleetReader(deps: FleetReaderDeps, publish: (state: FleetReaderState) => void) {
  const now = deps.now ?? Date.now;
  let state: FleetReaderState = {...FLEET_READER_INITIAL};
  let disposed = false;
  const refused = new Set<string>();
  let communityReaderHost='';
  let readCommunityDevices=createRemoteCommunityDeviceReader();
  const emit = (next: Partial<FleetReaderState>) => { if (disposed) return; state = {...state, ...next}; publish(state); };
  const patch = (hostId: string, next: Partial<FleetMacRead>) => emit({macs: {...state.macs, [hostId]: {...(state.macs[hostId] ?? EMPTY_READ), ...next}}});
  const readMac = async (mac: Pick<FleetMac, 'hostId' | 'workspace' | 'controlId'> & {selected?: boolean}): Promise<void> => {
    const {hostId} = mac;
    if (disposed || state.macs[hostId]?.busy) return;
    patch(hostId, {busy: true, sessionsError: '', weeklyError: ''});
    try {
      try {
        const listed = await deps.send(hostId, {operation: 'list', requestId: commonMemoryUuid()});
        patch(hostId, {sessions: (listed.sessions ?? []).filter(session => session.state === 'running').length, sessionsError: ''});
      } catch (error) { patch(hostId, {sessionsError: readable(error, '세션 목록을 확인하지 못했습니다.')}); }
      if (mac.selected) { /* Home's 「주간 잔여」 card reads and shows this one. */ }
      else if (refused.has(hostId) || mac.workspace === false) patch(hostId, {weeklyState: 'update-required', weekly: null});
      else if (mac.workspace === null) patch(hostId, {weeklyState: 'unread'});
      else if (!mac.controlId) patch(hostId, {weeklyState: 'no-project', weekly: null});
      else {
        try {
          const rows = await readRemoteWeeklyUsage(request => deps.workspace(hostId, request), mac.controlId);
          patch(hostId, {weekly: rows, weeklyState: 'ready', weeklyError: ''});
        } catch (error) {
          if (weeklyUsageUnsupported(error)) { refused.add(hostId); patch(hostId, {weekly: null, weeklyState: 'update-required', weeklyError: ''}); }
          // A failure keeps the last answer on the row, said as such by its read time.
          else patch(hostId, {weeklyState: state.macs[hostId]?.weekly ? 'ready' : 'error', weeklyError: readable(error, '주간 잔여를 확인하지 못했습니다.')});
        }
      }
      patch(hostId, {readAt: now()});
    } finally { patch(hostId, {busy: false}); }
  };
  const readCommunity = async (source: FleetCommunitySource): Promise<RemoteCommunityDevice[] | null> => {
    if (disposed || state.communityBusy) return null;
    if (communityReaderHost !== source.hostId) {
      communityReaderHost=source.hostId;
      readCommunityDevices=createRemoteCommunityDeviceReader();
    }
    if (state.communityHost !== source.hostId) emit({community: null, communityHost: source.hostId, communityReadAt: null});
    emit({communityBusy: true, communityError: ''});
    try {
      const result = await readCommunityDevices(options=>deps.workspace(source.hostId,{operation:'workspace',requestId:commonMemoryUuid(),
        targetId:source.opsControlId,workspace:{action:'community.status',...options}}));
      const devices = result.community?.devices ?? [];
      emit({community: devices, communityError: '', communityReadAt: now()});
      return devices;
    } catch (error) {
      // The last list stays; emptying it would say 「nobody」 when the answer is only 「not now」.
      emit({communityError: readable(error, '커뮤니티 기기 목록을 확인하지 못했습니다.')});
      return null;
    } finally { emit({communityBusy: false}); }
  };
  return {
    state: () => state,
    readMac,
    readCommunity,
    /** Seed the community list from what the Workroom tab already read (no request). */
    knownCommunity(hostId: string, devices: RemoteCommunityDevice[]) {
      if (hostId && devices.length && (!state.community || state.communityHost !== hostId) && !state.communityBusy) emit({community: devices, communityHost: hostId, communityError: '', communityReadAt: null});
    },
    dispose() { disposed = true; },
  };
}

/** A community device in the roster, with what the list can say about its name. */
export interface FleetCommunityRow {
  device: RemoteCommunityDevice;
  /** Its name as written, without the endpoint suffix. */
  label: string;
  /** Community devices listed under this name key, this one included. Two or more: warned and told apart, never folded. */
  twins: number;
  /** A Mac connected to this phone has this name key too, and the list cannot say whether this is that Mac. */
  pairedTwin: boolean;
}
export interface FleetRoster {
  others: FleetCommunityRow[];
  /** hostId → the community name drawn as that Mac's row, as written there. */
  folded: Readonly<Record<string, string>>;
  /** hostId → how many Macs connected here share its name key; only for two or more. */
  pairedTwins: Readonly<Record<string, number>>;
}
type FleetPairedName = {name: string; hostId?: string};
/**
 * Who is on the list, counted once (audit 2026-12-12, A-3). A name is not an identity, and the phone is given no identifier
 * that links a Mac it paired with to a community member (the community DTO carries an opaque per-endpoint ref only), so:
 *
 * - **the one fold** — exactly one Mac connected here and exactly one community device share a name key: the same device seen
 *   through two lists. It is drawn once, as the Mac's row (which is the row that can be opened);
 * - **never folded** — two or more community devices under one name key. They are different devices (the Mac lists one row per
 *   device). Both stay, each with `twins` so the card warns and tells them apart; if a connected Mac has that key as well, none
 *   of them is hidden behind it (`pairedTwin`);
 * - two Macs connected here under one name key are two rows already; `pairedTwins` lets the card say so.
 */
export function fleetRoster(devices: readonly RemoteCommunityDevice[], paired: readonly FleetPairedName[]): FleetRoster {
  const pairedByKey = new Map<string, FleetPairedName[]>();
  for (const mac of paired) {
    const key = deviceNameKey(mac.name);
    if (key) pairedByKey.set(key, [...(pairedByKey.get(key) ?? []), mac]);
  }
  // A Mac whose own name holds 「 / 」 is listed with its whole name; the label alone would cut it short.
  const keyOf = (device: RemoteCommunityDevice) => {
    const whole = deviceNameKey(device.name);
    return pairedByKey.has(whole) ? whole : communityDeviceNameKey(device.name);
  };
  const counts = new Map<string, number>();
  for (const device of devices) { const key = keyOf(device); if (key) counts.set(key, (counts.get(key) ?? 0) + 1); }
  const others: FleetCommunityRow[] = [];
  const folded: Record<string, string> = {}, pairedTwins: Record<string, number> = {};
  for (const [, macs] of pairedByKey) if (macs.length > 1) for (const mac of macs) if (mac.hostId) pairedTwins[mac.hostId] = macs.length;
  for (const device of devices) {
    const key = keyOf(device), twins = key ? counts.get(key) ?? 1 : 1, macs = key ? pairedByKey.get(key) ?? [] : [];
    const label = communityDeviceLabel(device.name);
    if (macs.length === 1 && twins === 1) { if (macs[0]!.hostId) folded[macs[0]!.hostId] = pairedByKey.has(deviceNameKey(device.name)) ? device.name.trim() : label; continue; }
    others.push({device, label, twins, pairedTwin: macs.length > 0});
  }
  return {others, folded, pairedTwins};
}
/** The other community devices: not the Mac this phone already shows as its own row (`fleetRoster`). */
export function fleetCommunityOthers(devices: readonly RemoteCommunityDevice[], paired: readonly FleetPairedName[]): RemoteCommunityDevice[] {
  return fleetRoster(devices, paired).others.map(row => row.device);
}

/**
 * The warning under a community device whose name another listed device also has, or null. It says how many, that they are
 * different devices, and what this list has to tell this one apart: its OS when the Mac reported one, and the first four
 * characters of its list mark (the opaque ref — the same device keeps it across refreshes; it names nothing by itself).
 */
export function fleetTwinWarning(row: FleetCommunityRow): string | null {
  if (row.twins < 2 && !row.pairedTwin) return null;
  const tell = remoteCommunityTell(row.device);
  if (row.twins < 2) return `위에 연결한 Mac과 이름이 같습니다. 같은 기기인지 이 목록으로는 알 수 없습니다 — ${tell}`;
  return `이름이 같은 기기가 ${row.twins}대 있습니다. 서로 다른 기기입니다${row.pairedTwin ? '(위에 연결한 Mac과도 이름이 같습니다)' : ''} — ${tell}`;
}
/** Under a connected Mac that shares its name key with another Mac connected here. */
export const fleetPairedTwinWarning = (count: number) => `이름이 같은 Mac이 ${count}대 연결돼 있습니다. 연결 상태를 보고 「열기」로 확인하세요.`;
/** Under 「자세히」, when the community lists this Mac under a differently written name: the fold is by name, so it is said. */
export const fleetFoldedNote = (communityName: string) => `커뮤니티 목록의 「${communityName}」와 같은 이름으로 보고 한 줄로 표시합니다.`;

/**
 * The line under a Mac's facts: when 「자세히」 last read it. Fresh, it is the clock time as before. Five minutes on it leads
 * with its age in the warning tone — an hours-old 「12:26 확인」 read as the present (owner, 2026-12-12).
 */
export function fleetReadAtLine(mac: Pick<FleetMac, 'reach'>, readAt: number, now: number): {text: string; stale: boolean} {
  const checked = checkedLine(readAt, now, at => phoneDateTime(at, now));
  if (mac.reach === 'ready') return checked.stale ? {text: `${checked.text} · 새로 고침하면 다시 읽습니다`, stale: true} : checked;
  return {text: checked.stale ? `마지막 ${checked.text}` : `마지막 확인 ${phoneDateTime(readAt, now)}`, stale: checked.stale};
}
/** Over the community rows: how old the list is. A fresh list this card read itself needs no line. */
export function fleetCommunityListLine(readAt: number | null, now: number): {text: string; stale: boolean} | null {
  if (readAt === null) return {text: '앞서 이 화면에서 받은 목록입니다. 새로 고침하면 다시 읽습니다.', stale: false};
  const checked = checkedLine(readAt, now, at => phoneDateTime(at, now));
  return checked.stale ? {text: `목록 ${checked.text}`, stale: true} : null;
}

/** The 「실행 중 세션」 cell. Nothing is guessed: a Mac not asked says why. */
export function fleetSessionsText(mac: Pick<FleetMac, 'reach'>, read: FleetMacRead | undefined, now?: number): string {
  if (read?.busy && read.sessions === null) return '확인 중…';
  if (read?.sessionsError && read.sessions === null) return read.sessionsError;
  // A count from an old read is not the count now: it carries its age (「2개 실행 중 (42분 전)」).
  if (read?.sessions !== null && read?.sessions !== undefined) return (read.sessions ? `${read.sessions}개 실행 중` : '실행 중인 세션 없음') + (now === undefined ? '' : staleSuffix(read.readAt, now));
  return mac.reach === 'ready' ? '확인 전' : mac.reach === 'quiet' || mac.reach === 'long-quiet' ? FLEET_QUIET_NOT_READ : '연결되면 확인합니다';
}

/** The 「주간 잔여」 cell: the same figure per CLI as the Home 「주간 잔여」 card, on one line. */
export function fleetWeeklyText(mac: Pick<FleetMac, 'reach' | 'workspace'>, read: FleetMacRead | undefined, now: number): string {
  if (read?.weeklyState === 'update-required' || mac.workspace === false) return FLEET_UPDATE_REQUIRED;
  if (read?.weeklyState === 'no-project') return '이 휴대폰에 보인 프로젝트가 없어 확인하지 못했습니다';
  if (read?.weekly) {
    if (!read.weekly.length) return 'Mac이 아직 사용량을 읽는 중입니다';
    return weeklyUsageCardLines(read.weekly, now).map(line => `${line.name} ${line.figure}${line.state === 'stale' ? '(이전 값)' : ''}`).join(' · ');
  }
  if (read?.busy) return '확인 중…';
  if (read?.weeklyState === 'error') return read.weeklyError || '주간 잔여를 확인하지 못했습니다.';
  if (mac.workspace === null && mac.reach === 'ready') return 'Mac이 지원하는 기능을 확인하는 중입니다';
  return mac.reach === 'ready' ? '확인 전' : mac.reach === 'quiet' || mac.reach === 'long-quiet' ? FLEET_QUIET_NOT_READ : '연결되면 확인합니다';
}

const COMMUNITY_KIND: Record<RemoteCommunityDevice['kind'], string> = {ops: 'OPS', project: '프로젝트'};

export interface RemoteFleetCardProps {
  macs: readonly FleetMac[];
  phoneOnline: boolean;
  /** The selected Mac's OPS, through which the community list is asked; null when it has none or is not reachable. */
  community: FleetCommunitySource | null;
  /** What the Workroom tab already read (shown without a request until the card asks itself). */
  knownCommunity: readonly RemoteCommunityDevice[];
  send: FleetReaderDeps['send'];
  workspace: FleetReaderDeps['workspace'];
  /** 「열기」: selects that Mac and opens its 원격 작업 › 워크룸 (its sessions, and closing them with 「세션 종료」). */
  onOpenWorkroom(hostId: string): void;
  onCommunityDevices?(devices: RemoteCommunityDevice[]): void;
  /**
   * Inside the iOS app (bundled portal or the native workroom bridge). Only there can the 「Mac 화면」 sheet the note names be
   * opened; a browser never sees that sentence (phone audit 2026-11-08 — Safari was told to tap a button it does not have).
   */
  inApp?: boolean;
  /**
   * Each Mac's Workroom states (2026-12-07), display only — what the page already read: the other Macs' from
   * 「다른 Mac에서 기다리는 작업」, the selected Mac's from its 「에이전트」 list. The card reads nothing for them.
   */
  states?: Readonly<Record<string, FleetMacStates>>;
  /** The page's existing display clock (`useLinkClock`): ages on this card move with it. Nothing is read on its tick. */
  now?: number;
}

export function RemoteFleetCard({macs, phoneOnline, community, knownCommunity, send, workspace, onOpenWorkroom, onCommunityDevices, states, now: clock, inApp = false}: RemoteFleetCardProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<FleetReaderState>(FLEET_READER_INITIAL);
  const deps = useRef({send, workspace, onCommunityDevices});
  deps.current = {send, workspace, onCommunityDevices};
  const reader = useRef<ReturnType<typeof createRemoteFleetReader> | null>(null);
  useEffect(() => {
    const created = createRemoteFleetReader({send: (h, r) => deps.current.send(h, r), workspace: (h, r) => deps.current.workspace(h, r)}, setState);
    reader.current = created;
    return () => { created.dispose(); if (reader.current === created) reader.current = null; };
  }, []);
  // What was asked during this opening, by the target's own key: a Mac that becomes reachable (or whose features become
  // known) while the card is open is asked once; one already asked is not asked again until 「새로 고침」.
  const asked = useRef(new Set<string>());
  const communityAsked = useRef('');
  const ready = macs.filter(mac => mac.reach === 'ready');
  const macKey = (mac: FleetMac) => `${mac.hostId}|${mac.workspace}|${mac.controlId}|${mac.selected}`;
  const readyKey = ready.map(macKey).join('\n');
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const communityKey = community && phoneOnline ? `${community.hostId}|${community.opsControlId}` : '';
  const communityRef = useRef(community);
  communityRef.current = community;
  const refreshCommunity=(source:FleetCommunitySource)=>reader.current?.readCommunity(source).then(devices=>{
    const current=communityRef.current;
    if(devices&&current?.hostId===source.hostId&&current.opsControlId===source.opsControlId)deps.current.onCommunityDevices?.(devices);
  });
  const knownKey = `${community?.hostId ?? ''}\n${JSON.stringify(knownCommunity)}`;
  const knownRef = useRef(knownCommunity);
  knownRef.current = knownCommunity;
  useEffect(() => { if (community?.hostId) reader.current?.knownCommunity(community.hostId, [...knownRef.current]); }, [knownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || !phoneOnline) return;
    for (const mac of readyRef.current) {
      const key = macKey(mac);
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      void reader.current?.readMac(mac);
    }
  }, [open, phoneOnline, readyKey]);
  useEffect(() => {
    const source = communityRef.current;
    if (!open || !communityKey || !source || communityAsked.current === communityKey) return;
    communityAsked.current = communityKey;
    void refreshCommunity(source);
  }, [open, communityKey]);
  const toggle = () => setOpen(current => {
    if (current) { asked.current.clear(); communityAsked.current = ''; }
    return !current;
  });
  const refresh = () => {
    for (const mac of readyRef.current) { asked.current.add(macKey(mac)); void reader.current?.readMac(mac); }
    const source = communityRef.current;
    if (source && communityKey) { communityAsked.current = communityKey; void refreshCommunity(source); }
  };
  const now = Math.max(clock ?? 0, Date.now());
  const busy = macs.some(mac => state.macs[mac.hostId]?.busy) || state.communityBusy;
  const shownCommunity = community && state.communityHost === community.hostId ? state.community ?? [] : [];
  const communityError = community && state.communityHost === community.hostId ? state.communityError : '';
  const roster = fleetRoster(shownCommunity, macs);
  const others = roster.others;
  const listLine = others.length > 0 ? fleetCommunityListLine(state.communityReadAt, now) : null;
  const bodyId = 'remote-fleet-body';
  return <div className="workspace-fleet" data-testid="remote-fleet-card" data-open={open ? 'true' : 'false'} role="group" aria-label={FLEET_CARD_TITLE}>
    <div className="workspace-fleet-head">
      <h3 className="workspace-fleet-title">{FLEET_CARD_TITLE}<span> · {macs.length}대</span></h3>
      {open && <button type="button" className="workspace-weekly-refresh" data-testid="remote-fleet-refresh" aria-label="연결한 Mac 새로 고침" title="연결한 Mac 새로 고침"
        disabled={busy || !phoneOnline} onClick={refresh}><RefreshCw aria-hidden="true"/></button>}
      <button type="button" className="workspace-fleet-toggle" data-testid="remote-fleet-toggle" aria-expanded={open} aria-controls={bodyId}
        aria-label={open ? '자세히 닫기' : '자세히 — Mac마다 실행 중 세션과 주간 잔여 확인'} onClick={toggle}>
        <span>{open ? '접기' : '자세히'}</span><ChevronDown aria-hidden="true" className="workspace-fleet-chevron"/>
      </button>
    </div>
    <ul className="workspace-fleet-rows">{macs.map(mac => {
      const read = state.macs[mac.hostId];
      const workroom = states?.[mac.hostId];
      const badge = fleetMacStateBadge(workroom);
      const readAt = read?.readAt ? fleetReadAtLine(mac, read.readAt, now) : null;
      const twins = roster.pairedTwins[mac.hostId], foldedName = roster.folded[mac.hostId];
      return <li key={mac.hostId} className="workspace-fleet-row" data-testid="remote-fleet-row" data-host={mac.hostId} data-reach={mac.reach} data-selected={mac.selected ? 'true' : undefined}>
        <div className="workspace-fleet-row-head">
          {mac.glyph ? <span className="remote-host-glyph-wrap"><HostGlyphIcon glyph={mac.glyph}/><span className={`remote-host-dot remote-host-dot--${mac.tone}`} aria-hidden="true"/></span>
            : <span className={`remote-host-dot remote-host-dot--${mac.tone}`} aria-hidden="true"/>}
          <span className="workspace-fleet-name" data-badge={badge ? 'true' : undefined}><strong>{mac.name}</strong>
            <span className="workspace-fleet-state" data-tone={mac.tone} data-testid="remote-fleet-state">{fleetStateWord(mac)}</span>
            {badge && <span className="workspace-fleet-badge" data-tone={fleetMacStateTone(workroom)} data-testid="remote-fleet-badge">{badge}</span>}</span>
          <button type="button" className="remote-secondary workspace-fleet-open" data-testid="remote-fleet-open" aria-label={`${mac.name} 열기`} onClick={() => onOpenWorkroom(mac.hostId)}>열기</button>
        </div>
        {/* One line per Mac when folded (uxp-pb, 2026-12-01): its name and one word. 응답 중·종단간 암호화 and the measured
            왕복·중계 open under 「자세히」 (they are read already — opening adds nothing for them). */}
        {open && <small className="workspace-fleet-heard" data-testid="remote-fleet-heard">{mac.heard}</small>}
        {open && mac.link && <small className="workspace-fleet-heard workspace-fleet-link" data-testid="remote-fleet-link" aria-label={`${mac.name} 연결 품질: ${mac.link.detail}`}>
          <HostLinkChip view={mac.link} testId="remote-fleet-link-chip"/><span className="workspace-fleet-link-detail">{mac.link.detail}</span></small>}
        {mac.reach === 'long-quiet' && <small className="workspace-fleet-heard workspace-fleet-warn" data-testid="remote-fleet-long-quiet">{FLEET_LONG_QUIET}</small>}
        {twins && <small className="workspace-fleet-heard workspace-fleet-warn" data-testid="remote-fleet-paired-twin">{fleetPairedTwinWarning(twins)}</small>}
        {open && foldedName && foldedName !== mac.name.trim() && <small className="workspace-fleet-heard" data-testid="remote-fleet-folded">{fleetFoldedNote(foldedName)}</small>}
        {open && <dl className="workspace-fleet-facts">
          <div><dt>실행 중 세션</dt><dd data-testid="remote-fleet-sessions">{fleetSessionsText(mac, read, now)}</dd></div>
          {workroom && <div><dt>워크룸 상태</dt><dd data-testid="remote-fleet-states">{fleetMacStatesText(workroom, now)}</dd></div>}
          {!mac.selected && <div><dt>주간 잔여</dt><dd data-testid="remote-fleet-weekly" title={read?.weeklyState === 'update-required' ? WEEKLY_USAGE_UPDATE_REQUIRED : undefined}>{fleetWeeklyText(mac, read, now)}</dd></div>}
        </dl>}
        {open && readAt && <small className={`workspace-fleet-heard${readAt.stale ? ' workspace-fleet-warn' : ''}`} data-testid="remote-fleet-read-at" data-stale={readAt.stale ? 'true' : undefined}>{readAt.text}</small>}
      </li>;
    })}</ul>
    {open && <div id={bodyId}>
      {(others.length > 0 || communityError) && <div className="workspace-fleet-community" data-testid="remote-fleet-community">
        <h4>커뮤니티의 다른 기기</h4>
        {listLine && <small className={`workspace-fleet-heard${listLine.stale ? ' workspace-fleet-warn' : ''}`} data-testid="remote-fleet-community-read-at" data-stale={listLine.stale ? 'true' : undefined}>{listLine.text}</small>}
        {others.length > 0 && <ul className="workspace-fleet-rows">{others.map(row => {
          const {device} = row, warning = fleetTwinWarning(row);
          return <li key={device.ref} className="workspace-fleet-row workspace-fleet-row--community" data-testid="remote-fleet-community-row" data-twins={warning ? 'true' : undefined}>
            <div className="workspace-fleet-row-head"><strong>{row.label}</strong><span className="workspace-fleet-state">{COMMUNITY_KIND[device.kind]}</span></div>
            {warning && <small className="workspace-fleet-heard workspace-fleet-warn" role="note" data-testid="remote-fleet-community-twin">{warning}</small>}
            <small className="workspace-fleet-heard">{remoteCommunityWorkroomUnavailable(device)??FLEET_COMMUNITY_STATUS_HIDDEN}</small>
          </li>;})}</ul>}
        {communityError && <p className="workspace-weekly-error" role="status">{communityError}</p>}
      </div>}
      {inApp && <p className="workspace-weekly-note" data-testid="remote-fleet-native-note">{FLEET_NATIVE_LINKS_NOTE}</p>}
    </div>}
  </div>;
}
