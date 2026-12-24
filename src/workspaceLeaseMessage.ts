/**
 * Who held the workspace lease when a request was refused as busy. Desktop text
 * only: it never carries the owner token, a lock path or an absolute folder.
 * - this-app: another job inside this local API, named by its purpose.
 * - other-process: a lock file owned by another process (only its PID is known).
 * - shutdown: nothing holds it; the app is closing and admits no new writer.
 */
export type WorkspaceLeaseHolder =
  | { origin: 'this-app'; purpose: string; heldForMs: number; worktreeName?: string | null }
  | { origin: 'other-process'; pid: number; alive: boolean; recoveryClass?: 'legacy' | 'guarded' | 'manual' }
  | { origin: 'shutdown' };

const RECOVERY_REQUIRED_MESSAGE = '종료된 프로세스의 작업공간 잠금이 남아 있습니다. 관련 AI·Git 작업이 모두 끝났는지 확인한 뒤 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 잠금을 복구하세요. 앱 재시작만으로는 해제되지 않습니다.';

// Not every BUSY means an agent: the lease is held only by AgentsToZ's own jobs.
// Plain git in a terminal, Claude Code worktrees and `bun run verify` never take it.
const BUSY_FALLBACK_MESSAGE = '이 프로젝트에서 앱의 다른 작업(Git·장기기억 저장·AI 작업)이 진행 중입니다. 터미널에서 직접 실행한 git은 이 잠금을 쓰지 않습니다. 완료 후 다시 시도해 주세요.';

const SHORT_JOB_ADVICE = '보통 몇 초 안에 끝납니다. 잠시 뒤 다시 시도해 주세요.';
const LONG_JOB_ADVICE = '그 작업이 끝나면 풀립니다. 완료 후 다시 시도해 주세요.';

interface PurposeLabel { label: string; long: boolean }

/**
 * Lease purposes are the existing `withManagedWorkspaceLease` context strings and
 * the request route (`POST /api/...`). Reads say 「…확인」, never 「저장」. The first
 * matching rule wins; anything unknown is 「다른 작업」 with the neutral advice.
 */
const PURPOSE_RULES: readonly [RegExp, PurposeLabel][] = [
  [/remote refresh/i, { label: '원격 새로고침(git fetch)', long: false }],
  [/panel-status|remote-status|status refresh/i, { label: '장기기억 상태 확인', long: false }],
  [/session-end|memory update|project-memory\/update|checkpoint|automatic[- ]memory|immutable backup|memory backup/i,
    { label: '장기기억 저장', long: true }],
  [/project-memory\/push|memory archive|project-memory archive/i, { label: '장기기억 백업', long: false }],
  [/project-memory\/pull/i, { label: '장기기억 받기', long: false }],
  [/project-memory\/sync|thread sync/i, { label: '장기기억 동기화', long: false }],
  [/agent runtime/i, { label: 'AI 작업', long: true }],
  [/Claude remote conversation/i, { label: 'Claude 원격 대화', long: true }],
  [/project-memory worker/i, { label: 'AI 작업', long: true }],
  [/tester/i, { label: '프로젝트 테스터 실행', long: true }],
  [/^Team /i, { label: '팀 작전 워크트리 작업', long: false }],
  [/remote control/i, { label: '휴대폰에서 보낸 작업', long: false }],
  [/git-worktree-add|start-from .*worktree|worktree-launch/i, { label: '워크트리 만들기', long: false }],
  [/git-worktree-remove|worktree cleanup|cleanup-stale-worktrees/i, { label: '워크트리 지우기', long: false }],
  [/move-git-worktree/i, { label: '워크트리 옮기기', long: false }],
  [/git-worktree-unlock/i, { label: '워크트리 잠금 풀기', long: false }],
  [/git-worktree-switch-branch/i, { label: '워크트리 브랜치 바꾸기', long: false }],
  [/git-pull/i, { label: 'Git 풀', long: false }],
  [/git-push/i, { label: 'Git 푸시', long: false }],
  [/git-commit/i, { label: 'Git 커밋', long: false }],
  [/merge-abort/i, { label: 'Git 병합 취소', long: false }],
  [/git-merge|Git merge/i, { label: 'Git 병합', long: false }],
  [/git-init|git-reinitialize/i, { label: 'Git 저장소 만들기', long: false }],
  [/workroom-git-/i, { label: '워크룸 Git 작업', long: false }],
  // Before the memory catch-all: 'project-memory thread project parent reservation' is a new project.
  [/parent reservation|project creation|project registration|folder creation/i, { label: '새 프로젝트 만들기', long: false }],
  [/project-memory creation|project-memory\/init/i, { label: '장기기억 만들기', long: false }],
  [/project-memory\/|project-memory thread/i, { label: '장기기억 작업', long: false }],
  [/common memory|Project goal|SDK/i, { label: '공통기억·SDK 연결', long: false }],
  [/GitHub repository creation/i, { label: 'GitHub 저장소 만들기', long: false }],
  [/OPS folder rename/i, { label: 'OPS 폴더 이름 바꾸기', long: false }],
  [/upgrade/i, { label: '지침·작업 흐름 업데이트', long: false }],
];

