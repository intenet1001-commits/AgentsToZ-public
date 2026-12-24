import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, FolderOpen, Play, RefreshCw, Smartphone, Square, X } from 'lucide-react';
import { isTauri } from '../lib/env';
import { isDialogDismissKey } from '../dialogEscape';
import type { IosAutomationStatus } from '../iosAutomationHost';
import { IosRemoteDriveSection } from './IosRemoteDriveControls';

/**
 * iPhone UI 자동화 유지. iOS asks for approval on the iPhone when XCTest turns automation on. The
 * sidecar keeps one WebDriverAgent alive (src/iosAutomationHost.ts) so later Appium sessions reuse its address.
 * One status line, one button, one sentence of what to do next.
 */

type Payload = ({ success: true; supported: false } | ({ success: true } & IosAutomationStatus)) | { success: false; error: string };

const baseUrl = () => (isTauri() ? 'http://localhost:3001' : '');

async function call(body: Record<string, unknown>): Promise<Payload> {
  const response = await fetch(`${baseUrl()}/api/ios-automation`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as Payload;
  if (!response.ok || !(payload as any).success) throw new Error((payload as any)?.error || `요청 실패 (${response.status})`);
  return payload;
}

async function pickFolder(): Promise<string | null> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === 'string' ? selected : null;
  }
  const response = await fetch('/api/pick-folder');
  const data = await response.json().catch(() => ({}));
  return typeof data?.path === 'string' && data.path ? data.path : null;
}

const POLLING = new Set(['starting', 'awaiting-passcode']);
const tone = (phase: IosAutomationStatus['phase']) =>
  phase === 'running' ? 'var(--ok)'
    : phase === 'failed' || phase === 'passcode-timeout' ? 'var(--danger)'
      : phase === 'idle' ? 'var(--ink-3)' : 'var(--warn)';

const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

