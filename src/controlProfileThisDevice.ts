import {communityDevicePlatform,type CommunityDevicePlatform} from './communityDeviceRef';

/**
 * What get_control_profile says about the device that answers it (2026-11-07). 1호 asked 3호's OPS for its app version and
 * the answer was «확인 못 함»: the operating memory has no version, the OPS may not run commands, and no tool read the
 * installed app. Every OPS calls get_control_profile first, so its own build and OS ride along there — and asking every
 * community OPS the same question now returns each Mac's version.
 */
export interface ControlProfileThisDevice {
  /** The AgentsToZ build this device runs (v2441 → 2441); null outside the installed app (a development run reads the
   *  repository's base number, not a build). */
  appBuild:number|null;
  /** The app bundle version, CFBundleShortVersionString (2441 → "2441.0.0"). */
  appVersion:string|null;
  platform:CommunityDevicePlatform|null;
  mcpContract:string;
  /** Its community seat (「3호-회사」) when it sits in one, else null (2026-11-29: 3호's OPS, asked its own seat, read the
   *  device list and named 1호 — nothing told it which seat is its own). Absent on an older host. */
  seat?:string|null;
}

export function controlProfileThisDevice(input:{build:number;bundled:boolean;platform:string;contract:string;seat?:string|null}):ControlProfileThisDevice {
  const appBuild=input.bundled&&Number.isSafeInteger(input.build)&&input.build>0?input.build:null;
  return {appBuild,appVersion:appBuild===null?null:`${appBuild}.0.0`,platform:communityDevicePlatform(input.platform),mcpContract:input.contract,seat:input.seat??null};
}
