import {workroomReadableLayout} from './workroomReadableScreen';

/** The phone's 읽기 보기 with a light reflow (T10, 2026-11-30).
 *
 * The host screen is the Mac's PTY grid (often 100+ columns). Shown row by row on a 390px phone, a paragraph the Mac had
 * soft-wrapped broke at the Mac's column and again at the phone's, and Claude Code's ──── rules around its prompt made the
 * whole screen a sideways-scrolling grid. This only changes how the phone SHOWS the parsed screen:
 *   - rows the terminal itself soft-wrapped (xterm's `isWrapped`) are joined back into one line;
 *   - rows that are only a box frame (────, ╭──╮, ╰──╯) become one blank line, and a `│ … │` frame around text is removed;
 *   - code and diff rows (indented 4+, a numbered diff gutter, +++/---/@@) stay as they are, unwrapped, in their own
 *     sideways-scrolling block.
 * A screen that still has column structure after the frames are removed (│ columns, a dense grid, a row with a 6+ space
 * inner gap, three rows with 3+ space gaps) keeps the original grid untouched — the earlier contract for TUI boxes and
 * alternate-screen menus (tests/workroom-remote-tui.e2e.mjs) holds. The alternate buffer is not excluded by itself: Claude Code draws
 * there all the time (calibration fixtures, 2.1.301), so excluding it would leave every Claude screen as a grid. Nothing here is ever sent to the host: keys are chosen on the raw terminal,
 * which stays the source of truth (원본 터미널 is one tap away). */

export type WorkroomReadableRow = {text:string;wrapped:boolean};

type CellLike = {getChars():string;getWidth():number};
type LineLike = {readonly isWrapped:boolean;readonly length:number;translateToString(trimRight?:boolean):string;getCell(x:number):CellLike|undefined};
type BufferLike = {getLine(y:number):LineLike|undefined};

/** The rows of a screen for {@link reflowWorkroomReadable}, untrimmed. A 2-cell character that does not fit in the last column
 * wraps whole and leaves that column empty; read as text it is a ' ' that is not in the output (review fix 2026-11-30 —
 * '가나다…' at an odd width came back as '…하가 나다…'). That one empty cell is dropped when the next row continues the line
 * with a wide character. A real space the program printed there is a written cell, not an empty one, and stays. */
export function workroomReadableRows(buffer:BufferLike,start:number,count:number):WorkroomReadableRow[]{
 return Array.from({length:count},(_,index)=>{
  const line=buffer.getLine(start+index);
  if(!line)return {text:'',wrapped:false};
  let text=line.translateToString(false);
  const next=buffer.getLine(start+index+1);
  if(next?.isWrapped&&next.getCell(0)?.getWidth()===2&&line.length>0){
   const last=line.getCell(line.length-1);
   if(last&&last.getChars()===''&&last.getWidth()===1&&text.endsWith(' '))text=text.slice(0,-1);
  }
  return {text,wrapped:line.isWrapped};
 });
}
export type WorkroomReadableBlock = {kind:'prose'|'code';text:string};
export type WorkroomReadableReflow = {layout:'flow'|'grid';text:string;blocks:WorkroomReadableBlock[]};

const HORIZONTAL = '─━═┄┅┈┉╌╍╴╶╸╺';
const CORNERS = '╭╮╰╯┌┐└┘┏┓┗┛╔╗╚╝├┤┝┥┠┨╟╢┬┴┼╞╡';
const SIDES = '│┃║';
const FRAME_ROW = new RegExp(`^\\s*[${CORNERS}${SIDES}]?[${HORIZONTAL}]{3,}(.*?)[${HORIZONTAL}]*[${CORNERS}${SIDES}]?\\s*$`, 'u');
const SIDE_FRAMED = new RegExp(`^\\s*[${SIDES}] ?(.*?)\\s*[${SIDES}]?\\s*$`, 'u');
// A nested list item (4+ spaces, then a bullet or a number) is prose, not code (review fix 2026-11-30).
const CODE_ROW = /^(?: {4,}|\t)(?![-*•◦▪‣]\s|\d+[.)]\s)\S|^\s*\d+\s+[+-](?:\s|$)|^(?:\+\+\+|---|@@)(?:\s|$)/u;

// Logo art (block elements, braille) is not a table; its gaps do not count.
const ART = /[\u2580-\u259f\u2800-\u28ff]/u;
/** Columns: one row with a wide gap inside it (a right-aligned status, a two-column menu, a TUI header such as Hermes'
 * 「Session: …      21 tools · 238 skills」) or three rows with a gap of three (a table, `ls -l`). Then the grid stays. */
