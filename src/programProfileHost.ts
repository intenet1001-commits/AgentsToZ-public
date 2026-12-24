import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {cliAccountAgent} from './cliAccountProtocol';
import {createProfileSecret, openProfile, sealProfile} from './programProfileCrypto';
import {accountSetId,type AccountSet} from './accountSetsProtocol';
import {PLATFORM_CLI_PROVIDERS} from './platformCliProtocol';
import {pathEntryExists, readPrivateFileStrict, writePrivateFileAtomically} from './remoteControlHostVault';
import {
  PROFILE_LIMIT, PROFILE_REQUEST_BYTES, PROGRAM_PROFILE_SYNC_PATH, ProfileFault,
  profileData, profileEnvelope, profileGoogleAccounts, profileId, profileInvite, profileName, profileOrigin, profileRecord, profileRevision, profileRole, profileSecret,
  type LocalProgramProfile, type ProfileData, type ProfileEnvelope, type ProfileInvite, type ProfileProject, type ProfileRole,
  type ProgramProfileGoogleAccounts, type ProgramProfileServiceAccounts,
} from './programProfileProtocol';

type IndexEntry = {
  id: string; origin: string;
  stored?: {envelope: ProfileEnvelope; role: ProfileRole};
  pending?: 'create' | 'join';
  blocked?: true;
  localAccountSetId?: string;
  localName?: string;
  google?: ProgramProfileGoogleAccounts;
};
type ProfileAccounts = Pick<IndexEntry, 'localAccountSetId' | 'google'>;
type Index = {version: 1; selected: string | null; entries: IndexEntry[]; defaultAccounts?: ProfileAccounts};
type Secrets = {
  key: string; credential: string;
  invitation?: string;
  initial?: ProfileEnvelope;
};
type Dependencies = {
  root: string;
  device: () => string;
  projects: () => Promise<readonly ProfileProject[]>;
  accountSets?: () => readonly AccountSet[];
  googleAccounts?: () => readonly {id: string; label: string}[];
  secret: { get: (id: string) => Promise<string | null>; set: (id: string, value: string) => Promise<void> };
  fetch?: typeof fetch;
};
type LaunchScope = {
  id:string|null; accountId?:string; services?:ProgramProfileServiceAccounts;
  verify:(context?:{summary:{targetId:string;agent:string}})=>Promise<()=>void>;
};
type SubmissionScope={targetId:string;agent:string;scope:LaunchScope|undefined;at:number};

export class ProgramProfileHost {
  private readonly file: string;
  private queue = Promise.resolve();
  private readonly submissions = new Map<string,SubmissionScope>();
  private readonly sessions = new Map<string,string|null>();
  constructor(private readonly deps: Dependencies) {
    this.file = join(deps.root, 'program-profiles-v1.json');
  }

  private read(): Index {
    const text = readPrivateFileStrict(this.file);
    if (text === null && !pathEntryExists(this.file)) return {version: 1, selected: null, entries: []};
    const unavailable = () => new ProfileFault(503, 'LOCAL', '이 기기의 프로그램 프로필 저장소를 읽지 못했습니다.');
    if (!text || Buffer.byteLength(text) > PROFILE_LIMIT * PROFILE_REQUEST_BYTES) throw unavailable();
    try {
      const index = profileRecord(JSON.parse(text), ['version', 'selected', 'entries', 'defaultAccounts']);
      if (index.version !== 1 || !Array.isArray(index.entries) || index.entries.length > PROFILE_LIMIT) throw unavailable();
      const selected = index.selected === null ? null : profileId(index.selected);
      const entries: IndexEntry[] = index.entries.map(item => {
        const row = profileRecord(item, ['id', 'origin', 'stored', 'pending', 'blocked', 'localAccountSetId', 'localName', 'google']);
        const accounts = this.readAccounts(row);
        if (row.localName !== undefined) {
          if (row.origin !== '' || row.stored || row.pending || row.blocked) throw unavailable();
          return {id: profileId(row.id), origin: '', localName: profileName(row.localName), ...accounts};
        }
        const entry: IndexEntry = {id: profileId(row.id), origin: profileOrigin(row.origin), ...accounts};
        if (row.pending === 'create' || row.pending === 'join') entry.pending = row.pending;
        if (row.blocked === true) entry.blocked = true;
        if (row.stored) {
          const saved = profileRecord(row.stored, ['envelope', 'role']);
          entry.stored = {envelope: profileEnvelope(saved.envelope), role: profileRole(saved.role)};
        }
        if (!entry.stored && !entry.pending) throw unavailable();
        return entry;
      });
      if (new Set(entries.map(entry => entry.id)).size !== entries.length
        || selected && !entries.some(entry => entry.id === selected && (entry.stored || entry.localName))) throw unavailable();
      const defaults = index.defaultAccounts === undefined ? undefined
        : this.readAccounts(profileRecord(index.defaultAccounts, ['localAccountSetId', 'google']));
      return {version: 1, selected, entries, ...(defaults ? {defaultAccounts: defaults} : {})};
    } catch {
      throw unavailable();
    }
  }

