import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import {cliAccountId} from './src/cliAccountProtocol';

/** Closed local request shape; environment, credentials and paths are never accepted from a client. */
export function normalizeCodexAccountUsageRequest(value:unknown):{operation:'codex-account';accountId:string}{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Codex 계정 요청을 확인하세요.');
  const request=value as Record<string,unknown>;
  if(request.operation!=='codex-account'||Object.keys(request).length!==2||!cliAccountId(request.accountId))throw Error('Codex 계정 요청을 확인하세요.');
  return {operation:'codex-account',accountId:request.accountId as string};
}

export interface CodexRateLimitWindow {
  used_percent?: number;
  window_minutes?: number | null;
  resets_at?: number | null;
}

export interface CodexRateLimits {
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  credits?: { has_credits?: boolean; unlimited?: boolean; balance?: string | null } | null;
  plan_type?: string | null;
  limit_id?: string | null;
  limit_name?: string | null;
}

export interface CodexLiveRateLimits {
  rateLimits: CodexRateLimits;
  checkedAt: string;
  /** Internal observation only. A user ID is never returned. */
  identityVerified?: boolean;
}

/** A recognized managed account home selects the host's default CLI login for
 * this child. Its provider settings must not redirect that login's credentials.
 * A non-managed home and its explicitly configured environment are preserved. */
export function defaultCodexUsageEnvironment(source: NodeJS.ProcessEnv, appDataDir?: string): NodeJS.ProcessEnv {
  const env = { ...source };
  const configured = source.CODEX_HOME;
  if (!configured || !isAbsolute(configured)) return env;
  const accountHome = resolve(configured);
  const home = source.HOME || source.USERPROFILE || homedir();
  const orcaRoot = process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'orca', 'codex-accounts')
    : process.platform === 'win32' && source.APPDATA
      ? join(source.APPDATA, 'orca', 'codex-accounts')
      : join(source.XDG_CONFIG_HOME || join(home, '.config'), 'orca', 'codex-accounts');
  const orcaParts = relative(orcaRoot, accountHome).split(sep);
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const managedOrca = orcaParts.length === 2 && new RegExp(`^${uuid}$`, 'i').test(orcaParts[0] ?? '') && orcaParts[1] === 'home';
  const appParts = appDataDir && isAbsolute(appDataDir)
    ? relative(join(appDataDir, 'cli-accounts-v1'), accountHome).split(sep) : [];
  const managedApp = appParts.length === 1 && new RegExp(`^acct_${uuid}$`, 'i').test(appParts[0] ?? '');
  if (managedOrca || managedApp) {
    for (const key of Object.keys(env)) {
      if (/^(?:OPENAI_|CODEX_)/i.test(key)) delete env[key];
    }
  }
  return env;
}

const asRecord = (value: unknown): Record<string, any> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null;

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function normalizeWindow(value: unknown): CodexRateLimitWindow | null {
  const window = asRecord(value);
  if (!window) return null;
  const usedPercent = asNumber(window.usedPercent ?? window.used_percent);
  if (usedPercent === undefined) return null;
  return {
    used_percent: usedPercent,
    window_minutes: asNumber(window.windowDurationMins ?? window.window_minutes) ?? null,
    resets_at: asNumber(window.resetsAt ?? window.resets_at) ?? null,
  };
}

/** Maps the app-server camelCase payload and historical JSONL snake_case
 * payload into the single browser-facing shape. */
export function normalizeCodexRateLimits(payload: unknown): CodexRateLimits | null {
  const root = asRecord(payload);
  if (!root) return null;
  const buckets = asRecord(root.rateLimitsByLimitId ?? root.rate_limits_by_limit_id);
  const bucket = asRecord(buckets?.codex) ?? asRecord(root.rateLimits ?? root.rate_limits) ?? root;
  const primary = normalizeWindow(bucket.primary);
  const secondary = normalizeWindow(bucket.secondary);
  const rawCredits = asRecord(bucket.credits);
  const credits = rawCredits ? {
    has_credits: rawCredits.hasCredits ?? rawCredits.has_credits,
    unlimited: rawCredits.unlimited,
    balance: typeof rawCredits.balance === 'string' ? rawCredits.balance : null,
  } : null;
  if (!primary && !secondary && !bucket.planType && !bucket.plan_type && !credits) return null;
  return {
    primary,
    secondary,
    credits,
    plan_type: typeof (bucket.planType ?? bucket.plan_type) === 'string'
      ? bucket.planType ?? bucket.plan_type
      : null,
    limit_id: typeof (bucket.limitId ?? bucket.limit_id) === 'string'
      ? bucket.limitId ?? bucket.limit_id
      : null,
    limit_name: typeof (bucket.limitName ?? bucket.limit_name) === 'string'
      ? bucket.limitName ?? bucket.limit_name
      : null,
  };
}

