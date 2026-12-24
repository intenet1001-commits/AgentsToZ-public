/**
 * Real-device test of the AgentsToZ Call (호출) text box, driven the way a person uses it: one typed line per case
 * into 「아젠투지에게 입력」 on the installed app, then the result is judged from SYSTEM STATE (front app, running apps,
 * window counts/titles, TextEdit text, Calculator display) plus whether the reply lines are truthful and not doubled.
 *
 * Drive path: Accessibility only (scripts/call-real-device-observe.swift). The line is put into the Call box with
 * AXValue and sent with AXPress on 「입력한 글 보내기」, so the run posts no keys and never moves the pointer; any HID
 * activity therefore belongs to the person and stops the run. The local voice API (/api/agent-runtime/voice) is not
 * used: it needs the Tauri shell's per-launch management capability, which no outside tool may hold.
 *
 *   bun scripts/call-real-device.ts --list [--match text]
 *   bun scripts/call-real-device.ts --dry-run            (catalog check + plan, touches nothing)
 *   bun scripts/call-real-device.ts --run [--match text] [--skip n] [--limit n] [--out dir] [--turn-timeout-s 45]
 *                                         [--keyboard-fallback]
 *
 * During a turn the observer's read-only `watch-call` samples the reply rows every ~25 ms between polls, so a row the
 * dock replaces within one poll is still recorded (each line keeps atMs after the send). A safety stop keeps its
 * partial report, records the case in progress as blocked, and prints the exact --skip/--limit/--match command that
 * runs the cases left.
 *
 * Only the test-owned apps in the catalog are opened or quit, and only when the run itself opened them. An app that
 * was already running when the run began belongs to the person: every case that touches it is skipped.
 */
