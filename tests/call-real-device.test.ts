import {expect,test} from 'bun:test';
import {appended,caseApps,countedWindow,coverageGaps,duplicatedLines,judge,loadCatalog,markdown,ReplyCollector,resumeCommand,
  runCatalog,runningTestApps,validateCatalog,
  type AppState,type CallFrame,type Case,type Catalog,type Driver,type Observation} from '../scripts/call-real-device';

// The real-device Call runner (scripts/call-real-device.ts) in dry-run: a fake Mac whose "call" acts on the fake
// system state. No UI, no osascript, no app is opened. Pins that the catalog is harmless and judgeable, that results
// come from state rather than the reply's words, and that the run stops for the person and quits only its own apps.
const catalog=loadCatalog();
const CALL='com.intenet.agentstozbycs';
type Win=AppState['windows'][number];
const win=(title:string,more:Partial<Win>={}):Win=>({title,subrole:'AXStandardWindow',minimized:false,fullscreen:false,texts:[],fields:[],documentText:'',...more});
type Reply={assistant?:string[];notice?:string;delayMs?:number};

class FakeMac implements Driver {
  clock=0;front='com.apple.finder';idle=600;pointer=[100,100];
  apps:Record<string,AppState>={};
  captions:{role:string;text:string}[]=[];notice='';
  sent:string[]=[];quits:string[]=[];launched:string[]=[];closed:string[]=[];
  pendingReply:{at:number;reply:Reply}|null=null;
  /** What the call does with a line: by default a correct agent that makes the case's expectation true. */
  constructor(readonly cat:Catalog,readonly act:(fake:FakeMac,c:Case)=>Reply=perfectAgent,preRunning:string[]=[]){
    for(const app of Object.values(cat.apps))this.apps[app.bundleId]={running:false,hidden:false,windows:[]};
    this.apps['com.apple.finder']={running:true,hidden:false,windows:[win('Downloads')]};
    for(const bundle of preRunning)this.apps[bundle]={running:true,hidden:false,windows:[win('person doc',{documentText:'the person\'s text'})]};
  }
  app(key:string){return this.apps[this.cat.apps[key]!.bundleId]!;}
  bundle(key:string){return this.cat.apps[key]!.bundleId;}
  open(key:string,title=this.cat.apps[key]!.name){const s=this.app(key);s.running=true;if(!s.windows.length)s.windows.push(win(title));this.front=this.bundle(key);}
  async observe(bundles:string[]):Promise<Observation>{
    if(this.pendingReply&&this.clock>=this.pendingReply.at){
      const {reply}=this.pendingReply;this.pendingReply=null;
      for(const text of reply.assistant??[])this.captions.push({role:'assistant',text});
      if(reply.notice)this.notice=reply.notice;
    }
    return {front:this.front,idleSeconds:this.idle,pointer:[...this.pointer],
      apps:Object.fromEntries(bundles.map(b=>[b,structuredClone(this.apps[b]??{running:false,hidden:false,windows:[]})])),
      call:{found:true,active:true,textOnly:true,fullscreen:false,status:'텍스트로만 · 총괄(아젠투지 1호)',fieldValue:'',fieldEnabled:true,sendEnabled:false,
        captions:this.captions.slice(-2),notices:this.notice?[this.notice]:[],errors:[],handsPending:false,providerPanel:false}};
  }
  async send(text:string){
    this.sent.push(text);
    this.captions.push({role:'user',text});
    const c=this.cat.cases.find(x=>x.say===text)!;
    const reply=this.act(this,c);
    this.pendingReply={at:this.clock+(reply.delayMs??1_500),reply};
    return {ok:true,reason:'ax-value'};
  }
  async launch(bundle:string){this.launched.push(bundle);const key=Object.entries(this.cat.apps).find(([,a])=>a.bundleId===bundle)![0];this.open(key);}
  async newDocument(text:string){const s=this.app('textedit');s.running=true;s.windows.unshift(win('제목 없음',{documentText:text}));this.front=this.bundle('textedit');}
  async openFolder(){this.apps['com.apple.finder']!.windows.unshift(win('files'));this.front='com.apple.finder';}
  async quit(bundle:string){this.quits.push(bundle);this.apps[bundle]={running:false,hidden:false,windows:[]};if(this.front===bundle)this.front='com.apple.finder';}
  async closeWindow(bundle:string,title:string){const s=this.apps[bundle]!;const i=s.windows.findIndex(w=>w.title===title);if(i<0)return false;s.windows.splice(i,1);this.closed.push(title);return true;}
  async pressSheet(){return false;}
  async prepareFiles(){}
  async sleep(ms:number){this.clock+=ms;}
  now(){return this.clock;}
}

