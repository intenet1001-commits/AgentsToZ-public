import {invoke} from '@tauri-apps/api/core';
import {useEffect, useRef, useState, type FormEvent} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {routingEnable, routingView, useRoutingReview} from './externalAiRoutingReview';
import {openPreferredBrowser} from './openPreferredBrowser';
import {EXTERNAL_AI_MESSAGES, EXTERNAL_AI_PATH, EXTERNAL_AI_SERVICES,
  type ExternalAiErrorCode, type ExternalAiServiceView, type ExternalAiView} from './external-ai/protocol';
import {TAVILY_CONSOLE_URL} from './external-ai/tavilyProtocol';

type Operation = 'add-key' | 'remove-key' | 'reorder' | 'check' | 'on' | 'arm' | 'off';
type WriteResult = {status: number; body: {view?: ExternalAiServiceView; code?: ExternalAiErrorCode;
  checkResult?: 'ready' | 'rejected' | 'unknown'}};

const button = 'rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';

export function TavilyCredentialSettings({ko, visible = true}: {ko: boolean; visible?: boolean}) {
  const review = useRoutingReview(visible);
  const secret = useRef<HTMLInputElement>(null);
  const inProgress = useRef(false);
  const [view, setView] = useState<ExternalAiServiceView | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState(false);
  const [notice, setNotice] = useState('');
  const t = (korean: string, english: string) => ko ? korean : english;

  useEffect(() => { if (!visible) { setNotice(''); setConsent(false); } }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void terminalLocalRequest(EXTERNAL_AI_PATH, {service: 'tavily', operation: 'view'}, controller.signal)
      .then((result: ExternalAiView) => {
        if (!controller.signal.aborted) setView(routingView(result, 'tavily') ?? null);
      })
      .catch(() => { if (!controller.signal.aborted) setView(null); });
    return () => controller.abort();
  }, [refresh, visible]);

  async function write(operation: Operation, args: Record<string, unknown> = {}) {
    if (inProgress.current) return;
    inProgress.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (operation === 'off') {
        await terminalLocalRequest(EXTERNAL_AI_PATH, {service: 'tavily', operation, source: 'card'});
        setRefresh(value => value + 1);
        return;
      }
      if (operation === 'on' || operation === 'arm') {
        const change = routingEnable(view ?? undefined, true);
        if (!change || change.operation !== operation) return;
        const checked = await review([change], true);
        if (!checked) return;
        if (!checked.pending.length) {
          setConsent(false);
          setNotice(checked.changed ? t('현재 설정을 다시 확인해 주세요.', 'Review the current settings.')
            : t('이미 켜져 있어 본인 확인을 생략했습니다.', 'Already on. No further verification is needed.'));
          setRefresh(value => value + 1);
          return;
        }
        args = change.args;
      }
      const {status, body} = await invoke<WriteResult>(operation === 'check' ? 'external_ai_ui_write' : 'external_ai_owner_write',
        {write: {service: 'tavily', operation, args}});
      if (status !== 200 || !body.view) {
        setNotice(ko && body.code && Object.hasOwn(EXTERNAL_AI_MESSAGES, body.code)
          ? EXTERNAL_AI_MESSAGES[body.code] : t('Tavily 작업 결과를 다시 확인하세요.', 'Check the Tavily operation status.'));
        setRefresh(value => value + 1);
        return;
      }
      setView(body.view);
      if (operation === 'check') setNotice(body.checkResult === 'ready'
        ? t('Tavily 계정 연결 확인됨', 'Tavily account connection verified')
        : body.checkResult === 'rejected' ? t('Tavily가 키 인증을 거절했습니다.', 'Tavily rejected the key.')
          : t('이번에는 연결을 확인하지 못했습니다.', 'Connection could not be verified.'));
      if (operation === 'add-key') setNotice(t('이 Mac의 키체인에 저장했습니다. 연결을 확인하세요.', 'Saved to this Mac’s Keychain. Check the connection.'));
      if (operation === 'on' || operation === 'arm') setConsent(false);
    } catch {
      setNotice(t('인증 또는 응답을 확인하지 못했습니다.', 'Authentication or response could not be verified.'));
      setRefresh(value => value + 1);
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!secret.current || !view?.revision || inProgress.current) return;
    const form = event.currentTarget;
    const label = String(new FormData(form).get('label') ?? '').trim();
    const key = secret.current.value.trim();
    secret.current.value = '';
    if (!EXTERNAL_AI_SERVICES.tavily.keyShape.test(key)) {
      setNotice(t('Tavily 대시보드에서 발급한 API 키를 확인하세요.', 'Check the API key issued in the Tavily dashboard.'));
      secret.current.focus();
      return;
    }
    void write('add-key', {key, label, expectedRevision: view.revision});
  }

  function move(position: number, direction: -1 | 1) {
    if (!view?.revision) return;
    const keys = view.keys.map(key => key.keyId);
    const next = position + direction;
    if (next < 0 || next >= keys.length) return;
    [keys[position], keys[next]] = [keys[next]!, keys[position]!];
    void write('reorder', {keyIds: keys, expectedRevision: view.revision});
  }

  const available = view?.credentialSetupAvailable === true && view.ownerProof === 'available' && !!view.revision;
  const active = view?.state === 'on';
  const enable = routingEnable(view ?? undefined, true);
  // The first key the search would try (tavily.ts walks the same order and skips spent or refused keys).
  const now = Date.now();
  const usable = (key: ExternalAiServiceView['keys'][number]) => ['ready', 'exhausted', 'paygo-limit'].includes(key.state)
    && !(key.until && Date.parse(key.until) > now);
  const current = view?.keys.find(usable)?.keyId ?? null;
  const resetDay = (iso: string | null) => iso
    ? new Date(iso).toLocaleDateString(ko ? 'ko-KR' : 'en-US', {month: 'long', day: 'numeric'}) : '';
  const keyStatus = (key: ExternalAiServiceView['keys'][number]) => {
    if (key.keyId === current && active) return t('사용 중', 'In use');
    if ((key.state === 'exhausted' || key.state === 'paygo-limit') && key.until && Date.parse(key.until) > now) {
      return t(`한도 도달 · ${resetDay(key.until)}까지 다음 키 사용`, `Limit reached · next key until ${resetDay(key.until)}`);
    }
    if (key.state === 'ready' || key.state === 'exhausted' || key.state === 'paygo-limit') return t('대기', 'Standing by');
    if (key.state === 'rejected') return t('Tavily가 거절함 · 새 키로 바꿔 주세요', 'Rejected by Tavily · replace this key');
    if (key.state === 'missing') return t('키체인에 없음 · 다시 넣어 주세요', 'Missing from Keychain · add it again');
    return t('연결 확인 필요', 'Connection check needed');
  };
  const status = active ? t('켜짐', 'On') : view?.state === 'paused-after-restart'
    ? t('재시작 후 일시 정지', 'Paused after restarting') : view?.state === 'all-keys-exhausted' || view?.state === 'cap'
      ? t('사용 한도 도달', 'Usage limit reached') : t('꺼짐', 'Off');

  return <section className="mt-5 space-y-3 border-t border-[var(--line)] pt-5" aria-label="Tavily">
    <h3 className="font-semibold">{t('Tavily 웹 검색', 'Tavily web search')}</h3>
    <p className="text-sm">{t('공개 검색어를 Tavily로 보냅니다. 키는 이 Mac의 키체인에 저장합니다. 키를 여러 개 넣으면 위에서부터 쓰고, 한도에 닿은 키는 매월 1일(한국 시각 오전 9시) 초기화까지 건너뛰고 다음 키를 씁니다. 모든 키가 한도에 닿으면 검색이 멈춥니다.',
      'Public search terms go to Tavily. Keys stay in this Mac’s Keychain. With several keys, the top one is used first; a key at its limit is skipped for the next one until the reset on the 1st of each month (00:00 UTC). Search stops when every key is at its limit.')}</p>
    <p className="text-sm text-[var(--ink-3)]">{t('Tavily 약관은 무료 계정을 여러 개 만들어 한도를 넘기는 것을 금지합니다. 같은 계정의 키, 회사·개인처럼 원래 다른 계정의 키, 유료(종량제) 키를 넣어 주세요.',
      'Tavily’s terms forbid creating several free accounts to get past limits. Add keys from the same account, from genuinely separate accounts such as work and personal, or pay-as-you-go keys.')}</p>
    <a href={TAVILY_CONSOLE_URL} target="_blank" rel="noreferrer" className={button} onClick={event => {
      event.preventDefault();
      void openPreferredBrowser(TAVILY_CONSOLE_URL).catch(() => setNotice(t('공식 대시보드를 열지 못했습니다.', 'Could not open the official dashboard.')));
    }}>{t('Tavily 공식 대시보드 열기', 'Open Tavily dashboard')}</a>
    {!available && <button type="button" className={button} onClick={() => setRefresh(value => value + 1)}>
      {t('저장 준비 다시 확인', 'Refresh key setup status')}
    </button>}
    {available && view && <>
      <p role="status" className="text-sm">{status} · {t('오늘 검색', 'Search requests today')} {view.today.calls}</p>
      {view.keys.length < EXTERNAL_AI_SERVICES.tavily.maxKeys && <form className="flex flex-wrap items-end gap-2" onSubmit={add}>
        <label className="flex flex-col text-sm">{t('키 이름', 'Key name')}<input name="label" required maxLength={40}
          className="rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2" disabled={busy}/></label>
        <label className="flex flex-col text-sm">Tavily API key<input ref={secret} type="password" autoComplete="off" spellCheck={false} required maxLength={85}
          className="rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2" disabled={busy}/></label>
        <button type="submit" className={button} disabled={busy}>{t('키 저장', 'Save key')}</button>
      </form>}
      {view.keys.length > 0 && <ol className="space-y-2">
        {view.keys.map((key, index) => <li key={key.keyId} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{index + 1}.</span>
          <strong>{key.label}</strong>
          <span data-testid={`tavily-key-status-${index}`}>{keyStatus(key)}</span>
          <span>{t('이번 달 앱 검색', 'Search requests this month')} {key.usedThisMonth}</span>
          <button type="button" className={button} disabled={busy || index === 0}
            aria-label={t(`${key.label} 위로`, `Move ${key.label} up`)} onClick={() => move(index, -1)}>↑</button>
          <button type="button" className={button} disabled={busy || index + 1 === view.keys.length}
            aria-label={t(`${key.label} 아래로`, `Move ${key.label} down`)} onClick={() => move(index, 1)}>↓</button>
          <button type="button" className={button} disabled={busy} onClick={() => void write('check', {keyId: key.keyId})}>{t('연결 확인', 'Check connection')}</button>
          <button type="button" className={button} disabled={busy} onClick={() => void write('remove-key', {keyId: key.keyId, expectedRevision: view.revision})}>{t('이 Mac에서 제거', 'Remove from this Mac')}</button>
        </li>)}
      </ol>}
      {view.mode === 'on'
        ? <div className="flex flex-wrap gap-2">
          {enable?.operation === 'arm' && <button type="button" className={button} disabled={busy}
            onClick={() => void write('arm')}>{t('검색 다시 켜기', 'Resume search')}</button>}
          <button type="button" className={button} disabled={busy} onClick={() => void write('off')}>{t('검색 끄기', 'Turn search off')}</button>
        </div>
        : enable?.operation === 'on' && <div className="flex flex-wrap gap-2">
          <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/>{' '}
            {t('이 Mac에서 공개 검색어를 Tavily로 보내는 데 동의합니다.', 'I agree to send public search terms to Tavily from this Mac.')}</label>
          <button type="button" className={button} disabled={busy || !consent}
            onClick={() => void write('on')}>{t('검색 켜기', 'Turn search on')}</button>
        </div>}
    </>}
    <p role="status" className="text-sm">{busy ? t('처리 중…', 'Working…') : notice || (view && !available
      ? t('키 입력칸은 설치된 AgentsToZ 앱의 보안 연결이 준비되면 나타납니다. 「저장 준비 다시 확인」으로도 안 보이면 앱을 다시 여세요.',
        'The key field appears once the installed AgentsToZ app’s secure link is ready. If refreshing does not show it, reopen the app.')
      : '')}</p>
  </section>;
}
