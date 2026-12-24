import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OpsRequestHost} from '../src/opsRequestHost';
import {OPS_QUESTION_RECEIVER_OUTDATED, createOpsRequestDispatch, handleOpsRequestMcpHttp, opsRequestFailureOutcome} from '../src/opsRequestDispatch';
import {createCommunityControlExecutor} from '../src/agentDialogueControl';
import {OPS_EXTERNAL_QUESTION_ACCESS, OPS_REQUEST_MAX_TEXT_BYTES, OPS_REQUEST_UNSUPPORTED_MESSAGE, normalizeOpsReceipt} from '../src/opsRequestProtocol';
import {OPS_FANOUT_HEADER, deriveFanoutRequestId, opsFanoutText} from '../src/opsRequestFanout';
import {OPS_REQUEST_MCP_TOOLS, opsRequestMcpBody} from '../src/opsRequestMcp';
import {OPS_ATTENTION_KINDS, OPS_ATTENTION_MESSAGES, OPS_ATTENTION_QUIET_MESSAGE, opsAttentionKind, opsAttentionReason, withOpsAttention,
  type OpsAttentionKind} from '../src/opsAttention';
import type {AiTerminalAgent, AiTerminalSummary} from '../src/aiTerminalProtocol';
import {OPS_SENT_MODE_CHANGED, OpsSentLedger} from '../src/opsSentLedger';
import {opsSentPhase} from '../src/opsSentLedgerModel';
import {OpsSentFinisher, opsSentFollowUp} from '../src/opsSentFinisher';
import {AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT, AgentDialogueHostError} from '../src/agentDialogueHost';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const endpoint = '20000000-0000-4000-8000-000000000001', endpoint2 = '20000000-0000-4000-8000-000000000002';
const origin = {endpointId: '20000000-0000-4000-8000-000000000009', deviceId: 'source-device', name: '1호 · Claude'};
const provider = {read: async () => Buffer.alloc(32, 7), create: async () => Buffer.alloc(32, 7)};

function receiver(agent: AiTerminalAgent = 'codex') {
  const dir = mkdtempSync(join(tmpdir(), 'atz-ops-question-'));roots.push(dir);
  const store = new OpsRequestStore(dir, provider);
  let now = 1000;
  const screen: {awaitingAnswer: boolean; attention?: OpsAttentionKind} = {awaitingAnswer: false};
  const launches: {prompt: string; access?: string; agent: string}[] = [];
  const host = new OpsRequestHost({store, binding: () => ({scope: 'scope-question', targetId: 'registered_ops', agent}), peerActive: async () => true,
    start: async input => {launches.push(input);return {id: 'session_' + launches.length, targetId: input.targetId, agent: input.agent, state: 'running',
      createdAt: new Date(now).toISOString(), exitCode: null, cols: 100, rows: 28} as AiTerminalSummary;},
    inspect: async () => ({state: 'running', ...screen, lastOutputAt: now}), now: () => now});
  const execute = createCommunityControlExecutor({terminal: async () => ({}), workspace: async () => ({}),
    projects: async () => ({projects: [], opsTargetId: 'registered_ops', deviceName: '3호'}),
    opsRequest: (request, from) => host.receive(request, {...from, endpointId: from.endpointId!})});
  return {host, launches, screen, advance: (ms: number) => {now += ms;}, execute};
}
const devices = (...rows: [string, string, string][]) => async () => ({inside: true,
  devices: rows.map(([endpointId, deviceId, displayName]) => ({endpointId, deviceId, displayName, kind: 'ops' as const}))});

