import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {CEO_ROLE} from '../src/ceoRole';
import {grokBotCeoSetupMessage} from '../src/grokBotConnection';

// 2026-11-18: the CEO is the person's one channel to every device, not only a rule list. Its role works with no saved rule.
const toolNames = new Set(AGENTSTOZ_USE_MCP_TOOLS.map(tool => tool.name));
const named = (text: string) => [...new Set(text.match(/agentstoz_use_[a-z_]+/g) ?? [])];

test('the CEO role reviews devices, hands work out and reports per device, using only tools that exist', () => {
  const text = [CEO_ROLE.summary, ...CEO_ROLE.duties].join('\n');
  for (const tool of ['agentstoz_use_list_ops_devices', 'agentstoz_use_ask_community_ops', 'agentstoz_use_submit_ops_request', 'agentstoz_use_wait_ops_request'])
    expect(text).toContain(tool);
  expect(text).toContain('기준이 없어도');
  for (const tool of named(text)) expect(toolNames.has(tool)).toBe(true);
});

test('recall returns the role next to the saved rules; status does not', () => {
  const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  expect(source).toContain("...(input.operation==='recall'?{ceoRole:CEO_ROLE}:{})");
  const ceo = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_ceo_profile')!;
  expect(ceo.description).toContain('ceoRole');
});

test('the Grok CEO skill coordinates devices from any community Mac, not just the one it was copied on', () => {
  const message = grokBotCeoSetupMessage('a'.repeat(64));
  expect(message).toContain('"$HOME/.agentstoz/bin/agentstoz-use-mcp"');
  expect(message).toContain('특정 기기에 묶이지 않아');
  // A Windows PC (2호) runs the same skill through its fixed .cmd launcher, with the JSON on stdin and UTF-8 piping.
  expect(message).toContain('& "$env:USERPROFILE\\.agentstoz\\bin\\agentstoz-use-mcp.cmd" call --client grok-bot-ceo-aaaaaaaaaaaaaaaaaaaaaaaa <도구> -');
  expect(message).toContain('$OutputEncoding = [System.Text.UTF8Encoding]::new($false);');
  expect(message).toContain('ceoRole');
  for (const tool of ['agentstoz_use_list_ops_devices', 'agentstoz_use_ask_community_ops', 'agentstoz_use_submit_ops_request', 'agentstoz_use_wait_ops_request', 'agentstoz_use_get_ops_request_result'])
    expect(message).toContain(tool);
  for (const tool of named(message)) expect(toolNames.has(tool)).toBe(true);
  expect(message.match(/--client grok-bot-ceo-a{24}/g)?.length).toBeGreaterThanOrEqual(3);
});

// The phone's 「CEO에게 말하기」 lands as an OPS request; only the person's own phone makes it a CEO task.
import {opsRequestIsCeo, opsRequestPrompt} from '../src/opsRequestHost';
import {OPS_CEO_HEADER} from '../src/ceoRole';
import {OPS_CEO_WORKER_EXTRA_TOOLS, opsWorkerApprovalArgs} from '../src/opsWorkerToolApproval';
import {AI_INITIAL_PROMPT_MAX_BYTES} from '../src/aiInitialPrompt';
import {isWhatISaidHostEnvelope} from '../src/whatISaidHostEnvelope';

const receipt = {version: 'ops-request-v1', requestId: 'a92ee908-5796-4543-8335-84efd4b43af1', state: 'running', createdAt: 1, updatedAt: 2, windowOpened: false} as const;
const phone = {kind: 'mobile', profileId: 'p', communityId: 'c', enrollmentId: 'e', deviceId: 'd', keyEpoch: 1, operationPublicKey: 'k', initialUseId: 'u', receiptOwner: 'o', name: '내 iPhone'} as const;
const mac = {endpointId: 'fixture', deviceId: 'fixture', name: '1호'};
const row = (origin: object, text: string) => ({id: 'fixture', scope: 'fixture', origin, text, token: 'ab'.repeat(32), receipt}) as never;

