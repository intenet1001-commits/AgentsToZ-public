import {COMPUTER_USE_SCOPE_REF} from './computerUseScopeProtocol';
import {handsLaunchApps,type Corner,type HandsTarget} from './liveHandsCommand';
import {withoutBidiMarks} from './screenText';

/**
 * What an MCP press (agentstoz_use_hands press) says when it does not press, and how it proves a press it did.
 * 2026-12-20, the same Calculator task from Claude Code, Codex and Hermes: every miss came back as one sentence,
 * 「창과 버튼을 하나로 확인하지 못했습니다」, whether Calculator was not running, its reading came back empty, the button
 * was named 「All Clear」 instead of 「Clear」, or the window had a sheet; and a press that put 7 on the display came back
 * success:false. Each miss now names itself (`reason`), and a delivered press is read back.
 */
type Row=Record<string,unknown>;
const row=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
const label=(v:unknown)=>typeof v==='string'?withoutBidiMarks(v).normalize('NFC').trim():'';

/** A press that found no button: `state` for the caller, `reason` the exact check, the notice to show. */
export interface HandsMiss {state:'not-running'|'unreadable'|'window'|'dialog'|'not-found'|'ambiguous'|'disabled'|'blocked';reason:string;notice:string;
  /** not-found: the buttons the window does have (up to 12, closest first). */candidates?:string[];
  /** window: the window names, to pass one as windowTitle. */windows?:string[];
  /** not-running: the step that opens it. */next?:{operation:'open';app:string}}

/** Names an app goes by, for `open {app}`: only those this file knows exactly. */
const APP_NAMES:Readonly<Record<string,string>>={
  'com.apple.calculator':'Calculator','com.apple.textedit':'TextEdit','com.apple.safari':'Safari','com.apple.finder':'Finder','com.apple.notes':'Notes',
  ...Object.fromEntries(Object.values(handsLaunchApps).map(app=>[app.bundleId.toLowerCase(),app.name])),
};
/**
 * One button that changes its name with the app's state. Calculator's clear key is 「All Clear」 (AC) while the display
 * holds a result or nothing, and 「Clear」 (C) once a number is being typed: the same key. A press of one name goes to the
 * other only when that is the single button of the group in the window.
 */
const SAME_BUTTON:Readonly<Record<string,readonly (readonly string[])[]>>={
  'com.apple.calculator':[['All Clear','Clear','AC','C','모두 지우기','지우기']],
};
export function handsLabelAlternatives(bundleId:string,wanted:string):string[]{
  const group=SAME_BUTTON[bundleId.toLowerCase()]?.find(names=>names.some(name=>name.toLowerCase()===label(wanted).toLowerCase()));
  return group?group.filter(name=>name.toLowerCase()!==label(wanted).toLowerCase()):[];
}

/** Why `resolveHandsButton` found nothing in this reading, checked in the order a person would look. */
export function handsButtonMiss(value:unknown,target:HandsTarget,corner?:Corner):HandsMiss{
  const app=APP_NAMES[target.bundleId.toLowerCase()];
  const say=(state:HandsMiss['state'],reason:string,text:string,extra:Partial<HandsMiss>={}):HandsMiss=>({state,reason,notice:'핸즈 · '+text,...extra});
  if(!row(value)||value.success!==true||!row(value.observation))return say('unreadable','observe-failed','앱 화면을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.');
  const obs=value.observation;
  if(obs.elementsRefused==='elements-app-unavailable')
    return say('not-running','app-not-running',`${app??target.bundleId} 앱이 실행 중이 아닙니다. 누르지 않았습니다. ${app?`먼저 open {app:"${app}"}으로 여세요.`:'먼저 open {app: 앱 이름}으로 여세요.'}`,
      app?{next:{operation:'open',app}}:{});
  if(typeof obs.elementsRefused==='string')return say('unreadable',String(obs.elementsRefused).slice(0,60),`앱 화면을 읽지 못했습니다(${String(obs.elementsRefused).slice(0,60)}). 누르지 않았습니다.`);
  if(!row(obs.application)||String(obs.application.bundleId).toLowerCase()!==target.bundleId.toLowerCase()||!Array.isArray(obs.elements))
    return say('unreadable','other-app','요청한 앱의 화면을 읽지 못했습니다. 누르지 않았습니다.');
  const elements=(obs.elements as unknown[]).filter(row);
  if(obs.truncated)return say('unreadable','truncated','앱 화면이 너무 커서 다 읽지 못했습니다. 누르지 않았습니다. look {app, find:"버튼 이름"}으로 찾아 act로 누르세요.');
  // Control read nothing at all: the app did not answer Accessibility in time (an app in the background can be asleep).
  if(!elements.length)return say('unreadable','app-silent','앱이 화면 정보를 주지 않았습니다(잠들어 있거나 바쁨). 누르지 않았습니다. 잠시 뒤 다시 시도하세요.');
  const windows=elements.filter(e=>e.role==='window'),names=windows.map(w=>label(w.name)).filter(Boolean).slice(0,5);
  if(!windows.length)return say('window','no-window','열린 창이 없습니다. 누르지 않았습니다.');
  if(elements.some(e=>e.dialog))return say('dialog','dialog-open','창에 대화상자가 떠 있어 누르지 않았습니다. look으로 대화상자를 읽고 act로 답하세요.');
  if(target.windowTitle&&!windows.some(w=>label(w.name)===label(target.windowTitle)))return say('window','window-title',`「${target.windowTitle}」 창이 없습니다. 누르지 않았습니다.`,{windows:names});
  // press works on an app with one window; with more, look {app} numbers every window's buttons and act presses one.
  if(windows.length>1)return say('window','several-windows',`창이 ${windows.length}개라 press로는 누르지 않았습니다. look {app}으로 읽고 act로 누르세요.`,{windows:names});
  const window=windows[0]!;
  if(window.minimized)return say('window','minimized','창이 최소화돼 있어 누르지 않았습니다.');
  const after=elements.slice(elements.indexOf(window)+1),buttons=after.filter(e=>e.role==='button');
  const named=buttons.filter(e=>label(e.name)===label(target.label));
  if(!named.length){
    const wanted=label(target.label).toLowerCase();
    const all=[...new Set(buttons.map(e=>label(e.name)).filter(Boolean))];
    const close=all.filter(name=>name.toLowerCase().includes(wanted)||wanted.includes(name.toLowerCase()));
    const candidates=[...close,...all.filter(name=>!close.includes(name))].slice(0,12);
    return say('not-found','no-such-button',`「${target.label}」 버튼이 이 창에 없습니다. 누르지 않았습니다.${close.length?` 비슷한 이름: ${close.slice(0,3).map(n=>`「${n}」`).join(', ')}.`:''}`,{candidates});
  }
  if(named.length>1)return say('ambiguous','several-buttons',`「${target.label}」 버튼이 ${named.length}개입니다. 누르지 않았습니다. look {app}으로 읽고 act로 하나를 누르세요.`);
  if(target.position)return corner
    ?say('not-found','position-not-found',`「${target.position}」 글 바로 뒤의 「${target.label}」 버튼을 찾지 못했습니다. 누르지 않았습니다.`)
    :say('ambiguous','position','위치를 알아듣지 못했습니다. 「오른쪽 위」처럼 넣으세요.');
  const one=named[0]!;
  if(one.disabled)return say('disabled','button-disabled',`「${target.label}」 버튼이 지금 비활성입니다. 누르지 않았습니다.`);
  if(one.secure||typeof one.ref!=='string'||!COMPUTER_USE_SCOPE_REF.test(one.ref))return say('blocked','button-unusable',`「${target.label}」 버튼은 누를 수 없는 항목입니다.`);
  return say('ambiguous','unresolved','창과 버튼을 하나로 확인하지 못했습니다. 누르지 않았습니다.');
}

