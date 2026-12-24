import {browserControlView} from '../src/workroomBrowserPresentation';
import {AgentOccupancyBadge,agentOccupancyShown} from '../src/AgentOccupancyBadge';
import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {browserCloseDisabled,handleBrowserAddressKey,WorkroomBrowserFrameToolbar,type WorkroomBrowserToolbarProps} from '../src/WorkroomBrowserFrameToolbar';
import {browserTabTitle,TAB_CLOSE_MIN,TAB_MIN,tabStripFit,WorkroomBrowserFrameTabStrip,type WorkroomBrowserTabStripProps} from '../src/WorkroomBrowserFrameTabStrip';

const noop=()=>{};
const toolbar=(extra:Partial<WorkroomBrowserToolbarProps>={})=>renderToStaticMarkup(createElement(WorkroomBrowserFrameToolbar,{
 lang:'ko',url:'https://example.com/',pageUrl:'https://example.com/',onUrlChange:noop,onSubmit:noop,
 disabled:false,readOnly:false,phase:null,
 nav:{supported:true,canBack:true,canForward:true,loading:false,onBack:noop,onForward:noop,onReload:noop,onStop:noop},
 ...extra}));
const tabs=(extra:Partial<WorkroomBrowserTabStripProps>={})=>renderToStaticMarkup(createElement(WorkroomBrowserFrameTabStrip,{
 lang:'ko',source:'owned',tabs:[{key:'first',title:'First',host:'example.com',url:'https://example.com/'}],
 activeKey:'first',controlsId:'browser-page',onSelect:noop,onClose:noop,onAdd:noop,...extra}));
