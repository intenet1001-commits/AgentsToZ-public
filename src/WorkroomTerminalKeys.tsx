import React,{useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';

/** Number buttons send exactly one keystroke. Some CLIs immediately submit it; Enter remains explicit. */
export function workroomChoiceInput(number:string){
 if(!/^[0-9]$/.test(number))throw Error('선택 번호를 확인하세요.');
 return number;
}
export function WorkroomTerminalKeys({sessionId,disabled,rawInputDisabled,rawInput,onToggleRaw,onSend,appCursor,mobile=false,answerOnly=false}:{sessionId:string;disabled:boolean;rawInputDisabled:boolean;rawInput:boolean;onToggleRaw:()=>void;onSend:(data:string)=>boolean;appCursor:()=>boolean;mobile?:boolean;
 /** The desktop's folded strip while a session waits for an answer (ux-a): only 1/2/3 and Esc. */
 answerOnly?:boolean}){
 const [more,setMore]=useState(false),dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null),id=useId();
 useEffect(()=>{setMore(false);},[sessionId,disabled]);
 useEffect(()=>{if(more)dialog.current?.showModal();},[more]);
 const close=()=>{dialog.current?.close();setMore(false);trigger.current?.focus({preventScroll:true});};
 const choose=(number:string)=>{onSend(workroomChoiceInput(number));close();};
 // On a phone the row scrolls sideways: the keys a CLI prompt asks for most (Esc, Enter, ↑/↓) come right after the
 // numbers so they are on the first screen; 「터미널 직접 입력」 follows them (2026-11-30 phone review).
 const keys=mobile?['Esc','Enter','↑','↓','Tab','Shift+Tab','←','→','Ctrl+C','Ctrl+L','Ctrl+U']:['Esc','Tab','←','→','↑','↓','Ctrl+C','Ctrl+L','Ctrl+U','Enter'];
 const leading=mobile?4:0;
 const data=(key:string)=>({Esc:'\x1b',Tab:'\t','Shift+Tab':'\x1b[Z','←':(appCursor()?'\x1bO':'\x1b[')+'D','→':(appCursor()?'\x1bO':'\x1b[')+'C','↑':(appCursor()?'\x1bO':'\x1b[')+'A','↓':(appCursor()?'\x1bO':'\x1b[')+'B','Ctrl+C':'\x03','Ctrl+L':'\x0c','Ctrl+U':'\x15',Enter:'\r'} as Record<string,string>)[key]!;
 if(answerOnly)return <div className="ai-terminal-keys ai-terminal-keys--answer" role="group" aria-label="답하기 키" data-testid="workroom-answer-keys">
  {['1','2','3'].map(number=><button type="button" key={number} className="ai-terminal-key" disabled={disabled} title={number+' 입력'} onClick={()=>onSend(workroomChoiceInput(number))}>{number}</button>)}
  <button type="button" className="ai-terminal-key" disabled={disabled} onClick={()=>onSend(data('Esc'))}>Esc</button>
 </div>;
 return <div className="ai-terminal-keys" role="group" aria-label="터미널 키">
  {['1','2','3'].map(number=><button type="button" key={number} className="ai-terminal-key" disabled={disabled} title={number+' 입력'} onClick={()=>onSend(workroomChoiceInput(number))}>{number}</button>)}
  <button type="button" ref={trigger} className="ai-terminal-key ai-terminal-key--label" disabled={disabled} aria-expanded={more} onClick={()=>setMore(true)}>더보기</button>
  {/* uxp-pa: on a phone Esc says what it does — it stops the AI's current step. */}
  {keys.slice(0,leading).map(key=><button type="button" key={key} className={`ai-terminal-key${mobile&&key==='Esc'?' ai-terminal-key--label':''}`} disabled={disabled} onClick={()=>onSend(data(key))}>{mobile&&key==='Esc'?'Esc · 중단':key}</button>)}
  {/* A phone shows the shorter 「직접 입력」; the accessible name stays the full one. */}
  <button type="button" className="ai-terminal-key ai-terminal-key--label" aria-pressed={rawInput} aria-label={mobile?(rawInput?'직접 입력 끄기':'터미널 직접 입력'):undefined} disabled={rawInputDisabled} onClick={onToggleRaw}>{rawInput?'직접 입력 끄기':mobile?'직접 입력':'터미널 직접 입력'}</button>
  {keys.slice(leading).map(key=><button type="button" key={key} className="ai-terminal-key" disabled={disabled} onClick={()=>onSend(data(key))}>{key}</button>)}
  {more&&createPortal(<dialog ref={dialog} className="workroom-number-dialog" aria-labelledby={id+'-title'} aria-describedby={id+'-hint'} onCancel={event=>{event.preventDefault();close();}} onClose={()=>setMore(false)} onKeyDown={event=>event.stopPropagation()} onClick={event=>{if(event.target===event.currentTarget)close();}}>
   <div className="workroom-number-content"><h3 id={id+'-title'}>숫자 선택</h3><p id={id+'-hint'}>번호를 한 번 전송합니다. 확정이 필요하면 Enter를 누르세요.</p>
    <div className="workroom-number-grid">{['4','5','6','7','8','9','0'].map(number=><button type="button" key={number} disabled={disabled} title={number+' 입력'} onClick={()=>choose(number)}>{number}</button>)}</div>
    <button type="button" className="workroom-number-close" onClick={close}>닫기</button>
   </div>
  </dialog>,document.body)}
 </div>;
}
