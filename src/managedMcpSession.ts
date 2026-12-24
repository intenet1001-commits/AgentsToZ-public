import { isAbsolute, relative } from 'node:path';
import type { ManagedSessionCandidate } from './managedSessionDirectory';

export const MANAGED_MCP_INSTANCE_HEADER = 'X-AgentsToZ-Session-Instance';
export const MANAGED_MCP_CWD_HEADER = 'X-AgentsToZ-Session-Cwd';
export const MANAGED_SESSION_DISCOVERY_HEADER = 'X-AgentsToZ-Session-Discovery';
const MANAGED_MCP_CLIENT_HEADER = 'X-AgentsToZ-Session-Client';
const CLIENT_NAME = /^[ -~]{1,80}$/;
const INSTANCE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SESSION_TTL_MS = 24 * 60 * 60_000;
const SESSION_LIMIT = 512;

/**
 * Where the AI behind a connection can be reached, when the host recognized it (src/agentContact.ts). An Orca terminal is
 * the conversation itself: every tool connection that AI opens, and reopens, shares one number and one inbox.
 */
export type ManagedMcpContact = { kind: 'orca-terminal'; terminal: string; agent: string; title: string | null } | { kind: 'workroom'; sessionId: string };
export type ManagedMcpConnection = { instanceId: string; cwd: string | null; clientName: string | null; contact?: ManagedMcpContact | null };
export type ManagedMcpProject = { targetId: string; projectId: string; root: string; title: string };

export function managedMcpHeaders(instanceId: string, cwd: string, clientName?: string | null): Record<string, string> {
  if (!INSTANCE.test(instanceId)) return {};
  return {
    [MANAGED_MCP_INSTANCE_HEADER]: instanceId,
    ...(clientName && CLIENT_NAME.test(clientName) ? { [MANAGED_MCP_CLIENT_HEADER]: clientName } : {}),
    ...(isAbsolute(cwd) && Buffer.byteLength(cwd, 'utf8') <= 4096
      ? { [MANAGED_MCP_CWD_HEADER]: encodeURIComponent(cwd) } : {}),
  };
}

export function readManagedMcpHeaders(headers: Headers): ManagedMcpConnection | null {
  const instanceId = headers.get(MANAGED_MCP_INSTANCE_HEADER);
  if (!instanceId || !INSTANCE.test(instanceId)) return null;
  let cwd: string | null = null;
  const encoded = headers.get(MANAGED_MCP_CWD_HEADER);
  if (encoded && encoded.length <= 12_288) {
    try {
      const decoded = decodeURIComponent(encoded);
      if (isAbsolute(decoded) && !/[\u0000-\u001f\u007f]/.test(decoded) && Buffer.byteLength(decoded, 'utf8') <= 4096) cwd = decoded;
    } catch { /* An invalid path cannot bind a connection automatically. */ }
  }
  const clientName = headers.get(MANAGED_MCP_CLIENT_HEADER);
  return { instanceId, cwd, clientName: clientName && CLIENT_NAME.test(clientName) ? clientName : null };
}

/** Most specific canonical registration wins. A partial inventory proves only
 * an exact root, and two matching registrations at the same depth are ambiguous. */
export function managedMcpOwner<T extends { cwd: string }>(
  cwd: string, targets: readonly T[], canonical: (path: string) => string | null, complete: boolean,
): { kind: 'registered'; target: T } | { kind: 'unregistered' | 'uncertain' } {
  const path = canonical(cwd);
  if (!path || !isAbsolute(path)) return { kind: 'uncertain' };
  let owner: T | null = null;
  let depth = -1;
  let incomplete = !complete;
  for (const target of targets) {
    const root = canonical(target.cwd);
    if (!root || !isAbsolute(root)) { incomplete = true; continue; }
    if (root.length < depth) continue;
    const fromRoot = relative(root, path);
    if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('../') || fromRoot.startsWith('..\\')) continue;
    owner = root.length === depth ? null : target;
    depth = root.length;
  }
  if (owner && (!incomplete || depth === path.length)) return { kind: 'registered', target: owner };
  return { kind: incomplete || depth >= 0 ? 'uncertain' : 'unregistered' };
}

