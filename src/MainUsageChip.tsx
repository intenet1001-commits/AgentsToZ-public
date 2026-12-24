import './MainUsageChip.css';
import {useEffect, useState} from 'react';
import {useWeeklyUsageStatus} from './weeklyUsageStatusClient';
import {usageChipView} from './weeklyUsageChipModel';

/**
 * 「Claude 67% · Codex 41% 남음」 at the right end of the main window's top bar (desktop plan #6). A press opens the AI 사용량
 * panel (the App's `onOpen`), which stays lazily loaded — this file must not import it (tests/lazy-panel-loading.test.ts).
 * The tooltip (TitleTipHost draws `title`) lists every bucket and when it resets.
 *
 * It sits in the top bar's flow rather than floating over the window's bottom corner: that corner already holds the
 * toasts, the 「아젠투지 호출 열기」 button, the save notices and the Workroom footer's 「세션 종료」. The sidebar was tried
 * first and left the project list 1px above its 190px floor (tests/projects-tab-ui.e2e.mjs).
 */
export function MainUsageChip({narrow, onOpen}: {narrow: boolean; onOpen: () => void}) {
  const status = useWeeklyUsageStatus(true);
  // The ages (「3분 전」) move on with the clock between reads.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); }, [status]);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 30_000);
    return () => clearInterval(timer);
  }, []);
  const view = usageChipView(status.items, status.failed, now);
  const text = view.state === 'ready' && narrow ? view.narrowText : view.text;
  return (
    <button type="button" className="main-usage-chip" data-testid="main-usage-chip" data-state={view.state} data-level={view.level ?? 'none'}
      title={view.title} aria-label={`주간 사용량: ${view.state === 'ready' ? view.text : text}. AI 사용량 열기`} onClick={onOpen}>
      <span className="main-usage-chip__dot" aria-hidden="true" />
      <span className="main-usage-chip__text">{text}</span>
    </button>
  );
}
