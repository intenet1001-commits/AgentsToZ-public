import {AGENT_TAB_NAME} from './workroomBrowserProtocol';

type ClosedSource={tab:string;profileKey?:string;url?:string|null;title?:string|null;recentTicket?:string};
export type ClosedBrowserTab={id:number;sourceTab:string;profileKey:string;url:string;title:string;recentTicket?:string};
type TabSlot={tab?:string;closed?:ClosedBrowserTab};

/** Local to the webview. Collapsing and re-opening its browser keeps the same Workroom history. */
export class WorkroomBrowserClosedTabs {
 private closed:ClosedBrowserTab[]=[];
 private order:TabSlot[]=[];
 private serial=0;

 position(tab:string){return this.order.findIndex(slot=>slot.tab===tab);}

 remember(source:ClosedSource,position:number){
  if(!source.profileKey||AGENT_TAB_NAME.test(source.tab)||!source.url||source.url.length>4096)return false;
  let address:URL;try{address=new URL(source.url);}catch{return false;}
  if(!['http:','https:'].includes(address.protocol)||address.username||address.password)return false;
  const title=(source.title??'').replace(/[\p{Cc}\p{Bidi_Control}]/gu,'').trim().slice(0,200)||address.host;
  const item={id:++this.serial,sourceTab:source.tab,profileKey:source.profileKey,url:address.href,title,...(source.recentTicket?{recentTicket:source.recentTicket}:{})};
  const index=this.position(source.tab);
  // A failed restore can leave a tab that the person later uses for a different page.
  if(index<0)this.order.splice(Math.max(0,position),0,{closed:item});
  else if(this.order[index]?.closed){delete this.order[index]!.tab;this.order.splice(index+1,0,{closed:item});}
  else this.order[index]={closed:item};
  this.closed.unshift(item);
  const expired=this.closed[10];
  if(expired)this.forget(expired);
  return true;
 }

 list(profileKey:string){return this.closed.filter(item=>item.profileKey===profileKey);}

 hasNativeArchive(tab:string){return this.closed.some(item=>item.sourceTab===tab&&item.recentTicket);}

 forget(item:ClosedBrowserTab){
  this.closed=this.closed.filter(entry=>entry!==item);
  this.order=this.order.flatMap(slot=>slot.closed!==item?[slot]:slot.tab?[{tab:slot.tab}]:[]);
 }

 place<T extends {tab:string;closing?:boolean}>(tabs:T[],restore?:{tab:string;closed:ClosedBrowserTab}):T[]{
  const live=new Map(tabs.filter(tab=>!tab.closing).map(tab=>[tab.tab,tab]));
  const remaining=new Set(live.keys());
  const target=restore&&live.has(restore.tab)&&this.order.some(slot=>slot.closed===restore.closed)?restore:undefined;
  if(target)remaining.delete(target.tab);
  const ordered:TabSlot[]=[];
  for(const slot of this.order){
   if(target&&slot.closed===target.closed){
    ordered.push({tab:target.tab,closed:target.closed});
    if(slot.tab&&remaining.delete(slot.tab))ordered.push({tab:slot.tab});
   }else if(slot.tab&&remaining.delete(slot.tab))ordered.push(slot);
   else if(slot.closed)ordered.push({closed:slot.closed});
  }
  for(const tab of remaining)ordered.push({tab});
  this.order=ordered;
  return [...ordered.flatMap(slot=>slot.tab?[live.get(slot.tab)!]:[]),...tabs.filter(tab=>tab.closing)];
 }
}

const workrooms=new Map<string,WorkroomBrowserClosedTabs>();
export function workroomClosedTabs(sessionId:string){
 const history=workrooms.get(sessionId)??new WorkroomBrowserClosedTabs();
 workrooms.delete(sessionId);workrooms.set(sessionId,history);
 if(workrooms.size>32)workrooms.delete(workrooms.keys().next().value!);
 return history;
}
