import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {AgentContacts, ContactDelivery} from './agentContact';
import type {ManagedMcpContact} from './managedMcpSession';
import {isOrcaTerminalHandle, showOrcaTerminal, type OrcaRun} from './orcaTerminalContact';

/**
 * Conversations a team reaches that are not Workrooms: an AI already open in an Orca terminal, as a member or as the leader.
 * The team keeps the terminal handle where it keeps a Workroom's session ID; every host call tells them apart by its shape.
 */
export interface TeamConversationDeps {
  orca(): OrcaRun | null;
  contacts: AgentContacts;
  /** What a session number (atzs_…) of 세션 목록 stands for now; null when this host cannot reach it. */
  contactForNumber(number: string): Promise<ManagedMcpContact | null> | ManagedMcpContact | null;
  /** The folder its tool connection works in. Orca gives none for a floating terminal. */
  folder(terminal: string): string | null;
  now?(): number;
}
const SEEN_MS = 5_000;
/** Not a type guard: a Workroom ID is a string too, and narrowing it away would leave `never` behind. */
export const isTeamConversation = (id: string): boolean => isOrcaTerminalHandle(id);

export class TeamConversations {
  #seen = new Map<string, {agent: AiTerminalAgent; state: 'running' | 'exited' | 'unknown'; at: number}>();
  constructor(private readonly deps: TeamConversationDeps) {}
  #now() { return (this.deps.now ?? Date.now)(); }

  /** A session number becomes the Workroom or terminal it names. Anything else is already an address. */
  async address(id: string): Promise<string | null> {
    if (!/^atzs_[a-f0-9]{32}$/.test(id)) return id;
    const contact = await this.deps.contactForNumber(id);
    return !contact ? null : contact.kind === 'workroom' ? contact.sessionId : contact.terminal;
  }
  /**
   * `cwd`: the folder its tool connection works in, when it has connected. `orcaWorktree`: the worktree Orca opened that
   * terminal in — not necessarily the conversation's folder, so it is kept apart and labelled wherever it is used.
   */
  async read(terminal: string): Promise<{agent: AiTerminalAgent; title: string | null; cwd: string | null; orcaWorktree: string | null} | null> {
    const run = this.deps.orca(), seen = run && await showOrcaTerminal(run, terminal);
    if (seen?.state !== 'agent') return null;
    this.#seen.set(terminal, {agent: seen.terminal.agent, state: 'running', at: this.#now()});
    return {agent: seen.terminal.agent, title: seen.terminal.title, cwd: this.deps.folder(terminal), orcaWorktree: seen.terminal.worktreePath};
  }
  /**
   * What the last look at Orca said — the same `orca terminal show` the session card reads. Never `exited` for an Orca that
   * did not answer, and never `running` for a terminal nobody has looked at in this run (`unknown`, 2026-12-20: a closed
   * partner read as running because nothing looked again).
   */
  state(terminal: string): 'running' | 'exited' | 'unknown' { return this.#seen.get(terminal)?.state ?? 'unknown'; }
  /**
   * Looks again at conversations not seen for a few seconds. `agent`: another AI in that terminal is not this conversation.
   * A terminal Orca no longer has, or one with no AI left in it, has ended: the team saw it open when it joined. An Orca that
   * does not answer leaves it `unknown`, not the last thing it said.
   */
  async refresh(conversations: ReadonlyArray<{terminal: string; agent: AiTerminalAgent}>): Promise<void> {
    const run = this.deps.orca();
    await Promise.all(conversations.map(async ({terminal, agent}) => {
      if ((this.#seen.get(terminal)?.at ?? -Infinity) > this.#now() - SEEN_MS) return;
      const seen = run ? await showOrcaTerminal(run, terminal) : {state: 'unreachable' as const};
      this.#seen.set(terminal, {agent, at: this.#now(),
        state: seen.state === 'unreachable' ? 'unknown' : seen.state === 'agent' && seen.terminal.agent === agent ? 'running' : 'exited'});
    }));
  }
  /**
   * One message. `waiting`: a person's draft is in the way, and `later` says how it ended. `delivered`: Orca accepted it
   * as mail for that AI and returned the mail's ID — more than `written`, which only says the write went through.
   */
  async say(input: {to: ManagedMcpContact; from: ManagedMcpContact | null; subject: string; text: string; requestId: string; needed?: () => boolean; later?: (delivery: ContactDelivery) => void}): Promise<TeamSayState> {
    const result = await this.deps.contacts.deliver(`${input.to.kind === 'workroom' ? input.to.sessionId : input.to.terminal}:${input.requestId}`, input.needed ?? (() => true),
      () => this.deps.contacts.send(input.to, input.from, input.subject, input.text, input.requestId), undefined, undefined, input.later);
    return result.retrying ? 'waiting' : sayState(result);
  }
}
export type TeamSayState = 'written' | 'delivered' | 'waiting' | 'unknown' | 'not-sent';
/** A contact delivery as a team records it: Orca's mail ID makes a write `delivered`. */
export const sayState = (delivery: ContactDelivery): Exclude<TeamSayState, 'waiting'> => delivery.state === 'written' && delivery.messageId ? 'delivered' : delivery.state;
/** The address a team stores, as a contact. */
export const teamContact = (sessionId: string, agent: AiTerminalAgent | null): ManagedMcpContact => isTeamConversation(sessionId)
  ? {kind: 'orca-terminal', terminal: sessionId, agent: agent ?? '', title: null} : {kind: 'workroom', sessionId};
