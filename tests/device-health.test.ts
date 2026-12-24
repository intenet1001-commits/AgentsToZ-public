import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {Duplex} from 'node:stream';
import {ComputerUseMainLink, recoverableCommunityIdentityLink} from '../src/computerUseMainLink';
import {
  DEVICE_HEALTH_STRINGS, LoopDelayWindow, MAIN_LINK_HEALTH, deviceHealthSnapshot, inboxHealth, mainLinkHealth, mainLinkRestartReason, receiveHealth,
  type InboxHealth, type MainLinkHealth,
} from '../src/deviceHealth';

const link = (available: boolean, closeCode: string | null = null) => ({available, closeCode});
const inside: InboxHealth = {state: 'inside', via: 'relay', failed: []};
const quiet = () => new Duplex({read() {}, write(_chunk, _encoding, done) { done(); }});
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the Main link as the health snapshot names it', () => {
  test('each close code maps to one state, and a shutdown wins', () => {
    expect(mainLinkHealth(null, false)).toBe('absent');
    expect(mainLinkHealth(undefined, true)).toBe('absent');
    expect(mainLinkHealth(link(true), false)).toBe('ready');
    expect(mainLinkHealth(link(true), true)).toBe('shutting-down');
    expect(mainLinkHealth(link(false, 'main-changed'), false)).toBe('needs-restart:app-updated');
    expect(mainLinkHealth(link(false, 'invalid-response'), false)).toBe('needs-restart:protocol');
    expect(mainLinkHealth(link(false, 'unexpected-response'), false)).toBe('needs-restart:protocol');
    // No relink before C21: every lost transport needs the app reopened, and so does an unknown or newer code.
    for (const code of ['transport-lost', 'transport-closed', 'parent-ended', 'outcome-unknown', 'closed', 'a-newer-code', null])
      expect(mainLinkHealth(link(false, code), false)).toBe('needs-restart:link-lost');
    expect(mainLinkHealth(link(false, 'closed'), true)).toBe('shutting-down');
  });

  test('the rooms window banner reads a restart reason only from the three needs-restart states (2026-12-06, F3)', () => {
    const reasons = Object.fromEntries(MAIN_LINK_HEALTH.map(state => [state, mainLinkRestartReason(state)]));
    expect(reasons).toEqual({
      absent: undefined, ready: undefined, 'shutting-down': undefined,
      'needs-restart:link-lost': 'link-lost', 'needs-restart:app-updated': 'app-updated', 'needs-restart:protocol': 'protocol',
    });
    // An older sidecar answers no `mainLink`; anything else is not a reason either.
    for (const value of [undefined, null, '', 'needs-restart', 'needs-restart:other', 1, {}]) expect(mainLinkRestartReason(value)).toBeUndefined();
  });

  test('a link reports why it closed, and reading that never asks Main', async () => {
    let verifications = 0;
    const open = new ComputerUseMainLink(quiet(), 1000, () => { verifications++; return true; });
    expect([open.available, open.closeCode]).toEqual([true, null]);
    expect(mainLinkHealth(open, false)).toBe('ready');
    expect(verifications).toBe(0);
    open.dispose();
    expect([open.available, open.closeCode]).toEqual([false, 'closed']);

    const stream = quiet();
    const lost = new ComputerUseMainLink(stream, 1000, () => true, () => {});
    stream.destroy(new Error('socket lost'));
    await settle();
    expect(lost.closeCode).toBe('transport-lost');
    expect(mainLinkHealth(lost, false)).toBe('needs-restart:link-lost');

    const replaced = new ComputerUseMainLink(quiet(), 1000, () => false, () => {});
    expect(replaced.verifiedMain).toBe(false);
    expect(mainLinkHealth(replaced, false)).toBe('needs-restart:app-updated');
  });

  test('the reserve is dormant until the primary is lost and something needs it; reading it opens nothing', async () => {
    const primaryStream = quiet();
    const primary = new ComputerUseMainLink(primaryStream, 1000, () => true, () => {});
    let reserve: ComputerUseMainLink | undefined;
    const identity = recoverableCommunityIdentityLink(primary, () => (reserve = new ComputerUseMainLink(quiet(), 1000, () => true, () => {})));
    expect(identity.reserveState).toBe('dormant');
    primaryStream.destroy(new Error('socket lost'));
    await settle();
    expect(identity.reserveState).toBe('dormant');
    expect(reserve).toBeUndefined();
    expect(identity.verifiedMain).toBe(true);
    expect(identity.reserveState).toBe('ready');
    reserve!.dispose();
    expect(identity.reserveState).toBe('closed');
  });
});

