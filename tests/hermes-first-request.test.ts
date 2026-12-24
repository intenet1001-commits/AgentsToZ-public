/**
 * K-1 (docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md K): a Hermes Workroom started with a first request.
 *
 * `hermes chat -q PROMPT` is Hermes's one-shot mode ("Single query (non-interactive mode)", hermes_cli/_parser.py:354).
 * The classic CLI answers once and returns without ever entering its interactive loop (cli.py:21404-21654); only the
 * TUI keeps the session. AgentsToZ adds `--cli` whenever an effort level is applied (default ON), and a person whose
 * `display.interface` is the default `cli` gets the classic CLI too — so the session closed after its first answer.
 *
 * The host now starts Hermes interactively and types the first request once, into the composer, as soon as the
 * screen proves Hermes takes input (frames measured from the installed 0.20.5 on 2026-11-04). It never retypes:
 * a session that does not become ready keeps running untouched and the start says the request was not sent.
 */
import {afterEach,expect,test} from 'bun:test';
import {chmodSync,existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {submissionDigest} from '../src/workroomSubmissionProtocol';
import type {AiTerminalRequest} from '../src/aiTerminalProtocol';
import {hermesComposerShell,hermesSignedInAuthListShell,writeHermesReadyScreen} from './fixtures/hermes-ready-screen';

const cleanups:(()=>unknown)[]=[];
afterEach(async()=>{for(const c of cleanups.splice(0).reverse())await c();});

const RULE='─'.repeat(78);
/** Classic CLI (`--cli`), normal screen: the composer `❯ ` between two rules, cursor right after it (empty buffer). */
const CLASSIC_READY='\x1b[?2004h\x1b[2J\x1b[H'
  +'Welcome to Hermes Agent! Type your message or /help for commands.\r\n\r\n'
  +' ⚕ claude-opus-5-5 │ ctx -- │ [░░░░░░░░░░] -- │ 2s │ ⏲ 0s\r\n'
  +RULE+'\r\n'
  +'❯ Summarize what\'s in this folder\r\n'
  +RULE
  +'\x1b[5;3H';
/** TUI, alternate screen: the same composer geometry; the status row says the session is still being created. */
const tuiFrame=(status:string)=>'\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H'
  +' Hermes Agent v0.20.5\r\n\r\n'
  +` ─ ${status} │ opus 5.5 │ 2s │ voice off │ 1 session\r\n`
  +RULE+'\r\n'
  +' ❯ Try "fix the lint errors"\r\n'
  +RULE+'\r\n'
  +' ⚚ [OMH] v2.0.4 │ [global] ready'
  +'\x1b[8;1H';
const TUI_FORGING=tuiFrame('forging session…');
const TUI_READY=tuiFrame('ready');

function fixture(options:{waitMs?:number;capMs?:number;journal?:boolean}={}){
  const dir=mkdtempSync(join(tmpdir(),'hermes-first-'));chmodSync(dir,0o700);
  cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));
  const store=options.journal?new WorkroomConversationJournal(dir):undefined;
  const writes:string[]=[],spawned:string[][]=[];
  const outputBySpawn:((text:string)=>void)[]=[];
  const exitsByPid=new Map<number,(code:number)=>void>();
  let exit:(code:number)=>void=()=>{};
  const service=new AiTerminalService({
    ...(store?{submissions:()=>store}:{}),
    resolveTarget:async()=>({cwd:dir}),executable:agent=>`/fixture/${agent}`,signalGroup:pid=>exitsByPid.get(pid)?.(0),
    // The wait runs from the first drawn screen; a fake that draws nothing gives up at the cap (src/hermesFirstRequestWait.ts).
    hermesFirstRequestWaitMs:options.waitMs??3_000,hermesFirstRequestStartCapMs:options.capMs??options.waitMs??3_000,
    spawn:(args,spawnOptions)=>{
      spawned.push(args);
      const pid=910000000+spawned.length;
      const t=spawnOptions.terminal as {exit():void;data(pty:unknown,data:Uint8Array):void};
      let finish!:(code:number)=>void;const exited=new Promise<number>(resolve=>{finish=resolve;});
      const end=(code:number)=>{if(exitsByPid.delete(pid)){t.exit();finish(code);}};
      exitsByPid.set(pid,end);
      outputBySpawn.push(text=>t.data(null,new TextEncoder().encode(text)));exit=end;
      return {pid,exited,kill:()=>{},terminal:{write:(text:string)=>{writes.push(text);return Buffer.byteLength(text);},resize:()=>{},close:()=>end(0)}};
    }});
  if(store)cleanups.push(()=>store.close());
  cleanups.push(()=>service.shutdown());
  const perform=(r:Omit<AiTerminalRequest,'requestId'>)=>service.perform({...r,requestId:crypto.randomUUID()});
  const spawnedOnce=async()=>{for(let i=0;i<100&&!spawned.length;i++)await Bun.sleep(10);expect(spawned).toHaveLength(1);};
  return {service,writes,spawned,perform,spawnedOnce,output:(text:string,index=outputBySpawn.length-1)=>outputBySpawn[index]?.(text),exit:(code:number)=>exit(code)};
}
const start={operation:'start' as const,targetId:'fixture-project',agent:'hermes' as const,cols:80,rows:24};
const typed=(writes:readonly string[])=>writes.join('').replace(/\x1b\[20[01]~/g,'');

test('a Hermes first request is never a one-shot -q: the CLI starts interactive and the request is typed once when it is ready',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'충돌을 검토해 줘'});
  await f.spawnedOnce();
  expect(f.spawned[0]).not.toContain('-q');
  expect(f.spawned[0]!.join(' ')).not.toContain('충돌을 검토해 줘');
  // The TUI is still creating its session: nothing may be typed yet.
  f.output(TUI_FORGING);await Bun.sleep(400);
  expect(typed(f.writes)).toBe('');
  f.output(TUI_READY);
  const response=await pending;
  expect(response.session?.state).toBe('running');
  expect(typed(f.writes)).toBe('충돌을 검토해 줘\r');
  // The Enter is its own write after the body (aiTerminalSubmitSteps), so a slow TUI never takes it as a pasted newline.
  expect(f.writes.at(-1)).toBe('\r');
  // The session stays open after its first request: Workroom shows it as submitted and running.
  const listed=(await f.perform({operation:'list'})).sessions!.find(s=>s.id===response.session!.id)!;
  expect(listed.state).toBe('running');
});

