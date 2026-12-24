/**
 * One shape over the four phone fake Macs (M6-DESIGN §1.8), for the journey runner (scripts/perf/journeys/scenarios/phone.mjs).
 *
 *   create(kind, {hostIds, cadence, dialogs, faults, fixture, seed})
 *     → {kind, mac, state, counts(), firstSendAt(), setCadence(name), install(context, {origin}), pairingUrl(query), ...}
 *
 * - `kind`: 'layout' | 'history' | 'attach' | 'copy-states' — the fake Mac of that e2e file, unchanged (./<kind>.mjs).
 * - `hostIds`: the relay ids this run's Mac answers to ({host, pairing, session, controller}); fresh every run.
 * - `cadence`: when the Mac takes what the phone sent (the Mac's relay poll): 'immediate' passes each message straight to
 *   the fake as the e2e files do; 'awake-1s' | 'idle-5s' | 'dormant-20s' queue them in arrival order and hand each over at
 *   the time `createCadence` says, while the relay accepts it at once. `setCadence` re-arms the model (setup runs
 *   immediate, the measured part runs the variant's cadence).
 * - `dialogs`: how a page answers window.confirm/alert ('none' leaves them to the journey actor).
 * - `faults`: fields set on the fake's own state (its fault switches, e.g. `silentSubmission`, `failInput`) plus two the
 *   adapter adds: `refuseActions` (workspace actions answered with the host's own refusal of a request it cannot read —
 *   C-old-mac) and `dropResumeAnswer` (the Mac runs `history.resume.execute` but its answer never arrives — S5).
 * - `counts()`: {inputs, submissions, started, resumes, resizes, acks} — what the Mac received, in one meaning for all four.
 * - `sent()`: every terminal request the phone sent, with the time the relay took it and the session it names (for the
 *   journeys' wrong-session and resize-while-viewing checks); the adapter reads it, the fake itself is unchanged.
 *
 * Nothing here talks to a network: `install` answers the fake Supabase host on a Playwright context, and the portal itself
 * is served by the caller (the runner's static server).
 */
import * as layout from './layout.mjs';
import * as history from './history.mjs';
import * as attach from './attach.mjs';
import * as copyStates from './copy-states.mjs';
import { REMOTE_CONTROL_LEGACY_FEATURE_LIMIT } from '../../../src/remoteControlProtocol.ts';
import { REMOTE_CONTROL_RELAY_SCHEMA_VERSION } from '../../../src/remoteControlRelayContract.ts';
import { decryptRemoteControlRelayEnvelope, encryptRemoteControlRelayEnvelope } from '../../../src/remoteControlRelayCrypto.ts';
import { readRemoteTerminalRequest } from '../../../src/remoteControlTerminalProtocol.ts';

export const KINDS = Object.freeze({ layout, history, attach, 'copy-states': copyStates });
export const FIXTURE_PAGE_ORIGIN = 'https://portal.test';
const SEND = 'portmgr_remote_control_controller_send_message';
/** An action no Mac knows: the refusal C-old-mac answers with is the host's own answer to it. */
export const UNKNOWN_WORKSPACE_ACTION = 'm6.unknown-action';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const encoder = new TextEncoder(), decoder = new TextDecoder();

// ───────────────────────── cadence model ─────────────────────────

/**
 * The Mac's relay poll (SPEED-DESIGN's cold-path table, estimates): awake it polls every second; idle (after a minute
 * without the phone) every 5 s, so the first message waits 0–5 s (mean 2.5); dormant (asleep) it wakes after
 * 12 s·p^1.3077 (mean 5.2 s, at most 12 s). After the wake it is awake again (1 s).
 */
export const CADENCE_MODEL = Object.freeze({ gridMs: 1000, idleMaxMs: 5000, dormantMaxMs: 12000, dormantShape: 1.3077, idleAfterMs: 60_000 });
export const CADENCE_NAMES = Object.freeze(['immediate', 'awake-1s', 'idle-5s', 'dormant-20s']);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `pickupAt(t)`: when the Mac takes a message the phone sent at epoch ms `t`. Never earlier than `t`, never earlier than
 * the message before it (one queue, arrival order). `autoIdle`: an awake Mac that heard nothing for `idleAfterMs` drops to
 * idle polling by itself (①-warm-61s follows that instead of a declared idle cadence).
 */
