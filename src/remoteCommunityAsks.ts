import {opsRequestText} from './opsRequestProtocol';
import type {RowTone} from './agentstozRoomsTimeline';

/**
 * 「모든 OPS에 묻기」 in the phone's 전체방 (2026-11-09, 「전체방 대화창은 없는거같은데 모바일에서」 → 「Mac과 똑같이」). The Mac's
 * 전체방 has one composer, 「모든 OPS에 묻기」 (docs/claude/community.md); the phone had none. Now the phone asks through the
 * connected Mac: `community.ask` runs that Mac's own fan-out — the same `ops-action ask` its 「아젠투지 대화」 window sends
 * (src/opsRequestDispatch.ts) — and `community.asks` reads that Mac's newest fan-outs from its sent ledger, each device's line
 * worded as the Mac window words it (`fanoutView`/`fanoutDeviceView`). A fan-out is one ordinary OPS request per device under
 * IDs derived from the fan-out ID, so asking again under the same ID never makes a second task anywhere.
 *
 * No capability flag (the extended list is full at 16): like `usage.weekly`, a Mac that predates these actions refuses
 * `community.asks` with its strict request check, and the composer stays hidden for that Mac. The card and summary DTOs are
 * untouched. Browser-safe (the portal bundles it): the Mac's builder is src/remoteCommunityAsksHost.ts.
 */
export const REMOTE_COMMUNITY_ASK_ACTION='community.ask' as const;
export const REMOTE_COMMUNITY_ASKS_ACTION='community.asks' as const;
export type RemoteCommunityAskAction=typeof REMOTE_COMMUNITY_ASK_ACTION|typeof REMOTE_COMMUNITY_ASKS_ACTION;
/** The newest fan-outs the phone sees; their answers are cut short to fit one answer of the phone's 8,500 bytes. */
export const REMOTE_COMMUNITY_ASKS_LIMIT=3;
/**
 * The phone's question: within the Mac's fan-out size (src/agentstozRoomsTimeline.ts `ROOM_FANOUT_MAX_BYTES`, ~9.9 KB) and
 * small enough that the whole request fits the phone's 8,500-byte envelope. About a thousand Korean characters.
 */
export const REMOTE_COMMUNITY_ASK_MAX_BYTES=3000;
/** The Mac asks at most this many devices per question (src/agentstozRoomsTimeline.ts `ROOM_FANOUT_MAX_DEVICES`). */
export const REMOTE_COMMUNITY_ASK_MAX_DEVICES=8;
export const REMOTE_COMMUNITY_ASK_MAX_SKIPPED=16;
/** The Mac window's placeholder, word for word (src/AgentsToZRoomsApp.tsx 「rooms-hall-ask」). */
export const REMOTE_COMMUNITY_ASK_HINT='각 기기 OPS가 자기 장기기억과 git 기록으로 답합니다 · 고치지 말고 읽기만 하도록 요청합니다';
/** The Mac window's line above its composer, word for word. */
export const REMOTE_COMMUNITY_ASK_COST=`물을 수 있는 Mac마다 OPS 작업을 하나씩 시작해(최대 ${REMOTE_COMMUNITY_ASK_MAX_DEVICES}대) 기기별 답을 받습니다. 각 기기의 AI 사용량이 듭니다.`;
export const REMOTE_COMMUNITY_ASK_SEND='모든 OPS에 묻기';
/** 전체방's line under the box once the connected Mac takes questions (the older Mac keeps REMOTE_COMMUNITY_READ_ONLY_NOTE). */
export const REMOTE_COMMUNITY_ASK_NOTE='전체방은 기기들이 남긴 글과 「모든 OPS에 묻기」의 기기별 답을 봅니다. 프로젝트 작업은 「작업 맡기기」에서 맡깁니다.';
export const REMOTE_COMMUNITY_ASK_CUT='일부만 보입니다 · 전체는 Mac의 「아젠투지 대화」 전체방에서 확인하세요.';
/** Asks a phone may send a minute (src/mobileWorkspaceGateway.ts): each one starts an OPS task on every Mac it reaches. */
export const REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE=6;
export const REMOTE_COMMUNITY_ASK_RATE_LIMITED='모든 OPS에 너무 자주 물었습니다. 잠시 후 다시 물어 주세요.';
/** A receiver would fan out from itself: the phone asks only through the Mac it is connected to. */
export const REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL='「모든 OPS에 묻기」는 연결한 Mac에서만 보냅니다. 휴대폰이 연결한 Mac의 아젠투지 대화에서 물어 주세요.';

