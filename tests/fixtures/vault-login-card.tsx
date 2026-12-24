import React from 'react';
import {createRoot} from 'react-dom/client';
import {WorkroomVaultLoginCard} from '../../src/WorkroomVaultLoginCard';
const grant='b'.repeat(64);
const login:any={requestId:'a'.repeat(64),sessionId:'fixture_session',targetId:'fixture_project',agent:'codex',accountId:'host-default',accountLabel:'개인',origin:'https://auth.openai.com',mailAddress:'fixture@naver.com',state:'pending',flow:'waiting',expiresAt:Date.now()+600000};
const state:any={login,use:null,approvalCalls:0,fillCalls:0,opened:0,events:[]};(window as any).vaultLoginFixture=state;
window.addEventListener('agentstoz-vault-login-url',(event:any)=>{if(event.detail?.url==='https://auth.openai.com/login?state=fixture')state.opened++;});
(window as any).__TAURI_INTERNALS__={invoke:async(command:string,args:any)=>{
 state.events.push(command);
 if(Object.keys(args??{}).some(key=>/password|secret|codeValue/i.test(key)))throw Error('secret crossed UI');
 if(command==='account_vault_approve'){state.approvalCalls++;if(location.search==='?unknown')throw Error('connection lost');if(location.search==='?busy'&&state.approvalCalls===1)throw 'busy';return {state:'approved',grantId:grant};}
 if(command==='account_vault_fill'){state.fillCalls++;return {outcome:args.operation==='mail-code'?'link-opened':'filled'};}
 if(command!=='agent_runtime_request')throw Error('unexpected command');
 const b=args.body;
 if(b.operation==='login-pending')return {status:200,body:{success:true,request:state.login.state==='pending'?state.login:null}};
 if(b.operation==='login-current')return {status:200,body:{success:true,request:state.login.state==='approved'?state.login:null}};
 if(b.operation==='use-pending')return {status:200,body:{success:true,request:state.use?.state==='pending'?state.use:null}};
 if(b.operation==='login-claim'){if(state.login.state!=='pending')return {status:200,body:{success:true,request:null}};state.login.state='approving';return {status:200,body:{success:true,request:{...state.login}}};}
 if(b.operation==='login-release'){const released=state.login.state==='approving';if(released)state.login.state='pending';return {status:200,body:{success:true,released}};}
 if(b.operation==='login-cancel'){state.login.state='cancelled';return {status:200,body:{success:true,cancelled:true}};}
 if(b.operation==='login-finish'){state.login.state=b.result;state.login.grantId=b.grantId;if(b.result==='approved')state.login.flow='ready';return {status:200,body:{success:true,request:{...state.login}}};}
 if(b.operation==='login-page'){if(state.login.flow==='ready'){state.login.flow='opened';return {status:200,body:{success:true,page:{flow:'ready',url:'https://auth.openai.com/login?state=fixture',agent:'codex'}}};}return {status:200,body:{success:true,page:{flow:state.login.flow,agent:'codex'}}};}
 if(b.operation==='use-claim'){if(state.use?.state!=='pending')return {status:200,body:{success:true,request:null}};state.use.state='working';return {status:200,body:{success:true,request:{...state.use}}};}
 if(b.operation==='use-finish'){state.use.state=b.result;return {status:200,body:{success:true,request:{...state.use}}};}
 throw Error('unexpected operation');
}};
createRoot(document.getElementById('root')!).render(<WorkroomVaultLoginCard sessionId="fixture_session" targetId="fixture_project" visible/>);
