import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { cliAccountId, type CliAccountAgent, type CliAccountSummary } from './cliAccountProtocol';
import { cliAccountsRoot } from './cliAccountStore';
import { HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED } from './hermesExternalVariants';
import { hermesAuthProviderStates, hermesProviderReadiness, type HermesProviderReadiness } from './hermesProviderCredentials';
import { HERMES_SIGN_IN_TERMINAL_DONE, hermesSignInArgs, parseHermesSignInVariant, type HermesSignInVariant } from './hermesSignIn';
import { HERMES_VARIANT_PROVIDER } from './hermesVariants';
import { pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';

const variantAgent: Record<HermesSignInVariant, CliAccountAgent> = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const initialConfig = 'auth:\n  adopt_external_logins: false\n';
const quoted = (part: string) => `'${part.replace(/'/g, `'\\''`)}'`;

interface Dependencies {
  appDataDir: string;
  home: string;
  executable(): string | null;
  omhExecutable?(): string | null;
  accounts(agent: CliAccountAgent): CliAccountSummary[];
  identities(agent: CliAccountAgent, accounts: CliAccountSummary[]): Record<string, string>;
  openTerminal(command: string, title: string): Promise<{ verified: boolean }>;
  readAuth?: typeof readHermesAuthList;
}

/** Call only Hermes' own status command. Its full output and errors never leave the host. */
export function readHermesAuthList(executable: string, env: Record<string, string | undefined>, provider?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, ['auth', 'list', ...(provider ? [provider] : [])], {
      env, cwd: env.HOME, encoding: 'utf8', timeout: 8_000, maxBuffer: 64_000, killSignal: 'SIGKILL',
    }, (error, stdout) => error ? reject(new Error('Hermes CLI에 로그인 상태를 묻지 못했습니다.')) : resolve(stdout));
  });
}

function privateDirectory(path: string, create: boolean): boolean {
  if (!pathEntryExists(path)) {
    if (!create) return false;
    try { mkdirSync(path, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const entry = lstatSync(path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0) {
    throw new Error('Hermes 계정 폴더의 접근 권한을 확인하세요.');
  }
  return true;
}

/** A registered account names a private Hermes home. Hermes receives its own fresh OAuth grant there. */
export class HermesRegisteredAccounts {
  #pending = new Map<string, number>();
  constructor(private readonly deps: Dependencies) {}

  #account(variant: HermesSignInVariant, id: string): CliAccountSummary {
    const account = this.deps.accounts(variantAgent[variant]).find(item => item.id === id && item.agent === variantAgent[variant]);
    if (!account) throw new Error('위에 등록된 같은 종류의 계정을 선택하세요.');
    if (account.loginState === 'authenticating') throw new Error('위에 등록된 계정의 로그인을 먼저 마치세요.');
    return account;
  }

  #directory(variant: 'claude' | 'codex', id: string, create = false): string | null {
    if (!cliAccountsRoot(this.deps.appDataDir, create)) return null;
    const root = join(realpathSync(join(this.deps.appDataDir, 'cli-accounts-v1')), 'hermes-oauth-v1');
    if (!privateDirectory(root, create)) return null;
    const home = join(root, `${variant}-${id}`);
    if (!privateDirectory(home, create) || realpathSync(home) !== home) return null;
    const path = join(home, 'config.yaml');
    if (!pathEntryExists(path) && create) writePrivateFileAtomically(home, path, initialConfig);
    const raw = readPrivateFileStrict(path);
    if (raw === null || raw.length > 128_000) throw new Error('Hermes 전용 설정을 확인하지 못했습니다.');
    const config = Bun.YAML.parse(raw) as { auth?: { adopt_external_logins?: unknown } } | null;
    if (config?.auth?.adopt_external_logins !== false) throw new Error('Hermes 전용 설정에서 외부 CLI 로그인 가져오기를 꺼 주세요.');
    for (const file of ['auth.json', '.env']) {
      const entryPath = join(home, file);
      if (!pathEntryExists(entryPath)) continue;
      const info = lstatSync(entryPath);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
        throw new Error('Hermes 전용 인증 파일의 접근 권한을 확인하세요.');
      }
    }
    return home;
  }

  #env(home: string): Record<string, string> {
    return {
      HOME: this.deps.home, HERMES_HOME: home, TERM: 'xterm-256color', LANG: 'en_US.UTF-8',
      PATH: [join(this.deps.home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
      HERMES_NO_UPDATE_CHECK: '1',
    };
  }

  async handle(body: Record<string, unknown>): Promise<unknown> {
    const variant = parseHermesSignInVariant(body.variant);
    if (!variant) throw new Error('Hermes 공급자를 확인하세요.');
    if (Object.keys(body).some(key => !['operation', 'variant', 'accountId'].includes(key))) throw new Error('Hermes 계정 요청 형식이 올바르지 않습니다.');
    if (variant === 'antigravity') return { supported: false, reason: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED };
    const agent = variantAgent[variant];
    if (body.operation === 'registered-list' && body.accountId === undefined) {
      const accounts = this.deps.accounts(agent);
      const identities = this.deps.identities(agent, accounts);
      return { supported: true, accounts: accounts.map(({ id, label, authState, loginState }) => ({ id, label, authState, loginState, identity: identities[id] })) };
    }
    if (typeof body.operation !== 'string' || !['registered-status', 'registered-sign-in', 'registered-open', 'registered-open-omh', 'registered-omher-command'].includes(body.operation) || !cliAccountId(body.accountId)) {
      throw new Error('Hermes 계정 요청 형식이 올바르지 않습니다.');
    }
    const account = this.#account(variant, body.accountId);
    const executable = this.deps.executable();
    if (!executable || !isAbsolute(executable) || /[\0\r\n]/.test(executable)) throw new Error('이 Mac에서 Hermes CLI를 찾지 못했습니다.');
    const provider = HERMES_VARIANT_PROVIDER[variant];
    const key = `${variant}:${account.id}`;
    const home = this.#directory(variant, account.id);
    let state: HermesProviderReadiness | 'unknown' = 'missing';
    if (home) {
      try {
        const stdout = await (this.deps.readAuth ?? readHermesAuthList)(executable, { ...this.#env(home), NO_COLOR: '1' }, provider);
        state = hermesProviderReadiness(hermesAuthProviderStates(stdout), provider);
      } catch { state = 'unknown'; }
    }
    if (state === 'usable') this.#pending.delete(key);
    const awaiting = (this.#pending.get(key) ?? 0) > Date.now();
    if (!awaiting) this.#pending.delete(key);
    if (body.operation === 'registered-status') return { state, awaiting };

    const signingIn = body.operation === 'registered-sign-in';
    if (signingIn && state === 'usable') return { state, alreadyConnected: true };
    if (signingIn && awaiting) return { state, awaiting: true };
    if (state === 'unknown') throw new Error('이 Hermes 계정의 로그인 상태를 확인하지 못했습니다. 다시 확인해 주세요.');
    if (!signingIn && state !== 'usable') throw new Error('선택한 Hermes 계정의 로그인을 먼저 마치세요.');
    this.#account(variant, account.id);
    const selectedHome = this.#directory(variant, account.id, signingIn);
    if (!selectedHome || home && selectedHome !== home) throw new Error('Hermes 계정 폴더가 변경되었습니다.');
    const scopedEnv = this.#env(selectedHome);
    if (body.operation === 'registered-open-omh' || body.operation === 'registered-omher-command') {
      const omh = this.deps.omhExecutable?.();
      if (!omh || !isAbsolute(omh) || /[\0\r\n]/.test(omh)) throw new Error('이 Mac에서 oh-my-hermes CLI(omh)를 찾지 못했습니다.');
      const command = ['/usr/bin/env', '-i', ...Object.entries({ ...scopedEnv, HERMES_TUI_PROVIDER: provider, HERMES_INFERENCE_PROVIDER: provider }).map(([name, value]) => `${name}=${value}`), omh, '--hermes-home', selectedHome].map(quoted).join(' ');
      if (body.operation === 'registered-omher-command') return { state, command };
      const launch = await this.deps.openTerminal(command, 'oh-my-hermes');
      return { opened: launch.verified, unconfirmed: !launch.verified, state };
    }
    const args = signingIn ? [...hermesSignInArgs(variant)!, ...(variant === 'codex' ? ['--browser'] : [])] : ['--provider', provider];
    const env = Object.entries(scopedEnv).map(([name, value]) => `${name}=${value}`);
    const command = ['/usr/bin/env', '-i', ...env, executable, ...args].map(quoted).join(' ');
    if (signingIn) this.#pending.set(key, Date.now() + 15 * 60_000);
    try {
      const launch = await this.deps.openTerminal(signingIn ? `${command}; echo ${quoted(HERMES_SIGN_IN_TERMINAL_DONE)}` : command, `Hermes · ${variant === 'codex' ? 'Codex' : 'Claude'}`);
      return { opened: launch.verified, unconfirmed: !launch.verified, state, awaiting: signingIn };
    } catch (error) {
      if (signingIn) this.#pending.delete(key);
      throw error;
    }
  }
}
