import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {withSharedOutputStyle} from '../src/agentOutputStyle';
import {withAgentsToZMentions} from '../src/agentstozMention';
import {unixActivityHookCommand} from '../src/projectMemoryActivityHook';
import {recoveryHookCommand, withRecoveryHook} from '../src/projectMemoryRecoveryHook';
import {APP_RUNNER_MAX_BYTES, TESTER_MANAGED_KEYS, appGeneratedRemedy, classifyAppGeneratedChange, parsePorcelainZ, type AppGeneratedKind, type AppGeneratedOutput, type AppGeneratedReason, type AppGeneratedVerdict} from '../src/appGeneratedChanges';

// 팀 작전: an uncommitted change counts as AgentsToZ's own only when the bytes prove it. Everything else refuses.
const bytes = (text: string) => Buffer.from(text);
const none: AppGeneratedOutput = {files: new Map(), activityHookCommands: {}};
const classify = (projectPath: string, head: string | Buffer, working: string | Buffer, expected: AppGeneratedOutput | null = none, xy = ' M') =>
  classifyAppGeneratedChange({projectPath, xy, head: typeof head === 'string' ? bytes(head) : head, working: typeof working === 'string' ? bytes(working) : working, expected});
const owned = (kind: AppGeneratedKind): AppGeneratedVerdict => ({owned: true, kind});
const refused = (kind: AppGeneratedKind, reason: AppGeneratedReason): AppGeneratedVerdict => ({owned: false, kind, reason});

/** The tester block exactly as the runner's managed_block appends it (scripts/agentstoz-maintainer.py). */
const testerBlock = (original: string, text: string) => {
  const block = `<!-- AgentsToZ tester:start -->\n${text.trimEnd()}\n<!-- AgentsToZ tester:end -->`;
  const start = original.indexOf('<!-- AgentsToZ tester:start -->');
  if (start >= 0) return original.slice(0, start) + block + original.slice(original.indexOf('<!-- AgentsToZ tester:end -->') + '<!-- AgentsToZ tester:end -->'.length);
  return original + (original ? '\n\n' : '') + block + '\n';
};
const olderStyle = '<!-- AgentsToZ shared-output-style:start -->\n# Shared output style\n\n- an older rule\n<!-- AgentsToZ shared-output-style:end -->';
const person = '---\ntitle: Project\n---\n\n# 프로젝트 지침\n\nKeep the API stable.\n';
const head = `${person}\n${olderStyle}\n`;

test('marker files: a rewrite that touches only AgentsToZ blocks, or blank lines beside them, is the app\'s', () => {
  const working = withAgentsToZMentions(testerBlock(withSharedOutputStyle(head), 'Run the quick profile.'));
  expect(working).not.toBe(head);
  for (const path of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.agentstoz/MAINTAINER.md', '.agent/rules/agentstoz-test.md', '.agents/skills/agentstoz-test/SKILL.md', '.claude/skills/agentstoz-test/SKILL.md']) {
    expect(classify(path, head, working)).toEqual(owned('marker-file'));
  }
  // A block edited in place, and a common-memory block added, are the app's too.
  const edited = working.replace('Run the quick profile.', 'Run the full profile.');
  expect(classify('CLAUDE.md', working, edited)).toEqual(owned('marker-file'));
  expect(classify('CLAUDE.md', working, `${working}\n<!-- AgentsToZ common-memory:start -->\nShared knowledge.\n<!-- AgentsToZ common-memory:end -->\n`)).toEqual(owned('marker-file'));
  // The newline after an end marker, and blank lines right after a block, belong to the block (cutManagedBlock).
  expect(classify('CLAUDE.md', working, working.replace('<!-- AgentsToZ tester:end -->', '<!-- AgentsToZ tester:end -->\n\n\n'))).toEqual(owned('marker-file'));
});

