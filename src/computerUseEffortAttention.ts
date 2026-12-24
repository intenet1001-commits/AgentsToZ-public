/**
 * 「앱 에포트 자동 조절」 주의 장부 (effort coverage audit slice 1, 2026-12-12).
 *
 * The desktop effort workflow used to drop its refusals and holds silently: a boundary refused because the Control main link
 * had closed (an app update) reached only the asking AI's tool result, and nobody told the person (the Paseo incident,
 * 2026-12-12). This module names every refusal and hold with a code, says it in one sentence a person can act on, and keeps
 * the last few in memory for the management status and the 「앱 에포트 자동 조절」 panel.
 *
 * What is kept: the code, where it came from, the app, the conversation's visible name, the phase and when — never the
 * request text or the AI's context. In memory only: a restart forgets it, like the helper jobs.
 */
export const EFFORT_ATTENTION_CODES=[
  'unsupported','switch-off','restart-required','control-unavailable','access-off','ops-missing','helper-unavailable',
  'stops-unreadable','manual-stop','next-request-unknown','target-not-front','observation-unavailable',
  'helper-not-sent','delivery-unknown','not-claimed','claimed-too-long','access-not-granted','community-refused',
  // Slice 2 (AgentsToZ notices a new request in the app's own records, src/computerUseEffortHostTrigger.ts).
  'conversation-unconfirmed','conversation-running','host-access-needed',
  // Slice 2 for Paseo (src/computerUseEffortPaseoTurn.ts): its local daemon, where a request's words are, could not be read.
  'record-unreadable','write-outcome-unknown',
  // A helper's own hold at the picker (option, scope, picker kind, another conversation or input in use) and a selection
  // whose provider could not be confirmed (Paseo's icon-only provider, 2026-12-12): both used to stay in the job only.
  'picker-held','provider-unconfirmed',
  // Review 2026-12-13 #3: a helper's hold for text in the composer or another conversation in front, and an input whose result
  // is not known, used to stay in the job only (a host job has no AI to say it).
  'input-in-use','target-changed','action-unknown','standing-grant-in-use','observation-stale',
] as const;
export type EffortAttentionCode=typeof EFFORT_ATTENTION_CODES[number];
/** `host`: AgentsToZ itself noticed a new request in the app's records (slice 2), no AI sent a boundary. */
export type EffortAttentionSource='boundary'|'team'|'live'|'community'|'host';
export interface EffortGuardRefusal{reason:string;attempts:number}
export interface EffortGrantHolder{kind:'effort-helper'|'other-ai';idleSeconds:number}
export const effortGrantHolderLabel=(holder:EffortGrantHolder)=>`${holder.kind==='effort-helper'?'에포트 도우미':'다른 AI 연결'} · 마지막 사용 ${holder.idleSeconds}초 전`;
export interface EffortAttentionEntry{code:EffortAttentionCode;source:EffortAttentionSource;bundleId?:string;app?:string;conversation?:string;phase?:string;
  /** First and latest time this (code, app, conversation) was seen since it last left the list, and how often. */
  firstAt:number;at:number;count:number;guard?:EffortGuardRefusal;holder?:EffortGrantHolder}
/** The ring's size: the latest 32 (code, app, conversation) groups. */
export const EFFORT_ATTENTION_LIMIT=32;

/** What the helper Workroom path needs and is missing, in the words the asking AI reads (src/computerUseRuntime.ts). */
export const EFFORT_UNSUPPORTED_TEXT='이 기기에서는 앱 에포트 자동 조절을 쓰지 않습니다.';
export const EFFORT_RESTART_REQUIRED_TEXT='AgentsToZ가 업데이트되거나 본 앱과의 연결이 닫혀 Control에 닿을 수 없습니다. 사람이 AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 열어야 앱 에포트 자동 조절이 다시 동작합니다. 이 대화의 에포트는 그때까지 사람이 바꿉니다. 다시 열기를 대신 하지 마세요.';
export const EFFORT_CONTROL_UNAVAILABLE_TEXT='AgentsToZ Control이 연결되지 않아 도우미 워크룸이 앱 화면을 볼 수 없습니다. 이 대화의 에포트는 사람이 바꿉니다.';
export const EFFORT_ACCESS_OFF_TEXT='컴퓨터 유즈가 꺼져 있어 도우미 워크룸이 앱 화면을 볼 수 없습니다. 켜는 것은 사람이 합니다.';
export const EFFORT_OPS_MISSING_TEXT='OPS 운영 폴더가 없어 도우미 워크룸을 열 수 없습니다. 이 대화의 에포트는 사람이 바꿉니다.';

