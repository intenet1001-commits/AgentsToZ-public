import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {recordAgentsToZCallReceipt} from '../src/agentstozCallReceipts';
import {CLIPBOARD_COPY_ARGV, type BotLaunchOutcome} from '../src/botConnectionCore';
import {ControlProfileError} from '../src/controlProfileContract';
import {
  createHermesBotConnection, hermesBotProfiles, hermesBotSetupMessage, HERMES_APP_BUNDLE_ID, OMHER_BUNDLE_ID,
} from '../src/hermesBotConnection';
import {hermesBotClientLabel} from '../src/hermesBotClient';
import {hermesBotButton, hermesBotFailureLine} from '../src/HermesBotConnectionRow';

/**
 * Hermes 봇 line (docs/plans/hermes-bot-connect-2026-12-21/PLAN.md). Only a fake HOME and a fake `hermes` CLI: the real
 * ~/.hermes is never read or written here.
 */
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

/** A stand-in for `hermes -p <profile> mcp add <name> --command <cmd>`: logs argv/stdin and saves like Hermes does. */
const FAKE_HERMES = `#!/bin/sh
log="$FAKE_HERMES_LOG"; profile=""; [ "$1" = "-p" ] && { profile="$2"; shift 2; }
answers="$(cat)"
printf '%s|%s|%s\\n' "$profile" "$*" "$(printf '%s' "$answers" | tr '\\n' '/')" >> "$log"
[ "$1 $2" = "mcp add" ] || exit 0
[ -n "$FAKE_HERMES_REFUSE" ] && { echo "  ✗ Failed to connect"; exit 0; }
if [ "$profile" = "default" ]; then home="$FAKE_HOME/.hermes"; else home="$FAKE_HOME/.hermes/profiles/$profile"; fi
printf 'model: test\\nmcp_servers:\\n  %s:\\n    command: %s\\n    enabled: true\\n' "$3" "$5" > "$home/config.yaml"
`;

function fixture(input: {launch?: BotLaunchOutcome; copyExit?: number; apps?: Array<'omher' | 'hermes'>; refuse?: boolean; hermes?: boolean} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'hermes-bot-home-')); dirs.push(home);
  const appData = join(home, 'app-data'), bin = join(home, 'bin'), log = join(home, 'hermes.log');
  mkdirSync(appData, {recursive: true}); mkdirSync(bin);
  const launcher = join(home, '.agentstoz', 'bin', 'agentstoz-use-mcp');
  const hermes = join(bin, 'hermes'); writeFileSync(hermes, FAKE_HERMES); chmodSync(hermes, 0o755); writeFileSync(log, '');
  const profile = (name: string, config: string) => {
    const dir = name === 'default' ? join(home, '.hermes') : join(home, '.hermes', 'profiles', name);
    mkdirSync(dir, {recursive: true}); writeFileSync(join(dir, 'config.yaml'), config); return dir;
  };
  const plists: string[] = (input.apps ?? ['omher']).map(app => app === 'omher' ? '/Applications/omher.app/Contents/Info.plist' : '/Applications/Hermes.app/Contents/Info.plist');
  const copies: string[] = [], launches: string[][] = [], answers: string[] = [];
  const connection = createHermesBotConnection({
    home, appDataDir: appData, launcher, bundledLauncher: '/Applications/AgentsToZ.app/Contents/MacOS/agentstoz-use-mcp',
    hermes: input.hermes === false ? null : hermes, exists: path => plists.includes(path),
    displayName: dir => dir.endsWith('work') ? '업무 봇' : '',
    run: async (argv, cwd, _timeout, stdin) => {
      if (argv[0] === '/usr/bin/plutil') return {stdout: argv.at(-1)!.includes('omher') ? `${OMHER_BUNDLE_ID}\n` : `${HERMES_APP_BUNDLE_ID}\n`, exitCode: 0};
      if (argv.join(' ') === CLIPBOARD_COPY_ARGV.join(' ')) { copies.push(stdin ?? ''); return {stdout: '', exitCode: input.copyExit ?? 0}; }
      if (argv[0] !== hermes) throw new Error(`unexpected ${argv.join(' ')}`);
      answers.push(stdin ?? '');
      const child = Bun.spawn(argv, {cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
        env: {...process.env, FAKE_HOME: home, FAKE_HERMES_LOG: log, ...(input.refuse ? {FAKE_HERMES_REFUSE: '1'} : {})}});
      child.stdin.write(stdin ?? ''); child.stdin.end();
      return {stdout: await new Response(child.stdout).text(), exitCode: await child.exited};
    },
    launch: async argv => { launches.push(argv); return input.launch ?? {kind: 'exited', exitCode: 0}; },
  });
  return {home, appData, launcher, log, profile, connection, copies, launches, answers, hermesCalls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean)};
}

