import type {BrowserHubOrphan, BrowserHubProfilesRead, BrowserHubProfilesWrite} from './browserHubProfileStore';
import {
  BROWSER_HUB_LAYOUT_KEY,
  BROWSER_SPACE_LIMIT,
  browserHubLayoutRecord,
  legacyBrowserSpace,
  normalizeBrowserHubLayout,
  readBrowserHubLayout,
  writeBrowserHubLayout,
  type BrowserHubLayout,
} from './browserHubSpaces';
import type {WorkroomBrowserRequest, WorkroomBrowserResult} from './workroomBrowserProtocol';
import type {ProfileDataFolderOutcome} from './browserKeychainProfiles';

/**
 * The panel's side of the profile-list file (src/browserHubProfileStore.ts, 2026-12-12). localStorage stays the synchronous
 * cache every reader uses; this module fills it from the file (`hydrate`) and sends each change back (`push`). Until a window
 * has read the file it never writes it, so a cleared WebView (which reads as the defaults) cannot put the defaults over the
 * saved list.
 *
 * A change made while the file could not be read (sidecar not up, an old sidecar, a timeout, an unreadable file) stays in the
 * cache and is marked pending, with the file revision it was made from (2026-12-12 review). The next successful read — in any
 * window, or after a restart — does not simply adopt the file over it:
 * - the file is still at that revision: the pending list is written with that revision (compare-and-set), so nothing in
 *   between can be overwritten;
 * - the file moved on (or has no revision this cache knows): `diverged` — the window keeps showing the person's list and asks
 *   「다시 저장」 or 「파일 내용으로 바꾸기」 (`resolveBrowserHubDivergence`). Nothing is dropped silently.
 * An unreadable file is never written. A write whose answer never came is not sent again: if it did land, the file's list
 * equals the cache and is simply taken; if it did not, the revision still matches and the pending list is written once.
 *
 * Second review (2026-12-12):
 * - every change is marked pending the moment it is pushed, before it waits behind a read or a write already out, so a read
 *   that answers first can never adopt the file over it; and a write's answer replaces the cache only when the cache still
 *   holds what was sent — a change made while it was out stays, pending against the new revision;
 * - a change with no known base (a cleared WebView edited before the file was read) cannot be written over the file: the
 *   person's choice merges it instead (`baseUnknown` — the file's list plus this window's added profiles and Spaces);
 * - `dropped` names the saved profiles that 「다시 저장」 would take out of the list, and a list the file refuses
 *   (`rejected`) is not offered again.
 */
export type BrowserHubFileState = 'loading' | 'ok' | 'unreadable' | 'unavailable' | 'diverged';
export type BrowserHubHydration = {
  state: BrowserHubFileState; orphans: BrowserHubOrphan[]; orphansTruncated?: true; changed?: true; pushed?: true;
  /** `diverged` only: the pending change has no known base, so it is merged, never written over the file. */
  baseUnknown?: true;
  /** `diverged` only: saved profile names 「다시 저장」 would take out of the list (at most 8). */
  dropped?: string[];
  /** `diverged` only: the file refused this window's list; only 「파일 내용으로 바꾸기」 can end it. */
  rejected?: true;
};
export type BrowserHubPush = 'saved' | 'changed' | 'unreadable' | 'rejected' | 'unavailable' | 'skipped';
type Request = (request: WorkroomBrowserRequest) => Promise<WorkroomBrowserResult>;
type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

/** The file revision this cache was last matched with. Shared by every window through localStorage. */
export const BROWSER_HUB_FILE_REVISION_KEY = 'agentstoz:browser-spaces:file-revision';
/** Set while the cache holds a change the file has not taken: `{"base": <revision or null>}`. Shared by every window. */
export const BROWSER_HUB_PENDING_KEY = 'agentstoz:browser-spaces:pending';

type Sync = {hydrated: boolean; tail: Promise<unknown>};
const syncs = new WeakMap<object, Sync>();
function syncFor(storage: object): Sync {
  let sync = syncs.get(storage);
  if (!sync) syncs.set(storage, sync = {hydrated: false, tail: Promise.resolve()});
  return sync;
}

