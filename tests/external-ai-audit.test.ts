import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ExternalAiAudit,type CallAuditRow} from '../src/external-ai/audit';

// Audit rows are content-free by construction (외부 AI 서비스 스위치 R1, 13-9, 비평 8).
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const appData=()=>{const d=mkdtempSync(join(tmpdir(),'ext-ai-audit-'));dirs.push(d);return d;};
const FAKE='tvly-FAKE-TEST-KEY-000000000000000000';
const QUERY='삼성전자 주가 비밀 질문';
const row=(o:Partial<CallAuditRow>={}):CallAuditRow=>({at:'2026-12-08T00:00:00.000Z',service:'tavily',op:'search',keyId:'xk_00112233445566aa',
  outcome:'ok',status:200,cost:1,ms:120,bytesSent:200,masked:{digits:1},source:'mcp',requestIdHash:null,tag:null,extra:{},...o});

test('only closed values are written; a free string anywhere is refused',async()=>{
  const dir=appData();const audit=new ExternalAiAudit({appDataDir:dir});
  await audit.call(row());
  for(const bad of [
    {...row(),query:QUERY},
    row({op:'search?q=x'}),row({op:QUERY}),row({outcome:QUERY as never}),row({keyId:FAKE}),row({source:'shell' as never}),
    row({masked:{[FAKE]:1}}),row({masked:{digits:QUERY as never}}),row({requestIdHash:QUERY}),row({tag:'effort'}),
    row({extra:{q:QUERY}}),row({extra:{n:1}}),row({service:'other' as never}),row({at:QUERY}),row({cost:Number.NaN}),
    row({op:'systemone'}), // a Jev operation on a Tavily row
  ]){
    await expect(audit.call(bad as CallAuditRow)).rejects.toThrow();
  }
  for(const bad of [{at:'2026-12-08T00:00:00.000Z',service:'tavily',event:'on',source:QUERY},
    {at:'2026-12-08T00:00:00.000Z',service:'tavily',event:QUERY,source:'card'},
    {at:'2026-12-08T00:00:00.000Z',service:'tavily',event:'add-key',source:'owner',keyId:FAKE},
    {at:'2026-12-08T00:00:00.000Z',service:'tavily',event:'off',source:'card',persisted:'written',note:QUERY}]){
    await expect(audit.event(bad as never)).rejects.toThrow();
  }
  expect(audit.read('tavily',10)).toEqual([row()]);
  const files=['tavily/audit.jsonl'];
  for(const f of files){
    const text=readFileSync(join(dir,'external-ai',f),'utf8');
    expect(text.includes(FAKE)).toBe(false);expect(text.includes(QUERY)).toBe(false);
    expect(statSync(join(dir,'external-ai',f)).mode&0o777).toBe(0o600);
  }
});

test('rings keep 512 calls per service and 128 shared events; calls never push switch events out',async()=>{
  const dir=appData();const audit=new ExternalAiAudit({appDataDir:dir});
  await audit.event({at:'2026-12-08T00:00:00.000Z',service:'tavily',event:'on',source:'owner'});
  for(let i=0;i<600;i++)await audit.call(row({ms:i}));
  const calls=audit.read('tavily',1000);
  expect(calls).toHaveLength(512);
  expect(calls.at(-1)?.ms).toBe(599);
  expect(audit.events(10)).toEqual([{at:'2026-12-08T00:00:00.000Z',service:'tavily',event:'on',source:'owner'}]);
  for(let i=0;i<140;i++)await audit.event({at:'2026-12-08T00:00:00.000Z',service:'jev',event:'off',source:'card',persisted:'written'});
  expect(audit.events(1000)).toHaveLength(128);
  for(const name of readdirSync(join(dir,'external-ai'),{recursive:true}) as string[]){
    const p=join(dir,'external-ai',name);
    if(statSync(p).isFile())expect(statSync(p).mode&0o777).toBe(0o600);
  }
});

test('extra passes only through the service schema; R1 accepts only an empty object',async()=>{
  const audit=new ExternalAiAudit({appDataDir:appData()});
  await audit.call(row({service:'jev',op:'systemone',extra:{}}));
  await expect(audit.call(row({service:'jev',op:'systemone',extra:{tier:'high'}}))).rejects.toThrow();
  expect(audit.read('jev',5)).toHaveLength(1);
});
