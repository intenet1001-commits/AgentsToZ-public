import {expect,test} from 'bun:test';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {TerminalStatusLine,cellsFrom,cliNoticeSpot,noticeOutput,shiftsRows,type NoticeSpot} from '../src/externalCliStatusLine';
import type {AiTerminalAgent} from '../src/aiTerminalProtocol';

/**
 * Panes captured live on 2026-12-01 in an isolated tmux (`tmux -L <own socket>`, 100×28, no request sent), each CLI started
 * as the host starts it. Personal paths and the account name are replaced; the layout is as captured.
 * The cursor is tmux's #{cursor_y} #{cursor_x}; `alternate` is #{alternate_on}.
 */
const RULE='─'.repeat(100);
const pad=(rows:string[])=>[...rows,...Array(28-rows.length).fill('')];

// Codex 0.170.0, `codex -c 'tui.status_line=["model-with-reasoning","context-remaining","thread-id"]'`; cursor 24,2; alternate.
const CODEX=pad([
  '╭───────────────────────────────────────────────────────────────╮',
  '│ ✨ Update available! 0.170.0 -> 0.172.0                       │',
  '│ See https://github.com/openai/codex for installation options. │',
  '│                                                               │',
  '│ See full release notes:                                       │',
  '│ https://github.com/openai/codex/releases/latest               │',
  '╰───────────────────────────────────────────────────────────────╯',
  '','',
  '  >_ OpenAI Codex (v0.170.0)',
  '     ~/project',
  '  permissions: YOLO mode',
  '','','','','','','','','','','','',
  '› Ask Codex to do anything',
  '',
  '  GPT-6.2-Sol high · Context 100% left · 01a22f6c-1e7c-7d10-966f-bf171fd1af6c',
  '  ← for agents · ? for shortcuts                                          ⚠ 4 warnings · f2 to view',
]);

// Hermes Agent v0.22.2 with OH-MY-HERMES 2.0.4 (`hermes`), the bottom of the screen; cursor 27,0; alternate.
const HERMES=pad([
  ...Array(19).fill(' │  (banner)                                                                                     │  ┃'),
  ' ╰──────────────────────────────────────────────────────────────────────────────────────────────╯  ┃',
  '                                                                                                   ┃',
  '','',
  ' ─ ready │ opus 5.5 high │ 8s │ voice off │ 15 sessions              ─ …/scratchpad/hermesdir',
  RULE,
  ' ❯ Try "fix the lint errors"',
  RULE,
  ' ⚚ [OMH] v2.0.4 │ 0 agents • yolo mode: on',
]);

// Antigravity CLI 1.5.20 (`agy`); cursor 14,2; main screen.
const AGY=pad([
  '% agy',
  '',
  '      ▄▀▀▄        Antigravity CLI 1.5.20',
  '     ▀▀▀▀▀▀       someone@example.com (Google AI Pro)',
  '    ▀▀▀▀▀▀▀▀      Gemini 4 Neon (High)',
  '   ▄▀▀    ▀▀▄     ~/project',
  '  ▄▀▀      ▀▀▄',
  '','',
  ' ┃ Introducing Gemini 4 Neon',
  ' ┃ Our best balance of intelligence, cost, and latency. Get building today with Neon.',
  ' ┃ esc to dismiss',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                                          auto · Gemini 4 Neon · high',
]);

/** The captured pane in a terminal model, cursor and screen as tmux reported them. */
async function pane(rows:string[],cursor:[number,number],alternate:boolean){
  const screen=new AiTerminalScreen(100,28);
  screen.write((alternate?'\x1b[?1049h':'')+'\x1b[H'+rows.map((row,index)=>`\x1b[${index+1};1H${row}`).join('')+`\x1b[${cursor[0]+1};${cursor[1]+1}H`,1);
  return screen;
}

