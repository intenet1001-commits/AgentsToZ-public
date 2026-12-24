/**
 * The OS a community device reported. Windows OPS readiness belongs to the
 * authenticated sender's directory, independent of other community controls.
 */
export type CommunityDevicePlatform='darwin'|'win32'|'linux';
export function communityDevicePlatform(value:unknown):CommunityDevicePlatform|null{
  return value==='darwin'||value==='win32'||value==='linux'?value:null;
}
/** What a person reads for a device that is not a Mac, or `null` for a Mac or an unknown OS. */
export function communityDeviceNotMac(platform:CommunityDevicePlatform|null|undefined):string|null{
  return platform==='win32'?'Windows PC':platform==='linux'?'Linux 기기':null;
}

export function unavailableOpsReceiverPlatform(platform:CommunityDevicePlatform|null|undefined,opsReceiveReady?:true):string|null{
  return platform==='win32'&&opsReceiveReady===true?null:communityDeviceNotMac(platform);
}

type WorkroomDevicePlatform={platform?:CommunityDevicePlatform|null;windowsAgentReady?:true};

/** A Windows device may be checked over the signed agent transport. Its project reply still has to confirm Workroom support. */
export function canCheckCommunityWorkroom(device:WorkroomDevicePlatform):boolean{
  return !communityDeviceNotMac(device.platform)||device.platform==='win32'&&device.windowsAgentReady===true;
}

export function workroomCapableDevices<T extends WorkroomDevicePlatform>(devices:readonly T[]):T[]{
  return devices.filter(canCheckCommunityWorkroom);
}
