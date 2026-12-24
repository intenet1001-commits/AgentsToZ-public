#!/usr/bin/env bun
/**
 * Journey scoring (M6) — the automatic runner (M6-DESIGN §1.2, §2, §3.4).
 *
 *   nice -n 10 bun scripts/perf/journeys/run-journeys.ts [--runs 30] [--only id,id] [--engines webkit,chromium]
 *     [--path auto|current|target] [--steps-only] [--fresh-browser] [--out <dir> | <file.json>] [--scenarios <dir>]
 *
 * - One runner at a time (`$TMPDIR/agentstoz-journeys/.lock`). Before each run it waits while the machine is loaded
 *   (load1 > 0.7 × CPUs, at most 120 s) and marks the run noisy when it had to go anyway.
 * - Fixtures only. Only the run's static server is reachable; every other request a fake did not answer is recorded and
 *   aborted, and a foreign host aborts the set.
 *   `/api/*` of the static server is answered 404 and counted as unmocked (a fake registered by a variant wins over it).
 * - Never resends: a run that fails after its first counted action is a failure, never replaced. Runs that were invalid
 *   before T0 (or before the first send for count-mismatch/unmocked/timeout) are replaced, at most 3 times per set.
 * - Dialogs are recorded and left open; only `actor.acceptDialog()` accepts one. A dialog still open at the end is an
 *   `unexpected-dialog` failure.
 * - Isolation: browsers get HOME/TMPDIR/XDG_* in a fresh mkdtemp; the real app data, ~/.claude, ~/.codex, ~/.gemini,
 *   ~/.hermes and the login keychain are snapshotted before and after the set (any change makes the set invalid), and
 *   every run takes an `lsof` sample of the runner, its children and the browser's helpers that run with the isolated
 *   HOME (WebKit's XPC helpers are not children); a WebKit run whose helpers could not be found is reported.
 * - Outputs go outside the repo by default: `$TMPDIR/agentstoz-journeys/<stamp>-<head7>/{runs.jsonl,journeys.json,journeys.md}`.
 *   `--out <file.json>` also copies journeys.json there; `--out <dir>` writes the three files there instead.
 */
import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {cpus, getPriority, loadavg, tmpdir} from 'node:os';
import {dirname, extname, join, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Browser, BrowserContext, Dialog, Page} from 'playwright';
import {deriveBuildNumber, gitRunner, readBuildNumberFile} from '../../../buildVersion';
import {RESERVED_LOOPBACK_PORTS, realHome} from '../../emulator-e2e/environment';
import {captureEnvironment, load, REPO_ROOT} from '../environment';
import {acquireLock} from './lock';
import {browserHelperPids, compareSnapshots, descendantPids, isolationRoots, lsofSample, snapshotRoots} from './isolation';
import {
  choosePath, classifyRun, DEFAULT_RUNS, END_CONDITION_LIMIT_MS, loadGate, nextSetStep, pathAvailable, runIdentity,
  runTimeLimitMs, sendExcess, sendMismatch, setNoisy, type RunIdentity,
} from './runPolicy';
import {
  JOURNEY_SCORES_KIND, JOURNEY_SCORES_SCHEMA_VERSION, validateJourneyScores, validateRunRecord, ZERO_MAC_COUNTS,
  type ActorLogEntry, type Cadence, type HarnessMark, type JourneyScores, type MacCounts, type RecordedEvent, type RunRecord,
  type SendCounts, type VariantSummary,
} from './schema';
import {countSteps, crossCheck, firstTrueAt, stepsDetail} from './stepCount';
import {buildVerdicts, compatFromSummaries, summarizeVariant, validateCompetitors, verdictLabel, type CompetitorsFile, type VerdictRow} from './verdict';

const HERE = import.meta.dir;
const SCENARIO_DIR = join(HERE, 'scenarios');

// ───────────────────────── arguments ─────────────────────────

export interface JourneyArgs {
  runs: number;
  only: string[] | null;
  engines: string[] | null;
  path: 'auto' | 'current' | 'target';
  stepsOnly: boolean;
  freshBrowser: boolean;
  /** Where the three output files go. Defaults to a folder under `$TMPDIR/agentstoz-journeys/` — never the repo. */
  outDir: string;
  /** `--out <file.json>`: an extra copy of journeys.json the person chose to keep. */
  keepJson: string | null;
  /** `--scenarios <dir>`: load variants from another folder (fixture scenarios for harness checks). */
  scenarioDir: string;
}

export const journeysTmpRoot = (tmp = tmpdir()): string => join(tmp, 'agentstoz-journeys');
export const defaultOutDir = (stamp: string, head7: string, tmp = tmpdir()): string => join(journeysTmpRoot(tmp), `${stamp}-${head7}`);

const list = (value: string) => value.split(',').map(part => part.trim()).filter(Boolean);

