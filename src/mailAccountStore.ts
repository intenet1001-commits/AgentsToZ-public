import {isAbsolute,join} from 'node:path';
import {cliAccountsRoot} from './cliAccountStore';
import {mailVaultSlot} from './accountVault';
import {mailAccountGuide} from './mailAccountGuide';
import {cliAccountAgent,cliAccountId,type CliAccountAgent} from './cliAccountProtocol';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {withOwnedPortalFileLock} from './portalFileLock';

export type MailBinding={agent:CliAccountAgent;accountId:string;address:string};
export type MailAccountSnapshot={version:1;addresses:string[];bindings:MailBinding[]};
const empty=():MailAccountSnapshot=>({version:1,addresses:[],bindings:[]});
const normalized=(address:unknown):address is string=>typeof address==='string'&&mailVaultSlot(address)===`mail:${address}`&&!!mailAccountGuide(address);

/** Public metadata only. App passwords stay exclusively in the native Keychain. */
export class MailAccountStore {
 readonly file:string;
 constructor(private readonly root:string){if(!isAbsolute(root))throw Error('메일 계정 저장 위치를 확인하세요.');this.file=join(root,'cli-accounts-v1','mail-accounts.json');}
 read():MailAccountSnapshot {
  if(!cliAccountsRoot(this.root))return empty();
  const text=readPrivateFileStrict(this.file);if(text===null){if(pathEntryExists(this.file))throw Error('메일 계정 목록을 읽을 수 없습니다.');return empty();}
  if(text.length>64*1024)throw Error('메일 계정 목록의 크기를 확인하세요.');
  let value:MailAccountSnapshot;try{value=JSON.parse(text);}catch{throw Error('메일 계정 목록을 읽을 수 없습니다.');}
  if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='addresses,bindings,version'||value.version!==1||!Array.isArray(value.addresses)||value.addresses.length>64||!value.addresses.every(normalized)||new Set(value.addresses).size!==value.addresses.length||!Array.isArray(value.bindings)||value.bindings.length>128)throw Error('메일 계정 목록 형식을 확인하세요.');
  const keys=new Set<string>();for(const b of value.bindings){
   if(!b||typeof b!=='object'||Object.keys(b).sort().join(',')!=='accountId,address,agent'||!cliAccountAgent(b.agent)||!cliAccountId(b.accountId)||!normalized(b.address)||!value.addresses.includes(b.address))throw Error('메일 계정 연결 형식을 확인하세요.');
   const key=`${b.agent}:${b.accountId}`;if(keys.has(key))throw Error('중복된 메일 계정 연결이 있습니다.');keys.add(key);
  }
  return {version:1,addresses:[...value.addresses],bindings:value.bindings.map(b=>({...b}))};
 }
 lookup(agent:CliAccountAgent,accountId:string):string|undefined {return this.read().bindings.find(b=>b.agent===agent&&b.accountId===accountId)?.address;}
 async change(operation:'register'|'remove'|'bind',input:{address:string|null;agent?:CliAccountAgent;accountId?:string}):Promise<MailAccountSnapshot>{
  if(!['register','remove','bind'].includes(operation)||input.address!==null&&!normalized(input.address)||operation!=='bind'&&input.address===null||operation==='bind'&&(!cliAccountAgent(input.agent)||!cliAccountId(input.accountId)))throw Error('메일 계정 요청을 확인하세요.');
  cliAccountsRoot(this.root,true);
  return withOwnedPortalFileLock(this.file+'.lock',()=>{
   const current=this.read();
   if(operation==='register'&&input.address&&!current.addresses.includes(input.address)){if(current.addresses.length>=64)throw Error('메일 계정은 최대 64개까지 등록할 수 있습니다.');current.addresses.push(input.address);}
   if(operation==='remove'&&input.address){current.addresses=current.addresses.filter(a=>a!==input.address);current.bindings=current.bindings.filter(b=>b.address!==input.address);}
   if(operation==='bind'){
    if(input.address&&!current.addresses.includes(input.address))throw Error('등록된 메일 계정을 선택하세요.');
    current.bindings=current.bindings.filter(b=>b.agent!==input.agent||b.accountId!==input.accountId);
    if(input.address){if(current.bindings.length>=128)throw Error('메일 연결 한도에 도달했습니다.');current.bindings.push({agent:input.agent!,accountId:input.accountId!,address:input.address});}
   }
   writePrivateFileAtomically(this.root,this.file,JSON.stringify(current));return current;
  },{label:'mail accounts',attempts:50,retryMs:20,deadOwnerRecoveryClass:'manual',canRecoverDeadOwner:()=>false});
 }
}
