/**
 * The session hover card (#8, 2026-12-06): one card per list, shown for the row under a mouse after 350 ms or at once for a
 * row reached with the keyboard (:focus-visible, pointed to by `aria-describedby`). It closes on leave, blur, Escape and
 * scroll. Only on a fine pointer in a window wider than a phone — on a phone (390px) there is no card.
 *
 * Rows that carry a card drop their `title` (src/components/TitleTipHost.tsx would draw it as a second tip) and keep their
 * `aria-label`/text. The card reads only what the list already holds (see src/sessionHoverCardModel.ts); a hover never
 * asks a host anything. The turn line follows `subscribeWorkroomTurnChanges` while the card is open.
 *
 * The card is portalled into the row's open `<dialog>` when it has one (the top layer would otherwise cover it), else the
 * body; it is placed beside or below the row and flipped/clamped to stay on screen. Colours come from tokens only.
 */
import React,{useCallback,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {subscribeWorkroomTurnChanges} from './workroomTurnChangesClient';
import {thisDeviceWord,type SessionHoverCardModel} from './sessionHoverCardModel';
import './SessionHoverCard.css';

export const SESSION_HOVER_CARD_DELAY_MS=350;
/** A desktop: a fine pointer and wider than the phone layout (the phone rule is `(max-width:640px), (pointer:coarse)`). */
export const SESSION_HOVER_CARD_QUERY='(pointer: fine) and (min-width: 641px)';
const GAP=8,MARGIN=8;

function useMediaMatch(query:string){
  const read=()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia(query).matches;
  const [matches,setMatches]=useState(read);
  useEffect(()=>{
    if(typeof window==='undefined'||typeof window.matchMedia!=='function')return;
    const list=window.matchMedia(query),update=()=>setMatches(list.matches);update();
    list.addEventListener('change',update);return()=>list.removeEventListener('change',update);
  },[query]);
  return matches;
}

/** 「이 Mac」 on a Mac, 「이 기기」 elsewhere. */
export function thisDevice():string{
  return thisDeviceWord(typeof navigator==='undefined'?'':navigator.platform||navigator.userAgent||'');
}

export type SessionHoverCardPlacement='beside'|'below';
/** Where the card goes: beside (rail) or below (lists) the row, flipped to the other side and clamped to the window. Pure. */
export function sessionHoverCardPosition(anchor:{top:number;bottom:number;left:number;right:number},card:{width:number;height:number},
  view:{width:number;height:number},placement:SessionHoverCardPlacement):{top:number;left:number}{
  const clamp=(value:number,size:number,limit:number)=>Math.max(MARGIN,Math.min(value,limit-size-MARGIN));
  if(placement==='beside'){
    const right=anchor.right+GAP,left=anchor.left-GAP-card.width;
    const x=right+card.width+MARGIN<=view.width||left<MARGIN?right:left;
    return {left:clamp(x,card.width,view.width),top:clamp(anchor.top,card.height,view.height)};
  }
  const below=anchor.bottom+GAP,above=anchor.top-GAP-card.height;
  const y=below+card.height+MARGIN<=view.height||above<MARGIN?below:above;
  return {left:clamp(anchor.left,card.width,view.width),top:clamp(y,card.height,view.height)};
}

type Shown={key:string;build:()=>SessionHoverCardModel|null;anchor:HTMLElement};
export interface SessionHoverAnchorProps {
  onPointerEnter:(event:React.PointerEvent<HTMLElement>)=>void;
  onPointerLeave:()=>void;
  onFocus:(event:React.FocusEvent<HTMLElement>)=>void;
  onBlur:()=>void;
  'aria-describedby'?:string;
  'data-hover-card'?:string;
}

/**
 * One card for a list. `anchor(key, build)` gives a row its handlers (spread them on the row's button); `card` is the
 * element to render once. `build` runs when the card opens and when this window's turn changes answer changes.
 */
export function useSessionHoverCards(options:{placement?:SessionHoverCardPlacement;enabled?:boolean}={}){
  const placement=options.placement??'below';
  const desk=useMediaMatch(SESSION_HOVER_CARD_QUERY);
  const active=options.enabled!==false&&desk;
  const id=useId();
  const [shown,setShown]=useState<Shown|null>(null);
  const [revision,setRevision]=useState(0);
  const timer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const shownRef=useRef(shown);shownRef.current=shown;
  const clear=()=>{if(timer.current!==null){clearTimeout(timer.current);timer.current=null;}};
  const hide=useCallback(()=>{clear();setShown(null);},[]);
  useEffect(()=>()=>clear(),[]);
  useEffect(()=>{if(!active)hide();},[active,hide]);
  // While open: scroll anywhere or Escape closes it; a new turn-change answer refreshes the turn line. An Escape pressed on
  // the row that shows the card is the card's alone (review B-5): it is consumed here, before the event reaches the row or
  // a dialog around it, so the first Escape never also closes that dialog. (A row handler ran too late: this capture
  // listener's hide had already re-rendered by then.)
  useEffect(()=>{
    if(!shown)return;
    const onScroll=()=>hide();
    const onKey=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      if(event.target instanceof Node&&shown.anchor.contains(event.target)){event.preventDefault();event.stopPropagation();}
      hide();
    };
    window.addEventListener('scroll',onScroll,true);window.addEventListener('keydown',onKey,true);
    const stop=subscribeWorkroomTurnChanges(()=>setRevision(value=>value+1));
    return()=>{window.removeEventListener('scroll',onScroll,true);window.removeEventListener('keydown',onKey,true);stop();};
  },[shown,hide]);
  const show=(next:Shown)=>{clear();setShown(next);};
  const anchor=(key:string,build:()=>SessionHoverCardModel|null):SessionHoverAnchorProps=>({
    onPointerEnter:event=>{
      if(!active||event.pointerType!=='mouse')return;
      const element=event.currentTarget;clear();
      timer.current=setTimeout(()=>{timer.current=null;if(element.isConnected)show({key,build,anchor:element});},SESSION_HOVER_CARD_DELAY_MS);
    },
    onPointerLeave:()=>{if(shownRef.current?.key===key||timer.current!==null)hide();},
    onFocus:event=>{
      if(!active)return;
      let visible=true;try{visible=event.currentTarget.matches(':focus-visible');}catch{/* older engines: show */}
      if(visible)show({key,build,anchor:event.currentTarget});
    },
    onBlur:()=>{if(shownRef.current?.key===key)hide();},
    ...(shown?.key===key?{'aria-describedby':id}:{}),
    'data-hover-card':key,
  });
  const card=shown&&active?<SessionHoverCardView key={shown.key} id={id} shown={shown} placement={placement} revision={revision}/>:null;
  return {anchor,card,hide,shownKey:shown?.key??null};
}

