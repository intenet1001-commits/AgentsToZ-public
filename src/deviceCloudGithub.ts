import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {rm,stat} from 'node:fs/promises';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {CLOUD_BACKUP_ASSET_LIMIT,CLOUD_BACKUP_REPO,CLOUD_BACKUP_UUID,DeviceCloudBackupError,type DeviceCloudBackupKey,type DeviceCloudRepository} from './deviceCloudBackupCrypto';

export interface CloudBackupAsset{id:number;name:string;size:number;digest:string}
export interface CloudBackupPoint{id:string;projectKey:string;createdAt:string;manifest:CloudBackupAsset}
export interface DeviceCloudBackupRemote{
  verify(repository:string,expectedId:number|null,write:boolean,signal?:AbortSignal,requirePrivate?:boolean):Promise<number>;
  provision(name:string,marker:string,signal?:AbortSignal):Promise<DeviceCloudRepository>;
  points(vault:DeviceCloudBackupKey,signal?:AbortSignal):Promise<CloudBackupPoint[]>;
  begin(vault:DeviceCloudBackupKey,id:string,projectKey:string,createdAt:string,signal?:AbortSignal):Promise<number>;
  put(vault:DeviceCloudBackupKey,release:number,name:string,path:string,signal?:AbortSignal):Promise<CloudBackupAsset>;
  get(vault:DeviceCloudBackupKey,asset:CloudBackupAsset,path:string,signal?:AbortSignal):Promise<void>;
}

const API='https://api.github.com';
const UPLOAD='https://uploads.github.com';
const MANIFEST='snapshot.atzb';
const SHA=/^sha256:[a-f0-9]{64}$/;
const ASSET=/^(?:snapshot|pack-[a-f0-9-]{36})\.atzb$/;
const githubError=(message:string,status=502)=>new DeviceCloudBackupError('CLOUD_BACKUP_GITHUB',message,status);
const validId=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const repositoryPath=(value:string)=>{
  if(!CLOUD_BACKUP_REPO.test(value))throw githubError('GitHub 저장소를 소유자/저장소 형식으로 입력하세요.',400);
  return '/repos/'+value.split('/').map(encodeURIComponent).join('/');
};

export function validCloudBackupAsset(value:unknown):value is CloudBackupAsset{
  if(!value||typeof value!=='object')return false;
  const a=value as Partial<CloudBackupAsset>;
  return validId(a.id)&&typeof a.name==='string'&&ASSET.test(a.name)
    &&validId(a.size)&&a.size<=CLOUD_BACKUP_ASSET_LIMIT&&typeof a.digest==='string'&&SHA.test(a.digest);
}

function asset(value:unknown):CloudBackupAsset|null{
  if(!value||typeof value!=='object')return null;
  const {id,name,size,digest,state}=value as CloudBackupAsset&{state?:unknown};
  const normalized={id,name,size,digest};
  return state==='uploaded'&&validCloudBackupAsset(normalized)?normalized:null;
}

async function fileDigest(path:string){
  const hash=createHash('sha256');
  for await(const data of createReadStream(path))hash.update(data);
  return 'sha256:'+hash.digest('hex');
}

