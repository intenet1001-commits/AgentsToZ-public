import {randomUUID} from 'node:crypto';
import {mkdir,readFile,readdir,rename,rm,stat,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {CLOUD_BACKUP_REPO,DeviceCloudBackupError,decryptDeviceCloudAsset,encryptDeviceCloudAsset,type DeviceCloudBackupKey} from './deviceCloudBackupCrypto';
import {validCloudBackupAsset,type CloudBackupAsset,type CloudBackupPoint,type DeviceCloudBackupRemote} from './deviceCloudGithub';
import {scanOutgoingObjects} from './deviceBackupPush';
import type {DeviceBackupManifestItem} from './deviceBackupManifest';
import type {DeviceGitRunner} from './deviceGitRunner';
import {isValidImportedBranchName} from './deviceTransplantManifestImport';
import {checkTreeForTarget,parseLsTreeOutput,type DeviceTransplantPlatform} from './deviceTransplantPathMap';

const GIT_MS=10*60_000;
export const CLOUD_BACKUP_FILE_LIMIT_BYTES=128*1024*1024;
const MANIFEST_LIMIT=512*1024;
const PACK_CHAIN_LIMIT=4096;
const OBJECT=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const WORKTREE=/^(?:main|[a-z0-9-]{1,64})$/;
const safeGitError=(message:string)=>new DeviceCloudBackupError('CLOUD_BACKUP_GIT',message,409);

type Worktree=Pick<DeviceBackupManifestItem['worktrees'][number],'key'|'head'|'branch'|'index'|'wip'>;
export interface CloudProjectManifest{
  version:1;
  id:string;
  createdAt:string;
  projectKey:string;
  name:string;
  folderName:string;
  origin:string|null;
  currentBranch:string|null;
  format:'sha1'|'sha256';
  branches:{name:string;sha:string}[];
  worktrees:Worktree[];
  packs:CloudBackupAsset[];
  partial:string[];
}

function commit(value:unknown):value is string{return typeof value==='string'&&OBJECT.test(value);}

function tips(value:Pick<CloudProjectManifest,'branches'|'worktrees'>){
  return [...new Set([...value.branches.map(branch=>branch.sha),...value.worktrees.flatMap(w=>[w.head,w.wip,w.index])].filter(commit))];
}

function projectFolderName(name:string){
  const safe=name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g,'-').replace(/^[. ]+|[. ]+$/g,'').slice(0,120).replace(/[. ]+$/g,'');
  return !safe||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(safe)?'project-'+safe:safe;
}

function validManifest(value:unknown,point:Pick<CloudBackupPoint,'id'|'projectKey'|'createdAt'>):value is CloudProjectManifest{
  if(!value||typeof value!=='object')return false;
  const m=value as CloudProjectManifest;
  if(m.version!==1||m.id!==point.id||m.createdAt!==point.createdAt||m.projectKey!==point.projectKey
    ||typeof m.name!=='string'||!m.name.trim()||m.name.length>400||typeof m.folderName!=='string'||m.folderName!==projectFolderName(m.folderName)
    ||m.origin!==null&&(typeof m.origin!=='string'||!CLOUD_BACKUP_REPO.test(m.origin))
    ||m.currentBranch!==null&&!isValidImportedBranchName(m.currentBranch)
    ||m.format!=='sha1'&&m.format!=='sha256'||!Array.isArray(m.branches)||m.branches.length>256
    ||!Array.isArray(m.worktrees)||m.worktrees.length>128||!Array.isArray(m.packs)||m.packs.length>PACK_CHAIN_LIMIT
    ||!Array.isArray(m.partial)||m.partial.length>128||m.partial.some(x=>typeof x!=='string'||x.length>100))return false;
  const isSha=(sha:unknown)=>commit(sha)&&sha.length===(m.format==='sha1'?40:64);
  return m.branches.every(b=>b&&isValidImportedBranchName(b.name)&&isSha(b.sha))
    &&new Set(m.branches.map(b=>b.name)).size===m.branches.length
    &&m.worktrees.every(w=>w&&typeof w.key==='string'&&WORKTREE.test(w.key)&&(w.branch===null||isValidImportedBranchName(w.branch))
      &&(w.head===null||isSha(w.head))&&((w.index===null&&w.wip===null)||(isSha(w.index)&&isSha(w.wip))))
    &&new Set(m.worktrees.map(w=>w.key)).size===m.worktrees.length
    &&m.packs.every(p=>validCloudBackupAsset(p)&&p.name.startsWith('pack-'))
    &&new Set(m.packs.map(p=>p.id)).size===m.packs.length;
}

export async function readCloudProjectManifest(remote:DeviceCloudBackupRemote,vault:DeviceCloudBackupKey,point:CloudBackupPoint,scratch:string,signal?:AbortSignal):Promise<CloudProjectManifest>{
  const prefix=join(scratch,'manifest-'+randomUUID());
  try{
    if(point.manifest.size>MANIFEST_LIMIT+128)throw safeGitError('프로젝트 백업 기록이 너무 큽니다.');
    await remote.get(vault,point.manifest,prefix+'.sealed',signal);
    await decryptDeviceCloudAsset(vault,point.manifest.name,prefix+'.sealed',prefix+'.json',signal);
    const value:unknown=JSON.parse(await readFile(prefix+'.json','utf8'));
    if(!validManifest(value,point))throw safeGitError('프로젝트 백업 기록이 이 기기와 시점에 맞지 않습니다.');
    return value;
  }finally{await Promise.all([rm(prefix+'.sealed',{force:true}),rm(prefix+'.json',{force:true})]);}
}

