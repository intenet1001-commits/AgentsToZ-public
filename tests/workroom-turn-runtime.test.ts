import {expect, test} from 'bun:test';
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseWorkroomTurnCompletions} from '../src/aiTerminalActivity';
import {createWorkroomTranscriptSignals} from '../src/aiTerminalActivityTranscript';

const timestamp = '2026-12-01T12:00:00Z';
const first = '019fe081-1111-4222-8333-444455556666';
const second = '019fe081-1111-4222-8333-444455556667';
function row(value: object) { return JSON.stringify({timestamp, ...value}) + '\n'; }
function context(turn_id: string, model: unknown, effort: unknown) { return row({type: 'turn_context', payload: {turn_id, model, effort}}); }
function end(turn_id: string) { return row({type: 'event_msg', payload: {type: 'task_complete', turn_id, last_agent_message: 'answer'}}); }
function assistant(model: unknown, effort: unknown, extra: object = {}) {
  return row({type: 'assistant', uuid: first, perTurnEffort: effort,
    message: {id: first, stop_reason: 'end_turn', model, content: [{type: 'text', text: 'done'}]}, ...extra});
}

test('Claude reports independent fields on its final main-chain assistant message', () => {
  const result = (line: string) => parseWorkroomTurnCompletions('claude', line)[0]?.runtime;
  expect(result(assistant('claude-opus-4-8', 'max'))).toEqual({model: 'claude-opus-4-8', effort: 'max'});
  expect(result(assistant('claude-opus-4-8', undefined))).toEqual({model: 'claude-opus-4-8', effort: null});
  expect(result(assistant(undefined, 'high'))).toEqual({model: null, effort: 'high'});
  expect(result(assistant('claude-opus-4-8', undefined, {effort: 'medium'}))).toEqual({model: 'claude-opus-4-8', effort: 'medium'});
  expect(result(assistant('claude-opus-4-8', 'max', {isSidechain: true}))).toBeUndefined();
  expect(result(assistant('<synthetic>', 'high'))).toBeUndefined();
  expect(result(assistant('claude-opus-4-8', 'max', {madeBy: 'user'}))).toBeUndefined();
  expect(result(assistant('claude-opus-4-8', 'max') + assistant('claude-sonnet', 'max'))).toBeUndefined();
});

test('Codex joins by native turn ID, consumes each context once, and suppresses ambiguity', () => {
  const results = (text: string) => parseWorkroomTurnCompletions('codex', text).map(item => item.runtime);
  expect(results(context(first, 'gpt-one', 'high') + context(second, 'gpt-two', 'minimal') + end(first) + end(second) + end(first)))
    .toEqual([{model: 'gpt-one', effort: 'high'}, {model: 'gpt-two', effort: 'minimal'}, undefined]);
  expect(results(context(first, 'gpt-one', 'low') + context(first, 'gpt-one', 'high') + end(first))).toEqual([undefined]);
  expect(results(context(first, 'gpt-one', 'low') + row({type: 'event_msg', payload: {type: 'turn_aborted', turn_id: first}}) + end(first))).toEqual([undefined]);
  expect(results(context('some-key', 'gpt-one', 'low') + end('some-key'))).toEqual([undefined]);
  expect(results(context(first, '../private', 'none') + end(first))).toEqual([{model: null, effort: 'none'}]);
  expect(results(context(first, 'gpt-one', {level: 'high'}) + end(first))).toEqual([{model: 'gpt-one', effort: null}]);
  const many = Array.from({length: 40}, (_, n) => context(`019fe081-1111-4222-8333-${String(n).padStart(12, '0')}`, 'gpt-tail', 'low')).join('');
  expect(results(context(first, 'gpt-first', 'high') + many + end(first))).toEqual([undefined]);
});

test('the bound Codex rollout preserves context across split reads and discards it on replacement or a skipped window', async () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-turn-runtime-'));
  try {
    const dir = join(home, '.codex', 'sessions', '2026', '12', '01');
    mkdirSync(dir, {recursive: true});
    const path = join(dir, `rollout-2026-12-01-${first}.jsonl`);
    const session = {sessionId: 'workroom-session', agent: 'codex', cwd: home, env: {HOME: home},
      createdAt: timestamp, conversationId: first, restricted: false, lastSubmitAt: Date.parse(timestamp)};
    const signals = createWorkroomTranscriptSignals({platform: 'darwin', now: () => Date.parse(timestamp)});
    const poll = (bytes = 4096) => signals.poll(session, bytes);
    const line = context(first, 'gpt-one', 'high');
    writeFileSync(path, line.slice(0, 40));
    expect((await poll()).completions).toEqual([]);
    appendFileSync(path, line.slice(40));
    expect((await poll()).completions).toEqual([]);
    appendFileSync(path, end(first) + context(second, 'gpt-two', 'low'));
    expect((await poll()).completions[0]?.runtime).toEqual({model: 'gpt-one', effort: 'high'});
    writeFileSync(path + '.new', end(second));
    renameSync(path + '.new', path);
    expect((await poll()).completions).toEqual([]);
    expect((await poll()).completions[0]?.runtime).toBeUndefined();
    appendFileSync(path, context(first, 'gpt-new', 'medium'));
    await poll();
    appendFileSync(path, row({padding: 'x'.repeat(2048)}) + end(first));
    const skipped = await poll(512);
    expect(skipped.bytes).toBeLessThanOrEqual(512);
    expect(skipped.completions).toHaveLength(1);
    expect(skipped.completions[0]?.runtime).toBeUndefined();
    appendFileSync(path, context(second, 'gpt-old', 'low'));
    await poll();
    writeFileSync(path, readFileSync(path, 'utf8').replace('gpt-old', 'gpt-new'));
    utimesSync(path, 123456, 123456);
    await poll();
    appendFileSync(path, end(second));
    expect((await poll()).completions[0]?.runtime).toBeUndefined();
    appendFileSync(path, context(first, 'gpt-new', 'high'));
    await poll();
    writeFileSync(path, '');
    await poll();
    appendFileSync(path, end(first));
    const truncated = await poll();
    expect(truncated.completions).toHaveLength(1);
    expect(truncated.completions[0]?.runtime).toBeUndefined();
  } finally { rmSync(home, {recursive: true, force: true}); }
});

