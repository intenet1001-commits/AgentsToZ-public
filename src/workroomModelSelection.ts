import {isGenericAgentCliId} from './genericAgentCli';
import {cliInfoFromScreen,codexModelChangeReceipt,codexStatusFromScreen,hermesStatusFromScreen} from './workroomCliCommands';
import {backOutNativePicker, changeWorkroomEffort, claudeEffortPickerOpen, claudeSessionOnlyHint, effortComposerEmpty, hermesDraftAtCursor, markedWithoutComposerBelow, workroomSettingsIdle, WORKROOM_EFFORT_BACKOUT_WAIT_MS, type EffortFrame, type EffortRuntimeControl} from './workroomEffortRuntime';
import {desktopModelProvider} from './computerUseEffortDesktopSelection';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {reserveAgySettings} from './agyEffortSettings';

import type {WorkroomModelSelection} from './workroomModelSelectionProtocol';
import type {WorkroomEffortTier} from './workroomEffortPolicy';

const LEVELS=['low','medium','high','xhigh','max','ultra'];
const LEFT='\x1b[D', RIGHT='\x1b[C', UP='\x1b[A', DOWN='\x1b[B', ESC='\x1b';

const name = (word: string) => word.toLowerCase().trim().replace(/[\s\u2010-\u2015_-]+/g,' ');
export function workroomModelMatches(actual:string|undefined, expected:WorkroomModelSelection):boolean {
  if(!actual)return false;
  return name(actual)===name(expected.model)||name(actual)===name(expected.modelId);
}
const claudeModelFamily=(model:string)=>model.trim().toLowerCase().replace(/[._-]+/g,' ').replace(/^claude /,'');

/** Only a same-generation Anthropic Opus/Sonnet pair can change automatically. The exact row
 * still has to be offered by Claude's native session-only picker. */
export function automaticClaudeModelPair(model:string|undefined,tier:WorkroomEffortTier) {
  const match=/^(sonnet|opus) (\d+) (\d+)$/.exec(claudeModelFamily(model??''));
  if(!match||tier!=='low'&&tier!=='high')return null;
  const family=tier==='high'?'opus':'sonnet';
  if(match[1]===family)return null;
  const [,original,major,minor]=match;
  const choice=(name:string)=>({model:`${name==='opus'?'Opus':'Sonnet'} ${major}.${minor}`,modelId:`claude-${name}-${major}-${minor}`});
  return {current:choice(original!),selected:choice(family)};
}

export function automaticClaudeWorkroomModel(model:string|undefined,tier:WorkroomEffortTier):WorkroomModelSelection|null {
  return automaticClaudeModelPair(model,tier)?.selected??null;
}

/** The active account must offer this exact sibling and tier in its own picker. */
export function automaticAgyWorkroomModel(model:string,tier:WorkroomEffortTier):WorkroomModelSelection|null {
  if(tier==='medium'||!/^Claude (?:Opus|Sonnet) \d+\.\d+$/i.test(model))return null;
  const sibling=automaticClaudeWorkroomModel(model,tier);
  return sibling?{model:'Claude '+sibling.model,modelId:sibling.modelId+'-'+tier,provider:'google'}:null;
}

function ownsDraft(frame:EffortFrame,text:string,agent:string) {
  if(workroomScreenAwaitsAnswer(frame.rows))return false;
  if(agent==='hermes'&&frame.alternate)return hermesDraftAtCursor(frame)===text;
  if(agent==='hermes'&&hermesDraftAtCursor(frame)===text)return true;
  const row=frame.rows[frame.cursorRow]??'';
  const prefix=/^\s*[>›»❯]\s*/.exec(row)?.[0];
  return !!prefix&&row.slice(prefix.length).trimEnd()===text.trimEnd()&&frame.cursorCol===prefix.length+text.length;
}