test('marker files: a person\'s edit outside the blocks, or markers that cannot be cut, refuse', () => {
  const working = withSharedOutputStyle(head);
  expect(classify('CLAUDE.md', head, working.replace('Keep the API stable.', 'Keep the API stable.\nAlso this.'))).toEqual(refused('marker-file', 'outside-marker-blocks'));
  // Whitespace in the middle of the person's text, away from any block.
  expect(classify('CLAUDE.md', head, working.replace('# 프로젝트 지침\n\n', '# 프로젝트 지침\n\n\n'))).toEqual(refused('marker-file', 'outside-marker-blocks'));
  expect(classify('AGENTS.md', head, `${working}Trailing human line.\n`)).toEqual(refused('marker-file', 'outside-marker-blocks'));
  const tester = testerBlock(working, 'x');
  for (const broken of [
    tester + '\n<!-- AgentsToZ tester:start -->\n',
    tester + '\n<!-- AgentsToZ tester:end -->\n',
    `${person}<!-- AgentsToZ mentions:end -->\n<!-- AgentsToZ mentions:start -->\n`,
    `${tester}\n${tester}`,
  ]) {
    expect(classify('CLAUDE.md', head, broken)).toEqual(refused('marker-file', 'marker-malformed'));
    expect(classify('CLAUDE.md', broken, working)).toEqual(refused('marker-file', 'marker-malformed'));
  }
  expect(classify('CLAUDE.md', head, Buffer.from([0xff, 0xfe, 0x41]))).toEqual(refused('marker-file', 'unreadable-or-too-large'));
});

test('whole files and the runner: only this build\'s exact bytes; a dev sidecar never exempts the runner', () => {
  const skill = '.agents/skills/project-memory/SKILL.md', runner = 'scripts/agentstoz-maintainer.py';
  const expected: AppGeneratedOutput = {files: new Map([[skill, bytes('skill v2\n')], [runner, bytes('runner v2\n')]]), activityHookCommands: {}};
  expect(classify(skill, 'skill v1\n', 'skill v2\n', expected)).toEqual(owned('full-file'));
  expect(classify(skill, 'skill v1\n', 'skill v2 \n', expected)).toEqual(refused('full-file', 'differs-from-app-output'));
  expect(classify('.claude/skills/remember-session/SKILL.md', 'a\n', 'b\n', expected)).toEqual(refused('full-file', 'app-output-unavailable'));
  expect(classify(runner, 'runner v1\n', 'runner v2\n', expected)).toEqual(owned('runner'));
  expect(classify(runner, 'runner v1\n', 'runner v2 edited\n', expected)).toEqual(refused('runner', 'differs-from-app-output'));
  // The dev sidecar supplies no runner: its copy would be this checkout's own source.
  expect(classify(runner, 'runner v1\n', 'runner v2\n', {files: new Map([[skill, bytes('skill v2\n')]]), activityHookCommands: {}})).toEqual(refused('runner', 'app-output-unavailable'));
  expect(classify(runner, 'runner v1\n', 'runner v2\n', null)).toEqual(refused('runner', 'app-output-unavailable'));
  // Over the bound, or unreadable (the host passes null for a symlink or a file it could not read whole).
  const big = Buffer.alloc(APP_RUNNER_MAX_BYTES + 1, 0x61);
  expect(classify(runner, 'runner v1\n', big, {files: new Map([[runner, big]]), activityHookCommands: {}})).toEqual(refused('runner', 'unreadable-or-too-large'));
  expect(classifyAppGeneratedChange({projectPath: skill, xy: ' M', head: bytes('a'), working: null, expected})).toEqual(refused('full-file', 'unreadable-or-too-large'));
});

test('tester metadata: only the keys the runner manages may differ', () => {
  const base = {schemaVersion: 1, templateVersion: '1.9.0', instructionVersion: 2, minimumRunnerVersion: '1.9.0', managedRunnerHash: 'a'.repeat(64), defaultProfile: 'quick',
    scenarioPack: {version: '1.9.0', hashes: {a: '1'}}, personaPack: {version: 3, hashes: {}}};
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  const refreshed = {...base, templateVersion: '1.10.0', minimumRunnerVersion: '1.10.0', managedRunnerHash: 'b'.repeat(64), scenarioPack: {version: '1.10.0', hashes: {a: '2'}}, personaPack: {version: 4, hashes: {x: 'y'}}};
  expect(classify('.agentstoz/tester-agent.json', json(base), json(refreshed))).toEqual(owned('tester-metadata'));
  expect(classify('.agentstoz/tester-agent.json', json(base), json({...refreshed, defaultProfile: 'full'}))).toEqual(refused('tester-metadata', 'other-keys-changed'));
  expect(classify('.agentstoz/tester-agent.json', json(base), json({...refreshed, extra: true}))).toEqual(refused('tester-metadata', 'other-keys-changed'));
  expect(classify('.agentstoz/tester-agent.json', json(base), json({...refreshed, schemaVersion: 2}))).toEqual(refused('tester-metadata', 'json-invalid'));
  expect(classify('.agentstoz/tester-agent.json', json(base), '{not json')).toEqual(refused('tester-metadata', 'json-invalid'));
});

