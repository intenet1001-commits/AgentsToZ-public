import {IosAutomationError,parseIosAutomationRequest,type IosAutomationRequest} from './iosAutomationContract';
import type {IosAutomationHost} from './iosAutomationHost';

export {IOS_AUTOMATION_PATH,parseIosAutomationRequest} from './iosAutomationContract';

export async function runIosAutomation(host:IosAutomationHost,request:IosAutomationRequest){
  const pick={...(request.udid?{udid:request.udid}:{}),...(request.buildId?{buildId:request.buildId}:{})};
  switch(request.operation){
    case 'start':return host.start(pick);
    case 'stop':return host.stop();
    case 'rescan':await host.rescan();return host.status();
    case 'select':host.select(pick);return host.status(pick);
    case 'add-folder':await host.addFolder(request.folder!);return host.status();
    default:return host.status(pick);
  }
}

/** POST {operation,…} from the app. macOS only; elsewhere {supported:false}. */
export async function handleIosAutomation(req:Request,host:()=>IosAutomationHost,headers:Record<string,string>,platform=process.platform):Promise<Response>{
  const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{...headers,'Cache-Control':'no-store'}});
  if(req.method!=='POST')return json({success:false,error:'허용되지 않은 요청입니다.'},405);
  if(platform!=='darwin')return json({success:true,supported:false});
  try{
    const request=parseIosAutomationRequest(await req.json().catch(()=>null));
    return json({success:true,...await runIosAutomation(host(),request)});
  }catch(error){
    if(error instanceof IosAutomationError)return json({success:false,code:error.code,error:error.message},409);
    return json({success:false,code:'IOS_AUTOMATION_FAILED',error:'iPhone 자동화 상태를 읽지 못했습니다.'},500);
  }
}
