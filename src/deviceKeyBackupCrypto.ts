import {createCipheriv,createDecipheriv,randomBytes,scrypt as scryptCallback,timingSafeEqual} from 'node:crypto';
import {DEVICE_KEY_BACKUP_SOURCE_IDS,DEVICE_KEY_BACKUP_V1_SOURCE_IDS,type DeviceKeyBackupSourceId} from './deviceKeyBackupCatalog';

/**
 * 인증키 백업 파일 (docs/handoffs/2026-12-12-device-migration.md §4-2, docs/claude/project-lifecycle.md 「인증키 백업 파일」).
 *
 * One file the person carries to the new device by hand (USB, a cloud drive, a messenger). Nothing goes to Supabase.
 * - passphrase → scrypt (N=2^17, r=8, p=1, 32 bytes, 16-byte salt) → AES-256-GCM (12-byte nonce, 16-byte tag).
 * - The header (format, version, KDF parameters, salt, cipher, nonce, created seat and time) is the GCM additional data:
 *   a changed header fails the tag exactly like a changed ciphertext.
 * - The key NAMES live inside the ciphertext with the values — a file found on a drive says nothing about what it holds.
 * - A wrong passphrase and a tampered file give the same answer (`KEY_BACKUP_UNREADABLE`): GCM cannot tell them apart and
 *   the screen must not pretend it can.
 * - v1 carries a reserved, versioned `browserLogins` section that must stay empty. Browser profile logins are added only by
 *   the owner's later decision (a new section version), never by widening v1.
 * - Payload v2 (2026-12-12) is v1 plus the `voice.gemini` source. A file is written as v2 only when it holds a source v1 does
 *   not know, so an older app reading it says 「업데이트하세요」; v1 files are read as before (their sources only).
 * Server-only. Values never reach an error, a log or a return value other than {@link decryptDeviceKeyBackup}'s.
 */

export const DEVICE_KEY_BACKUP_FORMAT='agentstoz-device-key-backup';
export const DEVICE_KEY_BACKUP_VERSION=1;
/** The newest payload this app writes and reads; v1 is still read. */
export const DEVICE_KEY_BACKUP_PAYLOAD_VERSION=2;
/** The recorded KDF parameters. A file may carry others within the bounds below (a later version may raise N). */
export const DEVICE_KEY_BACKUP_KDF={name:'scrypt',N:2**17,r:8,p:1,keyLength:32} as const;
/** The file as text, and the passphrase. */
export const DEVICE_KEY_BACKUP_MAX_FILE_BYTES=1024*1024;
export const DEVICE_KEY_BACKUP_MAX_ENTRIES=128;
export const DEVICE_KEY_BACKUP_MAX_VALUE_BYTES=16*1024;
export const DEVICE_KEY_BACKUP_PASSPHRASE_MIN=10;
export const DEVICE_KEY_BACKUP_PASSPHRASE_MAX=1024;
/** scrypt needs 128·N·r bytes; a crafted file must not make the sidecar allocate more than this. */
const SCRYPT_MAX_MEMORY=256*1024*1024;

export interface DeviceKeyBackupEntry {
  source:DeviceKeyBackupSourceId;
  /** The key's name on the old device: its label, or the fixed slot name of a one-key service. */
  name:string;
  value:string;
  /** Non-secret settings that travel with the key (an external AI key's monthly cap). */
  meta?:{monthlyCap?:number|null};
}
/** v1: reserved and empty. A later version may carry browser profile logins — only by the owner's decision. */
export interface DeviceKeyBackupBrowserLoginsSection {sectionVersion:0;status:'reserved';entries:[]}
export interface DeviceKeyBackupPayload {payloadVersion:1|2;credentials:DeviceKeyBackupEntry[];browserLogins:DeviceKeyBackupBrowserLoginsSection}
export interface DeviceKeyBackupHeader {
  format:typeof DEVICE_KEY_BACKUP_FORMAT;version:1;
  kdf:{name:'scrypt';N:number;r:number;p:number;keyLength:32};
  salt:string;cipher:'aes-256-gcm';nonce:string;
  /** The seat (「3호」) of the device that made the file, when it had one. Metadata only. */
  createdSeat:string|null;createdAt:string;
}
export interface DeviceKeyBackupFile extends DeviceKeyBackupHeader {ciphertext:string;tag:string}

