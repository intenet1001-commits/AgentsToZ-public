/**
 * 「Hermes 로그인」 (2026-12-20): Hermes · Claude/Codex are judged by this Mac's Hermes provider names and status words,
 * signed in through Hermes's own OAuth command in a visible Terminal, and refused before launch without a usable login.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {renderToStaticMarkup} from 'react-dom/server';
import {AiTerminalService} from '../src/aiTerminalService';
import {
  HERMES_SIGN_IN_WHERE, HermesProviderCredentials, hermesAuthProviderStates, hermesAuthProviders, hermesAuthRowClass,
  hermesProviderRefusal, hermesUsableProviders,
} from '../src/hermesProviderCredentials';
import {
  HERMES_SIGN_IN_PATH, hermesSignInArgs, hermesSignInItems, hermesSignInManualCommand, hermesSignInShellCommand,
  normalizeHermesSignInView, parseHermesSignInVariant,
} from '../src/hermesSignIn';
import {HERMES_VARIANTS, hermesVariantItems, hermesVariantModel, normalizeHermesVariantView} from '../src/hermesVariants';
import {checkHermesExternalVariant, hermesExternalVariantItems, HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED} from '../src/hermesExternalVariants';
import {applyMcpHermesSignIn, MCP_HERMES_SIGN_IN_REQUIRED, mcpLaunchAsksHermesSignIn, prepareMcpAgentLaunch} from '../src/agentstozMcpAgentChoice';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {HermesSignInPanel} from '../src/HermesSignInPanel';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** The exact row shape Hermes v1.0.7 prints (hermes_cli/auth_commands.py auth_list_command), with made-up labels/ids. */
const row = (n: number, label: string, status = '', marker = '') =>
  `  #${n}  ${label.padEnd(20)} ${'oauth'.padEnd(7)} id=a1b2c${n} priority=${n - 1} manual${status} ${marker}`.trimEnd();

