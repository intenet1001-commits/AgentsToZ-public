/**
 * 「시간순」 — every session as one list by time (#4, 2026-12-06). Pure: merging, de-duplication, day groups, order and
 * search, from what the 대화 세션 tab already holds (its device snapshots, this Mac's activity, saved titles and request
 * previews) plus this Mac's saved conversations.
 *
 * - Only this Mac's saved conversations exist here: the community refuses history reads by design
 *   (`REMOTE_HISTORY_COMMUNITY_REFUSAL`), so another Mac contributes its running and ended sessions only.
 * - A saved conversation whose session is live on this Mac is that live row (one row; opening it opens the live session).
 * - Order: this Mac's live rows by the activity's last change (else their start); another Mac's by start; saved ones by
 *   their last update. Groups: 오늘 · 어제 · 이번 주 (from Monday) · 이전, on this window's clock.
 * - The branch is the project list's current one — never claimed as the branch the session ran on (the card says 「지금
 *   브랜치」). Unknown stays blank.
 * - Saved conversations that could not be read are `unknown`, never 「없음」.
 */
import type {AiTerminalSummary} from './aiTerminalProtocol';
import type {WorkroomActivityView} from './workroomActivityProtocol';
import {workroomActivityPresentation,type WorkroomActivityPresentation} from './workroomActivityView';
import type {WorkroomConversation} from './workroomConversationProtocol';
import {matchWorkroomRequest,type WorkroomRequestPreview} from './workroomRequestPreview';
import {workroomSessionLabels} from './workroomSessionLabel';
import {workroomFinderMatcher,workroomFinderTokens} from './workroomFinderMatch';
import {sessionDirectoryDeviceKey,sessionDirectoryProjectOf,sessionDirectoryRowKey,type SessionDirectorySnapshot} from './workroomSessionDirectoryModel';

export type SessionHistoryStatus='running'|'attention'|'ended'|'saved';
export const SESSION_HISTORY_STATUS_LABEL:Record<SessionHistoryStatus,string>={running:'실행 중',attention:'확인할 세션',ended:'종료',saved:'저장된 대화'};

interface RowBase {
  key:string;
  /** 'local' or the community endpoint. Saved conversations are always 'local'. */
  deviceKey:string;
  deviceLabel:string;
  local:boolean;
  title:string;
  project:string;
  worktree:{name?:string}|null;
  branch:string|null;
  status:SessionHistoryStatus;
  /** The sort time (ms). */
  at:number;
  requestPreview?:string;
}
export interface SessionHistoryLiveRow extends RowBase {
  kind:'live';
  session:AiTerminalSummary;
  presentation:WorkroomActivityPresentation;
  activity?:WorkroomActivityView;
  /** The saved conversation of this live session, when this Mac keeps one (merged into this row). */
  record?:WorkroomConversation;
}
export interface SessionHistorySavedRow extends RowBase {kind:'saved';record:WorkroomConversation}
export type SessionHistoryRow=SessionHistoryLiveRow|SessionHistorySavedRow;

export interface SessionHistoryInput {
  snapshots:readonly SessionDirectorySnapshot[];
  /** This Mac's saved conversations read so far; null when not read (or not readable). */
  records:readonly WorkroomConversation[]|null;
  activity?:ReadonlyMap<string,WorkroomActivityView>;
  /** This Mac's saved titles by session id. */
  titles?:ReadonlyMap<string,string>;
  /** This Mac's request previews by session id. */
  previews?:ReadonlyMap<string,WorkroomRequestPreview>;
  query?:string;
  /** 'all' or a device key (the 「모든 기기」 filter). */
  filter?:string;
}

const time=(value:string|undefined)=>{const at=Date.parse(value??'');return Number.isFinite(at)?at:0;};
const status=(session:AiTerminalSummary,presentation:WorkroomActivityPresentation):SessionHistoryStatus=>
  session.state==='exited'||presentation.group==='ended'?'ended':presentation.group==='needs-answer'||presentation.group==='finished'||presentation.group==='stopped'?'attention':'running';

