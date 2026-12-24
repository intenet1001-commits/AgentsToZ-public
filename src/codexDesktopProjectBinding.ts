/** Read-only proof of desktop registration, separate from OS URL delivery. */
const record = (value: unknown): Record<string, unknown> | null => value !== null
  && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function normalizeCodexWorkspacePath(value: string | null | undefined): string | null {
  if (!value) return null;
  const path = value.normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '') || '/';
  return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
}

export function sameCodexWorkspacePath(left: string | null | undefined, right: string | null | undefined): boolean {
  const path = normalizeCodexWorkspacePath(left);
  return path !== null && path === normalizeCodexWorkspacePath(right);
}

export type CodexDesktopProject = { projectId: string; hostId: string; folderPath: string; backendProjectId?: string };
export type CodexDesktopRegistration =
  | { state: 'found'; project: CodexDesktopProject }
  | { state: 'none' | 'ambiguous' | 'unavailable' };

export function resolveCodexDesktopRegistration(state: unknown, folderPath: string, hostId = 'local', preferredProjectId?: string): CodexDesktopRegistration {
  const projects = record(record(state)?.['local-projects']);
  if (!projects) return { state: 'unavailable' };
  const matches: CodexDesktopProject[] = [];
  for (const [projectId, value] of Object.entries(projects)) {
    const project = record(value);
    // Legacy local-project records omit hostId; an explicit remote host is never local.
    const projectHost = project?.hostId === undefined ? 'local' : project.hostId;
    if (projectHost !== hostId || !Array.isArray(project?.rootPaths)
      || (project.id !== undefined && project.id !== projectId)) continue;
    if (project.rootPaths.some(path => typeof path === 'string' && sameCodexWorkspacePath(path, folderPath))) {
      matches.push({ projectId, hostId, folderPath });
    }
  }
  if (matches.length > 1) {
    // macOS can retain NFC/NFD aliases for the same plain local folder. Use an
    // explicit assignment/selection only for that verified encoding difference;
    // identical duplicate roots, different labels, backing or extra roots remain ambiguous.
    const entries = matches.map(p => record(projects[p.projectId])!);
    const allowed = new Set(['id', 'name', 'rootPaths', 'createdAt', 'updatedAt', 'hostId']);
    const names = entries.map(p => typeof p.name === 'string' ? p.name.normalize('NFC') : null);
    const rawPaths = entries.map(p => (p.rootPaths as string[])[0]);
    const encodingAliases = names[0] !== null && names.every(name => name === names[0])
      && entries.every(p => (p.rootPaths as unknown[]).length === 1 && Object.keys(p).every(key => allowed.has(key)))
      && new Set(rawPaths).size > 1 && rawPaths.every(path => typeof path === 'string' && path.normalize('NFC') === folderPath.normalize('NFC'));
    if (encodingAliases) {
      const selected = record(record(state)?.['selected-project']);
      const selectedId = selected?.type === 'local' && (selected.hostId === undefined ? 'local' : selected.hostId) === hostId
        ? selected.projectId : null;
      const chosen = matches.find(p => p.projectId === preferredProjectId)
        ?? matches.find(p => p.projectId === selectedId);
      if (chosen) return { state: 'found', project: chosen };
    }
  }
  return matches.length === 1 ? { state: 'found', project: matches[0]! }
    : { state: matches.length ? 'ambiguous' : 'none' };
}

export function isCodexDesktopProjectSelected(state: unknown, project: CodexDesktopProject): boolean {
  const selected = record(record(state)?.['selected-project']);
  const registration = resolveCodexDesktopRegistration(state, project.folderPath, project.hostId);
  return registration.state === 'found' && registration.project.projectId === project.projectId
    && selected?.type === 'local' && selected.projectId === project.projectId
    && (selected.hostId === undefined ? 'local' : selected.hostId) === project.hostId;
}

