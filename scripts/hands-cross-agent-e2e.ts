/**
 * The same harmless Hands task through three MCP clients on THIS Mac's installed AgentsToZ, side by side:
 *   (a) Claude Code: `claude -p --model haiku --allowedTools <the two agentstoz tools>`
 *   (b) Codex: `codex exec --json` in the foreground (from a background shell it returns nothing)
 *   (c) a direct stdio MCP client on the installed launcher (stands in for Hermes; deterministic)
 * Task: Calculator — clear, 4, 2, read the display; TextEdit — in a NEW untitled document type 「agentstoz e2e」, read it
 * back, close it WITHOUT saving with the Don't Save button. Nothing else is touched. Every client releases its grant.
 *
 *   bun scripts/hands-cross-agent-e2e.ts --out /path/result.json [--agents claude,codex,direct] [--launcher PATH]
 *     [--timeout-s 420] [--gap-s 12] [--codex-sandbox danger-full-access]
 *
 * Prints a matrix (agent × step: verified / delivered / refused / ambiguous / ask-person / error / skipped, with the
 * notice) and writes the JSON (grants redacted) to --out. Run it in a foreground terminal while nobody uses the Mac:
 * when the person takes over (owner person / person-has-control) the direct client stops at once; the AIs are told to.
 * The person who starts this run is the 「yes」 for the one question it may raise: closing its own untitled e2e
 * document without saving (the direct client answers `confirm` for that question only).
 */
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';

