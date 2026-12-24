import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CliAccountManager} from '../src/cliAccountManager';
import {CliAccountStore} from '../src/cliAccountStore';
import {duplicateAccountNotice,HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult} from '../src/mobileWorkspaceProtocol';
import {normalizeWeeklyAccounts,readWeeklyAccounts,weeklyAccountFigure,WEEKLY_ACCOUNTS_ACTION,type WeeklyAccountRow} from '../src/weeklyAccountUsage';
import {createWeeklyAccountReader,weeklyAccountGroups,claudeGroupObservation} from '../src/weeklyAccountUsageHost';
import type {WorkroomWeeklyUsageResult} from '../src/workroomWeeklyUsageReader';

const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const checkedAt='2026-11-23T00:00:00.000Z';
for(const agent of ['codex','claude'] as const)test(agent+' groups identical provider IDs without changing the selected profile or exposing credentials',async()=>{
  const home=mkdtempSync(join(tmpdir(),'weekly-profile-'));dirs.push(home);
  const store=new CliAccountStore(home),manager=new CliAccountManager({store,executable:()=>null,realHome:home,env:{HOME:home}});
  const first=await store.create(agent,'업무용','create-first'),second=await store.create(agent,'복구용','create-second');
  const file=agent==='codex'?'auth.json':'.claude.json';
  const own=agent==='codex'?join(home,'.codex'):home;
  mkdirSync(own,{recursive:true,mode:0o700});
  const write=(dir:string,id:string,jwt=false)=>{
    const payload=Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:id},email:'fixture@example.test'})).toString('base64url');
    const contents=agent==='codex'?{tokens:jwt?{id_token:'header.'+payload+'.test'}:{account_id:id,refresh_token:'private-fixture'}}:
      {oauthAccount:{accountUuid:id,emailAddress:'fixture@example.test'}};
    writeFileSync(join(dir,file),JSON.stringify(contents),{mode:0o600});
  };
  for(const dir of [own,store.directory(first.id)])write(dir,'fixture-one');
  write(store.directory(second.id),'fixture-one',true);
  const selectionBefore=store.selected('project-fixture',agent);
  const items=manager.list(agent),aliases=manager.aliases(agent,items);
  expect(aliases).toEqual({[HOST_CLI_ACCOUNT_ID]:first.id,[second.id]:first.id});
  expect(duplicateAccountNotice(items[2]!,items,aliases)).toContain('이미 등록된 ‘업무용’');
  const groups=weeklyAccountGroups(items,aliases,second.id);
  expect(groups).toHaveLength(1);expect(groups[0]?.macDefault).toBe(true);
  const selection=manager.selection('project-fixture',agent);
  expect(selection.items).toHaveLength(3);expect(selection.selectedAccountId).toBe(selectionBefore);
  expect(selection.items[2]?.label).toContain('업무용과 같은 계정');
  expect(JSON.stringify({selection,aliases})).not.toMatch(/fixture-one|fixture@example|private-fixture|id_token|accountUuid/);
  if(agent==='claude'){
    const observed=claudeGroupObservation(groups[0]!,id=>({accountId:id,provider:'claude',state:id===second.id?'ready':'waiting',
      buckets:id===second.id?[{label:'주간',remainingPercent:37,resetsAt:null}]:[],checkedAt:id===second.id?checkedAt:null,reason:''}));
    expect(observed.accountId).toBe(first.id);expect(observed.buckets[0]?.remainingPercent).toBe(37);
  }
  write(store.directory(second.id),'fixture-two',true);
  expect(manager.aliases(agent)).toEqual({[HOST_CLI_ACCOUNT_ID]:first.id});
  writeFileSync(join(store.directory(second.id),file),'{}');
  expect(manager.aliases(agent)).toEqual({[HOST_CLI_ACCOUNT_ID]:first.id});
});

