import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';
import {PLATFORM_CLI_PROVIDERS, PlatformCliError, platformCliId, type PlatformCliProvider} from './platformCliProtocol';
import {profileGoogleAccounts, profileRecord, type ProgramProfileServiceAccounts} from './programProfileProtocol';
import {pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically} from './remoteControlHostVault';

export const PROGRAM_PROFILE_CLI_SCOPE_ENV = 'AGENTSTOZ_PROGRAM_PROFILE_CLI_CAPABILITY';
type Scope = ProgramProfileServiceAccounts & {projectId: string; root: string};

function scopeKey(appData: string, create: boolean) {
  const file = join(appData, 'program-profile-cli-key-v1');
  if (create && !pathEntryExists(file)) writePrivateFileAtomically(appData, file, randomBytes(32).toString('base64url'));
  const key = readPrivateFileStrict(file);
  if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('프로필 계정 연결을 확인할 수 없습니다.');
  return Buffer.from(key, 'base64url');
}

function mac(key: Uint8Array, encoded: string) {
  return createHmac('sha256', key).update(encoded).digest();
}

/** A local Workroom carries its chosen account IDs, never credentials. The launcher verifies their origin and checkout. */
export function issueProgramProfileCliScope(appData: string, projectId: string, cwd: string, value: ProgramProfileServiceAccounts) {
  const encoded = Buffer.from(JSON.stringify({projectId, root: realpathSync(cwd), ...value})).toString('base64url');
  return encoded + '.' + mac(scopeKey(appData, true), encoded).toString('base64url');
}

export function readProgramProfileCliScope(appData: string, cwd: string, token?: string): Scope | undefined {
  if (token === undefined) return undefined;
  try {
    const [encoded, signature, extra] = token.split('.');
    if (!encoded || encoded.length > 8192 || !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature) || extra !== undefined
      || !timingSafeEqual(mac(scopeKey(appData, false), encoded), Buffer.from(signature, 'base64url'))) throw new Error('signature');
    const value = profileRecord(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')), ['projectId','root','accounts','google']);
    if (typeof value.root !== 'string' || !isAbsolute(value.root) || typeof value.projectId !== 'string' || !value.projectId) throw new Error('scope');
    const location = relative(value.root, realpathSync(cwd));
    if (location === '..' || location.startsWith('..' + sep) || isAbsolute(location)) throw new Error('checkout');
    const accounts: ProgramProfileServiceAccounts['accounts'] = {};
    if (value.accounts !== undefined) {
      const raw = profileRecord(value.accounts, [...PLATFORM_CLI_PROVIDERS]);
      for (const provider of PLATFORM_CLI_PROVIDERS) {
        if (raw[provider] === undefined) continue;
        if (!platformCliId(raw[provider])) throw new Error('account');
        accounts[provider] = raw[provider];
      }
    }
    const google = value.google === undefined ? undefined : profileGoogleAccounts(value.google);
    if (value.accounts === undefined && !google) throw new Error('accounts');
    return {projectId: value.projectId, root: value.root, ...(value.accounts !== undefined ? {accounts} : {}), ...(google ? {google} : {})};
  } catch {
    throw new PlatformCliError('이 워크룸의 프로그램 프로필 계정 연결을 확인하지 못했습니다. 프로필을 선택해 새 워크룸에서 다시 시도하세요.');
  }
}

export function programProfileServiceAccount(scope: ProgramProfileServiceAccounts | undefined, provider: PlatformCliProvider, selected?: string) {
  if (provider === 'google-workspace' && scope?.google) {
    if (selected === undefined) return scope.google.primary;
    const key = selected.normalize('NFC').toLowerCase();
    const match = scope.google.accounts.find(row => row.id === selected)
      ?? scope.google.accounts.find(row => row.alias.normalize('NFC').toLowerCase() === key);
    if (!match) throw new PlatformCliError('이 프로필에 연결된 Google Workspace 계정 별명을 선택하세요.');
    return match.id;
  }
  const id = scope?.accounts?.[provider];
  if (!id) return undefined;
  if (selected !== undefined && selected !== id) throw new PlatformCliError('프로그램 프로필에서 선택한 계정으로 실행하세요.');
  return id;
}
