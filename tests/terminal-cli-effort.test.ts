import {expect,test} from 'bun:test';
import {chmodSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringWidth} from 'bun';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {ExternalCliEffort,externalClaudeDraft,externalCliPrompt} from '../src/externalCliEffort';
import {CLI_EFFORT_HOSTED_ENV,alreadyHostedByToken,cliEffortHostToken,parseCliProcessTable,terminalCliEffortHosts} from '../src/terminalCliEffortPolicy';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import type {WorkroomEffortMode} from '../src/workroomEffortMode';

// A CLI typed in a terminal reaches the `ai-exec` shim (src/platformCliCommand.ts). With this Mac's CLI effort setting on,
// the shim runs it in the effort host that AgentsToZ's own CLI windows use (src/externalCliEffortHost.ts), 2026-11-23.

const hosts=(agent:string,args:string[],env:NodeJS.ProcessEnv={},extra:{interactive?:boolean;mode?:WorkroomEffortMode;platform?:NodeJS.Platform}={})=>
  terminalCliEffortHosts({agent,args,env,platform:extra.platform??'darwin',interactive:extra.interactive??true,mode:extra.mode??'auto'});

test('an interactive Claude, Codex, Antigravity or Hermes session typed in a terminal is hosted; print runs, subcommands and other CLIs are not',()=>{
  for(const args of [[],['--plugin-dir','/tmp/orca-agent-view'],['--resume','abc'],['-c'],['--','fix the login bug']])expect(hosts('claude',args)).toBe(true);
  for(const args of [[],['resume','--last'],['fix the login bug'],['-m','gpt-6.1-sol']])expect(hosts('codex',args)).toBe(true);
  for(const args of [['-p','hello'],['--print','x'],['--version'],['mcp','list'],['doctor'],['update']])expect(hosts('claude',args)).toBe(false);
  // Claude's Agent View has a composer the host sizes before it creates a session (src/claudeAgentView.ts, 2026-12-12).
  for(const args of [['agents'],['--dangerously-skip-permissions','agents']])expect(hosts('claude',args)).toBe(true);
  for(const args of [['exec','x'],['-m','o3','exec','x'],['login'],['--version'],['mcp-server'],['app-server'],['review']])expect(hosts('codex',args)).toBe(false);
  // Words after `--` are the first message, not a subcommand.
  expect(hosts('codex',['--','review','this'])).toBe(true);
  // agy 1.5.15 and Hermes (2026-11-23 `--help`): a session, or a run that prints and exits / manages the CLI itself.
  for(const args of [[],['--model','Gemini 4 Neon'],['-c'],['--effort','low'],['-i','fix the login bug']])expect(hosts('agy',args)).toBe(true);
  for(const args of [['-p','x'],['--print','x'],['--print=x'],['--prompt','x'],['--help'],['models'],['mcp','list'],['update'],['acp'],['remote-control','status']])expect(hosts('agy',args)).toBe(false);
  for(const args of [[],['chat'],['chat','--cli'],['--reasoning','low'],['-c'],['chat','--resume','abc']])expect(hosts('hermes',args)).toBe(true);
  for(const args of [['chat','-q','x'],['chat','--query=x'],['-z','x'],['--oneshot','x'],['chat','--tui'],['--tui'],['model'],['gateway','start'],['doctor'],['update'],['sessions','list']])expect(hosts('hermes',args)).toBe(false);
  for(const agent of ['gemini','cursor','toString','constructor'])expect(hosts(agent,[])).toBe(false);
});

