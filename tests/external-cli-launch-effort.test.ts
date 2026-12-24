/**
 * 2026-11-14 — 「에포트 자동」 for CLIs that AgentsToZ opens outside the Workroom (macOS).
 * 1. A first request passed in argv (an Orca tab with a task) never passes the PTY wrapper's Enter, so it starts with the
 *    launch flag the Workroom would give it (externalLaunchEffort).
 * 2. tmux gets the wrapper line as ONE shell-command argument. The browser-mode Codex tmux route nested it in
 *    `'zsh -l -c "<line>"'` and the cmux + tmux route spread it over several words; both broke the wrapper's own quotes.
 * The shell runs printf in place of tmux and the sidecar: nothing else is started.
 */
import {describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {externalAgyLaunchEffortSupported,externalCliEffortCommand,externalFirstEffortArgs,externalLaunchEffort,externalLaunchEffortLevel,FIRST_EFFORT_ENV,tmuxCommandArgument} from '../src/externalCliEffortCommand';
import {externalCliCommandLine,externalCodexComposerThread} from '../src/externalCliEffortHost';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {herdrAppAgentArgv} from '../src/herdrAppLaunch';
import {herdrAgentCommandLine} from '../src/herdrLaunch';
import {terminalCliEffortHosts} from '../src/terminalCliEffortPolicy';

const apiSource=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
const routeBody=(route:string)=>{const start=apiSource.indexOf(`if (url.pathname === "${route}"`);expect(start).toBeGreaterThan(0);
  const next=apiSource.indexOf('if (url.pathname === "',start+10);return apiSource.slice(start,next);};
const escapeSq=(s:string)=>s.replace(/'/g,"'\\''");
const sh=async(script:string)=>{const p=Bun.spawn(['/bin/sh','-c',script],{stdout:'pipe',stderr:'pipe'});
  const out=await new Response(p.stdout).text();expect(await p.exited).toBe(0);return out;};
/** Each `tmux …` invocation of a script, as argv. */
const tmuxCalls=async(script:string)=>(await sh(`tmux(){ printf '%s\\n' "$@"; printf '%s\\n' '<<end>>'; }; ${script}`))
  .split('<<end>>\n').filter(Boolean).map(call=>call.replace(/\n$/,'').split('\n'));

const CODEX='/Users/Alice Smith/.local/bin/codex',CLAUDE='/Users/Alice Smith/.local/bin/claude',HOST='/Applications/Agents To Z.app/Contents/MacOS/agentstoz-api-sidecar';
const APP_DATA="/Users/o'wner/Library/Application Support/com.portmanager.portmanager";
const wrap=(agent:'codex'|'claude'|'agy',executable:string,command:string,trailingArgs?:string[])=>externalCliEffortCommand({agent,executable,command,
  appDataDir:APP_DATA,launcher:[HOST],platform:'darwin',...(trailingArgs?{trailingArgs}:{})});
/** What the wrapper line hands the sidecar host, read by the shell tmux would run it with. */
const wrapperArgv=async(line:string)=>{
  const probe=line.replace(`'${HOST}'`,`/bin/sh -c 'printf "%s\\n" "$APP_DATA_DIR" "$@"' probe`);expect(probe).not.toBe(line);
  return (await sh(probe)).replace(/\n$/,'').split('\n');
};

describe.skipIf(process.platform==='win32')('tmux receives the wrapper line as one argument',()=>{
  test('tmuxCommandArgument keeps every quote of the wrapper line',async()=>{
    const line=wrap('codex',CODEX,`'${CODEX}' --dangerously-bypass-approvals-and-sandbox`);
    const [call]=await tmuxCalls(`tmux new-session -d -s 's' ${tmuxCommandArgument(line)}`);
    expect(call).toEqual(['new-session','-d','-s','s',line]);
    expect(await wrapperArgv(call!.at(-1)!)).toEqual([APP_DATA,'--agentstoz-effort-cli','codex',CODEX,`'${CODEX}' --dangerously-bypass-approvals-and-sandbox`]);
  });

  test('browser-mode Codex tmux route (/api/open-tmux-codex): the real template, fresh and reuse',async()=>{
    const body=routeBody('/api/open-tmux-codex');
    const template=body.match(/const tmuxCmd = (`[^`]*`);/)?.[1];expect(template).toBeDefined();
    expect(body).not.toContain('zsh -l -c "${codexCli}"');
    const build=new Function('killFirst','esc','winName','codexCli','tmuxCommandArgument',`return ${template};`) as (...a:unknown[])=>string;
    const codexCli=wrap('codex',CODEX,`'${CODEX}' --dangerously-bypass-approvals-and-sandbox`);
    for(const fresh of [false,true]){
      const esc=escapeSq("demo-feature-bypass"),winName=escapeSq("⚡ demo › feature's");
      const calls=await tmuxCalls(build(fresh?`tmux kill-session -t '${esc}' 2>/dev/null; `:'',esc,winName,codexCli,tmuxCommandArgument));
      if(fresh)expect(calls[0]).toEqual(['kill-session','-t','demo-feature-bypass']);
      const created=calls.find(call=>call[0]==='new-session');
      expect(created).toEqual(['new-session','-d','-s','demo-feature-bypass','-n',"⚡ demo › feature's",codexCli]);
      expect(calls.at(-1)).toEqual(['attach-session','-t','demo-feature-bypass']);
      expect(await wrapperArgv(created!.at(-1)!)).toEqual([APP_DATA,'--agentstoz-effort-cli','codex',CODEX,`'${CODEX}' --dangerously-bypass-approvals-and-sandbox`]);
    }
    // The old shape broke the wrapper's own quotes: the shell refused the line (or tmux got pieces of it), never the line.
    const old=new Function('esc','winName','codexCli',"return `tmux new-session -d -s '${esc}' -n '${winName}' 'zsh -l -c \"${codexCli}\"'`;") as (...a:unknown[])=>string;
    const p=Bun.spawn(['/bin/sh','-c',`tmux(){ printf '%s\\n' "$@"; }; ${old('s','w',codexCli)}`],{stdout:'pipe',stderr:'pipe'});
    const out=await new Response(p.stdout).text(),code=await p.exited;
    expect(code!==0||out.replace(/\n$/,'').split('\n').at(-1)!==`zsh -l -c "${codexCli}"`).toBe(true);
  });

  test('browser-mode agy tmux route (/api/open-tmux-agy): the wrapped line reaches tmux whole, fresh and reuse',async()=>{
    // Wrapping agy on every launcher (2026-12-12) left this route on the old `'zsh -l -c "<line>"'` layer: the wrapper's own
    // quotes ended it, the app-data path's space split it, and tmux silently never started (real run on v4291, 2026-12-13).
    const body=routeBody('/api/open-tmux-agy');
    const template=body.match(/const tmuxCmd = (`[^`]*`);/)?.[1];expect(template).toBeDefined();
    expect(body).not.toContain('zsh -l -c "${agyCli}"');
    const build=new Function('killFirst','esc','winName','agyCli','tmuxCommandArgument',`return ${template};`) as (...a:unknown[])=>string;
    const AGY='/Users/Alice Smith/.local/bin/agy';
    const agyCli=wrap('agy',AGY,`'${AGY}' --dangerously-skip-permissions`);
    for(const fresh of [false,true]){
      const esc=escapeSq('demo-agy'),winName=escapeSq("🔷 demo's agy");
      const calls=await tmuxCalls(build(fresh?`tmux kill-session -t '${esc}' 2>/dev/null; `:'',esc,winName,agyCli,tmuxCommandArgument));
      if(fresh)expect(calls[0]).toEqual(['kill-session','-t','demo-agy']);
      expect(calls.find(call=>call[0]==='new-session')).toEqual(['new-session','-d','-s','demo-agy','-n',"🔷 demo's agy",agyCli]);
      expect(calls.at(-1)).toEqual(['attach-session','-t','demo-agy']);
      expect(await wrapperArgv(agyCli)).toEqual([APP_DATA,'--agentstoz-effort-cli','agy',AGY,`'${AGY}' --dangerously-skip-permissions`]);
    }
  });

  test('browser-mode cmux + tmux route (/api/open-cmux-tmux): the real templates, fresh and reuse',async()=>{
    const body=routeBody('/api/open-cmux-tmux');
    const match=body.match(/const tmuxCmd = fresh\s*\?\s*(`[^`]*`)\s*:\s*(`[^`]*`);/);expect(match).not.toBeNull();
    const params=['tmux','escapedSession','escapeSq','cdPath','claudeCli','tmuxCommandArgument'];
    const fresh=new Function(...params,`return ${match![1]};`) as (...a:unknown[])=>string;
    const reuse=new Function(...params,`return ${match![2]};`) as (...a:unknown[])=>string;
    const claudeCli=wrap('claude',CLAUDE,`'${CLAUDE}' --dangerously-skip-permissions`),cdPath="/tmp/my proj's";
    const args=['tmux',escapeSq('my_proj'),escapeSq,cdPath,claudeCli,tmuxCommandArgument];
    const reused=await tmuxCalls(reuse(...args));
    expect(reused).toEqual([['new-session','-A','-s','my_proj','-c',cdPath,claudeCli]]);
    const created=await tmuxCalls(fresh(...args));
    expect(created).toEqual([['kill-session','-t','my_proj'],['new-session','-s','my_proj','-c',cdPath,claudeCli]]);
    expect(await wrapperArgv(claudeCli)).toEqual([APP_DATA,'--agentstoz-effort-cli','claude',CLAUDE,`'${CLAUDE}' --dangerously-skip-permissions`]);
  });
});

describe('a first request in argv starts at the Workroom launch level',()=>{
  const auto={mode:'auto' as const,envOverride:false};
  const proven=()=>['low','medium','high'] as const;
  test('Claude: low · medium · high from the request alone, with Claude’s own flag',()=>{
    expect(externalLaunchEffort({...auto,agent:'claude',request:'README 오타 수정'})).toEqual({level:'low',args:['--effort','low']});
    expect(externalLaunchEffort({...auto,agent:'claude',request:'add a settings toggle'})).toEqual({level:'medium',args:['--effort','medium']});
    expect(externalLaunchEffort({...auto,agent:'claude',request:'두 창이 동시에 저장하면 데드락이 걸려요'})).toEqual({level:'high',args:['--effort','high']});
    // The same pair the Workroom passes (src/aiTerminalLaunchArgs.ts).
    const workroom=aiTerminalLaunchArgs('claude','s',undefined,false,null,null,false,'high');
    expect(workroom.slice(workroom.indexOf('--effort'),workroom.indexOf('--effort')+2)).toEqual(['--effort','high']);
  });
  test('nothing when the mode is recommend or off, CLAUDE_CODE_EFFORT_LEVEL is set, or the text is a command',()=>{
    for(const mode of ['recommend','off'] as const)expect(externalLaunchEffort({agent:'claude',request:'README 오타 수정',mode,envOverride:false})).toBeNull();
    expect(externalLaunchEffort({agent:'claude',request:'README 오타 수정',mode:'auto',envOverride:true})).toBeNull();
    for(const request of ['/compact','$skill','!ls','  '])expect(externalLaunchEffort({...auto,agent:'claude',request})).toBeNull();
  });
  test('Codex: only for a model proven to offer the level; Antigravity and Hermes by their own session-only flag',()=>{
    const hard='Check the search endpoint for SQL injection and the permission isolation';
    expect(externalLaunchEffort({...auto,agent:'codex',request:hard})).toBeNull();
    expect(externalLaunchEffort({...auto,agent:'codex',request:hard,codexAllowed:()=>null})).toBeNull();
    expect(externalLaunchEffort({...auto,agent:'codex',request:hard,codexAllowed:()=>['low','medium']})).toBeNull();
    const codex=externalLaunchEffort({...auto,agent:'codex',request:hard,codexAllowed:proven});
    expect(codex).toEqual({level:'high',args:['-c','model_reasoning_effort="high"']});
    const workroom=aiTerminalLaunchArgs('codex','s',undefined,false,null,null,false,'high');
    expect(workroom.join('\0')).toContain(codex!.args.join('\0'));
    // agy's `--effort` keeps the model family; Hermes's root `--reasoning` precedes its subcommand and holds for that run.
    expect(externalLaunchEffort({...auto,agent:'agy',request:hard})).toEqual({level:'high',args:['--effort','high']});
    expect(externalLaunchEffort({...auto,agent:'hermes',request:hard})).toEqual({level:'high',args:['--reasoning','high']});
    for(const agent of ['agy','hermes'] as const)for(const mode of ['recommend','off'] as const)
      expect(externalLaunchEffort({...auto,mode,agent,request:hard})).toBeNull();
  });
  test('auto never goes above high',()=>{
    const every='데드락 동시성 보안 권한 격리 마이그레이션 원인 불명 설계 리뷰 감사 '.repeat(200);
    for(const agent of ['claude','codex'] as const)
      expect(['low','medium','high']).toContain(externalLaunchEffort({...auto,agent,request:every,codexAllowed:()=>['low','medium','high','xhigh','max','ultra']})!.level);
  });
  test.skipIf(process.platform==='win32')('inside the wrapper the effort option stays before `--` and the first message stays last',async()=>{
    const task='보안 권한 격리를 검토해 줘';
    const line=externalCliCommandLine('codex',`/bin/codex -c 'model_reasoning_effort="high"'`,['--',task]);
    const argv=(await sh(line.replace('/bin/codex',"printf '%s\\n'"))).replace(/\n$/,'').split('\n');
    expect(argv).toEqual(['-c','model_reasoning_effort="high"','-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]','--',task]);
    const claude=externalCliCommandLine('claude',`'${CLAUDE}' --effort high`,['--',task]);
    expect((await sh(claude.replace(`'${CLAUDE}'`,"printf '%s\\n'"))).replace(/\n$/,'').split('\n')).toEqual(['--effort','high','--',task]);
  });
  test.skipIf(process.platform==='win32')('Orca starts the Antigravity task with the native session effort before its interactive prompt',async()=>{
    const task="README 오타를 확인해 줘 '그대로'";
    const line=externalCliEffortCommand({agent:'agy',executable:'/bin/agy',command:"printf '%s\\n'",appDataDir:APP_DATA,
      launcher:[HOST],platform:'darwin',trailingArgs:['-i',task],firstEffort:'low'});
    expect(line).toContain("AGENTSTOZ_FIRST_EFFORT='low'");
    expect(line).toContain("'--agentstoz-effort-cli' 'agy'");
    const native=externalCliCommandLine('agy',"printf '%s\\n'",['-i',task],['--effort','low']);
    expect((await sh(native)).trimEnd().split('\n')).toEqual(['--effort','low','-i',task]);
    const orca=routeBody('/api/open-orca-agent');
    expect(orca).toContain("agent === 'claude' || agent === 'codex' || agent === 'agy'");
    expect(orca).toContain("externalAgyLaunchEffortSupported(resolveAgentBin('agy'),cdPath,plannedTaskEffort)");
  });
  test.skipIf(process.platform==='win32')('Antigravity effort requires a flag and the active model’s read-only catalog',async()=>{
    const folder=mkdtempSync(join(tmpdir(),'agy-orca-effort-')),binary=join(folder,'agy');
    try{
      const settings=(help:string,data:object)=>writeFileSync(binary,`#!/bin/sh
if test "$1" = "--help"; then printf '%s\\n' '${help}' >&2; exit; fi
printf '%s\\n' '${JSON.stringify({status:'SUCCESS',num_turns:0,command:{name:'effort',data}})}'
`,{mode:0o700});
      const supported='  --effort   Reasoning effort for the current CLI session';
      settings(supported,{adjustable:true,available:['low','medium']});
      expect(await externalAgyLaunchEffortSupported(binary,folder,'low')).toBe(true);
      expect(await externalAgyLaunchEffortSupported(binary,folder,'high')).toBe(false);
      settings(supported,{adjustable:false,available:[]});
      expect(await externalAgyLaunchEffortSupported(binary,folder,'low')).toBe(false);
      settings('  -i   Launch interactively',{adjustable:true,available:['low']});
      expect(await externalAgyLaunchEffortSupported(binary,folder,'low')).toBe(false);
    }finally{rmSync(folder,{recursive:true,force:true});}
  });
  test('the Orca route plans the level for a task and hands it to the wrapper, which decides in Orca\'s shell',()=>{
    const orca=routeBody('/api/open-orca-agent');
    expect(orca).toContain('externalLaunchEffortLevel({agent, request: normalizeCodeAppTask(task)');
    expect(orca).toContain('agentCli(spec.agentName, bypass, taskArgs ?? undefined, taskEffort, hermesPlan?.args ?? [])');
    // Read per launch from this Mac's setting, like a Workroom start. The environment checks are not made here: the
    // sidecar's environment is not the shell Orca starts the CLI in.
    expect(orca).toContain('createProjectAgentEffortSetting(APP_DATA_DIR).getMode!()');
    expect(orca).not.toContain('process.env.CLAUDE_CODE_EFFORT_LEVEL');
    expect(orca).not.toContain('codexEffortModel(');
    expect(orca).toContain('에포트 자동 요청 · ${taskEffort}(그 창의 셸 설정에 따라 적용)');
    const agentCli=apiSource.slice(apiSource.indexOf('function agentCli('),apiSource.indexOf('function terminalAgentCli('));
    expect(agentCli).toContain('trailingArgs:promptArgs');
    expect(agentCli).toContain('...(firstEffort ? {firstEffort} : {})');
    const host=readFileSync(join(import.meta.dir,'..','src','externalCliEffortHost.ts'),'utf8');
    expect(host).toContain('delete childEnv[FIRST_EFFORT_ENV]');
    expect(host).toContain('env:childEnv');
    expect(host).toContain('externalCliCommandLine(agent, command, nativeArgs, firstArgs ?? [])');
  });

  test('the planned level ignores the sidecar environment; the wrapper\'s own shell decides the flag',async()=>{
    expect(externalLaunchEffortLevel({agent:'claude',request:'README 오타 수정',mode:'auto'})).toBe('low');
    expect(externalLaunchEffortLevel({agent:'codex',request:'두 창이 동시에 저장하면 데드락이 걸려요',mode:'auto'})).toBe('high');
    for(const mode of ['recommend','off'] as const)expect(externalLaunchEffortLevel({agent:'claude',request:'README 오타 수정',mode})).toBeNull();
    for(const agent of ['agy','hermes'] as const)expect(externalLaunchEffortLevel({agent,request:'README 오타 수정',mode:'auto'})).toBe('low');
    for(const agent of ['agy','hermes'] as const)expect(externalLaunchEffortLevel({agent,request:'README 오타 수정',mode:'recommend'})).toBeNull();
    // ultrathink is at least high in an outside window too (owner decision 2026-12-13), and still never above high here.
    for(const agent of ['claude','codex','agy','hermes'] as const)expect(externalLaunchEffortLevel({agent,request:'ultrathink: 분산 락에서 펜싱 토큰이 왜 필요한지 설명해줘',mode:'auto'})).toBe('high');
    expect(externalLaunchEffortLevel({agent:'claude',request:'ultrathink about this race condition',mode:'auto'})).toBe('high');
    expect(externalLaunchEffortLevel({agent:'claude',request:'what does ultrathink do?',mode:'auto'})).toBe('medium');
    const all=()=>['low','medium','high'] as const;
    expect(externalFirstEffortArgs({agent:'claude',level:'low',envOverride:false,codexAllowed:all})).toEqual(['--effort','low']);
    expect(externalFirstEffortArgs({agent:'claude',level:'low',envOverride:true,codexAllowed:all})).toBeNull();
    expect(externalFirstEffortArgs({agent:'codex',level:'high',envOverride:false,codexAllowed:all})).toEqual(['-c','model_reasoning_effort="high"']);
    expect(externalFirstEffortArgs({agent:'codex',level:'low',envOverride:false,codexAllowed:()=>['medium','high']})).toBeNull();
    expect(externalFirstEffortArgs({agent:'codex',level:'low',envOverride:false,codexAllowed:()=>null})).toBeNull();
    for(const level of ['xhigh','max','ultra','',undefined,"low'; echo injected"])expect(externalFirstEffortArgs({agent:'claude',level,envOverride:false,codexAllowed:all})).toBeNull();
    expect(externalFirstEffortArgs({agent:'agy',level:'low',envOverride:false,codexAllowed:()=>null})).toEqual(['--effort','low']);
    expect(externalFirstEffortArgs({agent:'hermes',level:'high',envOverride:true,codexAllowed:()=>null})).toEqual(['--reasoning','high']);
    for(const agent of ['agy','hermes'])for(const level of ['xhigh','max',"low'; echo injected"])expect(externalFirstEffortArgs({agent,level,envOverride:false,codexAllowed:all})).toBeNull();
    for(const agent of ['gemini','cursor'])expect(externalFirstEffortArgs({agent,level:'low',envOverride:false,codexAllowed:all})).toBeNull();
    // The level reaches the wrapper as one environment assignment ahead of it, and only on macOS where the wrapper runs.
    const line=externalCliEffortCommand({agent:'claude',executable:CLAUDE,command:`'${CLAUDE}'`,appDataDir:APP_DATA,launcher:[HOST],platform:'darwin',
      trailingArgs:['--','보안 권한 격리'],firstEffort:'low'});
    expect(line).toContain(`${FIRST_EFFORT_ENV}='low' `);
    const probe=line.replace(`'${HOST}'`,`/bin/sh -c 'printf "%s\\n" "$${FIRST_EFFORT_ENV}" "$@"' probe`);
    expect((await sh(probe)).split('\n')[0]).toBe('low');
    expect(externalCliEffortCommand({agent:'claude',executable:CLAUDE,command:'claude',appDataDir:APP_DATA,launcher:[HOST],platform:'win32',firstEffort:'low'})).toBe('claude');
    expect(externalCliEffortCommand({agent:'claude',executable:CLAUDE,command:'claude',appDataDir:APP_DATA,launcher:[HOST],platform:'darwin',firstEffort:'xhigh'})).not.toContain(FIRST_EFFORT_ENV);
    // The wrapper puts the flag ahead of Codex's status line and the first message.
    const codex=externalCliCommandLine('codex','/bin/codex',['--','검토'],['-c','model_reasoning_effort="high"']);
    expect((await sh(codex.replace('/bin/codex',"printf '%s\\n'"))).replace(/\n$/,'').split('\n'))
      .toEqual(['-c','model_reasoning_effort="high"','-c','tui.status_line=["model-with-reasoning","context-remaining","thread-id"]','--','검토']);
  });
});


test('external Codex accepts thread identity only in the active composer footer',()=>{
  const old='01234567-0123-7123-8123-012345678901';
  const current='01234567-0123-7123-8123-012345678902';
  const footer=(id:string)=>'  gpt-5.2 default · Context 93% left · '+id;
  expect(externalCodexComposerThread({rows:[footer(old),'› Ask a follow-up question',' ',footer(current)],cursorRow:1})).toBe(current);
  expect(externalCodexComposerThread({rows:['› Ask a follow-up question','nonblank',footer(current)],cursorRow:0})).toBeNull();
  expect(externalCodexComposerThread({rows:['› /compact',' ',footer(current)],cursorRow:0})).toBe(current);
  expect(externalCodexComposerThread({rows:[footer(old),'› Ask Codex to do anything',' ','  gpt-5.2 default · Context 100% left'],cursorRow:1})).toBeNull();
  expect(externalCodexComposerThread({rows:['› Ask Codex to do anything',' ',footer(current.slice(0,-4))],cursorRow:0})).toBeNull();
});

/**
 * 2026-12-12 — every launch AgentsToZ makes for a terminal agent runs it inside the 「에포트 자동」 host, except the
 * documented exclusions. Pinned per launcher (the Tauri launchers in lib.rs have their own Rust test,
 * `every_macos_claude_codex_and_hermes_launcher_goes_through_the_effort_wrapper`).
 */
describe('each sidecar launcher starts its agent through the effort host',()=>{
  const AGY='/Users/Alice Smith/.local/bin/agy',HERMES='/Users/Alice Smith/.local/bin/hermes';
  const wrapAny=(agent:'claude'|'codex'|'agy'|'hermes',executable:string)=>(command:string)=>externalCliEffortCommand({agent,executable,command,appDataDir:APP_DATA,launcher:[HOST],platform:'darwin'});
  test('all four agents are wrapped on macOS — agy too — and nothing is wrapped elsewhere',async()=>{
    for(const [agent,bin] of [['claude',CLAUDE],['codex',CODEX],['agy',AGY],['hermes',HERMES]] as const){
      const line=wrapAny(agent,bin)(`'${bin}'`);
      expect(await wrapperArgv(line)).toEqual([APP_DATA,'--agentstoz-effort-cli',agent,bin,`'${bin}'`]);
      expect(externalCliEffortCommand({agent,executable:bin,command:`'${bin}'`,appDataDir:APP_DATA,launcher:[HOST],platform:'linux'})).toBe(`'${bin}'`);
    }
  });
  test('Herdr app: the agent line runs inside the host under sh -c, bypass flag kept',async()=>{
    for(const [agent,bin,flag] of [['claude',CLAUDE,'--dangerously-skip-permissions'],['codex',CODEX,'--dangerously-bypass-approvals-and-sandbox'],['agy',AGY,null],['hermes',HERMES,null]] as const){
      const argv=herdrAppAgentArgv({executable:bin,bypassFlag:flag,wrap:wrapAny(agent,bin)});
      expect(argv.slice(0,2)).toEqual(['/bin/sh','-c']);
      expect(await wrapperArgv(argv[2]!)).toEqual([APP_DATA,'--agentstoz-effort-cli',agent,bin,herdrAgentCommandLine(bin,flag)]);
    }
    // Both places that open the Herdr app use it: the project page's route and a team member.
    expect(routeBody('/api/open-herdr-app')).toContain('herdrAppAgentArgv({executable: resolveAgentBin(agentKind)');
    expect(routeBody('/api/open-herdr-app')).toContain('wrap: command => herdrAppEffortLine(agentKind, command)');
    expect(apiSource).toContain("argv:herdrAppAgentArgv({executable:resolveAgentBin(agent),bypassFlag,wrap:command=>herdrAppEffortLine(agent,command)})");
    const effortLine=apiSource.slice(apiSource.indexOf('function herdrAppEffortLine('),apiSource.indexOf('function terminalAgentCli('));
    expect(effortLine).toContain('externalCliEffortCommand({agent:name');
  });
  test('Herdr TUI stays outside the host: Herdr finds its agents by the pane\'s own process (measured 2026-11-06)',()=>{
    const tui=routeBody('/api/open-herdr-agent');
    expect(tui).toContain('herdrAgentCommandLine(resolveAgentBin(agentKind)');
    expect(tui).not.toContain('agentCli(');
    expect(tui).not.toContain('externalCliEffortCommand');
    expect(herdrAgentCommandLine(CLAUDE,null)).toBe(`'${CLAUDE}'`);
  });
  test('every terminal, tmux and cmux route builds its agent with agentCli or terminalAgentCli (the wrapper), never a bare path',()=>{
    const routes:[string,string][]=[['/api/open-tmux-claude','claude'],['/api/open-tmux-claude-fresh','claude'],['/api/open-tmux-claude-bypass','claude'],
      ['/api/open-cmux-claude','claude'],['/api/open-cmux-claude-new','claude'],['/api/open-cmux-codex','codex'],['/api/open-cmux-agy','agy'],['/api/open-cmux-hermes','hermes'],
      ['/api/open-cmux-tmux','claude'],['/api/open-tmux-codex','codex'],['/api/open-tmux-agy','agy'],['/api/open-terminal-claude','claude'],
      ['/api/open-terminal-claude-bypass','claude'],['/api/open-terminal-codex','codex'],['/api/open-terminal-agy','agy'],['/api/open-terminal-hermes','hermes']];
    for(const [route,agent] of routes){
      const body=routeBody(route);
      expect(body.includes(`agentCli('${agent}'`)||body.includes(`terminalAgentCli('${agent}'`)).toBe(true);
      expect(body).not.toContain('resolveAgentBin(');
    }
    const terminalAgentCli=apiSource.slice(apiSource.indexOf('function terminalAgentCli('),apiSource.indexOf('function terminalAgentCli(')+400);
    expect(terminalAgentCli).toContain('if (!IS_WIN) return agentCli(name, bypass, undefined, undefined, launchArgs);');
  });
  test('Orca: the four agents and Claude\'s Agent View (`claude agents`) all through the host',()=>{
    const orca=routeBody('/api/open-orca-agent');
    expect(orca).toContain("agents: { agentName: 'claude', label: 'agents', suffix: 'agents' }");
    // One macOS line for every spec, Agent View's ` agents` suffix appended after the hosted command (src/claudeAgentView.ts).
    expect(orca).toContain(': agentCli(spec.agentName, bypass, taskArgs ?? undefined, taskEffort, hermesPlan?.args ?? [])');
    expect(orca).toContain('const suffixed = base && spec.suffix ? `${base} ${spec.suffix}` : base;');
    expect(apiSource).not.toContain('function agentCliPlain(');
  });
});

/**
 * 2026-12-13 — 「승인 없이 실행 (권한 우회)」: every bypass variant takes the same effort path as its normal launch. The flag
 * only lengthens the CLI's own command line inside the host; nothing about the host, the agent or the executable changes,
 * and a Workroom bypass start keeps the same effort flags.
 */
describe('「승인 없이 실행 (권한 우회)」 goes through the same effort paths',()=>{
  const AGY='/Users/Alice Smith/.local/bin/agy',HERMES='/Users/Alice Smith/.local/bin/hermes';
  // The sidecar's own table (api-server.ts AGENT_BYPASS_FLAG); Hermes has no bypass flag.
  const FLAGS={claude:'--dangerously-skip-permissions',codex:'--dangerously-bypass-approvals-and-sandbox',agy:'--dangerously-skip-permissions',hermes:''} as const;
  const BINS={claude:CLAUDE,codex:CODEX,agy:AGY,hermes:HERMES} as const;
  const AGENTS=['claude','codex','agy','hermes'] as const;
  test('the flags pinned here are the sidecar table',()=>{
    for(const agent of AGENTS)expect(apiSource).toContain(`  ${agent}: '${FLAGS[agent]}',`);
    const agentCliBody=apiSource.slice(apiSource.indexOf('function agentCli('),apiSource.indexOf('function herdrAppEffortLine('));
    expect(agentCliBody).toContain('const command = withHermesExternalArgs(bypass ? `${bin} ${AGENT_BYPASS_FLAG[name]}` : bin, launchArgs);');
    expect(agentCliBody).toContain('externalCliEffortCommand({agent:name,executable,command');
  });
  test('terminal, tmux, cmux and Orca: the bypass line runs in the same host with only the flag added',async()=>{
    for(const agent of AGENTS){
      const bin=BINS[agent],plain=`'${bin}'`,withFlag=FLAGS[agent]?`${plain} ${FLAGS[agent]}`:plain;
      const wrap=(command:string)=>externalCliEffortCommand({agent,executable:bin,command,appDataDir:APP_DATA,launcher:[HOST],platform:'darwin'});
      const normal=await wrapperArgv(wrap(plain)),bypass=await wrapperArgv(wrap(withFlag));
      expect(bypass.slice(0,4)).toEqual(normal.slice(0,4));
      expect(bypass.slice(0,4)).toEqual([APP_DATA,'--agentstoz-effort-cli',agent,bin]);
      expect(bypass[4]).toBe(withFlag);
      // The first-request launch flag (an Orca tab with a task) is planned the same way with or without the flag.
      const first=(command:string)=>externalCliEffortCommand({agent,executable:bin,command,appDataDir:APP_DATA,launcher:[HOST],platform:'darwin',
        trailingArgs:['--','fix the README typo'],firstEffort:'low'});
      expect(first(withFlag)).toContain(` ${FIRST_EFFORT_ENV}='low' `);
      if(FLAGS[agent])expect(first(withFlag).replace(` ${FLAGS[agent]}'`,"'")).toBe(first(plain));
    }
  });
  test('every route that takes a bypass hands it to the wrapped command builder, never to a bare path',()=>{
    const passes:[string,string][]=[['/api/open-tmux-claude-bypass',"agentCli('claude', bypass)"],['/api/open-terminal-claude-bypass',"terminalAgentCli('claude', bypass)"],
      ['/api/open-cmux-claude',"agentCli('claude', bypass)"],['/api/open-cmux-codex',"agentCli('codex', bypass)"],['/api/open-cmux-agy',"agentCli('agy', bypass)"],
      ['/api/open-tmux-codex',"terminalAgentCli('codex', bypass)"],['/api/open-tmux-agy',"terminalAgentCli('agy', bypass)"],
      ['/api/open-terminal-codex',"terminalAgentCli('codex', bypass)"],['/api/open-terminal-agy',"terminalAgentCli('agy', bypass)"],
      ['/api/open-orca-agent','agentCli(spec.agentName, bypass, taskArgs ?? undefined, taskEffort, hermesPlan?.args ?? [])']];
    for(const [route,call] of passes)expect(routeBody(route)).toContain(call);
    // The Herdr app takes the same flag table into its hosted line (Hermes has none).
    expect(routeBody('/api/open-herdr-app')).toContain("bypassFlag: agentKind !== 'hermes' && Boolean(bypass) ? AGENT_BYPASS_FLAG[agentKind] : null");
  });
  test('a typed bypass CLI is hosted exactly like a plain one (ai-exec shim)',()=>{
    const hosts=(agent:string,args:string[])=>terminalCliEffortHosts({agent,args,env:{TERM:'xterm-256color'},platform:'darwin',interactive:true,mode:'auto'});
    for(const agent of AGENTS){
      expect(hosts(agent,[])).toBe(true);
      expect(hosts(agent,FLAGS[agent]?[FLAGS[agent]]:['--yolo'])).toBe(true);
    }
    // Claude's own name for the same mode, as a Workroom starts it.
    expect(hosts('claude',['--permission-mode','bypassPermissions'])).toBe(true);
  });
  test('a Workroom started without approval keeps the same effort flags',()=>{
    const effortOf=(args:string[])=>args.flatMap((arg,i)=>arg==='--effort'||arg==='--reasoning'||arg==='-c'&&args[i+1]?.startsWith('model_reasoning_effort')
      ?[arg,args[i+1]!]:[]);
    for(const agent of AGENTS){
      const normal=aiTerminalLaunchArgs(agent,'session-1',undefined,false,null,null,false,'high');
      const bypass=aiTerminalLaunchArgs(agent,'session-1',undefined,true,null,null,false,'high');
      expect(effortOf(normal).length).toBeGreaterThan(0);
      expect(effortOf(bypass)).toEqual(effortOf(normal));
    }
  });
});
