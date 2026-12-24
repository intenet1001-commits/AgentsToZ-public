/**
 * 워크룸 터미널의 한글 글꼴 — 브라우저 연결부 (wr-font, 2026-11-30). 계산·계약은 `workroomTerminalFontCore.ts`.
 * 터미널을 그릴 때만 <style>을 넣으므로 다른 화면은 글꼴을 한 바이트도 받지 않는다.
 * 글꼴 재생성: `scripts/workroom-hangul-font-subset.py`, 라이선스 `src/assets/workroom-hangul/OFL.txt`.
 */
import hangulFontUrl from './assets/workroom-hangul/workroom-hangul.woff2?url';
import {WORKROOM_HANGUL_FONT_FAMILY,WORKROOM_TERMINAL_BASE_FONT_STACK,workroomHangulFontFaceCss,workroomHangulSizeAdjustPercent,workroomTerminalFontStack} from './workroomTerminalFontCore';

const STYLE_ID='workroom-terminal-hangul-font';
const loads=new WeakMap<Document,Promise<boolean>>();

/** 기본 묶음의 라틴 advance(em). xterm의 CharSizeService처럼 'W'로 잰다. */
function measureLatinEm(doc:Document):number{
 try{
  const context=doc.createElement('canvas').getContext('2d');if(!context)return NaN;
  context.font=`100px ${WORKROOM_TERMINAL_BASE_FONT_STACK}`;
  return context.measureText('W'.repeat(10)).width/1000;
 }catch{return NaN;}
}

/**
 * 한 문서에 한 번 <style>을 넣고, 한글 면이 준비되면 true. 실패(오프라인·CSP·FontFaceSet 없음)는 false이고
 * 다음 터미널이 다시 시도한다 — 호출자는 그동안 기본 묶음을 그대로 쓴다.
 */
export function ensureWorkroomHangulFont(doc:Document=document):Promise<boolean>{
 const existing=loads.get(doc);if(existing)return existing;
 const run=(async()=>{
  try{
   if(!doc.getElementById(STYLE_ID)){
    const style=doc.createElement('style');style.id=STYLE_ID;
    style.textContent=workroomHangulFontFaceCss(hangulFontUrl,workroomHangulSizeAdjustPercent(measureLatinEm(doc)));
    doc.head.appendChild(style);
   }
   if(!doc.fonts?.load)return false;
   return (await doc.fonts.load(`16px "${WORKROOM_HANGUL_FONT_FAMILY}"`,'한')).length>0;
  }catch{return false;}
 })().then(ok=>{if(!ok)loads.delete(doc);return ok;});
 loads.set(doc,run);
 return run;
}

/**
 * xterm 하나에 연결한다. 글꼴이 준비되면 fontFamily를 바꿔 xterm이 글자 폭 캐시를 비우고 다시 재게 한다
 * (같은 값을 다시 넣으면 xterm이 무시하므로 처음에는 기본 묶음으로 만든다). 칸 폭은 그대로라 cols/rows는 바뀌지 않는다.
 */
export function attachWorkroomHangulFont(terminal:{options:{fontFamily?:string}},isAlive:()=>boolean,doc:Document=document):void{
 void ensureWorkroomHangulFont(doc).then(ok=>{
  if(!ok||!isAlive())return;
  try{terminal.options.fontFamily=workroomTerminalFontStack(true);}catch{/* A disposed terminal keeps the base stack. */}
 });
}
