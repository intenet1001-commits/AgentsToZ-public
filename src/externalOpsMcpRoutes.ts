import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import type {AgentDialogueControlDevice, AgentDialoguePeerRouteEvidence} from './agentDialogueHost';
import {unavailableOpsReceiverPlatform} from './communityDevicePlatform';
import {communityDeviceStale} from './communityDeviceLiveness';
import type {RoomSenior} from './agentstozRoomRouter';
import {ExternalOpsError, type ExternalOpsActions, type ExternalOpsActivity} from './externalOpsMcp';
import {deriveFanoutRequestId, OPS_FANOUT_MAX_DEVICES, opsFanoutText} from './opsRequestFanout';
import {OpsRequestError, type OpsRequestReceipt} from './opsRequestProtocol';
import {OPS_QUESTION_MCP_FAILURES} from './opsWorkerToolApproval';

/** How long a question stays readable by its request ID. Separate from the grant, which no longer has a fixed end. */
const QUESTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
type Recipient = {deviceId: string; endpointId: string; label: string; local: boolean};
type Device = Recipient & {
  ready: boolean; current: boolean; ref: string;
  connection: AgentDialoguePeerRouteEvidence | 'unverified' | 'local';
};
type RequestResult = {receipt?: OpsRequestReceipt; outcome?: 'not-sent' | 'unknown' | 'answered'; updateRequired?: true};
type Plan = {recipients: Recipient[]; unavailable: string[]};
type SavedQuestion = Plan & {intent: string};
type Directory = {devices: (AgentDialogueControlDevice & {connection?: AgentDialoguePeerRouteEvidence})[]; inside: boolean;
  self: Recipient | null; senior: RoomSenior};
type RouteDeps = {
  directory(): Promise<Directory>;
  submit(target: Recipient, requestId: string, text: string, scope: string, intent: string, active: ExternalOpsActivity): Promise<RequestResult>;
  result(target: Recipient, requestId: string, scope: string, active: ExternalOpsActivity): Promise<RequestResult>;
  failureOutcome(error: unknown): 'not-sent' | 'unknown' | 'answered';
};

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const ANSWER_CHECK_DELAYS_MS = [400, 900, 1700] as const;
const ANSWER_CHECK_MIN_READ_MS = 250;
function shouldCheckAnswer(result: RequestResult) {
  const state = result.receipt?.state;
  if (state) return state === 'queued' || state === 'starting' || state === 'running';
  return !result.updateRequired && (result.outcome === undefined || result.outcome === 'unknown');
}
const activeOrThrow = async (active: ExternalOpsActivity) => {
  if (!(await active())) throw new ExternalOpsError('This OPS connection has ended.');
};

async function waitForAnswer(initial: RequestResult, deadline: number,
  active: ExternalOpsActivity, readStatus: (active: ExternalOpsActivity) => Promise<RequestResult>) {
  let latest = initial;
  const withinDeadline = async () => performance.now() < deadline && (await active()) && performance.now() < deadline;
  let checkCount = 0;
  while (shouldCheckAnswer(latest)) {
    const remainingBeforeCheck = deadline - performance.now() - ANSWER_CHECK_MIN_READ_MS;
    if (remainingBeforeCheck <= 0) break;
    const delay = ANSWER_CHECK_DELAYS_MS[Math.min(checkCount, ANSWER_CHECK_DELAYS_MS.length - 1)]!;
    const lastCheck = delay >= remainingBeforeCheck;
    await Bun.sleep(Math.min(delay, remainingBeforeCheck));
    // An outstanding receipt check can finish after the deadline. It executes no question.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) break;
    const limit = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), remaining); });
    const check = async () => (await withinDeadline()) ? readStatus(withinDeadline) : undefined;
    const checked = await Promise.race([check().catch(() => undefined), limit])
      .finally(() => clearTimeout(timer));
    if (!checked) break;
    if (checked.receipt || !latest.receipt) latest = checked;
    if (lastCheck) break;
    checkCount++;
  }
  return latest;
}

