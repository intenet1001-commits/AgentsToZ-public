import {createHash,randomUUID} from 'node:crypto';
import type {PaseoAgent,PaseoAgentHandle,PaseoAgentPermissionResponse} from '@getpaseo/client';
import type {WorkroomConversationJournal} from './workroomConversationJournal';
import {submissionKey,submissionOwnerDigest,type StoredSubmission} from './workroomSubmissions';
import {PaseoLaunchError} from './paseoLaunchProtocol';

const object=(value:unknown):Record<string,unknown>|null=>
  value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

const text=(value:unknown,max:number):value is string=>
  typeof value==='string'&&value.length>0&&value.length<=max&&value===value.trim()&&!/[\p{Cc}\p{Cf}]/u.test(value);

export function paseoQuestionChoice(agent:PaseoAgent,turnId:string,serverId:string){
  if(agent.activeTurn?.turnId!==turnId||agent.pendingPermissions?.length!==1)return null;
  const request=agent.pendingPermissions[0]!;
  const supported=request.provider==='claude'&&request.name==='AskUserQuestion'||request.provider==='codex'&&request.name==='request_user_input';
  if(request.kind!=='question'||!supported||request.provider!==agent.provider||!text(request.id,240))return null;
  const questions:unknown=request.input?.questions;
  if(!Array.isArray(questions)||questions.length<1||questions.length>4)return null;

  const choices:{header:string;question:string;options:string[]}[]=[];
  for(const raw of questions){
    const question=object(raw);
    if(!question||question.isSecret===true||question.multiSelect===true
      ||!text(question.header,96)||Object.hasOwn(Object.prototype,question.header)
      ||!text(question.question,420)||!Array.isArray(question.options)
      ||question.options.length<2||question.options.length>8)return null;
    const options=question.options.map(option=>object(option)?.label);
    if(!options.every(option=>text(option,96))||new Set(options).size!==options.length)return null;
    choices.push({header:question.header,question:question.question,options});
  }
  if(new Set(choices.map(choice=>choice.header)).size!==choices.length)return null;
  const questionRef=createHash('sha256').update(JSON.stringify([serverId,agent.id,turnId,request.id,request.provider,choices])).digest('hex');
  const launchFingerprint=agent.metadata?.[PASEO_LAUNCH_MARKER];
  const legacyRef=launchFingerprint?hash([launchFingerprint,turnId,request.id,request.provider,choices]):null;
  return {requestId:request.id,questionRef,legacyRef,questions:choices.map(({question,options})=>({question,options})),
    response(selections:readonly number[]):Extract<PaseoAgentPermissionResponse,{behavior:'allow'}>|null{
      if(selections.length!==choices.length||selections.some((index,i)=>!Number.isInteger(index)||index<1||index>choices[i]!.options.length))return null;
      return {behavior:'allow',updatedInput:{answers:Object.fromEntries(choices.map(({header,options},i)=>[header,options[selections[i]!-1]!]))}};
    }};
}

export const PASEO_LAUNCH_MARKER='agentstoz.launch';
export const PASEO_LAUNCH_OWNER='paseo-launch:local-profile';
const LEGACY_QUESTION_SCOPE='paseo-remote-question-v1';
const QUESTION_SCOPE='paseo-question-v2';
const QUESTION_OWNER='paseo:local-profile';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function paseoQuestionBinding(input:{
  targetId:string;localServerId:string;serverId:string;cwd:string;registrationId?:string;workspaceId?:string;
}){
  return hash([input.targetId,input.localServerId,input.serverId,input.registrationId??null,input.workspaceId??null,input.cwd]);
}

