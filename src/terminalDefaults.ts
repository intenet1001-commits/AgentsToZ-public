export type TerminalApp = 'internal' | 'cmux' | 'orca' | 'herdr' | 'iterm' | 'terminal' | 'powershell' | 'wsl';

export interface TerminalOptionDefaults {
  bgMode: boolean;
  tmuxMode: boolean;
  bypassPermissions: boolean;
}

export const TERMINAL_DEFAULTS_VERSION = '5';

const WINDOWS_TERMINAL_APPS = ['powershell', 'orca', 'wsl'] as const satisfies readonly TerminalApp[];
// Herdr's Windows build is a beta behind endpoint protection; the launcher (src/herdrLaunch.ts) is macOS-only.
const POSIX_TERMINAL_APPS = ['internal', 'cmux', 'orca', 'herdr', 'iterm', 'terminal'] as const satisfies readonly TerminalApp[];

/**
 * Terminal surfaces the header selector offers on this platform.
 *
 * Windows leaves out 「워크룸」 ('internal'). It was removed (2026-09-25) because the Workroom PTY then refused
 * every win32 start; that reason is gone. Since 2026-10-04 the Workroom runs on Windows through node-pty/ConPTY
 * (src/windowsPty.ts — `aiTerminalWindowsStartBlocked` refuses only when that runtime is missing from the install),
 * and the 「대화 세션」 tab opens it there. What has not been measured on the Windows PC (2호) is this header path:
 * the project AI buttons routed into the Workroom (`openProjectTerminal`). 'internal' stays out until it is.
 * The Workroom is also the only place automatic effort applies on Windows: the external-CLI effort wrapper is
 * macOS-only (src/externalCliEffortCommand.ts, `external_effort_command` in lib.rs).
 */
export function terminalAppChoices(windows: boolean): readonly TerminalApp[] {
  return windows ? WINDOWS_TERMINAL_APPS : POSIX_TERMINAL_APPS;
}

/** A saved choice this platform cannot run (or a corrupt value) falls back quietly to the default. */
export function terminalAppForPlatform(saved: TerminalApp | null, windows: boolean): TerminalApp {
  const choices: readonly TerminalApp[] = terminalAppChoices(windows);
  if (saved && choices.includes(saved)) return saved;
  return windows ? 'powershell' : 'cmux';
}

export type OrcaLaunchSurface = 'floating' | 'worktree';

/**
 * Claude --bg starts a background agent, then the app opens `claude agents` on the
 * selected terminal surface. Orca Floating is a valid agent-management surface;
 * the worktree-owned terminal intentionally stays a normal interactive Claude session.
 */
export function isClaudeBgAvailable(
  app: TerminalApp,
  orcaSurface: OrcaLaunchSurface = 'floating',
): boolean {
  // Herdr's sidebar already lists every agent and its state; `claude --bg` + Agent View has no Herdr surface.
  if (app === 'powershell' || app === 'internal' || app === 'herdr') return false;
  if (app === 'orca') return orcaSurface === 'floating';
  return true;
}

/** Which agents a turned-on tmux toggle actually reaches. */
export type TmuxReach = 'none' | 'codex-agy' | 'all';

/**
 * Claude --bg returns before the tmux branch (see openClaudeMain), so with bg ON the tmux
 * toggle looks enabled while doing nothing for Claude — it still routes Codex/agy. The header
 * renders this reach instead of a plain on/off so the toggle never lies about its effect.
 */
export function tmuxReach(
  app: TerminalApp,
  bgMode: boolean,
  orcaSurface: OrcaLaunchSurface = 'floating',
): TmuxReach {
  // Orca launches through its own terminal surface and powershell has no tmux path at all.
  if (app === 'orca' || app === 'herdr' || app === 'powershell' || app === 'internal') return 'none';
  return bgMode && isClaudeBgAvailable(app, orcaSurface) ? 'codex-agy' : 'all';
}

/** Defaults applied on first launch after this policy version and when switching terminals. */
export function terminalOptionDefaults(
  app: TerminalApp,
  orcaSurface: OrcaLaunchSurface = 'floating',
): TerminalOptionDefaults {
  switch (app) {
    case 'cmux':
    case 'iterm':
    case 'terminal':
      return { bgMode: true, tmuxMode: true, bypassPermissions: true };
    case 'orca':
      return { bgMode: orcaSurface === 'floating', tmuxMode: false, bypassPermissions: true };
    case 'wsl':
      return { bgMode: true, tmuxMode: true, bypassPermissions: false };
    case 'internal':
    case 'herdr':
      return { bgMode: false, tmuxMode: false, bypassPermissions: true };
    case 'powershell':
      return { bgMode: false, tmuxMode: false, bypassPermissions: false };
  }
}
