export const WORKROOM_SURFACE_CATALOG = 'urn:agentstoz:a2ui:workroom:1';
export const WORKROOM_SURFACE_READ = 'workroom.surfaces.v1';
export const WORKROOM_SURFACE_ACT = 'workroom.surface.act.v1';
export const WORKROOM_SURFACE_PATH = '/api/agentstoz-use/workroom-card';
export const WORKROOM_SURFACE_OWNER = 'workroom-surface';
export const WORKROOM_SURFACE_PREFIX = '[아젠투지 카드 답]';
export const WORKROOM_SURFACE_LIMITS = {
  body: 8192, card: 6000, read: 7600, action: 2000,
  values: 700, input: 600, line: 1200,
  components: 24, depth: 4, children: 8, buttons: 6,
} as const;

export type SurfaceSource = 'mac' | 'phone';
export type SurfaceContextValue = string | number | boolean | { '@path': string };
export type SurfaceComponent =
  | { id: string; component: 'Column' | 'Row'; children: string[] }
  | { id: string; component: 'Card'; child: string }
  | { id: string; component: 'Divider'; axis?: 'horizontal' | 'vertical' }
  | { id: string; component: 'Text'; text: string }
  | { id: string; component: 'TextField'; label: string; value: { '@path': string } }
  | { id: string; component: 'Button'; child: string; action: { event: {
      name: string; context?: Record<string, SurfaceContextValue>
    } } };

export interface SurfaceCard { surfaceId: string; components: SurfaceComponent[] }
export type SurfaceAction =
  | { op: 'press'; actionId: string; boot: string; instance: string; componentId: string; values?: Record<string, string> }
  | { op: 'dismiss'; actionId: string; boot: string; instance: string }
  | { op: 'mute'; actionId: string; on: boolean };
export type SurfaceReceiptState =
  | 'written' | 'rejected' | 'stale' | 'answered' | 'closed' | 'unknown' | 'in-flight' | 'not-found';
export interface SurfaceReceipt {
  boot: string;
  actionId: string;
  state: SurfaceReceiptState;
  by?: SurfaceSource;
  line?: string;
  reason?: string;
}

export const surfaceBytes = (text: string): number => new TextEncoder().encode(text).length;
export const surfaceId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value);
export const surfaceNonce = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{24,64}$/.test(value);
export const surfaceActionId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export const isSurfaceAnswerLine = (text: string): boolean =>
  text.normalize('NFKC').trimStart().startsWith(WORKROOM_SURFACE_PREFIX);

export function surfaceRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null ? value as Record<string, unknown> : null;
}

export function surfaceKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

const forbiddenSegments = new Set(['__proto__', 'prototype', 'constructor']);
export function surfaceInputPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/')) return false;
  const segments = value.slice(1).split('/');
  return segments.length <= 3 && segments.every(part => surfaceId(part) && !forbiddenSegments.has(part));
}

export function normalizeSurfaceAction(value: unknown): SurfaceAction | null {
  const r = surfaceRecord(value);
  if (!r || !surfaceActionId(r.actionId) || surfaceBytes(JSON.stringify(r)) > WORKROOM_SURFACE_LIMITS.action) return null;
  const { op, actionId, boot, instance, componentId } = r;
  if (op === 'mute') return surfaceKeys(r, ['op', 'actionId', 'on']) && typeof r.on === 'boolean'
    ? { op, actionId, on: r.on } : null;
  if (!surfaceNonce(boot) || !surfaceNonce(instance)) return null;
  if (op === 'dismiss') return surfaceKeys(r, ['op', 'actionId', 'boot', 'instance']) ? { op, actionId, boot, instance } : null;
  if (op !== 'press' || !surfaceId(componentId) ||
      !surfaceKeys(r, ['op', 'actionId', 'boot', 'instance', 'componentId', 'values'])) return null;
  const values = r.values === undefined ? {} : surfaceRecord(r.values);
  if (!values || surfaceBytes(JSON.stringify(values)) > WORKROOM_SURFACE_LIMITS.values) return null;
  const entries = Object.entries(values);
  if (entries.length > 1) return null;
  const [path, text] = entries[0] ?? [];
  if (entries.length && (!surfaceInputPath(path) || typeof text !== 'string')) return null;
  const clean = typeof path === 'string' && typeof text === 'string' ? { [path]: text } : {};
  return { op, actionId, boot, instance, componentId, values: clean };
}
