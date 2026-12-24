import {Database} from 'bun:sqlite';
import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProgramProfileSyncHandler} from '../cloud/program-profiles/server';
import {ProgramProfileHost} from '../src/programProfileHost';
import {createProfileSecret,openProfile,sealProfile} from '../src/programProfileCrypto';
import {PROGRAM_PROFILE_SYNC_PATH,type ProfileInvite} from '../src/programProfileProtocol';

const origin='https://profiles.fixture.ts.net';
const owner='owner@example.test';
const memoryId='20000000-0000-4000-a000-000000000001';
const differentMemory='20000000-0000-4000-a000-000000000002';
const data={name:'Confidential company fixture',projectMemoryIds:[memoryId]};
const googlePrimary='pcli_20000000-0000-4000-a000-000000000003';
const googleSecondary='pcli_20000000-0000-4000-a000-000000000004';
const google={primary:googlePrimary,accounts:[{id:googlePrimary,alias:'회사'},{id:googleSecondary,alias:'외부 협업'}]};
const localSet='aset_30000000-0000-4000-a000-000000000001';

function fixture(){
  const db=new Database(':memory:',{strict:true});
  const directories:string[]=[];
  let clock=1000;
  const handler=createProgramProfileSyncHandler(db,new Set([owner]),()=>clock);
  const cloud=(body:unknown, credential=createProfileSecret(), login:string|null=owner)=>handler(new Request(origin+PROGRAM_PROFILE_SYNC_PATH,{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+credential,
      ...(login?{'Tailscale-User-Login':login}:{})},body:JSON.stringify(body),
  }));
  function device(index:number){
    const root=mkdtempSync(join(tmpdir(),'atz-program-profile-'));
    directories.push(root);
    const deviceId=`10000000-0000-4000-a000-00000000000${index}`;
    const values=new Map<string,string>();
    const resolvedProjectId='project-from-device-'+index;
    const options={
      root,
      device:()=>deviceId,
      projects:async()=>[{id:resolvedProjectId,memoryId,name:'Shorts'}, {id:'unrelated',memoryId:differentMemory,name:'Private'}],
      accountSets:()=>[{id:localSet,name:'Work',members:{'ai:codex':'host-default'},updatedAt:'2026-12-13T00:00:00.000Z'}] as const,
      googleAccounts:()=>google.accounts.map(({id,alias})=>({id,label:alias})),
      secret:{get:async(id:string)=>values.get(id)??null,set:async(id:string,value:string)=>{values.set(id,value);}},
      fetch:(async (url,init)=> {
        const request=new Request(url,init);
        expect(request.url).toBe(origin+PROGRAM_PROFILE_SYNC_PATH);
        return handler(new Request(request,{headers:{...Object.fromEntries(request.headers),'Tailscale-User-Login':owner}}));
      }) as typeof fetch,
    };
    return {host:new ProgramProfileHost(options),deviceId,resolvedProjectId,options};
  }
  return {db,handler,cloud,device,advance:(offset:number)=>{clock+=offset;},close:()=>{db.close();for(const root of directories)rmSync(root,{recursive:true,force:true});}};
}

test('one approved join syncs one encrypted profile across two device registrations and survives the creator going offline',async()=>{
  const f=fixture();
  try{
    const first=f.device(1),second=f.device(2);
    expect((await first.host.handle({operation:'list'}) as any).selected).toBeNull();
    const created=await first.host.handle({operation:'create',origin,value:data}) as any;
    const id=created.profiles[0].id;
    const secret=JSON.parse((await first.options.secret.get(id))!);
    const stored=f.db.query<{envelope:string},[]>("SELECT envelope FROM profiles").get()!;
    expect(stored.envelope).not.toContain(data.name);
    expect(stored.envelope).not.toContain(memoryId);
    expect(JSON.stringify(f.db.query("SELECT * FROM members").all())).not.toContain(secret.credential);
    const {invite}=await first.host.handle({operation:'invite',id,role:'editor'}) as {invite:ProfileInvite};
    const joined=await second.host.handle({operation:'join',invite}) as any;
    expect(joined.profiles[0]).toMatchObject({id,value:data,role:'editor',revision:1});
    await first.host.handle({operation:'select',id});
    const selected=await second.host.handle({operation:'select',id}) as any;
    expect(selected.projectIds).toEqual([second.resolvedProjectId]);
    await second.host.authorizeSelected(second.resolvedProjectId);
    await expect(second.host.authorizeSelected('unrelated')).rejects.toMatchObject({code:'PROJECT'});

    const restarted=new ProgramProfileHost(second.options);
    const edited=await restarted.handle({operation:'edit',id,expectedRevision:1,value:{...data,name:'Revised on device 2'}}) as any;
    expect(edited.profiles[0].revision).toBe(2);
    await expect(first.host.handle({operation:'edit',id,expectedRevision:1,value:{...data,name:'Stale edit'}})).rejects.toMatchObject({code:'CONFLICT'});
    const refreshed=await first.host.handle({operation:'refresh',id}) as any;
    expect(refreshed.profiles[0].value.name).toBe('Revised on device 2');
  }finally{f.close();}
});

