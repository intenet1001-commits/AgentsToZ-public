import { DEFAULT_REMOTE_CONTROLLER_ORIGIN } from '../src/defaultRemoteControllerOrigin';
import { describe, expect, test } from 'bun:test';
import { resolvePortalVocLogEndpoint } from '../src/portalDiagnostics';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactDiagnosticText } from '../src/diagnosticLogRedaction';
import {
  buildDiagnosticBundle,
  forgetPreparedBundle,
  newestChars,
  preparedBundle,
  rememberPreparedBundle,
  resetPreparedBundlesForTests,
  saveLocalDiagnosticCopy,
  sendDiagnosticBundle,
  sha256Hex,
  vocLogEndpoint,
} from '../src/diagnosticLogs.server';
import { developerLogDeliveryText } from '../src/components/DeveloperLogDialog';
import { VOC_SERVER_SQL, VOC_SERVER_TABLES } from '../src/schemaSql';
import { configuredVocEndpoint } from '../voc-remote';
import { builtInVocEndpointFromEnv, ownerVocEndpointFromCheckout, planSidecarBuild } from '../build-sidecar';

const ROOT = join(import.meta.dir, '..');

describe('redaction', () => {
  test('secrets, people and home folders do not leave the device', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
    const text = [
      'Authorization: Bearer abc.def.ghi',
      `token=${'a1'.repeat(10)} password: hunter2 apikey="xyz123"`,
      `jwt ${jwt}`,
      'key sk-ant-' + 'api03-abcdefghijklmnop',
      'gh ghp_' + 'abcdefghijklmnopqrst',
      'mail someone@example.com phone 010-1234-5678 intl +82 10 1234 5678',
      'path /Users/cs-work/forcs/app and /Users/other/x and C:\\Users\\kim\\AppData',
      `long ${'Ab3'.repeat(12)}`,
      'session ok: 42 frames, uuid 123e4567-e89b-12d3-a456-426614174000',
    ].join('\n');
    const out = redactDiagnosticText(text, '/Users/cs-work');
    for (const leaked of ['abc.def.ghi', 'hunter2', 'xyz123', jwt, 'sk-ant-api03', 'ghp_abc', 'someone@example.com',
      '010-1234-5678', '+82 10 1234 5678', 'cs-work', '/Users/other', 'kim', 'Ab3Ab3Ab3Ab3']) {
      expect(out).not.toContain(leaked);
    }
    expect(out).toContain('~/forcs/app');
    expect(out).toContain('/Users/[user]/x');
    expect(out).toContain('session ok: 42 frames');
    expect(out).toContain('123e4567-e89b-12d3-a456-426614174000');
  });
});

describe('bundle', () => {
  test('newest characters are kept from a line boundary', () => {
    expect(newestChars('short', 10)).toEqual({ text: 'short', truncated: false });
    const cut = newestChars('first line\nsecond line\nthird line', 18);
    expect(cut.truncated).toBe(true);
    expect(cut.text).toBe('third line');
  });

  test('sources are redacted, capped per source and in total, and hashed as sent', async () => {
    const bundle = await buildDiagnosticBundle({
      platform: 'mac', appVersion: 'v1 2026.11.22', osVersion: 'macOS 26', home: '/Users/me', id: '00000000-0000-4000-8000-000000000001',
      maxChars: 3_000,
      sources: [
        { name: 'a', maxChars: 1_000, read: () => 'x\n'.repeat(2_000) + 'token=secretvalue /Users/me/f' },
        { name: 'missing', maxChars: 1_000, read: () => null },
        { name: 'broken', maxChars: 1_000, read: () => { throw new Error('nope'); } },
        { name: 'b', maxChars: 5_000, read: async () => 'y\n'.repeat(5_000) },
      ],
    });
    expect(bundle.sections.map(s => s.name)).toEqual(['a', 'broken', 'b']);
    expect(bundle.sections[0]!.truncated).toBe(true);
    expect(bundle.sections[0]!.chars).toBeLessThanOrEqual(1_000);
    expect(bundle.content.length).toBeLessThanOrEqual(3_200);
    expect(bundle.content).toContain('token=[redacted] ~/f');
    expect(bundle.content).toContain('(읽지 못함: nope)');
    expect(bundle.sha256).toBe(sha256Hex(bundle.content));
  });

  test('a prepared bundle is what is sent, and it expires', async () => {
    resetPreparedBundlesForTests();
    const bundle = await buildDiagnosticBundle({ platform: 'mac', appVersion: '', osVersion: '', sources: [], id: '00000000-0000-4000-8000-000000000002' });
    rememberPreparedBundle(bundle, 1_000);
    expect(preparedBundle(bundle.id, 2_000)).toBe(bundle);
    expect(preparedBundle(bundle.id, 1_000 + 15 * 60_000 + 1)).toBeNull();
    rememberPreparedBundle(bundle, 1_000);
    forgetPreparedBundle(bundle.id);
    expect(preparedBundle(bundle.id, 2_000)).toBeNull();
  });
});

