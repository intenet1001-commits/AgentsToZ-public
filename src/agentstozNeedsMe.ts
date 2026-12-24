import type {AgentsToZBotRoutine} from './agentstozBotRoutines';
import type {BotConversationSummary} from './agentstozBotConversations';
import {opsSentPhase,type OpsSentFanout,type OpsSentRequest} from './opsSentLedgerModel';
import {fanoutDeviceView,fanoutView,requestView,ROOM_POLL_WINDOW_MS,ROOM_SENDING_GRACE_MS,roomMineText,subjectParticle} from './agentstozRoomsTimeline';
import {communityDeviceShortName} from './workroomDeviceLabel';

/**
 * 「확인 필요」 in the 「아젠투지 대화」 window (Mac only, 2026-12-17): everything that waits for the person, in one place.
 *
 * Read only. An item says what happened and opens the place where the person acts — the device room's row, 전체방's
 * question, the bot conversation or the bot's routines. It never checks, resends or answers anything itself: a request
 * whose outcome is unknown is never sent again by itself (CLAUDE.md), and here not even by a press.
 *
 * Sources are what the window already reads (the sending ledger summaries) plus the bot host's own lists. Browser-safe.
 */
export type NeedsMeKind='request'|'fanout'|'conversation'|'routine';
export type NeedsMeOpen=
  | {kind:'request';deviceId:string;requestId:string}
  | {kind:'fanout';fanoutId:string}
  | {kind:'conversation';botId:string;conversationId:string}
  | {kind:'routine';botId:string;routineId:string};
export interface NeedsMeItem {
  /** Stable across reads (the same request, fan-out, conversation or routine). */
  key:string;kind:NeedsMeKind;
  /** One plain line: who, and what state. */
  title:string;
  /** What happened and what the person can do, in plain Korean. */
  detail:string;
  /** The words the person wrote (or the title they gave), shortened. Empty when there are none. */
  quote:string;
  /** When it last changed, ms. */
  at:number;
  open:NeedsMeOpen;
  /** The button's words: where it goes, never what it does there. */
  openLabel:string;
}
export interface NeedsMeBot {
  botId:string;name:string;
  conversations:readonly BotConversationSummary[];
  routines:readonly AgentsToZBotRoutine[];
}
/** A bot conversation left at 「확인 필요」 stops being listed after a week; its own list still shows it. */
export const NEEDS_ME_BOT_WINDOW_MS=7*24*60*60_000;
export const NEEDS_ME_MAX=60;
const QUOTE_MAX=80;

const quote=(text:string)=>{
  const line=text.replace(/\s+/g,' ').trim();
  return [...line].length>QUOTE_MAX?[...line].slice(0,QUOTE_MAX-1).join('').trimEnd()+'…':line;
};
const short=(displayName:string)=>communityDeviceShortName(displayName)||'다른 기기';

/** Whether one sent request waits for the person (and so whether the ledger row needs looking at). */
export function requestNeedsMe(row:OpsSentRequest,now:number):boolean{
  // Older rows are not read by anything any more and no longer count as open (agentstozRooms.ts); the same day here.
  if(row.createdAt<now-ROOM_POLL_WINDOW_MS)return false;
  if(row.receipt)return row.receipt.state==='needs-attention'||row.receipt.state==='unknown';
  const phase=opsSentPhase(row);
  if(phase==='unknown'||phase==='not-found')return true;
  // Written ahead of a submit that never came back: unknown once no call can still be in flight.
  return phase==='sending'&&row.updatedAt<=now-ROOM_SENDING_GRACE_MS;
}

function requestItem(row:OpsSentRequest,now:number,present:ReadonlySet<string>):NeedsMeItem{
  const view=requestView(row,now,{present:present.has(row.deviceId)}),name=short(row.displayName);
  const state=row.receipt?.state;
  const title=state==='needs-attention'?`${name}${subjectParticle(name)} 확인 화면에서 기다립니다`
    :state==='unknown'?`${name}도 결과를 확정하지 못했습니다`
    :`${name}에 맡긴 작업 · ${view.label}`;
  const detail=view.note??'같은 요청 ID로 확인하세요. 새 작업으로 보내지 마세요.';
  return {key:'request:'+row.requestId,kind:'request',title,detail,quote:quote(roomMineText(row.text)),at:row.updatedAt,
    open:{kind:'request',deviceId:row.deviceId,requestId:row.requestId},openLabel:'기기 방에서 보기'};
}

