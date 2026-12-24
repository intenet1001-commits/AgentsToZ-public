import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { createConnection, createServer, type AddressInfo, type Socket } from 'node:net';
import { AGENTSTOZ_CALLER_PROCESSES_HEADER, AGENTSTOZ_CALLER_SESSION_HEADER, AGENTSTOZ_CALLER_TARGET_HEADER } from '../src/workroomCaller';
import { proveWorkroomSurfaceCaller, workroomSurfacePeerPid } from '../src/workroomSurfaceCaller';

const session = { id: 'session_agent_123', targetId: 'workroom_ops_123' };
const rows = [
  'p120', 'n127.0.0.1:3001->127.0.0.1:43301',
  'p130', 'n127.0.0.1:43301->127.0.0.1:3001',
].join('\n');
const processTable = '130 140 180\n140 150 180\n150 1 150\n';

function fixture(headers = new Headers()) {
  return {
    peer: { address: '127.0.0.1', port: 43301 }, serverPort: 3001, headers,
    read: (args: string[]) => args[0]?.endsWith('/lsof') ? rows : processTable,
    sessionForProcesses: (pids: Iterable<number>) => [...pids].includes(150) ? session : null,
    isUnattended: () => false,
  };
}

test('the kernel peer, its actual ancestors and the host session are all required', () => {
  const options = fixture(new Headers({
    [AGENTSTOZ_CALLER_PROCESSES_HEADER]: '130,140,150,180',
    [AGENTSTOZ_CALLER_SESSION_HEADER]: session.id,
    [AGENTSTOZ_CALLER_TARGET_HEADER]: session.targetId,
  }));
  expect(proveWorkroomSurfaceCaller(options)).toEqual({ ok: true, session });
  expect(proveWorkroomSurfaceCaller({ ...options, isUnattended: () => true })).toEqual({ ok: false, reason: 'unattended' });
  options.headers.set(AGENTSTOZ_CALLER_SESSION_HEADER, 'other_session_id');
  expect(proveWorkroomSurfaceCaller(options)).toEqual({ ok: false, reason: 'no-session' });
  options.headers.delete(AGENTSTOZ_CALLER_SESSION_HEADER);
  options.headers.set(AGENTSTOZ_CALLER_PROCESSES_HEADER, '140,150');
  expect(proveWorkroomSurfaceCaller(options)).toEqual({ ok: false, reason: 'no-session' });
  expect(proveWorkroomSurfaceCaller({
    ...fixture(), sessionForProcesses: pids => [...pids].includes(180) ? session : null,
  })).toEqual({ ok: false, reason: 'no-session' });
});

test('missing evidence, an ambiguous socket, wrong ports and non-loopback fail closed', () => {
  const options = fixture();
  expect(workroomSurfacePeerPid(rows, 43302, 3001)).toBeNull();
  expect(workroomSurfacePeerPid(rows + '\np131\nn127.0.0.1:43301->127.0.0.1:3001', 43301, 3001)).toBeNull();
  expect(workroomSurfacePeerPid(rows, 43301, 3001)).toBe(130);
  expect(proveWorkroomSurfaceCaller({ ...options, read: () => null })).toEqual({ ok: false, reason: 'no-session' });
  expect(proveWorkroomSurfaceCaller({
    ...options, peer: { ...options.peer, address: '100.100.100.200' },
  })).toEqual({ ok: false, reason: 'no-session' });
});

test.skipIf(process.platform !== 'darwin')('lsof finds the live client PID on an accepted loopback socket', async () => {
  const server = createServer();
  const accepted = once(server, 'connection');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const client = createConnection(port, '127.0.0.1');
  let socket: Socket | undefined;
  try {
    [socket] = await accepted;
    expect(proveWorkroomSurfaceCaller({
      peer: { address: socket!.remoteAddress!, port: socket!.remotePort! }, serverPort: port,
      headers: new Headers(), sessionForProcesses: pids => [...pids].includes(process.pid) ? session : null,
      isUnattended: () => false,
    })).toEqual({ ok: true, session });
  } finally {
    client.destroy();
    socket?.destroy();
    server.close();
  }
});
