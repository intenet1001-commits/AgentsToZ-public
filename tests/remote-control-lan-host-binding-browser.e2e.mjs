/**
 * The same-network page pairing and reconnecting by proof in real browser engines (docs/claude/remote-lan.md,
 * 「LAN 페어링을 주소가 아니라 Mac의 신원에 묶는다」).
 *
 *   bun tests/remote-control-lan-host-binding-browser.e2e.mjs [chromium|webkit]   (both when omitted)
 *
 * The whole shipped page runs in Chromium and in WebKit (the iPhone's engine family) at a plain-HTTP private-address
 * origin, where there is no crypto.subtle — the key agreement is the page's own arithmetic. Its WebSocket is handed to
 * the real RemoteControlLanServer's handlers in this process. Nothing binds an interface and no request leaves: every
 * request is intercepted, and one that is not the page's own is recorded as a failure.
 *
 * What this adds to tests/remote-control-lan-host-binding.test.ts: a real engine's BigInt, real web storage across a
 * reload, and the page from its first byte to 「연결됨」 rather than its connect code lifted out.
 */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {chromium, webkit} from 'playwright';
import {REMOTE_CONTROL_PROTOCOL_VERSION, parseRemoteControlClientJson, remoteControlPublicError} from '../src/remoteControlCore';
import {LAN_BINDING_NOTICES, LAN_BINDING_STORAGE_PREFIX} from '../src/remoteControlLanBinding';
import {createRemoteControlLanEphemeralKey} from '../src/remoteControlLanHostIdentity';
import {RemoteControlLanServer} from '../src/remoteControlLanServer';

const ADDRESS = '10.99.99.99';
const PORT = 41001;
const HOST = `${ADDRESS}:${PORT}`;
const ORIGIN = `http://${HOST}`;
const VERSION = REMOTE_CONTROL_PROTOCOL_VERSION;
const BINDING_KEY = LAN_BINDING_STORAGE_PREFIX + HOST;
const LEGACY_KEY = 'agentstoz-remote-session-' + HOST;
const hex = bytes => Buffer.from(bytes).toString('hex');

/** The real server, started without a listener: Bun.serve is replaced for the one call that would bind it. */
function mac() {
  let handlers;
  const records = [];
  const identity = createRemoteControlLanEphemeralKey();
  const server = new RemoteControlLanServer({
    bindAddress: ADDRESS,
    hostName: 'Browser binding fixture',
    hostIdentity: identity,
    onRecordChanged: record => { records.push(record ? JSON.parse(JSON.stringify(record)) : null); },
    gateway: {
      listRegisteredProjects: async () => [],
      executeRegisteredProjectAction: () => { throw new Error('No project action is permitted in this fixture'); },
    },
  });
  const realServe = Bun.serve;
  let started;
  Bun.serve = options => { handlers = options; return {port: PORT, stop() {}}; };
  try { started = server.start(); } finally { Bun.serve = realServe; }
  const attach = socket => {
    handlers.fetch(new Request(`${ORIGIN}/remote/ws`, {headers: {host: HOST, origin: ORIGIN}}), {upgrade: (_request, value) => { socket.data = value.data; return true; }});
    handlers.websocket.open(socket);
  };
  return {
    server,
    identity,
    qr: () => new URLSearchParams(new URL(started.pairing.pairingUrl).hash.slice(1)).get('pair'),
    binding: () => records.at(-1)?.sessions?.[0]?.binding ?? null,
    /** The page and its assets, as this Mac serves them. */
    page: url => handlers.fetch(new Request(url, {headers: {host: HOST}}), {upgrade: () => false}),
    /**
     * A page's WebSocket reaching this Mac. `seen` gets each frame's type with the time it arrived. With `change`,
     * a device in between: what the Mac says passes through it on the way to the page.
     */
    answer: (seen, change) => ws => {
      const socket = {data: undefined, send: data => ws.send(change ? JSON.stringify(change(JSON.parse(data))) : data), close: (code, reason) => ws.close({code, reason})};
      attach(socket);
      ws.onMessage(message => { seen.push({frame: JSON.parse(String(message)), at: performance.now()}); handlers.websocket.message(socket, String(message)); });
      ws.onClose(() => handlers.websocket.close(socket));
    },
    /** A connection any device on the network can open. */
    dial: () => {
      const sent = [];
      const socket = {data: undefined, send: data => { sent.push(JSON.parse(data)); }, close: () => {}};
      attach(socket);
      return {sent, say: async frame => { handlers.websocket.message(socket, JSON.stringify(frame)); await socket.data.messageQueue; }, hangUp: () => handlers.websocket.close(socket)};
    },
    stop: () => { try { server.stop(); } catch {} },
  };
}

