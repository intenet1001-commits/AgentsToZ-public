import {expect,test} from 'bun:test';
import {HandsAgent,HANDS_AGENT_TOOLS,handsAgentBlocked,needsPerson,type HandsAgentApp} from '../src/handsAgent';
import {personAnswer} from '../src/handsAnswer';
import {saysNone} from './helpers/handsEffect';

type Line=Record<string,unknown>;
const ref=(n:number)=>'e'+n;
const desk=(name='메모',bundleId='com.apple.Notes')=>{
  const calls:string[]=[];let screen:Line[]=[],n=0,held=false,state='confirmed',reason='',broken:Error|undefined;
  let onAct:((what:string)=>void)|undefined,now=1000;
  const app:HandsAgentApp={name,bundleId};
  const answer=(id:string)=>({success:true,receipt:{requestId:id,state,...(reason?{guardReason:reason}:{})}});
  const agent=new HandsAgent({
    now:()=>now,wait:async()=>{},
    running:async said=>said===name?app:undefined,front:async()=>app,
    open:async said=>{calls.push('open '+said);return {opened:true,notice:`핸즈 · ${said} 앱을 열었습니다.`};},
    openUrl:async(url,by)=>{calls.push(`url ${url} ${by??''}`.trim());return {opened:true,notice:'핸즈 · 주소를 열었습니다.'};},
    volume:async change=>{calls.push('volume '+JSON.stringify(change));return '소리를 바꿨습니다.';},
    control:async()=>({current:()=>!held,
      observe:async find=>{calls.push('read'+(find?' '+find:''));if(broken)throw broken;return {success:true,observationId:'o'+n++,observation:{application:{id:'a1',bundleId},pages:true,elements:screen.filter(e=>!find||e.role==='window'||e.role==='webarea'||String(e.name).includes(find))}};},
      act:async(_o,r,action,id,text)=>{calls.push([action,r,text].filter(v=>v!==undefined).join(' '));onAct?.(action);return answer(id);},
      key:async(_o,_a,key,mods,id)=>{calls.push(['key',...mods,key].join(' '));onAct?.(key);return answer(id);},release:()=>{calls.push('release');}}),
  });
  const run=(tool:string,args:Line={},allowed=()=>true)=>agent.run('me',tool,saysNone(tool,args),'req_'+n++,allowed);
  return {agent,run,calls,set screen(v:Line[]){screen=v;},get screen(){return screen;},set onAct(f:typeof onAct){onAct=f;},hold:()=>{held=true;},
    refuse:(why:string)=>{state='refused';reason=why;},set broken(v:Error|undefined){broken=v;},later:(ms:number)=>{now+=ms;},did:()=>calls.filter(c=>!c.startsWith('read')&&c!=='release')};
};
const windowLine={role:'window',name:'모든 메모',ref:ref(1)},site=(host:string)=>({role:'webarea',site:host});
const number=(text:string|undefined,label:string)=>Number(text?.split('\n').find(l=>l.includes(`"${label}"`))?.match(/(\d+) /)?.[1]);