interface Picker {
  index:number;
  selected:string;
  labels:string[];
  current?:string;
  levels?:{names:string[];index:number};
  claudeEffort?:string;
  sessionOnly?:boolean;
}
function readPicker(frame:EffortFrame,agent:'agy'|'claude'):Picker|null {
  const at=frame.rows.findLastIndex(row=>agent==='agy'?/^\s*Switch Model\s*$/.test(row):/^\s*(?:Select|Switch|Choose) (?:a |the )?model\b/i.test(row));
  if(at<0)return null;
  const lines=frame.rows.slice(at+1);
  const footer=lines.findIndex(row=>agent==='agy'?/Keyboard:\s+↑\/↓ Navigate.*Effort.*esc Go Back/i.test(row):/(?:Enter|escape|Esc).*(?:confirm|select|cancel)|s\b.*(?:this|current) session/i.test(row));
  if(footer<0)return null;
  const body=lines.slice(0,footer);
  let index=-1,current:string|undefined;
  const labels:string[]=[];
  for(const line of body){
    const row=agent==='claude'?/^\s*([❯›>])?\s*\d+\.\s+(.+?)\s*$/.exec(line)
      :/^\s*([>❯])?\s*((?:Gemini|Claude|GPT-OSS|Orchestrator)\b.*?)\s*$/.exec(line);
    if(!row)continue;
    const [menuLabel,description]=row[2]!.split(/\s{2,}/,2);
    // Claude shows a family shortcut on the left and the actual model name before the dot.
    // The "Default" shortcut sometimes resolves to the same model as another visible row.
    const useDescription=agent==='claude'&&!/^Default\b/i.test(menuLabel!)&&description?.includes(' · ');
    const label=(useDescription?description!.split(' · ',1)[0]!:menuLabel!)
      .replace(/\s+(?:✔|\((?:current|selected|default)\))$/i,'').trim();
    if(!label)continue;
    if(agent==='claude'&&/✔\s*$/.test(menuLabel!)||agent==='agy'&&/\(current\)\s*$/i.test(row[2]!))current=label;
    if(row[1]){if(index!==-1)return null;index=labels.length;}
    labels.push(label);
  }
  if(index<0||new Set(labels.map(name)).size!==labels.length)return null;
  const gauge=body.findIndex(row=>/^\s*Effort\s+/.test(row)&&row.includes('◉'));
  const markers=gauge>=0?[...body[gauge]!].filter(ch=>ch==='●'||ch==='◉'||ch==='○'):[];
  const words=gauge>=0?(body[gauge+1]??'').trim().toLowerCase().split(/\s+/):[];
  const levels=markers.length&&markers.length===words.length&&markers.filter(ch=>ch==='◉').length===1&&words.every(word=>LEVELS.includes(word))
    ?{names:words,index:markers.indexOf('◉')}:undefined;
  const claudeEffort=agent==='claude'?body.map(line=>/^\s*[◐◑◒◓○●◔◕◉◈]\s+(low|medium|high|xhigh|max|ultra)\s+effort\b/i.exec(line))
    .find(Boolean)?.[1]?.toLowerCase():undefined;
  return {labels,index,selected:labels[index]!,current,levels,claudeEffort,sessionOnly:claudeSessionOnlyHint(lines.slice(footer))};
}

/**
 * Claude 2.1.333's 「Switch model?」 after `s` in a conversation already cached for the current model:
 *   Switch model? / Your next response will be slower and use more tokens / (blank) / This conversation is cached for the
 *   current model. Switching to Opus 5.5 means the full history gets re-read. / (blank) / ❯ 1. Yes, switch to Opus 5.5 /
 *   2. No, go back / (blank) / Enter to confirm · Esc to cancel
 * The cache sentence wraps with the width — two rows at 100 columns, three at 60 (live, 2026-12-01) — so the rows between
 * the title and 「1.」 are counted as prose (no other numbered row), not by a fixed distance. Before this a 60-column
 * terminal put the choice eight rows under the title, it was never recognised, and the switch stopped at this question.
 */
function claudeSwitchPrompt(frame:EffortFrame):{title:number;yes:number;footer:number}|null {
  const title=frame.rows.findLastIndex(row=>/^\s*Switch model\?\s*$/.test(row));
  if(title<0)return null;
  let yes=-1;
  for(let row=title+1;row<frame.rows.length&&row-title<=16;row++){
    const line=frame.rows[row]!;
    if(/^\s*(?:[❯›>]\s*)?1\.\s/.test(line)){yes=row;break;}
    // Another numbered row first: not the shape to answer (a garbled repaint) — still open, never confirmed.
    if(/^\s*(?:[❯›>]\s*)?\d+\.\s/.test(line))break;
  }
  const footer=frame.rows.findIndex((row,index)=>index>title&&index-title<=20&&/^\s*enter to confirm\s*·\s*esc to cancel\s*$/i.test(row));
  return footer<0?null:{title,yes,footer};
}

function claudeConfirmsModel(frame:EffortFrame,choice:WorkroomModelSelection):boolean {
  const prompt=claudeSwitchPrompt(frame);
  if(!prompt||prompt.yes<0||frame.cursorRow!==prompt.yes)return false;
  const yes=/^\s*[❯›>]\s*1\.\s+Yes, switch to (.+?)\s*$/.exec(frame.rows[prompt.yes]??'');
  return workroomModelMatches(yes?.[1],choice)
    &&/^\s*2\.\s+No, go back\s*$/.test(frame.rows[prompt.yes+1]??'')
    &&prompt.footer>prompt.yes+1&&prompt.footer-prompt.yes<=5
    &&frame.rows.slice(prompt.yes+2,prompt.footer).every(row=>!row.trim());
}

