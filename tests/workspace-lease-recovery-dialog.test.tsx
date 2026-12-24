import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  groupOrphanedWorkspaceLeases,
  workspaceLeaseRecoveredMessage,
  WorkspaceLeaseRecoveryList,
} from '../src/components/WorkspaceLeaseRecoveryDialog';
import { throwAgentRuntimeUnavailable } from '../src/agentRuntimeStartup';
import type { OrphanedWorkspaceLease } from '../src/workspaceLeaseRecoveryContract';

const lock = (overrides: Partial<OrphanedWorkspaceLease>): OrphanedWorkspaceLease => ({
  key: 'a'.repeat(64),
  pid: 93505,
  lockedAt: '2026-09-06T09:32:43.000Z',
  kind: 'directory',
  workspacePath: '/Users/me/product/song-app',
  ...overrides,
});

describe('grouping orphaned workspace leases', () => {
  test('keeps a project directory lock and its Git family lock together', () => {
    const groups = groupOrphanedWorkspaceLeases([
      lock({ key: '1'.repeat(64), workspacePath: '/p/song-app', kind: 'directory' }),
      lock({ key: '2'.repeat(64), workspacePath: '/p/freeparking-1', kind: 'directory', pid: 55145 }),
      lock({ key: '3'.repeat(64), workspacePath: '/p/song-app', kind: 'git-family' }),
    ]);

    expect(groups.map(group => group.workspacePath)).toEqual(['/p/freeparking-1', '/p/song-app']);
    expect(groups[1]!.locks.map(entry => entry.key)).toEqual(['1'.repeat(64), '3'.repeat(64)]);
    expect(groups[0]!.pids).toEqual([55145]);
  });

  test('gives each unmapped lock its own group after the named projects', () => {
    const groups = groupOrphanedWorkspaceLeases([
      lock({ key: 'b'.repeat(64), workspacePath: null, kind: 'unknown' }),
      lock({ key: 'c'.repeat(64), workspacePath: '/p/ShadowLoop' }),
      lock({ key: 'd'.repeat(64), workspacePath: null, kind: 'unknown' }),
    ]);

    expect(groups.map(group => group.workspacePath)).toEqual(['/p/ShadowLoop', null, null]);
    expect(groups[1]!.locks).toHaveLength(1);
  });
});

describe('workspace lease recovery list', () => {
  const groups = groupOrphanedWorkspaceLeases([
    lock({ workspacePath: '/Users/me/product/song-app', pid: 93505 }),
  ]);

  test('names the project, its path, and the process that died', () => {
    const html = renderToStaticMarkup(
      <WorkspaceLeaseRecoveryList groups={groups} confirmed={false} busyKey={null}
        onConfirmedChange={() => {}} onRecover={() => {}} />,
    );
    expect(html).toContain('song-app');
    expect(html).toContain('/Users/me/product/song-app');
    expect(html).toContain('PID 93505');
  });

  test('keeps recovery disabled until the user confirms related work has ended', () => {
    const locked = renderToStaticMarkup(
      <WorkspaceLeaseRecoveryList groups={groups} confirmed={false} busyKey={null}
        onConfirmedChange={() => {}} onRecover={() => {}} />,
    );
    const confirmed = renderToStaticMarkup(
      <WorkspaceLeaseRecoveryList groups={groups} confirmed busyKey={null}
        onConfirmedChange={() => {}} onRecover={() => {}} />,
    );
    expect(locked).toMatch(/data-testid="workspace-lease-recover-0"[^>]*disabled=""/);
    expect(confirmed).not.toMatch(/data-testid="workspace-lease-recover-0"[^>]*disabled=""/);
  });

  test('says plainly when nothing is left to recover', () => {
    const html = renderToStaticMarkup(
      <WorkspaceLeaseRecoveryList groups={[]} confirmed={false} busyKey={null}
        onConfirmedChange={() => {}} onRecover={() => {}} />,
    );
    expect(html).toContain('남아 있는 잠금이 없습니다');
  });
});

describe('the Agent Runtime supervisor lock', () => {
  // 3호 kept one from a process that died on 2026-09-22; the row read 「알 수 없는 작업공간」 and the success
  // toast said to re-run the failed task, which cannot help: the runtime only initializes when the app starts.
  const runtime = groupOrphanedWorkspaceLeases([
    lock({ key: 'agent-runtime-supervisor', pid: 55250, kind: 'agent-runtime', workspacePath: null }),
  ]);

  test('is named for what it is, not as an unknown workspace', () => {
    const html = renderToStaticMarkup(
      <WorkspaceLeaseRecoveryList groups={runtime} confirmed={false} busyKey={null}
        onConfirmedChange={() => {}} onRecover={() => {}} />,
    );
    expect(html).toContain('에이전트 런타임');
    expect(html).not.toContain('알 수 없는 작업공간');
    expect(html).toContain('PID 55250');
  });

  test('says to reopen the app after recovery, while a project lock still says to re-run the task', () => {
    expect(workspaceLeaseRecoveredMessage(runtime[0]!)).toContain('AgentsToZ를 다시 열어야');
    expect(workspaceLeaseRecoveredMessage(runtime[0]!)).not.toContain('실패했던 작업');
    const project = groupOrphanedWorkspaceLeases([lock({ workspacePath: '/p/song-app' })]);
    expect(workspaceLeaseRecoveredMessage(project[0]!)).toBe('song-app 잠금을 복구했습니다. 실패했던 작업을 다시 실행하세요.');
  });

  test('the refusal a caller sees names the recovery place and the reopen', () => {
    let message = '';
    try { throwAgentRuntimeUnavailable('recovery-required'); } catch (error) { message = (error as Error).message; }
    for (const part of ['도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구', '「에이전트 런타임」', '다시 여세요']) expect(message).toContain(part);
  });
});
