import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  applyAutoChangeScope, AUTO_CHANGE_SCOPES, autoChangeScopeOtherSurfaces, autoChangeScopeWrites, AutoChangeScopeWriteError,
  readAutoChangeScope, type AutoChangeWrite,
} from '../src/autoChangeScope';
import {computerUseEffortSwitchFile} from '../src/computerUseEffortSwitch';
import {COMPUTER_USE_EFFORT_SETTING_FILE, createWorkroomEffortSetting, WORKROOM_EFFORT_SETTING_FILE} from '../src/workroomEffortSetting';
import {createWorkroomModelAutoSetting, WORKROOM_MODEL_AUTO_SETTING_FILE} from '../src/workroomModelAutoSetting';
import {WORKROOM_EFFORT_MODES} from '../src/workroomEffortMode';

const temp = () => mkdtempSync(join(tmpdir(), 'auto-change-scope-'));

test('reads every mode × model switch pair as one scope', () => {
  const expected = {auto: {on: 'model-effort', off: 'effort'}, recommend: {on: 'recommend', off: 'recommend'}, off: {on: 'off', off: 'off'}} as const;
  for (const mode of WORKROOM_EFFORT_MODES) for (const modelAuto of ['on', 'off'] as const) {
    expect(readAutoChangeScope({mode, modelAuto})).toEqual({scope: expected[mode][modelAuto]});
  }
  expect(readAutoChangeScope({mode: 'auto', modelAuto: true})).toEqual({scope: 'model-effort'});
  expect(readAutoChangeScope({mode: 'auto', modelAuto: null})).toEqual({scope: 'effort'});
  expect(readAutoChangeScope({mode: 'auto', modeUnreadable: true, modelAuto: 'on'})).toEqual({scope: 'off', unreadable: true});
  expect(readAutoChangeScope({mode: 'wide', modelAuto: 'on'})).toEqual({scope: 'off', unreadable: true});
});

test('plans the 4 targets × 3 modes × 2 switch states narrowing first and without no-op writes', () => {
  const mode = (m: string): AutoChangeWrite => ({kind: 'mode', surface: 'cli', mode: m as never});
  const model = (m: 'on' | 'off'): AutoChangeWrite => ({kind: 'model', mode: m});
  for (const current of WORKROOM_EFFORT_MODES) for (const modelAuto of ['on', 'off'] as const) {
    const plan = (next: typeof AUTO_CHANGE_SCOPES[number]) => autoChangeScopeWrites('cli', {mode: current, modelAuto}, next);
    expect(plan('off')).toEqual(current === 'off' ? [] : [mode('off')]);
    expect(plan('recommend')).toEqual(current === 'recommend' ? [] : [mode('recommend')]);
    // → 에포트만: model off FIRST, then mode auto.
    expect(plan('effort')).toEqual([...(modelAuto === 'on' ? [model('off')] : []), ...(current === 'auto' ? [] : [mode('auto')])]);
    // → 모델+에포트: mode auto FIRST, then model on.
    expect(plan('model-effort')).toEqual([...(current === 'auto' ? [] : [mode('auto')]), ...(modelAuto === 'on' ? [] : [model('on')])]);
  }
  // A model switch that could not be read is written whenever the target needs a value (narrowing first still).
  expect(autoChangeScopeWrites('cli', {mode: 'auto', modelAuto: undefined}, 'effort')).toEqual([model('off')]);
  expect(autoChangeScopeWrites('cli', {mode: 'off', modelAuto: undefined}, 'effort')).toEqual([model('off'), mode('auto')]);
  expect(autoChangeScopeWrites('cli', {mode: 'off', modelAuto: undefined}, 'model-effort')).toEqual([mode('auto'), model('on')]);
  expect(autoChangeScopeWrites('cli', {mode: 'auto', modelAuto: undefined}, 'recommend')).toEqual([mode('recommend')]);
  // An unreadable mode is always written, even when the target matches what it might have said.
  expect(autoChangeScopeWrites('desktop', {mode: 'off', unreadable: true, modelAuto: 'off'}, 'off'))
    .toEqual([{kind: 'mode', surface: 'desktop', mode: 'off'}]);
  expect(() => autoChangeScopeWrites('cli', {mode: 'auto', modelAuto: 'off'}, 'wide' as never)).toThrow('범위');
});

