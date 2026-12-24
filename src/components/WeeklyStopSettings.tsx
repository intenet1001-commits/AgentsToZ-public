import React, {useEffect, useState} from 'react';
import type {WeeklyStopProvider} from '../weeklyWorkStop';
import type {WeeklyStopBehavior, WeeklyStopRule, WeeklyStopSettings as Settings} from '../weeklyWorkStop';

const names = {claude: 'Claude', codex: 'Codex', agy: 'Antigravity'};
function StopRule({provider, settings, busy, save}: {provider: WeeklyStopProvider; settings: Settings; busy: boolean;
  save: (provider: WeeklyStopProvider, rule: WeeklyStopRule | null, revision: string) => Promise<void>}) {
  const current = settings.rules[provider];
  const [enabled, setEnabled] = useState(!!current), [percent, setPercent] = useState(String(current?.usedPercent ?? 97));
  const [behavior, setBehavior] = useState<WeeklyStopBehavior>(current?.behavior ?? 'interrupt');
  const [baseRevision, setBaseRevision] = useState(settings.revision), [dirty, setDirty] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    if (dirty) return;
    setEnabled(!!current); setPercent(String(current?.usedPercent ?? 97)); setBehavior(current?.behavior ?? 'interrupt'); setBaseRevision(settings.revision);
  }, [settings.revision, dirty, current?.usedPercent, current?.behavior]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError('');
    const value = Number(percent);
    if (enabled && (!/^\d+$/.test(percent) || !Number.isInteger(value) || value < 1 || value > 100)) {setError('사용률 1–100%를 입력하세요.'); return;}
    try {await save(provider, enabled ? {usedPercent: value, behavior} : null, baseRevision); setDirty(false);}
    catch (e) {setError(e instanceof Error ? e.message : '중단 기준을 저장하지 못했습니다. 작성한 값은 유지했습니다.');}
  };
  return <form className="az-weekly-stop__rule" onSubmit={e => void submit(e)} data-stop-provider={provider}>
    <label><input type="checkbox" checked={enabled} disabled={busy} onChange={e => {setEnabled(e.target.checked); setDirty(true);}}/>{names[provider]} 중단 기준 사용</label>
    <div className="az-weekly-stop__fields">
      <label>주간 사용률 <input aria-label={`${names[provider]} 중단 사용률`} type="number" inputMode="numeric" min="1" max="100" step="1" value={percent}
        disabled={!enabled || busy} onChange={e => {setPercent(e.target.value); setDirty(true);}}/>%부터</label>
      <select aria-label={`${names[provider]} 한도 도달 시 동작`} value={behavior} disabled={!enabled || busy} onChange={e => {setBehavior(e.target.value as WeeklyStopBehavior); setDirty(true);}}>
        <option value="interrupt">중단 요청 + 새 작업 차단</option><option value="finish">새 작업만 차단</option>
      </select>
      <button type="submit" disabled={busy || !dirty}>{busy ? '저장 중…' : '저장'}</button>
    </div>
    <small>{current ? `저장된 기준: 사용 ${current.usedPercent}% · ${current.behavior === 'interrupt' ? '진행 중인 작업에 Ctrl+C 중단 요청' : '진행 중인 응답 유지'}` : '저장된 중단 기준 없음'}</small>
    {dirty && baseRevision !== settings.revision && <small role="status">다른 창의 설정이 바뀌었습니다. 작성한 값은 유지됩니다. 다시 읽고 비교하세요.</small>}
    {dirty && baseRevision !== settings.revision && <button type="button" disabled={busy} onClick={() => {setDirty(false); setError('');}}>저장된 기준 다시 읽기</button>}
    {error && <small role="alert">{error}</small>}
  </form>;
}
export function WeeklyStopSettings({settings, busy, save}: {settings: Settings; busy: boolean;
  save: (provider: WeeklyStopProvider, rule: WeeklyStopRule | null, revision: string) => Promise<void>}) {
  return <details className="az-weekly-stop" data-testid="weekly-stop-settings">
    <summary>주간 사용률로 작업 중단</summary>
    <div className="az-weekly-stop__body">
    <p>이 Mac 기본 CLI 계정의 관리형 워크룸에 적용합니다. 모델이 한도를 공유하면 같은 기준을 사용합니다. Hermes·별도 계정·외부 앱·다른 Mac은 제외됩니다.</p>
    {(['claude', 'codex', 'agy'] as const).map(provider => <StopRule key={provider} provider={provider} settings={settings} busy={busy} save={save}/>)}
    <p>화면을 닫아도 30초마다 확인합니다. 사용량 확인이 안 되거나 오래되면 새 요청을 보류합니다. 중단 요청은 완료 확인이 아니며, 사용량 반영 지연으로 기준을 넘을 수 있습니다. 한도 초기화 후에도 작업은 자동 재시작하지 않습니다.</p>
    </div>
  </details>;
}
