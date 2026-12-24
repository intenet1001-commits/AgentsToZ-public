import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BROWSER_HUB_PROFILES_FILE, createBrowserHubProfileStore, scanBrowserHubOrphanFolders, scanBrowserHubOrphans, WORKROOM_BROWSER_DATA_DIR} from '../src/browserHubProfileStore';
import {
  BROWSER_HUB_FILE_REVISION_KEY, BROWSER_HUB_PENDING_KEY, hydrateBrowserHubLayout, mergeBrowserHubAdditions, pushBrowserHubLayout,
  readBrowserHubPending, resetBrowserHubSyncForTest, resolveBrowserHubDivergence,
} from '../src/browserHubProfileSync';
import {
  BROWSER_HUB_LAYOUT_KEY, browserHubDefaultProfileKey, browserHubLayoutRecord, keepBrowserHubDefaultProfile, legacyBrowserSpace, makeBrowserHubSpace,
  newBrowserHubProfileKey, normalizeBrowserHubLayout, readBrowserHubLayout, writeBrowserHubLayout, type BrowserHubLayout,
} from '../src/browserHubSpaces';
import {applyBrowserDeviceLayout, captureBrowserDeviceLayout, browserDeviceLayout} from '../src/browserDeviceMerge';
import {parseWorkroomBrowserRequest, type WorkroomBrowserRequest} from '../src/workroomBrowserProtocol';
import {WorkroomBrowserHost} from '../src/workroomBrowserHost';
import {WORKROOM_BROWSER_TRUSTED_REQUEST_MAX_BYTES, handleWorkroomBrowser} from '../src/workroomBrowserApi';

// Temp folders only: never the real app data, WebView storage or the native browser's profiles.
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
const tempAppData = () => { const dir = mkdtempSync(join(tmpdir(), 'atz-hub-profiles-')); dirs.push(dir); return dir; };
const memoryStorage = (seed: Record<string, string> = {}) => {
  const values = new Map(Object.entries(seed));
  return {values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }};
};
const sampleLayout = (): BrowserHubLayout => {
  const key = newBrowserHubProfileKey();
  const work = makeBrowserHubSpace(key, '업무', '스페이스 1')!;
  return {profiles: [{profileKey: legacyBrowserSpace.profileKey, profileName: '기본'}, {profileKey: key, profileName: '업무'}], spaces: [legacyBrowserSpace, work]};
};
/** The real host operations over a temp store, as the panel calls them. */
const hostFor = (appData: string) => {
  const host = new WorkroomBrowserHost({runningSession: () => null, hubProfiles: createBrowserHubProfileStore(appData)});
  const calls: WorkroomBrowserRequest[] = [];
  return {calls, request: async (body: WorkroomBrowserRequest) => { calls.push(structuredClone(body)); return host.perform(body); }};
};

test('the profile list file round-trips with a private mode, a revision and the default profile named', () => {
  const appData = tempAppData(), store = createBrowserHubProfileStore(appData);
  expect(store.read()).toEqual({state: 'missing'});
  const layout = sampleLayout();
  const first = store.write(browserHubLayoutRecord(layout), null);
  expect(first.state).toBe('saved');
  const path = join(appData, BROWSER_HUB_PROFILES_FILE);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const read = store.read();
  if (read.state !== 'ok') throw Error('expected ok');
  expect(read.revision).toBe(1);
  expect(read.layout.spaces).toEqual(layout.spaces);
  expect(read.layout.profiles).toEqual(layout.profiles);
  expect(read.layout.defaultProfileKey).toBe(legacyBrowserSpace.profileKey);
  // Rename keeps the key; the next write names the revision it was made from.
  const renamed = {...layout, profiles: layout.profiles.map(p => p.profileName === '업무' ? {...p, profileName: '회사'} : p)};
  const second = store.write(browserHubLayoutRecord(renamed), 1);
  expect(second.state).toBe('saved');
  const after = store.read();
  if (after.state !== 'ok') throw Error('expected ok');
  expect(after.revision).toBe(2);
  expect(after.layout.profiles.map(p => [p.profileKey, p.profileName])).toEqual([[legacyBrowserSpace.profileKey, '기본'], [layout.profiles[1]!.profileKey, '회사']]);
  // A stale revision and a second "create" are conflicts; nothing is written.
  const stale = store.write(browserHubLayoutRecord(layout), 1);
  expect(stale.state).toBe('conflict');
  expect(store.write(browserHubLayoutRecord(layout), null).state).toBe('conflict');
  expect((store.read() as {revision: number}).revision).toBe(2);
});

