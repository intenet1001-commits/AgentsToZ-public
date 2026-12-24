import {createHash} from 'node:crypto';
import {MANAGED_SESSION_NUMBER} from './mobileManagedIdentity';

/** A session row names the one tool that sends to it. A request ID belongs to the tool that first used it. */
export const MANAGED_SESSION_FOLLOWUP_TOOL = 'agentstoz_use_managed_session_followup';
export const MANAGED_SESSION_ACTION_TOOL = 'agentstoz_use_managed_session_action';
export const MANAGED_SESSION_MESSAGE_TOOL = 'agentstoz_use_managed_session_message';
export const EXTERNAL_PROJECT_SESSIONS_TOOL = 'project_sessions';
export type SessionEffect = 'written' | 'interrupt-requested' | 'not-sent' | 'unknown';
export type ManagedSessionRequestClaim = {
  tool: string; requestId: string; projectId: string; sessionNumber: string; intent: string; effect?: SessionEffect;
};
/** The same operation digests alike whichever tool carries it, so a cross-tool repeat is recognized. */
export function managedSessionRequestIntent(sessionNumber: string, text?: string) {
  const operation = text === undefined ? ['interrupt', sessionNumber] : ['send', sessionNumber, text.replace(/\r\n?/gu, '\n').trim()];
  return createHash('sha256').update(JSON.stringify(operation)).digest('hex');
}

export const MANAGED_SESSION_ACTION_OPERATIONS = ['list', 'status', 'instruct', 'interrupt', 'receipt'] as const;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const managedSessionActionProperties = {
  operation: {type: 'string', enum: MANAGED_SESSION_ACTION_OPERATIONS},
  sessionNumber: {type: 'string', pattern: '^atzs_[a-f0-9]{32}$'},
  requestId: {type: 'string', format: 'uuid'},
  instruction: {type: 'string', minLength: 1, maxLength: 4000},
} as const;

export type ManagedSessionAction = {operation: 'list'}
  | {operation: 'status'; sessionNumber: string}
  | {operation: 'receipt'; requestId: string}
  | {operation: 'interrupt'; sessionNumber: string; requestId: string}
  | {operation: 'instruct'; sessionNumber: string; requestId: string; instruction: string};

export function parseManagedSessionAction(value: unknown): ManagedSessionAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid project session operation.');
  const body = value as Record<string, unknown>;
  const {operation, sessionNumber, requestId, instruction} = body;
  const keys = (...allowed: string[]) => Object.keys(body).length === allowed.length && allowed.every(key => Object.hasOwn(body, key));
  const number = typeof sessionNumber === 'string' && MANAGED_SESSION_NUMBER.test(sessionNumber) ? sessionNumber : null;
  const id = typeof requestId === 'string' && REQUEST_ID.test(requestId) ? requestId.toLowerCase() : null;
  if (operation === 'list' && keys('operation')) return {operation};
  if (operation === 'status' && number && keys('operation', 'sessionNumber')) return {operation, sessionNumber: number};
  if (operation === 'receipt' && id && keys('operation', 'requestId')) return {operation, requestId: id};
  if (operation === 'interrupt' && number && id && keys('operation', 'requestId', 'sessionNumber'))
    return {operation, sessionNumber: number, requestId: id};
  if (operation === 'instruct' && number && id && keys('operation', 'requestId', 'sessionNumber', 'instruction')
    && typeof instruction === 'string' && instruction.trim() && Buffer.byteLength(instruction) <= 4000
    && !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(instruction) && !/^\s*[!\/]/.test(instruction))
    return {operation, sessionNumber: number, requestId: id, instruction};
  throw new TypeError('Use the specified session number, request ID and plain-text instruction.');
}
