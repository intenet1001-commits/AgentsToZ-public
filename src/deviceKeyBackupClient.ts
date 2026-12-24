import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import {isTauri} from './lib/env';

/**
 * The screen's way to `/api/device-key-backup` (src/deviceKeyBackupHost.ts). The packaged app uses its own Tauri command
 * `device_key_backup_request` (src-tauri/src/device_key_backup.rs): export and import ask for the Mac owner there and are signed;
 * the other operations only read. `tauri dev` and the browser use the same-origin proxy, where export and import are refused
 * (no owner key) — the screen says so instead of pretending.
 * The arguments (passphrase, file) are never logged or kept after the request.
 */
export const DEVICE_KEY_BACKUP_OUTCOME_UNKNOWN='인증키 백업 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「결과 다시 읽기」로 확인하세요.';

/** The bridge could not say whether the route ran (it may have written keys): never «press again». */
export class DeviceKeyBackupOutcomeUnknown extends Error{constructor(message=DEVICE_KEY_BACKUP_OUTCOME_UNKNOWN){super(message);this.name='DeviceKeyBackupOutcomeUnknown';}}
/** The route answered with a refusal; `code` and, for a clash, the entries still undecided. */
export class DeviceKeyBackupRefusal extends Error{
  constructor(message:string,readonly code:string,readonly status:number,readonly undecided:number[]){super(message);this.name='DeviceKeyBackupRefusal';}
}

export type DeviceKeyBackupInvoke=<R>(command:string,args:{op:string;args:Record<string,unknown>})=>Promise<R>;
type Fetcher=(path:string,init:RequestInit)=>Promise<Response>;

function bridgeWords(error:unknown):string{
  if(error instanceof Error&&error.message.trim())return error.message;
  if(typeof error==='string'&&error.trim())return error;
  return '';
}

export async function deviceKeyBackupRequest<T>(op:string,args:Record<string,unknown>,o:{invoke?:DeviceKeyBackupInvoke;fetcher?:Fetcher;packaged?:boolean}={}):Promise<T>{
  const packaged=o.packaged??(isTauri()&&String(import.meta.env.DEV)!=='true');
  let status:number,payload:unknown;
  if(packaged){
    let proxied:{status?:unknown;body?:unknown};
    try{proxied=await (o.invoke??tauriInvoke as DeviceKeyBackupInvoke)<{status?:unknown;body?:unknown}>('device_key_backup_request',{op,args});}
    catch(error){
      const words=bridgeWords(error);
      // 「보내지 못했습니다」 (and a refused Touch ID) never reached the route; anything else may have.
      if(words.includes('보내지 못했습니다'))throw new Error(words);
      throw new DeviceKeyBackupOutcomeUnknown(words&&words.includes('결과를 확인하지 못했습니다')?words:DEVICE_KEY_BACKUP_OUTCOME_UNKNOWN);
    }
    if(!proxied||typeof proxied.status!=='number')throw new DeviceKeyBackupOutcomeUnknown();
    status=proxied.status;payload=proxied.body;
  }else{
    let response:Response;
    try{response=await (o.fetcher??fetch)('/api/device-key-backup',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,argsJson:JSON.stringify(args)})});}
    catch{throw new DeviceKeyBackupOutcomeUnknown();}
    status=response.status;payload=await response.json().catch(()=>({}));
  }
  const value=(payload&&typeof payload==='object'?payload:{}) as {error?:unknown;code?:unknown;undecided?:unknown};
  if(status<200||status>=300)throw new DeviceKeyBackupRefusal(typeof value.error==='string'&&value.error?value.error:`인증키 백업 요청에 실패했습니다. (${status})`,
    typeof value.code==='string'?value.code:'',status,Array.isArray(value.undecided)?value.undecided.filter((n):n is number=>typeof n==='number'):[]);
  return payload as T;
}

export type DeviceKeyOwnerConfirm='available'|'app-only'|'mac-only';
export interface DeviceKeyBackupStatus {
  sources:{id:string;present:boolean|null;count:number|null;missing?:number|null;added?:number|null;changed?:number|null;unverifiable?:number|null}[];
  lastExport:{createdAt:string;coversAll:boolean}|null;
  needsFile:boolean;ownerConfirm:DeviceKeyOwnerConfirm;
  changed?:number;unverifiable?:number;missing?:number;
}
/** One source's line beyond present/absent: keys whose keychain value is gone, changed or unverifiable since the last file. */
export function deviceKeySourceNotes(s:DeviceKeyBackupStatus['sources'][number]):string[]{
  const notes:string[]=[];
  if(s.missing)notes.push(`${s.missing}개는 키체인에 값이 없음 · 이 항목은 옮길 수 없음`);
  if(s.changed)notes.push(`${s.changed}개는 마지막 파일 뒤에 값이 바뀜`);
  if(s.unverifiable)notes.push(`${s.unverifiable}개는 값이 바뀌었는지 확인할 수 없음`);
  if(s.added)notes.push(`${s.added}개는 마지막 파일에 없음`);
  return notes;
}