test('the default profile cannot leave the list', () => {
  const appData = tempAppData(), store = createBrowserHubProfileStore(appData);
  const layout = sampleLayout();
  store.write(browserHubLayoutRecord(layout), null);
  const withoutDefault = {profiles: [layout.profiles[1]!], spaces: [layout.spaces[1]!]};
  expect(store.write(withoutDefault, 1)).toEqual({state: 'rejected', reason: 'default-profile-required'});
  // A write cannot move the default either: the file keeps the one it names.
  const moved = store.write({...browserHubLayoutRecord(layout), defaultProfileKey: layout.profiles[1]!.profileKey}, 1);
  expect(moved.state === 'saved' && moved.layout.defaultProfileKey).toBe(legacyBrowserSpace.profileKey);
  // Layouts saved before the default was recorded derive it: 「기본」 when present, else the first profile.
  expect(browserHubDefaultProfileKey({profiles: layout.profiles})).toBe(legacyBrowserSpace.profileKey);
  expect(browserHubDefaultProfileKey({profiles: [layout.profiles[1]!]})).toBe(layout.profiles[1]!.profileKey);
});

test('an unreadable file is reported and never replaced', async () => {
  for (const content of ['{not json', JSON.stringify({version: 1, revision: 3, profiles: [], spaces: []}),
    JSON.stringify({version: 2, revision: 1, profiles: [], spaces: []}),
    // One entry that no longer reads: the whole list is refused rather than shortened.
    JSON.stringify({version: 1, revision: 1, profiles: [{profileKey: 'agentstoz-browser-hub', profileName: '기본'}], spaces: [{id: 'agentstoz-browser-hub', profileKey: 'agentstoz-browser-hub', name: '브라우저'}, {id: 'broken'}]})]) {
    const appData = tempAppData(), path = join(appData, BROWSER_HUB_PROFILES_FILE);
    writeFileSync(path, content);
    const store = createBrowserHubProfileStore(appData);
    expect(store.read()).toEqual({state: 'unreadable'});
    expect(store.write(browserHubLayoutRecord(sampleLayout()), null)).toEqual({state: 'unreadable'});
    expect(store.write(browserHubLayoutRecord(sampleLayout()), 3)).toEqual({state: 'unreadable'});
    // The panel: a cleared cache stays the defaults in this window, and the file is not touched.
    const storage = memoryStorage(), {request} = hostFor(appData);
    expect(await hydrateBrowserHubLayout(storage, request)).toEqual({state: 'unreadable', orphans: []});
    writeBrowserHubLayout(storage, sampleLayout());
    expect(await pushBrowserHubLayout(storage, request)).toBe('skipped');
    expect(readFileSync(path, 'utf8')).toBe(content);
  }
});

test('a missing file is created once from what the WebView kept, then the cache follows the file', async () => {
  const appData = tempAppData(), layout = sampleLayout();
  const storage = memoryStorage();
  writeBrowserHubLayout(storage, layout);
  const {request, calls} = hostFor(appData);
  const hydrated = await hydrateBrowserHubLayout(storage, request);
  expect(hydrated.state).toBe('ok');
  expect(calls.map(call => [call.operation, 'baseRevision' in call ? call.baseRevision : undefined])).toEqual([['hub-profiles', undefined], ['hub-profiles-save', null]]);
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && file.layout.spaces).toEqual(layout.spaces);
  expect(storage.getItem(BROWSER_HUB_FILE_REVISION_KEY)).toBe('1');

  // The WebView's storage is cleared: it reads as the defaults, and opening the panel brings the list back from the file.
  const cleared = memoryStorage();
  expect(readBrowserHubLayout(cleared).spaces).toEqual([legacyBrowserSpace]);
  const again = hostFor(appData);
  const restored = await hydrateBrowserHubLayout(cleared, again.request);
  expect(restored).toMatchObject({state: 'ok', changed: true});
  expect(again.calls.map(call => call.operation)).toEqual(['hub-profiles']);
  expect(readBrowserHubLayout(cleared).spaces).toEqual(layout.spaces);

  // A change is written from the revision it was made on; another window's older revision gets the file's list back.
  const third = makeBrowserHubSpace(layout.profiles[1]!.profileKey, '업무', '스페이스 2')!;
  writeBrowserHubLayout(cleared, {...readBrowserHubLayout(cleared), spaces: [...layout.spaces, third]});
  expect(await pushBrowserHubLayout(cleared, again.request)).toBe('saved');
  storage.setItem(BROWSER_HUB_FILE_REVISION_KEY, '1');
  writeBrowserHubLayout(storage, {...layout, spaces: [legacyBrowserSpace]});
  expect(await pushBrowserHubLayout(storage, request)).toBe('changed');
  expect(readBrowserHubLayout(storage).spaces.map(space => space.id)).toEqual([...layout.spaces, third].map(space => space.id));
});

