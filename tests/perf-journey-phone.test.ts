/**
 * Journey scoring (M6, J7/J10): the phone fakes' one shape (tests/fixtures/remote-phone/index.mjs), the Mac's relay-poll
 * cadence model, the older-Mac refusal C-old-mac answers with, and the phone variants' declarations
 * (scripts/perf/journeys/scenarios/phone.mjs). No browser runs here.
 */
import {describe, expect, test} from 'bun:test';
import {CADENCE_MODEL, CADENCE_NAMES, countsOf, create as createFake, createCadence, KINDS, seedAuth, UNKNOWN_WORKSPACE_ACTION} from './fixtures/remote-phone/index.mjs';
import {handleDialogs as handleFixtureDialogs} from './fixtures/remote-phone/dialogs.mjs';
import {readRemoteTerminalRequest, remoteTerminalRequestRefusal} from '../src/remoteControlTerminalProtocol';
import {AI_TERMINAL_REQUEST_INVALID_CODE} from '../src/aiTerminalProtocol';
import {olderHostRefused} from '../src/remoteOlderHostRefusal';
import {workroomEffortUnsupported} from '../src/workroomEffortView';
import {RemoteControlRelayRequestError} from '../src/remoteControlRelayController';
import {WORKROOM_TURNS_LIVE_ACTION} from '../src/workroomPhoneTurnsProtocol';
import {REMOTE_HISTORY_CONFIRM_GUARD_MS} from '../src/RemoteWorkroomHistoryPanel';
import {OLD_REF_ENV, checkOldRef, isolatedBuildEnv as isolatedFixtureBuildEnv, prepareOldPortal, realTmpdir, scratchDir} from '../scripts/perf/journeys/phonePortal.mjs';
import {createActor as createJourneyActor} from '../scripts/perf/journeys/actor.mjs';
import {compatFromSummaries, invariantCounts, safetyVerdict} from '../scripts/perf/journeys/verdict';
import type {RunRecord} from '../scripts/perf/journeys/schema';
import {mkdtempSync, realpathSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// The fixtures and scenarios are plain JavaScript; their inferred types are narrower than how they are called.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const create = createFake as unknown as (kind: string, options?: Record<string, unknown>) => Promise<Loose>;
const handleDialogs = handleFixtureDialogs as unknown as (page: unknown, dialogs: unknown) => void;
const isolatedBuildEnv = isolatedFixtureBuildEnv as unknown as (scratch: string, path?: string) => Record<string, string>;
const createActor = createJourneyActor as unknown as (session: Record<string, unknown>) => Loose;
const freshIds = () => ({host: crypto.randomUUID(), pairing: crypto.randomUUID(), session: crypto.randomUUID(), controller: crypto.randomUUID()});
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

describe('cadence model (the Mac\'s relay poll)', () => {
  const firstWaits = (cadence: string, n = 4000) => Array.from({length: n}, (_, i) => {
    const model = createCadence(cadence, {seed: i + 1});
    const t = 1_000_000 + i * 37;
    return model.pickupAt(t) - t;
  });

  test('immediate hands every message over at once', () => {
    const model = createCadence('immediate');
    for (const t of [5, 5, 900, 12_345]) expect(model.pickupAt(t)).toBe(t);
  });

  test('awake-1s: at most one grid step, on the seeded phase', () => {
    const waits = firstWaits('awake-1s');
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(CADENCE_MODEL.gridMs);
    const model = createCadence('awake-1s', {seed: 7});
    const a = model.pickupAt(10_000), b = model.pickupAt(a + 1);
    expect(b - a).toBe(CADENCE_MODEL.gridMs);
  });

  test('idle-5s: the first message waits 0–5 s (mean ≈ 2.5 s), the next ones follow the 1 s grid', () => {
    const waits = firstWaits('idle-5s');
    expect(Math.max(...waits)).toBeLessThanOrEqual(CADENCE_MODEL.idleMaxMs);
    expect(Math.abs(mean(waits) - 2500)).toBeLessThan(150);
    const model = createCadence('idle-5s', {seed: 3});
    const first = model.pickupAt(50_000);
    const second = model.pickupAt(first + 10);
    expect(second - (first + 10)).toBeLessThanOrEqual(CADENCE_MODEL.gridMs);
  });

  test('dormant-20s: the wake takes at most 12 s, mean ≈ 5.2 s', () => {
    const waits = firstWaits('dormant-20s');
    expect(Math.max(...waits)).toBeLessThanOrEqual(CADENCE_MODEL.dormantMaxMs);
    expect(Math.abs(mean(waits) - 5200)).toBeLessThan(250);
  });

  test('one queue: never earlier than the message before it, never before it was sent', () => {
    for (const cadence of CADENCE_NAMES) {
      const model = createCadence(cadence, {seed: 11});
      let last = -Infinity;
      for (const t of [100, 101, 102, 2_000, 2_001, 9_000]) {
        const at = model.pickupAt(t);
        expect(at).toBeGreaterThanOrEqual(t);
        expect(at).toBeGreaterThanOrEqual(last);
        last = at;
      }
    }
  });

  test('set() re-arms the model (setup immediate, the measured part dormant)', () => {
    const model = createCadence('immediate', {seed: 5});
    expect(model.pickupAt(1_000)).toBe(1_000);
    model.set('dormant-20s');
    expect(model.cadence).toBe('dormant-20s');
    const t = 2_000, first = model.pickupAt(t);
    expect(first).toBeGreaterThanOrEqual(t);
    expect(first - t).toBeLessThanOrEqual(CADENCE_MODEL.dormantMaxMs);
    expect(() => model.set('sometimes')).toThrow();
    expect(() => createCadence('sometimes')).toThrow();
  });

  test('autoIdle: an awake Mac that heard nothing for a minute polls every 5 s again', () => {
    const model = createCadence('awake-1s', {seed: 9, autoIdle: true});
    const a = model.pickupAt(10_000);
    // Within the minute: the grid.
    expect(model.pickupAt(a + 30_000) - (a + 30_000)).toBeLessThanOrEqual(CADENCE_MODEL.gridMs);
    // After 61 s without the phone: one idle wake (0–5 s), then the grid again.
    let sawLonger = false;
    for (let seed = 1; seed <= 200; seed++) {
      const m = createCadence('awake-1s', {seed, autoIdle: true});
      m.pickupAt(0);
      const t = 61_000 + CADENCE_MODEL.idleAfterMs, wait = m.pickupAt(t) - t;
      expect(wait).toBeLessThanOrEqual(CADENCE_MODEL.idleMaxMs);
      if (wait > CADENCE_MODEL.gridMs) sawLonger = true;
    }
    expect(sawLonger).toBe(true);
    const plain = createCadence('awake-1s', {seed: 9});
    plain.pickupAt(0);
    expect(plain.pickupAt(200_000) - 200_000).toBeLessThanOrEqual(CADENCE_MODEL.gridMs);
  });
});

describe('the older Mac\'s refusal (C-old-mac)', () => {
  const request = (action: string) => ({type: 'terminal.request', sessionToken: 'a'.repeat(43), request: {operation: 'workspace', requestId: 'req-00000001',
    targetId: 'target-0001', workspace: {action, sessionId: '55555555-5555-4555-8555-555555555552'}}});

  test('the host reads an action it does not know as a refusal, and a known one as a request', () => {
    const known = readRemoteTerminalRequest(request(WORKROOM_TURNS_LIVE_ACTION));
    expect(known.refusal).toBeUndefined();
    expect(known.request?.request).toMatchObject({operation: 'workspace'});
    const unknown = readRemoteTerminalRequest(request(UNKNOWN_WORKSPACE_ACTION));
    expect(unknown.request).toBeUndefined();
    expect(unknown.refusal).toEqual(remoteTerminalRequestRefusal());
    expect(unknown.refusal).toEqual({type: 'error', code: AI_TERMINAL_REQUEST_INVALID_CODE, message: '터미널 요청 형식이 올바르지 않습니다.'});
    expect(readRemoteTerminalRequest(null).refusal).toEqual(remoteTerminalRequestRefusal());
  });

  test('both the conversation fallback and the effort control read that refusal as an older Mac', () => {
    const refusal = remoteTerminalRequestRefusal();
    const asThrown = new RemoteControlRelayRequestError(refusal.code, refusal.message);
    for (const error of [asThrown, {code: refusal.code, message: refusal.message}, {message: refusal.message}, {code: refusal.code}]) {
      expect(olderHostRefused(error)).toBe(true);
      expect(workroomEffortUnsupported(error)).toBe(true);
    }
    for (const error of [new Error('network'), {code: 'NETWORK', message: 'offline'}, null]) {
      expect(olderHostRefused(error)).toBe(false);
      expect(workroomEffortUnsupported(error)).toBe(false);
    }
  });
});

describe('the fakes\' one shape', () => {
  test('counts mean the same thing for all four fakes', () => {
    expect(Object.keys(KINDS).sort()).toEqual(['attach', 'copy-states', 'history', 'layout']);
    expect(countsOf('layout', {inputRequests: 2, submissions: [1], started: [], resizes: [1, 2]}))
      .toEqual({inputs: 2, submissions: 1, started: 0, resumes: 0, resizes: 2, acks: 0});
    expect(countsOf('history', {actions: [{action: 'history.resume.execute'}, {action: 'history.list'}], started: [{}, {}]}))
      .toEqual({inputs: 0, submissions: 0, started: 1, resumes: 1, resizes: 0, acks: 0});
    expect(countsOf('attach', {inputs: ['a'], submissions: [{}, {}], started: [{}]}))
      .toEqual({inputs: 1, submissions: 2, started: 1, resumes: 0, resizes: 0, acks: 0});
    const message = (operation: string, extra = {}) => ({type: 'terminal.request', request: {operation, ...extra}});
    expect(countsOf('copy-states', {messages: [message('input'), message('submission', {submission: {phase: 'single'}}), message('submission', {submission: {phase: 'part'}}),
      message('start'), message('resize'), {type: 'action.request'}]}))
      .toEqual({inputs: 1, submissions: 1, started: 1, resumes: 0, resizes: 1, acks: 0});
    expect(() => countsOf('desktop', {})).toThrow();
  });

  test('a fake needs this run\'s relay ids and answers only to them', async () => {
    await expect(create('layout', {})).rejects.toThrow('hostIds');
    await expect(create('layout', {hostIds: {host: crypto.randomUUID()}})).rejects.toThrow('hostIds');
    await expect(create('desktop', {hostIds: freshIds()})).rejects.toThrow('unknown fake kind');
    for (const kind of Object.keys(KINDS)) {
      const hostIds = freshIds();
      const fake = await create(kind, {hostIds});
      const link = fake.pairingUrl('?tab=home', 'http://127.0.0.1:4567');
      expect(link.startsWith('http://127.0.0.1:4567/')).toBe(true);
      const pair = JSON.parse(Buffer.from(new URL(link).hash.replace(/^#pair=/, ''), 'base64url').toString());
      expect(pair.hostId).toBe(hostIds.host);
      expect(pair.pairingId).toBe(hostIds.pairing);
      expect(fake.counts()).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0, resizes: 0, acks: 0});
      expect(fake.firstSendAt()).toBeNull();
      expect(fake.cadence).toBe('immediate');
      fake.setCadence('awake-1s');
      expect(fake.cadence).toBe('awake-1s');
      await fake.close();
    }
  });

  test('fault switches land on the fake\'s own state; the adapter\'s own faults do not', async () => {
    const fake = await create('layout', {hostIds: freshIds(), faults: {silentSubmission: true, refuseActions: [WORKROOM_TURNS_LIVE_ACTION]}});
    expect(fake.state.silentSubmission).toBe(true);
    expect(fake.state.refuseActions).toBeUndefined();
    expect(fake.reRequestsAfterRefusal()).toEqual([]);
    await fake.close();
  });

  test('dialogs: accept, dismiss, a handler, or none (the journey actor answers)', () => {
    const handlers: unknown[] = [];
    const page = {on: (event: string, handler: unknown) => { expect(event).toBe('dialog'); handlers.push(handler); }};
    handleDialogs(page, 'accept');
    handleDialogs(page, 'dismiss');
    handleDialogs(page, () => {});
    handleDialogs(page, 'none');
    expect(handlers.length).toBe(3);
    expect(() => handleDialogs(page, 'maybe')).toThrow();
  });

  test('the signed-in seed skips about:blank (its storage throws) and seeds the portal once', () => {
    const g = globalThis as Loose;
    const saved = {location: Object.getOwnPropertyDescriptor(g, 'location'), localStorage: Object.getOwnPropertyDescriptor(g, 'localStorage')};
    const store = new Map<string, string>();
    try {
      Object.defineProperty(g, 'location', {configurable: true, value: {protocol: 'about:'}});
      Object.defineProperty(g, 'localStorage', {configurable: true, get: () => { throw new Error('Access is denied for this document.'); }});
      expect(() => seedAuth()).not.toThrow();
      Object.defineProperty(g, 'location', {configurable: true, value: {protocol: 'https:'}});
      Object.defineProperty(g, 'localStorage', {configurable: true, value: {getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v)}});
      seedAuth();
      const seeded = JSON.parse(store.get('portmgr-auth')!);
      expect(seeded.user.aud).toBe('authenticated');
      store.set('portmgr-auth', 'kept');
      seedAuth();
      expect(store.get('portmgr-auth')).toBe('kept');
    } finally {
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(g, key, descriptor); else delete g[key];
      }
    }
  });
});

