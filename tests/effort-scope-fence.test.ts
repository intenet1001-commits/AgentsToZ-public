import {afterEach, expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {
  codexDefaults, compareScopeFence, expectedOrcaDefaultWrite, orcaModelMatches, readOrcaSettingsCopy, sameModelLabel, scopeFenceReadable, takeScopeFence, type OrcaPick,
} from '../src/effortScopeFence';

// Fixtures only: a fake home and a fake Orca profile in the temp folder. The real Orca profile is never read here.
const dirs: string[] = [];
const open: Database[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); for (const d of dirs.splice(0)) rmSync(d, {recursive: true, force: true}); });
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };

const opus = 'claude-opus-5-5', sonnet = 'claude-sonnet-5-5';
const baseSettings = () => ({
  theme: 'dark',
  nativeChatSessionOptions: {
    claude: {model: opus, valuesByModel: {[opus]: {effort: 'high', fastMode: false}, [sonnet]: {effort: 'medium'}}},
    codex: {model: 'gpt-5.5', valuesByModel: {'gpt-5.5': {effort: 'medium'}}},
  },
});

/** A running Orca: a WAL-mode database whose writer stays open, so -wal and -shm exist while the fence copies. */
function orcaProfile(settings: Record<string, unknown> | null = baseSettings()) {
  const dir = temp('fence-orca-'), path = join(dir, 'profile-state.db');
  const db = new Database(path); open.push(db);
  db.run('PRAGMA journal_mode=WAL');
  db.run('PRAGMA wal_autocheckpoint=0');
  db.run(`CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL,
    domain_version INTEGER NOT NULL, revision INTEGER NOT NULL, updated_at INTEGER NOT NULL, content_hash TEXT NOT NULL)`);
  let revision = 1;
  const write = (payload: Record<string, unknown>, domain = 'settings') => {
    db.query('INSERT INTO profile_state_documents VALUES (?,?,1,?,?,?) ON CONFLICT(domain) DO UPDATE SET payload=excluded.payload, revision=excluded.revision, updated_at=excluded.updated_at, content_hash=excluded.content_hash')
      .run(domain, JSON.stringify(payload), revision++, Date.now(), `hash-${revision}`);
  };
  write({sleepingAgentSessionsByPaneKey: {}}, 'workspaceSession');
  if (settings) write(settings);
  return {dir, db, write};
}

function home(files: Record<string, string> = {'.claude/settings.json': '{"effortLevel":"high"}', '.codex/config.toml': 'model = "gpt-5.5"\n'}) {
  const dir = temp('fence-home-');
  for (const [file, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), {recursive: true}); writeFileSync(join(dir, file), content); }
  return dir;
}

const pickEffort: OrcaPick = {agent: 'claude', currentModel: opus, effort: 'low'};
const pickModel: OrcaPick = {agent: 'claude', currentModel: opus, model: sonnet};
const pickBoth: OrcaPick = {agent: 'claude', currentModel: opus, model: sonnet, effort: 'low'};
const edit = (mutate: (s: ReturnType<typeof baseSettings>) => void) => { const s = baseSettings(); mutate(s); return s; };

