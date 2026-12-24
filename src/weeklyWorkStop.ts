import {weeklyUsageState, type WeeklyProvider, type WeeklyUsage} from './weeklyUsage';

export type WeeklyStopProvider = Exclude<WeeklyProvider, 'grok'>;
export type WeeklyStopBehavior = 'interrupt' | 'finish';
export interface WeeklyStopRule { usedPercent: number; behavior: WeeklyStopBehavior }
export interface WeeklyStopSettings {
  version: 1;
  revision: string;
  rules: Record<WeeklyStopProvider, WeeklyStopRule | null>;
}
export interface WeeklyStopContext { agent: string; accountId?: string }
export interface WeeklyStopDecision {
  state: 'off' | 'excluded' | 'unknown' | 'below' | 'reached';
  provider?: WeeklyStopProvider;
  rule?: WeeklyStopRule;
  usedPercent?: number;
}
/** Host-only control; no terminal DTO, account or provider setting is changed. */
export interface WeeklyWorkStop {
  prepare(context: WeeklyStopContext): Promise<() => void>;
  evaluate(context: WeeklyStopContext): Promise<WeeklyStopDecision>;
}
export const emptyWeeklyStopSettings = (): WeeklyStopSettings => ({version: 1, revision: '0', rules: {claude: null, codex: null, agy: null}});
const keys = (v: unknown, names: string[]): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
export function weeklyStopRevision(v: unknown): v is string {
  return typeof v === 'string' && (v === '0' || /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v));
}
export function normalizeWeeklyStopRule(v: unknown): WeeklyStopRule | null {
  if (v === null) return null;
  if (!keys(v, ['usedPercent', 'behavior']) || typeof v.usedPercent !== 'number' || !Number.isInteger(v.usedPercent)
    || v.usedPercent < 1 || v.usedPercent > 100 || !['interrupt', 'finish'].includes(v.behavior as string)) throw Error('중단 기준은 사용률 1–100%와 중단 방식을 선택하세요.');
  return {usedPercent: v.usedPercent, behavior: v.behavior as WeeklyStopBehavior};
}
export function normalizeWeeklyStopSettings(v: unknown): WeeklyStopSettings {
  if (!keys(v, ['version', 'revision', 'rules']) || v.version !== 1 || !weeklyStopRevision(v.revision)
    || !keys(v.rules, ['claude', 'codex', 'agy'])) throw Error('주간 중단 설정을 읽지 못했습니다. 기존 설정을 확인하세요.');
  return {version: 1, revision: v.revision, rules: {
    claude: normalizeWeeklyStopRule(v.rules.claude), codex: normalizeWeeklyStopRule(v.rules.codex), agy: normalizeWeeklyStopRule(v.rules.agy),
  }};
}
export function weeklyStopDecision(settings: WeeklyStopSettings, context: WeeklyStopContext, items: readonly WeeklyUsage[], now = Date.now()): WeeklyStopDecision {
  if (!['claude', 'codex', 'agy'].includes(context.agent)) return {state: 'excluded'};
  const provider = context.agent as WeeklyStopProvider, rule = settings.rules[provider];
  if (!rule) return {state: 'off', provider};
  // The quota source measures the default native CLI account. Never stop another account using its numbers.
  if (context.accountId && context.accountId !== 'host-default') return {state: 'excluded', provider};
  const row = items.find(item => item.provider === provider);
  if (!row || weeklyUsageState(row, now) !== 'ready') return {state: 'unknown', provider, rule};
  const usedPercent = Math.round((100 - Math.min(...row.buckets.map(bucket => bucket.remainingPercent))) * 10) / 10;
  return {state: usedPercent >= rule.usedPercent ? 'reached' : 'below', provider, rule, usedPercent};
}
const names = {claude: 'Claude', codex: 'Codex', agy: 'Antigravity'};
export function assertWeeklyWorkAllowed(decision: WeeklyStopDecision): void {
  if (decision.state === 'reached') throw Error(`${names[decision.provider!]} 주간 사용률 ${decision.usedPercent}%가 중단 기준 ${decision.rule!.usedPercent}%에 도달했습니다. 새 작업을 보내지 않았습니다. 기준을 변경하거나 주간 한도 초기화 후 다시 요청하세요.`);
  if (decision.state === 'unknown') throw Error(`${names[decision.provider!]}의 최신 주간 사용량을 확인하지 못해 새 작업을 보류했습니다. 사용량 연결과 갱신을 확인하세요.`);
}
