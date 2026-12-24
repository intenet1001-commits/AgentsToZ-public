import {afterEach,beforeEach,expect,spyOn,test} from 'bun:test';
import {egressEnvironmentProblem,externalAiSend,type EgressRequest} from '../src/external-ai/egress';

// The one sender for external AI services (외부 AI 서비스 스위치 R1). Fakes only: nothing here reaches the network.
const KEY='tvly-FAKE-TEST-KEY-000000000000000000';
type Call={url:string;init:Record<string,unknown>};
function fakeFetch(answer:(call:Call)=>Promise<Response>|Response){
  const calls:Call[]=[];
  const fetch=(async(url:string,init:Record<string,unknown>)=>{const call={url,init};calls.push(call);return answer(call);}) as unknown as typeof globalThis.fetch;
  return {fetch,calls};
}
const req=(o:Partial<EgressRequest>={}):EgressRequest=>({service:'tavily',host:'api.tavily.com',path:'/search',method:'POST',operation:'search',
  key:KEY,body:JSON.stringify({query:'오늘 날씨'}),signal:new AbortController().signal,deadlineMs:5000,beforeFetch:()=>true,...o});
const ok=()=>new Response(JSON.stringify({results:[]}),{status:200,headers:{'content-type':'application/json'}});
let spies:ReturnType<typeof spyOn>[]=[];
beforeEach(()=>{spies=(['log','warn','error','info','debug'] as const).map(m=>spyOn(console,m));});
afterEach(()=>{for(const s of spies){expect(s).not.toHaveBeenCalled();s.mockRestore();}});

test('Jev uses only a provider Retry-After (seconds or HTTP date) even with an oversized error page',async()=>{
  const later=new Date(Date.now()+120_000).toUTCString();
  for(const value of ['0','90000',later,'not a date',null]){
    const f=fakeFetch(()=>new Response('x'.repeat(9000),{status:429,headers:value===null?{}:{'retry-after':value}}));
    const result=await externalAiSend(req({service:'jev',host:'api.typesafe.ai',path:'/v1/systemone',operation:'systemone',
      key:'jev-fixture-key-used-only-in-tests'}),{fetch:f.fetch,env:{}});
    expect(result).toMatchObject({ok:true,status:429,json:null});
    if(!result.ok)throw Error('unexpected refusal');
    if(value===later){
      expect(result.retryAfterSeconds!).toBeGreaterThan(115);
      expect(result.retryAfterSeconds!).toBeLessThanOrEqual(120);
    }else expect(result.retryAfterSeconds).toBe(value==='0'?0:value==='90000'?90000:null);
  }
});

test('a refused request never reaches fetch',async()=>{
  for(const [r,env,failure] of [
    [req({host:'api.example.com'}),{},'refused-host'],
    [req({host:'http://api.tavily.com'}),{},'refused-host'],
    [req({host:'api.typesafe.ai'}),{},'refused-host'], // Jev's host on a Tavily request
    [req({path:'//evil.example/x'}),{},'refused-host'],
    [req({path:'/search?api_key=1'}),{},'refused-host'],
    [req({path:'http://evil'}),{},'refused-host'],
    [req({operation:'crawl'}),{},'refused-host'],
    [req({body:JSON.stringify({query:`보내 ${KEY}`})}),{},'refused-body'],
    [req({key:'tvly-FAKE-TEST-KEY-999999999999999999',body:JSON.stringify({q:'tvly-abcdefghijklmnopqrst'})}),{},'refused-body'],
    [req({path:`/search/${KEY}`}),{},'refused-body'],
    [req({beforeFetch:()=>false}),{},'gate-closed'],
  ] as const){
    const f=fakeFetch(ok);
    const result=await externalAiSend(r,{fetch:f.fetch,env:env as Record<string,string>});
    expect(result).toMatchObject({ok:false,failure,sent:false});
    expect(f.calls).toHaveLength(0);
  }
});

test('proxy and TLS overrides in the environment refuse the request',async()=>{
  for(const name of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY']){
    for(const n of [name,name.toLowerCase()]){
      expect(egressEnvironmentProblem({[n]:'http://127.0.0.1:8080'})).toBe('proxy');
      const f=fakeFetch(ok);
      expect(await externalAiSend(req(),{fetch:f.fetch,env:{[n]:'http://127.0.0.1:8080'}})).toMatchObject({ok:false,failure:'refused-env',sent:false});
      expect(f.calls).toHaveLength(0);
    }
  }
  for(const env of [{NODE_TLS_REJECT_UNAUTHORIZED:'0'},{NODE_EXTRA_CA_CERTS:'/tmp/ca.pem'},{SSL_CERT_FILE:'/tmp/ca.pem'},{SSL_CERT_DIR:'/tmp'},
    {NODE_USE_SYSTEM_CA:'1'},{NODE_OPTIONS:'--use-openssl-ca'},{NODE_OPTIONS:'--max-old-space-size=100 --use-system-ca'}]){
    expect(egressEnvironmentProblem(env)).toBe('tls');
    const f=fakeFetch(ok);
    expect(await externalAiSend(req(),{fetch:f.fetch,env})).toMatchObject({ok:false,failure:'refused-env',sent:false});
    expect(f.calls).toHaveLength(0);
  }
  expect(egressEnvironmentProblem({NODE_OPTIONS:'--max-old-space-size=100',NO_PROXY:'*',HOME:'/x'})).toBeNull();
});

