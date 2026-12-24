import {MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,isScreenViewerFingerprint} from './mobileExternalSessions';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';

export type WorkroomViewerTransport = (request:MobileWorkspaceRequest,options:{pressed:true})=>Promise<MobileWorkspaceResult>;

/** Read the short-lived identity associated with an already confirmed focus. The legacy picker remains available. */
export async function resolveWorkroomViewerFingerprint(transport:WorkroomViewerTransport, input:{
  targetId:string; focusRequestId:string; requestId:string;
}):Promise<string|null> {
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try {
    const settled = await Promise.race([
      transport({operation:'workspace',requestId:input.requestId,targetId:input.targetId,
        workspace:{action:MOBILE_EXTERNAL_SESSION_VIEWER_ACTION,focusRequestId:input.focusRequestId}},{pressed:true}),
      new Promise<null>(resolve=>{timeout=setTimeout(()=>resolve(null),5_000);}),
    ]);
    return settled?.action===MOBILE_EXTERNAL_SESSION_VIEWER_ACTION&&isScreenViewerFingerprint(settled.screenFingerprint)
      ? settled.screenFingerprint : null;
  } catch {return null;} finally {clearTimeout(timeout);}
}
