import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookMarked, Check, ChevronDown, Folder, Inbox, Minus, MoreHorizontal, Pencil, Pin, Plus, Search, Settings, Star, Trash2, X } from 'lucide-react';

/**
 * The box drawn for a bookmark checkbox (2026-11-23). iOS drew the native one at the phone size as a large hollow square
 * (「구멍이 너무 커서 이상하다」); the real input stays on top, transparent, filling the 44px label — still the checkbox
 * for taps, keyboards and screen readers.
 */
const CheckBox = () => <span className="portal-bm-box" aria-hidden="true"><Check className="is-check" /><Minus className="is-dash" /></span>;
import { IncrementalListMore, useIncrementalRender } from './components/IncrementalListMore';
import {
  BOOKMARK_SORTS,
  PINNED_VIEW,
  UNCATEGORIZED_VIEW,
  bookmarkCounts,
  bookmarkInView,
  bookmarkMatches,
  lastVisitedLabel,
  sortBookmarks,
  type BookmarkListItem,
  type BookmarkSort,
} from './portalBookmarkListModel';

/**
 * The bookmarks page (2026-11-23 rebuild, rules in src/portalBookmarkListModel.ts). The tree on the left picks a view;
 * the list on the right is sorted, and its checkboxes select bookmarks for a change to all of them at once. With a
 * mouse, a bookmark row dragged onto the tree moves it (onto 「고정됨」: pins it), and a category dragged up or down
 * in the tree reorders the tree. Pointer events, not HTML5 drag: the app's webview does not deliver HTML5 drops.
 * The page owns saving: every change goes through the callbacks, which resolve to whether it was saved.
 */

export interface BookmarkRowItem extends BookmarkListItem {
  type: 'web' | 'folder';
  path?: string;
}

export interface BookmarkTreeCategory {
  id: string;
  name: string;
  /** The dot's colour class. */
  dot: string;
}

interface Props<T extends BookmarkRowItem> {
  items: readonly T[];
  /** In the tree's order. */
  categories: readonly BookmarkTreeCategory[];
  view: string;
  onView: (view: string) => void;
  search: string;
  /** `search` trimmed and lower-cased, possibly a step behind while typing. */
  query: string;
  onSearch: (search: string) => void;
  sort: BookmarkSort;
  onSort: (sort: BookmarkSort) => void;
  onOpen: (item: T) => void;
  onEdit: (item: T) => void;
  onAdd: () => void;
  onOpenBookmarkSettings?: () => void;
  onAddCategory: () => void;
  onDeleteCategory: (id: string) => void;
  onReorderCategory: (id: string, toIndex: number) => void;
  /** `category` `''` is 「미분류」. */
  onMove: (ids: string[], category: string) => Promise<boolean>;
  onPin: (ids: string[], pinned: boolean) => Promise<boolean>;
  /** The row's own delete has already been confirmed; a bulk delete asks first. */
  onDelete: (ids: string[], confirmed: boolean) => Promise<boolean>;
  /** After the search field: the other device's banner. */
  toolbarExtra?: React.ReactNode;
  /** The tree's end: sync time and history. */
  treeFooter?: React.ReactNode;
}

/** What a drag is over: a tree row's `data-bookmark-drop` value. */
type DropTarget = string | null;

interface ItemDrag { ids: string[]; label: string; x: number; y: number; over: DropTarget }
interface CategoryDrag { id: string; index: number; edge: 'before' | 'after' }

const DRAG_THRESHOLD = 5;

function dropTargetAt(x: number, y: number): DropTarget {
  const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-bookmark-drop]');
  return hit?.dataset.bookmarkDrop ?? null;
}

export function viewTitle(view: string, categories: readonly BookmarkTreeCategory[]): string {
  if (view === PINNED_VIEW) return '고정됨';
  if (view === UNCATEGORIZED_VIEW) return '미분류';
  return categories.find(category => category.id === view)?.name ?? '전체';
}

