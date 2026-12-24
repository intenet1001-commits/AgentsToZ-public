import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HermesMemoryBridge } from '../src/hermesMemoryBridge';
import { observeHermesTurn, readHermesTurn } from '../src/hermesMemoryEvidence';
import { saveDigest, memorySaveSourceKey, type MemorySaveSource } from '../src/memorySaveContract';
import { materializeMemorySaveInput } from '../src/memorySaveInputMaterializer';
import { readPreCompactionHookRequest } from '../src/preCompactionBridge';

const session='fixture-hermes-session', otherSession='other-hermes-session';
const uid=(digit:string)=>digit.repeat(32);
const timestamp=1_795_787_100;
const cleanup:string[]=[];
afterEach(()=>{for(const root of cleanup.splice(0))rmSync(root,{recursive:true,force:true});});

function fixture() {
 const root=realpathSync(mkdtempSync(join(tmpdir(),'atz-hermes-turn-')));
 cleanup.push(root);
 const cwd=join(root,'project'),path=join(root,'state.db');
 mkdirSync(cwd);
 const db=new Database(path);
 db.exec(`
  CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, source TEXT NOT NULL);
  CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT, timestamp REAL NOT NULL,
    finish_reason TEXT, message_uid TEXT, active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0, _compressed_summary INTEGER NOT NULL DEFAULT 0);
 `);
 db.query('INSERT INTO sessions VALUES (?,?,?)').run(session,cwd,'local');
 db.query('INSERT INTO sessions VALUES (?,?,?)').run(otherSession,cwd,'telegram');
 const add=(id:number,role:string,content:string|null,finish:string|null,messageUid:string,sessionId=session)=>
  db.query('INSERT INTO messages (id,session_id,role,content,timestamp,finish_reason,message_uid) VALUES (?,?,?,?,?,?,?)')
    .run(id,sessionId,role,content,timestamp+id/1000,finish,messageUid);
 return {root,path,cwd,add,db};
}

test('the exact native turn survives compaction archives and never substitutes a copied summary',async()=>{
 const f=fixture();
 const persisted:MemorySaveSource[]=[];
 const bridge=new HermesMemoryBridge({
  databasePaths:()=>[f.path],now:()=>(timestamp+1)*1000,
  saves:{observe(source){persisted.push(source);return memorySaveSourceKey(source);}},
 });
 const target={id:'fixture-project',cwd:f.cwd,root:f.cwd,memoryId:'fixture-memory',validate:async()=>true};
 try {
  f.add(1,'user','사용자 요청',null,uid('1'));
  f.add(2,'assistant','도구를 확인합니다','tool_calls',uid('2'));
  f.add(3,'tool','private tool payload',null,uid('3'));
  expect(await bridge.observe(target,'fixture-instance',session,()=>true)).toBe(false);
  f.add(4,'assistant','실제 최종 답변','stop',uid('4'));
  expect(await bridge.observe(target,'fixture-instance',session,()=>false)).toBe(false);
  expect(await bridge.observe(target,'fixture-instance',session,()=>true)).toBe(true);
  expect(persisted).toHaveLength(1);
  const source=persisted[0]!;
  expect(source.agent).toBe('hermes');
  const proof=bridge.compaction(source,f.cwd);
  expect(proof?.stillCurrent()).toBe(true);
  expect(proof?.readResult((timestamp+1)*1000)).toBeNull();
  f.db.exec('UPDATE messages SET active=0, compacted=1');
  f.add(5,'assistant','대화 압축 요약','stop',uid('4'));
  f.db.exec('UPDATE messages SET _compressed_summary=1 WHERE id=5');
  expect(proof?.stillCurrent()).toBe(false);
  expect(proof?.readResult((timestamp+1)*1000)?.trigger).toBe('manual');
  expect(proof?.readResult((timestamp+1)*1000+1)).toBeNull();
  expect(observeHermesTurn(f.path,f.cwd,session,(timestamp+1)*1000)).toBeNull();

  const evidence=bridge.source(target,'fixture-instance',source);
  const result=await materializeMemorySaveInput({sources:[evidence],
    expectedCoverageDigest:saveDigest([[memorySaveSourceKey(source),source.sourceDigest]]),
    projection:'conversation-v1',validateRegistrationAndLease:async()=>true,
  });
  const value=JSON.parse(result.plaintext.toString());
  expect(value.turns).toEqual([expect.objectContaining({agent:'hermes',messages:[
   {role:'user',content:['사용자 요청']},{role:'assistant',content:['도구를 확인합니다']},{role:'assistant',content:['실제 최종 답변']},
  ],omitted:{'hermes.tool':1}})]);
  expect(result.plaintext.toString()).not.toContain('private tool payload');
  result.plaintext.fill(0);
  f.db.exec("UPDATE messages SET content='changed' WHERE id=4");
  await expect(materializeMemorySaveInput({sources:[evidence],
    expectedCoverageDigest:saveDigest([[memorySaveSourceKey(source),source.sourceDigest]]),
    projection:'conversation-v1',validateRegistrationAndLease:async()=>true,
  })).rejects.toThrow('SOURCE_CHANGED');
 }finally {f.db.close();}
});

test('Hermes evidence requires the registered cwd, a fresh final and the local CLI or Desktop source',()=>{
 const f=fixture();
 try{
  f.add(1,'user','two turns',null,uid('1'),otherSession);
  f.add(2,'assistant','end','stop',uid('2'),otherSession);
  expect(observeHermesTurn(f.path,f.cwd,otherSession,timestamp*1000+1000)).toBeNull();
  f.add(3,'user','check',null,uid('3'));
  f.add(4,'assistant','interim failure','error',uid('4'));
  expect(observeHermesTurn(f.path,f.cwd,session,timestamp*1000+1000)).toBeNull();
  f.db.exec("UPDATE messages SET finish_reason='stop' WHERE id=4");
  expect(observeHermesTurn(f.path,f.root,session,timestamp*1000+1000)).toBeNull();
  expect(observeHermesTurn(f.path,f.cwd,session,timestamp*1000+121_000)).toBeNull();
  expect(readHermesTurn(f.path,f.cwd,session,uid('3'),uid('2'))).toBeNull();
 }finally {f.db.close();}
});

test('only Hermes can notify the host of a completed provider turn, without paths or bodies beyond cwd',async()=>{
 const input={agent:'hermes',sessionId:session,cwd:'/fixture/project',event:'turn-complete'} as const;
 const request=(body: unknown,headers: Record<string,string>={})=>new Request('http://localhost/api/project-memory/pre-compaction',{method:'POST',headers,body:JSON.stringify(body)});
 expect(await readPreCompactionHookRequest(request(input))).toEqual(input);
 await expect(readPreCompactionHookRequest(request({...input,agent:'agy'}))).rejects.toThrow();
 await expect(readPreCompactionHookRequest(request({...input,databasePath:'/fixture/state.db'}))).rejects.toThrow();
 await expect(readPreCompactionHookRequest(request(input,{Origin:'https://fixture.example'}))).rejects.toThrow();
 const workroom={id:'workroom-id',processGroup:2024,capturedAt:10000,promptTokens:8400,contextLength:10000};
 expect(await readPreCompactionHookRequest(request({...input,workroom}))).toEqual({...input,workroom});
 await expect(readPreCompactionHookRequest(request({...input,workroom:{...workroom,promptTokens:20_000}}))).rejects.toThrow();
 await expect(readPreCompactionHookRequest(request({...input,event:'periodic',workroom}))).rejects.toThrow();
});
