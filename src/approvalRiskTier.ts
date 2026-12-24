import type { CrossDeviceApprovalAction, CrossDeviceApprovalRoot } from './crossDeviceApprovalProtocol';

/**
 * 결재 위험 등급 (docs/plans/cross-device-mobile-approval-2026-12-11.md B-4 P1, B-5). An allow-list, never a block-list:
 * only a plain command this table names is routine. Anything else — shell syntax, a path, a wrapper, a word this table
 * does not know — goes up to T2, so `g\it push`, `$(printf git) push`, `./ship.sh`, `npx vercel` and `npm test; id`
 * are never routine. A command the person cannot read whole (cut at the screen width, `[redacted]`, hidden characters)
 * is T3: it is shown on that Mac only, never approved on a phone.
 *
 * T0 read only — no approval. T1 routine — covered by the start approval (착수). T2 irreversible or unknown — one
 * approval per step. T3 not phone-approvable — 「그 기기에서 직접 하셔야 합니다」.
 */
export type ApprovalTier = 'T0' | 'T1' | 'T2' | 'T3';
export type ApprovalTierReason =
  | 'read-only' | 'allow-listed' | 'shell-syntax' | 'not-allow-listed' | 'irreversible' | 'truncated' | 'redacted' | 'unreadable';
export interface ApprovalTierResult { tier: ApprovalTier; reason: ApprovalTierReason }
export interface ApprovalCommandSource {
  /** The caller knows the text was cut (an 8×96 screen excerpt, a capped log line). */
  truncated?: boolean;
  /** The column width of the excerpt the text came from; a line that fills it may continue off screen. */
  excerptWidth?: number;
}

type Rule = { argv: readonly string[]; tier: 'T0' | 'T1'; flags?: readonly string[]; operands?: boolean };
const RULES: readonly Rule[] = [
  { argv: ['pwd'], tier: 'T0' },
  { argv: ['ls'], tier: 'T0', flags: ['-l', '-a', '-la', '-al', '-1'], operands: true },
  { argv: ['git', 'status'], tier: 'T0', flags: ['-s', '--short', '-b', '--branch', '--porcelain'] },
  { argv: ['git', 'log'], tier: 'T0', flags: ['--oneline', '--stat', '-n'], operands: true },
  { argv: ['git', 'diff'], tier: 'T0', flags: ['--stat', '--cached', '--staged', '--name-only', '--check'], operands: true },
  { argv: ['git', 'show'], tier: 'T0', flags: ['--stat', '--name-only'], operands: true },
  { argv: ['git', 'rev-parse'], tier: 'T0', flags: ['--abbrev-ref', '--show-toplevel', '--short'], operands: true },
  { argv: ['git', 'branch', '--show-current'], tier: 'T0' },
  { argv: ['git', 'add'], tier: 'T1', flags: ['-A', '--all', '-u'], operands: true },
  { argv: ['git', 'commit'], tier: 'T1', flags: ['-m'], operands: true },
  { argv: ['git', 'fetch'], tier: 'T1', flags: ['--prune'], operands: true },
  { argv: ['git', 'switch', '-c'], tier: 'T1', operands: true },
  { argv: ['npm', 'test'], tier: 'T1' },
  { argv: ['pnpm', 'test'], tier: 'T1' },
  { argv: ['yarn', 'test'], tier: 'T1' },
  { argv: ['bun', 'test'], tier: 'T1', operands: true },
  ...['test', 'lint', 'typecheck', 'build'].flatMap(script => [
    { argv: ['npm', 'run', script], tier: 'T1' as const },
    { argv: ['bun', 'run', script], tier: 'T1' as const },
    { argv: ['pnpm', 'run', script], tier: 'T1' as const },
  ]),
  { argv: ['cargo', 'test'], tier: 'T1' },
  { argv: ['cargo', 'check'], tier: 'T1' },
  { argv: ['cargo', 'build'], tier: 'T1' },
];

/** Words that make a step irreversible or leave the machine; only for the reason shown — the tier is T2 either way. */
const IRREVERSIBLE = /\b(push|publish|deploy|release|merge|rebase|reset|clean|rm|rmdir|delete|drop|vercel|netlify|fly|wrangler|supabase|gh|curl|wget|ssh|scp|rsync|sudo|login|logout|security|chmod|chown|kill|launchctl)\b/i;
/** Hidden or misleading characters: controls, format (bidi), private use, line/paragraph separators. */
const UNREADABLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;
const REDACTED = /\[(?:redacted|masked|hidden)\]|<redacted>|\*{3,}/i;
const WORD = /^[A-Za-z0-9_\-.=:@,+/%]+$/;

