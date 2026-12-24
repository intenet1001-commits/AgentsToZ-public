import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {UserProfileConversation} from './userProfileConversation';
import { UserProfileStore } from './userProfileStore';
import { createProductionPromptGuideKeyProvider, type PromptGuideKeyProvider, type SecureAppDataKeyNamespace } from './promptGuideKeyProvider';
import {
  normalizeUserProfileSave, normalizeUserProfileRecallRequest, normalizeUserProfileSnapshot, USER_PROFILE_MAX_ENTRIES,
  selectUserProfileRecall, UserProfileError, type UserProfileSave, type UserProfileRecall, type UserProfileSnapshot,
} from './userProfileContract';

export const USER_PROFILE_PATH = '/api/user-profile';
export const USER_PROFILE_HTTP_MAX_BYTES = 768 * 1024;
export const USER_PROFILE_HTTP_BODY_TIMEOUT_MS = 5_000;
export const USER_PROFILE_POLICY = Object.freeze({
  currentInstructionWins: true, grantsAuthority: false, automaticModelOrAccountChanges: false,
});
/** Private registry evidence, never a path, credential, or OPS/person identity. */
export interface UserProfileRegisteredProject { projectId: string; memoryId: string; name: string }
export type UserProfileCommunityOperation = 'status' | 'context' | 'enable' | 'disable' | 'save';
/**
 * Where the CEO profile lives right now. There is no setup state: outside a community it is this Mac's own
 * CEO profile, and inside one every device of the same owner shares one profile without a separate opt-in.
 */