describe('parser: provider names and status words only', () => {
  test('a provider whose every row is signed out needs sign-in again; one healthy row keeps it usable', () => {
    const stdout = [
      'anthropic (2 credentials):',
      row(1, 'work', '', '←'),
      row(2, 'claude_code', ' signed out invalid_grant (left rotation; sign in again)'),
      '',
      'openai-codex (2 credentials):',
      row(1, 'me@example', ' signed out invalid_grant (left rotation; sign in again)'),
      row(2, 'second', ' auth failed invalid_token (401) (re-auth may be required)'),
      '        cooling down for gpt-6.1-sol (3h 2m left)',
      '  Model cooldowns expire on their own; `hermes auth reset openai-codex` clears them now.',
      '',
      'xai-oauth (1 credentials):',
      row(1, 'x', ' rate-limited usage_limit (429) (2h 4m left)'),
      '',
      'nous (1 credentials):',
      row(1, 'n', ' rate-limited usage_limit (429) (ready to retry)'),
    ].join('\n');
    const states = hermesAuthProviderStates(stdout);
    expect([...states]).toEqual([['anthropic', 'usable'], ['openai-codex', 'needs-sign-in'], ['xai-oauth', 'limited'], ['nous', 'usable']]);
    expect([...hermesUsableProviders(states)]).toEqual(['anthropic', 'nous']);
    // The header list is unchanged: every provider Hermes names.
    expect(hermesAuthProviders(stdout)).toEqual(['anthropic', 'openai-codex', 'xai-oauth', 'nous']);
  });

  test('a label is never read: decoy words and a decoy priority column in the label change nothing', () => {
    // A person may name a credential anything; it is printed before the id and priority columns.
    expect(hermesAuthRowClass(row(1, 'signed out priority=0 x'))).toBe('usable');
    expect(hermesAuthRowClass(row(1, 'rate-limited exhausted'))).toBe('usable');
    expect(hermesAuthRowClass(row(1, 'ok label', ' signed out'))).toBe('sign-in');
    expect(hermesAuthRowClass(row(1, 'ok', ' exhausted (12m left)'))).toBe('limited');
    expect(hermesAuthRowClass(row(1, 'ok', ' exhausted'))).toBe('limited');
  });

  test('an unknown shape never refuses: a header with no readable row and an odd row count as usable', () => {
    expect([...hermesAuthProviderStates('anthropic (1 credentials):\n')]).toEqual([['anthropic', 'usable']]);
    expect([...hermesAuthProviderStates('anthropic (1 credentials):\n  #1  something new without columns\n')]).toEqual([['anthropic', 'usable']]);
    expect([...hermesAuthProviderStates('anthropic (1 credentials):\n' + row(1, 'a', ' quarantined for review'))]).toEqual([['anthropic', 'usable']]);
    // A row outside any group, and a header-looking indented line, belong to nobody.
    expect([...hermesAuthProviderStates(row(1, 'a', ' signed out') + '\n  anthropic (1 credentials):')]).toEqual([]);
  });

  test('the parser keeps no row text: its output holds provider names and three words', () => {
    const states = hermesAuthProviderStates(['openai-codex (1 credentials):', row(1, 'sk-secret-label', ' signed out')].join('\n'));
    expect(JSON.stringify([...states])).not.toContain('secret');
    expect(JSON.stringify([...states])).not.toContain('a1b2c');
  });

  test('every refusal says what is wrong and where to sign in, never a credential', () => {
    expect(hermesProviderRefusal('openai-codex', 'usable')).toBeNull();
    for (const state of ['needs-sign-in', 'limited', 'missing'] as const) {
      const text = hermesProviderRefusal('openai-codex', state)!;
      expect(text).toContain('Codex(openai-codex)');
      expect(text).toContain(HERMES_SIGN_IN_WHERE);
    }
    expect(hermesProviderRefusal('anthropic', 'needs-sign-in')).toContain('다시 로그인');
    expect(hermesProviderRefusal('anthropic', 'missing')).toContain('로그인이 없습니다');
  });

  test('the cache answers usable providers only, and invalidate() asks Hermes again', async () => {
    let runs = 0, text = 'openai-codex (1 credentials):\n' + row(1, 'a', ' signed out');
    const credentials = new HermesProviderCredentials(async () => { runs++; return text; }, 30_000, () => 1_000);
    expect([...(await credentials.providers())!]).toEqual([]);
    expect((await credentials.states())!.get('openai-codex')).toBe('needs-sign-in');
    expect(runs).toBe(1);
    text = 'openai-codex (2 credentials):\n' + row(1, 'a', ' signed out') + '\n' + row(2, 'b');
    credentials.invalidate();
    expect([...(await credentials.providers())!]).toEqual(['openai-codex']);
    expect(runs).toBe(2);
    // A reader that throws synchronously is still 「could not ask」.
    const broken = new HermesProviderCredentials(() => { throw new Error('no hermes'); });
    expect(await broken.states()).toBeNull();
  });
});

