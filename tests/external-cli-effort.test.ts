import {expect,test} from 'bun:test';
import {ExternalCliEffort,claudeTurnRunning,externalClaudeDraft,externalCliPrompt,externalCodexDraft} from '../src/externalCliEffort';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {claudeAgentViewComposer,claudeAgentViewEffortBox,claudeAgentViewModelBox,claudeAgentViewModelCommandListed,claudeAgentViewEffortCommandListed,claudeAgentViewHeader,claudeAgentViewShown,claudeAgentViewTypedCommand,claudeComposerRule} from '../src/claudeAgentView';
import {cliNoticeSpot} from '../src/externalCliStatusLine';
import {effortComposerEmpty} from '../src/workroomEffortRuntime';
import {cliInfoFromScreen} from '../src/workroomCliCommands';
import {externalCliEffortCommand,externalCliEffortLauncher} from '../src/externalCliEffortCommand';
import {externalCliCombinedSubmission,hermesCombinedTerminalSubmission} from '../src/externalCliEffortHost';
import type {EffortFrame} from '../src/workroomEffortRuntime';
import type {WorkroomEffortMode} from '../src/workroomEffortMode';
import {stringWidth} from 'bun';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';

function fixture(text='보안 설계 검토', initial='medium') {
  let draft=text, level=initial, mode:WorkroomEffortMode='auto', active=true, refused=false, allowed=true;
  const writes:string[]=[], notices:string[]=[];
  const frame=():EffortFrame => ({rows:[`model: gpt-6.1-sol ${level}`,'› '+draft,''],cursorRow:1,cursorCol:stringWidth('› '+draft),alternate:false});
  const host=new ExternalCliEffort({agent:'codex',claudeSessionPicker:false,codexDefaultKeys:true,
    mode:()=>mode,active:()=>active,idle:()=>true,allowed:()=>allowed,
    read:async()=>frame(),sleep:async()=>{},notice:m=>notices.push(m),
    write:data=>{writes.push(data);if(data==='\x15')draft='';if(data==='\x1b.'&&!refused)level='high';if(data==='\x1b,'&&!refused)level=level==='xhigh'?'high':'low';},
    paste:async text=>{writes.push('paste:'+text);draft=text;},
  });
  return {host,writes,notices,frame,get draft(){return draft;},get level(){return level;},set mode(v:WorkroomEffortMode){mode=v;},set active(v:boolean){active=v;},set refused(v:boolean){refused=v;},set allowed(v:boolean){allowed=v;}};
}

test('Hermes recognizes complete single-line PTY submissions without splitting raw control sequences',()=>{
  expect(hermesCombinedTerminalSubmission('Resolve the deadlock\r')).toBe('Resolve the deadlock');
  expect(hermesCombinedTerminalSubmission('\x1b[200~Resolve the deadlock\x1b[201~\r')).toBe('Resolve the deadlock');
  for(const data of ['\r','line one\nline two\r','\x1b[B\r','\x1b[200~unfinished\r','line\r\r']){
    expect(hermesCombinedTerminalSubmission(data)).toBeNull();
  }
});

test('a complete native paste plus Enter can size the original non-Hermes request without splitting raw keys',()=>{
  const text='Resolve the deadlock.\nKeep the original input exactly.';
  const paste='\x1b[200~'+text+'\x1b[201~\r';
  for(const agent of ['claude','codex','agy'] as const){
    expect(externalCliCombinedSubmission(agent,paste,true)).toBe(text);
    expect(externalCliCombinedSubmission(agent,paste,false)).toBeNull();
    for(const data of [text+'\r','\x1b[B\r','\x1b[200~incomplete\r','\x1b[200~one\rtwo\x1b[201~\r','\x1b[200~one\x1b[200~two\x1b[201~\r']){
      expect(externalCliCombinedSubmission(agent,data,true)).toBeNull();
    }
  }
});

