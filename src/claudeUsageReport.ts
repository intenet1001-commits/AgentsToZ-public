import type {WeeklyBucket} from './weeklyUsage';
import type {UsageWindow} from './usageLimits';

/**
 * Claude's weekly figure from the CLI's own `/usage` report, for a Claude whose status line does not run our hook
 * (2026-12-17, the owner on the phone: 「클로드 사용량의 수치가 안 뜬다」). Before this the only source was the status-line
 * hook (src/weeklyUsageHook.ts), so a Mac that keeps its own status line — 1호 runs `~/.claude/hud/worktree-statusline.mjs`
 * — never had a Claude figure: the phone's 주간 잔여 card said 「연결 안 됨」 and every Claude row on the 사용량 tab said
 * 「확인 안 됨」, while the same Mac's AI 사용량 panel (`/api/ai-usage/claude`) showed 「21% used」.
 *
 * `claude -p /usage` is a local slash command: it prints the account's limits and starts no model turn
 * (「Usage: 0 input, 0 output」). It still spawns a CLI (~4 s), so it is read only when someone looks, at most once per
 * `CLAUDE_USAGE_REPORT_TTL_MS` per account, one at a time, and never awaited by a reader: a read answers from the last
 * report and starts the next one in the background. The hook stays first — when it has a figure no CLI is started.
 * Nothing but the parsed figures is kept; the report text is never stored or sent.
 */
export const CLAUDE_USAGE_REPORT_TTL_MS = 10 * 60_000;
/** A failed or unparsable read is not retried sooner than this. */
export const CLAUDE_USAGE_REPORT_RETRY_MS = 2 * 60_000;
/** An older report is not shown at all (the hook's per-account rule, src/claudeAccountWeeklyUsage.ts). */
export const CLAUDE_USAGE_REPORT_MAX_AGE_MS = 7 * 24 * 3600_000;

export interface ClaudeUsageReading {weekly: WeeklyBucket; session: UsageWindow | null; checkedAt: string}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The UTC offset (ms) of `timeZone` at instant `at`; throws on an unknown zone. */
function zoneOffset(at: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric'}).formatToParts(new Date(at)).map(p => [p.type, p.value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second)) - Math.floor(at / 1000) * 1000;
}
function zonedEpoch(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const guess = Date.UTC(year, month, day, hour, minute);
  const first = guess - zoneOffset(guess, timeZone);
  return guess - zoneOffset(first, timeZone);
}
function zonedToday(now: number, timeZone: string): {year: number; month: number; day: number} {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone, year: 'numeric', month: 'numeric', day: 'numeric'})
    .formatToParts(new Date(now)).map(p => [p.type, p.value]));
  return {year: Number(parts.year), month: Number(parts.month) - 1, day: Number(parts.day)};
}

/**
 * 「resets Dec 22 at 9am (Asia/Seoul)」, 「resets Dec 22, 2026 at 9:30pm (Asia/Seoul)」 or 「resets 3pm (Asia/Seoul)」 → epoch
 * seconds, or null when the text is anything else. A date without a year is the next such date (from a day ago); a time
 * alone is its next occurrence. Never more than 35 days ahead: anything else is not this window's reset.
 */
export function parseClaudeResetText(text: string, now = Date.now()): number | null {
  const m = /resets\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,\s*(\d{4}))?\s+at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([A-Za-z0-9_+\-/]{1,64})\)/i.exec(text);
  if (!m) return null;
  const [, mon, dayText, yearText, hourText, minuteText, meridiem, zone] = m;
  const hour12 = +hourText!, minute = minuteText ? +minuteText : 0;
  if (hour12 < 1 || hour12 > 12 || minute > 59) return null;
  const hour = hour12 % 12 + (meridiem!.toLowerCase() === 'pm' ? 12 : 0);
  try {
    let at: number;
    if (mon) {
      const month = MONTHS.indexOf(mon.toLowerCase()), day = +dayText!;
      if (month < 0 || day < 1 || day > 31) return null;
      const thisYear = zonedToday(now, zone!).year;
      const years = yearText ? [+yearText] : [thisYear - 1, thisYear, thisYear + 1];
      const found = years.map(year => zonedEpoch(year, month, day, hour, minute, zone!)).find(value => value >= now - 24 * 3600_000);
      if (found === undefined) return null;
      at = found;
    } else {
      const today = zonedToday(now, zone!);
      at = zonedEpoch(today.year, today.month, today.day, hour, minute, zone!);
      if (at <= now) at = zonedEpoch(today.year, today.month, today.day + 1, hour, minute, zone!);
    }
    return Number.isFinite(at) && at - now <= 35 * 24 * 3600_000 ? Math.floor(at / 1000) : null;
  } catch { return null; }
}

