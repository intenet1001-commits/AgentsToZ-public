/**
 * F14 — AI 백그라운드 탭을 여럿 열어 둘 때 비공개 링크·렌더러의 날것 메모리·CPU·지연(실제 CEF).
 *
 *   bun scripts/perf/agent-tabs.ts [--tabs 4] [--build] [--out docs/perf/agent-tabs.json]
 *
 * 내장 브라우저 네이티브 QA 앱(`tests/workroom-browser-native.mjs --perf-agent-tabs=N`)을 한 번 띄워, 사람의 탭 하나를
 * 화면에 두고 워크룸을 AI에 넘긴(네이티브 잠금) 뒤 사이드카와 같은 비공개 DevTools 링크로 AI 탭 N개를 열고, 200ms마다
 * 모든 탭에 날것의 Runtime.evaluate를 동시에 보낸다. WorkroomBrowserHost를 거치지 않는다 — 제품에서는 한 워크룸의 동작이
 * queue()로 직렬이고 observe는 활성 탭만 보므로, 이것은 에이전트의 병렬 observe 비용이 아니다. RSS·CPU는 단계마다 표본 하나다. 앱 프로세스 트리(브라우저·렌더러·GPU·유틸리티)의 RSS·CPU 시간을
 * 단계마다 잰다. 결과는 perf:baseline과 같은 모양(schemaVersion 1·environment·measurements)으로 남긴다.
 *
 * 한계(실제 상한): 한 워크룸의 AI 탭은 4개(`BROWSER_AGENT_TAB_LIMIT`·네이티브 `AGENT_TABS_PER_WORKROOM`), 한 워크룸의
 * 탭은 16개(네이티브 `TABS_PER_WORKROOM` = 링크 `MAX_TARGETS`). 그래서 N은 1~4다. 실기·실제 CEF라 비교에서 회귀 판정을
 * 받지 않는다(reproducible:false) — 보여 주기만 한다. 단위 `count`인 `-mb`·`-cpu-pct` 측정은 MB·%다.
 */
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {REPO_ROOT, captureEnvironment, load, log} from './environment';
import {measurement, PERF_BASELINE_SCHEMA_VERSION, validateBaseline, type PerfBaseline, type PerfEnvironment, type PerfMeasurement} from './stats';

interface ProcessSample { at: number; processes: number; rssMB: number; byType: Record<string, {count: number; rssMB: number; cpuS: number}> }
interface Phase { label: string; ms: number; start: ProcessSample; end: ProcessSample }
export interface AgentTabsReport {
  tabs: number;
  opens: number[];
  loads: number[];
  reads: number[][];
  readFailures: number[];
  screenshots: {ok: boolean; ms: number; error?: string}[];
  closes: number[];
  targetsAfterClose: number | null;
  phases: Phase[];
}

const cpuSeconds = (s: ProcessSample) => Object.values(s.byType).reduce((a, t) => a + t.cpuS, 0);
const renderers = (s: ProcessSample) => s.byType.renderer?.count ?? 0;
/** CPU used by the whole app tree during a phase, as a percentage of one core. */
export function phaseCpuPercent(phase: Phase): number {
  const used = cpuSeconds(phase.end) - cpuSeconds(phase.start), wall = (phase.end.at - phase.start.at) / 1000;
  return wall > 0 ? Math.max(0, Math.round((used / wall) * 1000) / 10) : 0;
}