export type CeoProfileState = 'local' | 'shared';
/** This Mac's CEO profile, used until the device joins a community. Its own file and key, never 내 프로필's. */
export const CEO_PROFILE_LOCAL_DIR = 'ceo-profile';
export const CEO_PROFILE_KEY_NAMESPACE: SecureAppDataKeyNamespace = Object.freeze({
  keychainService: 'com.portmanager.portmanager.ceo-profile.v1', keychainAccount: 'ceo-profile-v1',
  dpapiFile: 'ceo-profile.v1.key.dpapi', dpapiEntropy: 'agentstoz-ceo-profile-v1',
});
const LOCAL_CEO_BINDING = createHash('sha256').update('agentstoz-ceo-profile:this-mac').digest('hex');
const boundRevision = (binding: string, revision: string) => {
  const hash = createHash('sha256').update(JSON.stringify([binding, revision])).digest('hex');
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-8${hash.slice(17,20)}-${hash.slice(20,32)}`;
};
/** Public binding for a connection that must address the same CEO from several devices. It grants no access. */
export function ceoProfileReference(profileId: string): string {
  return createHash('sha256').update('agentstoz-ceo-profile:' + profileId).digest('hex');
}
function fail(code: string): never { throw new UserProfileError(code); }
function exact(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Reflect.ownKeys(value).length !== keys.length
    || keys.some(key => !Object.hasOwn(value, key))) fail('USER_PROFILE_INVALID_INPUT');
  return value as Record<string, unknown>;
}

/** Lazy local storage; construction and registry listing do not read OS credentials. */
export class UserProfileHost {
  readonly #store: UserProfileStore;
  readonly #ceoLocal: UserProfileStore;
  readonly #conversation: UserProfileConversation;
  constructor(readonly options: {
    appDataDir: string;
    shared?: (operation:'context'|'enable'|'disable'|'save',args:Record<string,unknown>)=>Promise<Record<string,any>>;
    keyProvider?: PromptGuideKeyProvider;
    /** This Mac's CEO profile key. Defaults to a dedicated production key (tests may pass the shared fake). */
    ceoKeyProvider?: PromptGuideKeyProvider;
    /** Must freshly resolve initialized DEV/managed registrations and exclude OPS. No cache. */
    registeredProjects: () => Promise<UserProfileRegisteredProject[]>;
    /** Narrow fresh admission avoids enumerating every project's memory on an MCP read. */
    resolveProject?: (projectId: string) => Promise<UserProfileRegisteredProject | null>;
    community?: (operation: UserProfileCommunityOperation, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  }) {
    this.#store = new UserProfileStore({ appDataDir: options.appDataDir, keyProvider: options.keyProvider,
      beforeCommit: save => this.#validateScopes(save) });
    const ceoDir = join(options.appDataDir, CEO_PROFILE_LOCAL_DIR);
    this.#ceoLocal = new UserProfileStore({ appDataDir: ceoDir,
      keyProvider: options.ceoKeyProvider ?? options.keyProvider
        ?? createProductionPromptGuideKeyProvider({ appDataDir: ceoDir, namespace: CEO_PROFILE_KEY_NAMESPACE }),
      beforeCommit: save => this.#validateScopes(save) });
    this.#conversation = new UserProfileConversation({read:sharing=>sharing==='community'?Promise.reject(new UserProfileError('USER_PROFILE_COMMUNITY_UNAVAILABLE')):this.#store.read(),save:(save,validate,sharing)=>sharing==='community'?Promise.reject(new UserProfileError('USER_PROFILE_COMMUNITY_UNAVAILABLE')):this.#store.save(save,validate),resolve:id=>id===null?Promise.resolve({memoryId:null,name:'전체 프로젝트'}):this.#resolve(id)});
  }
  #validated(rows: UserProfileRegisteredProject[]): UserProfileRegisteredProject[] {
    if (!Array.isArray(rows) || rows.length > 1_000) fail('USER_PROFILE_PROJECTS_UNAVAILABLE');
    const seen = new Set<string>();
    return rows.map(row => {
      if (!row || typeof row.projectId !== 'string' || !row.projectId || row.projectId.length > 200
        || seen.has(row.projectId) || typeof row.name !== 'string' || !row.name.trim()
        || !row.name.isWellFormed() || Array.from(row.name).length > 240 || /[\x00-\x1f\x7f]/.test(row.name)) fail('USER_PROFILE_PROJECTS_UNAVAILABLE');
      seen.add(row.projectId);
      let memoryId: string;
      try { memoryId = normalizeUserProfileRecallRequest({ projectMemoryId: row.memoryId }).projectMemoryId!; }
      catch { return fail('USER_PROFILE_PROJECTS_UNAVAILABLE'); }
      if (!memoryId) fail('USER_PROFILE_PROJECTS_UNAVAILABLE');
      return { projectId: row.projectId, memoryId, name: row.name };
    });
  }
  async #registered(): Promise<UserProfileRegisteredProject[]> {
    return this.#validated(await this.options.registeredProjects());
  }
  async #resolve(projectId: string): Promise<UserProfileRegisteredProject | undefined> {
    if (!this.options.resolveProject) return (await this.#registered()).find(row => row.projectId === projectId);
    const row = await this.options.resolveProject(projectId);
    if (!row) return undefined;
    const validated = this.#validated([row])[0]!;
    if (validated.projectId !== projectId) fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    return validated;
  }
  async #validateScopes(save: UserProfileSave): Promise<void> {
    if (!save.entries.some(entry => entry.scope === 'project' && entry.state === 'active')) return;
    const allowed = new Set((await this.#registered()).map(row => row.memoryId));
    if (save.entries.some(entry => entry.scope === 'project' && entry.state === 'active' && !allowed.has(entry.projectMemoryId!))) fail('USER_PROFILE_SCOPE_UNAVAILABLE');
  }
  async projects(): Promise<Array<{ memoryId: string; name: string }>> {
    const projects = new Map<string, { memoryId: string; name: string }>();
    for (const row of await this.#registered()) if (!projects.has(row.memoryId)) projects.set(row.memoryId, { memoryId: row.memoryId, name: row.name });
    return [...projects.values()];
  }
  async #community(operation: UserProfileCommunityOperation, args?: Record<string, unknown>) {
    if (!this.options.community) fail('USER_PROFILE_COMMUNITY_UNAVAILABLE');
    try { return await this.options.community(operation, args); }
    catch (error) {
      const code = (error as {code?: unknown} | null)?.code;
      throw new UserProfileError(typeof code === 'string' && Object.hasOwn(errors, code) ? code : 'USER_PROFILE_COMMUNITY_UNAVAILABLE');
    }
  }
  /**
   * The shared CEO context, or null when this device is outside a community (then the CEO profile is this Mac's own).
   * Inside a community the owner's devices share one CEO: a device that has not stored its consent row yet is
   * enrolled here, so no person has to opt each Mac in. Leaving the community still removes the row (DB trigger).
   */
  async #shared(operation: 'status' | 'context'): Promise<Record<string, unknown> | null> {
    if (!this.options.community) return null;
    let result = await this.#community(operation);
    if (result.joined === false && result.enabled === false) return null;
    if (result.enabled === false) {
      const enrolled = await this.#community('enable', { consent: true });
      if (enrolled.enabled !== true) fail('USER_PROFILE_COMMUNITY_UNAVAILABLE');
      result = await this.#community(operation);
    }
    if (result.enabled !== true) fail('USER_PROFILE_COMMUNITY_UNAVAILABLE');
    return result;
  }
  async requireCeoProfile(expectedProfileRef?: string): Promise<{state: 'ready'; storage: CeoProfileState}> {
    const result = await this.#shared('status');
    if (!result) {
      // A connection made to address one community's CEO from several devices cannot be served by this Mac alone.
      if (expectedProfileRef !== undefined) fail('USER_PROFILE_COMMUNITY_REQUIRED');
      return {state: 'ready', storage: 'local'};
    }
    if (expectedProfileRef !== undefined && expectedProfileRef !== result.profileRef) fail('USER_PROFILE_COMMUNITY_MISMATCH');
    return {state: 'ready', storage: 'shared'};
  }
  #communitySnapshot(result: Record<string, unknown>) {
    if (result.enabled !== true || typeof result.roomId !== 'string' || typeof result.consentId !== 'string') fail('USER_PROFILE_COMMUNITY_UNAVAILABLE');
    const profile = normalizeUserProfileSnapshot(result.profile);
    // Bind the editor's revision to the room and this grant. Rejoining invalidates earlier drafts.
    const binding = createHash('sha256').update(JSON.stringify([result.roomId, result.consentId])).digest('hex');
    return {profile, revision: boundRevision(binding, profile.revision), binding, roomId: result.roomId, consentId: result.consentId};
  }
  async #localSnapshot() {
    const profile = await this.#ceoLocal.read();
    return {profile, revision: boundRevision(LOCAL_CEO_BINDING, profile.revision), binding: LOCAL_CEO_BINDING};
  }
  /** Entries written on this Mac before it joined a community, not yet in the shared profile. */
  #localOnly(local: UserProfileSnapshot['entries'], shared: UserProfileSnapshot['entries']) {
    const ids = new Set(shared.map(entry => entry.id));
    return local.filter(entry => !ids.has(entry.id));
  }
  async #ceoView() {
    const shared = await this.#shared('context');
    if (!shared) {
      const local = await this.#localSnapshot();
      return {ceoState: 'local' as const, profile: {...local.profile, revision: local.revision}, communityBinding: local.binding, localPending: 0};
    }
    const current = this.#communitySnapshot(shared);
    let localPending = 0;
    try { localPending = this.#localOnly((await this.#ceoLocal.read()).entries, current.profile.entries).length; }
    catch { /* An unreadable local copy never blocks the shared profile; it is simply not offered. */ }
    return {ceoState: 'shared' as const, profile: {...current.profile, revision: current.revision}, communityBinding: current.binding, localPending};
  }
  async #saveCommunity(save: UserProfileSave, shared: Record<string, unknown>) {
    const current = this.#communitySnapshot(shared);
    if (current.revision !== save.expectedRevision) fail('USER_PROFILE_CONFLICT');
    const prior = new Map(current.profile.entries.map(entry => [entry.id, JSON.stringify(entry)]));
    // A device may not have every project registered. The unchanged rules of other devices are carried forward.
    await this.#validateScopes({...save, entries: save.entries.filter(entry => prior.get(entry.id) !== JSON.stringify(entry))});
    const committed = this.#communitySnapshot(await this.#community('save', {
      expectedRoomId: current.roomId, expectedConsentId: current.consentId,
      expectedRevision: current.profile.revision, entries: save.entries,
    }));
    if (committed.roomId !== current.roomId || committed.consentId !== current.consentId) fail('USER_PROFILE_RESULT_UNCERTAIN');
    return {profile: {...committed.profile, revision: committed.revision}, communityBinding: committed.binding};
  }
  async #saveCeo(save: UserProfileSave) {
    const shared = await this.#shared('context');
    if (shared) return {ceoState: 'shared' as const, ...await this.#saveCommunity(save, shared)};
    const current = await this.#localSnapshot();
    if (current.revision !== save.expectedRevision) fail('USER_PROFILE_CONFLICT');
    const profile = await this.#ceoLocal.save({expectedRevision: current.profile.revision, entries: save.entries});
    return {ceoState: 'local' as const, profile: {...profile, revision: boundRevision(LOCAL_CEO_BINDING, profile.revision)}, communityBinding: LOCAL_CEO_BINDING};
  }
  /**
   * Carry the rules this Mac kept on its own into the shared profile, then empty the local copy. Matching by entry ID
   * makes a repeat harmless: an entry already shared is not added twice, and a leftover local copy is cleared next time.
   */
  async #adoptLocal(expectedRevision: string) {
    const shared = await this.#shared('context');
    if (!shared) fail('USER_PROFILE_COMMUNITY_REQUIRED');
    const current = this.#communitySnapshot(shared);
    if (current.revision !== expectedRevision) fail('USER_PROFILE_CONFLICT');
    const local = await this.#ceoLocal.read();
    const adding = this.#localOnly(local.entries, current.profile.entries);
    let saved = {profile: {...current.profile, revision: current.revision}, communityBinding: current.binding};
    if (adding.length) {
      const entries = [...current.profile.entries, ...adding];
      if (entries.length > USER_PROFILE_MAX_ENTRIES) fail('USER_PROFILE_LIMIT_EXCEEDED');
      saved = await this.#saveCommunity(normalizeUserProfileSave({expectedRevision: current.revision, entries}), shared);
    }
    if (local.entries.length) await this.#ceoLocal.save({expectedRevision: local.revision, entries: []});
    return {ceoState: 'shared' as const, ...saved, localPending: 0};
  }
  async perform(value: unknown) {
    const operation = (value as { operation?: unknown } | null)?.operation;
    if (operation === 'community-status') {
      exact(value, ['operation']);
      const shared = await this.#shared('status');
      return shared ? {ceoState: 'shared' as const, ...(typeof shared.profileRef === 'string' ? {profileRef: shared.profileRef} : {})}
        : {ceoState: 'local' as const};
    }
    if (operation === 'community-read') {
      exact(value, ['operation']);
      return {storage: 'community' as const, ...await this.#ceoView(), policy: USER_PROFILE_POLICY};
    }
    if (operation === 'community-save') {
      const row = exact(value, ['operation', 'confirmed', 'expectedRevision', 'entries']);
      if (row.confirmed !== true) fail('USER_PROFILE_CONFIRMATION_REQUIRED');
      const save = normalizeUserProfileSave({expectedRevision: row.expectedRevision, entries: row.entries});
      return {storage: 'community' as const, ...await this.#saveCeo(save), policy: USER_PROFILE_POLICY};
    }
    if (operation === 'community-adopt-local') {
      const row = exact(value, ['operation', 'expectedRevision']);
      if (typeof row.expectedRevision !== 'string') fail('USER_PROFILE_INVALID_INPUT');
      return {storage: 'community' as const, ...await this.#adoptLocal(row.expectedRevision), policy: USER_PROFILE_POLICY};
    }
    if (operation === 'read') {
      exact(value, ['operation']);
      return { storage: 'local' as const, profile: await this.#store.read(), policy: USER_PROFILE_POLICY };
    }
    if (operation === 'projects') {
      exact(value, ['operation']);
      return { storage: 'local' as const, projects: await this.projects() };
    }
    const row = exact(value, ['operation', 'confirmed', 'expectedRevision', 'entries']);
    if (operation !== 'save') fail('USER_PROFILE_INVALID_INPUT');
    if (row.confirmed !== true) fail('USER_PROFILE_CONFIRMATION_REQUIRED');
    const save = normalizeUserProfileSave({ expectedRevision: row.expectedRevision, entries: row.entries });
    // Reject invalid scopes before even creating a credential; the store repeats this
    // after credential awaits, immediately before the synchronous atomic commit.
    await this.#validateScopes(save);
    return { storage: 'local' as const, profile: await this.#store.save(save), policy: USER_PROFILE_POLICY };
  }
  async converse(connection:string, projectId:string|null, request:unknown) {
    return this.#conversation.perform(connection, projectId, request);
  }
  /** Exact current project admission before and after a possibly asynchronous key read. */
  async recallForProject(projectId: string | null, query?: string, explanationOrCursor?: boolean | string, cursor?: string): Promise<UserProfileRecall> {
    const includeExplanation = typeof explanationOrCursor === 'boolean' ? explanationOrCursor : undefined;
    cursor = typeof explanationOrCursor === 'string' ? explanationOrCursor : cursor;
    if (projectId !== null && (typeof projectId !== 'string' || !projectId || projectId.length > 200)) fail('USER_PROFILE_INVALID_INPUT');
    const project = projectId === null ? {memoryId: null} : await this.#resolve(projectId);
    if (!project) fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    const input = normalizeUserProfileRecallRequest({projectMemoryId: project.memoryId, ...(query === undefined ? {} : {query}), ...(cursor === undefined ? {} : {cursor}), ...(includeExplanation === undefined ? {} : {includeExplanation})});
    const recalled = await this.#store.recall(input);
    if (projectId !== null) { const current = await this.#resolve(projectId); if (!current || current.memoryId !== project.memoryId) fail('USER_PROFILE_SCOPE_UNAVAILABLE'); }
    return recalled;
  }
  /**
   * A room has no project binding. Project-scoped recovery uses a freshly resolved DEV registration.
   * Outside a community this reads this Mac's CEO profile, so the local OPS and projects follow it too.
   */
  async recallCeoProfile(query?: string, projectId?: string, expectedProfileRef?: string): Promise<UserProfileRecall> {
    const project = projectId === undefined ? undefined : await this.#resolve(projectId);
    if (projectId !== undefined && !project) fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    const input = normalizeUserProfileRecallRequest({projectMemoryId: project?.memoryId ?? null, ...(query === undefined ? {} : {query})});
    const shared = await this.#shared('context');
    if (!shared && expectedProfileRef !== undefined) fail('USER_PROFILE_COMMUNITY_REQUIRED');
    if (shared && expectedProfileRef !== undefined && expectedProfileRef !== shared.profileRef) fail('USER_PROFILE_COMMUNITY_MISMATCH');
    const profile = shared ? this.#communitySnapshot(shared).profile : await this.#ceoLocal.read();
    if (project) {
      const current = await this.#resolve(project.projectId);
      if (!current || current.memoryId !== project.memoryId) fail('USER_PROFILE_SCOPE_UNAVAILABLE');
    }
    return selectUserProfileRecall(profile, input, {community: true});
  }
}

const errors: Readonly<Record<string, { status: number; error: string }>> = {
  USER_PROFILE_CONNECTION_REQUIRED: { status: 403, error: '프로필 확인 대화를 시작한 MCP 연결을 다시 확인하세요.' },
  USER_PROFILE_REVIEW_EXPIRED: { status: 409, error: '확인 초안이 만료되었거나 다른 대화에서 만들어졌습니다. 다시 준비해 주세요.' },
  USER_PROFILE_REVIEW_LIMIT: { status: 429, error: '확인 대기 초안이 많습니다. 사용하지 않는 초안을 취소해 주세요.' },
  USER_PROFILE_ORIGIN_DENIED: { status: 403, error: '사용자 프로필은 이 기기의 AgentsToZ 화면에서만 관리할 수 있습니다.' },
  USER_PROFILE_NOT_FOUND: { status: 404, error: '사용자 프로필 요청 경로를 확인하세요.' },
  USER_PROFILE_METHOD_NOT_ALLOWED: { status: 405, error: '사용자 프로필 요청은 POST 방식만 허용됩니다.' },
  USER_PROFILE_INVALID_INPUT: { status: 400, error: '사용자 프로필 입력 형식을 확인하세요. 현재 초안은 유지됩니다.' },
  USER_PROFILE_CONFIRMATION_REQUIRED: { status: 400, error: '사용자가 직접 확인한 항목만 저장할 수 있습니다.' },
  USER_PROFILE_JSON_REQUIRED: { status: 415, error: '압축하지 않은 JSON 요청이 필요합니다.' },
  USER_PROFILE_BODY_TOO_LARGE: { status: 413, error: '사용자 프로필 요청 용량이 너무 큽니다.' },
  USER_PROFILE_LIMIT_EXCEEDED: { status: 413, error: '사용자 프로필 저장 용량 한도를 넘었습니다.' },
  USER_PROFILE_BODY_TIMEOUT: { status: 408, error: '요청 본문을 받는 시간이 초과되었습니다. 저장을 시작하지 않았습니다.' },
  USER_PROFILE_CONFLICT: { status: 409, error: '다른 창이나 기기에서 프로필이 바뀌었습니다. 저장본을 다시 읽고 비교하세요. 현재 초안은 유지됩니다.' },
  USER_PROFILE_SCOPE_UNAVAILABLE: { status: 409, error: '선택한 프로젝트의 등록과 장기기억 연결을 다시 확인하세요.' },
  USER_PROFILE_PROJECTS_UNAVAILABLE: { status: 503, error: '현재 등록된 프로젝트 목록을 확인하지 못했습니다.' },
  USER_PROFILE_LOCKED: { status: 423, error: '다른 창에서 프로필을 저장하고 있습니다. 잠시 후 다시 시도하세요.' },
  USER_PROFILE_LOCK_LOST: { status: 409, error: '저장 권한이 변경되었습니다. 프로필을 다시 읽어 확인하세요.' },
  USER_PROFILE_RESULT_UNCERTAIN: { status: 503, error: '저장 결과가 미확정입니다. 자동으로 재시도하지 말고 프로필을 다시 읽어 비교하세요.' },
  USER_PROFILE_RECOVERY_REQUIRED: { status: 503, error: '프로필 저장소의 복구 확인이 필요합니다. 기존 자료와 현재 초안은 유지됩니다.' },
  USER_PROFILE_CORRUPT: { status: 503, error: '저장한 프로필을 읽을 수 없습니다. 기존 자료는 유지됩니다.' },
  USER_PROFILE_SCHEMA_UNSUPPORTED: { status: 503, error: '더 새로운 프로필 저장 형식입니다. 앱을 업데이트하세요.' },
  USER_PROFILE_PATH_UNSAFE: { status: 503, error: '프로필 저장 경로를 확인하지 못했습니다.' },
  USER_PROFILE_FILE_TOO_LARGE: { status: 503, error: '프로필 저장 파일의 크기를 확인해야 합니다.' },
  USER_PROFILE_KEY_MISSING: { status: 503, error: '프로필 암호화 키를 찾을 수 없습니다. 키나 파일을 새로 덮어쓰지 않습니다.' },
  USER_PROFILE_KEY_UNAVAILABLE: { status: 503, error: '프로필 암호화 키에 접근할 수 없습니다. 잠금 상태를 확인하세요.' },
  USER_PROFILE_KEY_MALFORMED: { status: 503, error: '프로필 암호화 키를 확인하지 못했습니다. 기존 자료는 유지됩니다.' },
  USER_PROFILE_KEY_UNSUPPORTED: { status: 503, error: '이 운영체제에서는 프로필 암호화 저장을 지원하지 않습니다.' },
  USER_PROFILE_COMMUNITY_REQUIRED: { status: 409, error: '이 연결은 여러 기기가 함께 쓰는 선임 프로필용입니다. 아젠투지 대화의 커뮤니티에 들어간 기기에서 쓰세요.' },
  USER_PROFILE_COMMUNITY_CONSENT_REQUIRED: { status: 503, error: '커뮤니티 선임 프로필 연결을 확인하지 못했습니다. 잠시 후 다시 여세요.' },
  USER_PROFILE_COMMUNITY_DENIED: { status: 403, error: '이 기기의 선임 프로필 공유 권한을 확인하세요.' },
  USER_PROFILE_COMMUNITY_MISMATCH: { status: 409, error: '이 기기는 연결할 아젠투지 CEO와 다른 커뮤니티에 있습니다.' },
  USER_PROFILE_COMMUNITY_UNAVAILABLE: { status: 503, error: '선임 프로필을 확인하지 못했습니다. 커뮤니티 연결과 DB 업데이트를 확인하세요.' },
  USER_PROFILE_UNAVAILABLE: { status: 503, error: '프로필 요청 결과를 확인하지 못했습니다. 현재 상태를 다시 읽어 확인하세요.' },
};
export function userProfilePublicError(error: unknown) {
  const requested = error instanceof UserProfileError ? error.code : '';
  const code = Object.hasOwn(errors, requested) ? requested : 'USER_PROFILE_UNAVAILABLE';
  return { code, ...errors[code]! };
}

/** Bounded streaming JSON: reject length/encoding before allocation or credentials. */
async function readJson(req: Request): Promise<unknown> {
  const type = req.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const encoding = req.headers.get('content-encoding')?.trim().toLowerCase();
  if (type !== 'application/json' || (encoding && encoding !== 'identity')) fail('USER_PROFILE_JSON_REQUIRED');
  const declared = req.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))) fail('USER_PROFILE_INVALID_INPUT');
  if (declared !== null && Number(declared) > USER_PROFILE_HTTP_MAX_BYTES) fail('USER_PROFILE_BODY_TOO_LARGE');
  const reader = req.body?.getReader();
  if (!reader) fail('USER_PROFILE_INVALID_INPUT');
  const bytes = new Uint8Array(USER_PROFILE_HTTP_MAX_BYTES);
  let size = 0, stopped = false, completed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let aborted: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new UserProfileError('USER_PROFILE_BODY_TIMEOUT')), USER_PROFILE_HTTP_BODY_TIMEOUT_MS);
    aborted = () => reject(new UserProfileError('USER_PROFILE_INVALID_INPUT'));
    req.signal.addEventListener('abort', aborted, { once: true });
    if (req.signal.aborted) aborted();
  });
  try {
    const body = async () => {
      for (;;) {
        const part = await reader.read();
        if (stopped) fail('USER_PROFILE_INVALID_INPUT');
        if (part.done) break;
        if (size + part.value.byteLength > bytes.length) fail('USER_PROFILE_BODY_TOO_LARGE');
        bytes.set(part.value, size); size += part.value.byteLength;
      }
      if (declared !== null && Number(declared) !== size) fail('USER_PROFILE_INVALID_INPUT');
      try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))); }
      catch { return fail('USER_PROFILE_INVALID_INPUT'); }
    };
    const value = await Promise.race([body(), deadline]);
    completed = true;
    return value;
  } catch (error) {
    if (error instanceof UserProfileError) throw error;
    return fail('USER_PROFILE_INVALID_INPUT');
  } finally {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    if (aborted) req.signal.removeEventListener('abort', aborted);
    bytes.fill(0);
    if (!completed) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* cancellation must not delay the response */ }
  }
}

/** Local management origin admission is mandatory and precedes body/store access. */
export async function handleUserProfileRequest(req: Request, host: Pick<UserProfileHost, 'perform'>,
  options: { authorize: (req: Request) => boolean; headers?: HeadersInit }): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Vary', 'Origin');
  try {
    if (!options.authorize(req)) fail('USER_PROFILE_ORIGIN_DENIED');
    const url = new URL(req.url);
    if (url.pathname !== USER_PROFILE_PATH) fail('USER_PROFILE_NOT_FOUND');
    if (req.method !== 'POST') fail('USER_PROFILE_METHOD_NOT_ALLOWED');
    if (url.search || req.url.includes('?') || url.hash) fail('USER_PROFILE_INVALID_INPUT');
    return Response.json({ success: true, ...await host.perform(await readJson(req)) }, { headers });
  } catch (error) {
    const detail = userProfilePublicError(error);
    if (detail.status === 405) headers.set('Allow', 'POST');
    if (detail.status === 413 || detail.status === 408) {
      headers.set('Connection', 'close');
      if (req.body && !req.body.locked) void req.body.cancel().catch(() => {});
    }
    return Response.json({ success: false, code: detail.code, error: detail.error }, { status: detail.status, headers });
  }
}
