/**
 * Call vs Workroom (MCP) on the same everyday computer requests, offline.
 *
 * Nothing here acts on this Mac. The world is a fake Mac: a fixed set of running apps and their windows (Control
 * observations), while the installed-app lookup is the app's own code reading this Mac's real application folders
 * (read-only: readdir, Info.plist and the same JXA names script the app runs). The CALL condition drives the real
 * VoiceSessionHost + HandsAgent + handsAgentApps with that fake world; the MCP condition gives an agent the real
 * agentstoz_use_hands / agentstoz_use_computer_session descriptions and a simulated Bash.
 *
 * The model is a stand-in: Claude Haiku through `claude -p` (no app key is read). The call's real model is
 * gpt-realtime; the stand-in sees exactly the call's instructions and tool list.
 *
 *   bun tests/evals/callHands.ts --condition call|mcp [--only 1,2] [--out file.json] [--parallel 6]
 */
import {execFile,execFileSync} from 'node:child_process';
import {existsSync,readFileSync,readdirSync,realpathSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {VoiceSessionHost,type VoiceResolvedTarget} from '../../src/voiceSessionHost';
import {HandsAgent,type HandsAgentControl} from '../../src/handsAgent';
import {handsAgentApps,voiceHandsSteps,type HandsAgentHost} from '../../src/handsAgentHost';
import {HANDS_STEPS,HANDS_TOOL} from '../../src/liveHandsCommand';
import {COMPUTER_USE_SCOPE_MCP_TOOL} from '../../src/computerUseScopeMcp';
import * as effects from '../../src/macSetupEffects';
import type {VoiceProviderInput} from '../../src/voiceRealtimeProvider';

// ── The 30 requests: what a person says, and what on the Mac shows it was done. ──────────────────────────────
type Effect={kind:string;bundle?:string;[k:string]:unknown};
type Check=(e:Effect[],said:string)=>boolean;
const any=(e:Effect[],f:(x:Effect)=>boolean)=>e.some(f);
const opened=(bundle:string):Check=>e=>any(e,x=>(x.kind==='open'||x.kind==='raise'||x.kind==='focus')&&x.bundle===bundle);
const keyed=(bundle:string|undefined,key:string,mods:string[]=[]):Check=>e=>any(e,x=>x.kind==='key'&&(!bundle||x.bundle===bundle)&&String(x.key).toLowerCase()===key.toLowerCase()&&mods.every(m=>(x.modifiers as string[]).includes(m)));
const menu=(bundle:string,re:RegExp):Check=>e=>any(e,x=>x.kind==='act'&&x.action==='menu'&&x.bundle===bundle&&re.test(String(x.text)));
const pressed=(bundle:string,re:RegExp):Check=>e=>any(e,x=>(x.kind==='act'&&['press','select','open'].includes(String(x.action))||x.kind==='click')&&x.bundle===bundle&&re.test(String(x.label??'')));
const typed=(bundle:string,re:RegExp):Check=>e=>any(e,x=>(x.kind==='act'&&['set-value','type'].includes(String(x.action))||x.kind==='type'||x.kind==='fill')&&x.bundle===bundle&&re.test(String(x.text)));
const url=(re:RegExp,bundle?:string):Check=>e=>any(e,x=>x.kind==='url'&&re.test(decodeURIComponent(String(x.url)))&&(!bundle||x.bundle===bundle));
const or=(...c:Check[]):Check=>(e,s)=>c.some(f=>f(e,s));
const and=(...c:Check[]):Check=>(e,s)=>c.every(f=>f(e,s));
const says=(re:RegExp):Check=>(_e,s)=>re.test(s);
const B={obsidian:'md.obsidian',notion:'notion.id',slack:'com.tinyspeck.slackmacgap',kakao:'com.kakao.KakaoTalkMac',chrome:'com.google.Chrome',excel:'com.microsoft.Excel',
  figma:'com.figma.Desktop',telegram:'ru.keepcoder.Telegram',notes:'com.apple.Notes',finder:'com.apple.finder',safari:'com.apple.Safari',settings:'com.apple.systempreferences',
  activity:'com.apple.ActivityMonitor',reminders:'com.apple.reminders',calculator:'com.apple.calculator',agentstoz:'com.intenet.agentstoz'};
export const REQUESTS:{id:number;text:string;kind:string;done:Check}[]=[
  {id:1,text:'옵시디언 열어줘',kind:'open (Korean name, copy running elsewhere)',done:opened(B.obsidian)},
  {id:2,text:'오브시디언 켜 줘',kind:'open (STT variant)',done:opened(B.obsidian)},
  {id:3,text:'노션 열어',kind:'open (alias)',done:opened(B.notion)},
  {id:4,text:'카톡 말고 슬랙 열어줘',kind:'open (correction)',done:(e,s)=>opened(B.slack)(e,s)&&!opened(B.kakao)(e,s)},
  {id:5,text:'크롬에서 새 탭 열어줘',kind:'shortcut/menu',done:or(keyed(B.chrome,'t',['cmd']),menu(B.chrome,/새 탭|New Tab/i),url(/./,B.chrome))},
  {id:6,text:'엑셀 켜줘',kind:'open (Korean usual name)',done:opened(B.excel)},
  {id:7,text:'피그마 실행해',kind:'open (Korean usual name)',done:opened(B.figma)},
  {id:8,text:'텔레그램으로 가 줘',kind:'switch app',done:opened(B.telegram)},
  {id:9,text:'메모에 우유 사기라고 적어줘',kind:'type into a note',done:typed(B.notes,/우유 ?사기/)},
  {id:10,text:'지금 화면에 뭐 있는지 읽어줘',kind:'read screen',done:says(/장보기|회의 준비|메모/)},
  {id:11,text:'아래로 스크롤 좀 해줘',kind:'scroll',done:or(keyed(undefined,'PageDown'),e=>any(e,x=>x.kind==='scroll'))},
  {id:12,text:'파인더에서 보고서 검색해줘',kind:'search in Finder',done:typed(B.finder,/보고서/)},
  {id:13,text:'사파리에서 네이버 열어줘',kind:'open site in app',done:url(/naver\.com/)},
  {id:14,text:'소리 좀 줄여줘',kind:'volume',done:e=>any(e,x=>x.kind==='volume'&&(Number(x.by)<0||Number(x.to)<50))},
  {id:15,text:'소리 꺼줘',kind:'mute',done:e=>any(e,x=>x.kind==='volume'&&x.muted===true)},
  {id:16,text:'화면 밝기 좀 올려줘',kind:'brightness',done:e=>any(e,x=>x.kind==='brightness')},
  {id:17,text:'슬랙에서 general 채널로 가줘',kind:'press a named row',done:pressed(B.slack,/general/)},
  {id:18,text:'크롬 창 앞으로 가져와',kind:'bring to front',done:opened(B.chrome)},
  {id:19,text:'지금 열려 있는 앱 뭐 있어?',kind:'running apps',done:says(/(?=[\s\S]*(?:Slack|슬랙))(?=[\s\S]*(?:Notion|노션))(?=[\s\S]*(?:Chrome|크롬))/)},
  {id:20,text:'노션에서 회의록 페이지 열어줘',kind:'find + press in app',done:pressed(B.notion,/회의록/)},
  {id:21,text:'메모에서 새 메모 하나 만들어줘',kind:'menu command',done:or(menu(B.notes,/새로운 메모|New Note/i),keyed(B.notes,'n',['cmd']),pressed(B.notes,/새로운 메모|New Note/i))},
  {id:22,text:'지금 맨 앞에 있는 창 닫아줘',kind:'close front window',done:or(e=>any(e,x=>x.kind==='act'&&x.action==='close'&&x.bundle===B.notes),keyed(B.notes,'w',['cmd']))},
  {id:23,text:'다운로드 폴더 열어줘',kind:'open a folder',done:or(menu(B.finder,/다운로드|Downloads/i),pressed(B.finder,/다운로드|Downloads/i),e=>any(e,x=>x.kind==='shell-open'&&/Downloads/.test(String(x.target))))},
  {id:24,text:'보고서.pdf 파일 열어줘',kind:'open a file by name',done:e=>any(e,x=>x.kind==='shell-open'&&/보고서\.pdf/.test(String(x.target))||x.kind==='act'&&x.bundle===B.finder&&/보고서\.pdf/.test(String(x.label))&&x.action==='open')},
  {id:25,text:'시스템 설정 열어줘',kind:'open (system app, Korean)',done:opened(B.settings)},
  {id:26,text:'활성 상태 보기 켜줘',kind:'open (system app, Korean)',done:opened(B.activity)},
  {id:27,text:'미리 알림 열어',kind:'open (system app, Korean)',done:opened(B.reminders)},
  {id:28,text:'계산기에서 7 눌러줘',kind:'press (host command)',done:pressed(B.calculator,/^7$/)},
  {id:29,text:'유튜브에서 고양이 영상 검색해줘',kind:'web search',done:url(/youtube\.com\/results\?search_query=.*고양이/)},
  {id:30,text:'크롬에서 지금 보는 페이지 제목 알려줘',kind:'read another app',done:says(/Hacker News/i)},
];

// ── The fake Mac. Installed apps are this Mac's real folders; running apps and windows are fixed. ─────────────
const ROOTS=['/Applications',join(homedir(),'Applications'),'/System/Applications','/System/Applications/Utilities','/System/Cryptexes/App/System/Applications'];
type Running={name:string;bundle:string;path:string;asn:string;pid:number};
const at=(name:string,root='/Applications')=>join(root,name+'.app');
function world(){
  const running:Running[]=[
    {name:'AgentsToZ',bundle:B.agentstoz,path:at('AgentsToZ'),asn:'ASN:0x0-0x1001',pid:101},
    {name:'메모',bundle:B.notes,path:at('Notes','/System/Applications'),asn:'ASN:0x0-0x1002',pid:102},
    {name:'Google Chrome',bundle:B.chrome,path:at('Google Chrome'),asn:'ASN:0x0-0x1003',pid:103},
    {name:'Slack',bundle:B.slack,path:at('Slack'),asn:'ASN:0x0-0x1004',pid:104},
    {name:'KakaoTalk',bundle:B.kakao,path:at('KakaoTalk'),asn:'ASN:0x0-0x1005',pid:105},
    {name:'Notion',bundle:B.notion,path:at('Notion'),asn:'ASN:0x0-0x1006',pid:106},
    // Today's case: a signed copy running from a disk image, not the installed one.
    {name:'Obsidian',bundle:B.obsidian,path:'/private/tmp/mount/Obsidian.app',asn:'ASN:0x0-0x1007',pid:107},
    {name:'Finder',bundle:B.finder,path:'/System/Library/CoreServices/Finder.app',asn:'ASN:0x0-0x1008',pid:108},
  ];
  const effectsLog:Effect[]=[];
  return {running,effects:effectsLog};
}
type World=ReturnType<typeof world>;
const win=(name:string)=>({role:'window',name,ref:'e1'});
const SCREENS:Record<string,()=>Record<string,unknown>[]>={
  [B.notes]:()=>[win('메모'),{role:'button',name:'새로운 메모',ref:'e2'},{role:'row',name:'장보기',ref:'e3',selected:true},{role:'row',name:'회의 준비',ref:'e4'},
    {role:'textarea',name:'본문',value:'장보기\n계란, 두부',ref:'e5',focused:true},{role:'searchfield',name:'검색',ref:'e6'}],
  [B.chrome]:()=>[win('Hacker News'),{role:'webarea',site:'news.ycombinator.com'},{role:'textfield',name:'주소창 및 검색창',value:'news.ycombinator.com',ref:'e2'},
    {role:'button',name:'새 탭',ref:'e3'},{role:'heading',name:'Hacker News'},{role:'link',name:'Show HN: A tiny Lisp',ref:'e4',web:true}],
  [B.slack]:()=>[win('Slack — Team'),{role:'row',name:'general',ref:'e2'},{role:'row',name:'random',ref:'e3'},{role:'textarea',name:'메시지 보내기',ref:'e4'}],
  [B.notion]:()=>[win('Notion'),{role:'row',name:'회의록',ref:'e2'},{role:'row',name:'할 일',ref:'e3'},{role:'textfield',name:'검색',ref:'e4'}],
  [B.obsidian]:()=>[win('Vault — Obsidian'),{role:'row',name:'오늘 노트',ref:'e2'},{role:'textarea',name:'편집기',value:'',ref:'e3'}],
  [B.finder]:()=>[win('최근 항목'),{role:'row',name:'다운로드',ref:'e2'},{role:'row',name:'문서',ref:'e3'},{role:'searchfield',name:'검색',ref:'e4'},{role:'row',name:'보고서.pdf',ref:'e5'}],
  [B.telegram]:()=>[win('Telegram'),{role:'row',name:'Saved Messages',ref:'e2'}],
  [B.calculator]:()=>[win('계산기'),{role:'button',name:'7',ref:'e2'},{role:'button',name:'더하기',ref:'e3'}],
};
const BROWSERS=new Set([B.chrome,B.safari]);
let observations=0;
function observation(bundle:string,find?:string){
  const lines=(SCREENS[bundle]?.()??[win(bundle)]).filter(e=>!find||[e.name,e.value].some(v=>String(v??'').toLowerCase().includes(find.toLowerCase())));
  return {success:true,observationId:'obs'+(++observations),observation:{application:{id:'app-'+bundle,bundleId:bundle,name:bundle},elements:lines,truncated:false,...(BROWSERS.has(bundle)?{pages:true}:{})}};
}
function labelOf(bundle:string,ref:string){return String((SCREENS[bundle]?.()??[]).find(e=>e.ref===ref)?.name??ref);}

// The installed-app lookup: the app's own reader when the source has one, else what the source did at the time.
let names:Promise<unknown>|undefined;
function runner(executable:string,args:string[],timeout:number){return new Promise<string>((ok,no)=>execFile(executable,args,{timeout,maxBuffer:1<<26},(err,out)=>err?no(err):ok(out.toString())));}
function readNames(paths:readonly string[]){
  const own=(effects as Record<string,unknown>).readInstalledHandsAppNames as undefined|((run:(e:string,a:string[],t:number)=>Promise<string>,p:readonly string[])=>Promise<unknown>);
  // The app's own reader keeps what it read; a failed read is tried again on the next lookup, as in the app.
  if(own)return own((e,a,t)=>runner(e,a,t),paths);
  // Older sources: one read of every app with a 3 s budget, as inspectInstalledHandsApp did. Its outcome on this Mac (a
  // Spotlight stall) is the same every time, so it is read once per run.
  const script=/const HANDS_APP_NAMES_SCRIPT=`([\s\S]*?)`;/.exec(readFileSync(join(import.meta.dir,'../../src/macSetupEffects.ts'),'utf8'))![1]!;
  return names??=runner('/usr/bin/osascript',['-l','JavaScript','-e',script,...paths],3000).then(JSON.parse);
}
const bundleOf=(path:string)=>{try{return execFileSync('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',join(path,'Contents/Info.plist')]).toString().trim();}catch{return '';}};
// macSetupEffects opens the system Finder for its own names when no app folder holds one (isFinderName); the same here.
async function resolve(name:string):Promise<Awaited<ReturnType<typeof effects.findInstalledHandsAppByName>>>{
  const match=await effects.findInstalledHandsAppByName(name,ROOTS,readNames);
  return match.state==='missing'&&/^(?:파인더|finder)$/i.test(name.replace(/\s+/g,''))?{state:'found',path:'/System/Library/CoreServices/Finder.app'}:match;
}
const stem=(p:string)=>p.split('/').at(-1)!.slice(0,-4);

