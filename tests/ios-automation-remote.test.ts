import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {IosAutomationStatus} from '../src/iosAutomationHost';
import {IOS_REMOTE_KIND,IOS_REMOTE_LIMITS,capIosRemoteSource,IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE,normalizeIosRemoteReply,parseIosRemoteMcpRequest,
  parseIosRemoteRequest,toIosRemoteWire,type IosRemoteReply} from '../src/iosAutomationRemoteProtocol';
import {IosRemoteHost,pngSize,type IosRemoteWdaAnswer} from '../src/iosAutomationRemoteHost';
import {createIosRemoteSender,createIosRemoteSentLedger,iosRemoteMcpResult} from '../src/iosAutomationRemoteSender';
import {iosRemoteManagementWidens,parseIosRemoteManagement,iosRemoteSessionNotice} from '../src/iosAutomationRemoteManagement';
import {createCommunityControlExecutor,COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR} from '../src/agentDialogueControl';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';

const UDID='00008140-001A2B3C4D5E6F70';
const ENDPOINT='11111111-2222-4333-8444-555555555555';
const DEVICE='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ORIGIN={endpointId:ENDPOINT,deviceId:DEVICE,name:'1호'};
const rid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});

/** A PNG header with this size, padded to `bytes` (only IHDR's width and height are read). */
function fakePng(width:number,height:number,bytes=1000):Uint8Array{
  const out=new Uint8Array(Math.max(bytes,33));
  out.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,0x49,0x48,0x44,0x52]);
  const view=new DataView(out.buffer);view.setUint32(16,width);view.setUint32(20,height);
  return out;
}
function status(over:Partial<IosAutomationStatus>={}):IosAutomationStatus{
  return {supported:true,devices:[{udid:UDID,name:'테스트폰',model:'iPhone 17 Pro',deviceType:'iPhone',osVersion:'26.6',connected:true,tunnelAddress:'fdc2:21a:f448::1'}],
    selectedUdid:UDID,builds:[{id:'0123456789abcdef',xctestrun:'/Users/someone/Library/Developer/WDA.xctestrun',port:8107,expiresAt:'2027-01-01T00:00:00Z',team:'T',usable:true,reason:null}],
    selectedBuildId:'0123456789abcdef',folders:['/Users/someone/private'],phase:'running',phaseLabel:'실행 중',external:false,
    wdaUrl:'http://[fdc2:21a:f448::1]:8107',reachable:true,startedAt:null,failure:null,nextStep:'Appium에 이 주소를 넣으세요.',canStart:false,canStop:true,
    appium:{'appium:webDriverAgentUrl':'http://[fdc2:21a:f448::1]:8107'},...over};
}

interface Call{method:string;path:string;body:unknown}
/** The keychain stand-in: one seal key per app-data folder, kept across a reload of the host. */
const keys=new Map<string,Buffer>();
async function fixture(over:{enabled?:boolean;member?:boolean;on?:boolean;allow?:boolean;automation?:Partial<IosAutomationStatus>;
  wda?:(call:Call)=>IosRemoteWdaAnswer|Promise<IosRemoteWdaAnswer>;shrink?:(png:Uint8Array,width:number)=>Uint8Array;dir?:string;
  keyRead?:()=>Promise<Buffer|null>}={}){
  const dir=over.dir??mkdtempSync(join(tmpdir(),'ios-remote-'));if(!over.dir)dirs.push(dir);
  const settingsFile=join(dir,'remote-settings.v2.json'),ledgerFile=join(dir,'remote-ledger.v1.json');
  const keyReads={count:0};
  const switchKey={read:over.keyRead??(async()=>{keyReads.count++;return keys.get(dir)??null;}),
    create:async()=>{const k=Buffer.alloc(32,7);keys.set(dir,k);return k;}};
  const calls:Call[]=[],events:unknown[]=[],lifecycle:string[]=[];
  let clock=1_000_000;const timers:(()=>void)[]=[];
  let auto=status(over.automation);
  const host=new IosRemoteHost({ledgerFile,settingsFile,switchKey,enabled:()=>over.enabled!==false,peerActive:async o=>over.member!==false&&o.deviceId===DEVICE,
    automation:{status:async()=>auto,start:async()=>{lifecycle.push('start');auto=status({phase:'awaiting-passcode',phaseLabel:'승인 대기',wdaUrl:null});return auto;},
      stop:async()=>{lifecycle.push('stop');auto=status({phase:'idle',wdaUrl:null});return auto;}},
    wda:{request:async(_url,method,path,body)=>{const call={method,path,body};calls.push(call);
        if(over.wda)return over.wda(call);
        if(path==='/session')return {status:200,body:{sessionId:'S1',value:{sessionId:'S1'}}};
        if(path==='/screenshot')return {status:200,body:{value:Buffer.from(fakePng(1206,2622,400_000)).toString('base64')}};
        if(path.endsWith('/window/size'))return {status:200,body:{value:{width:402,height:874}}};
        if(path.startsWith('/source'))return {status:200,body:{value:'<XCUIElementTypeApplication name="설정"/>'}};
        return {status:200,body:{value:null}};},
      shrinkPng:async(png,width)=>over.shrink?over.shrink(png,width):fakePng(width,Math.round(width*2622/1206),40_000)},
    onSession:event=>events.push(event),now:()=>clock,setTimer:fn=>{timers.push(fn);return timers.length;},clearTimer:()=>{}});
  if(over.on!==false&&!over.dir){await host.setEnabled(true);if(over.allow!==false)await host.allow({deviceId:DEVICE,name:'1호'},true);}
  return {host,calls,events,lifecycle,dir,settingsFile,ledgerFile,tick:(ms:number)=>{clock+=ms;},now:()=>clock,timers,keyReads,
    setAutomation:(s:Partial<IosAutomationStatus>)=>{auto=status(s);}};
}
const sentLedger=()=>{const d=mkdtempSync(join(tmpdir(),'ios-remote-sent-'));dirs.push(d);return createIosRemoteSentLedger(join(d,'remote-sent.v1.json'));};
const wire=(f:{now:()=>number},input:Record<string,unknown>)=>toIosRemoteWire(parseIosRemoteMcpRequest({deviceEndpointId:ENDPOINT,...input}),f.now()) as unknown as Record<string,unknown>;

