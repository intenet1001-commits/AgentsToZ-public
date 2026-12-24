import {useEffect, useRef, useState} from 'react';
import {isTauri} from './lib/env';

/**
 * `@봇이름` in a Workroom (docs/plans/agentstoz-bot-2026-11-07/PLAN.md, stage 3). Typing `@` offers this Mac's
 * 아젠투지봇 next to the projects; choosing one sends the message to that bot as a new conversation through the same
 * host route as the bot's chat window (`POST /api/control-profile/bots` `send`). The reply is read in that window.
 *
 * Only this Mac's own Workroom offers bots: a phone (remote) or another Mac driven from here has no bot API of its own.
 * A send whose outcome is unknown keeps its request ID, so pressing again with the same text and bot asks the host
 * about the same request instead of making the bot do the work twice.
 */
export interface WorkroomBotChoice {
  botId: string;
  name: string;
  /** False when the bot is on but cannot start now (its AI is missing, signed out…). */
  usable: boolean;
  reason: string;
}
export interface WorkroomBotAttempt {botId: string; requestId: string; text: string}

const BOT_ID = /^bot_[0-9a-f]{24}$/;
const LIST_MS = 15_000;
const key = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim();

/** The host's bot list, read defensively: only bots that are on, each with a valid ID and a name. */
export function workroomBotChoices(list: unknown): WorkroomBotChoice[] {
  if (!Array.isArray(list)) return [];
  const choices: WorkroomBotChoice[] = [];
  for (const item of list) {
    const bot = item as {botId?: unknown; name?: unknown; enabled?: unknown; launch?: {ok?: unknown; reason?: unknown}} | null;
    if (!bot || typeof bot !== 'object' || typeof bot.botId !== 'string' || !BOT_ID.test(bot.botId)) continue;
    if (typeof bot.name !== 'string' || !bot.name.trim() || bot.enabled !== true) continue;
    const usable = bot.launch?.ok === true;
    choices.push({botId: bot.botId, name: bot.name.trim(), usable,
      reason: usable ? '' : typeof bot.launch?.reason === 'string' && bot.launch.reason.trim() ? bot.launch.reason.trim() : '지금은 이 봇을 열 수 없습니다.'});
  }
  return choices;
}

/** Bots whose name contains what follows `@`. A bare `@` lists them all, up to `limit`. */
export function workroomBotCandidates(query: string, bots: readonly WorkroomBotChoice[], limit = 4): WorkroomBotChoice[] {
  const wanted = key(query);
  return bots.filter(bot => !wanted || key(bot.name).includes(wanted)).slice(0, limit);
}

export const workroomBotRequestId = () => 'msg_' + crypto.randomUUID().replaceAll('-', '');

/** The same request again when nothing changed since a send that did not answer; otherwise a new one. */
export function workroomBotAttempt(pending: WorkroomBotAttempt | null, botId: string, text: string, newId = workroomBotRequestId): WorkroomBotAttempt {
  return pending && pending.botId === botId && pending.text === text ? pending : {botId, requestId: newId(), text};
}

export const workroomBotSendBody = (attempt: WorkroomBotAttempt) =>
  ({action: 'send', bot: {botId: attempt.botId, requestId: attempt.requestId, text: attempt.text}});

const botsUrl = () => `${isTauri() ? 'http://127.0.0.1:3001' : ''}/api/control-profile/bots`;
const readable = (error: unknown, fallback: string) => {
  const message = error instanceof Error ? error.message : '';
  return /[가-힣]/.test(message) ? message : fallback;
};

async function botsRequest(body?: unknown, timeout = 20_000): Promise<any> {
  const response = await fetch(botsUrl(), {method: body === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: AbortSignal.timeout(timeout)});
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true) throw new Error(result?.error ?? '아젠투지봇의 응답을 확인하지 못했습니다.');
  return result;
}

/** Sends one message to a bot as a new conversation. Resolves with that conversation's ID. */
export async function sendWorkroomBotMessage(attempt: WorkroomBotAttempt): Promise<{conversationId: string}> {
  try {
    const result = await botsRequest(workroomBotSendBody(attempt));
    const conversationId = result?.page?.conversation?.id;
    if (typeof conversationId !== 'string' || !conversationId) throw new Error('봇이 받았는지 확인하지 못했습니다. 같은 내용으로 다시 누르면 같은 요청으로 다시 확인합니다.');
    return {conversationId};
  } catch (error) {
    throw new Error(readable(error, '봇에게 보내지 못했습니다. 같은 내용으로 다시 누르면 같은 요청으로 다시 확인합니다.'));
  }
}

/** This Mac's bots, read only while `@` is being typed and at most every 15 seconds. */
export function useWorkroomBots(wanted: boolean): WorkroomBotChoice[] | null {
  const [bots, setBots] = useState<WorkroomBotChoice[] | null>(null);
  const readAt = useRef(0), reading = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!wanted || reading.current || Date.now() - readAt.current < LIST_MS) return;
    reading.current = true;
    botsRequest(undefined, 8_000)
      .then(result => { if (alive.current) setBots(workroomBotChoices(result?.bots)); })
      // No bot API (an older host) or no profile: the menu simply has no bots.
      .catch(() => { if (alive.current) setBots(current => current ?? []); })
      .finally(() => { readAt.current = Date.now(); reading.current = false; });
  }, [wanted]);
  return bots;
}
