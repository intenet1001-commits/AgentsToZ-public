import type {AiTerminalAgent} from './aiTerminalProtocol';
import {isWorkroomFrameRow,reflowWorkroomReadable,type WorkroomReadableBlock,type WorkroomReadableReflow,type WorkroomReadableRow} from './workroomReadableReflow';
import type {WorkroomStructuredReply} from './workroomLastReplyProtocol';
import {workroomEffortUnsupported} from './workroomEffortView';

/** The phone's 「마지막 답만」 (mission 7, 2026-12-01): the AI's latest reply block, cut from the screen rows the phone already
 * parsed for 읽기 보기. Nothing new is read from the Mac and nothing is sent; the result only chooses which of those rows
 * to show. It never adds or rewrites text — the chosen rows go unchanged through the same light reflow.
 *
 * Only two CLIs are read, and only by what they draw at column 0:
 *   - Claude Code: a reply or tool block starts with 「⏺ 」(or 「● 」); the prompt echo is 「❯ …」/「> …」; the input box at the
 *     bottom is a rule, then 「❯」.
 *   - Codex: a block starts with 「• 」(a row ending in its timer, 「• Working (3s • esc to interrupt)」, is the spinner, not a
 *     block — told by the timer, since an answer may begin with the word 「Working」 and the spinner's header may not); the prompt echo and the input line are
 *     「› …」; 「› 1. …」 is a selection inside an approval question.
 * Inside a block every continuation row is indented; the first non-indented row that is not a frame ends it (a spinner such
 * as 「✻ Churned for 32s」, the next prompt echo). A question drawn under the block (Claude's approval box, Codex's
 * 「Would you like to run…」) stays in it, so a waiting question is never hidden.
 * Any other screen is `unsupported` or `none`, and the phone shows the whole 읽기 보기 and says why. */
export type WorkroomLastReply =
 | {status:'found';reflow:WorkroomReadableReflow;rowCount:number}
 /** Not Claude Code or Codex: the phone does not guess where a reply starts. */
 | {status:'unsupported'}
 /** Claude Code or Codex, but no reply to show: `waiting` — the latest request is on screen with no reply under it yet
  * (the earlier reply is not passed off as the latest); `not-found` — no reply start on screen (none yet, or its first row
  * scrolled off the top). */
 | {status:'none';reason:'waiting'|'not-found'};

type Profile = {marker:RegExp;spinner?:RegExp;promptEcho:RegExp;inputLine:RegExp;dialogSelect?:RegExp;status?:RegExp};
const PROFILES:Partial<Record<AiTerminalAgent,Profile>> = {
 claude:{marker:/^[⏺●](?:\s|$)/u,promptEcho:/^[>❯]\s+(?!\d+[.)]\s)\S/u,inputLine:/^[>❯](?!\s+\d+[.)]\s)(?:\s|$)/u,dialogSelect:/^[>❯]\s+\d+[.)]\s/u},
 codex:{marker:/^•\s/u,spinner:/^•\s.*\(\d+(?:h|m|s)\b[^)]*esc to interrupt\)\s*$/u,promptEcho:/^›\s+(?!\d+[.)]\s)\S/u,inputLine:/^›(?!\s+\d+[.)]\s)(?:\s|$)/u,dialogSelect:/^›\s+\d+[.)]\s/u,status:/^\s*(?:─+\s*)?Worked for \d/u},
};

/** True when the phone can look for a reply block for this agent (Claude Code, Codex). */
export function workroomLastReplySupported(agent:AiTerminalAgent|undefined):boolean{return !!agent&&!!PROFILES[agent];}

type Line = {text:string;first:number;last:number};

