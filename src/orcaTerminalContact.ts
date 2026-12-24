import {createHash} from 'node:crypto';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {aiTerminalLocalAgent} from './aiTerminalProtocol';

/**
 * An AI conversation that lives in an Orca terminal: how this host recognizes it as the caller of an agentstoz_use tool,
 * and how it puts one message in front of it.
 *
 * Recognized by process, not by what the AI says: Orca gives every process in a terminal ORCA_TERMINAL_HANDLE, and the
 * MCP server's ancestry (src/workroomCaller.ts) names the AI's own process. Codex hides its environment from MCP servers,
 * so the ancestors are read, nearest first. Like the Workroom hint it identifies and never authorizes: every program here
 * could already call Orca's own CLI.
 */
export const ORCA_TERMINAL_HANDLE = /^term_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isOrcaTerminalHandle = (value: unknown): value is string => typeof value === 'string' && ORCA_TERMINAL_HANDLE.test(value);
/** The handle of the nearest process that has one. `rows` is `ps eww -o pid=,command=`; nothing else in it is kept. */
export function orcaTerminalOfProcesses(processes: readonly number[], rows: string): string | null {
  const handles = new Map<number, string>();
  for (const row of rows.split('\n')) {
    const pid = /^\s*(\d+)\s/.exec(row)?.[1];
    const handle = / ORCA_TERMINAL_HANDLE=(term_[0-9a-f-]{36})(?= |$)/.exec(row)?.[1];
    if (pid && isOrcaTerminalHandle(handle)) handles.set(Number(pid), handle);
  }
  for (const pid of processes) { const found = handles.get(pid); if (found) return found; }
  return null;
}

type Reply = {ok: boolean; result?: unknown; runtimeId?: string; errorCode?: string};
export type OrcaRun = (args: string[], timeoutMs: number) => Promise<Reply>;
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const local = ['--environment', 'local'];
export interface OrcaTerminalAgent {handle: string; agent: AiTerminalAgent; title: string | null; worktreePath: string | null; incarnationId: string; runtimeId: string}

/** Codex and Claude put a turning spinner before the title; the name must not change with it. */
export const orcaTerminalTitle = (title: unknown): string | null =>
  (typeof title === 'string' ? title.replace(/^[\s\u2800-\u28ff✳✶✻✽✢·•∗*◐◓◑◒]+/u, '').trim().slice(0, 120) : '') || null;

/**
 * `none`: Orca answered, and no AI is there — a shell, an ended terminal, or one on another computer.
 * `unreachable`: Orca did not answer, which says nothing about the conversation.
 */
export type OrcaTerminalSeen = {state: 'agent'; terminal: OrcaTerminalAgent} | {state: 'none'} | {state: 'unreachable'};
export async function showOrcaTerminal(run: OrcaRun, handle: string): Promise<OrcaTerminalSeen> {
  if (!isOrcaTerminalHandle(handle)) return {state: 'none'};
  const reply = await run(['terminal', 'show', '--terminal', handle, ...local], 5_000).catch(() => null);
  // The two answers the session card (src/sessionCard.ts orcaTerminal) reads as gone: Orca no longer has that terminal.
  if (!reply?.ok) return {state: reply?.errorCode === 'terminal_handle_stale' || reply?.errorCode === 'terminal_not_found' ? 'none' : 'unreachable'};
  const result = record(reply.result), terminal = record(result?.terminal) ?? result;
  if (!reply.runtimeId || terminal?.handle !== handle) return {state: 'unreachable'};
  if (terminal.connected !== true || terminal.writable !== true || terminal.executionHostId !== 'local'
    || typeof terminal.incarnationId !== 'string' || !aiTerminalLocalAgent(terminal.agentIdentity)) return {state: 'none'};
  return {state: 'agent', terminal: {handle, agent: terminal.agentIdentity as AiTerminalAgent, title: orcaTerminalTitle(terminal.title), incarnationId: terminal.incarnationId,
    runtimeId: reply.runtimeId, worktreePath: typeof terminal.worktreePath === 'string' && terminal.worktreePath.startsWith('/') ? terminal.worktreePath : null}};
}
/** A live terminal with an AI in it, or null: a shell, an ended terminal or one on another computer is never a partner. */
export async function readOrcaTerminalAgent(run: OrcaRun, handle: string): Promise<OrcaTerminalAgent | null> {
  const seen = await showOrcaTerminal(run, handle);
  return seen.state === 'agent' ? seen.terminal : null;
}