export function workspaceLeasePurposeLabel(purpose: string): PurposeLabel {
  for (const [pattern, label] of PURPOSE_RULES) if (pattern.test(purpose)) return label;
  return { label: '다른 작업', long: true };
}

export function formatWorkspaceLeaseElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}분 ${seconds % 60}초` : `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}시간 ${minutes % 60}분` : `${hours}시간`;
}

function busyMessage(holder: WorkspaceLeaseHolder | null | undefined): string {
  if (!holder) return BUSY_FALLBACK_MESSAGE;
  if (holder.origin === 'shutdown') {
    return '앱이 종료 중이라 새 작업공간 작업을 시작하지 않았습니다. 앱을 다시 연 뒤 시도해 주세요.';
  }
  if (holder.origin === 'other-process') {
    // A dead manual owner is never reclaimed automatically: that is the recovery case,
    // even when a single short try reported it as busy.
    if (!holder.alive && holder.recoveryClass === 'manual') return RECOVERY_REQUIRED_MESSAGE;
    if (!holder.alive) return `방금 끝난 프로세스(PID ${holder.pid})의 작업공간 잠금이 정리되는 중입니다. 잠시 뒤 다시 시도해 주세요.`;
    return `다른 앱 프로세스(PID ${holder.pid})가 이 프로젝트의 작업공간 잠금을 쓰고 있습니다. 그 프로세스가 끝나면 풀립니다. 완료 후 다시 시도해 주세요.`;
  }
  const { label, long } = workspaceLeasePurposeLabel(holder.purpose);
  const worktree = holder.worktreeName ? ` · 워크트리 ${holder.worktreeName}` : '';
  return `이 프로젝트에서 앱이 「${label}」 중입니다(${formatWorkspaceLeaseElapsed(holder.heldForMs)}째${worktree}). ${long ? LONG_JOB_ADVICE : SHORT_JOB_ADVICE}`;
}

export const WORKSPACE_LEASE_GIT_UNAVAILABLE_MESSAGE='이 Mac에 Apple 개발자 도구(Git)가 아직 없어 Git 프로젝트의 작업을 시작하지 않았습니다. 헬프데스크 › 프로그램에서 「Git」을 설치한 뒤 다시 시도해 주세요.';

/** Public explanations contain no owner token or filesystem diagnostics. */
export function workspaceLeaseMessage(code: string, holder?: WorkspaceLeaseHolder | null): string {
  switch(code) {
    case 'WORKSPACE_LEASE_BUSY': return busyMessage(holder);
    case 'WORKSPACE_LEASE_RECOVERY_REQUIRED': return RECOVERY_REQUIRED_MESSAGE;
    case 'WORKSPACE_LEASE_UNSAFE': return '작업공간을 안전하게 확인하지 못해 변경을 시작하지 않았습니다.';
    // A Mac without Apple developer tools: its /usr/bin/git is a stub that opens an installer window, so it is not run.
    case 'WORKSPACE_LEASE_GIT_UNAVAILABLE': return WORKSPACE_LEASE_GIT_UNAVAILABLE_MESSAGE;
    default: return '작업공간 잠금 상태를 확인하지 못해 변경을 시작하지 않았습니다. 앱을 재시작한 뒤 다시 시도해 주세요.';
  }
}
