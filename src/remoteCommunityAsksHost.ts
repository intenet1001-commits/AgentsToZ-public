import {fanoutDeviceView,fanoutPollTargets,fanoutView,hallFanoutScope,type RoomReads} from './agentstozRoomsTimeline';
import {opsSentSettled,type OpsSentFanout} from './opsSentLedgerModel';
import {communityDeviceLabel} from './workroomDeviceLabel';
import {REMOTE_COMMUNITY_ASK_MAX_DEVICES,REMOTE_COMMUNITY_ASK_MAX_SKIPPED,REMOTE_COMMUNITY_ASKS_LIMIT,normalizeRemoteCommunityAsks,
  type RemoteCommunityAsk,type RemoteCommunityAskDevice,type RemoteCommunityAsks} from './remoteCommunityAsks';

/**
 * The Mac's side of the phone's 「모든 OPS에 묻기」 (src/remoteCommunityAsks.ts): its newest fan-outs as the phone's cards, in the
 * Mac window's own words, cut to fit the phone's one answer (8,500 bytes with the envelope).
 */
export const REMOTE_COMMUNITY_ASKS_BUDGET_BYTES=7600;
/**
 * Character caps tried in turn until the newest fan-outs fit. At the last one the oldest fan-out goes first, and a single
 * fan-out still too large keeps only its devices' labels — never a refusal of the whole answer.
 */
const CUTS=[
  {question:600,result:700,evidence:240,note:400,skip:300,skipped:REMOTE_COMMUNITY_ASK_MAX_SKIPPED},
  {question:300,result:300,evidence:120,note:200,skip:160,skipped:REMOTE_COMMUNITY_ASK_MAX_SKIPPED},
  {question:160,result:120,evidence:0,note:120,skip:80,skipped:8},
  {question:160,result:0,evidence:0,note:0,skip:40,skipped:8},
] as const;
type Cut=typeof CUTS[number];
const clip=(value:string|null|undefined,max:number):{text?:string;cut:boolean}=>{
  const v=(value??'').trim();
  if(!v)return {cut:false};
  if(max<=0)return {cut:true};
  const chars=Array.from(v);
  return chars.length<=max?{text:v,cut:false}:{text:chars.slice(0,max-1).join('')+'…',cut:true};
};
const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length;
const name=(displayName:string|undefined)=>clip(communityDeviceLabel(displayName||''),80).text??'';

function card(fanout:OpsSentFanout,now:number,cut:Cut):RemoteCommunityAsk{
  const view=fanoutView(fanout,now),question=clip(fanout.question,cut.question),note=clip(view.note,cut.note);
  const devices=fanout.devices.slice(0,REMOTE_COMMUNITY_ASK_MAX_DEVICES).map((d):RemoteCommunityAskDevice=>{
    const dv=fanoutDeviceView(d),r=d.receipt;
    const result=clip(r?.result,cut.result),evidence=clip(r?.evidence,cut.evidence);
    const said=clip([r?.message,dv.note].filter(Boolean).join(' '),cut.note);
    return {name:name(d.displayName),label:Array.from(dv.label).slice(0,120).join(''),tone:dv.tone,
      ...(result.text?{result:result.text}:{}),...(evidence.text?{evidence:evidence.text}:{}),...(said.text?{note:said.text}:{}),
      ...(result.cut||evidence.cut||said.cut?{cut:true as const}:{})};
  });
  return {fanoutId:fanout.fanoutId,question:question.text??'',at:fanout.createdAt,label:Array.from(view.label).slice(0,120).join(''),tone:view.tone,
    ...(note.text?{note:note.text}:{}),settled:opsSentSettled(fanout),
    // Asking again sends the question it was first asked with; a cut copy would be refused as another question under that ID.
    canResend:view.canResend&&!question.cut,...(question.cut?{questionCut:true as const}:{}),devices,
    skipped:fanout.skipped.slice(0,cut.skipped).map(s=>({name:name(s.displayName),message:clip(s.message,cut.skip).text??''}))};
}

/** The newest fan-outs, newest first, as the phone reads them. */
export function remoteCommunityAsks(fanouts:readonly OpsSentFanout[],now:number):RemoteCommunityAsks{
  const rows=hallFanoutScope(fanouts).slice(0,REMOTE_COMMUNITY_ASKS_LIMIT);
  const last=CUTS[CUTS.length-1]!;
  for(const cut of CUTS){
    let asks=rows.map(f=>card(f,now,cut));
    if(cut===last)while(asks.length>1&&bytes({asks})>REMOTE_COMMUNITY_ASKS_BUDGET_BYTES)asks=asks.slice(0,-1);
    if(bytes({asks})<=REMOTE_COMMUNITY_ASKS_BUDGET_BYTES)return normalizeRemoteCommunityAsks({asks});
  }
  return {asks:[]};
}

/**
 * While a phone looks at 전체방, the fan-outs it was shown are read again behind its answer — the Mac window's own poll
 * (`fanoutPollTargets`: same pacing, only devices still waiting, an `ask-wait` of the same fanoutId with timeout 0, recorded
 * on the ledger). Nothing is sent again here. The phone's next read shows what came back.
 */
export function createPhoneHallFollower(askWait:(target:{fanoutId:string;endpointIds:string[]})=>Promise<unknown>,now:()=>number=Date.now){
  const reads:RoomReads={reading:new Set(),lastRead:new Map()};
  return (fanouts:readonly OpsSentFanout[])=>{
    const at=now();
    if(reads.lastRead.size>64)for(const [id,when] of reads.lastRead)if(when<at-24*60*60_000)reads.lastRead.delete(id);
    for(const target of fanoutPollTargets(fanouts,at,new Set(reads.reading),reads.lastRead)){
      reads.reading.add(target.fanoutId);reads.lastRead.set(target.fanoutId,at);
      void askWait(target).catch(()=>{/* recorded per device on the ledger */}).finally(()=>{reads.reading.delete(target.fanoutId);});
    }
  };
}
