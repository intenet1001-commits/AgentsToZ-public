/**
 * Review finding (owner decisions 1 and 3): a Screen-registered device's per-device scope bounds the core's project actions,
 * not only its terminal and workspace features. The core hands the gateway the authority the session was paired under (and
 * each request's), so the screen gateway lists — and therefore lets the core act on, start Codex threads in and open — only
 * the projects in that device's grant. No grant: nothing. Project creation and folder roots are never offered; OPS only when
 * the OPS project is in the grant; OPS memory review stays SAS-only (decision 9).
 */
import { describe, expect, test } from 'bun:test';
import {
  REMOTE_CONTROL_PROTOCOL_VERSION,
  RemoteControlCore,
  RemoteControlError,
  type RemoteControlActionAuthority,
  type RemoteControlActionRequest,
  type RemoteControlGateway,
  type RemoteControlGatewayAction,
} from '../src/remoteControlCore';
import type { RemoteControlRegisteredTarget } from '../src/remoteControlProcessGateway';
import type { RemoteTerminalGrant } from '../src/remoteTerminalGrant';
import {
  createScreenWorkroomProjectGateway,
  SCREEN_WORKROOM_CREATE_REFUSED_TEXT,
  SCREEN_WORKROOM_OUT_OF_SCOPE_CODE,
} from '../src/screenWorkroomProjectGateway';

const FP = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const screen = (fp = FP): RemoteControlActionAuthority => ({ controllerId: `screen:${fp}`, expiresAt: '2099-01-01T00:00:00.000Z' });

function target(internalId: string, overrides: Partial<RemoteControlRegisteredTarget> = {}): RemoteControlRegisteredTarget {
  return {
    internalId, name: internalId, port: 4300, kind: 'main', folderPath: `/Users/me/${internalId}`, command: 'bun run dev',
    status: 'stopped', actions: ['start'], ...overrides,
  };
}

function grant(targetIds: string[], patch: Partial<RemoteTerminalGrant> = {}): RemoteTerminalGrant {
  return {
    hostId: 'host', controllerId: `screen:${FP}`, scope: { kind: 'targets', targetIds }, workspaceScopes: [],
    grantedAt: '2098-12-31T00:00:00.000Z', expiresAt: '2099-01-30T00:00:00.000Z', revision: 1, revokedAt: null, ...patch,
  };
}

function sequentialRandom() {
  let call = 0;
  return (length: number): Uint8Array => { call += 1; return Uint8Array.from({ length }, (_, index) => (call * 31 + index * 13) & 0xff); };
}
const pairingToken = (url: string) => new URLSearchParams(new URL(url).hash.slice(1)).get('pair') ?? '';
const projectNames = (result: unknown): string[] | null => {
  const value = result as { ok?: boolean; projects?: Array<{ name: string }> };
  return value.ok && Array.isArray(value.projects) ? value.projects.map(project => project.name) : null;
};
const request = (input: Partial<RemoteControlActionRequest> & Pick<RemoteControlActionRequest, 'sessionToken' | 'actionId' | 'action'>): RemoteControlActionRequest => ({
  type: 'action.request', protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION, ...input,
} as RemoteControlActionRequest);