test('only the cell that matches our pick may change: effort, model, model+effort, and Orca adopting the chat model', () => {
  const effort = expectedOrcaDefaultWrite(baseSettings(), edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'low'; }), pickEffort);
  expect(effort).toEqual({changed: true, expected: true, before: {model: opus, effort: 'high'}, after: {model: opus, effort: 'low'}});

  const model = expectedOrcaDefaultWrite(baseSettings(), edit(s => { s.nativeChatSessionOptions.claude.model = sonnet; }), pickModel);
  expect(model).toEqual({changed: true, expected: true, before: {model: opus, effort: 'medium'}, after: {model: sonnet, effort: 'medium'}});

  const both = expectedOrcaDefaultWrite(baseSettings(), edit(s => {
    s.nativeChatSessionOptions.claude.model = sonnet; s.nativeChatSessionOptions.claude.valuesByModel[sonnet].effort = 'low';
  }), pickBoth);
  expect(both).toMatchObject({changed: true, expected: true, after: {model: sonnet, effort: 'low'}});
  // Orca's settings write is an async queue: half of a model+effort pick seen so far is still ours.
  expect(expectedOrcaDefaultWrite(baseSettings(), edit(s => { s.nativeChatSessionOptions.claude.model = sonnet; }), pickBoth))
    .toMatchObject({changed: true, expected: true});

  // An effort pick in a chat whose model is not yet the launch default: Orca adopts the chat's model (v1.4.287).
  const adopt = edit(s => { s.nativeChatSessionOptions.claude.model = sonnet; });
  expect(expectedOrcaDefaultWrite(adopt, edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'low'; }), pickEffort))
    .toMatchObject({changed: true, expected: true, before: {model: sonnet}, after: {model: opus, effort: 'low'}});

  // A first pick ever creates the agent entry and the model cell.
  const empty = {theme: 'dark'};
  expect(expectedOrcaDefaultWrite(empty, {theme: 'dark', nativeChatSessionOptions: {claude: {model: opus, valuesByModel: {[opus]: {effort: 'low'}}}}}, pickEffort))
    .toEqual({changed: true, expected: true, before: {}, after: {model: opus, effort: 'low'}});
});

test('two visible labels name the same model only when their words match in order (review E-10)', () => {
  for (const [a, b] of [['Claude Opus 4.5', 'Opus 4.5'], ['claude-opus-4-5', 'Opus 4.5'], ['GPT-5.5', 'gpt5.5'], ['Sonnet 5.5', 'Sonnet 5.5']] as [string, string][])
    expect(sameModelLabel(a, b)).toBe(true);
  for (const [a, b] of [['Opus 4.5', 'Opus 4.6'], ['Opus', 'Opus 4.5'], ['Sonnet 5.5', 'Opus 5.5'], ['Opus 4.5 (1M context)', 'Opus 4.5'], ['Claude', 'Anthropic']] as [string, string][])
    expect(sameModelLabel(a, b)).toBe(false);
});

test('every other change is unexpected and named by key path only', () => {
  const unexpected = (after: Record<string, unknown>, pick = pickEffort) => expectedOrcaDefaultWrite(baseSettings(), after, pick);
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[sonnet].effort = 'low'; })))
    .toEqual({changed: true, expected: false, keys: [`nativeChatSessionOptions.claude.valuesByModel.${sonnet}.effort`]});
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.codex.valuesByModel['gpt-5.5'].effort = 'low'; })))
    .toEqual({changed: true, expected: false, keys: ['nativeChatSessionOptions.codex.valuesByModel.gpt-5.5.effort']});
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'low'; s.nativeChatSessionOptions.claude.valuesByModel[opus].fastMode = true; })))
    .toEqual({changed: true, expected: false, keys: [`nativeChatSessionOptions.claude.valuesByModel.${opus}.fastMode`]});
  expect(unexpected(edit(s => { s.theme = 'light'; }))).toEqual({changed: true, expected: false, keys: ['theme']});
  // Our cell set to a value we did not pick.
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'max'; })))
    .toEqual({changed: true, expected: false, keys: [`nativeChatSessionOptions.claude.valuesByModel.${opus}.effort`]});
  // An effort-only pick never allows another model as the default.
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.claude.model = sonnet; })))
    .toEqual({changed: true, expected: false, keys: ['nativeChatSessionOptions.claude.model']});
  // A model pick allows no effort cell.
  expect(unexpected(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[sonnet].effort = 'low'; }), pickModel))
    .toEqual({changed: true, expected: false, keys: [`nativeChatSessionOptions.claude.valuesByModel.${sonnet}.effort`]});
  // No change at all.
  expect(expectedOrcaDefaultWrite(baseSettings(), baseSettings(), pickEffort))
    .toEqual({changed: false, before: {model: opus, effort: 'high'}, after: {model: opus, effort: 'high'}});
});