describe('wire contract', () => {
  test('closed request shape: unknown fields, bad numbers, control characters and bad bundle ids are refused', () => {
    const ok=parseIosRemoteRequest({kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1).toUpperCase(),sentAt:1,action:{type:'tap',x:10.04,y:20}});
    expect(ok).toEqual({kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'tap',x:10,y:20}});
    const bad=[
      {kind:IOS_REMOTE_KIND,v:1,op:'status',extra:1},
      {kind:IOS_REMOTE_KIND,v:2,op:'status'},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',sentAt:1,action:{type:'home'}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),action:{type:'home'}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'tap',x:-1,y:2}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'tap',x:1,y:2,url:'http://x'}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'type',text:'a\nb'}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'type',text:'x'.repeat(201)}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'launch',bundleId:'com.x;rm'}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'swipe',x:1,y:1,toX:2,toY:2,durationMs:9000}},
      {kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'shell'}},
    ];
    for(const value of bad)expect(()=>parseIosRemoteRequest(value)).toThrow();
    expect(parseIosRemoteRequest({kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(1),sentAt:1,action:{type:'type',text:'한글 입력 OK'}}).action).toEqual({type:'type',text:'한글 입력 OK'});
  });

  test('MCP arguments map to one wire row; actions without deviceEndpointId stay on this Mac’s Appium path', () => {
    const action=agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'swipe',deviceEndpointId:ENDPOINT,requestId:rid(2),x:1,y:2,toX:3,toY:4},'controller-id') as any;
    expect(action.action).toBe('ios-automation-remote');
    expect(toIosRemoteWire(action.iosRemote,5)).toEqual({kind:IOS_REMOTE_KIND,v:1,op:'act',requestId:rid(2),sentAt:5,action:{type:'swipe',x:1,y:2,toX:3,toY:4,durationMs:400}});
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'tap',x:1,y:2,requestId:rid(2)},'controller-id')).toThrow('deviceEndpointId');
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'tap',deviceEndpointId:ENDPOINT,x:1,y:2},'controller-id')).toThrow();
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'status',deviceEndpointId:ENDPOINT,text:'x'},'controller-id')).toThrow();
    expect(agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'status'},'controller-id')).toEqual({action:'ios-automation',controllerPortId:'controller-id',iosAutomation:{operation:'status'}});
    const parsed=parseAgentsToZUseActionRequest({action:'ios-automation-remote',controllerPortId:'controller-id',iosRemote:{operation:'home',deviceEndpointId:ENDPOINT,requestId:rid(3)}});
    expect(parsed.iosRemote).toEqual({operation:'home',deviceEndpointId:ENDPOINT,requestId:rid(3)});
    expect(()=>parseAgentsToZUseActionRequest({action:'ios-automation-remote',controllerPortId:'controller-id',iosRemote:{operation:'home',deviceEndpointId:ENDPOINT}})).toThrow();
  });

  test('the sender’s reply parser bounds everything and treats a mismatched request as unknown', () => {
    expect(()=>normalizeIosRemoteReply({v:1,outcome:'done',requestId:rid(9)},rid(8))).toThrow();
    expect(()=>normalizeIosRemoteReply({v:1,outcome:'maybe'})).toThrow();
    const reply=normalizeIosRemoteReply({v:1,outcome:'done',code:'lower',message:'x'.repeat(900),screenshot:{mimeType:'image/png',data:'!!',width:1}});
    expect(reply.code).toBeUndefined();expect(reply.message!.length).toBe(400);expect(reply.screenshot).toBeUndefined();
  });
});

