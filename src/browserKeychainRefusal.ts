/**
 * Why a keychain request stopped before the Mac's own windows opened, in the person's words.
 *
 * The native side refuses with a reason word (src-tauri/src/browser_keychain.rs: `window_gate`, the one-at-a-time
 * guard). Until 2026-11-24 the website-login screen turned every one of them into the same sentence —
 * 「Mac 키체인에 접근할 수 없습니다」 — so 「저장한 로그인 보기」 that did nothing could not be told apart from a broken keychain.
 */
export type BrowserKeychainLang = 'ko' | 'en';

const REFUSAL: Record<BrowserKeychainLang, Record<string, string>> = {
  ko: {
    'untrusted-window': '이 창에서는 키체인을 열 수 없습니다. 아젠투지 본 창이나 아젠투지 브라우저 창에서 다시 시도하세요.',
    'not-focused': '아젠투지 창이 앞에 있지 않아 시작하지 않았습니다. 이 창을 한 번 누른 뒤 다시 시도하세요.',
    busy: '다른 키체인 창이 아직 열려 있습니다. 그 창을 닫은 뒤 다시 시도하세요.',
  },
  en: {
    'untrusted-window': 'The keychain can’t be opened from this window. Try again from the main AgentsToZ window or the AgentsToZ Browser window.',
    'not-focused': 'Nothing was started because the AgentsToZ window wasn’t in front. Click this window once and try again.',
    busy: 'Another keychain window is still open. Close it and try again.',
  },
};

/** The sentence for a refusal reason, or null when the reason is not one of the named ones. */
export function browserKeychainRefusal(reason: unknown, lang: BrowserKeychainLang): string | null {
  return typeof reason === 'string' && Object.hasOwn(REFUSAL[lang], reason) ? REFUSAL[lang][reason]! : null;
}

/**
 * 「저장한 로그인 보기」 with no address: after Mac authentication a native window lists the saved sites and shows the one
 * the person picks. The list never reaches this page.
 */
export const BROWSER_KEYCHAIN_BROWSE: Record<BrowserKeychainLang, {hint: string; none: string}> = {
  ko: {
    hint: '주소를 비워 두고 「저장한 로그인 보기」를 누르면, Mac 인증 뒤 저장한 사이트 목록에서 골라 볼 수 있습니다.',
    none: '저장한 웹사이트 로그인이 없습니다.',
  },
  en: {
    hint: 'Leave the address empty and choose “View saved login” to pick from your saved sites after Mac authentication.',
    none: 'There are no saved website logins.',
  },
};

/** Which request 「저장한 로그인 보기」 sends: the typed site, the saved-site list for an empty field, or nothing for a bad address. */
export function browserKeychainViewRequest(address: string, origin: string | null): 'view' | 'browse' | 'invalid' {
  if (origin) return 'view';
  return address.trim() ? 'invalid' : 'browse';
}
