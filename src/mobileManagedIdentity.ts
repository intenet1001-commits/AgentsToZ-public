export const MOBILE_MANAGED_IDENTITY_ACTION = 'identity.read' as const;
export const MANAGED_SESSION_NUMBER = /^atzs_[a-f0-9]{32}$/;

export type MobileManagedIdentity = { kind: 'project' | 'session'; value: string };

export function normalizeMobileManagedIdentity(value: unknown): MobileManagedIdentity {
  const row = value as MobileManagedIdentity | null;
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== 2
    || (row.kind !== 'project' && row.kind !== 'session') || typeof row.value !== 'string'
    || !(row.kind === 'session' ? MANAGED_SESSION_NUMBER : /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/).test(row.value)) {
    throw Error('복사할 ID를 확인하지 못했습니다.');
  }
  return { kind: row.kind, value: row.value };
}
