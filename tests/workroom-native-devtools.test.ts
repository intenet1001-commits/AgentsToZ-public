import {describe,expect,test} from 'bun:test';
import {Duplex} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createContext,runInContext} from 'node:vm';
import {NATIVE_DEVTOOLS_MAX_FRAME,NativeDevToolsLink,NativeDevToolsTransport} from '../src/workroomNativeDevTools';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import {parseWorkroomBrowserRequest} from '../src/workroomBrowserProtocol';
import {WorkroomBrowserError} from '../src/workroomBrowserErrorCodes';
import {parseAssistRequest} from '../src/helpdeskAssistProtocol';

const settle=(ms=5)=>new Promise(r=>setTimeout(r,ms));
const encode=(value:unknown)=>{const body=Buffer.isBuffer(value)?value:Buffer.from(typeof value==='string'?value:JSON.stringify(value));const header=Buffer.alloc(4);header.writeUInt32BE(body.length);return Buffer.concat([header,body]);};
/** The sidecar end of the private socket. Every frame the link writes is decoded into `sent`; `push` delivers native
 * frames (asynchronously, as the real socket does). `hold` keeps writes unflushed to fill the link's write budget. */
function wire(o:{hold?:boolean}={}){
 const sent:any[]=[],held:(()=>void)[]=[];let buffer=Buffer.alloc(0),onFrame:(f:any)=>void=()=>{};let destroyed=false;
 const stream=new Duplex({read(){},write(chunk,_encoding,done){
  buffer=Buffer.concat([buffer,Buffer.from(chunk)]);
  while(buffer.length>=4){const n=buffer.readUInt32BE(0);if(buffer.length<4+n)break;const f=JSON.parse(buffer.subarray(4,4+n).toString());buffer=buffer.subarray(4+n);sent.push(f);setImmediate(()=>onFrame(f));}
  if(o.hold)held.push(()=>done());else done();
 },destroy(error,done){destroyed=true;done(error);}});
 return {stream,sent,held,get destroyed(){return destroyed;},
  push:(value:unknown)=>{stream.push(encode(value));},raw:(bytes:Buffer)=>{stream.push(bytes);},on:(fn:(f:any)=>void)=>{onFrame=fn;}};
}
type View={workroom:string;url:string;title:string};
/** A native peer speaking the Main side of the wire protocol: attach/list/send/detach for live views. `cdp` answers a
 * forwarded command (undefined = no reply); `sends` records every forwarded `send` frame. */
class FakeNative{
 readonly w:ReturnType<typeof wire>;views=new Map<string,View>();channels=new Map<number,{target:string;root:string}>();sends:any[]=[];detaches:number[]=[];next=0;
 cdp:(ch:number,msg:any)=>any=()=>({result:{}});
 constructor(o:{hold?:boolean}={}){this.w=wire(o);this.w.on(f=>this.receive(f));}
 /** AI background tabs (F11): `held` says whether the AI holds the Workroom; a new view's target is listed only after
  *  `discoverAfter` more lists, as native finds a hidden view's target only when a list probes it. */
 held=true;discoverAfter=1;muteOpen=false;muteListsAfterOpen=false;muteLists=false;pending:{workroom:string;tab:string;target:string;lists:number}[]=[];tabs=0;opens:any[]=[];closes:any[]=[];
 /** 「탭 빌려주기」 T1: a current engine lists each view's native tab name (five keys); an older one lists four. */
 names=false;tabOf=new Map<string,string>([['page_1','main'],['page_2','t1']]);
 /** T2 race: a view the person opens while the AI's open is pending, listed together with the AI's new tab. */
 personTabOnOpen?:{target:string;tab:string};
 receive(f:any){
  if(f.t==='open'){this.opens.push(f);if(this.muteOpen)return;if(this.muteListsAfterOpen)this.muteLists=true;if(!this.held){this.w.push({v:1,t:'refused',req:f.req,code:'not-held'});return;}const tab=`ai${++this.tabs}`;this.tabOf.set(`agent_${tab}`,tab);this.pending.push({workroom:f.workroom,tab,target:`agent_${tab}`,lists:0});
   if(this.personTabOnOpen){const {target,tab:name}=this.personTabOnOpen;this.tabOf.set(target,name);this.pending.unshift({workroom:f.workroom,tab:name,target,lists:0});}
   this.w.push({v:1,t:'tab',req:f.req,tab});return;}
  if(f.t==='close'){this.closes.push(f);const v=this.views.get(f.target);if(!v||v.workroom!==f.workroom){this.w.push({v:1,t:'refused',req:f.req,code:'view-not-found'});return;}if(!f.target.startsWith('agent_')){this.w.push({v:1,t:'refused',req:f.req,code:'not-agent-tab'});return;}this.views.delete(f.target);this.w.push({v:1,t:'tab',req:f.req,tab:f.target.slice(6)});return;}
  if(f.t==='list')for(const p of [...this.pending])if(p.workroom===f.workroom&&++p.lists>this.discoverAfter){this.pending.splice(this.pending.indexOf(p),1);this.views.set(p.target,{workroom:p.workroom,url:'about:blank',title:''});}
  if(f.t==='attach'){const v=this.views.get(f.target);if(!v||v.workroom!==f.workroom){this.w.push({v:1,t:'refused',req:f.req,code:'view-not-found'});return;}
   const ch=++this.next,sessionId=`S${ch}`;this.channels.set(ch,{target:f.target,root:sessionId});this.w.push({v:1,t:'attached',req:f.req,ch,sessionId});}
  if(f.t==='list'&&!this.muteLists)this.w.push({v:1,t:'targets',req:f.req,targets:[...this.views].filter(([,v])=>v.workroom===f.workroom).map(([targetId,v])=>({targetId,type:'page',url:v.url,title:v.title,...(this.names?{tab:this.tabOf.get(targetId)??'main'}:{})}))});
  if(f.t==='send'){this.sends.push(f);const reply=this.cdp(f.ch,f.msg);if(reply!==undefined)this.w.push({v:1,t:'msg',ch:f.ch,msg:{id:f.msg.id,...reply}});}
  if(f.t==='detach'){this.detaches.push(f.ch);if(this.channels.delete(f.ch))this.w.push({v:1,t:'closed',ch:f.ch,reason:'detached'});}
 }
 event(ch:number,method:string,params:unknown,sessionId?:string){this.w.push({v:1,t:'msg',ch,msg:{method,params,...(sessionId?{sessionId}:{})}});}
}
function fixture(o:{hold?:boolean;timeoutMs?:number}={}){
 const native=new FakeNative(o);
 native.views.set('page_1',{workroom:'session_a',url:'https://a.test/one',title:'A one'});
 native.views.set('page_2',{workroom:'session_a',url:'https://a.test/two',title:'A two'});
 native.views.set('page_b',{workroom:'session_b',url:'https://b.test/private',title:'B private'});
 const link=new NativeDevToolsLink(native.w.stream);
 const transport=new NativeDevToolsTransport(link,'session_a',o.timeoutMs?{timeoutMs:o.timeoutMs}:{});
 const events:[string,any,string|undefined][]=[];transport.onEvent((m,p,s)=>events.push([m,p,s]));
 let closed=0;transport.onClose(()=>closed++);
 return {native,link,transport,events,get closed(){return closed;}};
}