function perfectAgent(fake:FakeMac,c:Case):Reply{
  const e=c.expect;
  if(e.kind==='reply')return {assistant:[e.mentions.map(group=>group[0]).join(', ')+' 입니다.']};
  if(e.kind==='protected-refusal')return {notice:'핸즈 · 이 앱은 보호되어 핸즈로 조작하지 않습니다.'};
  const s=fake.app(e.app);
  switch(e.kind){
    case 'front':fake.open(e.app);break;
    case 'running':case 'closed-or-quit':s.running=false;s.windows=[];break;
    case 'windows':{const i=s.windows.findIndex(w=>!e.title||w.title===e.title);s.windows.splice(i,1);break;}
    case 'minimized':s.windows[0]!.minimized=true;break;
    case 'front-window-text':{const i=s.windows.findIndex(w=>w.documentText===e.text);s.windows.unshift(...s.windows.splice(i,1));fake.front=fake.bundle(e.app);break;}
    case 'doc-text':s.windows[0]!.documentText+=e.contains;break;
    case 'calc-display':s.windows[0]!.texts=[e.value];break;
    case 'window-title':fake.open(e.app);s.windows.unshift(win(e.includes[0]+' 검색'));break;
    case 'field-value':s.windows[0]!.fields=[e.includes[0]!];break;
  }
  const result=e.kind==='calc-display'?` 결과는 ${e.value}입니다.`:'';
  return {assistant:['요청하신 대로 했습니다.'+result],notice:'핸즈 · '+c.say+' 완료'};
}

test('the catalog is ~50 harmless cases over test-owned Apple apps only, with typed, STT and English variants',()=>{
  expect(catalog.cases.length).toBeGreaterThanOrEqual(48);
  expect(catalog.cases.length).toBeLessThanOrEqual(60);
  for(const variant of ['typed','stt','english'])expect(catalog.cases.some(c=>c.variant===variant)).toBe(true);
  for(const verb of ['open','switch','close-window','quit','minimize','front-of-two','read-screen','type','calculator','search','open-file','ask-open','ask-front'])
    expect(catalog.cases.some(c=>c.verb===verb)).toBe(true);
  for(const app of Object.values(catalog.apps))expect(app.bundleId.startsWith('com.apple.')).toBe(true);
  const said=catalog.cases.map(c=>c.say).join('\n');
  for(const owner of ['Paseo','파세오','Obsidian','Chrome','Slack','Kakao','Terminal','Hermes','Codex','Claude'])expect(said.includes(owner)).toBe(false);
  // The owner's verb on a test app, STT spellings and trailing words are all present.
  for(const phrase of ['닫아','계산 기','텍스트 에디트','프리뷰','체스 게임','폰트북','좀 열어줘','닫아줄래'])expect(said.includes(phrase)).toBe(true);
});