test('the snapshot reads a running Orca from a copy and compares before and after the pick', () => {
  const orca = orcaProfile(), h = home();
  const take = () => takeScopeFence({home: h, orca: true, orcaProfileDir: orca.dir});
  const before = take();
  expect(before.orca).toMatchObject({state: 'ok', settings: {payload: baseSettings()}});
  expect(existsSync(join(orca.dir, 'profile-state.db-wal'))).toBe(true);
  expect(compareScopeFence(before, take(), pickEffort)).toMatchObject({state: 'unchanged', orca: {changed: false, agent: 'claude'}});

  orca.write(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'low'; }));
  expect(compareScopeFence(before, take(), pickEffort))
    .toEqual({state: 'expected', orca: {changed: true, expected: true, agent: 'claude', before: {model: opus, effort: 'high'}, after: {model: opus, effort: 'low'}}});

  orca.write(edit(s => { s.nativeChatSessionOptions.codex.model = 'gpt-5.5-mini'; }));
  expect(compareScopeFence(before, take(), pickEffort)).toEqual({state: 'unexpected', changes: ['orca:nativeChatSessionOptions.codex.model']});
  // Without a pick, any Orca settings change is unexpected.
  expect(compareScopeFence(before, take())).toMatchObject({state: 'unexpected'});
});

// 2026-12-14 20:25 (v4422 real run): sending a message in the picked Orca chat made Orca bump its own usage counters
// (`telemetry.chatMessageSentDays.desktop`, `telemetry.protectedMilestones.meaningfulActivityDay`) in the same settings
// document, and the recheck stopped the conversation as a changed default. Orca's telemetry is not a model or effort scope.
test("Orca's own telemetry counters in the settings document are not a scope change", () => {
  const orca = orcaProfile({...baseSettings(), telemetry: {chatMessageSentDays: {desktop: ['2026-12-13']}}}), h = home();
  const take = () => takeScopeFence({home: h, orca: true, orcaProfileDir: orca.dir});
  const before = take();
  const counted = {chatMessageSentDays: {desktop: ['2026-12-13', '2026-12-14']}, protectedMilestones: {meaningfulActivityDay: '2026-12-14'}};
  orca.write({...edit(s => { s.nativeChatSessionOptions.claude.model = sonnet; s.nativeChatSessionOptions.claude.valuesByModel[sonnet].effort = 'low'; }), telemetry: counted});
  expect(compareScopeFence(before, take(), pickBoth)).toMatchObject({state: 'expected', orca: {expected: true, after: {model: sonnet, effort: 'low'}}});
  orca.write({...baseSettings(), telemetry: counted});
  expect(compareScopeFence(before, take(), pickEffort)).toMatchObject({state: 'unchanged'});
  expect(compareScopeFence(before, take())).toMatchObject({state: 'unchanged'});
  // Anything beside the counters still stops it.
  orca.write({...baseSettings(), theme: 'light', telemetry: counted});
  expect(compareScopeFence(before, take(), pickEffort)).toEqual({state: 'unexpected', changes: ['orca:theme']});
});