export async function captureCloudProject(input:{
  remote:DeviceCloudBackupRemote;vault:DeviceCloudBackupKey;id:string;createdAt:string;runner:DeviceGitRunner;
  item:DeviceBackupManifestItem;folder:string;refs:ReadonlyMap<string,string>;scratch:string;signal?:AbortSignal;
}):Promise<{addedBytes:number;partial:string[];failure?:string;blockedPaths?:string[]}>{
  const {remote,vault,id,createdAt,runner,item,folder,refs,scratch,signal}=input;
  const points=await remote.points(vault,signal);
  const previousPoint=points.find(p=>p.projectKey===item.itemKey);
  const previous=previousPoint?await readCloudProjectManifest(remote,vault,previousPoint,scratch,signal):null;
  const result=await runner.text(['rev-parse','--show-object-format'],{cwd:folder});
  const format=result.stdout.trim();
  if(result.code!==0||(format!=='sha1'&&format!=='sha256'))throw safeGitError('프로젝트의 Git 객체 형식을 읽지 못했습니다.');
  const priorTips=previous?.format===format?tips(previous):[];
  const known=priorTips.length?await runner.text(['cat-file','--batch-check=%(objecttype)'],{
    cwd:folder,stdin:priorTips.join('\n')+'\n',timeoutMs:20_000,maxOutputBytes:128*1024}):null;
  const contents=known?.code===0?known.stdout.split('\n'):[];
  const bases=priorTips.filter((_sha,i)=>contents[i]==='commit');
  const scan=(tips:readonly string[])=>scanOutgoingObjects(runner,folder,tips,{previousTips:bases,fileLimitBytes:CLOUD_BACKUP_FILE_LIMIT_BYTES,cloud:true});
  let next=[...new Set(refs.values())];
  let outgoing=await scan(next);
  let omittedWorkingPaths:string[]=[];
  if(!outgoing.ok&&outgoing.code==='SECRET_DETECTED'){
    const workingRefs=new Set(item.worktrees.flatMap(w=>w.wipRef?[w.wipRef]:[]));
    if(workingRefs.size){
      const committed=[...new Set([...refs].filter(([ref])=>!workingRefs.has(ref)).map(([,sha])=>sha))];
      if(committed.length){
        const checked=await scan(committed);
        if(checked.ok){
          omittedWorkingPaths=[...new Set(outgoing.files.map(file=>file.path))];
          next=committed;
          outgoing=checked;
        }
      }
    }
  }
  if(!outgoing.ok)return {addedBytes:0,partial:[],failure:outgoing.code,blockedPaths:[...new Set(outgoing.files.map(file=>file.path))]};
  const omitWorking=omittedWorkingPaths.length>0;
  const manifest:CloudProjectManifest={
    version:1,id,createdAt,projectKey:item.itemKey,name:item.name,folderName:projectFolderName(basename(folder)),
    origin:item.repoKey?.startsWith('github.com/')?item.repoKey.slice(11):null,
    currentBranch:item.currentBranch,format,branches:item.branches.map(({name,sha})=>({name,sha})),
    worktrees:item.worktrees.map(({key,head,branch,index,wip})=>({key,head,branch,index:omitWorking?null:index,wip:omitWorking?null:wip})),
    packs:bases.length?previous!.packs.slice():[],
    partial:[...new Set([
      ...item.worktrees.flatMap(w=>w.wipSkipped?[w.wipSkipped]:[]),...(omitWorking?['WIP_SECRET_DETECTED']:[]),
      ...(item.lfs?['LFS']:[]),...(item.submodules.length?['SUBMODULES']:[]),...(item.truncated?['TRUNCATED']:[]),
      ...(item.ignoredSecretNames.length?['IGNORED_SECRETS']:[]),
    ])],
  };
  if(manifest.packs.length>=PACK_CHAIN_LIMIT)throw safeGitError('이 프로젝트의 증분 백업 길이 한도에 도달했습니다.');
  const release=await remote.begin(vault,id,item.itemKey,createdAt,signal);
  let addedBytes=0;
  if(outgoing.objects){
    const result=await runner.text(['pack-objects','--revs','--max-pack-size=1g',join(scratch,'objects')],{
      cwd:folder,stdin:[...next,...bases.map(sha=>'^'+sha)].join('\n')+'\n',timeoutMs:GIT_MS,maxOutputBytes:128*1024});
    if(result.code!==0||result.overflow)throw safeGitError('전송할 Git 변경분을 만들지 못했습니다.');
    const packs=(await readdir(scratch)).filter(name=>/^objects-[a-f0-9]{40,64}\.pack$/.test(name));
    if(!packs.length)throw safeGitError('저장할 Git 변경분을 찾지 못했습니다.');
    for(const pack of packs){
      const name='pack-'+randomUUID()+'.atzb',encrypted=join(scratch,name);
      addedBytes+=await encryptDeviceCloudAsset(vault,name,join(scratch,pack),encrypted,signal);
      manifest.packs.push(await remote.put(vault,release,name,encrypted,signal));
      await rm(encrypted,{force:true});
    }
  }
  const plain=join(scratch,'snapshot.json'),sealed=join(scratch,'snapshot.atzb');
  const body=JSON.stringify(manifest);
  if(Buffer.byteLength(body)>MANIFEST_LIMIT||!validManifest(manifest,{id,createdAt,projectKey:item.itemKey}))
    throw safeGitError('GitHub용 백업 기록이 크거나 복원할 수 없는 형식입니다.');
  await writeFile(plain,body,{flag:'wx',mode:0o600});
  await encryptDeviceCloudAsset(vault,'snapshot.atzb',plain,sealed,signal);
  // An authenticated manifest uploaded last is the commit record for this snapshot.
  await remote.put(vault,release,'snapshot.atzb',sealed,signal);
  return {addedBytes,partial:manifest.partial,blockedPaths:omitWorking?omittedWorkingPaths:undefined};
}

