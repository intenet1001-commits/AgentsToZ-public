import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Repository root: `bun run test` runs from tests/ (--cwd tests), so repo files are read by absolute path.
const ROOT = join(import.meta.dir, '..');
import {
  groupKeychainLogins,
  keychainListCache,
  keychainProfileCount,
  keychainProfilesAfterSave,
  keychainProfilesAfterUnlink,
  keychainSaveScope,
  keychainUnlinkOutcome,
  parseKeychainLoginList,
  removeBrowserProfileData,
  type KeychainLogin,
  type KeychainUnlinkOutcome,
} from '../src/browserKeychainProfiles';
import {createBrowserHubProfileStore, WORKROOM_BROWSER_DATA_DIR} from '../src/browserHubProfileStore';
import {removeBrowserHubProfileData} from '../src/browserHubProfileSync';
import {parseBrowserAgentRequest, parseWorkroomBrowserRequest} from '../src/workroomBrowserProtocol';

// Fixtures only: no Mac keychain, no real app data. Profile keys are made up.
const HUB = 'agentstoz-browser-hub';
const WORK = 'hub-profile-' + 'a'.repeat(32);
const SIDE = 'hub-profile-' + 'b'.repeat(32);
const GONE = 'hub-profile-' + 'c'.repeat(32);
const profiles = [{profileKey: HUB, profileName: '기본'}, {profileKey: WORK, profileName: '업무'}, {profileKey: SIDE, profileName: '부업'}];
const logins: KeychainLogin[] = [
  {origin: 'https://shared.example', profiles: ['*']},
  {origin: 'https://work.example', profiles: [WORK]},
  {origin: 'https://both.example', profiles: [WORK, SIDE]},
  {origin: 'https://home.example', profiles: [HUB]},
  {origin: 'https://legacy.example', profiles: null},
  {origin: 'https://emptied.example', profiles: []},
  {origin: 'https://deleted.example', profiles: [GONE]},
  {origin: 'https://locked.example', profiles: null, unreadable: true},
];

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); keychainListCache.clear(); });
const tempAppData = () => { const dir = mkdtempSync(join(tmpdir(), 'atz-keychain-profiles-')); dirs.push(dir); return dir; };

test('logins are grouped by profile: the current profile first, then 「모든 프로필 공용」, then the others and the unlinked', () => {
  const groups = groupKeychainLogins(logins, profiles, WORK);
  expect(groups.map(group => group.kind === 'profile' ? `profile:${group.profileKey}` : group.kind)).toEqual(
    [`profile:${WORK}`, 'shared', `profile:${HUB}`, `profile:${SIDE}`, 'unlinked', 'unreadable']);
  const origins = (index: number) => groups[index]!.logins.map(login => login.origin);
  expect(groups[0]).toMatchObject({kind: 'profile', profileName: '업무', current: true});
  expect(origins(0)).toEqual(['https://work.example', 'https://both.example']);
  // Existing 「*」 logins are shown as shared and never under one profile.
  expect(origins(1)).toEqual(['https://shared.example']);
  expect(origins(3)).toEqual(['https://both.example']);
  // Never linked, emptied by an unlink, or naming only a deleted profile: 「연결된 프로필 없음」, kept for the person.
  expect(origins(4)).toEqual(['https://legacy.example', 'https://emptied.example', 'https://deleted.example']);
  expect(origins(5)).toEqual(['https://locked.example']);
  // The current profile is shown even with nothing saved in it.
  const fresh = groupKeychainLogins([{origin: 'https://shared.example', profiles: ['*']}], profiles, SIDE);
  expect(fresh[0]).toMatchObject({kind: 'profile', profileKey: SIDE, logins: []});
});

