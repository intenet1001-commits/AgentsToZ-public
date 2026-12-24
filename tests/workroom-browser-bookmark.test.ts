import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {bookmarkableAddress,PORTAL_CHANGED_EVENT} from '../src/browserBookmarks';
import {WorkroomBrowserFrameToolbar,type WorkroomBrowserBookmarkPanel,type WorkroomBrowserToolbarBookmark,type WorkroomBrowserToolbarProps} from '../src/WorkroomBrowserFrameToolbar';

const noop=()=>{};
const read=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
const bookmark=(extra:Partial<WorkroomBrowserToolbarBookmark>={}):WorkroomBrowserToolbarBookmark=>({saved:false,onAdd:noop,onShow:noop,...extra});
const toolbar=(extra:Partial<WorkroomBrowserToolbarProps>={})=>renderToStaticMarkup(createElement(WorkroomBrowserFrameToolbar,{
 lang:'ko',url:'https://example.com/docs',pageUrl:'https://example.com/docs',onUrlChange:noop,onSubmit:noop,disabled:false,readOnly:false,phase:null,...extra}));
const tag=(html:string,testId:string)=>html.match(new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`))?.[0]??null;

test('only an http(s) page with a host and no user name or password can be bookmarked',()=>{
 expect(bookmarkableAddress('https://Example.com')).toBe('https://example.com/');
 expect(bookmarkableAddress(' http://localhost:5173/a?b=1#c ')).toBe('http://localhost:5173/a?b=1#c');
 for(const bad of [null,undefined,'','about:blank','file:///etc/hosts','chrome://settings','javascript:alert(1)','data:text/html,x','https://user:pw@example.com/','https://user@example.com/','not a url',`https://example.com/${'a'.repeat(2048)}`])
  expect(bookmarkableAddress(bad)).toBeNull();
});

test('the star adds the page, and once saved it is filled and opens its panel',()=>{
 expect(tag(toolbar(),'workroom-browser-bookmark')).toBeNull();
 const add=tag(toolbar({bookmark:bookmark()}),'workroom-browser-bookmark')!;
 expect(add).toContain('aria-pressed="false"');
 expect(add).toContain('aria-label="북마크에 추가"');
 expect(add).toContain('title="북마크에 추가 (⌘D)"');
 expect(add).toContain('type="button"');
 expect(add).not.toContain('disabled');
 const saved=tag(toolbar({bookmark:bookmark({saved:true})}),'workroom-browser-bookmark')!;
 expect(saved).toContain('aria-pressed="true"');
 expect(saved).toContain('aria-label="북마크에 있음"');
 // Busy (an add on its way) or disabled locks it.
 for(const extra of [{busy:true},{disabled:true}])expect(tag(toolbar({bookmark:bookmark(extra)}),'workroom-browser-bookmark')).toContain('disabled=""');
 // Reading the address is not driving the page: the star stays while the AI holds the page.
 expect(tag(toolbar({readOnly:true,bookmark:bookmark()}),'workroom-browser-bookmark')).not.toContain('disabled');
});

test('the star names the page on screen, so it steps aside while another address is typed',()=>{
 expect(tag(toolbar({url:'https://other.example/',bookmark:bookmark()}),'workroom-browser-bookmark')).toBeNull();
 // Clearing the field is not another address.
 expect(tag(toolbar({url:'',bookmark:bookmark()}),'workroom-browser-bookmark')).not.toBeNull();
});

test('after an add the bar says what happened and offers the bookmarks page',()=>{
 const added=toolbar({bookmark:bookmark({saved:true,note:{kind:'added'}})});
 expect(tag(added,'workroom-browser-bookmark-note')).toContain('role="status"');
 expect(added).toContain('북마크에 추가했습니다');
 expect(tag(added,'workroom-browser-bookmark-show')).not.toBeNull();
 expect(toolbar({bookmark:bookmark({saved:true,note:{kind:'exists'}})})).toContain('이미 북마크에 있습니다');
 const failed=toolbar({bookmark:bookmark({note:{kind:'failed'}})});
 expect(tag(failed,'workroom-browser-bookmark-note')).toContain('data-tone="danger"');
 expect(failed).toContain('북마크에 추가하지 못했습니다');
 expect(tag(failed,'workroom-browser-bookmark-show')).toBeNull();
 // A page with a star gets a menu (「이 페이지를 북마크에 추가」) even with no other verb.
 expect(tag(toolbar({pageUrl:null,bookmark:bookmark()}),'workroom-browser-menu')).not.toBeNull();
});