test('a global CLI setting file that changes is unexpected, by name; a touch with the same bytes is not', () => {
  const h = home(), before = takeScopeFence({home: h});
  writeFileSync(join(h, '.claude/settings.json'), '{"effortLevel":"high"}');
  expect(compareScopeFence(before, takeScopeFence({home: h}))).toEqual({state: 'unchanged'});
  writeFileSync(join(h, '.claude/settings.json'), '{"effortLevel":"low"}');
  expect(compareScopeFence(before, takeScopeFence({home: h}))).toEqual({state: 'unexpected', changes: ['~/.claude/settings.json']});
  // A file that appears is a change too.
  mkdirSync(join(h, '.hermes'));
  writeFileSync(join(h, '.hermes/config.yaml'), 'model: x\n');
  expect(compareScopeFence(before, takeScopeFence({home: h}))).toEqual({state: 'unexpected', changes: ['~/.claude/settings.json', '~/.hermes/config.yaml']});

  // A dotfiles link: the content behind it is compared; the link is never written.
  const dotfiles = temp('fence-dotfiles-'), linked = home({});
  writeFileSync(join(dotfiles, 'config.toml'), 'model = "a"\n');
  mkdirSync(join(linked, '.codex'));
  symlinkSync(join(dotfiles, 'config.toml'), join(linked, '.codex/config.toml'));
  const linkBefore = takeScopeFence({home: linked});
  expect(linkBefore.globals['~/.codex/config.toml']).toMatchObject({state: 'symlink', content: {state: 'file'}});
  writeFileSync(join(dotfiles, 'config.toml'), 'model = "b"\n');
  expect(compareScopeFence(linkBefore, takeScopeFence({home: linked}))).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
});

// Review E-1: what the fence cannot read before the click holds it; an unreadable file after is never 「the same」.
test('an unreadable or non-file global, or an Orca profile without its settings document, is not readable before a click', () => {
  const h = home(), config = join(h, '.codex/config.toml');
  chmodSync(config, 0o200); // writable, not readable: an in-place write behind it would be invisible
  try {
    const before = takeScopeFence({home: h});
    expect(before.globals['~/.codex/config.toml']).toEqual({state: 'unreadable', code: 'EACCES'});
    expect(scopeFenceReadable(before)).toEqual({readable: false, reason: 'global-unreadable ~/.codex/config.toml'});
    expect(compareScopeFence(before, takeScopeFence({home: h}))).toEqual({state: 'unreadable', reason: 'global-unreadable ~/.codex/config.toml'});
  } finally { chmodSync(config, 0o600); }
  const folder = home({});
  mkdirSync(join(folder, '.gemini/settings.json'), {recursive: true});
  expect(scopeFenceReadable(takeScopeFence({home: folder}))).toEqual({readable: false, reason: 'global-unreadable ~/.gemini/settings.json'});
  // Missing files are fine: most Macs have only some of the five.
  expect(scopeFenceReadable(takeScopeFence({home: home({})}))).toEqual({readable: true});
  // An Orca profile whose settings document is absent (another domain only) cannot show what a pick saved.
  const bare = orcaProfile(null), clean = home();
  const take = () => takeScopeFence({home: clean, orca: true, orcaProfileDir: bare.dir});
  expect(take().orca).toEqual({state: 'ok', settings: null});
  expect(scopeFenceReadable(take())).toEqual({readable: false, reason: 'orca-settings-missing'});
  expect(compareScopeFence(take(), take(), pickEffort)).toEqual({state: 'unreadable', reason: 'orca-settings-missing'});
});

