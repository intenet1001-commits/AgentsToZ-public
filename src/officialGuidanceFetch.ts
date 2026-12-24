import {createHash} from 'node:crypto';
import {
  OFFICIAL_GUIDANCE_FETCH_TIMEOUT_MS,OFFICIAL_GUIDANCE_PAGE_MAX_BYTES,isOfficialGuidanceHost,normalizeOfficialGuidanceText,type OfficialGuidanceDoc,
} from './officialGuidanceDocs';

/**
 * The one way an official guidance page is read (src/officialGuidanceDocs.ts): a plain GET with a product user agent
 * (nothing about the person), redirects only within the page's own hosts, a size cap and a timeout. It returns only the
 * fingerprint; the text is dropped here.
 */
export type OfficialGuidanceFetchError='network'|'http'|'redirect'|'too-large'|'empty';
export type OfficialGuidanceFetch=(url:string,init:{signal:AbortSignal;headers:Record<string,string>;redirect:'follow'})=>Promise<{ok:boolean;status:number;url:string;headers:{get(name:string):string|null};arrayBuffer():Promise<ArrayBuffer>}>;
export type OfficialGuidanceRead={sha256:string}|{error:OfficialGuidanceFetchError};

export function officialGuidanceSha256(text:string):string{
  return createHash('sha256').update(normalizeOfficialGuidanceText(text)).digest('hex');
}

export async function readOfficialGuidance(doc:OfficialGuidanceDoc,fetcher:OfficialGuidanceFetch,timeoutMs=OFFICIAL_GUIDANCE_FETCH_TIMEOUT_MS):Promise<OfficialGuidanceRead>{
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
    const response=await fetcher(doc.watchUrl,{signal:controller.signal,redirect:'follow',headers:{'user-agent':'AgentsToZ-official-docs-follow',accept:'text/markdown,text/plain;q=0.9,*/*;q=0.5'}});
    if(!isOfficialGuidanceHost(doc,response.url||doc.watchUrl))return {error:'redirect'};
    if(!response.ok)return {error:'http'};
    if(Number(response.headers.get('content-length')??0)>OFFICIAL_GUIDANCE_PAGE_MAX_BYTES)return {error:'too-large'};
    const body=await response.arrayBuffer();
    if(body.byteLength>OFFICIAL_GUIDANCE_PAGE_MAX_BYTES)return {error:'too-large'};
    const text=new TextDecoder().decode(body);
    if(!normalizeOfficialGuidanceText(text))return {error:'empty'};
    return {sha256:officialGuidanceSha256(text)};
  }catch{return {error:'network'};}
  finally{clearTimeout(timer);}
}