test('the old v1 list migrates into the file the same way', async () => {
  const appData = tempAppData(), space = makeBrowserHubSpace('chrome-linked-1', 'Work', 'Inbox')!;
  const storage = memoryStorage({'agentstoz:browser-spaces:v1': JSON.stringify([space])});
  const {request} = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, request)).state).toBe('ok');
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && file.layout.spaces.map(s => s.id)).toEqual([legacyBrowserSpace.id, space.id]);
  expect(storage.getItem(BROWSER_HUB_LAYOUT_KEY)).not.toBeNull();
});

test('a sidecar without the operation leaves the cache as it was and is never written', async () => {
  const storage = memoryStorage(), layout = sampleLayout();
  writeBrowserHubLayout(storage, layout);
  const before = storage.getItem(BROWSER_HUB_LAYOUT_KEY);
  const old = async () => ({success: true as const});
  expect(await hydrateBrowserHubLayout(storage, old)).toEqual({state: 'unavailable', orphans: []});
  expect(await pushBrowserHubLayout(storage, old)).toBe('skipped');
  expect(storage.getItem(BROWSER_HUB_LAYOUT_KEY)).toBe(before);
});

test('the orphan scan lists only unnamed hub-profile folders and changes nothing', () => {
  const appData = tempAppData(), root = join(appData, WORKROOM_BROWSER_DATA_DIR), layout = sampleLayout();
  const named = layout.profiles[1]!.profileKey, left = newBrowserHubProfileKey(), elsewhere = mkdtempSync(join(tmpdir(), 'atz-hub-elsewhere-'));
  dirs.push(elsewhere);
  for (const name of [named, left, 'agentstoz-browser-hub', 'chrome-linked-1', 'hub-profile-NOTHEX']) mkdirSync(join(root, name), {recursive: true});
  writeFileSync(join(root, newBrowserHubProfileKey()), 'a file, not a profile folder');
  symlinkSync(elsewhere, join(root, newBrowserHubProfileKey()));
  const orphans = scanBrowserHubOrphans(appData, layout);
  expect(orphans.map(orphan => orphan.profileKey)).toEqual([left]);
  expect(typeof orphans[0]!.modifiedAt).toBe('number');
  expect(scanBrowserHubOrphans(tempAppData(), layout)).toEqual([]);
  // Reported with the list, and gone once a profile names the key again (「다시 연결」).
  const store = createBrowserHubProfileStore(appData);
  const saved = store.write(browserHubLayoutRecord(layout), null);
  expect(saved.state === 'saved' && saved.orphans.map(o => o.profileKey)).toEqual([left]);
  const back = makeBrowserHubSpace(left, '이전 프로필', '스페이스 1')!;
  const reconnected = store.write(browserHubLayoutRecord({profiles: [...layout.profiles, {profileKey: left, profileName: '이전 프로필'}], spaces: [...layout.spaces, back]}), 1);
  expect(reconnected.state === 'saved' && reconnected.orphans).toEqual([]);
});

test('only the app reaches the list: the agent path refuses it and requests are bounded', async () => {
  expect(parseWorkroomBrowserRequest({operation: 'hub-profiles'})).toEqual({operation: 'hub-profiles'});
  expect(() => parseWorkroomBrowserRequest({operation: 'hub-profiles', extra: 1})).toThrow();
  expect(() => parseWorkroomBrowserRequest({operation: 'hub-profiles-save', layout: [], baseRevision: null})).toThrow();
  expect(() => parseWorkroomBrowserRequest({operation: 'hub-profiles-save', layout: {}, baseRevision: 0})).toThrow();
  expect(() => parseWorkroomBrowserRequest({operation: 'hub-profiles-save', layout: {}})).toThrow();
  const appData = tempAppData();
  const host = new WorkroomBrowserHost({runningSession: () => null, hubProfiles: createBrowserHubProfileStore(appData)});
  const post = (body: unknown, agent = false) => handleWorkroomBrowser(new Request('http://127.0.0.1/api/agent-runtime/workroom-browser', {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}), host, agent);
  const agent = await post({operation: 'hub-profiles', workspaceId: 'w', grant: 'g', epoch: 1}, true);
  expect(agent.status).toBe(400);
  expect(await agent.text()).not.toContain('hubProfiles');
  // A full list (64 profiles, 64 Spaces, long Korean names) fits the trusted cap.
  const name = '가'.repeat(60);
  const profiles = Array.from({length: 64}, () => ({profileKey: newBrowserHubProfileKey(), profileName: name}));
  const spaces = profiles.map(profile => makeBrowserHubSpace(profile.profileKey, name, name)!);
  const body = {operation: 'hub-profiles-save', layout: browserHubLayoutRecord({profiles, spaces}), baseRevision: null};
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(WORKROOM_BROWSER_TRUSTED_REQUEST_MAX_BYTES);
  const saved = await post(body);
  expect(saved.status).toBe(200);
  expect(((await saved.json()) as {hubProfiles: {state: string}}).hubProfiles.state).toBe('saved');
  expect(await new WorkroomBrowserHost({runningSession: () => null}).perform({operation: 'hub-profiles'}).catch(e => String(e))).toContain('unavailable');
});

