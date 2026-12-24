/**
 * How well this phone reaches each paired Mac (wr-hosts, 2026-12-01 — Paseo shows each host with an icon and its live
 * latency). Nothing here asks anything: the numbers are the measured times of reads the phone already makes.
 *
 * - **Mac round trip** (`왕복`): from the moment a cheap read (`list`, the `activity` snapshot with `waitMs:0`, or the
 *   workspace lists `agents.list`·`workroom.status`) is handed to the relay until its answer is in hand, measured inside that Mac's relay controller. It is what a tap
 *   feels like: relay write + the Mac's own relay poll (1 s while a phone is active, up to 12 s for a dormant Mac,
 *   docs/claude/remote-relay.md) + its answer + this phone's own 1 s result poll. A busy terminal read, an action, a
 *   long-running workspace job or a submission is **not** a sample — their time is the work, not the link.
 * - **Relay leg** (`중계`): the time of the session-status call every controller already makes (the selected Mac every
 *   few seconds, the others every 20 s). It says how far this phone is from the relay, not whether the Mac is there.
 * - **Last seen**: the relay's own `hostLastSeenAt` stamp, as the host chip already reads it.
 * - **Path**: the portal reaches every Mac through the internet relay; it never claims a LAN path it does not use
 *   (the 같은 Wi‑Fi page is its own surface, served by that one Mac).
 *
 * No wire change: no new action, no DTO key, no feature string, no protocol version. Samples live on the controller
 * (a method, not a status key) and in this module's pure functions.
 */

import {SCREEN_LOCK_STATE_LABEL} from './remoteControlScreenText';

/** One measured time. */
export interface LinkSample {ms: number; at: number}

/** What a controller has measured for its Mac. */
export interface HostLinkSamples {
  /** The Mac's own round trips, oldest first (at most `LINK_SAMPLE_LIMIT`). */
  mac: readonly LinkSample[];
  /** The relay status call's round trips, oldest first. */
  relay: readonly LinkSample[];
}
export const NO_LINK_SAMPLES: HostLinkSamples = {mac: [], relay: []};

export const LINK_SAMPLE_LIMIT = 5;
/** A Mac round trip older than this is not "live" any more; the line falls back to the last-seen age. */
export const LINK_SAMPLE_FRESH_MS = 3 * 60_000;
/** Up to here a tap is answered about as fast as the relay allows (two one-second polls and the trip). */
export const LINK_GOOD_MS = 2_500;
/** Past here the Mac is answering slowly — usually a Mac whose relay poll had slowed down (dormant, 20 s cadence). */
export const LINK_FAIR_MS = 6_000;

