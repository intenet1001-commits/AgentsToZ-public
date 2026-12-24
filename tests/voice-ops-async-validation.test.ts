import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {ControlProfileStore,controlProfileAccessPath,type ControlProfileDependencies} from '../src/controlProfileStore';
import {bindVoiceRuntime,type VoiceRuntimeDependencies} from '../src/voiceRuntimeBinding';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'voice-ops-async-'));roots.push(root);let memoryId:string=randomUUID();let document='# Current OPS\n';let syncReads=0,asyncReads=0;
 const deps:ControlProfileDependencies={candidates:async()=>[],seed:async()=>null,restore:async()=>{throw Error('unused');},initialize:async(_root,id)=>{memoryId=id;},snapshot:path=>{syncReads++;return {root:path,memoryId,document,savedAt:'2026-11-04'};},snapshotAsync:async path=>{asyncReads++;await Bun.sleep(1);return {root:path,memoryId,document,savedAt:'2026-11-04'};},save:async()=>{}};
 const store=new ControlProfileStore(root,deps);await store.prepare();syncReads=0;
 return {root,store,deps,counts:()=>({syncReads,asyncReads}),changeMemory:()=>{memoryId=randomUUID();},changeDocument:()=>{document+='New current content\n';}};
}
test('voice control reads use the asynchronous canonical snapshot and current document',async()=>{
 const f=await fixture();const first=await f.store.readAsync();f.changeDocument();const second=await f.store.readAsync();
 expect(f.counts()).toEqual({syncReads:0,asyncReads:2});expect(second.snapshot.document).toContain('New current');expect(second.status.revision).not.toBe(first.status.revision);
});
test('async control read still rejects a changed memory identity and a lost access key',async()=>{
 const f=await fixture();f.changeMemory();await expect(f.store.readAsync()).rejects.toThrow('운영 기억이 변경');
 const g=await fixture();rmSync(controlProfileAccessPath(g.root));await expect(g.store.readAsync()).rejects.toThrow('프로필 연결 키');
});
test('binding and access are rechecked after an asynchronous canonical snapshot',async()=>{
 for(const changed of ['binding','access']){
  const f=await fixture();let release!:()=>void;const original=f.deps.snapshotAsync!;
  f.deps.snapshotAsync=async root=>{await new Promise<void>(resolve=>{release=resolve;});return original(root);};
  const pending=f.store.readAsync();await Bun.sleep(0);
  const path=changed==='binding'?join(f.root,'control-profile/binding.json'):controlProfileAccessPath(f.root);
  const value=JSON.parse(readFileSync(path,'utf8'));if(changed==='binding')value.projectId=randomUUID();else value.token='a'.repeat(64);writeFileSync(path,JSON.stringify(value));release();
  await expect(pending).rejects.toThrow('변경');
 }
});
test('voice awaits an asynchronous OPS identity and rejects its later replacement',async()=>{
 let fingerprint='original';const deps:VoiceRuntimeDependencies={terminal:{} as any,targets:async()=>[],target:async()=>{throw Error('unused');},ops:async()=>{await Bun.sleep(1);return {fingerprint,projectId:null};},recall:()=>[],projectRecall:async()=>[],propose:async()=>({})};
 const bound=await bindVoiceRuntime(deps,{kind:'ops'},{owner:'local',active:()=>true});expect(bound.key).toBe('ops:original');await bound.validate();fingerprint='replacement';await expect(bound.validate()).rejects.toThrow('OPS 연결이 변경');
});
test('voice preparation refuses an authority revoked while the OPS lookup is pending',async()=>{
 let active=true,release!:(value:{fingerprint:string;projectId:null})=>void;
 const deps:VoiceRuntimeDependencies={terminal:{} as any,targets:async()=>[],target:async()=>{throw Error('unused');},ops:()=>new Promise(resolve=>{release=resolve;}),recall:()=>[],projectRecall:async()=>[],propose:async()=>({})};
 const pending=bindVoiceRuntime(deps,{kind:'ops'},{owner:'local',active:()=>active});active=false;release({fingerprint:'original',projectId:null});await expect(pending).rejects.toThrow('권한이 종료');
});
test('concurrent streaming checks share only the in-flight snapshot and read fresh data afterwards',async()=>{
 const f=await fixture();const original=f.deps.snapshotAsync!;let release!:()=>void,calls=0;const gate=new Promise<void>(resolve=>{release=resolve;});
 f.deps.snapshotAsync=async root=>{calls++;await gate;return original(root);};
 const requests=[f.store.readAsync(),f.store.readAsync(),f.store.readAsync()];await Bun.sleep(0);const inFlight=calls;release();const values=await Promise.all(requests);
 expect(inFlight).toBe(1);values[0]!.snapshot.document='caller-local change';expect(values[1]!.snapshot.document).toBe('# Current OPS\n');
 f.changeDocument();expect((await f.store.readAsync()).snapshot.document).toContain('New current');expect(calls).toBe(2);
});
test('a failed asynchronous snapshot is released instead of poisoning the next current read',async()=>{
 const f=await fixture();const original=f.deps.snapshotAsync!;f.deps.snapshotAsync=async()=>{throw Error('temporary fixture failure');};
 await expect(f.store.readAsync()).rejects.toThrow('프로필 상태');f.deps.snapshotAsync=original;expect((await f.store.readAsync()).status.state).toBe('ready');
});
test('ordinary sync bookkeeping does not revoke an otherwise unchanged streaming binding',async()=>{
 const f=await fixture();const original=f.deps.snapshotAsync!;let release!:()=>void;
 f.deps.snapshotAsync=async root=>{await new Promise<void>(resolve=>{release=resolve;});return original(root);};
 f.deps.synchronize=async()=>({state:'not-configured',lastCheckedAt:'2026-11-04T01:00:00.000Z',problem:null});
 const pending=f.store.readAsync();await Bun.sleep(0);await f.store.synchronize(true);release();
 const current=await pending;expect(current.status.state).toBe('ready');expect(current.status.sync?.lastCheckedAt).toBe('2026-11-04T01:00:00.000Z');expect(current.binding.sync).toEqual(current.status.sync);
});