describe('sending', () => {
  const bundleFor = () => buildDiagnosticBundle({
    platform: 'mac', appVersion: 'v1', osVersion: 'macOS', id: '00000000-0000-4000-8000-000000000003',
    sources: [{ name: 'log', maxChars: 100, read: () => 'hello' }],
  });
  const reply = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  test('the log endpoint sits beside submit-voc, and no VOC means no logs', () => {
    expect(vocLogEndpoint('https://ref.supabase.co/functions/v1/submit-voc')).toBe('https://ref.supabase.co/functions/v1/submit-voc-log');
    expect(vocLogEndpoint(null)).toBeNull();
  });

  test('the request carries the prepared id, hash and redacted note', async () => {
    const bundle = await bundleFor();
    let sent: any = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ accepted: true, remaining: 7, dailyLimit: 10 }), { status: 201 });
    }) as unknown as typeof fetch;
    const delivery = await sendDiagnosticBundle({ bundle, note: ' 메일 a@b.com 으로 연락 ', endpoint: 'https://x', installationId: 'id', fetchImpl });
    expect(delivery).toEqual({ status: 'sent', id: bundle.id, remaining: 7, dailyLimit: 10 });
    expect(sent.record.id).toBe(bundle.id);
    expect(sent.record.sha256).toBe(bundle.sha256);
    expect(sent.record.note).toBe('메일 [email] 으로 연락');
    expect(sent.installationId).toBe('id');
  });

  test('outcomes map to what the person is told', async () => {
    const bundle = await bundleFor();
    const send = (fetchImpl: typeof fetch) => sendDiagnosticBundle({ bundle, note: '', endpoint: 'https://x', installationId: 'id', fetchImpl });
    expect(await sendDiagnosticBundle({ bundle, note: '', endpoint: null, installationId: 'id' })).toEqual({ status: 'unconfigured' });
    expect(await send(reply(201, { accepted: true, duplicate: true, remaining: 0, dailyLimit: 10 })))
      .toMatchObject({ status: 'sent', duplicate: true });
    expect(await send(reply(429, { accepted: false, reason: 'rate_limited', dailyLimit: 10 }))).toEqual({ status: 'rate_limited', dailyLimit: 10 });
    expect(await send(reply(503, { accepted: false, reason: 'disabled' }))).toEqual({ status: 'disabled' });
    expect(await send(reply(403, { accepted: false, reason: 'app_blocked' }))).toEqual({ status: 'blocked', scope: 'app' });
    expect(await send(reply(400, { error: 'hash_mismatch' }))).toEqual({ status: 'failed', error: 'hash_mismatch' });
    expect(await send(reply(503, { error: 'storage_failed' }))).toEqual({ status: 'failed', error: 'storage_failed' });
    // A gateway error without the receiver's own answer may follow a stored row.
    expect(await send(reply(502, {}))).toEqual({ status: 'unknown', error: 'HTTP 502' });
    expect(await send((async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toEqual({ status: 'unknown', error: 'offline' });
  });

  test('every outcome has words, and an unknown one says a resend stores once', () => {
    expect(developerLogDeliveryText({ status: 'unknown', error: 'x' }).text).toContain('두 번 저장되지 않습니다');
    expect(developerLogDeliveryText({ status: 'sent', id: 'i', remaining: 3 }).text).toContain('3번');
    expect(developerLogDeliveryText({ status: 'unconfigured' }).tone).toBe('error');
  });

  test('a local copy records the delivery and only the newest ten are kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'diag-'));
    const bundle = await bundleFor();
    let path: string | null = null;
    for (let i = 0; i < 12; i += 1) {
      path = saveLocalDiagnosticCopy(dir, { ...bundle, id: `0000000${i.toString(16)}-x`, createdAt: `2026-11-22T0${Math.floor(i / 10)}:0${i % 10}:00.000Z` },
        'note', { status: 'unknown', error: 'offline' });
    }
    expect(readdirSync(join(dir, 'diagnostic-logs'))).toHaveLength(10);
    expect(readFileSync(path!, 'utf8')).toContain('"status":"unknown"');
  });
});