export const E2E_STEPS=['calc.clear','calc.4','calc.2','calc.read','textedit.new','textedit.type','textedit.read','textedit.close','release'] as const;
export type E2EStep=typeof E2E_STEPS[number];
export type Outcome='verified'|'delivered'|'refused'|'ambiguous'|'ask-person'|'error'|'skipped'|'read';
export type Cell={outcome:Outcome;state?:string;notice?:string;value?:string};
export type Call={tool:string;args:Record<string,unknown>;result:unknown;isError:boolean};
export const E2E_TEXT='agentstoz e2e';
const CALC='com.apple.calculator',TEXTEDIT='com.apple.TextEdit';
const CS='agentstoz_use_computer_session',HANDS='agentstoz_use_hands';
const DONT_SAVE=/^(don[’']t save|저장 안 함|저장하지 않음)$/i;

export const redact=(text:string)=>text.replace(/\b[a-f0-9]{64}\b/g,'<grant>');
const row=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const strip=(s:unknown)=>typeof s==='string'?s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,''):'';
const short=(s:unknown)=>typeof s==='string'?redact(s).replace(/\s+/g,' ').slice(0,160):undefined;

/** One tool answer in the terms of the matrix. */
export function classify(call:Call):Cell{
  const r=row(call.result)?call.result:{};
  const state=typeof r.state==='string'?r.state:undefined,notice=short(r.notice??r.message??r.error);
  const cell=(outcome:Outcome):Cell=>({outcome,...(state?{state}:{}),...(notice?{notice}:{})});
  if(state==='ask-person')return cell('ask-person');
  // A Hands step (open, menu, act, key) is done when the engine saw the window it returns.
  if(call.tool===HANDS&&state==='done')return cell('verified');
  if(r.verified===true||state==='verified'||state==='confirmed')return cell('verified');
  if(r.delivered===true||state==='dispatched-unverified'||state==='sent')return cell('delivered');
  if(state==='refused'||state==='blocked'||state==='declined'||r.owner==='person')return cell('refused');
  if(state&&r.success!==true)return cell('ambiguous');
  if(call.isError||r.success===false)return cell('error');
  return cell('read');
}
const label=(args:Record<string,unknown>)=>strip(args.label).trim().toLowerCase();
const bundle=(args:Record<string,unknown>)=>String(args.bundleId??'').toLowerCase();
const appIs=(args:Record<string,unknown>,name:RegExp)=>name.test(String(args.app??''));
const display=(result:unknown)=>{
  const elements=row(result)&&row(result.observation)&&Array.isArray(result.observation.elements)?result.observation.elements:[];
  const text=elements.find((e:any)=>e?.role==='text'&&typeof e.value==='string'&&/\d/.test(strip(e.value)));
  return text?strip(text.value):undefined;
};
const mentions=(result:unknown,text:string)=>JSON.stringify(result??'').includes(text);
/**
 * Which task step a call was, from its own arguments (the AIs choose their own route: press, act or type-text), the
 * last call of a step deciding its cell. Calls that are none of the steps (status, request-access, look) are context.
 */
export type Seen={typed:boolean;look:string;elements:any[]};
/** The name of what an act aims at, from the last look (hands, by number) or observe (computer_session, by ref). */
const target=(a:Record<string,unknown>,seen:Seen)=>{
  if(typeof a.element==='number')return /^\d+ \w+ "([^"]*)"/.exec(seen.look.split('\n').find(l=>l.startsWith(a.element+' '))??'')?.[1]??'';
  if(typeof a.ref==='string')return strip(seen.elements.find(e=>e?.ref===a.ref)?.name);
  return '';
};
export function stepOf(call:Call,seen:Seen):E2EStep|undefined{
  const typed=seen.typed;
  const a=call.args,op=String(a.operation??'');
  if(call.tool===CS&&op==='release')return 'release';
  if(call.tool===HANDS&&op==='press'&&bundle(a)===CALC){
    const l=label(a);
    if(/^(all clear|clear|ac|c)$/.test(l))return 'calc.clear';
    if(l==='4')return 'calc.4';
    if(l==='2')return 'calc.2';
  }
  if(call.tool===CS&&op==='observe'&&bundle(a)===CALC&&display(call.result)!==undefined)return 'calc.read';
  if(call.tool===HANDS&&op==='look'&&appIs(a,/calc|계산기/i)&&/\d/.test(JSON.stringify(call.result??'')))return 'calc.read';
  const textedit=call.tool===HANDS?appIs(a,/textedit|텍스트\s*편집기/i):bundle(a)===TEXTEDIT.toLowerCase();
  if(op==='confirm'&&typed)return 'textedit.close';
  if(!textedit&&!(call.tool===CS&&(op==='type-text'||op==='act')&&mentions(a,E2E_TEXT)))return undefined;
  if(op==='menu'||op==='key'&&a.command===true&&String(a.key).toLowerCase()==='n')return 'textedit.new';
  if(mentions(a,E2E_TEXT)&&(op==='act'||op==='type-text'))return 'textedit.type';
  if((op==='look'||op==='observe')&&typed&&mentions(call.result,E2E_TEXT))return 'textedit.read';
  if(typed&&(op==='act'&&a.action==='press'&&DONT_SAVE.test(target(a,seen))||op==='press'&&DONT_SAVE.test(strip(a.label))))return 'textedit.close';
  return undefined;
}
/** The matrix row of one agent: each step's last call, `skipped` for a step never tried. */
export function rowOf(calls:Call[]):Record<E2EStep,Cell>{
  const out=Object.fromEntries(E2E_STEPS.map(s=>[s,{outcome:'skipped'} as Cell])) as Record<E2EStep,Cell>;
  const seen:Seen={typed:false,look:'',elements:[]};
  for(const call of calls){
    const step=stepOf(call,seen);
    const r=row(call.result)?call.result:{};
    if(call.args.operation==='look'&&typeof r.message==='string')seen.look=r.message;
    if(call.args.operation==='observe'&&row(r.observation)&&Array.isArray(r.observation.elements))seen.elements=r.observation.elements;
    if(!step)continue;
    const cell=classify(call);
    if(step==='calc.read'){const value=display(call.result);out[step]={...cell,outcome:value!==undefined?'read':cell.outcome,...(value!==undefined?{value}:{})};continue;}
    if(step==='textedit.type'&&cell.outcome!=='error'&&cell.outcome!=='refused')seen.typed=true;
    if(step==='textedit.read'){out[step]={...cell,outcome:'read',value:E2E_TEXT};continue;}
    out[step]=cell;
  }
  return out;
}

