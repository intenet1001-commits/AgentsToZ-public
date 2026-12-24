import {isLinkedChromeProfileKey} from './browserProfile';
import {
  BROWSER_HUB_LAYOUT_KEY,
  BROWSER_SPACE_LIMIT,
  browserHubName,
  isPersonalBrowserProfile,
  legacyBrowserSpace,
  profileForBrowserHubSpace,
  readBrowserHubLayout,
  writeBrowserHubLayout,
  type BrowserHubLayout,
} from './browserHubSpaces';
import {markBrowserHubPending} from './browserHubProfileSync';

type DeviceProfile = {profileKey: string; profileName: string};
type DeviceSpace = {id: string; profileKey: string; name: string};

export type BrowserDeviceLayout = {
  version: 1;
  profiles: DeviceProfile[];
  spaces: DeviceSpace[];
};

export type BrowserDeviceConflict = {
  kind: 'profile' | 'space';
  id: string;
  names: readonly [string, string];
};

type BrowserDeviceMergePlan = {
  profiles: Map<string, string[]>;
  spaces: Map<string, {profileKey: string; names: string[]}>;
  conflicts: BrowserDeviceConflict[];
};

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>;
export type BrowserDeviceLayoutSnapshot = {
  layout: BrowserHubLayout;
  revision: ReadonlyMap<string, string | null>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function portableProfile(key: string): boolean {
  return isPersonalBrowserProfile(key) && !isLinkedChromeProfileKey(key);
}

function boundProfile(id: string): string | null {
  return id === legacyBrowserSpace.id ? legacyBrowserSpace.profileKey : profileForBrowserHubSpace(id);
}

/** Project only browser layout metadata. Chrome links identify a local browser account and stay local. */
export function browserDeviceLayout(layout: BrowserHubLayout): BrowserDeviceLayout {
  const spaces = layout.spaces
    .filter(space => portableProfile(space.profileKey))
    .map(({id, profileKey, name}) => ({id, profileKey, name}));
  const used = new Set(spaces.map(space => space.profileKey));
  const profiles = layout.profiles
    .filter(profile => used.has(profile.profileKey))
    .map(({profileKey, profileName}) => ({profileKey, profileName}));
  return {version: 1, profiles, spaces};
}

export function parseBrowserDeviceLayout(value: unknown): BrowserDeviceLayout {
  const raw = record(value);
  if (!raw || raw.version !== 1 || !Array.isArray(raw.profiles) || !Array.isArray(raw.spaces) ||
      raw.profiles.length > BROWSER_SPACE_LIMIT || raw.spaces.length > BROWSER_SPACE_LIMIT) {
    throw Error('Invalid browser device layout');
  }

  const profiles = new Map<string, DeviceProfile>();
  for (const entry of raw.profiles) {
    const row = record(entry), key = row?.profileKey;
    const name = browserHubName(row?.profileName);
    if (typeof key !== 'string' || !portableProfile(key) || profiles.has(key) || !name) {
      throw Error('Invalid browser device profile');
    }
    profiles.set(key, {profileKey: key, profileName: name});
  }

  const spaces = new Map<string, DeviceSpace>();
  const usedProfiles = new Set<string>();
  for (const entry of raw.spaces) {
    const row = record(entry), id = row?.id, key = row?.profileKey;
    const name = browserHubName(row?.name);
    if (typeof id !== 'string' || typeof key !== 'string' || !profiles.has(key) ||
        spaces.has(id) || boundProfile(id) !== key || !name) {
      throw Error('Invalid browser device Space');
    }
    usedProfiles.add(key);
    spaces.set(id, {id, profileKey: key, name});
  }
  if (usedProfiles.size !== profiles.size) throw Error('Browser device profile has no Space');

  return {version: 1, profiles: [...profiles.values()], spaces: [...spaces.values()]};
}

function distinctNames(first: string, second: string | undefined): string[] {
  return second === undefined || first === second ? [first] : [first, second].sort();
}

/** Missing entries are never deletions. A duplicate stable ID with two names requires an explicit choice. */
export function prepareBrowserDeviceMerge(
  first: unknown,
  second: unknown,
  localOnlySpaces = 0,
): BrowserDeviceMergePlan {
  const local = parseBrowserDeviceLayout(first), peer = parseBrowserDeviceLayout(second);
  const profiles = new Map(local.profiles.map(profile => [profile.profileKey, [profile.profileName]]));
  const spaces = new Map(local.spaces.map(space => [space.id, {profileKey: space.profileKey, names: [space.name]}]));
  const conflicts: BrowserDeviceConflict[] = [];

  for (const {profileKey, profileName} of peer.profiles) {
    const names = distinctNames(profileName, profiles.get(profileKey)?.[0]);
    profiles.set(profileKey, names);
    if (names.length === 2) conflicts.push({kind: 'profile', id: profileKey, names: [names[0]!, names[1]!]});
  }
  for (const {id, profileKey, name} of peer.spaces) {
    const names = distinctNames(name, spaces.get(id)?.names[0]);
    spaces.set(id, {profileKey, names});
    if (names.length === 2) conflicts.push({kind: 'space', id, names: [names[0]!, names[1]!]});
  }
  if (spaces.size + localOnlySpaces > BROWSER_SPACE_LIMIT) throw Error('Merged browser layout exceeds the Space limit');

  conflicts.sort((a, b) => {
    const left = browserDeviceConflictKey(a), right = browserDeviceConflictKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {profiles, spaces, conflicts};
}

export function browserDeviceConflictKey(conflict: Pick<BrowserDeviceConflict, 'kind' | 'id'>): string {
  return `${conflict.kind}:${conflict.id}`;
}

function chooseName(names: readonly string[], choice: string | undefined): string {
  if (names.length === 1 && choice === undefined) return names[0]!;
  if (names.length === 2 && choice !== undefined && names.includes(choice)) return choice;
  throw Error('Browser device merge needs a valid choice for each conflicting name');
}

export function resolveBrowserDeviceMerge(
  plan: BrowserDeviceMergePlan,
  choices: ReadonlyMap<string, string> = new Map(),
): BrowserDeviceLayout {
  const known = new Set(plan.conflicts.map(browserDeviceConflictKey));
  if (choices.size !== known.size || [...choices.keys()].some(key => !known.has(key))) {
    throw Error('Browser device merge has unresolved or unexpected choices');
  }
  const profiles = [...plan.profiles.keys()].sort().map(profileKey => ({
    profileKey,
    profileName: chooseName(plan.profiles.get(profileKey)!, choices.get(`profile:${profileKey}`)),
  }));
  const spaces = [...plan.spaces.keys()].sort().map(id => {
    const {profileKey, names} = plan.spaces.get(id)!;
    return {id, profileKey, name: chooseName(names, choices.get(`space:${id}`))};
  });
  return {version: 1, profiles, spaces};
}

/** Preserve the exact local revision because the normal UI reader can fall back after an invalid read. */
export function captureBrowserDeviceLayout(storage: Pick<Storage, 'getItem'>): BrowserDeviceLayoutSnapshot {
  const revision = new Map<string, string | null>();
  let failed = false;
  const layout = readBrowserHubLayout({getItem: key => {
    try {
      const value = storage.getItem(key);
      revision.set(key, value);
      return value;
    } catch (error) {
      failed = true;
      throw error;
    }
  }});
  if (failed) throw Error('Could not read the local browser layout');
  const saved = revision.get(BROWSER_HUB_LAYOUT_KEY);
  if (saved !== null && saved !== undefined) {
    const raw = record(JSON.parse(saved));
    if (!raw || !Array.isArray(raw.spaces) || !Array.isArray(raw.profiles) ||
        raw.spaces.length !== layout.spaces.length || raw.profiles.length !== layout.profiles.length) {
      throw Error('The local browser layout contains entries that could not be read');
    }
  } else {
    // The legacy shape stored just an array of Spaces and could omit the default Space.
    for (const [key, raw] of revision) {
      if (key === BROWSER_HUB_LAYOUT_KEY || raw === null) continue;
      const rows: unknown = JSON.parse(raw);
      const count = layout.spaces.length - Number(!Array.isArray(rows) ||
        !rows.some(row => record(row)?.id === legacyBrowserSpace.id));
      if (!Array.isArray(rows) || rows.length !== count) {
        throw Error('The legacy browser layout contains entries that could not be read');
      }
    }
  }
  return {layout, revision};
}

/** Apply only an additive result against the previewed layout. Preserve local profiles and tab identities. */
export function applyBrowserDeviceLayout(
  storage: LayoutStorage,
  preview: BrowserDeviceLayoutSnapshot,
  merged: BrowserDeviceLayout,
): BrowserHubLayout {
  for (const [key, value] of preview.revision) {
    if (storage.getItem(key) !== value) throw Error('Browser layout changed after review');
  }
  const current = preview.layout;

  const incoming = parseBrowserDeviceLayout(merged);
  const profiles = new Map(current.profiles.map(profile => [profile.profileKey, profile]));
  const spaces = new Map(current.spaces.map(space => [space.id, space]));
  const receivedIds = new Set(incoming.spaces.map(space => space.id));
  if (current.spaces.some(space => portableProfile(space.profileKey) && !receivedIds.has(space.id))) {
    throw Error('Browser device merge omitted a local Space');
  }
  for (const profile of incoming.profiles) profiles.set(profile.profileKey, profile);
  for (const {id, profileKey, name} of incoming.spaces) {
    spaces.set(id, {id, profileKey, name, profileName: profiles.get(profileKey)!.profileName});
  }
  if (spaces.size > BROWSER_SPACE_LIMIT) throw Error('Merged browser layout exceeds the local Space limit');

  // The undeletable default profile stays the one this device had (browserHubSpaces.ts).
  const result: BrowserHubLayout = {
    ...(current.defaultProfileKey ? {defaultProfileKey: current.defaultProfileKey} : {}),
    profiles: [...profiles.values()], spaces: [...spaces.values()],
  };
  if (JSON.stringify(current) !== JSON.stringify(result)) {
    writeBrowserHubLayout(storage, result);
    // The profile-list file is the source (src/browserHubProfileSync.ts): marked pending, the next read writes this merge to the
    // file instead of adopting the file over it. A caller with the panel's request pushes it at once (BrowserDeviceTransferSession).
    markBrowserHubPending(storage);
  }
  return result;
}