/** Claude's switch confirmation is on screen, whatever its rows look like now (a repaint can garble the choice rows). */
/** The level Claude's own /model picker shows in its effort row (2.1.346 draws max as 「◈ Max effort」); for tests and reads. */
export function claudeModelPickerEffort(frame:EffortFrame):string|undefined {
  return readPicker(frame,'claude')?.claudeEffort;
}
export function claudeSwitchPromptOpen(frame:EffortFrame):boolean {
  return claudeSwitchPrompt(frame)!==null;
}

/**
 * A picker `/model` opened is still on screen, title or not: on a 10-row Workroom 「Select model」 goes above the screen
 * (journey ⑥'s slider did the same, 2026-12-06), and there Enter saves the default for new sessions. Claude, only by its
 * own rows: its title (「Select model」, 「Switch model?」), the 「Yes, switch to …」 row of that question, its 「◐ high
 * effort … to adjust」 row, its session-only footer (wrapped over at most three rows), or the effort slider a pair change
 * opened. Not a highlighted numbered row or an 「Esc to …」 footer alone: a permission prompt has both (「❯ 1. Yes」,
 * 「Esc to cancel」) and its Esc denies it — a back-out sent it up to three (desk-fix review, 2026-12-07). agy: its
 * 「Switch Model」 title or its own footer (「Keyboard: ↑/↓ Navigate ←/→ Effort … esc Go Back」, wrapped over at most two
 * rows), not any 「Keyboard: … esc Go Back」 — a question agy draws with that generic footer is not ours to Esc (desk-fix
 * review 2, 2026-12-07). Only with no composer row below (transcript otherwise).
 */
function modelPickerOpen(frame:EffortFrame,agent:'agy'|'claude'):boolean {
  if(agent==='claude'&&claudeEffortPickerOpen(frame))return true;
  const rows=frame.rows;
  return markedWithoutComposerBelow(rows,(row,index)=>agent==='agy'
    ?/^\s*Switch Model\s*$/.test(row)||/^\s*Keyboard:\s+↑\/↓\s+Navigate\s+←\/→\s+Effort\b.*\besc Go Back\b/i.test(rows.slice(index,index+2).join(' '))
    :/^\s*(?:Select|Switch|Choose) (?:a |the )?model\b/i.test(row)
      ||/^\s*(?:[❯›>]\s*)?\d+\.\s+Yes, switch to \S/.test(row)
      ||/^\s*[◐◑◒◓○●◔◕◉◈]\s+(?:low|medium|high|xhigh|max|ultra)\s+effort\b.*\bto adjust\b/i.test(row)
      ||/\bEsc to \w+/i.test(rows.slice(index,index+3).join(' '))&&claudeSessionOnlyHint(rows.slice(index,index+3)));
}

/**
 * The newest 「Set model to …」 receipt names this model for this session only. Joined over rows: a narrow terminal wraps
 * 「…for this session only with high」 / 「effort」 (60 columns, live 2026-12-01).
 */
function claudeSessionReceipt(rows:readonly string[],choice:WorkroomModelSelection):boolean {
  const text=rows.join(' ').replace(/\s+/g,' ');
  const at=text.lastIndexOf('Set model to ');
  if(at<0)return false;
  const receipt=/^Set model to (.+?) for this session only\b/.exec(text.slice(at));
  return workroomModelMatches(receipt?.[1],choice);
}

/**
 * The model and level Claude shows for this session from its newest `/model` answer on: the newest 「⎿ Set model to …」 receipt
 * (with no later 「❯ /model」 under it), and below it only — its 「with low effort」 suffix, a later 「Set effort level to …」
 * receipt, or the footer's 「○ low · /effort」. Never a row above that `/model`: an older 「Set effort level to medium」 there
 * is not the level now. Null when the newest `/model` has no such receipt (cancelled, or not answered yet).
 *
 * Measured on 2.1.346 (2026-12-13, isolated tmux): a `/model` whose slider did not move answers 「Set model to Opus 5.5 for
 * this session only」 with no level, and the footer marker fades about ten seconds after any change — so `effort` is often
 * absent here; the caller then has only the picker's own level row as proof (`configureWorkroomModel`).
 */
export function claudeSessionPairFromScreen(rows:readonly string[]):{model:string;effort?:string}|null {
  const receipt=rows.findLastIndex(row=>/^\s{0,4}⎿\s+Set model to \S/.test(row));
  if(receipt<0)return null;
  // A newer `/model` below it was cancelled (「Kept model as …」) or is not answered yet: this receipt is not the model now.
  if(rows.slice(receipt+1).some(row=>/^\s?[❯>]\s*\/model(?:\s.*)?$/.test(row)))return null;
  const info=cliInfoFromScreen('claude',rows.slice(receipt));
  return info.model?{model:info.model,...(info.effort?{effort:info.effort}:{})}:null;
}
/**
 * What `configureWorkroomModel` and the host's pre-input check accept as Claude's pair now: the newest `/model` answer
 * (`claudeSessionPairFromScreen`), or — only on a screen with no 「Set model to」 receipt at all (an older CLI that answered by
 * redrawing its banner) — the banner and the footer marker, both required, as before.
 */