/** `footerFrom`: lines from here on are the status footer under the last prompt rule (at most three of them). A footer's
 * right-aligned status (Claude's 「? for shortcuts      …      Context left until auto-compact: 9%」) is not a column of the
 * screen, so its gap alone does not keep the grid (review fix 2026-11-30 — it turned ordinary prose screens back into the
 * sideways grid). It still counts toward the three-row table rule. */
function columnar(lines:readonly string[],footerFrom=lines.length):boolean{
 const inner=lines.map((line,index)=>({line:line.trim(),footer:index>=footerFrom})).filter(({line})=>!ART.test(line));
 return inner.some(({line,footer})=>!footer&&/\S {6,}\S/u.test(line))||inner.filter(({line})=>/\S {3,}\S/u.test(line)).length>=3;
}

/** True when the row is only a box frame (────, ╭─ title ─╮, ╌╌╌) — used by the phone's 「마지막 답만」 (src/workroomLastReply.ts). */
export function isWorkroomFrameRow(text:string):boolean{return FRAME_ROW.test(text);}

/** A frame-only row returns '' (a blank); a frame with a title (╭─── Claude Code ───╮) returns the title; otherwise null. */
function frameRow(text:string):string|null{
 const match=FRAME_ROW.exec(text);
 if(!match)return null;
 const inner=(match[1]??"").replace(new RegExp(`[${HORIZONTAL}${CORNERS}${SIDES}]`,'gu'),' ').trim();
 return inner;
}

/** `rows` are the screen's rows top to bottom, untrimmed (`translateToString(false)`); `wrapped` marks a row that continues the one above. */
export function reflowWorkroomReadable(rows:readonly WorkroomReadableRow[]):WorkroomReadableReflow{
 const raw=rows.map(row=>row.text.replace(/\s+$/u,''));
 const original=raw.join('\n');
 const grid:WorkroomReadableReflow={layout:'grid',text:original,blocks:[{kind:'code',text:original}]};
 // 1. Join soft wraps. A wrapped row continues its line exactly at the column where the terminal broke it.
 const lines:string[]=[];
 rows.forEach(row=>{
  // Pass untrimmed rows: a row the terminal cut at its edge keeps its trailing spaces as text, not padding.
  if(row.wrapped&&lines.length)lines[lines.length-1]+=row.text;
  else lines.push(row.text);
 });
 // 2. Remove frames.
 const unframed:string[]=[];let afterLastRule=-1;
 for(const line of lines.map(line=>line.replace(/\s+$/u,''))){
  const frame=frameRow(line);
  if(frame!==null){if(frame)unframed.push(frame);else if(unframed.length&&unframed.at(-1)!=='')unframed.push('');afterLastRule=unframed.length;continue;}
  const side=SIDE_FRAMED.exec(line);
  unframed.push(side?(side[1]??"").replace(/\s+$/u,''):line);
 }
 while(unframed.length&&unframed.at(-1)==='')unframed.pop();
 while(unframed.length&&unframed[0]===''){unframed.shift();if(afterLastRule>0)afterLastRule--;}
 // Column structure left after the frames came off (a table, a dense grid): keep the original grid.
 const footer=afterLastRule>=0?unframed.slice(afterLastRule).filter(line=>line.trim()).length:Infinity;
 if(workroomReadableLayout(unframed,false)==='grid'||columnar(unframed,afterLastRule>=0&&footer<=3?afterLastRule:unframed.length))return grid;
 // 3. Group into prose and code blocks; collapse runs of blank lines to one.
 const blocks:WorkroomReadableBlock[]=[];
 let previousBlank=false;
 for(const line of unframed){
  const blank=!line.trim();
  if(blank&&previousBlank)continue;
  previousBlank=blank;
  const kind:WorkroomReadableBlock['kind']=CODE_ROW.test(line)?'code':'prose';
  const last=blocks.at(-1);
  if(last&&last.kind===kind)last.text+='\n'+line;
  else if(last&&blank&&last.kind==='code')last.text+='\n';
  else blocks.push({kind,text:line});
 }
 for(const block of blocks)block.text=block.text.replace(/\n+$/u,'');
 const kept=blocks.filter(block=>block.text.length||block.kind==='prose');
 return {layout:'flow',text:kept.map(block=>block.text).join('\n'),blocks:kept};
}