// ── 2026-12-12 review fixes ────────────────────────────────────────────────────────────────────────────────────────────

/** A storage that has read the file once (revision 1) in an earlier window, then a new window whose first read failed. */
async function unsyncedWindow(appData: string) {
  const storage = memoryStorage(), layout = sampleLayout();
  writeBrowserHubLayout(storage, layout);
  const first = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, first.request)).state).toBe('ok');
  resetBrowserHubSyncForTest(storage);
  const down = async (): Promise<never> => { throw Error('sidecar not up'); };
  expect(await hydrateBrowserHubLayout(storage, down)).toEqual({state: 'unavailable', orphans: []});
  return {storage, layout};
}
const addProfile = (storage: ReturnType<typeof memoryStorage>, name: string) => {
  const latest = readBrowserHubLayout(storage), key = newBrowserHubProfileKey(), space = makeBrowserHubSpace(key, name, `${name} 1`)!;
  writeBrowserHubLayout(storage, {...latest, profiles: [...latest.profiles, {profileKey: key, profileName: name}], spaces: [...latest.spaces, space]});
  return key;
};

test('a change made while the file could not be read is pending, and written at the next read when the file has not moved', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  const added = addProfile(storage, '새 프로필');
  // Not read yet: nothing is sent, the change is marked pending against the revision the cache last matched.
  const sent: WorkroomBrowserRequest[] = [];
  expect(await pushBrowserHubLayout(storage, async body => { sent.push(body); throw Error('down'); })).toBe('skipped');
  expect(sent).toEqual([]);
  expect(readBrowserHubPending(storage)).toEqual({base: 1});
  // The next read (a retry, another window, a restart): the file is still at revision 1, so the change is written against it.
  const {request, calls} = hostFor(appData);
  const result = await hydrateBrowserHubLayout(storage, request);
  expect(result).toMatchObject({state: 'ok', pushed: true});
  expect(calls.map(call => [call.operation, 'baseRevision' in call ? call.baseRevision : undefined])).toEqual([['hub-profiles', undefined], ['hub-profiles-save', 1]]);
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && file.revision).toBe(2);
  expect(file.state === 'ok' && file.layout.profiles.some(profile => profile.profileKey === added)).toBe(true);
  expect(readBrowserHubPending(storage)).toBeNull();
  expect(storage.getItem(BROWSER_HUB_FILE_REVISION_KEY)).toBe('2');
});