test('an active Codex request needs contiguous bytes, exact Korean text, and the live writer thread', async () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-active-runtime-'));
  try {
    const dir = join(home, '.codex', 'sessions', '2026', '12', '01');
    mkdirSync(dir, {recursive: true});
    const path = join(dir, `rollout-2026-12-01-${first}.jsonl`);
    const session = {sessionId: 'active-workroom', agent: 'codex', cwd: home, env: {HOME: home},
      createdAt: timestamp, conversationId: first, processGroup: 101, restricted: false, lastSubmitAt: Date.parse(timestamp)};
    let lock = first;
    let beforeLockReply: (() => void) | undefined;
    const signals = createWorkroomTranscriptSignals({platform: 'darwin', now: () => Date.parse(timestamp),
      openFiles: async group => {
        beforeLockReply?.();
        return group === 101 ? [join(home, '.codex', 'thread-writer-locks', `${lock}.lock`)] : [];
      }});
    const poll = (bytes = 4096) => signals.poll(session, bytes);
    const arm = (revision: number, text: string) => signals.prepareCodexRuntime!(session.sessionId, revision, text)?.() ?? false;
    const header = (cwd: string) => row({type: 'session_meta', payload: {id: first, cwd, timestamp, source: 'cli'}});
    const start = row({type: 'event_msg', payload: {type: 'task_started', turn_id: second}});
    const model = context(second, 'gpt-new', 'high');
    const task = '한국어 요청';
    const user = (text: string, thread_id = first) => row({type: 'event_msg', payload: {type: 'item_completed', thread_id, turn_id: second,
      item: {type: 'UserMessage', content: [{type: 'text', text}]}}});
    const evidence = {revision: 2, key: `codex:${second}`, runtime: {model: 'gpt-new', effort: 'high'}};
    writeFileSync(path, header(home) + end(first));
    expect(arm(1, `${task}\r`)).toBe(false);
    await poll();
    expect(arm(1, '/model\r')).toBe(false);
    expect(arm(2, `${task}\r`)).toBe(true);
    appendFileSync(path, start + model + row({type: 'response_item', payload: {type: 'message', role: 'user', content: [{type: 'input_text', text: task}]}}));
    expect((await poll()).activeRuntime).toBeUndefined();
    const bytes = Buffer.from(user(task));
    const split = bytes.indexOf(Buffer.from('한')) + 1;
    appendFileSync(path, bytes.subarray(0, split));
    expect((await poll()).activeRuntime).toBeUndefined();
    appendFileSync(path, bytes.subarray(split));
    expect((await poll()).activeRuntime).toEqual(evidence);
    expect((await poll()).activeRuntime).toEqual(evidence);
    appendFileSync(path, end(second));
    expect((await poll()).activeRuntime).toBeUndefined();
    for (const [text, thread, writer] of [[`${task} `, first, first], [task, second, first], [task, first, second]]) {
      lock = writer!;
      expect(arm(3, `${task}\r`)).toBe(true);
      appendFileSync(path, start + model + user(text!, thread));
      expect((await poll()).activeRuntime).toBeUndefined();
    }
    lock = first;
    expect(arm(4, `${task}\r`)).toBe(true);
    appendFileSync(path, start + model + user(task) + row({padding: 'x'.repeat(2048)}));
    expect((await poll(512)).activeRuntime).toBeUndefined();

    const beforeFinalEnter = signals.prepareCodexRuntime!(session.sessionId, 5, `${task}\r`)!;
    appendFileSync(path, start + model + user(task));
    expect(beforeFinalEnter()).toBe(false);
    await poll();
    expect(arm(6, `${task}\r`)).toBe(true);
    appendFileSync(path, start + model + user(task));
    let appendedDuringLockCheck = false;
    beforeLockReply = () => { appendFileSync(path, end(second)); appendedDuringLockCheck = true; };
    expect((await poll(16_384)).activeRuntime).toBeUndefined();
    beforeLockReply = undefined;
    expect(appendedDuringLockCheck).toBe(true);
    expect((await poll()).activeRuntime).toBeUndefined();

    expect(arm(7, `${task}\r`)).toBe(true);
    appendFileSync(path, row({type: 'event_msg', payload: {type: 'task_started', turn_id: second,
      turn_attribution: {parent_turn_id: first, turn_trigger: 'delegation'}}}) + model + user(task));
    expect((await poll()).activeRuntime).toBeUndefined();

    writeFileSync(path + '.replacement', header(join(home, 'another-project')) + end(first));
    renameSync(path + '.replacement', path);
    await poll();
    await poll();
    expect(arm(8, `${task}\r`)).toBe(true);
    appendFileSync(path, start + model + user(task));
    expect((await poll()).activeRuntime).toBeUndefined();
  } finally { rmSync(home, {recursive: true, force: true}); }
});
