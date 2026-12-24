import type {AiTerminalAgent, AiTerminalRequest, AiTerminalSummary} from './aiTerminalProtocol';

export type BrowserWindowStartDeps = {
  targets: () => Promise<{targets: readonly {targetId: string}[]}>;
  start: (request: AiTerminalRequest) => Promise<{session?: AiTerminalSummary | null}>;
  requestId: () => string;
};

/** A browser conversation keeps the exact session in the same window. The grant is sent once in the launch request. */
export async function startBrowserWindowWorkroom(
  projectTargetId: string, agent: AiTerminalAgent, prompt: string, deps: BrowserWindowStartDeps,
): Promise<AiTerminalSummary> {
  const candidates = (await deps.targets()).targets.filter(target => target.targetId === projectTargetId);
  if (candidates.length !== 1) {
    throw new Error('실행할 프로젝트를 확인하지 못했습니다. 프로젝트 목록을 새로 고친 뒤 다시 넘겨 주세요.');
  }
  const {session} = await deps.start({
    operation: 'start', requestId: deps.requestId(), targetId: projectTargetId, agent,
    cols: 100, rows: 28, prompt, bypassPermissions: false,
  });
  if (!session || session.targetId !== projectTargetId || session.agent !== agent) {
    throw new Error('터미널 실행 결과를 확인하지 못했습니다. 워크룸에서 세션 목록을 확인하세요.');
  }
  return session;
}
