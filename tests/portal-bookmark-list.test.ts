import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PINNED_VIEW,
  UNCATEGORIZED_VIEW,
  bookmarkCounts,
  bookmarkInView,
  bookmarkMatches,
  categoryForNewBookmark,
  isBookmarkSort,
  isBookmarkView,
  lastVisitedLabel,
  moveBookmarks,
  pinBookmarks,
  reorderCategories,
  sortBookmarks,
  withoutBookmarks,
  type BookmarkListItem,
} from '../src/portalBookmarkListModel';

const item = (id: string, extra: Partial<BookmarkListItem> = {}): BookmarkListItem => ({
  id, name: id, category: 'a', pinned: false, visitCount: 0, ...extra,
});
const ids = (items: readonly { id: string }[]) => items.map(entry => entry.id);
const categoryIds = new Set(['a', 'b']);

describe('the bookmarks page list (2026-11-23 rebuild)', () => {
  test('the tree views: 전체, 고정됨, a category, and 미분류 for an empty or deleted category', () => {
    const items = [item('x'), item('y', { pinned: true, category: 'b' }), item('z', { category: '' }), item('w', { category: 'deleted' })];
    expect(ids(items.filter(entry => bookmarkInView(entry, 'all', categoryIds)))).toEqual(['x', 'y', 'z', 'w']);
    expect(ids(items.filter(entry => bookmarkInView(entry, PINNED_VIEW, categoryIds)))).toEqual(['y']);
    expect(ids(items.filter(entry => bookmarkInView(entry, 'b', categoryIds)))).toEqual(['y']);
    expect(ids(items.filter(entry => bookmarkInView(entry, UNCATEGORIZED_VIEW, categoryIds)))).toEqual(['z', 'w']);
    const counts = bookmarkCounts(items, categoryIds);
    expect({ all: counts.all, pinned: counts.pinned, uncategorized: counts.uncategorized, a: counts.byCategory.get('a'), b: counts.byCategory.get('b') })
      .toEqual({ all: 4, pinned: 1, uncategorized: 2, a: 1, b: 1 });
    expect(isBookmarkView('all', categoryIds) && isBookmarkView(PINNED_VIEW, categoryIds) && isBookmarkView(UNCATEGORIZED_VIEW, categoryIds)).toBe(true);
    expect(isBookmarkView('a', categoryIds)).toBe(true);
    expect(isBookmarkView('deleted', categoryIds)).toBe(false);
  });

  test('search reads the name, the address and the note', () => {
    const entry = item('x', { name: 'Supabase 대시보드', url: 'https://app.supabase.com/p', description: '매일 확인' });
    for (const query of ['supabase', '대시', 'app.supabase', '매일', '']) expect(bookmarkMatches(entry, query)).toBe(true);
    expect(bookmarkMatches(entry, 'vercel')).toBe(false);
  });

  test('every order keeps pinned bookmarks on top, and a missing time sorts last', () => {
    const items = [
      item('old', { createdAt: '2026-01-01T00:00:00Z', lastVisited: '2026-11-20T00:00:00Z', visitCount: 9, name: '나' }),
      item('new', { createdAt: '2026-11-01T00:00:00Z', visitCount: 2, name: '가' }),
      item('none', { name: '다' }),
      item('pin', { pinned: true, createdAt: '2025-01-01T00:00:00Z', name: '라' }),
    ];
    expect(ids(sortBookmarks(items, 'recent'))).toEqual(['pin', 'new', 'old', 'none']);
    expect(ids(sortBookmarks(items, 'name'))).toEqual(['pin', 'new', 'old', 'none']);
    expect(ids(sortBookmarks(items, 'visits'))).toEqual(['pin', 'old', 'new', 'none']);
    expect(ids(sortBookmarks(items, 'visited'))).toEqual(['pin', 'old', 'new', 'none']);
    // Numbers in names sort as numbers; the input is not reordered in place.
    expect(ids(sortBookmarks([item('n10', { name: '문서 10' }), item('n2', { name: '문서 2' })], 'name'))).toEqual(['n2', 'n10']);
    expect(ids(items)).toEqual(['old', 'new', 'none', 'pin']);
    expect(isBookmarkSort('visits')).toBe(true);
    expect(isBookmarkSort('random')).toBe(false);
  });

  test('changes to many bookmarks at once, and no change returns the same list (no save)', () => {
    const items = [item('x'), item('y', { category: 'b' }), item('z')];
    const moved = moveBookmarks(items, new Set(['x', 'y']), 'b');
    expect(moved.map(entry => entry.category)).toEqual(['b', 'b', 'a']);
    expect(moved[1]).toBe(items[1]);
    expect(moveBookmarks(items, new Set(['y']), 'b')).toBe(items);
    expect(moveBookmarks(items, new Set(['x']), '').map(entry => entry.category)).toEqual(['', 'b', 'a']);
    expect(pinBookmarks(items, new Set(['x', 'z']), true).map(entry => entry.pinned)).toEqual([true, false, true]);
    expect(pinBookmarks(items, new Set(['x']), false)).toBe(items);
    expect(ids(withoutBookmarks(items, new Set(['y'])))).toEqual(['x', 'z']);
    expect(withoutBookmarks(items, new Set(['missing']))).toBe(items);
  });

  test('a new bookmark goes into the category on screen, else 「미분류」', () => {
    expect(categoryForNewBookmark('b', categoryIds)).toBe('b');
    for (const view of ['all', PINNED_VIEW, UNCATEGORIZED_VIEW, 'deleted']) expect(categoryForNewBookmark(view, categoryIds)).toBe('');
  });

  test('a category dragged up or down the tree is numbered again from 0', () => {
    const categories = [{ id: 'c1', order: 0 }, { id: 'c2', order: 1 }, { id: 'c3', order: 5 }];
    const order = (list: readonly { id: string; order: number }[]) => [...list].sort((l, r) => l.order - r.order).map(c => c.id);
    expect(order(reorderCategories(categories, 'c3', 0))).toEqual(['c3', 'c1', 'c2']);
    expect(order(reorderCategories(categories, 'c1', 2))).toEqual(['c2', 'c3', 'c1']);
    expect(order(reorderCategories(categories, 'c1', 99))).toEqual(['c2', 'c3', 'c1']);
    // Staying put still closes a gap in the numbers; already numbered, it changes nothing.
    expect(reorderCategories(categories, 'c2', 1).map(c => c.order)).toEqual([0, 1, 2]);
    const numbered = [{ id: 'c1', order: 0 }, { id: 'c2', order: 1 }];
    expect(reorderCategories(numbered, 'c1', 0)).toBe(numbered);
    expect(reorderCategories(numbered, 'missing', 0)).toBe(numbered);
  });

  test('the last-opened label', () => {
    const now = new Date(2026, 10, 23, 15, 0, 0).getTime();
    const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();
    expect(lastVisitedLabel(undefined, now)).toBe('');
    expect(lastVisitedLabel(at(2026, 10, 23, 0), now)).toBe('오늘');
    expect(lastVisitedLabel(at(2026, 10, 22, 23), now)).toBe('어제');
    expect(lastVisitedLabel(at(2026, 10, 19), now)).toBe('4일 전');
    expect(lastVisitedLabel(at(2026, 10, 2), now)).toBe('3주 전');
    expect(lastVisitedLabel(at(2026, 5, 1), now)).toBe(new Date(at(2026, 5, 1)).toLocaleDateString('ko-KR'));
  });

  test('the page wires the list: drags by pointer events, a category delete keeps its bookmarks, 미분류 is a choice', () => {
    const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
    const list = read('src/PortalBookmarkList.tsx');
    const page = read('src/PortalManager.tsx');
    expect(list).not.toMatch(/draggable|onDragStart|onDrop=/);
    expect(list).toContain("event.pointerType !== 'mouse'");
    expect(page).toContain('<PortalBookmarkList');
    expect(page).toContain("items: data.items.map(i => i.category === id ? { ...i, category: '' } : i)");
    expect(page).toContain('<option value="">미분류</option>');
    expect(page).toContain('categoryForNewBookmark(defaultCat ?? selectedCat, new Set(data.categories.map(category => category.id)))');
  });
});