test('Codex adjusts the exact request without clearing or pasting it before the only Enter',async()=>{
  const f=fixture();await f.host.enter();
  expect(f.level).toBe('high');expect(f.draft).toBe('보안 설계 검토');
  expect(f.writes).toEqual(['\x1b.','\r']);
  expect(f.notices).toEqual(['에포트 자동 조절 · gpt-6.1-sol · medium → high · 이 세션에 적용됨']);
});
test('off and unverified controls leave native input untouched',async()=>{
  for(const mode of ['off','auto'] as const){const f=fixture();f.mode=mode;if(mode==='auto')f.allowed=false;await f.host.enter();expect(f.writes).toEqual(['\r']);}
});
test('recommend mode gives advice without native settings writes',async()=>{
  const f=fixture();f.mode='recommend';await f.host.enter();expect(f.writes).toEqual(['\r']);expect(f.notices[0]).toContain('high');
});
test('auto re-evaluates manual xhigh; OFF keeps it fixed',async()=>{
  const high=fixture('오타 수정','xhigh');await high.host.enter();expect(high.level).toBe('low');
  expect(high.writes).toEqual(['\x1b,','\x1b,','\r']);
  const fixed=fixture('오타 수정','xhigh');fixed.mode='off';await fixed.host.enter();expect(fixed.writes).toEqual(['\r']);expect(fixed.level).toBe('xhigh');
  const command=fixture('/model');await command.host.enter();expect(command.writes).toEqual(['\r']);
});
test('an unconfirmed native setting restores the draft and does not replay Enter',async()=>{
  const f=fixture();f.refused=true;await f.host.enter();expect(f.draft).toBe('보안 설계 검토');
  expect(f.writes).not.toContain('\r');expect(f.notices.length).toBeGreaterThan(0);
  expect(f.notices.join()).not.toContain('이 세션에 적용됨');
  await f.host.enter();expect(f.writes.at(-1)).toBe('\r');
});
test('a changed mode is read for every subsequent external request',async()=>{
  const f=fixture();f.mode='off';await f.host.enter();f.mode='auto';await f.host.enter();expect(f.level).toBe('high');
});
test('partial, wrapped, multiline, approval and mid-line input are never removed',()=>{
  const f=fixture();expect(externalCliPrompt(f.frame())).toBe('보안 설계 검토');
  expect(externalCliPrompt({...f.frame(),cursorCol:3})).toBeNull();
  expect(externalCliPrompt({...f.frame(),rows:['model: gpt-6.1-sol medium','› first','second']})).toBeNull();
  expect(externalCliPrompt({...f.frame(),rows:['Do you want to proceed?','1. Yes','2. No']})).toBeNull();
});
test('Codex keeps a visible multiline draft and its middle cursor intact while adjusting effort',async()=>{
  let level='medium';const writes:string[]=[];
  const read=async():Promise<EffortFrame>=>({rows:[`model: gpt-6.1-sol ${level}`,'› 다음 보안 설계의','  권한 격리를 검토해줘',''],cursorRow:1,cursorCol:8,alternate:false});
  const original=await read(),draft=externalCodexDraft(original);expect(draft?.text).toBe('다음 보안 설계의\n권한 격리를 검토해줘');
  const host=new ExternalCliEffort({agent:'codex',codexDefaultKeys:true,claudeSessionPicker:false,mode:()=> 'auto',active:()=>true,idle:()=>true,allowed:()=>true,
    read,write:data=>{writes.push(data);if(data==='\x1b.')level='high';},paste:async()=>{throw Error('must not paste');},notice:()=>{},sleep:async()=>{}});
  await host.enter();expect(writes).toEqual(['\x1b.','\r']);expect(draft?.stable(await read())).toBe(true);
  expect(draft?.stable({...original,cursorCol:9})).toBe(false);
  expect(draft?.stable({...original,rows:[original.rows[0]!,'› 다른 요청',original.rows[2]!, '']})).toBe(false);
});
test('a Codex draft changed during the native setting write is never submitted',async()=>{
  const f=fixture();let level='medium',changed=false;const writes:string[]=[],notices:string[]=[];
  const host=new ExternalCliEffort({agent:'codex',codexDefaultKeys:true,claudeSessionPicker:false,mode:()=> 'auto',active:()=>true,idle:()=>true,allowed:()=>true,
    read:async()=>({...f.frame(),rows:[`model: gpt-6.1-sol ${level}`,changed?'› 다른 요청':'› 보안 설계 검토','']}),
    write:data=>{writes.push(data);level='high';changed=true;},paste:async()=>{throw Error('must not paste');},notice:m=>notices.push(m),sleep:async()=>{}});
  await host.enter();expect(writes).toEqual(['\x1b.']);expect(notices).toHaveLength(1);
});
test.each([false,true])('Claude uses the session-only pair before the original external submission (wrapped: %s)',async wrapped=>{
  const pending=wrapped?'Resolve the deadlock\nwithout weakening the draft guard':'Resolve the deadlock';
  const rule='─'.repeat(100);
  const levels=['low','medium','high'];
  const writes:string[]=[],notices:string[]=[],submitted:string[]=[];
  let draft=pending,stash='',picker=false,applied=false,index=0,effort=1;
  const read=async():Promise<EffortFrame>=>{
    if(picker)return {rows:['Select model','Your pick is the default for new sessions.',
      `${index===0?'❯':' '} 1. Sonnet ✔  Sonnet 5.5 · Routine`,
      `${index===1?'❯':' '} 2. Opus  Opus 5.5 · Larger review`,
      `◐ ${levels[effort]} effort (default) ←/→ to adjust`,
      's to use this session only · Enter to save · Esc to cancel'],cursorRow:6,cursorCol:0,alternate:false};
    const model=applied?'Opus 5.5':'Sonnet 5.5';
    const shown=`⎿ Set model to ${model} for this session only with ${applied?'high':'medium'} effort`;
    const draftRows=draft.split('\n').map((line,i)=>(i?'  ':'❯ ')+line);
    return {rows:[shown,rule,...draftRows,rule],cursorRow:1+draftRows.length,cursorCol:stringWidth(draftRows.at(-1)!),alternate:false};
  };
  const control=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,
    mode:()=> 'auto',modelAuto:()=>true,active:()=>true,idle:()=>true,allowed:()=>true,read,sleep:async()=>{},notice:message=>notices.push(message),
    write:value=>{
      writes.push(value);
      if(value==='\x13'){[draft,stash]=[stash,draft];return;}
      if(value==='\x15'){draft='';return;}
      if(value==='/model'){draft=value;return;}
      if(value==='\r'){
        if(draft==='/model'){draft='';picker=true;return;}
        submitted.push(draft);return;
      }
      if(!picker)throw Error('Unexpected key outside the model picker');
      if(value==='\x1b[B')index++;
      else if(value==='\x1b[C')effort++;
      else if(value==='s'){picker=false;applied=true;draft=stash;stash='';}
      else throw Error('Unexpected key in the model picker');
    },
    paste:async value=>{draft=value;},
  });
  await control.enter();
  expect(writes).toEqual([wrapped?'\x13':'\x15','/model','\r','\x1b[B','\x1b[C','s','\r']);
  expect(submitted).toEqual([pending]);
  expect(notices).toEqual(['모델·에포트 자동 조절 · Sonnet 5.5 / medium → Opus 5.5 / high · 이 세션의 다음 요청부터']);
});

