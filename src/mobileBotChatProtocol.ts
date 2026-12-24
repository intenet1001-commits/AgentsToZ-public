import {threadId, workroomThreadText, type WorkroomThreadMessage, type WorkroomThreadState} from './workroomThreadProtocol';

export const MOBILE_BOT_CHAT_ACTION = 'bots.chat';
export const MOBILE_BOT_CHAT_FEATURE = 'bot-chat-v1';
export const MOBILE_BOT_CHAT_TARGET = 'own-bot-chat';
export const MOBILE_BOT_CHAT_PERMISSION = 'Mac 연결 설정에서 이 휴대폰에 아젠투지봇 대화 권한과 봇의 프로젝트를 허용하세요.';

export type MobileBotChatRequest =
  | {kind:'availability'}
  | {kind:'list'; offset?:number}
  | {kind:'conversations'; botId:string; offset?:number}
  | {kind:'read'; botId:string; conversationId:string; beforeSeq?:number}
  | {kind:'receipt'; botId:string; conversationId:string; requestId:string}
  | {kind:'send'; botId:string; conversationId?:string; expectedRevision?:number; text:string};

export type MobileBotChatBot = {id:string; name:string; agent:string; enabled:boolean; repliesInChat:boolean};
export type MobileBotChatConversation = {id:string; title:string; revision:number; state:WorkroomThreadState};
export type MobileBotChatMessage = Pick<WorkroomThreadMessage,'id'|'seq'|'role'|'kind'|'text'|'delivery'>;
export type MobileBotChatPage = {conversation:MobileBotChatConversation; messages:MobileBotChatMessage[]; nextBefore:number|null; sending:boolean; terminal?:{targetId:string;sessionId:string}};
export type MobileBotChatDelivery = 'pending'|'written'|'recorded'|'unknown'|'missing';
export type MobileBotChatResult =
  | {kind:'availability'}
  | {kind:'list'; bots:MobileBotChatBot[]; nextOffset:number|null}
  | {kind:'conversations'; conversations:MobileBotChatConversation[]; nextOffset:number|null}
  | {kind:'receipt'; delivery:MobileBotChatDelivery}
  | {kind:'read'|'send'; page:MobileBotChatPage};

const states=['starting','running','needs-answer','completed','failed','unknown','closed'];

function fields(value:unknown, keys:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(key=>keys.includes(key));
}
const position = (value:unknown):value is number => Number.isSafeInteger(value) && Number(value)>0;
const offset = (value:unknown):value is number => Number.isSafeInteger(value) && Number(value)>=0 && Number(value)<=10_000;
const string = (value:unknown,max:number) => typeof value==='string' && value.length<=max;
const listed = (value:unknown, options:string[]) => typeof value==='string' && options.includes(value);

export function normalizeMobileBotChatRequest(value:unknown):MobileBotChatRequest {
  if(fields(value,['kind'])&&value.kind==='availability')return {kind:'availability'};
  if(fields(value,['kind','offset']) && value.kind==='list' && (value.offset===undefined || offset(value.offset)))
    return value as MobileBotChatRequest;
  if(fields(value,['kind','botId','offset']) && value.kind==='conversations' && threadId(value.botId) && (value.offset===undefined || offset(value.offset)))
    return value as MobileBotChatRequest;
  if(fields(value,['kind','botId','conversationId','beforeSeq']) && value.kind==='read' && threadId(value.botId) && threadId(value.conversationId) && (value.beforeSeq===undefined || position(value.beforeSeq)))
    return value as MobileBotChatRequest;
  if(fields(value,['kind','botId','conversationId','requestId']) && value.kind==='receipt' && threadId(value.botId) && threadId(value.conversationId) && threadId(value.requestId))
    return value as MobileBotChatRequest;
  if(fields(value,['kind','botId','conversationId','expectedRevision','text']) && value.kind==='send' && threadId(value.botId)
    && (value.conversationId===undefined ? value.expectedRevision===undefined : threadId(value.conversationId) && position(value.expectedRevision))) {
    workroomThreadText(value.text);
    return value as MobileBotChatRequest;
  }
  throw Error('봇 대화 요청을 확인하세요.');
}

function conversation(value:unknown):boolean {
  return fields(value,['id','title','revision','state']) && threadId(value.id) && string(value.title,80)
    && position(value.revision) && listed(value.state,states);
}

function message(value:unknown):boolean {
  return fields(value,['id','seq','role','kind','text','delivery']) && threadId(value.id) && position(value.seq)
    && listed(value.role,['user','assistant','system']) && listed(value.kind,['request','reply','progress','question','result','notice'])
    && listed(value.delivery,['recorded','written','unknown']) && !!workroomThreadText(value.text);
}

export function normalizeMobileBotChatResult(value:unknown):MobileBotChatResult {
  if(fields(value,['kind'])&&value.kind==='availability')return {kind:'availability'};
  if(fields(value,['kind','bots','nextOffset']) && value.kind==='list' && Array.isArray(value.bots) && value.bots.length<=12
    && value.bots.every(bot=>fields(bot,['id','name','agent','enabled','repliesInChat']) && threadId(bot.id) && string(bot.name,120)
      && listed(bot.agent,['claude','codex','hermes','agy']) && typeof bot.enabled==='boolean' && typeof bot.repliesInChat==='boolean')
    && (value.nextOffset===null || position(value.nextOffset))) return value as MobileBotChatResult;
  if(fields(value,['kind','conversations','nextOffset']) && value.kind==='conversations' && Array.isArray(value.conversations)
    && value.conversations.length<=12 && value.conversations.every(conversation) && (value.nextOffset===null || position(value.nextOffset)))
    return value as MobileBotChatResult;
  if(fields(value,['kind','delivery']) && value.kind==='receipt' && listed(value.delivery,['pending','written','recorded','unknown','missing']))
    return value as MobileBotChatResult;
  if(fields(value,['kind','page']) && (value.kind==='read'||value.kind==='send')
    && fields(value.page,['conversation','messages','nextBefore','sending','terminal']) && conversation(value.page.conversation)
    && Array.isArray(value.page.messages) && value.page.messages.length<=12 && value.page.messages.every(message)
    && (value.page.terminal===undefined || fields(value.page.terminal,['targetId','sessionId']) && threadId(value.page.terminal.targetId) && threadId(value.page.terminal.sessionId))
    && (value.page.nextBefore===null || position(value.page.nextBefore)) && typeof value.page.sending==='boolean')
    return value as MobileBotChatResult;
  throw Error('봇 대화 응답을 확인하세요.');
}
