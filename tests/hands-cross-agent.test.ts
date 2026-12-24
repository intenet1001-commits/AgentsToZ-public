import {expect,test} from 'bun:test';
import {LiveHands,type HandsControl} from '../src/liveHands';
import {handsButtonMiss,handsLabelAlternatives,handsReadingChanges} from '../src/handsPressReading';
import {handsMcpResult} from '../src/computerUseMcp';
import {computerUseScopeMcpCall,COMPUTER_USE_SCOPE_MCP_TOOL} from '../src/computerUseScopeMcp';
import {screenLine,withoutBidiMarks} from '../src/screenText';
import {HANDS_TOOL} from '../src/liveHandsCommand';

// 2026-12-20: the same Calculator task (clear, 4, 2, read the display) from Claude Code, Codex and Hermes over MCP gave
// three different results. Each finding (H1–H6 in docs/claude/computer-use.md) keeps its case here.
const bundleId='com.apple.calculator',requestId='xagent_press_0001';
type Line=Record<string,unknown>;
const calculator=(display:string,clear='All Clear',extra:Line[]=[]):Line[]=>[{role:'window',name:'Calculator',ref:'e1'},{role:'text',value:display},
  {role:'button',name:'Delete',ref:'e2'},{role:'button',name:clear,ref:'e3'},...['7','8','9','4','5','6','1','2','3','0'].map((name,i)=>({role:'button',name,ref:`e${i+4}`})),...extra];
const reading=(elements:Line[]|undefined,more:Record<string,unknown>={})=>({success:true,observationId:'obs_'+Math.random().toString(36).slice(2),
  observation:{application:{bundleId,id:'app_calc'},...(elements?{elements}:{}),...more}});
const yes=()=>true;
/** A Calculator whose readings come from `screens` in turn (the last one repeats); a press runs `onPress`. */
function calc(screens:unknown[],receipt='dispatched-unverified',onPress?:(ref:string)=>void){
  const log:string[]=[];let n=0;
  const control:HandsControl={observe:async()=>{log.push('observe');return screens[Math.min(n++,screens.length-1)];},
    press:async(_o,ref,id)=>{log.push('press '+ref);onPress?.(ref);return {success:true,receipt:{state:receipt,requestId:id,...(receipt==='refused'?{reason:'guard-refused',guardReason:'protected-foreground'}:{})}};},
    release:()=>log.push('release')};
  return {log,control,press:(label:string,source:'mcp'|'voice'='mcp',hands=new LiveHands())=>hands.press('owner',source,{bundleId,label,mode:'auto'},requestId,async()=>control,yes)};
}

test('H1: a press on an app that is not running says so and offers the step that opens it',async()=>{
  const c=calc([reading(undefined,{elementsRefused:'elements-app-unavailable'})]);
  const result=await c.press('4');
  expect(result).toMatchObject({success:false,state:'app',reason:'app-not-running',next:{operation:'open',app:'Calculator'}});
  expect(result.notice).toContain('실행 중이 아닙니다');
  expect(c.log.filter(l=>l.startsWith('press'))).toEqual([]);
});

test('H2: a delivered press that changed the display is verified, with what changed',async()=>{
  let display='0';
  const c=calc([],'dispatched-unverified',ref=>{if(ref==='e7')display='4';});
  c.control.observe=async()=>{c.log.push('observe');return reading(calculator('\u200e'+display));};
  const result=await c.press('4');
  expect(result).toMatchObject({success:true,state:'verified',delivered:true,verified:true,requestId});
  expect(result.changes).toEqual(['text = "4"']);
  expect(c.log).toContain('press e7');
});

test('H2: a delivered press that showed nothing is a result, not a failure, for an agent; a spoken run of keys still stops',async()=>{
  const c=calc([reading(calculator('0'))]);
  const agent=await c.press('4');
  expect(agent).toMatchObject({success:true,state:'dispatched-unverified',delivered:true,verified:false});
  expect(agent.observe).toContain('observe');
  // Read back over about a second, never pressed again.
  expect(c.log.filter(l=>l.startsWith('press'))).toEqual(['press e7']);
  expect(c.log.filter(l=>l==='observe').length).toBeGreaterThan(1);
  const spoken=await calc([reading(calculator('0'))]).press('4','voice');
  expect(spoken).toMatchObject({success:false,state:'dispatched-unverified',delivered:true,verified:false});
});

