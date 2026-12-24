type OrcaChatRecovery = {kind: 'launch'|'send'; id: string};
export type OrcaProjectCliReply = {ok: boolean; result: any; runtimeId?: string; errorCode?: string; recovery?: OrcaChatRecovery};

/** Read native IDs only. Error messages and suggested shell commands are not launch arguments. */
export function readOrcaChatRecovery(kind: OrcaChatRecovery['kind'], error: unknown): OrcaChatRecovery | undefined {
  if (!error || typeof error !== 'object' || !('code' in error) || !('data' in error)) return;
  const data = error.data;
  if (!data || typeof data !== 'object') return;
  if (kind === 'launch') {
    if (error.code === 'agent_session_operation_unknown' && 'launchOutcome' in data && data.launchOutcome === 'unknown'
      && 'retrySafe' in data && data.retrySafe === true && 'operationId' in data && typeof data.operationId === 'string'
      && /^\d{13}-[0-9a-f]{32}$/.test(data.operationId)) return {kind, id: data.operationId};
    return;
  }
  if (error.code !== 'runtime_timeout' && error.code !== 'runtime_unavailable' && error.code !== 'operation_unknown') return;
  // Client timeouts identify the wire request; the host's own unknown-outcome error can report it directly.
  const clientId = 'orchestrationRequestId' in data ? data.orchestrationRequestId : undefined;
  const hostId = error.code === 'operation_unknown' && 'requestId' in data ? data.requestId : undefined;
  if (clientId !== undefined && hostId !== undefined && clientId !== hostId) return;
  const id = clientId ?? hostId;
  if (typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return {kind, id};
}

export type OrcaProjectCli = (args: string[], timeoutMs: number) => Promise<OrcaProjectCliReply>;
const TRANSIENT_CHAT_READ_ERRORS = new Set(['agent_unknown', 'runtime_timeout', 'runtime_unavailable']);
type OrcaProjectChatResult =
  | {ok: true; sessionId: string; taskApplied: boolean}
  | {ok: false; error: string; unknown?: true};

export async function openOrcaProjectChat(
  worktreeId: string,
  agent: 'claude' | 'codex',
  task: string | undefined,
  run: OrcaProjectCli,
  workspaceRuntime?: string,
): Promise<OrcaProjectChatResult> {
  // Orca may fall back to a terminal when its chat support cannot be established.
  // Open without a prompt and address the first message only to the confirmed native chat.
  const launchArgs = [
    'agent', 'launch', '--environment', 'local', '--agent', agent,
    '--worktree', `id:${worktreeId}`, '--surface', 'chat', '--focus',
  ];
  const launchUnknown = (): OrcaProjectChatResult => ({ok: false, unknown: true,
    error: 'Orca 채팅 열기를 확인하지 못했습니다. 다시 실행하기 전에 해당 프로젝트의 Orca 창을 확인하세요.'});
  let launch = await run(launchArgs, 15_000);
  if (!launch.ok && launch.recovery?.kind === 'launch' && workspaceRuntime
    && (launch.runtimeId === undefined || launch.runtimeId === workspaceRuntime)) {
    const {id} = launch.recovery;
    const check = await run(['worktree', 'show', '--environment', 'local', '--worktree', `id:${worktreeId}`], 3_000).catch(() => null);
    const worktree = check?.result?.worktree;
    if (!check?.ok || check.runtimeId !== workspaceRuntime || worktree?.id !== worktreeId
      || worktree.hostId !== 'local' || worktree.sshConnectionId) return launchUnknown();
    const replay = await run([...launchArgs, '--retry-launch', id], 5_000).catch(() => null);
    if (!replay?.ok || replay.result?.operationId !== id) return launchUnknown();
    launch = replay;
  }
  if (workspaceRuntime && launch.runtimeId !== workspaceRuntime) return launchUnknown();
  const outcome = launch.result?.outcome;
  if (launch.ok && outcome?.kind === 'terminal' && launch.result.worktreeId === worktreeId) {
    // Orca can downgrade even an explicit chat request. Undo only the new pane
    // named by this launch, after matching its worktree and runtime.
    const handle = outcome.handle;
    if (launch.runtimeId && typeof handle === 'string' && /^term_[0-9a-f-]{32,36}$/i.test(handle)) {
      const shown = await run(['terminal', 'show', '--environment', 'local', '--terminal', handle], 5_000).catch(() => null);
      const terminal = shown?.result?.terminal;
      if (shown?.ok && shown.runtimeId === launch.runtimeId && terminal?.handle === handle && terminal.worktreeId === worktreeId) {
        const closed = await run(['terminal', 'close', '--environment', 'local', '--terminal', handle], 5_000).catch(() => null);
        if (closed?.ok && closed.runtimeId === launch.runtimeId && closed.result?.close?.handle === handle
          && closed.result.close.ptyKilled === true && closed.result.close.closeMode === undefined) {
          return {ok: false, error: 'Orca가 채팅을 열 수 없어 이번에 만든 터미널을 닫았습니다. Orca의 해당 AI 채팅 지원 상태를 확인하세요.'};
        }
      }
    }
    return {ok: false, unknown: true, error: 'Orca가 채팅 대신 터미널을 열었고 종료를 확인하지 못했습니다. 해당 프로젝트의 Orca 창을 확인하세요.'};
  }
  if (!launch.ok || outcome?.kind !== 'structured' || launch.result.worktreeId !== worktreeId
    || typeof outcome.sessionId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(outcome.sessionId)) {
    return launchUnknown();
  }
  const {sessionId}=outcome;
  const selector=`orca_session_id:${sessionId}`;
  const showArgs = ['agent', 'show', '--environment', 'local', '--id', selector];
  const verifyChat = async (timeoutMs: number) => {
    if (!launch.runtimeId) return false;
    let view = await run(showArgs, timeoutMs).catch(() => null);
    if (view && !view.ok && (view.runtimeId === undefined || view.runtimeId === launch.runtimeId)
      && view.errorCode && TRANSIENT_CHAT_READ_ERRORS.has(view.errorCode)) {
      // Acknowledgment can arrive before this chat can be read. Retry only the same read.
      await Bun.sleep(150);
      view = await run(showArgs, 2_000).catch(() => null);
    }
    const places = view?.result?.places;
    // Orca 1.4.287 reports an empty places array for a new chat before its first turn.
    // The launch records its workspace, and show independently verifies the chat identity on that runtime.
    const matchesWorkspace = Array.isArray(places) && (places.length === 0
      || places.some((place: {kind?: unknown; worktreeId?: unknown}) => place?.kind === 'chat' && place.worktreeId === worktreeId));
    return Boolean(view?.ok && view.runtimeId === launch.runtimeId
      && view.result?.orcaSessionId === sessionId && view.result.kind === 'chat' && matchesWorkspace);
  };
  if (!await verifyChat(5_000)) {
    return {ok: false, unknown: true, error: '요청한 작업공간의 Orca 채팅을 확인하지 못했습니다. 같은 Orca 창에서 대화를 확인하세요.'};
  }
  if (task === undefined) return {ok: true, sessionId, taskApplied: false};

  const sendArgs = ['agent', 'send', '--environment', 'local', '--id', selector, `--text=${task}`];
  let sent = await run(sendArgs, 15_000).catch(() => null);
  let replayId: string | undefined;
  if (sent && !sent.ok && sent.recovery?.kind === 'send'
    && (sent.runtimeId === undefined || sent.runtimeId === launch.runtimeId) && await verifyChat(3_000)) {
    replayId = sent.recovery.id;
    sent = await run([...sendArgs, '--retry-request', replayId], 5_000).catch(() => null);
  }
  const receipt = sent?.result?.receipt;
  return {ok: true, sessionId, taskApplied: Boolean(sent?.ok && sent.runtimeId === launch.runtimeId
    && sent.result?.status === 'accepted' && receipt?.v === 1 && receipt.kind === 'chat'
    && receipt.orcaSessionId === sessionId && (!replayId || receipt.requestId === replayId)
    && ['admitted_submitted', 'admitted_queued'].includes(receipt.delivery))};
}
