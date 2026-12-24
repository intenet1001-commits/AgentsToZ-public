import {createHash} from 'node:crypto';
import type {TesterFreshSetSummary,TesterFreshSetValidation} from './testerAgentContract';

const CONFIG='.agentstoz/fresh-set.json';
const SUMMARY='.agentstoz/maintainer/fresh-set/summary.json';
const slug=/^[a-z0-9][a-z0-9-]{0,63}$/;
const sha256=/^[0-9a-f]{64}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const summaryReasons=new Set([
  'baseline-pin-changed','broker-receipt-required','broker-timeout','broker-unavailable','budget-exhausted',
  'candidate-pin-changed','catalog-pin-changed','configuration-changed','critical-errors','evaluator-pin-changed',
  'input-pin-unavailable','insufficient-fresh-sets','interrupted','invalid-broker-receipt','no-input-false-activations',
  'quality-threshold','regression-blocked','regression-failed',
]);
const pattern=(value:unknown,test:RegExp):value is string=>typeof value==='string'&&test.test(value);
const integer=(value:unknown,min:number,max:number):value is number=>
  typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
const finite=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max;
const boundedText=(value:unknown,max:number):value is string=>
  typeof value==='string'&&!!value.trim()&&Buffer.byteLength(value)<=max&&!/[\x00-\x1f\x7f]/.test(value);
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>
  !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length
  &&keys.every(key=>Object.hasOwn(value,key));
const preflightMessages:Readonly<Record<string,string>>={
  'fresh-set-unconfigured':'이 프로젝트에 새 세트 검증 설정이 없습니다.',
  'configuration-changed':'새 세트 검증 설정이 변경됐습니다. 설정을 다시 확인하세요.',
  'invalid-fresh-set-config':'새 세트 검증 설정 형식을 확인하세요.',
  'invalid-fresh-set-catalog':'평가 세트 목록을 읽지 못했습니다. 목록 파일과 해시를 확인하세요.',
  'candidate-pin-changed':'후보 파일이 지정한 버전과 다릅니다. 후보와 해시를 확인하세요.',
  'baseline-pin-changed':'기준선 파일이 지정한 버전과 다릅니다. 기준선과 해시를 확인하세요.',
  'evaluator-pin-changed':'평가 도구를 실행할 수 없거나 지정한 버전과 다릅니다. 도구와 해시를 확인하세요.',
  'catalog-pin-changed':'평가 세트 목록이 지정한 버전과 다릅니다. 목록 파일과 해시를 확인하세요.',
  'input-pin-unavailable':'후보·기준선 파일, 평가 도구 또는 평가 세트 목록을 읽지 못했습니다. 파일 위치와 접근 권한을 확인하세요.',
  'ledger-not-private':'새 세트 검증 기록의 파일 보호 상태를 확인하세요.',
  'incompatible-ledger':'이 앱에서 새 세트 검증 기록을 읽을 수 없습니다. 앱 버전을 확인하세요.',
  'campaign-policy-changed':'기존 검증을 시작할 때와 정책이 다릅니다. 설정을 확인하세요.',
  'campaign-already-passed':'이 검증은 이미 통과했습니다. 기존 결과를 확인하세요.',
  'catalog-not-append-only':'기존 평가 세트 목록을 바꿀 수 없습니다. 미사용 세트를 추가해 다시 확인하세요.',
  'candidate-retip-unavailable':'이전 후보의 평가 결과를 확인한 뒤 새 후보를 검증할 수 있습니다.',
  'candidate-already-tested':'이 후보는 현재 검증에서 이미 평가했습니다.',
  'broker-platform-unavailable':'새 세트 검증은 macOS와 Linux에서 실행할 수 있습니다.',
  'regression-profile-unavailable':'설정한 고정 회귀 검사 프로필을 확인하세요.',
  'another-campaign-receipt-required':'같은 프로젝트의 이전 평가가 끝났는지 먼저 확인하세요.',
};

/** Only a known public preflight code may become a user-facing message. */
export function freshSetPreflightMessage(output:string):string|undefined{
  try{
    const result:unknown=JSON.parse(output);
    if(exact(result,['state','reason'])&&result.state==='blocked'&&typeof result.reason==='string'
      &&Object.hasOwn(preflightMessages,result.reason))return preflightMessages[result.reason];
  }catch{/* Malformed output contains no usable receipt. */}
}

const relativeArtifact=(value:unknown)=>boundedText(value,4096)&&!/[\\:]/.test(value)
  &&value.split('/').every(part=>part!==''&&part!=='.'&&part!=='..');
const absolutePath=(value:unknown)=>boundedText(value,4096)&&(value.startsWith('/')||/^[A-Za-z]:[\\/]/.test(value));

interface FreshSetConfigMetadata {
  campaignId:string;
  requiredPasses:number;
  regressionProfile:string;
  maxAttempts:number;
  maxCostMicros:number;
  candidateSha256:string;
  baselineSha256:string;
}

function snapshotDigest(value:unknown):string|null{
  if(!exact(value,['artifact','sha256','promptSha256','model','toolsSha256','settingsSha256'])
    ||!relativeArtifact(value.artifact)||!boundedText(value.model,120)
    ||![value.sha256,value.promptSha256,value.toolsSha256,value.settingsSha256].every(hash=>pattern(hash,sha256)))return null;
  // Match the Python runner's canonical JSON of the subject pins, without the local path.
  const {model,promptSha256,settingsSha256,sha256:artifactDigest,toolsSha256}=value;
  return digest(JSON.stringify({model,promptSha256,settingsSha256,sha256:artifactDigest,toolsSha256}));
}

