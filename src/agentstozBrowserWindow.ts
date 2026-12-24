import {isTauri} from './lib/env';

/**
 * The 「브라우저」 window (2026-11-10, the person's request: the built-in browser in the app is too small). With
 * 「브라우저 열기: 별도 창」 (src/workroomBrowserPlacement.ts) the sidebar 「브라우저」 opens here: the same BrowserHubPanel,
 * the same native session, in a window of its own that remembers its size and place.
 *
 * In the Mac app Rust creates the one window (`open_agentstoz_browser_window`, src-tauri/src/browser_window.rs) and
 * shows it again when it is opened a second time; closing it while it holds pages only hides it. In the local web build
 * it is an ordinary named `window.open`. Its address carries no parameter.
 */
export const AGENTSTOZ_BROWSER_LABEL='agentstoz-browser';
export const AGENTSTOZ_BROWSER_QUERY='?agentstoz-browser=1';
export const BROWSER_HUB_SHOW_SPACE_LOCAL='agentstoz-browser:show-space-local';
export const BROWSER_WINDOW_PROJECT_KEY='agentstoz:browser-window-project';
export type BrowserWindowProject={spaceId:string;projectId:string};
/** Rust → main window: come forward on this top-level tab (`terminal`, `browser`, or `portal` — the bookmarks page,
 *  「북마크에서 보기」 after the browser added a page). */
export const AGENTSTOZ_MAIN_SHOW_TAB_EVENT='agentstoz-main:show-tab';
export type AgentstozMainTab='terminal'|'browser'|'portal';

/** Exactly `?agentstoz-browser=1`. Anything else is not this window. */
export function parseAgentstozBrowserWindow(search:string):true|null{
  return search===AGENTSTOZ_BROWSER_QUERY?true:null;
}
export const parseAgentstozMainTab=(value:unknown):AgentstozMainTab|null=>value==='terminal'||value==='browser'||value==='portal'?value:null;

export function readBrowserWindowProject(storage:Pick<Storage,'getItem'>):BrowserWindowProject|null{
  try{
    const value=JSON.parse(storage.getItem(BROWSER_WINDOW_PROJECT_KEY)??'null');
    const binding=parseAgentstozSessionBrowser(value);
    return binding?{spaceId:binding.sessionId,projectId:binding.targetId}:null;
  }catch{return null;}
}

export async function openAgentstozBrowserWindow(sessionId?:string,projectId?:string):Promise<void>{
  const binding=parseAgentstozSessionBrowser({sessionId,targetId:projectId});
  // This is only the draft destination for an explicit open. The receiving
  // window still resolves the project from its own registered list.
  try{
    if(binding)localStorage.setItem(BROWSER_WINDOW_PROJECT_KEY,JSON.stringify(binding));
    else localStorage.removeItem(BROWSER_WINDOW_PROJECT_KEY);
  }catch{
    if(binding)throw Error('브라우저 창에 프로젝트를 넘기지 못했습니다.');
  }
  if(isTauri()){
    const {invoke}=await import('@tauri-apps/api/core');
    await invoke('open_agentstoz_browser_window',sessionId?{sessionId}:undefined);
    return;
  }
  const opened=window.open(new URL('/'+AGENTSTOZ_BROWSER_QUERY,window.location.href).toString(),AGENTSTOZ_BROWSER_LABEL,'popup=yes,width=1440,height=960');
  if(!opened)throw new Error('브라우저가 새 창을 막았습니다. 이 페이지의 팝업을 허용한 뒤 다시 눌러 주세요.');
}

const WEB_CHANNEL=AGENTSTOZ_MAIN_SHOW_TAB_EVENT;
/** The same request from inside the main window (its own browser): Rust takes it only from other windows. */
const LOCAL_EVENT='agentstoz-main:show-tab-local';
/** 「워크룸에서 열기」·「앱 창에서 보기」 from the browser window or a Workroom window: the main window, on that tab. */
export async function showAgentstozMain(tab:AgentstozMainTab):Promise<void>{
  if(isTauri()){
    const {getCurrentWindow}=await import('@tauri-apps/api/window');
    if(getCurrentWindow().label==='main'){window.dispatchEvent(new CustomEvent(LOCAL_EVENT,{detail:tab}));return;}
    const {invoke}=await import('@tauri-apps/api/core');
    await invoke('show_agentstoz_main',{tab});
    return;
  }
  if(typeof BroadcastChannel==='undefined')throw new Error('이 브라우저에서는 본창으로 넘길 수 없습니다.');
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.postMessage(tab);channel.close();
}
/** The main window's listener for both transports. Returns the cleanup. */
export function listenAgentstozMainTab(onTab:(tab:AgentstozMainTab)=>void):()=>void{
  let stopped=false,unlisten:(()=>void)|null=null;
  const take=(payload:unknown)=>{const tab=parseAgentstozMainTab(payload);if(tab&&!stopped)onTab(tab);};
  if(isTauri()){
    const local=(event:Event)=>take((event as CustomEvent).detail);
    window.addEventListener(LOCAL_EVENT,local);
    void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_MAIN_SHOW_TAB_EVENT,event=>take(event.payload)))
      .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* The window still came forward; it just keeps its tab. */});
    return ()=>{stopped=true;window.removeEventListener(LOCAL_EVENT,local);unlisten?.();};
  }
  if(typeof BroadcastChannel==='undefined')return ()=>{};
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.onmessage=event=>take(event.data);
  return ()=>{stopped=true;channel.close();};
}

/**
 * 「그 창 보기」: shows the window that holds this session's browser pages, in that session's browser view (`targetId` lets
 * the main window open the session it may not be showing). Resolves to that window's label, or '' when no window holds
 * any (they were closed meanwhile), so the caller can look again. The web build has no built-in browser.
 */
export async function showWorkroomBrowserOwner(sessionId:string,targetId:string):Promise<string>{
  if(!isTauri())return '';
  const {invoke}=await import('@tauri-apps/api/core');
  const owner=await invoke<unknown>('show_workroom_browser_owner',{sessionId,targetId});
  return typeof owner==='string'?owner:'';
}

/** Rust → main window: it holds this Workroom session's pages, so open that session in its browser view (「그 창 보기」). */
export const AGENTSTOZ_MAIN_SHOW_SESSION_BROWSER_EVENT='agentstoz-main:show-session-browser';
export type AgentstozSessionBrowser={sessionId:string;targetId:string};
const OPAQUE_ID=/^[A-Za-z0-9_-]{8,160}$/;
/** Exactly `{sessionId,targetId}`, two opaque ids. Anything else is ignored. */
export function parseAgentstozSessionBrowser(value:unknown):AgentstozSessionBrowser|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const {sessionId,targetId,...rest}=value as Record<string,unknown>;
  return typeof sessionId==='string'&&typeof targetId==='string'&&OPAQUE_ID.test(sessionId)&&OPAQUE_ID.test(targetId)&&!Object.keys(rest).length?{sessionId,targetId}:null;
}
/** The main window's listener for it (the Mac app only). Returns the cleanup. */
export function listenAgentstozSessionBrowser(onSession:(session:AgentstozSessionBrowser)=>void):()=>void{
  if(!isTauri())return ()=>{};
  let stopped=false,unlisten:(()=>void)|null=null;
  void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_MAIN_SHOW_SESSION_BROWSER_EVENT,event=>{const session=parseAgentstozSessionBrowser(event.payload);if(session&&!stopped)onSession(session);}))
    .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* The window still came forward on its Workroom tab. */});
  return ()=>{stopped=true;unlisten?.();};
}
