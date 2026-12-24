import {createHash,randomUUID} from 'node:crypto';
import {unwatchFile,watch,watchFile} from 'node:fs';
import {basename,dirname} from 'node:path';
import type {WorkroomConversationJournal} from './workroomConversationJournal';
import {submissionKey,submissionOwnerDigest,type StoredSubmission} from './workroomSubmissions';
import {LiveExternalInputBlocked} from './liveExternalInput';
import type {PaseoLiveSession} from './livePaseoDesktop';

export interface LiveDesktopScope {
 observe():Promise<unknown>;
 type(observationId:string,ref:string,requestId:string,text:string):Promise<unknown>;
 press(observationId:string,ref:string,requestId:string):Promise<unknown>;
 release():void;
}
type Journal=Pick<WorkroomConversationJournal,'bootId'|'submission'|'prepareSubmission'|'transitionSubmission'|'unsettledSubmissions'>;
export interface LiveDesktopSelection {model:string;effort:string;previousModel:string;previousEffort:string}
type HermesProviderWitness={model:string;provider:'anthropic'|'openai-codex';nonce:string;expires:number};
type HermesEffortTier='low'|'medium'|'high';
type HermesEffortWitness=HermesProviderWitness&{effort:HermesEffortTier};
interface HermesConfigurationControls {
 inspectProvider(model:string):Promise<HermesProviderWitness|null>;
 submit(command:string,stillCurrent:()=>boolean,witness?:HermesProviderWitness):Promise<void>;
 inspectEffort?(model:string):Promise<HermesEffortWitness|null>;
 setEffort?(effort:HermesEffortTier,stillCurrent:()=>boolean,before:HermesEffortWitness):Promise<void>;
}
export interface LiveDesktopTurn {
 beginSubmission?():void;
 verifyBinding?():Promise<boolean>;
 configure?(scope:LiveDesktopScope,process:string,requestId:string,allowed:()=>boolean,configureHermes?:HermesConfigurationControls):Promise<LiveDesktopSelection|null>;
 configurationSelection?:LiveDesktopSelection;
 verifyConfiguration?():Promise<boolean>;
 dispose?():void;
 read():{accepted:boolean;completed:boolean;output:string;unavailable?:true;configurationRuntime?:{model:string;effort?:string}};
 /** Only set after the input host acknowledged Send and the original conversation has yet to record the input. */
 abandonConfirmation?():void;
 watchReceipt?(changed:()=>void):(()=>void)|undefined;
}
export interface LiveDesktopSendOptions {configure?: false}
export interface LiveDesktopTarget {sessionId:string;title:string;bundleId:string;targetId:string;cwd:string;projectCwd?:string;nativeConversationKey?:string;paseo?:PaseoLiveSession}
interface Dependencies {
 control(owner:string,bundleId:string,allowed:()=>boolean,acceptsPid?:(pid:number)=>boolean):Promise<LiveDesktopScope>;
 reveal(target:LiveDesktopTarget,allowed:()=>boolean):Promise<boolean>;
 checkBeforeReveal?:true;
 keepVisibleConversation?(target:LiveDesktopTarget,pid:number):boolean;
 acceptsProcess?(target:LiveDesktopTarget,pid:number):boolean;
 turn(sessionId:string,text:string,cwd:string,title:string,target:LiveDesktopTarget):Promise<LiveDesktopTurn|null>;
 journal():Journal;
 wait(ms:number):Promise<void>;
 now?():number;
}
const RECEIPT_OWNER='live-external-desktop';
const HERMES_MODEL_COMMAND=/^\/model [a-z0-9][a-z0-9._-]{1,100} --provider (?:anthropic|openai-codex) --session --reasoning (?:low|medium|high)$/;
const HERMES_WITNESS=/^([a-z0-9][a-z0-9._-]{1,55}) (anthropic|openai-codex) ([0-9a-f]{12}) (\d{13})$/;
const HERMES_EFFORT_WITNESS=/^([a-z0-9][a-z0-9._-]{1,55}) (anthropic|openai-codex) (low|medium|high) ([0-9a-f]{12}) (\d{13})$/;
const hermesProviderControl=(rows:Record<string,unknown>[],target:LiveDesktopTarget)=>{
 if(target.bundleId!=='com.nousresearch.hermes')return;
 const prefix=`AgentsToZ Hermes ${target.sessionId} local `;
 const candidates=rows.filter(row=>row.role==='button'&&typeof row.name==='string'&&row.name.startsWith(prefix));
 if(candidates.length!==1)return;
 const row=candidates[0]!;
 if(typeof row.ref!=='string'||row.disabled===true)return;
 const label=(row.name as string).slice(prefix.length);
 if(label==='refresh')return {ref:row.ref};
 const match=HERMES_WITNESS.exec(label);
 if(!match)return;
 return {ref:row.ref,receipt:{model:match[1]!,provider:match[2] as HermesProviderWitness['provider'],nonce:match[3]!,expires:Number(match[4])}};
};
function hermesEffortControl(rows:Record<string,unknown>[],target:LiveDesktopTarget){
 if(target.bundleId!=='com.nousresearch.hermes')return;
 const prefix=`AgentsToZ Hermes ${target.sessionId} local `;
 const buttons=rows.filter(row=>row.role==='button'&&row.disabled!==true&&typeof row.ref==='string');
 const status=buttons.filter(row=>typeof row.name==='string'&&row.name.startsWith(`${prefix}effort `));
 if(status.length!==1)return;
 const statusRow=status[0]!;
 const match=HERMES_EFFORT_WITNESS.exec((statusRow.name as string).slice(`${prefix}effort `.length));
 if(!match)return;
 const receipt:HermesEffortWitness={model:match[1]!,provider:match[2] as HermesProviderWitness['provider'],
  effort:match[3] as HermesEffortTier,nonce:match[4]!,expires:Number(match[5])};
 return {receipt,setting(tier:HermesEffortTier){
  const exact=buttons.filter(row=>row.name===`${prefix}set-effort ${tier} ${receipt.nonce}`);
  return exact.length===1?exact[0]!.ref as string:undefined;
 }};
}
const RECEIPT_WINDOW_MS=20_000;
const UNKNOWN_TURN={accepted:false,completed:false,output:'',unavailable:true} as const;

