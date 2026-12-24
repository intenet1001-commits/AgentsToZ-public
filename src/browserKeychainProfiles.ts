import {isPersonalBrowserProfile, type BrowserHubProfile} from './browserHubSpaces';
import {isLinkedChromeProfileKey} from './browserProfile';

/**
 * Each AgentsToZ Browser profile has its keychain (owner decision 2026-12-12). The Mac keychain still holds one item per site
 * (service `…browser-login.v1`, src-tauri/native/browser-keychain/BrowserKeychain.m); each item names the profiles that may use
 * it (`browserProfiles`: profile keys, or `*` for every profile). Nothing was migrated: this module only reads that list the way
 * the screen shows it, and decides what a save from a profile asks for.
 *
 * - The list reaches the page only after device-owner authentication (`browser_keychain` operation `list`), and holds
 *   addresses and profile keys only — never a username or a password. It is kept in this window's memory, never stored.
 * - A login naming no known profile (saved before profiles, never linked, or its profiles were deleted) is
 *   「연결된 프로필 없음」: kept for the person to delete or link again, never deleted silently.
 */
export const SHARED_PROFILE_SCOPE = '*';

export type KeychainLogin = {origin: string; profiles: string[] | null; unreadable?: true};
export type KeychainLoginList = {logins: KeychainLogin[]; more: boolean};
export type KeychainGroup =
  | {kind: 'profile'; profileKey: string; profileName: string; current: boolean; logins: KeychainLogin[]}
  | {kind: 'shared'; logins: KeychainLogin[]}
  | {kind: 'unlinked'; logins: KeychainLogin[]}
  | {kind: 'unreadable'; logins: KeychainLogin[]};

function httpsOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

/** The `list` answer as the screen uses it. Null for anything that is not that shape (nothing partial is shown). */
export function parseKeychainLoginList(raw: unknown): KeychainLoginList | null {
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  const answer = value as {state?: unknown; logins?: unknown; more?: unknown} | null;
  if (!answer || typeof answer !== 'object' || answer.state !== 'listed' || !Array.isArray(answer.logins)) return null;
  const logins: KeychainLogin[] = [];
  for (const entry of answer.logins.slice(0, 200)) {
    const row = entry as {origin?: unknown; profiles?: unknown; unreadable?: unknown} | null;
    if (!row || !httpsOrigin(row.origin)) return null;
    if (row.unreadable === true) { logins.push({origin: row.origin, profiles: null, unreadable: true}); continue; }
    if (row.profiles === null) { logins.push({origin: row.origin, profiles: null}); continue; }
    if (!Array.isArray(row.profiles) || row.profiles.some(key => typeof key !== 'string')) return null;
    logins.push({origin: row.origin, profiles: [...new Set(row.profiles as string[])]});
  }
  return {logins, more: answer.more === true};
}

const isShared = (login: KeychainLogin) => !!login.profiles?.includes(SHARED_PROFILE_SCOPE);

/**
 * Logins grouped by profile, in the order the screen shows them: the current profile first (shown even when empty), then
 * 「모든 프로필 공용」 (`*`), then the other profiles that have logins, then 「연결된 프로필 없음」 and logins that could not be read.
 * A login naming several profiles appears under each. With `filter` (opened from a profile's own page) only that profile and
 * the shared logins it can also use are shown.
 *
 * A Chrome-linked profile (`chrome-linked-N`) is a profile even when it is not open as a Space (2026-12-12 review): the ones
 * this Mac's Chrome lists come in `options.linked` with Chrome's own name, and any other `chrome-linked-*` key a login names
 * gets its own group named by `options.chromeName`. Only keys that name no profile at all are 「연결된 프로필 없음」.
 */