test('reads a window, presses the chosen button and answers with what changed',async()=>{
  const d=desk();d.screen=[windowLine,{role:'button',name:'새로운 메모',ref:ref(2)},{role:'text',value:'메모 3개'}];
  const look=await d.run('hands_look',{app:'메모'});
  expect(look).toMatchObject({state:'read',app:'메모',window:'모든 메모'});
  d.onAct=()=>{d.screen=[windowLine,{role:'button',name:'새로운 메모',ref:ref(7)},{role:'text',value:'메모 4개'}];};
  const done=await d.run('hands_act',{app:'메모',element:number(look.elements,'새로운 메모'),action:'press'});
  expect(done.state).toBe('done');
  expect(done.elements!.split('\n')[0]).toContain('새로 보임 · - text = "메모 4개"');
  expect(d.did()).toEqual(['press e2']);
});
test('a fresh reading names the element again: moved is fine, gone or doubled is not pressed',async()=>{
  const d=desk();d.screen=[windowLine,{role:'button',name:'추가',ref:ref(2)}];
  const first=number((await d.run('hands_look')).elements,'추가');
  d.screen=[windowLine,{role:'text',value:'위'},{role:'button',name:'추가',ref:ref(9)}];
  expect((await d.run('hands_act',{app:'메모',element:first,action:'press'})).state).toBe('done');
  expect(d.did()).toEqual(['press e9']);
  const second=number((await d.run('hands_look')).elements,'추가');
  d.screen=[windowLine,{role:'button',name:'추가',ref:ref(3)},{role:'button',name:'추가',ref:ref(4)}];
  expect((await d.run('hands_act',{app:'메모',element:second,action:'press'})).state).toBe('changed');
  expect((await d.run('hands_act',{app:'메모',element:first,action:'press'})).state).toBe('not-done');
  expect(d.did()).toEqual(['press e9']);
});
test('what leaves the Mac or cannot be undone waits for the person, and only a plain yes runs it once',async()=>{
  for(const [label,said,runs] of [['보내기','응',1],['휴지통 비우기','네 해줘',1],['Delete','아니',0],['결제하기','그건 뭐야',0]] as const){
    const d=desk();d.screen=[windowLine,{role:'button',name:label,ref:ref(2)}];
    const element=number((await d.run('hands_look')).elements,label);
    expect((await d.run('hands_act',{app:'메모',element,action:'press'})).state).toBe('ask-person');
    expect(d.did()).toEqual([]);
    const answer=await d.agent.answer('me',said,'yes_1',()=>true);
    expect(answer?.state).toBe(runs?'done':said==='아니'?'declined':undefined);
    expect(d.did().length).toBe(runs);
    expect(await d.agent.answer('me','응','yes_2',()=>true)).toBeUndefined();
    expect(d.did().length).toBe(runs);
  }
});
test('the call\'s AI cannot answer for the person, and an old question expires',async()=>{
  const d=desk();d.screen=[windowLine,{role:'button',name:'삭제',ref:ref(2)}];
  const press=async()=>d.run('hands_act',{app:'메모',element:number((await d.run('hands_look')).elements,'삭제'),action:'press'});
  expect((await press()).state).toBe('ask-person');expect((await press()).state).toBe('ask-person');
  d.later(61_000);
  expect(await d.agent.answer('me','응','late',()=>true)).toBeUndefined();
  expect(d.did()).toEqual([]);
});
test('typing: an empty field or an address is typed into, a written draft is asked about, a password field is never offered',async()=>{
  const d=desk('사파리','com.apple.Safari');
  d.screen=[site('www.apple.com'),windowLine,{role:'textfield',name:'주소 및 검색',value:'apple.com',ref:ref(2)},{role:'textarea',name:'본문',value:'쓰던 글',ref:ref(3)},
    {role:'securefield',name:'비밀번호',secure:true,ref:ref(4)},{role:'textfield',name:'카드번호',value:'1234',ref:ref(5)}];
  const look=await d.run('hands_look',{app:'사파리'});
  expect(look.elements).not.toContain('1234');expect(look.elements).not.toContain('비밀번호');
  expect((await d.run('hands_act',{app:'사파리',element:number(look.elements,'주소 및 검색'),action:'set_text',text:'naver.com'})).state).toBe('done');
  const again=await d.run('hands_look',{app:'사파리'});
  expect((await d.run('hands_act',{app:'사파리',element:number(again.elements,'본문'),action:'set_text',text:'새 글'})).state).toBe('ask-person');
  expect(d.did()).toEqual(['set-value e2 naver.com']);
});
test('Enter looks something up in an address box and asks first where it could send',async()=>{
  const safari=desk('사파리','com.apple.Safari');
  safari.screen=[site('www.apple.com'),windowLine,{role:'textfield',name:'주소 및 검색',focused:true,ref:ref(2)}];
  expect((await safari.run('hands_key',{app:'사파리',key:'enter'})).state).toBe('done');
  const slack=desk('슬랙','com.tinyspeck.slackmacgap');
  slack.screen=[windowLine,{role:'textarea',name:'메시지',value:'안녕',focused:true,ref:ref(2)}];
  expect((await slack.run('hands_key',{app:'슬랙',key:'Enter'})).state).toBe('ask-person');
  expect((await slack.run('hands_key',{app:'슬랙',key:'PageDown',times:3})).state).toBe('done');
  expect(slack.did()).toEqual(['key PageDown','key PageDown','key PageDown']);
  for(const args of [{key:'v',command:true},{key:'i',command:true},{key:'a'},{key:'F5'}])expect((await slack.run('hands_key',{app:'슬랙',...args})).state).toBe('invalid');
});
test('a yes counts for the window and the words that were asked about, and a number for the window it came from',async()=>{
  const slack=desk('슬랙','com.tinyspeck.slackmacgap'),room=(name:string,draft:string)=>[{role:'window',name,ref:ref(1)},{role:'textarea',name:'메시지',value:draft,focused:true,ref:ref(2)}];
  const ask=()=>slack.run('hands_key',{app:'슬랙',key:'Enter'});
  slack.screen=room('#general','안녕');
  expect((await ask()).message).toBe('슬랙 「#general」에 「안녕」을 보낼까요?');
  slack.screen=room('#sales','안녕');
  expect((await slack.agent.answer('me','응','yes_a',()=>true))?.state).toBe('changed');
  await ask();slack.screen=room('#sales','안녕 이건 비밀');
  expect((await slack.agent.answer('me','응','yes_b',()=>true))?.state).toBe('changed');
  expect(slack.did()).toEqual([]);
  await ask();
  expect((await slack.agent.answer('me','응','yes_c',()=>true))?.state).toBe('done');
  expect(slack.did()).toEqual(['key Enter']);
  const note=desk();note.screen=room('메모 A','');
  const look=await note.run('hands_look');
  note.screen=room('메모 B','');
  const typed=await note.run('hands_act',{app:'메모',element:number(look.elements,'메시지'),action:'set_text',text:'새 글'});
  expect(typed).toMatchObject({state:'not-done',window:'메모 B'});expect(note.did()).toEqual([]);
});
test('menus go through the window; quitting runs at once, deleting asks, developer tools stay shut',async()=>{
  const d=desk();d.screen=[windowLine];
  expect((await d.run('hands_menu',{app:'메모',path:'메모 > 메모 종료'})).state).toBe('done');
  expect((await d.run('hands_menu',{app:'메모',path:'파일>메모 삭제'})).state).toBe('ask-person');
  expect((await d.run('hands_menu',{app:'메모',path:'보기>개발자>콘솔'})).state).toBe('invalid');
  expect(d.did()).toEqual(['menu e1 메모>메모 종료']);
});
test('chats, banks and protected apps are never read for the AI',async()=>{
  for(const [name,id] of [['카카오톡','com.kakao.KakaoTalkMac'],['KB스타뱅킹','com.kbstar.mac'],['토스','com.toss.app'],['터미널','com.apple.Terminal']] as const){
    const d=desk(name,id);d.screen=[windowLine];
    if(handsAgentBlocked({name,bundleId:id})===undefined&&id==='com.apple.Terminal')continue;
    expect((await d.run('hands_look',{app:name})).state).toBe('blocked');expect(d.calls).toEqual([]);
  }
  const web=desk('사파리','com.apple.Safari');
  web.screen=[site('obank.kbstar.com'),windowLine,{role:'text',value:'잔액 1,000원'}];
  const look=await web.run('hands_look',{app:'사파리'});
  expect(look.state).toBe('unreadable');expect(JSON.stringify(look)).not.toContain('잔액');
});
test('stops: the person\'s own control, a spoken stop, a lost permission',async()=>{
  const held=desk();held.screen=[windowLine];held.hold();
  expect((await held.run('hands_key',{app:'메모',key:'PageDown'})).state).toBe('cancelled');
  const refused=desk();refused.screen=[windowLine,{role:'button',name:'추가',ref:ref(2)}];
  const element=number((await refused.run('hands_look')).elements,'추가');refused.refuse('person-has-control');
  const answer=await refused.run('hands_act',{app:'메모',element,action:'press'});
  expect(answer.state).toBe('refused');expect(answer.message).toContain('직접 조작 중');
  const gone=desk();gone.screen=[windowLine];
  expect((await gone.run('hands_look',{app:'메모'},()=>false)).state).toBe('cancelled');
  const asked=desk();asked.screen=[windowLine,{role:'button',name:'삭제',ref:ref(2)}];
  await asked.run('hands_act',{app:'메모',element:number((await asked.run('hands_look')).elements,'삭제'),action:'press'});
  expect(asked.agent.stop('me').stopped).toBe(true);
  expect(await asked.agent.answer('me','응','x',()=>true)).toBeUndefined();
});
test('addresses, sound and names are checked before anything runs',async()=>{
  const d=desk();
  expect((await d.run('hands_open_url',{url:'https://www.naver.com',app:'사파리'})).state).toBe('opened');
  for(const url of ['file:///etc/passwd','javascript:alert(1)','https://a:b@x.com','https://x.com/?q='+'a'.repeat(300),'네이버'])expect((await d.run('hands_open_url',{url})).state).toBe('invalid');
  expect((await d.run('hands_volume',{by:-10})).state).toBe('done');
  expect((await d.run('hands_volume',{by:-10,to:3})).state).toBe('invalid');
  expect((await d.run('hands_look',{app:'없는앱'})).state).toBe('app');
  expect((await d.run('hands_look',{what:1})).state).toBe('invalid');
  expect((await d.run('hands_nothing')).state).toBe('invalid');
  expect(d.did()).toEqual(['url https://www.naver.com/ 사파리','volume {"by":-10}']);
});
test('words',()=>{
  const send='메일에서 「보내기」를 누를까요?';
  for(const said of ['응','네','어 해줘','그래.','ok','네 네','확인','보내줘','눌러'])expect([said,personAnswer(said,send)]).toEqual([said,'yes']);
  for(const said of ['아니','아니요','취소해','하지 마','멈춰'])expect([said,personAnswer(said)]).toEqual([said,'no']);
  for(const said of ['','그건 뭐야','응 근데 그 전에 슬랙도 열어줘 그리고','사파리 열어'])expect([said,personAnswer(said)]).toEqual([said,undefined]);
  for(const label of ['보내기','전송','결제','구매하기','Delete','Send','Log out','모두 지우기'])expect([label,needsPerson(label,'none')]).toEqual([label,true]);
  for(const label of ['새로운 메모','검색','뒤로','재생','New Chat','설정','닫기','다음'])expect([label,needsPerson(label,'none')]).toEqual([label,false]);
  expect(new Set(HANDS_AGENT_TOOLS.map(t=>t.name)).size).toBe(HANDS_AGENT_TOOLS.length);
});
test('the AI says what a press does: lasting or unsure asks about a plain button, and saying nothing is refused',async()=>{
  for(const [effect,state] of [['none','done'],['lasting','ask-person'],['unsure','ask-person']] as const){
    const d=desk();d.screen=[windowLine,{role:'button',name:'다음',ref:ref(2)}];
    const element=number((await d.run('hands_look')).elements,'다음');
    expect([effect,(await d.run('hands_act',{app:'메모',element,action:'press',effect})).state]).toEqual([effect,state]);
  }
  const d=desk();d.screen=[windowLine,{role:'button',name:'다음',ref:ref(2)}];
  const element=number((await d.run('hands_look')).elements,'다음');
  expect((await d.agent.run('me','hands_act',{app:'메모',element,action:'press'},'req_x',()=>true)).state).toBe('invalid');
  expect((await d.agent.run('me','hands_key',{app:'메모',key:'Enter'},'req_y',()=>true)).state).toBe('invalid');
  expect(d.did()).toEqual([]);
});

