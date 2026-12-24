import {createHash} from 'node:crypto';
import type {PaseoProviderModelsResult} from '@getpaseo/client';
import type {LiveDesktopScope,LiveDesktopSelection} from './liveDesktopComposer';
import type {LivePaseoTurn} from './livePaseoTurn';
import {planPaseoConfiguration,type Configuration} from '../templates/paseo-plugin/agentstoz-composer/shared/automaticConfiguration';
import {LiveExternalInputBlocked} from './liveExternalInput';
import {PASEO_DESKTOP_BUNDLE} from './livePaseoDesktop';
import {classifyWorkroomEffort} from './workroomEffortPolicy';
const normalized=(value:unknown)=>typeof value==='string'?value.normalize('NFC').replace(/\s+/g,' ').trim():'';
const object=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;

/** Only an option returned by the active daemon can be selected. A model switch stays in the
 * same known family. Providers with their own models can still use their advertised effort. */
export function selectPaseoAutomaticConfiguration(text:string,current:Configuration,catalog:PaseoProviderModelsResult){
  const decision=classifyWorkroomEffort(text);
  return decision?planPaseoConfiguration(decision.tier,current,catalog):null;
}

function pickerSnapshot(raw:unknown,serverId:string,agentId:string,process:string){
  const result=object(raw),view=object(result?.observation),scope=object(view?.scope),application=object(scope?.application);
  if(result?.success!==true||typeof result.observationId!=='string'||scope?.kind!=='application'
    ||application?.bundleId!==PASEO_DESKTOP_BUNDLE||view?.paseoServerId!==serverId
    ||view.paseoAgentId!==agentId||view.truncated===true
    ||JSON.stringify([application.bundleId,application.pid,application.processStart])!==process||!Array.isArray(view.elements))return null;
  const rows=view.elements.map(object).filter(row=>row!==null);
  const editors=rows.filter(row=>row.role==='textarea'&&row.name==='Message agent...'&&row.disabled!==true);
  if(rows.filter(row=>row.role==='window').length!==1||rows.some(row=>row.dialog===true||row.secure===true||row.minimized===true)
    ||editors.length!==1||(editors[0]?.value??'')!=='')return null;
  const buttons=rows.flatMap(row=>row.role==='button'&&row.disabled!==true&&typeof row.ref==='string'&&typeof row.name==='string'
    ?[{ref:row.ref,name:normalized(row.name)}]:[]);
  const unique=(match:(name:string)=>boolean)=>{
    const found=buttons.filter(row=>match(row.name));
    return found.length===1?found[0]:undefined;
  };
  return {id:result.observationId,focused:editors[0]?.focused===true,unique};
}

async function deadline<T>(operation:Promise<T>,ms:number):Promise<T|null>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([operation,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),ms);})]);}
  finally{if(timer)clearTimeout(timer);}
}

export async function readPaseoComposerConfiguration(turn:LivePaseoTurn){
  return deadline(turn.readConfiguration(),1_000).catch(()=>null);
}

/** Keep the application's original grant and journal IDs across a selection and its Send. */
export async function applyPaseoAutomaticConfiguration(input:{scope:LiveDesktopScope;turn:LivePaseoTurn;serverId:string;agentId:string;process:string;
  requestId:string;allowed:()=>boolean;wait:(ms:number)=>Promise<void>;}):Promise<{selection:LiveDesktopSelection;expected:Configuration}|null>{
  const {scope,turn,serverId,agentId,process,requestId,allowed,wait}=input;
  if(!allowed())return null;
  const plan=await deadline(turn.planConfiguration(),2_000).catch(()=>null);
  if(!plan||!allowed())return null;
  const {tier,before,previous,model,thinking}=plan;
  const held=():never=>{throw new LiveExternalInputBlocked('Paseo의 같은 대화에서 모델·에포트 선택을 확인하지 못했습니다. 원래 작성창을 확인하세요.');};
  const read=async()=>{
    if(!allowed())return held();
    const snapshot=pickerSnapshot(await scope.observe(),serverId,agentId,process);
    if(!snapshot||!allowed())return held();
    return snapshot;
  };
  const press=async(snapshot:NonNullable<ReturnType<typeof pickerSnapshot>>,match:(name:string)=>boolean,step:string)=>{
    const button=snapshot.unique(match);
    if(!button||!allowed())return held();
    if((turn.verifyBinding&&await turn.verifyBinding()!==true)||!allowed())return held();
    const actionId='live-paseo-'+createHash('sha256').update(JSON.stringify([requestId,serverId,agentId,step])).digest('hex').slice(0,32);
    const receipt=object(object(await scope.press(snapshot.id,button.ref,actionId))?.receipt);
    if(receipt?.requestId!==actionId||!['confirmed','dispatched-unverified'].includes(String(receipt.state)))return held();
  };
  const selected=(label:string)=>`Select model (${normalized(label)})`;
  const address=`${serverId} ${agentId}`;
  const controlName=`AgentsToZ set ${tier} ${address}`;
  let snapshot=await read();
  if(!snapshot.focused||!snapshot.unique(name=>name===selected(before.label))||!snapshot.unique(name=>name===controlName))return null;
  const current=await readPaseoComposerConfiguration(turn);
  if(current?.model!==previous.model||current.effort!==previous.effort||!allowed())return null;
  await press(snapshot,name=>name===controlName,'select-configuration');
  const expires=Date.now()+3_000;
  const selectedEffort=`Select thinking option (${normalized(thinking.label)})`;
  const showsSelection=(view:NonNullable<ReturnType<typeof pickerSnapshot>>)=>
    view.unique(name=>name===selected(model.label))&&view.unique(name=>name===selectedEffort);
  let after:Configuration|null=null;
  for(let attempt=0;attempt<12&&Date.now()<expires&&allowed();attempt++){
    const state=await readPaseoComposerConfiguration(turn);
    if(state&&(state.model===model.id||model.aliases?.includes(state.model))&&state.effort===thinking.id){
      // The daemon can report the new values before the desktop has rendered them.
      snapshot=await read();
      if(showsSelection(snapshot)){after=state;break;}
    }
    await wait(150);
  }
  if(!after||!allowed())return held();
  if(!snapshot.focused){
    await press(snapshot,name=>name===`AgentsToZ composer ${address}`,'focus');
    await wait(100);
    const refreshed=await read();
    if(!refreshed.focused||!showsSelection(refreshed))return held();
  }
  return {selection:{model:model.label,effort:thinking.id,previousModel:before.label,previousEffort:previous.effort},expected:after};
}
