/** Drive the installed Call window in an isolated Tart guest. Score observed app state, never the model's success text. */
import {spawnSync} from 'node:child_process';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

type App={name:string;bundleId:string};
type Check={kind:string;value?:string|boolean|{page:string;value:string};role?:string};
type Task={id:string;category:string;setup:{kind:string;app:string;description:string};turns:{say:string;check:Check}[];cleanup:string};
type Catalog={version:number;apps:Record<string,App>;pages:Record<string,string>;tasks:Task[]};
type Element={role:string;value:string;description:string;name:string};
type WindowState={name:string;url:string;minimized:boolean;fullscreen:boolean;elements:Element[]};
type State={foreground:string;running:boolean;pid?:number;windowCount:number;windows:WindowState[];receipt:string};
type ControlPoint={x:number;y:number;enabled:boolean};
type CallPanel={editor:ControlPoint;send:ControlPoint;value:string;focused:boolean;providerPanel:boolean;dismiss?:ControlPoint};
type Verdict='pass'|'fail'|'blocked';
type Result={id:string;category:string;verdict:Verdict;reason?:string;elapsedMs:number;turns:{say:string;check:Check;before:unknown;after:unknown;receipt?:string;elapsedMs:number;afterSubmitMs:number;passed:boolean}[]};

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const catalog=JSON.parse(readFileSync(join(root,'tests/fixtures/hands-real-tasks.json'),'utf8')) as Catalog;
const args=process.argv.slice(2);
const usage='bun scripts/hands-real-tasks.ts --list [--match text] | --vm atz-VM [--version X.Y.Z] [--match text] [--skip n] [--limit n] [--out dir]';
const q=(text:string)=>"'"+text.replaceAll("'","'\\''")+"'";
const normalize=(text:string)=>text.normalize('NFC').replaceAll('\r\n','\n').replaceAll('\u2212','-');
const normal=(text:string)=>normalize(text).replace(/\p{Bidi_Control}/gu,'').replace(/\s+/gu,' ').trim();
const sleep=(ms:number)=>Bun.sleep(ms);
const rejectionNotice:Record<string,RegExp>={
  app: /앱을 찾지 못|응용 프로그램.*없|설치된 앱.*없/,
  target: /(?:버튼|입력란|칸|대상|요소).*(?:찾지 못|확인하지 못|없|보류)/,
  profile: /프로필.*(?:찾지 못|없)/,
};
const terminalNotice=/열지 않았|찾지 못|없습니다|멈췄습니다|보류했습니다|승인이 필요|권한을 확인|실행할 수 없|(?:실행 중인 앱 하나를|열린 창과 입력칸을 하나로|창과 버튼을 하나로) 확인하지 못했습니다/;

function arg(name:string){
  const index=args.indexOf(name);
  if(index<0)return;
  const value=args[index+1];
  if(!value||value.startsWith('--'))throw Error('Missing '+name+' value');
  return value;
}

function validate(){
  const checks=new Set(['foreground','ax-value','page','page-value','document-text','minimized','fullscreen','document-window','fixture-window','rejected']);
  const preparations=new Set(['idle','calculator','text','text-fullscreen','browser-home','browser-long','browser-bottom']);
  const ids=new Set<string>();
  if(catalog.version!==1||catalog.tasks.length!==100)throw Error('Expected 100 version-1 tasks');
  for(const task of catalog.tasks){
    if(!/^[a-z0-9-]+$/.test(task.id)||ids.has(task.id)||!catalog.apps[task.setup.app]||
      !preparations.has(task.setup.kind)||!task.setup.description||!task.cleanup||!task.turns.length||
      task.turns.some(({say,check})=>!say||!checks.has(check.kind)))throw Error('Bad task '+task.id);
    ids.add(task.id);
  }
}