test('every fetch gets fixed TLS, no redirects, no proxy and the fixed header set',async()=>{
  const f=fakeFetch(ok);
  const result=await externalAiSend(req(),{fetch:f.fetch,env:{}});
  expect(result).toMatchObject({ok:true,status:200,json:{results:[]}});
  const [call]=f.calls;
  expect(call!.url).toBe('https://api.tavily.com/search');
  expect(call!.init.redirect).toBe('error');
  expect(call!.init.tls).toEqual({rejectUnauthorized:true});
  expect('proxy' in call!.init).toBe(false);
  expect(Object.keys(call!.init).sort()).toEqual(['body','headers','method','redirect','signal','tls']);
  expect(call!.init.headers).toEqual({accept:'application/json','content-type':'application/json',authorization:`Bearer ${KEY}`,'user-agent':'AgentsToZ'});
  const get=fakeFetch(ok);
  await externalAiSend(req({method:'GET',path:'/usage',operation:'usage',body:undefined}),{fetch:get.fetch,env:{}});
  expect(get.calls[0]!.init.headers).toEqual({accept:'application/json',authorization:`Bearer ${KEY}`,'user-agent':'AgentsToZ'});
  expect('body' in get.calls[0]!.init).toBe(false);
});

test('a body over the cap is too large; the cap can only be lowered by the caller',async()=>{
  const big=()=>new Response('x'.repeat(65_537),{status:200});
  expect(await externalAiSend(req(),{fetch:fakeFetch(big).fetch,env:{}})).toMatchObject({ok:false,failure:'too-large',sent:true,status:200});
  expect(await externalAiSend(req({maxBytes:1_000_000}),{fetch:fakeFetch(big).fetch,env:{}})).toMatchObject({ok:false,failure:'too-large',sent:true});
  const small=()=>new Response(JSON.stringify({a:'x'.repeat(200)}),{status:200});
  expect(await externalAiSend(req({maxBytes:100}),{fetch:fakeFetch(small).fetch,env:{}})).toMatchObject({ok:false,failure:'too-large'});
  expect(await externalAiSend(req(),{fetch:fakeFetch(()=>new Response('not json',{status:200})).fetch,env:{}})).toMatchObject({ok:false,failure:'invalid-json',sent:true});
});

test('a non-2xx body is read and discarded: nothing planted in it reaches the caller',async()=>{
  const planted='PLANTED-DETAIL-오늘 날씨';
  const f=fakeFetch(()=>new Response(JSON.stringify({detail:[{msg:planted,input:KEY}]}),{status:422,headers:{'retry-after':'7'}}));
  const result=await externalAiSend(req(),{fetch:f.fetch,env:{}});
  expect(result).toMatchObject({ok:true,status:422,json:null,retryAfterSeconds:7});
  const text=JSON.stringify(result);
  expect(text.includes('PLANTED')).toBe(false);expect(text.includes(KEY)).toBe(false);expect(text.toLowerCase().includes('authorization')).toBe(false);
});

test('a thrown error, an abort and a timeout map to fixed failures with no message',async()=>{
  const thrown=await externalAiSend(req(),{fetch:fakeFetch(()=>{throw new Error(`boom ${KEY} /Users/someone`);}).fetch,env:{}});
  expect(thrown).toEqual({ok:false,failure:'network',sent:true,sentBytes:expect.any(Number)});
  const waitAbort=(call:Call)=>new Promise<Response>((_,reject)=>(call.init.signal as AbortSignal).addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));
  const c=new AbortController();
  const pending=externalAiSend(req({signal:c.signal}),{fetch:fakeFetch(waitAbort).fetch,env:{}});
  await Bun.sleep(5);c.abort();
  expect(await pending).toEqual({ok:false,failure:'aborted',sent:true,sentBytes:expect.any(Number)});
  expect(await externalAiSend(req({deadlineMs:20}),{fetch:fakeFetch(waitAbort).fetch,env:{}})).toEqual({ok:false,failure:'timeout',sent:true,sentBytes:expect.any(Number)});
  const already=new AbortController();already.abort();
  const f=fakeFetch(ok);
  expect(await externalAiSend(req({signal:already.signal}),{fetch:f.fetch,env:{}})).toMatchObject({ok:false,failure:'aborted',sent:false});
  expect(f.calls).toHaveLength(0);
});
