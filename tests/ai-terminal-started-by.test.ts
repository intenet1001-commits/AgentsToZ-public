/**
 * C6 (owner decision 7): the terminal service remembers, host-only, which remote owner started each session, and
 * `closeStartedBy(owner)` closes exactly those that still run — a revoked Screen-registered device's terminals. The record
 * never reaches a summary.
 */
import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';

const services: AiTerminalService[] = [], dirs: string[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.shutdown()));
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});
const targetId = 'project-fixture-123';

function fakeService() {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-started-by-')); dirs.push(dir);
  const children: Array<{pid: number; exit(code: number): void}> = [];
  let nextPid = 4_200_000;
  const spawn = (_args: string[], options: any) => {
    let settle!: (code: number) => void;
    const exited = new Promise<number>(resolve => { settle = resolve; });
    const control = {pid: ++nextPid, exit: (code: number) => { options.terminal.exit?.(); settle(code); }};
    children.push(control);
    return {pid: control.pid, exited, kill: () => control.exit(143), terminal: {write: (data: string) => Buffer.byteLength(data), resize() {}, close() {}}};
  };
  const service = new AiTerminalService({
    resolveTarget: async id => { if (id !== targetId) throw new Error('unregistered'); return {cwd: dir}; },
    executable: () => '/bin/sh', spawn: spawn as any,
    signalGroup: (pid, _signal) => children.find(child => child.pid === pid)?.exit(143),
    activitySampler: false,
  });
  services.push(service);
  const start = async (owner?: string) => {
    const authority = owner ? {owner, targets: new Set([targetId]), deviceConsentActive: () => true} : undefined;
    return (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId, agent: 'codex', cols: 80, rows: 24}, authority)).session!;
  };
  const stateOf = async (id: string) => (await service.perform({operation: 'list', requestId: crypto.randomUUID()})).sessions!.find(s => s.id === id)?.state;
  return {service, start, stateOf};
}

describe('closeStartedBy', () => {
  test('closes only the running sessions the named remote owner started', async () => {
    const {service, start, stateOf} = fakeService();
    const owner = 'device:6f1c2b8e-3a4d-8e5f-9a6b-7c8d9e0f1a2b:screen:fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a';
    const mine = await start(owner);
    const second = await start(owner);
    const otherDevice = await start('internet:controller');
    const local = await start();
    expect(Object.keys(mine).sort()).toEqual(['agent', 'cols', 'createdAt', 'exitCode', 'id', 'rows', 'state', 'targetId']);
    expect(await service.closeStartedBy(owner)).toBe(2);
    expect(await stateOf(mine.id)).toBe('exited');
    expect(await stateOf(second.id)).toBe('exited');
    expect(await stateOf(otherDevice.id)).toBe('running');
    expect(await stateOf(local.id)).toBe('running');
    expect(await service.closeStartedBy(owner)).toBe(0);
    expect(await service.closeStartedBy('local')).toBe(0);
    expect(await stateOf(local.id)).toBe('running');
  });
});

test('local provider opt-in excludes remote-launched and automatic workrooms', async () => {
  const {service, start} = fakeService();
  const remote = await start('internet:controller');
  const local = await start();
  const automatic = (await service.perform({operation: 'start', requestId: crypto.randomUUID(),
    targetId, agent: 'codex', cols: 80, rows: 24}, undefined, {automation: true})).session!;
  expect(service.allowsLocalExternalAi(local.id)).toBe(true);
  expect(service.allowsLocalExternalAi(remote.id)).toBe(false);
  expect(service.allowsLocalExternalAi(automatic.id)).toBe(false);
  await service.perform({operation: 'close', requestId: crypto.randomUUID(), sessionId: local.id});
  expect(service.allowsLocalExternalAi(local.id)).toBe(false);
});
