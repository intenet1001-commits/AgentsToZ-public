import {createHash} from 'node:crypto';
import {readSync} from 'node:fs';
import {withLocalRegularFile} from './localMetadataFile';
import {maskedCliAccountIdentity, type CliAccountAgent} from './cliAccountProtocol';

function accountId(value:unknown):string|null {
  return typeof value==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

/**
 * Only a local display hint. Never use this comparison for login, authorization or switching profiles.
 * `masked` is made here, from the address the CLI itself stored (Codex: the id_token's claims; Claude: `oauthAccount`), and
 * the full address goes no further than this function.
 */
export function parseCliAccountIdentity(agent:CliAccountAgent,text:string):{id:string;masked:string|null}|null {
  const file=JSON.parse(text);
  if(agent==='claude'){
    const id=accountId(file?.oauthAccount?.accountUuid);
    return id?{id,masked:maskedCliAccountIdentity(file?.oauthAccount?.emailAddress)}:null;
  }
  if(agent!=='codex'||file.auth_mode && file.auth_mode!=='chatgpt')return null;
  const tokens=file.tokens;
  const ids=[tokens?.account_id,file.account_id,tokens?.chatgpt_account_id,file.chatgpt_account_id];
  let masked:string|null=null;
  if(typeof tokens?.id_token==='string'){
    const parts=tokens.id_token.split('.');
    if(parts.length!==3)return null;
    const claims=JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    const auth=claims?.['https://api.openai.com/auth'];
    ids.push(auth?.chatgpt_account_id,claims?.chatgpt_account_id);
    masked=maskedCliAccountIdentity(claims?.email,auth?.chatgpt_plan_type);
  }
  const present=ids.filter(id=>id!=null);
  const id=present.length && present.every(id=>id===present[0]) ? accountId(present[0]) : null;
  return id?{id,masked}:null;
}

export interface CliAccountIdentityHint {digest:string|null;masked:string|null}
/** Process-local only. Cache file identity, an account digest and the masked login, never parsed contents, email or credentials. */
export class CliAccountIdentity {
  private cache=new Map<string,{stamp:string}&CliAccountIdentityHint>();
  read(agent:CliAccountAgent,path:string):string|null {return this.describe(agent,path)?.digest??null;}
  describe(agent:CliAccountAgent,path:string):CliAccountIdentityHint|null {
    return withLocalRegularFile(path,(fd,stat)=>{
      const max=agent==='claude'?8*1024*1024:65536;
      if(stat.nlink!==1 || stat.size<=0 || stat.size>max || process.platform!=='win32' &&
        (stat.uid!==process.getuid?.() || (stat.mode & (agent==='codex'?0o077:0o022))!==0))return null;
      const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
      const previous=this.cache.get(path);
      if(previous?.stamp===stamp)return {digest:previous.digest,masked:previous.masked};
      const bytes=Buffer.alloc(stat.size);
      let digest:string|null=null,masked:string|null=null;
      try{
        let n=0;
        while(n<bytes.length){const size=readSync(fd,bytes,n,bytes.length-n,n);if(!size)return null;n+=size;}
        const parsed=parseCliAccountIdentity(agent,bytes.toString('utf8'));
        if(parsed){digest=createHash('sha256').update(agent).update('\0').update(parsed.id).digest('hex');masked=parsed.masked;}
      }catch{/* Absent, inconsistent or unreadable identity stays separate. */}
      finally{bytes.fill(0);}
      if(this.cache.size>=64)this.cache.clear();
      this.cache.set(path,{stamp,digest,masked});
      return {digest,masked};
    });
  }
}
