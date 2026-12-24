import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './lib/env';
import type { ExternalOpsRouteProbe } from './externalOpsMcp';
import {
  QR_REMOTE_CONTROL_PATHS,
  normalizeQrRemoteControlInterfaces,
  normalizeQrRemoteControlPairingIssue,
  normalizeQrRemoteControlStatus,
  type QrRemoteControlInterface,
  type QrRemoteControlPairingIssue,
  type QrRemoteControlPath,
  type QrRemoteControlStatus,
} from './qrRemoteControlContract';
import {
  readInternetApprovalPreset,
  rememberInternetApproval,
  type InternetApprovalPreset,
  type InternetApprovalPresetPatch,
} from './internetApprovalPreset';
import {
  SCREEN_WORKROOM_PATHS,
  normalizeScreenWorkroomStatus,
  screenWorkroomDefaultFromPreset,
  serializeScreenWorkroomScopeArgs,
  type ScreenWorkroomPath,
  type ScreenWorkroomScopeArgs,
  type ScreenWorkroomStatus,
} from './screenWorkroomScope';

import {IOS_REMOTE_MANAGEMENT_PATH,type IosRemoteIndicatorView} from './iosAutomationRemoteManagement';

type JsonObject = Record<string, unknown>;
/** The sidecar's CROSS_DEVICE_APPROVER_PATHS.review (src/crossDeviceApproverRegistry.ts); a test keeps the two equal. */
export const CROSS_DEVICE_APPROVER_REVIEW_PATH = '/api/remote-control/cross-device-approvers' as const;
const EXTERNAL_OPS_MCP_MANAGEMENT_PATH = '/api/remote-control/external-ops-mcp';

const asObject = (value: unknown): JsonObject | null => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null
);

const errorFromPayload = (payload: unknown, status: number): Error & { code?: string } => {
  const body = asObject(payload);
  const message = typeof body?.error === 'string' && body.error.trim()
    ? body.error.trim()
    : typeof body?.message === 'string' && body.message.trim()
      ? body.message.trim()
      : `QR 원격제어 요청에 실패했습니다. (${status})`;
  const error = new Error(message) as Error & { code?: string };
  if (typeof body?.code === 'string' && body.code.trim()) error.code = body.code.trim();
  return error;
};

async function remoteControlManagementRequest<T>(path: QrRemoteControlPath | ScreenWorkroomPath | typeof EXTERNAL_OPS_MCP_MANAGEMENT_PATH | typeof CROSS_DEVICE_APPROVER_REVIEW_PATH | typeof IOS_REMOTE_MANAGEMENT_PATH, body: JsonObject = {}): Promise<T> {
  let status: number;
  let payload: unknown;
  const useNativeBridge = isTauri() && String(import.meta.env.DEV) !== 'true';
  if (useNativeBridge) {
    // This command has its own sidecar capability and route allowlist. It must
    // never share the What-I-said management command, header, or secret. In
    // `tauri dev`, Vite's same-origin /api proxy owns the source API instead.
    const proxied = asObject(await invoke<unknown>('remote_control_management_request', {
      path,
      method: 'POST',
      body,
    }));
    const proxiedStatus = proxied?.status;
    if (!Number.isInteger(proxiedStatus)
      || (proxiedStatus as number) < 100 || (proxiedStatus as number) > 599
      || !Object.prototype.hasOwnProperty.call(proxied ?? {}, 'body')) {
      throw new Error('QR 원격제어 보안 응답을 확인하지 못했습니다.');
    }
    status = proxiedStatus as number;
    payload = proxied!.body;
  } else {
    const response = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    status = response.status;
    payload = await response.json().catch(() => ({}));
  }
  if (status < 200 || status >= 300) throw errorFromPayload(payload, status);
  return payload as T;
}

export type CodexNewLocalReceipt = {state: 'started' | 'completed'; revision: string};