export class DeviceKeyBackupError extends Error {
  constructor(readonly code:string,message:string,readonly status=400){super(message);this.name='DeviceKeyBackupError';}
}
const fail=(code:string,message:string,status=400)=>new DeviceKeyBackupError(code,message,status);
export const KEY_BACKUP_UNREADABLE_TEXT='파일을 열지 못했습니다 — 암호가 틀렸거나 파일이 바뀌었습니다. 암호를 확인하고, 처음 만든 파일 그대로인지 확인하세요.';
const FILE_SHAPE_TEXT='인증키 백업 파일이 아닙니다. AgentsToZ 「인증키 파일」에서 만든 파일을 고르세요.';

const B64=/^[A-Za-z0-9+/]+={0,2}$/;
const SEAT=/^[1-9][0-9]?호$/;
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const sourceIds=new Set<string>(DEVICE_KEY_BACKUP_SOURCE_IDS);
const v1SourceIds=new Set<string>(DEVICE_KEY_BACKUP_V1_SOURCE_IDS);
/** The payload version a set of entries needs: v1 unless one source is newer than v1. */
export function deviceKeyBackupPayloadVersion(entries:readonly {source:string}[]):1|2{return entries.every(e=>v1SourceIds.has(e.source))?1:2;}

export function checkDeviceKeyBackupPassphrase(value:unknown):string{
  if(typeof value!=='string'||value.length<DEVICE_KEY_BACKUP_PASSPHRASE_MIN||value.length>DEVICE_KEY_BACKUP_PASSPHRASE_MAX||!value.trim())
    throw fail('KEY_BACKUP_PASSPHRASE_INVALID',`암호는 ${DEVICE_KEY_BACKUP_PASSPHRASE_MIN}자 이상으로 정하세요.`);
  return value;
}
export function checkDeviceKeyBackupSeat(value:unknown):string|null{
  if(value===null||value===undefined||value==='')return null;
  if(typeof value!=='string'||!SEAT.test(value))throw fail('KEY_BACKUP_REQUEST_INVALID','자리 이름을 확인하세요.');
  return value;
}
/** A key's name: printable, short, one line. The same rule on export and on import. */
export function validDeviceKeyBackupName(value:unknown):value is string{
  return typeof value==='string'&&value.length>=1&&value.length<=64&&value.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(value);
}

function scrypt(passphrase:string,salt:Buffer,kdf:DeviceKeyBackupHeader['kdf']):Promise<Buffer>{
  return new Promise((resolve,reject)=>scryptCallback(passphrase.normalize('NFC'),salt,kdf.keyLength,{N:kdf.N,r:kdf.r,p:kdf.p,maxmem:SCRYPT_MAX_MEMORY+1024*1024},
    (error,key)=>error?reject(fail('KEY_BACKUP_KDF_FAILED','암호에서 키를 만들지 못했습니다.',500)):resolve(key)));
}
/** The exact bytes GCM authenticates besides the ciphertext: every header field, in a fixed order. */
export function deviceKeyBackupAad(h:DeviceKeyBackupHeader):Buffer{
  return Buffer.from(JSON.stringify([h.format,h.version,h.kdf.name,h.kdf.N,h.kdf.r,h.kdf.p,h.kdf.keyLength,h.salt,h.cipher,h.nonce,h.createdSeat,h.createdAt]),'utf8');
}

function checkEntries(value:unknown,allowed:ReadonlySet<string>=sourceIds):DeviceKeyBackupEntry[]{
  if(!Array.isArray(value)||value.length>DEVICE_KEY_BACKUP_MAX_ENTRIES)throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
  return value.map(raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
    const e=raw as Record<string,unknown>;
    const keys=Object.keys(e).sort().join(',');
    if(keys!=='name,source,value'&&keys!=='meta,name,source,value')throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
    if(typeof e.source!=='string'||!allowed.has(e.source)||!validDeviceKeyBackupName(e.name)
      ||typeof e.value!=='string'||!e.value||Buffer.byteLength(e.value,'utf8')>DEVICE_KEY_BACKUP_MAX_VALUE_BYTES)throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
    let meta:DeviceKeyBackupEntry['meta'];
    if(e.meta!==undefined){
      const m=e.meta as Record<string,unknown>;
      if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>k!=='monthlyCap'))throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
      if(m.monthlyCap!==undefined&&!(m.monthlyCap===null||typeof m.monthlyCap==='number'&&Number.isSafeInteger(m.monthlyCap)&&m.monthlyCap>=1&&m.monthlyCap<=1_000_000))
        throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
      meta=m.monthlyCap===undefined?{}:{monthlyCap:m.monthlyCap as number|null};
    }
    return {source:e.source as DeviceKeyBackupSourceId,name:e.name as string,value:e.value as string,...(meta?{meta}:{})};
  });
}
const RESERVED_BROWSER_LOGINS:DeviceKeyBackupBrowserLoginsSection={sectionVersion:0,status:'reserved',entries:[]};
function checkBrowserLogins(value:unknown){
  const s=value as Record<string,unknown>|null;
  if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).sort().join(',')!=='entries,sectionVersion,status')throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
  // A later file may carry browser logins. This version takes none — and says so instead of dropping them silently.
  if(s.sectionVersion!==0||s.status!=='reserved'||!Array.isArray(s.entries)||s.entries.length)
    throw fail('KEY_BACKUP_BROWSER_LOGINS_UNSUPPORTED','이 파일에는 브라우저 로그인이 들어 있습니다. 이 버전의 AgentsToZ는 브라우저 로그인을 가져오지 않습니다 — 앱을 업데이트한 뒤 다시 가져오세요.');
}