describe('the inbox as the health snapshot names it', () => {
  test('known values pass; anything else becomes unknown or other', () => {
    expect(inboxHealth({state: 'inside', via: 'relay', failed: ['teams', 'agent', 'teams']})).toEqual({state: 'inside', via: 'relay', failed: ['agent', 'teams']});
    expect(inboxHealth({state: 'outside', via: 'database', failed: []})).toEqual({state: 'outside', via: 'database', failed: []});
    expect(inboxHealth({state: 'somewhere', via: 'tailnet', failed: ['mobile-agent', 'agent']})).toEqual({state: 'unknown', via: 'unknown', failed: ['agent', 'other']});
    expect(inboxHealth(null)).toEqual({state: 'unknown', via: 'unknown', failed: []});
    expect(inboxHealth({state: 'inside', via: 'relay', failed: 'agent' as unknown as string[]})).toEqual({state: 'inside', via: 'relay', failed: []});
  });
});

describe('whether this Mac can take a request now', () => {
  const verdict = (mainLink: MainLinkHealth, inbox: InboxHealth, shuttingDown = false) => receiveHealth({shuttingDown, mainLink, inbox});
  test('going away, the Main link, then the inbox decide, in that order', () => {
    expect(verdict('ready', inside, true)).toEqual({ready: false, reason: 'unknown'});
    expect(verdict('shutting-down', inside)).toEqual({ready: false, reason: 'unknown'});
    // A Mac outside the community counts as ready, whatever its link (DESIGN §4.5).
    expect(verdict('needs-restart:link-lost', {...inside, state: 'outside'})).toEqual({ready: true, reason: null});
    expect(verdict('absent', {state: 'off', via: 'database', failed: []})).toEqual({ready: true, reason: null});
    expect(verdict('needs-restart:app-updated', inside)).toEqual({ready: false, reason: 'restart-needed'});
    expect(verdict('needs-restart:protocol', inside)).toEqual({ready: false, reason: 'restart-needed'});
    expect(verdict('needs-restart:link-lost', inside)).toEqual({ready: false, reason: 'main-link-lost'});
    expect(verdict('needs-restart:link-lost', {...inside, state: 'unknown'})).toEqual({ready: false, reason: 'main-link-lost'});
    expect(verdict('ready', {...inside, state: 'unknown'})).toEqual({ready: false, reason: 'unknown'});
    expect(verdict('ready', {...inside, via: 'unknown'})).toEqual({ready: false, reason: 'unknown'});
    expect(verdict('ready', {...inside, via: 'database'})).toEqual({ready: false, reason: 'database-only'});
    expect(verdict('ready', {...inside, failed: ['teams']})).toEqual({ready: false, reason: 'unknown'});
    expect(verdict('ready', inside)).toEqual({ready: true, reason: null});
    // Windows serves Main through a named pipe, so its computer-use link is absent and that alone is fine.
    expect(verdict('absent', inside)).toEqual({ready: true, reason: null});
  });
});