test('a Workroom, the host itself, Herdr, a pipe, OFF and other platforms keep the CLI attached; recommend is hosted',()=>{
  expect(hosts('claude',[],{AGENTSTOZ_WORKROOM_SESSION_ID:'w-1'})).toBe(false);
  expect(hosts('claude',[],{AGENTSTOZ_WORKROOM_SESSION_ID:'  '})).toBe(true);
  expect(hosts('codex',[],{[CLI_EFFORT_HOSTED_ENV]:'1'})).toBe(false);
  expect(hosts('claude',[],{HERDR_PANE_ID:'p-3'})).toBe(false);
  expect(hosts('claude',[],{TERM:'dumb'})).toBe(false);
  expect(hosts('claude',[],{},{interactive:false})).toBe(false);
  expect(hosts('claude',[],{},{mode:'off'})).toBe(false);
  expect(hosts('claude',[],{},{mode:'recommend'})).toBe(true);
  expect(hosts('codex',[],{},{platform:'linux'})).toBe(false);
  // Windows hosts on ConPTY (src/cliEffortWindows.ts).
  expect(hosts('codex',[],{},{platform:'win32'})).toBe(true);
});

test('supported shims can check separate Compact consent with effort off only for interactive native sessions',()=>{
  const terminal={platform:'darwin' as const,interactive:true,mode:'off' as const,considerSavedCompaction:true};
  const eligible=(agent:string,args:string[],env:NodeJS.ProcessEnv={})=>terminalCliEffortHosts({...terminal,agent,args,env});
  expect(eligible('claude',[])).toBe(true);
  expect(eligible('claude',['--print','summary'])).toBe(false);
  expect(eligible('claude',[],{[CLI_EFFORT_HOSTED_ENV]:'1'})).toBe(false);
  expect(eligible('claude',[],{AGENTSTOZ_WORKROOM_SESSION_ID:'workroom-1'})).toBe(false);
  expect(eligible('hermes',['chat','--cli'])).toBe(true);
  expect(eligible('hermes',['chat','--tui'])).toBe(false);
  expect(eligible('agy',[])).toBe(true);
  expect(eligible('agy',['--print','summary'])).toBe(false);
  expect(eligible('codex',[])).toBe(false);
});

// `ps -A -o pid=,ppid=,tty=,comm=` captured live 2026-12-01 in an isolated tmux socket (fake Codex, this source's shim);
// the command column is dropped as the shim's own `ps` call does not ask for it.
// Outer: tmux server 86483 → zsh 86485 → shim/host 86489 → hosted CLI 86495 on the host's PTY ttys028. That CLI started a
// second tmux server (86501, reparented to launchd) whose pane zsh 86503 inherited AGENTSTOZ_CLI_EFFORT_HOSTED; the CLI
// typed there reached the shim 86939. Before the fix it ran attached and its request went out at `medium`.
const TMUX_PANE_TABLE=parseCliProcessTable(`    1     0 ??      
86483     1 ??      
86485 86483 ttys025 
86489 86485 ttys025 
86495 86489 ttys028 
86501     1 ??      
86503 86501 ttys031 
86939 86503 ttys031 `);
// The wrapper-window shape: tmux 93089 → zsh 93092 → host 93095 → the CLI's own shell, which reached the shim again on the
// host's PTY ttys033 (93110) → the real CLI 93201. One host only: the CLI's receipt carried 93095's token.
const SAME_PTY_TABLE=parseCliProcessTable(`    1     0 ??      
93089     1 ??      
93092 93089 ttys031 
93095 93092 ttys031 
93110 93095 ttys033 
93201 93110 ttys033 `);

