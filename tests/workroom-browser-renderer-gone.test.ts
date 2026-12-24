import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {APP_LANGUAGES} from '../src/i18n';
import {NATIVE_TARGET_PROBES,OWNED_SETTLE_MS,RENDERER_GONE_REASONS,classifyOwnedPage,rendererGoneFrom,startOwnedBrowser,type NativePageStatus} from '../src/workroomBrowserNavigation';
import {pageErrorTryList,workroomBrowserErrorCopy,workroomBrowserPageErrorCopy} from '../src/workroomBrowserErrorCopy';
import {workroomBrowserStageCopy} from '../src/workroomBrowserStageCopy';
import {PageErrorCard} from '../src/WorkroomBrowserFrameStates';

// 2026-11-07: every page in the Workroom browser said 「페이지가 열리지 않았습니다. 주소를 확인하고 다시 열어 주세요.」.
// The address was fine: the renderer helper had no JIT entitlement, V8 could not reserve its code range and the page's
// renderer ended. CEF says so (OnRenderProcessTerminated); the Workroom now says so too, and tells what to try.
const root=join(import.meta.dir,'..');
const PROFILE='profile_a';

test('only a known termination reason counts; anything else is an omitted field',()=>{
 for(const reason of RENDERER_GONE_REASONS)expect(rendererGoneFrom({rendererGone:reason})).toBe(reason);
 for(const value of [undefined,null,'',1,true,{},[],'CRASHED','gone','toString'])expect(rendererGoneFrom({rendererGone:value})).toBeNull();
 for(const status of [undefined,null,'crashed',['crashed'],{}])expect(rendererGoneFrom(status)).toBeNull();
});

test('a page whose renderer ended is no document, even with a target and a committed address',()=>{
 const gone={rendererGone:'crashed',profileKey:PROFILE};
 expect(classifyOwnedPage({...gone,targetId:'t',url:'https://www.google.com/search?q=x',loading:false},PROFILE)).toEqual({kind:'no-document'});
 // Without it the spent probe budget would read as 「연결이 끊겼습니다」.
 expect(classifyOwnedPage({...gone,readiness:{targetProbes:NATIVE_TARGET_PROBES}},PROFILE)).toEqual({kind:'no-document'});
 expect(classifyOwnedPage({profileKey:PROFILE,readiness:{targetProbes:NATIVE_TARGET_PROBES}},PROFILE)).toEqual({kind:'target-lost'});
 // A closed view or another profile still wins: nothing of this request is left to fail.
 expect(classifyOwnedPage({...gone,closed:true},PROFILE)).toEqual({kind:'closed'});
 expect(classifyOwnedPage({...gone,profileKey:'other'},PROFILE)).toEqual({kind:'profile-changed'});
 // An unknown value from an older or newer native changes nothing.
 expect(classifyOwnedPage({profileKey:PROFILE,targetId:'t',url:'https://example.com/',rendererGone:'eaten'},PROFILE)).toEqual({kind:'ready',targetId:'t',url:'https://example.com/'});
});

test('the start fails as no-document once it settles, navigates once and never connects',async()=>{
 let now=0,navigations=0,statuses=0;const requests:unknown[]=[];
 const clock={now:()=>now,sleep:async(ms:number)=>{now+=ms;}};
 const action=async(operation:'navigate'|'status'|'retarget'):Promise<NativePageStatus>=>{
  if(operation==='navigate'){navigations++;return {};}
  statuses++;return {profileKey:PROFILE,rendererGone:'oom',loading:false};
 };
 const result=await startOwnedBrowser({action,request:async r=>{requests.push(r);return {};},current:()=>true,sessionId:'s',targetId:'p',profileKey:PROFILE,url:'https://www.google.com/search?q=%EB%84%A4%EC%9D%B4%EB%B2%84',connect:true,clock});
 expect(result).toEqual({kind:'failed',failure:'no-document'});
 expect(navigations).toBe(1);expect(requests).toEqual([]);
 // It stops after the settle window, not after the whole probe budget.
 expect(now).toBeGreaterThanOrEqual(OWNED_SETTLE_MS);expect(now).toBeLessThan(OWNED_SETTLE_MS+1000);expect(statuses).toBeGreaterThan(1);
});