  private readAccounts(row: Record<string, unknown>): ProfileAccounts {
    if (row.localAccountSetId !== undefined && !accountSetId(row.localAccountSetId)) {
      throw new ProfileFault(409, 'ACCOUNT', '이 기기의 계정 세트를 확인하세요.');
    }
    return {
      ...(accountSetId(row.localAccountSetId) ? {localAccountSetId: row.localAccountSetId} : {}),
      ...(row.google === undefined ? {} : {google: profileGoogleAccounts(row.google)}),
    };
  }

  private changeAccounts(accounts: ProfileAccounts, operation: unknown, value: unknown) {
    if (operation === 'bind-account-set') {
      if (value === null) delete accounts.localAccountSetId;
      else {
        if (!accountSetId(value) || !this.deps.accountSets?.().some(set => set.id === value)) {
          throw new ProfileFault(400, 'ACCOUNT', '이 기기의 계정 세트를 선택하세요.');
        }
        accounts.localAccountSetId = value;
      }
      return;
    }
    if (value === null) { delete accounts.google; return; }
    const google = profileGoogleAccounts(value);
    const existing = new Set((this.deps.googleAccounts?.() ?? []).map(row => row.id));
    if (google.accounts.some(row => !existing.has(row.id))) {
      throw new ProfileFault(400, 'ACCOUNT', '이 기기에 연결된 Google Workspace 계정을 선택하세요.');
    }
    accounts.google = google;
  }

  private save(index: Index) {
    writePrivateFileAtomically(this.deps.root, this.file, JSON.stringify(index));
  }

  private async keys(id: string): Promise<Secrets> {
    const value = await this.deps.secret.get(id);
    if (!value) throw new ProfileFault(503, 'KEY', '이 기기의 프로그램 프로필 키를 열지 못했습니다.');
    const item = profileRecord(JSON.parse(value), ['key', 'credential', 'invitation', 'initial']);
    return {key: profileSecret(item.key), credential: profileSecret(item.credential),
      ...(item.invitation ? {invitation: profileSecret(item.invitation)} : {}),
      ...(item.initial ? {initial: profileEnvelope(item.initial)} : {})};
  }

