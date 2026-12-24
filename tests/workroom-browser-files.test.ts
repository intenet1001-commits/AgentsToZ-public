import {describe,test,expect} from 'bun:test';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,symlinkSync,statSync,existsSync,realpathSync,rmSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkroomBrowserHost,downloadFileName,landedFile,uploadLooksSecret} from '../src/workroomBrowserHost';
import type {BrowserCdp} from '../src/workroomCdpTransport';
import {browserApprovalRequestId,browserControlDismissedInput,browserControlDismissStamp,browserControlView,browserFileSize,browserWaitDetails,receiptSentenceKey} from '../src/workroomBrowserPresentation';
import {workroomBrowserUiMessages} from '../src/workroomBrowserUiCopy';
import {APP_LANGUAGES} from '../src/i18n';

/** r8 — files and sign-in in the Workroom's built-in browser. A fake engine stands in for the native browser: it records
 * the two file commands (`AgentsToZ.download`, `DOM.setFileInputFiles`) and can save, fail or stall an approved download.
 * What CEF really does with them is checked by tests/workroom-browser-native.mjs. */
type Call={method:string;params:any;session?:string};
class Engine implements BrowserCdp{
 url='https://a.test/files';signIn=false;fileGone=false;
 download:'save'|'fail'|'refuse'|'stall'|'never'='save';frameUrl='';
 /** r9: the server's file name (Content-Disposition) the native browser lands the file under, beside the reserved path. */
 landAs='';
 events=new Set<(m:string,p:any,s?:string)=>void>();calls:Call[]=[];
 async send(method:string,params:any={},session?:string){
  this.calls.push({method,params,session});
  if(method==='Target.getTargets')return {targetInfos:[{targetId:'native_1',type:'page',title:'Files',url:this.url}]};
  if(method==='Target.getTargetInfo')return {targetInfo:{targetId:'native_1',type:'page',title:'Files',url:this.url}};
  if(method==='Target.attachToTarget')return {sessionId:'s:native_1'};
  if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'1'};
  if(method==='Page.getFrameTree')return {frameTree:{frame:{id:'frame:native_1',url:this.url},...(this.frameUrl?{childFrames:[{frame:{id:'frame:child_1',url:this.frameUrl}}]}:{})}};
  if(method==='Page.createIsolatedWorld')return {executionContextId:params.frameId==='frame:child_1'?8:7};
  if(method==='AgentsToZ.download'){
   if(this.download==='refuse')throw new Error('Browser unavailable.');
   const file=this.landAs?params.path.slice(0,params.path.lastIndexOf('/')+1)+this.landAs:params.path;
   // The native browser says when the approved file begins (and where it lands); `never` is an address that fails before that.
   if(this.download!=='never')this.emit('AgentsToZ.downloadStarted',{path:params.path,...(this.landAs?{file}:{})},'s:native_1');
   if(this.download==='save'){writeFileSync(file,'a,b\n1,2\n');setTimeout(()=>this.emit('AgentsToZ.downloadFinished',{path:params.path,file,state:'saved',bytes:8},'s:native_1'),1);}
   if(this.download==='fail')setTimeout(()=>this.emit('AgentsToZ.downloadFinished',{path:params.path,state:'failed',bytes:0},'s:native_1'),1);
   return {};
  }
  if(method==='Runtime.evaluate'){
   const e=String(params.expression);
   if(e==='document.readyState')return {result:{value:'complete'}};
   if(/\(\d+,\d+,"f1"\)$/.test(e))return {result:{value:JSON.stringify({url:this.frameUrl,title:'Widget',text:'WIDGET',signIn:false,elements:[{selector:'#widget-file',role:'file',name:'Widget file',frame:'f1'}],hostKeys:[],uncheckedHosts:0,iframes:0,scroll:{x:0,y:0,width:300,height:200,viewportWidth:300,viewportHeight:200}})}};
   if(/\(\d+,\d+,"main"\)$/.test(e))return {result:{value:JSON.stringify({url:this.url,title:'Files',text:'FILES',signIn:this.signIn,elements:[{selector:'#get',role:'button',name:'Get report'},{selector:'#file',role:'file',name:'첨부 파일'}],hostKeys:[],uncheckedHosts:0,iframes:this.frameUrl?1:0,scroll:{x:0,y:0,width:800,height:600,viewportWidth:800,viewportHeight:600}})}};
   if(e.includes('Observed file field unavailable'))return this.fileGone?{exceptionDetails:{text:'Uncaught',exception:{description:'Error: ATZ_REFUSED Observed file field unavailable'}}}:{result:{type:'object',objectId:'obj-1'}};
   return {result:{value:true}};
  }
  return {};
 }
 emit(m:string,p:any,s?:string){for(const fn of this.events)fn(m,p,s);}
 onEvent(fn:(m:string,p:any,s?:string)=>void){this.events.add(fn);return()=>{this.events.delete(fn);};}
 onClose(){}close(){}
 sent(method:string){return this.calls.filter(c=>c.method===method);}
}
async function setup(o:{source?:'owned'|'chrome';files?:boolean;url?:string;pick?:()=>Promise<string|null>}={}){
 const engine=new Engine();if(o.url)engine.url=o.url;
 const temp=realpathSync(mkdtempSync(join(tmpdir(),'atz-files-'))),project=join(temp,'project'),data=join(temp,'data');mkdirSync(join(project,'docs'),{recursive:true});mkdirSync(data);
 writeFileSync(join(project,'docs','report.pdf'),'PDF-CONTENT');writeFileSync(join(project,'.env'),'SECRET=1');writeFileSync(join(temp,'outside.txt'),'outside');
 symlinkSync(join(temp,'outside.txt'),join(project,'docs','link.txt'));
 let clock=1_793_622_000_000;
 const host=new WorkroomBrowserHost({runningSession:()=>({targetId:'project_a'}),profiles:()=>[{id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'P',accountLabel:null}],endpoint:async()=>'ws://127.0.0.1:1/devtools/browser/x',connect:async()=>engine,now:()=>clock,
  sleep:async ms=>{clock+=ms;await new Promise(r=>setTimeout(r,2));},...(o.files===false?{}:{files:{downloads:data,project:target=>target==='project_a'?project:null,...(o.pick?{pick:o.pick}:{})}})});
 const first=o.source==='chrome'?await host.perform({operation:'connect',sessionId:'session_a',targetId:'project_a',profileId:'chrome:Default'}):await host.perform({operation:'connect-owned',sessionId:'session_a',targetId:'project_a',pageId:'native_1'});
 if(!first.success)throw Error('connect');const workspaceId=first.workspace!.id;
 if(o.source==='chrome')await host.perform({operation:'select',workspaceId,pageId:'native_1',confirmProfile:true});
 const ready=await host.perform({operation:'resume',workspaceId});if(!ready.success)throw Error('resume');
 const g=await host.perform({operation:'grant',workspaceId});if(!g.success||!g.grant)throw Error('grant');
 const access={workspaceId,grant:g.grant,epoch:ready.workspace!.epoch};
 const status=async()=>{const r=await host.perform({operation:'status',workspaceId});if(!r.success)throw Error('status');return r.workspace!;};
 const observe=async()=>{const r=await host.agent({...access,operation:'observe'});if(!r.success)throw Error('observe');return r.workspace!.observation!;};
 const fails=async(request:Record<string,unknown>)=>{try{await host.agent({...access,...request});}catch(e){return e as Error&{code?:string};}throw Error('expected a refusal');};
 const allow=async(requestId:string)=>host.perform({operation:'approve',workspaceId,requestId});
 const choose=async(requestId:string)=>host.perform({operation:'choose-file',workspaceId,requestId});
 const advance=(ms:number)=>{clock+=ms;};
 return {engine,host,access,workspaceId,status,observe,fails,allow,choose,advance,temp,project,data,cleanup:()=>rmSync(temp,{recursive:true,force:true})};
}
const refuse=(s:Awaited<ReturnType<typeof setup>>,url='https://cdn.a.test/out/report.csv?token=abc',method='GET')=>s.engine.emit('AgentsToZ.downloadRefused',{url,method},'s:native_1');