test('a profile page opens its keychain filtered to it: its logins and the shared ones it can use', () => {
  const groups = groupKeychainLogins(logins, profiles, HUB, SIDE);
  expect(groups.map(group => group.kind)).toEqual(['profile', 'shared']);
  expect(groups[0]).toMatchObject({profileKey: SIDE, current: false});
  expect(groups[0]!.logins.map(login => login.origin)).toEqual(['https://both.example']);
  expect(keychainProfileCount(logins, WORK)).toEqual({own: 2, shared: 1});
  expect(keychainProfileCount(logins, GONE)).toEqual({own: 1, shared: 1});
  expect(keychainProfileCount([], HUB)).toEqual({own: 0, shared: 0});
});

test('a login saved from a profile goes to that profile only; every profile is an explicit choice', () => {
  expect(keychainSaveScope(WORK, false)).toEqual([WORK]);
  expect(keychainSaveScope(HUB, false)).toEqual([HUB]);
  expect(keychainSaveScope(WORK, true)).toEqual(['*']);
  expect(keychainSaveScope(null, false)).toBeNull();
  expect(keychainSaveScope('*', false)).toBeNull();
  expect(keychainSaveScope('@workroom', false)).toBeNull();
  // What the native save keeps (BrowserKeychain.m SavedLoginProfiles): a new login takes the requested scope, an existing one
  // gains the profile it was saved from and is never narrowed; 「*」 only when chosen or already shared.
  expect(keychainProfilesAfterSave(null, [WORK])).toEqual([WORK]);
  expect(keychainProfilesAfterSave([HUB], [WORK])).toEqual([HUB, WORK]);
  expect(keychainProfilesAfterSave([WORK], [WORK])).toEqual([WORK]);
  expect(keychainProfilesAfterSave(['*'], [WORK])).toEqual(['*']);
  expect(keychainProfilesAfterSave([WORK], ['*'])).toEqual(['*']);
  expect(keychainProfilesAfterSave([WORK], null)).toEqual([WORK]);
  expect(keychainProfilesAfterSave(null, null)).toBeNull();
  const native = readFileSync(join(ROOT, 'src-tauri/native/browser-keychain/BrowserKeychain.m'), 'utf8');
  const merge = native.slice(native.indexOf('static NSArray *SavedLoginProfiles('), native.indexOf('static int SaveLogin('));
  expect(merge).toContain('if ([(NSArray *)requested containsObject:@"*"] || [before containsObject:@"*"]) return @[@"*"];');
  expect(merge).toContain('if (![requested isKindOfClass:[NSArray class]] || ![(NSArray *)requested count]) return before;');
  expect(native).toContain('SaveLogin(keychain, account, origin, login, profiles)');
  // Rust lets a save name a scope only for a site login, never for a mail or AI account entry.
  const rust = readFileSync(join(ROOT, 'src-tauri/src/browser_keychain.rs'), 'utf8');
  expect(rust).toContain('("save",Some(keys)) if slot.is_empty() && !verify_mail && valid_site_scope(&keys)');
});

test('the list is read as addresses and profile keys; anything else is not shown', () => {
  const answer = JSON.stringify({state: 'listed', more: true, logins: [{origin: 'https://a.example', profiles: ['*']}, {origin: 'https://b.example', profiles: null}, {origin: 'https://c.example', unreadable: true}]});
  expect(parseKeychainLoginList(answer)).toEqual({more: true, logins: [
    {origin: 'https://a.example', profiles: ['*']}, {origin: 'https://b.example', profiles: null}, {origin: 'https://c.example', profiles: null, unreadable: true}]});
  for (const bad of ['nope', JSON.stringify({state: 'failed', reason: 'cancelled'}), JSON.stringify({state: 'listed', logins: [{origin: 'http://a.example', profiles: []}]}),
    JSON.stringify({state: 'listed', logins: [{origin: 'https://a.example/path', profiles: []}]}), JSON.stringify({state: 'listed', logins: [{origin: 'https://a.example', profiles: [1]}]})]) {
    expect(parseKeychainLoginList(bad)).toBeNull();
  }
  // The unlocked list lives in this window's memory for ten minutes at most.
  keychainListCache.set({logins: [], more: false}, 1_000);
  expect(keychainListCache.get(1_000 + 9 * 60_000)).toEqual({logins: [], more: false});
  expect(keychainListCache.get(1_000 + 11 * 60_000)).toBeNull();
});

