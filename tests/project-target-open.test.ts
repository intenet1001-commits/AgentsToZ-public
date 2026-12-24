/** The shared launch tail (src/projectTargetOpen.ts, M4 ⑤): one start, one window, and a failed window never starts twice. */
import {describe, expect, test} from 'bun:test';
import {openProjectTarget, PROJECT_TARGET_OPEN_UNCONFIRMED, type ProjectTargetOpenDeps} from '../src/projectTargetOpen';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

const session = (id: string): AiTerminalSummary => ({id, targetId: 'fixture-project-target', agent: 'claude', state: 'running', createdAt: '2026-12-05T00:00:00.000Z', exitCode: null, cols: 100, rows: 28} as AiTerminalSummary);

function deps(overrides: Partial<ProjectTargetOpenDeps> = {}) {
  const calls: string[] = [];
  const value: ProjectTargetOpenDeps = {
    startWithPrompt: async (request, variant) => { calls.push(`prompt ${request.targetId} ${request.agent} ${request.bypassPermissions} ${request.prompt} ${variant ?? '-'}`); return session('session-prompt-0001'); },
    launch: async (targetId, agent, bypass, variant) => { calls.push(`launch ${targetId} ${agent} ${bypass} ${variant ?? '-'}`); return session('session-launch-0001'); },
    openWindow: async (route, title) => { calls.push(`window ${route.sessionId} ${route.targetId} ${route.agent} ${route.bypassPermissions} ${title}`); },
    openInMainWindow: (target, reason) => { calls.push(`main ${target.sessionId} ${String((reason as Error).message)}`); },
    ...overrides,
  };
  return {value, calls};
}

describe('openProjectTarget', () => {
  test('a confirmed start opens one window, carrying the permission preference and the target', async () => {
    const {value, calls} = deps();
    const opened = await openProjectTarget({targetId: 'fixture-project-target', label: 'ShadowLoop · az/1205-2314-k3f9', agent: 'claude', bypassPermissions: false}, value);
    expect(opened.id).toBe('session-launch-0001');
    expect(calls).toEqual(['launch fixture-project-target claude false -', 'window session-launch-0001 fixture-project-target claude false ShadowLoop · az/1205-2314-k3f9 · Claude Code — 워크룸']);
  });

  test('a prompt goes in the one direct start; the variant reaches either start', async () => {
    const {value, calls} = deps();
    await openProjectTarget({targetId: 'fixture-project-target', label: 'A', agent: 'hermes', variant: 'claude', bypassPermissions: true, prompt: '충돌을 검토해 주세요'}, value);
    expect(calls[0]).toBe('prompt fixture-project-target hermes true 충돌을 검토해 주세요 claude');
    expect(calls.filter(call => call.startsWith('launch'))).toEqual([]);
    const second = deps();
    await openProjectTarget({targetId: 'fixture-project-target', label: 'A', agent: 'hermes', variant: 'codex', bypassPermissions: true}, second.value);
    expect(second.calls[0]).toBe('launch fixture-project-target hermes true codex');
  });

  test('a window that fails to open shows the same session in the main window — no second start', async () => {
    const {value, calls} = deps({openWindow: async () => { throw new Error('popup blocked'); }});
    const opened = await openProjectTarget({targetId: 'fixture-project-target', label: 'A', agent: 'claude', bypassPermissions: true}, value);
    expect(opened.id).toBe('session-launch-0001');
    expect(calls).toEqual(['launch fixture-project-target claude true -', 'main session-launch-0001 popup blocked']);
  });

  test('an unconfirmed start opens nothing and says so; a launcher failure is passed on unchanged', async () => {
    const empty = deps({startWithPrompt: async () => undefined});
    await expect(openProjectTarget({targetId: 'fixture-project-target', label: 'A', agent: 'codex', bypassPermissions: true, prompt: 'x'}, empty.value)).rejects.toThrow(PROJECT_TARGET_OPEN_UNCONFIRMED);
    expect(empty.calls.some(call => call.startsWith('window') || call.startsWith('main'))).toBe(false);
    const failing = deps({launch: async () => { throw new Error('워크룸 실행 결과를 확인하지 못했습니다. 같은 버튼으로 다시 확인하세요.'); }});
    await expect(openProjectTarget({targetId: 'fixture-project-target', label: 'A', agent: 'codex', bypassPermissions: true}, failing.value)).rejects.toThrow('같은 버튼으로 다시 확인하세요');
    expect(failing.calls).toEqual([]);
  });
});
