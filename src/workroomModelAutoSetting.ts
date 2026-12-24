import {randomUUID} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {MODEL_AUTO_PATH, type ModelAutoMode} from './workroomModelAutoProtocol';

/**
 * 「모델 자동」 — the per-Mac switch that lets effort auto also change the MODEL of a running CLI session
 * (Claude Sonnet↔Opus, Claude-on-agy, Hermes sibling models, the Codex launch/Live pair). `<appData>/workroom-model-auto.json`,
 * next to workroom-effort-auto.json. **No file yet means ON** (owner, 2026-12-21: model and effort change automatically by
 * default); a saved `off` is kept, and an unreadable or damaged file means OFF (a model is never changed on a guess). Before
 * 2026-12-01 a model change rode on effort auto alone; the owner asked for it to be a choice of its own, then for it to start on.
 * It is read on every decision (a second sidecar, an external-window wrapper and a typed-terminal shim on the same data
 * folder see a change at once). It never touches the person's global AI settings; the changes it allows stay session-only.
 */
export {MODEL_AUTO_PATH};
export const WORKROOM_MODEL_AUTO_SETTING_FILE = 'workroom-model-auto.json';
/** What a Mac that never chose uses. */
export const MODEL_AUTO_DEFAULT: ModelAutoMode = 'on';
const MAX_BYTES = 4_096;

export interface WorkroomModelAutoSettingStore {
  /** true only when the file says `mode:'on'`. */
  get(): boolean;
  getMode(): ModelAutoMode;
  /** Persists (0600, temp file + rename) and returns the mode. */
  setMode(mode: ModelAutoMode): ModelAutoMode;
}

export function createWorkroomModelAutoSetting(appDataDir: string): WorkroomModelAutoSettingStore {
  const path = join(appDataDir, WORKROOM_MODEL_AUTO_SETTING_FILE);
  const getMode = (): ModelAutoMode => {
    try {
      let stat;
      try { stat = lstatSync(path); } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT' ? MODEL_AUTO_DEFAULT : 'off';
      }
      if (!stat.isFile() || stat.size > MAX_BYTES) return 'off';
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      return saved?.version === 1 && saved.mode === 'on' ? 'on' : 'off';
    } catch { return 'off'; }
  };
  return {
    getMode,
    get: () => getMode() === 'on',
    setMode(mode) {
      if (mode !== 'on' && mode !== 'off') throw Error('모델 자동은 켬 또는 끔만 고를 수 있습니다.');
      mkdirSync(appDataDir, {recursive: true});
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({version: 1, mode, updatedAt: new Date().toISOString()}) + '\n', {mode: 0o600, flag: 'wx'});
        chmodSync(temp, 0o600); renameSync(temp, path);
      } catch (error) { rmSync(temp, {force: true}); throw error; }
      return mode;
    },
  };
}

/** Reads without throwing: any failure is OFF (a model is never changed on a guess). */
export function modelAutoOn(store: Pick<WorkroomModelAutoSettingStore, 'get'> | undefined | null): boolean {
  try { return !!store?.get(); } catch { return false; }
}

/** `/api/agent-runtime/model-auto` (runtime capability, this device's app only): `{}` reads, `{mode}` changes. */
export function handleModelAutoRequest(body: unknown, store: WorkroomModelAutoSettingStore): {mode: ModelAutoMode; default: ModelAutoMode} {
  const r = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  if (!r || Object.keys(r).some(key => key !== 'mode') || r.mode !== undefined && r.mode !== 'on' && r.mode !== 'off')
    throw Error('모델 자동 요청이 올바르지 않습니다.');
  const mode = r.mode === undefined ? store.getMode() : store.setMode(r.mode as ModelAutoMode);
  return {mode, default: MODEL_AUTO_DEFAULT};
}
