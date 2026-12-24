import {useCallback,useEffect,useRef,useState} from 'react';
import {Layers,RotateCw} from 'lucide-react';
import type {Lang} from './i18n';
import {BROWSER_HUB_TARGET} from './browserHub';
import {showWorkroomBrowserOwner} from './agentstozBrowserWindow';
import type {BrowserSpaceSummary} from './workroomBrowserProtocol';
import type {WorkroomBrowserRequester} from './workroomBrowserClient';
import type {WorkroomRegisteredProject} from './workroomProjects';

/** Native page cap (native/workroom-browser lib.rs): this many Workrooms may hold embedded pages at once. */
export const BROWSER_SPACE_EMBEDDED_LIMIT=4;
const POLL_MS=4000;

// 2026-11-27 persona review: this panel was 「Space 현황」 next to 「모든 스페이스」 — two overviews, English and Korean mixed,
// opening with an engine explanation. It is the list of who is using each open Space and where the person is needed, so
// it is 「작업 현황」, one line of lead, the limit stated once, and the same status words as the browser bar.
const COPY={
 ko:{title:'작업 현황',lead:(n:number)=>`열린 스페이스 ${n}곳 · AI가 쓰는 곳과 내 차례가 필요한 곳을 여기서 봅니다.`,
  limit:`페이지는 스페이스와 워크룸을 합쳐 동시에 ${BROWSER_SPACE_EMBEDDED_LIMIT}곳까지 열립니다. 워크룸이 끝나도 브라우저 작업은 남아 다른 워크룸에서 이어 열 수 있습니다.`,
  empty:'열린 스페이스가 없습니다. 워크룸이나 이 화면에서 페이지를 열면 여기에 나타납니다.',hub:'내 브라우저',unknown:'등록되지 않은 워크룸',
  owner:{human:'내가 사용 중',observing:'AI가 보는 중',agent:'AI가 사용 중',taking:'제어권 가져오는 중',disconnected:'연결 끊김'} as Record<BrowserSpaceSummary['owner'],string>,
  waiting:{login:'내 차례 · 로그인',captcha:'내 차례 · 보안 문자',confirm:'내 차례 · 확인',file:'내 차례 · 파일',['open-page']:'내 차례 · 페이지 열기'} as Record<NonNullable<BrowserSpaceSummary['waiting']>,string>,
  take:'내가 하기',resume:'AI에게 돌려주기',open:'워크룸 열기',refresh:'작업 현황 새로고침',search:'스페이스 검색',noMatch:'검색 결과가 없습니다.',chrome:'내 Chrome',builtin:'내장',tabs:(n:number)=>`탭 ${n}개`,error:'작업 현황을 읽지 못했습니다.',actionError:'요청을 처리하지 못했습니다. 워크룸에서 다시 시도하세요.',showError:'이 스페이스가 열린 창을 찾지 못했습니다. 워크룸에서 다시 확인하세요.'},
 en:{title:'Activity',lead:(n:number)=>`${n} open Space${n===1?'':'s'} · See where an AI is working and where you are needed.`,
  limit:`Pages open in up to ${BROWSER_SPACE_EMBEDDED_LIMIT} places at once, Spaces and Workrooms together. A browser task outlives its Workroom and can be reopened in another.`,
  empty:'No Space is open. A page opened in a Workroom or here appears in this list.',hub:'My browser',unknown:'Unregistered Workroom',
  owner:{human:'You are using it',observing:'AI is watching',agent:'AI is using it',taking:'Taking control',disconnected:'Disconnected'} as Record<BrowserSpaceSummary['owner'],string>,
  waiting:{login:'Your turn · sign in',captcha:'Your turn · captcha',confirm:'Your turn · confirm',file:'Your turn · file',['open-page']:'Your turn · open page'} as Record<NonNullable<BrowserSpaceSummary['waiting']>,string>,
  take:'Take over',resume:'Return to AI',open:'Open Workroom',refresh:'Refresh activity',search:'Search Spaces',noMatch:'No Spaces match.',chrome:'My Chrome',builtin:'Built-in',tabs:(n:number)=>`${n} tab${n===1?'':'s'}`,error:'Couldn’t read the activity.',actionError:'Couldn’t complete the request. Try again in the Workroom.',showError:'Could not find the window for this Space. Check the Workroom.'},
};
/** A tab count to show, or null. The summary's type says number; anything else (an older host, a fixture) shows no count
 *  rather than 「탭 [object Object]개」. */
export function browserSpaceTabCount(value:unknown):number|null{
 return typeof value==='number'&&Number.isFinite(value)&&value>=0?Math.floor(value):null;
}

export function browserSpaceName(space:Pick<BrowserSpaceSummary,'targetId'>,projects:readonly Pick<WorkroomRegisteredProject,'targetId'|'label'>[],names:{hub:string;unknown:string}):string{
 if(space.targetId===BROWSER_HUB_TARGET)return names.hub;
 return projects.find(p=>p.targetId===space.targetId)?.label||names.unknown;
}
/** The person's action for this Space now, or null. Waiting and AI-driven Spaces may be taken; a held one is returned. */
export function browserSpaceAction(space:Pick<BrowserSpaceSummary,'owner'|'connection'> & Partial<Pick<BrowserSpaceSummary,'targetId'>>):'take'|'resume'|null{
 if(space.connection!=='connected')return null;
 if(space.owner==='agent'||space.owner==='observing')return 'take';
 // The personal hub has no pre-existing Workroom recipient; its explicit handoff flow grants access.
 if(space.targetId===BROWSER_HUB_TARGET)return null;
 return space.owner==='human'?'resume':null;
}
function host(url:string|null){if(!url)return '';try{return new URL(url).host;}catch{return '';}}

