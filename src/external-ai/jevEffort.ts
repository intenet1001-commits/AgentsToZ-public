import {decisionBeforeDeadline} from './jevDecisionDeadline';
import {createHash} from 'node:crypto';
import {containsHighConfidenceWhatISaidSecret} from '../whatISaidRedaction';
import type {WorkroomEffortTier} from '../workroomEffortPolicy';
import {externalAiSend} from './egress';
import {sendJev} from './jevConnection';
import type {ExternalAiCallTicket, ExternalAiRuntime} from './runtime';

export type JevEffort = (
  (text: string, active?: () => boolean, onWait?: () => void) => Promise<WorkroomEffortTier | null>
) & {
  /** Before applying a decision, prove the route is still in the same enabled period. */
  activeEpoch?: () => number | null;
};
const deadlineMs = 800;
type SharedDecision = {
  authorized: Set<() => boolean>;
  result: Promise<WorkroomEffortTier | null>;
};
const effortOptions = {
  low: 'A single routine edit, translation, or simple fact lookup with a clear result.',
  medium: 'Ordinary implementation, investigation, or planning with a clear scope.',
  high: 'Complex design, difficult reasoning, or debugging with interacting constraints.',
  unsure: 'Too little usable information to tell which level fits.',
};
const sensitive = /\b(?:password|passphrase|secret|credential|token|api[-_ ]?key|private key)\b|비밀번호|암호|자격\s*증명|토큰|비밀값|인증키/iu;

