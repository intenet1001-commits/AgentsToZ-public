import type {QrRemoteControlProjectCard} from './qrRemoteControlContract';

/**
 * Which project on the connected Mac carries this phone's community requests (`community.projects`, `@기기` rows, a device's
 * 업무 스레드 channel) — the Mac's OPS project — and whether that is known yet.
 *
 * iPhone QA 2026-11-10 (R1, build 2726): the community device tabs now come from this phone's cache at once
 * (`src/remoteCommunityDeviceCache.ts`), seconds before the Mac's project list does. A tab tapped in that gap was told
 * 「이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다」 within 50 ms and kept it after the list came (~9.5 s), because nothing
 * asked again. No OPS id yet is 「still receiving」; 「not allowed」 is said only once the whole list is in and has none — the
 * OPS card can be on a later page, and the portal sweeps every page.
 *
 * The controller tracks receipt independently of the project count so an authenticated empty catalog is conclusive.
 */
export const COMMUNITY_OPS_NOT_ALLOWED = '이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다.';
export const COMMUNITY_OPS_LIST_UNAVAILABLE = '연결한 Mac의 프로젝트 목록을 끝까지 받지 못했습니다.';

export type CommunityOpsTarget =
  | {state: 'ready'; targetId: string}
  | {state: 'pending'}
  | {state: 'stalled'}
  | {state: 'missing'};

type ProjectList = {
  projects: readonly Pick<QrRemoteControlProjectCard, 'controlId' | 'kind' | 'role'>[];
  nextPage: number | null;
  projectListReceived: boolean;
};

export function communityOpsTarget(list: ProjectList, stalled = false): CommunityOpsTarget {
  const targetId = list.projects.find(project => project.kind === 'main' && project.role === 'ops')?.controlId;
  if (targetId) return {state: 'ready', targetId};
  const complete = list.projectListReceived && list.nextPage === null;
  return complete ? {state: 'missing'} : stalled ? {state: 'stalled'} : {state: 'pending'};
}
