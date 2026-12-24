/**
 * 헬프데스크 「여러 기기」 — Tailscale로 여러 기기를 한 사설 네트워크에 묶는 안내 (2026-11-15).
 *
 * Tailscale은 선택이다. 아젠투지 대화·공지는 Tailscale 없이(클라우드 경유) 동작한다. 이 단계는 Mac·Windows를
 * 여러 대 쓰는 사람에게만 보이고, 한 기기만 쓰면 건너뛴다. 앱이 Tailscale을 직접 설치·로그인·가입시키지 않는다 —
 * 이 Mac의 `tailscale status --json`을 읽기만 하고, 설치·로그인·기기 승인은 사람이 공식 화면에서 한다.
 *
 * 절대 규칙: **이미 설치한 사람에게 가입을 권하지 않는다.** 가입 링크는 이 기기에서 Tailscale을 찾지 못했고(`missing`)
 * 사람이 「처음 가입」을 고른 때만 보인다. 다른 기기에서 쓰던 계정으로 로그인만 하면 같은 네트워크에 들어간다 —
 * 새로 가입하면 따로 떨어진 네트워크가 생겨 기기끼리 보이지 않는다.
 *
 * 확인은 세 단계로 나눠 각각의 증거로만 완료를 표시한다:
 * ① 이 기기의 네트워크 연결(BackendState Running) ② 같은 계정의 상대 기기가 온라인 ③ 아젠투지 시험 공지를 상대 기기에서
 * 사람이 「확인」(커뮤니티 공지 영수증). ③은 Tailscale이 아니라 아젠투지 자체의 기기 간 전달을 확인한다.
 */
import type {AnnouncementInbox} from './communityAnnouncementContract';

export const HELPDESK_DEVICES_STATUS = 'devices-status';
export type TailscaleState = 'missing' | 'not-running' | 'needs-login' | 'needs-approval' | 'stopped' | 'starting' | 'running' | 'unknown';
export interface TailscaleDevice {name: string; os: string; online: boolean}
export interface TailscaleView {
  state: TailscaleState;
  /** The tailnet name with an email's local part masked (`c***@example.com`), so it can be compared across devices. */
  tailnet: string | null;
  self: TailscaleDevice | null;
  /** This account's other devices, online first. No addresses. */
  mine: TailscaleDevice[];
  /** Devices in the same network signed in by another account or tagged. */
  others: number;
  checkedAt: number;
}

export const TAILSCALE_PEER_LIMIT = 32;
export const TAILSCALE_LINKS = {
  signup: 'https://login.tailscale.com/start',
  mac: 'https://tailscale.com/download/mac',
  windows: 'https://tailscale.com/download/windows',
  machines: 'https://login.tailscale.com/admin/machines',
} as const;

const STATES: readonly TailscaleState[] = ['missing', 'not-running', 'needs-login', 'needs-approval', 'stopped', 'starting', 'running', 'unknown'];
const BACKEND: Readonly<Record<string, TailscaleState>> = {
  Running: 'running', NeedsLogin: 'needs-login', NeedsMachineAuth: 'needs-approval', Stopped: 'stopped', Starting: 'starting', NoState: 'starting',
};
const OS_LABELS: Readonly<Record<string, string>> = {
  macOS: 'Mac', windows: 'Windows', linux: 'Linux', iOS: 'iPhone·iPad', android: 'Android',
};
export const tailscaleOsLabel = (os: string) => OS_LABELS[os] ?? (os || '알 수 없는 기기');

const clip = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export function maskTailnetName(name: string): string {
  const at = name.indexOf('@');
  if (at < 1) return name;
  return `${name[0]}***${name.slice(at)}`;
}
function device(raw: unknown): (TailscaleDevice & {user: unknown; tagged: boolean}) | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const name = clip(row.HostName, 80) || clip(row.DNSName, 80).split('.')[0] || '';
  if (!name) return null;
  return {name, os: clip(row.OS, 20), online: row.Online === true, user: row.UserID, tagged: Array.isArray(row.Tags) && row.Tags.length > 0};
}
const order = (a: TailscaleDevice, b: TailscaleDevice) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'ko');

/** What the `tailscale status --json` answer says, with no addresses, keys or account emails beyond a masked tailnet name. */
export function summarizeTailscaleStatus(raw: unknown, checkedAt: number): TailscaleView {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const state = BACKEND[clip(value.BackendState, 40)] ?? 'unknown';
  const self = device(value.Self);
  const peers = value.Peer && typeof value.Peer === 'object' ? Object.values(value.Peer as Record<string, unknown>) : [];
  const mine: TailscaleDevice[] = [];
  let others = 0;
  for (const entry of peers) {
    const peer = device(entry);
    if (!peer) continue;
    if (self && !peer.tagged && peer.user !== undefined && peer.user === self.user) mine.push({name: peer.name, os: peer.os, online: peer.online});
    else others++;
  }
  const tailnetName = clip((value.CurrentTailnet as Record<string, unknown> | undefined)?.Name, 120);
  return {
    state, tailnet: tailnetName ? maskTailnetName(tailnetName) : null,
    self: self ? {name: self.name, os: self.os, online: self.online} : null,
    mine: mine.sort(order).slice(0, TAILSCALE_PEER_LIMIT), others, checkedAt,
  };
}

