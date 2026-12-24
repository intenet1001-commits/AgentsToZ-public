/**
 * What the Windows Viewer window sends for the keyboard, mouse and wheel (src-tauri/src/screen_viewer_windows.rs `InputDto`).
 *
 * Keys go as raw mac virtual keycodes from the physical key (`KeyboardEvent.code`), so the Mac's own input source composes
 * Korean and nothing here depends on the Windows IME. Ctrl acts as ⌘ (copy, paste, save land where a Windows hand expects
 * them), Alt as ⌥ and the Windows key as ⌃. 한/영 does not travel as a key: it asks the Mac to switch its input source.
 */
export type InputDto=
  |{t:'move';x:number;y:number}
  |{t:'button';button:0|1|2;down:boolean}
  |{t:'scroll';dx:number;dy:number}
  |{t:'key';code:number;down:boolean;modifiers:number};

/** ScreenControlCore `KeyModifiers`. */
export const MODIFIERS={shift:1,control:2,option:4,command:8} as const;

/** `KeyboardEvent.code` → mac virtual keycode (ANSI layout, Carbon `kVK_*`). */
export const MAC_KEYCODES:Readonly<Record<string,number>>={
  KeyA:0x00,KeyS:0x01,KeyD:0x02,KeyF:0x03,KeyH:0x04,KeyG:0x05,KeyZ:0x06,KeyX:0x07,KeyC:0x08,KeyV:0x09,IntlBackslash:0x0A,
  KeyB:0x0B,KeyQ:0x0C,KeyW:0x0D,KeyE:0x0E,KeyR:0x0F,KeyY:0x10,KeyT:0x11,Digit1:0x12,Digit2:0x13,Digit3:0x14,Digit4:0x15,
  Digit6:0x16,Digit5:0x17,Equal:0x18,Digit9:0x19,Digit7:0x1A,Minus:0x1B,Digit8:0x1C,Digit0:0x1D,BracketRight:0x1E,KeyO:0x1F,
  KeyU:0x20,BracketLeft:0x21,KeyI:0x22,KeyP:0x23,Enter:0x24,KeyL:0x25,KeyJ:0x26,Quote:0x27,KeyK:0x28,Semicolon:0x29,
  Backslash:0x2A,Comma:0x2B,Slash:0x2C,KeyN:0x2D,KeyM:0x2E,Period:0x2F,Tab:0x30,Space:0x31,Backquote:0x32,Backspace:0x33,
  Escape:0x35,
  // Ctrl → ⌘, Windows key → ⌃, Alt → ⌥.
  ControlRight:0x36,ControlLeft:0x37,ShiftLeft:0x38,CapsLock:0x39,AltLeft:0x3A,MetaLeft:0x3B,ShiftRight:0x3C,AltRight:0x3D,MetaRight:0x3E,
  NumpadDecimal:0x41,NumpadMultiply:0x43,NumpadAdd:0x45,NumLock:0x47,NumpadDivide:0x4B,NumpadEnter:0x4C,NumpadSubtract:0x4E,
  NumpadEqual:0x51,Numpad0:0x52,Numpad1:0x53,Numpad2:0x54,Numpad3:0x55,Numpad4:0x56,Numpad5:0x57,Numpad6:0x58,Numpad7:0x59,
  Numpad8:0x5B,Numpad9:0x5C,
  F5:0x60,F6:0x61,F7:0x62,F3:0x63,F8:0x64,F9:0x65,F11:0x67,F13:0x69,F16:0x6A,F14:0x6B,F10:0x6D,F12:0x6F,F15:0x71,
  Insert:0x72,Home:0x73,PageUp:0x74,Delete:0x75,F4:0x76,End:0x77,F2:0x78,PageDown:0x79,F1:0x7A,
  ArrowLeft:0x7B,ArrowRight:0x7C,ArrowDown:0x7D,ArrowUp:0x7E,
};

