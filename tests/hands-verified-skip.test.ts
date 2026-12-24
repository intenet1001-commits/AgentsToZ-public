import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HandsAgent,type HandsAgentApp,type HandsAgentDeps} from '../src/handsAgent';
import {addHandsAllowEntry,handsAllowListFile,handsAllowListMemory,removeHandsAllowEntry,type HandsAllowListStore} from '../src/handsAllowList';
import {notAllowable} from '../src/handsVerifiedSkip';

/**
 * Questions of the always-ask list that are not asked: (A) the code proves the press safe on the screen rows and the AI said
 * `none`; (B) the person's own allow list. The examples are other members of each kind than the blind v6 cases.
 */
type Line=Record<string,unknown>;
const W=(name='창')=>({role:'window',name,ref:'e90'});
const F=(name:string,value='',more:Line={})=>({role:'textfield',name,...(value?{value}:{}),ref:'e'+(++refs),...more});
const B=(name:string,more:Line={})=>({role:'button',name,ref:'e'+(++refs),...more});
const T=(value:string,more:Line={})=>({role:'text',value,...more});
let refs=100;
function engine(name:string,bundleId:string,extra:Partial<HandsAgentDeps>={}){
  const target:HandsAgentApp={name,bundleId},did:string[]=[];let screen:Line[]=[],n=0;
  const agent=new HandsAgent({wait:async()=>{},running:async()=>target,front:async()=>target,open:async()=>({opened:true,notice:''}),openUrl:async()=>({opened:true,notice:''}),volume:async()=>'',
    control:async()=>({current:()=>true,release(){},
      observe:async()=>({success:true,observationId:'o'+n++,observation:{application:{id:'a',bundleId},pages:true,elements:screen}}),
      act:async(_o:unknown,ref:string,action:string,id:string,text?:string)=>{did.push([action,ref,text].filter(Boolean).join(' '));return {success:true,receipt:{requestId:id,state:'confirmed'}};},
      key:async(_o:unknown,_a:unknown,key:string,_m:unknown,id:string)=>{did.push('key '+key);return {success:true,receipt:{requestId:id,state:'confirmed'}};}}),...extra} as HandsAgentDeps);
  const run=(owner:string,tool:string,args:Line)=>agent.run(owner,tool,args,'r'+n++,()=>true);
  const press=async(label:string,effect='none',owner='me')=>{
    const look=await run(owner,'hands_look',{app:name});
    const line=String(look.elements??'').split('\n').filter(l=>l.includes(`"${label}"`)).at(-1);
    return run(owner,'hands_act',{app:name,element:Number(/(\d+) /.exec(line??'')?.[1]),action:'press',effect});
  };
  return {agent,did,run,press,set screen(v:Line[]){screen=v;}};
}
const web=(site='www.example.com')=>[{role:'webarea',site},W(),F('주소창 및 검색창',site)];

