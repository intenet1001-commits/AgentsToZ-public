#!/usr/bin/env bun
// Computer-use benchmark (README.md beside this file). The same task for every driver, against the ATZBench fixture only:
//   observe -> press "Increment" -> type one character into the field -> observe again to verify.
// Correctness comes from the fixture's own state file, never from the driver under test. Screen images are measured and
// dropped. An AgentsToZ `unknown` or `human-takeover` receipt stops the run at once: it would block the scope until the
// person reviews it. Nothing here approves access; the person's switch (and standing allowance) must already be on.
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {McpClient} from './mcp-client';

const args=new Map<string,string>();
for(let i=2;i<process.argv.length;i++){const a=process.argv[i]!;if(a.startsWith('--'))args.set(a.slice(2),process.argv[i+1]?.startsWith('--')===false?process.argv[++i]!:'true');}
const N=Number(args.get('n')??20);
const OUT=args.get('out')??join(tmpdir(),`atz-cu-bench-${Date.now()}`);
const DRIVERS=(args.get('drivers')??'atz-elements,atz-pointer').split(',');
const ATZ_MCP=args.get('atz-mcp')??join(homedir(),'.agentstoz/bin/agentstoz-use-mcp');
const AD_BIN=args.get('agent-desktop')??process.env.AGENT_DESKTOP_BIN;
const FIXTURE_BUNDLE='dev.local.atzbench';
const T='agentstoz_use_computer_session';
mkdirSync(OUT,{recursive:true});

// ---------- fixture ----------
const app=join(OUT,'ATZBench.app'),exe=join(app,'Contents/MacOS/ATZBench');
function buildFixture(){
  mkdirSync(join(app,'Contents/MacOS'),{recursive:true});
  const swiftc=spawnSync('swiftc',['-O','-o',exe,join(import.meta.dir,'fixture/main.swift')],{encoding:'utf8'});
  if(swiftc.status!==0)throw Error(`fixture build failed: ${swiftc.stderr.slice(-800)}`);
  writeFileSync(join(app,'Contents/Info.plist'),`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${FIXTURE_BUNDLE}</string><key>CFBundleName</key><string>ATZBench</string>
<key>CFBundleExecutable</key><string>ATZBench</string><key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>13.0</string></dict></plist>\n`);
  spawnSync('codesign',['-s','-','--force',app]);
}
let fixturePid=0;
function launchFixture(float:boolean){
  stopFixture();
  for(const f of ['frames.json','state.json'])rmSync(join(OUT,f),{force:true});
  // -g: never brought to the front; the person keeps their own app in front.
  spawnSync('open',['-g','-n',app,'--args',join(OUT,'frames.json'),...(float?['--float']:[])]);
  for(let i=0;i<50&&!existsSync(join(OUT,'frames.json'));i++)Bun.sleepSync(100);
  const frames=JSON.parse(readFileSync(join(OUT,'frames.json'),'utf8'));fixturePid=frames.pid;return frames;
}
function stopFixture(){if(fixturePid>0){try{process.kill(fixturePid,'SIGTERM');}catch{}fixturePid=0;Bun.sleepSync(300);}}
function truth(){Bun.sleepSync(150);const j=JSON.parse(readFileSync(join(OUT,'state.json'),'utf8'));return {count:Number(j.count),text:String(j.text)};}

// ---------- shared ----------
type Row=Record<string,number|string|boolean>;
const tokensText=(chars:number)=>Math.round(chars/4);
// Claude-style image cost: width*height/750 for the capture actually returned (longest side <= 1280).
function imageTokens(display:{width:number;height:number}|undefined,count:number){
  if(!display||!count)return 0;const r=Math.min(1,1280/Math.max(display.width,display.height));
  return Math.round(Math.floor(display.width*r)*Math.floor(display.height*r)/750)*count;
}
const STOP=new Set(['unknown','human-takeover']);
const rid=(p:string,i:number)=>`bench-${p}-${Date.now().toString(36)}-${i}`;