/** A read that found no Tailscale, or one whose answer was not a status. */
export function tailscaleWithoutStatus(state: 'missing' | 'not-running' | 'unknown', checkedAt: number): TailscaleView {
  return {state, tailnet: null, self: null, mine: [], others: 0, checkedAt};
}

/** The route's answer as the screen reads it; anything else is refused rather than shown as connected. */
export function normalizeTailscaleView(raw: unknown): TailscaleView {
  const fail = (field: string): never => { throw new Error(`기기 연결 상태를 확인하지 못했습니다(${field}).`); };
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : fail('answer');
  if (!STATES.includes(value.state as TailscaleState)) fail('state');
  const readDevice = (item: unknown, field: string): TailscaleDevice => {
    const row = item && typeof item === 'object' ? item as Record<string, unknown> : fail(field);
    if (typeof row.name !== 'string' || !row.name || typeof row.os !== 'string' || typeof row.online !== 'boolean') fail(field);
    return {name: row.name as string, os: row.os as string, online: row.online as boolean};
  };
  if (!Array.isArray(value.mine) || value.mine.length > TAILSCALE_PEER_LIMIT) fail('mine');
  if (!Number.isSafeInteger(value.others) || (value.others as number) < 0) fail('others');
  if (value.tailnet !== null && typeof value.tailnet !== 'string') fail('tailnet');
  if (!Number.isFinite(value.checkedAt)) fail('checkedAt');
  return {
    state: value.state as TailscaleState, tailnet: value.tailnet as string | null,
    self: value.self === null ? null : readDevice(value.self, 'self'),
    mine: (value.mine as unknown[]).map((item, i) => readDevice(item, `mine.${i}`)),
    others: value.others as number, checkedAt: value.checkedAt as number,
  };
}

export type DevicesStepTone = 'done' | 'todo' | 'wait';
export interface DevicesStep {tone: DevicesStepTone; text: string}

/** ① 이 기기의 네트워크 연결. Only `missing` ever offers a signup — every other state keeps the account the person has. */
export function tailscaleNetworkStep(view: TailscaleView): DevicesStep & {offerSignup: boolean; openMachines: boolean} {
  const base = {offerSignup: false, openMachines: false};
  switch (view.state) {
    case 'missing': return {...base, offerSignup: true, tone: 'todo',
      text: '이 기기에서 Tailscale을 찾지 못했습니다. 이미 설치했다면 Tailscale 앱을 열고 다시 확인하세요. 처음이라면 아래에서 가입 여부를 고른 뒤 설치합니다.'};
    case 'not-running': return {...base, tone: 'todo',
      text: 'Tailscale이 설치돼 있지만 켜져 있지 않습니다. 메뉴 막대(Windows는 작업 표시줄 알림 영역)의 Tailscale을 열어 연결하세요. 새로 가입하지 않습니다.'};
    case 'stopped': return {...base, tone: 'todo',
      text: 'Tailscale 연결이 꺼져 있습니다. Tailscale 메뉴에서 「Connect」를 누르세요. 새로 가입하지 않습니다.'};
    case 'needs-login': return {...base, tone: 'todo',
      text: 'Tailscale이 설치돼 있고 로그인이 필요합니다. 다른 기기에서 쓰는 것과 같은 계정으로 로그인하세요. 새 네트워크를 만들지 않습니다.'};
    case 'needs-approval': return {...base, openMachines: true, tone: 'todo',
      text: '로그인했지만 네트워크 관리자가 이 기기를 승인해야 합니다. 관리 콘솔의 Machines에서 이 기기를 승인하세요.'};
    case 'starting': return {...base, tone: 'wait', text: 'Tailscale이 연결하는 중입니다. 잠시 뒤 다시 확인하세요.'};
    case 'running':
      if (view.self && !view.self.online) return {...base, tone: 'todo',
        text: 'Tailscale은 켜져 있지만 조정 서버에 닿지 않습니다. 이 기기의 인터넷 연결을 확인하세요.'};
      return {...base, tone: 'done', text: `이 기기 연결됨${view.tailnet ? ` · 네트워크 ${view.tailnet}` : ''}`};
    default: return {...base, tone: 'todo', text: '상태를 읽지 못했습니다. Tailscale 앱에서 연결 상태를 직접 확인하세요.'};
  }
}

