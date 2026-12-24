import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedSessionNumber, selectManagedSessions } from '../src/managedSessionDirectory';
import { managedMcpHeaders, managedMcpOwner, ManagedMcpSessions, readManagedMcpHeaders } from '../src/managedMcpSession';
import { managedOrcaChats } from '../src/managedOrcaSessionDirectory';
import { parseManagedSessionMessage } from '../src/managedSessionMessageProtocol';
import { ManagedSessionMailbox } from '../src/managedSessionMessages';

const a = 'b673a84c-9e07-4a0f-8a2d-9789e55bcfc5';
const b = '9c384eb0-f764-407a-ae7a-6561bb02bbac';
const projects = [
  { targetId: 'dev', projectId: 'dev', root: '/projects/개발', title: '개발' },
  { targetId: 'nested', projectId: 'nested', root: '/projects/개발/tools', title: 'tools' },
];
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('any profile-connected app can bind without a provider allowlist, with non-ASCII workspace paths', () => {
  const headers = new Headers(managedMcpHeaders(a, '/projects/개발', 'New MCP Client'));
  expect(readManagedMcpHeaders(headers)).toEqual({ instanceId: a, cwd: '/projects/개발', clientName: 'New MCP Client' });
  const registry = new ManagedMcpSessions();
  expect(registry.bind(a, projects[0]!)).toBe(true);
  expect(registry.bind(a, projects[1]!)).toBe(false);
  expect(registry.bind(b, projects[0]!)).toBe(true);
  const rows = selectManagedSessions({
    candidates: registry.list(projects[0]!), projectId: 'dev', storeId: 'test-device', targetIds: new Set(['dev']),
  }).sessions;
  expect(new Set(rows.map(row => row.sessionNumber)).size).toBe(2);
  expect(rows.map(row => row.route)).toEqual([{ surface: 'mcp' }, { surface: 'mcp' }]);
  expect(JSON.stringify(rows)).not.toContain(a);
  expect(managedSessionNumber('test-device', 'dev', registry.owned(a, projects[0]!)!)).toBe(rows[1]!.sessionNumber);
});

test('choosing a project over canonical paths never misses a nested or ambiguous registration', () => {
  const targets = projects.map(p => ({ ...p, cwd: p.root }));
  const canonical = (p: string) => p === '/alias' ? '/projects/개발/tools' : p === '/missing' ? null : p;
  expect(managedMcpOwner('/alias', targets, canonical, true)).toEqual({ kind: 'registered', target: targets[1]! });
  expect(managedMcpOwner('/alias', targets, canonical, false)).toEqual({ kind: 'registered', target: targets[1]! });
  expect(managedMcpOwner('/projects/개발/tools/src', targets, canonical, false)).toEqual({ kind: 'uncertain' });
  expect(managedMcpOwner('/projects/개발-tools', targets, canonical, true)).toEqual({ kind: 'unregistered' });
  expect(managedMcpOwner('/missing', targets, canonical, true)).toEqual({ kind: 'uncertain' });
  expect(managedMcpOwner('/alias', [...targets, { ...targets[1]!, projectId: 'other' }], canonical, true)).toEqual({ kind: 'uncertain' });
});

test('Orca chat attaches only through a unique verified local workspace and never guesses terminal cwd', () => {
  const agents = { ok: true, runtimeId: 'local-runtime', result: { truncated: false, agents: [
    { orcaSessionId: a, kind: 'chat', hostId: 'local', agent: 'claude', worktreeId: 'w', title: 'direct chat' },
    { orcaSessionId: b, kind: 'terminal', hostId: 'local', agent: 'claude', worktreeId: 'w' },
    { orcaSessionId: 'shared-peer', kind: 'chat', hostId: 'remote', agent: 'claude', worktreeId: 'w' },
  ] } };
  const worktrees = { ok: true, runtimeId: 'local-runtime', result: { truncated: false, worktrees: [{ id: 'w', path: '/verified', hostId: 'local' }] } };
  const input = { agents, worktrees, targetForRoot: (path: string) => path === '/verified' ? 'dev' : null, title: (s: string) => s };
  expect(managedOrcaChats(input)).toEqual({ complete: true, candidates: [{
    targetId: 'dev', agent: 'claude', title: 'direct chat', identity: a, route: { surface: 'orca', orcaSessionId: a },
    orca: {orcaSessionId: a, worktreeId: 'w', runtimeId: 'local-runtime'},
  }], bindings: new Map([[a,{runtimeId:'local-runtime',worktreeId:'w',state:'unknown'}]]) });
  const available = managedOrcaChats({...input, canFollowUp:true});
  const publicRows = selectManagedSessions({storeId:'device',projectId:'dev',targetIds:new Set(['dev']),candidates:available.candidates});
  expect(publicRows.sessions).toMatchObject([{route:{surface:'orca',orcaSessionId:a},canFollowUp:true}]);
  expect(publicRows.sessions[0]).not.toHaveProperty('orca');
  const sameIdInAnotherWorkspace = { ...input,
    agents: {...agents, result:{...agents.result, agents:[...agents.result.agents, {...agents.result.agents[0], worktreeId:'w2'}]}},
    worktrees: {...worktrees, result:{...worktrees.result, worktrees:[...worktrees.result.worktrees, {id:'w2',path:'/verified',hostId:'local'}]}}
  };
  expect(managedOrcaChats(sameIdInAnotherWorkspace).candidates).toEqual([]);
  expect(managedOrcaChats({...input, canFollowUp:true, agents:{...agents,result:{...agents.result,truncated:true}}}).candidates[0])
    .not.toHaveProperty('canFollowUp');
  expect(managedOrcaChats({ ...input, worktrees: { ...worktrees, runtimeId: 'changed-runtime' } }))
    .toEqual({ complete: false, candidates: [] });
  expect(managedOrcaChats({ ...input, worktrees: { ok: true, runtimeId: 'local-runtime', result: {
    truncated: true, worktrees: [...worktrees.result.worktrees, { id: 'w', path: '/other', hostId: 'local' }],
  } } })).toEqual({ complete: false, candidates: [], bindings:new Map() });
});

