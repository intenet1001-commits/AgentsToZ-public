/**
 * How the sidecar gets the external AI owner key (비평 1): one `external-ai-owner-key` request over the computer-use
 * private link, whose peer is the installed, signed Main (PrivateLink `verified_main`). Main answers once per link. The
 * answer counts only while the link is verified both before AND after it. The key never crosses the environment, argv,
 * a file, a log or a DTO. Any failure means no key: owner and UI-token operations are refused, view and OFF keep working.
 * Never throws, never logs. Server-only.
 */
export interface VerifiedMainLink {
  readonly verifiedMain:boolean;
  request(v:Record<string,unknown>,o?:{timeoutMs?:number}):Promise<unknown>;
}

export async function requestExternalAiOwnerKey(link:VerifiedMainLink|null,o:{bundled:boolean; platform:string; deadlineMs?:number}):Promise<Buffer|null>{
  try{
    if(o.platform!=='darwin'||!o.bundled||!link)return null;
    if(link.verifiedMain!==true)return null;
    const deadlineMs=o.deadlineMs??5000;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const late=new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),deadlineMs);timer.unref?.();});
    let reply:unknown;
    try{
      reply=await Promise.race([link.request({operation:'external-ai-owner-key'},{timeoutMs:deadlineMs}).catch(()=>null),late]);
    }finally{if(timer)clearTimeout(timer);}
    if(link.verifiedMain!==true)return null;
    if(!reply||typeof reply!=='object'||Array.isArray(reply))return null;
    const keys=Object.keys(reply);
    const hex=(reply as Record<string,unknown>).key;
    if(keys.length!==1||keys[0]!=='key'||typeof hex!=='string'||!/^[0-9a-f]{64}$/.test(hex))return null;
    return Buffer.from(hex,'hex');
  }catch{return null;}
}
