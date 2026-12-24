import {MOBILE_BOT_CHAT_PERMISSION} from './mobileBotChatProtocol';
/**
 * 아젠투지봇 대화 창의 대화 기록 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.2–11.3).
 *
 * A conversation is chat bubbles over the bot's own Workroom session — the same way Workroom threads work, but in its
 * own encrypted journal file, so an older host never reopens a bot conversation as an ordinary Workroom (that would drop
 * a `read` bot's restricted launch). Sending records the person's message first and writes it after; an outcome the host
 * cannot prove stays 「확인 필요」 and is never sent again by itself.
 *
 * Replies come from the host's exact end-of-turn transcript evidence (src/aiTerminalActivity.ts), never from scraping the
 * screen. A CLI waiting on an approval shows up as a question the person answers in the terminal. When the bot has no
 * running session for its current settings, the next message opens one through the bot host with a short recap of this
 * conversation in the same first request.
 */
import {createHash, randomUUID} from 'node:crypto';
import {workroomTurnResultText} from './aiTerminalActivity';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {AiTerminalEffectGate} from './aiTerminalService';
import {AgentsToZBotError, type AgentsToZBot} from './agentstozBotContract';
import {botMemoryNearMiss} from './agentstozBotMemory';
import {sharedThreadTextParts} from './workroomThreadGroup';
import {threadId, workroomThreadText, type WorkroomThreadMessage, type WorkroomThreadSummary} from './workroomThreadProtocol';
import type {StoredWorkroomThread, WorkroomThreadStore} from './workroomThreadStore';

export const BOT_CONVERSATIONS_FILE = 'agentstoz-bot-conversations.v1.sqlite';
const OWNER = 'local';
/** Bubbles one read returns, and the recap a new session gets. */
export const BOT_CONVERSATION_PAGE = 60;
export const BOT_CONVERSATION_RECAP_BYTES = 4_000;
/** Claude and Codex leave an exact end-of-turn record; Hermes and agy answer only in the terminal. */
export const botRepliesInChat = (agent: string) => agent === 'claude' || agent === 'codex';

type Session = {id: string; targetId: string; agent: string};
export type BotConversationDeps = {
  store: WorkroomThreadStore;
  bot(botId: string): AgentsToZBot | null;
  /** The bot's running session for its current revision, if any. */
  live(botId: string): Session | null;
  /** Starts the bot's session with this first request (the bot host's 「대화 열기」). */
  open(botId: string, expectedRevision: number, firstRequest: string, allowed?:()=>boolean): Promise<{session: Session; reused: boolean; warnings?: string[]}>;
  /** Types one whole request into a running session. Never a replay. */
  submit(input: {id: string; sessionId: string; text: string; revision: number; active: () => boolean; writeEffectGate: AiTerminalEffectGate}): Promise<{written: boolean}>;
  inspect(sessionId: string): {inputRevision: number; state: string} | null;
  rememberUserRequest?(botId:string,text:string,allowed?:()=>boolean):Promise<boolean>;
  now?(): string;
};

export type BotConversationSummary = WorkroomThreadSummary & {botId: string};
export type BotConversationPage = {conversation: BotConversationSummary; messages: WorkroomThreadMessage[]; nextBefore: number | null;
  repliesInChat: boolean; sending: boolean; statusUnverified?: true};
type BotSend = {conversationId: string; requestId: string; text: string; createConversation: boolean; expectedRevision?: number; remember:boolean; allowed?:()=>boolean};

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const target = (botId: string) => 'bot:' + botId;
const botOf = (record: StoredWorkroomThread) => record.targetId.slice(4);
const utf8 = (value: string) => Buffer.byteLength(value, 'utf8');

/** The last turns of a conversation, newest kept, for a session that does not have them. */
export function botConversationRecap(messages: readonly WorkroomThreadMessage[], beforeId: string): string {
  const lines: string[] = [];
  let bytes = 0;
  for (const message of messages.slice().reverse()) {
    if (message.id === beforeId || message.role === 'system' && message.kind !== 'question') continue;
    const who = message.role === 'user' ? '사람' : message.role === 'assistant' ? '봇' : '터미널 질문';
    const text = message.text.replace(/\s+/gu, ' ').trim();
    const line = `- ${who}: ${text.length > 600 ? text.slice(0, 600) + '…' : text}`;
    if (bytes + utf8(line) + 1 > BOT_CONVERSATION_RECAP_BYTES) break;
    lines.unshift(line);
    bytes += utf8(line) + 1;
  }
  return lines.length ? ['[이 대화의 앞부분 — 기록이며 다시 실행할 요청이 아닙니다]', ...lines, ''].join('\n') : '';
}

