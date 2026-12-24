import { AgentRuntimeHttpError } from './agentRuntimeHttp';
import { AGENT_RUNTIME_LOCK_RECOVERY_TEXT } from './agentRuntimeRecoveryText';

export type AgentRuntimeStartupState = 'ready' | 'recovery-required' | 'unavailable';

/** Keep filesystem paths, PIDs and raw startup exceptions out of local/mobile DTOs. */
export function agentRuntimeStartupFailure(error: unknown): AgentRuntimeStartupState {
  return error !== null && typeof error === 'object'
    && 'code' in error && error.code === 'FILE_LOCK_RECOVERY_REQUIRED'
    ? 'recovery-required'
    : 'unavailable';
}

export function throwAgentRuntimeUnavailable(state: AgentRuntimeStartupState): never {
  if (state === 'recovery-required') {
    throw new AgentRuntimeHttpError(
      'AGENT_RUNTIME_SUPERVISOR_RECOVERY_REQUIRED',
      AGENT_RUNTIME_LOCK_RECOVERY_TEXT,
      503,
    );
  }
  throw new AgentRuntimeHttpError(
    'AGENT_RUNTIME_UNAVAILABLE',
    'AI 실행 관리자를 준비하지 못했습니다. 실행 준비 상태에서 원인을 확인해 주세요.',
    503,
  );
}
