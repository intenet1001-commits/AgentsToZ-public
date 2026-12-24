import {BROWSER_SPACE_LIMIT,type BrowserOwner,type BrowserSpaceSummary,type BrowserWaiting} from './workroomBrowserProtocol';

/** 「탭 빌려주기」 (per-tab AI ownership), the host's pure rules. A Workroom's browser Space has one *person* binding (the
 * person's tab set, today's only kind) and, from stage 1, *lease* bindings: one tab the person lent to an AI (its `anchor`,
 * the lent page's target) with the AI tabs it opened. Stage 0 makes no lease, so every rule here leaves today's
 * one-binding-per-Workroom behaviour as it was. No I/O. */

/** Leases one Space may hold at once (stage 2 raises it to 4). */
export const BROWSER_LEASES_PER_SPACE=1;
/** Leases on the whole host. */
export const BROWSER_LEASE_LIMIT=8;
export type BindingRole='person'|'lease';

type RoleBinding={role:BindingRole;state:{sessionId:string;connection:string;targetId:string}};
/** The connected person binding of a Workroom session (and target, when given). A lease is never "the Workroom's"
 * browser: connect, the helpdesk and the phone reach only the person binding. */
export function personOf<T extends RoleBinding>(bindings:Iterable<T>,session:string,target?:string):T|undefined{
 for(const b of bindings)if(b.role==='person'&&b.state.connection==='connected'&&b.state.sessionId===session&&(target===undefined||b.state.targetId===target))return b;
 return undefined;
}
/** The rows of the person's Space list, in binding order: every person binding is its own row, exactly as before leases
 * existed — a stale disconnected one left after a lost link stays beside the live one, never folded over it. A lease joins
 * its Workroom's connected person binding, else the newest person binding of that session; a lease with no person binding
 * at all is its own row. */
export function spaceGroups<T extends RoleBinding>(bindings:Iterable<T>):{person:T;leases:T[]}[]{
 const all=[...bindings],rows:{person:T;leases:T[]}[]=[],byPerson=new Map<T,{person:T;leases:T[]}>();
 for(const b of all)if(b.role==='person'){const row={person:b,leases:[] as T[]};rows.push(row);byPerson.set(b,row);}
 for(const b of all){
  if(b.role!=='lease')continue;
  const s=b.state.sessionId,home=personOf(all,s)??all.filter(p=>p.role==='person'&&p.state.sessionId===s).at(-1);
  if(home)byPerson.get(home)!.leases.push(b);else rows.push({person:b,leases:[]});
 }
 return rows;
}
/** A page left a lease's set: the lease ends when it was the lent tab itself, whether or not it was active then. An AI
 * tab of the lease closing ends nothing; a person binding never ends this way. */
export function dropEndsLease(b:{role:BindingRole;anchor?:string},pageId:string):boolean{return b.role==='lease'&&b.anchor===pageId;}

const URGENCY:readonly BrowserWaiting['reason'][]=['confirm','login','captcha','file','open-page'];
/** The wait the person should see first: a page dialog, then a sign-in, a CAPTCHA, a file, a page to open; among equal
 * reasons the one waiting longest. */
export function mostUrgent(waitings:readonly (BrowserWaiting|undefined)[]):BrowserWaiting|undefined{
 let best:BrowserWaiting|undefined;
 for(const w of waitings){
  if(!w)continue;
  if(!best){best=w;continue;}
  const a=URGENCY.indexOf(w.reason),b=URGENCY.indexOf(best.reason);
  if(a<b||a===b&&w.at<best.at)best=w;
 }
 return best;
}

const DRIVING:readonly BrowserOwner[]=['agent','taking','observing'];
/** One Space per Workroom session for the person's overview: the person binding's summary, shown as AI-driven when any
 * of its bindings is (agent before taking before observing), with the most urgent wait of them all and the largest tab
 * count any of them knows. Only the person binding's preview is kept. The limit applies after the merge, so a lease never
 * pushes another Workroom's Space out of the list. Keys stay exactly BrowserSpaceSummary's. */
export function mergeSpaces(groups:readonly {person:BrowserSpaceSummary;leases:readonly BrowserSpaceSummary[]}[]):BrowserSpaceSummary[]{
 return groups.map(({person,leases})=>{
  if(!leases.length)return person;
  const all=[person,...leases];
  let owner=person.owner;
  for(const o of DRIVING)if(all.some(s=>s.owner===o)){owner=o;break;}
  let waiting:BrowserSpaceSummary['waiting']=null;
  for(const r of URGENCY)if(all.some(s=>s.waiting===r)){waiting=r;break;}
  const {preview,...rest}=person;
  return {...rest,owner,waiting,tabs:Math.max(...all.map(s=>s.tabs)),...(preview?{preview}:{})};
 }).slice(0,BROWSER_SPACE_LIMIT);
}