test('queued messages survive reopening, replay the original receipt, and acknowledge only in the recipient inbox', () => {
  const root = mkdtempSync(join(tmpdir(), 'managed-inbox-')); dirs.push(root);
  let box = new ManagedSessionMailbox(root, () => 2500);
  const input = { operation: 'send' as const, sessionNumber: 'atzs_' + 'b'.repeat(32), requestId: 'teams-task.1', text: '검증 결과 확인' };
  const from = 'atzs_' + 'a'.repeat(32);
  const original = box.send('project', from, input);
  expect(original.state).toBe('queued');
  box.close();
  box = new ManagedSessionMailbox(root, () => 4000);
  try {
    expect(box.send('project', from, input, false)).toEqual(original);
    expect(() => box.send('project', from, { ...input, text: 'changed' })).toThrow();
    expect(() => box.send('project', from, { ...input, requestId: 'offline-new-message' }, false)).toThrow();
    expect(box.inbox('other', input.sessionNumber).messages).toEqual([]);
    expect(box.inbox('project', input.sessionNumber).messages).toEqual([{ ...original, text: input.text }]);
    expect(() => box.acknowledge('project', from, original.id)).toThrow();
    expect(box.acknowledge('project', input.sessionNumber, original.id).state).toBe('acknowledged');
    expect(box.inbox('project', input.sessionNumber).messages).toEqual([]);
    expect(box.send('project', from, input).state).toBe('acknowledged');
  } finally { box.close(); }
});

test('protocol rejects a forged handle, embedded control codes, and invalid idempotency keys', () => {
  expect(parseManagedSessionMessage({ operation: 'inbox' })).toEqual({ operation: 'inbox' });
  expect(() => parseManagedSessionMessage({ operation: 'bind', handle: 'term_arbitrary' })).toThrow();
  expect(() => parseManagedSessionMessage({ operation: 'send', sessionNumber: 'atzs_' + '1'.repeat(32), requestId: 'ok', text: '\u001b[2J' })).toThrow();
  expect(() => parseManagedSessionMessage({ operation: 'send', sessionNumber: 'atzs_' + '1'.repeat(32), requestId: '../../bad', text: 'ok' })).toThrow();
});

test('an active connection can wait for a peer and a timeout does not acknowledge anything', async () => {
  const root = mkdtempSync(join(tmpdir(), 'managed-inbox-wait-')); dirs.push(root);
  const box = new ManagedSessionMailbox(root);
  const target = 'atzs_' + 'b'.repeat(32);
  try {
    const pending = box.wait('dev', target, 2000);
    await expect(box.wait('dev', target, 250)).rejects.toThrow();
    box.send('dev', 'atzs_' + 'a'.repeat(32), { operation: 'send', sessionNumber: target, requestId: 'awaited', text: 'ready' });
    expect(await pending).toMatchObject({ timedOut: false, messages: [{ state: 'queued', text: 'ready' }] });
    expect(await box.wait('another-project', target, 250)).toEqual({ messages: [], more: false, timedOut: true });
    expect(box.inbox('dev', target).messages).toHaveLength(1);
  } finally { box.close(); }
});

// T2 phase 1: the host names an inbox number a caller could not find. entries() spans every project and number a lookup
// can hit, and drops a connection the TTL has pruned, the same as list().
test('entries() yields every live connection with the candidate its number is hashed from, and prunes expired ones', () => {
  let now = 1_000;
  const registry = new ManagedMcpSessions(() => now);
  expect(registry.bind(a, projects[0]!)).toBe(true);
  expect(registry.bind(b, projects[1]!)).toBe(true);
  const entries = registry.entries();
  expect(entries.map(entry => entry.project)).toEqual([projects[0]!, projects[1]!]);
  expect(managedSessionNumber('test-device', 'dev', entries[0]!.candidate)).toBe(managedSessionNumber('test-device', 'dev', registry.owned(a, projects[0]!)!));
  expect(entries[1]!.candidate).toEqual(registry.list(projects[1]!)[0]!);
  now += 24 * 60 * 60_000;
  expect(registry.entries()).toEqual([]);
});
