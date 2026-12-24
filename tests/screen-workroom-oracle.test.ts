import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG,
  SCREEN_WORKROOM_CLI_VERDICT_FLAG,
  type ScreenWorkroomOracleOutcome,
} from '../src/screenWorkroomDirectContracts';
import {
  SCREEN_WORKROOM_ORACLE_CACHE_MS,
  SCREEN_WORKROOM_ORACLE_POLL_MS,
  ScreenWorkroomOracle,
  checkScreenWorkroomCapability,
  runScreenWorkroomCli,
  screenWorkroomSessionDispositions,
  type ScreenWorkroomCliRun,
} from '../src/screenWorkroomOracle';

const vectors = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/screen-workroom-direct-vectors.json'), 'utf8'));
const MAC = '256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0';
const PHONE = 'fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a';
const IPAD = 'e6f39369127579d20d5eacd45990055fcb9d88698929399eb01824fd178d2c97';

function verdict(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1, macFp: MAC, epoch: 7, screenRunning: true, power: 'on', pushReady: true, held: false, canControl: true,
    devices: [{ fp: PHONE, workroom: true, name: '아이폰 13 Pro Max' }, { fp: IPAD, workroom: false, name: '아이패드 mini' }],
    ...overrides,
  });
}

/** A fake Screen CLI: answers by flag, records what it was given. */
function fakeCli(answer: (flag: string, stdin: string) => Awaited<ReturnType<ScreenWorkroomCliRun>>) {
  const calls: Array<{ flag: string; stdin: string; executable: string }> = [];
  const run: ScreenWorkroomCliRun = async input => {
    calls.push({ flag: input.flag, stdin: input.stdin, executable: input.executable });
    return answer(input.flag, input.stdin);
  };
  return { run, calls };
}

const binaryOk = async () => ({ ok: true as const, executable: '/Applications/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen' });

