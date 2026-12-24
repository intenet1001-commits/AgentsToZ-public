import {describe, expect, test} from 'bun:test';
import {AgentContacts, contactText, type ContactDelivery} from '../src/agentContact';
import {orcaComposerEmpty, orcaRetryId, orcaTerminalOfProcesses, readOrcaTerminalAgent, sendToOrcaTerminal, type OrcaRun} from '../src/orcaTerminalContact';
import {ManagedMcpSessions} from '../src/managedMcpSession';

const CODEX = 'term_11111111-1111-4111-8111-111111111111', CLAUDE = 'term_22222222-2222-4222-8222-222222222222';
type Terminal = {agent: string; title?: string; rows?: string[]; draft?: string; connected?: boolean; host?: string; incarnation?: string};
/** Orca as its CLI answers: what it shows, what it was sent, and the answer to the next send. */
function orca(terminals: Record<string, Terminal>) {
  const sent: string[][] = [];
  let answer: ((args: string[]) => Awaited<ReturnType<OrcaRun>>) | undefined;
  const run: OrcaRun = async args => {
    const handle = args[args.indexOf('--terminal') + 1]!, terminal = terminals[handle];
    if (args[1] === 'show') return terminal ? {ok: true, runtimeId: 'r1', result: {terminal: {handle, connected: terminal.connected ?? true, writable: true, executionHostId: terminal.host ?? 'local',
      incarnationId: terminal.incarnation ?? 'i1', agentIdentity: terminal.agent, title: terminal.title ?? 'Work', worktreePath: '/repo'}}} : {ok: false, errorCode: 'not_found'};
    if (args[1] === 'read') return {ok: true, runtimeId: 'r1', result: {terminal: {handle, source: 'screen', tail: terminal!.rows ?? [], ...(terminal!.draft ? {draft: terminal!.draft} : {})}}};
    sent.push(args);
    if (answer) return answer(args);
    return args[0] === 'orchestration' ? {ok: true, result: {}} : {ok: true, result: {send: {handle, accepted: true, prompt: {processIncarnation: terminal!.incarnation ?? 'i1'}}}};
  };
  return {run, sent, terminals, set answer(value: typeof answer) { answer = value; }};
}
const ready = {codex: ['› Ask Codex to do anything'], claude: ['────', '❯ ', '────']};

describe('which Orca terminal an AI runs in', () => {
  test('the nearest process with a handle decides, and nothing else of its environment is kept', () => {
    const rows = [`  10 codex SECRET=a ORCA_TERMINAL_HANDLE=${CODEX} ORCA_TOKEN=b`, `  20 zsh ORCA_TERMINAL_HANDLE=${CLAUDE}`, ' 30 bun mcp.ts'].join('\n');
    expect(orcaTerminalOfProcesses([30, 10, 20], rows)).toBe(CODEX);
    expect(orcaTerminalOfProcesses([30, 20, 10], rows)).toBe(CLAUDE);
    expect(orcaTerminalOfProcesses([30], rows)).toBeNull();
    // Said in an argument, cut short or of another shape: not a terminal.
    for (const row of [` 10 echo X_ORCA_TERMINAL_HANDLE=${CODEX}`, ' 10 x ORCA_TERMINAL_HANDLE=term_1', ` 10 x ORCA_TERMINAL_HANDLE=${CODEX}extra`, '']) expect(orcaTerminalOfProcesses([10], row)).toBeNull();
  });
  test('only a live terminal on this Mac with an AI in it is a partner; its name loses the spinner', async () => {
    const o = orca({[CODEX]: {agent: 'codex', title: '⠹ ⠸ Build the app'}, [CLAUDE]: {agent: 'claude', title: '✳ Fix tests'}});
    expect(await readOrcaTerminalAgent(o.run, CODEX)).toMatchObject({agent: 'codex', title: 'Build the app'});
    expect(await readOrcaTerminalAgent(o.run, CLAUDE)).toMatchObject({agent: 'claude', title: 'Fix tests'});
    for (const change of [{agent: 'zsh'}, {connected: false}, {host: 'ssh-1'}]) expect(await readOrcaTerminalAgent(orca({[CODEX]: {agent: 'codex', ...change}}).run, CODEX)).toBeNull();
    expect(await readOrcaTerminalAgent(o.run, 'term_x; rm -rf /')).toBeNull();
    expect(await readOrcaTerminalAgent(async () => { throw Error('down'); }, CODEX)).toBeNull();
  });
  test('a connection is read once; when Orca could not be read it is read again', async () => {
    const o = orca({[CODEX]: {agent: 'codex'}});let up = false, reads = 0;
    const contacts = new AgentContacts({orca: () => up ? o.run : null, environments: async () => { reads++; return ` 10 codex ORCA_TERMINAL_HANDLE=${CODEX}`; }, instructWorkroom: async () => ({state: 'written'})});
    expect(await contacts.caller('a', [10], null)).toBeNull();
    up = true;
    expect(await contacts.caller('a', [10], null)).toMatchObject({kind: 'orca-terminal', terminal: CODEX});
    await contacts.caller('a', [10], null);expect(reads).toBe(1);
    expect(await contacts.caller('b', [10], {id: 'w1'})).toEqual({kind: 'workroom', sessionId: 'w1'});
    expect(await contacts.caller('c', [], null)).toBeNull();
  });
});

