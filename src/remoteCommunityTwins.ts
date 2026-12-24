import type {RemoteCommunityDevice} from './remoteCommunity';
import {communityDeviceLabel, communityDeviceNameKey} from './workroomDeviceLabel';

/**
 * Community devices that share a name, as the phone can know it (audit 2026-12-12, A-3).
 *
 * The Mac lists one row per device (src/communityDeviceRef.ts `communityDeviceRows`), so two rows whose names have the same
 * comparison key (src/deviceNameKey.ts) are two devices — 「아젠투지2호」 and 「아젠투지 2호」, or the very same words twice
 * after a reinstall. A name is not an identity: such rows are never joined. Every phone screen that lists them — 「연결한 Mac」,
 * the rooms, the Workroom 「기기」 tabs — warns with the same words and tells them apart with the same two facts, the only
 * ones the closed DTO carries: the OS the device reported and its list mark (the opaque ref's first four characters; the same
 * device keeps it across refreshes, and it names nothing by itself). Browser-safe, no reads.
 */
export interface RemoteCommunityTwins {
  /** Devices listed under this name key, the asked one included. */
  count: number;
  /** How many of them are written exactly alike — a screen keyed by the written name cannot show those apart. */
  identical: number;
  /** The names as written, without repeats, in list order. */
  names: string[];
}

/** The devices sharing `name`'s key, or null when the name is alone (or nobody wrote one). */
export function remoteCommunityTwins(devices: readonly RemoteCommunityDevice[], name: string): RemoteCommunityTwins | null {
  const key = communityDeviceNameKey(name);
  if (!key) return null;
  const label = communityDeviceLabel(name), names: string[] = [];
  let count = 0, identical = 0;
  for (const device of devices) {
    if (communityDeviceNameKey(device.name) !== key) continue;
    const written = communityDeviceLabel(device.name);
    count++;
    if (written === label) identical++;
    if (!names.includes(written)) names.push(written);
  }
  return count > 1 ? {count, identical, names} : null;
}

const PLATFORM: Record<NonNullable<RemoteCommunityDevice['platform']>, string> = {darwin: 'macOS', win32: 'Windows', linux: 'Linux'};
/** 「Windows · 구분 a1b2」 — what this list has to tell one device from another of the same name. */
export function remoteCommunityTell(device: Pick<RemoteCommunityDevice, 'ref' | 'platform'>): string {
  return `${device.platform ? PLATFORM[device.platform] : 'OS 확인 전'} · 구분 ${device.ref.slice(0, 4)}`;
}

/** The sentence a room or a tab row shows for a device that has a twin: how many, their names as written, and which one this is. */
export function remoteCommunityTwinNote(device: RemoteCommunityDevice, twins: RemoteCommunityTwins): string {
  const names = twins.names.length > 1 ? `(${twins.names.map(name => `「${name}」`).join(' · ')})` : '';
  return `이름이 같은 기기가 ${twins.count}대 있습니다${names}. 지금 이 기기는 「${communityDeviceLabel(device.name)}」 — ${remoteCommunityTell(device)}입니다. 보내기 전에 어느 기기인지 확인하세요.`;
}
