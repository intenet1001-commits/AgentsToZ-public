import type {DesktopEffortMode} from './workroomEffortMode';
import type {ComputerTarget} from './computerUseProtocol';
import type {ComputerUseScope} from './computerUseScopeProtocol';

export type ComputerUseManagementRequest=
  |{operation:'effort-status'}
  |{operation:'effort-resume';stopId:string;expectedRevision:number}
  |{operation:'effort-switch';enabled:boolean;expectedRevision:number}
  |{operation:'effort-switch';mode:DesktopEffortMode;expectedRevision:number}
  |{operation:'status'}
  |{operation:'request-approval';connectionId:string;target:ComputerTarget;label:string}
  |{operation:'revoke';id:string}
  |{operation:'disconnect';connectionId:string}
  |{operation:'review-recovery';id:string;confirmed:true}
  |{operation:'scope-status'}
  |{operation:'scope-request-approval';connectionId:string;scope:ComputerUseScope;label:string}
  |{operation:'scope-access-set';enabled:true;scope:ComputerUseScope}
  |{operation:'scope-access-set';enabled:false}
  |{operation:'scope-revoke';id:string}
  |{operation:'scope-application-take-back'|'scope-application-release';id:string}
  |{operation:'scope-review-recovery';id:string;confirmed:true}
  // Another Mac's AI on this Mac (the person's switches, saved in computer-use-remote.json) and this Mac's AI on another Mac.
  |{operation:'scope-remote-set';allowRemote?:boolean;block?:{deviceId:string;name?:string;connection?:string;minutes?:number};unblock?:{deviceId:string};noticeShown?:true}
  |{operation:'scope-remote-outgoing-close';deviceId:string}
  // The person's Hands 「다시 묻지 마」 list (src/handsAllowList.ts): this Mac only, from a press they said yes to.
  |{operation:'hands-allow-status'}
  |{operation:'hands-allow-add';confirmationId:string;days:number|null}
  |{operation:'hands-allow-remove';id:string};
export type ComputerUseManagementRequester=(body:ComputerUseManagementRequest)=>Promise<Record<string,any>>;
/**
 * The request's name in Control's review, made from what the person picked (the connection and the scope). It only
 * names the request and never narrows or widens what the AI may do, so the person is not asked to type one.
 * Control accepts 1–100 characters with no control or format characters (window titles can carry bidi marks).
 */
export function computerUseApprovalLabel(connectionLabel:unknown,scopeName:string):string{
  const clean=(value:unknown)=>typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim():'';
  let label='';
  for(const character of [clean(connectionLabel)||'AI 연결',clean(scopeName)].filter(Boolean).join(' · ')){
    if(label.length+character.length>100)break;
    label+=character;
  }
  return label.trim();
}
export type ComputerUseManagementTransport=(body:ComputerUseManagementRequest)=>Promise<{status:number;body:Record<string,any>}>;

/** The consuming host supplies its authorized Control management transport. */
export function createComputerUseManagementRequester(transport:ComputerUseManagementTransport):ComputerUseManagementRequester {
  return async request=>{
    const {status,body}=await transport(request);
    if(status<200||status>=300||body?.success!==true)throw Error(body?.error||'컴퓨터 유즈 상태를 확인하지 못했습니다.');
    return body;
  };
}
