/**
 * The page side of a tapped Workroom notice (journey ④, docs/claude/workroom.md 「워크룸 푸시」). Browser-safe. WIRED: the
 * iPhone app hands a tap to the bundled or web workspace page through the `agentstozWorkroomPush` bridge (`ready` / `ack`,
 * plus a data-free wake-up event), and the page opens that session itself — only on a Mac whose identity it read fresh in
 * this page life (`push.identity`) and that equals the tap's Mac. Without the bridge (an older app, LAN, a plain browser)
 * nothing here runs. A tap is one-shot: acknowledged once, never replayed, and nothing is ever typed or sent to the session.
 */
import {sha256} from '@noble/hashes/sha2.js';
import {WORKROOM_PUSH_KINDS, WORKROOM_PUSH_SESSION_DOMAIN, type WorkroomPushKind} from './workroomPush';

export interface WorkroomPushTap {mac: string; session: string; turn: number; kind: WorkroomPushKind}

/** The read-only workspace action that answers this Mac's push identity (`{screenFingerprint}`; null without Screen). */
export const WORKROOM_PUSH_IDENTITY_ACTION = 'push.identity' as const;
/** The iPhone app's page bridge (a WKScriptMessageHandlerWithReply; absent on LAN, an older app and a browser). */
export const WORKROOM_PUSH_BRIDGE = 'agentstozWorkroomPush';
/** The app's wake-up: it carries no data, the page answers by calling `ready`. */
export const WORKROOM_PUSH_WAKE_EVENT = 'agentstoz-workroom-push';
/** What the page says while it opens a tapped notice (glossary term 「작업 세션」). */
export const WORKROOM_PUSH_TAP_NOTICES = {
  waiting: '알림의 작업 세션을 여는 중입니다.',
  notFound: '알림의 작업 세션을 이 휴대폰의 목록에서 찾지 못했습니다. 이미 끝났거나 이 휴대폰에 허용되지 않은 프로젝트입니다.',
  noMac: '알림을 보낸 Mac을 이 작업 공간의 연결에서 확인하지 못해 열지 않았습니다.',
  listFailed: '알림을 보낸 Mac에서 작업 세션 목록을 받지 못해 열지 않았습니다. 워크룸에서 다시 확인하세요.',
} as const;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;
export const isWorkroomPushMac = (value: unknown): value is string => typeof value === 'string' && HEX64.test(value);
export const isWorkroomPushTapId = (value: unknown): value is string => typeof value === 'string' && HEX32.test(value);

/** Exactly the four strings the app returns; anything else is no tap. */
export function normalizeWorkroomPushTap(value: unknown): WorkroomPushTap | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).length !== 4 || typeof v.mac !== 'string' || !/^[0-9a-f]{64}$/.test(v.mac)
    || typeof v.session !== 'string' || !/^[0-9a-f]{32}$/.test(v.session)
    || typeof v.turn !== 'string' || !/^\d{1,16}$/.test(v.turn) || !Number.isSafeInteger(Number(v.turn))
    || typeof v.kind !== 'string' || !(WORKROOM_PUSH_KINDS as readonly string[]).includes(v.kind)) return null;
  return {mac: v.mac, session: v.session, turn: Number(v.turn), kind: v.kind as WorkroomPushKind};
}

/** The app's `ready` answer: exactly `{id, tap}` with a 32-hex id and a strict tap; anything else is null. */
export function normalizeWorkroomPushEnvelope(value: unknown): {id: string; tap: WorkroomPushTap} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>, keys = Object.keys(v);
  if (keys.length !== 2 || !keys.includes('id') || !keys.includes('tap') || !isWorkroomPushTapId(v.id)) return null;
  const tap = normalizeWorkroomPushTap(v.tap);
  return tap ? {id: v.id, tap} : null;
}

/** The same 16-byte hash the Mac put in the notice (src/workroomPushHost.ts `workroomPushSession`). A page without
 *  `crypto.subtle` (an insecure origin) computes it with @noble/hashes, like src/commonMemoryCrypto.ts. */
export async function workroomPushSessionHash(sessionId: string): Promise<string> {
  const bytes = new TextEncoder().encode(WORKROOM_PUSH_SESSION_DOMAIN + sessionId);
  const digest = globalThis.crypto?.subtle ? new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)) : sha256(bytes);
  return Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
}

/** The listed session the tap names, or null (it ended, or it is another Mac's). */
export async function findWorkroomPushTapSession<T extends {id: string}>(sessions: readonly T[], tap: Pick<WorkroomPushTap, 'session'>): Promise<T | null> {
  for (const session of sessions) if (await workroomPushSessionHash(session.id) === tap.session) return session;
  return null;
}

/** The ids this page life already took: `accept` answers null for a repeat, so a tap is acted on at most once. */
export function createWorkroomPushTapInbox(limit = 16) {
  const seen: string[] = [];
  return {
    has: (id: string) => seen.includes(id),
    accept(id: string): string | null {
      if (seen.includes(id)) return null;
      seen.push(id);
      while (seen.length > limit) seen.shift();
      return id;
    },
  };
}

export interface WorkroomPushBridge {post(body: Record<string, string>): Promise<unknown>}
/** The app's bridge, or null when this page has none (then nothing of journey ④ runs). */
export function workroomPushBridge(): WorkroomPushBridge | null {
  try {
    const handler = (globalThis as {webkit?: {messageHandlers?: Record<string, {postMessage?: unknown} | undefined>}}).webkit?.messageHandlers?.[WORKROOM_PUSH_BRIDGE];
    const postMessage = handler?.postMessage;
    if (typeof postMessage !== 'function') return null;
    return {post: body => {
      try { return Promise.resolve((postMessage as (body: unknown) => unknown).call(handler, body)); } catch (error) { return Promise.reject(error); }
    }};
  } catch { return null; }
}

/** The Workroom entry a tap opens: the composer's draft is kept, and 「답하기」 only for a question still running. */
export function workroomPushTapEntry<A extends string>(session: {id: string; targetId: string; agent: A; state: string}, tap: Pick<WorkroomPushTap, 'kind'>, nonce: number)
  : {nonce: number; targetId: string; sessionId: string; agent: A; keepDraft: true; answer?: true} {
  return {nonce, targetId: session.targetId, sessionId: session.id, agent: session.agent, keepDraft: true,
    ...(tap.kind === 'needs-answer' && session.state === 'running' ? {answer: true as const} : {})};
}

/**
 * Which Mac a tap may open on: one whose identity (read fresh in this page life) equals the tap's Mac, the selected one
 * first. 'wait' while any Mac has not settled its identity yet; 'none' once all have and none matches.
 */
export function pickWorkroomPushHost(tap: Pick<WorkroomPushTap, 'mac'>, hosts: readonly {hostId: string; mac: string | null; settled: boolean}[], selectedHostId: string | null): string | 'wait' | 'none' {
  const matches = hosts.filter(host => host.mac !== null && host.mac === tap.mac);
  if (matches.length) return (matches.find(host => host.hostId === selectedHostId) ?? matches[0]!).hostId;
  return hosts.some(host => !host.settled) ? 'wait' : 'none';
}
