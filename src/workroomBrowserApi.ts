import {classifyWorkroomBrowserError,STALE_FRESH_TAIL,STALE_OBSERVE_TAIL,StaleObservationError} from './workroomBrowserErrorCodes';
import type {WorkroomBrowserHost} from './workroomBrowserHost';
/** The app's own requests may carry the whole profile and Space list (`hub-profiles-save`, at most 64 of each). Matches the
 *  Tauri bridge's cap for this path (src-tauri/src/lib.rs `agent_runtime_request_max_bytes`). */
export const WORKROOM_BROWSER_TRUSTED_REQUEST_MAX_BYTES=48*1024;
export async function handleWorkroomBrowser(req:Request,host:WorkroomBrowserHost,agent=false):Promise<Response>{
 const headers={'Cache-Control':'private, no-store','Content-Type':'application/json'};
 try{
  if(req.method!=='POST'||new URL(req.url).search||req.headers.get('content-type')?.split(';')[0]!=='application/json'||agent&&req.headers.has('origin'))throw new Error('Local JSON POST required.');
  const reader=req.body?.getReader();if(!reader)throw new Error('Request required.');const parts:Uint8Array[]=[];let bytes=0;
  try{while(true){const r=await reader.read();if(r.done)break;bytes+=r.value.length;if(bytes>(agent?32000:WORKROOM_BROWSER_TRUSTED_REQUEST_MAX_BYTES)){await reader.cancel();throw new Error('Browser request too large.');}parts.push(r.value);}}finally{reader.releaseLock();}
  const body=JSON.parse(Buffer.concat(parts).toString('utf8'));
  const result=agent?await host.agent({...body,grant:req.headers.get('x-agentstoz-browser-grant')},req.signal):await host.perform(body,req.signal);
  // An agent answer may carry one bounded screenshot next to its bounded observation.
  const encoded=JSON.stringify(result);if(Buffer.byteLength(encoded)>(agent?1024*1024:512*1024))throw new Error('Browser response too large.');return new Response(encoded,{headers});
 }catch(e){
  // A stale refusal of an AI's action carries the host's fresh look (agent path only), within the same size bound.
  const fresh=agent&&e instanceof StaleObservationError&&e.workspace?{workspace:e.workspace,...(e.agentTabs?.length?{agentTabs:e.agentTabs}:{})}:null;
  const body={success:false,code:classifyWorkroomBrowserError(e),error:e instanceof Error?e.message:'Browser operation failed.'};
  // A look too large to send is dropped, and the words must not point at it: the agent is told to observe instead.
  const withFresh=!fresh?body:Buffer.byteLength(JSON.stringify(fresh))<=1024*1024-4096?{...body,...fresh}:{...body,error:body.error.replace(STALE_FRESH_TAIL,STALE_OBSERVE_TAIL)};
  return Response.json(withFresh,{status:400,headers});
 }
}
