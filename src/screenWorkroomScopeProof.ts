/**
 * The sidecar's half of widening a Screen-registered device's scope (C7, owner decision 12; the Rust half is
 * src-tauri/src/screen_workroom_scope.rs). Only the app process that started this sidecar holds the key — the same per-process
 * owner key the community seat writes use (src/communitySeatProof.ts) — and it signs only after the Mac owner confirmed with
 * Touch ID or an Apple Watch. The message starts with its own label (`screen-scope-v1`), so a seat proof never stands in for
 * it. Fresh within a minute, each nonce taken once, compared in constant time. Server-only.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES } from './screenWorkroomScope';

export const SCREEN_SCOPE_PROOF_WINDOW_MS = 60_000;

export function screenScopeProofMessage(issuedAt: number, nonce: string, argsJson: string): string {
  return `screen-scope-v1\n${issuedAt}\n${nonce}\n${argsJson}`;
}
export function screenScopeProof(key: Buffer, issuedAt: number, nonce: string, argsJson: string): string {
  return createHmac('sha256', key).update(screenScopeProofMessage(issuedAt, nonce, argsJson), 'utf8').digest('hex');
}

export class ScreenScopeProofError extends Error {
  constructor(readonly code: 'SCREEN_WORKROOM_OWNER_REQUIRED' | 'SCREEN_WORKROOM_OWNER_EXPIRED', message: string) { super(message); }
}
export const SCREEN_WORKROOM_OWNER_REQUIRED_TEXT = '화면 등록 기기의 워크룸 범위는 이 Mac의 AgentsToZ 앱 화면에서 Touch ID로 확인한 뒤에만 넓힐 수 있습니다.';
const refuse = () => new ScreenScopeProofError('SCREEN_WORKROOM_OWNER_REQUIRED', SCREEN_WORKROOM_OWNER_REQUIRED_TEXT);

export class ScreenScopeProofVerifier {
  readonly #used = new Map<string, number>();
  constructor(private readonly key: Buffer | null, private readonly now: () => number = Date.now) {}
  get available(): boolean { return this.key !== null; }

  /** The signed `argsJson`, or a refusal. A nonce is taken only by a valid, fresh proof. */
  verify(body: Record<string, unknown>): string {
    if (!this.key) throw refuse();
    const { argsJson, issuedAt, nonce, proof } = body;
    if (typeof argsJson !== 'string' || Buffer.byteLength(argsJson, 'utf8') > SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES
      || typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt)
      || typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)
      || typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof)) throw refuse();
    const expected = Buffer.from(screenScopeProof(this.key, issuedAt, nonce, argsJson), 'hex');
    if (!timingSafeEqual(expected, Buffer.from(proof, 'hex'))) throw refuse();
    const now = this.now();
    if (Math.abs(now - issuedAt) > SCREEN_SCOPE_PROOF_WINDOW_MS) {
      throw new ScreenScopeProofError('SCREEN_WORKROOM_OWNER_EXPIRED', 'Touch ID 확인이 오래되어 범위를 넓히지 않았습니다. 다시 저장해 주세요.');
    }
    for (const [used, at] of this.#used) if (now - at > 2 * SCREEN_SCOPE_PROOF_WINDOW_MS) this.#used.delete(used);
    if (this.#used.has(nonce)) throw refuse();
    this.#used.set(nonce, now);
    return argsJson;
  }
}
