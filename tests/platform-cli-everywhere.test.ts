import {afterEach,expect,test} from 'bun:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PlatformCliStore} from '../src/platformCliStore';
import {CliAccountStore} from '../src/cliAccountStore';
import {CliAccountManager} from '../src/cliAccountManager';
import {deriveAgentRuntimeWorktreeTargetId} from '../src/agentRuntimeTargetInventory';
import {HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {PLATFORM_CLI_DEFAULT_ACCOUNT,platformCliNativeGithubId} from '../src/platformCliProtocol';
import {PLATFORM_CLI_SHELL_BEGIN,PlatformCliEverywhere,macGithubCredentialChain,platformCliGitFiles,withShellBlock} from '../src/platformCliEverywhere';
import {aiCliShimScript} from '../src/platformCliWorkroom';
import {agentsToZUseMcpLauncherScript} from '../src/agentsToZUseMcpLauncher';

// Real git, zsh and bash in a private HOME; this Mac's own startup files and git config are never touched.
const dirs:string[]=[];afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const server=join(import.meta.dir,'..','agentstoz-use-mcp-server.ts');
const projectToken='gho_'+'e'.repeat(36);
const git=Bun.which('git')!,zsh=Bun.which('zsh'),bash='/bin/bash';

function fixture() {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'atz-cli-everywhere-')));dirs.push(dir);
  const app=join(dir,'app'),home=join(dir,'home'),bin=join(dir,'bin'),repo=join(dir,'repo'),other=join(dir,'other');
  for(const d of [app,home,bin,repo,other])mkdirSync(d,{recursive:true,mode:0o700});
  for(const d of [repo,other])execFileSync(git,['init','-q',d]);
  writeFileSync(join(app,'ports.json'),JSON.stringify([{id:'project-1',name:'Project',folderPath:repo}]));
  writeFileSync(join(bin,'gh'),`#!/bin/sh
case "$1 $2" in
  "auth status") echo '{"hosts":{"github.com":[{"state":"success","login":"fakeuser","active":true}]}}';;
  "auth token") echo '${projectToken}';;
  "api user") if [ "$GH_TOKEN" = '${projectToken}' ]; then echo '{"login":"fakeuser","id":7}'; else exit 1; fi;;
  *) echo "ran:$*:token=\${GH_TOKEN:+set}";;
esac
`,{mode:0o755});
  const launcher=join(bin,'agentstoz-use-mcp');writeFileSync(launcher,`#!/bin/sh\nexec '${process.execPath}' '${server}' "$@"\n`,{mode:0o755});
  const macHelper=join(bin,'mac-helper');writeFileSync(macHelper,'#!/bin/sh\ncat >/dev/null\n[ "$1" = get ] && printf "username=mac\\npassword=mac-keychain\\n"\nexit 0\n',{mode:0o755});
  writeFileSync(join(home,'.gitconfig'),`[user]\n\tname = Someone\n[credential]\n\thelper = ${macHelper}\n`);
  // What a fresh terminal starts with: no AgentsToZ in its environment.
  const env:NodeJS.ProcessEnv={HOME:home,PATH:`${bin}:/usr/bin:/bin`,APP_DATA_DIR:app,GIT_CONFIG_GLOBAL:join(home,'.gitconfig'),GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',LANG:'en_US.UTF-8'};
  const store=new PlatformCliStore(app);
  const everywhere=new PlatformCliEverywhere({store,launcher,git,executable:p=>p==='github'?join(bin,'gh'):null,home,env,shell:'/bin/zsh',autoApply:true});
  const bind=(accountId:string)=>store.bind('project-1','github',{accountId,scope:'',resourceId:''},crypto.randomUUID());
  const shell=(program:string,args:string[],cwd=home)=>spawnSync(program,args,{cwd,env,encoding:'utf8',timeout:30_000});
  const fill=(cwd:string,host='github.com')=>spawnSync(git,['credential','fill'],{cwd,env,input:`protocol=https\nhost=${host}\n\n`,encoding:'utf8',timeout:30_000});
  return {dir,app,home,bin,repo,other,launcher,env,store,everywhere,bind,shell,fill,shims:join(app,'platform-cli-v1','shims')};
}

