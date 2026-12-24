import {platformCliId,platformCliManagedId,type PlatformCliProvider} from './platformCliProtocol';

export const DEFAULT_PROGRAM_PROFILE_NAME = '개발1';
export const DEFAULT_PROGRAM_PROFILE_BROWSER_KEY = 'default';
export const PROGRAM_PROFILE_GOOGLE_ACCOUNT_LIMIT = 16;
export type ProfileGoogleAccount = {id: string; alias: string};
export type ProgramProfileGoogleAccounts = {primary: string; accounts: ProfileGoogleAccount[]};
export type ProgramProfileServiceAccounts = {
  accounts?: Partial<Record<PlatformCliProvider,string>>;
  google?: ProgramProfileGoogleAccounts;
};

export const PROGRAM_PROFILE_PATH = '/api/agent-runtime/program-profiles';
export const PROGRAM_PROFILE_SYNC_PATH = '/v1/program-profiles';
export const PROFILE_REQUEST_BYTES = 32 * 1024;
export const PROFILE_LIMIT = 32;
export const PROFILE_PROJECT_LIMIT = 80;
export const PROFILE_INVITE_MS = 10 * 60 * 1000;

export type ProfileRole = 'owner' | 'editor' | 'reader';
export type ProfileData = {name: string; projectMemoryIds: string[]; rules?: string; opsMemoryId?: string};
export type ProfileEnvelope = {revision: number; nonce: string; tag: string; data: string};
export type ProfileInvite = {origin: string; profileId: string; invitation: string; key: string};
export type ProfileProject = {id: string; memoryId: string; name: string; ops?: true};
export type LocalProgramProfile = {id: string; origin: string; role: ProfileRole; revision: number; value: ProfileData; localAccountSetId?: string; local?: true; google?: ProgramProfileGoogleAccounts};

export class ProfileFault extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export function profileRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) {
    throw new ProfileFault(400, 'INVALID', '프로그램 프로필 요청 형식을 확인하세요.');
  }
  return value as Record<string, unknown>;
}

export function profileId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) {
    throw new ProfileFault(400, 'INVALID', '프로필 또는 기기 ID를 확인하세요.');
  }
  return value;
}

export function profileSecret(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new ProfileFault(400, 'INVALID', '프로필 연결 정보를 확인하세요.');
  }
  return value;
}

export function profileOrigin(value: unknown): string {
  if (typeof value === 'string' && /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62}\.ts\.net\/?$/.test(value.trim())) {
    return new URL(value.trim()).origin;
  }
  throw new ProfileFault(400, 'INVALID', 'Tailscale Serve의 https 주소를 확인하세요.');
}

export function profileRevision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) {
    throw new ProfileFault(400, 'INVALID', '프로필 버전을 확인하세요.');
  }
  return Number(value);
}

function encoded(value: unknown, length: number) {
  if (typeof value !== 'string' || value.length !== length || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new ProfileFault(400, 'INVALID', '암호화된 프로필 형식을 확인하세요.');
  }
  return value;
}

export function profileEnvelope(value: unknown): ProfileEnvelope {
  const entry = profileRecord(value, ['revision', 'nonce', 'tag', 'data']);
  if (typeof entry.data !== 'string' || entry.data.length > 16_384 || !/^[A-Za-z0-9_-]+$/.test(entry.data)) {
    throw new ProfileFault(400, 'INVALID', '암호화된 프로필 크기를 확인하세요.');
  }
  return {revision: profileRevision(entry.revision), nonce: encoded(entry.nonce, 16), tag: encoded(entry.tag, 22), data: entry.data};
}

export function profileName(value: unknown, max = 70): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > max || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw new ProfileFault(400, 'INVALID', '프로필 이름 또는 계정 별명을 확인하세요.');
  }
  return name;
}

export function profileGoogleAccounts(value: unknown): ProgramProfileGoogleAccounts {
  const body = profileRecord(value, ['primary', 'accounts']);
  if (!platformCliManagedId(body.primary) || !Array.isArray(body.accounts)
    || !body.accounts.length || body.accounts.length > PROGRAM_PROFILE_GOOGLE_ACCOUNT_LIMIT) {
    throw new ProfileFault(400, 'ACCOUNT', 'Google Workspace 기본 계정과 연결 목록을 확인하세요.');
  }
  const accounts = body.accounts.map(value => {
    const row = profileRecord(value, ['id', 'alias']);
    if (!platformCliManagedId(row.id)) throw new ProfileFault(400, 'ACCOUNT', '등록한 Google Workspace 계정을 선택하세요.');
    const alias = profileName(row.alias, 40);
    if (platformCliId(alias.toLowerCase())) throw new ProfileFault(400, 'ACCOUNT', '계정 ID와 다른 별명을 입력하세요.');
    return {id: row.id, alias};
  });
  if (!accounts.some(row => row.id === body.primary) || new Set(accounts.map(row => row.id)).size !== accounts.length
    || new Set(accounts.map(row => row.alias.normalize('NFC').toLowerCase())).size !== accounts.length) {
    throw new ProfileFault(400, 'ACCOUNT', '계정과 별명은 각각 한 번씩 연결하고 기본 계정을 선택하세요.');
  }
  return {primary: body.primary, accounts};
}

export function profileData(value: unknown): ProfileData {
  const body = profileRecord(value, ['name', 'projectMemoryIds', 'rules', 'opsMemoryId']);
  const name = profileName(body.name);
  if (!Array.isArray(body.projectMemoryIds) || body.projectMemoryIds.length > PROFILE_PROJECT_LIMIT) {
    throw new ProfileFault(400, 'INVALID', '프로필 이름과 연결할 프로젝트를 확인하세요.');
  }
  const ids = body.projectMemoryIds.map(profileId);
  if (new Set(ids).size !== ids.length) throw new ProfileFault(400, 'INVALID', '같은 프로젝트가 중복 연결됐습니다.');
  const rules = body.rules === undefined ? undefined : typeof body.rules === 'string' ? body.rules.trim() : null;
  if (rules===null || rules && (rules.length>1600||/[\x00-\x08\x0b-\x1f\x7f]/.test(rules))) {
    throw new ProfileFault(400,'INVALID','프로그램 프로필 기준은 1,600자 이내로 작성하세요.');
  }
  return {name, projectMemoryIds: ids, ...(rules?{rules}:{}), ...(body.opsMemoryId===undefined?{}:{opsMemoryId:profileId(body.opsMemoryId)})};
}

export function profileInvite(value: unknown): ProfileInvite {
  const entry = profileRecord(value, ['origin', 'profileId', 'invitation', 'key']);
  return {origin: profileOrigin(entry.origin), profileId: profileId(entry.profileId),
    invitation: profileSecret(entry.invitation), key: profileSecret(entry.key)};
}

export function profileRole(value: unknown): ProfileRole {
  if (value === 'owner' || value === 'editor' || value === 'reader') return value;
  throw new ProfileFault(400, 'INVALID', '프로필 권한을 확인하세요.');
}