test('network identity, one-time approval and per-device grants independently fence reads and writes',async()=>{
  const f=fixture();
  try{
    const first=f.device(1),second=f.device(2),third=f.device(3);
    const {profiles:[{id}]}=await first.host.handle({operation:'create',origin,value:data}) as any;
    const {invite}=await first.host.handle({operation:'invite',id,role:'reader'}) as {invite:ProfileInvite};
    const key=JSON.parse((await first.options.secret.get(id))!);
    expect((await f.cloud({operation:'read',id,device:first.deviceId},key.credential,null)).status).toBe(403);
    expect((await f.cloud({operation:'read',id,device:first.deviceId},key.credential,'other@example.test')).status).toBe(403);
    expect((await f.cloud({operation:'read',id,device:second.deviceId},key.credential)).status).toBe(403);

    await expect(third.host.handle({operation:'join',invite:{...invite,key:createProfileSecret()}})).rejects.toThrow();
    await third.host.handle({operation:'discard-pending',id});
    await second.host.handle({operation:'join',invite});
    await expect(third.host.handle({operation:'join',invite})).rejects.toMatchObject({code:'DENIED'});
    await expect(second.host.handle({operation:'edit',id,expectedRevision:1,value:data})).rejects.toMatchObject({code:'DENIED'});
    await second.host.handle({operation:'select',id});
    await first.host.handle({operation:'revoke',id,revokeDevice:second.deviceId});
    await expect(second.host.authorizeSelected(second.resolvedProjectId)).rejects.toMatchObject({code:'DENIED'});
    expect(await second.host.handle({operation:'list'})).toMatchObject({selected:id,blocked:[id],projectIds:[]});

    const expired=await first.host.handle({operation:'invite',id,role:'editor'}) as {invite:ProfileInvite};
    f.advance(600_001);
    expect((await f.cloud({operation:'join',id,device:third.deviceId,invitation:expired.invite.invitation})).status).toBe(403);
  }finally{f.close();}
});

test('encrypted profiles are bound to their identity and revision',()=>{
  const key=createProfileSecret(),envelope=sealProfile(memoryId,1,key,data);
  expect(openProfile(memoryId,key,envelope)).toEqual(data);
  expect(()=>openProfile(differentMemory,key,envelope)).toThrow();
  expect(()=>openProfile(memoryId,key,{...envelope,revision:2})).toThrow();
});

test('a revoked selected profile can recover an interrupted rejoin after restarting',async()=>{
  const f=fixture();
  try{
    const first=f.device(1),second=f.device(2);
    const {profiles:[{id}]}=await first.host.handle({operation:'create',origin,value:data}) as any;
    const {invite}=await first.host.handle({operation:'invite',id,role:'reader'}) as {invite:ProfileInvite};
    await second.host.handle({operation:'join',invite});
    await second.host.handle({operation:'select',id});
    await first.host.handle({operation:'revoke',id,revokeDevice:second.deviceId});
    await expect(second.host.authorizeSelected(second.resolvedProjectId)).rejects.toMatchObject({code:'DENIED'});

    const next=await first.host.handle({operation:'invite',id,role:'editor'}) as {invite:ProfileInvite};
    const disconnect=Object.assign(async()=>{throw new Error('Tailscale disconnected');},{preconnect:fetch.preconnect});
    const offline=new ProgramProfileHost({...second.options,fetch:disconnect});
    await expect(offline.handle({operation:'join',invite:next.invite})).rejects.toThrow('Tailscale disconnected');
    const restarted=new ProgramProfileHost(second.options);
    expect(await restarted.handle({operation:'list'})).toMatchObject({selected:null,pending:[{id,origin}]});
    expect(await restarted.handle({operation:'retry',id})).toMatchObject({selected:null,profiles:[{id,role:'editor'}]});
    expect(await restarted.handle({operation:'select',id})).toMatchObject({selected:id,projectIds:[second.resolvedProjectId]});
  }finally{f.close();}
});

