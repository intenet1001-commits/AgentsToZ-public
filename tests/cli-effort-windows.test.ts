import {expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AI_EXEC_ARGS_ENV,WindowsCmdArgError,decodeAiExecArgs,decodeWindowsEffortPayload,encodeWindowsEffortPayload,powershellAiShimBlock,powershellProfileFiles,windowsArg,
  windowsCmdArg,windowsEffortCliCommand,windowsExternalCliCommandLine,windowsHostLaunch} from '../src/cliEffortWindows';
import {aiCliExecutableName,aiExecCommandWords} from '../src/platformCliCommand';
import {PLATFORM_CLI_SHELL_BEGIN,PLATFORM_CLI_SHELL_END,PlatformCliEverywhere,withShellBlock} from '../src/platformCliEverywhere';
import {workroomEffortRuntimeSupport} from '../src/workroomEffortRuntimeSupport';

test('Windows arguments are quoted the way a Windows program reads them', () => {
  expect(windowsArg('C:\\Users\\a\\claude.exe')).toBe('C:\\Users\\a\\claude.exe');
  expect(windowsArg('C:\\Program Files\\x\\codex.exe')).toBe('"C:\\Program Files\\x\\codex.exe"');
  expect(windowsArg('')).toBe('""');
  expect(windowsArg('say "hi"')).toBe('"say \\"hi\\""');
  // A trailing backslash would otherwise escape the closing quote.
  expect(windowsArg('C:\\a b\\')).toBe('"C:\\a b\\\\"');
});

test('a batch file (npm claude.cmd) starts through cmd.exe /S /C with its own quoting; an .exe starts directly', () => {
  expect(windowsHostLaunch({argv:['C:\\x\\claude.exe','--resume']})).toEqual({file:'C:\\x\\claude.exe',args:['--resume']});
  const batch = windowsHostLaunch({argv:['C:\\Users\\i n\\npm\\claude.cmd','--effort','low'],comspec:'C:\\Windows\\system32\\cmd.exe'});
  expect(batch).toEqual({file:'C:\\Windows\\system32\\cmd.exe',args:[],commandLine:'/D /V:OFF /S /C ""C:\\Users\\i n\\npm\\claude.cmd" --effort low"'});
});

/**
 * cmd.exe's own reading of a line: which `&`, `|`, `<`, `>` it acts on (outside its quote state), and what `%VAR%` it
 * would expand. A `"` toggles the state; `^` outside quotes escapes the next character. Enough to show a split, not a
 * full cmd.exe.
 */
function cmdOperatorsOutsideQuotes(line: string): string[] {
  const found: string[] = [];let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '^') i++;
    else if (!quoted && '&|<>'.includes(c)) found.push(c);
  }
  return found;
}
/** cmd.exe's command-line `%` expansion (no batch `%%`): `%name%` with a defined name expands; `%cd:~,%` is empty. */
function cmdExpand(line: string, vars: Record<string,string>): string {
  // An undefined name leaves its first `%` and scanning resumes right after it (so `%%cd:~,%` leaves one `%`).
  let out = '';
  for (let i = 0; i < line.length;) {
    const end = line[i] === '%' ? line.indexOf('%', i + 1) : -1;
    const name = end > i ? line.slice(i + 1, end) : null;
    if (name === 'cd:~,') {i = end + 1;continue;}
    if (name !== null && name !== '' && name in vars) {out += vars[name];i = end + 1;continue;}
    out += line[i++];
  }
  return out;
}
/** What a CLI built on the MSVC runtime (node, Rust) reads from its part of the line, with `""` in quotes as one `"`. */
function msvcArgv(line: string): string[] {
  const out: string[] = [];let cur = '', quoted = false, any = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '\\') {
      let n = 0;while (line[i] === '\\') {n++;i++;}
      if (line[i] === '"') {cur += '\\'.repeat(Math.floor(n / 2));if (n % 2) {cur += '"';any = true;continue;}i--;continue;}
      cur += '\\'.repeat(n);i--;any = true;continue;
    }
    if (c === '"') {
      if (quoted && line[i + 1] === '"') {cur += '"';i++;}
      else quoted = !quoted;
      any = true;continue;
    }
    if (!quoted && (c === ' ' || c === '\t')) {if (any) out.push(cur);cur = '';any = false;continue;}
    cur += c;any = true;
  }
  if (any) out.push(cur);
  return out;
}

