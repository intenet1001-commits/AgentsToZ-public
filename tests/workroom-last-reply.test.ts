import {describe,expect,test} from 'bun:test';
import {Terminal} from '@xterm/headless';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {extractWorkroomLastReply,workroomLastReplySupported} from '../src/workroomLastReply';
import {reflowWorkroomReadable,workroomReadableRows,type WorkroomReadableRow} from '../src/workroomReadableReflow';
import {parseWorkroomAnswerChoices} from '../src/workroomAnswerChoices';
import {readWorkroomReadableScopeChoice,rememberWorkroomReadableScope,workroomReadableScope,WORKROOM_READABLE_SCOPE_KEY} from '../src/workroomPhoneViewPrefs';

type Screen={t:number;alternate:boolean;awaitsAnswer:boolean;rows:string[]|Record<string,string>};
type Fixture={terminal:{cols:number;rows:number};screens:Screen[]};
const fixture=(name:string)=>JSON.parse(readFileSync(join(import.meta.dir,'fixtures/workroom-activity',name+'.json'),'utf8')) as Fixture;
/** Every full screen of a fixture, in order (the fixtures store changed rows only). */
function screens(name:string){
 const data=fixture(name);let rows=Array.from({length:data.terminal.rows},()=>'');
 return data.screens.map(screen=>{if(Array.isArray(screen.rows))rows=[...screen.rows];else{rows=[...rows];for(const [key,value] of Object.entries(screen.rows))rows[Number(key)]=value;}return {rows,screen};});
}
const screenAt=(name:string,pick:(screen:Screen,rows:string[])=>boolean)=>{const hit=screens(name).find(({rows,screen})=>pick(screen,rows));if(!hit)throw new Error('no matching screen in '+name);return hit;};
const plain=(rows:string[]):WorkroomReadableRow[]=>rows.map(text=>({text,wrapped:false}));
const words=(text:string)=>text.split(/\s+/u).filter(Boolean);

