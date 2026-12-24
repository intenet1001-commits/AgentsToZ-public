/**
 * The status line under a step the call's AI took (src/voiceSessionHost.ts `handsStep`). The AI gets the step's message
 * and says it; when the line would only repeat that sentence, it becomes a short mark of the outcome instead, so one
 * failure is not told twice. The outcome itself (opened or not) always stays on the line.
 */
export function handsStepStatus(name:string,args:Record<string,unknown>,result:{state:string;message?:unknown;notice?:string}):string|undefined{
  const notice=result.notice;
  if(!notice||typeof result.message!=='string'||notice.replace(/^핸즈 · /,'').trim()!==result.message.trim())return notice;
  const outcome=result.state==='opened'?'열림':result.state==='not-opened'?'열지 않음':undefined;
  if(!outcome)return notice;
  const app=typeof args.app==='string'?args.app.replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,60):'';
  if(name==='hands_open_app'&&app)return `핸즈 · ${app} · ${outcome}`;
  if(name==='hands_open_url')return `핸즈 · 주소${app?` (${app})`:''} · ${outcome}`;
  return notice;
}