export function createCadence(cadence, { seed = 1, autoIdle = false } = {}) {
  if (!CADENCE_NAMES.includes(cadence)) throw new Error(`unknown cadence: ${cadence}`);
  const random = mulberry32(seed || 1);
  const phase = Math.floor(random() * CADENCE_MODEL.gridMs);
  let current = cadence, armed = null, last = -Infinity, lastSentAt = null;
  const arm = name => { armed = name === 'idle-5s' || name === 'dormant-20s' ? name : null; };
  arm(cadence);
  const wake = kind => kind === 'idle-5s' ? random() * CADENCE_MODEL.idleMaxMs : CADENCE_MODEL.dormantMaxMs * random() ** CADENCE_MODEL.dormantShape;
  const nextTick = t => phase + Math.ceil((t - phase) / CADENCE_MODEL.gridMs) * CADENCE_MODEL.gridMs;
  return {
    get cadence() { return current; },
    set(name) { if (!CADENCE_NAMES.includes(name)) throw new Error(`unknown cadence: ${name}`); current = name; arm(name); last = -Infinity; },
    pickupAt(t) {
      if (current === 'immediate') { lastSentAt = t; return t; }
      if (autoIdle && !armed && lastSentAt !== null && t - lastSentAt > CADENCE_MODEL.idleAfterMs) armed = 'idle-5s';
      let at;
      if (armed) { at = t + wake(armed); armed = null; } else at = nextTick(t);
      at = Math.max(at, last, t);
      last = at; lastSentAt = t;
      return at;
    },
  };
}

// ───────────────────────── counts ─────────────────────────

const size = value => Array.isArray(value) ? value.length : value instanceof Map || value instanceof Set ? value.size : Number(value) || 0;

/** What the Mac received, in one meaning for all four fakes. `inputs` counts every key request, a failed one too. */
export function countsOf(kind, state) {
  if (kind === 'layout') return { inputs: state.inputRequests, submissions: size(state.submissions), started: size(state.started), resumes: 0, resizes: size(state.resizes), acks: 0 };
  if (kind === 'history') {
    const resumes = state.actions.filter(action => action.action === 'history.resume.execute').length;
    return { inputs: 0, submissions: 0, started: Math.max(0, size(state.started) - resumes), resumes, resizes: 0, acks: 0 };
  }
  if (kind === 'attach') return { inputs: size(state.inputs), submissions: size(state.submissions), started: size(state.started), resumes: 0, resizes: 0, acks: 0 };
  if (kind === 'copy-states') {
    const ops = state.messages.filter(message => message?.type === 'terminal.request').map(message => message.request ?? {});
    return { inputs: ops.filter(r => r.operation === 'input').length, submissions: ops.filter(r => r.operation === 'submission' && r.submission?.phase === 'single').length,
      started: ops.filter(r => r.operation === 'start').length, resumes: 0, resizes: ops.filter(r => r.operation === 'resize').length, acks: 0 };
  }
  throw new Error(`unknown fake kind: ${kind}`);
}
const sends = counts => counts.inputs + counts.submissions + counts.started + counts.resumes;

// ───────────────────────── page hooks (installed by the fake, never by the app) ─────────────────────────

/**
 * Signed-in Supabase session, as every phone e2e seeds it. Only on the portal's own documents: every new page starts at
 * about:blank, where reading `localStorage` throws — the runner would count that as a page error of the app.
 */
export function seedAuth() {
  if (!/^https?:$/.test(location.protocol)) return;
  const b =v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const exp = Math.floor(Date.now() / 1000) + 86_400;
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'owner@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const token = `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: user.id, role: 'authenticated', exp, email: user.email })}.c2ln`;
  if (!localStorage.getItem('portmgr-auth')) localStorage.setItem('portmgr-auth', JSON.stringify({ access_token: token, token_type: 'bearer', expires_in: 86_400, expires_at: exp, refresh_token: 'fixture-refresh', user }));
}

/**
 * Harness hooks the journey actor and end conditions read (the app never sees them as its own):
 * - `window.__atzJourneyVisibility.hide()/show()`: the page goes to the background and comes back without a reload
 *   (the 「warm」 launch);
 * - `<html data-atz-nav>`: how this document was loaded ('navigate' | 'reload'), so an end condition can say «after the reload»;
 * - `data-atz-value` on the Workroom composer: its current text (a textarea's value is not in its textContent).
 */
