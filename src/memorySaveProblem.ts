export type MemorySaveProblem =
  | 'conflict' | 'agent' | 'timeout' | 'output' | 'transcript' | 'changed' | 'busy' | 'lock' | 'recovery'
  | 'unknown' | 'backup' | 'control-review' | 'state';
export const MEMORY_SAVE_PROBLEMS: readonly MemorySaveProblem[] = [
  'conflict', 'agent', 'timeout', 'output', 'transcript', 'changed', 'busy', 'lock', 'recovery', 'unknown', 'backup', 'control-review', 'state',
];
export const CONTROL_PROFILE_REVIEW_REQUIRED = 'CONTROL_PROFILE_REVIEW_REQUIRED';
/** Fixed user-facing text only. Errors and provider output are untrusted, private diagnostic input.
 * Each kind says what happened and the one next step. Until 2026-11-07 everything but an AI process failure was
 * `state`: 「워크룸에서 원인을 확인하세요」 with nothing recorded anywhere for that Workroom to find. */
export const MEMORY_SAVE_PROBLEM_TEXT: Record<MemorySaveProblem, string> = {
  conflict: '로컬·Supabase 기억이 모두 바뀌어 저장하지 않았습니다. 두 기억을 비교해 해결하세요.',
  agent: 'AI 기억 정리가 실패했습니다. 워크룸에서 로그인·모델 설정과 연결 상태를 확인하세요.',
  timeout: 'AI 기억 정리가 제한 시간 안에 끝나지 않아 저장하지 않았습니다. 기존 기억은 그대로입니다. 다른 AI 작업이 적을 때 다시 저장하세요.',
  output: 'AI가 정리한 기억이 문서 형식·안전 검사를 통과하지 못해 저장하지 않았습니다. 기존 기억은 그대로입니다. 다시 저장하면 새로 정리합니다.',
  transcript: '세션 대화 기록 일부를 읽지 못해 저장을 시작하지 않았습니다. 기록이 쓰이는 중이었다면 잠시 뒤 다시 저장하세요.',
  changed: '저장하는 동안 기억 문서가 바뀌어 덮어쓰지 않았습니다. 다시 저장하면 바뀐 내용 위에 정리합니다.',
  busy: '다른 작업이 이 프로젝트를 쓰는 중이라 저장하지 않았습니다. 그 작업이 끝난 뒤 다시 저장하세요.',
  lock: '끝나지 않은 작업의 잠금이 남아 있어 저장하지 않았습니다. 「도구 및 설정 → 문제 해결·고급 도구 → 잠금 복구」에서 확인하세요.',
  recovery: '중단된 기억 저장이 남아 있어 새 저장을 시작하지 않았습니다. 「확인·해결」로 그 저장부터 복구하세요.',
  unknown: '저장 결과를 확인하지 못해 다시 보내지 않았습니다. 기존 작업 결과부터 확인하세요.',
  backup: '로컬에 저장했습니다. Supabase 백업 상태를 확인하세요.',
  'control-review': '공유 OPS 기억은 후보를 직접 검토한 뒤 저장합니다. 이번 요청은 후보를 만들기 전에 중단됐습니다.',
  state: '예상하지 못한 이유로 저장하지 않았습니다. 「확인·해결」로 원인을 확인하세요.',
};
const CODE_PROBLEM: Readonly<Record<string, MemorySaveProblem>> = {
  PROJECT_MEMORY_AGENT_FAILED: 'agent',
  PROJECT_MEMORY_COMMAND_TIMEOUT: 'timeout',
  PROJECT_MEMORY_AGENT_OUTPUT_INVALID: 'output',
  PROJECT_MEMORY_UNSAFE_AGENT_OUTPUT: 'output',
  PROJECT_MEMORY_TOO_LARGE: 'output',
  PROJECT_MEMORY_TRANSCRIPT_INCOMPLETE: 'transcript',
  PROJECT_MEMORY_LOCAL_CHANGED: 'changed',
  WORKSPACE_LEASE_BUSY: 'busy',
  WORKSPACE_LEASE_RECOVERY_REQUIRED: 'lock',
  PROJECT_MEMORY_SESSION_RECOVERY_REQUIRED: 'recovery',
  PROJECT_MEMORY_DOCUMENT_RECOVERY_REQUIRED: 'recovery',
  [CONTROL_PROFILE_REVIEW_REQUIRED]: 'control-review',
};
/** A server failure code, only when it has the shape of one: it is shown and logged, never a message. */
export function memorySaveErrorCode(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(value) ? value : undefined;
}
type MemorySaveFailure = {preflightConflict?:unknown;code?:unknown;automaticMemory?:{failure?:{code?:unknown}}};
export function memorySaveFailureCode(data: MemorySaveFailure): string | undefined {
  return memorySaveErrorCode(data.code) ?? memorySaveErrorCode(data.automaticMemory?.failure?.code);
}

export function memorySaveProblem(data: MemorySaveFailure): MemorySaveProblem {
  if (data.preflightConflict === true) return 'conflict';
  const code = memorySaveFailureCode(data);
  return (code && Object.hasOwn(CODE_PROBLEM, code) ? CODE_PROBLEM[code] : undefined) ?? 'state';
}
/** The line shown for a save that needs attention. Only an unexplained failure names its code, so it can be traced. */
export function memorySaveProblemText(problem: MemorySaveProblem, code?: string): string {
  const shown = problem === 'state' ? memorySaveErrorCode(code) : undefined;
  return shown ? `${MEMORY_SAVE_PROBLEM_TEXT.state} (코드 ${shown})` : MEMORY_SAVE_PROBLEM_TEXT[problem];
}
export function memorySaveNeedsRecovery(item: { status: string; problem?: MemorySaveProblem }): boolean {
  return item.status === 'failed' || item.status === 'unknown' || item.problem === 'backup';
}
/**
 * One local log line per failed save (api-sidecar.log), so the Workroom 「확인·해결」 opens can find the cause. Only
 * the code, the error's kind and its own bounded message: never the AI's output or the transcript (an AI process
 * failure's message is fixed text and its stderr is never kept, src/projectMemoryAgentFailure.ts).
 */
export function memorySaveFailureLogLine(route: string, error: unknown): string {
  const e = (typeof error === 'object' && error !== null ? error : {}) as { code?: unknown; name?: unknown; message?: unknown; exitCode?: unknown };
  const code = memorySaveErrorCode(e.code) ?? 'uncoded';
  const name = typeof e.name === 'string' ? e.name.replace(/[^\w.-]/g, '').slice(0, 40) : typeof error;
  const message = (typeof e.message === 'string' ? e.message : String(error)).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 240);
  const exit = Number.isSafeInteger(e.exitCode) ? ` exit=${e.exitCode}` : '';
  return `[ProjectMemory] ${route.replace(/[^\w -]/g, '').slice(0, 40)} save failed code=${code}${exit} ${name}: ${message}`;
}
