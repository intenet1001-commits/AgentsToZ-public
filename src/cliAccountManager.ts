import {execFile, spawn, type ChildProcess} from 'node:child_process';
import {dirname, join, isAbsolute} from 'node:path';
import {mkdirSync, lstatSync, realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {readLocalMetadataFile} from './localMetadataFile';
import {defaultCodexUsageEnvironment} from '../codex-rate-limits';
import {CliAccountIdentity} from './cliAccountIdentity';
import {CliAccountStore} from './cliAccountStore';
import {AgyAccountKeychain, agyAccountEnvironment, agyLoginShellCommand, agySharedTrustArgs, classifyAgyModels, writeAgyAccountShellFiles} from './cliAccountAgy';
import {agySettingsPath} from './agyEffortSettings';
import {accountNameWithAlias, HOST_CLI_ACCOUNT_ID, normalizeCliAccountAdminRequest, type CliAccountAdminRequest, type CliAccountAgent, type CliAccountIdentities, type CliAccountDefaults, type CliAccountSelection, type CliAccountSetupState, type CliAccountSummary} from './cliAccountProtocol';
import {cliAccountHostSetupDirectory,adoptCliSharedSetup, cliAccountSetupDirectory, ensureCliSharedSetup, releaseCliSharedSetup, writeClaudeSharedMcpConfig} from './cliAccountSetup';
import {WorkroomRequestLedger} from './workroomRequestLedger';
import {AccountLoginUrlCapture} from './accountVaultLoginUrl';

import type {CliAccountLaunch} from './cliAccountHostContract';
export type {CliAccountLaunch} from './cliAccountHostContract';
export const AI_CLI_ACCOUNT_PINNED='AGENTSTOZ_AI_ACCOUNT_PINNED';
/** Host-only fingerprint; file contents and digest never leave this process. */
function codexUsageFingerprint(directory:string,cwd:string,requireAuth=true):{value:string;hasAuth:boolean} {
 const paths=[join(directory,'auth.json'),join(directory,'config.toml'),'/etc/codex/managed_config.toml'];
 for(let dir=cwd;;dir=dirname(dir)){paths.push(join(dir,'.codex','config.toml'));if(dirname(dir)===dir)break;}
 const hash=createHash('sha256');let hasAuth=false;
 for(const path of [...new Set(paths)]){
  let stat;try{stat=lstatSync(path);}catch(e:any){if(e?.code==='ENOENT'&&(path!==paths[0]||!requireAuth)){hash.update('missing\0'+path+'\0');continue;}throw Error('계정 인증 또는 설정을 확인하지 못했습니다.');}
  if(path===paths[0])hasAuth=true;
  if(path===paths[0]&&(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||process.platform!=='win32'&&(stat.uid!==process.getuid?.()||!!(stat.mode&0o077))))throw Error('계정 인증을 확인하지 못했습니다.');
  const resolved=stat.isSymbolicLink()?realpathSync(path):path, content=readLocalMetadataFile(resolved,65536);
  if(content===null)throw Error('계정 인증 또는 설정을 확인하지 못했습니다.');
  hash.update(path+'\0'+resolved+'\0'+stat.dev+':'+stat.ino+':'+stat.size+':'+stat.mtimeMs+':'+stat.ctimeMs+'\0').update(content).update('\0');
 }
 return {value:hash.digest('hex'),hasAuth};
}
export interface CliAccountLogin {finished: Promise<boolean>; stop(): Promise<void>}
export interface CliAccountManagerDependencies {
  store: CliAccountStore;
  executable(agent: CliAccountAgent): string | null;
  env?: Record<string,string|undefined>;
  probe?(agent: CliAccountAgent, executable: string, env: Record<string,string|undefined>, args: string[]): Promise<CliAccountSummary['authState']>;
  login?(agent: CliAccountAgent, executable: string, env: Record<string,string|undefined>, args: string[]): CliAccountLogin;
  inUse?(accountId: string): boolean;
  selectionChanged?(): Promise<void>;
  /** Antigravity accounts (macOS): each account's own keychain (src/cliAccountAgy.ts). Without it agy has only this Mac's login. */
  agyKeychain?: AgyAccountKeychain;
  /** Opens agy's own sign-in screen in a visible terminal (agy needs a TTY); rejects when the terminal did not open. */
  openTerminal?(command: string, cwd: string, title: string): Promise<void>;
  /** This Mac's own home (the account folder is HOME only for agy itself). */
  realHome?: string;
  /** How often a visible agy sign-in is checked. */
  agyLoginPollMs?: number;
  /** The clock of the automatic status checks (tests). */
  now?(): number;
}
/** Explicit profiles must not inherit a token, gateway or cloud-provider choice from the host process. */
export function cliAccountEnvironment(agent: CliAccountAgent, directory: string, base: Record<string,string|undefined>): Record<string,string|undefined> {
  const env = {...base};
  for (const key of Object.keys(env)) if (/^(OPENAI_|CODEX_|ANTHROPIC_|CLAUDE_|AGENTSTOZ_VOICE_API_KEY$|(?:VITE_)?SUPABASE_SERVICE_ROLE_KEY$|(?:PORTMGR_|AGENTSTOZ_).*CAPABILITY)/.test(key)) delete env[key];
  delete env.SSH_CONNECTION; delete env.SSH_CLIENT; delete env.SSH_TTY;
  delete env.BROWSER; // Let the official local login command open the user's browser.
  env[agent === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = directory;
  env.LANG ||= 'en_US.UTF-8';
  return env;
}
/** Only classification is returned. Never persist or return email, API key source, stdout or stderr. */
export function classifyCliAccountProbe(agent: CliAccountAgent, ok: boolean, output: string): CliAccountSummary['authState'] {
  if (agent === 'claude') {
    try {
      const r = JSON.parse(output);
      return ok && r.loggedIn === true && r.authMethod === 'claude.ai' ? 'signed-in' : r.loggedIn === false ? 'signed-out' : 'unknown';
    } catch { return 'unknown'; }
  }
  const text = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim();
  return ok && /^Logged in using ChatGPT\b/i.test(text) ? 'signed-in' : /^Not logged in\b/i.test(text) ? 'signed-out' : 'unknown';
}
function probe(agent: CliAccountAgent, executable: string, env: Record<string,string|undefined>, prefix: string[]) {
  // agy has no status command: its model list answers only when signed in (measured 1.4.7, about 2 s over the network).
  if (agent === 'agy') return new Promise<CliAccountSummary['authState']>(resolve => execFile(executable, [...prefix, 'models'],
    {env, cwd: env.HOME, timeout: 25_000, maxBuffer: 65_536, encoding: 'utf8'},
    (error, stdout, stderr) => resolve(classifyAgyModels(!error, stdout + '\n' + stderr))));
  return new Promise<CliAccountSummary['authState']>(resolve => execFile(executable,
    [...prefix, ...(agent === 'codex' ? ['login','status'] : ['auth','status','--json'])],
    {env, cwd: agent === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR, timeout: 5000, maxBuffer: 16_384, encoding: 'utf8'},
    (error, stdout, stderr) => resolve(classifyCliAccountProbe(agent, !error, agent === 'claude' ? stdout : stdout + '\n' + stderr))));
}
/**
 * agy signs in only on its own screen in a terminal, which this app cannot own: the terminal is opened, then the account
 * is checked until it answers signed in (or the person cancels, or ten minutes pass). The terminal itself stays the person's.
 */
export function watchCliAccountLogin(open: () => Promise<void>, signedIn: () => Promise<boolean>, intervalMs = 4000, timeoutMs = 10 * 60_000): CliAccountLogin {
  let stopped = false, wake: (() => void) | null = null;
  const pause = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(() => { wake = null; resolve(); }, ms); wake = () => { clearTimeout(timer); wake = null; resolve(); }; });
  const finished = (async () => {
    await open();
    const end = Date.now() + timeoutMs;
    while (!stopped && Date.now() < end) {
      await pause(intervalMs);
      if (stopped) return false;
      if (await signedIn().catch(() => false)) return !stopped;
    }
    return false;
  })().catch(() => false);
  return {finished, async stop() { stopped = true; wake?.(); await finished; }};
}
/** One owned process tree, bounded time/output, with no login output in the UI, logs or API. */
export function startCliAccountLogin(agent: CliAccountAgent, executable: string, env: Record<string,string|undefined>, prefix: string[],onLoginUrl?:(url:string)=>void): CliAccountLogin {
  const child: ChildProcess = spawn(executable, [...prefix, ...(agent === 'codex' ? ['login'] : ['auth','login','--claudeai'])],
    {env, cwd: agent === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR, detached: process.platform !== 'win32', stdio: ['ignore','pipe','pipe']});
  let done = false, stopping = false, bytes = 0;
  const signal = (hard: boolean) => {
    if (!child.pid) return;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(child.pid), '/T', ...(hard ? ['/F'] : [])], {timeout: 5000, windowsHide: true}, () => {});
    } else try { process.kill(-child.pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch { /* gone */ }
  };
  let settle!: (ok: boolean) => void;
  const finished = new Promise<boolean>(resolve => {settle = resolve;});
  const finish = (ok: boolean) => {
    if (done) return;
    done = true; clearTimeout(timeout); clearTimeout(hardStop); signal(true); settle(ok && !stopping);
  };
  let hardStop: ReturnType<typeof setTimeout> | undefined;
  const stop = async () => {
    if (!done && !stopping) { stopping = true; signal(false); hardStop = setTimeout(() => { signal(true); finish(false); }, 1000); }
    await finished;
  };
  const timeout = setTimeout(() => {void stop();}, 10 * 60_000);
  let delivered=false;const emit=(url:string)=>{if(!delivered){delivered=true;try{onLoginUrl?.(url);}catch{/* Never log a login URL or retry an uncertain callback. */}}};
  const stdout=onLoginUrl?new AccountLoginUrlCapture(agent,emit):null,stderr=onLoginUrl?new AccountLoginUrlCapture(agent,emit):null;
  const consume=(capture:AccountLoginUrlCapture|null)=>(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>65_536){void stop();return;}capture?.push(chunk);};
  child.stdout?.on('data',consume(stdout));child.stderr?.on('data',consume(stderr));
  child.stdout?.on('end',()=>stdout?.finish());child.stderr?.on('end',()=>stderr?.finish());
  child.on('error', () => finish(false)); child.on('exit', code => finish(code === 0));
  return {finished, stop};
}
/** How long one account list waits for the automatic first checks before answering with what it has. */
export const AUTO_CHECK_WAIT_MS = 4000;
/** An account is checked on its own at most once in this window, whatever the answer was. */
export const AUTO_CHECK_INTERVAL_MS = 10 * 60_000;
/** A definite answer older than this is checked again when an account screen opens. */
export const AUTO_CHECK_STALE_MS = 30 * 60_000;
/**
 * Choosing an added account (Workroom, project, this Mac's default) needs its login confirmed now. A signed-out answer asks
 * for the official login; an unknown one (an Antigravity keychain that could not be opened, a probe with no clear answer)
 * may be an account that is signed in, so it says the check failed instead of telling a signed-in person to log in again.
 */