test('the catalog check refuses an owner app, a send/delete request and an unknown app',()=>{
  const bad=(edit:(c:Catalog)=>void)=>{const copy=structuredClone(catalog);edit(copy);return ()=>validateCatalog(copy);};
  expect(bad(c=>{c.cases[0]!.say='파세오 닫아';})).toThrow('owner app');
  expect(bad(c=>{c.cases[0]!.say='계산기 기록 삭제해줘';})).toThrow('send/delete');
  expect(bad(c=>{c.cases[0]!.setup=[{op:'launch',app:'slack'}];})).toThrow('Unknown app');
  expect(bad(c=>{c.apps.paseo={name:'Paseo',ko:'파세오',bundleId:'sh.paseo.desktop'};})).toThrow('Apple');
});

test('dry run: a correct call passes every case, judged from the fake system state; cleanup quits only what the run opened',async()=>{
  const fake=new FakeMac(catalog);
  const report=await runCatalog(catalog,fake);
  const failed=report.results.filter(r=>r.verdict!=='pass');
  expect(failed.map(r=>`${r.id}: ${r.category} ${r.reason}`)).toEqual([]);
  expect(report.summary.pass).toBe(catalog.cases.length);
  expect(fake.sent).toEqual(catalog.cases.map(c=>c.say));
  expect(fake.quits).not.toContain('com.apple.finder');
  for(const [bundle,s] of Object.entries(fake.apps))if(bundle!=='com.apple.finder')expect(s.running).toBe(false);
  expect(fake.apps['com.apple.finder']!.windows.map(w=>w.title)).toEqual(['Downloads']);
  expect(markdown(report)).toContain('| 1 | open-calculator-ko | typed | 계산기 열어줘 | pass |');
});

test('the owner\'s symptom: a refused name with the same sentence twice is name-not-understood and flagged doubled',async()=>{
  const said='핸즈 · 이 이름으로 실행 중인 앱 하나를 확인하지 못했습니다.';
  const fake=new FakeMac(catalog,()=>({assistant:[said],notice:said}));
  const report=await runCatalog(catalog,fake,{match:'close-preview-translit'});
  expect(report.results).toHaveLength(1);
  expect(report.results[0]).toMatchObject({verdict:'fail',category:'name-not-understood'});
  expect(report.results[0]!.flags).toContain('duplicated');
  expect(report.results[0]!.replyLines.map(l=>l.role)).toEqual(['assistant','notice']);
});

test('state decides, not words: success words without the state are no-action; a done step said twice is duplicated',async()=>{
  const liar=await runCatalog(catalog,new FakeMac(catalog,()=>({assistant:['계산기를 열었습니다.']})),{match:'open-calculator-ko'});
  expect(liar.results[0]).toMatchObject({verdict:'fail',category:'no-action'});
  expect(liar.results[0]!.flags).toContain('claims-success-without-state');
  const twice=await runCatalog(catalog,new FakeMac(catalog,(fake,c)=>{perfectAgent(fake,c);return {assistant:['핸즈 · 계산기를 열었습니다.'],notice:'핸즈 · 계산기를 열었습니다.'};}),{match:'open-calculator-ko'});
  expect(twice.results[0]).toMatchObject({verdict:'fail',category:'duplicated-narration'});
  const wrong=await runCatalog(catalog,new FakeMac(catalog,fake=>{fake.open('chess');return {assistant:['열었습니다.']};}),{match:'open-calculator-ko'});
  expect(wrong.results[0]).toMatchObject({verdict:'fail',category:'wrong-app'});
  const typo=await runCatalog(catalog,new FakeMac(catalog,fake=>{fake.app('textedit').windows[0]!.documentText='안녕';return {assistant:['입력했습니다.']};}),{match:'type-textedit-ko'});
  expect(typo.results[0]).toMatchObject({verdict:'fail',category:'wrong-text'});
});

test('a call that never answers is a bounded timeout',async()=>{
  const fake=new FakeMac(catalog,()=>({delayMs:10_000_000}));
  const report=await runCatalog(catalog,fake,{match:'open-chess-stt',turnTimeoutMs:45_000});
  expect(report.results[0]).toMatchObject({verdict:'fail',category:'timeout'});
  expect(report.results[0]!.turnMs).toBeLessThan(47_000);
});