/** The Mac reviews only this registered project's bounded receipt, never the original conversation. */
export async function reviewCodexNewLocalReceipt(portId: string): Promise<CodexNewLocalReceipt | null> {
  const payload = asObject(await remoteControlManagementRequest<unknown>(QR_REMOTE_CONTROL_PATHS.codexNewReview, {portId}));
  if (!payload || payload.success !== true || !Object.prototype.hasOwnProperty.call(payload, 'receipt')) {
    throw new Error('새 대화 요청의 확인 결과가 올바르지 않습니다.');
  }
  if (payload.receipt === null) return null;
  const receipt = asObject(payload.receipt);
  if (!receipt || !['started', 'completed'].includes(String(receipt.state))
    || typeof receipt.revision !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.revision)) {
    throw new Error('새 대화 요청의 확인 결과가 올바르지 않습니다.');
  }
  return {state: receipt.state as CodexNewLocalReceipt['state'], revision: receipt.revision};
}

/** Called only after the user explicitly confirms the completed result on this Mac. */
export async function resolveCodexNewLocalReceipt(portId: string, expectedRevision: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(expectedRevision)) throw new Error('확인한 요청이 바뀌었습니다. 다시 확인하세요.');
  const payload = asObject(await remoteControlManagementRequest<unknown>(QR_REMOTE_CONTROL_PATHS.codexNewResolve,
    {portId, expectedRevision, confirmed: true}));
  if (!payload || payload.success !== true) throw new Error('새 대화 요청 확인을 완료하지 못했습니다.');
}

export interface QrRemoteControlApi {
  status(): Promise<QrRemoteControlStatus>;
  interfaces(): Promise<QrRemoteControlInterface[]>;
  enable(interfaceAddress: string): Promise<QrRemoteControlStatus>;
  rotatePairing(): Promise<QrRemoteControlPairingIssue>;
  revokeSession(sessionId: string): Promise<QrRemoteControlStatus>;
  revokeAllSessions(): Promise<QrRemoteControlStatus>;
  disable(): Promise<QrRemoteControlStatus>;
}

export const qrRemoteControlApi: QrRemoteControlApi = {
  async status() {
    return normalizeQrRemoteControlStatus(
      await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.status),
    );
  },

  async interfaces() {
    return normalizeQrRemoteControlInterfaces(
      await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.interfaces),
    );
  },

  async enable(interfaceAddress: string) {
    return normalizeQrRemoteControlStatus(
      await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.enable, { interfaceAddress }),
    );
  },

  async rotatePairing() {
    return normalizeQrRemoteControlPairingIssue(
      await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.rotatePairing),
    );
  },

  async revokeSession(sessionId: string) {
    await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.revokeSession, { sessionId });
    return qrRemoteControlApi.status();
  },

  async revokeAllSessions() {
    await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.revokeSession, { all: true });
    return qrRemoteControlApi.status();
  },

  async disable() {
    return normalizeQrRemoteControlStatus(
      await remoteControlManagementRequest(QR_REMOTE_CONTROL_PATHS.disable),
    );
  },
};

/**
 * 「화면 등록으로 연결된 기기」 (C7). Reading, 「끊기」 and narrowing are ordinary management requests. Widening goes only
 * through the app's Touch ID command, which asks the Mac owner first and signs exactly these args with a key only the app
 * process holds (src-tauri/src/screen_workroom_scope.rs); the sidecar refuses a widening without that proof.
 */
export interface ScreenWorkroomApi {
  status(): Promise<ScreenWorkroomStatus>;
  disconnect(sessionId: string): Promise<ScreenWorkroomStatus>;
  saveScope(args: ScreenWorkroomScopeArgs, widens: boolean): Promise<ScreenWorkroomStatus>;
}

export const screenWorkroomApi: ScreenWorkroomApi = {
  async status() {
    return normalizeScreenWorkroomStatus(await remoteControlManagementRequest(SCREEN_WORKROOM_PATHS.status));
  },
  async disconnect(sessionId: string) {
    return normalizeScreenWorkroomStatus(await remoteControlManagementRequest(SCREEN_WORKROOM_PATHS.disconnect, { sessionId }));
  },
  async saveScope(args: ScreenWorkroomScopeArgs, widens: boolean) {
    if (widens) {
      if (!isTauri()) throw new Error('범위 넓히기는 이 Mac의 AgentsToZ 앱에서 Touch ID로만 할 수 있습니다.');
      const proxied = asObject(await invoke<unknown>('screen_workroom_scope_write', { args }));
      const proxiedStatus = proxied?.status;
      if (!Number.isInteger(proxiedStatus) || (proxiedStatus as number) < 100 || (proxiedStatus as number) > 599
        || !Object.prototype.hasOwnProperty.call(proxied ?? {}, 'body')) {
        throw new Error('QR 원격제어 보안 응답을 확인하지 못했습니다.');
      }
      if ((proxiedStatus as number) < 200 || (proxiedStatus as number) >= 300) throw errorFromPayload(proxied!.body, proxiedStatus as number);
      return normalizeScreenWorkroomStatus(proxied!.body);
    }
    return normalizeScreenWorkroomStatus(await remoteControlManagementRequest(SCREEN_WORKROOM_PATHS.scope,
      { argsJson: serializeScreenWorkroomScopeArgs(args) }));
  },
};

