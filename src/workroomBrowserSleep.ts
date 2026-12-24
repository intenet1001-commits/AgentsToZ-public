/**
 * Which built-in browser tabs to put to sleep. A sleeping tab keeps its place, title, address, history and DevTools
 * target, but its page is freed; showing it brings the page back where it was (native `sleep`/wake, see
 * native/workroom-browser/src/lib.rs). Measured 2026-11-28 with 8 tabs: a hidden page used 63 MB of physical memory,
 * a sleeping one 28 MB (its empty renderer); a heavy real page saves far more. Ego Lite keeps every hidden page in
 * memory.
 *
 * The native layer refuses a tab with unsaved work (typing since it loaded, an edited form, playing media, a POST
 * result), one an AI holds or has attached, and one on screen. This policy only decides who is old enough to ask.
 */
export const TAB_SLEEP_AFTER_MS=10*60_000;
/** The tab on screen and the next most recently shown ones never sleep, however long ago they were looked at. */
export const TABS_KEPT_AWAKE=3;
export const TAB_SLEEP_CHECK_MS=60_000;

export type SleepCandidate={tab:string;targetId?:string|null;url?:string|null;closing?:boolean;loading?:boolean;asleep?:boolean;popupCount?:number};

export function tabsToSleep(input:{tabs:readonly SleepCandidate[];active:string;lastShown:ReadonlyMap<string,number>;now:number;aiPages?:ReadonlySet<string>}):string[]{
 const {tabs,active,lastShown,now,aiPages}=input;
 const seen=(tab:string)=>tab===active?now:lastShown.get(tab)??now;
 const awake=tabs.filter(x=>!x.closing&&!x.asleep).sort((a,b)=>seen(b.tab)-seen(a.tab));
 const kept=new Set(awake.slice(0,TABS_KEPT_AWAKE).map(x=>x.tab));kept.add(active);
 return awake.filter(x=>!kept.has(x.tab)&&!x.loading&&!(x.popupCount??0)&&/^https?:\/\//.test(x.url??'')
  &&!(x.targetId&&aiPages?.has(x.targetId))&&now-seen(x.tab)>=TAB_SLEEP_AFTER_MS).map(x=>x.tab);
}