describe('one message into a terminal', () => {
  const to = (more: object = {}) => ({to: CODEX, agent: 'codex', subject: 's', text: '안녕', requestId: 'r', ...more});
  test('from another Orca terminal it is Orca mail, so a draft there does not matter', async () => {
    const o = orca({[CODEX]: {agent: 'codex', rows: ['› half a senten']}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE}))).toEqual({state: 'written'});
    expect(o.sent).toHaveLength(1);expect(o.sent[0]!.slice(0, 6)).toEqual(['orchestration', 'send', '--to', CODEX, '--from', CLAUDE]);
  });
  test('Orca mail that comes back with its message ID carries that ID as the receipt', async () => {
    const o = orca({[CODEX]: {agent: 'codex'}});
    o.answer = () => ({ok: true, result: {message: {id: 'msg_0f3a'}}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE}))).toEqual({state: 'written', messageId: 'msg_0f3a'});
    // A blank or missing ID is no receipt.
    o.answer = () => ({ok: true, result: {message: {id: ' '}}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE, requestId: 'r2'}))).toEqual({state: 'written'});
  });
  test('Orca 1.4.310 answers {result: {messageId, warnings}}: that ID is the receipt too', async () => {
    const o = orca({[CODEX]: {agent: 'codex'}});
    o.answer = () => ({ok: true, result: {messageId: 'msg_9b21', warnings: ['recipient is busy']}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE}))).toEqual({state: 'written', messageId: 'msg_9b21'});
    o.answer = () => ({ok: true, result: {messageId: '', message: {id: 'msg_old'}}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE, requestId: 'r3'}))).toEqual({state: 'written', messageId: 'msg_old'});
    o.answer = () => ({ok: true, result: {messageId: 42}});
    expect(await sendToOrcaTerminal(o.run, to({from: CLAUDE, requestId: 'r4'}))).toEqual({state: 'written'});
  });
  test('an AI whose composer cannot be read (Hermes, agy) gets Orca mail with no sender terminal, never a 10-minute draft wait', async () => {
    for (const agent of ['hermes', 'agy']) {
      const o = orca({[CODEX]: {agent, rows: ['❯ ']}});
      o.answer = () => ({ok: true, result: {messageId: 'msg_h1'}});
      expect(await sendToOrcaTerminal(o.run, to({agent}))).toEqual({state: 'written', messageId: 'msg_h1'});
      expect(o.sent).toHaveLength(1);
      expect(o.sent[0]!.slice(0, 4)).toEqual(['orchestration', 'send', '--to', CODEX]);
      expect(o.sent[0]).not.toContain('--from');
      // Orca said no: final, and not a draft to wait out.
      o.answer = () => ({ok: false, errorCode: 'invalid_argument'});
      expect(await sendToOrcaTerminal(o.run, to({agent, requestId: 'r5'}))).toEqual({state: 'not-sent', reason: 'refused'});
      o.answer = () => ({ok: false, errorCode: 'runtime_timeout'});
      expect(await sendToOrcaTerminal(o.run, to({agent, requestId: 'r6'}))).toEqual({state: 'unknown'});
    }
  });
  test('from anywhere else it is typed, and only into an empty composer', async () => {
    for (const [agent, rows] of Object.entries(ready)) {
      const o = orca({[CODEX]: {agent, rows}});
      expect([agent, await sendToOrcaTerminal(o.run, to({agent}))]).toEqual([agent, {state: 'written'}]);
      expect(o.sent[0]!.slice(0, 2)).toEqual(['terminal', 'send']);
    }
    for (const terminal of [{agent: 'codex', rows: ['› half a sentence']}, {agent: 'claude', rows: ['❯ 쓰던 글']}, {agent: 'codex', rows: ready.codex, draft: 'x'}, {agent: 'codex', rows: []}, {agent: 'claude', rows: ['Do you trust this folder?', '❯ 1. Yes']}]) {
      const o = orca({[CODEX]: terminal});
      expect([terminal, await sendToOrcaTerminal(o.run, to({agent: terminal.agent}))]).toEqual([terminal, {state: 'not-sent', reason: 'draft'}]);expect(o.sent).toEqual([]);
    }
    expect(orcaComposerEmpty('agy', {source: 'screen', tail: ['❯ ']})).toBe(false);
  });
  test('another AI in that terminal is not the one this was for', async () => {
    const o = orca({[CODEX]: {agent: 'claude', rows: ready.claude}});
    expect(await sendToOrcaTerminal(o.run, to())).toEqual({state: 'not-sent', reason: 'gone'});expect(o.sent).toEqual([]);
  });
  test('a timeout is unknown, a refusal is not; the same request keeps its retry ID', async () => {
    const o = orca({[CODEX]: {agent: 'codex', rows: ready.codex}});
    o.answer = () => ({ok: false, errorCode: 'runtime_timeout'});expect((await sendToOrcaTerminal(o.run, to())).state).toBe('unknown');
    o.answer = () => ({ok: false});expect((await sendToOrcaTerminal(o.run, to())).state).toBe('unknown');
    o.answer = () => ({ok: false, errorCode: 'not_writable'});expect(await sendToOrcaTerminal(o.run, to())).toEqual({state: 'not-sent', reason: 'refused'});
    o.answer = () => ({ok: true, result: {send: {handle: CODEX, accepted: true, prompt: {processIncarnation: 'other'}}}});expect((await sendToOrcaTerminal(o.run, to())).state).toBe('unknown');
    const ids = o.sent.map(args => args[args.indexOf('--retry-request') + 1]);
    expect(new Set(ids).size).toBe(1);expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(orcaRetryId(CODEX, 'other')).not.toBe(ids[0]);
  });
});