/** `terminal` is fixed by the first bind: the number people and other AIs already hold must not change later. */
type Entry = { project: ManagedMcpProject; seenAt: number; contact: ManagedMcpContact | null; terminal: Extract<ManagedMcpContact, { kind: 'orca-terminal' }> | null };
const sameRegistration = (a: ManagedMcpProject, b: ManagedMcpProject) =>
  a.projectId === b.projectId && a.targetId === b.targetId && a.root === b.root;

/** A connection owns an inbox, not permission to enter an application's UI.
 * The launcher's UUID is never returned in the directory or in receipts. */
export class ManagedMcpSessions {
  #entries = new Map<string, Entry>();

  constructor(private readonly now = Date.now) {}

  bind(instanceId: string, project: ManagedMcpProject, contact: ManagedMcpContact | null = null): boolean {
    if (!INSTANCE.test(instanceId)) return false;
    this.#prune();
    const previous = this.#entries.get(instanceId);
    if (previous && !sameRegistration(previous.project, project)) return false;
    if (!previous && this.#entries.size >= SESSION_LIMIT) return false;
    const reach = contact ?? previous?.contact ?? null;
    this.#entries.set(instanceId, { project, seenAt: this.now(), contact: reach,
      terminal: previous ? previous.terminal : reach?.kind === 'orca-terminal' ? reach : null });
    return true;
  }

  touch(instanceId: string): boolean {
    this.#prune();
    const entry = this.#entries.get(instanceId);
    if (!entry) return false;
    entry.seenAt = this.now();
    return true;
  }

  owned(instanceId: string, project: ManagedMcpProject): ManagedSessionCandidate | null {
    this.#prune();
    const entry = this.#entries.get(instanceId);
    return entry && sameRegistration(entry.project, project) ? this.#candidate(instanceId, entry) : null;
  }

  list(project: ManagedMcpProject): ManagedSessionCandidate[] {
    this.#prune();
    return [...this.#entries].reverse().flatMap(([id, entry]) =>
      sameRegistration(entry.project, project) ? [this.#candidate(id, entry)] : []);
  }

  /** Every live connection, for naming a number a caller could not find. The candidate's identity is hashed into
   * the number only; callers must never return it, the instance UUID or the root. */
  entries(): Array<{ project: ManagedMcpProject; candidate: ManagedSessionCandidate }> {
    this.#prune();
    return [...this.#entries].map(([id, entry]) => ({ project: entry.project, candidate: this.#candidate(id, entry) }));
  }

  /** Where to reach the AI that owns this inbox; the most recently used connection answers for a shared one. */
  contact(project: ManagedMcpProject, matches: (candidate: ManagedSessionCandidate) => boolean): ManagedMcpContact | null {
    this.#prune();
    return [...this.#entries].filter(([id, entry]) => sameRegistration(entry.project, project) && matches(this.#candidate(id, entry)))
      .sort((a, b) => b[1].seenAt - a[1].seenAt)[0]?.[1].contact ?? null;
  }

  #candidate(id: string, entry: Entry): ManagedSessionCandidate {
    if (entry.terminal) return {
      targetId: entry.project.targetId, identity: JSON.stringify(['orca-terminal', entry.terminal.terminal]), title: entry.terminal.title ?? entry.project.title,
      agent: entry.terminal.agent, route: { surface: 'orca-terminal', terminal: entry.terminal.terminal },
    };
    return {
      targetId: entry.project.targetId, identity: JSON.stringify([id, entry.project.root]), title: entry.project.title,
      agent: 'mcp', route: { surface: 'mcp' },
    };
  }

  #prune(): void {
    const threshold = this.now() - SESSION_TTL_MS;
    for (const [id, entry] of this.#entries) if (entry.seenAt <= threshold) this.#entries.delete(id);
  }
}
