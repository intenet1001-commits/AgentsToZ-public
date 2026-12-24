import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {ChevronDown} from 'lucide-react';
import {OMHER_AGENT_LABEL, type OmherAgent} from './externalProviderApps';

/**
 * The 「omher 앱」 button with a small caret beside it (the HermesVariantSplit pattern, src/HermesVariantSplit.tsx). The
 * button opens the folder's existing terminal or starts oh-my-hermes. The caret offers the individual agents in omher.
 * Picking one opens that agent's live terminal of the exact folder
 * right away; when none exists yet, AgentsToZ makes it in omher (src/omherNewTerminal.ts) and opens it, and only what
 * it cannot do safely falls back to the folder dialog's steps. The plain button continues to reopen existing terminals.
 */
export function OmherAgentSplit({testId, worktreePath, title, style, className, agents, children, onOpen}: {
  testId: string;
  worktreePath?: string;
  title: string;
  style?: CSSProperties;
  className?: string;
  /** The agents this person shows (agentShown); none hides the caret and leaves the plain button. */
  agents: readonly OmherAgent[];
  children: ReactNode;
  onOpen(agent?: OmherAgent): unknown;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement | null>(null), caret = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({preventScroll: true});
    const outside = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); caret.current?.focus(); } };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  const plain = <button type="button" data-testid={testId} data-worktree-path={worktreePath} title={title} className={className}
    style={agents.length ? {...style, borderTopRightRadius: 0, borderBottomRightRadius: 0} : style}
    onClick={event => { event.stopPropagation(); onOpen(); }}>{children}</button>;
  if (!agents.length) return plain;
  return <span ref={wrap} data-omher-agent-split={testId} style={{position: 'relative', display: 'inline-flex', alignItems: 'stretch', gap: 0}}>
    {plain}
    <button type="button" ref={caret} data-testid={`${testId}-agent`} aria-haspopup="menu" aria-expanded={open} className={className}
      aria-label="omher에서 열 AI 고르기" title="omher에서 열 터미널 선택"
      style={{...style, borderLeft: 'none', borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 3, paddingRight: 3}}
      onClick={event => { event.stopPropagation(); setOpen(value => !value); }}><ChevronDown style={{width: 8, height: 8}}/></button>
    {open && <div role="menu" aria-label="omher에서 열 AI" data-testid={`${testId}-agent-menu`} onClick={event => event.stopPropagation()}
      style={{position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 60, minWidth: 220, maxWidth: 300, padding: 4, borderRadius: 8,
        border: '1px solid var(--border-mild)', background: 'var(--bg-card)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.25)', display: 'flex', flexDirection: 'column', gap: 2}}>
      {agents.map(agent => <button key={agent} type="button" role="menuitem" data-testid={`${testId}-agent-${agent}`}
        onClick={() => { setOpen(false); onOpen(agent); }}
        style={{font: 'inherit', textAlign: 'left', padding: '6px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', background: 'transparent', color: 'var(--text-primary)'}}>
        <span style={{display: 'block', fontSize: 11, fontWeight: 600}}>{OMHER_AGENT_LABEL[agent]}</span>
        <span style={{display: 'block', fontSize: 10, color: 'var(--text-secondary)', lineHeight: 1.45, wordBreak: 'keep-all', overflowWrap: 'break-word'}}>
          omher의 {OMHER_AGENT_LABEL[agent]} 터미널로 이 폴더 열기</span>
      </button>)}
    </div>}
  </span>;
}
