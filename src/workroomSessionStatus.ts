import {claudeSnapshotUsedTokens,measuredContextPercent} from './contextUsageReading';
import type {AutomaticCompactionOutcome} from './contextCommandEvidence';
import {automaticCompactionOutcomeView} from './contextCommandOutcome';
/** Display evidence only. Never use terminal text to authorize or schedule a save. */
export function codexContextUsedFromFooter(lines:readonly string[]):number|null {
  for(const line of [...lines].reverse()){
    const match=/^\s*(?:context\s+)?(\d{1,3})%\s+(?:context\s+)?left\s*$/i.exec(line);
    if(match){const remaining=Number(match[1]);return remaining<=100?100-remaining:null;}
  }
  return null;
}
export const WORKROOM_MEMORY_READ_KINDS = ['project','use','shared-ops','device-ops','user-profile','ceo-profile','common'] as const;
export type WorkroomMemoryReadKind = typeof WORKROOM_MEMORY_READ_KINDS[number];
export type WorkroomMemoryRead = {kind:WorkroomMemoryReadKind;titles:readonly string[]};
const readTitles=(value:unknown):value is readonly string[]=>Array.isArray(value)&&value.length>=1&&value.length<=8
  &&value.every(title=>typeof title==='string'&&[...title].length>0&&[...title].length<=120);
export interface WorkroomSessionStatus {
  sessionId:string;
  context:{usedPercent:number|null;observedAt:string|null;source:'claude-statusline'|'unavailable'};
  lastSavedAt:string|null;
  initialized:boolean;
  projectMemorySources?:readonly string[];
  memoryReads?:readonly WorkroomMemoryRead[];
  save:{requestId:string|null;state:string;localSaved:boolean;backupSaved:boolean;message:string};
}
export interface WorkroomAutomaticSave {kind:'memory'|'recovery-fragment';savedAt:string;threshold:number|null;expiresAt:string|null}
const id=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,160}$/.test(v);
const date=(v:unknown)=>v===null||typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v));
export function validWorkroomSessionStatus(v:unknown):v is WorkroomSessionStatus {
  if(!v||typeof v!=='object'||Array.isArray(v))return false;
  const s=v as WorkroomSessionStatus,c=s.context,j=s.save;
  return Object.keys(s).every(k=>['sessionId','context','lastSavedAt','initialized','save','projectMemorySources','memoryReads'].includes(k))
    &&(s.projectMemorySources===undefined||readTitles(s.projectMemorySources))
    &&(s.memoryReads===undefined||Array.isArray(s.memoryReads)&&s.memoryReads.length<=WORKROOM_MEMORY_READ_KINDS.length
      &&new Set(s.memoryReads.map(read=>read?.kind)).size===s.memoryReads.length
      &&s.memoryReads.every(read=>read&&Object.keys(read).every(key=>key==='kind'||key==='titles')
        &&WORKROOM_MEMORY_READ_KINDS.includes(read.kind)&&readTitles(read.titles)))&&id(s.sessionId)&&date(s.lastSavedAt)&&typeof s.initialized==='boolean'
    &&!!c&&Object.keys(c).every(k=>['usedPercent','observedAt','source'].includes(k))&&(c.usedPercent===null||typeof c.usedPercent==='number'&&Number.isFinite(c.usedPercent)&&c.usedPercent>=0&&c.usedPercent<=100)&&date(c.observedAt)&&(c.source==='unavailable'?c.usedPercent===null&&c.observedAt===null:c.source==='claude-statusline'&&c.usedPercent!==null&&c.observedAt!==null)
    &&!!j&&Object.keys(j).every(k=>['requestId','state','localSaved','backupSaved','message'].includes(k))&&(j.requestId===null||id(j.requestId))&&typeof j.state==='string'&&j.state.length<=64&&typeof j.localSaved==='boolean'&&typeof j.backupSaved==='boolean'&&typeof j.message==='string'&&j.message.length<=500;
}

/** Exact provider binding only. A neighbouring session in the same project is
 * never evidence that this conversation was saved. These are historical saves,
 * not permission to clear later work or a claim of full transcript coverage. */
export function workroomAutomaticSaves(input:{providerId:string|null;agent:string;projectId:string;
  checkpoints:readonly {sessionId:string;sourceAgent?:string;projectId:string|null;lastCheckpointAt:string|null;lastCheckpointThreshold:number|null}[];
  recoveries:readonly {sessionId:string;agent:string;createdAt:number;expiresAt:number}[]},now=Date.now()):WorkroomAutomaticSave[]{
  if(!input.providerId)return [];
  const results:WorkroomAutomaticSave[]=[];
  const c=input.checkpoints.find(c=>c.sessionId===input.providerId&&(c.sourceAgent??'codex')===input.agent&&c.projectId===input.projectId);
  const at=Date.parse(c?.lastCheckpointAt??'');
  if(c&&Number.isFinite(at)&&at<=now&&[50,70,75,90].includes(c.lastCheckpointThreshold!))results.push({kind:'memory',savedAt:c.lastCheckpointAt!,threshold:c.lastCheckpointThreshold,expiresAt:null});
  const r=input.recoveries.filter(r=>r.agent===input.agent&&r.sessionId===input.providerId&&r.createdAt<=now&&r.expiresAt>now).sort((a,b)=>b.createdAt-a.createdAt)[0];
  if(r)results.push({kind:'recovery-fragment',savedAt:new Date(r.createdAt).toISOString(),threshold:null,expiresAt:new Date(r.expiresAt).toISOString()});
  return results;
}
/** Keep the existing wire schema: older phones strictly reject extra fields.
 * Saving/error/recovery messages retain priority over historical notifications. */