describe('sign-in command: Hermes\'s own OAuth, fixed argv per provider', () => {
  test('Claude → anthropic, Codex → openai-codex, Antigravity → none', () => {
    expect(hermesSignInArgs('claude')).toEqual(['auth', 'add', 'anthropic', '--type', 'oauth']);
    expect(hermesSignInArgs('codex')).toEqual(['auth', 'add', 'openai-codex', '--type', 'oauth']);
    expect(hermesSignInArgs('antigravity')).toBeNull();
    expect(hermesSignInManualCommand('codex')).toBe('hermes auth add openai-codex --type oauth');
    expect(parseHermesSignInVariant('codex')).toBe('codex');
    for (const junk of ['gemini', 'openai-codex', '', null, 1]) expect(parseHermesSignInVariant(junk)).toBeNull();
  });

  test('the Terminal line pins the app\'s Hermes home (or clears a shell one) and quotes every path', () => {
    expect(hermesSignInShellCommand('codex', '/Users/me/.local/bin/hermes', undefined))
      .toBe(`env -u HERMES_HOME /Users/me/.local/bin/hermes auth add openai-codex --type oauth; echo; echo '끝났으면 이 창을 닫고 아젠투지의 「Hermes 로그인」에서 「다시 확인」을 누르세요.'`);
    expect(hermesSignInShellCommand('claude', '/Applications/My Tools/hermes', "/Users/me/hermes home's"))
      .toMatch(/^env HERMES_HOME='\/Users\/me\/hermes home'\\''s' '\/Applications\/My Tools\/hermes' auth add anthropic --type oauth; /);
    expect(() => hermesSignInShellCommand('antigravity', '/bin/hermes', undefined)).toThrow(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
    expect(() => hermesSignInShellCommand('codex', 'hermes', undefined)).toThrow();
    expect(() => hermesSignInShellCommand('codex', '/bin/hermes\nrm -rf ~', undefined)).toThrow();
    expect(() => hermesSignInShellCommand('codex', '/bin/hermes', 'relative/home')).toThrow();
  });
});

describe('rows and views', () => {
  test('per variant: signed in, needs sign-in again, missing; Antigravity off with the honest reason', () => {
    const states = hermesAuthProviderStates(['anthropic (1 credentials):', row(1, 'a'), '', 'openai-codex (1 credentials):', row(1, 'b', ' signed out')].join('\n'));
    const view = hermesSignInItems(states, {terminal: true});
    expect(view.checked).toBe(true);
    expect(view.items.map(item => [item.variant, item.state, item.canSignIn])).toEqual([['claude', 'usable', true], ['codex', 'needs-sign-in', true], ['antigravity', 'unsupported', false]]);
    expect(view.items[2]!.reason).toBe(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
    expect(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED).toContain('google-ai-ultra');
    expect(hermesSignInItems(new Map(), {terminal: false}).items.map(item => [item.state, item.canSignIn])).toEqual([['missing', false], ['missing', false], ['unsupported', false]]);
    expect(hermesSignInItems(null, {terminal: true}).items.map(item => item.state)).toEqual(['unknown', 'unknown', 'unsupported']);
  });

  test('a malformed answer never becomes a sign-in button or a usable row', () => {
    const view = normalizeHermesSignInView({items: [{variant: 'codex', state: 'usable', canSignIn: true}, {variant: 'antigravity', state: 'usable', canSignIn: true}, {variant: 'x', state: 'usable'}], checked: true, terminal: false});
    expect(view.items.map(item => [item.variant, item.state, item.canSignIn])).toEqual([['claude', 'unknown', false], ['codex', 'usable', false], ['antigravity', 'usable', false]]);
    expect(normalizeHermesSignInView(null).checked).toBe(false);
  });

  test('the launch lists carry the reason; the picker view keeps it and drops junk', () => {
    const states = new Map([['anthropic', 'needs-sign-in' as const]]);
    const items = hermesVariantItems(hermesUsableProviders(states), states);
    expect(items.map(item => [item.variant, item.available])).toEqual([['claude', false], ['codex', false]]);
    expect(items[0]!.reason).toContain('Claude(anthropic) 로그인이 모두 끊겼습니다');
    expect(items[1]!.reason).toContain('Codex(openai-codex) 로그인이 없습니다');
    expect(normalizeHermesVariantView({items, checked: true}).items[0]!.reason).toBe(items[0]!.reason);
    expect(normalizeHermesVariantView({items: [{...items[0], reason: 7}], checked: true}).items[0]!.reason).toBeUndefined();
    // External terminal items say the same thing.
    const external = hermesExternalVariantItems('terminal', hermesUsableProviders(states), {states});
    expect(external.find(item => item.variant === 'claude')!.reason).toContain('다시 로그인');
    expect(checkHermesExternalVariant('terminal', 'codex', new Set(), {states})).toMatchObject({ok: false, error: expect.stringContaining('로그인이 없습니다')});
  });

  test('the panel renders its first state without reading or showing a credential', () => {
    const html = renderToStaticMarkup(<HermesSignInPanel transport={async () => ({hermesSignIn: null})}/>);
    expect(html).toContain('Hermes 로그인');
    expect(html).toContain('코드·토큰은 아젠투지가 보지도 저장하지도 않습니다');
    expect(html).toContain('data-testid="hermes-sign-in-recheck"');
  });
});

// ---------------------------------------------------------------- the launch gate

const services: AiTerminalService[] = [], dirs: string[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.shutdown()));
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});
const targetId = 'project-fixture-123';
function fixture(gate?: (provider: string) => Promise<string | null>) {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-hermes-sign-in-')); dirs.push(dir);
  const launches: string[][] = [], asked: string[] = [];
  let nextPid = 4_300_000;
  const spawn = (args: string[], options: any) => {
    launches.push(args);
    let settle!: (code: number) => void;
    const exited = new Promise<number>(resolve => { settle = resolve; });
    queueMicrotask(() => options.terminal.data(null, new TextEncoder().encode('> ')));
    return {pid: ++nextPid, exited, kill: () => { options.terminal.exit?.(); settle(143); },
      terminal: {write: (data: string) => Buffer.byteLength(data), resize() {}, close() {}}};
  };
  const service = new AiTerminalService({
    resolveTarget: async id => { if (id !== targetId) throw new Error('unregistered'); return {cwd: dir}; },
    executable: () => '/bin/sh', spawn: spawn as any, signalGroup: () => {}, activitySampler: false,
    ...(gate ? {hermesProviderGate: async (provider: string) => { asked.push(provider); return gate(provider); }} : {}),
  });
  services.push(service);
  return {service, launches, asked};
}
const rid = () => 'request-' + crypto.randomUUID();
const hermesStart = (extra: Record<string, unknown> = {}) => ({operation: 'start', requestId: rid(), targetId, agent: 'hermes', cols: 80, rows: 24, ...extra});