const controlWindow=String.raw`
function run([bundle,marker,operation]){
  if(!marker.startsWith('ATZ Hands QA '))throw Error('Not a benchmark window');
  const se=Application('System Events');
  const p=se.applicationProcesses.whose({bundleIdentifier:bundle})()[0];
  if(!p)return 'no process';
  const found=p.windows().filter(w=>w.name().includes(marker));
  if(found.length!==1)return 'no exact test window';
  const w=found[0];
  if(operation==='fullscreen')w.attributes.byName('AXFullScreen').value=true;
  else if(operation==='close'){
    if(w.attributes.byName('AXFullScreen').value())w.attributes.byName('AXFullScreen').value=false;
    w.attributes.byName('AXCloseButton').value().actions.byName('AXPress').perform();
  } else if(operation==='discard-fixture'&&bundle==='com.apple.TextEdit'){
    const sheets=w.sheets();
    if(sheets.length!==1)return 'no fixture save sheet';
    const labels=["Don't Save","Don’t Save","저장 안 함","저장하지 않음"];
    const choices=sheets[0].buttons().filter(button=>labels.includes(button.name())&&button.enabled());
    if(choices.length!==1)return 'no exact fixture discard button';
    choices[0].actions.byName('AXPress').perform();
  } else {
    throw Error('Unknown test window operation');
  }
  return 'ok';
}`;

const serveFixture=String.raw`
require 'webrick'
root = ARGV.fetch(0)
server = WEBrick::HTTPServer.new(BindAddress: '127.0.0.1', Port: 0, DocumentRoot: File.join(root, 'site'),
  Logger: WEBrick::Log.new(File::NULL), AccessLog: [])
File.write(File.join(root, 'port'), server.config[:Port].to_s)
trap('TERM') { server.shutdown }
server.start
`;

function guest(vm:string,command:string,timeout=24_000){
  const result=spawnSync(join(root,'scripts/tart/vm.sh'),['exec',vm,'export PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8; '+command],
    {encoding:'utf8',timeout,maxBuffer:5*1024*1024});
  if(result.error||result.status!==0)throw Error((result.error?.message||result.stderr||result.stdout||'Guest command failed').trim().slice(0,450));
  return result.stdout.trim();
}

function put(vm:string,path:string,value:string|Buffer){
  const encoded=(typeof value==='string'?Buffer.from(value,'utf8'):value).toString('base64');
  guest(vm,`/usr/bin/printf '%s' ${q(encoded)} | /usr/bin/base64 -D > ${q(path)}`);
}

function installObserver(vm:string,work:string){
  const folder=mkdtempSync(join(tmpdir(),'atz-hands-observe-'));
  try{
    const executable=join(folder,'hands-observe');
    const build=spawnSync('/usr/bin/swiftc',['-O','-o',executable,join(root,'scripts/tart/hands-observe.swift')],
      {encoding:'utf8',timeout:30_000});
    if(build.status!==0)throw Error(build.stderr||build.error?.message||'Guest observer compilation failed');
    const copy=spawnSync(join(root,'scripts/tart/vm.sh'),['copy-to',vm,executable,join(work,'hands-observe')],
      {encoding:'utf8',timeout:15_000});
    if(copy.status!==0)throw Error(copy.stderr||copy.error?.message||'Guest observer transfer failed');
  } finally {
    rmSync(folder,{recursive:true});
  }
}

function osa(vm:string,script:string,values:string[],jxa=false){
  return guest(vm,`/usr/bin/osascript ${jxa?'-l JavaScript ':''}${q(script)} ${values.map(q).join(' ')}`);
}

function getState(vm:string,workspace:string,app:App,marker:string,readTargetUi=true):State{
  return JSON.parse(guest(vm,[join(workspace,'hands-observe'),app.bundleId,marker,readTargetUi?'yes':'no']
    .map(q).join(' '))) as State;
}

