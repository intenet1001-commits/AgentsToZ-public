import React from 'react';
import {createRoot} from 'react-dom/client';
import {invoke} from '@tauri-apps/api/core';
import {terminalLocalRequest} from '../../../src/aiTerminalClient';
import {HelpdeskPanel} from '../../../src/HelpdeskPanel';
import {HelpdeskToolSetupWindow,useHelpdeskToolSetupPresenter} from '../../../src/HelpdeskToolSetupWindow';
import type {HelpdeskView} from '../../../src/helpdeskHost';
import type {ToolSetupReceipt} from '../../../src/helpdeskToolSetup';

async function waitFor<T>(read:()=>T|Promise<T>,label:string):Promise<NonNullable<T>> {
  for(let i=0;i<110;i++){
    const value=await read();
    if(value)return value as NonNullable<T>;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error(label);
}

export async function exerciseNativeToolSetupWindow() {
  createRoot(document.getElementById('root')!).render(<HelpdeskToolSetupWindow/>);
  const input=await waitFor(()=>document.querySelector<HTMLInputElement>('input[type=password]'),'Native key input did not open');
  const source=document.querySelector('main')?.textContent?.includes('연결된 외부 에이전트')?'mcp':'helpdesk';
  input.value='isolated-native-key-for-'+source;
  input.form!.requestSubmit();
  await waitFor(()=>document.querySelector('[role=status]')?.textContent?.includes('API 키 저장 완료'),'Native key save was not confirmed');
  const close=[...document.querySelectorAll('button')].find(button=>button.textContent==='닫기');
  if(!close)throw Error('Native key window has no close button');
  close.click();
}

const status=async():Promise<HelpdeskView>=>({checkedAt:null,connections:{codex:'signed-out',claude:'signed-out'},jobs:[],revision:1});
function HelpdeskQa(){
  useHelpdeskToolSetupPresenter(true);
  return <HelpdeskPanel standalone transport={status} onClose={()=>{}} onAction={()=>{}}/>;
}

export async function exerciseNativeToolSetup() {
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host);
  const qa=(operation:string)=>terminalLocalRequest('/qa-helpdesk',{operation});
  const waitForSaved=async(operation:string,source:'helpdesk'|'mcp')=>{
    const receipt=await waitFor<ToolSetupReceipt|null>(async()=>{
      const result=await qa(operation);
      return result.setup?.state==='saved'?result.setup:null;
    },'No saved receipt from the native '+source+' window');
    if(receipt.source!==source||receipt.tool!=='gemini-live')throw Error('Native key receipt belongs to another request');
    await waitFor(async()=>!await invoke<boolean>('qa_tool_window_exists'),'The native key window did not close');
  };
  try{
    root.render(<HelpdeskQa/>);
    const button=await waitFor(()=>[...host.querySelectorAll('button')].find(item=>item.textContent==='Gemini Live API 키 입력'),'Helpdesk setup entry missing');
    button.click();
    await waitForSaved('helpdesk-status','helpdesk');
    const result=await qa('mcp-start');
    if(result.setup?.state!=='pending')throw Error('External MCP did not request a native window');
    await waitForSaved('mcp-status','mcp');
  }finally{
    root.unmount();
    host.remove();
  }
}
