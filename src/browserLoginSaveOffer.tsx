import {invoke, isTauri} from '@tauri-apps/api/core';
import {useEffect, useRef, useState} from 'react';
import {isPersonalBrowserProfile} from './browserHubSpaces';
import {keychainListCache} from './browserKeychainProfiles';
import {browserKeychainRefusal} from './browserKeychainRefusal';
import type {NativeTab} from './OwnedWorkroomBrowser';

/**
 * 「이 프로필에 로그인 저장」 offer after a person signs in by hand (2026-12-20).
 *
 * The native engine marks a tab when the person, holding it, typed on an https page and that page then sent its form
 * (a POST main-frame navigation, native `login_offer::submitted_sign_in`). The mark is the page's origin and a counter —
 * never a field name or value. Saving opens the existing native save window (`browser_keychain save`, Mac authentication),
 * scoped to this profile; the person types the login there, so nothing secret passes through this WebView.
 * A person does not need to save anything to stay signed in: the profile keeps its own cookies.
 */
export type LoginSubmit = {origin: string; seq: number};
export type LoginSaveOffer = LoginSubmit & {tab: string; profileKey: string};

const MUTED_KEY = 'agentstoz:browser-login-offer:muted:v1';
const MUTED_MAX = 200;

/** Only a bare https origin and a positive counter are accepted from the native status. */
export function parseLoginSubmit(value: unknown): LoginSubmit | null {
  if (!value || typeof value !== 'object') return null;
  const {origin, seq} = value as {origin?: unknown; seq?: unknown};
  if (typeof origin !== 'string' || origin.length > 300 || typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.origin !== origin) return null;
  } catch { return null; }
  return {origin, seq};
}

/** The offer to show now for the visible tab, or none: personal profiles only, a person-held tab, a mark not yet answered. */
export function loginSaveOffer(input: {tab: NativeTab | undefined; profileKey: string | null | undefined; answered: ReadonlyMap<string, number>; muted: ReadonlySet<string>}): LoginSaveOffer | null {
  const {tab, profileKey, answered, muted} = input;
  if (!tab || tab.closed || tab.human === false || !profileKey || !isPersonalBrowserProfile(profileKey)) return null;
  if (tab.profileKey && tab.profileKey !== profileKey) return null;
  const submit = parseLoginSubmit(tab.loginSubmit);
  if (!submit || muted.has(submit.origin) || (answered.get(tab.tab) ?? 0) >= submit.seq) return null;
  return {...submit, tab: tab.tab, profileKey};
}

/** The native save request: this site, this profile only. */
export function loginSaveRequest(offer: LoginSaveOffer) {
  return {operation: 'save', address: offer.origin, profileScope: [offer.profileKey]} as const;
}

export function readMutedLoginOrigins(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): Set<string> {
  try {
    const parsed = JSON.parse(storage?.getItem(MUTED_KEY) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => parseLoginSubmit({origin: item, seq: 1}) !== null).slice(-MUTED_MAX) : []);
  } catch { return new Set(); }
}

export function muteLoginOrigin(origin: string, storage: Pick<Storage, 'getItem' | 'setItem'> | null = globalThis.localStorage ?? null): Set<string> {
  const next = readMutedLoginOrigins(storage);
  if (!parseLoginSubmit({origin, seq: 1})) return next;
  next.delete(origin); next.add(origin);
  const kept = [...next].slice(-MUTED_MAX);
  try { storage?.setItem(MUTED_KEY, JSON.stringify(kept)); } catch { /* a preference only */ }
  return new Set(kept);
}

