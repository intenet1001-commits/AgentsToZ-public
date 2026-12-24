import {randomUUID} from 'node:crypto';
import type {LiveDesktopTurn} from './liveDesktopComposer';
import {LiveExternalInputBlocked} from './liveExternalInput';

export const MANAGED_ORCA_BUNDLE = 'com.stablyai.orca';
export const MANAGED_ORCA_SEND_CAPABILITY = 'agent-session.send-recorded.v1';
export type ManagedOrcaChat = {orcaSessionId: string; worktreeId: string; runtimeId: string};
type Run = (argv: string[], timeoutMs: number) => Promise<{ok: boolean; result: unknown; runtimeId?: string}>;
type TurnState = ReturnType<LiveDesktopTurn['read']>;
const COPY_LIMIT = 100;
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : null;

function chatReply(history: Record<string, unknown>, prompt: string) {
  if (history.source !== 'chat' || history.kind !== 'chat'
    || !Array.isArray(history.entries) || history.entries.length > COPY_LIMIT) return null;
  const entries = history.entries.map(record);
  const isUser = (row: ReturnType<typeof record>) => row?.kind === 'message' && row.role === 'user';
  const start = entries.findIndex(row => isUser(row) && row?.text === prompt && !row.shortened);
  if (start < 0 || entries.slice(start + 1).some(row => isUser(row) && row?.text === prompt)) return null;
  const replies: string[] = [];
  for (const row of entries.slice(start + 1)) {
    if (isUser(row)) break;
    if (row?.kind !== 'message' || row.role !== 'assistant') continue;
    if (typeof row.text !== 'string' || row.shortened) return null;
    replies.push(row.text);
  }
  return replies.join('\n\n').trim() || null;
}

/** Send through Orca's chat API. A conversation marker joins the admitted request to
 * the public transcript, whose entries carry neither a native operation ID nor a turn ID. */
export async function sendManagedOrcaChat(
  chat: ManagedOrcaChat, text: string, run: Run,
  maySend: () => boolean, mayRead: () => boolean, verifyGrant: () => Promise<boolean>,
): Promise<LiveDesktopTurn | undefined> {
  const load = async (argv: string[], timeoutMs = 5_000) => {
    const reply = await run([...argv, '--environment', 'local'], timeoutMs);
    return reply.ok && reply.runtimeId === chat.runtimeId ? record(reply.result) : null;
  };
  const address = 'orca_session_id:' + chat.orcaSessionId;
  const shown = await load(['agent', 'show', address]);
  const place = Array.isArray(shown?.places) && shown.places.length === 1 ? record(shown.places[0]) : null;
  if (shown?.kind !== 'chat' || shown.orcaSessionId !== chat.orcaSessionId
    || !place || place.kind !== 'chat' || place.hostId !== 'local'
    || place.orcaSessionId !== chat.orcaSessionId || place.worktreeId !== chat.worktreeId
    || !maySend() || !await verifyGrant() || !maySend()) {
    throw new LiveExternalInputBlocked('Orca의 원래 대화, 등록 작업공간, 앱 제어 승인을 확인하세요.');
  }

  // A fixed first line keeps a user's prompt out of the CLI's flag or slash-command position.
  const prompt = '[AgentsToZ ' + randomUUID() + ']\n\n' + text;
  const sent = await load(['agent', 'send', address, prompt], 15_000);
  const receipt = record(sent?.receipt);
  if (sent?.status !== 'accepted' || receipt?.v !== 1 || receipt.kind !== 'chat'
    || receipt.orcaSessionId !== chat.orcaSessionId
    || (receipt.delivery !== 'admitted_queued' && receipt.delivery !== 'admitted_submitted')
    || typeof receipt.requestId !== 'string'
    || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(receipt.requestId)) return;
  const requestId = receipt.requestId;
  const readWait = async () => {
    const reply = await load(['agent', 'wait', requestId, '--timeout', '5'], 9_000);
    return reply?.requestId === requestId && reply.orcaSessionId === chat.orcaSessionId ? reply : null;
  };

  let state: TurnState = {accepted: false, completed: false, output: ''};
  let stopped = false;
  const unavailable = (accepted = state.accepted): TurnState => ({accepted, completed: false, output: '', unavailable: true});
  const hasOwnAnswer = (reply: Record<string, unknown> | null) =>
    reply?.status === 'done' && reply.outcome === 'success' && reply.turn === 'own';
  const observe = async (): Promise<TurnState> => {
    const reply = await readWait();
    if (!reply || stopped || !mayRead()) return unavailable();
    if (reply.status === 'timed_out') {
      if (!['queued', 'submitted', 'turn_running'].includes(String(reply.stage))) return unavailable();
      // Queued and submitted are admission states. Only a running turn proves receipt by the agent.
      return {...state, accepted: state.accepted || reply.stage === 'turn_running'};
    }
    if (!hasOwnAnswer(reply)) return unavailable(state.accepted || reply.status === 'done');

    const history = await load(['agent', 'read', address, '--limit', String(COPY_LIMIT)]);
    if (!history || history.orcaSessionId !== chat.orcaSessionId) return unavailable(true);
    const output = chatReply(history, prompt);
    if (stopped || !mayRead() || !output || !hasOwnAnswer(await readWait()) || !mayRead()) return unavailable(true);
    return {accepted: true, completed: true, output};
  };
  return {
    read: () => state,
    watchReceipt(changed) {
      const poll = async () => {
        while (!stopped) {
          const next = mayRead() ? await observe().catch(() => unavailable()) : unavailable();
          if (stopped) return;
          const shouldNotify = next.accepted !== state.accepted || next.completed || next.unavailable;
          state = next;
          if (shouldNotify) changed();
          if (next.completed || next.unavailable) return;
          await new Promise<void>(resolve => {
            const timer = setTimeout(resolve, 500);
            timer.unref?.();
          });
        }
      };
      void poll();
      return () => { stopped = true; };
    },
    dispose: () => { stopped = true; },
  };
}