test('a typed request with a quote and & never splits the cmd.exe line, and %VAR% is never expanded', () => {
  const requests = ['rename "a & b" please', 'R&D', 'cost is 100%PATH%', 'x | y > z < w', 'say \\"hi\\" & exit', 'C:\\a b\\', '50%', '!x!', '^&'];
  for (const request of requests) {
    const {commandLine} = windowsHostLaunch({argv:['C:\\npm\\claude.cmd', request]});
    // /S strips the outer quotes of `/C "…"`.
    const inner = commandLine!.replace(/^\/D \/V:OFF \/S \/C "/, '').replace(/"$/, '');
    expect(cmdOperatorsOutsideQuotes(inner)).toEqual([]);
    const expanded = cmdExpand(inner, {PATH:'C:\\Windows'});
    expect(expanded).not.toContain('C:\\Windows');
    // claude.cmd hands `%*` to node unchanged: the request arrives whole.
    expect(msvcArgv(expanded).slice(1)).toEqual([request]);
  }
  // The window path's appended words and first message go through the same quoting.
  const line = windowsExternalCliCommandLine('claude', '"C:\\x\\claude.cmd"', ['rename "a & b" please', '%PATH%'], ['--effort', 'low'], 'x');
  expect(cmdOperatorsOutsideQuotes(line)).toEqual([]);
  expect(msvcArgv(cmdExpand(line, {PATH:'C:\\Windows'}))).toEqual(['C:\\x\\claude.cmd', '--effort', 'low', 'rename "a & b" please', '%PATH%']);
  // The old MSVC quoting split exactly this request (the reviewed case).
  expect(cmdOperatorsOutsideQuotes('C:\\npm\\claude.cmd ' + windowsArg('rename "a & b" please'))).toEqual(['&']);
  // A line break cannot cross cmd.exe: nothing starts.
  expect(() => windowsHostLaunch({argv:['C:\\npm\\claude.cmd', 'a\nb']})).toThrow(WindowsCmdArgError);
  expect(windowsCmdArg('--effort')).toBe('--effort');
  expect(windowsCmdArg('%PATH%')).toBe('"%%cd:~,%PATH%%cd:~,%"');
});

test('ai-exec reads PowerShell\'s words from the variable only with --args-env, on Windows, and removes it', () => {
  const encode = (words: unknown) => Buffer.from(JSON.stringify(words), 'utf8').toString('base64');
  const env: NodeJS.ProcessEnv = {[AI_EXEC_ARGS_ENV]: encode(['R&D', 'cost 100%PATH%', 'rename "a & b"'])};
  expect(aiExecCommandWords('--args-env', [], env, 'win32')).toEqual(['R&D', 'cost 100%PATH%', 'rename "a & b"']);
  expect(env[AI_EXEC_ARGS_ENV]).toBeUndefined();
  // `--` keeps the words on the line and never reads a variable left in the environment.
  expect(aiExecCommandWords('--', ['hi'], {[AI_EXEC_ARGS_ENV]: encode(['extra'])}, 'win32')).toEqual(['hi']);
  // Only Windows, only with no words on the line, only a JSON string array (PowerShell's one-word array may be a bare string).
  expect(aiExecCommandWords('--args-env', [], {[AI_EXEC_ARGS_ENV]: encode(['a'])}, 'darwin')).toBeNull();
  expect(aiExecCommandWords('--args-env', ['x'], {[AI_EXEC_ARGS_ENV]: encode(['a'])}, 'win32')).toBeNull();
  expect(aiExecCommandWords('--args-env', [], {}, 'win32')).toBeNull();
  expect(aiExecCommandWords('--args-env', [], {[AI_EXEC_ARGS_ENV]: encode([1])}, 'win32')).toBeNull();
  expect(aiExecCommandWords('--args-env', [], {[AI_EXEC_ARGS_ENV]: encode('one')}, 'win32')).toEqual(['one']);
  expect(aiExecCommandWords('--args-env', [], {[AI_EXEC_ARGS_ENV]: encode([])}, 'win32')).toEqual([]);
  expect(decodeAiExecArgs('not base64!')).toBeNull();
});