function vnc(vncFile:string,values:string[]){
  const venv=process.env.ATZ_VENV??join(homedir(),'.hermes','cache','scratch','tart','venv');
  const result=spawnSync(join(venv,'bin','python'),[join(root,'scripts/tart/vnc.py'),'--url-file',vncFile,...values],
    {encoding:'utf8',timeout:9000});
  if(result.error||result.status!==0)throw Error((result.error?.message||result.stderr||'VNC operation failed').trim().slice(0,350));
}

async function submitThroughCall(vm:string,vncFile:string,work:string,phrase:string):Promise<{sentAt:number;blocked?:string}>{
  const inspect=(focus=false)=>JSON.parse(guest(vm,[join(work,'hands-observe'),'call-panel',
    '아젠투지 호출','아젠투지에게 입력','입력한 글 보내기',focus?'yes':'no','대화 패널 닫기','OpenAI 공식 API 키 발급 페이지']
    .map(q).join(' '))) as CallPanel;
  const click=(point:ControlPoint)=>{
    if(!point.enabled||point.x<=0||point.y<=0)throw Error('Call control is not available');
    vnc(vncFile,['click',String(point.x),String(point.y)]);
  };
  const clearCaseDraft=async()=>{
    for(let attempt=0;attempt<3;attempt++){
      const panel=inspect();
      if(!panel.value)return;
      if(panel.value!==phrase||panel.providerPanel)break;
      if(!panel.focused){click(panel.editor);await sleep(250);}
      const focused=inspect(true);
      if(focused.focused&&focused.value===phrase){
        guest(vm,`/usr/bin/osascript -e 'tell application "System Events" to keystroke "a" using command down' -e 'tell application "System Events" to key code 51'`);
        await sleep(250);
      }
    }
    if(inspect().value===phrase)throw Error('Fixture draft could not be cleared');
  };
  const finishProviderGate=async(panel:CallPanel,sentAt:number)=>{
    for(let attempt=0;attempt<3&&panel.providerPanel&&panel.dismiss;attempt++){
      click(panel.dismiss);
      await sleep(350);
      panel=inspect();
    }
    if(panel.providerPanel)throw Error('Fixture draft could not be cleared because the provider panel stayed open');
    await clearCaseDraft();
    return {sentAt,blocked:'Call requested external AI credentials and text-sharing consent'};
  };
  const before=inspect();
  if(before.providerPanel&&before.value===phrase)return finishProviderGate(before,performance.now());
  if(before.value)throw Error('The Call composer already has a draft');
  click(before.editor);
  await sleep(200);
  const afterClick=inspect();
  if(!afterClick.focused&&!afterClick.value){
    guest(vm,'/usr/bin/open -b com.intenet.agentstozbycs');
    await sleep(350);
    click(inspect().editor);
    await sleep(250);
  }
  if(!inspect(true).focused)throw Error('Call did not receive keyboard focus');
  const encoded=Buffer.from(phrase,'utf8').toString('base64');
  guest(vm,`/usr/bin/printf '%s' ${q(encoded)} | /usr/bin/base64 -D | /usr/bin/pbcopy`);
  if(!inspect().focused)throw Error('Call lost keyboard focus before paste');
  guest(vm,`/usr/bin/osascript -e 'tell application "System Events" to keystroke "v" using command down'`);
  await sleep(250);
  const ready=inspect();
  if(!ready.focused||ready.value!==phrase)throw Error('The complete test input did not reach Call');
  const sentAt=performance.now();
  try{click(ready.send);}
  catch(error){await clearCaseDraft();throw error;}
  for(let attempt=0;attempt<6;attempt++){
    await sleep(200);
    const panel=inspect();
    if(panel.providerPanel)return finishProviderGate(panel,sentAt);
    if(panel.value==='')return {sentAt};
  }
  await clearCaseDraft();
  throw Error('Call submission was not confirmed');
}

