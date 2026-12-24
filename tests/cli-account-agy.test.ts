import {afterEach, expect, test} from 'bun:test';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {CliAccountStore} from '../src/cliAccountStore';
import {CliAccountManager, watchCliAccountLogin} from '../src/cliAccountManager';
import {AGY_KEYCHAIN_FILE, AgyAccountKeychain, agyAccountEnvironment, agyLoginShellCommand, agySecurityFailed, classifyAgyModels, runAgySecurity, writeAgyAccountShellFiles, type AgySecurityRunner} from '../src/cliAccountAgy';
import {cliAccountHostSetupDirectory} from '../src/cliAccountSetup';
import {HOST_CLI_ACCOUNT_ID, cliAccountRemoteAgent, normalizeCliAccountAdminRequest} from '../src/cliAccountProtocol';

/** Antigravity accounts (2026-11-14): each account folder is agy's HOME and holds its own keychain (src/cliAccountAgy.ts). */
const dirs: string[] = [], managers: CliAccountManager[] = [];
afterEach(async () => { await Promise.all(managers.splice(0).map(m => m.shutdown())); for (const d of dirs.splice(0)) rmSync(d, {recursive: true, force: true}); });
const temp = (name = 'atz-agy-') => { const dir = mkdtempSync(join(tmpdir(), name)); dirs.push(dir); return dir; };
const rid = () => crypto.randomUUID();
const PASSWORD = 'a'.repeat(64);

/** A stand-in for `security -i`: records each stdin, creates the keychain file on create-keychain. */
function fakeSecurity(fail?: RegExp) {
  const calls: {stdin: string; home: string}[] = [];
  const run: AgySecurityRunner = async (stdin, home) => {
    calls.push({stdin, home});
    if (fail?.test(stdin)) return {output: 'security: SecKeychainUnlock: The user name or passphrase you entered is not correct.\nunlock-keychain: returned -25293\n'};
    const made = /^create-keychain -p \S+ "([^"]+)"$/m.exec(stdin);
    if (made) writeFileSync(made[1]!, 'keychain', {mode: 0o644});
    return {output: ''};
  };
  return {calls, run};
}
function fakeSecrets(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial)), order: string[] = [];
  return {values, order, secrets: {
    async get(id: string) { order.push('get'); return values.get(id) ?? null; },
    async set(id: string, value: string) { order.push('set'); values.set(id, value); },
  }};
}

test('agy models output: a model list is signed in, «Please sign in» is not, anything else is unknown', () => {
  expect(classifyAgyModels(true, 'Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\n')).toBe('signed-in');
  expect(classifyAgyModels(false, 'Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n')).toBe('signed-out');
  expect(classifyAgyModels(false, 'gemini-4-argon-medium\tGemini 4 Argon (Medium)\n')).toBe('unknown');
  expect(classifyAgyModels(true, 'Fetching available models...\n')).toBe('unknown');
  expect(agySecurityFailed('unlock-keychain: returned -25293')).toBe(true);
  expect(agySecurityFailed('security: SecKeychainCreate: failed')).toBe(true);
  expect(agySecurityFailed('')).toBe(false);
});

