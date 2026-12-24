/**
 * Phone Workroom history (2026-12-07): the loaded rows under 「오늘」·「지난 7일」·「그 전」, and a filter over the rows this phone
 * already loaded. Pure: nothing here reads from the Mac, so filtering never pages or asks for more.
 */
import {matchesPhoneticName} from './phoneticSearch';
import {matchesSearchText} from './searchText';

export type RemoteHistoryDayGroup = 'today' | 'week' | 'earlier';
export const REMOTE_HISTORY_DAY_GROUPS: readonly RemoteHistoryDayGroup[] = ['today', 'week', 'earlier'];
export const REMOTE_HISTORY_DAY_LABELS: Record<RemoteHistoryDayGroup, string> = {today: '오늘', week: '지난 7일', earlier: '그 전'};
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 'today': the same local calendar day as `now` (a time ahead of `now` — the Mac's clock ahead — counts as today too);
 * 'week': within the last 7 days; 'earlier': before that, or a time that cannot be read.
 */
export function remoteHistoryDayGroup(updatedAt: string | number, now: number): RemoteHistoryDayGroup {
  const at = typeof updatedAt === 'number' ? updatedAt : Date.parse(updatedAt);
  if (!Number.isFinite(at)) return 'earlier';
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (at >= midnight.getTime()) return 'today';
  return now - at <= WEEK_MS ? 'week' : 'earlier';
}

/** The items in day groups, in that order and each in the order given; empty groups are left out. */
export function groupRemoteHistory<T>(items: readonly T[], updatedAt: (item: T) => string | number, now: number): {group: RemoteHistoryDayGroup; label: string; items: T[]}[] {
  const buckets = new Map<RemoteHistoryDayGroup, T[]>(REMOTE_HISTORY_DAY_GROUPS.map(group => [group, []]));
  for (const item of items) buckets.get(remoteHistoryDayGroup(updatedAt(item), now))!.push(item);
  return REMOTE_HISTORY_DAY_GROUPS.filter(group => buckets.get(group)!.length).map(group => ({group, label: REMOTE_HISTORY_DAY_LABELS[group], items: buckets.get(group)!}));
}

/**
 * The items whose texts (title, project label, agent label — `label` gives them) match `query` as the app's other
 * searches do: the visible text, its Hangul initials, either keyboard layout, and an English name typed in Hangul.
 * An empty query keeps every item.
 */
export function filterRemoteHistory<T>(items: readonly T[], query: string, label: (item: T) => readonly string[]): T[] {
  if (!query.trim()) return [...items];
  return items.filter(item => label(item).some(text => !!text && (matchesSearchText(text, query) || matchesPhoneticName(text, query))));
}
