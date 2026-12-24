import {parseTesterImprovement,type TesterImprovementInput,type TesterImprovements} from './testerImprovements';
import {commonMemoryUuid as requestUuid} from './commonMemoryCrypto';
export const TESTER_ENDPOINT = '/api/agent-runtime/tester';
/**
 * `proposals`·`accept` 는 **자동 발견된 제안**을 다루는 두 동작이다(2026-10-06). 이것이 없던 동안
 * `scenarios discover` 가 만든 제안을 읽거나 받아들일 길이 **와이어에 아예 없었고**, 그래서 프로젝트별
 * 계층이 자동으로 자란다는 설계가 제안 단계에서 끊겨 있었다(실측: 12개 프로젝트에 제안이 쌓였는데
 * 시나리오가 된 프로젝트는 이 저장소 하나뿐).
 */
export const TESTER_OPERATIONS = ['sets','status','ensure','plan','apply','start','read','cancel','handoff','proposals','accept','persona-discover','persona-review','persona-accept','persona-reject','persona-create','persona-propose','improvements','improvement-record','sweep-enable','sweep-baseline','fresh-set-start','fresh-set-cancel'] as const;
export type TesterOperation = typeof TESTER_OPERATIONS[number];
export interface TesterTarget { portId: string; workspaceTargetId?: string }
/**
 * 페르소나 검사(러너 1.5.0 `personas run`)를 시작할 때 쓰는 예약 프로필 id. 프로젝트 manifest 에 같은 이름의
 * 진짜 프로필이 있으면 그 프로필이 이긴다(호스트가 start·launch 양쪽에서 같은 규칙으로 판정한다).
 */