// Real Mac 2026-12-21 (v4894): Chess listed an untitled helper window first; 「quit Chess」 ended in the catch-all
// 「…앱 승인, 열린 창과 제어 상태를 확인해야 합니다.」 and Chess stayed open.
test('a menu command goes through the app\'s own titled window, not an untitled one or a dialog listed first',async()=>{
  const d=desk('Chess','com.apple.Chess');
  d.screen=[{role:'window',ref:ref(1)},{role:'window',name:'New Game',dialog:true,ref:ref(2)},{role:'window',name:'Game 1',ref:ref(3)}];
  expect((await d.run('hands_menu',{app:'Chess',path:'Chess>Quit Chess'})).state).toBe('done');
  expect(d.did()).toEqual(['menu e3 Chess>Quit Chess']);
  // Only an untitled window: it is the one there is.
  const lone=desk('Preview','com.apple.Preview');lone.screen=[{role:'window',ref:ref(1)}];
  expect((await lone.run('hands_menu',{app:'Preview',path:'Preview>Quit Preview'})).state).toBe('done');
  expect(lone.did()).toEqual(['menu e1 Preview>Quit Preview']);
});
test('a step the host could not finish says the host\'s own reason, not a catch-all',async()=>{
  const d=desk();d.screen=[windowLine];
  d.broken=Error('요소 읽기 결과를 확인하지 못했습니다.');
  const result=await d.run('hands_look',{app:'메모'});
  expect(result).toMatchObject({state:'blocked'});
  expect(result.message).toContain('요소 읽기 결과를 확인하지 못했습니다.');
  expect(result.notice).toContain('요소 읽기 결과를 확인하지 못했습니다.');
  // Text that is not the host's own sentence (a system error) still gets the plain advice, never raw.
  d.broken=Error('ECONNRESET socket hang up');
  const raw=await d.run('hands_look',{app:'메모'});
  expect(raw.message).toBe('아젠투지 유즈의 앱 승인, 열린 창과 제어 상태를 확인해야 합니다.');
});
