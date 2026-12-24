/**
 * 「에포트 자동」 is a host-owned, per-Mac setting (default ON): the Mac whose CLIs run decides, so starts from this
 * Mac's windows, a phone, the LAN page or another community device all follow it. It is changed only through the
 * local `effort` operation — no phone wire key, no capability-list slot.
 */
import {afterEach, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync, symlinkSync, lstatSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {normalizeAiTerminalRequest} from '../src/aiTerminalProtocol';
import {COMPUTER_USE_EFFORT_SETTING_FILE,DESKTOP_EFFORT_SETTING_FILE,projectEffortAdviceContext} from '../src/workroomEffortSetting';
import {computerUseEffortSwitchFile} from '../src/computerUseEffortSwitch';
import {AiTerminalService} from '../src/aiTerminalService';
import {WORKROOM_EFFORT_SETTING_FILE, createWorkroomEffortSetting, isWorkroomEffortOperation, normalizeWorkroomEffortRequest} from '../src/workroomEffortSetting';
import {WORKROOM_EFFORT_RAISE_SETTING_FILE, createWorkroomEffortRaiseSetting, effortRaiseOn} from '../src/workroomEffortRaiseSetting';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'effort-setting-')); dirs.push(dir); return dir; };

test('absent → ON (the user decision of 2026-10-16); a choice persists 0600 through an atomic rename', () => {
  const dir = temp(), setting = createWorkroomEffortSetting(dir);
  expect(setting.get()).toBe(true);
  expect(setting.set(false)).toBe(false);
  expect(setting.get()).toBe(false);
  const path = join(dir, WORKROOM_EFFORT_SETTING_FILE);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  expect(saved).toMatchObject({version: 1, auto: false});
  expect(typeof saved.updatedAt).toBe('string');
  expect(readdirSync(dir)).toEqual([WORKROOM_EFFORT_SETTING_FILE]); // no temp file left behind
  // Another process (a second sidecar on the same data folder) sees the same value: it is read, not cached.
  expect(createWorkroomEffortSetting(dir).get()).toBe(false);
  setting.set(true);
  expect(createWorkroomEffortSetting(dir).get()).toBe(true);
});

test('a damaged or foreign file falls back to the default ON, and a symlink is not followed', () => {
  const dir = temp(), path = join(dir, WORKROOM_EFFORT_SETTING_FILE), setting = createWorkroomEffortSetting(dir);
  writeFileSync(path, 'not json');
  expect(setting.get()).toBe(true);
  writeFileSync(path, JSON.stringify({version: 2, auto: false}));
  expect(setting.get()).toBe(true);
  rmSync(path);
  const elsewhere = join(dir, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({version: 1, auto: false}));
  symlinkSync(elsewhere, path);
  expect(setting.get()).toBe(true);
});

test('strict local request shape', () => {
  expect(isWorkroomEffortOperation({operation: 'effort'})).toBe(true);
  expect(isWorkroomEffortOperation({operation: 'list'})).toBe(false);
  expect(normalizeWorkroomEffortRequest({operation: 'effort'})).toEqual({operation: 'effort'});
  expect(normalizeWorkroomEffortRequest({operation: 'effort', requestId: 'request-1234', set: false, sessionIds: ['session-1234']})).toEqual({operation: 'effort', set: false, sessionIds: ['session-1234']});
  for (const bad of [{operation: 'effort', set: 'false'}, {operation: 'effort', auto: true}, {operation: 'effort', sessionIds: 'x'},
    {operation: 'effort', sessionIds: Array.from({length: 25}, (_, i) => `session-${1000 + i}`)}, {operation: 'effort', sessionIds: ['../etc']}, {operation: 'effort', requestId: 'x'}])
    expect(() => normalizeWorkroomEffortRequest(bad)).toThrow();
  // Phones, the relay, the LAN page and community devices go through the terminal-v1 normalizer: it never parses `effort`.
  expect(() => normalizeAiTerminalRequest({operation: 'effort', requestId: 'request-1234'})).toThrow();
});

