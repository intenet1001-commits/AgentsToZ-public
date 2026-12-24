import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {resolveAppDataDirFromEnvironment} from './appDataDir';
import {createWorkroomEffortSetting} from './workroomEffortSetting';
import {createWorkroomModelAutoSetting} from './workroomModelAutoSetting';
import type {WorkroomEffortMode} from './workroomEffortMode';
import {AiTerminalScreen} from './aiTerminalScreen';
import {ExternalCliEffort, ExternalCliTypedText, externalClaudeDraft, externalCliEffortAgent, externalCliPrompt, externalCodexDraft} from './externalCliEffort';
import {workroomEffortRuntimeSupport} from './workroomEffortRuntimeSupport';
import {agyEffortSettingsFor} from './agyEffortSettings';
import {codexAutomaticSibling, codexEffortModel, readCodexModelsCache} from './codexEffortModel';
import {automaticHermesWorkroomModel, hermesModelIdFromStatusLabel} from './hermesEffortModel';
import {externalFirstEffortArgs,FIRST_EFFORT_ENV} from './externalCliEffortCommand';
import {CLI_EFFORT_HOSTED_ENV,cliEffortHostToken} from './terminalCliEffortPolicy';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {workroomScreenAwaitsAnswer} from './workroomRouteDelivery';
import {effortComposerEmpty} from './workroomEffortRuntime';
import {externalSavedCompactionEnabled,startExternalClaudeCompactionListener,startExternalCodexCompactionListener} from './externalCodexCompaction';
import {submitBoundClaudeCompaction} from './externalClaudeTerminalCompaction';
import {HERMES_EXTERNAL_CAPABILITY,HERMES_EXTERNAL_PID,startExternalHermesCompactionListener,submitBoundHermesCompaction} from './externalHermesCompaction';
import {startExternalAgyCompaction} from './externalAgyCompaction';
import {createAgyWorkroomContext} from './agyWorkroomContext';
import {TerminalStatusLine,cellsFrom,cliNoticeSpot,hostNoticeRoute,noticeOutput} from './externalCliStatusLine';
import {AGY_EXTERNAL_CAPABILITY_ENV,AGY_EXTERNAL_PID_ENV} from './preCompactionBridge';
import {EFFORT_CLI_PAYLOAD_ENV,WIN32_INPUT_MODE_OFF,decodeWindowsEffortPayload,win32InputModeFilter,windowsCmdLine,windowsExternalCliCommandLine,windowsHostLaunch} from './cliEffortWindows';

// Bun's PTY API is newer than this project's pinned ambient types (also used by AiTerminalService).
type NativeTerminal = {write(data:string | Uint8Array):number;resize(cols:number,rows:number):void;close():void};
type HostPtyOptions = {cwd:string;env:NodeJS.ProcessEnv;terminal:{cols:number;rows:number;data(terminal:NativeTerminal,bytes:Uint8Array):void}};
type HostPty = {pid:number;terminal:NativeTerminal;exited:Promise<number>;kill(signal:string):void};
const bunPty = Bun.spawn as unknown as (args:string[], options:HostPtyOptions) => HostPty;
/**
 * The CLI's own PTY: Bun's on macOS, ConPTY through node-pty on Windows (the Workroom's, src/windowsPty.ts). `shellLine`
 * is a whole cmd.exe line (a window AgentsToZ opened), which only Windows uses.
 */
async function spawnPty(argv:string[], options:HostPtyOptions, shellLine?:string): Promise<HostPty> {
  if (process.platform !== 'win32') return bunPty(argv, options);
  const {spawnWindowsPty} = await import('./windowsPty');
  const comspec = options.env.ComSpec ?? options.env.COMSPEC;
  const launch = shellLine !== undefined ? windowsCmdLine(shellLine, comspec) : windowsHostLaunch({argv, comspec});
  return spawnWindowsPty([launch.file, ...launch.args], {cwd:options.cwd, env:options.env,
    ...(launch.commandLine !== undefined ? {commandLine:launch.commandLine} : {}),
    terminal:{cols:options.terminal.cols, rows:options.terminal.rows, exit() {}, data:options.terminal.data}});
}

