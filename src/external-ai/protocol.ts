/**
 * 외부 AI 서비스 스위치 — the closed registry shared by every external AI service (Round 1, 2026-12-08).
 *
 * Browser-safe: no node imports. This file is the ONLY home of the provider host names (a static test checks it), the
 * keychain service names, key shapes, limits and route paths. A service is off by default, needs the owner's Touch ID
 * proof to turn on and is paused again after every sidecar restart (docs/claude/external-ai.md).
 *
 * Availability enables only the explicitly wired, local operation of a service.
 */

export const EXTERNAL_AI_SERVICE_IDS = ['jev', 'tavily'] as const;
export type ExternalAiServiceId = typeof EXTERNAL_AI_SERVICE_IDS[number];

export type ExternalAiState = 'off' | 'on' | 'paused-after-restart' | 'no-key' | 'needs-consent' | 'all-keys-exhausted' | 'cap'
  | 'unreadable' | 'unsupported-host' | 'key-unavailable' | 'key-rejected' | 'network-override' | 'not-ready';
export const EXTERNAL_AI_STATES: readonly ExternalAiState[] = ['off', 'on', 'paused-after-restart', 'no-key', 'needs-consent',
  'all-keys-exhausted', 'cap', 'unreadable', 'unsupported-host', 'key-unavailable', 'key-rejected', 'network-override', 'not-ready'];
export type ExternalAiKeyState = 'unchecked' | 'ready' | 'rejected' | 'missing' | 'exhausted' | 'paygo-limit';
export const EXTERNAL_AI_KEY_STATES: readonly ExternalAiKeyState[] = ['unchecked', 'ready', 'rejected', 'missing', 'exhausted', 'paygo-limit'];

/** Null leaves the corresponding limit to the provider. Tags still identify allowed operations for auditing. */
export interface ExternalAiBudget { readonly tag: string; readonly perDay: number|null; readonly perMinute: number|null; readonly inFlight: number|null }
export interface ExternalAiLimits {
  readonly perDay: number|null; readonly perMinute: number|null; readonly concurrent: number|null;
  readonly reservePerKey: number; readonly defaultMonthlyCap: number | null;
  readonly budgets: readonly ExternalAiBudget[];
  /** Token-checked key checks per service per UTC day (비평 2). */
  readonly checksPerDay: number|null;
  /** Per operation; an operation not listed gets EXTERNAL_AI_DEFAULT_MAX_RESPONSE_BYTES (비평 5). */
  readonly maxResponseBytes: Readonly<Record<string, number>>;
}
export const EXTERNAL_AI_DEFAULT_MAX_RESPONSE_BYTES = 65_536;

export interface ExternalAiServiceSpec {
  readonly id: ExternalAiServiceId;
  /** R1: both false. Round 2 turns Tavily on, Round 3 Jev. */
  readonly available: boolean;
  /** Exact host names. The literals live only here. */
  readonly hosts: readonly string[];
  /** Network operations this service may send (plus `check`); audit rows and egress accept only these. */
  readonly operations: readonly string[];
  readonly keychainService: `com.agentstoz.ext-ai.${ExternalAiServiceId}.v1`;
  readonly keyShape: RegExp;
  readonly maxKeys: number;
  readonly consentVersion: number;
  readonly limits: ExternalAiLimits;
  /** The service's own closed `extra` for call audit rows (비평 8). Anything else is refused. */
  readonly auditExtra: { parse(raw: unknown): Record<string, string | number> | null };
}

/** Round 1: only an empty object. A service widens this in its own round, never the shared row type. */
const emptyAuditExtra = {
  parse(raw: unknown): Record<string, string | number> | null {
    return !!raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0 ? {} : null;
  },
};

