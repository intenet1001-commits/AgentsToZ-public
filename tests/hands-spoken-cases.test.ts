import {afterAll,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {parseHandsCall} from '../src/liveHandsCommand';
import {findInstalledHandsAppByName,handsOpenArgs,isFinderName} from '../src/macSetupEffects';
import {confirmBrowserProfile,findNamedBrowserProfile,lastUsedBrowserProfile} from '../src/browserProfilesServer';
import spoken from './fixtures/hands-spoken-cases.json';

// Each row is what a person said and what they meant, not what the parser happens to return.
// talk: the conversation answers. hold: nothing runs. 꺼/종료 stays talk: quitting can lose unsaved work.
const rows=spoken as [string,string][];
const root=mkdtempSync(join(tmpdir(),'atz-spoken-'));
afterAll(()=>rmSync(root,{recursive:true,force:true}));
const declared:Record<string,string[]>={Calculator:['계산기'],Photos:['사진'],Terminal:['터미널'],Discord:['디스코드'],
  'System Settings':['시스템 설정'],Dictionary:['사전'],'Visual Studio Code':['Code']};
for(const app of ['Google Chrome','Slack','Notion','Aside','Visual Studio Code','Safari','Microsoft Edge','Whale','ChatGPT',
  'Claude','Figma','Microsoft Excel','Microsoft PowerPoint','Discord','Telegram','System Settings','Terminal','App Store',
  'Jump Desktop','Photos','Calculator','Dictionary','Notes','Music','ego lite','KakaoTalk'])mkdirSync(join(root,app+'.app'));
const bundles:Record<string,string>={'com.apple.finder':'Finder','com.apple.Safari':'Safari','com.apple.calculator':'Calculator','com.apple.TextEdit':'TextEdit'};
const shown:Record<string,string>={'ego lite':'ego-lite',KakaoTalk:'kakao-talk'};
type Target=string|{bundleId?:string;installedName?:string;profile?:string};
async function app(target:Target){
  if(typeof target==='string')return target;
  if(target.bundleId)return bundles[target.bundleId]??target.bundleId;
  const found=await findInstalledHandsAppByName(target.installedName!,[root],async paths=>paths.map(path=>declared[basename(path,'.app')]??[]));
  const name=found.state==='found'?basename(found.path,'.app'):isFinderName(target.installedName!)?'Finder':'?'+found.state;
  return (shown[name]??name)+(target.profile?'@'+target.profile:'');
}
async function meaning(text:string,allowUnaddressed=true){
  const command=parseHandsCall(text,allowUnaddressed);
  switch(command?.kind){
    case undefined:return 'talk';
    case 'invalid':return 'hold';
    case 'open-app':return 'open:'+await app(command.app);
    case 'close-windows':return 'close:'+await app(command.target)+(command.target.all?':all':'');
    case 'press':return 'press:'+await app(command.target)+':'+command.target.label;
    case 'fill':return 'fill:'+await app(command.target.app)+':'+command.target.field+':'+command.target.text;
    case 'kakao-message':return command.review?'hold':'kakao';
    case 'calculate':return 'calculate:'+await app(command.target)+':'+command.keys.join('');
    default:return command!.kind;
  }
}
const addressed=/^(?:(?:야|헤이|hey) )?(?:아젠투지|에이전츠투지|AgentsToZ|핸즈|hands)/i;
test('at least 400 everyday requests mean what the person meant',async()=>{
  expect(rows.length).toBeGreaterThan(400);
  const wrong:string[]=[];
  for(const [text,want] of rows){
    const got=await meaning(text);
    // An unclear or risky request may go to the conversation; it only may never run.
    if(got!==want&&!(want==='hold'&&got==='talk')&&!(want==='talk'&&got==='hold'&&addressed.test(text)))wrong.push(`${text} → ${got}, expected ${want}`);
  }
  expect(wrong).toEqual([]);
});
test('in a Workroom conversation the same words reach that Workroom unless 핸즈 is called',async()=>{
  const wrong:string[]=[];
  for(const [text,want] of rows){
    if(addressed.test(text)||/핸즈|hands/i.test(text))continue;
    if(await meaning(text,false)!=='talk')wrong.push('captured: '+text);
    if(want==='talk'||want==='hold'||want==='stop')continue;
    const called=await meaning('핸즈, '+text,false);
    if(called!==want)wrong.push(`핸즈, ${text} → ${called}, expected ${want}`);
  }
  expect(wrong).toEqual([]);
});
test('long hostile input is refused quickly',()=>{
  const started=performance.now();
  for(const part of ['크롬 ','좀 ','다 ','프로필 ','모든 ','열린 ','open ','앱 ','이제 '])for(const tail of ['','열어','닫아','프로필 열어','입력해'])
    for(let i=0;i<20;i++)parseHandsCall(part.repeat(80).slice(0,170)+tail);
  expect(performance.now()-started).toBeLessThan(3000);
});

test('a spoken browser profile matches one exact name and never another profile',()=>{
  const home=join(root,'home'),data=join(home,'Library/Application Support/Citro Labs/ego lite');
  const state=(cache:unknown)=>writeFileSync(join(data,'Local State'),JSON.stringify({profile:{info_cache:cache}}));
  for(const directory of ['Default','Profile 1','Profile 2'])mkdirSync(join(data,directory),{recursive:true});
  const find=(name:string,bundle='com.citrolabs.ego.lite')=>findNamedBrowserProfile(bundle,name,home);
  expect(find('가람')).toEqual({state:'missing'});
  state({Default:{name:'기본'},'Profile 1':{name:'가람'},'Profile 2':{name:'Work Space'},'Profile 9':{name:'지운 것'},'../x':{name:'밖'}});
  expect(find('가람')).toEqual({state:'found',directory:'Profile 1'});
  expect(find('workspace')).toEqual({state:'found',directory:'Profile 2'});
  for(const name of ['가','가람이','지운 것','밖','',' '])expect(find(name)).toEqual({state:'missing'});
  expect(find('가람','com.apple.Safari')).toEqual({state:'unsupported'});
  expect(find('가람','toString')).toEqual({state:'unsupported'});
  state({'Profile 1':{name:'가람'},'Profile 2':{name:' 가 람 '}});
  expect(find('가람')).toEqual({state:'ambiguous'});
  state([]);expect(find('가람')).toEqual({state:'missing'});
  writeFileSync(join(data,'Local State'),'{');expect(find('가람')).toEqual({state:'missing'});
  expect(handsOpenArgs('/Applications/ego lite.app')).toEqual(['/Applications/ego lite.app']);
  expect(handsOpenArgs('/Applications/ego lite.app','Profile 1')).toEqual(['-n','/Applications/ego lite.app','--args','--profile-directory=Profile 1']);
});
// A clock that only moves when the code waits, so each case says exactly when the browser wrote its file
// and when its front window changed. Before the request the browser showed window 1 and kept window 2 elsewhere.
const NEW_WINDOW:[number,number][]=[[500,9]];
async function confirmed(before:string|undefined,writes:[at:number,directory:string][],fronts=NEW_WINDOW,
  {cancelAt=Infinity,endsAt=Infinity,reading=0,known={front:1,all:[1,2]} as {front?:number;all:number[]}|null}={}){
  let now=0;
  const at=<T,>(rows:[number,T][])=>rows.filter(([time])=>time<=now).at(-1)?.[1];
  const windows=async()=>{now+=reading;return {front:at(fronts)??known?.front,all:[]};};
  const result=await confirmBrowserProfile('Profile 1',{directory:before,windows:known??undefined},()=>at(writes),windows,
    ()=>now<cancelAt,endsAt,{now:()=>now,wait:async ms=>{now+=ms;}});
  return [result,now] as const;
}
test('a profile counts as opened only with a window from this request and the browser naming that profile',async()=>{
  // Another profile was on screen: the browser replaces it with the requested one.
  expect(await confirmed('Default',[[-900,'Default'],[3_000,'Profile 1']])).toEqual([true,3_000]);
  // The requested profile was already current: its record counts one whole write interval after the new window.
  expect(await confirmed('Profile 1',[[-900,'Profile 1']])).toEqual([true,11_500]);
  expect(await confirmed('Profile 1',[[-900,'Profile 1']],[[6_000,9]])).toEqual([true,17_000]);
  // The browser came forward with another profile, or kept no record at all.
  expect(await confirmed('Default',[[-900,'Default']])).toEqual([false,11_500]);
  expect(await confirmed(undefined,[])).toEqual([false,11_500]);
  // Stopping the request stops the wait, and an answer nobody waits for any more is no.
  expect((await confirmed('Default',[[-900,'Default'],[8_000,'Profile 1']],NEW_WINDOW,{cancelAt:3_000}))[0]).toBe(false);
  expect(await confirmed('Profile 1',[[-900,'Profile 1']],NEW_WINDOW,{endsAt:8_000})).toEqual([false,8_000]);
  // The proof is complete, but reading the windows ran past the limit: 1 s allowed, 1.25 s used.
  expect(await confirmed('Default',[[-900,'Default'],[600,'Profile 1']],NEW_WINDOW,{endsAt:1_000,reading:1_250})).toEqual([false,1_250]);
  expect(await confirmed('Default',[[-900,'Default'],[600,'Profile 1']],NEW_WINDOW,{endsAt:1_251,reading:1_250})).toEqual([true,1_250]);
});
test('a profile that was already the last used one is never reported as opened from its old record',async()=>{
  // Nothing at all happened after the request. The saved name alone used to pass here after 11 seconds.
  expect(await confirmed('Profile 1',[[-900,'Profile 1']],[])).toEqual([false,11_000]);
  // A window of another profile: another setting rewrites the file at 1 s, and the real profile follows at 4 s or at 10 s.
  for(const late of [4_000,10_000]) {
    expect(await confirmed('Profile 1',[[-900,'Profile 1'],[1_000,'Profile 1'],[late,'Default']])).toEqual([false,11_500]);
    expect(await confirmed(undefined,[[1_000,'Profile 1'],[late,'Default']])).toEqual([false,11_500]);
  }
  // An older window that comes forward is not new.
  expect(await confirmed('Profile 1',[[-900,'Profile 1']],[[500,2]])).toEqual([false,11_000]);
  // The record catches up with a switch the person made just before the request: no window moved, so no claim.
  expect(await confirmed('Default',[[-900,'Default'],[3_000,'Profile 1']],[])).toEqual([false,11_000]);
  // A browser that brings the profile's existing window forward instead of opening another one is proof.
  expect(await confirmed('Default',[[-900,'Default'],[3_000,'Profile 1']],[[500,2]])).toEqual([true,3_000]);
  // A closed browser has no windows before. When the windows could not be read, nothing can be proved.
  expect(await confirmed('Profile 1',[[-900,'Profile 1']],[[1_500,1]],{known:{all:[]}})).toEqual([true,12_500]);
  expect(await confirmed('Default',[[-900,'Default'],[3_000,'Profile 1']],NEW_WINDOW,{known:null})).toEqual([false,11_000]);
});
test('the last used profile comes from the named browser and tolerates a missing or broken record',()=>{
  const home=join(root,'last-used'),data=join(home,'Library/Application Support/Google/Chrome'),file=join(data,'Local State');
  const last=()=>lastUsedBrowserProfile('com.google.Chrome',home);
  expect(last()).toBeUndefined();
  mkdirSync(data,{recursive:true});
  writeFileSync(file,JSON.stringify({profile:{last_used:'Profile 3'}}));expect(last()).toBe('Profile 3');
  writeFileSync(file,JSON.stringify({profile:{info_cache:{}}}));expect(last()).toBe('Default');
  for(const broken of ['{','{}','{"profile":[]}']){writeFileSync(file,broken);expect(last()).toBeUndefined();}
  expect(lastUsedBrowserProfile('com.apple.Safari',home)).toBeUndefined();
});
