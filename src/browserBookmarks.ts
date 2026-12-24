import {isTauri} from './lib/env';

/**
 * 「북마크에 추가」 from the built-in browser (2026-11-20). The page on screen goes into the app's bookmarks page
 * (src/PortalManager.tsx, `portal.json`) through `portal_add_bookmark` (src-tauri/src/portal_bookmark.rs), which takes
 * the same lock and write path as the bookmarks page itself and then emits `portal-changed` to every window.
 *
 * Since 2026-11-23 the star opens a panel, as in Chrome: the page is saved at once and the panel renames it, moves it to
 * another category or removes it (`portal_update_bookmark`, `portal_remove_bookmark`). Those touch only the bookmark of
 * the page on screen — each call names the item id and the page address.
 */
export const PORTAL_CHANGED_EVENT='portal-changed';
const URL_MAX=2048;
/** The category the panel chose last: a per-viewer convenience, so the next page lands where the person filed the last. */
const LAST_CATEGORY_KEY='agentstoz.browser.bookmark-category';

export type BrowserBookmarkCategory={id:string;name:string};
export type BrowserBookmarkItem={id:string;name:string;category:string};
export type BrowserBookmarkStatus={bookmarkable:boolean;bookmarked:boolean;item?:BrowserBookmarkItem;categories:BrowserBookmarkCategory[]};
export type BrowserBookmarkAdded={status:'added'|'exists';item:BrowserBookmarkItem;categories:BrowserBookmarkCategory[]};
export type BrowserBookmarkChanged={status:'updated'|'removed';item:BrowserBookmarkItem;categories:BrowserBookmarkCategory[]};
/** What `portal-changed` says happened: the browser added, edited or removed one bookmark, or the page saved. */
export type PortalChange={reason:string|null;id:string|null};

/** The address the star would save: an http(s) page with a host and no user name or password, or null. */
export function bookmarkableAddress(url:string|null|undefined):string|null{
 const raw=(url??'').trim();
 if(!raw||raw.length>URL_MAX)return null;
 let parsed:URL;
 try{parsed=new URL(raw);}catch{return null;}
 if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')return null;
 if(!parsed.hostname||parsed.username||parsed.password)return null;
 return parsed.href;
}

const item=(value:unknown):BrowserBookmarkItem|undefined=>{
 if(!value||typeof value!=='object')return undefined;
 const {id,name,category}=value as Record<string,unknown>;
 return typeof id==='string'&&id&&typeof name==='string'?{id,name,category:typeof category==='string'?category:''}:undefined;
};
const categories=(value:unknown):BrowserBookmarkCategory[]=>Array.isArray(value)
 ?value.flatMap(entry=>{const {id,name}=(entry??{}) as Record<string,unknown>;return typeof id==='string'&&id?[{id,name:typeof name==='string'&&name?name:id}]:[];})
 :[];

export function lastBookmarkCategory():string{try{return localStorage.getItem(LAST_CATEGORY_KEY)??'';}catch{return '';}}
export function rememberBookmarkCategory(id:string){try{if(id)localStorage.setItem(LAST_CATEGORY_KEY,id);else localStorage.removeItem(LAST_CATEGORY_KEY);}catch{/* A convenience only. */}}

async function call(command:string,args:Record<string,unknown>):Promise<Record<string,unknown>>{
 if(!isTauri())throw new Error('북마크는 앱에서만 바꿀 수 있습니다.');
 const {invoke}=await import('@tauri-apps/api/core');
 const value=await invoke<unknown>(command,args);
 return (value&&typeof value==='object'?value:{}) as Record<string,unknown>;
}

/** Whether this address is bookmarked. Null where there is no app to ask (the web build has no built-in browser). */
export async function browserBookmarkStatus(url:string):Promise<BrowserBookmarkStatus|null>{
 if(!isTauri()||!bookmarkableAddress(url))return null;
 const v=await call('portal_bookmark_status',{url});
 if(typeof v.bookmarkable!=='boolean')throw new Error('북마크 상태를 확인하지 못했습니다.');
 return {bookmarkable:v.bookmarkable===true,bookmarked:v.bookmarked===true,item:item(v.item),categories:categories(v.categories)};
}

/** Adds the page, or names the bookmark that already has its address. `category` defaults to the panel's last choice. */
export async function addBrowserBookmark(url:string,title:string|null|undefined,category:string=lastBookmarkCategory()):Promise<BrowserBookmarkAdded>{
 const address=bookmarkableAddress(url);
 if(!address)throw new Error('http 또는 https 웹 페이지만 북마크할 수 있습니다.');
 const v=await call('portal_add_bookmark',{url:address,title:title?.trim()||null,category:category||null});
 const saved=item(v.item);
 if((v.status!=='added'&&v.status!=='exists')||!saved)throw new Error('북마크에 추가했는지 확인하지 못했습니다.');
 return {status:v.status,item:saved,categories:categories(v.categories)};
}

/** The panel's 「완료」: renames the page's bookmark and/or files it under another category (`''` is 「미분류」). */
export async function updateBrowserBookmark(id:string,url:string,change:{name?:string;category?:string}):Promise<BrowserBookmarkChanged>{
 const address=bookmarkableAddress(url);
 if(!address||!id)throw new Error('이 페이지의 북마크를 찾지 못했습니다.');
 const v=await call('portal_update_bookmark',{id,url:address,name:change.name??null,category:change.category??null});
 const saved=item(v.item);
 if(v.status!=='updated'||!saved)throw new Error('북마크를 바꿨는지 확인하지 못했습니다.');
 if(change.category!==undefined)rememberBookmarkCategory(saved.category);
 return {status:'updated',item:saved,categories:categories(v.categories)};
}

/** The panel's 「삭제」. */
export async function removeBrowserBookmark(id:string,url:string):Promise<BrowserBookmarkChanged>{
 const address=bookmarkableAddress(url);
 if(!address||!id)throw new Error('이 페이지의 북마크를 찾지 못했습니다.');
 const v=await call('portal_remove_bookmark',{id,url:address});
 const removed=item(v.item);
 if(v.status!=='removed'||!removed)throw new Error('북마크를 지웠는지 확인하지 못했습니다.');
 return {status:'removed',item:removed,categories:categories(v.categories)};
}

/** Every window hears what the browser added, edited or removed. Returns the cleanup. */
export function listenPortalChanged(onChange:(change:PortalChange)=>void):()=>void{
 if(!isTauri())return ()=>{};
 let stopped=false,unlisten:(()=>void)|null=null;
 void import('@tauri-apps/api/event').then(({listen})=>listen<unknown>(PORTAL_CHANGED_EVENT,event=>{
  if(stopped)return;
  const payload=event.payload&&typeof event.payload==='object'?event.payload as Record<string,unknown>:{};
  onChange({reason:typeof payload.reason==='string'?payload.reason:null,id:typeof payload.id==='string'?payload.id:null});
 })).then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* Without the event the page still reads the file when it opens. */});
 return ()=>{stopped=true;unlisten?.();};
}