/** ② 같은 계정의 상대 기기. A device signed in by another account is pointed out, not counted. */
export function tailscalePeerStep(view: TailscaleView): DevicesStep {
  if (view.state !== 'running') return {tone: 'wait', text: '이 기기의 네트워크 연결을 먼저 마치면 상대 기기를 확인합니다.'};
  const online = view.mine.filter(item => item.online);
  if (online.length) return {tone: 'done', text: `상대 기기 연결됨 · ${online.map(item => `${item.name}(${tailscaleOsLabel(item.os)})`).join(', ')}`};
  if (view.mine.length) return {tone: 'todo',
    text: `같은 계정의 기기 ${view.mine.length}대가 꺼져 있습니다. 상대 기기를 켜고 Tailscale을 연결하세요.`};
  if (view.others) return {tone: 'todo',
    text: `다른 계정으로 로그인한 기기 ${view.others}대만 보입니다. 상대 기기도 이 기기와 같은 계정으로 로그인했는지 확인하세요.`};
  return {tone: 'todo', text: '아직 상대 기기가 없습니다. 상대 Mac·Windows에 Tailscale을 설치하고 이 기기와 같은 계정으로 로그인하세요.'};
}

/** A helpdesk test announcement: written before it is sent, so a reopened helpdesk checks the same request ID. */
export interface DevicesTestSend {id: string; text: string; at: number; seq: number | null}
export const DEVICES_TEST_KEY = 'agentstoz.helpdesk.devices-test.v1';
export const DEVICES_CHOICE_KEY = 'agentstoz.helpdesk.devices.v1';
export type DevicesChoice = 'single' | 'multi';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function devicesTestText(at: number): string {
  const when = new Date(at).toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
  return `[아젠투지 연결 시험] 이 공지가 보이면 「확인」을 눌러 주세요. 보낸 시각 ${when}`;
}
export function readDevicesTest(storage: Pick<Storage, 'getItem'> | null): DevicesTestSend | null {
  try {
    const value = JSON.parse(storage?.getItem(DEVICES_TEST_KEY) ?? 'null');
    if (!value || typeof value.id !== 'string' || !UUID.test(value.id) || typeof value.text !== 'string' || !value.text
      || !Number.isFinite(value.at) || !(value.seq === null || (Number.isSafeInteger(value.seq) && value.seq >= 1))) return null;
    return {id: value.id, text: value.text, at: value.at, seq: value.seq};
  } catch {
    return null;
  }
}
export function writeDevicesTest(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, send: DevicesTestSend | null) {
  try {
    if (send) storage?.setItem(DEVICES_TEST_KEY, JSON.stringify(send));
    else storage?.removeItem(DEVICES_TEST_KEY);
  } catch {
    /* Without storage the open helpdesk still keeps the ID in memory. */
  }
}
export function readDevicesChoice(storage: Pick<Storage, 'getItem'> | null): DevicesChoice | null {
  try {
    const value = storage?.getItem(DEVICES_CHOICE_KEY);
    return value === 'single' || value === 'multi' ? value : null;
  } catch {
    return null;
  }
}
export function writeDevicesChoice(storage: Pick<Storage, 'setItem'> | null, choice: DevicesChoice) {
  try { storage?.setItem(DEVICES_CHOICE_KEY, choice); } catch { /* per-viewer convenience only */ }
}

/** ③ 아젠투지 시험 공지. Only a person's 「확인」 on the other device counts as received. */
export function devicesTestStep(inbox: AnnouncementInbox | null, test: DevicesTestSend | null):
  DevicesStep & {confirmed: string[]; waiting: string[]} {
  const none = {confirmed: [] as string[], waiting: [] as string[]};
  if (!inbox) return {...none, tone: 'wait', text: '커뮤니티 상태를 확인하는 중입니다.'};
  if (!inbox.inside) return {...none, tone: 'todo',
    text: '이 기기가 커뮤니티에 입장해야 시험 공지를 보낼 수 있습니다. 「커뮤니티 입장·승인」에서 입장하고, 상대 기기도 같은 커뮤니티에 입장하세요.'};
  if (!test) return {...none, tone: 'todo', text: '상대 기기에 시험 공지를 보내고, 상대 기기에서 「확인」을 누르면 완료됩니다.'};
  if (test.seq === null) return {...none, tone: 'todo',
    text: '시험 공지 결과를 확인하지 못했습니다. 「같은 요청으로 결과 확인」은 새 공지를 만들지 않고 같은 요청의 결과를 다시 묻습니다.'};
  const sent = inbox.sent.find(item => item.seq === test.seq);
  if (!sent) return {...none, tone: 'todo', text: '보낸 시험 공지가 최근 목록에 없습니다. 「수신 확인 다시 보기」로 다시 읽고, 그래도 없으면 새 시험 공지를 보내세요.'};
  const confirmed = sent.recipients.filter(item => item.confirmedAt).map(item => item.name);
  const waiting = sent.recipients.filter(item => !item.confirmedAt).map(item => item.name);
  if (confirmed.length) return {confirmed, waiting, tone: 'done', text: `아젠투지 시험 공지 수신 확인 · ${confirmed.join(', ')}`};
  return {confirmed, waiting, tone: 'wait',
    text: `시험 공지를 보냈습니다. 상대 기기(${waiting.join(', ') || '없음'})에서 「확인」을 누르면 여기에 표시됩니다.`};
}