export const TESTER_PERSONA_PROFILE = 'personas';
/** 탐색 결과의 분류. 페르소나 PASS/FAIL·검사 기록·통계에 절대 들어가지 않는다. */
export const TESTER_EXPLORATION_CLASS = 'exploratory/observed';
export interface TesterRequest extends TesterTarget {
  operation: TesterOperation;
  revision?: string; requestId?: string; profileId?: string; runId?: string; jobId?:string;
  /** `explore` 는 페르소나 탐색 **초안**(브리프)이다 — 실행·전송·판정이 아니다. `personaId` 가 필요하다. */
  mode?: 'configure' | 'repair' | 'explore' | 'persona-context';
  personaId?: string;
  /** `accept` 가 받아들일 제안 id. `project.` 접두는 붙이지 않는다(러너가 붙인다). */
  scenarioId?: string;
  candidateId?:string;goal?:string;checkIds?:string[];
  templateId?:string;situation?:string;journey?:string[];successCriteria?:string[];
  role?:string;reason?:string;sourcePaths?:string[];
  improvement?:TesterImprovementInput;
}
/** `failure`: the runner's digest of a check that did not pass — the failed test names and their reasons (runner 1.11.0). */
export interface TesterCheck { id:string; state:string; durationSeconds?:number; reason?:string; output?:string; failure?:string; evidence?:string }
export interface TesterReport { runId:string; state:string; profile:string; startedAt:string; finishedAt?:string; sourceUnchanged?:boolean; checks:TesterCheck[]; source?:{commit?:string; fingerprint?:string}; limits?:string[] }
export interface TesterRun { id:string; state:string; profileId:string; createdAt:string; finishedAt?:string; message?:string; report?:TesterReport; origin:'app'|'local-cli' }
/** 러너의 페르소나 요약. `none`(카탈로그 없음)은 통과도 실패도 아니다. */
export interface TesterPersonaVerdict { id:string; verdict:'PASS'|'FAIL'|'BLOCKED'|string; contract:number; screen:number; freshness?:'current'|'definition-changed'|'unknown'; /** 그 판정을 낸 실행(일부만 고른 실행이 있어 페르소나마다 다를 수 있다). */ runId?:string }
export interface TesterPersonaSummary {
  state:'none'|'invalid'|'ready'; catalog?:string|null; problem?:string; count?:number;
  projectRevision?:string;
  personas?:{id:string; goal:string; role?:string; templateId?:string;templateTitle?:string;contract:number; screen:number; explorable:boolean; observations:number}[];
  latest?:{runId:string; state:string; startedAt?:string; verdicts:TesterPersonaVerdict[]}|null;
}
export interface TesterStatus {
  installation:string; installedVersion?:string|null; availableVersion:string; configurationRevision:string;
  projectRevision?:string|null;
  profiles:{id:string; checks:string[]; configured:boolean}[]; defaultProfile:string|null;
  pythonVersion?:string; environmentReady:boolean; problem?:string;
  latest:TesterReport|null; latestRun?:TesterRun|null; active:TesterRun|null; freshness:string; instructionsConnected:boolean;
  memoryLinked:boolean; limitations:string[];
  targets:{id:string; label:string}[];
  /** 옛 앱 번들 러너(1.5.0 이전)는 이 칸을 주지 않는다 — 없음은 「카탈로그 없음」이 아니라 「모름」이다. */
  personas?:TesterPersonaSummary;
  personaEvolutionSupported?:boolean;
  personaLayersSupported?:boolean;
}
export interface TesterCommonPersona {id:string;title:string;perspective:string;situation:string;journey:string[];successCriteria:string[];revision:string;packVersion:string|null}
export interface TesterCommonPersonaPack {version:string;installedVersion:string|null;state:'ready'|'modified'|'absent'|'partial'|'needs-update';templates:TesterCommonPersona[];missing:string[];modified:string[];outdated:string[]}
export interface TesterPersonaCandidate {id:string;goal:string;checkIds:string[];contextRevision:string;evidenceHash:string;state:'candidate';profile?:{role:string;reason:string;situation:string;journey:string[];successCriteria:string[];sourcePaths:string[]};evidence:{check:string|null;changedPaths:string[];failed:boolean;memoryTitles:string[];sourceRevisions?:Record<string,string>}}
/** Configuration metadata only. No commands, credentials, results, Python or AI calls. */
export interface TesterSets {
  revision:string;runnerVersion:string|null;instructionVersion:number;
  general:{state:'none'|'configured'|'invalid';problem?:string;count:number;unconfigured:number;commonVersion:string|null;commonCount:number;commonModified:number;commonItems:{id:string;title:string}[];projectScenarioCount:number;profiles:{id:string;checks:string[]}[];checks:{id:string;covers:string[];configured:boolean}[]};
  personas:{state:'none'|'configured'|'invalid';problem?:string;count:number;commonVersion:string|null;commonModified:number;templates:{id:string;title:string}[];items:{id:string;role:string;goal:string;templateId?:string;reason:string;situation:string;journey:string[];successCriteria:string[];checks:string[];embeddedTests:number}[];truncated:boolean;candidates:number;needsChecks:number;candidateRoles:string[]};
  agents:{id:'codex'|'claude'|'hermes'|'agy';label:string;instructionsProvided:boolean}[];
  /** 세 번째 공통 세트(전수 클릭). 옛 호스트는 이 칸을 주지 않는다 — 없음은 「구성 전」이 아니라 「모름」이다. */
  clickSweep?:TesterClickSweepSet;
  /** Older apps omit this property. A supported app distinguishes a missing opt-in from an invalid configuration. */
  freshSetValidation?:TesterFreshSetValidation;
}
export interface TesterFreshSetSummary {
  schemaVersion:1;
  campaignId:string;
  configurationSha256:string;
  state:'running'|'passed'|'failed'|'blocked'|'interrupted'|'recovery-required';
  reason:string|null;
  candidateSha256:string;
  baselineSha256:string;
  streak:number;
  requiredPasses:number;
  attempts:number;
  passed:number;
  failed:number;
  blocked:number;
  interrupted:number;
  reservedCostMicros:number;
  maxCostMicros:number;
  maxAttempts:number;
  finishedAt:string|null;
}
export interface TesterFreshSetJob {id:string;state:'running'|'canceling'|'passed'|'failed'|'blocked'|'interrupted'|'unavailable';message:string;at:string}
export interface TesterFreshSetValidation {
  state:'none'|'configured'|'invalid';
  problem?:string;
  campaignId?:string;
  requiredPasses?:number;
  revision?:string;
  last?:TesterFreshSetSummary|null;
  job?:TesterFreshSetJob;
}
export interface TesterClickSweepSet {
  state:'none'|'configured'|'invalid';problem?:string;engine:'present'|'absent';scopeVersion?:2;
  surfaces:{id:string;label:string;kind:'command'|'url';target?:'web'|'desktop'|'legacy';environment?:'browser'|'native'|'fixture'|'unknown';platform?:string;baselinePresent:boolean;last:{at:string;passed:boolean;elements:number;clicked:number;failures:number;updated:boolean;state?:'passed'|'failed'|'unavailable'|'unconfigured'|'unverified';completed?:boolean;legacy?:boolean}|null}[];
  /**
   * 구성 전일 때만: 웹 자동 설정이 쓸 loopback 주소(등록된 포트에서 만든다). `null`은 웹 주소가 없다는 뜻이다.
   * 데스크톱 프로젝트 하네스는 포트 없이 별도로 구성할 수 있다. 칸이 없으면 옛 호스트다 — 그때는 버튼을 그리지 않는다.
   */
  enableUrl?:string|null;
  /** Project-owned actual-desktop preparation; manual observations are never an automatic native verdict. */
  operative?:{state:'blocked'|'observed'|'unknown'|'invalid';surfaceId?:string;bundleId?:string;appCommit?:string;device?:string;mode?:'isolated'|'operational';inventory?:number;clicked?:number;effects?:number;verdict:null};
  /** 이 앱이 시작한 기준선 만들기(`sweep run --update`)의 마지막 상태. 앱이 다시 시작되면 사라진다(결과는 summary.json에 남는다). */
  job?:TesterClickSweepJob;
}
export interface TesterClickSweepJob {state:'running'|'passed'|'failed'|'unavailable';message:string;at:string}
export interface TesterPersonaEvolution {supported:true;commonPersonas?:TesterCommonPersonaPack;projectRevision?:string;context:{revision:string;changedPaths:string[];changesTruncated?:boolean;memoryTitles:string[];failedChecks:string[];checks:{id:string;covers:string[];paths:string[];kind:'contract'|'screen'}[]};candidates:TesterPersonaCandidate[];existing:{id:string;goal:string;extends?:string;role?:string}[];automaticAI:false;candidateLimit:number;discoveredLimit?:number;personaLimit:number;additionalCandidates?:number;droppedCandidates?:number}
/** 자동 발견된 제안 하나. 받아들이기 전에는 어떤 프로필에서도 돌지 않는다. */
export interface TesterProposal { id:string; title:string; intent?:string; origin?:string; safety?:string; tags?:string[]; argv?:string[] }
export interface TesterGaps { uncoveredChanges?:string[]; untestedTestIdCount?:number; unreferencedTestFiles?:number; testFiles?:number }
/** 탐색 브리프의 꼬리표. 언제나 초안이고 판정이 없다. */
export interface TesterExploration { personaId:string; class:typeof TESTER_EXPLORATION_CLASS; draftOnly:true; verdict:null }
export interface TesterResult {improvements?:TesterImprovements;sets?:TesterSets;personaEvolution?:TesterPersonaEvolution;personaAccepted?:{accepted:boolean;personaId?:string;candidateId?:string;mode:string;verdict:null;replayed?:boolean;catalogCurrent?:boolean}; exploration?:TesterExploration; status?:TesterStatus; ensure?:{outcome:'ready'|'installed'|'updated'|'skipped';installation:string;reason?:string;files?:string[];proposals?:string[]}; plan?:{revision:string; files:string[]; recovering:boolean}; applied?:boolean; run?:TesterRun; handoff?:string; files?:string[];
  proposals?:TesterProposal[]; gaps?:TesterGaps; accepted?:{id:string; path?:string} }