test('when the file moved on, the pending change is kept and shown, never adopted over or written by itself', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  const mine = addProfile(storage, '이 창의 프로필');
  expect(await pushBrowserHubLayout(storage, async () => ({success: true as const}))).toBe('skipped');
  // Meanwhile another window renamed a profile: the file is at revision 2.
  const store = createBrowserHubProfileStore(appData), current = store.read();
  if (current.state !== 'ok') throw Error('expected ok');
  const theirs = {...current.layout, profiles: current.layout.profiles.map(p => p.profileName === '업무' ? {...p, profileName: '회사'} : p)};
  expect(store.write(browserHubLayoutRecord(theirs), 1).state).toBe('saved');
  const before = readFileSync(join(appData, BROWSER_HUB_PROFILES_FILE), 'utf8');
  const {request, calls} = hostFor(appData);
  const result = await hydrateBrowserHubLayout(storage, request);
  expect(result.state).toBe('diverged');
  expect(calls.map(call => call.operation)).toEqual(['hub-profiles']);
  // The person's list stays on screen and in the cache; the file is untouched.
  expect(readBrowserHubLayout(storage).profiles.some(profile => profile.profileKey === mine)).toBe(true);
  expect(readFileSync(join(appData, BROWSER_HUB_PROFILES_FILE), 'utf8')).toBe(before);
  // Further changes in this window stay pending too (no push against a list it never saw).
  expect(await pushBrowserHubLayout(storage, request)).toBe('skipped');
  expect(calls.filter(call => call.operation === 'hub-profiles-save')).toEqual([]);
  // 「다시 저장」: written against the revision read just now.
  const kept = await resolveBrowserHubDivergence(storage, request, 'keep-local');
  expect(kept).toMatchObject({state: 'ok', pushed: true});
  const after = store.read();
  expect(after.state === 'ok' && after.revision).toBe(3);
  expect(after.state === 'ok' && after.layout.profiles.some(profile => profile.profileKey === mine)).toBe(true);
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('「파일 내용으로 바꾸기」 takes the file and drops the pending change only on the person\'s choice', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  const mine = addProfile(storage, '버릴 프로필');
  await pushBrowserHubLayout(storage, async () => ({success: true as const}));
  const store = createBrowserHubProfileStore(appData), current = store.read();
  if (current.state !== 'ok') throw Error('expected ok');
  expect(store.write(browserHubLayoutRecord({...current.layout, spaces: [...current.layout.spaces]}), 1).state).toBe('saved');
  const renamed = store.read();
  if (renamed.state !== 'ok') throw Error('expected ok');
  expect(store.write(browserHubLayoutRecord({...renamed.layout, profiles: renamed.layout.profiles.map(p => ({...p, profileName: p.profileName + '!'}))}), 2).state).toBe('saved');
  const {request} = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, request)).state).toBe('diverged');
  const used = await resolveBrowserHubDivergence(storage, request, 'use-file');
  expect(used).toMatchObject({state: 'ok', changed: true});
  expect(readBrowserHubLayout(storage).profiles.some(profile => profile.profileKey === mine)).toBe(false);
  expect(readBrowserHubPending(storage)).toBeNull();
  expect((store.read() as {revision: number}).revision).toBe(3);
});

test('a save whose answer never came is not sent again: if it landed the file is simply taken', async () => {
  const appData = tempAppData(), storage = memoryStorage();
  writeBrowserHubLayout(storage, sampleLayout());
  const host = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, host.request)).state).toBe('ok');
  addProfile(storage, '늦은 답');
  // The write reaches the file, but its answer is lost.
  const lost = async (body: WorkroomBrowserRequest) => { await host.request(body); throw Error('timeout'); };
  expect(await pushBrowserHubLayout(storage, lost)).toBe('unavailable');
  expect(readBrowserHubPending(storage)).toEqual({base: 1});
  resetBrowserHubSyncForTest(storage);
  const next = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, next.request)).state).toBe('ok');
  expect(next.calls.map(call => call.operation)).toEqual(['hub-profiles']);
  expect((createBrowserHubProfileStore(appData).read() as {revision: number}).revision).toBe(2);
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('an unreadable file with a pending change is still never written', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  addProfile(storage, '대기');
  await pushBrowserHubLayout(storage, async () => ({success: true as const}));
  writeFileSync(join(appData, BROWSER_HUB_PROFILES_FILE), '{broken');
  const {request, calls} = hostFor(appData);
  expect(await hydrateBrowserHubLayout(storage, request)).toEqual({state: 'unreadable', orphans: []});
  expect(calls.filter(call => call.operation === 'hub-profiles-save')).toEqual([]);
  expect(readFileSync(join(appData, BROWSER_HUB_PROFILES_FILE), 'utf8')).toBe('{broken');
  expect(readBrowserHubPending(storage)).toEqual({base: 1});
  expect(storage.getItem(BROWSER_HUB_PENDING_KEY)).not.toBeNull();
});