/** The 한/영 key: `Lang1` on a Korean keyboard, or a right Alt that Windows reports as `HangulMode`. */
export function isLanguageToggle(code:string,key:string):boolean{
  return code==='Lang1'||key==='HangulMode';
}

export function keyModifiers(e:{shiftKey:boolean;ctrlKey:boolean;altKey:boolean;metaKey:boolean}):number{
  return (e.shiftKey?MODIFIERS.shift:0)|(e.ctrlKey?MODIFIERS.command:0)|(e.altKey?MODIFIERS.option:0)|(e.metaKey?MODIFIERS.control:0);
}

export function keyInput(code:string,down:boolean,modifiers:number):InputDto|null{
  const mac=MAC_KEYCODES[code];
  return mac===undefined?null:{t:'key',code:mac,down,modifiers};
}

/** Browser button → ScreenControlCore `MouseButton` (left 0, right 1, middle 2). */
export function mouseButton(button:number):0|1|2|null{
  return button===0?0:button===2?1:button===1?2:null;
}

/** Where the picture is drawn inside the canvas box (letterboxed, aspect kept). */
export function pictureRect(box:{width:number;height:number},video:{width:number;height:number}){
  if(!(box.width>0&&box.height>0&&video.width>0&&video.height>0))return {left:0,top:0,width:0,height:0};
  const scale=Math.min(box.width/video.width,box.height/video.height),width=video.width*scale,height=video.height*scale;
  return {left:(box.width-width)/2,top:(box.height-height)/2,width,height};
}

/** A point in the box as 0…1 of the picture, clamped to its edges; null when there is no picture yet. */
export function pointerPosition(point:{x:number;y:number},box:{width:number;height:number},video:{width:number;height:number}):{x:number;y:number}|null{
  const r=pictureRect(box,video);
  if(r.width<=0||r.height<=0)return null;
  const clamp=(v:number)=>Math.min(1,Math.max(0,v));
  return {x:clamp((point.x-r.left)/r.width),y:clamp((point.y-r.top)/r.height)};
}

const MAX_SCROLL=4000,LINE=16,PAGE=400;
/** The wheel as the Mac reads it: positive is up and left, as a mac wheel reports. */
export function scrollInput(e:{deltaX:number;deltaY:number;deltaMode:number}):InputDto|null{
  const unit=e.deltaMode===1?LINE:e.deltaMode===2?PAGE:1;
  const clamp=(v:number)=>Math.max(-MAX_SCROLL,Math.min(MAX_SCROLL,Math.round(-v*unit)))||0;
  const dx=clamp(e.deltaX),dy=clamp(e.deltaY);
  return dx===0&&dy===0?null:{t:'scroll',dx,dy};
}

/** `avcC` bytes 1…3 name the profile, compatibility and level: `avc1.PPCCLL`. */
export function avcCodec(description:Uint8Array):string|null{
  if(description.length<7||description[0]!==1)return null;
  const hex=(b:number)=>b.toString(16).padStart(2,'0');
  return `avc1.${hex(description[1]!)}${hex(description[2]!)}${hex(description[3]!)}`;
}

/** One message from Rust: `[1][key][ts u64][len u16][avcC][NAL units]` or `[2][JSON]`. */
export type ViewerMessage=
  |{kind:'video';keyframe:boolean;timestamp:number;description:Uint8Array;data:Uint8Array}
  |{kind:'json';value:unknown};
export function readViewerMessage(bytes:Uint8Array):ViewerMessage|null{
  if(bytes.length<1)return null;
  if(bytes[0]===2){
    try{return {kind:'json',value:JSON.parse(new TextDecoder().decode(bytes.subarray(1)))};}catch{return null;}
  }
  if(bytes[0]!==1||bytes.length<12)return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const length=view.getUint16(10);
  if(bytes.length<12+length)return null;
  return {kind:'video',keyframe:bytes[1]===1,timestamp:Number(view.getBigUint64(2)),
    description:bytes.subarray(12,12+length),data:bytes.subarray(12+length)};
}