test('the classic CLI composer (effort --cli, or interface: cli) is recognised and receives the same single request',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'Summarize the conflict'});
  await f.spawnedOnce();
  f.output(CLASSIC_READY);
  await pending;
  expect(typed(f.writes)).toBe('Summarize the conflict\r');
});

test('a Hermes that never shows its composer gets nothing typed; the start says so and the session keeps running',async()=>{
  const f=fixture({waitMs:600});
  const pending=f.perform({...start,prompt:'never typed'});
  await f.spawnedOnce();
  f.output(TUI_FORGING);
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
  const sessions=(await f.perform({operation:'list'})).sessions!;
  expect(sessions).toHaveLength(1);expect(sessions[0]!.state).toBe('running');
});

test('a Hermes that exits before it is ready gets nothing typed',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'too late'});
  await f.spawnedOnce();
  f.exit(1);
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
});

test('input sent to the new session while its first request waits comes after that request, never before it',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'first'});
  await f.spawnedOnce();
  // Viewers see the running session at once and may type; their input queues behind the first request.
  const id=(await f.perform({operation:'list'})).sessions![0]!.id;
  const second=f.perform({operation:'input',sessionId:id,data:'second\r'});
  await Bun.sleep(300);
  expect(typed(f.writes)).toBe('');
  f.output(CLASSIC_READY);
  await pending;await second;
  expect(typed(f.writes)).toBe('first\rsecond\r');
});

