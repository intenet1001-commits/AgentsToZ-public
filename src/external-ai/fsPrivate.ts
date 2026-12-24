/**
 * Private files for external AI services: `<appData>/external-ai` and `<appData>/external-ai/<service>` are real
 * directories (never links), owned by this user and mode 0700. Files are written 0600 through the app's one atomic writer,
 * fsyncing the SERVICE directory (13-12). Server-only.
 */
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pathEntryExists,readPrivateFileStrict,unlinkPrivateFileStrict,writePrivateFileAtomically} from '../remoteControlHostVault';
import type {ExternalAiServiceId} from './protocol';

export class ExternalAiFsError extends Error {constructor(){super('외부 AI 서비스 폴더의 접근 권한을 확인하세요.');}}

export const externalAiRootDir=(appDataDir:string)=>join(appDataDir,'external-ai');
export const externalAiServiceDir=(appDataDir:string,service:ExternalAiServiceId)=>join(appDataDir,'external-ai',service);

function checkPrivateDir(path:string):void{
  const s=lstatSync(path);
  if(!s.isDirectory()||s.isSymbolicLink())throw new ExternalAiFsError();
  if(process.platform!=='win32'&&((s.mode&0o077)!==0||(typeof process.getuid==='function'&&s.uid!==process.getuid())))throw new ExternalAiFsError();
}
function ensurePrivateDir(path:string):void{
  if(!pathEntryExists(path))mkdirSync(path,{mode:0o700});
  checkPrivateDir(path);
}
/** The shared directory (events ring). Creates it when missing; refuses a link or a loose mode. */
export function ensureRootDir(appDataDir:string):string{
  const s=lstatSync(appDataDir);
  if(!s.isDirectory()||s.isSymbolicLink())throw new ExternalAiFsError();
  const root=externalAiRootDir(appDataDir);ensurePrivateDir(root);return root;
}
/** The service directory, created when missing. Throws ExternalAiFsError for a link, a file or a loose mode. */
export function ensureServiceDir(appDataDir:string,service:ExternalAiServiceId):string{
  ensureRootDir(appDataDir);
  const dir=externalAiServiceDir(appDataDir,service);ensurePrivateDir(dir);return dir;
}
/** For reads: 'missing' when nothing exists yet, 'ok' when both directories are safe; throws when either is not. */
export function checkServiceDir(appDataDir:string,service:ExternalAiServiceId):'missing'|'ok'{
  const root=externalAiRootDir(appDataDir);
  if(!pathEntryExists(root))return 'missing';
  checkPrivateDir(root);
  const dir=externalAiServiceDir(appDataDir,service);
  if(!pathEntryExists(dir))return 'missing';
  checkPrivateDir(dir);return 'ok';
}
export function checkRootDir(appDataDir:string):'missing'|'ok'{
  const root=externalAiRootDir(appDataDir);
  if(!pathEntryExists(root))return 'missing';
  checkPrivateDir(root);return 'ok';
}

export interface ExternalAiFileIo {
  write(dir:string,path:string,content:string):void;
  unlink(dir:string,path:string):boolean;
}
export const externalAiFileIo:ExternalAiFileIo={
  write:(dir,path,content)=>writePrivateFileAtomically(dir,path,content),
  unlink:(dir,path)=>unlinkPrivateFileStrict(dir,path),
};
export const readPrivate=(path:string)=>readPrivateFileStrict(path);
export {pathEntryExists};
