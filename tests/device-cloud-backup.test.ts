import {expect,test} from 'bun:test';
import {createHash,randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,readFileSync,statSync,truncateSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createDeviceCloudBackupHost} from '../src/deviceCloudBackupHost';
import {openDeviceCloudBackupKey} from '../src/deviceCloudBackupCrypto';
import type {CloudBackupAsset,DeviceCloudBackupRemote} from '../src/deviceCloudGithub';
import {createDeviceCloudGithub} from '../src/deviceCloudGithub';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {GIT,git,makeRepo,removeDir,repositoryFingerprint,tempDir} from './helpers/deviceBackupRepos';

const password='분리한 비밀번호 Azure Rain 42';

function localGithub(root:string){
  const releases:{id:number;projectKey:string;createdAt:string;snapshotId:string;assets:CloudBackupAsset[]}[]=[];
  const assetData=new Map<number,string>();
  let previousId=0,creates=0;
  const remote:DeviceCloudBackupRemote={
    async verify(_name,id){return id??11;},
    async provision(name){creates++;return {repository:'alice/'+name,repositoryId:12,createdForBackup:true};},
    async points(vault){
      return releases.filter(r=>r.assets.some(a=>a.name==='snapshot.atzb')&&r.id%2===vault.repositoryId%2)
        .map(r=>({id:r.snapshotId,projectKey:r.projectKey,createdAt:r.createdAt,manifest:r.assets.find(a=>a.name==='snapshot.atzb')!}))
        .sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    },
    async begin(vault,snapshotId,projectKey,createdAt){
      const id=(++previousId)*2+vault.repositoryId%2;
      releases.push({id,snapshotId,projectKey,createdAt,assets:[]});
      return id;
    },
    async put(_vault,release,name,path){
      const bytes=readFileSync(path),id=++previousId;
      const asset={id,name,size:bytes.length,digest:'sha256:'+createHash('sha256').update(bytes).digest('hex')};
      const file=join(root,name+'-'+id);
      writeFileSync(file,bytes);
      assetData.set(asset.id,file);
      releases.find(r=>r.id===release)!.assets.push(asset);
      return asset;
    },
    async get(_vault,asset,dest){copyFileSync(assetData.get(asset.id)!,dest);},
  };
  return {remote,releases,assetData,creates:()=>creates};
}

