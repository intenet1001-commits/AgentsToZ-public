import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {createAiTerminalRemoteGateway} from '../src/aiTerminalRemoteGateway';
import {createMobileWorkspaceGateway, REMOTE_LAUNCH_CHOICES_COMMUNITY_REFUSAL} from '../src/mobileWorkspaceGateway';
import {createCommunityControlExecutor, AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS} from '../src/agentDialogueControl';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {
  AI_TERMINAL_HERMES_VARIANTS, AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY, AI_TERMINAL_UNKNOWN_REQUEST_ERROR,
  normalizeAiTerminalRequest, normalizeAiTerminalResponse,
} from '../src/aiTerminalProtocol';
import {HERMES_VARIANTS, hermesVariantItems, hermesVariantModel} from '../src/hermesVariants';
import {HermesProviderCredentials} from '../src/hermesProviderCredentials';
import {remoteLaunchChoiceItems, remoteLaunchChoicesAllowed, remoteLaunchChoicesUnsupported, remoteLaunchVariant, remoteLaunchVariantHint} from '../src/remoteLaunchChoices';

const rid = () => 'request-' + crypto.randomUUID();

describe('wire: launch-choices and hermesVariant', () => {
  test('the probe carries nothing but its id; an older-shaped extra key is refused', () => {
    expect(normalizeAiTerminalRequest({operation: 'launch-choices', requestId: 'request-0001'})).toEqual({operation: 'launch-choices', requestId: 'request-0001'});
    expect(() => normalizeAiTerminalRequest({operation: 'launch-choices', requestId: 'request-0001', targetId: 'project-0001'})).toThrow(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
  });

  test('a variant is an enum on a new Hermes start only', () => {
    const start = {operation: 'start', requestId: 'request-0001', targetId: 'project-0001', agent: 'hermes', cols: 80, rows: 24};
    for (const variant of AI_TERMINAL_HERMES_VARIANTS) expect(normalizeAiTerminalRequest({...start, hermesVariant: variant}).hermesVariant).toBe(variant);
    expect(() => normalizeAiTerminalRequest({...start, hermesVariant: 'gpt-5'})).toThrow('Hermes');
    expect(() => normalizeAiTerminalRequest({...start, agent: 'claude', hermesVariant: 'claude'})).toThrow('Hermes');
    expect(() => normalizeAiTerminalRequest({...start, hermesVariant: 'claude', resumeFrom: 'session-0001'})).toThrow();
    // Never on another operation.
    expect(() => normalizeAiTerminalRequest({operation: 'input', requestId: 'request-0001', sessionId: 'session-0001', data: 'x', hermesVariant: 'claude'})).toThrow(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
    // The wire enum is exactly this Mac's own launch items.
    expect([...AI_TERMINAL_HERMES_VARIANTS]).toEqual([...HERMES_VARIANTS]);
  });

  test('the answer is its own DTO: launchChoices alone, enum variants, a boolean each, no duplicates', () => {
    const ok = {launchChoices: {hermes: [{variant: 'claude', available: true}, {variant: 'codex', available: false}]}};
    expect(normalizeAiTerminalResponse(ok)).toEqual(ok as any);
    expect(normalizeAiTerminalResponse({launchChoices: {hermes: []}})).toEqual({launchChoices: {hermes: []}});
    for (const bad of [
      {launchChoices: ok.launchChoices, sessions: []},
      {launchChoices: {hermes: [{variant: 'claude', available: true, model: 'x'}]}},
      {launchChoices: {hermes: [{variant: 'gemini', available: true}]}},
      {launchChoices: {hermes: [{variant: 'claude', available: 'yes'}]}},
      {launchChoices: {hermes: [{variant: 'claude', available: true}, {variant: 'claude', available: false}]}},
      {launchChoices: {hermes: [], effort: ['high']}},
    ]) expect(() => normalizeAiTerminalResponse(bad)).toThrow();
  });

  test('a background, read-only probe on the relay queue', () => {
    const request = {operation: 'launch-choices', requestId: 'request-0001'} as const;
    expect(isBackgroundTerminalRequest(request)).toBe(true);
    expect(readOnlyTerminalProbe(request)).toBe(true);
  });
});

// ---------------------------------------------------------------- the host

const services: AiTerminalService[] = [], dirs: string[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.shutdown()));
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});
const targetId = 'project-fixture-123';
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-launch-choices-')); dirs.push(dir);
  const launches: string[][] = [];
  let nextPid = 4_200_000;
  const spawn = (args: string[], options: any) => {
    launches.push(args);
    let settle!: (code: number) => void;
    const exited = new Promise<number>(resolve => { settle = resolve; });
    // Hermes waits for a composer before its first request; this fixture starts without one.
    queueMicrotask(() => options.terminal.data(null, new TextEncoder().encode('> ')));
    return {pid: ++nextPid, exited, kill: () => { options.terminal.exit?.(); settle(143); },
      terminal: {write: (data: string) => Buffer.byteLength(data), resize() {}, close() {}}};
  };
  const service = new AiTerminalService({
    resolveTarget: async id => { if (id !== targetId) throw new Error('unregistered'); return {cwd: dir}; },
    executable: () => '/bin/sh', spawn: spawn as any, signalGroup: () => {}, activitySampler: false,
  });
  services.push(service);
  return {service, launches};
}
const hermesStart = (extra: Record<string, unknown> = {}) => ({operation: 'start', requestId: rid(), targetId, agent: 'hermes', cols: 80, rows: 24, ...extra});