test('a Hermes launch receipt is written only after the request was typed; a replay never starts or types again',async()=>{
  const f=fixture({journal:true});
  const text='새 세션에서 검토해 줘\r',bytes=new TextEncoder().encode(text);
  const submission={phase:'single' as const,id:'hermes-launch-1',bytes:bytes.length,digest:submissionDigest(bytes),data:Buffer.from(bytes).toString('base64'),
    launch:{targetId:'fixture-project',agent:'hermes' as const,cols:80,rows:24}};
  const pending=f.perform({operation:'submission',submission});
  await f.spawnedOnce();
  f.output(TUI_READY);
  const first=await pending;
  expect(first.submission?.state).toBe('written');
  expect(typed(f.writes)).toBe(text);
  const replay=await f.perform({operation:'submission',submission});
  expect(replay.submission).toEqual(first.submission);
  expect(f.spawned).toHaveLength(1);expect(typed(f.writes)).toBe(text);
});

test('a Hermes launch that never becomes ready is unknown, not written, and is never retyped',async()=>{
  const f=fixture({journal:true,waitMs:600});
  const text='확인 필요\r',bytes=new TextEncoder().encode(text);
  const submission={phase:'single' as const,id:'hermes-launch-2',bytes:bytes.length,digest:submissionDigest(bytes),data:Buffer.from(bytes).toString('base64'),
    launch:{targetId:'fixture-project',agent:'hermes' as const,cols:80,rows:24}};
  const pending=f.perform({operation:'submission',submission});
  await f.spawnedOnce();
  const result=await pending;
  expect(result.submission?.state).toBe('unknown');
  f.output(CLASSIC_READY);await Bun.sleep(300);
  expect((await f.perform({operation:'submission',submission})).submission?.state).toBe('unknown');
  expect(f.spawned).toHaveLength(1);expect(typed(f.writes)).toBe('');
});

test('Codex and Claude keep carrying the first request in their arguments; nothing is typed for them',async()=>{
  for(const agent of ['codex','claude'] as const){
    const f=fixture();
    await f.perform({...start,agent,prompt:'argument prompt'});
    expect(f.spawned[0]!.at(-1)).toBe('argument prompt');
    expect(typed(f.writes)).toBe('');
  }
});

// Every new session start shares one host queue. Waiting for Hermes's composer inside it held up every other Workroom
// start on the Mac (found 2026-11-04: 16 concurrent nested starts tripped the MCP client's 20 s timeout). The wait now
// runs on the new session's own queue: the shared start queue is released as soon as the CLI is spawned.
test('a Hermes first request waiting for its composer never holds up another session\'s start',async()=>{
  const f=fixture({waitMs:3_000});
  const hermes=f.perform({...start,prompt:'still waiting'});
  await f.spawnedOnce();
  const t0=Date.now();
  const other=await f.perform({...start,agent:'codex',prompt:'not blocked'});
  expect(Date.now()-t0).toBeLessThan(1_000);
  expect(other.session?.state).toBe('running');
  // The Hermes start still settles on its own: nothing was typed into it.
  await expect(hermes).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
});

test('a Hermes launch submission also releases the shared start queue while it waits',async()=>{
  const f=fixture({journal:true,waitMs:7_000});
  const text='큐를 막지 않음\r',bytes=new TextEncoder().encode(text);
  const submission={phase:'single' as const,id:'hermes-launch-queue',bytes:bytes.length,digest:submissionDigest(bytes),data:Buffer.from(bytes).toString('base64'),
    launch:{targetId:'fixture-project',agent:'hermes' as const,cols:80,rows:24}};
  const pending=f.perform({operation:'submission',submission});
  await f.spawnedOnce();
  const t0=Date.now();
  const claude=f.perform({...start,agent:'claude'});
  expect(await Promise.race([claude.then(()=>'claude'),pending.then(()=>'hermes')])).toBe('claude');
  expect(Date.now()-t0).toBeLessThan(1_000);
  // Release the original composer's wait explicitly after proving Claude could start independently.
  f.output(CLASSIC_READY,0);
  expect((await pending).submission?.state).toBe('written');
  expect(typed(f.writes)).toBe(text);
},10_000);

