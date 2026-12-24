/** Request shape shared by the app route and the agentstoz_use MCP action. No Node imports: the control parser loads it. */
export class IosAutomationError extends Error{constructor(message:string,readonly code:string){super(message);}}

export const IOS_AUTOMATION_PATH='/api/ios-automation';
export type IosAutomationOperation='status'|'start'|'stop'|'rescan'|'select'|'add-folder';
export interface IosAutomationRequest{operation:IosAutomationOperation;udid?:string;buildId?:string;folder?:string}

const UDID=/^[0-9A-Fa-f-]{8,64}$/,BUILD=/^[0-9a-f]{16}$/;
/** Shared by the app route and the MCP action. `mcp` limits it to status/start/stop. */
export function parseIosAutomationRequest(value:unknown,mcp=false):IosAutomationRequest{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new IosAutomationError('iPhone 자동화 요청을 확인하세요.','IOS_AUTOMATION_REQUEST_INVALID');
  const row=value as Record<string,unknown>,operation=row.operation;
  const allowed:Record<string,string[]>=mcp
    ?{status:['udid'],start:['udid','buildId'],stop:[]}
    :{status:['udid','buildId'],start:['udid','buildId'],stop:[],rescan:[],select:['udid','buildId'],'add-folder':['folder']};
  if(typeof operation!=='string'||!allowed[operation]||Object.keys(row).some(key=>key!=='operation'&&!allowed[operation]!.includes(key)))
    throw new IosAutomationError('iPhone 자동화 요청을 확인하세요.','IOS_AUTOMATION_REQUEST_INVALID');
  if(row.udid!==undefined&&(typeof row.udid!=='string'||!UDID.test(row.udid)))throw new IosAutomationError('iPhone UDID를 확인하세요.','IOS_AUTOMATION_REQUEST_INVALID');
  if(row.buildId!==undefined&&(typeof row.buildId!=='string'||!BUILD.test(row.buildId)))throw new IosAutomationError('WDA 빌드 ID를 확인하세요.','IOS_AUTOMATION_REQUEST_INVALID');
  if(operation==='add-folder'&&(typeof row.folder!=='string'||row.folder.length>1024||row.folder.includes('\0')||!row.folder.startsWith('/')))
    throw new IosAutomationError('폴더 경로를 확인하세요.','IOS_AUTOMATION_REQUEST_INVALID');
  return row as unknown as IosAutomationRequest;
}