describe('built-in receiver', () => {
  const endpoint = 'https://ref.supabase.co/functions/v1/submit-voc';
  test('the signed sidecar carries the receiver; a runtime value still wins and off still disables', () => {
    expect(configuredVocEndpoint({}, endpoint)).toBe(endpoint);
    expect(configuredVocEndpoint({}, '')).toBeNull();
    expect(configuredVocEndpoint({ AGENTSTOZ_VOC_ENDPOINT: 'off' }, endpoint)).toBeNull();
    expect(configuredVocEndpoint({ AGENTSTOZ_VOC_ENDPOINT: 'https://other.supabase.co/functions/v1/submit-voc' }, endpoint))
      .toBe('https://other.supabase.co/functions/v1/submit-voc');
  });

  test('the owner build reads only its main checkout receiver and respects a shell override', () => {
    const root = mkdtempSync(join(tmpdir(), 'atz-owner-voc-'));
    try {
      const gitCommonDir = join(root, '.git');
      expect(ownerVocEndpointFromCheckout({}, gitCommonDir)).toBeNull();
      writeFileSync(join(root, '.env'), `UNRELATED_FIXTURE=private\nVITE_VOC_ENDPOINT="${endpoint}"\n`);
      expect(ownerVocEndpointFromCheckout({}, gitCommonDir)).toBe(endpoint);
      expect(ownerVocEndpointFromCheckout({}, join(root, 'unrelated'))).toBeNull();
      expect(ownerVocEndpointFromCheckout({AGENTSTOZ_VOC_ENDPOINT: 'off'}, gitCommonDir)).toBeNull();
      const override = 'https://other.supabase.co/functions/v1/submit-voc';
      expect(ownerVocEndpointFromCheckout({AGENTSTOZ_VOC_ENDPOINT: override}, gitCommonDir)).toBe(override);
      const macBuild = readFileSync(join(ROOT, 'build-macos.ts'), 'utf8');
      expect(macBuild).toContain('developerId && communityOptions.communityConfig && !allowUnpublishedSource');
    } finally { rmSync(root, {recursive: true, force: true}); }
  });

  test('the build defines it only for the API sidecar and refuses a wrong URL', () => {
    expect(builtInVocEndpointFromEnv({})).toBeNull();
    expect(builtInVocEndpointFromEnv({ AGENTSTOZ_VOC_ENDPOINT: 'off' })).toBeNull();
    expect(builtInVocEndpointFromEnv({ VITE_VOC_ENDPOINT: endpoint })).toBe(endpoint);
    expect(() => builtInVocEndpointFromEnv({ AGENTSTOZ_VOC_ENDPOINT: 'https://evil.example/submit-voc' })).toThrow();
    const plan = planSidecarBuild({ kind: 'development' }, { projectRoot: '/r', platform: 'darwin', arch: 'arm64', bunExecutable: 'bun', vocEndpoint: endpoint });
    const api = plan.commands.find(c => c.entrypoint === 'api-sidecar-entry.ts')!;
    expect(api.args.join(' ')).toContain(`__AGENTSTOZ_BUILT_IN_VOC_ENDPOINT__="${endpoint}"`);
    for (const other of plan.commands.filter(c => c.entrypoint !== 'api-sidecar-entry.ts')) {
      expect(other.args.join(' ')).not.toContain('VOC');
    }
    const none = planSidecarBuild({ kind: 'development' }, { projectRoot: '/r', platform: 'darwin', arch: 'arm64', bunExecutable: 'bun', vocEndpoint: null });
    expect(none.commands.map(c => c.args.join(' ')).join(' ')).not.toContain('VOC');
  });
});

