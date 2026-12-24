import React from 'react';
import {createRoot} from 'react-dom/client';
import {AppearanceSettings} from '../../src/AppearanceSettings';
import {EXTERNAL_AI_PATH,EXTERNAL_AI_SERVICES} from '../../src/external-ai/protocol';
import '../../src/workspaceDesign.css';

const query=new URLSearchParams(location.search);
const fixture=window as any;
Object.defineProperty(navigator,'userAgent',{value:query.has('windows')?'Windows':'Macintosh'});
localStorage.setItem('portmanager-voice-preferences',JSON.stringify({consent:{openai:true},textConsent:{gemini:!query.has('legacy')},record:false}));
fixture.calls=[];
fixture.isTauri=true;
fixture.jevConsentVersion=EXTERNAL_AI_SERVICES.jev.consentVersion;
fixture.control={success:true,accessibility:true,...(query.has('legacy')?{}:{screenRecording:false})};
fixture.external=[
  {service:'jev',state:'off',mode:null,armed:false,consent:{current:false,version:fixture.jevConsentVersion},revision:'1111111111111111',epoch:8},
  {service:'tavily',state:'paused-after-restart',mode:'on',armed:false,consent:{current:true,version:1},revision:'2222222222222222',epoch:9},
].map(service=>({...service,today:{calls:0},credentialSetupAvailable:true,available:true,ownerProof:'available',platform:'darwin',hold:false,keys:[{state:'ready',label:'PRIVATE KEY LABEL'}]}));
fixture.__TAURI_INTERNALS__={invoke:async(command:string,args:any)=>{
  fixture.calls.push({command,args});
  if(command==='computer_use_native'&&args.operation==='status')return fixture.control;
  if(command==='agent_runtime_request'&&args.path===EXTERNAL_AI_PATH&&(Object.keys(args.body).length===0||args.body.operation==='view')){
    if(fixture.deferRead)await new Promise(resolve=>{fixture.releaseRead=resolve;});
    const services=fixture.external.filter((row:any)=>!args.body.service||row.service===args.body.service);
    return fixture.failExternal?{status:503,body:{error:'PRIVATE STATUS ERROR'}}:{status:200,body:{version:1,services:JSON.parse(JSON.stringify(services))}};
  }
  if(command==='external_ai_owner_enable_selected'||command==='external_ai_owner_write'){
    if(fixture.cancel)return Promise.reject(Error('PRIVATE NATIVE ERROR'));
    const apply=({service}:any)=>{
      if(service==='tavily'&&!fixture.acceptTavily)return {service,error:'PRIVATE BATCH ERROR'};
      const row=fixture.external.find((entry:any)=>entry.service===service);
      Object.assign(row,{state:'on',mode:'on',armed:true,consent:{...row.consent,current:true}});
      return {service,status:200,body:{view:row}};
    };
    return args.writes?{results:args.writes.map(apply)}:apply(args.write);
  }
  throw Error(`Unexpected native command ${command}`);
}};

createRoot(document.getElementById('root')!).render(<React.StrictMode><AppearanceSettings language={query.has('en')?'en':'ko'} onOpenComputerUse={()=>{
  if(document.querySelector('dialog:modal'))throw Error('Settings is still modal');
  fixture.computerUseOpened=true;
}}/></React.StrictMode>);
