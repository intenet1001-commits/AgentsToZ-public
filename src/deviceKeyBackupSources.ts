import {randomUUID} from 'node:crypto';
import type {ExternalAiKeyring,ExternalAiSecrets} from './external-ai/keyring';
import {ExternalAiRequestError} from './external-ai/errors';
import type {PlatformCliStore} from './platformCliStore';
import {platformCliManagedId} from './platformCliProtocol';
import {validatePlatformCliCredential} from './platformCliStore';
import {sameDeviceKeyValue} from './deviceKeyBackupCrypto';
import {DeviceKeyWriteError,type DeviceKeyBackupSource,type DeviceKeyBackupStoredEntry} from './deviceKeyBackupHost';
import {keychainItemState,type KeychainItemState} from './keychainItemAttributes';
import {GEMINI_VOICE_AES_KEYCHAIN} from './geminiVoiceSettingsHost';

/**
 * The real stores behind the 인증키 백업 파일 (src/deviceKeyBackupHost.ts). Each adapter uses the store's own write path, so
 * an imported key is checked and recorded exactly as one typed on this device:
 * - external AI (Tavily, Jev): `ExternalAiKeyring.add` — its label rules, its duplicate check, its pending → active rows;
 * - voice OpenAI: `VoiceCredentials.configure` — the keychain write, read back, and `settings.json`;
 * - voice Gemini: the Gemini voice settings' own `save` (src/geminiVoiceSettingsHost.ts) — the key encrypted under its
 *   keychain-held AES key, exactly as typed in 음성 설정;
 * - KAT: the same keychain item the phone pilot reads (src/delegatedPhoneKat.ts `KAT_CLOUD_KEYCHAIN`);
 * - project GitHub accounts: `PlatformCliStore.create` — a new, unchecked account; the person binds projects on this device.
 *   Logins of the gh CLI itself (`pcli_gh_*`) are the CLI's own and are not copied (re-login), like Claude·Codex.
 * `inventory()` never reads a value: names from each store's own list, presence and change markers from keychain attributes
 * (src/keychainItemAttributes.ts) or the store's own record. Errors carry closed codes only. Server-only.
 */
type ItemState=(service:string,account:string)=>Promise<KeychainItemState>;
const defaultItemState:ItemState=(service,account)=>keychainItemState(service,account);

const codeOf=(error:unknown)=>error instanceof ExternalAiRequestError?error.code:'KEY_STORE_FAILED';

export function externalAiKeySource(id:'ext-ai.tavily'|'ext-ai.jev',keyring:ExternalAiKeyring,secrets:ExternalAiSecrets,keychainService:string,itemState:ItemState=defaultItemState):DeviceKeyBackupSource{
  const active=()=>keyring.listSync().keys.filter(k=>k.phase==='active');
  return {
    id,
    // The marker is the row's key ID: a new value is always a new row (keyring.add), never a rewrite of the same ID.
    // A row whose keychain item is gone (attributes say absent) is listed as missing — the same rows `read` skips.
    async inventory(){
      return Promise.all(active().map(async row=>{
        const item=await itemState(keychainService,row.keyId);
        return {name:row.label,marker:row.keyId,...(item.state==='absent'?{missing:true}:{})};
      }));
    },
    async read(){
      const out:(DeviceKeyBackupStoredEntry&{marker:string})[]=[];
      for(const row of active()){
        const value=await secrets.get(keychainService,row.keyId);
        // A row whose keychain item is gone has nothing to carry; the store shows it as broken on its own screen.
        if(value)out.push({name:row.label,value,meta:{monthlyCap:row.monthlyCap},marker:row.keyId});
      }
      return out;
    },
    async write(entry,mode){
      if(mode==='replace')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_INVALID');
      try{
        await keyring.add({key:entry.value,label:entry.name,...(entry.meta&&entry.meta.monthlyCap!==undefined?{monthlyCap:entry.meta.monthlyCap}:{}),expectedRevision:keyring.listSync().revision});
        return 'written';
      }catch(error){
        const code=codeOf(error);
        if(code==='EXT_AI_KEY_DUPLICATE')return 'already';
        // A keychain set past its deadline may still land (keyring.ts): not a definite failure.
        throw new DeviceKeyWriteError(code==='EXT_AI_KEYCHAIN_UNAVAILABLE'||code==='KEY_STORE_FAILED'?'unknown':'failed',code);
      }
    },
  };
}