class ExternalOpsRequestIndex {
  private readonly file: string;
  constructor(private readonly root: string) {
    this.file = join(root, 'requests.v1.sqlite');
  }

  private open() {
    mkdirSync(this.root, {recursive: true, mode: 0o700});
    const db = new Database(this.file);
    db.run('PRAGMA busy_timeout=2000');
    db.run(`CREATE TABLE IF NOT EXISTS questions (
      scope TEXT NOT NULL, id TEXT NOT NULL, createdAt INTEGER NOT NULL, plan TEXT NOT NULL, PRIMARY KEY (scope,id)
    ) STRICT`);
    return db;
  }

  private readFrom(db: Database, scope: string, id: string): SavedQuestion | null {
    const row = db.query<{plan: string}, [string, string, number]>(
      'SELECT plan FROM questions WHERE scope=? AND id=? AND createdAt>=?'
    ).get(scope, id, Date.now() - QUESTION_RETENTION_MS);
    return row ? JSON.parse(row.plan) as SavedQuestion : null;
  }

  read(scope: string, id: string) {
    const db = this.open();
    try { return this.readFrom(db, scope, id); }
    finally { db.close(); }
  }

  admit(scope: string, id: string, saved: SavedQuestion): {saved: SavedQuestion; isNew: boolean} {
    const db = this.open();
    try {
      return db.transaction(() => {
        const now = Date.now();
        const prior = this.readFrom(db, scope, id);
        if (prior) {
          if (prior.intent !== saved.intent) throw new ExternalOpsError('This request ID already belongs to a different question.');
          return {saved: prior, isNew: false};
        }
        db.run('DELETE FROM questions WHERE createdAt<?', [now - QUESTION_RETENTION_MS]);
        const recent = db.query<{total: number}, [string, number]>(
          'SELECT count(*) AS total FROM questions WHERE scope=? AND createdAt>=?'
        ).get(scope, now - 60_000);
        const total = db.query<{total: number}, []>('SELECT count(*) AS total FROM questions').get();
        if ((recent?.total ?? 0) >= 4 || (total?.total ?? 0) >= 1000)
          throw new ExternalOpsError('OPS question limit reached. Nothing was sent.');
        db.run('INSERT INTO questions VALUES (?, ?, ?, ?)', [scope, id, now, JSON.stringify(saved)]);
        return {saved, isNew: true};
      }).immediate();
    } finally { db.close(); }
  }
}

function devicesFrom(directory: Directory, scope: string): Device[] {
  const rows = directory.inside ? directory.devices.filter(row => row.kind === 'ops' && row.deviceId) : [];
  const entries: Omit<Device, 'ref'>[] = rows.map(row => ({
    deviceId: row.deviceId, endpointId: row.endpointId, label: row.displayName.slice(0, 80), local: false,
    ready: !unavailableOpsReceiverPlatform(row.platform, row.opsReceiveReady),
    current: !communityDeviceStale(row.lastSeenAt, Date.now()),
    connection: row.connection ?? 'unverified',
  }));
  if (directory.self) entries.unshift({...directory.self, ready: true, current: true, connection: 'local'});
  return entries.filter(row => entries.filter(other => other.deviceId === row.deviceId).length === 1)
    .map(row => ({...row, ref: hash(['external-ops-device/v1', scope, row.deviceId]).slice(0, 32)}));
}

function publicResult(label: string, result: RequestResult) {
  const receipt = result.receipt;
  if (result.updateRequired) return {device: label, state: 'update-required'};
  if (!receipt) return {device: label, state: result.outcome === 'answered' ? 'failed' : result.outcome ?? 'unknown'};
  const startFailure = receipt.state === 'failed'
    && (receipt.message === OPS_QUESTION_MCP_FAILURES.timeout || receipt.message === OPS_QUESTION_MCP_FAILURES.unverified);
  return {device: label, state: receipt.state, ...(receipt.result ? {answer: receipt.result} : {}),
    ...(startFailure ? {message: receipt.message} : {})};
}

