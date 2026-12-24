import {PlatformCliError} from './platformCliProtocol';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {PlatformCliHost,runPlatformCliProcess,type PlatformCliExecution,type PlatformCliProcess,type PlatformCliProject} from './platformCliHost';
import {platformCliHash} from './platformCliStore';
import {PLATFORM_CLI_DEFAULT_ACCOUNT,platformCliRequestId,platformCliText,type PlatformCliAccount} from './platformCliProtocol';
import {readPrivateFileStrict,writePrivateFileAtomically,pathEntryExists} from './remoteControlHostVault';
import {withOwnedPortalFileLock} from './portalFileLock';
import {gitCredentialHelperCommand} from './deviceGitRunner';

export interface GithubPushPlan {id:string;targetId:string;projectLabel:string;accountId:string;accountLabel:string;identity:string;remote:string;repository:string;branch:string;head:string;expiresAt:number}
/** The bound repository's remote — never a different origin when it disappeared — else origin, else the only one. */
function pickDefaultRemote(boundRepository:string|undefined,remotes:readonly {name:string;repository:string}[]):string|null {
  const matched=boundRepository?remotes.filter(r=>r.repository.toLowerCase()===boundRepository.toLowerCase()):[];
  return boundRepository?(matched.length===1?matched[0]!.name:null):remotes.some(r=>r.name==='origin')?'origin':remotes.length===1?remotes[0]!.name:null;
}
/** What a device backup may use of one project's GitHub account (see `backupAccess`). */
export interface GithubBackupAccess {
  repository:string;repositoryId:string;visibility:'PRIVATE'|'PUBLIC';
  withCredential<T>(run:(credential:{config:string[];env:Record<string,string>})=>Promise<T>):Promise<T>;
}
interface PrivatePlan {view:GithubPushPlan;account:PlatformCliAccount;project:PlatformCliProject;repositoryId:string;folderPath?:string;state:'ready'|'executing'|'done'}
interface PushReceipt {requestId:string;fingerprint:string;targetId:string;planId:string;state:'executing'|'completed'|'failed';repository:string;branch:string;commit:string;at:number}
const quote=(v:string)=>"'"+v.replaceAll("'","'\\''")+"'";
export function platformGithubRepository(value:string):string {
  const v=value.trim();const m=/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\.git)?$/.exec(v);
  if(!m||m[1]!.split('/').some(v=>v==='.'||v==='..'))throw new PlatformCliError('GitHub.com 저장소 주소를 확인하세요.');return m[1]!;
}
export class PlatformGithubPush {
  private plans=new Map<string,PrivatePlan>();
  constructor(readonly host:PlatformCliHost,readonly gitExecutable:string,private readonly run=runPlatformCliProcess){}
  /** Existing authorized project-push callers can reuse the broker without receiving credentials. */
  async pushDefault(targetId:string,requestId:string,folderPath?:string) {
    platformCliRequestId(requestId);
    const file=join(this.host.store.root,'push-receipts.json'),raw=readPrivateFileStrict(file);
    if(raw===null&&pathEntryExists(file))throw new PlatformCliError('이전 푸시 기록을 확인하지 못했습니다. 다시 전송하지 않았습니다.');
    if(raw){
      if(raw.length>512*1024)throw new PlatformCliError('푸시 기록 한도를 확인하세요.');
      const rows=JSON.parse(raw);if(!Array.isArray(rows)||rows.length>512)throw new PlatformCliError('푸시 기록을 확인하세요.');
      const old=rows.find(r=>r?.requestId===requestId);
      if(old){if(old.targetId!==targetId||!['executing','completed','failed'].includes(old.state))throw new PlatformCliError('푸시 요청 ID를 확인하세요.');return {...old,replayed:true};}
    }
    const options=await this.options(targetId,folderPath);
    if(!options.defaultRemote)throw new PlatformCliError('이 프로젝트에 연결한 GitHub 원격을 확인하세요. 다른 저장소로 푸시하지 않았습니다.');
    const plan=await this.prepare(targetId,options.defaultAccountId,options.defaultRemote,folderPath);
    return this.execute(targetId,plan.id,requestId);
  }
  private async git(project:PlatformCliProject,args:string[],account?:PlatformCliAccount,template?:PlatformCliExecution):Promise<PlatformCliProcess> {
    return this.run({executable:this.gitExecutable,args,cwd:project.cwd,env:template?.env??{...process.env,GIT_TERMINAL_PROMPT:'0'},account:account??{id:'',provider:'github',label:'',identity:null,state:'unchecked',revision:''}});
  }
  /** The remote's one GitHub push URL, refusing a repository config that could send the push elsewhere. */
  private async remoteRepository(project:PlatformCliProject,remote:string):Promise<string> {
    if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(remote))throw new PlatformCliError('등록된 Git 원격을 선택하세요.');
    const r=await this.git(project,['remote','get-url','--push','--all',remote]);
    const urls=r.stdout.trim().split(/\r?\n/).filter(Boolean);
    if(r.code||urls.length!==1)throw new PlatformCliError('전송 주소가 하나인 Git 원격을 선택하세요.');
    const repository=platformGithubRepository(urls[0]!);
    await this.assertLocalTransport(project);
    return repository;
  }
  private async assertLocalTransport(project:PlatformCliProject) {
    // A local rewrite or HTTP credential header could override the reviewed destination/account.
    const config=await this.git(project,['config','--local','--includes','--name-only','--get-regexp','^(url\\..*\\.(insteadof|pushinsteadof)|http\\..*(extraheader|cookiefile|sslverify|proxy)|credential\\..*)$']);
    if(config.stdout.trim())throw new PlatformCliError('저장소의 URL 재작성·HTTP 인증 설정을 확인해야 합니다. 선택한 계정으로 푸시하지 않았습니다.');
    if(config.code!==0&&config.code!==1)throw new PlatformCliError('Git 저장소 설정을 확인하지 못했습니다.');
  }
  private async snapshot(project:PlatformCliProject,remote:string) {
    const repository=await this.remoteRepository(project,remote);
    const branch=await this.git(project,['symbolic-ref','--quiet','--short','HEAD']);
    const head=await this.git(project,['rev-parse','--verify','HEAD']);
    if(branch.code||head.code||!branch.stdout.trim()||!/^[0-9a-f]{40,64}$/.test(head.stdout.trim()))throw new PlatformCliError('브랜치에 연결된 커밋이 있어야 푸시할 수 있습니다.');
    const ref=await this.git(project,['check-ref-format','refs/heads/'+branch.stdout.trim()]);if(ref.code)throw new PlatformCliError('푸시할 브랜치를 확인하세요.');
    return {repository,branch:branch.stdout.trim(),head:head.stdout.trim()};
  }
  async projectOrigin(targetId:string) {
    const project=await this.host.deps.resolveProject(targetId);
    const remote=await this.git(project,['remote','get-url','--all','origin']);
    const urls=remote.stdout.trim().split(/\r?\n/).filter(Boolean);
    if(remote.code||urls.length!==1)throw new PlatformCliError('프로젝트의 GitHub origin 주소를 먼저 설정하세요.');
    return {project,repository:platformGithubRepository(urls[0]!)};
  }
  async readProjectAccess(targetId:string,accountId:string) {
    const {project,repository}=await this.projectOrigin(targetId);
    const account=await this.host.account(accountId,'github');
    if(account.source==='default'||!account.identity||account.state!=='ready')
      throw new PlatformCliError('저장하고 연결 상태를 확인한 GitHub 계정을 선택하세요.');
    await this.host.using(account,project,['api','repos/'+repository],async execution=>{
      const result=await(this.host.deps.run??runPlatformCliProcess)(execution);
      let data:unknown;try{data=JSON.parse(result.stdout);}catch{/* A failed request has no usable result. */}
      const repo=data as {full_name?:string;node_id?:string;permissions?:{pull?:boolean}}|undefined;
      if(result.code!==0||typeof repo?.full_name!=='string'||repo.full_name.toLowerCase()!==repository.toLowerCase()
        ||typeof repo.node_id!=='string'||repo.permissions?.pull!==true)
        throw new PlatformCliError('이 계정의 저장소 읽기 권한을 확인하지 못했습니다. GitHub 초대와 조직 SSO를 확인하세요.');
    });
    const current=await this.projectOrigin(targetId);
    if(current.project.cwd!==project.cwd||current.repository.toLowerCase()!==repository.toLowerCase())
      throw new PlatformCliError('프로젝트의 저장소가 변경되었습니다. 다시 확인하세요.');
    await this.host.assertCurrent(account);
    return {targetId,repository,accountId};
  }
  async options(targetId:string,folderPath?:string) {
    const project=await this.host.deps.resolveProject(targetId,folderPath),r=await this.git(project,['remote']);
    if(r.code)throw new PlatformCliError('등록 프로젝트의 Git 원격을 조회하지 못했습니다.');
    const remotes:{name:string;repository:string}[]=[];
    for(const name of r.stdout.trim().split(/\r?\n/).filter(Boolean).slice(0,32)){
      try{const s=await this.snapshot(project,name);remotes.push({name,repository:s.repository});}catch{/* Unsafe or non-GitHub remotes are not candidates. */}
    }
    const binding=this.host.store.binding(targetId,'github');
    const defaultRemote=pickDefaultRemote(binding?.resourceId,remotes);
    return {targetId,projectLabel:project.label,accounts:(await this.host.accounts('github')).filter(a=>a.state==='ready'||a.source==='default'),binding,defaultAccountId:binding?.accountId??PLATFORM_CLI_DEFAULT_ACCOUNT,defaultRemote,remotes};
  }
  /** Only the project's configured destination may be used by the device sync screen. */
  async syncTarget(targetId:string,folderPath:string) {
    const project=await this.host.deps.resolveProject(targetId,folderPath);
    const listed=await this.git(project,['remote']);
    if(listed.code)throw new PlatformCliError('등록 프로젝트의 Git 원격을 조회하지 못했습니다.');
    const names=listed.stdout.trim().split(/\r?\n/).filter(Boolean);
    const remotes:{name:string;repository:string}[]=[];
    let unresolved=false;
    for(const name of names){
      try{remotes.push({name,repository:await this.remoteRepository(project,name)});}
      catch{
        for(const argv of [['remote','get-url','--all',name],['remote','get-url','--push','--all',name]]){
          const urls=await this.git(project,argv);
          if(urls.code||/github\.com/i.test(urls.stdout))unresolved=true;
        }
      }
    }
    const binding=this.host.store.binding(targetId,'github');
    const selected=pickDefaultRemote(binding?.resourceId,remotes);
    return {remote:remotes.find(r=>r.name===selected)??null,
      accountId:binding?.accountId??PLATFORM_CLI_DEFAULT_ACCOUNT,
      canCreate:!binding?.resourceId&&!unresolved&&!remotes.length&&!names.includes('github'),
      createRemote:names.includes('origin')?'github':'origin'};
  }
  async provisionSyncRepository(input:{targetId:string;folderPath:string;accountId:string;name:string;remote:string;head:string;branch:string}) {
    const {targetId,folderPath,accountId,name,remote,head,branch}=input;
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(name)||/^\.+$/.test(name)||!['origin','github'].includes(remote))
      throw new PlatformCliError('새 비공개 저장소 이름을 확인하세요.');
    const project=await this.host.deps.resolveProject(targetId,folderPath),account=await this.host.account(accountId,'github');
    if(!account.identity||!/^[A-Za-z0-9-]{1,39}$/.test(account.identity)||account.state!=='ready')
      throw new PlatformCliError('GitHub 로그인을 확인하세요.');
    const repository=account.identity+'/'+name;
    const marker='AgentsToZ source sync '+platformCliHash(targetId).slice(0,32);
    const assertSource=async()=>{
      const target=await this.syncTarget(targetId,folderPath);
      if(!target.canCreate||target.createRemote!==remote||target.accountId!==accountId)throw new PlatformCliError('검토한 Git 원격 또는 계정이 변경되었습니다.');
      await this.assertLocalTransport(project);
      const current=await this.git(project,['symbolic-ref','--quiet','--short','HEAD']);
      const commit=await this.git(project,['rev-parse','--verify','HEAD']);
      if(current.code||commit.code||current.stdout.trim()!==branch||commit.stdout.trim()!==head)
        throw new PlatformCliError('검토한 브랜치 또는 커밋이 변경되었습니다.');
      await this.host.assertCurrent(account);
    };
    await assertSource();
    const api=(args:string[])=>this.host.using(account,project,['api',...args],(execution)=>(this.host.deps.run??runPlatformCliProcess)(execution));
    let response=await api(['repos/'+repository]);
    if(response.code&&/HTTP 404\b/.test(response.stderr)){
      await api(['--method','POST','user/repos','-f','name='+name,'-f','description='+marker,'-F','private=true']);
      response=await api(['repos/'+repository]);
    }
    let row:{full_name?:string;private?:boolean;description?:string;permissions?:{push?:boolean}}|null=null;
    try{row=JSON.parse(response.stdout);}catch{/* A failed read cannot authorize attaching a remote. */}
    if(response.code||!row?.private||row.full_name?.toLowerCase()!==repository.toLowerCase()||row.description!==marker||row.permissions?.push!==true)
      throw new PlatformCliError('같은 이름의 저장소가 있거나 비공개 저장소 생성을 확인하지 못했습니다.');
    await assertSource();
    const add=await this.git(project,['remote','add',remote,'https://github.com/'+repository+'.git']);
    if(add.code)throw new PlatformCliError('GitHub 저장소는 확인했지만 로컬 원격을 연결하지 못했습니다.');
    if((await this.remoteRepository(project,remote)).toLowerCase()!==repository.toLowerCase())
      throw new PlatformCliError('추가한 Git 원격 주소를 확인하세요.');
    return {repository,accountId:account.id};
  }
  async readPreparedBranch(planId:string) {
    const p=this.plans.get(planId);
    if(!p||(p.state==='ready'&&p.view.expiresAt<Date.now()))throw new PlatformCliError('푸시 계획을 다시 확인하세요.');
    await this.host.assertCurrent(p.account);
    const v=p.view, ref='refs/heads/'+v.branch;
    if(await this.repository(p.account,p.project,v.repository)!==p.repositoryId)
      throw new PlatformCliError('원격 저장소의 정체성이 변경되었습니다.');
    const result=await this.host.using(p.account,p.project,[],async execution=>{
      const env={...execution.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ASKPASS:'',SSH_ASKPASS:''};
      return this.run({...execution,env,executable:this.gitExecutable,args:['-c','credential.helper=',
        '-c','credential.https://github.com.helper='+gitCredentialHelperCommand(execution.executable),'-c','http.extraHeader=',
        'ls-remote','--exit-code','--heads','https://github.com/'+v.repository+'.git',ref]});
    });
    if(result.code===2&&!result.stdout.trim())return null;
    const [sha,found,...extra]=result.stdout.trim().split(/\s+/);
    if(result.code||!sha||!/^[a-f0-9]{40,64}$/.test(sha)||found!==ref||extra.length)throw new PlatformCliError('GitHub에서 원격 브랜치를 확인하지 못했습니다.');
    return sha;
  }
  releaseSyncPlan(planId:string) {
    if(this.plans.get(planId)?.state!=='executing')this.plans.delete(planId);
  }
  private async repository(account:PlatformCliAccount,project:PlatformCliProject,repository:string) {
    return this.host.using(account,project,['api','repos/'+repository],async execution=>{
      const r=await(this.host.deps.run??runPlatformCliProcess)(execution);
      let v:any;try{v=JSON.parse(r.stdout);}catch{}
      if(r.code!==0||!v||v.permissions?.push!==true||typeof v.node_id!=='string'||v.full_name?.toLowerCase()!==repository.toLowerCase())throw new PlatformCliError('선택한 GitHub 계정의 저장소 쓰기 권한을 확인하지 못했습니다.');
      return v.node_id as string;
    });
  }
  /**
   * 기기 백업 (src/deviceBackupPush.ts `githubBackupRemote`): the project's own GitHub account — its binding, never a
   * substitute when that binding no longer matches — the repository's identity and visibility, and a way to run git
   * with that account's `gh auth git-credential`. The token stays in the child environment `using` builds: never argv,
   * never a URL. What is pushed and where is decided and checked by the backup, which only pushes hidden refs.
   */
  async backupAccess(targetId:string,folderPath?:string):Promise<GithubBackupAccess> {
    // Same remote and account choice as a reviewed push (`options`), but a detached HEAD or an unborn branch is fine:
    // a backup pushes hidden refs, never the current branch.
    const project=await this.host.deps.resolveProject(targetId,folderPath),listed=await this.git(project,['remote']);
    if(listed.code)throw new PlatformCliError('등록 프로젝트의 Git 원격을 조회하지 못했습니다.');
    const remotes:{name:string;repository:string}[]=[];
    for(const name of listed.stdout.trim().split(/\r?\n/).filter(Boolean).slice(0,32)){
      try{remotes.push({name,repository:await this.remoteRepository(project,name)});}catch{/* Unsafe or non-GitHub remotes are not candidates. */}
    }
    const binding=this.host.store.binding(targetId,'github'),remote=pickDefaultRemote(binding?.resourceId,remotes);
    if(!remote)throw new PlatformCliError('이 프로젝트에 연결한 GitHub 원격을 확인하세요. 다른 저장소로 백업하지 않았습니다.');
    const account=await this.host.account(binding?.accountId??PLATFORM_CLI_DEFAULT_ACCOUNT,'github');
    if(account.provider!=='github'||account.state!=='ready'||!account.identity)throw new PlatformCliError('연결 상태를 확인한 GitHub 계정을 선택하세요.');
    const repository=remotes.find(r=>r.name===remote)!.repository;
    const info=await this.host.using(account,project,['api','repos/'+repository],async execution=>{
      const r=await(this.host.deps.run??runPlatformCliProcess)(execution);
      let v:any;try{v=JSON.parse(r.stdout);}catch{}
      if(r.code!==0||!v||v.permissions?.push!==true||typeof v.node_id!=='string'||v.full_name?.toLowerCase()!==repository.toLowerCase()||typeof v.private!=='boolean')
        throw new PlatformCliError('선택한 GitHub 계정의 저장소 쓰기 권한을 확인하지 못했습니다.');
      return {repositoryId:v.node_id as string,visibility:v.private?'PRIVATE' as const:'PUBLIC' as const};
    });
    return {repository,...info,withCredential:run=>this.host.using(account,project,[],async execution=>{
      // Re-read before every use: the remote and the repository config must still be the ones that were checked.
      if((await this.remoteRepository(project,remote)).toLowerCase()!==repository.toLowerCase())throw new PlatformCliError('프로젝트의 저장소가 변경되었습니다. 백업하지 않았습니다.');
      await this.host.assertCurrent(account);
      const env:Record<string,string>={GH_PROMPT_DISABLED:'1'};
      for(const key of ['GH_TOKEN','GH_HOST','GH_CONFIG_DIR'] as const){const value=execution.env[key];if(typeof value==='string')env[key]=value;}
      return run({config:['credential.helper=',`credential.https://github.com.helper=${gitCredentialHelperCommand(execution.executable)}`,'http.extraHeader='],env});
    })};
  }
  async prepare(targetId:string,accountId:string,remote:string,folderPath?:string):Promise<GithubPushPlan> {
    for(const [id,p]of this.plans)if(p.view.expiresAt<Date.now()&&p.state!=='executing')this.plans.delete(id);
    if(this.plans.size>=64)throw new PlatformCliError('푸시 준비 요청이 많습니다. 잠시 후 다시 시도하세요.');
    const project=await this.host.deps.resolveProject(targetId,folderPath),account=await this.host.account(accountId,'github');
    if(account.provider!=='github'||account.state!=='ready'||!account.identity)throw new PlatformCliError('연결 상태를 확인한 GitHub 계정을 선택하세요.');
    const snapshot=await this.snapshot(project,remote),repositoryId=await this.repository(account,project,snapshot.repository);
    const view={id:randomUUID(),targetId,projectLabel:project.label,accountId:account.id,accountLabel:account.label,identity:account.identity,remote,...snapshot,expiresAt:Date.now()+300_000};
    this.plans.set(view.id,{view,account,project,repositoryId,folderPath,state:'ready'});return {...view};
  }
  async execute(targetId:string,planId:string,requestId:string,branchOnly=false) {
    platformCliRequestId(requestId);platformCliText(planId,64);
    this.host.store.ensureDirectory();const root=this.host.store.root,file=join(root,'push-receipts.json');
    return withOwnedPortalFileLock(file+'.lock',async()=>{
      const raw=readPrivateFileStrict(file);if(raw===null&&pathEntryExists(file))throw new PlatformCliError('이전 푸시 기록을 확인하지 못했습니다. 다시 전송하지 않았습니다.');
      if(raw&&raw.length>512*1024)throw new PlatformCliError('푸시 기록 한도를 확인하세요.');
      let receipts:PushReceipt[]=raw?JSON.parse(raw):[];if(!Array.isArray(receipts)||receipts.length>512)throw new PlatformCliError('푸시 기록을 확인하세요.');
      if(receipts.some(r=>!r||!['executing','completed','failed'].includes(r.state)||!Number.isFinite(r.at)||typeof r.fingerprint!=='string'))throw new PlatformCliError('푸시 결과 기록의 형식을 확인하세요.');
      receipts=receipts.filter(r=>r.state==='executing'||Date.now()-r.at<7*86_400_000);
      const fingerprint=platformCliHash(JSON.stringify([targetId,planId])),old=receipts.find(r=>r.requestId===requestId||r.planId===planId);
      if(old){if(old.targetId!==targetId||old.fingerprint!==fingerprint)throw new PlatformCliError('푸시 요청 ID가 다른 작업에 사용되었습니다.');return {...old,replayed:true};}
      const p=this.plans.get(planId);
      if(!p||p.state!=='ready'||p.view.targetId!==targetId||p.view.expiresAt<Date.now())throw new PlatformCliError('푸시 준비가 만료되었거나 앱이 다시 시작되었습니다. 기존 결과를 확인한 뒤 새로 준비하세요.');
      if(receipts.length>=512)throw new PlatformCliError('푸시 기록 한도에 도달했습니다. 기존 기록을 확인하세요.');
      const project=await this.host.deps.resolveProject(targetId,p.folderPath);
      if(project.cwd!==p.project.cwd)throw new PlatformCliError('프로젝트 위치가 변경되었습니다.');
      const current=await this.snapshot(project,p.view.remote);
      if(current.repository!==p.view.repository||current.branch!==p.view.branch||current.head!==p.view.head)throw new PlatformCliError('계정·저장소·브랜치·커밋이 변경되었습니다. 푸시 대상을 다시 확인하세요.');
      await this.host.assertCurrent(p.account);
      if(await this.repository(p.account,project,current.repository)!==p.repositoryId)throw new PlatformCliError('원격 저장소의 정체성이 변경되었습니다.');
      const receipt:PushReceipt={requestId,fingerprint,targetId,planId,state:'executing',repository:current.repository,branch:current.branch,commit:current.head,at:Date.now()};
      receipts.push(receipt);writePrivateFileAtomically(root,file,JSON.stringify(receipts));p.state='executing';
      try{
        const code=await this.host.using(p.account,project,[],async execution=>{
          const env={...execution.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_ASKPASS:'',SSH_ASKPASS:'',
            ...(branchOnly?{GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'}:{})};
          // Git uses the selected gh process environment; tokens never enter argv or a remote URL.
          const helper='!'+quote(execution.executable)+' auth git-credential';
          const args=['-c','credential.helper=','-c','credential.https://github.com.helper='+helper,'-c','http.extraHeader=','push','--porcelain',...(branchOnly?['--no-follow-tags','--recurse-submodules=no']:[]),'https://github.com/'+current.repository+'.git',current.head+':refs/heads/'+current.branch];
          await this.host.assertCurrent(p.account);
          return(await this.run({...execution,executable:this.gitExecutable,args,env})).code;
        });
        // A nonzero client exit can follow a server accepting the update. Keep the outcome unknown.
        receipt.state=code===0?'completed':'executing';
        writePrivateFileAtomically(root,file,JSON.stringify(receipts));p.state='done';return {...receipt,replayed:false};
      // The receipt already says «executing»: git push may have started. outcomeUnknown lets a caller say «unknown», not «failed».
      }catch{p.state='done';throw Object.assign(new PlatformCliError('푸시 결과를 확인하지 못했습니다. 같은 요청 ID로 상태를 조회하세요. 자동으로 재전송하지 않았습니다.'),{outcomeUnknown:true});}
    },{label:'Platform CLI push',attempts:2,retryMs:20,deadOwnerRecoveryClass:'manual',canRecoverDeadOwner:()=>false});
  }
}
