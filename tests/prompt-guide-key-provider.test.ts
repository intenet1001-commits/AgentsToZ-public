import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createProductionPromptGuideKeyProvider, PROMPT_GUIDES_DPAPI_FILE,
  __setPromptGuideDurabilityFaultForTests, __promptGuideKeyCommandRunnerForTests,
  PROMPT_GUIDES_KEYCHAIN_ACCOUNT, PROMPT_GUIDES_KEYCHAIN_SERVICE, type PromptGuideKeyCommandRunner,
} from '../src/promptGuideKeyProvider';

const roots: string[] = [];

/**
 * Symlink creation is a privilege on Windows (Developer Mode or elevation), not a
 * platform feature, so it is measured once rather than assumed. Without the probe
 * the symlink assertion below failed as EPERM on an ordinary Windows account --
 * a red failure that proves nothing about the adapter and masks real ones.
 */
const symlinksAllowed = (() => {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-symlink-probe-'));
  try { symlinkSync(join(root, 'target'), join(root, 'link')); return true; }
  catch { return false; }
  finally { rmSync(root, { recursive: true, force: true }); }
})();
const symlinkTest = symlinksAllowed ? test : test.skip;
afterEach(() => { __setPromptGuideDurabilityFaultForTests(null); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function directory() { const root = mkdtempSync(join(tmpdir(), 'agentstoz-guide-key-')); roots.push(root); return root; }

describe('guide-only OS key adapter (mock commands, no credential UI)', () => {
  test('macOS read of a missing key never creates; locked keychain is unavailable rather than absent', async () => {
    const commands: string[] = [];
    let status = 44;
    const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner: async (_, args) => {
      commands.push(args[0]!); return { status, stdout: Buffer.alloc(0) };
    } });
    expect(await provider.read()).toBeNull(); expect(commands).toEqual(['find-generic-password']);
    status = 36;
    await expect(provider.read()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
    expect(commands.every(value => value === 'find-generic-password')).toBe(true);
  });

  test('macOS creation uses its own service/account, add-only and a private two-line stdin', async () => {
    let stored: string | null = null;
    const outputs: Buffer[] = [];
    const calls: Array<{ command: string; args: string[]; input?: string }> = [];
    const runner: PromptGuideKeyCommandRunner = async (command, args, input) => {
      calls.push({ command, args: [...args], input: input?.toString('utf8') });
      if (args[0] === 'add-generic-password') stored = input!.toString('utf8').split('\n')[0]!;
      const stdout = Buffer.from(args[0] === 'find-generic-password' && stored ? stored + '\n' : ''); outputs.push(stdout);
      return { status: args[0] === 'find-generic-password' && !stored ? 44 : 0, stdout };
    };
    const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner });
    const key = await provider.create(); expect(key.length).toBe(32);
    const addition = calls.find(call => call.args[0] === 'add-generic-password')!;
    expect(addition.command).toBe('/usr/bin/security');
    expect(addition.args).toEqual(['add-generic-password', '-a', PROMPT_GUIDES_KEYCHAIN_ACCOUNT, '-s', PROMPT_GUIDES_KEYCHAIN_SERVICE, '-w']);
    expect(addition.args).not.toContain(key.toString('base64'));
    expect(addition.input).toBe(`${key.toString('base64')}\n${key.toString('base64')}\n`);
    expect(outputs.every(output => output.every(byte => byte === 0))).toBe(true);
    key.fill(0);
    const again = await provider.create(); again.fill(0);
    expect(calls.filter(call => call.args[0] === 'add-generic-password')).toHaveLength(1);
  });

  test('malformed existing macOS key and thrown runner errors never create replacements', async () => {
    for (const raw of ['', 'not-base64', Buffer.alloc(16, 1).toString('base64')]) {
      const actions: string[] = [];
      const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner: async (_, args) => {
        actions.push(args[0]!); return { status: 0, stdout: Buffer.from(raw) };
      } });
      await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_MALFORMED' });
      expect(actions).toEqual(['find-generic-password']);
    }
    const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner: async () => { throw new Error('private runner details'); } });
    await expect(provider.read()).rejects.toMatchObject({ message: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
  });

  test('Windows stores only a separate DPAPI ciphertext and reads it without reprovisioning', async () => {
    const appDataDir = join(directory(), 'app-data');
    let raw = '';
    const calls: string[] = [];
    const sealed = Buffer.from('synthetic DPAPI ciphertext').toString('base64');
    const provider = createProductionPromptGuideKeyProvider({ appDataDir, platform: 'win32', runner: async (command, args, stdin) => {
      expect(command).toMatch(/^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
      const script = args.at(-1)!; calls.push(script);
      expect(script).toContain('CurrentUser'); expect(script).toContain('agentstoz-prompt-guides-key-v1');
      if (script.includes('::Protect(')) { raw = stdin!.toString('utf8'); return { status: 0, stdout: Buffer.from(sealed) }; }
      expect(stdin!.toString('utf8').trim()).toBe(sealed);
      return { status: 0, stdout: Buffer.from(raw) };
    } });
    expect(await provider.read()).toBeNull(); expect(calls).toHaveLength(0); expect(existsSync(appDataDir)).toBe(false);
    const key = await provider.create(); expect(key.toString('base64')).toBe(raw); key.fill(0);
    const path = join(appDataDir, PROMPT_GUIDES_DPAPI_FILE);
    expect(readFileSync(path, 'utf8').trim()).toBe(sealed);
    expect(readFileSync(path, 'utf8')).not.toContain(raw);
    if (process.platform !== 'win32') expect(lstatSync(path).mode & 0o777).toBe(0o600);
    (await provider.read())!.fill(0);
    expect(calls.filter(script => script.includes('::Protect('))).toHaveLength(1);
  });

  test('a Windows key with an invalid blob or a decryption failure is never replaced', async () => {
    const appDataDir = directory(); const file = join(appDataDir, PROMPT_GUIDES_DPAPI_FILE);
    const provider = createProductionPromptGuideKeyProvider({ appDataDir, platform: 'win32', runner: async () => ({ status: 1, stdout: Buffer.alloc(0) }) });
    writeFileSync(file, 'invalid!');
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_MALFORMED' });
    expect(readFileSync(file, 'utf8')).toBe('invalid!');
    writeFileSync(file, 'YmxvYg==');
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
  });

  symlinkTest('a symlinked Windows key file is unsafe, never followed', async () => {
    const other = directory(); const target = join(other, 'target'); writeFileSync(target, 'YmxvYg==');
    symlinkSync(target, join(other, PROMPT_GUIDES_DPAPI_FILE));
    await expect(createProductionPromptGuideKeyProvider({ appDataDir: other, platform: 'win32' }).read())
      .rejects.toMatchObject({ code: 'PROMPT_GUIDES_PATH_UNSAFE' });
  });

  test('DPAPI key data is flushed before readback and a flush failure preserves the add-only blob', async () => {
    const appDataDir = directory();
    const sealed = Buffer.from('synthetic DPAPI ciphertext').toString('base64');
    let unprotects = 0;
    const phases: string[] = [];
    const provider = createProductionPromptGuideKeyProvider({ appDataDir, platform: 'win32', runner: async (_, args) => {
      if (args.at(-1)!.includes('::Protect(')) return { status: 0, stdout: Buffer.from(sealed) };
      unprotects++; return { status: 0, stdout: Buffer.alloc(0) };
    } });
    __setPromptGuideDurabilityFaultForTests(phase => { phases.push(phase); if (phase === 'key-file') throw Error('fixture key flush failure'); });
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
    expect(phases).toEqual(['key-file']); expect(unprotects).toBe(0);
    expect(readFileSync(join(appDataDir, PROMPT_GUIDES_DPAPI_FILE), 'utf8')).toBe(sealed + '\n');
  });

  test('unsupported systems fail closed without commands or plaintext key files', async () => {
    const appDataDir = directory(); let calls = 0;
    const provider = createProductionPromptGuideKeyProvider({ appDataDir, platform: 'linux', runner: async () => { calls++; return { status: 0, stdout: Buffer.alloc(32) }; } });
    await expect(provider.read()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNSUPPORTED' });
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNSUPPORTED' });
    expect(calls).toBe(0);
  });
});

