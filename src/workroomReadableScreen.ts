/** Preserve a terminal grid when its visible structure needs columns. Plain prose still wraps on a phone.
 * These are facts of the parsed screen, never guesses from an agent/model name. Do not filter any rows or cells. */
export function workroomReadableLayout(rows:readonly string[],alternate:boolean):'grid'|'flow'{
 if(alternate)return 'grid';
 if(rows.some(row=>/[\u2500-\u257f]{3,}/u.test(row)))return 'grid';
 return rows.filter(row=>/[│┃║]/u.test(row)).length>=2?'grid':'flow';
}

/** Keep all host rows, but follow the last real character rather than a terminal's empty rows below its cursor.
 * DOM geometry also accounts for wrapping in flow mode. This owns no listeners, timers, cache, or terminal input. */
export function workroomReadableTail(element:HTMLElement):number{
 // The reflowed view (T10) puts code rows in their own spans: the last real character is in the last text node that has one.
 const walker=element.ownerDocument.createTreeWalker(element,4);let node:Node|null=null;
 for(let next=walker.nextNode();next;next=walker.nextNode())if(/\S/u.test(next.textContent??''))node=next;
 const text=node?.textContent??'',end=text.search(/\s*$/u);
 if(!node||end<=0)return 0;
 const range=element.ownerDocument.createRange();range.setStart(node,end-1);range.setEnd(node,end);
 const bottom=range.getBoundingClientRect().bottom-element.getBoundingClientRect().top+element.scrollTop;
 const padding=parseFloat(element.ownerDocument.defaultView?.getComputedStyle(element).paddingBottom??'0')||0;
 return Math.max(0,Math.min(element.scrollHeight-element.clientHeight,bottom+padding-element.clientHeight));
}

/** The phone keeps only numeric offsets. The controller, not its display name or the session ID, owns the cache. */
export type WorkroomReadablePositions=Map<string,number>;
const WORKROOM_READABLE_POSITION_LIMIT=32;
const readablePositionsByConnection=new WeakMap<object,WorkroomReadablePositions>();

export function workroomReadablePositionsFor(connection:object):WorkroomReadablePositions{
 let positions=readablePositionsByConnection.get(connection);
 if(!positions){positions=new Map();readablePositionsByConnection.set(connection,positions);}
 return positions;
}

export function keepWorkroomReadablePosition(positions:WorkroomReadablePositions,key:string,offset:number|null){
 positions.delete(key);
 if(offset===null)return;
 positions.set(key,offset);
 if(positions.size>WORKROOM_READABLE_POSITION_LIMIT)positions.delete(positions.keys().next().value!);
}