test('every language names the ended renderer and suggests what helps, never the address or a dev server',()=>{
 for(const {id} of APP_LANGUAGES){
  const page=workroomBrowserPageErrorCopy(id),card=page.cards['load-renderer-gone'],noDocument=workroomBrowserStageCopy(id).noDocument;
  expect(card.title).toBe(page.rendererTitle);expect(card.tryList).toEqual(page.rendererTryList);
  expect(card.cause).toBe(workroomBrowserErrorCopy(id)['load-renderer-gone']);
  expect(card.cause).not.toBe(noDocument);expect(card.title).not.toBe(noDocument);
  for(const host of ['localhost:5173','192.168.0.12:5173','www.google.com','']){
   const list=pageErrorTryList(page,host,'load-renderer-gone');
   expect(list).toEqual(page.rendererTryList);
   expect(list).not.toContain(page.tryServer);expect(list).not.toContain(page.tryAddress);expect(list).not.toContain(page.tryRemoteAddress);
  }
  // With no address known yet (the renderer ended before the first document), the card still says what happened.
  for(const host of ['','www.google.com']){
   const markup=renderToStaticMarkup(createElement(PageErrorCard,{lang:id,host,code:'load-renderer-gone',onRetry:()=>{},onEditAddress:()=>{}}));
   expect(markup).toContain('data-error-code="load-renderer-gone"');
   expect(markup).toContain(page.rendererTitle);expect(markup).not.toContain(noDocument);
  }
 }
});

test('native records the termination for the Workroom page only, and a new navigation clears it',()=>{
 const native=readFileSync(join(root,'native/workroom-browser/src/lib.rs'),'utf8');
 const handler=native.slice(native.indexOf('wrap_request_handler!{struct RequestGuard'),native.indexOf('thread_local!{static POPUP_BROWSERS'));
 expect(handler).toContain('fn on_render_process_terminated(');
 expect(handler).toContain('if self.record{self.shared.lock().unwrap().renderer_gone=Some(renderer_gone_reason(status));}');
 // A navigation that is allowed in the main frame starts a new renderer: the old end must not fail the new page.
 expect(handler).toContain('if self.record&&!refused&&frame.is_some_and(|f|f.is_main()!=0){let mut s=self.shared.lock().unwrap();s.renderer_gone=None;s.document_generation=s.document_generation.saturating_add(1);}');
 expect(native).toContain('s.load_error=None;s.renderer_gone=None;');
 // A sign-in popup's renderer is not the page on screen.
 expect(native).toContain('RequestGuard::new(self.shared.clone(),self.popup_window==0)');
 expect(native).toContain('"rendererGone":shared.renderer_gone,');
 // The reasons native can send are exactly the ones the app accepts.
 const reasons=native.slice(native.indexOf('fn renderer_gone_reason'),native.indexOf('// `record` is only set'));
 expect([...reasons.matchAll(/\{"([a-z-]+)"\}/g)].map(m=>m[1]).sort()).toEqual([...RENDERER_GONE_REASONS].sort());
});

test('the page card and the native view both react to an ended renderer',()=>{
 const owned=readFileSync(join(root,'src/OwnedWorkroomBrowser.tsx'),'utf8');
 expect(owned).toContain("const loadCode:BrowserErrorCode=rendererGone?'load-renderer-gone':");
 expect(owned).toContain("pageFailed=failure==='no-document'||!!nativePage.loadError||!!rendererGone;");
 // The native view is hidden under the card, as for a load error.
 expect(owned).toContain("const pageError=failure==='no-document'||!!pageStateFrom(nativeStatus).loadError||!!rendererGoneFrom(nativeStatus);");
 expect(owned).toContain('!!nativeStatus?.loadError,rendererGoneFrom(nativeStatus)]);');
});
