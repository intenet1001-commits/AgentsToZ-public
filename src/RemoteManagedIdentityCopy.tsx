import {useEffect,useRef,useState} from 'react';
import {ClipboardCopyButton} from './ClipboardCopyButton';
import { commonMemoryUuid } from './commonMemoryCrypto';
import { MOBILE_MANAGED_IDENTITY_ACTION, normalizeMobileManagedIdentity } from './mobileManagedIdentity';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from './mobileWorkspaceProtocol';

export function RemoteManagedIdentityCopy({targetId,sessionId,agentRef,transport,disabled,className}:{
  targetId:string;sessionId?:string;agentRef?:string;disabled?:boolean;className?:string;
  transport:(request:MobileWorkspaceRequest)=>Promise<MobileWorkspaceResult>;
}){
  const label=sessionId||agentRef?'세션 ID 복사':'프로젝트 ID 복사';
  const [state,setState]=useState<{busy?:boolean;copied?:boolean;value?:string;error?:string}>({});
  const live=useRef(false);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  const copy=async()=>{
    if(disabled||state.busy)return;
    setState({busy:true});
    const read=async()=>{
      const result=await transport({operation:'workspace',requestId:commonMemoryUuid(),targetId,workspace:{
        action:MOBILE_MANAGED_IDENTITY_ACTION,...(sessionId?{sessionId}:{}),...(agentRef?{agentRef}:{}),
      }});
      const identity=normalizeMobileManagedIdentity(result.identity);
      if(result.action!==MOBILE_MANAGED_IDENTITY_ACTION||identity.kind!==(sessionId||agentRef?'session':'project')||!live.current)
        throw Error('복사할 ID를 다시 확인하세요.');
      return identity.value;
    };
    const value=read();
    let writing:Promise<boolean>|undefined;
    if(globalThis.ClipboardItem&&navigator.clipboard?.write){
      const item=value.then(text=>new Blob([text],{type:'text/plain'}));
      try {
        // Safari needs write() in the tap handler. The item can receive the authorized value asynchronously.
        writing=navigator.clipboard.write([new ClipboardItem({'text/plain':item})]).then(()=>true,()=>false);
      } catch {
        // The fetched value can still be copied in a second tap.
        void item.catch(()=>{});
      }
    }
    try {
      const received=await value;
      const copied=await writing;
      if(live.current)setState(copied?{copied:true}:{value:received});
    } catch (cause) {
      if(live.current)setState({error:cause instanceof Error&&cause.message.includes('요청 형식')
        ?'연결한 기기의 AgentsToZ를 업데이트하세요.'
        :cause instanceof Error?cause.message:'복사할 ID를 확인하지 못했습니다.'});
    }
  };
  if(state.value)return <span className="remote-managed-identity">
    <code>{state.value}</code>
    <ClipboardCopyButton value={state.value} label={label} copiedLabel="복사됨" copyingLabel="복사 중…"
      successMessage="ID를 복사했습니다." errorMessage="ID를 길게 눌러 복사하세요." className={className} disabled={disabled}/>
  </span>;
  return <span className="remote-managed-identity">
    <button type="button" className={className} disabled={disabled||state.busy} aria-label={label}
      onClick={()=>void copy()}>{state.busy?'확인 중…':state.copied?'복사됨':label}</button>
    {state.copied&&<span className="sr-only" role="status">ID를 복사했습니다.</span>}
    {state.error&&<small role="alert">{state.error}</small>}
  </span>;
}