export function claudeShownPair(rows:readonly string[]):{model:string;effort?:string}|null {
  if(rows.some(row=>/^\s{0,4}⎿\s+Set model to \S/.test(row)))return claudeSessionPairFromScreen(rows);
  const info=cliInfoFromScreen('claude',rows);
  return info.model&&info.effort?{model:info.model,effort:info.effort}:null;
}

const CODEX_LEVEL_LABELS:Record<string,string>={low:'Low',medium:'Medium',high:'High'};
interface CodexPicker {index:number;labels:string[];current:number;title?:string;session:boolean}
/**
 * Codex 0.170's `/model` (live, 2026-12-01, isolated CODEX_HOME): 「Select Model and Effort」 with 「› 2. GPT-6.2-Astra
 * Our most capable…」 rows, 「(current)」 on the running one, footer 「enter select · esc back」; Enter on a model opens
 * 「Select Reasoning Level for GPT-6.2-Astra」 (「› 1. Low (default)」, 「2. Medium」, 「3. High」, 「4. Extra high」,
 * 「5. More reasoning…」) with the footer 「enter default · s session · esc back」. Its Enter writes `model` and
 * `model_reasoning_effort` into config.toml (measured: both lines changed); `s` answers 「• Model changed to gpt-6.2-astra
 * low for this session only」 and leaves config.toml byte for byte (sha256 equal). Only `s` is ever pressed.
 */
function readCodexPicker(frame:EffortFrame,kind:'model'|'effort'):CodexPicker|null {
  const titleAt=frame.rows.findLastIndex(row=>kind==='model'?/^\s*Select Model and Effort\s*$/.test(row):/^\s*Select Reasoning Level for \S/.test(row));
  if(titleAt<0)return null;
  const footerAt=frame.rows.findIndex((row,index)=>index>titleAt&&index-titleAt<=24&&/^\s*enter\s+(?:select|default)\b.*\besc back\s*$/.test(row));
  if(footerAt<0)return null;
  const footer=frame.rows[footerAt]!;
  if(kind==='model'?!/^\s*enter select · esc back\s*$/.test(footer):!/^\s*enter default\b/.test(footer))return null;
  let index=-1,current=-1;
  const labels:string[]=[];
  for(const line of frame.rows.slice(titleAt+1,footerAt)){
    const row=/^\s*(›)?\s*\d+\.\s+(.+?)\s*$/.exec(line);
    if(!row)continue;
    const first=row[2]!.split(/\s{2,}/,1)[0]!;
    const label=first.replace(/(?:\s+\((?:current|default)\))+$/i,'').trim();
    if(!label)return null;
    if(/\(current\)/i.test(first)){if(current!==-1)return null;current=labels.length;}
    if(row[1]){if(index!==-1)return null;index=labels.length;}
    labels.push(label);
  }
  if(index<0||new Set(labels.map(name)).size!==labels.length)return null;
  const title=kind==='effort'?/^\s*Select Reasoning Level for (.+?)\s*$/.exec(frame.rows[titleAt]!)?.[1]:undefined;
  return {index,labels,current,title,session:kind==='effort'&&/(?:^|·)\s*s session\s*(?:·|$)/.test(footer.trim())};
}

/**
 * Whether a Codex `/model` list is on screen at all, even with its title above a short screen: either title, or the footer
 * 「enter select · esc back」 / 「enter default … esc back」, with no composer below it. Only for backing out — a highlighted
 * 「› N.」 row alone is not counted, since a question that is not ours looks the same (its Esc would answer it).
 */
function codexPickerOpen(frame:EffortFrame):boolean {
  return markedWithoutComposerBelow(frame.rows,row=>/^\s*Select Model and Effort\s*$/.test(row)||/^\s*Select Reasoning Level for \S/.test(row)
    ||/^\s*enter\s+(?:select|default)\b.*\besc back\s*$/.test(row));
}

/** The newest 「Model changed to …」 row, only when it says 「for this session only」. */
function codexSessionReceipt(rows:readonly string[]):{model:string;effort:string}|null {
  for(let index=rows.length-1;index>=0;index--){
    if(!/^\s*(?:•\s*)?Model changed to /i.test(rows[index]!))continue;
    const row=codexModelChangeReceipt(rows[index]!);
    return row?.sessionOnly&&row.effort?{model:row.model,effort:row.effort}:null;
  }
  return null;
}

