import {expect, test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, mkdirSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {HOST_CLI_ACCOUNT_ID} from '../src/cliAccountProtocol';
import {workroomSessionContext} from '../src/workroomConversationIdentity';
import {workroomPtyFingerprint} from '../src/workroomPtyRegistry';
import {WindowsWorkroomPtyRecovery} from '../src/windowsWorkroomPtyRecovery';

test('the local Workroom list adopts Windows owners for the original project and account only', async () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-windows-recovery-'));
  const project = join(home, 'project'), cliHome = join(home, 'codex');
  mkdirSync(project);
  mkdirSync(cliHome);
  const env = {CODEX_HOME: cliHome};
  const targetId = 'registered-project';
  const createdAt = '2026-12-14T00:00:00.000Z';
  const makeRecord = (accountId: string) => {
    const sessionId = randomUUID();
    const {targetFingerprint, accountFingerprint} = workroomSessionContext({
      id: sessionId, targetId, agent: 'codex', accountId, state: 'running', createdAt, exitCode: null, cols: 90, rows: 24,
    }, project, env, false);
    const proof = {version: 1 as const, sessionId, targetId, ownerId: randomUUID(), agent: 'codex' as const, accountId,
      createdAt, targetFingerprint, accountFingerprint, launchFingerprint: 'd'.repeat(64)};
    const {version, ...subject} = proof;
    return {...subject, sessionFingerprint: workroomPtyFingerprint(proof)};
  };
  const visible = makeRecord(HOST_CLI_ACCOUNT_ID);
  const foreign = makeRecord('acct_' + randomUUID());
  let epoch = 0;
  const operations: string[] = [];
  const recovery = new WindowsWorkroomPtyRecovery({async request(input) {
    switch (input.operation) {
      case 'workroom-catalog':
        return {success: true, subjects: [foreign, visible], more: false};
      case 'workroom-lookup':
        expect(input.sessionId).toBe(visible.sessionId);
        return {success: true, subject: visible};
      case 'workroom-owner-request': {
        expect(input.sessionId).toBe(visible.sessionId);
        expect(input.sessionFingerprint).toBe(visible.sessionFingerprint);
        const request = input.request as {operation: string; expectedEpoch?: number};
        operations.push(request.operation);
        const base = {protocol: 'workroom-pty-owner-v1', ownerId: visible.ownerId, status: 200};
        if (request.operation === 'status') return {success: true, reply: {...base,
          sessionFingerprint: visible.sessionFingerprint, ownerPid: 120, childPid: 121, controllerEpoch: epoch,
          closing: false, exitCode: null, cols: 90, rows: 24, answersTerminalQueries: true, stableChunks: true,
        }};
        if (request.operation === 'claim') {
          expect(request.expectedEpoch).toBe(epoch);
          return {success: true, reply: {...base, controllerEpoch: ++epoch}};
        }
        if (request.operation === 'read') return {success: true, reply: {...base, chunks: [], nextCursor: 0, hasMore: false, exitCode: null}};
        if (request.operation === 'write') return {success: true, reply: {...base, state: 'written'}};
        throw Error('Unexpected Workroom owner operation');
      }
      default: throw Error('Unexpected Windows Workroom route');
    }
  }});
  const service = new AiTerminalService({
    env, ownedPtys: recovery,
    async resolveTarget(id) {
      expect(id).toBe(targetId);
      return {cwd: project};
    },
    executable() { throw Error('Recovery must not launch a replacement CLI'); },
  });
  const list = {operation: 'list', requestId: randomUUID()};
  try {
    const fromOtherDevice = await service.perform(list, undefined, {receiptOwner: 'community:fixture'});
    expect(fromOtherDevice.sessions).toEqual([]);
    expect(operations).toEqual([]);

    await service.restoreLocalOwnedWorkrooms();
    const response = await service.perform(list);
    expect(response.sessions?.map(({id, state, cols, rows}) => ({id, state, cols, rows})))
      .toEqual([{id: visible.sessionId, state: 'running', cols: 90, rows: 24}]);
    expect(operations.filter(op => op === 'claim')).toEqual(['claim']);
    expect((await service.perform(list, undefined, {receiptOwner: 'community:fixture'})).sessions).toEqual([]);

    await service.perform({operation: 'input', requestId: randomUUID(), sessionId: visible.sessionId, data: 'fixture input'});
    expect(operations.filter(op => op === 'write')).toEqual(['write']);
  } finally {
    await service.shutdown();
    rmSync(home, {recursive: true, force: true});
  }
});

