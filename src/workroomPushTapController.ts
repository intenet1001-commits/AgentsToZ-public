/**
 * journey ④ on the page, without React (contract §6): the identity probes, the `ready`/`ack` receiver and `handle(tap)`.
 * src/useWorkroomPushTaps.ts wraps it; tests drive it with a fake clock and fake Macs. Browser-safe.
 *
 * - Identity: each ready Mac is asked `push.identity` once per (host, pairing) in this page life. A found value is bound
 *   in the app (`bind`); null or an older Mac's refusal settle it as no match; another failure is retried once after 60 s.
 *   While a tap waits, a Mac whose read failed is asked again on a bounded backoff inside the 45 s window, so one
 *   transient relay error on a cold start does not turn a valid tap into NO_MAC.
 * - Receiver: the wake-up event and mount call `ready`; an envelope is acknowledged at once and acted on once (inbox).
 * - handle: has up to 45 s to confirm the Mac, read its sessions as a press and open the session named by the hash.
 *   Nothing is typed or sent; a tap is never replayed.
 */
import {commonMemoryUuid} from './commonMemoryCrypto';
import {olderHostRefused} from './remoteOlderHostRefusal';
import {SCREEN_WORKROOM_BRIDGE_ERROR_CODES} from './screenWorkroomDirectContracts';
import {
  WORKROOM_PUSH_TAP_NOTICES, createWorkroomPushTapInbox, findWorkroomPushTapSession, isWorkroomPushMac, isWorkroomPushTapId,
  normalizeWorkroomPushEnvelope, pickWorkroomPushHost, type WorkroomPushBridge, type WorkroomPushTap,
} from './workroomPushTap';

/** One paired Mac as the page sees it now. `probe` is true only for a ready Mac with the workspace feature and a project. */
export interface WorkroomPushHostView {hostId: string; pairing: string | null; controlId: string; probe: boolean; screenDirect?: boolean}
export interface WorkroomPushDirectResume {
  loading: boolean;
  macs: readonly string[];
  open(mac: string, isCurrent: () => boolean): Promise<boolean>;
}
export interface WorkroomPushTapDeps<S extends {id: string}> {
  hosts: readonly WorkroomPushHostView[];
  direct?: WorkroomPushDirectResume;
  /** `push.identity` on that Mac (a background read): its fingerprint, null, or a throw. */
  identity(hostId: string, controlId: string, requestId: string): Promise<string | null>;
  /** That Mac's session list, sent as a press. */
  list(hostId: string, requestId: string): Promise<readonly S[]>;
  selected(): string | null;
  open(hostId: string, session: S, tap: WorkroomPushTap): void;
  notFound(hostId: string): void;
  notice(text: string): void;
}
export interface WorkroomPushTapClock {now(): number; setTimeout(run: () => void, ms: number): unknown; clearTimeout(handle: unknown): void}

export const WORKROOM_PUSH_HOST_WAIT_MS = 45_000;
/** Give a connection already warming up a chance to answer before requesting another biometric approval. */
export const WORKROOM_PUSH_DIRECT_GRACE_MS = 4_000;
const WORKROOM_PUSH_SCREEN_LIST_RETRY_MS = 1_000;
export const WORKROOM_PUSH_IDENTITY_RETRY_MS = 60_000;
/** While a tap waits: a Mac whose identity read failed is asked again this long after its latest failure, once per step.
 *  The steps add up to well under the 45 s wait, so the last answer still counts for that tap. */
export const WORKROOM_PUSH_TAP_REPROBE_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000];

type IdentityState = {state: 'pending' | 'known' | 'missing' | 'refused' | 'error'; mac: string | null; retried: boolean; at: number};
const SETTLED = new Set<IdentityState['state']>(['known', 'missing', 'refused']);
const realClock: WorkroomPushTapClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Structured keys: an opaque host or controller id may hold ':' or '|', so ids are never joined with a delimiter. */
export const workroomPushIdentityKey = (hostId: string, pairing: string) => JSON.stringify([hostId, pairing]);
const probeable = (host: WorkroomPushHostView): host is WorkroomPushHostView & {pairing: string} => host.probe && !!host.pairing && !!host.controlId;
/** The effect key for the probes: changes only when a ready Mac, its pairing or its project changes (never on array identity). */
export const workroomPushProbeKey = (hosts: readonly WorkroomPushHostView[]) =>
  JSON.stringify(hosts.filter(probeable).map(host => [host.hostId, host.pairing, host.controlId]));
