import {WORKROOM_SESSION_ENV} from './workroomCaller';
import type {WorkroomEffortMode} from './workroomEffortMode';

/**
 * Set in the environment of a CLI the effort host runs (src/externalCliEffortHost.ts). An `ai-exec` shim reached again
 * on that CLI's own terminal — a window AgentsToZ opened through the wrapper, whose `zsh -l` finds the shim — never hosts
 * a second time.
 *
 * The value names the host (`v2:<host pid>:<nonce>`), not just "hosted": every descendant inherits it — the CLI's Bash
 * tool, a tmux server it starts and every pane of that server — and a plain flag silently kept the host off in all of
 * them (measured live 2026-12-01: a Claude typed in such a tmux pane went out unchanged). Only a process whose ancestry
 * reaches that host pid is already hosted (`alreadyHostedByToken`).
 */
export const CLI_EFFORT_HOSTED_ENV = 'AGENTSTOZ_CLI_EFFORT_HOSTED';

export function cliEffortHostToken(hostPid: number, nonce: string): string {
  return `v2:${hostPid}:${nonce}`;
}

export type CliProcessRow = {pid: number; ppid: number; tty: string};

/** `ps -A -o pid=,ppid=,tty=` lines. */
export function parseCliProcessTable(text: string): CliProcessRow[] {
  const rows: CliProcessRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
    if (match) rows.push({pid: Number(match[1]), ppid: Number(match[2]), tty: match[3]!});
  }
  return rows;
}

const NO_TTY = new Set(['?', '??', '-', '']);

/**
 * Whether the process `selfPid` already runs inside the effort host named by `token`. A token from an older host ('1')
 * or one that cannot be read keeps the old answer (hosted): two hosts on one terminal would both type into the CLI.
 * No process table also answers hosted. Otherwise: hosted whenever the host pid is an ancestor, on whatever terminal. A
 * terminal nested in the host's tree (`script`, nvim `:terminal`, expect) draws back through the host's own PTY, so the
 * outer host already sees — and would type into — the inner CLI's composer; a second host there would drive it twice.
 * Only a walk that ends at launchd without meeting the host hosts again: a tmux pane's shell descends from the tmux
 * server (reparented to launchd), not the host.
 */
export function alreadyHostedByToken(token: string, selfPid: number, table: readonly CliProcessRow[] | null): boolean {
  const match = /^v2:(\d+):[A-Za-z0-9-]+$/.exec(token.trim());
  if (!match) return true;
  if (!table) return true;
  const hostPid = Number(match[1]);
  const byPid = new Map(table.map(row => [row.pid, row]));
  const self = byPid.get(selfPid);
  if (!self) return true;
  if (NO_TTY.has(self.tty)) return true;
  let below = self;
  for (let hops = 0; hops < 256; hops++) {
    if (below.ppid === hostPid) return true;
    const parent = byPid.get(below.ppid);
    if (!parent || parent.pid <= 1) return false;
    below = parent;
  }
  return true;
}

// Runs that print and exit, or manage the CLI itself: no composer whose requests could be sized. Anything else (a first
// message, --resume, a flag the list does not know) is an interactive session. A wrong guess costs nothing either way —
// left out, the CLI runs attached exactly as before; hosted, the host only acts on a CLI prompt it can read.
const CLAUDE_ONE_SHOT = new Set(['-p', '--print', '-v', '--version', '-h', '--help']);
const CLAUDE_SUBCOMMANDS = new Set(['mcp', 'config', 'update', 'upgrade', 'doctor', 'install', 'migrate-installer',
  'setup-token', 'plugin', 'plugins', 'auth', 'login', 'logout']);
const CODEX_ONE_SHOT = new Set(['-V', '--version', '-h', '--help']);
const CODEX_SUBCOMMANDS = new Set(['exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server', 'app-server', 'completion',
  'sandbox', 'debug', 'apply', 'a', 'cloud', 'proto', 'p', 'responses-api-proxy', 'stdio-to-uds', 'features', 'generate-ts',
  'help', 'update', 'upgrade']);
// agy 1.5.15 `--help` (2026-11-23).
const AGY_ONE_SHOT = new Set(['-p', '--print', '--prompt', '-h', '--help', '-v', '--version']);
const AGY_SUBCOMMANDS = new Set(['acp', 'agent', 'agents', 'changelog', 'help', 'install', 'mcp', 'mic-serve', 'models',
  'plugin', 'plugins', 'remote-control', 'update']);
