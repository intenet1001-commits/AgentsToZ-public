import {useState} from 'react';
import {invoke, isTauri} from '@tauri-apps/api/core';
import type {CliAccountAgent} from './cliAccountProtocol';
import {AGENT_SIGN_IN_ORIGINS, agentVaultSlot} from './accountVault';
import {browserKeychainOutcome, GOOGLE_PASSWORD_IMPORT_URL} from './BrowserHubAccess';
import {browserKeychainRefusal} from './browserKeychainRefusal';
import {MailAccountLink} from './MailAccountsPanel';

const small = 'min-h-[36px] rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs disabled:opacity-50';
const NOTICE: Record<string, string> = {
  saved: '이 Mac 키체인에 저장했습니다.',
  savedApple: '이 Mac 키체인에 저장했습니다. 열린 암호 앱에서 파일 → 암호 가져오기로 선택된 파일을 고르면 Apple 암호에도 들어갑니다.',
  savedGoogle: '이 Mac 키체인에 저장했습니다. 열린 Google 비밀번호 페이지에서 가져오기로 선택된 파일을 고르면 Google에도 들어갑니다.',
  savedBoth: '이 Mac 키체인에 저장했습니다. 암호 앱과 Google 비밀번호 페이지에서 각각 가져오기를 마치면 다른 기기에서도 자동 완성됩니다.',
  savedExportFailed: '이 Mac 키체인에는 저장했지만 가져오기 파일을 만들지 못했습니다.',
  viewed: '', removed: '저장된 로그인 정보를 지웠습니다.', cancelled: '취소했습니다.', missing: '저장된 로그인 정보가 없습니다.',
  purged: '', invalid: '이 계정의 로그인 정보를 다룰 수 없습니다.', unavailable: '키체인을 사용할 수 없습니다. 앱이 앞에 있는지 확인하고 다시 시도하세요.',
  busy: '다른 키체인 작업이 끝난 뒤 다시 시도하세요.',
  // Without these two a view that stopped after Mac authentication showed nothing at all.
  focusLost: 'Mac 인증 중 앱이 뒤로 가서 멈췄습니다. 이 창을 앞으로 가져와 다시 시도하세요.',
  expired: '확인 시간이 지나 멈췄습니다. 다시 시도하세요.',
};

/**
 * 「로그인 정보」 for one AI account (2026-11-16): the ID and password the official sign-in asks for, kept in this Mac's
 * keychain under the account's own entry and, if chosen, prepared for Apple Passwords and Google Password Manager so
 * other devices can autofill the same sign-in. The values are typed into the native secure dialog, never into this page.
 */
export function AgentVaultButtons({agent, accountId, label, disabled}: {agent: CliAccountAgent; accountId: string; label: string; disabled?: boolean}) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const slot = agentVaultSlot(agent, accountId);
  if (!isTauri() || !/Macintosh/.test(navigator.userAgent) || !slot) return null;
  const manage = async (operation: 'save' | 'view' | 'remove') => {
    setBusy(true); setNotice('');
    try {
      const result = await invoke<string>('browser_keychain', {operation, address: AGENT_SIGN_IN_ORIGINS[agent], slot});
      const outcome = browserKeychainOutcome(result as Parameters<typeof browserKeychainOutcome>[0]);
      setNotice(NOTICE[outcome.notice] ?? NOTICE[result] ?? '');
      if (outcome.google) try { await invoke('open_in_chrome', {url: GOOGLE_PASSWORD_IMPORT_URL, profileDirectory: null}); } catch { /* the notice says where to import */ }
    } catch (error) { setNotice(browserKeychainRefusal(error, 'ko') ?? NOTICE[String(error)] ?? NOTICE.unavailable ?? ''); }
    finally { setBusy(false); }
  };
  return <div className="space-y-1" data-testid={`ai-login-vault-${accountId}`}>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={small} disabled={busy || disabled} aria-label={`${label} 로그인 정보 저장`}
        title="공식 로그인에 쓰는 아이디·비밀번호를 이 Mac 키체인에 저장하고, 고르면 Apple 암호·Google 비밀번호 관리자용 가져오기 파일도 만듭니다."
        onClick={() => void manage('save')}>로그인 정보 저장</button>
      <button type="button" className={small} disabled={busy || disabled} aria-label={`${label} 로그인 정보 보기`} onClick={() => void manage('view')}>보기</button>
      <button type="button" className={small} disabled={busy || disabled} aria-label={`${label} 로그인 정보 삭제`} onClick={() => void manage('remove')}>정보 삭제</button>
    </div>
    <MailAccountLink agent={agent} accountId={accountId} label={label} disabled={busy||disabled}/>
    {notice && <p role="status" className="text-xs text-[var(--ink-3)]">{notice}</p>}
  </div>;
}
