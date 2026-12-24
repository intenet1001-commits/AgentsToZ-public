import {closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {writePrivateFileAtomically} from './remoteControlHostVault';
import {
  BROWSER_SPACE_LIMIT,
  browserHubDefaultProfileKey,
  browserHubLayoutRecord,
  legacyBrowserSpace,
  isAddedBrowserHubProfileKey,
  isPersonalBrowserProfile,
  normalizeBrowserHubLayout,
  type BrowserHubLayout,
} from './browserHubSpaces';

/**
 * The AgentsToZ Browser's profile and Space list, owned by the local API (2026-12-12). It used to live only in the WebView's
 * localStorage, so clearing that storage lost the list while each profile's native data folder
 * (`<app-data>/workroom-browser/hub-profile-<32hex>`, native/workroom-browser) stayed behind with nothing pointing at it.
 * localStorage is now a cache of this file.
 *
 * - A missing file is created only by a write that says so (`baseRevision: null`): the panel's one-time migration.
 * - Every other write names the revision it was made from; a different revision is a conflict and nothing is written.
 *   So a WebView whose storage was cleared (and shows the defaults) can never write those defaults over the list.
 * - A file that cannot be read or parsed is reported `unreadable` and never replaced.
 * - The default profile cannot leave the list.
 */
export const BROWSER_HUB_PROFILES_FILE = 'browser-hub-profiles.json';
const MAX_FILE_BYTES = 256 * 1024;
/** The native browser's data root, as src-tauri/src/workroom_browser.rs names it. */
export const WORKROOM_BROWSER_DATA_DIR = 'workroom-browser';

export type BrowserHubOrphan = {profileKey: string; modifiedAt: number | null};
export type BrowserHubProfilesRead =
  | {state: 'missing'}
  | {state: 'unreadable'}
  | {state: 'ok'; revision: number; layout: BrowserHubLayout; orphans: BrowserHubOrphan[]; orphansTruncated?: true};
export type BrowserHubProfilesWrite =
  | {state: 'saved'; revision: number; layout: BrowserHubLayout; orphans: BrowserHubOrphan[]; orphansTruncated?: true}
  | {state: 'conflict'; current: BrowserHubProfilesRead}
  | {state: 'unreadable'}
  | {state: 'rejected'; reason: 'invalid-layout' | 'default-profile-required'};

type StoredFile = {version: 1; revision: number} & ReturnType<typeof browserHubLayoutRecord>;

/** `removed`: the folder was there and is gone. `missing`: there was no folder (nothing to do). `refused`: nothing was touched
 *  (the default profile, a profile still in the list, an unreadable list, a link or file in its place). `unknown`: removal
 *  started and the folder may be partly gone — the person checks 「이 Mac에 남은 프로필 데이터」; it is never retried by itself. */
export type BrowserHubProfileDataRemoval =
  | {state: 'removed' | 'missing' | 'unknown'}
  | {state: 'refused'; reason: 'default-profile' | 'still-listed' | 'unreadable' | 'not-a-folder' | 'invalid-key'};

export type BrowserHubProfileStore = {
  read(): BrowserHubProfilesRead;
  write(layout: unknown, baseRevision: number | null): BrowserHubProfilesWrite;
  /** Deletes a deleted profile's native data folder, only on the person's opt-in (2026-12-12). */
  removeProfileData(profileKey: string): BrowserHubProfileDataRemoval;
};

function readFileText(path: string): string | null | 'unreadable' {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : 'unreadable';
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return 'unreadable';
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return bytes.subarray(0, offset).toString('utf8');
  } catch {
    return 'unreadable';
  } finally {
    closeSync(descriptor);
  }
}

/** hub-profile-* folders that no profile in `layout` names, the most recently changed first, at most 64 (`truncated` says more
 *  were found). Read-only: nothing is opened inside them or removed. Sorted before the cap, so the cap drops the oldest. */
export function scanBrowserHubOrphanFolders(appDataDir: string, layout: Pick<BrowserHubLayout, 'profiles'>): {orphans: BrowserHubOrphan[]; truncated: boolean} {
  const root = join(appDataDir, WORKROOM_BROWSER_DATA_DIR);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return {orphans: [], truncated: false};
  }
  const known = new Set(layout.profiles.map(profile => profile.profileKey));
  const found: BrowserHubOrphan[] = [];
  let candidates = 0;
  for (const name of names) {
    if (!isAddedBrowserHubProfileKey(name) || known.has(name)) continue;
    // Bounded work: a folder holding thousands of these is reported cut rather than read whole.
    if (++candidates > ORPHAN_SCAN_LIMIT) return finishOrphans(found, true);
    try {
      const stat = lstatSync(join(root, name));
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      found.push({profileKey: name, modifiedAt: Number.isFinite(stat.mtimeMs) ? Math.floor(stat.mtimeMs) : null});
    } catch {
      continue;
    }
  }
  return finishOrphans(found, false);
}
const ORPHAN_SCAN_LIMIT = 4096;
function finishOrphans(found: BrowserHubOrphan[], cut: boolean) {
  found.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || a.profileKey.localeCompare(b.profileKey));
  return {orphans: found.slice(0, BROWSER_SPACE_LIMIT), truncated: cut || found.length > BROWSER_SPACE_LIMIT};
}

