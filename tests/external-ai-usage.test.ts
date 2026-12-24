import {afterEach,expect,test} from 'bun:test';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EXTERNAL_AI_SERVICES,type ExternalAiServiceId,type ExternalAiServiceSpec} from '../src/external-ai/protocol';
import {ExternalAiLimiter,ExternalAiUsageStore,localDay,nextUtcMonthStart,utcDay,utcMonth} from '../src/external-ai/usage';
import {ExternalAiKeyring,KeychainHold,type ExternalAiSecrets} from '../src/external-ai/keyring';
import {ensureServiceDir} from '../src/external-ai/fsPrivate';

// Limits and the usage ledger of 외부 AI 서비스 스위치 R1 (T5, T7, 13-10, 비평 2/7/8).
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
const appData=()=>{const d=mkdtempSync(join(tmpdir(),'ext-ai-usage-'));dirs.push(d);return d;};
const tavily=EXTERNAL_AI_SERVICES.tavily;
const KEY='xk_00112233445566aa';

test('local days roll at local midnight while the UTC month rolls at 09:00 KST on the 1st',()=>{
  const kst=(iso:string)=>Date.parse(iso);
  expect(localDay(kst('2026-12-07T23:59:59+09:00'),'Asia/Seoul')).toBe('2026-12-07');
  expect(localDay(kst('2026-12-08T00:00:00+09:00'),'Asia/Seoul')).toBe('2026-12-08');
  expect(utcMonth(kst('2026-12-07T23:59:59+09:00'))).toBe(utcMonth(kst('2026-12-08T00:00:00+09:00')));
  expect(utcMonth(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12');
  expect(utcMonth(Date.parse('2027-01-01T00:00:00Z'))).toBe('2027-01');
  expect(utcDay(Date.parse('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  expect(new Date(nextUtcMonthStart(Date.parse('2026-12-15T12:00:00Z'))).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  expect(localDay(nextUtcMonthStart(Date.parse('2026-12-15T12:00:00Z')),'Asia/Seoul')).toBe('2027-01-01');
});

function limiter(o:{dir?:string;spec?:ExternalAiServiceSpec;timeZone?:()=>string}={}){
  const dir=o.dir??appData();const spec=o.spec??tavily;
  const usage=new ExternalAiUsageStore({appDataDir:dir,spec,timeZone:o.timeZone});
  const specs={...EXTERNAL_AI_SERVICES,[spec.id]:spec} as Record<ExternalAiServiceId,ExternalAiServiceSpec>;
  const l=new ExternalAiLimiter({specs,todayCalls:(service,day)=>service===spec.id?usage.dayCalls(day):0,
    newestDay:service=>service===spec.id?usage.newestDay():null,timeZone:o.timeZone});
  return {l,usage,dir};
}

test('100 a day, 20 a minute (sliding) and 4 at once; an unsent call counts toward neither day nor minute',()=>{
  const {l}=limiter({timeZone:()=>'UTC'});
  let at=Date.parse('2026-12-08T00:00:00Z');
  const held=[1,2,3,4].map(()=>l.reserve('tavily',at));
  expect(held.every(r=>r.ok)).toBe(true);
  expect(l.reserve('tavily',at)).toEqual({ok:false,code:'EXT_AI_BUSY'});
  for(const r of held)if(r.ok)r.ticket.settle(false);
  for(let i=0;i<20;i++){const r=l.reserve('tavily',at+i);expect(r.ok).toBe(true);if(r.ok)r.ticket.settle(true);}
  expect(l.reserve('tavily',at+30_000)).toEqual({ok:false,code:'EXT_AI_RATE'});
  at+=60_001;
  for(let i=20;i<100;i++){at+=4_000;const r=l.reserve('tavily',at);expect(r.ok).toBe(true);if(r.ok)r.ticket.settle(true);}
  expect(l.reserve('tavily',at+60_000)).toEqual({ok:false,code:'EXT_AI_CAP'});
  expect(l.peek('tavily',at)).toEqual({day:100,inFlight:0});
  const next=l.reserve('tavily',Date.parse('2026-12-09T00:00:01Z'));
  expect(next.ok).toBe(true);
});

test('a settle runs once; a time zone that moves the local day backwards keeps the count',()=>{
  let tz='Asia/Seoul';
  const {l}=limiter({timeZone:()=>tz});
  const at=Date.parse('2026-12-08T01:00:00+09:00'); // 12-08 in Seoul, 12-07 in Los Angeles
  for(let i=0;i<5;i++){const r=l.reserve('tavily',at+i*4000);if(r.ok){r.ticket.settle(true);r.ticket.settle(true);}}
  expect(l.peek('tavily',at).day).toBe(5);
  tz='America/Los_Angeles';
  expect(l.peek('tavily',at+30_000).day).toBe(5);
  const r=l.reserve('tavily',at+60_000);if(r.ok)r.ticket.settle(true);
  expect(l.peek('tavily',at+60_000).day).toBe(6);
});

test('the limiter takes the larger of memory and the file; lowering the file mid-run does not lower it',async()=>{
  const {l,usage,dir}=limiter({timeZone:()=>'UTC'});
  const at=Date.parse('2026-12-08T10:00:00Z');
  for(let i=0;i<3;i++){const r=l.reserve('tavily',at+i*4000);if(r.ok){r.ticket.settle(true);await usage.record({keyId:KEY,cost:1,sent:true,source:'mcp',at:at+i*4000});}}
  const f=join(dir,'external-ai','tavily','usage.json');
  const file=JSON.parse(readFileSync(f,'utf8'));
  expect(file.days['2026-12-08']).toEqual({calls:3,cost:3});
  file.days['2026-12-08']={calls:0,cost:0};writeFileSync(f,JSON.stringify(file));
  expect(l.peek('tavily',at+20_000).day).toBe(3);
  file.days['2026-12-08']={calls:50,cost:50};writeFileSync(f,JSON.stringify(file));
  expect(l.peek('tavily',at+20_000).day).toBe(50);
});

test('sub-budgets: a tag stops at its own limits, untagged calls at the service totals, an unknown tag is refused',()=>{
  const spec:ExternalAiServiceSpec={...EXTERNAL_AI_SERVICES.jev,limits:{...EXTERNAL_AI_SERVICES.jev.limits,perDay:6,perMinute:20,concurrent:4,
    budgets:[{tag:'effort',perDay:3,perMinute:2,inFlight:1},{tag:'other',perDay:4,perMinute:20,inFlight:4}]}};
  const {l}=limiter({spec,timeZone:()=>'UTC'});
  let at=Date.parse('2026-12-08T00:00:00Z');
  const a=l.reserve('jev',at,'effort');expect(a.ok).toBe(true);
  expect(l.reserve('jev',at,'effort')).toEqual({ok:false,code:'EXT_AI_BUSY'});
  if(a.ok)a.ticket.settle(true);
  const b=l.reserve('jev',at+1,'effort');if(b.ok)b.ticket.settle(true);
  expect(l.reserve('jev',at+2,'effort')).toEqual({ok:false,code:'EXT_AI_RATE'});
  at+=61_000;
  const c=l.reserve('jev',at,'effort');if(c.ok)c.ticket.settle(true);
  expect(l.reserve('jev',at+61_000,'effort')).toEqual({ok:false,code:'EXT_AI_CAP'});
  for(let i=0;i<3;i++){const r=l.reserve('jev',at+i,'other');expect(r.ok).toBe(true);if(r.ok)r.ticket.settle(true);}
  expect(l.reserve('jev',at+10)).toEqual({ok:false,code:'EXT_AI_CAP'}); // 3 effort + 3 other = the service's 6
  expect(l.reserve('jev',at+10,'other')).toEqual({ok:false,code:'EXT_AI_CAP'});
  expect(l.reserve('jev',at,'unknown')).toEqual({ok:false,code:'EXT_AI_REQUEST_INVALID'});
});

test('the per-key month resets on the UTC 1st, not after 30 days',async()=>{
  let now=Date.parse('2026-12-02T00:00:00Z');
  const usage=new ExternalAiUsageStore({appDataDir:appData(),spec:tavily,now:()=>now,timeZone:'Asia/Seoul'});
  await usage.record({keyId:KEY,cost:1,sent:true,source:'mcp'});
  now=Date.parse('2026-12-31T23:59:59Z');
  await usage.record({keyId:KEY,cost:2,sent:true,source:'mcp'});
  await usage.record({keyId:KEY,cost:5,sent:false,source:'mcp'});
  expect(usage.usedThisMonth(KEY)).toEqual({calls:2,cost:3});
  now=Date.parse('2027-01-01T00:00:00Z');
  expect(usage.usedThisMonth(KEY)).toEqual({calls:0,cost:0});
  await usage.record({keyId:KEY,cost:1,sent:true,source:'mcp'});
  expect(usage.usedThisMonth(KEY)).toEqual({calls:1,cost:1});
  expect(Object.keys(usage.snapshot().keys[KEY]!.months).sort()).toEqual(['2026-12','2027-01']);
});

test('checks are capped at 24 per UTC day',async()=>{
  let now=Date.parse('2026-12-08T14:00:00Z');
  const usage=new ExternalAiUsageStore({appDataDir:appData(),spec:tavily,now:()=>now});
  for(let i=0;i<24;i++)expect(await usage.reserveCheck()).toBe(true);
  expect(await usage.reserveCheck()).toBe(false);
  now=Date.parse('2026-12-09T00:00:00Z');
  expect(await usage.reserveCheck()).toBe(true);
});

test('a damaged usage file is moved aside under the lock and a fresh one starts; old days are pruned to 62',async()=>{
  const dir=appData();const sd=ensureServiceDir(dir,'tavily');const f=join(sd,'usage.json');
  writeFileSync(f,'{"version":1,"days":"oops"}',{mode:0o600});chmodSync(f,0o600);
  let now=Date.parse('2026-01-01T12:00:00Z');
  const usage=new ExternalAiUsageStore({appDataDir:dir,spec:tavily,now:()=>now,timeZone:'UTC'});
  expect(usage.snapshot().days).toEqual({});
  // An unlocked read never renames (2026-12-08 review): it only reports the ledger as untrusted.
  expect(usage.health()).toBe('unreadable');
  expect(existsSync(f+'.damaged')).toBe(false);
  await usage.record({keyId:null,cost:1,sent:true,source:'mcp'});
  expect(usage.damaged()).toBe(true);
  expect(existsSync(f+'.damaged')).toBe(true);
  expect(usage.health()).toBe('unreadable');   // until a key check settles a key
  await usage.markKey(KEY,'ready');
  expect(usage.health()).toBe('ok');
  for(let d=0;d<70;d++){await usage.record({keyId:null,cost:1,sent:true,source:'mcp'});now+=86_400_000;}
  const days=Object.keys(usage.snapshot().days);
  expect(days).toHaveLength(62);
  expect(days.sort()[0]).toBe('2026-01-09');
  expect(statSync(f).mode&0o777).toBe(0o600);
});

test('a key marked exhausted and a reorder of keys.json at the same moment both survive',async()=>{
  const dir=appData();
  const usage=new ExternalAiUsageStore({appDataDir:dir,spec:tavily});
  const store=new Map<string,string>();
  const secrets:ExternalAiSecrets={get:async(s,i)=>store.get(i)??null,set:async(s,i,v)=>{store.set(i,v);},delete:async(s,i)=>{store.delete(i);}};
  const ring=new ExternalAiKeyring({appDataDir:dir,spec:tavily,secrets,hold:new KeychainHold(),states:usage});
  const a=(await ring.add({key:'tvly-FAKE-TEST-KEY-000000000000000000',label:'a',expectedRevision:(await ring.list()).revision})).keyId;
  const b=(await ring.add({key:'tvly-FAKE-TEST-KEY-111111111111111111',label:'b',expectedRevision:(await ring.list()).revision})).keyId;
  const rev=(await ring.list()).revision;
  await Promise.all([usage.markKey(a,'exhausted',Date.parse('2027-01-01T00:00:00Z')),ring.reorder({keyIds:[b,a],expectedRevision:rev}),usage.markKey(b,'ready')]);
  expect((await ring.list()).keys.map(k=>k.keyId)).toEqual([b,a]);
  expect(usage.snapshot().keys[a]).toMatchObject({state:'exhausted',until:Date.parse('2027-01-01T00:00:00Z')});
  expect(usage.snapshot().keys[b]?.state).toBe('ready');
  await usage.forgetKey(a);
  expect(usage.snapshot().keys[a]).toBeUndefined();
});
