/**
 * 「권한 우회」 beside the buttons that start a Workroom AI while 「승인 없이 실행」 (bypass) is on (desk review 3921 item 7):
 * the 「+ 워크트리」 popover and a worktree row's 「앱 내부 AI」 started AIs without approvals and did not say so.
 * Shown only while it is on; the switch itself stays in 실행 도구. Tokens only (WorkroomBypassTag.css).
 */
import './WorkroomBypassTag.css';

export const WORKROOM_BYPASS_TAG_TITLE = '승인 없이 실행(권한 우회) 켜짐 — 여기서 시작하는 AI는 파일 수정·명령을 묻지 않고 실행합니다';

export function WorkroomBypassTag({testId}: {testId: string}) {
  return <span className="workroom-bypass-tag" data-testid={testId} title={WORKROOM_BYPASS_TAG_TITLE}>권한 우회</span>;
}
