import {Database} from 'bun:sqlite';
import {constants,openSync,closeSync,fstatSync,lstatSync,fchmodSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {withPrivateWindowsSqliteFile} from './windowsPrivateSqlite';
import {createHash,randomUUID} from 'node:crypto';
import {REMOTE_TEAM_SOURCE_BUSY,REMOTE_TEAM_SOURCE_UNAVAILABLE,parseRemoteTeamRequest,parseRemoteTeamManagement,parseRemoteTeamTarget,type RemoteTeamRef,type RemoteTeamResponse,type RemoteTeamRequest,type RemoteTeamStatus} from './remoteTeamProtocol';
import {WorkroomTeamError,type Team,type TeamEffectGuard,type WorkroomTeamService} from './workroomTeam';
import {COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED,COMMUNITY_COMPONENT_NOT_PERMITTED,type CommunityComponentAuthorization} from './communityComponentIdentity';
import type {AgentDialogueControlDevice} from './agentDialogueHost';

export interface RemoteTeamProject {projectId:string;name:string;identity:string;isCurrent?:()=>boolean}
export interface RemoteTeamScope {subject:string;deviceId:string;endpointId:string;grantScope:string;active():boolean}
export interface RemoteTeamFrom {deviceId:string;name:string;endpointId?:string}
export class RemoteTeamError extends Error {constructor(readonly code:string,message:string){super(message);}}
function fail(code:string,message:string):never{throw new RemoteTeamError(code,message);}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
/**
 * `active`: the common Teams consent is current. `missing`: it was answered in so many words — not enrolled, not permitted,
 * or no longer current. `unknown`: the read itself failed, so nothing about the consent (or the stored allowances) is known.
 */
export type RemoteTeamConsent='active'|'missing'|'unknown';
/**
 * Community gates that answered "no" for this Mac (remoteTeamsCommunityGate.ts names them): not enrolled, Teams not
 * approved, an approval that no longer matches, or a connection turned off here. Each is fixed by registering again, so
 * the panel shows the registration step. A gate that could not be read (Control, network, directory) stays `unknown`.
 */
const REFUSING_COMMUNITY_GATES=new Set(['REMOTE_TEAMS_CONSENT_REQUIRED','COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED','COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',
  'COMMUNITY_COMPONENT_NOT_AUTHORIZED','COMMUNITY_COMPONENT_LOCAL_OFF']);
function consentRefused(error:unknown):boolean{
  if(error instanceof RemoteTeamError)return REFUSING_COMMUNITY_GATES.has(error.code);
  return error instanceof Error&&(error.message===COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED||error.message===COMMUNITY_COMPONENT_NOT_PERMITTED);
}
/** Public routing choices require both live community membership and a current issuer-certified Native Teams peer. */
export function remoteTeamDeviceChoices(own:CommunityComponentAuthorization,peers:readonly CommunityComponentAuthorization[],devices:readonly {deviceId:string;endpointId:string}[],now=Date.now()){
  if(!own.permits('teams',now))fail('REMOTE_TEAMS_CONSENT_REQUIRED','현재 Teams 공통 동의를 확인하세요.');
  const directory=new Map<string,CommunityComponentAuthorization>();
  for(const peer of peers){
    if(!peer.permits('teams',now)||peer.body.profileId!==own.body.profileId||peer.body.communityId!==own.body.communityId||peer.body.deviceId===own.body.deviceId)continue;
    if(directory.has(peer.body.agentDeviceId))fail('REMOTE_TEAMS_REF_INVALID','커뮤니티 기기 결속이 중복되어 목록을 만들지 못했습니다.');directory.set(peer.body.agentDeviceId,peer);
  }
  const chosen=new Map<string,string>(),endpoints=new Set<string>();return devices.flatMap(device=>{
    const peer=directory.get(device.deviceId);if(!peer)return[];
    parseRemoteTeamTarget({deviceId:device.deviceId,endpointId:device.endpointId,projectId:'discovery'});
    if(chosen.get(device.deviceId)===device.endpointId)return[];
    if(chosen.has(device.deviceId)||endpoints.has(device.endpointId))fail('REMOTE_TEAMS_REF_INVALID','커뮤니티 기기 끝점 결속이 중복되었습니다.');
    chosen.set(device.deviceId,device.endpointId);endpoints.add(device.endpointId);return[{deviceId:device.deviceId,endpointId:device.endpointId,name:peer.body.name}];
  });
}
/** Give the requester a reason for OPS devices missing from Teams, without giving those devices a routing handle. */
export function remoteTeamDeviceDirectory(own:CommunityComponentAuthorization,peers:readonly CommunityComponentAuthorization[],
  devices:readonly Pick<AgentDialogueControlDevice,'deviceId'|'endpointId'|'displayName'|'kind'|'platform'>[],now=Date.now()){
  const choices=remoteTeamDeviceChoices(own,peers,devices,now);
  const reported=new Set([own.body.agentDeviceId,...choices.map(device=>device.deviceId)]);
  const unavailableDevices=devices.flatMap(device=>{
    if(device.kind!=='ops'||reported.has(device.deviceId))return [];
    reported.add(device.deviceId);
    return [{name:device.displayName,...(device.platform?{platform:device.platform}:{}),reason:'teams-registration-unverified' as const}];
  });
  return {devices:choices,...(unavailableDevices.length?{
    unavailableDevices,
    unavailableGuidance:'받는 기기의 커뮤니티 등록에서 「Teams 작업」 권한을 확인하고 「Teams 원격 작업 허용 프로젝트」에서 해당 프로젝트를 확인하세요.',
  }:{})};
}
type RecordRef={id:string;owner:string;project:string;identity:string;generation:string;request:string;team:string|null;cancelled:number};
type Receipt={fingerprint:string;state:string;response:string|null;ref:string|null;project:string|null;identity:string|null};
const RECEIPT_LIMIT=4096;
/** Receiver-only ledger. It stores private local team mappings, never transport keys or arbitrary commands. */
export class RemoteTeamStore {
  static memory(){return new RemoteTeamStore(new Database(':memory:',{strict:true}));}

  static async open(file:string):Promise<RemoteTeamStore>{
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    const parent=lstatSync(dirname(file));
    if(!parent.isDirectory()||parent.isSymbolicLink())fail('REMOTE_TEAMS_STORE_UNSAFE','원격 Teams 저장 위치를 확인하세요.');
    const unsafe=()=>fail('REMOTE_TEAMS_STORE_UNSAFE','원격 Teams 기록의 소유자·권한을 확인하세요.');
    const fd=openSync(file,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
    try{
      const st=fstatSync(fd,{bigint:true});
      if(!st.isFile()||st.nlink!==1n)return unsafe();
      const open=()=>{
        const named=lstatSync(file,{bigint:true});
        if(!named.isFile()||named.nlink!==1n||named.dev!==st.dev||named.ino!==st.ino)return unsafe();
        return new RemoteTeamStore(new Database(file,{create:false,strict:true}));
      };
      if(process.platform==='win32')return await withPrivateWindowsSqliteFile(file,open,unsafe);
      const uid=process.getuid?.();
      if(uid===undefined||st.uid!==BigInt(uid)||(st.mode&0o077n)!==0n)return unsafe();
      fchmodSync(fd,0o600);
      return open();
    }finally{closeSync(fd);}
  }

  private constructor(readonly db:Database){
    try{
      db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS meta(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL); INSERT OR IGNORE INTO meta VALUES(1,0); CREATE TABLE IF NOT EXISTS grants(project TEXT PRIMARY KEY,identity TEXT NOT NULL,scope TEXT NOT NULL); CREATE TABLE IF NOT EXISTS refs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,project TEXT NOT NULL,identity TEXT NOT NULL,generation TEXT NOT NULL,request TEXT NOT NULL,team TEXT,cancelled INTEGER NOT NULL DEFAULT 0); CREATE TABLE IF NOT EXISTS receipts(owner TEXT NOT NULL,id TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,response TEXT,ref TEXT,project TEXT,identity TEXT,PRIMARY KEY(owner,id));');
    }catch(error){db.close();throw error;}
  }
  close(){this.db.close();}
  revision():number{return (this.db.query('SELECT revision FROM meta WHERE id=1').get() as {revision:number}).revision;}
  /** How many allowances are stored, whatever the current consent: shown so a list that cannot be read is not mistaken for none. */
  storedCount():number{return (this.db.query('SELECT count(*) AS n FROM grants').get() as {n:number}).n;}
  granted(project:RemoteTeamProject,scope:string):boolean{const row=this.db.query('SELECT identity,scope FROM grants WHERE project=?').get(project.projectId) as {identity:string;scope:string}|null;return row?.identity===project.identity&&row.scope===scope;}
  set(expected:number,projects:RemoteTeamProject[],scope:string,active:()=>boolean):void{
    this.db.transaction(()=>{if(this.revision()!==expected)fail('REMOTE_TEAMS_REVISION_CONFLICT','허용 목록이 바뀌었습니다. 다시 확인하고 저장하세요.');if(!active())fail('REMOTE_TEAMS_CONSENT_REQUIRED','현재 Teams 공통 동의를 확인하세요.');this.db.exec('DELETE FROM grants');for(const p of projects)this.db.query('INSERT INTO grants VALUES(?,?,?)').run(p.projectId,p.identity,scope);this.db.query('UPDATE meta SET revision=revision+1 WHERE id=1').run();}) (); 
  }
  ref(id:string):RecordRef|null{return this.db.query('SELECT * FROM refs WHERE id=?').get(id) as RecordRef|null;}
  receipt(owner:string,id:string):Receipt|null{return this.db.query('SELECT fingerprint,state,response,ref,project,identity FROM receipts WHERE owner=? AND id=?').get(owner,id) as Receipt|null;}
  createRefusal(ref:RecordRef):RemoteTeamStatus|null{
    const row=this.db.query('SELECT response FROM receipts WHERE owner=? AND ref=?').get(ref.owner,ref.id) as {response:string|null}|null;
    const result=row?.response?JSON.parse(row.response) as RemoteTeamResponse:null;
    return result?.outcome==='settled'&&result.status.state==='failed'&&result.status.delivery==='not-sent'?result.status:null;
  }
  prepare(owner:string,id:string,fingerprint:string,ref?:RecordRef,project?:RemoteTeamProject):void{
    this.db.transaction(()=>{
      if((this.db.query('SELECT count(*) AS n FROM receipts').get() as {n:number}).n>=RECEIPT_LIMIT)fail('REMOTE_TEAMS_CAPACITY','원격 Teams 영수증 보관 한도에 도달했습니다. 기존 결과를 확인하세요.');
      if(ref)this.db.query('INSERT INTO refs(id,owner,project,identity,generation,request,team,cancelled) VALUES(?,?,?,?,?,?,NULL,0)').run(ref.id,ref.owner,ref.project,ref.identity,ref.generation,ref.request);
      this.db.query("INSERT INTO receipts(owner,id,fingerprint,state,response,ref,project,identity) VALUES(?,?,?,'started',NULL,?,?,?)").run(owner,id,fingerprint,ref?.id??null,project?.projectId??null,project?.identity??null);
    })();
  }
  settle(owner:string,id:string,response:RemoteTeamResponse):void{this.db.query("UPDATE receipts SET state='settled',response=? WHERE owner=? AND id=?").run(JSON.stringify(response),owner,id);}
}

export interface RemoteTeamHostDependencies {
  store:RemoteTeamStore;service():WorkroomTeamService;
  projects():Promise<RemoteTeamProject[]>;
  /** Current Native teams.run + issuer-verified sender directory binding. No caller-supplied boolean grants it. */
  authorize(from?:RemoteTeamFrom):Promise<RemoteTeamScope>;
  effortPolicy?:(from:RemoteTeamFrom,setting:import('./workroomEffortSetting').WorkroomEffortSettingStore)=>ReturnType<import('./aiTerminalService').AiTerminalEffortPolicy>;
  awaitingLocalInput?(sessionId:string,targetId:string):Promise<boolean>;
}
export class RemoteTeamHost {
  #chain:Promise<unknown>=Promise.resolve();
  #closed=false;
  #readingSource=false;
  constructor(readonly deps:RemoteTeamHostDependencies){}
  close(){this.#closed=true;}
  #serial<T>(work:()=>Promise<T>):Promise<T>{const p=this.#chain.catch(()=>{}).then(work);this.#chain=p;return p;}
  async permissions(){
    const projects=await this.deps.projects();let scope:RemoteTeamScope|null=null,consent:RemoteTeamConsent='unknown';
    try{scope=await this.deps.authorize();consent=scope.active()?'active':'missing';}catch(error){consent=consentRefused(error)?'missing':'unknown';}
    const current=consent==='active'?scope:null;
    return{revision:this.deps.store.revision(),projects:projects.map(p=>({projectId:p.projectId,name:p.name,allowed:!!current&&this.deps.store.granted(p,current.grantScope)})),
      configured:consent==='active',consent,storedAllowed:this.deps.store.storedCount()};
  }
  /** Called only by the Main management route, never by dispatch(). */
  async manage(value:unknown){
    const r=parseRemoteTeamManagement(value);if(r.operation==='permissions')return this.permissions();
    const scope=await this.deps.authorize().catch(()=>fail('REMOTE_TEAMS_CONSENT_REQUIRED','Teams 기능의 공통 등록·동의를 먼저 완료하세요.'));
    const first=await this.deps.projects(),selected=r.projectIds.map(id=>first.find(p=>p.projectId===id)??fail('REMOTE_TEAMS_PROJECT_CHANGED','등록 프로젝트가 바뀌었습니다. 목록을 다시 확인하세요.'));
    const current=await this.deps.projects();if(selected.some(p=>!current.some(q=>q.projectId===p.projectId&&q.identity===p.identity)))fail('REMOTE_TEAMS_PROJECT_CHANGED','등록 프로젝트가 바뀌었습니다. 목록을 다시 확인하세요.');
    this.deps.store.set(r.expectedRevision,selected,scope.grantScope,()=>!this.#closed&&scope.active()&&selected.every(p=>p.isCurrent?.()??true));return this.permissions();
  }
  #wire(ref:RecordRef,scope:RemoteTeamScope):RemoteTeamRef{return{kind:'remote',remoteRef:ref.id,deviceId:scope.deviceId,endpointId:scope.endpointId,generation:ref.generation,projectId:ref.project};}
  #record(wire:RemoteTeamRef,scope:RemoteTeamScope):RecordRef{
    const ref=this.deps.store.ref(wire.remoteRef);
    if(!ref||ref.owner!==scope.subject||wire.deviceId!==scope.deviceId||wire.endpointId!==scope.endpointId||ref.project!==wire.projectId||ref.generation!==wire.generation)fail('REMOTE_TEAMS_REF_INVALID','이 기기·프로젝트의 원격 팀 실행 기록이 아닙니다.');
    return ref;
  }
  #team(ref:RecordRef):Team|null{
    const service=this.deps.service(),team=ref.team?service.store.get(ref.team):service.store.byRequest(ref.request);
    if(!team)return null;if(team.projectId!==ref.project||team.members.length!==1||team.members[0]?.remote)fail('REMOTE_TEAMS_REF_INVALID','원격 실행의 실제 프로젝트·팀 결속을 확인하지 못했습니다.');
    if(!ref.team){this.deps.store.db.query('UPDATE refs SET team=? WHERE id=?').run(team.id,ref.id);ref.team=team.id;}return team;
  }
  async #status(ref:RecordRef,scope:RemoteTeamScope,attentionProject?:RemoteTeamProject):Promise<RemoteTeamStatus>{
    const team=this.#team(ref),wire=this.#wire(ref,scope);
    if(!team){
      const refusal=this.deps.store.createRefusal(ref);
      return refusal?{...refusal,ref:wire}:{ref:wire,state:'unknown',delivery:'unknown'};
    }
    const service=this.deps.service();
    service.refreshMembers(team);const member=team.members[0]!;
    const {sessionId,targetId}=member;
    let awaitingLocalInput=false;
    if(attentionProject&&this.deps.awaitingLocalInput&&sessionId&&targetId&&team.state==='active'&&!ref.cancelled
      &&member.execution?.kind==='workroom'&&(member.state==='starting'||member.state==='working')
      &&service.host.session(sessionId,targetId).state==='running'){
      awaitingLocalInput=await this.deps.awaitingLocalInput(sessionId,targetId).catch(()=>false);
      if(!scope.active()||!this.deps.store.granted(attentionProject,scope.grantScope)||!(attentionProject.isCurrent?.()??true))
        fail('REMOTE_TEAMS_CONSENT_REQUIRED','원격 Teams 동의 또는 프로젝트 허용이 변경되었습니다.');
      service.refreshMembers(team);
      awaitingLocalInput=awaitingLocalInput&&team.state==='active'&&member.sessionId===sessionId&&member.targetId===targetId
        &&service.host.session(sessionId,targetId).state==='running';
    }
    const state=member.state==='awaiting-connection'||member.state==='awaiting-manual-join'||member.state==='awaiting-ack'?'unknown':member.state;
    return{ref:wire,state,delivery:member.delivery==='verified'?'verified':member.delivery==='not-sent'?'not-sent':'unknown',...(member.report?{report:{status:member.report.status,summary:member.report.summary.slice(0,4000),provenance:member.report.provenance??'member',at:member.report.at}}:{}),...(awaitingLocalInput&&(state==='starting'||state==='working')?{awaitingLocalInput:true}:{})};
  }
  async #guard(project:RemoteTeamProject,scope:RemoteTeamScope,from:RemoteTeamFrom,ref?:RecordRef):Promise<TeamEffectGuard>{
    const revision=this.deps.store.revision();let current=scope;
    const active=()=>!this.#closed&&current.active()&&this.deps.store.revision()===revision&&this.deps.store.granted(project,current.grantScope)&&(project.isCurrent?.()??true)&&(!ref||!this.deps.store.ref(ref.id)?.cancelled);
    const beforeEffect=async()=>{current=await this.deps.authorize(from);const found=(await this.deps.projects()).find(p=>p.projectId===project.projectId);if(current.subject!==scope.subject||!found||found.identity!==project.identity||!active())fail('REMOTE_TEAMS_CONSENT_REQUIRED','원격 Teams 동의 또는 프로젝트 허용이 변경되었습니다.');};
    await beforeEffect();return{active,beforeEffect,effortPolicy:setting=>this.deps.effortPolicy?this.deps.effortPolicy(from,setting):Promise.resolve({mode:'off',isAuthorized:()=>false,beforeEffect:async()=>false})};
  }
  async dispatch(value:unknown,from:RemoteTeamFrom,controlId:string):Promise<{result:RemoteTeamResponse}>{
    const request=parseRemoteTeamRequest(value);if(!controlId||!from.endpointId)fail('REMOTE_TEAMS_REF_INVALID','인증된 원격 Teams 발신자를 확인하지 못했습니다.');
    if(request.op==='projects'||request.op==='check-source'||request.op==='status'||request.op==='receipt')return {result:await this.#execute(request,from)};
    return this.#serial(async()=>({result:await this.#execute(request,from)}));
  }
  async #execute(r:RemoteTeamRequest,from:RemoteTeamFrom):Promise<RemoteTeamResponse>{
    if(this.#closed)fail('REMOTE_TEAMS_CONSENT_REQUIRED','원격 Teams 수신을 종료했습니다.');
    const scope=await this.deps.authorize(from);if(!scope.active())fail('REMOTE_TEAMS_CONSENT_REQUIRED','현재 Teams 공통 동의를 확인하세요.');
    if(r.targetDeviceId!==scope.deviceId)fail('REMOTE_TEAMS_REF_INVALID','선택한 기기와 실제 수신 기기가 다릅니다.');
    const projects=await this.deps.projects();
    if(this.#closed||!scope.active())fail('REMOTE_TEAMS_CONSENT_REQUIRED','현재 Teams 공통 동의를 확인하세요.');
    const allowed=projects.filter(p=>this.deps.store.granted(p,scope.grantScope));
    if(r.op==='projects')return{outcome:'projects',projects:allowed.map(p=>({projectId:p.projectId,name:p.name})),...(r.requireBaseBinding?{baseBinding:true as const}:{})};
    if(r.op==='check-source'){
      const project=allowed.find(p=>p.projectId===r.projectId);
      if(!project)fail('REMOTE_TEAMS_PROJECT_CHANGED','받는 기기에서 이 프로젝트를 Teams에 먼저 허용하세요.');
      const guard=await this.#guard(project,scope,from);
      if(this.#readingSource)fail('REMOTE_TEAMS_SOURCE_BUSY',REMOTE_TEAM_SOURCE_BUSY);
      this.#readingSource=true;
      try {
        const host=this.deps.service().host;
        const registered=await host.resolveProject(project.projectId);
        await guard.beforeEffect();
        const checkout=await host.primary(registered.canonicalPath,null,{remoteReadOnly:true});
        await guard.beforeEffect();
        return {outcome:'source',baseMatches:checkout.head===r.baseCommit,clean:checkout.trackedChanges.length===0};
      } catch(error) {
        if(error instanceof RemoteTeamError)throw error;
        fail('REMOTE_TEAMS_SOURCE_UNAVAILABLE',REMOTE_TEAM_SOURCE_UNAVAILABLE);
      } finally {this.#readingSource=false;}
    }
    const previous='requestId'in r?this.deps.store.receipt(scope.subject,r.requestId):null;
    if(previous?.project&&!allowed.some(p=>p.projectId===previous.project&&p.identity===previous.identity))fail('REMOTE_TEAMS_PROJECT_CHANGED','이 원격 Teams 영수증의 프로젝트 허용을 확인하세요.');
    if(r.op==='receipt')return previous?.response?JSON.parse(previous.response) as RemoteTeamResponse:previous?{outcome:'unknown',...(previous.ref&&this.deps.store.ref(previous.ref)?{ref:this.#wire(this.deps.store.ref(previous.ref)!,scope)}:{})}:{outcome:'missing'};
    if(previous){if(previous.fingerprint!==hash(r))fail('REMOTE_TEAMS_REQUEST_CONFLICT','같은 요청 ID의 내용이 바뀌었습니다.');return previous.response?JSON.parse(previous.response) as RemoteTeamResponse:{outcome:'unknown',...(previous.ref&&this.deps.store.ref(previous.ref)?{ref:this.#wire(this.deps.store.ref(previous.ref)!,scope)}:{})};}
    let ref=r.op==='create'?null:this.#record(r.ref,scope);
    const project=allowed.find(p=>p.projectId===(r.op==='create'?r.projectId:ref!.project));
    if(!project||ref&&ref.identity!==project.identity)fail('REMOTE_TEAMS_PROJECT_CHANGED','받는 기기에서 이 등록 프로젝트를 먼저 허용하세요.');
    if(r.op==='status')return{outcome:'settled',status:await this.#status(ref!,scope,r.includeAttention?project:undefined)};
    if(r.op==='create'){
      const id=randomUUID(),request=`remote-team-${hash([scope.subject,r.requestId]).slice(0,48)}`;
      ref={id,owner:scope.subject,project:project.projectId,identity:project.identity,generation:randomUUID(),request,team:null,cancelled:0};
    }
    const guard=await this.#guard(project,scope,from,r.op==='create'?undefined:ref!);
    this.deps.store.prepare(scope.subject,r.requestId,hash(r),r.op==='create'?ref!:undefined,project);
    let response:RemoteTeamResponse;
    try{
      if(r.op==='create'){
        const created=await this.deps.service().create({op:'create',portId:project.projectId,requestId:ref!.request,title:r.title,goal:r.goal,members:[{...r.member,surface:'internal'}]},null,{...guard,...(r.baseCommit?{baseCommit:r.baseCommit}:{})});
        ref!.team=created.team.id;this.deps.store.db.query('UPDATE refs SET team=? WHERE id=?').run(ref!.team,ref!.id);
        response={outcome:'settled',status:await this.#status(ref!,scope)};
      }else if(r.op==='instruct'){
        const team=this.#team(ref!);if(!team||team.state!=='active')fail('REMOTE_TEAMS_REF_INVALID','실행 중인 원격 팀을 확인하세요.');
        this.deps.service().refreshMembers(team);const member=team.members[0]!;
        if(!member.sessionId||!member.targetId||member.attached||member.execution?.kind!=='workroom'||this.deps.service().host.session(member.sessionId,member.targetId).state!=='running')fail('REMOTE_TEAMS_REF_INVALID','이 원격 요청이 시작한 워크룸을 확인하지 못했습니다.');
        const delivered=await this.deps.service().host.instruct({sessionId:member.sessionId,prompt:r.text,requestId:`remote-instruct-${hash([scope.subject,r.requestId]).slice(0,48)}`,guard});
        // A remote member is a Workroom: `waiting` (a person's draft) only comes from a conversation, and is not a proof either way.
        response={outcome:'instructed',delivery:delivered==='written'?'verified':delivered==='waiting'?'unknown':delivered};
      }else{
        // A cancellation ends only this receipt's owned PTY. Worktrees, branches and reports remain intact.
        this.deps.store.db.query('UPDATE refs SET cancelled=1 WHERE id=?').run(ref!.id);
        const team=this.#team(ref!),member=team?.members[0];
        if(!member?.sessionId||!member.targetId)response={outcome:'cancelled',closed:team||this.deps.store.createRefusal(ref!)?'not-running':'unknown'};
        else if(member.attached||member.execution?.kind!=='workroom')response={outcome:'cancelled',closed:'unknown'};
        else {await this.deps.service().host.close(member.sessionId);member.state='closed';team!.state='closed';this.deps.service().store.save(team!);response={outcome:'cancelled',closed:'closed'};}
      }
    }catch(error){
      // This guard rejects before the receiver creates a team, worktree or PTY.
      if(r.op==='create'&&ref&&error instanceof WorkroomTeamError&&
        (error.code==='WORKROOM_TEAM_SOURCE_DIRTY'||error.code==='WORKROOM_TEAM_SOURCE_MISMATCH')){
        const sourceRefusal=error.code==='WORKROOM_TEAM_SOURCE_MISMATCH'?'source-mismatch':'source-dirty';
        response={outcome:'settled',status:{ref:this.#wire(ref,scope),state:'failed',delivery:'not-sent',...(r.baseCommit?{sourceRefusal}:{})}};
      }else response={outcome:'unknown',...(ref?{ref:this.#wire(ref,scope)}:{})};
    }
    this.deps.store.settle(scope.subject,r.requestId,response);return response;
  }
}
export function createRemoteTeamDispatcher(host:RemoteTeamHost){return(request:Record<string,unknown>,from:RemoteTeamFrom,controlId:string)=>host.dispatch(request,from,controlId);}