describe('the core hands the session authority to the listing gateways', () => {
  function recordingCore() {
    const seen: Array<{ call: string; authority: RemoteControlActionAuthority | undefined }> = [];
    const executed: RemoteControlGatewayAction[] = [];
    const allowed = new Set(['a']);
    const gateway: RemoteControlGateway = {
      listRegisteredProjects: authority => {
        seen.push({ call: 'projects', authority });
        return [target('a'), target('b')].filter(item => authority?.controllerId !== `screen:${FP}` || allowed.has(item.internalId));
      },
      async executeRegisteredProjectAction(action) { executed.push(action); },
      listWorkspaceRoots: authority => { seen.push({ call: 'roots', authority }); return []; },
      readOpsStatus: authority => {
        seen.push({ call: 'ops', authority });
        return { state: 'ready', backend: null, pendingCount: 0, lastSavedAt: null, syncState: null };
      },
      listOpsMemoryCandidates: authority => { seen.push({ call: 'candidates', authority }); return { revision: 'r', candidates: [] }; },
    };
    const core = new RemoteControlCore(gateway, { hostName: 'Mac', randomBytes: sequentialRandom() });
    return { core, seen, executed, allowed };
  }

  test('pair, list, action, OPS and task bindings all see the paired authority; out-of-scope projects never get a control id', async () => {
    const { core, seen, executed } = recordingCore();
    const ready = await core.pair(pairingToken(core.enable('https://controller.example.test/').pairingUrl), screen());
    expect(ready.projects.map(project => project.name)).toEqual(['a']);
    expect(seen.at(-1)).toEqual({ call: 'projects', authority: screen() });
    // A request without its own authority (as the LAN server makes them) still lists under the session's.
    const listed = await core.perform(request({ sessionToken: ready.sessionToken, actionId: 'list-1', action: 'projects.list' }));
    expect(projectNames(listed)).toEqual(['a']);
    expect(seen.at(-1)).toEqual({ call: 'projects', authority: screen() });
    const controlId = ready.projects[0]!.controlId;
    const started = await core.perform(request({ sessionToken: ready.sessionToken, actionId: 'start-1', action: 'start', controlId, remoteConfirmed: true }), screen());
    expect(started.ok).toBe(true);
    expect(executed.map(action => action.target.internalId)).toEqual(['a']);
    for (const action of ['ops.status', 'ops.memory.pending', 'workspace-roots.list'] as const) {
      await core.perform(request({ sessionToken: ready.sessionToken, actionId: action, action }));
    }
    expect(seen.filter(entry => entry.call !== 'projects')).toEqual([
      { call: 'ops', authority: screen() }, { call: 'candidates', authority: screen() }, { call: 'roots', authority: screen() },
    ]);
    const bindings = await core.taskTargetBindings(ready.sessionToken);
    expect(bindings.map(binding => binding.target.internalId)).toEqual(['a']);
    expect(seen.at(-1)).toEqual({ call: 'projects', authority: screen() });
  });

  test('a request cannot swap the session authority for a wider one', async () => {
    const { core, seen } = recordingCore();
    const ready = await core.pair(pairingToken(core.enable('https://controller.example.test/').pairingUrl), screen());
    const listed = await core.perform(request({ sessionToken: ready.sessionToken, actionId: 'list-2', action: 'projects.list' }), screen(OTHER));
    expect(projectNames(listed)).toEqual(['a']);
    expect(seen.at(-1)).toEqual({ call: 'projects', authority: screen() });
  });

  test('a project narrowed out between the list and the action is not found, and nothing runs', async () => {
    const { core, executed, allowed } = recordingCore();
    allowed.add('b');
    const ready = await core.pair(pairingToken(core.enable('https://controller.example.test/').pairingUrl), screen());
    const b = ready.projects.find(project => project.name === 'b')!;
    allowed.delete('b');
    const refused = await core.perform(request({ sessionToken: ready.sessionToken, actionId: 'start-b', action: 'start', controlId: b.controlId, remoteConfirmed: true }), screen());
    expect(refused).toMatchObject({ ok: false, error: { code: 'PROJECT_NOT_FOUND' } });
    expect(executed).toEqual([]);
  });

  test('no authority at pairing (LAN, QR relay): the gateway sees none, exactly as before', async () => {
    const { core, seen } = recordingCore();
    const ready = await core.pair(pairingToken(core.enable('https://controller.example.test/').pairingUrl));
    expect(ready.projects.map(project => project.name)).toEqual(['a', 'b']);
    expect(seen).toEqual([{ call: 'projects', authority: undefined }]);
  });
});