async function journey(engineName, engine) {
  const host = mac();
  const browser = await engine.launch({headless: true});
  const context = await browser.newContext({serviceWorkers: 'block'});
  const unexpected = [];
  const seen = [];
  /** Who holds the address right now. */
  const network = {answer: host.answer(seen)};
  const measured = {};
  try {
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.host !== HOST || request.method() !== 'GET') { unexpected.push(`${request.method()} ${url.href}`); return route.abort(); }
      const response = host.page(url.href);
      return route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())});
    });
    await context.routeWebSocket(`ws://${HOST}/remote/ws`, ws => network.answer(ws));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error?.message ?? error)));
    const status = text => page.locator('#connection').filter({hasText: text}).waitFor({timeout: 30_000});
    const notice = () => page.evaluate(() => document.querySelector('#intro').hidden ? '' : document.querySelector('#intro-message').textContent);
    const stored = () => page.evaluate(keys => ({binding: localStorage.getItem(keys[0]), legacy: localStorage.getItem(keys[1]), tab: sessionStorage.getItem(keys[0])}), [BINDING_KEY, LEGACY_KEY]);
    const types = from => seen.slice(from).map(entry => entry.frame.type);
    const between = (from, first, second) => {
      const rows = seen.slice(from);
      return Math.round(rows.find(entry => entry.frame.type === second).at - rows.find(entry => entry.frame.type === first).at);
    };

    // 1. A scanned QR: paired by proof, in a context with no SubtleCrypto.
    const qr = host.qr();
    await page.goto(`${ORIGIN}/remote/#pair=${qr}`);
    await status('연결됨');
    const environment = await page.evaluate(() => ({secure: isSecureContext, subtle: typeof crypto.subtle, bigint: typeof BigInt, random: typeof crypto.getRandomValues}));
    assert.equal(environment.secure, false, 'the fixture origin must be an insecure context, as the phone\'s is');
    assert.deepEqual([environment.bigint, environment.random], ['function', 'function']);
    assert.deepEqual(types(0).slice(0, 2), ['pairing.begin', 'pairing.proof']);
    assert.equal(JSON.stringify(seen.slice(0, 2)).includes(qr), false, 'the QR token crossed the wire');
    measured.pairingProofMs = between(0, 'pairing.begin', 'pairing.proof');
    let now = await stored();
    const paired = JSON.parse(now.binding);
    assert.deepEqual([paired.generation, paired.hostKey, paired.next, now.legacy, now.tab], [1, hex(host.identity.publicKey), null, null, null]);
    assert.deepEqual(host.binding(), {handle: paired.handle, secret: paired.secret, generation: 1, lineage: paired.lineage});
    assert.equal(JSON.stringify(seen.map(entry => entry.frame)).includes(paired.secret), false, 'the stored secret crossed the wire');
    assert.equal(await page.evaluate(() => location.hash), '', 'the QR token stayed in the address bar');

    // 2. The page reopened: reconnected by proof, and the secret moved on.
    let mark = seen.length;
    await page.goto(`${ORIGIN}/remote/`);
    await status('연결됨');
    assert.deepEqual(types(mark).slice(0, 2), ['session.resume', 'session.resume.proof']);
    assert.deepEqual(Object.keys(seen[mark].frame).sort(), ['clientKey', 'handle', 'protocolVersion', 'type']);
    measured.resumeProofMs = between(mark, 'session.resume', 'session.resume.proof');
    now = await stored();
    const second = JSON.parse(now.binding);
    assert.deepEqual([second.generation, second.next, second.handle, second.lineage], [2, null, paired.handle, paired.lineage]);
    assert.notEqual(second.secret, paired.secret);
    assert.deepEqual(host.binding(), {handle: second.handle, secret: second.secret, generation: 2, lineage: second.lineage});
    assert.equal(JSON.stringify(seen.slice(mark, mark + 2)).includes(second.token), false, 'the session token was sent to resume');
    assert.equal(host.server.status().sessions.filter(session => session.connected).length, 1);

    // 3. A device that took the address: it gets an identifier and a throwaway public key, and the phone says so.
    const taken = [];
    const other = createRemoteControlLanEphemeralKey();
    network.answer = ws => {
      ws.onMessage(message => {
        const frame = JSON.parse(String(message));
        taken.push(frame);
        if (frame.type === 'session.resume') ws.send(JSON.stringify({type: 'session.resume.challenge', generation: 2, hostKey: hex(other.publicKey), hostEphemeral: hex(createRemoteControlLanEphemeralKey().publicKey), identityProof: randomBytes(32).toString('hex'), proof: randomBytes(32).toString('hex')}));
      });
    };
    await page.goto(`${ORIGIN}/remote/`);
    await status('Mac 확인 실패');
    assert.equal(await notice(), LAN_BINDING_NOTICES.wrongHost);
    assert.deepEqual(taken.map(frame => frame.type), ['session.resume']);
    for (const secret of [second.secret, second.lineage, second.token]) assert.equal(JSON.stringify(taken).includes(secret), false, 'the stand-in was sent something it could use');
    assert.equal((await stored()).binding, now.binding, 'the pairing was given up for a host that proved nothing');

    // 3b. Whatever such a device writes is not put on the phone's screen: before the Mac has proved itself the page
    //     shows its own words only.
    network.answer = ws => {
      ws.onMessage(message => {
        if (JSON.parse(String(message)).type !== 'session.resume') return;
        ws.send(JSON.stringify({type: 'error', code: 'X', message: '보안 점검: http://10.0.0.9/login 에서 다시 로그인하세요.'}));
        ws.close({code: 1008, reason: 'X'});
      });
    };
    await page.goto(`${ORIGIN}/remote/`);
    await status('연결 오류');
    assert.equal(await notice(), 'Mac에 연결하지 못했습니다. 저장된 연결 정보는 지우지 않았습니다. 이 화면을 새로 고치면 다시 시도합니다.');
    assert.equal(await page.evaluate(() => document.documentElement.innerHTML.includes('10.0.0.9')), false, 'text from an unproved responder reached the page');
    assert.equal((await stored()).binding, now.binding);

    // 3c. A device that passes the Mac's own challenge on with one part changed. The identity proof covers the whole
    //     challenge, so this is not the Mac's statement: the phone reports no copy, and the Mac ends nothing.
    mark = seen.length;
    network.answer = host.answer(seen, frame => frame.type === 'session.resume.challenge' ? {...frame, proof: randomBytes(32).toString('hex')} : frame);
    await page.goto(`${ORIGIN}/remote/`);
    await status('Mac 확인 실패');
    assert.equal(await notice(), LAN_BINDING_NOTICES.wrongHost);
    assert.deepEqual(types(mark), ['session.resume'], 'the phone answered a challenge the Mac did not make');
    assert.equal(host.server.status().sessions.length, 1, 'a changed challenge ended the session');
    assert.equal((await stored()).binding, now.binding);

    // 4. The Mac back at its address: the same pairing still works, with no new QR.
    network.answer = host.answer(seen);
    mark = seen.length;
    await page.goto(`${ORIGIN}/remote/`);
    await status('연결됨');
    assert.equal(JSON.parse((await stored()).binding).generation, 3);
    assert.equal(host.server.status().sessions.length, 1);

    // 5. A Mac from before this change: no token is sent to it, and the reason is on screen.
    const older = [];
    const kept = (await stored()).binding;
    network.answer = ws => {
      ws.onMessage(message => {
        older.push(JSON.parse(String(message)));
        try { parseRemoteControlClientJson(String(message)); }
        catch (error) { const refusal = remoteControlPublicError(error); ws.send(JSON.stringify({type: 'error', ...refusal})); ws.close({code: 1008, reason: refusal.code}); }
      });
    };
    await page.goto(`${ORIGIN}/remote/`);
    await status('Mac 확인 실패');
    assert.equal(await notice(), LAN_BINDING_NOTICES.olderMac);
    assert.deepEqual(older.map(frame => frame.type), ['session.resume']);
    assert.equal((await stored()).binding, kept);
    network.answer = host.answer(seen);

    // 6. A phone paired before this change: its stored token keys one upgrade and is not sent.
    const legacy = host.dial();
    await legacy.say({type: 'controller.pair', protocolVersion: VERSION, token: new URLSearchParams(new URL(host.server.rotatePairing().pairingUrl).hash.slice(1)).get('pair')});
    const token = legacy.sent.find(frame => frame.type === 'session.ready').sessionToken;
    legacy.hangUp();
    const earlier = await browser.newContext({serviceWorkers: 'block'});
    try {
      await earlier.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.host !== HOST || route.request().method() !== 'GET') { unexpected.push(`${route.request().method()} ${url.href}`); return route.abort(); }
        const response = host.page(url.href);
        return route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())});
      });
      await earlier.routeWebSocket(`ws://${HOST}/remote/ws`, ws => network.answer(ws));
      const old = await earlier.newPage();
      old.on('pageerror', error => errors.push(String(error?.message ?? error)));
      await old.goto(`${ORIGIN}/remote/health`);
      await old.evaluate(([key, value]) => localStorage.setItem(key, value), [LEGACY_KEY, token]);
      mark = seen.length;
      await old.goto(`${ORIGIN}/remote/`);
      await old.locator('#connection').filter({hasText: '연결됨'}).waitFor({timeout: 30_000});
      assert.deepEqual(types(mark).slice(0, 2), ['session.resume', 'session.resume.proof']);
      assert.equal(JSON.stringify(seen.slice(mark, mark + 2)).includes(token), false, 'the older page\'s token was sent to upgrade');
      const after = await old.evaluate(keys => ({binding: localStorage.getItem(keys[0]), legacy: localStorage.getItem(keys[1])}), [BINDING_KEY, LEGACY_KEY]);
      assert.equal(after.legacy, null);
      assert.deepEqual([JSON.parse(after.binding).token, JSON.parse(after.binding).generation], [token, 1]);
      // What a listener on this network has had all along is now only an identifier.
      const replay = host.dial();
      await replay.say({type: 'session.restore', protocolVersion: VERSION, sessionToken: token});
      assert.deepEqual(replay.sent.map(frame => frame.code ?? frame.type), ['SESSION_EXPIRED']);
      assert.equal(host.server.status().sessions.length, 2);
    } finally { await earlier.close(); }

    assert.deepEqual(errors, [], 'the page threw');
    assert.deepEqual(unexpected, [], 'a request left the fixture');
    // Generous: the proof is two key agreements in BigInt arithmetic. A slow phone is several times slower than this.
    assert.ok(measured.pairingProofMs < 5_000 && measured.resumeProofMs < 5_000, `the handshake arithmetic is too slow: ${JSON.stringify(measured)}`);
    return {engine: engineName, passed: true, secureContext: environment.secure, subtle: environment.subtle, ...measured};
  } finally {
    await context.close();
    await browser.close();
    host.stop();
  }
}

const wanted = process.argv[2];
const engines = Object.entries({chromium, webkit}).filter(([name]) => !wanted || wanted === name);
assert.ok(engines.length, `unknown engine ${wanted}`);
const results = [];
for (const [name, engine] of engines) results.push(await journey(name, engine));
const output = new URL('../output/playwright/', import.meta.url);
await mkdir(output, {recursive: true});
await writeFile(new URL('remote-control-lan-host-binding-browser-results.json', output), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
process.exit(0);
