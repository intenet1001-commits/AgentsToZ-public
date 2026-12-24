import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  AGENTSTOZ_USE_MCP_CONTRACT_VERSION,
  AGENTSTOZ_USE_MCP_SERVER_VERSION,
  agentsToZUseMcpServerVersion,
  parseAgentsToZUseMcpBuild,
} from '../src/agentstozUseMcpVersion';
import { AGENTSTOZ_USE_MCP_TOOLS, handleAgentsToZUseMcpRequest } from '../agentstoz-use-mcp-server';

const buildNumber = JSON.parse(readFileSync(new URL('../build-number.json', import.meta.url), 'utf8')).buildNumber as number;

describe('agentstoz_use MCP server version comes from the build', () => {
  test('the version carries the app build number', () => {
    expect(AGENTSTOZ_USE_MCP_SERVER_VERSION).toBe(agentsToZUseMcpServerVersion(buildNumber));
    expect(parseAgentsToZUseMcpBuild(AGENTSTOZ_USE_MCP_SERVER_VERSION)).toBe(buildNumber);
  });

  test('the tool contract version moves with the tool set', () => {
    // 1.21.0: send_workroom_keys, wait_workroom_session, close_workroom_session and the
    // start/read options for cross-agent orchestration.
    // 1.22.0 (deliberate bump): open_dashboard takes a portId, the calling Workroom is marked
    // self:true, and shift-tab left the key allow-list. 1.23.0 registers existing projects;
    // 1.26.0 adds the dialogue pairing tools; 1.27.0 adds the community (status + enter);
    // 1.28.0 adds the tester proposals (read) and accept (adopt one into the project layer);
    // 1.29.0 adds the OPS Workroom naming job (read a page, submit names);
    // 1.30.0 adds personas (get_tester summary, start profileId "personas", handoff mode "explore").
    // 1.31.0: open_code_app agy app launch, optional task (Codex prefill), Codex mode "new".
    // 1.32.0: independent meta common memory naming, links, candidate proposals and recall.
    // 1.33.0: goal-specific cloud memory and portable managed SDK projects.
    // 1.40.0 adds context persona discovery, review, acceptance and rejection.
    // 1.42.0 adds project-set composition and contextual role candidates.
    // 1.43.0 adds receiving-device OPS execution and explicit task results.
    // 1.49.0 adds 팀 작전 (team create/read/wait/report/close).
    // 1.50.0 adds explicitly granted, bounded Workroom browser operations.
    // 1.51.0 adds frames/shadow observation, select, scroll, bounded wait and a returned-only screenshot.
    // 1.52.0 adds the Workroom's own tab set (tabs, switch-tab).
    // 1.53.0 narrows wait selectors to tag/#id/.class and reports cut option lists (moreOptions, truncated).
    // 1.54.0 adds a per-member effort to create_team (pinned, or omitted for 에포트 자동).
    // 1.58.0 adds request-human to the bounded Workroom browser tool.
    // 1.59.0 hardens how an open session joins a team (checkout root, one worker per checkout).
    // 1.60.0 gives a team member the project launch choices (accountId, bypassPermissions, surface, launchOptions)
    // and the manual path an external surface needs (confirm_team_member, report manual: true).
    // 1.61.0 separates confirmed personal preferences from OPS and historical instructions.
    // 1.62.0 adds human-approved, MCP-connection-scoped native control.
    // 1.63.0 adds bounded, dated local user instruction history.
    // 1.64.0 adds model-specific explicit team effort choices.
    // 1.65.0 adds approved-window capture and capture-bound click with a Control capability signal.
    // 1.66.0 adds separately approved desktop/application computer sessions.
    // 1.67.0 adds team_member keys, the app member computerUseApprovals opt-in and the own-host refusal.
    // 1.70.0 exposes whether the collection receipt reaches the requested end.
    // 1.71.0 adds the optional bounded guardSamples diagnostic to computer-session action receipts (no new input or authority).
    // 1.72.0 adds computer-session request-access, which only asks for the scope the person switched on.
    // 1.73.0 adds guardReason to refused computer-session receipts and lets focus-app leave the AI's own host app.
    // 1.75.0 lets an AI chat add, switch and remove CLI accounts through platform_cli.
    // 1.76.0 lets agentstoz_use_computer_session reach another community Mac (device, devices, observe capture) and
    // names the remote receipt states and error codes.
    // 1.79.0 adds certified remote Teams device/project discovery and bounded create_team remote members.
    // 1.80.0 preserves the public memory-relation and preference-explanation extensions alongside remote Teams.
    // 1.81.0 adds set_workroom_effort (a person's session-only effort choice, read then set with a binding).
    // 1.83.0 adds read_project_git and the not-sent | answered | unknown outcome of OPS tool failures.
    // 1.84.0 adds run_tester_shards / wait_tester_shards (one tester profile split across community Macs).
    // 1.87.0 lets computer_session aim click, key and type-text at one observed app (applicationId) in the background.
    // 1.88.0 lets a computer_session click ask for the real pointer (pointer:true) after an ignored Accessibility press.
    // 1.89.0 adds project_status openSessions (AI conversations open on this Mac for the project, Orca included).
    // 1.90.0 adds the device platform to list_ops_devices and refuses or skips a Windows/Linux OPS receiver before sending.
    // 1.91.0 adds thisDevice (the answering device's own build, version, platform) to get_control_profile.
    // 1.92.0 adds start_ops_thread (a worker hands project work to a 업무 스레드) and get_ops_request_threads.
    // 1.93.0: desktop_effort on by default, manual stops per conversation, receipt settles unknown input, pruned phases.
    // 1.95.0 adds read-only access to the community CEO profile; 1.96.0 adds computer_session elements and act;
    // 1.97.0 adds window geometry (move, resize, maximize, restore) and window frames.
    // 1.101.0 adds login approval and one-use native credential/mail operations.
    // 1.105.0 adds Codex draft submission guidance and a local Computer Use app-scope check.
    // 1.107.0 adds computer_session request-secret (the person's secret entry window, this Mac only).
    // 1.111.0 adds ios_automation (one kept-alive WebDriverAgent per USB iPhone).
    // 1.112.0 adds the screen-confirmed desktop effort transition to the caller's conversation context.
    // 1.114.0 adds active-turn and automatic-effort runtime readback.
    // 1.115.0 adds local lookup of a received OPS receipt to the existing status tool.
    // 1.116.0 adds registered remote Paseo workspace launches and receipts.
    // 1.117.0 adds delegated Codex desktop model selection to phase boundaries.
    // 1.118.0 adds delegated Claude Desktop model selection.
    // 1.119.0 adds read-only results for the original remote Paseo launch.
    // 1.120.0 lets resolve_target name a community device (kind device) after OPS and projects miss.
    // 1.123.0 adds read_project_git view=worktrees.
    // 1.124.0 adds the read-only AZ browser guide tool.
    // 1.125.0 adds the browser's hover operation and the observation a stale refusal carries.
    // 1.126.0 adds the browser's approved downloads and uploads and the sign-in route, on top of hover.
    // 1.128.0 adds the Workroom effort receipt to set_workroom_effort answers.
    // 1.128.0: start_workroom_session takes an agent CLI installed on this Mac (src/genericAgentCli.ts).
    // 1.128.0 adds the saved-login sign-in route.
    // 1.129.0 advertises filtered switch-tab observations on the browser host.
    // 1.130.0 adds app-independent managed session registration and messaging.
    // 1.131.0 adds app-scoped follow-up and response receipts for exact managed external sessions.
    // 1.132.0 adds read-only registration lookup across authorized devices.
    // 1.133.0 adds project-scoped status, instruction, interruption and receipts for an existing session, a sendTool
    // on each session row, and one request-ID ledger for the follow-up and session action tools.
    // 1.134.0 adds chatKind and notice to desktop_effort reports (Orca pickers behind the scope fence).
    // 1.135.0 adds create_team baseCheckout/baseSource/base and appGeneratedChanges, wait_team afterQuestionCursor,
    // and the managed_sessions connection note, selfSessionNumberNote and inbox-number NOT_FOUND.
    // 1.137.0 adds the connection-bound mobile confirmation tool.
    // 1.138.0 adds optional local Tavily web search.
    // 1.136.0 adds the read-only device_backup_preview tool.
    // 1.139.0: create_team members follow this Mac's AI bypass setting when unset, and create_team, start_workroom_session
    // and send_workroom_instruction answer approval.
    // 1.140.0: submit_ops_request/ask_community_ops mode=question and the attention reason of a needs-attention receipt.
    // 1.141.0: platform_cli everywhere-set never routes AI CLIs typed in a terminal; the person's own app switch does.
    // 1.142.0: desktop_effort readiness and personLine on status and on every refusal.
    // 1.143.0: send_workroom_instruction answers held-workroom-instruction while the session's turn still runs.
    // 1.144.0: the same hold while the screen shows the CLI's approval or selection prompt (D5), not NOT_SENT.
    // 1.145.0 adds computer_session request-protected-approval (a consent prompt pressed only after the person's click in Control).
    // 1.146.0 adds pointer:true to desktop_effort clicks (Paseo's pickers ignore an Accessibility press).
    // 1.147.0 adds native chat launch in Paseo and Orca.
    // 1.148.0 adds exact local Paseo chat recovery.
    // 1.149.0/1.150.0 add Live Hands and the local-grant Hands tool; the two stay distinct.
    // 1.151.0-1.153.0 add inline desktop effort reports and native Paseo Claude/Codex effort changes.
    // 1.155.0 lets ios_automation drive an iPhone on another of the owner's Macs.
    // 1.156.0 lets any agent open an app, read its window and work it step by step with Hands.
    // 1.157.0: team_message, create_team partner, session_card.
    // 1.158.0: register_existing_project names the files it wrote (changedFiles).
    // 1.159.0: team_message requirements per operation; partner worktreePath; close with no launch record.
    // 1.160.0: create_team model/effort auto; team_member phase; read_team member setting.
    // 1.161.0: Hands press verified/unverified answers with reasons; request-access/release ignore grant fields; no bidi marks.
    // 1.162.0: Hands steps claim reach, undo and quoted evidence; lifts off (traced wouldLift); answer kinds, only a plain yes runs.
    // 1.163.0: open_code_app/prepare_agent_launch take Hermes default|claude|codex|antigravity (presets on Orca terminals; app/Antigravity refused).
    // 1.164.0: prepare_agent_launch reports Hermes Claude/Codex without a usable login as "needs Hermes sign-in" (host-checked).
    // 1.165.0: resolve_target takes a bot thread (cwd / topic) without a name; stdio receipts for Hermes bots.
    expect(AGENTSTOZ_USE_MCP_CONTRACT_VERSION).toBe('1.165.0');
    const resolveTarget=AGENTSTOZ_USE_MCP_TOOLS.find(t=>t.name==='agentstoz_use_resolve_target')!;
    expect(resolveTarget.description).toContain('A bot thread that names no project passes thread');
    expect((resolveTarget.inputSchema as {required?:unknown}).required).toBeUndefined();
    expect(AGENTSTOZ_USE_MCP_TOOLS.find(t=>t.name==='agentstoz_use_prepare_agent_launch')!.description).toContain('needs Hermes sign-in');
    expect(AGENTSTOZ_USE_MCP_TOOLS.filter(t=>t.name==='agentstoz_use_live_hands')).toHaveLength(1);
    expect(AGENTSTOZ_USE_MCP_TOOLS.filter(t=>t.name==='agentstoz_use_hands')).toHaveLength(1);
    expect(AGENTSTOZ_USE_MCP_SERVER_VERSION.startsWith(`${AGENTSTOZ_USE_MCP_CONTRACT_VERSION}+build.`)).toBe(true);
  });

  test('recall extensions are optional booleans and USE cannot opt into DEV/OPS relations', () => {
    const schema = (name: string) => AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === `agentstoz_use_${name}`)!.inputSchema as any;
    for (const [name, flag] of [['recall_control_context', 'includeRelations'], ['recall_user_profile', 'includeExplanation']]) {
      expect(schema(name!).properties[flag!]).toEqual({type: 'boolean', default: false});
      expect(schema(name!).required).not.toContain(flag);
    }
    const scopes = schema('read_reference').oneOf;
    for (const role of ['ops', 'dev']) {
      const variant = scopes.find((item: any) => item.properties.role.const === role);
      expect(variant.properties.includeRelations).toEqual({type: 'boolean', default: false});
      expect(variant.required).not.toContain('includeRelations');
    }
    const use = scopes.find((item: any) => item.properties.role.const === 'use');
    expect(use.properties).not.toHaveProperty('includeRelations');
    expect(use.additionalProperties).toBe(false);
  });

  test('older fixed versions parse as unknown build, not as a match', () => {
    expect(parseAgentsToZUseMcpBuild('1.20.0')).toBeNull();
    expect(parseAgentsToZUseMcpBuild('')).toBeNull();
    expect(parseAgentsToZUseMcpBuild(agentsToZUseMcpServerVersion(7))).toBe(7);
  });

  test('initialize reports it, so a stale MCP process is distinguishable', async () => {
    const response = await handleAgentsToZUseMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect((response?.result as any)?.serverInfo?.version).toBe(AGENTSTOZ_USE_MCP_SERVER_VERSION);
    const source = readFileSync(new URL('../agentstoz-use-mcp-server.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/SERVER_VERSION\s*=\s*"\d/);
  });
});

describe('team_message says what each operation needs', () => {
  /** The schema keywords this tool uses (required, properties.const, not, anyOf, oneOf), read as JSON Schema reads them. */
  const holds = (schema: any, value: Record<string, unknown>): boolean => {
    if (schema.required && !schema.required.every((key: string) => key in value)) return false;
    for (const [key, rule] of Object.entries<any>(schema.properties ?? {})) if (key in value && 'const' in rule && value[key] !== rule.const) return false;
    if (schema.not && holds(schema.not, value)) return false;
    if (schema.anyOf && !schema.anyOf.some((branch: any) => holds(branch, value))) return false;
    if (schema.oneOf && schema.oneOf.filter((branch: any) => holds(branch, value)).length !== 1) return false;
    return true;
  };
  const schema = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_team_message')!.inputSchema as any;
  const teamId = 'team_0123456789ab';
  test('send without requestId, to or text does not fit the schema; the host would refuse it', () => {
    expect(holds(schema, {teamId, operation: 'send', to: 'leader', text: 'x', requestId: 'msg-00000001'})).toBe(true);
    expect(holds(schema, {teamId, to: 'leader', text: 'x', requestId: 'msg-00000001'})).toBe(true);
    for (const missing of ['to', 'text', 'requestId']) {
      const value: Record<string, unknown> = {teamId, to: 'leader', text: 'x', requestId: 'msg-00000001'};
      delete value[missing];
      expect([missing, holds(schema, value)]).toEqual([missing, false]);
    }
  });
  test('read needs only teamId, with or without messageId', () => {
    expect(holds(schema, {teamId, operation: 'read'})).toBe(true);
    expect(holds(schema, {teamId, operation: 'read', messageId: 't1'})).toBe(true);
    expect(holds(schema, {teamId, messageId: 't1'})).toBe(true);
    expect(holds(schema, {teamId})).toBe(false);
  });
});
