import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Channel,invoke} from '@tauri-apps/api/core';
import './ScreenViewerApp.css';
import type {ScreenViewerRoute} from './screenViewerWindow';
import {avcCodec,isLanguageToggle,keyInput,keyModifiers,mouseButton,pointerPosition,readViewerMessage,scrollInput,type InputDto} from './screenViewerInput';

/** The words of both windows, kept here so the test reads the same ones. */
export const SCREEN_VIEWER_COPY={
  homeTitle:'Mac 화면 보기',
  homeLead:'이 PC를 커뮤니티의 화면 보기 기기로 등록하면, 커뮤니티 목록의 Mac에서 「화면 보기」를 눌러 그 화면을 봅니다. 두 기기 모두 기기 신뢰가 있으면 조작도 합니다.',
  communityEntry:'커뮤니티 대화는 AgentsToZ 앱의 「커뮤니티 입장·승인」에서 「아젠투지 대화 입장」을 누르면 참여할 수 있습니다.',
  name:'이 PC 이름',
  register:'화면 보기 등록 요청',
  refresh:'다시 확인',
  working:'확인 중…',
  registered:'등록되었습니다. 커뮤니티 목록의 Mac 옆 「화면 보기」를 누르세요.',
  viewerOnly:'이 PC는 화면 보기에 등록되어 있습니다. 다른 기기의 OPS 작업을 받으려면 「OPS 등록 요청」을 누르세요.',
  waiting:(until:string)=>`등록 요청을 보냈습니다. 커뮤니티 관리 기기에서 승인을 기다립니다 · ${until}까지 유효합니다.`,
  unknown:'보낸 등록 요청의 결과를 아직 모릅니다. 「다시 확인」을 누르면 같은 요청의 결과만 읽습니다(다시 보내지 않습니다).',
  notRequested:'아직 화면 보기를 등록하지 않았습니다. 이름을 확인하고 「화면 보기 등록 요청」을 누른 뒤 Windows Hello를 완료하세요.',
  notConfigured:'이 빌드에는 커뮤니티 설정이 없어 Mac 화면 보기를 쓸 수 없습니다.',
  connecting:'Mac에 연결하는 중…',
  viewOnly:'보기만 합니다 · 두 기기 모두 기기 신뢰가 있어야 조작할 수 있습니다.',
  inputPaused:'Mac이 원격 입력을 잠시 멈췄습니다.',
  heldAtMac:'Mac 앞의 사람이 입력을 붙잡고 있습니다.',
  macLocked:'Mac이 잠겨 있습니다.',
  end:'끝내기',
  toolbarShortcut:'도구 모음으로 이동: F6',
  nextDisplay:'다음 화면',
  language:'한/영',
  noDecoder:'이 창에서 H.264 영상을 풀 수 없습니다(WebCodecs 없음). Windows의 WebView2를 업데이트한 뒤 다시 여세요.',
} as const;

type HomeState={configured:boolean;deviceId?:string;name?:string;status?:'registered'|'waiting'|'unknown'|'not-requested';expiresAt?:number|null;registrationCode?:string|null;error?:string|null;opsStatus?:HomeState['status']|null;opsActivated?:boolean};

