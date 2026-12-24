import {localManagedJson} from './localManagedJson';
import type {AccountVaultHost} from './accountVaultHost';
import type {AccountVaultLoginHost,LoginRequest} from './accountVaultLoginHost';
import type {MailAccountStore} from './mailAccountStore';
import {cliAccountAgent,cliAccountId,type CliAccountAgent} from './cliAccountProtocol';
export {ACCOUNT_VAULT_PATH} from './accountVaultContract';
export {MAIL_ACCOUNTS_PATH} from './accountVaultContract';
/** Account addresses and explicit links only; no credentials or Workroom approval operations. */
export async function handleMailAccounts(request:Request,authorized:boolean,registry:{store:MailAccountStore;accountExists:(agent:CliAccountAgent,id:string)=>boolean}):Promise<Response>{
 const headers={'Cache-Control':'private, no-store'};
 if(!authorized)return Response.json({success:false,error:'메일 계정은 이 Mac 앱에서 관리하세요.'},{status:403,headers});
 try{
  const body=await localManagedJson(request) as Record<string,unknown>;
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['operation','address','agent','accountId'].includes(k)))throw Error('invalid');
  if(body.operation==='registry-list'&&Object.keys(body).length===1)return Response.json({success:true,registry:registry.store.read()},{headers});
  if((body.operation==='registry-register'||body.operation==='registry-remove')&&typeof body.address==='string'&&Object.keys(body).length===2){
   const next=await registry.store.change(body.operation==='registry-register'?'register':'remove',{address:body.address});return Response.json({success:true,registry:next},{headers});
  }
  if(body.operation==='registry-bind'&&Object.keys(body).length===4&&cliAccountAgent(body.agent)&&cliAccountId(body.accountId)&&(body.address===null||typeof body.address==='string')&&registry.accountExists(body.agent,body.accountId)){
   const next=await registry.store.change('bind',{agent:body.agent,accountId:body.accountId,address:body.address});return Response.json({success:true,registry:next},{headers});
  }
  throw Error('invalid');
 }catch{return Response.json({success:false,error:'메일 계정 요청을 처리하지 못했습니다.'},{status:400,headers});}
}
/** Local trusted UI only; an MCP request can create a card but cannot answer one. */
export async function handleAccountVault(request:Request,host:AccountVaultHost,authorized:boolean,running:(sessionId:string,targetId:string)=>boolean,login?:AccountVaultLoginHost,onLoginApproved?:(request:LoginRequest)=>Promise<void>):Promise<Response> {
  const headers={'Cache-Control':'private, no-store'};
  if (!authorized) return Response.json({success:false,error:'금고 요청은 이 Mac의 앱에서 확인하세요.'},{status:403,headers});
  try {
    const body=await localManagedJson(request) as Record<string,unknown>;
    if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!['operation','sessionId','targetId','requestId','result','exports','grantId'].includes(k))
      || typeof body.sessionId!=='string' || typeof body.targetId!=='string' || !running(body.sessionId,body.targetId)) throw Error('워크룸 세션을 확인하세요.');
    const {sessionId,targetId,operation,requestId,result}=body;
    const exports=body.exports,grantId=body.grantId;
    if (login && ['login-pending','login-current','use-pending'].includes(String(operation)) && requestId===undefined && result===undefined && exports===undefined && grantId===undefined)
      return Response.json({success:true,request:operation==='login-pending'?login.pending(sessionId,targetId):operation==='login-current'?login.current(sessionId,targetId):login.pendingUse(sessionId,targetId)},{headers});
    if (login && typeof requestId==='string' && /^[a-f0-9]{64}$/.test(requestId) && exports===undefined) {
      if(operation==='login-claim'&&result===undefined&&grantId===undefined)return Response.json({success:true,request:login.claim(requestId,sessionId,targetId)},{headers});
      if(operation==='login-release'&&result===undefined&&grantId===undefined)return Response.json({success:true,released:login.release(requestId,sessionId,targetId)},{headers});
      if(operation==='login-cancel'&&result===undefined&&grantId===undefined)return Response.json({success:true,cancelled:login.cancel(requestId,sessionId,targetId)},{headers});
      if(operation==='login-finish'&&typeof result==='string'&&['approved','cancelled','failed','unknown'].includes(result)&&(grantId===undefined||typeof grantId==='string')){
        const finished=login.finish(requestId,sessionId,targetId,result as 'approved'|'cancelled'|'failed'|'unknown',grantId as string|undefined);
        if(finished?.state==='approved'){
          const started=login.start(requestId,sessionId,targetId);
          if(started)try{if(!onLoginApproved)throw Error('unavailable');await onLoginApproved(started);}catch{login.failStart(requestId);}
        }
        return Response.json({success:true,request:finished?login.get(requestId,sessionId,targetId):null},{headers});
      }
      if(operation==='login-page'&&result===undefined&&grantId===undefined)return Response.json({success:true,page:login.takeLoginUrl(requestId,sessionId,targetId)},{headers});
      if(operation==='use-claim'&&result===undefined&&grantId===undefined)return Response.json({success:true,request:login.claimUse(requestId,sessionId,targetId)},{headers});
      if(operation==='use-finish'&&typeof result==='string'&&['filled','link-opened','not-found','human-turn','unknown'].includes(result)&&grantId===undefined)
        return Response.json({success:true,request:login.finishUse(requestId,sessionId,targetId,result as 'filled'|'link-opened'|'not-found'|'human-turn'|'unknown')},{headers});
    }
    if(grantId!==undefined)throw Error('금고 요청 형식을 확인하세요.');
    if (operation==='pending' && requestId===undefined && result===undefined && exports===undefined) return Response.json({success:true,request:host.pending(sessionId,targetId)},{headers});
    if (typeof requestId!=='string' || !/^[a-f0-9]{64}$/.test(requestId)) throw Error('금고 요청을 확인하세요.');
    if (operation==='claim' && result===undefined && exports===undefined) return Response.json({success:true,request:host.claim(requestId,sessionId,targetId)},{headers});
    if (operation==='release' && result===undefined && exports===undefined) return Response.json({success:true,released:host.release(requestId,sessionId,targetId)},{headers});
    if (operation==='cancel' && result===undefined && exports===undefined) return Response.json({success:true,cancelled:host.cancel(requestId,sessionId,targetId)},{headers});
    if (operation==='finish' && typeof result==='string' && ['saved','cancelled','failed','unknown'].includes(result)) {
      if (exports!==undefined && (!exports || typeof exports!=='object' || Array.isArray(exports) || Object.keys(exports).sort().join(',')!=='apple,google'
        || !['file-ready','off','unknown'].includes(String((exports as any).apple)) || !['file-ready','off','unknown'].includes(String((exports as any).google)))) throw Error('금고 결과를 확인하세요.');
      return Response.json({success:true,request:host.finish(requestId,sessionId,targetId,result as 'saved'|'cancelled'|'failed'|'unknown',exports as import('./accountVaultHost').VaultExports|undefined)},{headers});
    }
    throw Error('금고 요청 형식을 확인하세요.');
  } catch {return Response.json({success:false,error:'금고 요청을 처리하지 못했습니다.'},{status:400,headers});}
}