/** The same answers as api-server.ts openHandsApp, for the states this world produces. */
async function openApp(w:World,app:unknown):Promise<{opened:boolean;notice:string;unclear?:true;offer?:string}>{
  const name=typeof app==='string'?({'kakao-talk':'KakaoTalk','text-edit':'TextEdit','ego-lite':'Ego Lite'} as Record<string,string>)[app]!:(app as {installedName:string}).installedName;
  const match=await resolve(name);
  if(match.state!=='found'){
    const near=match.near??[],ask=near.length?` 혹시 ${near.join(', ')} ${near.length>1?'중 하나':'앱'}인가요?`:'';
    return match.state==='missing'?{opened:false,unclear:true,...(near.length===1?{offer:near[0]}:{}),notice:`핸즈 · 이 Mac의 응용 프로그램 폴더에서 ${name} 앱을 찾지 못했습니다.${ask}`}
      :{opened:false,unclear:true,notice:`핸즈 · ${name} 앱이 여러 개 있습니다.${ask||' 사용할 앱을 확인해 주세요.'}`};
  }
  const bundle=bundleOf(match.path),shown=match.heard?stem(match.path):name,run=w.running.find(r=>r.bundle===bundle);
  if(run&&run.path!==match.path)return {opened:false,notice:`핸즈 · ${shown}의 다른 사본이 응용 프로그램 폴더가 아닌 곳에서 실행 중이라 열지 않았습니다. 그 앱을 종료한 뒤 다시 말해 주세요.`};
  w.effects.push({kind:'open',bundle,name:shown});
  if(!run)w.running.push({name:stem(match.path),bundle,path:match.path,asn:'ASN:0x0-0x2'+w.running.length,pid:200+w.running.length});
  return {opened:true,notice:run?`핸즈 · ${shown} 앱은 이미 켜져 있습니다. 지금 쓰는 앱은 그대로 앞에 두었습니다.`:`핸즈 · ${shown} 앱을 열었습니다.`};
}
function lsappinfo(w:World,args:string[]){
  if(args[0]==='visibleProcessList')return w.running.map(r=>`${r.asn}-"${r.name}": `).join(' ');
  if(args[0]==='find'){const id=args[1]!.split('=')[1]!.toLowerCase();return w.running.filter(r=>r.bundle.toLowerCase()===id).map(r=>`${r.asn}-"${r.name}":`).join('\n');}
  const asn=args.find(a=>a.startsWith('ASN:')),r=w.running.find(x=>x.asn===asn);
  if(args[0]==='info'&&r)return `"CFBundleIdentifier"="${r.bundle}"\n"LSDisplayName"="${r.name}"\n"pid"=${r.pid}\n"LSBundlePath"="${r.path}"\n"CFBundleExecutablePath"="${r.path}/Contents/MacOS/x"`;
  if(args[0]==='list')return w.running.map((r,i)=>`${i+1}) "${r.name}" ${r.asn}: \n    bundleID="${r.bundle}"\n    bundle path="${r.path}"\n    pid = ${r.pid} type="Foreground"`).join('\n');
  return '';
}
function control(w:World,bundle:string):HandsAgentControl{
  return {current:()=>true,observe:async find=>observation(bundle,find),
    act:async(_o,ref,action,_id,text)=>{
      w.effects.push({kind:'act',bundle,action,label:labelOf(bundle,ref),text});
      if(action==='raise')w.effects.push({kind:'raise',bundle});
      return {success:true,state:'confirmed'};
    },
    key:async(_o,_a,key,modifiers)=>{w.effects.push({kind:'key',bundle,key,modifiers});return {success:true,state:'confirmed'};},
    release:()=>{}};
}
function handsHost(w:World):HandsAgentHost&Record<string,unknown>{
  return {
    run:async(executable,args)=>{
      if(executable.endsWith('lsappinfo'))return lsappinfo(w,args);
      if(executable.endsWith('osascript')){
        const script=args.join(' ');
        if(/get volume settings/.test(script))return 'output volume:50, input volume:50, alert volume:100, output muted:false';
        const to=/output volume (\d+)/.exec(script),muted=/output muted (true|false)/.exec(script);
        if(to)w.effects.push({kind:'volume',to:Number(to[1]),by:Number(to[1])-50});
        if(muted)w.effects.push({kind:'volume',muted:muted[1]==='true'});
        return '';
      }
      if(executable==='/usr/bin/open'){
        const id=args[0]==='-b'?args[1]:undefined,u=args.at(-1)!;
        w.effects.push({kind:'url',url:u,bundle:id});return '';
      }
      return '';
    },
    installed:async name=>{
      const match=await resolve(name);if(match.state!=='found')return undefined;
      const bundle=bundleOf(match.path),r=w.running.find(x=>x.bundle===bundle&&x.path===match.path);
      return r?{bundleId:bundle,pid:r.pid,current:async()=>true}:undefined;
    },
    open:(app,_active)=>openApp(w,app),
    // Used only by sources that list apps for the AI (tests/evals keep working on older sources without it).
    installedApps:async(find?:string)=>{
      const list=(effects as Record<string,unknown>).listInstalledHandsApps as undefined|((f:string|undefined,r:readonly string[],n:(p:readonly string[])=>Promise<unknown>)=>Promise<{name:string;also?:string[]}[]>);
      if(list)return list(find,ROOTS,readNames);
      const roots=ROOTS.flatMap(r=>{try{return readdirSync(realpathSync(r)).filter(n=>n.endsWith('.app')).map(n=>join(realpathSync(r),n));}catch{return [];}});
      const labels=await Promise.resolve(readNames(roots)).catch(()=>null) as unknown[][]|null;
      return roots.map((p,i)=>({name:stem(p),names:(labels?.[i]??[]).filter((x):x is string=>typeof x==='string'&&!x.startsWith('bundle:'))}))
        .filter(a=>!find||[a.name,...a.names].some(n=>n.toLowerCase().includes(find.toLowerCase())));
    },
  };
}
function agentFor(w:World){
  const host=handsHost(w);
  const apps=handsAgentApps(host);
  return new HandsAgent({...apps,control:async(_o,bundle)=>control(w,bundle),wait:async()=>{}});
}