export const EXTERNAL_AI_SERVICES: Readonly<Record<ExternalAiServiceId, ExternalAiServiceSpec>> = Object.freeze({
  jev: Object.freeze({
    id: 'jev', available: true,
    hosts: Object.freeze(['api.typesafe.ai']),
    operations: Object.freeze(['systemone']),
    keychainService: 'com.agentstoz.ext-ai.jev.v1',
    keyShape: /^[A-Za-z0-9_.-]{20,512}$/,
    maxKeys: 1,
    // 4: one consent covers Hands' direction choices and automatic-effort routing (3 covered Hands only, 2 effort only).
    consentVersion: 4,
    // Only TypeSafe's own limits apply (2026-12-19: the app's cap on effort calls sent quick, parallel work to the local rules).
    limits: Object.freeze({perDay: null, perMinute: null, concurrent: null, reservePerKey: 0, defaultMonthlyCap: null,
      budgets: Object.freeze([
        {tag:'live-hands',perDay:null,perMinute:null,inFlight:null},
        {tag:'live-hands-preview',perDay:null,perMinute:null,inFlight:null},
        {tag:'effort',perDay:null,perMinute:null,inFlight:null},
      ]), checksPerDay: null,
      maxResponseBytes: Object.freeze({systemone:8192})}),
    auditExtra: emptyAuditExtra,
  }),
  tavily: Object.freeze({
    id: 'tavily', available: true,
    hosts: Object.freeze(['api.tavily.com']),
    operations: Object.freeze(['search', 'extract', 'usage']),
    keychainService: 'com.agentstoz.ext-ai.tavily.v1',
    keyShape: /^tvly-[A-Za-z0-9_-]{20,80}$/,
    maxKeys: 8,
    consentVersion: 1,
    // T5: 100/day, 20/min, 4 concurrent, reserve 10, per-key app monthly cap 1,000.
    limits: Object.freeze({perDay: 100, perMinute: 20, concurrent: 4, reservePerKey: 10, defaultMonthlyCap: 1000,
      budgets: Object.freeze([]), checksPerDay: 24, maxResponseBytes: Object.freeze({})}),
    auditExtra: emptyAuditExtra,
  }),
});

export function isExternalAiServiceId(value: unknown): value is ExternalAiServiceId {
  return typeof value === 'string' && (EXTERNAL_AI_SERVICE_IDS as readonly string[]).includes(value);
}

export const EXTERNAL_AI_PATH = '/api/agent-runtime/external-ai';
export const EXTERNAL_AI_OWNER_PATH = '/api/agent-runtime/external-ai/owner';
export const EXTERNAL_AI_CHANGED_EVENT = 'agentstoz:external-ai-changed';
/** Operations that need the owner's Touch ID sheet (`ext-ai-v1`). */
export const EXTERNAL_AI_OWNER_OPERATIONS = ['on', 'arm', 'add-key', 'remove-key', 'reorder', 'set-key', 'acknowledge'] as const;
/** Operations that need a focused-main UI token (`ext-ai-ui-v1`, no sheet). Round 2 adds 'last-sent'. */
export const EXTERNAL_AI_UI_OPERATIONS = ['check', 'cleanup'] as const;
export type ExternalAiOwnerOperation = typeof EXTERNAL_AI_OWNER_OPERATIONS[number];
export type ExternalAiUiOperation = typeof EXTERNAL_AI_UI_OPERATIONS[number];
export type ExternalAiSwitchSource = 'card' | 'workroom-menu' | 'mcp' | 'run-tool' | 'phone';
export const EXTERNAL_AI_SWITCH_SOURCES: readonly ExternalAiSwitchSource[] = ['card', 'workroom-menu', 'mcp', 'run-tool', 'phone'];

export type ExternalAiErrorCode = 'EXT_AI_OFF' | 'EXT_AI_NOT_READY' | 'EXT_AI_OWNER_REQUIRED' | 'EXT_AI_OWNER_EXPIRED'
  | 'EXT_AI_OWNER_UNAVAILABLE' | 'EXT_AI_REQUEST_INVALID' | 'EXT_AI_REVISION_CHANGED' | 'EXT_AI_KEY_SHAPE' | 'EXT_AI_KEY_DUPLICATE'
  | 'EXT_AI_KEY_LIMIT' | 'EXT_AI_KEYCHAIN_UNAVAILABLE' | 'EXT_AI_NEEDS_KEY' | 'EXT_AI_NEEDS_CONSENT' | 'EXT_AI_NEEDS_CHECK'
  | 'EXT_AI_CHECK_TOO_SOON' | 'EXT_AI_UNSUPPORTED_HOST' | 'EXT_AI_LOCAL_ONLY' | 'EXT_AI_BOT_REFUSED' | 'EXT_AI_REMOTE_REFUSED'
  | 'EXT_AI_PROFILE_REQUIRED' | 'EXT_AI_CAP' | 'EXT_AI_RATE' | 'EXT_AI_BUSY';