/** The part of `VoiceCredentials` this needs (src/voiceCredentials.ts). */
export interface VoiceKeyStore {
  status():{keySource?:string};
  key():Promise<string>;
  configure(request:{action:'configure';requestId:string;apiKey:string}):Promise<unknown>;
}
const VOICE_NAME='OpenAI Realtime';
/** The voice key's keychain item (src/voiceCredentials.ts SERVICE/ACCOUNT). */
export const VOICE_OPENAI_KEYCHAIN={service:'com.agentstoz.voice.openai.v1',account:'realtime'} as const;
export function voiceKeySource(voice:()=>VoiceKeyStore,itemState:ItemState=defaultItemState):DeviceKeyBackupSource{
  // A key from AGENTSTOZ_VOICE_API_KEY lives in the environment, not on this device's keychain: nothing to carry.
  const stored=()=>voice().status().keySource==='keychain';
  // The keychain item's modification date, from its attributes (null off macOS: 「확인할 수 없음」).
  const marker=async():Promise<{marker:string|null;missing:boolean}>=>{
    const item=await itemState(VOICE_OPENAI_KEYCHAIN.service,VOICE_OPENAI_KEYCHAIN.account);
    return item.state==='present'?{marker:item.modifiedAt,missing:false}:{marker:null,missing:item.state==='absent'};
  };
  return {
    id:'voice.openai',
    async inventory(){
      if(!stored())return [];
      const m=await marker();
      return [{name:VOICE_NAME,marker:m.marker,...(m.missing?{missing:true}:{})}];
    },
    // The same rule as `inventory`: an item the attributes say is gone is listed as missing there and carried by nobody here,
    // so it can never stop the whole file (finding, 2026-12-12). The marker is read before the value: a save in between then
    // shows as 「바뀜」, never as a file that holds the old value under the new marker.
    async read(){
      if(!stored())return [];
      const m=await marker();
      if(m.missing)return [];
      return [{name:VOICE_NAME,value:await voice().key(),marker:m.marker}];
    },
    async write(entry,mode){
      if(mode==='keep-both')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_INVALID');
      if(stored()){try{if(sameDeviceKeyValue(await voice().key(),entry.value))return 'already';}catch{}}
      if(mode==='new'&&stored())throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_REQUIRED');
      try{await voice().configure({action:'configure',requestId:randomUUID(),apiKey:entry.value});}
      catch{throw new DeviceKeyWriteError('unknown','VOICE_KEY_WRITE');}
      return 'written';
    },
  };
}

/** One fixed keychain item. `item` reads its attributes only (presence and modification date) — never the value. */
export interface SingleSecret {get():Promise<string|null>;set(value:string):Promise<void>;item():Promise<KeychainItemState>}
const KAT_NAME='KAT Cloud';
export function katKeySource(secret:SingleSecret):DeviceKeyBackupSource{
  return {
    id:'call.kat',
    // Presence from the item's attributes, not its value (the comment on DeviceKeyBackupSource.inventory). A store that
    // cannot say throws, so the row reads 「확인하지 못함」 instead of 「없음」.
    async inventory(){
      const item=await secret.item();
      if(item.state==='unknown')throw new Error('KAT_KEY_UNKNOWN');
      return item.state==='present'?[{name:KAT_NAME,marker:item.modifiedAt}]:[];
    },
    async read(){
      // Marker first, then the value (the voice key's comment above).
      const item=await secret.item();
      const v=await secret.get();if(!v)return [];
      return [{name:KAT_NAME,value:v,marker:item.state==='present'?item.modifiedAt:null}];
    },
    async write(entry,mode){
      if(mode==='keep-both')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_INVALID');
      const current=await secret.get().catch(()=>{throw new DeviceKeyWriteError('failed','KAT_KEY_UNREADABLE');});
      if(current&&sameDeviceKeyValue(current,entry.value))return 'already';
      if(current&&mode!=='replace')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_REQUIRED');
      try{await secret.set(entry.value);}catch{throw new DeviceKeyWriteError('unknown','KAT_KEY_WRITE');}
      if(!sameDeviceKeyValue((await secret.get().catch(()=>null))??'',entry.value))throw new DeviceKeyWriteError('unknown','KAT_KEY_READBACK');
      return 'written';
    },
  };
}
/** Bun's keychain for one fixed item: the KAT key (service and name from src/delegatedPhoneKat.ts). `Bun.secrets` writes the login
 *  keychain with the name as the account (measured 2026-12-12), so the attribute read finds the same item.
 *  Off macOS there is no attribute-only read (src/keychainItemAttributes.ts answers `unknown`), so presence comes from the store
 *  itself as it did before 2026-12-12 (Windows Credential Manager shows no access sheet) — present with no change marker, or
 *  absent. Without this a Windows device with no KAT was 「확인하지 못함」 forever and 반납 점검 asked for a file Windows cannot
 *  make (finding, 2026-12-12). On macOS an `unknown` stays `unknown`: the value is never read just to answer presence there. */
