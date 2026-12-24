import {expect,test} from 'bun:test';
import {LiveHands} from '../src/liveHands';
import {parseHandsCall} from '../src/liveHandsCommand';
import {parseComputerScopeAgentRequest} from '../src/computerUseScopeProtocol';

const photoCommand='사진 윈도우열린거 다 닫아';
const requestId='hands_close_windows_test';
const photoApp={installedName:'사진',all:true};
const bundleId='com.apple.Photos';
const yes=()=>true;

test('a named app window request is local and keeps the single-window and all-window meanings',()=>{
  for(const text of [photoCommand,'사진 앱 창 전부 닫아 줘','열려 있는 사진 창 모두 닫아'])
    expect(parseHandsCall(text)).toEqual({kind:'close-windows',target:photoApp});
  expect(parseHandsCall('Close all open Photos windows')).toEqual({kind:'close-windows',target:{installedName:'Photos',all:true}});
  expect(parseHandsCall('미리보기 창 닫아')).toEqual({kind:'close-windows',target:{installedName:'미리보기',all:false}});
  for(const text of ['사진을 전부 지워','사진 앱 강제 종료','윈도우 다 닫아','사진 말고 메모장 창 다 닫아'])
    expect(parseHandsCall(text)).toBeNull();
});

test('window close is a scoped semantic element action with no coordinate or text payload',()=>{
  const request={operation:'scope-act',grant:'a'.repeat(64),epoch:1,requestId,observationId:'b'.repeat(32),ref:'e1',action:'close'};
  expect(parseComputerScopeAgentRequest(request)).toEqual(request);
  expect(()=>parseComputerScopeAgentRequest({...request,text:'discard'})).toThrow();
});

test.each(['all','single','changed','dialog','pending','stopped'] as const)('close windows handles %s without pressing a second unverified target',async scenario=>{
  const hands=new LiveHands(),closed:string[]=[];
  const instance={bundleId,pid:429,current:async()=>true};
  let windows=['Library','Import'],observations=0,released=false;
  const control={
    async observeWindows(){
      observations+=1;
      return {success:true,observationId:'obs_'+observations,observation:{
        scope:{kind:'application',application:{bundleId,pid:429}},application:{id:'app',bundleId},
        elements:windows.map((name,index)=>({role:'window',name,ref:'e'+(index+1),dialog:scenario==='dialog'})),
      }};
    },
    async close(observationId:string,ref:string,id:string){
      expect(observationId).toBe('obs_'+observations);
      expect(ref).toBe('e1');
      if(scenario==='pending')return {success:true,receipt:{requestId:id,state:'dispatched-unverified'}};
      closed.push(windows.shift()!);
      if(scenario==='changed')windows=['Unrelated new window'];
      if(scenario==='stopped')hands.stop('owner');
      return {success:true,receipt:{requestId:id,state:'confirmed'}};
    },
    release(){released=true;},
  };
  const result=await hands.closeWindows('owner',{...photoApp,all:scenario!=='single'},requestId,
    async()=>control,yes,async()=>instance);
  expect(released).toBe(true);
  expect(result.success).toBe(scenario==='all');
  expect(closed).toEqual(scenario==='all'?['Library','Import']:['changed','stopped'].includes(scenario)?['Library']:[]);
  if(scenario==='pending')expect(result.notice).toContain('확인하지 못했습니다');
});
