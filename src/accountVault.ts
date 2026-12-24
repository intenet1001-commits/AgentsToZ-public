/**
 * 계정 금고의 규칙 (2026-11-16, docs/plans/account-vault-login-2026-11-16/DESIGN.md).
 * Pure functions only: no keychain access, no network, no secret values. The keychain bridge
 * (src-tauri/src/browser_keychain.rs) keeps the secrets; this module decides which entry, which site and which mail.
 */
import type {CliAccountAgent} from './cliAccountProtocol';

/** The site each CLI's official sign-in asks for the password on. Confirm with a real sign-in (DESIGN.md M4). */
export const AGENT_SIGN_IN_ORIGINS: Record<CliAccountAgent, string> = {
  codex: 'https://auth.openai.com', claude: 'https://claude.ai', agy: 'https://accounts.google.com',
};
/** Hosts the CLI's own sign-in link may point to (its printed authorize URL). */
const AGENT_LOGIN_HOSTS: Record<CliAccountAgent, readonly string[]> = {
  codex: ['auth.openai.com'], claude: ['claude.com', 'claude.ai', 'console.anthropic.com'], agy: ['accounts.google.com'],
};
/** Sender domains whose verification mail may be read for that agent's sign-in (the domain or a subdomain). */
export const VERIFICATION_SENDERS: Record<CliAccountAgent, readonly string[]> = {
  codex: ['openai.com'], claude: ['anthropic.com'], agy: ['google.com'],
};

