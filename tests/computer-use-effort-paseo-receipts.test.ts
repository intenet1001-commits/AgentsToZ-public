import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPaseoThinkingReceiptStore,type PaseoThinkingReceipt} from '../src/computerUseEffortPaseoReceipts';
const fixture:PaseoThinkingReceipt={serverId:'paseo-daemon',agentId:'qa',sessionId:'session',title:'Test',model:'claude-haiku-5-5',
 requested:'high',previous:'medium',requestId:'req_01',startedAt:1_000};

test('retains the exact pending write over a new host and prevents replay or another write for the same agent',()=>{
 const directory=mkdtempSync(join(tmpdir(),'atz-paseo-receipts-')),path=join(directory,'receipts.json');
 try{
  expect(createPaseoThinkingReceiptStore(path).reserve(fixture)).toBe(true);
  expect(statSync(path).mode&0o777).toBe(0o600);
  const restarted=createPaseoThinkingReceiptStore(path);
  expect(restarted.pending()).toEqual([fixture]);
  expect(restarted.reserve(fixture)).toBe(false);
  expect(restarted.reserve({...fixture,requestId:'req_02'})).toBe(false);
  expect(restarted.settle({...fixture,sessionId:'another'})).toBe(false);
  expect(restarted.pending()).toEqual([fixture]);
  expect(restarted.settle(fixture)).toBe(true);
  expect(restarted.pending()).toEqual([]);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('unreadable or malformed receipt state cannot admit a new native write',()=>{
 const directory=mkdtempSync(join(tmpdir(),'atz-paseo-receipts-')),path=join(directory,'receipts.json');
 try{
  writeFileSync(path,'{"version":1,"pending":[{}]}');
  expect(()=>createPaseoThinkingReceiptStore(path).reserve(fixture)).toThrow('invalid data');
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('Paseo can recover old and new receipt shapes together, and must retain the exact requested model',()=>{
 const directory=mkdtempSync(join(tmpdir(),'atz-paseo-receipts-')),path=join(directory,'receipts.json');
 try{
  writeFileSync(path,JSON.stringify({version:1,pending:[fixture]}));
  const pair={...fixture,agentId:'qb',requestId:'req_02',requestedModel:'claude-sonnet-5-5'};
  const codex={...fixture,agentId:'qc',requestId:'req_03',model:'gpt-5.5',requestedModel:'gpt-6.2-sol',provider:'codex'} as const;
  expect(createPaseoThinkingReceiptStore(path).reserve(pair)).toBe(true);
  expect(createPaseoThinkingReceiptStore(path).reserve(codex)).toBe(true);
  const restarted=createPaseoThinkingReceiptStore(path);
  expect(restarted.pending()).toEqual([fixture,pair,codex]);
  expect(restarted.settle({...pair,requestedModel:'claude-opus-4-8'})).toBe(false);
  const {provider,...withoutProvider}=codex;
  expect(restarted.settle(withoutProvider)).toBe(false);
  expect(restarted.settle(codex)).toBe(true);
  expect(restarted.settle(pair)).toBe(true);
  expect(restarted.pending()).toEqual([fixture]);
 }finally{rmSync(directory,{recursive:true,force:true});}
});
