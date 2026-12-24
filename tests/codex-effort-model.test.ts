/**
 * Codex rejects a reasoning effort its model does not offer («Reasoning effort `X` is not supported for model `Y`»),
 * so 「에포트 자동」 passes `-c model_reasoning_effort` only when the model is proven to be one of the catalog models
 * (Codex's own model metadata; all of them offer low, medium and high — src/teamEffortCatalog.ts). Anything else: no flag.
 * Read-only, bounded; never touches the real ~/.codex in these tests.
 */
import {afterEach, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CODEX_EFFORT_CATALOG, CODEX_EFFORT_CONFIG_MAX_BYTES, CODEX_MODELS_CACHE_MAX_BYTES, codexEffortModel, codexTopLevelConfig, type CodexEffortConfigFiles} from '../src/codexEffortModel';
import {teamEffortLevels} from '../src/teamEffortCatalog';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) { try { chmodSync(dir, 0o700); } catch {} rmSync(dir, {recursive: true, force: true}); } });

const HOME = '/fixture/home', CODEX_HOME = '/fixture/home/.codex', CWD = '/fixture/repo/app';
function memory(files: Record<string, string>): CodexEffortConfigFiles & {reads: string[]} {
  const reads: string[] = [];
  return {reads, read(path) { reads.push(path); if (path in files) return files[path]!; return null; }, isRepositoryRoot: path => path === '/fixture/repo'};
}
const check = (files: Record<string, string>, extra: {args?: string[]; env?: Record<string, string>} = {}) =>
  codexEffortModel({env: {HOME, ...(extra.env ?? {})}, cwd: CWD, args: extra.args ?? [], managedConfigPath: '/fixture/etc/managed_config.toml'}, memory(files));

test('no model configured → the Codex default (a catalog model) → low, medium and high', () => {
  expect(check({})).toEqual({ok: true, model: null, allowed: ['low', 'medium', 'high']});
  expect(check({[`${CODEX_HOME}/config.toml`]: 'approval_policy = "on-request"\n[tui]\nmodel = "not-top-level"\n'})).toMatchObject({ok: true, model: null});
});

