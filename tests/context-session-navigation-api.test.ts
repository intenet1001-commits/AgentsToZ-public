import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const clientSource = readFileSync(new URL('../src/contextSessionClient.ts', import.meta.url), 'utf8');

describe('context-session navigation API guardrails', () => {
  const endpointStart = apiSource.indexOf('url.pathname === "/api/context-sessions/navigate"');
  const endpointEnd = apiSource.indexOf('// Live context-window readings', endpointStart);
  const endpoint = apiSource.slice(endpointStart, endpointEnd);
  // The switch itself is one function, shared by the Mac panel and the phone's `external-sessions.focus`.
  const navigateStart = apiSource.indexOf('async function navigateContextSessionById(');
  const navigateEnd = apiSource.indexOf('\n}\n', navigateStart);
  const navigate = apiSource.slice(navigateStart, navigateEnd);

  test('accepts only sessionId and sourceAgent from the browser', () => {
    expect(endpointStart).toBeGreaterThan(-1);
    expect(endpoint).toContain('sessionId?: unknown; sourceAgent?: unknown');
    expect(endpoint).not.toMatch(/body\.(?:cwd|handle|url|surfaceId|workspaceId)/);
    expect(clientSource).toContain("body: JSON.stringify({sessionId:session.sessionId,sourceAgent:session.sourceAgent})");
    expect(endpoint).toContain('await navigateContextSessionById(sessionId, sourceAgent)');
    expect(navigateStart).toBeGreaterThan(-1);
    expect(navigate).not.toMatch(/body\.|req\.|url\./);
  });

  test('the phone reaches the same switch with only a server-verified id and agent', () => {
    // The phone only ever switches to a window that already exists; AgentsToZ Live keeps its own reveal.
    expect(apiSource).toContain('navigate:(sessionId,agent,allowed)=>navigateContextSessionById(sessionId,agent,allowed,{existingWindowOnly:true}),');
    expect(apiSource.split('existingWindowOnly:true')).toHaveLength(2);
    const composer=apiSource.slice(apiSource.indexOf('const liveDesktopComposer='),apiSource.indexOf('const mobileAgents=createMobileAgentsHost('));
    expect(composer).toContain("navigateContextSessionById(sessionId,'codex',allowed)");
    expect(composer).toContain('result.success&&result.exact===true');
  });

  test('a phone press never launches, installs or opens a page: only an app that is already running', () => {
    const slice = (start: string, end: string) => {
      const from = apiSource.indexOf(start), to = apiSource.indexOf(end, from);
      expect(from).toBeGreaterThan(-1); expect(to).toBeGreaterThan(from);
      return apiSource.slice(from, to);
    };
    const cmux = slice('async function focusCmuxContextSession(', 'async function focusOrcaWorktreeContextSession(');
    const orca = slice('async function focusOrcaWorktreeContextSession(', 'async function revealOrcaFloatingContextSession(');
    // cmux: refuse before any start-up wait or `open -a`; the phone's own wait is short.
    const cmuxGuard = cmux.indexOf("if (options.existingWindowOnly && await macAppPresence('cmux', bunMacAppPresenceDeps) !== 'running')");
    expect(cmuxGuard).toBeGreaterThan(-1);
    expect(cmuxGuard).toBeLessThan(cmux.indexOf("nodeSpawnSync('open', ['-a', 'cmux']"));
    expect(cmuxGuard).toBeLessThan(cmux.indexOf('waitCmuxReadyNode(cliPath'));
    expect(cmux).toContain("code: 'CMUX_NOT_RUNNING'");
    expect(cmux).toContain('waitCmuxReadyNode(cliPath, options.existingWindowOnly ? 3000 : undefined)');
    // Orca: no download page, and refuse before the lock, the start-up check and the first CLI call.
    expect(orca).toContain("error: options.existingWindowOnly ? 'Orca가 설치되어 있지 않아 이동하지 않았습니다.' : bootstrapOrcaInstall()");
    const orcaGuard = orca.indexOf("if (options.existingWindowOnly && await macAppPresence('orca', bunMacAppPresenceDeps) !== 'running')");
    expect(orcaGuard).toBeGreaterThan(-1);
    expect(orcaGuard).toBeLessThan(orca.indexOf('withOrcaLock('));
    expect(orca).toContain("code: 'ORCA_NOT_RUNNING'");
    // Codex: the presence check comes before the `codex://` link, which would otherwise start the ChatGPT app.
    const codexGuard = navigate.indexOf("options.existingWindowOnly && await macAppPresence('codex', bunMacAppPresenceDeps) !== 'running'");
    expect(codexGuard).toBeGreaterThan(-1);
    expect(codexGuard).toBeLessThan(navigate.indexOf('buildCodexDesktopDeepLinkCommand('));
    expect(navigate).toContain("code: 'CODEX_APP_NOT_RUNNING'");
    expect(navigate).toContain('focusCmuxContextSession(snapshot.launchContext ?? {}, allowed, options)');
    expect(navigate).toContain('focusOrcaWorktreeContextSession(sessionId, snapshot.launchContext ?? {}, allowed, options)');
    // The floating workspace reveal (which starts Orca) stays Mac-panel only.
    expect(navigate).toContain("!allowed && navigation.kind === 'orca-floating-workspace'");
  });

  test('opens an existing ChatGPT Codex thread, never a new task', () => {
    expect(navigate).toContain('codex://threads/${sessionId}');
    expect(navigate).not.toContain('codex://threads/new');
    expect(navigate).toContain('isRecordedChatGptCodexSession(sessionId)');
  });

  test('uses no creation or input-sending path while focusing an existing Orca session', () => {
    const focusStart = apiSource.indexOf('async function focusOrcaWorktreeContextSession');
    const focusEnd = apiSource.indexOf('async function revealOrcaFloatingContextSession', focusStart);
    const focus = apiSource.slice(focusStart, focusEnd);
    expect(focus).toContain("['terminal', 'show', '--terminal', live.handle]");
    expect(focus).toContain("['terminal', 'switch', '--terminal', live.handle]");
    expect(focus).not.toContain("['terminal', 'create'");
    expect(focus).not.toContain("['terminal', 'send'");
  });
});
