import {phoneDateTime} from './phoneTime';
import {isCommunityDeviceRef, REMOTE_COMMUNITY_DEVICE_LIMIT, type RemoteCommunityDevice} from './remoteCommunity';
import {communityDevicePlatform} from './communityDevicePlatform';

/**
 * The last community device list each paired Mac gave this phone, so 원격 작업 can draw the device tabs at once
 * (iPhone QA 2026-11-10: the tabs appeared only after a median 16.8 s on a cold start — the first `community.status`
 * read is a background request and waits behind the project catalog on the one relay channel).
 *
 * A per-viewer convenience in this browser's storage, nothing more: the screen marks the list as the last one received
 * until a live read replaces it, and says nothing about whether those devices are up. A device that left the
 * community since then is refused by the Mac when chosen (the ref is re-resolved against the live list there).
 * Storage that is refused, full or cleared reads as no list.
 */
export const REMOTE_COMMUNITY_DEVICE_CACHE_PREFIX = 'agentstoz-remote-community-devices:';
/** Older than this, the list is not shown at all: a week-old roster is a guess, not the last answer. */
export const REMOTE_COMMUNITY_DEVICE_CACHE_TTL_MS = 7 * 24 * 60 * 60_000;

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'>;
export interface CachedRemoteCommunityDevices { devices: RemoteCommunityDevice[]; savedAt: number }

const keyOf = (hostId: string) => /^[A-Za-z0-9_-]{1,80}$/.test(hostId) ? REMOTE_COMMUNITY_DEVICE_CACHE_PREFIX + hostId : null;

export function readRemoteCommunityDeviceCache(storage: ReadStorage | null | undefined, hostId: string, now: number): CachedRemoteCommunityDevices | null {
  const key = keyOf(hostId);
  if (!storage || !key) return null;
  let raw: string | null;
  try { raw = storage.getItem(key); } catch { return null; }
  if (!raw || raw.length > 8_192) return null;
  try {
    const value = JSON.parse(raw) as {savedAt?: unknown; devices?: unknown};
    const savedAt = Number(value?.savedAt);
    if (!Number.isSafeInteger(savedAt) || savedAt > now + 60_000 || now - savedAt > REMOTE_COMMUNITY_DEVICE_CACHE_TTL_MS) return null;
    if (!Array.isArray(value.devices)) return null;
    const devices: RemoteCommunityDevice[] = [];
    for (const row of value.devices) {
      const item = row as Record<string, unknown> | null;
      const name = typeof item?.name === 'string' ? item.name.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
      if (!item || !isCommunityDeviceRef(item.ref) || !name) continue;
      if (devices.some(device => device.ref === item.ref)) continue;
      const platform=communityDevicePlatform(item.platform);
      devices.push({ref: item.ref, name, kind: item.kind === 'project' ? 'project' : 'ops',...(platform?{platform}:{})});
      if (devices.length >= REMOTE_COMMUNITY_DEVICE_LIMIT) break;
    }
    return {devices, savedAt};
  } catch { return null; }
}

/** Keeps what a live read just returned (an empty list too — 「nobody」 is an answer). */
export function writeRemoteCommunityDeviceCache(storage: WriteStorage | null | undefined, hostId: string, devices: readonly RemoteCommunityDevice[], now: number): void {
  const key = keyOf(hostId);
  if (!storage || !key) return;
  const kept = devices.filter(device => isCommunityDeviceRef(device.ref)).slice(0, REMOTE_COMMUNITY_DEVICE_LIMIT)
    .map(device => {
      const platform=communityDevicePlatform(device.platform);
      return {ref: device.ref, name: device.name, kind: device.kind,...(platform?{platform}:{})};
    });
  try { storage.setItem(key, JSON.stringify({savedAt: now, devices: kept})); } catch { /* private browsing: nothing kept */ }
}

/** A Mac this phone no longer connects to keeps no list here. */
export function forgetRemoteCommunityDeviceCache(storage: WriteStorage | null | undefined, hostId: string): void {
  const key = keyOf(hostId);
  if (!storage || !key) return;
  try { storage.removeItem(key); } catch { /* nothing to do */ }
}

/** The line under cached tabs: it says where the list came from and when, never whether a device is up. */
export function remoteCommunityCachedNote(savedAt: number, now: number): string {
  const when = phoneDateTime(savedAt, now);
  return `지난번에 받은 기기 목록입니다${when ? ` (${when})` : ''} · 연결한 Mac이 새 목록을 보내면 바뀝니다.`;
}
