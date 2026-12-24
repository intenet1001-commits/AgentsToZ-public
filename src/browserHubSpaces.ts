import {isLinkedChromeProfileKey} from './browserProfile';

const HUB = 'agentstoz-browser-hub';
const TOKEN = /^[a-f0-9]{32}$/;
const USER_PROFILE = /^hub-profile-[a-f0-9]{32}$/;
const STORAGE_KEY = 'agentstoz:browser-spaces:v1';
export const BROWSER_HUB_LAYOUT_KEY = 'agentstoz:browser-spaces:v2';
export const BROWSER_SPACE_LIMIT = 64;

export type BrowserHubProfile = {profileKey: string; profileName: string};
export type BrowserHubSpace = BrowserHubProfile & {id: string; name: string};
/** `defaultProfileKey` names the profile that cannot be deleted. It is absent in layouts saved before 2026-12-12; then
 *  `browserHubDefaultProfileKey` derives it (the original 「기본」 profile when it is still there, else the first). */
export type BrowserHubLayout = {profiles: BrowserHubProfile[]; spaces: BrowserHubSpace[]; defaultProfileKey?: string};
export const legacyBrowserSpace: BrowserHubSpace = {id: HUB, profileKey: HUB, profileName: '기본', name: '브라우저'};

/** A profile the person added in the panel (`newBrowserHubProfileKey`): its native data folder has this same name. */
export function isAddedBrowserHubProfileKey(key: string): boolean {
  return USER_PROFILE.test(key);
}

export function isPersonalBrowserProfile(key: string): boolean {
  return key === HUB || USER_PROFILE.test(key) || isLinkedChromeProfileKey(key);
}

export function browserHubSpaceSession(profileKey: string, token: string): string | null {
  if (!isPersonalBrowserProfile(profileKey) || !TOKEN.test(token)) return null;
  return `${HUB}--${profileKey}--${token}`;
}

/** A scoped session carries exactly one profile; names and URLs do not enter native identifiers. */
export function profileForBrowserHubSpace(sessionId: string): string | null {
  const parts = sessionId.split('--');
  if (parts.length !== 3 || parts[0] !== HUB) return null;
  return browserHubSpaceSession(parts[1]!, parts[2]!) === sessionId ? parts[1]! : null;
}

export function browserHubName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().normalize('NFC');
  return name && name.length <= 60 && !/[\p{Cc}\p{Bidi_Control}]/u.test(name) ? name : null;
}

export function makeBrowserHubSpace(profileKey: string, profileName: string, name: string): BrowserHubSpace | null {
  const id = browserHubSpaceSession(profileKey, crypto.randomUUID().replaceAll('-', ''));
  const validName = browserHubName(name), validProfileName = browserHubName(profileName);
  return id && validName && validProfileName ? {id, profileKey, profileName:validProfileName, name:validName} : null;
}

const defaultLayout = (): BrowserHubLayout => ({
  profiles: [{profileKey: HUB, profileName: legacyBrowserSpace.profileName}],
  spaces: [legacyBrowserSpace],
});

function readSpaces(raw: unknown, profiles: Map<string, BrowserHubProfile>, legacy: boolean): BrowserHubSpace[] {
  const spaces = new Map(legacy ? [[HUB, legacyBrowserSpace]] : []);
  if (!Array.isArray(raw)) return [...spaces.values()];
  for (const entry of raw.slice(0, BROWSER_SPACE_LIMIT - Number(legacy))) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.profileKey !== 'string' || spaces.has(entry.id)) continue;
    const boundProfile = entry.id === HUB ? HUB : profileForBrowserHubSpace(entry.id);
    if (!boundProfile || boundProfile !== entry.profileKey) continue;
    const name = browserHubName(entry.name);
    const profileName = legacy ? browserHubName(entry.profileName) : profiles.get(boundProfile)?.profileName;
    if (!name || !profileName) continue;
    const profile = {profileKey: boundProfile, profileName};
    if (legacy) profiles.set(boundProfile, profile);
    spaces.set(entry.id, {id: entry.id, ...profile, name});
  }
  return [...spaces.values()];
}

/** The v2 shape (`{profiles, spaces, defaultProfileKey?}`) as the panel and the profile-list file both store it. Null when it is
 *  not that shape or keeps no Space: the caller decides what that means (the panel falls back to the default layout; the
 *  app-data file is reported unreadable and left as it is). */
