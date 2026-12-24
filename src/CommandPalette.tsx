import './CommandPalette.css';
import {useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {X as XIcon} from 'lucide-react';
import {restoreDialogFocus} from './dialogFocus';
import {IncrementalListMore, useIncrementalRender} from './components/IncrementalListMore';
import {
  EXTRA_ACTIONS, PALETTE_TAB_LABELS, buildPaletteRows, folderTail, movePaletteIndex, paletteActiveIndex, paletteEmptyText, paletteRowDisabledReason,
  paletteTabs, resolvePaletteActions,
  type CommandPaletteExtensions, type PaletteActionId, type PaletteActionStates, type PaletteProject, type PaletteRow, type PaletteTab,
} from './commandPaletteModel';

/**
 * 「찾기」 — the main window's command palette (desktop plan #3). ⌘K on a Mac or the sidebar's 「찾기」 button opens it;
 * the App mounts it lazily. Escape is the App's dialog chain (like the shortcut sheet); a press on the scrim or 닫기
 * also closes it, and focus goes back where it was. Running a row closes the palette first, then runs it, so the next
 * screen (a dialog, a tab) gets the focus instead.
 *
 * It sends nothing by itself. Projects and actions are the App's; sessions only come through `extensions.sessions`
 * (src/commandPaletteModel.ts), and opening one goes through that source, never straight to a remote Mac.
 */
type Props = {
  mac: boolean;
  projects: readonly PaletteProject[];
  /** The App's built-in actions; an action left out is not listed. */
  actions: PaletteActionStates;
  /** Enter on a project selects it in 「프로젝트·폴더」; ⌥Enter starts a new work session there. */
  onProject: (project: PaletteProject, alt: boolean) => void;
  onAction: (id: PaletteActionId) => void;
  extensions?: CommandPaletteExtensions;
  onClose: () => void;
};

const GROUP_LABELS: Record<PaletteRow['kind'] | 'past', string> = {project: '프로젝트', session: '실행 중인 세션', action: '동작', past: '지난 대화'};
const groupOf = (row: PaletteRow) => (row.kind === 'session' && row.session.kind === 'past' ? 'past' : row.kind);

export function CommandPalette({mac, projects, actions, onProject, onAction, extensions, onClose}: Props) {
  const base = useId().replace(/:/g, '');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const ran = useRef(false);
  const [query, setQuery] = useState('');
  const sessions = extensions?.sessions;
  const tabs = paletteTabs(!!sessions);
  const [tab, setTab] = useState<PaletteTab>('all');
  // The highlight is pinned to a row key, not an index: streamed sessions or a page of saved conversations can change
  // the rows above it, and Enter must still run the row the person was looking at (paletteActiveIndex).
  const [pin, setPin] = useState<{key: string | null; index: number; reset: string}>({key: null, index: 0, reset: ''});

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus({preventScroll: true});
    // Closed without running anything: focus goes back. A run hands it to the next screen instead.
    return () => { if (!ran.current) restoreDialogFocus(opener); };
  }, []);

  const resolvedActions = useMemo(() => {
    const states: PaletteActionStates = {...actions};
    for (const id of EXTRA_ACTIONS) {
      const extra = extensions?.actions?.[id];
      if (extra) states[id] = {disabledReason: extra.disabledReason ?? null};
      else delete states[id];
    }
    return resolvePaletteActions(states);
  }, [actions, extensions?.actions]);

  const rows = useMemo(
    () => buildPaletteRows({tab, query, projects, actions: resolvedActions, sessions: sessions?.items}),
    [tab, query, projects, resolvedActions, sessions?.items],
  );
  const resetKey = `${tab}\u0000${query}`;
  const {limit, hasMore, showMore} = useIncrementalRender(rows.length, resetKey);
  const shown = rows.slice(0, limit);
  const rowKeys = useMemo(() => rows.map(row => row.key), [rows]);
  // A new tab or query starts at the top; within one, the pinned row keeps the highlight wherever it moves.
  const current = pin.reset === resetKey ? pin : {key: null, index: 0, reset: resetKey};
  const active = paletteActiveIndex(rowKeys, current.key, current.index, shown.length);
  const activeKey = active >= 0 ? rowKeys[active] ?? null : null;
  const setActive = (index: number) => setPin({key: rowKeys[index] ?? null, index, reset: resetKey});

  // The highlighted row's key is the pin from here on (also when the pinned row left and a neighbour took its place).
  useEffect(() => {
    setPin(previous => previous.reset === resetKey && previous.key === activeKey && previous.index === active
      ? previous : {key: activeKey, index: active, reset: resetKey});
  }, [activeKey, active, resetKey]);
  useEffect(() => { sessions?.demand?.({tab, query}); }, [sessions, tab, query]);
  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${base}-option-${active}`)?.scrollIntoView({block: 'nearest'});
  }, [active, base]);

  const run = (row: PaletteRow | undefined, alt: boolean) => {
    if (!row || paletteRowDisabledReason(row)) return;
    ran.current = true;
    onClose();
    // After the palette is gone, so a dialog the row opens is not covered by it.
    setTimeout(() => {
      if (row.kind === 'project') onProject(row.project, alt);
      else if (row.kind === 'session') sessions?.activate(row.session, alt);
      else {
        const extra = (EXTRA_ACTIONS as readonly string[]).includes(row.action.id) ? extensions?.actions?.[row.action.id as typeof EXTRA_ACTIONS[number]] : undefined;
        if (extra) extra.run(); else onAction(row.action.id);
      }
    }, 0);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      if (delta > 0 && active === shown.length - 1 && hasMore) { showMore(); setActive(active + 1); return; }
      setActive(movePaletteIndex(active, delta, shown.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(shown[active], event.altKey);
    } else if (mac && event.metaKey && event.code === 'KeyK') {
      event.preventDefault();
      onClose();
    }
  };

  const activeRow = shown[active];
  const activeReason = activeRow ? paletteRowDisabledReason(activeRow) : null;
  const alt = mac ? '⌥' : 'Alt+';
  return (
    <div data-testid="command-palette" className="command-palette-scrim"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={`${base}-title`} className="command-palette">
        <div className="command-palette__head">
          <h3 id={`${base}-title`}>찾기</h3>
          <button type="button" data-testid="command-palette-close" className="command-palette__close" aria-label="닫기" onClick={onClose}>
            <XIcon className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <input ref={inputRef} data-testid="command-palette-input" className="command-palette__input" type="text" value={query}
          placeholder="프로젝트, 세션, 동작 찾기" autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={`${base}-list`}
          aria-activedescendant={active >= 0 && activeRow ? `${base}-option-${active}` : undefined}
          onChange={event => setQuery(event.target.value)} onKeyDown={onKeyDown} />
        <div role="tablist" aria-label="찾을 범위" className="command-palette__tabs">
          {tabs.map(item => (
            <button key={item} type="button" role="tab" data-testid={`command-palette-tab-${item}`} aria-selected={tab === item}
              onClick={() => { setTab(item); inputRef.current?.focus({preventScroll: true}); }}>
              {PALETTE_TAB_LABELS[item]}
            </button>
          ))}
        </div>
        <ul ref={listRef} id={`${base}-list`} role="listbox" aria-label="찾은 항목" className="command-palette__list">
          {shown.map((row, index) => {
            const group = groupOf(row);
            const header = tab === 'all' && (index === 0 || groupOf(shown[index - 1]!) !== group);
            const reason = paletteRowDisabledReason(row);
            return [
              header ? <li key={`${row.key}:group`} role="presentation" className="command-palette__group">{GROUP_LABELS[group]}</li> : null,
              <li key={row.key} id={`${base}-option-${index}`} role="option" aria-selected={index === active} aria-disabled={reason ? true : undefined}
                data-testid="command-palette-row" data-kind={row.kind} data-key={row.key} className="command-palette__row"
                onMouseMove={() => { if (index !== active) setActive(index); }}
                onMouseDown={event => event.preventDefault()}
                onClick={event => run(row, event.altKey)}>
                <PaletteRowBody row={row} reason={reason} />
              </li>,
            ];
          })}
          {!rows.length && <li role="presentation" className="command-palette__empty" data-testid="command-palette-empty">{paletteEmptyText(tab, query)}</li>}
        </ul>
        <IncrementalListMore shown={shown.length} total={rows.length} onMore={showMore} testId="command-palette-more" />
        {/* The notes describe session rows: under 「프로젝트」·「동작」 they would explain rows that are not on screen. */}
        {(tab === 'all' || tab === 'sessions') && sessions?.notes?.length ? <ul className="command-palette__notes" data-testid="command-palette-notes">{sessions.notes.map(note => <li key={note}>{note}</li>)}</ul> : null}
        <p className="command-palette__hint" aria-live="polite">
          {activeReason ?? <>↑↓ 이동 · Enter 열기{activeRow?.kind === 'project' ? ` · ${alt}Enter 이 프로젝트에서 새 작업 세션` : ''} · Esc 닫기</>}
        </p>
      </div>
    </div>
  );
}

function PaletteRowBody({row, reason}: {row: PaletteRow; reason: string | null}) {
  if (row.kind === 'project') {
    const {project} = row;
    const tail = folderTail(project.folderPath);
    return <>
      <span className="command-palette__dot" data-running={project.running ? 'true' : 'false'} aria-label={project.running ? '실행 중' : undefined} role={project.running ? 'img' : undefined} />
      <span className="command-palette__main">
        <span className="command-palette__title">{project.name}</span>
        <span className="command-palette__meta">{[project.category, tail].filter(Boolean).join(' · ')}</span>
      </span>
    </>;
  }
  if (row.kind === 'session') {
    const {session} = row;
    return <>
      <span className="command-palette__dot" data-running={session.kind === 'live' && session.status === '실행 중' ? 'true' : 'false'} aria-hidden="true" />
      <span className="command-palette__main">
        <span className="command-palette__title">{session.title}</span>
        <span className="command-palette__meta">{[session.project, session.device, session.status].filter(Boolean).join(' · ')}</span>
      </span>
    </>;
  }
  return <>
    <span className="command-palette__dot command-palette__dot--action" aria-hidden="true" />
    <span className="command-palette__main">
      <span className="command-palette__title">{row.action.label}</span>
      <span className="command-palette__meta">{reason ?? row.action.hint}</span>
    </span>
  </>;
}