// The same rule as any typed whole request (aiTerminalService `submissionWrite`): a multi-line text is typed only as one
// bracketed paste. A composer that never turned paste on would submit each line on its own, so nothing is typed.
test('a multi-line Hermes first request is never typed into a composer without bracketed paste',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'line one\nline two'});
  await f.spawnedOnce();
  f.output(CLASSIC_READY.replace('\x1b[?2004h',''));
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
});

test('a multi-line Hermes first request goes as one bracketed paste and one Enter when paste is on',async()=>{
  const f=fixture();
  const pending=f.perform({...start,prompt:'line one\nline two'});
  await f.spawnedOnce();
  f.output(CLASSIC_READY);
  await pending;
  expect(f.writes.join('')).toBe('\x1b[200~line one\rline two\x1b[201~\r');
});

// Hermes 1.0.x (installed 1.0.7, real PTY 2026-12-21): the classic CLI — every Workroom start with an effort level gets
// `--cli` — draws its status bar BELOW the composer, fields split by 「·」. The 0.20.5-only rule (a 「│」 bar two rows above
// `❯`) never held, so every such start waited out its 12 s and dropped its first request although Hermes took input after ~3 s.
const BANNER='\x1b[?2004h\x1b[2J\x1b[H'
  +'◆ 4 project skill(s) found in /fixture but not loaded — run `hermes skills trust` to enable them.\r\n\r\n'
  +'Welcome to OH-MY-HERMES! Type your message or /help for commands.\r\n'
  +'✦ Tip: /busy queue|steer|interrupt controls what pressing Enter does while Hermes is working.\r\n';
/** The banner, a blank row, rule, `❯ <hint>`, rule, the status bar; the cursor right after the marker. */
const classicV1=(model:string)=>BANNER+'\r\n'+RULE+'\r\n'+'❯ Set a reminder or schedule a recurring task\r\n'+RULE+'\r\n'
  +` ☤ ${model} · ctx -- · [░░░░░░░░░░] -- · 1s · ⏲ 0s · ⚠ YOLO`
  +'\x1b[2A\r\x1b[2C';

for(const [variant,model] of [['Hermes · Claude','claude-opus-5-5'],['Hermes · Codex','gpt-6.1-sol'],['Hermes (its own settings)','fixture-default']] as const){
  test(`${variant}: the Hermes 1.0 classic composer (status bar below it) receives the first request once`,async()=>{
    const f=fixture();
    const pending=f.perform({...start,prompt:'reply with OK'});
    await f.spawnedOnce();
    f.output(classicV1(model));
    await pending;
    expect(typed(f.writes)).toBe('reply with OK\r');
  });
}

test('a slow Hermes banner: nothing is typed while it prints; the request goes once its composer is drawn',async()=>{
  const f=fixture({waitMs:5_000});
  const pending=f.perform({...start,prompt:'reply with OK'});
  await f.spawnedOnce();
  // Cold start under load: the banner arrives in pieces over ~2 s, the bar and rules before the composer.
  f.output(BANNER);await Bun.sleep(700);
  f.output('\r\n'+RULE+'\r\n');await Bun.sleep(700);
  expect(typed(f.writes)).toBe('');
  f.output('\x1b[2J\x1b[H');await Bun.sleep(600);
  expect(typed(f.writes)).toBe('');
  f.output(classicV1('claude-opus-5-5'));
  await pending;
  expect(typed(f.writes)).toBe('reply with OK\r');
});

