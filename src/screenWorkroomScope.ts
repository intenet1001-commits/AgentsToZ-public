import { deviceNotifyLabel } from './deviceNotify';
import { MOBILE_WORKSPACE_SCOPES, type MobileWorkspaceScope } from './mobileWorkspaceProtocol';
import { prefillFromPreset, type InternetApprovalPreset } from './internetApprovalPreset';
import { ALL_WORKROOM_TARGETS, type WorkroomScopeOption } from './workroomApprovalScope';

/**
 * 화면 등록으로 여는 워크룸 — the Mac dialog's half (C7, docs/claude/screen-workroom.md). Browser-safe and pure: the four
 * Mac-local management routes, the args the 「화면 등록으로 연결된 기기」 section sends for a device's scope (and that Touch ID
 * signs when they widen it, owner decision 12), what counts as widening, the default taken from the SAS approval screen
 * (owner decision 3), the strict reader of the status route and the words of the Mac notice when a session opens.
 *
 * A Screen-registered device's scope here is a project list and the general features only. The per-project consents (files,
 * schedules, external sessions, remote OPS voice) and the history scopes are not offered: they keep their own forms and stay
 * off for these devices in v1.
 */
export const SCREEN_WORKROOM_PATHS = {
  status: '/api/remote-control/screen-workroom/status',
  disconnect: '/api/remote-control/screen-workroom/disconnect',
  scope: '/api/remote-control/screen-workroom/scope',
  /** The app mirrors the SAS approval screen's default (a browser preference) here; a new device's first scope (decision 3). */
  defaultScope: '/api/remote-control/screen-workroom/default-scope',
} as const;
export type ScreenWorkroomPath = typeof SCREEN_WORKROOM_PATHS[keyof typeof SCREEN_WORKROOM_PATHS];

export const SCREEN_WORKROOM_SECTION_TITLE = '화면 등록으로 연결된 기기';
const PER_PROJECT_CONSENTS = new Set<MobileWorkspaceScope>(['files.read', 'automation.manage', 'external-sessions.read', 'voice.remote-ops']);
export const SCREEN_WORKROOM_SCOPE_FEATURES: readonly MobileWorkspaceScope[] = MOBILE_WORKSPACE_SCOPES.filter(scope => !PER_PROJECT_CONSENTS.has(scope));
const FEATURES = new Set<string>(SCREEN_WORKROOM_SCOPE_FEATURES);

/** The args travel as a JSON string inside a management request capped at 4 KiB, next to the proof fields; escaping can
 *  nearly double a quote-heavy string, so the args themselves stay at 3,000 bytes. */
export const SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES = 3_000;
const utf8Length = (text: string) => new TextEncoder().encode(text).length;
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARG_KEYS = ['sessionId', 'expectedRevision', 'enabled', 'targetIds', 'workspaceScopes'] as const;
const identifier = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;

/** What the dialog sends for one live session's device. `enabled:false` turns the device's scope off (narrowing). */
export interface ScreenWorkroomScopeArgs {
  sessionId: string;
  /** The stored grant revision the person saw (null: none stored). */
  expectedRevision: number | null;
  enabled: boolean;
  targetIds: string[];
  workspaceScopes: MobileWorkspaceScope[];
}

/** The exact bytes (key order fixed) the Touch ID command signs and the sidecar parses. */
export function serializeScreenWorkroomScopeArgs(args: ScreenWorkroomScopeArgs): string {
  return JSON.stringify({ sessionId: args.sessionId, expectedRevision: args.expectedRevision, enabled: args.enabled, targetIds: args.targetIds, workspaceScopes: args.workspaceScopes });
}

const refuse = (): never => { throw new Error('화면 등록 기기의 워크룸 범위 요청 형식이 올바르지 않습니다.'); };

