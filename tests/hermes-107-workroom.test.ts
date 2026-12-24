/**
 * End to end through AiTerminalService and its headless screen, on a fake terminal that draws the real Hermes 1.0.7 classic
 * CLI (tests/fixtures/hermes-107-screens.ts): 「에포트 자동」 sets the level with `/reasoning` before a request, and the
 * automatic Compress after a save reaches an idle Hermes 1.0 composer. Before 2026-12-21 neither read that composer as empty
 * (its status line is below it, not above as on 0.20.5): the request went out at the launch level after the wait, and Compress
 * was refused.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {submitWorkroomDraft} from '../src/workroomSubmissionClient';
import type {MemorySaveSource} from '../src/memorySaveContract';
import type {ClaudeCompaction} from '../src/contextCommandEvidence';
import {hermes107Fake} from './fixtures/hermes-107-screens';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0).reverse()) await c(); });

function workroom(options: {pid?: number} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-107-'))), store = new WorkroomConversationJournal(root);
  const hermes = hermes107Fake('high');
  const writes: string[] = [];
  let capability: string | undefined, now = 1000;
  const service = new AiTerminalService({submissions: () => store, effortAuto: createWorkroomEffortSetting(root), modelAuto: {get: () => false},
    resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/hermes', env: {HOME: root, PATH: '/usr/bin'},
    activitySampler: false, activityClock: () => now,
    effortRuntimeSupport: () => ({claudeSessionPicker: false, codexDefaultKeys: false}),
    verifySavedBeforeClose: async () => ({startedAt: now}), verifyContextSync: async () => {},
    spawn: (_args, o: any) => {
      capability = o.env.AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY;
      let exit!: (n: number) => void;
      const exited = new Promise<number>(resolve => { exit = resolve; });
      const draw = (bytes: string) => o.terminal.data(null, new TextEncoder().encode(bytes));
      // Hermes 1.0 would need a moment for each repaint; a microtask keeps the order the real CLI has.
      queueMicrotask(() => draw(hermes.write('')));
      return {pid: options.pid ?? 700_207, exited, kill: () => exit(143),
        terminal: {write: (text: string) => { writes.push(text); const bytes = hermes.write(text); queueMicrotask(() => draw(bytes)); return Buffer.byteLength(text); },
          resize() {}, close: () => exit(0)}} as any;
    }});
  cleanup.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  const start = async () => {
    const s = (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'fixture-project-107', agent: 'hermes', cols: 120, rows: 30})).session!;
    await Bun.sleep(30); now = 10_000; await service.sampleActivity(); await service.sampleActivity();
    return s;
  };
  return {root, service, hermes, writes, start, get capability() { return capability; }, setNow: (value: number) => { now = value; }};
}

test('「에포트 자동」 sets a Hermes 1.0 classic session to the request\'s level with /reasoning, then sends the request once', async () => {
  const f = workroom();
  const s = await f.start();
  const t0 = Date.now();
  const r = await submitWorkroomDraft({id: crypto.randomUUID(), sessionId: s.id, text: 'README 오타 수정\r', prepared: () => {},
    request: q => f.service.perform({...q, requestId: crypto.randomUUID()})});
  expect(r.state).toBe('written');
  expect(f.hermes.commands).toEqual(['/reasoning low']);
  expect(f.hermes.sent).toEqual([{text: 'README 오타 수정', level: 'low'}]);
  // The command is typed, seen in the composer, and only then entered: never as one paste with its Enter.
  expect(f.writes.slice(0, 2)).toEqual(['/reasoning low', '\r']);
  // Read from the screen, not waited out: well under the runtime's own ready wait.
  expect(Date.now() - t0).toBeLessThan(4_000);
  expect(f.service.workspaceEffort({targetId: s.targetId, sessionId: s.id, effortModes: true}).session).toMatchObject({level: 'low', runtimeStatus: 'applied'});
});

test.skipIf(process.platform !== 'darwin')('the automatic Compress after a save reaches an idle Hermes 1.0 classic composer once', async () => {
  const worker = Bun.spawn(['/bin/sleep', '10'], {detached: true});
  cleanup.push(async () => { worker.kill(); await worker.exited; });
  // Shutdown signals the recorded terminal process group. Give the fixture its own group.
  const f = workroom({pid: worker.pid});
  const s = await f.start();
  const reading = {id: s.id, processGroup: worker.pid, capturedAt: 10_000, promptTokens: 52_000, contextLength: 64_000};
  const bound = await f.service.bindHermesCompaction(reading, f.capability ?? null, s.targetId, f.root);
  const source: MemorySaveSource = {agent: 'hermes', instanceId: 'fixture', memoryId: 'fixture-memory', policyEpoch: 1,
    sessionId: 'native-hermes-session', turnId: 'native-hermes-turn', sourceDigest: 'a'.repeat(64), startByte: 0, endByte: 200, completedAt: 10_000, coverageKind: 'complete-turn'};
  bound!(source);
  const [binding] = f.service.turnCompactionBindings(s.targetId);
  const record: ClaudeCompaction | null = null;
  const proof = {binding: binding!, startedAt: 10_000, requestId: 'postsave_hermes_107', stillCurrent: () => true, readResult: () => record};
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('written');
  expect(await f.service.compactAfterAutomaticSave(proof)).toBe('rejected');
  expect(f.writes).toEqual(['/compress', '\r']);
  expect(f.hermes.commands).toEqual(['/compress']);
  expect(f.service.workroomAutomaticCompactionOutcome(s.id, s.targetId, null)?.state).toBe('waiting');
});
