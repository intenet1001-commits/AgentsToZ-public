import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HermesRegisteredAccounts, readHermesAuthList } from '../src/hermesRegisteredAccounts';
import type { CliAccountSummary } from '../src/cliAccountProtocol';

const codex = 'acct_12345678-1234-4234-8234-123456789abc';
const second = 'acct_01234567-2345-4234-8234-123456789abc';
const claude = 'acct_23456789-3456-4234-8234-123456789abc';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-registered-')));
  roots.push(appDataDir);
  const account = (id: string, agent: CliAccountSummary['agent']): CliAccountSummary => ({
    id, agent, label: '등록 계정', authState: 'signed-in', checkedAt: null, loginState: 'idle',
  });
  const accounts = [account(codex, 'codex'), account(second, 'codex'), account(claude, 'claude')];
  const terminal: string[] = [];
  const states = new Map<string, string>();
  const client = new HermesRegisteredAccounts({
    appDataDir, home: "/Users/test'home", executable: () => '/Applications/Hermes Agent.app/hermes',
    omhExecutable: () => '/opt/oh-my-hermes/bin/omh',
    accounts: agent => accounts.filter(row => row.agent === agent), identities: () => ({ [codex]: 'h***@example.com' }),
    async openTerminal(command) { terminal.push(command); return {verified: true}; },
    readAuth: async (_binary, env) => {
      expect(env.CODEX_HOME).toBeUndefined(); expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
      const home = env.HERMES_HOME!;
      expect(readFileSync(join(home, 'config.yaml'), 'utf8')).toContain('adopt_external_logins: false');
      return states.get(home) ?? '';
    },
  });
  const directory = (variant: string, id: string) => join(appDataDir, 'cli-accounts-v1', 'hermes-oauth-v1', `${variant}-${id}`);
  const request = (operation: string, accountId: string = codex, variant = 'codex') => client.handle({ operation, accountId, variant });
  return { client, terminal, accounts, states, directory, request };
}

describe('Hermes registered account links on this Mac', () => {
  test('choosing and opening two Codex accounts uses their own OAuth homes', async () => {
    const {client, terminal, states, directory, request} = fixture();
    const list = await client.handle({ operation: 'registered-list', variant: 'codex' });
    expect(list).toMatchObject({ accounts: [{ id: codex, identity: 'h***@example.com' }, {id: second}] });
    expect(await request('registered-status')).toEqual({ state: 'missing', awaiting: false });
    await expect(request('registered-open')).rejects.toThrow('로그인');
    expect(await request('registered-sign-in')).toMatchObject({ opened: true, awaiting: true });
    expect(await request('registered-sign-in')).toEqual({state: 'missing', awaiting: true});
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toContain(`'HERMES_HOME=${directory('codex', codex)}'`);
    expect(terminal[0]).toContain("'auth' 'add' 'openai-codex' '--type' 'oauth' '--browser'");
    states.set(directory('codex', codex), 'openai-codex (1 credential):\n  #1  do-not-expose oauth id=abc priority=0 manual:loopback_pkce\n');
    expect(await request('registered-status')).toEqual({state: 'usable', awaiting: false});
    expect(await request('registered-open')).toMatchObject({opened: true});
    expect(terminal[1]).toContain("'--provider' 'openai-codex'");
    expect(terminal[1]).not.toContain('do-not-expose');
    expect(await request('registered-status', second)).toEqual({state: 'missing', awaiting: false});
    await request('registered-sign-in', second);
    expect(terminal[2]).toContain(`'HERMES_HOME=${directory('codex', second)}'`);
    expect(terminal[2]).not.toContain(codex);
  });

  test('refuses cross-provider, archived and injected inputs and reports Antigravity honestly', async () => {
    const { client, request, terminal, accounts } = fixture();
    await expect(request('registered-sign-in', claude)).rejects.toThrow('같은 종류');
    await expect(request('registered-sign-in', 'acct_../../foreign')).rejects.toThrow('요청 형식');
    await expect(client.handle({operation: 'registered-sign-in',variant:'codex',accountId:codex,path:'/tmp'})).rejects.toThrow('요청 형식');
    expect(await client.handle({operation:'registered-list',variant:'antigravity'})).toMatchObject({supported:false});
    accounts.shift();
    await expect(request('registered-sign-in')).rejects.toThrow('등록된');
    expect(terminal).toHaveLength(0);
    await request('registered-sign-in', claude, 'claude');
    expect(terminal[0]).toContain("'auth' 'add' 'anthropic' '--type' 'oauth'");
    expect(terminal[0]).not.toContain('--browser');
  });

  test('prepares an omher terminal command only for the selected linked account', async () => {
    const {directory, request, states, terminal} = fixture();
    await expect(request('registered-omher-command')).rejects.toThrow('로그인');
    await request('registered-sign-in');
    states.set(directory('codex', codex), 'openai-codex (1 credential):\n  #1 private-label oauth id=abc priority=0 manual:loopback_pkce\n');
    const result = await request('registered-omher-command') as {state: string; command: string};
    expect(result.state).toBe('usable');
    expect(result.command).toStartWith("'/usr/bin/env' '-i' ");
    expect(result.command).toContain("'HERMES_TUI_PROVIDER=openai-codex'");
    expect(result.command).toContain(`'/opt/oh-my-hermes/bin/omh' '--hermes-home' '${directory('codex', codex)}'`);
    expect(result.command).not.toContain('private-label');
    await expect(request('registered-omher-command', second)).rejects.toThrow('로그인');
    expect(await request('registered-open-omh')).toMatchObject({state: 'usable', opened: true});
    expect(terminal[1]).toBe(result.command);
    await expect(request('registered-open-omh', second)).rejects.toThrow('로그인');
    expect(terminal).toHaveLength(2);
  });

  test('keeps foreign auth files and unsafe fallback settings out of the selected namespace', async () => {
    const { request, terminal, directory } = fixture();
    await request('registered-sign-in');
    const scope = directory('codex', codex);
    const unrelated = join(scope, 'other-oauth');
    writeFileSync(unrelated, 'untouched', { mode: 0o600 });
    symlinkSync(unrelated, join(scope, 'auth.json'));
    await expect(request('registered-status')).rejects.toThrow('접근 권한');
    expect(readFileSync(unrelated, 'utf8')).toBe('untouched');
    writeFileSync(join(scope, 'config.yaml'), 'auth:\n  adopt_external_logins: true\n');
    await expect(request('registered-open')).rejects.toThrow('가져오기');
    expect(terminal).toHaveLength(1);
  });

  test('a nonzero native auth command cannot become an empty account list', async () => {
    await expect(readHermesAuthList('/usr/bin/false', { HOME: tmpdir() })).rejects.toThrow('상태를 묻지 못했습니다');
  });
});