test('program rules sync while the account set and current selection stay on the device',async()=>{
  const f=fixture();
  try{
    const first=f.device(1),second=f.device(2);
    const {profiles:[{id}]}=await first.host.handle({operation:'create',origin,value:{...data,rules:'Use the approved work notes.'}}) as any;
    await first.host.handle({operation:'bind-account-set',id,accountSetId:localSet});
    await first.host.handle({operation:'bind-google-accounts',id,google});
    await first.host.handle({operation:'select',id});
    const {invite}=await first.host.handle({operation:'invite',id,role:'editor'}) as {invite:ProfileInvite};
    const remote=await second.host.handle({operation:'join',invite}) as any;
    expect(remote.selected).toBeNull();
    expect(remote.profiles[0].localAccountSetId).toBeUndefined();
    expect(remote.profiles[0].google).toBeUndefined();
    expect(remote.profiles[0].value.rules).toBe('Use the approved work notes.');
    await second.host.handle({operation:'select',id});
    expect(await second.host.rules()).toEqual({name:data.name,rules:'Use the approved work notes.'});
    expect(first.host.launchScope(first.resolvedProjectId,'codex')?.accountId).toBe('host-default');
    expect(second.host.launchScope(second.resolvedProjectId,'codex')?.accountId).toBeUndefined();
    expect(JSON.stringify(f.db.query('SELECT envelope FROM profiles').all())).not.toContain(localSet);
  }finally{f.close();}
});

test('a multipart launch retains its profile across a switch and refuses a different target with the same submission ID',async()=>{
  const f=fixture();
  try{
    const first=f.device(1);
    const {profiles:[{id}]}=await first.host.handle({operation:'create',origin,value:data}) as any;
    await first.host.handle({operation:'select',id});
    const launch={targetId:first.resolvedProjectId,agent:'codex'};
    const scope=first.host.submissionScope('remember-shorts-launch',launch);
    const deniedReference=first.host.launchScope(launch.targetId,launch.agent,['unrelated']);
    await expect(deniedReference?.verify()).rejects.toMatchObject({code:'PROJECT'});
    await first.host.handle({operation:'select',id:null});
    expect(first.host.submissionScope('remember-shorts-launch')?.id).toBe(id);
    expect(()=>first.host.submissionScope('remember-shorts-launch',{...launch,targetId:'unrelated'})).toThrow();
    expect(()=>scope?.verify({summary:{...launch,targetId:'unrelated'}})).toThrow();
    const live=await scope?.verify({summary:launch});
    expect(typeof live).toBe('function');
    first.host.bindSession('original',scope!,()=>true);
    first.host.inheritSession('restarted','original',id=>id==='restarted');
    await expect(first.host.authorizeReference('unrelated','restarted')).rejects.toMatchObject({code:'PROJECT'});
    first.host.finishSubmission('remember-shorts-launch');
    expect(first.host.missingSubmissionScope('remember-shorts-launch')).toBeTrue();
  }finally{f.close();}
});

test('the default and named local profiles use independent account combinations across registered projects',async()=>{
  const f=fixture();
  try{
    const {host,options,resolvedProjectId}=f.device(1);
    expect(host.launchScope(resolvedProjectId,'codex')).toBeUndefined();
    await host.handle({operation:'bind-account-set',id:null,accountSetId:localSet});
    await host.handle({operation:'bind-google-accounts',id:null,google});
    const initial=host.launchScope(resolvedProjectId,'codex');
    expect(initial).toMatchObject({id:null,accountId:'host-default',services:{google}});
    const {selected:id}=await host.handle({operation:'create-local',name:'개발2'}) as {selected:string};
    expect(host.launchScope('unrelated','codex')).toMatchObject({id});
    expect(host.launchScope('unrelated','codex')?.services).toBeUndefined();
    const verify=await initial?.verify({summary:{targetId:resolvedProjectId,agent:'codex'}});
    expect(()=>verify?.()).not.toThrow();
    const secondaryFirst={...google,primary:googleSecondary};
    await host.handle({operation:'bind-google-accounts',id,google:secondaryFirst});
    const restarted=new ProgramProfileHost(options);
    expect(restarted.launchScope('unrelated','codex')?.services?.google).toEqual(secondaryFirst);
    expect(restarted.launchScope(resolvedProjectId,'codex')?.services?.google).toEqual(secondaryFirst);
    await restarted.handle({operation:'bind-google-accounts',id:null,google:null});
    expect(()=>verify?.()).toThrow('시작 직전에');
    expect(f.db.query('SELECT * FROM profiles').all()).toEqual([]);
  }finally{f.close();}
});

test('Google aliases are unique and accounts must be registered and ready',async()=>{
  const f=fixture();
  try{
    const {host}=f.device(1);
    await expect(host.handle({operation:'bind-google-accounts',id:null,google:{
      ...google,accounts:[{id:googlePrimary,alias:'Firm'},{id:googleSecondary,alias:'firm'}],
    }})).rejects.toMatchObject({code:'ACCOUNT'});
    const missing='pcli_20000000-0000-4000-a000-000000000005';
    await expect(host.handle({operation:'bind-google-accounts',id:null,google:{
      primary:missing,accounts:[{id:missing,alias:'외부'}],
    }})).rejects.toMatchObject({code:'ACCOUNT'});
    expect((await host.handle({operation:'list'}) as {defaultAccounts?:unknown}).defaultAccounts).toEqual({});
  }finally{f.close();}
});