/** Bounded sample keeper. The controller owns one; nothing is stored or sent. */
export class HostLinkRecorder {
  #mac: LinkSample[] = [];
  #relay: LinkSample[] = [];
  recordMac(ms: number, at: number): void { this.#mac = pushSample(this.#mac, ms, at); }
  recordRelay(ms: number, at: number): void { this.#relay = pushSample(this.#relay, ms, at); }
  /** A new session is a new path: what the old one measured says nothing about it. */
  reset(): void { this.#mac = []; this.#relay = []; }
  samples(): HostLinkSamples { return {mac: this.#mac, relay: this.#relay}; }
}
function pushSample(list: LinkSample[], ms: number, at: number): LinkSample[] {
  if (!Number.isFinite(ms) || ms < 0 || !Number.isFinite(at)) return list;
  return [...list, {ms: Math.round(ms), at}].slice(-LINK_SAMPLE_LIMIT);
}

/**
 * Workspace reads that list what is already in the Mac's memory (the selected Mac's 「에이전트」 every 20 s and the Workroom
 * status). The Mac's own part is a list, small beside its relay poll; it is inside the sample, as it is inside a tap.
 */
export const LINK_PROBE_WORKSPACE_ACTIONS: ReadonlySet<string> = new Set(['agents.list', 'workroom.status']);

/** Only these reads are timed: they are answered at once by the Mac, so their time is the link's. */
export function isLinkProbeRequest(request: {operation: string; waitMs?: unknown; workspace?: {action?: unknown}}): boolean {
  if (request.operation === 'list') return true;
  if (request.operation === 'activity') return request.waitMs === undefined || request.waitMs === 0;
  return request.operation === 'workspace' && typeof request.workspace?.action === 'string' && LINK_PROBE_WORKSPACE_ACTIONS.has(request.workspace.action);
}

/** The middle of the fresh samples (one slow outlier does not repaint the chip). Null when none is fresh. */
export function freshMedian(samples: readonly LinkSample[], now: number, freshMs = LINK_SAMPLE_FRESH_MS): LinkSample | null {
  const fresh = samples.filter(sample => now - sample.at <= freshMs && now - sample.at >= -5_000);
  if (!fresh.length) return null;
  const sorted = [...fresh].sort((a, b) => a.ms - b.ms);
  const middle = sorted[Math.floor((sorted.length - 1) / 2)]!;
  return {ms: middle.ms, at: Math.max(...fresh.map(sample => sample.at))};
}

/** Where this Mac stands (the portal's `FleetMacReach`, repeated here so this module needs no React file). */
export type HostLinkReach = 'ready' | 'quiet' | 'long-quiet' | 'phone-offline' | 'relay-unreachable' | 'not-online' | 'reauth';
export type HostLinkQuality = 'good' | 'fair' | 'slow' | 'unmeasured' | 'quiet' | 'offline' | 'phone-offline';
export type HostLinkPath = 'relay';

export interface HostLinkView {
  quality: HostLinkQuality;
  /** A few characters for a chip: 「왕복 1.2초」, 「측정 전」, 「오프라인」. */
  short: string;
  /** The whole sentence (row second line, title and accessible name). */
  detail: string;
  path: HostLinkPath;
  /** The measured Mac round trip shown, if any (for tests and data attributes). */
  macMs: number | null;
  relayMs: number | null;
}

/** 「1.2초」 / 「850ms」. */
export function linkDuration(ms: number): string {
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))}ms`;
  const seconds = ms / 1_000;
  return seconds < 10 ? `${seconds.toFixed(1)}초` : `${Math.round(seconds)}초`;
}

/** 「방금」 / 「12초 전」 / 「3분 전」 / 「2시간 전」 / 「4일 전」. */
export function linkAge(ms: number): string {
  if (!Number.isFinite(ms) || ms < 5_000) return '방금';
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) return `${seconds}초 전`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간 전` : `${Math.floor(hours / 24)}일 전`;
}

export function linkQualityOf(ms: number): 'good' | 'fair' | 'slow' {
  return ms <= LINK_GOOD_MS ? 'good' : ms <= LINK_FAIR_MS ? 'fair' : 'slow';
}
const QUALITY_WORD: Record<'good' | 'fair' | 'slow', string> = {good: '빠름', fair: '보통', slow: '느림'};
export const LINK_PATH_LABEL: Record<HostLinkPath, string> = {relay: '인터넷 중계'};

export interface DescribeHostLinkInput {
  reach: HostLinkReach;
  /** The controller state label for a Mac that is not online (「연결 중」·「종료됨」·「연결 오류」). */
  stateLabel?: string;
  hostLastSeenAt: string | null;
  samples: HostLinkSamples;
  now: number;
}

/**
 * The honest line. Order matters: this phone's own network first (it cannot measure anything), then a Mac that has
 * stopped stamping the relay (offline is said as offline, with how long ago it was last heard), then the measurement.
 */
export function describeHostLink({reach, stateLabel, hostLastSeenAt, samples, now}: DescribeHostLinkInput): HostLinkView {
  const path: HostLinkPath = 'relay';
  const lastSeen = hostLastSeenAt ? Date.parse(hostLastSeenAt) : NaN;
  const seenAge = Number.isFinite(lastSeen) ? linkAge(now - lastSeen) : '';
  const seenPart = seenAge ? `마지막 신호 ${seenAge}` : '';
  const mac = freshMedian(samples.mac, now);
  const relay = freshMedian(samples.relay, now);
  const relayPart = relay ? `중계 ${linkDuration(relay.ms)}` : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  if (reach === 'phone-offline' || reach === 'relay-unreachable') {
    return {quality: 'phone-offline', short: '측정 불가', path, macMs: null, relayMs: null,
      detail: join(reach === 'phone-offline' ? '이 휴대폰이 오프라인이라 측정할 수 없습니다' : '이 휴대폰에서 중계 서버에 닿지 않아 측정할 수 없습니다', seenPart)};
  }
  // A Screen-registered Mac waiting for Face ID: nothing can be measured until the tap, and its silence is this phone's.
  // `short` is the lock's one chip wording (`SCREEN_LOCK_STATE_LABEL`, remoteControlScreenText.ts) — the same words as the header chip.
  if (reach === 'reauth') {
    return {quality: 'unmeasured', short: SCREEN_LOCK_STATE_LABEL, path, macMs: null, relayMs: null,
      detail: join('생체 인증으로 이어 열면 측정합니다', seenPart)};
  }
  if (reach === 'not-online') {
    const label = stateLabel || '연결 안 됨';
    return {quality: label === '연결 중' ? 'unmeasured' : 'offline', short: label, path, macMs: null, relayMs: relay?.ms ?? null,
      detail: join(label, seenPart)};
  }
  if (reach === 'long-quiet') {
    return {quality: 'offline', short: '오프라인', path, macMs: null, relayMs: relay?.ms ?? null,
      detail: join('오프라인', seenPart || '신호 없음', relayPart && `${relayPart}(이 휴대폰 쪽)`)};
  }
  if (reach === 'quiet') {
    return {quality: 'quiet', short: '응답 없음', path, macMs: null, relayMs: relay?.ms ?? null,
      detail: join('응답 없음 · 절전이거나 오프라인일 수 있음', seenPart, relayPart && `${relayPart}(이 휴대폰 쪽)`)};
  }
  if (!mac) {
    return {quality: 'unmeasured', short: '측정 전', path, macMs: null, relayMs: relay?.ms ?? null,
      detail: join(LINK_PATH_LABEL[path], '왕복 측정 전', relayPart, seenPart)};
  }
  const quality = linkQualityOf(mac.ms);
  return {quality, short: `왕복 ${linkDuration(mac.ms)}`, path, macMs: mac.ms, relayMs: relay?.ms ?? null,
    detail: join(LINK_PATH_LABEL[path], `왕복 ${linkDuration(mac.ms)}(${QUALITY_WORD[quality]}, ${linkAge(now - mac.at)} 측정)`, relayPart, seenPart)};
}

/** A device glyph from what the Mac calls itself. A name that says nothing gets the generic computer. */
export type HostGlyph = 'laptop' | 'desktop' | 'compact' | 'pc' | 'computer';
export function hostGlyph(name: string): HostGlyph {
  const n = name.toLowerCase();
  if (/macbook|맥북|laptop|노트북/.test(n)) return 'laptop';
  if (/imac|아이맥/.test(n)) return 'desktop';
  if (/mac\s*mini|맥\s*미니|mac\s*studio|맥\s*스튜디오|mac\s*pro|맥\s*프로|server|서버/.test(n)) return 'compact';
  if (/windows|윈도|\bpc\b/.test(n)) return 'pc';
  return 'computer';
}
export const HOST_GLYPH_LABEL: Record<HostGlyph, string> = {laptop: '노트북', desktop: '데스크톱', compact: '본체형 Mac', pc: 'PC', computer: '컴퓨터'};