async function noticeOn(agent:AiTerminalAgent,rows:string[],cursor:[number,number],alternate:boolean){
  const screen=await pane(rows,cursor,alternate);
  const before=(await screen.plainRows())!;
  const spot=cliNoticeSpot(agent,before,100);
  const out:string[]=[];
  const line=new TerminalStatusLine({write:data=>out.push(data),rows:()=>28,cols:()=>100,now:()=>0},{redrawAfterOutput:false});
  if(spot)line.show('AgentsToZ · 에포트 자동 · low로 바꿔 보냈습니다 (이전 high)',6000,spot);
  // The notice's own bytes applied to the same terminal: everything the CLI drew stays where it was.
  screen.write(out.join(''),2);
  const after=(await screen.plainRows())!;
  screen.dispose();
  return {spot,before,after,out};
}

const changedRows=(a:string[],b:string[])=>a.flatMap((row,index)=>row===b[index]?[]:[index+1]);

test('Codex: the notice goes on the blank spacer between the composer and the session status line, nowhere else',async()=>{
  const {spot,before,after}=await noticeOn('codex',CODEX,[24,2],true);
  expect(spot).toEqual({row:26,col:1});
  expect(changedRows(before.rows,after.rows)).toEqual([26]);
  expect(after.rows[25]).toBe(' AgentsToZ · 에포트 자동 · low로 바꿔 보냈습니다 (이전 high)');
  // The composer, the status line the host reads and the hint row are intact, and so is the cursor.
  expect(after.rows[24]).toBe('› Ask Codex to do anything');
  expect(after.rows[26]).toBe(CODEX[26]);
  expect([after.cursorRow,after.cursorCol]).toEqual([24,2]);
});

test('Codex: no free spacer (a popup, a grown composer, no status line) means no notice spot',()=>{
  const frame=(rows:string[],cursorRow=24)=>({rows,cursorRow,alternate:true});
  const popup=[...CODEX];popup[25]='  /model  choose what model and reasoning effort to use';
  expect(cliNoticeSpot('codex',frame(popup),100)).toBeNull();
  const noFooter=[...CODEX];noFooter[26]='';noFooter[27]='';
  expect(cliNoticeSpot('codex',frame(noFooter),100)).toBeNull();
  // The cursor on the spacer's row itself (a composer that grew into it).
  expect(cliNoticeSpot('codex',frame(CODEX,25),100)).toBeNull();
});

test('Hermes (OH-MY-HERMES): the notice goes right of the bottom bar, never over the composer rules',async()=>{
  const {spot,before,after}=await noticeOn('hermes',HERMES,[27,0],true);
  expect(spot).toEqual({row:28,col:45});
  expect(changedRows(before.rows,after.rows)).toEqual([28]);
  expect(after.rows[27]!.startsWith(' ⚚ [OMH] v2.0.4 │ 0 agents • yolo mode: on   AgentsToZ · 에포트 자동')).toBe(true);
  // The two rules and the composer — what the legacy notice drew over — are untouched; the cursor too.
  expect(after.rows[24]).toBe(RULE);
  expect(after.rows[25]).toBe(' ❯ Try "fix the lint errors"');
  expect(after.rows[26]).toBe(RULE);
  expect([after.cursorRow,after.cursorCol]).toEqual([27,0]);
});

test('Hermes: a bottom bar too long for a notice leaves no spot; an empty last row is used whole',()=>{
  const long=[...HERMES];long[27]=' ⚚ [OMH] v2.0.4 │ 3 agents • yolo mode: on │ '+'x'.repeat(40);
  expect(cliNoticeSpot('hermes',{rows:long,cursorRow:27,alternate:true},100)).toBeNull();
  const bare=[...HERMES];bare[27]='';
  expect(cliNoticeSpot('hermes',{rows:bare,cursorRow:25,alternate:true},100)).toEqual({row:28,col:1});
  expect(cliNoticeSpot('hermes',{rows:bare,cursorRow:27,alternate:true},100)).toBeNull();
});

test('agy: the notice goes on the row right under its footer, which it has not drawn yet',async()=>{
  const {spot,before,after}=await noticeOn('agy',AGY,[14,2],false);
  expect(spot).toEqual({row:17,col:1});
  expect(changedRows(before.rows,after.rows)).toEqual([17]);
  expect(after.rows[15]).toBe(AGY[15]);
  expect([after.cursorRow,after.cursorCol]).toEqual([14,2]);
  // Grown to the bottom of the screen: nothing is free under it.
  const full=[...AGY.slice(11,16),...AGY.slice(0,11),...Array(12).fill('…'),AGY[15]!].slice(-28);
  expect(cliNoticeSpot('agy',{rows:full,cursorRow:25,alternate:false},100)).toBeNull();
});