describe('the screen gateway', () => {
  function gateway(options: { grant?: RemoteTerminalGrant | null; ops?: string | null; gate?: 'open' | 'read-only' | 'paused' } = {}) {
    const checks: boolean[] = [];
    const ran: string[] = [];
    const gate = { value: options.gate ?? 'open' };
    const built = createScreenWorkroomProjectGateway({
      base: {
        listRegisteredProjects: () => [target('a'), target('b'), target('ops')],
        executeRegisteredProjectAction: async action => { ran.push(`${action.action}:${action.target.internalId}`); },
        readOpsStatus: () => ({ state: 'ready', backend: null, pendingCount: 1, lastSavedAt: null, syncState: null }),
        executeOpsAction: async () => { ran.push('ops.open'); },
        listOpsMemoryCandidates: () => ({ revision: 'r', candidates: [] }),
      },
      check: readOnly => {
        checks.push(readOnly);
        if (gate.value === 'paused' || gate.value === 'read-only' && !readOnly) throw new Error('gate');
      },
      grant: authority => authority.controllerId === `screen:${FP}` ? (options.grant === undefined ? grant(['a']) : options.grant) : null,
      runtimeTargetIds: async targets => new Map(targets.map(item => [item.internalId, `rt-${item.internalId}`])),
      opsTargetId: () => options.ops === undefined ? 'rt-ops' : options.ops,
    });
    return { built, checks, ran, gate };
  }
  const names = (targets: readonly RemoteControlRegisteredTarget[]) => targets.map(item => item.internalId);

  test('a narrowed device lists only its granted projects (by runtime target id)', async () => {
    const { built } = gateway({ grant: grant(['rt-a']) });
    expect(names(await built.listRegisteredProjects(screen()))).toEqual(['a']);
  });

  test('no scope: nothing listed, so no project action, Codex thread or open reaches a project', async () => {
    for (const none of [null, grant(['rt-a'], { revokedAt: '2099-01-01T00:00:00.000Z' })]) {
      const { built } = gateway({ grant: none });
      expect(await built.listRegisteredProjects(screen())).toEqual([]);
    }
    const { built } = gateway({ grant: grant(['rt-a']) });
    expect(await built.listRegisteredProjects()).toEqual([]);
    expect(await built.listRegisteredProjects({ controllerId: 'internet:x', expiresAt: '2099-01-01T00:00:00.000Z' })).toEqual([]);
    expect(await built.listRegisteredProjects(screen(OTHER))).toEqual([]);
  });

  test('no project creation and no folder roots for a Screen-registered device', async () => {
    const { built } = gateway({ grant: grant(['rt-a', 'rt-b']) });
    expect(await built.listWorkspaceRoots!(screen())).toEqual([]);
    const refused = await Promise.resolve().then(() => built.createProject!({} as never)).then(() => null, error => error);
    expect(refused).toBeInstanceOf(RemoteControlError);
    expect(refused).toMatchObject({ code: SCREEN_WORKROOM_OUT_OF_SCOPE_CODE, message: SCREEN_WORKROOM_CREATE_REFUSED_TEXT });
  });

  test('OPS only when the OPS project is in the grant; review stays SAS-only', async () => {
    const outside = gateway({ grant: grant(['rt-a']) });
    for (const call of [
      (): unknown => outside.built.readOpsStatus!(screen()),
      () => outside.built.listOpsMemoryCandidates!(screen()),
      () => outside.built.executeOpsAction!({ action: 'ops.open', actionId: 'x', authority: screen() }),
    ]) {
      expect(await Promise.resolve().then(call).then(() => null, error => error)).toMatchObject({ code: SCREEN_WORKROOM_OUT_OF_SCOPE_CODE });
    }
    expect(outside.ran).toEqual([]);
    const unbound = gateway({ grant: grant(['rt-a', 'rt-ops']), ops: null });
    expect(await Promise.resolve().then(() => unbound.built.readOpsStatus!(screen())).then(() => null, error => error)).toMatchObject({ code: SCREEN_WORKROOM_OUT_OF_SCOPE_CODE });
    const inside = gateway({ grant: grant(['rt-ops']) });
    expect((await inside.built.readOpsStatus!(screen())).pendingCount).toBe(1);
    await inside.built.executeOpsAction!({ action: 'ops.open', actionId: 'x', authority: screen() });
    expect(inside.ran).toEqual(['ops.open']);
    const review = await Promise.resolve().then(() => inside.built.reviewOpsMemoryCandidate!({} as never)).then(() => null, error => error);
    expect(review).toMatchObject({ code: 'OPS_REVIEW_SAS_REQUIRED' });
  });

  test('the Mac-wide gate: reads under read-only, actions refused; paused refuses both', async () => {
    const { built, checks, ran, gate } = gateway({ grant: grant(['rt-a']) });
    gate.value = 'read-only';
    expect(names(await built.listRegisteredProjects(screen()))).toEqual(['a']);
    expect(await Promise.resolve().then(() => built.executeRegisteredProjectAction({ action: 'start', target: target('a'), actionId: 'x' })).then(() => null, error => error)).toBeInstanceOf(Error);
    gate.value = 'paused';
    expect(await Promise.resolve().then(() => built.listRegisteredProjects(screen())).then(() => null, error => error)).toBeInstanceOf(Error);
    expect(ran).toEqual([]);
    expect(checks).toEqual([true, false, true]);
  });

  test('an action waits for the gate check (a fresh verdict, review finding): a check that refuses late still refuses', async () => {
    const ran: string[] = [];
    let release!: () => void;
    const built = createScreenWorkroomProjectGateway({
      base: {
        listRegisteredProjects: () => [target('a')],
        executeRegisteredProjectAction: async action => { ran.push(action.target.internalId); },
      },
      check: async readOnly => {
        if (readOnly) return;
        await new Promise<void>(resolve => { release = resolve; });
        throw new Error('paused');
      },
      grant: () => grant(['rt-a']),
      runtimeTargetIds: async targets => new Map(targets.map(item => [item.internalId, `rt-${item.internalId}`])),
      opsTargetId: () => null,
    });
    const pending = Promise.resolve().then(() => built.executeRegisteredProjectAction({ action: 'start', target: target('a'), actionId: 'x' })).then(() => null, error => error);
    await Bun.sleep(1);
    expect(ran).toEqual([]);
    release();
    expect(await pending).toBeInstanceOf(Error);
    expect(ran).toEqual([]);
  });
});
