import {invoke,isTauri} from '@tauri-apps/api/core';
import {COMPUTER_USE_PATH} from './computerUseProtocol';
import {createComputerUseManagementRequester} from './computerUseManagement';
export {computerUseApprovalLabel,createComputerUseManagementRequester} from './computerUseManagement';
export type {ComputerUseManagementRequest,ComputerUseManagementRequester,ComputerUseManagementTransport} from './computerUseManagement';

export const requestComputerUse=createComputerUseManagementRequester(async body=>{
  if(isTauri())return invoke('agent_runtime_request',{path:COMPUTER_USE_PATH,method:'POST',body});
  const response=await fetch(COMPUTER_USE_PATH,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  return {status:response.status,body:await response.json()};
});
export type ComputerUseNativeRequester=(operation:'status'|'catalog'|'scope-status'|'scope-catalog'|'open'|'review')=>Promise<Record<string,any>>;
export const requestComputerUseNative:ComputerUseNativeRequester=async operation=>{
  if(!isTauri())return {success:false,code:'installed-main-required'};
  return invoke('computer_use_native',{operation});
};