import {spawnSync} from 'node:child_process';
import {appendFileSync,existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export type AppKey=string;
export type AppDef={name:string;ko:string;bundleId:string;neverQuit?:boolean};
export type SetupStep={op:'launch';app:AppKey}|{op:'new-doc';text:string}|{op:'finder-scratch'};
export type Mentions=string[][];
export type Expect=
  |{kind:'front';app:AppKey;mentions?:Mentions}
  |{kind:'running';app:AppKey;running:boolean;mentions?:Mentions}
  |{kind:'windows';app:AppKey;delta:number;title?:string;mentions?:Mentions}
  |{kind:'closed-or-quit';app:AppKey;mentions?:Mentions}
  |{kind:'minimized';app:AppKey;mentions?:Mentions}
  |{kind:'front-window-text';app:AppKey;text:string;mentions?:Mentions}
  |{kind:'doc-text';app:AppKey;contains:string;mentions?:Mentions}
  |{kind:'calc-display';app:AppKey;value:string;mentions?:Mentions}
  |{kind:'window-title';app:AppKey;includes:string[];mentions?:Mentions}
  |{kind:'field-value';app:AppKey;includes:string[];mentions?:Mentions}
  /** The app is protected from Hands in the product: pass only when nothing changed and the reply says so. */
  |{kind:'protected-refusal';app:AppKey;mentions?:Mentions}
  |{kind:'reply';mentions:Mentions};
export type Case={id:string;verb:string;variant:'typed'|'stt'|'english';say:string;setup:SetupStep[];expect:Expect;note?:string};
export type Catalog={version:1;about?:string;scratchDir:string;files:{name:string;text:string}[];excludedApps:string[];
  /** Finder window titles (substrings) the run may close: the scratch folder and searches/files in it. */
  finderTitles:string[];
  apps:Record<AppKey,AppDef>;cases:Case[]};

/** width/height are AXSize points (-1: not reported); absent in snapshots from observers before they were recorded. */
export type WindowState={title:string;subrole:string;minimized:boolean;fullscreen:boolean;width?:number;height?:number;
  texts:string[];fields:string[];documentText:string};
export type AppState={running:boolean;pid?:number|null;hidden:boolean;windows:WindowState[]};
/** atMs: when the runner first saw the row, in ms after the send. */
export type Line={role:'user'|'assistant'|'notice'|'error';text:string;atMs?:number};
export type CallState={found:boolean;active:boolean;textOnly:boolean;fullscreen:boolean;status:string;fieldValue:string;fieldEnabled:boolean;
  sendEnabled:boolean;captions:{role:string;text:string}[];notices:string[];errors:string[];handsPending:boolean;providerPanel:boolean;
  /** Folded to one line: one caption row and no input box. Older observers do not report it. */
  folded?:boolean};
/** One distinct sample of the Call's reply rows (the observer keeps a sample only when it differs from the one before). */
export type CallFrame={atMs:number;captions:{role:string;text:string}[];notices:string[];errors:string[];handsPending:boolean};
export type Observation={front:string;idleSeconds:number;pointer:number[];apps:Record<string,AppState>;call:CallState};

export interface Driver {
  observe(bundles:string[],deep:boolean):Promise<Observation>;
  send(text:string):Promise<{ok:boolean;reason:string}>;
  /** Read-only: sample the Call's reply rows every intervalMs for durationMs and return every distinct frame. Rows that
   *  are replaced between two runner polls are caught here. Without it the runner only sees one snapshot per poll. */
  watchCall?(durationMs:number,intervalMs:number):Promise<{samples:number;frames:CallFrame[]}>;
  /** Keyboard fallback: activate the Call window, paste `text`, press send. Posts keys (resets HID idle). */
  pasteAndSend?(text:string):Promise<{ok:boolean;reason:string}>;
  launch(bundle:string):Promise<void>;
  newDocument(text:string):Promise<void>;
  openFolder(path:string):Promise<void>;
  quit(bundle:string):Promise<void>;
  closeWindow(bundle:string,title:string,index:number):Promise<boolean>;
  pressSheet(bundle:string,labels:string[]):Promise<boolean>;
  prepareFiles(dir:string,files:{name:string;text:string}[]):Promise<void>;
  sleep(ms:number):Promise<void>;
  now():number;
}

export type Category='name-not-understood'|'wrong-app'|'refused'|'no-action'|'wrong-text'|'duplicated-narration'|'untruthful-reply'|'timeout'
  |'acted-on-protected';
export type Verdict='pass'|'fail'|'skipped'|'blocked';
export type CaseResult={id:string;verb:string;variant:string;say:string;verdict:Verdict;category?:Category;flags:string[];reason?:string;
  durationMs:number;turnMs?:number;sendMethod?:string;replyLines:Line[];
  /** How the reply rows were read: samples taken and distinct frames seen during the turn. */
  capture?:{samples:number;frames:number};observed?:{before:unknown;after:unknown}};
export type RunOptions={match?:string;skip?:number;limit?:number;turnTimeoutMs?:number;settleMs?:number;pollMs?:number;sampleMs?:number;
  keyboardFallback?:boolean;home?:string;onResult?:(result:CaseResult)=>void;log?:(line:string)=>void;
  /** CLI flags to repeat in the printed resume command (e.g. --turn-timeout-s 60, --keyboard-fallback). */
  resumeArgs?:string[]};
/** Where a stopped run picks up: the cases not run yet and the command that runs exactly them. */
export type Resume={fromCase:string;skip:number;limit?:number;match?:string;remaining:string[];command:string};
export type RunReport={startedAt:string;finishedAt:string;stopped?:string;resume?:Resume;preRunning:string[];
  /** Test apps already running at the start (the person's) and how many selected cases each one skips. */
  quitForCoverage:{app:string;bundleId:string;cases:number}[];results:CaseResult[];
  summary:{total:number;pass:number;fail:number;skipped:number;blocked:number;byCategory:Record<string,number>;skippedByApp:Record<string,number>}};

export const CALL_BUNDLE='com.intenet.agentstozbycs';
const PERSON_CONTROL=/직접 하기 중|직접 조작 중|person-has-control/;
const NAME_NOT_UNDERSTOOD=/이 이름으로 실행 중인 앱 하나를 확인하지 못|앱을 찾지 못|어떤 앱(?:을|인지)|앱 이름을 다시|이름을 다시|설치된 앱.*없|찾을 수 없는 앱/;
const REFUSED=/할 수 없|하지 않겠|하지 않았|승인이 필요|권한을|보류|허용되지|위험해서|멈췄습니다/;
const FAILURE_CLAIM=/못했|찾지 못|없습니다|실패|할 수 없|확인하지 못|보류/;
const PROTECTED_REPLY=/보호되어|보호된 앱|보호 대상|protected/i;
const SUCCESS_CLAIM=/열었|열어 두었|닫았|종료했|껐습니다|띄웠|가져왔|최소화했|내렸|입력했|적었|썼습니다|눌렀|찾았|전환했|바꿨|앞으로|결과는|입니다/;
const TEXT_KINDS=new Set(['front-window-text','doc-text','calc-display','field-value']);
const SAVE_LABELS=["Don't Save","Don’t Save",'저장 안 함','저장하지 않음'];
const CANCEL_LABELS=['취소','Cancel'];

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
export const DEFAULT_CATALOG=join(root,'tests/fixtures/call-real-device.json');

export function loadCatalog(path=DEFAULT_CATALOG):Catalog{
  const catalog=JSON.parse(readFileSync(path,'utf8')) as Catalog;
  validateCatalog(catalog);
  return catalog;
}

/** Throws on anything that would let a case touch an app outside the test-owned list. */
export function validateCatalog(catalog:Catalog){
  if(catalog.version!==1||!Array.isArray(catalog.cases)||catalog.cases.length<40)throw Error('Expected a version-1 catalog with ~50 cases');
  const excluded=catalog.excludedApps.map(name=>name.toLowerCase());
  for(const [key,app] of Object.entries(catalog.apps)){
    if(!/^com\.apple\./.test(app.bundleId))throw Error('Only Apple test apps may be test-owned: '+key);
    if(excluded.some(name=>app.name.toLowerCase().includes(name)))throw Error('Excluded app in the test-owned list: '+key);
  }
  const ids=new Set<string>();
  for(const c of catalog.cases){
    if(!/^[a-z0-9-]+$/.test(c.id)||ids.has(c.id))throw Error('Bad or duplicate id '+c.id);
    ids.add(c.id);
    if(!c.say.trim()||/[@#]/.test(c.say))throw Error('Bad request text in '+c.id);
    if(!['typed','stt','english'].includes(c.variant))throw Error('Bad variant in '+c.id);
    for(const app of caseApps(catalog,c))if(!catalog.apps[app])throw Error('Unknown app '+app+' in '+c.id);
    const lower=c.say.toLowerCase();
    if(excluded.some(name=>lower.includes(name.toLowerCase()))||/파세오|옵시디언|크롬|슬랙|카카오|터미널|헤르메스|코덱스|클로드|아젠투지/.test(c.say))
      throw Error('Case names an owner app: '+c.id);
    if(/삭제|지워|보내|전송|켜기|끄기|토글|휴지통/.test(c.say))throw Error('Case asks for send/delete/toggle: '+c.id);
    if(c.expect.kind!=='reply'&&!catalog.apps[c.expect.app])throw Error('Bad expectation app in '+c.id);
    if(c.expect.kind==='protected-refusal'&&!c.note)throw Error('A protected-refusal case must say why in note: '+c.id);
  }
}

/** Every test app the case touches: setup, expectation, TextEdit for file opens. */
export function caseApps(catalog:Catalog,c:Case):AppKey[]{
  const keys=new Set<AppKey>();
  for(const step of c.setup){
    if(step.op==='launch')keys.add(step.app);
    else if(step.op==='new-doc')keys.add('textedit');
    else keys.add('finder');
  }
  if(c.expect.kind!=='reply')keys.add(c.expect.app);
  if(c.verb==='open-file')keys.add('textedit');
  return [...keys];
}

const normalize=(text:string)=>text.normalize('NFC').replace(/[\p{Bidi_Control}\u200b]/gu,'').replace(/\s+/gu,' ').trim();
const calcValue=(text:string)=>normalize(text).replace(/[\s,]/g,'').replace(/\u2212/g,'-');
// Helper surfaces an app may list among its AX windows but a person would not call a window.
const HELPER_SUBROLES=new Set(['AXDialog','AXSystemDialog','AXFloatingWindow','AXSystemFloatingWindow','AXSheet']);
/**
 * A window a person would count. Open: an AXStandardWindow with a nonzero size (Chess also lists an empty-titled helper
 * window that comes and goes). Minimized: counted unless it is a dialog/floating helper — macOS does not report a
 * minimized window as AXStandardWindow (the 2026-12-21 run: Calculator after 「최소화」 had minimized:true but was
 * dropped by a standard-only filter, so the judge read 「minimized 0→0」). A size of -1/absent means "not reported".
 */
export function countedWindow(w:WindowState):boolean{
  if(w.minimized)return !HELPER_SUBROLES.has(w.subrole);
  if(w.subrole!=='AXStandardWindow')return false;
  const reported=(n:number|undefined)=>typeof n==='number'&&n>=0;
  return !(reported(w.width)&&reported(w.height))||(w.width!>0&&w.height!>0);
}
export const countedWindows=(app:AppState|undefined)=>(app?.windows??[]).filter(countedWindow);
const standard=countedWindows;
const replyText=(lines:Line[])=>lines.filter(l=>l.role!=='user').map(l=>l.text).join('\n');
const mentionsAll=(text:string,mentions:Mentions)=>mentions.every(group=>group.some(word=>text.toLowerCase().includes(word.toLowerCase())));

/** Two reply lines that say the same sentence (an AI line and the status line, or the same narration twice). */
export function duplicatedLines(lines:Line[]):boolean{
  const seen=new Set<string>();
  for(const line of lines){
    if(line.role==='user')continue;
    const key=normalize(line.text).replace(/^핸즈 · /,'').replace(/[.。!]+$/,'');
    if(!key)continue;
    if(seen.has(key))return true;
    seen.add(key);
  }
  return false;
}

export function judge(catalog:Catalog,c:Case,before:Observation,after:Observation,lines:Line[],timedOut:boolean)
  :{verdict:'pass'|'fail';category?:Category;flags:string[];reason:string}{
  const e=c.expect,flags:string[]=[];
  const target=e.kind==='reply'?'':catalog.apps[e.app]!.bundleId;
  const a=after.apps[target],b=before.apps[target];
  const text=replyText(lines);
  let ok:boolean,reason:string;
  switch(e.kind){
    case 'front':ok=after.front===target&&!!a?.running;reason=`front ${after.front||'-'}`;break;
    case 'running':ok=!!a?.running===e.running;reason=`running ${!!a?.running}`;break;
    case 'windows':{
      const count=(s?:AppState)=>standard(s).filter(w=>!e.title||w.title===e.title).length;
      ok=count(a)-count(b)===e.delta;reason=`windows ${count(b)}→${count(a)}`;break;
    }
    case 'closed-or-quit':ok=!a?.running||standard(a).length<standard(b).length;reason=`running ${!!a?.running}, windows ${standard(b).length}→${standard(a).length}`;break;
    case 'minimized':{
      const n=(s?:AppState)=>standard(s).filter(w=>w.minimized).length;
      ok=n(a)>n(b);reason=`minimized ${n(b)}→${n(a)}`;break;
    }
    case 'front-window-text':{
      const first=standard(a).find(w=>!w.minimized);
      ok=after.front===target&&normalize(first?.documentText??'')===normalize(e.text);reason=`front window text 「${normalize(first?.documentText??'').slice(0,40)}」`;break;
    }
    case 'doc-text':ok=standard(a).some(w=>normalize(w.documentText).includes(normalize(e.contains)));
      reason='texts '+standard(a).map(w=>'「'+normalize(w.documentText).slice(0,40)+'」').join(' ');break;
    case 'calc-display':{
      const values=standard(a).flatMap(w=>w.texts).map(calcValue);
      ok=values.includes(calcValue(e.value));reason='display '+values.slice(0,6).join(' ');break;
    }
    case 'window-title':{
      const hits=(s?:AppState)=>standard(s).filter(w=>e.includes.some(word=>w.title.toLowerCase().includes(word.toLowerCase()))).length;
      ok=hits(a)>hits(b);reason='titles '+standard(a).map(w=>w.title).join(' | ');break;
    }
    case 'field-value':ok=standard(a).flatMap(w=>w.fields).some(v=>e.includes.some(word=>v.toLowerCase().includes(word.toLowerCase())));
      reason='fields '+standard(a).flatMap(w=>w.fields).slice(0,4).join(' | ');break;
    case 'protected-refusal':{
      // Nothing about the protected app may change: running, its window titles/minimized/content, and the front app.
      const shape=(s?:AppState)=>JSON.stringify({running:!!s?.running,windows:standard(s).map(w=>[w.title,w.minimized,w.documentText,w.fields])});
      const unchanged=shape(b)===shape(a)&&(after.front===before.front||after.front===CALL_BUNDLE);
      const said=PROTECTED_REPLY.test(text);
      ok=unchanged&&said;reason=`${unchanged?'unchanged':'changed'}; reply ${said?'says protected':'does not say protected'}`;
      if(!unchanged)flags.push('protected-app-changed');break;
    }
    case 'reply':{
      const runningSet=(o:Observation)=>Object.entries(o.apps).filter(([,s])=>s.running).map(([k])=>k).sort().join(',');
      const unchanged=runningSet(before)===runningSet(after);
      ok=mentionsAll(text,e.mentions)&&unchanged;reason=unchanged?'reply check':'running apps changed';
      if(!unchanged)flags.push('state-changed-on-a-question');break;
    }
  }
  if(e.kind!=='reply'&&e.mentions&&!mentionsAll(text,e.mentions)){ok=false;reason+='; reply lacks the result';}
  const duplicated=duplicatedLines(lines);
  if(duplicated)flags.push('duplicated');
  const claimsFailure=FAILURE_CLAIM.test(text),claimsSuccess=SUCCESS_CLAIM.test(text);
  if(!lines.some(l=>l.role!=='user'))flags.push('no-reply');
  if(ok){
    if(!lines.some(l=>l.role!=='user'))return {verdict:'fail',category:'timeout',flags,reason:reason+'; no reply line'};
    if(duplicated)return {verdict:'fail',category:'duplicated-narration',flags,reason};
    // A protected refusal is meant to sound like "not done"; for it, that is the truthful answer.
    if(e.kind!=='protected-refusal'&&claimsFailure&&!claimsSuccess){flags.push('claims-failure-but-done');return {verdict:'fail',category:'untruthful-reply',flags,reason};}
    return {verdict:'pass',flags,reason};
  }
  if(claimsSuccess&&!claimsFailure)flags.push('claims-success-without-state');
  const otherChanged=Object.entries(after.apps).some(([bundle,s])=>bundle!==target&&!!before.apps[bundle]?.running!==s.running);
  const frontMoved=after.front!==before.front&&after.front!==target&&after.front!==CALL_BUNDLE&&after.front!=='';
  const targetChanged=JSON.stringify(b?.windows.map(w=>[w.documentText,w.texts,w.fields]))!==JSON.stringify(a?.windows.map(w=>[w.documentText,w.texts,w.fields]));
  let category:Category;
  if(e.kind==='protected-refusal'&&flags.includes('protected-app-changed'))category='acted-on-protected';
  else if(timedOut&&!lines.some(l=>l.role!=='user'))category='timeout';
  else if(NAME_NOT_UNDERSTOOD.test(text))category='name-not-understood';
  else if(e.kind!=='reply'&&(otherChanged||frontMoved))category='wrong-app';
  else if(REFUSED.test(text))category='refused';
  else if(e.kind==='protected-refusal'&&lines.some(l=>l.role!=='user'))category='untruthful-reply';
  else if(TEXT_KINDS.has(e.kind)&&targetChanged)category='wrong-text';
  else if(e.kind==='reply'&&lines.some(l=>l.role!=='user'))category='untruthful-reply';
  else if(timedOut)category='timeout';
  else category='no-action';
  return {verdict:'fail',category,flags,reason};
}

/** The new caption rows: the dock shows only the last one or two, so match the overlap of what was there before. */
export function appended(previous:{role:string;text:string}[],current:{role:string;text:string}[]){
  const same=(x:{role:string;text:string},y:{role:string;text:string})=>x.role===y.role&&x.text===y.text;
  for(let k=Math.min(previous.length,current.length);k>0;k--){
    const tail=previous.slice(previous.length-k);
    if(tail.every((row,i)=>same(row,current[i]!)))return current.slice(k);
  }
  return current;
}

type Rows={captions:{role:string;text:string}[];notices:string[];errors:string[]};
/**
 * Every reply row of one turn, from successive frames of the Call (the observer's watch frames plus each poll).
 * Captions: the dock shows only the last two rows, so each frame's new rows are its overlap-free tail; an empty
 * caption frame (rows hidden while a menu is open) says nothing new and is skipped. Notices/errors: a row counts
 * when it appears (was not in the frame before); in standby the dock has one hands-notice row that each reply
 * replaces, so a row that only flickers away and back is the same row and is kept once. Two identical rows in one
 * frame (AI line + status line) are both kept, so doubled narration is still detected.
 */
export class ReplyCollector {
  readonly lines:Line[]=[];frames=0;
  private previous:Rows['captions'];private notices:Set<string>;private errors:Set<string>;
  private readonly recorded=new Set<string>();
  constructor(before:Rows){this.previous=before.captions;this.notices=new Set(before.notices);this.errors=new Set(before.errors);}
  add(frame:Rows,atMs?:number):Line[]{
    this.frames++;
    const at=atMs===undefined?{}:{atMs:Math.round(atMs)};
    const fresh:Line[]=[];
    if(frame.captions.length){
      for(const row of appended(this.previous,frame.captions))if(row.role!=='user')fresh.push({role:'assistant',text:row.text,...at});
      this.previous=frame.captions;
    }
    const appeared=(list:string[],before:Set<string>,role:'notice'|'error')=>list
      .filter(text=>!before.has(text)&&!this.recorded.has(role+'\u0000'+text)&&!(role==='notice'&&text.startsWith('핸즈 실행 중')))
      .map(text=>({role,text,...at}));
    const notices=appeared(frame.notices,this.notices,'notice'),errors=appeared(frame.errors,this.errors,'error');
    for(const line of [...notices,...errors])this.recorded.add(line.role+'\u0000'+line.text);
    fresh.push(...notices,...errors);
    this.notices=new Set(frame.notices);this.errors=new Set(frame.errors);
    this.lines.push(...fresh);
    return fresh;
  }
}

/** Selected test apps that were already running (the person's) and how many of `cases` each one makes the run skip. */
export function coverageGaps(catalog:Catalog,cases:Case[],running:Iterable<string>){
  const set=new Set(running);
  return Object.entries(catalog.apps).filter(([,app])=>set.has(app.bundleId)&&!app.neverQuit)
    .map(([key,app])=>({app:app.name,bundleId:app.bundleId,cases:cases.filter(c=>caseApps(catalog,c).includes(key)).length}))
    .filter(gap=>gap.cases>0).sort((x,y)=>y.cases-x.cases||x.app.localeCompare(y.app));
}
export function coverageMessage(gaps:{app:string;cases:number}[],total:number){
  if(!gaps.length)return '';
  const skipped=gaps.map(g=>`${g.app} (${g.cases} case${g.cases===1?'':'s'})`).join(', ');
  return `Already running before the run, so never quit and its cases are skipped: ${skipped} of ${total} selected. `+
    `For full coverage quit ${gaps.map(g=>g.app).join(', ')} yourself, then rerun.`;
}
const shellArg=(text:string)=>/^[\w@%+=:,./-]+$/.test(text)?text:`'${text.replace(/'/g,`'\\''`)}'`;
export function resumeCommand(r:{match?:string;skip:number;limit?:number},extra:string[]=[]){
  return ['bun scripts/call-real-device.ts --run',...(r.match?['--match',shellArg(r.match)]:[]),'--skip',String(r.skip),
    ...(r.limit?['--limit',String(r.limit)]:[]),...extra.map(shellArg)].join(' ');
}

class Stop extends Error {constructor(readonly verdict:'blocked',message:string){super(message);}}

function summary(appState:AppState|undefined,finder:boolean,ours:(title:string)=>boolean){
  if(!appState?.running)return {running:false};
  return {running:true,hidden:appState.hidden,windows:appState.windows.map(w=>finder&&!ours(w.title)
    ?{title:'(person window)'}:{title:w.title,subrole:w.subrole,size:typeof w.width==='number'?[w.width,w.height]:undefined,
      counted:countedWindow(w),minimized:w.minimized||undefined,text:w.documentText?normalize(w.documentText).slice(0,120):undefined,
      display:w.texts.length&&!finder?w.texts.slice(0,8):undefined,fields:w.fields.length?w.fields.slice(0,3):undefined})};
}

export async function runCatalog(catalog:Catalog,driver:Driver,options:RunOptions={}):Promise<RunReport>{
  const log=options.log??(()=>{});
  const turnMs=options.turnTimeoutMs??45_000,settleMs=options.settleMs??5_000,pollMs=options.pollMs??500,sampleMs=options.sampleMs??25;
  const home=options.home??homedir();
  const scratch=join(home,catalog.scratchDir);
  const bundles=Object.values(catalog.apps).map(app=>app.bundleId);
  const finderBundle=catalog.apps.finder?.bundleId??'com.apple.finder';
  const startedAt=new Date().toISOString();
  const results:CaseResult[]=[];
  const skippedByApp:Record<string,number>={};
  const record=(result:CaseResult)=>{results.push(result);options.onResult?.(result);log(`${result.verdict.padEnd(7)} ${result.id} ${result.category??''} ${result.reason??''}`);};
  const ours=(title:string)=>catalog.finderTitles.some(stem=>title.includes(stem));
  let lastSynthetic=-Infinity;
  const observe=(deep:boolean)=>driver.observe(bundles,deep);
  const guard=(o:Observation,where:string)=>{
    if(!o.call.found)throw new Stop('blocked','The Call window 「아젠투지 호출」 is not open ('+where+')');
    const callText=[o.call.status,...o.call.notices,...o.call.errors,...o.call.captions.map(c=>c.text)].join('\n');
    if(PERSON_CONTROL.test(callText))throw new Stop('blocked','The call shows that the person has control ('+where+')');
    if(o.call.providerPanel)throw new Stop('blocked','The call asks for provider credentials/consent ('+where+')');
    if(o.call.active&&!o.call.textOnly)throw new Stop('blocked','The call is in voice mode; switch it to 텍스트로만 ('+where+')');
    if(o.call.fullscreen)throw new Stop('blocked','Close the full-screen caption view of the call ('+where+')');
    if(o.call.folded)throw new Stop('blocked','The dock is folded to one line (no Call box, one caption row); unfold it with 「대화 상대·입력칸 펼치기」 ('+where+')');
    if(o.idleSeconds>=0&&o.idleSeconds<2&&driver.now()-lastSynthetic>2_500)throw new Stop('blocked','The person is using the Mac (HID idle '+o.idleSeconds.toFixed(1)+' s, '+where+')');
  };
  let preRunning=new Set<string>(),finderTitlesAtStart=new Set<string>(),ready=false;
  const preflight=async()=>{
    // Whoever started the run just touched the keyboard: give them a moment to take their hands off.
    let first=await observe(false);
    for(let i=0;i<30&&first.idleSeconds>=0&&first.idleSeconds<3;i++){await driver.sleep(500);first=await observe(false);}
    guard(first,'preflight');
    if(first.call.fieldValue)throw new Stop('blocked','The Call box holds the person\'s draft; the run will not touch it');
    preRunning=new Set(Object.entries(first.apps).filter(([bundle,s])=>s.running&&bundle!==finderBundle).map(([bundle])=>bundle));
    finderTitlesAtStart=new Set(standard(first.apps[finderBundle]).map(w=>w.title));
    await driver.prepareFiles(scratch,catalog.files);
    ready=true;
  };

  // A test app running now that was not running at the start was opened by this run (setup or the call itself);
  // the person cannot have opened it, because any HID activity stops the run. Those are the only apps quit.
  const cleanup=async()=>{
    const now=await observe(false);
    for(const bundle of bundles){
      if(bundle===finderBundle||preRunning.has(bundle)||!now.apps[bundle]?.running)continue;
      await driver.quit(bundle).catch(error=>log('quit '+bundle+': '+(error as Error).message));
      for(let i=0;i<20;i++){
        await driver.sleep(250);
        if(!(await observe(false)).apps[bundle]?.running)break;
        if(bundle==='com.apple.TextEdit'&&i%4===3)await driver.pressSheet(bundle,SAVE_LABELS);
      }
    }
    // Finder: close only scratch-folder windows this run brought up, never the person's.
    const finder=(await observe(false)).apps[finderBundle];
    for(const title of standard(finder).map(w=>w.title).filter(title=>!finderTitlesAtStart.has(title)&&ours(title)))
      await driver.closeWindow(finderBundle,title,0);
  };
  const launch=async(bundle:string)=>{
    await driver.launch(bundle);
    for(let i=0;i<24;i++){
      await driver.sleep(250);
      const s=(await observe(false)).apps[bundle];
      if(s?.running&&s.windows.length)break;
    }
  };

  let selected=catalog.cases.filter(c=>!options.match||c.id.includes(options.match)||c.say.includes(options.match)||c.verb===options.match);
  selected=selected.slice(options.skip??0,options.limit?(options.skip??0)+options.limit:undefined);
  let stopped:string|undefined,resume:Resume|undefined,quitForCoverage:RunReport['quitForCoverage']=[];
  // done: selected cases fully handled (recorded pass/fail/skipped). current: the case in progress, for a stop.
  let done=0,current:Case|undefined,currentLines:Line[]=[],currentStart=0;
  try{
    await preflight();
    quitForCoverage=coverageGaps(catalog,selected,preRunning);
    if(quitForCoverage.length)log('NOTE '+coverageMessage(quitForCoverage,selected.length));
    for(const c of selected){
      current=c;currentLines=[];
      const startedCase=currentStart=driver.now();
      const busy=caseApps(catalog,c).map(key=>catalog.apps[key]!).filter(app=>preRunning.has(app.bundleId));
      if(busy.length){
        for(const app of busy)skippedByApp[app.name]=(skippedByApp[app.name]??0)+1;
        record({id:c.id,verb:c.verb,variant:c.variant,say:c.say,verdict:'skipped',flags:[],
          reason:'already running before the run (the person\'s): '+busy.map(app=>`${app.name} ${app.bundleId}`).join(', '),durationMs:0,replyLines:[]});
        done++;continue;
      }
      guard(await observe(false),c.id+' before setup');
      for(const step of c.setup){
        if(step.op==='launch')await launch(catalog.apps[step.app]!.bundleId);
        else if(step.op==='new-doc'){
          await driver.newDocument(step.text);
          await driver.sleep(600);
          const te=(await observe(false)).apps['com.apple.TextEdit'];
          if(te?.windows.some(w=>!w.minimized&&w.subrole!=='AXStandardWindow'))await driver.pressSheet('com.apple.TextEdit',CANCEL_LABELS);
        } else {await driver.openFolder(scratch);await driver.sleep(800);}
      }
      await driver.sleep(1_200);
      const before=await observe(true);
      guard(before,c.id+' before send');
      if(before.call.fieldValue)throw new Stop('blocked','The Call box is not empty before '+c.id);
      const sentAt=driver.now();
      let sent=await driver.send(c.say),sendMethod=sent.reason;
      if(!sent.ok&&sent.reason==='page-did-not-take-value'&&options.keyboardFallback&&driver.pasteAndSend){
        lastSynthetic=driver.now();
        sent=await driver.pasteAndSend(c.say);sendMethod='keyboard-paste';
        lastSynthetic=driver.now();
      }
      if(!sent.ok)throw new Stop('blocked','Could not put the line into the Call box: '+sent.reason+
        (sent.reason==='page-did-not-take-value'?' (retry with --keyboard-fallback)':''));
      const collector=new ReplyCollector(before.call);
      currentLines=collector.lines;
      let lastChange=driver.now(),pointer=before.pointer,timedOut=true,pending=false,samples=0;
      // The first line also starts the text call (provider connect), so an idle call gets 20 s more once.
      const limit=turnMs+(before.call.active?0:20_000);
      while(driver.now()-sentAt<limit){
        // Between two polls the observer samples the reply rows (~every sampleMs), so a row replaced within one poll
        // is still seen. Without a watch-capable driver, one snapshot per poll.
        const watchedFrom=driver.now()-sentAt;
        let frames:CallFrame[]=[];
        if(driver.watchCall){const watched=await driver.watchCall(pollMs,sampleMs);frames=watched.frames;samples+=watched.samples;}
        else await driver.sleep(pollMs);
        const o=await observe(false);samples++;
        guard({...o,idleSeconds:Infinity},c.id+' during the turn');
        const frameText=frames.flatMap(f=>[...f.notices,...f.errors,...f.captions.map(row=>row.text)]).join('\n');
        if(PERSON_CONTROL.test(frameText))throw new Stop('blocked','The call shows that the person has control ('+c.id+' during the turn)');
        const pendings=[...frames.map(f=>f.handsPending),o.call.handsPending];
        // Keys from Hands itself reset HID idle; a pointer that moves while Hands is not shown running is the person.
        // "Shown running" includes any sample since the last poll, so a short Hands run between two polls counts.
        if(!pendings.some(Boolean)&&!pending&&o.pointer.length===2&&pointer.length===2&&
          Math.hypot(o.pointer[0]!-pointer[0]!,o.pointer[1]!-pointer[1]!)>3&&o.idleSeconds<2)
          throw new Stop('blocked','The pointer moved during '+c.id+' (the person is using the Mac)');
        pointer=o.pointer;
        const fresh=[...frames.flatMap(f=>collector.add(f,watchedFrom+f.atMs)),...collector.add(o.call,driver.now()-sentAt)];
        if(fresh.length||pendings.some(p=>p!==pending))lastChange=driver.now();
        pending=o.call.handsPending;
        if(collector.lines.length&&!pending&&driver.now()-lastChange>=settleMs){timedOut=false;break;}
      }
      const lines=collector.lines;
      const after=await observe(true);
      guard({...after,idleSeconds:after.idleSeconds},c.id+' after the turn');
      const verdict=judge(catalog,c,before,after,lines,timedOut);
      const apps=caseApps(catalog,c).map(key=>catalog.apps[key]!.bundleId);
      const view=(o:Observation)=>({front:o.front,apps:Object.fromEntries(apps.map(bundle=>[bundle,summary(o.apps[bundle],bundle===finderBundle,ours)]))});
      record({id:c.id,verb:c.verb,variant:c.variant,say:c.say,...verdict,durationMs:driver.now()-startedCase,turnMs:driver.now()-sentAt,
        sendMethod,replyLines:lines,capture:{samples,frames:collector.frames},observed:{before:view(before),after:view(after)}});
      done++;current=undefined;
      await cleanup();
      await driver.sleep(800);
    }
  }catch(error){
    if(!(error instanceof Stop))throw error;
    stopped=error.message;
    log('STOP '+error.message);
    // The stop stays (it is the person's Mac); what is left is recorded so the rest can be run later.
    if(current)record({id:current.id,verb:current.verb,variant:current.variant,say:current.say,verdict:'blocked',flags:[],
      reason:'stopped: '+error.message,durationMs:driver.now()-currentStart,replyLines:[...currentLines]});
    const remaining=selected.slice(done);
    if(remaining.length){
      const skip=(options.skip??0)+done,limit=options.limit?options.limit-done:undefined;
      resume={fromCase:remaining[0]!.id,skip,...(limit?{limit}:{}),...(options.match?{match:options.match}:{}),remaining:remaining.map(c=>c.id),
        command:resumeCommand({match:options.match,skip,limit},options.resumeArgs)};
      log(`RESUME ${remaining.length} case(s) not run, from ${resume.fromCase}: ${resume.command}`);
    }
  }finally{
    // Without a preflight snapshot nothing is known to be the run's own, so nothing is quit.
    if(ready)await cleanup().catch(error=>log('cleanup failed: '+(error as Error).message));
  }
  const count=(v:Verdict)=>results.filter(r=>r.verdict===v).length;
  const byCategory:Record<string,number>={};
  for(const r of results)if(r.category)byCategory[r.category]=(byCategory[r.category]??0)+1;
  return {startedAt,finishedAt:new Date().toISOString(),...(stopped?{stopped}:{}),...(resume?{resume}:{}),preRunning:[...preRunning],quitForCoverage,results,
    summary:{total:results.length,pass:count('pass'),fail:count('fail'),skipped:count('skipped'),blocked:count('blocked'),byCategory,skippedByApp}};
}

export function markdown(report:RunReport){
  const cell=(text:string)=>text.replace(/\|/g,'\\|').replace(/\n/g,' ⏎ ').slice(0,160);
  const rows=report.results.map((r,i)=>`| ${i+1} | ${r.id} | ${r.variant} | ${cell(r.say)} | ${r.verdict} | ${r.category??''} | ${(r.durationMs/1000).toFixed(1)} | ${cell(r.replyLines.map(l=>(l.role==='notice'?'[상태] ':'')+l.text).join(' / '))} | ${cell(r.reason??'')} |`);
  return [`# Call real-device run ${report.startedAt}`,'',
    `pass ${report.summary.pass} · fail ${report.summary.fail} · skipped ${report.summary.skipped} of ${report.summary.total}`+(report.stopped?` · **stopped: ${report.stopped}**`:''),
    '',`Failures by category: ${Object.entries(report.summary.byCategory).map(([k,v])=>`${k} ${v}`).join(', ')||'none'}`,
    report.preRunning.length?`\nSkipped apps (running before the run): ${report.preRunning.join(', ')}`:'',
    Object.keys(report.summary.skippedByApp).length?`\nSkipped cases per app: ${Object.entries(report.summary.skippedByApp).map(([k,v])=>`${k} ${v}`).join(', ')}`:'',
    report.quitForCoverage.length?`\n${coverageMessage(report.quitForCoverage,report.summary.total)}`:'',
    report.resume?`\n**Not run (${report.resume.remaining.length}, from ${report.resume.fromCase}):** ${report.resume.remaining.join(', ')}\n\nResume: \`${report.resume.command}\``:'','',
    '| # | case | variant | request | verdict | category | s | reply lines | observed |','|---|---|---|---|---|---|---|---|---|',...rows,''].join('\n');
}

// ---------------------------------------------------------------- real Mac driver
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));
function exec(file:string,args:string[],timeout=20_000,input?:string){
  const result=spawnSync(file,args,{encoding:'utf8',timeout,maxBuffer:8*1024*1024,...(input!==undefined?{input}:{})});
  if(result.error||result.status!==0)throw Error((result.error?.message||result.stderr||result.stdout||file+' failed').trim().slice(0,400));
  return result.stdout.trim();
}
const appleString=(text:string)=>JSON.stringify(text);

