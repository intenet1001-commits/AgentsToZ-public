import { describe, expect, test } from 'bun:test';
import {
  WORKTREE_REMOTE_REFRESH_INTERVAL_MS,
  resolveWorktreeRemoteRefreshFeedback,
  shouldFetchWorktreeRemote,
} from '../src/worktreeRemoteRefresh';

const appSource = await Bun.file(new URL('../src/App.tsx', import.meta.url)).text();

describe('worktree remote refresh scheduling', () => {
  test('fetches immediately when a panel has never refreshed its remote', () => {
    expect(shouldFetchWorktreeRemote(undefined, 100_000)).toBe(true);
  });

  test('does not fetch again during the remote refresh interval', () => {
    expect(shouldFetchWorktreeRemote(100_000, 100_000 + WORKTREE_REMOTE_REFRESH_INTERVAL_MS - 1)).toBe(false);
  });

  test('fetches again when the remote refresh interval elapses', () => {
    expect(shouldFetchWorktreeRemote(100_000, 100_000 + WORKTREE_REMOTE_REFRESH_INTERVAL_MS)).toBe(true);
  });

  test('refreshes the remote on panel open, project selection, and scheduled polling', () => {
    expect(appSource).toContain("loadWorktrees(portId, folderPath, { fetchRemote: true, showResult: false })");
    expect(appSource).toContain("loadWorktrees(v4SelectedId, sel.folderPath, { fetchRemote: true, showResult: false })");
    expect(appSource).toContain('const fetchRemote = shouldFetchWorktreeRemote(');
  });

  test('treats a missing origin as a completed local refresh instead of a commit failure', () => {
    expect(resolveWorktreeRemoteRefreshFeedback([
      { remoteRefreshState: 'no-origin' },
    ])).toEqual({
      kind: 'no-origin',
      message: '로컬 Git 상태를 갱신했습니다 · GitHub 원격(origin) 미연결',
      countsAsRefresh: true,
    });
  });

  // 2026-12-06: a busy workspace lease skips the fetch instead of failing the list. The skip is a
  // warning that names the holder, and it does not count as a refresh, so the next tick retries.
  test('a refresh skipped because the lease is busy is a warning that the next tick retries', () => {
    const note = '이 프로젝트에서 앱이 「장기기억 저장」 중입니다(12초째). 그 작업이 끝나면 풀립니다. 완료 후 다시 시도해 주세요.';
    expect(resolveWorktreeRemoteRefreshFeedback([
      { remoteRefreshState: 'skipped', remoteRefreshNote: note },
      { remoteRefreshState: 'skipped', remoteRefreshNote: note },
    ])).toEqual({
      kind: 'skipped',
      message: `원격 새로고침을 건너뛰었습니다 — ${note}`,
      countsAsRefresh: false,
    });
  });

  test('a real fetch failure still wins over a skip note', () => {
    expect(resolveWorktreeRemoteRefreshFeedback([
      { remoteRefreshError: 'network unavailable', remoteRefreshState: 'skipped', remoteRefreshNote: 'x' },
    ]).kind).toBe('error');
  });

  test('the manual refresh shows a skip as a warning toast, not an error', () => {
    expect(appSource).toContain("remoteFeedback?.kind === 'skipped'");
    expect(appSource).toMatch(/remoteFeedback\?\.kind === 'skipped'\) showToast\(remoteFeedback\.message, 'warning'\)/);
  });

  test('keeps a real fetch failure in the error path and eligible for retry', () => {
    expect(resolveWorktreeRemoteRefreshFeedback([
      { remoteRefreshError: 'network unavailable' },
    ])).toEqual({
      kind: 'error',
      message: '원격 상태 확인 실패: network unavailable',
      countsAsRefresh: false,
    });
  });
});
