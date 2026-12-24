/**
 * What a diagnostic log may not carry when it leaves this device for the developer's VOC inbox (2026-11-22).
 *
 * Logs pick up secrets incidentally — a bearer header, a JWT in an error string, a home folder in a stack trace,
 * an email in an account message. Everything sent is redacted here first and the person sees exactly this text
 * before sending; the receiver applies the same token rules again. Kept pure so the preview and the tests agree.
 */

const RULES: Array<[RegExp, string]> = [
  // Header and key=value secrets keep their name, lose their value.
  [/\b(authorization|proxy-authorization)\s*[:=]\s*(bearer|basic|token)?\s*[^\s,;"']+/gi, '$1: [redacted]'],
  [/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|password|passwd|pwd|client[_-]?secret|service[_-]?role[_-]?key|cookie|set-cookie)(["']?\s*[:=]\s*["']?)[^\s,;"'&]+/gi, '$1$2[redacted]'],
  // Token shapes on their own.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, '[jwt]'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[redacted]'],
  [/\btvly-[A-Za-z0-9_-]{10,}/g, '[redacted]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|xox[abprs]|sbp|sb_secret|sb_publishable)_[A-Za-z0-9_-]{10,}/g, '[redacted]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[private key]'],
  // Mixed letters and digits, 32 or more: keys, tokens, signed URLs. UUIDs stay: they are request and row ids, not secrets.
  [/\b(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b)(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '[redacted]'],
  // People.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]'],
  [/\b01[016789][-. ]?\d{3,4}[-. ]?\d{4}\b/g, '[phone]'],
  [/\+\d{1,3}[-. ]?\d{2,4}[-. ]?\d{3,4}[-. ]?\d{4}\b/g, '[phone]'],
  // Other people's home folders (this one becomes ~ first).
  [/\/Users\/(?!Shared\b)[^/\s'"]+/g, '/Users/[user]'],
  [/\/home\/[^/\s'"]+/g, '/home/[user]'],
  [/\b[A-Za-z]:\\Users\\[^\\\s'"]+/g, 'C:\\Users\\[user]'],
];

/** `home` is this device's home folder; it becomes `~` so paths stay readable without the account name. */
export function redactDiagnosticText(text: string, home?: string | null): string {
  let out = text;
  const base = (home ?? '').replace(/\/+$/, '');
  if (base.length > 1) out = out.split(base).join('~');
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}
