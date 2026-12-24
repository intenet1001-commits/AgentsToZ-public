import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseAgentsToZUseNavigation } from "../src/agentstozUseNavigation";
import { BUZZ_EFFORT_NOTE } from "../src/buzzProjectContract";
import { APP_LANGUAGES } from "../src/i18n";

const directorySource = readFileSync(new URL("../src/PortalMemoryDirectory.tsx", import.meta.url), "utf8");
const dialogSource = readFileSync(new URL("../src/BuzzAgentSetupDialog.tsx", import.meta.url), "utf8");
const projectDialogSource = readFileSync(new URL("../src/BuzzProjectDialog.tsx", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const portalSource = readFileSync(new URL("../src/portal-main.tsx", import.meta.url), "utf8");
const apiSource = readFileSync(new URL("../api-server.ts", import.meta.url), "utf8");
const navigationSource = readFileSync(new URL("../src/agentstozUseNavigation.ts", import.meta.url), "utf8");

describe("project service Agent onboarding UI", () => {
  test("keeps USE preparation independent of the existing project Buzz entry", () => {
    expect(directorySource).toContain('data-testid="portal-memory-service-agent-actions"');
    expect(directorySource.includes('data-testid="portal-memory-open-service-use"')).toBe(true);
    expect(directorySource.includes('data-testid="portal-memory-open-buzz-project-agent"')).toBe(false);
    expect(directorySource.includes('data-testid="portal-memory-advanced-channels"')).toBe(false);
    expect(directorySource.includes('BuzzAgentSetupDialog')).toBe(false);
    expect(appSource.includes('data-testid="project-buzz-app"')).toBe(true);
    expect(appSource.includes('data-testid="detail-buzz-app"')).toBe(true);
    expect(projectDialogSource.includes('data-testid="buzz-open-app"')).toBe(true);
    expect(directorySource).toContain("개발 기억(DEV)과 서비스 운영기억(USE)은 따로 보관합니다");
    expect(directorySource).not.toContain('data-testid="portal-memory-open-buzz-agent-onboarding"');
    expect(directorySource).not.toContain("Buzz 범용 Agent 생성·연결");
    expect(appSource).toContain("<PortalMemoryDirectory");
    expect(portalSource).toContain("<PortalMemoryDirectory");
    expect(projectDialogSource).not.toContain("CS-CEO 설정 복사");
    expect(projectDialogSource).not.toContain("agentSetup");
    expect(projectDialogSource).not.toContain("Buzz agent의 working directory");
    expect(projectDialogSource).toContain("이 화면은 Buzz 채널을 만들거나 기존 채널과 프로젝트를 연결하는 역할만 합니다");
  });

  test("separates service Agent creation from channel assignment", () => {
    expect(dialogSource).toContain("프로젝트 영역의");
    expect(dialogSource).toContain("Buzz 채널");
    expect(dialogSource).toContain("Buzz 앱용 USE 서비스 Agent 만들기");
    expect(dialogSource).toContain("대화 공간을 열거나 프로젝트와 연결만 합니다");
    expect(dialogSource).toContain('data-testid="buzz-agent-runtime"');
    expect(dialogSource).toContain('data-testid="buzz-agent-project"');
    expect(dialogSource).toContain('data-testid="buzz-service-memory-ensure"');
    expect(dialogSource).toContain('data-testid="buzz-agent-copy-settings"');
    expect(dialogSource).toContain('data-testid="buzz-agent-open-desktop"');
    expect(dialogSource).toContain("Buzz Desktop에서 최종 생성 승인");
    expect(dialogSource).toContain("Agent별 working-directory 입력란이 없으므로");
    expect(dialogSource).not.toContain("BUZZ_PRIVATE_KEY");
  });

  test("creates USE memory lazily and keeps the DEV identity visible", () => {
    expect(dialogSource).toContain("buildServiceBuzzAgentInstructions");
    expect(dialogSource).toContain("DEV 프로젝트 기억");
    expect(dialogSource).toContain("USE 운영기억");
    expect(dialogSource).toContain("원격 동기화는 아직 지원하지 않습니다");
    expect(dialogSource).toContain("같은 서비스 Agent가 이미 있으면 중복 생성하지 마세요.");
    expect(dialogSource).toContain('data-testid="agentstoz-use-control-capabilities"');
    expect(dialogSource).toContain('data-testid="agentstoz-use-install-codex-control"');
    expect(dialogSource).toContain("AgentsToZ 로컬 제어 · 안전한 앱 작업");
    expect(dialogSource).toContain("고정된 13개 MCP 도구");
    expect(dialogSource).toContain("Codex의 전체 접근 권한을 켜지 않고");
  });

  test("uses dedicated credential-free local endpoints", () => {
    expect(apiSource).toContain('/api/buzz-agent-bootstrap/status');
    expect(apiSource).toContain('/api/buzz-agent-bootstrap/open');
    expect(apiSource).toContain('/api/buzz-agent-bootstrap/install-codex-control');
    expect(apiSource).toContain('/api/service-memory/status');
    expect(apiSource).toContain('/api/service-memory/ensure');
    expect(apiSource).toContain("inspectBuzzAgentBootstrap");
    expect(apiSource).toContain('body.scope !== "service"');
    expect(apiSource).toContain('LEGACY_CS_CEO_SETUP_REMOVED');
    expect(dialogSource).not.toContain('CS-CEO');
    expect(apiSource).toContain("resolveRegisteredBuzzProject(body.portId)");
    expect(apiSource).toContain('/api/agentstoz-use/action');
    expect(apiSource).toContain("verifyAgentsToZUseController");
  });

  test("routes a voice-created Workroom session into the visible terminal", () => {
    expect(appSource).toContain("/api/agentstoz-use/workroom-navigation");
    expect(appSource).toContain("lastUseWorkroomNavigation");
    expect(appSource).toContain("sessionId: navigation.sessionId");
    expect(appSource).toContain("setActiveTab('terminal')");
    // Deliberate change (2026-09-29, 「<프로젝트> 열어」 navigation): the response parsing moved to
    // src/agentstozUseNavigation.ts, which validates the agent (behaviour is tested in
    // tests/agentstoz-use-open-project.test.ts), and the app now also checks every 2 s while it is
    // visible. An app that already has focus never receives a focus event, and OPS voice runs inside
    // that focused app, so focus/visibility listeners alone missed its requests. This test used to pin
    // the inline agent check and `onVisibilityChange`, and to assert that no 2-second interval existed.
    expect(appSource).toContain("startAgentsToZUseNavigationPolling({");
    expect(appSource).toContain("window.addEventListener('focus', check)");
    expect(appSource).toContain("document.addEventListener('visibilitychange', check)");
    for (const agent of ['codex', 'claude', 'hermes', 'agy', 'gemini'] as const) {
      const navigation = {nonce: 'test', targetId: 'local', sessionId: 'session', agent};
      expect(parseAgentsToZUseNavigation({success: true, navigation})).toEqual({kind: 'workroom', ...navigation});
    }
    expect(parseAgentsToZUseNavigation({success: true, navigation: {nonce: 'test', targetId: 'local', sessionId: 'session', agent: 'unknown'}})).toBeNull();
    expect(navigationSource).toContain("AGENTSTOZ_USE_NAVIGATION_POLL_MS = 2_000");
    expect(navigationSource).toContain("if (stopped || inFlight || !options.isVisible()) return;");
  });
});

// 2026-12-13: a Buzz agent runs inside the Buzz app with the effort saved in its own settings, so AgentsToZ's automatic
// effort cannot reach it. The 「Buzz 채널로 열기」 dialog says that in every app language instead of staying silent.
test("the Buzz channel dialog says plainly, in every language, that automatic effort does not apply", () => {
  expect(Object.keys(BUZZ_EFFORT_NOTE).sort()).toEqual(APP_LANGUAGES.map(language => language.id).sort());
  for (const { id } of APP_LANGUAGES) {
    expect(BUZZ_EFFORT_NOTE[id].length).toBeGreaterThan(60);
    expect(BUZZ_EFFORT_NOTE[id]).toContain("Buzz");
  }
  expect(BUZZ_EFFORT_NOTE.ko).toContain("적용되지 않습니다");
  expect(BUZZ_EFFORT_NOTE.en).toContain("does not apply");
  expect(projectDialogSource).toContain('data-testid="buzz-effort-note"');
  expect(projectDialogSource).toContain("BUZZ_EFFORT_NOTE[lang] ?? BUZZ_EFFORT_NOTE.en");
});