test('Claude keeps its measured spot, the last row while the cursor is above it',()=>{
  const rows=Array(28).fill('');rows[20]='❯ ';rows[22]='  ⏵⏵ bypass permissions on';
  expect(cliNoticeSpot('claude',{rows,cursorRow:23,alternate:false},100)).toEqual({row:28,col:1});
  expect(cliNoticeSpot('claude',{rows,cursorRow:27,alternate:false},100)).toBeNull();
  expect(cliNoticeSpot('claude',{rows,cursorRow:23,alternate:true},100)).toBeNull();
});

test('a notice the host places: only to the end of its row, off where nothing is free, off for good when expired',()=>{
  const out:string[]=[];let now=0;
  const line=new TerminalStatusLine({write:data=>out.push(data),rows:()=>28,cols:()=>100,now:()=>now},{redrawAfterOutput:false});
  const spot:NoticeSpot={row:28,col:45};
  line.show('AgentsToZ · 에포트 자동 · high 유지',6000,spot);
  // Only to the end of the row: the bar left of it is not erased.
  expect(out).toEqual(['\x1b7\x1b[28;45H\x1b[0m\x1b[K\x1b[2m AgentsToZ · 에포트 자동 · high 유지\x1b[0m\x1b8']);
  out.length=0;
  // No free spot: off. Free again: back.
  line.place(null);
  expect(out).toEqual(['\x1b7\x1b[28;45H\x1b[0m\x1b[K\x1b8']);
  line.place(spot);
  expect(out).toHaveLength(2);
  expect(out[1]).toContain('high 유지');
  // Expired: placing takes it off for good.
  now=7000;out.length=0;
  expect(line.expired).toBe(true);
  line.place(spot);
  expect(out).toEqual(['\x1b7\x1b[28;45H\x1b[0m\x1b[K\x1b8']);
  expect(line.active).toBe(false);
});

test('Hermes loop: a clock repaint keeps the notice, a bar that grows into it gets its cells back, expiry restores the screen',async()=>{
  // `real` is the person's terminal (CLI output + the host's notice); `shadow` is the host's copy (CLI output only).
  const real=await pane(HERMES,[27,0],true),shadow=await pane(HERMES,[27,0],true);
  let now=0,seq=1;
  const line=new TerminalStatusLine({write:data=>real.write(data,++seq),rows:()=>28,cols:()=>100,now:()=>now},{redrawAfterOutput:false});
  // What the host does after output (externalCliEffortHost's lookAtNotice).
  const look=async()=>{
    const frame=(await shadow.plainRows())!;
    const drawn=line.drawn;
    const taken=drawn?cellsFrom(frame.rows[drawn.row-1]??'',drawn.col):'';
    line.place(cliNoticeSpot('hermes',frame,100),taken.trim()?taken:null);
  };
  const output=async(chunk:string)=>{
    const bytes=new TextEncoder().encode(chunk);
    line.before(bytes);real.write(chunk,++seq);shadow.write(chunk,++seq);line.after(bytes);
    await look();
  };
  const rows=async(screen:AiTerminalScreen)=>(await screen.plainRows())!.rows;
  line.show('AgentsToZ · 에포트 자동 · low로 바꿔 보냈습니다',6000,cliNoticeSpot('hermes',(await shadow.plainRows())!,100)!);
  expect((await rows(real))[27]).toContain('yolo mode: on   AgentsToZ · 에포트 자동');
  // Hermes repaints its clock every second (relative moves, no line feed): the notice is not taken off for it.
  const writes:string[]=[];
  const probe=new TerminalStatusLine({write:data=>writes.push(data),rows:()=>28,cols:()=>100,now:()=>0},{redrawAfterOutput:false});
  probe.show('x',1000,{row:28,col:45});writes.length=0;
  probe.before(new TextEncoder().encode('\x1b[4A\x1b[2C─ ready │ opus 5.5 low │ 9s\x1b[4B\r'));
  expect(writes).toEqual([]);
  await output('\x1b[4A\x1b[2C─ ready │ opus 5.5 low │ 9s\x1b[4B\r');
  expect((await rows(real))[27]).toContain('AgentsToZ · 에포트 자동');
  expect((await rows(real)).slice(0,27)).toEqual((await rows(shadow)).slice(0,27));
  // The bottom bar grows over the notice: the CLI's text is given back and the notice moves right of the new bar.
  await output('\x1b[28;1H ⚚ [OMH] v2.0.4 │ 1 agents • yolo mode: on │ watching 3 files\r');
  expect((await rows(real))[27]!.startsWith(' ⚚ [OMH] v2.0.4 │ 1 agents • yolo mode: on │ watching 3 files   AgentsToZ')).toBe(true);
  expect(line.drawn).toEqual({row:28,col:64});
  // A line feed can scroll: the notice is off while it is applied, so it is never carried into the CLI's rows.
  probe.before(new TextEncoder().encode('more\r\n'));
  expect(writes).toEqual(['\x1b7\x1b[28;45H\x1b[0m\x1b[K\x1b8']);
  // Its time is up: off, and the person's terminal is the CLI's screen again, cell for cell.
  now=7000;
  await look();
  expect(line.active).toBe(false);
  expect(await rows(real)).toEqual(await rows(shadow));
  real.dispose();shadow.dispose();
});