/** Every row, newest first. Pure. */
export function sessionHistoryRows(input:SessionHistoryInput):SessionHistoryRow[]{
  const filter=input.filter??'all';
  const matches=workroomFinderMatcher(workroomFinderTokens(input.query??''),'keyboard');
  const rows:SessionHistoryRow[]=[];
  const local=input.snapshots.find(snapshot=>snapshot.device.local);
  const records=input.records??[];
  // A saved conversation belongs to a live row when that exact session (id, project, agent) runs or ended on this Mac.
  const merged=new Set<string>();
  for(const snapshot of input.snapshots){
    const deviceKey=sessionDirectoryDeviceKey(snapshot.device);
    if(filter!=='all'&&filter!==deviceKey)continue;
    const byTarget=new Map(snapshot.projects.map(project=>[project.targetId,project]));
    const labels=workroomSessionLabels(snapshot.sessions,targetId=>byTarget.get(targetId)?.label);
    for(const session of snapshot.sessions){
      const own=snapshot.device.local?input.activity?.get(session.id):undefined;
      const activity=own&&own.targetId===session.targetId&&own.agent===session.agent?own:undefined;
      const presentation=workroomActivityPresentation(session.state,activity);
      const record=snapshot.device.local?records.find(item=>item.sessionId===session.id&&item.targetId===session.targetId&&item.agent===session.agent):undefined;
      if(record)merged.add(record.id);
      const where=sessionDirectoryProjectOf(snapshot.projects,session.targetId);
      const saved=record?.title||(snapshot.device.local?input.titles?.get(session.id):undefined)||'';
      const label=labels.get(session.id)??session.agent;
      const preview=snapshot.device.local?input.previews?.get(session.id):undefined;
      const project=where.project??'프로젝트 연결 확인 필요';
      const found=matchWorkroomRequest([saved,label,project,where.worktree?.name??'',snapshot.device.label,where.branch??'',session.agent].join(' '),preview,matches);
      if(!found)continue;
      const title=saved||preview?.first||label;
      rows.push({kind:'live',key:sessionDirectoryRowKey(snapshot.device,session.id),deviceKey,deviceLabel:snapshot.device.label,local:snapshot.device.local,
        title,project,worktree:where.worktree,branch:where.branch,status:status(session,presentation),
        at:activity?.since??time(session.createdAt),session,presentation,...(activity?{activity}:{}),...(record?{record}:{}),
        ...(found.requestPreview&&found.requestPreview!==title?{requestPreview:found.requestPreview}:{})});
    }
  }
  if(local&&(filter==='all'||filter==='local'))for(const record of records){
    if(merged.has(record.id))continue;
    const where=sessionDirectoryProjectOf(local.projects,record.targetId);
    const project=where.project??'등록 해제된 프로젝트';
    const preview=input.previews?.get(record.sessionId);
    const found=matchWorkroomRequest([record.title,project,where.worktree?.name??'',local.device.label,where.branch??'',record.agent].join(' '),preview,matches,'last');
    if(!found)continue;
    const title=record.title||preview?.first||`${project} · ${record.agent}`;
    rows.push({kind:'saved',key:`saved:${record.id}`,deviceKey:'local',deviceLabel:local.device.label,local:true,title,project,worktree:where.worktree,branch:where.branch,
      status:'saved',at:time(record.updatedAt)||time(record.createdAt),record,...(found.requestPreview&&found.requestPreview!==title?{requestPreview:found.requestPreview}:{})});
  }
  return rows.sort((a,b)=>b.at-a.at||a.key.localeCompare(b.key));
}

export type SessionHistoryGroupId='today'|'yesterday'|'week'|'earlier';
export const SESSION_HISTORY_GROUPS:readonly {id:SessionHistoryGroupId;title:string}[]=[
  {id:'today',title:'오늘'},{id:'yesterday',title:'어제'},{id:'week',title:'이번 주'},{id:'earlier',title:'이전'},
];