function oracle(run: ScreenWorkroomCliRun, extra: Partial<ConstructorParameters<typeof ScreenWorkroomOracle>[0]> = {}) {
  let now = 1_796_601_600_000;
  const instance = new ScreenWorkroomOracle({ run, checkBinary: binaryOk, now: () => now, autoPoll: false, ...extra });
  return { instance, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe('Screen-registered Workroom oracle (C4)', () => {
  test('parses the shared CLI vector and sends exactly {"v":1} on stdin to --workroom-verdict', async () => {
    const cli = fakeCli(() => ({ exitCode: 0, stdout: vectors.cli.verdictOutput }));
    const { instance } = oracle(cli.run);
    const outcome = await instance.outcome();
    expect(outcome.kind).toBe('verdict');
    if (outcome.kind !== 'verdict') return;
    expect(outcome.verdict.macFp).toBe(MAC);
    expect(outcome.verdict.devices.map(device => device.fp)).toEqual([PHONE, IPAD]);
    expect(cli.calls).toEqual([{ flag: SCREEN_WORKROOM_CLI_VERDICT_FLAG, stdin: '{"v":1}', executable: '/Applications/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen' }]);
    // The flag never carries data: stdin does (no argv secrets).
    expect(cli.calls[0]!.flag.startsWith('--')).toBe(true);
  });

  test('each binary failure is its own unavailable cause and never runs the CLI', async () => {
    for (const cause of ['not-installed', 'signature', 'capability-missing', 'capability-newer'] as const) {
      const cli = fakeCli(() => ({ exitCode: 0, stdout: verdict() }));
      const { instance } = oracle(cli.run, { checkBinary: async () => ({ ok: false, cause }) });
      expect(await instance.outcome()).toMatchObject({ kind: 'unavailable', cause });
      expect(cli.calls.length).toBe(0);
    }
  });

  test('timeout, a non-zero exit, an unknown key and bad JSON are unavailable, never a verdict', async () => {
    const cases: Array<[Awaited<ReturnType<ScreenWorkroomCliRun>>, string]> = [
      ['timeout', 'timeout'],
      [{ exitCode: 1, stdout: verdict() }, 'exit'],
      [{ exitCode: 0, stdout: verdict({ extra: true }) }, 'malformed'],
      [{ exitCode: 0, stdout: verdict({ devices: [{ fp: PHONE, workroom: true, name: 'x', secret: 'y' }] }) }, 'malformed'],
      [{ exitCode: 0, stdout: '{"v":1' }, 'malformed'],
      [{ exitCode: 0, stdout: verdict({ v: 2 }) }, 'malformed'],
      [{ exitCode: 0, stdout: verdict({ devices: [{ fp: PHONE, workroom: true, name: 'a' }, { fp: PHONE, workroom: true, name: 'b' }] }) }, 'malformed'],
    ];
    for (const [answer, cause] of cases) {
      const { instance } = oracle(fakeCli(() => answer).run);
      expect(await instance.outcome()).toMatchObject({ kind: 'unavailable', cause });
    }
  });

  test('a thrown runner is an exit failure, not an escape', async () => {
    const { instance } = oracle(async () => { throw new Error('spawn failed /secret/path'); });
    const outcome = await instance.outcome();
    expect(outcome).toMatchObject({ kind: 'unavailable', cause: 'exit' });
    expect(JSON.stringify(outcome)).not.toContain('secret');
  });

  test('caches an outcome for at most five seconds and shares one run between concurrent callers', async () => {
    expect(SCREEN_WORKROOM_ORACLE_CACHE_MS).toBeLessThanOrEqual(5_000);
    const cli = fakeCli(() => ({ exitCode: 0, stdout: verdict() }));
    const { instance, advance } = oracle(cli.run);
    await Promise.all([instance.outcome(), instance.outcome(), instance.outcome()]);
    expect(cli.calls.length).toBe(1);
    advance(SCREEN_WORKROOM_ORACLE_CACHE_MS - 1);
    await instance.outcome();
    expect(cli.calls.length).toBe(1);
    advance(2);
    await instance.outcome();
    expect(cli.calls.length).toBe(2);
    await instance.outcome({ fresh: true });
    expect(cli.calls.length).toBe(3);
  });

  test('an unavailable outcome is cached too (a missing Screen is not spawned on every request)', async () => {
    let checks = 0;
    const { instance } = oracle(fakeCli(() => ({ exitCode: 0, stdout: verdict() })).run, {
      checkBinary: async () => { checks += 1; return { ok: false, cause: 'not-installed' }; },
    });
    await instance.outcome();
    await instance.outcome();
    expect(checks).toBe(1);
  });

  test('host statement: stdin is the canonical input, signed and refused answers parse, anything else is unavailable', async () => {
    const input = JSON.parse(vectors.cli.hostStatementInput);
    const hostKey = Buffer.from(vectors.keys.hostKeyX963, 'hex').toString('base64url');
    const fields = { clientEph: input.clientEph, nonce: input.nonce, hostEph: input.hostEph, hostId: input.hostId, origin: input.origin,
      issuedAt: input.issuedAt, expiresAt: input.expiresAt, hostKey };
    const signed = fakeCli(() => ({ exitCode: 0, stdout: vectors.cli.hostStatementOutput }));
    const first = oracle(signed.run).instance;
    expect(await first.hostStatement(fields)).toEqual({ kind: 'signed', macFp: MAC, sig: JSON.parse(vectors.cli.hostStatementOutput).sig });
    expect(signed.calls[0]!.flag).toBe(SCREEN_WORKROOM_CLI_HOST_STATEMENT_FLAG);
    expect(signed.calls[0]!.stdin).toBe(vectors.cli.hostStatementInput);

    const refused = oracle(fakeCli(() => ({ exitCode: 3, stdout: vectors.cli.hostStatementRefusal })).run).instance;
    expect(await refused.hostStatement(fields)).toEqual({ kind: 'refused', code: 'no-enabled-phone' });
    // A refusal shape on exit 0, or a signature on exit 3, is not trusted.
    const mixed = oracle(fakeCli(() => ({ exitCode: 0, stdout: vectors.cli.hostStatementRefusal })).run).instance;
    expect(await mixed.hostStatement(fields)).toMatchObject({ kind: 'unavailable', cause: 'malformed' });
    const mixed2 = oracle(fakeCli(() => ({ exitCode: 3, stdout: vectors.cli.hostStatementOutput })).run).instance;
    expect(await mixed2.hostStatement(fields)).toMatchObject({ kind: 'unavailable', cause: 'malformed' });
    const failed = oracle(fakeCli(() => ({ exitCode: 2, stdout: '' })).run).instance;
    expect(await failed.hostStatement(fields)).toMatchObject({ kind: 'unavailable', cause: 'exit' });
    const slow = oracle(fakeCli(() => 'timeout').run).instance;
    expect(await slow.hostStatement(fields)).toMatchObject({ kind: 'unavailable', cause: 'timeout' });
    const extraKey = oracle(fakeCli(() => ({ exitCode: 0, stdout: '{"v":1,"macFp":"' + MAC + '","sig":"' + JSON.parse(vectors.cli.hostStatementOutput).sig + '","x":1}' })).run).instance;
    expect(await extraKey.hostStatement(fields)).toMatchObject({ kind: 'unavailable', cause: 'malformed' });
  });

  test('host statements are never cached: each connection gets its own signature', async () => {
    const input = JSON.parse(vectors.cli.hostStatementInput);
    const hostKey = Buffer.from(vectors.keys.hostKeyX963, 'hex').toString('base64url');
    const cli = fakeCli(() => ({ exitCode: 0, stdout: vectors.cli.hostStatementOutput }));
    const { instance } = oracle(cli.run);
    const fields = { ...input, hostKey };
    delete (fields as Record<string, unknown>).v;
    delete (fields as Record<string, unknown>).hostKeyHash;
    await instance.hostStatement(fields);
    await instance.hostStatement(fields);
    expect(cli.calls.length).toBe(2);
  });

  test('polls every fifteen seconds only while a Screen-bound session exists, and tells subscribers', async () => {
    expect(SCREEN_WORKROOM_ORACLE_POLL_MS).toBe(15_000);
    const timers: Array<{ callback: () => void; delay: number; cleared: boolean }> = [];
    let epoch = 7;
    const cli = fakeCli(() => ({ exitCode: 0, stdout: verdict({ epoch }) }));
    let now = 1_796_601_600_000;
    const instance = new ScreenWorkroomOracle({
      run: cli.run, checkBinary: binaryOk, now: () => now,
      setTimer: (callback, delay) => { const timer = { callback: () => { timer.cleared = true; callback(); }, delay, cleared: false }; timers.push(timer); return timer as never; },
      clearTimer: timer => { (timer as unknown as { cleared: boolean }).cleared = true; },
    });
    const seen: ScreenWorkroomOracleOutcome[] = [];
    instance.subscribe(outcome => { seen.push(outcome); });
    instance.setPolling(false);
    expect(timers.filter(timer => !timer.cleared).length).toBe(0);
    instance.setPolling(true);
    const live = timers.filter(timer => !timer.cleared);
    expect(live.length).toBe(1);
    expect(live[0]!.delay).toBe(SCREEN_WORKROOM_ORACLE_POLL_MS);
    now += SCREEN_WORKROOM_ORACLE_POLL_MS;
    epoch = 8;
    live[0]!.callback();
    await instance.settled();
    expect(seen.length).toBe(1);
    expect(seen[0]).toMatchObject({ kind: 'verdict', verdict: { epoch: 8 } });
    // The next poll is scheduled again while polling stays on.
    expect(timers.filter(timer => !timer.cleared).length).toBe(1);
    instance.setPolling(false);
    expect(timers.filter(timer => !timer.cleared).length).toBe(0);
    instance.dispose();
  });

  test('a poll is a fresh read (never a cached verdict), so an epoch change is seen within one poll', async () => {
    const timers: Array<{ callback: () => void; cleared: boolean }> = [];
    let epoch = 7;
    const cli = fakeCli(() => ({ exitCode: 0, stdout: verdict({ epoch }) }));
    const now = 1_796_601_600_000;
    const instance = new ScreenWorkroomOracle({
      run: cli.run, checkBinary: binaryOk, now: () => now,
      setTimer: callback => { const timer = { callback: () => { timer.cleared = true; callback(); }, cleared: false }; timers.push(timer); return timer as never; },
      clearTimer: timer => { (timer as unknown as { cleared: boolean }).cleared = true; },
    });
    await instance.outcome();
    const seen: number[] = [];
    instance.subscribe(outcome => { if (outcome.kind === 'verdict') seen.push(outcome.verdict.epoch); });
    instance.setPolling(true);
    epoch = 9;
    timers.find(timer => !timer.cleared)!.callback();
    await instance.settled();
    expect(seen).toEqual([9]);
    expect((await instance.outcome()).kind === 'verdict' && ((await instance.outcome()) as { verdict: { epoch: number } }).verdict.epoch).toBe(9);
    instance.dispose();
  });

  test('a subscriber that throws does not stop the others or the poll', async () => {
    const timers: Array<{ callback: () => void; cleared: boolean }> = [];
    const instance = new ScreenWorkroomOracle({
      run: fakeCli(() => ({ exitCode: 0, stdout: verdict() })).run, checkBinary: binaryOk, now: () => 1,
      setTimer: callback => { const timer = { callback: () => { timer.cleared = true; callback(); }, cleared: false }; timers.push(timer); return timer as never; },
      clearTimer: timer => { (timer as unknown as { cleared: boolean }).cleared = true; },
    });
    let reached = false;
    instance.subscribe(() => { throw new Error('boom'); });
    instance.subscribe(() => { reached = true; });
    instance.setPolling(true);
    timers[0]!.callback();
    await instance.settled();
    expect(reached).toBe(true);
    expect(timers.filter(timer => !timer.cleared).length).toBe(1);
    instance.dispose();
  });
});

describe('verdict → disposition for live sessions (C4, the table of §4.4)', () => {
  const at = 1;
  const session = (sessionId: string, deviceFp = PHONE, epoch = 7) => ({ sessionId, deviceFp, macFp: MAC, epoch });
  const outcomeOf = (text: string): ScreenWorkroomOracleOutcome => ({ kind: 'verdict', verdict: JSON.parse(text), at });

  test('an epoch change ends every session', () => {
    const result = screenWorkroomSessionDispositions(outcomeOf(verdict({ epoch: 8 })), [session('a'), session('b', IPAD)]);
    // The iPad is switched off in this verdict, so it hears its own reason first; the phone hears the epoch.
    expect(result.get('a')).toEqual({ kind: 'end', reason: 'epoch-changed', scope: 'all' });
    expect(result.get('b')).toEqual({ kind: 'end', reason: 'not-enabled', scope: 'device' });
  });

  test('a missing row ends that device only; a switched-off row ends that device only', () => {
    const gone = verdict({ devices: [{ fp: IPAD, workroom: true, name: '아이패드 mini' }] });
    const result = screenWorkroomSessionDispositions(outcomeOf(gone), [session('a'), session('b', IPAD)]);
    expect(result.get('a')).toEqual({ kind: 'end', reason: 'not-registered', scope: 'device' });
    expect(result.get('b')).toEqual({ kind: 'open' });
  });

  test('Screen off, waiting, starting, not running or not push-ready pauses; held or no control is read-only', () => {
    const cases: Array<[Record<string, unknown>, unknown]> = [
      [{ power: 'off' }, { kind: 'paused', reason: 'screen-off' }],
      [{ power: 'waiting' }, { kind: 'paused', reason: 'screen-waiting' }],
      [{ power: 'starting' }, { kind: 'paused', reason: 'screen-starting' }],
      [{ screenRunning: false, power: 'off' }, { kind: 'paused', reason: 'screen-not-running' }],
      [{ pushReady: false }, { kind: 'paused', reason: 'safety-not-ready' }],
      [{ held: true }, { kind: 'read-only', reason: 'held' }],
      [{ canControl: false }, { kind: 'read-only', reason: 'held' }],
    ];
    for (const [change, expected] of cases) {
      expect(screenWorkroomSessionDispositions(outcomeOf(verdict(change)), [session('a')]).get('a')).toEqual(expected as never);
    }
  });

  test('an unavailable outcome pauses and never ends', () => {
    for (const cause of ['not-installed', 'signature', 'capability-missing', 'capability-newer', 'timeout', 'exit', 'malformed'] as const) {
      const result = screenWorkroomSessionDispositions({ kind: 'unavailable', cause, at }, [session('a')]).get('a');
      expect(result?.kind).toBe('paused');
    }
  });

  test('a replaced Screen identity ends every session', () => {
    const other = 'a'.repeat(64);
    expect(screenWorkroomSessionDispositions(outcomeOf(verdict({ macFp: other })), [session('a')]).get('a'))
      .toEqual({ kind: 'end', reason: 'mac-changed', scope: 'all' });
  });
});

describe('the real CLI runner and capability check (spawned, no Screen app needed)', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

  function script(body: string): string {
    dir = mkdtempSync(join(tmpdir(), 'screen-oracle-'));
    const path = join(dir, 'fake-screen');
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o700);
    return path;
  }

  test('passes stdin, returns stdout and the exit code', async () => {
    const executable = script('if [ "$1" != "--workroom-verdict" ]; then exit 9; fi\nread line\nprintf "%s" "$line"\nexit 4');
    const result = await runScreenWorkroomCli({ executable, flag: '--workroom-verdict', stdin: '{"v":1}', timeoutMs: 1_500, maxOutputBytes: 1024 });
    expect(result).toEqual({ exitCode: 4, stdout: '{"v":1}' });
  });

  test('a CLI that does not answer within the limit is a timeout', async () => {
    const executable = script('sleep 5');
    const started = Date.now();
    expect(await runScreenWorkroomCli({ executable, flag: '--workroom-verdict', stdin: '{"v":1}', timeoutMs: 200, maxOutputBytes: 1024 })).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  test('output past the limit is cut, so it cannot parse as a verdict', async () => {
    const executable = script('head -c 4096 /dev/zero | tr "\\0" "a"');
    const result = await runScreenWorkroomCli({ executable, flag: '--workroom-verdict', stdin: '{"v":1}', timeoutMs: 1_500, maxOutputBytes: 100 });
    expect(result).not.toBe('timeout');
    if (result === 'timeout') return;
    expect(result.stdout.length).toBeLessThanOrEqual(100);
    expect(result.exitCode).not.toBe(0);
  });

  test('capability values: 1 is current, a larger integer is newer, anything else is missing', () => {
    expect(checkScreenWorkroomCapability('1')).toBe('ok');
    expect(checkScreenWorkroomCapability('1\n')).toBe('ok');
    expect(checkScreenWorkroomCapability('2')).toBe('capability-newer');
    expect(checkScreenWorkroomCapability('17')).toBe('capability-newer');
    expect(checkScreenWorkroomCapability(null)).toBe('capability-missing');
    expect(checkScreenWorkroomCapability('true')).toBe('capability-missing');
    expect(checkScreenWorkroomCapability('0')).toBe('capability-missing');
    expect(checkScreenWorkroomCapability('01')).toBe('capability-missing');
  });
});