// Review F4: a global readable before the click and unreadable after it still stops, but as unread, not as a change (E-11).
test('a global readable before the click and unreadable after it is reported as unread, beside any real change', () => {
  const h = home(), config = join(h, '.codex/config.toml');
  const before = takeScopeFence({home: h});
  expect(scopeFenceReadable(before)).toEqual({readable: true});
  chmodSync(config, 0o200);
  try {
    const after = takeScopeFence({home: h});
    expect(after.globals['~/.codex/config.toml']).toEqual({state: 'unreadable', code: 'EACCES'});
    expect(compareScopeFence(before, after)).toEqual({state: 'unreadable', reason: 'global-unreadable ~/.codex/config.toml'});
    // Another file that really changed is named as a change; the unread one stays unread next to it.
    writeFileSync(join(h, '.claude/settings.json'), '{"effortLevel":"low"}');
    expect(compareScopeFence(before, takeScopeFence({home: h})))
      .toEqual({state: 'unexpected', changes: ['~/.claude/settings.json'], unread: ['global-unreadable ~/.codex/config.toml']});
    // An Orca target: an unread global is not an expected default write, and an unreadable Orca copy is not dropped.
    const orca = orcaProfile(), clean = home(), cleanConfig = join(clean, '.codex/config.toml');
    chmodSync(cleanConfig, 0o600);
    const orcaBefore = takeScopeFence({home: clean, orca: true, orcaProfileDir: orca.dir});
    orca.write(edit(s => { s.nativeChatSessionOptions.claude.valuesByModel[opus].effort = 'low'; }));
    chmodSync(cleanConfig, 0o200);
    try {
      expect(compareScopeFence(orcaBefore, takeScopeFence({home: clean, orca: true, orcaProfileDir: orca.dir}), pickEffort))
        .toEqual({state: 'unreadable', reason: 'global-unreadable ~/.codex/config.toml'});
    } finally { chmodSync(cleanConfig, 0o600); }
    writeFileSync(join(clean, '.claude/settings.json'), '{"effortLevel":"low"}');
    expect(compareScopeFence(orcaBefore, {...takeScopeFence({home: clean}), orca: {state: 'unreadable', reason: 'torn'}}, pickEffort))
      .toEqual({state: 'unexpected', changes: ['~/.claude/settings.json'], unread: ['orca-torn']});
  } finally { chmodSync(config, 0o600); }
});

// Review E-2: a write through a chain of links reaches the last file; its content is what the CLI reads.
test('a link chain is followed to its file, so a write through it is a change; a loop is unreadable', () => {
  const linked = home({}), dotfiles = temp('fence-dotfiles-'), sync = temp('fence-sync-');
  writeFileSync(join(sync, 'claude-settings.json'), '{"effortLevel":"high"}');
  symlinkSync(join(sync, 'claude-settings.json'), join(dotfiles, 'settings.json'));
  mkdirSync(join(linked, '.claude'));
  symlinkSync(join(dotfiles, 'settings.json'), join(linked, '.claude/settings.json'));
  const before = takeScopeFence({home: linked});
  expect(before.globals['~/.claude/settings.json']).toMatchObject({state: 'symlink', content: {state: 'symlink', content: {state: 'file'}}});
  expect(scopeFenceReadable(before)).toEqual({readable: true});
  writeFileSync(join(sync, 'claude-settings.json'), '{"effortLevel":"low"}');
  expect(compareScopeFence(before, takeScopeFence({home: linked}))).toEqual({state: 'unexpected', changes: ['~/.claude/settings.json']});
  const loop = home({}), a = join(loop, '.codex/config.toml'), b = join(temp('fence-loop-'), 'config.toml');
  mkdirSync(dirname(a));
  symlinkSync(b, a); symlinkSync(a, b);
  expect(scopeFenceReadable(takeScopeFence({home: loop}))).toEqual({readable: false, reason: 'global-unreadable ~/.codex/config.toml'});
});

