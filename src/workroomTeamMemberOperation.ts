import type {WorkroomTeamService,WorkroomTeamRequest,TeamCaller} from './workroomTeam';
import {leadsTeam,WorkroomTeamError} from './workroomTeam';
import type {createTeamRuntimeBridge} from './teamRuntimeBridge';
import {isTeamConversation} from './teamConversations';
import {teamMemberSetting,teamPhaseEffortSwitch,type TeamEffortSwitch} from './teamMemberEffort';
import type {WorkroomEffortChoiceHost} from './agentstozUseWorkroomEffort';

type MemberRequest=Extract<WorkroomTeamRequest,{op:'member'}>;
export interface TeamMemberOperationHost {
  service:WorkroomTeamService;external:ReturnType<typeof createTeamRuntimeBridge>;
  readWorkroom(sessionId:string,targetId:string,cursor:number):Promise<{text:string;nextCursor:number}>;
  /** The screen of a member that is a conversation in an Orca terminal. */
  readConversation?(terminal:string):Promise<string|null>;
  /**
   * The Workroom's verified session-only effort control (agentstoz_use_set_workroom_effort: effortChoice → chooseEffort,
   * src/aiTerminalService.ts). Absent: a phase boundary is refused and nothing changes.
   */
  effort?:Pick<WorkroomEffortChoiceHost,'effortChoice'|'chooseEffort'>;
  now?():number;
}
type Team=NonNullable<ReturnType<WorkroomTeamService['store']['get']>>;
type Member=Team['members'][number];
type PhaseRequest=Extract<MemberRequest,{operation:'phase'}>;
/** What a phase boundary answers: its receipt, and the member's setting with its source and timing. Never throws for a refusal. */
function phaseAnswer(member:Member,change:TeamEffortSwitch,replayed=false):Record<string,unknown>{
  const ok=change.outcome==='applied'||change.outcome==='held';
  return {memberId:member.id,phase:change.phase,outcome:change.outcome,performed:ok?true:change.outcome==='unknown'?null:false,success:ok,
    effect:ok?'set-member-effort':`member-effort-${change.outcome}`,receipt:change,setting:teamMemberSetting(member),...(replayed?{replayed:true}:{})};
}
/**
 * The leader's phase boundary for one member (src/teamMemberEffort.ts). Only a fresh member Workroom whose effort the team
 * did not pin: a pinned level is the person's, an open session that joined keeps its own, and an external surface's
 * effort is that app's or terminal's. The same requestId answers its first receipt again — nothing is typed twice.
 */