function routingText(text: string): string | null {
  if (text.length > 4_000 || containsHighConfidenceWhatISaidSecret(text) || sensitive.test(text)) return null;
  const brief = text
    .replace(/```[\s\S]*?(?:```|$)/g, '[code omitted]')
    .replace(/`[^`\n]+`/g, '[detail omitted]')
    .replace(/https?:\/\/[^\s<>()]+|\b[^\s@]+@[^\s@]+\.[^\s@]+/gi, '[address]')
    .replace(/(?:[A-Za-z]:[\\/]|(?:~|\.\.?)[\\/]|\/)[^\s"'<>]+/g, '[path]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[a-z0-9-]+\.)+(?:internal|local|lan|localhost)\b/gi, '[address]')
    .replace(/[@#][\w\p{L}-]+|\b[0-9a-f]{7,}\b|\d{6,}/giu, '[reference]')
    .trim();
  return brief.length >= 24 ? brief.slice(0, 750) : null;
}

function choice(value: unknown): WorkroomEffortTier | null {
  const response = value as {answers?: {effort?: {type?: unknown; choice?: unknown; confidence?: unknown; probabilities?: Record<string, unknown>}}} | null;
  const answer = response?.answers?.effort;
  if (answer?.type !== 'choice' || typeof answer.confidence !== 'number'
    || !Number.isFinite(answer.confidence) || answer.confidence < 0.7 || answer.confidence > 1) return null;
  const selected = answer.choice;
  if (selected !== 'low' && selected !== 'medium' && selected !== 'high') return null;
  if (!answer.probabilities || Object.keys(answer.probabilities).length !== Object.keys(effortOptions).length) return null;
  let total = 0;
  for (const key of Object.keys(effortOptions)) {
    const probability = answer.probabilities[key];
    if (typeof probability !== 'number' || !Number.isFinite(probability) || probability < 0 || probability > 1) return null;
    total += probability;
  }
  return Math.abs(total - 1) <= 0.001 && Number(answer.probabilities[selected]) >= 0.7 ? selected : null;
}

/** The app's optional routing decision. Callers keep the local decision on abstention. */
// sendJev shares the provider's Retry-After wait with the connection check and Hands (same key, same endpoint).
export function createJevEffort(runtime: ExternalAiRuntime, send: typeof externalAiSend = sendJev): JevEffort {
  let pausedUntil = 0;
  const recent = new Map<string, {tier:WorkroomEffortTier; expiresAt:number}>();
  const inFlight = new Map<string, SharedDecision>();

  async function resolveEffort(
    state: string, cacheKey: string, active: () => boolean, deadline: AbortSignal,
  ): Promise<WorkroomEffortTier | null> {
    let reservation: ExternalAiCallTicket | undefined;
    let sent = false;
    try {
      if (!active()) return null;
      const admitted = runtime.begin('jev', 'effort');
      if (!admitted.ok) return null;
      const {ticket} = admitted;
      reservation = ticket;
      const startedAt = runtime.now();
      const signal = AbortSignal.any([ticket.signal, deadline]);
      const usage = runtime.usage.jev;
      const keyring = runtime.keyrings.jev;
      const key = keyring.listSync().keys.find(row => row.phase === 'active' && usage.keyState(row.keyId)?.state === 'ready');
      if (!key) return null;
      const credential = await keyring.read(key.keyId, signal);
      if (!credential.ok) return null;
      const allowed = () => !signal.aborted && active() && ticket.stillOn();
      if (!allowed()) return null;
      const result = await send({
        service: 'jev', host: runtime.specs.jev.hosts[0]!, path: '/v1/systemone', method: 'POST', operation: 'systemone',
        key: credential.key, signal, beforeFetch: allowed, deadlineMs, maxBytes: 8192,
        body: JSON.stringify({model: 'jev-latest', state, questions: {
          effort: {type: 'choice', instructions: 'How much reasoning does this task need?', criteria: effortOptions},
        }}),
      });
      sent = result.ok || result.sent;
      if (sent) {
        void usage.record({keyId:key.keyId, cost:1, sent, source:'effort', at:startedAt}).catch(() => {});
        const outcome = result.status === 429 ? 'rate' : result.status === 401 || result.status === 403 ? 'rejected'
          : result.ok ? result.status === 200 ? 'ok' : 'http-error'
          : result.failure === 'aborted' || result.failure === 'timeout' || result.failure === 'invalid-json' || result.failure === 'too-large'
            ? result.failure : 'network';
        void runtime.audit.call({at:new Date(startedAt).toISOString(), service:'jev', op:'systemone', keyId:key.keyId,
          outcome, status:result.status??null, cost:1, ms:Math.max(0,runtime.now()-startedAt), bytesSent:result.sentBytes,
          masked:{}, source:'effort', requestIdHash:null, tag:'effort', extra:{}}).catch(() => {});
      }
      if (!result.ok || result.status !== 200) {
        if (result.status === 401 || result.status === 403) {
          pausedUntil = runtime.now() + 60_000;
          void usage.markKey(key.keyId, 'rejected').catch(() => {});
        } else if (result.status === 429 || sent && !result.ok) {
          // TypeSafe says how long to wait. Without that, or with no answer, a short pause keeps every next request
          // from spending up to 800 ms before it falls back to the local rules.
          const asked = result.ok ? result.retryAfterSeconds : null;
          pausedUntil = runtime.now() + (asked === null ? 5_000 : asked * 1_000);
        }
        return null;
      }
      const selected = allowed() ? choice(result.json) : null;
      if (selected) {
        recent.set(cacheKey, {tier:selected, expiresAt:runtime.now()+120_000});
        if (recent.size>64) recent.delete(recent.keys().next().value!);
      }
      return selected;
    } catch {
      return null;
    } finally {
      reservation?.settle(sent);
    }
  }

  const route: JevEffort = async (text, active = () => true, onWait) => {
    const authorized = () => {
      try { return active(); } catch { return false; }
    };
    try {
      if (!authorized() || runtime.now() < pausedUntil || !runtime.effective('jev')) return null;
      const state = routingText(text);
      if (!state) return null;
      const epoch = runtime.switches.jev.epoch();
      const cacheKey = createHash('sha256').update(`${epoch}\n${state}`).digest('hex');
      const previous = recent.get(cacheKey);
      if (previous && previous.expiresAt > runtime.now()) return previous.tier;

      const pending = inFlight.get(cacheKey);
      const callers = pending?.authorized ?? new Set<() => boolean>();
      callers.add(authorized);
      let shared = pending;
      if (!shared) {
        // The same masked request shares one provider reservation. Every joiner still owns its own permission.
        const deadline = AbortSignal.timeout(deadlineMs);
        const activeCallers = () => {
          for (const allowed of callers) if (allowed()) return true;
          return false;
        };
        const transport = resolveEffort(state, cacheKey, activeCallers, deadline).finally(() => inFlight.delete(cacheKey));
        shared = {authorized:callers, result:decisionBeforeDeadline(transport, deadline)};
        inFlight.set(cacheKey, shared);
      }
      try {
        onWait?.();
        const tier = await shared.result;
        return tier && authorized() && runtime.switches.jev.epoch() === epoch && runtime.effective('jev') ? tier : null;
      } finally {
        callers.delete(authorized);
      }
    } catch {
      return null;
    }
  };
  route.activeEpoch = () => {
    try { return runtime.effective('jev') ? runtime.switches.jev.epoch() : null; }
    catch { return null; }
  };
  return route;
}
