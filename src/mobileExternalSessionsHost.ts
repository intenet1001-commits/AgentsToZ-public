import {isAbsolute,relative} from 'node:path';
import {visibleContextSessions} from './contextSessionVisibility';
import type {ContextSession} from './contextSessionMemoryPath';
import {isScreenViewerFingerprint,MOBILE_EXTERNAL_SESSION_LIMIT,MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION,MOBILE_EXTERNAL_SESSION_REF_TTL_MS,MOBILE_EXTERNAL_SESSION_SURFACES,normalizeMobileExternalSessionFocus,normalizeMobileExternalSessionTargets,normalizeMobileExternalSessions,type MobileExternalSession,type MobileExternalSessionFocus,type MobileExternalSessionFocusCode,type MobileExternalSessionTarget,type MobileExternalSessionTargets,type MobileExternalSessions} from './mobileExternalSessions';

export interface MobileExternalInventory {targetId:string;targets:readonly {targetId:string;cwd:string}[];sessions:readonly ContextSession[];captureInstalled:boolean;codexCaptureAvailable:boolean;canonical:(path:string)=>string|null}
interface Selected {session:ContextSession;row:MobileExternalSession}

/** The one ownership rule for both the list and the open: a session belongs to the most specific registered project
 *  containing its canonical cwd, never to a parent, a sibling or an ambiguous duplicate registration. */
function selectMobileExternalSessions(input:MobileExternalInventory):Selected[] {
  // Missing a nested registration must not make its parent's scope appear broader.
  const targets=input.targets.map(t=>{let cwd:string|null=null;try{cwd=input.canonical(t.cwd);}catch{}if(!cwd||!isAbsolute(cwd))throw Error('등록된 프로젝트 경로를 확인하지 못했습니다.');return {targetId:t.targetId,cwd};});
  const requested=targets.filter(t=>t.targetId===input.targetId);
  if(requested.length!==1)throw Error('승인한 프로젝트의 현재 위치를 확인하지 못했습니다.');
  const within=(root:string,path:string)=>{const r=relative(root,path);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('../')&&!r.startsWith('..\\'));};
  const rows:Selected[]=[];
  for(const session of visibleContextSessions(input.sessions)){
    if(session.workroomSessionId||!['claude','codex'].includes(session.sourceAgent)||typeof session.cwd!=='string'||!isAbsolute(session.cwd)||!Number.isFinite(session.ageMs)||session.ageMs<0||session.ageMs>=6*60*60_000)continue;
    let cwd:string|null=null;try{cwd=input.canonical(session.cwd);}catch{}if(!cwd)continue;
    const owners=targets.filter(t=>within(t.cwd,cwd)).sort((a,b)=>b.cwd.length-a.cwd.length);
    // A nested registered project wins; an ambiguous target is never assigned by guess.
    if(!owners.length||owners[0]!.targetId!==input.targetId||owners[1]?.cwd.length===owners[0]!.cwd.length)continue;
    const surface=MOBILE_EXTERNAL_SESSION_SURFACES.includes(session.surfaceKind as MobileExternalSession['surface'])?session.surfaceKind as MobileExternalSession['surface']:'unknown';
    rows.push({session,row:{agent:session.sourceAgent as MobileExternalSession['agent'],surface,presence:session.surfacePresence==='live'?'live':'recent',ageSeconds:Math.floor(session.ageMs/1000)}});
    if(rows.length>=MOBILE_EXTERNAL_SESSION_LIMIT)break;
  }
  return rows;
}

/** The host supplies fresh canonical registry targets and the exact already-authorized target. */
export function projectMobileExternalSessions(input:MobileExternalInventory):MobileExternalSessions {
  return normalizeMobileExternalSessions({rows:selectMobileExternalSessions(input).map(s=>s.row),captureInstalled:input.captureInstalled,codexCaptureAvailable:input.codexCaptureAvailable});
}

/** Only these navigation kinds re-verify the session's own window right before switching (cmux `identify`, Orca's
 *  persisted pane binding + live terminal, ChatGPT's recorded thread). An Orca floating workspace, Agent View or an app
 *  launch is never "the session's window" and is not offered. */