test('hook JSON: the app\'s own rows go; a person\'s row, or a row that only looks like the app\'s, stays', () => {
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  // This Mac's .agents/hooks.json: an older build wrote PreInvocation, the current one writes Stop.
  const olderAgy = {'agentstoz-recovery': {PreInvocation: [{type: 'command', command: 'AGENTSTOZ_PRECOMPACTION_RECOVERY=agy; old', timeout: 10}]}};
  const currentAgy = withRecoveryHook(olderAgy, 'agy', '');
  expect(classify('.agents/hooks.json', json(olderAgy), json(currentAgy))).toEqual(owned('hook-json'));
  expect(classify('.agents/hooks.json', json({}), json(withRecoveryHook({}, 'agy', '')))).toEqual(owned('hook-json'));
  const withUser = {...currentAgy, 'agentstoz-recovery': {...currentAgy['agentstoz-recovery'], PreInvocation: [{type: 'command', command: 'echo mine', timeout: 1}]}};
  expect(classify('.agents/hooks.json', json(olderAgy), json(withUser))).toEqual(refused('hook-json', 'other-keys-changed'));
  expect(classify('.agents/hooks.json', json(olderAgy), json({...currentAgy, enabled: false}))).toEqual(refused('hook-json', 'other-keys-changed'));

  // Codex: the activity row and the two recovery rows, merged into a file that also holds a person's hook.
  const activity = unixActivityHookCommand('codex', '');
  const expected: AppGeneratedOutput = {files: new Map(), activityHookCommands: {codex: activity, claude: unixActivityHookCommand('claude', '')}};
  const mine = {hooks: [{type: 'command', command: 'echo user', timeout: 3}]};
  const codexHead = {hooks: {UserPromptSubmit: [mine, {hooks: [{type: 'command', command: 'AGENTSTOZ_PROJECT_MEMORY_ACTIVITY=codex; old', timeout: 5}]}]}};
  const codexWorking = withRecoveryHook({hooks: {UserPromptSubmit: [mine, {hooks: [{type: 'command', command: activity, timeout: 5}]}]}}, 'codex', '');
  expect(classify('.codex/hooks.json', json(codexHead), json(codexWorking), expected)).toEqual(owned('hook-json'));
  expect(classify('.claude/settings.json', json({permissions: {allow: ['Bash']}}),
    json({permissions: {allow: ['Bash']}, ...withRecoveryHook({hooks: {UserPromptSubmit: [{hooks: [{type: 'command', command: expected.activityHookCommands.claude, timeout: 5}]}]}}, 'claude', '')}), expected)).toEqual(owned('hook-json'));
  // The person's own hook changed.
  const changedUser = JSON.parse(JSON.stringify(codexWorking)); changedUser.hooks.UserPromptSubmit[0].hooks[0].command = 'echo changed';
  expect(classify('.codex/hooks.json', json(codexHead), json(changedUser), expected)).toEqual(refused('hook-json', 'other-keys-changed'));
  // A working-copy row that carries the marker but is not this build's command byte for byte is not exempt;
  // an older generator's row is what a memory save rewrites.
  const stale = JSON.parse(JSON.stringify(codexWorking)); stale.hooks.PreCompact[0].hooks[0].command = `${recoveryHookCommand('codex', '', 'pre-compaction')} # edited`;
  expect(classify('.codex/hooks.json', json(codexHead), json(stale), expected)).toEqual(refused('hook-json', 'differs-from-app-output'));
  // Without this build's activity command the activity row cannot be proven.
  expect(classify('.codex/hooks.json', json(codexHead), json(codexWorking), none)).toEqual(refused('hook-json', 'differs-from-app-output'));
  expect(classify('.codex/hooks.json', '[1]', json(codexWorking), expected)).toEqual(refused('hook-json', 'json-invalid'));
});