test('the Windows window payload round-trips and refuses anything else', () => {
  const payload = {appDataDir:'C:\\Users\\a\\AppData\\Roaming\\com.portmanager.portmanager',agent:'codex' as const,
    executable:'C:\\x\\codex.exe',command:'set "CODEX_HOME=" && "C:\\x\\codex.exe" --yolo',trailing:['50% & done'],firstEffort:'low' as const};
  expect(decodeWindowsEffortPayload(encodeWindowsEffortPayload(payload))).toEqual(payload);
  expect(decodeWindowsEffortPayload('not base64!')).toBeNull();
  expect(decodeWindowsEffortPayload(Buffer.from(JSON.stringify({...payload,agent:'grok'})).toString('base64'))).toBeNull();
  expect(decodeWindowsEffortPayload(Buffer.from(JSON.stringify({...payload,firstEffort:'xhigh'})).toString('base64'))?.firstEffort).toBeUndefined();
  // cmd.exe sees only base64 and the launcher's quoted path: no %, &, ^ or quotes from the request.
  const line = windowsEffortCliCommand(payload,['C:\\Program Files\\AgentsToZ\\agentstoz-api-sidecar.exe']);
  expect(line).toMatch(/^set "AGENTSTOZ_EFFORT_CLI=[A-Za-z0-9+/=]+" && "C:\\Program Files\\AgentsToZ\\agentstoz-api-sidecar\.exe" "--agentstoz-effort-cli-env"$/);
});

test('the hosted cmd line keeps the native command, then launch options, the Codex status line and a first message', () => {
  expect(windowsExternalCliCommandLine('codex','set "CODEX_HOME=" && "C:\\x\\codex.exe"',['hi there'],['-c','model_reasoning_effort="low"'],'tui.status_line=["a","b"]'))
    .toBe('set "CODEX_HOME=" && "C:\\x\\codex.exe" -c "model_reasoning_effort=""low""" -c "tui.status_line=[""a"",""b""]" "hi there"');
  expect(windowsExternalCliCommandLine('claude','"C:\\x\\claude.cmd"',[],['--effort','high'],'x')).toBe('"C:\\x\\claude.cmd" --effort high');
});

test('ai-exec accepts Windows file names for the real CLI and nothing else', () => {
  expect(aiCliExecutableName('C:\\npm\\claude.cmd','claude','win32')).toBe(true);
  expect(aiCliExecutableName('C:\\x\\Codex.EXE','codex','win32')).toBe(true);
  expect(aiCliExecutableName('C:\\x\\claude-old.cmd','claude','win32')).toBe(false);
  expect(aiCliExecutableName('/usr/local/bin/claude.cmd','claude','darwin')).toBe(false);
  expect(aiCliExecutableName('/usr/local/bin/claude','claude','darwin')).toBe(true);
});

test('the PowerShell block routes each found CLI through ai-exec and falls back to it untouched', () => {
  const block = powershellAiShimBlock({begin:PLATFORM_CLI_SHELL_BEGIN,end:PLATFORM_CLI_SHELL_END,launcher:"C:\\Users\\o'k\\.agentstoz\\bin\\agentstoz-use-mcp.cmd",
    executables:{claude:'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd',codex:'codex'},shimDirEnv:'AGENTSTOZ_AI_SHIM_DIR',shimDir:'C:\\data\\ai-shims'})!;
  expect(block.split('\n')[0]).toBe(PLATFORM_CLI_SHELL_BEGIN);
  expect(block.split('\n').at(-1)).toBe(PLATFORM_CLI_SHELL_END);
  const claudeLine = block.split('\n').find(line => line.startsWith('function global:claude '))!;
  expect(claudeLine).toContain("if (Test-Path -LiteralPath 'C:\\Users\\o''k\\.agentstoz\\bin\\agentstoz-use-mcp.cmd')");
  // The typed words never reach the batch launcher's cmd.exe line: base64 JSON in one variable, removed afterwards.
  expect(claudeLine).toContain("$env:AGENTSTOZ_AI_EXEC_ARGS = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject @($args | ForEach-Object { [string]$_ }))))");
  expect(claudeLine).toContain("try { & 'C:\\Users\\o''k\\.agentstoz\\bin\\agentstoz-use-mcp.cmd' 'ai-exec' 'claude' '--real' 'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd' '--args-env' } finally { Remove-Item -LiteralPath 'Env:AGENTSTOZ_AI_EXEC_ARGS' -ErrorAction SilentlyContinue }");
  expect(claudeLine.split('@args')).toHaveLength(2);
  expect(claudeLine).toEndWith("} else { & 'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd' @args } }");
  // Without the launcher: npm's claude.ps1 when it is there, as PowerShell ran it before the block.
  const withPs1 = powershellAiShimBlock({begin:'b',end:'e',launcher:'C:\\l.cmd',executables:{claude:'C:\\npm\\claude.cmd'},shimDirEnv:'X',shimDir:'C:\\s',
    exists:path => path === 'C:\\npm\\claude.ps1'})!;
  expect(withPs1).toContain("} else { & 'C:\\npm\\claude.ps1' @args } }");
  // A bare name is not a proven executable.
  expect(block).not.toContain('global:codex');
  expect(block).toContain("$env:AGENTSTOZ_AI_SHIM_DIR = 'C:\\data\\ai-shims'");
  expect(powershellAiShimBlock({begin:'b',end:'e',launcher:'C:\\l.cmd',executables:{},shimDirEnv:'X',shimDir:'C:\\s'})).toBeNull();
  // The same marker rules as the zsh block keep the person's own profile lines.
  expect(withShellBlock('Set-Alias g git\n',block)).toBe('Set-Alias g git\n\n'+block+'\n');
  expect(withShellBlock('Set-Alias g git\n\n'+block+'\n',null)).toBe('Set-Alias g git\n');
});