  private async cloud(entry: IndexEntry, keys: Secrets, operation: string, extra: Record<string, unknown> = {}) {
    const response = await (this.deps.fetch ?? fetch)(entry.origin + PROGRAM_PROFILE_SYNC_PATH, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${keys.credential}`},
      body: JSON.stringify({operation, id: entry.id, device: profileId(this.deps.device()), ...extra}),
    });
    if (!response.ok) {
      if (response.status === 403) throw new ProfileFault(403, 'DENIED', '이 기기의 프로필 접근 권한을 확인하세요.');
      if (response.status === 409) throw new ProfileFault(409, 'CONFLICT', '최신 프로필을 불러온 뒤 다시 확인하세요.');
      throw new ProfileFault(503, 'REMOTE', 'Tailscale의 프로그램 프로필 서버에 연결하지 못했습니다.');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ProfileFault(502, 'REMOTE', '프로필 서버 응답을 읽지 못했습니다.');
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > PROFILE_REQUEST_BYTES) throw new ProfileFault(502, 'REMOTE', '프로필 서버 응답이 너무 큽니다.');
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8')) as unknown;
  }

  private install(entry: IndexEntry, keys: Secrets, value: unknown) {
    const reply = profileRecord(value, ['id', 'role', 'envelope']);
    const envelope = profileEnvelope(reply.envelope);
    if (reply.id !== entry.id || envelope.revision < (entry.stored?.envelope.revision ?? 0)) {
      throw new ProfileFault(409, 'CONFLICT', '서버에서 이전 프로필 버전을 반환했습니다.');
    }
    openProfile(entry.id, keys.key, envelope);
    entry.stored = {envelope, role: profileRole(reply.role)};
    delete entry.pending;
    delete entry.blocked;
  }

  private entry(index: Index, id: unknown) {
    const selected = index.entries.find(row => row.id === profileId(id));
    if (!selected) throw new ProfileFault(404, 'UNKNOWN', '이 기기에 연결된 프로그램 프로필을 확인하세요.');
    return selected;
  }

  private async view(index: Index) {
    const profiles: LocalProgramProfile[] = [];
    const pending: Array<{id: string; origin: string}> = [];
    const blocked: string[] = [];
    for (const entry of index.entries) {
      if (entry.localName) {
        profiles.push({id: entry.id, origin: '', role: 'owner', revision: 1, local: true,
          value: {name: entry.localName, projectMemoryIds: []}, ...this.readAccounts(entry)});
        continue;
      }
      if (entry.blocked) { blocked.push(entry.id); continue; }
      if (!entry.stored) { pending.push({id: entry.id, origin: entry.origin}); continue; }
      try {
        const {key} = await this.keys(entry.id);
        profiles.push({id: entry.id, origin: entry.origin, role: entry.stored.role, revision: entry.stored.envelope.revision,
          value: openProfile(entry.id, key, entry.stored.envelope), ...this.readAccounts(entry)});
      }catch{blocked.push(entry.id);}
    }
    const {projectIds} = blocked.includes(index.selected??'')?{projectIds:[]}:await this.localScope(index);
    return {selected: index.selected, profiles, pending, blocked, projectIds, defaultAccounts: index.defaultAccounts ?? {}};

  }

  private async localScope(index: Index) {
    const selected = index.selected;
    const entry = index.entries.find(value => value.id === selected && !value.blocked);
    if (!entry?.stored) return {selected, projectIds: []};
    const {key} = await this.keys(entry.id);
    const value=openProfile(entry.id, key, entry.stored.envelope);
    return {selected, projectIds: (await this.deps.projects()).filter(project=>project.ops
      ?project.memoryId===value.opsMemoryId:value.projectMemoryIds.includes(project.memoryId)).map(project=>project.id)};
  }

  private async registered(value: unknown): Promise<ProfileData> {
    const data = profileData(value);
    const inventory = await this.deps.projects();
    const projects = new Set(inventory.filter(project=>!project.ops).map(project => project.memoryId));
    if (data.projectMemoryIds.some(id => !projects.has(id)) || data.opsMemoryId && !inventory.some(project=>project.ops&&project.memoryId===data.opsMemoryId)) {
      throw new ProfileFault(409, 'PROJECT', '이 기기에 등록된 프로젝트 기억만 연결할 수 있습니다.');
    }
    return data;
  }

  private async sync(index: Index, entry: IndexEntry, retryPending: boolean) {
    if (entry.localName) return;
    const keys = await this.keys(entry.id);
    if (entry.pending && !retryPending) return;
    const operation = entry.pending ?? 'read';
    const extra = operation === 'create' ? {envelope: keys.initial}
      : operation === 'join' ? {invitation: keys.invitation} : {};
    try {
      if(operation==='join'){
        const preview=await this.cloud(entry,keys,'preview-join',extra);
        this.install({...entry},keys,preview);
      }
      this.install(entry, keys, await this.cloud(entry, keys, operation, extra));
      this.save(index);
    } catch (error) {
      if (error instanceof ProfileFault && error.status === 403 && entry.stored) {
        entry.blocked = true;
        this.save(index);
      }
      throw error;
    }
  }

  private async perform(input: unknown) {
    const body = profileRecord(input, ['operation', 'id', 'origin', 'value', 'invite', 'role', 'expectedRevision', 'revokeDevice','accountSetId','name','google']);
    const index = this.read();
    if (body.operation === 'list') return this.view(index);
    if (body.operation === 'scope') return this.localScope(index);
    if (body.operation === 'projects') return {projects: await this.deps.projects()};
    if (body.operation === 'account-sets') return {accountSets:(this.deps.accountSets?.()??[]).map(set=>({id:set.id,name:set.name}))};
    if (body.operation === 'google-accounts') return {accounts: this.deps.googleAccounts?.() ?? []};
    if (body.operation === 'create-local') {
      if (index.entries.length >= PROFILE_LIMIT) throw new ProfileFault(409, 'LIMIT', '기기에 연결된 프로그램 프로필을 확인하세요.');
      const entry: IndexEntry = {id: randomUUID(), origin: '', localName: profileName(body.name)};
      if (body.accountSetId !== undefined) this.changeAccounts(entry, 'bind-account-set', body.accountSetId);
      index.entries.push(entry);
      index.selected = entry.id;
      this.save(index);
      return this.view(index);
    }
    if (body.id === null && (body.operation === 'bind-account-set' || body.operation === 'bind-google-accounts')) {
      this.changeAccounts(index.defaultAccounts ??= {}, body.operation,
        body.operation === 'bind-account-set' ? body.accountSetId : body.google);
      this.save(index);
      return this.view(index);
    }
    if (body.operation === 'select') {
      const entry = body.id === null ? undefined : this.entry(index, body.id);
      if (entry) await this.sync(index, entry, false);
      if (entry && (!entry.stored && !entry.localName || entry.blocked)) throw new ProfileFault(409, 'PENDING', '프로필 연결을 먼저 완료하세요.');
      index.selected = entry?.id ?? null;
      this.save(index);
      return this.view(index);
    }
    if (body.operation === 'create' || body.operation === 'join') {
      const invite = body.operation === 'join' ? profileInvite(body.invite) : null;
      const id = invite?.profileId ?? randomUUID();
      const existing=index.entries.find(entry=>entry.id===id);
      if (existing?(!existing.blocked||existing.origin!==invite?.origin):index.entries.length>=PROFILE_LIMIT) {
        throw new ProfileFault(409, 'LIMIT', '기기에 연결된 프로그램 프로필을 확인하세요.');
      }
      const entry: IndexEntry = {id, origin: invite?.origin ?? profileOrigin(body.origin), pending: invite ? 'join' : 'create'};
      const key = invite?.key ?? createProfileSecret();
      const keys: Secrets = {key, credential: createProfileSecret(),
        ...(invite ? {invitation: invite.invitation} : {initial: sealProfile(id, 1, key, await this.registered(body.value))})};
      await this.deps.secret.set(id, JSON.stringify(keys));
      if (existing) {
        index.entries = index.entries.filter(row => row !== existing);
        if (index.selected === id) index.selected = null;
      }
      index.entries.push(entry);
      this.save(index);
      await this.sync(index, entry, true);
      return this.view(index);
    }
    const entry = this.entry(index, body.id);
    if (body.operation === 'refresh' || body.operation === 'retry') {
      await this.sync(index, entry, body.operation === 'retry');
      return this.view(index);
    }
    if (body.operation === 'discard-pending' && entry.pending && !entry.stored) {
      index.entries = index.entries.filter(row => row !== entry);
      this.save(index);
      return this.view(index);
    }
    if (body.operation === 'bind-account-set' || body.operation === 'bind-google-accounts') {
      await this.sync(index,entry,false);
      if ((!entry.stored && !entry.localName) || entry.blocked) throw new ProfileFault(403, 'DENIED', '프로필 접근 권한을 확인하세요.');
      this.changeAccounts(entry, body.operation, body.operation === 'bind-account-set' ? body.accountSetId : body.google);
      this.save(index);
      return this.view(index);
    }
    if (entry.localName) {
      if (body.operation !== 'rename-local') throw new ProfileFault(400, 'INVALID', '이 기기의 프로필 동작을 확인하세요.');
      entry.localName = profileName(body.name);
      this.save(index);
      return this.view(index);
    }
    const keys = await this.keys(entry.id);
    if (!entry.stored || entry.blocked) throw new ProfileFault(403, 'DENIED', '프로필 접근 권한을 다시 확인하세요.');
    if (body.operation === 'edit') {
      const expectedRevision = profileRevision(body.expectedRevision);
      if (expectedRevision !== entry.stored.envelope.revision) throw new ProfileFault(409, 'CONFLICT', '최신 프로필을 확인하세요.');
      const value = profileData(body.value);
      // An editor may retain or remove a shared link absent on this device, but
      // adding one requires a verified local registration.
      const previous=openProfile(entry.id, keys.key, entry.stored.envelope);
      await this.registered({name:value.name,projectMemoryIds:value.projectMemoryIds.filter(id=>!previous.projectMemoryIds.includes(id)),
        ...(value.opsMemoryId&&value.opsMemoryId!==previous.opsMemoryId?{opsMemoryId:value.opsMemoryId}:{})});
      const envelope = sealProfile(entry.id, expectedRevision + 1, keys.key, value);
      this.install(entry, keys, await this.cloud(entry, keys, 'write', {expectedRevision, envelope}));
      this.save(index);
      return this.view(index);
    }
    if (body.operation === 'invite') {
      const response = profileRecord(await this.cloud(entry, keys, 'invite', {role: body.role}), ['invitation', 'expiresAt']);
      const invite: ProfileInvite = {origin: entry.origin, profileId: entry.id, invitation: profileSecret(response.invitation), key: keys.key};
      return {invite, expiresAt: response.expiresAt};
    }
    if (body.operation === 'members' || body.operation === 'revoke') {
      const extra = body.operation === 'revoke' ? {revokeDevice: profileId(body.revokeDevice)} : {};
      return this.cloud(entry, keys, body.operation, extra);
    }
    throw new ProfileFault(400, 'INVALID', '프로그램 프로필 동작을 확인하세요.');
  }

  handle(value: unknown) {
    const operation = this.queue.then(() => this.perform(value));
    this.queue = operation.then(() => {}, () => {});
    return operation;
  }

  launchScope(target: string,agent?:string,references:readonly string[]=[]):LaunchScope|undefined {
    const index=this.read();
    const id=index.selected;
    const entry = id ? this.entry(index, id) : undefined;
    const selection = this.selection(entry ?? index.defaultAccounts ?? {}, agent);
    if (!entry && !selection.accountId && !selection.services) return undefined;
    const verifyAccounts = () => {
      const now = this.read();
      const current = id ? this.entry(now, id) : now.defaultAccounts ?? {};
      if (JSON.stringify(this.selection(current, agent)) !== JSON.stringify(selection)) {
        throw new ProfileFault(409, 'ACCOUNT', '시작 직전에 프로그램 프로필의 계정이 변경되었습니다.');
      }
    };
    return {id, ...selection, verify:async context=>{
      if(context&&(context.summary.targetId!==target||agent&&context.summary.agent!==agent)) {
        throw new ProfileFault(409,'CONFLICT','프로그램 프로필에 등록한 시작 대상이 바뀌었습니다.');
      }
      if (!id || entry?.localName) return verifyAccounts;
      const verifyScope = await this.authorize(id, target, {references});
      return () => { verifyScope(); verifyAccounts(); };
    }};
  }

  submissionScope(id:string,launch?:{targetId:string;agent:string},references:readonly string[]=[]):LaunchScope|undefined{
    const now=Date.now();
    for(const [key,row] of this.submissions)if(now-row.at>10*60*1000)this.submissions.delete(key);
    const previous=this.submissions.get(id);
    if(previous){
      if(launch&&(previous.targetId!==launch.targetId||previous.agent!==launch.agent)){
        throw new ProfileFault(409,'CONFLICT','같은 제출 ID로 시작 대상을 변경할 수 없습니다.');
      }
      return previous.scope;
    }
    if(launch){
      const scope=this.launchScope(launch.targetId,launch.agent,references);
      if(this.submissions.size>=512)throw new ProfileFault(409,'LIMIT','진행 중인 프로그램 프로필 작업 제출을 먼저 확인하세요.');
      this.submissions.set(id,{...launch,scope,at:now});
      return scope;
    }
  }

  missingSubmissionScope(id:string){
    if (this.submissions.has(id)) return false;
    const index = this.read();
    return Boolean(index.entries.length || index.defaultAccounts);
  }

  finishSubmission(id:string){this.submissions.delete(id);}

  bindSession(sessionId:string,scope:LaunchScope,alive:(id:string)=>boolean){
    this.bindSessionProfile(sessionId,scope.id,alive);
  }

  inheritSession(sessionId:string,previousId:string,alive:(id:string)=>boolean){
    const profileId = this.sessions.get(previousId);
    if (profileId !== undefined) this.bindSessionProfile(sessionId,profileId,alive);
  }

  private bindSessionProfile(sessionId:string,profileId:string|null,alive:(id:string)=>boolean){
    for(const id of this.sessions.keys())if(!alive(id))this.sessions.delete(id);
    if(!this.sessions.has(sessionId))this.sessions.set(sessionId,profileId);
  }

  private referenceId(sessionId?:string){
    return sessionId ? this.sessions.get(sessionId) : this.read().selected;
  }

  async authorizeReference(target:string,sessionId?:string){
    const id=this.referenceId(sessionId);
    if(id && !this.entry(this.read(), id).localName)(await this.authorize(id,target))();
  }

  rules(sessionId?:string){
    const id=this.referenceId(sessionId);
    if(!id)return undefined;
    const operation=this.queue.then(async()=>{
      const index=this.read();
      const entry=this.entry(index,id);
      if(entry.localName)return undefined;
      await this.sync(index,entry,false);
      if(entry.blocked||!entry.stored)return undefined;
      const profile=openProfile(id,(await this.keys(id)).key,entry.stored.envelope);
      return profile.rules?{name:profile.name,rules:profile.rules}:undefined;
    });
    this.queue=operation.then(()=>{},()=>{});
    return operation;
  }

  private selection(entry:ProfileAccounts, agent?:string):{accountId?:string; services?:ProgramProfileServiceAccounts} {
    const set = entry.localAccountSetId ? this.deps.accountSets?.().find(row => row.id === entry.localAccountSetId) : undefined;
    if (entry.localAccountSetId && !set) throw new ProfileFault(409, 'ACCOUNT', '프로필에 연결한 이 기기의 계정 세트를 다시 선택하세요.');
    const accountId = cliAccountAgent(agent) ? set?.members[`ai:${agent}`] : undefined;
    if (cliAccountAgent(agent) && set && !accountId) throw new ProfileFault(409, 'ACCOUNT', '이 AI를 이 프로그램 프로필의 계정 세트에 연결하세요.');
    const accounts: ProgramProfileServiceAccounts['accounts'] = {};
    for (const provider of PLATFORM_CLI_PROVIDERS) {
      const id = set?.members[`cli:${provider}`];
      if (id) accounts[provider] = id;
    }
    const hasServiceAccounts = Object.keys(accounts).length>0;
    const services = hasServiceAccounts || entry.google ? {...(hasServiceAccounts ? {accounts} : {}), ...(entry.google ? {google: entry.google} : {})} : undefined;
    return {accountId: accountId || undefined, services};
  }

  async authorizeSelected(target: string) {
    return this.launchScope(target)?.verify();
  }

  /** The scope is captured at admission and checked again before the normal launcher can spawn. */
  private authorize(id: string, target: string, launch?:{references:readonly string[]}) {
    const operation = this.queue.then(async () => {
      const index = this.read();
      const entry = this.entry(index, id);
      await this.sync(index, entry, false);
      if (!entry.stored || entry.blocked) throw new ProfileFault(403, 'DENIED', '프로필 권한을 확인하세요.');
      const {key} = await this.keys(id);
      const value = openProfile(id, key, entry.stored.envelope);
      const projects = await this.deps.projects();
      const allowed=new Set(projects.filter(project=>project.ops
        ?project.memoryId===value.opsMemoryId:value.projectMemoryIds.includes(project.memoryId)).map(project=>project.id));
      if (!allowed.has(target) || launch?.references.some(reference=>!allowed.has(reference))) {
        throw new ProfileFault(403, 'PROJECT', '이 프로필에 연결된 프로젝트를 선택하세요.');
      }
      const revision=entry.stored.envelope.revision;
      return ()=>{
        const current=this.entry(this.read(),id);
        if(current.blocked||current.stored?.envelope.revision!==revision) {
          throw new ProfileFault(409,'CONFLICT','시작 직전에 프로그램 프로필이 변경되었습니다.');
        }
      };
    });
    this.queue = operation.then(() => {}, () => {});
    return operation;
  }
}
