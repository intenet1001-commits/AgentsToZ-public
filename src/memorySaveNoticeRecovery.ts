import type {AiTerminalAgent,AiTerminalRequest,AiTerminalResponse,AiTerminalSummary} from './aiTerminalProtocol';
import type {MemorySaveProblem} from './memorySaveProblem';
import {memorySaveErrorCode,memorySaveProblemText} from './memorySaveProblem';
import type {WorkroomPopoutRoute} from './workroomPopout';
import {workroomPopoutTitle} from './workroomPopout';

export function memorySaveRecoveryPrompt(problem:MemorySaveProblem,code?:string):string {
  const failure=memorySaveErrorCode(code);
  return `이 프로젝트의 기억 저장 문제를 진단하고 해결 방법을 준비하세요.\n상태: ${memorySaveProblemText(problem,failure)}\n${failure?`실패 코드: ${failure}\n`:''}\n`
    // The save logs one line per failure since 2026-11-07 (api-server.ts, memorySaveFailureLogLine); before that there was nothing to read.
    + '먼저 앱 데이터 폴더(macOS: ~/Library/Application Support/com.portmanager.portmanager)의 logs/api-sidecar.log에서 이 프로젝트 저장 시각에 가장 가까운 「[ProjectMemory] … save failed code=…」 줄을 찾아 실패 코드와 단계를 확인하세요.\n'
    + '기존 기억·최근 저장 영수증·실행 중인 작업과 로컬/Supabase 상태를 먼저 읽기 전용으로 확인하세요. 원문 대화·내부 프롬프트·인증값은 출력하거나 다른 프로젝트에 복사하지 마세요.\n'
    + (problem==='conflict'?'로컬과 원격 기억의 양쪽 원본과 리비전을 보존하고 차이를 비교해 내용이 빠지지 않는 병합안을 준비하세요. 강제 Pull/Push나 한쪽 덮어쓰기로 충돌을 없애지 마세요.\n':'')
    + (problem==='agent'?'기존 저장 AI의 로그인·선택 모델·연결 상태와 설치 CLI를 확인하세요. 모델·계정·전역 설정을 임의로 바꾸지 마세요.\n':'')
    + (problem==='unknown'?'앞 저장은 실행됐을 수 있습니다. 같은 저장이나 AI를 다시 호출하기 전에 원래 요청의 영수증·문서 복구 상태와 실제 결과를 확인하세요.\n':'')
    + (problem==='backup'?'로컬 저장은 완료됐습니다. 기억 정리 AI를 다시 실행하지 말고 백업 결과와 원격 차이만 확인하세요.\n':'')
    + (problem==='timeout'?'AI 정리가 제한 시간을 넘겼습니다. 저장 AI CLI가 응답하는지, 이 Mac의 메모리·스왑과 동시에 도는 AI 작업 부하를 확인하세요.\n':'')
    + (problem==='output'?'AI 응답이 형식·안전 검사에서 거절됐고 저장되지 않았습니다. 기존 기억 문서가 그대로인지만 확인하고, 응답 원문을 찾거나 출력하지 마세요.\n':'')
    + (problem==='transcript'?'세션 대화 기록 파일이 읽히는지(손상된 JSON·UTF-8, 4MiB를 넘는 한 줄, 쓰는 중인 파일)만 확인하세요. 기록 원문은 출력하지 마세요.\n':'')
    + (problem==='changed'?'저장하는 동안 기억 문서를 바꾼 쓰기(다른 창·자동 저장·Pull)가 있었는지 확인하세요.\n':'')
    + (problem==='busy'||problem==='lock'?'잠금을 직접 지우지 마세요. 잠금의 주인 작업이 끝났는지 확인하고, 남은 잠금은 사람이 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 확인하도록 안내하세요.\n':'')
    + (problem==='recovery'?'중단된 세션 저장의 복구 대기 기록을 확인하고, 사람이 고를 수 있게 복구안을 설명하세요.\n':'')
    + '다른 작업의 잠금을 해제하거나 저장을 반복하지 마세요. 현재 원인·확인한 근거·구체적인 복구안을 설명하고, 필요한 쓰기 동작은 사용자가 확인한 뒤 수행하세요.';
}