async function memberPhase(host:TeamMemberOperationHost,team:Team,member:Member,request:PhaseRequest,caller:TeamCaller|null):Promise<Record<string,unknown>>{
  const last=member.effortSetting?.lastSwitch;
  if(last?.requestId===request.requestId){
    if(last.phase!==request.phase)throw new WorkroomTeamError('같은 requestId로 다른 단계를 보낼 수 없습니다. 새 requestId를 쓰세요.','WORKROOM_TEAM_REQUEST_ID_CONFLICT',409);
    return phaseAnswer(member,last,true);
  }
  const at=new Date((host.now??Date.now)()).toISOString();
  const record=async(change:TeamEffortSwitch)=>{await host.service.recordEffortSwitch(team.id,member.id,change);return phaseAnswer(member,change);};
  const refuse=(code:string,note:string)=>record({requestId:request.requestId,phase:request.phase,outcome:'refused',code,note,at});
  if(member.remote||member.execution?.kind==='external'||member.surface&&member.surface!=='internal')
    return refuse('SURFACE_UNSUPPORTED','워크룸 밖에서 실행 중인 팀원의 에포트는 그 앱·터미널의 설정을 따릅니다. 바꾸지 않았습니다.');
  if(member.attached)return refuse('OWN_SESSION','열린 세션으로 합류한 팀원은 자기 모델·에포트를 유지합니다. 바꾸지 않았습니다.');
  if(member.effort)return refuse('USER_PINNED',`팀 구성에서 사람이 고정한 에포트(${member.effort})입니다. 바꾸지 않았습니다.`);
  if(!host.effort)return refuse('HOST_UNSUPPORTED','이 앱에는 워크룸 에포트 제어가 연결되지 않았습니다. 바꾸지 않았습니다.');
  host.service.refreshMembers(team);
  if(!member.sessionId||!member.targetId||host.service.host.session(member.sessionId,member.targetId).state!=='running')
    return refuse('NOT_RUNNING','팀원 워크룸이 실행 중이 아닙니다. 바꾸지 않았습니다.');
  if(caller?.sessionId===member.sessionId)throw new WorkroomTeamError('자기 세션에는 팀 지시를 보내지 않습니다.','WORKROOM_TEAM_SELF_OPERATION_DENIED',403);
  // Namespaced so a team boundary never shares a requestId with a person's own set_workroom_effort choice.
  const change=await teamPhaseEffortSwitch(host.effort,{sessionId:member.sessionId,targetId:member.targetId,task:member.task,phase:request.phase,
    requestId:`team-phase:${team.id}:${member.id}:${request.requestId}`,at});
  return record({...change,requestId:request.requestId});
}
/**
 * A Workroom member's output cursor names the session it counts in (`<sessionId>:<n>`): output numbers start again in
 * the session a 「다시 시작」 opens, so a cursor from before it would skip that session's output until it caught up. One
 * taken in a session this member's exact 다시 시작 lineage continues from reads the current session from its start; one
 * of any other session is refused. A bare number (the format before) still counts in whatever session the member has now.
 */