// One MCP connection for every AgentsToZ driver: a second connection would wait out the 2-minute idle hand-over of the first.
let atzShared:Awaited<ReturnType<typeof atzOpen>>|null=null;
async function atzConnect(){atzShared??=await atzOpen();return atzShared;}
async function atzOpen(){
  const c=new McpClient(ATZ_MCP,[],OUT);const t0=performance.now();
  await c.init('atz-cu-bench');
  const status=JSON.parse((await c.call(T,{operation:'status'})).text);
  if(status.access?.enabled!==true){c.close();throw Error('컴퓨터 유즈 스위치가 꺼져 있습니다 — 사람이 켜야 합니다.');}
  await c.call(T,{operation:'request-access'});
  const st=JSON.parse((await c.call(T,{operation:'status'})).text);
  const g=st.grants?.[0];if(!g){c.close();throw Error('grant가 없습니다 — Control에서 사람이 승인해야 합니다(상시 허용이 아니면).');}
  return {c,base:{grant:g.grant,epoch:g.epoch},operations:new Set<string>(st.native?.operations??[]),setupMs:performance.now()-t0};
}
// Observation is read-only, so a refused observe may be repeated; every attempt's time is counted.
async function atzObserve(c:McpClient,base:object,extra:object,refusals:string[]){
  let ms=0;
  for(let a=1;a<=4;a++){
    const r=await c.call(T,{operation:'observe',...base,...extra});ms+=r.ms;
    const j=JSON.parse(r.text);
    if(j.success)return {...r,ms,j,attempts:a};
    refusals.push(String(j.error).slice(0,120));
  }
  return null;
}
const fixtureApp=(j:any)=>j.observation?.applications?.find((a:any)=>a.bundleId===FIXTURE_BUNDLE)?.id as string|undefined;
const state=(t:string)=>{try{const j=JSON.parse(t);const r=j.receipt;return r?String(r.state)+(r.reason?`:${r.reason}`:'')+(r.guardReason?`/${r.guardReason}`:''):j.success?'success':`error: ${String(j.error).slice(0,80)}`;}catch{return 'unparsed';}};

// ---------- AgentsToZ v2, screen + coordinates (shipping path) ----------
async function atzPointer(){
  const frames=launchFixture(true);
  const btn={x:frames.button.x+frames.button.w/2,y:frames.button.y+frames.button.h/2};
  const {c,base,setupMs}=await atzConnect();
  const rows:Row[]=[],refusals:string[]=[];let stopped:string|null=null,display:any;
  try{
    for(let i=0;i<N&&!stopped;i++){
      const before=truth();
      const o1=await atzObserve(c,base,{capture:true},refusals);if(!o1){stopped=`${i}: observe refused`;break;}
      display=o1.j.observation.displays[0];
      const k=await c.call(T,{operation:'click',...base,observationId:o1.j.observationId,requestId:rid('c',i),displayId:display.id,
        button:'left',clickCount:1,x:btn.x,y:btn.y,applicationId:fixtureApp(o1.j),axOnly:true});
      const o2=await atzObserve(c,base,{},refusals);if(!o2){stopped=`${i}: observe refused`;break;}
      const t=await c.call(T,{operation:'type-text',...base,observationId:o2.j.observationId,requestId:rid('t',i),text:'z',applicationId:fixtureApp(o2.j)});
      const v=await atzObserve(c,base,{capture:true},refusals);
      const after=truth(),ks=state(k.text),ts=state(t.text);
      if(STOP.has(ks.split(':')[0]!)||STOP.has(ts.split(':')[0]!))stopped=`${i}: click=${ks} type=${ts}`;
      rows.push({observe:o1.ms,act1:k.ms,observe2:o2.ms,act2:t.ms,verify:v?.ms??-1,attempts:o1.attempts+o2.attempts+(v?.attempts??0),
        text:o1.text.length+o2.text.length+(v?.text.length??0)+k.text.length+t.text.length,images:o1.images.length+(v?.images.length??0),act1State:ks,act2State:ts,
        pressOk:after.count===before.count+1,typeOk:after.text.length===before.text.length+1});
    }
  }catch(e){stopped=String((e as Error).message).slice(0,200);}
  return {setupMs,rows,refusals,stopped,display};
}

