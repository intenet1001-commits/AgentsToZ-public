import {invoke,isTauri} from '@tauri-apps/api/core';
import {WORKROOM_BROWSER_PATH} from './workroomBrowserProtocol';

import {createWorkroomBrowserRequester} from './workroomBrowserRequester';
export {createWorkroomBrowserRequester} from './workroomBrowserRequester';
export type {WorkroomBrowserRequester,WorkroomBrowserTransport} from './workroomBrowserRequester';

export const requestWorkroomBrowser=createWorkroomBrowserRequester(async request=>{
  if(isTauri())return invoke('agent_runtime_request',{path:WORKROOM_BROWSER_PATH,method:'POST',body:request});
  const response=await fetch(WORKROOM_BROWSER_PATH,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal:AbortSignal.timeout(request.operation==='connect'?150000:request.operation==='choose-file'?85000:40000)});
  return {status:response.status,body:await response.json()};
});
