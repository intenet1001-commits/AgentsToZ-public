import {botRepliesInChat,type AgentsToZBotConversations,type BotConversationPage,type BotConversationSummary} from './agentstozBotConversations';
import type {AgentsToZBot} from './agentstozBotContract';
import {stripTerminalControls} from './terminalPlainText';
import {clipWorkroomReplyText,WORKROOM_REPLY_TEXT_BYTES,workroomReplyWireBytes} from './workroomLastReplyProtocol';
import {workroomThreadText} from './workroomThreadProtocol';
import {MOBILE_BOT_CHAT_PERMISSION,type MobileBotChatConversation,type MobileBotChatPage,type MobileBotChatRequest,type MobileBotChatResult} from './mobileBotChatProtocol';

type BotChatBot = Pick<AgentsToZBot,'botId'|'name'|'brain'|'scope'|'enabled'>;
const listSize=12;
const encoder=new TextEncoder();
const decoder=new TextDecoder();
const partialNotice='\n[휴대폰에서 일부만 표시됩니다.]';

function mobileMessageText(text:string):string {
  try { return workroomThreadText(text); }
  catch {
    // Mirrored terminal messages predate the mobile wire budget. Only the mobile projection is shortened.
    const plain=decoder.decode(encoder.encode(stripTerminalControls(text)));
    if(!plain)return '[휴대폰에서 표시할 수 없는 터미널 메시지입니다.]';
    const {text:visible,truncated}=clipWorkroomReplyText(plain,WORKROOM_REPLY_TEXT_BYTES-workroomReplyWireBytes(partialNotice));
    return truncated ? visible+partialNotice : visible;
  }
}

function summary({id,title,revision,state}:BotConversationSummary):MobileBotChatConversation {
  return {id,title,revision,state};
}

function pageView({conversation,messages,nextBefore,sending,statusUnverified}:BotConversationPage,controlId?:string):MobileBotChatPage {
  const page:MobileBotChatPage={conversation:summary(conversation),messages:[],nextBefore,sending};
  if(controlId&&conversation.sessionId&&!statusUnverified&&['running','needs-answer','completed'].includes(conversation.state))
    page.terminal={targetId:controlId,sessionId:conversation.sessionId};
  const recent=messages.slice(-listSize);
  let bytes=2; // JSON array brackets.
  for(let i=recent.length-1;i>=0;i--){
    const {id,seq,role,kind,text,delivery}=recent[i]!;
    const row={id,seq,role,kind,text:mobileMessageText(text),delivery};
    bytes+=encoder.encode(JSON.stringify(row)).length+(page.messages.length?1:0);
    if(bytes>7100)break;
    page.messages.unshift(row);
  }
  if(page.messages.length<messages.length)page.nextBefore=page.messages[0]?.seq??nextBefore;
  return page;
}

export function createMobileBotChatHost(deps:{
  bot(id:string):BotChatBot|null;
  list():Promise<readonly BotChatBot[]>;
  opsTarget():string|null;
  conversations:Pick<AgentsToZBotConversations,'list'|'read'|'send'|'delivery'>;
}) {
  return async(request:MobileBotChatRequest,requestId:string,controlIds:ReadonlyMap<string,string>,allowed:()=>boolean):Promise<MobileBotChatResult>=>{
    const controlId=(bot:BotChatBot|null)=>{
      if(!bot)return undefined;
      const target=bot.scope.kind==='project'?bot.scope.projectId:deps.opsTarget();
      return target&&allowed()?controlIds.get(target):undefined;
    };
    if(!allowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    if(request.kind==='availability')return {kind:'availability'};
    if(request.kind==='list'){
      const bots=(await deps.list()).filter(controlId);
      const offset=request.offset??0;
      return {kind:'list',bots:bots.slice(offset,offset+listSize).map(bot=>({
        id:bot.botId,name:bot.name,agent:bot.brain.agent,enabled:bot.enabled,repliesInChat:botRepliesInChat(bot.brain.agent),
      })),nextOffset:offset+listSize<bots.length?offset+listSize:null};
    }
    const {botId}=request;
    const expectedTarget=controlId(deps.bot(botId));
    const stillAllowed=()=>!!expectedTarget&&controlId(deps.bot(botId))===expectedTarget;
    if(!stillAllowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    if(request.kind==='conversations'){
      const rows=await deps.conversations.list(botId);
      if(!stillAllowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
      const offset=request.offset??0;
      return {kind:'conversations',conversations:rows.slice(offset,offset+listSize).map(summary),
        nextOffset:offset+listSize<rows.length?offset+listSize:null};
    }
    if(request.kind==='receipt'){
      const delivery=await deps.conversations.delivery(request.conversationId,request.requestId,botId);
      if(!stillAllowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
      return {kind:'receipt',delivery};
    }
    const page=request.kind==='read'
      ?await deps.conversations.read(botId,request.conversationId,request.beforeSeq)
      :await deps.conversations.send({botId,requestId,text:request.text,...(request.conversationId?{conversationId:request.conversationId,expectedRevision:request.expectedRevision}:{})},'person',stillAllowed);
    if(!stillAllowed())throw Error(MOBILE_BOT_CHAT_PERMISSION);
    return {kind:request.kind,page:pageView(page,expectedTarget)};
  };
}
