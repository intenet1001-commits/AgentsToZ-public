import {aiTerminalPromptArgs} from './aiTerminalPromptArgs';
import {CodeAppTaskError,normalizeCodeAppTask} from './codeAppTask';

/**
 * 「Orca에서 열기」 with a request attached (2026-11-06). Orca opens a CLI tab, so the request becomes that CLI's first
 * message — the same launch argument a Workroom first request and an Orca team member use (aiTerminalPromptArgs) —
 * instead of being refused and handed to the person to paste. A tab that already exists is never reused for it: typing
 * into a running tab could answer a waiting approval menu.
 *
 * Hermes is refused: its only launch prompt is one-shot (`chat -q`), which answers and exits instead of staying open.
 */
export type OrcaTaskAgent = 'claude' | 'codex' | 'agy';
export const ORCA_TASK_AGENTS: readonly OrcaTaskAgent[] = ['claude', 'codex', 'agy'];

export function orcaAgentTaskArgs(agent: unknown, task: unknown): string[] | null {
  const text = normalizeCodeAppTask(task);
  if (text === undefined) return null;
  if (!ORCA_TASK_AGENTS.includes(agent as OrcaTaskAgent)) {
    throw new CodeAppTaskError('Orca에서는 Claude·Codex·Antigravity만 첫 요청을 함께 받을 수 있습니다. Hermes는 워크룸을 쓰세요.', 'CODE_APP_TASK_INVALID');
  }
  return aiTerminalPromptArgs(agent as OrcaTaskAgent, text);
}