export function createDeviceCloudGithub(token:string,fetcher:typeof fetch=fetch):DeviceCloudBackupRemote{
  const request=async(path:string,init:RequestInit={},server=API)=>{
    const headers=new Headers(init.headers);
    headers.set('Authorization','Bearer '+token);
    if(!headers.has('Accept'))headers.set('Accept','application/vnd.github+json');
    headers.set('X-GitHub-Api-Version','2022-11-28');
    return fetcher(server+path,{...init,headers,redirect:'manual',
      signal:AbortSignal.any([AbortSignal.timeout(15*60_000),...(init.signal?[init.signal]:[])])});
  };
  async function json(path:string,init:RequestInit={}):Promise<unknown>{
    const res=await request(path,init);
    if(!res.ok){await res.body?.cancel();throw githubError(`GitHub 요청에 실패했습니다. (${res.status})`);}
    return res.json();
  }
  async function verify(repository:string,expectedId:number|null,write:boolean,signal?:AbortSignal,requirePrivate=false){
    const row=await json(repositoryPath(repository),{signal}) as {id?:unknown;full_name?:unknown;private?:unknown;visibility?:unknown;archived?:unknown;permissions?:{push?:unknown}};
    if(!validId(row.id)||typeof row.private!=='boolean'||(requirePrivate&&(row.private!==true||row.visibility!=='private'))||typeof row.full_name!=='string'
      ||row.full_name.toLowerCase()!==repository.toLowerCase()||(expectedId!==null&&row.id!==expectedId))
      throw githubError('같은 GitHub 백업 저장소인지 확인할 수 없습니다.',409);
    if(write&&(row.archived===true||row.permissions?.push!==true))throw githubError('백업 저장소에 쓸 수 있는 GitHub 계정으로 연결하세요.',403);
    return row.id;
  }
  return {
    verify,
    async provision(name,marker,signal){
      if(!/^agentstoz-backup-[a-z0-9-]{1,72}$/.test(name)||!/^AgentsToZ backup [a-f0-9]{64}$/.test(marker))
        throw githubError('새 백업 저장소 이름을 확인하세요.',400);
      const account=await json('/user',{signal}) as {login?:unknown};
      if(typeof account.login!=='string'||!CLOUD_BACKUP_REPO.test(account.login+'/'+name))throw githubError('GitHub 계정을 확인하지 못했습니다.');
      const repository=account.login+'/'+name;
      const path=repositoryPath(repository);
      async function find(){
        const res=await request(path,{signal});
        if(res.status===404){await res.body?.cancel();return null;}
        if(!res.ok){await res.body?.cancel();throw githubError('백업 저장소 상태를 확인하지 못했습니다.');}
        return await res.json() as {id?:unknown;description?:unknown;private?:unknown;permissions?:{push?:unknown}};
      }
      let row=await find();
      if(!row){
        const res=await request('/user/repos',{method:'POST',signal,headers:{'Content-Type':'application/json'},
          body:JSON.stringify({name,description:marker,private:true,auto_init:true,has_issues:false,has_projects:false,has_wiki:false})}).catch(error=>{
          if(signal?.aborted)throw error;
          return null;
        });
        if(res?.ok)row=await res.json().catch(()=>null);
        else await res?.body?.cancel();
        row??=await find();
      }
      if(!row||!validId(row.id)||row.private!==true||row.description!==marker)
        throw githubError('앱이 이 프로젝트에 만든 비공개 저장소인지 확인하지 못했습니다.',409);
      const repositoryId=await verify(repository,row.id,true,signal,true);
      return {repository,repositoryId,createdForBackup:true};
    },
    async points(vault,signal){
      const prefix='atz-backup-'+vault.vaultId+'-';
      const result:CloudBackupPoint[]=[];
      const path=repositoryPath(vault.repository)+'/releases';
      for(let page=1;page<=100;page++){
        const rows=await json(path+'?per_page=100&page='+page,{signal});
        if(!Array.isArray(rows))throw githubError('GitHub 백업 기록을 읽지 못했습니다.');
        for(const row of rows){
          if(!row||row.draft!==true||typeof row.tag_name!=='string'||!row.tag_name.startsWith(prefix))continue;
          const suffix=row.tag_name.slice(prefix.length);
          const time=Number(suffix.slice(0,13)),id=suffix.slice(14,50),projectKey=suffix.slice(51);
          if(suffix[13]!=='-'||suffix[50]!=='-'||!Number.isSafeInteger(time)||!CLOUD_BACKUP_UUID.test(id)
            ||!/^[a-f0-9]{64}$/.test(projectKey)||!Array.isArray(row.assets))continue;
          const manifest=asset(row.assets.find((a:{name?:string})=>a?.name===MANIFEST));
          if(manifest)result.push({id,projectKey,manifest,createdAt:new Date(time).toISOString()});
        }
        if(rows.length<100)return result.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
      }
      throw githubError('GitHub 백업 기록이 많아 전체를 확인하지 못했습니다.');
    },
    async begin(vault,id,projectKey,createdAt,signal){
      await verify(vault.repository,vault.repositoryId,true,signal,vault.createdForBackup);
      const tag='atz-backup-'+vault.vaultId+'-'+Date.parse(createdAt)+'-'+id+'-'+projectKey;
      const row=await json(repositoryPath(vault.repository)+'/releases',{method:'POST',signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({tag_name:tag,name:'AgentsToZ Backup '+createdAt,draft:true,make_latest:'false'})}) as {id?:unknown;draft?:unknown;tag_name?:unknown};
      if(!validId(row.id)||row.draft!==true||row.tag_name!==tag)throw githubError('GitHub에서 백업을 열었는지 확인하지 못했습니다.');
      return row.id;
    },
    async put(vault,release,name,path,signal){
      if(!validId(release)||!ASSET.test(name))throw githubError('백업 파일 이름을 확인하세요.');
      const size=(await stat(path)).size;
      if(size<=0||size>CLOUD_BACKUP_ASSET_LIMIT)throw githubError('GitHub 백업 파일의 크기 한도를 넘었습니다.',413);
      const digest=await fileDigest(path);
      const base=repositoryPath(vault.repository)+'/releases/'+release+'/assets';
      const response=await request(base+'?name='+encodeURIComponent(name),{method:'POST',headers:{'Content-Type':'application/octet-stream'},
        body:Bun.file(path),signal},UPLOAD).catch(error=>{if(signal?.aborted)throw error;return null;});
      const written=response?.ok?asset(await response.json().catch(()=>null)):null;
      if(written?.name===name&&written.size===size&&written.digest===digest)return written;
      if(response&&!response.ok)await response.body?.cancel();
      // An uncertain write is checked by reading its exact asset name. No second upload is started.
      const rows=await json(base+'?per_page=100',{signal});
      const observed=Array.isArray(rows)?asset(rows.find(row=>row?.name===name)):null;
      if(observed?.size===size&&observed.digest===digest)return observed;
      throw githubError('GitHub에 이 백업 파일이 온전히 저장됐는지 확인하지 못했습니다.');
    },
    async get(vault,entry,path,signal){
      if(!validCloudBackupAsset(entry))throw githubError('GitHub 백업 파일 기록을 확인하세요.');
      let response=await request(repositoryPath(vault.repository)+'/releases/assets/'+entry.id,{headers:{Accept:'application/octet-stream'},signal});
      if(response.status===302){
        const location=response.headers.get('location');
        await response.body?.cancel();
        const redirect=location?new URL(location):null;
        if(!redirect||redirect.protocol!=='https:'||redirect.username||redirect.password||redirect.port
          ||!['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com'].includes(redirect.hostname))
          throw githubError('GitHub 백업 파일 다운로드 주소를 확인하지 못했습니다.');
        response=await fetcher(redirect.href,{signal:AbortSignal.any([AbortSignal.timeout(15*60_000),...(signal?[signal]:[])]),redirect:'error'});
      }
      if(!response.ok||!response.body){await response.body?.cancel();throw githubError(`GitHub에서 백업 파일을 받지 못했습니다. (${response.status})`);}
      const hash=createHash('sha256');
      let size=0;
      const verifyStream=new Transform({transform(chunk:Buffer,_encoding,callback){
        size+=chunk.length;
        if(size>entry.size){callback(githubError('GitHub 백업 파일 크기가 기록과 다릅니다.'));return;}
        hash.update(chunk);callback(null,chunk);
      }});
      try{
        await pipeline(Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]),verifyStream,createWriteStream(path,{flags:'wx',mode:0o600}),{signal});
        if(size!==entry.size||'sha256:'+hash.digest('hex')!==entry.digest)throw githubError('GitHub 백업 파일이 저장할 때와 다릅니다.');
      }catch(error){await rm(path,{force:true});throw error;}
    },
  };
}