// ---------- AgentsToZ v2, Accessibility elements + refs (observe elements / act) ----------
// after (MCP 1.98.0): observe -> act press {observeAfter:true} (its reading shows the new count and gives the refs for the
// next act) -> act type, which reads its own result back (confirmed). Three calls; nothing left to verify.
// plain: observe -> press -> observe -> type -> observe to verify, as before observeAfter.
async function atzElements(mode:'after'|'plain'){
  launchFixture(true);
  const {c,base,operations,setupMs}=await atzConnect();
  if(!operations.has('scope-act'))return {unsupported:'이 Control은 scope-act(요소 읽기)를 모릅니다 — Control 업데이트 필요'};
  const rows:Row[]=[],refusals:string[]=[];let stopped:string|null=null;
  const read={elements:true,bundleId:FIXTURE_BUNDLE};
  const find=(o:any,role:string,name?:string)=>(o?.elements??[]).find((e:any)=>e.role===role&&(name===undefined||e.name===name))?.ref as string|undefined;
  const counter=(o:any)=>String((o?.elements??[]).find((e:any)=>e.name==='Counter')?.value??'');
  try{
    for(let i=0;i<N&&!stopped;i++){
      const before=truth();
      const o1=await atzObserve(c,base,read,refusals);if(!o1){stopped=`${i}: elements refused`;break;}
      const k=await c.call(T,{operation:'act',...base,observationId:o1.j.observationId,requestId:rid('p',i),ref:find(o1.j.observation,'button','Increment'),action:'press',...(mode==='after'?{observeAfter:true}:{})});
      let next:any,o2:any=null;
      if(mode==='after'){const kj=JSON.parse(k.text);next=kj.after;if(!next){stopped=`${i}: no after (${String(kj.afterError??kj.error??kj.receipt?.state).slice(0,100)})`;}}
      else{o2=await atzObserve(c,base,read,refusals);if(!o2){stopped=`${i}: elements refused`;break;}next={observationId:o2.j.observationId,observation:o2.j.observation};}
      if(!next)break;
      const t=await c.call(T,{operation:'act',...base,observationId:next.observationId,requestId:rid('t',i),ref:find(next.observation,'textfield'),action:'type',text:'e'});
      const v=mode==='plain'?await atzObserve(c,base,read,refusals):null;
      const after=truth(),ks=state(k.text),ts=state(t.text);
      if(STOP.has(ks.split(':')[0]!)||STOP.has(ts.split(':')[0]!))stopped=`${i}: press=${ks} type=${ts}`;
      rows.push({observe:o1.ms,act1:k.ms,observe2:o2?.ms??0,act2:t.ms,verify:v?.ms??0,attempts:o1.attempts+(o2?.attempts??0)+(v?.attempts??0),
        text:o1.text.length+k.text.length+(o2?.text.length??0)+t.text.length+(v?.text.length??0),images:0,act1State:ks,act2State:ts,
        // What the AI itself saw: the reading after the press shows the new count; the type came back confirmed.
        seenOk:counter(next.observation)===`count: ${before.count+1}`&&ts==='confirmed',
        pressOk:after.count===before.count+1,typeOk:after.text.length===before.text.length+1});
    }
  }catch(e){stopped=String((e as Error).message).slice(0,200);}
  return {setupMs,rows,refusals,stopped};
}

// ---------- vercel-labs/agent-desktop (optional reference; --agent-desktop <bin> or AGENT_DESKTOP_BIN) ----------
// It skips windows above layer 0, so its fixture is not floating. It keeps refs under ~/.agent-desktop.
function adCli(cmd:string[]){const t0=performance.now();const r=spawnSync(AD_BIN!,cmd,{cwd:OUT,encoding:'utf8'});let j:any=null;try{j=JSON.parse(r.stdout);}catch{}return {ms:performance.now()-t0,j,chars:r.stdout.length};}
async function agentDesktopCli(){
  if(!AD_BIN)return {unsupported:'agent-desktop 경로가 없습니다(--agent-desktop)'};
  launchFixture(false);
  const rows:Row[]=[];
  const refs=(j:any)=>{const kids:any[]=j?.data?.tree?.children??[];return {field:kids.find(k=>k.role==='textfield')?.ref_id,button:kids.find(k=>k.role==='button'&&k.name==='Increment')?.ref_id};};
  for(let i=0;i<N;i++){
    const before=truth();
    const s=adCli(['snapshot','--app','ATZBench','-i']);const {field,button}=refs(s.j);
    const k=adCli(['click',button]);const t=adCli(['type',field,'a']);const v=adCli(['snapshot','--app','ATZBench']);
    const after=truth();
    rows.push({observe:s.ms,act1:k.ms,observe2:0,act2:t.ms,verify:v.ms,attempts:2,text:s.chars+k.chars+t.chars+v.chars,images:0,
      act1State:k.j?.ok?'ok':'fail',act2State:t.j?.ok?'ok':'fail',pressOk:after.count===before.count+1,typeOk:after.text.length===before.text.length+1});
  }
  return {rows};
}