/** One sentence per code for the person: what stopped and what they can do. The asking AI relays it once, verbatim. */
export const EFFORT_ATTENTION_PERSON_LINES:Record<EffortAttentionCode,string>={
  'standing-grant-in-use':'다른 연결이 이 Mac의 컴퓨터 유즈를 쓰고 있어 승인 요청을 보류했습니다.',
  'observation-stale':'화면 관찰이 오래되어 앱 선택을 보류했습니다.',
  'unsupported':'이 기기에서는 앱 대화의 에포트를 자동으로 바꾸지 않습니다.',
  'switch-off':'이 Mac의 「앱 에포트 자동 조절」이 꺼져 있어 이 대화의 에포트는 자동으로 바뀌지 않습니다.',
  'restart-required':'AgentsToZ와 Control의 연결이 닫혀(보통 앱 업데이트 뒤) 앱 에포트 자동 조절이 멈춰 있습니다. AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 열어 주세요.',
  'control-unavailable':'AgentsToZ Control이 연결되지 않아 앱 에포트 자동 조절이 동작하지 않습니다. AgentsToZ의 컴퓨터 유즈 화면에서 Control을 확인해 주세요.',
  'access-off':'컴퓨터 유즈가 꺼져 있어 앱 에포트 자동 조절이 동작하지 않습니다. 쓰려면 AgentsToZ의 컴퓨터 유즈 화면에서 켜 주세요.',
  'ops-missing':'OPS 운영 폴더가 없어 에포트 도우미 워크룸을 열 수 없어서, 이 대화의 에포트는 자동으로 바뀌지 않았습니다.',
  'helper-unavailable':'에포트 도우미 워크룸을 쓸 수 없어 이 대화의 에포트는 자동으로 바뀌지 않았습니다.',
  'stops-unreadable':'사람이 직접 바꾼 대화 기록을 읽지 못해 앱 에포트 자동 조절을 모두 멈췄습니다. 「앱 에포트 자동 조절」을 끄고 다시 켜면 새로 시작합니다.',
  'manual-stop':'이 대화는 사람이 직접 모델이나 에포트를 바꾼 것이 보여 자동 조절을 멈춘 대화입니다. 다시 맡기려면 「앱 에포트 자동 조절」의 멈춘 대화 목록에서 「이 대화 재개」를 누르세요.',
  'next-request-unknown':'검증·인계 단계는 다음 요청을 몰라 이 대화의 에포트를 바꾸지 않았습니다.',
  'target-not-front':'앱이 맨 앞에 없어 이 대화의 에포트를 바꾸지 않았습니다. 다음 단계에서 그 앱이 앞에 있으면 다시 시도합니다.',
  'observation-unavailable':'앱 화면을 확인하지 못해 이 대화의 에포트를 바꾸지 않았습니다.',
  'helper-not-sent':'에포트 도우미 워크룸에 작업을 넘기지 못해 이 대화의 에포트를 바꾸지 않았습니다.',
  'delivery-unknown':'에포트 도우미 워크룸에 작업이 전달됐는지 확인하지 못했습니다. 다시 보내지 않습니다.',
  'not-claimed':'에포트 도우미 워크룸이 제때 작업을 받지 않아 이 대화의 에포트를 바꾸지 않았습니다.',
  'claimed-too-long':'에포트 도우미 워크룸의 작업이 너무 오래 걸려 끝냈습니다. 이 대화의 에포트가 바뀌었는지 앱에서 확인해 주세요.',
  'access-not-granted':'컴퓨터 유즈 승인이 오지 않아 이 대화의 에포트를 바꾸지 않았습니다.',
  'community-refused':'다른 기기가 맡긴 워크룸에 이 Mac의 에포트 자동 조절을 적용하지 못해 꺼진 채로 진행했습니다.',
  'conversation-unconfirmed':'앱 기록에서 이 요청의 대화 이름을 하나로 확인하지 못해(이름이 아직 없거나 같은 이름의 대화가 여럿) 에포트를 자동으로 바꾸지 않았습니다. 다른 대화와 겹치지 않는 이름이 되면 다음 요청부터 다시 봅니다. Orca 채팅은 같은 프로젝트의 채팅이 이름을 함께 써서 자동으로 바꾸지 않습니다.',
  'write-outcome-unknown':'Paseo 에포트 변경 결과를 확인하지 못했습니다. 원래 대화의 영수증을 확인할 때까지 다시 보내지 않습니다.',
  'record-unreadable':'앱의 대화 기록(Paseo는 이 Mac의 Paseo 데몬)을 읽지 못해 이 요청의 에포트를 자동으로 바꾸지 않았습니다. 다음 요청에서 다시 봅니다.',
  'picker-held':'에포트 도우미가 앱의 선택 화면에서 안전하게 고를 수 없어(맞는 선택지가 없거나, 이 대화에만 적용되는지 확인되지 않거나, 다른 입력이 진행 중) 이 대화의 에포트를 바꾸지 않았습니다.',
  'provider-unconfirmed':'대화의 공급사(Claude·Codex 등)를 화면이나 앱 기록에서 확인하지 못해 모델·에포트를 바꾸지 않았습니다.',
  'conversation-running':'대화가 아직 답하는 중이라 에포트를 바꾸지 않았습니다. 답이 끝난 뒤의 다음 요청에서 다시 봅니다.',
  'input-in-use':'작성칸에 글이 있거나 선택창이 열려 있어(사람이 쓰는 중일 수 있음) 아무것도 누르지 않고 에포트를 바꾸지 않았습니다. 다음 요청에서 다시 봅니다.',
  'target-changed':'에포트를 바꿀 대화가 아니라 다른 대화가 앞에 있어 아무것도 누르지 않았습니다. 다음 요청에서 다시 봅니다.',
  'action-unknown':'에포트 선택을 누른 뒤 결과를 확인하지 못했습니다. 다시 누르지 않습니다. 그 앱에서 에포트를 확인해 주세요.',
  'host-access-needed':'컴퓨터 유즈의 앱 상시 허용이 이 앱을 덮지 않아, 대화의 새 요청을 보고 에포트를 자동으로 바꾸지 못했습니다. 쓰려면 AgentsToZ의 컴퓨터 유즈 화면에서 앱 상시 허용을 켜 주세요.',
};
/** The panel's short label per code (「최근 멈춤·보류」). */
export const EFFORT_ATTENTION_LABELS:Record<EffortAttentionCode,string>={
  'unsupported':'이 기기에서 지원 안 함','switch-off':'자동 조절이 꺼져 있음','restart-required':'앱 다시 열기 필요',
  'control-unavailable':'Control 연결 없음','access-off':'컴퓨터 유즈 꺼짐','ops-missing':'OPS 폴더 없음','helper-unavailable':'도우미를 쓸 수 없음',
  'stops-unreadable':'멈춘 대화 기록을 읽지 못함','manual-stop':'사람이 직접 바꾼 대화','next-request-unknown':'검증·인계 단계라 바꾸지 않음',
  'target-not-front':'앱이 맨 앞에 없음','observation-unavailable':'화면 확인 못 함','helper-not-sent':'도우미에게 넘기지 못함',
  'delivery-unknown':'전달 결과 불명(다시 보내지 않음)','not-claimed':'도우미가 받지 않음','claimed-too-long':'도우미 작업 시간 초과',
  'access-not-granted':'컴퓨터 유즈 승인 없음','community-refused':'다른 기기 작업에 적용 못 함',
  'conversation-unconfirmed':'대화 이름을 확인하지 못함','conversation-running':'대화가 답하는 중','host-access-needed':'앱 상시 허용 없음','write-outcome-unknown':'Paseo 앱 명령 결과 확인 필요','record-unreadable':'앱 기록을 읽지 못함',
  'standing-grant-in-use':'다른 연결이 Mac을 사용 중','observation-stale':'화면 관찰 만료',
  'picker-held':'도우미가 선택을 보류함','provider-unconfirmed':'공급사를 확인하지 못함',
  'input-in-use':'작성 중이라 보류','target-changed':'다른 대화가 앞에 있음','action-unknown':'변경 결과 불명(다시 하지 않음)',
};
/**
 * The ledger code of a helper task's hold or unknown end (review 2026-12-13 #3), by its state and reason. null: nothing to
 * tell the person (a phase superseded by a newer one, a person's own higher level kept).
 */