/** Both sidebar membership and applied runtime cwd must agree with a unique registration. */
export function verifyCodexDesktopThreadBinding(input: {
  state: unknown; folderPath: string; threadId: string; executionCwd?: string | null; hostId?: string;
}): boolean {
  const hostId = input.hostId ?? 'local';
  const root = record(input.state);
  const assignment = record(record(root?.['thread-project-assignments'])?.[input.threadId]);
  const registration = resolveCodexDesktopRegistration(input.state, input.folderPath, hostId,
    typeof assignment?.projectId === 'string' ? assignment.projectId : undefined);
  if (registration.state !== 'found') return false;
  if (assignment?.projectKind !== 'local' || assignment.projectId !== registration.project.projectId
    || (assignment.hostId === undefined ? 'local' : assignment.hostId) !== hostId
    || assignment.pendingCoreUpdate === true) return false;
  for (const path of [assignment.cwd, assignment.path]) {
    if (path !== undefined && (typeof path !== 'string' || !sameCodexWorkspacePath(path, input.folderPath))) return false;
  }
  const workspace = record(record(root?.['electron-persisted-atom-state'])?.[`thread-workspace-state-v1:${input.threadId}`]);
  if (record(workspace?.pending)) return false;
  const workspaceProject = record(workspace?.project);
  if (workspaceProject && (workspaceProject.projectKind !== 'local'
    || workspaceProject.projectId !== registration.project.projectId
    || (workspaceProject.hostId === undefined ? 'local' : workspaceProject.hostId) !== hostId)) return false;
  const applied = record(workspace?.applied);
  if (applied && (typeof applied.cwd !== 'string' || !sameCodexWorkspacePath(applied.cwd, input.folderPath)
    || (applied.hostId === undefined ? 'local' : applied.hostId) !== hostId)) return false;
  // If the runtime record exists, also reject a conflicting latest rollout cwd.
  if (input.executionCwd && !sameCodexWorkspacePath(input.executionCwd, input.folderPath)) return false;
  return !!applied || !!input.executionCwd;
}

export class CodexDesktopRegistrationError extends Error {
  constructor(readonly code: string, message: string, readonly details?: {
    backendRegistered: true; backendProjectId: string; desktopProjectVisible: false;
  }) { super(message); }
}

export const CODEX_WINDOWS_REGISTRATION_GUIDANCE =
  'Windows에서는 Codex 앱의 프로젝트 추가에서 이 프로젝트의 기존 폴더를 선택한 뒤 연결 상태를 다시 확인하세요.';

/**
 * Shared desktop/MCP wording must not turn a selected unsent draft into a bound chat — nor a reopened existing
 * conversation into a 「new」 one: `reopened` (the default 「열기」 continues the latest project thread) says so.
 */
export function codexDesktopLaunchNotice(result: { projectApplied?: unknown; projectNote?: unknown; mode?: unknown }): {
  message: string; severity: 'success' | 'warning';
} {
  if (result.projectApplied !== true) {
    return { message: typeof result.projectNote === 'string' ? result.projectNote
      : 'Codex 앱 열기를 요청했지만 채팅의 프로젝트 소속과 작업 폴더는 확인되지 않았습니다', severity: 'warning' };
  }
  return {
    severity: 'success',
    message: result.mode === 'reopened' ? '새 대화가 아니라 이 프로젝트의 기존 Codex 대화를 이어서 열도록 Mac 앱에 요청했습니다'
      : result.mode === 'prepared' ? '이 프로젝트의 첫 Codex 대화를 새로 준비해 Mac 앱에 열도록 요청했습니다'
        : result.mode === 'new' ? '새 Codex 대화를 Mac 앱에 열도록 요청했습니다'
          : '확인된 Codex 프로젝트 대화를 Mac 앱에 여는 요청을 보냈습니다',
  };
}

/** The notice as one sentence for a status line: a server `projectNote` may already end with its own period. */
export function codexDesktopLaunchSentence(result: { projectApplied?: unknown; projectNote?: unknown; mode?: unknown }): string {
  const message = codexDesktopLaunchNotice(result).message.trim();
  return /[.!?。]$/.test(message) ? message : `${message}.`;
}

/** The MCP/OPS one-line summary of what an app-surface Codex open actually did. */
export function codexOpenModeSummary(mode: unknown, projectName: string): string | null {
  return mode === 'reopened' ? `Codex 앱에서 ${projectName}의 기존 대화를 이어서 열도록 요청했습니다(새 대화가 아닙니다).`
    : mode === 'prepared' ? `Codex 앱에서 ${projectName}의 첫 대화를 새로 준비해 열도록 요청했습니다.`
      : mode === 'new' ? `Codex 앱에서 ${projectName} 새 대화를 열도록 요청했습니다.`
        : null;
}