test('the service answers the local operation and refuses any remote authority or community owner', async () => {
  const dir = temp(), setting = createWorkroomEffortSetting(dir);
  const service = new AiTerminalService({resolveTarget: async () => ({cwd: dir}), executable: () => null, effortAuto: setting, activitySampler: false});
  try {
    expect(await service.performEffort({operation: 'effort'})).toEqual({effort: {auto: true, sessions: []}});
    expect(await service.performEffort({operation: 'effort', set: false})).toEqual({effort: {auto: false, sessions: []}});
    expect(setting.get()).toBe(false);
    await expect(service.performEffort({operation: 'effort', set: true}, {owner: 'internet:phone', targets: new Set()})).rejects.toThrow('이 Mac');
    await expect(service.performEffort({operation: 'effort', set: true}, undefined, {receiptOwner: 'community:other-mac'})).rejects.toThrow('이 Mac');
    expect(setting.get()).toBe(false);
  } finally { await service.shutdown(); }
});

test('a host without the setting never runs auto and says it cannot change it', async () => {
  const dir = temp();
  const service = new AiTerminalService({resolveTarget: async () => ({cwd: dir}), executable: () => null, activitySampler: false});
  try {
    expect(await service.performEffort({operation: 'effort'})).toEqual({effort: {auto: false, sessions: []}});
    await expect(service.performEffort({operation: 'effort', set: true})).rejects.toThrow();
    expect((await service.performEffort({operation:'effort',desktopEffortModes:true})).effort.desktopMode).toBeUndefined();
    await expect(service.performEffort({operation:'effort',desktopEffortModes:true,desktopMode:'off'})).rejects.toThrow('앱을 업데이트');
  } finally { await service.shutdown(); }
});

test('three host-wide modes persist, migrate the old explicit choice and default to automatic selection',()=>{
 const dir=temp(),setting=createWorkroomEffortSetting(dir),other=createWorkroomEffortSetting(dir);
 expect(setting.getMode!()).toBe('auto');
 setting.set(false);expect(other.getMode!()).toBe('off');
 for(const mode of ['auto','recommend','off'] as const){setting.setMode!(mode);expect(other.getMode!()).toBe(mode);expect(other.get()).toBe(mode==='auto');expect(statSync(join(dir,WORKROOM_EFFORT_SETTING_FILE)).mode&0o777).toBe(0o600);}
 expect(JSON.parse(readFileSync(join(dir,WORKROOM_EFFORT_SETTING_FILE),'utf8'))).toMatchObject({version:2,mode:'off'});
});
test('the mode protocol is explicit and rejects mixed, unknown and legacy-only writes',()=>{
 for(const mode of ['auto','recommend','off'])expect(normalizeWorkroomEffortRequest({operation:'effort',effortModes:true,mode})).toEqual({operation:'effort',effortModes:true,mode} as never);
 for(const input of [{mode:'auto'},{effortModes:true,mode:'invalid'},{effortModes:true,mode:'off',set:false},{effortModes:false}])expect(()=>normalizeWorkroomEffortRequest({operation:'effort',...input})).toThrow();
});

test('desktop recommendation and off persist independently of every legacy and current CLI write',()=>{
 const dir=temp(),a=createWorkroomEffortSetting(dir),b=createWorkroomEffortSetting(dir);
 expect(projectEffortAdviceContext(dir)).toEqual({cliMode:'auto',desktopMode:'auto',desktopControl:'computer-use',computerUseEffort:'on',scope:'this-execution-host'});
 a.setDesktopMode!('off');
 const path=join(dir,DESKTOP_EFFORT_SETTING_FILE),saved=readFileSync(path,'utf8');
 for(const mode of ['auto','recommend','off'] as const){a.setMode!(mode);expect(b.getDesktopMode!()).toBe('off');expect(readFileSync(path,'utf8')).toBe(saved);}
 a.set(true);expect(b.getDesktopMode!()).toBe('off');
 a.setDesktopMode!('recommend');expect(b.getMode!()).toBe('auto');
 expect(statSync(path).mode&0o777).toBe(0o600);
 expect(()=>a.setDesktopMode!('auto' as never)).toThrow('추천 또는 OFF');
 expect(b.getDesktopMode!()).toBe('recommend');
});