export function extractWorkroomLastReply(rows:readonly WorkroomReadableRow[],agent:AiTerminalAgent|undefined):WorkroomLastReply{
 const profile=agent?PROFILES[agent]:undefined;
 if(!profile)return {status:'unsupported'};
 // Logical lines: a row the terminal soft-wrapped continues the one above, so its first column is not a real column 0.
 const lines:Line[]=[];
 rows.forEach((row,index)=>{
  const last=lines.at(-1);
  if(row.wrapped&&last){last.text+=row.text;last.last=index;}
  else lines.push({text:row.text,first:index,last:index});
 });
 for(const line of lines)line.text=line.text.replace(/\s+$/u,'');
 const blank=(line:Line)=>!line.text.trim();
 // 1. The input area at the bottom is not part of any reply.
 let end=lines.length;
 if(agent==='claude'){
  for(let i=lines.length-2;i>=0;i--)if(isWorkroomFrameRow(lines[i]!.text)&&profile.inputLine.test(lines[i+1]!.text)){end=i;break;}
 }else{
  for(let i=lines.length-1;i>=0;i--){
   if(!profile.inputLine.test(lines[i]!.text))continue;
   if(lines.slice(i+1).filter(line=>!blank(line)).length<=3)end=i;
   break;
  }
 }
 // With the input box on screen no question is open (a question replaces the box), so a numbered row at column 0
 // (「❯ 1. fix the bug」) is the person's own request, not a selection row.
 const boxed=end<lines.length;
 const isMarker=(text:string)=>profile.marker.test(text)&&!(profile.spinner?.test(text));
 // 2. The last block start above the input area.
 let start=-1;
 for(let i=end-1;i>=0;i--)if(isMarker(lines[i]!.text)){start=i;break;}
 if(start<0)return {status:'none',reason:'not-found'};
 // 3. The block runs over indented rows, blank rows, frames and a question's selection rows.
 let stop=start+1;
 for(;stop<end;stop++){
  const text=lines[stop]!.text;
  if(profile.status?.test(text))break;
  if(!text.trim()||isWorkroomFrameRow(text)||(!boxed&&profile.dialogSelect?.test(text))||/^\s/u.test(text))continue;
  break;
 }
 // A prompt echo after the block: the latest request has no reply on this screen yet. The earlier reply is not it.
 for(let i=stop;i<end;i++)if(profile.promptEcho.test(lines[i]!.text)||(boxed&&profile.dialogSelect?.test(lines[i]!.text)))return {status:'none',reason:'waiting'};
 while(stop>start+1&&(blank(lines[stop-1]!)||isWorkroomFrameRow(lines[stop-1]!.text)))stop--;
 const picked=rows.slice(lines[start]!.first,lines[stop-1]!.last+1);
 return {status:'found',reflow:reflowWorkroomReadable(picked),rowCount:picked.length};
}

/** r9 (2026-12-01): what the phone knows of the CLI's own record of the latest answer (src/workroomLastReplyProtocol.ts).
 *  `asking` — the Mac was asked and has not answered yet; `none` — the Mac has no turn end with text for this session;
 *  `old-mac` — the Mac refused the request (an older build); `error` — the request failed for another reason. */
export type WorkroomStructuredReplyState =
 | {status:'asking'}
 | {status:'found';reply:WorkroomStructuredReply}
 | {status:'none'}
 | {status:'unavailable';reason:'old-mac'|'error'};

/** The screen cut changed (a new request went in, or the answer is streaming) or the view was entered again: an answer
 * fetched earlier is not known to be the latest any more, so it is held as `asking` until the next one arrives — the box
 * shows the screen cut meanwhile, never the earlier turn's text as the recorded latest answer. */
export function workroomStructuredReplyRearmed(state:WorkroomStructuredReplyState):WorkroomStructuredReplyState{
 return state.status==='found'?{status:'asking'}:state;
}

/** Why `workroom.reply` failed: an older Mac (or sidecar, or forwarding Mac) refusing the unknown action — the same refusals
 * `workroom.effort` recognises — is asked no more and says so; anything else is a failure that is asked again. */
export function workroomStructuredReplyFailure(error:unknown):'old-mac'|'error'{
 return workroomEffortUnsupported(error)?'old-mac':'error';
}