export function installJourneyHooks() {
  let hidden = false;
  const define = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  };
  window.__atzJourneyVisibility = Object.freeze({
    hide() { define(); hidden = true; document.dispatchEvent(new Event('visibilitychange')); },
    show() { define(); hidden = false; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); },
    get hidden() { return hidden; },
  });
  const nav = performance.getEntriesByType?.('navigation')?.[0]?.type ?? 'navigate';
  const mark = () => {
    const root = document.documentElement;
    if (root && root.getAttribute('data-atz-nav') !== nav) root.setAttribute('data-atz-nav', nav);
    for (const field of document.querySelectorAll('textarea[aria-label="워크룸 입력"]')) if (field.getAttribute('data-atz-value') !== field.value) field.setAttribute('data-atz-value', field.value);
  };
  setInterval(mark, 100);
}

/** The attach fake's upload witness (tests/remote-workroom-attach.e2e.mjs openPortal), on a whole context. */
function installTransitWitness() {
  const original = window.fetch;
  window.fetch = async function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body;
      if (/\/storage\/v1\/object\/portmgr-voc-transit\//.test(url) && !/\/object\/sign\//.test(url) && body instanceof FormData) {
        for (const [, value] of body.entries()) if (value instanceof Blob && value.size) {
          const bytes = new Uint8Array(await value.arrayBuffer());
          let text = ''; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          await window.__transitUpload(new URL(url).pathname, btoa(text));
        }
      }
    } catch { /* a test instrument never stops the page */ }
    return original.apply(this, arguments);
  };
}

// ───────────────────────── create ─────────────────────────