const ACCOUNT_ID = /^(host-default|acct_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const MAIL = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** The vault entry of one AI account (several accounts share a sign-in site, so the account names the entry). */
export function agentVaultSlot(agent: CliAccountAgent, accountId: string): string | null {
  return ACCOUNT_ID.test(accountId) ? `agent:${agent}:${accountId}` : null;
}
/** The vault entry of an email account that receives verification mail. The address is normalized to lower case. */
export function mailVaultSlot(address: string): string | null {
  const value = address.trim().toLowerCase();
  return value.length <= 254 && MAIL.test(value) ? `mail:${value}` : null;
}

/** The exact https origin of an address, or null (no other scheme, no user info, no control characters). */
export function exactOrigin(address: string): string | null {
  if (address.length > 4096 || /[\s\u0000-\u001f]/.test(address)) return null;
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}
/** A secret is entered only on exactly the registered site: same scheme, host and port. No subdomain, no http. */
export function sameSignInSite(registered: string, current: string): boolean {
  const a = exactOrigin(registered), b = exactOrigin(current);
  return !!a && a === b;
}

/** The sign-in link the CLI printed (Codex `login`, Claude `auth login`), restricted to that CLI's own hosts. */
export function loginUrlFromOutput(agent: CliAccountAgent, output: string): string | null {
  for (const match of output.slice(0, 64 * 1024).matchAll(/https:\/\/[^\s"'<>`]+/g)) {
    const raw = match[0].replace(/[).,;\]]+$/, '');
    try {
      const url = new URL(raw);
      if (AGENT_LOGIN_HOSTS[agent].includes(url.hostname) && !url.username && !url.password && url.port === '') return url.toString();
    } catch { /* not a URL */ }
  }
  return null;
}

/** Whether a From address belongs to the agent's verification senders (the exact domain or one of its subdomains). */
export function trustedSender(agent: CliAccountAgent, from: string): boolean {
  const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
  const domain = address.trim().toLowerCase().split('@')[1];
  if (!domain || address.split('@').length !== 2) return false;
  return VERIFICATION_SENDERS[agent].some(d => domain === d || domain.endsWith('.' + d));
}

const CODE_WORDS = /(code|코드|인증|verification|verify|one[- ]time|OTP)/i;
/**
 * The verification code in a mail, or null when there is none or more than one could be it.
 * A single standalone 6–8 digit number wins; with several, only the one right after a code word.
 * Ambiguous mail goes to the person rather than a guess.
 */
export function verificationCode(text: string): string | null {
  const body = text.slice(0, 32 * 1024);
  const numbers = [...body.matchAll(/(?<![\d-])(\d{6,8})(?![\d-])/g)];
  const distinct = [...new Set(numbers.map(m => m[1]))];
  if (distinct.length === 1) return distinct[0] ?? null;
  const near = distinct.filter(code => numbers.some(m => m[1] === code && CODE_WORDS.test(body.slice(Math.max(0, m.index! - 80), m.index))));
  return near.length === 1 ? near[0] ?? null : null;
}
/** A sign-in link in the mail, only on exactly the registered site. */
export function signInLink(text: string, registered: string): string | null {
  for (const match of text.slice(0, 32 * 1024).matchAll(/https:\/\/[^\s"'<>`]+/g)) {
    const raw = match[0].replace(/[).,;\]]+$/, '');
    if (sameSignInSite(registered, raw)) return raw;
  }
  return null;
}

/** IMAP servers for common mail domains. Microsoft mail is OAuth only (no password IMAP), so it has none. */
const IMAP: Record<string, {host: string; port: number}> = {
  'naver.com': {host: 'imap.naver.com', port: 993},
  'daum.net': {host: 'imap.daum.net', port: 993}, 'hanmail.net': {host: 'imap.daum.net', port: 993},
  'kakao.com': {host: 'imap.kakao.com', port: 993},
  'icloud.com': {host: 'imap.mail.me.com', port: 993}, 'me.com': {host: 'imap.mail.me.com', port: 993}, 'mac.com': {host: 'imap.mail.me.com', port: 993},
  'gmail.com': {host: 'imap.gmail.com', port: 993}, 'googlemail.com': {host: 'imap.gmail.com', port: 993},
};
export const OAUTH_ONLY_MAIL = ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'] as const;
export function imapServerFor(address: string): {host: string; port: number} | null {
  const domain = address.trim().toLowerCase().split('@')[1] ?? '';
  return IMAP[domain] ?? null;
}

/** 계정 입력 승인: one account, one site, used once per kind, ten minutes. */
export const ACCOUNT_GRANT_MS = 10 * 60_000;
export type AccountGrantUse = 'password' | 'mail-code';
export type AccountGrantRefusal = 'grant-invalid' | 'grant-used' | 'grant-expired' | 'wrong-origin';
export interface AccountGrant {grantId: string; accountId: string; agent: CliAccountAgent; origin: string; uses: Record<AccountGrantUse, number>; expiresAt: number}

/**
 * The approvals a person gave on the approval card. A grant is used up per kind; a use on any other site
 * revokes the whole grant (a page that moved the sign-in elsewhere is treated as phishing).
 */
export class AccountGrantLedger {
  #grants = new Map<string, AccountGrant>();
  constructor(private readonly id: () => string = () => Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('')) {}
  issue(input: {accountId: string; agent: CliAccountAgent; mailCode: boolean}, now = Date.now()): AccountGrant {
    const origin = AGENT_SIGN_IN_ORIGINS[input.agent];
    for (const [key, grant] of this.#grants) if (grant.expiresAt <= now || grant.accountId === input.accountId) this.#grants.delete(key);
    if (this.#grants.size>=128) throw new Error('Too many account grants.');
    const grantId=this.id();
    if (!grantId || this.#grants.has(grantId)) throw new Error('Account grant ID unavailable.');
    const grant: AccountGrant = {grantId, accountId: input.accountId, agent: input.agent, origin,
      uses: {password: 1, 'mail-code': input.mailCode ? 1 : 0}, expiresAt: now + ACCOUNT_GRANT_MS};
    this.#grants.set(grant.grantId, grant);
    return {...grant, uses: {...grant.uses}};
  }
  use(grantId: string, kind: AccountGrantUse, currentAddress: string, now = Date.now()): {ok: true; grant: AccountGrant} | {ok: false; reason: AccountGrantRefusal} {
    const grant = this.#grants.get(grantId);
    if (!grant) return {ok: false, reason: 'grant-invalid'};
    if (grant.expiresAt <= now) { this.#grants.delete(grantId); return {ok: false, reason: 'grant-expired'}; }
    if (!sameSignInSite(grant.origin, currentAddress)) { this.#grants.delete(grantId); return {ok: false, reason: 'wrong-origin'}; }
    if (grant.uses[kind] < 1) return {ok: false, reason: 'grant-used'};
    grant.uses[kind] -= 1;
    // Retain the exhausted record until expiry so a replay reports grant-used, never a fresh grant.
    return {ok: true, grant: {...grant, uses: {...grant.uses}}};
  }
  revoke(grantId: string) { this.#grants.delete(grantId); }
}