function html(marker:string,page:string,label:string){
  const search='<label for="q">검색어</label><input id="q" aria-label="검색어" type="text">';
  const links=Object.entries(catalog.pages).map(([id,title])=>`<p><a href="${id}.html">${title}</a></p>`).join('');
  const article=page==='long'?'<section style="height:400vh"><h2>긴 시험 문서</h2><p>스크롤 시험용 내용입니다.</p></section><footer>맨 아래</footer>':'';
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><title>${marker} ${page}</title>
<style>body{font:20px system-ui;margin:48px}input{margin:12px;font-size:22px}</style><h1>${label}</h1>${search}
${page==='home'?links:article}
<script>if(location.pathname.endsWith('/long.html')){
 if(location.hash==='#bottom')requestAnimationFrame(()=>scrollTo(0,document.documentElement.scrollHeight));
 addEventListener('scroll',()=>history.replaceState(null,'',scrollY<=1?'#top':scrollY+innerHeight>=document.documentElement.scrollHeight-2?'#bottom':'#scrolled'));
}</script></html>`;
}

function matching(state:State,marker:string){
  return marker?state.windows.filter(window=>window.name.includes(marker)):state.windows;
}

function observe(check:Check,state:State,marker:string){
  const windows=matching(state,marker);
  const w=windows[0];
  switch(check.kind){
    case 'foreground':return {front:state.foreground,running:state.running,windows:windows.length};
    case 'ax-value':return windows.flatMap(window=>window.elements).filter(e=>!check.role||e.role===check.role)
      .flatMap(e=>[e.value,e.name,e.description]).map(normal).filter(Boolean).slice(0,180);
    case 'document-text':return windows.flatMap(window=>window.elements).filter(e=>e.role==='AXTextArea').map(e=>normalize(e.value));
    case 'page':case 'page-value':return {
      titles:windows.map(window=>window.name),urls:windows.map(window=>window.url),
      values:windows.flatMap(window=>window.elements).filter(e=>e.role===check.role).map(e=>normalize(e.value)),
    };
    case 'document-window':case 'fixture-window':return windows.length>0;
    case 'minimized':return w?.minimized;
    case 'fullscreen':return w?.fullscreen;
    case 'rejected':return {
      notice:state.receipt, running:state.running, windowCount:state.windowCount,
      windows:windows.map(window=>({name:window.name,url:window.url,
        fields:window.elements.filter(e=>e.role==='AXTextField').map(e=>e.value)})),
    };
    default:throw Error('Unknown check '+check.kind);
  }
}

function settled(check:Check,now:unknown,before:unknown,app:App,marker:string){
  switch(check.kind){
    case 'foreground':{
      const current=now as {front:string;running:boolean;windows:number};
      const previous=before as typeof current;
      return (current.front===app.bundleId&&previous.front!==current.front)||(!previous.running&&current.running);
    }
    case 'ax-value':case 'document-text':return (now as string[]).includes(String(check.value))&&!(before as string[]).includes(String(check.value));
    case 'document-window':case 'fixture-window':case 'minimized':case 'fullscreen':
      return now===check.value&&before!==now;
    case 'page':case 'page-value':{
      const expected=typeof check.value==='object'?check.value:{page:String(check.value)};
      const pageMatches=(state:unknown)=>{
        const {titles,urls}=state as {titles:string[];urls:string[]};
        return ['top','bottom','scrolled'].includes(expected.page)?urls.some(url=>url.endsWith('#'+expected.page)):
          titles.includes(marker+' '+expected.page)||urls.some(url=>url.endsWith('/'+expected.page+'.html'));
      };
      if(!pageMatches(now))return false;
      if('value' in expected){
        const current=now as {values:string[]};
        const prior=before as {values:string[]};
        return current.values.includes(expected.value)&&!(pageMatches(before)&&prior.values.includes(expected.value));
      }
      return !pageMatches(before);
    }
    case 'rejected':{
      const {notice,...state}=now as {notice:string;running:boolean;windowCount:number;windows:WindowState[]};
      const previous=before as typeof state & {notice:string};
      const {notice:oldNotice,...previousState}=previous;
      return JSON.stringify(previousState)===JSON.stringify(state)&&notice!==oldNotice&&
        rejectionNotice[String(check.value)]?.test(notice.split('\n').at(-1)??'')===true;
    }
    default:return false;
  }
}

async function prepare(vm:string,work:string,origin:string,task:Task,app:App,marker:string){
  const kind=task.setup.kind;
  if(kind==='idle')return;
  if(kind==='calculator'){
    guest(vm,`/usr/bin/open -b ${q(app.bundleId)}`);
    for(let attempt=0;attempt<12;attempt++){
      if(getState(vm,work,app,'').foreground===app.bundleId){
        guest(vm,`/usr/bin/osascript -e 'tell application "System Events"
          set activeApp to first application process whose frontmost is true
          if (bundle identifier of activeApp) is "com.apple.calculator" then keystroke "c"
        end tell'`);
        return;
      }
      await sleep(350);
    }
    throw Error('Calculator did not come to the front during preparation');
  }
  if(kind.startsWith('text')){
    const file=join(work,marker+'.txt');
    put(vm,file,'');
    guest(vm,`/usr/bin/open -b ${q(app.bundleId)} ${q(file)}`);
    if(kind==='text-fullscreen'){
      for(let attempt=0;attempt<12;attempt++){
        if(osa(vm,join(work,'window.js'),[app.bundleId,marker,'fullscreen'],true)==='ok')return;
        await sleep(350);
      }
      throw Error('The isolated document did not enter full screen');
    }
    return;
  }
  for(const [page,label] of Object.entries({...catalog.pages,home:'핸즈 시험 홈페이지',long:'긴 시험 페이지'})){
    put(vm,join(work,'site',page+'.html'),html(marker,page,label));
  }
  const start=kind==='browser-home'?'home.html':kind==='browser-bottom'?'long.html#bottom':'long.html#top';
  const url=origin+'/'+start;
  guest(vm,`/usr/bin/osascript -e ${q('tell application id "com.apple.Safari" to make new document with properties {URL:'+JSON.stringify(url)+'}')}`);
}

