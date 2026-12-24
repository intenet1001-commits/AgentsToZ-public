import React from 'react';
import {createRoot} from 'react-dom/client';
import {WorkroomVaultCard} from '../../src/WorkroomVaultCard';
const entry=location.search==='?mail'?{kind:'mail',origin:'https://mail.naver.com',slot:'mail:fixture@naver.com'}:{kind:'site',origin:'https://example.test',slot:''};
const request={requestId:'a'.repeat(64),sessionId:'fixture_session',targetId:'fixture_project',entry,state:'pending',expiresAt:Date.now()+600000};
const state={request,events:[] as string[],nativeCalls:0,mailRegistrations:0};
(window as any).vaultFixture=state;
(window as any).__TAURI_INTERNALS__={invoke:async(command:string,args:any)=>{
  state.events.push(command);
  if(command==='browser_keychain') {state.nativeCalls++;if(Object.keys(args).some(key=>/password|secret|username/i.test(key))) throw Error('secret crossed UI');if(location.search==='?unknown')throw Error('connection lost');if(location.search==='?busy'&&state.nativeCalls===1)throw 'busy';return 'saved';}
  if(command!=='agent_runtime_request')throw Error('unexpected command');
  const body=args.body;
  if(args.path==='/api/agent-runtime/mail-accounts'&&body.operation==='registry-register'&&body.address==='fixture@naver.com'){state.mailRegistrations++;return {status:200,body:{success:true}};}
  if(body.operation==='pending')return {status:200,body:{success:true,request:state.request?.state==='pending'?state.request:null}};
  if(body.operation==='claim') {if(state.request?.state!=='pending')return {status:200,body:{success:true,request:null}};state.request.state='opening';return {status:200,body:{success:true,request:{...state.request}}};}
  if(body.operation==='release') {const released=state.request?.state==='opening';if(released)state.request.state='pending';return {status:200,body:{success:true,released}};}
  if(body.operation==='cancel') {state.request.state='cancelled';return {status:200,body:{success:true,cancelled:true}};}
  if(body.operation==='finish') {state.request.state=body.result;return {status:200,body:{success:true,request:{...state.request}}};}
  throw Error('unexpected operation');
}};
createRoot(document.getElementById('root')!).render(<WorkroomVaultCard sessionId="fixture_session" targetId="fixture_project" visible/>);
