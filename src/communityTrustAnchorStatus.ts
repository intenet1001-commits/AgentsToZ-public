import {anchorDigest,fingerprint,parseAnchor,type CommunityAnchor} from './communityTrustAnchor';
import {localManagedJson} from './localManagedJson';

/**
 * Phase 1 C6: what the sidecar reads of AgentsToZ Control's runtime community anchor, and the one change it may ask for.
 * `community-anchor-status` only reads; `community-anchor-propose` only opens a proposal that waits in Control's own review
 * window for the person's Touch ID or Watch. Nothing here confirms, resets or clears an anchor: no such operation exists on
 * any channel (src-tauri/src/computer_use_bridge.rs, `community_anchor_request`).
 *
 * Every answer is parsed with exact key sets. Anything that is not exactly an answer is `supported:null` (could not tell);
 * an older Control, which decodes neither operation, answers `invalid-request` and is `supported:false`.
 */
export const COMMUNITY_ANCHOR_PROTOCOL_VERSION=1;
export const COMMUNITY_ANCHOR_ROUTE='/api/agent-runtime/community-anchor';
export type CommunityAnchorMode='sealed'|'runtime'|'none'|'malformed';
export type CommunityAnchorStatusState='not-read'|'absent'|'provisional'|'active'|'cleared'|'unavailable';
export type CommunityAnchorProposalState='pending'|'confirmed'|'declined'|'expired';
/**
 * `digest` is the proposed anchor's own (its `fingerprint` is that digest's check code). A pending proposal may be someone
 * else's: a caller shows the person only the code it computed from its own anchor and its own propose answer
 * (`communityAnchorProposeAnswer`), never this summary's code for an anchor it did not send (security review 2026-11-10).
 */
export type CommunityAnchorProposalSummary=Readonly<{proposalId:string;state:CommunityAnchorProposalState;digest:string;fingerprint:string;expiresAt:number}>;
export type CommunityAnchorStatus=Readonly<{mode:CommunityAnchorMode;state:CommunityAnchorStatusState;anchor:CommunityAnchor|null;digest:string|null;
  fingerprint:string|null;generation:number;adoption:number;pinned:boolean;proposal:CommunityAnchorProposalSummary|null;proposalsLeft:number}>;
/** `supported:false`: an older Control without anchor operations. `supported:null`: no answer that could be read. */
export type CommunityAnchorStatusAnswer=Readonly<{supported:true;status:CommunityAnchorStatus}>|Readonly<{supported:false}>|Readonly<{supported:null}>;
export const COMMUNITY_ANCHOR_REFUSALS=['community-anchor-sealed','community-anchor-unsupported','community-anchor-invalid','community-anchor-unavailable',
  'community-anchor-mismatch','community-anchor-pending','community-anchor-rate-limited'] as const;
export type CommunityAnchorRefusal=typeof COMMUNITY_ANCHOR_REFUSALS[number];
export type CommunityAnchorProposed=Readonly<{state:'pending';proposalId:string;fingerprint:string;expiresAt:number}>|Readonly<{state:'already-confirmed';fingerprint:string}>;
export type CommunityAnchorProposeAnswer=Readonly<{supported:true;proposed:CommunityAnchorProposed}>|Readonly<{supported:true;refused:CommunityAnchorRefusal}>
  |Readonly<{supported:false}>|Readonly<{supported:null}>;