export function cliAccountRequireSignedIn(state: 'signed-in' | 'signed-out' | 'unknown'): void {
  if (state === 'signed-in') return;
  throw new Error(state === 'unknown'
    ? '이 계정의 로그인 상태를 확인하지 못했습니다. 「상태 확인」을 눌러 확인한 뒤 다시 고르세요.'
    : '이 계정의 공식 로그인을 먼저 완료하세요.');
}

export class CliAccountManager {
  readonly store: CliAccountStore;
  #status = new Map<string, Pick<CliAccountSummary,'authState'|'checkedAt'|'loginState'>>();
  #login: {id: string; run: CliAccountLogin; completion: Promise<void>} | null = null;
  #closed = false;
  /** When this process last probed each account on its own (statuses live in memory, so a restart starts at unknown). */
  #autoChecked = new Map<string, number>();
  #autoCheck: Promise<void> | null = null;
  #usageReads = new Map<string, Promise<unknown>>();
  #admissions = new WorkroomRequestLedger<{fingerprint: string; result: Promise<CliAccountSummary[]>}>({maxEntries: 512, ttlMs: 24 * 60 * 60_000});
  constructor(private readonly deps: CliAccountManagerDependencies) { this.store = deps.store; }
  list(agent: CliAccountAgent): CliAccountSummary[] {
    return [{id: HOST_CLI_ACCOUNT_ID, agent, label: '현재 CLI 계정', authState: 'unknown', checkedAt: null, loginState: 'idle'},
      ...this.store.profiles(agent).map(p => ({id: p.id, agent, label: p.label, ...(this.#status.get(p.id) ?? {authState: 'unknown' as const, checkedAt: null, loginState: 'idle' as const})}))];
  }
  private identity=new CliAccountIdentity();
  /** The file each profile's CLI keeps its login metadata in (Codex `auth.json`, Claude `.claude.json`). Host-only. */
  #identityFiles(agent:CliAccountAgent):(id:string)=>string{
    const env=this.deps.env??process.env;
    const hostEnv=agent==='codex'?defaultCodexUsageEnvironment(env,dirname(this.store.root)):env;
    const host=cliAccountHostSetupDirectory(agent,hostEnv,this.store.root);
    return id=>{
      const own=id===HOST_CLI_ACCOUNT_ID;
      const dir=own?host:this.store.directory(id);
      return agent==='codex'?join(dir,'auth.json'):join(own&&env.CLAUDE_CONFIG_DIR!==host?(env.HOME||this.#realHome):dir,'.claude.json');
    };
  }
  /**
   * Local management only (never in the terminal/phone DTO): the login each profile holds, masked on this Mac
   * (「nh***@naver.com · Pro」). Codex reads its id_token claims, Claude its `oauthAccount`; Antigravity has no such file.
   */
  identities(agent:CliAccountAgent,items=this.list(agent)):CliAccountIdentities{
    const out:CliAccountIdentities={};
    if(agent==='agy')return out;
    let file:(id:string)=>string;
    try{file=this.#identityFiles(agent);}catch{return out;}
    for(const item of items){
      if(item.loginState==='authenticating')continue;
      try{const masked=this.identity.describe(agent,file(item.id))?.masked;if(masked)out[item.id]=masked;}catch{/* unknown stays unknown */}
    }
    return out;
  }
  /** The first named profile represents its group. Selections, stored labels and running sessions keep their exact IDs. */
  /** Another entry holding the same login as `id` (an added profile first, else this Mac's own login), or null. */
  #sameLoginEntry(id:string):string|null{
    try{
      const agent=this.store.record(id).agent,items=this.list(agent),aliases=this.aliases(agent,items),root=aliases[id]??id;
      const same=items.map(item=>item.id).filter(other=>other!==id&&(aliases[other]??other)===root);
      return same.find(other=>other!==HOST_CLI_ACCOUNT_ID)??same[0]??null;
    }catch{return null;}
  }
  aliases(agent:CliAccountAgent,items=this.list(agent)):Record<string,string>{
    const aliases:Record<string,string>={};
    if(agent==='agy'||items.length<2)return aliases;
    let fileOf:(id:string)=>string;
    try{fileOf=this.#identityFiles(agent);}catch{return aliases;}
    const groups=new Map<string,string>();
    for(const item of [...items.filter(i=>i.id!==HOST_CLI_ACCOUNT_ID),...items.filter(i=>i.id===HOST_CLI_ACCOUNT_ID)]){
      if(item.authState==='signed-out'||item.loginState==='authenticating')continue;
      try{
        const hash=this.identity.read(agent,fileOf(item.id));
        if(!hash)continue;
        const primary=groups.get(hash);
        if(primary)aliases[item.id]=primary;else groups.set(hash,item.id);
      }catch{/* Missing or changed profile cannot establish equality. */}
    }
    return aliases;
  }
  /**
   * Host-only (src/claudeAccountWeeklyUsage.ts): the CLI setup folder a Claude account runs with, and a process-local
   * digest of the login it holds now. Null for an account this Mac does not have. Never sent to a client.
   */
  claudeUsageSource(accountId:string):{configDirectory:string;identity:string|null}|null{
    try{
      const own=accountId===HOST_CLI_ACCOUNT_ID;
      if(!own&&!this.store.profiles('claude').some(profile=>profile.id===accountId))return null;
      const env=this.deps.env??process.env,host=cliAccountHostSetupDirectory('claude',env,this.store.root);
      const dir=own?host:this.store.directory(accountId);
      return {configDirectory:dir,identity:this.identity.read('claude',join(own&&env.CLAUDE_CONFIG_DIR!==host?(env.HOME||this.#realHome):dir,'.claude.json'))};
    }catch{return null;}
  }
  /**
   * Host-only (src/claudeUsageReport.ts): the environment and folder a Claude account's `/usage` report runs with — this
   * Mac's own login as the sidecar sees it, or the account's isolated setup folder without any inherited token, gateway or
   * provider choice. Null for an account this Mac does not have, or one being signed in right now.
   */
  claudeUsageReportEnvironment(accountId:string):{env:Record<string,string|undefined>;cwd:string}|null{
    try{
      if(this.#closed)return null;
      if(accountId===HOST_CLI_ACCOUNT_ID)return {env:{...this.deps.env??process.env},cwd:this.#realHome};
      if(this.#login?.id===accountId||!this.store.profiles('claude').some(profile=>profile.id===accountId))return null;
      const {env}=this.#environment(accountId);
      return {env,cwd:this.store.directory(accountId)};
    }catch{return null;}
  }
  /** The original or isolated Antigravity HOME. Keep the path entirely on the host. */
  agyUsageHome(accountId:string):string|null{
    try{
      if(accountId===HOST_CLI_ACCOUNT_ID)return this.#realHome;
      if(!this.store.profiles('agy').some(profile=>profile.id===accountId))return null;
      return this.store.directory(accountId);
    }catch{return null;}
  }
  selection(target: string, agent: CliAccountAgent): CliAccountSelection {
    const items=this.list(agent),aliases=this.aliases(agent,items);
    // Older phones accept only the existing summary keys and a label of at most 64 characters.
    const display=items.map(item=>aliases[item.id]?{...item,label:accountNameWithAlias(item,items,aliases).slice(0,64).trimEnd()}:item);
    return {agent,items:display,selectedAccountId:this.store.selected(target,agent)};
  }
  /** Local management only (never in the terminal/phone DTO): which added accounts share this Mac's setup. */
  setupStates(agent: CliAccountAgent): Record<string, CliAccountSetupState> {
    return Object.fromEntries(this.store.profiles(agent).map(p => [p.id, p.sharedSetup === true ? 'shared' as const : 'own' as const]));
  }
  /**
   * Local management only (앱 설정 → AI 로그인, 2026-11-13): this Mac's default and each asked project's own choice.
   * Never in the terminal/phone DTO — `selection()` already reports the account a project resolves to.
   */
  defaults(agent: CliAccountAgent, targetIds: string[]): CliAccountDefaults {
    return {mac: this.store.macDefault(agent), projects: Object.fromEntries(targetIds.map(t => [t, this.store.explicit(t, agent)]))};
  }
  /** Host-only roots for existing opted-in transcript observers. Never returned by manage/list. */
  transcriptDirectories(agent: CliAccountAgent): string[] {
    const subdirectory = agent === 'agy' ? join('.gemini','antigravity-cli','brain')
      : agent === 'codex' ? 'sessions' : 'projects';
    try {return this.store.profiles(agent).flatMap(p=>{try{return [join(this.store.directory(p.id),subdirectory)];}catch{return [];}});} catch {return [];}
  }
  get #realHome() { return this.deps.realHome ?? homedir(); }
  #environment(id: string, base = this.deps.env ?? process.env) {
    const record = this.store.record(id), directory = this.store.directory(id);
    const env = record.agent === 'agy' ? agyAccountEnvironment(directory, base, {realHome: this.#realHome, appDataDir: dirname(this.store.root)})
      : cliAccountEnvironment(record.agent, directory, base);
    // Codex's supported file store is scoped to CODEX_HOME. Never copy the host's auth cache or
    // assume a different HOME isolates the OS Keychain. Private 0700 directories/0600 files guard it.
    const args = record.agent === 'codex' ? ['-c','cli_auth_credentials_store="file"','-c',`log_dir=${JSON.stringify(join(directory,'logs'))}`] : [];
    return {record, env, args};
  }
  /** agy only: the account's keychain open and its shells' HOME restored. agy never runs under the account before this succeeds. */
  async #agyReady(id: string) {
    if (!this.deps.agyKeychain) throw new Error('Antigravity 추가 계정은 이 Mac에서 지원하지 않습니다.');
    const directory = this.store.directory(id);
    await this.deps.agyKeychain.prepare(id, directory);
    writeAgyAccountShellFiles(directory, this.#realHome, (this.deps.env ?? process.env).ZDOTDIR);
  }
  /**
   * After a restart every added account reads 「확인 필요」 until someone presses 상태 확인. Opening an account screen
   * (the management list, 앱 설정's defaults read) probes the accounts whose status is unknown or older than
   * AUTO_CHECK_STALE_MS, one at a time, waiting at most AUTO_CHECK_WAIT_MS (the rest finish in the background for the
   * next read). At most once per account per AUTO_CHECK_INTERVAL_MS, never during a login, and never Antigravity: its
   * keychain unlock is a person's step. A failed or cancelled login is left for the person's own 상태 확인. The probe is
   * the CLI's read-only status command; no login is ever started here.
   */
  #autoCheckDue(id: string, now: number) {
    const status = this.#status.get(id), last = this.#autoChecked.get(id);
    if (last !== undefined && now - last < AUTO_CHECK_INTERVAL_MS) return false;
    if (!status) return true;
    if (status.loginState !== 'idle') return false;
    return status.authState === 'unknown' || !status.checkedAt || now - Date.parse(status.checkedAt) >= AUTO_CHECK_STALE_MS;
  }
  async #checkUnchecked(agent: CliAccountAgent) {
    if (agent === 'agy' || this.#closed || this.#login) return;
    // One check loop runs at a time, for one agent's accounts. A read for another agent that arrives meanwhile (the
    // account screens ask for every agent at once) waits its turn and then queues its own accounts — it used to wait
    // on the other agent's loop and answer with its own still 「확인 필요」.
    const run = (async () => {
      while (this.#autoCheck) await this.#autoCheck;
      if (this.#closed || this.#login) return;
      const now = this.deps.now?.() ?? Date.now();
      const ids = this.store.profiles(agent).map(p => p.id).filter(id => this.#autoCheckDue(id, now));
      if (!ids.length) return;
      for (const id of ids) this.#autoChecked.set(id, now);
      this.#autoCheck = (async () => {
        for (const id of ids) {
          if (this.#closed || this.#login) break;
          const status = this.#status.get(id);
          if (status && status.loginState !== 'idle') continue;
          await this.check(id, true).catch(() => undefined);
        }
      })().finally(() => { this.#autoCheck = null; });
      await this.#autoCheck;
    })();
    // The budget covers the wait for another agent's loop too; what is left finishes in the background.
    run.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run, new Promise<void>(resolve => { timer = setTimeout(resolve, AUTO_CHECK_WAIT_MS); })]);
    if (timer) clearTimeout(timer);
  }
  /**
   * `automatic`: the stale re-check a list read starts on its own. A probe that could not tell (an error, a timeout)
   * then leaves an earlier definite answer as it is — an account the person confirmed as signed in does not turn into
   * 「확인 필요」 because one background probe failed. The person's own 「상태 확인」 always records what it found.
   */
  async check(id: string, automatic = false) {
    if (this.#closed) throw new Error('계정 관리가 종료 중입니다.');
    const {record, env, args} = this.#environment(id), executable = this.deps.executable(record.agent);
    // A locked agy keychain would make macOS ask the person for a password they never chose: no probe without the unlock.
    const ready = record.agent !== 'agy' || await this.#agyReady(id).then(() => true, () => false);
    const state = ready && executable && isAbsolute(executable) ? await (this.deps.probe ?? probe)(record.agent, executable, env, args).catch(() => 'unknown' as const) : 'unknown';
    this.store.directory(id); // Bracket the probe with the same filesystem/account binding.
    // A definite answer settles an earlier failed or cancelled login: the account is now signed in or needs a login.
    // Only an unknown answer keeps 「로그인 미완료」. The login's own completion never checks after a failure.
    const before = this.#status.get(id);
    if (automatic && state === 'unknown' && before && before.authState !== 'unknown') return state;
    const prior = before?.loginState ?? 'idle' as const;
    const status = {authState: state, checkedAt: new Date(this.deps.now?.() ?? Date.now()).toISOString(), loginState: this.#login?.id === id ? 'authenticating' as const : state === 'unknown' ? prior : 'idle' as const};
    this.#status.set(id, status); return state;
  }
  /** Host-only account resolution. A reservation prevents this manager's login/archive/setup during a read. */
  async readCodexUsage<T>(id:string, read:(executable:string, account:{env:Record<string,string|undefined>;args:string[];cwd:string})=>Promise<T>):Promise<T>{
    if(this.#closed)throw Error('계정 관리를 확인하세요.');
    const prior=this.#usageReads.get(id);if(prior)return prior as Promise<T>;
    if(this.#usageReads.size>=2)throw Error('다른 계정의 사용량을 확인 중입니다.');
    const task=Promise.resolve().then(async()=>{
      if(id===HOST_CLI_ACCOUNT_ID){
        const env=defaultCodexUsageEnvironment({...this.deps.env??process.env},dirname(this.store.root)),executable=this.deps.executable('codex');
        const directory=env.CODEX_HOME||join(env.HOME||homedir(),'.codex'),cwd=process.cwd();
        if(!executable||!isAbsolute(executable)||!isAbsolute(directory))throw Error('Codex CLI를 확인하세요.');
        const before=codexUsageFingerprint(directory,cwd,false),result=await read(executable,{env,args:[],cwd});
        const verified=!!result&&typeof result==='object'&&'identityVerified' in result&&result.identityVerified===true;
        // This Mac's CLI can prefer Keychain even when an auth.json exists; a file alone does not prove its identity.
        if(this.#closed||codexUsageFingerprint(directory,cwd,false).value!==before.value||!verified)throw Error('계정 인증 또는 설정을 확인하지 못했습니다.');
        return result;
      }
      if(this.#closed||this.#login?.id===id||this.store.record(id).agent!=='codex')throw Error('Codex 계정 상태를 확인하세요.');
      const {env,args}=this.#environment(id), executable=this.deps.executable('codex');
      if(!executable||!isAbsolute(executable)||await this.check(id)!=='signed-in'||this.#closed||this.#login?.id===id)throw Error('Codex 로그인을 확인하세요.');
      const directory=this.store.directory(id);
      // Only hashes of these local files are kept in memory. Neither file contents nor hashes leave the host.
      // Also observe user/project and managed config: changing one during a read invalidates its answer.
      const fingerprint=()=>{
        this.store.directory(id);
        return codexUsageFingerprint(directory,directory).value;
      };
      const before=fingerprint(), result=await read(executable,{env,args,cwd:directory});
      if(this.#closed||this.#login?.id===id||fingerprint()!==before)throw Error('계정 인증 또는 설정이 변경됐습니다.');
      return result;
    });
    this.#usageReads.set(id,task);
    try{return await task;}finally{if(this.#usageReads.get(id)===task)this.#usageReads.delete(id);}
  }
  async launch(target: string, agent: CliAccountAgent, requestedId: string | undefined, base: Record<string,string|undefined>, shareClaudeMcp = true): Promise<CliAccountLaunch> {
    return this.#launch(target,agent,requestedId,base,true,shareClaudeMcp);
  }
  /** Existing Terminal selection does not probe the provider before the real command starts. */
  async launchFromShell(target: string|null, agent: CliAccountAgent, base: Record<string,string|undefined>, shareClaudeMcp: boolean): Promise<CliAccountLaunch> {
    return this.#launch(target,agent,undefined,base,false,shareClaudeMcp);
  }
  async #launch(target:string|null,agent:CliAccountAgent,requestedId:string|undefined,base:Record<string,string|undefined>,checkLogin:boolean,shareClaudeMcp:boolean):Promise<CliAccountLaunch>{
    const id = requestedId ?? this.store.selected(target, agent);
    if (id === HOST_CLI_ACCOUNT_ID) return {accountId: id, label: '현재 CLI 계정', env: {...base,[AI_CLI_ACCOUNT_PINNED]:'1'}, args: []};
    const {record, env, args} = this.#environment(id, base);
    if (record.agent !== agent) throw new Error('선택한 CLI와 계정이 일치하지 않습니다.');
    if (this.#login?.id === id) throw new Error('이 계정의 로그인을 먼저 완료하세요.');
    if (agent === 'agy') await this.#agyReady(id); // its own message when the keychain cannot be opened
    if (checkLogin && await this.check(id) !== 'signed-in') throw new Error('선택한 계정의 로그인을 확인하지 못했습니다. Mac의 계정 관리에서 로그인 상태를 확인하세요.');
    // 「이 Mac 설정 함께 쓰기」: an item this Mac gained since is linked now; Claude's MCP servers are read fresh each launch.
    const host = record.sharedSetup === true ? this.store.hostSetup(agent) : null;
    let shared: string[] = [];
    if (host) {
      const directory = this.store.directory(id);
      ensureCliSharedSetup(agent, cliAccountSetupDirectory(agent, directory), host);
      const mcp = agent === 'claude' && shareClaudeMcp ? writeClaudeSharedMcpConfig(directory, this.deps.env ?? process.env, host) : null;
      // Before the CLI's own flags: `--mcp-config` takes several values and stops at the next flag.
      if (mcp) shared = ['--mcp-config', mcp];
    }
    // agy: the folders this Mac's own login trusts, for this session only (src/cliAccountAgy.ts).
    const trust = agent === 'agy' ? agySharedTrustArgs(this.store.directory(id), agySettingsPath({...base, HOME: this.#realHome})) : [];
    this.validateLaunch(id);
    return {accountId: id, label: record.label, env:{...env,[AI_CLI_ACCOUNT_PINNED]:'1'}, args: [...shared, ...args, ...trust]};
  }
  /** Called synchronously immediately before PTY spawn, closing the login/archive versus launch race. */
  validateLaunch(id: string) {
    if (this.#closed || this.#login?.id === id) throw new Error('이 계정의 로그인을 먼저 완료하세요.');
    if (id !== HOST_CLI_ACCOUNT_ID) this.store.directory(id);
  }
  /** Read the original provider-home binding without logging in, linking settings or writing config. */
  reconnectEnvironment(agent: 'codex' | 'claude', id: string, base: Record<string,string|undefined>) {
    this.validateLaunch(id);
    if (id === HOST_CLI_ACCOUNT_ID) return {accountId: id, label: '현재 CLI 계정', env: base};
    const {record, env} = this.#environment(id, base);
    if (record.agent !== agent) throw Error('원래 워크룸과 CLI 계정이 일치하지 않습니다.');
    return {accountId: id, label: record.label, env};
  }
  async select(target: string, agent: CliAccountAgent, id: string, requestId: string, owner = 'local', authorized = () => true) {
    if (id !== HOST_CLI_ACCOUNT_ID) {
      const p = this.store.record(id);
      if (p.agent !== agent) throw new Error('선택한 CLI와 계정이 일치하지 않습니다.');
      cliAccountRequireSignedIn(await this.check(id));
    }
    if (!authorized()) throw new Error('계정 선택 권한이 해제되었습니다.');
    await this.store.select(target, agent, id, requestId, owner, authorized);
    await this.deps.selectionChanged?.();
    return this.selection(target, agent);
  }
  async manage(value: unknown): Promise<CliAccountSummary[]> {return this.#admit(value);}
  /** The callback is host-only; the OAuth URL is never returned to an AI or logged. */
  async manageVaultLogin(agent:CliAccountAgent,accountId:string,requestId:string,onLoginUrl:(url:string)=>void,onResult?:(success:boolean)=>void):Promise<CliAccountSummary[]>{
    if(process.platform!=='darwin')throw new Error('이 Mac에서만 내장 브라우저 로그인을 시작할 수 있습니다.');
    if(accountId===HOST_CLI_ACCOUNT_ID)return this.#admitHostLogin(agent,requestId,onLoginUrl,onResult);
    if(this.store.record(accountId).agent!==agent)throw new Error('선택한 CLI와 계정이 일치하지 않습니다.');
    return this.#admit({operation:'login',accountId,requestId},onLoginUrl,onResult);
  }
  async #admitHostLogin(agent:CliAccountAgent,requestId:string,onLoginUrl:(url:string)=>void,onResult?:(success:boolean)=>void):Promise<CliAccountSummary[]>{
    if(!/^[A-Za-z0-9_-]{8,160}$/.test(requestId)||agent==='agy')throw new Error('이 계정은 사람이 직접 로그인해야 합니다.');
    const fingerprint=JSON.stringify({operation:'vault-host-login',agent,requestId}),old=this.#admissions.get(requestId);
    if(old){if(old.fingerprint!==fingerprint)throw new Error('같은 요청 ID에 다른 계정 동작을 보낼 수 없습니다.');return old.result;}
    if(this.#admissions.size>=512||this.#closed||this.#login||this.deps.inUse?.(HOST_CLI_ACCOUNT_ID))throw new Error('이 계정으로 실행 중인 작업을 종료한 뒤 다시 로그인하세요.');
    const result=(async()=>{
      const executable=this.deps.executable(agent);if(!executable||!isAbsolute(executable))throw new Error('이 CLI가 설치되어 있지 않습니다.');
      const base=this.deps.env??process.env,key=agent==='codex'?'CODEX_HOME':'CLAUDE_CONFIG_DIR',directory=base[key]||join(this.#realHome,agent==='codex'?'.codex':'.claude');
      if(!isAbsolute(directory)||!lstatSync(directory).isDirectory())throw new Error('이 Mac의 계정 폴더를 확인하세요.');
      const env={...cliAccountEnvironment(agent,directory,base),BROWSER:'/usr/bin/true',NO_BROWSER:'1'};
      const run=this.deps.login?this.deps.login(agent,executable,env,[]):startCliAccountLogin(agent,executable,env,[],onLoginUrl);
      const entry={id:HOST_CLI_ACCOUNT_ID,run,completion:Promise.resolve()};this.#login=entry;
      entry.completion=run.finished.then(async ok=>{if(this.#login!==entry)return;this.#login=null;
        let confirmed=false;if(ok&&!this.#closed)confirmed=await (this.deps.probe??probe)(agent,executable,env,[]).then(s=>s==='signed-in',()=>false);
        try{onResult?.(confirmed);}catch{/* Never repeat an uncertain login. */}
      },()=>{if(this.#login===entry){this.#login=null;try{onResult?.(false);}catch{/* no replay */}}});
      return this.list(agent);
    })();this.#admissions.set(requestId,{fingerprint,result});return result;
  }
  async #admit(value:unknown,onLoginUrl?:(url:string)=>void,onResult?:(success:boolean)=>void):Promise<CliAccountSummary[]> {
    if (this.#closed) throw new Error('계정 관리가 종료 중입니다.');
    const r = normalizeCliAccountAdminRequest(value);
    if (r.operation === 'list' || r.operation === 'defaults') await this.#checkUnchecked(r.agent);
    if (r.operation === 'list' || r.operation === 'defaults') return this.list(r.agent);
    const fingerprint = JSON.stringify(r), old = this.#admissions.get(r.requestId);
    if (old) { if (old.fingerprint !== fingerprint) throw new Error('같은 요청 ID에 다른 계정 동작을 보낼 수 없습니다.'); return old.result; }
    if (this.#admissions.size >= 512) throw new Error('계정 요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.');
    const result = this.#manage(r,onLoginUrl,onResult);
    this.#admissions.set(r.requestId, {fingerprint, result}); return result;
  }
  async #manage(r: Exclude<CliAccountAdminRequest,{operation:'list'|'defaults'}>,onLoginUrl?:(url:string)=>void,onResult?:(success:boolean)=>void): Promise<CliAccountSummary[]> {
    if (r.operation === 'mac-default' || r.operation === 'project') {
      // The same rule as a Workroom choice: an added account is chosen only once its own official login is confirmed.
      if (r.accountId !== null && r.accountId !== HOST_CLI_ACCOUNT_ID) {
        if (this.store.record(r.accountId).agent !== r.agent) throw new Error('선택한 CLI와 계정이 일치하지 않습니다.');
        cliAccountRequireSignedIn(await this.check(r.accountId));
      }
      if (r.operation === 'mac-default') await this.store.setMacDefault(r.agent, r.accountId, r.requestId);
      else await this.store.setProject(r.targetId, r.agent, r.accountId, r.requestId);
      await this.deps.selectionChanged?.();
      return this.list(r.agent);
    }
    if (r.operation === 'create') {
      if (r.agent === 'agy' && !this.deps.agyKeychain) throw new Error('Antigravity 추가 계정은 macOS에서만 지원합니다.');
      // A new account shares this Mac's setup from the start; its login is still its own.
      const host = this.store.hostSetup(r.agent);
      const created = await this.store.create(r.agent, r.label, r.requestId, !!host);
      if (host && created.sharedSetup) try { ensureCliSharedSetup(r.agent, cliAccountSetupDirectory(r.agent, this.store.directory(created.id)), host); } catch { /* the next launch links what is missing */ }
      return this.list(r.agent);
    }
    const record = this.store.record(r.accountId);
    if (r.operation === 'check') await this.check(r.accountId);
    if (r.operation === 'setup') {
      const host = this.store.hostSetup(record.agent);
      if (!host) throw new Error('이 Mac의 CLI 설정 폴더를 확인하지 못했습니다.');
      await this.store.setSharedSetup(r.accountId, r.shared, r.requestId, () => this.#login?.id === r.accountId || this.#usageReads.has(r.accountId) || !!this.deps.inUse?.(r.accountId), next => {
        const directory = cliAccountSetupDirectory(next.agent, this.store.directory(r.accountId));
        if (next.sharedSetup) adoptCliSharedSetup(next.agent, directory, host); else releaseCliSharedSetup(next.agent, directory, host);
      });
    }
    if (r.operation === 'rename' || r.operation === 'archive') await this.store.edit(r.accountId, r.operation === 'rename' ? r.label : null, r.requestId,
      () => this.#login?.id === r.accountId || this.#usageReads.has(r.accountId) || !!this.deps.inUse?.(r.accountId),
      r.operation === 'archive' ? this.#sameLoginEntry(r.accountId) : null);
    if (r.operation === 'archive') await this.deps.selectionChanged?.();
    if (r.operation === 'cancel-login' && this.#login?.id === r.accountId) { const login = this.#login; await login.run.stop(); await login.completion; }
    if (r.operation === 'login') {
      if (this.#login) throw this.#loginInProgress();
      if(this.#usageReads.has(r.accountId))throw Error('이 계정의 사용량 확인이 끝난 뒤 다시 로그인하세요.');
      if (this.deps.inUse?.(r.accountId)) throw new Error('이 계정으로 실행 중인 작업을 종료한 뒤 다시 로그인하세요.');
      const {env, args} = this.#environment(r.accountId), executable = this.deps.executable(record.agent);
      if (!executable || !isAbsolute(executable)) throw new Error('이 CLI가 설치되어 있지 않습니다.');
      // Native CLI credential writes use their own protected-file implementation.
      const path = this.store.directory(r.accountId);
      if (record.agent === 'codex') {
        const logs = join(path,'logs');
        try {mkdirSync(logs,{mode:0o700});} catch (e:any) {if(e.code!=='EEXIST')throw e;}
        const s = lstatSync(logs);
        if (!s.isDirectory() || s.isSymbolicLink() || process.platform !== 'win32' && s.mode & 0o077) throw new Error('계정 로그인 출력 폴더를 확인하세요.');
      }
      let run: CliAccountLogin;
      if (this.deps.login) run = this.deps.login(record.agent, executable, env, args);
      else if (record.agent === 'agy') {
        const open = this.deps.openTerminal;
        if (!open) throw new Error('이 Mac에서 로그인 터미널을 열 수 없습니다.');
        await this.#agyReady(r.accountId);
        // The unlock awaited: another login or a shutdown may have started meanwhile.
        if (this.#closed) throw new Error('계정 관리가 종료 중입니다.');
        if (this.#login) throw this.#loginInProgress();
        if (this.deps.inUse?.(r.accountId)) throw new Error('이 계정으로 실행 중인 작업을 종료한 뒤 다시 로그인하세요.');
        const id = r.accountId, appData = dirname(this.store.root);
        run = watchCliAccountLogin(() => open(agyLoginShellCommand(path, executable, appData), path, `Antigravity 로그인 · ${record.label}`),
          async () => !this.#closed && await this.check(id) === 'signed-in', this.deps.agyLoginPollMs);
      } else run = startCliAccountLogin(record.agent, executable,onLoginUrl?{...env,BROWSER:'/usr/bin/true',NO_BROWSER:'1'}:env,args,onLoginUrl);
      this.#status.set(r.accountId,{authState:'unknown',checkedAt:null,loginState:'authenticating'});
      const entry = {id: r.accountId, run, completion: Promise.resolve()}; this.#login = entry;
      entry.completion = run.finished.then(async ok => {
        // A cancel/failed login never reports success just because older credentials still exist.
        if (this.#login !== entry) return;
        this.#login = null;
        try {
          this.store.directory(r.accountId);
          this.#status.set(r.accountId,{authState:'unknown',checkedAt:null,loginState:ok?'idle':'failed'});
          if (ok && !this.#closed) await this.check(r.accountId);
          try{onResult?.(ok&&this.#status.get(r.accountId)?.authState==='signed-in');}catch{/* Completion must not restart a login. */}
        } catch { this.#status.set(r.accountId,{authState:'unknown',checkedAt:null,loginState:'failed'});try{onResult?.(false);}catch{/* no replay */} }
      }, () => { if (this.#login === entry) {this.#login=null; this.#status.set(r.accountId,{authState:'unknown',checkedAt:null,loginState:'failed'});try{onResult?.(false);}catch{/* no replay */}} });
    }
    return this.list(record.agent);
  }
  /** One sign-in runs at a time. Name the account still signing in, so the person knows which card to finish or cancel. */
  #loginInProgress(): Error {
    let name = '';
    try { const id = this.#login?.id; if (id) { const p = this.store.record(id); name = `${({codex:'Codex',claude:'Claude Code',agy:'Antigravity'} as const)[p.agent]} 「${p.label}」`; } } catch { /* removed meanwhile */ }
    return new Error(name ? `${name}의 공식 로그인이 진행 중입니다. 그 계정에서 로그인을 마치거나 「로그인 취소」를 누른 뒤 다시 시도하세요.` : '진행 중인 공식 로그인을 완료하거나 취소하세요.');
  }
  async shutdown() {this.#closed = true; const login = this.#login; if (login) {await login.run.stop(); await login.completion;} }
}
