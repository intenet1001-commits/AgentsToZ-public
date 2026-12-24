export const TOOL_SETUP_PATH = '/api/agent-runtime/helpdesk-tool-setup';
export const TOOL_SETUP_WINDOW = 'helpdesk-tool-setup';
export const TOOL_SETUP_TOOL = 'gemini-live';
export const GITHUB_BROWSER_HOME = 'https://github.com/';

export function isGitHubSignInAddress(address: string): boolean {
  try {
    const url = new URL(address);
    return url.origin === 'https://github.com' && !url.username && !url.password
      && /^\/(?:login|signup|session|sessions)(?:\/|$)/.test(url.pathname);
  } catch {
    return false;
  }
}

const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;

type SetupTool = typeof TOOL_SETUP_TOOL | 'mailboxes' | 'github-browser';
export type ToolSetupRequest =
  | {operation: 'start'; requestId: string; tool?: SetupTool}
  | {operation: 'status' | 'cancel'; requestId: string};
export type ToolSetupReceipt = {
  requestId: string;
  tool: SetupTool;
  source: 'helpdesk' | 'mcp';
  state: 'pending' | 'saving' | 'saved' | 'connected' | 'opening' | 'opened' | 'open-unconfirmed' | 'cancelled' | 'expired';
  connectedCount?: number;
  expiresAt: number;
};

export function parseToolSetupRequest(value: unknown): ToolSetupRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('도구 연결 요청을 확인하세요.');
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).some(key => key !== 'operation' && key !== 'requestId' && key !== 'tool')
    || (fields.operation !== 'start' && fields.operation !== 'status' && fields.operation !== 'cancel')
    || typeof fields.requestId !== 'string' || !REQUEST_ID.test(fields.requestId)) {
    throw Error('도구 연결 요청의 작업과 ID를 확인하세요.');
  }
  const {operation, requestId, tool} = fields;
  if (tool === undefined) return {operation, requestId};
  if (operation !== 'start' || (tool !== TOOL_SETUP_TOOL && tool !== 'mailboxes' && tool !== 'github-browser')) {
    throw Error('시작할 설정을 확인하세요.');
  }
  return {operation, requestId, tool};
}