export function bunSingleSecret(item:{service:string;name:string},itemState:ItemState=defaultItemState,o:{platform?:string;api?:BunSecretsApi}={}):SingleSecret{
  const api=()=>{const s=o.api??(globalThis as {Bun?:{secrets?:BunSecretsApi}}).Bun?.secrets;if(!s)throw Error('no-credential-store');return s;};
  const get=async()=>{const v=await api().get(item);return typeof v==='string'&&v?v:null;};
  return {get,async set(value){await api().set({...item,value});},
    async item(){
      const state=await itemState(item.service,item.name);
      if(state.state!=='unknown'||(o.platform??process.platform)==='darwin')return state;
      try{return (await get())?{state:'present',modifiedAt:null}:{state:'absent'};}catch{return {state:'unknown'};}
    }};
}
type BunSecretsApi={get(o:{service:string;name:string}):Promise<string|null|undefined>;set(o:{service:string;name:string;value:string}):Promise<unknown>};

/** The part of the Gemini voice settings host this needs (src/geminiVoiceSettingsHost.ts). */
export interface GeminiKeyStore {
  status():{supported:boolean;configured:boolean;model:string};
  /** The stored key's per-save marker (the settings' random nonce): non-secret, new on every save. */
  keyMarker():string|null;
  runtimeKey():Promise<string>;
  perform(request:{operation:'save';apiKey:string;model:string}):Promise<unknown>;
}
const GEMINI_NAME='Gemini Live';
export function geminiKeySource(gemini:()=>GeminiKeyStore,itemState:ItemState=defaultItemState):DeviceKeyBackupSource{
  // The settings file (no network) — the same read as the voice settings screen's status.
  const stored=()=>{const s=gemini().status();return s.supported&&s.configured;};
  // The settings file holds the key encrypted; the AES key that opens it is a keychain item (attributes only). Settings without
  // that item cannot be opened by anyone: listed as missing and carried by nobody — never a read that stops the whole file
  // (finding, 2026-12-12). Off macOS (DPAPI) the attributes say `unknown` and the key is listed as before.
  const aesGone=async()=>(await itemState(GEMINI_VOICE_AES_KEYCHAIN.service,GEMINI_VOICE_AES_KEYCHAIN.account)).state==='absent';
  return {
    id:'voice.gemini',
    async inventory(){
      if(!stored())return [];
      return [{name:GEMINI_NAME,marker:gemini().keyMarker(),...(await aesGone()?{missing:true}:{})}];
    },
    async read(){
      if(!stored()||await aesGone())return [];
      const marker=gemini().keyMarker();
      return [{name:GEMINI_NAME,value:await gemini().runtimeKey(),marker}];
    },
    async write(entry,mode){
      if(mode==='keep-both')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_INVALID');
      const status=gemini().status();
      if(!status.supported)throw new DeviceKeyWriteError('failed','GEMINI_KEY_UNSUPPORTED');
      if(status.configured){try{if(sameDeviceKeyValue(await gemini().runtimeKey(),entry.value))return 'already';}catch{}}
      if(mode==='new'&&status.configured)throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_REQUIRED');
      // The saved model stays; a device without settings gets the default the screen would show.
      try{await gemini().perform({operation:'save',apiKey:entry.value,model:status.model});}
      catch{throw new DeviceKeyWriteError('unknown','GEMINI_KEY_WRITE');}
      return 'written';
    },
  };
}

export function githubAccountKeySource(store:()=>PlatformCliStore):DeviceKeyBackupSource{
  const managed=()=>store().list('github').filter(a=>platformCliManagedId(a.id));
  return {
    id:'platform-cli.github',
    // The marker is the account's own revision, which the store moves whenever its credential changes (platformCliStore.ts).
    async inventory(){return managed().map(a=>({name:a.label,marker:`${a.id}:${a.revision}`}));},
    async read(){
      const out:(DeviceKeyBackupStoredEntry&{marker:string})[]=[];
      for(const account of managed())out.push({name:account.label,value:await store().credential(account),marker:`${account.id}:${account.revision}`});
      return out;
    },
    async write(entry,mode){
      if(mode==='replace')throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_INVALID');
      try{validatePlatformCliCredential('github',entry.value);}catch{throw new DeviceKeyWriteError('failed','GITHUB_TOKEN_SHAPE');}
      if(store().matchCredential('github',entry.value))return 'already';
      const taken=new Set(managed().map(a=>a.label));
      if(mode==='new'&&taken.has(entry.name))throw new DeviceKeyWriteError('failed','KEY_BACKUP_DECISION_REQUIRED');
      // 「둘 다 둠」: account names are unique per CLI, so the imported one gets a marked name.
      let label=entry.name;
      for(let n=1;taken.has(label);n++)label=`${entry.name.slice(0,52)} (가져옴${n>1?` ${n}`:''})`;
      try{await store().create('github',label,entry.value,`key-backup-${randomUUID()}`);}
      catch{throw new DeviceKeyWriteError('unknown','GITHUB_ACCOUNT_WRITE');}
      return 'written';
    },
  };
}