function serial<T>(storage: object, task: () => Promise<T>): Promise<T> {
  const sync = syncFor(storage);
  const run = sync.tail.then(task, task);
  sync.tail = run.catch(() => undefined);
  return run;
}

function cachedRevision(storage: LayoutStorage): number | null {
  const base = Number(storage.getItem(BROWSER_HUB_FILE_REVISION_KEY) ?? NaN);
  return Number.isSafeInteger(base) && base >= 1 ? base : null;
}

/** The pending marker, or null when the cache holds nothing the file lacks. */
export function readBrowserHubPending(storage: Pick<Storage, 'getItem'>): {base: number | null} | null {
  const raw = storage.getItem(BROWSER_HUB_PENDING_KEY);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as {base?: unknown};
    const base = value?.base;
    if (base === null) return {base: null};
    return Number.isSafeInteger(base) && (base as number) >= 1 ? {base: base as number} : {base: null};
  } catch {
    // A damaged marker still says something is pending; with no known base it can only be offered to the person.
    return {base: null};
  }
}

/** Marks the cache as holding a change the file has not taken. The first unsynced change's base is kept. */
export function markBrowserHubPending(storage: LayoutStorage) {
  if (readBrowserHubPending(storage)) return;
  try { storage.setItem(BROWSER_HUB_PENDING_KEY, JSON.stringify({base: cachedRevision(storage)})); } catch { /* The cache itself still has it. */ }
}

function clearPending(storage: LayoutStorage) {
  try {
    if (typeof storage.removeItem === 'function') storage.removeItem(BROWSER_HUB_PENDING_KEY);
    else storage.setItem(BROWSER_HUB_PENDING_KEY, '');
  } catch { /* Next read decides again. */ }
}

const sameLists = (a: BrowserHubLayout, b: BrowserHubLayout) => {
  const record = (layout: BrowserHubLayout) => {
    const {profiles, spaces} = browserHubLayoutRecord(layout);
    return JSON.stringify({profiles, spaces});
  };
  return record(a) === record(b);
};

/** Puts the file's list into the cache. True when the cache changed. */
function adopt(storage: LayoutStorage, layout: BrowserHubLayout, revision: number): boolean {
  const before = storage.getItem(BROWSER_HUB_LAYOUT_KEY);
  const next = JSON.stringify(browserHubLayoutRecord(layout));
  if (before !== next) writeBrowserHubLayout(storage, layout);
  storage.setItem(BROWSER_HUB_FILE_REVISION_KEY, String(revision));
  return before !== next;
}

const recordOf = (layout: BrowserHubLayout) => JSON.stringify(browserHubLayoutRecord(layout));

function setPending(storage: LayoutStorage, base: number) {
  try { storage.setItem(BROWSER_HUB_PENDING_KEY, JSON.stringify({base})); } catch { /* The cache itself still has it. */ }
}

/** A write the file took. The cache still holds what was sent: it now matches the file (taken as written). It changed while the
 *  write was out: that newer change was made on top of what was sent, so it stays, pending against the new revision, for the
 *  push already queued behind this one. True when the cache changed. */
function settle(storage: LayoutStorage, sent: string, written: {layout: BrowserHubLayout; revision: number}): boolean {
  if (recordOf(readBrowserHubLayout(storage)) === sent) {
    clearPending(storage);
    return adopt(storage, written.layout, written.revision);
  }
  storage.setItem(BROWSER_HUB_FILE_REVISION_KEY, String(written.revision));
  setPending(storage, written.revision);
  return false;
}

