import React, {useState, type ReactNode, type Ref} from 'react';
import './DetailFold.css';

/**
 * One folded row in the project detail: a title, the state in one line, and only what needs attention
 * (2026-11-06, user: 「프로젝트 상단영역에 전반적으로 접어두기해도 될것들이 많은거같은데」; principles in
 * docs/research/2026-11-06-herdr-design-study.md). Setup sections start folded so the work controls — run,
 * preview, AI work — reach the first screen instead of sitting ~1,400px down.
 *
 * Each viewer's open/closed choice is remembered per section, in this browser only. Storage can be missing
 * (private window, blocked site data); then every section simply starts folded.
 */
const STORAGE_PREFIX = 'agentstoz-detail-fold:';

export function readDetailFoldOpen(id: string): boolean {
  try { return localStorage.getItem(STORAGE_PREFIX + id) === 'open'; } catch { return false; }
}

function rememberDetailFold(id: string, open: boolean): void {
  try {
    if (open) localStorage.setItem(STORAGE_PREFIX + id, 'open');
    else localStorage.removeItem(STORAGE_PREFIX + id);
  } catch { /* a per-viewer convenience; the section still works without it */ }
}

export function DetailFold({id, title, summary, attention, testId, className, ariaLabel, rootRef, onClick, children}: {
  /** Storage key of the remembered state — one per kind of section, not per project. */
  id: string;
  title: ReactNode;
  /** The state in one line, readable without opening (values, counts). */
  summary?: ReactNode;
  /** Only what needs the person's action; shown in the warning colour. Empty means nothing to do. */
  attention?: ReactNode;
  testId?: string;
  className?: string;
  ariaLabel?: string;
  rootRef?: Ref<HTMLDetailsElement>;
  onClick?: (event: React.MouseEvent<HTMLDetailsElement>) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => readDetailFoldOpen(id));
  return <details
    ref={rootRef}
    className={className ? `detail-fold ${className}` : 'detail-fold'}
    data-testid={testId}
    aria-label={ariaLabel}
    open={open}
    onClick={onClick}
    // React passes a nested <details>' toggle up the tree too; only this element's own state counts.
    onToggle={event => {
      const next = event.currentTarget.open;
      if (next === open) return;
      setOpen(next);
      rememberDetailFold(id, next);
    }}
  >
    <summary data-testid={testId ? `${testId}-toggle` : undefined}>
      <span className="detail-fold-title">{title}</span>
      {summary != null && summary !== '' && <span className="detail-fold-summary">{summary}</span>}
      {attention != null && attention !== '' && <span className="detail-fold-attention">{attention}</span>}
    </summary>
    {children}
  </details>;
}