export function PortalBookmarkList<T extends BookmarkRowItem>(props: Props<T>) {
  const { items, categories, view, onView, search, query, onSearch, sort, onSort } = props;
  const categoryIds = useMemo(() => new Set(categories.map(category => category.id)), [categories]);
  const categoryById = useMemo(() => new Map(categories.map(category => [category.id, category])), [categories]);
  const counts = useMemo(() => bookmarkCounts(items, categoryIds), [items, categoryIds]);
  const shown = useMemo(
    () => sortBookmarks(items.filter(item => bookmarkInView(item, view, categoryIds) && bookmarkMatches(item, query)), sort),
    [items, view, categoryIds, query, sort],
  );
  const page = useIncrementalRender(shown.length, `${view}|${query}|${sort}`);
  const visibleRows = shown.slice(0, page.limit);

  // Selection: cleared when the view changes; only bookmarks still listed count, so a search never acts on hidden ones.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  // On a phone the checkboxes show only while choosing (the person, 2026-11-24: 「항상 노출될 필요는 없잖아」): 「선택」 in the
  // head turns them on, 「완료」 turns them off and drops the selection. A wide screen always shows them (CSS).
  const [selecting, setSelecting] = useState(false);
  useEffect(() => { setSelected(new Set()); setSelecting(false); }, [view]);
  const shownIds = useMemo(() => new Set(shown.map(item => item.id)), [shown]);
  const chosen = useMemo(() => [...selected].filter(id => shownIds.has(id)), [selected, shownIds]);
  const allChosen = shown.length > 0 && chosen.length === shown.length;
  const choosing = selecting || chosen.length > 0;
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => { if (selectAll.current) selectAll.current.indeterminate = chosen.length > 0 && !allChosen; }, [chosen.length, allChosen]);
  const [busy, setBusy] = useState(false);
  const [categoryToolsOpen, setCategoryToolsOpen] = useState(false);
  const categoryToolsId = useId();
  const toggle = (id: string, on: boolean) => setSelected(current => {
    const next = new Set(current);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const run = async (action: () => Promise<boolean>) => {
    if (busy) return;
    setBusy(true);
    try { if (await action()) setSelected(new Set()); } finally { setBusy(false); }
  };
  const moveTo = (ids: string[], target: string) => run(() => target === PINNED_VIEW
    ? props.onPin(ids, true)
    : props.onMove(ids, target === UNCATEGORIZED_VIEW ? '' : target));

  // ── Dragging a bookmark onto the tree ──────────────────────────────────────
  const [itemDrag, setItemDrag] = useState<ItemDrag | null>(null);
  const itemDragRef = useRef<ItemDrag | null>(null);
  const suppressClick = useRef(false);
  const startItemDrag = (event: React.PointerEvent<HTMLElement>, item: T) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || busy) return;
    if ((event.target as Element).closest('input,select,[data-no-drag]')) return;
    const startX = event.clientX, startY = event.clientY, row = event.currentTarget, pointerId = event.pointerId;
    const ids = selected.has(item.id) ? chosen : [item.id];
    const label = ids.length > 1 ? `북마크 ${ids.length}개` : item.name;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!itemDragRef.current && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
      if (!itemDragRef.current) try { row.setPointerCapture(pointerId); } catch { /* the row left the page */ }
      itemDragRef.current = { ids, label, x: e.clientX, y: e.clientY, over: dropTargetAt(e.clientX, e.clientY) };
      setItemDrag(itemDragRef.current);
    };
    const end = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof PointerEvent && e.pointerId !== pointerId) return;
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      cleanup();
      const drag = itemDragRef.current;
      itemDragRef.current = null;
      setItemDrag(null);
      if (!drag) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      if (e instanceof PointerEvent && e.type === 'pointerup' && drag.over && drag.over !== 'all') void moveTo(drag.ids, drag.over);
    };
    const cleanup = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      document.removeEventListener('keydown', end, true);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    document.addEventListener('keydown', end, true);
  };

  // ── Dragging a category up or down the tree ────────────────────────────────
  const [categoryDrag, setCategoryDrag] = useState<CategoryDrag | null>(null);
  const startCategoryDrag = (event: React.PointerEvent<HTMLElement>, id: string) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || categories.length < 2) return;
    if ((event.target as Element).closest('[data-no-drag]')) return;
    const startY = event.clientY, pointerId = event.pointerId, rowEl = event.currentTarget;
    let current: CategoryDrag | null = null;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!current && Math.abs(e.clientY - startY) < DRAG_THRESHOLD) return;
      if (!current) try { rowEl.setPointerCapture(pointerId); } catch { /* gone */ }
      const rows = [...document.querySelectorAll<HTMLElement>('.portal-bookmark-sidebar [data-category-row]')];
      let index = rows.length - 1, edge: 'before' | 'after' = 'after';
      for (const [i, r] of rows.entries()) {
        const box = r.getBoundingClientRect();
        if (e.clientY < box.top + box.height / 2) { index = i; edge = 'before'; break; }
      }
      current = { id, index, edge };
      setCategoryDrag(current);
    };
    const end = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof PointerEvent && e.pointerId !== pointerId) return;
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      document.removeEventListener('keydown', end, true);
      const drag = current;
      current = null;
      setCategoryDrag(null);
      if (!drag) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      if (!(e instanceof PointerEvent) || e.type !== 'pointerup') return;
      const from = categories.findIndex(category => category.id === drag.id);
      // The slot between rows, as an index in the list without the moved category.
      let to = drag.edge === 'before' ? drag.index : drag.index + 1;
      if (from < to) to -= 1;
      if (to !== from) props.onReorderCategory(drag.id, to);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    document.addEventListener('keydown', end, true);
  };
  const guardClick = (action: () => void) => (event: React.MouseEvent) => {
    if (suppressClick.current) { event.preventDefault(); return; }
    action();
  };

  const dropProps = (target: string) => ({
    'data-bookmark-drop': target,
    'data-drop-over': itemDrag?.over === target ? '' : undefined,
  });
  const treeButton = (target: string, icon: React.ReactNode, name: string, count: number, helpKey?: string) => (
    <button
      type="button"
      data-help-key={helpKey}
      data-testid={`portal-tree-${target === 'all' ? 'all' : target.slice(1)}`}
      {...(target === 'all' ? {} : dropProps(target))}
      onClick={() => onView(target)}
      aria-pressed={view === target}
      className={`portal-sidebar-category ${view === target ? 'is-active' : ''}`}
    >
      {icon}
      <span className="portal-sidebar-category__name">{name}</span>
      <span className="portal-sidebar-category__count">{count}</span>
    </button>
  );
  const chip = (target: string, icon: React.ReactNode, name: string, count: number) => (
    <button key={target} type="button" onClick={() => onView(target)} aria-pressed={view === target}
      className={`portal-category-chip ${view === target ? 'is-active' : ''}`}>
      {icon}{name} <span>{count}</span>
    </button>
  );
  const showCategory = view === 'all' || view === PINNED_VIEW || !!query;
  const title = viewTitle(view, categories);

  const categoryTabs = (
      <nav className="portal-category-tabs md:hidden" aria-label="북마크 카테고리">
        {chip('all', <BookMarked className="w-3 h-3" />, '전체', counts.all)}
        {chip(PINNED_VIEW, <Star className="w-3 h-3" />, '고정됨', counts.pinned)}
        {categories.map(category => chip(category.id, <span className={`portal-category-dot ${category.dot}`} />, category.name, counts.byCategory.get(category.id) ?? 0))}
        {chip(UNCATEGORIZED_VIEW, <Inbox className="w-3 h-3" />, '미분류', counts.uncategorized)}
        <button type="button" onClick={props.onAddCategory} className="portal-category-chip portal-category-chip--add">
          <Plus className="w-3 h-3" />카테고리
        </button>
      </nav>
  );

  return (
    <div className="portal-bookmarks__layout" data-dragging={itemDrag || categoryDrag ? '' : undefined}
      data-category-tools-open={categoryToolsOpen ? '' : undefined}>
      {!props.onOpenBookmarkSettings && (
        <div className="portal-bookmark-category-strip">
          {categoryTabs}
          <button type="button" className="portal-bookmark-manage-categories" aria-expanded={categoryToolsOpen}
            aria-controls={categoryToolsId} onClick={() => setCategoryToolsOpen(open => !open)}>
            카테고리 관리 <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <aside id={categoryToolsId} className="portal-bookmark-sidebar hidden md:flex" aria-label="북마크 카테고리">
        <p className="portal-bookmark-sidebar__label">카테고리</p>
        {treeButton('all', <BookMarked className="w-3 h-3 flex-shrink-0" />, '전체', counts.all, 'portal-sidebar-all')}
        {treeButton(PINNED_VIEW, <Star className="w-3 h-3 flex-shrink-0" />, '고정됨', counts.pinned)}
        {categories.map((category, index) => {
          const active = view === category.id;
          const reorder = categoryDrag && categoryDrag.index === index ? categoryDrag.edge : undefined;
          return (
            <div
              key={category.id}
              data-help-key="portal-sidebar-category"
              data-category-row={category.id}
              data-reorder={reorder}
              data-moving={categoryDrag?.id === category.id ? '' : undefined}
              {...dropProps(category.id)}
              onPointerDown={event => startCategoryDrag(event, category.id)}
              className={`portal-sidebar-category-row ${active ? 'is-active' : ''}`}
            >
              <button
                type="button"
                onClick={guardClick(() => onView(category.id))}
                onKeyDown={event => {
                  if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                  event.preventDefault();
                  props.onReorderCategory(category.id, index + (event.key === 'ArrowUp' ? -1 : 1));
                }}
                aria-pressed={active}
                title="끌어서 순서 바꾸기 · Alt+↑↓"
                className="portal-sidebar-category portal-sidebar-category--nested"
              >
                <span className={`portal-category-dot ${category.dot}`} />
                <span className="portal-sidebar-category__name">{category.name}</span>
                <span className="portal-sidebar-category__count">{counts.byCategory.get(category.id) ?? 0}</span>
              </button>
              <button
                type="button"
                data-no-drag=""
                aria-label={`${category.name} 카테고리 삭제`}
                title={`${category.name} 삭제 (북마크는 미분류로)`}
                onClick={() => props.onDeleteCategory(category.id)}
                className="portal-sidebar-category__delete"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
        {treeButton(UNCATEGORIZED_VIEW, <Inbox className="w-3 h-3 flex-shrink-0" />, '미분류', counts.uncategorized)}
        <button type="button" data-help-key="portal-add-category" onClick={props.onAddCategory} className="portal-sidebar-add-category">
          <Plus className="w-3 h-3" />카테고리 추가
        </button>
        {props.treeFooter}
      </aside>

      <div className="portal-bookmark-content">
        <div className="portal-bookmark-toolbar">
          <div className="portal-search-field">
            <Search className="w-3.5 h-3.5" />
            <input
              data-help-key="portal-search"
              type="text"
              aria-label="북마크 검색"
              placeholder={props.onOpenBookmarkSettings ? "북마크 검색" : "이름, 주소, 설명 검색"}
              value={search}
              onChange={event => onSearch(event.target.value)}
              className="portal-search-field__input"
            />
          </div>
          {!props.onOpenBookmarkSettings && props.toolbarExtra}
          <button type="button" data-help-key="portal-add-item" onClick={props.onAdd} className="portal-primary-button portal-primary-button--toolbar">
            <Plus className="w-4 h-4" aria-hidden="true" /><span>북마크 추가</span>
          </button>
          {props.onOpenBookmarkSettings && <button type="button" onClick={props.onOpenBookmarkSettings} className="portal-icon-button"
            aria-label="북마크 설정" title="북마크 설정"><Settings size={17} aria-hidden="true" /></button>}
        </div>
        {props.onOpenBookmarkSettings && <>
          {props.toolbarExtra}
          {categoryTabs}
        </>}

        {items.length > 0 && (
          <div className="portal-bm-head" data-selecting={choosing ? '' : undefined}>
            <label className="portal-bm-check portal-bm-check--all" title="보이는 북마크 모두 선택">
              <input
                ref={selectAll}
                type="checkbox"
                data-testid="portal-bm-select-all"
                aria-label="보이는 북마크 모두 선택"
                checked={allChosen}
                disabled={shown.length === 0}
                onChange={event => setSelected(event.target.checked ? new Set(shown.map(item => item.id)) : new Set())}
              />
              <CheckBox />
            </label>
            <h2 className="portal-bm-title">{query ? `“${search.trim()}” · ${title}` : title}</h2>
            <span className="portal-bm-count">{shown.length}개</span>
            <button type="button" className="portal-bm-select-toggle" data-testid="portal-bm-select-toggle" aria-pressed={choosing}
              onClick={() => { if (choosing) setSelected(new Set()); setSelecting(!choosing); }}>{choosing ? '완료' : '선택'}</button>
            <label className="portal-bm-sort">
              <span>정렬</span>
              <select data-testid="portal-bm-sort" aria-label="정렬" value={sort} onChange={event => onSort(event.target.value as BookmarkSort)}>
                {BOOKMARK_SORTS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
          </div>
        )}

        {chosen.length > 0 && (
          <div className="portal-bm-bulk" role="toolbar" aria-label="선택한 북마크" data-testid="portal-bm-bulk">
            <span className="portal-bm-bulk__count">{chosen.length}개 선택</span>
            <select
              data-testid="portal-bm-bulk-move"
              aria-label="선택한 북마크를 옮길 카테고리"
              value=""
              disabled={busy}
              onChange={event => { const target = event.target.value; if (target) void moveTo(chosen, target); }}
            >
              <option value="" disabled>카테고리로 옮기기…</option>
              {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
              <option value={UNCATEGORIZED_VIEW}>미분류</option>
            </select>
            <button type="button" disabled={busy} onClick={() => void run(() => props.onPin(chosen, true))}><Pin className="h-3.5 w-3.5" />고정</button>
            <button type="button" disabled={busy} onClick={() => void run(() => props.onPin(chosen, false))}>고정 해제</button>
            <button type="button" disabled={busy} className="is-danger" data-testid="portal-bm-bulk-delete" onClick={() => void run(() => props.onDelete(chosen, false))}>
              <Trash2 className="h-3.5 w-3.5" />삭제
            </button>
            <button type="button" className="portal-bm-bulk__clear" onClick={() => { setSelected(new Set()); setSelecting(false); }}>선택 해제</button>
          </div>
        )}

        {shown.length > 0 ? (
          <ul className="portal-bm-list" data-selecting={choosing ? '' : undefined} aria-label={`${title} 북마크`}>
            {visibleRows.map(item => (
              <BookmarkRow
                key={item.id}
                item={item}
                category={categoryById.get(item.category)}
                showCategory={showCategory}
                selected={selected.has(item.id)}
                dragging={!!itemDrag?.ids.includes(item.id)}
                onSelect={on => toggle(item.id, on)}
                onPointerDown={event => startItemDrag(event, item)}
                onOpen={() => { if (!suppressClick.current) props.onOpen(item); }}
                onEdit={() => props.onEdit(item)}
                onPin={() => void props.onPin([item.id], !item.pinned)}
                onDelete={() => void props.onDelete([item.id], true)}
              />
            ))}
          </ul>
        ) : (
          <EmptyView
            view={view}
            hasAny={items.length > 0}
            query={query}
            onAll={() => onView('all')}
            onClearSearch={() => onSearch('')}
            onAdd={props.onAdd}
          />
        )}
        <IncrementalListMore shown={page.limit} total={shown.length} onMore={page.showMore} testId="portal-bookmark-more" label="북마크 더 보기" />
      </div>

      {itemDrag && (
        <div className="portal-bm-ghost" style={{ left: itemDrag.x + 14, top: itemDrag.y + 10 }} aria-hidden>
          {itemDrag.over && itemDrag.over !== 'all'
            ? `${itemDrag.label} → ${itemDrag.over === PINNED_VIEW ? '고정' : itemDrag.over === UNCATEGORIZED_VIEW ? '미분류' : categoryById.get(itemDrag.over)?.name ?? ''}`
            : itemDrag.label}
        </div>
      )}
    </div>
  );
}

function BookmarkRow<T extends BookmarkRowItem>({ item, category, showCategory, selected, dragging, onSelect, onPointerDown, onOpen, onEdit, onPin, onDelete }: {
  item: T;
  category?: BookmarkTreeCategory;
  showCategory: boolean;
  selected: boolean;
  dragging: boolean;
  onSelect: (on: boolean) => void;
  onPointerDown: (event: React.PointerEvent<HTMLLIElement>) => void;
  onOpen: () => void;
  onEdit: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  // Two presses delete, as the cards did: the first turns the button red for three seconds.
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Narrow rows reserve room for the title by opening the actions on a separate line.
  const [actionsOpen, setActionsOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const visited = lastVisitedLabel(item.lastVisited);
  return (
    <li
      className="portal-bm-row"
      data-help-key="portal-item-card"
      data-help-passive=""
      data-bookmark-id={item.id}
      data-selected={selected ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-actions-open={actionsOpen ? '' : undefined}
      onPointerDown={onPointerDown}
    >
      <label className="portal-bm-check">
        <input type="checkbox" checked={selected} aria-label={`${item.name} 선택`} onChange={event => onSelect(event.target.checked)} />
        <CheckBox />
      </label>
      {/* No `title` inside the row: a hover tip there resolves to the row's guide key and covers the next rows. */}
      <button type="button" className="portal-bm-open" onClick={onOpen} aria-label={`${item.name} 열기`}>
        <FaviconBadge item={item} tint={category?.dot} />
        <span className="portal-bm-text">
          <span className="portal-bm-name">
            <span className="portal-bm-name-text">{item.name}</span>
            {item.pinned && <Star className="portal-bm-star" aria-label="고정됨" />}
          </span>
          <span className="portal-bm-url">{getDisplayUrl(item)}{item.description && <span className="portal-bm-note"> · {item.description}</span>}</span>
        </span>
      </button>
      {showCategory && (
        <span className="portal-bm-category">
          <span className={`portal-category-dot ${category?.dot ?? 'bg-zinc-500'}`} />
          <span>{category?.name ?? '미분류'}</span>
        </span>
      )}
      <span className="portal-bm-meta">
        {item.visitCount > 0 && <span className="portal-bm-visits" aria-label={`열어본 횟수 ${item.visitCount}회`}>{item.visitCount}회</span>}
        {visited && <span aria-label={`마지막으로 연 때 ${visited}`}>{visited}</span>}
      </span>
      <button type="button" className="portal-card-action portal-bm-more" data-no-drag="" aria-expanded={actionsOpen}
        aria-label={`${item.name} 작업 ${actionsOpen ? '닫기' : '보기'}`} onClick={() => setActionsOpen(open => !open)}>
        <MoreHorizontal className="h-4 w-4" />
      </button>
      <div role="group" aria-label={`${item.name} 북마크 작업`} className="portal-bm-actions" data-help-key="portal-item-actions" data-no-drag="">
        <button type="button" data-help-key="portal-pin-toggle" onClick={onPin} aria-pressed={item.pinned}
          title={item.pinned ? '고정 해제' : '고정'} aria-label={item.pinned ? `${item.name} 고정 해제` : `${item.name} 고정`}
          className={`portal-card-action ${item.pinned ? 'is-active' : ''}`}>
          <Pin className="h-3.5 w-3.5" /><span className="portal-bm-action-label">{item.pinned ? '고정 해제' : '고정'}</span>
        </button>
        <button type="button" data-help-key="menu-edit" onClick={onEdit} aria-label={`${item.name} 수정`} className="portal-card-action">
          <Pencil className="h-3.5 w-3.5" /><span className="portal-bm-action-label">수정</span>
        </button>
        <button
          type="button"
          data-help-key="menu-delete"
          onClick={() => {
            if (confirmDelete) { if (timer.current) clearTimeout(timer.current); onDelete(); return; }
            setConfirmDelete(true);
            timer.current = setTimeout(() => setConfirmDelete(false), 3000);
          }}
          title={confirmDelete ? '한 번 더 누르면 삭제됩니다' : '삭제'}
          aria-label={confirmDelete ? `${item.name} 삭제 확인` : `${item.name} 삭제`}
          className={`portal-card-action ${confirmDelete ? 'is-danger' : ''}`}
        >
          {confirmDelete ? '삭제?' : <><Trash2 className="h-3.5 w-3.5" /><span className="portal-bm-action-label">삭제</span></>}
        </button>
      </div>
    </li>
  );
}

function EmptyView({ view, hasAny, query, onAll, onClearSearch, onAdd }: {
  view: string;
  hasAny: boolean;
  query: string;
  onAll: () => void;
  onClearSearch: () => void;
  onAdd: () => void;
}) {
  if (!hasAny) {
    return <BookmarkEmptyState title="첫 북마크를 추가해보세요" description="자주 찾는 웹사이트를 카테고리별로 한곳에서 관리할 수 있습니다. 아젠투지브라우저의 별표(⌘D)로도 저장됩니다." actionLabel="첫 북마크 추가" onAction={onAdd} />;
  }
  if (query) {
    return view === 'all'
      ? <BookmarkEmptyState title="검색 결과가 없습니다" description="검색어를 줄여 보세요." actionLabel="검색어 지우기" onAction={onClearSearch} />
      : <BookmarkEmptyState title="이 카테고리에는 맞는 북마크가 없습니다" description="전체 북마크에서 같은 검색어로 찾아볼 수 있습니다." actionLabel="전체에서 찾기" onAction={onAll} />;
  }
  if (view === PINNED_VIEW) return <BookmarkEmptyState title="고정한 북마크가 없습니다" description="북마크의 핀을 누르거나 여기로 끌어다 놓으면 모입니다." actionLabel="전체 보기" onAction={onAll} />;
  if (view === UNCATEGORIZED_VIEW) return <BookmarkEmptyState title="미분류 북마크가 없습니다" description="카테고리 없이 저장한 북마크가 여기 모입니다." actionLabel="전체 보기" onAction={onAll} />;
  return <BookmarkEmptyState title="이 카테고리는 아직 비어 있습니다" description="북마크를 이 카테고리로 끌어다 놓거나, 선택해서 옮길 수 있습니다." actionLabel="북마크 추가" onAction={onAdd} />;
}

export function BookmarkEmptyState({ title, description, actionLabel, onAction }: {
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <div className="portal-bookmark-empty">
      <div className="portal-bookmark-empty__icon"><BookMarked className="h-5 w-5" /></div>
      <p className="portal-bookmark-empty__title">{title}</p>
      <p className="portal-bookmark-empty__description">{description}</p>
      <button type="button" onClick={onAction} className="portal-primary-button">
        <Plus className="h-4 w-4" />{actionLabel}
      </button>
    </div>
  );
}

export function getDisplayUrl(item: { type: 'web' | 'folder'; url?: string; path?: string }, maxLen = 48): string {
  const raw = item.type === 'web' ? (item.url || '') : (item.path || '');
  if (!raw) return '';
  if (raw.startsWith('/')) {
    if (raw.length <= maxLen) return raw;
    return raw.slice(0, 18) + '…' + raw.slice(-(maxLen - 19));
  }
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./, '');
    const pathPart = u.pathname === '/' ? '' : u.pathname;
    const full = host + pathPart;
    if (full.length <= maxLen) return full;
    return full.slice(0, maxLen - 1) + '…';
  } catch {
    return raw.length > maxLen ? raw.slice(0, maxLen - 1) + '…' : raw;
  }
}

/** A 30px tile: the site's favicon on a neutral tile, else the first letter (or a folder) on the category's colour. */
export function FaviconBadge({ item, tint }: { item: BookmarkRowItem; tint?: string }) {
  const [errored, setErrored] = useState(false);
  if (item.type !== 'web') {
    return (
      <div className={`portal-bookmark-card__icon ${tint ?? 'bg-zinc-500'}`}>
        <Folder style={{ width: 14, height: 14 }} />
      </div>
    );
  }
  let host = '';
  try { host = new URL(item.url || '').hostname; } catch { /* no favicon */ }
  if (host && !errored) {
    return (
      <div className="portal-bookmark-card__icon portal-bookmark-card__icon--favicon">
        <img
          src={`https://www.google.com/s2/favicons?domain=${host}&sz=64`}
          alt="" width={18} height={18}
          onError={() => setErrored(true)}
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }
  return (
    <div className={`portal-bookmark-card__icon ${tint ?? 'bg-zinc-500'}`}>
      {(item.name?.[0] || '?').toUpperCase()}
    </div>
  );
}
