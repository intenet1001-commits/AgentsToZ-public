import React, {useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode} from 'react';
import {MoreHorizontal} from 'lucide-react';

/**
 * The desktop Workroom header's one 「⋯」 (ux-a, 2026-12-01). The header keeps the session title, its status dot,
 * 「다시 시작」 and this button; 워크룸 설정, the font size, 팀 작전, 미처리 업무 조회, 예약 관리, 새 창으로 분리 and
 * 세션 종료 live in this menu. It follows the browser toolbar's menu (workroom-browser-menu): focus moves to the first
 * item on open, ↑/↓/Home/End move, Esc closes and returns focus to 「⋯」, Tab or a press outside closes it.
 *
 * The moved controls keep their own test ids. A press on an item closes the menu unless the item is marked
 * `data-keep-open` (the font size steps, the settings disclosure).
 */
const ITEMS = '[role^=menuitem]:not(:disabled), button:not(:disabled):not([tabindex="-1"]), summary';

export function WorkroomHeaderMenu({children, label = '더 보기', icon, title = '세션 도구 · 글자 크기 · 설정', testId = 'workroom-header-menu'}: {
  children: ReactNode; label?: string;
  /** Another small menu of the same kind (「세션 카드」): its own icon, tooltip and test id. */
  icon?: ReactNode; title?: string; testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), id = useId();
  const items = () => [...(list.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])].filter(el => el.getClientRects().length > 0);
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => items()[0]?.focus());
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (list.current?.contains(target) || button.current?.contains(target)) return;
      // A dialog an item opened (a confirm, a popover in the body) is not "outside".
      if (target instanceof Element && target.closest('dialog[open]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const close = (refocus: boolean) => { setOpen(false); if (refocus) button.current?.focus({preventScroll: true}); };
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const all = items(), at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => { event.preventDefault(); all[(to + all.length) % all.length]?.focus(); };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at < 0 ? all.length - 1 : at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(all.length - 1);
    else if (event.key === 'Escape') {
      // An open settings disclosure inside closes first.
      const details = list.current?.querySelector<HTMLDetailsElement>('details[open]');
      event.preventDefault(); event.stopPropagation();
      if (details) { details.open = false; details.querySelector('summary')?.focus(); return; }
      close(true);
    } else if (event.key === 'Tab') setOpen(false);
  };
  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const item = (event.target as Element).closest('[role^=menuitem], button');
    if (!item || item.closest('[data-keep-open]') || item.closest('details')) return;
    close(true);
  };
  return <div className="workroom-header-menu">
    <button ref={button} type="button" className="ai-terminal-btn ai-terminal-btn--icon workroom-header-menu-toggle" data-testid={testId}
      aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(value => !value)}>{icon ?? <MoreHorizontal size={16} aria-hidden="true"/>}</button>
    {open && <div ref={list} id={id} className="workroom-header-menu-list" role="menu" aria-label={label} data-workroom-local-escape=""
      onKeyDown={onKey} onClick={onClick}>{children}</div>}
  </div>;
}

/** A plain item of the header menu. */
export function WorkroomHeaderMenuItem({children, testId, disabled, onSelect, title, keepOpen, danger, pressed}: {
  children: ReactNode; testId?: string; disabled?: boolean; onSelect: () => void; title?: string; keepOpen?: boolean; danger?: boolean; pressed?: boolean;
}) {
  return <button type="button" role="menuitem" className={`workroom-header-menu-item${danger ? ' workroom-header-menu-item--danger' : ''}`}
    data-testid={testId} disabled={disabled} title={title} data-keep-open={keepOpen ? '' : undefined}
    aria-pressed={pressed} onClick={onSelect}>{children}</button>;
}
