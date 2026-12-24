import {expect,test} from 'bun:test';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {createMobileExternalSessionFocusHost,type MobileExternalInventory} from '../src/mobileExternalSessionsHost';
import {MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL,MOBILE_EXTERNAL_SESSIONS_PERMISSION,MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,MOBILE_EXTERNAL_SESSION_FOCUS_CODES,MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION,MOBILE_EXTERNAL_SESSION_FOCUS_TEXT,MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED,MOBILE_EXTERNAL_SESSION_REF_TTL_MS,MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,normalizeMobileExternalSessionFocus,normalizeMobileExternalSessionTargets} from '../src/mobileExternalSessions';

const REF='xs_'+'a'.repeat(32),REF2='xs_'+'b'.repeat(32);
const ID1='11111111-1111-4111-8111-111111111111',ID2='22222222-2222-4222-8222-222222222222',ID3='33333333-3333-4333-8333-333333333333',ID4='44444444-4444-4444-8444-444444444444';
const focusRequest=(sessionRef=REF,requestId='request_focus_1')=>({operation:'workspace' as const,requestId,targetId:'control_1234',workspace:{action:MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,sessionRef}});
const targetsRequest={operation:'workspace' as const,requestId:'request_targets',targetId:'control_1234',workspace:{action:MOBILE_EXTERNAL_SESSION_TARGETS_ACTION}};
const emptyTargets={rows:[],captureInstalled:true,codexCaptureAvailable:true};

test('wire: refs are opaque, exactly one of ref/reason, and nothing else crosses',()=>{
  expect(normalizeMobileWorkspaceRequest(targetsRequest)).toEqual(targetsRequest);
  expect(normalizeMobileWorkspaceRequest(focusRequest())).toEqual(focusRequest());
  expect(workspaceScope(MOBILE_EXTERNAL_SESSION_TARGETS_ACTION)).toBe('external-sessions.read');
  expect(workspaceScope(MOBILE_EXTERNAL_SESSION_FOCUS_ACTION)).toBe('external-sessions.read');
  // A provider id, a path, an app or a URL is never a ref; the list takes no fields at all.
  for(const sessionRef of [ID1,'/Users/x','codex://threads/'+ID1,'xs_'+'A'.repeat(32),'xs_'+'a'.repeat(31),undefined,7])
    expect(()=>normalizeMobileWorkspaceRequest({...focusRequest(),workspace:{action:MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,sessionRef}})).toThrow();
  for(const extra of [{sessionId:ID1},{app:'Terminal'},{url:'https://x'},{command:'ls'}])
    expect(()=>normalizeMobileWorkspaceRequest({...focusRequest(),workspace:{...focusRequest().workspace,...extra}})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest({...targetsRequest,workspace:{action:MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,sessionRef:REF}})).toThrow();
  const row={agent:'codex',surface:'cmux',presence:'live',ageSeconds:3};
  const ok={rows:[{...row,ref:REF,unavailable:null},{...row,ref:null,unavailable:'no-window'}],captureInstalled:true,codexCaptureAvailable:false};
  expect(normalizeMobileExternalSessionTargets(ok)).toEqual(ok as any);
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,externalTargets:ok}).externalTargets).toEqual(ok as any);
  for(const bad of [
    {...ok,rows:[{...row,ref:REF,unavailable:'not-exact'}]},{...ok,rows:[{...row,ref:null,unavailable:null}]},
    {...ok,rows:[{...row,ref:REF,unavailable:null},{...row,ref:REF,unavailable:null}]},
    {...ok,rows:[{...row,ref:REF,unavailable:null,sessionId:ID1}]},{...ok,rows:[{...row,ref:ID1,unavailable:null}]},
    {...ok,rows:[{...row,ref:null,unavailable:'because /Users/x'}]},{...ok,path:'/x'},{...ok,rows:[{...row,ref:REF,unavailable:null,ageSeconds:-1}]},
  ])expect(()=>normalizeMobileExternalSessionTargets(bad)).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,externalTargets:ok,externalSessions:emptyTargets})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'external-sessions.list',externalSessions:emptyTargets,externalTargets:ok})).toThrow();
  expect(normalizeMobileExternalSessionFocus({status:'focused',agent:'claude',surface:'orca-worktree'})).toEqual({status:'focused',agent:'claude',surface:'orca-worktree'});
  for(const code of MOBILE_EXTERNAL_SESSION_FOCUS_CODES){expect(normalizeMobileExternalSessionFocus({status:'refused',code})).toEqual({status:'refused',code});expect(MOBILE_EXTERNAL_SESSION_FOCUS_TEXT[code].length).toBeGreaterThan(10);}
  for(const bad of [{status:'refused',code:'CMUX_TARGET_STALE'},{status:'refused',code:'focus-failed',error:'stderr /Users/x'},{status:'focused',agent:'claude',surface:'cmux',title:'secret'},{status:'focused',agent:'claude',surface:'Finder'},{status:'ok'}])
    expect(()=>normalizeMobileExternalSessionFocus(bad)).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,externalFocus:{status:'refused',code:'not-exact'},message:'x'})).toThrow();
});

