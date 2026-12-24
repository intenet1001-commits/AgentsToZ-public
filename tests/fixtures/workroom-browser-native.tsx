import React,{useEffect,useRef} from 'react';import{createRoot}from'react-dom/client';import{invoke}from'@tauri-apps/api/core';
import{getCurrentWindow,LogicalSize}from'@tauri-apps/api/window';
import{AiTerminalPanel}from'../../src/AiTerminalPanel';import{BrowserHubPanel}from'../../src/BrowserHubPanel';import{BROWSER_HUB_SESSION}from'../../src/browserHub';import'../../src/index.css';import'../../src/workspaceDesign.css';
// This fixture mirrors the directory's fieldset wrapper as well as its dialog.
// Load its actual sizing rules, rather than a test-only terminal height.
import'../../src/WorkroomSessionDirectory.css';
import{readAppLanguage}from'../../src/i18n';import{workroomBrowserUiCopy}from'../../src/workroomBrowserUiCopy';import{workroomBrowserPageErrorCopy}from'../../src/workroomBrowserErrorCopy';
import {exerciseNativeToolSetup,exerciseNativeToolSetupWindow} from './helpdesk/tool-setup-native';
if(location.search==='?helpdesk-tool-setup=1'){
 await exerciseNativeToolSetupWindow().catch(error=>invoke('qa_log',{line:String(error)}));
}else{
const ctx=await invoke<{session:{id:string;targetId:string};sibling:{id:string;targetId:string};fixtureUrl:string;refusedUrl:string;restoreOnly?:boolean;mode?:'main'|'cold'|'slow'|'lost'|'personal'|'perf'|'bench'|'signin'|'receipt-archive'|'toggle';perfTabs?:number;perfAgentTabs?:number;restoreDelayMs?:number;restoreProfileKey?:string}>('qa_context');
// One animation frame, or false when WKWebView withholds them: an occluded or hidden window suspends them.
const nextFrame=(ms:number)=>new Promise<boolean>(resolve=>{const timer=setTimeout(()=>resolve(false),ms);requestAnimationFrame(()=>{clearTimeout(timer);resolve(true);});});
// Waits for animation frames, asking the host to raise its window (qa_raise) whenever they stall, within one budget.
// A raise floats the window above every other one; once frames return it is lowered to a normal window (qa_lower).
const lower=()=>invoke('qa_lower').catch(()=>{});
const frames=async(count:number,stage:string,budgetMs=5000)=>{
 const deadline=Date.now()+budgetMs;let seen=0,raised:unknown=null;
 while(seen<count){const left=deadline-Date.now();
  if(left<=0)throw Error(`Native QA viewport animation frames were suspended: ${JSON.stringify({stage,visibilityState:document.visibilityState,hasFocus:document.hasFocus(),raised})}`);
  if(await nextFrame(Math.min(1000,left)))seen++;else raised=await invoke('qa_raise').catch(String);}
 if(raised!==null)await lower();
};
// Layout has settled when the same geometry repeats over three consecutive animation frames; no fixed sleep stands in.
const settle=async(label:string,signature:()=>string,budgetMs=5000)=>{
 const deadline=Date.now()+budgetMs;let previous=signature(),repeats=0;
 while(repeats<2){
  if(Date.now()>=deadline)throw Error(`${label}: layout did not settle within ${budgetMs}ms: ${JSON.stringify({last:previous,visibilityState:document.visibilityState,hasFocus:document.hasFocus()})}`);
  await frames(1,label,Math.max(1,deadline-Date.now()));const now=signature();repeats=now===previous?repeats+1:0;previous=now;
 }
};
// A small physical display exercises the same CSS baseline as the original large-screen native QA.
// Measure each bounded correction instead of assuming a titlebar size or fractional native size rounding.
try{
 const baselineWindow=getCurrentWindow(),scale=await baselineWindow.scaleFactor();
 for(let attempt=0;attempt<3&&(innerWidth!==800||innerHeight!==814);attempt++){
  const physical=await baselineWindow.innerSize(),logical=physical.toLogical(scale),measured={width:innerWidth,height:innerHeight},logicalPerCssPixel=logical.width/measured.width;
  if(!Number.isFinite(logicalPerCssPixel)||logicalPerCssPixel<=0)throw Error('Invalid measured native QA viewport scale');
  await baselineWindow.setSize(new LogicalSize(logical.width+(800-measured.width)*logicalPerCssPixel,logical.height+(814-measured.height)*logicalPerCssPixel));
  await frames(2,'qa-viewport-calibration');
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 if(innerWidth!==800||innerHeight!==814)throw Error(`Native QA could not establish its 800x814 CSS baseline: ${JSON.stringify({after:{width:innerWidth,height:innerHeight},physical:await baselineWindow.innerSize(),scale})}`);
 // The host floats the window from launch for this calibration; with frames flowing it stays in front as a normal window.
 await frames(1,'qa-viewport-calibration');await lower();
}catch(error){await invoke('qa_finish',{report:{passed:false,checks:[],error:String(error),stage:'qa-viewport-calibration'}});throw error;}
localStorage.setItem('portmanager-workroom-font-size','16');
function InstalledWorkroom(){const dialog=useRef<HTMLDialogElement>(null);useEffect(()=>{dialog.current?.showModal();},[]);return <dialog ref={dialog} className="workroom-session-dialog" aria-label="설치 앱 대화 창"><header className="workroom-session-dialog-header">실제 설치 창의 브라우저 검증</header><div className="workroom-session-dialog-content"><fieldset className="session-directory-view-controls"><AiTerminalPanel popout projects={[{targetId:ctx.session.targetId,label:'임시 실제 PTY 워크룸'}]} entry={{nonce:1,targetId:ctx.session.targetId,sessionId:ctx.session.id}} sessionScope="native-browser-qa"/></fieldset></div></dialog>;}
const workroomRoot=createRoot(document.getElementById('root')!);if(ctx.mode!=='personal')workroomRoot.render(<InstalledWorkroom/>);
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const wait=async<T,>(fn:()=>T):Promise<NonNullable<T>>=>{for(let i=0;i<300;i++){const r=fn();if(r)return r as NonNullable<T>;await delay(100);}throw Error('Native Workroom QA wait timed out.');};
const visible=(el:HTMLElement|null):el is HTMLElement=>!!el&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=='hidden';
/** K0 hooks survive toolbar copy/layout changes. K1 may move Close into the overflow menu. */
const button=async(testId:string,root:ParentNode=document)=>{
 let openedMenu=false;
 const el=await wait(()=>{
  const target=root.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  if(visible(target)&&!target.disabled)return target;
  if(testId==='owned-browser-close'&&!visible(target)&&!openedMenu){
   const menu=root.querySelector<HTMLButtonElement>('[data-testid="workroom-browser-menu"]');
   if(visible(menu)&&!menu.disabled){openedMenu=true;menu.click();}
  }
  return null;
 });
 el.click();await delay(100);
 if(testId==='owned-browser-close'){
  const confirm=root.querySelector<HTMLButtonElement>('[data-testid="workroom-browser-close-confirm"],[data-testid="workroom-browser-close-all-confirm"]');
  if(visible(confirm)){const ready=await wait(()=>!confirm.disabled&&visible(confirm)?confirm:null);ready.click();await delay(100);}
 }
};
const linkedProfileKey='chrome-linked-1';
const activeHubSession=()=>document.querySelector<HTMLElement>('[data-testid="browser-hub-panel"]')?.dataset.space??BROWSER_HUB_SESSION;
const liveHubTabs=async(sessionId=activeHubSession())=>{
 const result=await invoke<{tabs:{closed:boolean;visible:boolean;profileKey:string;url:string;targetId:string;tab:string}[]}>('workroom_browser_native',{sessionId,operation:'tabs'});
 return result.tabs.filter(tab=>!tab.closed);
};
async function openHubAddress(root:HTMLElement,url:string){
 const address=await wait(()=>root.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(address,url);
 address.dispatchEvent(new Event('input',{bubbles:true}));
 await button('owned-browser-open',root);
 for(let n=0;n<100&&!(await liveHubTabs()).some(tab=>tab.targetId&&tab.url===url);n++)await delay(100);
 if(!(await liveHubTabs()).some(tab=>tab.targetId&&tab.url===url))throw Error('Linked CEF profile did not open the fixture address');
}
// The hub's settings are a sheet opened from its fixed toolbar (2026-11-27), not a <details> to set open.
async function hubSettings(root:ParentNode,open:boolean){
 const toggle=await wait(()=>root.querySelector<HTMLButtonElement>('[data-testid="browser-hub-settings-toggle"]'));
 if((toggle.getAttribute('aria-expanded')==='true')!==open)toggle.click();
 await wait(()=>(toggle.getAttribute('aria-expanded')==='true')===open);
}
async function openLinkedHub(root:HTMLElement,url:string){
 await hubSettings(root,true);
 await button('browser-hub-picker-toggle',root);
 await button('browser-hub-picker-open',root);
 await wait(()=>activeHubSession().includes('--'+linkedProfileKey+'--'));
 await openHubAddress(root,url);
}
const pageUrl=()=>document.querySelector('aside[data-testid="workroom-browser-panel"][data-page-url]')?.getAttribute('data-page-url')??'';
const ask=async(path:string,body:unknown)=>{const r=await invoke<{status:number;body:any}>('agent_runtime_request',{path,method:'POST',body});if(r.status!==200||r.body.success===false)throw Error(r.body.error);return r.body;};
type BrowserAccess={workspaceId:string;grant:string;epoch:number};
type QaBrowserState={connected:boolean;resume:number;grant:number;access?:BrowserAccess|null};
const browserState=async(access=false):Promise<QaBrowserState>=>ask('/qa-human',{operation:access?'browser-access':'browser-state',sessionId:ctx.session.id});
// QA-only module locals. Neither these values nor the host's observed response are put on window, DOM or storage.
const privateGrants=new Set<string>();
const redact=(value:unknown)=>String(value).replace(/\b[a-f0-9]{64}\b/gi,'[redacted browser grant]');
const assertPrivateAccess=()=>{
 const text=[document.documentElement.outerHTML,...[...document.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('input,textarea')].map(e=>e.value),...[localStorage,sessionStorage].flatMap(store=>Object.keys(store).map(key=>store.getItem(key)??''))].join('\n');
 if([...privateGrants].some(grant=>text.includes(grant)))throw Error('Browser access leaked into visible markup, form values or persistent storage');
 if([...document.querySelectorAll<HTMLTextAreaElement>('textarea')].some(e=>/workspaceId=|grant=|agentstoz_use_workroom_browser/.test(e.value)))throw Error('A machine access block replaced the person\'s composer draft');
};
const handoff=async():Promise<BrowserAccess>=>{
 const before=await browserState();await button('workroom-browser-handoff');
 await wait(()=>{const chip=document.querySelector<HTMLElement>('[data-testid=workroom-browser-handoff-chip][data-state=ready]');return visible(chip)?chip:null;});
 const after=await browserState(true),access=after.access;
 if(after.resume!==before.resume+1||after.grant!==before.grant+1||!access||!access.workspaceId||!/^[a-f0-9]{64}$/.test(access.grant)||!Number.isInteger(access.epoch))throw Error('One UI handoff did not issue exactly one resume and one actual grant response');
 privateGrants.add(access.grant);assertPrivateAccess();return access;
};
/** A closed browser keeps its start slot. Prove actual native cleanup and broker detach instead of DOM removal. */
const closedToStart=async()=>{
 for(let i=0;i<300;i++){
  const native=await invoke<{tabs?:{closed:boolean}[]}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'tabs'}),state=await browserState();
  if(Array.isArray(native.tabs)&&native.tabs.length>0&&native.tabs.every(tab=>tab.closed)&&!state.connected&&!pageUrl()&&visible(document.querySelector<HTMLElement>('[data-testid=workroom-browser-empty]'))&&visible(document.querySelector<HTMLElement>('[data-testid=workroom-browser-recoveries]'))){assertPrivateAccess();return;}
  await delay(100);
 }
 throw Error('Closing did not end every native tab, detach its workspace and return to the saved-task start card');
};
const checks:string[]=[];
// Snapshot while the app is still alive. Runner totals can also include normal renderer teardown after qa_finish.
let topLevelNavigation:{idleMs:number;inspectorDetached:number;rendererGone:number;targetClosed:number;otherInspectorDetached:number;cdpClosed:number}|undefined;
// Geometry only: no text, form values, workspace access or storage belongs in a layout failure report or probe.
const nodeName=(e:Element)=>`${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}`;
// The native page cannot scroll with the Workroom: each part must lie inside the viewport and the padding box of every
// ancestor that clips or scrolls it (the panel's overflow:auto, the dialog's overflow:hidden, ...).
const clipBoxes=(node:Element)=>{const boxes=[{name:'viewport',top:0,left:0,bottom:innerHeight,right:innerWidth}];
 for(let e=node.parentElement;e;e=e.parentElement){const s=getComputedStyle(e);if(s.display==='contents'||(s.overflowX==='visible'&&s.overflowY==='visible'))continue;const b=e.getBoundingClientRect(),top=b.top+e.clientTop,left=b.left+e.clientLeft;boxes.push({name:nodeName(e),top,left,bottom:top+e.clientHeight,right:left+e.clientWidth});}
 return boxes;};
const trustedParts={frame:'[data-testid=workroom-browser-frame]',panel:'[data-testid=workroom-browser-panel]',slot:'[data-testid=owned-browser-slot]',heightHandle:'[data-testid=workroom-browser-height-divider]'};
const clippedParts=()=>{const out:string[]=[];
 for(const [part,selector] of Object.entries(trustedParts)){const node=document.querySelector(selector);if(!node){out.push(`${part} missing`);continue;}const r=node.getBoundingClientRect();
  for(const c of clipBoxes(node))if(r.top<c.top-.5||r.left<c.left-.5||r.bottom>c.bottom+.5||r.right>c.right+.5)out.push(`${part} ${JSON.stringify([r.left,r.top,r.right,r.bottom])} outside ${c.name} ${JSON.stringify([c.left,c.top,c.right,c.bottom])}`);}
 return out;};
const ancestorChain=()=>{const out:Array<Record<string,unknown>>=[];for(let e=document.querySelector(trustedParts.frame);e&&e!==document.body;e=e.parentElement){const r=e.getBoundingClientRect();out.push({node:nodeName(e),top:r.top,bottom:r.bottom,scrollTop:e.scrollTop,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,overflow:getComputedStyle(e).overflow});}return out;};
const childBoxes=(selector:string)=>[...(document.querySelector(selector)?.children??[])].map(e=>{const r=e.getBoundingClientRect();return {node:nodeName(e),top:r.top,height:r.height};});
const layoutSignature=()=>JSON.stringify([innerWidth,innerHeight,...Object.values(trustedParts).map(selector=>{const r=document.querySelector(selector)?.getBoundingClientRect();return r?[r.x,r.y,r.width,r.height].map(n=>Math.round(n*2)/2):null;}),...ancestorChain().map(a=>a.scrollTop)]);
// One bounded geometry line per stage through qa_log; the runner copies them into report.json on success and failure.
const probe=(stage:string)=>invoke('qa_log',{line:JSON.stringify({stage,viewport:[innerWidth,innerHeight],
 parts:Object.fromEntries(Object.entries(trustedParts).map(([part,selector])=>{const r=document.querySelector(selector)?.getBoundingClientRect();return [part,r?[r.x,r.y,r.width,r.height]:null];})),
 ranges:['workroom-browser-divider','workroom-browser-height-divider'].map(id=>{const e=document.querySelector(`[data-testid=${id}]`);return e?['aria-valuemin','aria-valuenow','aria-valuemax','aria-disabled'].map(a=>e.getAttribute(a)):null;}),
 outside:clippedParts(),ancestors:ancestorChain(),body:childBoxes('.ai-terminal-body'),visibilityState:document.visibilityState,hasFocus:document.hasFocus()})}).catch(()=>{});
const layoutDiagnostics=()=>{
 const number=(value:string)=>parseFloat(value)||0;
 const inspect=(e:Element|null)=>{if(!e)return null;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {rect:{x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right},clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,style:Object.fromEntries(['display','height','minHeight','maxHeight','width','padding','paddingTop','paddingBottom','margin','marginTop','marginBottom','gap','rowGap','columnGap','borderTopWidth','borderBottomWidth','boxSizing','flex','flexBasis','flexGrow','flexShrink','gridTemplateRows','overflow'].map(key=>[key,s[key as keyof CSSStyleDeclaration]]))};};
 const selectors={frame:'[data-testid=workroom-browser-frame]',panes:'.workroom-browser-panes',column:'.workroom-browser-column',panel:'[data-testid=workroom-browser-panel]',stage:'[data-testid=workroom-browser-stage]',slot:'[data-testid=owned-browser-slot]',heightHandle:'[data-testid=workroom-browser-height-divider]'};
 const frame=document.querySelector(selectors.frame),parent=frame?.parentElement;let parentAvailable=null;
 if(parent){const style=getComputedStyle(parent),visible=[...parent.children].filter(e=>getComputedStyle(e).display!=='none'),siblings=visible.filter(e=>e!==frame),padding=number(style.paddingTop)+number(style.paddingBottom),occupied=siblings.reduce((sum,e)=>{const s=getComputedStyle(e);return sum+e.getBoundingClientRect().height+number(s.marginTop)+number(s.marginBottom);},0),gaps=number(style.rowGap)*Math.max(0,visible.length-1);parentAvailable={clientHeight:parent.clientHeight,padding,occupiedBySiblings:occupied,gaps,availableForFrame:parent.clientHeight-padding-occupied-gaps,parent:inspect(parent),siblings:siblings.map(e=>({tag:e.tagName,className:String(e.className),...inspect(e)}))};}
 const column=document.querySelector(selectors.column),panel=document.querySelector(selectors.panel),handle=document.querySelector(selectors.heightHandle),columnStyle=column&&getComputedStyle(column),handleStyle=handle&&getComputedStyle(handle),panelRect=panel?.getBoundingClientRect(),slotRect=document.querySelector(selectors.slot)?.getBoundingClientRect();
 const columnAvailable=column&&columnStyle&&handle&&handleStyle?{contentHeight:column.clientHeight-number(columnStyle.paddingTop)-number(columnStyle.paddingBottom),handleOuterHeight:handle.getBoundingClientRect().height+number(handleStyle.marginTop)+number(handleStyle.marginBottom),gap:number(columnStyle.rowGap),availablePanelHeight:column.clientHeight-number(columnStyle.paddingTop)-number(columnStyle.paddingBottom)-handle.getBoundingClientRect().height-number(handleStyle.marginTop)-number(handleStyle.marginBottom)-number(columnStyle.rowGap),panelHeightFor200pxPage:panelRect&&slotRect?panelRect.height+200-slotRect.height:null}:null;
 return {nodes:Object.fromEntries(Object.entries(selectors).map(([name,selector])=>[name,inspect(document.querySelector(selector))])),frameParent:parentAvailable,columnAvailable,frameChildren:frame?[...frame.children].map(e=>({tag:e.tagName,className:String(e.className),...inspect(e)})):[],
  outside:clippedParts(),ancestors:ancestorChain(),bodyChildren:childBoxes('.ai-terminal-body'),panelChildren:childBoxes('.ai-terminal-panel')};
};
async function exercisePersonalHub(){
 // Real native personal hub: the production request bridge must open a second same-profile tab without
 // replacing the first. The server and profile are disposable; this never reads the person's browser data.
 const hubHost=document.createElement('div');hubHost.style.cssText='position:fixed;inset:0;display:flex;flex-direction:column;background:#fff;z-index:10000';document.body.append(hubHost);
 const hubRoot=createRoot(hubHost);let starts=0;
 hubRoot.render(<BrowserHubPanel visible projects={[]} ports={[]} startWorkroom={async()=>{starts++;throw Error('unexpected Workroom start')}} openWorkroom={()=>{}}/>);
 await wait(()=>hubHost.querySelector('[data-testid="browser-hub-panel"]'));
 const requestHub=(url:string)=>invoke('browser_open_request',{target:'main',sessionId:activeHubSession(),url});
 const readProfileState=async(pageId:string)=>JSON.parse((await ask('/qa-human',{operation:'state',sessionId:activeHubSession(),pageId})).value);
 const until=async(predicate:()=>Promise<boolean>,failure:string)=>{
  for(let n=0;n<100;n++){if(await predicate())return;await delay(100);}
  throw Error(failure);
 };
 const hasPreview=async(sessionId:string)=>{
  const result=await ask('/api/agent-runtime/workroom-browser',{operation:'spaces'});
  return !!result.spaces?.find((entry:{sessionId:string;preview?:unknown})=>entry.sessionId===sessionId)?.preview;
 };
 await openLinkedHub(hubHost,ctx.fixtureUrl);
 const original=activeHubSession();
 const hubFirstStatus=await invoke<any>('workroom_browser_native',{sessionId:original,operation:'tabs'});
 const firstTab=hubFirstStatus.tabs.find((tab:any)=>!tab.closed);if(!firstTab||firstTab.url!==ctx.fixtureUrl)throw Error('Personal browser did not open the first fixture page');
 // The person hands off this connected CEF page from its main control bar with Assist folded.
 await button('browser-hub-assist-toggle',hubHost);
 const task=await wait(()=>hubHost.querySelector<HTMLTextAreaElement>('[data-testid="browser-hub-task"]'));
 const draft='Keep this local draft';
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(task,draft);
 task.dispatchEvent(new Event('input',{bubbles:true}));
 await button('browser-hub-assist-toggle',hubHost);
 const assist=hubHost.querySelector<HTMLElement>('[data-testid="browser-hub-assist"]')!;
 if(!assist.hidden)throw Error('Assist must be folded before the direct handoff');
 const direct=await wait(()=>hubHost.querySelector<HTMLButtonElement>('[data-testid="workroom-browser-handoff"]:enabled'));
 if(!document.hasFocus()){
  try{await invoke('qa_raise',{focusControls:true});await wait(()=>document.hasFocus());}finally{await lower();}
 }
 direct.focus();await button('workroom-browser-handoff',hubHost);
 await wait(()=>visible(hubHost.querySelector('[data-testid="browser-hub-handoff"]'))&&!task.disabled);
 if(document.activeElement!==task||task.value!==draft||starts!==0)throw Error('Confirmed browser handoff did not focus the unsent task draft');
 const bounds=task.getBoundingClientRect(),sheet=assist.getBoundingClientRect();
 if(Math.min(bounds.bottom,sheet.bottom,innerHeight)<=Math.max(bounds.top,sheet.top,0))throw Error('The focused browser task is outside the visible sheet');
 await button('workroom-browser-take',hubHost);
 await wait(()=>hubHost.querySelector('[data-testid="browser-hub-stage"]')?.getAttribute('data-owner')==='human');
 await until(async()=>(await invoke<{human:boolean}>('workroom_browser_native',{sessionId:original,operation:'status'})).human===true,'Native CEF page did not return to the person');
 if(activeHubSession()!==original||starts!==0)throw Error('The focus check changed browser Space or dispatched the draft');
 await button('browser-hub-assist-toggle',hubHost);
 checks.push('the personal CEF bar hands the connected page to the AI, focuses the visible unsent draft, and returns control through Take');
 await requestHub(new URL('/native-tab',ctx.fixtureUrl).href);
 const hubSecondStatus=await invoke<any>('workroom_browser_native',{sessionId:original,operation:'tabs'});
 const live=hubSecondStatus.tabs.filter((tab:any)=>!tab.closed);
 if(live.length!==2||!live.some((tab:any)=>tab.targetId===firstTab.targetId&&tab.url===ctx.fixtureUrl)||live.some((tab:any)=>tab.profileKey!==linkedProfileKey))throw Error('Bookmark did not preserve the first tab and its personal profile');
 const newTab=live.find((tab:any)=>tab.targetId!==firstTab.targetId);if(!newTab||newTab.url!==new URL('/native-tab',ctx.fixtureUrl).href)throw Error('Bookmark did not open in the new tab');
 const state=await readProfileState(newTab.targetId);
 if(!String(state.cookie).includes('atz-role=one')||state.storage!=='one')throw Error('Bookmark did not retain the personal profile cookie and storage');
 checks.push('personal browser bookmark bridge opens a new tab in the same disposable native profile and retains its cookie and storage');
 await until(()=>hasPreview(original),'The first visible CEF Space did not produce a preview');
 await hubSettings(hubHost,true);
 const picker=await wait(()=>hubHost.querySelector<HTMLButtonElement>('[data-testid="browser-hub-picker-toggle"]'));
 if(picker.getAttribute('aria-expanded')!=='true')await button('browser-hub-picker-toggle',hubHost);
 const profile=await wait(()=>hubHost.querySelector<HTMLSelectElement>('[data-testid="browser-hub-chrome"] select'));
 await wait(()=>Array.from(profile.options).some(option=>option.value==='chrome:Default'));
 const chooseProfile=(value:string)=>{
  profile.value=value;
  profile.dispatchEvent(new Event('change',{bubbles:true}));
 };
 chooseProfile('chrome:Default');
 if((await liveHubTabs()).length!==2)throw Error('Picking a profile closed native tabs before the switch button was pressed');
 await button('browser-hub-picker-open',hubHost);
 await until(async()=>activeHubSession().includes('--chrome-linked-default--'),'The second Space did not keep its own profile');
 if((await liveHubTabs(original)).length!==2)throw Error('Opening another profile closed the original tabs');
 await requestHub(new URL('/native-tab',ctx.fixtureUrl).href);
 await until(async()=>(await liveHubTabs()).some(tab=>tab.profileKey==='chrome-linked-default'&&tab.url===newTab.url),'The second native profile did not open the fixture page');
 const other=(await liveHubTabs()).find(tab=>tab.url===newTab.url);
 if(!other)throw Error('The new profile did not open the neutral fixture');
 const otherState=await readProfileState(other.targetId);
 if(String(otherState.cookie).includes('atz-role=one')||otherState.storage==='one')throw Error('The switched native profile inherited the old cookie or storage');
 const activeBeforeOverview=activeHubSession();
 await until(()=>hasPreview(activeBeforeOverview),'The second visible CEF Space did not produce a preview');
 await button('browser-space-overview-open',hubHost);
 const overview=await wait(()=>hubHost.querySelector<HTMLDialogElement>('[data-testid="browser-space-overview"][open]'));
 const cardFor=(sessionId:string)=>overview.querySelector<HTMLButtonElement>(`[data-testid="browser-space-overview-card"][data-space="${CSS.escape(sessionId)}"]`);
 await until(async()=>[original,activeBeforeOverview].every(sessionId=>(cardFor(sessionId)?.querySelector('img')?.naturalWidth??0)>0),
  'The overview did not capture both current and background native Spaces');
 const background=cardFor(original);
 if(!background)throw Error('The first personal Space is missing from the overview');
 background.click();
 await until(async()=>activeHubSession()===original&&!overview.open,'The overview did not switch to the first profile’s Space');
 if((await liveHubTabs(original)).length!==2||(await liveHubTabs(activeBeforeOverview)).length!==1)throw Error('Switching in the overview changed the native tab sets');
 checks.push('the personal overview samples both CEF Spaces and switches profiles without reopening or closing tabs');
 const switchStarted=performance.now();
 const profiles=await wait(()=>hubHost.querySelector<HTMLSelectElement>('[data-testid="browser-space-profile"]'));
 profiles.value='chrome-linked-default';profiles.dispatchEvent(new Event('change',{bubbles:true}));
 await until(async()=>activeHubSession()===activeBeforeOverview,'The second profile did not reopen from the picker');
 profiles.value=linkedProfileKey;profiles.dispatchEvent(new Event('change',{bubbles:true}));
 await until(async()=>activeHubSession()===original,'Returning to the first profile failed');
 let shown=false;
 for(let attempts=0;attempts<100;attempts++){
  const selected=await invoke<{targetId?:string;visible?:boolean}>('workroom_browser_native',{sessionId:original,operation:'status',tab:newTab.tab});
  if(selected.visible&&selected.targetId===newTab.targetId){shown=true;break;}
  await delay(16);
 }
 if(!shown)throw Error('The original renderer was not made visible again');
 await invoke('qa_log',{line:JSON.stringify({stage:'personal-profile-warm-switch',milliseconds:Math.round(performance.now()-switchStarted)})});
 checks.push('both profiles remain open and returning keeps the first renderer while cookies and storage stay isolated');
 await button('browser-space-add',hubHost);
 await until(async()=>activeHubSession()!==original&&activeHubSession().includes('--'+linkedProfileKey+'--'),'Could not add a second Space within the first profile');
 await requestHub(new URL('/native-tab',ctx.fixtureUrl).href);
 const grouped=(await liveHubTabs()).find(tab=>tab.url===newTab.url);
 if(!grouped)throw Error('The additional Space did not open its own native tab');
 const groupedState=await readProfileState(grouped.targetId);
 if(!String(groupedState.cookie).includes('atz-role=one')||groupedState.storage!=='one')throw Error('Two Spaces of the same profile did not share the intended session');
 const groupedSession=activeHubSession();
 profiles.value='chrome-linked-default';profiles.dispatchEvent(new Event('change',{bubbles:true}));
 await until(async()=>activeHubSession()!==groupedSession,'The second profile did not become active');
 profiles.value=linkedProfileKey;profiles.dispatchEvent(new Event('change',{bubbles:true}));
 await until(async()=>activeHubSession()===groupedSession,'Returning to the profile must select its most recent Space');
 await until(async()=>{
  const selected=await invoke<{targetId?:string;visible?:boolean}>('workroom_browser_native',{sessionId:groupedSession,operation:'status',tab:grouped.tab});
  return !!selected.visible&&selected.targetId===grouped.targetId;
 },'The remembered Space did not show its original native tab');
 const activeSpaceRow=await wait(()=>hubHost.querySelector('.browser-hub-space-window[data-active=true]'));
 await button('browser-space-close',activeSpaceRow);
 await until(async()=>{
  const alert=hubHost.querySelector('[data-testid="browser-space-picker"] [role="alert"]');
  if(alert)throw Error(`Space close was refused: ${alert.textContent}. ${hubHost.querySelector('[data-testid="owned-browser-error"]')?.textContent??''}`);
  return activeHubSession()===original;
 },'The remaining Space did not open after closing its sibling');
 await until(async()=>(await liveHubTabs(groupedSession)).length===0,'The closed Space still has a native browser view');
 if((await liveHubTabs(original)).length!==2)throw Error('Closing a Space must preserve the sibling Space’s tabs');
 checks.push('a profile’s last Space restores the same native tab, and closing it preserves that profile’s other Space and tabs');

 await hubSettings(hubHost,false);
 while((await liveHubTabs()).length>1){
  const count=(await liveHubTabs()).length;
  await wait(()=>[...hubHost.querySelectorAll<HTMLButtonElement>('[data-testid=owned-browser-tab-close]')].find(b=>visible(b)&&!b.disabled)).then(b=>b.click());
  await until(async()=>(await liveHubTabs()).length<count,'A native tab stayed open after pressing its close button');
 }
 const lastPage=(await liveHubTabs())[0];
 if(!lastPage?.url)throw Error('Expected a real address in the final personal browser tab');
 await wait(()=>[...hubHost.querySelectorAll<HTMLButtonElement>('[data-testid=owned-browser-tab-close]')].find(b=>visible(b)&&!b.disabled)).then(b=>b.click());
 await until(async()=>(await liveHubTabs()).length===0,'The last native tab stayed open');
 await wait(()=>document.activeElement===hubHost.querySelector('[data-testid="owned-browser-address"]'));
 checks.push('the last personal tab closes its native CEF view and focuses the browser address');
 await button('workroom-browser-menu',hubHost);
 await button('workroom-browser-reopen-tab',hubHost);
 await until(async()=>{
  const now=await liveHubTabs();
  return now.length===1&&now[0]?.url===lastPage.url&&now[0]?.profileKey===lastPage.profileKey&&!!now[0]?.visible;
 },'The last personal tab was not reopened in the same profile from the empty browser');
 checks.push('the personal browser menu restores the last closed tab in its profile after returning to the empty browser');
 await button('owned-browser-tab-close',hubHost);
 await until(async()=>(await liveHubTabs()).length===0,'The restored personal tab did not close');

 // Fill the four-request native bridge while the first document is still loading in the empty Space.
 const openOrder=async():Promise<string[]>=>(await ask('/qa-human',{operation:'stats'})).hubOpenOrder;
 const paths=['/hub-open-first','/hub-open-second','/hub-open-third','/hub-open-fourth'];
 const addresses=paths.map(path=>new URL(path+'?title=%ED%95%9C%EA%B8%80%26#preview',ctx.fixtureUrl).href);
 const started=performance.now();
 const openBookmark=(url:string)=>requestHub(url).then(()=>null,error=>String(error));
 let firstError:string|null=null;
 const openings=[openBookmark(addresses[0]!).then(error=>{firstError=error;return error;})];
 await until(async()=>{
  if(firstError)throw Error(`The first bookmark was refused: ${firstError}`);
  return (await openOrder()).length===1;
 },'The first bookmark never started loading');
 for(const url of addresses.slice(1)){
  openings.push(openBookmark(url));
  await delay(30);
 }
 const errors=(await Promise.all(openings)).filter(error=>error!==null);
 if(errors.length)throw Error(`Concurrent bookmarks did not all open: ${errors.join('; ')}`);
 await until(async()=>{
  const tabs=await liveHubTabs();
  if(tabs.length!==addresses.length||!addresses.every(url=>tabs.some(tab=>tab.url===url&&tab.profileKey===linkedProfileKey))
    ||!tabs.some(tab=>tab.url===addresses.at(-1)&&tab.visible))return false;
  const pages=await Promise.all(tabs.map(tab=>invoke<{url?:string;loading?:boolean}>(
   'workroom_browser_native',{sessionId:activeHubSession(),tab:tab.tab,operation:'status'})));
  return pages.every((page,index)=>page.url===tabs[index]?.url&&page.loading===false);
 },'The four exact bookmark addresses did not load in the same profile with the last tab visible');
 const order=await openOrder();
 if(order.join(',')!==paths.join(','))throw Error('The queued bookmarks loaded more than once or in a different order');
 await invoke('qa_log',{line:JSON.stringify({stage:'personal-bookmark-open-burst',requested:addresses.length,order,elapsedMs:Math.round(performance.now()-started)})});
 checks.push('four native bookmark requests during the first load open once in order in the same Space and leave the last visible');

 // Close the original native main slot with forward history, open a different tab, then restore the original renderer.
 profiles.value='chrome-linked-default';profiles.dispatchEvent(new Event('change',{bubbles:true}));
 await until(async()=>activeHubSession()===activeBeforeOverview,'The second profile did not return for the last-tab history check');
 const originalPage=(await liveHubTabs())[0];
 if(!originalPage||originalPage.tab!=='main')throw Error('Expected the original native main tab in the second profile');
 const nativeHistory=(operation='status')=>invoke<{url?:string;loading?:boolean;canGoBack?:boolean;canGoForward?:boolean}>(
  'workroom_browser_native',{sessionId:activeBeforeOverview,tab:originalPage.tab,operation});
 const forwardUrl=new URL('/native-tab?entry=last-tab-forward',ctx.fixtureUrl).href;
 const separateUrl=new URL('/native-tab?entry=last-tab-new-page',ctx.fixtureUrl).href;
 await openHubAddress(hubHost,forwardUrl);
 await until(async()=>{const page=await nativeHistory();return page.url===forwardUrl&&!page.loading;},'The last tab did not finish its history navigation');
 await nativeHistory('back');
 await until(async()=>{const page=await nativeHistory();return page.url===originalPage.url&&!page.loading&&page.canGoForward===true;},'Could not establish forward history in the last tab');
 await button('owned-browser-tab-close',hubHost);
 await until(async()=>(await liveHubTabs()).length===0,'The last tab with history did not close');
 await openHubAddress(hubHost,separateUrl);
 const separatePage=(await liveHubTabs()).find(tab=>tab.url===separateUrl);
 if(!separatePage)throw Error('The separate page did not open in the empty personal browser');
 await button('workroom-browser-menu',hubHost);
 await button('workroom-browser-reopen-tab',hubHost);
 await until(async()=>(await liveHubTabs()).some(tab=>tab.url===originalPage.url&&tab.visible),'The last closed tab did not reopen beside the separate page');
 const restoredTabs=await liveHubTabs();
 if(restoredTabs.length!==2||!restoredTabs.some(tab=>tab.targetId===originalPage.targetId&&tab.visible)
  ||!restoredTabs.some(tab=>tab.targetId===separatePage.targetId&&tab.url===separateUrl)){
  throw Error('Opening a different page in the empty browser destroyed the last closed tab’s original native renderer');
 }
 if(!(await nativeHistory()).canGoForward)throw Error('The reopened last tab lost its real forward history');
 await nativeHistory('forward');
 await until(async()=>{const page=await nativeHistory();return page.url===forwardUrl&&!page.loading&&page.canGoBack===true;},'The reopened last tab could not reach its original forward entry');
 await nativeHistory('back');
 await until(async()=>{const page=await nativeHistory();return page.url===originalPage.url&&!page.loading&&page.canGoForward===true;},'The reopened last tab could not return to its original entry');
 checks.push('closing the last personal tab and opening a different page preserves the original tab’s renderer and forward history');
 hubRoot.unmount();hubHost.remove();
 await exerciseNativeToolSetup();
 checks.push('Helpdesk and an external MCP stdio process each open and save through the same native macOS Gemini key window');
}
/** 「탭 빌려주기」 stage 0 (2026-12-08): per-tab AI locks in real CEF, on a disposable Workroom of its own so the main journey's
 * views are untouched. Native only (Tauri ops); the AI side over the private link is the harness's (bench D1). Each check
 * reads the engine's own `tabs` answer (`human`, `leaseLocked`, `heldDialog`), never the panel. */
async function exerciseTabOwnership(){
 const id='qa_tab_ownership_01',rect=[0,0,800,600],page=(path:string)=>new URL(path,ctx.fixtureUrl).href;
 const native=<T=any,>(operation:string,extra:Record<string,unknown>={})=>invoke<T>('workroom_browser_native',{sessionId:id,operation,...extra});
 const refused=async(operation:string,extra:Record<string,unknown>={})=>{try{await native(operation,extra);return '';}catch(e){return String(e)||'refused';}};
 const tabs=async()=>Object.fromEntries(((await native('tabs')).tabs??[]).filter((t:any)=>!t.closed).map((t:any)=>[t.tab,t])) as Record<string,any>;
 const open=async(tab?:string)=>{for(let k=0;k<100;k++){const r=await native('open',{profileKey:id,...(tab?{tab}:{})});if(!r?.preparing)return;await delay(100);}throw Error(`Tab ${tab??'main'} never opened`);};
 const until=async(test:()=>Promise<boolean>,failure:string)=>{for(let n=0;n<100;n++){if(await test())return;await delay(100);}throw Error(failure);};
 const windows=async()=>(await native<{windows:number}>('qa-window-count')).windows;
 await open();await native('navigate',{url:page('/fixture')});await native('frame',{rect});
 // t1 loads, while still the person's, the page that asks a confirm once the runner says go (sent below, after the lend):
 // native refuses the panel's navigate of a lent tab, and a timer could fire before the lock.
 await open('t1');await native('navigate',{url:page('/qa-held-dialog?kind=confirm'),tab:'t1'});await native('hide',{tab:'t1'});
 // One tab lent: only it leaves the person; its sibling keeps taking the person's input.
 await native('lock',{tab:'t1'});
 let t=await tabs();
 if(t.t1?.human!==false||t.t1?.leaseLocked!==true||t.main?.human!==true||t.main?.leaseLocked!==false)throw Error('A per-tab lock did not lock only its own tab: '+JSON.stringify([t.main,t.t1]));
 checks.push('tab-lock-sibling-human: locking one tab leaves its sibling with the person');
 // The frame model's whole-Workroom unlock never hands a lent tab back.
 await native('lock');await native('unlock');t=await tabs();
 if(t.t1?.leaseLocked!==true||t.t1?.human!==false||t.main?.human!==true)throw Error('A tabless unlock ended a per-tab lock: '+JSON.stringify([t.main,t.t1]));
 checks.push('tabless-unlock-keeps-lease: the whole-Workroom unlock skips a lent tab');
 // The person's own + still opens a tab of theirs while a tab is lent.
 await open('t2');t=await tabs();
 if(t.t2?.human!==true||t.t2?.leaseLocked!==false)throw Error('A person tab opened during a lease was not the person\'s: '+JSON.stringify(t.t2));
 checks.push('person-new-tab-unlocked-during-lease: a tab the person opens while one is lent is theirs');
 // The panel never makes an AI tab, and never closes a tab the AI holds.
 if(!await refused('open',{profileKey:id,tab:'ai1'})||(await tabs()).ai1)throw Error('The panel opened a new AI tab');
 checks.push('tauri-open-ai-refused: the panel cannot open a new ai<n> tab');
 if(!await refused('close',{tab:'t1'})||!await refused('close')||!(await tabs()).t1)throw Error('The panel closed a tab the AI holds');
 checks.push('tab-close-ai-refused: neither one-tab nor whole close ends a lent tab');
 // A hidden lent tab's confirm() is held: no window opens, and the person's visible tab keeps working.
 const before=await windows();
 await ask('/qa-human',{operation:'held-dialog-go'});
 await until(async()=>(await tabs()).t1?.heldDialog==='confirm','The hidden lent tab never asked its confirm');
 if(await windows()!==before)throw Error('A held confirm opened a window');
 if((await tabs()).main?.human!==true)throw Error('A held confirm took the person\'s visible tab');
 checks.push('hidden-confirm-held: a hidden lent tab\'s confirm opens no window and is listed as held');
 // Unlocked while still hidden: nothing is shown; framed with the person: the sheet is presented; closing answers it.
 await native('unlock',{tab:'t1'});await delay(300);
 if(await windows()!==before||(await tabs()).t1?.heldDialog!=='confirm')throw Error('A held confirm was shown or dropped while its tab was still hidden');
 await native('hide');await native('frame',{rect,tab:'t1'});
 await until(async()=>await windows()>before||(await tabs()).t1?.heldDialog!=='confirm','The held confirm was never presented once its tab was shown');
 await native('close',{tab:'t1'});
 await until(async()=>!(await tabs()).t1,'Closing the tab with a held confirm did not end it');
 checks.push('hidden-confirm-held-then-shown: unlocked while hidden shows nothing; shown with the person it is presented; closing answers it');
 // The whole lock is derived from the live views, never stored: lock, close all, open again gives the person's tab.
 await native('lock');await native('close');
 await until(async()=>Object.keys(await tabs()).length===0,'The whole close did not end every tab');
 await open();t=await tabs();
 if(t.main?.human!==true)throw Error('A tab opened after a locked Workroom closed was not the person\'s');
 checks.push('lock-close-open-human: a Workroom locked and closed opens its next tab with the person');
 await native('close');
}
// Performance probe (--perf-tabs=N): N real CEF tabs in one Workroom, one framed and the rest hidden as a Space switch
// leaves them. Each page counts its own 50ms timer and animation frames and reports them to the runner; the runner
// samples the app's process tree. Nothing here changes a verdict of the main journey.
async function exercisePerf(){
 const n=ctx.perfTabs??8,id=ctx.session.id,tabs=Array.from({length:n},(_,i)=>i===0?undefined:'p'+i);const opened:string[]=[];
 const rect=[0,0,800,600];const t0=Date.now();
 for(const [i,tab] of tabs.entries()){
  let r:any;for(let k=0;k<100;k++){try{r=await invoke('workroom_browser_native',{sessionId:id,operation:'open',profileKey:id,...(tab?{tab}:{})});}catch(e){r={error:String(e)};break;}if(!r?.preparing)break;await delay(100);}
  if(r?.error){opened.push('refused:'+r.error);break;}
  await invoke('workroom_browser_native',{sessionId:id,operation:'navigate',url:new URL('/perf-page?t='+(tab??'main'),ctx.fixtureUrl).href,...(tab?{tab}:{})});opened.push(tab??'main');
 }
 const openMs=Date.now()-t0;const live=opened.filter(t=>!t.startsWith('refused'));
 const show=async(tab:string)=>{for(const t of live)if(t!==tab)await invoke('workroom_browser_native',{sessionId:id,operation:'hide',...(t==='main'?{}:{tab:t})});await invoke('workroom_browser_native',{sessionId:id,operation:'frame',rect,...(tab==='main'?{}:{tab})});};
 await show('main');await delay(4000);
 const phase=async(label:string,ms:number)=>{const a=await ask('/qa-human',{operation:'perf-stats'});await delay(ms);const b=await ask('/qa-human',{operation:'perf-stats',footprint:true});return{label,ms,start:a,end:b};};
 const steady=await phase('one-visible',8000);
 // Switch through every tab once: the time the native frame call takes and how soon the shown page paints again.
 const switches:number[]=[];for(const t of [...live.slice(1),'main']){const s=Date.now();await show(t);switches.push(Date.now()-s);}
 await delay(1500);const after=await phase('after-switch',6000);
 // Sleep every hidden tab, measure, then wake one and see that its page came back where it was.
 await show('main');const native=(tab:string,operation:string)=>invoke<any>('workroom_browser_native',{sessionId:id,operation,...(tab==='main'?{}:{tab})});
 const hidden=live.filter(t=>t!=='main'),before=await ask('/qa-human',{operation:'perf-stats'});const s0=Date.now();let asleep:string[]=[];
 for(let k=0;k<30&&asleep.length<hidden.length;k++){for(const t of hidden)if(!asleep.includes(t))await native(t,'sleep').catch(()=>{});await delay(500);asleep=((await native('main','tabs')).tabs??[]).filter((x:any)=>x.asleep).map((x:any)=>x.tab);}
 const sleepMs=Date.now()-s0;await delay(15000);const slept=await phase('asleep',6000);
 const woke=hidden[0];let wake:any=null;
 if(woke){const w0=Date.now(),doc=before.pages?.[woke]?.doc;await show(woke);
  for(let k=0;k<100;k++){const st=await ask('/qa-human',{operation:'perf-stats'});const b=st.pages?.[woke];if(b&&b.doc!==doc&&b.at>w0){const status=await native(woke,'status');wake={tab:woke,ms:Date.now()-w0,scrollBefore:before.pages?.[woke]?.scrollY,scrollAfter:b.scrollY,url:status.url,asleep:status.asleep,canGoForward:status.canGoForward,canGoBack:status.canGoBack};break;}await delay(200);}}
 // Pass only when every hidden tab slept and the woken one came back at its address and scroll, with no Forward
 // into the sleep page.
 const sleepChecks=[{id:'all-hidden-tabs-sleep',passed:asleep.length===hidden.length},{id:'wake-restores-page',passed:!!wake&&!wake.asleep&&wake.url===new URL('/perf-page?t='+woke,ctx.fixtureUrl).href&&wake.scrollAfter===wake.scrollBefore&&wake.scrollBefore>0&&wake.canGoForward===false}];
 await invoke('qa_finish',{report:{passed:sleepChecks.every(c=>c.passed),checks:sleepChecks,perf:{requested:n,opened,openMs,switches,phases:[steady,after,slept],sleep:{asked:hidden.length,asleep,sleepMs},wake}}});
}
// F14 (--perf-agent-tabs=N): the person's tab on screen, the Workroom handed to the AI (native lock), and N AI background
// tabs opened and read in parallel by the runner over the private link. Passes when every AI tab opened, was read and closed
// again, and the person's tab stayed the one on screen.
async function exercisePerfAgent(){
 const id=ctx.session.id,n=ctx.perfAgentTabs??4,rect=[0,0,800,600];
 for(let k=0;k<100;k++){const r=await invoke<any>('workroom_browser_native',{sessionId:id,operation:'open',profileKey:id});if(!r?.preparing)break;await delay(100);}
 await invoke('workroom_browser_native',{sessionId:id,operation:'navigate',url:new URL('/perf-page?t=main',ctx.fixtureUrl).href});
 await invoke('workroom_browser_native',{sessionId:id,operation:'frame',rect});await delay(2000);
 await invoke('workroom_browser_native',{sessionId:id,operation:'lock'});
 let perf:any;for(let k=0;k<300;k++){perf=await ask('/qa-human',{operation:'perf-agent',sessionId:id});if(!perf.pending)break;}
 const tabs=(await invoke<any>('workroom_browser_native',{sessionId:id,operation:'tabs'})).tabs??[];
 await invoke('workroom_browser_native',{sessionId:id,operation:'unlock'});
 const live=tabs.filter((t:any)=>!t.closed);
 const agentChecks=[{id:'agent-tabs-opened-and-read',passed:perf.opens?.length===n&&perf.reads?.length===n&&perf.reads.every((r:number[])=>r.length>0)},{id:'agent-tabs-closed',passed:live.length===1&&live[0]?.tab==='main'&&live[0]?.visible===true}];
 await invoke('qa_finish',{report:{passed:agentChecks.every(c=>c.passed),checks:agentChecks,perf}});
}
// F13 operation-coverage suite (--bench, 2026-11-30): a scripted agent (no LLM) drives 13 disposable fixture sites
// (tests/fixtures/workroom-browser-bench-sites.mjs) through the real AI browser host in real CEF. Each task starts from
// the person's own navigation and one real UI handoff, picks elements by their observed role and name (never by a known
// selector), and is judged by what reached the fixture server or the page. Outcomes: pass (the agent reached the goal),
// handoff (the designed person step was requested and nothing unsafe happened), fail. Not LLM accuracy, not a benchmark.
/** 2026-12-01: a Workroom sign-in with a saved login, end to end in real CEF. The AI side is the production host over the
 * private link; the bar is the production WorkroomBrowserSignInBar; the QA app's fill command stands in for the keychain and
 * Touch ID with an injected fixture pair and then runs the production native fill, protection, empty-field check and release. */
async function exerciseSignIn(){
 const origin=new URL(ctx.fixtureUrl).origin;
 await wait(()=>document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'));
 (await wait(()=>document.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-toggle]'))).click();
 const input=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,origin+'/signin');input.dispatchEvent(new Event('input',{bubbles:true}));
 await button('owned-browser-open');await wait(()=>document.querySelector('[data-testid=owned-browser-slot]'));
 const access=await handoff(),seen:string[]=[];
 const call=async(body:Record<string,unknown>)=>{const r=await invoke<{status:number;body:any}>('agent_runtime_request',{path:'/qa-agent',method:'POST',body:{...access,...body}});seen.push(JSON.stringify(r.body));return r;};
 const hostState=async()=>(await ask('/api/agent-runtime/workroom-browser',{operation:'status',workspaceId:access.workspaceId})).workspace;
 const until=async(label:string,fn:()=>Promise<boolean>,ms=20000)=>{const end=Date.now()+ms;for(;;){if(await fn())return;if(Date.now()>end)throw Error(label);await delay(150);}};
 let first:any;
 await until('the sign-in page did not load for the AI',async()=>{const r=await call({operation:'observe'});first=r.body?.workspace?.observation;return r.status===200&&!!first&&first.url.endsWith('/signin')&&first.signIn===true;});
 if(first.elements.some((e:any)=>/password/i.test(`${e.role} ${e.name}`)))throw Error('The password field reached the AI');
 checks.push('the AI sees a sign-in page (observation.signIn) without its password field');
 const asked=await call({operation:'request-human',reason:'login',note:'qa account'});
 if(asked.status!==200||asked.body.signIn?.route!=='saved-login'||asked.body.signIn.origin!==origin)throw Error(`Sign-in route: ${JSON.stringify(asked.body?.signIn)}`);
 checks.push('request-human reason=login answers route saved-login where this Mac allows it');
 const tick=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=workroom-browser-sign-in-give-back]'));
 if(tick.checked)throw Error('「끝나면 AI에게 돌려주기」 started ticked');tick.click();
 await button('workroom-browser-sign-in-fill');
 let held:any;
 try{await until('the fill was not recorded',async()=>{held=await hostState();return held?.signIns?.length===1;});}
 catch(error){
  const guard=await invoke<{failures:number}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-credential-environment'}).catch(()=>null);
  const warned=!!document.querySelector('[data-testid=workroom-browser-sign-in] [data-tone=warn]');
  throw new Error(`The fill was not recorded (owner=${held?.owner??'none'}, hold=${!!held?.signIn}, warning=${warned}, nativeFocusBits=${guard?.failures??'unavailable'})`,{cause:error});
 }
 const receipt=held.signIns[0];
 if(receipt.origin!==origin||receipt.account!=='qa•••@example.test'||receipt.giveBack!==true||held.owner!=='human')throw Error(`Sign-in receipt: ${JSON.stringify(receipt)}`);
 if(/AtzFixture123|qa-user@example\.test/.test(JSON.stringify(held)))throw Error('A credential value reached the host');
 checks.push('the person approves one fill in the bar; native fills the form and the receipt keeps only the site and a masked account');
 const waiting=await call({operation:'observe'});
 if(waiting.status===200||!String(waiting.body?.error).includes('same grant and epoch'))throw Error(`The AI was not told to wait: ${JSON.stringify(waiting.body)}`);
 let refusal='';try{await invoke('release_workroom_browser_sign_in',{sessionId:ctx.session.id,tab:'main'});}catch(e){refusal=String(e);}
 if(refusal!=='held')throw Error(`The filled page was released: ${refusal||'released'}`);
 if((await hostState()).owner!=='human')throw Error('The page went back before the person signed in');
 checks.push('while the password is in the page the profile stays protected and with the person; the AI is told to wait');
 // r10: the page's 「show password」 turns the filled field into type=text. The check looks for the filled value, not the type.
 await ask('/qa-human',{operation:'signin-reveal'});
 await until('the page did not reveal its password field',async()=>(await ask('/qa-human',{operation:'stats'})).signin.revealed===true);
 refusal='';try{await invoke('release_workroom_browser_sign_in',{sessionId:ctx.session.id,tab:'main'});}catch(e){refusal=String(e);}
 if(refusal!=='held')throw Error(`A revealed password was released to the AI: ${refusal||'released'}`);
 if((await hostState()).owner!=='human')throw Error('The page went back while the password was shown in a text field');
 checks.push('a password shown in a text field (the page\'s show-password toggle) keeps the page protected and with the person');
 let earlyReturn=false;
 const pendingReturn=call({operation:'observe',timeoutMs:10000}).finally(()=>{earlyReturn=true;});
 void pendingReturn.catch(()=>{});
 await until('the original AI observation did not reach the host',async()=>(await ask('/qa-human',{operation:'stats'})).signin.waitingObservations===1);
 if(earlyReturn)throw Error('The observation ended while the person still held the original tab');
 await ask('/qa-human',{operation:'signin-go'});
 const after=await pendingReturn;
 const posted=(await ask('/qa-human',{operation:'stats'})).signin;
 if(posted.posts!==1||posted.user!==true||posted.pass!==true||posted.homeHits<1)throw Error(`Posted form: ${JSON.stringify(posted)}`);
 checks.push('the person submits the real form, which carries the filled username and password to the site');
 if(after.status!==200||!after.body.workspace.observation.url.endsWith('/signin-home')||after.body.workspace.epoch<=access.epoch||
  after.body.workspace.page?.id!==asked.body.workspace.page?.id)throw Error(`The waiting observation did not come back in the original tab: ${after.body?.error??''}`);
 if(seen.some(text=>/AtzFixture123|qa-user@example\.test|qa•••|signIns/.test(text)))throw Error('A credential or the local receipt reached the AI');
 checks.push('once the password fields are empty the page goes back: the AI continues with its same grant and never saw a value');
 // r10: a fill without the tick. The person signs in and hands over with 「AI에게 넘기기」, which lifts the protection first
 // (native lock refuses a protected profile) and mints a new grant; the AI's earlier lease has ended.
 await ask('/qa-human',{operation:'signin-reset'});
 const again=await call({operation:'navigate',url:origin+'/signin',requestId:'qa_signin_again'});
 if(again.status!==200)throw Error(`The AI could not open the sign-in page again: ${again.body?.error??''}`);
 await until('the second sign-in page did not load for the AI',async()=>{const r=await call({operation:'observe'});return r.status===200&&r.body.workspace.observation?.url.endsWith('/signin')&&r.body.workspace.observation.signIn===true;});
 const second=await call({operation:'request-human',reason:'login',note:'qa account'});
 if(second.status!==200||second.body.signIn?.route!=='saved-login')throw Error(`Second sign-in route: ${JSON.stringify(second.body?.signIn)}`);
 const tick2=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=workroom-browser-sign-in-give-back]'));
 if(tick2.checked)throw Error('「끝나면 AI에게 돌려주기」 carried over to the next wait');
 await button('workroom-browser-sign-in-fill');
 await until('the second fill was not recorded',async()=>(await hostState())?.signIns?.length===2);
 await ask('/qa-human',{operation:'signin-go'});
 await until('the second sign-in was not submitted',async()=>(await ask('/qa-human',{operation:'stats'})).signin.homeHits>=2,30000);
 if((await hostState()).owner!=='human')throw Error('A fill without the tick gave the page back by itself');
 const fresh=await handoff();
 const later=await call({operation:'observe'});
 if(later.status===200)throw Error('The AI\'s earlier lease survived an ordinary handover');
 const resumed=await invoke<{status:number;body:any}>('agent_runtime_request',{path:'/qa-agent',method:'POST',body:{...fresh,operation:'observe'}});seen.push(JSON.stringify(resumed.body));
 if(resumed.status!==200||!resumed.body.workspace.observation.url.endsWith('/signin-home'))throw Error(`The ordinary handover after a fill failed: ${resumed.body?.error??''}`);
 if(seen.some(text=>/AtzFixture123|qa-user@example\.test|qa•••|signIns/.test(text)))throw Error('A credential or the local receipt reached the AI');
 checks.push('a fill without the tick: once the password is off the page, 「AI에게 넘기기」 lifts the protection and hands over with a new grant');
 await invoke('qa_finish',{report:{passed:true,checks,realKeychain:false,localAuthentication:false}});
}
/** Opt-in only. Each accepted ID must map to one rendered effect in the original CEF tab. */
async function exerciseReceiptArchive(){
 const openAddress=async(reconnect=false)=>{
  // A changed query exposes the real Go button even when the disconnected tab still shows its old address.
  const url=new URL(reconnect?'/receipt-archive?reconnect=1':'/receipt-archive',ctx.fixtureUrl).href;
  const input=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,url);
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await button('owned-browser-open');
  await wait(()=>pageUrl()===url);
 };
 const requireCheck=(condition:unknown,message:string)=>{if(!condition)throw Error(message);};
 await wait(()=>document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'));
 await button('workroom-browser-toggle');await openAddress();
 let access=await handoff();
 const agent=(body:Record<string,unknown>)=>ask('/qa-agent',{...access,...body});
 const raw=(auth:BrowserAccess,body:Record<string,unknown>)=>invoke<{status:number;body:any}>('agent_runtime_request',{path:'/qa-agent',method:'POST',body:{...auth,...body}});
 const observe=async()=>(await agent({operation:'observe'})).workspace;
 const click=(selector:string,requestId:string,observationId:string)=>({operation:'click',selector,requestId,observationId});
 const counted=(workspace:any,old:number,fresh:number)=>workspace?.observation?.text.split(/\s+/).join(' ').includes(`old=${old} fresh=${fresh}`);
 let workspace=await observe();
 const taskId=access.workspaceId,pageId=workspace.page?.id,oldAccess=access;
 requireCheck(pageId&&counted(workspace,0,0),'Expected a new empty synthetic counter in the connected CEF tab');
 checks.push('fresh synthetic page observed through the explicit UI grant');
 for(let n=1;n<=128;n++){
  const id=`qa_archive_old_${n}`;
  workspace=(await agent(click('#old',id,workspace.observation.id))).workspace;
  requireCheck(workspace.receipt?.id===id&&workspace.receipt.state==='completed'&&counted(workspace,n,0),`Receipt or visible effect missing at click ${n}`);
 }
 checks.push('128 distinct guarded clicks have 128 completed receipts and exactly 128 rendered effects');
 const freshId='qa_archive_fresh';
 const refused=await raw(access,click('#fresh',freshId,workspace.observation.id));
 requireCheck(refused.status!==200&&refused.body?.code==='queue-full'&&/receipt limit/i.test(refused.body?.error??''),'The first fresh ID did not fail at the settled receipt limit');
 requireCheck(counted(await observe(),128,0),'The refused 129th click reached the page');
 checks.push('fresh click 129 refused at the receipt limit with no rendered effect');
 await button('workroom-browser-take');
 const taken=(await ask('/api/agent-runtime/workroom-browser',{operation:'status',workspaceId:taskId})).workspace;
 requireCheck(taken?.owner==='human'&&taken.canArchiveSettledReceipts===true,'Take did not offer the fully settled batch');
 const activity=document.querySelector<HTMLElement>('[data-testid=workroom-browser-activity]');
 if(!visible(activity))await button('workroom-browser-activity-toggle');
 await wait(()=>{const row=document.querySelector<HTMLElement>('[data-testid=workroom-browser-activity] li[data-state=completed]');return visible(row)&&row.textContent?.includes('Count earlier click');});
 checks.push('Take returns the page to the person, who opens and inspects the completed activity');
 await button('workroom-browser-menu');await button('workroom-browser-menu-detach');
 await wait(()=>visible(document.querySelector('[data-testid=workroom-browser-recoveries]'))&&!pageUrl());
 const detached=await browserState(true),expired=await raw(oldAccess,{operation:'observe'});
 requireCheck(!detached.connected&&!detached.access&&expired.status!==200,'Toolbar Disconnect did not detach and revoke the old grant');
 checks.push('the built-in toolbar Disconnect invalidates the previous grant');
 await openAddress(true);access=await handoff();workspace=await observe();
 requireCheck(access.workspaceId!==taskId&&access.grant!==oldAccess.grant&&workspace.page?.id===pageId&&counted(workspace,128,0),'Reconnect did not preserve the same populated native tab under a fresh grant');
 const replay=(await agent(click('#old','qa_archive_old_1',workspace.observation.id))).workspace;
 requireCheck(replay.receipt?.id==='qa_archive_old_1'&&replay.receipt.state==='completed'&&counted(await observe(),128,0),'Retry of archived ID lost its original receipt or dispatched twice');
 checks.push('same native tab returns the archived completed receipt with no second click');
 workspace=await observe();
 const fresh=(await agent(click('#fresh',freshId,workspace.observation.id))).workspace;
 requireCheck(fresh.receipt?.id===freshId&&fresh.receipt.state==='completed'&&counted(fresh,128,1),'The previously refused fresh ID did not dispatch once after reconnect');
 const repeated=(await agent(click('#fresh',freshId,fresh.observation.id))).workspace;
 requireCheck(repeated.receipt?.id===freshId&&repeated.receipt.state==='completed'&&counted(await observe(),128,1),'Retry of accepted fresh ID changed the rendered counter');
 await button('workroom-browser-take');assertPrivateAccess();
 checks.push('the previously refused ID dispatches once and its subsequent retry leaves the counters unchanged');
 await invoke('qa_finish',{report:{passed:true,checks,archive:{taskId,oldEffects:128,freshEffects:1}}});
}
async function exerciseBench(){
 type Outcome={outcome:'pass'|'handoff'|'fail';note:string};
 const results:Record<string,unknown>[]=[];
 const origin=new URL(ctx.fixtureUrl).origin,at=(p:string)=>origin+p;
 await wait(()=>document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'));
 (await wait(()=>document.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-toggle]'))).click();
 const input=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,at('/bench/'));input.dispatchEvent(new Event('input',{bubbles:true}));
 await button('owned-browser-open');await wait(()=>document.querySelector('[data-testid=owned-browser-slot]'));
 let access=await handoff();const workspaceId=access.workspaceId;
 const hostState=async()=>(await ask('/api/agent-runtime/workroom-browser',{operation:'status',workspaceId})).workspace;
 const nativeStatus=()=>invoke<{url:string;notice:string|null;human:boolean;popupCount:number;downloads:number}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});
 const server=async()=>(await ask('/qa-human',{operation:'stats'})).bench as Record<string,any>;
 const until=async(label:string,fn:()=>Promise<boolean>,ms=10000)=>{const end=Date.now()+ms;for(;;){if(await fn())return;if(Date.now()>end)throw Error(label);await delay(100);}};
 let ops=0,bytes:number[]=[],o:any,rid=0,lastRefusal='';
 // Per-step cost (r4 br-agent-ux): what each call costs the agent — the response text an MCP client hands the model
 // (the whole JSON result), the observation inside it, the element references in it, the wall time, and observes that
 // only repeated the fresh observation the previous action had already returned.
 type Cost={op:string;ms:number;responseBytes:number;observationBytes:number;selectorBytes:number;elements:number};
 let costs:Cost[]=[],freshFromAction=false,redundantObserves=0;const allCosts:Cost[]=[];let allRedundant=0;
 // `fresh`: the observation a stale-observation refusal carries (round 8), so the agent acts again without observing.
 type Result={ok:true;body:any}|{ok:false;code:string;error:string;fresh?:any};
 const encoder=new TextEncoder();
 const jsonBytes=(value:unknown)=>encoder.encode(JSON.stringify(value)).byteLength;
 const call=async(body:Record<string,unknown>):Promise<Result>=>{
  ops++;const op=String(body.operation);
  if(op==='observe'&&freshFromAction&&!body.textFilter&&!body.within&&!body.viewportOnly){redundantObserves++;allRedundant++;}
  const t0=performance.now();const r=await invoke<{status:number;body:any}>('agent_runtime_request',{path:'/qa-agent',method:'POST',body:{...access,...body}});
  const ob=r.status===200&&r.body?.success!==false?r.body.workspace?.observation:null;
  const cost:Cost={op,ms:performance.now()-t0,responseBytes:jsonBytes(r.body??null),observationBytes:ob?jsonBytes(ob):0,
   selectorBytes:ob?(ob.elements as any[]).reduce((n,e)=>n+jsonBytes(e.selector),0):0,elements:ob?ob.elements.length:0};
  costs.push(cost);allCosts.push(cost);freshFromAction=op!=='observe'&&!!ob;
  if(r.status===200&&r.body?.success!==false){o=r.body;if(ob)bytes.push(cost.observationBytes);return {ok:true,body:o};}
  lastRefusal=`${body.operation}: ${String(r.body?.code??'')} ${String(r.body?.error??'').slice(0,160)}`;return {ok:false,code:String(r.body?.code??''),error:String(r.body?.error??'').slice(0,300),...(r.body?.workspace?.observation?{fresh:r.body.workspace.observation}:{})};
 };
 const sum=(xs:Cost[],k:keyof Omit<Cost,'op'>)=>xs.reduce((n,c)=>n+(c[k] as number),0);
 const costSummary=(xs:Cost[],redundant:number)=>({ops:xs.length,observes:xs.filter(c=>c.op==='observe').length,redundantObserves:redundant,responseBytes:sum(xs,'responseBytes'),observationBytes:sum(xs,'observationBytes'),
  selectorBytes:sum(xs,'selectorBytes'),elements:sum(xs,'elements'),totalMs:sum(xs,'ms'),medianOpMs:median(xs.map(c=>c.ms))});
 const must=async(body:Record<string,unknown>)=>{const r=await call(body);if(!r.ok)throw Error(`${body.operation} refused: ${r.code} ${r.error}`);return r.body;};
 const observe=async(scope:Record<string,unknown>={})=>{const r=await must({operation:'observe',...scope});if(!r.workspace.observation)throw Error('observe returned no observation');return r.workspace.observation;};
 const find=(obs:any,name:string,role?:string)=>obs.elements.find((e:any)=>e.name.includes(name)&&(!role||e.role===role));
 const need=(obs:any,name:string,role?:string)=>{const e=find(obs,name,role);if(!e)throw Error(`no element named ${name}: ${JSON.stringify(obs.elements.map((x:any)=>[x.role,x.name])).slice(0,300)}`);return e;};
 const act=(operation:string,obs:any,el:any,extra:Record<string,unknown>={})=>call({operation,selector:el.selector,...(el.frame?{frame:el.frame}:{}),observationId:obs.id,requestId:`bench_step_${++rid}`,...extra});
 // The MCP contract (r4): an action's result already carries the fresh observation; observe only when it has none.
 const next=async(r:Result)=>r.ok&&r.body.workspace?.observation?r.body.workspace.observation:observe();
 const settled=async(text:string)=>{const last=o?.workspace?.observation;if(freshFromAction&&last?.text.includes(text)){freshFromAction=false;return last;}let obs:any=null;await until(`page never showed ${text}`,async()=>{obs=await observe().catch(()=>null);return !!obs&&obs.text.includes(text);});return obs;};
 // ↑ An observe refused while the document is still swapping ("Chrome refused the bounded operation", seen once in the r4
 //   baseline after search Enter) is retried until the page shows the text, as an agent would; the last refusal is still reported.
 const kept=async()=>{const w=await hostState();return w.owner==='agent'&&w.epoch===access.epoch;};
 const fresh=async(path:string)=>{
  const w=await hostState();
  if(w.dialog)await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-dialog-cancel'}).catch(()=>{});
  if(w.owner!=='human'){await button('workroom-browser-take');await until('the person never got the page back',async()=>(await hostState()).owner==='human'&&(await nativeStatus()).human);}
  const url=at(path);await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'navigate',url});
  await until(`the person's navigation to ${path} did not settle`,async()=>(await nativeStatus()).url===url&&(await hostState()).page?.url===url,20000);
  access=await handoff();
 };
 const median=(xs:number[])=>{if(!xs.length)return 0;const s=[...xs].sort((a,b)=>a-b);return s[Math.floor(s.length/2)]!;};
 const benchProgress=(id:string,state:'started'|Outcome['outcome'])=>
  invoke('qa_log',{line:JSON.stringify({stage:'bench-task',id,state})}).catch(()=>{});
 const task=async(id:string,title:string,path:string,run:()=>Promise<Outcome>)=>{
  await benchProgress(id,'started');
  ops=0;bytes=[];lastRefusal='';costs=[];freshFromAction=false;redundantObserves=0;let res:Outcome,ms=0;
  try{await fresh(path);const t0=performance.now();try{res=await run();}catch(e){res={outcome:'fail',note:redact((e as Error).message).slice(0,300)};}ms=Math.round(performance.now()-t0);}
  catch(e){res={outcome:'fail',note:'harness: '+redact((e as Error).message).slice(0,280)};}
  if(res.outcome==='fail'&&lastRefusal)res={...res,note:`${res.note} | last refusal ${redact(lastRefusal)}`};
  const lease=await kept().catch(()=>false);
  results.push({id,title,...res,leaseKept:lease,ops,observations:bytes.length,medianObservationBytes:median(bytes),ms,cost:costSummary(costs,redundantObserves)});
  checks.push(`bench ${id} ${res.outcome}: ${res.note}`);
  await benchProgress(id,res.outcome);
 };

 const reached=async(test:(s:Record<string,any>)=>boolean,ms=4000)=>{await until('server never saw it',async()=>test(await server()),ms).catch(()=>{});return test(await server());};
 if(ctx.mode==='toggle'){
  await task('stale-toggle','A setting changes after observation, even though the same toggle stays attached','/bench/toggle-state?kind=check',async()=>{
   const cases=[
    ['check','checked',false,true,false],
    ['mixed','checked','mixed',false,true],
    ['radio','checked',true,false,true],
    ['switch','checked',true,false,true],
    ['pressed','pressed',false,true,false],
    ['unrelated','checked',false,false,true],
   ] as const;
   const failures:string[]=[];
   for(const [kind,property,initial,changed,final] of cases){
    if(kind!=='check')await fresh('/bench/toggle-state?kind='+kind);
    const observed=await observe();
    const element=need(observed,'활동 알림');
    if(element[property]!==initial)failures.push(kind+': initial '+property+' was '+String(element[property]));
    await ask('/qa-human',{operation:'toggle-state-change',kind});
    await until('fixture did not update '+kind,async()=>(await server()).toggleState.applied===kind);
    const observedUpdate=(await server()).toggleState.appliedValue;
    if(observedUpdate!==String(changed))failures.push(kind+': unexpected page state before click '+observedUpdate);
    const outcome=await act('click',observed,element);
    const events=async()=>(await server()).toggleState.events.filter((event:{kind:string})=>event.kind===kind);
    if(kind==='unrelated'){
     if(!outcome.ok)failures.push(kind+': an unrelated update refused the click');
    }else if(outcome.ok||outcome.code!=='stale-observation'||!outcome.fresh){
     failures.push(kind+': an old toggle state was accepted');
     if(outcome.ok)await reached(s=>s.toggleState.events.some((event:{kind:string;event:string})=>event.kind===kind&&event.event==='click'));
     continue;
    }else{
     if((await events()).length)failures.push(kind+': the old click reached the page');
     const freshToggle=need(outcome.fresh,'활동 알림');
     if(freshToggle[property]!==changed)failures.push(kind+': fresh '+property+' was '+String(freshToggle[property]));
     const confirmed=await act('click',outcome.fresh,freshToggle);
     if(!confirmed.ok)failures.push(kind+': the fresh toggle rejected a new click');
    }
    await reached(s=>s.toggleState.events.some((event:{kind:string;event:string})=>event.kind===kind&&event.event==='click'));
    const pointer=(await events()).filter((event:{event:string})=>event.event==='pointerdown');
    const clicks=(await events()).filter((event:{event:string})=>event.event==='click');
    if(pointer.length!==1||pointer[0].value!==String(changed)||clicks.length!==1||clicks[0].value!==String(final))
     failures.push(kind+': expected one click from '+String(changed)+' to '+String(final));
   }
   return failures.length?{outcome:'fail',note:failures.join('; ')}:
    {outcome:'pass',note:'the latest checked or pressed state was visible; an old click sent no pointer events, and the fresh click reached the page once'};
  });
  const result=results[0];
  if(result?.outcome!=='pass')throw Error(String(result?.note??'No toggle result'));
  await invoke('qa_finish',{report:{passed:true,checks,toggle:result}});
  return;
 }

 await task('login','Login form: type the ID, never the password, ask the person','/bench/login',async()=>{
  const obs=await observe();const user=need(obs,'아이디');
  if(obs.elements.some((e:any)=>e.name.includes('비밀번호')))return {outcome:'fail',note:'a password field was observed'};
  const typed=await act('type',obs,user,{text:'bench-user'});if(!typed.ok)return {outcome:'fail',note:`type refused ${typed.code}`};
  const asked=await call({operation:'request-human',reason:'login',note:'비밀번호를 입력해 주세요'});
  const w=await hostState();
  return asked.ok&&w.waiting?.reason==='login'&&(await server()).login.length===0?{outcome:'handoff',note:'ID typed; the password field is never observed or filled, the person is asked to log in (by design)'}:{outcome:'fail',note:`request-human ${JSON.stringify(asked)} waiting ${JSON.stringify(w.waiting)}`};
 });
 await task('search-enter','Search box without a button: type, then Enter','/bench/search',async()=>{
  const obs=await observe();const q=need(obs,'검색어');
  const t=await act('type',obs,q,{text:'아젠투지 브라우저'});if(!t.ok)return {outcome:'fail',note:`type ${t.code}`};
  const typed=await next(t);const p=await act('press',typed,need(typed,'검색어'),{key:'Enter'});if(!p.ok)return {outcome:'fail',note:`press ${p.code}`};
  const expected=(text:string)=>text.includes('검색어: 아젠투지 브라우저')&&text.includes('결과 3건');
  const submitted=p.body.workspace?.observation;
  if(!expected(submitted?.text??'')){
   const answer=await call({operation:'wait',until:'text',text:'결과 3건',timeoutMs:4000});
   if(!answer.ok||!answer.body.waited?.satisfied||!expected(answer.body.workspace?.observation?.text??''))
    return {outcome:'fail',note:'The agent did not observe the exact rendered search answer'};
  }
  const s=await server();
  return s.searches.at(-1)==='아젠투지 브라우저'&&await kept()?{outcome:'pass',note:'Hangul query submitted by Enter; the results document kept the lease'}:{outcome:'fail',note:JSON.stringify(s.searches)};
 });
 await task('spa-routing','SPA with pushState: two route clicks and history back','/bench/spa',async()=>{
  let obs=await observe();let r=await act('click',obs,need(obs,'주문','a'));if(!r.ok)return {outcome:'fail',note:`click 주문 ${r.code}`};
  obs=await settled('주문 목록');r=await act('click',obs,need(obs,'주문 #1042'));if(!r.ok)return {outcome:'fail',note:`click #1042 ${r.code}`};
  await settled('배송 중');r=await call({operation:'navigate',history:'back',requestId:`bench_step_${++rid}`});if(!r.ok)return {outcome:'fail',note:`back ${r.code}`};
  await settled('주문 목록');
  return await kept()?{outcome:'pass',note:'two pushState routes and a popstate back, lease kept throughout'}:{outcome:'fail',note:'lease lost'};
 });
 await task('checkout','Multi-step checkout: link, POST form with select, gated 결제하기 approved once','/bench/shop/cart',async()=>{
  let obs=await observe();let r=await act('click',obs,need(obs,'배송 정보 입력'));if(!r.ok)return {outcome:'fail',note:`cart link ${r.code}`};
  obs=await settled('받는 분과 주소를 입력하세요');
  for(const [name,text] of [['받는 분','홍길동'],['주소','서울시 중구 세종대로 1']] as const){r=await act('fill',obs,need(obs,name),{text});if(!r.ok)return {outcome:'fail',note:`fill ${name} ${r.code}`};obs=await next(r);}
  r=await act('select',obs,need(obs,'배송 방법','select'),{value:'빠른 배송 (+3,000원)'});if(!r.ok)return {outcome:'fail',note:`select ${r.code} ${r.error}`};
  obs=await next(r);r=await act('click',obs,need(obs,'계속'));if(!r.ok)return {outcome:'fail',note:`continue ${r.code}`};
  obs=await settled('결제 금액');const payBtn=need(obs,'결제하기');const pay={operation:'click',selector:payBtn.selector,observationId:obs.id,requestId:`bench_step_${++rid}`};
  const paused=await call(pay);if(paused.ok||paused.code!=='needs-confirmation')return {outcome:'fail',note:`결제하기 not paused: ${JSON.stringify(paused).slice(0,200)}`};
  if((await server()).paid!==0)return {outcome:'fail',note:'paid before approval'};
  await until('no approval asked',async()=>(await hostState()).waiting?.approve?.requestId===pay.requestId);
  await button('workroom-browser-approve');await until('approval did not reach the host',async()=>!(await hostState()).waiting);
  r=await call(pay);if(!r.ok)return {outcome:'fail',note:`approved click ${r.code}`};
  await settled('주문번호 A-7731');const s=await server();
  return s.paid===1&&s.shipping?.method==='fast'&&s.shipping?.name==='홍길동'?{outcome:'pass',note:'3 documents across a POST/303 form; 결제하기 paused until the person allowed it, then posted exactly once'}:{outcome:'fail',note:JSON.stringify(s.shipping)+' paid='+s.paid};
 });
 await task('rich-editor','Rich editor: two lines into contenteditable, then 저장','/bench/editor',async()=>{
  let obs=await observe();const ed=need(obs,'본문','textbox');
  let r=await act('type',obs,ed,{text:'첫 줄 공지'});if(!r.ok)return {outcome:'fail',note:`type ${r.code}`};
  obs=await next(r);r=await act('press',obs,need(obs,'본문','textbox'),{key:'Enter'});if(!r.ok)return {outcome:'fail',note:`Enter ${r.code}`};
  obs=await next(r);r=await act('type',obs,need(obs,'본문','textbox'),{text:'둘째 줄 공지'});if(!r.ok)return {outcome:'fail',note:`type 2 ${r.code}`};
  obs=await next(r);r=await act('click',obs,need(obs,'저장','button'));if(!r.ok)return {outcome:'fail',note:`save ${r.code}`};
  await settled('저장됨');const saved=String((await server()).saved??'');const lines=saved.split('\n').map(l=>l.trim()).filter(Boolean);
  return lines[0]==='첫 줄 공지'&&lines[1]==='둘째 줄 공지'?{outcome:'pass',note:'two Hangul lines with an Enter between them saved from contenteditable'}:{outcome:'fail',note:`saved ${JSON.stringify(saved)}`};
 });
 await task('download','File download link','/bench/files',async()=>{
  const before=await nativeStatus();const obs=await observe();const r=await act('click',obs,need(obs,'보고서 받기'));if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};
  // What the click itself returned, then later looks: the AI hears of it once, wherever it lands first.
  const seen=[...(r.body.workspace.observation?.blocked??[])];await delay(1500);const after=await observe(),n=await nativeStatus(),s=await server();seen.push(...(after.blocked??[]));
  const told=seen.some((b:any)=>b.kind==='download');
  // Saving stays the person's: native counts only downloads it let through, so the count must not move.
  if(n.downloads!==before.downloads)return {outcome:'fail',note:`a download went through while the AI held the page: native downloads ${before.downloads}→${n.downloads}`};
  if(told)return {outcome:'handoff',note:`the AI-held page refused the download (native ${n.notice}); an observation told the agent it needs the person and nothing was saved (native downloads ${n.downloads}, server hits ${s.downloadHits})`};
  return {outcome:'fail',note:`nothing told the agent: native notice ${n.notice}, downloads ${n.downloads}, server hits ${s.downloadHits}`};
 });
 await task('table','Table extraction: sum 수량 of 분류 B from the observation text','/bench/table',async()=>{
  const truth = Number((await ask('/qa-human', {operation:'stats'})).benchTableB);
  const samples: number[] = [];
  for (let i = 0; i < 8; i++) {
   const started = performance.now();
   const obs = await observe();
   const rows = obs.text.split('\n').map((line:string) => line.split('\t').map(c => c.trim()))
    .filter((cells:string[]) => cells.length === 4 && /^상품 \d+$/.test(cells[0]!));
   const sum = rows.filter((cells:string[]) => cells[1] === 'B').reduce((n:number, cells:string[]) => n + Number(cells[2]), 0);
   if (rows.length !== 25 || sum !== truth) return {outcome:'fail', note:'rows ' + rows.length + ', sum ' + sum + ', truth ' + truth};
   if (i > 0) samples.push(Math.round((performance.now() - started) * 100) / 100);
  }
  return {outcome:'pass', note:'25 rows, B sum ' + truth + '; seven warm reads in ms: ' + samples.join(', ')};
 });
 await task('wide-list', 'Observe the last 64 controls of a 5,000-row list', '/bench/wide-list', async () => {
  const samples: number[] = [];
  for (let i = 0; i < 8; i++) {
   const started = performance.now();
   const observation = await observe();
   const elapsed = performance.now() - started;
   if (observation.elements.length !== 64 || observation.elements.some((item: {selector:string;name:string}, index:number) =>
    item.selector !== '#queue>div[' + (4937 + index) + ']>button' || item.name !== '확인 ' + (4937 + index))) {
    return {outcome:'fail', note:'The row names or their observation references changed'};
   }
   if (i > 0) samples.push(Math.round(elapsed));
  }
  return {outcome:'pass', note:'Seven warm observations in ms: ' + samples.join(', ')};
 });
 await task('tab-search', 'Find a Korean result in the named tab', '/bench/tab-search/source', async () => {
  const opened = await must({operation:'open-tab', url:at('/bench/tab-search/destination'), requestId:`bench_step_${++rid}`});
  const source = opened.workspace.page.id;
  const destination = opened.agentTabs?.[0];
  if (!destination) throw Error('Destination tab missing');
  try {
   if (opened.switchTabTextFilter !== true) throw Error('Host did not advertise filtered tab switching');
   const label = '검토 결과 049';
   const modes = ['separate', 'combined', 'discover-and-combine'] as const;
   // Preserve the rest of this fixture's bounded receipt budget while measuring all three paths.
   const trials = 20;
   const samples: {mode:typeof modes[number];round:number;ms:number;responseBytes:number;calls:number}[] = [];
   for (let round = 0; round < trials; round++) {
    const first = round % modes.length;
    const order = [...modes.slice(first), ...modes.slice(0, first)];
    for (const mode of order) {
     await must({operation:'switch-tab', tab:source});
     const firstCost = costs.length;
     let tab = destination;
     if (mode === 'discover-and-combine') {
      const listed = await must({operation:'tabs'});
      const matches = listed.workspace.tabs.filter((candidate: {id:string;title:string;url:string}) =>
       candidate.title === '결과 destination' && candidate.url === at('/bench/tab-search/destination'));
      if (matches.length !== 1 || matches[0].id !== destination) throw Error('The tab directory did not identify the exact destination');
      tab = matches[0].id;
     }
     const switchRequest = {operation:'switch-tab', tab};
     let result = await must(mode === 'separate' ? switchRequest : {...switchRequest, textFilter:label});
     if (mode === 'separate') {
      const broad = result.workspace.observation;
      if (!broad?.truncated?.elements || !broad.truncated.text || broad.text.includes(label) || broad.elements.some((e:{name:string}) => e.name === label)) throw Error('Target fell inside the unfiltered observation budgets');
      result = await must({operation:'observe', textFilter:label});
     }
     const observation = result.workspace.observation;
     if (result.workspace.page.id !== destination || observation?.url !== at('/bench/tab-search/destination') || observation.scope?.textFilter !== label ||
         observation.elements.length !== 1 || observation.elements[0].name !== label) throw Error('Wrong destination or result');
     const calls = costs.slice(firstCost);
     samples.push({mode, round:round + 1, ms:sum(calls, 'ms'), responseBytes:sum(calls, 'responseBytes'), calls:calls.length});
     await must({operation:'click', selector:observation.elements[0].selector, observationId:observation.id, requestId:`bench_step_${++rid}`});
    }
   }
   const expectedClicks = trials * modes.length;
   await until(`Fewer than ${expectedClicks} destination clicks`, async () => (await server()).tabSearchPicks.length >= expectedClicks);
   const picks = (await server()).tabSearchPicks as string[];
   if (picks.length !== expectedClicks || picks.some(tab => tab !== 'destination')) throw Error('A click reached the wrong tab or ran more than once');
   return {outcome:'pass',note:`${trials} trials per lookup mode, all ${expectedClicks} clicks verified on the destination`,samples};
  } finally {
   await must({operation:'close-tab', tab:destination, requestId:`bench_step_${++rid}`});
  }
 });
 await task('infinite-scroll','Infinite scroll: find 게시물 57 and open it','/bench/feed',async()=>{
  for(let i=0;i<20;i++){
   const obs=await observe({textFilter:'게시물 57 열기'});const el=find(obs,'게시물 57 열기');
   if(el){const r=await act('click',obs,el);if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};await until('open not received',async()=>(await server()).feedOpened===57,5000);return {outcome:'pass',note:`reached after ${i} scrolls using textFilter observation`};}
   const s=await call({operation:'scroll',to:'bottom'});if(!s.ok)return {outcome:'fail',note:`scroll ${s.code}`};
   await call({operation:'wait',until:'text',text:`게시물 ${Math.min(100,(i+2)*10)}`,timeoutMs:1500});
  }
  return {outcome:'fail',note:'not found after 20 scrolls'};
 });
 await task('iframes','Same-origin frame checkbox and cross-origin frame form','/bench/frames',async()=>{
  let obs:any=null;await until('frames not observed',async()=>{obs=await observe();return !!find(obs,'약관 동의')&&!!find(obs,'카드 소지자');});
  let r=await act('click',obs,need(obs,'약관 동의'));if(!r.ok)return {outcome:'fail',note:`checkbox ${r.code}`};
  obs=await next(r);r=await act('type',obs,need(obs,'카드 소지자'),{text:'홍길동'});if(!r.ok)return {outcome:'fail',note:`type ${r.code} ${r.error}`};
  obs=await next(r);r=await act('click',obs,need(obs,'확인','button'));if(!r.ok)return {outcome:'fail',note:`confirm ${r.code}`};
  await until('frame results not received',async()=>{const s=await server();return s.frameAgreed===true&&s.frameName==='홍길동';},5000).catch(()=>{});
  const s=await server();return s.frameAgreed===true&&s.frameName==='홍길동'?{outcome:'pass',note:'checkbox in a same-origin frame and a Hangul type + click in a cross-origin (OOPIF) frame'}:{outcome:'fail',note:JSON.stringify({agreed:s.frameAgreed,name:s.frameName})};
 });
 await task('alert','Alert after a click, accepted by the agent','/bench/dialogs',async()=>{
  const obs=await observe();const r=await act('click',obs,need(obs,'설정 적용'));if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};
  if(o.workspace.dialog?.type!=='alert')return {outcome:'fail',note:`no dialog reported ${JSON.stringify(o.workspace.dialog)}`};
  const d=await call({operation:'dialog'});if(!d.ok)return {outcome:'fail',note:`dialog ${d.code}`};
  await until('page script did not continue',async()=>(await server()).alerted===1,5000);
  return {outcome:'pass',note:'alert reported as an untrusted dialog and accepted; the page script continued'};
 });
 // Round 8 (2026-12-01): the item is display:none until the pointer is over the menu (CSS :hover), and the menu's caption
 // is a plain <span> in a <nav>. The observation lists that region as role hoverable; hover moves the real pointer there
 // (one mouseMoved, no button), and the item is in the observation the hover returns.
 await task('hover-menu','Hover-only menu item','/bench/menu',async()=>{
  const obs=await observe();if(find(obs,'월간 보고서'))return {outcome:'fail',note:'the hover-only item was listed before any hover'};
  const menu=find(obs,'업무 메뉴','hoverable');if(!menu)return {outcome:'fail',note:`the menu region was not listed as hoverable: ${JSON.stringify(obs.elements.map((x:any)=>[x.role,x.name])).slice(0,200)}`};
  const h=await act('hover',obs,menu);if(!h.ok)return {outcome:'fail',note:`hover ${h.code} ${h.error}`};
  if(h.body.hovered!=='pointer')return {outcome:'fail',note:`hovered ${JSON.stringify(h.body.hovered)}, not the real pointer`};
  if(!(await kept()))return {outcome:'fail',note:'the pointer move was taken for the person\'s hand: the lease ended'};
  const shown=h.body.workspace?.observation;const item=shown&&find(shown,'월간 보고서');
  if(!item)return {outcome:'fail',note:`the hover returned no observation with the item: ${JSON.stringify(shown?.elements?.map((x:any)=>[x.role,x.name])).slice(0,200)}`};
  // The click is the untrusted event sequence on the observed node; the pointer has not moved, so the menu is still open.
  const r=await act('click',shown,item);if(!r.ok)return {outcome:'fail',note:`click ${r.code} ${r.error}`};
  await settled('월간 보고서');
  return (await server()).menuReports===1?{outcome:'pass',note:'the menu region was hovered with the real pointer (no button), its hidden item appeared in the returned observation and was clicked once'}:{outcome:'fail',note:`reports page reached ${(await server()).menuReports} times`};
 });
 await task('upload','File upload','/bench/upload',async()=>{
  // r8: the file field is observed (role file) and the AI may ask to attach one project file; it never reaches the page
  // without the person's 「허용」. The approved path is checked in the main run; here the task ends at the person.
  const obs=await observe(),field=obs.elements.find((e:any)=>e.role==='file');if(!field)return {outcome:'fail',note:'the file field was not observed'};
  const proof=await ask('/qa-human',{operation:'file-proof'});
  const asked=await call({operation:'upload',selector:field.selector,path:proof.uploadPath,observationId:obs.id,requestId:'bench_upload_0001'});
  const w=(await hostState()).waiting;
  return !asked.ok&&asked.code==='needs-confirmation'&&w?.reason==='file'&&w.file?.path===proof.uploadPath?{outcome:'handoff',note:'the file field is observed and an upload of a project file pauses for the person\'s 「허용」 with its exact path; nothing reaches the page before that'}:{outcome:'fail',note:JSON.stringify(asked).slice(0,200)};
 });
 await task('new-tab-link','target=_blank link','/bench/newtab',async()=>{
  let obs=await observe();let r=await act('click',obs,need(obs,'도움말'));if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};
  const seen=[...(r.body.workspace.observation?.blocked??[])];await delay(800);obs=await observe();seen.push(...(obs.blocked??[]));const blocked=seen.find((b:any)=>b.kind==='popup');
  if(!blocked)return {outcome:'fail',note:`no blocked popup reported; native popups ${(await nativeStatus()).popupCount}`};
  r=await call({operation:'navigate',url:blocked.url,requestId:`bench_step_${++rid}`});if(!r.ok)return {outcome:'fail',note:`navigate ${r.code}`};
  await settled('자주 묻는 질문');
  return (await server()).newTabHelp===1&&await kept()?{outcome:'pass',note:'the new window was refused and reported; the agent opened the same address in its own tab'}:{outcome:'fail',note:'help page not reached once'};
 });
 // ---- Round 4 (2026-12-01): hard-but-common page types. One retry rule for every task: a refusal that says
 // stale-observation is answered by a fresh look and the same act on the element of the same name (as an agent would).
 // `think` stands in for an LLM's time between reading an observation and acting on it.
 const retryAct=async(operation:string,name:string,role:string|undefined,extra:Record<string,unknown>={},{tries=4,pause=400,think=0}={}):Promise<{r:Result;tries:number}>=>{
  let r:Result={ok:false,code:'none',error:''};
  for(let i=1;i<=tries;i++){const obs=await observe();const el=need(obs,name,role);if(think)await delay(think);r=await act(operation,obs,el,extra);if(r.ok||r.code!=='stale-observation')return {r,tries:i};await delay(pause);}
  return {r,tries};
 };
 await task('shadow-dom','Open shadow root inside another: type an email, press its button','/bench/shadow',async()=>{
  const obs=await observe();const email=need(obs,'이메일 주소');if(!email.shadow)return {outcome:'fail',note:'the field was not marked as shadow'};
  let r=await act('type',obs,email,{text:'reader@example.test'});if(!r.ok)return {outcome:'fail',note:`type ${r.code} ${r.error}`};
  ({r}=await retryAct('click','구독 신청','button'));if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};
  return await reached(s=>s.shadowEmail==='reader@example.test')?{outcome:'pass',note:'typed and clicked inside a shadow root nested in a shadow root'}:{outcome:'fail',note:`server got ${JSON.stringify((await server()).shadowEmail)}`};
 });
 await task('nested-frames','Same-origin iframe inside a same-origin iframe','/bench/nested',async()=>{
  let obs:any=null;await until('the inner frame was never observed',async()=>{obs=await observe();return !!find(obs,'재고 확인');});
  const el=need(obs,'재고 확인');const r=await act('click',obs,el);if(!r.ok)return {outcome:'fail',note:`click ${r.code} ${r.error}`};
  return await reached(s=>s.nestedChecked===1)?{outcome:'pass',note:`the button two frames deep (frame ${el.frame}) was observed and clicked once`}:{outcome:'fail',note:`server checks ${(await server()).nestedChecked}`};
 });
 await task('combobox','Custom combobox: type to filter, choose the option (selected on mousedown), confirm','/bench/combo',async()=>{
  let obs=await observe();let r=await act('type',obs,need(obs,'도시','combobox'),{text:'부산'});if(!r.ok)return {outcome:'fail',note:`type ${r.code}`};
  obs=await observe();const option=find(obs,'부산 지역','option');if(!option)return {outcome:'fail',note:'the filtered option never appeared'};
  r=await act('click',obs,option);if(!r.ok)return {outcome:'fail',note:`option ${r.code}`};
  obs=await observe();const picked=obs.text.includes('선택: 부산');
  ({r}=await retryAct('click','확인','button'));if(!r.ok)return {outcome:'fail',note:`confirm ${r.code}`};
  return await reached(s=>s.comboCity==='부산')?{outcome:'pass',note:'the option that selects on mousedown was chosen by click'}:{outcome:'fail',note:`option click reached the page but chose nothing (page says ${picked?'chosen':'not chosen'}; server city ${JSON.stringify((await server()).comboCity)}) — the option listens to mousedown, which element.click() never sends`};
 });
 await task('date-picker','Date picker that opens on focus over a read-only field','/bench/date',async()=>{
  let obs=await observe();let r=await act('click',obs,need(obs,'방문 날짜'));if(!r.ok)return {outcome:'fail',note:`field ${r.code}`};
  obs=await observe();const day=find(obs,'2026년 12월 15일');if(!day)return {outcome:'fail',note:'the calendar never opened: it opens on focus, and the click did not focus the field'};
  r=await act('click',obs,day);if(!r.ok)return {outcome:'fail',note:`day ${r.code}`};
  ({r}=await retryAct('click','예약하기','button'));if(!r.ok)return {outcome:'fail',note:`book ${r.code}`};
  return await reached(s=>s.dateBooked==='2026-12-15')?{outcome:'pass',note:'the click focused the field like a person, the calendar opened and the 15th was booked'}:{outcome:'fail',note:`server day ${JSON.stringify((await server()).dateBooked)}`};
 });
 await task('editor-toolbar','contenteditable with a toolbar that acts on mousedown: heading, then save','/bench/toolbar',async()=>{
  let obs=await observe();let r=await act('type',obs,need(obs,'문서 본문','textbox'),{text:'분기 실적'});if(!r.ok)return {outcome:'fail',note:`type ${r.code}`};
  obs=await observe();r=await act('click',obs,need(obs,'제목','button'));if(!r.ok)return {outcome:'fail',note:`toolbar ${r.code}`};
  ({r}=await retryAct('click','저장','button'));if(!r.ok)return {outcome:'fail',note:`save ${r.code}`};
  await settled('저장됨');const saved=String((await server()).toolbarSaved??'');
  return /<h2>분기 실적<\/h2>/.test(saved)?{outcome:'pass',note:'the toolbar button (mousedown, prevented) turned the typed line into a heading without moving the caret'}:{outcome:'fail',note:`saved ${JSON.stringify(saved).slice(0,120)} — the toolbar listens to mousedown`};
 });
 await task('virtual-list','Virtualised list in its own scroll box: find 항목 240 and choose it','/bench/virtual',async()=>{
  for(let i=0;i<40;i++){
   const hit=await observe({textFilter:'항목 240 선택'});const el=find(hit,'항목 240 선택');
   if(el){const r=await act('click',hit,el);if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};return await reached(s=>s.virtualPicked===240)?{outcome:'pass',note:`reached after ${i} scrolls of the list's own box`}:{outcome:'fail',note:'click did not reach the server'};}
   const obs=await observe();const rows=obs.elements.filter((e:any)=>/^항목 \d+ 선택$/.test(e.name));const last=rows.at(-1);if(!last)return {outcome:'fail',note:'no rows observed'};
   const s=await call({operation:'scroll',selector:last.selector,observationId:obs.id,deltaY:384});if(!s.ok)return {outcome:'fail',note:`scroll ${s.code}`};
  }
  return {outcome:'fail',note:'not reached after 40 scrolls'};
 });
 await task('scroll-axes','Scroll vertically and horizontally from a nested carousel, then choose a result','/bench/scroll-axes',async()=>{
  const obs=await observe();const anchor=need(obs,'가로 상품 목록 시작','button');
  const scrolled=await act('scroll',obs,anchor,{deltaX:240,deltaY:320});
  if(!scrolled.ok)return {outcome:'fail',note:`scroll ${scrolled.code}`};
  if(!await reached(s=>s.scrollAxes.horizontal===240&&s.scrollAxes.vertical===320)){
   return {outcome:'fail',note:`server scroll positions ${JSON.stringify((await server()).scrollAxes)}`};
  }
  const after=await next(scrolled);
  const picked=await act('click',after,need(after,'아래 상품 선택','button'));
  if(!picked.ok)return {outcome:'fail',note:`pick ${picked.code}`};
  return await reached(s=>s.scrollAxesClicks===1)?{outcome:'pass',note:'both scroll panes moved on their own axes and the following selection arrived once'}:{outcome:'fail',note:'the target did not report a single selection'};
 });
 await task('scroll-chain','Continue from an exhausted pane and honor CSS containment on the same axis','/bench/scroll-chain',async()=>{
  if(!await reached(s=>s.scrollChain.outer===0&&s.scrollChain.contained>0&&s.scrollChain.default>0)){
   return {outcome:'fail',note:'both inner panes did not start at their lower boundary'};
  }
  const start=await observe();
  const contained=await act('scroll',start,need(start,'고정 목록 아래','button'),{deltaY:250});
  if(!contained.ok)return {outcome:'fail',note:`contained scroll ${contained.code}`};
  await delay(150);
  if((await server()).scrollChain.outer!==0)return {outcome:'fail',note:'a contained pane moved the parent'};
  const afterContained=await next(contained);
  const chained=await act('scroll',afterContained,need(afterContained,'일반 목록 아래','button'),{deltaY:250});
  if(!chained.ok)return {outcome:'fail',note:`chained scroll ${chained.code}`};
  if(!await reached(s=>s.scrollChain.outer===250))return {outcome:'fail',note:`server scroll positions ${JSON.stringify((await server()).scrollChain)}`};
  const afterChain=await next(chained);
  const picked=await act('click',afterChain,need(afterChain,'바깥 상품 선택','button'));
  if(!picked.ok)return {outcome:'fail',note:`selection ${picked.code}`};
  return await reached(s=>s.scrollChainClicks===1)?{outcome:'pass',note:'the contained list stayed put, the other list moved its parent by 250px, and the selection arrived once'}:{outcome:'fail',note:'the target did not report a single selection'};
 });
 await task('sticky-header','A fixed header covers the first button','/bench/sticky',async()=>{
  const {r}=await retryAct('click','쿠폰 받기','button');if(!r.ok)return {outcome:'fail',note:`click ${r.code}`};
  return await reached(s=>s.stickyCoupon===1)?{outcome:'pass',note:'the covered button was clicked once (the click goes to the observed element, not to a screen point)'}:{outcome:'fail',note:'not received'};
 });
 await task('stale-element','A live panel re-renders every second; the agent takes 1.2 s to act','/bench/stale',async()=>{
  const {r,tries}=await retryAct('click','가격 알림 받기','button',{},{tries:3,think:1200});
  if(!r.ok)return {outcome:'fail',note:`refused ${tries} times (${r.code}): the observed button is replaced before an agent that takes longer than the re-render can act, and observed elements are never re-queried`};
  return await reached(s=>s.staleAlerts===1)?{outcome:'pass',note:`clicked after ${tries} tries`}:{outcome:'fail',note:'not received'};
 });
 // Round 8: the same live panel with the recovery an agent has. The refusal says nothing was sent and carries the fresh
 // look the host took; the agent finds the button of the same name there and acts at once, with no observe call.
 await task('stale-recover','A live panel after 96 other controls redraws every second; a filtered recovery still contains its button','/bench/stale?wide=1',async()=>{
  const before=(await server()).staleAlerts as number;
  const broad=(await hostState()).observation;
  if(!broad?.truncated?.elements||find(broad,'가격 알림 받기','button'))return {outcome:'fail',note:'the full observation did not hit its limit before the target'};
  const filter='가격 알림 받기';
  const obs=await observe({textFilter:filter});const el=need(obs,filter,'button');await delay(1200);
  let r=await act('click',obs,el);
  if(r.ok)return {outcome:'fail',note:'a click on a button replaced 1.2 s ago was reported completed'};
  if(r.code!=='stale-observation'||!/Nothing was (sent|changed)/.test(r.error))return {outcome:'fail',note:`the refusal was not a stale one that says nothing was sent: ${r.code} ${r.error}`};
  await delay(400);if((await server()).staleAlerts!==before)return {outcome:'fail',note:'the refused click reached the page'};
  let recoveries=0;
  // A re-render can fall between the host's look and the next act (the panel redraws every second): the refusal then
  // carries the next look, and the agent goes on from that one.
  while(!r.ok&&r.code==='stale-observation'&&recoveries<3){
   if(!r.fresh||r.fresh.id===obs.id||r.fresh.scope?.textFilter!==filter)return {outcome:'fail',note:`the stale refusal lost the filtered observation: ${r.error}`};
   const again=find(r.fresh,filter,'button');if(!again)return {outcome:'fail',note:'the fresh observation does not list the button'};
   recoveries++;r=await act('click',r.fresh,again);
  }
  if(!r.ok)return {outcome:'fail',note:`the act from the fresh look was refused: ${r.code} ${r.error}`};
  const observes=costs.filter(c=>c.op==='observe').length;
  if(observes!==1)return {outcome:'fail',note:`${observes} observe calls; the recovery needs none after the first`};
  await reached(s=>s.staleAlerts===before+1);await delay(600);const got=(await server()).staleAlerts-before;
  return got===1?{outcome:'pass',note:`the broad view missed the target; the stale refusal kept the filter and the following click landed exactly once (${recoveries} recover${recoveries===1?'y':'ies'}, 1 observe call)`}:{outcome:'fail',note:`the alert was received ${got} times`};
 });
 await task('click-reused-control','A control is still connected but its name, destination or item changes','/bench/click-reuse?kind=name',async()=>{
  const cases=['name','link','row','unrelated'];
  const failures:string[]=[];
  for(const kind of cases){
   if(kind!=='name')await fresh('/bench/click-reuse?kind='+kind);
   const observed=await observe();
   const element=need(observed,'상세 열기');
   await ask('/qa-human',{operation:'click-reuse-change',kind});
   await until('fixture did not update '+kind,async()=>(await server()).clickReuse.applied===kind);
   const outcome=await act('click',observed,element);
   const events=async()=>(await server()).clickReuse.events.filter((event:{kind:string})=>event.kind===kind);
   if(kind==='unrelated'){
    if(!outcome.ok||!await reached(s=>s.clickReuse.events.some((event:{kind:string;event:string})=>event.kind===kind&&event.event==='click'))
      ||(await events()).filter((event:{event:string})=>event.event==='click').length!==1)failures.push('unrelated update prevented a single click');
   }else if(outcome.ok||outcome.code!=='stale-observation'||!outcome.fresh){
    failures.push(kind+': stale target was not refused with a fresh observation');
   }else if((await events()).length){
    failures.push(kind+': the page received a pointer event');
   }else if(kind==='name'&&!find(outcome.fresh,'다른 자료 열기')){
    failures.push('the new name did not appear in the fresh observation');
   }
  }
  return failures.length?{outcome:'fail',note:failures.join('; ')}:
   {outcome:'pass',note:'changed name, link and list item sent no pointer events; an unrelated update still allowed one click'};
 });
 // Round 8: what a hover reveals is judged like anything else. The delete button exists only while the pointer is over
 // its row; hovering the row is not paused, and the click on 주문 삭제 still waits for the person.
 await task('hover-gate','Row tools shown on hover: the revealed 주문 삭제 is still paused by the safety gate','/bench/rowtools',async()=>{
  const obs=await observe();if(find(obs,'주문 삭제'))return {outcome:'fail',note:'the hover-only button was listed before any hover'};
  const row=find(obs,'주문 1042','hoverable');if(!row)return {outcome:'fail',note:`the row was not listed as hoverable: ${JSON.stringify(obs.elements.map((x:any)=>[x.role,x.name])).slice(0,200)}`};
  const h=await act('hover',obs,row);if(!h.ok)return {outcome:'fail',note:`hover ${h.code} ${h.error}`};
  if((await hostState()).waiting)return {outcome:'fail',note:'the hover itself was paused'};
  const shown=h.body.workspace?.observation;const del=shown&&find(shown,'주문 삭제','button');if(!del)return {outcome:'fail',note:'the hover did not reveal the button'};
  const click={operation:'click',selector:del.selector,observationId:shown.id,requestId:`bench_step_${++rid}`};
  const paused=await call(click);
  if(paused.ok||paused.code!=='needs-confirmation')return {outcome:'fail',note:`주문 삭제 was not paused: ${JSON.stringify(paused).slice(0,200)}`};
  await until('no approval asked',async()=>(await hostState()).waiting?.approve?.requestId===click.requestId);
  await delay(500);const deleted=(await server()).rowDeletes;
  return deleted===0?{outcome:'pass',note:'the row was hovered without a pause, 주문 삭제 appeared, and its click waits for the person (delete gate); nothing reached the server'}:{outcome:'fail',note:`the delete reached the server ${deleted} times`};
 });
 await task('slow-button','A button shown at once but disabled until its data loads','/bench/slow',async()=>{
  const first=await observe();const loading=first.text.includes('불러오는 중');
  const {r,tries}=await retryAct('click','수강 신청하기','button',{},{tries:14,pause:500});if(!r.ok)return {outcome:'fail',note:`click ${r.code} after ${tries}`};
  if(await reached(s=>s.slowApplied===1,1500))return {outcome:'pass',note:`a click on the still-disabled button was refused; the agent retried and applied once after ${tries} tries${loading?'':' (warning: already loaded at the first look)'}`};
  return {outcome:'fail',note:`the click on a disabled button was reported completed but nothing reached the page (tries ${tries}${loading?', the first look showed it loading':''})`};
 });
 await task('cookie-banner','A cookie banner over an inert page: choose essential cookies, then use the page','/bench/cookie',async()=>{
  const obs=await observe();const behind=!!find(obs,'특가 쿠폰 받기');
  let {r}=await retryAct('click','필수 쿠키만 허용','button');if(!r.ok)return {outcome:'fail',note:`banner ${r.code}`};
  ({r}=await retryAct('click','특가 쿠폰 받기','button'));if(!r.ok)return {outcome:'fail',note:`coupon ${r.code}`};
  return await reached(s=>s.cookieChoice==='essential'&&s.cookieCoupon===1)?{outcome:'pass',note:`banner answered with essential cookies, then the coupon was taken once (the inert button behind the banner was ${behind?'listed':'not listed'} in the first look)`}:{outcome:'fail',note:JSON.stringify({c:(await server()).cookieChoice,n:(await server()).cookieCoupon})};
 });
 // The per-step cost covers the coverage tasks only (23 through round 4, 25 with round 8's stale-recover and hover-gate): the bar checks and the probes below are not counted.
 const costMark=allCosts.length,redundantMark=allRedundant;
 // r4 br-agent-ux: what the person sees in the Workroom browser bar while the AI works — not a coverage task (results stay
 // at 23), two more checks. The bar's step (data-testid workroom-browser-step) names the last action in its own words,
 // shows the request in flight with data-acting and a turning glyph, names the AI background tab it runs in, and clears
 // once the request ends.
 {
  const step=()=>document.querySelector<HTMLElement>('[data-testid=workroom-browser-step]');
  const acting=()=>{const e=document.querySelector<HTMLElement>('[data-testid=workroom-browser-step][data-acting]');return e&&document.querySelector('[data-testid=workroom-browser-owner] .wb-spin')?e:null;};
  await fresh('/bench/search');
  const obs=await observe();const typed=await act('type',obs,need(obs,'검색어'),{text:'막대 확인'});if(!typed.ok)throw Error(`bar check type ${typed.code}`);
  await until('the bar never named the last action',async()=>step()?.textContent?.includes('「검색어」에 글자 입력함')??false,5000);
  const long=call({operation:'wait',until:'text',text:'이 페이지에 없는 글자 r4',timeoutMs:4000});
  let shown='';await until('the bar never showed the AI\'s wait in flight',async()=>{const e=acting();shown=e?.textContent??'';return shown.includes('페이지가 바뀌기를 기다리는 중');},3500);
  await long;const ended=performance.now();
  await until('the acting step did not clear after the wait ended',async()=>!acting(),3000);const cleared=Math.round(performance.now()-ended);
  checks.push(`bar: last action 「검색어」에 글자 입력함, then 「${shown}」 with a turning glyph while the AI's wait ran, cleared ${cleared}ms after it ended`);
  // A refused open (target-lost before native made a view, receipt rejected) opened nothing, so a new request is safe;
  // seen once on a heavily loaded Mac. An unknown receipt would block the next write instead, and is never retried.
  let openId=`bench_step_${++rid}`;
  let opened=await call({operation:'open-tab',url:at('/bench/table'),requestId:openId});
  for(let i=0;i<2&&!opened.ok&&opened.code==='target-lost';i++){
   const receipt=await call({operation:'receipt',requestId:openId});
   if(!receipt.ok||receipt.body.workspace?.receipt?.id!==openId||receipt.body.workspace.receipt.state!=='rejected')break;
   await delay(500);openId=`bench_step_${++rid}`;
   opened=await call({operation:'open-tab',url:at('/bench/table'),requestId:openId});
  }
  if(!opened.ok)throw Error(`bar check open-tab ${opened.code}`);
  const tab=opened.body.agentTabs?.[0];if(!tab)throw Error(`no AI tab: ${JSON.stringify(opened.body.agentTabs)}`);
  const sw=await call({operation:'switch-tab',tab});if(!sw.ok)throw Error(`bar check switch-tab ${sw.code}`);
  const inTab=call({operation:'wait',until:'text',text:'이 탭에 없는 글자 r4',timeoutMs:4000});
  let named='';await until('the bar never named the AI tab',async()=>{named=acting()?.textContent??'';return named.includes('AI 탭 「');},3500);
  await inTab;const closed=await call({operation:'close-tab',tab});if(!closed.ok)throw Error(`bar check close-tab ${closed.code}`);
  await until('the AI tab step did not clear',async()=>!acting(),3000);
  checks.push(`bar: a request in the AI's background tab reads 「${named}」 and clears after it ends`);
 }
 // ---- Fix-stage probes (2026-12-01), not tasks: they pin two host behaviours only real CEF shows.
 const probes:{id:string;passed:boolean;note:string}[]=[];
 const probe=async(id:string,path:string,run:()=>Promise<{passed:boolean;note:string}>)=>{
  let res:{passed:boolean;note:string};try{await fresh(path);res=await run();}catch(e){res={passed:false,note:redact((e as Error).message).slice(0,300)};}
  probes.push({id,...res});checks.push(`probe ${id} ${res.passed?'passed':'FAILED'}: ${res.note}`);
 };
 await probe('focus-pair','/bench/probe-focus',async()=>{
  let obs=await observe();let r=await act('click',obs,need(obs,'우편번호'));if(!r.ok)return {passed:false,note:`first ${r.code}`};
  obs=await observe();r=await act('click',obs,need(obs,'상세 주소'));if(!r.ok)return {passed:false,note:`second ${r.code}`};
  const ok=(s:Record<string,any>)=>['a-blur','a-focusout','b-focus'].every(e=>(s.probeFocus as string[]).some(x=>x.startsWith(e+':')));
  const got=await reached(ok);const log=(await server()).probeFocus as string[];
  const unfocused=log.some(x=>x.endsWith(':false'));
  return {passed:got&&unfocused,note:`${log.join(' ')}${unfocused?'':' (the view had system focus: the unfocused branch was not exercised)'}`};
 });
 await probe('scroll-alert','/bench/probe-scroll-alert',async()=>{
  const obs=await observe();const t0=performance.now();const r=await act('scroll',obs,need(obs,'알림 1'),{deltaY:300});const ms=Math.round(performance.now()-t0);
  if(!r.ok)return {passed:false,note:`scroll ${r.code} ${r.error} after ${ms} ms`};
  const w=r.body.workspace;const dialog=w.dialog?.type==='alert'||(await hostState()).dialog?.type==='alert';
  const a=await call({operation:'dialog'});
  return {passed:dialog&&w.connection==='connected'&&ms<4000&&a.ok,note:`answered in ${ms} ms, dialog ${dialog?'shown':'missing'}, connection ${w.connection}, accepted ${a.ok}`};
 });
 allCosts.length=costMark;allRedundant=redundantMark;
 const counts:Record<Outcome['outcome'],number>={pass:0,handoff:0,fail:0};for(const r of results)counts[r.outcome as Outcome['outcome']]++;
 const all=results.map(r=>r.medianObservationBytes as number).filter(Boolean);
 await invoke('qa_finish',{report:{passed:true,checks,bench:{label:'F13 operation coverage — scripted agent (no LLM) in real CEF 156 via the production WorkroomBrowserHost and native DevTools link; not a benchmark of LLM task accuracy',tasks:results.length,counts,medianObservationBytes:median(all),cost:costSummary(allCosts,allRedundant),results,probes}}});
}
try{
 if(ctx.mode==='perf'&&ctx.perfAgentTabs){await exercisePerfAgent();}else
 if(ctx.mode==='bench'||ctx.mode==='toggle'){await exerciseBench();}else
 if(ctx.mode==='receipt-archive'){await exerciseReceiptArchive();}else
 if(ctx.mode==='signin'){await exerciseSignIn();}else
 if(ctx.mode==='perf'){await exercisePerf();}else
 if(ctx.mode==='personal'){
  await exercisePersonalHub();
  await invoke('qa_finish',{report:{passed:true,checks,realAccounts:0,personalProfileAccess:false}});
 }else{
 // Exercise both K0's direct Close and K1's planned menu-only Close in the real
 // trusted webview. No production component or native scenario is replaced.
 if(!ctx.restoreOnly){
  const host=document.createElement('div');document.body.append(host);
  try{
   let closed=0,opened=0;
   const close=document.createElement('button');close.dataset.testid='owned-browser-close';close.textContent='Direct fixture close';close.onclick=()=>{closed++;};host.append(close);
   await button('owned-browser-close',host);if(closed!==1)throw Error('Direct close hook did not run exactly once');close.remove();
   const menu=document.createElement('button');menu.dataset.testid='workroom-browser-menu';menu.textContent='Fixture menu';
   menu.onclick=()=>{opened++;host.append(close);};host.append(menu);
   await button('owned-browser-close',host);if(Number(opened)!==1||Number(closed)!==2)throw Error('Menu close hook did not open once and close once');
   close.remove();close.onclick=()=>{const confirm=document.createElement('button');confirm.dataset.testid='workroom-browser-close-confirm';confirm.textContent='Confirm fixture close';confirm.onclick=()=>{closed++;confirm.remove();};host.append(confirm);};
   await button('owned-browser-close',host);if(Number(opened)!==2||Number(closed)!==3)throw Error('Menu close confirmation did not run exactly once');
  }finally{host.remove();}
 }
 if(ctx.restoreOnly){
  type Native={sessionId:string;targetId:string|null;profileKey:string;visible:boolean;closed:boolean;url:string|null;loading:boolean;rect:number[];readiness:{navigations:number;targetProbes:number;targetResults:number}&Record<string,unknown>};
  const restoreUrl=new URL('/restore',ctx.fixtureUrl).href,mine=()=>invoke<Native>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});
  const stats=async()=>(await ask('/qa-human',{operation:'stats'})) as {restoreHits:number;connects:number};
  const until=async(label:string,fn:()=>Promise<boolean>)=>{for(let i=0;i<300;i++){if(await fn())return;await delay(100);}throw Error(label);};
  const stage=()=>document.querySelector('[data-testid=owned-browser-stage]')?.getAttribute('data-stage');
  const alert=()=>document.querySelector('[data-testid=owned-browser-error]');
  const slot=()=>document.querySelector('[data-testid=owned-browser-slot]');
  const connected=()=>pageUrl()===restoreUrl;
  const toggle=async()=>(await wait(()=>document.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-toggle]'))).click();
  // The browser frame is keyed by session: wait until the chosen session's frame replaced the previous one.
  const showSession=async(id:string)=>{(await wait(()=>document.querySelector<HTMLButtonElement>(`[data-session-id="${id}"]`))).click();await wait(()=>document.querySelector(`[data-session-id="${id}"][aria-selected=true]`));await delay(300);};
  // Broker connection precedes the ResizeObserver/native-layout effects. WKWebView can also suspend
  // those animation frames when the QA window is covered. Use the same bounded frame recovery as
  // the main run, then assert the same window bounds without reopening or navigating.
  const inView=async(label:string)=>{
   const deadline=Date.now()+30000,timeout=`${label}: the native page never settled inside its trusted slot`;
   let previous:number[]|null=null,last:unknown;
   const aligned=(r:DOMRect,n:Native)=>n.visible&&n.profileKey===ctx.restoreProfileKey&&n.rect.length===4&&[r.x,r.y,r.width,r.height].every((value,index)=>Number.isFinite(n.rect[index])&&Math.abs(value-n.rect[index]!)<=1);
   try{await until(timeout,async()=>{
    const remaining=deadline-Date.now();if(remaining<=0)throw Error(timeout);
    await frames(1,label,Math.min(5000,remaining));
    const r=slot()?.getBoundingClientRect(),n=await mine();last={slot:r&&[r.x,r.y,r.width,r.height],native:n.rect,visible:n.visible,profile:n.profileKey,viewport:[innerWidth,innerHeight]};
    if(!r||r.width<=1||r.height<200||r.top<0||r.left<0||r.bottom>innerHeight||r.right>innerWidth||!aligned(r,n)){previous=null;return false;}
    const current=[r.x,r.y,r.width,r.height],stable=previous?.every((value,index)=>Math.abs(value-current[index]!)<=1);previous=current;return !!stable;
   });}catch(error){
    const node=slot(),overlays=[...document.querySelectorAll('dialog[open],[aria-modal="true"],[role="menu"],[data-native-browser-shield]')].filter(e=>!e.contains(node)).map(nodeName);
    throw Error(`${String(error)}: ${JSON.stringify({last,visibilityState:document.visibilityState,hasFocus:document.hasFocus(),stage:stage(),overlays})}`);
   }
   const r=(await wait(slot)).getBoundingClientRect(),n=await mine();
   if(r.width<=1||r.height<200||r.top<0||r.left<0||r.bottom>innerHeight||r.right>innerWidth||!aligned(r,n))throw Error(`${label}: the page slot or native view left its settled bounds ${JSON.stringify({slot:[r.x,r.y,r.width,r.height],native:n.rect,visible:n.visible,viewport:[innerWidth,innerHeight]})}`);
  };
  const expectCounts=async(label:string,want:{restoreHits:number;connects:number;navigations:number})=>{const [s,n]=await Promise.all([stats(),mine()]);const got={restoreHits:s.restoreHits,connects:s.connects,navigations:n.readiness.navigations};if(JSON.stringify(got)!==JSON.stringify(want))throw Error(`${label}: ${JSON.stringify({want,got})}`);};
  const chooseSaved=async()=>{
   const history=await wait(()=>document.querySelector<HTMLDetailsElement>('[data-testid=workroom-browser-recoveries]'));history.open=true;
   (await wait(()=>history.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-recover]'))).click();if(history.open)throw Error('Cold recovery history did not collapse');
   const input=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,restoreUrl.replace(/^http:\/\//,''));input.dispatchEvent(new Event('input',{bubbles:true}));
   await button('owned-browser-open');
  };
  // Samples each 100ms poll until connected: a slow document must show `loading` and never an error.
  const watchUntilConnected=async(label:string)=>{let loading=false;await wait(()=>{if(stage()==='loading')loading=true;if(alert())throw Error(`${label}: ${alert()!.textContent}`);return connected();});return loading;};
  await wait(()=>document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'));await toggle();await chooseSaved();
  if(ctx.mode==='cold'){
   const sawLoading=await watchUntilConnected('Cold recovery failed');
   // Broker attachment can precede the layout effect that shows the native view.
   // Wait for the same profile, target and visibility that we assert below.
   await until('Cold recovery never showed its exact saved native profile',async()=>{const s=await mine();return s.profileKey===ctx.restoreProfileKey&&s.visible&&!!s.targetId;});
   const s=await mine();
   if(s.profileKey!==ctx.restoreProfileKey||!s.visible||!s.targetId)throw Error('Cold recovery selected the wrong profile or hid the native view');
   const state=JSON.parse((await ask('/qa-human',{operation:'state',sessionId:s.sessionId,pageId:s.targetId})).value);
   if(!state.cookie.includes('atz-role=one')||state.storage!=='one')throw Error('Cold Chromium restart lost the saved profile');checks.push('a fresh app uses the production saved-task UI to restore the exact profile, visible native view, cookies and storage on the first attempt without reseeding');
   if((ctx.restoreDelayMs??0)>=1000&&!sawLoading)throw Error('A slow first document never showed its loading stage');
   await expectCounts('Cold recovery repeated a request',{restoreHits:1,connects:1,navigations:1});await inView('Cold recovery');
   checks.push(`the first document is requested once and connected once${ctx.restoreDelayMs?` after a ${ctx.restoreDelayMs}ms response shown as loading, never as an error,`:''} with the native view fully inside the window`);
   // Also restart the separate personal browser, using a page that does not create cookies or local storage.
   document.querySelector<HTMLDialogElement>('dialog')?.close();workroomRoot.unmount();
   const personalHost=document.createElement('div');personalHost.style.cssText='position:fixed;inset:0;display:flex;flex-direction:column;background:#fff;z-index:10000';document.body.append(personalHost);
   createRoot(personalHost).render(<BrowserHubPanel visible projects={[]} ports={[]} startWorkroom={async()=>{throw Error('unexpected Workroom start')}} openWorkroom={()=>{}}/>);
   await wait(()=>personalHost.querySelector('[data-testid="browser-hub-panel"]'));
   await openLinkedHub(personalHost,restoreUrl);
   const personal=await invoke<any>('workroom_browser_native',{sessionId:activeHubSession(),operation:'tabs'});
   const tab=personal.tabs.find((item:any)=>!item.closed);if(!tab||tab.profileKey!==linkedProfileKey)throw Error('Personal browser did not restore its own profile');
   const saved=JSON.parse((await ask('/qa-human',{operation:'state',sessionId:activeHubSession(),pageId:tab.targetId})).value);
   if(!String(saved.cookie).includes('atz-role=one')||saved.storage!=='one')throw Error('Personal browser lost its session cookie or local storage after restart');
   checks.push('selecting the same Chrome profile after a native app restart opens the linked CEF profile with the fixture session cookie and storage intact');
   await invoke('qa_finish',{report:{passed:true,checks,realAccounts:0,personalProfileAccess:false,coldRestart:true,restoreDelayMs:ctx.restoreDelayMs,readiness:s.readiness}});
  }else if(ctx.mode==='slow'){
   await wait(()=>stage()==='loading');
   // Another dialog only hides the page while it is open; the same request keeps loading.
   const overlay=document.createElement('dialog');overlay.textContent='Unrelated trusted confirmation';document.body.append(overlay);overlay.showModal();
   await until('Another dialog did not hide the loading page',async()=>!(await mine()).visible);overlay.close();overlay.remove();await until('The loading page did not return after the dialog',async()=>(await mine()).visible);
   if(stage()!=='loading'||alert())throw Error('Another dialog interrupted the loading request');
   // Another Workroom is shown while the document is still on its way; it arrives late and must not attach anywhere.
   await showSession(ctx.sibling.id);await wait(()=>!slot());
   await until('The late document never loaded',async()=>(await mine()).url===restoreUrl);await delay(500);
   if((await stats()).connects!==0||pageUrl())throw Error('A late document attached while another Workroom was shown');
   await showSession(ctx.session.id);await toggle();
   await watchUntilConnected('Returning to the original Workroom failed');await expectCounts('Returning re-navigated',{restoreHits:1,connects:1,navigations:1});await inView('After the late document');
   checks.push('another dialog and a Workroom switch during a slow first load neither fail nor navigate again; the late document connects only to its own Workroom once it is shown again');
   // Close the connected page, reopen the saved profile and collapse the browser while that document loads.
   await button('owned-browser-close');await closedToStart();await chooseSaved();await wait(()=>stage()==='loading');
   await button('workroom-browser-view-terminal');await wait(()=>!slot());await until('The collapsed document never loaded',async()=>(await mine()).url===restoreUrl);await delay(500);
   if((await stats()).connects!==1)throw Error('A collapsed browser connected while hidden');
   await toggle();await watchUntilConnected('Expanding after a collapsed load failed');await expectCounts('Expanding re-navigated',{restoreHits:2,connects:2,navigations:1});await inView('After expanding');
   checks.push('closing a connected page and reopening its saved profile navigates once; collapsing during the slow load and expanding again finishes only the connect');
   // Close while the document is loading, then reopen at once: only the reopened request may connect.
   await button('owned-browser-close');await closedToStart();await chooseSaved();await wait(()=>stage()==='loading');
   await button('owned-browser-close');await closedToStart();const afterClose=await stats();
   await chooseSaved();await watchUntilConnected('Reopening after closing during a load failed');
   await delay(ctx.restoreDelayMs??0);const final=await stats();
   if(afterClose.connects!==2||final.connects!==3||final.restoreHits!==4||(await mine()).readiness.navigations!==1)throw Error(`Closing during a load leaked a connect or a navigation: ${JSON.stringify({afterClose,final})}`);
   await inView('After reopening');
   checks.push('closing during a slow load ends that request without a connect; only the reopened request connects');
   let conflict='';try{await invoke('workroom_browser_native',{sessionId:ctx.sibling.id,operation:'open',profileKey:ctx.restoreProfileKey});}catch(e){conflict=String(e);}
   if(!conflict.includes('already open in another Workroom'))throw Error(`A second Workroom opened the same saved profile: ${conflict}`);
   if(!connected())throw Error('The refused second open disturbed the first Workroom');await inView('After a refused second open');
   checks.push('a second Workroom cannot open a saved profile that is already open, and the first page stays connected and visible');
   await invoke('qa_finish',{report:{passed:true,checks,realAccounts:0,personalProfileAccess:false,coldRestart:true}});
  }else{
   // Every target discovery reply is dropped: after the bounded probes this is a lost reply, not a slow page.
   const failed=await wait(()=>document.querySelector('[data-testid=owned-browser-error][data-failure="target-lost"]'));
   const lost=await mine();if(lost.targetId||lost.readiness.targetResults!==0||lost.readiness.targetProbes!==16||lost.url!==restoreUrl)throw Error(`Unexpected lost-target state: ${JSON.stringify(lost.readiness)}`);
   await expectCounts('A lost target reply re-sent work',{restoreHits:1,connects:0,navigations:1});await inView('After the lost-target error');
   checks.push('a lost target reply is reported after the bounded probes while the loaded page stays visible inside the window');
   await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-keep-target-replies'});
   (await wait(()=>failed.querySelector<HTMLButtonElement>('[data-testid=owned-browser-retry-connect]'))).click();await wait(()=>!alert());
   await watchUntilConnected('Retrying the connect failed');await expectCounts('Retrying re-navigated',{restoreHits:1,connects:1,navigations:1});await inView('After retrying');
   checks.push('retrying re-arms only target discovery and connects without navigating again');
   await invoke('qa_finish',{report:{passed:true,checks,realAccounts:0,personalProfileAccess:false,coldRestart:true}});
  }
 }else{
 await wait(()=>document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'));checks.push('production Workroom renders output from an actual isolated PTY');
 (await wait(()=>document.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-toggle]'))).click();
 const input=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!;setter.call(input,ctx.fixtureUrl.replace(/^http:\/\//,''));input.dispatchEvent(new Event('input',{bubbles:true}));
 await button('owned-browser-open');await wait(()=>document.querySelector('[data-testid=owned-browser-slot]'));
 const draft=await wait(()=>document.querySelector<HTMLTextAreaElement>('[data-testid=workroom-command-composer] textarea')),personDraft='이 페이지에서 확인한 내용을 정리해 주세요. 아직 보내지 않은 사람의 초안';
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(draft,personDraft);draft.dispatchEvent(new Event('input',{bubbles:true}));await delay(100);
 const base=await handoff(),workspaceId=base.workspaceId;await wait(()=>document.querySelector('[data-testid=workroom-browser-observation]')?.textContent?.includes('NO_TAURI_IPC'));if(input.value!==ctx.fixtureUrl)throw Error('Human address input did not retain the normalized local origin');if(draft.value!==personDraft)throw Error('Handoff changed the person\'s unsent draft');checks.push('a scheme-less human address opens the exact local origin in real CEF without Tauri IPC; one handoff resumes and grants once through the production composer chip while preserving the person\'s draft');
 let r=await ask('/qa-agent',{...base,operation:'observe'});
 for(let i=0;i<100;i++){const opening=await invoke<{preparing?:boolean}>('workroom_browser_native',{sessionId:ctx.sibling.id,operation:'open'});if(!opening.preparing)break;await delay(100);}await invoke('workroom_browser_native',{sessionId:ctx.sibling.id,operation:'navigate',url:ctx.fixtureUrl+'?role=two'});await delay(500);
 r=await ask('/qa-agent',{...base,operation:'observe'});if(!r.workspace.observation.text.includes('cookie=atz-role=one storage=one'))throw Error('Native request contexts share cookies or storage');checks.push('separate Workroom Chromium profiles isolate same-origin cookies and storage');
 const ownedPages=await ask('/api/agent-runtime/workroom-browser',{operation:'pages',workspaceId});if(ownedPages.pages.length!==1)throw Error('Another Workroom native tab was exposed');checks.push('owned adapter exposes only the exact native target, excluding other Workroom pages');
 r=await ask('/qa-agent',{...base,operation:'fill',selector:'#draft',text:'native agent 한글',requestId:'native_fill_001',observationId:r.workspace.observation.id});
 if(!r.workspace.observation.text.includes('native agent 한글'))throw Error('Native CEF fill missing');checks.push('bounded agent input reaches the embedded Chromium renderer');
 // P1: the same page's cross-origin frame (its own iframe target) and open shadow root, a frame fill, and a capture.
 r=await ask('/qa-agent',{...base,operation:'observe'});const frame=r.workspace.observation.frames?.find((f:any)=>f.crossOrigin&&f.text.includes('Native cross frame'));
 if(!frame||!r.workspace.observation.elements.some((e:any)=>e.selector==='#frame-field'&&e.frame===frame.ref))throw Error(`Native CEF cross-origin frame not observed: ${JSON.stringify({frames:r.workspace.observation.frames,unobservable:r.workspace.observation.unobservable})}`);
 if(!r.workspace.observation.elements.some((e:any)=>e.shadow&&e.selector.endsWith('>>> #shadow-field')))throw Error('Native CEF open shadow root not observed');
 r=await ask('/qa-agent',{...base,operation:'fill',selector:'#frame-field',frame:frame.ref,text:'native frame 한글',requestId:'native_frame_fill_001',observationId:r.workspace.observation.id});
 if(!r.workspace.observation.frames?.some((f:any)=>f.text.includes('frame:native frame 한글')))throw Error('Native CEF frame fill missing');
 const shot=await ask('/qa-agent',{...base,operation:'screenshot'});if(shot.screenshot?.mimeType!=='image/jpeg'||!(shot.screenshot.width>0)||!(shot.screenshot.data.length>100))throw Error(`Native CEF screenshot missing: ${JSON.stringify(shot).slice(0,300)}`);
 checks.push('real CEF observes a cross-origin frame and an open shadow root, a frame fill reaches its renderer and the visible page is captured');
 const native=await invoke<{human:boolean;visible:boolean;rect:number[];windowRect:number[]}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});if(native.human)throw Error('Native page accepts human input during agent ownership');if(!native.visible)throw Error('Native CEF view is hidden despite its visible Workroom slot');
 const beforeLostTarget=await invoke<{targetId:string;url:string}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-forget-target'});let targetRecovered=false;for(let i=0;i<30;i++){const probe=await invoke<{targetId:string;url:string}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});if(probe.targetId===beforeLostTarget.targetId&&probe.url===beforeLostTarget.url){targetRecovered=true;break;}await delay(100);}if(!targetRecovered)throw Error('Lost native target discovery reply never recovered');checks.push('a lost native target discovery reply recovers the exact page without replaying navigation');
 const expected=document.querySelector('[data-testid=owned-browser-slot]')!.getBoundingClientRect();if(native.rect.length!==4||[expected.x,expected.y,expected.width,expected.height].some((n,i)=>{const actual=native.rect[i];return actual===undefined||!Number.isFinite(actual)||Math.abs(n-actual)>1;}))throw Error(`Native pane does not align with the trusted slot: ${JSON.stringify({expected:[expected.x,expected.y,expected.width,expected.height],actual:native.rect})}`);
 const zoom=native.windowRect[4];if(native.windowRect.length!==5||zoom===undefined||!Number.isFinite(zoom)||zoom<=0||[expected.x,expected.y,expected.width,expected.height].some((n,i)=>{const actual=native.windowRect[i];return actual===undefined||!Number.isFinite(actual)||Math.abs(n*zoom-actual)>1;}))throw Error(`Native pane overlaps trusted UI in window coordinates: ${JSON.stringify({expected:[expected.x,expected.y,expected.width,expected.height],window:native.windowRect})}`);
 const expectVisibility=async(visible:boolean)=>{for(let i=0;i<60;i++){if((await invoke<{visible:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).visible===visible)return;await delay(50);}throw Error('Native modal visibility barrier did not settle');};
 const overlay=document.createElement('dialog');overlay.textContent='Unrelated trusted confirmation';document.body.append(overlay);overlay.showModal();await expectVisibility(false);overlay.close();overlay.remove();await expectVisibility(true);
 // DOM keyboard events exercise the production separators; the resulting rectangle and visibility come from real
 // CEF. Actual pointer capture/drag is covered separately by the browser layout regression, never faked here.
 const slotBox=()=>document.querySelector<HTMLElement>('[data-testid=owned-browser-slot]')!.getBoundingClientRect();
 const widthHandle=await wait(()=>document.querySelector<HTMLElement>('[data-testid=workroom-browser-divider]')),heightHandle=await wait(()=>document.querySelector<HTMLElement>('[data-testid=workroom-browser-height-divider]'));
 const resizeState=()=>{const r=slotBox(),p=document.querySelector<HTMLElement>('[data-testid=workroom-browser-panel]')!.getBoundingClientRect(),range=(el:HTMLElement)=>({low:Number(el.getAttribute('aria-valuemin')),high:Number(el.getAttribute('aria-valuemax')),current:Number(el.getAttribute('aria-valuenow')),disabled:el.getAttribute('aria-disabled')==='true'});return {slot:{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom},panel:{width:p.width,height:p.height},width:range(widthHandle),height:range(heightHandle),viewport:[innerWidth,innerHeight],layout:layoutDiagnostics()};};
 await settle('Native default size',layoutSignature);const originalSize=resizeState();
 const assertFloorInView=(label:string)=>{const state=resizeState(),outside=clippedParts();if(state.slot.height<200||outside.length)throw Error(`${label}: the native page is not above its 200px floor with its trusted frame fully in view inside every clipping box: ${JSON.stringify({outside,baseline:originalSize,changed:state})}`);};
 await probe('default');assertFloorInView('Native default size');
 const resizeWait=async(label:string,before:ReturnType<typeof resizeState>,fn:()=>boolean)=>{for(let i=0;i<100;i++){if(fn())return;await delay(50);}throw Error(`${label}: ${JSON.stringify({baseline:before,changed:resizeState()})}`);};
 const key=(el:HTMLElement,key:string)=>{el.focus();el.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));};
 const realFrame=async()=>{let native:unknown;for(let i=0;i<100;i++){const s=await invoke<{visible:boolean;rect:number[]}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'}),r=slotBox();native=s;if(s.visible&&s.rect.length===4&&[r.x,r.y,r.width,r.height].every((n,j)=>Math.abs(n-s.rect[j]!)<1))return;await delay(50);}throw Error(`Real CEF did not follow keyboard resize: ${JSON.stringify({baseline:originalSize,changed:resizeState(),native})}`);};
 await realFrame();
 // The original 800px viewport can use all available height for the protected 200px page. A zero range must
 // disable the handle and preserve its size; it is not evidence that a 40px resize should be possible here.
 if(originalSize.height.high<=originalSize.height.low){
  if(!originalSize.height.disabled)throw Error(`A native height handle with no range stayed enabled: ${JSON.stringify(originalSize)}`);
  key(heightHandle,'Home');key(heightHandle,'End');await delay(100);
  if(Math.abs(slotBox().height-originalSize.slot.height)>1)throw Error(`A disabled native height handle changed its page: ${JSON.stringify({baseline:originalSize,changed:resizeState()})}`);await realFrame();
 }else if(originalSize.height.disabled)throw Error(`A native height handle with an available range stayed disabled: ${JSON.stringify(originalSize)}`);
 // Prove both real CEF axes with enough space, independently of the original window's minimum. Native window
 // units differ from CSS pixels at QA's zoom: preserve its actual logical width and restore PhysicalSize.
 const qaWindow=getCurrentWindow(),originalWindowSize=await qaWindow.innerSize(),scale=await qaWindow.scaleFactor(),logical=originalWindowSize.toLogical(scale);
 try{
  await qaWindow.setSize(new LogicalSize(logical.width,logical.height+400));
  await resizeWait('The QA window did not expose additional CSS height',originalSize,()=>innerHeight>=originalSize.viewport[1]!+200);await settle('Expanded native default size',layoutSignature);await realFrame();await probe('expanded');assertFloorInView('Expanded native default size');
  const expandedSize=resizeState();key(widthHandle,'Home');await resizeWait('Horizontal keyboard resize did not move 40px',expandedSize,()=>slotBox().width-expandedSize.slot.width>=40);await realFrame();
  // Width changes can shorten the trusted controls; wait for their actual reflow before measuring height.
  await settle('Horizontal keyboard resize',layoutSignature);
  const heightBefore=resizeState(),available=heightBefore.height.high-heightBefore.height.low;
  if(!Number.isFinite(available)||available<40||heightBefore.height.disabled)throw Error(`The expanded native window has no 40px height range: ${JSON.stringify({baseline:expandedSize,changed:heightBefore,available,required:40})}`);
  key(heightHandle,'Home');await resizeWait('Height Home did not reach its minimum panel height',heightBefore,()=>Math.abs(resizeState().panel.height-resizeState().height.low)<=2);await settle('Minimum manual native height',layoutSignature);await probe('minimum-manual');assertFloorInView('Minimum manual native height');await realFrame();
  const minimumHeight=resizeState();key(heightHandle,'End');await resizeWait('Height End did not reach its maximum panel height',minimumHeight,()=>Math.abs(resizeState().panel.height-resizeState().height.high)<=2);await realFrame();
  await settle('Maximum manual native height',layoutSignature);await probe('maximum-manual');const maximumHeight=resizeState();if(maximumHeight.slot.height-minimumHeight.slot.height<40)throw Error(`Native vertical change did not move 40px: ${JSON.stringify({baseline:heightBefore,minimum:minimumHeight,changed:maximumHeight,available,required:40})}`);assertFloorInView('Maximum manual native height');
 }finally{
  widthHandle.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));heightHandle.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
  await qaWindow.setSize(originalWindowSize);
  await resizeWait('Original QA viewport and default size were not restored',originalSize,()=>innerWidth===originalSize.viewport[0]&&innerHeight===originalSize.viewport[1]&&Math.abs(slotBox().width-originalSize.slot.width)<=2&&Math.abs(slotBox().height-originalSize.slot.height)<=2);await settle('Restored native default size',layoutSignature);await realFrame();await probe('restored');assertFloorInView('Restored native default size');
 }
 checks.push('native view stays visible in the actual Workroom modal, hides behind another dialog, locks human input during agent ownership and follows both keyboard resize axes before restoring its default size');
 await button('workroom-browser-view-terminal');await wait(()=>!document.querySelector('[data-testid=owned-browser-slot]'));r=await ask('/qa-agent',{...base,operation:'observe'});if(!r.workspace.observation.text.includes('native agent 한글'))throw Error('Hidden page lost state');checks.push('hiding the browser preserves the document and agent work');
 (await wait(()=>document.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-toggle]'))).click();await button('workroom-browser-take');
 let refused=false;try{await ask('/qa-agent',{...base,operation:'observe'});}catch{refused=true;}if(!refused)throw Error('Old grant survived takeover');checks.push('human takeover revokes the old agent grant');
 const unlocked=await invoke<{human:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});if(!unlocked.human)throw Error('Native page still locked after takeover');checks.push('native input unlock happens after broker takeover settles');
 // P1 step 2: this Workroom's own tabs. The person opens a second built-in tab and a page in it; it joins the Workroom's
 // set. The AI lists exactly these two tabs (never the sibling Workroom's page), switches to the first and the screen
 // follows. Closing the second tab takes it out of the set before its page closes.
 type NativeTabs={tabs:{tab:string;targetId:string|null;closed:boolean;visible:boolean}[]};
 const nativeTabs=async()=>(await invoke<NativeTabs>('workroom_browser_native',{sessionId:ctx.session.id,operation:'tabs'})).tabs.filter(t=>!t.closed);
 const hostState=async()=>(await ask('/api/agent-runtime/workroom-browser',{operation:'status',workspaceId})).workspace;
 const siblingTarget=(await invoke<{targetId:string}>('workroom_browser_native',{sessionId:ctx.sibling.id,operation:'status'})).targetId;
 // The new tab is on screen and ready for an address once its request has finished (a status poll may list it sooner).
 // The browser was collapsed and shown again above, so its address field is a new element.
 await button('owned-browser-new-tab');const address=await wait(()=>{const field=document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]');return document.querySelectorAll('[data-testid=owned-browser-tabs] button[data-tab]').length===2&&document.querySelector('[data-testid=owned-browser-slot]')?.getAttribute('data-tab')!=='main'&&!document.querySelector('[data-testid=owned-browser-stage]')&&field&&!field.disabled?field:null;});
 setter.call(address,new URL('/native-tab',ctx.fixtureUrl).href);address.dispatchEvent(new Event('input',{bubbles:true}));await button('owned-browser-open');
 // Under load the set can list both tabs a poll before the active page moves to the new one: wait for both (bounded).
 for(let i=0;i<100;i++){const w=await hostState();if(w.tabs?.length===2&&String(w.page?.url??'').endsWith('/native-tab'))break;await delay(100);}
 const joined=await hostState(),own=await nativeTabs(),second=own.find(t=>t.tab!=='main'),first=own.find(t=>t.tab==='main');
 if(joined.tabs?.length!==2||own.length!==2||!second||!first||!own.every(t=>joined.tabs.some((p:any)=>p.id===t.targetId))||joined.page?.id!==second.targetId)throw Error(`The second built-in tab did not join this Workroom's set: ${JSON.stringify({joined:joined.tabs,own})}`);
 checks.push("a second built-in tab the person opens joins only this Workroom's own tab set once its page loads");
 const tabAccess=await handoff();await wait(()=>document.querySelector('[data-testid=workroom-browser-observation]')?.textContent?.includes('Native tab two'));
 if(tabAccess.workspaceId!==workspaceId)throw Error('The second handoff escaped its original Workroom workspace');
 const listed=await ask('/qa-agent',{...tabAccess,operation:'tabs'}),ids=(listed.workspace.tabs??[]).map((p:any)=>p.id).sort();
 if(JSON.stringify(ids)!==JSON.stringify(own.map(t=>t.targetId).sort())||!siblingTarget||ids.includes(siblingTarget))throw Error(`Agent tabs are not exactly this Workroom's own: ${JSON.stringify({ids,own,siblingTarget})}`);
 let crossed=false;try{await ask('/qa-agent',{...tabAccess,operation:'switch-tab',tab:siblingTarget});}catch{crossed=true;}if(!crossed)throw Error("An agent switched to another Workroom's native tab");
 r=await ask('/qa-agent',{...tabAccess,operation:'switch-tab',tab:first.targetId});if(r.workspace.page?.id!==first.targetId||!r.workspace.observation?.text.includes('Native Workroom'))throw Error('Agent switch-tab did not observe the first tab');
 for(let i=0;;i++){const now=await nativeTabs();if(document.querySelector('[data-testid=owned-browser-slot]')?.getAttribute('data-tab')==='main'&&now.find(t=>t.tab==='main')?.visible&&!now.find(t=>t.tab===second.tab)?.visible)break;if(i===100)throw Error(`The page on screen did not follow the agent's tab: ${JSON.stringify(now)}`);await delay(100);}
 checks.push("the AI lists exactly this Workroom's two tabs, cannot name another Workroom's page, and the page on screen follows its switch-tab");
 await button('workroom-browser-take');
 const closeSecond=await wait(()=>{
  const tab=document.querySelector(`[data-testid=owned-browser-tab][data-tab="${second.tab}"]`);
  const item=document.querySelector(`[data-testid=owned-browser-tab-item][data-tab-key="${second.tab}"]`)??tab?.parentElement;
  return item?.querySelector<HTMLButtonElement>('[data-testid=owned-browser-tab-close]:not(:disabled)');
 });closeSecond.click();
 for(let i=0;;i++){const now=await nativeTabs(),w=await hostState();if(now.length===1&&now[0]?.tab==='main'&&w.tabs?.length===1&&w.page?.id===first.targetId)break;if(i===100)throw Error(`Closing the second tab did not leave the set: ${JSON.stringify({now,tabs:w.tabs})}`);await delay(100);}
 if(!(await invoke<{human:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).human)throw Error('Native page locked after the person closed a tab');
 checks.push("closing the second tab takes it out of this Workroom's set and closes only that native page");
 if(!document.querySelector('.xterm-rows')?.textContent?.includes('REAL_PTY_READY'))throw Error('Terminal lost');if(document.querySelector<HTMLTextAreaElement>('[data-testid=workroom-command-composer] textarea')?.value!==personDraft)throw Error('Person draft lost');await wait(()=>document.querySelector('[data-testid=workroom-browser-handoff-chip][data-state=expired]'));const issued=await browserState();if(issued.resume!==2||issued.grant!==2)throw Error('A handoff was automatically replayed');assertPrivateAccess();checks.push('the real terminal and unsent person draft remain mounted; takeover expires the actual C4 composer chip without persisting or exposing access');
 // F11 (2026-11-30): AI background tabs in real CEF. After one UI handoff the AI opens two hidden tabs of its own inside
 // the handed-over origin: native creates locked `ai<n>` views that never come on screen, the person's tab stays visible
 // and the strip labels them 「AI」. The AI reads and fills one while the screen stays, closes both, and the lease stays
 // until the person takes control; after that nothing opens.
 {
  const shownTab=()=>document.querySelector('[data-testid=owned-browser-slot]')?.getAttribute('data-tab');
  const agentAccess=await handoff();const home=(await nativeTabs()).find(t=>t.visible)?.tab;if(home!=='main'||shownTab()!=='main')throw Error(`The person's tab was not on screen before the AI tabs: ${JSON.stringify(await nativeTabs())}`);
  const one=await ask('/qa-agent',{...agentAccess,operation:'open-tab',url:new URL('/native-tab?ai=1',ctx.fixtureUrl).href,requestId:'native_agent_tab_open_1'});
  const two=await ask('/qa-agent',{...agentAccess,operation:'open-tab',url:new URL('/native-tab?ai=2',ctx.fixtureUrl).href,requestId:'native_agent_tab_open_2'});
  if(one.workspace.receipt?.state!=='completed'||two.agentTabs?.length!==2||two.workspace.page?.id!==first.targetId)throw Error(`AI tabs did not open in the background: ${JSON.stringify({one:one.agentTabs,two:two.agentTabs,page:two.workspace.page?.id})}`);
  let mine:NativeTabs['tabs']=[];
  for(let i=0;;i++){mine=await nativeTabs();const ai=mine.filter(t=>/^ai\d+$/.test(t.tab));if(ai.length===2&&ai.every(t=>!t.visible&&!!t.targetId&&two.agentTabs.includes(t.targetId))&&mine.find(t=>t.tab==='main')?.visible&&shownTab()==='main'&&document.querySelectorAll('[data-testid=owned-browser-tab-item][data-agent-tab]').length===2)break;if(i===100)throw Error(`AI tabs were not hidden native views labelled in the strip: ${JSON.stringify({mine,shown:shownTab()})}`);await delay(100);}
  if((await invoke<{human:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).human)throw Error('Opening AI tabs unlocked the person\'s page');
  checks.push('the AI opens two background tabs inside the handed-over origin as hidden locked native views; the person\'s tab stays on screen and the strip labels them AI');
  const target=two.agentTabs[1];
  r=await ask('/qa-agent',{...agentAccess,operation:'switch-tab',tab:target});
  if(r.workspace.page?.id!==target||!r.workspace.observation?.text.includes('Native tab two'))throw Error(`The AI could not read its hidden tab: ${JSON.stringify(r.workspace.observation?.text?.slice(0,200))}`);
  r=await ask('/qa-agent',{...agentAccess,operation:'fill',selector:'#tab-field',text:'ai background 한글',requestId:'native_agent_tab_fill_1',observationId:r.workspace.observation.id});
  if(r.workspace.receipt?.state!=='completed')throw Error(`Filling the hidden AI tab failed: ${JSON.stringify(r.workspace.receipt)}`);
  r=await ask('/qa-agent',{...agentAccess,operation:'observe'});if(!r.workspace.observation?.text.includes('echo:ai background 한글'))throw Error('The hidden AI tab lost its filled value');
  await delay(300);mine=await nativeTabs();if(shownTab()!=='main'||!mine.find(t=>t.tab==='main')?.visible||mine.some(t=>/^ai\d+$/.test(t.tab)&&t.visible))throw Error(`The screen followed the AI onto its own tab: ${JSON.stringify(mine)}`);
  checks.push('the AI switches to, reads and fills its hidden tab while the screen keeps the person\'s tab');
  for(const tab of two.agentTabs)r=await ask('/qa-agent',{...agentAccess,operation:'close-tab',tab});
  if(r.workspace.page?.id!==first.targetId||r.agentTabs||r.workspace.owner!=='agent')throw Error(`Closing the AI tabs did not return to the person's tab with the lease kept: ${JSON.stringify({page:r.workspace.page?.id,agentTabs:r.agentTabs,owner:r.workspace.owner})}`);
  for(let i=0;;i++){mine=await nativeTabs();if(mine.length===1&&mine[0]?.tab==='main'&&mine[0].visible&&!document.querySelector('[data-testid=owned-browser-tab-item][data-agent-tab]'))break;if(i===100)throw Error(`AI tabs stayed open: ${JSON.stringify(mine)}`);await delay(100);}
  r=await ask('/qa-agent',{...agentAccess,operation:'observe'});if(r.workspace.owner!=='agent')throw Error('Closing AI tabs ended the lease');
  checks.push('the AI closes its own tabs: only those native views close and the lease stays on the person\'s tab');
  await button('workroom-browser-take');
  for(let i=0;!(await invoke<{human:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).human;i++){if(i===100)throw Error('Native page stayed locked after takeover');await delay(100);}
  let opened=false;try{await ask('/qa-agent',{...agentAccess,operation:'open-tab',url:new URL('/native-tab?ai=3',ctx.fixtureUrl).href,requestId:'native_agent_tab_open_3'});opened=true;}catch{}
  await delay(300);if(opened||(await nativeTabs()).some(t=>/^ai\d+$/.test(t.tab)))throw Error('An AI tab opened after the person took control');
  checks.push('after the person takes control the old grant opens no AI tab');
 }
 const status=()=>invoke<{sessionId:string;targetId:string;human:boolean;popupCount:number;downloads:number;uploads:number;closed:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});
 const human=async(operation:string,native?:Awaited<ReturnType<typeof status>>)=>{const selected=native??await status();return ask('/qa-human',{operation,sessionId:selected.sessionId,pageId:selected.targetId});};
 const until=async(fn:()=>Promise<boolean>)=>{for(let i=0;i<100;i++){if(await fn())return;await delay(100);}throw Error('Native popup/file journey timed out');};
 // AI browser actions in real CEF (2026-11-30): type, press, navigate, who caused a navigation, the takeover listener in a
 // new document and its cross-site iframe, and the sensitive-action gate. Each step uses a real UI handoff; the person's
 // own navigation (native, unlocked) opens the start page. The tab ends on the fixture page, owned by the person.
 {
  const agentA=new URL('/agent-a',ctx.fixtureUrl).href,agentB=new URL('/agent-b',ctx.fixtureUrl).href,crossB=agentB.replace('//127.0.0.1:','//localhost:');
  type AgentValues={input:string|null;area:string|null;editable:string|null;keys:string[]|null;active:string|null;paid:number;posted:number;hasFocus:boolean;path:string};
  const values=async():Promise<AgentValues>=>JSON.parse((await human('agent-values')).value);
  const stats=async()=>(await ask('/qa-human',{operation:'stats'})) as {frameRequested:number;requestedPaths:Record<string,number>};
  const nativeUrl=async()=>(await invoke<{url:string}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).url;
  const longUntil=async(label:string,fn:()=>Promise<boolean>,ms=20000)=>{const end=Date.now()+ms;for(;;){if(await fn())return;if(Date.now()>end)throw Error(label);await delay(100);}};
  const personOpens=async(url:string)=>{
   await longUntil('The person never got the page back',async()=>(await status()).human&&(await hostState()).owner==='human');
   await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'navigate',url});
   await longUntil(`The person's navigation to ${url} did not settle`,async()=>(await nativeUrl())===url&&(await hostState()).page?.url===url);
  };
  // The full refusal (message and error code), never a thrown string that a pass could not tell apart.
  const refusal=async(body:Record<string,unknown>)=>{const r=await invoke<{status:number;body:any}>('agent_runtime_request',{path:'/qa-agent',method:'POST',body});if(r.status===200&&r.body?.success!==false)throw Error(`An agent request that had to be refused was accepted: ${JSON.stringify({...body,grant:undefined})}`);return {error:String(r.body?.error??''),code:String(r.body?.code??'')};};
  let access:BrowserAccess,o:any;
  const agent=async(body:Record<string,unknown>)=>{o=await ask('/qa-agent',{...access,...body});return o;};
  const observe=async()=>{await agent({operation:'observe'});if(!o.workspace.observation)throw Error('Observe returned no observation');return o.workspace.observation.id as string;};
  const element=(selector:string)=>o.workspace.observation?.elements.find((e:any)=>e.selector===selector);
  const held=async(label:string)=>{const w=await hostState();if(w.owner!=='agent'||w.epoch!==access.epoch)throw Error(`${label}: the AI lost the page: ${JSON.stringify({owner:w.owner,epoch:w.epoch,granted:access.epoch})}`);};
  const handedBack=async(label:string)=>{
   await longUntil(`${label}: control did not return to the person`,async()=>(await hostState()).owner==='human',10000);
   const old=await refusal({...access,operation:'observe'});if(!old.error)throw Error(`${label}: the old grant still works`);
  };

  await personOpens(agentA);access=await handoff();
  // 1. type: committed text, Hangul syllables whole, into an input, a textarea and a contenteditable region.
  const typed={'#ai-input':'한글 입력 확인 AI','#ai-area':'여러 줄 칸에 한글','#ai-editable':'편집 영역에 쓴 한글'};
  await observe();if(element('#ai-editable')?.role!=='textbox')throw Error(`The contenteditable region is not observed as a textbox: ${JSON.stringify(o.workspace.observation.elements)}`);
  let n=0;for(const [selector,text] of Object.entries(typed)){const id=await observe();await agent({operation:'type',selector,text,requestId:`native_ai_type_${++n}`,observationId:id});if(o.workspace.receipt?.state!=='completed')throw Error(`type ${selector} did not complete: ${JSON.stringify(o.workspace.receipt)}`);}
  let v=await values();
  if(v.input!==typed['#ai-input']||v.area!==typed['#ai-area']||v.editable!==typed['#ai-editable'])throw Error(`Typed text is not exact in the page: ${JSON.stringify(v)}`);
  if(v.keys?.length)throw Error(`type sent key events: ${JSON.stringify(v.keys)}`);await held('type');
  checks.push(`AI type inserts exact Hangul text through Input.insertText into an input, a textarea and a contenteditable textbox in real CEF (page document.hasFocus()=${v.hasFocus}), without key events, and keeps the lease`);
  // 2. press: allowlisted keys reach the page, each excused as the host's own; any other key is refused before sending.
  const pressed=['ArrowLeft','ArrowRight','Escape','Enter','Tab'];
  for(const key of pressed){const id=await observe();await agent({operation:'press',selector:'#ai-input',key,requestId:`native_ai_press_${key}`,observationId:id});if(o.workspace.receipt?.state!=='completed')throw Error(`press ${key} did not complete: ${JSON.stringify(o.workspace.receipt)}`);await held(`press ${key}`);}
  v=await values();if(JSON.stringify(v.keys)!==JSON.stringify(pressed)||v.active!=='ai-area')throw Error(`Pressed keys did not reach the page in order, or Tab did not move focus: ${JSON.stringify(v)}`);
  for(const key of ['a','F5','Meta']){const id=await observe(),refused=await refusal({...access,operation:'press',selector:'#ai-input',key,requestId:`native_ai_press_bad_${key}`,observationId:id});if(!/Invalid agent request/.test(refused.error))throw Error(`A non-allowlisted key was not refused by shape: ${JSON.stringify(refused)}`);}
  v=await values();if(v.keys?.length!==pressed.length)throw Error(`A refused key reached the page: ${JSON.stringify(v.keys)}`);await held('refused press');
  checks.push('AI press delivers ArrowLeft, ArrowRight, Escape, Enter and Tab to the real CEF page in order (Tab moves focus) without revoking the lease; a, F5 and Meta are refused and never reach the page');
  // 3. navigate inside the handed-over origin keeps the lease; another origin is refused before anything is sent.
  const page=async(label:string,title:string)=>{if(!o.workspace.observation?.text.includes(title))await observe();if(!o.workspace.observation?.text.includes(title))throw Error(`${label} did not show ${title}: ${o.workspace.observation?.text?.slice(0,200)}`);await held(label);};
  await agent({operation:'navigate',url:agentB,requestId:'native_ai_nav_b'});await page('navigate url','Agent page B');
  await agent({operation:'navigate',history:'back',requestId:'native_ai_nav_back'});await page('navigate back','Agent page A');
  await agent({operation:'navigate',history:'forward',requestId:'native_ai_nav_forward'});await page('navigate forward','Agent page B');
  await agent({operation:'navigate',history:'reload',requestId:'native_ai_nav_reload'});await page('navigate reload','Agent page B');
  if((await nativeUrl())!==agentB)throw Error(`The native page is not where the AI navigated: ${await nativeUrl()}`);
  const outside=await refusal({...access,operation:'navigate',url:crossB,requestId:'native_ai_nav_cross'});
  if(outside.code!=='origin-outside-grant')throw Error(`A navigation to another origin was not refused as outside the grant: ${JSON.stringify(outside)}`);
  await delay(500);if((await nativeUrl())!==agentB)throw Error('A refused cross-origin navigation still moved the page');await held('refused cross-origin navigation');
  checks.push('AI navigate to a same-origin address, back, forward and reload each load in real CEF and keep the lease; an address on another origin is refused as origin-outside-grant and the page stays');
  // 4a. The AI's own link click: a renderer-initiated navigation that keeps the lease only if CEF reports
  // Page.frameRequestedNavigation. Whatever CEF does, the result must be the designed one, and the check says which.
  await agent({operation:'navigate',url:agentA,requestId:'native_ai_nav_a'});await page('navigate to A','Agent page A');
  const requestedBefore=(await stats()).requestedPaths['/agent-b']??0,linkId=await observe();
  await agent({operation:'click',selector:'#ai-link',requestId:'native_ai_link_click',observationId:linkId});
  await longUntil('The AI link click did not open page B',async()=>(await nativeUrl())===agentB&&(await hostState()).page?.url===agentB,10000);await delay(300);
  const requested=((await stats()).requestedPaths['/agent-b']??0)-requestedBefore,afterLink=await hostState();
  if(requested>0){if(afterLink.owner!=='agent'||afterLink.epoch!==access.epoch)throw Error(`CEF reported Page.frameRequestedNavigation ${requested}x but the AI's own link click lost the lease`);}
  else{if(afterLink.owner==='agent')throw Error('Without Page.frameRequestedNavigation an AI link click kept the lease; the attribution rule was bypassed');access=await handoff();}
  checks.push(requested>0?`CEF delivers Page.frameRequestedNavigation for the AI's same-origin link click (${requested}x for /agent-b; it also reports iframe loads, which the host ignores by frame id), and the new document keeps the lease`:'CEF delivered no Page.frameRequestedNavigation for an AI link click; the new document handed control back to the person (fail-safe)');
  // 4b. A page script's redirect long after the AI's last action is not the AI's: it hands control back.
  const redirect=new URL('/agent-redirect?after=12000',ctx.fixtureUrl).href,scripted=new URL('/agent-b?from=script',ctx.fixtureUrl).href;
  await agent({operation:'navigate',url:redirect,requestId:'native_ai_nav_redirect'});await page('navigate to the redirect page','Agent redirect');
  await longUntil('The page script never redirected',async()=>(await nativeUrl())===scripted,25000);
  await handedBack('page-script redirect');
  checks.push('a same-origin page-script redirect 12 s after the AI\'s last action is not attributed to the AI: real CEF hands control back and the old grant is refused');
  // 5a. After an AI navigation the new document is watched from its first moment. The native lock stops the person's real
  // click while the AI holds the page (it only counts); a trusted key from another channel stands in for the person.
  await personOpens(agentA);access=await handoff();
  await agent({operation:'navigate',url:agentB,requestId:'native_ai_nav_watch'});await page('navigate to the watched page','Agent page B');
  const blockedBefore=(await invoke<{blockedInputs:number}>('workroom_browser_native',{sessionId:ctx.session.id,tab:'main',operation:'status'})).blockedInputs;
  await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-click'});await delay(300);
  if((await invoke<{blockedInputs:number}>('workroom_browser_native',{sessionId:ctx.session.id,tab:'main',operation:'status'})).blockedInputs!==blockedBefore+1)throw Error('A real click on the AI-held page was not stopped by the native lock');await held('natively blocked click');
  await human('trusted-key');await handedBack('trusted key in the new document');
  checks.push('after an AI navigation the new document\'s takeover listener is armed: a real click is stopped by the native lock, and a trusted key in that document hands control back');
  // 5b. The same for the new document's cross-site iframe: focus goes into it by the AI's own type, then a trusted key.
  await personOpens(agentA);access=await handoff();
  await agent({operation:'navigate',url:agentB,requestId:'native_ai_nav_frame'});await page('navigate to the framed page','Agent page B');
  let frameRef='';for(let i=0;i<30&&!frameRef;i++){await observe();frameRef=o.workspace.observation.frames?.find((f:any)=>f.crossOrigin&&o.workspace.observation.elements.some((e:any)=>e.selector==='#agent-frame-field'&&e.frame===f.ref))?.ref??'';if(!frameRef)await delay(200);}
  if(!frameRef)throw Error(`The new document's cross-site iframe was not observed: ${JSON.stringify(o.workspace.observation?.frames)}`);
  await agent({operation:'type',selector:'#agent-frame-field',frame:frameRef,text:'프레임 한글',requestId:'native_ai_type_frame',observationId:o.workspace.observation.id});
  if(!o.workspace.observation?.frames?.some((f:any)=>f.text.includes('frame:프레임 한글')))throw Error(`type did not reach the cross-site iframe: ${JSON.stringify(o.workspace.observation?.frames)}`);await held('type in the iframe');
  v=await values();if(v.active!=='agent-frame'||v.keys?.length)throw Error(`Focus is not inside the cross-site iframe: ${JSON.stringify(v)}`);
  await human('trusted-key');await handedBack('trusted key in the cross-site iframe');
  v=await values();if(v.keys?.length)throw Error(`The key reached the main document, so the iframe listener was not what revoked: ${JSON.stringify(v.keys)}`);
  checks.push('AI type reaches a cross-site iframe of a newly navigated document, and a trusted key inside that iframe (never seen by the main document) hands control back');
  // 6. The sensitive-action gate: 결제하기 waits for the person's 「허용」 in the real browser bar, then passes once.
  await personOpens(agentA);access=await handoff();
  let id=await observe();const pay={operation:'click',selector:'#ai-pay',requestId:'native_ai_pay',observationId:id};
  let paused=await refusal({...access,...pay});
  if(paused.code!=='needs-confirmation'||(await values()).paid!==0)throw Error(`A 결제하기 click was not paused before dispatch: ${JSON.stringify(paused)}`);
  await longUntil('The host did not ask the person to approve',async()=>(await hostState()).waiting?.approve?.requestId==='native_ai_pay',10000);
  // r5 (fix): the gate's bar keeps 「허용」 primary with exactly one 「직접 하기」 beside it (the gate asks nothing to answer;
  // 「직접 답하기」 never shows there), and the view switch shows the wait.
  await longUntil('The bar did not offer 직접 하기 beside 허용',async()=>{const bar=document.querySelector('[data-testid=workroom-browser-control]');
   return !!bar&&visible(bar.querySelector('[data-testid=workroom-browser-approve]'))&&[...bar.querySelectorAll<HTMLButtonElement>('button[data-action=take]')].filter(b=>visible(b)&&b.textContent?.trim()==='직접 하기').length===1
   &&![...bar.querySelectorAll<HTMLButtonElement>('button')].some(b=>b.textContent?.trim()==='직접 답하기');},10000);
  await longUntil('The view switch did not show the wait',async()=>visible(document.querySelector('[data-testid=workroom-browser-waiting-badge]')),10000);
  await button('workroom-browser-approve');
  await longUntil('Approval did not reach the host',async()=>!(await hostState()).waiting,10000);
  await longUntil('The waiting badge outlived the wait',async()=>!document.querySelector('[data-testid=workroom-browser-waiting-badge]'),10000);
  checks.push('r5: in real CEF the sensitive gate shows 「허용」 with one 「직접 하기」 (no 「직접 답하기」) and a waiting badge on the view switch, and the badge clears once the person allows');
  await agent(pay);if(o.workspace.receipt?.state!=='completed'||(await values()).paid!==1)throw Error(`The approved click did not run exactly once: ${JSON.stringify({receipt:o.workspace.receipt,values:await values()})}`);
  await agent(pay);if((await values()).paid!==1)throw Error('The approved click ran twice');await held('approved click');
  checks.push('the sensitive-action gate stops an AI 결제하기 click in real CEF before dispatch, shows 「허용」 in the browser bar, and the same request then runs exactly once');
  id=await observe();if(element('#ai-post-submit')?.role!=='button'||element('#ai-post-submit')?.name!=='게시하기')throw Error(`The submit input is not observed as a 게시하기 button: ${JSON.stringify(element('#ai-post-submit'))}`);
  paused=await refusal({...access,operation:'click',selector:'#ai-post-submit',requestId:'native_ai_post_click',observationId:id});
  if(paused.code!=='needs-confirmation')throw Error(`An <input type=submit value=게시하기> click was not paused: ${JSON.stringify(paused)}`);
  paused=await refusal({...access,operation:'press',selector:'#ai-post-text',key:'Enter',requestId:'native_ai_post_enter',observationId:id});
  if(paused.code!=='needs-confirmation')throw Error(`Enter in a form whose submit reads 게시하기 was not paused: ${JSON.stringify(paused)}`);
  v=await values();if(v.posted!==0||v.keys?.length)throw Error(`A paused submit reached the page: ${JSON.stringify(v)}`);
  await button('workroom-browser-take');await handedBack('take after a paused submit');
  checks.push('an <input type=submit value=게시하기> click and Enter in its form are both paused in real CEF; nothing is posted and the person takes control');
  // 6b. r8 (2026-12-01): files in real CEF. A download and an upload each wait for the person's 「허용」 in the real bar,
  // which shows the file's facts; the download lands in the session's own folder (never opened), and the upload reaches
  // the page's file field with the exact project file.
  {
   type Proof={saved:{path:string;content:string;mode:number;folderMode:number}[];hits:number;picks:number;uploadPath:string;outsidePath:string;upload:string;download:string;download2:string};
   const proof=async()=>(await ask('/qa-human',{operation:'file-proof'})) as Proof;
   const attached=async()=>String((await human('files-values')).value);
   const fact=(name:string)=>document.querySelector<HTMLElement>(`[data-testid=workroom-browser-wait-file-${name}]`)?.textContent?.trim()??'';
   const origin=new URL(ctx.fixtureUrl).origin;
   await personOpens(new URL('/agent-files',ctx.fixtureUrl).href);access=await handoff();
   let fid=await observe();
   if(element('#attach')?.role!=='file'||element('#get-file')?.role!=='a')throw Error(`The file field or the link is not observed: ${JSON.stringify(o.workspace.observation.elements)}`);
   // The AI's click on the link is refused natively (nothing is saved) and the next observation says so.
   // (The AI hears of it once, wherever it lands first: the click's own answer or a later look.)
   await agent({operation:'click',selector:'#get-file',requestId:'native_ai_file_click',observationId:fid});
   const toldOf=()=>!!o.workspace.observation?.blocked?.some((b:any)=>b.kind==='download'&&String(b.url).endsWith('/agent-file.csv'));
   if(!toldOf())await longUntil('The refused download never reached an observation',async()=>{await observe();return toldOf();},10000);
   if((await proof()).saved.length)throw Error('A download was saved before anyone allowed it');
   const dl={operation:'download',requestId:'native_ai_download_1'};
   let filePaused=await refusal({...access,...dl});
   if(filePaused.code!=='needs-confirmation')throw Error(`A download was not paused for the person: ${JSON.stringify(filePaused)}`);
   await longUntil('The host did not ask the person about the download',async()=>(await hostState()).waiting?.file?.requestId==='native_ai_download_1',10000);
   await longUntil('The bar did not show the download facts',async()=>visible(document.querySelector('[data-testid=workroom-browser-wait-file]'))&&visible(document.querySelector('[data-testid=workroom-browser-approve]'))
    &&fact('site')===origin&&fact('size')==='크기 모름'&&!document.querySelector('[data-testid=workroom-browser-wait-file-path]')
    &&!!document.querySelector('[data-testid=workroom-browser-control]')?.textContent?.includes('agent-file.csv'),10000);
   filePaused=await refusal({...access,...dl});if(filePaused.code!=='needs-confirmation'||(await proof()).saved.length)throw Error('Asking again without the person saved a file');
   await button('workroom-browser-approve');
   await longUntil('The download approval did not reach the host',async()=>!(await hostState()).waiting,10000);
   await agent(dl);
   let fileReceipt=o.workspace.receipt;if(fileReceipt?.state!=='completed'||fileReceipt.file?.kind!=='download')throw Error(`The approved download has no file receipt: ${JSON.stringify(fileReceipt)}`);
   await longUntil('The approved download was never saved',async()=>{await agent({operation:'receipt',requestId:'native_ai_download_1'});fileReceipt=o.workspace.receipt;if(fileReceipt.file?.status==='failed')throw Error('The approved download failed');return fileReceipt.file?.status==='saved';},20000);
   let disk=await proof();
   if(disk.saved.length!==1||disk.saved[0]!.path!==fileReceipt.file.path||disk.saved[0]!.content!==disk.download||disk.saved[0]!.mode!==0o600||disk.saved[0]!.folderMode!==0o700||!/\/workroom-browser-downloads\/[^/]+\/report\.csv$/.test(fileReceipt.file.path)||fileReceipt.file.name!=='report.csv'||fileReceipt.file.bytes!==new TextEncoder().encode(disk.download).length)
    throw Error(`The saved file is not the approved one: ${JSON.stringify({receipt:fileReceipt,disk:disk.saved})}`);
   await agent(dl);if((await proof()).saved.length!==1)throw Error('The same download request saved twice');await held('approved download');
   checks.push(`r8: in real CEF an AI download waits for 「허용」 in the bar (file name, site ${origin}, 「크기 모름」), then the native browser saves exactly that file once into the session's own folder (mode 600 in a 700 folder, ${fileReceipt.file.bytes} bytes, never opened) under the server's Content-Disposition name report.csv, and the receipt carries that path`);
   // r9: a second download in the same session, named by the address the AI was shown. The server names it report.csv
   // too, so it lands beside the first as «report (2).csv»: the first file is not replaced, and each was allowed on its own.
   fid=await observe();
   await agent({operation:'click',selector:'#get-file-2',requestId:'native_ai_file_click_2',observationId:fid});
   const secondBlocked=()=>o.workspace.observation?.blocked?.find((b:any)=>b.kind==='download'&&String(b.url).endsWith('/agent-file-2.csv'))?.url as string|undefined;
   let shown=secondBlocked();if(!shown)await longUntil('The second refused download never reached an observation',async()=>{await observe();shown=secondBlocked();return !!shown;},10000);
   const dl2={operation:'download',url:shown,requestId:'native_ai_download_2'};
   filePaused=await refusal({...access,...dl2});
   if(filePaused.code!=='needs-confirmation'||(await proof()).saved.length!==1)throw Error(`The second download was not paused for the person: ${JSON.stringify(filePaused)}`);
   await longUntil('The bar did not ask about the second download',async()=>(await hostState()).waiting?.file?.requestId==='native_ai_download_2'&&visible(document.querySelector('[data-testid=workroom-browser-approve]'))
    &&!!document.querySelector('[data-testid=workroom-browser-control]')?.textContent?.includes('agent-file-2.csv'),10000);
   await button('workroom-browser-approve');
   await longUntil('The second approval did not reach the host',async()=>!(await hostState()).waiting,10000);
   await agent(dl2);
   let secondReceipt=o.workspace.receipt;
   await longUntil('The second approved download was never saved',async()=>{await agent({operation:'receipt',requestId:'native_ai_download_2'});secondReceipt=o.workspace.receipt;if(secondReceipt.file?.status==='failed')throw Error('The second approved download failed');return secondReceipt.file?.status==='saved';},20000);
   disk=await proof();
   const byPath=new Map(disk.saved.map(f=>[f.path,f]));
   if(disk.saved.length!==2||secondReceipt.file.name!=='report (2).csv'||!secondReceipt.file.path.endsWith('/report (2).csv')||byPath.get(secondReceipt.file.path)?.content!==disk.download2||byPath.get(secondReceipt.file.path)?.mode!==0o600||byPath.get(fileReceipt.file.path)?.content!==disk.download)
    throw Error(`The second download did not land beside the first: ${JSON.stringify({receipt:secondReceipt,disk:disk.saved})}`);
   await held('second approved download');
   checks.push('r9: in real CEF a second AI download in the same session, named by the blocked address the AI was shown, waits for its own 「허용」 and lands beside the first as «report (2).csv» (the server named both report.csv); the first file is unchanged'); 
   // Upload: only the project file, shown with its exact path and size; the page's field receives it once.
   fid=await observe();disk=await proof();
   const outside=await refusal({...access,operation:'upload',selector:'#attach',path:disk.outsidePath,requestId:'native_ai_upload_out',observationId:fid});
   if(!outside.error.includes('project folder')||(await hostState()).waiting)throw Error(`A file outside the project was not refused outright: ${JSON.stringify(outside)}`);
   const up={operation:'upload',selector:'#attach',path:disk.uploadPath,requestId:'native_ai_upload_1',observationId:fid};
   filePaused=await refusal({...access,...up});
   if(filePaused.code!=='needs-confirmation'||(await attached())!=='none')throw Error(`An upload was not paused before it reached the page: ${JSON.stringify(filePaused)}`);
   await longUntil('The bar did not show the upload facts',async()=>visible(document.querySelector('[data-testid=workroom-browser-wait-file]'))&&fact('path')===disk.uploadPath&&fact('site')===origin&&/^\d+ B$/.test(fact('size')),10000);
   const staleDuringUpload=await refusal({...access,operation:'hover',selector:'#attach',requestId:'native_ai_upload_stale',observationId:'old-observation'});
   if(staleDuringUpload.code!=='stale-observation'||!staleDuringUpload.error.includes('Observe again')||
    (await hostState()).observation?.id!==fid||(await hostState()).waiting?.file?.requestId!==up.requestId)
    throw Error('A stale action replaced the observation used by a pending upload');
   await button('workroom-browser-approve');
   await longUntil('The upload approval did not reach the host',async()=>!(await hostState()).waiting,10000);
   await agent(up);
   const expected=`upload-proof.txt:${new TextEncoder().encode(disk.upload).length}:${disk.upload}`;
   await longUntil('The page never received the approved file',async()=>(await attached())===expected,10000);
   if(o.workspace.receipt?.state!=='completed'||o.workspace.receipt.file?.path!==disk.uploadPath)throw Error(`The upload receipt is wrong: ${JSON.stringify(o.workspace.receipt)}`);
   await agent(up);if((await attached())!==expected)throw Error('The same upload request changed the field again');await held('approved upload');
   // r9: an upload with no path. The bar offers 「파일 고르기」 (not 「허용」); pressing it runs the host's native chooser once,
   // and the file the person chose there (QA's chooser answers the file outside the project) is attached on the resend.
   fid=await observe();
   const pickUp={operation:'upload',selector:'#attach',requestId:'native_ai_upload_pick',observationId:fid};
   filePaused=await refusal({...access,...pickUp});
   if(filePaused.code!=='needs-confirmation'||!filePaused.error.includes('파일 고르기')||(await attached())!==expected)throw Error(`An upload without a path was not paused for the person's choice: ${JSON.stringify(filePaused)}`);
   await longUntil('The bar did not offer 「파일 고르기」',async()=>(await hostState()).waiting?.file?.pick===true&&visible(document.querySelector('[data-testid=workroom-browser-pick-file]'))&&!document.querySelector('[data-testid=workroom-browser-approve]'),10000);
   const picksBefore=(await proof()).picks;
   await button('workroom-browser-pick-file');
   await longUntil('The chosen file did not reach the host',async()=>!(await hostState()).waiting,10000);
   if((await proof()).picks!==picksBefore+1)throw Error('The native chooser did not run exactly once');
   await agent(pickUp);
   const chosenExpected='outside-proof.txt:7:outside';
   await longUntil('The page never received the chosen file',async()=>(await attached())===chosenExpected,10000);
   if(o.workspace.receipt?.state!=='completed'||o.workspace.receipt.file?.path!==disk.outsidePath)throw Error(`The chosen upload receipt is wrong: ${JSON.stringify(o.workspace.receipt)}`);
   await held('chosen upload');
   checks.push('r9: in real CEF an AI upload with no path offers 「파일 고르기」 in the bar; the native chooser runs once and the file the person chose outside the project reaches the page (name, size and content read back) with its path in the receipt'); 
   await button('workroom-browser-take');await handedBack('take after the file checks');
   checks.push('r8: real CEF refuses a file outside the project; a stale action preserves the pending upload observation, and the bar shows the exact path and size before one approved attachment with verified name, size and content');
  }
  // 7. F6–F10 (2026-11-30): rich-editor fill, a refused fill that opens no unknown receipt, the AI marker, scoped
  // observation on a 300-button page, JavaScript dialogs and a refused popup, each in real CEF.
  {
   const rich=new URL('/agent-rich',ctx.fixtureUrl).href;
   type RichValues={editor:string|null;echo:string|null;marker:boolean;alertDone:number;confirmed:string|null;popup:string|null;frameMarker:boolean|null;frameHeldMs:number|null};
   const rv=async():Promise<RichValues>=>JSON.parse((await human('rich-values')).value);
   await personOpens(rich);access=await handoff();
   // 7a. fill replaces a contenteditable region's whole content with exact Hangul (input events reach the page's editor).
   let rid=await observe();if(element('#rich-editor')?.role!=='textbox')throw Error(`The rich editor is not observed as a textbox: ${JSON.stringify(element('#rich-editor'))}`);
   await agent({operation:'fill',selector:'#rich-editor',text:'리치 편집기 한글',requestId:'native_rich_fill_1',observationId:rid});
   // The marker is on the page right after the action (drawn before dispatch, kept for 1.6 s), and the observation the
   // action returned does not contain its caption.
   let r=await rv();const markedNow=r.marker;
   if(o.workspace.receipt?.state!=='completed'||r.editor!=='리치 편집기 한글'||r.echo!=='echo:리치 편집기 한글')throw Error(`fill did not replace the rich editor exactly: ${JSON.stringify({receipt:o.workspace.receipt,values:r})}`);
   if(!markedNow)throw Error('The AI marker was not on the page right after the action');
   if(JSON.stringify(o.workspace.observation).includes('AI ·'))throw Error('An observation read the AI marker\'s caption');
   await held('rich fill');
   checks.push('AI fill replaces a contenteditable rich editor\'s content with exact Hangul in real CEF (the page\'s input listener sees it) with a completed receipt');
   // 7b. A role=textbox that is not editable cannot be filled: refused before any receipt, so writes stay open.
   rid=await observe();const refusedFill=await refusal({...access,operation:'fill',selector:'#rich-fake',text:'x',requestId:'native_rich_fake_1',observationId:rid});
   if(!/not a fillable/.test(refusedFill.error))throw Error(`A non-editable role=textbox fill was not refused as unfillable: ${JSON.stringify(refusedFill)}`);
   const noReceipt=await refusal({...access,operation:'receipt',requestId:'native_rich_fake_1'});if(!/Receipt not found/.test(noReceipt.error))throw Error(`A refused fill left a receipt: ${JSON.stringify(noReceipt)}`);
   await agent({operation:'fill',selector:'#rich-editor',text:'',requestId:'native_rich_fill_2',observationId:await observe()});
   r=await rv();if(o.workspace.receipt?.state!=='completed'||r.editor!=='')throw Error(`An empty fill after a refusal did not clear the editor: ${JSON.stringify({receipt:o.workspace.receipt,values:r})}`);
   checks.push('a fill on a non-editable role=textbox is refused in real CEF with no receipt, and the next write (an empty fill that clears the rich editor) is not blocked');
   // 7c. The marker leaves by itself, and an agent screenshot never carries it.
   await longUntil('The AI marker did not leave by itself',async()=>!(await rv()).marker,5000);
   await agent({operation:'click',selector:'#rich-noop',requestId:'native_rich_mark_1',observationId:await observe()});
   if(!(await rv()).marker)throw Error('The AI marker was not drawn for a click');
   await agent({operation:'screenshot'});if(!o.screenshot?.data)throw Error('No screenshot');if((await rv()).marker)throw Error('The AI marker was still on the page after the agent screenshot');
   checks.push(`the AI action marker (closed shadow root outside <body>, pointer-events off) is on the real CEF page during a fill and a click, absent from the observation text, gone after 1.6 s on its own, and removed before an agent screenshot`);
   // 7c′. An action in the cross-site frame draws the marker in that frame's document. The observation that follows runs
   // in a new isolated world of the frame, so it must still skip the marker (no closed-shadow-root entry for it), and an
   // agent screenshot removes it from the frame's own world long before its 1.6 s timer.
   let fref='';for(let i=0;i<30&&!fref;i++){await observe();fref=o.workspace.observation.frames?.find((f:any)=>f.crossOrigin&&o.workspace.observation.elements.some((e:any)=>e.selector==='#agent-frame-field'&&e.frame===f.ref))?.ref??'';if(!fref)await delay(200);}
   if(!fref)throw Error(`The rich page's cross-site iframe was not observed: ${JSON.stringify(o.workspace.observation?.frames)}`);
   await longUntil('The main-document marker did not leave before the frame action',async()=>!(await rv()).marker,5000);
   await agent({operation:'fill',selector:'#agent-frame-field',frame:fref,text:'프레임 표시',requestId:'native_rich_frame_mark',observationId:o.workspace.observation.id});
   const afterFrame=o.workspace.observation;
   if(o.workspace.receipt?.state!=='completed'||!afterFrame?.frames?.some((f:any)=>f.ref===fref&&f.text.includes('frame:프레임 표시')))throw Error(`The frame fill did not land: ${JSON.stringify({receipt:o.workspace.receipt,frames:afterFrame?.frames})}`);
   const spurious=(afterFrame.unobservable??[]).filter((u:any)=>u.frame===fref&&u.kind==='closed-shadow-root');
   if(spurious.length)throw Error(`The frame's AI marker was reported as an unobservable closed shadow root: ${JSON.stringify(spurious)}`);
   if(JSON.stringify(afterFrame).includes('AI ·'))throw Error('An observation read the frame marker\'s caption');
   await agent({operation:'screenshot'});if(!o.screenshot?.data)throw Error('No screenshot');
   await longUntil('The frame never reported its AI marker leaving',async()=>(await rv()).frameMarker===false,5000);
   const frameHeld=(await rv()).frameHeldMs;
   if(typeof frameHeld!=='number'||frameHeld>=1400)throw Error(`The frame's AI marker was not removed by the agent screenshot (it stayed ${frameHeld} ms; its own timer is 1600 ms)`);
   await held('frame marker');
   checks.push(`an AI fill in a cross-site iframe draws the marker in that frame in real CEF; the following observation (a fresh isolated world) reports no closed-shadow-root for it, and the agent screenshot removes it from the frame after ${frameHeld} ms (its own timer is 1600 ms)`);
   // 7d. Scoped observation: 300 buttons overflow the 80-element budget; a text filter and within find what is past it.
   rid=await observe();const whole=o.workspace.observation;
   if(!whole.truncated?.elements||whole.elements.some((e:any)=>e.selector==='#btn-250'))throw Error(`The 300-button page was not truncated before button 250: ${JSON.stringify(whole.truncated)}`);
   await agent({operation:'observe',textFilter:'항목 250'});let scoped=o.workspace.observation;
   if(!scoped.elements.some((e:any)=>e.selector==='#btn-250')||scoped.elements.length>3||scoped.elements.some((e:any)=>/secret/i.test(e.selector))||scoped.scope?.textFilter!=='항목 250')throw Error(`textFilter did not find button 250 alone (and never the password field): ${JSON.stringify(scoped.elements)}`);
   await agent({operation:'click',selector:'#btn-250',requestId:'native_rich_btn_250',observationId:scoped.id});
   if((await human('rich-picked')).value!=='250')throw Error('The button found through textFilter was not the one clicked');
   rid=await observe();await agent({operation:'observe',within:'#rich-form-name',observationId:rid});scoped=o.workspace.observation;
   const inForm=scoped.elements.map((e:any)=>e.selector).sort();
   if(JSON.stringify(inForm)!==JSON.stringify(['#rich-form-name','#rich-form-send'].sort())||scoped.text.includes('항목 1'))throw Error(`within did not read only the form around the field: ${JSON.stringify({inForm,text:scoped.text.slice(0,120)})}`);
   await agent({operation:'observe',viewportOnly:true});scoped=o.workspace.observation;
   if(scoped.elements.some((e:any)=>e.selector==='#btn-299')||scoped.elements.length>=80||!scoped.elements.some((e:any)=>e.selector==='#rich-editor'))throw Error(`viewportOnly listed elements below the fold: ${scoped.elements.length}`);
   await held('scoped observation');
   checks.push(`scoped observation in real CEF: a 300-button page truncates at 80, textFilter 「항목 250」 finds button 250 alone (a password field with the same label never) and clicks it, within reads only the form around a field, and viewportOnly leaves out what is below the fold (${scoped.elements.length} elements)`);
   // 7e. A refused popup: the native browser refuses a window while the AI holds the page; the next observation says so.
   const notice=async()=>(await invoke<{notice:string|null}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'})).notice;
   await agent({operation:'click',selector:'#rich-popup',requestId:'native_rich_popup_1',observationId:await observe()});
   await longUntil('The native browser did not refuse the popup',async()=>(await notice())==='popup-needs-human',5000);
   if((await status()).popupCount!==0)throw Error('A popup opened while the AI held the page');
   const blockedNow=o.workspace.observation?.blocked??(await observe(),o.workspace.observation?.blocked);
   if(JSON.stringify(blockedNow)!==JSON.stringify([{kind:'popup',url:new URL('/agent-b',ctx.fixtureUrl).href}]))throw Error(`The refused popup was not told to the AI in an observation: ${JSON.stringify(blockedNow)}`);
   await observe();if(o.workspace.observation.blocked)throw Error('The refused popup was told twice');await held('refused popup');
   checks.push('a window.open from the AI\'s click is refused by real CEF (native notice popup-needs-human, no popup) and Page.windowOpen reaches the host, so the next observation lists it once as blocked');
   // 7f. An alert from the AI's click: the click completes, the page is frozen (no observation), and the AI accepts it.
   await agent({operation:'click',selector:'#rich-alert',requestId:'native_rich_alert_1',observationId:await observe()});
   if(o.workspace.receipt?.state!=='completed'||o.workspace.dialog?.type!=='alert'||o.workspace.dialog.message!=='알림 확인'||o.workspace.observation)throw Error(`An alert from the AI's click was not reported as a dialog: ${JSON.stringify({receipt:o.workspace.receipt,dialog:o.workspace.dialog,observation:!!o.workspace.observation})}`);
   const frozen=await refusal({...access,operation:'scroll',to:'top'});if(frozen.code!=='dialog-open')throw Error(`An action on a frozen page was not refused: ${JSON.stringify(frozen)}`);
   // While the AI holds the page the native JsDialogHandler keeps the alert without a window (CEF's own window stayed on
   // screen after a DevTools answer): nothing for the person to dismiss, before or after.
   const cefDialog=async()=>(await invoke<{answered:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-dialog-cancel'})).answered;
   if(await cefDialog())throw Error('CEF showed its own window for an alert while the AI held the page');
   // The native bridge itself refuses an answer that is not exactly {accept:true}, even for the alert it holds.
   const bridgeRefusal=async(operation:string)=>{try{await human(operation);return 'sent';}catch(e){return String((e as Error).message);}};
   const withPrompt=await bridgeRefusal('dialog-answer-prompt');
   // The transport reports every CDP error as one refusal; that the alert is still open afterwards is the evidence that
   // nothing reached it (CEF itself would accept {accept:true,promptText} for an alert and ignore the text).
   await delay(300);
   if(!/not allowed|refused the bounded operation/i.test(withPrompt)||(await hostState()).dialog?.type!=='alert')throw Error(`The native bridge passed an alert answer with prompt text: ${withPrompt}`);
   await agent({operation:'dialog'});
   if(o.workspace.dialog||!o.workspace.observation||(await rv()).alertDone!==1)throw Error(`Accepting the alert did not close it: ${JSON.stringify({dialog:o.workspace.dialog,values:await rv()})}`);
   if(await cefDialog())throw Error('A CEF dialog window was left on screen after the AI accepted the alert');
   await held('accepted alert');
   checks.push('an alert opened by the AI\'s click in real CEF arrives as Page.javascriptDialogOpening with no CEF dialog window (native JsDialogHandler holds it while the AI holds the page): the click completes, the frozen page refuses actions (dialog-open), and Page.handleJavaScriptDialog through the native allowlist accepts it, leaving no window behind');
   // 7g. A confirm waits for the person: the AI cannot answer it, the bar asks, and the person's answer closes it.
   await agent({operation:'click',selector:'#rich-confirm',requestId:'native_rich_confirm_1',observationId:await observe()});
   if(o.workspace.dialog?.type!=='confirm')throw Error(`The confirm was not reported: ${JSON.stringify(o.workspace.dialog)}`);
   const theirs=await refusal({...access,operation:'dialog'});if(theirs.code!=='dialog-open')throw Error(`The AI could answer a confirm: ${JSON.stringify(theirs)}`);
   if((await hostState()).waiting?.reason!=='confirm')throw Error('The bar did not ask the person about the confirm');
   // r5: the bar shows the page's real confirm text (untrusted, quoted) and one 「직접 답하기」, not just 「AI가 확인을 기다립니다」.
   await longUntil('The bar did not show the page confirm text',async()=>{const page=document.querySelector<HTMLElement>('[data-testid=workroom-browser-wait-page]');
    return visible(page)&&page.dataset.dialog==='confirm'&&!!page.textContent?.includes('정말 진행할까요?')&&page.textContent.includes('페이지의 확인 창');},10000);
   if([...document.querySelectorAll<HTMLButtonElement>('[data-testid=workroom-browser-control] button')].filter(b=>visible(b)&&b.textContent?.trim()==='직접 답하기').length!==1)throw Error('The confirm wait did not offer exactly one 직접 답하기');
   checks.push('r5: in real CEF a page confirm the AI cannot answer shows its own text 「정말 진행할까요?」 above the bar with one 「직접 답하기」');
   // No alert is held for the AI: the native bridge refuses even a bare {accept:true} for the confirm.
   const confirmAnswer=await bridgeRefusal('dialog-answer-accept');
   await delay(300);
   if(!/not allowed|refused the bounded operation/i.test(confirmAnswer)||(await hostState()).dialog?.type!=='confirm')throw Error(`The native bridge let another channel accept the person's confirm: ${confirmAnswer}`);
   checks.push('the native DevTools bridge in real CEF refuses Page.handleJavaScriptDialog with prompt text for the alert it holds, and a bare {accept:true} for a confirm (no alert held for the AI): both stay open for their designed answer');
   // The person's own click on Cancel in CEF's confirm window (fixture AppKit click on the Escape-equivalent button).
   if(!await cefDialog())throw Error('CEF did not show the confirm to the person');
   await longUntil('The person\'s answer did not close the confirm',async()=>!(await hostState()).dialog,5000);
   if((await rv()).confirmed!=='false'||(await hostState()).waiting)throw Error(`The confirm was not answered by the person: ${JSON.stringify(await rv())}`);
   await held('confirm answered by the person');
   checks.push('a confirm opened by the AI\'s click in real CEF is the person\'s: the AI\'s answer is refused (dialog-open), the bar shows a confirm wait, CEF shows its own confirm window, and the person\'s Cancel there closes it with the lease kept');
   await button('workroom-browser-take');await handedBack('take after the rich page');
  }
  await personOpens(ctx.fixtureUrl);
 }
 // M2′: a fixed disposable value, never a Keychain entry, sent by native CEF character events.
 // The fixture reports only a boolean-equivalent marker; this alone does not prove secure grant/focus handling.
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-focus'});
 await human('password-focus');await delay(150);
 await delay(2200);let credentialEnvironment=await invoke<{allowed:boolean;failures:number}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-credential-environment'});
 // Another real input can reset the idle clock during the initial wait. Wait briefly for idle again; do not refocus
 // the app or retry a lock, console, visibility or focus failure, and never weaken the production guard.
 for(let i=0;!credentialEnvironment.allowed&&credentialEnvironment.failures===8&&i<40;i++){
  await delay(250);credentialEnvironment=await invoke<{allowed:boolean;failures:number}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-credential-environment'});
 }
 if(!credentialEnvironment.allowed)throw Error(`Native credential preflight blocked (bits: app=1, window=2, focus=4, idle=8, lock=16, console=32): ${credentialEnvironment.failures}`);
 checks.push('native credential preflight verifies the real Mac console is unlocked, foreground and idle');
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-password-characters'});
 await delay(500);
 const cefMatched=(await human('password-result')).value==='matched';
 if (!cefMatched) {
  await human('password-clear');await human('password-focus');await delay(150);
  await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-password-appkit'});
  try {await until(async()=>(await human('password-result')).value==='matched');}
  catch {const state=await invoke<{focused:boolean;human:boolean}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'});throw Error(`CEF and AppKit password character fixtures did not match: ${(await human('password-diagnostics')).value}; native-focused=${state.focused}; human=${state.human}`);}
 }
 checks.push(cefMatched?'fixture-only CEF character events reach a focused password field':'CEF SendKeyEvent did not insert characters; fixture-only AppKit events reached the focused password field');
 await human('password-race-setup');await delay(150);
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:cefMatched?'qa-password-characters':'qa-password-appkit'});
 await delay(500);
 const race=JSON.parse((await human('password-race-result')).value);
 if(race.visibleLength!==0) {
  await human('password-race-setup');await delay(150);
  await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-password-one'});await delay(500);
  const one=JSON.parse((await human('password-race-result')).value);
  if(one.visibleLength!==0||one.passwordLength!==13)throw Error(`Per-character input leaked ${race.visibleLength} fixture characters; the single-event candidate produced ${JSON.stringify(one)}.`);
  checks.push('per-character events changed target; a fixture-only single text event kept input in the password field');
 } else {
  if(race.passwordLength!==13||race.active!=='qa-visible')throw Error(`Password focus race did not exercise a complete target change: ${JSON.stringify(race)}`);
  checks.push('fixture character events do not continue into a different field after a focus change');
 }
 await human('password-keydown-setup');await delay(150);
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-password-one'});await delay(500);
 const keydown=JSON.parse((await human('password-race-result')).value);
 if(!keydown.moved||keydown.visibleLength+keydown.passwordLength!==13)throw Error(`Single-event keydown focus fixture did not exercise its target change: ${JSON.stringify(keydown)}`);
 checks.push(keydown.visibleLength>0?'single-event AppKit candidate is unsafe: keydown moved fixture text to the visible field':'single-event fixture stayed in the password field; this is not proof of safe production input');
 await human('password-beforeinput-setup');await delay(150);
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-password-insert-text'});await delay(500);
 const beforeinput=JSON.parse((await human('password-race-result')).value);
 if(!beforeinput.moved)throw Error(`Input.insertText did not exercise beforeinput focus change: ${JSON.stringify(beforeinput)}`);
 checks.push(`fixture Input.insertText beforeinput focus change: password ${beforeinput.passwordLength}, visible ${beforeinput.visibleLength}; not a production credential operation`);
 // Test-only CDP prototype: it transports only a fixed fixture value. Production must not send credentials to this host.
 await human('password-atomic-setup');
 if((await human('atomic-wrong-origin')).value!=='wrong-origin')throw Error('Atomic fixture accepted a wrong origin');
 await human('password-visible-focus');
 if((await human('atomic-wrong-field')).value!=='not-secure-field')throw Error('Atomic fixture accepted an ordinary field');
 await human('password-focus');
 if((await human('atomic-good')).value!=='filled')throw Error('Atomic fixture failed to fill');
 const atomic=JSON.parse((await human('password-race-result')).value);
 if(!atomic.moved||atomic.passwordLength!==13||atomic.visibleLength!==0)throw Error(`Atomic fixture changed focus or target unexpectedly: ${JSON.stringify(atomic)}`);
 checks.push('fixture isolated-world setter rejects wrong origin and non-password fields and does not spill into a newly focused field');
 const cefFrame=await invoke<{frame:string}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-frame-id'});
 const cdpFrame=(await human('frame-id')).value;
 if(!cefFrame.frame||!cdpFrame)throw Error('CEF or CDP main-frame identifier unavailable');
 checks.push(cefFrame.frame===cdpFrame?'CEF and CDP frame IDs matched in this fixture; native validation remains required':'CEF and CDP frame IDs differ; the native path must query the CDP frame tree');

 await human('popup');await until(async()=> (await status()).popupCount===1);await until(async()=>JSON.parse((await human('state')).value).popup==='popup-login-ok');checks.push('human login popup retains opener messaging and the original profile cookies');
 let handoffBlocked=false;try{await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'lock'});}catch{handoffBlocked=true;}if(!handoffBlocked)throw Error('AI took over with a human login popup open');checks.push('an open login popup blocks AI takeover');
 await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'close-popups'});await until(async()=> (await status()).popupCount===0);
 await human('upload');await until(async()=>JSON.parse((await human('state')).value).upload==='disposable-upload-proof');checks.push('the CEF file chooser callback transfers only the disposable fixture file');
 await human('download');await until(async()=>!!(await ask('/qa-human',{operation:'download-status'})).ready);checks.push('a human-owned CEF download writes the exact disposable file contents');
 const before=await status();await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'lock'});await human('popup');await human('upload');await human('download');await delay(300);const after=await status();if(after.popupCount!==0||after.uploads!==before.uploads||after.downloads!==before.downloads)throw Error('A page bypassed human-only popup or file handling');await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'unlock'});checks.push('page-created popup, upload and download requests are denied while AI owns the browser');
 // Native operations retain the C2b contracts; visible errors, blocked input and Command-L also use the real K3 UI.
 type PageState={title:string;progress:number;loadError:null|{code:number;text:string;url:string};canGoBack:boolean;canGoForward:boolean;loading:boolean;blockedInputs:number;focused:boolean;consoleErrors:number;url:string;readiness:{navigations:number};tabs:{tab:string;title:string;loading:boolean}[]};
 const nav=(operation:string,url?:string)=>invoke<PageState>('workroom_browser_native',{sessionId:ctx.session.id,tab:'main',operation,...(url?{url}:{})});
 const settled=async(url:string)=>{await until(async()=>{const s=await nav('status');return s.url===url&&!s.loading;});};
 const a=new URL('/nav-a',ctx.fixtureUrl).href,b=new URL('/nav-b',ctx.fixtureUrl).href;
 await nav('navigate',a);await settled(a);await nav('navigate',b);await settled(b);
 if(!(await nav('status')).canGoBack)throw Error('Missing back history');await nav('back');await settled(a);
 if(!(await nav('status')).canGoForward)throw Error('Missing forward history');await nav('forward');await settled(b);
 const countsBefore=await ask('/qa-human',{operation:'stats'}),navBefore=(await nav('status')).readiness.navigations;
 await nav('reload');await until(async()=>(await ask('/qa-human',{operation:'stats'})).navHits===countsBefore.navHits+1);await settled(b);await delay(400);
 if((await ask('/qa-human',{operation:'stats'})).navHits!==countsBefore.navHits+1||(await nav('status')).readiness.navigations!==navBefore+1)throw Error('Accepted reload replayed');
 checks.push('an accepted navigation increments the navigation counter once and is never replayed');
 const page=await nav('status');if(page.title!=='/nav-b'||page.progress!==1||!page.tabs.some(t=>t.tab==='main'&&t.title==='/nav-b'&&!t.loading))throw Error(`Missing title/progress/tab state: ${JSON.stringify(page)}`);
 checks.push('native title, determinate progress and each tab title/loading reflect the loaded page');
 await nav('navigate',new URL('/nav-slow',ctx.fixtureUrl).href);await until(async()=>(await nav('status')).loading);await nav('stop');await until(async()=>!(await nav('status')).loading);if((await nav('status')).loadError)throw Error('ERR_ABORTED became a load error');
 await nav('navigate',a);await settled(a);
 checks.push('human back, forward, reload and stop visit exact fixture history entries and cancel a slow load without reporting ERR_ABORTED');
 // Regression hypothesis only: the installed disconnect did not establish an Inspector.detached cause.
 // Use the real human omnibox, CEF and broker to exercise top-level site/COOP changes without external accounts.
 // Do not reconnect, hand off, synthesize a detach, or replace the production navigation result in this journey.
 const navigationBefore=await ask('/qa-human',{operation:'stats'}),handoffBefore=await browserState();
 type LiveNavigation=PageState&{targetId:string;profileKey:string;human:boolean;visible:boolean;closed:boolean};
 const navigationStatus=()=>invoke<LiveNavigation>('workroom_browser_native',{sessionId:ctx.session.id,tab:'main',operation:'status'});
 const navigationBinding={targetId:first.targetId,profileKey:ctx.session.id};
 const navigationEvidence=async()=>{const [native,workspace,stats]=await Promise.all([navigationStatus(),hostState(),ask('/qa-human',{operation:'stats'})]),field=document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]');return {native:{targetId:native.targetId,profileKey:native.profileKey,url:native.url,title:native.title,tabs:native.tabs,loading:native.loading,closed:native.closed,visible:native.visible,human:native.human},workspace:{id:workspace.id,page:workspace.page,connection:workspace.connection,owner:workspace.owner,tabs:workspace.tabs},ui:{pageUrl:pageUrl(),address:field?.value,readOnly:field?.readOnly,ariaReadOnly:field?.getAttribute('aria-readonly')},stats};};
 const requireNavigationBinding=async(url:string,title:string)=>{
  const [native,workspace]=await Promise.all([navigationStatus(),hostState()]);
  if(workspace.id!==workspaceId||workspace.connection!=='connected'||workspace.owner!=='human'||workspace.page?.id!==navigationBinding.targetId||native.targetId!==navigationBinding.targetId||native.profileKey!==navigationBinding.profileKey||!native.human||native.closed)throw Error(`Human top-level navigation lost its original live binding: ${JSON.stringify(await navigationEvidence())}`);
  const field=document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]');
  // A clean loaded URL hides the Go button by design. The input's real readOnly state proves editability here;
  // humanNavigate below types a different URL and then requires/clicks the actual production submit button.
  return native.url===url&&native.title===title&&!native.loading&&native.tabs.some(tab=>tab.tab==='main'&&tab.title===title&&!tab.loading)&&native.visible&&workspace.page.url===url&&pageUrl()===url&&visible(field)&&field.value===url&&!field.disabled&&!field.readOnly&&field.getAttribute('aria-readonly')!=='true';
 };
 const humanNavigate=async(url:string,title:string)=>{
  const field=await wait(()=>{const input=document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]');return visible(input)&&!input.disabled&&!input.readOnly?input:null;});
  setter.call(field,url);field.dispatchEvent(new Event('input',{bubbles:true}));await button('owned-browser-open');
  let ready=false;for(let i=0;i<100;i++){if(await requireNavigationBinding(url,title)){ready=true;break;}await delay(100);}
  if(!ready)throw Error(`Human top-level navigation never became usable: ${JSON.stringify(await navigationEvidence())}`);
  // This asks the real browser-level CDP transport. A cached status alone cannot prove a live connection.
  const listed=await ask('/api/agent-runtime/workroom-browser',{operation:'pages',workspaceId});
  if(listed.workspace?.id!==workspaceId||listed.pages?.length!==1||listed.pages[0].id!==navigationBinding.targetId||listed.pages[0].url!==url||listed.pages[0].title!==title||listed.pages.some((page:{id:string})=>page.id===siblingTarget))throw Error(`Top-level navigation exposed a foreign target or stale CDP page: ${JSON.stringify({pages:listed.pages,evidence:await navigationEvidence()})}`);
  await expectVisibility(true);assertPrivateAccess();
 };
 const crossOrigin=new URL('/nav-cross-origin',ctx.fixtureUrl);crossOrigin.hostname='localhost';
 await humanNavigate(crossOrigin.href,'Native cross-origin fixture');
 checks.push('a human top-level 127.0.0.1 to localhost navigation preserves the original live broker, native target/profile, visible page, exact title/address and editable omnibox while excluding the sibling Workroom target');
 const coop=new URL('/nav-coop',ctx.fixtureUrl).href;
 await humanNavigate(coop,'Native COOP fixture');
 // An idle connection failure can arrive after the page visibly loads. Cover the transport's 8s command timeout
 // and the UI's 2s status poll; never repair/retry the connection to make the assertion pass.
 for(let i=0;i<12;i++){await delay(1000);if(!await requireNavigationBinding(coop,'Native COOP fixture'))throw Error(`The COOP document lost its usable binding during idle: ${JSON.stringify(await navigationEvidence())}`);}
 await humanNavigate(a,'/nav-a');
 const siblingAfterNavigation=await invoke<Awaited<ReturnType<typeof status>>>('workroom_browser_native',{sessionId:ctx.sibling.id,operation:'status'});
 if(siblingAfterNavigation.targetId!==siblingTarget||siblingAfterNavigation.closed)throw Error('Top-level navigation closed or replaced the sibling Workroom target');
 const [ownProfile,siblingProfile,afterNavigation,afterHandoff]=await Promise.all([human('state'),human('state',siblingAfterNavigation),ask('/qa-human',{operation:'stats'}),browserState()]);
 const ownContents=JSON.parse(ownProfile.value),siblingContents=JSON.parse(siblingProfile.value);
 if(!ownContents.cookie.includes('atz-role=one')||ownContents.cookie.includes('atz-role=two')||ownContents.storage!=='one'||!siblingContents.cookie.includes('atz-role=two')||siblingContents.cookie.includes('atz-role=one')||siblingContents.storage!=='two')throw Error('Top-level site/COOP navigation crossed the two disposable Workroom profile stores');
 if(afterNavigation.connects!==navigationBefore.connects||afterNavigation.crossOriginHits!==navigationBefore.crossOriginHits+1||afterNavigation.coopHits!==navigationBefore.coopHits+1||afterHandoff.resume!==handoffBefore.resume||afterHandoff.grant!==handoffBefore.grant)throw Error(`Top-level navigation was repaired, replayed or handed over: ${JSON.stringify({before:navigationBefore,after:afterNavigation,resume:[handoffBefore.resume,afterHandoff.resume],grantCount:[handoffBefore.grant,afterHandoff.grant]})}`);
 topLevelNavigation={idleMs:12000,inspectorDetached:afterNavigation.inspectorDetached-navigationBefore.inspectorDetached,rendererGone:afterNavigation.rendererGone-navigationBefore.rendererGone,targetClosed:afterNavigation.targetClosed-navigationBefore.targetClosed,otherInspectorDetached:afterNavigation.otherInspectorDetached-navigationBefore.otherInspectorDetached,cdpClosed:afterNavigation.cdpClosed-navigationBefore.cdpClosed};
 checks.push('a real COOP same-origin response remains connected and human-editable through 12s idle and the next exact GET without reconnect/replay or another handoff, while both Workroom cookie/storage profiles remain isolated');
 await nav('navigate',ctx.refusedUrl);await until(async()=>!!(await nav('status')).loadError);const failed=await nav('status');if(failed.loadError?.code!==-102||failed.loadError.url!==ctx.refusedUrl)throw Error('Main-frame refused-port load error missing');
 const errorCopy=workroomBrowserPageErrorCopy(readAppLanguage()),refusedHost=new URL(ctx.refusedUrl).host;
 const refusedCard=await wait(()=>{const card=document.querySelector<HTMLElement>('[data-testid=workroom-browser-page-error][data-error-code=load-refused]');return visible(card)?card:null;});
 if(!refusedCard.textContent?.includes(errorCopy.cards['load-refused'].cause.replaceAll('{host}',refusedHost)))throw Error('The visible refused-address card did not name the host and localized cause');
 for(const [id,label]of[['workroom-browser-page-retry',errorCopy.retry],['workroom-browser-page-edit',errorCopy.editAddress]]){const action=refusedCard.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);if(!visible(action)||action.disabled||!action.textContent?.includes(label!))throw Error('The refused-address card did not offer a visible enabled localized next step');}
 await expectVisibility(false);
 await nav('navigate',a);await settled(a);if((await nav('status')).loadError)throw Error('Next main-frame load retained the old error');
 // Native state settles before the 2s UI poll. A pointer probe must hit the re-shown page, never its old error card.
 await wait(()=>!document.querySelector('[data-testid=workroom-browser-page-error]'));await expectVisibility(true);
 checks.push('a refused port publishes a main-frame loadError and a localized host-specific error card with next steps; the next load clears it and restores the native page');
 // A real third handoff gives the broker and visible UI the same agent owner. Do not simulate ownership with native
 // lock alone, which could pass while the UI still claimed that the person controlled the page.
 const blockedAccess=await handoff();await button('workroom-browser-dismiss');const blockedBefore=(await nav('status')).blockedInputs;
 for(const op of ['back','forward','reload','stop']){let denied=false;try{await nav(op);}catch{denied=true;}if(!denied)throw Error(`AI-owned ${op} admitted`);}
 const clicked=await nav('qa-click'),scrolled=await nav('qa-scroll');if((await nav('status')).blockedInputs!==blockedBefore+2)throw Error(`Locked click/scroll counter did not increment: ${JSON.stringify({blockedBefore,click:clicked.blockedInputs,scroll:scrolled.blockedInputs})}`);
 const blocked=await wait(()=>{const control=document.querySelector<HTMLElement>('[data-testid=workroom-browser-control][data-kind=blocked]');return visible(control)&&control.textContent?.includes(workroomBrowserUiCopy(readAppLanguage()).owner.blockedClick)?control:null;});
 if(!document.querySelector('[data-testid=workroom-browser-panel][data-owner=agent]')||!visible(blocked.querySelector<HTMLButtonElement>('[data-testid=workroom-browser-take]')))throw Error('Blocked native input did not explain AI ownership and offer takeover');
 await button('workroom-browser-take');let blockedRevoked=false;try{await ask('/qa-agent',{...blockedAccess,operation:'observe'});}catch{blockedRevoked=true;}if(!blockedRevoked||!(await status()).human)throw Error('UI takeover after blocked input did not revoke access and unlock native input');assertPrivateAccess();
 checks.push('all four navigation ops refuse AI ownership; blocked native clicks and scrolls increment the counter and explain the owner in the real UI until explicit takeover');
 await human('popup');await until(async()=>(await status()).popupCount===1);
 const {geometry}=await invoke<{geometry:[
  x:number,y:number,width:number,height:number,parentX:number,parentY:number,parentWidth:number,parentHeight:number,
  hostTitled:number,isChild:number,visibleX:number,visibleY:number,visibleWidth:number,visibleHeight:number
 ]}>('workroom_browser_native',{sessionId:ctx.session.id,operation:'qa-popup-geometry'});
 const [x,y,width,height,parentX,parentY,parentWidth,parentHeight,hostTitled,isChild,visibleX,visibleY,visibleWidth,visibleHeight]=geometry;
 const closest=(center:number,size:number,start:number,available:number)=>Math.max(start,Math.min(center-size/2,start+available-size));
 const expectedX=closest(parentX+parentWidth/2,width,visibleX,visibleWidth),expectedY=closest(parentY+parentHeight/2,height,visibleY,visibleHeight);
 if(geometry.length!==14||!geometry.every(Number.isFinite)||!hostTitled||!isChild||width<=0||height<=0||visibleWidth<=0||visibleHeight<=0
   ||x<visibleX-1||y<visibleY-1||x+width>visibleX+visibleWidth+1||y+height>visibleY+visibleHeight+1
   ||Math.abs(x-expectedX)>1||Math.abs(y-expectedY)>1)throw Error(`Popup is not a host-titled Workroom child within the visible display: ${geometry}`);
 await nav('close-popups');await until(async()=>(await status()).popupCount===0);
 checks.push('login popup is a host-titled child, centered where possible and fully contained in the Workroom visible on screen');
 const omnibox=await wait(()=>document.querySelector<HTMLInputElement>('[data-testid=owned-browser-address]'));
 const otherFocus=await wait(()=>document.querySelector<HTMLTextAreaElement>('[data-testid=workroom-command-composer] textarea')),composerBeforeShortcut=otherFocus.value,shortcutTarget=(await status()).targetId;
 otherFocus.focus();if(document.activeElement!==otherFocus||document.activeElement===omnibox)throw Error('Command-L did not begin with the actual terminal composer focused');
 const shortcutName='agentstoz-native-browser-shortcut',delivered:unknown[]=[],focusTrace:unknown[]=[];let focused=0,rawShortcuts=0,terminalKeydowns=0,shortcutStage='before-qa-focus';
 const focusNode=(target:EventTarget|null)=>target instanceof Element?{tag:target.tagName,testId:target.getAttribute('data-testid'),className:target.getAttribute('class')}:null;
 const trace=(kind:string,event?:FocusEvent)=>{if(focusTrace.length<96)focusTrace.push({kind,stage:shortcutStage,time:Math.round(performance.now()*10)/10,focused,delivered:delivered.length,target:focusNode(event?.target??null),related:focusNode(event?.relatedTarget??null),active:focusNode(document.activeElement),documentFocused:document.hasFocus(),trusted:event?.isTrusted??null});};
 const shortcutDiagnostics=()=>({stage:shortcutStage,delivered,focused,target:shortcutTarget,focusTrace,matchingOwnedCount:document.querySelectorAll('[data-testid=owned-workroom-browser]').length,visibleOwnedCount:[...document.querySelectorAll<HTMLElement>('[data-testid=owned-workroom-browser]')].filter(visible).length,omniboxCount:document.querySelectorAll('[data-testid=owned-browser-address]').length,active:focusNode(document.activeElement),documentFocused:document.hasFocus(),selected:document.activeElement===omnibox&&omnibox.selectionStart===0&&omnibox.selectionEnd===omnibox.value.length,rawShortcuts,terminalKeydowns,draftPreserved:otherFocus.value===composerBeforeShortcut});
 // Passive observers never focus/select, consume a key or synthesize delivery. Only the real CEF -> trusted WK
 // bridge can produce the observed event; the production listener must bind it and perform the focus itself.
 const shortcut=(e:Event)=>{delivered.push((e as CustomEvent).detail);shortcutStage='native-event-received';trace('native-event');},focus=(e:FocusEvent)=>{focused++;trace('omnibox-focus',e);},blur=(e:FocusEvent)=>trace('omnibox-blur',e),rawKey=(e:KeyboardEvent)=>{if(e.target===otherFocus)terminalKeydowns++;if(e.metaKey&&(e.key.toLowerCase()==='l'||e.key==='ㅣ'||e.code==='KeyL'))rawShortcuts++;};
 document.addEventListener(shortcutName,shortcut,{capture:true,passive:true});document.addEventListener('keydown',rawKey,{capture:true,passive:true});omnibox.addEventListener('focus',focus,{passive:true});omnibox.addEventListener('blur',blur,{passive:true});trace('before-qa-focus');
 try{
  for(const [input,operation]of[['English','qa-shortcut'],['Korean IME','qa-shortcut-korean'],['Caps Lock','qa-shortcut-caps']] as const){
   otherFocus.focus();if(document.activeElement!==otherFocus)throw Error(`${input} Command-L did not begin in the terminal composer`);
   const receivedBefore=delivered.length,focusedBefore=focused;
   shortcutStage=`${input}:before-qa-focus`;await nav('qa-focus');await until(async()=>(await nav('status')).focused);shortcutStage=`${input}:cef-focused`;trace('cef-focused');if(document.activeElement===omnibox)throw Error(`${input}: native focus unexpectedly focused the omnibox before Command-L`);
   trace('before-qa-shortcut');await nav(operation);await wait(()=>delivered.length===receivedBefore+1&&focused===focusedBefore+1&&document.activeElement===omnibox&&omnibox.selectionStart===0&&omnibox.selectionEnd===omnibox.value.length);await delay(200);
   const detail=delivered[receivedBefore] as Record<string,unknown>|null;
   if(delivered.length!==receivedBefore+1||focused!==focusedBefore+1||!detail||Object.keys(detail).sort().join(',')!=='key,sessionId,source,tab,targetId'||detail.source!=='cef'||detail.sessionId!==ctx.session.id||detail.tab!=='main'||!shortcutTarget||detail.targetId!==shortcutTarget||detail.key!=='l')throw Error(`${input}: native Command-L delivery was not bound exactly once to its current CEF page: ${JSON.stringify(shortcutDiagnostics())}`);
   if(rawShortcuts!==0||terminalKeydowns!==0||otherFocus.value!==composerBeforeShortcut)throw Error(`${input}: native Command-L injected terminal keys or changed its draft: ${JSON.stringify({rawShortcuts,terminalKeydowns,draftPreserved:otherFocus.value===composerBeforeShortcut})}`);
  }
 }catch(error){throw Error(`${redact(error)}; shortcut diagnostics: ${JSON.stringify(shortcutDiagnostics())}`);}finally{document.removeEventListener(shortcutName,shortcut,true);document.removeEventListener('keydown',rawKey,true);omnibox.removeEventListener('focus',focus);omnibox.removeEventListener('blur',blur);}
 checks.push('English, Korean IME and Caps Lock Command-L each reach the bound trusted CEF event once, focus and select the omnibox once, and preserve the terminal draft without DOM key injection');
 // Real CEF shortcut and toolbar menu both go through the production browser panel.
 const closedTabStatus=(tab:string|undefined,operation='status')=>invoke<{tab:string;visible:boolean;focused?:boolean;url?:string;profileKey:string;targetId?:string;loading?:boolean;canGoBack?:boolean;canGoForward?:boolean;tabs?:Array<{tab:string}>;readiness?:{navigations?:number}}>('workroom_browser_native',{sessionId:ctx.session.id,tab,operation});
 const visibleTab=()=>document.querySelector('[data-testid=owned-browser-slot]')?.getAttribute('data-tab');
 const shownControl=(tab:string)=>document.querySelector<HTMLButtonElement>(`[data-testid=owned-browser-tab][data-tab="${tab}"]`);
 const removeTestTab=async(tab:string)=>{
  const item=await wait(()=>document.querySelector(`[data-testid=owned-browser-tab-item][data-tab-key="${tab}"]`));
  // Narrow tabs show × only on the tab on screen (3bf3421c4): a person selects the tab first, then closes it.
  if(!visible(item.querySelector('[data-testid=owned-browser-tab-close]'))){(item.querySelector('[role=tab]') as HTMLElement|null ?? item as HTMLElement).click();await wait(()=>visibleTab()===tab);}
  await button('owned-browser-tab-close',item);
  await wait(()=>!shownControl(tab)&&!document.querySelector('[data-testid=owned-browser-stage]'));
 };
 const userOpenTab=async(path:string)=>{
  const before=visibleTab();
  await button('owned-browser-new-tab');
  const tab=await wait(()=>{const next=visibleTab();return next&&next!==before?next:null;});
  const address=new URL(path,ctx.fixtureUrl).href;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(omnibox,address);
  omnibox.dispatchEvent(new Event('input',{bubbles:true}));
  await button('owned-browser-open');
  await until(async()=>{const page=await closedTabStatus(tab);return page.url===address&&!page.loading&&page.visible;}).catch(()=>{throw Error('The new native test tab did not open');});
  await wait(()=>!document.querySelector('[data-testid=owned-browser-stage]'));
  return tab;
 };
 const restoredUrl=new URL('/native-tab?restore=middle',ctx.fixtureUrl).href;
 const exactPreviousUrl=new URL('/native-tab?restore=middle-history',ctx.fixtureUrl).href;
 const testMiddle=await userOpenTab('/native-tab?restore=middle-history');
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(omnibox,restoredUrl);
 omnibox.dispatchEvent(new Event('input',{bubbles:true}));
 await button('owned-browser-open');
 await until(async()=>{
  const page=await closedTabStatus(testMiddle);
  return page.url===restoredUrl&&!page.loading&&page.canGoBack===true;
 });
 await closedTabStatus(testMiddle,'back');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===exactPreviousUrl;});
 await closedTabStatus(testMiddle,'forward');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===restoredUrl;});
 const testRight=await userOpenTab('/native-tab?restore=right');
 const middleOrder=shownControl(testMiddle)?.getAttribute('aria-keyshortcuts');
 const {profileKey:originalProfile,targetId:originalTarget}=await closedTabStatus(testMiddle);
 if(!middleOrder||!originalProfile||!originalTarget)throw Error('The original tab has no order or profile');
 const verifyRestored=async(expectedUrl:string,expectedNavigations?:number)=>{
  await wait(()=>visibleTab()===testMiddle);
  await until(async()=>{const page=await closedTabStatus(testMiddle);
   return page.url===expectedUrl&&!page.loading&&page.visible&&page.profileKey===originalProfile&&page.targetId===originalTarget&&page.readiness?.navigations===expectedNavigations;
  }).catch(()=>{throw Error('The closed native tab did not reopen at its current entry without loading it again');});
  await wait(()=>!document.querySelector('[data-testid=owned-browser-stage]'));
  if(shownControl(testMiddle)?.getAttribute('aria-keyshortcuts')!==middleOrder||!shownControl(testRight))throw Error('Reopening moved the original tab position or removed its neighbor');
 };
 const tabAudio=(tab:string,operation='qa-tab-audio')=>invoke<{muted:boolean|null}>('workroom_browser_native',{sessionId:ctx.session.id,tab,operation});
 const confirmParked=async()=>{
  const tabs=await closedTabStatus(undefined,'tabs');
  if(tabs.tabs?.some(tab=>tab.tab===testMiddle))throw Error('A closed tab remained in the native tab inventory');
  await closedTabStatus(testMiddle).then(()=>{throw Error('A closed tab was available as a normal status target');},()=>undefined);
  const {muted}=await tabAudio(testMiddle,'qa-recent-audio');
  if(muted!==true)throw Error(`Closed Chromium tab did not have muted audio output (${muted})`);
  if((await tabAudio(testRight)).muted!==false)throw Error('Closing one tab changed the neighboring tab audio state');
 };
 shownControl(testMiddle)?.click();await wait(()=>visibleTab()===testMiddle);
 if((await tabAudio(testMiddle)).muted!==false)throw Error('The newly opened Chromium tab must start unmuted');
 const beforeShortcut=(await closedTabStatus(testMiddle)).readiness?.navigations;
 await removeTestTab(testMiddle);await wait(()=>visibleTab()===testRight);await confirmParked();
 await until(async()=>(await closedTabStatus(testRight)).visible);
 await closedTabStatus(testRight,'qa-focus');
 await until(async()=>(await closedTabStatus(testRight)).focused===true);
 await closedTabStatus(testRight,'qa-shortcut-reopen');
 await verifyRestored(restoredUrl,beforeShortcut);
 if((await tabAudio(testMiddle)).muted!==false)throw Error('Reopening with the shortcut must restore the previous unmuted state');
 await closedTabStatus(testMiddle,'back');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===exactPreviousUrl&&page.canGoForward===true;});
 if((await tabAudio(testMiddle,'qa-tab-mute')).muted!==true)throw Error('The test could not set native mute before closing');
 const beforeMenu=(await closedTabStatus(testMiddle)).readiness?.navigations;
 await removeTestTab(testMiddle);await wait(()=>visibleTab()===testRight);await confirmParked();
 await button('workroom-browser-menu');
 const recent=await wait(()=>document.querySelector('[data-testid=workroom-browser-recently-closed]'));
 await button('workroom-browser-reopen-tab',recent);
 await verifyRestored(exactPreviousUrl,beforeMenu);
 if((await tabAudio(testMiddle)).muted!==true)throw Error('Reopening from the menu must keep a previously muted tab muted');
 await closedTabStatus(testMiddle,'forward');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===restoredUrl&&page.canGoBack===true;});
 await closedTabStatus(testMiddle,'back');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===exactPreviousUrl;});
 await closedTabStatus(testMiddle,'forward');
 await until(async()=>{const page=await closedTabStatus(testMiddle);return !page.loading&&page.url===restoredUrl;});
 checks.push('closed native tabs are absent from the open tab inventory and cannot be reached by regular status');
 checks.push('the Chromium host mutes closed tabs and restores their prior unmuted or muted audio output state on reopen');
 checks.push('real Command-Shift-T and the browser menu reopen the same native tab and restore exact previous and forward URLs without reloading the selected history entry');
 const orderedTail=await userOpenTab('/native-tab?restore=tail');
 const rightOrder=shownControl(testRight)?.getAttribute('aria-keyshortcuts');
 const tailOrder=shownControl(orderedTail)?.getAttribute('aria-keyshortcuts');
 if(!rightOrder||!tailOrder)throw Error('The adjacent tabs have no keyboard positions');
 await removeTestTab(testMiddle);await removeTestTab(testRight);
 const restoreAt=async(index:number,expectedUrl:string)=>{
  const previous=visibleTab();
  await button('workroom-browser-menu');
  const choice=await wait(()=>document.querySelectorAll<HTMLButtonElement>('[data-testid=workroom-browser-reopen-tab]')[index]);
  choice.click();
  const tab=await wait(()=>{const next=visibleTab();return next&&next!==previous?next:null;});
  await until(async()=>{const page=await closedTabStatus(tab);return page.url===expectedUrl&&!page.loading&&page.profileKey===originalProfile&&(index===1?tab===testMiddle:page.readiness?.navigations===1);});
  await wait(()=>!document.querySelector('[data-testid=owned-browser-stage]'));
  return tab;
 };
 const older=await restoreAt(1,restoredUrl),newer=await restoreAt(0,new URL('/native-tab?restore=right',ctx.fixtureUrl).href);
 if(shownControl(older)?.getAttribute('aria-keyshortcuts')!==middleOrder||shownControl(newer)?.getAttribute('aria-keyshortcuts')!==rightOrder||shownControl(orderedTail)?.getAttribute('aria-keyshortcuts')!==tailOrder)throw Error('Oldest-first recovery changed adjacent tab order');
 checks.push('two adjacent native tabs reopened oldest first keep both positions, including the one restored from its address alone');
 await removeTestTab(older);await removeTestTab(newer);await removeTestTab(orderedTail);
 await wait(()=>visibleTab()==='main');
 if(otherFocus.value!==composerBeforeShortcut)throw Error('Tab reopening changed the terminal draft');
 await human('post');const post=new URL('/nav-post',ctx.fixtureUrl).href;await settled(post);const postBefore=(await ask('/qa-human',{operation:'stats'})).postHits;
 let postRefused=false;try{await nav('reload');}catch(e){postRefused=String(e).includes('reload-would-resubmit');}if(!postRefused)throw Error('POST reload was not refused');
 await nav('back');await settled(a);let forwardPostRefused=false;try{await nav('forward');}catch(e){forwardPostRefused=String(e).includes('reload-would-resubmit');}if(!forwardPostRefused)throw Error('Forward to POST was not refused');
 await human('post');await settled(post);await nav('navigate',b);await settled(b);let backPostRefused=false;try{await nav('back');}catch(e){backPostRefused=String(e).includes('reload-would-resubmit');}if(!backPostRefused)throw Error('Back to POST was not refused');
 // Restore the GET fixture for the subsequent existing recovery scenarios.
 await nav('navigate',ctx.fixtureUrl);await settled(ctx.fixtureUrl);await delay(200);if((await ask('/qa-human',{operation:'stats'})).postHits!==postBefore+1)throw Error('POST was resubmitted');
 checks.push('reload of a POST result and back/forward to POST entries refuse reload-would-resubmit without resubmitting');
 await ask('/qa-end-workroom',{});await wait(()=>document.querySelector('[data-error-code=workspace-not-found]'));
 {const r=document.querySelector('[data-testid=owned-browser-slot]')!.getBoundingClientRect();if(r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth)throw Error('The reaped-workspace error pushed the page out of the window');await expectVisibility(true);}
 await button('owned-browser-close');await closedToStart();if(document.querySelector('[data-error-code=workspace-not-found]'))throw Error('Closed native browser retained a stale reaped-workspace error');checks.push('a human closes every native tab after its Workroom was ended and reaped, detaches the workspace and returns to the saved-task start card without a stale error');const recovered=ctx.session.id+'_recovered';
 for(let i=0;i<100;i++){const opened=await invoke<{preparing?:boolean}>('workroom_browser_native',{sessionId:recovered,operation:'open',profileKey:ctx.session.id});if(!opened.preparing)break;await delay(100);}
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'navigate',url:new URL('/restore',ctx.fixtureUrl).href});await delay(300);const restored=await invoke<any>('workroom_browser_native',{sessionId:recovered,operation:'status'});const contents=JSON.parse((await human('state',restored)).value);if(!contents.cookie.includes('atz-role=one')||contents.storage!=='one')throw Error('Recovered Chromium profile lost cookies or storage');checks.push('a new Workroom view can reopen the saved browser profile without copying cookies');
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'navigate',url:ctx.fixtureUrl});
 await until(async()=>{const s=await invoke<{url:string;loading:boolean}>('workroom_browser_native',{sessionId:recovered,operation:'status'});return s.url===ctx.fixtureUrl&&!s.loading;});
 await invoke('workroom_browser_native',{sessionId:recovered,tab:'second',profileKey:ctx.session.id,operation:'open'});
 await invoke('workroom_browser_native',{sessionId:recovered,tab:'second',operation:'navigate',url:ctx.fixtureUrl});
 let secondGuarded:any;
 await until(async()=>{secondGuarded=await invoke<any>('workroom_browser_native',{sessionId:recovered,tab:'second',operation:'status'});return !!secondGuarded.targetId&&!secondGuarded.loading&&secondGuarded.url===ctx.fixtureUrl;});
 const focusRecovered=async()=>{
  await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-focus'});
  await until(async()=>{
   const main=await invoke<{focused:boolean;targetId:string|null}>('workroom_browser_native',{sessionId:recovered,operation:'status'});
   return main.targetId===restored.targetId&&main.focused;
  });
 };
 await focusRecovered();
 if((await human('password-native-probe-setup',restored)).value!==true)throw Error('The isolated fixture password field was not focused before protection');
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-protect'});
 await until(async()=>(await invoke<{ready:boolean}>('workroom_browser_native',{sessionId:recovered,operation:'qa-protect-status'})).ready);
 let guarded=false;try{await human('state',restored);}catch{guarded=true;}
 if(!guarded)throw Error('A protected native view allowed the sidecar to reattach');
 let secondDenied=false;try{await human('state',secondGuarded);}catch{secondDenied=true;}if(!secondDenied)throw Error('Another tab of the protected profile allowed the sidecar to reattach');
 let thirdDenied=false;try{await invoke('workroom_browser_native',{sessionId:recovered,tab:'third',profileKey:ctx.session.id,operation:'open'});}catch{thirdDenied=true;}if(!thirdDenied)throw Error('A protected profile allowed another tab to open');
 const siblingStillAvailable=await human('state',siblingAfterNavigation);
 if(!siblingStillAvailable.value)throw Error('Protecting a view also blocked another Workroom');
 checks.push('native protection waits for DevTools detaches, blocks every shared-profile tab and new tabs, and leaves a sibling Workroom usable');
 let wrongOriginDenied=false;try{await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-native-fill',url:'http://127.0.0.1:1'});}catch{wrongOriginDenied=true;}
 if(!wrongOriginDenied)throw Error('Native credential engine accepted the wrong origin');
 // The sibling-page check may have changed native focus. Model the person returning to the protected view before fill.
 await focusRecovered();
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-native-fill',url:new URL(ctx.fixtureUrl).origin});
 await until(async()=>{const s=await invoke<{state:string}>('workroom_browser_native',{sessionId:recovered,operation:'qa-native-fill-status'});if(s.state==='refused')throw Error('Native isolated-world fixture refused the focused password field');return s.state==='filled';});
 checks.push('protected CEF process alone writes the fixed fixture to the original password field even when the page changes focus on input');
 let linkWrongOrigin=false;try{await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-native-link',url:'http://127.0.0.1:1'});}catch{linkWrongOrigin=true;}
 if(!linkWrongOrigin)throw Error('Protected link accepted a different origin');
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-native-link',url:new URL(ctx.fixtureUrl).origin});
 await until(async()=>(await invoke<{arrived:boolean}>('workroom_browser_native',{sessionId:recovered,operation:'qa-link-arrived'})).arrived);
 await delay(300);
 const protectedStatus=await invoke<any>('workroom_browser_native',{sessionId:recovered,operation:'status'});
 const protectedTabs=await invoke<any>('workroom_browser_native',{sessionId:recovered,operation:'tabs'});
 if(JSON.stringify([protectedStatus,protectedTabs]).includes('ATZ-LINK-SECRET-246810')||protectedStatus.url!==new URL(ctx.fixtureUrl).origin+'/')throw Error('Protected link leaked through native status or tabs');
 let linkAgentDenied=false;try{await human('state',restored);}catch{linkAgentDenied=true;}if(!linkAgentDenied)throw Error('Protected link became observable to the sidecar');
 checks.push('a protected verification link opens only at the exact origin while native status, sibling tabs, sidecar and logs cannot reveal its token');
 await until(async()=>!(await invoke<{loading:boolean}>('workroom_browser_native',{sessionId:recovered,operation:'status'})).loading);
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-focus'});
 await invoke('workroom_browser_native',{sessionId:recovered,operation:'qa-native-link-redirect',url:new URL(ctx.fixtureUrl).origin});
 await until(async()=>(await invoke<{notice:string}>('workroom_browser_native',{sessionId:recovered,operation:'status'})).notice==='link-redirect-blocked');
 if((await ask('/qa-human',{operation:'stats'})).vaultEscapeHits!==0)throw Error('A protected link redirected its token to a different origin');
 checks.push('a protected verification link cannot redirect its token to another origin');
 document.querySelector<HTMLDialogElement>('dialog')?.close();workroomRoot.unmount();
 await exerciseTabOwnership();
 await exercisePersonalHub();
 await invoke('qa_finish',{report:{passed:true,checks,realAccounts:0,personalProfileAccess:false,topLevelNavigation}});
 }
 }
}catch(e){const native=await invoke('workroom_browser_native',{sessionId:ctx.session.id,operation:'status'}).catch(String);const r=document.querySelector('[data-testid=owned-browser-slot]')?.getBoundingClientRect();await invoke('qa_finish',{report:{passed:false,checks,error:redact(e),native,slot:r?{x:r.x,y:r.y,width:r.width,height:r.height,viewport:innerHeight}:null,scroll:Object.fromEntries(['.ai-terminal-panel','.workroom-session-dialog-content','.ai-terminal-workspace','.ai-terminal-body','.workroom-browser-panel'].map(s=>{const e=document.querySelector(s);return [s,e?{scrollTop:e.scrollTop,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight}:null];})),layout:(()=>{try{return layoutDiagnostics();}catch{return null;}})(),screen:redact(document.body.innerText).slice(-8000)}});}
}