test('unlinking reports confirmed, failed or unknown, and a lost answer is unknown', () => {
  expect(keychainUnlinkOutcome({value: '{"state":"confirmed","updated":2,"emptied":1,"failed":0}'})).toEqual({state: 'confirmed', updated: 2, emptied: 1});
  expect(keychainUnlinkOutcome({value: '{"state":"unknown","updated":1,"emptied":0,"failed":1}'})).toEqual({state: 'unknown', updated: 1, emptied: 0});
  expect(keychainUnlinkOutcome({value: '{"state":"failed","reason":"cancelled"}'})).toEqual({state: 'failed', reason: 'cancelled'});
  for (const refusal of ['busy', 'not-focused', 'untrusted-window', 'invalid']) expect(keychainUnlinkOutcome({thrown: refusal})).toEqual({state: 'failed', reason: refusal});
  for (const lost of ['unavailable', new Error('ipc'), undefined]) expect(keychainUnlinkOutcome({thrown: lost}).state).toBe('unknown');
  expect(keychainUnlinkOutcome({value: 'garbage'}).state).toBe('unknown');
});

/** A fake keychain: site logins with their profile lists, changed only the way native 「unlink」 changes them. */
function fakeKeychain(entries: Record<string, string[] | null>) {
  const items = new Map(Object.entries(entries));
  const calls: string[] = [];
  return {items, calls, unlink: async (profileKey: string): Promise<KeychainUnlinkOutcome> => {
    calls.push(profileKey);
    let updated = 0, emptied = 0;
    for (const [origin, list] of items) {
      const next = keychainProfilesAfterUnlink(list, profileKey);
      if (JSON.stringify(next) === JSON.stringify(list)) continue;
      items.set(origin, next);
      updated++;
      if (next && !next.length) emptied++;
    }
    return {state: 'confirmed', updated, emptied};
  }};
}

function storeWith(appData: string, layoutProfiles: {profileKey: string; profileName: string}[]) {
  const store = createBrowserHubProfileStore(appData);
  const spaces = layoutProfiles.map((profile, index) => ({
    id: profile.profileKey === HUB ? HUB : `${HUB}--${profile.profileKey}--${String(index).repeat(32).slice(0, 32).replace(/\d/g, 'd')}`,
    profileKey: profile.profileKey, name: `스페이스 ${index}`}));
  const first = store.write({profiles: layoutProfiles, spaces, defaultProfileKey: HUB}, null);
  if (first.state !== 'saved') throw Error('fixture layout');
  return {store, revision: first.revision, spaces};
}

const folderOf = (appData: string, key: string) => join(appData, WORKROOM_BROWSER_DATA_DIR, key);
const seedFolder = (appData: string, key: string) => { mkdirSync(join(folderOf(appData, key), 'Cookies'), {recursive: true}); writeFileSync(join(folderOf(appData, key), 'Cookies', 'db'), 'fixture'); };

