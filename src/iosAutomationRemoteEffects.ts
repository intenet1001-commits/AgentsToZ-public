import {execFile} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {IosRemoteWdaEffects} from './iosAutomationRemoteHost';

/** Largest WDA answer read (a full-resolution screenshot in base64 or a deep accessibility tree). */
const WDA_RESPONSE_MAX_BYTES=24*1024*1024;

/**
 * The real WDA and image effects of remote iPhone automation. WDA is reached only at the address this Mac's own
 * IosAutomationHost reported; `path` is one of the fixed routes src/iosAutomationRemoteHost.ts names.
 */
export function createIosRemoteWdaEffects():IosRemoteWdaEffects{
  return {
    async request(baseUrl,method,path,body,timeoutMs){
      if(!/^http:\/\/(\[[0-9a-f:]+\]|[0-9.]+|localhost):\d{2,5}$/i.test(baseUrl)||!path.startsWith('/'))throw Error('WDA address refused');
      const response=await fetch(baseUrl+path,{method,redirect:'error',signal:AbortSignal.timeout(timeoutMs),
        ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
      const text=await response.text();
      if(text.length>WDA_RESPONSE_MAX_BYTES)throw Error('WDA response too large');
      let json:unknown=null;try{json=text?JSON.parse(text):null;}catch{json=null;}
      return {status:response.status,body:json};
    },
    async shrinkPng(png,width){
      // sips with a fixed argv in a private temp folder; nothing is interpolated into shell text.
      const dir=mkdtempSync(join(tmpdir(),'atz-ios-shot-'));
      try{
        const input=join(dir,'in.png'),output=join(dir,'out.png');
        writeFileSync(input,png,{mode:0o600});
        await new Promise<void>((resolve,reject)=>execFile('/usr/bin/sips',['-s','format','png','--resampleWidth',String(Math.max(1,Math.round(width))),input,'--out',output],
          {timeout:10_000,maxBuffer:1024*1024},error=>error?reject(error):resolve()));
        return new Uint8Array(readFileSync(output));
      }finally{rmSync(dir,{recursive:true,force:true});}
    },
  };
}