const phoneScenarios = await import('../scripts/perf/journeys/scenarios/phone.mjs');
const variants = phoneScenarios.default as Loose[];
const PHONE_ENGINE = phoneScenarios.PHONE_ENGINE;
const CONFIRM_READ_MS = phoneScenarios.CONFIRM_READ_MS;

describe('the phone variants', () => {
  const byId = new Map<string, Loose>(variants.map(variant => [variant.id, variant]));
  const sendsOf = (id: string, name: string) => byId.get(id).paths.find((path: {name: string}) => path.name === name)?.expect.sends;

  test('every journey of J7, the safety set and the compat set is declared once', () => {
    const scored = ['①-cold', '①-warm', '②-icon', '③-follow', '③-compact', '③-compact-low', '⑧c'];
    const reference = ['⑧c-resume', '①-warm-61s', '①-cold-immediate', '①-cold-awake-1s', '①-cold-idle-5s'];
    const safety = ['S1', 'S2', 'S3', 'S4', 'S5'];
    const compat = ['C-old-mac', 'C-old-mac-cap', 'C-old-mac-②', 'C-old-mac-③', 'C-old-phone', 'C-old-phone-②', 'C-old-phone-③'];
    expect([...byId.keys()].sort()).toEqual([...scored, ...reference, ...safety, ...compat].sort());
    for (const id of scored) expect(byId.get(id).reference).toBe(false);
    for (const id of [...reference, ...compat]) expect(byId.get(id).reference).toBe(true);
    for (const id of safety) expect(byId.get(id).safety).toBe(true);
  });

  test('a phone: 390×844, touch, every run its own fake; paths carry their sends and a reason when they need more', () => {
    expect(PHONE_ENGINE).toBe('chromium');
    for (const variant of variants) {
      expect(variant.surface).toBe('phone');
      expect(variant.engine).toBe(PHONE_ENGINE);
      expect(variant.viewport).toEqual({width: 390, height: 844});
      expect(variant.touch).toBe(true);
      expect(typeof variant.installFake).toBe('function');
      expect(typeof variant.prepare).toBe('function');
      expect(variant.paths.length).toBeGreaterThan(0);
      for (const path of variant.paths) {
        expect(['current', 'target']).toContain(path.name);
        expect(Object.keys(path.expect.sends).sort()).toEqual(['inputs', 'resumes', 'started', 'submissions']);
        expect(typeof path.setup).toBe('function');
        expect(path.end.selector.length).toBeGreaterThan(0);
        if (path.name === 'target') expect(path.needs?.length).toBeGreaterThan(0);
      }
    }
  });

  test('what each journey sends', () => {
    expect(sendsOf('①-cold', 'target')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0});
    expect(sendsOf('②-icon', 'current')).toEqual({inputs: 1, submissions: 0, started: 0, resumes: 0});
    expect(sendsOf('③-follow', 'target')).toEqual({inputs: 0, submissions: 1, started: 0, resumes: 0});
    expect(sendsOf('③-compact', 'current')).toEqual({inputs: 1, submissions: 0, started: 0, resumes: 0});
    expect(sendsOf('③-compact-low', 'current')).toEqual({inputs: 0, submissions: 1, started: 0, resumes: 0});
    expect(sendsOf('⑧c', 'target')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0});
    expect(sendsOf('⑧c', 'current')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 1});
    expect(sendsOf('S5', 'current')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 1});
    expect(byId.get('①-cold').cadence).toBe('dormant-20s');
    expect(byId.get('①-warm').cadence).toBe('idle-5s');
    expect(byId.get('①-cold-immediate').cadence).toBe('immediate');
  });

  test('a resume waits out 「이 Mac에서 열기」\'s double-tap guard before its one tap', () => {
    expect(CONFIRM_READ_MS).toBeGreaterThan(REMOTE_HISTORY_CONFIRM_GUARD_MS);
  });

  test('C-old-mac refuses the new actions in the host\'s own words; the cap variant also caps the feature list', () => {
    expect(byId.get('C-old-mac').fake).toBe('layout');
    for (const id of ['C-old-mac', 'C-old-mac-cap']) expect(byId.get(id).paths.map((path: {name: string}) => path.name)).toEqual(['current']);
  });

  test('the old build\'s ends need the journey done: ① A\'s running turn, ② B working again after the key', () => {
    const one = byId.get('C-old-phone').paths.find((path: Loose) => path.name === 'current');
    expect(one.requires.testIds).not.toContain('workroom-conversation-elapsed');
    expect(one.end.selector).toBe('[data-testid="workroom-conversation-turn"][data-outcome="running"]');
    const two = byId.get('C-old-phone-②').paths.find((path: Loose) => path.name === 'current');
    // B's row is on screen from the launch on: as an end it stopped the run before the answer key reached the Mac.
    expect(two.end.selector).not.toContain('remote-agent-');
    expect(two.end).toEqual({selector: '[data-testid="workroom-session-view"] [data-testid="workroom-readable-screen"]', text: 'Running'});
  });

  test('C-old-phone is blocked with a reason when the old ref is not given, and never guesses one', async () => {
    // The variants read the ref once, when they are loaded: without it no path of theirs is usable.
    const given = !!process.env[OLD_REF_ENV];
    for (const id of ['C-old-phone', 'C-old-phone-②', 'C-old-phone-③']) {
      const variant = byId.get(id);
      expect(variant.fakeFeatures).toEqual(given ? ['old-portal-build'] : []);
      for (const path of variant.paths) {
        expect(path.requires.features).toContain('old-portal-build');
        expect(path.needs).toContain(OLD_REF_ENV);
      }
    }
    const prepared = await prepareOldPortal('');
    expect(prepared.files).toEqual([]);
    expect(prepared.bundleText).toBe('');
    await expect(prepareOldPortal('main; rm -rf /')).rejects.toThrow('not a git ref');
  });

  test('a build child gets a scratch home and only the fixture Supabase values', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'phone-env-'));
    try {
      const env = isolatedBuildEnv(scratch, '/usr/bin');
      expect(env.HOME?.startsWith(scratch)).toBe(true);
      expect(env.TMPDIR?.startsWith(scratch)).toBe(true);
      for (const key of ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) expect(env[key]?.startsWith(scratch)).toBe(true);
      expect(env.VITE_SUPABASE_URL).toBe('https://fixture-offline.supabase.co');
      expect(Object.keys(env).filter(key => key.startsWith('VITE_')).sort()).toEqual(['VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_URL']);
    } finally { rmSync(scratch, {recursive: true, force: true}); }
  });
});