export function groupKeychainLogins(list: readonly KeychainLogin[], profiles: readonly BrowserHubProfile[], currentProfileKey: string | null, filter?: string | null,
  options: {linked?: readonly BrowserHubProfile[]; chromeName?: (profileKey: string) => string} = {}): KeychainGroup[] {
  const readable = list.filter(login => !login.unreadable);
  const ordered: BrowserHubProfile[] = [...profiles];
  const known = new Map(profiles.map(profile => [profile.profileKey, profile.profileName]));
  const addKnown = (profile: BrowserHubProfile) => {
    if (known.has(profile.profileKey)) return;
    known.set(profile.profileKey, profile.profileName);
    ordered.push(profile);
  };
  for (const profile of options.linked ?? []) if (isLinkedChromeProfileKey(profile.profileKey)) addKnown(profile);
  for (const login of readable) for (const key of login.profiles ?? []) {
    if (isLinkedChromeProfileKey(key)) addKnown({profileKey: key, profileName: options.chromeName?.(key) ?? key});
  }
  const first = filter && known.has(filter) ? filter : currentProfileKey && known.has(currentProfileKey) ? currentProfileKey : null;
  const byProfile = (key: string) => readable.filter(login => !isShared(login) && !!login.profiles?.includes(key));
  const groups: KeychainGroup[] = [];
  if (first) groups.push({kind: 'profile', profileKey: first, profileName: known.get(first)!, current: first === currentProfileKey, logins: byProfile(first)});
  const shared = readable.filter(isShared);
  if (shared.length || filter) groups.push({kind: 'shared', logins: shared});
  if (filter) return groups;
  for (const profile of ordered) {
    if (profile.profileKey === first) continue;
    const logins = byProfile(profile.profileKey);
    if (logins.length) groups.push({kind: 'profile', profileKey: profile.profileKey, profileName: profile.profileName, current: false, logins});
  }
  const unlinked = readable.filter(login => !isShared(login) && !(login.profiles ?? []).some(key => known.has(key)));
  if (unlinked.length) groups.push({kind: 'unlinked', logins: unlinked});
  const unreadable = list.filter(login => login.unreadable);
  if (unreadable.length) groups.push({kind: 'unreadable', logins: unreadable});
  return groups;
}

/** What a profile's own page says: its own logins and the shared ones it can also use. */
export function keychainProfileCount(list: readonly KeychainLogin[], profileKey: string): {own: number; shared: number} {
  const readable = list.filter(login => !login.unreadable);
  return {
    own: readable.filter(login => !isShared(login) && !!login.profiles?.includes(profileKey)).length,
    shared: readable.filter(isShared).length,
  };
}

/** The scope a save from the screen asks for: the profile it is saved from, or every profile only when the person chose it.
 *  Null when there is no profile to save to (the screen then asks the person to pick one). */
export function keychainSaveScope(profileKey: string | null | undefined, shareAll: boolean): string[] | null {
  if (shareAll) return [SHARED_PROFILE_SCOPE];
  return profileKey && isPersonalBrowserProfile(profileKey) ? [profileKey] : null;
}

/** What the native save keeps (BrowserKeychain.m `SavedLoginProfiles`, mirrored for tests and the screen's wording): a new
 *  login takes the requested scope; an existing one keeps its profiles and gains the requested one; `*` only when chosen. */
export function keychainProfilesAfterSave(previous: readonly string[] | null, requested: readonly string[] | null): string[] | null {
  if (!requested?.length) return previous ? [...previous] : null;
  if (requested.includes(SHARED_PROFILE_SCOPE) || previous?.includes(SHARED_PROFILE_SCOPE)) return [SHARED_PROFILE_SCOPE];
  return [...new Set([...(previous ?? []), ...requested])];
}

/** What native `unlink` does to one login's list (BrowserKeychain.m): the key leaves; an emptied list stays empty. */
export function keychainProfilesAfterUnlink(previous: readonly string[] | null, profileKey: string): string[] | null {
  if (!previous || !previous.includes(profileKey)) return previous ? [...previous] : null;
  return previous.filter(key => key !== profileKey);
}

export type KeychainUnlinkOutcome =
  | {state: 'confirmed'; updated: number; emptied: number}
  | {state: 'failed'; reason: string}
  | {state: 'unknown'; updated: number; emptied: number};