export function BrowserSpacesOverview({lang,visible,projects,request,openWorkroom}:{lang:Lang;visible:boolean;projects:readonly WorkroomRegisteredProject[];request:WorkroomBrowserRequester;openWorkroom:()=>void}){
 const t=lang==='ko'?COPY.ko:COPY.en;
 const [spaces,setSpaces]=useState<BrowserSpaceSummary[]|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState<string|null>(null);
 const [search,setSearch]=useState('');
 const generation=useRef(0),busyRef=useRef(false);
 const load=useCallback(async()=>{
  const current=++generation.current;
  try{const r=await request({operation:'spaces'});if(current===generation.current){setSpaces(r.spaces??[]);setError('');}}
  catch{if(current===generation.current)setError(t.error);}
 },[request,t.error]);
 useEffect(()=>{
  if(!visible)return;
  let alive=true;const tick=()=>{if(alive&&!document.hidden)void load();};
  const visibility=()=>{if(document.hidden)generation.current++;else tick();};
  tick();document.addEventListener('visibilitychange',visibility);const timer=setInterval(tick,POLL_MS);
  return ()=>{alive=false;generation.current++;document.removeEventListener('visibilitychange',visibility);clearInterval(timer);};
 },[visible,load]);
 const act=async(space:BrowserSpaceSummary,operation:'take'|'resume')=>{
  if(busyRef.current)return;busyRef.current=true;
  setBusy(space.id);setError('');
  try{await request({operation,workspaceId:space.id});await load();}
  catch{setError(t.actionError);}
  finally{busyRef.current=false;setBusy(null);}
 };
 const showSpace=async(space:BrowserSpaceSummary)=>{
  if(busyRef.current)return;busyRef.current=true;
  setBusy(space.id);setError('');
  try{if(!await showWorkroomBrowserOwner(space.sessionId,space.targetId))setError(t.showError);}
  catch{setError(t.showError);}
  finally{busyRef.current=false;setBusy(null);}
 };
 const rows=spaces??[];
 const query=search.trim().toLocaleLowerCase();
 const shown=query?rows.filter(space=>[browserSpaceName(space,projects,t),space.title,host(space.url)]
   .some(value=>value?.toLocaleLowerCase().includes(query))):rows;
 return <section className="browser-hub-spaces" data-testid="browser-hub-spaces" aria-labelledby="browser-hub-spaces-title">
  <div className="browser-hub-spaces-head">
   <h3 id="browser-hub-spaces-title"><Layers size={16} aria-hidden="true"/>{t.title}</h3>
   <button type="button" className="browser-hub-icon-btn" aria-label={t.refresh} title={t.refresh} onClick={()=>void load()}><RotateCw size={14} aria-hidden="true"/></button>
  </div>
  {spaces!==null&&<p>{t.lead(rows.length)}</p>}
  {(rows.length>1||search)&&<input className="browser-hub-space-search" type="search" aria-label={t.search} placeholder={t.search} value={search} onChange={event=>setSearch(event.target.value)}/>}
  {spaces!==null&&!rows.length&&<p className="browser-hub-note" data-testid="browser-hub-spaces-empty">{t.empty}</p>}
  {rows.length>0&&!shown.length&&<p className="browser-hub-note" role="status">{t.noMatch}</p>}
  {shown.length>0&&<ul className="browser-hub-space-list">
   {shown.map(space=>{const action=browserSpaceAction(space),state=space.waiting?t.waiting[space.waiting]:t.owner[space.owner];
    return <li key={space.id} className="browser-hub-space" data-testid="browser-hub-space" data-owner={space.owner} data-waiting={space.waiting??''}>
     <div className="browser-hub-space-main">
      <strong>{browserSpaceName(space,projects,t)}</strong>
      <span className="browser-hub-chip" data-state={space.waiting?'waiting':space.owner}>{state}</span>
      <span className="browser-hub-space-meta">{space.source==='owned'?t.builtin:t.chrome}{browserSpaceTabCount(space.tabs)!==null?` · ${t.tabs(browserSpaceTabCount(space.tabs)!)}`:''}</span>
     </div>
     {(space.title||space.url)&&<p className="browser-hub-space-page" title={space.url??undefined}>{space.title||host(space.url)}{space.title&&host(space.url)?` — ${host(space.url)}`:''}</p>}
     <div className="browser-hub-row">
      {action&&<button type="button" className="wb-control-btn" disabled={busy!==null} onClick={()=>void act(space,action)}>{action==='take'?t.take:t.resume}</button>}
      {space.targetId!==BROWSER_HUB_TARGET&&<button type="button" className="wb-control-btn" disabled={busy!==null} onClick={()=>{if(space.source==='owned')void showSpace(space);else openWorkroom();}}>{t.open}</button>}
     </div>
    </li>;})}
  </ul>}
  <p className="browser-hub-note">{t.limit}</p>
  {error&&<p role="alert">{error}</p>}
 </section>;
}