export function paseoQuestionReceipt(input:{
  store:WorkroomConversationJournal;sessionId:string;targetId:string;binding:string;questionRef:string;selections:readonly number[];
  legacyLaunch?:{requestId:string;binding:string};
}){
  const {store,sessionId,targetId,binding,questionRef,selections,legacyLaunch}=input;
  const intentHash=hash(selections);
  const key=submissionKey({owner:QUESTION_OWNER,scope:QUESTION_SCOPE,sessionId},questionRef);
  const legacyKey=legacyLaunch?submissionKey({owner:PASEO_LAUNCH_OWNER,scope:LEGACY_QUESTION_SCOPE,sessionId},
    hash([legacyLaunch.requestId,questionRef])):null;
  const receipt=(row:StoredSubmission,expectedBinding:string|null=binding)=>{
    if(row.intentHash!==intentHash||(expectedBinding!==null&&row.binding!==expectedBinding)||row.targetId!==targetId||row.sessionId!==sessionId)
      throw new PaseoLaunchError('같은 Paseo 질문에는 처음 선택한 답만 조회할 수 있습니다.','PASEO_QUESTION_CONFLICT',409);
    return row.state==='written';
  };
  return {
    previous(){
      const row=store.submission(key);
      if(row)return receipt(row);
      const legacy=legacyKey?store.submission(legacyKey):null;
      return legacy&&legacyLaunch?receipt(legacy,legacyLaunch.binding):undefined;
    },
    async answer(handle:PaseoAgentHandle,agent:PaseoAgent,question:NonNullable<ReturnType<typeof paseoQuestionChoice>>,
      recheck:()=>Promise<boolean>,recheckAfterSend:()=>Promise<boolean>,active:()=>boolean,onSend?:()=>void){
      const response=question.questionRef===questionRef?question.response(selections):null;
      const changed=()=>new PaseoLaunchError('원래 Paseo 질문과 현재 선택지를 다시 확인하세요.','PASEO_QUESTION_CHANGED',409);
      if(!response)throw changed();
      if(question.legacyRef){
        const legacy=store.submissionByFingerprint(submissionOwnerDigest(PASEO_LAUNCH_OWNER),LEGACY_QUESTION_SCOPE,sessionId,targetId,question.legacyRef);
        if(legacy)return receipt(legacy,legacyLaunch?.binding??null);
      }
      let sent=false,invalidated=false,settle!:(confirmed:boolean)=>void;
      const resolution=new Promise<boolean>(resolve=>{settle=resolve;});
      const entries=(answers:unknown)=>Object.entries(object(answers)??{}).sort(([a],[b])=>a.localeCompare(b));
      const expectedAnswer=hash(entries(response.updatedInput?.answers));
      const subscription=handle.timeline.subscribe(({agentId,event})=>{
        if(agentId!==sessionId)return;
        if(event.type==='replacement'||event.type==='subscription_restored'||event.type==='error'){
          invalidated=true;settle(false);return;
        }
        if(event.type!=='permission_resolved'||event.requestId!==question.requestId)return;
        if(!sent)invalidated=true;
        settle(sent&&event.provider===agent.provider&&event.resolution.behavior==='allow'
          &&hash(entries(event.resolution.updatedInput?.answers))===expectedAnswer);
      });
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{
        await subscription.ready;
        const current=await recheck();
        if(!active())throw changed();
        const existing=store.submission(key);
        if(existing)return receipt(existing);
        if(!current||invalidated)throw changed();
        const epoch=randomUUID();
        const row=store.prepareSubmission({key,id:questionRef,owner:submissionOwnerDigest(QUESTION_OWNER),scope:QUESTION_SCOPE,
          sessionId,targetId,binding,revision:0,fingerprint:questionRef,intentHash,epoch,bootId:store.bootId,state:'prepared'});
        if(row.epoch!==epoch)return receipt(row);
        store.transitionSubmission(key,'prepared','write_started');
        sent=true;
        onSend?.();
        try{
          await handle.respondToPermission({requestId:question.requestId,response});
          const deadline=new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),2200);});
          if(await Promise.race([resolution,deadline])&&await recheckAfterSend()){
            store.transitionSubmission(key,'write_started','written');
            return true;
          }
        }catch{/* A possible write can only be resolved from the original receipt. */}
        try{store.transitionSubmission(key,'write_started','unknown');}catch{/* The write_started row also fences replay. */}
        return false;
      }finally{
        clearTimeout(timer);
        subscription();
      }
    },
  };
}