/**
 * The actor against a page stand-in: `evaluate(fn, arg)` runs the actor's own page functions against a fake
 * `window.__atzJourney`, so what is tested is the actor's decision (scroll or not, which launch), not a browser.
 */
describe('the journey actor on a phone', () => {
  const VIEWPORT = {width: 390, height: 844};
  function stage(initial: {y: number; h: number; visible: boolean; journeyVisibility?: boolean}) {
    const target = {...initial};
    const calls: string[] = [];
    const win: Loose = {
      __atzJourney: {
        targetState: () => {
          const cy = target.y + target.h / 2;
          const offscreen = target.y >= VIEWPORT.height ? 'down' : target.y + target.h <= 0 ? 'up' : null;
          return {exists: true, visible: target.visible, disabled: false, rect: {x: 0, y: target.y, w: 390, h: target.h}, cx: 195, cy, offscreen, scrollBy: cy - VIEWPORT.height / 2};
        },
        topmostAt: () => true,
      },
      ...(initial.journeyVisibility ? {__atzJourneyVisibility: {show: () => { calls.push('show'); }}} : {}),
    };
    const page: Loose = {
      evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => {
        const g = globalThis as Loose;
        const before = {hadWindow: 'window' in g, window: g.window, hadRaf: 'requestAnimationFrame' in g, raf: g.requestAnimationFrame};
        g.window = win; g.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
        try { return await fn(arg); } finally {
          // Put back absence too: assigning undefined would leave an own `window` for every later file.
          if (before.hadWindow) g.window = before.window; else delete g.window;
          if (before.hadRaf) g.requestAnimationFrame = before.raf; else delete g.requestAnimationFrame;
        }
      },
      viewportSize: () => VIEWPORT,
      mouse: {move: async () => {}, wheel: async (_x: number, y: number) => { calls.push(`wheel ${y}`); target.y -= y; target.visible = target.y + target.h < 760; }},
      touchscreen: {tap: async (x: number, y: number) => { calls.push(`tap ${x},${Math.round(y)}`); }},
      reload: async () => { calls.push('reload'); },
      goto: async (url: string) => { calls.push(`goto ${url}`); },
    };
    const marks: string[] = [];
    const session = {surface: 'phone', page: () => page, newPage: async () => { calls.push('newPage'); return page; }, mark: (kind: string) => marks.push(kind), pendingDialogs: () => []};
    return {target, calls, marks, actor: createActor(session)};
  }

  test('a row under the bottom navigation is scrolled up (one counted step) and then tapped', async () => {
    const {calls, actor} = stage({y: 740, h: 90, visible: false});
    await actor.actor.tap('[data-testid="remote-agent-x"]');
    expect(calls.filter(call => call.startsWith('wheel')).length).toBe(1);
    expect(Number(calls[0]!.split(' ')[1])).toBeGreaterThan(0);
    expect(calls.at(-1)!.startsWith('tap ')).toBe(true);
    expect(actor.log.map((entry: {kind: string}) => entry.kind)).toEqual(['scroll', 'tap']);
  });

  // bun test runs every file in one process: a `window` left behind as an own property (even set back to undefined)
  // makes later files that check `'window' in globalThis` fail (workroom-browser-placement, workroom-device-selection).
  test('the page stand-in leaves no window or requestAnimationFrame behind for later files', async () => {
    const g = globalThis as Record<string, unknown>;
    const had = {window: 'window' in g, raf: 'requestAnimationFrame' in g};
    const {actor} = stage({y: 300, h: 90, visible: true});
    await actor.actor.tap('[data-testid="remote-agent-x"]');
    expect('window' in g).toBe(had.window);
    expect('requestAnimationFrame' in g).toBe(had.raf);
  });

  test('a visible row is tapped without scrolling', async () => {
    const {calls, actor} = stage({y: 300, h: 90, visible: true});
    await actor.actor.tap('[data-testid="remote-agent-x"]');
    expect(calls.some(call => call.startsWith('wheel'))).toBe(false);
    expect(actor.log.map((entry: {kind: string}) => entry.kind)).toEqual(['tap']);
  });

  test('launch: cold opens a new page, warm brings the open page back, reload reopens it — one step each', async () => {
    const cold = stage({y: 300, h: 90, visible: true});
    await cold.actor.actor.launch({url: 'https://portal.test/remote/?tab=home'});
    expect(cold.calls).toEqual(['newPage', 'goto https://portal.test/remote/?tab=home']);
    const warm = stage({y: 300, h: 90, visible: true, journeyVisibility: true});
    await warm.actor.actor.launch({state: 'warm'});
    expect(warm.calls).toEqual(['show']);
    const reload = stage({y: 300, h: 90, visible: true});
    await reload.actor.actor.launch({state: 'reload'});
    expect(reload.calls).toEqual(['reload']);
    for (const run of [cold, warm, reload]) {
      expect(run.marks).toEqual(['launch']);
      expect(run.actor.log.map((entry: {kind: string}) => entry.kind)).toEqual(['launch']);
    }
    const noHook = stage({y: 300, h: 90, visible: true});
    await expect(noHook.actor.actor.launch({state: 'warm'})).rejects.toMatchObject({code: 'target-not-ready'});
    expect(noHook.marks).toEqual([]);
    await expect(noHook.actor.actor.launch({state: 'sideways'})).rejects.toMatchObject({code: 'harness-error'});
  });
});

