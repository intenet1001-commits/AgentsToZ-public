import type {ReturnMemoryItem} from './deviceReturnCheck';

/**
 * 반납 점검's 장기기억 half (src/deviceReturnCheck.ts), server-side. One row per long-term memory (memoryId), not per port:
 * - 클라우드 백업: every registered folder of that memory has its last local content pushed (`lastSyncedHash` equals the
 *   content hash). Several ports sharing one memoryId must all be pushed — never just the first one found.
 * - GitHub 주소: from the latest pushed cloud revision of that memoryId — the same `github_url` the new device's
 *   「장기기억에서 가져오기」 reads (common-memory-server.ts `longTermProjectSources`), not ports.json's `githubUrl`. A cloud
 *   read that fails is `null` (「확인 못 함」), never ✅. A memory without a memoryId was never pushed: also `null`.
 * At most `max` registered ports are read; more is reported as `truncated` (⚠️ 「일부만 확인」).
 */
export interface DeviceReturnMemoryStatus {exists:boolean;config:{memoryId?:string|null;lastSyncedHash?:string|null}|null;contentHash?:string|null;projectRoot:string}
export interface DeviceReturnMemoriesDeps {
  ports:readonly unknown[];
  exists(path:string):boolean;
  isAbsolute(path:string):boolean;
  detect(folder:string):DeviceReturnMemoryStatus;
  /** The latest pushed cloud revision's GitHub address for this memoryId (normalized), or null when it has none. Throws when it cannot read. */
  cloudGithub(memoryId:string):Promise<string|null>;
  max?:number;
}
export const DEVICE_RETURN_MEMORY_MAX_PORTS=256;

export async function collectDeviceReturnMemories(deps:DeviceReturnMemoriesDeps):Promise<{items:ReturnMemoryItem[];unreadable:number;truncated:boolean}>{
  const max=deps.max??DEVICE_RETURN_MEMORY_MAX_PORTS;
  const groups=new Map<string,{names:string[];portIds:string[];memoryId:string|null;cloudBacked:boolean}>();
  let unreadable=0;
  for(const row of deps.ports.slice(0,max)){
    const r=(row??{}) as {id?:unknown;name?:unknown;folderPath?:unknown};
    if(typeof r.folderPath!=='string'||!deps.isAbsolute(r.folderPath)||!deps.exists(r.folderPath))continue;
    const name=typeof r.name==='string'&&r.name.trim()?r.name:String(r.id??'');
    try{
      const status=deps.detect(r.folderPath);
      if(!status.exists||!status.config)continue;
      const memoryId=typeof status.config.memoryId==='string'&&status.config.memoryId?status.config.memoryId:null;
      const key=memoryId??`root:${status.projectRoot}`;
      const pushed=!!status.config.lastSyncedHash&&status.config.lastSyncedHash===status.contentHash;
      const group=groups.get(key),portId=typeof r.id==='string'&&r.id?[r.id]:[];
      if(group){if(!group.names.includes(name))group.names.push(name);group.portIds.push(...portId.filter(id=>!group.portIds.includes(id)));group.cloudBacked&&=pushed;}
      else groups.set(key,{names:[name],portIds:portId,memoryId,cloudBacked:pushed});
    }catch{unreadable++;}
  }
  const items:ReturnMemoryItem[]=[];
  for(const group of groups.values()){
    let hasGithub:boolean|null=null;
    if(group.memoryId){try{hasGithub=!!(await deps.cloudGithub(group.memoryId));}catch{hasGithub=null;}}
    // portIds: 반납 점검 finds each project's memory backup state by them (src/deviceReturnCheck.ts returnProjectMemoryBacked).
    items.push({name:group.names.length>1?`${group.names[0]} 외 ${group.names.length-1}개`:group.names[0]!,cloudBacked:group.cloudBacked,hasGithub,portIds:group.portIds});
  }
  return {items,unreadable,truncated:deps.ports.length>max};
}
