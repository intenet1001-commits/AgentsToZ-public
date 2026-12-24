/**
 * C7 (owner decision 12): widening a Screen-registered device's scope carries a proof that only the app process holds the key
 * for, made after the Mac owner's Touch ID (src-tauri/src/screen_workroom_scope.rs). The sidecar checks it here: exact bytes,
 * fresh, each nonce once, and never a seat proof in its place.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seatProof } from '../src/communitySeatProof';
import { SCREEN_SCOPE_PROOF_WINDOW_MS, ScreenScopeProofVerifier, screenScopeProof, screenScopeProofMessage } from '../src/screenWorkroomScopeProof';

const key = Buffer.alloc(32, 7);
const ARGS = '{"sessionId":"6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b","expectedRevision":null,"enabled":true,"targetIds":["project-a"],"workspaceScopes":["tester.read"]}';
const NONCE = '00ff00ff00ff00ff00ff00ff00ff00ff';
const AT = 1_700_000_000_000;

describe('screen scope proof', () => {
  test('matches the vector the Rust command signs', () => {
    expect(screenScopeProofMessage(AT, NONCE, ARGS)).toBe(`screen-scope-v1\n${AT}\n${NONCE}\n${ARGS}`);
    const vector = readFileSync(join(import.meta.dir, 'fixtures/screen-workroom-scope-proof.txt'), 'utf8').trim();
    expect(screenScopeProof(key, AT, NONCE, ARGS)).toBe(vector);
  });

  test('accepts a fresh proof once, for exactly the signed args', () => {
    let now = AT + 1_000;
    const verifier = new ScreenScopeProofVerifier(key, () => now);
    const body = { argsJson: ARGS, issuedAt: AT, nonce: NONCE, proof: screenScopeProof(key, AT, NONCE, ARGS) };
    expect(verifier.verify(body)).toBe(ARGS);
    expect(() => verifier.verify(body)).toThrow(expect.objectContaining({ code: 'SCREEN_WORKROOM_OWNER_REQUIRED' }));
    const other = { ...body, nonce: 'ab'.repeat(16) };
    expect(() => verifier.verify({ ...other, argsJson: ARGS.replace('project-a', 'project-b') })).toThrow(expect.objectContaining({ code: 'SCREEN_WORKROOM_OWNER_REQUIRED' }));
    now = AT + SCREEN_SCOPE_PROOF_WINDOW_MS + 1;
    const late = { ...body, nonce: 'cd'.repeat(16), proof: screenScopeProof(key, AT, 'cd'.repeat(16), ARGS) };
    expect(() => verifier.verify(late)).toThrow(expect.objectContaining({ code: 'SCREEN_WORKROOM_OWNER_EXPIRED' }));
  });

  test('refuses without a key, with a malformed body, another key, or a seat proof of the same bytes', () => {
    const body = { argsJson: ARGS, issuedAt: AT, nonce: NONCE, proof: screenScopeProof(key, AT, NONCE, ARGS) };
    expect(() => new ScreenScopeProofVerifier(null, () => AT).verify(body)).toThrow(expect.objectContaining({ code: 'SCREEN_WORKROOM_OWNER_REQUIRED' }));
    const verifier = () => new ScreenScopeProofVerifier(key, () => AT);
    expect(() => verifier().verify({ ...body, proof: screenScopeProof(Buffer.alloc(32, 8), AT, NONCE, ARGS) })).toThrow();
    expect(() => verifier().verify({ ...body, proof: seatProof(key, 'seat-alias', AT, NONCE, ARGS) })).toThrow();
    for (const broken of [
      { ...body, nonce: 'short' }, { ...body, proof: 'zz' }, { ...body, issuedAt: '1700000000000' }, { ...body, argsJson: 7 },
      { ...body, argsJson: 'x'.repeat(3001) }, { argsJson: ARGS },
    ]) expect(() => verifier().verify(broken as Record<string, unknown>)).toThrow(expect.objectContaining({ code: 'SCREEN_WORKROOM_OWNER_REQUIRED' }));
  });
});