export class TesterError extends Error {
  constructor(readonly code:string, message:string, readonly status=409) { super(message); }
}
const fields:Record<TesterOperation,string[]> = {sets:[],status:[],ensure:[],plan:[],apply:['revision'],start:['revision','requestId','profileId'],read:['runId'],cancel:['runId'],handoff:['mode','runId','personaId'],proposals:[],accept:['scenarioId'],'persona-discover':[],'persona-review':[],'persona-accept':['candidateId','revision','goal','checkIds'],'persona-reject':['candidateId','revision'],'persona-create':['templateId','revision','goal','checkIds','situation','journey','successCriteria'],'persona-propose':['revision','role','reason','goal','situation','journey','successCriteria','sourcePaths','checkIds'],improvements:[],'improvement-record':['improvement'],'sweep-enable':[],'sweep-baseline':[],'fresh-set-start':['revision'],'fresh-set-cancel':['jobId']};
export function parseTesterRequest(input:unknown):TesterRequest {
  const r=input as TesterRequest;
  const bad=()=>{throw new TesterError('TESTER_REQUEST_INVALID','테스터 요청을 확인하세요.',400);};
  if(!r||typeof r!=='object'||Array.isArray(r)||!TESTER_OPERATIONS.includes(r.operation)) return bad();
  if(Object.keys(r).some(k=>!['operation','portId','workspaceTargetId',...fields[r.operation]].includes(k)))return bad();
  if(typeof r.portId!=='string'||!r.portId.trim()||r.portId.length>200||/[\x00-\x1f]/.test(r.portId))return bad();
  if(r.workspaceTargetId!==undefined&&(typeof r.workspaceTargetId!=='string'||!/^[-\w]{8,128}$/.test(r.workspaceTargetId)))return bad();
  if(['apply','start','fresh-set-start'].includes(r.operation)&&(typeof r.revision!=='string'||!/^[a-f0-9]{64}$/.test(r.revision)))return bad();
  if(isFreshSetOperation(r.operation)&&r.workspaceTargetId!==undefined&&r.workspaceTargetId!==r.portId)return bad();
  if(r.operation==='fresh-set-cancel'&&(typeof r.jobId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(r.jobId)))return bad();
  if(r.operation==='start'&&(typeof r.profileId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.profileId)||typeof r.requestId!=='string'||!/^test_\d{13}_[a-f0-9-]{36}$/.test(r.requestId)))return bad();
  if(['read','cancel'].includes(r.operation)&&r.runId===undefined)return bad();
  if(r.runId!==undefined&&(typeof r.runId!=='string'||!/^\d{8}T\d{6}Z-[a-f0-9]{8}$/.test(r.runId)))return bad();
  if(r.operation==='handoff'&&!['configure','repair','explore','persona-context'].includes(r.mode!))return bad();
  if(r.operation==='improvement-record'){try{parseTesterImprovement(r.improvement);}catch{return bad();}}
  // 탐색 초안은 페르소나 하나를 가리키고, 다른 실행 기록을 섞지 않는다.
  if(r.mode==='explore'&&(typeof r.personaId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.personaId)||r.runId!==undefined))return bad();
  if(r.personaId!==undefined&&r.mode!=='explore')return bad();
  // 제안 id 는 러너가 만든 이름이다(`discover` 의 파일 이름) — 경로가 될 수 있는 글자는 받지 않는다.
  if(r.operation==='accept'&&(typeof r.scenarioId!=='string'||!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(r.scenarioId)))return bad();
  if(['persona-accept','persona-reject'].includes(r.operation)){
    if(typeof r.candidateId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.candidateId)||typeof r.revision!=='string'||!/^[a-f0-9]{64}$/.test(r.revision))return bad();
  }
  if(['persona-accept','persona-create'].includes(r.operation)&&(typeof r.goal!=='string'||!r.goal.trim()||r.goal.length>500||r.goal.includes('\0')||!Array.isArray(r.checkIds)||r.checkIds.length<1||r.checkIds.length>32||new Set(r.checkIds).size!==r.checkIds.length||r.checkIds.some(id=>typeof id!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id))))return bad();
  if(r.operation==='persona-propose'){
    const text=(v:unknown,max:number)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!v.includes('\0');
    const list=(v:unknown,min:number,max:number,size:number)=>Array.isArray(v)&&v.length>=min&&v.length<=max&&v.every(s=>text(s,size));
    if(typeof r.revision!=='string'||!/^[a-f0-9]{64}$/.test(r.revision)||!text(r.role,120)||!text(r.reason,500)||!text(r.goal,500)||!text(r.situation,500)||!list(r.journey,1,16,300)||!list(r.successCriteria,1,16,300)||!list(r.sourcePaths,1,12,1000)||!list(r.checkIds,0,32,64)||new Set(r.checkIds).size!==r.checkIds!.length||r.checkIds!.some(id=>!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)))return bad();
    if(new Set(r.sourcePaths).size!==r.sourcePaths!.length||r.sourcePaths!.some(p=>/^[A-Za-z]:/.test(p)||p.startsWith('/')||p.includes('\\')||p.split('/').some(part=>!part||part==='.'||part==='..')))return bad();
  }
  if(r.operation==='persona-create'){
    const text=(v:unknown,max:number)=>typeof v==='string'&&!!v.trim()&&v.length<=max&&!v.includes('\0');
    const list=(v:unknown)=>Array.isArray(v)&&v.length>=1&&v.length<=16&&v.every(s=>text(s,300));
    if(typeof r.templateId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(r.templateId)||typeof r.revision!=='string'||!/^[a-f0-9]{64}$/.test(r.revision)||!text(r.situation,500)||!list(r.journey)||!list(r.successCriteria))return bad();
  }
  return {...r};
}
export function testerRequestId():string {return `test_${Date.now()}_${requestUuid()}`;}
export const isFreshSetOperation=(operation:TesterOperation)=>operation==='fresh-set-start'||operation==='fresh-set-cancel';
export const testerActive=(s:string)=>['queued','starting','running','canceling'].includes(s);
