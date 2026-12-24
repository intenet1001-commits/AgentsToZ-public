import { join } from 'node:path';
import { readMacosInfoPlist } from './macosCommunityUpgrade';

export const MACOS_RELEASE_SOURCE_STATUS_KEY = 'AgentsToZReleaseSourceStatus';
export const MACOS_UNPUBLISHED_INSTALL = '미공개 소스로 빌드한 앱은 검증용입니다. 배포용 빌드를 선택하세요.';
const MACOS_INVALID_RELEASE_SOURCE = '앱의 빌드 출처를 확인하지 못해 설치를 중단했습니다.';

export function writeMacosReleaseSourceStatus(appPath: string, status: 'published' | 'unpublished'): void {
  const infoPath = join(appPath, 'Contents/Info.plist');
  const result = Bun.spawnSync([
    '/usr/bin/plutil', '-insert', MACOS_RELEASE_SOURCE_STATUS_KEY, '-string', status, infoPath,
  ], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0 || readMacosInfoPlist(infoPath)[MACOS_RELEASE_SOURCE_STATUS_KEY] !== status) {
    throw Error('앱 번들에 빌드 출처를 기록하지 못했습니다.');
  }
}

/** Existing packages may predate the status field. A build marked as unpublished is never an install source. */
export function assertMacosInstallableReleaseInfo(info: unknown): asserts info is Record<string, unknown> {
  if (!info || typeof info !== 'object' || Array.isArray(info)) throw Error(MACOS_INVALID_RELEASE_SOURCE);
  if (!Object.hasOwn(info, MACOS_RELEASE_SOURCE_STATUS_KEY)) return;
  const status = (info as Record<string, unknown>)[MACOS_RELEASE_SOURCE_STATUS_KEY];
  if (status === 'unpublished') throw Error(MACOS_UNPUBLISHED_INSTALL);
  if (status !== 'published') throw Error(MACOS_INVALID_RELEASE_SOURCE);
}

export function assertMacosInstallableReleaseSource(appPath: string): void {
  let info: Record<string, unknown>;
  try { info = readMacosInfoPlist(join(appPath, 'Contents/Info.plist')); }
  catch { throw Error(MACOS_INVALID_RELEASE_SOURCE); }
  assertMacosInstallableReleaseInfo(info);
}