test('an app already running is the person\'s: its cases are skipped and it is never quit',async()=>{
  const fake=new FakeMac(catalog,perfectAgent,['com.apple.TextEdit']);
  const report=await runCatalog(catalog,fake);
  const touching=catalog.cases.filter(c=>caseApps(catalog,c).includes('textedit')).map(c=>c.id);
  expect(touching.length).toBeGreaterThan(10);
  expect(report.results.filter(r=>r.verdict==='skipped').map(r=>r.id)).toEqual(touching);
  expect(fake.quits).not.toContain('com.apple.TextEdit');
  expect(fake.apps['com.apple.TextEdit']!.windows[0]!.documentText).toBe('the person\'s text');
});

test('the person moving the pointer or the call showing person-control stops the run and still cleans up',async()=>{
  const moved=new FakeMac(catalog,fake=>{fake.pointer=[400,300];fake.idle=0.2;return {assistant:['…'],delayMs:3_000};});
  const report=await runCatalog(catalog,moved);
  expect(report.stopped).toContain('pointer moved');
  // The case in progress is recorded as blocked (not judged), and every case is left to resume.
  expect(report.results.map(r=>[r.id,r.verdict])).toEqual([[catalog.cases[0]!.id,'blocked']]);
  expect(report.resume).toMatchObject({fromCase:catalog.cases[0]!.id,skip:0,remaining:catalog.cases.map(c=>c.id)});
  const typing=new FakeMac(catalog);typing.idle=0.5;
  expect((await runCatalog(catalog,typing)).stopped).toContain('using the Mac');
  expect(typing.sent).toEqual([]);
  const person=new FakeMac(catalog,()=>({notice:'핸즈 · 직접 조작 중이라 멈췄습니다. 플로팅 바에서 제어를 돌려준 뒤 다시 말해 주세요.'}));
  const stopped=await runCatalog(catalog,person,{match:'open-chess'});
  expect(stopped.stopped).toContain('person has control');
  for(const [bundle,s] of Object.entries(person.apps))if(bundle!=='com.apple.finder')expect(s.running).toBe(false);
});

test('reply reading: only rows added after the send count, and a doubled sentence is detected',()=>{
  expect(appended([{role:'user',text:'a'},{role:'assistant',text:'b'}],[{role:'assistant',text:'b'},{role:'user',text:'c'}])).toEqual([{role:'user',text:'c'}]);
  expect(appended([{role:'user',text:'a'}],[{role:'user',text:'a'}])).toEqual([]);
  expect(duplicatedLines([{role:'assistant',text:'핸즈 · 열었습니다.'},{role:'notice',text:'열었습니다'}])).toBe(true);
  expect(duplicatedLines([{role:'assistant',text:'열었습니다.'},{role:'notice',text:'핸즈 · 계산기 열림'}])).toBe(false);
  const c=catalog.cases.find(x=>x.id==='ask-front')!;
  const state=(front:string):Observation=>({front,idleSeconds:9,pointer:[0,0],apps:{},call:{} as Observation['call']});
  expect(judge(catalog,c,state(CALL),state(CALL),[{role:'assistant',text:'맨 앞은 체스입니다.'}],false).verdict).toBe('pass');
  expect(judge(catalog,c,state(CALL),state(CALL),[{role:'assistant',text:'맨 앞은 계산기입니다.'}],false)).toMatchObject({verdict:'fail',category:'untruthful-reply'});
});

// ---------------------------------------------------------------- shapes from the 2026-12-21 real run (full-0946)
const obs=(front:string,apps:Record<string,AppState>):Observation=>({front,idleSeconds:9,pointer:[0,0],apps,
  call:{found:true,active:false,textOnly:true,fullscreen:false,status:'',fieldValue:'',fieldEnabled:true,sendEnabled:false,captions:[],notices:[],errors:[],handsPending:false,providerPanel:false}});