describe('question mode for OPS requests (2026-12-11)', () => {
  test('the MCP tools take mode=task|question; question keeps the raw text and must fit under the question header', () => {
    for (const name of ['agentstoz_use_submit_ops_request', 'agentstoz_use_ask_community_ops']) {
      const tool = OPS_REQUEST_MCP_TOOLS.find(t => t.name === name)!;
      expect((tool.inputSchema.properties as Record<string, unknown>).mode).toEqual({type: 'string', enum: ['task', 'question']});
      expect(tool.inputSchema.required as readonly string[]).not.toContain('mode');
      expect(tool.description).toContain('mode=question');
    }
    const requestId = crypto.randomUUID();
    const base = {endpointId: endpoint, requestId, text: '  3호는 지금 무슨 일을 하고 있나요?  '};
    expect(opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, mode: 'question'}))
      .toEqual({operation: 'submit', endpointId: endpoint, requestId, text: '3호는 지금 무슨 일을 하고 있나요?', mode: 'question'});
    // task is the default and travels as no mode at all; re-reading a body is idempotent.
    const task = opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, mode: 'task'});
    expect(task).toEqual({operation: 'submit', endpointId: endpoint, requestId, text: '3호는 지금 무슨 일을 하고 있나요?'});
    const {operation: _, ...again} = opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, mode: 'question'});
    expect(opsRequestMcpBody('agentstoz_use_submit_ops_request', again).text).toBe('3호는 지금 무슨 일을 하고 있나요?');
    for (const mode of ['read-only', 'QUESTION', true, 1]) expect(() => opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, mode})).toThrow();
    // A text that fits alone but not under the header is refused before sending, not cut.
    const long = '가'.repeat(Math.floor(OPS_REQUEST_MAX_TEXT_BYTES / 3));
    expect(() => opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, text: long})).not.toThrow();
    expect(() => opsRequestMcpBody('agentstoz_use_submit_ops_request', {...base, text: long, mode: 'question'})).toThrow();
    const fanoutId = crypto.randomUUID();
    expect(opsRequestMcpBody('agentstoz_use_ask_community_ops', {fanoutId, question: '상태?', mode: 'question'})).toEqual({operation: 'ask', fanoutId, question: '상태?', mode: 'question'});
    expect(opsRequestMcpBody('agentstoz_use_ask_community_ops', {fanoutId, question: '상태?', mode: 'task'})).toEqual({operation: 'ask', fanoutId, question: '상태?'});
  });

  test('a question runs the receiver\'s restricted question worker, framed by the question header', async () => {
    const r = receiver('codex');const wire: Record<string, unknown>[] = [];
    const dispatch = createOpsRequestDispatch({host: r.host, devices: devices([endpoint, 'receiver', '3호']),
      call: async (_endpoint, request) => {wire.push(request);return {ok: true, body: await r.execute(request, origin)};}});
    const requestId = crypto.randomUUID();
    const answer = await dispatch({operation: 'submit', endpointId: endpoint, requestId, text: '지금 하고 있는 일을 알려 주세요.', mode: 'question'});
    expect(wire).toEqual([{kind: 'ops-request', operation: 'submit', requestId, text: opsFanoutText('지금 하고 있는 일을 알려 주세요.'), access: OPS_EXTERNAL_QUESTION_ACCESS}]);
    expect(normalizeOpsReceipt((answer as any).receipt).state).toBe('queued');
    await r.host.tick();
    expect(r.launches).toHaveLength(1);
    expect(r.launches[0]!.access).toBe(OPS_EXTERNAL_QUESTION_ACCESS);
    expect(r.launches[0]!.prompt).toContain('읽기 전용 질문입니다.');
    // A question never gets the 업무 스레드 hand-off or project creation in its prompt.
    expect(r.launches[0]!.prompt).not.toContain('agentstoz_use_start_ops_thread');
    // The same ID cannot come back as an ordinary task: the receiver compares the access and the text.
    await expect(dispatch({operation: 'submit', endpointId: endpoint, requestId, text: '지금 하고 있는 일을 알려 주세요.'}))
      .rejects.toThrow('같은 요청 ID');
    expect(r.launches).toHaveLength(1);
    // An ordinary task stays an ordinary task.
    const plain = crypto.randomUUID();wire.length = 0;
    await dispatch({operation: 'submit', endpointId: endpoint, requestId: plain, text: '상태 확인'});
    expect(wire[0]).toEqual({kind: 'ops-request', operation: 'submit', requestId: plain, text: '상태 확인'});
  });

  test('a receiver whose OPS AI cannot run the restricted worker refuses; nothing opens', async () => {
    const r = receiver('hermes');
    const dispatch = createOpsRequestDispatch({host: r.host, devices: devices([endpoint, 'receiver', '3호']),
      call: async (_endpoint, request) => {
        try {return {ok: true, body: await r.execute(request, origin)};} catch (error) {return {ok: false, error: (error as Error).message};}
      }});
    const failure = await dispatch({operation: 'submit', endpointId: endpoint, requestId: crypto.randomUUID(), text: '상태?', mode: 'question'}).catch(error => error);
    expect(failure.message).toContain('Claude 또는 Codex');
    expect(opsRequestFailureOutcome(failure)).toBe('answered');
    await r.host.tick();
    expect(r.launches).toHaveLength(0);
  });

  test('a receiver that predates access refuses the whole request; the sender never retries it as a task', async () => {
    const r = receiver();const wire: Record<string, unknown>[] = [];
    // Every ops-request-v1 receiver since the first refuses an unknown key with this exact sentence (src/opsRequestProtocol.ts).
    const dispatch = createOpsRequestDispatch({host: r.host, devices: devices([endpoint, 'receiver', '3호']),
      call: async (_endpoint, request) => {wire.push(request);
        return Object.hasOwn(request, 'access') ? {ok: false, error: OPS_REQUEST_UNSUPPORTED_MESSAGE} : {ok: true, body: {}};}});
    const failure = await dispatch({operation: 'submit', endpointId: endpoint, requestId: crypto.randomUUID(), text: '상태?', mode: 'question'}).catch(error => error);
    expect(failure).toMatchObject({code: 'OPS_HOST_OUTDATED', message: OPS_QUESTION_RECEIVER_OUTDATED});
    expect(opsRequestFailureOutcome(failure)).toBe('answered');
    expect(wire).toHaveLength(1);
    expect(wire[0]!.access).toBe(OPS_EXTERNAL_QUESTION_ACCESS);
  });

  test('ask_community_ops with mode=question carries the access to every device', async () => {
    const r = receiver();const wire: Record<string, unknown>[] = [];
    const dispatch = createOpsRequestDispatch({host: r.host, devices: devices([endpoint, 'receiver', '3호'], [endpoint2, 'receiver-2', '2호']),
      call: async (_endpoint, request) => {wire.push(request);return {ok: true, body: await r.execute(request, origin)};}});
    const fanoutId = crypto.randomUUID();
    await dispatch({operation: 'ask', fanoutId, question: '요즘 무엇을 하고 있나요?', endpointIds: [endpoint, endpoint2], mode: 'question'});
    expect(wire.map(w => [w.requestId, w.access, w.text])).toEqual([endpoint, endpoint2].map(id =>
      [deriveFanoutRequestId(fanoutId, id), OPS_EXTERNAL_QUESTION_ACCESS, OPS_FANOUT_HEADER + '요즘 무엇을 하고 있나요?']));
    // Without the mode, a fan-out stays as before (an older receiver or a Hermes OPS still answers it).
    wire.length = 0;
    await dispatch({operation: 'ask', fanoutId: crypto.randomUUID(), question: '상태?', endpointIds: [endpoint]});
    expect(Object.hasOwn(wire[0]!, 'access')).toBe(false);
  });
});