describe('phone 「마지막 답만」 reply-block extraction (mission 7)',()=>{
 test('Claude Code: the last ⏺ block, without the earlier stream, the spinner line or the input box (claude-stream)',()=>{
  const {rows}=screenAt('claude-stream',(_s,r)=>r.some(row=>row.includes('Follow-up 10')));
  const result=extractWorkroomLastReply(plain(rows),'claude');
  if(result.status!=='found')throw new Error(result.status);
  expect(result.reflow.text.startsWith('⏺ Follow-up 1: the tool result was read.')).toBe(true);
  expect(result.reflow.text).toContain('Follow-up 10: the tool result was read.');
  for(const gone of ['Line 40','Read 1 file','Churned','manual mode','❯'])expect(result.reflow.text).not.toContain(gone);
 });

 test('Codex: the last • block, not the explored tool block, the Worked-for line or the footer (codex-stream)',()=>{
  const all=screens('codex-stream');const {rows}=all.at(-1)!;
  const result=extractWorkroomLastReply(plain(rows),'codex');
  if(result.status!=='found')throw new Error(result.status);
  expect(result.reflow.text.startsWith('• Follow-up 1: the tool result was read.')).toBe(true);
  expect(result.reflow.text).toContain('Follow-up 10');
  for(const gone of ['Explored','Worked for','Ask Codex','Context 100% left','CALIB_STREAM'])expect(result.reflow.text).not.toContain(gone);
 });

 test('a streaming Codex answer is shown up to its last row, prompt echo excluded',()=>{
  const {rows}=screenAt('codex-stream',(_s,r)=>r.some(row=>row.startsWith('  Line 12: str')));
  const result=extractWorkroomLastReply(plain(rows),'codex');
  if(result.status!=='found')throw new Error(result.status);
  expect(result.reflow.text.startsWith('• Line 1:')).toBe(true);
  expect(result.reflow.text.endsWith('Line 12: str')).toBe(true);
  expect(result.reflow.text).not.toContain('CALIB_STREAM');
 });

 test('a waiting approval question stays in the block, every option in order (claude-approval, codex-approval)',()=>{
  for(const [name,agent,options] of [['claude-approval','claude',['Do you want to proceed?','1. Yes','2. Yes, and always allow','3. No','Esc to cancel']],
   ['codex-approval','codex',['Would you like to run the following command?','1. Yes, proceed','2. Yes, and don\'t ask again','3. No, and tell Codex','Press enter to confirm']]] as const){
   const {rows}=screenAt(name,screen=>screen.awaitsAnswer);
   const result=extractWorkroomLastReply(plain(rows),agent);
   if(result.status!=='found')throw new Error(name+' '+result.status);
   const order=options.map(text=>result.reflow.text.indexOf(text));
   for(const index of order)expect(index).toBeGreaterThanOrEqual(0);
   expect([...order].sort((a,b)=>a-b)).toEqual(order);
   expect(result.reflow.text).not.toContain('CALIB_APPROVE');
  }
 });

 test('wherever the whole screen has a question the answer card can read, the cut block has the same question',()=>{
  let questions=0;
  for(const [name,agent] of [['claude-approval','claude'],['codex-approval','codex'],['claude-stream','claude'],['codex-stream','codex']] as const){
   for(const {rows} of screens(name)){
    const whole=parseWorkroomAnswerChoices(reflowWorkroomReadable(plain(rows)).text);
    if(!whole)continue;
    const result=extractWorkroomLastReply(plain(rows),agent);
    if(result.status!=='found')continue;
    questions++;
    expect(parseWorkroomAnswerChoices(result.reflow.text)).toEqual(whole);
   }
  }
  expect(questions).toBeGreaterThan(0);
 });

 test('never invents text: every word shown is a word of the screen rows, in the same order, for every fixture frame',()=>{
  for(const [name,agent] of [['claude-stream','claude'],['claude-approval','claude'],['claude-startup','claude'],['claude-silent','claude'],
   ['codex-stream','codex'],['codex-approval','codex'],['codex-startup','codex'],['codex-silent','codex']] as const){
   for(const {rows} of screens(name)){
    const result=extractWorkroomLastReply(plain(rows),agent);
    if(result.status!=='found')continue;
    const source=words(rows.join('\n'));const shown=words(result.reflow.text);
    // Shown words are a contiguous run of the screen's words (frames removed by the reflow are the only gaps).
    let at=source.indexOf(shown[0]!);expect(at).toBeGreaterThanOrEqual(0);
    for(const word of shown){while(at<source.length&&source[at]!==word)at++;expect(at).toBeLessThan(source.length);at++;}
   }
  }
 });

 test('a request without a reply yet is none — the previous answer is not passed off as the latest',()=>{
  const screen=['⏺ The earlier answer.','','❯ a new question','','✻ Thinking… (3s · esc to interrupt)','','─'.repeat(40),'❯ ','─'.repeat(40),'  ? for shortcuts'];
  expect(extractWorkroomLastReply(plain(screen),'claude')).toEqual({status:'none',reason:'waiting'});
  const codex=['• The earlier answer.','','› a new question','','• Working (3s • esc to interrupt)','','› Ask Codex to do anything','','  Context 99% left'];
  expect(extractWorkroomLastReply(plain(codex),'codex')).toEqual({status:'none',reason:'waiting'});
 });

 test('a request that begins with a numbered list is still the request, not a question\'s selection row',()=>{
  const rule='─'.repeat(40);
  const claude=['⏺ The earlier answer about X.','','❯ 1. fix the login bug','  2. add tests','','✻ Thinking… (3s · esc to interrupt)',rule,'❯ ',rule,'  ? for shortcuts'];
  expect(extractWorkroomLastReply(plain(claude),'claude')).toEqual({status:'none',reason:'waiting'});
  const codex=['• The earlier answer.','','› 1. fix the login bug','  2. add tests','','• Working (3s • esc to interrupt)','','› Ask Codex to do anything','','  Context 99% left'];
  expect(extractWorkroomLastReply(plain(codex),'codex')).toEqual({status:'none',reason:'waiting'});
 });

 test('Codex: the spinner is told by its timer — an answer that begins with 「Working」 is kept, another header is still a spinner',()=>{
  const answer=['› is the tree clean?','','• Ran git status','  └ nothing to commit','','─ Worked for 4s ─────────','','• Working tree is clean; all 12 tests pass.','','› Ask Codex to do anything','','  Context 99% left'];
  const result=extractWorkroomLastReply(plain(answer),'codex');
  if(result.status!=='found')throw new Error(result.status);
  expect(result.reflow.text).toBe('• Working tree is clean; all 12 tests pass.');
  const exploring=['• The earlier answer.','','› a new question','','• Exploring the repo (12s • esc to interrupt)','','› Ask Codex to do anything','','  Context 99% left'];
  expect(extractWorkroomLastReply(plain(exploring),'codex')).toEqual({status:'none',reason:'waiting'});
  const long=['• The earlier answer.','','› a new question','','• Working (1m 05s • esc to interrupt)','','› Ask Codex to do anything','','  Context 99% left'];
  expect(extractWorkroomLastReply(plain(long),'codex')).toEqual({status:'none',reason:'waiting'});
 });

 test('a reply whose start scrolled off (no marker on screen) is none; other CLIs are unsupported',()=>{
  const rows=['  continuing an earlier long reply','  with more text','','─'.repeat(40),'❯ ','─'.repeat(40)];
  expect(extractWorkroomLastReply(plain(rows),'claude')).toEqual({status:'none',reason:'not-found'});
  for(const agent of ['hermes','agy',undefined] as const){
   expect(extractWorkroomLastReply(plain(['⏺ looks like Claude','• looks like Codex']),agent)).toEqual({status:'unsupported'});
   expect(workroomLastReplySupported(agent)).toBe(false);
  }
  expect(workroomLastReplySupported('claude')).toBe(true);
  expect(workroomLastReplySupported('codex')).toBe(true);
 });

 test('a menu drawn at column 0 under a rule (「❯ 1. …」) is a question, not the input box: it stays in the block',()=>{
  const rule='─'.repeat(40);
  const result=extractWorkroomLastReply(plain(['⏺ Pick a model.','',rule,' Select model','❯ 1. Opus','  2. Sonnet','',' Enter to confirm']),'claude');
  if(result.status!=='found')throw new Error(result.status);
  for(const want of ['Select model','1. Opus','2. Sonnet','Enter to confirm'])expect(result.reflow.text).toContain(want);
 });

 test('a soft-wrapped reply row is not mistaken for a new column-0 row; code in a reply stays a code block',async()=>{
  const terminal=new Terminal({cols:30,rows:14,scrollback:0,allowProposedApi:true});
  const long='⏺ 첫 줄이 화면 폭보다 길어서 터미널이 접은 답장입니다 끝까지 한 줄입니다';
  await new Promise<void>(resolve=>terminal.write('⏺ old reply\r\n\r\n'+long+'\r\n\r\n      const x = compute();\r\n  마지막 문장\r\n\r\n'+'─'.repeat(30)+'\r\n❯ \r\n'+'─'.repeat(30),resolve));
  const buffer=terminal.buffer.active;
  const result=extractWorkroomLastReply(workroomReadableRows(buffer,buffer.baseY,terminal.rows),'claude');
  if(result.status!=='found')throw new Error(result.status);
  expect(result.reflow.blocks[0]).toEqual({kind:'prose',text:long});
  expect(result.reflow.blocks.find(block=>block.kind==='code')?.text).toContain('const x = compute();');
  expect(result.reflow.text).toContain('마지막 문장');
  expect(result.reflow.text).not.toContain('old reply');
 });
});