test('the account environment: its folder as HOME, no inherited Google or Gemini key, this Mac\'s app data and git config', () => {
  const real = temp(), account = temp();
  writeFileSync(join(real, '.gitconfig'), '[user]\n');
  const env = agyAccountEnvironment(account, {
    HOME: real, PATH: '/usr/bin', GEMINI_API_KEY: 'k', GOOGLE_API_KEY: 'k', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_APPLICATION_CREDENTIALS: '/x.json',
    AGY_ADC_AUTH: '1', ANTIGRAVITY_GEMINI_DIR: '/elsewhere', ANTHROPIC_API_KEY: 'k', PORTMGR_RUNTIME_CAPABILITY: 'c', SSH_CONNECTION: 'x', ZDOTDIR: '/z', BROWSER: 'b',
  }, {realHome: real, appDataDir: '/app data'});
  expect(env.HOME).toBe(account);
  expect(env.APP_DATA_DIR).toBe('/app data');
  expect(env.GIT_CONFIG_GLOBAL).toBe(join(real, '.gitconfig'));
  expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('1');
  expect(env.PATH).toBe('/usr/bin');
  for (const gone of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH', 'ANTIGRAVITY_GEMINI_DIR', 'ANTHROPIC_API_KEY', 'PORTMGR_RUNTIME_CAPABILITY', 'SSH_CONNECTION', 'ZDOTDIR', 'BROWSER'])
    expect(env[gone]).toBeUndefined();
  // A person's own GIT_CONFIG_GLOBAL is kept.
  expect(agyAccountEnvironment(account, {GIT_CONFIG_GLOBAL: '/mine'}, {realHome: real, appDataDir: '/a'}).GIT_CONFIG_GLOBAL).toBe('/mine');
});

test.skipIf(process.platform === 'win32' || !existsSync('/bin/zsh'))('a shell agy starts gets the real HOME back and reads the person\'s own startup files', () => {
  const real = join(temp(), "it's home"), account = temp();
  mkdirSync(real);
  writeFileSync(join(real, '.zshenv'), 'export MARK_ENV=1\n');
  writeFileSync(join(real, '.zprofile'), 'export MARK_PROFILE=1\n');
  writeFileSync(join(real, '.bash_profile'), 'export MARK_BASH=1\n');
  writeAgyAccountShellFiles(account, real);
  for (const name of ['.zshenv', '.bash_profile', '.bashrc', '.profile']) expect(lstatSync(join(account, name)).mode & 0o077).toBe(0);
  const run = (shell: string, args: string[]) => spawnSync(shell, args, {env: {PATH: '/usr/bin:/bin', HOME: account}, cwd: account, encoding: 'utf8'}).stdout.trim();
  expect(run('/bin/zsh', ['-c', 'echo "$HOME|$MARK_ENV"'])).toBe(`${real}|1`);
  expect(run('/bin/zsh', ['-lc', 'echo "$HOME|$MARK_ENV|$MARK_PROFILE"'])).toBe(`${real}|1|1`);
  expect(run('/bin/bash', ['-lc', 'echo "$HOME|$MARK_BASH"'])).toBe(`${real}|1`);
  // A person's ZDOTDIR comes back too, and zsh reads their files from it.
  const zdot = temp(); writeFileSync(join(zdot, '.zshenv'), 'export MARK_ZDOT=1\n');
  writeAgyAccountShellFiles(account, real, zdot);
  expect(run('/bin/zsh', ['-c', 'echo "$HOME|$ZDOTDIR|$MARK_ZDOT"'])).toBe(`${real}|${zdot}|1`);
});

test('the keychain password is kept before the keychain is made, goes only over stdin, and opens it on every use', async () => {
  const account = temp(), security = fakeSecurity(), store = fakeSecrets();
  const keychain = new AgyAccountKeychain({secrets: store.secrets, security: security.run, password: () => PASSWORD});
  await keychain.prepare('acct_x', account);
  const file = join(account, 'Library', 'Keychains', AGY_KEYCHAIN_FILE), link = join(account, 'Library', 'Keychains', 'login.keychain-db');
  expect(store.order.slice(0, 2)).toEqual(['get', 'set']);
  expect(store.values.get('acct_x')).toBe(PASSWORD);
  expect(security.calls.map(c => c.stdin)).toEqual([
    `create-keychain -p ${PASSWORD} "${file}"\nset-keychain-settings "${file}"\n`,
    `unlock-keychain -p ${PASSWORD} "${file}"\n`,
  ]);
  // HOME is the account folder, so the new keychain joins only its search list.
  expect(security.calls.every(c => c.home === account)).toBe(true);
  expect(readlinkSync(link)).toBe(AGY_KEYCHAIN_FILE);
  for (const dir of [join(account, 'Library'), join(account, 'Library', 'Keychains')]) expect(lstatSync(dir).mode & 0o077).toBe(0);
  // The next use only opens it.
  await keychain.prepare('acct_x', account);
  expect(security.calls.at(-1)!.stdin).toBe(`unlock-keychain -p ${PASSWORD} "${file}"\n`);
  expect(security.calls.filter(c => c.stdin.startsWith('create-keychain'))).toHaveLength(1);
});

test('a keychain that cannot be opened stops agy before it runs (it would ask the person for a password they never chose)', async () => {
  const account = temp(), security = fakeSecurity(/unlock-keychain/), store = fakeSecrets();
  const keychain = new AgyAccountKeychain({secrets: store.secrets, security: security.run, password: () => PASSWORD});
  await expect(keychain.prepare('acct_x', account)).rejects.toThrow('키체인을 열지 못했습니다');
  // An existing keychain without its password on this Mac is not recreated or guessed.
  const other = temp(), keychains = join(other, 'Library', 'Keychains');
  mkdirSync(keychains, {recursive: true, mode: 0o700});
  writeFileSync(join(keychains, AGY_KEYCHAIN_FILE), 'keychain');
  const quiet = fakeSecurity();
  await expect(new AgyAccountKeychain({secrets: fakeSecrets().secrets, security: quiet.run}).prepare('acct_y', other)).rejects.toThrow('암호를 이 Mac에서 찾지 못했습니다');
  expect(quiet.calls).toHaveLength(0);
  // A replaced login link is refused, not followed.
  const third = temp(), k3 = join(third, 'Library', 'Keychains');
  mkdirSync(k3, {recursive: true, mode: 0o700});
  writeFileSync(join(k3, AGY_KEYCHAIN_FILE), 'keychain');
  symlinkSync('/Users/someone/Library/Keychains/login.keychain-db', join(k3, 'login.keychain-db'));
  const third3 = fakeSecurity();
  await expect(new AgyAccountKeychain({secrets: fakeSecrets({acct_z: PASSWORD}).secrets, security: third3.run}).prepare('acct_z', third)).rejects.toThrow('키체인이 바뀌었습니다');
  expect(third3.calls).toHaveLength(0);
  // A stored value that is not one of ours is never sent to security.
  const fourth = temp(), bad = fakeSecurity();
  await expect(new AgyAccountKeychain({secrets: fakeSecrets({acct_w: 'x" ; delete-keychain'}).secrets, security: bad.run}).prepare('acct_w', fourth)).rejects.toThrow('키체인 정보를 확인하세요');
  expect(bad.calls).toHaveLength(0);
});

test.skipIf(process.platform !== 'darwin' || process.env.CI === 'true')('macOS: the account keychain opens again after it is locked and holds items apart from this Mac\'s login keychain', async () => {
  const account = join(temp(), 'acct with space');
  mkdirSync(account, {mode: 0o700});
  const store = fakeSecrets();
  const keychain = new AgyAccountKeychain({secrets: store.secrets});
  await keychain.prepare('acct_it', account);
  const file = join(account, 'Library', 'Keychains', AGY_KEYCHAIN_FILE);
  const security = (...args: string[]) => spawnSync('/usr/bin/security', args, {env: {PATH: '/usr/bin:/bin', HOME: account}, encoding: 'utf8', timeout: 10_000});
  expect(security('list-keychains').stdout).toContain(file);
  expect(security('lock-keychain', file).status).toBe(0);
  // The measured trap: a keychain created as login.keychain-db could not be unlocked again; ours can.
  await keychain.prepare('acct_it', account);
  const service = 'agentstoz-agy-it-' + rid();
  expect(security('add-generic-password', '-s', service, '-a', 'probe', '-w', 'value').status).toBe(0);
  // The item is in the account's own keychain file (named explicitly, so the search touches no other keychain).
  expect(security('find-generic-password', '-s', service, '-a', 'probe', '-w', file).stdout.trim()).toBe('value');
  // This Mac's own default and search list never name the account's keychain. Only list/default queries here: searching
  // this Mac's login keychain would make macOS ask the person for its password whenever it happens to be locked.
  const real = (...args: string[]) => spawnSync('/usr/bin/security', args, {encoding: 'utf8', timeout: 10_000}).stdout;
  expect(real('list-keychains')).not.toContain(account);
  expect(real('default-keychain')).not.toContain(account);
  // Without the stored password the runner fails closed rather than prompting.
  expect(security('lock-keychain', file).status).toBe(0);
  expect(agySecurityFailed((await runAgySecurity(`unlock-keychain -p ${'0'.repeat(64)} "${file}"\n`, account)).output)).toBe(true);
});

function agyFixture(options: {keychain?: boolean; probe?: (env: Record<string, string | undefined>) => Promise<'signed-in' | 'signed-out' | 'unknown'>; failUnlock?: boolean; inUse?: {check?: (id: string) => boolean}} = {}) {
  const appData = temp('atz-agy-app-'), realHome = temp('atz-agy-home-');
  const hostConfig = join(realHome, '.gemini', 'config');
  mkdirSync(join(hostConfig, 'skills'), {recursive: true});
  for (const name of ['GEMINI.md', 'mcp_config.json', 'hooks.json', 'config.json']) writeFileSync(join(hostConfig, name), name);
  const store = new CliAccountStore(appData, {hostSetup: agent => cliAccountHostSetupDirectory(agent, {HOME: realHome}, join(appData, 'cli-accounts-v1'))});
  const security = fakeSecurity(options.failUnlock ? /unlock-keychain/ : undefined), secrets = fakeSecrets();
  const probes: Record<string, string | undefined>[] = [], terminals: {command: string; cwd: string; title: string}[] = [];
  const manager = new CliAccountManager({
    store, realHome, env: {HOME: realHome, PATH: '/usr/bin:/bin', GEMINI_API_KEY: 'host-key'}, agyLoginPollMs: 5,
    executable: () => '/opt/test/agy', inUse: id => options.inUse?.check?.(id) ?? false,
    probe: async (_agent, _exe, env) => { probes.push(env); return options.probe ? options.probe(env) : 'signed-in'; },
    ...(options.keychain === false ? {} : {agyKeychain: new AgyAccountKeychain({secrets: secrets.secrets, security: security.run, password: () => PASSWORD})}),
    openTerminal: async (command, cwd, title) => { terminals.push({command, cwd, title}); },
  });
  managers.push(manager);
  return {appData, realHome, hostConfig, store, manager, security, probes, terminals};
}

test('Antigravity accounts: added like Codex·Claude, probed only after the keychain opens, and macOS only', async () => {
  expect(normalizeCliAccountAdminRequest({operation: 'create', agent: 'agy', label: '업무', requestId: rid()})).toMatchObject({agent: 'agy'});
  expect(cliAccountRemoteAgent('agy')).toBe(false);
  const without = agyFixture({keychain: false});
  await expect(without.manager.manage({operation: 'create', agent: 'agy', label: '업무', requestId: rid()})).rejects.toThrow('macOS에서만');
  expect(without.store.profiles('agy')).toHaveLength(0);

  const {manager, store, security, probes, realHome} = agyFixture();
  await manager.manage({operation: 'create', agent: 'agy', label: '업무', requestId: rid()});
  const [account] = store.profiles('agy');
  const directory = store.directory(account!.id);
  expect(await manager.check(account!.id)).toBe('signed-in');
  // The unlock came before the probe, which ran with the account folder as HOME and no host key.
  expect(security.calls.at(-1)!.stdin).toStartWith('unlock-keychain');
  expect(probes.at(-1)!.HOME).toBe(directory);
  expect(probes.at(-1)!.GEMINI_API_KEY).toBeUndefined();
  expect(readFileSync(join(directory, '.zshenv'), 'utf8')).toContain(`export HOME='${realHome}'`);
  expect(manager.transcriptDirectories('agy')).toEqual([join(directory,'.gemini','antigravity-cli','brain')]);

  const failing = agyFixture({failUnlock: true});
  await failing.manager.manage({operation: 'create', agent: 'agy', label: '업무', requestId: rid()});
  const [locked] = failing.store.profiles('agy');
  expect(await failing.manager.check(locked!.id)).toBe('unknown');
  expect(failing.probes).toHaveLength(0);
  await expect(failing.manager.launch('project-agy-one', 'agy', locked!.id, {HOME: failing.realHome})).rejects.toThrow('키체인을 열지 못했습니다');
});

test('Antigravity sign-in opens agy\'s own screen in a terminal and finishes when the account answers signed in', async () => {
  let answers = ['signed-out', 'signed-out', 'signed-in'] as ('signed-in' | 'signed-out')[];
  const {manager, store, terminals, appData} = agyFixture({probe: async () => answers.shift() ?? 'signed-in'});
  await manager.manage({operation: 'create', agent: 'agy', label: '개인', requestId: rid()});
  const [account] = store.profiles('agy');
  const directory = store.directory(account!.id);
  answers = ['signed-out', 'signed-out', 'signed-in'];
  const listed = await manager.manage({operation: 'login', accountId: account!.id, requestId: rid()});
  expect(listed.find(s => s.id === account!.id)!.loginState).toBe('authenticating');
  for (let i = 0; i < 200 && manager.list('agy').find(s => s.id === account!.id)!.loginState === 'authenticating'; i++) await Bun.sleep(5);
  expect(manager.list('agy').find(s => s.id === account!.id)).toMatchObject({authState: 'signed-in', loginState: 'idle'});
  expect(terminals).toHaveLength(1);
  expect(terminals[0]!.cwd).toBe(directory);
  expect(terminals[0]!.title).toBe('Antigravity 로그인 · 개인');
  expect(terminals[0]!.command).toBe(agyLoginShellCommand(directory, '/opt/test/agy', appData));
  expect(terminals[0]!.command).toContain(`HOME='${directory}'`);
  expect(terminals[0]!.command).toContain('-u GEMINI_API_KEY');
  expect(terminals[0]!.command).not.toContain(PASSWORD);
  // The account folder is trusted for the sign-in session only, so agy does not ask about it after the Google sign-in.
  expect(terminals[0]!.command).toEndWith(` --settings '${JSON.stringify({trustedWorkspaces: [directory]})}'`);
});

test('the session-only trust is quoted for the shell and names exactly the account folder', () => {
  const command = agyLoginShellCommand("/Users/x/App Support/it's/acct_1", '/opt/agy', '/Users/x/App Support');
  const settings = /--settings '((?:[^']|'\\'')*)'$/.exec(command)?.[1]?.replace(/'\\''/g, "'");
  expect(JSON.parse(settings!)).toEqual({trustedWorkspaces: ["/Users/x/App Support/it's/acct_1"]});
  const shell = spawnSync('/bin/sh', ['-c', command.replace(/^exec \/usr\/bin\/env .*? '\/opt\/agy' /, 'printf %s ')], {encoding: 'utf8'});
  expect(shell.stdout).toBe(`--settings${JSON.stringify({trustedWorkspaces: ["/Users/x/App Support/it's/acct_1"]})}`);
});

test('a visible sign-in can be stopped, and a terminal that did not open fails the login', async () => {
  let opened = 0;
  const slow = watchCliAccountLogin(async () => { opened++; }, async () => false, 60_000);
  await Bun.sleep(5);
  await slow.stop();
  expect(await slow.finished).toBe(false);
  expect(opened).toBe(1);
  const refused = watchCliAccountLogin(async () => { throw new Error('Terminal을 열지 못했습니다'); }, async () => true, 1);
  expect(await refused.finished).toBe(false);
  const done = watchCliAccountLogin(async () => {}, async () => true, 1);
  expect(await done.finished).toBe(true);
});

test('an Antigravity launch shares this Mac\'s instructions, MCP, hooks and skills, never its agy config or login', async () => {
  const {manager, store, hostConfig} = agyFixture();
  await manager.manage({operation: 'create', agent: 'agy', label: '공유', requestId: rid()});
  const [account] = store.profiles('agy');
  expect(manager.setupStates('agy')).toEqual({[account!.id]: 'shared'});
  const launch = await manager.launch('project-agy-one', 'agy', account!.id, {HOME: '/Users/person', PATH: '/usr/bin', GEMINI_API_KEY: 'k'});
  const directory = store.directory(account!.id), config = join(directory, '.gemini', 'config');
  expect(launch.env.HOME).toBe(directory);
  expect(launch.env.GEMINI_API_KEY).toBeUndefined();
  expect(launch.args).toEqual([]);
  for (const name of ['GEMINI.md', 'mcp_config.json', 'hooks.json', 'skills']) expect(readlinkSync(join(config, name))).toBe(join(hostConfig, name));
  expect(existsSync(join(config, 'config.json'))).toBe(false);
  expect(lstatSync(config).mode & 0o077).toBe(0);
  // Turning sharing off removes only those links.
  await manager.manage({operation: 'setup', accountId: account!.id, shared: false, requestId: rid()});
  expect(existsSync(join(config, 'GEMINI.md'))).toBe(false);
  expect(readFileSync(join(hostConfig, 'GEMINI.md'), 'utf8')).toBe('GEMINI.md');
  // This Mac's own agy login stays the host default.
  expect((await manager.launch('project-agy-one', 'agy', HOST_CLI_ACCOUNT_ID, {HOME: '/Users/person'})).env.HOME).toBe('/Users/person');
});

test('an added Antigravity account trusts, for its session only, the folders this Mac\'s own agy login trusts', async () => {
  const {manager, store, realHome} = agyFixture();
  await manager.manage({operation: 'create', agent: 'agy', label: '업무', requestId: rid()});
  const [account] = store.profiles('agy');
  const directory = store.directory(account!.id);
  const hostSettings = join(realHome, '.gemini', 'antigravity-cli', 'settings.json'), ownSettings = join(directory, '.gemini', 'antigravity-cli', 'settings.json');
  mkdirSync(join(realHome, '.gemini', 'antigravity-cli'), {recursive: true}); mkdirSync(join(directory, '.gemini', 'antigravity-cli'), {recursive: true});
  const write = (path: string, value: unknown) => { writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); return readFileSync(path, 'utf8'); };
  const launch = (base: Record<string, string | undefined> = {HOME: realHome, PATH: '/usr/bin'}) => manager.launch('project-agy-one', 'agy', account!.id, base).then(l => l.args);
  // No host file yet: nothing to pass, as before.
  expect(await launch()).toEqual([]);
  const host = write(hostSettings, {colorScheme: 'dark', trustedWorkspaces: ['/Users/person/forcs/app', '/Users/person/forcs/shared']});
  // The account trusts its own folder and one the host also trusts: --settings replaces the list, so the session gets both.
  const own = write(ownSettings, {trustedWorkspaces: [directory, '/Users/person/forcs/shared']});
  expect(await launch()).toEqual(['--settings', JSON.stringify({trustedWorkspaces: [directory, '/Users/person/forcs/shared', '/Users/person/forcs/app']})]);
  // Session only: neither file is written.
  expect(readFileSync(hostSettings, 'utf8')).toBe(host);
  expect(readFileSync(ownSettings, 'utf8')).toBe(own);
  // An account with no settings file yet gets this Mac's folders alone.
  rmSync(ownSettings);
  expect(await launch()).toEqual(['--settings', JSON.stringify({trustedWorkspaces: ['/Users/person/forcs/app', '/Users/person/forcs/shared']})]);
  // This Mac adds nothing: no flag.
  write(ownSettings, {trustedWorkspaces: ['/Users/person/forcs/app', '/Users/person/forcs/shared']});
  expect(await launch()).toEqual([]);
  // An account file that cannot be read would lose its own list under a replacing session list: nothing is passed.
  write(ownSettings, '{not json');
  expect(await launch()).toEqual([]);
  write(ownSettings, {trustedWorkspaces: [directory]});
  // A host list with anything but absolute folder paths, an unreadable host file, or agy settings moved elsewhere: nothing.
  write(hostSettings, {trustedWorkspaces: ['/Users/person/forcs/app', 'relative/folder']});
  expect(await launch()).toEqual([]);
  write(hostSettings, {trustedWorkspaces: ['/Users/person/forcs/app\nrm']});
  expect(await launch()).toEqual([]);
  write(hostSettings, '[]');
  expect(await launch()).toEqual([]);
  write(hostSettings, {trustedWorkspaces: ['/Users/person/forcs/app']});
  expect(await launch()).toEqual(['--settings', JSON.stringify({trustedWorkspaces: [directory, '/Users/person/forcs/app']})]);
  expect(await launch({HOME: realHome, ANTIGRAVITY_APP_DATA_DIR: '/elsewhere'})).toEqual([]);
  // This Mac's own login is never given the flag (its own file already holds the list).
  expect((await manager.launch('project-agy-one', 'agy', HOST_CLI_ACCOUNT_ID, {HOME: realHome})).args).toEqual([]);
});