describe('r8 download: the person allows each file; it lands in the session folder and is never opened',()=>{
 test('a refused download is asked for, shown to the person, approved once and saved with its whole address',async()=>{
  const s=await setup();
  try{
   await s.observe();refuse(s);
   // The AI is told the address without its query, as before.
   expect((await s.observe()).blocked).toEqual([{kind:'download',url:'https://cdn.a.test/out/report.csv'}]);
   const paused=await s.fails({operation:'download',requestId:'download_0001'});
   expect(paused.code).toBe('needs-confirmation');expect(paused.message).toContain('Nothing was saved');
   // Nothing reached the browser and no receipt was opened.
   expect(s.engine.sent('AgentsToZ.download')).toEqual([]);
   const waiting=(await s.status()).waiting!;
   expect(waiting.reason).toBe('file');
   expect(waiting.file).toEqual({requestId:'download_0001',kind:'download',name:'report.csv',origin:'https://cdn.a.test'});
   // Sending it again without the person changes nothing.
   expect((await s.fails({operation:'download',requestId:'download_0001'})).code).toBe('needs-confirmation');
   expect(s.engine.sent('AgentsToZ.download')).toEqual([]);
   expect((await s.allow('download_0001')).success).toBe(true);
   expect((await s.status()).waiting).toBeUndefined();
   const done=await s.host.agent({...s.access,operation:'download',requestId:'download_0001'});if(!done.success)throw Error();
   const sent=s.engine.sent('AgentsToZ.download');
   expect(sent).toHaveLength(1);expect(sent[0]!.session).toBe('s:native_1');
   const path=join(s.data,'workroom-browser-downloads','session_a','report.csv');
   expect(sent[0]!.params).toEqual({url:'https://cdn.a.test/out/report.csv?token=abc',path});
   const receipt=done.workspace!.receipt!;
   expect(receipt.id).toBe('download_0001');expect(receipt.state).toBe('completed');
   expect(receipt.file).toMatchObject({kind:'download',name:'report.csv',path,status:'saved',bytes:8});
   expect(receipt.file!.approvedAt).toBeGreaterThan(0);
   // Private, in a private folder; no execute bit.
   expect(statSync(path).mode&0o777).toBe(0o600);expect(statSync(join(s.data,'workroom-browser-downloads','session_a')).mode&0o777).toBe(0o700);
   // The agent answer never carries the bar's local state.
   expect(done.workspace!.waiting).toBeUndefined();expect(done.workspace!.activity).toBeUndefined();
   // The same requestId reads the receipt; it never downloads again.
   const again=await s.host.agent({...s.access,operation:'download',requestId:'download_0001'});
   expect(again.success&&again.workspace!.receipt!.file!.status).toBe('saved');expect(s.engine.sent('AgentsToZ.download')).toHaveLength(1);
   const read=await s.host.agent({...s.access,operation:'receipt',requestId:'download_0001'});
   expect(read.success&&read.workspace!.receipt!.file!.path).toBe(path);
   // The person's activity row names the file.
   expect((await s.status()).activity!.at(-1)).toMatchObject({action:'download',target:{role:'file',name:'report.csv'},state:'completed',file:{status:'saved'}});
   // The refused download was used once: another request finds none waiting.
   expect((await s.fails({operation:'download',requestId:'download_0002'})).message).toContain('No refused download is waiting');
  }finally{s.cleanup();}
 });
 test('an approval is for one request: another requestId, a takeover or time starts over',async()=>{
  const s=await setup();
  try{
   await s.observe();
   expect((await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'})).code).toBe('needs-confirmation');
   await s.allow('download_000a');
   // A different request does not inherit the 「허용」.
   expect((await s.fails({operation:'download',url:'https://a.test/b.zip',requestId:'download_000b'})).code).toBe('needs-confirmation');
   expect((await s.status()).waiting!.file).toMatchObject({requestId:'download_000b',name:'b.zip'});
   // The first one is no longer approved either: its pause was replaced.
   expect((await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'})).code).toBe('needs-confirmation');
   expect(s.engine.sent('AgentsToZ.download')).toEqual([]);
   // An approval older than five minutes starts over.
   await s.allow('download_000a');s.advance(301_000);
   expect((await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'})).code).toBe('needs-confirmation');
   // A stale 「허용」 for a request the bar no longer shows is refused.
   const stale=await s.host.perform({operation:'approve',workspaceId:s.workspaceId,requestId:'download_000b'}).catch(e=>e as Error&{code?:string});
   expect((stale as {code?:string}).code).toBe('workspace-changed');
   // A takeover ends the lease and the pause with it.
   await s.allow('download_000a');await s.host.perform({operation:'take',workspaceId:s.workspaceId});
   expect((await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'})).code).toBe('grant-unavailable');
   expect(s.engine.sent('AgentsToZ.download')).toEqual([]);
  }finally{s.cleanup();}
 });
 test('an address outside the handed-over site, a form download and a missing url are refused with nothing saved',async()=>{
  const s=await setup();
  try{
   await s.observe();
   expect((await s.fails({operation:'download',url:'https://evil.test/a.zip',requestId:'download_0001'})).code).toBe('origin-outside-grant');
   expect((await s.fails({operation:'download',requestId:'download_0002'})).message).toContain('No refused download is waiting');
   refuse(s,'https://a.test/export','POST');
   expect((await s.fails({operation:'download',requestId:'download_0003'})).message).toContain('form submission');
   refuse(s,'blob:https://a.test/7f1c','GET');
   expect((await s.fails({operation:'download',requestId:'download_0004'})).message).toContain('not a plain HTTP(S) file');
   expect((await s.status()).waiting).toBeUndefined();expect(s.engine.sent('AgentsToZ.download')).toEqual([]);
  }finally{s.cleanup();}
 });
 test('a download the browser did not start is rejected and blocks nothing; a failed one says so; a slow one says saving',async()=>{
  const s=await setup();
  try{
   const o=await s.observe();
   s.engine.download='refuse';
   await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'});await s.allow('download_000a');
   const refused=await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_000a'});
   expect(refused.message).toContain('Nothing was saved');
   const receipt=await s.host.agent({...s.access,operation:'receipt',requestId:'download_000a'});
   expect(receipt.success&&receipt.workspace!.receipt).toMatchObject({state:'rejected',file:{status:'failed'}});
   // Nothing is unknown: the next action is not blocked.
   const click=await s.host.agent({...s.access,operation:'click',selector:'#get',requestId:'click_after_01',observationId:o.id}).catch(e=>e as Error&{code?:string});
   expect((click as {code?:string}).code).not.toBe('take-control-first');
   s.engine.download='fail';
   await s.fails({operation:'download',url:'https://a.test/b.zip',requestId:'download_000b'});await s.allow('download_000b');
   const failed=await s.host.agent({...s.access,operation:'download',url:'https://a.test/b.zip',requestId:'download_000b'});
   expect(failed.success&&failed.workspace!.receipt).toMatchObject({state:'completed',file:{status:'failed'}});
   s.engine.download='stall';
   await s.fails({operation:'download',url:'https://a.test/c.zip',requestId:'download_000c'});await s.allow('download_000c');
   const slow=await s.host.agent({...s.access,operation:'download',url:'https://a.test/c.zip',requestId:'download_000c'});
   expect(slow.success&&slow.workspace!.receipt!.file!.status).toBe('saving');
   // The same requestId with the same url reads its receipt; with another url it is refused, never A's receipt for B.
   const same=await s.host.agent({...s.access,operation:'download',url:'https://a.test/c.zip',requestId:'download_000c'});
   expect(same.success&&same.workspace!.receipt!.file!.name).toBe('c.zip');
   expect((await s.fails({operation:'download',url:'https://a.test/other.zip',requestId:'download_000c'})).message).toContain('Request ID reused with different input');
   // r9: several approved downloads are saved at once (each allowed on its own), up to four; a fifth waits for one to end.
   for(const n of ['d','e','f']){
    const req={operation:'download',url:`https://a.test/${n}.zip`,requestId:`download_000${n}`};
    expect((await s.fails(req)).code).toBe('needs-confirmation');await s.allow(`download_000${n}`);
    const more=await s.host.agent({...s.access,...req});expect(more.success&&more.workspace!.receipt!.file).toMatchObject({status:'saving',name:`${n}.zip`});
   }
   await s.fails({operation:'download',url:'https://a.test/g.zip',requestId:'download_000g'}).then(e=>expect(e.message).toContain('4 approved downloads are still being saved'));
   expect((await s.status()).waiting).toBeUndefined();
   const path=slow.success?slow.workspace!.receipt!.file!.path:'';
   writeFileSync(path,'late');s.engine.emit('AgentsToZ.downloadFinished',{path,state:'saved',bytes:4},'s:native_1');
   const later=await s.host.agent({...s.access,operation:'receipt',requestId:'download_000c'});
   expect(later.success&&later.workspace!.receipt!.file).toMatchObject({status:'saved',bytes:4});
   // A finish for another path changes nothing.
   s.engine.emit('AgentsToZ.downloadFinished',{path:'/elsewhere',state:'failed',bytes:0},'s:native_1');
   expect((await s.status()).activity!.find(a=>a.id==='download_000c')!.file!.status).toBe('saved');
  }finally{s.cleanup();}
 });
 test('an approved download the browser never begins ends as failed, and the next download is accepted',async()=>{
  const s=await setup();
  try{
   s.engine.download='never';
   await s.fails({operation:'download',url:'https://a.test/gone.zip',requestId:'download_gone1'});await s.allow('download_gone1');
   const first=await s.host.agent({...s.access,operation:'download',url:'https://a.test/gone.zip',requestId:'download_gone1'});
   expect(first.success&&first.workspace!.receipt).toMatchObject({state:'completed',file:{status:'saving'}});
   s.advance(36_000);
   const later=await s.host.agent({...s.access,operation:'receipt',requestId:'download_gone1'});
   expect(later.success&&later.workspace!.receipt).toMatchObject({state:'completed',file:{status:'failed'}});
   expect((await s.status()).activity!.find(a=>a.id==='download_gone1')!.file!.status).toBe('failed');
   // Nothing is stuck: another file is asked for and saved.
   s.engine.download='save';
   const asked=await s.fails({operation:'download',url:'https://a.test/next.zip',requestId:'download_next2'});expect(asked.code).toBe('needs-confirmation');
   await s.allow('download_next2');
   const saved=await s.host.agent({...s.access,operation:'download',url:'https://a.test/next.zip',requestId:'download_next2'});
   expect(saved.success&&saved.workspace!.receipt!.file).toMatchObject({status:'saved'});
   // The person took the page before the file began: the same end, with no report from the browser.
   s.engine.download='never';
   await s.fails({operation:'download',url:'https://a.test/t.zip',requestId:'download_take1'});await s.allow('download_take1');
   await s.host.agent({...s.access,operation:'download',url:'https://a.test/t.zip',requestId:'download_take1'});
   await s.host.perform({operation:'take',workspaceId:s.workspaceId});
   expect((await s.status()).activity!.find(a=>a.id==='download_take1')!.file!.status).toBe('saving');
   s.advance(36_000);
   expect((await s.status()).activity!.find(a=>a.id==='download_take1')!.file!.status).toBe('failed');
  }finally{s.cleanup();}
  // A file that began is never timed out: a large one stays saving until the browser reports its end.
  const t=await setup();
  try{
   t.engine.download='stall';
   await t.fails({operation:'download',url:'https://a.test/big.zip',requestId:'download_big01'});await t.allow('download_big01');
   await t.host.agent({...t.access,operation:'download',url:'https://a.test/big.zip',requestId:'download_big01'});
   t.advance(600_000);
   expect((await t.status()).activity!.find(a=>a.id==='download_big01')!.file!.status).toBe('saving');
  }finally{t.cleanup();}
 });
 test('a name already in the folder is never overwritten, and a name is one safe path segment',async()=>{
  const s=await setup();
  try{
   await s.observe();
   for(const id of ['download_000a','download_000b']){
    await s.fails({operation:'download',url:'https://a.test/out/report.csv',requestId:id}).then(e=>expect(e.code).toBe('needs-confirmation'));
    await s.allow(id);
    const r=await s.host.agent({...s.access,operation:'download',url:'https://a.test/out/report.csv',requestId:id});
    // The same address under a new requestId is a new file, asked for again.
    expect(r.success&&r.workspace!.receipt!.file!.name).toBe(id==='download_000a'?'report.csv':'report (2).csv');
   }
   expect(existsSync(join(s.data,'workroom-browser-downloads','session_a','report (2).csv'))).toBe(true);
   expect(downloadFileName('https://a.test/a/b/%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf?x=1')).toBe('보고서.pdf');
   expect(downloadFileName('https://a.test/')).toBe('download');
   expect(downloadFileName('https://a.test/..%2F..%2Fetc%2Fpasswd')).toBe('_.._etc_passwd');
   expect(downloadFileName('https://a.test/.bashrc')).toBe('bashrc');
   expect(downloadFileName('https://a.test/a%00b%0A.sh')).toBe('a_b_.sh');
   // Capped in UTF-8 bytes (APFS allows 255), keeping the extension: 100 Hangul characters are 300 bytes.
   const long=downloadFileName('https://a.test/'+'x'.repeat(300)+'.bin');
   expect(Buffer.byteLength(long)).toBe(200);expect(long.endsWith('.bin')).toBe(true);
   const korean=downloadFileName('https://a.test/'+encodeURIComponent('가'.repeat(100))+'.pdf');
   expect(Buffer.byteLength(korean)).toBeLessThanOrEqual(200);expect(korean.endsWith('.pdf')&&korean.startsWith('가')).toBe(true);
  }finally{s.cleanup();}
 });
 test('without the built-in browser or a files root, nothing moves',async()=>{
  for(const o of [{source:'chrome' as const},{files:false}]){
   const s=await setup(o);
   try{
    const observed=await s.observe();
    expect((await s.fails({operation:'download',url:'https://a.test/a.zip',requestId:'download_0001'})).message).toContain('built-in browser');
    expect((await s.fails({operation:'upload',selector:'#file',path:join(s.project,'docs','report.pdf'),observationId:observed.id,requestId:'upload_00001'})).message).toContain('built-in browser');
    expect((await s.status()).waiting).toBeUndefined();
   }finally{s.cleanup();}
  }
 });
});

describe('r8 upload: one project file, the exact path shown, attached once',()=>{
 test('the person sees the real path and size; the approved file is attached to the observed field by reference',async()=>{
  const s=await setup();
  try{
   const o=await s.observe(),path=join(s.project,'docs','report.pdf');
   expect(o.elements.find(e=>e.selector==='#file')).toEqual({selector:'#file',role:'file',name:'첨부 파일'});
   const request={operation:'upload',selector:'#file',path,observationId:o.id,requestId:'upload_00001'};
   const paused=await s.fails(request);
   expect(paused.code).toBe('needs-confirmation');expect(paused.message).toContain('Nothing was attached');
   expect(s.engine.sent('DOM.setFileInputFiles')).toEqual([]);
   const waiting=(await s.status()).waiting!;
   expect(waiting.reason).toBe('file');
   expect(waiting.file).toEqual({requestId:'upload_00001',kind:'upload',name:'report.pdf',origin:'https://a.test',path,bytes:11});
   await s.allow('upload_00001');
   const done=await s.host.agent({...s.access,...request});if(!done.success)throw Error();
   const set=s.engine.sent('DOM.setFileInputFiles');
   expect(set).toHaveLength(1);expect(set[0]!.params).toEqual({files:[path],objectId:'obj-1'});expect(set[0]!.session).toBe('s:native_1');
   // The node came from the observation's own reference, never from a selector query.
   const lookup=s.engine.sent('Runtime.evaluate').find(c=>String(c.params.expression).includes('Observed file field unavailable'))!;
   expect(lookup.params.returnByValue).toBe(false);expect(String(lookup.params.expression)).toContain('__atzElements?.get("#file")');expect(String(lookup.params.expression)).not.toContain('querySelector');
   expect(done.workspace!.receipt).toMatchObject({id:'upload_00001',state:'completed',file:{kind:'upload',name:'report.pdf',path,bytes:11,status:'attached'}});
   // A fresh observation came back, as after any action.
   expect(done.workspace!.observation?.id).toBeDefined();expect(done.workspace!.observation!.id).not.toBe(o.id);
   expect((await s.status()).activity!.at(-1)).toMatchObject({action:'upload',target:{role:'file',name:'report.pdf'},state:'completed'});
   // Same requestId again: the receipt, not a second attach.
   await s.host.agent({...s.access,...request});expect(s.engine.sent('DOM.setFileInputFiles')).toHaveLength(1);
  }finally{s.cleanup();}
 });
 test('only a regular project file that is not a secret, on a file field, and unchanged since the approval',async()=>{
  const s=await setup();
  try{
   const o=await s.observe(),base={operation:'upload',selector:'#file',observationId:o.id};
   expect((await s.fails({...base,path:join(s.temp,'outside.txt'),requestId:'upload_00001'})).message).toContain('inside this Workroom\'s project folder');
   // A link inside the project that points outside it is outside it.
   expect((await s.fails({...base,path:join(s.project,'docs','link.txt'),requestId:'upload_00002'})).message).toContain('inside this Workroom\'s project folder');
   expect((await s.fails({...base,path:join(s.project,'docs','..','..','outside.txt'),requestId:'upload_00003'})).message).toContain('inside this Workroom\'s project folder');
   expect((await s.fails({...base,path:join(s.project,'.env'),requestId:'upload_00004'})).message).toContain('looks like a secret');
   expect((await s.fails({...base,path:join(s.project,'docs'),requestId:'upload_00005'})).message).toContain('not a regular file');
   expect((await s.fails({...base,path:join(s.project,'docs','missing.pdf'),requestId:'upload_00006'})).message).toContain('does not exist');
   expect((await s.fails({...base,selector:'#get',path:join(s.project,'docs','report.pdf'),requestId:'upload_00007'})).message).toContain('observed file field');
   expect((await s.fails({...base,observationId:'stale',path:join(s.project,'docs','report.pdf'),requestId:'upload_00008'})).code).toBe('stale-observation');
   expect((await s.status()).waiting).toBeUndefined();
   // Changed after the person approved it: refused, and nothing is attached.
   const path=join(s.project,'docs','report.pdf'),request={...base,path,requestId:'upload_00009'};
   expect((await s.fails(request)).code).toBe('needs-confirmation');await s.allow('upload_00009');
   writeFileSync(path,'DIFFERENT CONTENT NOW');utimesSync(path,new Date(),new Date(Date.now()+5000));
   expect((await s.fails(request)).message).toContain('changed after it was approved');
   expect(s.engine.sent('DOM.setFileInputFiles')).toEqual([]);
   // A field that went away after the approval: rejected, nothing unknown.
   const fresh={...base,path,requestId:'upload_00010'};
   expect((await s.fails(fresh)).code).toBe('needs-confirmation');await s.allow('upload_00010');s.engine.fileGone=true;
   expect((await s.fails(fresh)).code).toBe('stale-observation');
   const receipt=await s.host.agent({...s.access,operation:'receipt',requestId:'upload_00010'});
   expect(receipt.success&&receipt.workspace!.receipt!.state).toBe('rejected');
   expect(s.engine.sent('DOM.setFileInputFiles')).toEqual([]);
  }finally{s.cleanup();}
 });
 test('a file field inside another site\'s frame names that frame\'s site, not the page\'s',async()=>{
  const s=await setup();
  try{
   s.engine.frameUrl='https://widget.other.io/embed?x=1';
   const o=await s.observe();
   expect(o.frames).toMatchObject([{ref:'f1',crossOrigin:true}]);
   const request={operation:'upload',selector:'#widget-file',frame:'f1',path:join(s.project,'docs','report.pdf'),requestId:'upload_frame01',observationId:o.id};
   const asked=await s.fails(request);expect(asked.code).toBe('needs-confirmation');
   expect((await s.status()).waiting!.file).toMatchObject({kind:'upload',origin:'https://widget.other.io',path:join(s.project,'docs','report.pdf')});
   // The main document's own field still names the page's site.
   const main=await s.fails({operation:'upload',selector:'#file',path:join(s.project,'docs','report.pdf'),requestId:'upload_main001',observationId:o.id});expect(main.code).toBe('needs-confirmation');
   expect((await s.status()).waiting!.file!.origin).toBe('https://a.test');
   // A frame with no site to show is the person's to attach in.
   s.engine.frameUrl='about:blank';
   const o2=await s.observe();
   const blank=await s.fails({operation:'upload',selector:'#widget-file',frame:'f1',path:join(s.project,'docs','report.pdf'),requestId:'upload_blank01',observationId:o2.id});
   expect(blank.message).toContain('request-human');expect(s.engine.sent('DOM.setFileInputFiles')).toHaveLength(0);
  }finally{s.cleanup();}
 });
 test('a stale action and a passive phone read preserve the observation an upload approval names',async()=>{
  const s=await setup();
  try{
   const o=await s.observe(),request={operation:'upload',selector:'#file',path:join(s.project,'docs','report.pdf'),requestId:'upload_hold_01',observationId:o.id};
   expect((await s.fails(request)).code).toBe('needs-confirmation');
   const stale=await s.fails({operation:'hover',selector:'#get',requestId:'upload_hold_hover',observationId:'older-observation'});
   expect(stale.code).toBe('stale-observation');
   expect('workspace' in stale?stale.workspace:undefined).toBeUndefined();
   expect((await s.status()).waiting?.file?.requestId).toBe(request.requestId);
   const phone=await s.host.mobileAgent(s.workspaceId,s.access.epoch,{operation:'observe'},{active:()=>true,beforeEffect:async()=>{}});
   expect(phone.success&&phone.workspace?.observation?.id).toBe(o.id);
   expect(s.engine.sent('DOM.setFileInputFiles')).toHaveLength(0);
   expect((await s.allow(request.requestId)).success).toBe(true);
   const applied=await s.host.agent({...s.access,...request});
   expect(applied.success&&applied.workspace?.receipt?.state).toBe('completed');
   await s.host.agent({...s.access,...request});
   expect(s.engine.sent('DOM.setFileInputFiles')).toHaveLength(1);
  }finally{s.cleanup();}
 });
 test('secret-looking names are the person\'s to attach',()=>{
  for(const name of ['.env','.env.local','config/.env.production','keys/server.pem','id_rsa','id_ed25519.pub','.git/config','.ssh/known_hosts','deploy/.npmrc','a/credentials.json','.agent-memory/CORE.md'])expect(uploadLooksSecret(name),name).toBe(true);
  for(const name of ['docs/report.pdf','src/env.ts','README.md','images/key-visual.png','data/environment.csv'])expect(uploadLooksSecret(name),name).toBe(false);
 });
});

describe('r8 sign-in: the AI is told a password field is there, and how the sign-in can happen without it',()=>{
 test('observation.signIn, the route of a sign-in request, and the way back after the person signs in',async()=>{
  const s=await setup();
  try{
   expect((await s.observe()).signIn).toBeUndefined();
   s.engine.signIn=true;
   const o=await s.observe();expect(o.signIn).toBe(true);
   // The password field itself is never an element.
   expect(o.elements.some(e=>/password/i.test(e.role+e.name))).toBe(false);
   const asked=await s.host.agent({...s.access,operation:'request-human',reason:'login',note:'관리자 계정으로 로그인해 주세요'});
   expect(asked.success&&asked.signIn).toEqual({origin:'https://a.test',passwordField:true,route:'person'});
   expect(asked.success&&asked.workspace!.waiting).toBeUndefined();
   expect((await s.status()).waiting).toMatchObject({reason:'login',note:'관리자 계정으로 로그인해 주세요'});
   // The person takes the page to sign in: the lease ends, and the bar remembers why.
   const taken=await s.host.perform({operation:'take',workspaceId:s.workspaceId});
   expect(taken.success&&taken.workspace!.owner).toBe('human');expect(taken.success&&taken.workspace!.returnTo?.reason).toBe('login');
   expect((await s.fails({operation:'observe'})).code).toBe('grant-unavailable');
   // Handing it back clears the reminder; the AI gets a new epoch and never sees the local field.
   const back=await s.host.perform({operation:'resume',workspaceId:s.workspaceId});
   expect(back.success&&back.workspace!.returnTo).toBeUndefined();expect(back.success&&back.workspace!.epoch).toBeGreaterThan(s.access.epoch);
   const g=await s.host.perform({operation:'grant',workspaceId:s.workspaceId});if(!g.success||!back.success)throw Error();
   const again=await s.host.agent({workspaceId:s.workspaceId,grant:g.grant!,epoch:back.workspace!.epoch,operation:'observe'});
   expect(again.success&&'returnTo' in again.workspace!).toBe(false);
   // A takeover that was not for a sign-in leaves no reminder.
   const plain=await s.host.perform({operation:'take',workspaceId:s.workspaceId});expect(plain.success&&plain.workspace!.returnTo).toBeUndefined();
  }finally{s.cleanup();}
 });
 test('only the sign-in site of a CLI account has a vault route',async()=>{
  const s=await setup({url:'https://claude.ai/login'});
  try{
   await s.observe();
   const asked=await s.host.agent({...s.access,operation:'request-human',reason:'login'});
   expect(asked.success&&asked.signIn).toEqual({origin:'https://claude.ai',passwordField:false,route:'vault',agent:'claude'});
   // Another reason carries no sign-in answer.
   const t=await setup();
   try{await t.observe();const other=await t.host.agent({...t.access,operation:'request-human',reason:'captcha'});expect(other.success&&other.signIn).toBeUndefined();}finally{t.cleanup();}
  }finally{s.cleanup();}
 });
 test('every script the host sent in these flows compiles',async()=>{
  const s=await setup();
  try{
   const o=await s.observe(),path=join(s.project,'docs','report.pdf'),request={operation:'upload',selector:'#file',path,observationId:o.id,requestId:'upload_00001'};
   await s.fails(request);await s.allow('upload_00001');await s.host.agent({...s.access,...request});
   const all=s.engine.sent('Runtime.evaluate').map(c=>String(c.params.expression));expect(all.length).toBeGreaterThan(2);
   for(const x of all)expect(()=>new Function(x),x.slice(0,80)).not.toThrow();
   // The observation script lists a file field (also a hidden one) and never a password field.
   const snapshot=all.find(x=>x.includes('const elements=[]'))!;
   expect(snapshot).toContain("const isFile=e.matches('input[type=file]')");expect(snapshot).toContain("role:isFile?'file':");
   expect(snapshot).toContain("!e.matches('input[type=password]')");expect(snapshot).toContain('signIn=true');
  }finally{s.cleanup();}
 });
});

describe('r8 bar: what the person reads before allowing a file',()=>{
 const base={owner:'agent' as const,source:'owned' as const,connection:'connected' as const};
 test('a paused file says its name, offers 「허용」 first and 「직접 하기」 beside it, and shows its facts',()=>{
  const download={reason:'file' as const,note:'report.csv',file:{requestId:'d1',kind:'download' as const,name:'report.csv',origin:'https://cdn.a.test'},at:10};
  const view=browserControlView({...base,waiting:download});
  expect(view.message).toMatchObject({kind:'waiting',textKey:'fileDownload',params:{target:'report.csv'}});
  expect(view.primary).toMatchObject({action:'approve',labelKey:'approveAction',primary:true});
  expect(view.secondary).toMatchObject({action:'take',labelKey:'takeOver'});
  expect(browserWaitDetails(download)).toEqual({note:'',page:null,file:{kind:'download',origin:'https://cdn.a.test',path:'',bytes:null,pick:false}});
  const upload={reason:'file' as const,note:'report.pdf',file:{requestId:'u1',kind:'upload' as const,name:'report.pdf',origin:'https://a.test',path:'/p/docs/report.pdf',bytes:2048},at:10};
  expect(browserControlView({...base,waiting:upload}).message).toMatchObject({textKey:'fileUpload',params:{target:'report.pdf'}});
  expect(browserWaitDetails(upload)!.file).toEqual({kind:'upload',origin:'https://a.test',path:'/p/docs/report.pdf',bytes:2048,pick:false});
  // The person holding the page has nothing to allow: an ordinary file wait keeps its old sentence and verb.
  expect(browserControlView({...base,waiting:{reason:'file',at:10}}).message).toMatchObject({textKey:'file'});
  expect(browserControlView({...base,waiting:{reason:'file',at:10}}).primary).toMatchObject({action:'take'});
  expect(browserFileSize(0)).toBe('0 B');expect(browserFileSize(2048)).toBe('2.0 KB');expect(browserFileSize(5*1024*1024)).toBe('5.0 MB');expect(browserFileSize(300*1024*1024)).toBe('300 MB');
  expect(receiptSentenceKey({state:'completed',action:'download'})).toBe('downloadDone');expect(receiptSentenceKey({state:'completed',action:'upload'})).toBe('uploadDone');
 });
 test('after a takeover for a sign-in the bar says how the AI gets the page back, and sends nothing',()=>{
  const view=browserControlView({owner:'human',source:'owned',connection:'connected',returnTo:{reason:'login',at:5}});
  expect(view.message).toMatchObject({kind:'notice',group:'waiting',textKey:'signInReturn',dismissible:true});
  expect(view.primary).toMatchObject({action:'handoff'});
  expect(browserControlView({owner:'human',source:'owned',connection:'connected'}).message.kind).toBe('owner');
 });
 test('the sign-in note closes, and what it covered shows next; 「허용」 is wired from a paused file as from a paused action',()=>{
  const input={owner:'human' as const,source:'owned' as const,connection:'connected' as const,returnTo:{reason:'login' as const,at:5},fileNotice:true};
  const full=browserControlView(input);expect(full.message.textKey).toBe('signInReturn');
  const closed=browserControlView(browserControlDismissedInput(input));
  expect(closed.message.textKey).not.toBe('signInReturn');expect(closed.message.kind).toBe('owner');
  // A later sign-in takeover is a new note.
  expect(browserControlDismissStamp(input,full)).toBe('5');expect(browserControlDismissStamp({...input,returnTo:{reason:'login',at:9}},full)).toBe('9');
  expect(browserApprovalRequestId({file:{requestId:'d1',kind:'download',name:'a.csv',origin:'https://a.test'}})).toBe('d1');
  expect(browserApprovalRequestId({})).toBeNull();expect(browserApprovalRequestId(null)).toBeNull();
  // Both surfaces that show the bar take their approve verb from that one function.
  for(const file of ['BrowserHubPanel.tsx','WorkroomBrowserFrame.tsx'])expect(readFileSync(join(import.meta.dir,'..','src',file),'utf8')).toContain('approve:browserApprovalRequestId(workspace.waiting)?');
  expect(readFileSync(join(import.meta.dir,'..','src','WorkroomBrowserFrameControl.tsx'),'utf8')).toContain('browserControlView(browserControlDismissedInput(input))');
 });
 test('every language has the new sentences, with the file name where the sentence names it',()=>{
  for(const lang of APP_LANGUAGES.map(item=>item.id)){
   const ui=workroomBrowserUiMessages[lang];
   for(const key of ['fileDownload','fileUpload'] as const)expect(ui.waiting[key],`${lang}.${key}`).toContain('{target}');
   for(const key of ['fileSite','filePath','fileSize','fileSizeUnknown','fileLands','fileOnce','signInReturn'] as const)expect(ui.waiting[key].length,`${lang}.${key}`).toBeGreaterThan(1);
   for(const key of ['downloadDone','uploadDone'] as const)expect(ui.activity[key],`${lang}.${key}`).toContain('{target}');
   expect(ui.activity.actingFile.length).toBeGreaterThan(1);
  }
 });
});

describe('r9 files: the server names the file, several downloads, and a file the person chooses',()=>{
 test('a download lands under the server\'s name (Content-Disposition) beside the reserved one, never outside its folder',async()=>{
  const s=await setup();
  try{
   await s.observe();s.engine.landAs='quarterly report.csv';
   await s.fails({operation:'download',url:'https://a.test/export?id=7',requestId:'download_cd001'});
   expect((await s.status()).waiting!.file!.name).toBe('export');
   await s.allow('download_cd001');
   const done=await s.host.agent({...s.access,operation:'download',url:'https://a.test/export?id=7',requestId:'download_cd001'});if(!done.success)throw Error();
   const folder=join(s.data,'workroom-browser-downloads','session_a'),landed=join(folder,'quarterly report.csv');
   expect(s.engine.sent('AgentsToZ.download')[0]!.params.path).toBe(join(folder,'export'));
   expect(done.workspace!.receipt!.file).toMatchObject({name:'quarterly report.csv',path:landed,status:'saved'});
   expect(statSync(landed).mode&0o777).toBe(0o600);
   expect((await s.status()).activity!.at(-1)).toMatchObject({target:{role:'file',name:'quarterly report.csv'}});
   // A landing place the native side could not have chosen (another folder, a hidden name) is not believed.
   expect(landedFile(join(folder,'a'),join(folder,'b.csv'))).toBe(join(folder,'b.csv'));
   for(const bad of [join(s.data,'b.csv'),join(folder,'.b'),join(folder,'x','b.csv'),folder+'/',7,join(folder,'a\nb')])expect(landedFile(join(folder,'a'),bad)).toBeNull();
  }finally{s.cleanup();}
 });
 test('each refused download can be named by the address the AI was shown; each is used once and allowed on its own',async()=>{
  const s=await setup();
  try{
   await s.observe();
   refuse(s,'https://cdn.a.test/out/a.csv?token=1');refuse(s,'https://cdn.a.test/out/b.csv?token=2');
   expect((await s.observe()).blocked).toEqual([{kind:'download',url:'https://cdn.a.test/out/a.csv'},{kind:'download',url:'https://cdn.a.test/out/b.csv'}]);
   // The older one by the address shown (no query): its whole address is what is saved, though it is another site.
   const a={operation:'download',url:'https://cdn.a.test/out/a.csv',requestId:'download_ra001'};
   expect((await s.fails(a)).code).toBe('needs-confirmation');expect((await s.status()).waiting!.file).toMatchObject({name:'a.csv',origin:'https://cdn.a.test'});
   // A newer refusal while it waits does not change what the person is allowing.
   refuse(s,'https://cdn.a.test/out/c.csv?token=3');
   await s.allow('download_ra001');expect((await s.host.agent({...s.access,...a})).success).toBe(true);
   expect(s.engine.sent('AgentsToZ.download').at(-1)!.params.url).toBe('https://cdn.a.test/out/a.csv?token=1');
   // Without url: the newest one left (c), then b.
   for(const [id,name] of [['download_rn002','c.csv'],['download_rn003','b.csv']] as const){
    expect((await s.fails({operation:'download',requestId:id})).code).toBe('needs-confirmation');expect((await s.status()).waiting!.file!.name).toBe(name);
    await s.allow(id);const r=await s.host.agent({...s.access,operation:'download',requestId:id});expect(r.success&&r.workspace!.receipt!.file).toMatchObject({name,status:'saved'});
   }
   expect(s.engine.sent('AgentsToZ.download').map(c=>c.params.url)).toEqual(['https://cdn.a.test/out/a.csv?token=1','https://cdn.a.test/out/c.csv?token=3','https://cdn.a.test/out/b.csv?token=2']);
   expect((await s.fails({operation:'download',requestId:'download_rn004'})).message).toContain('No refused download is waiting');
   // An address on another site that the page never tried is still refused.
   expect((await s.fails({operation:'download',url:'https://cdn.a.test/out/z.csv',requestId:'download_rz005'})).code).toBe('origin-outside-grant');
  }finally{s.cleanup();}
 });
 test('an upload with no path waits for the person to choose the file in the bar; only their choice is attached',async()=>{
  let next:string|null=null,asked=0;const s=await setup({pick:async()=>{asked++;return next;}});
  try{
   const o=await s.observe(),request={operation:'upload',selector:'#file',observationId:o.id,requestId:'upload_pick01'};
   const paused=await s.fails(request);expect(paused.code).toBe('needs-confirmation');expect(paused.message).toContain('파일 고르기');
   const waiting=(await s.status()).waiting!;
   expect(waiting.file).toEqual({requestId:'upload_pick01',kind:'upload',name:'',origin:'https://a.test',pick:true});
   // Plain 「허용」 cannot stand in for a choice; a cancelled chooser leaves it waiting.
   expect(((await s.allow('upload_pick01').catch(e=>e)) as Error).message).toContain('Choose the file');
   expect((await s.choose('upload_pick01')).success).toBe(true);expect(asked).toBe(1);expect((await s.status()).waiting!.file!.pick).toBe(true);
   expect((await s.fails(request)).code).toBe('needs-confirmation');expect(s.engine.sent('DOM.setFileInputFiles')).toEqual([]);
   // The person picks a file outside the project: that one, by its real path, is attached once.
   next=join(s.temp,'outside.txt');expect((await s.choose('upload_pick01')).success).toBe(true);expect((await s.status()).waiting).toBeUndefined();
   const done=await s.host.agent({...s.access,...request});if(!done.success)throw Error();
   expect(s.engine.sent('DOM.setFileInputFiles').map(c=>c.params.files)).toEqual([[join(s.temp,'outside.txt')]]);
   expect(done.workspace!.receipt).toMatchObject({state:'completed',file:{kind:'upload',name:'outside.txt',path:join(s.temp,'outside.txt'),bytes:7,status:'attached'}});
   await s.host.agent({...s.access,...request});expect(s.engine.sent('DOM.setFileInputFiles')).toHaveLength(1);
   // A path the AI names outside the project is still refused outright; it is told to leave path out instead.
   const o2=await s.observe();
   const outside=await s.fails({operation:'upload',selector:'#file',path:join(s.temp,'outside.txt'),observationId:o2.id,requestId:'upload_pick02'});
   expect(outside.message).toContain('project folder');expect(outside.message).toContain('leave out path');expect((await s.status()).waiting).toBeUndefined();
  }finally{s.cleanup();}
 });
 test('the person may point a named upload at another file; a chosen file that changes, a folder or a stale choice attaches nothing',async()=>{
  let next:string|null=null;const s=await setup({pick:async()=>next});
  try{
   const o=await s.observe(),request={operation:'upload',selector:'#file',path:join(s.project,'docs','report.pdf'),observationId:o.id,requestId:'upload_other1'};
   expect((await s.fails(request)).code).toBe('needs-confirmation');
   next=join(s.project,'docs');expect(((await s.choose('upload_other1').catch(e=>e)) as Error).message).toContain('regular file');
   const other=join(s.temp,'other.txt');writeFileSync(other,'other!');next=other;
   expect((await s.choose('upload_other1')).success).toBe(true);
   // Changed after it was chosen: refused, nothing attached.
   writeFileSync(other,'changed content');utimesSync(other,new Date(),new Date(Date.now()+5000));
   expect((await s.fails(request)).message).toContain('changed or is gone');expect(s.engine.sent('DOM.setFileInputFiles')).toEqual([]);
   // A choice for a request the bar no longer shows is refused.
   expect(((await s.choose('upload_other1').catch(e=>e)) as {code?:string}).code).toBe('workspace-changed');
   // Without a chooser on this host, an upload must name a project file.
   const plain=await setup();
   try{const p=await plain.observe();expect((await plain.fails({operation:'upload',selector:'#file',observationId:p.id,requestId:'upload_nopick'})).message).toContain('cannot show a file chooser');}finally{plain.cleanup();}
  }finally{s.cleanup();}
 });
 test('the bar offers 「파일 고르기」 for a pick, and every language has its words',()=>{
  const base={owner:'agent' as const,source:'owned' as const,connection:'connected' as const,hasPage:true,lang:'ko' as const};
  const pick={reason:'file' as const,note:'',file:{requestId:'u9',kind:'upload' as const,name:'',origin:'https://a.test',pick:true as const},at:10};
  const view=browserControlView({...base,waiting:pick});
  expect(view.message).toMatchObject({textKey:'filePick'});expect(view.primary).toMatchObject({action:'pick-file',labelKey:'filePickAction'});
  expect(view.secondary).toMatchObject({action:'take'});
  expect(browserWaitDetails(pick)!.file).toEqual({kind:'upload',origin:'https://a.test',path:'',bytes:null,pick:true});
  expect(browserApprovalRequestId(pick)).toBe('u9');
  for(const lang of APP_LANGUAGES.map(item=>item.id)){const w=workroomBrowserUiMessages[lang].waiting;for(const key of ['filePick','filePickAction','filePickOther'] as const)expect(w[key].length).toBeGreaterThan(0);}
 });
});
describe('r9 file chooser: only the native chooser names the file',()=>{
 test('macOS opens osascript choose file, bounded; a cancel or anything that is not one absolute path is no file',async()=>{
  const {workroomBrowserFileChooser,WORKROOM_BROWSER_PICK_MS}=await import('../src/workroomBrowserFilePicker');
  expect(workroomBrowserFileChooser('linux')).toBeUndefined();expect(workroomBrowserFileChooser('win32')).toBeUndefined();
  const seen:any[]=[];let out='';
  const chooser=workroomBrowserFileChooser('darwin',options=>{seen.push(options);return {stdout:new Response(out).body!,exited:Promise.resolve(0)};})!;
  out='/Users/me/Desktop/계약서.pdf\n';expect(await chooser()).toBe('/Users/me/Desktop/계약서.pdf');
  expect(seen[0].cmd[0]).toBe('osascript');expect(seen[0].cmd.join(' ')).toContain('choose file');expect(seen[0].timeout).toBe(WORKROOM_BROWSER_PICK_MS);
  expect(WORKROOM_BROWSER_PICK_MS).toBeLessThan(85_000);
  for(const bad of ['','relative/a.txt','/a\n/b']){out=bad;expect(await chooser()).toBeNull();}
 });
});