function truncated(text: string, source: ApprovalCommandSource): boolean {
  if (source.truncated) return true;
  if (/(?:…|\.\.\.)\s*$/.test(text)) return true;
  const width = source.excerptWidth;
  return typeof width === 'number' && Number.isSafeInteger(width) && width > 0 && displayColumnsUpperBound(text) >= width;
}

/**
 * An upper bound on the terminal columns the text fills. ASCII is one column, a tab up to eight, and every other code
 * point two — Hangul, CJK, fullwidth and emoji take two, and an ambiguous-width character can too. Counting a combining
 * mark as two only overestimates, which can only escalate to T3, never hide a cut line (2026-12-11 review).
 */
function displayColumnsUpperBound(text: string): number {
  let columns = 0;
  for (const char of text) columns += char === '\t' ? 8 : char.codePointAt(0)! < 0x80 ? 1 : 2;
  return columns;
}

/**
 * A deliberately small tokenizer: plain words, and whole single- or double-quoted operands with nothing a shell would
 * expand. Any other shell syntax (`;` `&` `|` `$` backquote backslash redirection globbing, a quote glued to a word)
 * returns null — the classifier then escalates instead of guessing what a shell would run.
 */
function tokens(text: string): { value: string; quoted: boolean }[] | null {
  const out: { value: string; quoted: boolean }[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === ' ') { index += 1; continue; }
    if (char === '\'' || char === '"') {
      const end = text.indexOf(char, index + 1);
      if (end < 0) return null;
      const value = text.slice(index + 1, end);
      if (char === '"' && /[$`\\!]/.test(value)) return null;
      // A quote must stand alone: `"g"it` and `'x'y` are one shell word a reader cannot see.
      if (end + 1 < text.length && text[end + 1] !== ' ') return null;
      out.push({ value, quoted: true });
      index = end + 1;
      continue;
    }
    let end = index;
    while (end < text.length && text[end] !== ' ') end += 1;
    const word = text.slice(index, end);
    if (!WORD.test(word)) return null;
    out.push({ value: word, quoted: false });
    index = end;
  }
  return out.length ? out : null;
}

export function classifyApprovalCommand(command: string, source: ApprovalCommandSource = {}): ApprovalTierResult {
  if (typeof command !== 'string' || !command.trim() || UNREADABLE.test(command.replace(/\t/g, ' '))) return { tier: 'T3', reason: 'unreadable' };
  if (REDACTED.test(command)) return { tier: 'T3', reason: 'redacted' };
  if (truncated(command, source)) return { tier: 'T3', reason: 'truncated' };
  const words = tokens(command.replace(/\t/g, ' '));
  if (!words) return { tier: 'T2', reason: 'shell-syntax' };
  // A quoted part may only be an operand: the program and subcommand must be plain words this table names. Flag or operand
  // is decided from the value the program receives — the shell strips the quotes, so `'--output=x'` is still an option.
  // A dash-leading word must be an unquoted flag this table lists (2026-12-11 review: `git diff '--output=…'`).
  for (const rule of RULES) {
    if (words.length < rule.argv.length || !rule.argv.every((word, index) => !words[index]!.quoted && words[index]!.value === word)) continue;
    const rest = words.slice(rule.argv.length);
    const fits = rest.every(word => word.value.startsWith('-')
      ? !word.quoted && (rule.flags ?? []).includes(word.value)
      : rule.operands === true);
    if (fits) return { tier: rule.tier, reason: rule.tier === 'T0' ? 'read-only' : 'allow-listed' };
  }
  return { tier: 'T2', reason: words.some(word => IRREVERSIBLE.test(word.value)) ? 'irreversible' : 'not-allow-listed' };
}

/** A start (착수) is routine — the sandboxed run guards its scope. Every named executor step is irreversible. */
export function approvalTierForAction(action: CrossDeviceApprovalAction, command?: string, source?: ApprovalCommandSource): ApprovalTierResult {
  if (action === 'start') return { tier: 'T1', reason: 'allow-listed' };
  if (action === 'command') return classifyApprovalCommand(command ?? '', source);
  return { tier: 'T2', reason: 'irreversible' };
}

/**
 * Design principle 5 and B-3: T3 is never phone-approvable, and an irreversible step no person started (the root of the
 * task is an AI) is approved on that Mac only. T0 needs no approval at all.
 */
export function approvalPhoneApprovable(tier: ApprovalTier, root: CrossDeviceApprovalRoot): boolean {
  return tier === 'T1' || tier === 'T2' && root === 'human';
}
