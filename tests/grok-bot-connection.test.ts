import {describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  AGENTSTOZ_CALL_RECEIPTS_FILE, readAgentsToZCallFailure, readAgentsToZCallReceipt, readAgentsToZCallSuccess, recordAgentsToZCallReceipt,
} from '../src/agentstozCallReceipts';
import {
  GROK_BOT_RECHECK, GrokBotConnectionRow, grokBotButton, grokBotCalledSince, grokBotCallSeenSince, grokBotCheckingExtras, grokBotFailureLine, grokBotRecheckStalled,
  grokBotRowShown, repeatGrokBotCheck,
} from '../src/GrokBotConnectionRow';
import type {GrokBotConnectionStatus} from '../src/grokBotConnection';
import {
  CLIPBOARD_COPY_ARGV, createGrokBotConnection, grokBotCeoSetupMessage, grokBotSetupMessage, GROK_BOT_BUNDLE_ID, type GrokBotLaunchOutcome,
} from '../src/grokBotConnection';
import {ControlProfileError} from '../src/controlProfileContract';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const HOME = '/Users/someone';
const LAUNCHER = `${HOME}/.agentstoz/bin/agentstoz-use-mcp`;
const PLIST = '/Applications/Grok Bot.app/Contents/Info.plist';

function fixture(input: {
  plists?: string[]; bundleId?: string; skillOut?: string; launcher?: string | null; appData?: string;
  toolsOut?: string;
  copyExit?: number; launch?: GrokBotLaunchOutcome; deviceName?: string;
  ceoReference?: () => string | null; verifyCeoProfile?: (ref: string) => Promise<void>;
} = {}) {
  const calls: Array<{argv: string[]; cwd: string; stdin?: string}> = [], launches: string[][] = [];
  const connection = createGrokBotConnection({
    home: HOME, appDataDir: input.appData ?? '/nonexistent-app-data', launcher: input.launcher === undefined ? LAUNCHER : input.launcher,
    exists: path => (input.plists ?? [PLIST]).includes(path),
    deviceName: () => input.deviceName ?? '아젠투지 3호',
    ceoReference: input.ceoReference, verifyCeoProfile: input.verifyCeoProfile,
    run: async (argv, cwd, _timeout, stdin) => {
      calls.push({argv, cwd, ...(stdin === undefined ? {} : {stdin})});
      if (argv[0] === '/usr/bin/plutil') return {stdout: `${input.bundleId ?? GROK_BOT_BUNDLE_ID}\n`, exitCode: 0};
      if (argv[1] === 'skill') return {stdout: input.skillOut ?? '# AgentsToZ on this Mac\n...', exitCode: 0};
      if (argv[1] === 'tools' && argv[2] === 'agentstoz_use_ceo_profile') return {stdout: '{"name":"agentstoz_use_ceo_profile"}', exitCode: 0};
      if (argv[1] === 'tools' && argv.length === 2) return {stdout: input.toolsOut ?? '', exitCode: 0};
      if (argv.at(-1) === '/usr/bin/pbcopy') return {stdout: '', exitCode: input.copyExit ?? 0};
      throw new Error(`unexpected ${argv.join(' ')}`);
    },
    launch: async argv => { launches.push(argv); return input.launch ?? {kind: 'exited', exitCode: 0}; },
  });
  return {connection, calls, launches};
}