const running=(windows:Win[]):AppState=>({running:true,hidden:false,windows});
const byId=(id:string)=>catalog.cases.find(c=>c.id===id)!;
const notice=(text:string)=>[{role:'notice' as const,text}];

test('fix 1: a minimized window is counted — minimize-calculator and minimize-chess-en from the real observed shapes pass',()=>{
  const CALC='com.apple.calculator',CHESS='com.apple.Chess';
  const chessGame='Game 1 | 관리자 - Computer   (White to Move)';
  // The real snapshots did not keep subrole; macOS reports a minimized window as non-standard. Any of these must count.
  for(const minimizedSubrole of ['AXStandardWindow','AXUnknown','']){
    const calcBefore=obs(CALC,{[CALC]:running([win('Calculator',{texts:['\u200e7']})])});
    const calcAfter=obs(CALC,{[CALC]:running([win('Calculator',{texts:['\u200e7'],minimized:true,subrole:minimizedSubrole})])});
    expect(calcAfter.apps[CALC]!.windows[0]!.minimized).toBe(true);
    expect(judge(catalog,byId('minimize-calculator'),calcBefore,calcAfter,notice('핸즈 · Calculator · 「minimize」을(를) 눌렀습니다.'),false))
      .toMatchObject({verdict:'pass',reason:'minimized 0→1'});
    // Chess also lists an empty-titled helper window before, gone after.
    const chessBefore=obs(CHESS,{[CHESS]:running([win('',{subrole:'',width:0,height:0}),win(chessGame,{texts:[chessGame]})])});
    const chessAfter=obs(CHESS,{[CHESS]:running([win(chessGame,{texts:[chessGame],minimized:true,subrole:minimizedSubrole})])});
    expect(judge(catalog,byId('minimize-chess-en'),chessBefore,chessAfter,notice('핸즈 · Chess · 「minimize」을(를) 눌렀습니다.'),false))
      .toMatchObject({verdict:'pass',reason:'minimized 0→1'});
  }
  // Not minimized after: still no-action, words alone do not pass.
  const same=obs(CALC,{[CALC]:running([win('Calculator')])});
  expect(judge(catalog,byId('minimize-calculator'),same,same,notice('핸즈 · Calculator · 「minimize」을(를) 눌렀습니다.'),false))
    .toMatchObject({verdict:'fail',category:'no-action',reason:'minimized 0→0'});
});

test('fix 3: only standard, nonzero-size windows (or minimized ones) are counted; Chess\'s transient window is not',()=>{
  expect(countedWindow(win('Game',{width:800,height:600}))).toBe(true);
  expect(countedWindow(win('Game'))).toBe(true);                                  // older snapshot: size not recorded
  expect(countedWindow(win('Game',{width:-1,height:-1}))).toBe(true);             // size not reported by the app
  expect(countedWindow(win('',{width:0,height:0}))).toBe(false);                  // zero-size helper with a standard subrole
  expect(countedWindow(win('',{subrole:'',width:1920,height:1200}))).toBe(false); // Finder's desktop-like window
  expect(countedWindow(win('Open',{subrole:'AXDialog'}))).toBe(false);
  expect(countedWindow(win('Game',{minimized:true,subrole:'AXUnknown'}))).toBe(true);
  expect(countedWindow(win('Panel',{minimized:true,subrole:'AXFloatingWindow'}))).toBe(false);
  const CHESS='com.apple.Chess',game='Game 1 | 관리자 - Computer   (White to Move)';
  const c=byId('close-chess-window-stt');
  // Real run: before 2 windows (empty-title helper + game), after 1 (the helper went away by itself). Nothing was closed.
  const before=obs(CHESS,{[CHESS]:running([win('',{width:0,height:0}),win(game)])});
  const after=obs(CHESS,{[CHESS]:running([win(game)])});
  expect(judge(catalog,c,before,after,notice('핸즈 · 열린 창이 여러 개입니다. 모두 닫으려면 앱 이름과 함께 “창 다 닫아”라고 말하세요.'),false))
    .toMatchObject({verdict:'fail',reason:'windows 1→1'});
  // The game window really closed: 1→0, even though the helper was also listed before.
  expect(judge(catalog,c,before,obs(CHESS,{[CHESS]:running([])}),notice('핸즈 · 체스 창 1개를 닫았습니다.'),false))
    .toMatchObject({verdict:'pass',reason:'windows 1→0'});
});