test('an Antigravity session runs under its account here, but the account never leaves this Mac and the open session is not moved', async () => {
  const {AiTerminalService} = await import('../src/aiTerminalService');
  const inUse: {check?: (id: string) => boolean} = {};
  const {manager, store, realHome} = agyFixture({inUse});
  const project = 'project-agy-one', cwd = temp('atz-agy-project-');
  let pid = 200_000; const children = new Map<number, () => void>(), launches: {args: string[]; env: Record<string, string | undefined>}[] = [];
  const service = new AiTerminalService({accounts: manager, resolveTarget: async id => { if (id !== project) throw Error('unregistered'); return {cwd}; },
    executable: () => '/fixture/cli', env: {HOME: realHome, GEMINI_API_KEY: 'HOST_SECRET'}, headlessScreen: false, codexHookTrustSupported: async () => false, resume: async () => null,
    signalGroup: p => children.get(p)?.(), spawn: (args, options: any) => {
      const n = ++pid; launches.push({args, env: options.env}); let finish!: (v: number) => void; const exited = new Promise<number>(r => finish = r);
      const stop = () => { finish(0); options.terminal.exit(); }; children.set(n, stop);
      return {pid: n, exited, kill: stop, terminal: {write: (s: string) => s.length, resize: () => {}, close: () => {}}};
    }});
  inUse.check = id => service.accountInUse(id);
  try {
    await manager.manage({operation: 'create', agent: 'agy', label: '업무', requestId: rid()});
    const [account] = store.profiles('agy');
    await service.perform({operation: 'accounts', accountAction: 'select', targetId: project, agent: 'agy', accountId: account!.id, requestId: rid()});
    const started = await service.perform({operation: 'start', targetId: project, agent: 'agy', cols: 80, rows: 24, requestId: rid()});
    expect(launches[0]!.env.HOME).toBe(store.directory(account!.id));
    expect(launches[0]!.env.GEMINI_API_KEY).toBeUndefined();
    // The session list, its retained copy and MCP reads carry no agy account (an older reader rejects the whole list).
    expect(started.session).not.toHaveProperty('accountId');
    expect(started.session).not.toHaveProperty('accountLabel');
    expect(service.runningSession(started.session!.id)).not.toHaveProperty('accountId');
    const listed = await service.perform({operation: 'list', requestId: rid()});
    expect(JSON.stringify(listed)).not.toContain(account!.id);
    // The host still knows: the account cannot be removed while the session runs.
    expect(service.accountInUse(account!.id)).toBe(true);
    await expect(manager.manage({operation: 'archive', accountId: account!.id, requestId: rid()})).rejects.toThrow('실행 중');
    // An agy conversation stays in the folder it ran in: moving the open session is refused, the session keeps running.
    await expect(service.perform({operation: 'start', targetId: project, agent: 'agy', cols: 80, rows: 24, resumeFrom: started.session!.id, accountId: HOST_CLI_ACCOUNT_ID, requestId: rid()}))
      .rejects.toThrow('열린 세션의 계정을 바꾸지 않습니다');
    expect(service.runningSession(started.session!.id)).toBeTruthy();
    // A phone or another Mac does not choose agy accounts.
    const authority = {owner: 'remote-owner', targets: new Set([project]), deviceConsentActive: () => true, isActive: () => true, accountSelectionAllowed: () => true};
    await expect(service.perform({operation: 'accounts', accountAction: 'list', targetId: project, agent: 'agy', requestId: rid()}, authority as any)).rejects.toThrow('그 Mac에서 직접');
  } finally { await service.shutdown(); }
});