describe('Grok Bot connection', () => {
  test('the CEO target checks sharing, uses each Mac’s launcher and verifies only its own community’s call', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'grok-ceo-'));
    try {
      let ref = 'a'.repeat(64), allowed = false;
      const checked: string[] = [];
      const f = fixture({appData: dir, ceoReference: () => ref, verifyCeoProfile: async activeRef => {
        checked.push(activeRef);
        if (!allowed) throw new ControlProfileError('USER_PROFILE_COMMUNITY_CONSENT_REQUIRED', 'CEO 프로필 공유를 켜세요.');
      }});
      recordAgentsToZCallReceipt(dir, 'grok-bot', {at: new Date().toISOString(), tool: 'agentstoz_use_get_control_profile', ok: true});
      expect((await f.connection.status()).state).toBe('verified');
      expect((await f.connection.status('ceo')).state).toBe('ready');
      await expect(f.connection.connect('ceo')).rejects.toThrow('공유를 켜세요');
      expect(f.calls.some(call => call.stdin !== undefined)).toBe(false);
      expect(f.launches).toEqual([]);
      allowed = true;
      expect((await f.connection.connect('ceo')).message).toContain('아젠투지 CEO');
      const pasted = f.calls.find(call => call.stdin)?.stdin;
      expect(pasted).toBe(grokBotCeoSetupMessage(ref));
      expect(pasted).toContain('"$HOME/.agentstoz/bin/agentstoz-use-mcp"');
      expect(pasted).toContain(JSON.stringify({operation: 'status', profileRef: ref}));
      expect(pasted).toContain('agentstoz_use_list_projects');
      expect(pasted).toContain('세션 조회가 truncated=true이면 일부만 확인했다고 알려 줘');
      expect(pasted).not.toContain('아젠투지 3호');
      expect(checked).toEqual([ref, ref]);
      recordAgentsToZCallReceipt(dir, 'grok-bot-ceo-'+ref.slice(0,24), {
        at: new Date().toISOString(), tool: 'agentstoz_use_ceo_profile', ok: true,
      });
      expect(await f.connection.status('ceo')).toMatchObject({
        state: 'verified',
        message: '아젠투지 CEO · Grok Bot에서 선임 프로필 읽기 확인',
        lastCall: {tool: 'agentstoz_use_ceo_profile'},
      });
      ref = 'b'.repeat(64);
      expect((await f.connection.status('ceo')).state).toBe('ready');
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });
  test('the setup message answers the URL question and proves the link with one read-only call', () => {
    const message = grokBotSetupMessage(LAUNCHER, '아젠투지 3호');
    expect(message).toContain('URL이 없어');
    expect(message).toContain('"이 컴퓨터에서 실행"');
    expect(message).toContain('"AgentsToZ · 아젠투지 3호" 스킬로 저장');
    expect(message).toContain('같은 이름의 스킬이 있으면 이 내용으로 바꿔');
    expect(message).toContain('기기 이름을 말하지 않고 아젠투지를 부르면 현재 컴퓨터에서 연결이 확인된 스킬로 읽기 전용 조회부터 시작해.');
    expect(message).toContain('# AgentsToZ on 아젠투지 3호');
    expect(message).toContain('이 Mac에서 등록 프로젝트를 찾지 못하면');
    expect(message).toContain('기기 간 읽기 전용 조회부터 사용해');
    expect(message).toContain('대상 기기가 확인된 경우에만 보내');
    expect(message).toContain(`cd / && '${LAUNCHER}' call --client grok-bot agentstoz_use_get_control_profile '{}'`);
    // get_control_profile has no top-level `state`; it is profile.state (ready). A Bot that reads «state» literally finds nothing.
    expect(message).toContain('결과 JSON의 profile.state만 알려줘');
    expect(message).not.toContain('결과 JSON의 state만');
    expect(message).toContain(`cd / && '${LAUNCHER}' call --client grok-bot <tool> '<JSON arguments>'`);
    // The label-only reprint names no Mac, so this Mac-named skill says so and is never replaced by it (2026-11-08 review).
    expect(message).toContain(`cd / && '${LAUNCHER}' skill --client grok-bot prints these instructions without the Mac name "아젠투지 3호". Never save that over this skill`);
    expect(message).not.toContain('prints these instructions again');
    // The rules that stop a Bot acting on its own travel with it.
    for (const rule of ['agentstoz_use_prepare_agent_launch', 'Never send again a request whose outcome is unknown', 'Slack, email, X, a webhook',
      'agentstoz_use_submit_ops_request']) {
      expect(message).toContain(rule);
    }
  });

  test('no Grok Bot app, or one with another bundle id, is unavailable and spawns no launcher', async () => {
    const none = fixture({plists: []});
    expect((await none.connection.status()).state).toBe('unavailable');
    expect(none.calls).toEqual([]);

    const other = fixture({bundleId: 'com.example.grok'});
    expect(await other.connection.status()).toEqual({state: 'unavailable', message: '이 Mac에 Grok Bot 앱을 설치한 뒤 상태를 새로고침하세요.'});
    expect(other.calls.some(call => call.argv[1] === 'skill')).toBe(false);

    const userApps = fixture({plists: [`${HOME}/Applications/Grok Bot.app/Contents/Info.plist`]});
    expect((await userApps.connection.status()).state).toBe('ready');

    expect((await fixture({launcher: null}).connection.status()).state).toBe('unavailable');
  });

  test('an installed launcher that does not know the bridge asks for an update', async () => {
    // An older server ignores `skill`, reads an empty stdin and exits 0 with nothing on stdout.
    const old = fixture({skillOut: ''});
    expect(await old.connection.status()).toEqual({state:'needs-update',message:'아젠투지 앱을 업데이트한 뒤 연결을 확인하세요.'});
    const skillCall = old.calls.find(call => call.argv[1] === 'skill')!;
    expect(skillCall).toEqual({argv: [LAUNCHER, 'skill'], cwd: '/'});
    await expect(old.connection.connect()).rejects.toBeInstanceOf(ControlProfileError);
  });

  test('reports complete installed project routes independently for the device and CEO skill', async () => {
    const toolList = (...names: string[]) => names.map(name => `agentstoz_use_${name}\tDescription\n`).join('');
    const tools = toolList('get_control_profile');
    const local = toolList('list_projects', 'resolve_target', 'managed_sessions');
    const workroom = toolList('list_workroom_sessions', 'send_workroom_instruction', 'wait_workroom_session', 'read_workroom_session');
    const ops = toolList('list_ops_devices', 'submit_ops_request', 'wait_ops_request');
    const older = fixture({toolsOut: tools + local + workroom + ops + toolList('team_remote_devices', 'team_remote_projects')});
    expect((await older.connection.status()).projectTools).toEqual({
      localSessions: true, workroomFollowup: true, externalFollowup: false, remoteProjects: true, remoteOps: false,
    });
    const current = fixture({ceoReference: () => 'a'.repeat(64), toolsOut: tools + local + workroom + ops +
      toolList('get_ops_request_result', 'managed_session_followup', 'find_project_devices')});
    const all = {localSessions: true, workroomFollowup: true, externalFollowup: true, remoteProjects: true, remoteOps: true};
    expect((await current.connection.status()).projectTools).toEqual(all);
    expect((await current.connection.status('ceo')).projectTools).toEqual(all);

    const incomplete = fixture({toolsOut: tools + ops + toolList('managed_session_followup', 'team_remote_projects')});
    expect((await incomplete.connection.status()).projectTools).toEqual({
      localSessions: false, workroomFollowup: false, externalFollowup: false, remoteProjects: false, remoteOps: false,
    });
    expect(await fixture().connection.status()).not.toHaveProperty('projectTools');
  });

  test('ready until Grok Bot really calls; a failed call does not count', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'grok-bot-connection-'));
    try {
      expect((await fixture({appData}).connection.status()).state).toBe('ready');
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-07T01:00:00.000Z', tool: 'agentstoz_use_list_projects', ok: false});
      expect((await fixture({appData}).connection.status()).state).toBe('ready');
      recordAgentsToZCallReceipt(appData, 'other-agent', {at: '2026-11-07T01:01:00.000Z', tool: 'agentstoz_use_list_projects', ok: true});
      expect((await fixture({appData}).connection.status()).state).toBe('ready');
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-07T01:02:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
      expect(await fixture({appData}).connection.status()).toEqual({
        state: 'verified', message: '아젠투지 3호 · Grok Bot 호출 성공 기록 · agentstoz_use_get_control_profile', deviceName: '아젠투지 3호',
        lastCall: {at: '2026-11-07T01:02:00.000Z', tool: 'agentstoz_use_get_control_profile'},
      });
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  // Regression (2026-11-08 audit): one tool error after a verified call turned the line back into «아직 호출이 없습니다»
  // and the button into «Grok Bot에 연결» — the opposite lie of «설정은 연결이 아니다».
  test('a failed call never erases a verified call; it shows as its own line until a newer success', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'grok-bot-connection-'));
    try {
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-07T11:52:11.609Z', tool: 'agentstoz_use_computer_session', ok: true});
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_resolve_target', ok: false});
      const status = await fixture({appData}).connection.status();
      expect(status).toEqual({
        state: 'verified', message: '아젠투지 3호 · Grok Bot 호출 성공 기록 · agentstoz_use_computer_session', deviceName: '아젠투지 3호',
        lastCall: {at: '2026-11-07T11:52:11.609Z', tool: 'agentstoz_use_computer_session'},
        lastFailure: {at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_resolve_target'},
      });
      const line = grokBotFailureLine(status)!;
      expect(line).toContain('마지막 호출은 실패했습니다');
      expect(line).toContain('agentstoz_use_resolve_target');
      expect(line).toContain('Grok Bot의 답에서 오류를 확인하세요');

      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-08T03:05:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
      const again = await fixture({appData}).connection.status();
      expect(again.state).toBe('verified');
      expect(again.lastCall?.tool).toBe('agentstoz_use_get_control_profile');
      expect(again).not.toHaveProperty('lastFailure');
      expect(grokBotFailureLine(again)).toBeNull();
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  test('calls that only failed say so — never «아직 호출이 없습니다»', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'grok-bot-connection-'));
    try {
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_list_projects', ok: false});
      const status = await fixture({appData}).connection.status();
      expect(status.state).toBe('ready');
      expect(status.message).not.toContain('호출이 없습니다');
      expect(status.message).toContain('Grok Bot이 불렀지만 아직 성공하지 못했습니다');
      expect(status.lastFailure).toEqual({at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_list_projects'});
      expect(grokBotFailureLine(status)).toContain('agentstoz_use_list_projects');
      // A file an older app wrote (the failure in `clients`, no `failures`) reads the same way.
      writeFileSync(join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE), JSON.stringify({version: 1, clients: {
        'grok-bot': {at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_list_projects', ok: false}}}));
      expect((await fixture({appData}).connection.status()).lastFailure).toEqual({at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_list_projects'});
      expect(grokBotFailureLine({state: 'ready', message: 'x'})).toBeNull();
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  test('connect copies the exact setup message, then opens Grok Bot by bundle id', async () => {
    const f = fixture();
    const result = await f.connection.connect();
    expect(result.copied).toBe(true);
    expect(result.launchVerified).toBe(true);
    expect(result.message).toContain('붙여 넣고(⌘V)');
    expect(result.message).toContain('매번 묻기');
    const copy = f.calls.find(call => call.argv.at(-1) === '/usr/bin/pbcopy')!;
    expect(copy.stdin).toBe(grokBotSetupMessage(LAUNCHER, '아젠투지 3호'));
    expect(copy.argv).toEqual([...CLIPBOARD_COPY_ARGV]);
    expect(result.message).toContain('「AgentsToZ · 아젠투지 3호」 스킬');
    expect(f.launches).toEqual([['/usr/bin/open', '-b', GROK_BOT_BUNDLE_ID]]);
  });

  test('each Mac gets its own skill; an unusable or default name falls back and says so', async () => {
    const other = fixture({deviceName: '아젠투지 1호'});
    await other.connection.connect();
    expect(other.calls.find(call => call.argv.at(-1) === '/usr/bin/pbcopy')!.stdin).toContain('"AgentsToZ · 아젠투지 1호" 스킬로 저장');
    for (const deviceName of ['a"b', '', '이 Mac의 AgentsToZ']) {
      const status = await fixture({deviceName}).connection.status();
      expect(status.deviceName).toBe('이 Mac의 AgentsToZ');
      expect(status.message).toContain('기기 이름을 정해 두면');
    }
  });

  test('a failed copy opens nothing; an open that is slow or fails is said, the copy still stands', async () => {
    const noCopy = fixture({copyExit: 1});
    await expect(noCopy.connection.connect()).rejects.toThrow('복사하지 못했습니다');
    expect(noCopy.launches).toEqual([]);

    const slow = await fixture({launch: {kind: 'timeout'}}).connection.connect();
    expect(slow).toMatchObject({copied: true, launchVerified: false});
    expect(slow.warning).toContain('제때 확인하지 못했습니다');

    const failed = await fixture({launch: {kind: 'exited', exitCode: 1}}).connection.connect();
    expect(failed).toMatchObject({copied: true, launchVerified: false});
    expect(failed.warning).toContain('열지 못했습니다');
  });

  // Without this, a Dock-opened app copies in Mac Roman and Grok Bot receives mojibake. Checked with `locale`, not the
  // real clipboard, so the test never overwrites what the person copied.
  test.skipIf(process.platform !== 'darwin')('the copy runs in UTF-8 even when the app started with no locale at all', () => {
    const probe = Bun.spawnSync([...CLIPBOARD_COPY_ARGV.slice(0, -1), '/usr/bin/locale'], {env: {}, cwd: '/'});
    expect(probe.exitCode).toBe(0);
    expect(probe.stdout.toString()).toContain('LC_CTYPE="en_US.UTF-8"');
    const bare = Bun.spawnSync(['/usr/bin/locale'], {env: {}, cwd: '/'});
    expect(bare.stdout.toString()).toContain('LC_CTYPE="C"');
  });
});

// Regression (2026-11-08 audit, 3호): on a row that was already 「확인됨」, 「다시 연결」 handed back the status from before
// the copy, so the button stayed 「다시 연결」 — pressing it only copied again — and yesterday's receipt hid whether the
// Bot's new check ever arrived. Now the row remembers when it connected and checks until a call at or after that time.
describe('Grok Bot row after 「다시 연결」', () => {
  const connectedAt = Date.parse('2026-11-08T03:00:00.000Z');
  const verified = (at: string): GrokBotConnectionStatus => ({state: 'verified', message: '아젠투지 3호 · Grok Bot 호출 성공 기록 · x', lastCall: {at, tool: 'x'}});
  const ready: GrokBotConnectionStatus = {state: 'ready', message: '아젠투지 3호 · 연결 준비됨'};

  test('a verified row keeps checking until a call newer than the connect shows', () => {
    const old = verified('2026-11-07T11:52:11.609Z');
    expect(grokBotButton(old, null)).toEqual({checking: false, label: '다시 연결'});
    expect(grokBotButton(old, connectedAt)).toEqual({checking: true, label: '연결 확인'});
    expect(grokBotCalledSince(old, connectedAt)).toBe(false);
    const fresh = verified('2026-11-08T03:00:05.000Z');
    expect(grokBotCalledSince(fresh, connectedAt)).toBe(true);
    expect(grokBotButton(fresh, connectedAt)).toEqual({checking: false, label: '다시 연결'});
  });

  test('a ready row checks after the copy and connects before it; a failure or a bad time is not a new call', () => {
    expect(grokBotButton(ready, null)).toEqual({checking: false, label: 'Grok Bot에 연결'});
    expect(grokBotButton(null, null)).toEqual({checking: false, label: 'Grok Bot에 연결'});
    expect(grokBotButton(ready, connectedAt)).toEqual({checking: true, label: '연결 확인'});
    expect(grokBotCalledSince({...ready, lastFailure: {at: '2026-11-08T03:00:05.000Z', tool: 'x'}}, connectedAt)).toBe(false);
    expect(grokBotCalledSince(verified('not a time'), connectedAt)).toBe(false);
    expect(grokBotCalledSince(null, connectedAt)).toBe(false);
  });

  // Regression (2026-11-08 review): when the Bot's new check failed, 「연결 확인」 said «아직 새 호출이 없습니다» right next to
  // «마지막 호출은 실패했습니다» — the «no call» lie the failure line was made to end. A new failed call is a new call: it
  // keeps the button on 「연결 확인」 (it is not a success) but never shows the «no new call» hint.
  test('a failed call after the connect is a new call for the hint, though not a success for the button', () => {
    const old = verified('2026-11-07T11:52:11.609Z');
    const failedNow = {at: '2026-11-08T03:00:05.000Z', tool: 'agentstoz_use_get_control_profile'};
    expect(grokBotCallSeenSince(old, connectedAt)).toBe(false);
    expect(grokBotCallSeenSince({...old, lastFailure: failedNow}, connectedAt)).toBe(true);
    expect(grokBotButton({...old, lastFailure: failedNow}, connectedAt)).toEqual({checking: true, label: '연결 확인'});
    expect(grokBotCallSeenSince({...ready, lastFailure: failedNow}, connectedAt)).toBe(true);
    expect(grokBotCallSeenSince({...old, lastFailure: {at: '2026-11-07T12:00:00.000Z', tool: 'x'}}, connectedAt)).toBe(false);
    expect(grokBotCallSeenSince(verified('2026-11-08T03:00:05.000Z'), connectedAt)).toBe(true);
    // A ready row never carries a success, whatever its lastCall says; a bad time is no call.
    expect(grokBotCallSeenSince({...ready, lastCall: {at: '2026-11-08T03:00:05.000Z', tool: 'x'}}, connectedAt)).toBe(false);
    expect(grokBotCallSeenSince({...ready, lastFailure: {at: 'not a time', tool: 'x'}}, connectedAt)).toBe(false);
    expect(grokBotCallSeenSince(null, connectedAt)).toBe(false);
    expect(grokBotCallSeenSince({...old, lastFailure: failedNow}, null)).toBe(false);
    // The row asks this when it draws the hint, after a check found no new success (a later re-read may bring the failure).
    expect(grokBotCheckingExtras({...old, lastFailure: failedNow}, connectedAt, true)).toEqual({hint: false, copyAgain: true});
    expect(grokBotCheckingExtras(old, connectedAt, true)).toEqual({hint: true, copyAgain: true});
  });

  // Regression (2026-11-08 review, fixed 2026-11-09): after 「다시 연결」, a Bot that never called back left the row on
  // 「연결 확인」 with no way to copy the setup message again — only folding the section (or closing 아젠투지 설정 when the AI
  // list could not be read) did. A check that finds no new success now offers 「연결 글 다시 복사」, and 「확인됨」 stays.
  test('a check that finds no new success offers the copy again; a new success or no check yet does not', () => {
    const old = verified('2026-11-07T11:52:11.609Z');
    // Right after the copy the row only checks: one button, no second one yet.
    expect(grokBotCheckingExtras(old, connectedAt, false)).toEqual({hint: false, copyAgain: false});
    // The person's 「연결 확인」, or the end of the automatic re-read, found nothing new.
    expect(grokBotCheckingExtras(old, connectedAt, true)).toEqual({hint: true, copyAgain: true});
    expect(grokBotCheckingExtras(ready, connectedAt, true)).toEqual({hint: true, copyAgain: true});
    expect(grokBotButton(old, connectedAt)).toEqual({checking: true, label: '연결 확인'});
    // The new check arrived: the row is done and offers neither.
    expect(grokBotCheckingExtras(verified('2026-11-08T03:00:05.000Z'), connectedAt, true)).toEqual({hint: false, copyAgain: false});
    // Before any copy there is nothing to copy again — the main button is the copy.
    expect(grokBotCheckingExtras(old, null, true)).toEqual({hint: false, copyAgain: false});
    expect(grokBotCheckingExtras(null, null, true)).toEqual({hint: false, copyAgain: false});

    const row = readFileSync(new URL('../src/GrokBotConnectionRow.tsx', import.meta.url), 'utf8');
    // Stalled = a check found no new *success*: a new failure still offers the copy (its hint is hidden by the helper).
    expect(row).toContain('setWaiting(connectedAt!==null&&next!==null&&!grokBotCalledSince(next,connectedAt))');
    // The bounded automatic re-read ending without a success is a check too — but not when it was stopped (fold, new copy),
    // and not when its last read failed (grokBotRecheckStalled).
    expect(row).toContain('.then(found=>{if(alive.current&&grokBotRecheckStalled({found,stopped:controller.signal.aborted,last}))setWaiting(true);})');
    expect(row).toContain('extras=grokBotCheckingExtras(status,connectedAt,waiting)');
    expect(row).toContain('{extras.hint&&<p role="status"');
    expect(row).toMatch(/\{extras\.copyAgain&&<button [^>]*data-testid="control-profile-grok-bot-copy-again" disabled=\{busy\|\|!usable\} onClick=\{\(\)=>void connect\(\)\}>연결 글 다시 복사<\/button>\}/);
    // A copy that works starts a new wait; one that fails keeps the copy again in reach.
    expect(row).toContain('if(r.status)setStatus(r.status);setWaiting(false);setConnectedAt(startedAt);');
    expect(row).not.toContain("setProblem('');setWaiting(false);");
  });

  // Review (2026-11-09): the end of the automatic re-read said «아직 새 호출이 없습니다» even when its last read had failed,
  // next to «연결 상태를 읽지 못했습니다» — a failed 「연결 확인」 never claims that (`next!==null`). The end counts as a check
  // only when the re-read ran to its limit and its last read answered; otherwise the read problem asks for 「연결 확인」.
  test('the automatic re-read ends as a check only when it ran out with its last read answered', () => {
    const old = verified('2026-11-07T11:52:11.609Z');
    expect(grokBotRecheckStalled({found: false, stopped: false, last: old})).toBe(true);
    expect(grokBotRecheckStalled({found: false, stopped: false, last: ready})).toBe(true);
    // The last read failed (read() answers null): nothing new is known, so no stall and no «no new call».
    expect(grokBotRecheckStalled({found: false, stopped: false, last: null})).toBe(false);
    // Stopped by a fold, an unmount or a new copy: no check happened.
    expect(grokBotRecheckStalled({found: false, stopped: true, last: old})).toBe(false);
    expect(grokBotRecheckStalled({found: true, stopped: false, last: verified('2026-11-08T03:00:05.000Z')})).toBe(false);
    const row = readFileSync(new URL('../src/GrokBotConnectionRow.tsx', import.meta.url), 'utf8');
    // Each round keeps what its read answered — a failed read leaves null, not the status from an earlier round.
    expect(row).toContain('grokBotCalledSince(last=await read(signal),connectedAt)');
  });

  test('the re-read runs on an interval, stops at the first new call, at its limit, or when the row goes away', async () => {
    expect(GROK_BOT_RECHECK.intervalMs).toBeGreaterThanOrEqual(5_000);
    expect(GROK_BOT_RECHECK.forMs).toBeLessThanOrEqual(180_000);
    let clock = 0;
    const sleeps: number[] = [];
    const sleep = async (ms: number) => { sleeps.push(ms); clock += ms; };
    const now = () => clock;
    const options = {intervalMs: 5_000, forMs: 20_000, readTimeoutMs: 1_000, sleep, now};

    let reads = 0;
    expect(await repeatGrokBotCheck(async () => ++reads === 3, {...options, signal: new AbortController().signal})).toBe(true);
    expect(reads).toBe(3);
    expect(sleeps).toEqual([5_000, 5_000, 5_000]);

    clock = 0; reads = 0;
    expect(await repeatGrokBotCheck(async () => { reads++; return false; }, {...options, signal: new AbortController().signal})).toBe(false);
    expect(reads).toBe(4);

    // A read that throws is only one round; the next round reads again.
    clock = 0; reads = 0;
    expect(await repeatGrokBotCheck(async () => { if (++reads === 1) throw new Error('offline'); return true; }, {...options, signal: new AbortController().signal})).toBe(true);
    expect(reads).toBe(2);

    // Unmount: the running read sees its signal abort and no further round starts.
    clock = 0; reads = 0;
    const row = new AbortController();
    let seen: AbortSignal | null = null;
    expect(await repeatGrokBotCheck(async signal => { reads++; seen = signal; row.abort(); return false; }, {...options, signal: row.signal})).toBe(false);
    expect(reads).toBe(1);
    expect(seen!.aborted).toBe(true);
  });

  test('the row first draws one status line and one disabled button while it reads', () => {
    const html = renderToStaticMarkup(createElement(GrokBotConnectionRow, {request: async () => ({})}));
    expect(html).toContain('data-testid="control-profile-grok-bot-status">확인 중…</p>');
    expect(html).toMatch(/data-testid="control-profile-grok-bot-button" disabled="">Grok Bot에 연결<\/button>/);
    expect(html).not.toContain('control-profile-grok-bot-failure');
    expect(html).not.toContain('control-profile-grok-bot-waiting');
  });

  test('the row uses the connect time and re-reads instead of trusting the status from before the copy', () => {
    const row = readFileSync(new URL('../src/GrokBotConnectionRow.tsx', import.meta.url), 'utf8');
    expect(row).toContain('const startedAt=Date.now()');
    expect(row).toContain('setConnectedAt(startedAt)');
    expect(row).toContain('repeatGrokBotCheck(async signal=>grokBotCalledSince(last=await read(signal),connectedAt)');
    expect(row).toContain('grokBotButton(status,connectedAt)');
    expect(row).not.toContain("sent&&status?.state!=='verified'");
  });
});

// Regression (2026-11-08 audit): the row was drawn only inside the opened 「AI 연결 (MCP)」, but a failed (or empty)
// AI-connection read leaves that section with nothing to fold — so it never opened and Grok Bot's line vanished,
// although it does not depend on that list at all.
describe('Grok Bot row in 「AI 연결 (MCP)」', () => {
  test('drawn when the section is open, or when the AI list failed or is empty; not while the list is still read', () => {
    expect(grokBotRowShown({open: true, read: 'read', count: 4})).toBe(true);
    expect(grokBotRowShown({open: false, read: 'read', count: 4})).toBe(false);
    expect(grokBotRowShown({open: false, read: 'failed', count: 0})).toBe(true);
    expect(grokBotRowShown({open: false, read: 'read', count: 0})).toBe(true);
    expect(grokBotRowShown({open: false, read: 'reading', count: 0})).toBe(false);
  });

  test('the panel draws the row through that rule', () => {
    const panel = readFileSync(new URL('../src/ControlProfilePanel.tsx', import.meta.url), 'utf8');
    expect(panel).toContain('{grokBotRowShown({open:details.connections,read:connectionsRead,count:connections.length})&&<GrokBotConnectionRow request={requestControlProfile}/>}');
    expect(panel).not.toContain('{details.connections&&<GrokBotConnectionRow');
  });
});

describe('AgentsToZ call receipts', () => {
  test('one newest receipt per label, private to this user, without arguments', () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-receipts-'));
    try {
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toBeNull();
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-07T01:00:00.000Z', tool: 'agentstoz_use_list_projects', ok: true});
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-11-07T02:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual({at: '2026-11-07T02:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
      const path = join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')).clients)).toEqual(['grok-bot']);
      for (let i = 0; i < 40; i++) {
        recordAgentsToZCallReceipt(appData, `agent-${i}`, {at: new Date(Date.UTC(2026, 10, 7, 3, i)).toISOString(), tool: 'agentstoz_use_list_projects', ok: true});
      }
      // 32 labels since Hermes bots share the file (2026-12-21; it was 16).
      expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')).clients)).toHaveLength(32);
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toBeNull();
      expect(() => recordAgentsToZCallReceipt(appData, 'Grok Bot', {at: '2026-11-07T01:00:00.000Z', tool: 'x', ok: true})).toThrow();
      expect(() => recordAgentsToZCallReceipt(appData, 'grok-bot', {at: 'yesterday', tool: 'x', ok: true})).toThrow();
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  test('a failure keeps the last success; the failure stays beside it until a newer success clears it', () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-receipts-'));
    try {
      const path = join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE);
      const success = {at: '2026-11-07T01:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true};
      const failure = {at: '2026-11-07T02:00:00.000Z', tool: 'agentstoz_use_resolve_target', ok: false};
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toBeNull();
      recordAgentsToZCallReceipt(appData, 'grok-bot', success);
      recordAgentsToZCallReceipt(appData, 'grok-bot', failure);
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual(success);
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toEqual(failure);
      // The format an older app reads is unchanged: `clients` still holds three-key receipts.
      const file = JSON.parse(readFileSync(path, 'utf8'));
      expect(file.version).toBe(1);
      expect(file.clients).toEqual({'grok-bot': success});
      expect(file.failures).toEqual({'grok-bot': failure});
      const later = {at: '2026-11-07T03:00:00.000Z', tool: 'agentstoz_use_list_projects', ok: true};
      recordAgentsToZCallReceipt(appData, 'grok-bot', later);
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual(later);
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toBeNull();
      expect(JSON.parse(readFileSync(path, 'utf8'))).not.toHaveProperty('failures');
      // A label that never succeeded keeps its last call in `clients`, as before.
      recordAgentsToZCallReceipt(appData, 'other-agent', failure);
      expect(readAgentsToZCallReceipt(appData, 'other-agent')).toEqual(failure);
      expect(readAgentsToZCallFailure(appData, 'other-agent')).toEqual(failure);
      // A damaged failures map never hides the receipts.
      writeFileSync(path, JSON.stringify({version: 1, clients: {'grok-bot': success}, failures: {'grok-bot': {...failure, ok: true}}}));
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual(success);
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toBeNull();
      writeFileSync(path, JSON.stringify({version: 1, clients: {'grok-bot': success}, failures: []}));
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual(success);
      // Past 32 labels a dropped label's failure goes with it.
      recordAgentsToZCallReceipt(appData, 'grok-bot', failure);
      for (let i = 0; i < 40; i++) {
        recordAgentsToZCallReceipt(appData, `agent-${i}`, {at: new Date(Date.UTC(2026, 10, 7, 4, i)).toISOString(), tool: 'agentstoz_use_list_projects', ok: true});
      }
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toBeNull();
      expect(JSON.parse(readFileSync(path, 'utf8'))).not.toHaveProperty('failures');
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  // Review gap (2026-11-08): only a hand-edited file or two calls writing at once can leave a failure older than the kept
  // success, or a failure for a label `clients` no longer has. Reading drops both, so an old error never reappears under
  // 「확인됨」 — and the next write does not carry it forward.
  test('a failure older than the kept success, or beside no receipt, is dropped when reading and when writing next', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-receipts-'));
    try {
      const path = join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE);
      const success = {at: '2026-11-08T03:05:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true};
      const stale = {at: '2026-11-08T03:00:00.000Z', tool: 'agentstoz_use_resolve_target', ok: false};
      const orphan = {at: '2026-11-08T03:10:00.000Z', tool: 'agentstoz_use_list_projects', ok: false};
      writeFileSync(path, JSON.stringify({version: 1, clients: {'grok-bot': success}, failures: {'grok-bot': stale, 'gone-agent': orphan}}));
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toEqual(success);
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toBeNull();
      expect(readAgentsToZCallFailure(appData, 'gone-agent')).toBeNull();
      expect(readAgentsToZCallReceipt(appData, 'gone-agent')).toBeNull();
      // The Grok Bot line reads the same file: verified, no failure line.
      const status = await fixture({appData}).connection.status();
      expect(status.state).toBe('verified');
      expect(status).not.toHaveProperty('lastFailure');
      expect(grokBotFailureLine(status)).toBeNull();
      // A failure at the very time of the success is not older than it, so it stays.
      writeFileSync(path, JSON.stringify({version: 1, clients: {'grok-bot': success}, failures: {'grok-bot': {...stale, at: success.at}}}));
      expect(readAgentsToZCallFailure(appData, 'grok-bot')).toEqual({...stale, at: success.at});
      // Writing another label's call keeps the success and does not bring the dropped failures back.
      writeFileSync(path, JSON.stringify({version: 1, clients: {'grok-bot': success}, failures: {'grok-bot': stale, 'gone-agent': orphan}}));
      recordAgentsToZCallReceipt(appData, 'other-agent', {at: '2026-11-08T03:20:00.000Z', tool: 'agentstoz_use_list_projects', ok: true});
      const file = JSON.parse(readFileSync(path, 'utf8'));
      expect(file.clients['grok-bot']).toEqual(success);
      expect(file).not.toHaveProperty('failures');
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  test('a damaged or foreign file reads as no receipt', () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-receipts-'));
    try {
      const path = join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE);
      for (const raw of ['{', '[]', '{"version":2,"clients":{}}',
        '{"version":1,"clients":{"grok-bot":{"at":"2026-11-07T01:00:00.000Z","tool":"x","ok":true,"args":"secret"}}}']) {
        writeFileSync(path, raw);
        expect(readAgentsToZCallReceipt(appData, 'grok-bot')).toBeNull();
      }
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });

  test('the CEO line stays 「확인됨」 after the Bot goes on to call other tools under the same label', async () => {
    // Found 2026-12-21: every CEO tool call carries the CEO label (grokBotCeoSetupMessage step 4), and a receipt keeps only a
    // label's last success — so one agentstoz_use_list_ops_devices after the profile read turned 「확인됨」 back into «ready».
    const dir = mkdtempSync(join(tmpdir(), 'grok-ceo-proof-'));
    try {
      const ref = 'c'.repeat(64), label = `grok-bot-ceo-${ref.slice(0, 24)}`;
      const f = fixture({appData: dir, ceoReference: () => ref, verifyCeoProfile: async () => {}});
      recordAgentsToZCallReceipt(dir, label, {at: '2026-12-21T01:00:00.000Z', tool: 'agentstoz_use_ceo_profile', ok: true});
      recordAgentsToZCallReceipt(dir, label, {at: '2026-12-21T01:01:00.000Z', tool: 'agentstoz_use_list_ops_devices', ok: true});
      expect(await f.connection.status('ceo')).toMatchObject({state: 'verified', lastCall: {tool: 'agentstoz_use_ceo_profile', at: '2026-12-21T01:00:00.000Z'}});
      // Another tool alone never proves the CEO profile read.
      const fresh = mkdtempSync(join(tmpdir(), 'grok-ceo-proof-'));
      try {
        recordAgentsToZCallReceipt(fresh, label, {at: '2026-12-21T01:01:00.000Z', tool: 'agentstoz_use_list_ops_devices', ok: true});
        expect((await fixture({appData: fresh, ceoReference: () => ref}).connection.status('ceo')).state).toBe('ready');
      } finally { rmSync(fresh, {recursive: true, force: true}); }
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });

  test('many Hermes bot labels do not push the Grok Bot receipt out of the shared file', () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-receipts-'));
    try {
      recordAgentsToZCallReceipt(appData, 'grok-bot', {at: '2026-12-21T00:00:00.000Z', tool: 'agentstoz_use_get_control_profile', ok: true});
      for (let i = 0; i < 20; i++) {
        recordAgentsToZCallReceipt(appData, `hermes-bot-p${i}`, {at: `2026-12-21T01:${String(i).padStart(2, '0')}:00.000Z`, tool: 'agentstoz_use_list_projects', ok: true});
      }
      expect(readAgentsToZCallReceipt(appData, 'grok-bot')?.ok).toBe(true);
      expect(statSync(join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE)).size).toBeLessThan(16 * 1024);
      // The heaviest valid file (long labels, a proof and a long failed tool each) still fits what a reader accepts.
      for (let i = 0; i < 40; i++) {
        const label = `z${String(i).padStart(2, '0')}${'x'.repeat(37)}`, at = new Date(Date.UTC(2026, 11, 21, 2, i)).toISOString();
        recordAgentsToZCallReceipt(appData, label, {at, tool: 'agentstoz_use_ceo_profile', ok: true});
        recordAgentsToZCallReceipt(appData, label, {at, tool: `t${'y'.repeat(100)}`, ok: false});
      }
      expect(statSync(join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE)).size).toBeLessThanOrEqual(16 * 1024);
      expect(readAgentsToZCallSuccess(appData, `z39${'x'.repeat(37)}`, 'agentstoz_use_ceo_profile')?.ok).toBe(true);
      expect(readAgentsToZCallFailure(appData, `z39${'x'.repeat(37)}`)?.ok).toBe(false);
    } finally { rmSync(appData, {recursive: true, force: true}); }
  });
});
