import {readFileSync} from 'node:fs';
import {describe, expect, test} from 'bun:test';
import {orcaAgentTaskArgs} from '../src/orcaAgentTask';
import {externalCliEffortCommand} from '../src/externalCliEffortCommand';
import {externalCliCommandLine} from '../src/externalCliEffortHost';

// 2026-11-06: 「Orca에서 열기」 refused a task, so the AI asked the person to paste the request into the new tab.
// The request now goes in as the CLI's first message, like a Workroom first request or an Orca team member.
describe('Orca first message', () => {
  test('Claude, Codex and Antigravity take it as the launch argument; Hermes and shell escapes are refused', () => {
    expect(orcaAgentTaskArgs('claude', ' 보고서를 써 줘\r\n둘째 줄 ')).toEqual(['--', '보고서를 써 줘\n둘째 줄']);
    expect(orcaAgentTaskArgs('codex', '-v처럼 보이는 요청')).toEqual(['--', '-v처럼 보이는 요청']);
    expect(orcaAgentTaskArgs('agy', '고쳐')).toEqual(['-i', '고쳐']);
    expect(orcaAgentTaskArgs('claude', undefined)).toBeNull();
    expect(() => orcaAgentTaskArgs('hermes', '고쳐')).toThrow('Hermes');
    expect(() => orcaAgentTaskArgs('terminal', '고쳐')).toThrow();
    expect(() => orcaAgentTaskArgs('claude', '!rm -rf /')).toThrow();
    expect(() => orcaAgentTaskArgs('claude', 'a\u0007b')).toThrow();
  });

  test('delegating a first message cannot focus, switch, or reveal an Orca tab', () => {
    const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
    const route = api.slice(api.indexOf('url.pathname === "/api/open-orca-agent"'),
      api.indexOf("taskApplied: 'initial-prompt'"));
    expect(route).toContain('const delegatedTask = taskArgs !== null');
    expect(route).toContain('delegatedTask ? await ensureOrcaReadyInBackground(cli) : await ensureOrcaReady(cli)');
    expect(route).toContain('createOrcaFloatingTerminal(cli, terminalTitle, initialTerminalCommand, !delegatedTask)');
    expect(route).toContain('createOrcaWorktreeTerminal(cli, terminalTitle, cdPath, initialTerminalCommand, !delegatedTask)');
    expect(route).toContain("if (!effectiveFloating && !delegatedTask) {\n            const switched");
    expect(route).toContain('const revealed = effectiveFloating && !delegatedTask');
    const helper = api.slice(api.indexOf('async function ensureOrcaReadyInBackground'),
      api.indexOf('async function orcaEnsureRepo'));
    expect(helper).toContain("['-g', '-a', 'Orca']");
    expect(helper).not.toContain("['open']");
  });

  test('the effort wrapper keeps the first message last, after every option', () => {
    const wrapped = externalCliEffortCommand({agent: 'codex', executable: '/bin/codex', command: "/bin/codex --x",
      appDataDir: '/data', launcher: ['/sidecar'], platform: 'darwin', trailingArgs: ['--', "it's 둘\n셋"]});
    expect(wrapped.endsWith(`'/bin/codex --x' '--' 'it'"'"'s 둘\n셋'`)).toBe(true);
    // Antigravity also uses the PTY host on macOS so later prompts receive automatic effort.
    expect(externalCliEffortCommand({agent: 'agy', executable: 'agy', command: 'agy', appDataDir: '/d', launcher: ['/sidecar'], platform: 'darwin', trailingArgs: ['-i', '고쳐']}))
      .toBe("APP_DATA_DIR='/d' '/sidecar' '--agentstoz-effort-cli' 'agy' 'agy' 'agy' '-i' '고쳐'");
    expect(externalCliEffortCommand({agent: 'claude', executable: 'claude', command: 'claude', appDataDir: '/d', launcher: [], platform: 'linux'})).toBe('claude');
    // Inside the wrapper Codex's own status-line option goes before `--`, never after it as prompt text.
    expect(externalCliCommandLine('codex', '/bin/codex', ['--', '고쳐'])).toBe(`/bin/codex -c 'tui.status_line=["model-with-reasoning","context-remaining","thread-id"]' '--' '고쳐'`);
    expect(externalCliCommandLine('claude', 'claude --p', [])).toBe('claude --p');
  });
});