/** Strict: exactly the five keys, a UUID session, a positive revision or null, and a consistent on/off shape. */
export function parseScreenWorkroomScopeArgs(text: string): ScreenWorkroomScopeArgs {
  if (typeof text !== 'string' || utf8Length(text) > SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES) refuse();
  let value: unknown;
  try { value = JSON.parse(text); } catch { return refuse(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse();
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== ARG_KEYS.length || !ARG_KEYS.every(key => Object.hasOwn(record, key))) refuse();
  const { sessionId, expectedRevision, enabled, targetIds, workspaceScopes } = record;
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) refuse();
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 1)) refuse();
  if (typeof enabled !== 'boolean' || !Array.isArray(targetIds) || !Array.isArray(workspaceScopes)) refuse();
  const targets = targetIds as unknown[], features = workspaceScopes as unknown[];
  if (!targets.every(identifier) || new Set(targets).size !== targets.length) refuse();
  if (!features.every(feature => typeof feature === 'string' && FEATURES.has(feature)) || new Set(features).size !== features.length) refuse();
  if (enabled ? targets.length < 1 || targets.length > 256 : targets.length !== 0 || features.length !== 0) refuse();
  return {
    sessionId: sessionId as string, expectedRevision: expectedRevision as number | null, enabled: enabled as boolean,
    targetIds: [...targets as string[]], workspaceScopes: [...features as MobileWorkspaceScope[]],
  };
}

/** The scope a device holds now, as the status route reports it (null: none, or turned off). */
export interface ScreenWorkroomScopeView {
  targetIds: readonly string[];
  workspaceScopes: readonly MobileWorkspaceScope[];
}

/** Widening needs the owner's Touch ID. From nothing, any scope widens; a subset of projects and features does not. */
export function screenWorkroomScopeWidens(current: ScreenWorkroomScopeView | null, next: ScreenWorkroomScopeArgs): boolean {
  if (!next.enabled) return false;
  if (!current) return true;
  return next.targetIds.some(id => !current.targetIds.includes(id))
    || next.workspaceScopes.some(feature => !current.workspaceScopes.includes(feature));
}

/**
 * The default a Screen-registered device starts with (owner decisions 2 and 3): the SAS approval screen's own default — the
 * workroom approval last made on this Mac (src/internetApprovalPreset.ts) — as a project or 「전체」 and the general features.
 * A folder (`root:`) is never offered to these devices, so a remembered folder gives no default. The Mac app mirrors this to
 * the sidecar (`SCREEN_WORKROOM_PATHS.defaultScope`), which writes it as a device's grant row the first time that device
 * authorizes a session and has no row at all (src/screenWorkroomDefaultScope.ts).
 */
export interface ScreenWorkroomDefaultScope {
  /** `ALL_WORKROOM_TARGETS` or `target:<runtime target id>`. */
  scope: string;
  workspaceScopes: MobileWorkspaceScope[];
}

const defaultScopeValue = (scope: unknown): scope is string => typeof scope === 'string' && scope.length <= 512
  && (scope === ALL_WORKROOM_TARGETS || scope.startsWith('target:') && identifier(scope.slice(7)));

export function screenWorkroomDefaultFromPreset(preset: InternetApprovalPreset | null): ScreenWorkroomDefaultScope | null {
  if (!preset?.workroom || !defaultScopeValue(preset.scope)) return null;
  return { scope: preset.scope, workspaceScopes: [...new Set(preset.workspaceScopes.filter(feature => FEATURES.has(feature)))] };
}

/** The sync body, strictly: exactly `{scope, workspaceScopes}`. An empty scope (with no features) clears the default. */
export function parseScreenWorkroomDefaultScopeBody(value: unknown): ScreenWorkroomDefaultScope | null {
  if (!exactKeys(value, ['scope', 'workspaceScopes'])) return refuse();
  const { scope, workspaceScopes } = value;
  if (!Array.isArray(workspaceScopes) || workspaceScopes.length > FEATURES.size
    || !workspaceScopes.every(feature => typeof feature === 'string' && FEATURES.has(feature))
    || new Set(workspaceScopes).size !== workspaceScopes.length) return refuse();
  if (scope === '') return workspaceScopes.length ? refuse() : null;
  if (!defaultScopeValue(scope)) return refuse();
  return { scope, workspaceScopes: [...workspaceScopes as MobileWorkspaceScope[]] };
}

/** The default's projects now: every registered one for 「전체」 (1 to 256, else none), or the one project while registered. */
export function screenWorkroomDefaultTargetIds(def: ScreenWorkroomDefaultScope, registeredTargetIds: readonly string[]): string[] {
  const registered = [...new Set(registeredTargetIds.filter(identifier))];
  if (def.scope === ALL_WORKROOM_TARGETS) return registered.length <= 256 ? registered : [];
  const id = def.scope.slice(7);
  return registered.includes(id) ? [id] : [];
}

