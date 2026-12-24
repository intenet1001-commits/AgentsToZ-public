import {afterEach, expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generatedActivityHookCommand, generatedProjectAdapterFiles, initializeProjectMemory, upgradeProjectMemoryAdapters} from '../project-memory-server';
import {FULL_FILE_PATHS, classifyAppGeneratedChange} from '../src/appGeneratedChanges';

// 팀 작전 exempts a dirty generated file only when its bytes equal what this build writes (src/appGeneratedChanges.ts).
// That comparison is worth something only if generatedProjectAdapterFiles is exactly what ensureAdapters writes.
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', env: {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com'}}).trim();

function expectOnDisk(root: string) {
  const files = generatedProjectAdapterFiles(root);
  expect(files.size).toBeGreaterThan(0);
  for (const [path, text] of files) {
    expect(readFileSync(join(root, path), 'utf8'), path).toBe(text);
    // Every file the app writes whole is a path the team classifier knows, and its bytes are owned there.
    expect(FULL_FILE_PATHS as readonly string[]).toContain(path);
    expect(classifyAppGeneratedChange({projectPath: path, xy: ' M', head: Buffer.from('older output\n'), working: readFileSync(join(root, path)),
      expected: {files: new Map([[path, Buffer.from(text)]]), activityHookCommands: {}}})).toEqual({owned: true, kind: 'full-file'});
  }
  for (const [file, agent] of [['.claude/settings.json', 'claude'], ['.codex/hooks.json', 'codex']] as const) {
    const rows = JSON.parse(readFileSync(join(root, file), 'utf8')).hooks.UserPromptSubmit;
    expect(rows.flatMap((entry: any) => entry.hooks.map((handler: any) => handler.command))).toContain(generatedActivityHookCommand(root, agent));
  }
  return files;
}

test('generatedProjectAdapterFiles is byte for byte what initializing and upgrading project memory writes', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'atz-generated-files-'))); roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  initializeProjectMemory({folderPath: root, autoBackup: false});
  const files = expectOnDisk(root);
  // The mention skills (installProjectMentionAdapters) are included; the platform's own activity hook only.
  expect(files.has('.agents/skills/agentstoz-mentions/SKILL.md')).toBe(true);
  expect(files.has(process.platform === 'win32' ? '.agent-memory/activity-hook.ps1' : '.agent-memory/activity-hook.sh')).toBe(true);
  expect(files.has(process.platform === 'win32' ? '.agent-memory/activity-hook.sh' : '.agent-memory/activity-hook.ps1')).toBe(false);
  // An adapter upgrade rewrites the same bytes again.
  writeFileSync(join(root, '.claude/skills/project-memory/SKILL.md'), 'stale\n');
  upgradeProjectMemoryAdapters({folderPath: root});
  expectOnDisk(root);
});

test('a project registered at a repository subfolder gets its subpath-specific bytes', () => {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'atz-generated-sub-'))); roots.push(top);
  git(top, 'init', '-q', '-b', 'main');
  const root = join(top, '패키지 app'); mkdirSync(root);
  initializeProjectMemory({folderPath: root, autoBackup: false});
  const files = expectOnDisk(root);
  expect(files.get('.claude/skills/project-memory/SKILL.md')).toContain('패키지 app');
  // Not the root project's text: the subpath is part of the bytes.
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'atz-generated-plain-'))); roots.push(plain);
  git(plain, 'init', '-q', '-b', 'main');
  expect(generatedProjectAdapterFiles(plain).get('.claude/skills/project-memory/SKILL.md')).not.toBe(files.get('.claude/skills/project-memory/SKILL.md'));
});