/**
 * Calls Codex's read-only app-server account endpoint.  This does not create
 * a Codex thread or submit a prompt, unlike `codex exec`.
 */
export async function readCodexLiveRateLimits(
  codexPath: string,
  timeoutMs = 15_000,
  appDataDir?: string,
): Promise<CodexLiveRateLimits> {
  return readCodexRateLimitsChild(codexPath, defaultCodexUsageEnvironment(process.env, appDataDir), [], timeoutMs);
}

/** Host-only resolved account. Never populate these arguments from a client request. */
export async function readResolvedCodexRateLimits(codexPath:string, account:{env:NodeJS.ProcessEnv;args:readonly string[];cwd:string}, timeoutMs=7_000):Promise<CodexLiveRateLimits>{
  if(!isAbsolute(codexPath)||!isAbsolute(account.cwd))throw Error('Codex 실행 파일을 확인하지 못했습니다.');
  return readCodexRateLimitsChild(codexPath,account.env,account.args,timeoutMs,account.cwd,true);
}

function readCodexRateLimitsChild(codexPath:string,env:NodeJS.ProcessEnv,args:readonly string[],timeoutMs:number,cwd?:string,observeIdentity=false):Promise<CodexLiveRateLimits>{
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(codexPath, [...args, 'app-server', '--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env, ...(cwd?{cwd}:{}), ...(observeIdentity?{detached:process.platform!=='win32',windowsHide:true}:{}),
      });
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes=0,stderrBytes=0;
    let accountIdentity:string|null=null, observedLimits:CodexRateLimits|null=null, identityRead=false, accountUpdated=false;
    let attempt=0,baselineIdentity:string|null=null,stage:'init'|'before'|'usage'|'after'='init';
    const identity=(result:any):string|null=>{
      const id=result?.userId;if(typeof id!=='string'||!id||id.length>512)return null;
      const workspace=result?.workspaceRouting?.chatgptAccountId;
      const name=result?.account?.workspaceName;
      return JSON.stringify([id,typeof workspace==='string'&&workspace.length<=512?workspace:null,typeof name==='string'&&name.length<=512?name:null]);
    };
    // Signal only the process group created by this spawn. On Windows taskkill /T is limited to
    // this still-running child; once it exits its PID can no longer safely identify its descendants.
    const stop=():Promise<void>=>{
      if(!child.pid)return Promise.resolve();
      if(!observeIdentity){try{child.kill();}catch{/* already gone */}return Promise.resolve();}
      if(process.platform==='win32'){
        if(child.exitCode!==null||child.signalCode!==null)return Promise.resolve();
        return new Promise(resolve=>execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{timeout:1000,windowsHide:true},error=>{
          if(error)try{child.kill();}catch{/* already gone */}resolve();
        }));
      }
      try{process.kill(-child.pid,'SIGKILL');}catch{try{child.kill();}catch{/* already gone */}}
      return Promise.resolve();
    };
    const finish = (result?: CodexLiveRateLimits, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      void stop().then(()=>{if (error) reject(error);else if(result)resolve(result);});
    };
    const fail = (message: string) => finish(undefined, new Error(message));
    const send = (id: number, method: string, params: unknown) => {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    };
    const notify = (method: string, params?: unknown) => {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })}\n`);
    };
    const rpcErrorDetail = (error: unknown) => {
      const record = asRecord(error);
      const code = record && (typeof record.code === 'number' || typeof record.code === 'string') ? `code ${record.code}` : '';
      const message = record && typeof record.message === 'string' ? record.message : '';
      return [code, message].filter(Boolean).join(': ') || '알 수 없는 앱서버 오류';
    };
    const timeout = setTimeout(() => fail('Codex 실시간 한도 조회 시간이 초과되었습니다.'), timeoutMs);

    child.on('error', error => finish(undefined, error));
    child.stdin?.on('error', () => fail('Codex 앱서버 입력을 확인하지 못했습니다.'));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', chunk => { stderrBytes+=Buffer.byteLength(String(chunk));if(stderrBytes>1_048_576){fail('Codex 응답이 너무 큽니다.');return;}stderr += String(chunk); });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdoutBytes+=Buffer.byteLength(String(chunk));if(stdoutBytes>1_048_576){fail('Codex 응답이 너무 큽니다.');return;}
      stdout += String(chunk);
      let newline = stdout.indexOf('\n');
      while (newline >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        newline = stdout.indexOf('\n');
        if (!line) continue;
        let message: any;
        try { message = JSON.parse(line); } catch { continue; }
        if(observeIdentity&&identityRead&&message.method==='account/updated')accountUpdated=true;
        if (message.id === 1 && stage==='init') {
          if (message.error) {
            fail(`Codex 앱서버 초기화가 거부되었습니다 (${rpcErrorDetail(message.error)}).`);
            return;
          }
          // Kept separate from the initialize request for compatibility with
          // current and future app-server protocol versions.
          notify('initialized');
          stage=observeIdentity?'before':'usage';
          send(2, observeIdentity?'account/read':'account/rateLimits/read', observeIdentity?{refreshToken:false}:null);
          continue;
        }
        if(observeIdentity&&stage==='before'&&message.id===2+attempt*3){
          if(message.error&&message.error.code!==-32601){fail('Codex 계정 상태를 확인하지 못했습니다.');return;}
          if(!message.error&&(!message.result?.account||message.result.account.type!=='chatgpt')){fail('Codex 로그인 계정을 확인하지 못했습니다.');return;}
          accountIdentity=identity(message.result);identityRead=true;
          if(attempt>0&&accountIdentity!==baselineIdentity){fail('Codex 계정 상태가 변경됐습니다.');return;}
          stage='usage';send(3+attempt*3,'account/rateLimits/read',null);continue;
        }
        if(observeIdentity&&stage==='after'&&message.id===4+attempt*3){
          if(message.error&&message.error.code!==-32601){fail('Codex 계정 상태를 확인하지 못했습니다.');return;}
          if(!message.error&&(!message.result?.account||message.result.account.type!=='chatgpt')){fail('Codex 로그인 계정을 확인하지 못했습니다.');return;}
          const after=identity(message.result);
          if(accountIdentity!==after||!observedLimits){fail('Codex 계정 상태가 변경됐습니다.');return;}
          // An initial routing notification is indistinguishable from a real account update. Discard the
          // reading and establish one fresh bracket on the same child; repeated updates still fail closed.
          if(accountUpdated){
            if(attempt>=1){fail('Codex 계정 상태가 변경됐습니다.');return;}
            baselineIdentity=accountIdentity;accountUpdated=false;observedLimits=null;attempt++;stage='before';
            send(2+attempt*3,'account/read',{refreshToken:false});continue;
          }
          finish({rateLimits:observedLimits,checkedAt:new Date().toISOString(),identityVerified:accountIdentity!==null});continue;
        }
        if (stage!=='usage'||message.id !== (observeIdentity?3+attempt*3:2)) continue;
        if (message.error) {
          fail(`Codex 실시간 한도 조회를 거부했습니다 (${rpcErrorDetail(message.error)}).`);
          return;
        }
        const rateLimits = normalizeCodexRateLimits(message.result);
        if (!rateLimits) {
          fail('Codex 앱서버 응답에 한도 정보가 없습니다.');
          return;
        }
        if(observeIdentity){observedLimits=rateLimits;stage='after';send(4+attempt*3,'account/read',{refreshToken:false});}
        else finish({ rateLimits, checkedAt: new Date().toISOString() });
      }
    });
    // The process can exit before its final JSON-RPC reply is delivered on stdout.
    child.on('close', code => {
      if (!settled) {
        const detail = stderr.trim() || `exit ${code ?? 'unknown'}`;
        fail(`Codex 실시간 한도 조회를 시작하지 못했습니다 (${detail.slice(0, 180)}).`);
      }
    });

    send(1, 'initialize', {
      clientInfo: { name: 'AgentsToZ_byCS', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
  });
}
