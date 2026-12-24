/**
 * What a session's hover card says (#8, 2026-12-06): the Workroom rail, the 대화 세션 tab and its 「시간순」 view. Pure.
 *
 * It reads only what the screen already holds — the session summary, this Mac's activity snapshot, the project list's
 * branch and the window's last «files changed per turn» answer (`lastWorkroomTurnChanges`, asked once per ended turn
 * elsewhere). A hover never asks anything. Another Mac's turn changes are counted on that Mac only, so its card says so
 * instead of guessing; an unknown branch drops its line rather than showing an empty or stale one.
 */
import type {WorkroomActivityView} from './workroomActivityProtocol';
import {WORKROOM_TURN_CHANGE_SKIP_TEXT,workroomTurnChangeLabel,type WorkroomTurnChangeSummary} from './workroomTurnChangesProtocol';

export interface SessionHoverCardInput {
  /** The row's own title (saved title, first request or the session label). */
  title:string;
  project?:string;
  /** A worktree checkout of the project, by its folder name when known. */
  worktree?:{name?:string}|null;
  /** 'local' for this machine; otherwise that device's name. */
  device:{local:true}|{local:false;label:string};
  /** The project's current branch from the project list; null/undefined when unknown. */
  branch?:string|null;
  kind:'live'|'saved';
  /** The row's state word (e.g. 「응답 필요」, 「실행 중」, 「종료」, 「저장된 대화」). */
  stateLabel:string;
  /** Live: when the session started. Saved: when the conversation last changed. ISO text. */
  at:string;
  /** This Mac's activity for the session; absent for another Mac. */
  activity?:WorkroomActivityView|null;
  /** This window's last turn-change answer for the session: null when none was received. Ignored for another Mac. */
  turnChanges?:readonly WorkroomTurnChangeSummary[]|null;
  account?:string;
  /** One extra hint the row's title used to carry (e.g. 「⌥ 클릭: 새 창으로」). */
  hint?:string;
}

export interface SessionHoverCardLine {key:'project'|'device'|'branch'|'turn'|'state'|'account'|'hint';text:string;tip?:string}
export interface SessionHoverCardModel {title:string;lines:SessionHoverCardLine[]}

/** 「이 Mac」 on a Mac, 「이 기기」 elsewhere (the glossary: 「이 Mac」 only for a Mac). Pure. */
export function thisDeviceWord(platform:string):string{
  return /Mac/i.test(platform)?'이 Mac':'이 기기';
}

const pad=(value:number)=>String(value).padStart(2,'0');
/** 「09:54」 today, otherwise 「12월 5일 09:54」 (this window's clock and time zone). Empty for an unreadable date. Pure. */
export function sessionHoverTime(iso:string,now:number=Date.now()):string{
  const date=new Date(iso);
  if(!Number.isFinite(date.getTime()))return '';
  const today=new Date(now),clock=`${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay=date.getFullYear()===today.getFullYear()&&date.getMonth()===today.getMonth()&&date.getDate()===today.getDate();
  return sameDay?clock:`${date.getMonth()+1}월 ${date.getDate()}일 ${clock}`;
}

/** The 「이번 턴」 line. Pure. */
export function sessionHoverTurnLine(input:Pick<SessionHoverCardInput,'device'|'kind'|'activity'|'turnChanges'>):SessionHoverCardLine|null{
  if(input.kind!=='live')return null;
  if(!input.device.local)return {key:'turn',text:'이번 턴 변경은 그 기기에서만 집계합니다'};
  if(input.activity?.state==='working')return {key:'turn',text:'진행 중인 턴'};
  const answer=input.turnChanges;
  if(!answer)return {key:'turn',text:'이번 턴 변경 확인 전'};
  const last=[...answer].sort((a,b)=>a.startedAt-b.startedAt||a.at-b.at).at(-1);
  if(!last)return {key:'turn',text:'이번 턴 변경 기록 없음'};
  if(last.skipped)return {key:'turn',text:'이번 턴: 변경 파일을 세지 않음',tip:WORKROOM_TURN_CHANGE_SKIP_TEXT[last.skipped]};
  if(typeof last.files!=='number')return {key:'turn',text:'이번 턴 변경 확인 전'};
  return {key:'turn',text:`이번 턴: ${workroomTurnChangeLabel({files:last.files,added:last.added??0,deleted:last.deleted??0,exactLines:last.exactLines??false,committed:last.committed??false})}`};
}

/** The card. Pure. */
export function sessionHoverCard(input:SessionHoverCardInput,options:{thisDevice:string;now?:number}):SessionHoverCardModel{
  const lines:SessionHoverCardLine[]=[];
  const worktree=input.worktree?` · 워크트리${input.worktree.name?` ${input.worktree.name}`:''}`:'';
  if(input.project)lines.push({key:'project',text:`${input.project}${worktree}`});
  lines.push({key:'device',text:`기기: ${input.device.local?options.thisDevice:input.device.label}`});
  const branch=input.branch?.trim();
  if(branch)lines.push({key:'branch',text:`브랜치: ${branch}`,tip:'지금 브랜치'});
  const turn=sessionHoverTurnLine(input);
  if(turn)lines.push(turn);
  const time=sessionHoverTime(input.at,options.now);
  // A turn that ended on an error (S06): the CLI's own words as the state line's tip (the label already says why).
  const reason=input.kind==='live'&&input.device.local&&input.activity?.state==='turn-finished'?input.activity.reason?.text?.trim():undefined;
  lines.push({key:'state',text:[input.stateLabel,time?(input.kind==='live'?`${time} 시작`:`마지막 ${time}`):''].filter(Boolean).join(' · '),...(reason?{tip:reason}:{})});
  if(input.account?.trim())lines.push({key:'account',text:`계정: ${input.account.trim()}`});
  if(input.hint)lines.push({key:'hint',text:input.hint});
  return {title:input.title.trim()||'작업 세션',lines};
}
