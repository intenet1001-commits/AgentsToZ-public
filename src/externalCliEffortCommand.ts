import {basename,isAbsolute,join} from 'node:path';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortMode} from './workroomEffortMode';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';
import {planWorkroomEffort} from './workroomEffortSession';
const quote = (text: string) => "'" + text.replaceAll("'", "'\"'\"'") + "'";

/** Wrap the existing native command without changing its permissions, account, model or cwd. */
export function externalCliEffortCommand(input: {
  agent: AiTerminalAgent; executable: string; command: string; appDataDir: string;
  launcher: string[]; platform: NodeJS.Platform;
  /** Positional arguments that must come last, such as a first message (`-- <prompt>`, src/aiTerminalPromptArgs.ts). */
  trailingArgs?: readonly string[];
  /** The level planned for that first request (externalLaunchEffortLevel). The wrapper decides in the CLI's own shell
   *  whether the launch flag may be given (externalFirstEffortArgs); without the wrapper nothing is added. */
  firstEffort?: WorkroomEffortLevel;
}): string {
  const trailing = input.trailingArgs ?? [];
  if (input.platform !== 'darwin') return [input.command, ...trailing.map(quote)].join(' ');
  const first = input.firstEffort && FIRST_EFFORT_LEVELS.includes(input.firstEffort) ? `${FIRST_EFFORT_ENV}=${quote(input.firstEffort)} ` : '';
  return `APP_DATA_DIR=${quote(input.appDataDir)} ${first}${[...input.launcher,'--agentstoz-effort-cli',input.agent,input.executable,input.command,...trailing].map(quote).join(' ')}`;
}
/** Hands the planned first-request level to the wrapper; the wrapper removes it before the CLI starts. */
export const FIRST_EFFORT_ENV = 'AGENTSTOZ_FIRST_EFFORT';
const FIRST_EFFORT_LEVELS: readonly string[] = ['low', 'medium', 'high'];

/** Older CLIs and fixed-effort models still open in Orca. The documented
 * headless /effort query reads the active model without making a model turn. */
