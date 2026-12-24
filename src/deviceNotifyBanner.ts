/**
 * This Mac's own banner for 「알림 · 이 기기」 (r8-wr-notify). Browser-safe: the request's event names and the answer's shape.
 * The Mac app's webview has no `Notification`, so the sidecar shows the banner (src/deviceNotifyBannerHost.ts). The page
 * sends only an event name and a short label; the wording is built on the host from `deviceNotice`.
 */
import {DEVICE_NOTIFY_HOST_EVENTS, type DeviceNotifyEvent} from './deviceNotify';

export type DeviceBannerEvent = DeviceNotifyEvent | 'test';
export const DEVICE_BANNER_EVENTS: readonly DeviceBannerEvent[] = ['needs-answer', 'turn-finished', 'browser-waiting', 'call-ended', 'test'];
export interface DeviceBannerStatus {available: boolean}
export interface DeviceBannerResult {shown: boolean; reason?: 'unavailable' | 'rate' | 'failed'}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** `{banner:{available}}` — anything else (an older sidecar's refusal is a throw) reads as no banner. */
export function normalizeDeviceBannerStatus(value: unknown): DeviceBannerStatus {
  const banner = plain(value) ? value.banner : null;
  return {available: plain(banner) && banner.available === true};
}
export function normalizeDeviceBannerResult(value: unknown): DeviceBannerResult {
  const banner = plain(value) ? value.banner : null;
  if (plain(banner) && banner.shown === true) return {shown: true};
  const reason = plain(banner) && (banner.reason === 'unavailable' || banner.reason === 'rate') ? banner.reason : 'failed';
  return {shown: false, reason};
}
/**
 * The Mac host's answer to `{operation:'device-notify', settings}` (src/deviceNotifyMacHost.ts): `{deviceNotify:{events}}`, the kinds it
 * tells itself. Anything else — an older sidecar's refusal is a throw, a foreign word — is none, and the page keeps telling them.
 */
export function normalizeDeviceNotifyHostAnswer(value: unknown): DeviceNotifyEvent[] {
  const answer = plain(value) ? value.deviceNotify : null;
  const events = plain(answer) ? answer.events : null;
  if (!Array.isArray(events) || events.some(event => !(DEVICE_NOTIFY_HOST_EVENTS as readonly unknown[]).includes(event))) return [];
  return DEVICE_NOTIFY_HOST_EVENTS.filter(event => events.includes(event));
}
