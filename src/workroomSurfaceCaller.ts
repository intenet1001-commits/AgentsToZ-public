import {
  AGENTSTOZ_CALLER_PROCESSES_HEADER, AGENTSTOZ_CALLER_SESSION_HEADER, AGENTSTOZ_CALLER_TARGET_HEADER,
  parseProcessTable, parseWorkroomCallerHint, WORKROOM_CALLER_ANCESTRY_HOPS,
} from './workroomCaller';

type Peer = { address: string; port: number };
type SessionBinding = { id: string; targetId: string };
type CommandReader = (args: string[]) => string | null;
type CallerProof = { ok: true; session: SessionBinding } | { ok: false; reason: 'no-session' | 'unattended' };

const loopback = new Set(['127.0.0.1', '::ffff:127.0.0.1']);
const readCommand: CommandReader = args => {
  const result = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'ignore', timeout: 2000 });
  return result.success ? result.stdout.toString() : null;
};

/** lsof's machine-readable PID and name fields. The caller owns the inverse of the server's socket. */
export function workroomSurfacePeerPid(output: string, clientPort: number, serverPort: number): number | null {
  let pid: number | undefined;
  const owners = new Set<number>();
  const tuple = `n127.0.0.1:${clientPort}->127.0.0.1:${serverPort}`;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      const candidate = /^p([0-9]{1,10})$/.exec(line);
      pid = candidate && Number(candidate[1]) > 1 ? Number(candidate[1]) : undefined;
    } else if (pid !== undefined && line === tuple) {
      owners.add(pid);
    }
  }
  return owners.size === 1 ? owners.values().next().value! : null;
}

export function proveWorkroomSurfaceCaller(options: {
  peer: Peer | null;
  serverPort: number;
  headers: Pick<Headers, 'get'>;
  sessionForProcesses: (pids: Iterable<number>) => SessionBinding | null;
  isUnattended: (sessionId: string) => boolean;
  read?: CommandReader;
}): CallerProof {
  const { peer, serverPort, headers, sessionForProcesses, isUnattended, read = readCommand } = options;
  const noSession = { ok: false, reason: 'no-session' } as const;
  if (!peer || !loopback.has(peer.address) || !Number.isInteger(peer.port) || peer.port < 1 || peer.port > 65535 ||
      !Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535 || peer.port === serverPort) return noSession;
  const hint = parseWorkroomCallerHint(headers);
  if (headers.get(AGENTSTOZ_CALLER_SESSION_HEADER) !== null && !hint.sessionId ||
      headers.get(AGENTSTOZ_CALLER_TARGET_HEADER) !== null && !hint.targetId ||
      headers.get(AGENTSTOZ_CALLER_PROCESSES_HEADER) !== null && !hint.processes.length) return noSession;
  try {
    const args = ['/usr/sbin/lsof', '-nP', `-i4TCP:${serverPort}`, '-a', '-sTCP:ESTABLISHED', '-Fpn'];
    const rows = read(args);
    if (!rows) return noSession;
    const owner = workroomSurfacePeerPid(rows, peer.port, serverPort);
    if (!owner || hint.processes.length && !hint.processes.includes(owner)) return noSession;
    const listed = read(['/bin/ps', '-A', '-o', 'pid=,ppid=,pgid=']);
    if (!listed) return noSession;
    const table = parseProcessTable(listed);
    const ancestors = new Set<number>();
    let current = owner;
    for (let hop = 0; hop <= WORKROOM_CALLER_ANCESTRY_HOPS && current > 1; hop++) {
      const row = table.get(current);
      if (!row || ancestors.has(current)) return noSession;
      ancestors.add(current);
      current = row.ppid;
    }
    const session = sessionForProcesses(ancestors);
    if (!session || hint.sessionId && hint.sessionId !== session.id || hint.targetId && hint.targetId !== session.targetId) {
      return noSession;
    }
    return isUnattended(session.id) ? { ok: false, reason: 'unattended' } : { ok: true, session };
  } catch {
    return noSession;
  }
}
