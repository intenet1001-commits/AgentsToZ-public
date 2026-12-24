/**
 * 「에포트 자동」 for CLIs on Windows outside a Workroom: the same effort host (src/externalCliEffortHost.ts) on ConPTY
 * (src/windowsPty.ts), reached from a window AgentsToZ opens (cmd.exe in Windows Terminal, src/windowsCommandLaunch.ts)
 * and from a CLI typed in PowerShell (a profile block of functions that call `ai-exec`).
 *
 * Everything here is text building, so it is checked off Windows too.
 */
import {dirname,join,win32} from 'node:path';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';

/** One argument as a Windows program reads it (CommandLineToArgvW / the MSVC runtime), quoted only when needed. */
export function windowsArg(value: string): string {
  if (value !== '' && /^[A-Za-z0-9_\-.:\\/=@+,]+$/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/**
 * One argument on a cmd.exe line (a batch file's, or the window's hosted line), quoted the way Rust's standard library
 * quotes batch arguments (CVE-2024-24576, "BatBadBut"). `windowsArg`'s `\"` is no escape to cmd.exe: a quote inside the
 * request flipped cmd's quote state, and a following `&`, `|`, `<` or `>` ran as a second command (review, 2026-12-01).
 * Here every argument with a symbol is quoted, an inner `"` doubles (cmd's quote state stays on; the CLI reads one `"`),
 * backslashes before a quote double, and `%` becomes `%%cd:~,%` so `%PATH%` is never expanded. A line break or NUL
 * cannot cross cmd.exe: refused, so nothing starts with a cut request.
 */
export function windowsCmdArg(value: string): string {
  if (/[\n\0]/.test(value)) throw new WindowsCmdArgError();
  let quote = value === '' || value.endsWith('\\');
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f || code < 0x80 && !/[A-Za-z0-9#$*+\-./:?@\\_]/.test(char)) quote = true;
  }
  let out = quote ? '"' : '', backslashes = 0;
  for (const char of value) {
    if (char === '\\') {backslashes++; out += char; continue;}
    if (char === '"') out += '\\'.repeat(backslashes) + '"';
    else if (char === '%' || char === '\r') out += '%%cd:~,';
    backslashes = 0; out += char;
  }
  return quote ? out + '\\'.repeat(backslashes) + '"' : out;
}
export class WindowsCmdArgError extends Error {
  constructor() {super('줄바꿈이 든 인자는 Windows 명령 줄로 넘길 수 없어 시작하지 않았습니다.');}
}

/** cmd.exe runs batch files; ConPTY's CreateProcess needs cmd.exe for them (npm's `claude.cmd`, `codex.cmd`). */
export const windowsBatchFile = (path: string) => /\.(?:cmd|bat)$/i.test(path);

/**
 * How the host starts `argv` on ConPTY. A batch file, or a cmd.exe line, goes through `cmd.exe /D /S /C "<line>"`:
 * /S strips only the outer quotes, so the line inside keeps its own quoting.
 */
export function windowsHostLaunch(input: {argv: readonly string[]; comspec?: string}): {file: string; args: string[]; commandLine?: string} {
  const [file, ...rest] = input.argv;
  if (!file) throw Error('실행 파일이 비어 있습니다.');
  if (!windowsBatchFile(file)) return {file, args: rest};
  return windowsCmdLine([file, ...rest].map(windowsCmdArg).join(' '), input.comspec);
}
/** `/V:OFF`: a `!` in a request is never a delayed variable, whatever the registry says. */
export function windowsCmdLine(line: string, comspec?: string): {file: string; args: string[]; commandLine: string} {
  return {file: comspec?.trim() || 'cmd.exe', args: [], commandLine: `/D /V:OFF /S /C "${line}"`};
}

/**
 * What a window AgentsToZ opens hands to the wrapper on Windows. cmd.exe expands `%` and reads `&`, `|`, `^` and quotes
 * in its own way, so the request, paths and command travel base64-encoded in one environment variable set on the same
 * cmd line; the wrapper removes it before the CLI starts.
 */
export const EFFORT_CLI_PAYLOAD_ENV = 'AGENTSTOZ_EFFORT_CLI';
export const EFFORT_CLI_PAYLOAD_FLAG = '--agentstoz-effort-cli-env';
export interface WindowsEffortCliPayload {
  appDataDir: string; agent: AiTerminalAgent; executable: string;
  /** A cmd.exe line, e.g. `set "CODEX_HOME=" && "C:\…\codex.exe" --flag`. */
  command: string; trailing: string[]; firstEffort?: WorkroomEffortLevel;
}
export function encodeWindowsEffortPayload(payload: WindowsEffortCliPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}
export function decodeWindowsEffortPayload(text: string | undefined): WindowsEffortCliPayload | null {
  if (!text || text.length > 64 * 1024 || !/^[A-Za-z0-9+/=]+$/.test(text)) return null;
  try {
    const value = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    const strings = (list: unknown) => Array.isArray(list) && list.every(item => typeof item === 'string');
    if (!value || typeof value.appDataDir !== 'string' || !['claude', 'codex', 'agy', 'hermes'].includes(value.agent)
      || typeof value.executable !== 'string' || typeof value.command !== 'string' || !value.command.trim()
      || !strings(value.trailing)) return null;
    const firstEffort = ['low', 'medium', 'high'].includes(value.firstEffort) ? value.firstEffort : undefined;
    return {appDataDir: value.appDataDir, agent: value.agent, executable: value.executable, command: value.command,
      trailing: value.trailing, ...(firstEffort ? {firstEffort} : {})};
  } catch {return null;}
}
/** The cmd.exe line that starts the wrapper. Only base64 and the launcher's own quoted path reach cmd.exe's parser. */
export function windowsEffortCliCommand(payload: WindowsEffortCliPayload, launcher: readonly string[]): string {
  return `set "${EFFORT_CLI_PAYLOAD_ENV}=${encodeWindowsEffortPayload(payload)}" && `
    + [...launcher, EFFORT_CLI_PAYLOAD_FLAG].map(part => `"${part.replace(/"/g, '')}"`).join(' ');
}
/** The CLI line the host runs in cmd.exe on ConPTY: the native command, then launch options, then a first message. */
export function windowsExternalCliCommandLine(agent: string, command: string, trailing: readonly string[], launch: readonly string[], codexStatusLine: string): string {
  // Words the window appended and a first message are the person's text: cmd-safe quoting (windowsCmdArg), never windowsArg.
  return [command, ...launch.map(windowsCmdArg), ...(agent === 'codex' ? ['-c', windowsCmdArg(codexStatusLine)] : []), ...trailing.map(windowsCmdArg)].join(' ');
}

/**
 * A CLI typed in PowerShell: its words, as base64 of a JSON string array, in this variable; `ai-exec … --real <path>
 * --args-env` reads it (src/platformCliCommand.ts). The flag, not the variable's presence, says the words are there,
 * so a variable left in some environment never adds words to a plain `ai-exec … --`.
 */
export const AI_EXEC_ARGS_ENV = 'AGENTSTOZ_AI_EXEC_ARGS';
export const AI_EXEC_ARGS_FLAG = '--args-env';
export function decodeAiExecArgs(text: string | undefined): string[] | null {
  if (text === undefined || text.length > 256 * 1024 || !/^[A-Za-z0-9+/=]*$/.test(text)) return null;
  try {
    const value = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    // A PowerShell that unrolls a one-word array writes the bare string.
    if (typeof value === 'string') return [value];
    return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : null;
  } catch {return null;}
}

/** PowerShell single-quoted string: nothing inside is expanded, `'` doubles. */
export const powershellLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * The PowerShell profile block (between the same markers as the zsh/bash block, src/platformCliEverywhere.ts) that
 * routes a typed `claude`, `codex`, `agy` or `hermes` through `ai-exec`, which hosts it only when it is interactive and
 * this PC's effort setting is on, and otherwise runs it attached exactly as before. A function wins over the npm
 * `.ps1`/`.cmd` shims on PATH; `--` is quoted so Windows PowerShell 5.1 passes it on instead of eating it.
 */
export function powershellAiShimBlock(input: {begin: string; end: string; launcher: string; executables: Partial<Record<AiTerminalAgent, string>>; shimDirEnv: string; shimDir: string;
  /** Whether a file exists: npm's `claude.ps1` beside `claude.cmd` is what PowerShell ran before this block. */
  exists?: (path: string) => boolean}): string | null {
  const lines: string[] = [];
  for (const agent of ['claude', 'codex', 'agy', 'hermes'] as const) {
    const real = input.executables[agent];
    if (!real || !win32.isAbsolute(real)) continue;
    const launcher = powershellLiteral(input.launcher), target = powershellLiteral(real);
    // Without the launcher the CLI runs as PowerShell ran it before: npm's .ps1 when there is one, never cmd.exe's re-parse.
    const ps1 = windowsBatchFile(real) ? real.replace(/\.(?:cmd|bat)$/i, '.ps1') : null;
    const direct = ps1 && input.exists?.(ps1) ? powershellLiteral(ps1) : target;
    /**
     * The launcher is a batch file, and PowerShell starts one through cmd.exe, quoting an argument only when it has a
     * space: `claude 'R&D'` became the request 「R」 and a command `D`, and `%PATH%` was expanded (review, 2026-12-01).
     * So the typed words never reach cmd.exe: they travel as base64 JSON in one environment variable (removed again
     * right after), and only fixed words and the two quoted paths are on the line.
     */
    lines.push(`function global:${agent} { if (Test-Path -LiteralPath ${launcher}) { `
      + `$env:${AI_EXEC_ARGS_ENV} = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -InputObject @($args | ForEach-Object { [string]$_ })))); `
      + `try { & ${launcher} 'ai-exec' '${agent}' '--real' ${target} '${AI_EXEC_ARGS_FLAG}' } finally { Remove-Item -LiteralPath 'Env:${AI_EXEC_ARGS_ENV}' -ErrorAction SilentlyContinue } `
      + `} else { & ${direct} @args } }`);
  }
  if (!lines.length) return null;
  return [input.begin,
    '# 아젠투지 설정 → CLI 계정 전환에서 끄면 이 부분이 지워집니다.',
    `$env:${input.shimDirEnv} = ${powershellLiteral(input.shimDir)}`,
    ...lines,
    input.end].join('\n');
}

/** The PowerShell profile files to keep the block in: Windows PowerShell 5.1's always, PowerShell 7's when its folder exists. */
export function powershellProfileFiles(input: {documents: string; exists: (path: string) => boolean}): string[] {
  // The host's own path rules: win32 on Windows, and the test's folders elsewhere.
  const legacy = join(input.documents, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1');
  const core = join(input.documents, 'PowerShell', 'Microsoft.PowerShell_profile.ps1');
  return [legacy, ...(input.exists(dirname(core)) || input.exists(core) ? [core] : [])];
}

const WIN32_INPUT_MODE = ['\x1b[?9001h', '\x1b[?9001l'] as const;
/**
 * ConPTY asks its terminal for win32-input-mode (`ESC[?9001h`) when a session starts (measured on 2호, 2026-12-01).
 * Passed on, the person's terminal then sends every key as `ESC[13;28;13;1;0;1_` instead of `\r`, so the host never saw an
 * Enter and every request went out unchanged. ConPTY reads plain VT input just as well, so the request is dropped from
 * what the host shows; the CLI's other bytes pass unchanged. A sequence split across reads is held until it is whole.
 */
export function win32InputModeFilter(): {push(text: string): string; flush(): string} {
  let carry = '';
  return {
    push(text) {
      let value = carry + text;carry = '';
      for (const sequence of WIN32_INPUT_MODE) value = value.split(sequence).join('');
      for (let size = Math.min(value.length, WIN32_INPUT_MODE[0].length - 1); size > 0; size--) {
        const tail = value.slice(-size);
        if (WIN32_INPUT_MODE.some(sequence => sequence.startsWith(tail))) {carry = tail;value = value.slice(0, -size);break;}
      }
      return value;
    },
    flush() {const rest = carry;carry = '';return rest;},
  };
}
/** Written once when the host starts on Windows: a terminal left in win32-input-mode by an earlier ConPTY session sends VT again. */
export const WIN32_INPUT_MODE_OFF = WIN32_INPUT_MODE[1];
