import {useRef, useState} from 'react';
import {RotateCcw} from 'lucide-react';
import {confirmAction} from './confirmAction';
import {confirmThenRestartDesktopApp, type DesktopAppRestartOutcome, type StaleDesktopApp} from './desktopAppFreshness';

/**
 * 「Codex 앱이 11월 4일부터 켜져 있어 …」 and its 「Codex 앱 다시 시작」. The button never runs by itself: it asks first
 * (src/confirmAction.ts — only an explicit yes proceeds) and then sends one request; an answer that never arrives is
 * reported as unknown and not retried. Mounting reads nothing and starts nothing.
 */
export function DesktopAppFreshnessNotice({stale, testId, restart, confirm = confirmAction, onSettled, compact = false}: {
  stale: StaleDesktopApp;
  testId: string;
  restart(stale: StaleDesktopApp): Promise<DesktopAppRestartOutcome>;
  confirm?(message: string): Promise<boolean>;
  onSettled?(outcome: DesktopAppRestartOutcome): void;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<DesktopAppRestartOutcome | null>(null);
  const inFlight = useRef(false);
  const press = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const result = await confirmThenRestartDesktopApp(stale, confirm, async target => { setBusy(true); setOutcome(null); return restart(target); });
      if (!result) return; // declined: nothing was sent
      setOutcome(result);
      onSettled?.(result);
    } finally { inFlight.current = false; setBusy(false); }
  };
  const tone = outcome?.status === 'failed' ? 'var(--danger)' : outcome?.status === 'unknown' ? 'var(--warn)' : 'var(--text-secondary)';
  return <div data-testid={testId} data-stale-agent={stale.agent} style={{marginTop: compact ? 8 : 10, padding: '9px 11px', borderRadius: 8,
    border: '1px solid rgb(var(--warn-rgb) / 0.32)', background: 'rgb(var(--warn-rgb) / 0.07)', fontSize: 12, lineHeight: 1.6, color: 'var(--text-primary)'}}>
    <p role="status" data-testid={`${testId}-text`} style={{margin: 0}}>{stale.notice}</p>
    {stale.restartable
      ? <button type="button" data-testid={`${testId}-restart`} disabled={busy} onClick={() => void press()}
          style={{font: 'inherit', fontSize: 13, minHeight: 44, marginTop: 8, padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border-mild)',
            background: 'var(--bg-card)', color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 7, cursor: busy ? 'default' : 'pointer'}}>
          <RotateCcw size={14}/>{busy ? `${stale.label} 다시 시작 중…` : `${stale.label} 다시 시작`}
        </button>
      : <p data-testid={`${testId}-manual`} style={{margin: '6px 0 0', color: 'var(--text-secondary)'}}>{stale.label}이 여러 개 켜져 있어 자동으로 다시 시작하지 않습니다. 앱에서 직접 종료한 뒤 다시 여세요.</p>}
    {outcome && <p role={outcome.status === 'failed' ? 'alert' : 'status'} data-testid={`${testId}-result`} data-restart-status={outcome.status}
      style={{margin: '6px 0 0', color: tone}}>{outcome.message}</p>}
  </div>;
}
