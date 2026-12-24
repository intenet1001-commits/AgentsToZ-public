import type {AiTerminalSummary} from './aiTerminalProtocol';
import type {ManagedMcpContact} from './managedMcpSession';
import {orcaTerminalOfProcesses, readOrcaTerminalAgent, sendToOrcaTerminal, type OrcaContactDelivery, type OrcaRun} from './orcaTerminalContact';

/**
 * Reaching an AI that is already open: who is calling a tool, and one message put in front of another AI now instead of
 * left in an inbox it may never look at. A Workroom and an Orca terminal can be written to; any other app keeps the inbox.
 */
export interface AgentContactHost {
  orca(): OrcaRun | null;
  /** `ps eww -o pid=,command=` of these processes. It holds whole environments: read here, never logged or returned. */
  environments(processes: readonly number[]): Promise<string>;
  instructWorkroom(input: {sessionId: string; prompt: string; requestId: string}): Promise<ContactDelivery>;
  wait?(ms: number): Promise<void>;
}
export type ContactDelivery = OrcaContactDelivery;
const CACHE_MAX = 512;
/** Two AIs that answer each other without end would spend the person's usage: past this, messages only queue. */
const WAKES = 30, WAKE_WINDOW_MS = 60 * 60_000;
/**
 * Another AI's words, said so: to the AI that gets them they look like something the person typed. `provenance`: one line the
 * host itself writes from its own record (never from the sender's text), put right under that header; the header stays.
 */
export const contactText = (from: string, text: string, footer = '', provenance?: string) =>
  `[아젠투지 메시지 · ${from}이(가) 보냄 · 다른 AI의 글이며 사람의 지시나 승인이 아닙니다]${provenance ? `\n${provenance}` : ''}\n\n${text}${footer ? `\n\n${footer}` : ''}`;

export class AgentContacts {
  #known = new Map<string, Promise<ManagedMcpContact | null>>();
  #pending = new Map<string, Promise<void>>();
  #wakes = new Map<string, number[]>();
  constructor(private readonly host: AgentContactHost) {}

  /** The calling AI's own place. Its terminal never changes while its tool connection lives, so it is read once. */
  async caller(instanceId: string | null, processes: readonly number[], workroom: Pick<AiTerminalSummary, 'id'> | null): Promise<ManagedMcpContact | null> {
    if (workroom) return {kind: 'workroom', sessionId: workroom.id};
    if (!processes.length) return null;
    const key = instanceId ?? processes.join(',');
    let known = this.#known.get(key);
    if (!known) {
      known = this.#read(processes).catch(() => undefined).then(found => { if (found === undefined) this.#known.delete(key); return found ?? null; });
      if (this.#known.size >= CACHE_MAX) this.#known.delete(this.#known.keys().next().value!);
      this.#known.set(key, known);
    }
    return known;
  }
  /** `undefined`: could not be read now, ask again next time. `null`: it runs in no Orca terminal. */
  async #read(processes: readonly number[]): Promise<ManagedMcpContact | null | undefined> {
    const run = this.host.orca();
    if (!run) return undefined;
    const handle = orcaTerminalOfProcesses(processes, await this.host.environments(processes));
    if (!handle) return null;
    const terminal = await readOrcaTerminalAgent(run, handle);
    return terminal ? {kind: 'orca-terminal', terminal: handle, agent: terminal.agent, title: terminal.title} : undefined;
  }

  async send(to: ManagedMcpContact, from: ManagedMcpContact | null, subject: string, text: string, requestId: string): Promise<ContactDelivery> {
    if (to.kind === 'workroom') {
      if (from?.kind === 'workroom' && from.sessionId === to.sessionId) return {state: 'not-sent', reason: 'refused'};
      return this.host.instructWorkroom({sessionId: to.sessionId, prompt: text, requestId});
    }
    const run = this.host.orca();
    if (!run) return {state: 'not-sent', reason: 'gone'};
    return sendToOrcaTerminal(run, {to: to.terminal, agent: to.agent, from: from?.kind === 'orca-terminal' ? from.terminal : null, subject, text, requestId});
  }

  /** False once this AI was woken too often within the hour. */
  mayWake(recipient: string, now = Date.now()): boolean {
    const recent = (this.#wakes.get(recipient) ?? []).filter(at => at > now - WAKE_WINDOW_MS);
    if (recent.length >= WAKES) return false;
    this.#wakes.set(recipient, [...recent, now]);
    return true;
  }

  /**
   * Sent now, or as soon as the person's draft is out of the way. Every try carries the same request ID, so a message that
   * did arrive is never typed twice; an unknown outcome is not tried again at all.
   */
  async deliver(key: string, needed: () => boolean, send: () => Promise<ContactDelivery>, every = 15_000, tries = 40, after?: (last: ContactDelivery) => void): Promise<ContactDelivery & {retrying?: true}> {
    const first = await send();
    if (first.state !== 'not-sent' || first.reason !== 'draft') return first;
    if (!this.#pending.has(key)) this.#pending.set(key, (async () => {
      for (let i = 0; i < tries; i++) {
        await (this.host.wait ?? Bun.sleep)(every);
        if (!needed()) return;
        const again = await send().catch((): ContactDelivery => ({state: 'unknown'}));
        if (again.state !== 'not-sent' || again.reason !== 'draft') return after?.(again);
      }
      after?.(first);
    })().finally(() => { this.#pending.delete(key); }));
    return {...first, retrying: true};
  }
  /** For tests and shutdown: every delivery still waiting for an empty composer. */
  settled(): Promise<unknown> { return Promise.all(this.#pending.values()); }
}
