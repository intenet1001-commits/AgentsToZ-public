import type {TesterReport,TesterResult,TesterRun,TesterStatus} from './testerAgentContract';

/**
 * What an AI reads through MCP, not what the app shows (2026-12-19). A status answer used to carry every passing check's
 * output, the same report twice (`latest` and `latestRun`), one row for each check an interruption never started and every
 * persona's goal — tens of kilobytes in which the two failures were hard to find. The agent view keeps what decides the
 * next step: the state, what did not pass with its digest, and counts for the rest. Nothing is hidden from the person:
 * the desktop screen reads the full result, and the report stays in the project.
 */
export interface TesterAgentReport extends Omit<TesterReport,'checks'|'limits'> {
  counts:Record<string,number>;
  /** Only checks that ran and did not pass, or still run. */
  checks:TesterReport['checks'];
  /** Checks that never ran, grouped by cause. */
  notRun?:{state:string;reason:string;count:number;ids:string[]}[];
  limits?:string[];
  fullReport:string;
}
const NOT_RUN_IDS=8;
export function testerReportForAgent(report:TesterReport):TesterAgentReport {
  const {checks,limits,...rest}=report;
  const counts:Record<string,number>={};
  const groups=new Map<string,{state:string;reason:string;count:number;ids:string[]}>();
  const shown:TesterReport['checks']=[];
  for(const check of checks){
    counts[check.state]=(counts[check.state]??0)+1;
    if(check.state==='passed')continue;
    if(check.state==='failed'||check.state==='running'||check.failure||check.output){
      // Keep the digest concise for MCP; the separate log stays in the desktop result.
      if(check.failure){const {output: _rawOutput,...diagnostic}=check;shown.push(diagnostic);}
      else shown.push(check);
      continue;
    }
    const key=JSON.stringify([check.state,check.reason??'']);
    const group=groups.get(key)??{state:check.state,reason:check.reason??'',count:0,ids:[]};
    group.count++;if(group.ids.length<NOT_RUN_IDS)group.ids.push(check.id);
    groups.set(key,group);
  }
  return {...rest,counts,checks:shown,...(groups.size?{notRun:[...groups.values()]}:{}),...(limits?.length?{limits}:{}),
    fullReport:`.agentstoz/maintainer/runs/${report.runId}/report.json`};
}
const runForAgent=(run:TesterRun)=>({...run,...(run.report?{report:testerReportForAgent(run.report)}:{})});
function statusForAgent(status:TesterStatus):Record<string,unknown> {
  const {latest,latestRun,active,profiles,personas,...rest}=status;
  const sameRun=!!latest&&latestRun?.report?.runId===latest.runId;
  const verdicts=personas?.latest?.verdicts??[];
  const verdictCounts:Record<string,number>={};
  for(const v of verdicts)verdictCounts[v.verdict]=(verdictCounts[v.verdict]??0)+1;
  return {...rest,profiles:profiles.map(p=>({id:p.id,checks:p.checks.length,configured:p.configured})),
    // The stored run and the project's latest report are usually the same run: it is written once, in latestRun.
    latest:latest?sameRun?{runId:latest.runId,state:latest.state,profile:latest.profile,seeLatestRun:true}:testerReportForAgent(latest):null,
    ...(latestRun!==undefined?{latestRun:latestRun?runForAgent(latestRun):null}:{}),active:active?runForAgent(active):null,
    ...(personas?{personas:{state:personas.state,...(personas.catalog!==undefined?{catalog:personas.catalog}:{}),...(personas.problem?{problem:personas.problem}:{}),
      ...(personas.count!==undefined?{count:personas.count}:{}),...(personas.personas?{ids:personas.personas.map(p=>p.id)}:{}),
      latest:personas.latest?{runId:personas.latest.runId,state:personas.latest.state,...(personas.latest.startedAt?{startedAt:personas.latest.startedAt}:{}),
        counts:verdictCounts,notPassed:verdicts.filter(v=>v.verdict!=='PASS'||v.freshness==='definition-changed')}:null}}:{})};
}
/** The agent view of a tester answer; every field it does not know passes through unchanged. */
export function testerResultForAgent(result:TesterResult):Record<string,unknown> {
  return {...result,...(result.status?{status:statusForAgent(result.status)}:{}),...(result.run?{run:runForAgent(result.run)}:{})};
}