describe('phone reading scope preference',()=>{
 const memory=()=>{const map=new Map<string,string>();return {getItem:(key:string)=>map.get(key)??null,setItem:(key:string,value:string)=>void map.set(key,value),map};};
 test('no explicit choice: last reply for Claude Code and Codex, the whole view for anything else',()=>{
  expect(workroomReadableScope(null,'claude')).toBe('last');
  expect(workroomReadableScope(null,'codex')).toBe('last');
  expect(workroomReadableScope(null,'hermes')).toBe('all');
  expect(workroomReadableScope(null,undefined)).toBe('all');
 });
 test('an explicit choice is kept on this device and wins over the default; broken storage is no choice',()=>{
  const storage=memory();
  expect(readWorkroomReadableScopeChoice(storage)).toBeNull();
  rememberWorkroomReadableScope(storage,'all');
  expect(storage.map.get(WORKROOM_READABLE_SCOPE_KEY)).toBe('all');
  expect(workroomReadableScope(readWorkroomReadableScopeChoice(storage),'claude')).toBe('all');
  rememberWorkroomReadableScope(storage,'last');
  expect(workroomReadableScope(readWorkroomReadableScopeChoice(storage),'hermes')).toBe('last');
  storage.map.set(WORKROOM_READABLE_SCOPE_KEY,'junk');
  expect(readWorkroomReadableScopeChoice(storage)).toBeNull();
  const throwing={getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');}};
  expect(readWorkroomReadableScopeChoice(throwing)).toBeNull();
  expect(()=>rememberWorkroomReadableScope(throwing,'all')).not.toThrow();
 });
});
