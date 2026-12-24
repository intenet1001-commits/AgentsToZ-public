/**
 * Journey scoring (M6 J3) — the desktop scenarios' pure parts: the child-process environment, the fake API's world (what
 * it answers, counts and forgets on a restart) and the variant table's shape. No browser, no build, no host.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync, rmSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {assertChildLaunchIsolated, envAvoidsHome, freshIsolationBase, ISOLATED_DIRS, isolatedChildEnv} from '../scripts/perf/journeys/fakes/isolatedEnv.mjs';
import {BACKGROUND_ROUTES, createDesktopWorld, isAppApi, worktreeTargetId} from '../scripts/perf/journeys/fakes/desktopApi.mjs';
import desktopTable, {E, LINKED, M2, RESTART_FAKE, S} from '../scripts/perf/journeys/scenarios/desktop.mjs';
import type {JourneyVariant} from '../scripts/perf/journeys/run-journeys';
import {choosePath, pathAvailable} from '../scripts/perf/journeys/runPolicy';
import {deriveAgentRuntimeWorktreeTargetId} from '../src/agentRuntimeTargetInventory';

type Answer = { status: number; json: unknown } | 'fallback';
/** A Playwright route stand-in: one request in, the fake's answer (or its fall-through) out. */
function call(world: ReturnType<typeof createDesktopWorld>, method: string, path: string, body?: unknown): Promise<Answer> {
  let answer: Answer | null = null;
  const route = {
    request: () => ({url: () => `http://127.0.0.1:1${path}`, method: () => method, postDataJSON: () => body ?? null}),
    fulfill: async (value: { status?: number; json?: unknown }) => { answer = {status: value.status ?? 200, json: value.json}; },
    fallback: async () => { answer = 'fallback'; },
  };
  return world.handle(route).then(() => answer!);
}
const terminals = (world: ReturnType<typeof createDesktopWorld>, body: Record<string, unknown>) => call(world, 'POST', '/api/agent-runtime/terminals', body);
const history = (world: ReturnType<typeof createDesktopWorld>, body: Record<string, unknown>) => call(world, 'POST', '/api/agent-runtime/terminals/history', body);
const json = (answer: Answer) => (answer === 'fallback' ? null : answer.json) as Record<string, any>;

const PROJECT = {id: 'p1', name: 'one', folderPath: '/fixture/one'};
/** The scenario module is plain JS; the runner reads it as its variant contract. */
const desktopVariants = desktopTable as unknown as JourneyVariant[];
const pastRecord = {id: 'past-1', revision: 2, title: 'm2-past'};
function world(extra: Record<string, unknown> = {}) {
  return createDesktopWorld({
    projects: [PROJECT],
    sessions: [{id: 'kept', targetId: 'p1', agent: 'claude', keepAcrossRestart: true}, {id: 'lost', targetId: 'p1', agent: 'codex'}],
    activity: {kept: {state: 'working'}},
    turnChanges: {kept: {startedAt: 1, files: [{path: 'a.ts', added: 2, deleted: 1}]}},
    history: {records: () => [pastRecord], turns: (id: string) => ({kind: 'turns', conversationId: id}), resumed: {id: 'resumed-1', targetId: 'p1', agent: 'claude', state: 'running'}},
    ...extra,
  });
}