describe('why a receiving worker waits (2026-12-11)', () => {
  const rows = (...lines: string[]) => lines;
  test('the screen kind is named without its words', () => {
    expect(opsAttentionKind(null)).toBe('unreadable');
    expect(opsAttentionKind(rows('│ Do you trust the files in this folder? │', '│ /Users/secret/project │', '│ ❯ 1. Yes, proceed │', '│ 2. No, exit │', 'Enter to confirm · Esc to exit'))).toBe('trust');
    expect(opsAttentionKind(rows('> You are running Codex in /Users/secret/beta', '› 1. Yes, allow Codex to work in this folder without asking for approval',
      '2. No, ask me to approve edits and commands', 'Press enter to continue'))).toBe('trust');
    expect(opsAttentionKind(rows('⏺ Bash(rm -rf build)', ' Do you want to proceed?', ' ❯ 1. Yes', '2. No, and tell Claude what to do differently (esc)'))).toBe('approval');
    expect(opsAttentionKind(rows('Would you like to run the following command?', '$ rm -rf build', '› 1. Yes, proceed (y)', '2. No (esc)', 'Press enter to confirm or esc to cancel'))).toBe('approval');
    expect(opsAttentionKind(rows('Allow the agentstoz_use MCP server to run tool "create_project"?', '› 1. Allow', '2. Deny', 'Press enter to confirm'))).toBe('approval');
    expect(opsAttentionKind(rows('Pick a model', '› 1. gpt-5', '2. gpt-5-mini', 'Press enter to select'))).toBe('question');
    // An idle composer waits for nothing.
    expect(opsAttentionKind(rows('⏺ 끝났습니다.', '>', '? for shortcuts'))).toBeNull();
    // Each kind is one fixed sentence, distinct, and short enough for the receipt.
    const sentences = OPS_ATTENTION_KINDS.map(kind => OPS_ATTENTION_MESSAGES[kind]);
    expect(new Set([...sentences, OPS_ATTENTION_QUIET_MESSAGE]).size).toBe(sentences.length + 1);
    for (const sentence of sentences) expect(new TextEncoder().encode(sentence).length).toBeLessThanOrEqual(1200);
  });

  test('the receipt names the kind while it waits and clears it when the worker moves on', async () => {
    const r = receiver();const requestId = crypto.randomUUID();
    await r.host.receive({kind: 'ops-request', operation: 'submit', requestId, text: '상태 확인'}, origin);
    await r.host.tick();
    for (const kind of OPS_ATTENTION_KINDS) {
      r.screen.awaitingAnswer = true;r.screen.attention = kind;r.advance(3000);await r.host.tick();
      const receipt = await r.host.readReceivedReceipt(requestId, origin.deviceId);
      expect(receipt).toMatchObject({state: 'needs-attention', message: OPS_ATTENTION_MESSAGES[kind]});
      expect(opsAttentionReason(receipt)).toBe(kind);
    }
    // An inspect that reports no kind (an older dependency) still says a person must answer.
    delete r.screen.attention;r.advance(3000);await r.host.tick();
    expect(opsAttentionReason(await r.host.readReceivedReceipt(requestId, origin.deviceId))).toBe('question');
    r.screen.awaitingAnswer = false;r.advance(3000);await r.host.tick();
    const moved = await r.host.readReceivedReceipt(requestId, origin.deviceId);
    expect(moved.state).toBe('running');expect(moved.message).toBeUndefined();
    expect(opsAttentionReason(moved)).toBeUndefined();
  });

  test('the sender reads a reason code beside the receipt; an older receiver reads as unspecified', async () => {
    const at = {version: 'ops-request-v1', requestId: crypto.randomUUID(), createdAt: 1, updatedAt: 2, windowOpened: true} as const;
    expect(opsAttentionReason({...at, state: 'needs-attention', message: OPS_ATTENTION_QUIET_MESSAGE})).toBe('quiet');
    expect(opsAttentionReason({...at, state: 'needs-attention'})).toBe('unspecified');
    expect(opsAttentionReason({...at, state: 'needs-attention', message: '다른 말'})).toBe('unspecified');
    expect(opsAttentionReason({...at, state: 'running', message: OPS_ATTENTION_MESSAGES.trust})).toBeUndefined();
    const receipt = {...at, state: 'needs-attention' as const, message: OPS_ATTENTION_MESSAGES.approval};
    expect(withOpsAttention<Record<string, unknown>>({receipt})).toEqual({receipt, attention: 'approval'});
    expect(withOpsAttention<Record<string, unknown>>({devices: [{displayName: '3호', receipt}, {displayName: '2호', error: {code: 'X'}}]}))
      .toEqual({devices: [{displayName: '3호', receipt, attention: 'approval'}, {displayName: '2호', error: {code: 'X'}}]});
    // The receipt itself keeps its exact keys (older readers refuse any other key).
    expect(normalizeOpsReceipt(receipt)).toEqual(receipt);
    // The local MCP HTTP answer carries it.
    const response = await handleOpsRequestMcpHttp(new Request('http://127.0.0.1/api/agent-dialogue/ops-mcp', {method: 'POST',
      body: JSON.stringify({operation: 'wait', endpointId: endpoint, requestId: at.requestId})}),
    {authorize: () => true, dispatch: async () => ({version: 'ops-request-v1', receipt})});
    expect(await response.json()).toEqual({success: true, version: 'ops-request-v1', receipt, attention: 'approval'});
  });
});