/**
 * The shell line the wrapper runs. The trailing arguments may be a first message after `--` (externalCliEffortCommand's
 * trailingArgs, an Orca task), so every option — Codex's status line too — goes before them; after `--` it would be read
 * as more prompt text.
 */
export function externalCliCommandLine(agent: string, command: string, trailing: readonly string[], launch: readonly string[] = []): string {
  const quoted = (values: readonly string[]) => values.map(value => "'"+value.replaceAll("'", "'\"'\"'")+"'").join(' ');
  const options = quoted(launch), suffix = quoted(trailing);
  return command + (options ? ' '+options : '') + (agent === 'codex' ? ` -c '${CODEX_STATUS_LINE}'` : '') + (suffix ? ' '+suffix : '');
}
/** The host reads effort and the active thread from this session-only status line. */
const CODEX_STATUS_LINE = 'tui.status_line=["model-with-reasoning","context-remaining","thread-id"]';
/**
 * Codex's arguments when the `ai-exec` shim hosts it (runTerminalCliEffort). Normally the host's status line goes first — a
 * root option, so it also reaches `codex resume`. A launch that already sets one (a team member's or Workroom-shaped argv,
 * src/aiTerminalLaunchArgs.ts, which has no thread-id) would win over it as the later `-c`, so that value is replaced in place
 * instead (2026-12-01): when a team member is launched through the account shim, the effort host takes over with its own line.
 */
export function terminalHostCodexArgs(args: readonly string[]): string[] {
  const end = args.indexOf('--'), stop = end < 0 ? args.length : end;
  const at = args.findIndex((arg, index) => index < stop - 1 && (arg === '-c' || arg === '--config') && /^\s*tui\.status_line\s*=/.test(args[index + 1] ?? ''));
  if (at < 0) return ['-c', CODEX_STATUS_LINE, ...args];
  const out = [...args]; out[at + 1] = CODEX_STATUS_LINE; return out;
}

/** Codex can keep an old rollout open for writing after /new. Only the footer
 * directly below the native composer identifies the currently focused thread. */
export function externalCodexComposerThread(frame:{rows:readonly string[];cursorRow:number}):string|null {
  if(frame.rows[frame.cursorRow+1]?.trim()!=='')return null;
  const footer=frame.rows[frame.cursorRow+2]??'';
  return /^\s{2}[^·\n]+ · Context (?:100|[0-9]{1,2})% left · ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\s*$/.exec(footer)?.[1]??null;
}

/** A terminal bridge may deliver a full Hermes paste and its Enter in the same PTY read. */
export function hermesCombinedTerminalSubmission(data:string):string|null {
  if(!/[\r\n]$/.test(data))return null;
  let draft=data.slice(0,-1);
  if(draft.startsWith('\x1b[200~')&&draft.endsWith('\x1b[201~'))draft=draft.slice(6,-6);
  return draft&&draft.length<=4000&&!/[\x00-\x1f\x7f]/.test(draft)?draft:null;
}

/**
 * The key the host holds as a send: Return (CR) only. LF is Ctrl+J — the newline key of agy, Claude, Codex and classic
 * Hermes; held as an Enter it became a CR and sent the first line of a request being written over several (agy 1.5.20,
 * live 2026-12-01).
 */
export const externalCliSubmitKey = (text: string): boolean => text === '\r';

/** Live terminal bridges can write one native paste-and-Enter frame. Keep
 * ordinary key sequences and unbracketed text on their original path. */