export const LOGIN_SAVE_OFFER_COPY = {
  ko: {
    question: (origin: string, profile: string) => `${origin}에 로그인하셨나요? 로그인은 저장하지 않아도 「${profile}」 프로필에 유지됩니다.`,
    why: '이 프로필에 저장해 두면 AI가 자기 워크룸 브라우저에서 혼자 로그인할 때 쓸 수 있습니다. 아이디·비밀번호는 Mac 보안 창에 입력합니다.',
    save: '이 프로필에 로그인 저장', later: '안 함', mute: '이 사이트는 묻지 않기',
    saved: '이 프로필에 로그인을 저장했습니다.', savedImports: '이 프로필에 로그인을 저장했습니다. 가져오기 파일은 키체인 패널에서 지울 수 있습니다(10분 뒤 자동 삭제).',
    cancelled: '저장하지 않았습니다.', failed: '저장하지 못했습니다. 키체인 패널에서 다시 시도하세요.',
  },
  en: {
    question: (origin: string, profile: string) => `Signed in to ${origin}? The login stays in the “${profile}” profile even if you don’t save it.`,
    why: 'Saving it to this profile lets the AI sign in by itself in its own Workroom browser. You type the username and password in a Mac secure dialog.',
    save: 'Save login to this profile', later: 'Not now', mute: 'Never ask for this site',
    saved: 'Saved the login to this profile.', savedImports: 'Saved the login to this profile. Delete the import files from the keychain panel (removed after 10 minutes).',
    cancelled: 'Nothing was saved.', failed: 'Couldn’t save. Try again from the keychain panel.',
  },
} as const;

export function loginSaveNotice(result: string, lang: 'ko' | 'en'): string {
  const copy = LOGIN_SAVE_OFFER_COPY[lang];
  if (result === 'saved') return copy.saved;
  if (result.startsWith('saved-')) return copy.savedImports;
  if (result === 'cancelled' || result === 'expired') return copy.cancelled;
  return copy.failed;
}

/** The bar under the hub browser. Mac app only (the native save window lives there). */
export function BrowserLoginSaveOffer({tabs, active, profileKey, profileName, lang, native = isTauri() && /Macintosh/.test(globalThis.navigator?.userAgent ?? '')}: {
  tabs: readonly NativeTab[] | undefined; active: string | undefined; profileKey: string; profileName: string; lang: 'ko' | 'en'; native?: boolean;
}) {
  const copy = LOGIN_SAVE_OFFER_COPY[lang];
  const [answered, setAnswered] = useState<Map<string, number>>(() => new Map());
  const [muted, setMuted] = useState<Set<string>>(() => readMutedLoginOrigins());
  const [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), lock = useRef(false);
  useEffect(() => { setAnswered(new Map()); setNotice(''); }, [profileKey]);
  const offer = native ? loginSaveOffer({tab: tabs?.find(tab => tab.tab === active), profileKey, answered, muted}) : null;
  if (!offer && !notice) return null;
  const answer = (done: LoginSaveOffer) => setAnswered(previous => new Map(previous).set(done.tab, done.seq));
  const save = async (current: LoginSaveOffer) => {
    if (lock.current) return; lock.current = true; setBusy(true); setNotice('');
    try {
      const result = await invoke<string>('browser_keychain', loginSaveRequest(current));
      keychainListCache.clear();
      answer(current); setNotice(loginSaveNotice(result, lang));
    } catch (reason) {
      // Refused before any window opened (another keychain window, app not in front): the offer stays for another try.
      setNotice(browserKeychainRefusal(reason, lang) ?? copy.failed);
    } finally { lock.current = false; setBusy(false); }
  };
  return <div className="browser-hub-note browser-login-save-offer" role="status" data-testid="browser-login-save-offer">
    {offer && <>
      <p>{copy.question(offer.origin, profileName)}</p>
      <p className="browser-hub-section-lead">{copy.why}</p>
      <div className="browser-hub-row">
        <button type="button" className="wb-control-btn" disabled={busy} data-testid="browser-login-save-offer-save" onClick={() => void save(offer)}>{copy.save}</button>
        <button type="button" className="wb-control-btn" data-variant="ghost" disabled={busy} data-testid="browser-login-save-offer-later" onClick={() => answer(offer)}>{copy.later}</button>
        <button type="button" className="wb-control-btn" data-variant="ghost" disabled={busy} data-testid="browser-login-save-offer-mute" onClick={() => { setMuted(muteLoginOrigin(offer.origin)); answer(offer); }}>{copy.mute}</button>
      </div>
    </>}
    {notice && <p>{notice} <button type="button" onClick={() => setNotice('')} aria-label={lang === 'ko' ? '알림 닫기' : 'Dismiss'}>×</button></p>}
  </div>;
}
