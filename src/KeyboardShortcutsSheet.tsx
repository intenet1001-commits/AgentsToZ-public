import {useEffect, useRef} from 'react';
import {X as XIcon} from 'lucide-react';
import {restoreDialogFocus} from './dialogFocus';
import {acceleratorKeys, keyboardShortcutGroups} from './keyboardShortcuts';

/**
 * 「단축키」 sheet (src/keyboardShortcuts.ts). Opened by 「?」 or 도구 › 단축키. Escape is handled by the App's dialog
 * chain like the other tool dialogs; a press on the scrim or the close button also closes it.
 * `globalShortcut` is the app-wide 「앱 열기」 key (desktop app only); 「바꾸기」 opens its existing recorder.
 */
type Props = {
  mac: boolean;
  globalShortcut?: string;
  onChangeGlobalShortcut?: () => void;
  onClose: () => void;
};

const keycap = 'inline-flex min-w-[22px] items-center justify-center rounded-md border border-zinc-700/60 bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]';

function Keys({keys}: {keys: readonly string[]}) {
  return <span className="flex shrink-0 items-center gap-1" aria-label={keys.join(' ')}>{keys.map((key, index) => <kbd key={index} className={keycap}>{key}</kbd>)}</span>;
}

export function KeyboardShortcutsSheet({mac, globalShortcut, onChangeGlobalShortcut, onClose}: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus({preventScroll: true});
    return () => restoreDialogFocus(opener);
  }, []);
  const groups = keyboardShortcutGroups(mac);
  return (
    <div
      data-testid="keyboard-shortcuts-sheet"
      className="fixed inset-0 bg-[var(--dialog-scrim)] backdrop-blur-sm z-[9500] flex items-center justify-center p-4"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="keyboard-shortcuts-title"
        className="bg-[var(--bg-card)] rounded-xl border border-zinc-700/60 w-full max-w-md p-5 space-y-4 shadow-[var(--dialog-shadow)] max-h-[calc(var(--ui-viewport-height,100dvh)-32px)] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <h3 id="keyboard-shortcuts-title" className="text-[var(--text-primary)] font-semibold text-sm">단축키</h3>
          <button ref={closeRef} type="button" data-testid="keyboard-shortcuts-close" onClick={onClose}
            className="p-1 text-zinc-500 hover:text-[var(--text-primary)] rounded" aria-label="닫기">
            <XIcon className="w-4 h-4" />
          </button>
        </div>
        {groups.map(group => (
          <section key={group.id} aria-labelledby={`keyboard-shortcuts-${group.id}`} className="space-y-1.5">
            <h4 id={`keyboard-shortcuts-${group.id}`} className="text-xs font-semibold text-[var(--text-secondary)]">
              {group.title}{group.note && <span className="ml-1.5 font-normal text-zinc-500">{group.note}</span>}
            </h4>
            <ul className="space-y-1">
              {group.rows.map(row => (
                <li key={row.id} data-testid={`keyboard-shortcut-${group.id}-${row.id}`} className="flex items-center justify-between gap-3 text-xs text-[var(--text-primary)]">
                  <span className="min-w-0">{row.label}</span>
                  <Keys keys={row.keys} />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {globalShortcut && (
          <section aria-labelledby="keyboard-shortcuts-global" className="space-y-1.5">
            <h4 id="keyboard-shortcuts-global" className="text-xs font-semibold text-[var(--text-secondary)]">
              앱 열기<span className="ml-1.5 font-normal text-zinc-500">다른 앱을 쓰는 중에도</span>
            </h4>
            <div className="flex items-center justify-between gap-3 text-xs text-[var(--text-primary)]">
              <Keys keys={acceleratorKeys(globalShortcut, mac)} />
              {onChangeGlobalShortcut && (
                <button type="button" data-testid="keyboard-shortcuts-change-global" onClick={onChangeGlobalShortcut}
                  className="px-2.5 py-1 text-xs text-[var(--text-secondary)] border border-zinc-700/60 rounded-md hover:text-[var(--text-primary)]">
                  바꾸기
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
