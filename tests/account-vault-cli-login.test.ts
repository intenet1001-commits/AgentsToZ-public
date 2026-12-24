import {expect,test} from 'bun:test';
import {mkdtempSync,writeFileSync,chmodSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliAccountManager,startCliAccountLogin} from '../src/cliAccountManager';
import {CliAccountStore} from '../src/cliAccountStore';

test('vault login captures a split official CLI URL only once and rejects a lookalike host',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'atz-vault-cli-'));
 try{
  const cli=join(dir,'fake-cli');writeFileSync(cli,'#!/bin/sh\nprintf "https://auth.openai.com.attacker.test/bad\\n"\nprintf "https://auth.openai.com/authorize?state="\nsleep 0.1\nprintf "fixture-state\\n"\n');chmodSync(cli,0o700);
  const urls:string[]=[];const run=startCliAccountLogin('codex',cli,{...process.env,CODEX_HOME:dir},[],url=>urls.push(url));
  expect(await run.finished).toBe(true);expect(urls).toEqual(['https://auth.openai.com/authorize?state=fixture-state']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test.skipIf(process.platform!=='darwin')('host default login refuses an active account and reports success only after a fresh check',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'atz-vault-host-'));let using=true,starts=0,finish!:(ok:boolean)=>void,reported!:(ok:boolean)=>void;
 const outcome=new Promise<boolean>(resolve=>{reported=resolve;});const done=new Promise<boolean>(resolve=>{finish=resolve;});
 try{
  const cliHome=join(dir,'codex-home');mkdirSync(cliHome);const store=new CliAccountStore(dir);
  const manager=new CliAccountManager({store,realHome:dir,env:{HOME:dir,CODEX_HOME:cliHome},executable:()=>'/fixture/cli',inUse:()=>using,
   login:(_agent,_path,env)=>{starts++;expect(env.BROWSER).toBe('/usr/bin/true');expect(env.NO_BROWSER).toBe('1');return {finished:done,stop:async()=>finish(false)};},probe:async()=> 'signed-in'});
  await expect(manager.manageVaultLogin('codex','host-default','host_request_1',()=>{},reported)).rejects.toThrow();expect(starts).toBe(0);
  using=false;await manager.manageVaultLogin('codex','host-default','host_request_2',()=>{},reported);expect(starts).toBe(1);finish(true);expect(await outcome).toBe(true);await manager.shutdown();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('the official CLI URL is also captured from stderr without emitting its raw output',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'atz-vault-cli-'));
 try{const cli=join(dir,'fake-cli');writeFileSync(cli,'#!/bin/sh\nprintf "Open https://auth.openai.com/authorize?state=fixture-stderr\\n" >&2\n');chmodSync(cli,0o700);
  const urls:string[]=[];const run=startCliAccountLogin('codex',cli,{...process.env,CODEX_HOME:dir},[],url=>urls.push(url));
  expect(await run.finished).toBe(true);expect(urls).toEqual(['https://auth.openai.com/authorize?state=fixture-stderr']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
