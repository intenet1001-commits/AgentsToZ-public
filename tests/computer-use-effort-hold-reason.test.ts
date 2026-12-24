/**
 * A hold the AI declares while its input's outcome is still open (state `unknown`) keeps its reason after the receipt
 * settles the input. Before the 12-15 review fix the receipt overwrote it with `result-read`, so the panel and the next
 * AI lost why the phase stopped (live: Hermes 「Reverse word reef」, option-unavailable → result-read).
 */
import {expect,test} from 'bun:test';
import {ComputerUseEffort} from '../src/computerUseEffort';

const bundleId='com.anthropic.claudefordesktop',connectionId='controller_1',grant='a'.repeat(64),conversation='테스트 대화';
function fixture(){
  let now=1_000_000,selection='medium',picker=false,sequence=0;
  const host=new ComputerUseEffort(()=>now,true);
  const call=async(body:any):Promise<any>=>{
    if(body.operation==='scope-status')return {success:true,grants:[{grant,epoch:1,scope:{kind:'desktop'},owner:'agent'}]};
    if(body.operation==='scope-observe')return {success:true,epoch:1,observationId:'observation_'+(++sequence),
      observation:{foreground:{bundleId},applications:[{id:'target_app',bundleId}]},image:{data:'AAAA',mediaType:'image/jpeg',width:100,height:100}};
    if(body.operation==='scope-click'){if(body.x===10)picker=true;else{selection='high';picker=false;}return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
    if(body.operation==='scope-receipt')return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};
    if(body.operation==='scope-key'){if(body.key==='Escape')picker=false;return {success:true,receipt:{state:'dispatched-unverified',requestId:body.requestId}};}
    return {success:true,receipt:{state:'confirmed',requestId:body.requestId}};
  };
  const send=(body:any):Promise<any>=>host.agent(connectionId,body,call);
  const screen=()=>({conversation,model:'same-model',effort:selection,composerEmpty:true,pickerOpen:picker});
  return {send,screen,
    begin:(id:string)=>send({operation:'effort-boundary',requestId:id,phase:'planning',context:'설계',bundleId,conversation}),
    report:(id:string,seen:any)=>send({operation:'effort-report',taskId:id,observationId:seen.observationId,...screen(),finish:false}),
    click:(id:string,seen:any,x:number,oneShot=false)=>send({operation:'effort-action',taskId:id,...(oneShot?{screen:screen()}:{}),
      action:{operation:'click',requestId:'act_'+sequence+'_'+x,observationId:seen.observationId,displayId:'display_fixture',x,y:10,button:'left',clickCount:1,axOnly:true}})};
}
test('target-changed on a freshly reported open picker: unknown until the receipt, which keeps target-changed',async()=>{
  const f=fixture(),id='phase_r_target';let seen=await f.begin(id);
  await f.report(id,seen);await f.click(id,seen,10);
  seen=await f.send({operation:'effort-observe',taskId:id});await f.report(id,seen);
  const held=await f.send({operation:'effort-hold',taskId:id,reason:'target-changed'});
  expect(held.task).toMatchObject({state:'unknown',reason:'target-changed'});
  const settled=await f.send({operation:'effort-receipt',taskId:id});
  expect(settled.task).toMatchObject({state:'held',reason:'target-changed'});
});
test('one-shot open, then observe and hold option-unavailable: the receipt keeps option-unavailable',async()=>{
  const f=fixture(),id='phase_r_oneshot';let seen=await f.begin(id);
  await f.click(id,seen,10,true);
  seen=await f.send({operation:'effort-observe',taskId:id});
  const held=await f.send({operation:'effort-hold',taskId:id,reason:'option-unavailable'});
  expect(held.task).toMatchObject({state:'unknown',reason:'option-unavailable'});
  const settled=await f.send({operation:'effort-receipt',taskId:id});
  expect(settled.task).toMatchObject({state:'held',reason:'option-unavailable'});
});
test('option-unavailable on a freshly reported open picker is held at once and may be dismissed',async()=>{
  const f=fixture(),id='phase_r_fresh';let seen=await f.begin(id);
  await f.report(id,seen);await f.click(id,seen,10);
  seen=await f.send({operation:'effort-observe',taskId:id});await f.report(id,seen);
  const held=await f.send({operation:'effort-hold',taskId:id,reason:'option-unavailable'});
  expect(held.task).toMatchObject({state:'held',reason:'option-unavailable',pickerMayBeOpen:true});
});