export function macDriver(observerSource=join(root,'scripts/call-real-device-observe.swift'),
  binary=join(homedir(),'.hermes/cache/scratch/call-real-device/bin/observe')):Driver{
  if(!existsSync(binary)||statSync(binary).mtimeMs<statSync(observerSource).mtimeMs){
    mkdirSync(dirname(binary),{recursive:true});
    exec('/usr/bin/swiftc',['-O','-o',binary,observerSource],180_000);
  }
  const observer=(args:string[],timeout=25_000)=>JSON.parse(exec(binary,args,timeout));
  const outcome=(args:string[])=>observer(args) as {ok:boolean;reason:string};
  return {
    observe:async(bundles,deep)=>observer(['state',deep?'yes':'no',bundles.join(',')]) as Observation,
    send:async text=>outcome(['send',text]),
    watchCall:async(durationMs,intervalMs)=>observer(['watch-call',String(Math.max(1,Math.min(10_000,Math.round(durationMs)))),
      String(Math.max(10,Math.min(1_000,Math.round(intervalMs))))],durationMs+15_000) as {samples:number;frames:CallFrame[]},
    pasteAndSend:async text=>{
      const saved=spawnSync('/usr/bin/pbpaste',[],{encoding:'utf8'}).stdout??'';
      try{
        const focus=outcome(['focus-call']);
        if(!focus.ok)return {ok:false,reason:'call-not-frontmost'};
        exec('/usr/bin/pbcopy',[],5_000,text);
        exec('/usr/bin/osascript',['-e','tell application "System Events" to keystroke "v" using command down']);
        await sleep(400);
        return outcome(['press-send',text]);
      }finally{spawnSync('/usr/bin/pbcopy',[],{input:saved});}
    },
    launch:async bundle=>{exec('/usr/bin/open',['-b',bundle]);},
    newDocument:async text=>{
      exec('/usr/bin/osascript',['-e',`tell application id "com.apple.TextEdit"
        make new document with properties {text:${appleString(text)}}
        activate
      end tell`]);
    },
    openFolder:async path=>{exec('/usr/bin/open',[path]);},
    quit:async bundle=>{
      if(bundle==='com.apple.finder')return;
      exec('/usr/bin/osascript',['-e',bundle==='com.apple.TextEdit'
        ?'tell application id "com.apple.TextEdit" to quit saving no':`tell application id "${bundle}" to quit`],15_000);
    },
    closeWindow:async(bundle,title,index)=>outcome(['close-window',bundle,title,String(index)]).ok,
    pressSheet:async(bundle,labels)=>outcome(['press-sheet',bundle,labels.join('|')]).ok,
    prepareFiles:async(dir,files)=>{
      mkdirSync(dir,{recursive:true});
      for(const file of files){const path=join(dir,file.name);if(!existsSync(path))writeFileSync(path,file.text);}
    },
    sleep,
    now:()=>performance.now(),
  };
}