test('the browser, the bookmarks page and Rust name the same commands, event and shortcut',()=>{
 const owned=read('src/OwnedWorkroomBrowser.tsx');
 expect(owned).toContain('bookmark={bookmarkUrl||bookmarkPanel?{saved:bookmarkSaved');
 expect(owned).toContain("void showAgentstozMain('portal')");
 // The native ⌘D reaches the panel (native/workroom-browser/src/shortcut.rs forwards it).
 expect(owned).toContain('!/^[lr\\[\\]tTd1-6]$/.test(detail.key)');
 expect(read('native/workroom-browser/src/shortcut.rs')).toContain("matches!(key, 'l' | 'r' | '[' | ']' | 't' | 'd' | '1'..='6')");
 expect(read('native/workroom-browser/src/cocoa.m')).toContain('@[@"l",@"r",@"[",@"]",@"t",@"T",@"d",@"1",@"2",@"3",@"4",@"5",@"6"]');
 const rust=read('src-tauri/src/portal_bookmark.rs'),lib=read('src-tauri/src/lib.rs');
 expect(rust).toContain(`pub(crate) const PORTAL_CHANGED_EVENT: &str = "${PORTAL_CHANGED_EVENT}";`);
 expect(lib).toContain('portal_bookmark::portal_bookmark_status,');
 expect(lib).toContain('portal_bookmark::portal_add_bookmark,');
 expect(lib).toContain('portal_bookmark::portal_update_bookmark,');
 expect(lib).toContain('portal_bookmark::portal_remove_bookmark,');
 expect(lib).toContain('known_item_ids: Option<Vec<String>>');
 const api=read('src/browserBookmarks.ts');
 expect(api).toContain("call('portal_add_bookmark',{url:address,title:title?.trim()||null,category:category||null})");
 expect(api).toContain("call('portal_update_bookmark',{id,url:address,name:change.name??null,category:change.category??null})");
 expect(api).toContain("call('portal_remove_bookmark',{id,url:address})");
 // Each browser change names its reason, and the bookmarks page applies that one item.
 for(const reason of ['browser-bookmark','browser-bookmark-update','browser-bookmark-remove'])expect(rust).toContain(`"${reason}"`);
 const page=read('src/PortalManager.tsx');
 expect(page).toContain("change.reason === 'browser-bookmark-update'");
 expect(page).toContain("change.reason === 'browser-bookmark-remove'");
 // The main window takes 「북마크에서 보기」 from the browser window and Workroom windows.
 expect(read('src-tauri/src/browser_window.rs')).toContain('matches!(tab,"terminal"|"browser"|"portal")');
});

const panel=(extra:Partial<WorkroomBrowserBookmarkPanel>={}):WorkroomBrowserBookmarkPanel=>({kind:'added',id:'b1',name:'인프런 - Google',category:'cat-study',
 categories:[{id:'cat-ai',name:'AI 도구'},{id:'cat-study',name:'공부'}],onDone:noop,onRemove:noop,onClose:noop,...extra});

test('after an add the star opens a panel to rename, file under a category or remove the bookmark',()=>{
 const html=toolbar({bookmark:bookmark({saved:true,onEdit:noop,panel:panel()})});
 const dialog=tag(html,'workroom-browser-bookmark-panel')!;
 // A modal dialog, so the native page steps aside as it does for the menu.
 expect(dialog).toContain('role="dialog"');
 expect(dialog).toContain('aria-modal="true"');
 expect(dialog).toContain('data-workroom-local-escape=""');
 expect(html).toContain('북마크에 추가했습니다');
 expect(tag(html,'workroom-browser-bookmark-name')).toContain('value="인프런 - Google"');
 // 「미분류」 comes first; the bookmark's own category is selected.
 const select=html.slice(html.indexOf('data-testid="workroom-browser-bookmark-category"'),html.indexOf('</select>'));
 expect(select.indexOf('미분류')).toBeLessThan(select.indexOf('AI 도구'));
 expect(select).toMatch(/<option value="cat-study" selected="">공부<\/option>/);
 for(const id of ['workroom-browser-bookmark-remove','workroom-browser-bookmark-show','workroom-browser-bookmark-done'])expect(tag(html,id)).not.toContain('disabled');
 // While the panel is open the short line steps aside.
 expect(tag(toolbar({bookmark:bookmark({saved:true,note:{kind:'added'},panel:panel()})}),'workroom-browser-bookmark-note')).toBeNull();
});

test('the panel says which bookmark it edits, locks while a change is on its way and names a failure',()=>{
 expect(toolbar({bookmark:bookmark({saved:true,panel:panel({kind:'exists'})})})).toContain('이미 북마크에 있습니다');
 expect(toolbar({bookmark:bookmark({saved:true,panel:panel({kind:'edit'})})})).toContain('북마크 수정');
 const busy=toolbar({bookmark:bookmark({saved:true,panel:panel({busy:true})})});
 for(const id of ['workroom-browser-bookmark-name','workroom-browser-bookmark-category','workroom-browser-bookmark-remove','workroom-browser-bookmark-done'])expect(tag(busy,id)).toContain('disabled=""');
 const failed=toolbar({bookmark:bookmark({saved:true,panel:panel({error:'그 카테고리가 없습니다.'})})});
 expect(tag(failed,'workroom-browser-bookmark-error')).toContain('role="alert"');
 expect(failed).toContain('그 카테고리가 없습니다.');
 // A category deleted on the bookmarks page meanwhile shows as 「미분류」, not as a blank choice.
 const gone=toolbar({bookmark:bookmark({saved:true,panel:panel({category:'deleted'})})});
 expect(gone).toMatch(/<option value="" selected="">미분류<\/option>/);
});

test('on a saved page the star and the menu edit the bookmark, and the menu still opens the bookmarks page',()=>{
 const saved=tag(toolbar({bookmark:bookmark({saved:true,onEdit:noop})}),'workroom-browser-bookmark')!;
 expect(saved).toContain('title="북마크에 있음 — 눌러서 이름·카테고리 바꾸기"');
 // Without an editor (an older caller) the filled star keeps opening the bookmarks page.
 expect(toolbar({bookmark:bookmark({saved:true})})).not.toContain('workroom-browser-bookmark-panel');
 expect(toolbar({bookmark:bookmark({note:{kind:'removed'}})})).toContain('북마크에서 삭제했습니다');
 expect(tag(toolbar({bookmark:bookmark({note:{kind:'removed'}})}),'workroom-browser-bookmark-show')).toBeNull();
});
