/**
 * `portmgr_devices.last_push_at` is the time the phone's 프로젝트·폴더 tab shows beside a desktop's project snapshot
 * (portal-main.tsx). Only the manual Push stamped it; the automatic upload that has carried every project change since
 * 2026-09-08 (App.tsx, 3 s after an edit) never did. So a Mac that kept uploading kept the date of its last manual Push —
 * the likely reason for 「아젠투지 1호 · 9월 12일 오후 11:11」 on 2026-11-10 (QA M3; the database was not checked). Both uploads
 * now stamp it through this one helper, only after the port rows were written.
 *
 * Best effort and never blocking: the rows are already uploaded, so a refused or failed stamp is logged, not reported as
 * an upload failure. The name is sent only when there is one, so a configuration without a device name never clears the
 * name another upload registered.
 */
type DeviceRowWriter = {
  from(table: 'portmgr_devices'): {
    upsert(row: PortalDeviceLastPushRow, options: {onConflict: 'id'}): PromiseLike<{error?: unknown} | unknown>;
  };
};

export interface PortalDeviceLastPushRow {
  id: string;
  last_push_at: string;
  name?: string;
}

export function portalDeviceLastPushRow(
  deviceId: string | null | undefined,
  deviceName: string | null | undefined,
  now: Date = new Date(),
): PortalDeviceLastPushRow | null {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!id || !Number.isFinite(now.getTime())) return null;
  const name = typeof deviceName === 'string' ? deviceName.trim() : '';
  return {id, last_push_at: now.toISOString(), ...(name ? {name} : {})};
}

/** Resolves once the stamp settled; never rejects. Returns whether it was written. */
export async function stampPortalDeviceLastPush(
  supabase: DeviceRowWriter,
  deviceId: string | null | undefined,
  deviceName: string | null | undefined,
  now: Date = new Date(),
): Promise<boolean> {
  const row = portalDeviceLastPushRow(deviceId, deviceName, now);
  if (!row) return false;
  try {
    const result = await supabase.from('portmgr_devices').upsert(row, {onConflict: 'id'});
    const error = result && typeof result === 'object' && 'error' in result ? (result as {error?: unknown}).error : null;
    if (error) {
      console.warn('[portal] device last push stamp refused:', error);
      return false;
    }
    return true;
  } catch (error) {
    console.warn('[portal] device last push stamp failed:', error);
    return false;
  }
}
