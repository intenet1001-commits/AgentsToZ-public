import {describe,expect,test} from 'bun:test';
import {Terminal} from '@xterm/headless';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {reflowWorkroomReadable,workroomReadableRows,type WorkroomReadableRow} from '../src/workroomReadableReflow';

type Fixture={terminal:{cols:number;rows:number};screens:{t:number;alternate:boolean;awaitsAnswer:boolean;rows:string[]|Record<string,string>}[]};
const fixture=(name:string)=>JSON.parse(readFileSync(join(import.meta.dir,'fixtures/workroom-activity',name+'.json'),'utf8')) as Fixture;
/** The full screen at the first frame `pick` accepts (the fixtures store changed rows only). */
function screenAt(name:string,pick:(screen:Fixture['screens'][number],rows:string[])=>boolean){
 const data=fixture(name);let rows=Array.from({length:data.terminal.rows},()=>'');
 for(const screen of data.screens){
  if(Array.isArray(screen.rows))rows=[...screen.rows];else for(const [key,value] of Object.entries(screen.rows))rows[Number(key)]=value;
  if(pick(screen,rows))return {rows:[...rows],screen};
 }
 throw new Error('no matching screen in '+name);
}
const plain=(rows:string[]):WorkroomReadableRow[]=>rows.map(text=>({text,wrapped:false}));
const write=(terminal:Terminal,text:string)=>new Promise<void>(resolve=>terminal.write(text,resolve));
const parsed=(terminal:Terminal):WorkroomReadableRow[]=>{const buffer=terminal.buffer.active;return Array.from({length:terminal.rows},(_,index)=>{const line=buffer.getLine(buffer.baseY+index);return {text:line?.translateToString(false)??'',wrapped:!!line?.isWrapped};});};

