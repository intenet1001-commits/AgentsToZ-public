import {useEffect,useId,useImperativeHandle,useLayoutEffect,useRef,useState,type KeyboardEvent as ReactKeyboardEvent,type ReactNode,type Ref} from 'react';
import {Bot,ChevronRight,Globe,LoaderCircle,Plus,X} from 'lucide-react';
import type {Lang} from './i18n';
import {BROWSER_TAB_LIMIT} from './workroomBrowserProtocol';
import {workroomBrowserTabsCopy} from './workroomBrowserTabsCopy';
import {workroomBrowserUiCopy} from './workroomBrowserUiCopy';
import {browserTabShortcutKey} from './workroomBrowserShortcuts';
import './WorkroomBrowserFrameBar.css';
/** One tab of this Workroom's browser, oldest first. */
export type WorkroomBrowserTab={
 /** The native tab name (built-in) or page id (My Chrome). Rendered as `data-tab`. */
 key:string;
 /** What the tab is called: the page title, else its host, else 「새 탭」. */
 title:string;
 host:string;
 /** The page address, shown in the tab's tooltip. */
 url?:string|null;
 /** The tab's page is loading (native tabs[].loading): a spinner replaces the monogram. */
 loading?:boolean;
 /** The AI works in this tab while it holds the page: a violet dot on the monogram. */
 aiActive?:boolean;
 /** A background tab the AI opened for itself (native name `ai<n>`, F11): a tinted tab with a bot glyph, so the person tells it apart. */
 agentTab?:boolean;
 /** Built-in tab whose page went to sleep to free memory (native tabs[].asleep): dimmed until it is shown again. */
 asleep?:boolean;
};
/** What the panel can ask of the strip: focus for entering the browser view, and the tab ⌘1–⌘9 names. */
export type WorkroomBrowserTabStripHandle={focusActive:()=>void;focusTab:(index:number)=>void};
export type WorkroomBrowserTabStripProps={
 tabs:WorkroomBrowserTab[];
 activeKey:string;
 onSelect:(key:string)=>void;
 /** Close (built-in) or remove from the task (My Chrome). */
 onClose?:(key:string)=>void;
 /** Closing the last personal tab returns to the browser start page. */
 closeLastTab?:boolean;
 /** The new-tab button (built-in), or the tab picker (My Chrome). */
 onAdd?:()=>void;
 /** Why the tabs cannot be chosen now (shown as the tooltip). */
 disabledReason?:string;
 /** Why no tab can be added now (shown as the Plus button's tooltip). */
 addDisabledReason?:string;
 source:'owned'|'chrome';
 lang:Lang;
 /** Tabs and their close buttons cannot be used now (a request runs, or the AI holds the page). */
 disabled?:boolean;
 addDisabled?:boolean;
 /** The page stage's id, for `aria-controls`. */
 controlsId?:string;
 handle?:Ref<WorkroomBrowserTabStripHandle>;
 /** Shown in the + button's place while given: the compact 「AgentsToZ AI 사용 중」 badge while the AI holds the page,
  *  when + is locked anyway. It takes the +'s width, so the strip folds no more tabs for the AI than for the person. */
 trailing?:ReactNode;
};
/** A page title worth showing as a tab's name: '' for none, and for the `about:blank` a fresh tab reports as its title
 *  (the address side already hides it), so such a tab falls back to its host, then to 「새 탭」. */
export function browserTabTitle(title:string|null|undefined):string{
 const shown=(title??'').trim();
 return shown&&shown.toLowerCase()!=='about:blank'?shown:'';
}
/** The first letter of the site, without a leading `www.`; none for a tab with no page yet. */
const monogram=(host:string)=>[...host.replace(/^www\./i,'')][0]?.toUpperCase()??'';
/** Chrome's tab geometry: a tab shrinks from 200px down to TAB_MIN, then the strip folds the rest into the ›N menu. The
 *  numbers mirror WorkroomBrowserFrameBar.css (`.wb-tab` min-width, `.wb-tabs` padding, + and ›N widths). */
export const TAB_MIN=76;
/** Below this width only the tab on screen shows its ×, as in Chrome: on a narrow tab a × that appears on hover would
 *  cover most of the title and close a tab the person meant to pick. The number is mirrored by the container query on
 *  `.wb-tab` in WorkroomBrowserFrameBar.css. Middle-click and Delete still close any tab. */
export const TAB_CLOSE_MIN=112;
const TAB_GAP=2,STRIP_PAD=12,ADD_W=30,OVERFLOW_W=46;
/** Which tabs show in a strip `width` px wide, and which go to the ›N menu. The tab on screen is always shown: when it
 *  would be folded it takes the last visible place. Before the strip is measured (width 0) every tab shows. */