test('H2: every Hands answer is an MCP result, never a tool error; only a malformed answer is',()=>{
  for(const answer of [{success:false,state:'refused',notice:'핸즈 · x'},{success:true,state:'dispatched-unverified',verified:false,notice:'핸즈 · x'},
    {success:false,state:'not-done',message:'그 번호는 지난 화면의 것입니다.'}])
    expect(handsMcpResult(answer).isError).toBe(false);
  expect(handsMcpResult({success:false}).isError).toBe(true);
  expect(HANDS_TOOL.description).toContain('never a tool error');
});

test('H3: invisible direction marks are not text: an AI reads 10, find matches it, the exact text stays under raw',()=>{
  expect(withoutBidiMarks('\u200e1\u200e0')).toBe('10');
  expect(withoutBidiMarks('\u202a7\u202c+\u2066\u200f3\u2069')).toBe('7+3');
  expect(screenLine<Line>({role:'text',value:'\u200e1\u200e0'})).toEqual({role:'text',value:'10',raw:{value:'\u200e1\u200e0'}});
  expect(screenLine({role:'button',name:'7',ref:'e4'})).toEqual({role:'button',name:'7',ref:'e4'});
  // A changed display reads as it shows.
  expect(handsReadingChanges(reading(calculator('\u200e0')),reading(calculator('\u200e1\u200e0')))).toEqual(['text = "10"']);
});

test('H4: an agent press reads past a transient protected-foreground once, like a spoken one',async()=>{
  let refused=1;const c=calc([reading(calculator('0'))],'confirmed');
  const press=c.control.press;
  c.control.press=async(o,ref,id)=>refused-->0?(c.log.push('refused '+ref),{success:true,receipt:{state:'refused',requestId:id,reason:'guard-refused',guardReason:'protected-foreground'}}):press(o,ref,id);
  expect(await c.press('4')).toMatchObject({success:true,state:'confirmed',verified:true});
  expect(c.log.filter(l=>/^(refused|press)/.test(l))).toEqual(['refused e7','press e7']);
});

test('H4: a refusal names its check',async()=>{
  const c=calc([reading(calculator('0'))],'refused');
  expect(await c.press('4')).toMatchObject({success:false,state:'refused',reason:'protected-foreground'});
});

test('H5: an empty or cut-short reading of a sleeping app is read again before a button is called missing',async()=>{
  const c=calc([reading([]),reading(calculator('0').slice(0,4)),reading(calculator('0'))],'confirmed');
  expect(await c.press('4')).toMatchObject({success:true,state:'confirmed'});
  expect(c.log.slice(0,3)).toEqual(['observe','observe','observe']);
  // Still empty after the re-reads: said as it is, not as 「ambiguous」.
  const silent=await calc([reading([])]).press('4');
  expect(silent).toMatchObject({success:false,state:'unreadable',reason:'app-silent'});
});

test('H5: Calculator\'s clear key is pressed under the name it has now, and a missing name lists what is there',async()=>{
  expect(handsLabelAlternatives(bundleId,'Clear')).toContain('All Clear');
  expect(handsLabelAlternatives('com.example.app','Clear')).toEqual([]);
  const c=calc([reading(calculator('0','All Clear'))],'confirmed');
  expect(await c.press('Clear')).toMatchObject({success:true,pressed:'All Clear'});
  expect(c.log).toContain('press e3');
  const miss=handsButtonMiss(reading(calculator('0')),{bundleId,label:'Sqrt',mode:'auto'});
  expect(miss).toMatchObject({state:'not-found',reason:'no-such-button'});
  expect(miss.candidates).toContain('All Clear');
  expect(handsButtonMiss(reading([...calculator('0'),{role:'window',name:'Other'}]),{bundleId,label:'4',mode:'auto'})).toMatchObject({state:'window',reason:'several-windows',windows:['Calculator','Other']});
  expect(handsButtonMiss(reading(calculator('0',undefined,[{role:'button',name:'OK',dialog:true,ref:'e40'}])),{bundleId,label:'4',mode:'auto'})).toMatchObject({state:'dialog'});
});

test('H6: request-access and release take grant, epoch and requestId and ignore them; anything else is still refused',()=>{
  const grant='a'.repeat(64);
  for(const operation of ['request-access','release'])
    expect(computerUseScopeMcpCall({operation,grant,epoch:3,requestId:'release_0001'})).toEqual({target:'local',request:{operation:'scope-'+operation}});
  expect(()=>computerUseScopeMcpCall({operation:'release',scope:'desktop'})).toThrow('다른 항목을 넣지 않습니다');
  expect(()=>computerUseScopeMcpCall({operation:'status',grant})).toThrow();
  expect(COMPUTER_USE_SCOPE_MCP_TOOL.description).toContain('request-access/release ignore grant, epoch, requestId');
  expect(COMPUTER_USE_SCOPE_MCP_TOOL.description.length).toBeLessThanOrEqual(2000);
});