// Review 2026-12-11: every later send of a question's ID keeps its access. The follow-up timer and the Rooms buttons resend
// the saved text with no mode; without the ledger's access a receiver that never admitted the first attempt would run the
// question as an ordinary task with a full worker.
describe('a question keeps its access on every later send of the same ID (2026-12-11 review)', () => {
  const ledgerKey = {read: async () => Buffer.alloc(32, 9), create: async () => Buffer.alloc(32, 9)};
  const queued = (requestId: unknown) => ({ok: true, body: {receipt: {version: 'ops-request-v1', requestId, state: 'queued', createdAt: 1, updatedAt: 1, windowOpened: false}}});
  function sender(reach: (request: Record<string, unknown>, endpointId: string) => Record<string, unknown> | Promise<Record<string, unknown>>) {
    const dir = mkdtempSync(join(tmpdir(), 'atz-ops-question-ledger-'));roots.push(dir);
    const ledger = new OpsSentLedger(dir, ledgerKey);
    const wire: (Record<string, unknown> & {to: string})[] = [];
    let now = Date.parse('2026-12-11T12:00:00Z');
    const dispatch = createOpsRequestDispatch({host: {complete: async () => {throw Error('not used');}}, ledger, now: () => now, sleep: async () => {},
      devices: devices([endpoint, 'receiver', '3호'], [endpoint2, 'receiver-2', '2호']),
      call: async (to, request) => {wire.push({...request, to});return reach(request, to);}});
    return {ledger, wire, dispatch, advance: (ms: number) => {now += ms;}, now: () => now};
  }
  const offline = () => {throw new AgentDialogueHostError('AGENT_DIALOGUE_CONTROL_UNREACHED', AGENT_DIALOGUE_CONTROL_UNREACHED_TEXT, 409, 'not-sent');};

  test('the follow-up timer resubmits a question that never left with its access, not as a task', async () => {
    let online = false;
    const s = sender(request => online ? queued(request.requestId) : offline());
    const requestId = crypto.randomUUID();
    await expect(s.dispatch({operation: 'submit', endpointId: endpoint, requestId, text: '상태?', mode: 'question'})).rejects.toThrow();
    const [row] = (await s.ledger.list()).requests;
    expect([row!.followUp, opsSentPhase(row!), opsSentFollowUp(row!, s.now() + 15_000)]).toEqual([true, 'not-sent', 'submit']);
    // The window and the phone never see the access: it stays inside the sidecar's ledger.
    expect(Object.hasOwn(row!, 'access')).toBe(false);
    online = true;s.advance(15_000);
    const finisher = new OpsSentFinisher({list: () => s.ledger.list({limit: 200}), devices: devices([endpoint, 'receiver', '3호']), dispatch: r => s.dispatch(r), now: s.now});
    expect(await finisher.tick()).toEqual({acted: 1});
    expect(s.wire.map(w => [w.operation, w.requestId, w.access, w.text])).toEqual([
      ['submit', requestId, OPS_EXTERNAL_QUESTION_ACCESS, opsFanoutText('상태?')],
      ['submit', requestId, OPS_EXTERNAL_QUESTION_ACCESS, opsFanoutText('상태?')]]);
    expect(opsSentPhase((await s.ledger.list()).requests[0]!)).toBe('pending');
  });

  test('「같은 요청 다시 보내기」 to a receiver too old for questions sends the access again and is refused again', async () => {
    const s = sender(request => Object.hasOwn(request, 'access') ? {ok: false, error: OPS_REQUEST_UNSUPPORTED_MESSAGE} : queued(request.requestId));
    const requestId = crypto.randomUUID();
    await expect(s.dispatch({operation: 'submit', endpointId: endpoint, requestId, text: '상태?', mode: 'question'})).rejects.toMatchObject({code: 'OPS_HOST_OUTDATED'});
    const [row] = (await s.ledger.list()).requests;
    expect(opsSentPhase(row!)).toBe('refused');
    // Both window shapes: the room's bound submit (ops-action with expectedDeviceId) and the plain one. Neither carries a mode.
    await expect(s.dispatch.submitToDevice({operation: 'submit', endpointId: endpoint, requestId, text: row!.text}, 'receiver')).rejects.toMatchObject({code: 'OPS_HOST_OUTDATED'});
    await expect(s.dispatch({operation: 'submit', endpointId: endpoint, requestId, text: row!.text})).rejects.toMatchObject({code: 'OPS_HOST_OUTDATED'});
    expect(s.wire).toHaveLength(3);
    for (const sent of s.wire) expect(sent).toMatchObject({operation: 'submit', requestId, access: OPS_EXTERNAL_QUESTION_ACCESS, text: opsFanoutText('상태?')});
  });

  test('an ordinary task\'s ID never becomes a question; nothing is sent', async () => {
    const s = sender(request => queued(request.requestId));
    const requestId = crypto.randomUUID();
    await s.dispatch({operation: 'submit', endpointId: endpoint, requestId, text: opsFanoutText('상태?')});
    await expect(s.dispatch({operation: 'submit', endpointId: endpoint, requestId, text: '상태?', mode: 'question'})).rejects.toThrow(OPS_SENT_MODE_CHANGED);
    expect(s.wire).toHaveLength(1);
    expect(Object.hasOwn(s.wire[0]!, 'access')).toBe(false);
  });

  test('re-asking a question fan-out (「같은 질문 다시 보내기」, 「이 기기에도 묻기」) carries the access to the device not reached', async () => {
    let reachable = new Set([endpoint]);
    const s = sender((request, to) => reachable.has(to) ? queued(request.requestId) : offline());
    const fanoutId = crypto.randomUUID(), question = '요즘 무엇을 하고 있나요?';
    const first = await s.dispatch({operation: 'ask', fanoutId, question, endpointIds: [endpoint, endpoint2], mode: 'question'}) as {devices: {endpointId: string; error?: {outcome: string}}[]};
    expect(first.devices.find(d => d.endpointId === endpoint2)?.error?.outcome).toBe('not-sent');
    const [row] = (await s.ledger.list()).fanouts;
    expect(Object.hasOwn(row!, 'access')).toBe(false);
    reachable = new Set([endpoint, endpoint2]);s.wire.length = 0;
    // The Rooms window's exact shapes: no mode.
    await s.dispatch({operation: 'ask', fanoutId, question: row!.question, endpointIds: [endpoint2]});
    await s.dispatch({operation: 'ask', fanoutId, question: row!.question});
    expect(s.wire.length).toBeGreaterThanOrEqual(2);
    for (const sent of s.wire) expect(sent).toMatchObject({operation: 'submit', access: OPS_EXTERNAL_QUESTION_ACCESS, text: OPS_FANOUT_HEADER + question});
    expect(s.wire[0]).toMatchObject({to: endpoint2, requestId: deriveFanoutRequestId(fanoutId, endpoint2)});
    // An ordinary fan-out never turns into a question under its ID.
    const plain = crypto.randomUUID();
    await s.dispatch({operation: 'ask', fanoutId: plain, question, endpointIds: [endpoint]});
    const before = s.wire.length;
    await expect(s.dispatch({operation: 'ask', fanoutId: plain, question, endpointIds: [endpoint], mode: 'question'})).rejects.toThrow(OPS_SENT_MODE_CHANGED);
    expect(s.wire.length).toBe(before);
  });

  test('the ask tool tells a retry to keep the mode, as submit does', () => {
    for (const name of ['agentstoz_use_submit_ops_request', 'agentstoz_use_ask_community_ops'])
      expect(OPS_REQUEST_MCP_TOOLS.find(t => t.name === name)!.description).toContain('Keep the same mode on a retry.');
  });
});
