import {useCallback,useEffect,useRef,useState} from 'react';
import {writeOnboardingClipboard} from './onboardingClipboard';
import {externalOpsOAuthConnection,type ExternalOpsOAuthProvider,type ExternalOpsOAuthStatus} from './qrRemoteControlClient';

/**
 * Claude's line under 「바깥 AI 비서」 (src/externalOpsOAuth.ts). It signs in with OAuth, so there is no
 * key to copy: the owner starts the connection here (ten minutes, that AI only), adds the MCP address in that AI, and
 * approves the request here when the code matches the one its sign-in page shows. Approval happens only on this Mac.
 * Its connection is its own; connecting or ending it leaves Vooy as it was.
 */
type Request=typeof externalOpsOAuthConnection;
type Copy={name:string;where:string;needs:string;copied:string};
/** Where each AI takes the address. Claude: one custom connector serves Claude Duet, claude.ai and the Claude app alike. */
export const OAUTH_ASSISTANT_COPY:Record<ExternalOpsOAuthProvider,Copy>={
 claude:{name:'Claude',where:'Duet·claude.ai·Claude 앱의 커스텀 커넥터',needs:'Claude 유료 플랜의 커스텀 커넥터가 필요합니다. 같은 Claude 계정의 Duet·claude.ai·Claude 앱이 이 연결 하나를 함께 씁니다.',
  copied:'MCP 주소를 복사했습니다. Claude Duet의 연결(Connections) → Add custom connector, 또는 claude.ai 설정 → 커넥터 → 커스텀 커넥터 추가에 붙여 넣으세요. OAuth Client ID 칸은 비워 둡니다.'},
};
const button='min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm disabled:opacity-50';
const field='mt-1 block min-h-11 w-full rounded-xl border border-[var(--line)] bg-transparent px-3 py-2 text-base';
const readable=(error:unknown,name:string)=>error instanceof Error&&/[가-힣]/.test(error.message)?error.message:`${name} 연결을 처리하지 못했습니다. 다시 확인하세요.`;
const time=(at:number)=>new Date(at).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export function oauthStatusLine(status:ExternalOpsOAuthStatus|null,provider:ExternalOpsOAuthProvider,now=Date.now()){
 if(!status)return '확인 중…';
 if(status.pending.length>0)return `승인 대기 ${status.pending.length}건 · 코드를 비교하고 승인하세요`;
 if(status.connected)return `연결됨 · ${status.connected.clientName} · 마지막 사용 ${time(status.connected.lastUsedAt)}`;
 if(status.armedUntil&&status.armedUntil>now)return `연결 받는 중 · ${time(status.armedUntil)}까지 ${OAUTH_ASSISTANT_COPY[provider].name}에서 커넥터를 추가하세요`;
 return '연결 안 됨';
}

