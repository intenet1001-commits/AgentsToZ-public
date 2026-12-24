import {BROWSER_ERROR_CODES,WorkroomBrowserError,classifyWorkroomBrowserError} from './workroomBrowserErrorCodes';
import type {WorkroomBrowserRequest,WorkroomBrowserResult} from './workroomBrowserProtocol';

export type WorkroomBrowserRequester=(request:WorkroomBrowserRequest)=>Promise<Extract<WorkroomBrowserResult,{success:true}>>;
export type WorkroomBrowserTransport=(request:WorkroomBrowserRequest)=>Promise<{status:number;body:WorkroomBrowserResult}>;

/** The host owns browser workspaces, native profiles, and approval. Validate the returned workspace for every consumer. */
export function createWorkroomBrowserRequester(transport:WorkroomBrowserTransport):WorkroomBrowserRequester {
  return async request=>{
    try {
      const {status,body}=await transport(request);
      if(!body||body.success!==true||status<200||status>=300){
        if(body?.success===false&&typeof body.error==='string')throw new WorkroomBrowserError(BROWSER_ERROR_CODES.includes(body.code)?body.code:classifyWorkroomBrowserError(body.error),body.error);
        throw new WorkroomBrowserError('workspace-changed','Invalid browser response.');
      }
      const workspaceId=request.operation==='personal-preview'?body.previewWorkspaceId:body.workspace?.id;
      if('workspaceId' in request&&!(request.operation==='detach'&&body.workspace===undefined)&&workspaceId!==request.workspaceId)throw new WorkroomBrowserError('workspace-changed','Browser workspace changed.');
      if(request.operation==='connect'&&(!body.workspace||body.workspace.sessionId!==request.sessionId||body.workspace.targetId!==request.targetId||body.workspace.profileId!==request.profileId))throw new WorkroomBrowserError('workspace-changed','Browser session changed.');
      return body;
    } catch(error) {
      if(error instanceof WorkroomBrowserError)throw error;
      throw new WorkroomBrowserError(classifyWorkroomBrowserError(error),error instanceof Error?error.message:typeof error==='string'?error:'Browser operation failed.');
    }
  };
}