export function normalizeBrowserHubLayout(raw: unknown): BrowserHubLayout | null {
  const value = raw as {profiles?: unknown; spaces?: unknown; defaultProfileKey?: unknown} | null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.profiles)) return null;
  const profiles = new Map<string, BrowserHubProfile>();
  for (const entry of value.profiles.slice(0, BROWSER_SPACE_LIMIT)) {
    if (typeof entry?.profileKey !== 'string' || !isPersonalBrowserProfile(entry.profileKey) || profiles.has(entry.profileKey)) continue;
    const profileName = browserHubName(entry.profileName);
    if (profileName) profiles.set(entry.profileKey, {profileKey: entry.profileKey, profileName});
  }
  const spaces = readSpaces(value.spaces, profiles, false);
  if (!spaces.length) return null;
  const visibleProfiles = new Set(spaces.map(space => space.profileKey));
  // The default profile stays even when it has no Space left (two windows closed its last two at once): dropping it here made
  // every later save name another default, which the profile-list file refuses (2026-12-12 review). The panel's next save
  // opens a Space for it again (keepBrowserHubDefaultProfile).
  const defaultKey = typeof value.defaultProfileKey === 'string' && profiles.has(value.defaultProfileKey) ? value.defaultProfileKey : null;
  if (defaultKey) visibleProfiles.add(defaultKey);
  const layout: BrowserHubLayout = {profiles: [...profiles.values()].filter(profile => visibleProfiles.has(profile.profileKey)), spaces};
  if (defaultKey) layout.defaultProfileKey = defaultKey;
  return layout;
}

/**
 * A layout that still has `defaultProfileKey` (2026-12-12 review): two windows closing the default profile's last two Spaces at
 * once could leave it with none, and a profile without a Space leaves the list (normalizeBrowserHubLayout), after which every
 * save was refused (`default-profile-required`). When the default profile has no Space left, one fresh Space is opened for it
 * (the original 「기본」 profile gets its original Space back). Null when that cannot be done (no name for the profile, or no room).
 */
export function keepBrowserHubDefaultProfile(layout: BrowserHubLayout, defaultProfileKey: string, profileName: string, spaceLabel: string): BrowserHubLayout | null {
  if (layout.spaces.some(space => space.profileKey === defaultProfileKey)) {
    return layout.profiles.some(profile => profile.profileKey === defaultProfileKey) ? layout : null;
  }
  if (layout.spaces.length >= BROWSER_SPACE_LIMIT) return null;
  const name = layout.profiles.find(profile => profile.profileKey === defaultProfileKey)?.profileName ?? browserHubName(profileName);
  if (!name) return null;
  const space = defaultProfileKey === HUB && !layout.spaces.some(entry => entry.id === HUB)
    ? {...legacyBrowserSpace, profileName: name}
    : makeBrowserHubSpace(defaultProfileKey, name, nextBrowserHubSpaceName(layout.spaces, defaultProfileKey, spaceLabel));
  if (!space) return null;
  const profiles = layout.profiles.some(profile => profile.profileKey === defaultProfileKey)
    ? layout.profiles : [{profileKey: defaultProfileKey, profileName: name}, ...layout.profiles];
  return {...layout, defaultProfileKey, profiles, spaces: [space, ...layout.spaces]};
}

/** The profile that cannot be deleted: the saved one, else the original 「기본」 profile, else the first. */
export function browserHubDefaultProfileKey(layout: Pick<BrowserHubLayout, 'profiles' | 'defaultProfileKey'>): string {
  const keys = layout.profiles.map(profile => profile.profileKey);
  if (layout.defaultProfileKey && keys.includes(layout.defaultProfileKey)) return layout.defaultProfileKey;
  return keys.includes(HUB) ? HUB : keys[0] ?? HUB;
}

/** What is written, in the panel's cache and in the app-data file: names of Spaces, never their profile names twice. */
export function browserHubLayoutRecord(layout: BrowserHubLayout) {
  return {
    ...(layout.defaultProfileKey ? {defaultProfileKey: layout.defaultProfileKey} : {}),
    profiles: layout.profiles.map(({profileKey, profileName}) => ({profileKey, profileName})),
    spaces: layout.spaces.map(({id, profileKey, name}) => ({id, profileKey, name})),
  };
}