/** Fixed Korean messages. Never an argument, a path or a key. */
export const EXTERNAL_AI_MESSAGES: Readonly<Record<ExternalAiErrorCode, string>> = Object.freeze({
  EXT_AI_OFF: '외부 AI 서비스가 꺼져 있습니다.',
  EXT_AI_NOT_READY: '이 외부 AI 서비스는 아직 준비 중입니다.',
  EXT_AI_OWNER_REQUIRED: '이 Mac에 설치된 AgentsToZ 앱에서 본인 확인을 마쳐야 외부 AI 서비스를 켤 수 있습니다.',
  EXT_AI_OWNER_EXPIRED: '본인 확인 시간이 지나 바꾸지 않았습니다. 현재 상태를 확인하고 다시 눌러 주세요.',
  EXT_AI_OWNER_UNAVAILABLE: '이 Mac에 설치된 AgentsToZ 앱에서 본인 확인을 마쳐야 외부 AI 서비스를 켤 수 있습니다.',
  EXT_AI_REQUEST_INVALID: '외부 AI 요청이 올바르지 않습니다.',
  EXT_AI_REVISION_CHANGED: '목록이 바뀌었습니다. 다시 확인해 주세요.',
  EXT_AI_KEY_SHAPE: '키 모양이 아닙니다(키는 화면에 보이지 않습니다).',
  EXT_AI_KEY_DUPLICATE: '이미 넣은 키입니다.',
  EXT_AI_KEY_LIMIT: '키를 더 넣을 수 없습니다.',
  EXT_AI_KEYCHAIN_UNAVAILABLE: '키체인을 열지 못했습니다. 잠금을 푼 뒤 키를 다시 확인해 주세요.',
  EXT_AI_NEEDS_KEY: '확인된 키가 없습니다. 키를 넣고 확인해 주세요.',
  EXT_AI_NEEDS_CONSENT: '안내를 다시 확인해 주세요.',
  EXT_AI_NEEDS_CHECK: '키를 먼저 확인해 주세요.',
  EXT_AI_CHECK_TOO_SOON: '키 확인은 잠시 뒤 다시 할 수 있습니다.',
  EXT_AI_UNSUPPORTED_HOST: '외부 AI 서비스는 Mac의 AgentsToZ 앱에서만 켤 수 있습니다.',
  EXT_AI_LOCAL_ONLY: '외부 AI 서비스는 이 Mac에서만 쓸 수 있습니다.',
  EXT_AI_BOT_REFUSED: '봇은 외부 AI 서비스를 쓸 수 없습니다.',
  EXT_AI_REMOTE_REFUSED: '자동으로 시작된 작업은 외부 AI 서비스를 쓸 수 없습니다.',
  EXT_AI_PROFILE_REQUIRED: '이 Mac의 프로필 연결이 필요합니다.',
  EXT_AI_CAP: '오늘 쓸 수 있는 만큼 다 썼습니다.',
  EXT_AI_RATE: '요청이 너무 잦습니다. 잠시 뒤 다시 해 주세요.',
  EXT_AI_BUSY: '이미 여러 요청을 보내는 중입니다. 잠시 뒤 다시 해 주세요.',
});
/** A label that looks like a key is refused with this, echoing nothing (비평 10). */
export const EXTERNAL_AI_LABEL_REFUSED = '이름에 키처럼 보이는 글자가 있습니다.';

export interface ExternalAiKeyView {
  keyId: string; label: string; position: number; state: ExternalAiKeyState;
  monthlyCap: number | null; usedThisMonth: number; until: string | null;
}
export interface ExternalAiServiceView {
  service: ExternalAiServiceId; available: boolean; state: ExternalAiState;
  credentialSetupAvailable?: true;
  default: 'off'; mode: 'on' | 'off' | null; armed: boolean; consent: {version: number; current: boolean};
  keys: ExternalAiKeyView[]; revision: string | null; hold: boolean; today: {calls: number; cost: number};
  limits: ExternalAiLimits; epoch: number; lastSwitch: {to: 'on' | 'off' | 'arm'; source: string; at: string} | null;
  ownerProof: 'available' | 'unavailable'; platform: 'darwin' | 'other';
}
/** Mac app only, over the agent-runtime route. MCP gets a numbers-only subset in Round 2; the phone gets nothing (T9). */
export interface ExternalAiView { version: 1; services: ExternalAiServiceView[] }
