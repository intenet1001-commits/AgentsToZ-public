/**
 * The main window's usage chip (desktop plan #6) — the pure part: what it says, its colour level and its tooltip.
 * src/MainUsageChip.tsx draws it from src/weeklyUsageStatusClient.ts.
 *
 * Its numbers are the ones the voice dock shows (src/weeklyUsageDisplay.ts: a bucket past its reset is counted, never
 * chosen), and its colour uses the Workroom footer's weekly chip thresholds (src/WorkroomSessionFooter.tsx: used ≥ 90
 * danger, ≥ 70 warn), restated here as remaining ≤ 10 / ≤ 30 so both say the same thing about the same figure.
 */
import {weeklyUsageState, type WeeklyProvider, type WeeklyUsage} from './weeklyUsage';
import {weeklyBucketNames, weeklyBucketReset, weeklyUsageCheckedAgo, weeklyUsageFigure} from './weeklyUsageDisplay';
import {weeklyLimitResetLabel} from './workroomWeeklyLimit';

export type UsageChipLevel = 'ok' | 'warn' | 'danger';
export const USAGE_CHIP_PROVIDERS: readonly WeeklyProvider[] = ['claude', 'codex'];
const NAMES: Record<WeeklyProvider, string> = {claude: 'Claude', codex: 'Codex', agy: 'Antigravity', grok: 'Grok Bot'};

/** The Workroom footer's thresholds, by what is left: ≤ 10% danger, ≤ 30% warn. */
export function weeklyRemainingLevel(remainingPercent: number): UsageChipLevel {
  if (remainingPercent <= 10) return 'danger';
  if (remainingPercent <= 30) return 'warn';
  return 'ok';
}

const LEVEL_ORDER: Record<UsageChipLevel, number> = {ok: 0, warn: 1, danger: 2};

/** One provider's part of the chip. `percent` only when a weekly window still holds a figure. */
export interface UsageChipPart {
  provider: WeeklyProvider;
  name: string;
  percent: number | null;
  /** 「사용량 연결」, 「활동 대기」, 「초기화됨」, 「자료 없음」 when there is no figure. */
  note: string | null;
  /** 「3분 전」 when the figure is an older reading. */
  age: string | null;
  level: UsageChipLevel | null;
  /** Not connected: pressing the chip opens the panel, where the connect button is. */
  needsConnect: boolean;
}

export type UsageChipView =
  | {state: 'loading'; text: string; title: string; level: null; parts: []}
  | {state: 'error'; text: string; title: string; level: null; parts: []}
  | {state: 'ready'; text: string; narrowText: string; title: string; level: UsageChipLevel | null; parts: UsageChipPart[]};

function part(row: WeeklyUsage | undefined, provider: WeeklyProvider, now: number): UsageChipPart {
  const name = NAMES[provider];
  const base = {provider, name, percent: null, age: null, level: null, needsConnect: false};
  if (!row) return {...base, note: '자료 없음'};
  const state = weeklyUsageState(row, now);
  if (state === 'ready' || state === 'stale') {
    const figure = weeklyUsageFigure(row.buckets, now);
    if (figure.lowest) {
      const percent = figure.lowest.remainingPercent;
      return {...base, percent, note: null, level: weeklyRemainingLevel(percent), age: state === 'stale' ? weeklyUsageCheckedAgo(row.checkedAt, now) : null};
    }
    if (figure.reset > 0) return {...base, note: '초기화됨'};
  }
  if (!row.connected && row.canConnect) return {...base, note: '사용량 연결', needsConnect: true};
  if (state === 'waiting') return {...base, note: '활동 대기'};
  return {...base, note: '자료 없음'};
}

function tooltipLines(row: WeeklyUsage | undefined, provider: WeeklyProvider, now: number): string[] {
  const name = NAMES[provider];
  if (!row || !row.buckets.length) {
    if (row && !row.connected && row.canConnect) return [`${name}: 사용량이 연결되지 않았습니다 — 눌러서 AI 사용량에서 연결하세요`];
    return [`${name}: 주간 자료가 아직 없습니다`];
  }
  const names = weeklyBucketNames(row.buckets, resetsAt => weeklyLimitResetLabel(resetsAt).replace(/ 초기화$/, ''));
  const lines = row.buckets.map((bucket, index) => {
    const reset = weeklyLimitResetLabel(bucket.resetsAt);
    if (weeklyBucketReset(bucket, now)) return `${name} ${names[index]}: 한도가 초기화됨 — 다음 사용 때 갱신`;
    return `${name} ${names[index]}: ${bucket.remainingPercent}% 남음${reset ? ` · ${reset}` : ''}`;
  });
  return [...lines, `${name}: ${weeklyUsageCheckedAgo(row.checkedAt, now)} 확인`];
}

function partText(p: UsageChipPart, withRemaining: boolean): string {
  if (p.percent === null) return `${p.name} ${p.note}`;
  return `${p.name} ${p.percent}%${withRemaining ? ' 남음' : ''}${p.age ? ` · ${p.age}` : ''}`;
}

const OPEN_HINT = '누르면 AI 사용량을 엽니다';

/**
 * What the chip says. `items === null` means nothing has been read yet; `failed` that the last read failed. A failed
 * read keeps an earlier answer on screen — its own age then shows how old it is.
 */
export function usageChipView(items: readonly WeeklyUsage[] | null, failed: boolean, now = Date.now()): UsageChipView {
  if (items === null) {
    return failed
      ? {state: 'error', text: '사용량 —', title: `사용량을 읽지 못했습니다\n${OPEN_HINT}`, level: null, parts: []}
      : {state: 'loading', text: '사용량 확인 중', title: OPEN_HINT, level: null, parts: []};
  }
  const parts = USAGE_CHIP_PROVIDERS.map(provider => part(items.find(row => row.provider === provider), provider, now));
  const known = parts.filter(p => p.percent !== null);
  if (!known.length && parts.every(p => p.note === '자료 없음')) {
    return {state: 'error', text: '사용량 —', title: `${parts.map(p => `${p.name}: 주간 자료가 아직 없습니다`).join('\n')}\n${OPEN_HINT}`, level: null, parts: []};
  }
  // All figures: 「Claude 67% · Codex 41% 남음」. Mixed: each figure says 남음 itself, beside the other's note.
  const allKnown = known.length === parts.length;
  const text = allKnown && !parts.some(p => p.age)
    ? `${parts.map(p => partText(p, false)).join(' · ')} 남음`
    : parts.map(p => partText(p, true)).join(' · ');
  const lowest = known.reduce<UsageChipPart | null>((low, p) => (!low || p.percent! < low.percent! ? p : low), null);
  const narrowText = lowest ? `주간 ${lowest.percent}% 남음${lowest.age ? ` · ${lowest.age}` : ''}` : partText(parts.find(p => p.needsConnect) ?? parts[0]!, false);
  const level = known.reduce<UsageChipLevel | null>((worst, p) => (!worst || LEVEL_ORDER[p.level!] > LEVEL_ORDER[worst] ? p.level : worst), null);
  const title = [
    ...USAGE_CHIP_PROVIDERS.flatMap(provider => tooltipLines(items.find(row => row.provider === provider), provider, now)),
    ...(failed ? ['방금 다시 읽지 못했습니다 — 위 값은 이전에 읽은 것입니다'] : []),
    OPEN_HINT,
  ].join('\n');
  return {state: 'ready', text, narrowText, title, level, parts};
}
