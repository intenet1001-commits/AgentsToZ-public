import {describe, expect, test} from 'bun:test';
import {readProjectBrowserProfile, writeProjectBrowserProfile} from '../src/ProjectBrowserProfile';
import {browserHubSpaceForProfile, legacyBrowserSpace} from '../src/browserHubSpaces';
import {BROWSER_WINDOW_PROJECT_KEY, readBrowserWindowProject} from '../src/agentstozBrowserWindow';

describe('project browser preference', () => {
  const project = 'shorts-project';
  const profileKey = 'hub-profile-11111111111111111111111111111111';
  const profile = {profileKey, profileName: 'Shorts'};
  const layout = {profiles: [profile], spaces: []};

  test('binds to project and profile IDs and survives renaming', () => {
    const data = new Map<string, string>();
    const storage = {getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
      removeItem: (key: string) => { data.delete(key); }};
    writeProjectBrowserProfile(storage, project, profileKey, layout);
    expect(readProjectBrowserProfile(storage, project)).toBe(profileKey);
    expect(readProjectBrowserProfile(storage, 'another-project')).toBe('');
    writeProjectBrowserProfile(storage, project, profileKey, {...layout, profiles: [{...profile, profileName: 'YouTube'}]});
    expect(readProjectBrowserProfile(storage, project)).toBe(profileKey);
    expect(() => writeProjectBrowserProfile(storage, project, profileKey, {profiles: [], spaces: []})).toThrow();
    expect(browserHubSpaceForProfile(storage, [legacyBrowserSpace], profileKey)).toBeUndefined();
    writeProjectBrowserProfile(storage, project, '', layout);
    expect(readProjectBrowserProfile(storage, project)).toBe('');
  });

  test('a detached browser receives only a validated space and project pair', () => {
    const binding = {sessionId: legacyBrowserSpace.id, targetId: project};
    const read = (value: unknown) => readBrowserWindowProject({getItem: key => key===BROWSER_WINDOW_PROJECT_KEY ? JSON.stringify(value) : null});
    expect(read(binding)).toEqual({spaceId: binding.sessionId, projectId: project});
    expect(read(null)).toBeNull();
    expect(read({...binding, targetId: '/other/folder'})).toBeNull();
    expect(read({...binding, permission: 'approved'})).toBeNull();
  });
});