export function OAuthAssistantRow({provider,request=externalOpsOAuthConnection}:{provider:ExternalOpsOAuthProvider;request?:Request}){
 const copy=OAUTH_ASSISTANT_COPY[provider],id=`control-profile-${provider}`;
 const [status,setStatus]=useState<ExternalOpsOAuthStatus|null>(null),[host,setHost]=useState(''),[url,setUrl]=useState('');
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState<{text:string;alert?:boolean}|null>(null),[available,setAvailable]=useState(true);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const apply=useCallback((next:Awaited<ReturnType<Request>>)=>{
  if(!alive.current)return;setStatus(next.oauth);setAvailable(next.available);
  const known=next.oauth.host??next.suggestedHost??'';if(known)setHost(current=>current||known);
  if(next.url)setUrl(next.url);else if(next.oauth.host)setUrl(`https://${next.oauth.host}/mcp`);
 },[]);
 const read=useCallback(async()=>{try{apply(await request({operation:'oauth-status',provider}));}catch(e){if(alive.current)setNotice({text:readable(e,copy.name),alert:true});}},[request,apply,provider,copy.name]);
 useEffect(()=>{void read();},[read]);
 // While a sign-in can arrive (armed or waiting), the line follows it every three seconds; otherwise it reads once.
 const waiting=!!status&&(status.pending.length>0||!!status.armedUntil&&status.armedUntil>Date.now());
 useEffect(()=>{if(!waiting)return;const timer=setInterval(()=>void read(),3000);return()=>clearInterval(timer);},[waiting,read]);
 const act=async(input:Parameters<Request>[0],done?:string)=>{
  if(busy)return;setBusy(true);setNotice(null);
  try{apply(await request(input));if(done&&alive.current)setNotice({text:done});}
  catch(e){if(alive.current)setNotice({text:readable(e,copy.name),alert:true});await read();}
  finally{if(alive.current)setBusy(false);}
 };
 const copyUrl=async()=>{setNotice(await writeOnboardingClipboard(url)?{text:copy.copied}:{text:'복사하지 못했습니다. 주소를 직접 선택해 복사하세요.',alert:true});};
 return <div className="mt-2 rounded-lg border border-[var(--line)] p-2" data-testid={id}>
  <div className="min-w-0"><strong>{copy.name}</strong> <span className="text-xs">({copy.where})</span>
   <p className="text-xs" role="status" data-testid={`${id}-status`}>{oauthStatusLine(status,provider)}</p></div>
  {!available&&<p className="mt-1 text-xs text-amber-600">이 기기의 OPS 연결(커뮤니티)을 먼저 준비해야 연결할 수 있습니다.</p>}
  {status?.pending.map(p=><div key={p.requestId} className="mt-2 rounded-lg border border-[var(--line)] p-2 text-sm" data-testid={`${id}-pending`}>
   <p>{p.clientName}의 연결 요청 · {copy.name} 로그인 창의 코드와 같을 때만 승인하세요.</p>
   <p className="mt-1 font-mono text-xl tracking-widest" data-testid={`${id}-code`}>{p.userCode}</p>
   <div className="mt-2 flex flex-wrap gap-2">
    <button type="button" className={`${button} bg-[var(--accent)] font-semibold text-[var(--on-accent)]`} disabled={busy} onClick={()=>void act({operation:'oauth-decide',provider,requestId:p.requestId,userCode:p.userCode,approve:true},`승인했습니다. ${copy.name} 창이 돌아가면 연결이 끝납니다.`)}>승인</button>
    <button type="button" className={button} disabled={busy} onClick={()=>void act({operation:'oauth-decide',provider,requestId:p.requestId,userCode:p.userCode,approve:false},'거절했습니다.')}>거절</button>
   </div></div>)}
  {status&&!status.connected&&!waiting&&<div className="mt-2">
   <label className="block text-sm">HTTPS 주소(도메인)<input aria-label={`${copy.name} 연결 HTTPS 도메인`} className={field} placeholder="예: my-mac.example.ts.net" value={host} onChange={e=>setHost(e.target.value.trim().toLowerCase())}/></label>
   <p className="mt-1 text-xs">Vooy와 같은 주소를 씁니다. 「연결 시작」을 누르면 10분 동안만 {copy.name}의 연결 요청을 받습니다. {copy.needs}</p>
   <button type="button" className={`${button} mt-2`} data-testid={`${id}-arm`} disabled={busy||!available||!host} onClick={()=>void act({operation:'oauth-arm',provider,host},`10분 동안 연결을 받습니다. 아래 주소를 ${copy.name}에 추가하세요.`)}>{copy.name} 연결 시작</button>
  </div>}
  {waiting&&url&&<div className="mt-2 text-sm"><p>{copy.name}에 추가할 MCP 주소</p><code className="block break-all select-all" data-testid={`${id}-url`}>{url}</code>
   <button type="button" className={`${button} mt-2`} disabled={busy} onClick={()=>void copyUrl()}>주소 복사</button></div>}
  {status?.connected&&<button type="button" className={`${button} mt-2`} data-testid={`${id}-revoke`} disabled={busy} onClick={()=>void act({operation:'oauth-revoke',provider},`${copy.name} 연결을 끊었습니다. 다른 AI와 Vooy 연결은 그대로입니다.`)}>연결 끊기</button>}
  {notice&&<p role={notice.alert?'alert':'status'} className={`mt-2 text-sm${notice.alert?' text-red-500':''}`}>{notice.text}</p>}
 </div>;
}
