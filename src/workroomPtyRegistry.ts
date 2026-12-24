import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, opendirSync, readSync, realpathSync, rmdirSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, isAbsolute, join, resolve} from 'node:path';
import type {AiTerminalSummary} from './aiTerminalProtocol';
import {cliAccountId, HOST_CLI_ACCOUNT_ID} from './cliAccountProtocol';
import type {WorkroomSessionContext} from './workroomConversationHost';
import {workroomSessionContext} from './workroomConversationIdentity';
import {connectWorkroomPtyOwner, isRetryableWorkroomPtyStatusError, loadWorkroomPtyBinding, WORKROOM_PTY_OWNER_MODE, WorkroomPtyOwnerRefusal, type WorkroomPtyBinding, type WorkroomPtyOperation} from './workroomPtyOwner';

const RUNTIME_PREFIX = 'atz-wr-';
const MAX_RECORD_BYTES = 2048;
const REGISTRY_PAGE_SIZE = 32;
const REGISTRY_PROBE_CONCURRENCY = 4;
const STATUS_RETRY_DELAY_MS = 150;
const SESSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const FINGERPRINT = /^[a-f0-9]{64}$/;
const RUNTIME_NAME = /^atz-wr-[a-zA-Z0-9]{6}$/;
// The same names a launch model and provider may use (src/teamLaunchOptions.ts LAUNCH_MODEL_NAME).
const HERMES_LAUNCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;
export const HERMES_OBSERVATION_CAPABILITY_ENV = 'AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY';

/**
 * The CLIs whose new local Workroom may be held by the owner process (「앱을 닫아도 워크룸 계속 실행」).
 * - Hermes (2026-12-20, every variant: its own settings, 「Hermes · Claude」, 「Hermes · Codex」): a plain `hermes chat` whose
 *   whole launch is argv + env + cwd, which the owner keeps in memory. What the host-side session needs back after an
 *   update rides the registration (`hermes`): the model and provider this app chose, whether its `/model … --session`
 *   readback is supported, and only a digest of its turn-observation capability.
 * - Antigravity (agy) stays on the plain PTY on purpose: its context line is a host-owned temporary directory and a
 *   rewritten `--settings` argument (src/agyWorkroomContext.ts) that end with the app, and its account folders have no
 *   read-only reconnection proof (`reconnectEnvironment` is Codex/Claude only). Owning it would adopt a session whose
 *   context reader is gone or whose account is unproven.
 */
export const WORKROOM_PTY_OWNED_AGENTS = ['codex', 'claude', 'hermes'] as const;
export type WorkroomPtyOwnedAgent = typeof WORKROOM_PTY_OWNED_AGENTS[number];
export function workroomPtyOwnsAgent(agent: unknown): agent is WorkroomPtyOwnedAgent {
  return (WORKROOM_PTY_OWNED_AGENTS as readonly unknown[]).includes(agent);
}

/** Host-only Hermes launch facts a recovered session needs. Never a credential: the capability is kept as a digest. */
export interface WorkroomPtyHermes {
  model?: string;
  provider?: string;
  sessionModelEffort?: true;
  /** sha256 of the session's AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY, so its /compress observations still bind. */
  observation?: string;
}

export interface WorkroomPtySubject {
  sessionId: string;
  targetId: string;
  agent: WorkroomPtyOwnedAgent;
  accountId: string;
  createdAt: string;
  launchFingerprint?: string;
  /** Started with 「승인 없이 실행」 (2026-12-20). Recorded so a recovered session keeps that mode — and every rule that reads
   *  it, such as another device's OPS task never typing into a session that runs without approval. */
  bypass?: true;
  /** Hermes only, always present for it (src/workroomPtyRegistry.ts WORKROOM_PTY_OWNED_AGENTS). */
  hermes?: WorkroomPtyHermes;
}
export interface WorkroomPtyRegistrationProof extends WorkroomPtySubject {
  version: 1;
  ownerId: string;
  targetFingerprint: string;
  accountFingerprint: string;
}
interface Registration extends WorkroomPtyRegistrationProof {runtimeName: string;}
type LiveProof = Pick<WorkroomSessionContext, 'summary' | 'cwd' | 'targetFingerprint' | 'accountFingerprint' | 'restricted' | 'bypass'>;
export type WorkroomPtyProof = (subject: WorkroomPtySubject) => Promise<LiveProof>;
type ConnectedOwner = {binding: WorkroomPtyBinding; controllerEpoch: number; childPid: number; ownerPid: number; status: Record<string, unknown>};
interface StatusRetryScope {
  sessionIds: ReadonlySet<string> | undefined;
  unavailable: (sessionId: string) => void;
}

