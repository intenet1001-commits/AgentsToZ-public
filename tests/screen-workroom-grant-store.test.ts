/**
 * C6: the Screen-registered Workroom grant store — one row per device (`screen:<fp>`), its times made fresh on every read so
 * src/remoteTerminalGrant.ts checks pass unchanged, CAS by revision, forbidden scopes refused, rows the oracle no longer lists
 * forgotten.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REMOTE_TERMINAL_GRANT_TTL_MS, remoteTerminalGrantValid, type RemoteTerminalGrant } from '../src/remoteTerminalGrant';
import { SCREEN_WORKROOM_GRANTS_FILE, ScreenWorkroomGrantStore, screenWorkroomControllerId } from '../src/screenWorkroomGrantStore';

const HOST = '6f1c2b8e-3a4d-8e5f-9a6b-7c8d9e0f1a2b';
const OTHER_HOST = '0a1b2c3d-4e5f-8a6b-9c7d-8e9f0a1b2c3d';
const PHONE = 'fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a';
const IPAD = 'e6f39369127579d20d5eacd45990055fcb9d88698929399eb01824fd178d2c97';
const now = Date.parse('2099-08-30T12:00:00.000Z');

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function store(clock = { now }) {
  const dir = mkdtempSync(join(tmpdir(), 'screen-grants-'));
  dirs.push(dir);
  return { dir, clock, grants: new ScreenWorkroomGrantStore(dir, { now: () => clock.now }) };
}

function grant(fp: string, extra: Partial<RemoteTerminalGrant> = {}): RemoteTerminalGrant {
  return {
    hostId: HOST, controllerId: screenWorkroomControllerId(fp), scope: { kind: 'targets', targetIds: ['target-1'] },
    workspaceScopes: ['tester.read'], grantedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(),
    revision: 1, revokedAt: null, ...extra,
  };
}

describe('ScreenWorkroomGrantStore', () => {
  test('controller ids are screen:<fp> only', () => {
    expect(screenWorkroomControllerId(PHONE)).toBe(`screen:${PHONE}`);
    expect(() => screenWorkroomControllerId('ABC')).toThrow();
    expect(() => screenWorkroomControllerId(PHONE.toUpperCase())).toThrow();
  });

  test('a stored row is materialized fresh on every read and passes the unchanged grant check', async () => {
    const { grants, clock } = store();
    expect(await grants.update(grant(PHONE), null)).toBe(true);
    const binding = { hostId: HOST, controllerId: `screen:${PHONE}`, expiresAt: new Date(now + 43_200_000).toISOString() };
    const first = await grants.find(HOST, `screen:${PHONE}`);
    expect(first?.grantedAt).toBe(new Date(now - 1_000).toISOString());
    expect(first?.expiresAt).toBe(new Date(now - 1_000 + REMOTE_TERMINAL_GRANT_TTL_MS).toISOString());
    expect(remoteTerminalGrantValid(first, binding, now)).toBe(true);
    clock.now = now + 40 * 24 * 3_600_000;
    const later = grants.current(HOST, `screen:${PHONE}`);
    // The row never ages out on its own: the session (12 h) and the oracle bound it, not a 30-day timestamp.
    expect(later?.grantedAt).toBe(new Date(clock.now - 1_000).toISOString());
    expect(later?.revision).toBe(1);
    expect(remoteTerminalGrantValid(later, { ...binding, expiresAt: new Date(clock.now + 60_000).toISOString() }, clock.now)).toBe(true);
  });

  test('the file holds no times and no other host', async () => {
    const { grants, dir } = store();
    await grants.update(grant(PHONE), null);
    const stored = JSON.parse(readFileSync(join(dir, SCREEN_WORKROOM_GRANTS_FILE), 'utf8'));
    expect(stored.schemaVersion).toBe(1);
    expect(Object.keys(stored.grants[0]).sort()).toEqual(['controllerId', 'hostId', 'revision', 'revokedAt', 'scope', 'workspaceScopes']);
    expect(await grants.find(OTHER_HOST, `screen:${PHONE}`)).toBeNull();
  });

  test('CAS by revision: a stale writer loses, a new row needs null, revision moves by one', async () => {
    const { grants } = store();
    expect(await grants.update(grant(PHONE), 0)).toBe(false);
    expect(await grants.update(grant(PHONE), null)).toBe(true);
    expect(await grants.update(grant(PHONE), null)).toBe(false);
    expect(await grants.update(grant(PHONE, { revision: 2, workspaceScopes: ['tester.read', 'tester.run'] }), 2)).toBe(false);
    await expect(grants.update(grant(PHONE, { revision: 3 }), 1)).rejects.toThrow();
    expect(await grants.update(grant(PHONE, { revision: 2, workspaceScopes: ['tester.read', 'tester.run'] }), 1)).toBe(true);
    expect(grants.current(HOST, `screen:${PHONE}`)?.workspaceScopes).toEqual(['tester.read', 'tester.run']);
  });

  test('forbidden scopes, other controllers and unknown keys are refused', async () => {
    const { grants } = store();
    await expect(grants.update(grant(PHONE, { workspaceScopes: ['files.read'] as never }), null)).rejects.toThrow();
    await expect(grants.update(grant(PHONE, { controllerId: `internet:${PHONE}` }), null)).rejects.toThrow();
    await expect(grants.update({ ...grant(PHONE), surprise: true } as never, null)).rejects.toThrow();
    expect(grants.current(HOST, `screen:${PHONE}`)).toBeNull();
  });

  test('a damaged or unknown-key file is not read as empty', async () => {
    const { grants, dir } = store();
    await grants.update(grant(PHONE), null);
    const path = join(dir, SCREEN_WORKROOM_GRANTS_FILE);
    const stored = JSON.parse(readFileSync(path, 'utf8'));
    stored.grants[0].grantedAt = new Date(now).toISOString();
    writeFileSync(path, JSON.stringify(stored), { mode: 0o600 });
    expect(() => grants.current(HOST, `screen:${PHONE}`)).toThrow();
    writeFileSync(path, '{', { mode: 0o600 });
    expect(() => grants.current(HOST, `screen:${PHONE}`)).toThrow();
  });

  test('a revoked row stays revoked and keeps its revision', async () => {
    const { grants } = store();
    await grants.update(grant(PHONE), null);
    expect(await grants.update(grant(PHONE, { revision: 2, revokedAt: new Date(now).toISOString() }), 1)).toBe(true);
    const row = grants.current(HOST, `screen:${PHONE}`);
    expect(row?.revokedAt).toBe(new Date(now).toISOString());
    expect(remoteTerminalGrantValid(row, { hostId: HOST, controllerId: `screen:${PHONE}`, expiresAt: new Date(now + 60_000).toISOString() }, now)).toBe(false);
  });

  test('retainOnly forgets rows for devices the oracle no longer lists and rows of another Screen identity', async () => {
    const { grants } = store();
    await grants.update(grant(PHONE), null);
    await grants.update(grant(IPAD), null);
    await grants.update(grant(PHONE, { hostId: OTHER_HOST }), null);
    expect(await grants.retainOnly(HOST, [PHONE])).toBe(2);
    expect(grants.list(HOST).map(row => row.deviceFp)).toEqual([PHONE]);
    expect(grants.current(OTHER_HOST, `screen:${PHONE}`)).toBeNull();
    expect(await grants.retainOnly(HOST, [PHONE])).toBe(0);
    expect(await grants.forget(HOST, PHONE)).toBe(true);
    expect(await grants.forget(HOST, PHONE)).toBe(false);
    expect(grants.list(HOST)).toEqual([]);
  });
});