export function readBrowserHubLayout(storage: Pick<Storage, 'getItem'>): BrowserHubLayout {
  try {
    const saved = storage.getItem(BROWSER_HUB_LAYOUT_KEY);
    if (saved === null) {
      const profiles = new Map([[HUB, defaultLayout().profiles[0]!]]);
      const spaces = readSpaces(JSON.parse(storage.getItem(STORAGE_KEY) ?? '[]'), profiles, true);
      return {profiles: [...profiles.values()], spaces};
    }
    return normalizeBrowserHubLayout(JSON.parse(saved)) ?? defaultLayout();
  } catch {
    return defaultLayout();
  }
}

export function writeBrowserHubLayout(storage: Pick<Storage, 'setItem'>, layout: BrowserHubLayout) {
  storage.setItem(BROWSER_HUB_LAYOUT_KEY, JSON.stringify(browserHubLayoutRecord(layout)));
}

export function newBrowserHubProfileKey() {
  return `hub-profile-${crypto.randomUUID().replaceAll('-', '')}`;
}

const LAST_SPACE_KEY = 'agentstoz:browser-active-space';
const profileSpaceKey = (profileKey: string) => `${LAST_SPACE_KEY}:${profileKey}`;
const profileForSelection = (id: string) => id === HUB ? HUB : profileForBrowserHubSpace(id);

export function readBrowserHubActiveSession(storage: Pick<Storage, 'getItem'>): string {
  try {
    const {spaces} = readBrowserHubLayout(storage);
    const id = storage.getItem(LAST_SPACE_KEY);
    return spaces.find(space => space.id === id)?.id ?? spaces[0]?.id ?? HUB;
  } catch {
    return legacyBrowserSpace.id;
  }
}

/** The next free 「<label> n」 across every profile, so two Spaces never share a name in 「모든 스페이스」 (2026-11-27 persona review:
 *  two 「스페이스 1」 cards could not be told apart). `profileKey` is kept for callers; numbering no longer depends on it. */
export function nextBrowserHubSpaceName(spaces: readonly BrowserHubSpace[], _profileKey: string, label: string): string {
  const names = new Set(spaces.map(space => space.name));
  let number = 1;
  while (names.has(`${label} ${number}`)) number++;
  return `${label} ${number}`;
}

/** The name a person sees. The first Space was saved as 「브라우저」 — the same word as the panel and the product — so it reads
 *  as 「기본 스페이스」. Only the display changes: the stored name (and what device merge compares) stays as it was. */
export function browserHubSpaceLabel(space: Pick<BrowserHubSpace, 'id' | 'name'>, lang: 'ko' | 'en' = 'ko'): string {
  if (space.id === HUB && space.name === legacyBrowserSpace.name) return lang === 'ko' ? '기본 스페이스' : 'Default Space';
  return space.name;
}

export function browserHubSpaceForProfile(storage: Pick<Storage, 'getItem'>, spaces: readonly BrowserHubSpace[], profileKey: string): BrowserHubSpace | undefined {
  const inProfile = spaces.filter(space => space.profileKey === profileKey);
  if (!inProfile.length) return undefined;
  try {
    const saved = storage.getItem(profileSpaceKey(profileKey));
    const active = storage.getItem(LAST_SPACE_KEY);
    return inProfile.find(space => space.id === saved) ?? inProfile.find(space => space.id === active) ?? inProfile[0];
  } catch {
    return inProfile[0];
  }
}

export function rememberBrowserHubActiveSession(storage: Pick<Storage, 'getItem' | 'setItem'>, id: string) {
  const profile = profileForSelection(id);
  if (!profile) return;
  const previous = storage.getItem(LAST_SPACE_KEY);
  storage.setItem(LAST_SPACE_KEY, id);
  storage.setItem(profileSpaceKey(profile), id);
  // Keep the global selection saved by older releases when leaving its profile for the first time.
  const previousProfile = previous && profileForSelection(previous);
  if (previous && previousProfile && previousProfile !== profile && !storage.getItem(profileSpaceKey(previousProfile))) {
    storage.setItem(profileSpaceKey(previousProfile), previous);
  }
}

/** A phone receives only the HTTPS address, with Mac-local sign-in parameters removed. */
export function mobileBrowserContinuationURL(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || url.hostname === 'localhost') return null;
    url.search = '';
    url.hash = '';
    return new TextEncoder().encode(url.href).length <= 512 ? url.href : null;
  } catch {
    return null;
  }
}