/** The native host took the input. Keep observing its original transcript for a bounded time. */
export function waitForLiveDesktopAcceptance(turn:LiveDesktopTurn,receipt?:{accepted():void;unknown():void},now=Date.now):LiveDesktopTurn{
 const expires=now()+RECEIPT_WINDOW_MS;
 let state:'pending'|'written'|'unknown'='pending';
 const abandon=()=>{
  if(state!=='pending')return;
  state='unknown';
  try{receipt?.unknown();}catch{/* An unsettled journal row still fences further input. */}
 };
 return {abandonConfirmation:abandon,configurationSelection:turn.configurationSelection,dispose:turn.dispose,watchReceipt:turn.watchReceipt,read:()=>{
  if(state==='unknown')return UNKNOWN_TURN;
  if(state==='written')return turn.read();
  if(now()>=expires){abandon();return UNKNOWN_TURN;}
  try{
   const result=turn.read();
   if(result.accepted){receipt?.accepted();state='written';}
   else if(result.unavailable){abandon();return UNKNOWN_TURN;}
   return result;
  }catch{abandon();return UNKNOWN_TURN;}
 }};
}
// Bun's macOS file events can arrive seconds after an append. Poll only the bound files
// while this receipt is observed. Its reader still needs the original inode and turn evidence.
export function watchLiveReceiptFile(path:string,changed:()=>void,wal=false):(()=>void)|undefined{
 if(process.platform!=='darwin'){
  const name=basename(path);
  try{
   const watcher=watch(dirname(path),{persistent:false},(_event,entry)=>{
    if(entry===name||wal&&entry===`${name}-wal`)changed();
   });
   watcher.on('error',()=>watcher.close());
   return ()=>watcher.close();
  }catch{return undefined;}
 }
 const paths=wal?[path,`${path}-wal`]:[path];
 const notify=()=>changed();
 const stop=()=>{for(const watched of paths)unwatchFile(watched,notify);};
 try{
  for(const watched of paths)watchFile(watched,{persistent:false,interval:250},notify);
  return stop;
 }catch{stop();return undefined;}
}

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object=(v:unknown):Record<string,unknown>|undefined=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:undefined;
const sortedTitle=(v:unknown)=>typeof v==='string'?v.normalize('NFC').trim():'';
const sendNames=new Set(['send','send message','send prompt','보내기','메시지 보내기','전송']);
const stopNames=new Set(['stop generating','stop response','stop generation','interrupt turn','응답 중지','생성 중지']);
const composerNames=new Set(['','message','prompt','ask anything','message agent...','send a message','write a message','message claude','프롬프트','명령을 보려면 /를 입력하세요','메시지','무엇이든 물어보세요','메시지 입력']);
const failure=(message:string):never=>{throw new LiveExternalInputBlocked(message);};

