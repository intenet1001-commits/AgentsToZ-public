import {test,expect} from 'bun:test';
import {formatWorkspaceLeaseElapsed, workspaceLeaseMessage, workspaceLeasePurposeLabel} from '../src/workspaceLeaseMessage';
test('dead manual owners explain recovery separately from temporary contention and I/O failures',()=>{
  const recovery=workspaceLeaseMessage('WORKSPACE_LEASE_RECOVERY_REQUIRED');
  expect(recovery).toContain('관련 AI·Git 작업이 모두 끝났는지');
  expect(recovery).toContain('앱 재시작만으로는 해제되지 않습니다');
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_BUSY')).toContain('완료 후 다시 시도');
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_IO')).not.toBe(recovery);
});
test('the recovery message names where the lock can be recovered inside the app',()=>{
  // Without a location the user is told to "recover the lock" with no way to do it.
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_RECOVERY_REQUIRED')).toContain('도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구');
});

// 2026-12-06: the worktree panel hid its list behind 「다른 에이전트 또는 Git 작업이 실행 중」 while the
// app's own 90-second remote refresh held the lease. The refusal now names the holder, and the
// fallback no longer blames an agent: only AgentsToZ's own jobs take this lease.
test('the busy fallback names the app as the holder, not another agent, and keeps the retry advice', () => {
  const fallback = workspaceLeaseMessage('WORKSPACE_LEASE_BUSY');
  expect(fallback).not.toContain('다른 에이전트');
  expect(fallback).toContain('앱의 다른 작업');
  expect(fallback).toContain('터미널에서 직접 실행한 git은 이 잠금을 쓰지 않습니다');
  expect(fallback).toContain('완료 후 다시 시도');
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', null)).toBe(fallback);
});

test('the recovery text is unchanged byte for byte, with or without a holder', () => {
  const recovery = '종료된 프로세스의 작업공간 잠금이 남아 있습니다. 관련 AI·Git 작업이 모두 끝났는지 확인한 뒤 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 잠금을 복구하세요. 앱 재시작만으로는 해제되지 않습니다.';
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_RECOVERY_REQUIRED')).toBe(recovery);
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_RECOVERY_REQUIRED', {origin: 'this-app', purpose: 'remote refresh (git fetch)', heldForMs: 1000})).toBe(recovery);
  // A dead manual owner is the recovery case even when one short try reported it as busy.
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', {origin: 'other-process', pid: 4242, alive: false, recoveryClass: 'manual'})).toBe(recovery);
});

test('an in-app holder is named with its job, elapsed time and the other worktree, never a path', () => {
  const short = workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', {
    origin: 'this-app', purpose: 'remote refresh (git fetch)', heldForMs: 3_400, worktreeName: 'feature-a',
  });
  expect(short).toBe('이 프로젝트에서 앱이 「원격 새로고침(git fetch)」 중입니다(3초째 · 워크트리 feature-a). 보통 몇 초 안에 끝납니다. 잠시 뒤 다시 시도해 주세요.');
  const long = workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', {
    origin: 'this-app', purpose: 'manual session-end', heldForMs: 125_000, worktreeName: null,
  });
  expect(long).toBe('이 프로젝트에서 앱이 「장기기억 저장」 중입니다(2분 5초째). 그 작업이 끝나면 풀립니다. 완료 후 다시 시도해 주세요.');
  expect(long).not.toContain('/');
});

test('read-only memory checks say 확인, not 저장, and routes map to plain job names', () => {
  expect(workspaceLeasePurposeLabel('POST /api/project-memory/panel-status').label).toBe('장기기억 상태 확인');
  expect(workspaceLeasePurposeLabel('POST /api/project-memory/remote-status').label).toBe('장기기억 상태 확인');
  expect(workspaceLeasePurposeLabel('Workroom session-end checkpoint')).toEqual({label: '장기기억 저장', long: true});
  expect(workspaceLeasePurposeLabel('POST /api/git-worktree-add').label).toBe('워크트리 만들기');
  expect(workspaceLeasePurposeLabel('Workroom start-from branch worktree').label).toBe('워크트리 만들기');
  expect(workspaceLeasePurposeLabel('POST /api/git-merge-abort').label).toBe('Git 병합 취소');
  expect(workspaceLeasePurposeLabel('POST /api/git-merge-branch').label).toBe('Git 병합');
  expect(workspaceLeasePurposeLabel('agent runtime task')).toEqual({label: 'AI 작업', long: true});
  expect(workspaceLeasePurposeLabel('Claude remote conversation').long).toBe(true);
  expect(workspaceLeasePurposeLabel('project tester').label).toBe('프로젝트 테스터 실행');
  expect(workspaceLeasePurposeLabel('project-memory thread project parent reservation').label).toBe('새 프로젝트 만들기');
  expect(workspaceLeasePurposeLabel('standalone project-memory creation').label).toBe('장기기억 만들기');
  expect(workspaceLeasePurposeLabel('something new')).toEqual({label: '다른 작업', long: true});
});

test('another process is named by PID, and shutdown gives its own reason instead of a busy job', () => {
  expect(workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', {origin: 'other-process', pid: 4242, alive: true, recoveryClass: 'manual'}))
    .toBe('다른 앱 프로세스(PID 4242)가 이 프로젝트의 작업공간 잠금을 쓰고 있습니다. 그 프로세스가 끝나면 풀립니다. 완료 후 다시 시도해 주세요.');
  const shutdown = workspaceLeaseMessage('WORKSPACE_LEASE_BUSY', {origin: 'shutdown'});
  expect(shutdown).toContain('앱이 종료 중이라');
  expect(shutdown).not.toContain('진행 중');
});

test('elapsed time reads in seconds, minutes and hours', () => {
  expect(formatWorkspaceLeaseElapsed(0)).toBe('0초');
  expect(formatWorkspaceLeaseElapsed(59_999)).toBe('59초');
  expect(formatWorkspaceLeaseElapsed(60_000)).toBe('1분');
  expect(formatWorkspaceLeaseElapsed(3_723_000)).toBe('1시간 2분');
});