describe('receiving Mac', () => {
  test('gates: installed sidecar, community member, the person’s switch (off by default)', async () => {
    await expect((await fixture({enabled:false})).host.receive({},ORIGIN)).rejects.toThrow(IOS_REMOTE_RECEIVER_UNSUPPORTED_SENTENCE);
    const stranger=await fixture({member:false});
    expect((await stranger.host.receive(wire(stranger,{operation:'status'}),ORIGIN)).code).toBe('IOS_REMOTE_PERMISSION');
    const off=await fixture({on:false});
    expect((await off.host.settings()).enabled).toBe(false);expect(off.keyReads.count).toBe(0);
    const st=await off.host.receive(wire(off,{operation:'status'}),ORIGIN);
    expect(st).toEqual({v:1,outcome:'done',enabled:false,code:'IOS_REMOTE_OFF',message:expect.any(String)});
    const tap=await off.host.receive(wire(off,{operation:'tap',requestId:rid(1),x:1,y:1}),ORIGIN);
    expect(tap.outcome).toBe('refused');expect(tap.code).toBe('IOS_REMOTE_OFF');expect(off.calls).toHaveLength(0);
    // Not recorded: once the person switches it on, the same requestId runs.
    await off.host.setEnabled(true);await off.host.allow({deviceId:DEVICE,name:'1호'},true);
    expect((await off.host.receive(wire(off,{operation:'tap',requestId:rid(1),x:1,y:1}),ORIGIN)).outcome).toBe('done');
    expect(statSync(off.settingsFile).mode&0o777).toBe(0o600);
  });

  test('status shows no WDA address, tunnel or path; human-only steps are said as personAction', async () => {
    const f=await fixture({automation:{phase:'awaiting-passcode',phaseLabel:'승인 대기',wdaUrl:null}});
    const reply=await f.host.receive(wire(f,{operation:'status'}),ORIGIN);
    const text=JSON.stringify(reply);
    expect(text).not.toContain('fdc2');expect(text).not.toContain('/Users/');expect(text).not.toContain('8107');
    expect(reply.automation?.phase).toBe('awaiting-passcode');expect(reply.automation?.ready).toBe(false);
    expect(reply.personAction).toContain('Enable UI Automation');
    const tap=await f.host.receive(wire(f,{operation:'tap',requestId:rid(4),x:5,y:5}),ORIGIN);
    expect(tap.outcome).toBe('refused');expect(tap.code).toBe('IOS_REMOTE_NOT_READY');expect(tap.personAction).toContain('암호');
    expect(f.calls).toHaveLength(0);
  });

  test('a tap runs once: a repeat answers the record, a different body under the same id is refused', async () => {
    const f=await fixture();
    const first=await f.host.receive(wire(f,{operation:'tap',requestId:rid(5),x:100,y:200}),ORIGIN);
    expect(first).toEqual({v:1,outcome:'done',requestId:rid(5)});
    expect(f.calls.map(c=>c.path)).toEqual(['/session','/session/S1/actions']);
    expect((f.calls[1]!.body as any).actions[0].actions[0]).toEqual({type:'pointerMove',duration:0,x:100,y:200});
    const again=await f.host.receive(wire(f,{operation:'tap',requestId:rid(5),x:100,y:200}),ORIGIN);
    expect(again.outcome).toBe('done');expect(again.settles).toEqual({op:'act',action:'tap'});
    expect(f.calls).toHaveLength(2);
    const other=await f.host.receive(wire(f,{operation:'tap',requestId:rid(5),x:1,y:1}),ORIGIN);
    expect(other.code).toBe('IOS_REMOTE_REUSED');expect(f.calls).toHaveLength(2);
    // Another sender's same id is its own row.
    expect((await f.host.receive(wire(f,{operation:'receipt',requestId:rid(5)}),{...ORIGIN,deviceId:DEVICE})).outcome).toBe('done');
    expect(statSync(f.ledgerFile).mode&0o777).toBe(0o600);
  });

  test('a late tap is never started; the clock is the receiver’s', async () => {
    const f=await fixture();
    const row=wire(f,{operation:'tap',requestId:rid(6),x:1,y:1});
    f.tick(IOS_REMOTE_LIMITS.staleAfterMs+1);
    expect((await f.host.receive(row,ORIGIN)).code).toBe('IOS_REMOTE_STALE');
    const future={...wire(f,{operation:'home',requestId:rid(7)}),sentAt:f.now()+60_000};
    expect((await f.host.receive(future,ORIGIN)).code).toBe('IOS_REMOTE_CLOCK');
    expect(f.calls).toHaveLength(0);
  });

  test('every WDA action uses its fixed route; an invalid session opens one new session and retries once', async () => {
    let sessions=0,expired=true;
    const f=await fixture({wda:call=>{
      if(call.path==='/session'){sessions++;return {status:200,body:{sessionId:`S${sessions}`}};}
      if(call.path.startsWith('/session/S1/')&&expired){expired=false;return {status:404,body:{value:{error:'invalid session id',message:'gone'}}};}
      return {status:200,body:{value:null}};
    }});
    expect((await f.host.receive(wire(f,{operation:'type',requestId:rid(10),text:'안녕'}),ORIGIN)).outcome).toBe('done');
    expect((await f.host.receive(wire(f,{operation:'launch',requestId:rid(11),bundleId:'com.apple.Preferences'}),ORIGIN)).outcome).toBe('done');
    expect((await f.host.receive(wire(f,{operation:'home',requestId:rid(12)}),ORIGIN)).outcome).toBe('done');
    expect((await f.host.receive(wire(f,{operation:'swipe',requestId:rid(13),x:200,y:700,toX:200,toY:100,durationMs:300}),ORIGIN)).outcome).toBe('done');
    expect(f.calls.map(c=>`${c.method} ${c.path}`)).toEqual(['POST /session','POST /session/S1/wda/keys','POST /session','POST /session/S2/wda/keys',
      'POST /session/S2/wda/apps/launch','POST /wda/homescreen','POST /session/S2/actions']);
    expect(f.calls[3]!.body).toEqual({value:['안녕']});
    expect(f.calls[4]!.body).toEqual({bundleId:'com.apple.Preferences'});
  });

  test('WDA refusing is a known failure; no answer from WDA on a tap is unknown, on a read it is a failure', async () => {
    const refusing=await fixture({wda:call=>call.path==='/session'?{status:200,body:{sessionId:'S1'}}:{status:500,body:{value:{error:'unknown error',message:'no such element'}}}});
    const r=await refusing.host.receive(wire(refusing,{operation:'tap',requestId:rid(20),x:1,y:1}),ORIGIN);
    expect(r.outcome).toBe('failed');expect(r.code).toBe('IOS_REMOTE_WDA_ERROR');expect(r.message).toContain('no such element');
    const silent=await fixture({wda:call=>{if(call.path==='/session')return {status:200,body:{sessionId:'S1'}};throw new Error('timeout');}});
    const tap=await silent.host.receive(wire(silent,{operation:'tap',requestId:rid(21),x:1,y:1}),ORIGIN);
    expect(tap.outcome).toBe('unknown');
    const shot=await silent.host.receive(wire(silent,{operation:'screenshot',requestId:rid(22)}),ORIGIN);
    expect(shot.outcome).toBe('failed');
    // The ledger keeps the unknown: a receipt says the same, nothing runs again.
    const calls=silent.calls.length;
    expect((await silent.host.receive(wire(silent,{operation:'receipt',requestId:rid(21)}),ORIGIN)).outcome).toBe('unknown');
    expect((await silent.host.receive(wire(silent,{operation:'tap',requestId:rid(21),x:1,y:1}),ORIGIN)).outcome).toBe('unknown');
    expect(silent.calls.length).toBe(calls);
  });

  test('screenshot is scaled to the point width (a pixel is a point), halved when still too big, refused past that', async () => {
    const widths:number[]=[];
    const f=await fixture({shrink:(_png,width)=>{widths.push(width);return fakePng(width,Math.round(width*874/402),width===402?200_000:30_000);}});
    const reply=await f.host.receive(wire(f,{operation:'screenshot',requestId:rid(30)}),ORIGIN);
    expect(widths).toEqual([402,201]);
    expect(reply.screenshot).toMatchObject({mimeType:'image/png',width:201,pointWidth:402,pointHeight:874,pointsPerPixel:2});
    expect(Buffer.from(reply.screenshot!.data,'base64').length).toBe(30_000);
    // The ledger keeps no image; a receipt says so.
    expect(readFileSync(f.ledgerFile,'utf8')).not.toContain(reply.screenshot!.data.slice(0,40));
    const receipt=await f.host.receive(wire(f,{operation:'receipt',requestId:rid(30)}),ORIGIN);
    expect(receipt.outcome).toBe('done');expect(receipt.screenshot).toBeUndefined();
    const huge=await fixture({shrink:(_p,w)=>fakePng(w,w*2,IOS_REMOTE_LIMITS.screenshotMaxBytes+1)});
    const refused=await huge.host.receive(wire(huge,{operation:'screenshot',requestId:rid(31)}),ORIGIN);
    expect(refused.outcome).toBe('failed');expect(refused.code).toBe('IOS_REMOTE_SCREENSHOT_TOO_LARGE');
    expect(pngSize(fakePng(3,4))).toEqual({width:3,height:4});expect(pngSize(new Uint8Array(30))).toBeNull();
  });

  test('accessibility source is capped and marked truncated', async () => {
    // Korean labels (3 UTF-8 bytes each) and quotes (escaped to 2 bytes in JSON): a character cap would let this grow past the reply cap.
    const f=await fixture({wda:call=>({status:200,body:{value:'<a name="'+'설정"'.repeat(60_000)+'</a>'}})});
    const reply=await f.host.receive(wire(f,{operation:'source',requestId:rid(32)}),ORIGIN);
    const bytes=Buffer.byteLength(JSON.stringify(reply.source!.text),'utf8');
    expect(bytes).toBeLessThanOrEqual(IOS_REMOTE_LIMITS.sourceMaxJsonBytes);expect(bytes).toBeGreaterThan(IOS_REMOTE_LIMITS.sourceMaxJsonBytes-8);
    expect(reply.source?.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(reply),'utf8')).toBeLessThan(250_000*0.5);
    expect(capIosRemoteSource('😀'.repeat(60_000)).text.endsWith('\uD83D')).toBe(false);
    expect(capIosRemoteSource('<a/>')).toEqual({text:'<a/>',truncated:false});
    expect(f.calls[0]!.path).toBe('/source?format=xml');
  });

  test('rate limits refuse without recording; the same id passes once the minute has passed', async () => {
    const f=await fixture();
    for(let i=0;i<IOS_REMOTE_LIMITS.screenshotsPerMinute;i++)
      expect((await f.host.receive(wire(f,{operation:'screenshot',requestId:rid(100+i)}),ORIGIN)).outcome).toBe('done');
    const over=wire(f,{operation:'screenshot',requestId:rid(199)});
    expect((await f.host.receive(over,ORIGIN)).code).toBe('IOS_REMOTE_RATE_LIMITED');
    f.tick(61_000);
    expect((await f.host.receive(wire(f,{operation:'screenshot',requestId:rid(199)}),ORIGIN)).outcome).toBe('done');
  });

  test('a start that outlives the answer window answers running, then its receipt; start never presses anything on the phone', async () => {
    const f=await fixture({automation:{phase:'idle',wdaUrl:null}});
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const slowStart=f.host['deps'].automation.start;
    f.host['deps'].automation.start=async input=>{await gate;return slowStart(input);};
    const pending=f.host.receive(wire(f,{operation:'start',requestId:rid(40),udid:UDID}),ORIGIN);
    await new Promise(r=>setTimeout(r,5));
    f.timers.at(-1)!();
    const first=await pending;
    expect(first.outcome).toBe('running');
    release();await new Promise(r=>setTimeout(r,5));
    const receipt=await f.host.receive(wire(f,{operation:'receipt',requestId:rid(40)}),ORIGIN);
    expect(receipt.outcome).toBe('done');expect(receipt.automation?.phase).toBe('awaiting-passcode');expect(receipt.personAction).toContain('Enable UI Automation');
    expect(f.lifecycle).toEqual(['start']);
  });

  test('a row still running when the sidecar stopped becomes unknown and is never run again', async () => {
    const f=await fixture();
    writeFileSync(f.ledgerFile,JSON.stringify({version:1,rows:[{key:'k',sender:DEVICE,requestId:rid(50),digest:'d',op:'act',action:'tap',state:'running',
      reply:{v:1,outcome:'running',requestId:rid(50)},createdAt:f.now(),updatedAt:f.now()}]}));
    const reloaded=await fixture({dir:f.dir});
    // The stored key is not this sender's hash; read the row through the loader and check the rewrite.
    expect((reloaded.host as any).ledger.rows[0].reply.outcome).toBe('unknown');
    expect(JSON.parse(readFileSync(f.ledgerFile,'utf8')).rows[0].state).toBe('settled');
    expect((await f.host.receive(wire(f,{operation:'receipt',requestId:rid(51)}),ORIGIN)).outcome).toBe('not-found');
  });

  test('the indicator shows who drives; 「멈추기」 turns the switch off, ends the session and refuses what follows', async () => {
    const f=await fixture();
    expect(await f.host.indicator()).toMatchObject({enabled:true,active:false,session:null});
    await f.host.receive(wire(f,{operation:'home',requestId:rid(60)}),ORIGIN);
    await f.host.receive(wire(f,{operation:'tap',requestId:rid(61),x:1,y:1}),ORIGIN);
    expect(await f.host.indicator()).toMatchObject({enabled:true,active:true,session:{deviceName:'1호',actions:2,lastAction:'tap'}});
    expect(f.events).toEqual([{type:'started',deviceName:'1호',actions:0}]);
    await f.host.ownerStop();
    expect(f.events.at(-1)).toEqual({type:'ended',deviceName:'1호',actions:2,reason:'owner-stop'});
    expect(await f.host.indicator()).toMatchObject({enabled:false,active:false,session:null});
    expect((await f.host.receive(wire(f,{operation:'tap',requestId:rid(62),x:1,y:1}),ORIGIN)).code).toBe('IOS_REMOTE_OFF');
    f.tick(IOS_REMOTE_LIMITS.activeWindowMs);
  });

  test('review 1: the switch is sealed — a rewritten file, a missing key or an old unsealed file reads as off', async () => {
    const f=await fixture();
    expect((await f.host.settings()).enabled).toBe(true);
    const sealed=JSON.parse(readFileSync(f.settingsFile,'utf8'));
    expect(sealed).toMatchObject({version:2,enabled:true,allowed:[{deviceId:DEVICE,name:'1호'}]});expect(sealed.mac).toMatch(/^[0-9a-f]{64}$/);
    // Another local process adds itself to the allowed list: the seal no longer matches.
    writeFileSync(f.settingsFile,JSON.stringify({...sealed,allowed:[...sealed.allowed,{deviceId:'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee',name:'x'}]}));
    expect(await f.host.settings()).toMatchObject({enabled:false,integrity:'tampered'});
    expect((await f.host.receive(wire(f,{operation:'tap',requestId:rid(80),x:1,y:1}),ORIGIN)).code).toBe('IOS_REMOTE_OFF');
    // A file that only says "on" (the first version, or a forgery without the key).
    writeFileSync(f.settingsFile,JSON.stringify({version:1,enabled:true,changedAt:1}));
    expect((await f.host.settings()).enabled).toBe(false);
    writeFileSync(f.settingsFile,JSON.stringify({...sealed,mac:'0'.repeat(64)}));
    expect((await f.host.settings()).enabled).toBe(false);
    // Sealed with the right key but the keychain cannot be read now: off, not on.
    const noKey=await fixture({dir:f.dir,keyRead:async()=>{throw new Error('locked');}});
    writeFileSync(f.settingsFile,JSON.stringify(sealed));
    expect(await noKey.host.settings()).toMatchObject({enabled:false,integrity:'unavailable'});
    expect(calledWda(f)).toBe(0);
  });

  test('review 1: only the app widens — switching on and allowing a Mac need the capability; stop and status do not', () => {
    expect(iosRemoteManagementWidens({operation:'set',enabled:true})).toBe(true);
    expect(iosRemoteManagementWidens({operation:'allow',deviceId:DEVICE,name:'1호',allowed:true})).toBe(true);
    expect(iosRemoteManagementWidens({operation:'set',enabled:false})).toBe(false);
    expect(iosRemoteManagementWidens({operation:'allow',deviceId:DEVICE,name:'1호',allowed:false})).toBe(false);
    expect(iosRemoteManagementWidens({operation:'stop'})).toBe(false);
    expect(iosRemoteManagementWidens({operation:'status'})).toBe(false);
    const api=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    const route=api.slice(api.indexOf('if (pathname === IOS_REMOTE_MANAGEMENT_PATH) {'),api.indexOf('if (pathname === CROSS_DEVICE_APPROVER_PATHS.review ||'));
    // Checked in every build, not only the bundled sidecar (a dev server passes the Origin check alone).
    expect(route).toContain('iosRemoteManagementWidens(command) && (!receives || !hasRemoteControlManagementCapability(req))');
  });

  test('review 2: 「멈추기」 refuses queued work without running it', async () => {
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const f=await fixture({wda:async call=>{if(call.path==='/wda/homescreen')await gate;return call.path==='/session'?{status:200,body:{sessionId:'S1'}}:{status:200,body:{value:null}};}});
    const first=f.host.receive(wire(f,{operation:'home',requestId:rid(90)}),ORIGIN);
    const queued=f.host.receive(wire(f,{operation:'tap',requestId:rid(91),x:1,y:1}),ORIGIN);
    await new Promise(r=>setTimeout(r,5));
    await f.host.ownerStop();
    release();
    expect((await first).outcome).toBe('done');
    const second=await queued;
    expect(second).toMatchObject({outcome:'refused',code:'IOS_REMOTE_STOPPED'});
    expect(f.calls.map(c=>c.path)).toEqual(['/wda/homescreen']);
    // Recorded as not run: a resend answers the same refusal and still runs nothing.
    await f.host.setEnabled(true);
    expect((await f.host.receive(wire(f,{operation:'tap',requestId:rid(91),x:1,y:1}),ORIGIN)).outcome).toBe('refused');
    expect(f.calls.map(c=>c.path)).toEqual(['/wda/homescreen']);
  });

  test('review 3: rows leave by age only; a full hour and an unreadable ledger refuse new work and keep the file', async () => {
    const f=await fixture();
    const now=f.now();
    const rows=Array.from({length:IOS_REMOTE_LIMITS.ledgerMax},(_,i)=>({key:`k${i}`,sender:'x',requestId:rid(5000+i),digest:'d',op:'act',action:'home',state:'settled',
      reply:{v:1,outcome:'done',requestId:rid(5000+i)},createdAt:now,updatedAt:now}));
    writeFileSync(f.ledgerFile,JSON.stringify({version:1,rows}));
    const full=await fixture({dir:f.dir});
    const refused=await full.host.receive(wire(full,{operation:'home',requestId:rid(95)}),ORIGIN);
    expect(refused).toMatchObject({outcome:'refused',code:'IOS_REMOTE_BUSY'});
    expect(JSON.parse(readFileSync(f.ledgerFile,'utf8')).rows).toHaveLength(IOS_REMOTE_LIMITS.ledgerMax);
    // An hour later the old rows go and work is taken again.
    full.tick(IOS_REMOTE_LIMITS.ledgerRetentionMs);
    expect((await full.host.receive(wire(full,{operation:'home',requestId:rid(95)}),ORIGIN)).outcome).toBe('done');
    expect(JSON.parse(readFileSync(f.ledgerFile,'utf8')).rows).toHaveLength(1);
    // Unreadable: refused, and the file is left as it was for a person to look at.
    writeFileSync(f.ledgerFile,'{"version":1,"rows":[');
    const broken=await fixture({dir:f.dir});
    expect((await broken.host.receive(wire(broken,{operation:'home',requestId:rid(96)}),ORIGIN)).code).toBe('IOS_REMOTE_LEDGER');
    expect((await broken.host.receive(wire(broken,{operation:'receipt',requestId:rid(95)}),ORIGIN)).code).toBe('IOS_REMOTE_LEDGER');
    expect(readFileSync(f.ledgerFile,'utf8')).toBe('{"version":1,"rows":[');
  });

  test('review 4: freshness is checked again when queued work reaches the front of the lane', async () => {
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const f=await fixture({wda:async call=>{if(call.path==='/wda/homescreen')await gate;return call.path==='/session'?{status:200,body:{sessionId:'S1'}}:{status:200,body:{value:null}};}});
    const first=f.host.receive(wire(f,{operation:'home',requestId:rid(97)}),ORIGIN);
    const queued=f.host.receive(wire(f,{operation:'tap',requestId:rid(98),x:1,y:1}),ORIGIN);
    await new Promise(r=>setTimeout(r,5));
    f.tick(IOS_REMOTE_LIMITS.staleAfterMs+1);
    release();
    await first;
    expect(await queued).toMatchObject({outcome:'refused',code:'IOS_REMOTE_STALE'});
    expect(f.calls.map(c=>c.path)).toEqual(['/wda/homescreen']);
  });

  test('review 5: a community member this person has not allowed is refused and listed to allow', async () => {
    const f=await fixture({allow:false});
    const st=await f.host.receive(wire(f,{operation:'status'}),ORIGIN);
    expect(st).toMatchObject({outcome:'refused',code:'IOS_REMOTE_PERMISSION'});expect(st.message).toContain('허용');
    expect((await f.host.receive(wire(f,{operation:'tap',requestId:rid(99),x:1,y:1}),ORIGIN)).code).toBe('IOS_REMOTE_PERMISSION');
    expect((await f.host.indicator()).askers).toEqual([{deviceId:DEVICE,name:'1호',at:f.now()}]);
    await f.host.allow({deviceId:DEVICE,name:'1호'},true);
    expect((await f.host.indicator()).askers).toEqual([]);
    expect((await f.host.receive(wire(f,{operation:'tap',requestId:rid(99),x:1,y:1}),ORIGIN)).outcome).toBe('done');
    // Removing the Mac takes effect at once.
    await f.host.allow({deviceId:DEVICE,name:'1호'},false);
    expect((await f.host.receive(wire(f,{operation:'home',requestId:rid(100)}),ORIGIN)).code).toBe('IOS_REMOTE_PERMISSION');
  });

  test('review 6: status and receipt are rate limited; membership is checked once per window', async () => {
    let checks=0;
    const f=await fixture();
    const peer=f.host['deps'].peerActive;f.host['deps'].peerActive=async o=>{checks++;return peer(o);};
    for(let i=0;i<IOS_REMOTE_LIMITS.readsPerMinute;i++)expect((await f.host.receive(wire(f,{operation:'status'}),ORIGIN)).outcome).toBe('done');
    expect((await f.host.receive(wire(f,{operation:'receipt',requestId:rid(1)}),ORIGIN)).code).toBe('IOS_REMOTE_RATE_LIMITED');
    expect(checks).toBe(1);
    f.tick(IOS_REMOTE_LIMITS.membershipCacheMs);
    f.tick(60_000);
    expect((await f.host.receive(wire(f,{operation:'status'}),ORIGIN)).outcome).toBe('done');
    expect(checks).toBe(2);
    // A failed membership check is not cached.
    f.host['deps'].peerActive=async()=>{checks++;return false;};
    f.tick(IOS_REMOTE_LIMITS.membershipCacheMs);
    expect((await f.host.receive(wire(f,{operation:'status'}),ORIGIN)).code).toBe('IOS_REMOTE_PERMISSION');
    expect((await f.host.receive(wire(f,{operation:'status'}),ORIGIN)).code).toBe('IOS_REMOTE_PERMISSION');
    expect(checks).toBe(4);
  });
});
const calledWda=(f:{calls:unknown[]})=>f.calls.length;