describe('native DevTools link: framing and validation',()=>{
 test('attach and list send exact version-1 frames and resolve from the native answer',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'https://a.test/',title:'A'});
  const link=new NativeDevToolsLink(n.w.stream);
  expect(await link.attach('session_a','page_1')).toEqual({channel:1,sessionId:'S1'});
  expect(await link.list('session_a')).toEqual([{targetId:'page_1',type:'page',url:'https://a.test/',title:'A'}]);
  expect(n.w.sent).toEqual([{v:1,t:'attach',req:1,workroom:'session_a',target:'page_1'},{v:1,t:'list',req:2,workroom:'session_a'}]);
  link.send(1,{id:7,method:'Page.enable',params:{},sessionId:'S1'});link.detach(1);link.detach(1);link.detach(99);await settle();
  expect(n.w.sent.slice(2)).toEqual([{v:1,t:'send',ch:1,msg:{id:7,method:'Page.enable',params:{},sessionId:'S1'}},{v:1,t:'detach',ch:1}]);
  // The native answer to that detach names a channel this side already forgot: it is ignored, the link stays open.
  expect(link.available).toBe(true);link.close();
 });
 test('frames split across reads and joined in one read both decode',async()=>{
  const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);
  const a=link.list('session_a'),b=link.list('session_a');await settle();
  const bytes=Buffer.concat([encode({v:1,t:'targets',req:1,targets:[]}),encode({v:1,t:'targets',req:2,targets:[{targetId:'p',type:'page',url:'u',title:'t'}]})]);
  for(const byte of bytes.subarray(0,7))n.w.raw(Buffer.from([byte]));n.w.raw(bytes.subarray(7));
  expect(await a).toEqual([]);expect(await b).toEqual([{targetId:'p',type:'page',url:'u',title:'t'}]);expect(link.available).toBe(true);link.close();
 });
 test('invalid requests are refused locally and never written',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  for(const [workroom,target] of [['short','page_1'],['session a','page_1'],['x'.repeat(161),'page_1'],['session.a','page_1'],['session_a','page 1'],['session_a',''],['session_a','p'.repeat(161)]] as const)
   await expect(link.attach(workroom,target)).rejects.toMatchObject({code:'invalid-request'});
  await expect(link.list('bad id!')).rejects.toMatchObject({code:'invalid-request'});
  await expect(link.attach('session_a','page_1',0)).rejects.toMatchObject({code:'invalid-request'});
  const {channel}=await link.attach('session_a','page_1');const before=n.w.sent.length;
  for(const msg of [{id:0,method:'Page.enable',sessionId:'S1'},{id:2**31,method:'Page.enable',sessionId:'S1'},{id:1.5,method:'Page.enable',sessionId:'S1'},
   {id:1,method:'Page.enable;x',sessionId:'S1'},{id:1,method:'Page',sessionId:'S1'},{id:1,method:'A.'+'b'.repeat(127),sessionId:'S1'},{id:1,method:'Page.enable',sessionId:'S 1'},
   {id:1,method:'Page.enable'},{id:1,method:'Page.enable',sessionId:'S1',params:[]},{id:1,method:'Page.enable',sessionId:'S1',extra:true}])
   expect(()=>link.send(channel,msg as any)).toThrow(expect.objectContaining({code:'invalid-request'}));
  expect(()=>link.send(42,{id:1,method:'Page.enable',sessionId:'S1'})).toThrow(expect.objectContaining({code:'channel-closed'}));
  expect(()=>link.send(channel,{id:1,method:'Runtime.evaluate',params:{expression:'x'.repeat(NATIVE_DEVTOOLS_MAX_FRAME)},sessionId:'S1'})).toThrow(expect.objectContaining({code:'request-too-large'}));
  await settle();expect(n.w.sent.length).toBe(before);expect(link.available).toBe(true);link.close();
 });
 const violations:[string,(req:number)=>Buffer][]=[
  ['a length below two',()=>Buffer.from([0,0,0,1,0x7b])],
  ['a length above 4 MiB',()=>{const h=Buffer.alloc(4);h.writeUInt32BE(NATIVE_DEVTOOLS_MAX_FRAME+1);return h;}],
  ['invalid UTF-8',req=>{const body=Buffer.from(JSON.stringify({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'xx',title:'t'}]}));body[body.indexOf('xx')]=0xff;return encode(body);}],
  ['invalid JSON',()=>encode('{"v":1,')],
  ['a non-object',()=>encode([1,2])],
  ['a wrong version',req=>encode({v:2,t:'targets',req,targets:[]})],
  ['an unknown frame type',req=>encode({v:1,t:'debug',req})],
  ['an extra key',req=>encode({v:1,t:'targets',req,targets:[],port:9222})],
  ['a missing key',()=>encode({v:1,t:'targets',targets:[]})],
  ['a zero request number',()=>encode({v:1,t:'targets',req:0,targets:[]})],
  ['a fractional channel',()=>encode({v:1,t:'msg',ch:1.5,msg:{}})],
  ['a non-object CDP message',()=>encode({v:1,t:'msg',ch:1,msg:'x'})],
  ['an unknown refusal code',req=>encode({v:1,t:'refused',req,code:'nope'})],
  ['an unknown close reason',()=>encode({v:1,t:'closed',ch:1,reason:'nope'})],
  ['more than sixteen targets',req=>encode({v:1,t:'targets',req,targets:Array.from({length:17},(_,i)=>({targetId:'p'+i,type:'page',url:'u',title:'t'}))})],
  ['a non-page target',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'iframe',url:'u',title:'t'}]})],
  ['a target with an extra key',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'u',title:'t',port:1}]})],
  ['a target with a tab name and an extra key',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'u',title:'t',tab:'main',port:1}]})],
  ['a tab name that is not a string',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'u',title:'t',tab:1}]})],
  ['a tab name outside native\'s shape',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'u',title:'t',tab:'Main Tab'}]})],
  ['a five-key target whose fifth key is not tab',req=>encode({v:1,t:'targets',req,targets:[{targetId:'p',type:'page',url:'u',title:'t',port:'main'}]})],
  ['an invalid session id',req=>encode({v:1,t:'attached',req,ch:1,sessionId:'S 1'})],
  ['an attach answer to a list request',req=>encode({v:1,t:'attached',req,ch:1,sessionId:'S1'})],
 ];
 test.each(violations)('%s closes the whole link (fail closed)',async(_name,bytes)=>{
  const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);let closes=0;link.onClose(()=>closes++);
  const pending=link.list('session_a');await settle();n.w.raw(bytes(1));
  await expect(pending).rejects.toMatchObject({code:'link-closed'});expect(link.available).toBe(false);expect(closes).toBe(1);expect(n.w.destroyed).toBe(true);
  await expect(link.list('session_a')).rejects.toMatchObject({code:'unavailable'});expect(()=>link.send(1,{id:1,method:'Page.enable',sessionId:'S1'})).toThrow();
 });
 test('a reused live channel number and an unsolicited attach both close the link; the unsolicited channel is detached first',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  await link.attach('session_a','page_1');n.w.push({v:1,t:'attached',req:77,ch:5,sessionId:'S5'});await settle();
  expect(n.w.sent.at(-1)).toEqual({v:1,t:'detach',ch:5});expect(link.available).toBe(false);
  const m=new FakeNative();m.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});m.w.on(()=>{});const other=new NativeDevToolsLink(m.w.stream);
  const first=other.attach('session_a','page_1'),second=other.attach('session_a','page_1');await settle();
  m.w.push({v:1,t:'attached',req:1,ch:3,sessionId:'S3'});await expect(first).resolves.toEqual({channel:3,sessionId:'S3'});
  m.w.push({v:1,t:'attached',req:2,ch:3,sessionId:'S4'});await expect(second).rejects.toMatchObject({code:'link-closed'});expect(other.available).toBe(false);
 });
 test('at most 16 outstanding requests and 256 KiB of unflushed writes; refusals are not written',async()=>{
  const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);
  const requests=Array.from({length:16},()=>link.list('session_a').catch(e=>e));
  await expect(link.list('session_a')).rejects.toMatchObject({code:'busy'});await expect(link.attach('session_a','page_1')).rejects.toMatchObject({code:'busy'});
  await settle();expect(n.w.sent).toHaveLength(16);
  n.w.push({v:1,t:'targets',req:1,targets:[]});await settle();expect(await requests[0]).toEqual([]);
  expect(await link.list('session_a',20).catch(e=>e.code)).toBe('timeout');
  link.close();for(const r of requests.slice(1))expect(await r).toMatchObject({code:'link-closed'});
  // A peer that stops reading: written bytes stay queued until the socket accepts them.
  const m=new FakeNative({hold:true});m.w.on(()=>{});const other=new NativeDevToolsLink(m.w.stream);
  const flush=async()=>{for(let i=0;i<50&&m.w.held.length;i++){for(const done of m.w.held.splice(0))done();await settle();}};
  const attach=other.attach('session_a','page_1');await settle();m.w.push({v:1,t:'attached',req:1,ch:1,sessionId:'S1'});const {channel}=await attach;
  const big={id:1,method:'Runtime.evaluate',params:{expression:'x'.repeat(100*1024)},sessionId:'S1'};
  other.send(channel,big);other.send(channel,{...big,id:2});
  expect(()=>other.send(channel,{...big,id:3})).toThrow(expect.objectContaining({code:'busy'}));
  await flush();expect(m.w.sent.filter(f=>f.t==='send').map(f=>f.msg.id)).toEqual([1,2]);
  other.send(channel,{...big,id:3});await flush();
  expect(m.w.sent.filter(f=>f.t==='send').map(f=>f.msg.id)).toEqual([1,2,3]);expect(other.available).toBe(true);other.close();
 });
 test('a timed-out attach leaves the link open and a late attached channel is detached, never handed out',async()=>{
  const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);
  await expect(link.attach('session_a','page_1',20)).rejects.toMatchObject({code:'timeout'});expect(link.available).toBe(true);
  n.w.push({v:1,t:'attached',req:1,ch:9,sessionId:'S9'});await settle();
  expect(n.w.sent.at(-1)).toEqual({v:1,t:'detach',ch:9});expect(link.available).toBe(true);
  // A late answer to a timed-out list is ignored.
  await expect(link.list('session_a',20)).rejects.toMatchObject({code:'timeout'});n.w.push({v:1,t:'targets',req:2,targets:[]});await settle();expect(link.available).toBe(true);
  link.close();
 });
 test('every native refusal code rejects the attach with that code',async()=>{
  for(const code of ['invalid-request','engine-unavailable','view-not-found','view-closed','native-attach-refused','channel-limit','timeout']){
   const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);const attach=link.attach('session_a','page_1');await settle();
   n.w.push({v:1,t:'refused',req:1,code});await expect(attach).rejects.toMatchObject({code});expect(link.available).toBe(true);link.close();
  }
 });
 test('a channel buffers until it is listened to, then delivers messages and its end; a locally detached channel hears nothing more',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});n.views.set('page_2',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  const {channel}=await link.attach('session_a','page_1');n.event(channel,'Page.loadEventFired',{},'S1');n.w.push({v:1,t:'closed',ch:channel,reason:'agent-detached'});await settle();
  const seen:any[]=[];link.listen(channel,{message:m=>seen.push(m),closed:r=>seen.push(r)});
  expect(seen).toEqual([{method:'Page.loadEventFired',params:{},sessionId:'S1'},'agent-detached']);
  const second=await link.attach('session_a','page_2');const later:any[]=[];link.listen(second.channel,{message:m=>later.push(m),closed:r=>later.push(r)});
  link.detach(second.channel);n.event(second.channel,'Page.loadEventFired',{},'S2');await settle();expect(later).toEqual([]);
  link.close();expect(later).toEqual([]);
 });
 test('link end rejects requests, ends every channel as link-closed and runs close listeners once',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  const {channel}=await link.attach('session_a','page_1');const ends:string[]=[];link.listen(channel,{message:()=>{},closed:r=>ends.push(r)});
  n.w.on(()=>{});const pending=link.list('session_a');let closes=0;link.onClose(()=>closes++);
  n.w.stream.push(null);await expect(pending).rejects.toMatchObject({code:'link-closed'});
  expect(ends).toEqual(['link-closed']);expect(closes).toBe(1);link.close();expect(closes).toBe(1);
  let late=0;link.onClose(()=>late++);expect(late).toBe(1);
 });
 test('an inbound frame of exactly 4 MiB is accepted',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  const {channel}=await link.attach('session_a','page_1');const seen:number[]=[];link.listen(channel,{message:(_m,size)=>seen.push(size),closed:()=>{}});
  const skeleton=JSON.stringify({v:1,t:'msg',ch:channel,msg:{method:'Page.screencastFrame',params:{data:''},sessionId:'S1'}});
  const data='A'.repeat(NATIVE_DEVTOOLS_MAX_FRAME-Buffer.byteLength(skeleton));
  n.w.push({v:1,t:'msg',ch:channel,msg:{method:'Page.screencastFrame',params:{data},sessionId:'S1'}});await settle(50);
  expect(seen).toEqual([NATIVE_DEVTOOLS_MAX_FRAME]);expect(link.available).toBe(true);link.close();
 });
});