export function externalCliCombinedSubmission(agent:AiTerminalAgent,data:string,bracketedPaste:boolean):string|null{
  if(agent==='hermes')return hermesCombinedTerminalSubmission(data);
  if(!bracketedPaste||!data.startsWith('\x1b[200~')||!/\x1b\[201~[\r\n]$/.test(data))return null;
  const draft=data.slice(6,-7);
  return draft.trim()&&draft.length<=4000&&!/[\x00-\x09\x0b-\x1f\x7f]/.test(draft)?draft:null;
}

/** Whether the session-only effort control can act on that CLI here at all; without it, hosting only adds a PTY. */
export function cliEffortHostSupport(agent: AiTerminalAgent, executable: string, env: NodeJS.ProcessEnv, cwd: string) {
  const support = workroomEffortRuntimeSupport(executable, agent, env, cwd);
  const allowed = agent === 'codex' ? support.codexDefaultKeys && codexEffortModel({env,cwd}).ok
    : agent === 'claude' ? support.claudeSessionPicker && !env.CLAUDE_CODE_EFFORT_LEVEL
    // agy: only where the settings file its picker writes can be found, so the person's default model is put back.
    : agent === 'agy' ? !!agyEffortSettingsFor(env)
    : agent === 'hermes';
  return {support, allowed};
}

/** Standalone PTY host used identically by cmux, Orca, iTerm and Terminal. */
export async function runExternalCliEffort(args: string[]): Promise<number> {
  const [agent, executable, command, ...nativeArgs] = args;
  if (!agent || !externalCliEffortAgent(agent) || !executable || !command) throw Error('외부 CLI 실행 인자를 확인하세요.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('에포트 자동 조절 CLI는 대화형 터미널에서 실행하세요.');
  if (process.platform !== 'darwin' && process.platform !== 'win32') throw Error('외부 CLI 에포트 호스트는 macOS와 Windows에서 지원합니다.');
  const {support, allowed} = cliEffortHostSupport(agent, executable, process.env, process.cwd());
  // A first request in argv (an Orca task) never passes through Enter below, so it starts at the level the window planned —
  // Claude and Codex recheck launch restrictions in the shell. The Orca launcher checks agy's active model before handing over its flag.
  const firstLevel = process.env[FIRST_EFFORT_ENV];
  const childEnv = {...process.env};delete childEnv[FIRST_EFFORT_ENV];
  const firstArgs = firstLevel ? externalFirstEffortArgs({agent, level:firstLevel, envOverride:!!process.env.CLAUDE_CODE_EFFORT_LEVEL,
    codexAllowed:() => {try {const proof = codexEffortModel({env:process.env,cwd:process.cwd()});return proof.ok ? proof.allowed : null;} catch {return null;}}}) : null;
  if (firstLevel && !firstArgs) process.stderr.write('AgentsToZ: 이 셸의 모델 또는 CLI 설정에서는 첫 요청 에포트를 넣지 않고 CLI 기본값으로 시작합니다.\r\n');
  const windows = process.platform === 'win32';
  const cliCommand = windows ? windowsExternalCliCommandLine(agent, command, nativeArgs, firstArgs ?? [], CODEX_STATUS_LINE)
    : externalCliCommandLine(agent, command, nativeArgs, firstArgs ?? []);
  const code = await hostCliEffort({agent, support, allowed, argv:windows ? [] : ['/bin/zsh','-l','-c',cliCommand],
    ...(windows ? {shellLine:cliCommand} : {}), env:childEnv, cwd:process.cwd()});
  if (code === null) throw Error('CLI 터미널을 열지 못했습니다.');
  return code;
}

/**
 * Windows: a window AgentsToZ opened runs `<launcher> --agentstoz-effort-cli-env` with the payload in one environment
 * variable (src/cliEffortWindows.ts). Removed before the CLI starts; the rest is runExternalCliEffort.
 */
export async function runExternalCliEffortFromEnv(): Promise<number> {
  const payload = decodeWindowsEffortPayload(process.env[EFFORT_CLI_PAYLOAD_ENV]);
  delete process.env[EFFORT_CLI_PAYLOAD_ENV];
  if (!payload) throw Error('외부 CLI 실행 인자를 확인하세요.');
  process.env.APP_DATA_DIR = payload.appDataDir;
  if (payload.firstEffort) process.env[FIRST_EFFORT_ENV] = payload.firstEffort;
  // Words the window appended after the wrapper (`… agents`) are the CLI's, as on macOS.
  return runExternalCliEffort([payload.agent, payload.executable, payload.command, ...payload.trailing, ...process.argv.slice(3)]);
}

/**
 * A CLI typed in a terminal, which the `ai-exec` shim (src/platformCliCommand.ts) runs in the same host: the real
 * executable itself — never a shell, which would reach the shim again — with the terminal's and the account's environment.
 * Null when neither effort nor saved Compact needs a PTY, or the PTY could not be opened.
 */
export async function runTerminalCliEffort(input: {
  agent: 'claude' | 'codex' | 'agy' | 'hermes'; executable: string; args: readonly string[]; env: NodeJS.ProcessEnv; cwd: string; appDataDir: string;
  mode:WorkroomEffortMode;resolveAgyTarget?:()=>string|null;
}): Promise<number | null> {
  let plan: ReturnType<typeof cliEffortHostSupport>;
  try {plan = cliEffortHostSupport(input.agent, input.executable, input.env, input.cwd);} catch {return null;}
  const useEffort=input.mode!=='off'&&plan.allowed;
  const mayCompact=input.agent!=='codex'&&externalSavedCompactionEnabled(input.appDataDir,input.agent,input.resolveAgyTarget);
  if(!useEffort&&!mayCompact)return null;
  const separator=input.args.indexOf('--'),end=separator<0?input.args.length:separator;
  let agyContext:ReturnType<typeof createAgyWorkroomContext>=null;
  if(input.agent==='agy'&&mayCompact)try{agyContext=createAgyWorkroomContext(input.args.slice(0,end),input.env);}
  catch{/* The terminal can still start without native pressure readings. */}
  if(!useEffort&&input.agent==='agy'&&!agyContext)return null;
  const args=agyContext?[...agyContext.args,...input.args.slice(end)]:input.args;
  try{
    return await hostCliEffort({agent:input.agent, support:plan.support, allowed:plan.allowed, argv:[input.executable, ...(input.agent==='codex'?terminalHostCodexArgs(args):args)],
      env:input.env, cwd:input.cwd, appDataDir:input.appDataDir,agyContext});
  }finally{agyContext?.close();}
}

/**
 * The CLI in a PTY of its own, shown on this terminal byte for byte. Only an Enter alone is held back, for the effort
 * control to size that request first (src/externalCliEffort.ts). Null when no PTY could be opened (nothing ran).
 */
async function hostCliEffort(input: {
  agent: AiTerminalAgent; support: ReturnType<typeof workroomEffortRuntimeSupport>; allowed: boolean;
  argv: string[]; env: NodeJS.ProcessEnv; cwd: string; appDataDir?: string;agyContext?:ReturnType<typeof createAgyWorkroomContext>;
  /** Windows only: a whole cmd.exe line instead of argv. */
  shellLine?: string;
}): Promise<number | null> {
  const {agent, support, allowed} = input;
  const appDataRoot=input.appDataDir ?? resolveAppDataDirFromEnvironment();
  const setting = createWorkroomEffortSetting(appDataRoot);
  const modelAutoSetting = createWorkroomModelAutoSetting(appDataRoot);
  const cols = process.stdout.columns || 100, rows = process.stdout.rows || 28;
  // The real terminal answers device/cursor queries. This headless observer sends no replies.
  let screen: AiTerminalScreen;
  try {screen = new AiTerminalScreen(cols, rows);} catch {return null;}
  let seq = 0, ended = false, lastOutputAt = 0;
  let humanRevision=0,lastHumanAt=0,submitting=false;
  /**
   * agy and Hermes's TUI have no stash: a request their composer wrapped over several rows is changed only when this proves
   * it is one line the person typed (src/externalCliEffort.ts `externalSoftWrappedDraft`).
   */
  const typed = agent === 'agy' || agent === 'hermes' ? new ExternalCliTypedText() : null;
  /** A change report that found no free spot (agy, classic Hermes): drawn by `lookAtNotice` once a spot is free. */
  let laterReport: string | null = null;
  let observing: ReturnType<typeof setTimeout> | null = null;
  const decoder = new TextDecoder();
  // Between requests, a level the CLI shows only above an empty composer (Claude 2.1.330) is kept for the next Enter.
  const observeSoon = () => {
    if (observing || ended) return;
    observing = setTimeout(() => {
      observing = null;
      const effortOn = setting.getMode!()!=='off', at = seq, revision = humanRevision;
      if (!ended && (effortOn || statusLine.active || laterReport)) void Promise.resolve(screen.plainRows()).then(frame => {
        if (ended) return;
        if (effortOn) control.observe(frame);
        // An empty composer with no key since this look began (nor one waiting): what is typed from here is all of it.
        if (typed && humanRevision === revision && !submitting && process.stdin.readableLength === 0 && effortComposerEmpty(frame, agent)) typed.empty();
        if (!statusLine.active && !laterReport) return;
        if (agent !== 'claude') {if (seq === at) lookAtNotice(frame); return;}
        // The CLI wrote on the notice's cells (a hint of its own): they are the CLI's again, as plain text. The spot is the
        // last row, the row above Agent View's composer or the right of an opened session's footer (cliNoticeSpot).
        const spot = statusLine.drawn ?? {row: frame?.rows.length ?? 0, col: 1};
        const taken = cellsFrom(frame?.rows[spot.row - 1] ?? '', spot.col);
        if (taken.trim()) {
          statusLine.clear();
          process.stdout.write(`\x1b7\x1b[${spot.row};${spot.col}H\x1b[0m${spot.col === 1 ? '\x1b[2K' : '\x1b[K'}${taken}\x1b8`);
        }
      }, () => {});
    }, 250);
  };
  // Every hosted CLI repaints its own screen: a line written at the cursor is wiped or left as rubbish over its footer
  // (Claude 2.1.333) or its composer rule (Hermes), so notices go to cells the CLI leaves free (cliNoticeSpot, measured).
  // Claude's spot (the last row) stays free while it works; the others draw next to theirs, so the host looks at its copy
  // of the screen after their output (the frame must be as new as the output: `seq` unchanged since the look began).
  const statusLine = new TerminalStatusLine({write:data => {process.stdout.write(data);},
    rows:() => process.stdout.rows || 28, cols:() => process.stdout.columns || 100, now:() => Date.now()},
    {redrawAfterOutput:agent === 'claude'});
  // The CLI's output reaches the host's copy and the person's terminal together, in order, around the notice.
  const inputMode = process.platform === 'win32' ? win32InputModeFilter() : null, encoder = new TextEncoder();
  const output = noticeOutput(statusLine, () => Promise.resolve(screen.plainRows()), bytes => {
    const text = decoder.decode(bytes,{stream:true}); screen.write(text,++seq);
    // Windows: never pass ConPTY's win32-input-mode request on (src/cliEffortWindows.ts).
    process.stdout.write(inputMode ? encoder.encode(inputMode.push(text)) : bytes); observeSoon();
  });
  const lookAtNotice = (frame: Awaited<ReturnType<AiTerminalScreen['plainRows']>>) => {
    const drawn = statusLine.drawn;
    const taken = drawn && frame ? cellsFrom(frame.rows[drawn.row-1] ?? '', drawn.col) : '';
    const spot = cliNoticeSpot(agent, frame, process.stdout.columns || 100);
    // A change report kept while no spot was free goes up as soon as one is (hostNoticeRoute 'later').
    if (laterReport && spot) {
      if (taken.trim()) statusLine.giveBack(taken);
      const report = laterReport; laterReport = null;
      statusLine.show('AgentsToZ · '+report, 9000, spot);
      return;
    }
    statusLine.place(spot, taken.trim() ? taken : null);
  };
  const statusTimer = setInterval(() => {
    if (agent === 'claude') {statusLine.tick(); return;}
    if (!statusLine.expired && !laterReport) return;
    const at = seq;
    void Promise.resolve(screen.plainRows()).then(frame => {if (!ended && seq === at) lookAtNotice(frame);}, () => {});
  }, 500);
  const legacyNotice = (message: string) => {process.stderr.write('\r\nAgentsToZ: '+message+'\r\n');};
  /** One row under the CLI's footer, when that row is free; `fallback` says what to do when it is not (hostNoticeRoute). */
  const say = (message: string, ms: number, fallback: boolean) => {
    void Promise.resolve(screen.plainRows()).then(frame => {
      if (ended) return;
      const noticeCols = process.stdout.columns || 100;
      const route = hostNoticeRoute({agent, frame, message, fallback, cols:noticeCols});
      if (route === 'line') {laterReport = null; statusLine.show('AgentsToZ · '+message, ms, cliNoticeSpot(agent, frame, noticeCols)!);}
      else if (route === 'cursor') legacyNotice(message);
      // A line written at the cursor moves the real cursor two rows under the CLI's own count: prompt_toolkit (classic
      // Hermes) and bubbletea (agy) then redraw two rows too low for the rest of the session (measured, Hermes OMH
      // 0.22.2, 2026-12-01: its status bar was redrawn over its composer). The report waits for a free spot instead —
      // the newest one: it names the level the session is at now (lookAtNotice draws it).
      else if (route === 'later') {laterReport = message; observeSoon();}
    }, () => {});
  };
  let canonicalCwd:string|null=null;
  if(agent==='claude'||agent==='hermes'||input.agyContext)try{canonicalCwd=realpathSync(input.cwd);}catch{/* A moved cwd cannot identify the external launcher. */}
  const claudeLauncher=agent==='claude'&&canonicalCwd?randomUUID():null;
  const hermesCapability=agent==='hermes'&&canonicalCwd?randomUUID():null;
  const agyCapability=input.agyContext&&canonicalCwd?randomUUID():null;
  if (inputMode) process.stdout.write(WIN32_INPUT_MODE_OFF);
  let child: HostPty;
  try {
    child = await spawnPty(input.argv, {cwd:input.cwd,env:{...input.env,[CLI_EFFORT_HOSTED_ENV]:cliEffortHostToken(process.pid,randomUUID()),
      ...(claudeLauncher?{AGENTSTOZ_EXTERNAL_CLAUDE_ID:claudeLauncher,AGENTSTOZ_EXTERNAL_CLAUDE_PID:String(process.pid)}:{}),
      ...(hermesCapability?{[HERMES_EXTERNAL_CAPABILITY]:hermesCapability,[HERMES_EXTERNAL_PID]:String(process.pid)}:{}),
      ...(agyCapability?{[AGY_EXTERNAL_CAPABILITY_ENV]:agyCapability,[AGY_EXTERNAL_PID_ENV]:String(process.pid)}:{})},
      terminal:{cols,rows,data(_terminal, bytes) {lastOutputAt=Date.now(); output(bytes);}},
    }, input.shellLine);
  } catch {screen.dispose(); return null;}
  const terminal = child.terminal!;
  const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve,ms));
  const control = new ExternalCliEffort({agent, ...support,
    mode:() => setting.getMode!(),
    modelAuto:() => modelAutoSetting.get(),
    hermesModelForEffort:agent==='hermes'?(model,level)=>automaticHermesWorkroomModel(model,level,input.env):undefined,
    codexModelForEffort:agent==='codex'?(model,level)=>codexAutomaticSibling(readCodexModelsCache(input.env.CODEX_HOME||join(input.env.HOME||homedir(),'.codex')),model,level):undefined,
    hermesModelId:agent==='hermes'?(label,rows)=>hermesModelIdFromStatusLabel(label,rows,input.env):undefined,
    allowed:(model,level) => {
      if(agent!=='codex'||!model)return allowed;
      if(!support.codexDefaultKeys)return false;
      // A native session-only model change can make a previously unsupported configured model usable.
      const current=codexEffortModel({env:input.env,cwd:input.cwd,launchModel:model.toLowerCase()});
      return current.ok&&current.allowed.includes(level);
    },
    read:() => screen.plainRows(), write:data => {terminal.write(data);},
    // Backing out of a picker the change opened is not gated on `active` (a key the person typed meanwhile, or auto turned
    // off): left open, the person's next keys land in the slider (journey ⑥, 2026-12-06).
    escape:async () => {if (ended) throw Error('CLI가 종료되었습니다.'); terminal.write('\x1b');},
    agySettings: agent === 'agy' ? agyEffortSettingsFor(input.env) : null,
    active:() => !ended && process.stdin.readableLength === 0,
    idle:() => Date.now()-lastOutputAt >= 1000,
    async paste(text) {terminal.write(screen.bracketedPasteMode ? '\x1b[200~'+text+'\x1b[201~' : text); await delay(160);},
    typed:() => typed?.text ?? null,
    // A notice that carries the request's own text is written in full: losing those words is worse than a broken footer.
    notice:message => {if (message.includes('입력칸에 보존할 요청')) legacyNotice(message); else say(message, 9000, true);},
    status:message => say(message, 6000, false),
  });
  const words=(draft:string)=>draft.replace(/\s+/g,' ').trim();
  const captureIdleInput=()=>{
    const revision=humanRevision;
    const unchanged=()=>!ended&&!submitting&&process.stdin.readableLength===0&&humanRevision===revision;
    return unchanged()&&Date.now()-Math.max(lastOutputAt,lastHumanAt)>=1000?unchanged:null;
  };
  const onData = (bytes: Buffer) => {
    humanRevision++;lastHumanAt=Date.now();
    const text = bytes.toString('utf8');
    const bridgeDraft=externalCliCombinedSubmission(agent,text,screen.bracketedPasteMode);
    // Only Return (CR) is a send. LF is Ctrl+J — the newline key of agy, Claude, Codex and classic Hermes. Held as an Enter it
    // became a CR, which sent the first line of a request being written over several (agy 1.5.20, live 2026-12-01).
    if ((externalCliSubmitKey(text) || bridgeDraft) && setting.getMode!()!=='off') {
      submitting=true;
      // What the composer holds after this Enter is not known until it is seen empty again (`observeSoon`).
      const afterEnter=()=>typed?.unknown();
      process.stdin.pause();
      const submit=async()=>{
        if(bridgeDraft){
          let frame=await screen.plainRows();
          if(ended)return;
          // If the person already has a native selection visible, leave the
          // original terminal gesture intact. Never stage it as a chat draft.
          if(frame&&workroomScreenAwaitsAnswer(frame.rows)){terminal.write(bytes);return;}
          const expected=words(bridgeDraft);
          terminal.write(bytes.subarray(0,-1));
          for(let attempt=0;attempt<40&&!ended;attempt++){
            frame=await screen.plainRows();
            const observed=externalCliPrompt(frame,agent)??(agent==='claude'?externalClaudeDraft(frame)?.text
              :agent==='codex'?externalCodexDraft(frame)?.text:null);
            if(observed&&words(observed)===expected)return control.enter();
            await delay(25);
          }
          if(!ended&&frame&&workroomScreenAwaitsAnswer(frame.rows)){
            process.stderr.write('\r\nAgentsToZ: 입력 중에 질문 화면이 바뀌었습니다. 현재 화면을 확인하세요.\r\n');
          }else if(!ended){
            // A renderer can fold a paste to a placeholder. Leave the
            // content native and deliver its original Enter just once.
            terminal.write(bytes.subarray(-1));
          }
          return;
        }
        await control.enter();
      };
      void submit().catch(error => {process.stderr.write(String(error)+'\r\n');}).finally(() => {afterEnter();submitting=false;if (!ended) process.stdin.resume();});
    } else {
      // An Enter with 「에포트 자동」 off goes straight through: the composer is unknown after it like after any other key.
      if (externalCliSubmitKey(text) || bridgeDraft) typed?.unknown(); else typed?.input(text);
      terminal.write(bytes);
    }
  };
  const resize = () => {statusLine.clear();humanRevision++;const c = process.stdout.columns || 100, r = process.stdout.rows || 28; terminal.resize(c,r); screen.resize(c,r);};
  // ConPTY: closing the pseudoconsole ends the CLI's console session (taskkill without /F cannot end a console program).
  const stop = () => {if (!ended) {if (process.platform === 'win32') terminal.close(); else child.kill('SIGHUP');}};
  const wasRaw = !!process.stdin.isRaw;
  const closeCompaction=agent==='codex'?startExternalCodexCompactionListener({
    appDataRoot,childPid:child.pid,codexHome:input.env.CODEX_HOME||join(input.env.HOME||homedir(),'.codex'),
    async send(providerSessionId,writeAllowed){
      const revision=humanRevision,output=seq;
      const unchanged=()=>!ended&&!submitting&&process.stdin.readableLength===0&&humanRevision===revision;
      const idle=()=>unchanged()&&Date.now()-Math.max(lastOutputAt,lastHumanAt)>=1000;
      if(!idle())return 'rejected';
      const frame=await screen.plainRows();
      if(!frame||externalCodexComposerThread(frame)!==providerSessionId||!effortComposerEmpty(frame,'codex')
        ||(!frame.dimmedCursorTail&&!/^\s*[›»]\s*$/.test(frame.rows[frame.cursorRow]??''))
        ||!idle()||seq!==output||!writeAllowed())return 'rejected';
      try{
        const command='/compact';
        if(terminal.write(command)!==command.length)return 'unknown';
        // Codex can consume a single PTY write with its trailing Enter as paste.
        // Wait until the native composer renders the exact command before submitting it.
        for(let attempt=0;attempt<20;attempt++){
          await delay(40);
          if(!unchanged())break;
          const staged=await screen.plainRows();
          if(!staged||seq===output||workroomScreenAwaitsAnswer(staged.rows))continue;
          const stagedThread=externalCodexComposerThread(staged);
          if(!stagedThread)continue;
          if(stagedThread!==providerSessionId)break;
          const line=staged.rows[staged.cursorRow]??'';
          if(!/^\s*[›»] \/compact$/.test(line)||staged.cursorCol!==line.length)continue;
          if(!unchanged()||!writeAllowed())break;
          lastOutputAt=Date.now();
          return terminal.write('\r')===1?'written':'unknown';
        }
        return 'unknown';
      }catch{return 'unknown';}
    },
  }):claudeLauncher&&canonicalCwd?startExternalClaudeCompactionListener({
    appDataRoot,childPid:child.pid,launcherId:claudeLauncher,cwd:canonicalCwd,
    configDir:input.env.CLAUDE_CONFIG_DIR||join(input.env.HOME||homedir(),'.claude'),
    async send(sessionId,writeAllowed){
      const revision=humanRevision;
      const unchanged=()=>!ended&&!submitting&&process.stdin.readableLength===0&&humanRevision===revision;
      if(!unchanged()||Date.now()-Math.max(lastOutputAt,lastHumanAt)<1000)return 'rejected';
      return submitBoundClaudeCompaction({sessionId,cwd:canonicalCwd,read:()=>screen.plainRows(),output:()=>seq,
        write:data=>terminal.write(data),unchanged,writeAllowed,pause:delay});
    },
  }):hermesCapability&&canonicalCwd?startExternalHermesCompactionListener({
    appDataRoot,childPid:child.pid,cwd:canonicalCwd,capability:hermesCapability,
    hermesHome:input.env.HERMES_HOME||join(input.env.HOME||homedir(),'.hermes'),
    async submit(sessionId,verify){
      const revision=humanRevision;
      const unchanged=()=>!ended&&!submitting&&process.stdin.readableLength===0&&humanRevision===revision;
      if(Date.now()-Math.max(lastOutputAt,lastHumanAt)<1000||!unchanged())return 'rejected';
      return submitBoundHermesCompaction({sessionId,read:()=>screen.plainRows(),write:data=>terminal.write(data),
        active:()=>unchanged()&&verify(),pause:delay});
    },
  }):agyCapability&&canonicalCwd&&input.agyContext?startExternalAgyCompaction({
    appDataRoot,childPid:child.pid,cwd:canonicalCwd,home:input.env.HOME,capability:agyCapability,context:input.agyContext,
    read:()=>screen.plainRows(),write:data=>terminal.write(data),inputStillIdle:captureIdleInput,pause:delay,
  }):null;
  // From here the CLI is running: whatever happens, closing the PTY below ends it (SIGHUP), and nothing runs it again.
  try {
    process.stdin.setRawMode(true); process.stdin.on('data',onData); process.stdout.on('resize',resize);
    process.stdin.on('end',stop); process.on('SIGTERM',stop); process.on('SIGHUP',stop);
    return await child.exited;
  } finally {
    ended = true; closeCompaction?.(); if (observing) clearTimeout(observing); clearInterval(statusTimer); statusLine.clear(); process.stdin.off('data',onData); process.stdout.off('resize',resize); process.stdin.off('end',stop);
    process.off('SIGTERM',stop); process.off('SIGHUP',stop); process.stdin.setRawMode(wasRaw); process.stdin.pause();
    terminal.close(); screen.dispose();
    const rest = inputMode?.flush();if (rest) process.stdout.write(rest);
  }
}