describe('host: a phone start with a Hermes variant', () => {
  test('a remote authority starts Hermes on the variant model and provider; plain Hermes stays plain', async () => {
    const {service, launches} = fixture();
    const owner = 'internet:host:controller';
    service.setRemoteAccess(owner, true);
    const authority = {owner, targets: new Set([targetId])};
    for (const variant of HERMES_VARIANTS) {
      const {session} = await service.perform(hermesStart({hermesVariant: variant}), authority);
      // The summary is the v1 DTO: the phone's normalizer sees nothing new.
      expect(Object.keys(session!).sort()).toEqual(['agent', 'cols', 'createdAt', 'exitCode', 'id', 'rows', 'state', 'targetId']);
      expect(normalizeAiTerminalResponse({session})).toEqual({session} as any);
      const {model, provider} = hermesVariantModel(variant);
      const args = launches.at(-1)!.join(' ');
      expect(args).toContain(`-m ${model} --provider ${provider}`);
      // This Mac's own view labels the session as the variant it runs.
      expect(service.hermesVariantSessions()).toContainEqual({sessionId: session!.id, variant});
    }
    await service.perform(hermesStart(), authority);
    expect(launches.at(-1)!.join(' ')).not.toContain('--provider');
  });

  test('only a remote authority: this Mac\'s wire path, a community device and host options are refused', async () => {
    const {service, launches} = fixture();
    await expect(service.perform(hermesStart({hermesVariant: 'claude'}))).rejects.toThrow(AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY);
    await expect(service.perform(hermesStart({hermesVariant: 'claude'}), undefined, {receiptOwner: 'community:endpoint-0001'})).rejects.toThrow(AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY);
    const owner = 'lan:viewer'; service.setRemoteAccess(owner, true);
    const authority = {owner, targets: new Set([targetId])};
    await expect(service.perform(hermesStart({hermesVariant: 'codex'}), authority, {launchEffort: {pinned: 'high'}} as any)).rejects.toThrow();
    // Another project is not this authority's to start, variant or not.
    await expect(service.perform(hermesStart({hermesVariant: 'codex'}), {owner, targets: new Set(['other-target-0001'])})).rejects.toThrow();
    // The service never answers `launch-choices` itself (the remote gateway does).
    await expect(service.perform({operation: 'launch-choices', requestId: rid()}, authority)).rejects.toThrow(AI_TERMINAL_LAUNCH_CHOICES_REMOTE_ONLY);
    expect(launches).toEqual([]);
  });

  test('the remote gateway answers launch-choices after the grant checks, and a variant start goes through', async () => {
    const {service, launches} = fixture();
    const owner = 'internet:host:controller';
    const resolve = async () => [{controlId: 'control-0001', runtimeTargetId: targetId}];
    const choices = {hermes: [{variant: 'claude' as const, available: true}, {variant: 'codex' as const, available: false}]};
    const gateway = createAiTerminalRemoteGateway({service, active: () => true, resolve, launchChoices: async () => choices});
    // Not yet allowed on the Mac: nothing is told.
    await expect(gateway({operation: 'launch-choices', requestId: rid()}, [], owner)).rejects.toThrow();
    service.setRemoteAccess(owner, true);
    const answer = await gateway({operation: 'launch-choices', requestId: rid()}, [], owner);
    expect(answer).toEqual({launchChoices: choices});
    expect(normalizeAiTerminalResponse(answer)).toEqual(answer);
    const started = await gateway({...hermesStart({hermesVariant: 'claude'}), targetId: 'control-0001'} as any, [], owner);
    expect(started.session!.targetId).toBe('control-0001');
    expect(launches.at(-1)!.join(' ')).toContain('--provider anthropic');
    // A Mac built without the dependency refuses exactly as an older Mac does: the phone keeps the four AIs.
    const older = createAiTerminalRemoteGateway({service, active: () => true, resolve});
    const refusal = await older({operation: 'launch-choices', requestId: rid()}, [], owner).catch(error => error);
    expect(refusal.message).toBe(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
    expect(remoteLaunchChoicesUnsupported(refusal)).toBe(true);
    expect(remoteLaunchChoicesUnsupported({code: 'TERMINAL_REQUEST_INVALID'})).toBe(true);
    expect(remoteLaunchChoicesUnsupported(new Error('offline'))).toBe(false);
  });

  test('community stays neutral: never forwarded, never executed by a receiving Mac', async () => {
    expect(AGENT_DIALOGUE_CONTROL_TERMINAL_OPERATIONS as readonly string[]).not.toContain('launch-choices');
    let forwarded = 0, terminal = 0;
    const gateway = createMobileWorkspaceGateway({
      terminal: async () => { terminal++; return {launchChoices: {hermes: []}}; }, active: () => true, resolve: async () => [],
      consent: async () => ({targetIds: new Set(['ops-0001']), isActive: () => true}),
      perform: async () => { throw Error('not a project action'); },
      forward: async () => { forwarded++; return {}; }, opsRuntimeTargetId: () => 'ops-0001',
    } as any);
    await expect(gateway({operation: 'launch-choices', requestId: rid()}, [], 'internet:phone', () => true, 'community:endpoint-0001')).rejects.toThrow(REMOTE_LAUNCH_CHOICES_COMMUNITY_REFUSAL);
    await expect(gateway(hermesStart({hermesVariant: 'claude'}) as any, [], 'internet:phone', () => true, 'community:endpoint-0001')).rejects.toThrow(REMOTE_LAUNCH_CHOICES_COMMUNITY_REFUSAL);
    expect(forwarded).toBe(0);
    await expect(gateway({operation: 'launch-choices', requestId: rid()}, [], 'internet:phone')).resolves.toEqual({launchChoices: {hermes: []}});
    expect(terminal).toBe(1);
    const receiver = createCommunityControlExecutor({terminal: async () => ({}), workspace: async () => ({}), projects: async () => ({projects: []} as any)});
    await expect(receiver({kind: 'terminal', body: {operation: 'launch-choices'}})).rejects.toThrow();
    await expect(receiver({kind: 'terminal', body: hermesStart({hermesVariant: 'claude'})})).rejects.toThrow('Hermes');
  });
});

describe('host: the probe never holds the relay queue behind the Hermes CLI', () => {
  // A relay host answers deliveries one at a time; a cold `hermes auth list` (0.8–2.2s measured, killed at 8s) must not
  // stall typed input queued behind a background probe.
  test('a cold, slow CLI: the answer is 「unknown」 (every item offered) within the bound; the read fills the cache', async () => {
    let release!: (text: string) => void, reads = 0;
    const credentials = new HermesProviderCredentials(() => { reads++; return new Promise<string>(resolve => { release = resolve; }); });
    const started = performance.now();
    expect(await credentials.providersWithin(30)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
    release('anthropic (1 credential):\n');
    await Bun.sleep(0);
    expect([...(await credentials.providersWithin(30))!]).toEqual(['anthropic']);
    expect(reads).toBe(1);
  });

  test('an expired cache answers with the last known list at once and refreshes in the background', async () => {
    let clock = 0, reads = 0, release: ((text: string) => void) | null = null;
    const credentials = new HermesProviderCredentials(() => {
      reads++;
      if (reads === 1) return Promise.resolve('anthropic (1 credential):\n');
      return new Promise<string>(resolve => { release = resolve; });
    }, 30_000, () => clock);
    expect([...(await credentials.providersWithin(30))!]).toEqual(['anthropic']);
    clock = 60_000;
    expect([...(await credentials.providersWithin(30))!]).toEqual(['anthropic']);
    expect(reads).toBe(2);
    release!('anthropic (1 credential):\nopenai-codex (1 credential):\n');
    await Bun.sleep(0);
    expect([...(await credentials.providersWithin(30))!].sort()).toEqual(['anthropic', 'openai-codex']);
  });

  test('the gateway answers a probe built on a slow reader without waiting for it', async () => {
    const {service} = fixture();
    const owner = 'internet:host:controller'; service.setRemoteAccess(owner, true);
    const credentials = new HermesProviderCredentials(() => new Promise<string>(() => {}));
    const gateway = createAiTerminalRemoteGateway({service, active: () => true, resolve: async () => [{controlId: 'control-0001', runtimeTargetId: targetId}],
      launchChoices: async () => ({hermes: hermesVariantItems(await credentials.providersWithin(50)).map(({variant, available}) => ({variant, available}))})});
    const started = performance.now();
    const answer = await gateway({operation: 'launch-choices', requestId: rid()}, [], owner);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(answer).toEqual({launchChoices: {hermes: [{variant: 'claude', available: true}, {variant: 'codex', available: true}]}});
  });
});

describe('phone sheet: what is shown and sent', () => {
  test('without an answer the four AIs, as before; with one the offered variants beside Hermes', () => {
    expect(remoteLaunchChoiceItems(null).map(item => item.value)).toEqual(['codex', 'claude', 'hermes', 'agy']);
    const items = remoteLaunchChoiceItems({hermes: [{variant: 'claude', available: true}, {variant: 'codex', available: false}]});
    expect(items.map(item => [item.value, item.label, item.disabled])).toEqual([
      ['codex', 'Codex CLI', false], ['claude', 'Claude Code', false], ['hermes', 'Hermes', false],
      ['hermes:claude', 'Hermes · Claude', false], ['hermes:codex', 'Hermes · Codex', true], ['agy', 'Antigravity', false]]);
    // Only what the Mac named.
    expect(remoteLaunchChoiceItems({hermes: [{variant: 'codex', available: true}]}).map(item => item.value)).toEqual(['codex', 'claude', 'hermes', 'hermes:codex', 'agy']);
  });

  test('a variant is sent only for Hermes and only when the Mac offered it available', () => {
    const choices = {hermes: [{variant: 'claude' as const, available: true}, {variant: 'codex' as const, available: false}]};
    expect(remoteLaunchVariant('hermes', 'claude', choices)).toBe('claude');
    expect(remoteLaunchVariant('hermes', 'codex', choices)).toBeNull();
    expect(remoteLaunchVariant('hermes', 'claude', null)).toBeNull();
    expect(remoteLaunchVariant('codex', 'claude', choices)).toBeNull();
    expect(remoteLaunchVariant('hermes', null, choices)).toBeNull();
    expect(remoteLaunchVariantHint('claude')).toContain('Claude');
    expect(remoteLaunchVariantHint('claude')).toContain('바꾸지 않습니다');
  });

  test('asked only from the person\'s own Mac, never through a community device', () => {
    expect(remoteLaunchChoicesAllowed(true, 'remote:relay')).toBe(true);
    expect(remoteLaunchChoicesAllowed(false, 'local')).toBe(false);
    expect(remoteLaunchChoicesAllowed(true, 'community:0123456789abcdef')).toBe(false);
  });
});
