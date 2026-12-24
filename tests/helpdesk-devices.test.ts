import {describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import announcements from './fixtures/community-announcements.v1.json';
import {normalizeAnnouncementInbox} from '../src/communityAnnouncementContract';
import {HELPDESK_GUIDES} from '../src/helpdeskKnowledge';
import {
  DEVICES_TEST_KEY, devicesTestStep, maskTailnetName, normalizeTailscaleView, readDevicesChoice, readDevicesTest,
  summarizeTailscaleStatus, tailscaleNetworkStep, tailscalePeerStep, writeDevicesTest, type TailscaleState, type TailscaleView,
} from '../src/helpdeskDevices';
import {HelpdeskDevicesHost, tailscaleCliCandidates, tailscaleViewFromRun} from '../src/helpdeskDevicesHost';

// The shape `tailscale status --json` gives on a Mac (keys trimmed; addresses and keys are synthetic).
const status = (patch: Record<string, unknown> = {}) => ({
  BackendState: 'Running', TailscaleIPs: ['100.64.0.10'], CurrentTailnet: {Name: 'owner@example.com', MagicDNSSuffix: 'tail0000.ts.net'},
  Self: {HostName: '1호 MacBook Pro', DNSName: 'one.tail0000.ts.net.', OS: 'macOS', Online: true, UserID: 7, TailscaleIPs: ['100.64.0.10'], PublicKey: 'nodekey:abc'},
  Peer: {
    'nodekey:p1': {HostName: 'cs windows', OS: 'windows', Online: true, UserID: 7, TailscaleIPs: ['100.64.0.11']},
    'nodekey:p2': {HostName: '3호 MacBook', OS: 'macOS', Online: false, UserID: 7, TailscaleIPs: ['100.64.0.12']},
    'nodekey:p3': {HostName: 'colleague-pc', OS: 'windows', Online: true, UserID: 9, TailscaleIPs: ['100.64.0.13']},
    'nodekey:p4': {HostName: 'ci-runner', OS: 'linux', Online: true, UserID: 7, Tags: ['tag:ci'], TailscaleIPs: ['100.64.0.14']},
  },
  ...patch,
});
const viewOf = (state: TailscaleState, patch: Partial<TailscaleView> = {}): TailscaleView =>
  ({state, tailnet: null, self: null, mine: [], others: 0, checkedAt: 1, ...patch});

describe('helpdesk 여러 기기 — Tailscale status summary', () => {
  test('keeps this account\'s devices, online first, and drops addresses, keys and the account email', () => {
    const view = summarizeTailscaleStatus(status(), 42);
    expect(view.state).toBe('running');
    expect(view.self).toEqual({name: '1호 MacBook Pro', os: 'macOS', online: true});
    expect(view.mine).toEqual([{name: 'cs windows', os: 'windows', online: true}, {name: '3호 MacBook', os: 'macOS', online: false}]);
    expect(view.others).toBe(2);
    expect(view.tailnet).toBe('o***@example.com');
    const text = JSON.stringify(view);
    for (const secret of ['100.64.', 'nodekey', 'owner@', 'tail0000']) expect(text).not.toContain(secret);
    expect(normalizeTailscaleView(JSON.parse(text))).toEqual(view);
  });

  test('maps every backend state, and a missing peer map is no devices', () => {
    const states: Record<string, TailscaleState> = {Running: 'running', NeedsLogin: 'needs-login', NeedsMachineAuth: 'needs-approval',
      Stopped: 'stopped', Starting: 'starting', NoState: 'starting', SomethingNew: 'unknown'};
    for (const [backend, state] of Object.entries(states)) expect(summarizeTailscaleStatus(status({BackendState: backend}), 1).state).toBe(state);
    expect(summarizeTailscaleStatus(status({Peer: null}), 1).mine).toEqual([]);
    expect(maskTailnetName('example.github')).toBe('example.github');
  });

  test('an installed Tailscale is never sent to signup — only a device without it may choose to sign up', () => {
    const states: TailscaleState[] = ['not-running', 'needs-login', 'needs-approval', 'stopped', 'starting', 'running', 'unknown'];
    for (const state of states) {
      const step = tailscaleNetworkStep(viewOf(state));
      expect(step.offerSignup).toBe(false);
      expect(step.text).not.toContain('가입하세요');
    }
    expect(tailscaleNetworkStep(viewOf('missing')).offerSignup).toBe(true);
    expect(tailscaleNetworkStep(viewOf('needs-login')).text).toContain('같은 계정으로 로그인');
    expect(tailscaleNetworkStep(viewOf('needs-approval')).openMachines).toBe(true);
    expect(tailscaleNetworkStep(viewOf('running', {self: {name: 'a', os: 'macOS', online: false}})).tone).toBe('todo');
    expect(tailscaleNetworkStep(summarizeTailscaleStatus(status(), 1))).toMatchObject({tone: 'done', text: '이 기기 연결됨 · 네트워크 o***@example.com'});
  });

  test('a peer counts only when this account\'s device is online; another account is pointed out, not counted', () => {
    expect(tailscalePeerStep(viewOf('needs-login')).tone).toBe('wait');
    expect(tailscalePeerStep(summarizeTailscaleStatus(status(), 1))).toEqual({tone: 'done', text: '상대 기기 연결됨 · cs windows(Windows)'});
    expect(tailscalePeerStep(viewOf('running', {mine: [{name: 'b', os: 'windows', online: false}]})).text).toContain('꺼져 있습니다');
    expect(tailscalePeerStep(viewOf('running', {others: 1})).text).toContain('같은 계정으로 로그인했는지');
    expect(tailscalePeerStep(viewOf('running')).tone).toBe('todo');
  });

  test('the screen refuses an answer it cannot read rather than showing it as connected', () => {
    for (const bad of [null, [], {...viewOf('running'), state: 'connected'}, {...viewOf('running'), mine: 'x'}, {...viewOf('running'), others: -1},
      {...viewOf('running'), self: {name: '', os: 'macOS', online: true}}, {...viewOf('running'), checkedAt: 'now'}])
      expect(() => normalizeTailscaleView(bad)).toThrow('기기 연결 상태를 확인하지 못했습니다');
  });
});

describe('helpdesk 여러 기기 — reading this device', () => {
  test('looks for the CLI where each platform installs it', () => {
    expect(tailscaleCliCandidates('darwin')[0]).toBe('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(tailscaleCliCandidates('win32', {ProgramFiles: 'D:\\Programs'})[0]).toContain('Tailscale');
    expect(tailscaleCliCandidates('win32', {ProgramFiles: 'D:\\Programs'})[0]).toEndWith('tailscale.exe');
    expect(tailscaleCliCandidates('linux')).toContain('/usr/bin/tailscale');
  });

  test('takes only the status operation, finds missing / not running / unknown, and shares one read', async () => {
    let runs = 0;
    const host = (exists: boolean, run: () => Promise<{exitCode: number | null; stdout: string; timedOut: boolean}>) =>
      new HelpdeskDevicesHost({candidates: () => ['/fake/tailscale'], exists: () => exists, run: async () => { runs++; return run(); }, now: () => 5});
    for (const bad of [null, {operation: 'devices-up'}, {operation: 'devices-status', extra: 1}, []])
      await expect(host(true, async () => ({exitCode: 0, stdout: '{}', timedOut: false})).handle(bad)).rejects.toThrow();
    expect(runs).toBe(0);
    expect((await host(false, async () => ({exitCode: 0, stdout: '', timedOut: false})).handle({operation: 'devices-status'})).state).toBe('missing');
    expect(runs).toBe(0);
    expect((await host(true, async () => ({exitCode: 1, stdout: 'failed to connect to local Tailscale service', timedOut: false})).handle({operation: 'devices-status'})).state).toBe('not-running');
    expect(tailscaleViewFromRun({exitCode: null, stdout: '', timedOut: true}, 1).state).toBe('unknown');
    expect((await host(true, async () => { throw new Error('spawn failed'); }).handle({operation: 'devices-status'})).state).toBe('unknown');
    runs = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const shared = host(true, async () => { await gate; return {exitCode: 0, stdout: JSON.stringify(status()), timedOut: false}; });
    const both = Promise.all([shared.handle({operation: 'devices-status'}), shared.handle({operation: 'devices-status'})]);
    release();
    const [first, second] = await both;
    expect(runs).toBe(1);
    expect(first).toEqual(second);
    expect(first.mine.length).toBe(2);
  });

  test.skipIf(process.platform === 'win32')('runs the found binary with only `status --json`', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atz-tailscale-'));
    try {
      const cli = join(dir, 'tailscale'), seen = join(dir, 'args');
      writeFileSync(cli, `#!/bin/sh\nprintf '%s ' "$@" > '${seen}'\ncat <<'JSON'\n${JSON.stringify(status())}\nJSON\n`);
      chmodSync(cli, 0o755);
      const view = await new HelpdeskDevicesHost({candidates: () => [join(dir, 'absent'), cli]}).handle({operation: 'devices-status'});
      expect(readFileSync(seen, 'utf8').trim()).toBe('status --json');
      expect(view.state).toBe('running');
      expect(view.mine.map(item => item.name)).toEqual(['cs windows', '3호 MacBook']);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });
});

describe('helpdesk 여러 기기 — AgentsToZ test message', () => {
  const sender = normalizeAnnouncementInbox(announcements.accept['list-sender-with-receipts'].answer);
  const outside = normalizeAnnouncementInbox(announcements.accept['list-outside'].answer);
  const sent = {id: '0d9c8b7a-6f5e-4d3c-9b2a-1f0e9d8c7b6a', text: '[아젠투지 연결 시험]', at: 1, seq: 100};

  test('only a person\'s 「확인」 on the other device completes the step, read from the shared announcement answers', () => {
    expect(devicesTestStep(null, null).tone).toBe('wait');
    expect(devicesTestStep(outside, null).text).toContain('커뮤니티에 입장');
    expect(devicesTestStep(sender, null).tone).toBe('todo');
    expect(devicesTestStep(sender, {...sent, seq: null}).text).toContain('같은 요청으로 결과 확인');
    expect(devicesTestStep(sender, {...sent, seq: 999}).text).toContain('최근 목록에 없습니다');
    expect(devicesTestStep(sender, sent)).toMatchObject({tone: 'done', confirmed: ['3호'], waiting: ['2호']});
    const nobody = {...sender, sent: sender.sent.map(item => ({...item, recipients: item.recipients.map(device => ({...device, confirmedAt: null}))}))};
    expect(devicesTestStep(nobody, sent)).toMatchObject({tone: 'wait', confirmed: [], waiting: ['2호', '3호']});
  });

  test('the unresolved test send survives a reopened helpdesk, and broken storage is no test', () => {
    const items = new Map<string, string>();
    const storage = {getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key)};
    writeDevicesTest(storage, {...sent, seq: null});
    expect(readDevicesTest(storage)).toEqual({...sent, seq: null});
    writeDevicesTest(storage, null);
    expect(readDevicesTest(storage)).toBeNull();
    for (const broken of ['{', JSON.stringify({...sent, id: 'x'}), JSON.stringify({...sent, seq: 0}), JSON.stringify({...sent, text: ''})]) {
      items.set(DEVICES_TEST_KEY, broken);
      expect(readDevicesTest(storage)).toBeNull();
    }
    const throwing = {getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); }};
    expect(readDevicesTest(throwing)).toBeNull();
    expect(readDevicesChoice(throwing)).toBeNull();
    expect(() => writeDevicesTest(throwing, sent)).not.toThrow();
  });

  test('the helpdesk knows the stage, the route reads it, and the app opens 커뮤니티 입장·승인 for it', () => {
    expect(HELPDESK_GUIDES[1].id).toBe('project');
    expect(HELPDESK_GUIDES[6].id).toBe('error');
    expect(HELPDESK_GUIDES.at(-1)).toMatchObject({id: 'devices', action: 'dialogue'});
    expect(HELPDESK_GUIDES.at(-1)!.text).toContain('새로 가입하지 말고');
    const root = join(import.meta.dir, '..');
    const api = readFileSync(join(root, 'api-server.ts'), 'utf8'), app = readFileSync(join(root, 'src/App.tsx'), 'utf8');
    const panel = readFileSync(join(root, 'src/HelpdeskPanel.tsx'), 'utf8');
    expect(api).toContain("operation.startsWith('devices-'))return Response.json({devices:await helpdeskDevicesHost.handle(body)}");
    expect(app).toMatch(/else\s+if\s*\(\s*action\s*===\s*'dialogue'\s*\)\s*\{\s*setShowAgentDialogue\(true\);\s*\}/);
    expect(panel).toContain("['devices','여러 기기']");
    expect(panel).toContain("else if(g.id==='devices')setStage('devices');");
  });
});