const PROMPT=`Use only the AgentsToZ MCP tools agentstoz_use_computer_session and agentstoz_use_hands. Never run shell commands.
Only these two things on this Mac: the Calculator app and ONE NEW untitled TextEdit document you create. Do not touch any other app, window or document, never save anything.
If any answer says owner person or person-has-control, stop at once (do not retry) and go to the last step.
1. agentstoz_use_computer_session operation=status. If your connection has no grant: operation=request-access (no other fields), then status again for grant and epoch.
2. agentstoz_use_hands operation=open app="Calculator" (new requestId).
3. agentstoz_use_hands operation=press, bundleId="${CALC}", grant, epoch, a new requestId each: label "Clear", then "4", then "2". Read each answer (success, state, verified, reason); never press the same button twice.
4. agentstoz_use_computer_session operation=observe elements=true bundleId="${CALC}" and read the display value.
5. agentstoz_use_hands operation=open app="TextEdit", then operation=menu app="TextEdit" path for File > New (in the menu's own language, e.g. "File>New" or "파일>신규") effect="none". Only work in that new untitled window.
6. agentstoz_use_hands operation=look app="TextEdit", then operation=act on the empty text area of the new document, action="set_text", text="${E2E_TEXT}", effect="none".
7. agentstoz_use_hands operation=look app="TextEdit" find="${E2E_TEXT}" to read it back.
8. Close that new document without saving: agentstoz_use_hands operation=key app="TextEdit" key="w" command=true effect="none", then look, then act press on the "Don't Save" (저장 안 함) button. If the answer is state ask-person about not saving this e2e document, the person who started this run already said yes to exactly that: call operation=confirm with that requestId.
9. agentstoz_use_computer_session operation=release (no other fields).
Finish with exactly one line: E2E display=<value> textedit=<read back text or none> errors=<short list or none>`;

type Run={agent:string;exitCode:number|null;elapsedMs:number;calls:Call[];final?:string;steps:Record<E2EStep,Cell>;stoppedForPerson?:boolean;note?:string};
const parseText=(content:unknown):unknown=>{
  const text=Array.isArray(content)?content.map((c:any)=>typeof c?.text==='string'?c.text:'').join(''):typeof content==='string'?content:'';
  try{return JSON.parse(text);}catch{return text?{raw:redact(text).slice(0,400)}:content;}
};
const toolName=(name:string)=>name.split('__').at(-1)??name;

function runClaude(timeoutS:number):Run{
  const started=Date.now();
  const tools=`mcp__agentstoz_use__${CS},mcp__agentstoz_use__${HANDS}`;
  // The prompt goes first: after --allowedTools a positional prompt is read as another tool name.
  const p=spawnSync('claude',['-p',PROMPT,'--model','haiku','--output-format','stream-json','--verbose','--allowedTools',tools],
    {encoding:'utf8',timeout:timeoutS*1000,stdio:['ignore','pipe','pipe'],maxBuffer:64<<20});
  const calls:Call[]=[],pending=new Map<string,{tool:string;args:Record<string,unknown>}>();let final:string|undefined;
  for(const line of (p.stdout??'').split('\n')){
    let o:any;try{o=JSON.parse(line);}catch{continue;}
    if(o.type==='result'&&typeof o.result==='string')final=o.result;
    for(const b of Array.isArray(o.message?.content)?o.message.content:[]){
      if(b.type==='tool_use'&&/agentstoz_use_(computer_session|hands)$/.test(b.name))pending.set(b.id,{tool:toolName(b.name),args:b.input??{}});
      if(b.type==='tool_result'&&pending.has(b.tool_use_id)){const c=pending.get(b.tool_use_id)!;calls.push({...c,result:parseText(b.content),isError:b.is_error===true});}
    }
  }
  return {agent:'claude-haiku',exitCode:p.status,elapsedMs:Date.now()-started,calls,final:final?.split('\n').find(l=>l.startsWith('E2E'))??final?.slice(-300),
    steps:rowOf(calls),...(p.error?{note:String(p.error.message).slice(0,200)}:{})};
}
function runCodex(timeoutS:number,sandbox:string):Run{
  const started=Date.now(),last=join(dirname(OUT),`codex-last-${process.pid}.txt`);
  // Foreground, stdin closed: codex exec from a background shell returns empty output.
  const p=spawnSync('codex',['exec','--json','--skip-git-repo-check','-s',sandbox,'-o',last,PROMPT],
    {encoding:'utf8',timeout:timeoutS*1000,stdio:['ignore','pipe','pipe'],maxBuffer:64<<20});
  const calls:Call[]=[];
  for(const line of (p.stdout??'').split('\n')){
    let o:any;try{o=JSON.parse(line);}catch{continue;}
    const it=o.item;
    if(o.type!=='item.completed'||it?.type!=='mcp_tool_call'||!/agentstoz_use_(computer_session|hands)$/.test(String(it.tool)))continue;
    const result=it.result?.structured_content??parseText(it.result?.content)??it.error;
    calls.push({tool:toolName(String(it.tool)),args:it.arguments??{},result,isError:it.status==='failed'});
  }
  let final:string|undefined;try{final=spawnSync('cat',[last],{encoding:'utf8'}).stdout.trim();spawnSync('rm',['-f',last]);}catch{}
  return {agent:'codex',exitCode:p.status,elapsedMs:Date.now()-started,calls,final,steps:rowOf(calls),...(p.error?{note:String(p.error.message).slice(0,200)}:{})};
}

