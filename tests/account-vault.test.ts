import {expect, test} from 'bun:test';
import {AccountGrantLedger, ACCOUNT_GRANT_MS, AGENT_SIGN_IN_ORIGINS, agentVaultSlot, exactOrigin, imapServerFor, loginUrlFromOutput,
  mailVaultSlot, sameSignInSite, signInLink, trustedSender, verificationCode} from '../src/accountVault';

test('vault entries are one per AI account and one per email address, in the shape the keychain bridge accepts', () => {
  expect(agentVaultSlot('codex', 'host-default')).toBe('agent:codex:host-default');
  expect(agentVaultSlot('claude', 'acct_0b1c2d3e-4f50-4a1b-8c2d-3e4f5a6b7c8d')).toBe('agent:claude:acct_0b1c2d3e-4f50-4a1b-8c2d-3e4f5a6b7c8d');
  for (const bad of ['acct_x', '../etc', 'acct_0B1C2D3E-4f50-4a1b-8c2d-3e4f5a6b7c8d', '']) expect(agentVaultSlot('codex', bad)).toBeNull();
  expect(mailVaultSlot(' Me.Name+tag@Naver.com ')).toBe('mail:me.name+tag@naver.com');
  for (const bad of ['me@naver', '@naver.com', 'a b@c.com', 'a@@c.com', 'x'.repeat(65) + '@a.com']) expect(mailVaultSlot(bad)).toBeNull();
});

test('a secret goes only to exactly the registered https site', () => {
  expect(exactOrigin('https://Auth.OpenAI.com/log-in?x=1')).toBe('https://auth.openai.com');
  for (const bad of ['http://auth.openai.com', 'https://user:pw@auth.openai.com', 'file:///etc/passwd', 'https://a.com\n', 'nope']) expect(exactOrigin(bad)).toBeNull();
  expect(sameSignInSite(AGENT_SIGN_IN_ORIGINS.codex, 'https://auth.openai.com/u/login/password')).toBe(true);
  for (const phishing of ['https://auth.openai.com.evil.test/', 'https://evil.auth.openai.com/', 'http://auth.openai.com/', 'https://auth.openai.com:8443/'])
    expect(sameSignInSite(AGENT_SIGN_IN_ORIGINS.codex, phishing)).toBe(false);
});

test('the sign-in link comes only from the CLI output and only on that CLI’s own hosts', () => {
  const codex = 'Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=abc.\n';
  expect(loginUrlFromOutput('codex', codex)).toBe('https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=abc');
  expect(loginUrlFromOutput('claude', 'Browser didn’t open? Use the url below:\nhttps://claude.ai/oauth/authorize?code=true&client_id=c')).toBe('https://claude.ai/oauth/authorize?code=true&client_id=c');
  expect(loginUrlFromOutput('codex', 'visit https://auth.openai.com.evil.test/oauth or https://claude.ai/x')).toBeNull();
  expect(loginUrlFromOutput('claude', 'https://claude.ai:444/oauth')).toBeNull();
});

test('verification mail is read only from the agent’s own senders, and an ambiguous code is left to the person', () => {
  expect(trustedSender('codex', 'OpenAI <noreply@tm.openai.com>')).toBe(true);
  expect(trustedSender('claude', 'support@mail.anthropic.com')).toBe(true);
  for (const bad of ['noreply@openai.com.evil.test', 'x@notopenai.com', 'a@b@openai.com', 'OpenAI <noreply@evil.test>']) expect(trustedSender('codex', bad)).toBe(false);
  expect(verificationCode('Your ChatGPT code is 482913. It expires in 10 minutes.')).toBe('482913');
  expect(verificationCode('Order 20261116 shipped. Your verification code: 552301')).toBe('552301');
  expect(verificationCode('Codes 111111 and 222222 are both here')).toBeNull();
  expect(verificationCode('Call 010-1234-5678 for help')).toBeNull();
  expect(verificationCode('no code at all')).toBeNull();
  expect(signInLink('Sign in: https://claude.ai/magic-link#abc. Or https://evil.test/claude', AGENT_SIGN_IN_ORIGINS.claude)).toBe('https://claude.ai/magic-link#abc');
  expect(signInLink('https://claude.ai.evil.test/magic', AGENT_SIGN_IN_ORIGINS.claude)).toBeNull();
});