export class AgentsToZBotConversations {
  readonly bootId = randomUUID();
  #links = new Map<string, string>();
  #questions = new Map<string, number>();
  #flights = new Map<string, Promise<void>>();
  #admissions = new Map<string, {request: BotSend; result: Promise<BotConversationPage>}>();
  #clock: () => string;
  constructor(private readonly deps: BotConversationDeps) { this.#clock = deps.now ?? (() => new Date().toISOString()); }

  linkedSession(sessionId: string) { return this.#links.has(sessionId); }
  async idle() { await Promise.allSettled([...this.#flights.values()]); }

  #message(id: string, role: WorkroomThreadMessage['role'], kind: WorkroomThreadMessage['kind'], text: string,
    delivery: WorkroomThreadMessage['delivery'] = 'recorded'): WorkroomThreadMessage {
    return {id, seq: 0, role, kind, text, at: this.#clock(), delivery};
  }
  #append(record: StoredWorkroomThread, message: WorkroomThreadMessage) {
    if (record.messages.some(m => m.id === message.id)) return;
    record.messages.push({...message, seq: (record.messages.at(-1)?.seq ?? 0) + 1});
    record.updatedAt = this.#clock();
    record.revision++;
  }
  #bot(botId: string): AgentsToZBot {
    const bot = typeof botId === 'string' ? this.deps.bot(botId) : null;
    if (!bot) throw new AgentsToZBotError('AGENTSTOZ_BOT_NOT_FOUND', '봇을 찾지 못했습니다. 목록을 새로고침하세요.', 404);
    return bot;
  }
  async #record(botId: string, conversationId: unknown): Promise<StoredWorkroomThread> {
    const record = threadId(conversationId) ? await this.deps.store.get(conversationId) : null;
    if (!record || record.targetId !== target(botId) || record.owner !== OWNER)
      throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND', '대화를 찾지 못했습니다. 목록을 새로고침하세요.', 404);
    return record;
  }
  #summary(record: StoredWorkroomThread): BotConversationSummary {
    const {id, title, agent, sessionId, state, revision, createdAt, updatedAt} = record;
    const foreignExecution = record.bootId !== this.bootId && ['starting', 'running', 'needs-answer'].includes(state);
    return {id, title, agent, sessionId, state: foreignExecution ? 'unknown' : state, revision, createdAt, updatedAt, botId: botOf(record)};
  }
  #page(record: StoredWorkroomThread, before?: number): BotConversationPage {
    const rows = record.messages.filter(m => before === undefined || m.seq < before), kept = rows.slice(-BOT_CONVERSATION_PAGE);
    const conversation = this.#summary(record);
    return {conversation, messages: kept, nextBefore: kept.length && rows[0]!.seq < kept[0]!.seq ? kept[0]!.seq : null,
      repliesInChat: botRepliesInChat(this.deps.bot(botOf(record))?.brain.agent ?? record.agent),
      sending: this.#flights.has(botOf(record) + '\0' + record.id),
      ...(conversation.state !== record.state ? {statusUnverified: true as const} : {})};
  }

  async list(botId: string): Promise<BotConversationSummary[]> {
    this.#bot(botId);
    return (await this.deps.store.list(target(botId), OWNER)).slice(0, 20).map(record => this.#summary(record));
  }

  /** A read may report an unobserved execution without changing another host's durable conversation. */
  async read(botId: string, conversationId: unknown, before?: unknown): Promise<BotConversationPage> {
    this.#bot(botId);
    const record = await this.#record(botId, conversationId);
    if (before !== undefined && !(Number.isSafeInteger(before) && Number(before) > 0))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '대화 위치를 확인하세요.');
    return this.#page(record, before as number | undefined);
  }