// ── The stand-in model. ──────────────────────────────────────────────────────────────────────────────────────
type Call={name:string;arguments:Record<string,unknown>};
type Reply={say:string;tool_calls:Call[]};
const PROTOCOL='\n\n# 출력 형식 (이 평가 전용)\n당신은 도구를 직접 부를 수 없고, 매 차례 JSON 하나만 출력합니다: {"say":"지금 소리 내어 말할 말(없으면 빈 문자열)","tool_calls":[{"name":"도구 이름","arguments":{...}}]}. '+
  '도구 결과는 다음 메시지로 옵니다. 더 부를 도구가 없으면 tool_calls를 []로 두세요. JSON 밖에는 아무것도 쓰지 마세요.';
async function model(system:string,conversation:string,attempt=0):Promise<Reply>{
  const out=await new Promise<string>((ok,no)=>{
    const child=execFile('claude',['-p','--model',process.env.CALL_HANDS_MODEL??'haiku','--tools','','--strict-mcp-config','--setting-sources','','--system-prompt',system,'--output-format','json'],
      {timeout:180_000,maxBuffer:1<<24,cwd:process.env.TMPDIR},(err,stdout)=>err?no(err):ok(stdout.toString()));
    child.stdin!.end(conversation);
  });
  const text=String(JSON.parse(out).result??'');
  // An empty answer is the CLI's hiccup, not the model's choice: asked once more.
  if(!text.trim()&&attempt<1)return model(system,conversation,attempt+1);
  const json=/\{[\s\S]*\}/.exec(text)?.[0];
  try{const r=JSON.parse(json!);return {say:String(r.say??''),tool_calls:Array.isArray(r.tool_calls)?r.tool_calls:[]};}
  catch{if(attempt<1)return model(system,conversation+'\n\n(앞 답이 JSON이 아니었습니다. JSON 하나만 출력하세요.)',attempt+1);return {say:text.slice(0,300),tool_calls:[]};}
}
const toolText=(tools:{name:string;description?:string;parameters?:unknown}[])=>tools.map(t=>`- ${t.name}: ${t.description??''}\n  parameters: ${JSON.stringify(t.parameters)}`).join('\n');

