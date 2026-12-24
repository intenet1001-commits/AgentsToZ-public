/**
 * Git safety rules shared by every path that sends repository content off this device.
 *
 * Extracted from src/projectMemoryPrivateGitHubArchive.ts (2026-12-06) so the long-term-memory archive and the device
 * backup (src/deviceBackupPush.ts) refuse the same things: the same high-confidence secret rules decide whether a blob
 * may leave, and no caller can build a forced, mirrored or deleting push. The archive's exact refspec check stays in
 * the archive; only the forbidden-argument part is shared.
 *
 * Reports name the rule, never the matched text — a secret must not reach a log, a manifest or a screen.
 */

/** Named so a report can say which rule matched without quoting the matched text. */
const HIGH_CONFIDENCE_SECRET_RULES: ReadonlyArray<readonly [name: string, pattern: RegExp]> = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{20,}\b/],
  ['github-pat', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['slack-token', /\bxox[a-z]-[A-Za-z0-9-]{10,}\b/i],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{20,}\b/],
  ['named-secret-assignment', /\b(?:SUPABASE_SERVICE_ROLE_KEY|GITHUB_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY)\s*[:=]\s*["']?[^\s"']{8,}/i],
];

/** The first matching rule name, or null. Never returns any part of the content. */
export function highConfidenceSecretRule(content: string, options: { allowCredentialReferences?: boolean } = {}): string | null {
  for (const [name, pattern] of HIGH_CONFIDENCE_SECRET_RULES) {
    if (name === 'named-secret-assignment' && options.allowCredentialReferences) {
      const prefix = /\b(?:SUPABASE_SERVICE_ROLE_KEY|GITHUB_TOKEN|ANTHROPIC_API_KEY|OPENAI_API_KEY)\s*[:=]\s*/gi;
      for (const match of content.matchAll(prefix)) {
        const value = content.slice(match.index! + match[0].length);
        if (!/^["']?[^\s"']{8,}/.test(value)) continue;
        const environmentReference = /^(["'])env\([A-Za-z_][A-Za-z0-9_]*\)\1[ \t]*(?:#[^\r\n]*)?(?=\r?\n|$)/.test(value);
        const serviceRoleLookup = /^keys\.find\([ \t]*([A-Za-z_$][\w$]*)[ \t]*=>[ \t]*\1\.name[ \t]*===[ \t]*(["'])service_role\2[ \t]*\)\?\.api_key[ \t]*;[ \t]*(?=\r?\n|$)/.test(value);
        const serviceRoleReference = /^SUPABASE_SERVICE_ROLE_KEY[ \t]*:/.test(match[0])
          && /^serviceRoleKey[ \t]*\}\)[ \t]*\[key\]/.test(value);
        const undefinedValue = /^undefined[ \t]*(?:[),};]|(?=\r?\n|$))/.test(value);
        if (!environmentReference && !serviceRoleLookup && !serviceRoleReference && !undefinedValue) return name;
      }
    } else if (pattern.test(content)) return name;
  }
  return null;
}

export function containsHighConfidenceSecret(content: string): boolean {
  return highConfidenceSecretRule(content) !== null;
}

/**
 * True when a push argument could overwrite, delete or widen what is sent: force flags, a forced (`+`) refspec,
 * a deleting (`:dst`) refspec, mirror/all/tags/prune and an explicit delete.
 */
export function isForbiddenPushArgument(arg: string): boolean {
  return arg === '--mirror'
    || arg === '--all'
    || arg === '--tags'
    || arg === '--prune'
    || arg === '--delete'
    || arg === '-d'
    || arg === '--force'
    || arg === '-f'
    || arg.startsWith('--force=')
    || arg.startsWith('--force-with-lease')
    || arg.startsWith('--force-if-includes')
    || arg.startsWith('+')
    || arg.startsWith(':');
}

export function hasForbiddenPushArgument(args: readonly string[]): boolean {
  return args.some(isForbiddenPushArgument);
}
