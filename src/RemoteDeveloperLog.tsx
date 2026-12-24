import { useEffect, useState } from 'react';
import { FileText, Loader2, Send } from 'lucide-react';
import { developerLogDeliveryText, sendDiagnosticBundle, type DiagnosticBundle } from './diagnosticLogBundle';
import type { DiagnosticDelivery } from './diagnosticLogsContract';
import {
  PORTAL_AUTOMATIC_REPORT_KEY, portalAutomaticReportStatus, setPortalAutomaticReportConsent,
  PORTAL_LIVE_ACTIVITY_KEY, portalLiveActivityStatus, setPortalLiveActivityConsent,
} from './portalAutomaticErrorReport';
import { LiveActivityConsent } from './components/LiveActivityConsent';
import { portalInstallationId, portalVocLogEndpoint, preparePortalDiagnosticBundle } from './portalDiagnostics';

/**
 * 휴대폰 「개발자에게 로그 보내기」 (2026-11-22) — VOC 화면의 한 칸. Mac과 같은 두 단계다: 모으고 가린 원문을 보여 주고,
 * 사람이 「보내기」를 눌러야 그 묶음만 개발자 수신함(`submit-voc-log`)으로 간다. 결과를 모르면 같은 id로만 다시 보낸다.
 */
export function RemoteDeveloperLog({ portalVersion, context }: { portalVersion: string; context: string }) {
  const endpoint = portalVocLogEndpoint();
  const [automatic, setAutomatic] = useState(portalAutomaticReportStatus);
  const [automaticError, setAutomaticError] = useState(false);
  const [automaticBusy, setAutomaticBusy] = useState(false);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === PORTAL_AUTOMATIC_REPORT_KEY) setAutomatic(portalAutomaticReportStatus());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const changeAutomaticConsent = async () => {
    setAutomaticBusy(true);
    setAutomaticError(false);
    try { setAutomatic(await setPortalAutomaticReportConsent(!portalAutomaticReportStatus().enabled)); }
    catch { setAutomaticError(true); }
    finally { setAutomaticBusy(false); }
  };

  const [bundle, setBundle] = useState<DiagnosticBundle | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'send' | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [showContent, setShowContent] = useState(false);
  const [delivery, setDelivery] = useState<DiagnosticDelivery | null>(null);

  const prepare = async () => {
    setBusy('prepare'); setError(''); setDelivery(null); setShowContent(false);
    try { setBundle(await preparePortalDiagnosticBundle({ portalVersion, context })); }
    catch (reason) { setBundle(null); setError(reason instanceof Error ? reason.message : '로그를 모으지 못했습니다.'); }
    finally { setBusy(null); }
  };

  const send = async () => {
    if (!bundle) return;
    setBusy('send');
    try {
      setDelivery(await sendDiagnosticBundle({ bundle, note, endpoint, installationId: portalInstallationId() }));
    } finally {
      setBusy(null);
    }
  };

  const sent = delivery?.status === 'sent';
  const canSend = !!bundle && !!endpoint && !busy && !sent && (delivery === null || delivery.status === 'unknown');
  const message = delivery ? developerLogDeliveryText(delivery, false) : null;

  return <section className="remote-voc-hub-section remote-developer-log" data-testid="remote-developer-log" aria-label="개발자에게 로그 보내기">
    <h3><FileText aria-hidden="true" />개발자에게 로그 보내기</h3>
    <p className="remote-voc-hint">자동 보고를 켜면 실패한 기능, 오류 종류, 코드 위치, 포털 빌드와 기기 종류가 개발자에게 전송됩니다.</p>
    <button type="button" className="remote-voc-hub-process" data-testid="remote-automatic-error-consent"
      aria-pressed={automatic.enabled} disabled={automaticBusy || (!automatic.configured && !automatic.enabled)} onClick={() => void changeAutomaticConsent()}>
      {automatic.enabled ? '자동 보고 끄기' : '동의하고 자동 보고 켜기'}
    </button>
    {automaticError && <p className="remote-voc-error" role="alert">자동 보고 설정을 저장하지 못했습니다.</p>}
    <LiveActivityConsent read={portalLiveActivityStatus} change={setPortalLiveActivityConsent} storageKey={PORTAL_LIVE_ACTIVITY_KEY}/>
    <p className="remote-voc-hint">이 휴대폰 앱의 최근 로그와 화면 오류를 개발자에게 보냅니다. 비밀번호·토큰·이메일·전화번호는 가린 뒤 보내며, 보낼 내용을 먼저 볼 수 있습니다.</p>
    {!endpoint && <p className="remote-voc-hint" data-testid="remote-developer-log-unconfigured">이 빌드에는 개발자 수신함이 설정되어 있지 않습니다.</p>}
    {!bundle
      ? <button type="button" className="remote-voc-hub-process" data-testid="remote-developer-log-prepare" disabled={!!busy || !endpoint} onClick={() => void prepare()}>
          {busy === 'prepare' ? <Loader2 className="remote-spin" aria-hidden="true" /> : <FileText aria-hidden="true" />}로그 모으기
        </button>
      : <>
          <ul data-testid="remote-developer-log-sections">
            {bundle.sections.map(section => <li key={section.name}>
              <span className="remote-developer-log-name">{section.name}</span>
              <span className="remote-developer-log-size">{section.chars.toLocaleString('ko-KR')}자{section.truncated ? ' · 최근 부분' : ''}</span>
            </li>)}
          </ul>
          <button type="button" className="remote-voc-hub-process" data-testid="remote-developer-log-toggle" onClick={() => setShowContent(value => !value)}>
            {showContent ? '내용 접기' : '보낼 내용 보기'}
          </button>
          {showContent && <pre className="remote-developer-log-content" data-testid="remote-developer-log-content">{bundle.content}</pre>}
          <label className="remote-voc-comment remote-developer-log-note">무슨 일이 있었나요? (선택)
            <textarea data-testid="remote-developer-log-note" value={note} maxLength={2000} disabled={sent}
              onChange={event => setNote(event.target.value)} placeholder="예: Mac 목록이 비어 있어요" />
          </label>
          <div className="remote-voc-hub-actions remote-developer-log-actions">
            <button type="button" data-testid="remote-developer-log-reprepare" disabled={!!busy} onClick={() => void prepare()}>다시 모으기</button>
            <button type="button" className="primary" data-testid="remote-developer-log-send" disabled={!canSend} onClick={() => void send()}>
              {busy === 'send' ? <Loader2 className="remote-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
              {delivery?.status === 'unknown' ? '다시 보내기' : sent ? '보냄' : '보내기'}
            </button>
          </div>
        </>}
    {error && <p className="remote-voc-error" role="alert">{error}</p>}
    {message && <p className={message.tone === 'error' ? 'remote-voc-error' : 'remote-voc-hint'} role={message.tone === 'error' ? 'alert' : 'status'}
      data-testid="remote-developer-log-status">{message.text}</p>}
  </section>;
}