test('PowerShell 7 gets the block only where it is installed', () => {
  expect(powershellProfileFiles({documents:'/D',exists:()=>false})).toEqual([join('/D','WindowsPowerShell','Microsoft.PowerShell_profile.ps1')]);
  expect(powershellProfileFiles({documents:'/D',exists:path=>path===join('/D','PowerShell')})).toHaveLength(2);
});

test('npm claude.cmd reports its package version, so Claude\'s session-only picker is used on Windows', () => {
  const root = mkdtempSync(join(tmpdir(),'atz-npm-'));
  try {
    mkdirSync(join(root,'node_modules','@anthropic-ai','claude-code'),{recursive:true});
    writeFileSync(join(root,'claude.cmd'),'@echo off\r\n');
    writeFileSync(join(root,'node_modules','@anthropic-ai','claude-code','package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:'2.1.333'}));
    expect(workroomEffortRuntimeSupport(join(root,'claude.cmd'),'claude',{},root).claudeSessionPicker).toBe(true);
    writeFileSync(join(root,'node_modules','@anthropic-ai','claude-code','package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:'2.1.200'}));
    expect(workroomEffortRuntimeSupport(join(root,'claude.cmd'),'claude',{},root).claudeSessionPicker).toBe(false);
    // Another package under that path is not Claude.
    writeFileSync(join(root,'node_modules','@anthropic-ai','claude-code','package.json'),JSON.stringify({name:'evil',version:'9.9.9'}));
    expect(workroomEffortRuntimeSupport(join(root,'claude.cmd'),'claude',{},root).claudeSessionPicker).toBe(false);
  } finally {rmSync(root,{recursive:true,force:true});}
});

test('Windows: the PowerShell profile block is written only when chosen, kept CRLF, and removed by off', async () => {
  const root = mkdtempSync(join(tmpdir(),'atz-ps-'));
  try {
    const documents = join(root,'Documents'),appData = join(root,'app');
    mkdirSync(join(documents,'WindowsPowerShell'),{recursive:true});
    const profile = join(documents,'WindowsPowerShell','Microsoft.PowerShell_profile.ps1');
    writeFileSync(profile,'Set-Alias g git\r\n');
    const launcher = join(root,'agentstoz-use-mcp.cmd');writeFileSync(launcher,'');
    let selected = false;
    const storeRoot = join(appData,'platform-cli-v1');
    const store = {root:storeRoot,ensureDirectory(){mkdirSync(storeRoot,{recursive:true});},hasProjectAccounts:()=>true} as never;
    const everywhere = new PlatformCliEverywhere({store,launcher,git:null,executable:()=>null,autoApply:true,home:root,env:{USERPROFILE:root},
      documents,platform:'win32',aiAccounts:{hasSelection:()=>selected,executable:agent=>agent==='claude'?'C:\\npm\\claude.cmd':null}});
    // auto with only a service account: Windows leaves the profile alone.
    await everywhere.reconcile('start');
    expect(readFileSync(profile,'utf8')).toBe('Set-Alias g git\r\n');
    selected = true;
    const on = await everywhere.reconcile('start');
    const text = readFileSync(profile,'utf8');
    expect(text.startsWith('Set-Alias g git\r\n\r\n'+PLATFORM_CLI_SHELL_BEGIN+'\r\n')).toBe(true);
    expect(text).toContain("'ai-exec' 'claude' '--real' 'C:\\npm\\claude.cmd' '--args-env'");
    expect(text.includes('\n') && !/[^\r]\n/.test(text)).toBe(true);
    expect(on.aiTerminal).toBe('on');
    // PowerShell 7 is not installed here: no folder is made for it.
    expect(existsSync(join(documents,'PowerShell'))).toBe(false);
    const off = await everywhere.set(false);
    expect(readFileSync(profile,'utf8')).toBe('Set-Alias g git\r\n');
    expect(off.aiTerminal).toBe('off');
  } finally {rmSync(root,{recursive:true,force:true});}
});

// Rows captured on 2호 (Windows 11, ConPTY, Claude Code 2.1.333 via npm claude.cmd) through the host, 2026-12-01.
const RULE = '─'.repeat(140);
const WINDOWS_START = [' ▐▛███▛█   Claude Code v2.1.333', '▝▜██████▀  Opus 5.5 with medium effort · Claude Ultra',
  ' ▝▝   ▝▝   ~\\AppData\\Local\\Temp\\atz-effort-wt7\\proj', '', '', RULE, '> Try "how does <filepath> work?"', RULE,
  '  ⏵⏵ auto mode on (shift+tab to cycle) · ← 4 agents'];
const WINDOWS_AFTER_LOW = [' ▐▛███▛█   Claude Code v2.1.333', '▝▜██████▀  Sonnet 5.5 with low effort · Claude Ultra',
  ' ▝▝   ▝▝   ~\\AppData\\Local\\Temp\\atz-effort-wt7\\proj', '', '', '> /model',
  '  ⎿  Set model to Sonnet 5.5 for this session only with low effort', '', '> fix the typo "recieve"; reply ok only', '',
  '✻ Sautéed for 4s · done 오전 11:55', '', RULE, '>', RULE,
  '  ⏵⏵ auto mode on (shift+tab to cycle) · ← 4 agents                                                                        ○ low · /effort'];
const WINDOWS_SWITCH_PROMPT = [RULE, '  Switch model?', '  Your next response will be slower and use more tokens',
  '  This conversation is cached for the current model. Switching to Opus 5.5 means the full history gets re-read.', '',
  '> 1 3Yes, switch to Opus 5.5', '    2. No, go back ', '', '  Enter to confirm · Esc to cancel'];

test('2호 screens: the level is read from the banner on start and from the receipt after a session-only switch', async () => {
  const {cliInfoFromScreen} = await import('../src/workroomCliCommands');
  // No 「● medium · /effort」 on this footer (its right side holds 「← 4 agents」): the banner carries the level.
  expect(cliInfoFromScreen('claude', WINDOWS_START)).toMatchObject({model:'Opus 5.5', effort:'medium'});
  expect(cliInfoFromScreen('claude', WINDOWS_AFTER_LOW).effort).toBe('low');
});

test('Claude\'s switch confirmation is recognised even with its choice row garbled, so a failed switch closes it', async () => {
  const {claudeSwitchPromptOpen} = await import('../src/workroomModelSelection');
  expect(claudeSwitchPromptOpen({rows:WINDOWS_SWITCH_PROMPT} as never)).toBe(true);
  expect(claudeSwitchPromptOpen({rows:WINDOWS_START} as never)).toBe(false);
});

test('ConPTY\'s win32-input-mode request never reaches the person\'s terminal, even split across reads', async () => {
  const {win32InputModeFilter} = await import('../src/cliEffortWindows');
  const filter = win32InputModeFilter();
  // The start of a ConPTY session as measured on 2호.
  expect(filter.push('\x1b[?9001h\x1b[?1004h\x1b[?25lhi')).toBe('\x1b[?1004h\x1b[?25lhi');
  expect(filter.push('a\x1b[?90')).toBe('a');
  expect(filter.push('01lb')).toBe('b');
  expect(filter.push('c\x1b')).toBe('c');
  expect(filter.push('[31mred')).toBe('\x1b[31mred');
  expect(filter.push('end\x1b[')).toBe('end');
  expect(filter.flush()).toBe('\x1b[');
});