/** Orca's retry ID must be a UUID and must come out the same for the same request. */
export function orcaRetryId(scope: string, requestId: string): string {
  const hex = createHash('sha256').update(JSON.stringify(['agentstoz-orca-contact', scope, requestId])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * What Codex shows in an empty composer. Any other text there may be a person's draft.
 *
 * Known false positive (2026-12-20 real-run QA): Orca reports Claude Code's grey prompt suggestion — text Claude shows in an
 * empty composer and never submits on its own — as `draft`, and with --screen it is also on the ❯ row. Neither field carries
 * the dim styling that tells it apart, so a typed message waits behind it (retried for 10 minutes, then kept in the team
 * record) as it would behind a person's real draft. That is left as is on purpose: no reliable signal separates the two, and
 * typing behind a real draft would send the person's half-written text. Orca mail (a sender that is itself an Orca terminal)
 * never reads the composer and is not affected.
 */
const CODEX_EMPTY = /^\s*›\s*(?:Ask Codex to do anything)?\s*$/;
const CLAUDE_EMPTY = /^\s*❯\s*$/;
/** The prompt mark of an AI whose empty composer this host can recognize; null for any other. */
const composerMark = (agent: AiTerminalAgent) => agent === 'codex' ? '›' : agent === 'claude' ? '❯' : null;
export function orcaComposerEmpty(agent: AiTerminalAgent, terminal: Record<string, unknown>): boolean {
  const rows = terminal.tail;
  if (terminal.source !== 'screen' || !Array.isArray(rows) || !rows.every(row => typeof row === 'string')) return false;
  if (typeof terminal.draft === 'string' && terminal.draft.trim()) return false;
  const mark = composerMark(agent);
  const prompt = mark && (rows as string[]).findLast(row => row.trimStart().startsWith(mark));
  return !!prompt && (agent === 'codex' ? CODEX_EMPTY : CLAUDE_EMPTY).test(prompt);
}

/**
 * The ID of the mail `orca orchestration send --json` accepted. Orca 1.4.310 answers {result: {messageId, warnings}} (live
 * test 2026-12-20: reading only the older {result: {message: {id}}} left every delivered message `written`); the older shape
 * is still read for earlier Orca builds. A blank or non-text ID is no receipt.
 */
export function orcaSentMessageId(result: unknown): string | null {
  const body = record(result);
  for (const id of [body?.messageId, record(body?.message)?.id]) if (typeof id === 'string' && id.trim()) return id.trim().slice(0, 200);
  return null;
}
/** Orca answered and said no. A timeout or an unreadable answer is not a refusal: the message may be there. */
const refused = (reply: Reply | null) => !!reply && !reply.ok && !!reply.errorCode && reply.errorCode !== 'runtime_timeout';
/** `messageId`: the ID Orca gave the mail it now holds for that AI — its own receipt that the message is there. */
export type OrcaContactDelivery = {state: 'written' | 'unknown' | 'not-sent'; reason?: 'gone' | 'draft' | 'refused'; messageId?: string};
/**
 * One message into an Orca terminal, once. From another Orca terminal it goes as Orca's own mail, which Orca shows to the
 * AI without touching what a person is typing. From anywhere else there is no sender terminal to name, so it is typed as a
 * prompt, and only into an empty composer: pasting behind a draft would send the draft too. A busy AI takes it next.
 */
export async function sendToOrcaTerminal(run: OrcaRun, input: {to: string; agent?: string; from?: string | null; subject: string; text: string; requestId: string}): Promise<OrcaContactDelivery> {
  const target = await readOrcaTerminalAgent(run, input.to);
  // Another AI now runs in that terminal: the conversation this message was for has ended.
  if (!target || input.agent && target.agent !== input.agent) return {state: 'not-sent', reason: 'gone'};
  const retry = ['--retry-request', orcaRetryId(input.to, input.requestId)];
  if (input.from && isOrcaTerminalHandle(input.from) && input.from !== input.to) {
    const sent = await run(['orchestration', 'send', '--to', input.to, '--from', input.from, '--type', 'status', '--subject', input.subject.replace(/\s+/g, ' ').slice(0, 160),
      '--body', input.text, ...retry, ...local], 15_000).catch(() => null);
    const messageId = orcaSentMessageId(sent?.result);
    return sent?.ok ? {state: 'written', ...(messageId ? {messageId} : {})}
      : refused(sent) ? {state: 'not-sent', reason: 'refused'} : {state: 'unknown'};
  }
  // An AI whose empty composer this host cannot tell from a draft (Hermes, agy, a generic CLI) is never typed into: its
  // composer would read as a draft forever (2026-12-20 live test: a member's message to a Hermes leader sat `waiting` for
  // ten minutes). It gets Orca's own mail with no sender terminal, which never touches the composer; Orca's refusal is final.
  if (!composerMark(target.agent)) {
    const sent = await run(['orchestration', 'send', '--to', input.to, '--type', 'status', '--subject', input.subject.replace(/\s+/g, ' ').slice(0, 160),
      '--body', input.text, ...retry, ...local], 15_000).catch(() => null);
    const messageId = orcaSentMessageId(sent?.result);
    return sent?.ok ? {state: 'written', ...(messageId ? {messageId} : {})}
      : refused(sent) ? {state: 'not-sent', reason: 'refused'} : {state: 'unknown'};
  }
  const read = await run(['terminal', 'read', '--terminal', input.to, '--screen', '--limit', '80', ...local], 8_000).catch(() => null);
  const terminal = record(record(read?.result)?.terminal);
  if (!read?.ok || read.runtimeId !== target.runtimeId || terminal?.handle !== input.to || !orcaComposerEmpty(target.agent, terminal)) return {state: 'not-sent', reason: 'draft'};
  const sent = await run(['terminal', 'send', '--terminal', input.to, '--text', input.text, '--enter', '--wait-submit', '2', ...retry, ...local], 30_000).catch(() => null);
  const send = record(record(sent?.result)?.send), prompt = record(send?.prompt);
  if (refused(sent)) return {state: 'not-sent', reason: 'refused'};
  if (!sent?.ok || send?.handle !== input.to || prompt && prompt.processIncarnation !== target.incarnationId) return {state: 'unknown'};
  return send.accepted === true ? {state: 'written'} : send.accepted === false ? {state: 'not-sent', reason: 'refused'} : {state: 'unknown'};
}