/** `cacheReread`: Claude asked 「Switch model?」 (its cache for the old model is dropped) and the session-only switch was confirmed. */
/** `effortFromPicker`: Claude named no level after `s` (its slider did not move), so the level is its picker's own row. */
interface PairEvidence {model:string;effort:string;previousModel:string;previousEffort:string;cacheReread?:true;effortFromPicker?:true}
export async function configureWorkroomModel(
  c:EffortRuntimeControl, choice:WorkroomModelSelection, automatic?:{expectedModel:string},
):Promise<PairEvidence|'unsupported'|'unchanged'> {
  const agent=c.agent;
  // A generic agent CLI (src/genericAgentCli.ts) has no proven session-only model picker.
  if(isGenericAgentCliId(agent))return 'unsupported';
  if(agent==='codex'&&!c.codexDefaultKeys||agent==='claude'&&!c.claudeSessionPicker||agent==='agy'&&!c.agySettings)return 'unsupported';
  const sleep=c.sleep??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const deadline=Date.now()+(c.timeoutMs??14000);
  const check=()=>{if(!c.active())throw Error('워크룸 대화 또는 입력 권한이 바뀌었습니다.');};
  const write=async(data:string)=>{check();await c.write(data);check();};
  async function wait<T>(read:(f:EffortFrame)=>T|undefined|null|false):Promise<T>{
    for(let attempt=0;attempt<350&&Date.now()<deadline;attempt++){
      check();
      const f=await c.read();
      const value=f&&read(f);
      if(value)return value;
      await sleep(40);
    }
    throw Error('워크룸의 모델 또는 에포트 선택 결과를 확인하지 못했습니다.');
  }
  const empty=(f:EffortFrame)=>effortComposerEmpty(f,agent);
  // A Claude terminal restores its own stashed draft when a picker closes.
  const settledRows=(f:EffortFrame)=>empty(f)?f.rows:agent==='claude'&&!readPicker(f,agent)?c.claudeDraftBack?.(f):null;
  const command=async(text:string,entered?:()=>void)=>{
    await wait(f=>empty(f)&&workroomSettingsIdle(c,f));
    await write(text);
    const draft=await wait(f=>ownsDraft(f,text,agent)?f:null);
    // prompt_toolkit can repaint the command before completing the input event.
    if(agent==='hermes'&&!draft.alternate)await sleep(300);
    const frame=await c.read();
    if(!frame||!ownsDraft(frame,text,agent)||!workroomSettingsIdle(c,frame))throw Error('네이티브 명령을 입력하는 동안 작성칸이 변경되었습니다.');
    check();await c.write('\r');entered?.();check();
  };
  // Backing out of a picker is never gated like the change itself (src/workroomEffortRuntime.ts `escape`).
  const escape=async()=>{if(c.escape)await c.escape();else await c.write(ESC);};

  if(agent==='hermes'){
    if(!choice.provider||! /^[A-Za-z0-9][A-Za-z0-9._/-]+$/.test(choice.modelId)||/^(?:reset|default|custom)$/i.test(choice.modelId))return 'unsupported';
    // A trailing space closes the command name so prompt_toolkit won't suggest /statusbar.
    const statusCommand='/status ';
    await command(statusCommand);
    const before=await wait(f=>empty(f)&&hermesStatusFromScreen(f.rows));
    if(before.provider!==choice.provider||automatic&&before.model!==automatic.expectedModel)return 'unchanged';
    // Supply the observed provider and force session scope even if this profile persists plain picks.
    const modelChanges=!workroomModelMatches(before.model,choice);
    const atomic=modelChanges&&c.hermesSessionModelEffort===true;
    if(modelChanges){
      const reasoning=atomic?` --reasoning ${c.level}`:'';
      await command(`/model ${choice.modelId} --provider ${before.provider} --session${reasoning}`);
      await wait(f=>empty(f)&&f.rows.some(row=>{
        const switched=/^\s*(?:[✓•] )?model (?:→ |(?:switched|changed):\s+|switched to )`?([^`\s]+)`?\s*$/i.exec(row);
        return workroomModelMatches(switched?.[1],choice);
      }));
    }
    await command(statusCommand);
    const configured=await wait(f=>{
      const status=hermesStatusFromScreen(f.rows);
      return empty(f)&&status?.session===before.session&&status.provider===before.provider&&workroomModelMatches(status.model,choice)
        &&(!automatic||workroomModelMatches(cliInfoFromScreen(agent,f.rows).model,choice))?status:null;
    });
    if(atomic&&configured.effort!==c.level)throw Error('Hermes가 모델과 함께 요청한 에포트를 확인하지 못했습니다.');
    if(!atomic&&configured.effort!==c.level){
      const changed=await changeWorkroomEffort({...c,timeoutMs:Math.max(0,deadline-Date.now()),current:configured.effort});
      if(changed!=='applied')throw Error('Hermes가 요청한 에포트를 확인하지 못했습니다.');
    }
    if(atomic)return {model:configured.model,effort:configured.effort,previousModel:before.model,previousEffort:before.effort};
    await command(statusCommand);
    const after=await wait(f=>{
      const status=hermesStatusFromScreen(f.rows);
      return empty(f)&&status?.session===before.session&&status.provider===before.provider
        &&workroomModelMatches(status.model,choice)&&status.effort===c.level?status:null;
    });
    return {model:after.model,effort:after.effort,previousModel:before.model,previousEffort:before.effort};
  }

  if(agent==='codex'){
    const initial=await c.read();
    if(!initial||!empty(initial)||!c.idle())return 'unsupported';
    const before=cliInfoFromScreen(agent,initial.rows);
    const levelLabel=CODEX_LEVEL_LABELS[c.level];
    if(!before.model||!before.effort||!levelLabel)return 'unsupported';
    const expected=(model:string)=>({model,modelId:model});
    if(automatic&&!workroomModelMatches(before.model,expected(automatic.expectedModel)))return 'unchanged';
    let opened=false,committed=false,shown=false;
    // Esc goes back one level (reasoning → model list → composer); nothing is chosen on the way out.
    const close=async()=>{
      for(let attempt=0;attempt<3;attempt++){
        const f=await c.read();
        if(f&&empty(f))return;
        if(f&&!readCodexPicker(f,'model')&&!readCodexPicker(f,'effort'))break;
        await write(ESC);
        await sleep(150);
      }
      await wait(empty);
    };
    try{
      await command('/model',()=>{opened=true;});
      let list=await wait(f=>readCodexPicker(f,'model'));
      shown=true;
      const wanted=list.labels.findIndex(label=>workroomModelMatches(label,choice));
      if(wanted<0||list.current<0||!workroomModelMatches(list.labels[list.current],expected(before.model))){await close();return 'unchanged';}
      const labels=list.labels.join('\n');
      while(list.index!==wanted){
        const next=list.index+(wanted>list.index?1:-1);
        await write(wanted>list.index?DOWN:UP);
        list=await wait(f=>{const p=readCodexPicker(f,'model');return p?.index===next&&p.labels.join('\n')===labels?p:null;});
      }
      await write('\r');
      let levels=await wait(f=>readCodexPicker(f,'effort'));
      const want=levels.labels.findIndex(label=>label===levelLabel);
      // The reasoning list must be this model's and must offer the session-only key; otherwise go back out.
      if(!levels.session||!workroomModelMatches(levels.title,choice)||want<0){await close();return 'unchanged';}
      const levelRows=levels.labels.join('\n');
      while(levels.index!==want){
        const next=levels.index+(want>levels.index?1:-1);
        await write(want>levels.index?DOWN:UP);
        levels=await wait(f=>{const p=readCodexPicker(f,'effort');return p?.index===next&&p.labels.join('\n')===levelRows?p:null;});
      }
      const fresh=await c.read(),confirm=fresh&&readCodexPicker(fresh,'effort');
      if(!confirm||!confirm.session||confirm.index!==want||!workroomModelMatches(confirm.title,choice))throw Error('Codex의 모델·에포트 선택창이 바뀌었습니다.');
      // Never Enter here: Codex's Enter saves the pick as the default in config.toml. `s` is this session only.
      committed=true;
      await write('s');
      const chosen=await wait(f=>{
        if(!empty(f))return null;
        const receipt=codexSessionReceipt(f.rows),info=codexStatusFromScreen(f.rows);
        return receipt&&workroomModelMatches(receipt.model,choice)&&receipt.effort===c.level
          &&info&&workroomModelMatches(info.model,choice)&&info.effort===c.level?info:null;
      });
      return {model:chosen.model!,effort:c.level,previousModel:before.model,previousEffort:before.effort};
    }catch(error){
      // Whatever failed after `/model⏎`, the list it opened is closed like Claude's (journey ⑥): Esc only, not gated on
      // 「자동」, whether or not its title was read — Codex's Enter there saves the pick to config.toml. After `s` nothing is open.
      if(opened&&!committed){
        try{
          await backOutNativePicker({read:()=>c.read(),escape,sleep,open:f=>{const open=codexPickerOpen(f);if(open)shown=true;return open;},
            unseen:()=>!shown,back:empty,deadline:Date.now()+WORKROOM_EFFORT_BACKOUT_WAIT_MS});
        }catch{/* The original failure is reported. */}
      }
      throw error;
    }
  }

  const initial=await c.read();
  if(!initial||!empty(initial)||!c.idle())return 'unsupported';
  const before=cliInfoFromScreen(agent,initial.rows);
  // D1 (real run 2026-12-13): Claude 2.1.346's footer marker fades about ten seconds after a change and its receipts scroll
  // away, so a held instruction after a long turn found no level on screen, this returned 'unsupported' and the request went
  // on its old model. The level the caller last saw stands in for this gate only: the picker's own effort row is what proves
  // the level (and is read before anything is chosen).
  const beforeEffort=before.effort??(agent==='claude'?c.current:undefined);
  if(!beforeEffort)return 'unsupported';
  if(agent==='agy'&&(!before.model||!desktopModelProvider('com.google.antigravity',before.model)
    ||!desktopModelProvider('com.google.antigravity',choice.modelId,choice.provider)))return 'unsupported';
  if(agent==='agy'&&automatic&&before.model!==automatic.expectedModel)return 'unchanged';

  const settings=agent==='agy'?c.agySettings:undefined;
  const release=settings?reserveAgySettings(settings):undefined;
  if(settings&&!release)return 'unsupported';
  let committed=false;
  let confirmedCacheSwitch=false;
  let opened=false,shown=false;
  let baseline;
  try{
    baseline=settings?.snapshot();
    if(settings&&!baseline)return 'unsupported';
    await command('/model',()=>{opened=true;});
    let frame=await wait(f=>readPicker(f,agent));
    shown=true;
    const previousModel=frame.current??before.model;
    // The level the picker opened at: Claude's own proof of the level before the change (`beforeEffort` may be remembered).
    const openedEffort=agent==='claude'?frame.claudeEffort:undefined;
    const wanted=frame.labels.findIndex(label=>workroomModelMatches(label,choice));
    const baselineMatches=!automatic||(agent==='agy'
      ?frame.current===automatic.expectedModel
      :!!previousModel&&claudeModelFamily(previousModel)===claudeModelFamily(automatic.expectedModel));
    if(!previousModel||wanted<0||!baselineMatches||agent==='claude'&&!frame.sessionOnly){
      await write(ESC);
      await wait(settledRows);
      return 'unchanged';
    }
    const initialLabels=frame.labels.join('\n');
    while(frame.index!==wanted){
      const next=frame.index+(wanted>frame.index?1:-1);
      await write(wanted>frame.index?DOWN:UP);
      frame=await wait(f=>{const p=readPicker(f,agent);return p?.index===next&&p.labels.join('\n')===initialLabels?p:null;});
    }
    if(agent==='agy'){
      const effortIndex=frame.levels?.names.indexOf(c.level)??-1;
      if(effortIndex<0){await write(ESC);await wait(empty);return 'unchanged';}
      while(frame.levels!.index!==effortIndex){
        const direction=effortIndex>frame.levels!.index?1:-1;
        const next=frame.levels!.index+direction;
        await write(direction>0?RIGHT:LEFT);
        frame=await wait(f=>{const p=readPicker(f,agent);return p?.index===wanted&&p.levels?.index===next?p:null;});
      }
    }
    if(automatic&&agent==='claude'&&!frame.claudeEffort){
      await write(ESC);
      await wait(settledRows);
      return 'unchanged';
    }
    if(agent==='claude'&&frame.claudeEffort){
      while(frame.claudeEffort!==c.level){
        const from=LEVELS.indexOf(frame.claudeEffort!);
        const direction=LEVELS.indexOf(c.level)>from?1:-1;
        await write(direction>0?RIGHT:LEFT);
        // The slider clamps at the last supported option. A visible nonmoving level cancels.
        await sleep(100);
        const latest=await c.read();
        const next=latest&&readPicker(latest,agent);
        const picked=next?.claudeEffort;
        if(!next||next.index!==wanted||!picked||!next.sessionOnly
          ||(LEVELS.indexOf(picked)-from)*direction<=0||(LEVELS.indexOf(c.level)-LEVELS.indexOf(picked))*direction<0){
          if(next) {await write(ESC);await wait(settledRows);return 'unchanged';}
          throw Error('Claude의 모델·에포트 선택창을 확인하지 못했습니다.');
        }
        frame=next;
      }
    }
    if(settings&&settings.snapshot()?.text!==baseline?.text){
      await write(ESC);
      await wait(empty);
      return 'unchanged';
    }
    if(automatic){
      const fresh=await c.read(),confirm=fresh&&readPicker(fresh,agent);
      const effortMatches=confirm&&(agent==='agy'
        ?confirm.current===automatic.expectedModel&&confirm.levels?.names[confirm.levels?.index]===c.level
        :confirm.sessionOnly&&confirm.claudeEffort===c.level);
      if(!confirm||confirm.index!==wanted||confirm.labels.join('\n')!==initialLabels||!effortMatches)
        throw Error('워크룸의 모델·에포트 선택이 바뀌었습니다.');
      if(settings&&settings.snapshot()?.text!==baseline?.text)throw Error('Antigravity의 기본 설정이 변경되었습니다.');
    }
    // The level the picker shows as `s` is pressed, and whether it is still the level it opened at.
    const atCommit=agent==='claude'?(await c.read().then(f=>f&&readPicker(f,agent)))?.claudeEffort:undefined;
    const pickerUnmoved=!!atCommit&&atCommit===openedEffort?atCommit:undefined;
    // Claude's native Enter persists a default. Its visible session-only save uses s.
    committed=true;
    await write(agent==='claude'?'s':'\r');
    let effortFromPicker=false;
    const readChosen=(f:EffortFrame)=>{
      const rows=settledRows(f);
      if(!rows)return null;
      if(agent==='claude'){
        // D2 (real run 2026-12-13): 「Set model to Sonnet 5.5 for this session only」 with no level and no footer marker. The
        // receipt under the newest `/model` names the model; its level is what that answer names, else — only when the slider
        // never moved, which is when Claude leaves the level out — the level the picker showed. Nothing above that `/model`.
        const pair=claudeShownPair(rows);
        if(!pair||!workroomModelMatches(pair.model,choice))return null;
        const effort=pair.effort??pickerUnmoved;
        if(!effort)return null;
        effortFromPicker=!pair.effort;
        return {model:pair.model,effort};
      }
      const info=cliInfoFromScreen(agent,rows);
      return workroomModelMatches(info.model,choice)&&info.effort?info:null;
    };
    const picked=await wait(f=>{
      if(agent==='claude'&&claudeConfirmsModel(f,choice))return {confirm:true as const};
      const chosen=readChosen(f);
      return chosen?{confirm:false as const,chosen}:null;
    });
    let chosen;
    if(picked.confirm){
      // 「Yes」 only finishes the `s` (session-only) pick already made: its receipt still says 「for this session only」 and
      // ~/.claude/settings.json kept its sha256 (live, 2026-12-01, both directions). 「No」 or Esc would leave this
      // request on the old model while the person turned 「모델 자동」 on: the question comes back for every switch in a
      // conversation that has a cache, so refusing it would make the switch a no-op after the first turn. The cost it
      // warns of (the history re-read once on the new model) is said in the change notice.
      const current=await c.read();
      if(!current||!claudeConfirmsModel(current,choice))throw Error('Claude의 모델 전환 확인창이 변경되었습니다.');
      await write('\r');
      chosen=await wait(f=>{
        const rows=settledRows(f),info=rows&&readChosen(f);
        return info&&claudeSessionReceipt(rows,choice)?info:null;
      });
      confirmedCacheSwitch=true;
    }else chosen=picked.chosen;
    if(chosen.effort!==c.level){
      if(agent==='agy')throw Error('Antigravity의 모델 변형이 요청한 에포트와 다릅니다.');
      const changed=await changeWorkroomEffort({...c,timeoutMs:Math.max(0,deadline-Date.now()),current:chosen.effort});
      if(changed!=='applied')throw Error('Claude가 요청한 에포트를 확인하지 못했습니다.');
      effortFromPicker=false;
    }
    return {model:chosen.model!,effort:c.level,previousModel,previousEffort:openedEffort??beforeEffort,
      ...(confirmedCacheSwitch?{cacheReread:true as const}:{}),...(effortFromPicker?{effortFromPicker:true as const}:{})};
  }catch(error){
    // Whatever failed after `/model⏎`, the picker it opened is closed with Esc only — verified on screen, at most three
    // times, never Enter — whether or not its title was ever read. Claude after `s`: 2.1.333 may ask 「Switch model? … the
    // full history gets re-read」; left unconfirmed it stayed open over the person's terminal (2호, 2026-12-01). Its Esc is
    // 「No, go back」 to the picker, whose Esc keeps the model. agy after its Enter saved the pick: nothing is left open.
    if(opened&&(agent==='claude'||!committed)){
      try{
        // A picker not yet seen may still be drawing: the back-out keeps looking for it a moment before the composer counts.
        await backOutNativePicker({read:()=>c.read(),escape,sleep,open:f=>{const open=modelPickerOpen(f,agent);if(open)shown=true;return open;},
          unseen:()=>!shown,back:f=>!!settledRows(f),deadline:Date.now()+WORKROOM_EFFORT_BACKOUT_WAIT_MS});
      }catch{/* The original failure is reported; the screen is the person's again. */}
    }
    throw error;
  }finally{
    try{
      if(committed&&settings&&baseline)settings.restore(baseline,{
        model:choice.modelId, label:choice.model, effort:c.level,
      });
    }finally{release?.();}
  }
}