test.each([
  {resultingEffort:'high',classic:false},
  {resultingEffort:'medium',classic:false},
  {resultingEffort:'high',classic:true},
])('Hermes only submits an external draft after the native pair is verified (%o)',async ({resultingEffort,classic})=>{
  const pending='Resolve the deadlock';
  const modelCommand='/model claude-opus-5-5 --provider anthropic --session --reasoning high';
  let draft=pending,model='claude-sonnet-5-5',effort='medium',rows:string[]=[],quiet=classic;
  const writes:string[]=[],submitted:string[]=[],notices:string[]=[];
  const control=new ExternalCliEffort({
    agent:'hermes',claudeSessionPicker:false,codexDefaultKeys:false,hermesSessionModelEffort:true,
    mode:()=> 'auto',modelAuto:()=>true,active:()=>true,idle:()=>quiet,allowed:()=>true,sleep:async()=>{},
    hermesModelForEffort:(current,level)=>current==='claude-sonnet-5-5'&&level==='high'
      ?{model:'claude-opus-5-5',modelId:'claude-opus-5-5',provider:'anthropic'}:null,
    read:async()=>({rows:[...rows,`⚕ ${model} │ ctx`,...(classic?[]:[' ─ ready │ Hermes']),'────────','❯ '+draft,'────────'],
      cursorRow:rows.length+(classic?2:3),cursorCol:2+draft.length,alternate:!classic}),
    write:data=>{
      writes.push(data);
      if(data==='\x15'){draft='';return;}
      if(data!=='\r'){draft=data;quiet=false;return;}
      if(draft==='/status '){
        rows=['Hermes CLI Status','Session ID: 20261126_105444_0c3117',`Model: ${model} (anthropic)`,
          `Reasoning: ${effort} (display: off)`,'Agent Running: No'];
      }else if(draft===modelCommand){
        model='claude-opus-5-5';effort=resultingEffort;rows=[`✓ Model switched: ${model}`];
      }else submitted.push(draft);
      draft='';
    },
    paste:async value=>{draft=value;},
    notice:message=>notices.push(message),
  });
  await control.enter();
  const configuration=['\x15','/status ','\r',modelCommand,'\r','/status ','\r'];
  if(resultingEffort==='high'){
    expect(writes).toEqual([...configuration,'\r']);
    expect(submitted).toEqual([pending]);
    expect(notices[0]).toContain('claude-sonnet-5-5 / medium → claude-opus-5-5 / high');
  }else{
    expect(writes).toEqual(configuration);
    expect(submitted).toEqual([]);
    expect(draft).toBe(pending);
    expect(notices[0]).toContain('요청한 에포트');
  }
});

test.skipIf(process.platform === 'win32')('POSIX command builder quotes every boundary and preserves native permissions',async()=>{
  const result=externalCliEffortCommand({agent:'codex',executable:'/some path/codex',command:"'/some path/codex' --dangerously-bypass-approvals-and-sandbox",appDataDir:"/tmp/owner's data",launcher:['/tmp/bun','/source/api-sidecar-entry.ts'],platform:'darwin'});
  // The shell returns argv as data; it does not execute the native CLI or any generated path.
  const script=result.replace("'/tmp/bun'", "printf '%s\\n'");
  const p=Bun.spawn(['/bin/sh','-c',script],{stdout:'pipe'});
  const args=(await new Response(p.stdout).text()).trim().split('\n');expect(await p.exited).toBe(0);
  expect(args).toEqual(['/source/api-sidecar-entry.ts','--agentstoz-effort-cli','codex','/some path/codex',"'/some path/codex' --dangerously-bypass-approvals-and-sandbox"]);
});
test('unsupported external CLI hosts keep the original native command',()=>{
  for(const platform of ['linux','win32'] as const){
    expect(externalCliEffortCommand({agent:'codex',executable:'codex',command:'codex --native-option',appDataDir:'/unused',launcher:['bun'],platform})).toBe('codex --native-option');
  }
});

test.skipIf(process.platform !== 'darwin')('the standalone host rechecks a visible supported Codex model after an unsupported configured model',async()=>{
  const root=mkdtempSync(join(tmpdir(),'atz-external-effort-'));
  const appData=join(root,'app-data'),bin=join(root,'codex.ts');mkdirSync(appData);
  mkdirSync(join(root,'.codex'));
  writeFileSync(join(root,'.codex','config.toml'),'model = "unsupported-test-model"\n');
  writeFileSync(join(root,'.env'),'ATZ_EFFORT_SENTINEL=unexpected\n');
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'@openai/codex',version:'0.163.0'}));
  writeFileSync(bin,`process.stdin.setRawMode(true);let draft='',level='medium';const draw=()=>process.stdout.write('\\x1b[2J\\x1b[Hmodel: gpt-6.1-sol '+level+'\\r\\n› '+draft+'\\x1b[K');process.stdin.on('data',bytes=>{const text=bytes.toString();if(text==='\\x15')draft='';else if(text==='\\x1b.')level='high';else if(text==='\\x1b,')level='low';else if(text==='\\r'){process.stdout.write('\\r\\nRECEIPT:'+JSON.stringify({draft,level,unexpected:process.env.ATZ_EFFORT_SENTINEL})+'\\r\\n');process.exit(0);}else draft+=text;draw();});draw();`);
  let output='';
  const binary=process.env.ATZ_EFFORT_HOST_TEST_BINARY;
  const launcher=externalCliEffortLauncher(binary??process.execPath,resolve(import.meta.dir,'..'),!!binary);
  const child=(Bun.spawn as any)([...launcher,'--agentstoz-effort-cli','codex',bin,`'${process.execPath}' --no-env-file '${bin}'`],{
    cwd:root,env:{...process.env,HOME:root,CODEX_HOME:join(root,'.codex'),APP_DATA_DIR:appData},
    terminal:{cols:100,rows:28,data(_pty:unknown,bytes:Uint8Array){output+=new TextDecoder().decode(bytes);}},
  });
  const until=async(predicate:()=>boolean)=>{const end=Date.now()+7000;while(!predicate()){if(Date.now()>end)throw Error('PTY timeout: '+output.slice(-700));await Bun.sleep(20);}};
  try{
    await until(()=>output.includes('model: gpt-6.1-sol medium'));
    child.terminal.write('보안 설계 검토');await until(()=>output.includes('› 보안 설계 검토'));
    child.terminal.write('\r');await until(()=>output.includes('RECEIPT:'));
    expect(await child.exited).toBe(0);
    expect(output).toContain('RECEIPT:{"draft":"보안 설계 검토","level":"high"}');
  }finally{child.kill();child.terminal.close();rmSync(root,{recursive:true,force:true});}
},15000);

