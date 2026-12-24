import {
  RemoteControlError,
  type RemoteControlActionAuthority,
  type RemoteControlGateway,
  type RemoteControlOpsAction,
} from './remoteControlCore';
import type { RemoteControlRegisteredTarget } from './remoteControlProcessGateway';
import type { RemoteTerminalGrant } from './remoteTerminalGrant';

/**
 * 화면 등록으로 여는 워크룸 — the project gateway of the Screen-registered agent (docs/claude/screen-workroom.md; review finding on
 * owner decisions 1 and 3). The core lists a session's projects under the authority it was paired with (`screen:<deviceFp>`)
 * and acts only on a control id that list issued, re-read right before each action. So bounding the list by the device's
 * grant bounds every project action, Codex thread, worktree and open with it. No grant (none yet, or 「범위 끄기」): nothing.
 *
 * Never wider than the grant: a Screen-registered device's scope is a project list, so it is offered no folder roots and no
 * project creation (the new project would be outside its scope); OPS status, memory candidates and 「열기」 only when the OPS
 * project is in the grant; OPS memory review stays SAS-only (decision 9). Pause and hold are Mac-wide (`check`).
 */
export const SCREEN_WORKROOM_OUT_OF_SCOPE_CODE = 'SCREEN_WORKROOM_OUT_OF_SCOPE';
export const SCREEN_WORKROOM_OUT_OF_SCOPE_TEXT = '이 기기에 허용된 프로젝트가 아닙니다. Mac의 「화면 등록으로 연결된 기기」에서 이 기기의 범위를 확인하세요.';
export const SCREEN_WORKROOM_CREATE_REFUSED_TEXT = '화면 등록 기기는 이 Mac에서 새 프로젝트를 만들 수 없습니다. Mac에서 이 기기에 허용한 프로젝트만 씁니다.';
const OPS_REVIEW_SAS_TEXT = '공유 OPS 기억 저장 승인은 SAS 승인된 개인 포털에서만 할 수 있습니다.';
const SCREEN_CONTROLLER_RE = /^screen:[0-9a-f]{64}$/;

type Base = Pick<RemoteControlGateway, 'listRegisteredProjects' | 'executeRegisteredProjectAction'>
  & Partial<Pick<RemoteControlGateway, 'readOpsStatus' | 'executeOpsAction' | 'listOpsMemoryCandidates'>>;

export interface ScreenWorkroomProjectGatewayDeps {
  /** The Mac's own gateway (unscoped). Called with no authority: the scope is applied here. */
  base: Base;
  /** The Mac-wide gate (pause, hold): throws (or rejects) when it refuses. `readOnly` for listings. An action's check may
   *  first read a fresh verdict, so it is awaited. */
  check(readOnly: boolean): void | Promise<void>;
  /** That Screen controller's grant, valid for this authority (live, not revoked, not past the session), or null. */
  grant(authority: RemoteControlActionAuthority): RemoteTerminalGrant | null | Promise<RemoteTerminalGrant | null>;
  /** Each listed target's Workroom runtime target id (the ids a grant holds), by `internalId`; unresolved ones left out. */
  runtimeTargetIds(targets: readonly RemoteControlRegisteredTarget[]): Promise<ReadonlyMap<string, string>>;
  /** The runtime target id of the project OPS is bound to, or null. */
  opsTargetId(): string | null;
}

const outOfScope = () => new RemoteControlError(SCREEN_WORKROOM_OUT_OF_SCOPE_CODE, SCREEN_WORKROOM_OUT_OF_SCOPE_TEXT, 403);

export function createScreenWorkroomProjectGateway(deps: ScreenWorkroomProjectGatewayDeps): RemoteControlGateway {
  /** The runtime target ids this authority may reach, or an empty set (fail closed). */
  const allowed = async (authority: RemoteControlActionAuthority | undefined): Promise<ReadonlySet<string>> => {
    if (!authority || typeof authority.controllerId !== 'string' || !SCREEN_CONTROLLER_RE.test(authority.controllerId)) return new Set();
    const grant = await deps.grant(authority);
    if (!grant || grant.revokedAt !== null || grant.controllerId !== authority.controllerId || grant.scope.kind !== 'targets') return new Set();
    return new Set(grant.scope.targetIds);
  };
  const requireOps = async (authority: RemoteControlActionAuthority | undefined): Promise<void> => {
    const ops = deps.opsTargetId();
    if (!ops || !(await allowed(authority)).has(ops)) throw outOfScope();
  };
  return {
    async listRegisteredProjects(authority) {
      await deps.check(true);
      const scope = await allowed(authority);
      if (!scope.size) return [];
      const targets = await deps.base.listRegisteredProjects();
      const runtime = await deps.runtimeTargetIds(targets);
      return targets.filter(target => {
        const id = runtime.get(target.internalId);
        return id !== undefined && scope.has(id);
      });
    },
    async executeRegisteredProjectAction(action) {
      // The target is one the scoped list issued, re-read by the core just before this call.
      await deps.check(false);
      return deps.base.executeRegisteredProjectAction(action);
    },
    async listWorkspaceRoots() {
      await deps.check(true);
      return [];
    },
    createProject() {
      throw new RemoteControlError(SCREEN_WORKROOM_OUT_OF_SCOPE_CODE, SCREEN_WORKROOM_CREATE_REFUSED_TEXT, 403);
    },
    ...(deps.base.readOpsStatus ? {
      async readOpsStatus(authority?: RemoteControlActionAuthority) {
        await deps.check(true);
        await requireOps(authority);
        return deps.base.readOpsStatus!();
      },
    } : {}),
    ...(deps.base.listOpsMemoryCandidates ? {
      async listOpsMemoryCandidates(authority?: RemoteControlActionAuthority) {
        await deps.check(true);
        await requireOps(authority);
        return deps.base.listOpsMemoryCandidates!();
      },
    } : {}),
    ...(deps.base.executeOpsAction ? {
      async executeOpsAction(action: RemoteControlOpsAction) {
        await deps.check(false);
        await requireOps(action.authority);
        return deps.base.executeOpsAction!(action);
      },
    } : {}),
    // Owner decision 9: the core already refuses a non-SAS reviewer; this gateway never reaches the review either.
    reviewOpsMemoryCandidate() {
      throw new RemoteControlError('OPS_REVIEW_SAS_REQUIRED', OPS_REVIEW_SAS_TEXT, 403);
    },
  };
}
