import {createHash,randomUUID} from 'node:crypto';
import type {RemoteTeamStore} from './remoteTeamHost';
import {REMOTE_TEAM_SOURCE_BUSY,REMOTE_TEAM_SOURCE_UNAVAILABLE,parseRemoteTeamBaseCommit,parseRemoteTeamSourceCheck,type RemoteTeamSourceCheck,parseRemoteTeamMember,parseRemoteTeamRef,parseRemoteTeamTarget,parseRemoteTeamResponse,remoteTeamObject,remoteTeamExact,type RemoteTeamRef,type RemoteTeamRequest,type RemoteTeamResponse,type RemoteTeamStatus} from './remoteTeamProtocol';
import type {TeamRemoteRuntime,TeamRemoteObserved} from './workroomTeam';
type ControlSent={controlId:string;sourceEndpointId:string;targetDeviceId:string|null};
interface Transport {
  controlCall(endpoint:string,request:Record<string,unknown>,timeout:number,options:{transportPurpose:'teams';expectedTargetDeviceId:string;sourceEndpointId?:string;onSent?:(sent:ControlSent)=>void}):Promise<Record<string,unknown>>;
  controlResult(ids:readonly string[],source:string):Promise<{results:{controlId:string;response:Record<string,unknown>|null}[];waiting:string[]}>;
}
type Proxy={id:string;generation:string;device:string;endpoint:string;project:string;createId:string;receiver:string|null};
type Call={id:string;fingerprint:string;control:string|null;source:string|null;response:string|null;verifiedDevice:string|null};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const opid=(v:unknown)=>`remote-${hash(v).slice(0,56)}`;
function sourceRefusalNote(status:RemoteTeamStatus|null):string|undefined {
  if(status?.sourceRefusal==='source-mismatch')return '받는 기기의 허용 프로젝트가 리더와 같은 기준 커밋에 있지 않습니다. 그 기기에서 정확한 커밋을 준비하세요.';
  if(status?.sourceRefusal==='source-dirty')return '받는 기기의 허용 프로젝트에 커밋되지 않은 변경이 있습니다. 변경을 보존한 뒤 깨끗한 프로젝트에서 다시 요청하세요.';
}
/** Sender proxy: local opaque handles bind to receiver-issued references, never a source checkout path. */
export class RemoteTeamClient implements TeamRemoteRuntime {
  #deviceQueues=new Map<string,Promise<unknown>>();
  #legacyStatusUntil=new Map<string,number>();
  constructor(readonly store:RemoteTeamStore,readonly transport:Transport){
    store.db.exec('CREATE TABLE IF NOT EXISTS client_refs(id TEXT PRIMARY KEY,generation TEXT NOT NULL,device TEXT NOT NULL,endpoint TEXT NOT NULL,project TEXT NOT NULL,createId TEXT NOT NULL UNIQUE,receiver TEXT); CREATE TABLE IF NOT EXISTS client_calls(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,control TEXT,source TEXT,response TEXT,verifiedDevice TEXT);');
    store.db.transaction(()=>{
      const columns=store.db.query('PRAGMA table_info(client_calls)').all() as {name:string}[];
      if(!columns.some(column=>column.name==='verifiedDevice'))store.db.exec('ALTER TABLE client_calls ADD COLUMN verifiedDevice TEXT');
    }).immediate();
  }
  #serial<T>(deviceId:string,work:()=>Promise<T>):Promise<T>{
    const previous=this.#deviceQueues.get(deviceId)??Promise.resolve();
    const pending=previous.catch(()=>{}).then(work).finally(()=>{
      if(this.#deviceQueues.get(deviceId)===pending)this.#deviceQueues.delete(deviceId);
    });
    this.#deviceQueues.set(deviceId,pending);
    return pending;
  }
  #wire(p:Proxy):RemoteTeamRef{return{kind:'remote',remoteRef:p.id,generation:p.generation,deviceId:p.device,endpointId:p.endpoint,projectId:p.project};}
  #proxy(r:RemoteTeamRef):Proxy{const p=this.store.db.query('SELECT * FROM client_refs WHERE id=?').get(r.remoteRef) as Proxy|null;if(!p||p.device!==r.deviceId||p.endpoint!==r.endpointId||p.project!==r.projectId||p.generation!==r.generation)throw Error('원격 Teams proxy 결속을 확인하지 못했습니다.');return p;}
  #assertStartCapacity(){
    if((this.store.db.query('SELECT count(*) AS n FROM client_refs').get() as {n:number}).n>=4096||(this.store.db.query('SELECT count(*) AS n FROM client_calls').get() as {n:number}).n>=4096)throw Error('원격 Teams 영수증 한도에 도달했습니다.');
  }
  #body(response:Record<string,unknown>):RemoteTeamResponse{
    if(response.ok!==true)throw Error('상대 Mac의 원격 Teams 응답을 확인하지 못했습니다.');
    const body=remoteTeamObject(response.body);remoteTeamExact(body,['result']);return parseRemoteTeamResponse(body.result);
  }
  async #request(target:Pick<Proxy,'endpoint'|'device'>,request:Record<string,unknown>,timeout:number,source?:string|null,onSent?:(sent:ControlSent,verified:boolean)=>void){
    let verified=false;
    const response=await this.transport.controlCall(target.endpoint,request,timeout,{
      transportPurpose:'teams',expectedTargetDeviceId:target.device,...(source?{sourceEndpointId:source}:{}),onSent:sent=>{
        verified=sent.targetDeviceId===target.device;
        onSent?.(sent,verified);
      },
    });
    if(response.ok===true&&!verified)throw Error('선택한 기기의 원격 Teams 응답을 확인하지 못했습니다.');
    return response;
  }
  async #collect(p:Proxy,call:Call):Promise<RemoteTeamResponse|null>{
    if(call.verifiedDevice!==p.device)return null;
    if(call.response)return JSON.parse(call.response) as RemoteTeamResponse;
    if(!call.control||!call.source)return null;
    try{const read=await this.transport.controlResult([call.control],call.source),answer=read.results.find(row=>row.controlId===call.control)?.response;
      if(answer){const result=this.#body(answer);this.store.db.query('UPDATE client_calls SET response=? WHERE id=? AND response IS NULL').run(JSON.stringify(result),call.id);return result;}
    }catch{}return null;
  }
  async #readReceipt(p:Proxy,call:Call,deadline=Date.now()+10_000):Promise<RemoteTeamResponse|null>{
    const collected=await this.#collect(p,call);
    if(collected)return collected;
    // Ask the verified receiver when the relay has no result or the original row has no device proof.
    const remaining=deadline-Date.now();
    if(remaining<=0)return null;
    try{
      const result=this.#body(await this.#request(p,{kind:'team',version:1,targetDeviceId:p.device,op:'receipt',requestId:call.id},remaining,call.source));
      if(result.outcome==='settled'||result.outcome==='instructed'||result.outcome==='cancelled'){
        this.store.db.query('UPDATE client_calls SET response=?,verifiedDevice=?,control=NULL WHERE id=?').run(JSON.stringify(result),p.device,call.id);
      }
      return result;
    }catch{return null;}
  }
  async #call(p:Proxy,request:RemoteTeamRequest,id:string):Promise<RemoteTeamResponse|null>{
    const fingerprint=hash([p.device,p.endpoint,p.project,request]),existing=this.store.db.query('SELECT * FROM client_calls WHERE id=?').get(id) as Call|null;
    if(existing){if(existing.fingerprint!==fingerprint)throw Error('같은 원격 Teams 요청 ID의 내용이 바뀌었습니다.');return this.#readReceipt(p,existing);}
    if((this.store.db.query('SELECT count(*) AS n FROM client_calls').get() as {n:number}).n>=4096)throw Error('원격 Teams 영수증 한도에 도달했습니다.');
    // Durable before transport admission: any failure, including before onSent, stays unknown and is never resent.
    this.store.db.query('INSERT INTO client_calls(id,fingerprint) VALUES(?,?)').run(id,fingerprint);
    try{
      const response=await this.#request(p,request as unknown as Record<string,unknown>,50_000,null,(sent,verified)=>{
        this.store.db.query('UPDATE client_calls SET control=?,source=?,verifiedDevice=? WHERE id=? AND response IS NULL').run(verified?sent.controlId:null,sent.sourceEndpointId,verified?p.device:null,id);
      });
      const result=this.#body(response);this.store.db.query('UPDATE client_calls SET response=? WHERE id=? AND response IS NULL').run(JSON.stringify(result),id);return result;
    }catch{return null;}
  }
  #bind(p:Proxy,result:RemoteTeamResponse|null):RemoteTeamStatus|null{
    const receiver=result?.outcome==='settled'?result.status.ref:result?.outcome==='unknown'?result.ref:undefined;
    if(receiver){const r=parseRemoteTeamRef(receiver);if(r.deviceId!==p.device||r.endpointId!==p.endpoint||r.projectId!==p.project)throw Error('상대 Mac의 실행 결속이 바뀌었습니다.');
      const binding=JSON.stringify(r);
      if(!p.receiver){
        this.store.db.query('UPDATE client_refs SET receiver=? WHERE id=? AND receiver IS NULL').run(binding,p.id);
        p.receiver=(this.store.db.query('SELECT receiver FROM client_refs WHERE id=?').get(p.id) as {receiver:string}|null)?.receiver??null;
      }
      if(p.receiver!==binding)throw Error('상대 Mac의 실행 세대가 바뀌었습니다.');
    }
    return result?.outcome==='settled'?result.status:null;
  }
  async #catalog(target:Pick<RemoteTeamRef,'deviceId'|'endpointId'>,requireBaseBinding=false){
    const t=parseRemoteTeamTarget({deviceId:target.deviceId,endpointId:target.endpointId,projectId:'discovery'});
    const request={kind:'team',version:1,targetDeviceId:t.deviceId,op:'projects',...(requireBaseBinding?{requireBaseBinding:true}:{})};
    const response=this.#body(await this.#request({device:t.deviceId,endpoint:t.endpointId},request,10_000));
    if(response.outcome!=='projects')throw Error('받는 기기의 허용 프로젝트 목록을 확인하지 못했습니다.');
    return response;
  }
  async checkSource(target:Parameters<TeamRemoteRuntime['projects']>[0],source:RemoteTeamSourceCheck){
    const t=parseRemoteTeamTarget({...target,projectId:source.projectId});
    const request={kind:'team',version:1,targetDeviceId:t.deviceId,op:'check-source',...parseRemoteTeamSourceCheck(source)};
    const reply=await this.#request({device:t.deviceId,endpoint:t.endpointId},request,20_000);
    if(reply.ok!==true){
      if(reply.error===REMOTE_TEAM_SOURCE_BUSY||reply.error===REMOTE_TEAM_SOURCE_UNAVAILABLE)throw Error(reply.error);
      throw Error('원격 Git 비교를 확인하지 못했습니다. 받는 기기의 Teams 버전과 프로젝트 허용 상태를 확인하세요.');
    }
    const result=this.#body(reply);
    if(result.outcome!=='source')throw Error('받는 기기의 Git 비교 결과를 확인하지 못했습니다.');
    return {baseMatches:result.baseMatches,clean:result.clean};
  }
  async projects(target:Parameters<TeamRemoteRuntime['projects']>[0]){
    return (await this.#catalog(target)).projects;
  }
  async #resolve(p:Proxy):Promise<RemoteTeamStatus|null>{
    const deadline=Date.now()+10_000;
    const create=this.store.db.query('SELECT * FROM client_calls WHERE id=?').get(p.createId) as Call|null;
    const recovered=!p.receiver&&create?this.#bind(p,await this.#readReceipt(p,create,deadline)):null;
    const budget=deadline-Date.now();
    if(!p.receiver||budget<=0||recovered?.delivery==='not-sent')return recovered;
    try{
      const status={kind:'team',version:1,targetDeviceId:p.device,op:'status',ref:JSON.parse(p.receiver)};
      const legacy=(this.#legacyStatusUntil.get(p.endpoint)??0)>Date.now();
      if(legacy)return this.#bind(p,this.#body(await this.#request(p,status,budget,create?.source)))??recovered;
      const answer=await this.#request(p,{...status,includeAttention:true},budget,create?.source);
      if(answer.ok===true)return this.#bind(p,this.#body(answer))??recovered;
      const remaining=deadline-Date.now();
      if(remaining<=0)return recovered;
      // Older receivers reject the extra status field. Status queries have no dispatch effect.
      const compatible=this.#bind(p,this.#body(await this.#request(p,status,remaining,create?.source)));
      if(compatible)this.#legacyStatusUntil.set(p.endpoint,Date.now()+60_000);
      return compatible??recovered;
    }catch{return recovered;}
  }
  async start(input:Parameters<TeamRemoteRuntime['start']>[0]){
    const target=parseRemoteTeamTarget(input.target);
    return this.#serial(target.deviceId,async()=>{
      const member=parseRemoteTeamMember(Object.fromEntries(Object.entries(input.member).filter(([k])=>['agent','task','name','model','provider','effort','role'].includes(k))));
      const baseCommit=parseRemoteTeamBaseCommit(input.baseCommit);
      const id=opid(['create',input.requestId,target]);
      let p=this.store.db.query('SELECT * FROM client_refs WHERE createId=?').get(id) as Proxy|null;
      if(!p){
        this.#assertStartCapacity();
        // A read-only check lets older and offline receivers refuse before any launch request is recorded or sent.
        const catalog=await this.#catalog(target,true).catch(()=>null);
        if(!catalog?.baseBinding)throw Error('받는 기기의 Teams가 기준 커밋 확인을 지원하는지 확인하지 못했습니다.');
        if(!catalog.projects.some(project=>project.projectId===target.projectId))throw Error('받는 기기에서 이 프로젝트를 Teams에 먼저 허용하세요.');
        // Another device can reserve a reference while this device answers its read-only preflight.
        this.#assertStartCapacity();
        p={id:randomUUID(),generation:randomUUID(),device:target.deviceId,endpoint:target.endpointId,project:target.projectId,createId:id,receiver:null};
        this.store.db.query('INSERT INTO client_refs VALUES(?,?,?,?,?,?,NULL)').run(p.id,p.generation,p.device,p.endpoint,p.project,p.createId);
      }
      const ref=this.#wire(p);
      input.onReserved?.(ref);
      const result=await this.#call(p,{kind:'team',version:1,targetDeviceId:p.device,op:'create',requestId:id,projectId:target.projectId,title:input.title,goal:input.goal,member,baseCommit},id);
      const status=this.#bind(p,result);
      const note=sourceRefusalNote(status)??(status?.delivery==='verified'
        ?'받는 기기의 허용 프로젝트에서 실행합니다. 작업 폴더와 브랜치는 해당 기기에 보존됩니다.'
        :'받는 기기의 실행 결과를 같은 요청의 영수증에서 확인합니다.');
      return {ref,state:status?.state??'unknown' as const,delivery:status?.delivery??'unknown' as const,note};
    });
  }
  async observe(value:RemoteTeamRef):Promise<TeamRemoteObserved>{
    const ref=parseRemoteTeamRef(value),proxy=this.#proxy(ref);
    // The original receipt and status are read-only remotely. A lost reply can recover even while another launch waits.
    const status=await this.#resolve(proxy);
    const note=sourceRefusalNote(status);
    return {state:status?.state??'unknown',delivery:status?.delivery??'unknown',...(note?{note}:{}),...(status?.report?{report:status.report}:{}),...(status?.awaitingLocalInput?{awaitingLocalInput:true}:{})};
  }
  async send(value:RemoteTeamRef,text:string,requestId:string){
    const ref=parseRemoteTeamRef(value);
    return this.#serial(ref.deviceId,async()=>{
      const p=this.#proxy(ref);
      await this.#resolve(p);
      if(!p.receiver)return {delivery:'unknown' as const};
      const id=opid(['instruct',p.id,requestId]);
      const result=await this.#call(p,{kind:'team',version:1,targetDeviceId:p.device,op:'instruct',requestId:id,ref:JSON.parse(p.receiver),text},id);
      return {delivery:result?.outcome==='instructed'?result.delivery:'unknown' as const};
    });
  }
  async close(value:RemoteTeamRef){
    const ref=parseRemoteTeamRef(value);
    return this.#serial(ref.deviceId,async()=>{
      const p=this.#proxy(ref);
      await this.#resolve(p);
      if(!p.receiver)return {closed:'unknown' as const};
      const id=opid(['cancel',p.id]);
      const result=await this.#call(p,{kind:'team',version:1,targetDeviceId:p.device,op:'cancel',requestId:id,ref:JSON.parse(p.receiver)},id);
      return {closed:result?.outcome==='cancelled'?result.closed:'unknown' as const};
    });
  }
}