/** The file's list plus the profiles and Spaces only this window has. Nothing the file lists is removed or renamed. */
export function mergeBrowserHubAdditions(file: BrowserHubLayout, local: BrowserHubLayout): BrowserHubLayout {
  const keys = new Set(file.profiles.map(profile => profile.profileKey)), ids = new Set(file.spaces.map(space => space.id));
  const profiles = [...file.profiles, ...local.profiles.filter(profile => !keys.has(profile.profileKey))];
  const names = new Map(profiles.map(profile => [profile.profileKey, profile.profileName]));
  const added = local.spaces.filter(space => !ids.has(space.id)
    // A cleared WebView's default Space, when the file still has the original profile's own Spaces.
    && !(space.id === legacyBrowserSpace.id && file.spaces.some(entry => entry.profileKey === space.profileKey)));
  const spaces = [...file.spaces, ...added.map(space => ({...space, profileName: names.get(space.profileKey) ?? space.profileName}))].slice(0, BROWSER_SPACE_LIMIT);
  const merged = {...(file.defaultProfileKey ? {defaultProfileKey: file.defaultProfileKey} : {}), profiles, spaces};
  return normalizeBrowserHubLayout(browserHubLayoutRecord(merged)) ?? file;
}

function droppedNames(file: BrowserHubLayout, local: BrowserHubLayout): string[] {
  const kept = new Set(local.profiles.map(profile => profile.profileKey));
  return file.profiles.filter(profile => !kept.has(profile.profileKey)).map(profile => profile.profileName).slice(0, 8);
}

function divergence(file: FileOk, local: BrowserHubLayout, pending: {base: number | null} | null, rejected = false): BrowserHubHydration {
  const baseUnknown = pending?.base === null;
  const dropped = baseUnknown ? [] : droppedNames(file.layout, local);
  return {state: 'diverged', ...orphanFields(file), ...(baseUnknown ? {baseUnknown: true as const} : {}),
    ...(dropped.length ? {dropped} : {}), ...(rejected ? {rejected: true as const} : {})};
}

function answer<T extends BrowserHubProfilesRead | BrowserHubProfilesWrite>(result: WorkroomBrowserResult): T | null {
  return result.success && result.hubProfiles && typeof result.hubProfiles === 'object' ? result.hubProfiles as T : null;
}

async function save(request: Request, layout: BrowserHubLayout, baseRevision: number | null): Promise<BrowserHubProfilesWrite | null> {
  try {
    return answer<BrowserHubProfilesWrite>(await request({operation: 'hub-profiles-save', layout: browserHubLayoutRecord(layout), baseRevision}));
  } catch {
    return null;
  }
}

type FileOk = Extract<BrowserHubProfilesRead, {state: 'ok'}>;
const orphanFields = (file: {orphans: BrowserHubOrphan[]; orphansTruncated?: true}) =>
  ({orphans: file.orphans, ...(file.orphansTruncated ? {orphansTruncated: true as const} : {})});

/** The cache and a file that reads: take the file, write the pending list with the file's revision, or ask the person. */
async function reconcile(storage: LayoutStorage, file: FileOk, request: Request): Promise<BrowserHubHydration> {
  const sync = syncFor(storage);
  const pending = readBrowserHubPending(storage);
  const local = readBrowserHubLayout(storage);
  if (!pending || sameLists(local, file.layout)) {
    sync.hydrated = true;
    if (pending) clearPending(storage);
    return {state: 'ok', ...orphanFields(file), ...(adopt(storage, file.layout, file.revision) ? {changed: true as const} : {})};
  }
  if (pending.base === file.revision) {
    // Nothing was written since the change was made: write it now, against that same revision.
    const sent = recordOf(local);
    const written = await save(request, local, file.revision);
    if (!written) return {state: 'unavailable', orphans: []};
    if (written.state === 'saved') {
      sync.hydrated = true;
      const changed = settle(storage, sent, written);
      return {state: 'ok', ...orphanFields(written), pushed: true, ...(changed ? {changed: true as const} : {})};
    }
    if (written.state === 'unreadable' || written.state === 'conflict' && written.current.state === 'unreadable') {
      return {state: 'unreadable', orphans: []};
    }
    if (written.state === 'rejected') {
      sync.hydrated = false;
      return divergence(file, local, pending, true);
    }
  }
  // The file moved on since this change (or the change has no known base): the person decides. Nothing is adopted or written.
  sync.hydrated = false;
  return divergence(file, local, pending);
}

function readAnswer(result: WorkroomBrowserResult | null): BrowserHubProfilesRead | null {
  return result ? answer<BrowserHubProfilesRead>(result) : null;
}

