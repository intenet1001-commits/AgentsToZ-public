/**
 * The Agent Runtime supervisor lock is listed in 「작업공간 잠금 복구」 (src/workspaceLeaseRecovery.ts), but the
 * runtime only initializes when the app starts. 3호 kept a lock from a process that died on 2026-09-22 for six
 * weeks: the old text said neither where to recover it nor that the app must be reopened afterwards.
 */
export const AGENT_RUNTIME_LOCK_RECOVERY_TEXT =
  '이전 AI 실행의 잠금 복구가 필요합니다. 관련 작업이 모두 끝났는지 확인한 뒤 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 「에이전트 런타임」 잠금을 복구하고 AgentsToZ를 다시 여세요. 앱 재시작만으로는 잠금이 해제되지 않습니다.';

/** Recovery frees the lock; the runtime that refused to start stays off until the next launch. */
export const AGENT_RUNTIME_LOCK_RECOVERED_TEXT =
  '에이전트 런타임 잠금을 복구했습니다. AgentsToZ를 다시 열어야 에이전트 런타임이 다시 시작됩니다.';