/**
 * What a save is measured against for widening: the device's stored row (its scope, or null when the owner turned it off),
 * or — only when the device has no row at all — the default it would have been given.
 */
export function screenWorkroomWideningBaseline(row: { revision: number; live: ScreenWorkroomScopeView | null } | null, def: ScreenWorkroomScopeView | null): ScreenWorkroomScopeView | null {
  return row ? row.live : def;
}

/** The dialog's editor state: one option of the SAS card's project list (a project or every listed one) and features. */
export interface ScreenWorkroomScopeDraft {
  scope: string;
  workspaceScopes: MobileWorkspaceScope[];
}

/** Args from the editor. `draft` null turns the scope off. Folders (`root:`) are not offered to these devices. */
export function screenWorkroomScopeArgs(sessionId: string, expectedRevision: number | null, draft: ScreenWorkroomScopeDraft | null, options: readonly WorkroomScopeOption[]): ScreenWorkroomScopeArgs {
  if (!draft) return { sessionId, expectedRevision, enabled: false, targetIds: [], workspaceScopes: [] };
  const offered = options.some(option => option.value === draft.scope);
  let targetIds: string[] = [];
  if (offered && draft.scope === ALL_WORKROOM_TARGETS) targetIds = [...new Set(options.filter(o => o.value.startsWith('target:')).map(o => o.value.slice(7)))];
  else if (offered && draft.scope.startsWith('target:')) targetIds = [draft.scope.slice(7)];
  if (!targetIds.length) throw new Error('먼저 이 기기에 허용할 프로젝트를 선택하세요.');
  const args = { sessionId, expectedRevision, enabled: true, targetIds, workspaceScopes: draft.workspaceScopes.filter(feature => FEATURES.has(feature)) };
  if (targetIds.length > 256 || utf8Length(serializeScreenWorkroomScopeArgs(args)) > SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES) {
    throw new Error('등록 프로젝트가 많아 한 번에 허용할 수 없습니다. 프로젝트를 하나 고르세요.');
  }
  return args;
}

/**
 * Where the editor starts. A device with a scope starts from it; one without starts from the SAS approval screen's default
 * — the approval the person last made (src/internetApprovalPreset.ts), else nothing ticked. A remembered project no longer
 * listed is left blank, never substituted.
 */
export function screenWorkroomDraftFor(current: (ScreenWorkroomScopeView & { revision: number }) | null, preset: InternetApprovalPreset | null, options: readonly WorkroomScopeOption[]): ScreenWorkroomScopeDraft {
  if (current) {
    const listed = [...new Set(options.filter(o => o.value.startsWith('target:')).map(o => o.value.slice(7)))];
    const all = options.some(o => o.value === ALL_WORKROOM_TARGETS) && listed.length > 1 && listed.length === current.targetIds.length
      && listed.every(id => current.targetIds.includes(id));
    const scope = all ? ALL_WORKROOM_TARGETS
      : current.targetIds.length === 1 && options.some(o => o.value === 'target:' + current.targetIds[0]) ? 'target:' + current.targetIds[0] : '';
    return { scope, workspaceScopes: current.workspaceScopes.filter(feature => FEATURES.has(feature)) };
  }
  const prefill = prefillFromPreset(preset, options, false);
  if (!prefill?.workroom) return { scope: '', workspaceScopes: [] };
  const scope = prefill.scope.startsWith('root:') ? '' : prefill.scope;
  return { scope, workspaceScopes: prefill.workspaceScopes.filter(feature => FEATURES.has(feature)) };
}

export type ScreenWorkroomGateView = 'open' | 'read-only' | 'paused';
export interface ScreenWorkroomSessionRow {
  sessionId: string;
  name: string;
  startedAt: string;
  gate: ScreenWorkroomGateView;
  grantRevision: number | null;
  scope: (ScreenWorkroomScopeView & { revision: number }) | null;
}
export interface ScreenWorkroomStatus {
  supported: boolean;
  running: boolean;
  sessions: ScreenWorkroomSessionRow[];
}

const exactKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const statusRefused = (): never => { throw new Error('화면 등록 워크룸 상태 응답이 올바르지 않습니다.'); };