test('deleting a profile with 「이 Mac의 이 프로필 로그인 데이터도 지우기」 removes its folder and its key from logins, keeping emptied logins', async () => {
  const appData = tempAppData();
  const {store, revision, spaces} = storeWith(appData, profiles);
  for (const key of [HUB, WORK, SIDE]) seedFolder(appData, key);
  // The profile leaves the list first; only then may its folder go.
  expect(store.removeProfileData(WORK)).toEqual({state: 'refused', reason: 'still-listed'});
  const saved = store.write({profiles: profiles.filter(p => p.profileKey !== WORK), spaces: spaces.filter(s => s.profileKey !== WORK), defaultProfileKey: HUB}, revision);
  expect(saved.state).toBe('saved');
  const keychain = fakeKeychain({'https://work.example': [WORK], 'https://both.example': [WORK, SIDE], 'https://shared.example': ['*'], 'https://legacy.example': null});
  const request = async (body: unknown) => {
    const parsed = parseWorkroomBrowserRequest(body);
    if (parsed.operation !== 'hub-profile-data-remove') throw Error('unexpected');
    return {success: true as const, hubProfileData: store.removeProfileData(parsed.profileKey)};
  };
  const result = await removeBrowserProfileData(WORK, HUB, {removeFolder: key => removeBrowserHubProfileData(request, key), unlinkKeychain: keychain.unlink});
  expect(result).toEqual({folder: 'removed', keychain: {state: 'confirmed', updated: 2, emptied: 1}});
  expect(existsSync(folderOf(appData, WORK))).toBe(false);
  expect(existsSync(folderOf(appData, SIDE)) && existsSync(folderOf(appData, HUB))).toBe(true);
  // The login only the deleted profile used is not deleted: it stays with an empty list (「연결된 프로필 없음」).
  expect(Object.fromEntries(keychain.items)).toEqual({'https://work.example': [], 'https://both.example': [SIDE], 'https://shared.example': ['*'], 'https://legacy.example': null});
  const shown = groupKeychainLogins([...keychain.items].map(([origin, list]) => ({origin, profiles: list})), profiles.filter(p => p.profileKey !== WORK), HUB);
  expect(shown.find(group => group.kind === 'unlinked')!.logins.map(login => login.origin)).toEqual(['https://work.example', 'https://legacy.example']);
  // Again: nothing left to remove, never an error.
  expect(store.removeProfileData(WORK)).toEqual({state: 'missing'});
});

test('deleting a profile without the opt-in leaves its folder and every login as they were', async () => {
  const appData = tempAppData();
  const {store, revision, spaces} = storeWith(appData, profiles);
  seedFolder(appData, SIDE);
  const keychain = fakeKeychain({'https://both.example': [WORK, SIDE]});
  // The panel deletes from the list only; removeBrowserProfileData is not called without the checkbox.
  const saved = store.write({profiles: profiles.filter(p => p.profileKey !== SIDE), spaces: spaces.filter(s => s.profileKey !== SIDE), defaultProfileKey: HUB}, revision);
  expect(saved.state === 'saved' && saved.orphans.map(orphan => orphan.profileKey)).toEqual([SIDE]);
  expect(existsSync(join(folderOf(appData, SIDE), 'Cookies', 'db'))).toBe(true);
  expect(keychain.calls).toEqual([]);
  expect(Object.fromEntries(keychain.items)).toEqual({'https://both.example': [WORK, SIDE]});
});

test('the default profile\'s data is never removed, and nothing outside a profile folder is touched', async () => {
  const appData = tempAppData();
  const {store} = storeWith(appData, profiles);
  seedFolder(appData, HUB);
  const keychain = fakeKeychain({'https://home.example': [HUB]});
  const removeFolder = async (key: string) => { const answer = store.removeProfileData(key); return answer.state; };
  expect(await removeBrowserProfileData(HUB, HUB, {removeFolder, unlinkKeychain: keychain.unlink})).toEqual({folder: 'refused', keychain: {state: 'skipped'}});
  // Even if the panel named another default, the original default profile is never a candidate in the store.
  expect(store.removeProfileData(HUB)).toEqual({state: 'refused', reason: 'invalid-key'});
  expect(existsSync(folderOf(appData, HUB))).toBe(true);
  expect(keychain.calls).toEqual([]);
  for (const key of ['../x', 'hub-profile-short', '*', '@workroom', '']) expect(store.removeProfileData(key)).toEqual({state: 'refused', reason: 'invalid-key'});
  // A link in a folder's place is not followed.
  const outside = join(appData, 'outside');
  mkdirSync(outside); writeFileSync(join(outside, 'keep'), 'x');
  symlinkSync(outside, folderOf(appData, GONE));
  expect(store.removeProfileData(GONE)).toEqual({state: 'refused', reason: 'not-a-folder'});
  expect(existsSync(join(outside, 'keep'))).toBe(true);
  // Without a readable list there is no telling which profile is the default: nothing is removed.
  writeFileSync(join(appData, 'browser-hub-profiles.json'), '{broken');
  expect(store.removeProfileData(SIDE)).toEqual({state: 'refused', reason: 'unreadable'});
});

