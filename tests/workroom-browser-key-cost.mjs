// r4 fix: the element-key format's effect alone. The same F13 bench pages, in one real headless Chrome (disposable profile,
// local fixture server only), are observed once by the base host (c9eeaef17, before the compact keys) and once by this
// host. Nothing else differs — no scripted agent, no call counts — so the bytes below are what the key format changes per
// observation. Run: bun tests/workroom-browser-key-cost.mjs [baseRef]   (prints JSON; writes nothing outside a temp dir)
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {WorkroomCdpTransport,parseChromeActivePort} from '../src/workroomCdpTransport.ts';
import {benchRoute,freshBenchState} from './fixtures/workroom-browser-bench-sites.mjs';
const repo=resolve(import.meta.dir,'..'),baseRef=process.argv[2]??'c9eeaef17';
// The base host is loaded from git beside the current one so its relative imports resolve; removed in finally.
const basePath=join(repo,'src',`.workroomBrowserHost.keycost-${process.pid}.ts`);
const shown=Bun.spawnSync(['git','show',`${baseRef}:src/workroomBrowserHost.ts`],{cwd:repo});assert.equal(shown.exitCode,0,`git show ${baseRef} failed`);
const PAGES=['/bench/login','/bench/search','/bench/spa/orders','/bench/editor','/bench/files','/bench/table','/bench/feed','/bench/frames','/bench/dialogs','/bench/menu','/bench/upload','/bench/newtab'];
const root=await mkdtemp(join(tmpdir(),'atz-key-cost-'));const state=freshBenchState();
const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){return (await benchRoute(req,state))??new Response('not found',{status:404});}});
let chrome,raw;const hosts=[];
try{
 await writeFile(basePath,shown.stdout);
 const [{WorkroomBrowserHost:Base},{WorkroomBrowserHost:Current}]=await Promise.all([import(basePath),import('../src/workroomBrowserHost.ts')]);
 chrome=spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',[`--user-data-dir=${root}`,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--use-mock-keychain','about:blank'],{stdio:'ignore'});
 let endpoint;for(let i=0;i<150;i++){try{endpoint=parseChromeActivePort(await readFile(join(root,'DevToolsActivePort'),'utf8'));break;}catch{await Bun.sleep(100);}}
 assert(endpoint,'Chrome did not start');raw=await WorkroomCdpTransport.connect(endpoint);
 const profile={id:'chrome:Default',browserId:'chrome',browserName:'Chrome',profileDirectory:'Default',profileName:'Disposable',accountLabel:null};
 const make=Host=>{const h=new Host({runningSession:()=>({targetId:'project_test'}),profiles:()=>[profile],endpoint:async()=>endpoint});hosts.push(h);return h;};
 const measure=async(host,pageId,label)=>{
  let r=await host.perform({operation:'connect',sessionId:'session_'+label,targetId:'project_test',profileId:profile.id});const workspaceId=r.workspace.id;
  try{await host.perform({operation:'select',workspaceId,pageId,confirmProfile:true});r=await host.perform({operation:'resume',workspaceId});
   const g=await host.perform({operation:'grant',workspaceId});const o=(await host.agent({workspaceId,grant:g.grant,epoch:r.workspace.epoch,operation:'observe'})).workspace.observation;
   const els=o.elements; // frame elements are in it too, marked with `frame`
   return {observationBytes:JSON.stringify(o).length,elements:els.length,selectorBytes:els.reduce((n,e)=>n+JSON.stringify(e.selector).length,0)};
  }finally{await host.perform({operation:'detach',workspaceId}).catch(()=>{});}
 };
 const base=make(Base),current=make(Current),rows=[];
 for(const path of PAGES){
  const url=`http://127.0.0.1:${server.port}${path}`;const {targetId}=await raw.send('Target.createTarget',{url});
  try{
   for(let i=0;i<100;i++){if((await raw.send('Target.getTargets')).targetInfos.some(t=>t.targetId===targetId&&t.url===url))break;await Bun.sleep(50);}
   if(path==='/bench/feed'){const {sessionId}=await raw.send('Target.attachToTarget',{targetId,flatten:true});
    // Load the whole feed (100 posts) the way the bench's scroll does, so both hosts see the same long page.
    for(let i=0;i<30;i++){const n=(await raw.send('Runtime.evaluate',{expression:'scrollTo(0,document.body.scrollHeight);document.querySelectorAll("article").length',returnByValue:true},sessionId)).result.value;if(n>=100)break;await Bun.sleep(250);}
    await raw.send('Target.detachFromTarget',{sessionId});}
   else await Bun.sleep(300);
   const b=await measure(base,targetId,'base'),c=await measure(current,targetId,'current');
   assert.equal(b.elements,c.elements,`${path}: both hosts observe the same elements`);rows.push({path,base:b,current:c});
  }finally{await raw.send('Target.closeTarget',{targetId}).catch(()=>{});}
 }
 const total=k=>rows.reduce((n,r)=>({base:n.base+r.base[k],current:n.current+r.current[k]}),{base:0,current:0});
 const ob=total('observationBytes'),sel=total('selectorBytes'),el=total('elements').base;
 console.log(JSON.stringify({baseRef,pages:rows.length,elements:el,observationBytes:ob,selectorBytes:sel,
  perObservation:{base:Math.round(ob.base/rows.length),current:Math.round(ob.current/rows.length)},perElementKey:{base:+(sel.base/el).toFixed(1),current:+(sel.current/el).toFixed(1)},
  change:{observationBytes:+((ob.current/ob.base-1)*100).toFixed(1),selectorBytes:+((sel.current/sel.base-1)*100).toFixed(1)},rows},null,1));
}finally{for(const h of hosts)h.dispose();raw?.close();if(chrome&&chrome.exitCode===null){chrome.kill('SIGTERM');await Promise.race([new Promise(r=>chrome.once('exit',r)),Bun.sleep(5000)]);if(chrome.exitCode===null)chrome.kill('SIGKILL');}server.stop(true);await rm(root,{recursive:true,force:true});await rm(basePath,{force:true});}