async function twoChunksBeforeALook(agent:AiTerminalAgent,base:string[],cursor:[number,number],chunks:string[],pipe:boolean){
  const real=await pane(base,cursor,true),shadow=await pane(base,cursor,true);
  let now=0,seq=1;
  const line=new TerminalStatusLine({write:data=>real.write(data,++seq),rows:()=>28,cols:()=>100,now:()=>now},{redrawAfterOutput:false});
  const apply=(bytes:Uint8Array)=>{const text=new TextDecoder().decode(bytes);shadow.write(text,++seq);real.write(text,++seq);};
  // The host's pipe, or the old order (erase, write, no look in between) for comparison.
  const push=pipe?noticeOutput(line,()=>shadow.plainRows(),apply):(bytes:Uint8Array)=>{line.before(bytes);apply(bytes);line.after(bytes);};
  line.show('AgentsToZ · 에포트 자동 · low로 바꿔 보냈습니다',6000,cliNoticeSpot(agent,(await shadow.plainRows())!,100)!);
  // Both chunks arrive inside the 250 ms before the host looks.
  for(const chunk of chunks)push(new TextEncoder().encode(chunk));
  await Bun.sleep(20);await shadow.plainRows();
  now=7000;
  const frame=(await shadow.plainRows())!;
  const drawn=line.drawn;
  const taken=drawn?cellsFrom(frame.rows[drawn.row-1]??'',drawn.col):'';
  line.place(cliNoticeSpot(agent,frame,100),taken.trim()?taken:null);
  const result={real:(await real.plainRows())!.rows,shadow:(await shadow.plainRows())!.rows,active:line.active};
  real.dispose();shadow.dispose();
  return result;
}

test('Hermes: a bar that grew over the notice, then a CRLF repaint before the look — the bar is not erased',async()=>{
  const chunks=['\x1b[28;1H ⚚ [OMH] v2.0.4 │ 1 agents • yolo mode: on │ watching 3 files\r','\x1b[24;1H ─ ready │ opus 5.5 low │ 9s\r\n\x1b[28;1H'];
  // The old order erased the bar's tail blind and nothing gave it back.
  const blind=await twoChunksBeforeALook('hermes',HERMES,[27,0],chunks,false);
  expect(blind.real[27]).not.toBe(blind.shadow[27]);
  const fixed=await twoChunksBeforeALook('hermes',HERMES,[27,0],chunks,true);
  expect(fixed.active).toBe(false);
  expect(fixed.shadow[27]).toBe(' ⚚ [OMH] v2.0.4 │ 1 agents • yolo mode: on │ watching 3 files');
  expect(fixed.real).toEqual(fixed.shadow);
});