export interface RemoteCommunityAskDevice {name:string;label:string;tone:RowTone;result?:string;evidence?:string;note?:string;cut?:true}
export interface RemoteCommunityAskSkip {name:string;message:string}
export interface RemoteCommunityAsk {
  fanoutId:string;question:string;at:number;label:string;tone:RowTone;note?:string;
  /** No later read can change it: the phone stops reading for this one. */
  settled:boolean;
  /** 「같은 질문 다시 보내기」 as the Mac window offers it (same fanoutId and question). False when the question was cut here. */
  canResend:boolean;
  questionCut?:true;
  devices:RemoteCommunityAskDevice[];skipped:RemoteCommunityAskSkip[];
}
export interface RemoteCommunityAsks {asks:RemoteCommunityAsk[]}

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TONES:ReadonlySet<string>=new Set<RowTone>(['pending','ok','warn','danger','muted']);
const CONTROL=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const fail=():never=>{throw new Error('모든 OPS에 묻기 응답 형식이 올바르지 않습니다.');};
function record(value:unknown,allowed:readonly string[]):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))return fail();
  return value as Record<string,unknown>;
}
function text(value:unknown,max:number):string{
  if(typeof value!=='string'||value.length>max||CONTROL.test(value))return fail();
  return value;
}
function optional(value:unknown,max:number):string|undefined{return value===undefined?undefined:text(value,max);}
function tone(value:unknown):RowTone{return typeof value==='string'&&TONES.has(value)?value as RowTone:fail();}
function flag(value:unknown):true|undefined{if(value===undefined)return undefined;return value===true?true:fail();}

export function isRemoteCommunityAskAction(action:unknown):action is RemoteCommunityAskAction{
  return action===REMOTE_COMMUNITY_ASK_ACTION||action===REMOTE_COMMUNITY_ASKS_ACTION;
}
export const isRemoteCommunityFanoutId=(value:unknown):value is string=>typeof value==='string'&&UUID.test(value);
/** The question as the Mac window takes it: natural language, within the phone's size. Throws on anything else. */
export function remoteCommunityAskQuestion(value:unknown):string{return opsRequestText(value,REMOTE_COMMUNITY_ASK_MAX_BYTES);}

/** The phone's strict read of a `community.ask`/`community.asks` answer: unknown keys, tones or sizes refuse the whole answer. */
export function normalizeRemoteCommunityAsks(value:unknown):RemoteCommunityAsks{
  const v=record(value,['asks']);
  if(!Array.isArray(v.asks)||v.asks.length>REMOTE_COMMUNITY_ASKS_LIMIT)return fail();
  const seen=new Set<string>();
  const asks=v.asks.map((item):RemoteCommunityAsk=>{
    const a=record(item,['fanoutId','question','at','label','tone','note','settled','canResend','questionCut','devices','skipped']);
    if(!isRemoteCommunityFanoutId(a.fanoutId)||seen.has(a.fanoutId))return fail();
    seen.add(a.fanoutId);
    if(!Number.isSafeInteger(a.at)||(a.at as number)<0||typeof a.settled!=='boolean'||typeof a.canResend!=='boolean')return fail();
    if(!Array.isArray(a.devices)||a.devices.length>REMOTE_COMMUNITY_ASK_MAX_DEVICES||!Array.isArray(a.skipped)||a.skipped.length>REMOTE_COMMUNITY_ASK_MAX_SKIPPED)return fail();
    const devices=a.devices.map((entry):RemoteCommunityAskDevice=>{
      const d=record(entry,['name','label','tone','result','evidence','note','cut']);
      const result=optional(d.result,2000),evidence=optional(d.evidence,1000),note=optional(d.note,1500),cut=flag(d.cut);
      return {name:text(d.name,80),label:text(d.label,120),tone:tone(d.tone),...(result!==undefined?{result}:{}),...(evidence!==undefined?{evidence}:{}),
        ...(note!==undefined?{note}:{}),...(cut?{cut}:{})};
    });
    const skipped=a.skipped.map((entry):RemoteCommunityAskSkip=>{const s=record(entry,['name','message']);return {name:text(s.name,80),message:text(s.message,400)};});
    const note=optional(a.note,1500),questionCut=flag(a.questionCut);
    if(questionCut&&a.canResend)return fail();
    return {fanoutId:a.fanoutId,question:text(a.question,1200),at:a.at as number,label:text(a.label,120),tone:tone(a.tone),...(note!==undefined?{note}:{}),
      settled:a.settled,canResend:a.canResend,...(questionCut?{questionCut}:{}),devices,skipped};
  });
  return {asks};
}