// ---------- report ----------
const q=(xs:number[],p:number)=>{const s=[...xs].sort((a,b)=>a-b);if(!s.length)return NaN;const k=(s.length-1)*p,f=Math.floor(k),c=Math.min(f+1,s.length-1);return s[f]!+(s[c]!-s[f]!)*(k-f);};
function summarize(name:string,r:any){
  if(r.unsupported)return `| ${name} | ${r.unsupported} ||||||||`;
  const rows:Row[]=r.rows;if(!rows.length)return `| ${name} | 행 없음 (${r.stopped??''}) ||||||||`;
  const loop=rows.map(x=>(x.observe as number)+(x.act1 as number)+(x.observe2 as number)+(x.act2 as number)+Math.max(0,x.verify as number));
  const med=(k:string)=>q(rows.map(x=>x[k] as number),.5).toFixed(0);
  const tokens=q(rows.map(x=>tokensText(x.text as number)+imageTokens(r.display,x.images as number)),.5).toFixed(0);
  const ok=`${rows.filter(x=>x.pressOk).length}/${rows.filter(x=>x.typeOk).length}/${rows.length}`;
  const calls=r.calls??'';
  return `| ${name} | ${calls} | ${med('observe')} | ${med('act1')} | ${med('act2')} | ${med('verify')} | **${q(loop,.5).toFixed(0)}** (p95 ${q(loop,.95).toFixed(0)}) | ${tokens} | ${ok} |`;
}

if(!existsSync(exe))buildFixture();
const results:Record<string,any>={n:N,startedAt:new Date().toISOString(),drivers:{}};
try{
  for(const d of DRIVERS){
    const run=d==='atz-pointer'?atzPointer:d==='atz-elements'?()=>atzElements('after'):d==='atz-elements-plain'?()=>atzElements('plain'):d==='agent-desktop-cli'?agentDesktopCli:null;
    if(!run){results.drivers[d]={unsupported:'알 수 없는 드라이버'};continue;}
    const calls={'atz-pointer':5,'atz-elements':3,'atz-elements-plain':5,'agent-desktop-cli':4}[d];
    try{results.drivers[d]={calls,...await run()};}catch(e){results.drivers[d]={unsupported:String((e as Error).message).slice(0,200)};}
    console.error(`${d} done`);
  }
}finally{stopFixture();atzShared?.c.close();}
results.finishedAt=new Date().toISOString();
writeFileSync(join(OUT,'results.json'),JSON.stringify(results,null,1));
console.log(`| driver | calls/loop | observe | press | type | verify | loop ms p50 | tokens/loop | press/type/n |\n|---|---|---|---|---|---|---|---|---|`);
for(const [d,r] of Object.entries(results.drivers))console.log(summarize(d,r));
for(const [d,r] of Object.entries<any>(results.drivers))if(r.rows?.some((x:Row)=>'seenOk'in x))console.log(`- ${d}: what the AI saw (count after press + type confirmed) ${r.rows.filter((x:Row)=>x.seenOk).length}/${r.rows.length}`);
for(const [d,r] of Object.entries<any>(results.drivers)){const odd=(r.rows??[]).flatMap((x:Row,i:number)=>!x.pressOk||!x.typeOk?[`#${i} press=${x.act1State} type=${x.act2State}`]:[]);if(odd.length)console.log(`- ${d}: ${odd.join(' · ')}`);}
for(const [d,r] of Object.entries<any>(results.drivers))if(r.stopped||r.refusals?.length)console.log(`- ${d}: stopped=${r.stopped??'no'} observe refusals=${r.refusals?.length??0} ${[...new Set(r.refusals??[])].join(' / ')}`);
console.log(`\nresults: ${join(OUT,'results.json')}`);
process.exit(0);