/** What the export answers: the file once, and the single-use id the screen sends back only after the file is on disk. */
export interface DeviceKeyExport {fileName:string;text:string;total:number;exportId:string;/** The time export-saved records (older sidecars: absent). */createdAt?:string}
/**
 * Sends `export-saved` once and says what happened, never by resending (2026-12-12):
 * - `recorded`: it answered yes — or it did not answer / refused, and status's last file is this very export (`createdAt`),
 *   i.e. an earlier send whose answer was lost already recorded it;
 * - `refused`: the sidecar answered no (expired, unknown or already used) and the last file is not this export — not counted;
 * - `unknown`: no answer and status cannot say either.
 */
export type DeviceKeyConfirmOutcome='recorded'|'refused'|'unknown';
export async function confirmExportedKeyFile(r:Pick<DeviceKeyExport,'exportId'|'createdAt'>,io:{confirm(exportId:string):Promise<unknown>;status():Promise<Pick<DeviceKeyBackupStatus,'lastExport'>>}):Promise<DeviceKeyConfirmOutcome>{
  let refused=false;
  try{await io.confirm(r.exportId);return 'recorded';}
  catch(error){refused=error instanceof DeviceKeyBackupRefusal;}
  try{
    const s=await io.status();
    if(r.createdAt&&s.lastExport?.createdAt===r.createdAt)return 'recorded';
    return refused?'refused':'unknown';
  }catch{return refused?'refused':'unknown';}
}
export type DeviceKeyFileSaveOutcome='saved'|'cancelled'|'write-failed'|'saved-not-recorded'|'saved-refused';
/**
 * Saves an answered export and only then records it (`export-saved`). A cancelled sheet or a failed write records nothing, so
 * 반납 점검 stays ⚠️. A confirmation that fails is never resent on its own: a definite refusal (e.g. the save sheet stayed open
 * past 15 minutes) says the file is not counted, an unanswered one says it could not be confirmed (finding A1, 2026-12-12).
 */
export async function saveExportedKeyFile(r:DeviceKeyExport,io:{pick(defaultName:string):Promise<string|null>;write(path:string,text:string):Promise<void>;confirm(exportId:string):Promise<unknown>;
  status?():Promise<Pick<DeviceKeyBackupStatus,'lastExport'>>}):Promise<DeviceKeyFileSaveOutcome>{
  const path=await io.pick(r.fileName);
  if(!path)return 'cancelled';
  try{await io.write(path,r.text);}catch{return 'write-failed';}
  const outcome=await confirmExportedKeyFile(r,{confirm:io.confirm,status:io.status??(()=>Promise.reject(new Error('no-status')))});
  return outcome==='recorded'?'saved':outcome==='refused'?'saved-refused':'saved-not-recorded';
}
export const DEVICE_KEY_SAVE_WORDS:Record<DeviceKeyFileSaveOutcome,string>={
  saved:'파일을 저장했습니다. 암호는 파일과 따로 전하세요.',
  cancelled:'파일을 저장하지 않았습니다 — 반납 점검에는 반영하지 않았습니다. 다시 만들면 새 파일이 생깁니다.',
  'write-failed':'파일을 저장하지 못했습니다 — 반납 점검에는 반영하지 않았습니다. 다른 위치를 골라 다시 만드세요.',
  'saved-not-recorded':'파일은 저장했지만 반납 점검에 반영됐는지 확인하지 못했습니다 — 아래 「마지막 파일」 상태를 확인하고, 없으면 파일을 다시 만드세요.',
  'saved-refused':'파일은 저장했지만 반납 점검에는 반영하지 않았습니다 — 만든 지 15분이 지났거나 이미 처리된 기록입니다. 반납 점검에 반영하려면 파일을 다시 만드세요.',
};

/** One import as the route answers it (import, import-status, imports). */
export interface DeviceKeyImportView {requestId:string;state:string;startedAt?:string|null;results:{index:number;source:string;name:string;outcome:string;code:string|null}[];replayed?:boolean}
/** What the import part of the screen shows: the import in progress (`pending`), its answer (`result`) and a past record. */
export interface DeviceKeyImportScreen {
  pending:{requestId:string;unknown:boolean}|null;
  result:(DeviceKeyImportView&{from:'run'|'record'})|null;
  pastResult:DeviceKeyImportView|null;
  notice:string|null;
}
/**
 * Applies a read-back (`import-status`) to the screen (2026-12-12):
 * - `past` (「지난 가져오기 → 결과 확인」): only `pastResult` changes — the import in progress and its 「결과 다시 읽기」 stay;
 * - `reread` (「결과 다시 읽기」 for `pending`): an answer for another request is ignored; `absent` means it never arrived (the
 *   same request may be sent again); `running` keeps the button; anything else ends the wait.
 * Nothing here sends an import.
 */