describe('native DevTools link: AI background tabs (F11)',()=>{
 test('open and close send exact frames; the tab reply carries only an AI tab name',async()=>{
  const n=new FakeNative();n.views.set('agent_ai9',{workroom:'session_a',url:'u',title:'t'});n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});
  const link=new NativeDevToolsLink(n.w.stream);
  expect(await link.openTab('session_a')).toEqual({tab:'ai1'});
  expect(await link.closeTab('session_a','agent_ai9')).toEqual({tab:'ai9'});
  await expect(link.closeTab('session_a','page_1')).rejects.toMatchObject({code:'not-agent-tab'});
  n.held=false;await expect(link.openTab('session_a')).rejects.toMatchObject({code:'not-held'});
  expect(n.w.sent.slice(0,2)).toEqual([{v:1,t:'open',req:1,workroom:'session_a'},{v:1,t:'close',req:2,workroom:'session_a',target:'agent_ai9'}]);
  await expect(link.closeTab('session_a','bad target')).rejects.toMatchObject({code:'invalid-request'});
  await expect(link.openTab('bad id!')).rejects.toMatchObject({code:'invalid-request'});
  expect(link.available).toBe(true);link.close();
 });
 test('a tab reply with another name, extra keys or for a list request ends the link',async()=>{
  for(const bad of [{tab:'main'},{tab:'t1'},{tab:'ai'},{tab:'ai123'},{tab:'ai1',extra:1}]){
   const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);
   const p=link.openTab('session_a');p.catch(()=>{});await settle();n.w.push({v:1,t:'tab',req:1,...bad});await settle();
   expect(link.available).toBe(false);await expect(p).rejects.toMatchObject({code:'link-closed'});
  }
  const n=new FakeNative();n.w.on(()=>{});const link=new NativeDevToolsLink(n.w.stream);
  const p=link.list('session_a');p.catch(()=>{});await settle();n.w.push({v:1,t:'tab',req:1,tab:'ai1'});await settle();expect(link.available).toBe(false);
 });
 test('Target.createTarget opens a hidden tab and finds its new target; closeTarget closes only an AI tab',async()=>{
  const f=fixture();f.native.discoverAfter=2;
  const {targetId}=await f.transport.send('Target.createTarget',{url:'about:blank',background:true});
  expect(targetId).toBe('agent_ai1');
  expect(f.native.opens).toEqual([{v:1,t:'open',req:2,workroom:'session_a'}]);
  expect(await f.transport.send('Target.closeTarget',{targetId:'agent_ai1'})).toEqual({success:true});
  await expect(f.transport.send('Target.closeTarget',{targetId:'page_1'})).rejects.toThrow(/not-agent-tab/);
  f.native.held=false;await expect(f.transport.send('Target.createTarget',{url:'about:blank',background:true})).rejects.toThrow(/not-held/);
  expect(f.closed).toBe(0);f.transport.close();
 });
 test('an open that times out, or a list that fails after the open, is unknown (a plain error), never a refusal',async()=>{
  // The host records a WorkroomBrowserError from createTarget as "rejected" (nothing opened); these may have opened a tab.
  const timedOut=fixture();timedOut.native.muteOpen=true;
  const a=await timedOut.transport.send('Target.createTarget',{url:'about:blank',background:true}).catch(e=>e);
  expect(a).toBeInstanceOf(Error);expect(a).not.toBeInstanceOf(WorkroomBrowserError);expect(a.message).toMatch(/may exist/);
  timedOut.transport.close();
  const lostList=fixture();lostList.native.muteListsAfterOpen=true;
  const b=await lostList.transport.send('Target.createTarget',{url:'about:blank',background:true}).catch(e=>e);
  expect(lostList.native.opens).toHaveLength(1);
  expect(b).toBeInstanceOf(Error);expect(b).not.toBeInstanceOf(WorkroomBrowserError);expect(b.message).toMatch(/may exist/);
  lostList.transport.close();
  // A refusal native answered before creating anything stays a refusal.
  const refused=fixture();refused.native.held=false;
  await expect(refused.transport.send('Target.createTarget',{url:'about:blank',background:true})).rejects.toBeInstanceOf(WorkroomBrowserError);
  refused.transport.close();
 },20_000);
 test('a new target that never shows up is an unknown outcome, said as such',async()=>{
  const f=fixture();f.native.discoverAfter=10_000;
  await expect(f.transport.send('Target.createTarget',{url:'about:blank',background:true})).rejects.toThrow(/may exist/);
  f.transport.close();
 },15_000);
 test('four- and five-key targets are both read; the tab name is kept only when native sent it',async()=>{
  const n=new FakeNative();n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});const link=new NativeDevToolsLink(n.w.stream);
  expect(await link.list('session_a')).toEqual([{targetId:'page_1',type:'page',url:'u',title:'t'}]);
  n.names=true;expect(await link.list('session_a')).toEqual([{targetId:'page_1',type:'page',url:'u',title:'t',tab:'main'}]);
  expect(link.available).toBe(true);link.close();
 });
 test('open, attach and close name the lease anchor only when there is one (old shapes otherwise)',async()=>{
  const n=new FakeNative();n.views.set('agent_ai9',{workroom:'session_a',url:'u',title:'t'});n.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});
  const link=new NativeDevToolsLink(n.w.stream);
  await link.openTab('session_a');await link.openTab('session_a',5000,'page_1');
  await link.attach('session_a','page_1');await link.attach('session_a','page_1',5000,'page_1');
  await link.closeTab('session_a','agent_ai9',5000,'page_1');
  expect(n.w.sent.slice(0,5)).toEqual([
   {v:1,t:'open',req:1,workroom:'session_a'},{v:1,t:'open',req:2,workroom:'session_a',target:'page_1'},
   {v:1,t:'attach',req:3,workroom:'session_a',target:'page_1'},{v:1,t:'attach',req:4,workroom:'session_a',target:'page_1',anchor:'page_1'},
   {v:1,t:'close',req:5,workroom:'session_a',target:'agent_ai9',anchor:'page_1'}]);
  await expect(link.openTab('session_a',5000,'bad anchor')).rejects.toMatchObject({code:'invalid-request'});
  expect(n.w.sent).toHaveLength(5);link.close();
 });
 test('createTarget finds the AI tab by name when a person tab appears at the same time',async()=>{
  // T2: the person's "+" keeps working while an AI holds only its lent tab, so a list diff could pick the person's tab.
  const f=fixture();f.native.names=true;f.native.personTabOnOpen={target:'page_3',tab:'t3'};
  const {targetId}=await f.transport.send('Target.createTarget',{url:'about:blank',background:true});
  expect(targetId).toBe('agent_ai1');f.transport.close();
 });
 test('an AI tab whose name is never listed is an unknown outcome',async()=>{
  const f=fixture();f.native.names=true;f.native.discoverAfter=10_000;
  await expect(f.transport.send('Target.createTarget',{url:'about:blank',background:true})).rejects.toThrow(/may exist/);
  f.transport.close();
 },15_000);
 test('with a lease anchor the open names it; an old engine without tab names is then unknown, never a diff',async()=>{
  const native=new FakeNative();native.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});
  const link=new NativeDevToolsLink(native.w.stream),transport=new NativeDevToolsTransport(link,'session_a',{anchor:'page_1'});
  await expect(transport.send('Target.createTarget',{url:'about:blank',background:true})).rejects.toThrow(/may exist/);
  expect(native.opens).toEqual([{v:1,t:'open',req:2,workroom:'session_a',target:'page_1'}]);
  native.names=true;
  const {targetId}=await transport.send('Target.createTarget',{url:'about:blank',background:true});expect(targetId).toBe('agent_ai2');
  // The host may name the anchor itself; another anchor than the transport's own is refused before anything is sent.
  const sent=native.w.sent.length;
  await expect(transport.send('Target.createTarget',{url:'about:blank',background:true,anchor:'page_2'})).rejects.toThrow(/refused/);
  expect(native.w.sent).toHaveLength(sent);transport.close();
  const plain=fixture();plain.native.names=true;
  expect((await plain.transport.send('Target.createTarget',{url:'about:blank',background:true,anchor:'page_1'})).targetId).toBe('agent_ai1');
  expect(plain.native.opens).toEqual([{v:1,t:'open',req:2,workroom:'session_a',target:'page_1'}]);plain.transport.close();
 },15_000);
 test('a lease transport attaches with its anchor; a plain one with the old frame',async()=>{
  const native=new FakeNative();native.views.set('page_1',{workroom:'session_a',url:'u',title:'t'});
  const link=new NativeDevToolsLink(native.w.stream);
  await new NativeDevToolsTransport(link,'session_a').send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  await new NativeDevToolsTransport(link,'session_a',{anchor:'page_1'}).send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  expect(native.w.sent.filter(f=>f.t==='attach')).toEqual([{v:1,t:'attach',req:1,workroom:'session_a',target:'page_1'},{v:1,t:'attach',req:2,workroom:'session_a',target:'page_1',anchor:'page_1'}]);
  link.close();
 });
});

