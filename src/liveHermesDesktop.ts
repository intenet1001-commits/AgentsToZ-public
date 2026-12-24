import { Database } from 'bun:sqlite';
import { lstatSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { ContextSession } from './contextSessionMemoryPath';
import { watchLiveReceiptFile, type LiveDesktopTarget, type LiveDesktopTurn } from './liveDesktopComposer';
import { hermesDesktopOrigin, hermesSessionDeepLink } from './hermesProjectSession';
import { withLocalRegularFile } from './localMetadataFile';
import { automaticHermesWorkroomModel, hermesCatalogOffers } from './hermesEffortModel';
import { teamHermesEffortLevels } from './teamEffortCatalog';
import { classifyWorkroomEffort } from './workroomEffortPolicy';

export const HERMES_DESKTOP_BUNDLE='com.nousresearch.hermes';
export type HermesLiveSession=Omit<ContextSession,'sourceAgent'>&{sourceAgent:'hermes'};

const identity=(path:string)=>{
  const stat=lstatSync(path);
  return stat.isFile()&&(process.getuid===undefined||stat.uid===process.getuid())?`${stat.dev}:${stat.ino}`:null;
};

function readHermes<T>(path:string,read:(db:Database)=>T):T|null{
  try{
    const before=identity(path);if(!before)return null;
    const db=new Database(path,{readonly:true,create:false});
    try{const result=db.transaction(()=>read(db))();return identity(path)===before?result:null;}
    finally{db.close();}
  }catch{return null;}
}

function desktopSession(db:Database):string{
  return `${hermesDesktopOrigin(db)} AND coalesce(trim(profile_name),'') IN ('','default') AND coalesce(archived,0)=0 AND coalesce(hidden,0)=0 AND parent_session_id IS NULL`;
}
const sessionIdPattern=/^[A-Za-z0-9_-]{8,128}$/;

export function readHermesLiveSessions(path:string,now=Date.now()):HermesLiveSession[]{
  return readHermes(path,db=>{
    const rows=db.query(`SELECT id,title,cwd,model,coalesce(last_activity_at,started_at) as at FROM sessions
      WHERE ${desktopSession(db)} AND coalesce(last_activity_at,started_at)>=? ORDER BY at DESC LIMIT 64`).all((now-86400_000)/1000) as
      {id:string;title:string|null;cwd:string|null;model:string|null;at:number}[];
    return rows.flatMap(row=>{
      const ageMs=now-row.at*1000;
      if(!sessionIdPattern.test(row.id)||typeof row.cwd!=='string'||!isAbsolute(row.cwd)||!Number.isFinite(ageMs)||ageMs<0)return [];
      return [{sessionId:row.id,sourceAgent:'hermes',cwd:row.cwd,threadTitle:row.title,modelId:row.model,modelName:null,
        windowSize:null,usedPercent:null,remainingPercent:null,usedTokens:null,costUsd:null,ageMs,
        state:ageMs<5*60_000?'active':'idle',clientLabel:'Hermes Desktop',surfaceKind:'desktop-app',surfaceLabel:'Hermes Desktop',surfaceDetail:null}];
    });
  })??[];
}

type HermesConfiguration={model:string;effort:string;provider:string|null};
function readHermesConfiguration(db:Database,sessionId:string,cwd:string):HermesConfiguration|null{
  const row=db.query(`SELECT cwd,model,
    CASE WHEN length(model_config)<=8192 AND json_valid(model_config) THEN
      CASE WHEN coalesce(json_extract(model_config,'$.model'),model)=model THEN
        CASE json_type(model_config,'$.reasoning_config.enabled')
          WHEN 'true' THEN json_extract(model_config,'$.reasoning_config.effort')
          WHEN 'false' THEN 'off'
        END
      END
    END AS effort,
    CASE WHEN length(model_config)<=8192 AND json_valid(model_config) THEN
      CASE WHEN json_extract(model_config,'$.model')=model THEN json_extract(model_config,'$.provider') END
    END AS provider FROM sessions WHERE id=? AND ${desktopSession(db)}`).get(sessionId) as
    {cwd:string|null;model:string|null;effort:unknown;provider:unknown}|null;
  if(!row?.cwd||realpathSync(row.cwd)!==realpathSync(cwd)||!row.model||!/^[A-Za-z0-9_.:/-]{1,160}$/.test(row.model)
    ||typeof row.effort!=='string'||!/^(minimal|low|medium|high|xhigh|max|ultra|none|auto|off)$/.test(row.effort))return null;
  return {model:row.model,effort:row.effort,provider:typeof row.provider==='string'?row.provider:null};
}

/** Read the stored settings for one registered desktop conversation. The profile defaults and raw configuration stay local. */
export function readHermesLiveConfiguration(path:string,sessionId:string,cwd:string):{model:string;effort:string}|null{
  if(!sessionIdPattern.test(sessionId)||!isAbsolute(cwd))return null;
  const config=readHermes(path,db=>readHermesConfiguration(db,sessionId,cwd));
  return config?{model:config.model,effort:config.effort}:null;
}

type HermesMessage={id:number;role:string;content:string|null;finish_reason:string|null};
const checkedMessages='display_kind IS NULL AND active=1';
const unavailable={accepted:false,completed:false,output:'',unavailable:true} as const;
const waiting={accepted:false,completed:false,output:''} as const;

function matchesHermesLiveConversation(db:Database,sessionId:string,cwd:string,title:string):boolean{
  if(!sessionIdPattern.test(sessionId)||!isAbsolute(cwd)||!title)return false;
  const session=db.query(`SELECT cwd,title FROM sessions WHERE id=? AND ${desktopSession(db)}`).get(sessionId) as {cwd:string;title:string}|null;
  if(!session?.cwd||realpathSync(session.cwd)!==realpathSync(cwd)||session.title?.normalize('NFC').trim()!==title)return false;
  const titles=db.query(`SELECT id,title FROM sessions WHERE ${hermesDesktopOrigin(db)} AND title IS NOT NULL LIMIT 513`).all() as {id:string;title:string}[];
  return titles.length<=512&&!titles.some(row=>row.id!==sessionId&&row.title.normalize('NFC').trim()===title);
}

interface HermesDesktopReceiver {pid:number;executable:string;projectUserData?:string}

/** A default window must prove it handled this exact URL using the expected Hermes home. */
export function bindHermesLinkDelivery(path:string,sessionId:string):(()=>boolean)|null{
  if(!sessionIdPattern.test(sessionId))return null;
  const baseline=withLocalRegularFile(path,(fd,info)=>{
    if(process.getuid&&info.uid!==process.getuid())return null;
    const tail=Buffer.alloc(Math.min(info.size,64));
    if(tail.length&&(readSync(fd,tail,0,tail.length,info.size-tail.length)!==tail.length||tail[tail.length-1]!==10))return null;
    return {device:info.dev,inode:info.ino,offset:info.size,tail};
  });
  if(!baseline)return null;
  const prefix=/^\[\d{4}-\d{2}-\d{2}T[\d:.]+Z\] \[hermes\] \[deeplink\] delivered open\//;
  return ()=>withLocalRegularFile(path,(fd,info)=>{
    if(info.dev!==baseline.device||info.ino!==baseline.inode||process.getuid&&info.uid!==process.getuid())return false;
    const length=info.size-baseline.offset;
    if(length<=0||length>64*1024)return false;
    const originalTail=Buffer.alloc(baseline.tail.length);
    if(originalTail.length&&(readSync(fd,originalTail,0,originalTail.length,baseline.offset-originalTail.length)!==originalTail.length
      ||!originalTail.equals(baseline.tail)))return false;
    const bytes=Buffer.alloc(length);
    if(readSync(fd,bytes,0,length,baseline.offset)!==length)return false;
    const rows=bytes.toString('utf8').split('\n');
    rows.pop(); // Require a complete new delivery line.
    return rows.some(line=>prefix.test(line)&&line.replace(prefix,'')===sessionId);
  })??false;
}

/** Route an exact conversation into a running Hermes instance. Control confirms its window before typing. */
export async function revealHermesLiveConversation(
  path:string,target:LiveDesktopTarget,allowed:()=>boolean,
  receiver:()=>HermesDesktopReceiver|null,
  deliver:(process:HermesDesktopReceiver,url:string)=>Promise<number|null>,
  bindDefaultReceipt?:(sessionId:string)=>null|(()=>boolean),
  wait=(ms:number)=>Bun.sleep(ms),
):Promise<boolean>{
  if(!allowed()||!readHermes(path,db=>matchesHermesLiveConversation(db,target.sessionId,target.cwd,target.title)))return false;
  const before=receiver();
  if(!before||!allowed())return false;
  const confirmDefault=before.projectUserData?undefined:bindDefaultReceipt?.(target.sessionId);
  if(!before.projectUserData&&!confirmDefault)return false;
  const exit=await deliver(before,hermesSessionDeepLink(target.sessionId));
  if(exit!==0)return false;
  for(let attempt=0;allowed()&&attempt<20;attempt++){
    if(!confirmDefault||confirmDefault()){
      const after=receiver();
      return after?.pid===before.pid&&after.executable===before.executable&&after.projectUserData===before.projectUserData;
    }
    await wait(75);
  }
  return false;
}

interface HermesLiveOptions {home:string;automatic:()=>boolean;wait?:(ms:number)=>Promise<void>;now?:()=>number;
  /** The Mac's 「모델 자동」 (src/workroomModelAutoSetting.ts), read before and at the submit. Omitted, false or throwing:
   *  the sibling model is never chosen and only the reasoning level of the current model can change. */
  modelAuto?:()=>boolean}

/** A new user message and the following finished reply must be in the same unchanged native conversation. */
export function bindHermesLiveTurn(path:string,sessionId:string,cwd:string,title:string,text:string,options?:HermesLiveOptions):LiveDesktopTurn|null{
  const idleCursor=()=>readHermes(path,db=>{
    if(!matchesHermesLiveConversation(db,sessionId,cwd,title))return null;
    const last=db.query(`SELECT id,role,finish_reason FROM messages WHERE session_id=? AND ${checkedMessages} ORDER BY id DESC LIMIT 1`).get(sessionId) as HermesMessage|null;
    if(last&&(last.role!=='assistant'||last.finish_reason!=='stop'))return null;
    const row=options?db.query('SELECT model FROM sessions WHERE id=?').get(sessionId) as {model:string|null}|null:null;
    return {cursor:last?.id??0,database:identity(path),model:row?.model,configuration:options?readHermesConfiguration(db,sessionId,cwd):null};
  });
  const baseline=idleCursor();
  if(!baseline)return null;
  let armed=false;
  let final:ReturnType<LiveDesktopTurn['read']>|undefined;
  let selected:HermesConfiguration|undefined;
  let nativeEffortSelected=false;
  const unchangedConversation=()=>{
    const current=idleCursor();
    return current?.database===baseline.database&&current?.cursor===baseline.cursor?current:null;
  };
  const matches=(expected:HermesConfiguration|undefined)=>{
    const actual=unchangedConversation()?.configuration;
    return !!expected&&actual?.model===expected.model&&actual.effort===expected.effort&&actual.provider===expected.provider;
  };
  return {
    ...(options?{
      configure:async(_scope,_process,_requestId,allowed,controls)=>{
        const before=baseline.configuration,decision=classifyWorkroomEffort(text);
        if(!decision||!controls||!options.automatic()||!allowed())return null;
        const {tier}=decision;
        const baselineModel=baseline.model;
        if(baselineModel&&controls.inspectEffort&&controls.setEffort){
          const currentNative=()=>allowed()&&options.automatic()&&unchangedConversation()?.model===baselineModel;
          const native=currentNative()?await controls.inspectEffort(baselineModel):null;
          if(native){
            if(!currentNative()||native.model!==baselineModel||native.effort===tier
              ||!teamHermesEffortLevels(native.model,native.provider).includes(tier))return null;
            await controls.setEffort(tier,currentNative,native);
            nativeEffortSelected=true;
            return {model:native.model,effort:tier,previousModel:native.model,previousEffort:native.effort};
          }
        }
        if(!before||!['low','medium','high'].includes(before.effort)||!/^[a-z0-9][a-z0-9._-]{1,100}$/.test(before.model))return null;
        const current=()=>allowed()&&options.automatic()&&matches(before);
        if(!current())return null;
        const witness=before.provider===null?await controls.inspectProvider(before.model):null;
        const provider=before.provider??witness?.provider;
        if((provider!=='anthropic'&&provider!=='openai-codex')||!current())return null;
        const env={HERMES_HOME:options.home},now=options.now??Date.now;
        const modelAuto=()=>{try{return options.modelAuto?.()===true;}catch{return false;}};
        const sibling=modelAuto()?automaticHermesWorkroomModel(before.model,tier,env,now()):null;
        const model=sibling?.provider===provider?sibling.modelId:before.model;
        if(model===before.model&&tier===before.effort||!teamHermesEffortLevels(model,provider).includes(tier)
          ||!hermesCatalogOffers(provider,[before.model,model],env,now()))return null;
        const expected={model,effort:tier,provider};
        // Turned off while this was being decided: no model change goes out.
        const stillAllowed=()=>current()&&(model===before.model||modelAuto());
        if(!stillAllowed())return null;
        await controls.submit(`/model ${model} --provider ${provider} --session --reasoning ${tier}`,stillAllowed,witness??undefined);
        const wait=options.wait??(ms=>Bun.sleep(ms));
        for(let attempt=0;attempt<20&&allowed()&&options.automatic();attempt++){
          if(matches(expected)){
            selected=expected;
            return {model,effort:tier,previousModel:before.model,previousEffort:before.effort};
          }
          await wait(150);
        }
        throw Error('같은 Hermes 대화에서 요청한 모델과 에포트를 확인하지 못했습니다.');
      },
      verifyConfiguration:async()=>options.automatic()&&(nativeEffortSelected
        ? unchangedConversation()?.model===baseline.model : matches(selected)),
    } satisfies Pick<LiveDesktopTurn,'configure'|'verifyConfiguration'>:{}),
    beginSubmission:()=>{
    if(armed||!unchangedConversation()||selected&&(!options?.automatic()||!matches(selected))
      ||nativeEffortSelected&&(!options?.automatic()||unchangedConversation()?.model!==baseline.model))
      throw Error('보내기 전에 Hermes 대화 기록 또는 설정이 변경되었습니다.');
    armed=true;
  },watchReceipt:changed=>watchLiveReceiptFile(path,changed,true),read:()=>{
    if(!armed)return waiting;
    if(final)return final;
    const result=readHermes<ReturnType<LiveDesktopTurn['read']>>(path,db=>{
      if(identity(path)!==baseline.database||!db.query(`SELECT 1 FROM sessions WHERE id=? AND ${desktopSession(db)}`).get(sessionId))return unavailable;
      const messages=db.query(`SELECT id,role,substr(content,1,4001) as content,finish_reason FROM messages
        WHERE session_id=? AND id>? AND ${checkedMessages} ORDER BY id LIMIT 129`).all(sessionId,baseline.cursor) as HermesMessage[];
      if(messages.length>128)return unavailable;
      const user=messages[0];if(!user)return waiting;
      if(user.role!=='user'||user.content!==text)return unavailable;
      for(const row of messages.slice(1)){
        if(row.role==='user')return {accepted:true,completed:false,output:'',unavailable:true as const};
        if(row.role==='assistant'&&row.finish_reason==='stop'&&row.content?.trim())return {accepted:true,completed:true,output:row.content.slice(0,4000)};
      }
      return {accepted:true,completed:false,output:''};
    })??unavailable;
    if(result.completed||result.unavailable)final=result;
    return result;
  }};
}
