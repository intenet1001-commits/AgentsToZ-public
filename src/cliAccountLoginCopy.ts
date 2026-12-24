import {HOST_CLI_ACCOUNT_ID,type CliAccountSummary} from './cliAccountProtocol';

/** What 「공식 로그인」 opened, said while that sign-in runs (app settings and the Workroom's account picker). */
/** `agent` is the CLI's name; only Antigravity signs in on a Terminal screen. */
export const cliAccountLoginStarted = (agent: string) => agent === 'agy'
  ? '열린 터미널 창의 Antigravity 화면에서 원하는 Google 계정으로 로그인하세요. 로그인되면 자동으로 확인합니다.'
  : '이 Mac의 공식 로그인 화면에서 원하는 계정으로 로그인하세요. 끝나면 자동으로 확인합니다.';

/**
 * Still signing in: the login runs, or it has just ended and the Mac's own check of the account has not answered yet
 * (`checkedAt` null — the manager clears it when the login ends and sets it when that check returns).
 */
export const cliAccountLoginPending = (account: CliAccountSummary) =>
  account.loginState === 'authenticating' || account.loginState === 'idle' && account.checkedAt === null;

/**
 * The result once that sign-in is no longer running, or null while it still is (or the account is gone). The started text
 * is out of date by then: after two Antigravity sign-ins (2026-11-23) each card said 「로그인됨」 under 「…로그인하세요」.
 */
export function cliAccountLoginOutcome(agent: string, account: CliAccountSummary | undefined): string | null {
  if (!account || cliAccountLoginPending(account)) return null;
  if (account.authState === 'signed-in') return `✓ 「${account.label}」 로그인을 확인했습니다.${agent === 'agy' ? ' 터미널 창의 Antigravity는 닫아도 됩니다.' : ''}`;
  return `「${account.label}」 로그인을 확인하지 못했습니다. 로그인을 마쳤다면 「상태 확인」을, 아니면 「공식 로그인」을 다시 누르세요.`;
}

/**
 * An account's status in a list (app settings, the project screen, the Workroom). Antigravity is never checked by the app
 * itself (its keychain unlock is a person's step, cliAccountManager #checkUnchecked), so after every app start its
 * accounts read unknown: that is said as «not checked yet» with the button to press, not as a fault. `remote` (the
 * Workroom from a phone) has no 「상태 확인」 button, so there the step is named as one for this Mac.
 */
export function cliAccountStatusLabel(agent: string, s: Pick<CliAccountSummary,'authState'|'loginState'>, remote = false): string {
  if (s.loginState === 'authenticating') return '로그인 진행 중';
  if (s.loginState === 'failed') return '로그인 미완료 · 상태 확인 필요';
  if (s.authState === 'unknown') return agent === 'agy' ? remote ? '아직 확인 안 함 · Mac에서 「상태 확인」 필요' : '아직 확인 안 함 · 「상태 확인」을 누르세요' : '확인 필요';
  return s.authState === 'signed-in' ? '로그인됨' : '로그인 필요';
}

/**
 * Whether an added account can be made this Mac's default from 앱 설정 (the card's button and the dropdown). A signed-in
 * account can; one signed out or signing in cannot. An unchecked one can only for Antigravity, which the app never checks
 * by itself (choosing it runs the check, and the Mac refuses an unsigned one): Codex and Claude are checked when the
 * screen opens, so their unknown means that check gave no clear answer and stays blocked as before.
 */
export function cliAccountMacDefaultSelectable(agent: string, s: Pick<CliAccountSummary,'id'|'authState'|'loginState'>): boolean {
  if (s.id === HOST_CLI_ACCOUNT_ID) return true;
  if (s.loginState === 'authenticating') return false;
  return s.authState === 'signed-in' || agent === 'agy' && s.authState === 'unknown';
}

/** 「이 Mac 기본으로」's hint (also the dropdown option's), in step with cliAccountStatusLabel and cliAccountMacDefaultSelectable. */
export function cliAccountMacDefaultHint(agent: string, s: Pick<CliAccountSummary,'authState'|'loginState'>): string {
  if (s.authState === 'signed-in' && s.loginState !== 'authenticating') return '따로 고르지 않은 모든 프로젝트의 새 작업에 이 계정을 씁니다.';
  if (s.authState === 'signed-out' || s.loginState === 'authenticating') return '공식 로그인을 마친 뒤 이 Mac 기본으로 정할 수 있습니다.';
  const choose = agent === 'agy' ? '바로 고르면 이 계정의 키체인을 열어 확인한 뒤 정합니다.' : '확인되면 이 Mac 기본으로 정할 수 있습니다.';
  if (s.loginState === 'failed') return `로그인을 마치지 못했습니다. 마쳤다면 「상태 확인」을 누르세요. ${choose}`;
  return `로그인 상태를 아직 확인하지 않았습니다. 「상태 확인」을 누르세요. ${choose}`;
}

/** Why the Antigravity accounts are not checked when the screen opens, and what to do instead. */
export const AGY_NO_AUTO_CHECK_NOTE = 'Antigravity는 계정마다 키체인을 열어야 해서 앱이 저절로 확인하지 않습니다. 각 계정의 「상태 확인」을 누르세요.';

/** 「이름 바꾸기」's result: only the name changes. */
export const CLI_ACCOUNT_RENAMED = '이름을 바꿨습니다. 로그인과 선택은 그대로입니다.';

/**
 * The name 「이름 바꾸기」 starts from: the current one, without a leftover 「(복구)」 suffix that an earlier repair typed
 * into a profile's name. Only a suggestion in the field — nothing is renamed until the person saves. `taken` is the
 * other active accounts' names in the same CLI: the store refuses a duplicate there, and the usual case is exactly a
 * 「<P>」 beside 「<P> (복구)」, so a stripped name already in use is not suggested and the current one stays.
 */
export function cliAccountRenameSuggestion(label: string, taken: readonly string[] = []): string {
  const stripped = label.replace(/\s*\(복구\)\s*$/u, '').trim();
  return stripped && !taken.includes(stripped) ? stripped : label;
}
