import {CommunityAccessClientError} from './communityAccessClient';
import {CommunityComponentError,type CommunityComponentFailureReason} from './communityComponentIdentity';
import {CommunityRelayError} from './communityRelayClient';

/**
 * Names the gate that refused a community control call, so a person sees which approval to fix instead of one generic
 * "check enrollment and Cloudflare" line. Every stage here runs before `control-send` writes its ledger row, so a
 * failure classified here was never sent. The text is the only wording for these codes; the app, MCP and voice show
 * what the Mac sends, and the phone says it from its own side (`communityFailureOnPhone`).
 */
export type CommunityControlStage='identity'|'authorization'|'relay'|'directory';

// The sentences live in a module with no imports so the phone surfaces can recognize them (communityControlFailureText.ts).
export {COMMUNITY_CONTROL_FAILURE_CODES,COMMUNITY_CONTROL_FALLBACK_TEXT,COMMUNITY_CONTROL_IDENTITY_TEXT,COMMUNITY_CONTROL_PEER_TEXT,
  communityControlFailureText,communityControlSentences,type CommunityControlTextVariant} from './communityControlFailureText';
import type {CommunityControlTextVariant} from './communityControlFailureText';

const REASON_CODE:Record<CommunityComponentFailureReason,string>={
  'main-unverified':'COMMUNITY_COMPONENT_MAIN_UNVERIFIED','refused':'COMMUNITY_COMPONENT_REFUSED',
  'enrollment-required':'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','local-off':'COMMUNITY_COMPONENT_LOCAL_OFF',
  // Same code as enrollment-required (Phase 1 C7): callers that branch on codes see nothing new; the sentence is the variant's.
  'not-connected':'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED',
  'context-invalid':'COMMUNITY_COMPONENT_CONTEXT_INVALID',
  // Contains IDENTITY_, so it keeps the existing "check this device's enrollment and profile" sentence.
  'identity-changed':'COMMUNITY_COMPONENT_IDENTITY_CHANGED',
  'feature-not-approved':'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED','authorization-mismatch':'COMMUNITY_COMPONENT_NOT_AUTHORIZED',
  // Control is on and answered; its key could not sign (communityComponentIdentity.ts CONTROL_SIGNATURE_REFUSED).
  'screen-locked':'COMMUNITY_COMPONENT_SCREEN_LOCKED','signature-refused':'COMMUNITY_COMPONENT_SIGNATURE_REFUSED',
  // Control is configured but could not read its own registration record, with the screen not locked (R2).
  'store-unreadable':'COMMUNITY_COMPONENT_STORE_UNREADABLE',
};
/**
 * The wording variant a failure carries: a CommunityComponentError refused as `not-connected`, or a transport error that
 * kept it (AuthenticatedCommunityError.variant). Anything else has none, and its code's own sentence stands.
 */
export function communityFailureVariant(error:unknown):CommunityControlTextVariant|undefined{
  if(error instanceof CommunityComponentError)return error.reason==='not-connected'?'not-connected':undefined;
  const variant=error&&typeof error==='object'?(error as {variant?:unknown}).variant:undefined;
  return variant==='not-connected'?variant:undefined;
}
/** Issuer refusals that mean the person has not approved the feature for this Mac (accessRegistry `CAPABILITY_DENIED`). */
const ACCESS_FEATURE_REFUSALS=new Set(['CAPABILITY_DENIED']);
const RELAY_TICKET_REFUSALS=new Set(['INVALID_TICKET','INVALID_NATIVE_PROOF','INVALID_LEASE']);

function accessCode(error:CommunityAccessClientError):string{
  if(error.outcome==='unknown')return 'COMMUNITY_ACCESS_UNAVAILABLE';
  return ACCESS_FEATURE_REFUSALS.has(error.code)?'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED':'COMMUNITY_ACCESS_REFUSED';
}
/** fetch() rejects with a TypeError when the network is down; that is "could not reach", not a refusal. */
const networkFailure=(error:unknown)=>error instanceof TypeError||error instanceof DOMException&&['AbortError','TimeoutError','NetworkError'].includes(error.name);

/**
 * The code for a failure of one pre-send stage, named after the gate that refused. A typed error from a deeper gate keeps
 * its own meaning whichever stage surfaced it (an issuer refusal while minting a relay ticket is still an issuer
 * refusal). The transport wraps it in its own coded error; an already-coded transport error is never re-tagged.
 */
export function communityStageFailureCode(stage:CommunityControlStage,error:unknown):string{
  if(error instanceof CommunityComponentError)return REASON_CODE[error.reason];
  if(error instanceof CommunityAccessClientError)return accessCode(error);
  if(error instanceof CommunityRelayError)return RELAY_TICKET_REFUSALS.has(error.code)?'COMMUNITY_RELAY_TICKET_REFUSED':'COMMUNITY_RELAY_UNREACHABLE';
  if(networkFailure(error))return stage==='relay'?'COMMUNITY_RELAY_UNREACHABLE':'COMMUNITY_ACCESS_UNAVAILABLE';
  switch(stage){
    case 'identity':return 'COMMUNITY_COMPONENT_CONTEXT_INVALID';
    case 'authorization':return 'COMMUNITY_COMPONENT_NOT_AUTHORIZED';
    case 'relay':return 'COMMUNITY_RELAY_UNREACHABLE';
    case 'directory':return 'COMMUNITY_COMPONENT_DIRECTORY_UNAVAILABLE';
  }
}