/** The status route's answer, exactly. Anything else is refused rather than drawn. */
export function normalizeScreenWorkroomStatus(payload: unknown): ScreenWorkroomStatus {
  if (!exactKeys(payload, ['success', 'screenWorkroom']) || payload.success !== true) return statusRefused();
  const body = payload.screenWorkroom;
  if (!exactKeys(body, ['supported', 'running', 'sessions']) || typeof body.supported !== 'boolean' || typeof body.running !== 'boolean'
    || !Array.isArray(body.sessions) || body.sessions.length > 64) return statusRefused();
  const sessions = (body.sessions as unknown[]).map(row => {
    if (!exactKeys(row, ['sessionId', 'name', 'startedAt', 'gate', 'grantRevision', 'scope'])) return statusRefused();
    if (typeof row.sessionId !== 'string' || !SESSION_ID_RE.test(row.sessionId) || typeof row.name !== 'string' || row.name.length > 256
      || typeof row.startedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(row.startedAt) || !Number.isFinite(Date.parse(row.startedAt))
      || !['open', 'read-only', 'paused'].includes(row.gate as string)
      || row.grantRevision !== null && (!Number.isSafeInteger(row.grantRevision) || (row.grantRevision as number) < 1)) return statusRefused();
    let scope: ScreenWorkroomSessionRow['scope'] = null;
    if (row.scope !== null) {
      const value = row.scope;
      if (!exactKeys(value, ['targetIds', 'workspaceScopes', 'revision']) || !Array.isArray(value.targetIds) || !value.targetIds.every(identifier)
        || !Array.isArray(value.workspaceScopes) || !value.workspaceScopes.every(feature => typeof feature === 'string' && (MOBILE_WORKSPACE_SCOPES as readonly string[]).includes(feature))
        || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1) return statusRefused();
      scope = { targetIds: [...value.targetIds as string[]], workspaceScopes: [...value.workspaceScopes as MobileWorkspaceScope[]], revision: value.revision as number };
    }
    return {
      sessionId: row.sessionId, name: row.name, startedAt: row.startedAt, gate: row.gate as ScreenWorkroomGateView,
      grantRevision: row.grantRevision as number | null, scope,
    };
  });
  return { supported: body.supported, running: body.running, sessions };
}

/** 이/가 after a device name: by the last Hangul syllable's final consonant, or a final digit as read in Korean. */
function subjectParticle(name: string): '이' | '가' {
  const last = name.at(-1) ?? '';
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 === 0 ? '가' : '이';
  if (/[0-9]/.test(last)) return '013678'.includes(last) ? '이' : '가';
  return '가';
}

export const SCREEN_WORKROOM_UNNAMED = '등록된 기기';
/**
 * What the Mac banner reports (design §4.4 「보이기」): a session opened (a claim); the same session continued after the phone
 * re-authenticated (`rebind`); or continued with its resume token from another network than its last connection.
 */
export type ScreenWorkroomNoticeKind = 'opened' | 'rebind' | 'resume-elsewhere';
const NOTICE_TITLE = 'AgentsToZ 워크룸';
const NOTICE_WHERE = '「QR 원격제어 · 이 Mac」에서 끊을 수 있습니다.';
const NOTICE_WHAT: Record<ScreenWorkroomNoticeKind, string> = {
  opened: '화면 제어 등록으로 워크룸에 연결했습니다.',
  rebind: '다시 인증해 워크룸 연결을 이어 열었습니다.',
  'resume-elsewhere': '다른 네트워크에서 워크룸 연결을 이어 열었습니다.',
};
/** The Mac banner for a Screen-registered session. */
export function screenWorkroomOpenedNotice(name: string, kind: ScreenWorkroomNoticeKind = 'opened'): { title: string; body: string } {
  const label = deviceNotifyLabel(name) || SCREEN_WORKROOM_UNNAMED;
  return { title: NOTICE_TITLE, body: `${label}${subjectParticle(label)} ${NOTICE_WHAT[kind]} ${NOTICE_WHERE}` };
}

/** One banner for the notices the per-minute budget held back, so none is lost silently. */
export function screenWorkroomHeldNotice(count: number): { title: string; body: string } {
  return { title: NOTICE_TITLE, body: `워크룸 연결 알림이 많아 ${count}건을 모아 알립니다. 「QR 원격제어 · 이 Mac」에서 연결된 기기를 확인하고 끊을 수 있습니다.` };
}
