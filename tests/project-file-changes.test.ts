import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installProjectMentionAdapters} from '../project-memory-server';
import {PROJECT_MENTION_FILES, projectFileChangesSentence, trackProjectFileChanges} from '../src/projectFileChanges';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const fixture = () => { const root = mkdtempSync(join(tmpdir(), 'atz-file-changes-')); roots.push(root); return root; };

test('registration names the files the mention install really added or updated, and says unchanged only when nothing was written', () => {
  const root = fixture();
  writeFileSync(join(root, 'AGENTS.md'), '# Personal instructions\n');
  const first = trackProjectFileChanges(root, PROJECT_MENTION_FILES, () => installProjectMentionAdapters(root));
  expect(first).toEqual([
    {path: 'AGENTS.md', change: 'updated'}, {path: 'CLAUDE.md', change: 'added'},
    {path: '.agents/skills/agentstoz-mentions/SKILL.md', change: 'added'}, {path: '.claude/skills/agentstoz-mentions/SKILL.md', change: 'added'},
  ]);
  const sentence = projectFileChangesSentence(first);
  expect(sentence).toContain('AGENTS.md(갱신)');
  expect(sentence).toContain('CLAUDE.md(추가)');
  expect(sentence).not.toContain('변경하지 않았습니다');
  // A second registration of the same folder writes the same bytes: nothing to report, and only then 「unchanged」.
  const again = trackProjectFileChanges(root, PROJECT_MENTION_FILES, () => installProjectMentionAdapters(root));
  expect(again).toEqual([]);
  expect(projectFileChangesSentence(again)).toBe('폴더의 파일과 Git은 변경하지 않았습니다.');
});

test('a failed install reports nothing and rethrows', () => {
  const root = fixture();
  expect(() => trackProjectFileChanges(root, PROJECT_MENTION_FILES, () => { throw new Error('boom'); })).toThrow('boom');
});
