import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

/**
 * What a registration actually wrote into a person's project folder, read from the files themselves before and after —
 * never from what the writer meant to do. The registration reply says these files by name instead of claiming the folder
 * was left alone (2026-12-20 real-run QA: it said 「폴더 내용과 Git은 변경하지 않았습니다」 while writing four files).
 */
export const PROJECT_MENTION_FILES = ['AGENTS.md', 'CLAUDE.md', '.agents/skills/agentstoz-mentions/SKILL.md', '.claude/skills/agentstoz-mentions/SKILL.md'] as const;
export interface ProjectFileChange { path: string; change: 'added' | 'updated' }

const readOrNull = (path: string): string | null => { try { return existsSync(path) ? readFileSync(path, 'utf8') : null; } catch { return null; } };

/** Runs `write` and returns each of `files` (relative to `root`) whose bytes it added or changed, in the given order. */
export function trackProjectFileChanges(root: string, files: readonly string[], write: () => void): ProjectFileChange[] {
  const before = files.map(file => readOrNull(join(root, file)));
  write();
  return files.flatMap((file, index) => {
    const after = readOrNull(join(root, file));
    return after === null || after === before[index] ? [] : [{path: file, change: before[index] === null ? 'added' as const : 'updated' as const}];
  });
}

/** The sentence a registration reply ends with: the files it wrote, or that it wrote none. */
export function projectFileChangesSentence(changes: readonly ProjectFileChange[]): string {
  if (!changes.length) return '폴더의 파일과 Git은 변경하지 않았습니다.';
  const listed = changes.map(item => `${item.path}(${item.change === 'added' ? '추가' : '갱신'})`).join(', ');
  return `AgentsToZ 호출 안내를 위해 이 폴더의 파일 ${changes.length}개를 썼습니다: ${listed}. 그 밖의 파일과 Git 커밋·브랜치는 그대로이며, 쓴 파일은 커밋되지 않은 변경으로 보입니다.`;
}
