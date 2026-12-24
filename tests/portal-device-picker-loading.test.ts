import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { portalDevicePickerLabel, portalInventoryDeviceLine, DEVICE_LIST_LOADING, rememberedDeviceNameFor } from '../src/portalDevicePickerText';
import { DEVICE_LONG_STALE_MS, isDeviceLongStale } from '../src/deviceDisplay';

const ROOT = join(import.meta.dir, '..');

// TestFlight 3921 HT-05: for ~1.6 s the tab said 「기기 선택」·「위에서 기기를 고르세요.」·「0개 프로젝트」 while the remembered
// device was already chosen and only the device list was still loading.
describe('프로젝트·폴더 while the device list loads', () => {
  test('the picker shows the remembered name, never an instruction', () => {
    expect(portalDevicePickerLabel({ selectedName: undefined, devicesLoaded: false, selectedDeviceId: 'dev-1', rememberedName: '아젠투지 1호' })).toBe('아젠투지 1호');
    expect(portalDevicePickerLabel({ selectedName: undefined, devicesLoaded: false, selectedDeviceId: 'dev-1', rememberedName: '' })).toBe(DEVICE_LIST_LOADING);
    expect(portalDevicePickerLabel({ selectedName: undefined, devicesLoaded: false, selectedDeviceId: '', rememberedName: '아젠투지 1호' })).toBe(DEVICE_LIST_LOADING);
  });
  test('after the list answers, the found device or the instruction', () => {
    expect(portalDevicePickerLabel({ selectedName: '아젠투지 2호', devicesLoaded: false, selectedDeviceId: 'dev-2', rememberedName: '아젠투지 1호' })).toBe('아젠투지 2호');
    expect(portalDevicePickerLabel({ selectedName: undefined, devicesLoaded: true, selectedDeviceId: 'gone', rememberedName: '아젠투지 1호' })).toBe('기기 선택');
  });
  test('the inventory line is one neutral loading line, not 「위에서 기기를 고르세요.」', () => {
    expect(portalInventoryDeviceLine({ selected: undefined, devicesLoaded: false, selectedDeviceId: 'dev-1', rememberedName: '아젠투지 1호', lastPushText: '' }))
      .toBe('아젠투지 1호 · 기기 목록을 불러오는 중…');
    expect(portalInventoryDeviceLine({ selected: undefined, devicesLoaded: false, selectedDeviceId: '', rememberedName: '', lastPushText: '' })).toBe(DEVICE_LIST_LOADING);
    expect(portalInventoryDeviceLine({ selected: undefined, devicesLoaded: true, selectedDeviceId: '', rememberedName: '', lastPushText: '' })).toBe('위에서 기기를 고르세요.');
    expect(portalInventoryDeviceLine({ selected: { name: '아젠투지 1호' }, devicesLoaded: true, selectedDeviceId: 'dev-1', rememberedName: '', lastPushText: '12월 7일 오전 8:11' }))
      .toBe('아젠투지 1호 · 12월 7일 오전 8:11');
  });
  // 「고정 기기」 mode opens the default device, but the stored name belongs to the last-viewed one: the loading state named a
  // device other than the one being opened (HT-05 review).
  test('the remembered name is used only for the device it was stored with', () => {
    expect(rememberedDeviceNameFor({ selectedDeviceId: 'dev-1', storedId: 'dev-1', storedName: '테스트 Mac' })).toBe('테스트 Mac');
    const fixed = rememberedDeviceNameFor({ selectedDeviceId: 'dev-2', storedId: 'dev-1', storedName: '테스트 Mac' });
    expect(fixed).toBe('');
    expect(portalDevicePickerLabel({ selectedName: undefined, devicesLoaded: false, selectedDeviceId: 'dev-2', rememberedName: fixed })).toBe(DEVICE_LIST_LOADING);
    expect(portalInventoryDeviceLine({ selected: undefined, devicesLoaded: false, selectedDeviceId: 'dev-2', rememberedName: fixed, lastPushText: '' })).toBe(DEVICE_LIST_LOADING);
    expect(rememberedDeviceNameFor({ selectedDeviceId: '', storedId: '', storedName: '테스트 Mac' })).toBe('');
  });
  test('the portal matches the stored name to its id, and never stores another device\'s name under the last-viewed id', () => {
    const portal = readFileSync(join(ROOT, 'src/portal-main.tsx'), 'utf8');
    expect(portal).toContain('const rememberedDeviceName = rememberedDeviceNameFor({ selectedDeviceId, storedId: rememberedDevice.id, storedName: rememberedDevice.name });');
    expect(portal).toContain('if (resolved && resolved.id === localStorage.getItem(SELECTED_DEVICE_KEY)) localStorage.setItem(SELECTED_DEVICE_NAME_KEY, resolved.name);');
  });
  test('the project count waits for the first answer', () => {
    const portal = readFileSync(join(ROOT, 'src/portal-main.tsx'), 'utf8');
    expect(portal).toContain("{loading && ports.length === 0 ? '' : `${ports.length}개 프로젝트`}");
    expect(portal).not.toContain("'위에서 기기를 고르세요.'");
  });
});

// HT-08: a device that has not uploaded for a long time is marked in the picker (no new DTO key: derived from last_push_at).
describe('long-stale devices', () => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  test('past 30 days only', () => {
    expect(isDeviceLongStale(new Date(now - DEVICE_LONG_STALE_MS + 1).toISOString(), now)).toBe(false);
    expect(isDeviceLongStale(new Date(now - DEVICE_LONG_STALE_MS).toISOString(), now)).toBe(true);
    expect(isDeviceLongStale('2026-08-08T01:13:00Z', now)).toBe(true);
    expect(isDeviceLongStale(null, now)).toBe(false);
    expect(isDeviceLongStale('broken', now)).toBe(false);
  });
});

// HT-08 / HT-11 source pins.
describe('device picker source', () => {
  const portal = readFileSync(join(ROOT, 'src/portal-main.tsx'), 'utf8');
  test('group headers keep their case and any outside tap closes the picker', () => {
    expect(portal).not.toMatch(/font-semibold uppercase tracking-wide text-zinc-500/);
    expect(portal).toContain("document.addEventListener('pointerdown', closeOnOutside, true)");
  });
  test('the long-stale tag reads as a plain tag', () => {
    expect(portal).toContain('data-testid="portal-device-long-stale"> · 오래된 현황</span>');
    expect(portal).not.toContain('오래전 현황');
  });
  test('the inventory note names the tab it opens', () => {
    expect(portal).toContain('워크룸으로 이동</button>');
    expect(portal).not.toContain('원격 작업으로 이동');
  });
});
