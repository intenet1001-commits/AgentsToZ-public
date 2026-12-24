import {spawn} from 'node:child_process';

/**
 * Whether one macOS login-keychain item exists, and when it was last changed — from its attributes only (2026-12-12, 기기 이전).
 * `security find-generic-password -s <service> -a <account>` without `-g`/`-w` prints the item's attributes and never its
 * secret, so no keychain access sheet appears and no value reaches this process. Measured 2026-12-12 on this Mac: an item
 * written with `Bun.secrets.set` is in the login keychain, this finds it, and its `mdat` moves when the value is set again
 * (one-second resolution); a missing item exits 44. Only `mdat` is kept from the output — everything else is dropped.
 * Off macOS this answers `unknown` (Windows has no attribute-only path here yet).
 * Server-only.
 */
export type KeychainItemState={state:'present';modifiedAt:string|null}|{state:'absent'}|{state:'unknown'};
export type KeychainAttributeRunner=(args:string[])=>Promise<{code:number|null;text:string}>;

const runSecurity:KeychainAttributeRunner=args=>new Promise(resolve=>{
  let child:ReturnType<typeof spawn>;
  try{child=spawn('/usr/bin/security',args,{stdio:['ignore','pipe','ignore']});}catch{resolve({code:null,text:''});return;}
  let text='',done=false,overflow=false;
  const timer=setTimeout(()=>child.kill('SIGKILL'),5000);timer.unref?.();
  child.stdout!.on('data',(b:Buffer)=>{if(text.length+b.length>16_384){overflow=true;child.kill('SIGKILL');}else text+=b.toString('utf8');});
  const finish=(code:number|null)=>{if(done)return;done=true;clearTimeout(timer);resolve({code:overflow?null:code,text:overflow?'':text});};
  child.on('error',()=>finish(null));child.on('close',finish);
});

/** The `mdat` attribute as an ISO time, or null when the output has none. Exported for tests. */
export function keychainModificationDate(output:string):string|null{
  const m=/"mdat"<timedate>=(?:0x[0-9A-Fa-f]+\s+)?"(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z/.exec(output);
  return m?`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`:null;
}

export async function keychainItemState(service:string,account:string,o:{platform?:string;run?:KeychainAttributeRunner}={}):Promise<KeychainItemState>{
  if((o.platform??process.platform)!=='darwin')return {state:'unknown'};
  // Never `-g` or `-w`: those print the secret.
  const r=await (o.run??runSecurity)(['find-generic-password','-s',service,'-a',account]);
  if(r.code===44)return {state:'absent'};
  if(r.code!==0)return {state:'unknown'};
  return {state:'present',modifiedAt:keychainModificationDate(r.text)};
}
