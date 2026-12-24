import {afterEach, expect, test} from 'bun:test';
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliAccountManager} from '../src/cliAccountManager';
import {CliAccountStore} from '../src/cliAccountStore';
import {normalizeCodexAccountUsageRequest,readResolvedCodexRateLimits} from '../codex-rate-limits';
const roots:string[]=[],managers:CliAccountManager[]=[];
test('account usage accepts only an ID and rejects caller-provided environment or paths',()=>{
 const request={operation:'codex-account' as const,accountId:'host-default'};
 expect(normalizeCodexAccountUsageRequest(request)).toEqual(request);
 for(const invalid of [{...request,path:'/fixture'}, {...request,env:{}}, {...request,accountId:'../auth.json'}, {...request,accountId:null}])expect(()=>normalizeCodexAccountUsageRequest(invalid)).toThrow();
});
afterEach(async()=>{for(const manager of managers.splice(0))await manager.shutdown();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'codex-account-usage-'));roots.push(root);
 const store=new CliAccountStore(root),manager=new CliAccountManager({store,executable:()=>'/fixture/codex',env:{HOME:'/fixture',PATH:'/bin',CODEX_HOME:'/wrong',OPENAI_API_KEY:'fixture'},probe:async()=> 'signed-in'});managers.push(manager);
 const create=async(label:string,agent:'codex'|'claude'='codex')=>{const account=await store.create(agent,label,crypto.randomUUID());writeFileSync(join(store.directory(account.id),'auth.json'),'fixture',{mode:0o600});return account;};
 return {store,manager,create};
}
test('registered Codex profiles get separate validated environments, and other agents are rejected',async()=>{
 const f=await fixture(),a=await f.create('A'),b=await f.create('B');
 const got=await Promise.all([a,b].map(account=>f.manager.readCodexUsage(account.id,async(executable,profile)=>({executable,...profile}))));
 expect(got.map(v=>v.env.CODEX_HOME)).toEqual([f.store.directory(a.id),f.store.directory(b.id)]);
 for(const value of got){expect(value.env.OPENAI_API_KEY).toBeUndefined();expect(value.args).toContain('cli_auth_credentials_store="file"');}
 const other=await f.create('C','claude');await expect(f.manager.readCodexUsage(other.id,async()=>true)).rejects.toThrow();
 await expect(f.manager.readCodexUsage('../../auth.json',async()=>true)).rejects.toThrow();
});
test('same account coalesces, in-flight login/archive is refused and total reads are bounded',async()=>{
 const f=await fixture(),a=await f.create('A'),b=await f.create('B'),c=await f.create('C');let finish!:()=>void,entered!:()=>void,calls=0;
 const wait=new Promise<void>(r=>finish=r),start=new Promise<void>(r=>entered=r);
 const read=async()=>{calls++;entered();await wait;return 'answer';};
 const first=f.manager.readCodexUsage(a.id,read),same=f.manager.readCodexUsage(a.id,read);await start;
 const second=f.manager.readCodexUsage(b.id,read);await expect(f.manager.readCodexUsage(c.id,read)).rejects.toThrow('확인 중');
 await expect(f.manager.manage({operation:'login',accountId:a.id,requestId:crypto.randomUUID()})).rejects.toThrow('사용량');
 await expect(f.manager.manage({operation:'archive',accountId:a.id,requestId:crypto.randomUUID()})).rejects.toThrow();
 finish();expect(await first).toBe('answer');expect(await same).toBe('answer');expect(await second).toBe('answer');expect(calls).toBe(2);
});
test('credential and configuration changes discard output, and failures release the reservation',async()=>{
 const f=await fixture(),a=await f.create('A'),directory=f.store.directory(a.id);
 await expect(f.manager.readCodexUsage(a.id,async()=>{writeFileSync(join(directory,'auth.json'),'new fixture');return 42;})).rejects.toThrow('변경');
 await expect(f.manager.readCodexUsage(a.id,async()=>{writeFileSync(join(directory,'config.toml'),'model = "fixture"');return 42;})).rejects.toThrow('변경');
 expect(await f.manager.readCodexUsage(a.id,async()=>7)).toBe(7);
});
test('host default observes its own configured CLI environment, and rejects missing or changed credentials',async()=>{
 const root=mkdtempSync(join(tmpdir(),'codex-host-fixture-'));roots.push(root);
 mkdirSync(join(root,'.codex'),{mode:0o700});writeFileSync(join(root,'.codex','auth.json'),'fixture host',{mode:0o600});
 const manager=new CliAccountManager({store:new CliAccountStore(root),executable:()=>'/fixture/codex',env:{HOME:root,PATH:'/bin'}});managers.push(manager);
 const previous=process.cwd();process.chdir(root);
 try{
  const observed=await manager.readCodexUsage('host-default',async(_bin,profile)=>({...profile,identityVerified:true}));
  expect(observed.env.HOME).toBe(root);expect(observed.args).toEqual([]);
  await expect(manager.readCodexUsage('host-default',async()=>{writeFileSync(join(root,'.codex','auth.json'),'new fixture');return {identityVerified:true};})).rejects.toThrow('확인');
  rmSync(join(root,'.codex','auth.json'));
  await expect(manager.readCodexUsage('host-default',async()=>7)).rejects.toThrow('확인');
 }finally{process.chdir(previous);}
});
test.skipIf(process.platform==='win32')('the actual child receives only the resolved profile and fixed argument prefix',async()=>{
 const f=await fixture(),a=await f.create('A'),root=f.store.directory(a.id),binary=join(root,'mock-codex');
 writeFileSync(binary,`#!/bin/sh
if [ "$1" != '-c' ] || [ "$2" != 'cli_auth_credentials_store="file"' ] || [ "$5" != app-server ] || [ "$6" != --stdio ] || [ -n "\${OPENAI_API_KEY+x}" ]; then exit 2; fi
IFS= read -r request || exit 1
printf '%s\\n' '{"id":1,"result":{}}'
IFS= read -r notification || exit 1
IFS= read -r request || exit 1
printf '%s\\n' '{"id":2,"result":{"account":{"type":"chatgpt"},"userId":"fixture-user"}}'
IFS= read -r request || exit 1
printf '%s\\n' '{"id":3,"result":{"rateLimits":{"primary":{"usedPercent":20,"windowDurationMins":10080}}}}'
IFS= read -r request || exit 1
printf '%s\\n' '{"id":4,"result":{"account":{"type":"chatgpt"},"userId":"fixture-user"}}'
`);chmodSync(binary,0o700);
 const result=await f.manager.readCodexUsage(a.id,(_executable,account)=>readResolvedCodexRateLimits(binary,account,5_000));
 expect(result.rateLimits.primary?.used_percent).toBe(20);expect(result.identityVerified).toBe(true);
});
test.skipIf(process.platform==='win32')('Keychain-style reads require matching account identity',async()=>{
 const root=mkdtempSync(join(tmpdir(),'codex-keychain-fixture-'));roots.push(root);mkdirSync(join(root,'.codex'),{mode:0o700});
 const binary=join(root,'codex-fixture');
 writeFileSync(binary,`#!/bin/sh
IFS= read -r request || exit 1; printf '%s\\n' '{"id":1,"result":{}}'
IFS= read -r notification || exit 1; IFS= read -r request || exit 1
printf '{"id":2,"result":{"account":{"type":"chatgpt","workspaceName":%s},"userId":%s,"workspaceRouting":{"chatgptAccountId":%s}}}\\n' "$NAME_BEFORE" "$IDENTITY_BEFORE" "$WORKSPACE_BEFORE"
IFS= read -r request || exit 1; printf '%s\\n' '{"id":3,"result":{"rateLimits":{"primary":{"usedPercent":30,"windowDurationMins":10080}}}}'
if [ "$EMIT_UPDATE" != 0 ]; then printf '%s\\n' '{"method":"account/updated","params":{}}'; fi
IFS= read -r request || exit 1; printf '{"id":4,"result":{"account":{"type":"chatgpt","workspaceName":%s},"userId":%s,"workspaceRouting":{"chatgptAccountId":%s}}}\\n' "$NAME_AFTER" "$IDENTITY_AFTER" "$WORKSPACE_AFTER"
if [ "$EMIT_UPDATE" != 0 ]; then
 IFS= read -r request || exit 1
 case "$request" in *'"id":5'*'"account/read"'*) ;; *) exit 3;; esac
 printf '{"id":5,"result":{"account":{"type":"chatgpt","workspaceName":%s},"userId":%s,"workspaceRouting":{"chatgptAccountId":%s}}}\\n' "$NAME_AFTER" "$IDENTITY_RETRY" "$WORKSPACE_AFTER"
 IFS= read -r request || exit 1
 case "$request" in *'"id":6'*'"account/rateLimits/read"'*) ;; *) exit 3;; esac
 printf '%s\\n' '{"id":6,"result":{"rateLimits":{"primary":{"usedPercent":25,"windowDurationMins":10080}}}}'
 if [ "$EMIT_UPDATE" = repeat ]; then printf '%s\\n' '{"method":"account/updated","params":{}}'; fi
 IFS= read -r request || exit 1
 case "$request" in *'"id":7'*'"account/read"'*) ;; *) exit 3;; esac
 printf '{"id":7,"result":{"account":{"type":"chatgpt","workspaceName":%s},"userId":%s,"workspaceRouting":{"chatgptAccountId":%s}}}\\n' "$NAME_AFTER" "$IDENTITY_RETRY" "$WORKSPACE_AFTER"
fi
`);chmodSync(binary,0o700);
 const env={HOME:root,PATH:'/bin',IDENTITY_BEFORE:'"fixture-id"',IDENTITY_AFTER:'"fixture-id"',IDENTITY_RETRY:'"fixture-id"',WORKSPACE_BEFORE:'"fixture-workspace"',WORKSPACE_AFTER:'"fixture-workspace"',NAME_BEFORE:'"workspace-a"',NAME_AFTER:'"workspace-a"',EMIT_UPDATE:'0'};
 const manager=new CliAccountManager({store:new CliAccountStore(root),executable:()=>binary,env});managers.push(manager);
 const old=process.cwd();process.chdir(root);
 try{
  const read=(bin:string,profile:any)=>readResolvedCodexRateLimits(bin,profile,5_000);
  const matched=await manager.readCodexUsage('host-default',read);expect(matched.identityVerified).toBe(true);
  expect(JSON.stringify(matched)).not.toContain('fixture-id');expect(JSON.stringify(matched)).not.toContain('fixture-workspace');
  env.IDENTITY_AFTER='"different-id"';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.IDENTITY_AFTER=env.IDENTITY_BEFORE;env.WORKSPACE_AFTER='"different-workspace"';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.WORKSPACE_AFTER=env.WORKSPACE_BEFORE;
  env.NAME_AFTER='"workspace-b"';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.NAME_AFTER='null';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.NAME_BEFORE='null';expect((await manager.readCodexUsage('host-default',read)).identityVerified).toBe(true);
  env.NAME_AFTER=env.NAME_BEFORE;
  env.EMIT_UPDATE='1';const retried=await manager.readCodexUsage('host-default',read);
  expect(retried.identityVerified).toBe(true);expect(retried.rateLimits.primary?.used_percent).toBe(25);
  env.EMIT_UPDATE='repeat';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.EMIT_UPDATE='1';env.IDENTITY_RETRY='"changed-on-retry"';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('변경');
  env.IDENTITY_RETRY=env.IDENTITY_BEFORE;env.EMIT_UPDATE='0';
  env.IDENTITY_BEFORE='null';env.IDENTITY_AFTER='null';await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('확인');
  writeFileSync(join(root,'.codex','auth.json'),'fixture',{mode:0o600});
  await expect(manager.readCodexUsage('host-default',read)).rejects.toThrow('확인');
 }finally{process.chdir(old);}
});
test.skipIf(process.platform==='win32')('resolved CLI is terminated on timeout or oversized output',async()=>{
 const root=mkdtempSync(join(tmpdir(),'codex-bounds-fixture-'));roots.push(root);
 const slow=join(root,'slow'),large=join(root,'large');
 writeFileSync(slow,'#!/bin/sh\nwhile :; do :; done\n');chmodSync(slow,0o700);
 writeFileSync(large,`#!${process.execPath}\nprocess.stdout.write("x".repeat(1100000));\n`);chmodSync(large,0o700);
 const account={env:{PATH:'/bin'},args:[],cwd:root};
 await expect(readResolvedCodexRateLimits(slow,account,80)).rejects.toThrow('초과');
 await expect(readResolvedCodexRateLimits(large,account,5_000)).rejects.toThrow('너무 큽니다');
});
test.skipIf(process.platform==='win32')('timeout and protocol failure stop the owned Unix process group',async()=>{
 const root=mkdtempSync(join(tmpdir(),'codex-group-fixture-'));roots.push(root);
 for(const mode of ['timeout','failure']){
  const pidFile=join(root,`${mode}.pid`),script=join(root,mode);
  const lines=['#!/bin/sh','sleep 30 &',`echo $! > '${pidFile}'`];
  if(mode==='failure')lines.push('read request',`printf '%s\\n' '{"id":1,"error":{"code":-1}}'`);
  lines.push('wait','');writeFileSync(script,lines.join('\n'),{mode:0o700});
  try{
   await expect(readResolvedCodexRateLimits(script,{env:{PATH:'/bin:/usr/bin'},args:[],cwd:root},mode==='timeout'?1500:3000)).rejects.toThrow();
   const pid=Number(readFileSync(pidFile,'utf8'));
   let running=true;
   for(let i=0;i<20&&running;i++){
    try{const state=execFileSync('ps',['-o','stat=','-p',String(pid)],{encoding:'utf8'}).trim();running=!!state&&!state.startsWith('Z');}catch{running=false;}
    if(running)await new Promise(resolve=>setTimeout(resolve,50));
   }
   if(running)try{process.kill(pid,'SIGKILL');}catch{/* fixture already gone */}
   expect(running).toBe(false);
  }finally{/* only owned fixture processes are touched above */}
 }
},10_000);
test.skipIf(process.platform!=='win32')('timeout stops the owned Windows process tree',async()=>{
 const root=mkdtempSync(join(tmpdir(),'codex-win-tree-'));roots.push(root);
 const pidFile=join(root,'pid'),script=join(root,'fixture.js');
 writeFileSync(script,`const {spawn}=require('node:child_process');const {writeFileSync}=require('node:fs');const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});writeFileSync(${JSON.stringify(pidFile)},String(child.pid));setTimeout(()=>{},30000);`);
 await expect(readResolvedCodexRateLimits(process.execPath,{env:process.env,args:[script],cwd:root},2500)).rejects.toThrow();
 const pid=Number(readFileSync(pidFile,'utf8'));let running=true;try{process.kill(pid,0);}catch{running=false;}
 if(running)try{process.kill(pid,'SIGKILL');}catch{/* fixture already gone */}
 expect(running).toBe(false);
},10_000);
