/**
 * The bookmarks page as a list (2026-11-23, the person's choice 「별도 페이지 개편」): a category tree on the left
 * (전체 · 고정됨 · each category · 미분류) and a sorted list on the right, with checkboxes for changes to many bookmarks
 * at once and a drag onto the tree. These are the page's rules without React, so they can be checked one by one.
 *
 * - 「미분류」 is every bookmark whose category is not a current one: an empty category (the browser's star saves there
 *   unless a category was chosen) or one that was deleted. It is a view, not a stored category.
 * - Pinned bookmarks stay on top in every order, as the page always showed them.
 * - Each change returns the same array when it changes nothing, so the page does not save for nothing.
 */

export const PINNED_VIEW = ':pinned';
export const UNCATEGORIZED_VIEW = ':uncategorized';

export type BookmarkSort = 'recent' | 'name' | 'visits' | 'visited';
export const BOOKMARK_SORTS: readonly { id: BookmarkSort; label: string }[] = [
  { id: 'recent', label: '최근 추가순' },
  { id: 'name', label: '이름순' },
  { id: 'visits', label: '많이 연 순' },
  { id: 'visited', label: '최근 연 순' },
];

export interface BookmarkListItem {
  id: string;
  name: string;
  url?: string;
  description?: string;
  category: string;
  pinned: boolean;
  visitCount: number;
  lastVisited?: string;
  createdAt?: string;
}

interface CategoryLike {
  id: string;
  order: number;
}

export function isBookmarkSort(value: unknown): value is BookmarkSort {
  return BOOKMARK_SORTS.some(sort => sort.id === value);
}

/** Whether `view` still names something the tree shows; a deleted category's view falls back to 전체. */
export function isBookmarkView(view: string, categoryIds: ReadonlySet<string>): boolean {
  return view === 'all' || view === PINNED_VIEW || view === UNCATEGORIZED_VIEW || categoryIds.has(view);
}

export function bookmarkInView(item: BookmarkListItem, view: string, categoryIds: ReadonlySet<string>): boolean {
  if (view === PINNED_VIEW) return item.pinned;
  if (view === UNCATEGORIZED_VIEW) return !categoryIds.has(item.category);
  return view === 'all' || item.category === view;
}

/** `query` is already trimmed and lower-cased (ko-KR). */
export function bookmarkMatches(item: BookmarkListItem, query: string): boolean {
  if (!query) return true;
  const has = (value?: string) => !!value && value.toLocaleLowerCase('ko-KR').includes(query);
  return has(item.name) || has(item.url) || has(item.description);
}

export interface BookmarkCounts {
  all: number;
  pinned: number;
  uncategorized: number;
  byCategory: ReadonlyMap<string, number>;
}

export function bookmarkCounts(items: readonly BookmarkListItem[], categoryIds: ReadonlySet<string>): BookmarkCounts {
  const byCategory = new Map<string, number>();
  let pinned = 0;
  let uncategorized = 0;
  for (const item of items) {
    if (item.pinned) pinned++;
    if (categoryIds.has(item.category)) byCategory.set(item.category, (byCategory.get(item.category) ?? 0) + 1);
    else uncategorized++;
  }
  return { all: items.length, pinned, uncategorized, byCategory };
}

function when(iso?: string): number | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : null;
}

/** Newer first; a missing time goes last. */
function newerFirst(left?: string, right?: string): number {
  const a = when(left);
  const b = when(right);
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function byName(left: BookmarkListItem, right: BookmarkListItem): number {
  return left.name.localeCompare(right.name, 'ko', { numeric: true, sensitivity: 'base' }) || left.id.localeCompare(right.id);
}

export function sortBookmarks<T extends BookmarkListItem>(items: readonly T[], sort: BookmarkSort): T[] {
  const compare: (left: T, right: T) => number = sort === 'name'
    ? byName
    : sort === 'visits'
      ? (left, right) => (right.visitCount - left.visitCount) || newerFirst(left.lastVisited, right.lastVisited) || byName(left, right)
      : sort === 'visited'
        ? (left, right) => newerFirst(left.lastVisited, right.lastVisited) || byName(left, right)
        : (left, right) => newerFirst(left.createdAt, right.createdAt) || byName(left, right);
  return [...items].sort((left, right) => (Number(right.pinned) - Number(left.pinned)) || compare(left, right));
}

/** The category a new bookmark gets from the view it is added in: that category, else 「미분류」. */
export function categoryForNewBookmark(view: string, categoryIds: ReadonlySet<string>): string {
  return categoryIds.has(view) ? view : '';
}

function changeEach<T extends BookmarkListItem>(items: readonly T[], ids: ReadonlySet<string>, change: (item: T) => T | null): T[] {
  let changed = false;
  const next = items.map(item => {
    if (!ids.has(item.id)) return item;
    const updated = change(item);
    if (!updated) return item;
    changed = true;
    return updated;
  });
  return changed ? next : (items as T[]);
}

/** Moves the bookmarks to `category` (`''` is 「미분류」). */
export function moveBookmarks<T extends BookmarkListItem>(items: readonly T[], ids: ReadonlySet<string>, category: string): T[] {
  return changeEach(items, ids, item => item.category === category ? null : { ...item, category });
}

export function pinBookmarks<T extends BookmarkListItem>(items: readonly T[], ids: ReadonlySet<string>, pinned: boolean): T[] {
  return changeEach(items, ids, item => item.pinned === pinned ? null : { ...item, pinned });
}

export function withoutBookmarks<T extends { id: string }>(items: readonly T[], ids: ReadonlySet<string>): T[] {
  const next = items.filter(item => !ids.has(item.id));
  return next.length === items.length ? (items as T[]) : next;
}

/** Puts category `id` at `toIndex` of the tree's order and numbers every category again from 0. */
export function reorderCategories<C extends CategoryLike>(categories: readonly C[], id: string, toIndex: number): C[] {
  const sorted = [...categories].sort((left, right) => (left.order - right.order) || left.id.localeCompare(right.id));
  const from = sorted.findIndex(category => category.id === id);
  if (from < 0) return categories as C[];
  const to = Math.max(0, Math.min(sorted.length - 1, Math.round(toIndex)));
  sorted.splice(to, 0, ...sorted.splice(from, 1));
  if (from === to && sorted.every((category, index) => category.order === index)) return categories as C[];
  const order = new Map(sorted.map((category, index) => [category.id, index]));
  return categories.map(category => category.order === order.get(category.id) ? category : { ...category, order: order.get(category.id)! });
}

/** The page's short 「언제 열었나」: 오늘 · 어제 · N일 전 · N주 전, then the date. */
export function lastVisitedLabel(iso: string | undefined, now: number = Date.now()): string {
  const time = when(iso);
  if (time === null) return '';
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  // Days before today's midnight: 0 is today, 1 yesterday.
  const days = Math.ceil((startOfToday.getTime() - time) / 86_400_000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  if (days < 7) return `${days}일 전`;
  if (days < 35) return `${Math.floor(days / 7)}주 전`;
  return new Date(time).toLocaleDateString('ko-KR');
}