test('IMAP servers are filled for common mail, never for Microsoft mail', () => {
  expect(imapServerFor('me@naver.com')).toEqual({host: 'imap.naver.com', port: 993});
  expect(imapServerFor('me@hanmail.net')).toEqual({host: 'imap.daum.net', port: 993});
  expect(imapServerFor('me@icloud.com')).toEqual({host: 'imap.mail.me.com', port: 993});
  expect(imapServerFor('me@outlook.com')).toBeNull();
  expect(imapServerFor('me@company.co.kr')).toBeNull();
});

test('an approval is one account, one site, once per kind, ten minutes; another site revokes it', () => {
  let n = 0;
  const ledger = new AccountGrantLedger(() => `g${++n}`), at = 1_000_000;
  const grant = ledger.issue({accountId: 'acct_a', agent: 'codex', mailCode: true}, at);
  expect(grant).toMatchObject({grantId: 'g1', origin: 'https://auth.openai.com', uses: {password: 1, 'mail-code': 1}, expiresAt: at + ACCOUNT_GRANT_MS});
  expect(ledger.use('g1', 'password', 'https://auth.openai.com/log-in/password', at + 1)).toMatchObject({ok: true});
  expect(ledger.use('g1', 'password', 'https://auth.openai.com/log-in/password', at + 2)).toEqual({ok: false, reason: 'grant-used'});
  expect(ledger.use('g1', 'mail-code', 'https://auth.openai.com/email-verification', at + 3)).toMatchObject({ok: true});
  expect(ledger.use('g1', 'mail-code', 'https://auth.openai.com/', at + 4)).toEqual({ok: false, reason: 'grant-used'}); // a replay is distinct from an unknown grant

  ledger.issue({accountId: 'acct_b', agent: 'claude', mailCode: false}, at);
  expect(ledger.use('g2', 'mail-code', 'https://claude.ai/', at + 1)).toEqual({ok: false, reason: 'grant-used'}); // never granted
  expect(ledger.use('g2', 'password', 'https://claude.ai.evil.test/', at + 1)).toEqual({ok: false, reason: 'wrong-origin'});
  expect(ledger.use('g2', 'password', 'https://claude.ai/', at + 2)).toEqual({ok: false, reason: 'grant-invalid'}); // revoked by the wrong site

  ledger.issue({accountId: 'acct_c', agent: 'codex', mailCode: false}, at);
  expect(ledger.use('g3', 'password', 'https://auth.openai.com/', at + ACCOUNT_GRANT_MS)).toEqual({ok: false, reason: 'grant-expired'});
  // A new approval for the same account replaces the old one.
  ledger.issue({accountId: 'acct_d', agent: 'codex', mailCode: false}, at);
  ledger.issue({accountId: 'acct_d', agent: 'codex', mailCode: false}, at + 5);
  expect(ledger.use('g4', 'password', 'https://auth.openai.com/', at + 6)).toEqual({ok: false, reason: 'grant-invalid'});
  expect(ledger.use('g5', 'password', 'https://auth.openai.com/', at + 6)).toMatchObject({ok: true});
});

test('default approval IDs have the 32-byte unpredictable token shape', () => {
  const ledger=new AccountGrantLedger();
  const first=ledger.issue({accountId:'fixture-a',agent:'codex',mailCode:false});
  const second=ledger.issue({accountId:'fixture-b',agent:'codex',mailCode:false});
  expect(first.grantId).toMatch(/^[a-f0-9]{64}$/);
  expect(second.grantId).toMatch(/^[a-f0-9]{64}$/);
  expect(first.grantId).not.toBe(second.grantId);
});
