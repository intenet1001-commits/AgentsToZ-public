import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

describe('browser worktree API isolation', () => {
  test('uses the current Vite proxy for worktree-port discovery', () => {
    const start = appSource.indexOf('const loadWorktrees = useCallback');
    const end = appSource.indexOf('const refreshWorktreeAfterGitAction', start);
    const body = appSource.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain("const baseUrl = isTauri() ? 'http://localhost:3001' : '';");
    expect(body).not.toContain("'http://127.0.0.1:3001'");
  });
});

describe('worktree cleanup review client', () => {
  const client = readFileSync(new URL('../src/worktreeCleanupReviewClient.ts', import.meta.url), 'utf8');
  test('removes through the leased route with the review HEAD and the ignored-file protection, never a retry', () => {
    expect(client).toContain("const apiBase=()=>isTauri()?'http://127.0.0.1:3001':'';");
    expect(client).toContain('protectIgnored:true');
    expect(client).toContain('protectRegistered:true');
    expect(client).toContain('...(input.expectedHead?{expectedHead:input.expectedHead}:{})');
    expect(client).toContain("}catch{return {state:'unknown',message:WORKTREE_REMOVAL_UNKNOWN_MESSAGE};}");
    expect(client).not.toContain('retry');
  });
});