// Hermes (2026-11-23 `--help`): a session is `hermes` alone or `hermes chat`; every other subcommand manages Hermes itself.
const HERMES_ONE_SHOT = new Set(['-z', '--oneshot', '-q', '--query', '--query-file', '-Q', '--quiet', '-h', '--help', '--version']);
const HERMES_SUBCOMMANDS = new Set(['model', 'moa', 'fallback', 'worktree', 'secrets', 'egress', 'migrate', 'gateway', 'proxy',
  'lsp', 'setup', 'whatsapp', 'whatsapp-cloud', 'slack', 'send', 'logout', 'auth', 'status', 'pause', 'resume', 'cron', 'sync',
  'webhook', 'peer', 'portal', 'kanban', 'project', 'hooks', 'doctor', 'verify', 'security', 'approvals', 'dump', 'debug',
  'backup', 'checkpoints', 'import', 'import-agent', 'config', 'skin', 'console', 'pairing', 'skills', 'bundles', 'plugins',
  'curator', 'pets', 'journey', 'memory', 'tools', 'computer-use', 'mcp', 'sessions', 'insights', 'monitoring', 'claw',
  'update', 'uninstall', 'acp', 'profile', 'completion', 'dashboard', 'serve', 'desktop', 'logs', 'prompt-size']);
const RULES: Record<string, {oneShot: ReadonlySet<string>; subcommands: ReadonlySet<string>}> = {
  claude: {oneShot: CLAUDE_ONE_SHOT, subcommands: CLAUDE_SUBCOMMANDS},
  codex: {oneShot: CODEX_ONE_SHOT, subcommands: CODEX_SUBCOMMANDS},
  agy: {oneShot: AGY_ONE_SHOT, subcommands: AGY_SUBCOMMANDS},
  hermes: {oneShot: HERMES_ONE_SHOT, subcommands: HERMES_SUBCOMMANDS},
};

/**
 * Whether a CLI typed in a terminal (the `ai-exec` shim, src/platformCliCommand.ts) runs inside the effort host instead of
 * attached to the terminal. Only an interactive Claude, Codex, Antigravity or Hermes session on macOS or Windows (ConPTY) with this Mac's CLI
 * effort setting on, or a supported interactive launch whose host can check independent Compact consent.
 * A Workroom has its own effort control, and Herdr finds its agents by the pane's own process (src/herdrLaunch.ts).
 */
export function terminalCliEffortHosts(input: {
  agent: string; args: readonly string[]; env: NodeJS.ProcessEnv; platform: NodeJS.Platform;
  /** Both stdin and stdout are a terminal. */
  interactive: boolean;
  mode: WorkroomEffortMode;
  considerSavedCompaction?: boolean;
  /** Judges a `CLI_EFFORT_HOSTED_ENV` value; absent, any value counts as already hosted. */
  alreadyHosted?: (token: string) => boolean;
}): boolean {
  const mayObserve=input.considerSavedCompaction===true&&(input.agent==='claude'||input.agent==='hermes'||input.agent==='agy');
  if ((input.platform !== 'darwin' && input.platform !== 'win32') || !input.interactive || input.mode === 'off'&&!mayObserve) return false;
  const rules = Object.hasOwn(RULES, input.agent) ? RULES[input.agent] : undefined;
  if (!rules) return false;
  const env = input.env;
  if (env[WORKROOM_SESSION_ENV]?.trim() || env.HERDR_PANE_ID || env.TERM === 'dumb') return false;
  const token = env[CLI_EFFORT_HOSTED_ENV];
  if (token && (input.alreadyHosted ?? (() => true))(token)) return false;
  // After `--` everything is message text.
  const end = input.args.indexOf('--'), options = end < 0 ? input.args : input.args.slice(0, end);
  // Hermes's TUI draws another composer than the REPL the runtime reads; it stays attached as before.
  if (input.agent === 'hermes' && options.includes('--tui')) return false;
  // `--print=…` names the same option as `--print`.
  return !options.some(arg => rules.oneShot.has(arg.startsWith('-') ? arg.split('=')[0]! : arg) || rules.subcommands.has(arg));
}
