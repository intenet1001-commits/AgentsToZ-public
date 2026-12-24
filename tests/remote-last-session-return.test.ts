/**
 * 「앱을 열면 보던 세션으로」 (2026-12-07, src/remoteLastSessionReturn.ts): an opt-in that takes a default Home open to 워크룸
 * when this phone had a session of the selected Mac open full screen. The check agrees with the Workroom's own w11 restore
 * (`openWorkroomSessionToRestore`) on every record shape, but never removes anything; the portal decides once per page,
 * keyed on the host id string only, and never over a push tap or anything the person pressed.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {
  PAST_CONVERSATIONS_SCROLL_FRAMES, RETURN_LAST_SESSION_KEY, hasFreshOpenWorkroomSession, readReturnLastSession, shouldReturnToLastSession, whenElementPresent,
  writeReturnLastSession,
} from '../src/remoteLastSessionReturn';
import {WORKROOM_OPEN_SESSION_TTL_MS, openWorkroomSessionToRestore, workroomOpenSessionKey} from '../src/workroomSessionView';
import {RETURN_LAST_SESSION_HINT, RETURN_LAST_SESSION_LABEL} from '../src/remoteControlScreenText';

class MemoryStorage {
  values = new Map<string, string>();
  removed: string[] = [];
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.removed.push(key); this.values.delete(key); }
}
const throwing = {getItem(): string | null { throw Error('blocked'); }, setItem() { throw Error('blocked'); }, removeItem() { throw Error('blocked'); }};
const NOW = Date.parse('2026-12-07T09:00:00.000Z');
const HOST = 'host-a';

describe('the setting', () => {
  test('off by default; only \'1\' is on; a write keeps it on this phone; blocked storage reads off and never throws', () => {
    const storage = new MemoryStorage();
    expect(readReturnLastSession(storage)).toBe(false);
    writeReturnLastSession(storage, true);
    expect(storage.getItem(RETURN_LAST_SESSION_KEY)).toBe('1');
    expect(readReturnLastSession(storage)).toBe(true);
    storage.setItem(RETURN_LAST_SESSION_KEY, 'true');
    expect(readReturnLastSession(storage)).toBe(false);
    writeReturnLastSession(storage, false);
    expect(storage.getItem(RETURN_LAST_SESSION_KEY)).toBeNull();
    expect(readReturnLastSession(throwing)).toBe(false);
    expect(() => writeReturnLastSession(throwing, true)).not.toThrow();
    expect(readReturnLastSession(null)).toBe(false);
    expect(RETURN_LAST_SESSION_KEY).toBe('agentstoz:return-last-session:v1');
  });
});

describe('hasFreshOpenWorkroomSession', () => {
  const records: [string, string | null][] = [
    ['missing', null],
    ['fresh', JSON.stringify({id: 'session-1', at: NOW - 60_000})],
    ['at the TTL', JSON.stringify({id: 'session-1', at: NOW - WORKROOM_OPEN_SESSION_TTL_MS})],
    ['past the TTL', JSON.stringify({id: 'session-1', at: NOW - WORKROOM_OPEN_SESSION_TTL_MS - 1})],
    ['a minute ahead (skew)', JSON.stringify({id: 'session-1', at: NOW + 60_000})],
    ['from the future', JSON.stringify({id: 'session-1', at: NOW + 60_001})],
    ['empty id', JSON.stringify({id: '', at: NOW})],
    ['numeric id', JSON.stringify({id: 7, at: NOW})],
    ['string time', JSON.stringify({id: 'session-1', at: String(NOW)})],
    ['an array', JSON.stringify(['session-1', NOW])],
    ['corrupt', '{"id":'],
  ];
  for (const [name, raw] of records) test(`agrees with the Workroom restore and removes nothing: ${name}`, () => {
    const mine = new MemoryStorage(), theirs = new MemoryStorage();
    if (raw !== null) { mine.setItem(workroomOpenSessionKey(HOST), raw); theirs.setItem(workroomOpenSessionKey(HOST), raw); }
    expect(hasFreshOpenWorkroomSession(mine, HOST, NOW)).toBe(openWorkroomSessionToRestore(theirs, HOST, NOW) !== null);
    expect(mine.removed).toEqual([]);
    expect(mine.getItem(workroomOpenSessionKey(HOST))).toBe(raw);
  });
  test('per Mac: another host\'s record does not count; blocked storage is no record', () => {
    const storage = new MemoryStorage();
    storage.setItem(workroomOpenSessionKey('host-b'), JSON.stringify({id: 'session-1', at: NOW}));
    expect(hasFreshOpenWorkroomSession(storage, HOST, NOW)).toBe(false);
    expect(hasFreshOpenWorkroomSession(storage, 'host-b', NOW)).toBe(true);
    expect(hasFreshOpenWorkroomSession(storage, '', NOW)).toBe(false);
    expect(hasFreshOpenWorkroomSession(throwing, HOST, NOW)).toBe(false);
    expect(hasFreshOpenWorkroomSession(null, HOST, NOW)).toBe(false);
  });
});

describe('shouldReturnToLastSession', () => {
  const yes = {enabled: true, explicitTab: false, currentTab: 'home', decided: false, hasRecord: true};
  test('only when on, a default Home open, not decided yet, with a record', () => {
    expect(shouldReturnToLastSession(yes)).toBe(true);
    expect(shouldReturnToLastSession({...yes, enabled: false})).toBe(false);
    expect(shouldReturnToLastSession({...yes, explicitTab: true})).toBe(false);
    expect(shouldReturnToLastSession({...yes, decided: true})).toBe(false);
    expect(shouldReturnToLastSession({...yes, hasRecord: false})).toBe(false);
    for (const tab of ['workroom', 'projects', 'records', 'bookmarks', 'usage']) expect(shouldReturnToLastSession({...yes, currentTab: tab})).toBe(false);
  });
});

describe('the portal wiring', () => {
  const portal = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  const effect = portal.slice(portal.indexOf('if(!selectedHostId||returnDecided.current)return;'));
  const body = effect.slice(0, effect.indexOf('},[selectedHostId]);') + '},[selectedHostId]);'.length);
  test('one effect, keyed on the host id string only, decides once at the first host whatever the outcome', () => {
    expect(body.length).toBeGreaterThan(40);
    expect(body).toMatch(/^if\(!selectedHostId\|\|returnDecided\.current\)return;\s*returnDecided\.current=true;/);
    expect(body.endsWith('},[selectedHostId]);')).toBe(true);
    expect(body).not.toMatch(/projects/);
    // It reads the panel's scope (the host id), and the navigation or entry since mount wins.
    expect(body).toContain('hasFreshOpenWorkroomSession(storage,selectedHostId,Date.now())');
    expect(body).toContain('decided:navigatedRef.current||terminalEntry!==null');
    expect(body).toContain('currentTab:workspaceTabRef.current');
    expect(body).toContain("setRemotePane('workroom');setTerminalOpen(true);navigateWorkspace('workroom');");
    // Only reads: the Workroom's own restore forgets the record.
    expect(body).not.toMatch(/forgetOpenWorkroomSession|removeItem/);
  });
  test('explicit tab: a history entry\'s tab or ?tab=, captured once at mount; every navigation marks the page as moved', () => {
    expect(portal).toContain("const [initialTabExplicit]=useState(()=>isWorkspaceTab(history.state?.workspaceTab)||!!new URLSearchParams(window.location.search).get('tab'));");
    const navigate = portal.slice(portal.indexOf('const navigateWorkspace = (tab: WorkspaceTab) => {'));
    expect(navigate.slice(0, 120)).toContain('navigatedRef.current=true;');
    const pop = portal.slice(portal.indexOf('const restore = (event: PopStateEvent) => {'));
    expect(pop.slice(0, 120)).toContain('navigatedRef.current=true;');
  });
  test('a push tap counts from the moment the controller takes it, not only once it set an entry (review 2026-12-07)', () => {
    // The controller's first notice (「…여는 중입니다」) comes before its identity read and list; the Mac is selected in between.
    const hook = portal.slice(portal.indexOf('useWorkroomPushTaps<AiTerminalSummary>({'));
    const deps = hook.slice(0, hook.indexOf('\n  });'));
    expect(deps).toContain('notice:text=>{navigatedRef.current=true;setNotice(text);},');
    expect(deps).not.toMatch(/notice:setNotice\b/);
  });
  test('the setting sits in 「설정」 beside the notification settings, with its copy', () => {
    const settings = portal.slice(portal.indexOf('<details className="workspace-settings" data-testid="remote-settings">'));
    const block = settings.slice(0, settings.indexOf('</details>'));
    expect(block.indexOf('<ReturnLastSessionSetting/>')).toBeGreaterThan(0);
    expect(block.indexOf('<ReturnLastSessionSetting/>')).toBeLessThan(block.indexOf('<DeviceNotifySettings'));
    expect(portal).toContain('data-testid="remote-settings-return-last-session"');
    expect(RETURN_LAST_SESSION_LABEL).toBe('앱을 열면 보던 세션으로');
    expect(RETURN_LAST_SESSION_HINT).toBe('30분 안에 이 휴대폰에서 보던 워크룸 세션이 아직 실행 중이면 홈 대신 그 세션을 엽니다. 끝났으면 워크룸 세션 목록이 보입니다. 이 휴대폰에만 저장됩니다.');
    const css = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
    expect(css).toMatch(/\.workspace-settings-check \{[^}]*min-height: 44px/);
  });
});

describe('whenElementPresent (Home\'s 「지난 대화」 waits for the Workroom pane)', () => {
  const frames = () => { const queue: (() => void)[] = []; return {queue, schedule: (next: () => void) => { queue.push(next); }, step() { const next = queue.shift(); next?.(); return !!next; }}; };
  test('never synchronous; runs once at the first frame the element exists', () => {
    const clock = frames();
    let element: string | null = null;
    const seen: string[] = [];
    whenElementPresent(() => element, found => seen.push(found), 20, clock.schedule);
    expect(seen).toEqual([]);
    clock.step(); clock.step();
    element = 'history';
    clock.step();
    expect(seen).toEqual(['history']);
    expect(clock.queue).toHaveLength(0);
  });
  test('bounded: gives up quietly after the frame budget', () => {
    const clock = frames();
    let tries = 0;
    whenElementPresent(() => { tries++; return null; }, () => { throw Error('ran'); }, 20, clock.schedule);
    while (clock.step()) { /* drain */ }
    expect(tries).toBe(20);
    expect(PAST_CONVERSATIONS_SCROLL_FRAMES).toBeGreaterThanOrEqual(20);
    expect(PAST_CONVERSATIONS_SCROLL_FRAMES).toBeLessThanOrEqual(40);
  });
});