export function withWorkroomAutomaticSaveMessage<T extends WorkroomSessionStatus['save']>(save:T,receipts:readonly WorkroomAutomaticSave[],compaction?:AutomaticCompactionOutcome):T {
  if(!['idle','saved','unchanged','backup-pending'].includes(save.state)||!receipts.length&&!compaction)return save;
  const messages=receipts.map(r=>r.kind==='memory'
    ?`컨텍스트 ${r.threshold}% 기준 자동 세션 기억 로컬 저장 · ${r.savedAt}`
    :`복구 조각 암호화 저장 · ${r.savedAt} · ${r.expiresAt}까지 보관 · 전체 대화·장기기억과 별도`);
  const status=compaction?automaticCompactionOutcomeView(compaction).text:'';
  if(!receipts.length){
    const message=[save.message,status].filter(Boolean).join(' · ');
    return message.length<=500?{...save,message}:save;
  }
  const note=compaction?'':'이후 변경은 별도입니다. 내용을 확인한 뒤 필요하면 직접 압축·초기화하세요.';
  return {...save,message:[save.message.slice(0,150),status,...messages,note].filter(Boolean).join(' · ').slice(0,500)};
}

export function claudeWorkroomContext(session:{id:string;cwd:string;createdAt:string},snapshot:any,now=Date.now()):WorkroomSessionStatus['context'] {
 const p=snapshot?.contextWindow?.used_percentage,at=Date.parse(snapshot?.capturedAt);
 // Claude reports 0 until its first reply after a start, resume or compaction: that is 「확인 불가」, not 0%.
 if(snapshot?.sessionId!==session.id||snapshot?.cwd!==session.cwd||typeof p!=='number'||!Number.isFinite(p)||p<0||p>100||!Number.isFinite(at)||at<Date.parse(session.createdAt)||at>now+5000
  ||measuredContextPercent({usedPercent:p,usedTokens:claudeSnapshotUsedTokens(snapshot?.contextWindow)})===null)return {usedPercent:null,observedAt:null,source:'unavailable'};
 return {usedPercent:p,observedAt:snapshot.capturedAt,source:'claude-statusline'};
}

/**
 * Why 「지금 기억하기」 is off, said in words beside it. A save the host reports as failed is a known failure, not an
 * unconfirmed result. Pure.
 */
export function workroomSaveBlockedHint(input: {needsCheck: boolean; saveState?: string; sendUnknown: boolean; waiting: boolean; error: boolean; busy: boolean; initialized?: boolean; unavailable: boolean}): string {
  if (input.needsCheck) return input.saveState === 'failed'
    ? '이전 기억하기가 실패했습니다. 위 안내를 확인한 뒤 다시 기억할 수 있습니다.'
    : '이전 기억하기 결과를 확인하지 못했습니다. 위 안내를 확인한 뒤 다시 기억할 수 있습니다.';
  if (input.sendUnknown || input.waiting && input.error && !input.busy) return '보낸 기억하기의 결과를 모릅니다. 「상태 확인」으로 결과를 확인하기 전에는 다시 보내지 않습니다.';
  if (input.waiting) return '이전 기억하기 결과를 기다리는 중입니다.';
  if (input.initialized === false) return '이 프로젝트의 장기기억이 아직 준비되지 않았습니다.';
  return input.unavailable ? '기억 상태를 확인한 뒤 기억할 수 있습니다.' : '';
}
/** Where memory settings live when this surface cannot open them: a phone has no 「메인 창」. */
export function workroomMemorySettingsHint(phone: boolean): string {
  return phone ? '기억 설정은 Mac 앱의 「프로젝트·장기기억」에서 바꿀 수 있습니다.' : '기억 설정은 메인 창의 「프로젝트·장기기억」에서 바꿀 수 있습니다.';
}
/**
 * The memory popover is closed (display:none) most of the time, so an error or a save that needs checking would be
 * read by nobody. While it is closed and no exit dialog shows the same text, the footer says it in one line.
 */
export function workroomMemoryAlertShown(input: {popoverOpen: boolean; dialogOpen: boolean; error: boolean; needsCheck: boolean; sendUnknown: boolean}): boolean {
  return !input.popoverOpen && !input.dialogOpen && (input.error || input.needsCheck || input.sendUnknown);
}
