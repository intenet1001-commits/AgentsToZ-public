export function formatDeviceLastPushAt(value: string | null | undefined, locale = 'ko-KR'): string {
  const timestamp = Date.parse(value ?? '');
  if (!Number.isFinite(timestamp)) return '최근 Push 기록 없음';
  return new Date(timestamp).toLocaleDateString(locale, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** How old a desktop's project snapshot may be before the phone says so plainly. */
export const DEVICE_SNAPSHOT_STALE_MS = 24 * 60 * 60 * 1000;

/**
 * The phone's 프로젝트·폴더 tab lists what a desktop last uploaded, dated by `last_push_at`. A snapshot two months old
 * read like the current list while the same Mac was connected live (QA 2026-11-10, M3). Past a day it now says how old
 * it is and where the current list is. Null while fresh, or when there is no usable date (the formatter already says so).
 */
export function deviceSnapshotStaleNote(value: string | null | undefined, now: number = Date.now()): string | null {
  const timestamp = Date.parse(value ?? '');
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return null;
  const age = now - timestamp;
  if (age < DEVICE_SNAPSHOT_STALE_MS) return null;
  const days = Math.floor(age / DEVICE_SNAPSHOT_STALE_MS);
  // A desktop here can be a Windows PC (2호), not only a Mac.
  return `${days}일 전에 올라온 현황입니다. 그 뒤의 변경은 빠져 있을 수 있으니, 지금 목록은 워크룸에서 그 기기에 연결해 확인하세요.`;
}

/** A desktop that has not uploaded for this long is marked in the device picker (TestFlight 3921 HT-08: two entries whose
 * names differ by a space, one months old, looked the same). Derived from `last_push_at` alone — no new field. */
export const DEVICE_LONG_STALE_MS = 30 * DEVICE_SNAPSHOT_STALE_MS;

export function isDeviceLongStale(value: string | null | undefined, now: number = Date.now()): boolean {
  const timestamp = Date.parse(value ?? '');
  return Number.isFinite(timestamp) && Number.isFinite(now) && now - timestamp >= DEVICE_LONG_STALE_MS;
}