test('only a CEO-headed request from the person\'s phone is a CEO task; one Mac handing work to another never is', () => {
  expect(opsRequestIsCeo(row(phone, OPS_CEO_HEADER + '모든 기기 상황 알려줘'))).toBe(true);
  expect(opsRequestIsCeo(row(phone, '모든 기기 상황 알려줘'))).toBe(false);
  expect(opsRequestIsCeo(row(mac, OPS_CEO_HEADER + '모든 기기 상황 알려줘'))).toBe(false);
});

test('a CEO task\'s worker reads the CEO role and may hand work to other Macs; a plain worker may not', () => {
  const ceo = opsRequestPrompt(row(phone, OPS_CEO_HEADER + '모든 기기 상황 알려줘'));
  const plain = opsRequestPrompt(row(phone, '이 Mac 상황 알려줘'));
  expect(ceo).toContain(CEO_ROLE.summary);
  for (const duty of CEO_ROLE.duties) expect(ceo).toContain(duty);
  expect(plain).not.toContain(CEO_ROLE.summary);
  expect(Buffer.byteLength(ceo, 'utf8')).toBeLessThan(AI_INITIAL_PROMPT_MAX_BYTES);
  expect(isWhatISaidHostEnvelope(ceo)).toBe(true);
  const withCeo = opsWorkerApprovalArgs('claude', true).join(' '), without = opsWorkerApprovalArgs('claude').join(' ');
  for (const tool of OPS_CEO_WORKER_EXTRA_TOOLS) {
    expect(toolNames.has(tool)).toBe(true);
    expect(withCeo).toContain(tool);
    expect(without).not.toContain(tool);
  }
});

test('the iPhone sends the same CEO header the Mac recognises', () => {
  const swift = readFileSync(join(import.meta.dir, '..', 'mobile/ios/App/CommunityActions.swift'), 'utf8');
  const header = swift.match(/static let ceoHeader = "((?:[^"\\]|\\.)*)"/)?.[1]?.replace(/\\n/g, '\n');
  expect(header).toBe(OPS_CEO_HEADER);
});

test('the OPS host starts a phone CEO task as a CEO worker and every other task as a plain one', () => {
  const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  expect(source).toContain("...(origin?.kind==='mobile'&&taskText.startsWith(OPS_CEO_HEADER)?{opsWorker:'ceo' as const}:{}),");
});

import {agentsToZUseMcpLauncherPath, agentsToZUseMcpWindowsCallLauncherScript} from '../src/agentsToZUseMcpLauncher';

test('Windows gets a fixed .cmd call launcher for the CEO skill, while AI configs keep the bundled path', () => {
  expect(agentsToZUseMcpLauncherPath('C:\\Users\\cs', 'win32')).toBe('C:\\Users\\cs/.agentstoz/bin/agentstoz-use-mcp.cmd');
  expect(agentsToZUseMcpWindowsCallLauncherScript('C:\\Program Files\\AgentsToZ 100%\\agentstoz-use-mcp.exe'))
    .toBe('@echo off\r\nrem Generated by AgentsToZ - do not edit. The app rewrites this file.\r\n"C:\\Program Files\\AgentsToZ 100%%\\agentstoz-use-mcp.exe" %*\r\n');
  for (const bad of ['', 'C:\\a"b.exe', 'C:\\a\nb.exe']) expect(agentsToZUseMcpWindowsCallLauncherScript(bad)).toBeNull();
  const server = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  const windows = server.slice(server.indexOf("  if (process.platform === 'win32') {\n    // AI configs keep the bundled path"));
  expect(windows.slice(0, 600)).toContain('return {command: bundled, bundled};');
  expect(windows.slice(0, 600)).toContain('IS_BUNDLED_API_SIDECAR && prepareLauncher');
});
