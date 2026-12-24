import { createHmac } from 'node:crypto';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';

export const AGENT_MOBILE_CONFIRMATION_PATH = '/api/agentstoz-use/mobile-confirmation';
export const AGENT_MOBILE_CONFIRMATION_INSTANCE_HEADER = 'X-AgentsToZ-Mobile-Confirmation-Instance';
const operations = ['request', 'receipt', 'cancel'] as const;
export type AgentMobileConfirmationRequest = { operation: typeof operations[number]; requestId: string };

export const AGENT_MOBILE_CONFIRMATION_TOOL = {
  name: 'agentstoz_use_mobile_confirmation',
  description: 'Pause a task for AgentsToZ mobile biometric confirmation from any connected agent surface. Use request with a fresh lowercase UUID, tell the person the displayed request code and the exact step awaiting confirmation, then wait for their response. Use receipt with the same ID on this connection, including after a lost response. Only confirmed means a registered user approved that request. Cancel a superseded request. This confirms user presence for the chat step and grants no access, login, or system permissions.',
  inputSchema: { type: 'object', properties: {
    operation: { type: 'string', enum: [...operations] },
    requestId: { type: 'string', format: 'uuid' },
  }, required: ['operation', 'requestId'], additionalProperties: false },
};

export function parseAgentMobileConfirmationRequest(value: unknown): AgentMobileConfirmationRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  return Object.keys(row).length === 2 && operations.includes(row.operation as AgentMobileConfirmationRequest['operation']) &&
    workroomPeerApprovalUuid(row.requestId)
    ? { operation: row.operation as AgentMobileConfirmationRequest['operation'], requestId: row.requestId }
    : null;
}

export function agentMobileConfirmationCaller(hostId: string, instance: unknown, profileToken: string) {
  if (!workroomPeerApprovalFingerprint(instance)) return null;
  const fingerprint = createHmac('sha256', profileToken).update('AgentsToZ agent mobile confirmation caller v1\0')
    .update(instance).digest('hex');
  const connectionId = [
    fingerprint.slice(0, 8), fingerprint.slice(8, 12), '4' + fingerprint.slice(13, 16),
    '8' + fingerprint.slice(17, 20), fingerprint.slice(20, 32),
  ].join('-');
  return { controllerSessionId: connectionId, requesterDeviceId: hostId, requesterKeyFingerprint: fingerprint };
}
