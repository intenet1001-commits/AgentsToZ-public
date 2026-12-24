/**
 * 「변경 보기」 (2026-12-07): how many lines an opened change adds and removes, counted from the preview the Mac sent.
 * The Mac's diff is one hunk (src/mobileWorkroomFilesHost.ts `diffText`): a `@@ -a,b +c,d @@` header, then context lines
 * (leading space), removed lines (`-`) and added lines (`+`). Only lines after the first `@@` header count. A truncated
 * preview gives a lower bound, which the screen says (「이상 · 미리보기 기준」).
 */
export interface MobileWorkroomDiffStats { added: number; removed: number }

/** null when there is no hunk to count (an empty or non-diff text). */
export function mobileWorkroomDiffStats(text: string): MobileWorkroomDiffStats | null {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.startsWith('@@'));
  if (start < 0) return null;
  let added = 0, removed = 0;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return {added, removed};
}

/** 「+12 −3」, or 「+12 −3 이상 · 미리보기 기준」 when the preview was cut. null without a hunk. */
export function mobileWorkroomDiffStatsText(text: string, truncated: boolean): string | null {
  const stats = mobileWorkroomDiffStats(text);
  if (!stats) return null;
  return `+${stats.added} −${stats.removed}${truncated ? ' 이상 · 미리보기 기준' : ''}`;
}