test.skipIf(process.platform!=='darwin'||!zsh)('a new Mac shell uses the chosen AI account and an already open shell respects off',async()=>{
  const f=fixture(),accounts=new CliAccountStore(f.app);
  const mac=await accounts.create('codex','Mac default',crypto.randomUUID());
  const project=await accounts.create('codex','Project account',crypto.randomUUID());
  const claude=await accounts.create('claude','Claude account',crypto.randomUUID());
  const fallback=join(f.dir,'bundle','codex'), alias=join(f.dir,'alias');
  mkdirSync(join(f.dir,'bundle'));mkdirSync(alias);
  // The macOS system zprofile runs path_helper. Explicitly give this terminal's fixture binaries precedence.
  writeFileSync(join(f.home,'.zprofile'),`export PATH='${f.bin}':"$PATH"\n`);
  writeFileSync(fallback,'#!/bin/sh\nprintf "bundled\\n"\n',{mode:0o755});
  writeFileSync(join(f.bin,'codex'),'#!/bin/sh\nprintf "%s\\n" "${CODEX_HOME:-host}"\nprintf "%s\\n" "$@"\n',{mode:0o755});
  writeFileSync(join(f.bin,'claude'),'#!/bin/sh\nprintf "%s\\n" "${CLAUDE_CONFIG_DIR:-host}"\nprintf "%s\\n" "$@"\n',{mode:0o755});
  writeFileSync(join(f.bin,'hermes'),'#!/bin/sh\nprintf "%s\\n" "hermes:${AGENTSTOZ_AI_ACCOUNT_PINNED:-unpinned}"\nprintf "%s\\n" "$@"\n',{mode:0o755});
  const everywhere=new PlatformCliEverywhere({store:f.store,launcher:f.launcher,git,executable:()=>null,home:f.home,env:f.env,
    shell:'/bin/zsh',autoApply:true,aiAccounts:{hasSelection:()=>accounts.hasCustomSelections(),executable:agent=>agent==='codex'?fallback:agent==='claude'||agent==='hermes'?join(f.bin,agent):null}});
  expect((await everywhere.reconcile('start')).state).toBe('pending');
  const manager=new CliAccountManager({store:accounts,env:f.env,executable:()=>fallback,probe:async()=>'signed-in',
    selectionChanged:async()=>{await everywhere.reconcile('bind');}});
  await manager.select('project-1','codex',project.id,crypto.randomUUID());
  expect((await everywhere.status('codex')).aiTerminal).toBe('on');
  await accounts.setMacDefault('codex',mac.id,crypto.randomUUID());
  await accounts.setMacDefault('claude',claude.id,crypto.randomUUID());
  expect(await everywhere.reconcile('bind')).toMatchObject({state:'on',git:false});
  expect((await everywhere.status('codex')).aiTerminal).toBe('on');
  expect((await everywhere.status('agy')).aiTerminal).toBe('pending');
  const shim=join(f.app,'platform-cli-v1','ai-shims','codex');
  symlinkSync(shim,join(alias,'codex'));
  const on=(cwd:string,command='codex exec "two words"')=>f.shell(zsh!,['-lc',command],cwd).stdout.trim().split('\n');
  const inProject=on(f.repo);
  expect(inProject[0]).toBe(accounts.directory(project.id));
  expect(inProject.slice(1,3)).toEqual(['-c','cli_auth_credentials_store="file"']);
  expect(inProject.slice(-2)).toEqual(['exec','two words']);
  expect(on(f.other)[0]).toBe(accounts.directory(mac.id));
  const worktree=join(f.dir,'worktree'),ops=join(f.dir,'ops');
  execFileSync(git,['-C',f.repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-qm','initial'],{env:f.env});
  execFileSync(git,['-C',f.repo,'worktree','add','-qb','test-worktree',worktree],{env:f.env});
  mkdirSync(ops);writeFileSync(join(f.app,'ports.json'),JSON.stringify([{id:'project-1',folderPath:f.repo},{id:'ops-fixture',folderPath:ops,role:'ops'}]));
  await accounts.setProject(deriveAgentRuntimeWorktreeTargetId('project-1',worktree),'codex',HOST_CLI_ACCOUNT_ID,crypto.randomUUID());
  await accounts.setProject('ops-fixture','codex',project.id,crypto.randomUUID());
  expect(on(worktree)).toEqual(['host','exec','two words']);
  expect(on(ops)[0]).toBe(accounts.directory(project.id));
  expect(on(f.repo,'claude mcp list')).toEqual([accounts.directory(claude.id),'mcp','list']);
  // Hermes has no AgentsToZ account: its shim only adds the terminal effort host (src/terminalCliEffortPolicy.ts) and
  // otherwise runs it exactly as typed — never with an account or another CLI's environment.
  expect(existsSync(join(f.app,'platform-cli-v1','ai-shims','hermes'))).toBe(true);
  expect(on(f.repo,'hermes chat -q "two words"')).toEqual(['hermes:unpinned','chat','-q','two words']);
  expect(on(f.other,'hermes --version')).toEqual(['hermes:unpinned','--version']);
  expect(on(f.repo,'CODEX_HOME=/explicit codex --version')).toEqual(['/explicit','--version']);
  expect(on(f.repo,'AGENTSTOZ_AI_ACCOUNT_PINNED=1 codex --version')).toEqual(['host','--version']);
  expect(on(f.repo,`PATH='${alias}':"$PATH" AGENTSTOZ_AI_ACCOUNT_PINNED=1 '${shim}' --version`)).toEqual(['host','--version']);
  expect(on(f.repo,`PATH='/usr/bin:/bin' AGENTSTOZ_AI_ACCOUNT_PINNED=1 '${shim}' --version`)).toEqual(['bundled']);
  await accounts.setProject('project-1','codex',HOST_CLI_ACCOUNT_ID,crypto.randomUUID());
  expect(on(f.repo)).toEqual(['host','exec','two words']);
  await everywhere.set(false);
  expect(on(f.other,`'${shim}' --version`)).toEqual(['host','--version']);
},60_000);

// Audit G6 (2026-12-12): before, a Mac with no AI account chosen never got the AI shims, so a CLI typed in a terminal
// silently missed 「에포트 자동」. Review 2026-12-13: that is the person's own choice (`aiEffort`), never implied by
// 「어디서든 쓰기」 (`mode:on`, which a Mac may have turned on for project accounts before this existed); it follows the CLI effort
// mode at once (recommend keeps the shim — it shows the recommendation — off takes it out); and with no AI account the
// shim runs the CLI itself when the app is gone instead of waiting for it and failing.
test.skipIf(process.platform!=='darwin'||!zsh)('「직접 친 AI CLI에도 에포트 자동」 puts the AI shims in with no AI account chosen, on the person\'s own login, and only when chosen',async()=>{
  const f=fixture(),accounts=new CliAccountStore(f.app);
  writeFileSync(join(f.home,'.zprofile'),`export PATH='${f.bin}':"$PATH"\n# the person's own line\n`);
  writeFileSync(join(f.bin,'claude'),'#!/bin/sh\nprintf "%s\\n" "${CLAUDE_CONFIG_DIR:-host}" "${AGENTSTOZ_AI_ACCOUNT_PINNED:-unpinned}"\nprintf "%s\\n" "$@"\n',{mode:0o755});
  writeFileSync(join(f.bin,'codex'),'#!/bin/sh\nprintf "%s\\n" "${CODEX_HOME:-host}"\nprintf "%s\\n" "$@"\n',{mode:0o755});
  // The real launcher (src/agentsToZUseMcpLauncher.ts) in front of a stand-in for the app's binary.
  const appBinary=join(f.dir,'installed app','agentstoz-use-mcp'),launcher=join(f.dir,'launcher','agentstoz-use-mcp');
  mkdirSync(join(f.dir,'installed app'));mkdirSync(join(f.dir,'launcher'));
  writeFileSync(appBinary,`#!/bin/sh\nexec '${process.execPath}' '${server}' "$@"\n`,{mode:0o755});
  writeFileSync(launcher,agentsToZUseMcpLauncherScript({bundled:appBinary}),{mode:0o755});
  let effort:'auto'|'recommend'|'off'='auto';
  const everywhere=new PlatformCliEverywhere({store:f.store,launcher,git,executable:()=>null,home:f.home,env:f.env,shell:'/bin/zsh',autoApply:true,
    cliEffortMode:()=>effort,
    aiAccounts:{hasSelection:()=>accounts.hasCustomSelections(),executable:agent=>agent==='claude'||agent==='codex'?join(f.bin,agent):null}});
  const block=()=>readFileSync(join(f.home,'.zprofile'),'utf8');
  // Untouched default: nothing is written, whatever the effort mode.
  expect((await everywhere.reconcile('start')).state).toBe('pending');
  expect(block()).not.toContain(PLATFORM_CLI_SHELL_BEGIN);
  expect(accounts.hasCustomSelections()).toBe(false);
  // 「어디서든 쓰기」 alone (or a Mac that turned it on before): project accounts only — no AI shim, at the next start either.
  await everywhere.set(true);
  await everywhere.reconcile('start');
  expect(block()).not.toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect(await everywhere.status('claude')).toMatchObject({aiTerminal:'pending',aiEffort:{chosen:false,account:false,cliEffort:'auto'}});
  // The person presses 「직접 친 AI CLI에도 켜기」: the AI shims go in although no AI account was chosen.
  await everywhere.setAiEffort(true);
  expect(block()).toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect(block().startsWith(`export PATH='${f.bin}':"$PATH"\n# the person's own line\n`)).toBe(true);
  expect(existsSync(join(f.app,'platform-cli-v1','ai-shims','claude'))).toBe(true);
  expect(await everywhere.status('claude')).toMatchObject({aiTerminal:'on',aiEffort:{chosen:true,account:false,cliEffort:'auto'}});
  // Pass-through: the shim resolves to the real CLI with the person's own login — no account directory, not pinned.
  const typed=(command:string)=>f.shell(zsh!,['-lc',command],f.repo).stdout.trim().split('\n');
  expect(typed('command -v claude')).toEqual([join(f.app,'platform-cli-v1','ai-shims','claude')]);
  expect(typed('claude mcp list')).toEqual(['host','unpinned','mcp','list']);
  expect(typed('codex exec "two words"')).toEqual(['host','exec','two words']);
  // The CLI effort mode, followed at once (no app restart): recommend keeps the shim, off takes it out, auto puts it back.
  effort='recommend';
  await everywhere.effortModeChanged();
  expect(block()).toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect((await everywhere.status('claude')).aiTerminal).toBe('on');
  effort='off';
  await everywhere.effortModeChanged();
  expect(block()).not.toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect(await everywhere.status('claude')).toMatchObject({aiTerminal:'pending',aiEffort:{chosen:true,cliEffort:'off'}});
  effort='auto';
  await everywhere.effortModeChanged();
  expect(block()).toContain('AGENTSTOZ_AI_SHIM_DIR');
  // The app moved or removed: with no AI account the typed CLI runs on its own at once, not after the launcher's 20 s wait.
  rmSync(appBinary);
  const started=Date.now();
  expect(typed('claude --version')).toEqual(['host','unpinned','--version']);
  expect(Date.now()-started).toBeLessThan(5_000);
  writeFileSync(appBinary,`#!/bin/sh\nexec '${process.execPath}' '${server}' "$@"\n`,{mode:0o755});
  // Turning it off takes the AI shims out and keeps 「어디서든 쓰기」 as it was.
  await everywhere.setAiEffort(false);
  expect(block()).not.toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect(everywhere.mode()).toBe('on');
  await everywhere.setAiEffort(true);
  // 「워크룸에서만 쓰기」 removes AgentsToZ's block and only it, forgets the choice, and refuses it until turned back on.
  await everywhere.set(false);
  expect(block()).toBe(`export PATH='${f.bin}':"$PATH"\n# the person's own line\n`);
  expect(typed('claude --version')).toEqual(['host','unpinned','--version']);
  await expect(everywhere.setAiEffort(true)).rejects.toThrow('어디서든 쓰기');
  await everywhere.set(true);
  expect(block()).not.toContain('AGENTSTOZ_AI_SHIM_DIR');
  expect((await everywhere.status()).aiEffort?.chosen).toBe(false);
},90_000);

// Review 2026-12-13: a chosen AI account is never replaced by another login, so its shim still stops without the launcher;
// the shim without an account runs the CLI itself, and asks the launcher only whether the app is there, without waiting.
test.skipIf(process.platform!=='darwin')('the AI shim stops without AgentsToZ only when an AI account is chosen',()=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'atz-ai-shim-')));dirs.push(dir);
  const real=join(dir,'claude'),missing=join(dir,'no launcher');
  writeFileSync(real,'#!/bin/sh\nprintf "real:%s\\n" "$*"\n',{mode:0o755});
  const run=(bound:boolean)=>{const shim=join(dir,`shim-${bound}`);writeFileSync(shim,aiCliShimScript('claude',missing,real,bound),{mode:0o755});
    return spawnSync(shim,['--version'],{encoding:'utf8',timeout:10_000});};
  const bound=run(true);
  expect(bound.status).toBe(127);
  expect(bound.stdout).toBe('');
  expect(bound.stderr).toContain('AgentsToZ 계정 실행기를 찾을 수 없습니다');
  expect(run(false)).toMatchObject({status:0,stdout:'real:--version\n'});
  // The launcher's readiness probe answers at once, before its wait loop, and runs nothing.
  const launcher=join(dir,'launcher'),bin=join(dir,'app-binary');
  writeFileSync(launcher,agentsToZUseMcpLauncherScript({bundled:bin}),{mode:0o755});
  const started=Date.now();
  expect(spawnSync(launcher,['--agentstoz-ready'],{timeout:10_000}).status).toBe(1);
  expect(Date.now()-started).toBeLessThan(3_000);
  writeFileSync(bin,'#!/bin/sh\necho ran\n',{mode:0o755});
  expect(spawnSync(launcher,['--agentstoz-ready'],{encoding:'utf8',timeout:10_000})).toMatchObject({status:0,stdout:''});
});