test('password file restores older and incremental GitHub packs into a new installation with the original staged work',async()=>{
  const root=tempDir('github-cloud');
  const deadline=Date.now()+40_000;
  try{
    const {repo}=makeRepo(root,'existing'),{repo:without}=makeRepo(root,'without');
    const originalOrigin='https://github.com/alice/existing.git';
    git(repo,'remote','add','origin',originalOrigin);
    git(repo,'branch','release/stable');
    writeFileSync(join(repo,'staged.txt'),'staged state\n');
    git(repo,'add','staged.txt');
    writeFileSync(join(repo,'staged.txt'),'working state\n');
    const largeFile=join(repo,'capture.bin');
    const largeBytes=96*1024*1024;
    writeFileSync(largeFile,'');
    truncateSync(largeFile,largeBytes);
    const originalCapture=git(repo,'hash-object','capture.bin');
    writeFileSync(join(repo,'.env'),'ignore this local credential\n');
    const inventory=[{portId:randomUUID(),name:'Existing code',folderPath:repo},{portId:randomUUID(),name:'No Github',folderPath:without}];
    const remoteDir=join(root,'remote');mkdirSync(remoteDir);
    const remote=localGithub(remoteDir);
    const runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'hooks')));
    const destination=join(root,'clean-device-projects'),registered:string[]=[];
    const host=(device:string)=>createDeviceCloudBackupHost({
      parent:{appDataDir:join(root,device),inventory:async()=>({projects:inventory,roots:[]}),runner:async()=>runner,
        device:async()=>({deviceId:device,profileId:null}),withLease:async(_path,work)=>work(),platform:process.platform,appBuild:1},
      seat:()=>device,withDefaultRemote:work=>work(remote.remote),
      withProjectRemote:(item,work)=>work(remote.remote,item.portId===inventory[0]!.portId?'alice/existing':null),
      roots:async()=>[],defaultRoot:destination,register:async item=>{registered.push(item.folderPath);},
    });
    const oldHost=host('source');
    const refresh=async(h:ReturnType<typeof host>)=>{
      for(;;){
        const r=await h.manage({op:'cloud-status'}) as {job:{state:string;rows:{name:string;status:string;addedBytes?:number;reason?:string;folder?:string}[];error?:string}};
        if(r.job?.state!=='running')return r.job;
        if(Date.now()>deadline)throw new Error('backup did not settle');
        await Bun.sleep(30);
      }
    };
    const run=async()=>{
      await oldHost.manage({op:'cloud-backup',passphrase:password,provisionPrivate:true});
      const r=await refresh(oldHost);
      expect(r.error).toBeUndefined();
      expect(r.rows.map(row=>row.status)).toEqual(['saved','saved']);
      return r.rows;
    };
    const fingerprint=repositoryFingerprint(repo);
    const first=await run();
    expect(repositoryFingerprint(repo)).toEqual(fingerprint);
    expect(first.every(row=>row.addedBytes!>0)).toBe(true);
    expect(remote.creates()).toBe(1);
    writeFileSync(join(repo,'staged.txt'),'new working state\n');
    const changed=await run();
    expect(changed.find(x=>x.name==='Existing code')?.addedBytes).toBeGreaterThan(0);
    expect(changed.find(x=>x.name==='No Github')?.addedBytes).toBe(0);
    expect((await run()).every(row=>row.addedBytes===0)).toBe(true);
    expect(remote.creates()).toBe(1);
    const {text}=await oldHost.manage({op:'cloud-file'}) as {text:string};
    expect(text).not.toContain('alice');
    expect(text).not.toContain('Existing code');
    await expect(openDeviceCloudBackupKey(text,'different valid password')).rejects.toThrow('백업을 열지 못했습니다');
    const opened=await openDeviceCloudBackupKey(text,password);
    expect(opened.repositories).toHaveLength(2);
    expect(opened.repositories.filter(p=>p.createdForBackup)).toHaveLength(1);
    opened.key.fill(0);
    const newHost=host('clean-device');
    const restore=async(index:number,expected:string)=>{
      const review=await newHost.manage({op:'cloud-open',file:text,passphrase:password}) as {reviewId:string;points:{id:string}[]};
      expect(review.points).toHaveLength(3);
      await newHost.manage({op:'cloud-restore',reviewId:review.reviewId,pointId:review.points[index]!.id,rootId:'default'});
      const r=await refresh(newHost);
      expect(r.error).toBeUndefined();
      const recovered=r.rows.find(row=>row.name==='Existing code');
      expect(recovered?.status).toBe('restored');
      expect(readFileSync(join(recovered!.folder!,'staged.txt'),'utf8')).toBe(expected+'\n');
      expect(git(recovered!.folder!,'show',':staged.txt')).toBe('staged state');
      expect(statSync(join(recovered!.folder!,'capture.bin')).size).toBe(largeBytes);
      expect(git(recovered!.folder!,'hash-object','capture.bin')).toBe(originalCapture);
      expect(git(recovered!.folder!,'rev-parse','HEAD')).toBe(git(repo,'rev-parse','HEAD'));
      expect(git(recovered!.folder!,'branch','--list','release/stable')).toBe('release/stable');
      expect(git(recovered!.folder!,'remote','get-url','origin')).toBe(originalOrigin);
      expect(existsSync(join(recovered!.folder!,'.env'))).toBe(false);
    };
    await restore(0,'new working state');
    await restore(2,'working state');
    expect(registered).toHaveLength(4);

    const fixtureSecret='ghp_'+'A'.repeat(36);
    writeFileSync(join(repo,'private-draft.txt'),fixtureSecret+'\n');
    const guarded=await run();
    expect(guarded.find(row=>row.name==='Existing code')).toMatchObject({status:'saved',reason:'WIP_SECRET_DETECTED, IGNORED_SECRETS',blockedPaths:['private-draft.txt']});
    const review=await newHost.manage({op:'cloud-open',file:text,passphrase:password}) as {reviewId:string;points:{id:string}[]};
    await newHost.manage({op:'cloud-restore',reviewId:review.reviewId,pointId:review.points[0]!.id,rootId:'default'});
    const guardedRestore=(await refresh(newHost)).rows.find(row=>row.name==='Existing code');
    expect(guardedRestore?.reason).toContain('WIP_SECRET_DETECTED');
    expect(git(guardedRestore!.folder!,'rev-parse','HEAD')).toBe(git(repo,'rev-parse','HEAD'));
    expect(existsSync(join(guardedRestore!.folder!,'private-draft.txt'))).toBe(false);
    expect(existsSync(join(guardedRestore!.folder!,'staged.txt'))).toBe(false);
    expect(existsSync(join(guardedRestore!.folder!,'capture.bin'))).toBe(false);

    git(repo,'add','private-draft.txt');
    git(repo,'commit','-qm','Synthetic credential in fixture history','--only','private-draft.txt');
    await oldHost.manage({op:'cloud-backup',passphrase:password,provisionPrivate:true});
    expect((await refresh(oldHost)).rows.find(row=>row.name==='Existing code')).toMatchObject({status:'failed',reason:'SECRET_DETECTED'});
  }finally{removeDir(root);}
},45_000);

test('private provisioning will not reuse a same-named existing repository with the wrong marker',async()=>{
  const token='unit-test-token',calls:string[]=[];
  const remote=createDeviceCloudGithub(token,(async (url:RequestInfo | URL,init?:RequestInit)=>{
    const address=String(url);
    calls.push(address);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer '+token);
    if(address.endsWith('/user'))return Response.json({login:'alice'});
    return Response.json({id:32,private:true,description:'user repo'});
  }) as typeof fetch);
  await expect(remote.provision('agentstoz-backup-file-abcd','AgentsToZ backup '+'a'.repeat(64))).rejects.toThrow('앱이 이 프로젝트에 만든');
  expect(calls).toEqual(['https://api.github.com/user','https://api.github.com/repos/alice/agentstoz-backup-file-abcd']);
});