function plainDirectory(directory: string, userOnly: boolean) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & (userOnly ? 0o077 : 0o022)) !== 0)
    throw Error('워크룸 연결 저장소의 접근 권한을 확인하세요.');
}

function readRegistration(path: string): Registration {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid?.() || stat.nlink !== 1 || stat.size > MAX_RECORD_BYTES)
      throw Error('워크룸 연결 기록을 확인하지 못했습니다.');
    const bytes = Buffer.alloc(MAX_RECORD_BYTES + 1);
    const count = readSync(fd, bytes, 0, bytes.length, 0);
    if (count !== stat.size) throw Error('워크룸 연결 기록이 변경됐습니다.');
    const record = JSON.parse(bytes.toString('utf8', 0, count)) as Registration | null;
    if (!record || Object.keys(record).length !== 10 + (record.launchFingerprint === undefined ? 0 : 1) + (record.bypass === undefined ? 0 : 1)
          + (record.hermes === undefined ? 0 : 1)
        || (record.bypass !== undefined && record.bypass !== true) || record.version !== 1
        || !validWorkroomPtySubject(record) || typeof record.ownerId !== 'string' || !SESSION_ID.test(record.ownerId)
        || typeof record.runtimeName !== 'string' || !RUNTIME_NAME.test(record.runtimeName)
        || typeof record.targetFingerprint !== 'string' || !FINGERPRINT.test(record.targetFingerprint)
        || typeof record.accountFingerprint !== 'string' || !FINGERPRINT.test(record.accountFingerprint))
      throw Error('워크룸 연결 기록을 확인하지 못했습니다.');
    return record;
  } finally {
    closeSync(fd);
  }
}

function validHermes(value: unknown): value is WorkroomPtyHermes {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const hermes = value as Record<string, unknown>;
  return Object.keys(hermes).every(key => ['model', 'provider', 'sessionModelEffort', 'observation'].includes(key))
    && (hermes.model === undefined || typeof hermes.model === 'string' && HERMES_LAUNCH_NAME.test(hermes.model))
    && (hermes.provider === undefined || hermes.model !== undefined && typeof hermes.provider === 'string' && HERMES_LAUNCH_NAME.test(hermes.provider))
    && (hermes.sessionModelEffort === undefined || hermes.sessionModelEffort === true)
    && (hermes.observation === undefined || typeof hermes.observation === 'string' && FINGERPRINT.test(hermes.observation));
}

export function validWorkroomPtySubject(subject: WorkroomPtySubject) {
  return typeof subject.sessionId === 'string' && SESSION_ID.test(subject.sessionId)
    && typeof subject.targetId === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(subject.targetId)
    && workroomPtyOwnsAgent(subject.agent)
    // Hermes has no CLI account of this app: its identity is its profile (workroomPtySessionContext), never an account id.
    && (subject.agent === 'hermes' ? subject.accountId === HOST_CLI_ACCOUNT_ID && validHermes(subject.hermes) : subject.hermes === undefined)
    && cliAccountId(subject.accountId)
    && (subject.launchFingerprint === undefined || typeof subject.launchFingerprint === 'string' && FINGERPRINT.test(subject.launchFingerprint))
    && typeof subject.createdAt === 'string' && subject.createdAt.length === 24 && Number.isFinite(Date.parse(subject.createdAt));
}

export function confirmWorkroomPtyProof(record: WorkroomPtyRegistrationProof, proof: LiveProof) {
  const summary = proof.summary;
  if (summary.id !== record.sessionId || summary.targetId !== record.targetId || summary.agent !== record.agent
      || summary.createdAt !== record.createdAt || (summary.accountId ?? HOST_CLI_ACCOUNT_ID) !== record.accountId
      || proof.targetFingerprint !== record.targetFingerprint || proof.accountFingerprint !== record.accountFingerprint
      || proof.restricted || (proof.bypass === true) !== (record.bypass === true)) throw Error('원래 워크룸의 프로젝트 또는 CLI 계정을 확인하지 못했습니다.');
}