/** Expect a single ordinary window and an exact, separately observed chat title. Sidebar links are never title proof. */
function conversationView(raw:unknown,target:LiveDesktopTarget,requireTitle=true){
 const result=object(raw),view=object(result?.observation),app=object(view?.application);
 const scope=object(view?.scope),identity=object(scope?.application);
 const paseo=target.paseo?.paseo;
 if(result?.success!==true||typeof result.observationId!=='string'||typeof app?.bundleId!=='string'||app.bundleId.toLowerCase()!==target.bundleId
   ||(paseo&&(!paseo.serverId||view?.paseoServerId!==paseo.serverId||view?.paseoAgentId!==paseo.agentId))
   ||scope?.kind!=='application'||identity?.bundleId!==app.bundleId||!Number.isSafeInteger(identity.pid)
   ||typeof identity.processStart!=='string'||!Array.isArray(view?.elements)||view.truncated===true)return null;
 const rows=view.elements.map(object).filter(row=>row!==undefined);
 const windows=rows.filter(e=>e.role==='window');
 const title=sortedTitle(target.title),hermesProvider=hermesProviderControl(rows,target),hermesEffort=hermesEffortControl(rows,target);
 const effortReaders=target.bundleId==='com.nousresearch.hermes'?rows.filter(e=>e.role==='button'&&e.disabled!==true
  &&typeof e.ref==='string'&&e.name===`AgentsToZ Hermes ${target.sessionId} local inspect-effort`):[];
 if(!title||windows.length!==1||windows[0]?.minimized===true||rows.some(e=>e.dialog===true||e.secure===true)
   ||(requireTitle&&!target.nativeConversationKey&&!target.paseo&&!hermesProvider&&!hermesEffort&&sortedTitle(windows[0]?.name)!==title&&rows.filter(e=>e.role==='heading'&&sortedTitle(e.name??e.value)===title).length!==1))return null;
 const inConversation=(e:Record<string,unknown>)=>!target.nativeConversationKey||e.conversationKey===target.nativeConversationKey;
 return {id:result.observationId,app:JSON.stringify([identity.bundleId,identity.pid,identity.processStart]),pid:identity.pid as number,
  view,rows,inConversation,hermesProvider,hermesEffort,effortReaders};
}

function composerSnapshot(raw:unknown,target:LiveDesktopTarget,expected:string,requireTitle=true,requireFocus=true){
 const observed=conversationView(raw,target,requireTitle);
 if(!observed)return null;
 const {id,app,pid,view,rows,inConversation,hermesProvider,hermesEffort,effortReaders}=observed;
 const paseo=target.paseo?.paseo;
 const paseoDigest=paseo&&typeof view?.paseoDraftDigest==='string'?view.paseoDraftDigest:undefined;
 const digest=target.nativeConversationKey||paseoDigest?createHash('sha256').update(expected).digest('hex'):null;
 const editors=rows.filter(e=>e.role==='textarea'&&(!requireFocus||e.focused===true)&&e.disabled!==true&&inConversation(e)&&composerNames.has(sortedTitle(e.name).toLowerCase()));
 if(editors.length!==1||typeof editors[0]?.ref!=='string'
   ||(digest?(paseoDigest??editors[0].draftDigest)!==digest:(editors[0]?.value??'')!==expected))return null;
 const buttons=rows.filter(e=>e.role==='button'&&e.disabled!==true&&typeof e.ref==='string'&&inConversation(e)&&(!target.nativeConversationKey||e.draftDigest===digest)&&sendNames.has(sortedTitle(e.name).toLowerCase()));
 const focus=paseo?rows.filter(e=>e.role==='button'&&e.disabled!==true&&typeof e.ref==='string'
   &&e.name===`AgentsToZ composer ${paseo.serverId} ${paseo.agentId}`):[];
 // Observation application IDs change by design. The scope pins the same process across observations.
 return {id,app,pid,editor:editors[0].ref,
   send:buttons.length===1?buttons[0]?.ref as string:undefined,focus:focus.length===1?focus[0]?.ref as string:undefined,
   hermesProvider,hermesEffort,hermesEffortReader:effortReaders.length===1?effortReaders[0]!.ref as string:undefined,paseoDigest};
}

