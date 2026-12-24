import {randomUUID} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isWorkroomEffortMode,isWorkroomEffortRaiseMode,type DesktopEffortMode,type WorkroomEffortMode,type WorkroomEffortRaiseMode} from './workroomEffortMode';
import {computerUseEffortSwitchFile} from './computerUseEffortSwitch';

/**
 * The shared auto/recommend/off Workroom preference (auto by default) is owned by the Mac whose
 * CLIs run: `<appData>/workroom-effort-auto.json`. This Mac's main window, popouts and dev web share it, and starts that
 * reach this Mac from a phone or the LAN page follow it — no phone wire key and no capability-list slot. A start from
 * another community device follows it only through the signed Control link and that device's admitted policy
 * (src/communityWorkroomEffort.ts); without the link that start gets no automatic effort. It is read on every use (a second sidecar on the same data folder sees a change at once).
 */
export const WORKROOM_EFFORT_SETTING_FILE = 'workroom-effort-auto.json';
export const DESKTOP_EFFORT_SETTING_FILE = 'desktop-effort-advice.json';
/** The same name api-server.ts gives the computer-use effort switch store. */
export const COMPUTER_USE_EFFORT_SETTING_FILE = 'computer-use-effort.json';
const MAX_BYTES = 4_096;

export interface WorkroomEffortSettingStore {
  /** Legacy boolean view: true only in auto mode. Missing or damaged settings default to auto. */
  get(): boolean;
  /** Persists the choice (0600, temp file + rename) and returns it. */
  set(auto: boolean): boolean;
  getMode?(): WorkroomEffortMode;
  setMode?(mode: WorkroomEffortMode): WorkroomEffortMode;
  getDesktopMode?(): DesktopEffortMode;
  setDesktopMode?(mode: DesktopEffortMode): DesktopEffortMode;
}

export function createWorkroomEffortSetting(appDataDir: string): WorkroomEffortSettingStore {
  const path = join(appDataDir, WORKROOM_EFFORT_SETTING_FILE);
  const getMode = (): WorkroomEffortMode => {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > MAX_BYTES) return 'auto';
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      if (saved?.version === 2 && isWorkroomEffortMode(saved.mode)) return saved.mode;
      return saved?.version === 1 && typeof saved.auto === 'boolean' ? (saved.auto ? 'auto' : 'off') : 'auto';
    } catch { return 'auto'; }
  };
  const write = (value: object, destination = path) => {
    mkdirSync(appDataDir, {recursive: true});
    const temp = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({...value, updatedAt: new Date().toISOString()}) + '\n', {mode: 0o600, flag: 'wx'});
      chmodSync(temp, 0o600); renameSync(temp, destination);
    } catch (error) { rmSync(temp, {force: true}); throw error; }
  };
  return {
    getMode,
    getDesktopMode() {
      try {
        const desktopPath = join(appDataDir,DESKTOP_EFFORT_SETTING_FILE), stat = lstatSync(desktopPath);
        if (!stat.isFile() || stat.size > MAX_BYTES) return 'recommend';
        const saved = JSON.parse(readFileSync(desktopPath,'utf8'));
        return saved?.version === 1 && (saved.mode==='recommend'||saved.mode==='off') ? saved.mode : 'recommend';
      } catch {return 'recommend';}
    },
    setDesktopMode(mode) {
      if (mode!=='recommend' && mode!=='off') throw Error('이전 앱 에포트 경로는 추천 또는 OFF만 선택할 수 있습니다.');
      write({version:1,mode},join(appDataDir,DESKTOP_EFFORT_SETTING_FILE));return mode;
    },
    setMode(mode) { if (!isWorkroomEffortMode(mode)) throw Error('워크룸 에포트 모드를 확인하세요.'); write({version: 2, mode}); return mode; },
    get() { return getMode() === 'auto'; },
    set(auto) {
      write({version: 1, auto});
      return auto;
    },
  };
}