// 2026-12-06: test-started servers with a scratch HOME made the Workroom turn key in the background. There
// `add-generic-password` opens 「Keychain Not Found」 and a 「create your new keychain」 password window and waits for a
// person, and its detached child outlived the server, so the windows piled up (165 such children were found).
describe('a background create never opens a macOS keychain window', () => {
  function keychainRunner(defaultKeychain: { status: number; stdout: string }) {
    let stored: string | null = null;
    const actions: string[] = [];
    const runner: PromptGuideKeyCommandRunner = async (_, args, input) => {
      actions.push(args[0]!);
      if (args[0] === 'default-keychain') return { status: defaultKeychain.status, stdout: Buffer.from(defaultKeychain.stdout) };
      if (args[0] === 'add-generic-password') { stored = input!.toString('utf8').split('\n')[0]!; return { status: 0, stdout: Buffer.alloc(0) }; }
      return stored ? { status: 0, stdout: Buffer.from(stored + '\n') } : { status: 44, stdout: Buffer.alloc(0) };
    };
    return { runner, actions };
  }

  test('with no default keychain it fails as unavailable and never runs the add', async () => {
    for (const answer of [
      { status: 1, stdout: '' },
      { status: 0, stdout: '    "/nonexistent/agentstoz/login.keychain-db"\n' },
      { status: 0, stdout: 'login.keychain-db\n' },
    ]) {
      const { runner, actions } = keychainRunner(answer);
      const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner, backgroundCreate: true });
      await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
      expect(actions).toEqual(['find-generic-password', 'default-keychain']);
    }
  });

  test('with a default keychain it adds as before; an existing key never asks; without the option nothing extra runs', async () => {
    const keychainFile = join(directory(), 'login.keychain-db'); writeFileSync(keychainFile, '');
    const background = keychainRunner({ status: 0, stdout: `    "${keychainFile}"\n` });
    const provider = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner: background.runner, backgroundCreate: true });
    const key = await provider.create(); expect(key.length).toBe(32); key.fill(0);
    expect(background.actions).toEqual(['find-generic-password', 'default-keychain', 'add-generic-password', 'find-generic-password']);
    (await provider.create()).fill(0);
    expect(background.actions.slice(4)).toEqual(['find-generic-password']);
    const plain = keychainRunner({ status: 1, stdout: '' });
    const ordinary = createProductionPromptGuideKeyProvider({ appDataDir: directory(), platform: 'darwin', runner: plain.runner });
    (await ordinary.create()).fill(0);
    expect(plain.actions).toEqual(['find-generic-password', 'add-generic-password', 'find-generic-password']);
  });

  const macTest = process.platform === 'darwin' && existsSync('/usr/bin/security') ? test : test.skip;
  macTest('the real security(1) under a scratch HOME answers at once, and the add is never reached', async () => {
    const home = directory();
    let addAttempted = false;
    const runner: PromptGuideKeyCommandRunner = async (command, args, input) => {
      if (args[0] === 'add-generic-password') { addAttempted = true; throw new Error('the add would open a keychain window'); }
      const child = Bun.spawn([command, ...args], { env: { PATH: '/usr/bin:/bin', HOME: home }, stdin: input ?? 'ignore', stdout: 'pipe', stderr: 'ignore' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000);
      try { const stdout = Buffer.from(await new Response(child.stdout).arrayBuffer()); return { status: await child.exited, stdout }; }
      finally { clearTimeout(timer); }
    };
    const provider = createProductionPromptGuideKeyProvider({ appDataDir: home, platform: 'darwin', runner, backgroundCreate: true, namespace: {
      keychainService: 'com.portmanager.portmanager.scratch-home-test.v1', keychainAccount: 'scratch-home-test', dpapiFile: 'unused.key.dpapi', dpapiEntropy: 'unused' } });
    const started = performance.now();
    await expect(provider.create()).rejects.toMatchObject({ code: 'PROMPT_GUIDES_KEY_UNAVAILABLE' });
    expect(addAttempted).toBe(false);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  const posixTest = process.platform === 'win32' ? test.skip : test;
  posixTest('a key command still running when the process exits goes with it (a detached child was orphaned)', async () => {
    const root = directory(), pidFile = join(root, 'child.pid'), script = join(root, 'exit-while-running.ts');
    const providerPath = new URL('../src/promptGuideKeyProvider.ts', import.meta.url).pathname;
    writeFileSync(script, [
      `import { __promptGuideKeyCommandRunnerForTests as run } from ${JSON.stringify(providerPath)};`,
      `import { existsSync } from 'node:fs';`,
      `void run('/bin/sh', ['-c', 'echo $$ > "$0.tmp" && mv "$0.tmp" "$0"; exec sleep 30', ${JSON.stringify(pidFile)}]);`,
      `while (!existsSync(${JSON.stringify(pidFile)})) await new Promise(resolve => setTimeout(resolve, 20));`,
      `process.exit(0);`,
    ].join('\n'));
    const parent = Bun.spawn([process.execPath, script], { stdout: 'ignore', stderr: 'ignore' });
    expect(await parent.exited).toBe(0);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(pid).toBeGreaterThan(1);
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    try {
      for (let wait = 0; wait < 100 && alive(); wait++) await new Promise(resolve => setTimeout(resolve, 20));
      expect(alive()).toBe(false);
    } finally { if (alive()) process.kill(pid, 'SIGKILL'); }
  });

  test('the Workroom turn store asks for a background create', () => {
    const server = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
    expect(server).toContain('namespace: WORKROOM_TURN_STORE_KEY_NAMESPACE, backgroundCreate: true');
  });
});
