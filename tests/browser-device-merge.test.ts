import {expect, test} from 'bun:test';
import {
  applyBrowserDeviceLayout,
  browserDeviceConflictKey,
  browserDeviceLayout,
  captureBrowserDeviceLayout,
  parseBrowserDeviceLayout,
  prepareBrowserDeviceMerge,
  resolveBrowserDeviceMerge,
} from '../src/browserDeviceMerge';
import {
  browserHubSpaceSession,
  readBrowserHubLayout,
  writeBrowserHubLayout,
  type BrowserHubLayout,
  type BrowserHubSpace,
} from '../src/browserHubSpaces';

const profileA = `hub-profile-${'a'.repeat(32)}`;
const profileB = `hub-profile-${'b'.repeat(32)}`;

function space(number: number, profileKey = profileA, profileName = 'Personal', name = String(number)): BrowserHubSpace {
  return {id: browserHubSpaceSession(profileKey, number.toString(16).padStart(32, '0'))!, profileKey, profileName, name};
}

function layout(...spaces: BrowserHubSpace[]): BrowserHubLayout {
  const profiles = new Map(spaces.map(({profileKey, profileName}) => [profileKey, {profileKey, profileName}]));
  return {profiles: [...profiles.values()], spaces};
}

function storage(initial: BrowserHubLayout) {
  const values = new Map<string, string>();
  const local = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  writeBrowserHubLayout(local, initial);
  return local;
}

test('A and B gain the union once, in either direction, while local Chrome links stay local', () => {
  const originalA = layout(space(1), space(2), space(3), space(6, 'chrome-linked-1', 'Chrome A'));
  const originalB = layout(space(3), space(4, profileB, 'Work'), space(5, profileB, 'Work'),
    space(6, 'chrome-linked-1', 'Chrome B'));
  const a = storage(originalA), b = storage(originalB);
  const outgoingA = browserDeviceLayout(originalA), outgoingB = browserDeviceLayout(originalB);
  expect(JSON.stringify(outgoingA)).not.toContain('chrome-linked');
  expect(JSON.stringify(outgoingB)).not.toContain('Chrome B');

  const merged = resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(outgoingA, outgoingB));
  expect(resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(outgoingB, outgoingA))).toEqual(merged);
  applyBrowserDeviceLayout(a, captureBrowserDeviceLayout(a), merged);
  applyBrowserDeviceLayout(b, captureBrowserDeviceLayout(b), merged);

  for (const device of [a,b]) {
    const applied = readBrowserHubLayout(device);
    expect(applied.spaces.map(entry => entry.name).sort()).toEqual(['1','2','3','4','5','6']);
    expect(resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(browserDeviceLayout(applied), merged))).toEqual(merged);
  }
  expect(readBrowserHubLayout(a).profiles.find(entry => entry.profileKey === 'chrome-linked-1')?.profileName).toBe('Chrome A');
  expect(readBrowserHubLayout(b).profiles.find(entry => entry.profileKey === 'chrome-linked-1')?.profileName).toBe('Chrome B');
});

test('conflicting edits are both presented and require an explicit valid choice', () => {
  const first = browserDeviceLayout(layout(space(3, profileA, 'Home', 'Travel')));
  const second = browserDeviceLayout(layout(space(3, profileA, 'Personal', 'Trips')));
  const plan = prepareBrowserDeviceMerge(first, second);
  expect(plan.conflicts).toEqual([
    {kind: 'profile', id: profileA, names: ['Home','Personal']},
    {kind: 'space', id: first.spaces[0]!.id, names: ['Travel','Trips']},
  ]);
  expect(() => resolveBrowserDeviceMerge(plan)).toThrow('unresolved');
  const chosen = new Map(plan.conflicts.map(conflict => [browserDeviceConflictKey(conflict), conflict.names[1]]));
  const result = resolveBrowserDeviceMerge(plan, chosen);
  expect(result).toEqual(second);
  chosen.set(`profile:${profileA}`, 'Unknown');
  expect(() => resolveBrowserDeviceMerge(plan, chosen)).toThrow('valid choice');
});

test('a local edit made during review blocks the write and can be included by reviewing again', () => {
  const before = layout(space(1), space(2));
  const a = storage(before);
  const snapshot = captureBrowserDeviceLayout(a);
  const peer = browserDeviceLayout(layout(space(3)));
  const preview = resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(browserDeviceLayout(before), peer));
  const edited = layout(space(1), space(2), space(4));
  writeBrowserHubLayout(a, edited);
  expect(() => applyBrowserDeviceLayout(a, snapshot, preview)).toThrow('changed after review');
  expect(readBrowserHubLayout(a)).toEqual(edited);
  expect(() => applyBrowserDeviceLayout(a, captureBrowserDeviceLayout(a), preview)).toThrow('omitted a local Space');
  const revised = resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(browserDeviceLayout(edited), peer));
  expect(applyBrowserDeviceLayout(a, captureBrowserDeviceLayout(a), revised).spaces.map(entry => entry.name).sort()).toEqual(['1','2','3','4']);
});

test('rejects a foreign profile binding, linked accounts, duplicates, and overflow without truncation', () => {
  const ordinary = browserDeviceLayout(layout(space(1), space(2, profileB, 'Work')));
  expect(() => parseBrowserDeviceLayout({...ordinary, spaces: [{...ordinary.spaces[0], profileKey: profileB}]})).toThrow();
  expect(() => parseBrowserDeviceLayout({...ordinary, spaces: [ordinary.spaces[0], ordinary.spaces[0]]})).toThrow();
  const linked = layout(space(1, 'chrome-linked-1'));
  expect(() => parseBrowserDeviceLayout({version: 1, ...linked})).toThrow();
  const left = browserDeviceLayout(layout(...Array.from({length: 64}, (_, i) => space(i))));
  const right = browserDeviceLayout(layout(space(64)));
  expect(() => prepareBrowserDeviceMerge(left, right)).toThrow('Space limit');
  expect(() => prepareBrowserDeviceMerge(left, left, 1)).toThrow('Space limit');
});

test('two independent IDs with the same name are both kept', () => {
  const a = browserDeviceLayout(layout(space(1, profileA, 'Personal', 'Travel')));
  const b = browserDeviceLayout(layout(space(2, profileA, 'Personal', 'Travel')));
  const merged = resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(a,b));
  expect(merged.spaces.map(entry => entry.id)).toEqual([a.spaces[0]!.id,b.spaces[0]!.id]);
});

test('legacy layout previews can apply, while incomplete local reads cannot replace existing entries', () => {
  const legacy = JSON.stringify([space(1)]);
  const values = new Map([['agentstoz:browser-spaces:v1',legacy]]);
  const local = {getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>void values.set(key,value)};
  const snapshot = captureBrowserDeviceLayout(local);
  const peer = browserDeviceLayout(layout(space(2)));
  const merged = resolveBrowserDeviceMerge(prepareBrowserDeviceMerge(browserDeviceLayout(snapshot.layout), peer));
  expect(applyBrowserDeviceLayout(local, snapshot, merged).spaces).toHaveLength(3);
  const key = 'agentstoz:browser-spaces:v2';
  const malformed = JSON.stringify({profiles:layout(space(1)).profiles, spaces:[space(1), {id:'unreadable'}]});
  values.set(key, malformed);
  expect(() => captureBrowserDeviceLayout(local)).toThrow('could not be read');
  expect(values.get(key)).toBe(malformed);
});