describe('Hermes 봇 connection', () => {
  test('each profile is one bot; links, odd names and folders without a config are not', () => {
    const f = fixture();
    f.profile('default', 'model: a\n');
    f.profile('work', 'model: b\n');
    mkdirSync(join(f.home, '.hermes', 'profiles', 'empty'), {recursive: true});
    f.profile('Upper', 'model: c\n');
    symlinkSync(join(f.home, '.hermes', 'profiles', 'work'), join(f.home, '.hermes', 'profiles', 'linked'));
    expect(hermesBotProfiles(f.home).map(row => row.profile)).toEqual(['default', 'work']);
  });

  test('the state is read from each bot’s own config, and a receipt alone makes 「확인됨」', async () => {
    const f = fixture();
    f.profile('default', 'model: a\n');
    f.profile('work', `mcp_servers:\n  agentstoz_use:\n    command: ${f.launcher}\n    enabled: true\n`);
    f.profile('old', 'mcp_servers:\n  agentstoz_use:\n    command: /Applications/AgentsToZ.app/Contents/MacOS/agentstoz-use-mcp\n    args: []\n');
    f.profile('mine', 'mcp_servers:\n  agentstoz_use:\n    command: /usr/local/bin/something-else\n');
    f.profile('off', `mcp_servers:\n  agentstoz_use:\n    command: ${f.launcher}\n    enabled: false\n`);
    f.profile('broken', 'mcp_servers: [\n');
    const before = await f.connection.status();
    expect(before.app).toBe('omher');
    const byName = Object.fromEntries(before.bots.map(bot => [bot.profile, bot]));
    expect(byName.default).toMatchObject({state: 'ready', entry: 'missing', canConnect: true});
    expect(byName.work).toMatchObject({state: 'ready', entry: 'ready', canConnect: true, displayName: '업무 봇', message: expect.stringContaining('아직 이 봇의 호출이 없습니다')});
    expect(byName.old).toMatchObject({state: 'needs-update', entry: 'outdated', canConnect: true});
    expect(byName.mine).toMatchObject({state: 'unavailable', entry: 'foreign', canConnect: false, message: expect.stringContaining('바꾸지 않았습니다')});
    expect(byName.off).toMatchObject({state: 'unavailable', entry: 'disabled', canConnect: false});
    expect(byName.broken).toMatchObject({state: 'unavailable', entry: 'unreadable', canConnect: false});
    // Reading never runs Hermes.
    expect(f.hermesCalls()).toEqual([]);

    recordAgentsToZCallReceipt(f.appData, hermesBotClientLabel('work'), {at: '2026-12-21T01:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
    recordAgentsToZCallReceipt(f.appData, hermesBotClientLabel('work'), {at: '2026-12-21T01:05:00.000Z', tool: 'agentstoz_use_list_projects', ok: false});
    // A receipt for a bot whose entry is gone says nothing about a connection now.
    recordAgentsToZCallReceipt(f.appData, hermesBotClientLabel('default'), {at: '2026-12-21T01:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
    const after = Object.fromEntries((await f.connection.status()).bots.map(bot => [bot.profile, bot]));
    expect(after.work).toMatchObject({state: 'verified', lastCall: {tool: 'agentstoz_use_get_control_profile'}, lastFailure: {tool: 'agentstoz_use_list_projects'}});
    expect(after.default?.state).toBe('ready');
  });

  test('no Hermes, no launcher or no profile is said plainly and lists nothing', async () => {
    expect(await fixture({hermes: false}).connection.status()).toEqual({bots: [], message: '이 기기에 Hermes가 없습니다. Hermes를 설치한 뒤 상태를 새로고침하세요.'});
    const none = fixture();
    expect((await none.connection.status()).message).toContain('Hermes 봇(프로필)을 찾지 못했습니다');
  });

  test('「이 봇에 연결」 registers through the Hermes CLI for that bot only, then copies one message and brings omher forward', async () => {
    const f = fixture();
    f.profile('default', 'model: a\n');
    const work = f.profile('work', 'model: b\n');
    const other = readFileSync(join(f.home, '.hermes', 'config.yaml'), 'utf8');
    const result = await f.connection.connect('work');
    expect(f.hermesCalls()).toEqual([`work|mcp add agentstoz_use --command ${f.launcher}|`]);
    // One empty answer: «Enable all tools?» takes its default, and a failed probe's «Save anyway?» its default «no».
    expect(f.answers).toEqual(['\n']);
    expect(readFileSync(join(work, 'config.yaml'), 'utf8')).toContain(`command: ${f.launcher}`);
    expect(readFileSync(join(f.home, '.hermes', 'config.yaml'), 'utf8')).toBe(other);
    expect(result).toMatchObject({copied: true, launchVerified: true, registered: true, status: {profile: 'work', state: 'ready', entry: 'ready'}});
    expect(result.message).toContain('연결 글을 복사하고 omher를 열었습니다');
    expect(result.message).toContain('「업무 봇」(work) 봇의 스레드 하나에 붙여 넣고');
    expect(f.copies).toEqual([hermesBotSetupMessage('work')]);
    expect(f.launches).toEqual([['/usr/bin/open', '-b', OMHER_BUNDLE_ID]]);
    // Copying and opening prove nothing: the line stays «ready» until the bot calls.
    expect((await f.connection.status()).bots.find(bot => bot.profile === 'work')?.state).toBe('ready');

    // Already right: Hermes is not asked again; the message is copied again.
    await f.connection.connect('work');
    expect(f.hermesCalls()).toHaveLength(1);
    expect(f.copies).toHaveLength(2);
  });

  test('our outdated entry is rewritten through Hermes with its overwrite answer; another one never is', async () => {
    const f = fixture({apps: ['hermes']});
    f.profile('old', 'mcp_servers:\n  agentstoz_use:\n    command: /Applications/AgentsToZ.app/Contents/MacOS/agentstoz-use-mcp\n');
    const mine = f.profile('mine', 'mcp_servers:\n  agentstoz_use:\n    command: /usr/local/bin/something-else\n');
    const result = await f.connection.connect('old');
    expect(f.hermesCalls()).toEqual([`old|mcp add agentstoz_use --command ${f.launcher}|y`]);
    // Overwrite our own entry: yes; then «Enable all tools?»: the default (all).
    expect(f.answers).toEqual(['y\n\n']);
    expect(result.registered).toBe(true);
    expect(f.launches).toEqual([['/usr/bin/open', '-b', HERMES_APP_BUNDLE_ID]]);
    expect(result.message).toContain('Hermes를 열었습니다');
    const before = readFileSync(join(mine, 'config.yaml'), 'utf8');
    await expect(f.connection.connect('mine')).rejects.toThrow('다른 실행 파일');
    expect(readFileSync(join(mine, 'config.yaml'), 'utf8')).toBe(before);
    expect(f.hermesCalls()).toHaveLength(1);
  });

  test('a registration Hermes did not save copies nothing; a copy that fails opens nothing', async () => {
    const refused = fixture({refuse: true});
    refused.profile('work', 'model: b\n');
    await expect(refused.connection.connect('work')).rejects.toThrow('Hermes가 아젠투지 연결을 저장하지 못했습니다');
    expect(refused.copies).toEqual([]); expect(refused.launches).toEqual([]);

    const noCopy = fixture({copyExit: 1});
    noCopy.profile('work', 'model: b\n');
    await expect(noCopy.connection.connect('work')).rejects.toBeInstanceOf(ControlProfileError);
    expect(noCopy.launches).toEqual([]);
  });

  test('only a listed bot can be connected', async () => {
    const f = fixture();
    f.profile('work', 'model: b\n');
    await expect(f.connection.connect('../../etc')).rejects.toThrow('연결할 Hermes 봇을 고르세요');
    await expect(f.connection.connect('ghost')).rejects.toThrow('찾지 못했습니다');
    expect(f.hermesCalls()).toEqual([]);
  });

  test('an open that is not confirmed is a warning, not a failure', async () => {
    const f = fixture({launch: {kind: 'timeout'}});
    f.profile('work', 'model: b\n');
    const result = await f.connection.connect('work');
    expect(result).toMatchObject({copied: true, launchVerified: false});
    expect(result.warning).toContain('omher 실행 요청을 보냈지만');
  });

  test('the setup message proves the link once and binds a nameless call to this thread', () => {
    const message = hermesBotSetupMessage('work');
    expect(message).toContain('「work」');
    expect(message).toContain('agentstoz_use_get_control_profile');
    expect(message).toContain('profile.state');
    expect(message).toContain('agentstoz_use_resolve_target에 targetAlias 없이 thread');
    expect(message).toContain('HERMES_SESSION_PLATFORM·HERMES_SESSION_CHAT_ID·HERMES_SESSION_THREAD_ID');
    expect(message).toContain('고르지 말고 나에게 물어봐');
    // A gateway started before an app update keeps the old tool schema: the person reloads, the bot does not guess.
    expect(message).toContain('/reload mcp');
    expect(message).toContain('같은 requestId');
    expect(message).not.toMatch(/Mac|맥/);
  });

  test('the line’s button checks only after a copy, until a call newer than it shows; a failure never undoes 「확인됨」', () => {
    const bot = {profile: 'work', state: 'verified', entry: 'ready', canConnect: true, message: '연결 확인됨',
      lastCall: {at: '2026-12-21T01:00:00.000Z', tool: 'agentstoz_use_get_control_profile'}} as const;
    expect(hermesBotButton({...bot}, null)).toEqual({checking: false, label: '다시 연결'});
    expect(hermesBotButton({...bot, state: 'ready', lastCall: undefined}, null).label).toBe('이 봇에 연결');
    expect(hermesBotButton({...bot}, Date.parse('2026-12-21T02:00:00.000Z'))).toEqual({checking: true, label: '연결 확인'});
    expect(hermesBotButton({...bot}, Date.parse('2026-12-21T00:00:00.000Z')).checking).toBe(false);
    expect(hermesBotFailureLine({...bot})).toBeNull();
    expect(hermesBotFailureLine({...bot, lastFailure: {at: '2026-12-21T01:05:00.000Z', tool: 'agentstoz_use_list_projects'}})).toContain('마지막 호출은 실패했습니다 · agentstoz_use_list_projects');
  });
});

test('the installed app reads Hermes bots against the fixed launcher they are registered with, not its bundled path', () => {
  // 4933 (2026-12-22): the status read passed the bundled path, so every bot registered with ~/.agentstoz/bin/agentstoz-use-mcp
  // showed 「예전 경로로 연결돼 있습니다」. The read must not prepare (write) the launcher, but must compare against it.
  const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  const body = source.slice(source.indexOf('function hermesBotConnection('), source.indexOf('async function botAppLaunch('));
  expect(body).toContain('agentsToZUseMcpLauncherPath(homedir())');
  expect(body).toMatch(/!prepareLauncher&&process\.platform!=='win32'&&mcp\.bundled&&existsSync\(fixed\)\?fixed:mcp\.command/);
  expect(body).toContain('launcher,');
  expect(source).toContain("hermesBots:await hermesBotConnection(false).status()");
});
