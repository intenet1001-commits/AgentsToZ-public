import { useCallback, useEffect, useRef, useState } from 'react';
import { Smartphone, Square } from 'lucide-react';
import { iosRemoteDriveApi, type IosRemoteDriveView } from '../qrRemoteControlClient';

/**
 * 다른 Mac의 AI가 이 iPhone 조작 (src/iosAutomationRemoteHost.ts). The person's switch (default off) and 「멈추기」 live
 * here and only here: the management route is the app's capability, never MCP or the community channel.
 * `IosRemoteDriveSection` sits in the iPhone UI 자동화 dialog; `IosRemoteDriveBanner` is the always-visible indicator
 * while another Mac's AI drives this Mac's iPhone, with one-click stop.
 */
const ACTIVE_POLL_MS = 4_000;
const IDLE_POLL_MS = 30_000;

function useIosRemoteDrive(pollMs: (view: IosRemoteDriveView | null) => number) {
  const [view, setView] = useState<IosRemoteDriveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { setView(await iosRemoteDriveApi.status()); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { inFlight.current = false; }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const delay = pollMs(view);
  useEffect(() => {
    const timer = setInterval(() => { void refresh(); }, delay);
    return () => clearInterval(timer);
  }, [delay, refresh]);
  return { view, setView, error, refresh };
}

const smallButton = (busy: boolean) => ({ fontSize: 12, fontWeight: 600, padding: '4px 10px', borderRadius: 8, border: '1px solid var(--line-2)',
  background: 'var(--raised)', color: 'var(--ink)', cursor: busy ? 'not-allowed' : 'pointer', flex: 'none' as const });

const since = (at: number) => {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds < 60 ? `${seconds}초 전` : `${Math.round(seconds / 60)}분 전`;
};

export function IosRemoteDriveSection({ onToast }: { onToast: (message: string, type: 'success' | 'error') => void }) {
  const { view, setView, error } = useIosRemoteDrive(v => (v?.iosRemote.enabled ? ACTIVE_POLL_MS : IDLE_POLL_MS));
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<IosRemoteDriveView>, done: string) => {
    if (busy) return;
    setBusy(true);
    try { setView(await work()); onToast(done, 'success'); }
    catch (cause) { onToast(cause instanceof Error ? cause.message : String(cause), 'error'); }
    finally { setBusy(false); }
  };
  if (!view) return error ? <p style={{ fontSize: 12, color: 'var(--ink-3)', margin: 0 }}>다른 Mac 조작 설정을 읽지 못했습니다: {error}</p> : null;
  const remote = view.iosRemote;
  return <div data-testid="ios-remote-drive" style={{ display: 'grid', gap: 8, border: '1px solid var(--line)', borderRadius: 10, padding: '10px 12px' }}>
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--ink)', cursor: view.receives ? 'pointer' : 'not-allowed' }}>
      <input type="checkbox" data-testid="ios-remote-drive-switch" checked={remote.enabled} disabled={busy || !view.receives}
        onChange={event => void act(() => iosRemoteDriveApi.set(event.target.checked), event.target.checked ? '다른 Mac의 AI가 이 iPhone을 조작할 수 있습니다.' : '다른 Mac의 iPhone 조작을 껐습니다.')} />
      <span style={{ flex: 1, fontWeight: 600 }}>다른 Mac의 AI가 이 iPhone 조작</span>
    </label>
    <p style={{ fontSize: 11.5, color: 'var(--ink-3)', margin: 0, lineHeight: 1.5 }}>
      {view.receives
        ? '켜면 같은 커뮤니티의 내 다른 Mac에서 AI가 이 Mac의 WDA로 화면을 보고, 누르고, 글자를 입력할 수 있습니다. 「Enable UI Automation」 승인과 암호는 언제나 iPhone에서 사람이 합니다.'
        : '설치된 AgentsToZ 앱에서만 다른 Mac의 요청을 받습니다.'}
    </p>
    {remote.integrity !== 'ok' && <p role="alert" data-testid="ios-remote-drive-integrity" style={{ fontSize: 12, color: 'var(--danger)', margin: 0, lineHeight: 1.5 }}>
      {remote.integrity === 'tampered'
        ? '이 설정 파일이 앱 밖에서 바뀌어 꺼진 것으로 봅니다. 쓰려면 다시 켜고 Mac을 다시 허용하세요.'
        : '키체인에서 이 설정의 열쇠를 읽지 못해 꺼진 것으로 봅니다.'}
    </p>}
    {remote.enabled && <div data-testid="ios-remote-drive-devices" style={{ display: 'grid', gap: 6, fontSize: 12.5, color: 'var(--ink-2)' }}>
      {remote.allowed.length === 0 && remote.askers.length === 0
        && <span style={{ color: 'var(--ink-3)' }}>허용한 Mac이 없습니다. 다른 Mac의 AI가 요청하면 여기에 나타나고, 허용한 Mac만 조작할 수 있습니다.</span>}
      {remote.allowed.map(device => <div key={device.deviceId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{device.name || '다른 Mac'} · 허용됨</span>
        <button type="button" data-testid="ios-remote-drive-remove" disabled={busy}
          onClick={() => void act(() => iosRemoteDriveApi.allow(device.deviceId, device.name, false), `${device.name || '다른 Mac'}의 허용을 뺐습니다.`)}
          style={smallButton(busy)}>빼기</button>
      </div>)}
      {remote.askers.map(device => <div key={device.deviceId} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{device.name || '다른 Mac'}이(가) 조작을 요청했습니다 · {since(device.at)}</span>
        <button type="button" data-testid="ios-remote-drive-allow" disabled={busy || !view.receives}
          onClick={() => void act(() => iosRemoteDriveApi.allow(device.deviceId, device.name, true), `${device.name || '다른 Mac'}을(를) 허용했습니다.`)}
          style={smallButton(busy)}>허용</button>
      </div>)}
    </div>}
    {remote.active && remote.session && <div data-testid="ios-remote-drive-active" role="status"
      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--ink)' }}>
      <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 99, background: 'var(--warn)', flex: 'none' }} />
      <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        {remote.session.deviceName}의 AI가 조작 중 · 동작 {remote.session.actions}개 · 마지막 {remote.session.lastAction} {since(remote.session.lastActionAt)}
      </span>
      <button type="button" data-testid="ios-remote-drive-stop" disabled={busy} onClick={() => void act(iosRemoteDriveApi.stop, '다른 Mac의 iPhone 조작을 멈췄습니다.')}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, padding: '6px 12px', borderRadius: 8,
          border: '1px solid var(--line-2)', background: 'var(--raised)', color: 'var(--danger)', cursor: busy ? 'not-allowed' : 'pointer' }}>
        <Square className="w-3.5 h-3.5" />멈추기
      </button>
    </div>}
  </div>;
}