test('a copy taken while Orca wrote is torn and taken again; torn twice is unreadable and stops before a click', () => {
  const orca = orcaProfile();
  let writes = 0;
  const once = readOrcaSettingsCopy(orca.dir, {afterCopy: (copy, attempt) => {
    if (attempt === 0 && basename(copy) === 'profile-state.db') { writes++; orca.write(edit(s => { s.theme = 'light'; })); }
  }});
  expect(writes).toBe(1);
  expect(once).toMatchObject({state: 'ok', settings: {payload: {theme: 'light'}}});

  const twice = readOrcaSettingsCopy(orca.dir, {afterCopy: copy => {
    if (basename(copy) === 'profile-state.db') orca.write(edit(s => { s.theme = `t${Math.random()}`; }));
  }});
  expect(twice).toEqual({state: 'unreadable', reason: 'torn'});
  const h = home(), snapshot = {...takeScopeFence({home: h}), orca: twice};
  expect(scopeFenceReadable(snapshot)).toEqual({readable: false, reason: 'orca-torn'});
  expect(compareScopeFence(snapshot, takeScopeFence({home: h, orca: true, orcaProfileDir: orca.dir}), pickEffort)).toEqual({state: 'unreadable', reason: 'orca-torn'});

  // No profile, a damaged file and a document that is not JSON: never readable for an Orca target.
  expect(readOrcaSettingsCopy(temp('fence-none-'))).toEqual({state: 'missing'});
  const broken = temp('fence-broken-');
  writeFileSync(join(broken, 'profile-state.db'), 'not a database');
  expect(readOrcaSettingsCopy(broken)).toEqual({state: 'unreadable', reason: 'open-failed'});
  const garbled = orcaProfile(null);
  garbled.db.query("INSERT INTO profile_state_documents VALUES ('settings','{oops',1,1,1,'h')").run();
  expect(readOrcaSettingsCopy(garbled.dir)).toEqual({state: 'unreadable', reason: 'payload-invalid'});
  expect(scopeFenceReadable(takeScopeFence({home: h, orca: true, orcaProfileDir: temp('fence-none-')}))).toEqual({readable: false, reason: 'orca-profile-missing'});
});

test('the originals keep their inode, mtime and size; the copy is private and removed', () => {
  const orca = orcaProfile(), tempRoot = temp('fence-copies-');
  const files = ['profile-state.db', 'profile-state.db-wal', 'profile-state.db-shm'].map(name => join(orca.dir, name));
  const stamp = () => files.map(path => { const s = statSync(path); return [s.ino, s.mtimeMs, s.size]; });
  const before = stamp();
  const modes: number[] = [];
  const read = readOrcaSettingsCopy(orca.dir, {tempRoot, afterCopy: copy => {
    modes.push(statSync(copy).mode & 0o777, statSync(dirname(copy)).mode & 0o777);
  }});
  expect(read.state).toBe('ok');
  expect(stamp()).toEqual(before);
  expect(modes).toEqual([0o600, 0o700, 0o600, 0o700, 0o600, 0o700]);
  expect(readdirSync(tempRoot)).toEqual([]);
});

test('the pick names the model by its picker label; Orca may store a family alias or the exact host name', () => {
  expect(orcaModelMatches('opus', 'Opus 5.5')).toBe(true);
  expect(orcaModelMatches('claude-opus-5-5', 'Opus 5.5')).toBe(true);
  expect(orcaModelMatches('opus[1m]', 'Opus 5.5 (1M context)')).toBe(true);
  expect(orcaModelMatches('gpt-5.5', 'GPT-5.5')).toBe(true);
  expect(orcaModelMatches('sonnet', 'Opus 5.5')).toBe(false);
  expect(orcaModelMatches('claude-opus-4-7', 'Opus 5.5')).toBe(false);
  expect(orcaModelMatches('claude', 'Claude Opus 5.5')).toBe(false);

  const aliases = {nativeChatSessionOptions: {claude: {model: 'opus', valuesByModel: {opus: {effort: 'high'}, sonnet: {effort: 'medium'}}}}};
  const after = {nativeChatSessionOptions: {claude: {model: 'opus', valuesByModel: {opus: {effort: 'low'}, sonnet: {effort: 'medium'}}}}};
  expect(expectedOrcaDefaultWrite(aliases, after, {agent: 'claude', currentModel: 'Opus 5.5', effort: 'low'}))
    .toEqual({changed: true, expected: true, before: {model: 'opus', effort: 'high'}, after: {model: 'opus', effort: 'low'}});
  // The cell that changed is not the chat's model: not ours.
  const wrongCell = {nativeChatSessionOptions: {claude: {model: 'opus', valuesByModel: {opus: {effort: 'high'}, sonnet: {effort: 'low'}}}}};
  expect(expectedOrcaDefaultWrite(aliases, wrongCell, {agent: 'claude', currentModel: 'Opus 5.5', effort: 'low'}))
    .toEqual({changed: true, expected: false, keys: ['nativeChatSessionOptions.claude.valuesByModel.sonnet.effort']});
  // A model pick by label: Orca stores the alias as the launch default.
  const toSonnet = {nativeChatSessionOptions: {claude: {model: 'sonnet', valuesByModel: {opus: {effort: 'high'}, sonnet: {effort: 'low'}}}}};
  expect(expectedOrcaDefaultWrite(aliases, toSonnet, {agent: 'claude', currentModel: 'Opus 5.5', model: 'Sonnet 5.5', effort: 'low'}))
    .toMatchObject({changed: true, expected: true, before: {model: 'opus', effort: 'medium'}, after: {model: 'sonnet', effort: 'low'}});
  // Two cells changed at once is never one pick.
  const two = {nativeChatSessionOptions: {claude: {model: 'opus', valuesByModel: {opus: {effort: 'low'}, sonnet: {effort: 'low'}}}}};
  expect(expectedOrcaDefaultWrite(aliases, two, {agent: 'claude', currentModel: 'Opus 5.5', effort: 'low'})).toMatchObject({changed: true, expected: false});
});

