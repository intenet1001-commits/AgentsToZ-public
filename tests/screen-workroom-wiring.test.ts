/**
 * C6/C7 wiring, read from the sources: the three 'screen:' gates in the API server, the Mac-local routes in both allowlists
 * (TS and Rust) — a read, 「끊기」 and the scope save whose widening needs the Touch ID proof — no route or MCP tool that
 * reaches the screen-bound approval or changes the oracle's state, the /access route refusing to widen a Screen-registered
 * device, the agent made without task or conversation gateways, and the Mac notice when a session opens.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const api = readFileSync(join(root, 'api-server.ts'), 'utf8');
const lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');

/** A top-level function from its signature to its closing brace at column 0. */
function functionBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end + 2);
}

describe('Screen-registered Workroom wiring', () => {
  test('the three gates have a screen: branch that asks the host', () => {
    expect(functionBody(api, 'function remoteTerminalBinding(')).toContain("if(owner.startsWith('screen:'))return screenWorkroomHost?.binding(owner)??null;");
    const automation = functionBody(api, 'function remoteAutomationGrantActive(');
    expect(automation).toContain("controllerId.startsWith('screen:')");
    expect(automation).toContain('screenWorkroomHost.deviceExecution(controllerId)');
    expect(automation).toContain('screenWorkroomGrantStore.current(hostId,controllerId)');
    const consent = functionBody(api, 'async function resolveMobileDeviceConsent(');
    expect(consent).toContain("binding.controllerId.startsWith('screen:')\n      ?!!screenWorkroomHost?.deviceExecution(binding.controllerId)");
    expect(consent).not.toContain('remoteTerminalGrantStore.find(');
    expect(consent).not.toContain('remoteTerminalGrantStore.current(');
  });

  // C6 added the read; C7 (deliberately) the dialog's 「끊기」 and scope save; the review of decisions 2 and 3 the app's mirror
  // of the SAS approval default. Still no route that turns anything on in Screen.
  const SCREEN_ROUTES = ['/api/remote-control/screen-workroom/status', '/api/remote-control/screen-workroom/disconnect', '/api/remote-control/screen-workroom/scope',
    '/api/remote-control/screen-workroom/default-scope'];
  const routeBody = (constant: string) => {
    const start = api.indexOf(`if (pathname === ${constant}) {`);
    expect(start).toBeGreaterThan(-1);
    return api.slice(start, api.indexOf('\n    }\n', start));
  };

  test('exactly four screen-workroom HTTP routes, all in both management allowlists', () => {
    const routes = new Set(api.match(/\/api\/[a-z0-9/_-]*screen-workroom[a-z0-9/_-]*/g) ?? []);
    expect(routes.size).toBe(0);
    const contract = readFileSync(join(root, 'src', 'screenWorkroomScope.ts'), 'utf8');
    expect([...new Set(contract.match(/\/api\/[a-z0-9/_-]*screen-workroom[a-z0-9/_-]*/g) ?? [])]).toEqual(SCREEN_ROUTES);
    const paths = api.slice(api.indexOf('const REMOTE_CONTROL_MANAGEMENT_PATHS = new Set(['), api.indexOf(']);', api.indexOf('const REMOTE_CONTROL_MANAGEMENT_PATHS = new Set([')));
    for (const key of ['status', 'disconnect', 'scope', 'defaultScope']) expect(paths).toContain(`SCREEN_WORKROOM_PATHS.${key},`);
    const allow = functionBody(lib, 'fn is_allowed_remote_control_management_route(');
    for (const route of SCREEN_ROUTES) expect(allow).toContain(`("POST", "${route}")`);
  });

  test('the status route reads only; 「끊기」 only ends a session', () => {
    const status = routeBody('SCREEN_WORKROOM_PATHS.status');
    expect(status).toContain('requireRemoteControlBodyKeys(body, []);');
    for (const mutation of ['disconnect(', 'approveSession', 'grants.update', 'screenWorkroomGrantStore.update', 'setPolling']) expect(status).not.toContain(mutation);
    const disconnect = routeBody('SCREEN_WORKROOM_PATHS.disconnect');
    expect(disconnect).toContain("requireRemoteControlBodyKeys(body, ['sessionId']);");
    expect(disconnect).toContain('screenWorkroomHost?.disconnect(body.sessionId)');
    for (const mutation of ['approveSession', 'screenWorkroomGrantStore.update', 'setPolling', 'closeStartedBy']) expect(disconnect).not.toContain(mutation);
  });

  test('the scope route: widening only with a verified Touch ID proof, a live session, CAS on the stored revision', () => {
    const scope = routeBody('SCREEN_WORKROOM_PATHS.scope');
    expect(scope).toContain("requireRemoteControlBodyKeys(body, ['argsJson'], ['issuedAt', 'nonce', 'proof']);");
    expect(scope).toContain('screenScopeProofs.verify(body)');
    expect(scope).toContain('if (screenWorkroomScopeWidens(baseline, args) && !proved)');
    // Decision 3: a device with no row at all is measured against the default it would have been given, nothing wider.
    expect(scope).toContain('const baseline = screenWorkroomWideningBaseline(prior ? { revision: prior.revision, live: current } : null, prior || !args.enabled ? null : await screenWorkroomDefaultView(registeredTargetIds));');
    expect(scope).toContain("throw new RemoteControlError('SCREEN_WORKROOM_OWNER_REQUIRED'");
    expect(scope).toContain('screenWorkroomHost.sessions().find(session => session.sessionId === args.sessionId)');
    expect(scope).toContain('if ((prior?.revision ?? null) !== args.expectedRevision)');
    expect(scope).toContain('await screenWorkroomGrantStore.update(');
    expect(scope).not.toContain('approveSession');
    // The proof key is the app process's own (the seat owner key), read once; a dev server has none.
    expect(api).toContain('const appOwnerKey = IS_BUNDLED_API_SIDECAR ? seatOwnerKey(SIDECAR_INHERITED_SECRETS, process.env) : null;');
    expect(api).toContain('const screenScopeProofs = new ScreenScopeProofVerifier(appOwnerKey);');
  });

  test('the Touch ID command: biometrics or Watch, the window forward first, signs exactly the args it posts', () => {
    const rust = readFileSync(join(root, 'src-tauri', 'src', 'screen_workroom_scope.rs'), 'utf8');
    expect(rust).toContain('agentstoz_owner_authenticate_biometric(');
    expect(rust).not.toContain('fn agentstoz_owner_authenticate(');
    const command = rust.slice(rust.indexOf('pub(crate) async fn screen_workroom_scope_write'));
    expect(command.indexOf('window.set_focus()')).toBeGreaterThan(0);
    expect(command.indexOf('window.set_focus()')).toBeLessThan(command.indexOf('mac::authenticate'));
    expect(command).toContain('SCREEN_WORKROOM_SCOPE_PATH');
    expect(lib).toContain('screen_workroom_scope::screen_workroom_scope_write,');
    const bridge = readFileSync(join(root, 'src-tauri', 'native', 'owner-auth', 'OwnerAuthBridge.m'), 'utf8');
    expect(bridge).toContain('LAPolicyDeviceOwnerAuthenticationWithBiometricsOrWatch');
    expect(bridge).toContain('int32_t agentstoz_owner_authenticate_biometric(');
  });

  test('the default-scope route only stores the app\'s mirror of the SAS default; a new device\'s first session writes it as its row', () => {
    const route = routeBody('SCREEN_WORKROOM_PATHS.defaultScope');
    expect(route).toContain("requireRemoteControlBodyKeys(body, ['scope', 'workspaceScopes']);");
    expect(route).toContain('parseScreenWorkroomDefaultScopeBody(body)');
    expect(route).toContain('screenWorkroomDefaultScopeStore.write(');
    for (const mutation of ['screenWorkroomGrantStore', 'approveSession', 'disconnect(', 'setPolling', 'closeStartedBy']) expect(route).not.toContain(mutation);
    expect(api).toContain('const screenWorkroomDefaultScopeStore = new ScreenWorkroomDefaultScopeStore(APP_DATA_DIR);');
    const host = api.slice(api.indexOf('screenWorkroomHost = new ScreenWorkroomHost({'), api.indexOf('screenWorkroomListener = new ScreenWorkroomListener({'));
    expect(host).toContain('ensureDefaultGrant: ({ hostId, deviceFp }) => materializeScreenWorkroomDefaultGrant({');
    expect(host).toContain('def: screenWorkroomDefaultScopeStore.read(),');
  });

  test('a session that opens shows the Mac notice, and so does one continued after re-authenticating or from elsewhere', () => {
    expect(api).toContain('void screenWorkroomOpenedBanner.show(event.name);');
    expect(api).toContain('sessionContinued: event => { void screenWorkroomOpenedBanner.show(event.name, event.mode); },');
  });

  // Contract (f): AgentsToZ Screen reads only the note layout with `openedAt` and drops the old `{deviceFp, at}` one.
  test('the Screen mailbox gets the contract (f) notes from the host, never the dropped `{deviceFp, at}` layout', () => {
    const host = api.slice(api.indexOf('screenWorkroomHost = new ScreenWorkroomHost({'), api.indexOf('screenWorkroomListener = new ScreenWorkroomListener({'));
    expect(api).toContain("const screenWorkroomNotes = new ScreenWorkroomNoteMailbox(join(APP_DATA_DIR, 'workroom-push', 'push-outbox'), {");
    expect(host).toContain('note: event => {');
    expect(host).toContain('screenWorkroomNotes.write(event.sessionId, event.note);');
    expect(api).not.toContain('writeScreenWorkroomOpenedHandoff');
    const listener = readFileSync(join(root, 'src', 'screenWorkroomListener.ts'), 'utf8');
    expect(listener).not.toContain('writeScreenWorkroomOpenedHandoff');
    expect(listener).toContain('serializeScreenWorkroomNote(');
    expect(listener).toContain('screenWorkroomNoteFileName(');
    expect(listener).toContain('screenWorkroomNoteDue(');
  });

  test('nothing outside the listener approves a Screen-bound session, and no MCP surface names it', () => {
    expect(api).not.toMatch(/screenWorkroomHost[^\n]*approveSession/);
    expect(api).not.toMatch(/screenWorkroomHost\.relay/);
    const mcpSources = readdirSync(join(root, 'src')).filter(name => /mcp/i.test(name) && /\.ts$/.test(name));
    expect(mcpSources.length).toBeGreaterThan(0);
    const files = [...mcpSources.map(name => join(root, 'src', name)), join(root, 'agentstoz-use-mcp-server.ts')];
    for (const file of files) expect(readFileSync(file, 'utf8')).not.toMatch(/screenWorkroom|screen-workroom/);
  });

  test('/access only narrows a Screen-registered device; widening needs Touch ID elsewhere', () => {
    expect(api.match(/SCREEN_WORKROOM_WIDEN_TEXT\)/g)).toHaveLength(2);
    expect(api).toContain("if(binding.controllerId.startsWith('screen:')&&body.enabled)throw new Error(SCREEN_WORKROOM_WIDEN_TEXT);");
    expect(api).toContain("if(binding.controllerId.startsWith('screen:')&&(body.externalSessionsRead||body.externalSessionsFocus))throw new Error(SCREEN_WORKROOM_WIDEN_TEXT);");
  });

  test('the screen agent: screen-bound, memory-only, no task or conversation gateway, a forwarding-refusing terminal gateway', () => {
    const made = functionBody(api, 'function createScreenWorkroomAgent(');
    expect(made).toContain('return new RemoteControlInternetAgent(options);');
    expect(api).toContain('    createAgent: createScreenWorkroomAgent,\n');
    expect(made).toContain("hostId, ownerPrefix: 'screen', approval: 'screen-bound', persist: false,");
    // Restart-kept sessions: the record goes only to the resume store's own file (never the internet vault's writer).
    expect(made).toContain('...(screenRecord ? { screenRecord } : {}),');
    expect(made).not.toContain('onRecordChanged');
    expect(api).toContain('    resume: new ScreenWorkroomResumeStore(screenWorkroomResumeFileIo(APP_DATA_DIR), message => console.warn(message)),\n');
    expect(made).toContain('terminalGateway: screenWorkroomTerminalGateway,');
    // Review finding (decision 3): the project gateway is bounded by the calling device's grant, never the Mac-wide list.
    expect(made).toContain('gateway: createScreenWorkroomProjectGateway({');
    expect(made).toContain('const grant = screenWorkroomGrantStore.current(hostId, authority.controllerId);');
    expect(made).not.toContain('listRegisteredProjects: guardScreenWorkroomGateway(');
    expect(made).not.toContain('createProject:');
    expect(made).not.toContain('taskGateway');
    expect(made).not.toContain('conversationGateway');
    expect(made).not.toContain('restore');
    expect(made).not.toContain('onRecordChanged');
    const terminal = api.slice(api.indexOf('const screenWorkroomTerminalGateway = async'), api.indexOf('return remoteControlTerminalGateway(...args);'));
    expect(terminal).toContain('if (device !== undefined) throw new Error(SCREEN_BOUND_FORWARD_REFUSED);');
    expect(terminal).toContain("if (gate === 'read-only' && !readOnly) throw new Error(SCREEN_WORKROOM_READ_ONLY_TEXT);");
    // Review finding: an execution is decided on a verdict at most 5 s old (the oracle's per-request cache), before the gate.
    expect(terminal).toContain('const readOnly = screenWorkroomReadOnlyRequest(request);\n  if (!readOnly) await screenWorkroomHost?.freshen();\n  const gate = screenWorkroomHost?.gate(owner) ?? null;');
    expect(made).toContain('if (!readOnly) await screenWorkroomHost?.freshen();\n        screenWorkroomCheck(readOnly)();');
  });

  // Verify open item (2026-12-07): the consent check and the Mac-timer paths (schedules) read deviceExecution synchronously on
  // the oracle's last poll, up to 20 s old. Both now refresh first — the ≤5 s rule the execution path uses.
  test('the consent check and the schedule host refresh the oracle before deciding on a Screen-registered device', () => {
    const consent = functionBody(api, 'async function resolveMobileDeviceConsent(');
    expect(consent).toContain("if(owner.startsWith('screen:'))await screenWorkroomHost?.freshen();\n  const binding=remoteTerminalBinding(owner);");
    // Review minor (B5): only a Screen-registered origin freshens; LAN and internet schedules do not start an oracle read.
    expect(api).toContain('{enabled:workroomSchedulesEnabled,remoteGrantActive:remoteAutomationGrantActive,refreshRemoteGrant:screenScheduleGrantRefresh(()=>screenWorkroomHost?.freshen())});');
    expect(api).not.toContain('refreshRemoteGrant:async()=>{await screenWorkroomHost?.freshen();}');
    // The grant check and the refresh read the controller from the same decoder.
    const grant = functionBody(api, 'function remoteAutomationGrantActive(');
    expect(grant).toContain('const ids=scheduleRemoteOriginController(origin);');
  });

  // The screen agent is built from an options object so the production-host check in remote-control-core.test.ts keeps
  // reading exactly its two sites. Its own list, from the exact options, must fit what a RemoteControlCore accepts too.
  test('the screen agent’s extended list, from its exact options, fits the limit and has no task or conversation feature', async () => {
    const { remoteControlHostSupportedFeatures } = await import('../src/remoteControlInternetAgent');
    const { REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT } = await import('../src/remoteControlProtocol');
    const made = functionBody(api, 'function createScreenWorkroomAgent(');
    const options = Object.fromEntries([...made.matchAll(/\b(\w+(?:Supported|Gateway))\s*:\s*([A-Za-z_$][\w$]*)/g)].map(([, key, value]) => [key!, value !== 'false']));
    expect(Object.keys(options).sort()).toEqual(['attachmentsSupported', 'botChatSupported', 'commonMemorySupported', 'deviceMemorySupported', 'historySupported', 'metaMemorySupported',
      'terminalGateway', 'testerSupported', 'threadsSupported', 'voiceSupported', 'workspaceSupported']);
    const features = remoteControlHostSupportedFeatures(options);
    expect(features.length).toBeLessThanOrEqual(REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT);
    expect(features).toContain('bot-chat-v1');
    expect(features).not.toContain('tasks-v1');
    expect(features).not.toContain('conversations-v1');
    const everything = remoteControlHostSupportedFeatures({ ...options, taskGateway: true, conversationGateway: true });
    expect(everything).toContain('conversations-v1');
    expect(everything).not.toContain('bot-chat-v1');
    expect(everything.length).toBeLessThanOrEqual(REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT);
  });
});