/** Reads the file into this window's cache. A missing file is created once from what this WebView has saved (the
 *  migration); a file that cannot be read is left as it is and reported. Safe to call again (the panel retries). */
export function hydrateBrowserHubLayout(storage: LayoutStorage, request: Request): Promise<BrowserHubHydration> {
  return serial(storage, async () => {
    const sync = syncFor(storage);
    let read: BrowserHubProfilesRead | null;
    try {
      read = readAnswer(await request({operation: 'hub-profiles'}));
    } catch {
      read = null;
    }
    if (!read) return {state: 'unavailable', orphans: []};
    if (read.state === 'unreadable') return {state: 'unreadable', orphans: []};
    if (read.state === 'ok') return reconcile(storage, read, request);
    // Missing: the first save of this Mac's list. What this WebView kept goes in (or the default list when it kept none).
    const first = readBrowserHubLayout(storage), sent = recordOf(first);
    const written = await save(request, first, null);
    if (!written) return {state: 'unavailable', orphans: []};
    if (written.state === 'saved') {
      sync.hydrated = true;
      return {state: 'ok', ...orphanFields(written), ...(settle(storage, sent, written) ? {changed: true as const} : {})};
    }
    // Another window created it first: the same rules as any read.
    if (written.state === 'conflict' && written.current.state === 'ok') return reconcile(storage, written.current, request);
    return {state: written.state === 'unreadable' || written.state === 'conflict' ? 'unreadable' : 'unavailable', orphans: []};
  });
}

/** The person's answer to `diverged`: write this window's list over the file as it is now (`keep-local`, compare-and-set
 *  against the revision just read), or take the file's list (`use-file`). If the file moves again in between, it stays
 *  `diverged`. A change with no known base is never written over the file: `keep-local` then writes the file's list plus this
 *  window's additions (`mergeBrowserHubAdditions`). A change made in this window while the answer was out keeps it `diverged`. */
export function resolveBrowserHubDivergence(storage: LayoutStorage, request: Request, choice: 'keep-local' | 'use-file'): Promise<BrowserHubHydration> {
  return serial(storage, async () => {
    const sync = syncFor(storage);
    const before = recordOf(readBrowserHubLayout(storage));
    let read: BrowserHubProfilesRead | null;
    try {
      read = readAnswer(await request({operation: 'hub-profiles'}));
    } catch {
      read = null;
    }
    if (!read) return {state: 'unavailable', orphans: []};
    if (read.state === 'unreadable') return {state: 'unreadable', orphans: []};
    if (read.state === 'missing') return {state: 'unavailable', orphans: []};
    const pending = readBrowserHubPending(storage);
    const local = readBrowserHubLayout(storage);
    if (recordOf(local) !== before) return divergence(read, local, pending);
    if (choice === 'use-file') {
      sync.hydrated = true;
      clearPending(storage);
      return {state: 'ok', ...orphanFields(read), ...(adopt(storage, read.layout, read.revision) ? {changed: true as const} : {})};
    }
    const next = pending?.base === null ? mergeBrowserHubAdditions(read.layout, local) : local;
    const sent = recordOf(next);
    const written = await save(request, next, read.revision);
    if (!written) return divergence(read, local, pending);
    if (written.state === 'saved') {
      sync.hydrated = true;
      // What was sent is not the cache when it was merged: the cache takes the written list unless it changed meanwhile.
      if (sent !== before && recordOf(readBrowserHubLayout(storage)) === before) writeBrowserHubLayout(storage, next);
      const changed = settle(storage, sent, written) || sent !== before;
      return {state: 'ok', ...orphanFields(written), pushed: true, ...(changed ? {changed: true as const} : {})};
    }
    if (written.state === 'unreadable') return {state: 'unreadable', orphans: []};
    return divergence(read, local, pending, written.state === 'rejected');
  });
}

/** Sends the cache's current list to the file, made from the revision this cache last matched. On a conflict the file's
 *  list replaces the cache (`changed`): the person's last change is not written over a list it never saw. The change is marked
 *  pending at once (before it waits behind anything), and stays so when the file cannot take it now (not read yet, no answer). */