test('a model write asks first when another surface is in auto (the model switch is the whole Mac)', () => {
  const widen = autoChangeScopeWrites('cli', {mode: 'auto', modelAuto: 'off'}, 'model-effort');
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: 'auto'}})).toEqual(['desktop']);
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: 'recommend'}})).toEqual([]);
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: 'off', unreadable: true}})).toEqual([]);
  const narrow = autoChangeScopeWrites('desktop', {mode: 'auto', modelAuto: 'on'}, 'effort');
  expect(autoChangeScopeOtherSurfaces('desktop', narrow, {cli: {mode: 'auto'}})).toEqual(['cli']);
  const modeOnly = autoChangeScopeWrites('desktop', {mode: 'auto', modelAuto: 'on'}, 'off');
  expect(autoChangeScopeOtherSurfaces('desktop', modeOnly, {cli: {mode: 'auto'}})).toEqual([]);
});

test('a model write also asks while the other surface is still loading or its read failed (review E-6)', () => {
  // Run Tools passes each surface's state as it stands: mode null until its read answers, and still null after a read that threw.
  const widen = autoChangeScopeWrites('cli', {mode: 'auto', modelAuto: 'off'}, 'model-effort');
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: null, unreadable: false}})).toEqual(['desktop']);
  expect(autoChangeScopeOtherSurfaces('cli', widen, {})).toEqual(['desktop']);
  const narrow = autoChangeScopeWrites('desktop', {mode: 'auto', modelAuto: 'on'}, 'effort');
  expect(autoChangeScopeOtherSurfaces('desktop', narrow, {cli: {mode: null}})).toEqual(['cli']);
  // Known non-auto modes, and a surface the host reports unreadable (it runs as off), still need no question.
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: 'off'}})).toEqual([]);
  expect(autoChangeScopeOtherSurfaces('cli', widen, {desktop: {mode: null, unreadable: true}})).toEqual([]);
});

test('sends each write once in order and stops at the first failure without a retry', async () => {
  const calls: string[] = [];
  const writers = (failOn?: string) => ({
    mode: async (surface: string, mode: string) => { calls.push(`${surface}:${mode}`); if (failOn === mode) throw Error('저장 실패'); return mode as never; },
    model: async (mode: 'on' | 'off') => { calls.push(`model:${mode}`); if (failOn === 'model') throw Error('모델 저장 실패'); return mode; },
  });
  const widen = autoChangeScopeWrites('desktop', {mode: 'recommend', modelAuto: 'off'}, 'model-effort');
  expect(await applyAutoChangeScope(widen, writers())).toEqual(widen);
  expect(calls).toEqual(['desktop:auto', 'model:on']);

  calls.length = 0;
  const narrow = autoChangeScopeWrites('cli', {mode: 'off', modelAuto: 'on'}, 'effort');
  const failure = await applyAutoChangeScope(narrow, writers('model')).catch(error => error);
  expect(failure).toBeInstanceOf(AutoChangeScopeWriteError);
  expect(failure.applied).toEqual([]);
  expect(failure.failed).toEqual({kind: 'model', mode: 'off'});
  expect(calls).toEqual(['model:off']); // the mode write that would widen is never sent

  calls.length = 0;
  const confirmFailure = await applyAutoChangeScope(widen, {...writers(), model: async () => 'off'}).catch(error => error);
  expect(confirmFailure.message).toContain('확인하지 못했습니다');
  expect(confirmFailure.applied).toEqual([{kind: 'mode', surface: 'desktop', mode: 'auto'}]);
});

