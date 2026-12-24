import {afterAll, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, readdirSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, resolve} from 'node:path';
import golden from './fixtures/community-anchor-golden.json';
import {COMMUNITY_CONFIG_INFO_KEY, COMMUNITY_RUNTIME_TRUST_INFO_KEY, parseCommunityBuildConfig} from '../scripts/communityBuildConfig';
import {COMMUNITY_ANCHOR_DIGEST_DOMAIN, COMMUNITY_ANCHOR_KEYCHAIN_ACCOUNT, COMMUNITY_ANCHOR_KEYCHAIN_GROUP, COMMUNITY_ANCHOR_KEYCHAIN_SERVICE,
  anchorDigest, anchorPinned, communityTrustMode, fingerprint, lpDigest, lpPreimage, parseAnchor, parsePin, parseRecord, sealDigest, serializePin,
  serializeRecord, transition, type CommunityAnchorEvent} from '../src/communityTrustAnchor';
import {COMMUNITY_ANCHOR_PROTOCOL_VERSION, COMMUNITY_ANCHOR_REFUSALS, COMMUNITY_ANCHOR_ROUTE, communityAnchorProposeAnswer, communityAnchorRoute,
  communityAnchorStatusAnswer, parseCommunityAnchorRouteRequest, parseCommunityAnchorStatus, proposeCommunityAnchor,
  readCommunityAnchorStatus} from '../src/communityTrustAnchorStatus';

// Phase 1 runtime trust anchor: one digest layout, one record format and one change rule, held by the TypeScript core and
// both Swift cores to the same golden file. A sealed owner build never reaches any of it (the Swift resolver checks).
const ROOT = resolve(import.meta.dir, '..');
const CONTROL_CORE = 'native/computer-use/Sources/ComputerUseApproval/CommunityControlTrustAnchor.swift';
const SCREEN_CORE = 'native/screen-control/Sources/ScreenControlCore/ScreenCommunityTrustAnchor.swift';
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const bytesOf = (row: {text: string; hex?: string}) => row.hex ? Buffer.from(row.hex, 'hex') : row.text;
const accepts = (parse: () => unknown) => { try { parse(); return true; } catch { return false; } };
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const decodeFingerprint = (text: string) => {
  const bits = [...text.replaceAll('-', '')].map(symbol => CROCKFORD.indexOf(symbol).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)));
};
const decision = (record: string | null, event: unknown) => {
  const result = transition(record === null ? null : parseRecord(record), event as CommunityAnchorEvent);
  return result.result === 'write' ? {...result, record: serializeRecord(result.record)} : result;
};