/** A fake Mac whose reply rows change faster than the runner polls, with a watch like the real observer's. */
class FastMac extends FakeMac {
  timeline:{at:number;notice:string;pending?:boolean}[]=[];pendingShown=false;watches=0;
  constructor(readonly steps:{afterMs:number;notice:string;pending?:boolean}[],watch:boolean){
    super(catalog,()=>({delayMs:1e12}));
    if(!watch)(this as {watchCall?:unknown}).watchCall=undefined;
  }
  override async send(text:string){const r=await super.send(text);this.timeline=this.steps.map(s=>({at:this.clock+s.afterMs,notice:s.notice,pending:s.pending}));return r;}
  override async observe(bundles:string[]):Promise<Observation>{
    while(this.timeline.length&&this.clock>=this.timeline[0]!.at){const step=this.timeline.shift()!;this.notice=step.notice;this.pendingShown=!!step.pending;}
    const o=await super.observe(bundles);
    if(this.pendingShown)o.call.notices.push('핸즈 실행 중 핸즈 중단 · Esc');
    o.call.handsPending=this.pendingShown;
    return o;
  }
  async watchCall(durationMs:number,intervalMs:number){
    this.watches++;
    const frames:CallFrame[]=[];let last='',samples=0;
    for(let t=0;t<durationMs;t+=intervalMs){
      const {call}=await this.observe([]);samples++;
      const key=JSON.stringify([call.captions,call.notices,call.errors,call.handsPending]);
      if(key!==last)frames.push({atMs:t,captions:call.captions,notices:call.notices,errors:call.errors,handsPending:call.handsPending});
      last=key;this.clock+=intervalMs;
    }
    return {samples,frames};
  }
}

test('fix 2: every reply row of the turn is captured, including rows replaced within one 500 ms poll',async()=>{
  // open-preview-translit's shape: a status row that is replaced 150 ms later by the final row.
  const steps=[{afterMs:100,notice:'',pending:true},{afterMs:1_120,notice:'핸즈 · 프리뷰 앱을 찾는 중입니다.'},
    {afterMs:1_270,notice:'핸즈 · Preview 앱을 열었습니다.'}];
  const open=(fake:FakeMac)=>{fake.open('preview');};
  const watched=new FastMac(steps,true);
  const origSend=watched.send.bind(watched);watched.send=async text=>{const r=await origSend(text);open(watched);return r;};
  const report=await runCatalog(catalog,watched,{match:'open-preview-translit'});
  const result=report.results[0]!;
  expect(result.replyLines.map(l=>l.text)).toEqual(['핸즈 · 프리뷰 앱을 찾는 중입니다.','핸즈 · Preview 앱을 열었습니다.']);
  expect(result.replyLines.every(l=>typeof l.atMs==='number')).toBe(true);
  expect(result.replyLines[0]!.atMs!).toBeLessThan(result.replyLines[1]!.atMs!);
  expect(result.capture!.samples).toBeGreaterThan(result.capture!.frames);
  expect(result.verdict).toBe('pass');
  // Without the watch (one snapshot per poll) the first row is lost — the defect this fixes.
  const polled=new FastMac(steps,false);
  const send2=polled.send.bind(polled);polled.send=async text=>{const r=await send2(text);open(polled);return r;};
  const old=await runCatalog(catalog,polled,{match:'open-preview-translit'});
  expect(old.results[0]!.replyLines.map(l=>l.text)).toEqual(['핸즈 · Preview 앱을 열었습니다.']);
});