test('the default profile is kept even when another window closed its last Space', () => {
  const layout = sampleLayout(), work = layout.profiles[1]!;
  // Two windows each closed one of the default profile's two Spaces: the cache now names it with no Space left.
  const second = makeBrowserHubSpace(legacyBrowserSpace.profileKey, '기본', '스페이스 2')!;
  const raced = {defaultProfileKey: legacyBrowserSpace.profileKey, profiles: layout.profiles, spaces: [layout.spaces[1]!]};
  const read = normalizeBrowserHubLayout(raced)!;
  expect(read.defaultProfileKey).toBe(legacyBrowserSpace.profileKey);
  expect(read.profiles.map(profile => profile.profileKey)).toEqual([legacyBrowserSpace.profileKey, work.profileKey]);
  expect(browserHubDefaultProfileKey(read)).toBe(legacyBrowserSpace.profileKey);
  // The next save opens a Space for it again (the original 「기본」 gets its original Space back), so the file takes it.
  const kept = keepBrowserHubDefaultProfile(read, legacyBrowserSpace.profileKey, '기본', '스페이스')!;
  expect(kept.spaces[0]).toEqual(legacyBrowserSpace);
  const added = newBrowserHubProfileKey();
  const addedDefault = keepBrowserHubDefaultProfile({profiles: [{profileKey: added, profileName: '내 기본'}, work], spaces: [layout.spaces[1]!], defaultProfileKey: added}, added, '내 기본', '스페이스')!;
  expect(addedDefault.spaces[0]!.profileKey).toBe(added);
  expect(addedDefault.spaces[0]!.name).toBe('스페이스 2'); // names are unique across profiles
  expect(keepBrowserHubDefaultProfile(layout, legacyBrowserSpace.profileKey, '기본', '스페이스')).toBe(layout);
  const appData = tempAppData(), store = createBrowserHubProfileStore(appData);
  expect(store.write(browserHubLayoutRecord({...layout, spaces: [...layout.spaces, second]}), null).state).toBe('saved');
  expect(store.write(browserHubLayoutRecord(kept), 1).state).toBe('saved');
  // Even the raced layout itself is not refused: the default profile is still in it.
  expect(store.write(raced, 2).state).toBe('saved');
  expect(store.read().state).toBe('ok');
});

test('leftover folders are sorted by last change before the 64 cap, and the cut is reported', () => {
  const appData = tempAppData(), root = join(appData, WORKROOM_BROWSER_DATA_DIR), layout = sampleLayout();
  const keys = Array.from({length: 70}, () => newBrowserHubProfileKey());
  keys.forEach((key, index) => {
    mkdirSync(join(root, key), {recursive: true});
    const at = new Date(Date.UTC(2026, 0, 1) + index * 86_400_000);
    utimesSync(join(root, key), at, at);
  });
  const {orphans, truncated} = scanBrowserHubOrphanFolders(appData, layout);
  expect(truncated).toBe(true);
  expect(orphans).toHaveLength(64);
  // The 64 newest, newest first — whatever their names sort as.
  expect(orphans.map(orphan => orphan.profileKey)).toEqual(keys.slice(6).reverse());
  expect(scanBrowserHubOrphans(appData, layout)).toEqual(orphans);
  const store = createBrowserHubProfileStore(appData);
  const saved = store.write(browserHubLayoutRecord(layout), null);
  expect(saved.state === 'saved' && saved.orphansTruncated).toBe(true);
  const read = store.read();
  expect(read.state === 'ok' && read.orphansTruncated).toBe(true);
  rmSync(join(root, keys[0]!), {recursive: true});
  expect(scanBrowserHubOrphanFolders(appData, layout).truncated).toBe(true);
  for (const key of keys.slice(0, 7)) rmSync(join(root, key), {recursive: true, force: true});
  const fits = store.read();
  expect(fits.state === 'ok' && fits.orphans.length).toBe(63);
  expect(fits.state === 'ok' && 'orphansTruncated' in fits).toBe(false);
});

test('a device merge applied to the cache is written to the file, not adopted over at the next read', async () => {
  const appData = tempAppData(), storage = memoryStorage();
  writeBrowserHubLayout(storage, sampleLayout());
  const host = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, host.request)).state).toBe('ok');
  const snapshot = captureBrowserDeviceLayout(storage);
  const incomingKey = newBrowserHubProfileKey(), incoming = makeBrowserHubSpace(incomingKey, '다른 Mac', '스페이스 9')!;
  const local = browserDeviceLayout(snapshot.layout);
  const merged = {...local, profiles: [...local.profiles, {profileKey: incomingKey, profileName: '다른 Mac'}], spaces: [...local.spaces, {id: incoming.id, profileKey: incomingKey, name: incoming.name}]};
  applyBrowserDeviceLayout(storage, snapshot, merged);
  expect(readBrowserHubPending(storage)).toEqual({base: 1});
  // A new window (or a restart) reads the file: the merge is written, not replaced by the older file.
  resetBrowserHubSyncForTest(storage);
  const next = hostFor(appData);
  expect(await hydrateBrowserHubLayout(storage, next.request)).toMatchObject({state: 'ok', pushed: true});
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && file.layout.spaces.some(space => space.id === incoming.id)).toBe(true);
});

// ── 2026-12-12 second review ───────────────────────────────────────────────────────────────────────────────────────────────

/** A request whose next call of `operation` waits until `release` is called (the rest go straight to the host). */
const holdNext = (request: (body: WorkroomBrowserRequest) => Promise<unknown>, operation: string) => {
  const gate = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
  let held = false;
  const wrapped = async (body: WorkroomBrowserRequest) => {
    if (!held && body.operation === operation) { held = true; reached.resolve(); await gate.promise; }
    return request(body);
  };
  return {request: wrapped as Parameters<typeof hydrateBrowserHubLayout>[1], reached: reached.promise, release: () => gate.resolve()};
};