test('Codex: a popup row drawn on the spacer, then a line feed before the look — the popup row stays',async()=>{
  const chunks=['\x1b[26;1H  /model  choose what model and reasoning effort to use\x1b[25;3H','\x1b[1;24r\x1b[24;1H\n\x1b[r\x1b[25;3H'];
  const blind=await twoChunksBeforeALook('codex',CODEX,[24,2],chunks,false);
  expect(blind.real).not.toEqual(blind.shadow);
  const fixed=await twoChunksBeforeALook('codex',CODEX,[24,2],chunks,true);
  expect(fixed.shadow[25]).toBe('  /model  choose what model and reasoning effort to use');
  expect(fixed.real).toEqual(fixed.shadow);
});

test('the pipe keeps the order of chunks and passes ordinary output at once',async()=>{
  const out:string[]=[];
  const line=new TerminalStatusLine({write:data=>out.push('notice:'+data),rows:()=>28,cols:()=>100,now:()=>0},{redrawAfterOutput:false});
  let release:(value:{rows:string[]})=>void=()=>{};
  const push=noticeOutput(line,()=>new Promise(resolve=>{release=resolve;}),bytes=>out.push(new TextDecoder().decode(bytes)));
  push(new TextEncoder().encode('no notice yet\r\n'));
  expect(out).toEqual(['no notice yet\r\n']);
  line.show('x',6000,{row:28,col:45});out.length=0;
  push(new TextEncoder().encode('\x1b[28;1Hover it'));
  push(new TextEncoder().encode('scroll\r\n'));
  push(new TextEncoder().encode('after'));
  // The scroll waits for the host's copy; the chunk after it waits behind it.
  await Bun.sleep(0);
  expect(out).toEqual(['\x1b[28;1Hover it']);
  release({rows:[...Array(27).fill(''),'over it'.padEnd(47,' ')+'bar tail']});
  await Bun.sleep(0);await Bun.sleep(0);
  expect(out.slice(1)).toEqual(['notice:\x1b7\x1b[28;45H\x1b[0m\x1b[K   bar tail\x1b8','scroll\r\n','after']);
});

test('which chunks can move rows',()=>{
  const moves=(chunk:string,state=0)=>shiftsRows(new TextEncoder().encode(chunk),state);
  for(const chunk of ['a\nb','\x1bD','\x1bM','\x1bE','\x1bc','\x1b[2S','\x1b[3T','\x1b[L','\x1b[2M','\x1b[1;20r','\x1b[2J','\x1b[J','\x1b[?1049h','\x1b[?1049l','\x1b[?25;1049h'])
    expect([chunk,moves(chunk)]).toEqual([chunk,true]);
  for(const chunk of ['hello','\r','\x1b[4A\x1b[2C','\x1b[28;1H','\x1b[K','\x1b[2K','\x1b[38;5;67m│','\x1b[?25l','\x1b[?2004h','\x1b]0;title\nstill title\x07','\x1b7'])
    expect([chunk,moves(chunk)]).toEqual([chunk,false]);
  // A CSI the previous chunk began: its final byte here still counts.
  expect(moves('2J',2)).toBe(true);
});

test('cells of a row from a terminal column',()=>{
  expect(cellsFrom(' ⚚ [OMH] v2.0.4 │ 1 agents',18)).toBe(' 1 agents');
  expect(cellsFrom('a가b',3)).toBe(' b');
  expect(cellsFrom('a가b',2)).toBe('가b');
  expect(cellsFrom('ab',10)).toBe('');
});

test('a notice cut to the cells right of its column',()=>{
  const out:string[]=[];
  const line=new TerminalStatusLine({write:data=>out.push(data),rows:()=>28,cols:()=>70,now:()=>0},{redrawAfterOutput:false});
  line.show('AgentsToZ · 에포트 자동 · 응답이 진행 중이라 low 그대로 보냈습니다 (요청 판정 high)',6000,{row:28,col:44});
  const text=/\x1b\[2m(.*)\x1b\[0m\x1b8$/.exec(out[0]!)![1]!;
  expect(Bun.stringWidth(text)).toBeLessThanOrEqual(70-44);
  expect(text.endsWith('…')).toBe(true);
});
