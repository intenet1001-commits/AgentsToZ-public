import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {TAB_SLEEP_AFTER_MS,TABS_KEPT_AWAKE,tabsToSleep} from '../src/workroomBrowserSleep';

const now=1_000_000_000;
const tab=(name:string,extra:Record<string,unknown>={})=>({tab:name,url:`https://example.com/${name}`,targetId:`t-${name}`,...extra});
const old=now-TAB_SLEEP_AFTER_MS;

test('only tabs hidden long enough sleep, beyond the ones kept awake', ()=>{
 const tabs=['main','p1','p2','p3','p4','p5'].map(n=>tab(n));
 const lastShown=new Map([['p1',now-1000],['p2',now-2000],['p3',old-1],['p4',old-5],['p5',now-TAB_SLEEP_AFTER_MS+1]]);
 // main (on screen), p1, p2 are the three most recent and stay; p5 is not old enough.
 expect(TABS_KEPT_AWAKE).toBe(3);
 expect(tabsToSleep({tabs,active:'main',lastShown,now}).sort()).toEqual(['p3','p4']);
});

test('the tab on screen never sleeps, even if never recorded', ()=>{
 const tabs=['main','p1','p2','p3','p4'].map(n=>tab(n));
 const lastShown=new Map(tabs.map(x=>[x.tab,old-1]));
 expect(tabsToSleep({tabs,active:'p4',lastShown,now})).not.toContain('p4');
});

test('a tab never seen before counts as just seen', ()=>{
 const tabs=['main','p1','p2','p3','p4'].map(n=>tab(n));
 expect(tabsToSleep({tabs,active:'main',lastShown:new Map(),now})).toEqual([]);
});

test('closing, loading, already asleep, popup, non-web and AI pages are left alone', ()=>{
 const tabs=[tab('main'),tab('a'),tab('b'),tab('c',{closing:true}),tab('d',{loading:true}),tab('e',{asleep:true}),tab('f',{popupCount:1}),tab('g',{url:'about:blank'}),tab('h'),tab('i')];
 const lastShown=new Map(tabs.map(x=>[x.tab,old-1]));lastShown.set('a',now-1);lastShown.set('b',now-2);
 expect(tabsToSleep({tabs,active:'main',lastShown,now,aiPages:new Set(['t-h'])})).toEqual(['i']);
});

test('the native layer keeps the guards the policy relies on', ()=>{
 const lib=readFileSync(new URL('../native/workroom-browser/src/lib.rs',import.meta.url),'utf8');
 // Refusals: unsaved work, AI holding or attached, on screen, POST result.
 for(const guard of ['s.typed','!s.human','s.secret_protected','devtools_bridge::in_use(key)','atz_container_visible(view.container)','current_entry_posts(&view.browser)'])expect(lib).toContain(guard);
 // AI taking control wakes every page; showing or navigating a sleeping tab wakes it.
 expect(lib).toContain('"lock"=>{wake(view);');
 expect(lib).toMatch(/asleep\.is_some\(\)&&matches!\(op,"frame"\|"back"\|"forward"\|"reload"\|"navigate"\|"retarget"\)\{wake\(view\)/);
 // The freed page must leave the back-forward cache, or memory goes up.
 expect(lib).toContain('Memory.simulatePressureNotification');
});