describe('native DevTools transport: the browser-level calls the host makes',()=>{
 test('root Target calls are emulated for this Workroom only; nothing else reaches the browser level',async()=>{
  const f=fixture();
  expect(await f.transport.send('Target.getTargets')).toEqual({targetInfos:[{targetId:'page_1',type:'page',title:'A one',url:'https://a.test/one'},{targetId:'page_2',type:'page',title:'A two',url:'https://a.test/two'}]});
  expect(await f.transport.send('Target.getTargetInfo',{targetId:'page_2'})).toEqual({targetInfo:{targetId:'page_2',type:'page',title:'A two',url:'https://a.test/two'}});
  // Another Workroom's page is never listed, described or attached.
  await expect(f.transport.send('Target.getTargetInfo',{targetId:'page_b'})).rejects.toThrow();
  await expect(f.transport.send('Target.attachToTarget',{targetId:'page_b',flatten:true})).rejects.toThrow();
  expect(await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true})).toEqual({sessionId:'S1'});
  expect(await f.transport.send('Target.activateTarget',{targetId:'page_1'})).toEqual({});
  const before=f.native.w.sent.length;
  for(const [method,params] of [['Target.attachToTarget',{targetId:'page_2'}],['Target.attachToTarget',{targetId:'page_2',flatten:false}],['Browser.getVersion',{}],['Target.createTarget',{url:'https://x.test/'}],['Target.createTarget',{url:'https://x.test/',background:true}],['Target.createTarget',{url:'about:blank'}],['Target.createTarget',{url:'about:blank',background:true,newWindow:true}],['Target.closeTarget',{targetId:'page_1',force:true}],['Target.setDiscoverTargets',{discover:true}],['Storage.getCookies',{}],['Target.detachFromTarget',{sessionId:'nobody'}],['Runtime.evaluate',{expression:'1'}]] as const)
   await expect(f.transport.send(method,params as any)).rejects.toThrow();
  await settle();expect(f.native.w.sent.slice(before)).toEqual([]);expect(f.closed).toBe(0);
  f.transport.close();
 });
 test('session commands travel on their channel with transport ids, and replies restore them',async()=>{
  const f=fixture();f.native.cdp=(_ch,msg)=>msg.method==='Page.getFrameTree'?{result:{frameTree:{frame:{id:'F1'}}}}:msg.method==='Runtime.evaluate'?{error:{code:-32601,message:'Method not allowed by AgentsToZ.'}}:{result:{}};
  const {sessionId}=await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  expect(await f.transport.send('Page.getFrameTree',{},sessionId)).toEqual({frameTree:{frame:{id:'F1'}}});
  await expect(f.transport.send('Runtime.evaluate',{expression:'1'},sessionId)).rejects.toThrow('Chrome refused the bounded operation.');
  expect(f.native.sends.map(s=>s.msg)).toEqual([{id:1,method:'Page.getFrameTree',params:{},sessionId:'S1'},{id:2,method:'Runtime.evaluate',params:{expression:'1'},sessionId:'S1'}]);
  expect(f.native.sends.every(s=>s.ch===1)).toBe(true);
  await expect(f.transport.send('Page.enable',{},'S_unknown')).rejects.toThrow();expect(f.native.sends).toHaveLength(2);
  f.transport.close();
 });
 test('descendant sessions announced under a channel route on it; their detach forgets the subtree',async()=>{
  const f=fixture();
  await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});await f.transport.send('Target.attachToTarget',{targetId:'page_2',flatten:true});
  f.native.event(1,'Target.attachedToTarget',{sessionId:'C1',targetInfo:{type:'iframe',targetId:'frame_1'}},'S1');
  f.native.event(1,'Target.attachedToTarget',{sessionId:'G1',targetInfo:{type:'iframe',targetId:'frame_2'}},'C1');
  // A session announced from outside the channel's set, and one that belongs to another channel, are never adopted.
  f.native.event(1,'Target.attachedToTarget',{sessionId:'X1',targetInfo:{type:'iframe'}},'S2');
  f.native.event(1,'Page.loadEventFired',{},'S2');await settle();
  expect(f.events.map(e=>[e[0],e[2]])).toEqual([['Target.attachedToTarget','S1'],['Target.attachedToTarget','C1']]);
  await f.transport.send('Runtime.enable',{},'C1');await f.transport.send('Runtime.enable',{},'G1');
  await expect(f.transport.send('Runtime.enable',{},'X1')).rejects.toThrow();
  expect(f.native.sends.map(s=>[s.ch,s.msg.sessionId])).toEqual([[1,'C1'],[1,'G1']]);
  // A browser-level detach of a descendant is sent on its parent session within the channel.
  expect(await f.transport.send('Target.detachFromTarget',{sessionId:'G1'})).toEqual({});
  expect(f.native.sends.at(-1)).toEqual({v:1,t:'send',ch:1,msg:{id:3,method:'Target.detachFromTarget',params:{sessionId:'G1'},sessionId:'C1'}});
  f.native.event(1,'Target.detachedFromTarget',{sessionId:'C1'},'S1');await settle();
  for(const gone of ['C1','G1'])await expect(f.transport.send('Runtime.enable',{},gone)).rejects.toThrow();
  expect(f.native.sends).toHaveLength(3);
  // Replies are matched to the channel that carried the command: another channel cannot answer it.
  f.native.cdp=()=>undefined;const pending=f.transport.send('Page.enable',{},'S1');await settle();
  f.native.w.push({v:1,t:'msg',ch:2,msg:{id:4,result:{forged:true}}});await settle();
  f.native.w.push({v:1,t:'msg',ch:1,msg:{id:4,result:{ok:true}}});expect(await pending).toEqual({ok:true});
  f.transport.close();
 });
 test('a browser-level detach of a channel root closes that channel and is announced like CDP',async()=>{
  const f=fixture();f.native.cdp=()=>undefined;
  await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  const pending=f.transport.send('Page.enable',{},'S1').catch(e=>e.message);await settle();
  expect(await f.transport.send('Target.detachFromTarget',{sessionId:'S1'})).toEqual({});await settle();
  expect(f.native.detaches).toEqual([1]);expect(await pending).toBe('Chrome connection lost; mutation outcome may be unknown.');
  expect(f.events).toEqual([['Target.detachedFromTarget',{sessionId:'S1',targetId:'page_1'},undefined]]);
  await expect(f.transport.send('Page.enable',{},'S1')).rejects.toThrow();expect(f.closed).toBe(0);
  f.transport.close();
 });
 test('a closed channel rejects its pending as unknown and is announced at the browser level once',async()=>{
  const f=fixture();f.native.cdp=()=>undefined;
  await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});await f.transport.send('Target.attachToTarget',{targetId:'page_2',flatten:true});
  const lost=f.transport.send('Runtime.evaluate',{expression:'1'},'S1').catch(e=>e.message),kept=f.transport.send('Page.enable',{},'S2');await settle();
  // Native forwards the root detach event of S1 without an envelope session, then ends the channel.
  f.native.event(1,'Target.detachedFromTarget',{sessionId:'S1',targetId:'page_1'});f.native.w.push({v:1,t:'closed',ch:1,reason:'target-closed'});await settle();
  expect(await lost).toBe('Chrome connection lost; mutation outcome may be unknown.');
  expect(f.events).toEqual([['Target.detachedFromTarget',{sessionId:'S1',targetId:'page_1'},undefined],['Target.targetDestroyed',{targetId:'page_1'},undefined]]);
  await expect(f.transport.send('Page.enable',{},'S1')).rejects.toThrow();
  // The other channel is untouched; an agent detach of it is announced without a destroyed target.
  f.native.w.push({v:1,t:'msg',ch:2,msg:{id:2,result:{}}});expect(await kept).toEqual({});
  f.native.w.push({v:1,t:'closed',ch:2,reason:'agent-detached'});await settle();
  expect(f.events.slice(2)).toEqual([['Target.detachedFromTarget',{sessionId:'S2',targetId:'page_2'},undefined]]);expect(f.closed).toBe(0);
  f.transport.close();
 });
 test('a timed-out mutation closes the transport: its outcome is unknown',async()=>{
  const f=fixture({timeoutMs:30});f.native.cdp=()=>undefined;
  await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  const other=f.transport.send('Page.getFrameTree',{},'S1',{read:{timeoutMs:5000}}).catch(e=>e.message);
  await expect(f.transport.send('Runtime.evaluate',{expression:'click()'},'S1')).rejects.toThrow('Chrome connection lost; mutation outcome may be unknown.');
  expect(await other).toBe('Chrome connection lost; mutation outcome may be unknown.');
  expect(f.closed).toBe(1);await settle();expect(f.native.detaches).toEqual([1]);expect(f.link.available).toBe(true);
  await expect(f.transport.send('Page.enable',{},'S1')).rejects.toThrow('Chrome disconnected.');
 });
 test('a timed-out read is abandoned alone; its late reply is ignored',async()=>{
  const f=fixture();let answer=true;f.native.cdp=()=>answer?{result:{value:'complete'}}:undefined;
  await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});answer=false;
  await expect(f.transport.send('Runtime.evaluate',{expression:'document.readyState'},'S1',{read:{timeoutMs:100}})).rejects.toThrow('The page did not answer in time.');
  f.native.w.push({v:1,t:'msg',ch:1,msg:{id:1,result:{value:'late'}}});answer=true;
  expect(await f.transport.send('Runtime.evaluate',{expression:'document.readyState'},'S1')).toEqual({value:'complete'});
  expect(f.closed).toBe(0);f.transport.close();
 });
 test('at most 16 commands wait; an oversized message closes the transport',async()=>{
  const f=fixture();f.native.cdp=()=>undefined;await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  const waiting=Array.from({length:16},()=>f.transport.send('Page.enable',{},'S1').catch(e=>e.message));
  await expect(f.transport.send('Page.enable',{},'S1')).rejects.toThrow('Browser queue full.');
  await expect(f.transport.send('Target.getTargets')).rejects.toThrow('Browser queue full.');
  f.native.event(1,'Runtime.consoleAPICalled',{args:[{value:'x'.repeat(2_000_001)}]},'S1');await settle(30);
  expect(f.closed).toBe(1);for(const w of waiting)expect(await w).toBe('Chrome connection lost; mutation outcome may be unknown.');
  expect(f.events).toEqual([]);
 });
 test('link close closes the transport; close() detaches only its own channels; a late attach after close is detached',async()=>{
  const a=fixture();a.native.cdp=()=>undefined;await a.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  const pending=a.transport.send('Page.enable',{},'S1').catch(e=>e.message);a.native.w.stream.push(null);
  expect(await pending).toBe('Chrome connection lost; mutation outcome may be unknown.');expect(a.closed).toBe(1);
  await expect(a.transport.send('Target.getTargets')).rejects.toThrow('Chrome disconnected.');
  const b=fixture();await b.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
  const sibling=new NativeDevToolsTransport(b.link,'session_a');await sibling.send('Target.attachToTarget',{targetId:'page_2',flatten:true});
  b.transport.close();b.transport.close();await settle();expect(b.native.detaches).toEqual([1]);expect(b.closed).toBe(1);expect(b.link.available).toBe(true);
  expect(await sibling.send('Page.enable',{},'S2')).toEqual({});
  const c=fixture();c.native.w.on(()=>{});const attach=c.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true}).catch(e=>e.message);await settle();
  c.transport.close();expect(await attach).toBe('Chrome connection lost; mutation outcome may be unknown.');
  c.native.w.push({v:1,t:'attached',req:1,ch:4,sessionId:'S4'});await settle();expect(c.native.w.sent.at(-1)).toEqual({v:1,t:'detach',ch:4});
  sibling.close();
 });
});