describe('receiver', () => {
  test('the migration matches the schema the app installs', () => {
    const migration = readFileSync(join(ROOT, 'supabase/migrations/20261122010000_voc_logs.sql'), 'utf8');
    const body = migration.split('\n').filter(line => !line.startsWith('--')).join('\n').trim();
    expect(VOC_SERVER_SQL).toContain(body);
    expect(VOC_SERVER_TABLES).toContain('portmgr_voc_logs');
    expect(body).toContain('alter table public.portmgr_voc_logs enable row level security');
    expect(body).toContain('revoke all privileges on table public.portmgr_voc_logs from public, anon, authenticated');
    expect(body).toContain("'duplicate'");
  });

  test('the Edge Function checks the hash, scrubs again and needs no user JWT', () => {
    const fn = readFileSync(join(ROOT, 'supabase/functions/submit-voc-log/index.ts'), 'utf8');
    expect(fn).toContain("'hash_mismatch'");
    expect(fn).toContain('portmgr_submit_voc_log');
    expect(fn).toContain('const stored = scrub(content)');
    expect(readFileSync(join(ROOT, 'supabase/config.toml'), 'utf8')).toContain('[functions.submit-voc-log]\nverify_jwt = false');
  });
});

describe('phone', () => {
  test('portal errors are kept in memory, newest last and bounded', async () => {
    const { recordPortalDiagnostic, portalDiagnosticText, resetPortalDiagnosticsForTests } = await import('../src/portalDiagnostics');
    resetPortalDiagnosticsForTests();
    expect(portalDiagnosticText()).toBeNull();
    for (let i = 0; i < 250; i += 1) recordPortalDiagnostic('error', new Error(`boom ${i}`));
    const text = portalDiagnosticText()!;
    expect(text.split('\n').filter(line => / error Error: boom /.test(line))).toHaveLength(200);
    expect(text).toContain('boom 249');
    expect(text).not.toContain('boom 49\n');
  });

  test('the iOS bridge answer is used only when the app announces it', async () => {
    const { nativeDiagnostics } = await import('../src/portalDiagnostics');
    const bridge = { postMessage: async () => ({ appVersion: '1.0 (2990)', osVersion: 'iOS 26.1', log: 'line' }) };
    expect(await nativeDiagnostics({ webkit: { messageHandlers: { agentstozDiagnosticLogs: bridge } } } as any)).toBeNull();
    expect(await nativeDiagnostics({ agentstozNativeDiagnosticLogs: true, webkit: { messageHandlers: { agentstozDiagnosticLogs: bridge } } } as any))
      .toEqual({ appVersion: '1.0 (2990)', osVersion: 'iOS 26.1', log: 'line' });
    expect(await nativeDiagnostics({ agentstozNativeDiagnosticLogs: true } as any)).toBeNull();
  });

  test('a phone bundle carries the app log, redacted, and a stable installation id', async () => {
    const { preparePortalDiagnosticBundle, portalInstallationId, resetPortalDiagnosticsForTests, recordPortalDiagnostic } = await import('../src/portalDiagnostics');
    resetPortalDiagnosticsForTests();
    recordPortalDiagnostic('warn', 'relay token=abcdef123456');
    const win = {
      agentstozNativeDiagnosticLogs: true,
      navigator: { userAgent: 'iPhone' },
      webkit: { messageHandlers: { agentstozDiagnosticLogs: { postMessage: async () => ({ appVersion: '1.0 (2990)', osVersion: 'iOS 26.1',
        log: '12:00:00.000 E com.intenet.agentstozbycs.screen:video-path mail me@example.com' }) } } },
    } as any;
    const bundle = await preparePortalDiagnosticBundle({ portalVersion: 'web v2990', context: '홈', win });
    expect(bundle.platform).toBe('ios');
    expect(bundle.sections.map(s => s.name)).toEqual(['기기·버전', '화면 오류(이번 실행)', '앱 로그(최근 30분)']);
    expect(bundle.content).toContain('[email]');
    expect(bundle.content).toContain('token=[redacted]');
    expect(bundle.content).not.toContain('me@example.com');
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const id = portalInstallationId(storage);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(portalInstallationId(storage)).toBe(id);
  });

  test('the iOS app offers the bridge only to the portal page, never to a LAN page', () => {
    const swift = readFileSync(join(ROOT, 'mobile/ios/App/LANWorkroomView.swift'), 'utf8');
    const gate = swift.indexOf('if origin.hasPrefix("https://") || bundled != nil {');
    const bridge = swift.indexOf('name: "agentstozDiagnosticLogs"');
    expect(gate).toBeGreaterThan(0);
    expect(bridge).toBeGreaterThan(gate);
    expect(swift.slice(gate, bridge)).not.toContain('\n        }\n');
    expect(swift).toContain('OSLogStore(scope: .currentProcessIdentifier)');
  });

  test('the portal build carries only a valid receiver', () => {
    const config = readFileSync(join(ROOT, 'vite.portal.config.ts'), 'utf8');
    expect(config).toContain('__AGENTSTOZ_VOC_ENDPOINT__: JSON.stringify(vocEndpoint)');
    expect(config).toContain('AGENTSTOZ_VOC_ENDPOINT');
  });
});


