/**
 * 「등록된 Mac에서 설정 받기」 off the Mac's Wi‑Fi (2026-12-17, docs/claude/screen-workroom.md). The https web portal carries,
 * over its existing relay session, an app-workspace statement the Mac's Screen identity signed over the phone's nonce. The
 * page is only a carrier: the shared vector verifies against the pinned Mac key and nothing a page could change does. The
 * mobile workspace action is new by name, so an older Mac refuses it; a Screen without the capability is never run.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  parseScreenAppWorkspaceAnswer,
  parseScreenAppWorkspaceStatementOutput,
  screenAppWorkspaceStatementBytes,
  serializeScreenAppWorkspaceStatementInput,
  SCREEN_APP_WORKSPACE_ACTION,
  SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY,
  SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG,
  SCREEN_APP_WORKSPACE_STATEMENT_LABEL,
  verifyScreenAppWorkspaceStatement,
} from '../src/screenWorkroomDirectProtocol';
import {readScreenAppWorkspaceAnswer, ScreenAppWorkspaceHost, SCREEN_APP_WORKSPACE_CHECK_CACHE_MS, SCREEN_APP_WORKSPACE_RATE_PER_MINUTE, screenKnowsWorkspaceStatement} from '../src/screenAppWorkspaceHost';
import {collectScreenAppWorkspaceStatements, SCREEN_APP_WORKSPACE_PAGE_FUNCTION} from '../src/screenAppWorkspacePage';
import {createMobileWorkspaceGateway, SCREEN_APP_WORKSPACE_COMMUNITY_REFUSAL} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, workspaceScope, type MobileWorkspaceRequest} from '../src/mobileWorkspaceProtocol';
import {readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {olderHostRefused} from '../src/remoteOlderHostRefusal';
import {REMOTE_CONTROL_PROTOCOL_VERSION} from '../src/remoteControlProtocol';

const root = join(import.meta.dir, '..');
const vectors = JSON.parse(readFileSync(join(root, 'tests/fixtures/screen-workroom-direct-vectors.json'), 'utf8'));
const ws = vectors.workspace;
const hex = (value: string) => Uint8Array.from(value.match(/../g)!.map(byte => parseInt(byte, 16)));
const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const macKey = hex(vectors.keys.macPublicX963);
const statement = JSON.parse(ws.statement);
const nonce = statement.nonce as string;
const workspace = {portalOrigin: statement.portalOrigin, supabaseUrl: statement.supabaseUrl, anonKey: statement.anonKey};

describe('the statement (shared with the Screen CLI and the phone)', () => {
  test('the signed bytes and the label match the vector, and the vector verifies against the pinned key', async () => {
    expect(SCREEN_APP_WORKSPACE_STATEMENT_LABEL).toBe(ws.statementLabel);
    expect(toHex(screenAppWorkspaceStatementBytes(statement))).toBe(ws.statementBytes);
    expect(await verifyScreenAppWorkspaceStatement({statement, macPublicKeyX963: macKey, nonce, now: ws.statementNow})).toEqual(workspace);
    expect(serializeScreenAppWorkspaceStatementInput({nonce, workspace, issuedAt: statement.issuedAt, expiresAt: statement.expiresAt}))
      .toBe(ws.statementCliInput);
    expect(parseScreenAppWorkspaceStatementOutput(ws.statementCliOutput)).toEqual({kind: 'signed', macFp: statement.macFp, sig: statement.sig});
    expect(parseScreenAppWorkspaceStatementOutput(ws.statementCliRefusal)).toEqual({kind: 'refused', code: 'no-enabled-phone'});
    expect(parseScreenAppWorkspaceAnswer(JSON.parse(ws.statementUnavailable))).toEqual({v: 1, unavailable: 'screen-outdated'});
  });

  test('a page cannot change a value, replay it for another nonce, or present it at the wrong time', async () => {
    const check = (value: unknown, over: {nonce?: string; now?: number; key?: Uint8Array} = {}) =>
      verifyScreenAppWorkspaceStatement({statement: value, macPublicKeyX963: over.key ?? macKey, nonce: over.nonce ?? nonce, now: over.now ?? ws.statementNow});
    for (const [key, value] of [['portalOrigin', 'https://evil.example.com'], ['supabaseUrl', 'https://other-workspace-data.example.test'],
      ['anonKey', 'sb_publishable_0123456789abcdefABCDEX']] as const) {
      await expect(check({...statement, [key]: value})).rejects.toThrow('SIGNATURE');
    }
    await expect(check(statement, {nonce: 'RUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUVFRUU'})).rejects.toThrow();
    await expect(check(statement, {now: statement.expiresAt + 30_000})).rejects.toThrow('STATEMENT_TIME');
    await expect(check(statement, {now: statement.issuedAt - 30_001})).rejects.toThrow('STATEMENT_TIME');
    await expect(check(statement, {key: hex(vectors.fingerprints.valid[1].x963)})).rejects.toThrow('MAC_MISMATCH');
    await expect(check({...statement, extra: 1})).rejects.toThrow('MALFORMED');
    // Never a secret key, even signed: the parser refuses it first.
    await expect(check({...statement, anonKey: 'sb_secret_0123456789abcdefABCDEF'})).rejects.toThrow('MALFORMED');
    await expect(check({...statement, expiresAt: statement.issuedAt + 300_001})).rejects.toThrow('MALFORMED');
  });
});

describe("the Mac's half (src/screenAppWorkspaceHost.ts)", () => {
  const signedRun = async () => ({exitCode: 0, stdout: ws.statementCliOutput});
  const base = {workspace: () => workspace, screenAllowed: true, now: () => statement.issuedAt,
    checkBinary: async () => ({ok: true as const, executable: '/Applications/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen'}),
    readInfoKey: async (key: string) => key === SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY ? '1' : null, run: signedRun};

  test('a capable Screen signs; the answer carries the same values, times and nonce the Screen signed', async () => {
    const seen: {flag?: string; stdin?: string} = {};
    const answer = await readScreenAppWorkspaceAnswer(nonce, {...base, run: async input => { seen.flag = input.flag; seen.stdin = input.stdin; return signedRun(); }});
    expect(answer).toEqual(statement);
    expect(seen.flag).toBe(SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG);
    expect(seen.stdin).toBe(ws.statementCliInput);
  });

  test('an older Screen is never run with the flag, and every doubtful step says why without a statement', async () => {
    let runs = 0;
    const run = async () => { runs++; return {exitCode: 0, stdout: ws.statementCliOutput}; };
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, readInfoKey: async () => null})).toEqual({v: 1, unavailable: 'screen-outdated'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, checkBinary: async () => ({ok: false, cause: 'capability-missing'})}))
      .toEqual({v: 1, unavailable: 'screen-outdated'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, checkBinary: async () => ({ok: false, cause: 'signature'})}))
      .toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, screenAllowed: false})).toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, workspace: () => null})).toEqual({v: 1, unavailable: 'no-workspace'});
    // A service-role key is never handed to the Screen to sign.
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run, workspace: () => ({...workspace, anonKey: 'sb_secret_0123456789abcdefABCDEF'})}))
      .toEqual({v: 1, unavailable: 'no-workspace'});
    expect(runs).toBe(0);
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run: async () => ({exitCode: 3, stdout: ws.statementCliRefusal})}))
      .toEqual({v: 1, unavailable: 'no-enabled-phone'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run: async () => 'timeout' as const})).toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run: async () => ({exitCode: 3, stdout: ws.statementCliOutput})}))
      .toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(await readScreenAppWorkspaceAnswer(nonce, {...base, run: async () => ({exitCode: 1, stdout: ''})})).toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(screenKnowsWorkspaceStatement('1')).toBe(true);
    expect(screenKnowsWorkspaceStatement('')).toBe(false);
    expect(screenKnowsWorkspaceStatement('true')).toBe(false);
    expect(() => readScreenAppWorkspaceAnswer('short', base)).toThrow();
  });

  test('the host caches the Screen check a minute, signs one at a time and at most six a minute (review 2026-12-17)', async () => {
    let clock: number = statement.issuedAt, checks = 0, runs = 0;
    let release: (() => void) | null = null;
    const host = new ScreenAppWorkspaceHost({...base, now: () => clock,
      checkBinary: async () => { checks++; return base.checkBinary(); },
      run: async () => { runs++; if (release === null && runs === 1) await new Promise<void>(done => { release = done; }); return signedRun(); }});
    const first = host.answer(nonce);
    await new Promise(done => setTimeout(done, 0));
    // A second request while the first is signing is refused, not queued.
    expect(await host.answer(nonce)).toEqual({v: 1, unavailable: 'screen-unavailable'});
    release!();
    expect(await first).toEqual(statement);
    for (let i = 1; i < SCREEN_APP_WORKSPACE_RATE_PER_MINUTE; i++) expect('sig' in await host.answer(nonce)).toBe(true);
    expect(await host.answer(nonce)).toEqual({v: 1, unavailable: 'screen-unavailable'});
    expect(runs).toBe(SCREEN_APP_WORKSPACE_RATE_PER_MINUTE);
    expect(checks).toBe(1);
    // A minute later: the rate window and the cached check have both expired.
    clock += Math.max(60_000, SCREEN_APP_WORKSPACE_CHECK_CACHE_MS);
    expect('sig' in await host.answer(nonce)).toBe(true);
    expect(checks).toBe(2);
    // The portal sends it as a page-owned read, never as a pressed action.
    expect(readFileSync(join(root, 'src/remote-control-portal-main.tsx'), 'utf8')).toContain('workspace:{action:SCREEN_APP_WORKSPACE_ACTION,nonce:checked}})).appWorkspace');
  });

  test('the Screen app build declares the capability and handles the flag', () => {
    expect(readFileSync(join(root, 'scripts/build-screen-app.ts'), 'utf8')).toContain(`<key>${SCREEN_APP_WORKSPACE_STATEMENT_CAPABILITY_KEY}</key><integer>1</integer>`);
    expect(readFileSync(join(root, 'native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift'), 'utf8'))
      .toContain(`case workspaceStatement = "${SCREEN_APP_WORKSPACE_STATEMENT_CLI_FLAG}"`);
    expect(readFileSync(join(root, 'native/screen-control/Sources/AgentsToZScreen/main.swift'), 'utf8'))
      .toContain('ScreenWorkroomCommand.Entry.workspaceStatement.rawValue');
  });
});

describe('the mobile workspace action (no DTO key, no protocol bump)', () => {
  const ask: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_aws_1', workspace: {action: SCREEN_APP_WORKSPACE_ACTION, nonce}};

  test('the request is exactly the action and a 32-byte nonce; the answer is exactly appWorkspace', () => {
    expect(REMOTE_CONTROL_PROTOCOL_VERSION).toBe('agentstoz-local-v9');
    expect(normalizeMobileWorkspaceRequest(structuredClone(ask))).toEqual(ask);
    for (const bad of [{nonce: undefined}, {nonce: 'abc'}, {nonce: nonce + '='}, {sessionId: 'term_12345678'}]) {
      expect(() => normalizeMobileWorkspaceRequest({...ask, workspace: {...ask.workspace, ...bad}})).toThrow('모바일 작업 요청 형식이 올바르지 않습니다.');
    }
    // `nonce` on any other action is refused.
    expect(() => normalizeMobileWorkspaceRequest({...ask, workspace: {action: 'memory.status', nonce}})).toThrow();
    expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: SCREEN_APP_WORKSPACE_ACTION, appWorkspace: statement}).appWorkspace).toEqual(statement);
    expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: SCREEN_APP_WORKSPACE_ACTION, appWorkspace: {v: 1, unavailable: 'no-workspace'}}).appWorkspace)
      .toEqual({v: 1, unavailable: 'no-workspace'});
    for (const bad of [{}, {appWorkspace: {...statement, extra: 1}}, {appWorkspace: {v: 1, unavailable: 'other'}}, {appWorkspace: statement, stats: {}}]) {
      expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: SCREEN_APP_WORKSPACE_ACTION, ...bad})).toThrow();
    }
    expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'memory.status', appWorkspace: statement})).toThrow();
    expect(workspaceScope(SCREEN_APP_WORKSPACE_ACTION)).toBeNull();
    expect(readOnlyTerminalProbe(ask)).toBe(true);
  });

  function gateway(over: {appWorkspace?: (nonce: string) => Promise<unknown>; targetIds?: string[]} = {}) {
    const calls = {forward: 0, read: 0};
    return {calls, gateway: createMobileWorkspaceGateway({
      terminal: async () => ({sessions: []}), active: () => true,
      resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
      consent: async () => ({targetIds: new Set(over.targetIds ?? ['runtime_1234']), workspaceScopes: [], isActive: () => true, requestOwner: 'device_1234'}),
      perform: async () => { throw new Error('perform must not run'); },
      opsRuntimeTargetId: () => 'runtime_1234',
      forward: async () => { calls.forward++; throw new Error('forward must not run'); },
      ...(over.appWorkspace ? {appWorkspace: async (value: string) => { calls.read++; return over.appWorkspace!(value) as never; }} : {}),
    })};
  }

  test('a paired phone with a granted project gets the answer; an older Mac and a community device do not', async () => {
    const {gateway: ok, calls} = gateway({appWorkspace: async value => ({...statement, nonce: value})});
    expect(await ok(structuredClone(ask), [], 'owner')).toEqual({kind: 'workspace', action: SCREEN_APP_WORKSPACE_ACTION, appWorkspace: statement});
    expect(calls.read).toBe(1);
    const {gateway: noGrant} = gateway({appWorkspace: async () => statement, targetIds: []});
    await expect(noGrant(structuredClone(ask), [], 'owner')).rejects.toThrow('프로젝트 범위를 허용하세요');
    const {gateway: old} = gateway();
    const error = await old(structuredClone(ask), [], 'owner').then(() => null, (e: unknown) => e);
    expect(olderHostRefused(error)).toBe(true);
    const {gateway: community, calls: forwarded} = gateway({appWorkspace: async () => statement});
    await expect(community(structuredClone(ask), [], 'owner', () => true, 'device_other_1234')).rejects.toThrow(SCREEN_APP_WORKSPACE_COMMUNITY_REFUSAL);
    expect(forwarded.forward).toBe(0);
    expect(forwarded.read).toBe(0);
  });
});

describe('the page carries (src/screenAppWorkspacePage.ts)', () => {
  test('it asks each connected Mac once and sorts the answers; it never makes a statement of its own', async () => {
    const asked: string[] = [];
    const answer = await collectScreenAppWorkspaceStatements({
      hosts: [{hostId: 'mac-a', controlId: 'a'}, {hostId: 'mac-b', controlId: 'b'}, {hostId: 'mac-c', controlId: 'c'}, {hostId: 'mac-d', controlId: 'd'}],
      nonce, requestId: () => 'aws-1',
      send: async (hostId, _control, _request, sent) => {
        asked.push(hostId);
        expect(sent).toBe(nonce);
        if (hostId === 'mac-a') return statement;
        if (hostId === 'mac-b') return {v: 1, unavailable: 'no-workspace'};
        if (hostId === 'mac-c') throw new Error('모바일 작업 요청 형식이 올바르지 않습니다.');
        throw new Error('network');
      },
    });
    expect(asked.sort()).toEqual(['mac-a', 'mac-b', 'mac-c', 'mac-d']);
    expect(answer).toEqual({v: 1, macs: 4, statements: [statement], unavailable: ['no-workspace'], older: 1, failed: 1});
    await expect(collectScreenAppWorkspaceStatements({hosts: [], nonce: 'bad', requestId: () => 'x', send: async () => null})).rejects.toThrow();
    const late = await collectScreenAppWorkspaceStatements({hosts: [{hostId: 'mac-a', controlId: 'a'}], nonce, requestId: () => 'x', timeoutMs: 5,
      send: () => new Promise(() => {})});
    expect(late).toEqual({v: 1, macs: 1, statements: [], unavailable: [], older: 0, failed: 1});
  });

  test('the portal installs the function only for the app, and the app calls the same name', () => {
    const portal = readFileSync(join(root, 'src/remote-control-portal-main.tsx'), 'utf8');
    expect(portal).toContain('if(!screenAppWorkspaceBridge)return;');
    expect(portal).toContain('page[SCREEN_APP_WORKSPACE_PAGE_FUNCTION]=');
    const bridge = readFileSync(join(root, 'mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomBridge.swift'), 'utf8');
    expect(bridge).toContain(`public static let remotePageFunction = "${SCREEN_APP_WORKSPACE_PAGE_FUNCTION}"`);
    const view = readFileSync(join(root, 'mobile/ios/App/LANWorkroomView.swift'), 'utf8');
    // Same Wi‑Fi first, then the page; the page's answer is checked natively against the pinned Macs.
    const fetch = view.slice(view.indexOf('fileprivate func fetchAppWorkspaceFromMac()'), view.indexOf('fileprivate func screenWorkroomListAsked()'));
    expect(fetch.indexOf('ScreenWorkroomConnector.shared.appWorkspace(preferring:')).toBeLessThan(fetch.indexOf('appWorkspaceThroughPage(preferring: preferred)'));
    expect(fetch).toContain('ScreenWorkroomAppWorkspace.remote(answer: json, macs: macs, nonce: nonce, now: .now)');
    expect(fetch).toContain('in: .page');
    // A tapped Mac's row: only that Mac's statement counts.
    expect(fetch).toContain('appWorkspaceThroughPage(preferring: preferred)');
    expect(fetch).toContain('ScreenWorkroomAppWorkspace.acceptedMacs(ScreenWorkroomConnector.shared.pinnedMacs(), preferring: preferred)');
  });
});
