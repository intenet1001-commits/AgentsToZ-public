/**
 * The one launch tail for a project or worktree target this Mac already resolved (M4 ⑤, 2026-12-05): start (or reuse)
 * the session, open it in a Workroom window, and when that window cannot open, show the same confirmed session in the
 * main window instead — never a second start.
 *
 * Callers: the project/worktree 「워크룸」 buttons (via App's `openProjectTerminal`, which resolves the target first) and
 * the 「+ 워크트리」 quick start (which gets the target from the 「시작 위치」 host). Pure orchestration over injected
 * dependencies so the order and the no-second-start rule are testable.
 *  - Without a prompt the start goes through ProjectWorkroomLauncher (reuses a running session of the same target and AI,
 *    keeps an uncertain start's request ID for a bounded retry).
 *  - With a prompt (conflict review and the like) it is one direct start carrying the prompt, as before.
 */
import type {AiTerminalAgent, AiTerminalSummary} from './aiTerminalProtocol';
import type {HermesVariant} from './hermesVariants';
import {workroomPopoutTitle} from './workroomPopout';

export interface ProjectTargetOpenInput {
  targetId: string;
  /** The target's label (project, or project · worktree) for the window title. */
  label: string;
  agent: AiTerminalAgent;
  variant?: HermesVariant;
  bypassPermissions: boolean;
  prompt?: string;
}

export interface ProjectTargetOpenDeps {
  /** A direct start that carries a prompt. */
  startWithPrompt(request: {targetId: string; agent: AiTerminalAgent; prompt: string; bypassPermissions: boolean}, variant?: HermesVariant): Promise<AiTerminalSummary | null | undefined>;
  /** ProjectWorkroomLauncher.open. */
  launch(targetId: string, agent: AiTerminalAgent, bypassPermissions: boolean, variant?: HermesVariant): Promise<AiTerminalSummary>;
  openWindow(route: {sessionId: string; targetId: string; agent: AiTerminalAgent; bypassPermissions: boolean}, title: string): Promise<unknown>;
  /** The window did not open after a confirmed start: show that exact session in the main window. */
  openInMainWindow(session: {sessionId: string; targetId: string; agent: AiTerminalAgent}, reason: unknown): void;
}

export const PROJECT_TARGET_OPEN_UNCONFIRMED = '터미널 실행 결과를 확인하지 못했습니다. 워크룸에서 세션 목록을 확인하세요.';

/** Returns the confirmed session. Throws when the start could not be confirmed (nothing is opened then). */
export async function openProjectTarget(input: ProjectTargetOpenInput, deps: ProjectTargetOpenDeps): Promise<AiTerminalSummary> {
  const {targetId, agent, variant, bypassPermissions, prompt} = input;
  const session = prompt
    ? await deps.startWithPrompt({targetId, agent, prompt, bypassPermissions}, variant)
    : await deps.launch(targetId, agent, bypassPermissions, variant);
  if (!session) throw new Error(PROJECT_TARGET_OPEN_UNCONFIRMED);
  try {
    await deps.openWindow({sessionId: session.id, targetId, agent, bypassPermissions}, workroomPopoutTitle(input.label, agent));
  } catch (error) {
    deps.openInMainWindow({sessionId: session.id, targetId, agent}, error);
  }
  return session;
}