/** Opening an existing directory must never initialize Git or install a missing app. */
export function codexDesktopFolderOpenCommand(folderPath: string, platform: string): string[] {
  if (platform !== 'darwin') throw new CodexDesktopRegistrationError('CODEX_PROJECT_REGISTRATION_UNSUPPORTED',
    '이 운영체제에서는 Codex 프로젝트 자동 등록을 확인할 수 없습니다. Codex 앱에 기존 폴더를 추가한 뒤 다시 시도하세요.');
  return ['/usr/bin/open', '-b', 'com.openai.codex', folderPath];
}

/**
 * Codex Desktop that finished its app-server project migration keeps its
 * sidebar catalog in the app-server (`project/list`) and no longer writes new
 * folders into `local-projects`. Waiting for `local-projects` then always ends
 * in CODEX_DESKTOP_PROJECT_CATALOG_PENDING (live 2026-12-01).
 */
export function codexDesktopUsesAppServerProjects(state: unknown): boolean {
  const root = record(state);
  if (!root) return false;
  for (const [key, value] of Object.entries(root)) {
    if (key !== 'app-server-projects-migration-by-host'
      && !key.startsWith('electron-owner-value:app-server-projects-migration-by-host:')) continue;
    for (const [host, migration] of Object.entries(record(value) ?? {})) {
      if (host.startsWith('local:') && record(migration)?.projectsMigrated === true) return true;
    }
  }
  return false;
}

const AMBIGUOUS_MESSAGE = 'Codex에 이 폴더를 가리키는 프로젝트가 둘 이상 있어 어느 것인지 고르지 않았습니다. Codex 앱 사이드바에서 같은 폴더의 중복 프로젝트를 하나만 남긴 뒤 다시 시도하세요.';
const inventoryKind = (error: unknown): unknown => error && typeof error === 'object' ? (error as { kind?: unknown }).kind : undefined;

type RegisterBackend = (options?: { create: boolean }) => Promise<{ backendRegistered: true; backendProjectId: string }>;

/** Reuse first; wait for a real registration after the supported folder-open request. */
export async function ensureCodexDesktopRegistration(input: {
  read: () => unknown; folderPath: string; openFolder: () => Promise<void>;
  registerBackend?: RegisterBackend;
  requireExistingRegistration?: boolean;
  now: () => number; sleep: (ms: number) => Promise<unknown>; timeoutMs?: number;
}): Promise<CodexDesktopProject> {
  const usesAppServer = input.registerBackend && codexDesktopUsesAppServerProjects(input.read());
  const checked = () => {
    const result = resolveCodexDesktopRegistration(input.read(), input.folderPath);
    if (result.state === 'ambiguous' || (result.state === 'unavailable'
      && (!input.registerBackend || (input.requireExistingRegistration && !usesAppServer)))) {
      throw new CodexDesktopRegistrationError('CODEX_PROJECT_REGISTRATION_UNVERIFIED',
        'Codex의 기존 프로젝트 등록을 정확히 확인하지 못해 새 대화를 만들지 않았습니다. Codex 앱의 프로젝트 목록을 확인하세요.');
    }
    return result;
  };
  const existing = checked();
  if (existing.state === 'found') return existing.project;
  if (input.registerBackend && usesAppServer) {
    return ensureAppServerCatalogRegistration({ ...input, registerBackend: input.registerBackend });
  }
  if (input.requireExistingRegistration) {
    throw new CodexDesktopRegistrationError('CODEX_PROJECT_REGISTRATION_UNSUPPORTED', CODEX_WINDOWS_REGISTRATION_GUIDANCE);
  }
  let backend: Awaited<ReturnType<RegisterBackend>> | undefined;
  if (input.registerBackend) {
    try { backend = await input.registerBackend(); }
    catch (error) {
      if (inventoryKind(error) === 'ambiguous') throw new CodexDesktopRegistrationError('CODEX_PROJECT_AMBIGUOUS', AMBIGUOUS_MESSAGE);
      throw new CodexDesktopRegistrationError('CODEX_PROJECT_API_UNAVAILABLE',
        'Codex 프로젝트 API의 기존 등록과 생성 결과를 확인하지 못했습니다. 별도 독립 채팅을 만들지 않았습니다.');
    }
  }
  try { await input.openFolder(); }
  catch (error) {
    if (!backend) throw error;
    throw new CodexDesktopRegistrationError(
      error instanceof CodexDesktopRegistrationError ? error.code : 'CODEX_DESKTOP_OPEN_FAILED',
      error instanceof CodexDesktopRegistrationError ? error.message : 'Codex 프로젝트 API 등록은 완료했지만 데스크톱 폴더 열기를 전달하지 못했습니다.',
      { backendRegistered: true, backendProjectId: backend.backendProjectId, desktopProjectVisible: false });
  }
  const deadline = input.now() + (input.timeoutMs ?? 20_000);
  do {
    const result = checked();
    if (result.state === 'found') return { ...result.project, ...(backend ? { backendProjectId: backend.backendProjectId } : {}) };
    const remaining = deadline - input.now();
    if (remaining <= 0) break;
    await input.sleep(Math.min(200, remaining));
  } while (input.now() <= deadline);
  if (backend) throw new CodexDesktopRegistrationError('CODEX_DESKTOP_PROJECT_CATALOG_PENDING',
    'Codex 프로젝트 API 등록은 완료했지만 데스크톱 프로젝트 목록 반영은 아직 확인되지 않았습니다. 같은 프로젝트를 재사용하며 별도 독립 채팅을 만들지 않았습니다.',
    { backendRegistered: true, backendProjectId: backend.backendProjectId, desktopProjectVisible: false });
  throw new CodexDesktopRegistrationError('CODEX_PROJECT_REGISTRATION_UNVERIFIED',
    'Codex 앱에 폴더 열기를 요청했지만 프로젝트 등록은 확인되지 않았습니다. Codex 앱에서 기존 폴더를 프로젝트로 추가한 뒤 다시 시도하세요.');
}

