import React,{useCallback,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {HelpdeskPanel} from '../../../src/HelpdeskPanel';
import {HelpdeskMailboxSetup,HelpdeskToolSetupWindow,openHelpdeskGitHubBrowser,useHelpdeskToolSetupPresenter} from '../../../src/HelpdeskToolSetupWindow';
import type {ToolSetupReceipt} from '../../../src/helpdeskToolSetup';
import type {HelpdeskView} from '../../../src/helpdeskHost';

const open=async()=>{window.open('/popup','tool-setup','popup,width=484,height=320');};
const close=()=>window.close();
const status=async():Promise<HelpdeskView>=>({checkedAt:null,connections:{codex:'signed-out',claude:'signed-out'},jobs:[],revision:1});
function Main(){
  const [mail,setMail]=useState<ToolSetupReceipt|null>(null);
  const present=useCallback(async(setup:ToolSetupReceipt)=>{
    if(setup.tool==='mailboxes')setMail(setup);
    else if(setup.tool==='github-browser')await openHelpdeskGitHubBrowser(setup.requestId);
    else await open();
  },[]);
  useHelpdeskToolSetupPresenter(true,undefined,present);
  return <>{location.search!=='?native'&&<HelpdeskPanel transport={status} onAction={()=>{}} onClose={()=>{}}/>}
    {mail&&<HelpdeskMailboxSetup key={mail.requestId} setup={mail} onClose={()=>setMail(null)}/>}</>;
}
if(location.search==='?native'){
  const addresses=new Set<string>();
  const browserUrls:string[]=[];
  Object.assign(window,{isTauri:true,browserUrls,__TAURI_INTERNALS__:{
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},
    invoke:async(cmd:string,args:{path:string;body:{operation:string;address:string};url:string;slot:string;operation:string})=>{
      if(cmd==='show_workroom_browser_owner')return 'main';
      if(cmd==='browser_open_request'){browserUrls.push(args.url);return;}
      if(cmd==='browser_keychain'){
        if(args.operation==='verify')return 'mail-connected';
        return args.slot.endsWith('@naver.com')?'saved-mail-unavailable':'saved-mail-connected';
      }
      if(cmd!=='agent_runtime_request')throw Error('Unexpected fixture command '+cmd);
      if(args.path==='/api/agent-runtime/mail-accounts'){
        if(args.body.operation==='registry-register')addresses.add(args.body.address);
        return {status:200,body:{success:true,registry:{addresses:[...addresses],links:[]}}};
      }
      const response=await fetch(args.path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args.body)});
      return {status:response.status,body:await response.json()};
    }
  }});
}
createRoot(document.getElementById('root')!).render(location.pathname==='/popup'?<HelpdeskToolSetupWindow onClose={close}/>:<Main/>);
