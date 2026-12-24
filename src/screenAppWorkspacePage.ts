/**
 * The https web portal's part in 「등록된 Mac에서 설정 받기」 off the Mac's Wi‑Fi (2026-12-17). Browser-safe.
 *
 * The iPhone app (only there: `__agentstozScreenAppWorkspaceV1`) calls `window.__agentstozScreenAppWorkspaceStatements(nonce)`
 * after a person's tap. The page asks each Mac it is connected to over its existing relay session for a statement
 * (`app-workspace.statement`) and hands back what came. It is a carrier: it adds no value of its own, and the app keeps only a
 * statement whose Screen signature verifies against the key the phone pinned at Screen registration, over the nonce the app
 * chose. A page that lies, or another Mac, yields nothing the app will use.
 */
import {
  parseScreenAppWorkspaceAnswer,
  parseScreenAppWorkspaceNonce,
  type ScreenAppWorkspaceStatement,
  type ScreenAppWorkspaceUnavailable,
} from './screenWorkroomDirectProtocol';
import {olderHostRefused} from './remoteOlderHostRefusal';

export const SCREEN_APP_WORKSPACE_PAGE_FUNCTION = '__agentstozScreenAppWorkspaceStatements' as const;
/** Macs asked at once; also the most statements handed back. */
export const SCREEN_APP_WORKSPACE_PAGE_MAX_MACS = 8;
export const SCREEN_APP_WORKSPACE_PAGE_TIMEOUT_MS = 20_000;

export interface ScreenAppWorkspacePageAnswer {
  v: 1;
  /** Connected Macs asked. */
  macs: number;
  statements: ScreenAppWorkspaceStatement[];
  /** Macs that answered without a statement, with their reason. */
  unavailable: ScreenAppWorkspaceUnavailable[];
  /** Macs whose AgentsToZ does not know the action. */
  older: number;
  /** Macs that did not answer (network, permission, timeout). */
  failed: number;
}

export async function collectScreenAppWorkspaceStatements(input: {
  hosts: readonly {hostId: string; controlId: string}[];
  nonce: unknown;
  send: (hostId: string, controlId: string, requestId: string, nonce: string) => Promise<unknown>;
  requestId: () => string;
  timeoutMs?: number;
}): Promise<ScreenAppWorkspacePageAnswer> {
  const nonce = parseScreenAppWorkspaceNonce(input.nonce);
  const hosts = input.hosts.slice(0, SCREEN_APP_WORKSPACE_PAGE_MAX_MACS);
  const answer: ScreenAppWorkspacePageAnswer = {v: 1, macs: hosts.length, statements: [], unavailable: [], older: 0, failed: 0};
  const timeout = input.timeoutMs ?? SCREEN_APP_WORKSPACE_PAGE_TIMEOUT_MS;
  await Promise.all(hosts.map(async host => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([
        input.send(host.hostId, host.controlId, input.requestId(), nonce),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout); }),
      ]);
      const parsed = parseScreenAppWorkspaceAnswer(raw);
      if ('unavailable' in parsed) answer.unavailable.push(parsed.unavailable);
      else if (parsed.nonce === nonce) answer.statements.push(parsed);
      else answer.failed++;
    } catch (error) {
      if (olderHostRefused(error)) answer.older++;
      else answer.failed++;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }));
  return answer;
}
