import {describe, expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {MobileWorkspacePanel} from '../src/MobileWorkspacePanel';
import {
  RECORD_PROJECTS_FROM_CACHE,
  REMOTE_PROJECT_OPTIONS_MAX,
  forgetRemoteProjectOptions,
  readRemoteProjectOptions,
  rememberRemoteProjectOptions,
  remoteProjectListProgress,
  remoteProjectOptionsForPicker,
  remoteProjectOptionsStorageKey,
} from '../src/remoteProjectOptionsCache';

// QA 2026-11-10 (M2): after a cold launch 기록 › 내가 한 말 showed only 「프로젝트 선택」 for 2.9 s (median) until the Mac's
// first project page arrived. The phone now offers the last list it saw for that Mac at once, then the live one.

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  const writes: string[] = [];
  return {
    map,
    writes,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { writes.push(key); map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

const ROOT = join(import.meta.dir, '..');
const A = {controlId: 'c-a', name: 'AgentsToZ_byCS', kind: 'main' as const};
const B = {controlId: 'c-b', name: 'ShadowLoop'};
const C = {controlId: 'c-c', name: 'song-app'};

describe('remoteProjectOptionsCache', () => {
  test('remembers what the Mac sent per host and reads it back on the next launch', () => {
    const storage = memoryStorage();
    rememberRemoteProjectOptions(storage, 'host-1', [A, B], true);
    expect(readRemoteProjectOptions(storage, 'host-1')).toEqual([A, B]);
    expect(readRemoteProjectOptions(storage, 'host-2')).toEqual([]);
    // Only what the picker shows is kept.
    expect(JSON.parse(storage.map.get(remoteProjectOptionsStorageKey('host-1'))!)).toEqual([
      {controlId: 'c-a', name: 'AgentsToZ_byCS', kind: 'main'},
      {controlId: 'c-b', name: 'ShadowLoop'},
    ]);
  });

  test('a partial page keeps the remembered rest; a complete list replaces it', () => {
    const storage = memoryStorage();
    rememberRemoteProjectOptions(storage, 'host-1', [A, B, C], true);
    rememberRemoteProjectOptions(storage, 'host-1', [{controlId: 'c-a2', name: 'AgentsToZ_byCS'}], false);
    expect(readRemoteProjectOptions(storage, 'host-1').map(option => option.controlId)).toEqual(['c-a2', 'c-b', 'c-c']);
    rememberRemoteProjectOptions(storage, 'host-1', [B], true);
    expect(readRemoteProjectOptions(storage, 'host-1')).toEqual([B]);
  });

  test('writes only on change and an authenticated empty catalog clears remembered projects', () => {
    const storage = memoryStorage();
    rememberRemoteProjectOptions(storage, 'host-1', [A], true);
    rememberRemoteProjectOptions(storage, 'host-1', [A], true);
    rememberRemoteProjectOptions(storage, 'host-1', [], false);
    expect(storage.writes.length).toBe(1);
    expect(readRemoteProjectOptions(storage, 'host-1')).toEqual([A]);
    expect(remoteProjectOptionsForPicker([], [A], true)).toEqual({options: [], fromCache: false});
    rememberRemoteProjectOptions(storage, 'host-1', [], true);
    expect(readRemoteProjectOptions(storage, 'host-1')).toEqual([]);
  });

  test('unreadable, malformed or refused storage yields nothing and never throws', () => {
    expect(readRemoteProjectOptions(null, 'host-1')).toEqual([]);
    expect(readRemoteProjectOptions(memoryStorage(), null)).toEqual([]);
    expect(readRemoteProjectOptions(memoryStorage({[remoteProjectOptionsStorageKey('h')]: '{not json'}), 'h')).toEqual([]);
    expect(readRemoteProjectOptions(memoryStorage({[remoteProjectOptionsStorageKey('h')]: JSON.stringify([
      {controlId: '', name: 'x'}, {controlId: 'ok', name: '  '}, {controlId: 'dup', name: 'one'}, {controlId: 'dup', name: 'two'},
      {controlId: 'k', name: 'kinded', kind: 'weird'}, 'text', null, [],
    ])}), 'h')).toEqual([{controlId: 'dup', name: 'one'}, {controlId: 'k', name: 'kinded'}]);
    const refusing = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => { throw new Error('SecurityError'); },
    };
    expect(readRemoteProjectOptions(refusing, 'h')).toEqual([]);
    expect(() => rememberRemoteProjectOptions(refusing, 'h', [A], true)).not.toThrow();
    expect(() => forgetRemoteProjectOptions(refusing, 'h')).not.toThrow();
  });

  test('is bounded', () => {
    const storage = memoryStorage();
    const many = Array.from({length: REMOTE_PROJECT_OPTIONS_MAX + 40}, (_, index) => ({controlId: `c-${index}`, name: `p-${index}`}));
    rememberRemoteProjectOptions(storage, 'h', many, true);
    expect(readRemoteProjectOptions(storage, 'h').length).toBe(REMOTE_PROJECT_OPTIONS_MAX);
  });

  test('forgetting a host removes only that host', () => {
    const storage = memoryStorage();
    rememberRemoteProjectOptions(storage, 'host-1', [A], true);
    rememberRemoteProjectOptions(storage, 'host-2', [B], true);
    forgetRemoteProjectOptions(storage, 'host-1');
    expect(readRemoteProjectOptions(storage, 'host-1')).toEqual([]);
    expect(readRemoteProjectOptions(storage, 'host-2')).toEqual([B]);
  });

  test('the picker: remembered entries before the Mac answers, the live list once it is complete', () => {
    expect(remoteProjectOptionsForPicker([], [A, B], false)).toEqual({options: [A, B], fromCache: true});
    expect(remoteProjectOptionsForPicker([], [], false)).toEqual({options: [], fromCache: false});
    // While paging: live first, then remembered ones not already listed under the same id or name.
    expect(remoteProjectOptionsForPicker([{controlId: 'new-a', name: A.name}], [A, B], false)).toEqual({
      options: [{controlId: 'new-a', name: A.name}, B],
      fromCache: true,
    });
    expect(remoteProjectOptionsForPicker([A, B], [A, B], false)).toEqual({options: [A, B], fromCache: false});
    // Complete: the live list alone, even when the remembered one had more.
    expect(remoteProjectOptionsForPicker([B], [A, B, C], true)).toEqual({options: [B], fromCache: false});
  });
});

describe('기록 › 내가 한 말 offers the remembered list and says so', () => {
  const transport = async () => { throw new Error('not used'); };
  test('the picker lists remembered projects with the note under it', () => {
    const {options, fromCache} = remoteProjectOptionsForPicker([], [A, B], false);
    const html = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={options} projectsNote={fromCache ? RECORD_PROJECTS_FROM_CACHE : undefined}
      available online transport={transport} onDraft={() => undefined}/>);
    expect(html).toContain('<option value="c-a">AgentsToZ_byCS</option>');
    expect(html).toContain('<option value="c-b">ShadowLoop</option>');
    expect(html).toContain('data-testid="mobile-workspace-projects-note"');
    expect(html).toContain(RECORD_PROJECTS_FROM_CACHE);
  });
  test('no note once the Mac\'s own list is shown', () => {
    const html = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={[A]} available online transport={transport} onDraft={() => undefined}/>);
    expect(html).not.toContain('mobile-workspace-projects-note');
  });

  // build 2726 QA (R4): in 2 of 10 runs the picker held 39 (or 19) of 160 projects with no note. With nothing remembered to add
  // (first connection, cleared storage, or a remembered list the live pages already cover) the picker is the Mac's partial list
  // alone, and the remembered-list note cannot say anything. The Mac's own progress is said under every picker now.
  test('a partial live list with nothing remembered to add says it is partial, in the projects tab’s words', () => {
    const live = Array.from({length: 39}, (_, index) => ({controlId: `c-${index}`, name: `p-${index}`}));
    const picker = remoteProjectOptionsForPicker(live, [], false);
    expect(picker).toEqual({options: live, fromCache: false});
    const loading = remoteProjectListProgress({received: 39, total: 160, complete: false, loading: true});
    expect(loading).toBe('전체 프로젝트 불러오는 중 · 39/160');
    const html = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={picker.options} projectsProgress={loading}
      projectsNote={picker.fromCache ? RECORD_PROJECTS_FROM_CACHE : undefined} available online transport={transport} onDraft={() => undefined}/>);
    expect(html).toContain('<p role="status" data-testid="mobile-workspace-projects-progress">전체 프로젝트 불러오는 중 · 39/160</p>');
    expect(html).not.toContain('mobile-workspace-projects-note');
    // The sweep stopped (its retries spent): what arrived, and that the rest has not.
    expect(remoteProjectListProgress({received: 39, total: 160, complete: false, loading: false})).toBe('프로젝트 39 / 160개 받음 · 나머지는 아직 받지 못했습니다');
    // A total that is not above what arrived is out of date while more pages exist: no guessed total.
    expect(remoteProjectListProgress({received: 40, total: 40, complete: false, loading: false})).toBe('프로젝트 40개 받음 · 나머지는 아직 받지 못했습니다');
    expect(remoteProjectListProgress({received: 40, total: 12, complete: false, loading: true})).toBe('전체 프로젝트 불러오는 중 · 40개 받음');
    // Complete, or nothing yet (the empty picker or the remembered-list note says that): no line.
    expect(remoteProjectListProgress({received: 160, total: 160, complete: true, loading: false})).toBeUndefined();
    expect(remoteProjectListProgress({received: 0, total: 160, complete: false, loading: true})).toBeUndefined();
    const done = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={live} available online transport={transport} onDraft={() => undefined}/>);
    expect(done).not.toContain('mobile-workspace-projects-progress');
    const stalled = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={live}
      projectsProgress="나머지는 아직 받지 못했습니다" onProjectsRetry={() => undefined}
      available online transport={transport} onDraft={() => undefined}/>);
    expect(stalled).toContain('프로젝트 목록 다시 받기');
  });

  test('the portal feeds 기록 from the cache, keyed on content, and forgets it with the host', () => {
    const source = readFileSync(join(ROOT, 'src/remote-control-portal-main.tsx'), 'utf8');
    expect(source).toContain("projects={mode==='records'?recordProjectOptions.options:status.projects}");
    expect(source).toContain("projectsNote={mode==='records'&&recordProjectOptions.fromCache?RECORD_PROJECTS_FROM_CACHE:undefined}");
    expect(source).toMatch(/const forgetHostLocally = async \(hostId: string\) => \{\s*changedDuringVaultRead\.current\?\.add\(hostId\);\s*manager\.forget\(hostId\);\s*forgetRemoteProjectOptions\(remoteProjectOptionsStorage\(\), hostId\);/);
    // Never an effect on `status.projects` itself: a new array arrives with every status poll (the `list` storm).
    expect(source).toContain('[selectedHostId, liveProjectOptionsKey, liveProjectsComplete]');
    expect(source).toContain('[liveProjectOptionsKey, liveProjectsComplete, cachedProjectOptions, selectedHostId]');
  });
});