const sample:WeeklyAccountRow={provider:'codex',label:'업무',macDefault:true,state:'ready',remaining:0,at:Date.parse(checkedAt),reset:null};
test('new strict response fits the encrypted envelope at the registry limit and leaves old answers unchanged',()=>{
  const rows=Array.from({length:27},(_,i)=>({...sample,label:i<24?'한'.repeat(64):'이 Mac 원래 로그인'}));
  const answer={kind:'workspace',action:WEEKLY_ACCOUNTS_ACTION,weeklyAccounts:rows};
  expect(normalizeMobileWorkspaceResult(answer).weeklyAccounts).toHaveLength(27);
  expect(()=>normalizeMobileWorkspaceResult({...answer,weeklyUsage:[]})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({...answer,action:'usage.weekly',weeklyUsage:[]})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({...answer,weeklyAccounts:[{...sample,email:'fixture@example.test'}]})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({...answer,weeklyAccounts:[{...sample,state:'unsupported'}]})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest({operation:'workspace',requestId:'request-111',targetId:'control-111',
    workspace:{action:WEEKLY_ACCOUNTS_ACTION,weeklyExtended:true}})).toThrow();
  expect(weeklyAccountFigure(sample,sample.at!)).toBe('0%');
  expect(weeklyAccountFigure({...sample,reset:1},sample.at!)).toBe('초기화됨');
});
test('known refusal selects old-host fallback once; an uncertain failure never retries or disables the feature',async()=>{
  const old=new Set<string>();let calls=0;
  const ask=(message:string)=>async()=>{calls++;throw Error(message);};
  expect(await readWeeklyAccounts(ask('지원하지 않는 모바일 작업입니다.'),'control-one','mac-one',old)).toBeNull();
  expect(await readWeeklyAccounts(ask('unused'),'control-two','mac-one',old)).toBeNull();expect(calls).toBe(1);
  await expect(readWeeklyAccounts(ask('offline'),'control-two','mac-two',old)).rejects.toThrow('offline');
  expect(calls).toBe(2);expect(old.has('mac-two')).toBe(false);
});
test('a cold phone read lists all accounts, serves partial status, and shares a single queued Codex read',async()=>{
  let finish!:()=>void,calls=0;
  const pending=new Promise<void>(resolve=>{finish=resolve;});
  const read=createWeeklyAccountReader({
    groups:agent=>[{item:{id:'host-default',agent,label:'현재 CLI',authState:'unknown',loginState:'idle',checkedAt:null},macDefault:true,members:['host-default']}],
    claude:id=>({provider:'claude',accountId:id,state:'waiting',reason:'',checkedAt:null,buckets:[]} satisfies WorkroomWeeklyUsageResult),
    codex:async()=>{calls++;await pending;return {state:'ready',buckets:[{label:'주간',remainingPercent:12,resetsAt:null}],checkedAt};},agy:()=>null,waitMs:1
  });
  const cold=await Promise.all([read(),read()]);
  expect(cold[0]?.map(row=>row.state)).toEqual(['waiting','checking','unsupported']);
  finish();expect((await read())[1]?.remaining).toBe(12);expect(calls).toBe(1);
});
test('the phone receives the lowest active Antigravity pool for each account',async()=>{
  const now=Date.parse(checkedAt),reset=now/1000+86400;
  const reader=createWeeklyAccountReader({now:()=>now,
    groups:agent=>agent==='agy'?['host-default','acct_11111111-1111-4111-8111-111111111111'].map((id,index)=>({
      item:{id,agent,label:index?'업무용':'원래 로그인',authState:'unknown',loginState:'idle',checkedAt:null},members:[id],macDefault:index===0,
    })):[],
    claude:()=>{throw Error('unexpected Claude read');},codex:async()=>{throw Error('unexpected Codex read');},
    agy:id=>({provider:'agy',checkedAt,source:'statusline',connected:true,canConnect:true,buckets:[
      {label:'Gemini',remainingPercent:id==='host-default'?57:24,resetsAt:reset},
      {label:'추가 한도',remainingPercent:1,resetsAt:now/1000-100},
      {label:'Claude/GPT',remainingPercent:70,resetsAt:null},
    ]}),
  });
  expect(normalizeWeeklyAccounts(await reader()).map(row=>[row.label,row.remaining,row.reset])).toEqual([
    ['이 Mac 원래 로그인',57,reset],['업무용',24,reset],
  ]);
});