test('recall advice reports the saved computer-use effort switch read-only: missing is on, off and unreadable are off',()=>{
 const dir=temp(),path=join(dir,COMPUTER_USE_EFFORT_SETTING_FILE),switchFile=computerUseEffortSwitchFile(path,()=>1);
 const advice=()=>projectEffortAdviceContext(dir);
 // Nobody chose yet: on by default (owner, 2026-11-14). Reading never creates the file.
 expect(advice().computerUseEffort).toBe('on');expect(readdirSync(dir)).toEqual([]);
 switchFile.write(false);const saved=readFileSync(path,'utf8');
 expect(advice().computerUseEffort).toBe('off');expect(readFileSync(path,'utf8')).toBe(saved);
 switchFile.write(true);expect(advice().computerUseEffort).toBe('on');
 // Damaged, foreign or oversized content is off (fail-closed), like the runtime.
 for(const text of ['{','{"schemaVersion":1,"enabled":"yes","changedAt":1}',JSON.stringify({schemaVersion:1,enabled:true,changedAt:1,extra:1}),`{"schemaVersion":1,"enabled":true,"changedAt":1}${' '.repeat(2048)}`]){
  writeFileSync(path,text);expect(advice().computerUseEffort).toBe('off');
 }
 // Recall and actual desktop dispatch read the same choice.
 switchFile.write(true);
 expect(advice()).toEqual({cliMode:'auto',desktopMode:'auto',desktopControl:'computer-use',computerUseEffort:'on',scope:'this-execution-host'});
});