async function closeFixture(vm:string,work:string,app:App,marker:string){
  const script=join(work,'window.js');
  if(osa(vm,script,[app.bundleId,marker,'close'],true)!=='ok'){
    if(matching(getState(vm,work,app,marker),marker).length)throw Error('Could not identify exactly one fixture window to close');
    return;
  }
  for(let attempt=0;attempt<6;attempt++){
    if(!matching(getState(vm,work,app,marker),marker).length)return;
    if(app.bundleId==='com.apple.TextEdit'){
      osa(vm,script,[app.bundleId,marker,'discard-fixture'],true);
    }
    await sleep(250);
  }
  throw Error('The exact test window did not close');
}

async function runTask(vm:string,vncFile:string,work:string,origin:string,task:Task,installed:Set<string>):Promise<Result>{
  const started=performance.now();
  const app=catalog.apps[task.setup.app]!;
  const result:Result={id:task.id,category:task.category,verdict:'blocked',elapsedMs:0,turns:[]};
  const marker=task.setup.kind==='idle'||task.setup.kind==='calculator'?'':'ATZ Hands QA '+task.id;
  const readTargetUi=Boolean(marker)||task.setup.kind==='calculator';
  let initial:State|undefined;
  let observedPid:number|undefined;
  try {
    if(!installed.has(app.bundleId))throw Error('Target app is not installed in the guest: '+app.name);
    initial=getState(vm,work,app,marker,readTargetUi);
    await prepare(vm,work,origin,task,app,marker);
    if(marker){
      const readyBy=performance.now()+12_000;
      while(!matching(getState(vm,work,app,marker),marker).length){
        if(performance.now()>=readyBy)throw Error('The exact fixture window is not visible');
        await sleep(350);
      }
    }
    for(const turn of task.turns){
      const state=getState(vm,work,app,marker,readTargetUi);
      if(marker&&!matching(state,marker).length)throw Error('The exact fixture window is not visible');
      const before=observe(turn.check,state,marker);
      if(turn.check.kind==='foreground'&&state.foreground===app.bundleId)throw Error('The target was already in the foreground before the task');
      const at=performance.now();
      const {sentAt,blocked}=await submitThroughCall(vm,vncFile,work,turn.say);
      if(blocked){
        const after=observe(turn.check,getState(vm,work,app,marker,readTargetUi),marker);
        result.turns.push({...turn,before,after,receipt:blocked,elapsedMs:Math.round(performance.now()-at),
          afterSubmitMs:Math.round(performance.now()-sentAt),passed:false});
        result.reason=blocked;
        return result;
      }
      let after:unknown,receipt:string|undefined,passed=false;
      while(performance.now()-sentAt<45_000){
        const observed=getState(vm,work,app,marker,readTargetUi);
        observedPid=observed.pid;
        after=observe(turn.check,observed,marker);
        if(observed.receipt!==state.receipt)receipt=observed.receipt.split('\n').at(-1);
        if(settled(turn.check,after,before,app,marker)){passed=true;break;}
        if(receipt&&terminalNotice.test(receipt))break;
        await sleep(550);
      }
      result.turns.push({...turn,before,after,receipt,elapsedMs:Math.round(performance.now()-at),
        afterSubmitMs:Math.round(performance.now()-sentAt),passed});
      if(!passed){result.verdict='fail';result.reason='Expected observed change did not occur';return result;}
      if(task.turns.length>1)await sleep(750);
    }
    result.verdict='pass';
    return result;
  } catch(error){
    result.reason=String(error).slice(0,500);
    return result;
  } finally {
    try {
      if(initial&&marker){
        await closeFixture(vm,work,app,marker);
      } else if(result.verdict==='pass'&&initial&&!initial.running&&observedPid&&Number.isSafeInteger(observedPid)&&
        (task.category==='open'||task.setup.kind==='calculator')){
        const live=getState(vm,work,app,'',false);
        if(live.pid===observedPid)guest(vm,`/bin/kill -TERM ${observedPid}`);
      }
    } catch(error){
      result.reason=[result.reason,'Cleanup could not be confirmed: '+String(error).slice(0,140)].filter(Boolean).join('. ');
    }
    result.elapsedMs=Math.round(performance.now()-started);
  }
}