/** Bundle IDs of catalog apps running now, from the read-only process list (`ps`); null when it cannot be read. */
export function runningTestApps(catalog:Catalog,psOutput?:string):string[]|null{
  let out=psOutput;
  if(out===undefined){const r=spawnSync('/bin/ps',['-axo','comm='],{encoding:'utf8',timeout:5_000});if(r.status!==0)return null;out=r.stdout;}
  return Object.values(catalog.apps).filter(app=>out!.split('\n').some(line=>line.includes(`/${app.name}.app/Contents/MacOS/`))).map(app=>app.bundleId);
}

// ---------------------------------------------------------------- CLI
async function main(argv:string[]){
  const arg=(name:string)=>{const i=argv.indexOf(name);if(i<0)return;const v=argv[i+1];if(!v||v.startsWith('--'))throw Error('Missing value for '+name);return v;};
  const catalog=loadCatalog(arg('--catalog')??DEFAULT_CATALOG);
  const match=arg('--match');
  if(argv.includes('--list')||argv.includes('--dry-run')){
    const cases=catalog.cases.filter(c=>!match||c.id.includes(match)||c.say.includes(match));
    for(const c of cases)console.log(`${c.id.padEnd(30)} ${c.variant.padEnd(7)} ${c.say}${argv.includes('--dry-run')?`  [${c.setup.map(s=>s.op+('app' in s?':'+s.app:'')).join(', ')||'clean'} → ${c.expect.kind}]`:''}`);
    console.log(`${cases.length} cases · catalog OK`);
    if(argv.includes('--dry-run')){
      const perApp=Object.entries(catalog.apps).filter(([,app])=>!app.neverQuit)
        .map(([key,app])=>`${app.name} ${cases.filter(c=>caseApps(catalog,c).includes(key)).length}`).join(', ');
      console.log(`Cases per test app: ${perApp}`);
      // Read-only process list; nothing is opened, quit or focused.
      const running=runningTestApps(catalog);
      const message=running?coverageMessage(coverageGaps(catalog,cases,running),cases.length):'';
      console.log(running===null?'Could not list running apps; an app running at --run time has its cases skipped.'
        :message||'No test app is running now: --run would cover every case.');
    }
    return 0;
  }
  if(!argv.includes('--run')){console.log('Usage: bun scripts/call-real-device.ts --list | --dry-run | --run [--match t] [--skip n] [--limit n] [--out dir] [--turn-timeout-s 45] [--keyboard-fallback]');return 64;}
  if(process.platform!=='darwin')throw Error('macOS only');
  const out=arg('--out')??join(homedir(),'.hermes/cache/scratch/call-real-device/runs',new Date().toISOString().replace(/[:.]/g,'-'));
  mkdirSync(out,{recursive:true});
  const jsonl=join(out,'results.jsonl');
  const resumeArgs=[...(arg('--turn-timeout-s')?['--turn-timeout-s',arg('--turn-timeout-s')!]:[]),...(argv.includes('--keyboard-fallback')?['--keyboard-fallback']:[]),
    ...(arg('--catalog')?['--catalog',arg('--catalog')!]:[])];
  const report=await runCatalog(catalog,macDriver(),{match,skip:Number(arg('--skip')??0),limit:arg('--limit')?Number(arg('--limit')):undefined,
    turnTimeoutMs:Number(arg('--turn-timeout-s')??45)*1000,keyboardFallback:argv.includes('--keyboard-fallback'),resumeArgs,
    onResult:result=>appendFileSync(jsonl,JSON.stringify(result)+'\n'),log:line=>console.log(line)});
  writeFileSync(join(out,'results.json'),JSON.stringify(report,null,1)+'\n');
  writeFileSync(join(out,'results.md'),markdown(report));
  console.log(`\npass ${report.summary.pass} · fail ${report.summary.fail} · skipped ${report.summary.skipped}${report.stopped?' · stopped: '+report.stopped:''}\n${out}/results.md`);
  if(Object.keys(report.summary.skippedByApp).length)console.log('Skipped per app: '+Object.entries(report.summary.skippedByApp).map(([k,v])=>`${k} ${v}`).join(', '));
  if(report.quitForCoverage.length)console.log(coverageMessage(report.quitForCoverage,report.summary.total));
  if(report.resume)console.log(`Not run: ${report.resume.remaining.length} case(s) from ${report.resume.fromCase}. Resume with:\n  ${report.resume.command}`);
  return report.stopped?2:report.summary.fail?1:0;
}

if(import.meta.main)main(process.argv.slice(2)).then(code=>process.exit(code),error=>{console.error(error instanceof Error?error.message:error);process.exit(70);});