export function tabStripFit<T extends {key:string}>(tabs:readonly T[],activeKey:string,width:number,withAdd:boolean):{shown:T[];hidden:T[]}{
 if(width<=0)return {shown:[...tabs],hidden:[]};
 const room=width-STRIP_PAD-(withAdd?ADD_W:0),fits=(px:number)=>Math.max(0,Math.floor((px+TAB_GAP)/(TAB_MIN+TAB_GAP)));
 if(tabs.length<=fits(room))return {shown:[...tabs],hidden:[]};
 const cap=Math.max(1,fits(room-OVERFLOW_W));
 let shown=tabs.slice(0,cap);
 const active=tabs.find(tab=>tab.key===activeKey);
 if(active&&!shown.includes(active))shown=[...shown.slice(0,cap-1),active];
 return {shown,hidden:tabs.filter(tab=>!shown.includes(tab))};
}
/** This Workroom's own tabs, one attached row above the browser bar. While the AI holds the browser it chooses among them
 *  and the person sees the one it uses. Like Chrome, tabs shrink to TAB_MIN; past that a ›N button lists the rest, so
 *  every tab stays one press away. AI-opened tabs carry a tinted background and a bot glyph. */
export function WorkroomBrowserFrameTabStrip({tabs,activeKey,onSelect,onClose,onAdd,disabledReason,addDisabledReason,source,lang,disabled=false,addDisabled=false,closeLastTab=false,controlsId,handle,trailing}:WorkroomBrowserTabStripProps){
 const t=workroomBrowserTabsCopy(lang),ui=workroomBrowserUiCopy(lang).tabs,chrome=source==='chrome';
 const root=useRef<HTMLDivElement>(null),scroller=useRef<HTMLDivElement>(null),[fade,setFade]=useState(''),[focusedKey,setFocusedKey]=useState(activeKey);
 const [width,setWidth]=useState(0),[menuOpen,setMenuOpen]=useState(false),overflowButton=useRef<HTMLButtonElement>(null),menuList=useRef<HTMLDivElement>(null),menuId=useId();
 const keyboardChoice=useRef<string|null>(null);
 const buttons=()=>[...(scroller.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')??[])];
 useImperativeHandle(handle,()=>({
  focusActive:()=>(buttons().find(b=>b.getAttribute('aria-selected')==='true')??buttons()[0])?.focus(),
  // ⌘1–⌘9 name a tab by its place among all tabs; a folded one is reached through ›N.
  focusTab:index=>{const key=tabsRef.current[index]?.key;(key?buttons().find(b=>b.getAttribute('data-tab')===key):undefined)?.focus();},
 }),[]);
 const tabsRef=useRef(tabs);tabsRef.current=tabs;
 const {shown,hidden}=tabStripFit(tabs,activeKey,width,!!onAdd||!!trailing);
 // The tab on screen is always in view, also after the strip narrows (browser view back to split). Only the strip
 // scrolls: scrollIntoView could move the panel, and the native page with it. Edges with tabs beyond them then fade.
 const fadeOf=(node:HTMLElement)=>[node.scrollLeft>1&&'start',node.scrollLeft+node.clientWidth<node.scrollWidth-1&&'end'].filter(Boolean).join(' ');
 const reveal=useRef(()=>{});
 reveal.current=()=>{
  const node=scroller.current,tab=node?.querySelector<HTMLElement>('[data-active]');if(!node)return;
  if(tab){const right=tab.offsetLeft+tab.offsetWidth;
   if(tab.offsetLeft<node.scrollLeft)node.scrollLeft=tab.offsetLeft;else if(right>node.scrollLeft+node.clientWidth)node.scrollLeft=right-node.clientWidth;}
  setFade(fadeOf(node));
 };
 useEffect(()=>{
  const node=scroller.current,box=root.current;if(!node||!box)return;
  const scrolled=()=>setFade(fadeOf(node)),observer=new ResizeObserver(()=>{setWidth(box.clientWidth);reveal.current();});
  observer.observe(node);observer.observe(box);node.addEventListener('scroll',scrolled,{passive:true});
  return()=>{observer.disconnect();node.removeEventListener('scroll',scrolled);};
 },[]);
 useLayoutEffect(()=>reveal.current(),[activeKey,tabs.length,shown.length]);
 // Removing the chosen menu item drops keyboard focus. Keep it on the launcher until the host selects the tab.
 useLayoutEffect(()=>{
  if(keyboardChoice.current!==activeKey||disabled||document.activeElement!==overflowButton.current)return;
  keyboardChoice.current=null;
  buttons().find(tab=>tab.dataset.tab===activeKey)?.focus({preventScroll:true});
 },[activeKey,disabled]);
 useEffect(()=>setFocusedKey(activeKey),[activeKey]);
 // Nothing left to list: the menu closes by itself.
 useEffect(()=>{if(!hidden.length)setMenuOpen(false);},[hidden.length]);
 // The menu closes on any press outside it. It is a role=menu, so the native page steps aside while it is open.
 useEffect(()=>{
  if(!menuOpen)return;
  // With every item locked (the AI holds the page) focus the menu itself, so Escape still lands here.
  (menuList.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')??menuList.current)?.focus();
  const outside=(event:PointerEvent)=>{const target=event.target as Node;if(!menuList.current?.contains(target)&&!overflowButton.current?.contains(target))setMenuOpen(false);};
  document.addEventListener('pointerdown',outside,true);return()=>document.removeEventListener('pointerdown',outside,true);
 },[menuOpen]);
 const showClose=!!onClose&&(chrome||closeLastTab||tabs.length>1);
 const closable=()=>showClose&&!disabled;
 const full=tabs.length>=BROWSER_TAB_LIMIT;
 const onKey=(event:ReactKeyboardEvent<HTMLButtonElement>,index:number,tab:WorkroomBrowserTab)=>{
  const list=buttons(),go=(to:number)=>{event.preventDefault();list[(to+list.length)%list.length]?.focus();};
  if(event.key==='ArrowRight')go(index+1);else if(event.key==='ArrowLeft')go(index-1);else if(event.key==='Home')go(0);else if(event.key==='End')go(list.length-1);
  else if((event.key==='Delete'||event.key==='Backspace')&&closable()){event.preventDefault();list[index+1===list.length?index-1:index+1]?.focus();onClose!(tab.key);}
 };
 const onMenuKey=(event:ReactKeyboardEvent<HTMLDivElement>)=>{
  const list=[...(menuList.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)')??[])],at=list.indexOf(document.activeElement as HTMLButtonElement);
  const move=(to:number)=>{event.preventDefault();list[(to+list.length)%list.length]?.focus();};
  if(event.key==='ArrowDown')move(at+1);else if(event.key==='ArrowUp')move(at<0?list.length-1:at-1);else if(event.key==='Home')move(0);else if(event.key==='End')move(list.length-1);
  else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setMenuOpen(false);overflowButton.current?.focus();}else if(event.key==='Tab')setMenuOpen(false);
 };
 const held=disabled?(disabledReason??ui.heldTip):undefined;
 const focusKey=shown.some(tab=>tab.key===focusedKey)?focusedKey:shown.some(tab=>tab.key===activeKey)?activeKey:shown[0]?.key;
 const addLocked=disabled||addDisabled||full,addReasonId=useId();
 // A blocked + always says why: its own reason first (the AI holds it, a tab is opening, the limit), else the strip's.
 const addTip=addLocked?addDisabledReason??held??(full?ui.limitTip:chrome?t.add:t.newTab):chrome?t.add:ui.newTabTip;
 const tipOf=(x:WorkroomBrowserTab,index:number)=>{const key=browserTabShortcutKey(index),name=browserTabTitle(x.title)||t.newTab;
  return [name,x.url&&x.url!==name&&x.url!=='about:blank'?x.url:'',x.asleep?t.asleepTip:'',x.agentTab?t.agentTabTip:'',held??(key?ui.jumpTip.replace('{key}',key):'')].filter(Boolean).join('\n');};
 const icon=(x:WorkroomBrowserTab)=><span className="wb-tab-icon" aria-hidden="true">{x.loading?<LoaderCircle className="wb-spin" size={12} strokeWidth={2}/>:x.agentTab?<Bot className="wb-tab-bot" size={13} strokeWidth={1.9}/>:monogram(x.host)?<span className="wb-tab-monogram">{monogram(x.host)}</span>:<Globe size={12} strokeWidth={1.75}/>}{x.aiActive&&<span className="wb-tab-ai"/>}</span>;
 const overflowLabel=t.overflow.replace('{n}',String(hidden.length));
 const prefix=chrome?'workroom-browser':'owned-browser';
 return <div ref={root} className={`wb-tabs${disabled?' wb-tabs--held':''}`} role="tablist" aria-label={t.tabLabel} data-testid={chrome?'workroom-browser-tab-set':'owned-browser-tabs'} data-source={source} data-overflow={hidden.length||undefined} title={held??(full?ui.limitTip:t.only)}>
  <div className="wb-tabs-scroll" ref={scroller} data-fade={fade||undefined}>
   {shown.map(x=>{const index=tabs.indexOf(x),on=x.key===activeKey,name=browserTabTitle(x.title)||t.newTab,shortcut=!chrome&&!disabled&&index<6?browserTabShortcutKey(index):undefined;
    return <div key={x.key} className="wb-tab" role="presentation" data-active={on?'':undefined} data-asleep={x.asleep?'':undefined} data-agent-tab={x.agentTab?'':undefined} data-testid={chrome?'workroom-browser-tab-item':'owned-browser-tab-item'} data-tab-key={x.key} data-closable={onClose&&showClose&&!disabled?'':undefined}>
     <button type="button" role="tab" className="wb-tab-main" aria-selected={on} aria-controls={controlsId} aria-keyshortcuts={shortcut?`Meta+${shortcut.slice(1)}`:undefined} tabIndex={x.key===focusKey?0:-1} data-tab={x.key} data-testid={chrome?'workroom-browser-tab-show':'owned-browser-tab'} data-loading={x.loading?'':undefined} title={tipOf(x,index)} disabled={disabled}
      onFocus={()=>setFocusedKey(x.key)} onClick={()=>onSelect(x.key)} onKeyDown={event=>onKey(event,shown.indexOf(x),x)} onMouseDown={event=>{if(event.button===1)event.preventDefault();}} onAuxClick={event=>{if(event.button===1&&closable()){event.preventDefault();onClose!(x.key);}}}>
      {icon(x)}
      <span className="wb-tab-title">{name}</span>
      {x.agentTab&&<span className="wb-sr-only">{t.agentTabLabel}</span>}
     </button>
     {onClose&&showClose&&<button type="button" className="wb-tab-close" data-testid={chrome?'workroom-browser-tab-release':'owned-browser-tab-close'} aria-label={`${chrome?t.release:t.closeTab}: ${name}`} title={chrome?t.releaseTabTip:t.closeTab} tabIndex={-1} disabled={disabled} onClick={()=>onClose(x.key)}><X size={14} strokeWidth={1.75} aria-hidden/></button>}
    </div>;})}
  </div>
  {hidden.length>0&&<div className="wb-tab-overflow-anchor" data-workroom-local-escape="" onKeyDown={event=>{if(event.key!=='Escape'||!menuOpen)return;event.preventDefault();event.stopPropagation();setMenuOpen(false);overflowButton.current?.focus();}}>
   <button type="button" ref={overflowButton} className="wb-tab-overflow" data-testid={`${prefix}-tab-overflow`} aria-label={overflowLabel} title={overflowLabel} aria-haspopup="menu" aria-expanded={menuOpen} aria-controls={menuOpen?menuId:undefined} onBlur={()=>{keyboardChoice.current=null;}} onClick={()=>setMenuOpen(open=>!open)}>
    <ChevronRight size={13} strokeWidth={2} aria-hidden/><span>{hidden.length}</span>
   </button>
   {menuOpen&&<div className="wb-menu wb-tab-overflow-menu" id={menuId} role="menu" tabIndex={-1} ref={menuList} aria-label={overflowLabel} data-testid={`${prefix}-tab-overflow-menu`} data-workroom-local-escape="" onKeyDown={onMenuKey}>
    {hidden.map(x=>{const name=browserTabTitle(x.title)||t.newTab;
     return <button key={x.key} type="button" role="menuitem" className="wb-menu-item wb-tab-overflow-item" data-testid={`${prefix}-tab-overflow-item`} data-tab-key={x.key} data-agent-tab={x.agentTab?'':undefined} data-asleep={x.asleep?'':undefined} title={tipOf(x,tabs.indexOf(x))} disabled={disabled}
      onClick={event=>{
       if(event.detail===0){keyboardChoice.current=x.key;overflowButton.current?.focus({preventScroll:true});}
       setMenuOpen(false);onSelect(x.key);
      }}>
      {icon(x)}<span className="wb-tab-title">{name}</span>{x.agentTab&&<span className="wb-sr-only">{t.agentTabLabel}</span>}
     </button>;})}
   </div>}
  </div>}
  {trailing??(onAdd&&<button type="button" className="wb-icon-btn wb-tab-add" data-testid={chrome?'workroom-browser-add-tab':'owned-browser-new-tab'} aria-label={chrome?t.add:t.newTab} aria-describedby={addLocked?addReasonId:undefined} data-reason={addLocked?addTip:undefined} title={addTip} disabled={addLocked} onClick={()=>onAdd()}><Plus size={16} strokeWidth={1.75} aria-hidden/></button>)}
  {!trailing&&onAdd&&addLocked&&<span id={addReasonId} className="wb-sr-only">{addTip}</span>}
 </div>;
}
