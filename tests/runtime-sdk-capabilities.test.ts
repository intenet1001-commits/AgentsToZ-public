import {describe,expect,test} from 'bun:test';
import manifest from '../packages/runtime-sdk/package.json';
import {RUNTIME_SDK_VERSION} from '../packages/runtime-sdk';
import {createWorkroomBrowserRequester,type WorkroomBrowserResult} from '../packages/runtime-sdk/browser';
import {createComputerUseManagementRequester,createComputerUseSessionClient} from '../packages/runtime-sdk/computer-use';
import {createRemoteScreenClient,type RemoteScreenNativeInvoker} from '../packages/runtime-sdk/desktop-remote';
import {RemoteControlRelayController} from '../packages/runtime-sdk/mobile-remote';
import {createWorkModeClient,type WorkModeNativeInvoker} from '../packages/runtime-sdk/work-mode';

describe('Runtime SDK feature entries',()=>{
  test('retains the existing exports and versions the five capability modules together',()=>{
    expect(RUNTIME_SDK_VERSION).toBe(manifest.version);
    expect(Object.keys(manifest.exports)).toEqual(['.','./client','./computer-use','./browser','./mobile-remote','./desktop-remote','./work-mode']);
    expect(typeof RemoteControlRelayController).toBe('function');
  });

  test('Control review is one exact host call and a refusal still propagates',async()=>{
    const requests:unknown[]=[];
    const request=createComputerUseManagementRequester(async input=>{
      requests.push(input);
      return {status:403,body:{success:false,error:'approval required'}};
    });
    const approval={operation:'scope-request-approval',connectionId:'fixture-1',scope:{kind:'desktop'},label:'Test Control'} as const;
    await expect(request(approval)).rejects.toThrow('approval required');
    expect(requests).toEqual([approval]);
  });

  test('approved Computer Use sessions reuse strict host validation without retrying input',async()=>{
    const calls:unknown[]=[];
    const session=createComputerUseSessionClient(async request=>{
      calls.push(request);
      return {success:false,state:'unknown'};
    });
    const request={grant:'a'.repeat(64),epoch:1,requestId:'request-123'} as const;
    await expect(session({...request,operation:'act',observationId:'obs-1',ref:'e1',action:'press',scope:'desktop'})).rejects.toThrow();
    expect(await session({...request,operation:'act',observationId:'obs-1',ref:'e1',action:'press'})).toEqual({success:false,state:'unknown'});
    expect(calls).toHaveLength(1);
  });

  test('a custom Browser host cannot substitute another profile for a valid connection',async()=>{
    const request=createWorkroomBrowserRequester(async()=>({
      status:200,
      body:{success:true,workspace:{id:'workspace',sessionId:'session',targetId:'project',profileId:'other-profile'}} as WorkroomBrowserResult,
    }));
    await expect(request({operation:'connect',sessionId:'session',targetId:'project',profileId:'profile'})).rejects.toThrow('Browser session changed');
  });

  test('Work Mode uses the native approval and Viewer open stays unverified when the host says so',async()=>{
    const calls:unknown[][]=[];
    const nativeWorkMode=(async (...args:unknown[])=>{
      calls.push(args);
      return {supported:true,revision:1,endsAt:null,keepDisplayOn:false};
    }) as WorkModeNativeInvoker;
    const nativeViewer=(async (...args:unknown[])=>{
      calls.push(args);
      return {verified:false,olderViewer:false};
    }) as RemoteScreenNativeInvoker;
    const workMode=createWorkModeClient(nativeWorkMode);
    await workMode.requestClosedLidGrant(true,'Allow closed-lid work?');
    await workMode.set({minutes:0,keepDisplayOn:false});
    expect(await createRemoteScreenClient(nativeViewer).openViewerForMac('approved-mac')).toEqual({verified:false,olderViewer:false});
    expect(calls).toEqual([
      ['set_closed_lid_grant',{granted:true,prompt:'Allow closed-lid work?'}],
      ['set_work_mode',{minutes:0,keepDisplayOn:false}],
      ['open_viewer_for_mac',{deviceId:'approved-mac'}],
    ]);
  });
});