describe('the snapshot holds enums and numbers only', () => {
  const strings = (value: unknown, out: string[] = []): string[] => {
    if (typeof value === 'string') out.push(value);
    else if (Array.isArray(value)) value.forEach(item => strings(item, out));
    else if (value && typeof value === 'object') Object.values(value).forEach(item => strings(item, out));
    return out;
  };
  const numbers = (value: unknown, out: number[] = []): number[] => {
    if (typeof value === 'number') out.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(item => numbers(item, out));
    return out;
  };

  test('hostile inputs come out as fixed words: no address, host, port, name or id', () => {
    const snapshot = deviceHealthSnapshot({
      platform: 'mac-mini.tail1234.ts.net',
      bundled: 'yes' as unknown as boolean,
      uptimeSeconds: Number.NaN,
      shuttingDown: false,
      mainLink: link(false, '100.101.102.103:443'),
      reserve: 'host.local:3001',
      inbox: {state: 'inside 192.168.0.10', via: 'https://relay.example.com', failed: ['fe80::1', 'someone@example.com', 'agent']},
      loopDelay: {p95Ms: -5, maxMs: Number.POSITIVE_INFINITY, windowSeconds: Number.NaN},
    });
    for (const value of strings(snapshot)) expect(DEVICE_HEALTH_STRINGS.has(value)).toBe(true);
    const text = JSON.stringify(snapshot);
    for (const pattern of [/\d{1,3}(\.\d{1,3}){3}/, /ts\.net/, /:\d{2,5}\b/, /@/, /https?:/, /::/, /\.local/, /example/])
      expect(text).not.toMatch(pattern);
    for (const value of numbers(snapshot)) expect(Number.isFinite(value) && value >= 0).toBe(true);
    expect(snapshot.bundled).toBe(false);
    expect(snapshot.platform).toBe('other');
    expect(snapshot.reserve).toBe('none');
    expect(snapshot.inbox).toEqual({state: 'unknown', via: 'unknown', failed: ['agent', 'other']});
    expect(snapshot.receive).toEqual({ready: false, reason: 'main-link-lost'});
  });

  test('a healthy Mac answers exactly these fields', () => {
    const snapshot = deviceHealthSnapshot({
      platform: 'darwin', bundled: true, uptimeSeconds: 3725.6, shuttingDown: false, mainLink: link(true), reserve: 'dormant',
      inbox: {state: 'inside', via: 'relay', failed: []}, loopDelay: {p95Ms: 1.26, maxMs: 40.04, windowSeconds: 30},
    });
    expect(snapshot).toEqual({
      version: 1, platform: 'darwin', bundled: true, uptimeSeconds: 3726, shuttingDown: false, mainLink: 'ready', reserve: 'dormant',
      inbox: {state: 'inside', via: 'relay', failed: []}, loopDelay: {p95Ms: 1.3, maxMs: 40, windowSeconds: 30},
      receive: {ready: true, reason: null},
    });
  });
});

describe('event loop delay over 30-second windows', () => {
  test('lateness per tick; the open window is shown until the first one closes, then the closed one', () => {
    let now = 0;
    const window = new LoopDelayWindow(() => now, 250, 30_000);
    window.start();
    window.stop();
    expect(window.current()).toEqual({p95Ms: 0, maxMs: 0, windowSeconds: 0});
    for (let tick = 1; tick <= 8; tick++) window.tick((now = tick * 250));
    window.tick((now = 2000 + 250 + 1250)); // a 1.25-second stall
    window.tick((now += 250));
    // Ten samples: the stall is the largest, so it is also the 95th percentile.
    expect(window.current()).toEqual({p95Ms: 1250, maxMs: 1250, windowSeconds: 4});
    while (now < 30_000) window.tick((now += 250));
    const closed = window.current();
    expect(closed.windowSeconds).toBe(30);
    expect(closed.maxMs).toBe(1250);
    // With over a hundred quiet ticks the single stall drops out of p95 but stays the maximum.
    expect(closed.p95Ms).toBe(0);
    window.tick((now += 250 + 400));
    expect(window.current()).toEqual(closed);
    while (now < 60_500) window.tick((now += 250));
    expect(window.current()).toEqual({p95Ms: 0, maxMs: 400, windowSeconds: 30});
  });

  test('the sampler wakes four times a second and never holds the process open', () => {
    const source = readFileSync(new URL('../src/deviceHealth.ts', import.meta.url), 'utf8');
    expect(source).toContain('export const LOOP_DELAY_TICK_MS = 250;');
    expect(source).toContain('(this.timer as {unref?: () => void}).unref?.();');
    expect(source).not.toContain('monitorEventLoopDelay(');
  });
});

describe('the route', () => {
  test('is a passive GET next to /api/health that never verifies Main or names this Mac', () => {
    const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
    const start = api.indexOf('if (url.pathname === "/api/device-health" && req.method === "GET") {');
    const end = api.indexOf('if (url.pathname === "/api/health" && req.method === "GET") {');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const route = api.slice(start, end);
    expect(route).toContain('mainLink: inheritedComputerUseMainLink,');
    expect(route).toContain("'Cache-Control': 'no-store'");
    for (const forbidden of ['verifiedMain', 'routeStatus', 'deviceId', 'profileId', 'hostname', 'networkInterfaces', 'SIDECAR_BOOT_ID'])
      expect(route).not.toContain(forbidden);
    expect(api).toContain('const deviceLoopDelay = new LoopDelayWindow();\ndeviceLoopDelay.start();');
  });
});