function installedApps(vm:string){
  const roots=['/Applications','/System/Applications','/System/Applications/Utilities','/System/Cryptexes/App/System/Applications'];
  const scan=`for path in ${roots.map(path=>q(path)+'/*.app').join(' ')} "$HOME/Applications/"*.app; do
    /usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$path/Contents/Info.plist" 2>/dev/null || true
  done`;
  return new Set(guest(vm,`/bin/bash -c ${q(scan)}`).split('\n'));
}

async function main(){
  validate();
  const filter=arg('--match')??'';
  const skip=Number(arg('--skip')??0);
  const limit=Number(arg('--limit')??100);
  if(!Number.isInteger(skip)||skip<0||skip>=100)throw Error('Invalid skip count');
  if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Invalid task limit');
  const categoryMatch=catalog.tasks.some(t=>t.category===filter);
  const tasks=catalog.tasks.filter(t=>categoryMatch?t.category===filter:t.id.includes(filter)).slice(skip,skip+limit);
  if(!tasks.length)throw Error('No matching tasks');
  if(args.includes('--list')){
    for(const task of tasks)console.log([task.id,task.category,task.turns.map(t=>t.say).join(' / ')].join('\t'));
    return;
  }
  const vm=arg('--vm');
  if(!vm||!/^atz-[a-zA-Z0-9-]+$/.test(vm))throw Error(usage);
  if(!guest(vm,'/usr/sbin/sysctl -n hw.model').startsWith('VirtualMac'))throw Error('Only a macOS virtual machine can run this test');
  const version=guest(vm,"/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' /Applications/AgentsToZ_byCS.app/Contents/Info.plist");
  const vncState=spawnSync(join(root,'scripts/tart/vm.sh'),['vnc',vm],{encoding:'utf8',timeout:5000});
  const vncFile=vncState.stdout?.trim();
  if(vncState.status!==0||!vncFile)throw Error('The headless guest needs a VNC state file');
  const wanted=arg('--version');
  if(wanted&&version!==wanted)throw Error(`Guest version is ${version}, expected ${wanted}`);
  const out=resolve(arg('--out')??join(root,'.agentstoz','maintainer','hands-real-tasks',new Date().toISOString().replaceAll(':','-')));
  mkdirSync(out,{recursive:true,mode:0o700});
  const work=guest(vm,'/usr/bin/mktemp -d /tmp/atz-hands-bench.XXXXXX');
  if(!/^\/tmp\/atz-hands-bench\.[a-zA-Z0-9]+$/.test(work))throw Error('Unexpected guest fixture path');
  guest(vm,`/bin/mkdir ${q(join(work,'site'))}`);
  installObserver(vm,work);
  put(vm,join(work,'window.js'),controlWindow);
  put(vm,join(work,'fixture.rb'),serveFixture);
  const serverPid=Number(guest(vm,`/usr/bin/nohup /usr/bin/ruby ${q(join(work,'fixture.rb'))} ${q(work)} </dev/null >/dev/null 2>&1 & echo $!`));
  if(!Number.isSafeInteger(serverPid)||serverPid<1)throw Error('Fixture website did not start');
  const installed=installedApps(vm);
  writeFileSync(join(out,'environment.json'),JSON.stringify({vm,version,work,kind:'Call text',observer:'native AX',callInspector:'native AX',
    selected:tasks.length},null,2)+'\n',{flag:'wx',mode:0o600});
  const report:Record<Verdict,number>={pass:0,fail:0,blocked:0};
  const categories:Record<string,Record<Verdict,number>>={};
  let stopped=false;
  const stop=()=>{stopped=true;};
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  try {
    let port=0;
    for(let attempt=0;attempt<12;attempt++){
      port=Number(guest(vm,`/bin/cat ${q(join(work,'port'))} 2>/dev/null || true`));
      if(port>0&&port<65536)break;
      await sleep(200);
    }
    if(!Number.isInteger(port)||port<1||port>65535)throw Error('The guest loopback fixture website did not start');
    const origin=`http://127.0.0.1:${port}`;
    for(const task of tasks){
      if(stopped)break;
      const result=await runTask(vm,vncFile,work,origin,task,installed);
      report[result.verdict]++;
      const group=categories[task.category]??={pass:0,fail:0,blocked:0};
      group[result.verdict]++;
      appendFileSync(join(out,'results.jsonl'),JSON.stringify(result)+'\n',{mode:0o600});
      console.log(`${result.verdict}\t${result.id}\t${result.reason??''}`);
      if(result.reason?.includes('Fixture draft could not be cleared'))stop();
    }
  } finally {
    try{
      guest(vm,`owned=$(/bin/ps -p ${serverPid} -o command=); case "$owned" in *${q(join(work,'fixture.rb'))}*) /bin/kill -TERM ${serverPid} ;; esac
        /usr/bin/find ${q(join(work,'site'))} ${q(work)} -maxdepth 1 -type f -delete &&
        /bin/rmdir ${q(join(work,'site'))} ${q(work)}`);
    }
    catch(error){console.error('Guest fixture cleanup incomplete: '+String(error).slice(0,240));}
  }
  writeFileSync(join(out,'summary.json'),JSON.stringify({version,selected:tasks.length,stopped,...report,categories},null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({version,...report,evidence:out}));
  if(stopped)process.exitCode=130;
  else if(report.fail||report.blocked)process.exitCode=1;
}

await main();