test('missing files read as 모델·에포트 (owner 2026-12-21) and damaged files keep their existing meaning', () => {
  const dir = temp();
  try {
    const cli = createWorkroomEffortSetting(dir), model = createWorkroomModelAutoSetting(dir);
    const desktop = computerUseEffortSwitchFile(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE)).read();
    expect(readAutoChangeScope({mode: cli.getMode!(), modelAuto: model.getMode()})).toEqual({scope: 'model-effort'});
    expect(readAutoChangeScope({mode: desktop.mode, modeUnreadable: desktop.unreadable, modelAuto: model.getMode()})).toEqual({scope: 'model-effort'});

    writeFileSync(join(dir, WORKROOM_MODEL_AUTO_SETTING_FILE), '{broken');
    expect(readAutoChangeScope({mode: cli.getMode!(), modelAuto: model.getMode()})).toEqual({scope: 'effort'});

    writeFileSync(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE), '{broken');
    const damaged = computerUseEffortSwitchFile(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE)).read();
    expect(readAutoChangeScope({mode: damaged.mode, modeUnreadable: damaged.unreadable, modelAuto: 'on'})).toEqual({scope: 'off', unreadable: true});
    // A v2 desktop file with an extra key is unreadable on the current host — the reason no key is added.
    writeFileSync(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE), JSON.stringify({schemaVersion: 2, mode: 'auto', changedAt: 1, scope: 'model-effort'}));
    expect(computerUseEffortSwitchFile(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE)).read().unreadable).toBe(true);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the files it writes are the bytes the existing writers write, read the same way by an older host', async () => {
  const dir = temp(), reference = temp();
  try {
    const cli = createWorkroomEffortSetting(dir), model = createWorkroomModelAutoSetting(dir);
    const desktop = computerUseEffortSwitchFile(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE), () => 42);
    const writers = {
      mode: async (surface: 'cli' | 'desktop', mode: 'auto' | 'recommend' | 'off') => {
        if (surface === 'cli') return cli.setMode!(mode);
        desktop.writeMode!(mode); return mode;
      },
      model: async (mode: 'on' | 'off') => model.setMode(mode),
    };
    await applyAutoChangeScope(autoChangeScopeWrites('cli', {mode: 'off', modelAuto: 'off'}, 'model-effort'), writers);
    await applyAutoChangeScope(autoChangeScopeWrites('desktop', {mode: 'off', modelAuto: 'on'}, 'recommend'), writers);

    createWorkroomEffortSetting(reference).setMode!('auto');
    createWorkroomModelAutoSetting(reference).setMode('on');
    computerUseEffortSwitchFile(join(reference, COMPUTER_USE_EFFORT_SETTING_FILE), () => 42).writeMode!('recommend');
    const shape = (folder: string, file: string) => {
      const value = JSON.parse(readFileSync(join(folder, file), 'utf8'));
      return {...value, ...('updatedAt' in value ? {updatedAt: typeof value.updatedAt} : {})};
    };
    for (const file of [WORKROOM_EFFORT_SETTING_FILE, WORKROOM_MODEL_AUTO_SETTING_FILE, COMPUTER_USE_EFFORT_SETTING_FILE]) {
      expect(shape(dir, file)).toEqual(shape(reference, file));
    }
    expect(readFileSync(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE), 'utf8')).toBe(readFileSync(join(reference, COMPUTER_USE_EFFORT_SETTING_FILE), 'utf8'));
    // The older host's readers see the same meaning.
    expect(createWorkroomEffortSetting(dir).getMode!()).toBe('auto');
    expect(createWorkroomModelAutoSetting(dir).get()).toBe(true);
    expect(computerUseEffortSwitchFile(join(dir, COMPUTER_USE_EFFORT_SETTING_FILE)).read()).toEqual({enabled: false, unreadable: false, mode: 'recommend'});
  } finally { rmSync(dir, {recursive: true, force: true}); rmSync(reference, {recursive: true, force: true}); }
});