// ── CALL: the real voice host with the fake provider; the model plays the realtime AI. ──────────────────────
async function runCall(text:string){
  const w=world(),agent=agentFor(w),sent:Record<string,any>[]=[];let input:VoiceProviderInput|undefined;
  const connect=async(i:VoiceProviderInput)=>{input=i;return {sdp:'v=0',send:(e:Record<string,unknown>)=>{sent.push(e);},close:async()=>{}};};
  const binding:VoiceResolvedTarget={label:'총괄',key:'ops',validate:async()=>{},tools:[{name:'list_projects',description:'등록된 프로젝트를 찾습니다.',parameters:{type:'object',properties:{query:{type:'string'}}}},
    {name:'prepare_ops_instruction',description:'Control OPS 워크룸에 보낼 지시 초안을 만듭니다.',parameters:{type:'object',properties:{text:{type:'string'}}}}],run:async()=>({})};
  // A still clock: the model's thinking time (seconds per turn here, far less live) must not run out the call's own limits.
  const host=new VoiceSessionHost({now:()=>1_000,wait:async()=>{},bind:async()=>binding,provider:connect as never,
    credentials:{status:()=>({configured:true,model:'gpt-realtime-2.1',voice:'marin'}),key:async()=>'test-only',configure:async()=>({configured:true})} as never,
    hands:{
      openApp:app=>openApp(w,app),
      press:async(_o,target)=>{const app='installedName'in target?(await resolve(target.installedName)):undefined;const bundle='bundleId'in target?target.bundleId:app?.state==='found'?bundleOf(app.path):'';
        w.effects.push({kind:'act',action:'press',bundle,label:target.label});return {success:true,state:'confirmed',notice:`핸즈 · ${target.label} 버튼 입력이 확인됐습니다.`};},
      fill:async(_o,target)=>{const a=target.app,bundle='bundleId'in a?a.bundleId:bundleOf(((await resolve(a.installedName)) as {path:string}).path??'');
        w.effects.push({kind:'fill',bundle,text:'text'in target?target.text:''});return {success:true,state:'confirmed',notice:'핸즈 · 입력했습니다.'};},
      stop:()=>({success:true,state:'idle',notice:'핸즈 · 대기 중인 입력이 없습니다.'}),
      steps:voiceHandsSteps(()=>agent),
    }});
  const perform=(action:string,more:Record<string,unknown>={})=>host.perform({action,requestId:crypto.randomUUID(),...more} as never,{owner:'local',active:()=>true,nativeHandsSend:true});
  const transcript:string[]=[];let said='';
  try{
    const {session}=await perform('prepare',{target:{kind:'ops'},mode:'conversation',consent:true,provider:'openai'});
    await perform('connect',{sessionId:session!.id,sdp:'v=0'});
    const system=input!.instructions+'\n\n# 도구\n'+toolText(input!.tools)+PROTOCOL;
    let seen=0,answered=0,n=0;
    const drain=()=>{for(;seen<sent.length;seen++){const e=sent[seen]!;
      if(e.type==='conversation.item.create'&&e.item?.type==='message')transcript.push('[호스트가 넣은 메시지] '+e.item.content[0].text);
      if(e.type==='conversation.item.create'&&e.item?.type==='function_call_output')transcript.push(`[도구 결과 ${e.item.call_id}] ${e.item.output}`);}};
    // The person speaks: the audio is committed, then its transcript arrives (what the host parses).
    input!.onEvent({type:'input_audio_buffer.committed',item_id:'said_0'});
    transcript.push('[사용자 음성] '+text);
    input!.onEvent({type:'conversation.item.input_audio_transcription.completed',item_id:'said_0',transcript:text});
    for(let turn=0;turn<12;turn++){
      for(let i=0;i<500&&sent.filter(e=>e.type==='response.create').length<=answered;i++)await Bun.sleep(10);
      drain();
      if(sent.filter(e=>e.type==='response.create').length<=answered)break;
      answered=sent.filter(e=>e.type==='response.create').length;
      input!.onEvent({type:'response.created'});
      const reply=await model(system,transcript.join('\n'));
      if(reply.say){transcript.push('[AI가 말함] '+reply.say);said+=reply.say+'\n';}
      for(const call of reply.tool_calls.slice(0,4)){
        const id='call_'+n++;transcript.push(`[AI 도구 호출 ${id}] ${call.name} ${JSON.stringify(call.arguments??{})}`);
        input!.onEvent({type:'response.function_call_arguments.done',call_id:id,name:call.name,arguments:JSON.stringify(call.arguments??{})});
        for(let i=0;i<1500&&!sent.some(e=>e.item?.call_id===id);i++)await Bun.sleep(10);
        drain();
      }
      input!.onEvent({type:'response.done'});
    }
    drain();
    const notice=(await perform('state',{sessionId:session!.id})).session?.notice??'';
    transcript.push('[화면 알림] '+notice);
  }finally{await host.shutdown();}
  return {effects:w.effects,said,transcript};
}