/**
 * 화면 등록으로 여는 워크룸 (owner decisions 2 and 3): a device Screen switches on starts with the SAS approval screen's
 * default. That default is this app's browser preference, so the app mirrors it to the sidecar (a Mac-local route). No default
 * (or a folder default, which these devices are never offered) sends an empty one, so the sidecar's copy is cleared too.
 */
export async function syncScreenWorkroomDefaultScope(preset: InternetApprovalPreset | null = readInternetApprovalPreset()): Promise<void> {
  const def = screenWorkroomDefaultFromPreset(preset);
  await remoteControlManagementRequest(SCREEN_WORKROOM_PATHS.defaultScope, def ? { scope: def.scope, workspaceScopes: def.workspaceScopes } : { scope: '', workspaceScopes: [] });
}

/** `rememberInternetApproval`, then the mirror above. A failed mirror never breaks the approval it follows. */
export function rememberAndMirrorInternetApproval(
  patch: InternetApprovalPresetPatch,
  storage?: Parameters<typeof rememberInternetApproval>[1],
): InternetApprovalPreset | null {
  const merged = storage === undefined ? rememberInternetApproval(patch) : rememberInternetApproval(patch, storage);
  void syncScreenWorkroomDefaultScope(merged).catch(() => {});
  return merged;
}

export type ExternalOpsOAuthProvider = 'claude';
export type ExternalOpsOAuthStatus = {host: string | null; armedUntil: number | null;
  pending: {requestId: string; userCode: string; clientName: string; expiresAt: number}[];
  connected: {clientName: string; since: number; lastUsedAt: number} | null};
/** Claude's OAuth connection on the same external OPS listener (src/externalOpsOAuth.ts). Tauri-only management path. */
export async function externalOpsOAuthConnection(input: {operation: 'oauth-status' | 'oauth-revoke'; provider: ExternalOpsOAuthProvider}
  | {operation: 'oauth-arm'; provider: ExternalOpsOAuthProvider; host: string}
  | {operation: 'oauth-decide'; provider: ExternalOpsOAuthProvider; requestId: string; userCode: string; approve: boolean}) {
  const payload = await remoteControlManagementRequest<{success: boolean; available: boolean; oauth?: ExternalOpsOAuthStatus;
    suggestedHost?: string | null; listening?: boolean; url?: string; error?: string}>(EXTERNAL_OPS_MCP_MANAGEMENT_PATH, input);
  if (!payload.success || !payload.oauth) throw new Error(payload.error && /[가-힣]/.test(payload.error) ? payload.error : '연결 상태를 확인할 수 없습니다.');
  return payload as typeof payload & {oauth: ExternalOpsOAuthStatus};
}
export async function externalOpsMcpSettings(input: {operation: 'status' | 'revoke' | 'probe'} | {operation: 'issue'; host: string; projectId?: string}) {
  const payload = await remoteControlManagementRequest<{success: boolean; available: boolean; url?: string; expiresAt?: number; token?: string; probe?: ExternalOpsRouteProbe;
    projectId?: string; projects?: {id: string; name: string}[]; deviceLabel?: string}>(
    EXTERNAL_OPS_MCP_MANAGEMENT_PATH, input);
  if (!payload.success) throw new Error('외부 MCP 설정을 확인할 수 없습니다.');
  return payload;
}

/**
 * 결재할 휴대폰 (2026-12-11): which of this profile's phones may allow another Mac's task to start here. Reading and removing
 * are ordinary management requests. Adding goes only through the app's Touch ID command, which signs exactly the phone the
 * owner picked with a key only the app process holds (src-tauri/src/cross_device_approver.rs); the sidecar refuses an add
 * without that proof, and no phone, MCP tool or other Mac can reach it.
 */