/**
 * The Herdr app (src/herdrAppLaunch.ts) recognises an agent by the status the program itself reports, OSC 7501 (herdr-core
 * 0.1.22 `--help`: 「Status comes from the program's OSC 7501」; Claude Code probes for it). Its launch now runs the agent in this
 * host, so the probe has to reach the outer terminal and the terminal's answer has to reach the CLI, both byte for byte.
 */
test.skipIf(process.platform !== 'darwin')('the standalone host passes an OSC 7501 status probe, its answer and the report through unchanged',async()=>{
  const root=mkdtempSync(join(tmpdir(),'atz-external-effort-osc-'));
  const appData=join(root,'app-data'),bin=join(root,'codex.ts');mkdirSync(appData);mkdirSync(join(root,'.codex'));
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'@openai/codex',version:'0.163.0'}));
  writeFileSync(bin,`process.stdin.setRawMode(true);let got='';process.stdout.write('\\x1b]7501;?\\x1b\\\\model: gpt-6.1-sol medium\\r\\n› ');process.stdin.on('data',bytes=>{got+=bytes.toString('latin1');if(got.includes('\\x1b\\\\')){process.stdout.write('\\x1b]7501;app=codex;state=idle\\x1b\\\\\\r\\nGOT:'+JSON.stringify(got)+'\\r\\n');process.exit(0);}});`);
  let output='';
  const launcher=externalCliEffortLauncher(process.execPath,resolve(import.meta.dir,'..'),false);
  const child=(Bun.spawn as any)([...launcher,'--agentstoz-effort-cli','codex',bin,`'${process.execPath}' --no-env-file '${bin}'`],{
    cwd:root,env:{...process.env,HOME:root,CODEX_HOME:join(root,'.codex'),APP_DATA_DIR:appData},
    terminal:{cols:100,rows:28,data(_pty:unknown,bytes:Uint8Array){output+=new TextDecoder('latin1').decode(bytes);}},
  });
  const until=async(predicate:()=>boolean)=>{const end=Date.now()+7000;while(!predicate()){if(Date.now()>end)throw Error('PTY timeout: '+JSON.stringify(output.slice(-400)));await Bun.sleep(20);}};
  const answer='\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\';
  try{
    await until(()=>output.includes('\x1b]7501;?\x1b\\'));
    child.terminal.write(answer);
    await until(()=>output.includes('GOT:'));
    expect(output).toContain('\x1b]7501;app=codex;state=idle\x1b\\');
    expect(JSON.parse(output.slice(output.indexOf('GOT:')+4).split('\r\n')[0]!)).toBe(answer);
    expect(await child.exited).toBe(0);
  }finally{child.kill();child.terminal.close();rmSync(root,{recursive:true,force:true});}
},15000);

/**
 * Claude Code 2.1.346's Agent View (`claude agents`, what 「Claude 실행」 opens after `claude --bg` on macOS), as captured
 * live on 2026-12-12 (isolated tmux, 110×40, Opus 5.5, a scratch folder). Every row below is a captured pane row: the
 * header 「New sessions: Opus 5.5 · high effort · …」, the dispatch composer 「❯ describe a task for a new session」 between
 * plain rules (placeholder grey, cursor right after 「❯ 」), the slash menu ABOVE the upper rule, Agent View's own `/effort`
 * box (cursor hidden on the marked row; Escape closes it and leaves the composer empty), the receipt 「Effort set to low for
 * new sessions from this window (not saved)」, the reply box of an existing session and a pasted block. Ctrl+S here
 * switches views: the simulator records it, and every test below expects it never pressed.
 */
const AV_COLS=110,AV_ROWS=40,AV_RULE='─'.repeat(AV_COLS);
const avHeader=(level:string,model='Opus 5.5')=>`▝▜██████▀  New sessions: ${model} · ${level} effort · ~/Library/Caches/atz-work-1212/realtest/agentview-lane/proj`;
// Agent View's own `/model` (real run 2026-12-13, 2.1.346, tmux 110×40, realtest/turnhold/av-3-model.txt, av-4-modelbox.txt):
// the slash menu lists Agent View's row first and the session's `/model` (which can save a default) under it.
const AV_MODEL_MENU=['  ❯ /model                           model · Set model for new sessions from this window (not saved)',
  '    /model                           command · Switch model (currently Opus 5.5)'];
const AV_MODEL_ITEMS=['opus · For complex work and everyday tasks','fable · For your toughest challenges','sonnet · Most efficient for simpler tasks',
  'haiku · Fastest for quick answers','claude-fable-5-1 · For your toughest challenges','claude-haiku-4-5-20251001 · Fastest for quick answers',
  'claude-sonnet-5 · Most efficient for simpler tasks'];
