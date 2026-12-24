import {test,expect} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PrivateRemoteTerminalGrantStore} from '../src/remoteTerminalGrantStore';
import {remoteTerminalGrantValid,remoteTerminalGrantAllowsTarget,remoteTerminalGrantTargetsForSave,remoteTerminalFeaturesForSave,remoteTerminalWorkspaceFeatures,remoteTerminalExternalSessionsUpdate,remoteTerminalExternalFocusScope,preserveRemoteTerminalExternalFocus,remoteTerminalAssertSaveRevision,remoteTerminalVoiceOpsTarget,remoteTerminalAutomationScope,validateRemoteTerminalGrant,REMOTE_TERMINAL_GRANT_TTL_MS,type RemoteTerminalGrant} from '../src/remoteTerminalGrant';
import {MOBILE_WORKSPACE_SCOPES,normalizeWorkspaceScopes} from '../src/mobileWorkspaceProtocol';
import {AiTerminalService} from '../src/aiTerminalService';
import {createAiTerminalRemoteGateway} from '../src/aiTerminalRemoteGateway';
const now=Date.parse('2026-09-10T00:00:00Z');
test('mobile scheduling is explicitly approved for one project and one current grant revision',()=>{
 const prior=grant();
 expect(remoteTerminalAutomationScope(prior)).toBeNull();
 expect(()=>remoteTerminalAssertSaveRevision(prior,undefined,['automation.manage'])).toThrow();
 expect(()=>remoteTerminalFeaturesForSave(['automation.manage'],{kind:'targets',targetIds:['target','other']},2)).toThrow();
 expect(()=>remoteTerminalFeaturesForSave(['automation.manage'],{kind:'controller-created-projects',workspaceRoots:[{workspaceRootId:'root',identityHash:'hash'}]},2)).toThrow();
 const approved={...prior,...remoteTerminalFeaturesForSave(['automation.manage'],prior.scope,2),revision:2};
 expect(approved.workspaceScopes).toEqual([]);
 validateRemoteTerminalGrant(approved);
 expect(remoteTerminalAutomationScope(approved)).toBe('target');
 expect(remoteTerminalWorkspaceFeatures(approved)).toEqual(['automation.manage']);
 expect(remoteTerminalAutomationScope({...approved,revision:3})).toBeNull();
 expect(remoteTerminalAutomationScope({...approved,scope:{kind:'targets',targetIds:['other']}})).toBeNull();
});
function grant():RemoteTerminalGrant{return {hostId:'host',controllerId:'phone',scope:{kind:'targets',targetIds:['target']},grantedAt:new Date(now).toISOString(),expiresAt:new Date(now+REMOTE_TERMINAL_GRANT_TTL_MS).toISOString(),revision:1,revokedAt:null};}
test('a peer OPS voice grant is separate, bound to the OPS target and current device revision',()=>{
 const prior=grant();
 expect(remoteTerminalWorkspaceFeatures(prior)).not.toContain('voice.remote-ops');
 expect(()=>remoteTerminalFeaturesForSave(['voice.remote-ops'],prior.scope,1,'target')).toThrow();
 expect(()=>remoteTerminalFeaturesForSave(['voice.use','voice.remote-ops'],prior.scope,1,'unselected-ops')).toThrow();
 expect(()=>remoteTerminalAssertSaveRevision(prior,undefined,['voice.use','voice.remote-ops'])).toThrow();
 const approved={...prior,...remoteTerminalFeaturesForSave(['voice.use','voice.remote-ops'],prior.scope,1,'target')};
 expect(approved.workspaceScopes).toEqual(['voice.use']);
 expect(remoteTerminalVoiceOpsTarget(approved)).toBe('target');
 expect(remoteTerminalWorkspaceFeatures(approved)).toEqual(['voice.use','voice.remote-ops']);
 expect(remoteTerminalVoiceOpsTarget({...approved,revision:2})).toBeNull();
 expect(remoteTerminalVoiceOpsTarget(remoteTerminalExternalSessionsUpdate(approved,1,'target',true))).toBe('target');
});
test('editing an active device grant retains unavailable old projects while admitting only registered additions',()=>{
 const prior=grant(),registered=new Set(['qa-project']);
 expect(remoteTerminalGrantTargetsForSave(['target','qa-project'],registered,prior,prior,now)).toEqual(['target','qa-project']);
 expect(prior.scope).toEqual({kind:'targets',targetIds:['target']});
 expect(remoteTerminalGrantTargetsForSave(['qa-project'],registered,prior,prior,now)).toEqual(['qa-project']);
 expect(()=>remoteTerminalGrantTargetsForSave(['target','unregistered-addition'],registered,prior,prior,now)).toThrow('등록된 프로젝트');
 for(const old of [null,{...prior,revokedAt:new Date(now).toISOString()},
  {...prior,grantedAt:new Date(now-REMOTE_TERMINAL_GRANT_TTL_MS).toISOString(),expiresAt:new Date(now).toISOString()},
  {...prior,grantedAt:new Date(now+1000).toISOString(),expiresAt:new Date(now+1000+REMOTE_TERMINAL_GRANT_TTL_MS).toISOString()},
  {...prior,scope:{kind:'controller-created-projects' as const,workspaceRoots:[{workspaceRootId:'root',identityHash:'inode'}]}}])
  expect(()=>remoteTerminalGrantTargetsForSave(['target','qa-project'],registered,old,prior,now)).toThrow('등록된 프로젝트');
 for(const binding of [{...prior,hostId:'other-host'},{...prior,controllerId:'other-phone'},{...prior,expiresAt:new Date(now).toISOString()}])
  expect(()=>remoteTerminalGrantTargetsForSave(['target','qa-project'],registered,prior,binding,now)).toThrow('등록된 프로젝트');
 expect(()=>remoteTerminalGrantTargetsForSave(['target','target'],new Set(['target']),prior,prior,now)).toThrow();
});
test('remoteTerminalGrant_sameDeviceReconnect_reusesExplicitGrant',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-grants-'));try{
 const first=new PrivateRemoteTerminalGrantStore(dir),g=grant();g.hostId=first.hostId;
 expect(await first.update(g,null)).toBe(true);
 const restarted=new PrivateRemoteTerminalGrantStore(dir);expect(restarted.hostId).toBe(first.hostId);
 expect(remoteTerminalGrantValid(await restarted.find(g.hostId,g.controllerId),g,now+REMOTE_TERMINAL_GRANT_TTL_MS-60000)).toBe(true);
 expect(await restarted.update({...g,revision:2,revokedAt:new Date(now+1000).toISOString()},1)).toBe(true);
 expect(await first.update({...g,revision:2},1)).toBe(false);
 expect(remoteTerminalGrantValid(await first.find(g.hostId,g.controllerId),g,now+2000)).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('remoteTerminalGrant_changedBindingOrExpiry_requiresNewConsent',()=>{
 const g=grant();expect(remoteTerminalGrantValid(g,g,now+REMOTE_TERMINAL_GRANT_TTL_MS)).toBe(false);
 expect(remoteTerminalGrantValid(g,{...g,controllerId:'other'},now)).toBe(false);
 expect(remoteTerminalGrantValid(g,{...g,hostId:'other'},now)).toBe(false);
 expect(remoteTerminalGrantValid(g,{...g,expiresAt:new Date(now+1).toISOString()},now+1)).toBe(false);
 const root={...g,scope:{kind:'controller-created-projects' as const,workspaceRoots:[{workspaceRootId:'root',identityHash:'inode'}]}};
 const evidence={controllerId:'phone',workspaceRootId:'root',identityHash:'inode',registered:true};
 expect(remoteTerminalGrantAllowsTarget(root,'new',evidence)).toBe(true);
 for(const bad of [{...evidence,controllerId:'other'},{...evidence,identityHash:'replaced'},{...evidence,registered:false}])expect(remoteTerminalGrantAllowsTarget(root,'new',bad)).toBe(false);
});
test('remoteTerminalGrant_legacySessionScope_doesNotMigrateConsent',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-grants-'));try{const store=new PrivateRemoteTerminalGrantStore(dir);expect(await store.find('host','phone')).toBe(null);writeFileSync(store.path,'broken',{mode:0o600});await expect(store.update(grant(),null)).rejects.toThrow();}finally{rmSync(dir,{recursive:true,force:true});}
});
test('remoteTerminalGrant_revokedDuringAwait_blocksQueuedIO',async()=>{
 const service=new AiTerminalService({resolveTarget:async()=>{throw new Error('must not spawn')},executable:()=>''});
 let live=true,release!:()=>void;const ready=new Promise<void>(r=>release=r);
 const remote=createAiTerminalRemoteGateway({service,active:()=>true,resolve:async()=>{await ready;return[]},consent:async()=>({targetIds:new Set(),isActive:()=>live})});
 const pending=remote({operation:'list',requestId:'request-123'},[],'socket-1');live=false;release();await expect(pending).rejects.toThrow('허용');await service.shutdown();
});
test('remoteReconnect_newSocketEpoch_rejectsOldSocket',async()=>{
 const service=new AiTerminalService({resolveTarget:async()=>{throw new Error('must not spawn')},executable:()=>''});
 let current=1;
 const remote=createAiTerminalRemoteGateway({service,active:()=>true,resolve:async()=>[],consent:async()=>({targetIds:new Set(),isActive:()=>true})});
 current=2;await expect(remote({operation:'list',requestId:'request-old'},[],'same-device',()=>current===1)).rejects.toThrow('종료');
 expect((await remote({operation:'list',requestId:'request-new'},[],'same-device',()=>current===2)).sessions).toEqual([]);expect(service.remoteAllowed('same-device')).toBe(false);await service.shutdown();
});
test('durable consent is checked after the actual checkout await, before starting a CLI',async()=>{
 let release!:()=>void,entered!:()=>void,live=true,spawnChecks=0;
 const waiting=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
 const service=new AiTerminalService({resolveTarget:async()=>{entered();await waiting;return {cwd:tmpdir()}},executable:()=>{spawnChecks++;return '/bin/sh'}});
 const remote=createAiTerminalRemoteGateway({service,active:()=>true,resolve:async()=>[{controlId:'control-target',runtimeTargetId:'target-runtime'}],consent:async()=>({targetIds:new Set(['target-runtime']),isActive:()=>live})});
 const operation=remote({operation:'start',requestId:'request-start-123',targetId:'control-target',agent:'codex',cols:80,rows:24},[],'new-socket');
 await started;live=false;release();await expect(operation).rejects.toThrow('해제');expect(spawnChecks).toBe(0);await service.shutdown();
});
test('device request identity fences a lost start and input response across socket replacement',async()=>{
 let finish!:(code:number)=>void,eof=()=>{},spawns=0,writes=0;
 const exited=new Promise<number>(r=>finish=r);
 const service=new AiTerminalService({resolveTarget:async()=>({cwd:tmpdir()}),executable:()=>'/bin/sh',spawn:(_args,options)=>{spawns++;eof=(options.terminal as {exit:()=>void}).exit;return{pid:123,exited,kill:()=>{},terminal:{write:()=>++writes,resize:()=>{},close:()=>{}}}},signalGroup:()=>{eof();finish(0)}});
 const remote=createAiTerminalRemoteGateway({service,active:()=>true,resolve:async()=>[{controlId:'control-target',runtimeTargetId:'target-runtime'}],consent:async()=>({requestOwner:'device:host:phone',targetIds:new Set(['target-runtime']),isActive:()=>true})});
 const start={operation:'start' as const,requestId:'start-request',targetId:'control-target',agent:'codex' as const,cols:80,rows:24};
 try{
 const first=await remote(start,[],'socket-first');const second=await remote(start,[],'socket-second');expect(second.session!.id).toBe(first.session!.id);expect(spawns).toBe(1);
 const input={operation:'input' as const,requestId:'input-request',sessionId:first.session!.id,data:'hello'};
 await remote(input,[],'socket-first');await remote(input,[],'socket-second');expect(writes).toBe(1);
 }finally{await service.shutdown();}
});
test('two independent processes contend for one durable grant revision',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-grant-processes-'));
 try{
  const initial=new PrivateRemoteTerminalGrantStore(dir),g=grant();await initial.update(g,null);
  const module=join(import.meta.dir,'../src/remoteTerminalGrantStore.ts');
  const source=`import {PrivateRemoteTerminalGrantStore} from ${JSON.stringify(module)};const input=JSON.parse(await Bun.stdin.text());const store=new PrivateRemoteTerminalGrantStore(input.dir);const result=await store.update(input.grant,1);process.stdout.write(JSON.stringify({result,hostId:store.hostId}));`;
  const children=[1,2].map(()=>Bun.spawn([process.execPath,'-e',source],{stdin:'pipe',stdout:'pipe',stderr:'pipe'}));
  children.forEach(child=>{child.stdin.write(JSON.stringify({dir,grant:{...g,revision:2}}));child.stdin.end();});
  const outputs=await Promise.all(children.map(async child=>{const [output,error,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);expect(error).toBe('');expect(code).toBe(0);return JSON.parse(output);}));
  expect(outputs.filter(o=>o.result)).toHaveLength(1);expect(outputs[0].hostId).toBe(outputs[1].hostId);expect(initial.current(g.hostId,g.controllerId)?.revision).toBe(2);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('concurrent first readers publish one complete host identity',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-host-identity-'));
 try{
  const module=join(import.meta.dir,'../src/remoteTerminalGrantStore.ts');
  const source=`import {PrivateRemoteTerminalGrantStore} from ${JSON.stringify(module)};const dir=await Bun.stdin.text();process.stdout.write(new PrivateRemoteTerminalGrantStore(dir).hostId);`;
  const children=Array.from({length:8},()=>Bun.spawn([process.execPath,'-e',source],{stdin:'pipe',stdout:'pipe',stderr:'pipe'}));
  children.forEach(child=>{child.stdin.write(dir);child.stdin.end();});
  const identities=await Promise.all(children.map(async child=>{
   const [output,error,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
   expect(code).toBe(0);expect(error).toBe('');expect(output).toMatch(/^[A-Za-z0-9_-]{43}$/);return output;
  }));
  expect(new Set(identities).size).toBe(1);
  expect(new PrivateRemoteTerminalGrantStore(dir).hostId).toBe(identities[0]!);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
// The validator as it shipped before history scopes (copied verbatim): a rolled-back app must still read the file.
function oldValidateRemoteTerminalGrant(g:any):void {
 const identifier=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=256;
 if(!g||!identifier(g.hostId)||!identifier(g.controllerId)||!Number.isSafeInteger(g.revision)||g.revision<1||!Number.isFinite(Date.parse(g.grantedAt))||!Number.isFinite(Date.parse(g.expiresAt))||Date.parse(g.expiresAt)<=Date.parse(g.grantedAt)||Date.parse(g.expiresAt)-Date.parse(g.grantedAt)>REMOTE_TERMINAL_GRANT_TTL_MS||g.revokedAt!==null&&!Number.isFinite(Date.parse(g.revokedAt)))throw new Error('워크룸 기기 권한 형식이 올바르지 않습니다.');
 if(g.workspaceScopes!==undefined){if(g.workspaceScopes.includes('files.read'))throw Error('unknown workspace scope');normalizeWorkspaceScopes(g.workspaceScopes);}
 const scope=g.scope;
 if(scope?.kind==='targets') {if(!Array.isArray(scope.targetIds)||!scope.targetIds.length||scope.targetIds.length>256||!scope.targetIds.every(identifier)||new Set(scope.targetIds).size!==scope.targetIds.length)throw new Error('허용 프로젝트를 확인하세요.');}
 else if(scope?.kind==='controller-created-projects') {if(!Array.isArray(scope.workspaceRoots)||!scope.workspaceRoots.length||scope.workspaceRoots.length>64||!scope.workspaceRoots.every((r:any)=>identifier(r.workspaceRootId)&&identifier(r.identityHash)))throw new Error('허용 작업 폴더를 확인하세요.');}
 else throw new Error('워크룸 권한 범위를 확인하세요.');
}
test('remoteTerminalGrant_historyScopes_separateVersionedFieldThatOldReadersIgnore',async()=>{
 const withHistory={...grant(),workspaceScopes:['records.read' as const],historyScopes:['history.read','history.resume']} as RemoteTerminalGrant;
 expect(()=>oldValidateRemoteTerminalGrant(withHistory)).not.toThrow();
 expect(()=>validateRemoteTerminalGrant(withHistory)).not.toThrow();
 // Strict for this version: an unknown or inconsistent history scope is a malformed grant, never ignored.
 for(const historyScopes of [['history.write'],['history.resume'],['history.read','history.read'],'history.read',[1]])
  expect(()=>validateRemoteTerminalGrant({...grant(),historyScopes} as any)).toThrow();
 // The history names never join the workspace scope list (old readers reject unknown workspace scopes).
 expect(()=>normalizeWorkspaceScopes(['history.read'])).toThrow();
 expect((MOBILE_WORKSPACE_SCOPES as readonly string[]).some(s=>s.startsWith('history.'))).toBe(false);
 const dir=mkdtempSync(join(tmpdir(),'terminal-grants-history-'));try{
  const store=new PrivateRemoteTerminalGrantStore(dir),g={...withHistory,hostId:store.hostId};
  expect(await store.update(g,null)).toBe(true);
  const reread=await new PrivateRemoteTerminalGrantStore(dir).find(g.hostId,g.controllerId);
  expect(reread?.historyScopes).toEqual(['history.read','history.resume']);
  // A file written before this field exists stays valid and grants nothing.
  const plain=await new PrivateRemoteTerminalGrantStore(dir).update({...grant(),hostId:store.hostId,controllerId:'old-phone'},null);
  expect(plain).toBe(true);expect((await store.find(store.hostId,'old-phone'))?.historyScopes).toBeUndefined();
  const file=JSON.parse(readFileSync(join(dir,'remote-terminal-grants-v1.json'),'utf8'));
  expect(file.schemaVersion).toBe(1);for(const row of file.grants)expect(()=>oldValidateRemoteTerminalGrant(row)).not.toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('file viewing is separate, revision-bound and remains readable after a rollback',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-grants-files-'));try{
  const store=new PrivateRemoteTerminalGrantStore(dir),g={...grant(),hostId:store.hostId};
  const legacy={...g,workspaceScopes:['records.read' as const]};
  const scoped={...legacy,...remoteTerminalFeaturesForSave(['records.read','files.read'],g.scope,1)};
  expect(await store.update(scoped,null)).toBe(true);
  expect(await store.update({...legacy,controllerId:'other-phone'},null)).toBe(true);
  const disk=JSON.parse(readFileSync(store.path,'utf8'));
  expect(disk.grants[0].workspaceScopes).toEqual(['records.read']);
  for(const row of disk.grants)expect(()=>oldValidateRemoteTerminalGrant(row)).not.toThrow();
  expect(remoteTerminalWorkspaceFeatures(scoped)).toEqual(['records.read','files.read']);
  expect(remoteTerminalWorkspaceFeatures({...scoped,revision:2})).toEqual(['records.read']);
  expect(remoteTerminalWorkspaceFeatures({...scoped,scope:{kind:'targets',targetIds:['other']}})).toEqual(['records.read']);
  expect(()=>remoteTerminalFeaturesForSave(['files.read'],{kind:'targets',targetIds:['a','b']},1)).toThrow();
  expect(()=>remoteTerminalFeaturesForSave(['files.read'],{kind:'controller-created-projects',workspaceRoots:[{workspaceRootId:'root',identityHash:'hash'}]},1)).toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('an existing listing grant does not authorize changing the foreground window',()=>{
 const target='project-a', g={...grant(),scope:{kind:'targets' as const,targetIds:[target]}};
 const list=remoteTerminalExternalSessionsUpdate(g,g.revision,target,true);
 expect(remoteTerminalExternalFocusScope(list)).toBeNull();
 const focus=remoteTerminalExternalSessionsUpdate(list,list.revision,target,true,true);
 expect(remoteTerminalExternalFocusScope(focus)).toBe(target);
 expect(()=>oldValidateRemoteTerminalGrant(focus)).not.toThrow();
 expect(remoteTerminalExternalFocusScope({...focus,revision:focus.revision+1})).toBeNull();
 expect(remoteTerminalExternalFocusScope(remoteTerminalExternalSessionsUpdate(focus,focus.revision,target,true,false))).toBeNull();
 expect(remoteTerminalExternalFocusScope(remoteTerminalExternalSessionsUpdate(focus,focus.revision,target,false,true))).toBeNull();
 const feature=remoteTerminalFeaturesForSave(['external-sessions.read'],g.scope,4);
 expect(preserveRemoteTerminalExternalFocus(focus,feature,4)).toEqual({externalSessionsFocus:{targetId:target,revision:4}});
 expect(preserveRemoteTerminalExternalFocus(list,feature,4)).toEqual({});
});

test('external session permission is explicit, target-and-revision-bound and old hosts can still read the grant',()=>{
 const g=grant();
 const scoped={...g,...remoteTerminalFeaturesForSave(['records.read','external-sessions.read'],g.scope,g.revision)};
 expect(()=>oldValidateRemoteTerminalGrant(scoped)).not.toThrow();
 expect(scoped.workspaceScopes).toEqual(['records.read']);
 expect(remoteTerminalWorkspaceFeatures(scoped)).toEqual(['records.read','external-sessions.read']);
 expect(remoteTerminalWorkspaceFeatures({...scoped,revision:scoped.revision+1})).toEqual(['records.read']);
 expect(remoteTerminalWorkspaceFeatures({...scoped,scope:{kind:'targets',targetIds:['other']}})).toEqual(['records.read']);
 expect(()=>remoteTerminalFeaturesForSave(['external-sessions.read'],{kind:'targets',targetIds:['a','b']},1)).toThrow();
 expect(()=>remoteTerminalFeaturesForSave(['external-sessions.read'],{kind:'controller-created-projects',workspaceRoots:[{workspaceRootId:'root',identityHash:'hash'}]},1)).toThrow();
});

test('external consent edit preserves unrelated current grants and uses CAS for concurrent edits',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'terminal-grants-external-edit-'));try{
  const store=new PrivateRemoteTerminalGrantStore(dir),g={...grant(),hostId:store.hostId,workspaceScopes:['voice.use' as const,'records.read' as const],historyScopes:['history.read' as const],filesRead:{targetId:'project-a',revision:1},scope:{kind:'targets' as const,targetIds:['project-a']}};
  expect(await store.update(g,null)).toBe(true);
  const changed=remoteTerminalExternalSessionsUpdate(g,1,'project-a',true);
  expect(changed.revision).toBe(2);expect(changed.filesRead).toEqual({targetId:'project-a',revision:2});
  expect(changed.historyScopes).toEqual(['history.read']);expect(changed.workspaceScopes).toEqual(['voice.use','records.read']);
  expect(changed.scope).toEqual(g.scope);expect(changed.grantedAt).toBe(g.grantedAt);expect(changed.expiresAt).toBe(g.expiresAt);
  expect(remoteTerminalWorkspaceFeatures(changed)).toEqual(['voice.use','records.read','files.read','external-sessions.read']);
  expect(()=>oldValidateRemoteTerminalGrant(changed)).not.toThrow();
  expect(()=>remoteTerminalExternalSessionsUpdate(g,2,'project-a',true)).toThrow();
  expect(()=>remoteTerminalExternalSessionsUpdate(g,1,'project-b',true)).toThrow();
  const invalid={...g,filesRead:{targetId:'project-a',revision:99}};
  expect(remoteTerminalExternalSessionsUpdate(invalid,1,'project-a',true).filesRead).toBeUndefined();
  const turnedOff=remoteTerminalExternalSessionsUpdate(changed,2,'project-a',false);
  expect(turnedOff.externalSessionsRead).toBeUndefined();expect(turnedOff.filesRead?.revision).toBe(3);
  expect(await store.update({...g,revision:2,revokedAt:new Date().toISOString()},1)).toBe(true);
  expect(await store.update(changed,1)).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('general saves cannot restore externally revoked consent from an old listing',()=>{
 const scope={kind:'targets' as const,targetIds:['project-a']};
 const original={...grant(),scope,...remoteTerminalFeaturesForSave(['external-sessions.read'],scope,1)};
 const revoked=remoteTerminalExternalSessionsUpdate(original,1,'project-a',false);
 expect(()=>remoteTerminalAssertSaveRevision(revoked,1,['external-sessions.read'])).toThrow('변경');
 expect(()=>remoteTerminalAssertSaveRevision(revoked,undefined,['external-sessions.read'])).toThrow('다시 확인');
 expect(()=>remoteTerminalAssertSaveRevision(revoked,2,['external-sessions.read'])).not.toThrow();
 expect(()=>remoteTerminalAssertSaveRevision(null,0,['external-sessions.read'])).not.toThrow();
 expect(()=>remoteTerminalAssertSaveRevision(revoked,0,['external-sessions.read'])).toThrow('변경');
 expect(()=>remoteTerminalAssertSaveRevision(revoked,undefined,['voice.use'])).not.toThrow();
 // A revoked prior still has a revision; re-enabling must compare it, not treat it as a new grant.
 expect(()=>remoteTerminalAssertSaveRevision({...revoked,revokedAt:new Date().toISOString()},2,['voice.use'])).not.toThrow();
 expect(()=>remoteTerminalAssertSaveRevision({...revoked,revokedAt:new Date().toISOString()},0,['voice.use'])).toThrow('변경');
});
