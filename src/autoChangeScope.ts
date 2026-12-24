import {isWorkroomEffortMode,type WorkroomEffortMode} from './workroomEffortMode';
import type {ModelAutoMode} from './workroomModelAutoProtocol';

/**
 * 「자동 변경 범위」 (owner decision 2026-12-05): the one choice a person makes per surface — 끔 · 추천만 · 에포트만 · 모델+에포트.
 * It is not a new file. It sits on the two files that already exist, so an older host reads the same meaning:
 *
 * | scope        | that surface's mode file                                   | workroom-model-auto.json (whole Mac) |
 * |--------------|------------------------------------------------------------|--------------------------------------|
 * | off          | off                                                        | untouched                            |
 * | recommend    | recommend                                                  | untouched                            |
 * | effort       | auto                                                       | off                                  |
 * | model-effort | auto                                                       | on                                   |
 *
 * The CLI surface's mode is workroom-effort-auto.json, the desktop (app) surface's is computer-use-effort.json. No key is
 * added to either: a v2 desktop file with a fourth key reads as unreadable (off) on the current host.
 *
 * Writes go narrowing first, so no instant between the two files is wider than what the person chose: → effort writes
 * model off and then mode auto; → model-effort writes mode auto and then model on; → off/recommend writes the mode only.
 * Each write is sent once and never retried; the first failure stops the rest. Browser-safe (no node imports).
 */
export const AUTO_CHANGE_SCOPES = ['off', 'recommend', 'effort', 'model-effort'] as const;
export type AutoChangeScope = typeof AUTO_CHANGE_SCOPES[number];
export type AutoChangeSurface = 'cli' | 'desktop';
export const AUTO_CHANGE_SURFACES: readonly AutoChangeSurface[] = ['cli', 'desktop'];

export function isAutoChangeScope(value: unknown): value is AutoChangeScope {
  return (AUTO_CHANGE_SCOPES as readonly unknown[]).includes(value);
}

export interface AutoChangeScopeView {
  scope: AutoChangeScope;
  /** The surface's mode could not be read. Shown as 「끔(읽기 실패)」; nothing runs automatically. */
  unreadable?: true;
}

/**
 * The surface's mode and the Mac-wide model switch → the scope a person sees. `modeUnreadable` is only ever set for the
 * desktop surface: that store reports a damaged file as unreadable (off). The CLI store reads a damaged file as auto (its
 * existing default), so the CLI never reports unreadable here. A model switch that cannot be read is off (the existing rule).
 */
export function readAutoChangeScope(input: {
  mode: unknown;
  modeUnreadable?: boolean;
  modelAuto: ModelAutoMode | boolean | null | undefined;
}): AutoChangeScopeView {
  if (input.modeUnreadable || !isWorkroomEffortMode(input.mode)) return {scope: 'off', unreadable: true};
  if (input.mode !== 'auto') return {scope: input.mode};
  return {scope: input.modelAuto === 'on' || input.modelAuto === true ? 'model-effort' : 'effort'};
}

export type AutoChangeWrite =
  | {kind: 'mode'; surface: AutoChangeSurface; mode: WorkroomEffortMode}
  | {kind: 'model'; mode: ModelAutoMode};

export interface AutoChangeCurrent {
  /** The surface's current mode; undefined or `unreadable` means it is written whatever the target. */
  mode: WorkroomEffortMode | undefined;
  unreadable?: boolean;
  /** The Mac-wide model switch; undefined (the read failed) means it is written whenever the target needs a value. */
  modelAuto: ModelAutoMode | undefined;
}

/** The ordered writes from the current state to `next`, narrowing first. Writes that would not change anything are left out. */
export function autoChangeScopeWrites(surface: AutoChangeSurface, current: AutoChangeCurrent, next: AutoChangeScope): AutoChangeWrite[] {
  if (!isAutoChangeScope(next)) throw Error('자동 변경 범위를 확인하세요.');
  const modeKnown = !current.unreadable && isWorkroomEffortMode(current.mode);
  const writeMode = (mode: WorkroomEffortMode): AutoChangeWrite[] =>
    modeKnown && current.mode === mode ? [] : [{kind: 'mode', surface, mode}];
  if (next === 'off' || next === 'recommend') return writeMode(next);
  if (next === 'effort') return [...(current.modelAuto === 'off' ? [] : [{kind: 'model', mode: 'off'} as const]), ...writeMode('auto')];
  return [...writeMode('auto'), ...(current.modelAuto === 'on' ? [] : [{kind: 'model', mode: 'on'} as const])];
}

/**
 * The model switch is the whole Mac's. When a plan writes it, every OTHER surface whose mode is auto changes too (its
 * 「에포트만」 becomes 「모델+에포트」 or the reverse). Those surfaces are returned so the screen asks before it writes (D3).
 * A surface whose mode is not known yet (still loading, or its read failed) may be auto — a missing file is Auto ON — so
 * it is asked about too (review E-6). Only a surface the host reports unreadable is left out: that one runs as off.
 */
export function autoChangeScopeOtherSurfaces(
  surface: AutoChangeSurface,
  writes: readonly AutoChangeWrite[],
  modes: Partial<Record<AutoChangeSurface, {mode: unknown; unreadable?: boolean}>>,
): AutoChangeSurface[] {
  if (!writes.some(write => write.kind === 'model')) return [];
  return AUTO_CHANGE_SURFACES.filter(other => other !== surface && !modes[other]?.unreadable
    && (modes[other]?.mode === 'auto' || !isWorkroomEffortMode(modes[other]?.mode)));
}

export interface AutoChangeWriters {
  mode(surface: AutoChangeSurface, mode: WorkroomEffortMode): Promise<WorkroomEffortMode>;
  model(mode: ModelAutoMode): Promise<ModelAutoMode>;
}

export class AutoChangeScopeWriteError extends Error {
  constructor(message: string, readonly applied: readonly AutoChangeWrite[], readonly failed: AutoChangeWrite) { super(message); }
}

/**
 * Sends the planned writes in order, each once. The first failure stops the rest (no retry) and is thrown with what was
 * already applied: narrowing first means the stop leaves a state no wider than either the old or the chosen scope.
 */
export async function applyAutoChangeScope(writes: readonly AutoChangeWrite[], writers: AutoChangeWriters): Promise<AutoChangeWrite[]> {
  const applied: AutoChangeWrite[] = [];
  for (const write of writes) {
    try {
      const observed = write.kind === 'mode' ? await writers.mode(write.surface, write.mode) : await writers.model(write.mode);
      if (observed !== write.mode) throw Error('자동 변경 범위 저장을 확인하지 못했습니다.');
    } catch (error) {
      throw new AutoChangeScopeWriteError(error instanceof Error ? error.message : String(error), applied, write);
    }
    applied.push(write);
  }
  return applied;
}
