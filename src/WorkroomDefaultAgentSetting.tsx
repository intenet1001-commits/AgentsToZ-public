import {useState} from 'react';
import {launchChoiceLabel, WORKROOM_LAUNCH_CHOICES} from './hermesVariants';
import {orderWorkroomLaunchChoices, useWorkroomDefaultChoice, writeWorkroomDefaultChoice} from './workroomDefaultAgent';

/**
 * 「워크룸 새 세션 AI」 in 앱 설정 (2026-11-08; moved from 아젠투지 설정 2026-11-13): one select, saved on change, applied at once to every open Workroom
 * on this Mac (src/workroomDefaultAgent.ts). Without a choice the Workroom opens Codex first, as it always has.
 */
export function WorkroomDefaultAgentSetting({buttonClass}: {buttonClass: string}) {
  const current = useWorkroomDefaultChoice();
  const [error, setError] = useState('');
  const shown = current ?? 'codex';
  const choose = (value: string) => {
    try { writeWorkroomDefaultChoice(value); setError(''); }
    catch { setError('저장하지 못했습니다. 다시 골라 주세요.'); }
  };
  return <section className="mt-4 rounded-xl border border-[var(--line)] p-3" data-testid="workroom-default-agent-setting" aria-labelledby="workroom-default-agent-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id="workroom-default-agent-title" className="font-bold">워크룸 새 세션 AI</h3>
      <select aria-label="워크룸 새 세션 AI" data-testid="workroom-default-agent-select" className={buttonClass} value={shown} onChange={event => choose(event.target.value)}>
        {orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, shown).map(choice => <option key={choice} value={choice}>{launchChoiceLabel(choice)}</option>)}
      </select>
    </div>
    <p className="mt-1 text-xs text-[var(--ink-3)]">새 작업이 이 AI로 열리고 AI 목록 맨 위에 옵니다. 워크룸에서 「기본으로」를 눌러도 바뀝니다.</p>
    {error && <p className="mt-1 text-xs" role="alert">{error}</p>}
  </section>;
}
