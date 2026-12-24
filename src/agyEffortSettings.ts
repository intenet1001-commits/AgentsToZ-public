import {closeSync, constants, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

/**
 * Antigravity (agy) has no session-only effort control in a running CLI. Its `/effort` picker changes the session's level
 * and also saves the model variant as the person's default: `"model": "Gemini 4 Neon (Medium)"` appears in
 * `~/.gemini/antigravity-cli/settings.json` (measured on agy 1.5.15, 2026-11-23, starting from a file with no `model`).
 * A running agy does not watch that file or write it again on exit, so putting `model` back right after the pick keeps
 * the person's default exactly as it was while the session stays at the new level (same measurement).
 *
 * This guard reads `model` before the picker and restores it after. Only that key is touched; any other key agy or the
 * person changed meanwhile is kept. When the file was absent before and only `model` was written, it is removed again.
 */
export const AGY_SETTINGS_MAX_BYTES = 1024 * 1024;

export interface AgySettingsSnapshot {existed: boolean; hasModel: boolean; model?: unknown; text: string | null}
export interface AgyEffortSettings {
  readonly path: string;
  reserve?(): (() => void) | null;
  /** The `model` key as it is now, or null when the file cannot be read or is not a JSON object (then nothing is typed). */
  snapshot(): AgySettingsSnapshot | null;
  /** Puts `model` back as `before` had it. Throws when it could not. */
  restore(before: AgySettingsSnapshot, expected?: {model:string;label:string;effort:string}): 'unchanged' | 'restored';
}

const activePickers = new Set<string>();
/** Native pickers in two Workrooms can write the same model preference. Run one at a time per settings file. */
export function reserveAgySettings(settings: AgyEffortSettings): (() => void) | null {
  if (activePickers.has(settings.path)) return null;
  const release=settings.reserve?.();
  if(settings.reserve&&!release)return null;
  activePickers.add(settings.path);
  let held=true;
  return () => {
    if(!held)return;
    held=false;
    activePickers.delete(settings.path);
    release?.();
  };
}

let nativeLock:{symbols:{flock(fd:number,operation:number):number}}|undefined;
/** The Workroom sidecar and independent macOS PTY hosts can share one settings
 * directory. Lock that directory without creating a preference or a stale lock file. */
function reserveMacAgyDirectory(path:string):(()=>void)|null {
  let fd:number|undefined;
  try{
    if(!nativeLock){
      const {dlopen,FFIType}=require('bun:ffi') as typeof import('bun:ffi');
      nativeLock=dlopen('/usr/lib/libSystem.B.dylib',{flock:{args:[FFIType.i32,FFIType.i32],returns:FFIType.i32}});
    }
    fd=openSync(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    const exclusiveNonblocking=2|4; // LOCK_EX | LOCK_NB (sys/file.h)
    if(nativeLock.symbols.flock(fd,exclusiveNonblocking)!==0){closeSync(fd);return null;}
    const owned=fd;
    return ()=>closeSync(owned);
  }catch{
    if(fd!==undefined)try{closeSync(fd);}catch{/* No acquired lock to release. */}
    return null;
  }
}

/** Where agy keeps its settings for this environment, or null when an override points it somewhere we do not know. */
export function agySettingsPath(env: Record<string, string | undefined>): string | null {
  if (env.ANTIGRAVITY_APP_DATA_DIR || env.ANTIGRAVITY_CONFIG_REL_DIR) return null;
  const home = env.HOME || homedir();
  return home ? join(home, '.gemini', 'antigravity-cli', 'settings.json') : null;
}

export interface AgySettingsFiles {
  read(path: string): string | null;
  write(path: string, text: string): void;
  remove(path: string): void;
}
const realFiles: AgySettingsFiles = {
  read(path) {
    if (!existsSync(path)) return null;
    if (statSync(path).size > AGY_SETTINGS_MAX_BYTES) throw Error('agy settings too large');
    return readFileSync(path, 'utf8');
  },
  write(path, text) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    let mode = 0o600;
    try { mode = statSync(path).mode & 0o777; } catch { /* new file */ }
    writeFileSync(temporary, text, {mode});
    renameSync(temporary, path);
  },
  remove: path => rmSync(path, {force: true}),
};

const object = (text: string | null): Record<string, unknown> | null => {
  if (text === null) return {};
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; }
};
/** Key order does not count: agy may write its keys in another order than the person's file had them. */
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
const same = (left: unknown, right: unknown) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

export function agyEffortSettings(path: string, files: AgySettingsFiles = realFiles): AgyEffortSettings {
  return {
    path,
    ...(files===realFiles&&process.platform==='darwin'?{reserve:()=>reserveMacAgyDirectory(path)}:{}),
    snapshot() {
      let text: string | null;
      try { text = files.read(path); } catch { return null; }
      const value = object(text);
      if (!value) return null;
      const hasModel = Object.hasOwn(value, 'model');
      return {existed: text !== null, hasModel, ...(hasModel ? {model: value.model} : {}), text};
    },
    restore(before,expected) {
      const text = files.read(path);
      const now = object(text);
      if (!now) throw Error('agy 설정 파일을 읽지 못해 기본 모델을 되돌리지 못했습니다.');
      const hasModel = Object.hasOwn(now, 'model');
      if (hasModel === before.hasModel && (!hasModel || same(now.model, before.model))) return 'unchanged';
      if(expected){
        const normalize=(value:string)=>value.toLowerCase().replace(/[\s()_-]+/g,' ').trim();
        const label=normalize(expected.label), id=normalize(expected.model), effort=normalize(expected.effort);
        const written=typeof now.model==='string'?normalize(now.model):'';
        if(![id,label.endsWith(' '+effort)?label:label+' '+effort,id.endsWith(' '+effort)?id:id+' '+effort].includes(written)){
          throw Error('Antigravity의 기본 모델에 다른 변경이 있어 기존 값을 덮어쓰지 않았습니다.');
        }
      }
      const {model: _picked, ...rest} = now;
      const next = before.hasModel ? {...rest, model: before.model} : rest;
      // Exactly the bytes it had when nothing else moved: the person's formatting stays.
      const beforeObject = object(before.text);
      if (beforeObject && same({...beforeObject, model: undefined}, {...next, model: undefined}) && before.text !== null) files.write(path, before.text);
      else if (!before.existed && Object.keys(next).length === 0) files.remove(path);
      else files.write(path, JSON.stringify(next, null, 2) + '\n');
      return 'restored';
    },
  };
}

/** The guard for an agy whose environment is `env`, or null when its settings file cannot be located. */
export function agyEffortSettingsFor(env: Record<string, string | undefined>): AgyEffortSettings | null {
  const path = agySettingsPath(env);
  return path ? agyEffortSettings(path) : null;
}