test('only a plain unstaged modification of an exact app path qualifies', () => {
  for (const xy of ['M ', 'MM', ' D', 'D ', 'R ', 'A ', 'T ', 'UU', ' T']) {
    expect(classify('CLAUDE.md', head, withSharedOutputStyle(head), none, xy)).toEqual(refused('marker-file', 'not-a-plain-modification'));
  }
  for (const path of ['src/x.ts', 'docs/CLAUDE.md', 'CLAUDE.md.bak', 'pkg/CLAUDE.md', '.agentstoz/maintainer.json', 'scripts/agentstoz-click-sweep.mjs']) {
    expect(classify(path, head, withSharedOutputStyle(head))).toBeNull();
  }
});

test('porcelain -z records keep exact paths and a rename\'s source', () => {
  expect(parsePorcelainZ(' M CLAUDE.md\0R  new name.md\0old name.md\0?? 한글 폴더/메모.md\0 M pkg/AGENTS.md\0')).toEqual([
    {xy: ' M', path: 'CLAUDE.md'}, {xy: 'R ', path: 'new name.md', from: 'old name.md'}, {xy: '??', path: '한글 폴더/메모.md'}, {xy: ' M', path: 'pkg/AGENTS.md'},
  ]);
  expect(parsePorcelainZ('')).toEqual([]);
});

