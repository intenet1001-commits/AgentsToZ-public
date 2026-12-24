/** A successful live Codex response without a weekly bucket is not a failed read. */
export function codexWeeklyUsageNoDataState(row: {
  provider: string; source: string; checkedAt: string | null; buckets: readonly unknown[];
}, now = Date.now()): 'current' | 'stale' | null {
  const checkedAt = Date.parse(row.checkedAt ?? '');
  if (row.provider !== 'codex' || row.source !== 'live' || row.buckets.length !== 0
    || !Number.isFinite(checkedAt) || checkedAt > now + 60_000) return null;
  return now - checkedAt > 15 * 60_000 ? 'stale' : 'current';
}

export function weeklyUsageCheckedAgo(checkedAt: string | null, now: number): string {
  const at = Date.parse(checkedAt ?? '');
  if (!Number.isFinite(at)) return '시각 미상';
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}시간 전`;
  return `${Math.floor(minutes / (24 * 60))}일 전`;
}

/** The shape both displays read (the Mac's WeeklyBucket and the phone's RemoteWeeklyBucket). No imports: the portal bundles this. */
export interface WeeklyFigureBucket {label: string; remainingPercent: number; resetsAt: number | null}

/** A bucket past its reset time: its window started over, so its old figure is not what is left. */
export function weeklyBucketReset(bucket: {resetsAt: number | null}, now: number): boolean {
  return bucket.resetsAt !== null && bucket.resetsAt * 1000 <= now;
}

/**
 * The figure the dock and the phone show: the lowest remaining bucket among those whose window still holds. A reset
 * bucket is counted, never chosen (2026-11-04: a week-old 12.8% stood as 「최소」 after its window had reset).
 */
export function weeklyUsageFigure<B extends WeeklyFigureBucket>(buckets: readonly B[], now: number): {lowest: B | null; holding: number; reset: number} {
  let lowest: B | null = null, holding = 0, reset = 0;
  for (const bucket of buckets) {
    if (weeklyBucketReset(bucket, now)) { reset++; continue; }
    holding++;
    if (!lowest || bucket.remainingPercent < lowest.remainingPercent) lowest = bucket;
  }
  return {lowest, holding, reset};
}

/** One name per bucket. A label seen more than once gets its reset time, and an order number if that still repeats. */
export function weeklyBucketNames(buckets: readonly WeeklyFigureBucket[], formatReset: (resetsAt: number) => string): string[] {
  const count = (names: readonly string[], name: string) => names.filter(n => n === name).length;
  const labels = buckets.map(b => b.label);
  const named = buckets.map(b => count(labels, b.label) > 1 && b.resetsAt !== null ? `${b.label}(${formatReset(b.resetsAt)})` : b.label);
  const seen = new Map<string, number>();
  return named.map(name => {
    if (count(named, name) < 2) return name;
    const order = (seen.get(name) ?? 0) + 1;
    seen.set(name, order);
    return `${name} ${order}`;
  });
}

/** What follows 「이전 값 · …」 on both displays: how many windows reset, or that none still holds. */
export function weeklyResetNote(figure: {holding: number; reset: number}): string {
  if (!figure.reset) return '';
  return figure.holding ? ` · ${figure.reset}개 한도 초기화됨` : ' · 다음 CLI 사용 때 갱신';
}