export function effortHoldCode(state:string,reason:string|undefined):EffortAttentionCode|null{
  if(state==='unknown')return 'action-unknown';
  switch(reason){
    case 'superseded':case 'preserved-current':return null;
    case 'manual-change':return 'manual-stop';
    case 'input-in-use':case 'target-changed':case 'conversation-running':case 'target-not-front':case 'provider-unconfirmed':
    case 'observation-unavailable':case 'observation-stale':case 'stops-unreadable':return reason;
    default:return 'picker-held';
  }
}
/** Codes that mean the desktop workflow cannot act at all on this Mac right now (not one conversation's hold). */
export const EFFORT_BLOCKING_CODES:readonly EffortAttentionCode[]=['unsupported','switch-off','restart-required','control-unavailable','access-off','stops-unreadable'];

/** A refusal the asking AI receives as an error, with its code and the person's sentence (`data` on the wire). */
export class EffortRefusal extends Error{
  readonly code:EffortAttentionCode;readonly personLine:string;
  data?:Record<string,unknown>;
  constructor(code:EffortAttentionCode,message:string){super(message);this.name='EffortRefusal';this.code=code;this.personLine=EFFORT_ATTENTION_PERSON_LINES[code];}
}
/** The code for a helper pool's reason (src/computerUseEffortHelperPool.ts `unavailable`): its texts are this module's. */
export function effortRefusalCodeOf(message:string):EffortAttentionCode{
  return message===EFFORT_UNSUPPORTED_TEXT?'unsupported':message===EFFORT_RESTART_REQUIRED_TEXT?'restart-required'
    :message===EFFORT_CONTROL_UNAVAILABLE_TEXT?'control-unavailable':message===EFFORT_ACCESS_OFF_TEXT?'access-off'
    :message===EFFORT_OPS_MISSING_TEXT?'ops-missing':message.startsWith('앱 에포트 자동 조절이 꺼져 있습니다')?'switch-off':'helper-unavailable';
}
/** Where a job or a refusal came from, by the source key the effort workflow uses (a connection id, `team:…`, `live:…`). */
export const effortAttentionSource=(source:string):EffortAttentionSource=>source.startsWith('team:')?'team':source.startsWith('live:')?'live':source.startsWith('host:')?'host':'boundary';