/** The effect key for a waiting tap: changes when a Mac appears, leaves or re-pairs. */
export const workroomPushHostsKey = (hosts: readonly WorkroomPushHostView[]) => JSON.stringify(hosts.map(host => [host.hostId, host.pairing]));
export const workroomPushDirectKey = (direct: WorkroomPushDirectResume | undefined) => JSON.stringify(
  direct ? [direct.loading, direct.macs] : null,
);

export function createWorkroomPushTapController<S extends {id: string}>(bridge: WorkroomPushBridge, deps: () => WorkroomPushTapDeps<S>, clock: WorkroomPushTapClock = realClock) {
  const identities = new Map<string, IdentityState>();
  const listeners = new Set<() => void>();
  const timers = new Set<unknown>();
  const inbox = createWorkroomPushTapInbox();
  let alive = false, generation = 0;
  const changed = () => { for (const listener of [...listeners]) listener(); };
  const later = (run: () => void, ms: number) => {
    const timer = clock.setTimeout(() => { timers.delete(timer); run(); }, ms);
    timers.add(timer);
  };

  /** `scheduleRetry`: the background probe's one 60 s retry. A tap's own re-probes never add timers. */
  const probe = (host: WorkroomPushHostView & {pairing: string}, retried: boolean, scheduleRetry: boolean) => {
    const key = workroomPushIdentityKey(host.hostId, host.pairing);
    const token: IdentityState = {state: 'pending', mac: null, retried, at: clock.now()};
    identities.set(key, token);
    const settle = (next: Omit<IdentityState, 'at'>) => {
      if (!alive || identities.get(key) !== token) return false;
      identities.set(key, {...next, at: clock.now()});
      changed();
      return true;
    };
    const retryLater = () => {
      if (!scheduleRetry || retried) return;
      later(() => {
        if (!alive) return;
        const fresh = deps().hosts.find(h => h.hostId === host.hostId && h.pairing === host.pairing);
        const current = identities.get(key);
        if (fresh && probeable(fresh) && current && (current.state === 'missing' || current.state === 'error')) probe(fresh, true, true);
      }, WORKROOM_PUSH_IDENTITY_RETRY_MS);
    };
    void (async () => {
      try {
        const mac = await deps().identity(host.hostId, host.controlId, commonMemoryUuid());
        if (isWorkroomPushMac(mac)) {
          // The app stores it only for a loaded, saved bundled/web workspace; its answer changes nothing here.
          if (settle({state: 'known', mac, retried})) void bridge.post({operation: 'bind', mac}).catch(() => {});
        } else if (settle({state: 'missing', mac: null, retried})) retryLater();
      } catch (error) {
        if (olderHostRefused(error)) { settle({state: 'refused', mac: null, retried: true}); return; }
        if (settle({state: 'error', mac: null, retried})) retryLater();
      }
    })();
  };

  /** Asks every ready Mac not asked yet in this page life (for its current pairing). */
  const syncProbes = () => {
    if (!alive) return;
    for (const host of deps().hosts) if (probeable(host) && !identities.has(workroomPushIdentityKey(host.hostId, host.pairing))) probe(host, false, true);
  };

  /** A waiting tap re-asks each ready Mac whose read failed, one backoff step at a time; the next due time, or Infinity. */
  const reprobe = (attempts: Map<string, number>) => {
    let next = Infinity;
    const now = clock.now();
    for (const host of deps().hosts) {
      if (!probeable(host)) continue;
      const key = workroomPushIdentityKey(host.hostId, host.pairing), entry = identities.get(key);
      if (entry?.state !== 'error') continue;
      const step = attempts.get(key) ?? 0;
      if (step >= WORKROOM_PUSH_TAP_REPROBE_MS.length) continue;
      const due = entry.at + WORKROOM_PUSH_TAP_REPROBE_MS[step]!;
      if (now >= due) { attempts.set(key, step + 1); probe(host, entry.retried, false); } else next = Math.min(next, due);
    }
    return next;
  };

  /** Each Mac's fresh identity for its current pairing. A failed read counts as settled once this tap's re-asks ran out. */
  const view = (attempts: Map<string, number>) => deps().hosts.map(host => {
    const key = host.pairing ? workroomPushIdentityKey(host.hostId, host.pairing) : '';
    const entry = key && probeable(host) ? identities.get(key) : undefined;
    const settled = !!entry && (SETTLED.has(entry.state) || (entry.state === 'error' && (attempts.get(key) ?? 0) >= WORKROOM_PUSH_TAP_REPROBE_MS.length));
    return {hostId: host.hostId, mac: entry?.state === 'known' ? entry.mac : null, settled};
  });

  const nextChange = (ms: number) => new Promise<void>(resolve => {
    let timer: unknown = null;
    const done = () => { if (timer !== null) { clock.clearTimeout(timer); timers.delete(timer); } listeners.delete(done); resolve(); };
    timer = clock.setTimeout(done, Math.max(0, ms));
    timers.add(timer);
    listeners.add(done);
  });

  // An already sent read keeps its transport receipt. Only this tap's wait and ability to navigate are retired.
  let cancelSessionLookup: (() => void) | undefined;
  const readSession = async (hostId: string, tap: WorkroomPushTap, deadline: number) => {
    let cancel!: () => void;
    let canceled = false;
    const timeout = new Promise<undefined>(resolve => {
      cancel = () => { canceled = true; resolve(undefined); };
    });
    const timer = clock.setTimeout(cancel, Math.max(0, deadline - clock.now()));
    cancelSessionLookup = cancel;
    const read = Promise.resolve().then(() => deps().list(hostId, commonMemoryUuid())).then(async sessions => {
      if (canceled || clock.now() >= deadline) return undefined;
      return {session: await findWorkroomPushTapSession(sessions, tap)};
    }).catch((error: unknown) => ({error}));
    try {
      return await Promise.race([read, timeout]);
    } finally {
      clock.clearTimeout(timer);
      if (cancelSessionLookup === cancel) cancelSessionLookup = undefined;
    }
  };

  const handle = async (tap: WorkroomPushTap) => {
    const mine = ++generation;
    cancelSessionLookup?.();
    const current = () => alive && generation === mine;
    deps().notice(WORKROOM_PUSH_TAP_NOTICES.waiting);
    const started = clock.now();
    const deadline = started + WORKROOM_PUSH_HOST_WAIT_MS;
    const attempts = new Map<string, number>();
    const resume: {state: 'not-started' | 'opening' | 'opened' | 'failed'} = {state: 'not-started'};
    let needsReauth: {hostId: string; pairing: string; until: number} | null = null;
    let listRetry: {host: WorkroomPushHostView; at: number} | null = null;
    for (;;) {
      const now = clock.now();
      if (!current() || now >= deadline) break;
      syncProbes();
      const due = reprobe(attempts);
      const hosts = view(attempts);
      const pick = hosts.length ? pickWorkroomPushHost(tap, hosts, deps().selected()) : 'wait';
      const chosen = pick === 'wait' || pick === 'none'
        ? undefined
        : deps().hosts.find(host => host.hostId === pick && probeable(host));
      const expected = listRetry?.host;
      if (chosen && expected && (chosen.hostId !== expected.hostId || chosen.pairing !== expected.pairing || chosen.controlId !== expected.controlId)) {
        deps().notice(WORKROOM_PUSH_TAP_NOTICES.noMac);
        return;
      }
      const held = chosen && needsReauth?.hostId === chosen.hostId && needsReauth.pairing === chosen.pairing;
      if (chosen && resume.state !== 'opening' && (!held || resume.state === 'opened') && (!listRetry || now >= listRetry.at)) {
        const found = await readSession(chosen.hostId, tap, deadline);
        if (!current()) return;
        if (found === undefined || clock.now() >= deadline) {
          deps().notice(WORKROOM_PUSH_TAP_NOTICES.listFailed);
          return;
        }
        if ('error' in found) {
          const {error} = found;
          const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
          const direct = deps().direct;
          if (chosen.pairing && direct && resume.state === 'not-started' && code === SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth) {
            needsReauth = {hostId: chosen.hostId, pairing: chosen.pairing, until: clock.now() + WORKROOM_PUSH_DIRECT_GRACE_MS};
          } else if (chosen.screenDirect && direct && !listRetry && resume.state !== 'failed') {
            // Foreground refresh or an in-flight read can refuse the tap before the bridge reports Screen reauthentication.
            // Keep just this verified tap while the screen settles. Its retry is read-only and uses the same grant.
            listRetry = {host: chosen, at: clock.now() + WORKROOM_PUSH_SCREEN_LIST_RETRY_MS};
          } else {
            deps().notice(WORKROOM_PUSH_TAP_NOTICES.listFailed);
            return;
          }
        } else {
          const {session} = found;
          // The list belongs to the grant we used for that read, even if a replacement grant proves the same Mac.
          const still = deps().hosts.find(host => host.hostId === chosen.hostId);
          if (!still || !probeable(still) || still.pairing !== chosen.pairing || still.controlId !== chosen.controlId
            || view(attempts).find(host => host.hostId === chosen.hostId)?.mac !== tap.mac) {
            deps().notice(WORKROOM_PUSH_TAP_NOTICES.noMac);
            return;
          }
          if (session) deps().open(chosen.hostId, session, tap); else deps().notFound(chosen.hostId);
          return;
        }
      }
      const direct = deps().direct;
      const directAt = needsReauth || listRetry || pick === 'none' || !deps().hosts.some(probeable) ? now : started + WORKROOM_PUSH_DIRECT_GRACE_MS;
      const canResume = direct?.macs.includes(tap.mac) === true;
      if (direct && !direct.loading && canResume && resume.state === 'not-started' && now >= directAt) {
        resume.state = 'opening';
        void direct.open(tap.mac, () => current() && clock.now() < deadline).catch(() => false).then(opened => {
          resume.state = opened ? 'opened' : 'failed';
          changed();
        });
      }
      const mightResume = resume.state === 'opening' || resume.state === 'opened'
        || (resume.state === 'not-started' && (direct?.loading || canResume));
      // The bridge reports REAUTH before React has rendered the changed Screen connection state.
      const reauthWake = needsReauth && resume.state === 'not-started' && clock.now() < needsReauth.until
        ? needsReauth.until : Infinity;
      if (!mightResume && reauthWake === Infinity && (pick === 'none' || needsReauth || resume.state === 'failed')) break;
      const wake = canResume && resume.state === 'not-started' && !direct?.loading && now < directAt ? directAt : Infinity;
      const listWake = listRetry && listRetry.at > clock.now() ? listRetry.at : Infinity;
      await nextChange(Math.min(deadline, due, wake, reauthWake, listWake) - clock.now());
    }
    if (current()) deps().notice(listRetry && !needsReauth ? WORKROOM_PUSH_TAP_NOTICES.listFailed : WORKROOM_PUSH_TAP_NOTICES.noMac);
  };

  let pulling = false, again = false;
  const pullOnce = async () => {
    let reply: unknown;
    try { reply = await bridge.post({operation: 'ready'}); } catch { return; }
    if (!alive || reply === null || reply === undefined) return;
    const envelope = normalizeWorkroomPushEnvelope(reply);
    if (!envelope) {
      // A malformed tap is taken off the app's hands once, and never acted on.
      const id = typeof reply === 'object' && !Array.isArray(reply) ? (reply as {id?: unknown}).id : undefined;
      if (isWorkroomPushTapId(id) && inbox.accept(id)) void bridge.post({operation: 'ack', id}).catch(() => {});
      return;
    }
    if (!inbox.accept(envelope.id)) return;
    void bridge.post({operation: 'ack', id: envelope.id}).catch(() => {});
    void handle(envelope.tap);
  };

  return {
    /** Mount (again, under StrictMode): taps and probe answers count from here. */
    start() { alive = true; },
    /** Unmount: cancels the waiting tap and every timer; a late answer changes nothing. */
    stop() {
      alive = false; generation++;
      cancelSessionLookup?.();
      for (const timer of timers) clock.clearTimeout(timer);
      timers.clear();
      changed();
    },
    syncProbes,
    /** The hosts changed (a Mac appeared, left or re-paired): a waiting tap looks again. */
    changed,
    /** `ready` once (single-flight; a wake-up during a pull pulls again after it). */
    async pull() {
      if (pulling) { again = true; return; }
      pulling = true;
      try { do { again = false; await pullOnce(); } while (again && alive); } finally { pulling = false; }
    },
  };
}