  /**
   * One message from the window. The same requestId with the same text answers the stored conversation again; it is
   * never written a second time. A new conversation takes the requestId as its id.
   */
  async send(input: unknown, source?:'person', allowed?:()=>boolean): Promise<BotConversationPage> {
    if(allowed&&!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    const value = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
    if (!value || Object.keys(value).some(key => !['botId', 'conversationId', 'requestId', 'text', 'expectedRevision'].includes(key))
      || typeof value.botId !== 'string' || !threadId(value.requestId) || value.conversationId !== undefined && !threadId(value.conversationId)
      || value.expectedRevision !== undefined && !(Number.isSafeInteger(value.expectedRevision) && Number(value.expectedRevision) > 0))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '보낼 내용을 확인하세요.');
    let text: string;
    try { text = workroomThreadText(value.text); }
    catch (error) { throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', error instanceof Error ? error.message : '보낼 내용을 확인하세요.'); }
    const bot = this.#bot(value.botId), requestId = value.requestId as string, conversationId = (value.conversationId as string | undefined) ?? requestId;
    const request = {conversationId, requestId, text, createConversation: value.conversationId === undefined, expectedRevision: value.expectedRevision as number | undefined,remember:source==='person',allowed};
    const prior = await this.deps.store.get(conversationId);
    if(allowed&&!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    if (prior) {
      if (this.#alreadyRecorded(prior, bot.botId, request)) return this.#page(prior);
    } else if (!request.createConversation) throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND', '대화를 찾지 못했습니다.', 404);
    const admission = this.#admissions.get(bot.botId);
    if (admission?.request.conversationId === conversationId && admission.request.requestId === requestId) {
      if (admission.request.text !== text) throw new AgentsToZBotError('AGENTSTOZ_BOT_REQUEST_CHANGED', '같은 요청 번호의 내용이 바뀌었습니다. 새로 보내세요.', 409);
      return admission.result;
    }
    if (!bot.enabled) throw new AgentsToZBotError('AGENTSTOZ_BOT_OFF', '꺼진 봇입니다. 아젠투지 설정 → 아젠투지봇에서 켜세요.', 409);
    if (admission || [...this.#flights.keys()].some(id => id.startsWith(bot.botId + '\0')))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_BUSY', '앞 메시지를 봇에게 보내는 중입니다. 잠시 뒤 다시 보내세요.', 409);
    const result = this.#admit(bot, request);
    this.#admissions.set(bot.botId, {request, result});
    try { return await result; }
    finally { this.#admissions.delete(bot.botId); }
  }

  #alreadyRecorded(record: StoredWorkroomThread, botId: string, request: BotSend): boolean {
    if (record.targetId !== target(botId) || record.owner !== OWNER)
      throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND', '대화를 찾지 못했습니다.', 404);
    const message = record.messages.find(m => m.id === request.requestId);
    if (!message) return false;
    if (message.role !== 'user' || message.text !== request.text)
      throw new AgentsToZBotError('AGENTSTOZ_BOT_REQUEST_CHANGED', '같은 요청 번호의 내용이 바뀌었습니다. 새로 보내세요.', 409);
    return true;
  }

  async #admit(bot: AgentsToZBot, request: BotSend): Promise<BotConversationPage> {
    const {conversationId, requestId, text, expectedRevision} = request;
    const at = this.#clock();
    const admission = await this.deps.store.mutate(conversationId, request.allowed??(()=>true), current => {
      if (!current) {
        if (!request.createConversation) throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_NOT_FOUND', '대화를 찾지 못했습니다.', 404);
        const record: StoredWorkroomThread = {id: conversationId, targetId: target(bot.botId), owner: OWNER, fingerprint: target(bot.botId), bootId: this.bootId,
          intentHash: hash({botId: bot.botId, text}), title: text.replace(/\s+/gu, ' ').trim().slice(0, 80), agent: bot.brain.agent as AiTerminalAgent,
          sessionId: null, state: 'starting', revision: 1, createdAt: at, updatedAt: at, messages: [{...this.#message(requestId, 'user', 'request', text), seq: 1}]};
        return {record, value: {record, inserted: true}};
      }
      if (this.#alreadyRecorded(current, bot.botId, request))
        return {record: current, value: {record: current, inserted: false}, unchanged: true};
      if (expectedRevision !== undefined && current.revision !== expectedRevision)
        throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_CHANGED', '그사이 대화가 바뀌었습니다. 새 답을 확인하고 다시 보내세요.', 409);
      if (current.state === 'closed') throw new AgentsToZBotError('AGENTSTOZ_BOT_CONVERSATION_CLOSED', '닫은 대화입니다. 새 대화를 시작하세요.', 409);
      current.state = 'starting';
      current.bootId = this.bootId;
      this.#append(current, this.#message(requestId, 'user', 'reply', text));
      return {record: current, value: {record: current, inserted: true}};
    });
    // Only the transaction that inserted this request may launch or type it, including across hosts.
    if (!admission.inserted) return this.#page(admission.record);
    const key = bot.botId + '\0' + conversationId;
    const flight = this.#deliver(bot, conversationId, requestId, text,request.remember,request.allowed).finally(() => this.#flights.delete(key));
    this.#flights.set(key, flight);
    void flight.catch(() => {});
    return this.#page(admission.record);
  }

  async #deliver(bot: AgentsToZBot, conversationId: string, requestId: string, text: string,remember:boolean,allowed?:()=>boolean) {
    let written = false, sessionId: string | null = null, inputRevision = 0, problem: string | null = null, warnings: string[] = [];
    const requireAllowed=()=>{if(allowed&&!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);};
    try {
      const record = (await this.deps.store.get(conversationId))!;
      requireAllowed();
      if(remember&&this.deps.rememberUserRequest){
        try{if(await this.deps.rememberUserRequest(bot.botId,text,allowed))warnings.push('이 봇의 기억에 저장했습니다.');}
        catch{warnings.push('이 봇의 기억에 저장하지 못했습니다. 상단 기억에서 저장 공간과 상태를 확인하세요.');}
      }
      if(remember&&botMemoryNearMiss(text))warnings.push('이 메시지는 봇의 기억에 저장하지 않았습니다. 저장하려면 「기억해: 내용」처럼 콜론을 붙이거나 상단 「기억」에 적으세요.');
      requireAllowed();
      let live = this.deps.live(bot.botId);
      if (!live) {
        const recap = botConversationRecap(record.messages, requestId);
        const opened = await this.deps.open(bot.botId, bot.revision, recap ? recap + '\n[사람의 새 요청]\n' + text : text,allowed);
        sessionId = opened.session.id;
        warnings.push(...(opened.warnings ?? []).filter(w => typeof w === 'string' && w).slice(0, 4));
        if (opened.reused) live = opened.session;
        else {
          this.#link(sessionId, conversationId);
          written = true; // The request rode in the new session's launch arguments.
        }
      }
      if (live) {
        const id = live.id, inspected = this.deps.inspect(id);
        if (!inspected || inspected.state !== 'running') throw Error('봇 세션이 응답하지 않습니다. 터미널에서 상태를 확인하세요.');
        const linkedHere = this.#links.get(id) === conversationId;
        const recap = linkedHere ? '' : botConversationRecap(record.messages, requestId);
        const body = linkedHere ? text : ['[아젠투지봇 대화 창 · 다른 대화로 바뀜] 아래는 앞 요청과 별개인 대화입니다.', recap, text].filter(Boolean).join('\n');
        sessionId = id;
        inputRevision = inspected.inputRevision + 1;
        // Keep the earlier conversation live while the submission waits. Prepare the new row so even a fast reply
        // after the first PTY write has a durable destination while the submission receipt is still on its way.
        await this.deps.store.mutate(conversationId, () => true, current => {
          if (!current) throw Error('대화를 찾을 수 없습니다.');
          if (current.sessionId === id) return {record: current, value: null, unchanged: true};
          this.#recordSession(current, id);
          current.revision++;
          current.updatedAt = this.#clock();
          return {record: current, value: null};
        });
        let attempted = false;
        written = (await this.deps.submit({id: requestId, sessionId: id, text: body, revision: inspected.inputRevision,
          active: () => {
            const current = this.deps.bot(bot.botId);
            return (!allowed||allowed()) && current?.enabled === true && current.revision === bot.revision;
          },
          writeEffectGate: effect => {
            requireAllowed();
            if (!attempted) {
              this.#link(id, conversationId);
              attempted = true;
            }
            return effect();
          }})).written;
      }
    } catch (error) {
      problem = error instanceof AgentsToZBotError || error instanceof Error && /[가-힣]/.test(error.message) ? error.message : '봇에게 보내지 못했습니다.';
    }
    await this.deps.store.mutate(conversationId, () => true, current => {
      if (!current) throw Error('대화를 찾을 수 없습니다.');
      const message = current.messages.find(m => m.id === requestId);
      if (message && message.delivery !== 'written') message.delivery = written ? 'written' : problem && !sessionId ? 'recorded' : 'unknown';
      if (sessionId && current.sessionId !== sessionId) this.#recordSession(current, sessionId);
      const reply = current.completionResult;
      if (current.state !== 'closed' && !(reply && reply.sessionId === sessionId && reply.inputRevision === inputRevision))
        current.state = written ? 'running' : problem && !sessionId ? 'failed' : 'unknown';
      if (warnings.length && !current.messages.some(m => m.id === 'warning_' + requestId))
        this.#append(current, this.#message('warning_' + requestId, 'system', 'notice', warnings.join('\n')));
      if (problem) this.#append(current, this.#message('problem_' + requestId, 'system', 'notice',
        sessionId ? `${problem} 보냈는지 확인하지 못했습니다. 같은 요청을 자동으로 다시 보내지 않습니다.` : `${problem} 봇에게 보내지 않았습니다.`));
      current.revision++;
      current.updatedAt = this.#clock();
      return {record: current, value: null};
    });
  }

  #recordSession(record: StoredWorkroomThread, sessionId: string) {
    if (record.sessionId) record.previousSessions = [...(record.previousSessions ?? []), record.sessionId].slice(-128);
    record.sessionId = sessionId;
  }

  /**
   * What happened to one recorded message (아젠투지봇 루틴, src/agentstozBotRoutines.ts): pending while this process is still
   * sending it, missing when it was never recorded. A message whose send this process did not see end is unknown.
   */
  async delivery(conversationId: string, requestId: string,botId?:string): Promise<'pending' | 'written' | 'recorded' | 'unknown' | 'missing'> {
    if (botId ? this.#flights.has(botId+'\0'+conversationId) : [...this.#flights.keys()].some(key => key.endsWith('\0' + conversationId))) return 'pending';
    if ([...this.#admissions].some(([id,{request}]) => (!botId||id===botId) && request.conversationId === conversationId && request.requestId === requestId)) return 'pending';
    const record = threadId(conversationId) ? await this.deps.store.get(conversationId) : null;
    const message = record?.owner === OWNER && (!botId||record.targetId===target(botId)) ? record.messages.find(m => m.id === requestId && m.role === 'user') : undefined;
    if (!message) return 'missing';
    if (message.delivery === 'written') return 'written';
    const refused = record?.messages.some(entry => entry.id === 'problem_' + requestId && entry.kind === 'notice');
    return message.delivery === 'recorded' && refused ? 'recorded' : 'unknown';
  }

  #link(sessionId: string, conversationId: string) {
    this.#links.set(sessionId, conversationId);
    if (this.#links.size > 256) this.#links.delete(this.#links.keys().next().value!);
  }

  async #linked(sessionId: string): Promise<StoredWorkroomThread | null> {
    const id = this.#links.get(sessionId);
    const record = id ? await this.deps.store.get(id) : null;
    return record && record.sessionId === sessionId ? record : null;
  }

  /** Mirrors a request typed in the bot's terminal. Our own message is matched by its text, never added twice. */
  async prepareInput(sessionId: string, text: string, revision: number): Promise<(() => Promise<void>) | undefined> {
    const plain = text.replace(/\r$/u, '');
    if (!plain.trim() || !this.#links.has(sessionId)) return;
    const record = await this.#linked(sessionId);
    if (!record) return;
    let messageId = `input_${sessionId}_${revision}`;
    await this.deps.store.mutate(record.id, () => true, current => {
      if (!current || current.sessionId !== sessionId) throw Error('봇 세션이 바뀌었습니다.');
      const ours = current.messages.findLast(m => m.role === 'user' && m.delivery !== 'written' && (m.text === plain || plain.endsWith(m.text)));
      if (ours) { messageId = ours.id; return {record: current, value: null, unchanged: true}; }
      if (utf8(plain) > 6_000) return {record: current, value: null, unchanged: true};
      this.#append(current, this.#message(messageId, 'user', 'reply', plain, 'unknown'));
      if (!['closed', 'failed'].includes(current.state)) current.state = 'running';
      return {record: current, value: null};
    });
    return async () => {
      await this.deps.store.mutate(record.id, () => true, current => {
        if (!current || current.sessionId !== sessionId) throw Error('봇 세션이 바뀌었습니다.');
        const message = current.messages.find(m => m.id === messageId);
        if (!message || message.delivery === 'written') return {record: current, value: null, unchanged: true};
        message.delivery = 'written';
        current.revision++;
        current.updatedAt = this.#clock();
        return {record: current, value: null};
      });
    };
  }

  /** An observed approval or choice screen. It is answered in the terminal, never from here. */
  async questionScreen(sessionId: string, rows: readonly string[], revision: number) {
    if (this.#questions.get(sessionId) === revision) return;
    const record = await this.#linked(sessionId);
    if (!record || ['closed', 'failed'].includes(record.state)) return;
    const id = `screen_${sessionId}_${revision}`;
    let bounded = '';
    for (const c of ('봇이 터미널에서 답이나 승인을 기다립니다.\n' + rows.slice(-18).join('\n')).trim()) { if (utf8(bounded + c) > 5_800) break; bounded += c; }
    await this.deps.store.mutate(record.id, () => true, current => {
      if (!current || current.sessionId !== sessionId) throw Error('봇 세션이 바뀌었습니다.');
      if (current.messages.some(m => m.id === id)) return {record: current, value: null, unchanged: true};
      this.#append(current, this.#message(id, 'system', 'question', bounded));
      if (current.state !== 'closed') current.state = 'needs-answer';
      return {record: current, value: null};
    });
    this.#questions.set(sessionId, revision);
  }

  /** The host's exact end-of-turn reply. It cannot confirm an uncertain send or cross a newer input. */
  async completed(sessionId: string, completion: {key: string; resultText: string}, revision: number, active: () => boolean) {
    const text = workroomTurnResultText(completion.resultText);
    if (!text || !active()) return;
    const record = await this.#linked(sessionId);
    if (!record) return;
    const current = () => active() && this.deps.inspect(sessionId)?.inputRevision === revision;
    if (!current()) return;
    await this.deps.store.mutate(record.id, current, saved => {
      if (!saved || saved.sessionId !== sessionId) throw Error('봇 세션이 바뀌었습니다.');
      if (saved.completionResult?.sessionId === sessionId && saved.completionResult.key === completion.key) return {record: saved, value: null, unchanged: true};
      for (const [index, part] of sharedThreadTextParts(text).entries())
        this.#append(saved, this.#message('completion_' + hash([sessionId, completion.key, index]), 'assistant', 'result', part));
      saved.completionResult = {sessionId, inputRevision: revision, key: completion.key};
      if (saved.state !== 'closed') saved.state = 'completed';
      saved.revision++;
      return {record: saved, value: null};
    });
  }

  async ended(sessionId: string) {
    this.#questions.delete(sessionId);
    const record = await this.#linked(sessionId);
    this.#links.delete(sessionId);
    if (!record) return;
    await this.deps.store.mutate(record.id, () => true, current => {
      if (!current || current.sessionId !== sessionId) throw Error('봇 세션이 바뀌었습니다.');
      if (current.messages.some(m => m.id === 'exit_' + sessionId)) return {record: current, value: null, unchanged: true};
      this.#append(current, this.#message('exit_' + sessionId, 'system', 'notice',
        '봇 세션이 끝났습니다. 다음 메시지를 보내면 봇을 새로 열고 이 대화의 최근 기록을 이어 줍니다.'));
      if (['starting', 'running', 'needs-answer'].includes(current.state)) current.state = 'unknown';
      return {record: current, value: null};
    });
  }
}