describe('community trust anchor core', () => {
  test('layout: the preimage is length-prefixed bytes', () => {
    for (const row of golden.layout) {
      expect(lpPreimage(row.fields).toString('hex')).toBe(row.preimage);
      expect(lpDigest(row.fields)).toBe(row.digest);
    }
    // Pairs that one separator or plain concatenation would merge stay apart.
    expect(new Set(golden.layout.map(row => row.digest)).size).toBe(golden.layout.length);
    const korean = golden.layout.find(row => row.fields.length === 1 && row.fields[0] === '커뮤니티')!;
    expect(korean.preimage.slice(0, 8)).toBe('0000000c');
    expect(golden.domain).toBe(COMMUNITY_ANCHOR_DIGEST_DOMAIN);
  });

  test('anchors: digest and 80-bit fingerprint', () => {
    for (const row of golden.anchors) {
      expect(parseAnchor(row.anchor)).toEqual(row.anchor);
      expect(anchorDigest(row.anchor)).toBe(row.digest);
      expect(lpDigest([COMMUNITY_ANCHOR_DIGEST_DOMAIN, row.anchor.origin, row.anchor.issuerPublicKey, row.anchor.profileId])).toBe(row.digest);
      // A seal's effective digest is the same function over its three values.
      expect(sealDigest(row.anchor)).toBe(row.digest);
      expect(fingerprint(row.digest)).toBe(row.fingerprint);
      expect(row.fingerprint).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      expect(decodeFingerprint(row.fingerprint).toString('hex')).toBe(row.digest.slice(0, 20));
    }
    for (const row of golden.fingerprints) {
      expect(accepts(() => fingerprint(row.digest)) ? fingerprint(row.digest) : null).toBe(row.fingerprint);
      if (row.fingerprint) expect(decodeFingerprint(row.fingerprint).toString('hex')).toBe(row.digest.slice(0, 20));
    }
  });

  test('invalid: the seal rules reject the same inputs', () => {
    expect(golden.invalid.length).toBeGreaterThan(25);
    for (const value of golden.invalid) {
      expect(accepts(() => parseCommunityBuildConfig(value))).toBe(false);
      expect(accepts(() => parseAnchor(value))).toBe(false);
      expect(accepts(() => anchorDigest(value))).toBe(false);
    }
    const key = golden.anchors[0]!.anchor.issuerPublicKey;
    for (const length of [86, 88]) {
      const bad = golden.invalid.find(value => (value as {issuerPublicKey?: unknown})?.issuerPublicKey === (length === 86 ? key.slice(0, 86) : key + 'A'));
      expect(bad).toBeDefined();
    }
  });

  test('records: only canonical bytes are accepted', () => {
    for (const row of golden.records.valid) {
      const record = parseRecord(row.text, row.generation);
      expect(serializeRecord(record)).toBe(row.text);
      expect(parseRecord(Buffer.from(row.text, 'utf8'))).toEqual(record);
      expect(String(record.generation)).toBe(row.generation);
    }
    for (const row of golden.records.invalid as {name: string; text: string; hex?: string; generation?: string}[])
      expect([row.name, accepts(() => parseRecord(bytesOf(row), row.generation))]).toEqual([row.name, false]);
    for (const text of golden.pins.valid) expect(serializePin(parsePin(text))).toBe(text);
    for (const row of golden.pins.invalid) expect([row.name, accepts(() => parsePin(row.text))]).toEqual([row.name, false]);
    for (const row of golden.pinned)
      expect(anchorPinned(row.record === null ? null : parseRecord(row.record), row.pin === null ? null : parsePin(row.pin))).toBe(row.pinned);
  });

  test('transitions: one change rule', () => {
    const results = new Set<string>();
    for (const row of golden.transitions) {
      expect([row.name, decision(row.record, row.event)]).toEqual([row.name, row.expected as never]);
      results.add(row.expected.result + ':' + ((row.expected as {code?: string}).code ?? ''));
    }
    expect([...results].sort()).toEqual(['no-write:', 'refuse:community-anchor-invalid', 'refuse:community-anchor-mismatch',
      'refuse:community-anchor-unavailable', 'write:']);
    // Mismatch is refused in both waiting states; a cleared record is the only way to another anchor.
    const names = golden.transitions.filter(row => (row.expected as {code?: string}).code === 'community-anchor-mismatch').map(row => parseRecord(row.record!).state);
    expect(names.sort()).toEqual(['active', 'provisional']);
    // Re-adopting the same anchor is a new adoption, so the earlier pins no longer count.
    const readopt = golden.transitions.find(row => row.name.startsWith('confirm the same anchor after a reset'))!;
    const next = parseRecord((readopt.expected as {record: string}).record);
    expect(next.adoption).toBe(parseRecord(readopt.record!).adoption + 1);
    expect(anchorPinned(next, parsePin(serializePin({adoption: next.adoption - 1, confirmedAt: 0, digest: next.digest!, v: 1})))).toBe(false);
  });

  test('modes: only the exact runtime marker without a seal reads an anchor', () => {
    for (const row of golden.modes) {
      expect([JSON.stringify(row.info), communityTrustMode(row.info as Record<string, unknown>)]).toEqual([JSON.stringify(row.info), row.mode]);
      expect(accepts(() => parseCommunityBuildConfig((row.info as Record<string, unknown>)[COMMUNITY_CONFIG_INFO_KEY]))).toBe(row.sealParses);
    }
    expect(COMMUNITY_RUNTIME_TRUST_INFO_KEY).toBe('AgentsToZCommunityTrustV1');
    for (const path of [CONTROL_CORE, SCREEN_CORE]) expect(read(path)).toContain(`runtimeTrustKey = "${COMMUNITY_RUNTIME_TRUST_INFO_KEY}"`);
  });
});