/**
 * The indicator outside the dialog: shown only while another Mac's AI drove this Mac's iPhone within the last two minutes.
 * Polls slowly while the switch is off, which is the default.
 */
export function IosRemoteDriveBanner() {
  const { view, setView } = useIosRemoteDrive(v => (v?.iosRemote.enabled ? ACTIVE_POLL_MS : IDLE_POLL_MS));
  const [busy, setBusy] = useState(false);
  const remote = view?.iosRemote;
  if (!remote?.active || !remote.session) return null;
  return <div role="status" data-testid="ios-remote-drive-banner"
    style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 9400, display: 'flex', alignItems: 'center', gap: 8, maxWidth: 'min(420px, calc(100vw - 32px))',
      background: 'var(--surface)', border: '1px solid var(--warn)', borderRadius: 12, boxShadow: 'var(--shadow)', padding: '8px 10px', fontSize: 12.5, color: 'var(--ink)' }}>
    <Smartphone className="w-4 h-4" style={{ color: 'var(--warn)', flex: 'none' }} />
    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{remote.session.deviceName}의 AI가 이 Mac의 iPhone을 조작 중입니다</span>
    <button type="button" data-testid="ios-remote-drive-banner-stop" disabled={busy}
      onClick={() => { setBusy(true); void iosRemoteDriveApi.stop().then(setView).catch(() => {}).finally(() => setBusy(false)); }}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, padding: '5px 10px', borderRadius: 8,
        border: '1px solid var(--line-2)', background: 'var(--raised)', color: 'var(--danger)', cursor: busy ? 'not-allowed' : 'pointer', flex: 'none' }}>
      <Square className="w-3.5 h-3.5" />멈추기
    </button>
  </div>;
}
