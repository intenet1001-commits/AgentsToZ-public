import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DeviceGitRunner,ensureEmptyHooksDir} from '../src/deviceGitRunner';
import {DEVICE_BACKUP_MAX_ITEMS,DeviceBackupManifestStore,type DeviceBackupManifest,type DeviceBackupManifestItem} from '../src/deviceBackupManifest';
import {deviceBackupRefPrefix,fileBackupRemote} from '../src/deviceBackupPush';
import {buildDeviceBackupPlan,runDeviceBackup} from '../src/deviceBackupRun';
import {scanDeviceBackupPreview} from '../src/deviceBackupScan';
import {WIP_FALLBACK_IDENTITY} from '../src/deviceBackupSnapshot';
import {DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES,DeviceTransplantImportError,exportManifest,isValidImportedBranchName,normalizeImportedRelPath,parseImportedManifest} from '../src/deviceTransplantManifestImport';
import {GIT,makeRepo,removeDir,tempDir} from './helpers/deviceBackupRepos';

const BACKUP_ID='0f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b';
const SEAT='device-0123456789';
const CREATED='2026-12-06T01:02:03.456Z';
const PREFIX=deviceBackupRefPrefix(SEAT,CREATED,BACKUP_ID);
const [A,B,W,I,H]=['a','b','d','e','9'].map(c=>c.repeat(40)) as [string,string,string,string,string];
const TOKEN='ghp_'+'Q'.repeat(36);

function item(over:Partial<DeviceBackupManifestItem>={}):DeviceBackupManifestItem{
  return {itemKey:'1'.repeat(64),name:'Alpha',memoryId:'884575df-63c4-407c-8b43-860d1295e663',rootKey:'r1',relPath:'apps/alpha',
    repoKey:'github.com/example/alpha',visibility:'PRIVATE',repositoryId:'R_kgDOAbCdEf',defaultBranch:'main',currentBranch:'feature/x',
    branches:[{name:'main',sha:A,upstream:'origin/main',ahead:0,ref:`${PREFIX}/heads/main`},{name:'feature/x',sha:B,upstream:null,ahead:null,ref:`${PREFIX}/heads/feature/x`}],
    worktrees:[{key:'main',relPath:'apps/alpha',branch:'feature/x',head:B,detachedRef:null,wipRef:`${PREFIX}/wip/main`,wip:W,index:I,wipSkipped:null},
      {key:'wt-0123abcd',relPath:'apps/alpha-wt',branch:null,head:H,detachedRef:`${PREFIX}/detached/wt-0123abcd`,wipRef:null,wip:null,index:null,wipSkipped:'WIP_NOT_SELECTED'}],
    wip:{included:true,skipped:'WIP_NOT_SELECTED'},ignoredSecretNames:['.env.local','keys/'],lfs:false,submodules:['vendor/lib'],filters:false,
    memory:{tracking:'tracked'},identity:'person',authorWarning:null,blockedFiles:[],
    result:{status:'pushed',code:null,verifiedAt:'2026-12-06T01:05:00.000Z'},truncated:false,...over};
}
function manifest(over:Partial<DeviceBackupManifest>={}):DeviceBackupManifest{
  return {version:1,backupId:BACKUP_ID,profileId:null,sourceDeviceId:'7d6c5b4a-3928-4170-8a9b-0c1d2e3f4a5b',seat:SEAT,platform:'win32',appBuild:3770,
    createdAt:CREATED,finishedAt:'2026-12-06T01:06:00.000Z',status:'complete',planHash:'f'.repeat(64),refPrefix:PREFIX,
    roots:[{rootKey:'r1',name:'product_2026'}],items:[item()],checklist:['CLI 로그인(gh·claude·codex 등)은 새 기기에서 다시 연결하세요.'],...over};
}
/** A valid manifest changed by `edit`, as the text a person would import. */
function edited(edit:(m:any)=>void):string{const m=structuredClone(manifest()) as any;edit(m);return JSON.stringify(m);}
function failure(run:()=>unknown):DeviceTransplantImportError{
  try{run();}catch(error){if(error instanceof DeviceTransplantImportError)return error;throw error;}
  throw new Error('expected a DeviceTransplantImportError');
}
const codeOf=(text:string,options={})=>failure(()=>parseImportedManifest(text,options)).code;
/** An error never carries a value from the file: not in its message, its field path or its serialized form. */
function expectNoEcho(error:DeviceTransplantImportError,secret:string){
  for(const s of [error.message,error.field??'',String(error),JSON.stringify(error),JSON.stringify(Object.entries(error))])expect(s).not.toContain(secret);
}

