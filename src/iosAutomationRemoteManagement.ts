/**
 * This Mac's own controls for remote iPhone automation (src/iosAutomationRemoteHost.ts): the person's switch
 * 「다른 Mac의 AI가 이 iPhone 조작」 (default off), the indicator while another Mac's AI drives this Mac's iPhone, and
 * 「멈추기」. Reached only through the remote-control management route (the app's capability, mirrored in lib.rs), never
 * through MCP or the community channel — an AI cannot switch it on for itself. Pure: the panel imports it too.
 */
export const IOS_REMOTE_MANAGEMENT_PATH='/api/remote-control/ios-automation-remote' as const;
export type IosRemoteManagementCommand={operation:'status'}|{operation:'stop'}|{operation:'set';enabled:boolean}
  |{operation:'allow';deviceId:string;name:string;allowed:boolean};
const DEVICE_ID=/^[A-Za-z0-9-]{8,80}$/;
export function parseIosRemoteManagement(body:unknown):IosRemoteManagementCommand{
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('invalid');
  const row=body as Record<string,unknown>,keys=Object.keys(row);
  if((row.operation==='status'||row.operation==='stop')&&keys.length===1)return {operation:row.operation};
  if(row.operation==='set'&&typeof row.enabled==='boolean'&&keys.length===2&&keys.includes('enabled'))return {operation:'set',enabled:row.enabled};
  if(row.operation==='allow'&&keys.length===4&&typeof row.deviceId==='string'&&DEVICE_ID.test(row.deviceId)
    &&typeof row.name==='string'&&row.name.length<=80&&!/[\u0000-\u001f\u007f]/.test(row.name)&&typeof row.allowed==='boolean')
    return {operation:'allow',deviceId:row.deviceId,name:row.name,allowed:row.allowed};
  throw Error('invalid');
}
/**
 * What only the app may do: anything that widens who drives this Mac's iPhone (switching on, allowing a Mac) needs the
 * app's management capability in every build — a source or dev server sharing this Mac's app data cannot turn it on.
 * Reading, 「멈추기」, switching off and removing a Mac only narrow it.
 */
export function iosRemoteManagementWidens(command:IosRemoteManagementCommand):boolean{
  return command.operation==='set'?command.enabled:command.operation==='allow'?command.allowed:false;
}
export interface IosRemoteIndicatorView{
  enabled:boolean;active:boolean;integrity:'ok'|'tampered'|'unavailable';
  allowed:{deviceId:string;name:string}[];askers:{deviceId:string;name:string;at:number}[];
  session:{deviceName:string;startedAt:number;lastActionAt:number;actions:number;lastAction:string}|null;
}
/** The community room's notice when another Mac's AI starts or stops driving this Mac's iPhone. Content-free. */
export function iosRemoteSessionNotice(event:{type:'started'|'ended';deviceName:string;actions:number;reason?:'owner-stop'},selfName:string|null){
  const here=selfName?`이 Mac(${selfName})`:'이 Mac';
  return event.type==='started'
    ?`${event.deviceName}의 AI가 ${here}에 연결된 iPhone을 조작하기 시작했습니다. 멈추려면 ${here}의 iPhone UI 자동화 창에서 「멈추기」를 누르세요.`
    :`${here}의 사람이 ${event.deviceName}의 AI의 iPhone 조작을 멈췄습니다(동작 ${event.actions}개).`;
}