/** Turns one native QA report into perf:baseline-shaped measurements. Pure, so its shape is unit-tested. */
export function agentTabsMeasurements(report: AgentTabsReport): Record<string, PerfMeasurement> {
  if (!Number.isInteger(report.tabs) || report.tabs < 1 || report.tabs > 4) throw new Error('tabs must be 1..4');
  const phase = (label: string) => {
    const p = report.phases.find(x => x.label === label);
    if (!p) throw new Error(`phase ${label} missing`);
    return p;
  };
  const base = phase('person-tab-only'), idle = phase('agent-tabs-idle'), busy = phase('agent-tabs-busy'), after = phase('after-close');
  const where = `실제 CEF 156 네이티브 QA 앱, 사람의 탭 1개를 화면에 두고 AI 탭 ${report.tabs}개(비공개 링크 Target.createTarget → 네이티브 agent_open)`;
  const m = (unit: 'ms' | 'count', samples: number[], method: string, notes = ''): PerfMeasurement =>
    measurement({unit, samples: samples.length ? samples : [0], method, reproducible: false, notes});
  const reads = report.reads.flat();
  const okShots = report.screenshots.filter(s => s.ok).map(s => s.ms);
  return {
    'browser.agent-tabs.open': m('ms', report.opens, `${where}. 링크의 createTarget 왕복(목록 폴링 포함). 호스트의 attach·enable·preArm·navigate는 빠진다.`),
    'browser.agent-tabs.load': m('ms', report.loads, `${where}. 숨은 탭에서 Page.navigate부터 readyState complete까지(로컬 perf 페이지).`),
    'browser.agent-tabs.read': m('ms', reads, `${where}. 모든 AI 탭에 200ms마다 날것의 Runtime.evaluate를 동시에 보내는 링크 왕복(호스트를 거치지 않음 — 에이전트의 observe 비용이 아니다).`,
      `실패 ${report.readFailures.reduce((a, b) => a + b, 0)}건.`),
    'browser.agent-tabs.screenshot': m('ms', okShots, `${where}. 숨은 탭 각각의 Page.captureScreenshot(png) 왕복.`,
      `성공 ${okShots.length}/${report.screenshots.length}.${report.screenshots.some(s => !s.ok) ? ` 실패: ${report.screenshots.filter(s => !s.ok).map(s => s.error).join(', ')}` : ''}`),
    'browser.agent-tabs.close': m('ms', report.closes, `${where}. Target.closeTarget 왕복(네이티브 agent_close).`, `닫은 뒤 남은 대상 ${report.targetsAfterClose ?? '?'}개.`),
    'browser.agent-tabs.rss-person-only-mb': m('count', [base.end.rssMB], `${where} 이전, 사람의 탭만 있을 때 앱 프로세스 트리 RSS(MB).`, `렌더러 ${renderers(base.end)}개.`),
    'browser.agent-tabs.rss-idle-mb': m('count', [idle.end.rssMB], `${where}, 열어 두고 가만히 있을 때 앱 프로세스 트리 RSS(MB).`,
      `렌더러 ${renderers(idle.end)}개 · 탭당 +${Math.round((idle.end.rssMB - base.end.rssMB) / report.tabs)}MB.`),
    'browser.agent-tabs.rss-busy-mb': m('count', [busy.end.rssMB], `${where}, 날것 evaluate를 동시에 보내는 동안 앱 프로세스 트리 RSS(MB), 표본 하나.`),
    'browser.agent-tabs.rss-after-close-mb': m('count', [after.end.rssMB], `${where}을 모두 닫고 1.5초 뒤 앱 프로세스 트리 RSS(MB).`, `렌더러 ${renderers(after.end)}개.`),
    'browser.agent-tabs.cpu-idle-pct': m('count', [phaseCpuPercent(idle)], `${where}, 가만히 있는 ${idle.ms}ms 동안 앱 트리 CPU(코어 하나 대비 %).`,
      `사람의 탭만: ${phaseCpuPercent(base)}%.`),
    'browser.agent-tabs.cpu-busy-pct': m('count', [phaseCpuPercent(busy)], `${where}, 날것 evaluate를 동시에 보내는 ${busy.ms}ms 동안 앱 트리 CPU(코어 하나 대비 %).`),
  };
}

export function agentTabsBaseline(report: AgentTabsReport, environment: PerfEnvironment, measuredAt = new Date().toISOString()): PerfBaseline {
  return {schemaVersion: PERF_BASELINE_SCHEMA_VERSION, measuredAt, environment, measurements: agentTabsMeasurements(report)};
}

if (import.meta.main) {
  const argv = process.argv.slice(2), value = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const tabs = Number(value('--tabs') ?? 4);
  if (!Number.isInteger(tabs) || tabs < 1 || tabs > 4) throw new Error('--tabs must be 1..4 (the AI tab limit of one Workroom)');
  const out = resolve(value('--out') ?? join(REPO_ROOT, 'docs', 'perf', 'agent-tabs.json'));
  const loadStart = load();
  log(`AI 백그라운드 탭 ${tabs}개 — 실제 CEF 네이티브 QA 앱`);
  const child = Bun.spawnSync([process.execPath, join(REPO_ROOT, 'tests', 'workroom-browser-native.mjs'), `--perf-agent-tabs=${tabs}`, ...(argv.includes('--build') ? ['--build'] : [])],
    {cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe', env: process.env, timeout: 1_200_000});
  const reportPath = join(REPO_ROOT, 'output', 'workroom-browser-native-qa', 'perf-agent-report.json');
  if (child.exitCode !== 0 || !existsSync(reportPath)) throw new Error(`native QA failed (${child.exitCode}): ${child.stderr.toString().slice(-1500)}`);
  const raw = JSON.parse(readFileSync(reportPath, 'utf8')) as {passed: boolean; checks: {id: string; passed: boolean}[]; perf: AgentTabsReport};
  if (!raw.passed) throw new Error(`native QA did not pass: ${JSON.stringify(raw.checks)}`);
  const doc = agentTabsBaseline(raw.perf, captureEnvironment(loadStart));
  const problems = validateBaseline(doc);
  if (problems.length) throw new Error(problems.join('\n'));
  mkdirSync(dirname(out), {recursive: true});
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  log(`wrote ${out}`);
  for (const [id, x] of Object.entries(doc.measurements)) console.log(`${id}\t${x.median}${x.unit === 'ms' ? 'ms' : ''}\t${x.notes}`);
}