test('a normally started Workroom adopts its Windows owner after replacing the local service', async () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-windows-launch-'));
  const project = join(home, 'project'), cliHome = join(home, 'codex');
  mkdirSync(project);
  mkdirSync(cliHome);
  const env = {CODEX_HOME: cliHome};
  const targetId = 'registered-project';
  const executable = process.execPath;
  let broker: {subject: Record<string, unknown>; fingerprint: string; epoch: number} | undefined;
  let pendingPublication = true;
  let launches = 0;
  let writes = 0;
  const route = {async request(input: Record<string, unknown>) {
    switch (input.operation) {
      case 'workroom-catalog':
        return {success:true, subjects:broker ? [{...broker.subject, sessionFingerprint:broker.fingerprint}] : [], more:false};
      case 'workroom-lookup':
        return {success:true, subject:broker && {...broker.subject, sessionFingerprint:broker.fingerprint}};
      case 'workroom-launch-support':
        return {success:true, supported:true};
      case 'workroom-launch': {
        expect(input.worker).toMatchObject({cwd:realpathSync(project), cols:90, rows:24});
        expect((input.worker as {argv:string[]}).argv[0]).toBe(executable);
        const proof = {version:1, ...(input.subject as object), ownerId:input.ownerId} as Parameters<typeof workroomPtyFingerprint>[0];
        expect(proof.targetId).toBe(targetId);
        expect(proof.accountId).toBe(HOST_CLI_ACCOUNT_ID);
        const {version, ...subject} = proof;
        broker = {subject, fingerprint:workroomPtyFingerprint(proof), epoch:0};
        launches++;
        return {success:true, admitted:true};
      }
      case 'workroom-owner-request': {
        if (!broker) throw Error('Owner was not launched');
        expect(input.sessionId).toBe(broker.subject.sessionId);
        expect(input.sessionFingerprint).toBe(broker.fingerprint);
        const operation = input.request as {operation:string; expectedEpoch?:number};
        const base = {protocol:'workroom-pty-owner-v1', ownerId:broker.subject.ownerId, status:200};
        if (operation.operation === 'status') {
          if (pendingPublication) {
            pendingPublication=false;
            return {success:false, code:'owner-not-found'};
          }
          return {success:true, reply:{...base, sessionFingerprint:broker.fingerprint, ownerPid:120, childPid:121,
            controllerEpoch:broker.epoch, closing:false, exitCode:null, cols:90, rows:24, answersTerminalQueries:true, stableChunks:true}};
        }
        if (operation.operation === 'claim') {
          expect(operation.expectedEpoch).toBe(broker.epoch);
          return {success:true, reply:{...base, controllerEpoch:++broker.epoch}};
        }
        if (operation.operation === 'write') {
          writes++;
          return {success:true, reply:{...base, state:'written'}};
        }
        if (operation.operation === 'read') return {success:true, reply:{...base, chunks:[], nextCursor:0, hasMore:false, exitCode:null}};
        throw Error('The host must release the owner without closing it');
      }
      default: throw Error('Unexpected request');
    }
  }};
  const makeService = () => {
    const owners = new WindowsWorkroomPtyRecovery(route);
    return new AiTerminalService({
      env, ownedPtys:owners, ownedPtyStartsEnabled:()=>owners.canLaunch(),
      executable:()=>executable, codexHookTrustSupported:async()=>false,
      async resolveTarget(id) {
        expect(id).toBe(targetId);
        return {cwd:project};
      },
    });
  };
  const original = makeService();
  const replacement = makeService();
  try {
    const request = {operation:'start', requestId:randomUUID(), targetId, agent:'codex', cols:90, rows:24};
    const first = (await original.perform(request)).session!;
    expect(first.state).toBe('running');
    expect(broker?.epoch).toBe(1);
    await original.shutdown();
    await replacement.restoreLocalOwnedWorkrooms();
    const list = await replacement.perform({operation:'list', requestId:randomUUID()});
    expect(list.sessions?.[0]).toMatchObject({id:first.id, createdAt:first.createdAt, state:'running'});
    expect((await replacement.perform(request)).session?.id).toBe(first.id);
    expect(launches).toBe(1);
    expect(broker?.epoch).toBe(2);
    await replacement.perform({operation:'input', requestId:randomUUID(), sessionId:first.id, data:'input'});
    expect(writes).toBe(1);
  } finally {
    await replacement.shutdown();
    await original.shutdown();
    rmSync(home, {recursive:true, force:true});
  }
});

test('Windows chooses ordinary Workrooms when the native host cannot own an independent launch', async () => {
  const operations: unknown[] = [];
  const registry = new WindowsWorkroomPtyRecovery({async request(input) {
    operations.push(input.operation);
    return {success:true, supported:false};
  }});
  expect(await registry.canLaunch()).toBe(false);
  expect(operations).toEqual(['workroom-launch-support']);
});