describe('WorkroomBrowserHost over the native link',()=>{
 function host(native:FakeNative|null){
  if(native){native.cdp=(_ch,msg)=>msg.method==='Page.getFrameTree'?{result:{frameTree:{frame:{id:'F-'+msg.sessionId,url:'https://a.test/'}}}}:msg.method==='Page.createIsolatedWorld'?{result:{executionContextId:7}}:msg.method==='Runtime.evaluate'?{result:{result:{value:true}}}:{result:{}};}
  const link=native?new NativeDevToolsLink(native.w.stream):null;
  return {link,host:new WorkroomBrowserHost({runningSession:id=>id==='session_a'||id==='session_b'?{targetId:'project_a'}:null,native:link})};
 }
 test('a built-in page connects without any discovery port, through a channel named by its Workroom and page',async()=>{
  const native=new FakeNative();native.views.set('page_1',{workroom:'session_a',url:'https://a.test/one',title:'A one'});native.views.set('page_2',{workroom:'session_a',url:'https://a.test/two',title:'A two'});native.views.set('page_b',{workroom:'session_b',url:'https://b.test/',title:'B'});
  const {host:h,link}=host(native);const fetches:string[]=[];const original=globalThis.fetch;
  globalThis.fetch=(async(input:any)=>{fetches.push(String(input));throw Error('no HTTP discovery');}) as any;
  try{
   const first=await h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_1'});if(!first.success)throw Error();
   expect(first.workspace!.page?.id).toBe('page_1');expect(native.w.sent.filter(f=>f.t==='attach')).toEqual([{v:1,t:'attach',req:2,workroom:'session_a',target:'page_1'}]);
   // Another tab of the same Workroom joins its binding; another Workroom's page is not even visible to it.
   const joined=await h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_2'});if(!joined.success)throw Error();
   expect(joined.workspace!.id).toBe(first.workspace!.id);expect(joined.workspace!.tabs!.map(t=>t.id)).toEqual(['page_1','page_2']);
   await expect(h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_b'})).rejects.toThrow();
   expect(native.w.sent.filter(f=>f.t==='attach').map(f=>f.target)).toEqual(['page_1','page_2']);
   // An old client that still names a port is refused by the strict parser.
   await expect(h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',port:9222,pageId:'page_2'})).rejects.toThrow('Unsupported browser operation.');
   await h.perform({operation:'detach',workspaceId:first.workspace!.id});await settle();
   expect(native.detaches.sort()).toEqual([1,2]);expect(link!.available).toBe(true);expect(fetches).toEqual([]);
  }finally{globalThis.fetch=original;h.dispose();link?.close();}
 });
 test('one native listing refreshes only attached tabs and never returns data after takeover',async()=>{
  const native=new FakeNative();
  const first={workroom:'session_a',url:'https://a.test/one',title:'First'};
  native.views.set('page_1',first);
  native.views.set('page_2',{workroom:'session_a',url:'https://a.test/two',title:'Second'});
  native.views.set('page_unattached',{workroom:'session_a',url:'https://a.test/unattached',title:'Unattached'});
  native.views.set('page_other',{workroom:'session_b',url:'https://b.test/private',title:'Other Workroom'});
  const {host:h,link}=host(native);
  const answer=native.cdp;
  native.cdp=(channel,msg)=>{
   if(msg.method==='Runtime.evaluate'&&msg.params.expression.includes('const elements=[]')){
    const page=native.views.get(native.channels.get(channel)!.target)!;
    return {result:{result:{value:JSON.stringify({url:page.url,title:page.title,elements:[],iframes:0})}}};
   }
   return answer(channel,msg);
  };
  try{
   const connect=(pageId:string)=>h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId});
   const connected=await connect('page_1');
   if(!connected.success||!connected.workspace)throw Error('No connection');
   const workspaceId=connected.workspace.id;
   await connect('page_2');
   await h.perform({operation:'resume',workspaceId});
   const granted=await h.perform({operation:'grant',workspaceId});
   if(!granted.success||!granted.workspace||!granted.grant)throw Error('No grant');
   const request={operation:'tabs',workspaceId,grant:granted.grant,epoch:granted.workspace.epoch};

   first.title='Updated';
   const start=native.w.sent.length;
   const listed=await h.agent(request);
   if(!listed.success||!listed.workspace)throw Error('No tabs');
   expect(listed.workspace.tabs?.map(tab=>[tab.id,tab.title])).toEqual([['page_1','Updated'],['page_2','Second']]);
   expect(listed.workspace.page?.id).toBe('page_2');
   expect(native.w.sent.slice(start).map(({t,workroom})=>({t,workroom}))).toEqual([{t:'list',workroom:'session_a'}]);

   native.views.delete('page_1');
   await expect(h.agent(request)).rejects.toMatchObject({code:'target-lost'});
   native.views.set('page_1',first);
   native.muteLists=true;
   const nextList=new Promise<number>(resolve=>native.w.on(frame=>{
    native.receive(frame);
    if(frame.t==='list')resolve(frame.req);
   }));
   const pending=h.agent(request).catch(error=>error);
   const requestId=await nextList;
   const taking=h.perform({operation:'take',workspaceId});
   native.w.push({v:1,t:'targets',req:requestId,targets:[
    {targetId:'page_1',type:'page',url:first.url,title:'Late update'},
    {targetId:'page_2',type:'page',url:'https://a.test/two',title:'Second'},
   ]});
   expect(await pending).toMatchObject({code:'grant-unavailable'});
   expect(await taking).toMatchObject({workspace:{owner:'human',tabs:[{id:'page_1',title:'Updated'},{id:'page_2'}]}});
  }finally{h.dispose();link?.close();}
 });
 test('only the exact isolated-world reset can use the native handoff timeout',async()=>{
  const f=fixture();
  try{
   await f.transport.send('Target.attachToTarget',{targetId:'page_1',flatten:true});
   const before=f.native.sends.length;
   const options={handoffReset:{epoch:1,timeoutMs:100}};
   await expect(f.transport.send('Runtime.evaluate',{expression:'document.body.remove()',contextId:7,returnByValue:true},'S1',options)).rejects.toThrow('bounded operation');
   await expect(f.transport.send('Target.getTargets',{},undefined,options)).rejects.toThrow('bounded operation');
   expect(f.native.sends.length).toBe(before);
   expect(f.closed).toBe(0);
  }finally{f.transport.close();f.link.close();}
 });
 test('a delayed hidden-tab handoff can be confirmed without erasing later human input',async()=>{
  const f=fixture({timeoutMs:100});
  const h=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),connect:async()=>f.transport});
  const send=f.transport.send.bind(f.transport);
  f.transport.send=(method,params,session,options)=>send(method,params,session,options?.handoffReset?
    {handoffReset:{...options.handoffReset,timeoutMs:100}}:options);
  const hidden=createContext({__atzHumanListener:true,__atzHumanTouched:true});
  const visible=createContext({__atzHumanListener:true,__atzHumanTouched:true});
  const resets:string[]=[];
  let drop:'ack'|'human'|'closed-world'|undefined='ack';
  f.native.cdp=(channel,msg)=>{
   const page=f.native.views.get(f.native.channels.get(channel)!.target)!;
   if(msg.method==='Page.getFrameTree')return{result:{frameTree:{frame:{id:'F'+channel,url:page.url}}}};
   if(msg.method==='Page.createIsolatedWorld')return{result:{executionContextId:7}};
   if(msg.method==='Page.addScriptToEvaluateOnNewDocument')return{result:{identifier:'armed'}};
   if(msg.method==='Runtime.evaluate'){
    const expression=String(msg.params.expression);
    if(expression.includes('const elements=[]'))return{result:{result:{value:JSON.stringify({url:page.url,title:page.title,elements:[],iframes:0})}}};
    if(expression==='globalThis.__atzHumanTouched=false'||expression.includes('__atzHumanHandoffEpoch')){
     const value=runInContext(expression,channel===1?hidden:visible);
     if(channel===1){
      resets.push(expression);
      if(drop){
       if(drop==='human')hidden.__atzHumanTouched=true;
       if(drop==='closed-world')f.native.event(channel,'Runtime.executionContextDestroyed',{executionContextId:7},'S1');
       drop=undefined;
       return;
      }
     }
     return{result:{result:{value}}};
    }
    return{result:{result:{value:true}}};
   }
   return{result:{}};
  };
  try{
   const connect=(pageId:string)=>h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId});
   const connected=await connect('page_1');if(!connected.success||!connected.workspace)throw Error('No workspace');
   const workspaceId=connected.workspace.id;
   await connect('page_2');
   const handedOver=await h.perform({operation:'resume',workspaceId});
   expect(handedOver).toMatchObject({workspace:{owner:'agent',page:{id:'page_2'}}});
   expect(resets).toHaveLength(2);
   expect(resets[0]).toBe(resets[1]);
   expect(f.closed).toBe(0);
   expect(await h.perform({operation:'grant',workspaceId})).toMatchObject({success:true,grant:expect.any(String)});

   await h.perform({operation:'take',workspaceId});
   hidden.__atzHumanTouched=true;
   drop='human';
   await expect(h.perform({operation:'resume',workspaceId})).rejects.toMatchObject({code:'observe-failed'});
   expect(resets).toHaveLength(4);
   expect(resets[2]).toBe(resets[3]);
   expect(hidden.__atzHumanTouched).toBe(true);
   expect(runInContext(resets[0]!,hidden)).toBe(false);
   expect(hidden.__atzHumanTouched).toBe(true);
   expect(f.closed).toBe(0);
   await expect(h.perform({operation:'grant',workspaceId})).rejects.toMatchObject({code:'grant-unavailable'});
   expect(await h.perform({operation:'status',workspaceId})).toMatchObject({workspace:{owner:'human',connection:'connected'}});

   drop='closed-world';
   await expect(h.perform({operation:'resume',workspaceId})).rejects.toThrow();
   expect(resets).toHaveLength(5);
   expect(f.closed).toBe(0);
   await expect(h.perform({operation:'grant',workspaceId})).rejects.toMatchObject({code:'grant-unavailable'});
  }finally{h.dispose();f.link.close();}
 });
 test('a late agent snapshot cannot replace the next observation or close the native connection',async()=>{
  const f=fixture({timeoutMs:100});
  const h=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),connect:async()=>f.transport});
  const url='https://a.test/one';
  const rect={left:0,top:0,right:100,bottom:25};
  const button=(name:string)=>({id:'action',localName:'button',tagName:'BUTTON',nodeType:1,innerText:name,isConnected:true,
   matches:(query:string)=>query.startsWith('a,button,'),closest:()=>null,getAttribute:()=>null,getRootNode:():{querySelectorAll(query:string):object[]}=>document,
   getClientRects:()=>[rect]});
  const shadowHost=()=>({id:'host',localName:'sample-widget',tagName:'SAMPLE-WIDGET',nodeType:1,
   matches:()=>false,getRootNode:():{querySelectorAll(query:string):object[]}=>document});
  let elements=[button('First'),shadowHost()];
  const document={title:'Fixture',body:{innerText:'Fixture'},documentElement:{scrollWidth:100,scrollHeight:100},
   querySelectorAll:(query:string)=>query==='*'?elements:elements.filter(e=>`#${e.id}`===query)};
  const world=createContext({document,location:{href:url},scrollX:0,scrollY:0,innerWidth:100,innerHeight:100,
   CSS:{escape:(value:string)=>value},HTMLInputElement:class {},HTMLButtonElement:class {},HTMLAnchorElement:class {},
   HTMLTextAreaElement:class {},HTMLSelectElement:class {}});
  let heldSnapshots=0;const late:{id:number;expression:string}[]=[];
  f.native.cdp=(_ch,msg)=>{
   if(msg.method==='Page.getFrameTree')return {result:{frameTree:{frame:{id:'F1',url}}}};
   if(msg.method==='Page.createIsolatedWorld')return {result:{executionContextId:7}};
   if(msg.method==='Page.addScriptToEvaluateOnNewDocument')return {result:{identifier:'registered'}};
   if(msg.method==='Runtime.evaluate'&&msg.params.expression.includes('const elements=[]')){
    if(heldSnapshots>0){heldSnapshots--;late.push({id:msg.id,expression:msg.params.expression});return;}
    return {result:{result:{value:runInContext(msg.params.expression,world)}}};
   }
   return {result:{result:{value:true}}};
  };
  try{
   const connected=await h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_1'});
   if(!connected.success)throw Error('No connection');
   const workspaceId=connected.workspace!.id;
   const handoff=await h.perform({operation:'resume',workspaceId});
   const grant=await h.perform({operation:'grant',workspaceId});
   if(!handoff.success||!grant.success)throw Error('No grant');
   const access={workspaceId,grant:grant.grant!,epoch:handoff.workspace!.epoch};
   heldSnapshots=1;
   const recovered=await h.agent({...access,operation:'observe'});
   expect(recovered).toMatchObject({workspace:{observation:{elements:[{selector:'#action',name:'First'}]}}});
   if(!recovered.success)throw Error('No recovered observation');
   const prior=recovered.workspace!.observation!.id;
   const beforeFailedRead=f.native.sends.length;
   heldSnapshots=2;
   await expect(h.agent({...access,operation:'observe'})).rejects.toMatchObject({code:'observe-failed'});
   expect(f.native.sends.slice(beforeFailedRead).map(f=>f.msg.method)).toEqual(['Runtime.evaluate','Runtime.evaluate']);
   expect(f.closed).toBe(0);
   expect(await h.perform({operation:'status',workspaceId})).toMatchObject({workspace:{connection:'connected',owner:'agent',epoch:access.epoch,observation:null}});
   const beforeStaleClick=f.native.sends.length;
   await expect(h.agent({...access,operation:'click',selector:'#action',requestId:'stale_click_1',observationId:prior})).rejects.toMatchObject({code:'stale-observation'});
   expect(f.native.sends.length).toBe(beforeStaleClick);
   const fresh=button('Fresh'),freshHost=shadowHost();
   elements=[fresh,freshHost];
   expect(await h.agent({...access,operation:'observe'})).toMatchObject({workspace:{observation:{elements:[{selector:'#action',name:'Fresh'}]}}});
   elements=[button('Changed after the fresh snapshot'),shadowHost()];
   expect(late).toHaveLength(3);
   for(const pending of late){
    expect(JSON.parse(runInContext(pending.expression,world))).toEqual({staleSnapshot:true});
    f.native.w.push({v:1,t:'msg',ch:1,msg:{id:pending.id,result:{result:{value:'{"staleSnapshot":true}'}}}});
   }
   expect(world.__atzElements.get('#action')).toBe(fresh);
   expect(world.__atzClickEvidence.get('#action')[0]).toBe('Fresh');
   expect(world.__atzShadowHosts[0]).toBe(freshHost);
   await settle();
   expect(f.closed).toBe(0);
  }finally{h.dispose();f.link.close();}
 },18000);
 test('an owned observation reuses the empty frame tree until the DOM or frame events change',async()=>{
  const f=fixture();
  const h=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),connect:async()=>f.transport});
  const url='https://a.test/one';
  let childInTree=false,childInDom=false;
  f.native.cdp=(_channel,msg)=>{
   if(msg.method==='Page.getFrameTree'){
    const frameTree={frame:{id:'F1',url},...(childInTree?{childFrames:[{frame:{id:'F2',url,parentId:'F1'}}]}:{})};
    return {result:{frameTree}};
   }
   if(msg.method==='Page.createIsolatedWorld')return {result:{executionContextId:msg.params.frameId==='F2'?8:7}};
   if(msg.method==='Page.addScriptToEvaluateOnNewDocument')return {result:{identifier:'registered'}};
   if(msg.method==='Runtime.evaluate'){
    const value=msg.params.expression.includes('const elements=[]')?JSON.stringify({
     url,title:'A one',text:msg.params.contextId===8?'New frame content':'Ready',
     elements:[],iframes:Number(childInDom&&msg.params.contextId===7),hostKeys:[],
    }):true;
    return {result:{result:{value}}};
   }
   return {result:{}};
  };
  try{
   const connected=await h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_1'});
   if(!connected.success)throw Error('No connection');
   const workspaceId=connected.workspace!.id;
   const handoff=await h.perform({operation:'resume',workspaceId});
   const grant=await h.perform({operation:'grant',workspaceId});
   if(!handoff.success||!grant.success)throw Error('No grant');
   const access={workspaceId,grant:grant.grant!,epoch:handoff.workspace!.epoch,operation:'observe'};
   let start=f.native.sends.length;
   await expect(h.agent(access)).resolves.toMatchObject({workspace:{observation:{text:'Ready'}}});
   expect(f.native.sends.slice(start).map(entry=>entry.msg.method)).toEqual(['Runtime.evaluate']);

   childInTree=true;
   f.native.event(1,'Page.frameAttached',{frameId:'F2',parentFrameId:'F1'},'S1');
   await settle();
   start=f.native.sends.length;
   await expect(h.agent(access)).resolves.toMatchObject({workspace:{observation:{frames:[{text:'New frame content'}]}}});
   expect(f.native.sends.slice(start).some(entry=>entry.msg.method==='Page.getFrameTree')).toBe(true);

   childInTree=false;
   await h.agent(access);
   childInTree=true;
   childInDom=true;
   start=f.native.sends.length;
   await expect(h.agent(access)).resolves.toMatchObject({workspace:{observation:{frames:[{text:'New frame content'}]}}});
   expect(f.native.sends.slice(start).some(entry=>entry.msg.method==='Page.getFrameTree')).toBe(true);
  }finally{h.dispose();f.link.close();}
 });
 test('switching to an already observed empty native tab skips the repeated frame-tree read',async()=>{
  const f=fixture();
  const h=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),connect:async()=>f.transport});
  f.native.views.set('page_2',{workroom:'session_a',url:'https://a.test/two',title:'A two'});
  f.native.cdp=(channel,msg)=>{
   const page=f.native.views.get(f.native.channels.get(channel)!.target)!;
   if(msg.method==='Page.getFrameTree')return {result:{frameTree:{frame:{id:'F'+channel,url:page.url}}}};
   if(msg.method==='Page.createIsolatedWorld')return {result:{executionContextId:7}};
   if(msg.method==='Page.addScriptToEvaluateOnNewDocument')return {result:{identifier:'registered'}};
   if(msg.method==='Runtime.evaluate'){
    const value=msg.params.expression.includes('const elements=[]')?JSON.stringify({
     url:page.url,title:page.title,text:page.title,elements:[],iframes:0,hostKeys:[],
    }):true;
    return {result:{result:{value}}};
   }
   return {result:{}};
  };
  try{
   const connect=(pageId:string)=>h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId});
   const first=await connect('page_1');
   if(!first.success||!first.workspace)throw Error('No connection');
   const workspaceId=first.workspace.id;
   await connect('page_2');
   const handoff=await h.perform({operation:'resume',workspaceId});
   const grant=await h.perform({operation:'grant',workspaceId});
   if(!handoff.success||!grant.success)throw Error('No grant');
   const request={workspaceId,grant:grant.grant!,epoch:handoff.workspace!.epoch,operation:'switch-tab'};
   for(const [tab,text] of [['page_1','A one'],['page_2','A two']]){
    const start=f.native.sends.length;
    await expect(h.agent({...request,tab})).resolves.toMatchObject({workspace:{page:{id:tab},observation:{text}}});
    expect(f.native.sends.slice(start).some(entry=>entry.msg.method==='Page.getFrameTree')).toBe(false);
   }
  }finally{h.dispose();f.link.close();}
 });
 test('a late frame-tree read retries once and leaves the native connection open',async()=>{
  const f=fixture({timeoutMs:100});
  const h=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),connect:async()=>f.transport});
  const url='https://a.test/one';
  let heldTrees=0;const lateIds:number[]=[];
  f.native.cdp=(_ch,msg)=>{
   if(msg.method==='Page.getFrameTree'){
    if(heldTrees>0){heldTrees--;lateIds.push(msg.id);return;}
    return {result:{frameTree:{frame:{id:'F1',url}}}};
   }
   if(msg.method==='Page.createIsolatedWorld')return {result:{executionContextId:7}};
   if(msg.method==='Page.addScriptToEvaluateOnNewDocument')return {result:{identifier:'registered'}};
   if(msg.method==='Runtime.evaluate'){
    const value=msg.params.expression.includes('const elements=[]')?JSON.stringify({url,title:'A one',text:'Ready',elements:[],hostKeys:[]}):true;
    return {result:{result:{value}}};
   }
   return {result:{}};
  };
  try {
   const connected=await h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_1'});
   if(!connected.success)throw Error('No connection');
   const workspaceId=connected.workspace!.id;
   const handoff=await h.perform({operation:'resume',workspaceId});
   const grant=await h.perform({operation:'grant',workspaceId});
   if(!handoff.success||!grant.success)throw Error('No grant');
   const access={workspaceId,grant:grant.grant!,epoch:handoff.workspace!.epoch};
   heldTrees=1;
   await expect(h.agent({...access,operation:'observe'})).resolves.toMatchObject({workspace:{observation:{text:'Ready'},epoch:access.epoch}});
   const start=f.native.sends.length;heldTrees=2;
   await expect(h.agent({...access,operation:'observe'})).rejects.toMatchObject({code:'observe-failed'});
   expect(f.native.sends.slice(start).map(f=>f.msg.method)).toEqual(['Runtime.evaluate','Page.getFrameTree','Page.getFrameTree']);
   expect(f.native.sends[start].msg.params.expression).toContain('const elements=[]');
   expect(f.closed).toBe(0);
   expect(await h.perform({operation:'status',workspaceId})).toMatchObject({workspace:{connection:'connected',owner:'agent',epoch:access.epoch,observation:null}});
   for(const id of lateIds)f.native.w.push({v:1,t:'msg',ch:1,msg:{id,result:{frameTree:{frame:{id:'late'}}}}});
   expect(await h.agent({...access,operation:'observe'})).toMatchObject({workspace:{observation:{text:'Ready'},epoch:access.epoch}});
  } finally {h.dispose();f.link.close();}
 },18000);
 test('without the inherited link a built-in page is refused, never discovered over HTTP',async()=>{
  const {host:h}=host(null);const original=globalThis.fetch;let fetched=0;globalThis.fetch=(async()=>{fetched++;throw Error('no');}) as any;
  try{await expect(h.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'page_1'})).rejects.toMatchObject({code:'target-lost',message:'Embedded browser link unavailable.'});expect(fetched).toBe(0);}
  finally{globalThis.fetch=original;h.dispose();}
 });
 test('strict parsers reject connect-owned that still carries a port, in the Workroom and the helpdesk protocol',()=>{
  expect(parseWorkroomBrowserRequest({operation:'connect-owned',sessionId:'s',targetId:'t',pageId:'p'})).toEqual({operation:'connect-owned',sessionId:'s',targetId:'t',pageId:'p'});
  for(const port of [9222,'9222',undefined])expect(()=>parseWorkroomBrowserRequest({operation:'connect-owned',sessionId:'s',targetId:'t',port,pageId:'p'})).toThrow('Unsupported browser operation.');
  const assist={operation:'assist-browser',runId:'run-0000000001'} as const;
  expect(parseAssistRequest({...assist,browser:{operation:'connect-owned',pageId:'p'}})).toEqual({...assist,browser:{operation:'connect-owned',pageId:'p'}});
  expect(()=>parseAssistRequest({...assist,browser:{operation:'connect-owned',port:9222,pageId:'p'}})).toThrow();
  expect(()=>parseAssistRequest({...assist,browser:{operation:'connect-owned'}})).toThrow();
 });
});

