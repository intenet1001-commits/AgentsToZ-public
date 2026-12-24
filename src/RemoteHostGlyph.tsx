import {useEffect, useState} from 'react';
import {Computer, Laptop, Monitor, PcCase, Server} from 'lucide-react';
import {HOST_GLYPH_LABEL, linkDuration, type HostGlyph, type HostLinkView} from './remoteHostLink';

/**
 * The Mac's device glyph and its link chip (src/remoteHostLink.ts). Both draw only what the page already measured; neither
 * asks the Mac anything. Colours are tokens (src/remote-control-portal.css `.remote-host-link`).
 */
const GLYPHS = {laptop: Laptop, desktop: Monitor, compact: Server, pc: PcCase, computer: Computer} as const;

export function HostGlyphIcon({glyph, className = ''}: {glyph: HostGlyph; className?: string}) {
  const Icon = GLYPHS[glyph];
  return <Icon aria-hidden="true" className={`remote-host-glyph ${className}`.trim()} data-glyph={glyph} data-testid="remote-host-glyph"/>;
}
export const hostGlyphWord = (glyph: HostGlyph) => HOST_GLYPH_LABEL[glyph];

/** `bare`: only the figure (「4.1초」) where a Mac's name must keep its room (the Workroom tab's Mac tabs); the title still
 *  says what it is. */
export function HostLinkChip({view, testId, compact = false, bare = false}: {view: HostLinkView; testId: string; compact?: boolean; bare?: boolean}) {
  const figure = bare && view.macMs !== null ? linkDuration(view.macMs) : view.short;
  return <span className={`remote-host-link${compact ? ' remote-host-link--compact' : ''}`} data-testid={testId} data-quality={view.quality}
    data-path={view.path} data-mac-ms={view.macMs ?? undefined} title={view.detail}>
    <span className="remote-host-link-bar" aria-hidden="true"/>{figure}
  </span>;
}

/**
 * Ages (「12초 전」) move with time even when nothing else re-renders the page. A local clock only: no request. Paused while the
 * page is hidden.
 */
export function useLinkClock(intervalMs = 10_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()); };
    const timer = setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [intervalMs]);
  return now;
}
