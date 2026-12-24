import {expect, test} from 'bun:test';
import {browserSpaceSummary, parseBrowserAgentRequest, parseWorkroomBrowserRequest, type BrowserWorkspace} from '../src/workroomBrowserProtocol';
import {browserSpaceAction, browserSpaceName} from '../src/BrowserSpacesOverview';
import {BROWSER_HUB_TARGET} from '../src/browserHub';
import {browserKeychainOutcome, GOOGLE_PASSWORD_IMPORT_URL} from '../src/BrowserHubAccess';

const workspace = (over: Partial<BrowserWorkspace> = {}): BrowserWorkspace => ({
  id: 'w1', sessionId: 's1', targetId: 'project-a', profileId: 'owned:s1', profileName: 'Chromium', source: 'owned',
  page: {id: 'p1', title: 'Console', url: 'https://console.example.com/a?b=1'}, tabs: [{id: 'p1', title: 'Console', url: 'https://console.example.com/a?b=1'}, {id: 'p2', title: 'Docs', url: 'https://docs.example.com'}],
  owner: 'agent', epoch: 1, observation: null, connection: 'connected', profileVerification: 'user-confirmed', ...over,
} as BrowserWorkspace);

test('the Space overview is a person-only request with no arguments', () => {
  expect(parseWorkroomBrowserRequest({operation: 'spaces'})).toEqual({operation: 'spaces'});
  expect(() => parseWorkroomBrowserRequest({operation: 'spaces', sessionId: 's1'})).toThrow();
  // No AI can list every Workroom's Space: the agent request never accepts it.
  expect(() => parseBrowserAgentRequest({operation: 'spaces'})).toThrow();
});

test('a Space summary keeps who drives it and what it shows, never a non-web address', () => {
  expect(browserSpaceSummary(workspace())).toEqual({
    id: 'w1', sessionId: 's1', targetId: 'project-a', source: 'owned', profileName: 'Chromium', owner: 'agent', connection: 'connected',
    title: 'Console', url: 'https://console.example.com/a?b=1', tabs: 2, waiting: null,
  });
  const waiting = browserSpaceSummary(workspace({waiting: {reason: 'login', at: 1, note: 'secret note'}, page: {id: 'p', title: 'x'.repeat(300), url: 'file:///etc/passwd'}, tabs: undefined}));
  expect(waiting.waiting).toBe('login');
  expect(waiting.url).toBeNull();
  expect(waiting.title.length).toBe(200);
  expect(waiting.tabs).toBe(1);
  expect(JSON.stringify(waiting)).not.toContain('secret note');
  expect(browserSpaceSummary(workspace({page: null, tabs: [], source: undefined})).source).toBe('chrome');
});

test('the person takes an AI Space and returns a held one; a disconnected Space offers nothing', () => {
  expect(browserSpaceAction({owner: 'agent', connection: 'connected'})).toBe('take');
  expect(browserSpaceAction({owner: 'observing', connection: 'connected'})).toBe('take');
  expect(browserSpaceAction({owner: 'human', connection: 'connected'})).toBe('resume');
  expect(browserSpaceAction({owner: 'human', connection: 'connected', targetId: BROWSER_HUB_TARGET})).toBeNull();
  expect(browserSpaceAction({owner: 'agent', connection: 'connected', targetId: BROWSER_HUB_TARGET})).toBe('take');
  expect(browserSpaceAction({owner: 'taking', connection: 'connected'})).toBeNull();
  expect(browserSpaceAction({owner: 'agent', connection: 'disconnected'})).toBeNull();
  const names = {hub: 'mine', unknown: '?'};
  expect(browserSpaceName({targetId: BROWSER_HUB_TARGET}, [], names)).toBe('mine');
  expect(browserSpaceName({targetId: 'project-a'}, [{targetId: 'project-a', label: 'Alpha'}], names)).toBe('Alpha');
  expect(browserSpaceName({targetId: 'gone'}, [], names)).toBe('?');
});

test('a keychain save names the imports it prepared and opens Google only when its file exists', () => {
  expect(browserKeychainOutcome('saved')).toEqual({notice: 'saved', google: false, imports: false});
  expect(browserKeychainOutcome('saved-apple')).toEqual({notice: 'savedApple', google: false, imports: true});
  expect(browserKeychainOutcome('saved-google')).toEqual({notice: 'savedGoogle', google: true, imports: true});
  expect(browserKeychainOutcome('saved-apple-google')).toEqual({notice: 'savedBoth', google: true, imports: true});
  expect(browserKeychainOutcome('saved-export-failed')).toEqual({notice: 'savedExportFailed', google: false, imports: false});
  expect(browserKeychainOutcome('expired')).toEqual({notice: 'expired', google: false, imports: false});
  expect(browserKeychainOutcome('focus-lost')).toEqual({notice: 'focusLost', google: false, imports: false});
  expect(browserKeychainOutcome('cancelled')).toEqual({notice: 'cancelled', google: false, imports: false});
  expect(browserKeychainOutcome('purged')).toEqual({notice: 'purged', google: false, imports: false});
  expect(new URL(GOOGLE_PASSWORD_IMPORT_URL).host).toBe('passwords.google.com');
});

test('the activity list shows a tab count only for a real number, never 「탭 [object Object]개」', async () => {
  const {browserSpaceTabCount} = await import('../src/BrowserSpacesOverview');
  expect(browserSpaceTabCount(3)).toBe(3);
  expect(browserSpaceTabCount(0)).toBe(0);
  for (const bad of [[{id: 'p'}], {}, null, undefined, Number.NaN, -1, '2']) expect(browserSpaceTabCount(bad)).toBeNull();
});