export function pushBrowserHubLayout(storage: LayoutStorage, request: Request): Promise<BrowserHubPush> {
  markBrowserHubPending(storage);
  return serial(storage, async () => {
    const base = cachedRevision(storage);
    if (!syncFor(storage).hydrated || base === null) {
      markBrowserHubPending(storage);
      return 'skipped';
    }
    const local = readBrowserHubLayout(storage), sent = recordOf(local);
    const written = await save(request, local, base);
    if (!written) {
      markBrowserHubPending(storage);
      return 'unavailable';
    }
    if (written.state === 'saved') {
      settle(storage, sent, written);
      return 'saved';
    }
    if (written.state === 'conflict') {
      if (written.current.state === 'ok') {
        // Another window already wrote this same list (it read the shared cache): nothing was lost.
        if (sameLists(written.current.layout, local)) {
          settle(storage, sent, written.current);
          return 'saved';
        }
        clearPending(storage);
        adopt(storage, written.current.layout, written.current.revision);
        return 'changed';
      }
      markBrowserHubPending(storage);
      return written.current.state === 'unreadable' ? 'unreadable' : 'unavailable';
    }
    if (written.state === 'unreadable') markBrowserHubPending(storage);
    return written.state;
  });
}

/** Folders the file's list does not name, read again (the menu opens). Never changes the cache. */
export async function readBrowserHubOrphans(request: Request): Promise<{orphans: BrowserHubOrphan[]; truncated: boolean} | null> {
  try {
    const read = readAnswer(await request({operation: 'hub-profiles'}));
    return read?.state === 'ok' ? {orphans: read.orphans, truncated: !!read.orphansTruncated} : null;
  } catch {
    return null;
  }
}

/** Deletes a deleted profile's data folder (the person's opt-in). Anything but the store's own answer is `unknown`: the request
 *  may have run. Never sent again by itself. */
export async function removeBrowserHubProfileData(request: Request, profileKey: string): Promise<ProfileDataFolderOutcome> {
  try {
    const result = await request({operation: 'hub-profile-data-remove', profileKey});
    const state = result.success ? result.hubProfileData?.state : undefined;
    return state === 'removed' || state === 'missing' || state === 'refused' || state === 'unknown' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Asks the built-in browser to let go of a deleted profile (Tauri `workroom_browser_release_profile`). */
export type BrowserProfileEngineRelease = (profileKey: string) => Promise<unknown>;

/** True only on the engine's own `released: true`. A view takes a moment to finish closing after `close`, so it asks a few
 *  times (bounded); anything else — an error, an older app without the step, a view still open — is false. */
export async function waitForBrowserProfileRelease(release: BrowserProfileEngineRelease, profileKey: string,
  {attempts = 10, wait = 200, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))}: {attempts?: number; wait?: number; sleep?: (ms: number) => Promise<void>} = {}): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    let answer: unknown;
    try { answer = await release(profileKey); } catch { return false; }
    if ((answer as {released?: unknown} | null)?.released === true) return true;
    if ((answer as {reason?: unknown} | null)?.reason === 'invalid') return false;
    if (attempt + 1 < attempts) await sleep(wait);
  }
  return false;
}

/** The folder part of 「이 Mac의 이 프로필 로그인 데이터도 지우기」: only after the built-in browser let go of the profile
 *  (`not-released` otherwise — nothing is deleted, nothing is retried). Then the store's own checks and removal. */
export async function removeReleasedBrowserHubProfileData(request: Request, profileKey: string, release: BrowserProfileEngineRelease,
  options?: Parameters<typeof waitForBrowserProfileRelease>[2]): Promise<ProfileDataFolderOutcome> {
  if (!await waitForBrowserProfileRelease(release, profileKey, options)) return 'not-released';
  return removeBrowserHubProfileData(request, profileKey);
}

/** Test seam: forget which caches were hydrated. */
export function resetBrowserHubSyncForTest(storage: object) {
  syncs.delete(storage);
}
