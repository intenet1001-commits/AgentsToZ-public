import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {portalDeviceLastPushRow, stampPortalDeviceLastPush} from '../src/portalDeviceLastPush';
import {DEVICE_SNAPSHOT_STALE_MS, deviceSnapshotStaleNote} from '../src/deviceDisplay';

// QA 2026-11-10 (M3): the phone's 프로젝트·폴더 tab showed 「아젠투지 1호 · 9월 12일 오후 11:11」 two months later.
// `portmgr_devices.last_push_at` was stamped only by the manual Push; the automatic upload (every edit, 3 s debounce)
// never touched it.

const ROOT = join(import.meta.dir, '..');
const NOW = new Date('2026-11-10T02:43:00Z');

function fakeSupabase(answer: () => Promise<unknown>) {
  const calls: Array<{table: string; row: unknown; options: unknown}> = [];
  return {
    calls,
    from(table: 'portmgr_devices') {
      return {upsert(row: unknown, options: unknown) { calls.push({table, row, options}); return answer(); }};
    },
  };
}

describe('portalDeviceLastPush', () => {
  test('the row carries the id and the time, and the name only when there is one', () => {
    expect(portalDeviceLastPushRow('dev-1', ' 아젠투지 1호 ', NOW)).toEqual({id: 'dev-1', last_push_at: '2026-11-10T02:43:00.000Z', name: '아젠투지 1호'});
    expect(portalDeviceLastPushRow('dev-1', null, NOW)).toEqual({id: 'dev-1', last_push_at: '2026-11-10T02:43:00.000Z'});
    expect(portalDeviceLastPushRow('dev-1', '   ', NOW)).toEqual({id: 'dev-1', last_push_at: '2026-11-10T02:43:00.000Z'});
    expect(portalDeviceLastPushRow(null, '이름', NOW)).toBeNull();
    expect(portalDeviceLastPushRow('  ', '이름', NOW)).toBeNull();
    expect(portalDeviceLastPushRow('dev-1', '이름', new Date('broken'))).toBeNull();
  });

  test('stamps portmgr_devices by id', async () => {
    const supabase = fakeSupabase(async () => ({error: null}));
    expect(await stampPortalDeviceLastPush(supabase, 'dev-1', '아젠투지 1호', NOW)).toBe(true);
    expect(supabase.calls).toEqual([{table: 'portmgr_devices', row: {id: 'dev-1', last_push_at: '2026-11-10T02:43:00.000Z', name: '아젠투지 1호'}, options: {onConflict: 'id'}}]);
  });

  test('a refused or failed stamp never rejects: the rows are already uploaded', async () => {
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      expect(await stampPortalDeviceLastPush(fakeSupabase(async () => ({error: {code: '42501'}})), 'dev-1', null, NOW)).toBe(false);
      expect(await stampPortalDeviceLastPush(fakeSupabase(async () => { throw new Error('offline'); }), 'dev-1', null, NOW)).toBe(false);
    } finally {
      console.warn = warn;
    }
    const none = fakeSupabase(async () => ({error: null}));
    expect(await stampPortalDeviceLastPush(none, null, '이름', NOW)).toBe(false);
    expect(none.calls).toEqual([]);
  });

  test('the automatic upload stamps it after the rows were written, and only then', () => {
    const app = readFileSync(join(ROOT, 'src/App.tsx'), 'utf8');
    const start = app.indexOf('// 자동 Push: 저장할 내용이 바뀐 뒤 3초 debounce.');
    const end = app.indexOf("setAutoPushStatus('포트 자동 업로드 완료 · '", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const autoPush = app.slice(start, end);
    expect(autoPush).toContain('const uploaded = await withPortalSafetyLease(effectiveCfg, async lease => {');
    expect(autoPush).toContain('if (visiblePorts.length === 0) return false;');
    expect(autoPush).toContain('if (ownedPorts.length === 0) return false;');
    const written = autoPush.indexOf('await persistCommittedPortFenceGenerations(');
    const done = autoPush.indexOf('return true;');
    const stamp = autoPush.indexOf('void stampPortalDeviceLastPush(');
    expect(written).toBeGreaterThan(0);
    expect(done).toBeGreaterThan(written);
    expect(stamp).toBeGreaterThan(done);
    expect(autoPush.slice(done, stamp)).toContain('if (uploaded) {');
    // The manual Push goes through the same helper; no hand-written devices upsert is left in the app.
    const manual = app.slice(app.indexOf('const handlePushToSupabase = async () => {'));
    expect(manual).toContain('void stampPortalDeviceLastPush(supabase, deviceId, deviceNameVal);');
    expect(app).not.toMatch(/from\('portmgr_devices'\)\.upsert\(/);
  });
});

describe('the phone marks an old desktop snapshot', () => {
  const now = NOW.getTime();
  test('fresh snapshots and unusable dates say nothing more', () => {
    expect(deviceSnapshotStaleNote('2026-11-10T01:00:00Z', now)).toBeNull();
    expect(deviceSnapshotStaleNote(new Date(now - DEVICE_SNAPSHOT_STALE_MS + 1).toISOString(), now)).toBeNull();
    expect(deviceSnapshotStaleNote(null, now)).toBeNull();
    expect(deviceSnapshotStaleNote('broken', now)).toBeNull();
  });
  test('past a day it says how old and where the current list is', () => {
    const note = deviceSnapshotStaleNote('2026-09-12T14:11:00Z', now)!;
    expect(note).toContain('58일 전에 올라온 현황입니다.');
    expect(note).toContain('지금 목록은 워크룸에서 그 기기에 연결해 확인하세요.');
    // The device can be a Windows PC: the note never assumes a Mac.
    expect(note).not.toContain('Mac');
    expect(deviceSnapshotStaleNote(new Date(now - DEVICE_SNAPSHOT_STALE_MS).toISOString(), now)).toContain('1일 전');
  });
  test('the 프로젝트·폴더 note shows it for a desktop under the device line', () => {
    const portal = readFileSync(join(ROOT, 'src/portal-main.tsx'), 'utf8');
    expect(portal).toContain("const selectedStaleNote = selectedDevice && selectedDevice.kind !== 'remote' ? deviceSnapshotStaleNote(selectedDevice.last_push_at) : null;");
    expect(portal).toContain('{selectedStaleNote&&<p className="workspace-inventory-stale" role="status" data-testid="workspace-inventory-stale">{selectedStaleNote}</p>}');
    const css = readFileSync(join(ROOT, 'src/remote-control-portal.css'), 'utf8');
    expect(css).toContain('.workspace-inventory-note .workspace-inventory-stale { color:var(--warn); font-weight:700; }');
  });
});