test('desktop protocol rejects auto, mixed writes and remote callers; old hosts never fake support',async()=>{
 for(const mode of ['recommend','off'] as const)
  expect(normalizeWorkroomEffortRequest({operation:'effort',desktopEffortModes:true,desktopMode:mode})).toMatchObject({desktopMode:mode});
 for(const input of [{desktopMode:'off'},{desktopEffortModes:true,desktopMode:'auto'},
  {desktopEffortModes:true,mode:'off',effortModes:true},{desktopEffortModes:true,set:false},{desktopEffortModes:false},
  {desktopEffortModes:true,sessionIds:[]}])expect(()=>normalizeWorkroomEffortRequest({operation:'effort',...input})).toThrow();
 const dir=temp(),setting=createWorkroomEffortSetting(dir);
 const service=new AiTerminalService({resolveTarget:async()=>({cwd:dir}),executable:()=>null,effortAuto:setting,activitySampler:false});
 try{
  expect(await service.performEffort({operation:'effort',desktopEffortModes:true})).toMatchObject({effort:{auto:true,desktopMode:'recommend'}});
  expect(await service.performEffort({operation:'effort',desktopEffortModes:true,desktopMode:'off'})).toMatchObject({effort:{auto:true,desktopMode:'off'}});
  await expect(service.performEffort({operation:'effort',desktopEffortModes:true,desktopMode:'recommend'}, {owner:'internet:phone',targets:new Set()})).rejects.toThrow('이 Mac');
  await expect(service.performEffort({operation:'effort',desktopEffortModes:true,desktopMode:'recommend'},undefined,{receiptOwner:'community:other'})).rejects.toThrow('이 Mac');
  expect(setting.getDesktopMode!()).toBe('off');
 }finally{await service.shutdown();}
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12) ────────────────────────────────────────────────
test('「더 올리기」: absent → ON (the owner’s default); a choice persists 0600 through an atomic rename and is read every time', () => {
  const dir = temp(), setting = createWorkroomEffortRaiseSetting(dir), path = join(dir, WORKROOM_EFFORT_RAISE_SETTING_FILE);
  expect(WORKROOM_EFFORT_RAISE_SETTING_FILE).toBe('workroom-effort-raise.json');
  expect(setting.read()).toEqual({mode: 'on', source: 'default'});
  expect(setting.get()).toBe(true);
  expect(existsSync(path)).toBe(false); // a read never creates the file
  expect(setting.setMode('off')).toEqual({mode: 'off', source: 'file'});
  expect(setting.get()).toBe(false);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  expect(Object.keys(saved).sort()).toEqual(['mode', 'updatedAt', 'version']);
  expect(saved).toMatchObject({version: 1, mode: 'off'});
  expect(Number.isNaN(Date.parse(saved.updatedAt))).toBe(false);
  expect(readdirSync(dir)).toEqual([WORKROOM_EFFORT_RAISE_SETTING_FILE]); // no temp file left behind
  // A second sidecar on the same data folder sees the same value: it is read, not cached.
  expect(createWorkroomEffortRaiseSetting(dir).read()).toEqual({mode: 'off', source: 'file'});
  createWorkroomEffortRaiseSetting(dir).setMode('on');
  expect(setting.read()).toEqual({mode: 'on', source: 'file'});
  expect(() => setting.setMode('auto' as never)).toThrow();
  expect(setting.read()).toEqual({mode: 'on', source: 'file'});
});

test('「더 올리기」: a file that is there but cannot be trusted is OFF and says unreadable — never a level above high on a guess', () => {
  const dir = temp(), path = join(dir, WORKROOM_EFFORT_RAISE_SETTING_FILE), setting = createWorkroomEffortRaiseSetting(dir);
  const unreadable = {mode: 'off', source: 'unreadable'};
  const bodies = ['not json', '', 'null', '[]', '"on"', JSON.stringify({version: 2, mode: 'on'}), JSON.stringify({mode: 'on'}), JSON.stringify({version: 1}),
    JSON.stringify({version: 1, mode: 'auto'}), JSON.stringify({version: 1, mode: true}), JSON.stringify({version: '1', mode: 'on'}),
    JSON.stringify({version: 1, mode: 'on', pad: 'x'.repeat(5_000)}), ' '.repeat(4_097)];
  for (const body of bodies) {
    writeFileSync(path, body);
    expect(setting.read()).toEqual(unreadable as never);
    expect(setting.get()).toBe(false);
    expect(effortRaiseOn(setting)).toBe(false);
  }
  // Exactly at the limit is still a file we read.
  const exact = JSON.stringify({version: 1, mode: 'on'});
  writeFileSync(path, exact + ' '.repeat(4_096 - exact.length));
  expect(setting.read()).toEqual({mode: 'on', source: 'file'});
  // A symlink is refused whatever it points at — even at a valid «on» file — and the target is never written through it.
  rmSync(path);
  const outside = join(dir, 'outside.json');
  writeFileSync(outside, JSON.stringify({version: 1, mode: 'on'}));
  symlinkSync(outside, path);
  expect(setting.read()).toEqual(unreadable as never);
  expect(setting.setMode('off')).toEqual({mode: 'off', source: 'file'});
  expect(lstatSync(path).isSymbolicLink()).toBe(false);
  expect(JSON.parse(readFileSync(outside, 'utf8'))).toEqual({version: 1, mode: 'on'});
  // A directory in its place, and a file that cannot be opened.
  rmSync(path); mkdirSync(path);
  expect(setting.read()).toEqual(unreadable as never);
  rmSync(path, {recursive: true});
  writeFileSync(path, JSON.stringify({version: 1, mode: 'on'})); chmodSync(path, 0o000);
  if (process.getuid?.() !== 0) expect(setting.read()).toEqual(unreadable as never);
  chmodSync(path, 0o600);
  // Choosing again repairs a damaged file.
  writeFileSync(path, 'damaged');
  expect(setting.setMode('on')).toEqual({mode: 'on', source: 'file'});
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test('「더 올리기」: a store that throws, or no store at all, is OFF', () => {
  expect(effortRaiseOn(undefined)).toBe(false);
  expect(effortRaiseOn(null)).toBe(false);
  expect(effortRaiseOn({get: () => { throw new Error('disk'); }})).toBe(false);
  expect(effortRaiseOn({get: () => true})).toBe(true);
});

test('「더 올리기」: it is its own file — the mode file is not touched by it and does not carry it', () => {
  const dir = temp(), mode = createWorkroomEffortSetting(dir), raise = createWorkroomEffortRaiseSetting(dir);
  mode.setMode!('recommend');
  const before = readFileSync(join(dir, WORKROOM_EFFORT_SETTING_FILE), 'utf8');
  raise.setMode('off');
  expect(readFileSync(join(dir, WORKROOM_EFFORT_SETTING_FILE), 'utf8')).toBe(before);
  expect(before).not.toContain('raise');
  mode.setMode!('off');
  expect(raise.read()).toEqual({mode: 'off', source: 'file'});
  mode.setMode!('auto');
  expect(raise.read()).toEqual({mode: 'off', source: 'file'});
});

test('「더 올리기」: the local request accepts the write only with its opt-in flag, on its own', () => {
  expect(normalizeWorkroomEffortRequest({operation: 'effort', effortRaise: true})).toEqual({operation: 'effort', effortRaise: true});
  expect(normalizeWorkroomEffortRequest({operation: 'effort', effortModes: true, effortRaise: true, raise: 'off', requestId: 'request-1234'}))
    .toEqual({operation: 'effort', effortModes: true, effortRaise: true, raise: 'off'});
  for (const bad of [{operation: 'effort', raise: 'on'}, {operation: 'effort', effortRaise: false}, {operation: 'effort', effortRaise: 'true'},
    {operation: 'effort', effortRaise: true, raise: true}, {operation: 'effort', effortRaise: true, raise: 'auto'}, {operation: 'effort', effortRaise: true, raise: null},
    {operation: 'effort', effortRaise: true, raise: 'on', set: true}, {operation: 'effort', effortModes: true, effortRaise: true, raise: 'on', mode: 'auto'},
    {operation: 'effort', desktopEffortModes: true, effortRaise: true}, {operation: 'effort', effortRaise: true, raiseMode: 'on'}])
    expect(() => normalizeWorkroomEffortRequest(bad)).toThrow();
  // Without the flag a request normalizes to exactly what it did before the option existed.
  expect(normalizeWorkroomEffortRequest({operation: 'effort', effortModes: true, mode: 'recommend'})).toEqual({operation: 'effort', effortModes: true, mode: 'recommend'});
});

test('「더 올리기」: the service answers it only when asked with the flag, changes it locally, and refuses remote owners', async () => {
  const dir = temp(), setting = createWorkroomEffortSetting(dir), raise = createWorkroomEffortRaiseSetting(dir);
  const service = new AiTerminalService({resolveTarget: async () => ({cwd: dir}), executable: () => null, effortAuto: setting, effortRaise: raise, activitySampler: false});
  try {
    // Byte for byte what it was without the flag.
    expect(JSON.stringify(await service.performEffort({operation: 'effort'}))).toBe('{"effort":{"auto":true,"sessions":[]}}');
    expect(JSON.stringify(await service.performEffort({operation: 'effort', effortModes: true}))).toBe('{"effort":{"auto":true,"mode":"auto","sessions":[]}}');
    expect(await service.performEffort({operation: 'effort', effortModes: true, effortRaise: true})).toEqual({effort: {auto: true, mode: 'auto', raise: {mode: 'on'}, sessions: []}});
    expect(existsSync(join(dir, WORKROOM_EFFORT_RAISE_SETTING_FILE))).toBe(false);
    expect(await service.performEffort({operation: 'effort', effortRaise: true, raise: 'off'})).toEqual({effort: {auto: true, raise: {mode: 'off'}, sessions: []}});
    expect(raise.read()).toEqual({mode: 'off', source: 'file'});
    await expect(service.performEffort({operation: 'effort', effortRaise: true, raise: 'on'}, {owner: 'internet:phone', targets: new Set()})).rejects.toThrow('이 Mac');
    await expect(service.performEffort({operation: 'effort', effortRaise: true, raise: 'on'}, undefined, {receiptOwner: 'community:other-mac'})).rejects.toThrow('이 Mac');
    expect(raise.read()).toEqual({mode: 'off', source: 'file'});
    writeFileSync(join(dir, WORKROOM_EFFORT_RAISE_SETTING_FILE), 'damaged');
    expect((await service.performEffort({operation: 'effort', effortRaise: true})).effort.raise).toEqual({mode: 'off', unreadable: true});
    expect((await service.performEffort({operation: 'effort', effortRaise: true, raise: 'on'})).effort.raise).toEqual({mode: 'on'});
    // The mode did not move with any of it.
    expect(setting.getMode!()).toBe('auto');
  } finally { await service.shutdown(); }
});

test('「더 올리기」: a host without the option answers without it (the control stays hidden) and refuses a write', async () => {
  const dir = temp(), setting = createWorkroomEffortSetting(dir);
  const service = new AiTerminalService({resolveTarget: async () => ({cwd: dir}), executable: () => null, effortAuto: setting, activitySampler: false});
  try {
    expect(await service.performEffort({operation: 'effort', effortModes: true, effortRaise: true})).toEqual({effort: {auto: true, mode: 'auto', sessions: []}});
    await expect(service.performEffort({operation: 'effort', effortRaise: true, raise: 'off'})).rejects.toThrow('앱을 업데이트');
    expect(readdirSync(dir)).toEqual([]);
  } finally { await service.shutdown(); }
});