test('every catalog model offers low, medium and high', () => {
  expect(Object.keys(CODEX_EFFORT_CATALOG).length).toBeGreaterThan(5);
  for (const [model, levels] of Object.entries(CODEX_EFFORT_CATALOG)) expect(levels.slice(0, 3)).toEqual(['low', 'medium', 'high']);
  expect(check({[`${CODEX_HOME}/config.toml`]: 'model = "gpt-6-sol"   # mine\n'})).toEqual({ok: true, model: 'gpt-6-sol', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']});
  expect(check({[`${CODEX_HOME}/config.toml`]: "model = 'gpt-5.5'\n"})).toMatchObject({ok: true, model: 'gpt-5.5'});
});

test('this Mac\'s configured default gpt-6.1-terra is a catalog model, so a pinned level can be proven (2026-10-28 regression)', () => {
  // Codex's model metadata (~/.codex/models_cache.json, codex-cli 0.163.0) lists gpt-6.1-terra with low…ultra. Before the
  // catalog knew it, every pinned Codex member on the CLI default model was refused at the Workroom start ('model-unknown').
  const user = `${CODEX_HOME}/config.toml`;
  expect(check({[user]: 'model = "gpt-6.1-terra"\nmodel_reasoning_effort = "low"\n'})).toEqual({ok: true, model: 'gpt-6.1-terra', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']});
  // Hidden models a config can still name: their metadata stops at max.
  expect(CODEX_EFFORT_CATALOG['gpt-reserve']).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  expect(CODEX_EFFORT_CATALOG['codex-auto-review']).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  // Older entries keep only low/medium/high; a model the metadata does not list stays unproven.
  expect(CODEX_EFFORT_CATALOG['gpt-5.5']).toEqual(['low', 'medium', 'high']);
  expect(Object.hasOwn(CODEX_EFFORT_CATALOG, 'gpt-7-nova')).toBe(false);
  expect(codexEffortModel({env: {HOME}, cwd: CWD, launchModel: 'gpt-7-nova', managedConfigPath: '/fixture/etc/managed_config.toml'}, memory({}))).toEqual({ok: false, why: 'model'});
});

test('the builder\'s Codex effort list is exactly what the launch proof allows, model by model', () => {
  for (const [model, levels] of Object.entries(CODEX_EFFORT_CATALOG)) {
    expect(teamEffortLevels('codex', model)).toEqual(levels);
    expect(codexEffortModel({env: {HOME}, cwd: CWD, launchModel: model, managedConfigPath: '/fixture/etc/managed_config.toml'}, memory({}))).toEqual({ok: true, model, allowed: levels});
  }
  // The CLI default offers what every catalog model offers; an uncatalogued model offers nothing to pin (자동 only).
  expect(teamEffortLevels('codex')).toEqual(['low', 'medium', 'high']);
  expect(teamEffortLevels('codex', 'gpt-7-nova')).toEqual([]);
});

test('anything that is not a proven catalog model gives no flag', () => {
  const user = `${CODEX_HOME}/config.toml`;
  expect(check({[user]: 'model = "my-local-llama"\n'})).toEqual({ok: false, why: 'model'});
  expect(check({[user]: 'model_provider = "ollama"\n'})).toEqual({ok: false, why: 'provider'});
  expect(check({[user]: 'model_provider = "openai"\nmodel = "gpt-6-luna"\n'})).toMatchObject({ok: true, model: 'gpt-6-luna'});
  expect(check({[user]: 'profile = "fast"\n'})).toEqual({ok: false, why: 'profile'});
  expect(check({[user]: 'model_catalog_json = "/x.json"\n'})).toEqual({ok: false, why: 'catalog'});
  expect(check({[user]: 'oss_provider = "lmstudio"\n'})).toEqual({ok: false, why: 'provider'});
  expect(check({[user]: 'openai_base_url = "http://proxy"\n'})).toEqual({ok: false, why: 'base-url'});
  expect(check({}, {env: {OPENAI_BASE_URL: 'http://proxy'}})).toEqual({ok: false, why: 'base-url'});
  expect(check({[user]: 'model = gpt-6-sol\n'})).toEqual({ok: false, why: 'unparsed'});
  expect(check({[user]: 'model = """gpt-6-sol"""\n'})).toEqual({ok: false, why: 'unparsed'});
  // The project's own config (cwd up to the repository root) and the managed config count too.
  expect(check({'/fixture/repo/.codex/config.toml': 'model = "other"\n'})).toEqual({ok: false, why: 'model'});
  expect(check({'/fixture/etc/managed_config.toml': 'model = "other"\n'})).toEqual({ok: false, why: 'model'});
  expect(check({'/fixture/.codex/config.toml': 'model = "other"\n'})).toMatchObject({ok: true}); // above the repository root
});

test('launch arguments that pick a model or profile give no flag', () => {
  for (const args of [['-m', 'gpt-6-sol'], ['--model', 'x'], ['--model=x'], ['-p', 'fast'], ['--profile', 'fast'], ['--oss'], ['-c', 'model="x"'], ['--config', 'model_provider="ollama"'], ['-c', 'profile="p"']])
    expect(check({}, {args})).toEqual({ok: false, why: 'launch-args'});
  // The account store's own overrides are fine.
  expect(check({}, {args: ['-c', 'cli_auth_credentials_store="file"', '-c', 'log_dir="/tmp/x"']})).toMatchObject({ok: true});
});

test('CODEX_HOME moves the user config', () => {
  const files = memory({'/elsewhere/config.toml': 'model = "nope"\n'});
  expect(codexEffortModel({env: {HOME, CODEX_HOME: '/elsewhere'}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml'}, files)).toEqual({ok: false, why: 'model'});
  expect(files.reads).toContain('/elsewhere/config.toml');
});

test('top-level scan: tables end it, multi-line strings and arrays do not end it early', () => {
  const toml = [
    'developer_instructions = """',
    '[not a table]',
    'model = "inside a string"',
    '"""',
    'notify = [',
    '  ["a", "b"],',
    ']',
    'model = "gpt-6-sol"',
    '[profiles.fast]',
    'model = "local"',
  ].join('\n');
  expect(codexTopLevelConfig(toml)).toEqual({values: {model: 'gpt-6-sol'}, unparsed: []});
  expect(codexTopLevelConfig('model = "a" # "b"\nprofile="p"').values).toEqual({model: 'a', profile: 'p'});
  expect(codexTopLevelConfig('model = 42').unparsed).toEqual(['model']);
});

test('real files: absent is fine, unreadable or oversized is unknown (read-only)', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-effort-')); dirs.push(root);
  const home = join(root, 'home'), repo = join(root, 'repo');
  mkdirSync(join(home, '.codex'), {recursive: true}); mkdirSync(join(repo, '.git'), {recursive: true});
  const input = {env: {HOME: home}, cwd: repo, args: [] as string[], managedConfigPath: join(root, 'managed_config.toml')};
  expect(codexEffortModel(input)).toEqual({ok: true, model: null, allowed: ['low', 'medium', 'high']});
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-6-sol"\n');
  expect(codexEffortModel(input)).toMatchObject({ok: true, model: 'gpt-6-sol'});
  writeFileSync(join(home, '.codex', 'config.toml'), '# ' + 'x'.repeat(CODEX_EFFORT_CONFIG_MAX_BYTES) + '\n');
  expect(codexEffortModel(input)).toEqual({ok: false, why: 'unreadable'});
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-6-sol"\n');
  chmodSync(join(home, '.codex', 'config.toml'), 0o000);
  expect(codexEffortModel(input)).toEqual({ok: false, why: 'unreadable'});
  chmodSync(join(home, '.codex', 'config.toml'), 0o600);
  mkdirSync(join(repo, '.codex', 'config.toml'), {recursive: true}); // a directory where a file is expected
  expect(codexEffortModel(input)).toEqual({ok: false, why: 'unreadable'});
});

test('prototype property names are not catalog models', () => {
  for (const model of ['constructor', '__proto__', 'toString'])
    expect(check({[`${CODEX_HOME}/config.toml`]: `model = "${model}"\n`})).toEqual({ok: false, why: 'model'});
});

test('a config walk that exhausts its bound cannot prove the selected model', () => {
  const cwd = '/fixture/repo/' + Array.from({length: 40}, (_, i) => `level${i}`).join('/');
  const files = memory({'/fixture/repo/.codex/config.toml': 'model = "other"\n'});
  expect(codexEffortModel({env: {HOME}, cwd}, files)).toEqual({ok: false, why: 'unreadable'});
  expect(files.reads.length).toBeLessThanOrEqual(34);
});

test('a model the app passes with -m (a team member) is the one proven; config models no longer count, other config checks still do', () => {
  const user = `${CODEX_HOME}/config.toml`;
  const chosen = (files: Record<string, string>, launchModel: string, args: string[] = []) =>
    codexEffortModel({env: {HOME}, cwd: CWD, args, launchModel, managedConfigPath: '/fixture/etc/managed_config.toml'}, memory(files));
  expect(chosen({[user]: 'model = "my-local-llama"\n'}, 'gpt-6.1-sol')).toEqual({ok: true, model: 'gpt-6.1-sol', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']});
  expect(chosen({}, 'gpt-next-preview')).toEqual({ok: false, why: 'model'});
  expect(chosen({[user]: 'model_provider = "ollama"\n'}, 'gpt-6.1-sol')).toEqual({ok: false, why: 'provider'});
  expect(chosen({[user]: 'profile = "work"\n'}, 'gpt-6.1-sol')).toEqual({ok: false, why: 'profile'});
  expect(chosen({}, 'gpt-6.1-sol', ['-m', 'gpt-5.5'])).toEqual({ok: false, why: 'launch-args'});
});

test('a model the catalog does not know is proven by Codex\'s own models_cache.json, with exactly the levels it lists (2026-11-23)', () => {
  // gpt-6.2-astra, this Mac's default, was missing from the catalog, so a terminal Codex was never sized; Codex 0.169's
  // cache lists it with low…ultra. Only a model whose cache entry carries low, medium and high is proven.
  const user = `${CODEX_HOME}/config.toml`, cache = `${CODEX_HOME}/models_cache.json`;
  const entry = (slug: string, levels: unknown[]) => ({slug, supported_reasoning_levels: levels.map(effort => ({effort, description: 'x'}))});
  const files = (models: unknown) => {
    const m = memory({[user]: 'model = "gpt-6.2-astra"\n'});
    return {...m, readModelsCache: (path: string) => { m.reads.push(path); return path === cache ? JSON.stringify({fetched_at: 'x', models}) : null; }};
  };
  const run = (models: unknown, extra: {launchModel?: string} = {}) =>
    codexEffortModel({env: {HOME}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml', ...extra}, files(models));
  expect(run([entry('gpt-6.2-astra', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])]))
    .toEqual({ok: true, model: 'gpt-6.2-astra', allowed: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']});
  // Only the listed levels, in Codex's order, and only words Codex's levels can be.
  expect(run([entry('gpt-6.2-astra', ['high', 'low', 'medium', 'turbo'])])).toEqual({ok: true, model: 'gpt-6.2-astra', allowed: ['low', 'medium', 'high']});
  // Missing low, medium or high; another slug; a malformed or absent cache: unproven, as before.
  for (const models of [[entry('gpt-6.2-astra', ['medium', 'high'])], [entry('gpt-6.2-sol', ['low', 'medium', 'high'])],
    [{slug: 'gpt-6.2-astra', supported_reasoning_levels: [{effort: 1}]}], 'not-a-list', null])
    expect(run(models)).toEqual({ok: false, why: 'model'});
  const broken = {...memory({[user]: 'model = "gpt-6.2-astra"\n'}), readModelsCache: () => '{not json'};
  expect(codexEffortModel({env: {HOME}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml'}, broken)).toEqual({ok: false, why: 'model'});
  const unreadable = {...memory({[user]: 'model = "gpt-6.2-astra"\n'}), readModelsCache: () => { throw new Error('too large'); }};
  expect(codexEffortModel({env: {HOME}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml'}, unreadable)).toEqual({ok: false, why: 'model'});
  // A launch model the cache names is proven the same way; the cache is read once.
  const once = files([entry('gpt-6.2-astra', ['low', 'medium', 'high']), entry('gpt-next', ['low', 'medium', 'high'])]);
  expect(codexEffortModel({env: {HOME}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml', launchModel: 'gpt-next'}, once)).toMatchObject({ok: true});
  expect(once.reads.filter(path => path === cache)).toHaveLength(1);
  // A catalog model never needs the cache.
  const catalog = {...memory({[user]: 'model = "gpt-6-sol"\n'}), readModelsCache: () => { throw new Error('must not be read'); }};
  expect(codexEffortModel({env: {HOME}, cwd: CWD, args: [], managedConfigPath: '/fixture/etc/managed_config.toml'}, catalog)).toMatchObject({ok: true, model: 'gpt-6-sol'});
});

test('the real cache reader is bounded and treats a missing file as absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atz-codex-cache-')); dirs.push(dir);
  const home = join(dir, 'home'), codexHome = join(home, '.codex');
  mkdirSync(codexHome, {recursive: true});
  writeFileSync(join(codexHome, 'config.toml'), 'model = "gpt-6.2-astra"\n');
  const env = {HOME: home};
  expect(codexEffortModel({env, cwd: dir, args: []})).toEqual({ok: false, why: 'model'});
  writeFileSync(join(codexHome, 'models_cache.json'), JSON.stringify({models: [{slug: 'gpt-6.2-astra', supported_reasoning_levels: ['low', 'medium', 'high'].map(effort => ({effort}))}]}));
  expect(codexEffortModel({env, cwd: dir, args: []})).toEqual({ok: true, model: 'gpt-6.2-astra', allowed: ['low', 'medium', 'high']});
  writeFileSync(join(codexHome, 'models_cache.json'), ' '.repeat(CODEX_MODELS_CACHE_MAX_BYTES + 1));
  expect(codexEffortModel({env, cwd: dir, args: []})).toEqual({ok: false, why: 'model'});
});