/** The folders alone (see scanBrowserHubOrphanFolders). */
export function scanBrowserHubOrphans(appDataDir: string, layout: Pick<BrowserHubLayout, 'profiles'>): BrowserHubOrphan[] {
  return scanBrowserHubOrphanFolders(appDataDir, layout).orphans;
}

const orphanResult = (appDataDir: string, layout: BrowserHubLayout) => {
  const {orphans, truncated} = scanBrowserHubOrphanFolders(appDataDir, layout);
  return {orphans, ...(truncated ? {orphansTruncated: true as const} : {})};
};

export function createBrowserHubProfileStore(appDataDir: string): BrowserHubProfileStore {
  const path = join(appDataDir, BROWSER_HUB_PROFILES_FILE);
  const read = (): BrowserHubProfilesRead => {
    const text = readFileText(path);
    if (text === null) return {state: 'missing'};
    if (text === 'unreadable') return {state: 'unreadable'};
    let raw: Partial<StoredFile> | null;
    try {
      raw = JSON.parse(text);
    } catch {
      return {state: 'unreadable'};
    }
    if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Number.isSafeInteger(raw.revision) || raw.revision! < 1) {
      return {state: 'unreadable'};
    }
    const layout = normalizeBrowserHubLayout(raw);
    // Every saved entry must still read: a list that would come back shorter is not used (or written over) at all.
    if (!layout || !Array.isArray(raw.profiles) || !Array.isArray(raw.spaces)
      || raw.profiles.length !== layout.profiles.length || raw.spaces.length !== layout.spaces.length) return {state: 'unreadable'};
    layout.defaultProfileKey = browserHubDefaultProfileKey(layout);
    return {state: 'ok', revision: raw.revision!, layout, ...orphanResult(appDataDir, layout)};
  };
  return {
    read,
    write(value, baseRevision) {
      const current = read();
      if (current.state === 'unreadable') return {state: 'unreadable'};
      if (baseRevision === null ? current.state !== 'missing' : current.state !== 'ok' || current.revision !== baseRevision) {
        return {state: 'conflict', current};
      }
      const layout = normalizeBrowserHubLayout(value);
      if (!layout) return {state: 'rejected', reason: 'invalid-layout'};
      if (current.state === 'ok') {
        // The default profile stays the one the file already names; it cannot be removed.
        const fixed = current.layout.defaultProfileKey!;
        if (!layout.profiles.some(profile => profile.profileKey === fixed)) return {state: 'rejected', reason: 'default-profile-required'};
        layout.defaultProfileKey = fixed;
      } else {
        layout.defaultProfileKey = browserHubDefaultProfileKey(layout);
      }
      const revision = current.state === 'ok' ? current.revision + 1 : 1;
      const stored: StoredFile = {version: 1, revision, ...browserHubLayoutRecord(layout)};
      writePrivateFileAtomically(appDataDir, path, `${JSON.stringify(stored, null, 2)}\n`);
      return {state: 'saved', revision, layout, ...orphanResult(appDataDir, layout)};
    },
    removeProfileData(profileKey) {
      // The original default profile is never a candidate, whatever the file says.
      if (typeof profileKey !== 'string' || !isPersonalBrowserProfile(profileKey) || profileKey === legacyBrowserSpace.profileKey) {
        return {state: 'refused', reason: 'invalid-key'};
      }
      const current = read();
      // Without a readable list there is no telling which profile is the default or still in use.
      if (current.state !== 'ok') return {state: 'refused', reason: 'unreadable'};
      if (profileKey === current.layout.defaultProfileKey) return {state: 'refused', reason: 'default-profile'};
      if (current.layout.profiles.some(profile => profile.profileKey === profileKey)) return {state: 'refused', reason: 'still-listed'};
      const folder = join(appDataDir, WORKROOM_BROWSER_DATA_DIR, profileKey);
      try {
        const stat = lstatSync(folder);
        if (!stat.isDirectory() || stat.isSymbolicLink()) return {state: 'refused', reason: 'not-a-folder'};
      } catch (error) {
        return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? {state: 'missing'} : {state: 'unknown'};
      }
      try {
        rmSync(folder, {recursive: true, force: false, maxRetries: 2});
      } catch {
        return {state: 'unknown'};
      }
      try {
        lstatSync(folder);
        return {state: 'unknown'};
      } catch (error) {
        return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? {state: 'removed'} : {state: 'unknown'};
      }
    },
  };
}