test('a change made while a retry read is out is written, never adopted over by that read', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  const host = hostFor(appData), hold = holdNext(host.request, 'hub-profiles');
  // The retry read is out; the panel is not locked, and the person adds a profile.
  const reading = hydrateBrowserHubLayout(storage, hold.request);
  await hold.reached;
  const added = addProfile(storage, '읽는 중 추가');
  const pushing = pushBrowserHubLayout(storage, hold.request);
  // Marked at once, before the push waits behind the read.
  expect(readBrowserHubPending(storage)).toEqual({base: 1});
  hold.release();
  expect(await reading).toMatchObject({state: 'ok', pushed: true});
  expect(await pushing).toBe('saved');
  expect(readBrowserHubLayout(storage).profiles.some(profile => profile.profileKey === added)).toBe(true);
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && file.layout.profiles.some(profile => profile.profileKey === added)).toBe(true);
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('a change made while a write is out stays in the cache and is written next', async () => {
  const appData = tempAppData(), storage = memoryStorage();
  writeBrowserHubLayout(storage, sampleLayout());
  const host = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, host.request)).state).toBe('ok');
  const first = addProfile(storage, '첫째');
  const hold = holdNext(host.request, 'hub-profiles-save');
  const pushingFirst = pushBrowserHubLayout(storage, hold.request);
  await hold.reached;
  const second = addProfile(storage, '둘째');
  const pushingSecond = pushBrowserHubLayout(storage, hold.request);
  hold.release();
  expect(await pushingFirst).toBe('saved');
  // The first answer did not put its (older) list over the second change.
  expect(readBrowserHubLayout(storage).profiles.some(profile => profile.profileKey === second)).toBe(true);
  expect(await pushingSecond).toBe('saved');
  const file = createBrowserHubProfileStore(appData).read();
  expect(file.state === 'ok' && [first, second].every(key => file.layout.profiles.some(profile => profile.profileKey === key))).toBe(true);
  expect(file.state === 'ok' && file.revision).toBe(3);
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('a push that conflicts with the same list another window already wrote is saved, not 「changed」', async () => {
  const appData = tempAppData(), storage = memoryStorage();
  writeBrowserHubLayout(storage, sampleLayout());
  const host = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, host.request)).state).toBe('ok');
  addProfile(storage, '같은 목록');
  // Another window read the shared cache and wrote it first.
  const store = createBrowserHubProfileStore(appData);
  expect(store.write(browserHubLayoutRecord(readBrowserHubLayout(storage)), 1).state).toBe('saved');
  expect(await pushBrowserHubLayout(storage, host.request)).toBe('saved');
  expect(storage.getItem(BROWSER_HUB_FILE_REVISION_KEY)).toBe('2');
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('a cleared WebView\'s change has no known base: 「다시 저장」 merges it and never drops the saved profiles', async () => {
  const appData = tempAppData();
  const saved = sampleLayout(), work = saved.profiles[1]!.profileKey;
  expect(createBrowserHubProfileStore(appData).write(browserHubLayoutRecord(saved), null).state).toBe('saved');
  // A cleared WebView: no cache, no revision. The sidecar is not up yet, and the person adds a profile to the defaults.
  const storage = memoryStorage();
  expect(await hydrateBrowserHubLayout(storage, async () => { throw Error('down'); })).toEqual({state: 'unavailable', orphans: []});
  const mine = addProfile(storage, '새것');
  expect(await pushBrowserHubLayout(storage, async () => { throw Error('down'); })).toBe('skipped');
  expect(readBrowserHubPending(storage)).toEqual({base: null});
  const {request} = hostFor(appData);
  const diverged = await hydrateBrowserHubLayout(storage, request);
  expect(diverged).toMatchObject({state: 'diverged', baseUnknown: true});
  expect(diverged.dropped).toBeUndefined();
  expect(await resolveBrowserHubDivergence(storage, request, 'keep-local')).toMatchObject({state: 'ok', pushed: true, changed: true});
  const file = createBrowserHubProfileStore(appData).read();
  if (file.state !== 'ok') throw Error('expected ok');
  expect(file.layout.profiles.map(profile => profile.profileKey).sort()).toEqual([legacyBrowserSpace.profileKey, work, mine].sort());
  expect(file.layout.spaces.filter(space => space.id === legacyBrowserSpace.id)).toHaveLength(1);
  expect(readBrowserHubLayout(storage).profiles.map(profile => profile.profileKey).sort()).toEqual([legacyBrowserSpace.profileKey, work, mine].sort());
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('the merge only adds: the file\'s names, Spaces and default stay as they are', () => {
  const file = sampleLayout(), work = file.profiles[1]!;
  const renamed = {...file, defaultProfileKey: legacyBrowserSpace.profileKey};
  const extraKey = newBrowserHubProfileKey(), extra = makeBrowserHubSpace(extraKey, '추가', '추가 1')!;
  const local: BrowserHubLayout = {profiles: [{profileKey: legacyBrowserSpace.profileKey, profileName: '다른 이름'}, {profileKey: extraKey, profileName: '추가'}],
    spaces: [{...legacyBrowserSpace, profileName: '다른 이름'}, extra]};
  const merged = mergeBrowserHubAdditions(renamed, local);
  expect(merged.defaultProfileKey).toBe(legacyBrowserSpace.profileKey);
  expect(merged.profiles.map(profile => profile.profileName)).toEqual(['기본', work.profileName, '추가']);
  expect(merged.spaces.map(space => space.id)).toEqual([...file.spaces.map(space => space.id), extra.id]);
});

test('「다시 저장」 names the saved profiles it would take out of the list', async () => {
  const appData = tempAppData();
  const {storage, layout} = await unsyncedWindow(appData);
  const work = layout.profiles[1]!;
  // This window closed 「업무」 while the file could not be read; another window then changed the file.
  const latest = readBrowserHubLayout(storage);
  writeBrowserHubLayout(storage, {...latest, profiles: latest.profiles.filter(p => p.profileKey !== work.profileKey), spaces: latest.spaces.filter(s => s.profileKey !== work.profileKey)});
  await pushBrowserHubLayout(storage, async () => ({success: true as const}));
  const store = createBrowserHubProfileStore(appData), current = store.read();
  if (current.state !== 'ok') throw Error('expected ok');
  expect(store.write(browserHubLayoutRecord({...current.layout, profiles: current.layout.profiles.map(p => p.profileKey === legacyBrowserSpace.profileKey ? {...p, profileName: '홈'} : p)}), 1).state).toBe('saved');
  const result = await hydrateBrowserHubLayout(storage, hostFor(appData).request);
  expect(result).toMatchObject({state: 'diverged', dropped: ['업무']});
  expect(result.baseUnknown).toBeUndefined();
});

test('a pending list the file refuses is offered only as 「파일 내용으로 바꾸기」, never retried as the same refusal', async () => {
  const appData = tempAppData();
  const {storage, layout} = await unsyncedWindow(appData);
  // A list without the file's default profile (an older build's change): the file refuses it.
  const work = layout.spaces[1]!;
  storage.setItem(BROWSER_HUB_LAYOUT_KEY, JSON.stringify({profiles: [{profileKey: work.profileKey, profileName: work.profileName}], spaces: [{id: work.id, profileKey: work.profileKey, name: work.name}]}));
  await pushBrowserHubLayout(storage, async () => ({success: true as const}));
  const {request} = hostFor(appData);
  expect(await hydrateBrowserHubLayout(storage, request)).toMatchObject({state: 'diverged', rejected: true});
  expect(await resolveBrowserHubDivergence(storage, request, 'keep-local')).toMatchObject({state: 'diverged', rejected: true});
  expect((createBrowserHubProfileStore(appData).read() as {revision: number}).revision).toBe(1);
  expect(await resolveBrowserHubDivergence(storage, request, 'use-file')).toMatchObject({state: 'ok'});
  expect(readBrowserHubPending(storage)).toBeNull();
});

test('「파일 내용으로 바꾸기」 does not drop a change made while its read was out', async () => {
  const appData = tempAppData();
  const {storage} = await unsyncedWindow(appData);
  addProfile(storage, '먼저');
  await pushBrowserHubLayout(storage, async () => ({success: true as const}));
  const store = createBrowserHubProfileStore(appData), current = store.read();
  if (current.state !== 'ok') throw Error('expected ok');
  expect(store.write(browserHubLayoutRecord(current.layout), 1).state).toBe('saved');
  const host = hostFor(appData);
  expect((await hydrateBrowserHubLayout(storage, host.request)).state).toBe('diverged');
  const hold = holdNext(host.request, 'hub-profiles');
  const choosing = resolveBrowserHubDivergence(storage, hold.request, 'use-file');
  await hold.reached;
  const later = addProfile(storage, '나중');
  hold.release();
  expect((await choosing).state).toBe('diverged');
  expect(readBrowserHubLayout(storage).profiles.some(profile => profile.profileKey === later)).toBe(true);
});