/** The registration window. Approval happens on a community management device; nothing here approves anything. */
export function ScreenViewerHome(){
  const [state,setState]=useState<HomeState|null>(null),[name,setName]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false);
  const apply=useCallback((next:HomeState)=>{setState(next);setName(current=>current||next.name||'');setError(next.error??'');},[]);
  const call=useCallback(async(command:string,args?:Record<string,unknown>)=>{
    if(pending.current)return;
    pending.current=true;setBusy(true);
    try{apply(await invoke<HomeState>(command,args));}catch(e){setError(String(e)||'상태를 확인하지 못했습니다.');}finally{pending.current=false;setBusy(false);}
  },[apply]);
  useEffect(()=>{void call('windows_viewer_state');},[call]);
  // While a request waits, read its standing now and then (read-only lookups; nothing is sent again).
  const activeStatus=state?.opsStatus??state?.status;
  const waiting=activeStatus==='waiting'||activeStatus==='unknown';
  useEffect(()=>{
    if(!waiting)return;
    const timer=window.setInterval(()=>{if(!document.hidden&&!busy)void call('windows_viewer_refresh');},15000);
    return()=>clearInterval(timer);
  },[waiting,busy,call]);
  if(!state)return <main className="screen-viewer-home">
    <h1>{SCREEN_VIEWER_COPY.homeTitle}</h1>
    <p role={error?'alert':'status'} className={error?'screen-viewer-error':'screen-viewer-muted'}>{error||SCREEN_VIEWER_COPY.working}</p>
    {error&&<div className="screen-viewer-actions"><button type="button" disabled={busy} aria-busy={busy}
      onClick={()=>void call('windows_viewer_state')}>{SCREEN_VIEWER_COPY.refresh}</button></div>}
  </main>;
  if(!state.configured)return <main className="screen-viewer-home"><h1>{SCREEN_VIEWER_COPY.homeTitle}</h1><p role="alert">{SCREEN_VIEWER_COPY.notConfigured}</p></main>;
  const expiresAt=state.expiresAt?new Date(state.expiresAt):null;
  const until=expiresAt?.toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'})??'';
  const line=state.status==='registered'?SCREEN_VIEWER_COPY.registered:state.status==='waiting'?SCREEN_VIEWER_COPY.waiting(until)
    :state.status==='unknown'?SCREEN_VIEWER_COPY.unknown:SCREEN_VIEWER_COPY.notRequested;
  const opsReview=state.name?`「${state.name} · 기능 등록 검토」`:'이 PC의 기능 등록 요청';
  return <main className="screen-viewer-home" data-testid="screen-viewer-home" data-status={state.status}>
    <h1>{SCREEN_VIEWER_COPY.homeTitle}</h1>
    <p className="screen-viewer-muted">{SCREEN_VIEWER_COPY.homeLead}</p>
    <p className="screen-viewer-muted">{SCREEN_VIEWER_COPY.communityEntry}</p>
    <p role="status" data-testid="screen-viewer-status">{line}</p>
    {state.status!=='registered'&&!state.opsStatus&&<label className="screen-viewer-field">{SCREEN_VIEWER_COPY.name}
      <input value={name} maxLength={64} onChange={e=>setName(e.target.value)} disabled={busy||state.status!=='not-requested'}/></label>}
    {state.status==='registered'&&!state.opsStatus&&<p role="status">{SCREEN_VIEWER_COPY.viewerOnly}</p>}
    {state.opsStatus&&<p role="status">{
      state.opsActivated?'이 PC에 OPS 등록을 적용했습니다.':
      state.opsStatus==='registered'?'OPS 등록이 승인됐습니다. 이 PC에서 「OPS 수신 활성화」를 누르고 Windows Hello를 완료하세요.':
      state.opsStatus==='waiting'?'OPS 등록 요청이 관리 기기의 승인을 기다리고 있습니다.':
      state.opsStatus==='unknown'?'OPS 등록 요청 결과를 확인하고 있습니다.':'OPS 등록을 다시 요청할 수 있습니다.'
    }</p>}
    {state.opsStatus==='waiting'&&<>
      <p className="screen-viewer-muted">관리 Mac의 AgentsToZ Viewer 또는 관리 휴대폰의 「아젠투지 커뮤니티」에서 {opsReview}를 열어 승인하세요.</p>
      {expiresAt&&Number.isFinite(expiresAt.getTime())&&<p className="screen-viewer-muted">승인 기한 <time dateTime={expiresAt.toISOString()}>{until}</time></p>}
    </>}
    {activeStatus==='waiting'&&state.registrationCode&&<p>
      등록 코드 <strong>{state.registrationCode}</strong> · 관리 기기에 표시된 코드와 같은지 확인하세요.
    </p>}
    <div className="screen-viewer-actions">
      {state.status==='not-requested'&&!state.opsStatus&&<button type="button" disabled={busy||!name.trim()} data-testid="screen-viewer-register"
        onClick={()=>void call('windows_viewer_register',{name})}>{busy?SCREEN_VIEWER_COPY.working:SCREEN_VIEWER_COPY.register}</button>}
      <button type="button" disabled={busy||waiting||state.opsStatus==='registered'||!name.trim()}
        onClick={()=>void call('windows_viewer_request_ops',{name})}>OPS 등록 요청</button>
      {state.opsStatus==='registered'&&!state.opsActivated&&<button type="button" disabled={busy}
        onClick={()=>void call('windows_viewer_activate_ops')}>OPS 수신 활성화</button>}
      <button type="button" disabled={busy} data-testid="screen-viewer-refresh" onClick={()=>void call('windows_viewer_refresh')}>
        {busy?SCREEN_VIEWER_COPY.working:SCREEN_VIEWER_COPY.refresh}</button>
    </div>
    {error&&<p role="alert" className="screen-viewer-error">{error}</p>}
  </main>;
}