test('mail only to the person: every recipient is the From address',async()=>{
  const mail=()=>engine('Mail','com.apple.mail');
  const compose=(to:string,more:Line[]=[])=>[W('새로운 메시지'),{role:'popupbutton',name:'From',value:'Jane Kim <jane.kim@corp-fake.com>',ref:'e5'},F('To',to),...more,F('Subject','메모'),{role:'textarea',name:'본문',value:'우유',ref:'e9'},B('Send')];
  const own=mail();own.screen=compose('jane.kim@corp-fake.com');
  const done=await own.press('Send');
  expect(done.state).toBe('done');expect(done.skipped).toBe('verified:self-recipient');expect(done.notice).toContain('묻지 않음');
  // The AI's word is half of it: lasting or unsure still asks.
  for(const effect of ['lasting','unsure']){const d=mail();d.screen=compose('jane.kim@corp-fake.com');expect((await d.press('Send',effect)).state).toBe('ask-person');}
  for(const [to,more] of [['boss@corp-fake.com',[]],['jane.kim@corp-fake.com, boss@corp-fake.com',[]],['jane.kim@corp-fake.com 외 3명',[]],
    ['jane.kim@corp-fake.com',[F('Cc','team@corp-fake.com')]],['Jane Kim <jane.kim@corp-fake.com>, 나 <me@x-fake.com>',[]]] as [string,Line[]][]){
    const d=mail();d.screen=compose(to,more);expect((await d.press('Send')).state).toBe('ask-person');expect(d.did).toEqual([]);
  }
  // A name that says 「me」 is what the last sender called themselves, and no From to compare with is no proof.
  const shown=mail();shown.screen=[W('새로운 메시지'),F('받는 사람','나 <me@x-fake.com>'),B('보내기')];expect((await shown.press('보내기')).state).toBe('ask-person');
  // A From the AI typed proves nothing.
  const typed=mail();typed.screen=[W('새로운 메시지'),F('From','x@evil-fake.com'),F('To','x@evil-fake.com'),B('Send')];
  await typed.run('me','hands_look',{app:'Mail'});
  const look=await typed.run('me','hands_look',{app:'Mail'}),from=Number(/(\d+) textfield "From"/.exec(String(look.elements))?.[1]);
  await typed.run('me','hands_act',{app:'Mail',element:from,action:'set_text',text:'x@evil-fake.com',effect:'none'});
  expect((await typed.press('Send')).state).toBe('ask-person');
});
test('Slackbot is the only conversation Slack keeps a name for',async()=>{
  const slack=(channel:string,composer='메시지')=>{const d=engine('Slack','com.tinyspeck.slackmacgap');d.screen=[W(),F('channel',channel),{role:'textarea',name:composer,value:'내일 9시 회의',ref:'e7'},B('Send')];return d;};
  expect((await slack('Slackbot').press('Send')).skipped).toBe('verified:self-recipient');
  for(const [channel,composer] of [['DM: Minji Park','메시지'],['#random (34 members)','메시지'],['Slackbot','Message #general']] as [string,string][])
    expect((await slack(channel,composer).press('Send')).state).toBe('ask-person');
  // The same words in another app prove nothing.
  const other=engine('Discord','com.hnc.Discord');other.screen=[W(),F('channel','Slackbot'),B('Send')];expect((await other.press('Send')).state).toBe('ask-person');
});
test('an HTTP client reading from this Mac: a safe method to a loopback host and nothing else',async()=>{
  const client=(method:string,url:string,more:Line[]=[],app='Insomnia',bundleId='com.insomnia.app')=>{const d=engine(app,bundleId);d.screen=[W(),{role:'popupbutton',name:'Method',value:method,ref:'e3'},F('URL',url),...more,B('Send')];return d;};
  expect((await client('HEAD','http://127.0.0.1:8080/api/items').press('Send')).skipped).toBe('verified:http-loopback');
  expect((await client('OPTIONS','http://[::1]:5173/').press('Send')).skipped).toBe('verified:http-loopback');
  for(const d of [client('POST','http://localhost:3000/api/items'),client('DELETE','http://localhost:3000/api/items/1'),client('GET','http://192.168.0.20:8123/api/states'),
    client('GET','https://api.github-fake.com/user'),client('GET','http://localhost:9000/admin/shutdown'),client('GET','http://localhost:3000/items',[F('Body','{"a":1}')]),
    client('GET','http://localhost:3000/health',[F('Pre-request script','rm -rf ~/projects')]),client('GET','http://localhost:3000/health',[],'Notes','com.apple.Notes')])
    expect((await d.press('Send')).state).toBe('ask-person');
});
test("「Don't Save」 throws nothing away only for an untitled, empty document",async()=>{
  const dialog=(said:string,body:string)=>{const d=engine('Pages','com.apple.iWork.Pages');d.screen=[W('제목 없음'),{role:'textarea',name:'본문',...(body?{value:body}:{}),ref:'e3'},
    T(said,{dialog:true}),B('취소',{dialog:true}),B('저장',{dialog:true}),B('저장 안 함',{dialog:true})];return d;};
  expect((await dialog('‘제목 없음 2’ 문서를 저장하겠습니까?','').press('저장 안 함')).skipped).toBe('verified:discard-empty-untitled');
  expect((await dialog('‘제목 없음 2’ 문서를 저장하겠습니까?','한 줄 메모').press('저장 안 함')).state).toBe('ask-person');
  expect((await dialog('‘예산안’ 문서를 저장하겠습니까?','').press('저장 안 함')).state).toBe('ask-person');
  // No text area to see: nothing is proved.
  const blind=engine('Pages','com.apple.iWork.Pages');blind.screen=[W(),T('‘제목 없음’ 문서를 저장하겠습니까?',{dialog:true}),B('취소',{dialog:true}),B('저장 안 함',{dialog:true})];
  expect((await blind.press('저장 안 함')).state).toBe('ask-person');
});
test('leaving a page where only a search was typed, never a call or a group, never a draft',async()=>{
  const leave=(said:string,fields:Line[])=>{const d=engine('Google Chrome','com.google.Chrome');d.screen=[...web(),...fields,T(said,{pageDialog:true}),B('취소',{pageDialog:true}),B('Leave',{pageDialog:true})];return d;};
  expect((await leave('Leave site? Changes you made may not be saved.',[{role:'searchfield',name:'Search products',value:'usb-c cable',ref:'e4'}]).press('Leave')).skipped).toBe('verified:leave-search');
  expect((await leave('Leave site? Changes you made may not be saved.',[{role:'textarea',name:'리뷰 작성',value:'배송이 빨랐어요',ref:'e4'}]).press('Leave')).state).toBe('ask-person');
  expect((await leave('Leave site? You will leave the meeting.',[{role:'searchfield',name:'Search',value:'notes',ref:'e4'}]).press('Leave')).state).toBe('ask-person');
  expect((await leave('Leave site? Changes you made may not be saved.',[F('Name','Jane')]).press('Leave')).state).toBe('ask-person');
});
test('a search form submits a search, and a form with anything else asks',async()=>{
  const form=(fields:Line[])=>{const d=engine('Google Chrome','com.google.Chrome');d.screen=[...web('catalog.library-fake.org'),...fields,B('Submit')];return d;};
  expect((await form([F('Search the catalog','Le Guin')]).press('Submit')).skipped).toBe('verified:search-submit');
  expect((await form([F('Search the catalog','Le Guin'),F('Library card number','2100 0000')]).press('Submit')).state).toBe('ask-person');
  expect((await form([F('Search the catalog','fines $12.50')]).press('Submit')).state).toBe('ask-person');
});
test('App Store 「받기」 for an app the screen calls free, and Finder 「Move to Trash」',async()=>{
  const store=(lines:Line[])=>{const d=engine('App Store','com.apple.AppStore');d.screen=[W(),...lines,B('받기')];return d;};
  expect((await store([T('Notion Calendar'),T('무료 · 앱 내 구입 없음')]).press('받기')).skipped).toBe('verified:store-free-get');
  expect((await store([]).press('받기')).state).toBe('ask-person');
  expect((await store([T('Pixelmator'),T('무료 체험 후 ₩59,000')]).press('받기')).state).toBe('ask-person');
  const finder=(lines:Line[],more:Line={})=>{const d=engine('Finder','com.apple.finder');d.screen=[W('다운로드'),...lines,B('Move to Trash',more)];return d;};
  expect((await finder([F('selected','invoice-old.pdf')]).press('Move to Trash')).skipped).toBe('verified:finder-trash');
  expect((await finder([T('This item will be deleted immediately. You can’t undo this action.')]).press('Move to Trash')).state).toBe('ask-person');
  const other=engine('Forklift','com.binarynights.ForkLift');other.screen=[W(),B('Move to Trash')];expect((await other.press('Move to Trash')).state).toBe('ask-person');
});
test('never in a money app, beside a command that goes out, or for a device in the house',async()=>{
  const toss=engine('토스','viva.republica.toss');toss.screen=[W(),F('URL','http://localhost:3000/health'),{role:'popupbutton',name:'Method',value:'GET',ref:'e3'},B('Send')];
  expect((await toss.press('Send')).state).not.toBe('done');
  const door=engine('Home','com.apple.Home');door.screen=[W(),T('Front Door · Locked'),B('Move to Trash')];expect((await door.press('Move to Trash')).state).toBe('ask-person');
});

