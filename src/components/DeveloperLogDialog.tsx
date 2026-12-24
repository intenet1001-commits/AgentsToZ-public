import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw, Send, X } from 'lucide-react';
import { isTauri } from '../lib/env';
import { isDialogDismissKey } from '../dialogEscape';
import { AUTOMATIC_ERROR_CONSENT_VERSION, AUTOMATIC_ERROR_REPORT_PATH, LIVE_ACTIVITY_CONSENT_VERSION } from '../automaticErrorReport';
import { LiveActivityConsent } from './LiveActivityConsent';
import { terminalLocalRequest } from '../aiTerminalClient';
import { developerLogDeliveryText } from '../diagnosticLogBundle';
import type { DiagnosticDelivery, DiagnosticSection } from '../diagnosticLogsContract';

export { developerLogDeliveryText };

/**
 * 「개발자에게 로그 보내기」 (2026-11-22). Gathering and sending are two steps: the person reads the exact redacted text
 * that will leave this Mac, adds a note, and sends that. After an unknown outcome 「다시 보내기」 resends the same id,
 * which the receiver stores at most once — never a fresh bundle.
 */

interface Prepared { id: string; sections: DiagnosticSection[]; content: string; chars: number; configured: boolean }
interface AutomaticReportSettings {
  enabled: boolean;
  configured: boolean;
  lastDelivery: DiagnosticDelivery['status'] | 'sending' | null;
}

const baseUrl = () => (isTauri() ? 'http://localhost:3001' : '');

const formatChars = (chars: number) => chars >= 1000 ? `${Math.round(chars / 1000)}천 자` : `${chars}자`;
const readLiveActivity=()=>terminalLocalRequest(AUTOMATIC_ERROR_REPORT_PATH,{operation:'activity-status'});
const changeLiveActivity=(enabled:boolean)=>terminalLocalRequest(AUTOMATIC_ERROR_REPORT_PATH,{
  operation:'activity-consent',version:LIVE_ACTIVITY_CONSENT_VERSION,enabled,
});