const EXACT_NAVIGATION_KINDS=new Set(['cmux-surface','orca-worktree-terminal','chatgpt-thread']);
export const SESSION_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function exactness(session:ContextSession):MobileExternalSessionTarget['unavailable'] {
  const nav=session.navigation;
  if(!nav||!nav.available||!nav.kind)return 'unsupported';
  if(nav.kind==='claude-agent-view')return 'no-window';
  if(!nav.exact||!EXACT_NAVIGATION_KINDS.has(nav.kind))return 'not-exact';
  return SESSION_ID.test(session.sessionId)?null:'unsupported';
}

/** What the existing Mac-local navigation answers (`/api/context-sessions/navigate`). */
export interface ContextFocusOutcome {success:boolean;code?:string;exact?:boolean}
const FOCUS_CODE:Record<string,MobileExternalSessionFocusCode>={
  CMUX_TARGET_STALE:'target-stale',CMUX_TARGET_UNVERIFIED:'target-stale',CMUX_TARGET_UNAVAILABLE:'target-stale',ORCA_TARGET_STALE:'target-stale',ORCA_TARGET_UNAVAILABLE:'target-stale',
  CLAUDE_SESSION_UNAVAILABLE:'session-ended',CODEX_SESSION_UNAVAILABLE:'session-ended',
  CMUX_NOT_INSTALLED:'app-unavailable',CMUX_NOT_READY:'app-unavailable',ORCA_NOT_INSTALLED:'app-unavailable',ORCA_NOT_READY:'app-unavailable',
  // A phone press switches only inside an app that is already running (api-server `existingWindowOnly`).
  CMUX_NOT_RUNNING:'app-unavailable',ORCA_NOT_RUNNING:'app-unavailable',CODEX_APP_NOT_RUNNING:'app-unavailable',
  SESSION_FOCUS_REVOKED:'focus-failed',SESSION_NAVIGATION_UNSUPPORTED:'not-exact',CHATGPT_THREAD_NAVIGATION_UNSUPPORTED:'not-exact',
};

interface Ref {owner:string;targetId:string;sessionId:string;agent:'claude'|'codex';surface:MobileExternalSession['surface'];expiresAt:number}
interface Receipt {targetId:string;ref:string;result:Promise<MobileExternalSessionFocus>;settledAt:number|null;epoch:number;viewer?:Promise<string|null>}
const REF_LIMIT=256,RECEIPT_LIMIT=256,RECEIPT_TTL_MS=15*60_000;

/** Openable rows and the single open for them. A ref is bound to the phone owner, the approved project and one
 *  provider session; an open re-reads the inventory, re-applies the ownership rule, and lets the Mac-local navigation
 *  re-verify the window. Only an outcome that says `exact` counts as opened. A requestId answers once: a retry of the
 *  same request returns its receipt and never switches windows twice. */