export type CommunityAnchorLink={readonly verifiedMain:boolean;request(value:Record<string,unknown>):Promise<Record<string,unknown>>};

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FINGERPRINT=/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/;
const HEX64=/^[0-9a-f]{64}$/;
const MODES:readonly string[]=['sealed','runtime','none','malformed'];
const RUNTIME_STATES:readonly string[]=['absent','provisional','active','cleared','unavailable'];
const PROPOSAL_STATES:readonly string[]=['pending','confirmed','declined','expired'];
const UNKNOWN=Object.freeze({supported:null}),UNSUPPORTED=Object.freeze({supported:false});
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const exactly=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>plain(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const counter=(value:unknown,max=Number.MAX_SAFE_INTEGER):value is number=>Number.isSafeInteger(value)&&(value as number)>=0&&(value as number)<=max;
const anchorOf=(value:unknown):CommunityAnchor|null=>{try{return parseAnchor(value);}catch{return null;}};

/** Control's own refusal of an operation it does not know (an older Control). The Rust bridge's refusals carry no `halted`. */
function olderControl(reply:Record<string,unknown>):boolean{
  return exactly(reply,['success','code','notDispatched','halted'])&&reply.success===false&&reply.code==='invalid-request'&&reply.notDispatched===true&&reply.halted===false;
}
function proposalSummary(value:unknown):CommunityAnchorProposalSummary|null|undefined{
  if(value===null)return null;
  if(!exactly(value,['proposalId','state','digest','fingerprint','expiresAt'])||typeof value.proposalId!=='string'||!UUID.test(value.proposalId)
    ||typeof value.state!=='string'||!PROPOSAL_STATES.includes(value.state)||typeof value.digest!=='string'||!HEX64.test(value.digest)
    ||typeof value.fingerprint!=='string'||!FINGERPRINT.test(value.fingerprint)||value.fingerprint!==fingerprint(value.digest)
    ||!counter(value.expiresAt))return undefined;
  return Object.freeze({proposalId:value.proposalId,state:value.state as CommunityAnchorProposalState,digest:value.digest,fingerprint:value.fingerprint,expiresAt:value.expiresAt});
}

/** `community-anchor-status` as Control answers it (CommunityAnchorBook.status), or `undefined` for anything else. */
export function parseCommunityAnchorStatus(reply:unknown):CommunityAnchorStatus|undefined{
  if(!exactly(reply,['success','halted','anchorProtocolVersion','mode','state','anchor','digest','fingerprint','generation','adoption','pinned','proposal','proposalsLeft'])
    ||reply.success!==true||reply.halted!==false||reply.anchorProtocolVersion!==COMMUNITY_ANCHOR_PROTOCOL_VERSION
    ||typeof reply.mode!=='string'||!MODES.includes(reply.mode)||typeof reply.state!=='string'||typeof reply.pinned!=='boolean'
    ||!counter(reply.generation)||!counter(reply.adoption)||!counter(reply.proposalsLeft,3))return undefined;
  const proposal=proposalSummary(reply.proposal);
  if(proposal===undefined)return undefined;
  if(reply.mode!=='runtime'){
    // A sealed, unmarked or malformed build reads nothing and says so with empty values.
    if(reply.state!=='not-read'||reply.anchor!==null||reply.digest!==null||reply.fingerprint!==null||reply.generation!==0||reply.adoption!==0
      ||reply.pinned||proposal!==null||reply.proposalsLeft!==0)return undefined;
  }else if(!RUNTIME_STATES.includes(reply.state))return undefined;
  let anchor:CommunityAnchor|null=null;
  if(reply.anchor!==null||reply.digest!==null||reply.fingerprint!==null){
    // Only a provisional or active record names an anchor, and its digest and check code are that anchor's own.
    anchor=anchorOf(reply.anchor);
    if(!anchor||(reply.state!=='provisional'&&reply.state!=='active')||typeof reply.digest!=='string'||!HEX64.test(reply.digest)
      ||reply.digest!==anchorDigest(anchor)||reply.fingerprint!==fingerprint(reply.digest))return undefined;
  }else if(reply.state==='provisional'||reply.state==='active'||reply.pinned)return undefined;
  if(reply.state==='absent'&&(reply.generation!==0||reply.adoption!==0))return undefined;
  return Object.freeze({mode:reply.mode as CommunityAnchorMode,state:reply.state as CommunityAnchorStatusState,anchor,digest:reply.digest as string|null,
    fingerprint:reply.fingerprint as string|null,generation:reply.generation,adoption:reply.adoption,pinned:reply.pinned,proposal,proposalsLeft:reply.proposalsLeft});
}
export function communityAnchorStatusAnswer(reply:unknown):CommunityAnchorStatusAnswer{
  const status=parseCommunityAnchorStatus(reply);
  if(status)return Object.freeze({supported:true,status});
  return plain(reply)&&olderControl(reply)?UNSUPPORTED:UNKNOWN;
}

/**
 * `community-anchor-propose` as Control answers it for this proposal and anchor. A pending answer must name the proposal
 * that was sent and the requested anchor's check code; anything else could not be read.
 */
export function communityAnchorProposeAnswer(reply:unknown,sent:{proposalId:string;anchor:CommunityAnchor}):CommunityAnchorProposeAnswer{
  if(!plain(reply))return UNKNOWN;
  const expected=fingerprint(anchorDigest(sent.anchor));
  if(reply.success===true&&reply.halted===false){
    if(exactly(reply,['success','halted','state','proposalId','fingerprint','expiresAt'])&&reply.state==='pending'&&reply.proposalId===sent.proposalId
      &&reply.fingerprint===expected&&counter(reply.expiresAt))
      return Object.freeze({supported:true,proposed:Object.freeze({state:'pending',proposalId:sent.proposalId,fingerprint:expected,expiresAt:reply.expiresAt})});
    if(exactly(reply,['success','halted','state','fingerprint'])&&reply.state==='already-confirmed'&&reply.fingerprint===expected)
      return Object.freeze({supported:true,proposed:Object.freeze({state:'already-confirmed',fingerprint:expected})});
    return UNKNOWN;
  }
  if(olderControl(reply))return UNSUPPORTED;
  if(exactly(reply,['success','code','notDispatched','halted'])&&reply.success===false&&reply.notDispatched===true&&reply.halted===false
    &&(COMMUNITY_ANCHOR_REFUSALS as readonly unknown[]).includes(reply.code))return Object.freeze({supported:true,refused:reply.code as CommunityAnchorRefusal});
  return UNKNOWN;
}

/** One status read over the verified Main link. A failed or unverified link is `supported:null`. */
export async function readCommunityAnchorStatus(link:CommunityAnchorLink|null|undefined):Promise<CommunityAnchorStatusAnswer>{
  if(!link?.verifiedMain)return UNKNOWN;
  try{const reply=await link.request({operation:'community-anchor-status'});return link.verifiedMain?communityAnchorStatusAnswer(reply):UNKNOWN;}
  catch{return UNKNOWN;}
}
export async function proposeCommunityAnchor(link:CommunityAnchorLink|null|undefined,proposalId:string,anchor:CommunityAnchor):Promise<CommunityAnchorProposeAnswer>{
  if(!link?.verifiedMain)return UNKNOWN;
  try{
    const reply=await link.request({operation:'community-anchor-propose',proposalId,anchor:{origin:anchor.origin,issuerPublicKey:anchor.issuerPublicKey,profileId:anchor.profileId}});
    return link.verifiedMain?communityAnchorProposeAnswer(reply,{proposalId,anchor}):UNKNOWN;
  }catch{return UNKNOWN;}
}

export type CommunityAnchorRouteRequest=Readonly<{action:'status'}>|Readonly<{action:'propose';proposalId:string;anchor:CommunityAnchor}>;
/** POST COMMUNITY_ANCHOR_ROUTE bodies: `{action:"status"}` or `{action:"propose",proposalId,anchor}`, nothing else. */
export function parseCommunityAnchorRouteRequest(body:unknown):CommunityAnchorRouteRequest|null{
  if(exactly(body,['action'])&&body.action==='status')return Object.freeze({action:'status'});
  if(!exactly(body,['action','proposalId','anchor'])||body.action!=='propose'||typeof body.proposalId!=='string'||!UUID.test(body.proposalId))return null;
  // The same rule the build seal uses (scripts/communityBuildConfig.ts), so a proposal can name only what a seal could.
  const anchor=anchorOf(body.anchor);
  return anchor?Object.freeze({action:'propose',proposalId:body.proposalId,anchor}):null;
}
/** The route's answer: 400 for a body that is not exactly one of the two, otherwise 200 with what Control said. */
export async function communityAnchorRoute(body:unknown,link:CommunityAnchorLink|null|undefined):Promise<{status:number;body:Record<string,unknown>}>{
  const request=parseCommunityAnchorRouteRequest(body);
  if(!request)return {status:400,body:{success:false,code:'COMMUNITY_ANCHOR_REQUEST_INVALID'}};
  const answer=request.action==='status'?await readCommunityAnchorStatus(link):await proposeCommunityAnchor(link,request.proposalId,request.anchor);
  return {status:200,body:{success:true,...answer}};
}
/**
 * POST COMMUNITY_ANCHOR_ROUTE (agent-runtime management capability only, empty search; api-server
 * isAllowedAgentRuntimeManagementRoute). `link` is the inherited, verified Main link (inheritedComputerUseMainLink).
 */
export async function handleCommunityAnchorRequest(request:Request,link:CommunityAnchorLink|null|undefined,authorized:boolean):Promise<Response>{
  const headers={'Cache-Control':'private, no-store'};
  if(!authorized)return Response.json({success:false,code:'COMMUNITY_ANCHOR_FORBIDDEN'},{status:403,headers});
  let body:unknown;
  try{body=await localManagedJson(request,2048);}catch{return Response.json({success:false,code:'COMMUNITY_ANCHOR_REQUEST_INVALID'},{status:400,headers});}
  const answer=await communityAnchorRoute(body,link);
  return Response.json(answer.body,{status:answer.status,headers});
}
