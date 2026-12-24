import {invoke,isTauri} from '@tauri-apps/api/core';

export async function requestControlProfile(path:string,body?:unknown,signal?:AbortSignal){
 if(path==='dot-local'&&isTauri()&&String(import.meta.env.DEV)!=='true'){
  const response=await invoke<{status:number;body:any}>('remote_control_management_request',{path:'/api/control-profile/dot-local',method:'POST',body});
  if(response?.status!==200||response.body?.success!==true)throw Error(response?.body?.error??'Dot 연결 상태를 다시 확인하세요.');
  return response.body;
 }
 if(path==='memory-conflict'&&isTauri()&&String(import.meta.env.DEV)!=='true'){
  const response=await invoke<{status:number;body:any}>('control_memory_conflict_request',{body});
  if(!response||response.status<200||response.status>=300||response.body?.success!==true)throw Error(response?.body?.error??'운영 기억 비교 결과를 확인하지 못했습니다.');
  return response.body;
 }
 const response=await fetch(`${isTauri()?'http://127.0.0.1:3001':''}/api/control-profile/${path}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:signal??AbortSignal.timeout(15_000)});
 const result=await response.json();if(!response.ok||result.success!==true)throw new Error(result.error??'아젠투지 설정 상태를 확인하지 못했습니다.');return result;
}
