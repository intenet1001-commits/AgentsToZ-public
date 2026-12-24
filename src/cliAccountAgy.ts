import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, statSync, symlinkSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {writePrivateFileAtomically} from './remoteControlHostVault';

/**
 * Antigravity CLI (agy) accounts (2026-11-14, docs/cli-account-management.md).
 *
 * Measured on agy 1.4.7: the login is one macOS Keychain item (service `gemini`, account `antigravity`) that agy reads and
 * writes through `/usr/bin/security` with no keychain argument, so every agy on a Mac shares it. No documented setting moves
 * it (`ANTIGRAVITY_GEMINI_DIR` does not). What does: the Security framework takes the default and search list from
 * `$HOME/Library/Keychains/login.keychain-db`. So an added agy account is its own HOME (the account folder) holding its own
 * keychain:
 * - `agentstoz-agy.keychain-db`, created with a random password kept in this Mac's own Keychain (Bun.secrets) and set to
 *   never lock by itself; `login.keychain-db` is a relative link to it. A keychain created under that name could not be
 *   unlocked again once locked (measured: errSecAuthFailed with the right password), the link keeps it unlockable.
 * - It is unlocked before every probe, login and launch. A locked one makes macOS ask the person for a password they never
 *   chose, so agy never runs under the account until the unlock has succeeded.
 * The real login keychain, its search list and preferences are not touched (measured: unchanged, no plist written).
 *
 * The account folder is HOME only for agy itself: shells it starts get the real HOME back from the folder's generated
 * `.zshenv` / `.bash_profile` / `.profile` / `.bashrc` (measured with zsh -c/-lc/-ilc and bash -lc; `/bin/sh -c` keeps the
 * folder), and git keeps the real global config through GIT_CONFIG_GLOBAL.
 */
export const AGY_KEYCHAIN_FILE = 'agentstoz-agy.keychain-db';
export const AGY_SECRET_SERVICE = 'com.agentstoz.cli-account-keychain.v1';
/** This Mac's ~/.gemini/config items an agy account shares (cliAccountSetup.ts). Credentials and agy's own state never. */
export const AGY_SHARED_SETUP_ITEMS = ['GEMINI.md', 'mcp_config.json', 'hooks.json', 'skills', 'plugins'] as const;

