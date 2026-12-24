import {expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {BROWSER_LOGIN_PATHS, browserLoginPaths} from '../src/browserLoginPaths';
import {MailAccountsPanel} from '../src/MailAccountsPanel';
import {HELPDESK_DEV_GUIDES} from '../src/helpdeskDevGuides';

const root = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('the person path comes first and says no app password is needed, in both languages', () => {
  expect(BROWSER_LOGIN_PATHS.ko.personPath).toContain('그냥 브라우저에서 로그인');
  expect(BROWSER_LOGIN_PATHS.ko.personPath).toContain('그 프로필에 유지');
  expect(BROWSER_LOGIN_PATHS.ko.personPath).toContain('앱 비밀번호는 필요 없습니다');
  expect(BROWSER_LOGIN_PATHS.en.personPath).toContain('No app password is needed');
  for (const lang of ['ko', 'en'] as const) {
    const copy = BROWSER_LOGIN_PATHS[lang];
    // Every sentence that asks for a mailbox or app password says it is optional and only for the AI signing in alone.
    for (const sentence of [copy.mailOptional, copy.mailChoice, copy.vaultMail('네이버 메일'), copy.mailLink])
      expect(sentence).toMatch(lang === 'ko' ? /선택/ : /[Oo]ptional/);
    for (const sentence of [copy.mailOptional, copy.mailChoiceHelp, copy.vaultMail('Gmail'), copy.mailLink])
      expect(sentence).toMatch(lang === 'ko' ? /AI가 .*혼자/ : /AI .*by itself/);
  }
  expect(browserLoginPaths('en')).toBe(BROWSER_LOGIN_PATHS.en);
  expect(browserLoginPaths(undefined)).toBe(BROWSER_LOGIN_PATHS.ko);
});

test('the mailbox panel opens with the optional sentence, not with a requirement', () => {
  for (const lang of ['ko', 'en'] as const) {
    const html = renderToStaticMarkup(<MailAccountsPanel lang={lang}/>);
    expect(html).toContain(BROWSER_LOGIN_PATHS[lang].mailOptional);
    expect(html).toContain('data-testid="mail-accounts-optional"');
  }
});

test('the keychain panel leads with signing in by hand and labels the mail choice optional', () => {
  const access = read('src/BrowserHubAccess.tsx');
  expect(access).toContain('data-testid="browser-hub-login-person-path"');
  expect(access).toContain('paths.personPath');
  expect(access).toContain('paths.keychainPurpose');
  // The person path is said before the 「무엇을 등록할까요?」 choice.
  expect(access.indexOf('browser-hub-login-person-path')).toBeLessThan(access.indexOf('data-testid="browser-hub-keychain-kind"'));
  expect(access).toContain('mailChoice:BROWSER_LOGIN_PATHS.ko.mailChoice');
  expect(access).toContain('mailChoice:BROWSER_LOGIN_PATHS.en.mailChoice');
});

test('the AI vault card, the AI-account mailbox link and the profile page do not read as a requirement', () => {
  const card = read('src/WorkroomVaultCard.tsx');
  expect(card).not.toContain('설정에서 앱 비밀번호를 준비하세요.</p>');
  expect(card).toContain('BROWSER_LOGIN_PATHS.ko.vaultMail(mailGuide.name)');
  const mail = read('src/MailAccountsPanel.tsx');
  expect(mail).not.toContain("'먼저 앱 설정 → 계정 → 메일함 관리에서 메일함을 등록하세요.'");
  expect(mail).toContain('paths.mailLink');
  const panel = read('src/BrowserHubPanel.tsx');
  expect(panel).toContain('data-testid="browser-profile-login-stays"');
  expect(panel.indexOf('browser-profile-login-stays')).toBeLessThan(panel.indexOf('data-testid="browser-profile-keychain-count"'));
});

test('the helpdesk mailbox guide says the mailbox is optional', () => {
  const guide = HELPDESK_DEV_GUIDES.find(item => item.id === 'dev-mail-setup');
  expect(guide?.text).toContain('선택 사항');
  expect(guide?.text).toContain('사람이 직접 로그인하면');
});
