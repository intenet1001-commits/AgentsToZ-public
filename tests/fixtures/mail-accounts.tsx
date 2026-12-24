import React from 'react';
import {createRoot} from 'react-dom/client';
import {MailAccountLink,MailAccountsPanel} from '../../src/MailAccountsPanel';
import '../../src/index.css';

Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit',configurable:true});
(window as any).isTauri=true;
const state:any={version:1,addresses:[],bindings:[],calls:[],keychain:[]};(window as any).mailFixture=state;
(window as any).__TAURI_INTERNALS__={invoke:async(command:string,args:any)=>{
 state.calls.push({command,args});
 if(command==='browser_keychain'){
  if(Object.keys(args).some(k=>/password|secret|code/i.test(k)))throw Error('secret in UI');
  if(args.operation==='save'&&args.verifyMail!==true)throw Error('connection check was not requested');
  state.keychain.push(args.operation);if(args.operation==='save'&&location.search==='?unknown')throw Error('unknown');
  if(args.operation==='save'&&location.search==='?focus-lost')return 'focus-lost';
  if(args.operation==='save'&&location.search==='?not-focused')throw 'not-focused';
  if(args.operation==='save'&&location.search==='?invalid')throw 'invalid';
  if(args.operation==='verify')return 'mail-connected';
  return args.operation==='save'?(location.search==='?unavailable'?'saved-mail-unavailable':'saved-mail-connected'):'removed';
 }
 if(command==='open_preferred_browser')return;
 if(command!=='agent_runtime_request'||args.path!=='/api/agent-runtime/mail-accounts')throw Error('unexpected command');
 const b=args.body;if(Object.keys(b).some(k=>/password|secret|code/i.test(k)))throw Error('secret in metadata');
 if(b.operation==='registry-register'&&!state.addresses.includes(b.address))state.addresses.push(b.address);
 if(b.operation==='registry-remove'){state.addresses=state.addresses.filter((v:string)=>v!==b.address);state.bindings=state.bindings.filter((v:any)=>v.address!==b.address);}
 if(b.operation==='registry-bind'){state.bindings=state.bindings.filter((v:any)=>v.agent!==b.agent||v.accountId!==b.accountId);if(b.address)state.bindings.push({agent:b.agent,accountId:b.accountId,address:b.address});}
 return {status:200,body:{success:true,registry:{version:1,addresses:[...state.addresses],bindings:state.bindings.map((v:any)=>({...v}))}}};
}};
const lang=location.search==='?en'?'en':'ko';
createRoot(document.getElementById('root')!).render(<><MailAccountsPanel lang={lang} guided={location.search==='?guided'}/><MailAccountLink agent="codex" accountId="host-default" label="Codex" lang={lang}/></>);
