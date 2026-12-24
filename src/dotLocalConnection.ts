import {createHash, randomUUID} from 'node:crypto';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {lstatSync} from 'node:fs';
import {pathEntryExists, readPrivateFileStrict, unlinkPrivateFileStrict, writePrivateFileAtomically} from './remoteControlHostVault';

// This is a local shortcut, not an identity assertion about the process invoking the launcher.
// Only the management route changes the revision. CLI processes can record use, never enable it.
const statePath = (dir: string) => join(dir, 'dot-local-connection.json');
const receiptPath = (dir: string, id: string) => join(dir, `dot-local-use-${id}.json`);
const validRevision = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type State = {version: 1; revision: string; profileId: string | null; machine: string};
type Context = {dir: string; profileId: string | null; launcherReady: boolean; platform: NodeJS.Platform};
export type DotLocalStatus = {
  revision: string;
  state: 'off' | 'pending' | 'verified' | 'blocked';
  lastUsedAt: string | null;
  message: string | null;
  setup: string | null;
  machine: string;
};

function readSmall(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 4096) throw Error('Invalid Dot record');
  return JSON.parse(readPrivateFileStrict(path) ?? '');
}

function readState(dir: string): State {
  const path = statePath(dir);
  if (!pathEntryExists(path)) return {version: 1, revision: 'initial', profileId: null, machine: ''};
  const value = readSmall(path);
  if (value?.version !== 1 || typeof value.revision !== 'string' || !validRevision.test(value.revision)
    || (value.profileId !== null && (typeof value.profileId !== 'string' || !value.profileId))
    || typeof value.machine !== 'string') throw Error('Invalid Dot connection');
  return value;
}

function lastUse(dir: string, id: string): string | null {
  try {
    const {at} = readSmall(receiptPath(dir, id));
    return typeof at === 'string' && new Date(at).toISOString() === at ? at : null;
  } catch { return null; }
}

function setupText(machine: string, id: string, windows: boolean) {
  const command = windows
    ? `Set-Location "$env:SystemDrive\\"; & "$env:USERPROFILE\\.agentstoz\\bin\\agentstoz-use-mcp.cmd" dot ${id}`
    : `cd / && "$HOME/.agentstoz/bin/agentstoz-use-mcp" dot ${id}`;
  return [
    `내가 직접 요청할 때만 이 기기(${machine})의 별도 로컬 작업에서 아래 ${windows ? 'PowerShell' : '셸'} 명령으로 아젠투지 상태를 조회해 줘. 지금 한 번 확인해 줘.`,
    command,
    'JSON 응답의 기기, 빌드, 등록 프로젝트 수와 조회 시각만 알려줘. 응답이 없거나 실패하면 그대로 멈춰. 다른 기기, 일반 call 명령, 다른 MCP나 기존 작업을 대신 사용하지 마.',
    '이후 특정 프로젝트를 물으면 위 명령 끝에 공백과 - 를 붙이고 표준 입력으로 UTF-8 {"projectName":"정확한 등록 이름"} JSON만 보내 줘. 사용자 입력을 셸 명령에 끼워 넣지 마. recent는 최근 기록이고 truncated는 부분 조회야.',
  ].join('\n');
}

// Tie even the first connection request to the profile and computer shown in the panel.
function offRevision(ctx: Context, current: State) {
  return createHash('sha256').update(JSON.stringify([current.revision, ctx.profileId, hostname()])).digest('hex');
}

function readiness(ctx: Context) {
  if (!['darwin', 'win32'].includes(ctx.platform)) return 'Mac 또는 Windows에서 연결할 수 있습니다.';
  if (!ctx.profileId) return '아젠투지 운영 프로필을 먼저 연결하세요.';
  if (!ctx.launcherReady) return '이 기기에서 아젠투지 MCP 실행 파일을 찾지 못했습니다. 앱 설치 상태를 확인하세요.';
  return null;
}

function view(ctx: Context, record: State): DotLocalStatus {
  const {revision, profileId} = record;
  const machine = hostname();
  const message = readiness(ctx);
  const base = {revision, machine, message, lastUsedAt: null, setup: null};
  if (!profileId) return {...base, revision: offRevision(ctx, record), state: 'off'};
  if (profileId !== ctx.profileId || record.machine !== machine) {
    return {...base, state: 'blocked', message: '기기 이름이나 운영 프로필이 바뀌었습니다. 연결을 끊고 다시 연결하세요.'};
  }
  if (message) return {...base, state: 'blocked'};
  const lastUsedAt = lastUse(ctx.dir, revision);
  return {...base, state: lastUsedAt ? 'verified' : 'pending', lastUsedAt, setup: setupText(machine, revision, ctx.platform === 'win32')};
}

// Called synchronously by the single local sidecar. A tombstone also invalidates delayed connect requests.
export function manageDotLocal(ctx: Context, input: unknown): DotLocalStatus {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('invalid');
  const {operation, revision} = input as Record<string, unknown>;
  let current: State;
  try { current = readState(ctx.dir); }
  catch {
    if (operation === 'status' && Object.keys(input).length === 1)
      return {state: 'blocked', revision: 'damaged', machine: hostname(), setup: null, lastUsedAt: null, message: '연결 기록을 읽을 수 없습니다. 연결을 끊고 다시 연결하세요.'};
    if (operation !== 'disconnect') throw Error('invalid');
    current = {version: 1, revision: 'damaged', profileId: null, machine: ''};
  }
  if (operation === 'status' && Object.keys(input).length === 1) return view(ctx, current);
  const expected = !current.profileId && current.revision !== 'damaged' ? offRevision(ctx, current) : current.revision;
  if (Object.keys(input).length !== 2 || revision !== expected
    || (operation !== 'connect' && operation !== 'disconnect')) throw Error('invalid');
  const connect = operation === 'connect';
  if (connect && (current.profileId || readiness(ctx))) throw Error('unavailable');
  if (!connect && !current.profileId && revision !== 'damaged') return view(ctx, current);
  const next: State = {version: 1, revision: randomUUID(), profileId: connect ? ctx.profileId : null, machine: hostname()};
  writePrivateFileAtomically(ctx.dir, statePath(ctx.dir), JSON.stringify(next));
  if (current.profileId) {
    try { unlinkPrivateFileStrict(ctx.dir, receiptPath(ctx.dir, current.revision)); } catch { /* no longer authoritative */ }
  }
  return view(ctx, next);
}

export function activeDotProfile(dir: string, revision: string): string | null {
  try {
    const record = readState(dir);
    return record.revision === revision && record.machine === hostname() ? record.profileId : null;
  } catch { return null; }
}

export function recordDotUse(dir: string, revision: string, at: string): boolean {
  if (!activeDotProfile(dir, revision)) return false;
  const path = receiptPath(dir, revision);
  writePrivateFileAtomically(dir, path, JSON.stringify({at}));
  if (activeDotProfile(dir, revision)) return true;
  try { unlinkPrivateFileStrict(dir, path); } catch { /* stale receipt */ }
  return false;
}