export async function create(kind, { hostIds, cadence = 'immediate', dialogs = 'none', faults = {}, fixture = {}, seed = 1, autoIdle = false } = {}) {
  const module = KINDS[kind];
  if (!module) throw new Error(`unknown fake kind: ${kind}`);
  if (!hostIds?.host || !hostIds?.pairing || !hostIds?.session || !hostIds?.controller) throw new Error('create: hostIds {host, pairing, session, controller} are required');
  const mac = await module.fixtureMac({ ...fixture, hostIds });
  const { refuseActions = [], dropResumeAnswer = false, legacyFeatureCap = false, ...stateFaults } = faults;
  Object.assign(mac.state, stateFaults);
  const refuse = new Set(refuseActions);
  const model = createCadence(cadence, { seed, autoIdle });
  const log = { requests: [], refusals: [], droppedResumeAnswers: 0, epoch: 0, sent: [], reading: [] };
  let firstSend = null, closed = false;

  const accepted = id => mac.state.accepted.has(id);
  const accept = id => { if (mac.state.accepted instanceof Map) mac.state.accepted.set(id, true); else mac.state.accepted.add(id); };
  const envelopeOf = args => ({ schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: args.p_message_id, sessionId: args.p_session_id,
    controllerId: args.p_controller_id, sequence: Number(args.p_sender_sequence), expiresAt: args.p_envelope_expires_at, nonce: args.p_nonce, ciphertext: args.p_ciphertext });
  const peek = async args => { try { return JSON.parse(decoder.decode(await decryptRemoteControlRelayEnvelope({ key: mac.state.hostReceive, envelope: envelopeOf(args) }))); } catch { return null; } };
  /** A message from the Mac, the way each fake's own `reply` sends it. */
  const deliver = async message => {
    mac.state.hostSequence += 1;
    mac.state.deliveries.push({ relaySequence: mac.state.hostSequence, envelope: await encryptRemoteControlRelayEnvelope({
      key: mac.state.hostSend,
      metadata: { schemaVersion: REMOTE_CONTROL_RELAY_SCHEMA_VERSION, messageId: crypto.randomUUID(), sessionId: hostIds.session,
        controllerId: hostIds.controller, sequence: mac.state.hostSequence, expiresAt: new Date(Date.now() + 9 * 60_000).toISOString() },
      plaintext: encoder.encode(JSON.stringify(message)),
    }) });
  };

  const original = mac.rpc[SEND];
  const intercepting = () => refuse.size > 0 || dropResumeAnswer || legacyFeatureCap;
  const process = async (args, sent) => {
    if (intercepting() && !accepted(args.p_message_id)) {
      const message = await peek(args);
      const action = message?.type === 'terminal.request' && message.request?.operation === 'workspace' ? message.request.workspace?.action : null;
      // `at`: when the phone sent it (the relay took it), not when this Mac's poll picked it up.
      if (action) log.requests.push({ action, at: sent.at, epoch: sent.epoch, sessionId: message.request.workspace?.sessionId ?? null });
      if (action && refuse.has(action)) {
        accept(args.p_message_id);
        // The host's own answer to an action it does not know (src/remoteControlTerminalProtocol.ts, used by the agent).
        const swapped = { ...message, request: { ...message.request, workspace: { ...message.request.workspace, action: UNKNOWN_WORKSPACE_ACTION } } };
        const read = readRemoteTerminalRequest(swapped);
        if (!read.refusal) throw new Error(`the host read ${UNKNOWN_WORKSPACE_ACTION} as a request`);
        await deliver(read.refusal);
        // `consumedAt`: when the phone shows it has read this answer (it acks it, or polls past it). A request the phone sent
        // before that is not a re-request. Note: through today's phone that exception is not observable — the phone admits
        // terminal requests one at a time (#admitTerminal), so a second reader's request queued behind the refused one
        // leaves only after the refusal was read, and counts as a re-request (M6 review, measured 3–4 ms after the read).
        log.refusals.push({ action, at: Date.now(), epoch: log.epoch, relaySequence: mac.state.hostSequence, consumedAt: null });
        return [{ accepted: true }];
      }
      if (legacyFeatureCap && message?.type === 'action.request' && (message.action === 'protocol.capabilities' || message.action === 'protocol.capabilities.extended')) {
        accept(args.p_message_id);
        const base = { type: 'action.result', actionId: message.actionId };
        // A Mac from before the extended list: it does not know the action, and its legacy list holds at most eight.
        await deliver(message.action === 'protocol.capabilities.extended'
          ? { ...base, ok: false, error: { code: 'ACTION_NOT_ALLOWED', message: '이 테스트 Mac에는 없는 동작입니다.' } }
          : { ...base, ok: true, supportedFeatures: (module.FEATURES ?? module.BASE_FEATURES ?? []).slice(0, REMOTE_CONTROL_LEGACY_FEATURE_LIMIT) });
        return [{ accepted: true }];
      }
      if (action === 'history.resume.execute' && dropResumeAnswer) {
        const before = { sequence: mac.state.hostSequence, length: mac.state.deliveries.length };
        const result = await original(args);
        // The Mac ran it; its answer is lost on the way (the phone never receives it).
        mac.state.deliveries.splice(before.length);
        mac.state.hostSequence = before.sequence;
        log.droppedResumeAnswers += 1;
        noteSend();
        return result;
      }
    }
    const result = await original(args);
    noteSend();
    return result;
  };
  const noteSend = () => { if (firstSend === null && sends(countsOf(kind, mac.state)) > 0) firstSend = Date.now(); };
  let queue = Promise.resolve();
  const seenMessages = new Set();
  mac.rpc[SEND] = async args => {
    const t = Date.now();
    const sent = { at: t, epoch: log.epoch };
    noteSent(args, sent);
    const at = model.pickupAt(t);
    if (model.cadence === 'immediate') return process(args, sent);
    queue = queue.then(async () => { const wait = at - Date.now(); if (wait > 0) await sleep(wait); if (!closed) await process(args, sent); }).catch(() => {});
    return [{ accepted: true }];
  };
  /**
   * Every terminal request the phone sent, by the time the relay took it (before the Mac's poll): its operation, the
   * session it names and, for a submission, its phase. The journeys read it for §1.5's 「맞는 세션」 and
   * 「보기만으로 크기 변경 없음」 — which session a key, a submission or a resize was for, and when the phone sent it.
   */
  function noteSent(args, sent) {
    // Once per relay message: a retry of the same message is the same request.
    if (seenMessages.has(args.p_message_id)) return;
    seenMessages.add(args.p_message_id);
    const entry = { sentAt: sent.at, epoch: sent.epoch, operation: null, sessionId: null, phase: null };
    log.sent.push(entry);
    log.reading.push(peek(args).then(message => {
      if (message?.type !== 'terminal.request') return;
      const request = message.request ?? {};
      entry.operation = request.operation ?? null;
      entry.sessionId = request.sessionId ?? request.workspace?.sessionId ?? null;
      entry.phase = request.submission?.phase ?? null;
    }).catch(() => {}));
  }

  const consumed = through => {
    for (const refusal of log.refusals) if (refusal.consumedAt === null && through >= refusal.relaySequence) refusal.consumedAt = Date.now();
  };
  for (const [rpc, field] of [['portmgr_remote_control_controller_receive_messages', 'p_after_relay_seq'], ['portmgr_remote_control_controller_ack_messages', 'p_through_relay_seq']]) {
    const read = mac.rpc[rpc];
    if (read) mac.rpc[rpc] = async args => { const result = await read(args); if (refuse.size) consumed(Number(args?.[field] ?? -1)); return result; };
  }

  const pairingUrl = (query, origin) => {
    const url = mac.pairingUrl(query);
    return origin ? url.replace(FIXTURE_PAGE_ORIGIN, origin) : url;
  };

  /** Answers the fake Supabase host on `context`, as that e2e file's openPortal does; `origin` is where the portal is served. */
  async function install(context, { origin }) {
    await context.addInitScript(seedAuth);
    await context.addInitScript(installJourneyHooks);
    if (kind === 'attach') {
      await context.exposeFunction('__transitUpload', (pathname, b64) => { mac.state.sent.set(decodeURIComponent(pathname.replace(/^\/storage\/v1\/object\/portmgr-voc-transit\//, '')), Buffer.from(b64, 'base64')); });
      await context.addInitScript(installTransitWitness);
    }
    const SUPABASE = module.SUPABASE;
    await context.route(`https://${SUPABASE}/**`, async route => {
      const url = new URL(route.request().url());
      const rpcName = url.pathname.startsWith('/rest/v1/rpc/') ? url.pathname.slice('/rest/v1/rpc/'.length) : '';
      const args = () => route.request().postDataJSON() ?? {};
      if (kind === 'copy-states') {
        const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? 'apikey, authorization, content-type, x-client-info' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const json = value => route.fulfill({ json: value, headers });
        if (rpcName === 'portmgr_is_member' && mac.state.memberHangMs) { mac.state.memberChecks += 1; await sleep(mac.state.memberHangMs); return json(true).catch(() => {}); }
        if (rpcName && mac.rpc[rpcName]) return json(await mac.rpc[rpcName](args()));
        if (url.pathname === '/auth/v1/user') return json({ id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' });
        if (mac.catalog && url.pathname === '/rest/v1/portmgr_devices') return json([{ id: 'dev-1', name: '테스트 Mac', last_push_at: new Date().toISOString() }]);
        if (mac.catalog && url.pathname === '/rest/v1/portmgr_ports') return json(mac.catalog.map((row, i) => ({ id: `p-${i}`, device_id: 'dev-1', device_name: '테스트 Mac', port: null, ...row })));
        return json([]);
      }
      if (kind === 'attach' && url.pathname.startsWith('/storage/v1/')) return mac.storage(route);
      if (url.pathname === '/auth/v1/user') return route.fulfill({ json: { id: '00000000-0000-4000-8000-000000000001', email: 'owner@example.com', aud: 'authenticated', role: 'authenticated' } });
      if (kind === 'layout') {
        if (rpcName === SEND && mac.state.failSend) return route.abort('failed');
        if (rpcName === 'portmgr_remote_control_controller_receive_messages' && mac.state.failReceive) return route.abort('failed');
      }
      if (rpcName && mac.rpc[rpcName]) {
        const result = await mac.rpc[rpcName](args());
        if (result === 'screen-read-network-loss') return route.abort('failed');
        return route.fulfill({ json: result });
      }
      if (kind === 'layout') {
        const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : '';
        if (route.request().method() === 'GET' && module.tables[table]) return route.fulfill({ json: module.tables[table] });
      }
      return route.fulfill({ json: [] });
    });
  }

  return {
    kind, mac, state: mac.state, hostIds, log,
    counts: () => countsOf(kind, mac.state),
    firstSendAt: () => firstSend,
    setCadence: name => model.set(name),
    get cadence() { return model.cadence; },
    /** A new page lifetime (a cold launch): a refused action may be asked once more by the new page, never twice. */
    newPageEpoch: () => { log.epoch += 1; },
    /** The terminal requests the phone sent so far (see noteSent), once each has been read. */
    sent: async () => { await Promise.all(log.reading); return log.sent.map(entry => ({ ...entry })); },
    /** Requests of a refused action this page lifetime made after the phone had read that refusal. */
    reRequestsAfterRefusal: () => log.requests.filter(request => refuse.has(request.action)
      && log.refusals.some(refusal => refusal.action === request.action && refusal.epoch === request.epoch && refusal.consumedAt !== null && refusal.consumedAt < request.at)),
    pairingUrl,
    install,
    close: async () => { closed = true; },
  };
}