export function createMobileExternalSessionFocusHost(deps:{
  inventory(targetId:string):Promise<MobileExternalInventory>;
  navigate(sessionId:string,agent:'claude'|'codex',allowed?:()=>boolean):Promise<ContextFocusOutcome>;
  screenFingerprint?():Promise<string|null>;
  now?():number;
  mint?():string;
}) {
  const now=deps.now??Date.now;
  const mint=deps.mint??(()=>'xs_'+[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join(''));
  let focusEpoch=0, focusing=false;
  const refs=new Map<string,Ref>(),receipts=new Map<string,Receipt>();
  const prune=()=>{
    const t=now();
    for(const [k,r] of refs)if(r.expiresAt<=t)refs.delete(k);
    for(const [k,r] of receipts)if(r.settledAt!==null&&t-r.settledAt>=RECEIPT_TTL_MS)receipts.delete(k);
  };
  const open=async(owner:string,targetId:string,ref:string,beginFocus:()=>void,allowed?:()=>boolean):Promise<MobileExternalSessionFocus>=>{
    const refused=(code:MobileExternalSessionFocusCode)=>normalizeMobileExternalSessionFocus({status:'refused',code});
    const bound=refs.get(ref);
    if(!bound||bound.owner!==owner||bound.targetId!==targetId||bound.expiresAt<=now())return refused('ref-expired');
    // Fresh evidence, never the list's: the session may have ended, moved projects, or changed surface since.
    const fresh=selectMobileExternalSessions(await deps.inventory(targetId));
    const same=fresh.filter(s=>s.session.sessionId===bound.sessionId&&s.session.sourceAgent===bound.agent);
    if(!same.length){
      // Observed for another project now (or aged out) — the approved project no longer owns it.
      return refused('session-ended');
    }
    if(same.length!==1||same[0]!.row.surface!==bound.surface)return refused('session-moved');
    if(exactness(same[0]!.session)!==null)return refused('not-exact');
    if(allowed&&!allowed())throw Error(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION);
    if(refs.get(ref)!==bound||bound.expiresAt<=now())return refused('ref-expired');
    let outcome:ContextFocusOutcome;
    if(focusing)return refused('focus-failed');
    focusing=true;
    beginFocus();
    try{outcome=await deps.navigate(bound.sessionId,bound.agent,allowed);}
    catch{return refused('focus-failed');}
    finally{focusing=false;}
    if(!outcome.success)return refused(FOCUS_CODE[outcome.code??'']??'focus-failed');
    // A success that only opened an app or a workspace is not this session's window.
    if(outcome.exact!==true)return refused('not-exact');
    return normalizeMobileExternalSessionFocus({status:'focused',agent:bound.agent,surface:bound.surface});
  };
  return {
    async targets(owner:string,targetId:string):Promise<MobileExternalSessionTargets>{
      const input=await deps.inventory(targetId);
      const selected=selectMobileExternalSessions(input);
      prune();
      // A new list replaces this phone's earlier refs for the project: only what the person is looking at can open.
      for(const [k,r] of refs)if(r.owner===owner&&r.targetId===targetId)refs.delete(k);
      const rows:MobileExternalSessionTarget[]=selected.map(({session,row})=>{
        const unavailable=exactness(session);
        if(unavailable!==null||refs.size>=REF_LIMIT)return {...row,ref:null,unavailable:unavailable??'unsupported'};
        let ref=mint();while(refs.has(ref))ref=mint();
        refs.set(ref,{owner,targetId,sessionId:session.sessionId,agent:row.agent,surface:row.surface,expiresAt:now()+MOBILE_EXTERNAL_SESSION_REF_TTL_MS});
        return {...row,ref,unavailable:null};
      });
      return normalizeMobileExternalSessionTargets({rows,captureInstalled:input.captureInstalled,codexCaptureAvailable:input.codexCaptureAvailable});
    },
    async viewer(owner:string,targetId:string,focusRequestId:string,allowed:()=>boolean):Promise<string|null>{
      const receipt=receipts.get(`${owner}\u0000${focusRequestId}`);
      const current=()=>allowed()&&receipt&&receipt.targetId===targetId&&receipt.epoch!==0&&receipt.epoch===focusEpoch&&receipt.settledAt!==null&&now()-receipt.settledAt<=30_000;
      if(!current()||!receipt||!deps.screenFingerprint||(await receipt.result).status!=='focused'||!current())return null;
      receipt.viewer??=deps.screenFingerprint().then(value=>isScreenViewerFingerprint(value)?value:null,()=>null);
      const fingerprint=await receipt.viewer;
      return current()?fingerprint:null;
    },
    async focus(owner:string,targetId:string,ref:string,requestId:string,allowed?:()=>boolean):Promise<MobileExternalSessionFocus>{
      prune();
      const key=`${owner}\u0000${requestId}`,prior=receipts.get(key);
      if(prior)return prior.targetId===targetId&&prior.ref===ref?prior.result:normalizeMobileExternalSessionFocus({status:'refused',code:'request-reused'});
      // Keeping the receipt until its retention window ends prevents eviction from replaying a live ref.
      if(receipts.size>=RECEIPT_LIMIT)throw Error('Mac이 처리 중인 창 열기 요청이 많습니다. 잠시 후 다시 시도하세요.');
      let epoch=0;
      const result=open(owner,targetId,ref,()=>{epoch=++focusEpoch;},allowed);
      const receipt:Receipt={targetId,ref,result,settledAt:null,get epoch(){return epoch;}};
      receipts.set(key,receipt);
      // A thrown inventory error (registry changed, project unbound) is not a receipt: the open did not happen.
      receipt.result.then(()=>{receipt.settledAt=now();},()=>{receipts.delete(key);});
      return receipt.result;
    },
  };
}