describe('기기 이식: 백업 기록 가져오기 — 형식',()=>{
  test('a valid manifest comes back equal, normalized and deep-frozen',()=>{
    const parsed=parseImportedManifest(JSON.stringify(manifest()));
    expect(parsed).toEqual(manifest());
    for(const part of [parsed,parsed.items,parsed.items[0],parsed.items[0]!.branches[0],parsed.items[0]!.worktrees,parsed.items[0]!.result,parsed.roots[0],parsed.checklist])
      expect(Object.isFrozen(part)).toBe(true);
    expect(()=>{(parsed as any).seat='device-other';}).toThrow();
    expect(()=>{(parsed.items[0]!.branches as any).push({});}).toThrow();
  });

  test('a byte order mark from a Windows editor is tolerated; publicWithheld stays optional',()=>{
    const withheld=manifest({items:[{...item(),publicWithheld:2}]});
    expect(parseImportedManifest('\ufeff'+JSON.stringify(withheld)).items[0]!.publicWithheld).toBe(2);
  });

  test('not text, too large, not JSON, not a manifest, another version',()=>{
    expect(failure(()=>parseImportedManifest(Buffer.from('{}'))).code).toBe('DEVICE_TRANSPLANT_IMPORT_NOT_TEXT');
    expect(codeOf('x'.repeat(DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES+1))).toBe('DEVICE_TRANSPLANT_IMPORT_TOO_LARGE');
    // Bytes, not characters: three-byte Hangul reaches the cap with a third of the characters.
    expect(codeOf('가'.repeat(Math.ceil((DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES+1)/3)))).toBe('DEVICE_TRANSPLANT_IMPORT_TOO_LARGE');
    expect(codeOf('{"version":1,')).toBe('DEVICE_TRANSPLANT_IMPORT_NOT_JSON');
    expect(codeOf('[1,2]')).toBe('DEVICE_TRANSPLANT_IMPORT_NOT_MANIFEST');
    expect(codeOf('null')).toBe('DEVICE_TRANSPLANT_IMPORT_NOT_MANIFEST');
    expect(codeOf(edited(m=>{m.version=2;}))).toBe('DEVICE_TRANSPLANT_IMPORT_VERSION');
    expect(codeOf(edited(m=>{delete m.version;}))).toBe('DEVICE_TRANSPLANT_IMPORT_VERSION');
  });

  test('an unfinished backup is not something to restore from',()=>{
    expect(codeOf(edited(m=>{m.status='running';m.finishedAt=null;}))).toBe('DEVICE_TRANSPLANT_IMPORT_NOT_FINISHED');
    expect(codeOf(edited(m=>{m.status='deleted';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.finishedAt=null;}))).toBe('DEVICE_TRANSPLANT_IMPORT_TIME_INVALID');
  });

  test('unknown keys are refused at every level without naming them; missing keys are named by schema',()=>{
    const unknownTop=failure(()=>parseImportedManifest(edited(m=>{m[TOKEN]=1;})));
    expect(unknownTop.code).toBe('DEVICE_TRANSPLANT_IMPORT_UNKNOWN_KEY');
    expectNoEcho(unknownTop,TOKEN);
    const unknownBranch=failure(()=>parseImportedManifest(edited(m=>{m.items[0].branches[1].note=TOKEN;})));
    expect([unknownBranch.code,unknownBranch.field]).toEqual(['DEVICE_TRANSPLANT_IMPORT_UNKNOWN_KEY','items[0].branches[1]']);
    expectNoEcho(unknownBranch,TOKEN);
    expect(failure(()=>parseImportedManifest(edited(m=>{m.items[0].result.extra=true;}))).field).toBe('items[0].result');
    // JSON.parse makes "__proto__" an own key: it is an unknown key, never a prototype.
    const proto=JSON.stringify(manifest()).replace('"seat":','"__proto__":{"polluted":true},"seat":');
    expect(codeOf(proto)).toBe('DEVICE_TRANSPLANT_IMPORT_UNKNOWN_KEY');
    expect(({} as any).polluted).toBeUndefined();
    const missing=failure(()=>parseImportedManifest(edited(m=>{delete m.items[0].branches[0].sha;})));
    expect([missing.code,missing.field]).toEqual(['DEVICE_TRANSPLANT_IMPORT_MISSING_KEY','items[0].branches[0].sha']);
    expect(failure(()=>parseImportedManifest(edited(m=>{delete m.checklist;}))).field).toBe('checklist');
  });

  test('item count, item size and duplicates',()=>{
    expect(codeOf(edited(m=>{m.items=Array.from({length:DEVICE_BACKUP_MAX_ITEMS+1},()=>m.items[0]);}))).toBe('DEVICE_TRANSPLANT_IMPORT_TOO_MANY_ITEMS');
    const twoFiftySix=edited(m=>{m.items=Array.from({length:DEVICE_BACKUP_MAX_ITEMS},(_,i)=>({...m.items[0],itemKey:i.toString(16).padStart(64,'0')}));});
    expect(parseImportedManifest(twoFiftySix).items).toHaveLength(DEVICE_BACKUP_MAX_ITEMS);
    expect(codeOf(edited(m=>{m.items=[m.items[0],m.items[0]];}))).toBe('DEVICE_TRANSPLANT_IMPORT_DUPLICATE');
    expect(codeOf(edited(m=>{m.items[0].branches[1].name='main';m.items[0].branches[1].ref=`${PREFIX}/heads/main`;}))).toBe('DEVICE_TRANSPLANT_IMPORT_DUPLICATE');
    expect(codeOf(edited(m=>{m.roots.push({...m.roots[0]});}))).toBe('DEVICE_TRANSPLANT_IMPORT_DUPLICATE');
    // 256 branches with long names stay under the list cap but exceed one item's 64KB.
    const long=edited(m=>{m.items[0].branches=Array.from({length:256},(_,i)=>{const name=`b${i}/${'n'.repeat(200)}`;return {name,sha:A,upstream:null,ahead:null,ref:`${PREFIX}/heads/${name}`};});});
    expect(codeOf(long)).toBe('DEVICE_TRANSPLANT_IMPORT_ITEM_TOO_LARGE');
    expect(codeOf(edited(m=>{m.items[0].branches=Array.from({length:257},()=>m.items[0].branches[0]);}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
  });

  test('IDs, times, hashes and enumerations',()=>{
    expect(codeOf(edited(m=>{m.backupId=BACKUP_ID.toUpperCase();}))).toBe('DEVICE_TRANSPLANT_IMPORT_ID_INVALID');
    expect(codeOf(edited(m=>{m.items[0].itemKey='1'.repeat(63);}))).toBe('DEVICE_TRANSPLANT_IMPORT_ID_INVALID');
    expect(codeOf(edited(m=>{m.items[0].memoryId='884575df';}))).toBe('DEVICE_TRANSPLANT_IMPORT_ID_INVALID');
    expect(parseImportedManifest(edited(m=>{m.items[0].memoryId=m.items[0].memoryId.toUpperCase();})).items[0]!.memoryId).toBe('884575df-63c4-407c-8b43-860d1295e663');
    expect(codeOf(edited(m=>{m.sourceDeviceId='device-1';}))).toBe('DEVICE_TRANSPLANT_IMPORT_ID_INVALID');
    expect(codeOf(edited(m=>{m.items[0].result.verifiedAt='yesterday';}))).toBe('DEVICE_TRANSPLANT_IMPORT_TIME_INVALID');
    expect(codeOf(edited(m=>{m.planHash='F'.repeat(64);}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.platform='freebsd';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.appBuild=-1;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].lfs='false';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].result.status='done';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].rootKey='r9';}))).toBe('DEVICE_TRANSPLANT_IMPORT_ROOT_UNKNOWN');
    // Names a screen shows carry no control or direction-changing characters.
    expect(codeOf(edited(m=>{m.items[0].name='Alpha\u202egpj.exe';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.checklist=['line\nbreak'];}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
  });
});

describe('기기 이식: 백업 기록 가져오기 — git 값',()=>{
  test('a SHA is 40 or 64 lowercase hex',()=>{
    for(const bad of ['a'.repeat(39),'a'.repeat(41),'a'.repeat(63),'A'.repeat(40),'g'.repeat(40),`${'a'.repeat(39)} `])
      expect(codeOf(edited(m=>{m.items[0].branches[0].sha=bad;}))).toBe('DEVICE_TRANSPLANT_IMPORT_SHA_INVALID');
    expect(parseImportedManifest(edited(m=>{m.items[0].branches[0].sha='c'.repeat(64);})).items[0]!.branches[0]!.sha).toBe('c'.repeat(64));
    expect(codeOf(edited(m=>{m.items[0].worktrees[0].index='x';}))).toBe('DEVICE_TRANSPLANT_IMPORT_SHA_INVALID');
  });

  test('the ref prefix must be the one this backup produces',()=>{
    expect(codeOf(edited(m=>{m.refPrefix=deviceBackupRefPrefix('device-other',CREATED,BACKUP_ID);}))).toBe('DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID');
    expect(codeOf(edited(m=>{m.refPrefix='refs/heads';}))).toBe('DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID');
    expect(codeOf(edited(m=>{m.createdAt='2026-12-06T01:02:04.000Z';}))).toBe('DEVICE_TRANSPLANT_IMPORT_REF_PREFIX_INVALID');
    expect(codeOf(edited(m=>{m.seat='Device 2';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
  });

  test('every ref is exactly its place under the prefix',()=>{
    const bad:[string,(m:any)=>void][]=[
      ['a branch ref', m=>{m.items[0].branches[0].ref='refs/heads/main';}],
      ['another backup', m=>{m.items[0].branches[0].ref=`${deviceBackupRefPrefix(SEAT,CREATED,'1f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b')}/heads/main`;}],
      ['a different branch', m=>{m.items[0].branches[0].ref=`${PREFIX}/heads/feature/x`;}],
      ['a forced refspec', m=>{m.items[0].branches[0].ref=`+${PREFIX}/heads/main`;}],
      ['a parent walk', m=>{m.items[0].branches[0].ref=`${PREFIX}/heads/../../../heads/main`;}],
      ['another worktree', m=>{m.items[0].worktrees[0].wipRef=`${PREFIX}/wip/wt-0123abcd`;}],
      ['a detached ref as wip', m=>{m.items[0].worktrees[1].detachedRef=`${PREFIX}/wip/wt-0123abcd`;}],
    ];
    for(const [,edit] of bad)expect(codeOf(edited(edit))).toBe('DEVICE_TRANSPLANT_IMPORT_REF_INVALID');
  });

  test('what the backup writes together is read together',()=>{
    expect(codeOf(edited(m=>{m.items[0].worktrees[0].wip=null;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].worktrees[0].index=null;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].worktrees[1].head=null;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].wip.included=false;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
    expect(codeOf(edited(m=>{m.items[0].worktrees[1].key='wt-zz';}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
  });

  test('branch names follow git check-ref-format',()=>{
    const invalid=['','..','a..b','-x','a b','a\tb','a~1','a^','a:b','a?','a*','a[b','a\\b','/a','a/','a//b','.a','a/.b','a.lock','a/b.lock','a.','a@{1}','HEAD','@','a\u0000b','a\u007fb','a\u202eb','x'.repeat(256)];
    for(const name of invalid){
      expect(isValidImportedBranchName(name)).toBe(false);
      expect(codeOf(edited(m=>{m.items[0].branches[1].name=name;m.items[0].branches[1].ref=`${PREFIX}/heads/${name}`;}))).toBe('DEVICE_TRANSPLANT_IMPORT_BRANCH_INVALID');
    }
    for(const name of ['main','feature/x','v1.2','release-2026.12','한글/브랜치','a@b','x'.repeat(255)])expect(isValidImportedBranchName(name)).toBe(true);
    const korean=parseImportedManifest(edited(m=>{m.items[0].branches[1].name='한글/브랜치';m.items[0].branches[1].ref=`${PREFIX}/heads/한글/브랜치`;}));
    expect(korean.items[0]!.branches[1]!.ref).toBe(`${PREFIX}/heads/한글/브랜치`);
    expect(codeOf(edited(m=>{m.items[0].currentBranch='a..b';}))).toBe('DEVICE_TRANSPLANT_IMPORT_BRANCH_INVALID');
    expect(codeOf(edited(m=>{m.items[0].branches[0].upstream='origin/a..b';}))).toBe('DEVICE_TRANSPLANT_IMPORT_BRANCH_INVALID');
    const echoed=failure(()=>parseImportedManifest(edited(m=>{m.items[0].branches[1].name=`${TOKEN}..x`;m.items[0].branches[1].ref=`${PREFIX}/heads/${TOKEN}..x`;})));
    expect(echoed.field).toBe('items[0].branches[1].name');
    expectNoEcho(echoed,TOKEN);
  });

  test('folder paths are relative and \\ is read as /',()=>{
    for(const bad of ['/abs','../up','a/../b','a\\..\\b','a/./b','a//b','a/','C:/x','c:\\x','\\\\server\\share','x\u0000y',`${'p'.repeat(256)}/q`]){
      expect(normalizeImportedRelPath(bad)).toBeNull();
      expect(codeOf(edited(m=>{m.items[0].relPath=bad;}))).toBe('DEVICE_TRANSPLANT_IMPORT_PATH_INVALID');
    }
    expect(codeOf(edited(m=>{m.items[0].worktrees[1].relPath='../outside';}))).toBe('DEVICE_TRANSPLANT_IMPORT_PATH_INVALID');
    const windows=parseImportedManifest(edited(m=>{m.items[0].relPath='apps\\alpha';m.items[0].worktrees[0].relPath='apps\\alpha';}));
    expect([windows.items[0]!.relPath,windows.items[0]!.worktrees[0]!.relPath]).toEqual(['apps/alpha','apps/alpha']);
    // The project that is the root itself.
    expect(parseImportedManifest(edited(m=>{m.items[0].relPath='';})).items[0]!.relPath).toBe('');
  });
});

describe('기기 이식: 백업 기록 가져오기 — 저장소 주소',()=>{
  const repo=(key:string,status='pushed',options={})=>parseImportedManifest(edited(m=>{m.items[0].repoKey=key;m.items[0].result.status=status;}),options).items[0]!.repoKey;
  const repoCode=(key:string,status='pushed',options={})=>codeOf(edited(m=>{m.items[0].repoKey=key;m.items[0].result.status=status;}),options);

  test('GitHub keys and https addresses become github.com/owner/repo',()=>{
    expect(repo('github.com/example/alpha')).toBe('github.com/example/alpha');
    expect(repo('GitHub.com/example/alpha')).toBe('github.com/example/alpha');
    expect(repo('github.com/example/alpha.git')).toBe('github.com/example/alpha');
    expect(repo('https://github.com/example/alpha.git')).toBe('github.com/example/alpha');
    expect(repo('https://github.com/example/alpha')).toBe('github.com/example/alpha');
    expect(repo('github.com/example/alpha','skipped')).toBe('github.com/example/alpha');
  });

  test('a user name or password in an address refuses the file, whatever the item status, and is never echoed',()=>{
    for(const key of [`https://${TOKEN}@github.com/example/alpha.git`,`https://x-access-token:${TOKEN}@github.com/example/alpha`,`${TOKEN}@github.com/example/alpha`,
      `https://github.com@${TOKEN}.example/alpha`,`file://${TOKEN}@localhost/tmp/alpha.git`]){
      for(const status of ['pushed','skipped']){
        const error=failure(()=>repo(key,status,{allowLocal:true}));
        expect(error.code).toBe('DEVICE_TRANSPLANT_IMPORT_REPO_CREDENTIALS');
        expect(error.field).toBe('items[0].repoKey');
        expectNoEcho(error,TOKEN);
      }
    }
  });

  test('anything else is refused when the item sent something there, dropped when it was skipped',()=>{
    for(const key of ['gitlab.com/example/alpha','http://github.com/example/alpha','ssh://github.com/example/alpha','https://github.com/example/alpha?x=1',
      'https://github.com/example/alpha#main','https://github.com:8443/example/alpha','https://www.github.com/example/alpha','github.com/example','github.com/example/alpha/tree/main',
      'github.com/-x/alpha','github.com/example/al pha','file']){
      for(const status of ['pushed','unknown','failed'])expect(repoCode(key,status)).toBe('DEVICE_TRANSPLANT_IMPORT_REPO_UNSUPPORTED');
      expect(repo(key,'skipped')).toBeNull();
    }
    expect(codeOf(edited(m=>{m.items[0].repoKey=42;}))).toBe('DEVICE_TRANSPLANT_IMPORT_FIELD_INVALID');
  });

  test('local repositories only with allowLocal',()=>{
    for(const key of ['file:///tmp/alpha-remote.git','file://localhost/tmp/alpha-remote.git','file:alpha-remote']){
      expect(repoCode(key)).toBe('DEVICE_TRANSPLANT_IMPORT_REPO_LOCAL_NOT_ALLOWED');
      expect(repo(key,'skipped')).toBeNull();
      expect(repo(key,'pushed',{allowLocal:true})).toBe(key);
    }
    expect(repoCode('file://server/share/alpha.git','pushed',{allowLocal:true})).toBe('DEVICE_TRANSPLANT_IMPORT_REPO_UNSUPPORTED');
  });
});

describe('기기 이식: 백업 기록 내보내기',()=>{
  let root='',runner:DeviceGitRunner;
  beforeAll(()=>{root=tempDir('transplant-import');runner=new DeviceGitRunner(GIT,ensureEmptyHooksDir(join(root,'.hooks')));});
  afterAll(()=>removeDir(root));

  test('a finished record exports as the text the importer reads back unchanged',async()=>{
    const store=new DeviceBackupManifestStore(join(root,'app-a'));
    const {items,...shell}=manifest();
    await store.create({...shell,status:'running',finishedAt:null,items:[],checklist:[]});
    await store.recordItem(BACKUP_ID,items[0]!);
    expect(failure(()=>exportManifest(store,BACKUP_ID)).code).toBe('DEVICE_TRANSPLANT_EXPORT_NOT_FINISHED');
    await store.finish(BACKUP_ID,'partial','2026-12-06T01:06:00.000Z',['남은 일']);
    const exported=exportManifest(store,BACKUP_ID);
    expect(exported.fileName).toBe(`agentstoz-backup-${SEAT}-20261206T010203Z-0f1e2d3c.json`);
    expect(parseImportedManifest(exported.text)).toEqual(store.read(BACKUP_ID)!);
    expect(failure(()=>exportManifest(store,'1f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b')).code).toBe('DEVICE_TRANSPLANT_EXPORT_NOT_FOUND');
    let storeError:unknown=null;
    try{exportManifest(store,'../escape');}catch(error){storeError=error;}
    expect((storeError as {code?:string}|null)?.code).toBe('DEVICE_BACKUP_ID_INVALID');
  });

  test('a record the other device could not read is not exported',async()=>{
    const store=new DeviceBackupManifestStore(join(root,'app-b'));
    await store.create({...manifest(),items:[]});
    await store.recordItem(BACKUP_ID,item({repoKey:'file:alpha-remote',visibility:'LOCAL'}));
    const error=failure(()=>exportManifest(store,BACKUP_ID));
    expect([error.code,error.reason,error.field]).toEqual(['DEVICE_TRANSPLANT_EXPORT_INVALID','DEVICE_TRANSPLANT_IMPORT_REPO_LOCAL_NOT_ALLOWED','items[0].repoKey']);
    expect(parseImportedManifest(exportManifest(store,BACKUP_ID,{allowLocal:true}).text,{allowLocal:true}).items[0]!.repoKey).toBe('file:alpha-remote');
  });

  test('a real backup of a local repository round-trips (allowLocal) and keeps every ref and SHA',async()=>{
    const {repo,bare}=makeRepo(root,'alpha',{remote:true});
    writeFileSync(join(repo,'README.md'),'uncommitted\n');
    const appData=join(root,'app-c'),store=new DeviceBackupManifestStore(appData);
    const roots=[{rootKey:'r1',name:'product',path:root}];
    const project={portId:'alpha',name:'Alpha',folderPath:repo};
    const plan=buildDeviceBackupPlan(await scanDeviceBackupPreview(runner,[project],{roots}),'seat-2');
    const remote=fileBackupRemote(runner,repo,`file://${bare}`,`file://${bare}`);
    const backup=await runDeviceBackup({runner,store,scratchRoot:join(appData,'device-backup','tmp'),roots,withLease:async(_f,work)=>work(),
      resolveRemote:async()=>remote,identity:async()=>WIP_FALLBACK_IDENTITY,seat:'seat-2',profileId:null,deviceId:null,platform:process.platform,appBuild:null},
    {planHash:plan.planHash,projects:[{project,wip:true}]});
    expect(backup.status).toBe('complete');
    expect(backup.items[0]!.worktrees[0]!.wipRef).toBe(`${backup.refPrefix}/wip/main`);
    expect(failure(()=>exportManifest(store,backup.backupId)).reason).toBe('DEVICE_TRANSPLANT_IMPORT_REPO_LOCAL_NOT_ALLOWED');
    const imported=parseImportedManifest(exportManifest(store,backup.backupId,{allowLocal:true}).text,{allowLocal:true});
    expect(imported).toEqual(backup);
    expect(imported.items[0]!.relPath).toBe('alpha');
  });
});
