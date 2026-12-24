import { validateSubmissionText } from './workroomSubmissionProtocol';
import { containsHighConfidenceWhatISaidSecret } from './whatISaidRedaction';
import { WORKROOM_SURFACE_LIMITS, WORKROOM_SURFACE_PREFIX, surfaceActionId, surfaceBytes, type SurfaceSource } from './workroomSurfaceProtocol';

const unsafe = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/u;
const forbiddenSpace = /[^\S ]/u;
const secretPrompt = /(?:암호|비밀번호|비번|패스워드|패스코드|인증번호|인증코드|보안코드|일회용코드|복구키|생체인증|터치아이디|페이스아이디)|\b(?:password|passcode|pin|otp|mfa|totp|touch\s*id|face\s*id|api\s*key|auth\s*code|recovery\s*code|verification\s*code)\b/iu;
export const surfaceButtonLabel = /^[\p{L}\p{N} .,·:_?\-]{1,60}$/u;

export function surfaceDisplayText(text: unknown, max: number, multiline = false): string | null {
  if (typeof text !== 'string' || text.length > max * 4) return null;
  const normalized = text.normalize('NFC');
  const inspected = multiline ? normalized.replaceAll('\n', '') : normalized;
  if (!normalized.trim() || [...normalized].length > max || unsafe.test(inspected) ||
      forbiddenSpace.test(inspected) || /\p{M}{3}/u.test(normalized)) return null;
  if (multiline && (normalized.split('\n').length > 12 || /\n{3}/u.test(normalized))) return null;
  const words = normalized.normalize('NFKC').replace(/[-_]/g, ' ');
  if (secretPrompt.test(words) || secretPrompt.test(words.replace(/\s+/g, '')) ||
      containsHighConfidenceWhatISaidSecret(normalized)) return null;
  return normalized;
}

export function surfaceInputValue(text: string): string | null {
  const normalized = text.normalize('NFC');
  if (unsafe.test(normalized) || forbiddenSpace.test(normalized) ||
      surfaceBytes(JSON.stringify(normalized)) > WORKROOM_SURFACE_LIMITS.input ||
      /^\s*\d{4,8}\s*$/.test(normalized) || containsHighConfidenceWhatISaidSecret(normalized)) return null;
  return normalized;
}

export function workroomSurfaceLine(label: string, input: string | undefined, by: SurfaceSource, actionId: string): string {
  if (!surfaceButtonLabel.test(label) || surfaceDisplayText(label, 60) !== label || !surfaceActionId(actionId)) {
    throw new Error('AI 카드의 답을 확인하지 못했습니다.');
  }
  const typed = input === undefined ? undefined : surfaceInputValue(input);
  if (typed === null) throw new Error('AI 카드에 입력한 글을 보낼 수 없습니다.');
  const line = `${WORKROOM_SURFACE_PREFIX} 「${label}」${typed === undefined ? '' : ` · 입력=${JSON.stringify(typed)}`} · ${by === 'phone' ? '휴대폰' : 'Mac'}에서 · id=${actionId.slice(0, 8)}`;
  if (surfaceBytes(line) > WORKROOM_SURFACE_LIMITS.line) throw new Error('AI 카드의 답이 너무 깁니다.');
  validateSubmissionText(line + '\r');
  return line;
}