function windowFrom(lines: string[], heading: RegExp, now: number): {remainingPercent: number; resetsAt: number | null} | null {
  const index = lines.findIndex(line => heading.test(line));
  if (index < 0) return null;
  // The one-line form (`claude -p`), or the interactive form with the bar and 「Resets …」 on the next lines.
  const span = lines.slice(index, index + 3).join(' · ');
  const used = /(\d{1,3}(?:\.\d+)?)\s*%\s*used/i.exec(span);
  if (!used) return null;
  const percent = +used[1]!;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return {remainingPercent: Math.round((100 - percent) * 10) / 10, resetsAt: parseClaudeResetText(span, now)};
}

/**
 * The weekly (all models) and five-hour (「Current session」) windows of a `/usage` report. Only the all-models week is
 * the weekly figure — a per-model week (「Current week (Fable)」) is not. Null when the report has no weekly line: an
 * API-key or signed-out CLI prints a cost summary instead, and that is no figure, never 0 or 100.
 */
export function parseClaudeUsageReport(text: string, now = Date.now()): {weekly: WeeklyBucket; session: UsageWindow | null} | null {
  if (typeof text !== 'string' || text.length > 65_536) return null;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const week = windowFrom(lines, /^current week \(all models\)/i, now);
  if (!week) return null;
  const session = windowFrom(lines, /^current session\b/i, now);
  return {weekly: {label: '주간', remainingPercent: week.remainingPercent, resetsAt: week.resetsAt},
    session: session ? {remaining: session.remainingPercent, reset: session.resetsAt} : null};
}

/**
 * The last `/usage` reading per key (an account and the login it holds), refreshed in the background. `peek` never waits
 * for a CLI: it returns what is known and, when that is older than the TTL, starts one read. One read runs at a time on
 * this Mac; a key that asks while another runs is read on a later look.
 */
export class ClaudeUsageReportCache {
  #readings = new Map<string, {reading: ClaudeUsageReading | null; nextAt: number}>();
  #running: string | null = null;
  constructor(private readonly deps: {run: (key: string) => Promise<string>; now?: () => number; ttlMs?: number; retryMs?: number}) {}
  /** Whether a read for `key` is running now (a reader may say 「확인 중」). */
  checking(key: string): boolean { return this.#running === key; }
  peek(key: string): ClaudeUsageReading | null {
    const now = (this.deps.now ?? Date.now)(), known = this.#readings.get(key);
    if ((!known || now >= known.nextAt) && this.#running === null) this.#refresh(key, known?.reading ?? null);
    const reading = known?.reading ?? null;
    return reading && now - Date.parse(reading.checkedAt) <= CLAUDE_USAGE_REPORT_MAX_AGE_MS ? reading : null;
  }
  #refresh(key: string, previous: ClaudeUsageReading | null) {
    this.#running = key;
    const now = () => (this.deps.now ?? Date.now)();
    // An unreadable or unparsable report keeps the last figure (it shows its own age) and is retried sooner than the TTL.
    const failed = () => this.#readings.set(key, {reading: previous, nextAt: now() + (this.deps.retryMs ?? CLAUDE_USAGE_REPORT_RETRY_MS)});
    void Promise.resolve().then(() => this.deps.run(key)).then(text => {
      const at = now(), parsed = parseClaudeUsageReport(text, at);
      if (!parsed) return failed();
      this.#readings.set(key, {reading: {...parsed, checkedAt: new Date(at).toISOString()}, nextAt: at + (this.deps.ttlMs ?? CLAUDE_USAGE_REPORT_TTL_MS)});
    }, failed).finally(() => {
      if (this.#readings.size > 64) for (const name of [...this.#readings.keys()].slice(0, this.#readings.size - 64)) this.#readings.delete(name);
      this.#running = null;
    });
  }
}