describe('asking Mac (fake transport)', () => {
  const executorCall=(host:IosRemoteHost|null)=>{
    const run=createCommunityControlExecutor({terminal:async()=>({}),workspace:async()=>({}),projects:async()=>({projects:[],opsTargetId:null,deviceName:'3호'}),
      ...(host?{iosRemote:(request:Record<string,unknown>,from:{endpointId?:string;deviceId:string;name:string})=>host.receive(request,{endpointId:from.endpointId!,deviceId:from.deviceId,name:from.name})}:{})});
    return async(_endpoint:string,request:Record<string,unknown>)=>{
      try{return {ok:true,body:await run(request,{deviceId:DEVICE,name:'1호',endpointId:ENDPOINT},'cid')};}
      catch(error){return {ok:false,error:(error as Error).message};}
    };
  };
  const devices=async()=>({inside:true,devices:[{endpointId:ENDPOINT,deviceId:'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee',displayName:'3호',platform:'darwin'}]});

  test('end to end through the community executor', async () => {
    const f=await fixture();
    const sender=createIosRemoteSender({sent:sentLedger(),devices,call:executorCall(f.host),now:f.now});
    const shot=await sender.request(parseIosRemoteMcpRequest({operation:'screenshot',deviceEndpointId:ENDPOINT,requestId:rid(70)}));
    expect(shot.delivery).toBe('answered');expect(shot.outcome).toBe('done');expect(shot.device).toEqual({endpointId:ENDPOINT,displayName:'3호'});
    const mcp=iosRemoteMcpResult({success:true,remote:shot});
    expect(mcp.content[1]).toEqual({type:'image',data:shot.screenshot!.data,mimeType:'image/png'});
    expect(JSON.stringify(mcp.structuredContent)).not.toContain(shot.screenshot!.data.slice(0,40));
    const st=await sender.request(parseIosRemoteMcpRequest({operation:'status',deviceEndpointId:ENDPOINT}));
    expect(st.automation?.ready).toBe(true);
  });

  test('an older Mac, a Mac that cannot receive and a switched-off one are answered refusals; nothing ran', async () => {
    const old=async(_e:string,_r:Record<string,unknown>)=>({ok:false,error:COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR});
    const input=parseIosRemoteMcpRequest({operation:'tap',deviceEndpointId:ENDPOINT,requestId:rid(71),x:1,y:1});
    const a=await createIosRemoteSender({sent:sentLedger(),devices,call:old}).request(input);
    expect(a).toMatchObject({outcome:'refused',delivery:'answered',code:'IOS_REMOTE_UNSUPPORTED'});
    const b=await createIosRemoteSender({sent:sentLedger(),devices,call:executorCall(null)}).request(input);
    expect(b).toMatchObject({outcome:'refused',delivery:'answered',code:'IOS_REMOTE_UNSUPPORTED'});
    const off=await fixture({on:false});
    const c=await createIosRemoteSender({sent:sentLedger(),devices,call:executorCall(off.host),now:off.now}).request(input);
    expect(c).toMatchObject({outcome:'refused',delivery:'answered',code:'IOS_REMOTE_OFF'});
  });

  test('no answer is unknown with receipt guidance; a refusal before sending is not-sent; nothing is retried', async () => {
    let calls=0;
    const timeout=async()=>{calls++;throw Object.assign(new Error('응답 시간이 지났습니다.'),{code:'AGENT_DIALOGUE_CONTROL_TIMEOUT'});};
    const input=parseIosRemoteMcpRequest({operation:'tap',deviceEndpointId:ENDPOINT,requestId:rid(72),x:1,y:1});
    const r=await createIosRemoteSender({sent:sentLedger(),devices,call:timeout}).request(input);
    expect(r).toMatchObject({outcome:'unknown',delivery:'unknown',requestId:rid(72)});expect(r.message).toContain('receipt');expect(calls).toBe(1);
    const read=await createIosRemoteSender({sent:sentLedger(),devices,call:timeout}).request(parseIosRemoteMcpRequest({operation:'screenshot',deviceEndpointId:ENDPOINT,requestId:rid(73)}));
    expect(read.message).toContain('바뀌지 않았습니다');
    const notSent=async()=>{throw Object.assign(new Error('커뮤니티 밖'),{code:'AGENT_DIALOGUE_CONTROL_NOT_IN_COMMUNITY'});};
    expect(await createIosRemoteSender({sent:sentLedger(),devices,call:notSent}).request(input)).toMatchObject({outcome:'refused',delivery:'not-sent'});
    const absent=await createIosRemoteSender({sent:sentLedger(),devices:async()=>({inside:true,devices:[]}),call:timeout}).request(input);
    expect(absent).toMatchObject({delivery:'not-sent',code:'IOS_REMOTE_TARGET'});expect(calls).toBe(2);
    const windows=await createIosRemoteSender({sent:sentLedger(),devices:async()=>({inside:true,devices:[{endpointId:ENDPOINT,deviceId:DEVICE,displayName:'2호',platform:'win32'}]}),call:timeout}).request(input);
    expect(windows).toMatchObject({delivery:'not-sent',code:'IOS_REMOTE_UNSUPPORTED'});expect(calls).toBe(2);
  });

  test('review 3: a resend keeps the first sentAt (persisted), so a late resend fails freshness on the receiver', async () => {
    const d=mkdtempSync(join(tmpdir(),'ios-remote-sent-'));dirs.push(d);
    const file=join(d,'remote-sent.v1.json');
    const sentAts:number[]=[];let clock=5_000_000;
    const call=async(_e:string,request:Record<string,unknown>)=>{sentAts.push(request.sentAt as number);throw new Error('timeout');};
    const input=parseIosRemoteMcpRequest({operation:'tap',deviceEndpointId:ENDPOINT,requestId:rid(120),x:1,y:1});
    await createIosRemoteSender({devices,call,sent:createIosRemoteSentLedger(file),now:()=>clock}).request(input);
    clock+=60_000;
    // A new sender (the sidecar restarted) reads the same record.
    await createIosRemoteSender({devices,call,sent:createIosRemoteSentLedger(file),now:()=>clock}).request(input);
    expect(sentAts).toEqual([5_000_000,5_000_000]);
    expect(statSync(file).mode&0o777).toBe(0o600);
    // The receiver refuses that resend as stale (unrecorded there, so nothing ran).
    const f=await fixture();
    const late={...wire(f,{operation:'tap',requestId:rid(121),x:1,y:1}),sentAt:f.now()-60_000};
    expect((await f.host.receive(late,ORIGIN)).code).toBe('IOS_REMOTE_STALE');
    // Unreadable record: refused before sending, never stamped fresh.
    writeFileSync(file,'not json');
    let sent=0;
    const r=await createIosRemoteSender({devices,call:async()=>{sent++;return {ok:true};},sent:createIosRemoteSentLedger(file),now:()=>clock}).request(input);
    expect(r).toMatchObject({delivery:'not-sent',code:'IOS_REMOTE_LEDGER'});expect(sent).toBe(0);
  });

  test('review 6: the device list is reused briefly', async () => {
    let lists=0,clock=1;
    const counted=async()=>{lists++;return devices();};
    const sender=createIosRemoteSender({devices:counted,call:async()=>({ok:true,body:{iosRemote:{v:1,outcome:'done'}}}),sent:sentLedger(),now:()=>clock});
    for(let i=0;i<5;i++)await sender.request(parseIosRemoteMcpRequest({operation:'status',deviceEndpointId:ENDPOINT}));
    expect(lists).toBe(1);
    clock+=IOS_REMOTE_LIMITS.deviceCacheMs;
    await sender.request(parseIosRemoteMcpRequest({operation:'status',deviceEndpointId:ENDPOINT}));
    expect(lists).toBe(2);
  });
});