export async function externalAgyLaunchEffortSupported(executable:string,cwd:string,level:WorkroomEffortLevel):Promise<boolean>{
  if(!isAbsolute(executable)||!isAbsolute(cwd)||!FIRST_EFFORT_LEVELS.includes(level))return false;
  try{
    const run=async(args:string[])=>{
      const child=Bun.spawn([executable,...args],{cwd,stdin:'ignore',stdout:'pipe',stderr:'pipe',signal:AbortSignal.timeout(2500)});
      const [stdout,stderr,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
      return code===0&&stdout.length+stderr.length<=64*1024?{stdout,stderr}:null;
    };
    const help=await run(['--help']);
    if(!help||!/^\s*--effort\s+.+current CLI session/im.test(help.stdout+'\n'+help.stderr))return false;
    const read=await run(['-p','/effort','--output-format','json']);
    if(!read)return false;
    const result=JSON.parse(read.stdout),catalog=result?.command?.data;
    return result?.status==='SUCCESS'&&result.num_turns===0&&result.command.name==='effort'
      &&catalog?.adjustable===true&&Array.isArray(catalog.available)&&catalog.available.includes(level);
  }catch{return false;}
}

export function externalCliEffortLauncher(execPath: string, root: string, bundled: boolean): string[] {
  return bundled || /^agentstoz-api-sidecar(?:\.exe)?$/i.test(basename(execPath)) ? [execPath] : [execPath,'--no-env-file',join(root,'api-sidecar-entry.ts')];
}

/**
 * tmux's shell-command argument for one agent command line, such as the wrapper line above. It must be ONE quoted word:
 * tmux runs a lone argument through its shell, which reads `APP_DATA_DIR=…` as an assignment. Spread over several words,
 * tmux execs the first word (`APP_DATA_DIR=…`) as a program; nested in another quote layer (`'zsh -l -c "<line>"'`), the
 * line's own single quotes end the outer ones and split it.
 */
export function tmuxCommandArgument(command: string): string {
  return quote(command);
}

/**
 * 「에포트 자동」 for a CLI an outside window starts with its first request in argv (an Orca tab with a task). The PTY
 * wrapper above adjusts effort only when the person presses Enter, so that first request never passes through it and
 * ran at the CLI's own default. The level comes from the Workroom's launch rules (planWorkroomEffort), applied to the
 * person's request alone: auto mode only (recommend and off pass nothing), never above high, Claude only without
 * CLAUDE_CODE_EFFORT_LEVEL (it wins over the flag), Codex only for a model proven to offer the level
 * (src/codexEffortModel.ts). Antigravity's `--effort` is session-only and keeps the person's model family
 * (src/workroomEffortPolicy.ts); Hermes's root `--reasoning` holds for that run only (Hermes `--help`, 2026-11-23) and,
 * placed before its subcommand, reaches `hermes chat -q` too. The arguments are each CLI's own launch flag, as src/aiTerminalLaunchArgs.ts passes it.
 */
export function externalLaunchEffort(input: {
  agent: AiTerminalAgent; request: string; mode: WorkroomEffortMode; envOverride: boolean;
  /** Codex only, asked lazily: the levels its model is proven to offer, or null when unproven. */
  codexAllowed?: () => readonly string[] | null;
}): {level: WorkroomEffortLevel; args: string[]} | null {
  if (!['claude', 'codex', 'agy', 'hermes'].includes(input.agent)) return null;
  const plan = planWorkroomEffort({agent: input.agent, requestText: input.request, mode: input.mode, auto: input.mode === 'auto',
    restricted: false, historyResume: false, envOverride: input.envOverride, ...(input.codexAllowed ? {codexAllowed: input.codexAllowed} : {})});
  if (!plan.level || plan.pinned) return null;
  return {level: plan.level, args: input.agent === 'codex' ? ['-c', `model_reasoning_effort="${plan.level}"`]
    : input.agent === 'hermes' ? ['--reasoning', plan.level] : ['--effort', plan.level]};
}

/**
 * The level planned for an outside window's first request, from the request and this Mac's mode alone. The checks that
 * depend on the environment — CLAUDE_CODE_EFFORT_LEVEL and the Codex model's levels — belong to the shell the CLI really
 * starts in (Orca's login shell, not this sidecar), so the wrapper applies them there (externalFirstEffortArgs) and the
 * window says the level was requested, not applied.
 */
export function externalLaunchEffortLevel(input: {agent: AiTerminalAgent; request: string; mode: WorkroomEffortMode}): WorkroomEffortLevel | null {
  return externalLaunchEffort({...input, envOverride: false, codexAllowed: () => FIRST_EFFORT_LEVELS})?.level ?? null;
}

/** In the wrapper, in the CLI's own shell: the launch flag for the planned level, or null when that shell sets
 *  CLAUDE_CODE_EFFORT_LEVEL (it wins over the flag) or Codex's model there is not proven to offer the level. Never above
 *  high. */
export function externalFirstEffortArgs(input: {agent: string; level: unknown; envOverride: boolean; codexAllowed: () => readonly string[] | null}): string[] | null {
  const level = input.level;
  if (typeof level !== 'string' || !FIRST_EFFORT_LEVELS.includes(level)) return null;
  if (input.agent === 'claude') return input.envOverride ? null : ['--effort', level];
  if (input.agent === 'codex') return input.codexAllowed()?.includes(level) ? ['-c', `model_reasoning_effort="${level}"`] : null;
  // agy's flag is session-only and keeps the person's model family (src/workroomEffortPolicy.ts).
  if (input.agent === 'agy') return ['--effort', level];
  if (input.agent === 'hermes') return ['--reasoning', level];
  return null;
}