/** Choosing a model puts the header's level back to that model's default (measured: Sonnet → medium, Opus → high). */
const AV_MODELS:Record<string,{name:string;level:string}>={opus:{name:'Opus 5.5',level:'high'},sonnet:{name:'Sonnet 5.5',level:'medium'},fable:{name:'Fable 5.2',level:'high'},haiku:{name:'Haiku 5.5',level:'medium'}};
const AV_HINT=['  A different way to work with Claude: hand off a bigger task than you would chat through, and Claude','  organizes it in the sections above so you know when it needs you.'];
const AV_MENU='  ❯ /effort                          command · Set effort for new sessions from this window (not saved)';
const AV_ITEMS=['low','medium','high','xhigh','max','default · Reset to configured default'];
const avBoxLine=(text:string)=>('│ '+text).padEnd(AV_COLS-1)+'│';

function agentView(options:{level?:string;arrows?:boolean;opens?:boolean;sets?:boolean;rebound?:boolean;model?:string;modelAuto?:boolean;sessionModelMarked?:boolean}={}){
  const screen=new AiTerminalScreen(AV_COLS,AV_ROWS);
  let level=options.level??'high',draft='',pasted=false,box:number|null=null,modelBox:number|null=null,reply=false,footer='  ? for shortcuts',seq=0,mode:WorkroomEffortMode='auto';
  let model=options.model??'Opus 5.5';
  const writes:string[]=[],notices:string[]=[],statuses:string[]=[],created:{request:string;level:string;model?:string}[]=[];
  const render=()=>{
    const rows=['',' ▐▛███▛█   Claude Code v2.1.346',avHeader(level,model),created.length?` ▝▝   ▝▝   ${created.length} working`:' ▝▝   ▝▝   nothing running','','  Needs input'];
    if(created.length)rows.push(`❯ ✽ ok reply      Replied with the word 'ok' as requested.${' '.repeat(50)}5s`);
    while(rows.length<AV_ROWS)rows.push('');
    let cursor:[number,number],hidden=false;
    if(modelBox!==null){
      const lines=['╭'+'─'.repeat(AV_COLS-2)+'╮',avBoxLine('Model'),avBoxLine('for new sessions from this window · not saved'),
        ...AV_MODEL_ITEMS.map((item,index)=>avBoxLine(`${index===modelBox?'❯':' '} ${item}`)),avBoxLine('  ↓ 7 more'),avBoxLine(''),
        avBoxLine('↑/↓ to navigate · enter to select · esc to close'),'╰'+'─'.repeat(AV_COLS-2)+'╯'];
      rows.splice(AV_ROWS-lines.length,lines.length,...lines);
      cursor=[AV_ROWS-lines.length+3+modelBox,2];hidden=true;
    }else if(box!==null){
      const lines=['╭'+'─'.repeat(AV_COLS-2)+'╮',avBoxLine('Effort'),avBoxLine('for new sessions from this window · not saved'),
        ...AV_ITEMS.map((item,index)=>avBoxLine(`${index===box?'❯':' '} ${item}`)),avBoxLine(''),avBoxLine('↑/↓ to navigate · enter to select · esc to close'),'╰'+'─'.repeat(AV_COLS-2)+'╯'];
      rows.splice(AV_ROWS-lines.length,lines.length,...lines);
      cursor=[AV_ROWS-lines.length+3+box,2];hidden=true;
    }else if(reply){
      rows.splice(33,7,AV_HINT[0]!,'╭'+'─'.repeat(AV_COLS-2)+'╮',avBoxLine("Replied with the word 'ok' as requested."),avBoxLine(''),avBoxLine('❯ reply'),'╰'+'─'.repeat(AV_COLS-2)+'╯','  enter to open · space to close · ctrl+x to remove');
      cursor=[37,4];
    }else{
      // A typed request wraps at column 0 (measured); a pasted block is one placeholder row.
      const full='❯ '+(pasted?'[Pasted text #1 +3 lines]':draft),lines:string[]=[];
      for(let rest=full;rest||!lines.length;rest=rest.slice(AV_COLS))lines.push(rest.slice(0,AV_COLS));
      const top=AV_ROWS-2-lines.length;
      rows[AV_ROWS-1]=draft==='/effort'||draft==='/model'?'':pasted?'  enter to create · paste again to expand · esc twice to clear':draft?'  enter to create · esc twice to clear · ctrl+f to find':footer;
      rows[AV_ROWS-2]=AV_RULE;
      lines.forEach((line,index)=>{rows[top+index]=index===0&&!draft&&!pasted?'❯ \x1b[38;5;102mdescribe a task for a new session\x1b[0m':line;});
      rows[top-1]=AV_RULE;rows[top-2]='';
      if(draft==='/effort')rows[top-3]=AV_MENU;
      else if(draft==='/model'){
        const menu=options.sessionModelMarked?[AV_MODEL_MENU[0]!.replace('❯',' '),AV_MODEL_MENU[1]!.replace('    /model','  ❯ /model')]:AV_MODEL_MENU;
        rows[top-4]=menu[0]!;rows[top-3]=menu[1]!;
      }else{rows[top-4]=AV_HINT[0]!;rows[top-3]=AV_HINT[1]!;}
      cursor=draft||pasted?[top+lines.length-1,stringWidth(lines.at(-1)!)]:[top,2];
    }
    screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${cursor[0]+1};${cursor[1]+1}H${hidden?'\x1b[?25l':'\x1b[?25h'}`,++seq);
  };
  const input=(data:string)=>{
    writes.push(data);
    if(modelBox!==null){
      if(data==='\x1b'){modelBox=null;draft='';}
      else if(data==='\x1b[A')modelBox=Math.max(0,modelBox-1);
      else if(data==='\x1b[B')modelBox=Math.min(AV_MODEL_ITEMS.length-1,modelBox+1);
      else if(data==='\r'){
        const alias=AV_MODEL_ITEMS[modelBox]!.split(' ')[0]!,chosen=AV_MODELS[alias];
        if(options.sessionModelMarked)throw Error('the session /model picker would save a default');
        if(chosen){model=chosen.name;level=chosen.level;footer=`  Model set to ${alias} for new sessions from this window (not saved)`;}
        modelBox=null;draft='';
      }
    }else if(box!==null){
      if(data==='\x1b'){box=null;draft='';}
      else if(data==='\x1b[A'&&options.arrows!==false)box=Math.max(0,box-1);
      else if(data==='\x1b[B'&&options.arrows!==false)box=Math.min(AV_ITEMS.length-1,box+1);
      else if(data==='\r'){
        const picked=AV_ITEMS[box]!.split(' ')[0]!;
        if(options.sets!==false&&picked!=='default'){level=picked;footer=`  Effort set to ${level} for new sessions from this window (not saved)`;}
        box=null;draft='';
      }
    }else if(data==='\x15'){if(!options.rebound){draft='';pasted=false;}}
    else if(data==='\r'){
      if(draft==='/effort'){if(options.opens!==false)box=AV_ITEMS.indexOf(level);}
      else if(draft==='/model'){if(options.sessionModelMarked)throw Error('the session /model picker would save a default');modelBox=AV_MODEL_ITEMS.findIndex(item=>AV_MODELS[item.split(' ')[0]!]?.name===model);}
      else if(reply)reply=false;
      else if(draft||pasted){created.push({request:pasted?'[Pasted text #1 +3 lines]':draft,level,...(options.modelAuto!==undefined?{model}:{})});draft='';pasted=false;footer='  enter to open · space to reply · ctrl+x to remove · ? for shortcuts';}
    }else if(data!=='\x13'&&data!=='\x1b')draft+=data;
    render();
  };
  const host=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,mode:()=>mode,allowed:()=>true,
    ...(options.modelAuto!==undefined?{modelAuto:()=>options.modelAuto!}:{}),
    active:()=>true,idle:()=>false,write:input,sleep:async()=>{},escape:async()=>input('\x1b'),
    notice:m=>notices.push(m),status:m=>statuses.push(m),read:()=>screen.plainRows(),
    paste:async text=>{writes.push('paste:'+text);draft+=text;render();}});
  screen.write('\x1b[?1049h',++seq);render();
  return {screen,host,writes,notices,statuses,created,read:()=>screen.plainRows(),
    get level(){return level;},get draft(){return draft;},set mode(value:WorkroomEffortMode){mode=value;},
    type:(text:string)=>{draft=text;render();},pasteBlock:()=>{pasted=true;render();},openReply:()=>{reply=true;render();}};
}

test('Agent View 2.1.346: the header, the dispatch composer, the box, the slash menu and the notice row are read from captured rows only',async()=>{
  const v=agentView();
  try{
    const empty=(await v.read())!;
    expect(empty.alternate).toBe(true);
    expect(claudeAgentViewShown(empty)).toBe(true);
    expect(claudeAgentViewHeader(empty.rows)).toEqual({model:'Opus 5.5',effort:'high'});
    expect(claudeAgentViewComposer(empty)).toEqual({kind:'empty',rule:36});
    // The same rows on the main screen, or the header quoted further down, are not Agent View.
    expect(claudeAgentViewShown({...empty,alternate:false})).toBe(false);
    expect(claudeAgentViewHeader(['','','','','','','','','  '+avHeader('low')])).toBeNull();
    expect(cliNoticeSpot('claude',empty,AV_COLS)).toEqual({row:36,col:1});
    v.type('fix the readme typo');
    const typed=(await v.read())!;
    expect(typed.cursorCol).toBe(21);
    expect(claudeAgentViewComposer(typed)).toEqual({kind:'draft',text:'fix the readme typo',movable:true,rule:36});
    v.type('/effort');
    const menu=(await v.read())!;
    expect(menu.rows[34]).toBe(AV_MENU);
    expect(claudeAgentViewEffortCommandListed(menu)).toBe(true);
    expect(claudeAgentViewTypedCommand(menu)).toBe('/effort');
    await v.host.enter(); // the person's own `/effort`: passed on, so Agent View opens its box
    const box=(await v.read())!;
    expect(box.cursorHidden).toBe(true);
    expect(claudeAgentViewEffortBox(box)).toEqual({levels:['low','medium','high','xhigh','max','default'],marked:2});
    expect(claudeAgentViewComposer(box)).toBeNull();
    expect(cliNoticeSpot('claude',box,AV_COLS)).toBeNull();
    expect(v.writes).toEqual(['\r']);
  }finally{v.screen.dispose();}
});

test('Agent View: a typo request lowers the next session from high to low before it is created, every step read back from the screen',async()=>{
  const v=agentView();
  try{
    v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    expect(v.writes).toEqual(['\x15','/effort','\r','\x1b[A','\x1b[A','\r','paste:README 오타 하나만 고쳐줘','\r']);
    expect(v.created).toEqual([{request:'README 오타 하나만 고쳐줘',level:'low'}]);
    expect(claudeAgentViewHeader((await v.read())!.rows)?.effort).toBe('low');
    expect(v.notices).toEqual(['에포트 자동 조절 · Agent View 새 세션 · Opus 5.5 · high → low · 이 창에서 만드는 새 세션에 적용(저장 안 됨)']);
    // The next request at the level it needs is created as typed, with a sign.
    v.type('fix the readme typo');await v.host.enter();
    expect(v.created.at(-1)).toEqual({request:'fix the readme typo',level:'low'});
    expect(v.statuses).toEqual(['에포트 자동 · low 유지']);
    expect(v.writes).not.toContain('\x13');
  }finally{v.screen.dispose();}
});

test('Agent View: a security review raises the next session from low to high — never past high outside a Workroom',async()=>{
  const v=agentView({level:'low'});
  try{
    v.type('보안 설계 검토만 하고 ok 한 단어로 답해줘');await v.host.enter();
    expect(v.writes).toEqual(['\x15','/effort','\r','\x1b[B','\x1b[B','\r','paste:보안 설계 검토만 하고 ok 한 단어로 답해줘','\r']);
    expect(v.created).toEqual([{request:'보안 설계 검토만 하고 ok 한 단어로 답해줘',level:'high'}]);
    const max=agentView({level:'max'});
    try{
      max.type('보안 설계 검토만 하고 ok 한 단어로 답해줘');await max.host.enter();
      expect(max.created).toEqual([{request:'보안 설계 검토만 하고 ok 한 단어로 답해줘',level:'high'}]);
    }finally{max.screen.dispose();}
  }finally{v.screen.dispose();}
});

test('Agent View: a pasted block, a wrapped request, the reply box, an empty composer and the person\'s own /effort go out as they are',async()=>{
  const pasted=agentView();
  try{
    pasted.pasteBlock();
    expect(claudeAgentViewComposer(await pasted.read())).toEqual({kind:'draft',text:'[Pasted text #1 +3 lines]',movable:false,why:'pasted',rule:36});
    await pasted.host.enter();
    expect(pasted.writes).toEqual(['\r']);
    expect(pasted.created).toEqual([{request:'[Pasted text #1 +3 lines]',level:'high'}]);
    expect(pasted.statuses).toEqual(['에포트 자동 · 붙여넣은 내용은 화면에서 읽을 수도 옮길 수도 없어 high 그대로 보냈습니다']);
  }finally{pasted.screen.dispose();}
  const wrapped=agentView();
  try{
    const long='Fix the typo in the README file and then reply with the single word ok so that I know the change is done and nothing else is left to do now';
    wrapped.type(long);
    expect(claudeAgentViewComposer(await wrapped.read())).toMatchObject({kind:'draft',movable:false,why:'wrapped'});
    await wrapped.host.enter();
    expect(wrapped.writes).toEqual(['\r']);
    expect(wrapped.created).toEqual([{request:long,level:'high'}]);
    expect(wrapped.statuses).toEqual(['에포트 자동 · 여러 줄 요청은 바꿀 수 없어 high 그대로 보냈습니다 (요청 판정 low)']);
  }finally{wrapped.screen.dispose();}
  const others=agentView();
  try{
    others.openReply();
    expect(claudeAgentViewComposer(await others.read())).toBeNull();
    await others.host.enter(); // a reply to an existing session
    await others.host.enter(); // an empty composer: Enter opens the selected session
    expect(others.writes).toEqual(['\r','\r']);
    expect(others.created).toEqual([]);
  }finally{others.screen.dispose();}
});

test('Agent View: off sends as typed, recommend only advises, and the same request decides again once auto is back',async()=>{
  const v=agentView();
  try{
    v.mode='off';v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    v.mode='recommend';v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    expect(v.writes).toEqual(['\r','\r']);
    expect(v.created.map(item=>item.level)).toEqual(['high','high']);
    expect(v.notices).toEqual(['권장 에포트: low · 현재 high (Agent View 새 세션)']);
    v.mode='auto';v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    expect(v.created.at(-1)).toEqual({request:'README 오타 하나만 고쳐줘',level:'low'});
  }finally{v.screen.dispose();}
});

test('Agent View: a box that never opens, a marker that does not move or a header that does not confirm stops the dispatch and puts the request back',async()=>{
  const request='README 오타 하나만 고쳐줘';
  for(const [options,reason,escaped] of [
    [{opens:false},'에포트 선택 상자를 확인하지 못했습니다',false],
    [{arrows:false},'선택 상자의 표시가 예상대로 움직이지 않았습니다',true],
    [{sets:false},'머리말에서 low를 확인하지 못했습니다',false],
  ] as const){
    const v=agentView(options);
    try{
      v.type(request);await v.host.enter();
      expect(v.created).toEqual([]);
      expect(v.draft).toBe(request);
      expect(claudeAgentViewComposer(await v.read())).toEqual({kind:'draft',text:request,movable:true,rule:36});
      expect(v.writes.filter(write=>write==='\x1b').length).toBe(escaped?1:0);
      expect(v.writes.at(-1)).toBe('paste:'+request);
      expect(v.writes).not.toContain('\x13');
      expect(v.notices).toEqual([`Agent View 새 세션 단계를 바꾸지 못해 요청을 보내지 않았습니다 (${reason}). 요청은 입력칸에 그대로 있습니다 — 확인한 뒤 Enter를 눌러 주세요.`]);
      // The person's next Enter on that same request goes out as it is.
      await v.host.enter();
      expect(v.writes.at(-1)).toBe('\r');
      expect(v.created).toEqual([{request,level:'high'}]);
    }finally{v.screen.dispose();}
  }
});

test('Agent View: a rebound Ctrl+U that leaves the request in place sends it unchanged, with a sign',async()=>{
  const v=agentView({rebound:true});
  try{
    v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    expect(v.writes).toEqual(['\x15','\r']);
    expect(v.created).toEqual([{request:'README 오타 하나만 고쳐줘',level:'high'}]);
    expect(v.statuses).toEqual(['에포트 자동 · 입력칸을 비우지 못해 high 그대로 보냈습니다 (요청 판정 low)']);
  }finally{v.screen.dispose();}
});

/** A session opened from Agent View (Enter on its empty composer), as captured: the session's own screen in the same process. */
const OPENED=['',' ▐▛███▛█   Claude Code v2.1.346','▝▜██████▀  Opus 5.5 with low effort · Claude Ultra',
  ' ▝▝   ▝▝   @claude · ~/Library/Caches/atz-work-1212/realtest/agentview-lane/proj','',
  '⚠ Agent descriptions are over the 15.0k-token limit (~19.4k tokens) · ask Claude to trim agent descriptions in','  .claude/agents/','',
  '❯ Reply with just the word ok.','','⏺ ok','','✻ Sautéed for 24s · done 11:09 PM','',
  '※ recap: You asked me to reply with just the word "ok," and I did. Nothing else is pending, so the next step',
  '  is yours: send me a task whenever you\'re ready. (turn off recaps in /config)'];
const OPENED_RULE='─'.repeat(99)+' ok reply ─';

test('a session opened from Agent View is a normal Claude session: no Agent View header, its level on the banner, its named rule read as the composer rule',()=>{
  const rows=(composer:string[],footer:string[])=>{const out=[...OPENED];while(out.length<AV_ROWS-composer.length-2-footer.length)out.push('');return [...out,OPENED_RULE,...composer,AV_RULE,...footer];};
  const idle=rows(['❯ '],['  proj[master]','  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents']);
  const frame={rows:idle,cursorRow:AV_ROWS-4,cursorCol:2,alternate:true};
  expect(claudeComposerRule(OPENED_RULE)).toBe(true);
  expect(claudeComposerRule(AV_RULE)).toBe(true);
  expect(claudeComposerRule('──── a sentence that is not a rule')).toBe(false);
  expect(claudeAgentViewShown(frame)).toBe(false);
  expect(cliInfoFromScreen('claude',idle)).toMatchObject({effort:'low',model:'Opus 5.5'});
  expect(claudeTurnRunning(frame)).toBe(false);
  expect(effortComposerEmpty({...frame,dimmedCursorTail:true,rows:idle.map((row,index)=>index===AV_ROWS-4?'❯ try "fix the readme typo"':row)},'claude')).toBe(true);
  // Every row to the bottom is the session's: the notice goes right of 「  proj[master]」, never over the composer's rules.
  expect(cliNoticeSpot('claude',frame,AV_COLS)).toEqual({row:AV_ROWS-1,col:17});
  // Its `/effort` slider (captured) holds no composer: no spot, so nothing is drawn into it.
  const slider=[...OPENED.slice(0,8),...Array(21).fill(''),
    '▔'.repeat(79)+' ctrl+y to paste deleted text ▔','  Effort','','                        Faster                             Smarter',
    '                        ─▲────────────────────────────────────────      Ultracode  off',
    '                        low     medium     high     xhigh      max      tab to toggle','',
    '                               ~0.7x the estimated cost of medium (the default)','','',
    '  ←/→ to adjust · s to use this session only · enter to save · esc to cancel'];
  expect(cliNoticeSpot('claude',{rows:slider,cursorRow:39,alternate:true},AV_COLS)).toBeNull();
  const two=rows(['❯ first row of a request','  second row of it'],['  proj[master]','']);
  const held=externalClaudeDraft({rows:two,cursorRow:AV_ROWS-4,cursorCol:stringWidth('  second row of it'),alternate:true});
  expect(held?.text).toBe('first row of a request second row of it');
});

test('F7 (real run 2026-12-13): 「모델 자동」 in Agent View — Agent View\'s own /model box sets the next session\'s model for this window, then /effort',async()=>{
  const v=agentView({modelAuto:true});
  try{
    // The rows as captured: Agent View's own /model row marked first, its box with the marker on the current model.
    v.type('/model');
    const menu=(await v.read())!;
    expect(claudeAgentViewModelCommandListed(menu)).toBe(true);
    v.type('');
    v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    // Opus · high → Sonnet (its default medium) → low; each step read back; never Ctrl+S, never `/model <name>`.
    expect(v.writes).toEqual(['\x15','/model','\r','\x1b[B','\x1b[B','\r','/effort','\r','\x1b[A','\r','paste:README 오타 하나만 고쳐줘','\r']);
    expect(v.created).toEqual([{request:'README 오타 하나만 고쳐줘',level:'low',model:'Sonnet 5.5'}]);
    expect(v.notices).toEqual(['모델·에포트 자동 조절 · Agent View 새 세션 · Opus 5.5 · high → Sonnet 5.5 · low · 이 창에서 만드는 새 세션에 적용(저장 안 됨)']);
    // A security review goes back to Opus, whose default is already high: no /effort box at all.
    v.type('보안 설계 검토만 하고 ok 한 단어로 답해줘');await v.host.enter();
    expect(v.created.at(-1)).toEqual({request:'보안 설계 검토만 하고 ok 한 단어로 답해줘',level:'high',model:'Opus 5.5'});
    expect(v.writes.slice(12)).toEqual(['\x15','/model','\r','\x1b[A','\x1b[A','\r','paste:보안 설계 검토만 하고 ok 한 단어로 답해줘','\r']);
    expect(v.writes).not.toContain('\x13');
  }finally{v.screen.dispose();}
});

test('F7: with 「모델 자동」 off Agent View keeps its model; a medium request never moves it', async()=>{
  const off=agentView({modelAuto:false});
  try{
    off.type('README 오타 하나만 고쳐줘');await off.host.enter();
    expect(off.writes).not.toContain('/model');
    expect(off.created).toEqual([{request:'README 오타 하나만 고쳐줘',level:'low',model:'Opus 5.5'}]);
  }finally{off.screen.dispose();}
});

test('F7: only Agent View\'s own /model row may take Enter — with the session\'s /model marked (it can save a default) nothing is chosen and the request goes back',async()=>{
  const v=agentView({modelAuto:true,sessionModelMarked:true});
  try{
    v.type('README 오타 하나만 고쳐줘');await v.host.enter();
    expect(v.writes.filter(w=>w==='\r')).toEqual([]);
    expect(v.created).toEqual([]);
    expect(v.draft).toBe('README 오타 하나만 고쳐줘');
    expect(v.notices.at(-1)).toContain('/model 명령을 확인하지 못했습니다');
    expect(claudeAgentViewModelBox((await v.read())!)).toBeNull();
  }finally{v.screen.dispose();}
});