/** Builds the file. The caller supplies the entries it read; nothing here reads a store. */
export async function encryptDeviceKeyBackup(input:{entries:readonly DeviceKeyBackupEntry[];passphrase:string;createdSeat:string|null;now:Date;
  kdf?:DeviceKeyBackupHeader['kdf'];random?:(n:number)=>Buffer}):Promise<string>{
  const passphrase=checkDeviceKeyBackupPassphrase(input.passphrase);
  const entries=checkEntries(input.entries.map(e=>({...e})));
  const random=input.random??randomBytes;
  const kdf=input.kdf??{...DEVICE_KEY_BACKUP_KDF};
  const header:DeviceKeyBackupHeader={format:DEVICE_KEY_BACKUP_FORMAT,version:1,kdf,salt:random(16).toString('base64'),cipher:'aes-256-gcm',
    nonce:random(12).toString('base64'),createdSeat:checkDeviceKeyBackupSeat(input.createdSeat),createdAt:input.now.toISOString()};
  checkKdf(header.kdf);
  const payload:DeviceKeyBackupPayload={payloadVersion:deviceKeyBackupPayloadVersion(entries),credentials:entries,browserLogins:RESERVED_BROWSER_LOGINS};
  const key=await scrypt(passphrase,Buffer.from(header.salt,'base64'),header.kdf);
  const plain=Buffer.from(JSON.stringify(payload),'utf8');
  try{
    const cipher=createCipheriv('aes-256-gcm',key,Buffer.from(header.nonce,'base64'),{authTagLength:16});
    cipher.setAAD(deviceKeyBackupAad(header));
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final()]);
    const file:DeviceKeyBackupFile={...header,ciphertext:ciphertext.toString('base64'),tag:cipher.getAuthTag().toString('base64')};
    const text=JSON.stringify(file,null,2)+'\n';
    if(Buffer.byteLength(text,'utf8')>DEVICE_KEY_BACKUP_MAX_FILE_BYTES)throw fail('KEY_BACKUP_TOO_LARGE','키가 너무 많아 한 파일에 담지 못했습니다.',413);
    return text;
  }finally{key.fill(0);plain.fill(0);}
}

function checkKdf(kdf:unknown):asserts kdf is DeviceKeyBackupHeader['kdf']{
  const k=kdf as Record<string,unknown>;
  if(!k||typeof k!=='object'||Array.isArray(k)||Object.keys(k).sort().join(',')!=='N,keyLength,name,p,r'||k.name!=='scrypt'||k.keyLength!==32)throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  const {N,r,p}=k as {N:unknown;r:unknown;p:unknown};
  if(typeof N!=='number'||!Number.isSafeInteger(N)||N<2**14||N>2**20||(N&(N-1))!==0||typeof r!=='number'||!Number.isSafeInteger(r)||r<1||r>32
    ||typeof p!=='number'||!Number.isSafeInteger(p)||p<1||p>4||128*N*r>SCRYPT_MAX_MEMORY)throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
}
function b64(value:unknown,bytes?:number,max=DEVICE_KEY_BACKUP_MAX_FILE_BYTES):Buffer{
  if(typeof value!=='string'||!value||value.length>max||value.length%4!==0||!B64.test(value))throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  const buffer=Buffer.from(value,'base64');
  if(bytes!==undefined&&buffer.length!==bytes)throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  return buffer;
}