export function createExternalOpsActions(dir: string, deps: RouteDeps): ExternalOpsActions {
  const index = new ExternalOpsRequestIndex(join(dir, 'external-ops-mcp'));
  async function questionResult(scope: string, id: string, saved: SavedQuestion, active: ExternalOpsActivity,
    answerDeadline: number, text?: string) {
    const recipients = await Promise.all(saved.recipients.map(async target => {
      const internalId = deriveFanoutRequestId(id, `external-ops/v1:${scope}:${target.deviceId}`);
      const readStatus = (guard: ExternalOpsActivity) => deps.result(target, internalId, scope, guard);
      let first: RequestResult;
      try {
        await activeOrThrow(active);
        first = text === undefined
          ? await readStatus(active)
          : await deps.submit(target, internalId, text, scope, saved.intent, active);
      } catch (error) {
        first = error instanceof OpsRequestError && error.code === 'OPS_HOST_OUTDATED'
          ? {updateRequired: true} : {outcome: text === undefined ? 'unknown' : deps.failureOutcome(error)};
      }
      const result = await waitForAnswer(first, answerDeadline, active, readStatus);
      return {summary: publicResult(target.label, result), pending: shouldCheckAnswer(result)};
    }));
    await activeOrThrow(active);
    return {requestId: id, devices: recipients.map(recipient => recipient.summary), unavailable: saved.unavailable,
      ...(recipients.some(recipient => recipient.pending) ? {followUp: {tool: 'get_ops_result', arguments: {requestId: id}}} : {})};
  }
  return {
    async list(scope, active) {
      const directory = await deps.directory();
      await activeOrThrow(active);
      const devices = devicesFrom(directory, scope);
      const senior = directory.senior;
      return {
        devices: devices.map(({ref, label, ready, current, connection, deviceId}) => ({ref, label, ready, current, connection,
          lead: senior.state === 'held' && senior.deviceKey === `device:${deviceId}`})),
        lead: senior.state,
      };
    },
    async ask(scope, input, active, answerDeadline) {
      const intent = hash(input);
      const prior = index.read(scope, input.requestId);
      if (prior) {
        if (prior.intent !== intent) throw new ExternalOpsError('This request ID already belongs to a different question.');
        return questionResult(scope, input.requestId, prior, active, answerDeadline);
      }
      const directory = await deps.directory();
      await activeOrThrow(active);
      const devices = devicesFrom(directory, scope);
      const senior = directory.senior;
      const eligible = input.target === 'device' ? devices.filter(device => device.ref === input.deviceRef)
        : input.target === 'lead' ? devices.filter(device => senior.state === 'held' && senior.deviceKey === `device:${device.deviceId}`)
        : devices;
      if (!eligible.length) throw new ExternalOpsError('The selected OPS is unavailable. Nothing was sent.');
      const ready = eligible.filter(device => device.ready && (input.target !== 'all' || device.current));
      const targets = ready.slice(0, OPS_FANOUT_MAX_DEVICES);
      const unavailable = eligible.filter(device => !targets.includes(device)).map(device => device.label);
      if (!targets.length) return {requestId: input.requestId, devices: [], unavailable};
      const recipients = targets.map(({deviceId, endpointId, label, local}) => ({deviceId, endpointId, label, local}));
      const row = index.admit(scope, input.requestId, {intent, recipients, unavailable});
      return questionResult(scope, input.requestId, row.saved, active, answerDeadline, row.isNew ? opsFanoutText(input.question) : undefined);
    },
    async result(scope, id, active, answerDeadline) {
      const saved = index.read(scope, id);
      if (!saved) throw new ExternalOpsError('This connection has no receipt for that request ID.');
      return questionResult(scope, id, saved, active, answerDeadline);
    },
  };
}