test('automatic and manual VOC can use the signed iOS receiver only on the official web workspace', () => {
  const receiver = 'https://developer-voc.supabase.co/functions/v1/submit-voc';
  const official = {
    location: new URL('/remote/', DEFAULT_REMOTE_CONTROLLER_ORIGIN),
    agentstozNativeDiagnosticLogs: true,
    agentstozNativeDeveloperVocEndpoint: receiver,
  };
  expect(resolvePortalVocLogEndpoint(undefined, false, official)).toBe(receiver + '-log');
  const configured = 'https://explicit-voc.supabase.co/functions/v1/submit-voc';
  expect(resolvePortalVocLogEndpoint(configured, false, official)).toBe(configured + '-log');
  expect(resolvePortalVocLogEndpoint(undefined, true, official)).toBeNull();
  expect(resolvePortalVocLogEndpoint(undefined, false, {...official, agentstozNativeDiagnosticLogs:false})).toBeNull();
  expect(resolvePortalVocLogEndpoint(undefined, false, {...official, location:new URL('https://personal.example/remote/')})).toBeNull();
  expect(resolvePortalVocLogEndpoint(undefined, false, {...official, agentstozNativeDeveloperVocEndpoint:receiver + '?token=unexpected'})).toBeNull();
});

test('a Tavily key is redacted from diagnostic text (외부 AI 서비스 스위치 R1)', () => {
  expect(redactDiagnosticText('x tvly-abcdefghij123 y')).toBe('x [redacted] y');
  expect(redactDiagnosticText('tvly-short')).toBe('tvly-short');
});

// Real iPhone 13, 2026-12-08 (N1): without a developer inbox 「동의하고 자동 보고 켜기」 and 「로그 모으기」 are disabled, but were drawn
// like live buttons (full-ink text, normal border, .55 only) beside a visibly dimmed 「동의하고 동작 보고 켜기」.
test('the phone log section draws its unavailable buttons as off, and says why', () => {
  const root = join(import.meta.dir, '..');
  const section = readFileSync(join(root, 'src/RemoteDeveloperLog.tsx'), 'utf8');
  // Both are the plain hub button (never .primary) and stay disabled without a receiver — the fix is how they look, not whether they work.
  expect(section).toMatch(/className="remote-voc-hub-process" data-testid="remote-automatic-error-consent"\s+aria-pressed=\{automatic\.enabled\} disabled=\{automaticBusy \|\| \(!automatic\.configured && !automatic\.enabled\)\}/);
  expect(section).toContain('className="remote-voc-hub-process" data-testid="remote-developer-log-prepare" disabled={!!busy || !endpoint}');
  expect(section).toContain('data-testid="remote-developer-log-unconfigured">이 빌드에는 개발자 수신함이 설정되어 있지 않습니다.');
  const css = readFileSync(join(root, 'src/remote-control-portal.css'), 'utf8');
  const rule = css.match(/\.remote-voc-hub-process:disabled:not\(\.primary\) \{([^}]*)\}/)?.[1] ?? '';
  // Dimmer than the shared fade, with muted text and a flat, faint outline — from tokens, never a literal colour.
  expect(Number(rule.match(/opacity:(\.\d+)/)?.[1])).toBeLessThanOrEqual(0.5);
  expect(rule).toContain('color:var(--ink-3)');
  expect(rule).toContain('border-color:var(--line)');
  expect(rule).toContain('background:transparent');
  expect(rule).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  // It comes after the rule that paints the live button, so it wins at equal weight too.
  expect(css.indexOf('.remote-voc-hub-process:disabled:not(.primary)')).toBeGreaterThan(css.indexOf('.remote-voc-hub-actions button, .remote-voc-hub-process {'));
});