describe('phone 읽기 보기 light reflow (T10)',()=>{
 test('Claude Code’s prompt rules no longer turn the whole screen into a sideways grid (claude-stream fixture)',()=>{
  const {rows,screen}=screenAt('claude-stream',(_s,r)=>r.some(row=>row.includes('Follow-up 10')));
  expect(screen.alternate).toBe(true);
  const result=reflowWorkroomReadable(plain(rows));
  expect(result.layout).toBe('flow');
  expect(result.text).not.toMatch(/[─━╌]{3}/u);
  expect(result.text).toContain('Follow-up 10: the tool result was read.');
  expect(result.text).toContain('❯');
  expect(result.text).toContain('manual mode on');
  expect(result.text).not.toMatch(/\n\n\n/u);
 });

 test('the approval question keeps every option in order, without its dashed frames (claude-approval fixture)',()=>{
  const {rows}=screenAt('claude-approval',screen=>screen.awaitsAnswer);
  const result=reflowWorkroomReadable(plain(rows));
  expect(result.layout).toBe('flow');
  expect(result.text).not.toMatch(/╌{3}/u);
  const order=['Do you want to proceed?','1. Yes','2. Yes, and always allow','3. No','Esc to cancel'].map(text=>result.text.indexOf(text));
  for(const index of order)expect(index).toBeGreaterThanOrEqual(0);
  expect([...order].sort((a,b)=>a-b)).toEqual(order);
 });

 test('a soft-wrapped Hangul paragraph is one line again; code and diff rows are kept as they were',async()=>{
  const terminal=new Terminal({cols:30,rows:12,scrollback:0,allowProposedApi:true});
  const paragraph='한글 설명이 길게 이어지는 문단입니다 화면 끝에서 접혀도 하나의 줄로 읽혀야 합니다';
  await write(terminal,paragraph+'\r\n    const value = compute(alpha, beta, gamma, delta);\r\n  12 + added line\r\n');
  const rows=parsed(terminal);
  expect(rows.filter(row=>row.wrapped).length).toBeGreaterThan(1);
  const result=reflowWorkroomReadable(rows);
  expect(result.layout).toBe('flow');
  expect(result.blocks[0]).toEqual({kind:'prose',text:paragraph});
  const code=result.blocks.find(block=>block.kind==='code');
  expect(code?.text).toContain('    const value = compute(alpha, beta, gamma, delta);');
  expect(code?.text).toContain('  12 + added line');
 });

 test('frames around text come off; a frame title stays; blank runs collapse',()=>{
  const result=reflowWorkroomReadable(plain(['╭─── Claude Code ───╮','│ Welcome back      │','│                   │','╰───────────────────╯','','','done']));
  expect(result.text).toBe('Claude Code\nWelcome back\n\ndone');
 });

 test('column structure keeps the original grid (│ columns, a table with wide gaps, a dense grid)',()=>{
  const table=['NAME      STATUS    AGE','web       Running   3d','db        Running   9d'];
  expect(reflowWorkroomReadable(plain(table))).toEqual({layout:'grid',text:table.join('\n'),blocks:[{kind:'code',text:table.join('\n')}]});
  const boxed=['┌────┬────┐','│ a  │ b  │','│ c  │ d  │','└────┴────┘'];
  expect(reflowWorkroomReadable(plain(boxed)).layout).toBe('grid');
  // The earlier contract (workroom-remote-tui.e2e.mjs): a Hermes-style header box and a two-column menu keep every row.
  const hermes=['╭'+'─'.repeat(40)+'╮','│ Session: synthetic        21 tools · 4 MCP │','│ /help for commands                       │','╰'+'─'.repeat(40)+'╯'];
  expect(reflowWorkroomReadable(plain(hermes)).text).toBe(hermes.join('\n'));
  expect(reflowWorkroomReadable(plain(['ALTERNATE_MENU','','1. Inspect'+' '.repeat(40)+'2. Continue'])).layout).toBe('grid');
  // Logo art gaps are not a table (Claude's and Codex's banners).
  const {rows}=screenAt('codex-stream',(_s,r)=>r.some(row=>row.includes('⣿')));
  expect(reflowWorkroomReadable(plain(rows)).layout).toBe('flow');
 });

 // Review fixes (2026-11-30).
 test('a wide character that wrapped at an odd width leaves no space in the joined line; a printed space stays',async()=>{
  const text='가나다라마바사아자차카타파하'.repeat(3);
  for(const cols of [31,33,29]){
   const terminal=new Terminal({cols,rows:8,scrollback:0,allowProposedApi:true});
   await write(terminal,text+'\r\n');
   const buffer=terminal.buffer.active;
   const result=reflowWorkroomReadable(workroomReadableRows(buffer,buffer.baseY,terminal.rows));
   expect(result.blocks[0]).toEqual({kind:'prose',text});
  }
  // The old reading (translateToString per row) is what put the spaces in.
  const odd=new Terminal({cols:31,rows:8,scrollback:0,allowProposedApi:true});
  await write(odd,text+'\r\n');
  expect(reflowWorkroomReadable(parsed(odd)).blocks[0]?.text).toContain('하가 나');
  // ASCII at the edge: a space the program wrote in the last column is part of the text.
  const ascii=new Terminal({cols:10,rows:6,scrollback:0,allowProposedApi:true});
  await write(ascii,'abcdefghi 가나다\r\n');
  const asciiBuffer=ascii.buffer.active;
  expect(reflowWorkroomReadable(workroomReadableRows(asciiBuffer,asciiBuffer.baseY,ascii.rows)).blocks[0]?.text).toBe('abcdefghi 가나다');
 });

 test('a right-aligned status footer under the prompt rule does not turn a prose screen into a grid',()=>{
  const prose=['● 변경을 정리했습니다. 다음 단계는 테스트를 돌리는 것입니다.','','  읽기 보기는 이제 한 줄로 이어집니다.'];
  const rule='─'.repeat(60);
  const footer='  ? for shortcuts'+' '.repeat(20)+'◯ IDE connected'+' '.repeat(10)+'Context left until auto-compact: 9%';
  const screen=[...prose,'',rule,'> ',rule,footer];
  const result=reflowWorkroomReadable(plain(screen));
  expect(result.layout).toBe('flow');
  expect(result.text).toContain('읽기 보기는 이제 한 줄로 이어집니다.');
  expect(result.text).toContain('Context left until auto-compact: 9%');
  // The same gap above the rule is still a column of the screen.
  expect(reflowWorkroomReadable(plain([...prose,footer,rule,'> ',rule])).layout).toBe('grid');
  // A footer with no rule above it (a two-column menu) keeps the grid as before.
  expect(reflowWorkroomReadable(plain([...prose,footer])).layout).toBe('grid');
 });

 test('nested list items indented four or more spaces stay prose; indented code stays code',()=>{
  const result=reflowWorkroomReadable(plain(['- top item','    - nested item that should wrap on a phone','    1. numbered nested item','    const x = 1;']));
  expect(result.blocks).toEqual([
   {kind:'prose',text:'- top item\n    - nested item that should wrap on a phone\n    1. numbered nested item'},
   {kind:'code',text:'    const x = 1;'},
  ]);
 });
});