/** Only the header, without the passphrase: what the screen may show before the file is opened. */
export function parseDeviceKeyBackupFile(text:unknown):DeviceKeyBackupFile{
  if(typeof text!=='string'||!text||Buffer.byteLength(text,'utf8')>DEVICE_KEY_BACKUP_MAX_FILE_BYTES)throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  let raw:unknown;try{raw=JSON.parse(text);}catch{throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);}
  const f=raw as Record<string,unknown>;
  if(!f||typeof f!=='object'||Array.isArray(f)||f.format!==DEVICE_KEY_BACKUP_FORMAT)throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  if(f.version!==DEVICE_KEY_BACKUP_VERSION)throw fail('KEY_BACKUP_VERSION_UNSUPPORTED','이 앱이 모르는 버전의 인증키 백업 파일입니다. AgentsToZ를 업데이트한 뒤 다시 가져오세요.');
  if(Object.keys(f).sort().join(',')!=='cipher,ciphertext,createdAt,createdSeat,format,kdf,nonce,salt,tag,version'||f.cipher!=='aes-256-gcm'
    ||typeof f.createdAt!=='string'||!ISO.test(f.createdAt))throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);
  checkKdf(f.kdf);
  let createdSeat:string|null;
  try{createdSeat=checkDeviceKeyBackupSeat(f.createdSeat);}catch{throw fail('KEY_BACKUP_FILE_INVALID',FILE_SHAPE_TEXT);}
  b64(f.salt,16);b64(f.nonce,12);b64(f.tag,16);b64(f.ciphertext);
  return {format:DEVICE_KEY_BACKUP_FORMAT,version:1,kdf:{...f.kdf},salt:f.salt as string,cipher:'aes-256-gcm',nonce:f.nonce as string,
    createdSeat,createdAt:f.createdAt,ciphertext:f.ciphertext as string,tag:f.tag as string};
}

/** Opens the file. Any authentication failure — wrong passphrase or a changed byte — is the one `KEY_BACKUP_UNREADABLE`. */
export async function decryptDeviceKeyBackup(text:unknown,passphraseValue:unknown):Promise<{header:DeviceKeyBackupHeader;payload:DeviceKeyBackupPayload}>{
  const file=parseDeviceKeyBackupFile(text);
  // A wrong-length passphrase cannot have made this file: the same answer as a wrong one.
  let passphrase:string;
  try{passphrase=checkDeviceKeyBackupPassphrase(passphraseValue);}catch{throw fail('KEY_BACKUP_UNREADABLE',KEY_BACKUP_UNREADABLE_TEXT);}
  const {ciphertext,tag,...header}=file;
  const key=await scrypt(passphrase,Buffer.from(header.salt,'base64'),header.kdf);
  let plain:Buffer;
  try{
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(header.nonce,'base64'),{authTagLength:16});
    decipher.setAAD(deviceKeyBackupAad(header));
    decipher.setAuthTag(Buffer.from(tag,'base64'));
    plain=Buffer.concat([decipher.update(Buffer.from(ciphertext,'base64')),decipher.final()]);
  }catch{throw fail('KEY_BACKUP_UNREADABLE',KEY_BACKUP_UNREADABLE_TEXT);}
  finally{key.fill(0);}
  try{
    let raw:unknown;try{raw=JSON.parse(plain.toString('utf8'));}catch{throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);}
    const p=raw as Record<string,unknown>;
    if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).sort().join(',')!=='browserLogins,credentials,payloadVersion')throw fail('KEY_BACKUP_PAYLOAD_INVALID',FILE_SHAPE_TEXT);
    if(p.payloadVersion!==1&&p.payloadVersion!==DEVICE_KEY_BACKUP_PAYLOAD_VERSION)throw fail('KEY_BACKUP_VERSION_UNSUPPORTED','이 앱이 모르는 버전의 인증키 백업 파일입니다. AgentsToZ를 업데이트한 뒤 다시 가져오세요.');
    checkBrowserLogins(p.browserLogins);
    // A v1 file holds v1 sources only: a newer source inside a v1 label is a malformed file, not a newer one.
    const payloadVersion=p.payloadVersion as 1|2;
    return {header,payload:{payloadVersion,credentials:checkEntries(p.credentials,payloadVersion===1?v1SourceIds:sourceIds),browserLogins:RESERVED_BROWSER_LOGINS}};
  }finally{plain.fill(0);}
}

/** Constant-time equality of two values, for 「the same key is already here」. */
export function sameDeviceKeyValue(a:string,b:string):boolean{
  const x=Buffer.from(a,'utf8'),y=Buffer.from(b,'utf8');
  return x.length===y.length&&timingSafeEqual(x,y);
}
