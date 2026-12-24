/** Closed, credential-free metadata for the native account vault. */
import {AGENT_SIGN_IN_ORIGINS, exactOrigin, agentVaultSlot, mailVaultSlot} from './accountVault';
import {cliAccountAgent, cliAccountId, type CliAccountAgent} from './cliAccountProtocol';
export const ACCOUNT_VAULT_PATH='/api/agent-runtime/account-vault';
export const MAIL_ACCOUNTS_PATH='/api/agent-runtime/mail-accounts';

export type VaultEntry =
  | {kind:'site'; origin:string; slot:''}
  | {kind:'agent'; origin:string; slot:string; agent:CliAccountAgent; accountId:string}
  | {kind:'mail'; origin:string; slot:string};
/** Validate a bounded, closed payload before it can enter host memory. Native input gets the actual secrets. */
export function parseVaultEntry(value:unknown):VaultEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid vault entry.');
  const v = value as Record<string,unknown>;
  if (Object.keys(v).some(k=>!['kind','origin','agent','accountId','mailAddress'].includes(k))) throw new Error('Invalid vault entry.');
  if (typeof v.origin !== 'string') throw new Error('Invalid vault origin.');
  const origin = exactOrigin(v.origin);
  if (!origin) throw new Error('Invalid vault origin.');
  // An origin hint is not a login URL: path, query and fragment can contain OAuth secrets.
  const parsed = new URL(v.origin);
  if (parsed.pathname!=='/' || parsed.search || parsed.hash) throw new Error('Invalid vault origin.');
  if (v.kind === 'site' && v.agent === undefined && v.accountId === undefined && v.mailAddress === undefined)
    return {kind:'site', origin, slot:''};
  if (v.kind === 'agent' && v.mailAddress === undefined && cliAccountAgent(v.agent) && cliAccountId(v.accountId)) {
    const slot=agentVaultSlot(v.agent,v.accountId);
    if (slot && origin===AGENT_SIGN_IN_ORIGINS[v.agent]) return {kind:'agent',origin,slot,agent:v.agent,accountId:v.accountId};
  }
  if (v.kind === 'mail' && v.agent === undefined && v.accountId === undefined && typeof v.mailAddress === 'string') {
    const slot=mailVaultSlot(v.mailAddress);
    if (slot) return {kind:'mail',origin,slot};
  }
  throw new Error('Invalid vault entry.');
}


export type VaultEntryMcpRequest = {operation:'request-entry'; entry:VaultEntry} | {operation:'status'; requestId:string}
  | {operation:'request-login';agent:CliAccountAgent;accountId:string;mailAddress?:string}
  | {operation:'credential-fill'|'mail-code';grantId:string};
/** No secret-bearing or unrecognized argument can cross the MCP or sidecar boundary. */
export function parseVaultEntryMcpRequest(value:unknown):VaultEntryMcpRequest {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Invalid vault request.');
  const v=value as Record<string,unknown>;
  if (v.operation==='status') {
    if (Object.keys(v).some(k=>!['operation','requestId'].includes(k)) || typeof v.requestId!=='string' || !/^[a-f0-9]{64}$/.test(v.requestId)) throw new Error('Invalid vault request.');
    return {operation:'status',requestId:v.requestId};
  }
  if (v.operation==='request-login') {
    if (Object.keys(v).some(k=>!['operation','agent','accountId','mailAddress'].includes(k)) || !cliAccountAgent(v.agent) || !cliAccountId(v.accountId)) throw new Error('Invalid vault request.');
    if (v.mailAddress!==undefined && (typeof v.mailAddress!=='string' || !mailVaultSlot(v.mailAddress) || mailVaultSlot(v.mailAddress)!==`mail:${v.mailAddress}`)) throw new Error('Invalid vault request.');
    return {operation:'request-login',agent:v.agent,accountId:v.accountId,...(typeof v.mailAddress==='string'?{mailAddress:v.mailAddress}:{})};
  }
  if (v.operation==='credential-fill'||v.operation==='mail-code') {
    if (Object.keys(v).some(k=>!['operation','grantId'].includes(k)) || typeof v.grantId!=='string' || !/^[a-f0-9]{64}$/.test(v.grantId)) throw new Error('Invalid vault request.');
    return {operation:v.operation,grantId:v.grantId};
  }
  if (v.operation!=='request-entry' || Object.keys(v).some(k=>!['operation','kind','originHint','agent','accountId','mailAddress'].includes(k)) || typeof v.originHint!=='string' || v.originHint.length>500) throw new Error('Invalid vault request.');
  const entry=parseVaultEntry({kind:v.kind,origin:v.originHint,...(v.agent!==undefined?{agent:v.agent}:{}),...(v.accountId!==undefined?{accountId:v.accountId}:{}),...(v.mailAddress!==undefined?{mailAddress:v.mailAddress}:{})});
  return {operation:'request-entry',entry};
}