function SessionHoverCardView({id,shown,placement,revision}:{id:string;shown:Shown;placement:SessionHoverCardPlacement;revision:number}){
  const ref=useRef<HTMLDivElement>(null);
  const [position,setPosition]=useState<{top:number;left:number}|null>(null);
  // `revision` re-reads the model when this window's turn-change answer changes.
  const model=React.useMemo(()=>shown.build(),[shown,revision]);
  useLayoutEffect(()=>{
    const element=ref.current;if(!element)return;
    const card=element.getBoundingClientRect(),anchor=shown.anchor.getBoundingClientRect();
    setPosition(sessionHoverCardPosition(anchor,{width:card.width,height:card.height},{width:window.innerWidth,height:window.innerHeight},placement));
  },[shown,placement,model]);
  if(!model)return null;
  const host=shown.anchor.closest('dialog[open]')??document.body;
  return createPortal(<div ref={ref} id={id} role="tooltip" className="session-hover-card" data-testid="session-hover-card"
    style={{top:position?.top??-9999,left:position?.left??-9999,visibility:position?'visible':'hidden'}}>
    <strong className="session-hover-card-title">{model.title}</strong>
    {model.lines.map(line=><span key={line.key} className="session-hover-card-line" data-line={line.key}>{line.text}{line.tip&&<small>{line.tip}</small>}</span>)}
  </div>,host);
}