export interface MemorySaveRecoveryDependencies {
  resolve(folder:string):Promise<{id:string}>;
  start(request:AiTerminalRequest):Promise<AiTerminalResponse>;
  list(targetId:string,agent:AiTerminalAgent):Promise<readonly AiTerminalSummary[]>;
  open(route:WorkroomPopoutRoute,title:string):Promise<void>;
  newId():string;
}
export type MemoryRecoveryPhase='idle'|'resolving'|'starting'|'unconfirmed'|'started'|'opened';
export const MEMORY_RECOVERY_UNCONFIRMED='워크룸 시작 결과를 확인하지 못했습니다. 다시 시작하지 않고 이 프로젝트의 워크룸 목록에서 확인하세요.';

/** One explicit launch, then only reopens. A lost start reply can never trigger another CLI automatically. */
export class MemorySaveRecoveryAttempt {
  phase:MemoryRecoveryPhase='idle';
  targetId:string|null=null;
  session:AiTerminalSummary|null=null;
  private listed=new Map<string,AiTerminalSummary>();
  private launchAgent:AiTerminalAgent|null=null;
  constructor(private item:{folder:string;name:string;problem:MemorySaveProblem;code?:string},private dependencies:MemorySaveRecoveryDependencies){}
  async launch(agent:AiTerminalAgent):Promise<void>{
    if(this.session)return this.reopen();
    if(this.phase==='unconfirmed')throw Error(MEMORY_RECOVERY_UNCONFIRMED);
    if(this.phase!=='idle')throw Error('워크룸을 준비 중입니다.');
    this.phase='resolving';
    try{
      const target=await this.dependencies.resolve(this.item.folder);
      if(!/^[A-Za-z0-9_-]{8,128}$/.test(target.id))throw Error();
      this.targetId=target.id;
    }catch{this.phase='idle';throw Error('이 프로젝트의 등록 경로를 확인하지 못했습니다. 프로젝트 화면에서 등록 상태를 확인하세요.');}
    this.phase='starting';
    this.launchAgent=agent;
    try{
      const result=await this.dependencies.start({operation:'start',requestId:this.dependencies.newId(),targetId:this.targetId,agent,
        cols:100,rows:28,prompt:memorySaveRecoveryPrompt(this.item.problem,this.item.code),bypassPermissions:false});
      if(!result.session||result.session.targetId!==this.targetId||result.session.agent!==agent)throw Error();
      this.session=result.session;this.phase='started';
    }catch{
      this.phase='unconfirmed';throw Error(MEMORY_RECOVERY_UNCONFIRMED);
    }
    await this.reopen();
  }
  async reopen():Promise<void>{
    if(!this.session)throw Error(MEMORY_RECOVERY_UNCONFIRMED);
    const session=this.session;
    try{await this.dependencies.open({sessionId:session.id,targetId:session.targetId,agent:session.agent,bypassPermissions:false},workroomPopoutTitle(this.item.name,session.agent));this.phase='opened';}
    catch{this.phase='started';throw Error('워크룸은 시작됐지만 창을 열지 못했습니다. 같은 워크룸을 다시 열어 보세요.');}
  }
  async rooms():Promise<readonly AiTerminalSummary[]>{
    if(!this.targetId||!this.launchAgent)throw Error('확인할 프로젝트가 없습니다.');
    try{
      const rooms=(await this.dependencies.list(this.targetId,this.launchAgent)).filter(room=>room.targetId===this.targetId&&room.agent===this.launchAgent);
      this.listed=new Map(rooms.map(room=>[room.id,room]));return rooms;
    }catch{throw Error('워크룸 목록을 확인하지 못했습니다. 잠시 후 목록만 다시 확인하세요.');}
  }
  async openListed(id:string):Promise<void>{
    const session=this.listed.get(id);
    if(!session||session.targetId!==this.targetId)throw Error('확인한 이 프로젝트의 워크룸을 선택하세요.');
    this.session=session;await this.reopen();
  }
}