export function deviceKeyImportReadBack(screen:DeviceKeyImportScreen,kind:'past'|'reread',view:DeviceKeyImportView):DeviceKeyImportScreen{
  if(kind==='past')return {...screen,pastResult:view,notice:null};
  const pending=screen.pending;
  if(!pending||view.requestId!==pending.requestId)return screen;
  if(view.state==='absent')return {...screen,pending:{requestId:pending.requestId,unknown:false},notice:'이 가져오기는 이 기기에 닿지 않았습니다. 같은 요청으로 다시 가져올 수 있습니다.'};
  return {...screen,result:{...view,from:'record'},pending:view.state==='running'?pending:null,notice:null};
}

/** The import result's headline, by its state — a running import is never 「마쳤습니다」 (finding, 2026-12-12). */
export function deviceKeyImportHeadline(v:{state:string;replayed?:boolean},from:'run'|'record'):string{
  if(v.state==='running')return '가져오기가 아직 진행 중입니다 — 아래 항목은 아직 끝나지 않았습니다. 잠시 뒤 다시 읽으세요.';
  if(v.state==='interrupted')return '앱이 꺼져 멈춘 가져오기입니다 — 결과 모름 항목은 그 키의 화면에서 확인하세요.';
  if(v.state==='absent')return '이 가져오기 기록이 이 기기에 없습니다.';
  if(v.state==='done')return from==='run'&&!v.replayed?'가져오기를 마쳤습니다.':'이미 끝난 가져오기의 기록입니다.';
  return '가져오기 상태를 확인하지 못했습니다.';
}
const OUTCOME_LABELS:Record<string,string>={written:'저장함',already:'같은 키가 이미 있음',skipped:'가져오지 않음',failed:'저장하지 못함',unknown:'결과 모름 — 그 키의 화면에서 확인하세요','not-run':'멈춰서 하지 않음'};
/** One key's outcome words; a key a running import has not reached yet is 「아직 하지 않음」, not 「멈춰서 하지 않음」. */
export function deviceKeyImportOutcomeLabel(outcome:string,state:string):string{
  if(outcome==='not-run'&&state==='running')return '아직 하지 않음';
  return OUTCOME_LABELS[outcome]??outcome;
}

const COMMON_WORDS=['password','passw0rd','qwerty','iloveyou','letmein','welcome','admin','agentstoz','abc123','dragon','monkey','sunshine','비밀번호','사랑해'];
const KEY_ROWS=['1234567890','qwertyuiop','asdfghjkl','zxcvbnm'];
/**
 * A warning for an obviously weak passphrase — never a block (the owner decides the policy; the minimum stays 10 characters).
 * One repeated character or a short repeated unit, a straight sequence (abc…, 123…, keyboard rows), a single character class,
 * or a common word with little else.
 */
export function deviceKeyPassphraseWeakness(p:string):string|null{
  if(p.length<10)return null;
  const lower=p.toLowerCase();
  const why=(()=>{
    if(/^(.)\1+$/su.test(p))return '같은 글자만 되풀이함';
    if(/^(.{2,4})\1+.{0,3}$/su.test(p))return '짧은 묶음을 되풀이함';
    const codes=[...lower].map(c=>c.codePointAt(0)!);
    const step=(codes[1] as number)-(codes[0] as number);
    if(Math.abs(step)===1&&codes.every((c,i)=>i===0||c-(codes[i-1] as number)===step))return '차례대로 이어지는 글자';
    if(KEY_ROWS.some(row=>row.includes(lower)||(row+row).includes(lower)||[...row].reverse().join('').includes(lower)))return '키보드 줄을 그대로 누름';
    if(/^[0-9]+$/.test(p))return '숫자만 씀';
    if(/^[a-z]+$/.test(p)||/^[A-Z]+$/.test(p))return '한 종류의 영문자만 씀';
    if(/^[\uAC00-\uD7A3]+$/.test(p))return '한글만 씀';
    for(const word of COMMON_WORDS)if(lower.includes(word)&&lower.split(word).join('').length<6)return `흔한 단어(${word})가 대부분임`;
    return null;
  })();
  return why?`약한 암호입니다 (${why}). 이 파일은 메신저·클라우드 드라이브로 옮겨질 수 있고 GitHub 토큰과 API 키가 들어 있습니다 — 파일을 손에 넣은 사람이 암호를 맞혀 볼 수 있으니, 서로 관계없는 단어 여러 개를 섞은 긴 암호를 권합니다. 이대로도 만들 수는 있습니다.`:null;
}
/** Why export/import cannot run here, in the screen's words; null when the owner can confirm. */
export function deviceKeyOwnerConfirmNote(state:DeviceKeyOwnerConfirm):string|null{
  if(state==='available')return null;
  if(state==='mac-only')return 'Windows에서는 아직 인증키 백업 파일을 만들거나 가져올 수 없습니다 — 소유자 확인은 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로만 합니다(Windows Hello는 다음 단계). 목록 보기와 파일 열어 보기만 됩니다.';
  return '이 실행(개발 서버)에서는 인증키 백업 파일을 만들거나 가져올 수 없습니다 — 설치한 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인합니다.';
}