type ViewState={connected:boolean;receiverName:string;canControl:boolean;sendsInput:boolean;paused:boolean;heldAtMac:boolean;macLocked:boolean;
  displays:{count:number;current:number}|null;keyboard:{language:'korean'|'latin'|'other';capsLock:boolean}|null};

/** One Mac's screen. The session started in Rust on the 「화면 보기」 click; this page only shows it and feeds it input. */
export function ScreenViewerSession(){
  const canvas=useRef<HTMLCanvasElement>(null),decoder=useRef<VideoDecoder|null>(null),description=useRef(''),size=useRef({width:0,height:0});
  const endButton=useRef<HTMLButtonElement>(null);
  const queue=useRef<InputDto[]>([]),frame=useRef(0),pendingMove=useRef<InputDto|null>(null),view=useRef<ViewState|null>(null);
  const [state,setState]=useState<ViewState|null>(null),[ended,setEnded]=useState(''),[problem,setProblem]=useState('');

  const flush=useCallback(()=>{
    frame.current=0;
    if(pendingMove.current){queue.current.push(pendingMove.current);pendingMove.current=null;}
    while(queue.current.length){
      const events=queue.current.splice(0,64);
      void invoke('screen_viewer_input',{events}).catch(()=>{/* The session's own state line says why input stopped. */});
    }
  },[]);
  const send=useCallback((event:InputDto)=>{
    if(!view.current?.sendsInput)return;
    if(event.t==='move')pendingMove.current=event;else{if(pendingMove.current){queue.current.push(pendingMove.current);pendingMove.current=null;}queue.current.push(event);}
    if(!frame.current)frame.current=requestAnimationFrame(flush);
  },[flush]);

  useEffect(()=>{
    if(typeof VideoDecoder==='undefined'){setProblem(SCREEN_VIEWER_COPY.noDecoder);return;}
    const keyframe=()=>void invoke('screen_viewer_control',{control:{kind:'keyframe'}}).catch(()=>{});
    const draw=(picture:VideoFrame)=>{
      const c=canvas.current,context=c?.getContext('2d');
      if(c&&context){
        if(c.width!==picture.displayWidth||c.height!==picture.displayHeight){c.width=picture.displayWidth;c.height=picture.displayHeight;}
        size.current={width:picture.displayWidth,height:picture.displayHeight};
        context.drawImage(picture,0,0);
      }
      picture.close();
    };
    const reset=()=>{try{decoder.current?.close();}catch{/* already closed */}decoder.current=null;description.current='';};
    const channel=new Channel<ArrayBuffer|Uint8Array|number[]>();
    channel.onmessage=raw=>{
      const bytes=raw instanceof ArrayBuffer?new Uint8Array(raw):raw instanceof Uint8Array?raw:new Uint8Array(raw);
      const message=readViewerMessage(bytes);
      if(!message)return;
      if(message.kind==='json'){
        const value=message.value as {type?:string;state?:ViewState;message?:string};
        if(value.type==='state'&&value.state){view.current=value.state;setState(value.state);}
        if(value.type==='ended'){view.current=null;setEnded(value.message??'');reset();}
        return;
      }
      if(message.keyframe){
        const key=Array.from(message.description).join(',');
        if(!decoder.current||decoder.current.state==='closed'||key!==description.current){
          const codec=avcCodec(message.description);
          if(!codec)return;
          reset();
          const next=new VideoDecoder({output:draw,error:()=>{reset();keyframe();}});
          next.configure({codec,description:message.description,optimizeForLatency:true});
          decoder.current=next;description.current=key;
        }
      }
      const d=decoder.current;
      if(!d||d.state!=='configured')return;
      try{d.decode(new EncodedVideoChunk({type:message.keyframe?'key':'delta',timestamp:message.timestamp,data:message.data}));}
      catch{reset();keyframe();}
    };
    void invoke('screen_viewer_attach',{channel}).catch(e=>setEnded(String(e)));
    canvas.current?.focus();
    return()=>{reset();if(frame.current)cancelAnimationFrame(frame.current);};
  },[]);

  const point=(e:React.PointerEvent<HTMLCanvasElement>)=>{
    const box=e.currentTarget.getBoundingClientRect();
    return pointerPosition({x:e.clientX-box.left,y:e.clientY-box.top},{width:box.width,height:box.height},size.current);
  };
  const onPointerMove=(e:React.PointerEvent<HTMLCanvasElement>)=>{const p=point(e);if(p)send({t:'move',...p});};
  const onPointerButton=(down:boolean)=>(e:React.PointerEvent<HTMLCanvasElement>)=>{
    const button=mouseButton(e.button),p=point(e);
    if(button===null||!p)return;
    e.preventDefault();
    if(down){e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);}
    send({t:'move',...p});send({t:'button',button,down});
  };
  const onKey=(down:boolean)=>(e:React.KeyboardEvent<HTMLCanvasElement>)=>{
    if(!view.current?.sendsInput)return;
    // F6 brings focus back to the local toolbar. Ordinary Tab stays with the Mac.
    if(e.key==='F6'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey){
      e.preventDefault();e.stopPropagation();
      if(down)endButton.current?.focus();
      return;
    }
    e.preventDefault();e.stopPropagation();
    if(isLanguageToggle(e.code,e.key)){
      if(down&&!e.repeat)toggleLanguage();
      return;
    }
    const input=keyInput(e.code,down,keyModifiers(e));
    if(input)send(input);
  };
  const toggleLanguage=()=>{
    const action=view.current?.keyboard?.language==='korean'?'latin':'korean';
    void invoke('screen_viewer_control',{control:{kind:'keyboard',action}}).catch(()=>{});
  };
  useEffect(()=>{
    const c=canvas.current;if(!c)return;
    // A non-passive listener, so the page itself never scrolls under the wheel.
    const onWheel=(e:WheelEvent)=>{e.preventDefault();const input=scrollInput(e);if(input)send(input);};
    c.addEventListener('wheel',onWheel,{passive:false});
    return()=>c.removeEventListener('wheel',onWheel);
  },[send]);

  const notes=[!state?.connected&&!ended?SCREEN_VIEWER_COPY.connecting:'',state&&!state.canControl?SCREEN_VIEWER_COPY.viewOnly:'',
    state?.paused?SCREEN_VIEWER_COPY.inputPaused:'',state?.heldAtMac?SCREEN_VIEWER_COPY.heldAtMac:'',state?.macLocked?SCREEN_VIEWER_COPY.macLocked:''].filter(Boolean);
  return <main className="screen-viewer-session" data-testid="screen-viewer-session" data-ended={ended?'1':undefined}>
    <header className="screen-viewer-bar">
      <strong>{state?.receiverName||SCREEN_VIEWER_COPY.homeTitle}</strong>
      <span className="screen-viewer-muted" role="status">{ended||notes.join(' · ')}</span>
      {!ended&&state?.canControl&&<button type="button" onClick={toggleLanguage}>{SCREEN_VIEWER_COPY.language}
        {state.keyboard?` (${state.keyboard.language==='korean'?'한':'A'})`:''}</button>}
      {!ended&&(state?.displays?.count??0)>1&&<button type="button" onClick={()=>void invoke('screen_viewer_control',{control:{kind:'next-display'}})}>
        {SCREEN_VIEWER_COPY.nextDisplay}</button>}
      {!ended&&state?.sendsInput&&<span id="screen-viewer-toolbar-shortcut" className="screen-viewer-muted">{SCREEN_VIEWER_COPY.toolbarShortcut}</span>}
      {!ended&&<button ref={endButton} type="button" data-testid="screen-viewer-end" onClick={()=>void invoke('screen_viewer_end')}>{SCREEN_VIEWER_COPY.end}</button>}
    </header>
    {problem&&<p role="alert" className="screen-viewer-error">{problem}</p>}
    <canvas ref={canvas} className="screen-viewer-canvas" tabIndex={0} aria-label="Mac 화면"
      aria-describedby={!ended&&state?.sendsInput?'screen-viewer-toolbar-shortcut':undefined}
      onPointerMove={onPointerMove} onPointerDown={onPointerButton(true)} onPointerUp={onPointerButton(false)}
      onContextMenu={e=>e.preventDefault()} onKeyDown={onKey(true)} onKeyUp={onKey(false)}/>
  </main>;
}

export function ScreenViewerApp({route}:{route:ScreenViewerRoute}){
  return route.kind==='home'?<ScreenViewerHome/>:<ScreenViewerSession/>;
}
