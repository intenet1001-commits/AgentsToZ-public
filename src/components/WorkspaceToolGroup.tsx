import {useId, useState, type ReactNode} from 'react';
import {ChevronDown} from 'lucide-react';
import {useWorkspaceToolsOpen} from './WorkspaceTools';

/** Keep ordinary actions mounted and defer status readers until both disclosures are visible. */
export function WorkspaceToolGroup({id, title, description, attention, whenOpen, children}: {
  id: string;
  title: string;
  description: string;
  attention?: {count: number; title: string};
  whenOpen?: ReactNode;
  children: ReactNode;
}) {
  const labelId = useId();
  const descriptionId = useId();
  const toolsOpen = useWorkspaceToolsOpen();
  const [open, setOpen] = useState(false);

  return <details className="workspace-tool-group" data-testid={`workspace-tools-${id}`} onToggle={event => {
    if (event.target !== event.currentTarget) return;
    const group = event.currentTarget;
    setOpen(group.open);
    if (!group.open) return;
    const panel = group.closest<HTMLElement>('.workspace-tools-panel');
    if (!panel) return;
    const groupBox = group.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    if (groupBox.bottom > panelBox.bottom) {
      // Scroll the panel only. scrollIntoView also scrolls every overflow:hidden ancestor, and it moved the whole
      // fixed app shell up, leaving an empty floor at the bottom of the window (build 4579).
      const scale = panelBox.height / panel.offsetHeight || 1;
      panel.scrollTop += (groupBox.top - panelBox.top) / scale - panel.clientTop;
    }
  }}>
    <summary aria-labelledby={labelId} aria-describedby={descriptionId}>
      <span className="workspace-tool-group__title" id={labelId}>{title}</span>
      <span className="workspace-tool-group__description" id={descriptionId}>
        {description}
        {attention && <span className="sr-only"> {attention.title}</span>}
      </span>
      {attention && <span className="workspace-tools-attention" aria-hidden="true" title={attention.title}>{attention.count}</span>}
      <ChevronDown className="workspace-tool-group__chevron" aria-hidden="true" />
    </summary>
    <div className="workspace-tool-group__actions">
      {toolsOpen && open && whenOpen}
      {children}
    </div>
  </details>;
}