describe('this Mac’s controls', () => {
  test('management commands are closed; notices are content-free', () => {
    expect(parseIosRemoteManagement({operation:'status'})).toEqual({operation:'status'});
    expect(parseIosRemoteManagement({operation:'set',enabled:true})).toEqual({operation:'set',enabled:true});
    for(const bad of [{operation:'set'},{operation:'set',enabled:'yes'},{operation:'stop',x:1},{operation:'act'},null,
      {operation:'allow',deviceId:'x',name:'a',allowed:true},{operation:'allow',deviceId:DEVICE,name:'a\n',allowed:true},{operation:'allow',deviceId:DEVICE,name:'a'}])
      expect(()=>parseIosRemoteManagement(bad)).toThrow();
    expect(parseIosRemoteManagement({operation:'allow',deviceId:DEVICE,name:'1호',allowed:true})).toEqual({operation:'allow',deviceId:DEVICE,name:'1호',allowed:true});
    expect(iosRemoteSessionNotice({type:'started',deviceName:'1호',actions:0},'3호')).toContain('1호의 AI가 이 Mac(3호)');
  });

  test('the switch is not reachable from MCP or the community row', () => {
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'set',enabled:true,deviceEndpointId:ENDPOINT},'controller-id')).toThrow();
    expect(()=>parseIosRemoteRequest({kind:IOS_REMOTE_KIND,v:1,op:'set',enabled:true})).toThrow();
  });
});

// Unused-import guard for the reply type the tests read through.
void (null as unknown as IosRemoteReply);