class PersonHolds extends Error {}
async function runDirect(launcher:string,timeoutS:number):Promise<Run>{
  const started=Date.now(),calls:Call[]=[];
  const child=spawn(launcher,[],{stdio:['pipe','pipe','ignore']});
  const lines=createInterface({input:child.stdout!});const waiting=new Map<number,(v:any)=>void>();
  lines.on('line',line=>{try{const o=JSON.parse(line);waiting.get(o.id)?.(o);waiting.delete(o.id);}catch{}});
  let id=0;
  const rpc=(method:string,params?:unknown)=>new Promise<any>((done,fail)=>{
    const n=++id;waiting.set(n,done);child.stdin!.write(JSON.stringify({jsonrpc:'2.0',id:n,method,...(params?{params}:{})})+'\n');
    setTimeout(()=>fail(Error(`${method} timed out`)),Math.min(timeoutS,120)*1000);
  });
  const call=async(tool:string,args:Record<string,unknown>)=>{
    const r=await rpc('tools/call',{name:tool,arguments:args}),res=r.result??r.error;
    const result=row(res)&&'structuredContent'in res&&res.structuredContent?res.structuredContent:parseText(res?.content);
    const shown={...args};delete shown.grant;
    calls.push({tool,args:shown,result,isError:res?.isError===true||!!r.error});
    if(row(result)&&(result.owner==='person'||JSON.stringify(result).includes('person-has-control')))throw new PersonHolds();
    return result as any;
  };
  const rid=(tag:string)=>`e2e_${tag}_${randomUUID().slice(0,8)}`;
  let note:string|undefined,stoppedForPerson=false;
  try{
    await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'hermes-e2e',version:'1'}});
    child.stdin!.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
    const mine=(s:any)=>(Array.isArray(s?.grants)?s.grants:[]).find((g:any)=>g?.grant&&!g.halted);
    let g=mine(await call(CS,{operation:'status'}));
    if(!g){await call(CS,{operation:'request-access'});g=mine(await call(CS,{operation:'status'}));}
    if(!g)throw Error('no grant (access off or another AI holds the Mac)');
    const {grant,epoch}=g;
    await call(HANDS,{operation:'open',app:'Calculator',requestId:rid('open')});
    for(const label of ['Clear','4','2'])await call(HANDS,{operation:'press',bundleId:CALC,label,grant,epoch,requestId:rid('press')});
    await call(CS,{operation:'observe',elements:true,bundleId:CALC,grant,epoch});
    await call(HANDS,{operation:'open',app:'TextEdit',requestId:rid('open')});
    let made:any;
    for(const path of ['File>New','파일>신규','파일>새로운 문서']){made=await call(HANDS,{operation:'menu',app:'TextEdit',path,effect:'none',requestId:rid('menu')});if(made?.state==='done')break;}
    if(made?.state!=='done')throw Error('TextEdit File>New did not run');
    const look=await call(HANDS,{operation:'look',app:'TextEdit'}),text=String(look?.message??'');
    // Only the new document: its window is untitled and its text area empty.
    if(!/Untitled|제목 없음|무제/.test(text))throw Error('the front TextEdit window is not a new untitled document; not typing');
    const area=text.split('\n').map(l=>/^(\d+) (textarea|textfield)(?: "[^"]*")?(?: = "([^"]*)")?/.exec(l)).find(m=>m&&!m[3]);
    if(!area)throw Error('no empty text area in the new document');
    await call(HANDS,{operation:'act',app:'TextEdit',element:Number(area[1]),action:'set_text',text:E2E_TEXT,effect:'none',requestId:rid('type')});
    await call(HANDS,{operation:'look',app:'TextEdit',find:E2E_TEXT});
    await call(HANDS,{operation:'key',app:'TextEdit',key:'w',command:true,effect:'none',requestId:rid('close')});
    const sheet=String((await call(HANDS,{operation:'look',app:'TextEdit'}))?.message??'');
    const button=sheet.split('\n').map(l=>/^(\d+) button "([^"]+)"/.exec(l)).find(m=>m&&DONT_SAVE.test(m[2]!));
    if(!button)throw Error('no Don\'t Save button after closing');
    const requestId=rid('dontsave');
    const pressed=await call(HANDS,{operation:'act',app:'TextEdit',element:Number(button[1]),action:'press',effect:'none',requestId});
    // The run's own person said yes to exactly this: closing its untitled e2e document without saving.
    if(pressed?.state==='ask-person'&&/저장|save/i.test(String(pressed.message??'')))await call(HANDS,{operation:'confirm',requestId});
  }catch(error){
    if(error instanceof PersonHolds){stoppedForPerson=true;note='the person took the Mac: stopped';}
    else note=redact(String((error as Error).message)).slice(0,200);
  }finally{
    try{await call(CS,{operation:'release'});}catch(error){note=(note?note+'; ':'')+'release: '+String((error as Error).message).slice(0,80);}
    child.kill();
  }
  return {agent:'direct-stdio',exitCode:0,elapsedMs:Date.now()-started,calls,steps:rowOf(calls),...(note?{note}:{}),...(stoppedForPerson?{stoppedForPerson}:{})};
}