test('a Hermes 1.0 screen that never shows its composer (banner and bar only) gets nothing typed',async()=>{
  const f=fixture({waitMs:800});
  const pending=f.perform({...start,prompt:'never typed'});
  await f.spawnedOnce();
  // As at 2.8 s on the real 1.0.7: the banner is drawn, the cursor is parked on the last row, no `❯` yet.
  f.output(BANNER+'\x1b[36;1H');
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
});

test('a Hermes 1.0 composer under a question (sign-in / trust) gets nothing typed',async()=>{
  const f=fixture({waitMs:800});
  const pending=f.perform({...start,prompt:'never into a prompt'});
  await f.spawnedOnce();
  f.output(classicV1('claude-opus-5-5').replace('✦ Tip: /busy queue|steer|interrupt controls what pressing Enter does while Hermes is working.',
    'Do you trust the files in this folder? (y/n)'));
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(typed(f.writes)).toBe('');
});

// The same rule through a real PTY: a fake `hermes` shell (signed in, as hermesSignedInAuthListShell answers the host's
// launch gate) prints a slow banner, then draws the Hermes 1.0 composer and echoes every line it reads.
function realPtyHermes(script:string){
  const dir=mkdtempSync(join(tmpdir(),'hermes-first-pty-'));chmodSync(dir,0o700);
  cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));
  const screen=writeHermesReadyScreen(dir,'status-below');
  const exe=join(dir,'hermes');
  writeFileSync(exe,`#!/bin/sh\n${hermesSignedInAuthListShell('hermes')}\nstty -echo\n${hermesComposerShell('hermes',screen,'status-below')}\n${script}\n`);chmodSync(exe,0o755);
  const service=new AiTerminalService({resolveTarget:async()=>({cwd:dir}),executable:()=>exe,hermesFirstRequestWaitMs:6_000,hermesFirstRequestStartCapMs:6_000});
  cleanups.push(()=>service.shutdown());
  const read=async(id:string)=>((await service.perform({operation:'read',requestId:crypto.randomUUID(),sessionId:id,after:0})).chunks??[]).map(c=>c.text).join('');
  return {service,dir,read};
}
test('real PTY: a fake Hermes 1.0 with a slow banner gets the first request typed exactly once, after its composer',async()=>{
  const {service,read}=realPtyHermes(`printf 'Welcome to OH-MY-HERMES!\\r\\n'; sleep 1; printf '✦ Tip: loading skills…\\r\\n'; sleep 1
draw_composer
while IFS= read -r line; do erase_composer; printf 'GOT:%s\\r\\n' "$line"; draw_composer; done`);
  const response=await service.perform({...start,requestId:crypto.randomUUID(),prompt:'reply with OK'});
  const id=response.session!.id;
  let out='';for(let i=0;i<50&&!out.includes('GOT:reply with OK');i++){await Bun.sleep(100);out=await read(id);}
  expect(out.match(/GOT:reply with OK/g)?.length).toBe(1);
  expect(out.indexOf('Tip: loading')).toBeLessThan(out.indexOf('GOT:reply with OK'));
},20_000);
test('real PTY: a fake Hermes stuck on a sign-in question never gets the first request',async()=>{
  const {service,dir,read}=realPtyHermes(`printf 'Sign in to Anthropic now? (y/n) '; IFS= read -r line; printf 'ANSWERED:%s\\r\\n' "$line" > answered.txt; sleep 30`);
  const t0=Date.now();
  await expect(service.perform({...start,requestId:crypto.randomUUID(),prompt:'y'})).rejects.toThrow('첫 요청을 보내지 않았습니다');
  expect(Date.now()-t0).toBeGreaterThanOrEqual(5_500);
  const sessions=(await service.perform({operation:'list',requestId:crypto.randomUUID()})).sessions!;
  expect(sessions[0]!.state).toBe('running');
  expect(await read(sessions[0]!.id)).not.toContain('ANSWERED');
  expect(existsSync(join(dir,'answered.txt'))).toBe(false);
},20_000);
