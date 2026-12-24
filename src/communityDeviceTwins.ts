/**
 * Community devices whose names are equal under the comparison key (src/deviceNameKey.ts), for the desktop lists that
 * show one entry per device: the Workroom 「기기」 tabs and anything else that holds the community device list.
 *
 * A name is not an identity (audit 2026-12-12, A-3). Nothing here merges, hides or renames a device: each entry that shares
 * its name gets a short text that tells it apart — its OS and the start of its device ID — and the entry keeps sending to
 * its own endpoint. This Mac's own name counts as one of the names, since 「아젠투지 2호」 here and 「아젠투지2호」 there read
 * as one device too. Pure and browser-safe: no read, no clock.
 */
import {platformName} from './agentstozRooms';
import type {CommunityDevicePlatform} from './communityDevicePlatform';
import {deviceNameKey} from './deviceNameKey';
import {communityDeviceLabel} from './workroomDeviceLabel';

export interface TwinListedDevice {endpointId:string;deviceId:string;displayName:string;platform?:CommunityDevicePlatform|null}
export interface CommunityDeviceTwin {
  /** How many devices carry the name, this Mac included when it does. */
  count:number;
  /** Whether this Mac is one of them. */
  withSelf:boolean;
  /** 「macOS · 기기 aaaa1111」 — what tells this entry apart. */
  tell:string;
}

export const communityDeviceTell=(device:Pick<TwinListedDevice,'deviceId'|'platform'>)=>`${platformName(device.platform)} · 기기 ${device.deviceId.slice(0,8)}`;

/** Each same-named device's twin record by endpointId; a device whose name is its own has no entry. */
export function communityDeviceTwins(devices:readonly TwinListedDevice[],selfName?:string|null):Record<string,CommunityDeviceTwin>{
  const selfKey=typeof selfName==='string'?deviceNameKey(communityDeviceLabel(selfName)):'';
  const byKey=new Map<string,Set<string>>();
  for(const device of devices){
    const key=deviceNameKey(communityDeviceLabel(device.displayName));if(!key)continue;
    const ids=byKey.get(key);if(ids)ids.add(device.deviceId);else byKey.set(key,new Set([device.deviceId]));
  }
  const twins:Record<string,CommunityDeviceTwin>={};
  for(const device of devices){
    const key=deviceNameKey(communityDeviceLabel(device.displayName));if(!key)continue;
    // Two endpoints of one device are one device: counted by deviceId, not by row.
    const withSelf=!!selfKey&&selfKey===key,count=(byKey.get(key)?.size??0)+(withSelf?1:0);
    if(count>1)twins[device.endpointId]={count,withSelf,tell:communityDeviceTell(device)};
  }
  return twins;
}

/** The sentence under the tabs while a same-named device is the chosen one. */
export function communityDeviceTwinNote(name:string,twin:CommunityDeviceTwin):string{
  return `이름이 같은 기기가 ${twin.count}대 있습니다${twin.withSelf?'(이 기기 포함)':''}. 지금 고른 「${name}」은(는) ${twin.tell}입니다. 보내기 전에 어느 기기인지 확인하세요.`;
}