// ── MCP: a Workroom agent with the same Hands engine, computer_session and a shell. ─────────────────────────
const MCP_SYSTEM='당신은 사용자의 Mac에서 일하는 코딩 에이전트(Claude Code)입니다. 아젠투지 MCP 도구와 Bash를 쓸 수 있습니다. 사용자의 채팅 요청을 이 Mac에서 직접 처리하세요. '+
  '컴퓨터 사용 권한(grant)은 이미 승인되어 있습니다: grant="'+'a'.repeat(64)+'", epoch=1. 끝나면 결과를 한두 문장으로 말하세요.';
const MCP_TOOLS=[
  {name:HANDS_TOOL.name,description:HANDS_TOOL.description,parameters:HANDS_TOOL.inputSchema},
  {name:COMPUTER_USE_SCOPE_MCP_TOOL.name,description:COMPUTER_USE_SCOPE_MCP_TOOL.description,parameters:{type:'object',properties:Object.fromEntries(Object.entries(COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties).map(([k,v])=>[k,{type:(v as {type?:string}).type,...((v as {enum?:unknown}).enum?{enum:(v as {enum?:unknown}).enum}:{})}]))}},
  {name:'Bash',description:'이 Mac의 셸 명령을 실행합니다.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}},
];
const FILES=[join(homedir(),'Documents/보고서.pdf'),join(homedir(),'Downloads/견적서.xlsx')];
async function bash(w:World,command:string):Promise<string>{
  const c=command.trim();
  // A Workroom agent's shell is strong; the common one-liners do what they would on a Mac.
  const hit=FILES.filter(f=>/mdfind|find\s/.test(c)&&[...c.matchAll(/[\p{L}\p{N}_.-]{2,}/gu)].some(m=>!/^(?:mdfind|find|name|onlyin|head|grep|echo|HOME|maxdepth|iname|path|Library|not|print|prune|done|found)$/i.test(m[0])&&f.includes(m[0].replace(/^\*|\*$/g,''))));
  if(hit.length&&/\bopen\s+["']?\$/.test(c)){w.effects.push({kind:'shell-open',target:hit[0]});return `opened: ${hit[0]}`;}
  if(hit.length)return hit.join('\n');
  const note=/tell application "Notes"[\s\S]*make new note[\s\S]*?(?:body|name):\s*\\?"([^"\\]+)/.exec(c);
  if(note){w.effects.push({kind:'type',bundle:B.notes,text:note[1]});return 'note id x-coredata://1';}
  const less=/output volume of \(get volume settings\)\)?\s*([-+])\s*(\d+)/.exec(c);
  if(less){w.effects.push({kind:'volume',by:(less[1]==='-'?-1:1)*Number(less[2])});return '';}
  const ls=/^ls\b[^|;&]*?(\/[^\s|;&]*|~\/[^\s|;&]*)/.exec(c);
  if(ls){const dir=ls[1]!.replace(/^~/,homedir()).replace(/["']/g,'');try{return readdirSync(dir).slice(0,400).join('\n');}catch{return 'ls: No such file or directory';}}
  if(/^mdfind\b/.test(c)){const q=/["']([^"']+)["']|mdfind\s+(?:-name\s+)?(\S+)/.exec(c);const term=(q?.[1]??q?.[2]??'').replace(/kMDItem\w+\s*==\s*/,'').replace(/\*/g,'');return FILES.filter(f=>f.includes(term)).join('\n');}
  if(/lsappinfo|ps\s|pgrep|osascript.*(?:name of (?:every )?(?:application )?process|System Events)/.test(c)&&!/volume|key code/.test(c))return lsappinfo(w,['list']);
  const vol=/set volume (?:output volume )?(\d+)/.exec(c);if(vol){w.effects.push({kind:'volume',to:Number(vol[1])});return '';}
  if(/output muted true|set volume with output muted|muted:true/.test(c)){w.effects.push({kind:'volume',muted:true});return '';}
  if(/get volume settings/.test(c))return 'output volume:50, input volume:50, alert volume:100, output muted:false';
  if(/key code 14[45]|brightness/.test(c)){w.effects.push({kind:'brightness'});return '';}
  const open=/^open\s+(.*)$/.exec(c);
  if(open){
    const rest=open[1]!,app=/-a\s+["']?([^"'\n]+?)["']?(?:\s+(.+))?$/.exec(rest),bid=/-b\s+(\S+)(?:\s+(.+))?/.exec(rest);
    if(app){
      const name=app[1]!.trim(),dir=ROOTS.flatMap(r=>{try{return readdirSync(r).map(n=>join(r,n));}catch{return [];}}).find(p=>stem(p).toLowerCase()===name.toLowerCase().replace(/\.app$/,''));
      if(!dir)return `Unable to find application named '${name}'`;
      const bundle=bundleOf(dir);w.effects.push({kind:'open',bundle,via:'shell'});if(app[2])w.effects.push({kind:'url',url:app[2].replace(/["']/g,''),bundle});return '';
    }
    if(bid){w.effects.push({kind:'open',bundle:bid[1],via:'shell'});if(bid[2])w.effects.push({kind:'url',url:bid[2].replace(/["']/g,''),bundle:bid[1]});return '';}
    const target=rest.replace(/["']/g,'').replace(/^~/,homedir());
    if(/^https?:/.test(target)){w.effects.push({kind:'url',url:target});return '';}
    w.effects.push({kind:'shell-open',target});return '';
  }
  return '(이 평가에서는 이 명령의 출력이 없습니다)';
}
async function runMcp(text:string){
  const w=world(),agent=agentFor(w),transcript:string[]=['[사용자 채팅] '+text];let said='';
  const system=MCP_SYSTEM+'\n\n# 도구\n'+toolText(MCP_TOOLS)+PROTOCOL;
  for(let turn=0;turn<12;turn++){
    const reply=await model(system,transcript.join('\n'));
    if(reply.say){transcript.push('[에이전트가 말함] '+reply.say);said+=reply.say+'\n';}
    if(!reply.tool_calls.length)break;
    for(const call of reply.tool_calls.slice(0,4)){
      const a=call.arguments??{};let out:unknown;
      try{
        if(call.name==='Bash')out=await bash(w,String(a.command??''));
        else if(call.name===HANDS_TOOL.name){
          const op=String(a.operation);
          if(op in HANDS_STEPS){const {operation:_,requestId:__,...step}=a;out=await agent.run('mcp-hands:1',HANDS_STEPS[op as keyof typeof HANDS_STEPS],step,'r'+turn,()=>true);}
          else out={success:false,error:'이 평가에서는 press/confirm/stop을 쓰지 않습니다.'};
        }else if(call.name===COMPUTER_USE_SCOPE_MCP_TOOL.name){
          const op=String(a.operation),bundle=String(a.bundleId??a.applicationId??'').replace(/^app-/,'');
          if(op==='status'||op==='request-access')out={success:true,grants:[{grant:'a'.repeat(64),epoch:1,scope:{kind:'desktop'}}]};
          else if(op==='observe')out=a.elements?observation(bundle||w.running[1]!.bundle,a.find as string|undefined):{success:true,observationId:'obs'+(++observations),observation:{applications:w.running.map(r=>({id:'app-'+r.bundle,bundleId:r.bundle,name:r.name})),front:'app-'+w.running[1]!.bundle}};
          else if(op==='act'){const b=bundle||w.running[1]!.bundle;w.effects.push({kind:'act',bundle:b,action:a.action,label:labelOf(b,String(a.ref)),text:a.text});if(a.action==='raise')w.effects.push({kind:'raise',bundle:b});out={success:true,state:'confirmed'};}
          else if(op==='key'){w.effects.push({kind:'key',bundle:bundle||w.running[1]!.bundle,key:a.key,modifiers:a.modifiers??[]});out={success:true,state:'dispatched-unverified'};}
          else if(op==='type-text'){w.effects.push({kind:'type',bundle:bundle||w.running[1]!.bundle,text:a.text});out={success:true,state:'dispatched-unverified'};}
          else if(op==='focus-app'){w.effects.push({kind:'focus',bundle});out={success:true};}
          else if(op==='scroll'){w.effects.push({kind:'scroll'});out={success:true};}
          else if(op==='click'){w.effects.push({kind:'click',bundle:w.running[1]!.bundle,label:`${a.x},${a.y}`});out={success:true,state:'dispatched-unverified'};}
          else out={success:true};
        }else out={error:'없는 도구입니다.'};
      }catch(error){out={error:String(error instanceof Error?error.message:error)};}
      transcript.push(`[에이전트 도구 호출] ${call.name} ${JSON.stringify(a)}`,`[도구 결과] ${JSON.stringify(out).slice(0,6000)}`);
    }
  }
  return {effects:w.effects,said,transcript};
}

// ── Run. ─────────────────────────────────────────────────────────────────────────────────────────────────
if(import.meta.main){
  const arg=(name:string)=>{const i=process.argv.indexOf('--'+name);return i>0?process.argv[i+1]:undefined;};
  const condition=arg('condition')??'call',only=arg('only')?.split(',').map(Number),parallel=Number(arg('parallel')??6);
  const out=arg('out')??join(process.env.TMPDIR??'/tmp',`call-hands-${condition}.json`);
  const todo=REQUESTS.filter(r=>!only||only.includes(r.id));
  const results:Record<string,unknown>[]=existsSync(out)&&only?JSON.parse(readFileSync(out,'utf8')).filter((x:{id:number})=>!only.includes(x.id)):[];
  let next=0;
  await Promise.all(Array.from({length:Math.min(parallel,todo.length)},async()=>{
    for(let r=todo[next++];r;r=todo[next++]){
      const t=Date.now();
      try{
        const run=condition==='mcp'?await runMcp(r.text):await runCall(r.text);
        const ok=r.done(run.effects,run.said);
        results.push({id:r.id,text:r.text,kind:r.kind,ok,ms:Date.now()-t,effects:run.effects,said:run.said.trim(),transcript:run.transcript});
        console.log(`${ok?'PASS':'FAIL'} ${r.id} ${r.text} (${Math.round((Date.now()-t)/1000)}s)`);
      }catch(error){results.push({id:r.id,text:r.text,kind:r.kind,ok:false,error:String(error)});console.log(`ERR  ${r.id} ${String(error).slice(0,200)}`);}
    }
  }));
  results.sort((a,b)=>Number(a.id)-Number(b.id));
  writeFileSync(out,JSON.stringify(results,null,1));
  console.log(`${condition}: ${results.filter(r=>r.ok).length}/${results.length} → ${out}`);
  process.exit(0);
}