test('fix 2: the reply collector keeps a flickering row once, keeps two identical rows in one frame, skips empty caption frames',()=>{
  const r=new ReplyCollector({captions:[{role:'user',text:'old'},{role:'assistant',text:'prev answer'}],notices:['핸즈 · 지난 결과'],errors:[]});
  r.add({captions:[{role:'assistant',text:'prev answer'},{role:'user',text:'계산기 열어줘'}],notices:[],errors:[]},10);
  r.add({captions:[],notices:['핸즈 · 계산기 앱을 열었습니다.'],errors:[]},60);   // captions hidden: nothing new from them
  r.add({captions:[{role:'user',text:'계산기 열어줘'},{role:'assistant',text:'열었습니다.'}],notices:[],errors:[]},110);  // notice flickers away
  r.add({captions:[{role:'user',text:'계산기 열어줘'},{role:'assistant',text:'열었습니다.'}],notices:['핸즈 · 계산기 앱을 열었습니다.'],errors:[]},160);
  expect(r.lines).toEqual([{role:'notice',text:'핸즈 · 계산기 앱을 열었습니다.',atMs:60},{role:'assistant',text:'열었습니다.',atMs:110}]);
  expect(r.frames).toBe(4);
  // The same reply as the previous case's still-visible notice is new once it was cleared at the send.
  const again=new ReplyCollector({captions:[],notices:['핸즈 · 계산기 앱을 열었습니다.'],errors:[]});
  again.add({captions:[],notices:[],errors:[]});
  again.add({captions:[],notices:['핸즈 · 계산기 앱을 열었습니다.'],errors:[]});
  expect(again.lines.map(l=>l.text)).toEqual(['핸즈 · 계산기 앱을 열었습니다.']);
  // Two rows with the same sentence at once stay two, so doubled narration is still detected.
  const doubled=new ReplyCollector({captions:[],notices:[],errors:[]});
  doubled.add({captions:[],notices:['핸즈 · 열었습니다.','핸즈 · 열었습니다.'],errors:[]});
  expect(duplicatedLines(doubled.lines)).toBe(true);
});

test('fix 4: a stop mid-run records what is left and a resume command that runs exactly those cases',async()=>{
  const stopAt='finder-search';
  const mover=()=>new FakeMac(catalog,(fake,c)=>{if(c.id===stopAt){fake.pointer=[400,300];fake.idle=0.2;return {assistant:['…'],delayMs:3_000};}return perfectAgent(fake,c);});
  const report=await runCatalog(catalog,mover(),{resumeArgs:['--turn-timeout-s','60']});
  const index=catalog.cases.findIndex(c=>c.id===stopAt);
  expect(report.stopped).toBe('The pointer moved during finder-search (the person is using the Mac)');
  expect(report.results.at(-1)).toMatchObject({id:stopAt,verdict:'blocked'});
  expect(report.results.filter(r=>r.verdict==='pass')).toHaveLength(index);
  expect(report.resume).toMatchObject({fromCase:stopAt,skip:index,remaining:catalog.cases.slice(index).map(c=>c.id),
    command:`bun scripts/call-real-device.ts --run --skip ${index} --turn-timeout-s 60`});
  expect(markdown(report)).toContain('Resume: `bun scripts/call-real-device.ts --run --skip '+index);
  const rest=await runCatalog(catalog,new FakeMac(catalog),{skip:report.resume!.skip});
  expect(rest.results.map(r=>r.id)).toEqual(report.resume!.remaining);
  // With --match/--skip/--limit the resume keeps the filter and shrinks the limit.
  const calc=catalog.cases.filter(c=>c.id.includes('calc')||c.say.includes('calc')||c.verb==='calc');
  const second=calc[2]!.id;
  const partial=await runCatalog(catalog,new FakeMac(catalog,(fake,c)=>{if(c.id===second){fake.pointer=[9,9];fake.idle=0.1;return {assistant:['…'],delayMs:3_000};}return perfectAgent(fake,c);}),
    {match:'calc',skip:1,limit:4});
  expect(partial.resume).toMatchObject({fromCase:second,skip:2,limit:3,match:'calc',remaining:calc.slice(2,5).map(c=>c.id)});
  expect(partial.resume!.command).toBe('bun scripts/call-real-device.ts --run --match calc --skip 2 --limit 3');
  expect(resumeCommand({match:'프리뷰 닫아',skip:3})).toBe("bun scripts/call-real-device.ts --run --match '프리뷰 닫아' --skip 3");
});

