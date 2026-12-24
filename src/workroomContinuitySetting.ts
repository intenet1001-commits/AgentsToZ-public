import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readPrivateFileStrict, writePrivateFileAtomically} from './remoteControlHostVault';

export function createWorkroomContinuitySetting(appDataDir: string, pilotDefault: boolean) {
  const file = join(appDataDir, 'workroom-continuity.json');
  return {
    get(): boolean {
      try {
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 1024) return false;
        const text = readPrivateFileStrict(file);
        if (!text || text.length > 1024) return false;
        const saved = JSON.parse(text);
        return saved?.version === 1 && saved.enabled === true;
      } catch (error) {
        return (error as NodeJS.ErrnoException)?.code === 'ENOENT' && pilotDefault;
      }
    },
    set(enabled: boolean): boolean {
      writePrivateFileAtomically(appDataDir, file, JSON.stringify({version: 1, enabled}) + '\n');
      return enabled;
    },
  };
}

export function workroomContinuitySettingResponse(value: Record<string, unknown>, setting: ReturnType<typeof createWorkroomContinuitySetting> | undefined) {
  if (Object.keys(value).some(key => key !== 'operation' && key !== 'enabled')
    || (Object.hasOwn(value, 'enabled') && typeof value.enabled !== 'boolean')) {
    throw Error('워크룸 유지 설정 요청이 올바르지 않습니다.');
  }
  if (!setting) {
    if (value.enabled !== undefined) throw Error('워크룸 유지는 Mac 설치 앱에서 설정할 수 있습니다.');
    return {continuity: {supported: false as const}};
  }
  const enabled = typeof value.enabled === 'boolean' ? setting.set(value.enabled) : setting.get();
  return {continuity: {supported: true as const, enabled}};
}