function workroomCursor(cursor:string|undefined,sessionId:string,continues:(from:string)=>boolean):number{
  if(cursor===undefined)return 0;
  if(/^\d{1,15}$/.test(cursor))return Number(cursor);
  const bound=/^([A-Za-z0-9_-]{8,160}):(\d{1,15})$/.exec(cursor);
  if(!bound)throw new WorkroomTeamError('워크룸 출력 cursor가 올바르지 않습니다.','WORKROOM_TEAM_REQUEST_INVALID');
  if(bound[1]===sessionId)return Number(bound[2]);
  if(continues(bound[1]!))return 0;
  throw new WorkroomTeamError('그 cursor는 이 팀원 워크룸의 출력이 아닙니다. 이 팀원을 읽고 받은 cursor를 쓰세요.','WORKROOM_TEAM_REQUEST_INVALID');
}
/** The caller names a team member, never a native handle or arbitrary window. No fresh launch or fallback occurs. */
export async function runTeamMemberOperation(host:TeamMemberOperationHost,request:MemberRequest,caller:TeamCaller|null):Promise<Record<string,unknown>> {
  const team=host.service.store.get(request.teamId),member=team?.members.find(m=>m.id===request.memberId);
  if(!team||!member)throw new WorkroomTeamError('팀원을 찾지 못했습니다.','WORKROOM_TEAM_MEMBER_NOT_FOUND',404);
  // Also the session the leader's own 「다시 시작」 continued in (leadsTeam), never another one on its target.
  if(caller&&!leadsTeam(team,caller.sessionId,host.service.host))throw new WorkroomTeamError('이 팀의 리더가 팀원 실행을 확인합니다.','WORKROOM_TEAM_MEMBER_OPERATION_DENIED',403);
  // Keys answer a one-time prompt on a member's screen: only the leader's own Workroom asks, which a request without a caller cannot show.
  if((request.operation==='keys'||request.operation==='answer'||request.operation==='answer-receipt')&&(!caller||!team.leader.sessionId))throw new WorkroomTeamError('팀원 화면의 키 입력은 이 팀을 이끄는 워크룸에서만 요청합니다.','WORKROOM_TEAM_MEMBER_OPERATION_DENIED',403);
  if(!['read','question','answer-receipt'].includes(request.operation)&&team.state!=='active')throw new WorkroomTeamError('정리된 팀에는 지시를 보내지 않습니다.','WORKROOM_TEAM_CLOSED',409);
  const questions=host.service.questions;
  if(request.operation==='question')return {memberId:member.id,performed:false,success:true,questions:questions.list(team.id).questions.filter(q=>q.binding.memberId===member.id),submissionSupported:questions.submissionAvailable,code:questions.submissionAvailable?'READY':'HOST_USER_ANSWER_REQUIRED'};
  if(request.operation==='answer'||request.operation==='answer-receipt'){
    const binding=request.operation==='answer'?request.answer.binding:request.binding;
    if(binding.teamId!==team.id||binding.memberId!==member.id)throw new WorkroomTeamError('다른 팀원의 질문에 답할 수 없습니다.','WORKROOM_TEAM_QUESTION_STALE',409);
    const receipt=request.operation==='answer'?await questions.answer(request.answer):questions.receipt(request.requestId,binding);
    return {memberId:member.id,performed:receipt?.outcome==='confirmed'?true:receipt&&['reserved','submitted','unknown'].includes(receipt.outcome)?null:false,success:receipt?.outcome==='confirmed',effectOutcome:receipt?.outcome??'unseen',receipt,code:receipt?.code??'QUESTION_RECEIPT_UNSEEN'};
  }
  if(request.operation==='phase')return memberPhase(host,team,member,request,caller);
  if(request.operation==='send'&&questions.list(team.id).questions.some(q=>q.binding.memberId===member.id))return {memberId:member.id,performed:false,success:false,delivery:'not-sent',code:'QUESTION_AWAITS_USER_ANSWER',note:'질문이 열린 팀원에게 인계문을 입력하지 않았습니다. 현재 질문과 실제 사용자 답변을 먼저 확인하세요.'};
  const ref=member.execution;
  if(member.remote){
    if(ref?.kind!=='remote'||!host.service.host.remote)throw new WorkroomTeamError('원격 팀 실행을 확인하지 못했습니다. 새 작업으로 다시 시작하지 않습니다.','REMOTE_TEAMS_REF_INVALID',409);
    if(request.operation==='read'){
      const status=await host.service.host.remote.observe(ref);
      return{memberId:member.id,remote:true,...status,success:status.state!=='unknown',performed:true,effect:'read-only',text:status.report?.summary??status.note??'',cursor:ref.generation};
    }
    if(request.operation!=='send')return{memberId:member.id,remote:true,success:false,performed:false,effect:'remote-team-operation-unsupported'};
    const sent=await host.service.host.remote.send(ref,request.text,request.requestId);return{memberId:member.id,remote:true,...sent,success:sent.delivery==='verified',performed:sent.delivery==='verified'};
  }
  if(ref?.kind==='external'){
    if(request.operation==='read'){
      const result=await host.external.read(ref,{cursor:request.cursor,limit:request.limit});
      host.service.recordQuestion(team.id,member.id,result.question??null);
      return {memberId:member.id,surface:ref.surface,...result,success:result.outcome==='read',performed:result.outcome==='read',effect:result.outcome==='read'?'read-only':`read-${result.outcome}`};
    }
    if(request.operation==='reveal'){
      const result=await host.external.reveal(ref,request.requestId);
      return {memberId:member.id,surface:ref.surface,success:result.outcome==='requested',performed:result.outcome==='requested',effect:`reveal-${result.outcome}`};
    }
    if(request.operation==='keys'){
      // `unknown` is never retried here or under this requestId; read the screen and decide again.
      const result=await host.external.keys(ref,request.keys,request.requestId);
      return {memberId:member.id,surface:ref.surface,keys:request.keys.length,outcome:result.outcome,reason:result.reason,
        success:result.outcome==='sent',performed:result.outcome==='sent',effect:`keys-${result.outcome}`};
    }
    const sent=await host.external.send!(ref,request.text!,request.requestId!);
    return {memberId:member.id,surface:ref.surface,...sent,performed:sent.delivery==='verified',success:sent.delivery==='verified'};
  }
  if(member.surface&&member.surface!=='internal')throw new WorkroomTeamError('외부 실행 결과가 미확정입니다. 작업 폴더를 보존했으며 자동으로 다시 열지 않습니다.','WORKROOM_TEAM_EXTERNAL_UNCONFIRMED',409);
  // A member Workroom continued by 「다시 시작」 is read and instructed where it runs now (WorkroomTeamService#rebind).
  host.service.refreshMembers(team);
  if(!member.sessionId||!member.targetId)throw new WorkroomTeamError('팀원 워크룸을 확인하지 못했습니다.','WORKROOM_TEAM_SESSION_MISSING',409);
  if(caller?.sessionId===member.sessionId)throw new WorkroomTeamError('자기 세션에는 팀 지시를 보내지 않습니다.','WORKROOM_TEAM_SELF_OPERATION_DENIED',403);
  if(isTeamConversation(member.sessionId)&&request.operation!=='send'){
    if(request.operation!=='read')return {memberId:member.id,surface:'orca-terminal',effect:`${request.operation}-in-orca-required`,performed:false,success:false,note:'이 팀원은 사람이 연 Orca 터미널의 대화입니다. 화면의 승인과 선택은 그 터미널에서 사람이 합니다.'};
    const screen=await host.readConversation?.(member.sessionId)??null;
    return {memberId:member.id,surface:'orca-terminal',session:screen===null?'missing':'running',text:(screen??'').slice(-(request.limit??4000)),agentVerified:screen!==null,performed:screen!==null,success:screen!==null};
  }
  if(request.operation==='read'){
    const sessionId=member.sessionId,targetId=member.targetId;
    const cursor=workroomCursor(request.cursor,sessionId,from=>host.service.host.continuation?.(from,targetId)?.sessionId===sessionId);
    // Only a running session is this member's AI at work. An ended session's kept output is still given, said so, and
    // a session this run no longer has is answered as missing — neither is evidence about the member now.
    const live=host.service.host.session(sessionId,targetId).state;
    if(live!=='running'){
      const kept=live==='exited'?await host.readWorkroom(sessionId,targetId,cursor).catch(()=>null):null;
      return {memberId:member.id,surface:'internal',session:live,text:kept?kept.text.slice(-(request.limit??4000)):'',cursor:`${sessionId}:${kept?kept.nextCursor:cursor}`,agentVerified:false};
    }
    const result=await host.readWorkroom(sessionId,targetId,cursor);
    // Asked again once the output is in: the session may have ended meanwhile, or the member moved on to the one its
    // 다시 시작 opened. Either way that output is not this member's AI at work now.
    host.service.refreshMembers(team);
    const after=host.service.host.session(sessionId,targetId).state,verified=after==='running'&&member.sessionId===sessionId;
    return {memberId:member.id,surface:'internal',session:after,text:result.text.slice(-(request.limit??4000)),cursor:`${sessionId}:${result.nextCursor}`,agentVerified:verified};
  }
  if(request.operation==='reveal')return {memberId:member.id,surface:'internal',sessionId:member.sessionId,effect:'open-workroom-session-required',performed:false};
  // A Workroom member takes keys through agentstoz_use_send_workroom_keys, which reads and guards that session's own screen.
  if(request.operation==='keys')return {memberId:member.id,surface:'internal',sessionId:member.sessionId,effect:'send-workroom-keys-required',performed:false,success:false};
  const conversation=isTeamConversation(member.sessionId);
  const delivery=await host.service.host.instruct({sessionId:member.sessionId,prompt:request.text!,requestId:request.requestId!,...(conversation?{agent:member.agent,from:caller}:{})});
  return {memberId:member.id,surface:conversation?'orca-terminal':'internal',delivery:delivery==='written'?'verified':delivery==='waiting'?'waiting':conversation&&delivery==='not-sent'?'not-sent':'unknown',
    ...(delivery==='waiting'?{note:'그 대화에 사람이 쓰던 글이 있어 기다렸다가 보냅니다(최대 10분). 다시 보내지 마세요.'}:{}),performed:delivery==='written',success:delivery==='written'};
}