/** What 「마지막 답만」 shows, in order of preference:
 *  1. `structured` — the CLI's recorded answer to the latest request, no screen cutting at all;
 *  2. `screen` — the reply block cut from the screen rows, with a note saying why the recorded answer was not used;
 *  3. `whole` — the whole 읽기 보기, always with a note saying why.
 *  `note` is empty for `structured` (unless the Mac cut a long answer), and for `screen` while the Mac is still being asked
 *  (so the box does not flash a reason the answer is about to remove). */
export type WorkroomLastAnswerView =
 | {source:'structured';reflow:WorkroomReadableReflow;truncated:boolean;completedAt:string;note:string}
 | {source:'screen';reflow:WorkroomReadableReflow;note:string}
 | {source:'whole';note:string};

/** The recorded answer as the reading box shows it: the text unchanged, fenced code kept as sideways-scrolling blocks. */
export function workroomStructuredReplyReflow(text:string):WorkroomReadableReflow{
 const blocks:WorkroomReadableBlock[]=[];let prose:string[]=[],code:string[]|null=null;
 const flush=()=>{if(prose.some(line=>line.trim()))blocks.push({kind:'prose',text:prose.join('\n')});prose=[];};
 for(const line of text.split('\n')){
  if(/^\s*```/u.test(line)){
   if(code){code.push(line);blocks.push({kind:'code',text:code.join('\n')});code=null;}
   else{flush();code=[line];}
   continue;
  }
  if(code)code.push(line);else prose.push(line);
 }
 if(code)blocks.push({kind:'code',text:code.join('\n')});
 flush();
 return {layout:'flow',text,blocks};
}

/** Why the recorded answer is not shown, as a sentence; empty while the Mac is still being asked. */
function structuredWhy(structured:WorkroomStructuredReplyState,screenQuestion:boolean):string{
 switch(structured.status){
  case 'asking':return '';
  case 'found':return structured.reply.current&&screenQuestion?'AI가 화면에서 묻고 있습니다.':'이번 요청의 답은 아직 AI 기록에 없습니다.';
  case 'none':return 'AI 기록에서 답을 찾지 못했습니다.';
  case 'unavailable':return structured.reason==='old-mac'?'이 Mac은 AI 기록의 답을 보내지 않습니다(Mac을 업데이트하면 보냅니다).':'AI 기록의 답을 받지 못했습니다.';
 }
}

export function chooseWorkroomLastAnswer(input:{agent:AiTerminalAgent|undefined;structured:WorkroomStructuredReplyState;screen:WorkroomLastReply;
 /** A question is open on the whole screen (parseWorkroomAnswerChoices finds one). */
 screenQuestion:boolean;
 /** The text holds that question. */
 holdsQuestion:(text:string)=>boolean}):WorkroomLastAnswerView{
 const {agent,structured,screen,screenQuestion,holdsQuestion}=input;
 if(!workroomLastReplySupported(agent))return {source:'whole',note:'이 AI 화면에서는 마지막 답을 가려낼 수 없어 전체를 보여줍니다.'};
 // A question waiting on the screen comes first: an answer that leaves it out is never shown in its place.
 const hides=(text:string)=>screenQuestion&&!holdsQuestion(text);
 if(structured.status==='found'&&structured.reply.current&&!hides(structured.reply.text))
  return {source:'structured',reflow:workroomStructuredReplyReflow(structured.reply.text),truncated:structured.reply.truncated,completedAt:structured.reply.completedAt,
   note:structured.reply.truncated?'답이 길어 앞부분만 보여줍니다. 나머지는 「전체」나 원본 터미널에서 확인하세요.':''};
 const why=structuredWhy(structured,screenQuestion);
 if(screen.status==='found'&&!hides(screen.reflow.text))return {source:'screen',reflow:screen.reflow,note:why?`${why} 화면에서 잘라 보여줍니다.`:''};
 const screenWhy=screen.status==='found'||screen.status==='unsupported'?'질문이 마지막 답 밖에 있어'
  :screen.reason==='waiting'?'마지막 요청의 답이 아직 화면에 없어':'화면에서 마지막 답의 시작을 찾지 못해';
 return {source:'whole',note:`${why?why+' ':''}${screenWhy} 전체를 보여줍니다.`};
}