test('the runner and this module agree on the tester block markers and the keys the runner manages', () => {
  const runner = readFileSync(join(import.meta.dir, '..', 'scripts', 'agentstoz-maintainer.py'), 'utf8');
  expect(runner).toContain('TESTER_START, TESTER_END = "<!-- AgentsToZ tester:start -->", "<!-- AgentsToZ tester:end -->"');
  const line = /metadata = \{\*\*metadata,([\s\S]*?)\n {4}desired\[TESTER_META\]/.exec(runner)?.[1];
  expect(line).toBeDefined();
  const top = [...line!.matchAll(/"([A-Za-z]+)":/g)].map(match => match[1]!).filter(key => !['version', 'hashes'].includes(key));
  // schemaVersion is checked separately and defaultProfile is the project's choice, so neither may differ silently.
  expect(top.filter(key => key !== 'schemaVersion' && key !== 'defaultProfile').sort()).toEqual([...TESTER_MANAGED_KEYS].sort());
});

test('each refusal reason comes with what the leader can do about it', () => {
  expect(appGeneratedRemedy({owned: false, kind: 'full-file', reason: 'differs-from-app-output'})).toContain('세션 기억하기');
  expect(appGeneratedRemedy({owned: false, kind: 'runner', reason: 'differs-from-app-output'})).toContain('테스터 갱신');
  expect(appGeneratedRemedy({owned: false, kind: 'tester-metadata', reason: 'differs-from-app-output'})).toContain('테스터 갱신');
  expect(appGeneratedRemedy({owned: false, kind: 'runner', reason: 'app-output-unavailable'})).toContain('사람에게 확인');
  expect(appGeneratedRemedy({owned: false, kind: 'marker-file', reason: 'outside-marker-blocks'})).toBe('앱 블록 밖에 사람이 고친 부분이 있습니다. 사람에게 확인하세요');
  expect(appGeneratedRemedy({owned: false, kind: 'hook-json', reason: 'other-keys-changed'})).toContain('사람에게 확인');
});

// Review TF1: ensureSharedOutputStyle (project-memory-server.ts) moves the shared-output-style block to the top of CLAUDE.md
// and AGENTS.md on every save. When HEAD had it anywhere else, the move leaves the old spot's separators behind (or
// changes the blank lines after a frontmatter), so cutting the blocks alone saw a person's edit and the team stayed
// refused although only the app had touched the file.
const pmBlock = '<!-- AgentsToZ project-memory:start -->\n## Project memory integration\n\n- old\n<!-- AgentsToZ project-memory:end -->';
const relocatedLayouts: Record<string, string> = {
  middle: `# Project\n\nIntro\n\n${olderStyle}\n\nRules\n`,
  end: `# Project\n\nIntro\n\n${olderStyle}\n`,
  'tight middle': `# Project\nIntro\n${olderStyle}\nRules\n`,
  'frontmatter, no blank line': `---\ntitle: P\n---\n${olderStyle}\nBody\n`,
  'frontmatter, blank line after the block only': `---\ntitle: P\n---\n${olderStyle}\n\nBody\n`,
  'bridge line above': `# Project\n\nSee the shared rules:\n${olderStyle}\n\nRules\n`,
  'with a project-memory block below': `# Project\n\nIntro\n\n${olderStyle}\n\nRules\n\n${pmBlock}\n`,
};
test('marker files: the app moving the shared-output-style block to the top is the app\'s, wherever HEAD had it', () => {
  for (const [layout, before] of Object.entries(relocatedLayouts)) {
    const saved = withSharedOutputStyle(before);
    expect(saved, layout).not.toBe(before);
    // ensureSharedOutputStyle is idempotent: a second save writes the same bytes.
    expect(withSharedOutputStyle(saved), layout).toBe(saved);
    for (const path of ['CLAUDE.md', 'AGENTS.md']) expect(classify(path, before, saved), `${layout} ${path}`).toEqual(owned('marker-file'));
    // The other installers may rewrite their own blocks in the same save.
    const both = withAgentsToZMentions(testerBlock(saved.replace('- old', '- new'), 'Run the quick profile.'));
    expect(classify('CLAUDE.md', before, both), layout).toEqual(owned('marker-file'));
  }
});
test('marker files: a person\'s edit next to a moved block still refuses', () => {
  for (const [layout, before] of Object.entries(relocatedLayouts)) {
    const saved = withSharedOutputStyle(before);
    const word = before.includes('Rules') ? saved.replace('Rules', 'Rule') : saved.replace(/Body|Intro/, 'Changed');
    const added = saved.replace(/(Intro|Body|Rules)\n/, '$1\nAn added line.\n');
    expect(word, layout).not.toBe(saved);
    expect(added, layout).not.toBe(saved);
    expect(classify('CLAUDE.md', before, word), `${layout}: changed word`).toEqual(refused('marker-file', 'outside-marker-blocks'));
    expect(classify('CLAUDE.md', before, added), `${layout}: added line`).toEqual(refused('marker-file', 'outside-marker-blocks'));
    expect(classify('CLAUDE.md', before, `${saved}A human line at the end.\n`), `${layout}: appended line`).toEqual(refused('marker-file', 'outside-marker-blocks'));
  }
  // The move is the project-memory installer's, for CLAUDE.md and AGENTS.md only: elsewhere it is not app output.
  const before = relocatedLayouts.middle!;
  expect(classify('.agentstoz/MAINTAINER.md', before, withSharedOutputStyle(before))).toEqual(refused('marker-file', 'outside-marker-blocks'));
});

// Review TF1b: withSharedOutputStyle does more than move the block. It trims leading blank lines and whitespace (U+3000 and
// NBSP too) and the blank lines after a frontmatter, and it adds a block where HEAD had none. Comparing with it alone took
// those edits of a person's for the app's in CLAUDE.md and AGENTS.md (GEMINI.md refused them). A move counts only when
// HEAD had the block away from the installer's spot and the working copy has it exactly there.
const notAMove: Record<string, [string, string]> = {
  'blank lines added above a block that stays in the middle': [relocatedLayouts.middle!, relocatedLayouts.middle!.replace('Intro\n\n', 'Intro\n\n\n\n')],
  'style block deleted by hand': [relocatedLayouts.middle!, '# Project\n\nIntro\n\n\n\nRules\n'],
  'no style block, leading blank lines removed': ['\n\n# Project\n\nIntro\n', '# Project\n\nIntro\n'],
  'no style block, a leading U+3000 indent removed': ['　　Intro\n', 'Intro\n'],
  'frontmatter without a block, blank lines after it removed': ['---\ntitle: P\n---\n\n\n\nBody\n', '---\ntitle: P\n---\n\nBody\n'],
};
test('marker files: whitespace a person changed is not a block move, even where the installer would trim it too', () => {
  for (const [edit, [before, after]] of Object.entries(notAMove)) {
    expect(after, edit).not.toBe(before);
    for (const path of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) expect(classify(path, before, after), `${edit} ${path}`).toEqual(refused('marker-file', 'outside-marker-blocks'));
  }
  // A block already at the top does not move, so trimming next to it is not taken for the app's either (fail closed).
  const top = `${olderStyle}\n\n　　Intro\n`;
  expect(classify('CLAUDE.md', top, withSharedOutputStyle(top))).toEqual(refused('marker-file', 'outside-marker-blocks'));
});