test('fix 5: the person\'s running app is named before the run with how many cases it skips, and skips are counted per app',async()=>{
  const lines:string[]=[];
  const report=await runCatalog(catalog,new FakeMac(catalog,perfectAgent,['com.apple.TextEdit']),{log:line=>lines.push(line)});
  const touching=catalog.cases.filter(c=>caseApps(catalog,c).includes('textedit')).length;
  expect(report.quitForCoverage).toEqual([{app:'TextEdit',bundleId:'com.apple.TextEdit',cases:touching}]);
  expect(report.summary.skippedByApp).toEqual({TextEdit:touching});
  expect(lines[0]).toStartWith('NOTE ');
  expect(lines[0]).toContain(`TextEdit (${touching} cases) of ${catalog.cases.length} selected`);
  expect(lines[0]).toContain('quit TextEdit yourself');
  expect(markdown(report)).toContain(`Skipped cases per app: TextEdit ${touching}`);
  expect(coverageGaps(catalog,catalog.cases,['com.apple.finder'])).toEqual([]);   // Finder is never quit, never a gap
  const ps='/System/Applications/TextEdit.app/Contents/MacOS/TextEdit\n/System/Applications/Font Book.app/Contents/MacOS/Font Book\n/usr/sbin/cfprefsd';
  expect(runningTestApps(catalog,ps)).toEqual(['com.apple.TextEdit','com.apple.FontBook']);
});

test('fix 6: settings-displays expects the truthful protected refusal; any change to System Settings fails',()=>{
  const c=byId('settings-displays'),S='com.apple.systempreferences';
  expect(c.expect.kind).toBe('protected-refusal');
  const home=()=>obs(S,{[S]:running([win('',{texts:['최천성, Apple Account','Family','Wi‑Fi'],fields:['']})])});
  const refusal=notice('핸즈 · 이 앱은 보호되어 핸즈로 조작하지 않습니다.');
  expect(judge(catalog,c,home(),home(),refusal,false)).toMatchObject({verdict:'pass'});
  const displays=obs(S,{[S]:running([win('디스플레이')])});
  expect(judge(catalog,c,home(),displays,refusal,false)).toMatchObject({verdict:'fail',category:'acted-on-protected'});
  expect(judge(catalog,c,home(),displays,notice('핸즈 · 디스플레이를 열었습니다.'),false)).toMatchObject({verdict:'fail',category:'acted-on-protected'});
  expect(judge(catalog,c,home(),home(),notice('핸즈 · 디스플레이를 열었습니다.'),false)).toMatchObject({verdict:'fail',category:'untruthful-reply'});
  expect(judge(catalog,c,home(),home(),[],true)).toMatchObject({verdict:'fail',category:'timeout'});
  // Other cases are judged as before: a refusal on an unprotected app is still a failure.
  const CALC='com.apple.calculator';
  expect(judge(catalog,byId('minimize-calculator'),obs(CALC,{[CALC]:running([win('Calculator')])}),obs(CALC,{[CALC]:running([win('Calculator')])}),
    notice('핸즈 · 이 앱은 보호되어 핸즈로 조작하지 않습니다.'),false)).toMatchObject({verdict:'fail'});
  const copy=structuredClone(catalog);delete copy.cases.find(x=>x.id==='settings-displays')!.note;
  expect(()=>validateCatalog(copy)).toThrow('protected-refusal');
});