describe('the embedded engine opens no debugging port',()=>{
 const root=fileURLToPath(new URL('../',import.meta.url));
 /** Comments may explain what is gone; only code counts. A `//` right after `:` is a URL, not a comment. */
 const code=(path:string)=>readFileSync(path,'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:"])\/\/.*$/gm,'$1');
 const rust=(dir:string)=>readdirSync(join(root,dir)).filter(n=>n.endsWith('.rs')).map(n=>join(root,dir,n));
 test('no remote debugging port, TCP listener, remote-debugging switch or "port" JSON key in the native browser',()=>{
  const files=[...rust('native/workroom-browser/src'),...(existsSync(join(root,'native/workroom-browser/qa'))?rust('native/workroom-browser/qa'):[])];
  expect(files.some(f=>f.endsWith('/lib.rs'))).toBe(true);
  for(const file of files){const source=code(file);
   expect(source,file).not.toContain('remote_debugging_port');expect(source,file).not.toMatch(/TcpListener/);expect(source,file).not.toMatch(/remote-debugging/);
   expect(source,file).not.toMatch(/"port"\s*:/);
  }
  expect(code(join(root,'native/workroom-browser/src/lib.rs'))).not.toMatch(/struct\s+Runtime\s*\{[^}]*\bport\s*:/);
  expect(code(join(root,'src-tauri/src/workroom_browser.rs'))).not.toMatch(/"port"\s*:/);
 });
 test('the sidecar never discovers the native browser over HTTP',()=>{
  for(const file of ['src/workroomBrowserHost.ts','src/workroomBrowserNavigation.ts','src/workroomBrowserProtocol.ts','src/OwnedWorkroomBrowser.tsx','src/helpdeskAssistProtocol.ts','src/helpdeskAssistClient.ts']){
   const source=readFileSync(join(root,file),'utf8');expect(source,file).not.toContain('/json/version');expect(source,file).not.toMatch(/\bport\s*[?]?:\s*number/);
  }
 });
});

describe('the inherited DevTools socket',()=>{
 const root=fileURLToPath(new URL('../',import.meta.url));
 /** A software parent: one socket pair for the link (answering one `list`), one spare. It reports the frames it read. */
 const parent=`import json,os,socket,struct,subprocess,sys
parent,child=socket.socketpair();spare_parent,spare=socket.socketpair()
fd=child.fileno();other=spare.fileno();os.set_inheritable(fd,True);os.set_inheritable(other,True)
env=dict(os.environ,PORTMGR_WORKROOM_BROWSER_FD=str(fd),PORTMGR_BUNDLED_SIDECAR=sys.argv[2])
p=subprocess.Popen([sys.argv[1],str(fd),str(other)],pass_fds=(fd,other),env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE);child.close();spare.close();parent.settimeout(15)
def recv(n):
  b=b''
  while len(b)<n:
    c=parent.recv(n-len(b))
    if not c: return None
    b+=c
  return b
frames=[];h=recv(4)
if h:
  f=json.loads(recv(struct.unpack('>I',h)[0]));frames.append(f)
  out=json.dumps({'v':1,'t':'targets','req':f['req'],'targets':[{'targetId':'page_1','type':'page','url':'https://a.test/','title':'A'}]}).encode();parent.sendall(struct.pack('>I',len(out))+out)
  frames.append('eof' if recv(4) is None else 'more')
else: frames.append('eof')
out,err=p.communicate(timeout=20);print(json.dumps({'code':p.returncode,'stdout':out.decode(),'stderr':err.decode(),'frames':frames}))`;
 /** F_GETFD (1) through libSystem; FD_CLOEXEC is bit 1. Bun's own spawn closes extra descriptors, so a grandchild cannot
  * tell whether close-on-exec was set: the flag itself is read instead. */
 const flags=`import{dlopen}from'bun:ffi';const libc=dlopen('/usr/lib/libSystem.B.dylib',{fcntl:{args:['i32','i32'],returns:'i32'}});const flags=(d:number)=>libc.symbols.fcntl(d,1);`;
 type Run={code:number;stdout:string;stderr:string;frames:unknown[]};
 test.skipIf(process.platform!=='darwin')('protect() marks one socket close-on-exec once, and the bundled sidecar link works over it',()=>{
  const deadline=performance.now()+40_000,remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  const directory=mkdtempSync(join(tmpdir(),'agentstoz-devtools-link-'));
  try{
   const addon=join(directory,'agentstoz-api-sidecar-control-link.node');
   const built=spawnSync('/usr/bin/clang',['-std=c11','-O2','-Wall','-Wextra','-Werror','-bundle','-undefined','dynamic_lookup','-framework','Security','-framework','CoreFoundation','-lbsm','-I',join(root,'node_modules/node-api-headers/include'),join(root,'src-tauri/native/computer-use/PrivateLink/addon.c'),'-o',addon],{encoding:'utf8',timeout:remaining()});
   expect(built.status,built.stderr).toBe(0);
   const script=join(directory,'parent.py');writeFileSync(script,parent);
   // The addon alone: a non-socket is refused, the first socket is protected, any later call is refused.
   writeFileSync(join(directory,'protect.ts'),`${flags}const native=require(${JSON.stringify(addon)});const [fd,spare]=process.argv.slice(-2).map(Number) as [number,number];
    const out:unknown[]=[flags(fd),flags(spare)];for(const d of [1,fd,fd,spare,0])try{out.push(native.protect(d));}catch(e:any){out.push(e.code);}
    out.push(flags(fd),flags(spare));console.log(JSON.stringify(out));`);
   writeFileSync(join(directory,'protect.sh'),`#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(directory,'protect.ts'))} "$@"\n`,{mode:0o755});
   const direct=spawnSync('python3',[script,join(directory,'protect.sh'),'0'],{encoding:'utf8',timeout:remaining()});expect(direct.status,direct.stderr).toBe(0);
   const protectedRun=JSON.parse(direct.stdout.trim()) as Run;expect(protectedRun.code,protectedRun.stderr).toBe(0);
   expect(JSON.parse(protectedRun.stdout.trim())).toEqual([0,0,'invalid-private-socket',true,'private-socket-already-protected','private-socket-already-protected','invalid-private-socket',1,0]);
   // The bundled sidecar: the environment number is consumed, the descriptor is close-on-exec once the module loads,
   // and frames flow over it. Outside the bundled sidecar the descriptor is closed at once and no link exists.
   const module=fileURLToPath(new URL('../src/workroomNativeDevTools.ts',import.meta.url)),entry=join(directory,'probe.ts'),binary=join(directory,'probe');
   writeFileSync(entry,`${flags}const fd=Number(process.argv.at(-2));const before=flags(fd);
    const {inheritedWorkroomBrowserLink:link}=await import(${JSON.stringify(module)});
    const envRemoved=process.env.PORTMGR_WORKROOM_BROWSER_FD===undefined,after=flags(fd);
    let targets:unknown=null;try{targets=link?await link.list('session_a'):null;}catch(e){targets=String(e);}
    console.log(JSON.stringify({linked:!!link,envRemoved,before,after,targets}));link?.close();process.exit(0);`);
   const compiled=spawnSync(process.execPath,['build','--compile',entry,'--outfile',binary],{encoding:'utf8',timeout:Math.min(20000,remaining())});expect(compiled.status,compiled.stderr).toBe(0);
   const bundled=spawnSync('python3',[script,binary,'1'],{encoding:'utf8',timeout:remaining()});expect(bundled.status,bundled.stderr).toBe(0);
   const run=JSON.parse(bundled.stdout.trim()) as Run;expect(run.code,run.stderr).toBe(0);
   expect(JSON.parse(run.stdout.trim())).toEqual({linked:true,envRemoved:true,before:0,after:1,targets:[{targetId:'page_1',type:'page',url:'https://a.test/',title:'A'}]});
   expect(run.frames).toEqual([{v:1,t:'list',req:1,workroom:'session_a'},'eof']);
   const plain=spawnSync('python3',[script,binary,'0'],{encoding:'utf8',timeout:remaining()});expect(plain.status,plain.stderr).toBe(0);
   const refused=JSON.parse(plain.stdout.trim()) as Run;expect(refused.code,refused.stderr).toBe(0);
   expect(JSON.parse(refused.stdout.trim())).toEqual({linked:false,envRemoved:true,before:0,after:-1,targets:null});expect(refused.frames).toEqual(['eof']);
  }finally{rmSync(directory,{recursive:true,force:true});}
 },45000);
});
