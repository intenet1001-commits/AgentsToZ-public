import {expect,test} from 'bun:test';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {normalizeRemoteTerminalRequest} from '../src/remoteControlTerminalProtocol';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {projectMobileExternalSessions} from '../src/mobileExternalSessionsHost';
import {MOBILE_EXTERNAL_SESSIONS_ACTION,MOBILE_EXTERNAL_SESSIONS_PERMISSION,MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL,normalizeMobileExternalSessions} from '../src/mobileExternalSessions';
const request={operation:'workspace' as const,requestId:'request_1234',targetId:'control_1234',workspace:{action:MOBILE_EXTERNAL_SESSIONS_ACTION}};
const empty={rows:[],captureInstalled:false,codexCaptureAvailable:true};
const bindings=[] as any[];
function fixture(opts:{scope?:boolean;allowed?:boolean;alive?:()=>boolean;read?:()=>Promise<any>}={}){
 let count=0;
 const gateway=createMobileWorkspaceGateway({terminal:async()=>({sessions:[]}),active:()=>true,
  resolve:async()=>[{controlId:'control_1234',runtimeTargetId:'runtime_1234'},{controlId:'control_5678',runtimeTargetId:'runtime_5678'}],
  consent:async()=>({targetIds:new Set(opts.allowed===false?['runtime_5678']:['runtime_1234']),workspaceScopes:opts.scope===false?[]:['external-sessions.read'],isActive:opts.alive??(()=>true),requestOwner:'owner_1234'}),
  externalSessions:async()=>{count++;return opts.read?opts.read():empty;},perform:async()=>{throw Error('unexpected perform');},
  opsRuntimeTargetId:()=> 'runtime_1234',forward:async()=>{throw Error('unexpected forwarding');}});
 return {gateway,calls:()=>count};
}
test('strict list request, response and backward-compatible read queue',()=>{
 expect(normalizeMobileWorkspaceRequest(request)).toEqual(request);
 expect(workspaceScope(MOBILE_EXTERNAL_SESSIONS_ACTION)).toBe('external-sessions.read');
 expect(normalizeRemoteTerminalRequest({type:'terminal.request',sessionToken:'a'.repeat(43),request}).request).toEqual(request);
 for(const extra of [{sessionId:'secret_1234'},{query:'secret'},{deviceRef:'device_1234'}])expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{...request.workspace,...extra}})).toThrow();
 const valid={kind:'workspace' as const,action:MOBILE_EXTERNAL_SESSIONS_ACTION,externalSessions:empty};
 expect(normalizeMobileWorkspaceResult(valid)).toEqual(valid);
 expect(isBackgroundTerminalRequest(request)).toBe(true);expect(readOnlyTerminalProbe(request)).toBe(true);
 for(const bad of [{...valid,extra:'secret'}, {...valid,externalSessions:{...empty,path:'/private'}},{...valid,externalSessions:{...empty,rows:[{agent:'codex',surface:'desktop-app',presence:'recent',ageSeconds:3,sessionId:'secret'}]}}])expect(()=>normalizeMobileWorkspaceResult(bad)).toThrow();
});
test('scoped permission is required, checked after collection, and never forwarded to another Mac',async()=>{
 for(const opts of [{scope:false},{allowed:false},{alive:()=>false}]){
  const f=fixture(opts);await expect(f.gateway(request,bindings,'owner')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_PERMISSION);expect(f.calls()).toBe(0);
 }
 let live=true;const f=fixture({alive:()=>live,read:async()=>{live=false;return empty;}});
 await expect(f.gateway(request,bindings,'owner')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
 const valid=fixture();expect(await valid.gateway(request,bindings,'owner')).toEqual({kind:'workspace',action:MOBILE_EXTERNAL_SESSIONS_ACTION,externalSessions:empty});
 await expect(valid.gateway(request,bindings,'owner',()=>true,'other_device')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL);
 const failure=fixture({read:async()=>{throw Error('capture failed');}});await expect(failure.gateway(request,bindings,'owner')).rejects.toThrow('capture failed');
});
test('a selected target cannot see nested or sibling projects, unverified surfaces or original session details',()=>{
 const targets=[{targetId:'target_a',cwd:'/project'},{targetId:'target_b',cwd:'/project/nested'},{targetId:'target_c',cwd:'/other'}];
 const session=(cwd:string,extra={})=>({sessionId:'secret-id',threadTitle:'secret prompt',sourceAgent:'codex',cwd,state:'active',surfaceKind:'desktop-app',surfacePresence:'not-applicable',ageMs:3210,...extra}) as any;
 const value=projectMobileExternalSessions({targetId:'target_a',targets,canonical:p=>p,sessions:[session('/project/src'),session('/project/nested'),session('/other'),session('/project',{workroomSessionId:'workroom'}),session('/project',{surfacePresence:'unverified'}),session('/project',{threadSource:'subagent'}),session('/project',{ageMs:21600000})],captureInstalled:true,codexCaptureAvailable:true});
 expect(value.rows).toEqual([{agent:'codex',surface:'desktop-app',presence:'recent',ageSeconds:3}]);
 expect(JSON.stringify(value)).not.toContain('secret');expect(JSON.stringify(value)).not.toContain('/project');
 expect(normalizeMobileExternalSessions(value)).toEqual(value);
 const duplicate=[...targets,{targetId:'other_alias',cwd:'/project'}];
 expect(projectMobileExternalSessions({targetId:'target_a',targets:duplicate,canonical:p=>p,sessions:[session('/project')],captureInstalled:true,codexCaptureAvailable:true}).rows).toEqual([]);
 expect(()=>projectMobileExternalSessions({targetId:'target_a',targets,canonical:p=>p==='/project/nested'?null:p,sessions:[session('/project/nested')],captureInstalled:true,codexCaptureAvailable:true})).toThrow('등록된 프로젝트 경로');
});