const tag=(html:string,testId:string)=>{
 const match=html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`));
 expect(match).not.toBeNull();
 return match![0];
};

test('navigation respects ownership and an in-flight phase even when the optional nav flag is omitted',()=>{
 for(const extra of [{readOnly:true},{disabled:true},{phase:'connecting' as const}]){
  const html=toolbar(extra);
  for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload'])expect(tag(html,id)).toContain('disabled=""');
  expect(tag(html,'owned-browser-address')).not.toContain('disabled=');
  const dirty=toolbar({...extra,url:'https://example.com/new'});
  if('readOnly' in extra)expect(dirty).not.toContain('data-testid="owned-browser-open"');
  else expect(tag(dirty,'owned-browser-open')).toContain('disabled=""');
 }
 for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload'])expect(tag(toolbar(),id)).not.toContain('disabled=');
 expect(tag(toolbar({readOnly:true}),'owned-browser-address')).toContain('aria-readonly="true"');
});

test('closing cancels a page request even while its address and navigation stay locked',()=>{
 for(const phase of ['navigating','target','loading','connecting'] as const){
  for(const disabled of [false,true])expect(browserCloseDisabled({phase,disabled,readOnly:false,closeDisabled:false})).toBe(false);
  // The production owned caller supplies both phase and disabled=!!phase. Only closing is cancellable.
  const html=toolbar({phase,disabled:true,url:'https://example.com/new'});
  expect(tag(html,'owned-browser-address')).toContain('aria-readonly="true"');
  for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload','owned-browser-open'])expect(tag(html,id)).toContain('disabled=""');
 }
});

test('closing still refuses profile admission, another close, AI ownership and explicit external action locks',()=>{
 for(const phase of ['profile','closing'] as const){
  for(const disabled of [false,true])expect(browserCloseDisabled({phase,disabled,readOnly:false})).toBe(true);
 }
 for(const phase of [null,'navigating','target','loading','connecting'] as const){
  expect(browserCloseDisabled({phase,disabled:false,readOnly:true})).toBe(true);
  expect(browserCloseDisabled({phase,disabled:false,readOnly:false,closeDisabled:true})).toBe(true);
  expect(browserCloseDisabled({phase,disabled:true,readOnly:false,closeDisabled:true})).toBe(true);
 }
 expect(browserCloseDisabled({phase:null,disabled:true,readOnly:false})).toBe(true);
 expect(browserCloseDisabled({phase:null,disabled:false,readOnly:false})).toBe(false);
});

test('a human accepted load keeps the address and Stop usable while other navigation and admission stay locked',()=>{
 const nav={supported:true,canBack:true,canForward:true,loading:true,disabled:true,onBack:noop,onForward:noop,onReload:noop,onStop:noop};
 for(const phase of ['target','loading'] as const){
  const html=toolbar({phase,disabled:true,canReplaceLoad:true,url:'https://example.com/replacement',nav});
  expect(tag(html,'owned-browser-address')).not.toContain('readonly');
  expect(tag(html,'owned-browser-open')).not.toContain('disabled=');
  expect(tag(html,'workroom-browser-stop')).not.toContain('disabled=');
  for(const id of ['workroom-browser-back','workroom-browser-forward'])expect(tag(html,id)).toContain('disabled=""');
  const held=toolbar({phase,disabled:true,canReplaceLoad:true,readOnly:true,nav});
  expect(tag(held,'owned-browser-address')).toContain('aria-readonly="true"');
  expect(tag(held,'workroom-browser-stop')).toContain('disabled=""');
 }
 for(const phase of ['profile','navigating','connecting','closing'] as const){
  const html=toolbar({phase,disabled:true,canReplaceLoad:true,url:'https://example.com/replacement',nav});
  expect(tag(html,'owned-browser-address')).toContain('aria-readonly="true"');
  expect(tag(html,'owned-browser-open')).toContain('disabled=""');
  expect(tag(html,'workroom-browser-stop')).toContain('disabled=""');
 }
 expect(tag(toolbar({phase:'loading',disabled:true,canReplaceLoad:true,nav:{...nav,stopDisabled:true}}),'workroom-browser-stop')).toContain('disabled=""');
});

test('IME Escape stays in the omnibox without cancelling the composition, reverting the edit or moving focus',()=>{
 const calls:string[]=[];
 const event={key:'Escape',nativeEvent:{isComposing:true} as KeyboardEvent,
  preventDefault:()=>calls.push('prevent'),stopPropagation:()=>calls.push('stop'),currentTarget:{blur:()=>{calls.push('blur');}} as HTMLInputElement};
 handleBrowserAddressKey(event,()=>calls.push('revert'));
 expect(calls).toEqual(['stop']);
 // The native dialog cancel guard can still identify the focused field while its IME keeps the default Escape.
 expect(tag(toolbar(),'workroom-browser-omnibox')).toContain('data-workroom-local-escape=');
 calls.length=0;
 handleBrowserAddressKey({...event,nativeEvent:{isComposing:false} as KeyboardEvent},()=>calls.push('revert'));
 expect(calls).toEqual(['stop','prevent','revert','blur']);
 calls.length=0;
 // Ordinary Enter keeps the form's normal submit path; a composing Enter is guarded separately below.
 handleBrowserAddressKey({...event,key:'Enter',nativeEvent:{isComposing:false} as KeyboardEvent},()=>calls.push('revert'));
 expect(calls).toEqual([]);
});

test('IME Enter commits the composition without submitting, including the lifecycle gap and WebKit key code 229',()=>{
 for(const state of [{isComposing:true,keyCode:13,lifecycle:false},{isComposing:false,keyCode:229,lifecycle:false},{isComposing:false,keyCode:13,lifecycle:true}]){
  const calls:string[]=[];
  handleBrowserAddressKey({key:'Enter',keyCode:state.keyCode,nativeEvent:{isComposing:state.isComposing} as KeyboardEvent,
   preventDefault:()=>calls.push('prevent'),stopPropagation:()=>calls.push('stop'),currentTarget:{blur:()=>calls.push('blur')} as unknown as HTMLInputElement},()=>calls.push('revert'),state.lifecycle);
  expect(calls).toEqual(['prevent','stop']);
 }
});

test('the actual omnibox submit reads the latest DOM text and refuses composition, ownership and request locks',async()=>{
 const source=await Bun.file(new URL('../src/WorkroomBrowserFrameToolbar.tsx',import.meta.url)).text();
 const start=source.indexOf('onSubmit={event=>{'),end=source.indexOf('}}>',start);expect(start).toBeGreaterThan(0);expect(end).toBeGreaterThan(start);
 const submitSource='const submit='+source.slice(start+'onSubmit={'.length,end+1)+';return submit;';
 const js=new Bun.Transpiler({loader:'ts'}).transformSync(submitSource);
 for(const locked of [true,false])for(const openDisabled of [true,false])for(const activeComposition of [true,false]){
  const submitted:string[]=[],events:string[]=[],composing={current:activeComposition};
  const submit=new Function('locked','openDisabled','composing','input','url','onSubmit',js)(locked,openDisabled,composing,{current:{value:'네이버 지도',blur:()=>events.push('blur')}},'https://previous.example/',(value:string)=>submitted.push(value)) as (event:{preventDefault:()=>void})=>void;
  submit({preventDefault:()=>events.push('prevent')});
  const allowed=!locked&&!openDisabled&&!activeComposition;
  expect(submitted).toEqual(allowed?['네이버 지도']:[]);expect(events).toEqual(allowed?['prevent','blur']:['prevent']);
 }
});

test('without native navigation the bar keeps its shape: back, forward and reload stay, disabled with a reason',()=>{
 // 2026-12-01: the buttons used to appear only once the native layer reported history, so the bar jumped sideways on the
 // first page. Now they are always there; before that they are disabled and their tooltip says why.
 for(const nav of [{supported:false,canBack:true,canForward:true,loading:false,onBack:noop,onForward:noop,onReload:noop,onStop:noop},undefined]){
  // Before the first page: all three are off and say 「open a page first」.
  const html=toolbar({nav,pageUrl:null,url:''});
  for(const id of ['workroom-browser-back','workroom-browser-forward','workroom-browser-reload']){
   const button=tag(html,id);
   expect(button).toContain('disabled=""');
   expect(button).toContain('title="페이지를 연 뒤 쓸 수 있습니다"');
  }
  expect(html).not.toContain('data-testid="workroom-browser-stop"');
  // A page is open but the native layer reports no history (the installed v1263 host): back and forward name the
  // browser version, never 「open a page first」, and reload still works by reopening the address.
  const open=toolbar({nav});
  for(const id of ['workroom-browser-back','workroom-browser-forward']){
   expect(tag(open,id)).toContain('disabled=""');
   expect(tag(open,id)).toContain('title="이 브라우저 버전에서는 뒤로·앞으로를 쓸 수 없습니다"');
  }
  expect(tag(open,'workroom-browser-reload')).not.toContain('disabled=');
  // Someone else holds the page: reload is locked like the rest.
  expect(tag(toolbar({nav,readOnly:true}),'workroom-browser-reload')).toContain('disabled=""');
 }
 const html=toolbar({nav:{supported:false,canBack:false,canForward:false,loading:false,onBack:noop,onForward:noop,onReload:noop,onStop:noop}});
 expect(html).not.toContain('data-testid="owned-browser-open"');
 expect(tag(toolbar({url:'https://example.com/new'}),'owned-browser-open')).not.toContain('disabled=');
 expect(toolbar({url:'https://example.com/new',readOnly:true})).not.toContain('data-testid="owned-browser-open"');
});

test('unknown progress never reports a percentage and known progress stays within 0–100',()=>{
 for(const value of [null,NaN,Infinity]){
  const html=toolbar({progress:{active:true,value}});
  expect(html).toContain('role="progressbar"');
  expect(html).not.toContain('aria-valuenow');
 }
 expect(toolbar({progress:{active:true,value:2}})).toContain('aria-valuenow="100"');
 expect(toolbar({progress:{active:true,value:-1}})).toContain('aria-valuenow="0"');
 expect(toolbar({progress:{active:true,value:.42}})).toContain('aria-valuenow="42"');
});

test('all tab actions are disabled together while the AI holds the page',()=>{
 const html=tabs({source:'chrome',disabled:true});
 for(const id of ['workroom-browser-tab-show','workroom-browser-tab-release','workroom-browser-add-tab'])expect(tag(html,id)).toContain('disabled=""');
 expect(tag(html,'workroom-browser-tab-show')).toContain('title="First');
 expect(tag(html,'workroom-browser-tab-show')).toContain('직접 하기를 누르면 바꿀 수 있습니다');
 expect(tag(html,'workroom-browser-add-tab')).toContain('직접 하기를 누르면 바꿀 수 있습니다');
});

test('a blocked built-in + always says why, in its tooltip and to a screen reader; an enabled + says nothing extra',()=>{
 const open=tag(tabs(),'owned-browser-new-tab');
 expect(open).not.toContain('disabled=');expect(open).not.toContain('aria-describedby');expect(open).not.toContain('data-reason');
 const ai='AI가 사용 중입니다. 「직접 하기」를 누르면 탭을 추가할 수 있습니다.',lost='브라우저 연결이 끊겼습니다. 「다시 연결」을 누르면 탭을 쓸 수 있습니다.';
 for(const [extra,reason] of [[{addDisabled:true,addDisabledReason:ai},ai],[{disabled:true,disabledReason:lost,addDisabledReason:lost},lost],[{disabled:true,disabledReason:lost},lost]] as const){
  const html=tabs(extra),plus=tag(html,'owned-browser-new-tab'),described=plus.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(plus).toContain('disabled=""');expect(plus).toContain(`title="${reason}"`);expect(plus).toContain(`data-reason="${reason}"`);
  expect(described).toBeTruthy();expect(html).toContain(`id="${described}" class="wb-sr-only">${reason}</span>`);
 }
 // A lost connection is never told as 「AI is using it」.
 expect(tag(tabs({disabled:true,disabledReason:lost}),'owned-browser-tab')).not.toContain('AI');
 const full=Array.from({length:16},(_,i)=>({key:String(i),title:`Page ${i}`,host:'example.com'}));
 expect(tag(tabs({tabs:full,activeKey:'0'}),'owned-browser-new-tab')).toContain('data-reason="한 작업에는 탭을 16개까지 둘 수 있습니다."');
});

test('one built-in tab stays open, but the last Chrome tab can still leave the task',()=>{
 expect(tabs()).not.toContain('data-testid="owned-browser-tab-close"');
 const chrome=tabs({source:'chrome'});
 expect(tag(chrome,'workroom-browser-tab-release')).toContain('aria-label="작업에서 빼기: First"');
 expect(tag(chrome,'workroom-browser-tab-release')).toContain('Chrome 탭은 그대로 열려 있습니다');
 expect(chrome).toContain('aria-controls="browser-page"');
});

test('the sixteen-tab limit disables only addition and an unknown active tab keeps one keyboard entry',()=>{
 const list=Array.from({length:16},(_,i)=>({key:String(i),title:`Page ${i}`,host:'example.com'}));
 const html=tabs({tabs:list,activeKey:'missing'});
 expect(tag(html,'owned-browser-new-tab')).toContain('disabled=""');
 expect((html.match(/tabindex="0"/g)??[]).length).toBe(1);
 expect(html).toContain('role="tablist"');
});

test('the bar never names the owner a second time: no pill, only an unlabeled edge in the control bar tone',()=>{
 for(const owner of ['human','agent','observing','taking','disconnected'] as const)for(const connection of ['connected','disconnected'] as const){
  const html=toolbar({ownerPill:{owner,connection,label:owner==='human'?'내가 사용 중':'AI가 사용 중'}});
  expect(html).not.toContain('workroom-browser-owner-pill');
  expect(html).not.toContain('내가 사용 중');
  expect(html).not.toContain('AI가 사용 중');
  // The edge is browserControlView's own decision, so the two never disagree (a lost connection is danger whoever held it).
  const tone=browserControlView({owner,source:'owned',connection,lang:'ko'}).tone;
  expect(tag(html,'workroom-browser-bar')).toContain(`data-tone="${tone}"`);
  if(connection==='disconnected')expect(tone).toBe('danger');
 }
 // A person-needed tone given by the caller wins, as the control bar's message tone does.
 expect(tag(toolbar({ownerPill:{owner:'agent',label:'x',tone:'warn'}}),'workroom-browser-bar')).toContain('data-tone="warn"');
 expect(tag(toolbar(),'workroom-browser-bar')).not.toContain('data-tone');
 // Where no control bar is under the page (helpdesk assist), `ownerLabel` keeps the words in the bar, in the same tone.
 const labeled=toolbar({ownerLabel:true,ownerPill:{owner:'human',connection:'disconnected',label:'브라우저 연결이 끊겼습니다'}});
 expect(tag(labeled,'workroom-browser-owner-pill')).toContain('data-tone="danger"');
 expect(labeled).toContain('브라우저 연결이 끊겼습니다');
});

test('tabs shrink to TAB_MIN like Chrome, then fold into ›N while the tab on screen stays visible',()=>{
 const list=Array.from({length:8},(_,i)=>({key:`t${i}`}));
 // Unmeasured (server render, first paint): everything shows.
 expect(tabStripFit(list,'t0',0,true)).toEqual({shown:list,hidden:[]});
 // Wide enough for all eight at the minimum width.
 const all=12+30+8*(TAB_MIN+2);
 expect(tabStripFit(list,'t0',all,true).hidden).toEqual([]);
 // One pixel short: the ›N button takes its room and the rest are folded, none lost.
 const tight=tabStripFit(list,'t0',all-3,true);
 expect(tight.hidden.length).toBeGreaterThan(0);
 expect([...tight.shown,...tight.hidden].map(x=>x.key).sort()).toEqual(list.map(x=>x.key).sort());
 // A folded active tab takes the last visible place.
 const narrow=tabStripFit(list,'t6',300,true);
 expect(narrow.shown.at(-1)?.key).toBe('t6');
 expect(narrow.hidden.some(x=>x.key==='t6')).toBe(false);
 expect(narrow.shown.length+narrow.hidden.length).toBe(8);
 // Never zero tabs on screen.
 expect(tabStripFit(list,'t3',40,true).shown.map(x=>x.key)).toEqual(['t3']);
});

test('an AI-opened tab is tinted with a bot glyph instead of a trailing 「AI」 chip',()=>{
 const html=tabs({tabs:[{key:'main',title:'Mine',host:'example.com'},{key:'ai1',title:'Docs',host:'docs.example.com',agentTab:true}],activeKey:'main'});
 expect(html).not.toContain('wb-tab-agent');
 expect(html).toContain('lucide-bot');
 expect(tag(html.slice(html.indexOf('data-tab-key="ai1"')-200),'owned-browser-tab-item')).toContain('data-agent-tab=""');
 expect(html).toContain('AI가 연 탭');
});

test('while the AI holds the page the compact badge takes the locked + place, so the strip folds no extra tab',()=>{
 const list=Array.from({length:6},(_,i)=>({key:`t${i}`,title:`Page ${i}`,host:'example.com'}));
 const workspace={connection:'connected',owner:'agent',page:{id:'p',url:'https://example.com/',title:'x'}} as never;
 expect(agentOccupancyShown(workspace)).toBe(true);
 expect(agentOccupancyShown({...(workspace as object),owner:'human'} as never)).toBe(false);
 const html=tabs({tabs:list,activeKey:'t0',onAdd:noop,disabled:true,trailing:createElement(AgentOccupancyBadge,{workspace,compact:true})});
 expect(html).not.toContain('owned-browser-new-tab');
 const badge=html.slice(html.indexOf('class="agent-occupancy-row"'));
 expect(badge).toContain('aria-label="AgentsToZ AI 사용 중"');
 expect(badge).toContain('data-compact=""');
 expect(html).not.toContain('아젠투지');
 // Without the badge the locked + is back, with its reason.
 expect(tabs({tabs:list,activeKey:'t0',onAdd:noop,disabled:true})).toContain('owned-browser-new-tab');
});

test('the helpdesk assist browser has no control bar under it, so it keeps the owner words in the bar',async()=>{
 const source=await Bun.file(new URL('../src/HelpdeskBrowserAssist.tsx',import.meta.url)).text();
 expect(source).toMatch(/<OwnedWorkroomBrowser[^>]*\bownerLabel\b/);
 expect(source).not.toContain('WorkroomBrowserFrameControl');
 const owned=await Bun.file(new URL('../src/OwnedWorkroomBrowser.tsx',import.meta.url)).text();
 expect(owned).toContain('ownerLabel={ownerLabel}');
 expect(owned).toContain('connection:workspace.connection');
});

test('a fresh tab is 「새 탭」, never 「about:blank」: an empty or blank title falls back to the host, then to 「새 탭」 (Q3)',()=>{
 expect(browserTabTitle('about:blank')).toBe('');expect(browserTabTitle(' About:Blank ')).toBe('');
 expect(browserTabTitle('   ')).toBe('');expect(browserTabTitle(null)).toBe('');expect(browserTabTitle(undefined)).toBe('');
 expect(browserTabTitle(' Example Domain ')).toBe('Example Domain');
 // A page that is really called that is not renamed.
 expect(browserTabTitle('about:blank 설명서')).toBe('about:blank 설명서');
 for(const source of ['owned','chrome'] as const){
  const html=tabs({source,tabs:[{key:'a',title:'about:blank',host:'',url:'about:blank'},{key:'b',title:'Docs',host:'docs.example.com',url:'https://docs.example.com/'}],activeKey:'a'});
  const first=tag(html,source==='chrome'?'workroom-browser-tab-show':'owned-browser-tab');
  expect(first).toContain('title="새 탭');
  // Neither the name nor the tooltip reads 「about:blank」.
  expect(html).not.toContain('about:blank');
  expect(html).toContain('<span class="wb-tab-title">새 탭</span>');
 }
});

test('a hidden × takes no room, and a narrow tab shows × only when it is the tab on screen (Q7)',()=>{
 const css=readFileSync(new URL('../src/WorkroomBrowserFrameBar.css',import.meta.url),'utf8');
 const rule=(selector:string)=>css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\{([^}]*)\\}'))?.[1]??'';
 // The × is laid over the tab's end, out of the flow: a resting tab gives its whole width to the title.
 expect(rule('.wb-tab-close')).toContain('position:absolute');
 expect(rule('.wb-tab-close')).not.toMatch(/(^|;)flex:none/);
 expect(rule('.wb-tab-main')).toContain('padding:0 4px 0 8px');
 // Room is made only where the × shows: the tab on screen, a hovered or a focused one.
 expect(css).toContain('.wb-tab[data-closable]:is(:hover,[data-active],:focus-within) .wb-tab-main{padding-right:27px}');
 // Each tab is a size container; under TAB_CLOSE_MIN only the active tab keeps its ×.
 expect(rule('.wb-tab')).toContain('container:wb-tab/inline-size');
 expect(css).toContain(`@container wb-tab (max-width:${TAB_CLOSE_MIN-0.02}px){`);
 expect(css).toMatch(/@container wb-tab \([^)]*\)\{\s*\.wb-tab:not\(\[data-active\]\) \.wb-tab-close\{display:none\}/);
 expect(TAB_CLOSE_MIN).toBeGreaterThan(TAB_MIN);
 // Only a tab whose × can close it reserves room; a held strip (the AI's) reserves none.
 const open=tabs({tabs:[{key:'a',title:'A',host:'a.example',url:'https://a.example/'},{key:'b',title:'B',host:'b.example',url:'https://b.example/'}],activeKey:'a'});
 expect(open.match(/data-closable=""/g)?.length).toBe(2);
 const held=tabs({tabs:[{key:'a',title:'A',host:'a.example',url:'https://a.example/'},{key:'b',title:'B',host:'b.example',url:'https://b.example/'}],activeKey:'a',disabled:true});
 expect(held).not.toContain('data-closable');
 // No × at all for a single built-in tab: nothing reserves room for it either.
 expect(tabs({tabs:[{key:'a',title:'A',host:'a.example',url:'https://a.example/'}],activeKey:'a'})).not.toContain('data-closable');
});