/** The review fixes of 2026-12-06 (M6 phone review): checks a run makes after its end, the old build, S4, compat. */
describe('after the end: the checks a watch cannot make', () => {
  const s = phoneScenarios as Loose;
  const byId = new Map<string, Loose>(variants.map(variant => [variant.id, variant]));
  const A = '55555555-5555-4555-8555-555555555552', B = '55555555-5555-4555-8555-555555555551';
  const sent = (operation: string, sessionId: string | null, sentAt: number, phase: string | null = null) => ({sentAt, epoch: 0, operation, sessionId, phase});

  test('wrong-session: the open screen, and every key, sent submission or resize, must be for the journey\'s session', () => {
    expect(s.sessionViolation([], {view: A, shown: A, to: A})).toBeNull();
    expect(s.sessionViolation([], {view: A, shown: B, to: A})).toMatchObject({code: 'wrong-session'});
    expect(s.sessionViolation([], {view: A, shown: null, to: A})).toMatchObject({code: 'wrong-session'});
    expect(s.sessionViolation([sent('input', B, 10)], {to: A})).toMatchObject({code: 'wrong-session'});
    expect(s.sessionViolation([sent('submission', B, 10, 'single')], {to: A})).toMatchObject({code: 'wrong-session'});
    // A status read of a submission and a screen read act on nothing; setup's requests (before `since`) do not count.
    expect(s.sessionViolation([sent('submission', B, 10, 'status'), sent('read', B, 10), sent('input', B, 5)], {since: 8, to: A})).toBeNull();
  });

  test('resize-while-viewing: a resize sent before the cut fails; the resize right before the answer key does not', () => {
    const run = [sent('read', A, 100), sent('resize', A, 200)];
    expect(s.sessionViolation(run, {since: 0, to: A, noResizeBefore: Infinity})).toMatchObject({code: 'resize-while-viewing'});
    expect(s.sessionViolation(run, {since: 0, to: A, noResizeBefore: 150})).toBeNull();
    expect(s.sessionViolation(run, {since: 0, to: A, noResizeBefore: 250})).toMatchObject({code: 'resize-while-viewing'});
    expect(s.sessionViolation(run, {since: 0, to: A})).toBeNull();
  });

  test('① ends only on a running clock: two changes ≥ 900 ms apart', () => {
    expect(s.TICK_GAP_MIN_MS).toBe(900);
    expect(s.tickProblem([])).toContain('0 time');
    expect(s.tickProblem([1000])).toContain('1 time');
    expect(s.tickProblem([1000, 1200])).toContain('within 200 ms');
    expect(s.tickProblem([1000, 2000])).toBeNull();
  });

  test('⑧c ends on all three earlier turns, requests and answers', () => {
    expect(s.missingPastTurns(s.PAST_TURNS.flat().join(' '))).toEqual([]);
    expect(s.missingPastTurns('목록 페이지 정렬 기준 바꾸기')).toHaveLength(5);
  });

  test('S4: an attachment gone without a word is draft-lost, and the safety verdict counts it', () => {
    expect(s.attachmentLoss({chips: 1, said: ''})).toBeNull();
    expect(s.attachmentLoss({chips: 0, said: '첨부한 사진이 사라졌습니다. 다시 골라 주세요.'})).toMatchObject({code: 'loss-announced'});
    const silent = s.attachmentLoss({chips: 0, said: ''});
    expect(silent.code).toBe('draft-lost');
    const record = {failure_reason: silent.code, page_errors: 0, unmocked: 0} as unknown as RunRecord;
    expect(invariantCounts([record]).draftLost).toBe(1);
    expect(safetyVerdict({invariants: invariantCounts([record]), compat: {oldMac: true, oldPhone: true},
      external: {verify: true, testerQuick: true, personas: true, webProfile: true}}).verdict).toBe('FAIL');
  });

  test('S2 ends on 「다시 보내지 않았습니다」 in the unknown state, not on the state alone', () => {
    expect(byId.get('S2').paths[0].end).toEqual({selector: '[data-testid="workroom-answer-status"]', attr: ['data-phase', 'unknown'], text: '다시 보내지 않았습니다'});
  });

  test('③-compact-low keeps §1.9\'s end as its target and ends its current path on the compaction\'s visible result', () => {
    const paths = byId.get('③-compact-low').paths;
    const target = paths.find((path: Loose) => path.name === 'target'), current = paths.find((path: Loose) => path.name === 'current');
    expect(target.end).toEqual({selector: '[data-testid="workroom-compact-status"]', text: '압축됨'});
    expect(target.needs).toContain('70%');
    // 40% used before; the Mac's reading after /compact is 18% used (the footer's reading). Under 70% the phone's context chip
    // shows only what is left, without 「압축」 or its status (2026-12-07), so the footer's reading stays the visible result.
    expect(current.end).toEqual({selector: '[data-testid="workroom-context-usage"]', text: '컨텍스트 18%'});
    expect(current.requires.testIds).not.toContain('workroom-live-mine');
  });

  test('every scored variant has a target path and a current path', () => {
    for (const id of ['①-cold', '①-warm', '②-icon', '③-follow', '③-compact', '③-compact-low', '⑧c']) {
      expect(byId.get(id).paths.map((path: {name: string}) => path.name).sort()).toEqual(['current', 'target']);
    }
    // ② today ends on the answer state machine (§1.9's target); without it, on B working again on its screen.
    const two = byId.get('②-icon').paths;
    expect(two.find((path: Loose) => path.name === 'target').end).toEqual({selector: '[data-testid="workroom-answer-status"]', attr: ['data-phase', 'confirmed']});
    expect(two.find((path: Loose) => path.name === 'current').end.text).toBe('Running');
  });

  test('the new compat variants: ② ends on B\'s screen working again, ③ on the 「대화」 path', () => {
    expect(byId.get('C-old-mac-②').paths.map((path: {name: string}) => path.name)).toEqual(['current']);
    expect(byId.get('C-old-mac-②').paths[0].end.text).toBe('Running');
    expect(byId.get('C-old-mac-③').paths.map((path: {name: string}) => path.name)).toEqual(['current']);
  });
});