test('a keychain step that is cancelled or lost is reported on its own; the folder result stands', async () => {
  const removed = async () => 'removed' as const;
  expect(await removeBrowserProfileData(WORK, HUB, {removeFolder: removed, unlinkKeychain: async () => ({state: 'failed', reason: 'cancelled'})}))
    .toEqual({folder: 'removed', keychain: {state: 'failed', reason: 'cancelled'}});
  expect(await removeBrowserProfileData(WORK, HUB, {removeFolder: removed, unlinkKeychain: async () => { throw Error('lost'); }}))
    .toEqual({folder: 'removed', keychain: {state: 'unknown', updated: 0, emptied: 0}});
  expect(await removeBrowserProfileData(WORK, HUB, {removeFolder: async () => { throw Error('lost'); }}))
    .toEqual({folder: 'unknown', keychain: {state: 'skipped'}});
  expect(await removeBrowserHubProfileData(async () => { throw Error('network'); }, WORK)).toBe('unknown');
});

test('only the app may ask to remove a profile folder, by a personal profile key', () => {
  expect(parseWorkroomBrowserRequest({operation: 'hub-profile-data-remove', profileKey: WORK})).toEqual({operation: 'hub-profile-data-remove', profileKey: WORK});
  for (const profileKey of [undefined, '', '../etc', '*', 'hub-profile-x']) {
    expect(() => parseWorkroomBrowserRequest({operation: 'hub-profile-data-remove', profileKey})).toThrow();
  }
  expect(() => parseWorkroomBrowserRequest({operation: 'hub-profile-data-remove', profileKey: WORK, extra: 1})).toThrow();
  expect(() => parseBrowserAgentRequest({operation: 'hub-profile-data-remove', profileKey: WORK, workspaceId: 'w', grant: 'g', epoch: 1})).toThrow();
});

test('a Chrome-linked profile that is not open as a Space is its own group, never 「연결된 프로필 없음」 (2026-12-12 review)', () => {
  const list: KeychainLogin[] = [
    {origin: 'https://chrome.example', profiles: ['chrome-linked-2']},
    {origin: 'https://other-chrome.example', profiles: ['chrome-linked-7']},
    {origin: 'https://deleted.example', profiles: [GONE]},
  ];
  // Chrome on this Mac lists Profile 2 as 「개인」; chrome-linked-7 is named by a login only.
  const groups = groupKeychainLogins(list, profiles, HUB, null, {
    linked: [{profileKey: 'chrome-linked-2', profileName: '개인'}],
    chromeName: key => `Chrome 프로필 ${key.slice('chrome-linked-'.length)}`,
  });
  expect(groups.map(group => group.kind === 'profile' ? `${group.profileKey}:${group.profileName}` : group.kind)).toEqual(
    [`${HUB}:기본`, 'chrome-linked-2:개인', 'chrome-linked-7:Chrome 프로필 7', 'unlinked']);
  expect(groups.at(-1)!.logins.map(login => login.origin)).toEqual(['https://deleted.example']);
  // Without Chrome's list (it could not be read) the key still names a profile.
  const bare = groupKeychainLogins(list, profiles, HUB);
  expect(bare.find(group => group.kind === 'unlinked')!.logins.map(login => login.origin)).toEqual(['https://deleted.example']);
  // Opened filtered to a Chrome-linked profile: that profile and the shared logins.
  const filtered = groupKeychainLogins(list, profiles, HUB, 'chrome-linked-2', {linked: [{profileKey: 'chrome-linked-2', profileName: '개인'}]});
  expect(filtered.map(group => group.kind)).toEqual(['profile', 'shared']);
  expect(filtered[0]).toMatchObject({profileKey: 'chrome-linked-2', profileName: '개인', current: false});
  // A key that only looks Chrome-linked is not one.
  expect(groupKeychainLogins([{origin: 'https://x.example', profiles: ['chrome-linked-0']}], profiles, HUB).map(group => group.kind)).toEqual(['profile', 'unlinked']);
});