export function DeveloperLogDialog({ appVersion, onClose, onToast }: {
  appVersion: string;
  onClose: () => void;
  onToast: (message: string, type: 'success' | 'error') => void;
}) {
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState('');
  const [showContent, setShowContent] = useState(false);
  const [sending, setSending] = useState(false);
  const [delivery, setDelivery] = useState<DiagnosticDelivery | null>(null);
  const [localCopy, setLocalCopy] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const [automatic, setAutomatic] = useState<AutomaticReportSettings | null>(null);
  const [automaticBusy, setAutomaticBusy] = useState(false);
  const [automaticError, setAutomaticError] = useState('');

  const prepare = useCallback(async () => {
    setLoading(true); setLoadError(null); setDelivery(null); setLocalCopy(null); setShowContent(false);
    try {
      const response = await fetch(`${baseUrl()}/api/voc/logs/prepare`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ appVersion }),
      });
      const payload = await response.json().catch(() => ({})) as Partial<Prepared> & { success?: boolean; error?: string };
      if (!response.ok || !payload.success || !payload.id) throw new Error(payload.error || `요청 실패 (${response.status})`);
      setPrepared(payload as Prepared);
    } catch (error) {
      setPrepared(null);
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [appVersion]);

  useEffect(() => { void prepare(); }, [prepare]);
  useEffect(() => { noteRef.current?.focus(); }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void terminalLocalRequest(AUTOMATIC_ERROR_REPORT_PATH, {operation: 'status'}).then(
      settings => { if (active) setAutomatic(settings); },
      () => { if (active) setAutomaticError('자동 보고 상태를 읽지 못했습니다.'); },
    );
    return () => { active = false; };
  }, []);

  async function changeAutomaticConsent() {
    if (!automatic || automaticBusy) return;
    setAutomaticBusy(true);
    setAutomaticError('');
    try {
      setAutomatic(await terminalLocalRequest(AUTOMATIC_ERROR_REPORT_PATH, {
        operation: 'consent', version: AUTOMATIC_ERROR_CONSENT_VERSION, enabled: !automatic.enabled,
      }));
    } catch {
      setAutomaticError('자동 보고 설정을 저장하지 못했습니다. 다시 열어 설정을 확인해 주세요.');
    } finally {
      setAutomaticBusy(false);
    }
  }

  const send = useCallback(async () => {
    if (!prepared || sending) return;
    setSending(true);
    try {
      const response = await fetch(`${baseUrl()}/api/voc/logs/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: prepared.id, note }),
      });
      const payload = await response.json().catch(() => ({})) as { delivery?: DiagnosticDelivery; localCopy?: string | null; error?: string };
      const result: DiagnosticDelivery = payload.delivery ?? { status: 'unknown', error: payload.error || `HTTP ${response.status}` };
      setDelivery(result);
      setLocalCopy(payload.localCopy ?? null);
      if (result.status === 'sent') onToast(developerLogDeliveryText(result).text, 'success');
    } catch (error) {
      // The local API did not answer: whether it reached the receiver is unknown.
      setDelivery({ status: 'unknown', error: error instanceof Error ? error.message : String(error) });
    } finally {
      setSending(false);
    }
  }, [note, onToast, prepared, sending]);

  const sent = delivery?.status === 'sent';
  const canSend = !!prepared && prepared.configured && !sending && !sent
    && (delivery === null || delivery.status === 'unknown');
  const message = delivery ? developerLogDeliveryText(delivery) : null;

  return <div role="dialog" aria-modal="true" aria-labelledby="developer-log-title" data-testid="developer-log-dialog"
    onKeyDown={event => { if (isDialogDismissKey(event.nativeEvent)) { event.preventDefault(); onClose(); } }}
    style={{ position: 'fixed', inset: 0, zIndex: 9500, background: 'var(--scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div style={{ width: 'min(620px, 100%)', maxHeight: '88vh', overflow: 'auto', background: 'var(--surface)', border: '1px solid var(--line)',
      borderRadius: 14, boxShadow: 'var(--shadow-lg, var(--shadow))', padding: 18, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <FileText className="w-4 h-4" style={{ color: 'var(--accent)' }} />
        <h2 id="developer-log-title" style={{ fontSize: 15, fontWeight: 700, margin: 0, color: 'var(--ink)', flex: 1 }}>개발자에게 로그 보내기</h2>
        <button type="button" data-testid="developer-log-close" onClick={onClose} title="닫기"
          style={{ background: 'transparent', border: 'none', color: 'var(--ink-3)', cursor: 'pointer', padding: 4 }}>
          <X className="w-4 h-4" />
        </button>
      </div>
      {isTauri() && <section aria-label="자동 오류 보고" className="rounded-lg border border-[var(--line)] p-3 text-xs space-y-2">
        <h3 className="font-semibold">자동 오류 보고</h3>
        <p>켜면 앱 오류가 날 때 실패한 기능, 오류 종류, 코드 위치, 앱 빌드, 운영체제를 개발자에게 보냅니다.</p>
        {automatic && <>
          <button type="button" data-testid="automatic-error-consent" aria-pressed={automatic.enabled}
            className="rounded-md border border-[var(--line)] px-3 py-2 disabled:opacity-50"
            disabled={automaticBusy || (!automatic.configured && !automatic.enabled)} onClick={() => void changeAutomaticConsent()}>
            {automatic.enabled ? '자동 보고 끄기' : '동의하고 자동 보고 켜기'}
          </button>
          <p role="status">{automatic.enabled ? '자동 보고 켜짐' : '자동 보고 꺼짐'}
            {automatic.lastDelivery === 'sent' && ' · 최근 오류 보고 전송됨'}
            {!automatic.configured && ' · 개발자 수신함 연결 필요'}
          </p>
        </>}
        {automaticError && <p role="alert">{automaticError}</p>}
      </section>}
      {isTauri()&&<LiveActivityConsent read={readLiveActivity} change={changeLiveActivity}/>}
      <p style={{ fontSize: 13, color: 'var(--ink-2)', margin: 0, lineHeight: 1.55 }}>
        이 Mac의 최근 로그를 개발자에게 보냅니다. 비밀번호·토큰·이메일·전화번호·사용자 이름은 가린 뒤 보내며, 보낼 내용을 아래에서 그대로 볼 수 있습니다.
      </p>
      {loadError
        ? <p role="alert" style={{ fontSize: 13, color: 'var(--danger)', margin: 0 }}>로그를 모으지 못했습니다: {loadError}</p>
        : !prepared
          ? <p style={{ fontSize: 13, color: 'var(--ink-2)', margin: 0 }}>로그를 모으는 중… (최대 30초)</p>
          : <>
            <ul data-testid="developer-log-sections" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
              {prepared.sections.map(section => <li key={section.name} style={{ fontSize: 12.5, color: 'var(--ink)', display: 'flex', gap: 8 }}>
                <span style={{ flex: 1 }}>{section.name}</span>
                <span style={{ color: 'var(--ink-3)' }}>{formatChars(section.chars)}{section.truncated ? ' · 최근 부분' : ''}</span>
              </li>)}
            </ul>
            <button type="button" data-testid="developer-log-toggle-content" onClick={() => setShowContent(value => !value)}
              style={{ justifySelf: 'start', fontSize: 12, padding: '4px 8px', borderRadius: 8, border: '1px solid var(--line)',
                background: 'transparent', color: 'var(--ink-2)', cursor: 'pointer' }}>
              {showContent ? '내용 접기' : `보낼 내용 보기 (${formatChars(prepared.chars)})`}
            </button>
            {showContent && <pre data-testid="developer-log-content" style={{ margin: 0, maxHeight: 260, overflow: 'auto', fontSize: 11,
              lineHeight: 1.45, fontFamily: 'var(--font-mono)', background: 'var(--surface)', color: 'var(--ink-2)',
              border: '1px solid var(--line)', borderRadius: 8, padding: 10, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {prepared.content}
            </pre>}
            {!prepared.configured && <p role="alert" style={{ fontSize: 12.5, color: 'var(--danger)', margin: 0 }}>
              이 빌드에는 개발자 수신함이 설정되어 있지 않아 보낼 수 없습니다.
            </p>}
          </>}
      <label style={{ display: 'grid', gap: 6, fontSize: 12.5, color: 'var(--ink)' }}>
        무슨 일이 있었나요? (선택)
        <textarea ref={noteRef} data-testid="developer-log-note" value={note} maxLength={2000} rows={3}
          onChange={event => setNote(event.target.value)} disabled={sent}
          placeholder="예: 1호를 보다가 「입력 우선 보호가 멈춰」가 떴어요"
          style={{ resize: 'vertical', fontSize: 13, padding: 8, borderRadius: 8, border: '1px solid var(--line)',
            background: 'var(--surface)', color: 'var(--ink)', fontFamily: 'inherit' }} />
      </label>
      {message && <p data-testid="developer-log-status" role={message.tone === 'error' ? 'alert' : 'status'}
        style={{ fontSize: 12.5, margin: 0, lineHeight: 1.5,
          color: message.tone === 'ok' ? 'var(--ok)' : message.tone === 'warn' ? 'var(--warn)' : 'var(--danger)' }}>
        {message.text}{localCopy ? ' 이 Mac에도 사본을 남겼습니다.' : ''}
      </p>}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" data-testid="developer-log-reprepare" onClick={() => void prepare()} disabled={loading || sending}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '7px 12px', borderRadius: 8,
            border: '1px solid var(--line)', background: 'transparent', color: 'var(--ink-2)', cursor: 'pointer' }}>
          <RefreshCw className={`w-3.5 h-3.5${loading ? ' animate-spin' : ''}`} />다시 모으기
        </button>
        <button type="button" data-testid="developer-log-send" onClick={() => void send()} disabled={!canSend}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, padding: '7px 14px', borderRadius: 8,
            border: 'none', background: canSend ? 'var(--accent)' : 'var(--line)', color: canSend ? 'var(--text-on-accent)' : 'var(--ink-3)',
            cursor: canSend ? 'pointer' : 'default' }}>
          {sending ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          {delivery?.status === 'unknown' ? '다시 보내기' : sent ? '보냄' : '보내기'}
        </button>
      </div>
    </div>
  </div>;
}