// Owner decision 2026-12-13 (after the v4347 real run): Codex Desktop saves a model picked in a conversation as its CLI
// default — the top-level `model` and `model_reasoning_effort` of ~/.codex/config.toml. With our pick that write is expected.
test('Codex saving our model pick as its CLI default is expected; any other change in config.toml still stops', () => {
  const config = (model: string, effort: string, extra = '') =>
    `model = "${model}"\nmodel_provider = "openai"\nmodel_reasoning_effort = "${effort}"\n\n[projects."/a"]\ntrust_level = "trusted"\nmodel = "inner"\n${extra}`;
  expect(codexDefaults(config('gpt-6.2-sol', 'high'))).toMatchObject({model: 'gpt-6.2-sol', effort: 'high'});
  expect(codexDefaults(config('gpt-6.2-sol', 'high')).rest).toBe(codexDefaults(config('gpt-6.2-astra', 'medium')).rest);
  const h = home({}); mkdirSync(join(h, '.codex'));
  const write = (text: string) => writeFileSync(join(h, '.codex/config.toml'), text);
  write(config('gpt-6.2-sol', 'high'));
  const before = takeScopeFence({home: h});
  write(config('gpt-6.2-astra', 'medium'));
  expect(compareScopeFence(before, takeScopeFence({home: h}), undefined, 'gpt-6.2-astra')).toEqual({state: 'unchanged',
    codex: {before: {model: 'gpt-6.2-sol', effort: 'high'}, after: {model: 'gpt-6.2-astra', effort: 'medium'}}});
  // Without our pick, to a model we did not pick, or with any other line moved, it stays a change.
  expect(compareScopeFence(before, takeScopeFence({home: h}))).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
  expect(compareScopeFence(before, takeScopeFence({home: h}), undefined, 'gpt-6.2-luna')).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
  write(config('gpt-6.2-astra', 'medium', '[projects."/b"]\ntrust_level = "trusted"\n'));
  expect(compareScopeFence(before, takeScopeFence({home: h}), undefined, 'gpt-6.2-astra')).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
  write(config('gpt-6.2-astra', 'turbo'));
  expect(compareScopeFence(before, takeScopeFence({home: h}), undefined, 'gpt-6.2-astra')).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
  // A model line inside a table is not the default and is compared as the rest of the file.
  write(config('gpt-6.2-sol', 'high').replace('model = "inner"', 'model = "gpt-6.2-astra"'));
  expect(compareScopeFence(before, takeScopeFence({home: h}), undefined, 'gpt-6.2-astra')).toEqual({state: 'unexpected', changes: ['~/.codex/config.toml']});
});