describe('isolated child environment', () => {
  test('HOME, TMPDIR and XDG_* live under a fresh base, PATH is the system one, nothing points at the real home', () => {
    const base = freshIsolationBase('agentstoz-journeys-test-');
    try {
      const env = isolatedChildEnv(base, {extra: {NODE_ENV: 'production'}}) as Record<string, string>;
      for (const [key, name] of Object.entries(ISOLATED_DIRS)) expect(String(env[key]).replace(/\/$/, '')).toBe(join(base, name));
      expect(env.PATH).toBe('/usr/bin:/bin:/usr/sbin:/sbin');
      expect(env.NODE_ENV).toBe('production');
      expect(envAvoidsHome(env, homedir())).toBe(true);
      expect(envAvoidsHome({...env, EXTRA: join(homedir(), 'Library')}, homedir())).toBe(false);
      expect(envAvoidsHome({...env, EXTRA: `/usr/bin:${homedir()}`}, homedir())).toBe(false);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
  /**
   * Review finding: the build child ran `node` found on PATH, a link into ~/.hermes. The launch check follows links and
   * refuses a binary that resolves under any protected root, a relative one, and an environment pointing into the home.
   */
  test('a child binary that resolves into a protected folder is refused before it is spawned', () => {
    const home = '/fixture-home/person';
    const base = freshIsolationBase('agentstoz-journeys-test-');
    try {
      const env = isolatedChildEnv(base) as Record<string, string>;
      const links: Record<string, string> = {[`${home}/.local/bin/node`]: `${home}/.hermes/node/bin/node`, '/opt/bun/bin/bun': '/opt/bun/bin/bun'};
      const resolve = (path: string) => { if (!(path in links)) throw Object.assign(new Error('missing'), {code: 'ENOENT'}); return links[path]!; };
      expect(() => assertChildLaunchIsolated(`${home}/.local/bin/node`, env, home, {resolve})).toThrow(/protected folder/);
      for (const root of ['.claude', '.codex', '.gemini', '.hermes', 'Library/Application Support/com.portmanager.portmanager']) {
        expect(() => assertChildLaunchIsolated(`${home}/${root}/bin/tool`, env, home, {resolve: (path: string) => path})).toThrow(/protected folder/);
      }
      expect(() => assertChildLaunchIsolated('node', env, home, {resolve})).toThrow(/absolute path/);
      expect(() => assertChildLaunchIsolated('/missing/bin/node', env, home, {resolve})).toThrow(/cannot resolve/);
      expect(() => assertChildLaunchIsolated('/opt/bun/bin/bun', {...env, EXTRA: `${home}/Library`}, home, {resolve})).toThrow(/real home/);
      expect(assertChildLaunchIsolated('/opt/bun/bin/bun', env, home, {resolve})).toBe('/opt/bun/bin/bun');
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
  test('the desktop build runs the runner’s own Bun by absolute path, never a PATH lookup', () => {
    const source = readFileSync(join(import.meta.dir, '../scripts/perf/journeys/fakes/desktopBuild.mjs'), 'utf8');
    expect(source).not.toMatch(/Bun\.which\(/);
    expect(source).toMatch(/\[process\.execPath, /);
    expect(source).toMatch(/assertChildLaunchIsolated\(argv\[0\], env, homedir\(\)\)/);
    const base = freshIsolationBase('agentstoz-journeys-test-');
    try {
      expect(assertChildLaunchIsolated(process.execPath, isolatedChildEnv(base), homedir())).toBeTruthy();
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
  test('a caller cannot put HOME, TMPDIR, XDG_* or PATH back', () => {
    const base = freshIsolationBase('agentstoz-journeys-test-');
    try {
      for (const key of [...Object.keys(ISOLATED_DIRS), 'PATH']) expect(() => isolatedChildEnv(base, {extra: {[key]: '/x'}})).toThrow(/cannot be overridden/);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });
});

describe('desktop fake API', () => {
  test('a worktree target id is the one the App and the host derive', () => {
    expect(worktreeTargetId(M2.id, LINKED.path)).toBe(deriveAgentRuntimeWorktreeTargetId(M2.id, LINKED.path));
    expect(worktreeTargetId(M2.id, LINKED.path)).toMatch(/^rwt_[0-9a-f]{48}$/);
  });

  test('the first start is answered and named by whether it was the expected one; a second is refused and still counted', async () => {
    const w = world({expectStart: {agent: 'codex', targetId: () => 'p1'}});
    expect(w.firstSendAt()).toBeNull();
    const first = await terminals(w, {operation: 'start', agent: 'codex', targetId: 'p1'});
    expect(json(first).session.id).toBe('journey-start-codex-ok');
    expect(w.firstSendAt()).not.toBeNull();
    const second = await terminals(w, {operation: 'start', agent: 'codex', targetId: 'p1'});
    expect(second !== 'fallback' && second.status).toBe(500);
    expect(w.counts().started).toBe(2);
    const wrong = world({expectStart: {agent: 'codex'}});
    expect(json(await terminals(wrong, {operation: 'start', agent: 'claude', targetId: 'p1'})).session.id).toBe('journey-start-claude-wrong');
  });

  test('typing, submitting and closing are refused and typing and submitting are counted', async () => {
    const w = world();
    for (const operation of ['input', 'keys', 'paste', 'submit', 'close']) {
      const answer = await terminals(w, {operation, sessionId: 'kept'});
      expect(answer !== 'fallback' && answer.status).toBe(500);
    }
    expect(w.counts()).toMatchObject({inputs: 3, submissions: 1, started: 0, resumes: 0});
  });

  test('a turn file list is reported only once that session’s turn ended', async () => {
    const w = world();
    expect(json(await terminals(w, {operation: 'turnChanges', sessionId: 'kept'})).turnChanges.turns).toEqual([]);
    w.setActivity('kept', {state: 'turn-finished', since: 1_000});
    const turns = json(await terminals(w, {operation: 'turnChanges', sessionId: 'kept'})).turnChanges.turns;
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({files: 1, added: 2, deleted: 1});
    const diff = json(await terminals(w, {operation: 'gitReview', action: 'turnDiff', sessionId: 'kept', path: 'a.ts'})).gitReview;
    expect(diff.diff.path).toBe('a.ts');
  });

  test('a restart gives a new bootId, forgets unkept sessions and the turn file lists, and keeps the saved conversations', async () => {
    const w = world();
    const before = json(await terminals(w, {operation: 'activity'})).activity;
    w.setActivity('kept', {state: 'turn-finished', since: 1_000});
    w.restart('app');
    const after = json(await terminals(w, {operation: 'activity'})).activity;
    expect(after.bootId).not.toBe(before.bootId);
    expect(json(await terminals(w, {operation: 'list'})).sessions.map((s: { id: string }) => s.id)).toEqual(['kept']);
    expect(json(await terminals(w, {operation: 'turnChanges', sessionId: 'kept'})).turnChanges.turns).toEqual([]);
    expect(json(await history(w, {operation: 'list'})).records).toEqual([pastRecord]);
    expect(w.state.restarted as unknown).toBe('app');
  });

  test('reading history sends nothing; one resume is counted, opened and listed; a second is refused', async () => {
    const w = world();
    await history(w, {operation: 'list'});
    await history(w, {operation: 'turns', conversationId: 'past-1'});
    expect(json(await history(w, {operation: 'resume.review', conversationId: 'past-1'})).review.available).toBe(true);
    expect(w.counts().resumes).toBe(0);
    expect(json(await history(w, {operation: 'resume.execute', conversationId: 'past-1'})).resume.session.id).toBe('resumed-1');
    expect(json(await terminals(w, {operation: 'list'})).sessions.some((s: { id: string }) => s.id === 'resumed-1')).toBe(true);
    const again = await history(w, {operation: 'resume.execute', conversationId: 'past-1'});
    expect(again !== 'fallback' && again.status).toBe(500);
    expect(w.counts().resumes).toBe(2);
  });

  test('background routes are refused 503 and named; an unknown route falls through to the runner’s fence', async () => {
    const w = world();
    const [first] = [...BACKGROUND_ROUTES];
    const [method, path] = first!.split(' ');
    const answer = await call(w, method!, path!);
    expect(answer !== 'fallback' && answer.status).toBe(503);
    expect(w.state.background as string[]).toEqual([first!]);
    expect(await call(w, 'POST', '/api/never-modelled')).toBe('fallback');
    expect(w.state.unexpected as string[]).toEqual(['POST /api/never-modelled']);
    expect(await terminals(w, {operation: 'never-modelled'})).toBe('fallback');
  });

  test('the fake answers /api only on the App’s own origin; the same path on another host is left to the runner’s fence', () => {
    const host = '127.0.0.1:4100';
    expect(isAppApi(new URL(`http://${host}/api/ports`), host)).toBe(true);
    expect(isAppApi(new URL(`http://${host}/api`), host)).toBe(true);
    expect(isAppApi(new URL(`http://${host}/apix`), host)).toBe(false);
    expect(isAppApi(new URL('http://127.0.0.1:3001/api/ports'), host)).toBe(false);
    expect(isAppApi(new URL('https://workspace-fixture.supabase.co/api/x'), host)).toBe(false);
  });

  test('the worktree panel’s Git check is answered only as a check, never an init', async () => {
    const w = world();
    expect(json(await call(w, 'POST', '/api/git-init', {checkOnly: true}))).toEqual({alreadyGit: true, hasCommit: true});
    expect(await call(w, 'POST', '/api/git-init', {path: '/fixture/one'})).toBe('fallback');
  });

  test('a branch made from the quick-worktree popover joins the target inventory once', async () => {
    const w = world({startFrom: {projectId: 'p1', newRoot: '/fixture/one/.claude/worktrees'}});
    const made = json(await call(w, 'POST', '/api/agent-runtime/workroom-start-from', {operation: 'branch', branch: 'az/new'}));
    const again = json(await call(w, 'POST', '/api/agent-runtime/workroom-start-from', {operation: 'branch', branch: 'az/new'}));
    expect(again.targetId).toBe(made.targetId);
    expect(again.created).toBe(false);
    const targets = json(await call(w, 'GET', '/api/agent-runtime/targets')).targets;
    expect(targets.filter((t: { targetId: string }) => t.targetId === made.targetId)).toHaveLength(1);
  });
});

describe('desktop variant table', () => {
  const ids = ['⑤a-1440', '⑤a-1024', '⑤b-1440', '⑤b-1024', '⑥a', '⑥b', '⑦b-popout', '⑦b-main', '⑧a', '⑧b', '⑧a-resume', '⑧b-control', 'S6'];
  const byId = new Map(desktopVariants.map(v => [v.id, v]));

  test('exactly the J3 variants, each on the shared App build in headless WebKit with a fake', () => {
    expect(desktopVariants.map(v => v.id)).toEqual(ids);
    for (const v of desktopVariants) {
      expect(v.surface).toBe('desktop');
      expect(v.engine).toBe('webkit');
      expect(v.touch).toBe(false);
      expect(v.prepareKey).toBe('desktop-app-build');
      expect(typeof v.installFake).toBe('function');
      expect(v.cadence).toBe('immediate');
      expect(v.paths.length).toBeGreaterThan(0);
      for (const path of v.paths) {
        expect(Object.keys(path.expect.sends).sort()).toEqual(['inputs', 'resumes', 'started', 'submissions']);
        expect(path.end.selector.length).toBeGreaterThan(0);
        expect(path.requires).toBeDefined();
      }
    }
    expect([1440, 1024].map(w => byId.get(`⑤a-${w}`)!.viewport.width)).toEqual([1440, 1024]);
    expect(byId.get('⑧a-resume')!.reference).toBe(true);
    expect(desktopVariants.filter(v => v.reference).map(v => v.id)).toEqual(['⑧a-resume']);
    expect(byId.get('S6')!.safety).toBe(true);
  });

  test('send expectations follow §1.5: one start for ⑤, none for viewing, one resume only where a resume is the way', () => {
    const sends = (vid: string, name: string) => byId.get(vid)!.paths.find(p => p.name === name)!.expect.sends;
    for (const vid of ['⑤a-1440', '⑤b-1440']) for (const name of ['target', 'current']) expect(sends(vid, name)).toEqual({inputs: 0, submissions: 0, started: 1, resumes: 0});
    for (const vid of ['⑥a', '⑥b', '⑦b-main']) for (const name of ['target', 'current']) expect(sends(vid, name)).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0});
    for (const vid of ['⑧a', '⑧b']) {
      expect(sends(vid, 'target')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0});
      expect(sends(vid, 'current').resumes).toBe(1);
    }
    expect(sends('⑧a-resume', 'target').resumes).toBe(1);
    expect(sends('S6', 'current')).toEqual({inputs: 0, submissions: 0, started: 0, resumes: 0});
  });

  test('paths that need what this harness lacks are blocked, and ⑥b falls back to its honest current path', () => {
    const usable = (bundle: string) => (path: { requires?: { testIds?: readonly string[]; features?: readonly string[] } }) => pathAvailable(path.requires ?? {}, bundle, new Set());
    const everything = desktopVariants.flatMap(v => v.paths.flatMap(p => p.requires?.testIds ?? [])).join(' ');
    expect(choosePath(byId.get('⑧b-control')!.paths, 'auto', usable(everything))).toEqual({ok: false, blockedBy: expect.stringContaining('M5 host bundle')});
    const sixB = choosePath(byId.get('⑥b')!.paths, 'auto', usable(everything));
    expect(sixB.ok && sixB.name).toBe('current');
    expect(byId.get('⑥b')!.paths.find(p => p.name === 'target')!.requires!.features).toContain('m4-d3-turn-store');
    // Without the M4/M5 test ids in the bundle, ⑤a and ⑧a fall back to today's path.
    const five = choosePath(byId.get('⑤a-1440')!.paths, 'auto', usable('workroom-new-task-sheet workroom-start-from-mode- workroom-start-from-create'));
    expect(five.ok && five.name).toBe('current');
    const eight = choosePath(byId.get('⑧a')!.paths, 'auto', usable('ai-terminal-session-finder'));
    expect(eight.ok && eight.name).toBe('current');
  });

  test('a restart only the fake models is labelled so in the record; no variant claims the M5 host bundle', () => {
    const restarted = ['⑥b', '⑧a', '⑧b', '⑧a-resume', '⑧b-control', 'S6'];
    for (const vid of restarted) expect(byId.get(vid)!.fake).toBe(RESTART_FAKE);
    expect(RESTART_FAKE).not.toContain('m5host');
    for (const v of desktopVariants) expect(v.fakeFeatures ?? []).not.toContain('m5host');
    for (const v of desktopVariants.filter(v => !restarted.includes(v.id))) expect(v.fake).toBe('rail');
  });

  test('⑦b-main’s target needs the D8 main-window button, which ⑦b-popout’s bundle string alone does not prove', () => {
    const paths = byId.get('⑦b-main')!.paths;
    const usable = (bundle: string) => (path: { requires?: { testIds?: readonly string[]; features?: readonly string[] } }) => pathAvailable(path.requires ?? {}, bundle, new Set());
    const railOnly = 'workroom-attention-jump tab-terminal-attention session-directory-row';
    const picked = choosePath(paths, 'auto', usable(railOnly));
    expect(picked.ok && picked.name).toBe('current');
    const withD8 = choosePath(paths, 'auto', usable(`${railOnly} workspace-attention-jump`));
    expect(withD8.ok && withD8.name).toBe('target');
  });

  test('the scenario data names the sessions it watches', () => {
    expect(new Set(Object.values(S)).size).toBe(4);
    expect(E.resumed).not.toBe(E.id);
  });
});

describe('recorder in a window the page opens', () => {
  /**
   * WebKit and Chromium keep a same-origin popup's initial about:blank Window when it loads its URL, so the init script runs
   * twice on one window. The second run must start the watch loop on the new document, or a journey that ends in that
   * window (⑦b-main) never sees its end. A minimal stand-in for the window: two documents, observers and frames counted.
   */
  test('the second run on the same window watches the new document, without adding a second set of listeners', () => {
    const source = readFileSync(join(import.meta.dir, '../scripts/perf/journeys/recorder.js'), 'utf8');
    const observed: unknown[] = [];
    const frames: (() => void)[] = [];
    let listeners = 0;
    const doc = (name: string) => ({name, documentElement: {name}, addEventListener: () => {}, querySelectorAll: () => []});
    const win: Record<string, unknown> = {addEventListener: () => { listeners += 1; }, __atzJourneyConfig: {watches: {end: {selector: '#x'}}}};
    class FakeObserver { constructor(_callback: unknown) {} observe(target: unknown) { observed.push(target); } }
    // `document` is a global read at call time (the window's current document), as in a browser.
    let current: ReturnType<typeof doc> | null = null;
    const scope = {
      window: win, get document() { return current; }, performance: {timeOrigin: 0, now: () => 0},
      requestAnimationFrame: (callback: () => void) => { frames.push(callback); return frames.length; }, MutationObserver: FakeObserver, getComputedStyle: () => ({}),
    };
    const run = (document: ReturnType<typeof doc>) => { current = document; new Function('scope', `with (scope) {\n${source}\n}`)(scope); };
    const blank = doc('about:blank'), page = doc('page');
    run(blank);
    const listenersAfterFirst = listeners;
    expect(listenersAfterFirst).toBeGreaterThan(0);
    expect(observed).toEqual([blank.documentElement]);
    run(page);
    expect(observed).toEqual([blank.documentElement, page.documentElement]);
    expect(listeners).toBe(listenersAfterFirst);
    // A third run on the same document starts nothing more.
    run(page);
    expect(observed).toHaveLength(2);
  });

  /**
   * A target that lands just under a sticky bar — on screen, covered, near an edge — is scrolled toward the middle, not
   * waited on until the actor's 30 s timeout. A toast or tooltip over it (not sticky) goes away by itself: no scroll.
   */
  test('a target covered by a sticky bar near an edge reads as off screen toward that edge; one covered in the middle does not', () => {
    const source = readFileSync(join(import.meta.dir, '../scripts/perf/journeys/recorder.js'), 'utf8');
    const element = (top: number) => ({
      isConnected: true, nodeType: 1, parentElement: null, hidden: false, disabled: false,
      getBoundingClientRect: () => ({left: 400, top, right: 600, bottom: top + 50, width: 200, height: 50}),
      getAttribute: () => null, hasAttribute: () => false, contains: (other: unknown) => other === undefined,
    });
    const cover = {nodeType: 1, parentElement: null};
    const toast = {nodeType: 1, parentElement: null};
    let target = element(10);
    let topmost: unknown = cover;
    const document = {documentElement: {}, addEventListener: () => {}, querySelector: () => target, querySelectorAll: () => [], elementFromPoint: () => topmost};
    const win: Record<string, unknown> = {addEventListener: () => {}, innerWidth: 1024, innerHeight: 768};
    const position = (node: unknown) => (node === cover ? 'sticky' : node === toast ? 'fixed' : 'static');
    const scope = {
      window: win, document, performance: {timeOrigin: 0, now: () => 0}, requestAnimationFrame: () => 0,
      MutationObserver: class { observe() {} }, getComputedStyle: (node: unknown) => ({visibility: 'visible', display: 'block', opacity: '1', position: position(node), overflowY: 'visible'}),
    };
    new Function('scope', `with (scope) {\n${source}\n}`)(scope);
    const journey = win.__atzJourney as { targetState: (selector: string) => { visible: boolean; offscreen: string | null } };
    expect(journey.targetState('#launch')).toMatchObject({visible: false, offscreen: 'up'});
    target = element(700);
    expect(journey.targetState('#launch')).toMatchObject({visible: false, offscreen: 'down'});
    target = element(360); // in the middle, under a dialog: not a scroll
    expect(journey.targetState('#launch')).toMatchObject({visible: false, offscreen: null});
    target = element(10);
    topmost = toast; // a toast near the top edge: wait for it, do not scroll
    expect(journey.targetState('#launch')).toMatchObject({visible: false, offscreen: null});
    topmost = target;
    expect(journey.targetState('#launch')).toMatchObject({visible: true, offscreen: null});
  });

  /**
   * ⑤b at 1024×768 (review finding): in browser mode the App puts `transform: scale(1.25)` on #root (src/uiZoom.ts), so a
   * wheel of d scroller pixels moves the target 1.25·d on screen. The scroll asked for is in the scroller's own pixels, so
   * one burst lands the target in the middle — not 1.25× past it under the prompt bar, which cost a second counted burst.
   */
  test('under a 1.25 root scale one wheel burst of scrollBy lands an off-screen target in the middle', () => {
    const source = readFileSync(join(import.meta.dir, '../scripts/perf/journeys/recorder.js'), 'utf8');
    const SCALE = 1.25, VH = 768, BASE_TOP = 1900; // the launcher's top on screen before any scroll
    const scroller = {
      nodeType: 1, parentElement: null, hidden: false, getAttribute: () => null, hasAttribute: () => false, scrollTop: 0, scrollHeight: 4000, clientHeight: 600, offsetHeight: 600,
      getBoundingClientRect: () => ({left: 0, top: 30, right: 1024, bottom: 30 + 600 * SCALE, width: 1024, height: 600 * SCALE}),
    };
    const rectOf = () => { const top = BASE_TOP - scroller.scrollTop * SCALE; return {left: 400, top, right: 600, bottom: top + 40, width: 200, height: 40}; };
    const target = {
      isConnected: true, nodeType: 1, parentElement: scroller, hidden: false, disabled: false,
      getBoundingClientRect: rectOf, getAttribute: () => null, hasAttribute: () => false, contains: (other: unknown) => other === target,
    };
    const document = {documentElement: {}, body: {}, addEventListener: () => {}, querySelector: () => target, querySelectorAll: () => [],
      elementFromPoint: (_x: number, y: number) => { const r = rectOf(); return y >= r.top && y <= r.bottom ? target : scroller; }};
    const win: Record<string, unknown> = {addEventListener: () => {}, innerWidth: 1024, innerHeight: VH};
    const scope = {
      window: win, document, performance: {timeOrigin: 0, now: () => 0}, requestAnimationFrame: () => 0, MutationObserver: class { observe() {} },
      getComputedStyle: (node: unknown) => ({visibility: 'visible', display: 'block', opacity: '1', position: 'static', overflowY: node === scroller ? 'auto' : 'visible'}),
    };
    new Function('scope', `with (scope) {\n${source}\n}`)(scope);
    const journey = win.__atzJourney as { targetState: (selector: string) => { visible: boolean; offscreen: string | null; scale: number; scrollBy: number; cy: number } };
    const before = journey.targetState('#launch');
    expect(before).toMatchObject({visible: false, offscreen: 'down'});
    expect(before.scale).toBeCloseTo(SCALE, 6);
    expect(before.scrollBy).toBeCloseTo((before.cy - VH / 2) / SCALE, 6);
    scroller.scrollTop += Math.round(before.scrollBy); // the actor's one burst: page.mouse.wheel(0, round(scrollBy))
    const after = journey.targetState('#launch');
    expect(after).toMatchObject({visible: true, offscreen: null});
    expect(Math.abs(after.cy - VH / 2)).toBeLessThan(2);
  });
});
