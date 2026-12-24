import {useState} from 'react';
import {useWorkroomBrowserPlacement, writeWorkroomBrowserPlacement, WORKROOM_BROWSER_PLACEMENTS, type WorkroomBrowserPlacement} from './workroomBrowserPlacement';

const LABEL: Record<WorkroomBrowserPlacement, string> = {embedded: '앱 안에', window: '별도 창'};

/**
 * 「브라우저 열기」 in 앱 설정 (2026-11-10; moved from 아젠투지 설정 2026-11-13): one select, saved on change, read at once by every window of this Mac
 * (src/workroomBrowserPlacement.ts). Without a choice the browser opens inside the app, as it always has.
 */
export function WorkroomBrowserPlacementSetting({buttonClass}: {buttonClass: string}) {
  const current = useWorkroomBrowserPlacement();
  const [error, setError] = useState('');
  const choose = (value: string) => {
    try { writeWorkroomBrowserPlacement(value as WorkroomBrowserPlacement); setError(''); }
    catch { setError('저장하지 못했습니다. 다시 골라 주세요.'); }
  };
  return <section className="mt-4 rounded-xl border border-[var(--line)] p-3" data-testid="workroom-browser-placement-setting" aria-labelledby="workroom-browser-placement-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id="workroom-browser-placement-title" className="font-bold">브라우저 열기</h3>
      <select aria-label="브라우저 열기" data-testid="workroom-browser-placement-select" className={buttonClass} value={current} onChange={event => choose(event.target.value)}>
        {WORKROOM_BROWSER_PLACEMENTS.map(value => <option key={value} value={value}>{LABEL[value]}</option>)}
      </select>
    </div>
    <p className="mt-1 text-xs text-[var(--ink-3)]">별도 창을 고르면 사이드바 「브라우저」와 워크룸의 브라우저가 크기를 기억하는 자기 창에서 열립니다. 이미 연 페이지는 지금 창에 그대로 있습니다.</p>
    {error && <p className="mt-1 text-xs" role="alert">{error}</p>}
  </section>;
}
