import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const tauriSource = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

describe('Claude --bg terminal integration', () => {
  test('starts the background agent before opening the chosen Agent View', () => {
    const backgroundStart = appSource.indexOf("callCmux('open_claude_bg', '/api/open-claude-bg'");
    const agentViewOpen = appSource.indexOf('const agentViewMessage = await openClaudeBgAgentView(item, context, newWindow)');
    expect(backgroundStart).toBeGreaterThan(-1);
    expect(agentViewOpen).toBeGreaterThan(backgroundStart);
    expect(appSource).toContain('claude agents를 열지 못했습니다');
  });

  test('uses project context for iTerm and Terminal Agent View launches', () => {
    expect(apiSource).toContain("const { terminalApp = 'iterm', bypass = false, folderPath, name = '' }");
    expect(apiSource).toContain('await openTerminalWithCmd(command, targetPath, title, selectedTerminal)');
    expect(tauriSource).toContain('folder_path: Option<String>');
    expect(tauriSource).toContain("cd '{}' && printf");
  });

  test('preserves permission mode when cmux opens its project Agent View', () => {
    expect(tauriSource).toContain('fn open_cmux_project_agents(');
    expect(tauriSource).toContain('bypass: Option<bool>');
    const projectAgents = tauriSource.slice(tauriSource.indexOf('fn open_cmux_project_agents('));
    expect(projectAgents.slice(0, projectAgents.indexOf('\n}\n'))).toContain('if bypass.unwrap_or(false) { "--dangerously-skip-permissions agents" } else { "agents" }');
  });

  test('every macOS Agent View launch runs under the effort host, so its requests are sized before a session is created', () => {
    // App (Rust): iTerm/Terminal, the cmux header button and the cmux project view; the Rust test
    // every_macos_claude_codex_and_hermes_launcher_goes_through_the_effort_wrapper counts the wrapper in each.
    for (const name of ['open_terminal_agent_view', 'open_cmux_agent_view', 'open_cmux_project_agents']) {
      const body = tauriSource.slice(tauriSource.indexOf(`fn ${name}(`));
      expect(body.slice(0, body.indexOf('\n}\n'))).not.toContain('resolve_claude_cli()');
    }
    // Web (api-server): the same three routes hand the wrapper line on, ` agents` as its trailing argument.
    const route = (path: string) => {
      const start = apiSource.indexOf(`url.pathname === "${path}"`);
      return apiSource.slice(start, apiSource.indexOf('if (url.pathname ===', start + 1));
    };
    expect(route('/api/open-terminal-agent-view')).toContain("`${terminalAgentCli('claude', bypass === true)} agents`");
    for (const path of ['/api/open-cmux-agent-view', '/api/open-cmux-project-agents']) {
      const body = route(path);
      expect(body).toContain("`${agentCli('claude', bypass === true)} agents`");
      expect(body).not.toContain("CLAUDE_PATH ?? 'claude'");
    }
  });
});