test('the host token names its host: a tmux pane started from a hosted CLI hosts again, the host\'s own PTY does not',()=>{
  expect(TMUX_PANE_TABLE).toContainEqual({pid:86939,ppid:86503,tty:'ttys031'});
  expect(TMUX_PANE_TABLE).toContainEqual({pid:1,ppid:0,tty:'??'});
  const outer=cliEffortHostToken(86489,'63718ed3-9460-4640-b873-ecddb3243ff6');
  expect(outer).toBe('v2:86489:63718ed3-9460-4640-b873-ecddb3243ff6');
  expect(alreadyHostedByToken(outer,86939,TMUX_PANE_TABLE)).toBe(false);
  const inner=cliEffortHostToken(93095,'e4c77381-4c1d-41b6-821d-5a12e0f620ee');
  expect(alreadyHostedByToken(inner,93110,SAME_PTY_TABLE)).toBe(true);
  expect(alreadyHostedByToken(inner,93201,SAME_PTY_TABLE)).toBe(true);
  // The same host, but a process on another terminal below it (a terminal nested in the host's tree — `script`, nvim
  // `:terminal`): still hosted. Its screen draws back through the host's PTY, so a second host would type into one CLI twice.
  expect(alreadyHostedByToken(inner,93201,SAME_PTY_TABLE.map(row=>row.pid===93201?{...row,tty:'ttys040'}:row))).toBe(true);
  // Not sure: an older host's '1', a value that is not a token, no process table, or this process missing → hosted.
  for(const token of ['1','yes','v2:93095:','v2:x:abc'])expect(alreadyHostedByToken(token,86939,TMUX_PANE_TABLE)).toBe(true);
  expect(alreadyHostedByToken(outer,86939,null)).toBe(true);
  expect(alreadyHostedByToken(outer,4242,TMUX_PANE_TABLE)).toBe(true);
  // Through the policy: the judge decides only when a token is present; without one, any value stays hosted.
  const judged=(token:string,table:typeof TMUX_PANE_TABLE)=>terminalCliEffortHosts({agent:'claude',args:[],env:{[CLI_EFFORT_HOSTED_ENV]:token},
    platform:'darwin',interactive:true,mode:'auto',alreadyHosted:value=>alreadyHostedByToken(value,86939,table)});
  expect(judged(outer,TMUX_PANE_TABLE)).toBe(true);
  expect(judged('1',TMUX_PANE_TABLE)).toBe(false);
  expect(hosts('claude',[],{[CLI_EFFORT_HOSTED_ENV]:outer})).toBe(false);
});

const FAKE_CODEX=`process.stdin.setRawMode(true);let draft='',level='medium';const draw=()=>process.stdout.write('\\x1b[2J\\x1b[Hmodel: gpt-6.1-sol '+level+'\\r\\n› '+draft+'\\x1b[K');process.stdin.on('data',bytes=>{const text=bytes.toString();if(text==='\\x15')draft='';else if(text==='\\x1b.')level='high';else if(text==='\\x1b,')level='low';else if(text==='\\r'){process.stdout.write('\\r\\nRECEIPT:'+JSON.stringify({draft,level,hosted:process.env.${CLI_EFFORT_HOSTED_ENV}??null,codexHome:process.env.CODEX_HOME??null,args:process.argv.slice(2)})+'\\r\\n');process.exit(7);}else draft+=text;draw();});draw();`;

/** The shim exactly as the PATH shim runs it, in a real PTY, with a fake Codex as the only `codex` on PATH. */
async function typedInTerminal(options:{env?:NodeJS.ProcessEnv;mode?:WorkroomEffortMode;ownLogin?:boolean}={}) {
  const root=mkdtempSync(join(tmpdir(),'atz-terminal-effort-'));
  const appData=join(root,'app-data'),bin=join(root,'bin'),codex=join(bin,'codex');
  mkdirSync(appData);mkdirSync(bin);
  writeFileSync(join(bin,'package.json'),JSON.stringify({name:'@openai/codex',version:'0.163.0'}));
  writeFileSync(codex,`#!${process.execPath} --no-env-file\n${FAKE_CODEX}\n`);chmodSync(codex,0o755);
  if(options.mode)createWorkroomEffortSetting(appData).setMode!(options.mode);
  let output='';
  // ATZ_AI_EXEC_TEST_BINARY: the compiled agentstoz-use-mcp the installed shim runs, instead of the source entry.
  const binary=process.env.ATZ_AI_EXEC_TEST_BINARY;
  const shim=binary?[binary]:[process.execPath,'--no-env-file',resolve(import.meta.dir,'..','agentstoz-use-mcp-server.ts')];
  // ownLogin: no CODEX_HOME, so the shim reaches its account step — with no AI account chosen it must run this Mac's own login.
  const child=(Bun.spawn as any)([...shim,'ai-exec','codex','--real',codex,'--'],{
    cwd:root,env:{HOME:root,APP_DATA_DIR:appData,...(options.ownLogin?{}:{CODEX_HOME:join(root,'.codex')}),PATH:`${bin}:/usr/bin:/bin`,TERM:'xterm-256color',...options.env},
    terminal:{cols:100,rows:28,data(_pty:unknown,bytes:Uint8Array){output+=new TextDecoder().decode(bytes);}},
  });
  const until=async(predicate:()=>boolean)=>{const end=Date.now()+10000;while(!predicate()){if(Date.now()>end)throw Error('PTY timeout: '+output.slice(-700));await Bun.sleep(20);}};
  try{
    await until(()=>output.includes('model: gpt-6.1-sol medium'));
    child.terminal.write('보안 설계 검토');await until(()=>output.includes('› 보안 설계 검토'));
    child.terminal.write('\r');await until(()=>output.includes('RECEIPT:'));
    const code=await Promise.race([child.exited,Bun.sleep(5000).then(()=>'still running')]);
    return {code,receipt:JSON.parse(output.slice(output.indexOf('RECEIPT:')+8).split('\r\n')[0]!)};
  }finally{child.kill();child.terminal.close();rmSync(root,{recursive:true,force:true});}
}