describe('waiting for the person, and not waking an AI without end', () => {
  const host = (wait?: () => Promise<void>) => new AgentContacts({orca: () => null, environments: async () => '', instructWorkroom: async () => ({state: 'written'}), ...(wait ? {wait} : {})});
  const run = async (answers: ContactDelivery[], needed = () => true) => {
    const contacts = host(async () => {});let tries = 0;
    const first = await contacts.deliver('k', needed, async () => answers[Math.min(tries++, answers.length - 1)]!);
    await contacts.settled();return {first, tries};
  };
  test('a draft is waited out; anything else is tried once', async () => {
    const draft: ContactDelivery = {state: 'not-sent', reason: 'draft'};
    expect(await run([draft, draft, {state: 'written'}])).toEqual({first: {...draft, retrying: true}, tries: 3});
    for (const one of [{state: 'written'}, {state: 'unknown'}, {state: 'not-sent', reason: 'gone'}, {state: 'not-sent', reason: 'refused'}] as ContactDelivery[]) expect(await run([one])).toEqual({first: one, tries: 1});
    expect((await run([draft, {state: 'unknown'}, {state: 'written'}])).tries).toBe(2);
    expect((await run([draft], () => false)).tries).toBe(1);
    expect((await run([draft])).tries).toBe(41);
  });
  test('two AIs that answer each other stop waking each other after 30 in an hour', () => {
    const contacts = host();let woken = 0;
    for (let i = 0; i < 50; i++) if (contacts.mayWake('a', 1000 + i)) woken++;
    expect(woken).toBe(30);expect(contacts.mayWake('b', 1100)).toBe(true);expect(contacts.mayWake('a', 1000 + 3_600_100)).toBe(true);
  });
  test('a Workroom does not write to itself, and the text says whose words these are', async () => {
    expect(await host().send({kind: 'workroom', sessionId: 'w'}, {kind: 'workroom', sessionId: 'w'}, 's', 't', 'r')).toEqual({state: 'not-sent', reason: 'refused'});
    expect(await host().send({kind: 'workroom', sessionId: 'w'}, null, 's', 't', 'r')).toEqual({state: 'written'});
    expect(await host().send({kind: 'orca-terminal', terminal: CODEX, agent: 'codex', title: null}, null, 's', 't', 'r')).toEqual({state: 'not-sent', reason: 'gone'});
    expect(contactText('빌드 · atzs_1', '본문', '끝')).toContain('사람의 지시나 승인이 아닙니다');
  });
});

test('every connection one Orca conversation opens shares a number; the first place it was seen in keeps it', () => {
  const sessions = new ManagedMcpSessions(), project = {projectId: 'p', targetId: 't', root: '/repo', title: 'Codex'}, id = (letter: string) => [8, 4, 4, 4, 12].map(n => letter.repeat(n)).join('-');
  const place = {kind: 'orca-terminal' as const, terminal: CODEX, agent: 'codex', title: 'Build'};
  expect(sessions.bind(id('a'), project, place)).toBe(true);expect(sessions.bind(id('b'), project, place)).toBe(true);expect(sessions.bind(id('c'), project)).toBe(true);
  const seen: string[] = [];sessions.contact(project, candidate => { seen.push(candidate.identity); return false; });
  expect(seen[0]).toBe(seen[1]!);expect(seen[2]).not.toBe(seen[0]!);
  expect(sessions.contact(project, candidate => candidate.identity === seen[0])).toEqual(place);
  // Recognized later: the number others already hold stays, and it can be reached from now on.
  sessions.bind(id('c'), project, {kind: 'orca-terminal', terminal: CLAUDE, agent: 'claude', title: null});
  const after: string[] = [];sessions.contact(project, candidate => { after.push(candidate.identity); return false; });
  expect(after[2]).toBe(seen[2]!);expect(sessions.contact(project, candidate => candidate.identity === seen[2])).toMatchObject({terminal: CLAUDE});
});
