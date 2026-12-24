import {BROWSER_TAB_LIMIT,type BrowserOwner} from './workroomBrowserProtocol';
import type {WorkroomBrowserUiCopy} from './workroomBrowserUiCopy';

/**
 * Whether the person can open another tab of the built-in browser now (the strip's + and ⌘T), and the one reason when
 * not. Pure: what is on screen in, one decision out; the panel runs it and says the reason, so + is never off in silence.
 *
 * - No connection at all (never connected, a failed connect, a reloaded screen) is not a reason: the page is the person's.
 * - Only a native open or close in progress blocks it (`busy`), never another tab that is still loading.
 * - The limit counts tabs that are still closing, as native does (lib.rs `TABS_PER_WORKROOM`).
 * - Without a connection, pages of another saved task than the one a new page would open for (`otherProfile`) are not
 *   joined: that page closes them all first (OwnedWorkroomBrowser `open`), so a new tab would go with them.
 */
export type BrowserTabAddBlock='unavailable'|'disconnected'|'ai'|'busy'|'full'|'cleaning'|'other-task';
export type BrowserTabAddDecision={kind:'add'}|{kind:'focus-address'}|{kind:'blocked';reason:BrowserTabAddBlock};
export type BrowserTabAddInput={
 /** The embedded browser's `availability` (null while it is asked). */
 available:boolean|null;
 /** Native lists this Workroom's tabs, so it can hold more than one. */
 tabsSupported:boolean;
 /** A page is open. Before the first one ⌘T only puts the person in the address bar. */
 opened:boolean;
 /** This Workroom's connection, or null when there is none. */
 workspace:{owner:BrowserOwner;connection:'connected'|'disconnected'}|null;
 /** A native open or close of this browser is in progress. */
 busy:boolean;
 /** Native tabs not closed yet, those still closing included. */
 tabs:number;
 /** How many of them are still closing. */
 closing:number;
 /** No connection, and the open pages run in another profile than a new request would use. */
 otherProfile?:boolean;
};
export function browserTabAdd(input:BrowserTabAddInput):BrowserTabAddDecision{
 const blocked=(reason:BrowserTabAddBlock):BrowserTabAddDecision=>({kind:'blocked',reason}),w=input.workspace;
 if(input.available===false)return blocked('unavailable');
 if(!input.opened)return {kind:'focus-address'};
 if(w&&(w.connection!=='connected'||w.owner==='disconnected'))return blocked('disconnected');
 if(w&&w.owner!=='human')return blocked('ai');
 if(!input.tabsSupported)return blocked('unavailable');
 if(!w&&input.otherProfile)return blocked('other-task');
 if(input.busy)return blocked('busy');
 if(input.tabs>=BROWSER_TAB_LIMIT)return blocked(input.closing>0?'cleaning':'full');
 return {kind:'add'};
}
/** The sentence each reason shows, on the + button and, for ⌘T, in the message line. */
const TIP:Readonly<Record<BrowserTabAddBlock,keyof WorkroomBrowserUiCopy['tabs']>>={unavailable:'addUnavailableTip',disconnected:'disconnectedTip',ai:'addHeldTip',busy:'addBusyTip',full:'limitTip',cleaning:'addCleaningTip','other-task':'addOtherTaskTip'};
export function browserTabAddTip(copy:WorkroomBrowserUiCopy['tabs'],reason:BrowserTabAddBlock):string{return copy[TIP[reason]];}