export interface AgyKeychainSecrets {get(accountId: string): Promise<string | null>; set(accountId: string, value: string): Promise<void>}
/** Fail closed: no plaintext fallback when the OS credential store is unavailable. */
export const osAgyKeychainSecrets: AgyKeychainSecrets = {
  async get(accountId) { return await Bun.secrets.get({service: AGY_SECRET_SERVICE, name: accountId}) ?? null; },
  async set(accountId, value) {
    const key = {service: AGY_SECRET_SERVICE, name: accountId};
    await Bun.secrets.set({...key, value});
    if (await Bun.secrets.get(key) !== value) throw new Error('이 Mac 키체인에 Antigravity 계정 정보를 저장하지 못했습니다.');
  },
};
/** One `security -i` run: commands (with the password) go over stdin, never argv. */
export type AgySecurityRunner = (stdin: string, home: string) => Promise<{output: string}>;
export const runAgySecurity: AgySecurityRunner = (stdin, home) => new Promise(resolve => {
  // HOME is the account folder: a keychain created here joins only the account's own search list.
  const child = spawn('/usr/bin/security', ['-i'], {env: {PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8'}, stdio: ['pipe', 'pipe', 'pipe']});
  let output = '', done = false;
  const finish = (extra = '') => { if (done) return; done = true; clearTimeout(timer); resolve({output: output + extra}); };
  const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish('\nsecurity: timed out'); }, 15_000);
  const take = (chunk: Buffer) => { if (output.length < 16_384) output += chunk.toString('utf8'); };
  child.stdout.on('data', take); child.stderr.on('data', take);
  child.on('error', () => finish('\nsecurity: could not start'));
  // `exit` can precede the last diagnostic on stderr. Wait for both streams to drain.
  child.on('close', code => finish(code === 0 ? '' : '\nsecurity: unsuccessful exit'));
  child.stdin.on('error', () => {});
  child.stdin.end(stdin);
});
/** `security -i` reports a failed command as «<command>: returned <code>» (and «security: …» lines); success prints nothing. */
export const agySecurityFailed = (output: string) => /returned\s+-?\d+|^security:/m.test(output);
const quoted = (path: string) => {
  if (!isAbsolute(path) || /["\\\n\r\0]/.test(path)) throw new Error('Antigravity 계정 폴더 경로를 확인하세요.');
  return `"${path}"`;
};
function privateDir(path: string) {
  try { mkdirSync(path, {mode: 0o700}); } catch (e: any) { if (e.code !== 'EEXIST') throw e; }
  const s = lstatSync(path);
  if (!s.isDirectory() || s.isSymbolicLink() || (s.mode & 0o077) !== 0 || s.uid !== process.getuid?.()) throw new Error('Antigravity 계정 키체인 폴더의 접근 권한을 확인하세요.');
}

/** The account's own keychain, created on first use and unlocked on every use. Serialized per account in this process. */
export class AgyAccountKeychain {
  #busy = new Map<string, Promise<void>>();
  constructor(private readonly deps: {secrets?: AgyKeychainSecrets; security?: AgySecurityRunner; password?: () => string} = {}) {}
  prepare(accountId: string, directory: string): Promise<void> {
    if (process.platform !== 'darwin' && !this.deps.security) return Promise.reject(new Error('Antigravity 추가 계정은 macOS에서만 지원합니다.'));
    const previous = this.#busy.get(accountId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.#prepare(accountId, directory));
    this.#busy.set(accountId, next);
    void next.finally(() => { if (this.#busy.get(accountId) === next) this.#busy.delete(accountId); }).catch(() => {});
    return next;
  }
  async #prepare(accountId: string, directory: string) {
    const secrets = this.deps.secrets ?? osAgyKeychainSecrets, security = this.deps.security ?? runAgySecurity;
    privateDir(join(directory, 'Library')); privateDir(join(directory, 'Library', 'Keychains'));
    const file = join(directory, 'Library', 'Keychains', AGY_KEYCHAIN_FILE), link = join(directory, 'Library', 'Keychains', 'login.keychain-db');
    let password = await secrets.get(accountId);
    if (password !== null && !/^[0-9a-f]{64}$/.test(password)) throw new Error('이 Antigravity 계정의 키체인 정보를 확인하세요.');
    if (!existsSync(file)) {
      if (password === null) {
        // Write-ahead: the password is kept before the keychain exists, so a keychain is never made that cannot be opened.
        password = this.deps.password?.() ?? randomBytes(32).toString('hex');
        await secrets.set(accountId, password);
      }
      const made = await security(`create-keychain -p ${password} ${quoted(file)}\nset-keychain-settings ${quoted(file)}\n`, directory);
      if (agySecurityFailed(made.output) || !existsSync(file)) throw new Error('Antigravity 계정의 키체인을 만들지 못했습니다.');
    } else if (password === null) {
      throw new Error('이 Antigravity 계정의 키체인 암호를 이 Mac에서 찾지 못했습니다. 계정을 목록에서 제외한 뒤 다시 추가하세요.');
    }
    const s = lstatSync(file);
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o022) !== 0) throw new Error('Antigravity 계정 키체인 파일의 접근 권한을 확인하세요.');
    let current: string | null = null;
    try { current = lstatSync(link).isSymbolicLink() ? readlinkSync(link) : ''; } catch { /* absent */ }
    if (current === null) symlinkSync(AGY_KEYCHAIN_FILE, link);
    else if (current !== AGY_KEYCHAIN_FILE) throw new Error('Antigravity 계정 키체인이 바뀌었습니다. 계정 폴더를 확인하세요.');
    const opened = await security(`unlock-keychain -p ${password} ${quoted(file)}\n`, directory);
    if (agySecurityFailed(opened.output)) throw new Error('Antigravity 계정의 키체인을 열지 못했습니다. 이 계정의 공식 로그인을 다시 하세요.');
  }
}

const sq = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
/**
 * The folder is HOME only for agy: each shell it starts sets the real HOME back first, then reads the person's own file.
 * zsh reads the rest of its startup files from the restored HOME (or ZDOTDIR, when the person had one).
 */
export function writeAgyAccountShellFiles(directory: string, realHome: string, zdotdir?: string) {
  const header = '# AgentsToZ: this folder is an Antigravity account\'s home for agy only. Generated; changes are replaced.\n';
  const home = `export HOME=${sq(realHome)}\n`;
  const files: Record<string, string> = {
    '.zshenv': header + home + (zdotdir ? `export ZDOTDIR=${sq(zdotdir)}\n` : '') + '[ -r "${ZDOTDIR:-$HOME}/.zshenv" ] && . "${ZDOTDIR:-$HOME}/.zshenv"\n',
    '.bash_profile': header + home + '[ -r "$HOME/.bash_profile" ] && . "$HOME/.bash_profile"\n',
    '.bashrc': header + home + '[ -r "$HOME/.bashrc" ] && . "$HOME/.bashrc"\n',
    '.profile': header + home + '[ -r "$HOME/.profile" ] && . "$HOME/.profile"\n',
  };
  for (const [name, text] of Object.entries(files)) writePrivateFileAtomically(directory, join(directory, name), text);
}

/** The account's agy environment: its folder as HOME, no inherited Google/Gemini key, this Mac's app data and git config. */
export function agyAccountEnvironment(directory: string, base: Record<string, string | undefined>, options: {realHome: string; appDataDir: string}): Record<string, string | undefined> {
  const env = {...base};
  for (const key of Object.keys(env)) if (/^(OPENAI_|CODEX_|ANTHROPIC_|CLAUDE_|GEMINI_|GOOGLE_API_KEY$|GOOGLE_GENAI_|GOOGLE_CLOUD_|GOOGLE_APPLICATION_CREDENTIALS$|AGY_ADC_AUTH$|ANTIGRAVITY_|AGENTSTOZ_VOICE_API_KEY$|(?:VITE_)?SUPABASE_SERVICE_ROLE_KEY$|(?:PORTMGR_|AGENTSTOZ_).*CAPABILITY)/.test(key)) delete env[key];
  delete env.SSH_CONNECTION; delete env.SSH_CLIENT; delete env.SSH_TTY;
  delete env.BROWSER; delete env.ZDOTDIR; // the folder's .zshenv puts a person's ZDOTDIR back
  env.HOME = directory;
  // The AgentsToZ MCP server and hooks agy starts find this Mac's app data, not one under the account folder.
  env.APP_DATA_DIR = options.appDataDir;
  if (!env.GIT_CONFIG_GLOBAL && existsSync(join(options.realHome, '.gitconfig'))) env.GIT_CONFIG_GLOBAL = join(options.realHome, '.gitconfig');
  // An added account runs the agy this Mac already updates; it does not install its own copy.
  env.AGY_CLI_DISABLE_AUTO_UPDATE = '1';
  env.LANG ||= 'en_US.UTF-8';
  return env;
}

/** `agy models`: a «id<TAB>name» list when signed in, «Please sign in» when not. Only the classification is kept. */
export function classifyAgyModels(ok: boolean, output: string): 'signed-in' | 'signed-out' | 'unknown' {
  const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  if (/Please sign in/i.test(text)) return 'signed-out';
  return ok && /^[A-Za-z0-9][A-Za-z0-9._-]*\t\S/m.test(text) ? 'signed-in' : 'unknown';
}

/**
 * The visible Terminal command for agy's own sign-in screen (it needs a TTY). No credential or password in it.
 * The terminal opens in the account folder, which agy then treated as a project and asked to trust right after the Google
 * sign-in (2026-11-23: two sign-ins, both answered 「Yes」, `trustedWorkspaces` holds that folder). The folder is only this
 * account's private HOME, so it is trusted for this one session with agy's `--settings` (session-only, never saved:
 * measured on agy 1.5.15 — the prompt is gone and settings.json is unchanged byte for byte).
 */
export function agyLoginShellCommand(directory: string, executable: string, appDataDir: string): string {
  const session = sq(JSON.stringify({trustedWorkspaces: [directory]}));
  const unset = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'AGY_ADC_AUTH', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'ZDOTDIR']
    .map(name => `-u ${name}`).join(' ');
  return `exec /usr/bin/env ${unset} HOME=${sq(directory)} APP_DATA_DIR=${sq(appDataDir)} AGY_CLI_DISABLE_AUTO_UPDATE=1 ${sq(executable)} --settings ${session}`;
}

export const AGY_TRUSTED_WORKSPACES_MAX = 256;
const AGY_SETTINGS_READ_MAX_BYTES = 1024 * 1024;
const workspacePath = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 1 && value.length <= 4096 && value.startsWith('/') && !/[\x00-\x1f\x7f]/.test(value);
/**
 * The folders an agy settings file trusts: [] when the file is absent or names none, null when it cannot be read or holds
 * anything but a JSON object (then nothing is passed on its behalf).
 */
export function readAgyTrustedWorkspaces(path: string): string[] | null {
  try {
    if (!existsSync(path)) return [];
    if (statSync(path).size > AGY_SETTINGS_READ_MAX_BYTES) return null;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const list = (value as Record<string, unknown>).trustedWorkspaces;
    if (list === undefined) return [];
    return Array.isArray(list) && list.every(workspacePath) ? [...new Set(list)] : null;
  } catch { return null; }
}
/**
 * An added account trusts the folders this Mac's own agy login trusts, for that session only (2026-11-23, the person's
 * choice). Each account is its own HOME with its own settings, so a new account asked 「Do you trust the contents of this
 * project?」 again in every project the person had long trusted.
 *
 * Measured on agy 1.5.15: `--settings` is 「Settings for this session only, never saved」 (its own help), and its
 * `trustedWorkspaces` **replaces** the file's list for the session — run in a folder the file trusts with a session list
 * that omits it, agy asked. So the session list is the account's own folders plus this Mac's, and nothing is passed
 * when either file cannot be read or this Mac adds nothing. A folder neither trusts still asks.
 */
export function agySharedTrustArgs(accountHome: string, hostSettingsPath: string | null): string[] {
  if (!hostSettingsPath) return [];
  const own = readAgyTrustedWorkspaces(join(accountHome, '.gemini', 'antigravity-cli', 'settings.json'));
  const host = readAgyTrustedWorkspaces(hostSettingsPath);
  if (!own || !host || own.length > AGY_TRUSTED_WORKSPACES_MAX) return [];
  const added = host.filter(folder => !own.includes(folder)).slice(0, AGY_TRUSTED_WORKSPACES_MAX - own.length);
  return added.length ? ['--settings', JSON.stringify({trustedWorkspaces: [...own, ...added]})] : [];
}
