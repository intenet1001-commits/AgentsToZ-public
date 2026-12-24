import {createCipheriv,createDecipheriv,randomBytes,scrypt} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {appendFile,open,rm,stat,writeFile} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {checkDeviceKeyBackupPassphrase,DEVICE_KEY_BACKUP_KDF} from './deviceKeyBackupCrypto';

export const CLOUD_BACKUP_FILE_LIMIT=48*1024;
export const CLOUD_BACKUP_ASSET_LIMIT=2*1024**3-1;
export const CLOUD_BACKUP_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const CLOUD_BACKUP_REPO=/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

export class DeviceCloudBackupError extends Error{
  constructor(readonly code:string,message:string,readonly status=400){super(message);}
}

export interface DeviceCloudRepository{repository:string;repositoryId:number;createdForBackup:boolean}
export interface DeviceCloudBackupCatalog{
  vaultId:string;
  sourceDevice?:string;
  key:Buffer;
  repositories:DeviceCloudRepository[];
}
export type DeviceCloudBackupKey=Pick<DeviceCloudBackupCatalog,'vaultId'|'key'>&DeviceCloudRepository;

function catalogRepositories(value:unknown):DeviceCloudRepository[]{
  if(!Array.isArray(value)||value.length>256)throw invalid();
  const ids=new Set<number>();
  return value.map(entry=>{
    if(!Array.isArray(entry)||entry.length!==3||typeof entry[0]!=='string'||!CLOUD_BACKUP_REPO.test(entry[0])
      ||!Number.isSafeInteger(entry[1])||entry[1]<=0||ids.has(entry[1])||(entry[2]!==0&&entry[2]!==1))throw invalid();
    ids.add(entry[1]);
    return {repository:entry[0],repositoryId:entry[1],createdForBackup:entry[2]===1};
  });
}

const invalid=()=>new DeviceCloudBackupError('CLOUD_BACKUP_FILE_INVALID','AgentsToZ GitHub 백업 파일을 선택하세요.');
const unreadable=()=>new DeviceCloudBackupError('CLOUD_BACKUP_UNREADABLE','백업을 열지 못했습니다. 비밀번호가 맞는지, 백업 파일이 바뀌지 않았는지 확인하세요.');
const FORMAT='agentstoz-github-backup-key-v1';
const AAD=Buffer.from(FORMAT);
const MAGIC=Buffer.from('ATZCLOUD1');
const HEADER_BYTES=MAGIC.length+12;
const TAG_BYTES=16;

function derive(passphrase:string,salt:Buffer):Promise<Buffer>{
  const {N,r,p,keyLength}=DEVICE_KEY_BACKUP_KDF;
  return new Promise((resolve,reject)=>scrypt(passphrase.normalize('NFC'),salt,keyLength,{N,r,p,maxmem:256*1024**2},(error,key)=>error?reject(error):resolve(key)));
}