export interface CrossDeviceApproverPhone { deviceId: string; enrollmentId: string; fingerprint: string; code: string; name: string }
export interface CrossDeviceApproverView {
  available: boolean; ownerProof: boolean; revision: number;
  approvers: (CrossDeviceApproverPhone & { grantRevision: number; addedAt: number })[];
  candidates: CrossDeviceApproverPhone[];
}
function normalizeCrossDeviceApproverView(value: unknown): CrossDeviceApproverView {
  const v = asObject(value);
  const phone = (raw: unknown): CrossDeviceApproverPhone | null => {
    const p = asObject(raw);
    return p && typeof p.deviceId === 'string' && typeof p.enrollmentId === 'string' && typeof p.fingerprint === 'string' &&
      typeof p.code === 'string' && typeof p.name === 'string'
      ? { deviceId: p.deviceId, enrollmentId: p.enrollmentId, fingerprint: p.fingerprint, code: p.code, name: p.name } : null;
  };
  if (!v || typeof v.revision !== 'number' || !Array.isArray(v.approvers) || !Array.isArray(v.candidates)) throw new Error('결재할 휴대폰 목록을 확인하지 못했습니다.');
  return {
    available: v.available === true, ownerProof: v.ownerProof === true, revision: v.revision,
    approvers: v.approvers.flatMap(raw => { const p = phone(raw), r = asObject(raw);
      return p && r && typeof r.grantRevision === 'number' && typeof r.addedAt === 'number' ? [{ ...p, grantRevision: r.grantRevision, addedAt: r.addedAt }] : []; }),
    candidates: v.candidates.flatMap(raw => { const p = phone(raw); return p ? [p] : []; }),
  };
}
export const crossDeviceApproverApi = {
  async review(): Promise<CrossDeviceApproverView> {
    return normalizeCrossDeviceApproverView(await remoteControlManagementRequest(CROSS_DEVICE_APPROVER_REVIEW_PATH));
  },
  async remove(fingerprint: string, revision: number): Promise<CrossDeviceApproverView> {
    return normalizeCrossDeviceApproverView(await remoteControlManagementRequest(CROSS_DEVICE_APPROVER_REVIEW_PATH, { remove: fingerprint, revision }));
  },
  async add(phone: CrossDeviceApproverPhone, revision: number): Promise<CrossDeviceApproverView> {
    if (!isTauri()) throw new Error('결재할 휴대폰은 이 Mac의 AgentsToZ 앱에서 Touch ID로만 등록할 수 있습니다.');
    const args = { deviceId: phone.deviceId, enrollmentId: phone.enrollmentId, fingerprint: phone.fingerprint, expectedRevision: revision };
    const proxied = asObject(await invoke<unknown>('cross_device_approver_add', { args }));
    const status = proxied?.status;
    if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599 || !Object.prototype.hasOwnProperty.call(proxied ?? {}, 'body')) {
      throw new Error('QR 원격제어 보안 응답을 확인하지 못했습니다.');
    }
    if ((status as number) < 200 || (status as number) >= 300) throw errorFromPayload(proxied!.body, status as number);
    return normalizeCrossDeviceApproverView(proxied!.body);
  },
};

/** 다른 Mac의 AI가 이 iPhone 조작 (src/iosAutomationRemoteManagement.ts): the person's switch, indicator and 「멈추기」. */
export type IosRemoteDriveView = {receives: boolean; iosRemote: IosRemoteIndicatorView};
export const iosRemoteDriveApi = {
  status: () => remoteControlManagementRequest<IosRemoteDriveView>(IOS_REMOTE_MANAGEMENT_PATH, {operation: 'status'}),
  set: (enabled: boolean) => remoteControlManagementRequest<IosRemoteDriveView>(IOS_REMOTE_MANAGEMENT_PATH, {operation: 'set', enabled}),
  stop: () => remoteControlManagementRequest<IosRemoteDriveView>(IOS_REMOTE_MANAGEMENT_PATH, {operation: 'stop'}),
  allow: (deviceId: string, name: string, allowed: boolean) =>
    remoteControlManagementRequest<IosRemoteDriveView>(IOS_REMOTE_MANAGEMENT_PATH, {operation: 'allow', deviceId, name, allowed}),
};