/** Lines of a reading that a press can change, without refs (a new reading numbers them again). */
function stateLines(value:unknown):string[]|undefined{
  if(!row(value)||value.success!==true||!row(value.observation)||!Array.isArray(value.observation.elements))return undefined;
  const elements=(value.observation.elements as unknown[]).filter(row);
  if(!elements.length)return undefined;
  return elements.map(e=>JSON.stringify([e.role,label(e.name),label(e.value),e.selected??null,e.checked??null,e.expanded??null,e.disabled??null,e.focused??null,e.minimized??null,e.dialog??null]));
}
const shown=(line:string)=>{
  const [role,name,value]=JSON.parse(line) as [string,string,string];
  return `${role}${name?` "${name.slice(0,60)}"`:''}${value?` = "${value.slice(0,80)}"`:''}`;
};
/** What is new in `after` that `before` did not have (each line counted), up to six. */
export function handsReadingChanges(before:unknown,after:unknown):string[]|undefined{
  const a=stateLines(before),b=stateLines(after);
  if(!a||!b)return undefined;
  const left=new Map<string,number>();
  for(const line of a)left.set(line,(left.get(line)??0)+1);
  const fresh:string[]=[];
  for(const line of b){const n=left.get(line)??0;if(n>0)left.set(line,n-1);else fresh.push(line);}
  const gone=[...left.values()].some(n=>n>0);
  if(!fresh.length&&!gone)return [];
  return fresh.length?fresh.slice(0,6).map(shown):['(사라진 항목이 있습니다)'];
}
/** After a delivered press: read the app again a few times over about a second until something it shows changed. */
export async function handsReadBack(observe:()=>Promise<unknown>,before:unknown,still:()=>boolean,
  pause:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))):Promise<{changed:true;changes:string[]}|{changed:false;read:boolean}>{
  let read=false;
  for(const ms of handsPressTiming.readBackMs){
    await pause(ms);
    if(!still())break;
    const after=await observe().catch(()=>undefined),changes=handsReadingChanges(before,after);
    if(!changes)continue;
    read=true;
    if(changes.length)return {changed:true,changes};
  }
  return {changed:false,read};
}
/**
 * The pauses before each read-back of a delivered press (about 1.2 s in all), and before each fresh reading of an app that
 * answered empty or cut short (a sleeping app answers once woken). Tests shorten them.
 */
export const handsPressTiming:{readBackMs:readonly number[];rereadMs:readonly number[]}={readBackMs:[150,350,700],rereadMs:[300,700,1200]};
/** Misses a fresh reading can change. A wrong name or a dialog stays what it is. */
export const handsMissMayPass=(miss:HandsMiss,source:'voice'|'mcp')=>
  miss.reason==='app-silent'||miss.reason==='no-window'||miss.reason==='observe-failed'||source==='mcp'&&miss.reason==='no-such-button';