describe('gate: refused before Hermes starts', () => {
  const states = new Map([['anthropic', 'usable' as const], ['openai-codex', 'needs-sign-in' as const]]);
  const gate = async (provider: string) => hermesProviderRefusal(provider, states.get(provider as 'anthropic') ?? 'missing');

  test('this Mac\'s panel start: Codex without a usable login is refused with the reason, nothing spawns; Claude starts', async () => {
    const {service, launches, asked} = fixture(gate);
    await expect(service.perform(hermesStart(), undefined, {launchModel: hermesVariantModel('codex')})).rejects.toThrow('Codex(openai-codex) 로그인이 모두 끊겼습니다');
    expect(launches).toEqual([]);
    await service.perform(hermesStart(), undefined, {launchModel: hermesVariantModel('claude')});
    expect(launches.at(-1)!.join(' ')).toContain('--provider anthropic');
    // Plain Hermes is never judged.
    await service.perform(hermesStart());
    expect(asked).toEqual(['openai-codex', 'anthropic']);
  });

  test('a phone\'s variant start goes through the same gate', async () => {
    const {service, launches} = fixture(gate);
    const owner = 'internet:host:controller'; service.setRemoteAccess(owner, true);
    const authority = {owner, targets: new Set([targetId])};
    await expect(service.perform(hermesStart({hermesVariant: 'codex'}), authority)).rejects.toThrow(HERMES_SIGN_IN_WHERE);
    expect(launches).toEqual([]);
    for (const variant of HERMES_VARIANTS.filter(v => v === 'claude')) await service.perform(hermesStart({hermesVariant: variant}), authority);
    expect(launches).toHaveLength(1);
  });

  test('without the dependency (tests, other embedders) nothing changes', async () => {
    const {service, launches} = fixture();
    await service.perform(hermesStart(), undefined, {launchModel: hermesVariantModel('codex')});
    expect(launches.at(-1)!.join(' ')).toContain('--provider openai-codex');
  });
});

// ---------------------------------------------------------------- MCP

