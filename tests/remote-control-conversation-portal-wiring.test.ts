import { describe, expect, test } from 'bun:test';

const portal = await Bun.file(new URL('../src/remote-control-portal-main.tsx', import.meta.url)).text();
const css = await Bun.file(new URL('../src/remote-control-portal.css', import.meta.url)).text();

// The phone's 「저장된 Codex 대화」 console was removed (phone audit 2026-11-08). It called itself 「Codex와 대화하는 단일
// 원격 진입점」 while the 워크룸 beside it is where the phone continues every AI session, and the Mac has no such
// console. The host's conversation envelope, its scope and the desktop QR dialog's grant are unchanged — only the
// phone's second entry point is gone. tests/remote-phone-layout.e2e.mjs checks the card is not drawn.
describe('the phone has one place to continue an AI session', () => {
  test('the stored-Codex-conversation console and its copy are gone', () => {
    expect(portal).not.toContain('data-testid="remote-codex-conversation-console"');
    expect(portal).not.toContain('<strong>저장된 Codex 대화</strong>');
    expect(portal).not.toContain('단일 원격 진입점입니다');
    expect(portal).not.toContain('remote-conversation-host-update-required');
    expect(portal).not.toContain('remote-conversation-capability-pending');
  });

  test('the portal no longer drives the conversation envelope, so nothing polls it behind the workroom', () => {
    expect(portal).not.toContain('sendConversation(');
    expect(portal).not.toContain('conversationPanel');
    expect(portal).not.toContain('refreshRemoteConversationList');
  });

  test('its styles went with it', () => {
    expect(css).not.toContain('.remote-conversation-');
  });
});

describe('the managed Codex task console keeps its own gates', () => {
  test('does not mislabel a closed installed-runtime gate as a mobile permission problem', () => {
    expect(portal).toContain("type RemoteFeatureBlocker = 'scope' | 'runtime' | 'host-update' | 'unknown' | null");
    expect(portal).toContain("if (token.includes(scopeCode)) return 'scope'");
    expect(portal).toContain("blocker: 'runtime'");
    expect(portal).toContain('권한 문제는 아닙니다. 이 Mac 설치본의 Codex 런타임과 안전성 게이트');
  });

  test('still probes the host before enabling the task controls', () => {
    expect(portal).toContain('await hostController.probeSupportedFeatures(false,true)');
    expect(portal).toContain('await controller.probeSupportedFeatures(true,true)');
    expect(portal).toContain('status.supportedFeatures === null');
    expect(portal).not.toContain('dangerously-bypass-approvals-and-sandbox');
    expect(portal).not.toContain('<iframe');
  });
});