describe('community trust anchor sources', () => {
  test('the two Swift cores are the same code apart from their names', () => {
    const code = (text: string) => text.split('\n').filter(line => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && trimmed !== '#if os(macOS)' && trimmed !== '#endif';
    }).join('\n').trim();
    const screen = read(SCREEN_CORE);
    const iphone = screen.replace(/^#if os\(macOS\)[^]*?^#endif$/gm, '');
    for (const symbol of ['struct ScreenCommunityAnchor:', 'func parseAnchor(', 'func digest(', 'func digestBytes(', 'func fingerprint(']) expect(iphone).toContain(symbol);
    for (const symbol of ['struct ScreenCommunityAnchorRecord:', 'struct ScreenCommunityAnchorPin:', 'runtimeTrustKey',
      'func parseRecord(', 'func parsePin(', 'func transition(', 'func resolve(', 'func entitlementValid(']) expect(iphone).not.toContain(symbol);
    expect(code(screen)).toBe(code(read(CONTROL_CORE)).replaceAll('CommunityControl', 'ScreenCommunity'));
    // Pure: no keychain, task or LocalAuthentication call reaches a core.
    for (const path of [CONTROL_CORE, SCREEN_CORE]) {
      const text = read(path);
      expect(text.match(/^import \w+/gm)).toEqual(['import Foundation', 'import CryptoKit']);
      expect(code(text)).not.toMatch(/SecItem|SecTask|kSec|LAContext/);
    }
  });

  test('the shared keychain names agree across Control, Screen and TypeScript', () => {
    const query = read('native/computer-use/Sources/ComputerUseApproval/ControlKeychainQuery.swift');
    expect(query).toContain(`sharedGroup = "${COMMUNITY_ANCHOR_KEYCHAIN_GROUP}"`);
    expect(query).toContain(`anchorRecordService = "${COMMUNITY_ANCHOR_KEYCHAIN_SERVICE}"`);
    expect(query).toContain(`genericPassword(service: anchorRecordService, account: "${COMMUNITY_ANCHOR_KEYCHAIN_ACCOUNT}", group: .shared)`);
    const screen = read('native/screen-control/Sources/ScreenControlCore/ScreenCommunityAnchorKeychain.swift');
    expect(screen).toContain(`sharedGroup = "${COMMUNITY_ANCHOR_KEYCHAIN_GROUP}"`);
    expect(screen).toContain(`service = "${COMMUNITY_ANCHOR_KEYCHAIN_SERVICE}"`);
    expect(screen).toContain(`account = "${COMMUNITY_ANCHOR_KEYCHAIN_ACCOUNT}"`);
    // Screen and the Viewer only read the record.
    expect(screen).not.toMatch(/SecItemAdd|SecItemUpdate|SecItemDelete/);
  });

  test('the core stays out of the failure sentences and every portal bundle', () => {
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mts|mjs)$/.test(name) && /communityTrustAnchor['"]|communityTrustAnchor\.ts['"]/.test(readFileSync(path, 'utf8'))) importers.push(relative(ROOT, path));
      }
    };
    walk(join(ROOT, 'src'));
    // Only the sidecar's status parser and the install-app precheck (Slices C and D) may use it.
    for (const path of importers) expect(['src/communityTrustAnchorStatus.ts', 'src/macosCommunityUpgrade.ts']).toContain(path);
    expect(read('src/communityControlFailureText.ts')).not.toContain('communityTrustAnchor');
  });

  test('no portal entry reaches the anchor modules through any chain of value imports', () => {
    // Tests review 2026-11-10: the direct-importer check above cannot see a chain (communityComponentIdentity.ts → the status
    // parser → the core → scripts/communityBuildConfig.ts, node:fs). The sidecar now injects that reader, and this walks every
    // value import from each portal entry (Bun's scanner drops `import type`, as agentDialogueControl.ts → agentDialogueHost.ts).
    const scanners = {ts: new Bun.Transpiler({loader: 'ts'}), tsx: new Bun.Transpiler({loader: 'tsx'})};
    const resolveImport = (from: string, spec: string) => {
      if (!spec.startsWith('.')) return null;
      const base = resolve(from, '..', spec);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.mts`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
        try { if (statSync(candidate).isFile()) return candidate; } catch {}
      }
      return null;
    };
    const forbidden = ['src/communityTrustAnchor.ts', 'src/communityTrustAnchorStatus.ts', 'src/macosCommunityUpgrade.ts'];
    for (const entry of ['src/remote-control-portal-main.tsx']) {
      const seen = new Map<string, string | null>([[join(ROOT, entry), null]]), queue = [join(ROOT, entry)];
      while (queue.length) {
        const file = queue.shift()!;
        if (!/\.(ts|tsx|mts)$/.test(file)) continue;
        const scanner = file.endsWith('.tsx') ? scanners.tsx : scanners.ts;
        for (const {path} of scanner.scanImports(readFileSync(file, 'utf8'))) {
          const next = resolveImport(file, path);
          if (next && !seen.has(next)) { seen.set(next, file); queue.push(next); }
        }
      }
      expect(seen.size).toBeGreaterThan(50); // the walk really followed the portal's graph
      for (const target of forbidden) {
        const chain: string[] = [];
        for (let at: string | null | undefined = join(ROOT, target); at && seen.has(at); at = seen.get(at)) chain.unshift(relative(ROOT, at));
        expect([entry, target, chain.length ? chain : null]).toEqual([entry, target, null]);
      }
    }
  });
});

describe('community anchor status parsers (sidecar)', () => {
  // Control's own bytes (CommunityAnchorFlowChecks.testStatusReadsNothingUnlessRuntime compares them to this file).
  const controlStatus = JSON.parse(read('tests/fixtures/community-anchor-status.json')) as Record<string, unknown>;
  const good = controlStatus.anchor as {origin: string; issuerPublicKey: string; profileId: string};
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e', other = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const notRead = (mode: string) => ({success: true, halted: false, anchorProtocolVersion: 1, mode, state: 'not-read', anchor: null, digest: null,
    fingerprint: null, generation: 0, adoption: 0, pinned: false, proposal: null, proposalsLeft: 0});
  const runtime = (changes: Record<string, unknown>) => ({...notRead('runtime'), state: 'absent', proposalsLeft: 3, ...changes});
  const older = {success: false, code: 'invalid-request', notDispatched: true, halted: false};

  test("Control's own answer parses, and the check code is the anchor's own", () => {
    const status = parseCommunityAnchorStatus(controlStatus)!;
    expect(status).toBeDefined();
    expect(status.mode).toBe('runtime');
    expect(status.state).toBe('provisional');
    expect(status.anchor).toEqual(good);
    expect(status.digest).toBe(anchorDigest(good));
    expect(status.fingerprint).toBe(fingerprint(status.digest!));
    expect([status.generation, status.adoption, status.pinned, status.proposalsLeft]).toEqual([1, 1, true, 2]);
    expect(status.proposal).toEqual({proposalId: id, state: 'confirmed', digest: status.digest!, fingerprint: status.fingerprint!, expiresAt: 1793000600000});
    expect(communityAnchorStatusAnswer(controlStatus)).toEqual({supported: true, status});
    expect(COMMUNITY_ANCHOR_PROTOCOL_VERSION).toBe(1);
  });

  test('a sealed, unmarked or malformed build says not-read with empty values, and nothing else is read as that', () => {
    for (const mode of ['sealed', 'none', 'malformed']) {
      expect(parseCommunityAnchorStatus(notRead(mode))?.state).toBe('not-read');
      for (const change of [{state: 'absent'}, {anchor: good}, {generation: 1}, {adoption: 1}, {pinned: true}, {proposalsLeft: 3},
        {proposal: {proposalId: id, state: 'pending', digest: controlStatus.digest, fingerprint: controlStatus.fingerprint, expiresAt: 1}}])
        expect([mode, change, parseCommunityAnchorStatus({...notRead(mode), ...change})]).toEqual([mode, change, undefined]);
    }
    // A runtime build never answers not-read.
    expect(parseCommunityAnchorStatus(notRead('runtime'))).toBeUndefined();
    for (const state of ['absent', 'cleared', 'unavailable'] as const)
      expect(parseCommunityAnchorStatus(runtime({state, generation: state === 'absent' ? 0 : 2, adoption: state === 'absent' ? 0 : 1}))?.state).toBe(state);
  });

  test('unknown keys, missing keys, wrong types and an anchor that does not match its digest are not an answer', () => {
    const bad: Record<string, unknown>[] = [
      {...controlStatus, extra: 1},
      Object.fromEntries(Object.entries(controlStatus).filter(([key]) => key !== 'proposalsLeft')),
      {...controlStatus, anchorProtocolVersion: 2}, {...controlStatus, success: false}, {...controlStatus, halted: true},
      {...controlStatus, mode: 'Runtime'}, {...controlStatus, state: 'pending'}, {...controlStatus, generation: -1}, {...controlStatus, adoption: 1.5},
      {...controlStatus, proposalsLeft: 4}, {...controlStatus, pinned: 'true'},
      {...controlStatus, digest: '0'.repeat(64)}, {...controlStatus, fingerprint: 'AAAA-AAAA-AAAA-AAAA'},
      {...controlStatus, anchor: {...good, origin: 'http://fixture.workers.dev'}}, {...controlStatus, anchor: {...good, extra: 'x'}},
      {...controlStatus, state: 'cleared'}, {...controlStatus, state: 'absent'},
      {...controlStatus, anchor: null}, {...controlStatus, anchor: null, digest: null, fingerprint: null},
      runtime({pinned: true}), runtime({generation: 1}), runtime({state: 'cleared', pinned: true}),
      {...controlStatus, proposal: {...(controlStatus.proposal as object), extra: 1}},
      {...controlStatus, proposal: {...(controlStatus.proposal as object), state: 'waiting'}},
      // The proposal's check code must be its own digest's, and the digest must be there.
      {...controlStatus, proposal: {...(controlStatus.proposal as object), digest: 'a'.repeat(64)}},
      {...controlStatus, proposal: Object.fromEntries(Object.entries(controlStatus.proposal as object).filter(([key]) => key !== 'digest'))},
      {...controlStatus, proposal: {...(controlStatus.proposal as object), proposalId: id.toUpperCase()}},
    ];
    for (const reply of bad) {
      expect([reply, parseCommunityAnchorStatus(reply)]).toEqual([reply, undefined]);
      expect(communityAnchorStatusAnswer(reply)).toEqual({supported: null});
    }
    for (const reply of [null, [], 'ok', 1, Object.create(null)]) expect(communityAnchorStatusAnswer(reply)).toEqual({supported: null});
  });

  test("an older Control's own invalid-request is supported:false; the bridge's refusal and other failures are not", () => {
    expect(communityAnchorStatusAnswer(older)).toEqual({supported: false});
    expect(communityAnchorProposeAnswer(older, {proposalId: id, anchor: good})).toEqual({supported: false});
    for (const reply of [{success: false, code: 'invalid-request', notDispatched: true}, {...older, halted: true}, {...older, notDispatched: false},
      {...older, code: 'unknown-operation'}, {...older, extra: 1}])
      expect([reply, communityAnchorStatusAnswer(reply)]).toEqual([reply, {supported: null}]);
  });

  test('a propose answer must name the proposal and the check code that were sent', () => {
    const code = fingerprint(anchorDigest(good));
    const pending = {success: true, halted: false, state: 'pending', proposalId: id, fingerprint: code, expiresAt: 1793000600000};
    expect(communityAnchorProposeAnswer(pending, {proposalId: id, anchor: good}))
      .toEqual({supported: true, proposed: {state: 'pending', proposalId: id, fingerprint: code, expiresAt: 1793000600000}});
    const confirmed = {success: true, halted: false, state: 'already-confirmed', fingerprint: code};
    expect(communityAnchorProposeAnswer(confirmed, {proposalId: id, anchor: good})).toEqual({supported: true, proposed: {state: 'already-confirmed', fingerprint: code}});
    for (const refused of COMMUNITY_ANCHOR_REFUSALS)
      expect(communityAnchorProposeAnswer({success: false, code: refused, notDispatched: true, halted: false}, {proposalId: id, anchor: good}))
        .toEqual({supported: true, refused});
    expect([...COMMUNITY_ANCHOR_REFUSALS]).toEqual(['community-anchor-sealed', 'community-anchor-unsupported', 'community-anchor-invalid',
      'community-anchor-unavailable', 'community-anchor-mismatch', 'community-anchor-pending', 'community-anchor-rate-limited']);
    for (const reply of [{...pending, proposalId: other}, {...pending, fingerprint: 'AAAA-AAAA-AAAA-AAAA'}, {...pending, extra: 1}, {...pending, expiresAt: -1},
      {...pending, state: 'confirmed'}, {...confirmed, fingerprint: 'AAAA-AAAA-AAAA-AAAA'}, {...confirmed, proposalId: id},
      {success: false, code: 'community-anchor-later', notDispatched: true, halted: false},
      {success: false, code: 'community-anchor-pending', notDispatched: false, halted: false},
      {success: false, code: 'community-anchor-pending', notDispatched: true}, null, 'pending'])
      expect([reply, communityAnchorProposeAnswer(reply, {proposalId: id, anchor: good})]).toEqual([reply, {supported: null}]);
  });

  test('the route reads only exactly status or propose with a seal-valid anchor', async () => {
    expect(COMMUNITY_ANCHOR_ROUTE).toBe('/api/agent-runtime/community-anchor');
    expect(parseCommunityAnchorRouteRequest({action: 'status'})).toEqual({action: 'status'});
    expect(parseCommunityAnchorRouteRequest({action: 'propose', proposalId: id, anchor: good})).toEqual({action: 'propose', proposalId: id, anchor: good});
    for (const body of [{}, {action: 'status', extra: 1}, {action: 'confirm'}, {action: 'reset'}, {action: 'clear'},
      {action: 'propose', proposalId: id}, {action: 'propose', proposalId: 'x', anchor: good}, {action: 'propose', proposalId: id.toUpperCase(), anchor: good},
      {action: 'propose', proposalId: id, anchor: {...good, origin: 'http://fixture.workers.dev'}}, {action: 'propose', proposalId: id, anchor: {...good, extra: 1}},
      {action: 'propose', proposalId: id, anchor: good, extra: 1}, null, [], 'status']) {
      expect([body, parseCommunityAnchorRouteRequest(body)]).toEqual([body, null]);
      expect(await communityAnchorRoute(body, null)).toEqual({status: 400, body: {success: false, code: 'COMMUNITY_ANCHOR_REQUEST_INVALID'}});
    }
    // The verified Main link carries exactly the two operations; an unverified or failing link is supported:null.
    const sent: Record<string, unknown>[] = [];
    const link = (reply: unknown, verifiedMain = true) => ({verifiedMain, request: async (value: Record<string, unknown>) => {
      sent.push(value); if (reply instanceof Error) throw reply; return reply as Record<string, unknown>; }});
    expect(await communityAnchorRoute({action: 'status'}, link(controlStatus))).toEqual({status: 200,
      body: {success: true, supported: true, status: parseCommunityAnchorStatus(controlStatus)}});
    expect(await communityAnchorRoute({action: 'propose', proposalId: id, anchor: good}, link(older))).toEqual({status: 200, body: {success: true, supported: false}});
    expect(sent).toEqual([{operation: 'community-anchor-status'}, {operation: 'community-anchor-propose', proposalId: id, anchor: good}]);
    sent.length = 0;
    expect(await readCommunityAnchorStatus(link(controlStatus, false))).toEqual({supported: null});
    expect(await readCommunityAnchorStatus(null)).toEqual({supported: null});
    expect(await readCommunityAnchorStatus(link(new Error('closed')))).toEqual({supported: null});
    expect(await proposeCommunityAnchor(link(controlStatus, false), id, good)).toEqual({supported: null});
    expect(sent).toEqual([{operation: 'community-anchor-status'}]);
  });
});

describe.skipIf(process.platform !== 'darwin')('community trust anchor Swift cores', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'agentstoz-community-anchor-'));
  afterAll(() => rmSync(scratch, {recursive: true, force: true}));
  test('both Swift implementations agree with the golden file', () => {
    const probe = join(scratch, 'anchor-probe');
    const compile = Bun.spawnSync(['swiftc', join(ROOT, 'native/screen-control/Sources/ScreenControlCore/ScreenCommunityBundleConfiguration.swift'),
      join(ROOT, 'native/computer-use/Sources/ComputerUseApproval/CommunityControlBundleConfiguration.swift'), join(ROOT, CONTROL_CORE), join(ROOT, SCREEN_CORE),
      join(ROOT, 'tests/fixtures/community-anchor-probe.swift'), '-o', probe], {stdout: 'pipe', stderr: 'pipe'});
    if (compile.exitCode !== 0) throw Error(compile.stderr.toString());
    const run = Bun.spawnSync([probe, join(ROOT, 'tests/fixtures/community-anchor-golden.json')], {stdout: 'pipe', stderr: 'pipe'});
    expect(run.exitCode).toBe(0);
    const out = JSON.parse(run.stdout.toString());
    const expected = {
      layout: golden.layout.map(row => [row.preimage, row.digest]),
      anchors: golden.anchors.map(row => [row.digest, row.fingerprint]),
      invalid: golden.invalid.map(() => false),
      recordsValid: golden.records.valid.map(row => row.text),
      recordsInvalid: golden.records.invalid.map(() => false),
      pinsValid: golden.pins.valid,
      pinsInvalid: golden.pins.invalid.map(() => false),
      pinned: golden.pinned.map(row => row.pinned),
      transitions: golden.transitions.map(row => row.expected),
      fingerprints: golden.fingerprints.map(row => row.fingerprint),
      modes: golden.modes.map(row => [row.mode, row.sealParses]),
      entitlements: golden.entitlements.map(row => row.valid),
    };
    for (const core of ['control', 'screen']) {
      for (const [section, rows] of Object.entries(expected)) {
        const got = out[core][section] as unknown[];
        expect(got.length).toBe(rows.length);
        rows.forEach((row, index) => expect([core, section, index, got[index]]).toEqual([core, section, index, row]));
      }
    }
    // The entitlement rows are Swift-only; they accept exactly [own, shared].
    expect(golden.entitlements.filter(row => row.valid).map(row => row.groups)).toEqual([[golden.entitlements[0]!.own, golden.entitlements[0]!.shared]]);
  }, 120_000);
});
