import {BOT_ID_PATTERN} from './agentstozBotContract';
import {threadId} from './workroomThreadProtocol';

export type BotChatSendReceipt = {
  botId: string;
  /** A first message uses its request ID as the new conversation ID. */
  conversationId: string | null;
  requestId: string;
};

export const BOT_CHAT_SEND_RECEIPT_PREFIX = 'agentstoz.bot-send.v1.';
const MAX_PENDING = 32;
const unreadable = '보관한 봇 전송 기록을 읽지 못했습니다. 현재 대화를 먼저 확인하세요.';
const storageKey = (receipt: BotChatSendReceipt,prefix:string) => prefix + receipt.botId + '.' + receipt.requestId;
export const sentConversationId = (receipt: BotChatSendReceipt) => receipt.conversationId ?? receipt.requestId;

function validReceipt(value: unknown): value is BotChatSendReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const row = value as Record<string, unknown>;
  return typeof row.botId === 'string' && BOT_ID_PATTERN.test(row.botId)
    && typeof row.requestId === 'string' && /^msg_[0-9a-f]{32}$/.test(row.requestId)
    && (row.conversationId === null || threadId(row.conversationId));
}

function read(storage: Storage, key: string,prefix:string): BotChatSendReceipt | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  try {
    if (raw.length > 512) throw new Error();
    const receipt: unknown = JSON.parse(raw);
    if (!validReceipt(receipt) || storageKey(receipt,prefix) !== key) throw new Error();
    return receipt;
  } catch { throw new Error(unreadable); }
}

export function botChatSendReceipts(storage: Storage,prefix=BOT_CHAT_SEND_RECEIPT_PREFIX): BotChatSendReceipt[] {
  const rows: BotChatSendReceipt[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const receipt = read(storage, key,prefix);
    if (receipt) rows.push(receipt);
  }
  return rows;
}

export function rememberBotChatSend(storage: Storage, receipt: BotChatSendReceipt,prefix=BOT_CHAT_SEND_RECEIPT_PREFIX): BotChatSendReceipt[] {
  if (!validReceipt(receipt)) throw new Error('봇 전송 번호를 확인하지 못했습니다.');
  const key = storageKey(receipt,prefix), prior = read(storage, key,prefix);
  if (prior && prior.conversationId !== receipt.conversationId) throw new Error(unreadable);
  const rows = botChatSendReceipts(storage,prefix);
  if (prior) return rows;
  if (rows.some(row => row.botId === receipt.botId
    && (row.conversationId === receipt.conversationId || sentConversationId(row) === receipt.conversationId))) {
    throw new Error('이 대화의 앞선 전송 결과를 먼저 확인하세요.');
  }
  if (rows.length >= MAX_PENDING) throw new Error('결과 확인이 필요한 봇 메시지를 먼저 확인하세요.');
  // Store only the exact request and destination identities. The message stays in the bot's encrypted host history.
  storage.setItem(key, JSON.stringify(receipt));
  return [...rows, receipt];
}

export function forgetBotChatSend(storage: Storage, receipt: BotChatSendReceipt,prefix=BOT_CHAT_SEND_RECEIPT_PREFIX): BotChatSendReceipt[] {
  const key = storageKey(receipt,prefix), current = read(storage, key,prefix);
  if (current?.conversationId === receipt.conversationId) storage.removeItem(key);
  return botChatSendReceipts(storage,prefix);
}