/** The desktop mode and the management route read the same preference. A grant is checked at execution. */
export function projectEffortAdviceContext(appDataDir: string) {
  const setting=createWorkroomEffortSetting(appDataDir);
  const desktop=computerUseEffortSwitchFile(join(appDataDir,COMPUTER_USE_EFFORT_SETTING_FILE)).read();
  const desktopMode=desktop.mode??(desktop.enabled?'auto':'off');
  return {cliMode:setting.getMode!(),desktopMode,desktopControl:'computer-use' as const,
    computerUseEffort:desktop.enabled?'on' as const:'off' as const,scope:'this-execution-host' as const};
}

/** The local `effort` operation on the terminals route: read the setting and session records, or change the setting. */
export interface WorkroomEffortRequest {operation: 'effort'; set?: boolean; mode?: WorkroomEffortMode; effortModes?: true; desktopEffortModes?: true; desktopMode?: DesktopEffortMode; sessionIds?: string[];
  /** 「더 올리기」 (src/workroomEffortRaiseSetting.ts): `effortRaise` asks for its state in the answer; `raise` changes it and
   *  is accepted only with that flag, on its own (never together with another change). */
  effortRaise?: true; raise?: WorkroomEffortRaiseMode}
export const isWorkroomEffortOperation = (value: unknown) =>
  !!value && typeof value === 'object' && !Array.isArray(value) && (value as {operation?: unknown}).operation === 'effort';
export const WORKROOM_EFFORT_MAX_SESSION_IDS = 24;

export function normalizeWorkroomEffortRequest(value: unknown): WorkroomEffortRequest {
  const fail = (): never => { throw new Error('에포트 자동 요청이 올바르지 않습니다.'); };
  if (!isWorkroomEffortOperation(value)) return fail();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some(key => !['operation', 'requestId', 'set', 'mode', 'effortModes', 'desktopEffortModes', 'desktopMode', 'sessionIds', 'effortRaise', 'raise'].includes(key))) return fail();
  if (r.requestId !== undefined && (typeof r.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(r.requestId))) return fail();
  if (r.set !== undefined && typeof r.set !== 'boolean') return fail();
  if (r.effortModes !== undefined && r.effortModes !== true || r.mode !== undefined && (!isWorkroomEffortMode(r.mode) || r.effortModes !== true || r.set !== undefined)) return fail();
  if (r.desktopEffortModes !== undefined && r.desktopEffortModes !== true
    || r.desktopMode !== undefined && ((r.desktopMode!=='recommend' && r.desktopMode!=='off') || r.desktopEffortModes !== true)
    || r.desktopEffortModes && (r.set !== undefined || r.mode !== undefined || r.effortModes !== undefined || r.sessionIds !== undefined)) return fail();
  if (r.effortRaise !== undefined && (r.effortRaise !== true || r.desktopEffortModes !== undefined)
    || r.raise !== undefined && (!isWorkroomEffortRaiseMode(r.raise) || r.effortRaise !== true || r.set !== undefined || r.mode !== undefined)) return fail();
  if (r.sessionIds !== undefined && (!Array.isArray(r.sessionIds) || r.sessionIds.length > WORKROOM_EFFORT_MAX_SESSION_IDS
    || !r.sessionIds.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{8,160}$/.test(id)))) return fail();
  return {operation: 'effort', ...(r.set !== undefined ? {set: r.set as boolean} : {}), ...(r.mode !== undefined ? {mode: r.mode as WorkroomEffortMode} : {}), ...(r.effortModes ? {effortModes: true} : {}), ...(r.desktopEffortModes ? {desktopEffortModes:true} : {}), ...(r.desktopMode !== undefined ? {desktopMode:r.desktopMode as DesktopEffortMode} : {}), ...(r.sessionIds !== undefined ? {sessionIds: [...r.sessionIds as string[]]} : {}),
    ...(r.effortRaise ? {effortRaise: true} : {}), ...(r.raise !== undefined ? {raise: r.raise as WorkroomEffortRaiseMode} : {})};
}