test('the managed block is appended last, moved back to the end, and removed without touching anything else',()=>{
  const before='export PATH="/opt/homebrew/bin:$PATH"\nalias ll="ls -l"\n',block=`${PLATFORM_CLI_SHELL_BEGIN}\nX\n# <<< AgentsToZ CLI accounts <<<`;
  const on=withShellBlock(before,block)!;expect(on).toBe(before+'\n'+block+'\n');
  expect(withShellBlock(on,block)).toBe(on);
  const later=on+'eval "$(other shellenv)"\n';expect(withShellBlock(later,block)).toBe(before+'eval "$(other shellenv)"\n\n'+block+'\n');
  expect(withShellBlock(on,null)).toBe(before);
  expect(withShellBlock(`${PLATFORM_CLI_SHELL_BEGIN}\nunfinished\n`,block)).toBeNull();
});

test.skipIf(process.platform!=='darwin')('AI version checks skip inherited shims from another app-data root',()=>{
  const f=fixture();
  const inherited=join(f.dir,'original app data','platform-cli-v1','ai-shims');
  const alias=join(f.dir,'path alias');
  const fallback=join(f.bin,'codex');
  mkdirSync(inherited,{recursive:true});
  mkdirSync(alias);
  writeFileSync(join(inherited,'codex'),'#!/bin/sh\nexit 97\n',{mode:0o755});
  symlinkSync(join(inherited,'codex'),join(alias,'codex'));
  writeFileSync(fallback,'#!/bin/sh\nprintf "native:%s\\n" "$@"\n',{mode:0o755});

  for(const entry of [inherited,alias]){
    const result=spawnSync(f.launcher,['ai-exec','codex','--real',fallback,'--','--version'],{
      cwd:f.repo,env:{...f.env,PATH:`${entry}:/usr/bin:/bin`},encoding:'utf8',timeout:5_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('native:--version');
  }
});

test('this Mac\'s own git helpers leave out AgentsToZ\'s routing, so nothing ever calls back into itself',()=>{
  const own={include:'/app/platform-cli-v1/git/github.gitconfig',helper:'/app/platform-cli-v1/git/credential-helper',launcher:'/home/.agentstoz/bin/agentstoz-use-mcp'};
  const entry=(origin:string,key:string,value:string)=>`${origin}\0${key}\n${value}\0`;
  const config=entry('file:/Library/gitconfig','credential.helper','osxkeychain')+entry('file:/home/.gitconfig','credential.https://github.com.helper','')
    +entry('file:/home/.gitconfig','credential.https://github.com.helper','!/opt/homebrew/bin/gh auth git-credential')
    +entry('file:'+own.include,'credential.https://github.com.helper','')+entry('file:'+own.include,'credential.https://github.com.helper',`!'${own.helper}'`)
    +entry('command line:','credential.https://github.com.helper',`!'${own.launcher}' git-credential`);
  expect(macGithubCredentialChain(config,own)).toEqual(['!/opt/homebrew/bin/gh auth git-credential']);
});

test('a project account applies in every new terminal and in git, outside Workrooms; elsewhere nothing changes',async()=>{
  if(!zsh)return;
  const f=fixture();
  writeFileSync(join(f.home,'.zshrc'),'# mine\nexport EDITOR=vim\n');writeFileSync(join(f.home,'.bash_profile'),'# bash user\n');
  // Nothing happens until a project has its own account.
  expect((await f.everywhere.reconcile('start')).state).toBe('pending');
  expect(existsSync(join(f.home,'.zprofile'))).toBe(false);expect(readFileSync(join(f.home,'.gitconfig'),'utf8')).not.toContain('include');

  await f.bind(platformCliNativeGithubId('fakeuser'));
  const on=await f.everywhere.reconcile('bind');
  expect(on).toMatchObject({state:'on',git:true});expect(on.shell).toEqual(['~/.zprofile','~/.zshrc','~/.bash_profile']);
  expect(readFileSync(join(f.home,'.zshrc'),'utf8').startsWith('# mine\nexport EDITOR=vim\n\n'+PLATFORM_CLI_SHELL_BEGIN)).toBe(true);
  expect(existsSync(join(f.home,'.bashrc'))).toBe(false);

  // Login shells (Terminal, an AI app's `zsh -lc`), interactive shells (an IDE terminal) and bash all find the shim first.
  for(const [program,args] of [[zsh,['-lc','command -v gh']],[zsh,['-ic','command -v gh']],[bash,['-lc','command -v gh']]] as const)
    expect(f.shell(program,[...args]).stdout.trim()).toBe(join(f.shims,'gh'));
  expect(f.shell(zsh,['-lc','gh pr list'],f.repo).stdout.trim()).toBe('ran:pr list:token=set');
  expect(f.shell(zsh,['-lc','gh pr list'],f.other).stdout.trim()).toBe('ran:pr list:token=');
  const reveal=f.shell(zsh,['-lc','gh auth token'],f.repo);expect(reveal.stdout).not.toContain(projectToken);expect(reveal.status).not.toBe(0);

  // git from any terminal or app: the project's account in its folder, this Mac's helpers everywhere else.
  expect(f.fill(f.repo).stdout).toContain(`password=${projectToken}`);
  expect(f.fill(f.other).stdout).toContain('password=mac-keychain');
  expect(f.fill(f.repo,'gitlab.com').stdout).toContain('password=mac-keychain');

  // Following this Mac again applies to the next command, with nothing rewritten.
  const zshrc=readFileSync(join(f.home,'.zshrc'),'utf8');
  await f.bind(PLATFORM_CLI_DEFAULT_ACCOUNT);
  expect(f.shell(zsh,['-lc','gh pr list'],f.repo).stdout.trim()).toBe('ran:pr list:token=');
  expect(f.fill(f.repo).stdout).toContain('password=mac-keychain');
  await f.everywhere.reconcile('start');expect(readFileSync(join(f.home,'.zshrc'),'utf8')).toBe(zshrc);
},60_000);

test('later tools cannot quietly take priority, a symlinked startup file stays a link, and off restores everything',async()=>{
  const f=fixture();
  const real=join(f.dir,'dotfiles-zshrc');writeFileSync(real,'# managed elsewhere\n');symlinkSync(real,join(f.home,'.zshrc'));
  const gitconfig=readFileSync(join(f.home,'.gitconfig'),'utf8');
  await f.bind(platformCliNativeGithubId('fakeuser'));await f.everywhere.reconcile('bind');
  expect(lstatSync(join(f.home,'.zshrc')).isSymbolicLink()).toBe(true);expect(readFileSync(real,'utf8')).toContain(PLATFORM_CLI_SHELL_BEGIN);

  // Another tool adds its own github.com helper after AgentsToZ (as `gh auth setup-git` does), and a PATH line after the block.
  execFileSync(git,['config','--global','--add','credential.https://github.com.helper',''],{env:f.env});
  execFileSync(git,['config','--global','--add','credential.https://github.com.helper','!other-helper'],{env:f.env});
  writeFileSync(real,readFileSync(real,'utf8')+'export PATH="/elsewhere:$PATH"\n');
  expect((await f.everywhere.status()).state).toBe('partial');
  expect((await f.everywhere.reconcile('git-setup')).state).toBe('on');
  expect(readFileSync(real,'utf8').trimEnd().endsWith('# <<< AgentsToZ CLI accounts <<<')).toBe(true);
  expect(f.fill(f.repo).stdout).toContain(`password=${projectToken}`);

  // Off: AgentsToZ's block, include and files are gone; git uses this Mac's helpers again, also for the project.
  const off=await f.everywhere.set(false);expect(off).toMatchObject({state:'off',git:false,shell:[]});
  expect(readFileSync(real,'utf8')).toBe('# managed elsewhere\nexport PATH="/elsewhere:$PATH"\n');
  expect(readFileSync(join(f.home,'.gitconfig'),'utf8')).not.toContain('platform-cli-v1');
  expect(readFileSync(join(f.home,'.gitconfig'),'utf8').startsWith(gitconfig)).toBe(true);
  expect(existsSync(platformCliGitFiles(join(f.app,'platform-cli-v1')).helper)).toBe(false);
  // A new binding does not turn it back on once the person turned it off.
  await f.bind(platformCliNativeGithubId('fakeuser'));expect((await f.everywhere.reconcile('bind')).state).toBe('off');
  expect(f.fill(f.repo).stdout).not.toContain(projectToken);
},60_000);

test('without AgentsToZ the git helper falls back to this Mac\'s own helpers instead of breaking git',async()=>{
  const f=fixture();
  await f.bind(platformCliNativeGithubId('fakeuser'));await f.everywhere.reconcile('bind');
  rmSync(f.launcher);
  expect(f.fill(f.other).stdout).toContain('password=mac-keychain');
},60_000);

test.skipIf(process.platform!=='darwin')('a folder registered as several projects keeps the AI account one of them chose; two different choices stop',async()=>{
  const f=fixture(),accounts=new CliAccountStore(f.app);
  const first=await accounts.create('codex','First',crypto.randomUUID()),second=await accounts.create('codex','Second',crypto.randomUUID());
  writeFileSync(join(f.bin,'codex'),'#!/bin/sh\nprintf "%s\\n" "${CODEX_HOME:-host}"\n',{mode:0o755});
  // One folder, two servers: a row per port. The app never collapses rows that have a port (src/App.tsx dedupeFolderRows).
  writeFileSync(join(f.app,'ports.json'),JSON.stringify([{id:'project-1',port:3000,folderPath:f.repo},{id:'project-2',port:8000,folderPath:f.repo},{id:'elsewhere',folderPath:f.other}]));
  const typed=()=>spawnSync(f.launcher,['ai-exec','codex','--real',join(f.bin,'codex'),'--','--version'],{cwd:f.repo,env:f.env,encoding:'utf8',timeout:30_000});
  // A choice somewhere on this Mac turns the lookup on; this folder's projects chose nothing, so it stays this Mac's login.
  await accounts.setProject('elsewhere','codex',second.id,crypto.randomUUID());
  const untouched=typed();
  expect(untouched.stderr).toBe('');expect(untouched.stdout.trim()).toBe('host');expect(untouched.status).toBe(0);
  // One of them chose: the folder starts under that account.
  await accounts.setProject('project-2','codex',first.id,crypto.randomUUID());
  expect(typed().stdout.trim()).toBe(accounts.directory(first.id));
  await accounts.setProject('project-1','codex',first.id,crypto.randomUUID());
  expect(typed().stdout.trim()).toBe(accounts.directory(first.id));
  // Two different accounts for one folder: the CLI does not start under either, nor under this Mac's login.
  await accounts.setProject('project-1','codex',second.id,crypto.randomUUID());
  const stopped=typed();
  expect(stopped.status).toBe(1);expect(stopped.stdout).toBe('');expect(stopped.stderr).toContain('서로 다르게');
  // 「이 Mac 원래 로그인」 chosen by a project is a choice too, not the absence of one.
  await accounts.setProject('project-1','codex',HOST_CLI_ACCOUNT_ID,crypto.randomUUID());
  expect(typed().status).toBe(1);
  await accounts.setProject('project-2','codex',HOST_CLI_ACCOUNT_ID,crypto.randomUUID());
  expect(typed().stdout.trim()).toBe('host');
},60_000);