test('relay: the openable list is a quiet background read; an open is a foreground action the person pressed',()=>{
  expect(isBackgroundTerminalRequest(targetsRequest)).toBe(true);expect(readOnlyTerminalProbe(targetsRequest)).toBe(true);
  expect(isBackgroundTerminalRequest(focusRequest())).toBe(false);expect(readOnlyTerminalProbe(focusRequest())).toBe(false);
});

function gateway(opts:{scope?:boolean;allowed?:boolean;focusAllowed?:boolean;alive?:()=>boolean;host?:boolean;onFocus?:()=>void}={}){
  const calls:any[]=[];
  const g=createMobileWorkspaceGateway({terminal:async()=>({sessions:[]}),active:()=>true,
    resolve:async()=>[{controlId:'control_1234',runtimeTargetId:'runtime_1234'}],
    consent:async()=>({targetIds:new Set(opts.allowed===false?['runtime_9999']:['runtime_1234']),workspaceScopes:opts.scope===false?[]:['external-sessions.read'],externalSessionFocusTargetId:opts.focusAllowed===false?null:'runtime_1234',isActive:opts.alive??(()=>true),requestOwner:'device_owner'}),
    perform:async()=>{throw Error('unexpected perform');},opsRuntimeTargetId:()=>'runtime_1234',forward:async()=>{throw Error('unexpected forwarding');},
    ...(opts.host===false?{}:{externalSessionFocus:{
      targets:async(holder,targetId)=>{calls.push(['targets',holder,targetId]);return emptyTargets;},
      focus:async(holder,targetId,ref,requestId)=>{calls.push(['focus',holder,targetId,ref,requestId]);opts.onFocus?.();return {status:'focused',agent:'codex',surface:'desktop-app'};},
    }})});
  return {g,calls};
}
test('gateway: same per-project consent, checked before and after, bound to connection + device owner, never forwarded',async()=>{
  for(const opts of [{scope:false},{allowed:false},{alive:()=>false}]){
    const f=gateway(opts);
    await expect(f.g(focusRequest(),[],'owner')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
    await expect(f.g(targetsRequest,[],'owner')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
    expect(f.calls).toEqual([]);
  }
  const readOnly=gateway({focusAllowed:false});
  await expect(readOnly.g(targetsRequest,[],'conn_1')).rejects.toThrow(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION);
  await expect(readOnly.g(focusRequest(),[],'conn_1')).rejects.toThrow(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION);
  expect(readOnly.calls).toEqual([]);
  const ok=gateway();
  expect(await ok.g(targetsRequest,[],'conn_1')).toEqual({kind:'workspace',action:MOBILE_EXTERNAL_SESSION_TARGETS_ACTION,externalTargets:emptyTargets});
  expect(await ok.g(focusRequest(),[],'conn_1')).toEqual({kind:'workspace',action:MOBILE_EXTERNAL_SESSION_FOCUS_ACTION,externalFocus:{status:'focused',agent:'codex',surface:'desktop-app'}});
  expect(ok.calls).toEqual([['targets','conn_1\u0000device_owner','runtime_1234'],['focus','conn_1\u0000device_owner','runtime_1234',REF,'request_focus_1']]);
  for(const request of [focusRequest(),targetsRequest])await expect(ok.g(request,[],'conn_1',()=>true,'other_device')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_COMMUNITY_REFUSAL);
  expect(ok.calls.length).toBe(2);
  // Consent withdrawn while the Mac was switching: the phone is told, not shown a success.
  let live=true;const late=gateway({alive:()=>live,onFocus:()=>{live=false;}});
  await expect(late.g(focusRequest(),[],'conn_1')).rejects.toThrow(MOBILE_EXTERNAL_SESSIONS_PERMISSION);
  await expect(gateway({host:false}).g(focusRequest(),[],'conn_1')).rejects.toThrow(MOBILE_EXTERNAL_SESSION_FOCUS_UPDATE_REQUIRED);
});

const nav=(kind:string|null,exact:boolean)=>({available:!!kind,kind,exact,actionLabel:null,detail:''});
const session=(sessionId:string,extra:Record<string,unknown>={})=>({sessionId,sourceAgent:'claude',cwd:'/project/src',state:'active',surfaceKind:'cmux',surfacePresence:'live',ageMs:60_000,navigation:nav('cmux-surface',true),threadTitle:'secret prompt',...extra}) as any;
function host(initial:any[],screenFingerprint?:()=>Promise<string|null>){
  let sessions=initial,clock=1_000,n=0,fail:Error|null=null;
  const navigated:any[]=[];let outcome:any={success:true,exact:true};
  const targets=[{targetId:'target_a',cwd:'/project'},{targetId:'target_b',cwd:'/project/nested'}];
  const inventory=async(targetId:string):Promise<MobileExternalInventory>=>{if(fail)throw fail;return {targetId,targets,sessions,captureInstalled:true,codexCaptureAvailable:true,canonical:p=>p};};
  const h=createMobileExternalSessionFocusHost({inventory,screenFingerprint,navigate:async(...args)=>{navigated.push(args.slice(0,2));return typeof outcome==='function'?outcome():outcome;},now:()=>clock,mint:()=>'xs_'+(++n).toString(16).padStart(32,'0')});
  return {h,navigated,set:(s:any[])=>{sessions=s;},tick:(ms:number)=>{clock+=ms;},outcome:(o:any)=>{outcome=o;},fail:(e:Error|null)=>{fail=e;}};
}
test('host: only a provable window gets a ref; reasons for the rest; nothing identifying crosses',async()=>{
  const f=host([session(ID1),session(ID2,{surfaceKind:'orca-floating',navigation:nav('orca-floating-workspace',false)}),
    session(ID3,{surfaceKind:'claude-bg-agent',navigation:nav('claude-agent-view',false)}),session(ID4,{surfaceKind:'iterm',navigation:nav(null,false)}),
    session('55555555-5555-4555-8555-555555555555',{cwd:'/project/nested'}),session('66666666-6666-4666-8666-666666666666',{workroomSessionId:'w'})]);
  const list=await f.h.targets('phone_a','target_a');
  expect(list.rows.map(r=>[r.surface,r.ref,r.unavailable])).toEqual([['cmux','xs_'+'1'.padStart(32,'0'),null],['orca-floating',null,'not-exact'],['claude-bg-agent',null,'no-window'],['iterm',null,'unsupported']]);
  const wire=JSON.stringify(list);for(const secret of [ID1,ID2,'/project','secret','cmux-surface'])expect(wire).not.toContain(secret);
  expect(f.navigated).toEqual([]);
});
test('host: an open re-verifies session, project, surface and window; only an exact outcome is "focused"',async()=>{
  const f=host([session(ID1),session(ID2,{sourceAgent:'codex',surfaceKind:'desktop-app',navigation:nav('chatgpt-thread',true)})]);
  let rows=(await f.h.targets('phone_a','target_a')).rows;const [r1,r2]=[rows[0]!.ref!,rows[1]!.ref!];
  expect(await f.h.focus('phone_a','target_a',r1,'req_1')).toEqual({status:'focused',agent:'claude',surface:'cmux'});
  expect(await f.h.focus('phone_a','target_a',r2,'req_2')).toEqual({status:'focused',agent:'codex',surface:'desktop-app'});
  // Only the server-verified id and agent reach the Mac-local navigation.
  expect(f.navigated).toEqual([[ID1,'claude'],[ID2,'codex']]);
  // Another phone, another project, an unknown ref: refused before any read or switch.
  for(const [owner,target,ref] of [['phone_b','target_a',r1],['phone_a','target_b',r1],['phone_a','target_a',REF2]] as const)
    expect(await f.h.focus(owner,target,ref,'req_x_'+owner+target+ref)).toEqual({status:'refused',code:'ref-expired'});
  // The outcome said it only opened an app/workspace: not this session's window.
  f.outcome({success:true,exact:false});expect(await f.h.focus('phone_a','target_a',r1,'req_3')).toEqual({status:'refused',code:'not-exact'});
  f.outcome({success:false,code:'CMUX_TARGET_STALE'});expect(await f.h.focus('phone_a','target_a',r1,'req_4')).toEqual({status:'refused',code:'target-stale'});
  f.outcome({success:false,code:'ORCA_NOT_READY'});expect(await f.h.focus('phone_a','target_a',r1,'req_5')).toEqual({status:'refused',code:'app-unavailable'});
  // The phone never starts the session's app: a closed cmux, Orca or Codex app reads as the same fixed reason.
  for(const [i,code] of ['CMUX_NOT_RUNNING','ORCA_NOT_RUNNING','CODEX_APP_NOT_RUNNING'].entries()){
    f.outcome({success:false,code});expect(await f.h.focus('phone_a','target_a',r1,'req_5_'+i)).toEqual({status:'refused',code:'app-unavailable'});
  }
  expect(MOBILE_EXTERNAL_SESSION_FOCUS_TEXT['app-unavailable']).toContain('휴대폰에서는 Mac의 앱을 새로 실행하지 않으니');
  f.outcome({success:false,code:'SOMETHING_NEW'});expect(await f.h.focus('phone_a','target_a',r1,'req_6')).toEqual({status:'refused',code:'focus-failed'});
  f.outcome(()=>{throw Error('spawn failed /Users/x');});expect(await f.h.focus('phone_a','target_a',r1,'req_7')).toEqual({status:'refused',code:'focus-failed'});
  f.outcome({success:true,exact:true});const before=f.navigated.length;
  // Fresh evidence each time: the session changed surface, lost its exact window, moved project, or ended.
  f.set([session(ID1,{surfaceKind:'iterm'})]);expect(await f.h.focus('phone_a','target_a',r1,'req_8')).toEqual({status:'refused',code:'session-moved'});
  f.set([session(ID1,{navigation:nav('orca-floating-workspace',false)})]);expect(await f.h.focus('phone_a','target_a',r1,'req_9')).toEqual({status:'refused',code:'not-exact'});
  f.set([session(ID1,{cwd:'/project/nested'})]);expect(await f.h.focus('phone_a','target_a',r1,'req_10')).toEqual({status:'refused',code:'session-ended'});
  f.set([session(ID1,{ageMs:6*60*60_000})]);expect(await f.h.focus('phone_a','target_a',r1,'req_11')).toEqual({status:'refused',code:'session-ended'});
  f.set([]);expect(await f.h.focus('phone_a','target_a',r1,'req_12')).toEqual({status:'refused',code:'session-ended'});
  expect(f.navigated.length).toBe(before);
  // A ref outlives neither its TTL nor the next list for that phone and project.
  f.set([session(ID1)]);rows=(await f.h.targets('phone_a','target_a')).rows;
  expect(await f.h.focus('phone_a','target_a',r1,'req_13')).toEqual({status:'refused',code:'ref-expired'});
  f.tick(MOBILE_EXTERNAL_SESSION_REF_TTL_MS);expect(await f.h.focus('phone_a','target_a',rows[0]!.ref!,'req_14')).toEqual({status:'refused',code:'ref-expired'});
});
test('host: a withdrawn grant after inventory prevents switching',async()=>{
  const f=host([session(ID1)]);
  const ref=(await f.h.targets('phone_a','target_a')).rows[0]!.ref!;
  let live=true;
  const pending=f.h.focus('phone_a','target_a',ref,'req_revoked',()=>live);
  live=false;
  await expect(pending).rejects.toThrow(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION);
  expect(f.navigated).toEqual([]);
});
test('host: one requestId switches at most once — retries and concurrent duplicates share the receipt',async()=>{
  const f=host([session(ID1)]);const ref=(await f.h.targets('phone_a','target_a')).rows[0]!.ref!;
  let release!:()=>void;f.outcome(()=>new Promise(r=>{release=()=>r({success:true,exact:true});}));
  const a=f.h.focus('phone_a','target_a',ref,'req_same'),b=f.h.focus('phone_a','target_a',ref,'req_same');
  await Promise.resolve();await Promise.resolve();await new Promise(r=>setTimeout(r,0));release();
  expect(await a).toEqual({status:'focused',agent:'claude',surface:'cmux'});expect(await b).toEqual(await a);
  expect(await f.h.focus('phone_a','target_a',ref,'req_same')).toEqual(await a);
  expect(f.navigated.length).toBe(1);
  // The same requestId for another ref is not a retry.
  f.set([session(ID1),session(ID2)]);const other=(await f.h.targets('phone_a','target_a')).rows[1]!.ref!;
  expect(await f.h.focus('phone_a','target_a',other,'req_same')).toEqual({status:'refused',code:'request-reused'});
  // A receipt belongs to one phone: another owner's same requestId is its own request (and its ref is not theirs).
  expect(await f.h.focus('phone_b','target_a',ref,'req_same')).toEqual({status:'refused',code:'ref-expired'});
  // An inventory failure is not an answer: no receipt, so the person's retry runs (once) when the Mac can read again.
  const g=host([session(ID1)]);const gref=(await g.h.targets('phone_a','target_a')).rows[0]!.ref!;
  g.fail(Error('registry changed'));await expect(g.h.focus('phone_a','target_a',gref,'req_g')).rejects.toThrow('registry changed');
  g.fail(null);expect(await g.h.focus('phone_a','target_a',gref,'req_g')).toEqual({status:'focused',agent:'claude',surface:'cmux'});
  expect(g.navigated.length).toBe(1);
});

test('Viewer identity is readable only for the newest, successful focus on the same connection and project',async()=>{
  const fingerprint='a'.repeat(64);
  let reads=0,allowed=true;
  const f=host([session(ID1)],async()=>{reads++;return fingerprint;});
  const ref=(await f.h.targets('phone_a','target_a')).rows[0]!.ref!;
  const viewer=(owner:string,target:string,request:string)=>f.h.viewer(owner,target,request,()=>allowed);
  expect(await viewer('phone_a','target_a','no_receipt')).toBeNull();
  expect((await f.h.focus('phone_a','target_a',ref,'viewer_focus_1')).status).toBe('focused');
  expect(await viewer('phone_b','target_a','viewer_focus_1')).toBeNull();
  expect(await viewer('phone_a','target_b','viewer_focus_1')).toBeNull();
  expect(reads).toBe(0);
  expect(await viewer('phone_a','target_a','viewer_focus_1')).toBe(fingerprint);
  expect(await viewer('phone_a','target_a','viewer_focus_1')).toBe(fingerprint);
  expect(reads).toBe(1);
  allowed=false;
  expect(await viewer('phone_a','target_a','viewer_focus_1')).toBeNull();
  allowed=true;
  await f.h.focus('phone_a','target_a',ref,'viewer_focus_2');
  expect(await viewer('phone_a','target_a','viewer_focus_1')).toBeNull();
  f.tick(30_001);
  expect(await viewer('phone_a','target_a','viewer_focus_2')).toBeNull();
  expect(reads).toBe(1);
});
test('Viewer lookup wire format exposes only a bounded fingerprint or unavailable',()=>{
  const request={...focusRequest(),workspace:{action:MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,focusRequestId:'valid_focus_1'}};
  expect(normalizeMobileWorkspaceRequest(request)).toEqual(request);
  expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{...request.workspace,screenFingerprint:'a'.repeat(64)}})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{action:MOBILE_EXTERNAL_SESSION_VIEWER_ACTION}})).toThrow();
  const result={kind:'workspace',action:MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,screenFingerprint:null};
  expect(normalizeMobileWorkspaceResult(result)).toEqual(result as any);
  expect(()=>normalizeMobileWorkspaceResult({...result,screenFingerprint:'A'.repeat(64)})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({...result,externalFocus:{}})).toThrow();
});