export async function restoreCloudProject(input:{
  remote:DeviceCloudBackupRemote;vault:DeviceCloudBackupKey;point:CloudBackupPoint;runner:DeviceGitRunner;
  scratch:string;destination:string;signal?:AbortSignal;
}):Promise<CloudProjectManifest>{
  const {remote,vault,point,runner,scratch,destination,signal}=input;
  const manifest=await readCloudProjectManifest(remote,vault,point,scratch,signal);
  await mkdir(destination,{mode:0o700});
  const git=async(args:string[],stdin?:string,maxOutputBytes=1024*1024)=>{
    const result=await runner.text(args,{cwd:destination,stdin,maxOutputBytes,timeoutMs:GIT_MS,
      config:['core.protectNTFS=true','core.protectHFS=true','submodule.recurse=false']});
    if(result.code!==0||result.overflow)throw safeGitError('Git 백업을 검증하거나 복원하지 못했습니다.');
    return result.stdout;
  };
  await git(['init','--quiet','--object-format='+manifest.format]);
  for(const pack of manifest.packs){
    const sealed=join(scratch,pack.name),plain=join(scratch,'restore.pack'),index=join(scratch,'restore.idx');
    try{
      await remote.get(vault,pack,sealed,signal);
      await decryptDeviceCloudAsset(vault,pack.name,sealed,plain,signal);
      const hash=(await git(['index-pack','-o',index,plain])).trim();
      if(!commit(hash))throw safeGitError('Git 변경분의 객체 형식이 올바르지 않습니다.');
      const target=join(destination,'.git','objects','pack','pack-'+hash);
      await rename(plain,target+'.pack');
      await rename(index,target+'.idx');
    }finally{await Promise.all([sealed,plain,index].map(path=>rm(path,{force:true})));}
  }
  const updates=[
    ...manifest.branches.map(b=>'create refs/heads/'+b.name+' '+b.sha),
    ...manifest.worktrees.flatMap(w=>[
      ...(w.head?['create refs/agentstoz/restored/'+w.key+'/head '+w.head]:[]),
      ...(w.wip?['create refs/agentstoz/restored/'+w.key+'/worktree '+w.wip]:[]),
    ]),
  ];
  if(updates.length)await git(['update-ref','--stdin'],updates.join('\n')+'\n');
  await git(['fsck','--no-reflogs','--connectivity-only']);
  const main=manifest.worktrees.find(w=>w.key==='main');
  const branch=manifest.branches.find(b=>b.name===manifest.currentBranch);
  const target=main?.wip??main?.head??branch?.sha??manifest.branches[0]?.sha;
  if(target){
    const tree=await git(['ls-tree','-r','-z',target],undefined,32*1024*1024);
    const incompatible=checkTreeForTarget(parseLsTreeOutput(tree),runner.platform as DeviceTransplantPlatform,destination)
      .filter(w=>['CASE_COLLISION','WIN_FORBIDDEN_CHAR','WIN_RESERVED_NAME','WIN_TRAILING_DOT_SPACE','WIN_PATH_TOO_LONG'].includes(w.code));
    if(incompatible.length)throw safeGitError(incompatible[0]!.message);
    if(branch)await git(['symbolic-ref','HEAD','refs/heads/'+branch.name]);
    else if(main?.head)await git(['update-ref','--no-deref','HEAD',main.head]);
    else if(main?.branch)await git(['symbolic-ref','HEAD','refs/heads/'+main.branch]);
    else if(!main&&manifest.branches[0])await git(['symbolic-ref','HEAD','refs/heads/'+manifest.branches[0].name]);
    await git(['read-tree','--reset','-u',target]);
    if(main?.index)await git(['read-tree','--reset',main.index]);
  }
  if(manifest.origin)await git(['remote','add','origin','https://github.com/'+manifest.origin+'.git']);
  await stat(join(destination,'.git'));
  return manifest;
}