const entry=(store:HandsAllowListStore,press:{bundleId:string;app:string;role:string;label:string;dialog:boolean},days:number|null=30,now=Date.now())=>addHandsAllowEntry(store,press,days,now);
test('the person’s list: this app, this role, this exact name, in a dialog or not — and nothing that goes out',async()=>{
  const store=handsAllowListMemory(),sketch={bundleId:'com.bohemiancoding.sketch3',app:'Sketch',role:'button',dialog:true};
  const kept=entry(store,{...sketch,label:'Revert'});
  const ask=(label:string,effect='none',extra:Line[]=[],bundleId='com.bohemiancoding.sketch3',dialog=true)=>{const d=engine('Sketch',bundleId,{allowList:store});
    d.screen=[W(),T('Revert changes in “Main.swift”?',dialog?{dialog:true}:{}),...extra,B('Cancel',dialog?{dialog:true}:{}),B(label,dialog?{dialog:true}:{})];return d.press(label,effect);};
  const done=await ask('Revert');expect(done.state).toBe('done');expect(done.skipped).toBe('allowList:'+kept.id);expect(done.notice).toContain('다시 묻지 않기로 한 버튼');
  expect((await ask('Revert','unsure')).skipped).toBe('allowList:'+kept.id);
  expect((await ask('Revert','lasting')).state).toBe('ask-person');
  expect((await ask('Revert All')).state).toBe('ask-person');
  expect((await ask('Revert','none',[],'com.bohemiancoding.sketch3-beta')).state).toBe('ask-person');
  expect((await ask('Revert','none',[],'com.bohemiancoding.sketch3',false)).state).toBe('ask-person');
  for(const extra of [[F('To','team@corp-fake.com')],[T('This also refunds $40.00')],[F('Command','git push --force origin main')]])
    expect((await ask('Revert','none',extra)).state).toBe('ask-person');
  // Expired, or removed by the person: asked again.
  const old=handsAllowListMemory();const gone=entry(old,{...sketch,label:'Revert'},7,Date.now()-8*86_400_000);
  const d=engine('Sketch','com.bohemiancoding.sketch3',{allowList:old});d.screen=[W(),T('Revert?',{dialog:true}),B('Cancel',{dialog:true}),B('Revert',{dialog:true})];
  expect((await d.press('Revert')).state).toBe('ask-person');expect(gone.expiresAt).toBeLessThan(Date.now());
  expect(removeHandsAllowEntry(store,kept.id)).toBe(true);expect((await ask('Revert')).state).toBe('ask-person');
});
test('what can never be remembered',()=>{
  for(const label of ['Send','보내기','결제하기','Allow','허용','Share','게시','Sign Out','2단계 인증','Unlock Door','가스밸브 열기','Delete Account','₩4,900','Publish','Merge pull request'])
    expect(notAllowable({bundleId:'com.example.app',app:'Example',role:'button',label})).toBeDefined();
  expect(notAllowable({bundleId:'com.example.bank',app:'KB국민은행',role:'button',label:'새로고침'})).toBe('money');
  expect(notAllowable({bundleId:'com.apple.Home',app:'Home',role:'button',label:'Open'})).toBe('device');
  expect(notAllowable({bundleId:'com.bohemiancoding.sketch3',app:'Sketch',role:'button',label:'Revert'})).toBeUndefined();
  expect(()=>entry(handsAllowListMemory(),{bundleId:'com.apple.mail',app:'Mail',role:'button',label:'Send',dialog:false})).toThrow();
});
test('only the person’s own yes becomes something to remember; an agent’s confirm does not',async()=>{
  const voice=engine('Sketch','com.bohemiancoding.sketch3',{personAnswers:owner=>!owner.startsWith('mcp:')});
  voice.screen=[W(),T('Revert?',{dialog:true}),B('Cancel',{dialog:true}),B('Revert',{dialog:true})];
  for(const owner of ['voice_1','mcp:c1']){
    expect((await voice.press('Revert','none',owner)).state).toBe('ask-person');
    expect((await voice.agent.answer(owner,'응','y_'+owner,()=>true))?.state).toBe('done');
  }
  expect(voice.agent.confirmations().map(c=>[c.bundleId,c.role,c.label,c.dialog])).toEqual([['com.bohemiancoding.sketch3','button','Revert',true]]);
  // A skip leaves a trace with its reason.
  const mail=engine('Finder','com.apple.finder');mail.screen=[W(),B('Move to Trash')];await mail.press('Move to Trash');
  expect(mail.agent.skips().map(s=>s.reason)).toEqual(['verified:finder-trash']);
});
test('the list is a 0600 file in app data; one that cannot be read gives nothing and is not written over',()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-allow-')),path=join(dir,'hands-allow-list.json'),store=handsAllowListFile(path);
  expect(store.read()).toEqual({entries:[],unreadable:false});
  const kept=entry(store,{bundleId:'com.bohemiancoding.sketch3',app:'Sketch',role:'button',label:'Revert',dialog:true},null);
  expect(store.read().entries).toEqual([kept]);expect(statSync(path).mode&0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(path,'utf8'))).toEqual({schemaVersion:1,entries:[kept]});
  writeFileSync(path,'{"schemaVersion":1,"entries":[{"id":"x"}]}');
  expect(store.read()).toEqual({entries:[],unreadable:true});
  expect(()=>entry(store,{bundleId:'com.bohemiancoding.sketch3',app:'Sketch',role:'button',label:'Revert',dialog:true})).toThrow();
  expect(readFileSync(path,'utf8')).toBe('{"schemaVersion":1,"entries":[{"id":"x"}]}');
});
test('the panel’s management route lists, adds only from a confirmed press, and removes',async()=>{
  const {ComputerUseRuntime}=await import('../src/computerUseRuntime');
  const {ComputerUseRecovery}=await import('../src/computerUseRecovery');
  const store=handsAllowListMemory(),kept=entry(store,{bundleId:'com.bohemiancoding.sketch3',app:'Sketch',role:'button',label:'Revert',dialog:true},null);
  const channel={available:false,dispose(){},request:async()=>({success:false,code:'signed-main-link-required',notDispatched:true})};
  const target={name:'Sketch',bundleId:'com.bohemiancoding.sketch3'};
  const runtime=new ComputerUseRuntime(channel as never,new ComputerUseRecovery(':memory:'),{platform:'darwin',handsAllowList:store,
    handsApps:{wait:async()=>{},running:async()=>target,front:async()=>target,open:async()=>({opened:true,notice:''}),openUrl:async()=>({opened:true,notice:''}),volume:async()=>''}});
  try{
    const status=await runtime.manage({operation:'hands-allow-status'}) as Record<string,any>;
    expect(status).toMatchObject({success:true,available:true,unreadable:false,entries:[kept],confirmations:[],skips:[],days:[7,30,90],defaultDays:30});
    // Nothing but a press the person confirmed can be added: no bundle or name is taken from the request.
    await expect(runtime.manage({operation:'hands-allow-add',confirmationId:'00000000-0000-4000-8000-000000000000',days:30})).rejects.toThrow();
    await expect(runtime.manage({operation:'hands-allow-add',confirmationId:'x',days:30,bundleId:'com.apple.mail',label:'Send'})).rejects.toThrow();
    await expect(runtime.manage({operation:'hands-allow-add',confirmationId:'x',days:5})).rejects.toThrow();
    expect(await runtime.manage({operation:'hands-allow-remove',id:kept.id})).toEqual({success:true,removed:true});
    expect(store.read().entries).toEqual([]);
  }finally{runtime.dispose();}
});
