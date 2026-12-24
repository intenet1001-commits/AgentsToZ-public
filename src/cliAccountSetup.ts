import {existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, statSync, symlinkSync, unlinkSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';
import {homedir} from 'node:os';
import {writePrivateFileAtomically} from './remoteControlHostVault';
import type {CliAccountAgent} from './cliAccountProtocol';
import {AGY_SHARED_SETUP_ITEMS} from './cliAccountAgy';

/**
 * 「이 Mac 설정 함께 쓰기」 (2026-11-08). An added account is a separate login, not a separate person: without
 * this its folder starts empty — measured on 1호, the NHUX Codex had no MCP server (AgentsToZ included), no
 * AGENTS.md, no skills, plugins or hooks. Shared items are **links** to this Mac's own files; logins, usage,
 * conversations and the CLIs' own state stay per account.
 *
 * Measured: Codex 0.167.0 writes through a linked `config.toml` (`codex mcp add` kept the link and changed the
 * target); Claude Code 2.1.319 reads a linked `CLAUDE.md` and `skills/`. Claude keeps user-scope MCP servers in
 * `.claude.json` beside the account's identity, so that file is never linked — its `mcpServers` are copied into a
 * private file passed with `--mcp-config` at each launch.
 */
export const CLI_SHARED_SETUP_ITEMS: Record<CliAccountAgent, readonly string[]> = {
  codex: ['config.toml', 'AGENTS.md', 'hooks.json', 'skills', 'plugins', 'rules', 'prompts'],
  claude: ['CLAUDE.md', 'settings.json', 'skills', 'plugins', 'agents', 'commands', 'output-styles', 'hooks', 'keybindings.json'],
  // agy's global root is ~/.gemini/config (CLAUDE.md 「에이전트 공통 응답 규칙」); its config.json and agy's own state stay per account.
  agy: AGY_SHARED_SETUP_ITEMS,
};
/** Linked items the account store lets stand where it otherwise requires a private regular file. */
export const CLI_SHARED_SETUP_LINKABLE_CONFIG = new Set(['config.toml', 'settings.json']);
export const CLAUDE_SHARED_MCP_FILE = 'agentstoz-shared-mcp.json';
const OWN_SETUP_DIR = '.agentstoz-own-setup';

const within = (root: string, path: string) => { const rel = relative(root, path); return rel === '' || !rel.startsWith('..') && !isAbsolute(rel); };
/** This Mac's own setup folder for a CLI: an explicit CODEX_HOME / CLAUDE_CONFIG_DIR outside the account store, else the default. */
export function cliAccountHostSetupDirectory(agent: CliAccountAgent, env: Record<string, string | undefined>, accountRoot: string): string {
  if (agent === 'agy') return join(env.HOME && !within(accountRoot, env.HOME) ? env.HOME : homedir(), '.gemini', 'config');
  const explicit = agent === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
  if (explicit && isAbsolute(explicit) && !within(accountRoot, explicit)) return explicit;
  return join(env.HOME || homedir(), agent === 'codex' ? '.codex' : '.claude');
}
/**
 * Where an account keeps the items it shares: its own folder for Codex·Claude, `.gemini/config` inside it for agy (the
 * account folder is agy's HOME). Created private when missing.
 */
export function cliAccountSetupDirectory(agent: CliAccountAgent, accountDir: string): string {
  if (agent !== 'agy') return accountDir;
  const dir = join(accountDir, '.gemini', 'config');
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const s = lstatSync(dir);
  if (!s.isDirectory() || s.isSymbolicLink()) throw new Error('Antigravity 계정 설정 폴더를 확인하세요.');
  return dir;
}
const linkTarget = (path: string) => { try { return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null; } catch { return null; } };
const exists = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };

/** Missing items become links. An item the account already has (its own file, or a CLI's replacement of a link) is left alone. */
export function ensureCliSharedSetup(agent: CliAccountAgent, accountDir: string, hostDir: string): void {
  if (accountDir === hostDir) return;
  for (const name of CLI_SHARED_SETUP_ITEMS[agent]) {
    const host = join(hostDir, name), own = join(accountDir, name);
    if (!existsSync(host) || exists(own)) continue;
    try { symlinkSync(host, own); } catch { /* another launch linked it first, or the folder refused: the account works without it */ }
  }
}
/** Turning sharing on: the account's own copies move aside (kept, restorable), then every item is linked. */
export function adoptCliSharedSetup(agent: CliAccountAgent, accountDir: string, hostDir: string, now = Date.now): void {
  for (const name of CLI_SHARED_SETUP_ITEMS[agent]) {
    const host = join(hostDir, name), own = join(accountDir, name);
    if (!existsSync(host) || linkTarget(own) === host || !exists(own)) continue;
    const aside = join(accountDir, OWN_SETUP_DIR);
    mkdirSync(aside, {recursive: true, mode: 0o700});
    renameSync(own, exists(join(aside, name)) ? join(aside, `${name}.${now()}`) : join(aside, name));
  }
  ensureCliSharedSetup(agent, accountDir, hostDir);
}
/** Turning sharing off: only links to this Mac's items are removed; the account's earlier own copies come back. */
export function releaseCliSharedSetup(agent: CliAccountAgent, accountDir: string, hostDir: string): void {
  for (const name of CLI_SHARED_SETUP_ITEMS[agent]) {
    const own = join(accountDir, name);
    if (linkTarget(own) === join(hostDir, name)) unlinkSync(own);
    const kept = join(accountDir, OWN_SETUP_DIR, name);
    if (!exists(own) && exists(kept)) renameSync(kept, own);
  }
}
/** A linked config must name exactly this Mac's file, which must be the user's own and not writable by others. */
export function cliSharedConfigLinkAllowed(path: string, name: string, hostDir: string): boolean {
  if (!CLI_SHARED_SETUP_LINKABLE_CONFIG.has(name) || linkTarget(path) !== join(hostDir, name)) return false;
  try {
    const s = statSync(path);
    return s.isFile() && (process.platform === 'win32' || s.uid === process.getuid?.() && (s.mode & 0o022) === 0);
  } catch { return false; }
}
/**
 * This Mac's user-scope Claude MCP servers, written for `--mcp-config` (0600, replaced each launch). Null when
 * there are none or the file cannot be read — the launch then goes ahead without them, never fails on them.
 */
export function writeClaudeSharedMcpConfig(accountDir: string, env: Record<string, string | undefined>, hostDir: string): string | null {
  const explicit = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) && env.CLAUDE_CONFIG_DIR === hostDir;
  const source = explicit ? join(hostDir, '.claude.json') : join(env.HOME || homedir(), '.claude.json');
  const target = join(accountDir, CLAUDE_SHARED_MCP_FILE);
  try {
    const s = statSync(source);
    if (!s.isFile() || s.size > 32 * 1024 * 1024) return null;
    const servers = (JSON.parse(readFileSync(source, 'utf8')) as {mcpServers?: unknown}).mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return null;
    const entries = Object.entries(servers as Record<string, unknown>).filter(([name, value]) => /^[A-Za-z0-9_.-]{1,64}$/.test(name) && value && typeof value === 'object' && !Array.isArray(value)).slice(0, 128);
    if (!entries.length) return null;
    writePrivateFileAtomically(accountDir, target, JSON.stringify({mcpServers: Object.fromEntries(entries)}));
    return target;
  } catch { return null; }
}
