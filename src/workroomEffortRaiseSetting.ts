import {randomUUID} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isWorkroomEffortRaiseMode, type WorkroomEffortRaiseMode} from './workroomEffortMode';

/**
 * 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12: «현재설정보다 더 높이도 변경할지 옵션 … 온이 디폴트»): the per-Mac
 * option that lets Workroom effort auto choose `xhigh` — and `max` for the very hardest requests — when a request needs
 * it. `<appData>/workroom-effort-raise.json` = `{version:1, mode:'on'|'off', updatedAt}`, next to workroom-effort-auto.json.
 *
 * - **Missing file = ON** (the owner's default).
 * - **A file that is there but cannot be trusted = OFF** and `source:'unreadable'`: unreadable, damaged, larger than 4 KB,
 *   a symlink or anything that is not a regular file, another version, another `mode`. A level above high is never chosen
 *   on a guess, and the screen says the file could not be read instead of showing a guess.
 * - It is its own file, so an older build never touches it: a downgrade cannot silently reset the choice, and no key is
 *   added to workroom-effort-auto.json (whose older readers would not know it).
 * It is read on every decision (a second sidecar on the same data folder sees a change at once). It never touches a
 * person's global AI settings; what it allows stays session-only like every other automatic effort change.
 */
export const WORKROOM_EFFORT_RAISE_SETTING_FILE = 'workroom-effort-raise.json';
const MAX_BYTES = 4_096;

export type WorkroomEffortRaiseSource = 'default' | 'file' | 'unreadable';
export interface WorkroomEffortRaiseReading {mode: WorkroomEffortRaiseMode; source: WorkroomEffortRaiseSource}
export interface WorkroomEffortRaiseSettingStore {
  /** The choice and where it came from. Never throws. */
  read(): WorkroomEffortRaiseReading;
  /** true only when `read()` says on. */
  get(): boolean;
  /** Persists (0600, temp file + rename) and returns what a fresh read now says. */
  setMode(mode: WorkroomEffortRaiseMode): WorkroomEffortRaiseReading;
}

export function createWorkroomEffortRaiseSetting(appDataDir: string): WorkroomEffortRaiseSettingStore {
  const path = join(appDataDir, WORKROOM_EFFORT_RAISE_SETTING_FILE);
  const read = (): WorkroomEffortRaiseReading => {
    const unreadable: WorkroomEffortRaiseReading = {mode: 'off', source: 'unreadable'};
    let stat;
    try { stat = lstatSync(path); }
    catch (error: any) { return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? {mode: 'on', source: 'default'} : unreadable; }
    try {
      // lstat, not stat: a symlink is refused, whatever it points at.
      if (!stat.isFile() || stat.size > MAX_BYTES) return unreadable;
      const text = readFileSync(path, 'utf8');
      if (Buffer.byteLength(text) > MAX_BYTES) return unreadable;
      const saved = JSON.parse(text);
      return saved?.version === 1 && isWorkroomEffortRaiseMode(saved.mode) ? {mode: saved.mode, source: 'file'} : unreadable;
    } catch { return unreadable; }
  };
  return {
    read,
    get: () => read().mode === 'on',
    setMode(mode) {
      if (!isWorkroomEffortRaiseMode(mode)) throw Error('「더 올리기」는 켬 또는 끔만 고를 수 있습니다.');
      mkdirSync(appDataDir, {recursive: true});
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({version: 1, mode, updatedAt: new Date().toISOString()}) + '\n', {mode: 0o600, flag: 'wx'});
        chmodSync(temp, 0o600); renameSync(temp, path);
      } catch (error) { rmSync(temp, {force: true}); throw error; }
      return read();
    },
  };
}

/** Reads without throwing: any failure is OFF (a level above high is never chosen on a guess). */
export function effortRaiseOn(store: Pick<WorkroomEffortRaiseSettingStore, 'get'> | undefined | null): boolean {
  try { return !!store?.get(); } catch { return false; }
}