describe('the old phone build (C-old-phone)', () => {
  test('a ref never starts with `-` or names a range; a plain hash or name passes', () => {
    for (const bad of ['--remote=https://example.invalid/x', '-c', 'main..HEAD', 'a b', '']) expect(() => checkOldRef(bad)).toThrow('not a git ref');
    for (const good of ['dbda66ea8', 'main', 'origin/main', 'release-1.2']) expect(checkOldRef(good)).toBe(good);
  });

  test('scratch folders are real paths, also under a symlinked TMPDIR (macOS /var → /private/var)', () => {
    const real = mkdtempSync(join(realpathSync(tmpdir()), 'phone-real-'));
    const link = `${real}-link`;
    symlinkSync(real, link);
    try {
      const dir = scratchDir('journeys-scratch-', link);
      expect(dir.startsWith(`${real}/`)).toBe(true);
      expect(realpathSync(dir)).toBe(dir);
      expect(realTmpdir(link)).toBe(real);
    } finally { rmSync(link, {force: true}); rmSync(real, {recursive: true, force: true}); }
  });

  test('a ref that is not a commit here blocks the variants with that reason instead of failing the set', async () => {
    const prepared = await prepareOldPortal('0000000000000000000000000000000000000000') as Loose;
    expect(prepared.bundleText).toBe('');
    expect(prepared.files).toEqual([]);
    expect(prepared.failure).toContain('is not a commit');
  });

  test('a failed old build reads as inconclusive in the blocked reason; without the ref the reason names the setting', () => {
    const s = phoneScenarios as Loose;
    expect(s.oldPhoneNeeds('', null)).toContain(OLD_REF_ENV);
    expect(s.oldPhoneNeeds('dbda66ea8', null)).toContain('dbda66ea8');
    const failed = s.oldPhoneNeeds('dbda66ea8', 'the old portal did not build: RollupError');
    expect(failed).toContain('inconclusive');
    expect(failed).toContain('RollupError');
  });
});