test('the data folder is removed only after the built-in browser let go of the profile (2026-12-12 review)', async () => {
  const {removeReleasedBrowserHubProfileData, waitForBrowserProfileRelease} = await import('../src/browserHubProfileSync');
  const sent: unknown[] = [];
  const request = async (body: unknown) => { sent.push(body); return {success: true as const, hubProfileData: {state: 'removed' as const}}; };
  const quick = {attempts: 3, wait: 1, sleep: async () => {}};
  // A view of the profile is still open (or closing): never released, so nothing is sent and nothing is deleted.
  expect(await removeReleasedBrowserHubProfileData(request, WORK, async () => ({released: false, views: 1}), quick)).toBe('not-released');
  // An older app without the step, an engine that is starting, or an error: not confirmed either.
  expect(await removeReleasedBrowserHubProfileData(request, WORK, async () => { throw Error('unknown command'); }, quick)).toBe('not-released');
  expect(await removeReleasedBrowserHubProfileData(request, WORK, async () => undefined, quick)).toBe('not-released');
  expect(sent).toEqual([]);
  // The view finished closing on the second ask: released, then the store's own removal.
  let asks = 0;
  expect(await removeReleasedBrowserHubProfileData(request, WORK, async () => ({released: ++asks >= 2}), quick)).toBe('removed');
  expect(asks).toBe(2);
  expect(sent).toEqual([{operation: 'hub-profile-data-remove', profileKey: WORK}]);
  // An invalid key is not asked again.
  let invalid = 0;
  expect(await waitForBrowserProfileRelease(async () => { invalid++; return {released: false, reason: 'invalid'}; }, WORK, quick)).toBe(false);
  expect(invalid).toBe(1);
  // The whole opt-in reports it on the folder line; the keychain part runs on its own.
  const removal = await removeBrowserProfileData(WORK, HUB, {removeFolder: async () => 'not-released'});
  expect(removal).toEqual({folder: 'not-released', keychain: {state: 'skipped'}});
});

test('the profile list and unlink wait for focus after authentication, and again before the list goes to the screen', () => {
  // 2026-12-12 second review: reading every entry can raise the keychain's 「allow access」 prompt; a single focus check right
  // after it refused the list. Both returns wait (bounded) like ReadAndShowLogin.
  const native = readFileSync(join(ROOT, 'src-tauri/native/browser-keychain/BrowserKeychain.m'), 'utf8');
  const body = native.slice(native.indexOf('void AgentsToZBrowserKeychainProfiles('));
  const authenticated = body.indexOf('evaluatePolicy:'), opened = body.indexOf('SecKeychainCopyDefault(');
  const afterAuth = body.indexOf('WaitForVaultFocus(deadline, VaultFocusRetries');
  expect(authenticated).toBeGreaterThan(0);
  expect(afterAuth).toBeGreaterThan(authenticated);
  expect(afterAuth).toBeLessThan(opened);
  expect(body.slice(afterAuth, opened)).toContain('@"return-after-authentication"');
  const beforeList = body.indexOf('@"return-before-list"'), listed = body.indexOf('@"listed"');
  const secondWait = body.indexOf('WaitForVaultFocus(deadline, VaultFocusRetries', opened);
  expect(secondWait).toBeGreaterThan(opened);
  expect(secondWait).toBeLessThan(beforeList);
  expect(beforeList).toBeLessThan(listed);
  // The list is never handed over on a bare one-time check.
  expect(body.slice(opened, listed)).not.toContain('[NSApp isActive]');
});
