import { afterEach, expect, test } from 'bun:test';
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAppDataDir } from '../src/appDataDir';
import { CROSS_DEVICE_APPROVER_PATHS, crossDeviceApproverProof } from '../src/crossDeviceApproverRegistry';
import { parseSidecarSecrets, readSidecarInheritedSecrets, SIDECAR_SECRETS_FD_ENV } from '../src/sidecarInheritedSecrets';
import { startTestApiServer } from './startTestApiServer';

const REMOTE = 'b'.repeat(64);
const VIEWER = 'c'.repeat(64);
const DECOY = 'd'.repeat(64);
const OTHERS = { 'what-i-said': '1'.repeat(64), onboarding: '2'.repeat(64), 'agent-runtime': '3'.repeat(64), 'seat-owner': '4'.repeat(64) };
const NONE = { remoteControl: null, viewerWorkroom: null, whatISaid: null, onboarding: null, agentRuntime: null, seatOwner: null };
const ALL = `remote-control=${REMOTE}\nviewer-workroom=${VIEWER}\n${Object.entries(OTHERS).map(([name, value]) => `${name}=${value}\n`).join('')}`;
const roots: string[] = [];
const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    await child.exited.catch(() => undefined);
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function payloadFile(text: string): string {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-sidecar-secrets-'));
  roots.push(root);
  const path = join(root, 'payload');
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

test('the payload is exact name=hex lines', () => {
  expect(parseSidecarSecrets(`remote-control=${REMOTE}\nviewer-workroom=${VIEWER}\n`)).toEqual({ ...NONE, remoteControl: REMOTE, viewerWorkroom: VIEWER });
  expect(parseSidecarSecrets(`remote-control=${REMOTE}\n`)).toEqual({ ...NONE, remoteControl: REMOTE });
  expect(parseSidecarSecrets(ALL)).toEqual({ remoteControl: REMOTE, viewerWorkroom: VIEWER, whatISaid: OTHERS['what-i-said'],
    onboarding: OTHERS.onboarding, agentRuntime: OTHERS['agent-runtime'], seatOwner: OTHERS['seat-owner'] });
  for (const bad of [
    `remote-control=${REMOTE}\nremote-control=${REMOTE}\n`, `other=${REMOTE}\n`, `remote-control=${REMOTE.toUpperCase()}\n`,
    `remote-control=${REMOTE}x\n`, `remote-control= ${REMOTE}\n`, `remote-control=${REMOTE}\r\n`,
  ]) expect(parseSidecarSecrets(bad)).toBeNull();
});

test('reading the descriptor closes it, removes its number and writes nothing back to the environment', () => {
  const descriptor = openSync(payloadFile(`remote-control=${REMOTE}\nviewer-workroom=${VIEWER}\n`), 'r');
  const env: NodeJS.ProcessEnv = { [SIDECAR_SECRETS_FD_ENV]: String(descriptor) };
  expect(readSidecarInheritedSecrets(env)).toEqual({ ...NONE, supplied: true, remoteControl: REMOTE, viewerWorkroom: VIEWER });
  expect(env).toEqual({});
  expect(() => fstatSync(descriptor)).toThrow();
  expect(JSON.stringify(process.env)).not.toContain(REMOTE);

  // A supplied but unusable descriptor yields nothing, and the caller must not fall back to the environment.
  for (const raw of ['0', '2', 'x', '9999']) {
    expect(readSidecarInheritedSecrets({ [SIDECAR_SECRETS_FD_ENV]: raw })).toEqual({ ...NONE, supplied: true });
  }
  const malformed = openSync(payloadFile(`remote-control=${REMOTE}\nremote-control=${REMOTE}\n`), 'r');
  expect(readSidecarInheritedSecrets({ [SIDECAR_SECRETS_FD_ENV]: String(malformed) }).remoteControl).toBeNull();
  expect(readSidecarInheritedSecrets({})).toEqual({ ...NONE, supplied: false });
});

test('the app names exactly the secrets the sidecar reads and puts none of them in the environment outside Windows', () => {
  const rust = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  const spawn = rust.slice(rust.indexOf('fn spawn_bundled_api_sidecar('), rust.indexOf('drop(sidecar_secrets);'));
  const listed = [...spawn.matchAll(/\("([a-z-]+)", "(PORTMGR_[A-Z_]+)", \w+\.as_str\(\)\)/g)].map(match => match[1]!);
  expect([...listed, 'viewer-workroom'].sort()).toEqual(['remote-control', 'viewer-workroom', ...Object.keys(OTHERS)].sort());
  expect(spawn).not.toMatch(/\.env\("PORTMGR_[A-Z_]*(CAPABILITY|KEY)"/);
  expect(spawn).toMatch(/#\[cfg\(windows\)\]\n\s*for \(_, variable, value\) in secrets \{ command\.env\(variable, value\); \}/);
});

test('the bundled sidecar takes every secret from the descriptor, ignores the environment, and ps -E never shows it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentstoz-sidecar-secrets-api-'));
  roots.push(home);
  const env: Record<string, string | undefined> = {
    ...process.env, HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: join(home, '.config'),
    NODE_ENV: 'test', PORT: '9000', PORTMGR_ALLOWED_ORIGINS: '', PORTMGR_BUNDLED_SIDECAR: '1',
    PORTMGR_PARENT_PID: String(process.pid),
    // A stale variable must not compete with the descriptor.
    PORTMGR_REMOTE_CONTROL_CAPABILITY: DECOY, PORTMGR_AGENT_RUNTIME_CAPABILITY: DECOY, PORTMGR_WHAT_I_SAID_CAPABILITY: DECOY,
    PORTMGR_ONBOARDING_CAPABILITY: DECOY, PORTMGR_SEAT_OWNER_KEY: DECOY, [SIDECAR_SECRETS_FD_ENV]: '3', AGENTSTOZ_SKIP_HERMES_SYNC: '1',
  };
  env.APP_DATA_DIR = resolveAppDataDir(process.platform, env as NodeJS.ProcessEnv, home);
  mkdirSync(env.APP_DATA_DIR!, { recursive: true });
  writeFileSync(join(env.APP_DATA_DIR!, 'ports.json'), '[]');
  const path = payloadFile(ALL);
  const opened: number[] = [];
  try {
    const { baseUrl, child } = await startTestApiServer({
      cwd: join(import.meta.dir, '..'), env,
      inheritedDescriptors: () => { const descriptor = openSync(path, 'r'); opened.push(descriptor); return [descriptor]; },
    });
    children.push(child);
    const status = (capability: string) => fetch(`${baseUrl}/api/remote-control/status`, {
      method: 'POST', body: '{}',
      headers: { 'Content-Type': 'application/json', Origin: 'http://tauri.localhost', 'X-AgentsToZ-Remote-Control-Capability': capability },
    });
    expect((await status(REMOTE)).status).toBe(200);
    expect((await status(DECOY)).status).toBe(403);
    // Each of the others opens its own route, and the same-named environment decoy does not.
    const opens = async (path: string, kind: string, capability: string, body: unknown) => (await fetch(`${baseUrl}${path}`, {
      method: 'POST', body: JSON.stringify(body),
      // The setup routes answer only the native app, which sends no Origin.
      headers: { 'Content-Type': 'application/json', ...(kind === 'Onboarding' ? {} : { Origin: 'http://tauri.localhost' }), [`X-AgentsToZ-${kind}-Capability`]: capability },
    })).status;
    for (const [path, kind, secret, body] of [
      ['/api/agent-runtime/agent-instructions', 'Agent-Runtime', OTHERS['agent-runtime'], { operation: 'status' }],
      ['/api/onboarding/github', 'Onboarding', OTHERS.onboarding, { operation: 'status' }],
      ['/api/what-i-said/global-status', 'What-I-Said', OTHERS['what-i-said'], {}],
    ] as const) {
      expect([path, await opens(path, kind, secret, body), await opens(path, kind, DECOY, body)]).toEqual([path, 200, 403]);
    }
    // The owner key only signs: a proof made with the decoy is refused, the real one passes on to the next check.
    const proved = (key: string, nonce: string) => {
      const issuedAt = Date.now(), argsJson = JSON.stringify({ deviceId: '6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b',
        enrollmentId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', fingerprint: 'ab'.repeat(32), expectedRevision: 0 });
      return opens(CROSS_DEVICE_APPROVER_PATHS.add, 'Remote-Control', REMOTE,
        { argsJson, issuedAt, nonce, proof: crossDeviceApproverProof(Buffer.from(key, 'hex'), issuedAt, nonce, argsJson) });
    };
    expect(await proved(DECOY, '1'.repeat(32))).toBe(403);
    expect(await proved(OTHERS['seat-owner'], '2'.repeat(32))).toBe(409);

    if (process.platform === 'darwin') {
      const listing = Bun.spawnSync(['/bin/ps', '-E', '-ww', '-o', 'command=', '-p', String(child.pid)]);
      const text = listing.stdout.toString();
      expect(text).toContain(`${SIDECAR_SECRETS_FD_ENV}=3`);
      expect(text).not.toContain(REMOTE);
      for (const secret of [VIEWER, ...Object.values(OTHERS)]) expect(text).not.toContain(secret);
    }
  } finally {
    for (const descriptor of opened) try { closeSync(descriptor); } catch {}
  }
});