const FANOUT_ATTENTION=new Set(['접수 미확정','상대 기기에 없음']);
function fanoutItem(fanout:OpsSentFanout,now:number):NeedsMeItem|null{
  if(fanout.createdAt<now-ROOM_POLL_WINDOW_MS)return null;
  const base={key:'fanout:'+fanout.fanoutId,kind:'fanout' as const,quote:quote(fanout.question),at:fanout.updatedAt,
    open:{kind:'fanout' as const,fanoutId:fanout.fanoutId},openLabel:'전체방에서 보기'};
  if(!fanout.asked){
    const view=fanoutView(fanout,now);
    // A write-ahead still in flight, a definite refusal or a send that never left: nothing waits for the person.
    if(view.label!=='접수 미확정'&&view.label!=='보내다 멈춤 · 결과 확인 전')return null;
    return {...base,title:`전체방 질문 · ${view.label}`,detail:view.note??'같은 질문의 결과를 확인하세요.'};
  }
  const waiting=fanout.devices.flatMap(device=>{
    const state=device.receipt?.state;
    const label=state==='needs-attention'?'확인 화면에서 기다림':state==='unknown'?'결과를 확정하지 못함'
      :device.receipt?null:FANOUT_ATTENTION.has(fanoutDeviceView(device).label)?fanoutDeviceView(device).label:null;
    return label?[`${short(device.displayName)}: ${label}`]:[];
  });
  if(!waiting.length)return null;
  return {...base,title:`전체방 질문 · ${waiting.length}대 확인 필요`,
    detail:`${waiting.join(' · ')}. 전체방의 기기별 줄에서 같은 요청으로 확인하세요.`};
}

const CONVERSATION_TEXT:Record<string,{title:string;detail:string}>={
  'needs-answer':{title:'봇이 답을 기다립니다',detail:'봇이 터미널에서 답이나 승인을 기다립니다. 대화를 열고 「터미널에서 답하기」로 답하세요.'},
  unknown:{title:'봇 대화 결과 확인 필요',detail:'봇에게 보냈는지, 또는 봇이 끝냈는지 확인하지 못했습니다. 같은 요청은 자동으로 다시 보내지 않습니다. 대화를 열어 확인하세요.'},
};
const isoTime=(value:string)=>{const at=Date.parse(value);return Number.isFinite(at)?at:0;};

/**
 * The 「확인 필요」 list, newest first. `presentDevices`: the device IDs now in the community list, so a row of a device that
 * left says it resumes when the device is back (requestView).
 */
export function needsMeItems(input:{requests:readonly OpsSentRequest[];fanouts:readonly OpsSentFanout[];bots?:readonly NeedsMeBot[];
  presentDevices?:ReadonlySet<string>;now:number}):NeedsMeItem[]{
  const {now}=input,present=input.presentDevices??new Set<string>();
  const items:NeedsMeItem[]=[];
  const seen=new Set<string>();
  for(const row of input.requests){
    if(seen.has(row.requestId)||!requestNeedsMe(row,now))continue;
    seen.add(row.requestId);items.push(requestItem(row,now,present));
  }
  const fanoutSeen=new Set<string>();
  for(const fanout of input.fanouts){
    if(fanoutSeen.has(fanout.fanoutId))continue;fanoutSeen.add(fanout.fanoutId);
    const item=fanoutItem(fanout,now);if(item)items.push(item);
  }
  for(const bot of input.bots??[]){
    for(const conversation of bot.conversations){
      const text=CONVERSATION_TEXT[conversation.state],at=isoTime(conversation.updatedAt);
      if(!text||at<now-NEEDS_ME_BOT_WINDOW_MS)continue;
      items.push({key:`conversation:${bot.botId}:${conversation.id}`,kind:'conversation',title:`${bot.name} · ${text.title}`,detail:text.detail,
        quote:quote(conversation.title||'제목 없는 대화'),at,open:{kind:'conversation',botId:bot.botId,conversationId:conversation.id},openLabel:'대화 열기'});
    }
    for(const routine of bot.routines){
      if(routine.state!=='needs-human'||routine.botId!==bot.botId)continue;
      items.push({key:'routine:'+routine.id,kind:'routine',title:`${bot.name} 루틴이 멈췄습니다`,
        detail:routine.reason||'루틴이 사람의 확인을 기다립니다. 대화를 확인한 뒤 루틴을 다시 켜세요.',
        quote:quote(routine.title||'아젠투지봇 루틴'),at:routine.updatedAt,open:{kind:'routine',botId:bot.botId,routineId:routine.id},openLabel:'루틴 열기'});
    }
  }
  return items.sort((a,b)=>b.at-a.at||a.key.localeCompare(b.key)).slice(0,NEEDS_ME_MAX);
}
