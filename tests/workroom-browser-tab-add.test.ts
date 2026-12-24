import {expect,test} from 'bun:test';
import {APP_LANGUAGES} from '../src/i18n';
import {BROWSER_TAB_LIMIT} from '../src/workroomBrowserProtocol';
import {browserTabAdd,browserTabAddTip,type BrowserTabAddBlock,type BrowserTabAddInput} from '../src/workroomBrowserTabAdd';
import {workroomBrowserUiCopy} from '../src/workroomBrowserUiCopy';

const base:BrowserTabAddInput={available:true,tabsSupported:true,opened:true,workspace:{owner:'human',connection:'connected'},busy:false,tabs:1,closing:0};
const decide=(change:Partial<BrowserTabAddInput>)=>browserTabAdd({...base,...change});
const REASONS:BrowserTabAddBlock[]=['unavailable','disconnected','ai','busy','full','cleaning','other-task'];

test('a person with an open page and no connection at all (never connected, a failed connect) can add a tab',()=>{
 expect(decide({})).toEqual({kind:'add'});
 expect(decide({workspace:null})).toEqual({kind:'add'});
 expect(decide({workspace:null,available:null})).toEqual({kind:'add'});
});

test('without a connection, pages of another task than a new page would open for are never joined by a new tab',()=>{
 // Its first page would close every tab of that other profile first, the new one included.
 expect(decide({workspace:null,otherProfile:true})).toEqual({kind:'blocked',reason:'other-task'});
 expect(decide({workspace:null,otherProfile:false})).toEqual({kind:'add'});
 // A connection decides the profile itself; before the first page ⌘T still only focuses the address bar.
 expect(decide({otherProfile:true})).toEqual({kind:'add'});
 expect(decide({workspace:null,opened:false,otherProfile:true})).toEqual({kind:'focus-address'});
});

test('before the first page ⌘T only puts the person in the address bar; an unavailable browser says so first',()=>{
 expect(decide({opened:false,workspace:null})).toEqual({kind:'focus-address'});
 expect(decide({opened:false,available:false})).toEqual({kind:'blocked',reason:'unavailable'});
 expect(decide({available:false})).toEqual({kind:'blocked',reason:'unavailable'});
 expect(decide({tabsSupported:false})).toEqual({kind:'blocked',reason:'unavailable'});
});

test('the AI holding the page and a lost connection are different reasons',()=>{
 for(const owner of ['agent','observing','taking'] as const)expect(decide({workspace:{owner,connection:'connected'}})).toEqual({kind:'blocked',reason:'ai'});
 expect(decide({workspace:{owner:'disconnected',connection:'connected'}})).toEqual({kind:'blocked',reason:'disconnected'});
 for(const owner of ['human','agent'] as const)expect(decide({workspace:{owner,connection:'disconnected'}})).toEqual({kind:'blocked',reason:'disconnected'});
});

test('only a native open or close blocks it; the limit counts tabs still closing and names them',()=>{
 expect(decide({busy:true})).toEqual({kind:'blocked',reason:'busy'});
 expect(decide({tabs:BROWSER_TAB_LIMIT-1})).toEqual({kind:'add'});
 expect(decide({tabs:BROWSER_TAB_LIMIT})).toEqual({kind:'blocked',reason:'full'});
 expect(decide({tabs:BROWSER_TAB_LIMIT,closing:1})).toEqual({kind:'blocked',reason:'cleaning'});
 expect(decide({tabs:BROWSER_TAB_LIMIT-1,closing:2})).toEqual({kind:'add'});
});

test('every reason has its own sentence in all 7 languages, and the AI one names 「직접 하기」 and lost connection 「다시 연결」',()=>{
 for(const {id} of APP_LANGUAGES){
  const ui=workroomBrowserUiCopy(id),tips=REASONS.map(reason=>browserTabAddTip(ui.tabs,reason));
  for(const tip of tips)expect(tip.trim().length).toBeGreaterThan(0);
  expect(new Set(tips).size).toBe(REASONS.length);
  expect(browserTabAddTip(ui.tabs,'ai')).toContain(ui.owner.takeOver);
  expect(browserTabAddTip(ui.tabs,'disconnected')).toContain(ui.owner.reconnect);
  expect(browserTabAddTip(ui.tabs,'ai')).not.toBe(ui.tabs.disconnectedTip);
 }
});