const clip=(value:string|undefined,max:number)=>typeof value==='string'&&value.trim()?value.replace(/[\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0,max):undefined;
/**
 * The ring. The same (code, app, conversation) seen again moves to the newest place with its count and time updated, so a
 * refusal an AI repeats every phase is one row, and the list never grows past `EFFORT_ATTENTION_LIMIT`.
 */
export class EffortAttentionLedger{
  private rows=new Map<string,EffortAttentionEntry>();
  constructor(private now:()=>number=Date.now,private limit=EFFORT_ATTENTION_LIMIT){}
  note(input:{code:EffortAttentionCode;source:EffortAttentionSource;bundleId?:string;app?:string;conversation?:string;phase?:string;guard?:EffortGuardRefusal;holder?:EffortGrantHolder}):EffortAttentionEntry{
    const bundleId=clip(input.bundleId,200),app=clip(input.app,40),conversation=clip(input.conversation,120),phase=clip(input.phase,20);
    const key=JSON.stringify([input.code,input.source,bundleId??app??null,conversation??null]);
    const at=this.now(),old=this.rows.get(key);
    const guard=input.guard&&/^[a-z-]{1,60}$/.test(input.guard.reason)&&Number.isInteger(input.guard.attempts)
      &&input.guard.attempts>=1&&input.guard.attempts<=4?{...input.guard}:undefined;
    const row:EffortAttentionEntry={code:input.code,source:input.source,...(bundleId?{bundleId}:{}),...(app?{app}:{}),...(conversation?{conversation}:{}),
      ...(phase?{phase}:old?.phase?{phase:old.phase}:{}),firstAt:old?.firstAt??at,at,count:(old?.count??0)+1,...(guard?{guard}:{}),...(input.holder?{holder:{...input.holder}}:{})};
    this.rows.delete(key);this.rows.set(key,row);
    while(this.rows.size>this.limit)this.rows.delete(this.rows.keys().next().value!);
    return row;
  }
  /** Newest last, copies. */
  list():EffortAttentionEntry[]{return [...this.rows.values()].map(row=>({...row,...(row.guard?{guard:{...row.guard}}:{}),...(row.holder?{holder:{...row.holder}}:{})}));}
  clear(){this.rows.clear();}
}