export function IosAutomationDialog({ onClose, onToast }: {
  onClose: () => void;
  onToast: (message: string, type: 'success' | 'error') => void;
}) {
  const [status, setStatus] = useState<IosAutomationStatus | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selection = useRef<{ udid?: string; buildId?: string }>({});
  const operationInFlight = useRef(false);
  const statusInFlight = useRef(false);
  const statusRevision = useRef(0);

  const apply = (payload: Payload) => {
    if ((payload as any).supported === false) { setUnsupported(true); return; }
    const next = payload as IosAutomationStatus;
    setStatus(next);
    selection.current = { ...(next.selectedUdid ? { udid: next.selectedUdid } : {}), ...(next.selectedBuildId ? { buildId: next.selectedBuildId } : {}) };
  };

  const run = useCallback(async (body: Record<string, unknown>, quiet = false) => {
    if (operationInFlight.current || (quiet && statusInFlight.current)) return;
    const revision = ++statusRevision.current;
    if (quiet) statusInFlight.current = true;
    else { operationInFlight.current = true; setBusy(true); }
    try {
      const payload = await call(body);
      if (revision === statusRevision.current) { apply(payload); setError(null); }
    }
    catch (cause) {
      if (revision !== statusRevision.current) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (quiet) setError(message); else onToast(message, 'error');
    } finally {
      if (quiet) statusInFlight.current = false;
      else { operationInFlight.current = false; setBusy(false); }
    }
  }, [onToast]);

  useEffect(() => { void run({ operation: 'status' }, true); }, [run]);
  const phase = status?.phase;
  const reachable = status?.reachable;
  useEffect(() => {
    if (!phase) return;
    const checking = POLLING.has(phase) || (phase === 'running' && reachable !== true);
    const timer = setInterval(() => { void run({ operation: 'status', ...selection.current }, true); }, checking ? 2000 : 8000);
    return () => clearInterval(timer);
  }, [phase, reachable, run]);

  const addFolder = async () => {
    try {
      const folder = await pickFolder();
      if (folder) await run({ operation: 'add-folder', folder });
    } catch (cause) { onToast(`폴더 선택 실패: ${cause instanceof Error ? cause.message : String(cause)}`, 'error'); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); onToast('WDA 주소를 복사했습니다.', 'success'); }
    catch { onToast('복사하지 못했습니다.', 'error'); }
  };

  const running = status?.phase === 'running';
  const primary = !status ? null
    : status.canStop && status.phase !== 'idle' && (running || POLLING.has(status.phase))
      ? { label: '멈추기', icon: <Square className="w-3.5 h-3.5" />, testid: 'ios-automation-stop', onClick: () => void run({ operation: 'stop' }) }
      : status.canStart
        ? { label: status.phase === 'idle' ? '시작' : '다시 시작', icon: <Play className="w-3.5 h-3.5" />, testid: 'ios-automation-start', onClick: () => void run({ operation: 'start', ...selection.current }) }
        : null;

  const selectStyle = { fontSize: 12.5, padding: '5px 8px', borderRadius: 8, border: '1px solid var(--line-2)', background: 'var(--raised)', color: 'var(--ink)',
    minWidth: 0, width: 0, flex: 1, textOverflow: 'ellipsis', outlineOffset: -2 } as const;
  const selectRow = { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'clip' } as const;
  const selectedBuild = status?.builds.find(build => build.id === status.selectedBuildId);
  const buttonStyle = (disabled: boolean) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, padding: '6px 12px', borderRadius: 8,
    border: '1px solid var(--line-2)', background: 'var(--raised)', color: 'var(--ink)', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap' as const });

  return <div role="dialog" aria-modal="true" aria-labelledby="ios-automation-title" data-testid="ios-automation-dialog"
    onKeyDown={event => { if (isDialogDismissKey(event.nativeEvent)) { event.preventDefault(); onClose(); } }}
    style={{ position: 'fixed', inset: 0, zIndex: 9500, background: 'var(--scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div style={{ width: 'min(560px, 100%)', minWidth: 0, maxHeight: '85vh', overflow: 'auto', background: 'var(--surface)', border: '1px solid var(--line)',
      borderRadius: 14, boxShadow: 'var(--shadow-lg, var(--shadow))', padding: 18, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Smartphone className="w-4 h-4" style={{ color: 'var(--accent)' }} />
        <h2 id="ios-automation-title" style={{ fontSize: 15, fontWeight: 700, margin: 0, color: 'var(--ink)', flex: 1 }}>iPhone UI 자동화 유지</h2>
        <button type="button" onClick={() => void run({ operation: 'rescan' })} title="iPhone과 WDA 빌드 다시 찾기" aria-label="iPhone과 WDA 빌드 다시 찾기" disabled={busy}
          style={{ background: 'transparent', border: 'none', color: 'var(--ink-3)', cursor: 'pointer', padding: 4 }}>
          <RefreshCw className={`w-4 h-4${busy ? ' animate-spin' : ''}`} />
        </button>
        <button type="button" data-testid="ios-automation-close" onClick={onClose} title="닫기"
          style={{ background: 'transparent', border: 'none', color: 'var(--ink-3)', cursor: 'pointer', padding: 4 }}>
          <X className="w-4 h-4" />
        </button>
      </div>
      {unsupported
        ? <p style={{ fontSize: 13, color: 'var(--ink-2)', margin: 0 }}>iPhone UI 자동화 유지는 Mac에서만 쓸 수 있습니다.</p>
        : error && !status
          ? <p role="alert" style={{ fontSize: 13, color: 'var(--danger)', margin: 0, overflowWrap: 'anywhere' }}>상태를 불러오지 못했습니다: {error}</p>
          : !status
            ? <p style={{ fontSize: 13, color: 'var(--ink-2)', margin: 0 }}>iPhone과 WDA 빌드를 찾는 중…</p>
            : <>
              <div data-testid="ios-automation-status" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 99, background: tone(running && status.reachable !== true ? 'starting' : status.phase), flex: 'none' }} />
                <strong style={{ fontSize: 13.5, color: 'var(--ink)', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{status.phaseLabel}{status.external ? ' · 다른 곳에서 시작됨' : ''}</strong>
                {primary && <button type="button" data-testid={primary.testid} disabled={busy} onClick={primary.onClick} style={buttonStyle(busy)}>{primary.icon}{primary.label}</button>}
              </div>
              <p data-testid="ios-automation-next" style={{ fontSize: 13, color: 'var(--ink-2)', margin: 0, lineHeight: 1.55, overflowWrap: 'anywhere' }}>{status.nextStep}</p>
              {status.failure && <details style={{ fontSize: 12, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
                <summary style={{ cursor: 'pointer' }}>Xcode 오류 자세히</summary>
                <p style={{ margin: '6px 0 0' }}>{status.failure}</p>
              </details>}
              {status.wdaUrl && <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--line)', borderRadius: 10, padding: '8px 10px' }}>
                <code data-testid="ios-automation-url" style={{ fontSize: 12.5, fontFamily: 'var(--font-mono)', color: 'var(--ink)', flex: 1, overflowWrap: 'anywhere' }}>{status.wdaUrl}</code>
                <button type="button" data-testid="ios-automation-copy" onClick={() => void copy(status.wdaUrl!)} style={buttonStyle(false)}><Copy className="w-3.5 h-3.5" />복사</button>
              </div>}
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8, fontSize: 12.5, color: 'var(--ink-2)' }}>
                <label style={selectRow}>
                  <span style={{ width: 64, flex: 'none' }}>iPhone</span>
                  {status.devices.length === 0
                    ? <span style={{ color: 'var(--ink-3)' }}>연결된 iPhone이 없습니다</span>
                    : <select data-testid="ios-automation-device" value={status.selectedUdid ?? ''} disabled={busy || status.canStop}
                      onChange={event => void run({ operation: 'select', udid: event.target.value })} style={selectStyle}>
                      {status.devices.map(device => <option key={device.udid} value={device.udid}>
                        {device.model} · {device.name}{device.osVersion ? ` · iOS ${device.osVersion}` : ''}{device.connected ? '' : ' (연결 안 됨)'}
                      </option>)}
                    </select>}
                </label>
                <label style={selectRow}>
                  <span style={{ width: 64, flex: 'none' }}>WDA 빌드</span>
                  {status.builds.length === 0
                    ? <span style={{ color: 'var(--ink-3)', flex: 1 }}>서명된 WDA 빌드가 없습니다</span>
                    : <select data-testid="ios-automation-build" value={status.selectedBuildId ?? ''} disabled={busy || status.canStop}
                      title={selectedBuild ? shortPath(selectedBuild.xctestrun) : undefined}
                      onChange={event => void run({ operation: 'select', buildId: event.target.value })} style={selectStyle}>
                      {status.builds.map(build => <option key={build.id} value={build.id}>
                        {shortPath(build.xctestrun)} · 포트 {build.port}{build.usable ? '' : ` (${build.reason})`}
                      </option>)}
                    </select>}
                  <button type="button" data-testid="ios-automation-add-folder" disabled={busy} onClick={() => void addFolder()} title="서명된 WDA 빌드가 있는 폴더 고르기" style={buttonStyle(busy)}>
                    <FolderOpen className="w-3.5 h-3.5" />폴더
                  </button>
                </label>
              </div>
              <p style={{ fontSize: 11.5, color: 'var(--ink-3)', margin: 0, lineHeight: 1.5 }}>
                앱을 다시 열거나 업데이트해도 WDA는 계속 실행됩니다. 멈추기를 누르거나 iPhone을 빼면 끝납니다. 다시 시작하면 iPhone에서 승인이 필요합니다.
              </p>
              <IosRemoteDriveSection onToast={onToast} />
            </>}
    </div>
  </div>;
}
