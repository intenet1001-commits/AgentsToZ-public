/** Fixed presentation in the owned tab's existing isolated world. The only variable inputs are the
 * original observation's ref, role/name and a host-generated lifetime token. Never queries a ref as CSS. */
export const ASSIST_POINTER_MS=20_000;

export function removeAssistPointer(token:string){
 return `globalThis.__atzAssistPointer?.token===${JSON.stringify(token)}&&globalThis.__atzAssistPointer.clear()`;
}

export function showAssistPointer(ref:string,role:string,name:string,token:string,until:number){
 return `((ref,role,name,token,until)=>{
  const page=globalThis, node=page.__atzElements?.get(ref),href=location.href;
  if(page.__atzAssistObserved?.href!==href||page.__atzAssistObserved.map!==page.__atzElements||!node?.isConnected||node.getRootNode()!==document||document.hidden||page.__atzHumanTouched||Date.now()>=until)return false;
  if(!['button','a','link','checkbox','menuitem','option','radio','summary'].includes(role)||node.matches(':disabled,[aria-disabled="true"],[type=password],[type=file],[type=hidden]'))return false;
  const same=e=>{
   const input=e instanceof HTMLInputElement, press=input&&['submit','button','image','reset'].includes(e.type);
   const r=e.getAttribute('role')?.trim()||(press?'button':e.tagName.toLowerCase());
   const label=(e.getAttribute('aria-label')||(press?e.value||e.alt||(e.type==='submit'?'Submit':''):e.getAttribute('placeholder')||e.labels?.[0]?.textContent||e.innerText)||'').trim();
   return r===role&&label===name&&!!e.getClientRects().length;
  };
  if(!same(node)||!node.checkVisibility({opacityProperty:true,visibilityProperty:true})||document.querySelector('input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]'))return false;
  const live=document.querySelectorAll('a,button,input,summary,[role]');if(live.length>2500)return false;
  const candidates=new Set([...live,...page.__atzElements.values()]);
  for(const other of candidates)if(other!==node&&other.isConnected&&same(other))return false;
  const rect=node.getBoundingClientRect(),left=Math.max(0,rect.left),right=Math.min(innerWidth,rect.right),top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
  if(right<=left||bottom<=top)return false;
  const hit=document.elementFromPoint((left+right)/2,(top+bottom)/2);
  if(!hit||!node.contains(hit))return false;
  page.__atzAssistObserved.stop();page.__atzAssistPointer?.clear();
  const host=document.createElement('agentstoz-helpdesk-pointer');
  host.setAttribute('aria-hidden','true');
  for(const [k,v] of [['all','initial'],['display','block'],['position','fixed'],['inset','0'],['pointer-events','none'],['z-index','2147483647'],['contain','strict']])host.style.setProperty(k,v,'important');
  const shadow=host.attachShadow({mode:'closed'}),ring=document.createElement('div'),arrow=document.createElement('span');
  ring.style.cssText='position:absolute;box-sizing:border-box;border:3px solid #7552db;border-radius:6px;box-shadow:0 0 0 2px white;pointer-events:none';
  Object.assign(ring.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'});
  const above=top>=28;
  arrow.textContent=above?'직접 클릭 ↓':'↑ 직접 클릭';
  arrow.style.cssText='position:absolute;box-sizing:border-box;border-radius:4px;padding:2px 6px;color:white;background:#49309c;font:600 13px/20px system-ui,sans-serif;white-space:nowrap;pointer-events:none';
  Object.assign(arrow.style,{top:Math.max(0,Math.min(innerHeight-24,above?top-26:bottom+2))+'px',left:Math.max(0,Math.min(innerWidth-75,(left+right)/2-35))+'px'});
  shadow.append(ring,arrow);document.documentElement.append(host);
  const events=new AbortController();
  let frame=0;
  const clear=()=>{
   events.abort();observer.disconnect();clearTimeout(timer);cancelAnimationFrame(frame);host.remove();
   if(page.__atzAssistPointer?.token===token)delete page.__atzAssistPointer;
  };
  const observer=new MutationObserver(clear);
  const timer=setTimeout(clear,Math.max(0,until-Date.now()));
  page.__atzAssistPointer={token,clear};
  const options={capture:true,passive:true,signal:events.signal};
  for(const event of ['scroll','wheel','keydown','pointerdown','resize','pagehide','hashchange','popstate','blur','visibilitychange'])window.addEventListener(event,clear,options);
  window.visualViewport?.addEventListener('scroll',clear,options);
  window.visualViewport?.addEventListener('resize',clear,options);
  observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});
  const moved=()=>{const r=node.getBoundingClientRect();if(!node.isConnected||document.hidden||location.href!==href||r.x!==rect.x||r.y!==rect.y||r.width!==rect.width||r.height!==rect.height)clear();else frame=requestAnimationFrame(moved);};
  frame=requestAnimationFrame(moved);
  return true;
 })(${[ref,role,name,token,until].map(value=>JSON.stringify(value)).join(',')})`;
}