describe('MCP prepare_agent_launch reports needs Hermes sign-in', () => {
  const answer = (codex: string) => hermesSignInItems(new Map([['anthropic', 'usable' as const], ...(codex === 'missing' ? [] : [['openai-codex', codex as 'needs-sign-in']] as const)]), {terminal: true});

  test('the variant question marks Codex unsupported with the reason and keeps Claude', () => {
    const question = prepareMcpAgentLaunch({agent: 'hermes', surface: 'internal'});
    expect(mcpLaunchAsksHermesSignIn(question)).toBe(true);
    const applied = applyMcpHermesSignIn(question, answer('needs-sign-in')) as any;
    expect(applied.credentials).toBe('hermes-sign-in-checked');
    const codex = applied.choices.find((choice: any) => choice.hermesVariant === 'codex');
    expect(codex.supported).toBe(false);
    expect(codex.unsupportedReason.startsWith(`${MCP_HERMES_SIGN_IN_REQUIRED}: `)).toBe(true);
    expect(codex.executionRoutes).toBeUndefined();
    expect(applied.choices.find((choice: any) => choice.hermesVariant === 'claude').supported).toBe(true);
    // Antigravity keeps its own reason (not a sign-in).
    expect(applied.choices.find((choice: any) => choice.hermesVariant === 'antigravity').unsupportedReason).toBe(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
  });

  test('a ready Codex draft is refused; a ready Claude draft stays ready; no answer changes nothing', () => {
    const ready = prepareMcpAgentLaunch({agent: 'hermes', surface: 'internal', hermesVariant: 'codex'});
    expect(ready.ready).toBe(true);
    const refused = applyMcpHermesSignIn(ready, answer('missing')) as any;
    expect(refused).toMatchObject({ready: false, effect: 'agent-launch-refused', credentials: 'hermes-sign-in-checked'});
    expect(refused.error).toStartWith(MCP_HERMES_SIGN_IN_REQUIRED);
    const claude = prepareMcpAgentLaunch({agent: 'hermes', surface: 'internal', hermesVariant: 'claude'});
    expect(applyMcpHermesSignIn(claude, answer('missing'))).toMatchObject({ready: true, credentials: 'hermes-sign-in-checked'});
    expect(applyMcpHermesSignIn(ready, undefined)).toEqual(ready);
    expect(applyMcpHermesSignIn(ready, hermesSignInItems(null, {terminal: true}))).toEqual(ready);
    // Not a Hermes preset: never asks the host.
    expect(mcpLaunchAsksHermesSignIn(prepareMcpAgentLaunch({agent: 'codex', surface: 'internal'}))).toBe(false);
    expect(mcpLaunchAsksHermesSignIn(prepareMcpAgentLaunch({agent: 'hermes', surface: 'internal', hermesVariant: 'default'}))).toBe(false);
  });

  test('the control action carries nothing else, and the MCP server asks it only for a Hermes preset', () => {
    expect(parseAgentsToZUseActionRequest({action: 'hermes-sign-in-status', controllerPortId: 'controller-id'}).action).toBe('hermes-sign-in-status');
    expect(() => parseAgentsToZUseActionRequest({action: 'hermes-sign-in-status', controllerPortId: 'controller-id', variant: 'codex'})).toThrow();
    const server = read('agentstoz-use-mcp-server.ts');
    expect(server).toContain("if(mcpLaunchAsksHermesSignIn(result)){");
    expect(server).toContain("callLocalControl({action:'hermes-sign-in-status',controllerPortId:controller},env,transport).catch(()=>null)");
  });
});

describe('host wiring (source pins)', () => {
  const api = read('api-server.ts');
  test('the sign-in route is local management only, opens Terminal with the fixed command, and forgets the cache', () => {
    expect(api).toContain('|| url.pathname === HERMES_SIGN_IN_PATH ||');
    expect(HERMES_SIGN_IN_PATH).toBe('/api/agent-runtime/hermes-sign-in');
    const route = api.slice(api.indexOf('if (url.pathname === HERMES_SIGN_IN_PATH) {'), api.indexOf("if (url.pathname === '/api/agent-runtime/quick-labels')"));
    expect(route).toContain("const command=hermesSignInShellCommand(variant,executable,process.env.HERMES_HOME||undefined);");
    expect(route).toContain("await openTerminalWithCmd(command,homedir(),");
    expect(route).toContain('hermesProviderCredentials.invalidate();');
    expect(route).toContain("if(body.fresh===true)hermesProviderCredentials.invalidate();");
    // Never reads the Terminal or any credential file.
    expect(route).not.toContain('auth.json');
    expect(route).not.toMatch(/stdout|readFile/);
  });

  test('every Workroom start passes the gate; the external launches judge by state; the check and the sign-in share one CLI', () => {
    expect(api).toContain('hermesProviderGate:provider=>hermesProviderGate(provider),');
    expect(api).toContain('return planHermesExternalLaunch(surface, raw, states ? hermesUsableProviders(states) : null, { windows: IS_WIN, states });');
    expect(api).toContain('const executable = hermesCliExecutable();');
    expect(api).toContain("const executable=hermesCliExecutable();");
  });

  test('onboarding and 앱 설정 both show the panel', () => {
    expect(read('src/OnboardingInfrastructureCenter.tsx')).toContain('<HermesSignInPanel/>');
    expect(read('src/AiLoginAccounts.tsx')).toContain('<HermesSignInPanel compact registeredAccounts/>');
  });
});