/** Refusals made before anything was written (Rust window gate, a vault window already open, a malformed request). */
const NAMED_REFUSALS = new Set(['untrusted-window', 'not-focused', 'busy', 'invalid']);

/** The three states of 「unlink」: from the command's answer, or from what it threw. Anything unexpected is `unknown` — the
 *  person checks the keychain list; it is never sent again by itself. */
export function keychainUnlinkOutcome(answer: {value: unknown} | {thrown: unknown}): KeychainUnlinkOutcome {
  if ('thrown' in answer) {
    return typeof answer.thrown === 'string' && NAMED_REFUSALS.has(answer.thrown)
      ? {state: 'failed', reason: answer.thrown}
      : {state: 'unknown', updated: 0, emptied: 0};
  }
  let value = answer.value;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {state: 'unknown', updated: 0, emptied: 0}; }
  }
  const result = value as {state?: unknown; reason?: unknown; updated?: unknown; emptied?: unknown} | null;
  const count = (key: 'updated' | 'emptied') => Number.isSafeInteger(result?.[key]) && (result![key] as number) >= 0 ? result![key] as number : 0;
  if (result?.state === 'failed' && typeof result.reason === 'string') return {state: 'failed', reason: result.reason};
  if (result?.state === 'confirmed' && Number.isSafeInteger(result.updated)) return {state: 'confirmed', updated: count('updated'), emptied: count('emptied')};
  return {state: 'unknown', updated: count('updated'), emptied: count('emptied')};
}

/** `not-released`: the built-in browser could not confirm it let go of the profile (a view still open or closing, the engine
 *  starting, an older app without the step), so nothing was deleted (2026-12-12 review). */
export type ProfileDataFolderOutcome = 'removed' | 'missing' | 'refused' | 'unknown' | 'not-released';
export type ProfileDataRemoval = {folder: ProfileDataFolderOutcome; keychain: KeychainUnlinkOutcome | {state: 'skipped'}};

/**
 * 「이 Mac의 이 프로필 로그인 데이터도 지우기」 after the profile left the list: its native data folder, then its key in the keychain
 * logins' lists (one device-owner authentication). Each part is reported on its own and neither is retried. Never for the
 * default profile. The caller passes the two effects, so tests use a temporary folder and a fake keychain.
 */
export async function removeBrowserProfileData(profileKey: string, defaultProfileKey: string, effects: {
  removeFolder: (profileKey: string) => Promise<ProfileDataFolderOutcome>;
  unlinkKeychain?: (profileKey: string) => Promise<KeychainUnlinkOutcome>;
}): Promise<ProfileDataRemoval> {
  if (profileKey === defaultProfileKey || profileKey === 'agentstoz-browser-hub' || !isPersonalBrowserProfile(profileKey)) {
    return {folder: 'refused', keychain: {state: 'skipped'}};
  }
  let folder: ProfileDataFolderOutcome;
  try { folder = await effects.removeFolder(profileKey); } catch { folder = 'unknown'; }
  if (!effects.unlinkKeychain) return {folder, keychain: {state: 'skipped'}};
  let keychain: KeychainUnlinkOutcome;
  try { keychain = await effects.unlinkKeychain(profileKey); } catch { keychain = {state: 'unknown', updated: 0, emptied: 0}; }
  return {folder, keychain};
}

/** The unlocked list for this window. Memory only (never stored), forgotten after ten minutes and after any keychain change. */
const LIST_LIFETIME_MS = 10 * 60 * 1000;
let unlocked: {list: KeychainLoginList; at: number} | null = null;
const listeners = new Set<() => void>();
export const keychainListCache = {
  get(now = Date.now()): KeychainLoginList | null {
    if (unlocked && now - unlocked.at > LIST_LIFETIME_MS) unlocked = null;
    return unlocked?.list ?? null;
  },
  set(list: KeychainLoginList, now = Date.now()) { unlocked = {list, at: now}; listeners.forEach(listener => listener()); },
  clear() { if (!unlocked) return; unlocked = null; listeners.forEach(listener => listener()); },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};