export function workroomPtyFingerprint(record: WorkroomPtyRegistrationProof) {
  const hermes = record.hermes;
  return createHash('sha256').update(JSON.stringify([record.version, record.ownerId, record.sessionId, record.targetId,
    record.agent, record.accountId, record.createdAt, record.targetFingerprint, record.accountFingerprint,
    ...(record.launchFingerprint ? [record.launchFingerprint] : []), ...(record.bypass ? ['bypass'] : []),
    // The owner holds this digest from its boot: an edited model, provider or capability digest no longer proves it.
    ...(hermes ? [['hermes', hermes.model ?? null, hermes.provider ?? null, hermes.sessionModelEffort === true, hermes.observation ?? null]] : [])])).digest('hex');
}

/**
 * The Hermes profile a launch environment runs in, as Hermes itself resolves it (hermes_cli/_startup_fast.py):
 * `HERMES_HOME`, else `~/.hermes`; a root home (not under `profiles/`) is re-homed by its sticky `active_profile`.
 * Metadata only (the directory's identity and the profile name), never its config, keys or `auth.json`, whose token refreshes
 * would otherwise make every running session unprovable.
 */
export function hermesProfileIdentity(env: Record<string, string | undefined>): unknown[] {
  const configured = env.HERMES_HOME?.trim();
  const root = resolve(configured || join(env.HOME || homedir(), '.hermes'));
  let home = root, sticky: string | null = null;
  if (basename(dirname(root)) !== 'profiles') {
    try {
      const path = join(root, 'active_profile'), stat = lstatSync(path);
      if (stat.isFile() && stat.size <= 256) {
        const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const bytes = Buffer.alloc(stat.size);
          const name = bytes.toString('utf8', 0, readSync(fd, bytes, 0, bytes.length, 0)).trim();
          if (name && name !== 'default') sticky = /^[A-Za-z0-9_.-]{1,64}$/.test(name) ? name : 'invalid';
        } finally { closeSync(fd); }
      } else sticky = 'unreadable';
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') sticky = 'unreadable'; }
    if (sticky && sticky !== 'invalid' && sticky !== 'unreadable') home = join(root, 'profiles', sticky);
  }
  let directory: unknown[];
  try {
    const canonical = realpathSync(home), stat = lstatSync(canonical);
    directory = stat.isDirectory() ? [canonical, stat.dev, stat.ino] : ['not-directory', home];
  } catch { directory = ['unavailable', home]; }
  return ['hermes-profile/v1', configured ? root : null, sticky, directory];
}

/**
 * The live proof an owned Workroom is checked against at launch and at every re-attach. Codex and Claude: exactly the
 * Workroom context (provider home, auth file metadata, account env). Hermes adds the profile it runs in, so a session started
 * in one Hermes profile is never adopted once this Mac's Hermes points at another.
 */
export function workroomPtySessionContext(summary: AiTerminalSummary, cwd: string, env: Record<string, string | undefined>) {
  const context = workroomSessionContext(summary, cwd, env, false);
  if (summary.agent !== 'hermes') return context;
  return {...context, accountFingerprint: createHash('sha256').update(JSON.stringify([context.accountFingerprint, hermesProfileIdentity(env)])).digest('hex')};
}

function saveRegistration(path: string, record: Registration) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(record));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Local installed host only. Launch secrets and terminal bytes stay in the owner process. */
export class WorkroomPtyRegistry {
  /** This registry records 「승인 없이 실행」 in its registrations, so such a start may be owned (the Windows link does not). */
  readonly recordsBypass = true;
  /** This registry records a Hermes launch's facts (`hermes`), so a Hermes start may be owned (the Windows link does not). */
  readonly ownsHermes = true;
  constructor(private readonly config: {appDataDir: string; runtimeParent: string; ownerCommand: readonly string[]}) {}

