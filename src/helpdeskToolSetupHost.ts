import {parseGeminiVoiceSettingsRequest, type GeminiVoiceSettingsStatus} from './geminiVoiceSettings';
import {parseToolSetupRequest, TOOL_SETUP_TOOL, type ToolSetupReceipt, type ToolSetupRequest} from './helpdeskToolSetup';

type ReceiptRow = {owner: string; receipt: ToolSetupReceipt};
const PENDING_TTL = 10 * 60_000;
const MAIL_PENDING_TTL = 30 * 60_000;
const RECEIPT_TTL = 60 * 60_000;
const MAX_RECEIPTS = 128;

/** Requests carry intent only. Only the dedicated local window can deliver a key. */
export class HelpdeskToolSetupHost {
  private rows = new Map<string, ReceiptRow>();

  constructor(private vault: {
    status(): GeminiVoiceSettingsStatus;
    perform(request: {operation: 'save'; apiKey: string; model: string}): Promise<GeminiVoiceSettingsStatus>;
  }, private now = Date.now) {}

  private reap() {
    const now = this.now();
    for (const [id, {receipt}] of this.rows) {
      if (receipt.state === 'pending' && receipt.expiresAt <= now) receipt.state = 'expired';
      if (receipt.state === 'opening' && receipt.expiresAt <= now) receipt.state = 'open-unconfirmed';
      if (receipt.state !== 'saving' && receipt.expiresAt + RECEIPT_TTL <= now) this.rows.delete(id);
    }
  }

  private active() {
    return [...this.rows.values()].find(({receipt}) => receipt.state === 'pending' || receipt.state === 'saving' || receipt.state === 'opening');
  }

  request(input: ToolSetupRequest, source: ToolSetupReceipt['source'], owner: string): ToolSetupReceipt {
    const request = parseToolSetupRequest(input);
    const {operation, requestId} = request;
    const tool = operation === 'start' ? request.tool ?? TOOL_SETUP_TOOL : undefined;
    this.reap();
    const old = this.rows.get(requestId);
    if (old) {
      if (old.owner !== owner) throw Error('이 요청을 시작한 연결에서 결과를 확인하세요.');
      if (tool && old.receipt.tool !== tool) throw Error('같은 요청 ID로 다른 설정을 시작할 수 없습니다.');
      if (operation === 'cancel' && old.receipt.state === 'pending') old.receipt.state = 'cancelled';
      return {...old.receipt};
    }
    if (operation !== 'start') throw Error('도구 연결 요청을 찾지 못했습니다.');
    if (!this.vault.status().supported) throw Error('도구 연결은 설치된 아젠투지 앱에서 진행해 주세요.');
    if (this.active()) throw Error('열려 있는 도구 연결을 먼저 마쳐 주세요.');
    if (this.rows.size >= MAX_RECEIPTS) throw Error('도구 연결 요청이 많습니다. 잠시 뒤 다시 시도해 주세요.');
    const receipt: ToolSetupReceipt = {requestId, tool: tool ?? TOOL_SETUP_TOOL, source, state: 'pending', expiresAt: this.now() + (tool === 'mailboxes' ? MAIL_PENDING_TTL : PENDING_TTL)};
    this.rows.set(requestId, {owner, receipt});
    return {...receipt};
  }

  pending() {
    this.reap();
    const row = this.active();
    return row ? {...row.receipt} : null;
  }

  githubBrowser(input: Record<string, unknown>): ToolSetupReceipt | null {
    this.reap();
    const {operation, requestId} = input;
    if (Object.keys(input).length !== 2 || typeof requestId !== 'string'
      || (operation !== 'github-claim' && operation !== 'github-opened' && operation !== 'github-unconfirmed')) {
      throw Error('GitHub 브라우저 요청을 확인하세요.');
    }
    const receipt = this.rows.get(requestId)?.receipt;
    if (!receipt || receipt.tool !== 'github-browser') throw Error('GitHub 브라우저 요청을 찾지 못했습니다.');
    if (operation === 'github-claim') {
      if (receipt.state !== 'pending') return null;
      receipt.state = 'opening';
    } else if (receipt.state === 'opening') {
      receipt.state = operation === 'github-opened' ? 'opened' : 'open-unconfirmed';
    }
    return {...receipt};
  }

  mail(input: Record<string, unknown>): ToolSetupReceipt {
    this.reap();
    const {operation, requestId, connectedCount} = input;
    const row = typeof requestId === 'string' ? this.rows.get(requestId) : undefined;
    if (!row || row.receipt.tool !== 'mailboxes') throw Error('메일함 등록 요청을 찾지 못했습니다.');
    if (operation === 'mail-cancel' && Object.keys(input).length === 2) {
      if (row.receipt.state === 'pending') row.receipt.state = 'cancelled';
    } else if (operation === 'mail-connected' && Object.keys(input).length === 3
      && typeof connectedCount === 'number' && Number.isInteger(connectedCount) && connectedCount >= 1 && connectedCount <= 12) {
      if (row.receipt.state === 'pending') {
        row.receipt.state = 'connected';
        row.receipt.connectedCount = connectedCount;
      }
    } else if (operation !== 'mail-status' || Object.keys(input).length !== 2) {
      throw Error('메일함 등록 결과를 확인하세요.');
    }
    return {...row.receipt};
  }

  async window(input: unknown): Promise<ToolSetupReceipt | null> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('입력창 요청을 확인하세요.');
    const v = input as Record<string, unknown>;
    if (v.operation === 'prompt' && Object.keys(v).length === 1) {
      const setup = this.pending();
      return setup?.tool === TOOL_SETUP_TOOL ? setup : null;
    }
    if (v.operation === 'dismiss' && Object.keys(v).length === 2 && typeof v.requestId === 'string') {
      this.reap();
      const row = this.rows.get(v.requestId);
      if (!row || row.receipt.tool !== TOOL_SETUP_TOOL) return null;
      if (row.receipt.state === 'pending') row.receipt.state = 'cancelled';
      return {...row.receipt};
    }
    if (v.operation !== 'save' || typeof v.requestId !== 'string'
      || Object.keys(v).some(key => !['operation', 'apiKey', 'requestId'].includes(key))) throw Error('입력창 요청을 확인하세요.');
    this.reap();
    const row = this.rows.get(v.requestId);
    if (!row || row.receipt.tool !== TOOL_SETUP_TOOL || row.receipt.state !== 'pending') throw Error('입력 요청이 종료됐습니다. 새로 열어 주세요.');
    const request = parseGeminiVoiceSettingsRequest({operation: 'save', model: this.vault.status().model, apiKey: v.apiKey});
    if (request.operation !== 'save') throw Error('키 저장 요청을 확인하세요.');
    row.receipt.state = 'saving';
    try {
      const saved = await this.vault.perform(request);
      if (!saved.configured || !this.vault.status().configured) throw Error('저장 상태를 확인하지 못했습니다.');
      row.receipt.state = 'saved';
      return {...row.receipt};
    } catch {
      row.receipt.state = row.receipt.expiresAt > this.now() ? 'pending' : 'expired';
      throw Error('키 저장 결과를 확인하지 못했습니다. 아젠투지의 음성 설정을 확인해 주세요.');
    }
  }
}