test.skipIf(process.platform!=='darwin')('a request typed in a terminal is sized by the CLI before it is sent, and the shim ends with the CLI',async()=>{
  const {code,receipt}=await typedInTerminal();
  expect(receipt).toEqual({draft:'보안 설계 검토',level:'high',hosted:expect.stringMatching(/^v2:\d+:[0-9a-f-]{36}$/),codexHome:expect.stringMatching(/\/\.codex$/),
    args:['-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]']});
  expect(code).toBe(7);
},30000);

// Audit G6: the shim put in the block with no AI account chosen (「모든 곳」 on + CLI effort auto) passes through to the
// person's own login — no account directory, nothing pinned — and still hosts the session.
test.skipIf(process.platform!=='darwin')('with no AI account chosen, the shim runs the person\'s own login inside the effort host',async()=>{
  const {code,receipt}=await typedInTerminal({ownLogin:true});
  expect(receipt).toEqual({draft:'보안 설계 검토',level:'high',hosted:expect.stringMatching(/^v2:\d+:[0-9a-f-]{36}$/),codexHome:null,
    args:['-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]']});
  expect(code).toBe(7);
},30000);

test.skipIf(process.platform!=='darwin')('an inherited host token is judged by the shim\'s own ps: a host that is not an ancestor hosts again, its real parent keeps it attached',async()=>{
  // A pid that existed and is gone: not an ancestor of the shim, the tmux-pane shape.
  const gone=Bun.spawn(['/usr/bin/true']);await gone.exited;
  const foreign=cliEffortHostToken(gone.pid,'0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0');
  const again=await typedInTerminal({env:{[CLI_EFFORT_HOSTED_ENV]:foreign}});
  expect(again.receipt.level).toBe('high');
  expect(again.receipt.hosted).toMatch(/^v2:\d+:[0-9a-f-]{36}$/);
  expect(again.receipt.hosted).not.toBe(foreign);
  expect(again.code).toBe(7);
  // The shim's real parent (this test process) as the host: already hosted, so it attaches and passes the token on.
  const mine=cliEffortHostToken(process.pid,'a1b2c3d4-e5f6-4789-8abc-def012345678');
  const attached=await typedInTerminal({env:{[CLI_EFFORT_HOSTED_ENV]:mine}});
  expect(attached.receipt).toEqual({draft:'보안 설계 검토',level:'medium',hosted:mine,codexHome:expect.stringMatching(/\/\.codex$/),args:[]});
  expect(attached.code).toBe(7);
},40000);

test.skipIf(process.platform!=='darwin')('inside a Workroom, or with the CLI effort setting OFF, the shim attaches the CLI unchanged',async()=>{
  for(const options of [{env:{AGENTSTOZ_WORKROOM_SESSION_ID:'w-1'}},{mode:'off' as const}]){
    const {code,receipt}=await typedInTerminal(options);
    expect(receipt).toEqual({draft:'보안 설계 검토',level:'medium',hosted:null,codexHome:expect.stringMatching(/\/\.codex$/),args:[]});
    expect(code).toBe(7);
  }
},40000);