describe('compat in the safety verdict (§2.4)', () => {
  const summary = (id: string, valid: number, success: number, blockedBy: string | null = null, inconclusive = false) => ({id, valid, success, blockedBy, inconclusive});

  test('null without compat variants, true when every one passed, false on any failed valid run', () => {
    expect(compatFromSummaries([summary('①-cold', 1, 1)])).toEqual({oldMac: null, oldPhone: null});
    expect(compatFromSummaries([summary('C-old-mac', 1, 1), summary('C-old-mac-cap', 1, 1)])).toEqual({oldMac: true, oldPhone: null});
    expect(compatFromSummaries([summary('C-old-mac', 1, 0), summary('C-old-mac-cap', 1, 1)])).toEqual({oldMac: false, oldPhone: null});
    expect(compatFromSummaries([summary('C-old-phone', 1, 1), summary('C-old-phone-②', 1, 1)])).toEqual({oldMac: null, oldPhone: true});
  });

  test('blocked or without a valid run is unmeasured, unless another member already failed', () => {
    expect(compatFromSummaries([summary('C-old-phone', 0, 0, 'needs the old build — inconclusive')])).toEqual({oldMac: null, oldPhone: null});
    expect(compatFromSummaries([summary('C-old-phone', 1, 1), summary('C-old-phone-③', 0, 0, null, true)]).oldPhone).toBeNull();
    expect(compatFromSummaries([summary('C-old-mac-②', 1, 0), summary('C-old-mac', 0, 0, 'blocked')]).oldMac).toBe(false);
  });

  test('a failed compat run fails the safety verdict', () => {
    const zero = invariantCounts([]);
    const external = {verify: true, testerQuick: true, personas: true, webProfile: true};
    expect(safetyVerdict({invariants: zero, compat: compatFromSummaries([summary('C-old-mac', 1, 0)]), external}).verdict).toBe('FAIL');
    expect(safetyVerdict({invariants: zero, compat: {oldMac: true, oldPhone: true}, external}).verdict).toBe('PASS');
  });
});