/**
 * Migrated desktop: the app-server inventory *is* the sidebar. Never create a
 * project here — `open -b com.openai.codex <folder>` makes the desktop add its
 * own, and a second one from us is a duplicate that blocks every later call.
 * Exactly one project with this root is the only accepted answer.
 */
async function ensureAppServerCatalogRegistration(input: {
  folderPath: string; openFolder: () => Promise<void>; registerBackend: RegisterBackend;
  requireExistingRegistration?: boolean;
  now: () => number; sleep: (ms: number) => Promise<unknown>; timeoutMs?: number;
}): Promise<CodexDesktopProject> {
  const lookup = async (): Promise<CodexDesktopProject | 'absent'> => {
    try {
      const found = await input.registerBackend({ create: false });
      return { projectId: found.backendProjectId, hostId: 'local', folderPath: input.folderPath, backendProjectId: found.backendProjectId };
    } catch (error) {
      const kind = inventoryKind(error);
      if (kind === 'absent') return 'absent';
      if (kind === 'ambiguous') throw new CodexDesktopRegistrationError('CODEX_PROJECT_AMBIGUOUS', AMBIGUOUS_MESSAGE);
      throw new CodexDesktopRegistrationError('CODEX_PROJECT_API_UNAVAILABLE',
        'Codex 프로젝트 목록을 읽지 못했습니다. 새 프로젝트나 별도 독립 채팅을 만들지 않았습니다.');
    }
  };
  const before = await lookup();
  if (before !== 'absent') return before;
  if (input.requireExistingRegistration) {
    throw new CodexDesktopRegistrationError('CODEX_PROJECT_REGISTRATION_UNSUPPORTED', CODEX_WINDOWS_REGISTRATION_GUIDANCE);
  }
  await input.openFolder();
  const deadline = input.now() + (input.timeoutMs ?? 20_000);
  for (;;) {
    const remaining = deadline - input.now();
    if (remaining <= 0) break;
    await input.sleep(Math.min(1_000, remaining));
    const after = await lookup();
    if (after !== 'absent') return after;
  }
  throw new CodexDesktopRegistrationError('CODEX_DESKTOP_PROJECT_CATALOG_PENDING',
    'Codex 앱에 폴더 열기를 요청했지만 앱이 이 폴더를 프로젝트로 추가한 것은 아직 확인되지 않았습니다. 프로젝트를 직접 만들지 않았고 별도 독립 채팅도 만들지 않았습니다.');
}