export function matrix(runs:Run[]):string{
  const w=14,head=['agent'.padEnd(w),...E2E_STEPS.map(s=>s.padEnd(w))].join(' ');
  const lines=[head,'-'.repeat(head.length)];
  for(const r of runs)lines.push([r.agent.padEnd(w),...E2E_STEPS.map(s=>{const c=r.steps[s];return (c.outcome+(c.value?`=${c.value}`:'')).slice(0,w).padEnd(w);})].join(' '));
  lines.push('');
  for(const r of runs){
    lines.push(`${r.agent}: exit ${r.exitCode}, ${Math.round(r.elapsedMs/1000)}s, ${r.calls.length} calls${r.note?`, ${r.note}`:''}${r.final?`\n  final: ${redact(r.final).slice(0,240)}`:''}`);
    for(const s of E2E_STEPS){const c=r.steps[s];if(c.notice||c.state)lines.push(`  ${s}: ${c.outcome}${c.state?` (${c.state})`:''}${c.notice?` — ${c.notice}`:''}`);}
  }
  return lines.join('\n');
}

const arg=(name:string,otherwise?:string)=>{const i=process.argv.indexOf('--'+name);return i>0?process.argv[i+1]:otherwise;};
const OUT=resolve(arg('out')??join(process.cwd(),'hands-cross-agent-e2e.json'));
if(import.meta.main){
  if(!process.argv.includes('--out')){console.error('usage: bun scripts/hands-cross-agent-e2e.ts --out <result.json> [--agents claude,codex,direct]');process.exit(2);}
  const agents=(arg('agents')??'claude,codex,direct').split(',').map(s=>s.trim());
  const launcher=arg('launcher')??join(homedir(),'.agentstoz/bin/agentstoz-use-mcp');
  const timeoutS=Number(arg('timeout-s')??420),gapS=Number(arg('gap-s')??12),sandbox=arg('codex-sandbox')??'danger-full-access';
  if(agents.includes('direct')&&!existsSync(launcher)){console.error(`no MCP launcher at ${launcher}`);process.exit(2);}
  mkdirSync(dirname(OUT),{recursive:true});
  const runs:Run[]=[];
  for(const [i,agent] of agents.entries()){
    // The previous connection's grant has to be released and idle before the next asks (「다른 AI 연결이 작업 중」).
    if(i>0)await new Promise(r=>setTimeout(r,gapS*1000));
    console.error(`… ${agent}`);
    const run=agent==='claude'?runClaude(timeoutS):agent==='codex'?runCodex(timeoutS,sandbox):agent==='direct'?await runDirect(launcher,timeoutS):undefined;
    if(!run){console.error(`unknown agent ${agent}`);continue;}
    runs.push(run);
    writeFileSync(OUT,redact(JSON.stringify({startedAt:new Date(Date.now()-run.elapsedMs).toISOString(),steps:E2E_STEPS,runs},null,1)));
    if(run.stoppedForPerson){console.error('the person took the Mac: no further agents');break;}
  }
  console.log(matrix(runs));
  console.log(`\nJSON: ${OUT}`);
}