  #registrationDirectory(create = false) {
    if (process.platform !== 'darwin'
        || !isAbsolute(this.config.appDataDir) || !isAbsolute(this.config.runtimeParent))
      throw Error('이 워크룸의 로컬 연결을 확인하지 못했습니다.');
    plainDirectory(this.config.appDataDir, false);
    const directory = join(realpathSync(this.config.appDataDir), 'workroom-pty-v1');
    if (create) {
      try { mkdirSync(directory, {mode: 0o700}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    plainDirectory(directory, true);
    return directory;
  }

  #registrationPath(sessionId: string, create = false) {
    if (!SESSION_ID.test(sessionId)) throw Error('이 워크룸의 로컬 연결을 확인하지 못했습니다.');
    return join(this.#registrationDirectory(create), sessionId + '.json');
  }

  /** Even an incomplete registration reserves that start. A failed adoption cannot justify a second PTY. */
  hasReservation(sessionId: string): boolean {
    try {
      lstatSync(this.#registrationPath(sessionId));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async discover(verify: WorkroomPtyProof): Promise<{sessions: WorkroomPtySubject[]}> {
    const sessions: WorkroomPtySubject[] = [];
    for await (const page of this.discoverPages(verify)) sessions.push(...page);
    sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.sessionId.localeCompare(b.sessionId));
    return {sessions};
  }

  /** Stream the registry in bounded batches. Status checks are read-only and never exchange controllers. */
  async *discoverPages(verify: WorkroomPtyProof, active: () => boolean = () => true, retry?: StatusRetryScope): AsyncGenerator<WorkroomPtySubject[]> {
    let directory: string;
    try { directory = this.#registrationDirectory(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const readRecord = (sessionId: string): Registration | null => {
      if (!SESSION_ID.test(sessionId)) return null;
      try {
        const record = readRegistration(join(directory, sessionId + '.json'));
        return record.sessionId === sessionId ? record : null;
      } catch { return null; }
    };
    const inspect = async (records: readonly Registration[]) => {
      const sessions: WorkroomPtySubject[] = [];
      for (let cursor = 0; cursor < records.length && active(); cursor += REGISTRY_PROBE_CONCURRENCY) {
        const found = await Promise.allSettled(records.slice(cursor, cursor + REGISTRY_PROBE_CONCURRENCY).map(async record => {
          const {sessionId, targetId, agent, accountId, createdAt} = record;
          // Only an interrupted status read qualifies. An invalid binding or failed project proof does not.
          try { await this.#connect(record, active); }
          catch (error) {
            if (isRetryableWorkroomPtyStatusError(error)) retry?.unavailable(sessionId);
            throw error;
          }
          const subject = {sessionId, targetId, agent, accountId, createdAt, ...(record.launchFingerprint ? {launchFingerprint:record.launchFingerprint} : {}),
            ...(record.bypass ? {bypass: true as const} : {}), ...(record.hermes ? {hermes: {...record.hermes}} : {})};
          confirmWorkroomPtyProof(record, await verify(subject));
          return subject;
        }));
        for (const result of found) if (result.status === 'fulfilled') sessions.push(result.value);
      }
      return sessions;
    };
    if (retry?.sessionIds) {
      const records: Registration[] = [];
      for (const sessionId of retry.sessionIds) {
        if (!active()) return;
        const record = readRecord(sessionId);
        if (record) records.push(record);
      }
      const sessions = await inspect(records);
      if (active()) yield sessions;
      return;
    }
    const entries = opendirSync(directory);
    try {
      let finished = false;
      while (!finished && active()) {
        const records: Registration[] = [];
        for (let scanned = 0; scanned < REGISTRY_PAGE_SIZE; scanned++) {
          const entry = entries.readSync();
          if (!entry) { finished = true; break; }
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
          const record = readRecord(entry.name.slice(0, -5));
          if (record) records.push(record);
        }
        const sessions = await inspect(records);
        if (active()) yield sessions;
        if (!finished && active()) await new Promise<void>(resolve => setImmediate(resolve));
      }
    } finally {
      entries.closeSync();
    }
  }

  async launch(input: WorkroomPtyLaunch, verify: WorkroomPtyProof) {
    const {context} = input;
    const summary = context.summary;
    if (!workroomPtyOwnsAgent(summary.agent)) throw Error('이 CLI의 워크룸 재연결을 지원하지 않습니다.');
    if ((summary.agent === 'hermes') !== (input.hermes !== undefined)) throw Error('워크룸의 원래 실행 정보를 확인하지 못했습니다.');
    // The capability itself stays in the owner's memory (the CLI's env); only its digest is written.
    const capability = summary.agent === 'hermes' ? input.env[HERMES_OBSERVATION_CAPABILITY_ENV] : undefined;
    const hermes: WorkroomPtyHermes | undefined = input.hermes && {
      ...(input.hermes.model ? {model: input.hermes.model, ...(input.hermes.provider ? {provider: input.hermes.provider} : {})} : {}),
      ...(input.hermes.sessionModelEffort ? {sessionModelEffort: true as const} : {}),
      ...(capability ? {observation: createHash('sha256').update(capability).digest('hex')} : {}),
    };
    const subject = {sessionId: summary.id, targetId: summary.targetId, agent: summary.agent,
      accountId: summary.accountId ?? HOST_CLI_ACCOUNT_ID, createdAt: summary.createdAt, ...(input.launchFingerprint ? {launchFingerprint:input.launchFingerprint} : {}),
      ...(input.bypass ? {bypass: true as const} : {}), ...(hermes ? {hermes} : {})} satisfies WorkroomPtySubject;
    if (!validWorkroomPtySubject(subject) || summary.state !== 'running' || !isAbsolute(context.cwd)
        || !FINGERPRINT.test(context.targetFingerprint) || !FINGERPRINT.test(context.accountFingerprint)
        || context.restricted || (context.bypass === true) !== (input.bypass === true) || !isAbsolute(this.config.ownerCommand[0] ?? ''))
      throw Error('워크룸의 원래 실행 정보를 확인하지 못했습니다.');
    // Reserve before spawn. After an uncertain exit the same session id can only be attached.
    const path = this.#registrationPath(summary.id, true);
    const directory = mkdtempSync(join(realpathSync(this.config.runtimeParent), RUNTIME_PREFIX));
    const record: Registration = {version: 1, ...subject, ownerId: randomUUID(), runtimeName: basename(directory),
      targetFingerprint: context.targetFingerprint, accountFingerprint: context.accountFingerprint};
    try {
      confirmWorkroomPtyProof(record, {...workroomPtySessionContext(summary, context.cwd, input.env), ...(input.bypass ? {bypass: true} : {})});
      confirmWorkroomPtyProof(record, await verify(subject));
      input.beforeSpawn?.();
      saveRegistration(path, record);
    } catch (error) {
      // Nothing has been spawned; discard only the empty directory we just made.
      rmdirSync(directory);
      throw error;
    }
    const boot = {directory, ownerId: record.ownerId, capability: randomBytes(32).toString('hex'),
      requireController: true, sessionFingerprint: workroomPtyFingerprint(record), cwd: context.cwd,
      argv: input.argv, env: input.env, cols: summary.cols, rows: summary.rows};
    const child = Bun.spawn([...this.config.ownerCommand, WORKROOM_PTY_OWNER_MODE], {
      cwd: directory, env: {PATH: '/usr/bin:/bin'}, stdin: new Blob([JSON.stringify(boot)]),
      stdout: 'ignore', stderr: 'ignore', detached: true,
    });
    child.unref();
    const deadline = Date.now() + 5_000;
    for (;;) {
      const available = await this.#connect(record).catch(() => null);
      if (available) return this.#adopt(record, available, verify);
      if (child.exitCode !== null || Date.now() >= deadline)
        throw Error('워크룸 시작 결과를 확인하지 못했습니다. 같은 세션의 연결을 다시 확인하세요.');
      await Bun.sleep(30);
    }
  }

  async attach(sessionId: string, verify: WorkroomPtyProof) {
    const record = readRegistration(this.#registrationPath(sessionId));
    if (record.sessionId !== sessionId) throw Error('선택한 워크룸과 연결 기록이 다릅니다.');
    return this.#adopt(record, await this.#connect(record), verify);
  }

  async #connect(record: Registration, retryStatus?: () => boolean): Promise<ConnectedOwner> {
    const directory = join(realpathSync(this.config.runtimeParent), record.runtimeName);
    const binding = loadWorkroomPtyBinding(directory);
    if (binding.ownerId !== record.ownerId) throw Error('선택한 워크룸의 실행 프로세스가 다릅니다.');
    const readStatus = connectWorkroomPtyOwner(binding);
    const status = await readStatus({operation: 'status'}).catch(async error => {
      if (!retryStatus?.() || !isRetryableWorkroomPtyStatusError(error)) throw error;
      await Bun.sleep(STATUS_RETRY_DELAY_MS);
      if (!retryStatus()) throw error;
      return readStatus({operation: 'status'});
    });
    const {controllerEpoch, childPid, ownerPid} = status;
    if (status.sessionFingerprint !== workroomPtyFingerprint(record) || status.closing !== false || status.exitCode !== null || !positiveInteger(ownerPid)
        || !positiveInteger(childPid) || typeof controllerEpoch !== 'number'
        || !Number.isSafeInteger(controllerEpoch) || controllerEpoch < 0 || controllerEpoch >= Number.MAX_SAFE_INTEGER)
      throw Error('이 워크룸의 실행 프로세스에 연결할 수 없습니다.');
    return {binding, controllerEpoch, childPid, ownerPid, status};
  }

  async #adopt(record: Registration, current: ConnectedOwner, verify: WorkroomPtyProof) {
    const {sessionId, targetId, agent, accountId, createdAt} = record;
    const verifyCurrent = async () => confirmWorkroomPtyProof(record, await verify({sessionId, targetId, agent, accountId, createdAt,
      ...(record.bypass ? {bypass: true as const} : {}), ...(record.hermes ? {hermes: {...record.hermes}} : {})}));
    await verifyCurrent();
    const controllerId = randomUUID();
    const request = connectWorkroomPtyOwner(current.binding, controllerId);
    const operation = {operation: 'claim', controllerId, expectedEpoch: current.controllerEpoch} as const;
    let claim;
    try {
      claim = await request(operation);
    } catch (error) {
      if (error instanceof WorkroomPtyOwnerRefusal) throw error;
      // The owner may have changed controllers before the reply was lost. Reissue the exact claim,
      // which the owner can acknowledge without claiming again or taking over from a later controller.
      await verifyCurrent();
      const fresh = await this.#connect(record);
      if (fresh.ownerPid !== current.ownerPid || fresh.childPid !== current.childPid
          || (fresh.controllerEpoch !== current.controllerEpoch && fresh.controllerEpoch !== current.controllerEpoch + 1)) throw error;
      claim = await request(operation);
    }
    if (claim.controllerEpoch !== current.controllerEpoch + 1) throw Error('워크룸 연결 승계를 확인하지 못했습니다.');
    return {
      sessionId, ownerPid: current.ownerPid, childPid: current.childPid, status: current.status,
      epoch: current.controllerEpoch + 1, launchFingerprint: record.launchFingerprint, ...(record.hermes ? {hermes: {...record.hermes}} : {}),
      request: async (operation: Exclude<WorkroomPtyOperation, {operation: 'claim'}>, beforeEffect?: () => void) => {
        await verifyCurrent();
        beforeEffect?.();
        const answer = await request(operation);
        // A checkout or account can change while an output read is in flight.
        if (operation.operation === 'read') await verifyCurrent();
        return answer;
      },
      /** The checkout/account proof first, then a synchronous send: a caller's own last check (an input's effect gate) runs
       *  right before `send()` with no await between them, as it does in front of an in-process PTY write. */
      prepare: async (operation: Extract<WorkroomPtyOperation, {operation: 'write'}>) => {
        await verifyCurrent();
        return () => request(operation);
      },
    };
  }
}


export interface WorkroomPtyLaunch {
  context: LiveProof;
  argv: string[];
  env: Record<string, string | undefined>;
  launchFingerprint?: string;
  /** 「승인 없이 실행」: the argv already carries the CLI's own bypass flag; this records it. */
  bypass?: true;
  /** Hermes only (required for it): the launch model/provider and readback support. The observation digest is taken from env. */
  hermes?: Omit<WorkroomPtyHermes, 'observation'>;
  beforeSpawn?: () => void;
}
export type WorkroomPtyRecoveryRegistry = Pick<WorkroomPtyRegistry, 'discoverPages' | 'attach'> & {
  hasReservation(sessionId: string): boolean | Promise<boolean>;
  recordsBypass?: boolean;
  ownsHermes?: boolean;
};
export type WorkroomPtyLaunchRegistry = WorkroomPtyRecoveryRegistry & Pick<WorkroomPtyRegistry, 'launch'>;