export function parseArgs(argv: readonly string[], defaults: { stamp: string; head7: string; tmp?: string }): JourneyArgs {
  const args: JourneyArgs = {
    runs: DEFAULT_RUNS, only: null, engines: null, path: 'auto', stepsOnly: false, freshBrowser: false,
    outDir: defaultOutDir(defaults.stamp, defaults.head7, defaults.tmp), keepJson: null, scenarioDir: SCENARIO_DIR,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`);
      i += 1;
      return next;
    };
    switch (flag) {
      case '--runs': {
        const runs = Number(value());
        if (!Number.isInteger(runs) || runs < 1 || runs > 200) throw new Error('--runs must be an integer from 1 to 200');
        args.runs = runs;
        break;
      }
      case '--only': args.only = list(value()); break;
      case '--engines': args.engines = list(value()); break;
      case '--path': {
        const mode = value();
        if (mode !== 'auto' && mode !== 'current' && mode !== 'target') throw new Error('--path must be auto, current or target');
        args.path = mode;
        break;
      }
      case '--steps-only': args.stepsOnly = true; break;
      case '--fresh-browser': args.freshBrowser = true; break;
      case '--out': {
        const out = resolve(value());
        if (extname(out) === '.json') args.keepJson = out; else args.outDir = out;
        break;
      }
      case '--scenarios': args.scenarioDir = resolve(value()); break;
      default: throw new Error(`unknown argument: ${flag}`);
    }
  }
  return args;
}

// ───────────────────────── variants ─────────────────────────

export interface WatchSpec { selector: string; attr?: [string, string]; text?: string; count?: number }
export interface StartState { pages: number; scrollTop?: number; focus?: string | null; visible?: string[]; hidden?: string[] }
/** A prepared bundle. Nothing but its static server is reachable: a fake answers its own hosts with its own routes. */
export interface Prepared { root: string; files: string[] | 'all'; bundleText: string }
export interface ScenarioContext { url: (path: string) => string; identity: RunIdentity; run: number }
/** A run's fake. `firstSendAt` is the epoch ms at which it received the run's first input, submission, start or resume. */
export interface RunFake { counts: () => MacCounts; firstSendAt?: () => number | null; close: () => Promise<void> }
export interface JourneyPath {
  name: 'current' | 'target';
  needs?: string;
  requires?: { testIds?: readonly string[]; features?: readonly string[] };
  expect: { sends: SendCounts };
  sends?: number;
  startState: StartState;
  end: WatchSpec;
  firstVisible?: WatchSpec;
  firstVisibleDef?: string;
  firstVisibleProxy?: boolean;
  saved?: WatchSpec;
  reflect?: WatchSpec;
  /** Uncounted setup (pairing, first visit, restart). Pages it opens exist before T0. */
  setup?: (context: BrowserContext, ctx: ScenarioContext) => Promise<void>;
  run: (actor: unknown, probe: unknown, ctx: ScenarioContext) => Promise<void>;
}
export interface JourneyVariant {
  id: string;
  journey: string;
  surface: 'phone' | 'desktop';
  engine: 'webkit' | 'chromium';
  viewport: { width: number; height: number };
  touch: boolean;
  reference: boolean;
  calibration?: boolean;
  expectedSteps?: number;
  safety?: boolean;
  fake: string;
  fakeFeatures?: string[];
  cadence: Cadence;
  startStateName: string;
  prepareKey: string;
  prepare: () => Promise<Prepared>;
  /** Registers the variant's fakes on the run's context (after the runner's catch-all, so they match first). */
  installFake?: (context: BrowserContext, ctx: ScenarioContext) => Promise<RunFake>;
  paths: JourneyPath[];
}

export async function loadVariants(dir = SCENARIO_DIR): Promise<{ variants: JourneyVariant[]; files: string[] }> {
  const files = readdirSync(dir).filter(name => name.endsWith('.mjs')).sort().map(name => join(dir, name));
  const variants: JourneyVariant[] = [];
  for (const file of files) {
    const module = await import(pathToFileURL(file).href) as { default?: JourneyVariant[] };
    for (const variant of module.default ?? []) variants.push(variant);
  }
  const ids = new Set<string>();
  for (const variant of variants) {
    if (ids.has(variant.id)) throw new Error(`duplicate variant id: ${variant.id}`);
    ids.add(variant.id);
  }
  return {variants, files};
}

/** Which variants a set runs: `--only` names them; otherwise every non-calibration variant. `--engines` narrows. */
export function selectVariants(variants: readonly JourneyVariant[], args: Pick<JourneyArgs, 'only' | 'engines'>): JourneyVariant[] {
  if (args.only) {
    const unknown = args.only.filter(id => !variants.some(variant => variant.id === id));
    if (unknown.length) throw new Error(`unknown variant: ${unknown.join(', ')}`);
  }
  return variants.filter(variant => (args.only ? args.only.includes(variant.id) : !variant.calibration)
    && (!args.engines || args.engines.includes(variant.engine)));
}

// ───────────────────────── static server ─────────────────────────

interface StaticServer { port: number; origin: string; requests: number; stop: () => void }

function serveStatic(prepared: Prepared): StaticServer {
  const root = realpathSync(prepared.root);
  const allowed = prepared.files === 'all' ? null : new Set(prepared.files);
  const state = {requests: 0};
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      state.requests += 1;
      const url = new URL(request.url);
      // Harness mode: an /api request nobody faked is a 404, never index.html (M6-DESIGN §1.8).
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return new Response('unmocked', {status: 404});
      let relativePath = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      if (allowed && !allowed.has(relativePath)) return new Response('not served', {status: 404});
      const file = resolve(root, relativePath);
      if (file !== root && !file.startsWith(root + sep)) return new Response('outside root', {status: 403});
      if (!existsSync(file) || !statSync(file).isFile()) {
        if (allowed || extname(relativePath)) return new Response('not found', {status: 404});
        relativePath = 'index.html';
        return new Response(Bun.file(join(root, relativePath)));
      }
      return new Response(Bun.file(file));
    },
  });
  const port = server.port ?? 0;
  if ((RESERVED_LOOPBACK_PORTS as readonly number[]).includes(port)) {
    server.stop(true);
    throw new Error(`static server got reserved port ${port}`);
  }
  return {port, origin: `127.0.0.1:${port}`, get requests() { return state.requests; }, stop: () => server.stop(true)};
}

// ───────────────────────── one run ─────────────────────────

interface Actor { actor: unknown; probe: unknown; log: ActorLogEntry[]; sendsUsed: () => number }
interface ActorModule { createActor: (session: unknown) => Actor; HarnessError: new (...args: unknown[]) => Error & { code: string } }
interface PendingDialog { accept: () => Promise<void>; type: () => string }

interface RunInput {
  browser: Browser;
  variant: JourneyVariant;
  path: JourneyPath;
  server: StaticServer;
  setIndex: number;
  run: number;
  stepsOnly: boolean;
  forbiddenRoots: string[];
  /** The browser's install directory, to find its helper processes, and the isolated HOME they run with. */
  helperDir: string | null;
  isolatedHome: string;
  actorModule: ActorModule;
  appVersion: string;
  build: number | null;
}

interface RunOutcome { record: RunRecord; abortSet: boolean; abortReason: string | null; foreignHosts: string[]; helperPids: number }

const sleep = (ms: number) => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const SETTLE_MS = 300;

async function waitForLoad(): Promise<{ waitedMs: number; noisy: boolean }> {
  const started = Date.now();
  for (;;) {
    const gate = loadGate(loadavg()[0] ?? 0, cpus().length, Date.now() - started);
    if (gate === 'go') return {waitedMs: Date.now() - started, noisy: false};
    if (gate === 'go-noisy') return {waitedMs: Date.now() - started, noisy: true};
    await sleep(5_000);
  }
}

/** First time any page's watch turned true at or after `from`; also whether some page held it true at `from`. */
function firstTrueAny(edges: Map<number, { t: number; value: boolean }[]> | undefined, from: number): { at: number | null; trueAtStart: boolean } {
  let at: number | null = null;
  let trueAtStart = false;
  for (const list of edges?.values() ?? []) {
    const result = firstTrueAt(list, from);
    if (result.trueAtStart) trueAtStart = true;
    if (result.at !== null && (at === null || result.at < at)) at = result.at;
  }
  return {at, trueAtStart};
}

async function startStateProblems(context: BrowserContext, state: StartState, pendingDialogs: number): Promise<string[]> {
  const problems: string[] = [];
  const pages = context.pages();
  if (pages.length !== state.pages) problems.push(`pages ${pages.length} ≠ ${state.pages}`);
  if (pendingDialogs) problems.push(`${pendingDialogs} dialogs open`);
  for (const page of pages) {
    const found = await page.evaluate(({scrollTop, focus, visible, hidden}) => {
      const out: string[] = [];
      const top = document.scrollingElement?.scrollTop ?? 0;
      if (top !== scrollTop) out.push(`scrollTop ${top}`);
      const active = document.activeElement;
      const focusOk = focus ? active?.matches(focus) : (!active || active === document.body);
      if (!focusOk) out.push('focus is not where the variant expects');
      const journey = (window as unknown as { __atzJourney: { visibleNow: (el: Element | null) => boolean } }).__atzJourney;
      for (const selector of visible) if (!journey.visibleNow(document.querySelector(selector))) out.push(`not visible: ${selector}`);
      for (const selector of hidden) if (journey.visibleNow(document.querySelector(selector))) out.push(`visible: ${selector}`);
      return out;
    }, {scrollTop: state.scrollTop ?? 0, focus: state.focus ?? null, visible: state.visible ?? [], hidden: state.hidden ?? []});
    problems.push(...found);
  }
  return problems;
}

/**
 * The first send as the fake saw it (§1.6). `received` decides classification; `atMs` is relative to T0 (clamped to 0
 * when the app sent before the first action), and null when the fake keeps no time or there was no T0.
 */
export function firstSendFromFake(counts: MacCounts, fakeFirstSendAt: number | null, t0: number | null): { received: boolean; atMs: number | null } {
  const received = counts.inputs + counts.submissions + counts.started + counts.resumes > 0;
  if (!received || fakeFirstSendAt === null || t0 === null) return {received, atMs: null};
  return {received, atMs: Math.max(0, Math.round(fakeFirstSendAt - t0))};
}

/** The end condition must turn true within END_CONDITION_LIMIT_MS of T0 (§1.5), else the run fails as end-not-seen. */
export function endConditionReason(t0: number | null, tEnd: number | null): 'end-not-seen' | null {
  if (t0 === null || tEnd === null) return 'end-not-seen';
  return tEnd - t0 > END_CONDITION_LIMIT_MS ? 'end-not-seen' : null;
}

/** The runner waits for the end condition until T0 + END_CONDITION_LIMIT_MS (review R11), never longer. */
export const endWaitDeadline = (t0: number): number => t0 + END_CONDITION_LIMIT_MS;

export type RouteDecision = 'local' | 'pass' | 'unmocked' | 'foreign';

/**
 * The network fence (review R2). Only the run's static server is reachable, and its /api is answered 404 as unmocked.
 * A fake answers its own hosts with routes registered after the catch-all, so they never get here; anything that does
 * get here from another host — even one a fake meant to answer — is foreign and aborts the set.
 */
export function routeDecision(url: URL, origin: string): RouteDecision {
  if (url.protocol === 'data:' || url.protocol === 'blob:') return 'local';
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) || url.host !== origin) return 'foreign';
  if (url.protocol.startsWith('http') && (url.pathname === '/api' || url.pathname.startsWith('/api/'))) return 'unmocked';
  return 'pass';
}

/**
 * Add the invariant reasons to a run's reasons (§1.5). A foreign host and an unmocked request always count, whatever
 * stopped the run first (review R3); send and dialog checks only mean something once the run reached T0.
 */
export function invariantReasons(reasons: readonly string[], input: { foreignHosts: number; unmocked: number; sendOver: readonly string[]; sendUnder: readonly string[]; pendingDialogs: number; beforeT0: boolean }): string[] {
  const out = [...reasons];
  const startFailed = out[0] === 'start-state';
  if (input.foreignHosts > 0 && !out.includes('foreign-host')) out.unshift('foreign-host');
  if (input.unmocked > 0 && !out.includes('unmocked')) out.push('unmocked');
  // Too many sends is a duplicate (send-count, a safety violation) even before T0: the app sent on its own. Too few is
  // the journey not done (send-missing). A dialog left open only matters once the run began.
  if (input.sendOver.length) out.push('send-count');
  if (input.sendUnder.length) out.push('send-missing');
  if (!startFailed && !input.beforeT0 && input.pendingDialogs) out.push('unexpected-dialog');
  return out;
}

async function runOnce(input: RunInput): Promise<RunOutcome> {
  const {browser, variant, path, server, run} = input;
  const {waitedMs, noisy} = await waitForLoad();
  const loadNow = load();
  const identity = runIdentity(input.setIndex, run);
  const ctx: ScenarioContext = {url: p => `http://${server.origin}${p.startsWith('/') ? p : `/${p}`}`, identity, run};

  const events: RecordedEvent[] = [];
  const marks: HarnessMark[] = [];
  const edges = new Map<string, Map<number, { t: number; value: boolean }[]>>();
  const pageIndex = new WeakMap<Page, number>();
  let nextPage = 0;
  const pending: PendingDialog[] = [];
  let dialogs = 0;
  let pageErrors = 0;
  let unmocked = 0;
  const aborted: { host: string; path: string }[] = [];
  const foreignHosts = new Set<string>();
  let currentPage: Page | null = null;

  const watches: Record<string, WatchSpec> = {end: path.end};
  if (path.firstVisible) watches.firstVisible = path.firstVisible;
  if (path.saved) watches.saved = path.saved;
  if (path.reflect) watches.reflect = path.reflect;

  let context: BrowserContext | null = null;
  let fake: RunFake | null = null;
  let reasons: string[] = [];
  let beforeT0 = true;
  let setupDoneAt = Date.now();
  let actorState: Actor | null = null;
  let tEnd: number | null = null;
  let t0: number | null = null;
  let count: ReturnType<typeof countSteps> | null = null;

  try {
    try {
      // Mobile emulation only in Chromium, as the phone e2e do (tests/remote-phone-layout.e2e.mjs): WebKit's isMobile has no wheel.
      context = await browser.newContext({viewport: variant.viewport, deviceScaleFactor: variant.touch ? 2 : 1, hasTouch: variant.touch, isMobile: variant.touch && variant.engine === 'chromium', serviceWorkers: 'block'});
    } catch { reasons = ['browser-start']; throw new Error('stop'); }

    // Wiring the context (bindings, init scripts, routes) is part of starting the browser: a failure here is browser-start.
    reasons = ['browser-start'];
    await context.exposeBinding('__atzJourneyEmit', (source, kind: string, payload: Record<string, unknown>) => {
      const index = source.page ? pageIndex.get(source.page) ?? -1 : -1;
      if (kind === 'event') events.push(payload as unknown as RecordedEvent);
      else if (kind === 'edge') {
        const name = String(payload.name);
        const perPage = edges.get(name) ?? new Map();
        edges.set(name, perPage);
        const list = perPage.get(index) ?? [];
        perPage.set(index, list);
        list.push({t: Number(payload.t), value: Boolean(payload.value)});
      }
    });
    await context.addInitScript({content: `window.__atzJourneyConfig = ${JSON.stringify({watches})};`});
    await context.addInitScript({path: join(HERE, 'recorder.js')});
    // Catch-all first: later routes (the variant's fakes) match before it.
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      const decision = routeDecision(url, server.origin);
      if (decision === 'local' || decision === 'pass') return route.fallback();
      const host = url.host;
      if (decision === 'unmocked') {
        unmocked += 1;
        aborted.push({host, path: url.pathname});
        return route.fulfill({status: 404, body: 'unmocked'});
      }
      foreignHosts.add(host || url.protocol);
      aborted.push({host, path: url.pathname});
      return route.abort('blockedbyclient');
    });
    await context.routeWebSocket(/.*/, ws => {
      const url = new URL(ws.url());
      if (routeDecision(url, server.origin) === 'pass') { ws.connectToServer(); return; }
      foreignHosts.add(url.host);
      aborted.push({host: url.host, path: url.pathname});
      void ws.close({code: 1008, reason: 'blocked by the journey harness'});
    });
    context.on('page', page => {
      pageIndex.set(page, nextPage++);
      currentPage = page;
      page.on('dialog', (dialog: Dialog) => {
        dialogs += 1;
        const entry: PendingDialog = {
          type: () => dialog.type(),
          accept: async () => { const at = pending.indexOf(entry); if (at >= 0) pending.splice(at, 1); await dialog.accept(); },
        };
        pending.push(entry);
      });
      page.on('pageerror', () => { pageErrors += 1; });
      page.on('close', () => { if (currentPage === page) currentPage = context?.pages().at(-1) ?? null; });
    });
    reasons = [];
    if (variant.installFake) {
      try { fake = await variant.installFake(context, ctx); } catch { reasons = ['fake-start']; throw new Error('stop'); }
    }
    // Reaching the declared start state (setup, its checks, the end condition still false) — a failure is start-state.
    reasons = ['start-state'];
    if (path.setup) {
      try { await path.setup(context, ctx); } catch (error) { throw new Error(`start-state: setup failed — ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); }
    }
    await sleep(SETTLE_MS);
    setupDoneAt = Date.now();
    const problems = await startStateProblems(context, path.startState, pending.length);
    if (problems.length) throw new Error(`start-state: ${problems.join('; ')}`);
    if (firstTrueAny(edges.get('end'), setupDoneAt).trueAtStart) throw new Error('start-state: the end condition is already true');
    reasons = [];

    const actorModule = input.actorModule;
    const pageOf = () => {
      if (!currentPage) throw new actorModule.HarnessError('target-not-ready', 'no page is open');
      return currentPage;
    };
    actorState = actorModule.createActor({
      surface: variant.surface,
      page: pageOf,
      newPage: async () => { const page = await context!.newPage(); currentPage = page; return page; },
      mark: (kind: HarnessMark['kind'], target: string | null = null) => { marks.push({kind, t: Date.now(), target}); },
      pendingDialogs: () => pending,
      sends: path.sends ?? 1,
    });

    const limitMs = runTimeLimitMs({safety: variant.safety, stepsOnly: input.stepsOnly});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scenario = path.run(actorState.actor, actorState.probe, ctx);
    scenario.catch(() => {});
    try {
      await Promise.race([scenario, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timeout'), {code: 'harness-timeout'})), limitMs); })]);
    } catch (error) {
      reasons = [String((error as { code?: string }).code ?? 'scenario-error')];
      console.error(`  ${variant.id} #${run}: ${reasons[0]} — ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    } finally { clearTimeout(timer); }
    beforeT0 = marks.length === 0 && events.every(event => !event.trusted || event.t < setupDoneAt);

    // End condition: the first time it turned true after T0, waiting at most until T0 + END_CONDITION_LIMIT_MS.
    const provisional = countSteps(events, marks, {setupDoneAt, tEnd: null});
    t0 = provisional.ops[0]?.t ?? null;
    if (t0 !== null) {
      const deadline = endWaitDeadline(t0);
      while (Date.now() < deadline && firstTrueAny(edges.get('end'), t0).at === null && !reasons.length) await sleep(50);
      tEnd = firstTrueAny(edges.get('end'), t0).at;
    }
    await sleep(SETTLE_MS); // let in-flight binding calls land
    count = countSteps(events, marks, {setupDoneAt, tEnd});
    t0 = count.ops[0]?.t ?? t0;
    if (!reasons.length) { const endReason = endConditionReason(t0, tEnd); if (endReason) reasons.push(endReason); }
    if (!reasons.length) {
      const check = crossCheck(count, actorState.log);
      if (!check.ok) reasons.push('count-mismatch');
    }
  } catch (error) {
    if (!reasons.length) reasons = ['harness-error'];
    if (reasons[0] === 'start-state' && error instanceof Error) console.error(`  ${variant.id} #${run}: ${error.message}`);
  }

  // Invariants (§1.5): sends, unmocked requests, dialogs left open, foreign hosts.
  const mac: MacCounts = fake ? fake.counts() : {...ZERO_MAC_COUNTS};
  const sendOver = sendExcess(path.expect.sends, mac);
  const sendUnder = sendMismatch(path.expect.sends, mac).filter(problem => !sendOver.includes(problem));
  reasons = invariantReasons(reasons, {foreignHosts: foreignHosts.size, unmocked, sendOver, sendUnder, pendingDialogs: pending.length, beforeT0});
  const firstSend = firstSendFromFake(mac, fake?.firstSendAt?.() ?? null, t0);
  const firstSendAt = firstSend.atMs;
  const classification = classifyRun({reason: reasons[0] ?? null, beforeT0, sendReceived: firstSend.received});
  const failureReason = classification.reason === null ? null : [classification.reason, ...reasons.slice(1)].join(',');

  const helpers = input.helperDir ? browserHelperPids(input.helperDir, input.isolatedHome) : [];
  const lsof = lsofSample([...new Set([...descendantPids(process.pid), ...helpers])], input.forbiddenRoots);
  const helperNote = variant.engine === 'webkit' && !helpers.length ? 'lsof: WebKit helper processes not attributed; the sample covers the UI process only' : '';
  try { await fake?.close(); } catch {}
  try { await context?.close(); } catch {}

  const rel = (at: number | null) => (at === null || t0 === null ? null : Math.max(0, Math.round(at - t0)));
  const firstVisible = path.firstVisible && t0 !== null ? firstTrueAny(edges.get('firstVisible'), t0).at : null;
  const record: RunRecord = {
    product: 'AZ',
    app_version: input.appVersion,
    build: input.build,
    journey: variant.journey,
    variant: variant.id,
    path: path.name,
    route: variant.fake === 'none' ? 'static' : `fixture-${variant.fake}`,
    device: `${variant.engine}-${variant.viewport.width}x${variant.viewport.height}${variant.touch ? '-touch' : ''}`,
    run,
    start_state: variant.startStateName,
    start_state_ok: !reasons.includes('start-state'),
    cadence: variant.cadence,
    reference: variant.reference,
    fake: variant.fake,
    steps: count && t0 !== null ? count.steps : null,
    steps_detail: count && t0 !== null ? stepsDetail(count, t0, tEnd) : [],
    t_first_visible_ms: rel(firstVisible),
    t_first_visible_def: path.firstVisibleDef ?? null,
    t_first_visible_proxy: path.firstVisibleProxy ?? false,
    t_saved_ms: path.saved && t0 !== null ? rel(firstTrueAny(edges.get('saved'), t0).at) : null,
    t_end_ms: input.stepsOnly ? null : rel(tEnd),
    t_reflect_ms: path.reflect && t0 !== null ? rel(firstTrueAny(edges.get('reflect'), t0).at) : null,
    success: classification.success,
    failure_reason: failureReason,
    first_send_at_ms: firstSendAt,
    valid: classification.valid,
    replaced: false,
    seed: identity.seed,
    host_ids_fresh: true,
    loadavg: loadNow,
    load_wait_ms: waitedMs,
    noisy,
    mac,
    dialogs,
    page_errors: pageErrors,
    unmocked,
    aborted,
    lsof_hits: lsof.hits.length,
    notes: [lsof.hits.length ? `lsof: ${lsof.hits.length} open files under protected roots` : '', helperNote].filter(Boolean).join('; '),
  };
  if (input.stepsOnly) record.t_first_visible_ms = record.t_saved_ms = record.t_reflect_ms = null;
  return {record, abortSet: classification.abortSet, abortReason: classification.abortSet ? classification.reason : null, foreignHosts: [...foreignHosts], helperPids: helpers.length};
}

// ───────────────────────── a set ─────────────────────────

interface VariantResult { variant: JourneyVariant; path: JourneyPath | null; blockedBy: string | null; runs: RunRecord[]; inconclusive: boolean }

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * Playwright installs its own SIGINT/SIGTERM/SIGHUP handlers by default and kills the browser itself, racing our
 * shutdown (review R1). The runner owns signals: it marks the set interrupted, closes browsers and releases the lock.
 */
export function browserLaunchOptions(env: Record<string, string>) {
  return {headless: true, env, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false} as const;
}

/** Exit codes (documented in docs/claude/performance.md). 0 only for a valid set. */
export const EXIT_CODES = {ok: 0, runnerError: 1, lockRefused: 2, invalidSet: 3, interrupted: 130} as const;

export function exitCodeFor(outcome: { valid: boolean; interrupted: boolean }): number {
  if (outcome.interrupted) return EXIT_CODES.interrupted;
  return outcome.valid ? EXIT_CODES.ok : EXIT_CODES.invalidSet;
}

/**
 * A synchronous backstop for any exit path that skips the async cleanup (a second Ctrl-C, process.exit from a
 * library, an uncaught error): release the lock and remove the temporary HOME. Both steps are idempotent.
 */
export function installExitBackstop(release: () => void, tempDir: string): () => void {
  const backstop = () => {
    try { release(); } catch {}
    try { rmSync(tempDir, {recursive: true, force: true}); } catch {}
  };
  process.on('exit', backstop);
  return () => { process.off('exit', backstop); };
}

async function launch(engine: JourneyVariant['engine'], env: Record<string, string>): Promise<Browser> {
  const playwright = await import('playwright');
  return playwright[engine].launch(browserLaunchOptions(env));
}

function isolatedBrowserEnv(base: string): Record<string, string> {
  const dirs = {HOME: 'home', TMPDIR: 'tmp', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state'};
  const env: Record<string, string> = {PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8'};
  for (const [key, name] of Object.entries(dirs)) { const dir = join(base, name); mkdirSync(dir, {recursive: true}); env[key] = key === 'TMPDIR' ? `${dir}/` : dir; }
  return env;
}

function powerSource(): string {
  const out = Bun.spawnSync(['/usr/bin/pmset', '-g', 'batt'], {stdout: 'pipe', stderr: 'ignore', env: {PATH: '/usr/bin:/bin'}}).stdout.toString();
  return out.includes("'AC Power'") ? 'AC' : out.includes("'Battery Power'") ? 'battery' : 'unknown';
}

function lowPowerMode(): boolean | null {
  const out = Bun.spawnSync(['/usr/bin/pmset', '-g'], {stdout: 'pipe', stderr: 'ignore', env: {PATH: '/usr/bin:/bin'}}).stdout.toString();
  const match = /lowpowermode\s+(\d)/.exec(out);
  return match ? match[1] === '1' : null;
}

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
function fmtTime(summary: VariantSummary['timeMs']): string {
  if ('p50' in summary) return `${fmtMs(summary.p50)} / ${fmtMs(summary.p95)}`;
  if ('max' in summary) return `≤${fmtMs(summary.max)}(최대, n=${summary.n})`;
  return '—';
}

export function renderMarkdown(scores: JourneyScores, header: { date: string; head7: string; dirty: boolean; build: number | null; machine: string; load: [number, number]; nice: number; power: string }): string {
  const lines = [
    `# 여정 채점 — ${header.date} · ${header.head7}(${header.dirty ? 'dirty' : 'dirty 아님'}) · 빌드 ${header.build ?? '?'} · ${header.machine} · loadavg ${header.load[0]}→${header.load[1]} · nice ${header.nice} · ${header.power}`,
    '',
    scores.valid ? '- 세트: 유효' : `- 세트: **무효** — ${scores.invalidReasons.join('; ')}`,
  ];
  const helperNote = (scores.environment as { isolation?: { webkitHelpers?: { note?: string | null } } }).isolation?.webkitHelpers?.note;
  if (helperNote) lines.push(`- 격리 표본: ${helperNote}`);
  const verdicts = scores.verdicts as VerdictRow[];
  const journeys = [...new Set(scores.variants.map(variant => variant.journey))];
  for (const journey of journeys) {
    lines.push('', `### ${journey}`, '| 제품 | 변형 | 출처 | 경로 | 조작 수 (최소/중앙/최대) | 완료 시간 p50/p95 | 첫 화면 p50/p95 | 성공 | 확신도 |', '|---|---|---|---|---|---|---|---|---|');
    for (const variant of scores.variants.filter(v => v.journey === journey)) {
      const steps = variant.steps ? `${variant.steps.min}/${variant.steps.median}/${variant.steps.max}${variant.steps.wobble ? ' (흔들림)' : ''}` : '—';
      const path = variant.blockedBy ? `blocked: ${variant.blockedBy}` : variant.path ?? '—';
      lines.push(`| AZ | ${variant.id}${variant.reference ? ' (참고)' : ''} | 자동(${variant.cadence}) | ${path} | ${steps} | ${fmtTime(variant.timeMs)} | ${fmtTime(variant.tFirstVisibleMs)} | ${variant.success}/${variant.valid}${variant.inconclusive ? ' inconclusive' : ''} | S(측정) |`);
    }
    for (const row of verdicts.filter(v => v.journey === journey)) {
      const parts = [`편의 ${verdictLabel(row.convenience)}`, `안정성 ${verdictLabel(row.stability)}`];
      if (row.speed) parts.push(`속도 ${verdictLabel(row.speed)}`);
      parts.push(`안전 ${verdictLabel(row.safety)}`);
      lines.push(`- ${row.variant} 판정: ${parts.join(' · ')}`);
    }
  }
  lines.push('', '- 조작 수·성공·불변식은 소란한 세트에서도 유효하다. 시간은 소란하거나 `--steps-only`면 판정에 쓰지 않는다.');
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<number> {
  const head = gitRunner(REPO_ROOT)(['rev-parse', 'HEAD']).stdout.trim();
  const startedAt = new Date();
  const stamp = startedAt.toISOString().replace(/[:.]/g, '-');
  const args = parseArgs(process.argv.slice(2), {stamp, head7: head.slice(0, 7) || 'nohead'});
  const lockPath = join(journeysTmpRoot(), '.lock');
  const lock = acquireLock(lockPath);
  if (!lock.ok) {
    console.error(lock.reason === 'held'
      ? `another journey runner is running (PID ${lock.pid}). Wait for it to finish.`
      : `a lock from PID ${lock.pid ?? '?'} is left at ${lockPath} and that process is gone. Check nothing is still running, then remove the file by hand.`);
    return EXIT_CODES.lockRefused;
  }

  const browsers: Browser[] = [];
  const servers: StaticServer[] = [];
  const homeBase = mkdtempSync(join(tmpdir(), 'agentstoz-journeys-env-'));
  let interrupted = false;
  const cleanup = async () => {
    for (const browser of browsers.splice(0)) { try { await browser.close(); } catch {} }
    for (const server of servers.splice(0)) server.stop();
    try { rmSync(homeBase, {recursive: true, force: true}); } catch {}
    lock.release();
  };
  installExitBackstop(lock.release, homeBase);
  const onSignal = (signal: NodeJS.Signals) => {
    if (interrupted) { console.error(`${signal} again — exiting now`); process.exit(EXIT_CODES.interrupted); }
    interrupted = true;
    console.error(`${signal} — stopping after the current step; press again to exit now`);
    // Closing the browsers ends the run in progress quickly; that run is recorded, and no further run starts.
    for (const browser of browsers) { browser.close().catch(() => {}); }
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  process.on('SIGHUP', onSignal);

  try {
    const home = realHome();
    const roots = isolationRoots(home);
    const forbiddenRoots = Object.values(roots);
    const before = snapshotRoots(roots);
    const loadStart = load();

    const {variants, files: scenarioFiles} = await loadVariants(args.scenarioDir);
    const selected = selectVariants(variants, args);
    const buildFile = readBuildNumberFile(REPO_ROOT);
    const derived = deriveBuildNumber(buildFile, gitRunner(REPO_ROOT));
    const versionFile = String((JSON.parse(readFileSync(join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8')) as { version?: string }).version ?? 'unknown');
    const build = derived.ok ? derived.buildNumber : null;
    const competitorsPath = join(HERE, 'competitors.json');
    const competitors = JSON.parse(readFileSync(competitorsPath, 'utf8')) as CompetitorsFile;
    const competitorErrors = validateCompetitors(competitors);
    if (competitorErrors.length) throw new Error(`competitors.json: ${competitorErrors.join('; ')}`);
    const actorModule = await import(pathToFileURL(join(HERE, 'actor.mjs')).href) as ActorModule;

    mkdirSync(args.outDir, {recursive: true});
    const runsPath = join(args.outDir, 'runs.jsonl');
    writeFileSync(runsPath, '');
    const browserEnv = isolatedBrowserEnv(homeBase);
    const playwrightModule = await import('playwright');
    const helperDirOf = (engine: JourneyVariant['engine']): string | null => { try { return dirname(playwrightModule[engine].executablePath()); } catch { return null; } };
    const helperRuns = {webkit: 0, unattributed: 0};
    const countHelpers = (variant: JourneyVariant, outcome: RunOutcome) => {
      if (variant.engine !== 'webkit') return;
      helperRuns.webkit += 1;
      if (!outcome.helperPids) helperRuns.unattributed += 1;
    };
    const browserVersions: Record<string, string> = {};
    const invalidReasons: string[] = [];
    const prepared = new Map<string, Prepared>();
    const serverFor = new Map<string, StaticServer>();
    const shared = new Map<string, Browser>();

    const browserFor = async (engine: JourneyVariant['engine']): Promise<Browser> => {
      if (!args.freshBrowser && shared.has(engine)) return shared.get(engine)!;
      const browser = await launch(engine, browserEnv);
      browsers.push(browser);
      browserVersions[engine] = browser.version();
      if (!args.freshBrowser) shared.set(engine, browser);
      return browser;
    };
    const releaseBrowser = async (browser: Browser) => {
      if (!args.freshBrowser) return;
      const at = browsers.indexOf(browser);
      if (at >= 0) browsers.splice(at, 1);
      try { await browser.close(); } catch {}
    };
    const prepare = async (variant: JourneyVariant) => {
      if (!prepared.has(variant.prepareKey)) {
        const ready = await variant.prepare();
        prepared.set(variant.prepareKey, ready);
        const server = serveStatic(ready);
        servers.push(server);
        serverFor.set(variant.prepareKey, server);
      }
      return {prepared: prepared.get(variant.prepareKey)!, server: serverFor.get(variant.prepareKey)!};
    };
    const appendRun = (record: RunRecord) => {
      const errors = validateRunRecord(record);
      if (errors.length) throw new Error(`run record for ${record.variant} #${record.run} is invalid: ${errors.join('; ')}`);
      appendFileSync(runsPath, `${JSON.stringify(record)}\n`);
    };

    // 1. Engine calibration: the known sequence must give the known count in every engine the set uses.
    const calibration: Record<string, { expected: number; steps: number | null; crossCheck: boolean; ok: boolean; reason: string | null; detail: RunRecord['steps_detail'] }> = {};
    const engines = [...new Set(selected.map(variant => variant.engine))];
    for (const engine of engines) {
      if (interrupted) { calibration[engine] = {expected: 0, steps: null, crossCheck: false, ok: false, reason: 'interrupted', detail: []}; continue; }
      const calVariant = variants.find(variant => variant.calibration && variant.engine === engine);
      if (!calVariant) { calibration[engine] = {expected: 0, steps: null, crossCheck: false, ok: false, reason: 'no calibration variant', detail: []}; continue; }
      const {prepared: calReady, server} = await prepare(calVariant);
      const browser = await browserFor(engine);
      const outcome = await runOnce({browser, variant: calVariant, path: calVariant.paths[0]!, server, setIndex: 0, run: 0, stepsOnly: true, forbiddenRoots, helperDir: helperDirOf(engine), isolatedHome: browserEnv.HOME!, actorModule, appVersion: versionFile, build});
      await releaseBrowser(browser);
      countHelpers(calVariant, outcome);
      const expected = calVariant.expectedSteps ?? -1;
      const ok = outcome.record.success && outcome.record.steps === expected;
      calibration[engine] = {expected, steps: outcome.record.steps, crossCheck: outcome.record.failure_reason !== 'count-mismatch', ok, reason: outcome.record.failure_reason, detail: outcome.record.steps_detail};
      console.log(`calibration ${engine}: ${outcome.record.steps ?? '—'} steps (expected ${expected}) ${ok ? 'ok' : `FAILED ${outcome.record.failure_reason ?? ''}`}`);
      if (!ok) invalidReasons.push(`calibration failed in ${engine}`);
    }

    // 2. Sets.
    const results: VariantResult[] = [];
    let setIndex = 0;
    let setAborted: string | null = null;
    for (const variant of selected) {
      setIndex += 1;
      if (interrupted || setAborted) break;
      if (!calibration[variant.engine]?.ok) { results.push({variant, path: null, blockedBy: `calibration (${variant.engine})`, runs: [], inconclusive: true}); continue; }
      const {prepared: ready, server} = await prepare(variant);
      const choice = choosePath(variant.paths, args.path, p => pathAvailable(p.requires ?? {}, ready.bundleText, new Set(variant.fakeFeatures ?? [])));
      if (!choice.ok) { results.push({variant, path: null, blockedBy: choice.blockedBy, runs: [], inconclusive: false}); continue; }
      const runs: RunRecord[] = [];
      let valid = 0;
      let replacements = 0;
      let run = 0;
      let step = nextSetStep({target: args.runs, valid, replacements});
      while (step === 'run' && !interrupted) {
        run += 1;
        const browser = await browserFor(variant.engine);
        const outcome = await runOnce({browser, variant, path: choice.path, server, setIndex, run, stepsOnly: args.stepsOnly, forbiddenRoots, helperDir: helperDirOf(variant.engine), isolatedHome: browserEnv.HOME!, actorModule, appVersion: versionFile, build});
        await releaseBrowser(browser);
        countHelpers(variant, outcome);
        const record = outcome.record;
        if (!record.valid && !outcome.abortSet) { record.replaced = true; replacements += 1; }
        if (record.valid) valid += 1;
        appendRun(record);
        runs.push(record);
        console.log(`${variant.id} #${run}: ${record.success ? 'ok' : record.valid ? 'FAIL' : 'invalid'} steps=${record.steps ?? '—'}${record.failure_reason ? ` (${record.failure_reason})` : ''}${record.noisy ? ' noisy' : ''}`);
        if (outcome.abortSet) { setAborted = `${outcome.abortReason}: ${outcome.foreignHosts.join(', ') || variant.id}`; break; }
        step = nextSetStep({target: args.runs, valid, replacements});
      }
      results.push({variant, path: choice.path, blockedBy: null, runs, inconclusive: step === 'inconclusive'});
    }
    if (setAborted) invalidReasons.push(`set aborted — ${setAborted}`);
    if (interrupted) invalidReasons.push('interrupted');

    // 3. Isolation after the set.
    for (const browser of browsers.splice(0)) { try { await browser.close(); } catch {} }
    for (const server of servers.splice(0)) server.stop();
    const after = snapshotRoots(roots);
    const changes = compareSnapshots(before, after);
    if (changes.length) invalidReasons.push(`isolation snapshot changed (${changes.length}): ${changes.slice(0, 12).join(', ')}${changes.length > 12 ? ', …' : ''}`);
    const allRuns = results.flatMap(result => result.runs);
    const lsofHits = allRuns.reduce((sum, record) => sum + record.lsof_hits, 0);
    if (lsofHits) invalidReasons.push(`lsof saw ${lsofHits} open files under protected roots`);
    const noisy = setNoisy(allRuns, cpus().length);

    // 4. Summaries and verdicts.
    const summaries = results.map(result => summarizeVariant({
      id: result.variant.id, journey: result.variant.journey, surface: result.variant.surface, engine: result.variant.engine,
      viewport: `${result.variant.viewport.width}x${result.variant.viewport.height}`, fake: result.variant.fake, cadence: result.variant.cadence,
      reference: result.variant.reference, blockedBy: result.blockedBy, path: result.path?.name ?? null, inconclusive: result.inconclusive,
      firstVisibleDef: result.path?.firstVisibleDef ?? null,
    }, result.runs));
    const verdicts = buildVerdicts(summaries, competitors, {}, {
      setValid: invalidReasons.length === 0,
      q1Answered: false, noisy: noisy || args.stepsOnly, compat: compatFromSummaries(summaries),
      external: {verify: null, testerQuick: null, personas: null, webProfile: null}, targetRuns: args.runs,
    });
    const environment = {
      ...captureEnvironment(loadStart),
      buildNumber: build,
      buildNumberNote: derived.ok ? null : derived.reason,
      versionFile,
      playwright: (JSON.parse(readFileSync(join(REPO_ROOT, 'node_modules', 'playwright', 'package.json'), 'utf8')) as { version: string }).version,
      browsers: browserVersions,
      nice: getPriority(),
      power: powerSource(),
      lowPowerMode: lowPowerMode(),
      args: process.argv.slice(2),
      scenarioHashes: Object.fromEntries([...scenarioFiles, join(HERE, 'recorder.js'), join(HERE, 'actor.mjs'), join(HERE, 'calibration.html')].map(file => [relative(REPO_ROOT, file), sha256(file)])),
      competitorsHash: sha256(competitorsPath),
      startedAt: startedAt.toISOString(),
      endedAt: new Date().toISOString(),
      calibration,
      isolation: {
        roots: Object.keys(roots), changes, lsofSamples: allRuns.length + Object.keys(calibration).length, lsofHits,
        // WebKit's helpers are found by the isolated HOME; a run where none was found sampled the UI process only.
        webkitHelpers: {runs: helperRuns.webkit, unattributed: helperRuns.unattributed,
          note: helperRuns.unattributed ? `${helperRuns.unattributed}/${helperRuns.webkit} WebKit runs: helper processes not attributed; lsof covered the UI process only` : null},
      },
      noisy: {runs: allRuns.filter(record => record.noisy).length, set: noisy},
      stepsOnly: args.stepsOnly,
    };
    const scores: JourneyScores = {
      schemaVersion: JOURNEY_SCORES_SCHEMA_VERSION, kind: JOURNEY_SCORES_KIND,
      valid: invalidReasons.length === 0, invalidReasons, environment, variants: summaries, verdicts,
    };
    const errors = validateJourneyScores(scores);
    if (errors.length) throw new Error(`journeys.json is invalid: ${errors.join('; ')}`);
    const json = `${JSON.stringify(scores, null, 2)}\n`;
    writeFileSync(join(args.outDir, 'journeys.json'), json);
    if (args.keepJson) { mkdirSync(dirname(args.keepJson), {recursive: true}); writeFileSync(args.keepJson, json); }
    writeFileSync(join(args.outDir, 'journeys.md'), renderMarkdown(scores, {
      date: startedAt.toISOString().slice(0, 10), head7: head.slice(0, 7), dirty: environment.gitDirty, build,
      machine: environment.machineModel, load: [loadStart[0] ?? 0, environment.loadavgEnd[0] ?? 0], nice: environment.nice, power: environment.power,
    }));
    console.log(`\n${scores.valid ? 'set valid' : `set INVALID: ${invalidReasons.join(' | ')}`}\noutput: ${args.outDir}`);
    return exitCodeFor({valid: scores.valid, interrupted});
  } finally {
    await cleanup();
  }
}

if (import.meta.main) {
  main().then(code => process.exit(code), error => { console.error(error instanceof Error ? error.message : error); process.exit(EXIT_CODES.runnerError); });
}