function parseConfig(value:unknown):FreshSetConfigMetadata|null {
  if(!exact(value,['schemaVersion','campaignId','regressionProfile','requiredPasses','budget','candidate','baseline','evaluator','catalog','metrics'])
    ||value.schemaVersion!==1||!pattern(value.campaignId,slug)||!pattern(value.regressionProfile,slug)
    ||!integer(value.requiredPasses,1,20))return null;
  const candidateSha256=snapshotDigest(value.candidate),baselineSha256=snapshotDigest(value.baseline);
  if(!candidateSha256||!baselineSha256)return null;
  const {budget,evaluator,catalog,metrics}=value;
  if(!exact(budget,['maxAttempts','maxSeconds','maxCostMicros','attemptSeconds','attemptCostMicros'])
    ||!integer(budget.maxAttempts,value.requiredPasses+1,64)||!integer(budget.maxSeconds,1,7200)
    ||!integer(budget.maxCostMicros,0,1_000_000_000)||!integer(budget.attemptSeconds,1,Math.min(1800,budget.maxSeconds))
    ||!integer(budget.attemptCostMicros,0,budget.maxCostMicros))return null;
  if(!exact(evaluator,['executable','sha256'])||!absolutePath(evaluator.executable)||!pattern(evaluator.sha256,sha256)
    ||!exact(catalog,['path','sha256'])||!absolutePath(catalog.path)||!pattern(catalog.sha256,sha256))return null;
  if(!Array.isArray(metrics)||metrics.length<1||metrics.length>24
    ||!metrics.every(metric=>exact(metric,['id','goal','threshold','maxRegression'])&&pattern(metric.id,slug)
      &&(metric.goal==='min'||metric.goal==='max')&&finite(metric.threshold,-1e12,1e12)&&finite(metric.maxRegression,0,1e12))
    ||new Set(metrics.map(metric=>metric.id)).size!==metrics.length)return null;
  return {campaignId:value.campaignId,requiredPasses:value.requiredPasses,regressionProfile:value.regressionProfile,
    maxAttempts:budget.maxAttempts,maxCostMicros:budget.maxCostMicros,candidateSha256,baselineSha256};
}

function parseSummary(value:unknown,config:FreshSetConfigMetadata,revision:string):TesterFreshSetSummary|null {
  if(!exact(value,['schemaVersion','campaignId','configurationSha256','state','reason','candidateSha256','baselineSha256','streak',
    'requiredPasses','attempts','passed','failed','blocked','interrupted','reservedCostMicros','maxCostMicros','maxAttempts','finishedAt'])
    ||value.schemaVersion!==1||value.campaignId!==config.campaignId||value.configurationSha256!==revision
    ||value.requiredPasses!==config.requiredPasses||value.maxAttempts!==config.maxAttempts||value.maxCostMicros!==config.maxCostMicros
    ||value.candidateSha256!==config.candidateSha256||value.baselineSha256!==config.baselineSha256
    ||typeof value.state!=='string'||!['running','passed','failed','blocked','interrupted','recovery-required'].includes(value.state)
    ||!(value.reason===null||typeof value.reason==='string'&&summaryReasons.has(value.reason))
    ||!(value.finishedAt===null||typeof value.finishedAt==='string'&&value.finishedAt.length<=35&&Number.isFinite(Date.parse(value.finishedAt)))
    ||!integer(value.attempts,0,config.maxAttempts)||!integer(value.streak,0,config.requiredPasses)
    ||!integer(value.passed,0,value.attempts)||!integer(value.failed,0,value.attempts)
    ||!integer(value.blocked,0,value.attempts)||!integer(value.interrupted,0,value.attempts)
    ||value.passed+value.failed+value.blocked+value.interrupted!==value.attempts||value.streak>value.passed
    ||!integer(value.reservedCostMicros,0,config.maxCostMicros)
    ||(value.state==='running')!==(value.finishedAt===null)
    ||value.state==='passed'&&(value.reason!==null||value.streak!==config.requiredPasses||value.passed<config.requiredPasses+1))return null;
  return value as unknown as TesterFreshSetSummary;
}

/** Read only opt-in configuration and the aggregate. Referenced files are private evaluator inputs, not metadata. */
export async function readFreshSetValidation(
  read:(relative:string,max:number)=>Promise<string|null>,
  hasRegressionProfile:(id:string)=>boolean,
):Promise<TesterFreshSetValidation> {
  let config:FreshSetConfigMetadata|null,revision:string;
  try{
    const raw=await read(CONFIG,64_000);
    if(raw===null)return {state:'none'};
    config=parseConfig(JSON.parse(raw));
    if(!config||!hasRegressionProfile(config.regressionProfile))return {state:'invalid',problem:'새 세트 검증 설정이나 고정 회귀 프로필을 확인하세요.'};
    revision=digest(raw);
  }catch{return {state:'invalid',problem:'새 세트 검증 설정을 읽지 못했습니다.'};}
  const current:TesterFreshSetValidation={state:'configured',campaignId:config.campaignId,requiredPasses:config.requiredPasses,revision,last:null};
  try{
    const raw=await read(SUMMARY,16_000);
    if(raw!==null){
      const summary=JSON.parse(raw);
      if(pattern(summary?.configurationSha256,sha256)&&summary.configurationSha256!==revision)return current;
      current.last=parseSummary(summary,config,revision);
      if(!current.last)current.problem='새 세트 검증 결과 형식을 확인하세요.';
    }
  }catch{current.problem='새 세트 검증 결과를 읽지 못했습니다.';}
  return current;
}