export async function sealDeviceCloudBackupKey(value:DeviceCloudBackupCatalog,passphrase:unknown):Promise<string>{
  const password=checkDeviceKeyBackupPassphrase(passphrase);
  const salt=randomBytes(16),nonce=randomBytes(12);
  const repositories=value.repositories.map(r=>[r.repository,r.repositoryId,r.createdForBackup?1:0]);
  catalogRepositories(repositories);
  const plain=Buffer.from(JSON.stringify({vaultId:value.vaultId,sourceDevice:value.sourceDevice,key:value.key.toString('base64'),repositories}));
  const key=await derive(password,salt);
  try{
    const cipher=createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(AAD);
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    const file=JSON.stringify({format:FORMAT,salt:salt.toString('base64'),nonce:nonce.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')})+'\n';
    if(Buffer.byteLength(file)>CLOUD_BACKUP_FILE_LIMIT)throw new DeviceCloudBackupError('CLOUD_BACKUP_REPOSITORY_LIMIT','백업 파일에 저장할 GitHub 저장소 한도를 넘었습니다.');
    return file;
  }finally{key.fill(0);plain.fill(0);}
}

function bytes(value:unknown,size?:number){
  if(typeof value!=='string'||!value||value.length>CLOUD_BACKUP_FILE_LIMIT||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw invalid();
  const result=Buffer.from(value,'base64');
  if(result.toString('base64')!==value||(size!==undefined&&result.length!==size))throw invalid();
  return result;
}

export async function openDeviceCloudBackupKey(file:unknown,passphrase:unknown):Promise<DeviceCloudBackupCatalog>{
  if(typeof file!=='string'||Buffer.byteLength(file)>CLOUD_BACKUP_FILE_LIMIT)throw invalid();
  let envelope:Record<string,unknown>;
  try{envelope=JSON.parse(file);}catch{throw invalid();}
  if(!envelope||envelope.format!==FORMAT)throw invalid();
  const salt=bytes(envelope.salt,16),nonce=bytes(envelope.nonce,12),tag=bytes(envelope.tag,TAG_BYTES),ciphertext=bytes(envelope.ciphertext);
  let password:string;
  try{password=checkDeviceKeyBackupPassphrase(passphrase);}catch{throw unreadable();}
  const key=await derive(password,salt);
  let plain:Buffer|undefined;
  try{
    const decipher=createDecipheriv('aes-256-gcm',key,nonce,{authTagLength:TAG_BYTES});
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    plain=Buffer.concat([decipher.update(ciphertext),decipher.final()]);
    const value=JSON.parse(plain.toString('utf8'));
    if(typeof value.vaultId!=='string'||!CLOUD_BACKUP_UUID.test(value.vaultId))throw invalid();
    if(value.sourceDevice!==undefined&&(typeof value.sourceDevice!=='string'||!value.sourceDevice.trim()
      ||value.sourceDevice.length>64||/[\x00-\x1f\x7f]/.test(value.sourceDevice)))throw invalid();
    const repositories=catalogRepositories(value.repositories);
    return {vaultId:value.vaultId,sourceDevice:value.sourceDevice,key:bytes(value.key,32),repositories};
  }catch{throw unreadable();}
  finally{key.fill(0);plain?.fill(0);}
}

function assetAad(value:DeviceCloudBackupKey,name:string){
  return Buffer.from(JSON.stringify(['agentstoz-github-backup-asset-v1',value.repositoryId,value.vaultId,name]));
}

/** All paths are within the job's private scratch directory. An unauthenticated output is deleted before returning. */
export async function encryptDeviceCloudAsset(vault:DeviceCloudBackupKey,name:string,source:string,destination:string,signal?:AbortSignal){
  const size=(await stat(source)).size;
  if(size<=0||size+HEADER_BYTES+TAG_BYTES>CLOUD_BACKUP_ASSET_LIMIT)
    throw new DeviceCloudBackupError('CLOUD_BACKUP_ASSET_SIZE','GitHub 백업 파일의 크기 한도를 넘었습니다.');
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',vault.key,nonce);
  cipher.setAAD(assetAad(vault,name));
  await writeFile(destination,Buffer.concat([MAGIC,nonce]),{flag:'wx',mode:0o600});
  try{
    await pipeline(createReadStream(source),cipher,createWriteStream(destination,{flags:'a'}),{signal});
    await appendFile(destination,cipher.getAuthTag());
    return size+HEADER_BYTES+TAG_BYTES;
  }catch(error){await rm(destination,{force:true});throw error;}
}

export async function decryptDeviceCloudAsset(vault:DeviceCloudBackupKey,name:string,source:string,destination:string,signal?:AbortSignal){
  const handle=await open(source,'r');
  try{
    const {size}=await handle.stat();
    if(size<=HEADER_BYTES+TAG_BYTES||size>CLOUD_BACKUP_ASSET_LIMIT)throw unreadable();
    const header=Buffer.alloc(HEADER_BYTES),tag=Buffer.alloc(TAG_BYTES);
    if((await handle.read(header,0,header.length,0)).bytesRead!==header.length
      ||!header.subarray(0,MAGIC.length).equals(MAGIC)
      ||(await handle.read(tag,0,tag.length,size-tag.length)).bytesRead!==tag.length)throw unreadable();
    const decipher=createDecipheriv('aes-256-gcm',vault.key,header.subarray(MAGIC.length),{authTagLength:TAG_BYTES});
    decipher.setAAD(assetAad(vault,name));
    decipher.setAuthTag(tag);
    const target=await open(destination,'wx',0o600);
    try{
      await pipeline(handle.createReadStream({start:HEADER_BYTES,end:size-TAG_BYTES-1,autoClose:false}),decipher,target.createWriteStream(),{signal});
    }catch(error){await target.close().catch(()=>{});await rm(destination,{force:true});if(signal?.aborted)throw error;throw unreadable();}
  }finally{await handle.close();}
}
