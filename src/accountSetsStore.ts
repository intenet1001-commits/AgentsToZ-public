import {isAbsolute,join} from 'node:path';
import {cliAccountsRoot} from './cliAccountStore';
import {pathEntryExists,readPrivateFileStrict,writePrivateFileAtomically} from './remoteControlHostVault';
import {ACCOUNT_SETS_MAX,normalizeAccountSet,normalizeAccountSetRequest,type AccountSet} from './accountSetsProtocol';

interface AccountSetsFile {version:1;sets:AccountSet[]}

/**
 * 계정 세트 저장소: `cli-accounts-v1/account-sets.json` (0600), next to the Workroom account registry and under the same
 * folder checks. It holds names and account IDs only. Saving is an upsert by the client's set ID and deleting a missing
 * set succeeds, so a request whose answer was lost can be sent again without creating a second set.
 */
export class AccountSetStore {
  readonly file:string;
  constructor(private readonly appDataDir:string){
    if(!isAbsolute(appDataDir))throw new Error('계정 저장 위치를 확인하세요.');
    this.file=join(appDataDir,'cli-accounts-v1','account-sets.json');
  }
  list():AccountSet[]{return this.#read().sets.map(s=>({...s,members:{...s.members}}));}
  #read():AccountSetsFile{
    if(!cliAccountsRoot(this.appDataDir))return {version:1,sets:[]};
    const text=readPrivateFileStrict(this.file);
    if(text===null){
      if(pathEntryExists(this.file))throw new Error('계정 세트를 읽을 수 없습니다. 파일 권한을 확인하세요.');
      return {version:1,sets:[]};
    }
    if(text.length>64*1024)throw new Error('계정 세트 저장소 크기 한도를 초과했습니다.');
    let parsed:AccountSetsFile;
    try{parsed=JSON.parse(text);}catch{throw new Error('계정 세트 저장소 형식을 확인하세요.');}
    if(!parsed||parsed.version!==1||!Array.isArray(parsed.sets)||parsed.sets.length>ACCOUNT_SETS_MAX)throw new Error('계정 세트 저장소 형식을 확인하세요.');
    const sets=parsed.sets.map(normalizeAccountSet);
    if(new Set(sets.map(s=>s.id)).size!==sets.length)throw new Error('중복된 계정 세트 기록이 있습니다.');
    return {version:1,sets};
  }
  #write(sets:AccountSet[]){
    cliAccountsRoot(this.appDataDir,true);
    writePrivateFileAtomically(this.appDataDir,this.file,JSON.stringify({version:1,sets} satisfies AccountSetsFile,null,2));
  }
  /** One local request. Synchronous read-modify-write: the API server is the only writer and runs it in one tick. */
  handle(value:unknown,now=()=>new Date()):AccountSet[]{
    const r=normalizeAccountSetRequest(value);
    if(r.operation==='sets')return this.list();
    const current=this.#read().sets;
    if(r.operation==='set-delete'){
      const next=current.filter(s=>s.id!==r.id);
      if(next.length!==current.length)this.#write(next);
      return next;
    }
    const key=r.set.name.toLocaleLowerCase();
    if(current.some(s=>s.id!==r.set.id&&s.name.toLocaleLowerCase()===key))throw new Error('같은 이름의 세트가 있습니다. 다른 이름을 적으세요.');
    const existing=current.find(s=>s.id===r.set.id);
    if(!existing&&current.length>=ACCOUNT_SETS_MAX)throw new Error(`세트는 ${ACCOUNT_SETS_MAX}개까지 만들 수 있습니다. 쓰지 않는 세트를 지운 뒤 다시 저장하세요.`);
    if(existing&&existing.name===r.set.name&&JSON.stringify(existing.members)===JSON.stringify(r.set.members))return current;
    const saved:AccountSet={...r.set,updatedAt:now().toISOString()};
    const next=existing?current.map(s=>s.id===saved.id?saved:s):[...current,saved];
    this.#write(next);
    return next;
  }
}