/**
 * Claude Code 2.1.330 as measured live (isolated tmux, Testforcsagents1, 2026-11-23): the live composer is 「❯」+U+00A0;
 * 「● xhigh · /effort」 sits above it only while it is empty; the slider footer reads 「s to use this session only」; after
 * `s` it writes 「⎿ Set effort level to high (this session only): …」. Before this change none of the three was read.
 */
function claude2330({pasteLag=0}={}) {
  const screen=new AiTerminalScreen(110,12),rule='─'.repeat(100),levels=['low','medium','high','xhigh','max'];
  let level='xhigh',draft='',slider=false,seq=0,receipt='',late='',lateReads=0,pad=false;
  const sent:{draft:string;level:string}[]=[],writes:string[]=[];
  const render=()=>{
    if(slider){screen.write('\x1b[H\x1b[2J  Effort\r\n                        Faster                             Smarter\r\n                        ──────────────────────────────▲───────────      Ultracode  off\r\n                        low     medium     high     xhigh      max      Tab to toggle\r\n\r\n  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel',++seq);return;}
    const indicator=draft?'':`${' '.repeat(88)}● ${level} · /effort`;
    // A pasted draft comes back padded with blanks past the cursor (2.1.330, measured).
    const composer=draft?`❯\u00a0${draft}${pad?' '.repeat(33):''}`:'❯\u00a0\x1b[2mTry "refactor <filepath>"\x1b[0m';
    const col=draft?2+stringWidth(draft):2;
    screen.write(`\x1b[H\x1b[2J${receipt}\r\n${indicator}\r\n${rule}\r\n${composer}\r\n${rule}\r\n  ⏸ manual mode on\x1b[4;${col+1}H`,++seq);
  };
  const input=(data:string)=>{
    writes.push(data);
    if(slider){
      if(data==='\x1b[D')level=levels[Math.max(0,levels.indexOf(level)-1)]!;
      else if(data==='\x1b[C')level=levels[Math.min(levels.length-1,levels.indexOf(level)+1)]!;
      else if(data==='s'){slider=false;receipt=`  ⎿  Set effort level to ${level} (this session only): …`;}
    }else if(data==='\x15')draft='';
    else if(data==='/effort\r'){slider=true;draft='';}
    else if(data==='\r'){sent.push({draft,level});draft='';receipt='';pad=false;}
    else draft+=data;
    render();
  };
  const notices:string[]=[];
  const host=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,mode:()=>'auto',allowed:()=>true,
    active:()=>true,idle:()=>true,write:input,sleep:async()=>{},notice:m=>notices.push(m),
    // A paste the CLI draws only some reads later (Claude 2.1.330, measured).
    read:()=>{if(lateReads>0&&--lateReads===0){writes.push(late);draft=late;pad=true;render();}return screen.plainRows();},
    paste:async text=>{if(pasteLag){late=text;lateReads=pasteLag;}else input(text);}});
  render();
  return {screen,host,sent,writes,notices,type:(text:string)=>{draft=text;render();}};
}