/** Which day group a time falls in, on this window's clock; the week starts on Monday. A future time is 오늘. Pure. */
export function sessionHistoryBucket(at:number,now:number):SessionHistoryGroupId{
  if(!Number.isFinite(at)||at<=0)return 'earlier';
  const today=new Date(now);today.setHours(0,0,0,0);
  const startToday=today.getTime();
  const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1);
  const week=new Date(today);week.setDate(week.getDate()-((week.getDay()+6)%7));
  if(at>=startToday)return 'today';
  if(at>=yesterday.getTime())return 'yesterday';
  if(at>=week.getTime())return 'week';
  return 'earlier';
}

export interface SessionHistoryGroup {id:SessionHistoryGroupId;title:string;rows:SessionHistoryRow[]}
/** The rows under 오늘 · 어제 · 이번 주 · 이전, empty groups left out (rows keep their order). Pure. */
export function sessionHistoryGroups(rows:readonly SessionHistoryRow[],now:number):SessionHistoryGroup[]{
  const groups=new Map(SESSION_HISTORY_GROUPS.map(group=>[group.id,{...group,rows:[] as SessionHistoryRow[]}]));
  for(const row of rows)groups.get(sessionHistoryBucket(row.at,now))!.rows.push(row);
  return [...groups.values()].filter(group=>group.rows.length);
}

/** 「방금」, 「N분 전」, 「N시간 전」, 「N일 전」, then the date. Pure. */
export function sessionHistoryRelative(at:number,now:number):string{
  if(!Number.isFinite(at)||at<=0)return '';
  const minutes=Math.floor(Math.max(0,now-at)/60_000);
  if(minutes<1)return '방금';
  if(minutes<60)return `${minutes}분 전`;
  if(minutes<24*60)return `${Math.floor(minutes/60)}시간 전`;
  if(minutes<7*24*60)return `${Math.floor(minutes/(24*60))}일 전`;
  const date=new Date(at);return `${date.getMonth()+1}월 ${date.getDate()}일`;
}

export type SessionHistoryEmpty='loading'|'failed'|'none'|'no-match'|'unknown'|null;
/**
 * What an empty list says, or null when it has rows. 「없음」 only when every source was read: this Mac's sessions and
 * its saved conversations. A saved-conversation read that failed or has not finished is never shown as 「없음」. This
 * Mac's list that failed before its first answer is `failed` (its problem line says so), never 「불러오는 중」. Pure.
 */
export function sessionHistoryEmpty(rows:readonly SessionHistoryRow[],state:{observed:boolean;failed?:boolean;savedLoaded:boolean;query:string}):SessionHistoryEmpty{
  if(rows.length)return null;
  if(!state.observed)return state.failed?'failed':'loading';
  if(!state.savedLoaded)return 'unknown';
  return state.query.trim()?'no-match':'none';
}

type HistorySnapshot={device:{local:boolean;endpointId:string};loading:boolean;error:string;observedAt:number|null};
/**
 * The devices whose list the 「시간순」 view must call out (review B-3): any device whose last read failed — this Mac too,
 * as the 기기별 view does — and another Mac that missed its heartbeats. Pure.
 */
export function sessionHistoryProblems<S extends HistorySnapshot>(snapshots:readonly S[],stale:Readonly<Record<string,string>>):S[]{
  return snapshots.filter(snapshot=>!!snapshot.error||(!snapshot.device.local&&!!stale[snapshot.device.endpointId]));
}
/** Whether a device list is still being read. A list that failed before its first answer is failed, not loading. Pure. */
export function sessionHistoryLoading(snapshots:readonly HistorySnapshot[]):boolean{
  return snapshots.some(snapshot=>snapshot.loading||(!snapshot.observedAt&&!snapshot.error));
}
/**
 * Which scope note the view shows (review B-6): the join hint only when no other device is listed and this Mac is known
 * to be outside the community; otherwise the neutral 「그 기기에서만」 note (inside with no other Mac, or a roster read that
 * failed). Pure.
 */
export function sessionHistoryScopeNote(state:{remote:boolean;inside:boolean|null}):'remote'|'join'{
  return !state.remote&&state.inside===false?'join':'remote';
}