const actionReceipt=(raw:unknown,id:string)=>{
 const receipt=object(object(raw)?.receipt);
 if(receipt?.requestId!==id)return null;
 const reason=receipt.guardReason??receipt.reason;
 return {state:receipt.state,reason:typeof reason==='string'&&/^[a-z-]{1,60}$/.test(reason)?` (${reason})`:''};
};

/** The journal fences a write before AX input. We never replay a press after an uncertain transport or app result. */
export class LiveDesktopComposer {
 private occupied=new Set<string>();
 constructor(private deps:Dependencies){}
 async interrupt(owner:string,target:LiveDesktopTarget,requestId:string,allowed:()=>boolean):Promise<'interrupt-requested'|'not-sent'|'unknown'>{
  if(!allowed()||this.occupied.has(target.bundleId))return 'not-sent';
  this.occupied.add(target.bundleId);
  let scope:LiveDesktopScope|undefined,wrote=false;
  try{
   const acceptsPid=this.deps.acceptsProcess?(pid:number)=>this.deps.acceptsProcess!(target,pid):undefined;
   scope=await this.deps.control(owner,target.bundleId,allowed,acceptsPid);
   if(!allowed()||!await this.deps.reveal(target,allowed))return 'not-sent';
   const observed=conversationView(await scope.observe(),target);
   if(!observed||acceptsPid?.(observed.pid)===false||!allowed())return 'not-sent';
   const stop=observed.rows.filter(e=>e.role==='button'&&e.disabled!==true&&typeof e.ref==='string'
    &&observed.inConversation(e)&&stopNames.has(sortedTitle(e.name).toLowerCase()));
   if(stop.length!==1)return 'not-sent';
   wrote=true;
   const receipt=actionReceipt(await scope.press(observed.id,stop[0]!.ref as string,requestId),requestId);
   return receipt?.state==='confirmed'||receipt?.state==='dispatched-unverified'?'interrupt-requested':receipt?.state==='refused'?'not-sent':'unknown';
  }catch{return wrote?'unknown':'not-sent';}
  finally{try{scope?.release();}finally{this.occupied.delete(target.bundleId);}}
 }
 async send(owner:string,target:LiveDesktopTarget,requestId:string,text:string,allowed:()=>boolean,options?:LiveDesktopSendOptions):Promise<LiveDesktopTurn|undefined>{
  const exactDraft=!!(target.nativeConversationKey||target.paseo);
  const needsPaseoDigest=!!target.paseo&&(text.length>160||/[\n\t]/u.test(text));
  const tooLong=exactDraft?Buffer.byteLength(text)>4000:text.length>160;
  const invalidControl=exactDraft?/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text):/[\u0000-\u001f\u007f]/u.test(text);
  if(!text.trim()||tooLong||invalidControl||text.trimStart().startsWith('/'))
   return failure(exactDraft?'이 앱에 넣을 지시는 4,000바이트까지 입력할 수 있습니다.':'외부 앱에 넣을 한 줄 지시는 160자까지 입력할 수 있습니다.');
  if(!allowed())return failure('이 모바일의 입력 권한이 변경되었습니다.');
  if(this.occupied.has(target.bundleId))return failure('이 앱의 다른 라이브 입력이 진행 중입니다.');
  const scopeOwner=RECEIPT_OWNER+':'+owner;
  const key=submissionKey({owner:scopeOwner,sessionId:target.sessionId},requestId);
  const fingerprint=hash([target.sessionId,target.targetId,target.bundleId,text]);
  const journal=this.deps.journal();
  const previous=journal.submission(key);
  if(previous){
   if(previous.fingerprint!==fingerprint)throw Error('같은 요청 ID의 지시가 변경되었습니다.');
   if(previous.state==='written')return;
   throw Error('이 요청은 이미 처리됐거나 결과가 미확정입니다. 원래 대화 화면에서 확인하세요.');
  }
  if(journal.unsettledSubmissions(submissionOwnerDigest(RECEIPT_OWNER),target.sessionId,1).length)
   throw Error('이 대화의 이전 입력이 미확정입니다. 원래 대화에서 전송 결과를 확인하세요.');
  this.occupied.add(target.bundleId);
  let scope:LiveDesktopScope|undefined,turn:LiveDesktopTurn|null=null,keepTurn=false;
  try{
   const acceptsPid=this.deps.acceptsProcess
    ?(pid:number)=>this.deps.acceptsProcess!(target,pid)
    :undefined;
   scope=await this.deps.control(owner,target.bundleId,allowed,acceptsPid);
   let initial:ReturnType<typeof composerSnapshot>=null;
   if(this.deps.checkBeforeReveal){
    const observed=await scope.observe();
    const beforeNavigation=composerSnapshot(observed,target,'',false);
    if(!beforeNavigation||this.deps.acceptsProcess?.(target,beforeNavigation.pid)===false||!allowed())
     return failure('프로젝트 창에서 사람의 초안이나 승인 화면을 확인하세요. 빈 입력창이 확인되면 다시 보낼 수 있습니다.');
    if(this.deps.keepVisibleConversation?.(target,beforeNavigation.pid)!==false)initial=composerSnapshot(observed,target,'');
   }
   if(!initial&&(!allowed()||!await this.deps.reveal(target,allowed)))return failure('아젠투지가 원래 앱 대화를 확인하지 못했습니다.');
   let focusedPaseo=false;
   for(let i=0;i<3&&!initial;i++){
    if(i)await this.deps.wait(300);
    const observation=await scope.observe();
    initial=composerSnapshot(observation,target,'');
    if(!initial&&target.paseo&&!focusedPaseo&&i<2&&allowed()){
     const ready=composerSnapshot(observation,target,'',true,false);
     if(ready?.focus){
      focusedPaseo=true;
      const id=randomUUID(),result=actionReceipt(await scope.press(ready.id,ready.focus,id),id);
      if(result?.state!=='confirmed'&&result?.state!=='dispatched-unverified')return failure('Paseo의 원래 작성창에 입력 위치를 옮기지 못했습니다.'+(result?.reason??''));
     }
    }
   }
   if(!initial||!allowed())return failure(target.paseo
     ?'Paseo의 최신 AgentsToZ 플러그인과 올바른 호스트의 빈 입력창을 확인하세요.'
    :'원래 대화의 빈 입력창을 확인하세요. 사람의 초안이나 승인 화면이 열려 있으면 보냄을 보류합니다.');
   if(needsPaseoDigest&&!initial.paseoDigest)return failure('긴 지시나 여러 줄을 보내려면 이 Mac의 아젠투지 Control을 업데이트하세요.');
   if(this.deps.acceptsProcess?.(target,initial.pid)===false)return failure('이 프로젝트에 연결된 원래 앱 창을 Mac에서 열어 주세요.');
   turn=await this.deps.turn(target.sessionId,text,target.cwd,target.title,target);
   if(!turn||!allowed())return failure('이 대화의 원래 실행 기록을 확인하지 못했습니다.');
   if(turn.verifyBinding&&await turn.verifyBinding()!==true)return failure('Paseo 호스트 또는 등록 프로젝트의 작업공간 연결이 변경되었습니다.');
   const originalApp=initial.app,control=scope,hermes=target.bundleId==='com.nousresearch.hermes';
   let configured=hermes||options?.configure===false?undefined:await turn.configure?.(control,originalApp,requestId,allowed);
   if(configured&&turn.verifyBinding&&await turn.verifyBinding()!==true)return failure('Paseo 호스트 또는 등록 프로젝트의 작업공간 연결이 변경되었습니다.');
   let current=composerSnapshot(await control.observe(),target,'');
   if(!current||current.app!==originalApp||!allowed()||initial.paseoDigest&&!current.paseoDigest)return failure('입력할 앱 또는 대화가 바뀌었습니다.');
   const stored:StoredSubmission={id:requestId,key,owner:submissionOwnerDigest(RECEIPT_OWNER),sessionId:target.sessionId,targetId:'live-desktop',binding:hash([target.targetId,target.bundleId,originalApp]),
    revision:0,fingerprint,intentHash:fingerprint,epoch:randomUUID(),bootId:journal.bootId,state:'prepared'};
   journal.prepareSubmission(stored);
   journal.transitionSubmission(key,'prepared','write_started');
   try{
    let nativeEffort:HermesEffortWitness|undefined;
    const fresh=(receipt:HermesProviderWitness|undefined)=>!!receipt&&receipt.expires>=Date.now()&&receipt.expires-Date.now()<=6_500;
    const sameEffort=(expected:HermesEffortWitness,actual:HermesEffortWitness|undefined)=>
     fresh(actual)&&actual?.nonce===expected.nonce&&actual.model===expected.model&&actual.provider===expected.provider&&actual.effort===expected.effort;
    if(hermes&&options?.configure!==false&&turn.configure){
     const same=(expected:HermesProviderWitness|undefined,actual:HermesProviderWitness|undefined)=>
      !expected||fresh(actual)&&actual?.nonce===expected.nonce&&actual.model===expected.model&&actual.provider===expected.provider;
     configured=await turn.configure(control,originalApp,requestId,allowed,{
      inspectEffort:async model=>{
       const before=composerSnapshot(await control.observe(),target,'');
       const ref=before?.hermesEffortReader;
       if(!before||!ref||before.app!==originalApp||!allowed())return null;
       const id=randomUUID(),pressed=actionReceipt(await control.press(before.id,ref,id),id);
       if(pressed?.state!=='confirmed'&&pressed?.state!=='dispatched-unverified')return null;
       for(let attempt=0;attempt<8&&allowed();attempt++){
        const after=composerSnapshot(await control.observe(),target,'');
        if(after&&after.app!==originalApp)return null;
        const receipt=after?.hermesEffort?.receipt;
        if(receipt?.model===model&&receipt.nonce!==before.hermesEffort?.receipt.nonce&&fresh(receipt))return receipt;
        await this.deps.wait(150);
       }
       return null;
      },
      setEffort:async(effort,stillCurrent,expected)=>{
       const before=composerSnapshot(await control.observe(),target,'');
       const ref=before?.hermesEffort?.setting(effort);
       if(!before||!ref||before.app!==originalApp||!allowed()||!stillCurrent()||!sameEffort(expected,before.hermesEffort?.receipt))
        throw Error('Hermes 대화 또는 에포트가 바뀌었습니다.');
       const id=randomUUID(),pressed=actionReceipt(await control.press(before.id,ref,id),id);
       if(pressed?.state!=='confirmed'&&pressed?.state!=='dispatched-unverified')throw Error('Hermes 에포트 변경 접수를 확인하지 못했습니다.');
       for(let attempt=0;attempt<22&&allowed()&&stillCurrent();attempt++){
        const after=composerSnapshot(await control.observe(),target,'');
        if(after&&after.app!==originalApp)break;
        const receipt=after?.hermesEffort?.receipt;
        if(receipt?.nonce!==expected.nonce&&receipt?.model===expected.model&&receipt.provider===expected.provider&&receipt.effort===effort&&fresh(receipt)){
         nativeEffort=receipt;
         return;
        }
        // A gateway refresh can replace the plugin's receipt after its configuration write. Read the same session once.
        if(attempt===8&&after?.hermesEffortReader&&after.app===originalApp&&allowed()&&stillCurrent()){
         const readId=randomUUID(),read=actionReceipt(await control.press(after.id,after.hermesEffortReader,readId),readId);
         if(read?.state!=='confirmed'&&read?.state!=='dispatched-unverified')break;
        }
        await this.deps.wait(150);
       }
       throw Error('Hermes의 원래 대화에 반영된 에포트를 확인하지 못했습니다.');
      },
      inspectProvider:async model=>{
       const before=composerSnapshot(await control.observe(),target,'');
       if(!before?.hermesProvider||before.app!==originalApp||!allowed())return null;
       const id=randomUUID(),pressed=actionReceipt(await control.press(before.id,before.hermesProvider.ref,id),id);
       if(pressed?.state!=='confirmed'&&pressed?.state!=='dispatched-unverified')return null;
       for(let attempt=0;attempt<8&&allowed();attempt++){
        const after=composerSnapshot(await control.observe(),target,'');
        if(after&&after.app!==originalApp)return null;
        const receipt=after?.hermesProvider?.receipt;
        if(receipt&&receipt.model===model&&receipt.nonce!==before.hermesProvider.receipt?.nonce&&fresh(receipt))return receipt;
        await this.deps.wait(150);
       }
       return null;
      },
      submit:async(command,stillCurrent,witness)=>{
       // Only the host-generated model/effort command may take this path. A reviewed user draft cannot be a slash command.
       if(!HERMES_MODEL_COMMAND.test(command))throw Error('Hermes 세션 설정 명령을 확인하지 못했습니다.');
       const empty=composerSnapshot(await control.observe(),target,'');
       if(!empty||empty.app!==originalApp||!allowed()||!stillCurrent()||!same(witness,empty.hermesProvider?.receipt))
        throw Error('Hermes 대화 또는 설정이 변경되었습니다.');
       const fillId=randomUUID(),fill=actionReceipt(await control.type(empty.id,empty.editor,fillId,command),fillId);
       if(fill?.state!=='confirmed'||!allowed())throw Error('Hermes 세션 설정 입력을 확인하지 못했습니다.');
       const drafted=composerSnapshot(await control.observe(),target,command);
       if(!drafted?.send||drafted.app!==originalApp||!allowed()||!stillCurrent()||!same(witness,drafted.hermesProvider?.receipt))
        throw Error('Hermes 세션 설정을 보낼 같은 대화를 확인하지 못했습니다.');
       const sendId=randomUUID(),sent=actionReceipt(await control.press(drafted.id,drafted.send,sendId),sendId);
       if(sent?.state!=='confirmed'&&sent?.state!=='dispatched-unverified')throw Error('Hermes 세션 설정 전송 결과를 확인하지 못했습니다.');
      },
     });
     current=composerSnapshot(await control.observe(),target,'');
     if(!current||current.app!==originalApp||!allowed())throw Error('입력할 앱 또는 대화가 바뀌었습니다.');
    }
    if(configured)turn.configurationSelection=configured;
    const fillId=randomUUID(),fill=actionReceipt(await scope.type(current.id,current.editor,fillId,text),fillId);
    if(fill?.state==='refused'){
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('Control이 입력을 중단했습니다.'+fill.reason);
    }
    if(fill?.state!=='confirmed'||!allowed())throw Error('초안 입력을 확인하지 못했습니다.');
    const drafted=composerSnapshot(await scope.observe(),target,text);
    if(!drafted?.send||drafted.app!==current.app||!allowed()||current.paseoDigest&&!drafted.paseoDigest)throw Error('초안 또는 보낼 대화가 바뀌었습니다.');
    if(turn.verifyBinding&&await turn.verifyBinding()!==true){
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('Paseo 작업공간 연결이 변경되었습니다. 원래 작성창에 남은 초안을 확인하세요.');
    }
    if(configured&&await turn.verifyConfiguration?.()!==true){
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('대화 설정이 바뀌었습니다. Mac의 원래 작성창에서 초안을 확인하세요.');
    }
    if(nativeEffort&&!sameEffort(nativeEffort,drafted.hermesEffort?.receipt)){
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('Hermes 대화 에포트 확인이 만료되거나 바뀌었습니다. Mac의 원래 작성창에서 초안을 확인하세요.');
    }
    try{turn.beginSubmission?.();}
    catch{
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('원래 대화의 실행 기록 연결이 끝났습니다. Mac에서 남은 초안을 확인하세요.');
    }
    const sendId=randomUUID(),sent=actionReceipt(await scope.press(drafted.id,drafted.send,sendId),sendId);
    if(sent?.state==='refused'){
     journal.transitionSubmission(key,'write_started','rejected');
     return failure('Control이 전송을 중단했습니다. 원래 채팅창에 남은 초안을 확인하세요.'+sent.reason);
    }
    if(sent?.state!=='confirmed'&&sent?.state!=='dispatched-unverified')throw Error('Control의 전송 결과가 미확정입니다.');
    if(!allowed())throw Error('입력 권한이 변경되었습니다.');
    if(turn.read().accepted){
     journal.transitionSubmission(key,'write_started','written');
     keepTurn=true;
     return turn;
    }
    // Control is released on return. Only the original pre-write transcript witness may now settle this receipt.
    keepTurn=true;
    return waitForLiveDesktopAcceptance(turn,{
     accepted:()=>journal.transitionSubmission(key,'write_started','written'),
     unknown:()=>journal.transitionSubmission(key,'write_started','unknown'),
    },this.deps.now);
   }catch(error){
    if(journal.submission(key)?.state==='write_started')journal.transitionSubmission(key,'write_started','unknown');
    if(error instanceof LiveExternalInputBlocked&&journal.submission(key)?.state==='rejected')throw error;
    throw Error(`${error instanceof Error?error.message:'외부 대화 전송 결과가 미확정입니다.'} 같은 지시는 원래 대화에서 확인하세요.`);
   }
  }finally{
   try{if(!keepTurn)turn?.dispose?.();}finally{
    try{scope?.release();}finally{this.occupied.delete(target.bundleId);}
   }
  }
 }
}
