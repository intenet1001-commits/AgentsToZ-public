import type {AiTerminalService} from './aiTerminalService';
import {WORKROOM_NEEDS_ANSWER_STABLE_MS} from './aiTerminalActivity';
import {BeeperHost,BeeperNotWritten,beeperDigest,type BeeperAdapter} from './beeperHost';
import type {BeeperAnswer} from './beeperProtocol';
import {BeeperStore,sameBeeperBinding,type BeeperBinding} from './beeperStore';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {workroomKeyChoosesExit,type WorkroomKey} from './workroomOrchestration';
import {BEEPER_MAX_PROMPT_CHARS,normalizeBeeperLocalRequest,type BeeperQuestionView,type BeeperLocalResult} from './beeperLocalProtocol';
type Terminal=Pick<AiTerminalService,'inspectSession'|'screenText'|'perform'|'activitySnapshot'|'activityEvents'>;
const visibleScreenText=(rows:readonly string[])=>rows.map(row=>row.trimEnd()).filter(row=>row.trim()).join('\n');
export function beeperWorkroomOptions(rows:readonly string[]){
  // A shortcut must never approve context that this inbox knowingly omitted.
  // Reused before claiming and at the last input gate, so a forged reply cannot bypass the display limit.
  if(visibleScreenText(rows).length>BEEPER_MAX_PROMPT_CHARS)return [];
  const result:{optionId:string;label:string;key:WorkroomKey}[]=[];
  for(const line of rows.filter(row=>row.trim()).slice(-14)){
    const clean=line.replace(/[│┃║╭╮╰╯─━═┌┐└┘├┤┬┴┼▌▐]/g,' ').trim();
    const match=/^(?:[❯›>▶➤]\s*)?([1-9])[.)]\s*(.{1,180})$/.exec(clean);if(!match)continue;
    const key=match[1] as WorkroomKey;
    // An ambiguous duplicate number, an exit or a secret entry gets no shortcut.
    if(result.some(option=>option.key===key))return [];
    if(workroomKeyChoosesExit(rows,key)||/password|one.time|otp|비밀번호|인증.?번호|api.?key/i.test(match[2]!))continue;
    result.push({optionId:'number_'+key,label:match[2]!,key});
  }
  return result;
}
/** Local B1 adapter: exact numbered menu buttons only. Freeform/security input stays in the original workroom. */
export class BeeperWorkroom implements BeeperAdapter {
  readonly host:BeeperHost;
  private readonly authority={owner:'local_beeper',validate:()=>{}};
  constructor(private terminal:Terminal,store:BeeperStore,private target:(id:string)=>Promise<{cwd:string;label:string;validate():void}>,private now:()=>number=Date.now){this.host=new BeeperHost(store,this,now);}
  private async current(binding:Pick<BeeperBinding,'targetId'|'sessionId'>){
    const target=await this.target(binding.targetId),session=this.terminal.inspectSession(binding.sessionId,binding.targetId);
    if(session.state!=='running'||session.cwd!==target.cwd)return null;
    const screen=await this.terminal.screenText(binding.sessionId,binding.targetId);
    const after=this.terminal.inspectSession(binding.sessionId,binding.targetId);
    if(!screen||after.state!=='running'||after.inputRevision!==session.inputRevision||after.outputCursor!==screen.nextCursor||!workroomScreenAwaitsAnswer(screen.rows))return null;
    target.validate();
    return {target,session:after,screen,binding:{targetId:binding.targetId,sessionId:binding.sessionId,generation:beeperDigest([this.terminal.activityEvents().bootId,session.createdAt,session.cwd]),inputRevision:session.inputRevision,questionHash:beeperDigest(screen.rows.map(line=>line.trimEnd()).filter(Boolean))}};
  }
  async snapshot(binding:BeeperBinding){return (await this.current(binding))?.binding??null;}
  private async option(binding:BeeperBinding,answer:BeeperAnswer){
    const current=await this.current(binding);
    if(!current||!sameBeeperBinding(current.binding,binding))throw new BeeperNotWritten('BEEPER_STALE');
    const option=answer.kind==='option'?beeperWorkroomOptions(current.screen.rows).find(o=>o.optionId===answer.optionId):null;
    if(!option)throw new BeeperNotWritten('BEEPER_OPEN_ORIGINAL');return {current,option};
  }
  async validateAnswer(binding:BeeperBinding,answer:BeeperAnswer){await this.option(binding,answer);}
  async dispatch(binding:BeeperBinding,answer:BeeperAnswer,responseId:string,fence:(current:BeeperBinding)=>void):Promise<'input-sent'>{
    const {option}=await this.option(binding,answer);let proof:Awaited<ReturnType<BeeperWorkroom['current']>>=null,written=false;
    try{
      await this.terminal.perform({operation:'input',requestId:'beeper_'+responseId,sessionId:binding.sessionId,expectedInputRevision:binding.inputRevision,data:option.key},undefined,{
        receiptOwner:'local-beeper',
        beforeInput:async()=>{proof=(await this.option(binding,answer)).current;},
        writeEffectGate:effect=>{
          const session=this.terminal.inspectSession(binding.sessionId,binding.targetId);
          if(!proof||written||session.state!=='running'||session.inputRevision!==binding.inputRevision+1||session.outputCursor!==proof.screen.nextCursor)throw new BeeperNotWritten('BEEPER_STALE');
          proof.target.validate();fence(proof.binding);written=true;
          const result=effect();if(typeof result!=='number'||result!==Buffer.byteLength(option.key))throw Error('BEEPER_INPUT_UNCONFIRMED');return result;
        },
      });
      if(!written)throw new BeeperNotWritten('BEEPER_NOT_WRITTEN');return 'input-sent';
    }catch(e){if(!written)throw new BeeperNotWritten('BEEPER_NOT_WRITTEN');throw e;}
  }
  async list():Promise<{questions:BeeperQuestionView[];unavailable:number}>{
    const views:BeeperQuestionView[]=[];let unavailable=0;
    const activitySnapshot=this.terminal.activitySnapshot(),live=new Set(activitySnapshot.filter(a=>a.state!=='exited').map(a=>a.sessionId));
    for(const q of this.host.store.reconcilable()){
      if(q.state==='pending'&&q.expiresAt<=this.now()){this.host.store.transition(q.id,'pending','expired');continue;}
      if(!live.has(q.binding.sessionId)){this.host.store.transition(q.id,q.state,'superseded');continue;}
      try{
        const s=this.terminal.inspectSession(q.binding.sessionId,q.binding.targetId);
        if(s.inputRevision>q.binding.inputRevision+(q.state==='input-sent'?1:0)){
          this.host.store.transition(q.id,q.state,'superseded');continue;
        }
        // A known delivered answer can settle only after the sampler observed a stable cleared prompt.
        // Unknown/dispatching replies never enter this reconciliation or regain an input opportunity.
        const activity=activitySnapshot.find(a=>a.sessionId===q.binding.sessionId);
        if(q.state!=='input-sent'||!activity||activity.state==='needs-answer'||this.now()-activity.since<WORKROOM_NEEDS_ANSWER_STABLE_MS||s.inputRevision!==q.binding.inputRevision+1)continue;
        const target=await this.target(q.binding.targetId);target.validate();if(target.cwd!==s.cwd)continue;
        if(beeperDigest([this.terminal.activityEvents().bootId,s.createdAt,s.cwd])!==q.binding.generation)continue;
        const screen=await this.terminal.screenText(q.binding.sessionId,q.binding.targetId),after=this.terminal.inspectSession(q.binding.sessionId,q.binding.targetId);
        if(screen&&after.state==='running'&&after.inputRevision===s.inputRevision&&after.outputCursor===screen.nextCursor&&!workroomScreenAwaitsAnswer(screen.rows)){
          target.validate();this.host.store.transition(q.id,'input-sent','resolved');
        }
      }catch{/* Missing proof preserves the existing receipt; it never creates a retry. */}
    }
    // Preserve visibility of unfinished delivery receipts even when 24 fresh prompts are waiting.
    for(const record of this.host.store.uncertain()){
      if(views.length>=24)break;if(views.some(v=>v.id===record.id))continue;
      let label='프로젝트 연결 확인 필요',agent='unknown';
      try{label=(await this.target(record.binding.targetId)).label;agent=this.terminal.inspectSession(record.binding.sessionId,record.binding.targetId).agent;}catch{/* Keep the original receipt visible after a restart or removed project. */}
      views.push({id:record.id,revision:record.revision,state:record.state,label,agent,prompt:'이전 답변의 전달 결과가 확정되지 않았습니다. 원래 워크룸에서 확인하세요.',options:[],createdAt:record.createdAt,expiresAt:record.expiresAt,targetId:record.binding.targetId,sessionId:record.binding.sessionId});
    }
    for(const activity of activitySnapshot.filter(a=>a.state==='needs-answer').slice(0,24)){
        if(views.length>=24)break;
        let current:Awaited<ReturnType<BeeperWorkroom['current']>>;
        try{current=await this.current(activity);}catch{unavailable++;continue;}if(!current)continue;
        const occurrence=beeperDigest([current.binding,activity.since]);
        let record=this.host.publish(occurrence,current.binding);
        if(views.some(view=>view.id===record.id))continue;
        if(record.state==='pending'&&record.expiresAt<=this.now())record=this.host.store.transition(record.id,'pending','expired');
        // All text is read fresh. No question body or answer is stored in SQLite.
        const prompt=visibleScreenText(current.screen.rows);
        views.push({id:record.id,revision:record.revision,state:record.state,label:current.target.label,agent:current.session.agent,
          prompt:prompt.length>BEEPER_MAX_PROMPT_CHARS?'질문이 길어 삐삐함에 모두 표시할 수 없습니다. 원래 워크룸에서 내용을 확인하고 답변하세요.':prompt,
          options:beeperWorkroomOptions(current.screen.rows).map(({optionId,label})=>({optionId,label})),createdAt:record.createdAt,expiresAt:record.expiresAt,targetId:activity.targetId,sessionId:activity.sessionId});
    }
    return {questions:views,unavailable};
  }
  reply(request:unknown){return this.host.reply(request,this.authority);}
  receipt(id:string){return this.host.receipt(id,this.authority);}
  async perform(value:unknown):Promise<BeeperLocalResult>{
    const r=normalizeBeeperLocalRequest(value);if(r.operation==='list')return this.list();
    const record=r.operation==='reply'?await this.reply(r.reply):this.receipt(r.id);
    return {receipt:{id:record.id,revision:record.revision,state:record.state}};
  }
}