test('Claude 2.1.330 in a terminal: each request is sized from the level last shown, then sent once',async()=>{
  const c=claude2330();
  try{
    // The host's look between requests sees 「● xhigh · /effort」 above the empty composer.
    c.host.observe(await c.screen.plainRows());
    c.type('보안 설계 검토');await c.host.enter();
    expect(c.sent).toEqual([{draft:'보안 설계 검토',level:'high'}]);
    expect(c.writes).toEqual(['\x15','/effort\r','\x1b[D','s','보안 설계 검토','\r']);
    // The next request is typed with no level on screen: the one just applied is the starting point.
    c.type('이 함수 이름만 바꿔줘');await c.host.enter();
    expect(c.sent[1]).toEqual({draft:'이 함수 이름만 바꿔줘',level:'low'});
    expect(c.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨', '에포트 자동 조절 · claude · high → low · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.330 with no level seen yet: the request goes out unchanged, never held',async()=>{
  const c=claude2330();
  try{
    c.type('보안 설계 검토');await c.host.enter();
    expect(c.sent).toEqual([{draft:'보안 설계 검토',level:'xhigh'}]);
    expect(c.writes).toEqual(['\r']);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.330 draws the pasted request back late and padded: it is sent once that exact text is on screen',async()=>{
  const c=claude2330({pasteLag:4});
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('보안 설계 검토');await c.host.enter();
    expect(c.sent).toEqual([{draft:'보안 설계 검토',level:'high'}]);
    expect(c.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

/**
 * Claude Code 2.1.331 with a draft longer than one row, as measured live (isolated tmux, 100 columns, 2026-11-24): the
 * composer sits between two rules, its text area is 96 cells, it wraps at a blank and indents the rest by two cells;
 * Ctrl+S empties it and writes 「draft stashed」 where the 「● level · /effort」 mark was; Ctrl+S on the empty composer gives
 * the draft back; and when a slash command closes, Claude gives it back by itself with 「draft restored」.
 */
function claude2331({selfRestore=true,unbound=false,lost=false,restoreLag=0}={}) {
  const cols=100,screen=new AiTerminalScreen(cols,16),rule='─'.repeat(cols),levels=['low','medium','high','xhigh','max'];
  let level='xhigh',draft='',stash:string|null=null,slider=false,seq=0,receipt='',hint='',lag=0;
  const sent:{draft:string;level:string}[]=[],writes:string[]=[];
  const wrap=(text:string)=>{
    const rows:string[]=[];let row='❯\u00a0';
    for(const word of text.split(' ')){
      const next=row.length>2?row+' '+word:row+word;
      if(stringWidth(next)>cols-2&&row.length>2){rows.push(row);row='  '+word;}else row=next;
    }
    return [...rows,row];
  };
  const render=()=>{
    if(slider){screen.write('\x1b[H\x1b[2J  Effort\r\n                        Faster                             Smarter\r\n                        ──────────────────────────────▲───────────      Ultracode  off\r\n                        low     medium     high     xhigh      max      Tab to toggle\r\n\r\n  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel',++seq);return;}
    const mark=hint?`${' '.repeat(84)}${hint}`:draft?'':`${' '.repeat(80)}● ${level} · /effort`;
    const rows=draft?wrap(draft):['❯\u00a0\x1b[2mTry "refactor <filepath>"\x1b[0m'];
    const col=draft?stringWidth(rows.at(-1)!):2;
    screen.write(`\x1b[H\x1b[2J${receipt}\r\n${mark}\r\n${rule}\r\n${rows.join('\r\n')}\r\n${rule}\r\n  ⏵⏵ auto mode on\x1b[${3+rows.length};${col+1}H`,++seq);
  };
  const giveBack=()=>{if(stash!==null){draft=stash;stash=null;hint='draft restored';}};
  const input=(data:string)=>{
    writes.push(data);
    if(slider){
      if(data==='\x1b[D')level=levels[Math.max(0,levels.indexOf(level)-1)]!;
      else if(data==='\x1b[C')level=levels[Math.min(levels.length-1,levels.indexOf(level)+1)]!;
      else if(data==='s'){slider=false;hint='';receipt=`  ⎿  Set effort level to ${level} (this session only): …`;if(selfRestore)giveBack();}
    }else if(data==='\x13'){
      if(unbound){/* the person unbound chat:stash */}
      else if(draft){stash=draft;draft='';hint='draft stashed';}
      else if(stash!==null&&!lost){if(restoreLag)lag=restoreLag;else giveBack();}
    }else if(data==='\x15')draft='';
    else if(data==='/effort\r'){slider=true;draft='';}
    else if(data==='\r'){sent.push({draft,level});draft='';receipt='';hint='';}
    else draft+=data;
    render();
  };
  const notices:string[]=[];
  const host=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,mode:()=>'auto',allowed:()=>true,
    active:()=>true,idle:()=>true,write:input,sleep:async()=>{},notice:m=>notices.push(m),
    // A restore the CLI draws only some reads after the key.
    read:()=>{if(lag>0&&--lag===0){giveBack();render();}return screen.plainRows();},
    paste:async text=>{input('paste:'+text);}});
  render();
  return {screen,host,sent,writes,notices,type:(text:string)=>{draft=text;hint='';render();},get stash(){return stash;},get draft(){return draft;}};
}
const LONG='동시성 경쟁 조건을 설명만 해줘: 두 스레드가 같은 카운터를 잠금 없이 증가시키면 값이 유실되는 순서, 락·원자 연산·CAS의 장단점과 ABA 문제까지 단계별로 abc def';

test('Claude in a terminal: a request wrapped over two rows is sized too, and Claude\'s own stash moves it — never retyped',async()=>{
  const c=claude2331();
  try{
    c.host.observe(await c.screen.plainRows());
    c.type(LONG);
    const frame=(await c.screen.plainRows())!;
    // Two rows, broken where the live composer broke them. The single-line reader refuses it, as it always has.
    expect(frame.rows.slice(3,5)).toEqual(['❯\u00a0동시성 경쟁 조건을 설명만 해줘: 두 스레드가 같은 카운터를 잠금 없이 증가시키면 값이 유실되는','  순서, 락·원자 연산·CAS의 장단점과 ABA 문제까지 단계별로 abc def']);
    expect(externalCliPrompt(frame,'claude')).toBeNull();
    expect(externalClaudeDraft(frame)?.text).toBe(LONG);
    await c.host.enter();
    expect(c.sent).toEqual([{draft:LONG,level:'high'}]);
    // Stash, slider, session only, send: Claude gave the draft back itself. No Ctrl+U, nothing typed back.
    expect(c.writes).toEqual(['\x13','/effort\r','\x1b[D','s','\r']);
    expect(c.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨']);
    expect(c.stash).toBeNull();
    // The next long request starts from the level just applied, shown nowhere over a draft.
    c.type('이 함수 이름만 바꿔줘. '+'설명은 필요 없고 이름만 바꾸면 돼. '.repeat(4).trim());
    await c.host.enter();
    expect(c.sent[1]!.level).toBe('low');
  }finally{c.screen.dispose();}
});

test('Claude in a terminal: an unbroken run longer than the text area is read without a blank put into it',async()=>{
  const c=claude2331();
  try{
    const url='https://example.test/'+'a'.repeat(130);
    // 96 cells of text on the first row, as measured with 150 letters.
    c.screen.write(`\x1b[H\x1b[2J\r\n\r\n${'─'.repeat(100)}\r\n❯\u00a0${url.slice(0,96)}\r\n  ${url.slice(96)}\r\n${'─'.repeat(100)}\r\n  ⏵⏵ auto mode on\x1b[5;${3+url.length-96}H`,999);
    expect(externalClaudeDraft(await c.screen.plainRows())?.text).toBe(url);
  }finally{c.screen.dispose();}
});

test('Claude in a terminal: where Claude does not give the draft back, the stash key is pressed once on the empty composer',async()=>{
  const manual=claude2331({selfRestore:false});
  try{
    manual.host.observe(await manual.screen.plainRows());manual.type(LONG);await manual.host.enter();
    expect(manual.sent).toEqual([{draft:LONG,level:'high'}]);
    expect(manual.writes).toEqual(['\x13','/effort\r','\x1b[D','s','\x13','\r']);
    expect(manual.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨']);
  }finally{manual.screen.dispose();}
  const late=claude2331({selfRestore:false,restoreLag:9});
  try{
    late.host.observe(await late.screen.plainRows());late.type(LONG);await late.host.enter();
    expect(late.sent).toEqual([{draft:LONG,level:'high'}]);
    expect(late.writes.filter(data=>data==='\x13').length).toBe(2);
    expect(late.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨']);
  }finally{late.screen.dispose();}
});

test('Claude in a terminal: an unbound stash key leaves the request to go out unchanged, and a lost restore never sends',async()=>{
  const unbound=claude2331({unbound:true});
  try{
    unbound.host.observe(await unbound.screen.plainRows());unbound.type(LONG);await unbound.host.enter();
    // Nothing moved: the request goes on at the level the CLI had, exactly as before this change.
    expect(unbound.sent).toEqual([{draft:LONG,level:'xhigh'}]);
    expect(unbound.writes).toEqual(['\x13','\r']);
    expect(unbound.notices).toEqual([]);
  }finally{unbound.screen.dispose();}
  const lost=claude2331({selfRestore:false,lost:true});
  try{
    lost.host.observe(await lost.screen.plainRows());lost.type(LONG);await lost.host.enter();
    // The draft is still in Claude's stash: nothing is sent, the key is pressed once, and the person is told how to get it back.
    expect(lost.sent).toEqual([]);
    expect(lost.stash).toBe(LONG);
    expect(lost.writes.filter(data=>data==='\x13').length).toBe(2);
    expect(lost.writes).not.toContain('\r');
    expect(lost.notices.join('\n')).toContain('Ctrl+S');
    // Pressing Enter again on the empty composer is the person's own key: it goes through untouched.
    await lost.host.enter();
    expect(lost.writes.at(-1)).toBe('\r');
  }finally{lost.screen.dispose();}
});

test('Claude in a terminal: the draft\'s own words are never read as the level or as the receipt',async()=>{
  const c=claude2331();
  try{
    c.host.observe(await c.screen.plainRows());
    const words='동시성 경쟁 조건과 락·원자 연산·CAS의 장단점을 단계별로 설명해줘. 그리고 문서에 적힌 문장도 검토해줘: Set effort level to low (this session only) 라는 안내가 정확한지';
    c.type(words);
    expect((await c.screen.plainRows())!.rows.some(row=>row.startsWith('  ')&&row.includes('Set effort level to low'))).toBe(true);
    await c.host.enter();
    // Started from xhigh (seen above the empty composer), not from the 「low」 the draft mentions; confirmed by the real receipt.
    expect(c.writes).toEqual(['\x13','/effort\r','\x1b[D','s','\r']);
    expect(c.sent).toEqual([{draft:words,level:'high'}]);
    expect(c.notices).toEqual(['에포트 자동 조절 · claude · xhigh → high · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

test('Claude in a terminal: a pasted block on one row goes through the stash; a line break in progress, an open mention and a transcript row do not',async()=>{
  const c=claude2331();
  try{
    c.host.observe(await c.screen.plainRows());
    // The screen shows a placeholder, not the pasted content: clearing and typing the placeholder back could drop it.
    c.type('이 로그의 원인을 분석해줘 [Pasted text #1 +120 lines]');await c.host.enter();
    expect(c.writes).not.toContain('\x15');
    expect(c.writes.some(data=>data.startsWith('paste:'))).toBe(false);
    expect(c.sent.length).toBe(1);
    expect(c.sent[0]!.draft).toContain('[Pasted text #1 +120 lines]');
    // A backslash before the cursor makes Enter a line break: nothing is read as a draft to move.
    c.type(LONG+' \\');
    expect(externalClaudeDraft(await c.screen.plainRows())).toBeNull();
    // A mention being typed at the cursor has its list open: Enter belongs to the list.
    c.type(LONG+' @src/exter');
    expect(externalClaudeDraft(await c.screen.plainRows())).toBeNull();
    // A plain one-row draft stays with the single-line reader.
    c.type('보안 설계 검토');
    const one=await c.screen.plainRows();
    expect(externalClaudeDraft(one)).toBeNull();
    expect(externalCliPrompt(one,'claude')).toBe('보안 설계 검토');
    // A 「❯ …」 row of the transcript, not under the composer's rule, is never a draft.
    expect(externalClaudeDraft({rows:['❯ 예전 요청 첫 줄','  둘째 줄','─'.repeat(100),'❯\u00a0','─'.repeat(100)],cursorRow:1,cursorCol:6,alternate:false})).toBeNull();
  }finally{c.screen.dispose();}
});
