/**
 * 2026-12-20 — 「외부 터미널이나 외부앱을 열때 헤르메스는 클로드코드,코덱스,안티그래비티 를 선택할수있는 기능」.
 * The Hermes buttons of 「외부 터미널」 and 「외부 공급자 앱」 take the Workroom's own Hermes variants (src/hermesExternalVariants.ts):
 * a terminal launch starts exactly the Workroom argv, the Hermes app takes only 「기본」 (it has no launch-time model), and
 * Antigravity is offered nowhere because the installed Hermes has no provider for it. The same rules reach MCP.
 */
import {describe, expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {hermesVariantModel} from '../src/hermesVariants';
import {
  HERMES_EXTERNAL_ANTIGRAVITY_MENU_NOTE, HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED, HERMES_EXTERNAL_APP_UNSUPPORTED, HERMES_EXTERNAL_VARIANTS, HERMES_EXTERNAL_WINDOWS_UNSUPPORTED,
  checkHermesExternalVariant, hermesExternalPressPlan, hermesExternalVariantItems, hermesExternalVariantKey, hermesExternalVariantLabel,
  hermesOpenCodeAppVariantError, readHermesExternalVariant, writeHermesExternalVariant,
} from '../src/hermesExternalVariants';
import {HermesExternalVariantError, hermesExternalChatArgs, hermesExternalReceipt, planHermesExternalLaunch, withHermesExternalArgs} from '../src/hermesExternalLaunch';
import {externalCliEffortCommand} from '../src/externalCliEffortCommand';
import {externalCliCommandLine} from '../src/externalCliEffortHost';
import {herdrAgentCommandLine} from '../src/herdrLaunch';
import {HermesVariantSplit, hermesViewProviders} from '../src/HermesVariantSplit';
import {agentstozMcpAgentChoice, prepareMcpAgentLaunch} from '../src/agentstozMcpAgentChoice';
import {AGENTSTOZ_USE_MCP_TOOLS, agentsToZUseMcpActionForTool, agentsToZUseUnconfirmedOptions} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';

const BOTH = new Set(['anthropic', 'openai-codex']);
const BIN = '/Users/Alice Smith/.local/bin/hermes', HOST = '/Applications/Agents To Z.app/Contents/MacOS/agentstoz-api-sidecar';
const APP_DATA = '/Users/owner/Library/Application Support/com.portmanager.portmanager';
/** The Workroom start's own argv for a variant (aiTerminalLaunchArgs, the path every Workroom Hermes takes). */
const workroomArgv = (variant: 'claude' | 'codex') => aiTerminalLaunchArgs('hermes', 's', undefined, false, null, null, false, null, hermesVariantModel(variant));
const sh = async (script: string) => {
  const child = Bun.spawn(['/bin/sh', '-c', script], {stdout: 'pipe', stderr: 'pipe'});
  const out = await new Response(child.stdout).text(); expect(await child.exited).toBe(0);
  return out.replace(/\n$/, '').split('\n');
};
const apiSource = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
const appSource = readFileSync(join(import.meta.dir, '..', 'src', 'App.tsx'), 'utf8');
const routeBody = (route: string) => {
  const start = apiSource.indexOf(`if (url.pathname === "${route}"`); expect(start).toBeGreaterThan(0);
  return apiSource.slice(start, apiSource.indexOf('if (url.pathname === "', start + 10));
};

describe('which Hermes variant each external surface can run', () => {
  test('the four items, judged per surface with the Workroom\'s own presets and credential names', () => {
    expect([...HERMES_EXTERNAL_VARIANTS]).toEqual(['default', 'claude', 'codex', 'antigravity']);
    const terminal = hermesExternalVariantItems('terminal', BOTH);
    expect(terminal.map(item => [item.variant, item.label, item.supported])).toEqual([
      ['default', 'Hermes · 기본', true], ['claude', 'Hermes · Claude', true], ['codex', 'Hermes · Codex', true], ['antigravity', 'Hermes · Antigravity', false]]);
    expect(terminal[1]).toMatchObject({model: 'claude-opus-5-5', provider: 'anthropic'});
    expect(terminal[2]).toMatchObject({model: hermesVariantModel('codex').model, provider: 'openai-codex'});
    expect(terminal[3]!.reason).toBe(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
    // A provider this Mac's Hermes has no credential for is off with the Workroom's own wording; unknown (null) stays offered.
    const noCodex = hermesExternalVariantItems('terminal', new Set(['anthropic']));
    expect(noCodex.map(item => item.supported)).toEqual([true, true, false, false]);
    expect(noCodex[2]!.reason).toContain('openai-codex 자격이 없습니다');
    expect(hermesExternalVariantItems('terminal', null).map(item => item.supported)).toEqual([true, true, true, false]);
    expect(hermesExternalVariantItems('terminal', BOTH, {windows: true}).map(item => item.reason ?? null)).toEqual([null, HERMES_EXTERNAL_WINDOWS_UNSUPPORTED, HERMES_EXTERNAL_WINDOWS_UNSUPPORTED, HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED]);
    // Hermes Desktop takes no model at launch: only 「기본」, and the reason says where the model is changed.
    const app = hermesExternalVariantItems('app', BOTH);
    expect(app.map(item => item.supported)).toEqual([true, false, false, false]);
    expect(app.slice(1, 3).map(item => item.reason)).toEqual([HERMES_EXTERNAL_APP_UNSUPPORTED, HERMES_EXTERNAL_APP_UNSUPPORTED]);
    expect(app[3]!.reason).toBe(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
  });
  test('the host check: absent is 「기본」, junk and unsupported items are refused with the reason, never converted', () => {
    expect(checkHermesExternalVariant('terminal', undefined, BOTH)).toEqual({ok: true, variant: 'default', launchModel: null});
    expect(checkHermesExternalVariant('app', 'default', BOTH)).toEqual({ok: true, variant: 'default', launchModel: null});
    expect(checkHermesExternalVariant('terminal', 'claude', BOTH)).toEqual({ok: true, variant: 'claude', launchModel: hermesVariantModel('claude')});
    for (const junk of ['CLAUDE', 'gemini', 'hermes:claude', 7, {}, ''])
      expect(checkHermesExternalVariant('terminal', junk, BOTH)).toMatchObject({ok: false, variant: null});
    expect(checkHermesExternalVariant('terminal', 'antigravity', BOTH)).toEqual({ok: false, variant: 'antigravity', error: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED});
    expect(checkHermesExternalVariant('app', 'codex', BOTH)).toEqual({ok: false, variant: 'codex', error: HERMES_EXTERNAL_APP_UNSUPPORTED});
    expect(checkHermesExternalVariant('terminal', 'claude', new Set(['openai-codex']))).toMatchObject({ok: false, error: expect.stringContaining('anthropic 자격이 없습니다')});
  });
});

describe('argv per variant per surface — the Workroom\'s exact `hermes chat -m … --provider …`', () => {
  test('the plan\'s arguments are the Workroom start\'s own, and 「기본」 adds nothing', () => {
    for (const variant of ['claude', 'codex'] as const) {
      const plan = planHermesExternalLaunch('terminal', variant, BOTH);
      expect(plan.args).toEqual(workroomArgv(variant));
      expect(hermesExternalReceipt(plan)).toEqual({hermesVariant: variant, launchModel: hermesVariantModel(variant)});
    }
    expect(workroomArgv('claude')).toEqual(['chat', '-m', 'claude-opus-5-5', '--provider', 'anthropic']);
    for (const raw of [undefined, null, 'default']) expect(planHermesExternalLaunch('terminal', raw, BOTH)).toEqual({variant: 'default', launchModel: null, args: []});
    expect(hermesExternalChatArgs(null)).toEqual([]);
    expect(withHermesExternalArgs(`'${BIN}'`, [])).toBe(`'${BIN}'`);
    for (const [surface, variant] of [['terminal', 'antigravity'], ['app', 'claude'], ['app', 'antigravity']] as const)
      expect(() => planHermesExternalLaunch(surface, variant, BOTH)).toThrow(HermesExternalVariantError);
    expect(() => planHermesExternalLaunch('terminal', 'claude', BOTH, {windows: true})).toThrow(HERMES_EXTERNAL_WINDOWS_UNSUPPORTED);
  });
  test.skipIf(process.platform === 'win32')('iTerm·Terminal·cmux·Orca: the effort wrapper runs that exact argv in the CLI\'s shell', async () => {
    for (const variant of ['claude', 'codex'] as const) {
      const command = withHermesExternalArgs(`'${BIN}'`, planHermesExternalLaunch('terminal', variant, BOTH).args);
      const line = externalCliEffortCommand({agent: 'hermes', executable: BIN, command, appDataDir: APP_DATA, launcher: [HOST], platform: 'darwin'});
      // What the sidecar host receives (the same probe tests/external-cli-launch-effort.test.ts uses).
      const handed = await sh(line.replace(`'${HOST}'`, `/bin/sh -c 'printf "%s\\n" "$@"' probe`));
      expect(handed).toEqual(['--agentstoz-effort-cli', 'hermes', BIN, command]);
      // What the host then runs in the CLI's own shell: the bare executable followed by the Workroom's argv.
      const ran = await sh(externalCliCommandLine('hermes', command, [], []).replace(`'${BIN}'`, `printf '%s\\n' '${BIN}'`));
      expect(ran).toEqual([BIN, ...workroomArgv(variant)]);
    }
  });
  test.skipIf(process.platform === 'win32')('Herdr: the pane\'s own process is Hermes with the same argv (no wrapper)', async () => {
    for (const variant of ['claude', 'codex'] as const) {
      const command = withHermesExternalArgs(herdrAgentCommandLine(BIN, null), planHermesExternalLaunch('terminal', variant, BOTH).args);
      expect(await sh(command.replace(`'${BIN}'`, `printf '%s\\n' '${BIN}'`))).toEqual([BIN, ...workroomArgv(variant)]);
    }
  });
  test('every sidecar route checks the variant before opening and passes only the planned arguments', () => {
    const agentCli = apiSource.slice(apiSource.indexOf('function agentCli('), apiSource.indexOf('function herdrAppEffortLine('));
    expect(agentCli).toContain('const command = withHermesExternalArgs(bypass ? `${bin} ${AGENT_BYPASS_FLAG[name]}` : bin, launchArgs);');
    const helper = apiSource.slice(apiSource.indexOf('async function hermesExternalLaunchPlan('), apiSource.indexOf('const hermesVariantRefusal'));
    // The CLI is asked only when a variant is named: a plain Hermes press starts as before.
    expect(helper).toContain("const named = raw !== undefined && raw !== null && raw !== 'default';");
    // Judged by state (2026-12-20): a provider whose every login is signed out is not offered, with its own reason.
    expect(helper).toContain('const states = named ? await hermesProviderCredentials.states() : null;');
    expect(helper).toContain('states ? hermesUsableProviders(states) : null, { windows: IS_WIN, states }');
    const terminal = routeBody('/api/open-terminal-hermes');
    expect(terminal).toContain("const variant = await hermesExternalLaunchPlan('terminal', hermesVariant);");
    expect(terminal).toContain("terminalAgentCli('hermes', false, variant.args)");
    const cmux = routeBody('/api/open-cmux-hermes');
    expect(cmux).toContain("agentCli('hermes', false, undefined, undefined, variant.args)");
    const herdr = routeBody('/api/open-herdr-agent');
    expect(herdr).toContain("agentKind === 'hermes' ? await hermesExternalLaunchPlan('terminal', hermesVariant) : null");
    expect(herdr).toContain('variant?.args ?? []');
    expect(herdr).toContain('forceNew: Boolean(newWindow) || !!variant?.launchModel');
    const orca = routeBody('/api/open-orca-agent');
    expect(orca).toContain("hermesPlan = agent === 'hermes' ? await hermesExternalLaunchPlan('terminal', hermesVariant) : null");
    expect(orca).toContain(': agentCli(spec.agentName, bypass, taskArgs ?? undefined, taskEffort, hermesPlan?.args ?? [])');
    // A pinned tab is never reused, never remembered as plain Hermes, and carries its own title marker.
    expect(orca).toContain('if (effectiveFloating && newWindow !== true && !taskArgs && !hermesPinned) {');
    expect(orca).toContain('if (newWindow !== true && !taskArgs && !hermesPinned) {');
    expect(orca).toContain('if (effectiveFloating && !hermesPinned) {');
    expect(orca).toContain('const titleAgent = hermesPlan?.launchModel ? `hermes-${hermesPlan.variant}` : managedAgent;');
    for (const body of [terminal, cmux, herdr, orca]) expect(body).toContain('hermesExternalReceipt(');
    const app = apiSource.slice(apiSource.indexOf('async function openCodeAppResponse('), apiSource.indexOf("if (agent === 'agy') {", apiSource.indexOf('async function openCodeAppResponse(')));
    expect(app).toContain("await hermesExternalLaunchPlan('app', hermesVariant);");
  });
  test('the app never hands a pinned variant to a native command that would drop it', () => {
    const rust = readFileSync(join(import.meta.dir, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
    expect(rust).not.toContain('hermes_variant');
    expect(appSource).toContain("if (isTauri() && !pinned) {\n      return invoke<string>('open_terminal_hermes'");
    expect(appSource).toContain("if (isTauri() && !pinned) {\n        return await invoke<string>('open_orca_agent'");
    expect(appSource).toContain("pinned ? await launchHermesVariantOnSidecar('/api/open-cmux-hermes', {...cmuxBody, hermesVariant: variant})");
    expect(appSource).toContain("openHerdr('hermes', item, context.worktreePath, isNew, variant)");
    // The Workroom route takes the variant itself, exactly as the Workroom picker passes it.
    expect(appSource).toContain("undefined, false, workroomVariant ?? undefined);");
  });
});

describe('the picker: remembered per surface, launched by the Hermes button', () => {
  const store = () => { const map = new Map<string, string>(); return {map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); }}; };
  test('each surface keeps its own last pick; junk and 「기본」 read as 「기본」', () => {
    const storage = store();
    expect(readHermesExternalVariant('terminal', storage)).toBe('default');
    writeHermesExternalVariant('terminal', 'codex', storage);
    expect(readHermesExternalVariant('terminal', storage)).toBe('codex');
    expect(readHermesExternalVariant('app', storage)).toBe('default');
    expect(storage.map.get(hermesExternalVariantKey('terminal'))).toBe('codex');
    writeHermesExternalVariant('terminal', 'default', storage);
    expect(storage.map.has(hermesExternalVariantKey('terminal'))).toBe(false);
    storage.map.set(hermesExternalVariantKey('app'), 'gpt-9');
    expect(readHermesExternalVariant('app', storage)).toBe('default');
    expect(readHermesExternalVariant('app', {getItem: () => { throw new Error('blocked'); }})).toBe('default');
    expect(() => writeHermesExternalVariant('terminal', 'gemini' as never, storage)).toThrow();
  });
  test('a press launches the remembered item, or refuses with the reason — never another model', () => {
    const items = hermesExternalVariantItems('terminal', new Set(['anthropic']));
    expect(hermesExternalPressPlan('claude', items)).toEqual({launch: 'claude'});
    expect(hermesExternalPressPlan('default', items)).toEqual({launch: 'default'});
    expect(hermesExternalPressPlan('codex', items)).toEqual({refused: `Hermes · Codex: ${items[2]!.reason}`});
  });
  test('the shared Workroom view gives the credential names, or null when it could not ask', () => {
    expect(hermesViewProviders({checked: false, items: []})).toBeNull();
    expect([...hermesViewProviders({checked: true, items: [
      {variant: 'claude', choice: 'hermes:claude', label: '', provider: 'anthropic', model: 'm', available: true},
      {variant: 'codex', choice: 'hermes:codex', label: '', provider: 'openai-codex', model: 'm', available: false}]})!]).toEqual(['anthropic']);
  });
  const render = (props: Partial<Parameters<typeof HermesVariantSplit>[0]>) => renderToStaticMarkup(React.createElement(HermesVariantSplit, {
    surface: 'terminal', testId: 'worktree-hermes-agent', style: {}, onLaunch: () => {}, onRefused: () => {}, children: 'Hermes', ...props}));
  test('closed: the Hermes button as before plus one small caret that names the current item', () => {
    const plain = render({items: hermesExternalVariantItems('terminal', BOTH), remembered: 'default'});
    expect(plain).toContain('data-testid="worktree-hermes-agent"');
    expect(plain).toContain('data-hermes-variant="default"');
    expect(plain).toContain('aria-expanded="false"');
    expect(plain).toContain('aria-label="외부 터미널 Hermes 실행 종류 고르기 (지금: Hermes · 기본)"');
    expect(plain).not.toContain('role="menu"');
    // The wrapper carries no data-testid, so the click sweep keeps the button's scope (worktree-external-terminal>#…).
    expect(plain.match(/data-testid="/g)).toHaveLength(2);
    expect(plain).toMatch(/>Hermes<\/button>/);
    const claude = render({items: hermesExternalVariantItems('terminal', BOTH), remembered: 'claude'});
    expect(claude).toContain('>Hermes · Claude</button>');
    expect(claude).toContain('claude-opus-5-5 · anthropic');
  });
  test('open (terminal): four items, the remembered one checked, Antigravity off with its reason', () => {
    const open = render({items: hermesExternalVariantItems('terminal', BOTH), remembered: 'codex', initialOpen: true});
    expect(open).toContain('role="menu"');
    expect(open.match(/role="menuitemradio"/g)).toHaveLength(4);
    expect(open).toMatch(/aria-checked="true"[^>]*data-variant="codex"/);
    expect(open).toMatch(/disabled=""[^>]*data-variant="antigravity"/);
    // The menu shows one short line for Antigravity; its full reason is the item's tooltip (and the host's refusal).
    expect(open).toContain(HERMES_EXTERNAL_ANTIGRAVITY_MENU_NOTE);
    expect(open).toContain(`title="${HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED}"`);
    expect(open).toContain('고르면 바로 그 종류로 열고');
    expect(open).toContain('현재 Hermes 설정 그대로');
    for (const variant of HERMES_EXTERNAL_VARIANTS) expect(open).toContain(hermesExternalVariantLabel(variant));
  });
  test('open (Hermes app): only 「기본」 is selectable and the menu says why', () => {
    const open = render({surface: 'app', testId: 'worktree-hermes-app', items: hermesExternalVariantItems('app', BOTH), remembered: 'default', initialOpen: true});
    expect(open.match(/disabled=""/g)).toHaveLength(3);
    expect(open).toContain(HERMES_EXTERNAL_APP_UNSUPPORTED);
    expect(open).toContain('aria-label="Hermes 앱 Hermes 실행 종류"');
  });
  test('project and worktree app buttons open the conversation chooser, whose CLI menu passes the selected target and preset', () => {
    expect(appSource.split('<HermesVariantSplit surface="terminal" testId="worktree-hermes-agent"').length - 1).toBe(2);
    expect(appSource.split('data-testid="worktree-hermes-app"').length - 1).toBe(2);
    expect(appSource.split('onLaunch={variant=>{void openHermesMain(portItem,wt.path,false,variant);}}').length - 1).toBe(2);
    expect(appSource).not.toContain('data-testid="worktree-hermes-agent" data-worktree-path={wt.path} onClick');
    // The project card's own 「Hermes CLI」 and 「Hermes 앱」 too.
    expect(appSource).toContain('<HermesVariantSplit surface="terminal" testId="project-hermes-agent"');
    expect(appSource).toContain('onLaunch={variant=>{void openHermesMain(item,undefined,false,variant);}}');
    expect(appSource).toContain('data-testid="project-hermes-app"');
    expect(appSource).not.toContain('surface="app"');
    expect(appSource).toContain('surface="terminal" testId="project-conversation-hermes-cli"');
    expect(appSource).toContain('openHermesMain(choice.item, choice.worktreePath, true, variant)');
  });
});

describe('MCP: open_code_app and prepare_agent_launch take the variant like the Workroom path', () => {
  test('prepare: Orca terminals offer Claude/Codex through open_code_app; the app and Antigravity say why not', () => {
    for (const [surface, supported] of [['internal', [true, true, true, false]], ['orca-floating', [true, true, true, false]], ['orca-worktree', [true, true, true, false]],
      ['app', [true, false, false, false]], ['iterm', [true, false, false, false]]] as const) {
      const result = prepareMcpAgentLaunch({agent: 'hermes', surface});
      if (!result.selectionRequired || result.stage !== 'variant') throw new Error('Expected variant choices');
      expect(result.choices.map(choice => choice.hermesVariant)).toEqual(['default', 'claude', 'codex', 'antigravity']);
      expect(result.choices.map(choice => choice.supported)).toEqual([...supported]);
      expect(result.choices[3]!.unsupportedReason).toBe(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
      if (surface === 'app') expect(result.choices[1]!.unsupportedReason).toBe(HERMES_EXTERNAL_APP_UNSUPPORTED);
      if (surface.startsWith('orca')) expect(result.choices[1]!.executionRoutes).toEqual(['agentstoz_use_open_code_app']);
    }
    for (const hermesVariant of ['claude', 'codex'] as const) {
      expect(prepareMcpAgentLaunch({agent: 'hermes', surface: 'orca-floating', hermesVariant})).toMatchObject({ready: true, performed: false,
        executionRoutes: ['agentstoz_use_open_code_app'], singleLaunch: true, launchModel: hermesVariantModel(hermesVariant), draft: {hermesVariant}});
    }
    expect(prepareMcpAgentLaunch({agent: 'hermes', surface: 'internal', hermesVariant: 'antigravity'})).toMatchObject({effect: 'agent-launch-refused', error: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED});
    expect(prepareMcpAgentLaunch({agent: 'hermes', surface: 'app', hermesVariant: 'claude'})).toMatchObject({effect: 'agent-launch-refused', error: HERMES_EXTERNAL_APP_UNSUPPORTED});
    const where = prepareMcpAgentLaunch({agent: 'hermes', hermesVariant: 'codex'});
    if (!where.selectionRequired || where.stage !== 'surface') throw new Error('Expected surface choices');
    expect(where.choices.filter(choice => choice.hermesVariantSupported).map(choice => choice.surface)).toEqual(['internal', 'orca-floating', 'orca-worktree']);
  });
  test('the open_code_app preflight lets an explicit Orca preset run and refuses the app or Antigravity before the host', () => {
    const open = 'agentstoz_use_open_code_app';
    expect(agentstozMcpAgentChoice(open, {agent: 'hermes', surface: 'orca-floating', hermesVariant: 'claude'})).toBeNull();
    expect(agentstozMcpAgentChoice(open, {agent: 'hermes', surface: 'app', hermesVariant: 'codex'})).toMatchObject({effect: 'agent-launch-refused', error: HERMES_EXTERNAL_APP_UNSUPPORTED});
    expect(agentstozMcpAgentChoice(open, {agent: 'hermes', surface: 'orca-worktree', hermesVariant: 'antigravity'})).toMatchObject({effect: 'agent-launch-refused', error: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED});
    // A team member never takes Antigravity: the strict team parser reports it.
    expect(agentstozMcpAgentChoice('agentstoz_use_create_team', {members: [{agent: 'hermes', hermesVariant: 'antigravity', surface: 'internal'}]})).toBeNull();
  });
  test('the tool call carries claude/codex to the host, validates like the host, and an older host cannot drop it silently', () => {
    const base = {portId: 'project-id', agent: 'hermes', surface: 'orca-floating'};
    const action = agentsToZUseMcpActionForTool('agentstoz_use_open_code_app', {...base, hermesVariant: 'claude'}, 'controller-id');
    expect(action).toMatchObject({action: 'open-code-app', agent: 'hermes', surface: 'orca-floating', hermesVariant: 'claude'});
    expect(parseAgentsToZUseActionRequest(action)).toMatchObject({action: 'open-code-app', agent: 'hermes', hermesVariant: 'claude'});
    expect(agentsToZUseUnconfirmedOptions(action, {hermesVariant: 'claude'})).toEqual([]);
    expect(agentsToZUseUnconfirmedOptions(action, {})).toContain('hermesVariant');
    // 「기본」 stays local: an older host is never asked to understand it.
    expect('hermesVariant' in agentsToZUseMcpActionForTool('agentstoz_use_open_code_app', {...base, surface: 'app', hermesVariant: 'default'}, 'controller-id')).toBe(false);
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_open_code_app', {...base, surface: 'app', hermesVariant: 'claude'}, 'controller-id')).toThrow(HERMES_EXTERNAL_APP_UNSUPPORTED);
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_open_code_app', {...base, hermesVariant: 'antigravity'}, 'controller-id')).toThrow(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
    expect(() => agentsToZUseMcpActionForTool('agentstoz_use_open_code_app', {...base, agent: 'codex', hermesVariant: 'claude'}, 'controller-id')).toThrow('Hermes를 열 때만');
    // The host parser refuses the same shapes a caller could post without the MCP server.
    expect(() => parseAgentsToZUseActionRequest({...action, surface: 'app'})).toThrow(HERMES_EXTERNAL_APP_UNSUPPORTED);
    expect(() => parseAgentsToZUseActionRequest({...action, surface: 'paseo-app'})).toThrow('Hermes 실행 종류를 받지 않습니다');
    expect(() => parseAgentsToZUseActionRequest({...action, agent: 'claude'})).toThrow('Hermes 실행 구성');
    expect(hermesOpenCodeAppVariantError('hermes', undefined, 'claude')).toContain('surface');
  });
  test('the schemas name the four values and say what each location does with them', () => {
    const tool = (name: string) => AGENTSTOZ_USE_MCP_TOOLS.find(entry => entry.name === name)!.inputSchema.properties as Record<string, {enum?: string[]; description?: string}>;
    expect(tool('agentstoz_use_open_code_app').hermesVariant!.enum).toEqual(['default', 'claude', 'codex', 'antigravity']);
    expect(tool('agentstoz_use_open_code_app').hermesVariant!.description).toContain('only on orca-floating/orca-worktree');
    expect(tool('agentstoz_use_prepare_agent_launch').hermesVariant!.enum).toEqual(['default', 'claude', 'codex', 'antigravity']);
    // The Workroom start and the team keep their three values.
    expect(tool('agentstoz_use_start_workroom_session').hermesVariant!.enum).toEqual(['default', 'claude', 'codex']);
  });
  test('the host\'s MCP route forwards it to the Orca sidecar and reports the sidecar\'s own receipt', () => {
    expect(apiSource).toContain("...(request.agent === 'hermes' && request.hermesVariant !== undefined ? {hermesVariant: request.hermesVariant} : {}),");
    expect(apiSource).toContain("hermesVariant: request.hermesVariant === 'default' ? 'default' : (typeof result.hermesVariant === 'string' ? result.hermesVariant : null),");
  });
});
