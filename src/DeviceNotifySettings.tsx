/**
 * 「알림 · 이 기기」 — the per-device notification screen of the Mac app (앱 설정 → 알림) and the phone portal (설정), and the
 * card region both mount (r8-wr-notify, 2026-12-01; docs/claude/workroom.md 「기기별 알림 설정」). Rules and words:
 * src/deviceNotify.ts; delivery: src/deviceNotifyRuntime.ts. Every line here says what this device can really do.
 */
import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
  DEVICE_NOTIFY_COPY, DEVICE_NOTIFY_EVENTS, DEVICE_NOTIFY_EVENT_LABELS, DEVICE_NOTIFY_PUSH_COPY, DEVICE_NOTIFY_SOURCES, defaultDeviceNotifySettings,
  deviceNotifyClock, deviceNotifyMinutes, deviceNotifyPhonePushNote, deviceNotifySystemNote, deviceNotifyTestNote,
  type DeviceNotifySettings as Settings, type DeviceNotifySurface,
} from './deviceNotify';
import {normalizeDeviceBannerResult, normalizeDeviceBannerStatus, normalizeDeviceNotifyHostAnswer} from './deviceNotifyBanner';
import {
  configureDeviceNotify, deviceNotifyCards, deviceNotifyHostEvents, deviceNotifyMacBanner, deviceNotifySettingsStored, deviceNotifySystem, dismissDeviceNotifyCard,
  mountDeviceNotifyCards, readDeviceNotifySettings, requestDeviceNotifySystem, subscribeDeviceNotifyCapability, subscribeDeviceNotifyCards, subscribeDeviceNotifySettings,
  testDeviceNotify, writeDeviceNotifySettings, type DeviceNotifyMacBanner, type DeviceNotifyMacHost,
} from './deviceNotifyRuntime';
import {WORKROOM_PUSH_CHOICES, WORKROOM_PUSH_CHOICE_LABELS, normalizeWorkroomPushSettings, workroomPushNote, type WorkroomPushChoice, type WorkroomPushSettings} from './workroomPush';
import './DeviceNotifySettings.css';

/** The Mac app's local usage route (`/api/agent-runtime/weekly-usage`): `workroom-alerts`, `device-banner` and `device-notify`. */
export type DeviceNotifyLocalRequest = (body: Record<string, unknown>) => Promise<unknown>;

const banners = new WeakMap<DeviceNotifyLocalRequest, DeviceNotifyMacBanner>();
/** The Mac banner over the local route. An older sidecar refuses the operation: no banner, said as such. */
export function deviceNotifyMacBannerOver(request: DeviceNotifyLocalRequest): DeviceNotifyMacBanner {
  let banner = banners.get(request);
  if (!banner) {
    banner = {
      status: async () => { try { return normalizeDeviceBannerStatus(await request({operation: 'device-banner'})).available; } catch { return false; } },
      show: async (event, input) => normalizeDeviceBannerResult(await request({operation: 'device-banner', event, ...(input.label ? {label: input.label.slice(0, 200)} : {}),
        ...(typeof input.exact === 'boolean' ? {exact: input.exact} : {})})).shown,
    };
    banners.set(request, banner);
  }
  return banner;
}

const hosts = new WeakMap<DeviceNotifyLocalRequest, DeviceNotifyMacHost>();
/** This Mac's host over the local route (src/deviceNotifyMacHost.ts). An older sidecar or a desktop without one refuses: it tells nothing. */
export function deviceNotifyMacHostOver(request: DeviceNotifyLocalRequest): DeviceNotifyMacHost {
  let host = hosts.get(request);
  if (!host) {
    host = {sync: async settings => normalizeDeviceNotifyHostAnswer(await request({operation: 'device-notify', settings}))};
    hosts.set(request, host);
  }
  return host;
}

const defaults = defaultDeviceNotifySettings();
export function useDeviceNotifySettings(): Settings {
  return useSyncExternalStore(subscribeDeviceNotifySettings, readDeviceNotifySettings, () => defaults);
}

/** Says which surface this page is, once (the Mac app's main window and the phone portal). Pop-outs only announce. */
export function useDeviceNotifySurface(surface: DeviceNotifySurface, local?: DeviceNotifyLocalRequest): void {
  useEffect(() => {
    configureDeviceNotify({surface, ...(local ? {macBanner: deviceNotifyMacBannerOver(local), ...(surface === 'mac' ? {macHost: deviceNotifyMacHostOver(local)} : {})} : {})});
  }, [surface, local]);
}

/** The notices as cards over the page: newest last, each dismissible, the oldest leaves by itself after a while on screen. */
/**
 * `placement="popout"`: the voice dock and Workroom pop-out windows (small, their own runtime). Same cards, tighter to the window's
 * edge so they cover less of a narrow window. Each window has its own region: a notice shows in the window whose page saw it.
 */
export function DeviceNotifyCards({holdMs = 12_000, placement = 'page'}: {holdMs?: number; placement?: 'page' | 'popout'}) {
  const cards = useSyncExternalStore(subscribeDeviceNotifyCards, deviceNotifyCards, deviceNotifyCards);
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => mountDeviceNotifyCards(), []);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  const oldest = cards[0]?.id;
  // Only time on screen counts: a card that arrived while the page was hidden is still there when the person comes back.
  useEffect(() => {
    if (oldest === undefined || !visible) return;
    const timer = setTimeout(() => dismissDeviceNotifyCard(oldest), holdMs);
    return () => clearTimeout(timer);
  }, [oldest, visible, holdMs]);
  return <div className={placement === 'popout' ? 'device-notify-cards device-notify-cards--popout' : 'device-notify-cards'} data-testid="device-notify-cards" data-placement={placement} role="status" aria-live="polite">
    {cards.map(card => <div key={card.id} className="device-notify-card" data-testid="device-notify-card" data-event={card.notice.event}>
      <div><strong>{card.notice.title}</strong><span>{card.notice.body}</span></div>
      <button type="button" aria-label={`알림 닫기: ${card.notice.title}`} onClick={() => dismissDeviceNotifyCard(card.id)}>×</button>
    </div>)}
  </div>;
}

function MacPush({local, settings}: {local: DeviceNotifyLocalRequest; settings: Settings}) {
  const [push, setPush] = useState<WorkroomPushSettings | null | undefined>(undefined);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const send = useCallback(async (body: Record<string, unknown>, quietly = false) => {
    if (!quietly) { setBusy(true); setError(''); }
    try {
      const next = normalizeWorkroomPushSettings(await local({operation: 'workroom-alerts', ...body}));
      if (!next) throw Error(DEVICE_NOTIFY_PUSH_COPY.failed);
      if (alive.current) setPush(next);
    } catch (cause) {
      // The first read failing means this device has no Workroom push (Windows, an older sidecar): said, not offered.
      if (alive.current) { if (quietly) setPush(null); else setError(cause instanceof Error && cause.message ? cause.message : DEVICE_NOTIFY_PUSH_COPY.failed); }
    } finally { if (alive.current && !quietly) setBusy(false); }
  }, [local]);
  useEffect(() => { void send({}, true); }, [send]);
  if (push === undefined) return null;
  if (push === null) return <section className="device-notify-push" data-testid="device-notify-push" data-state="unsupported">
    <h4>{DEVICE_NOTIFY_PUSH_COPY.title}</h4><p className="device-notify-note">{DEVICE_NOTIFY_PUSH_COPY.unsupported}</p>
  </section>;
  const kinds = push.kinds, quietOffered = Object.hasOwn(push, 'quiet');
  const span = {start: settings.quiet.start, end: settings.quiet.end}, spanValid = span.start !== span.end;
  const differs = !!push.quiet && (push.quiet.start !== span.start || push.quiet.end !== span.end);
  return <section className="device-notify-push" data-testid="device-notify-push" data-state={push.enabled ? 'on' : 'off'}>
    <h4>{DEVICE_NOTIFY_PUSH_COPY.title}</h4>
    <label className="device-notify-row"><input type="checkbox" data-testid="device-notify-push-toggle" checked={push.enabled} disabled={busy}
      onChange={event => void send({enabled: event.target.checked})}/><span>{DEVICE_NOTIFY_PUSH_COPY.toggle}</span></label>
    {push.enabled && <p className="device-notify-note" data-testid="device-notify-push-note" role="status">{workroomPushNote(push)}</p>}
    {push.enabled && kinds && <fieldset className="device-notify-group" data-testid="device-notify-push-kinds"><legend>푸시로 알릴 때</legend>
      {WORKROOM_PUSH_CHOICES.map(choice => {
        const checked = kinds.includes(choice), last = checked && kinds.length === 1;
        return <label key={choice} className="device-notify-row"><input type="checkbox" checked={checked} disabled={busy || last} data-kind={choice}
          title={last ? '하나는 켜 두어야 합니다. 모두 끄려면 「휴대폰 푸시 보내기」를 끄세요.' : undefined}
          onChange={event => void send({kinds: WORKROOM_PUSH_CHOICES.filter(k => k === choice ? event.target.checked : kinds.includes(k)) as WorkroomPushChoice[]})}/>
          <span>{WORKROOM_PUSH_CHOICE_LABELS[choice]}</span></label>;
      })}
    </fieldset>}
    {push.enabled && quietOffered && <>
      <label className="device-notify-row"><input type="checkbox" data-testid="device-notify-push-quiet" checked={!!push.quiet} disabled={busy || (!push.quiet && !spanValid)}
        onChange={event => void send({quiet: event.target.checked ? span : null})}/>
        <span>{DEVICE_NOTIFY_PUSH_COPY.quiet}{push.quiet ? ` · ${deviceNotifyClock(push.quiet.start)}–${deviceNotifyClock(push.quiet.end)}` : ''}</span></label>
      {differs && spanValid && <button type="button" className="device-notify-button" data-testid="device-notify-push-quiet-sync" disabled={busy}
        onClick={() => void send({quiet: span})}>푸시도 {deviceNotifyClock(span.start)}–{deviceNotifyClock(span.end)}로 맞추기</button>}
    </>}
    <p className="device-notify-note">{DEVICE_NOTIFY_PUSH_COPY.noCategory}</p>
    {error && <p className="device-notify-error" role="alert">{error}</p>}
  </section>;
}

export function DeviceNotifySettings({surface, local, nativeApp = false}: {
  surface: DeviceNotifySurface;
  /** Mac app only: the local usage route (Workroom push switch and the Mac banner). */
  local?: DeviceNotifyLocalRequest;
  /** Phone only: this page runs inside the AgentsToZ iPhone app. */
  nativeApp?: boolean;
}) {
  // Also says the surface itself, so the screen is right wherever it is mounted (the same banner object: asked about once).
  useDeviceNotifySurface(surface, surface === 'mac' ? local : undefined);
  const settings = useDeviceNotifySettings();
  const capability = useCallback(() => `${deviceNotifySystem()}|${deviceNotifyMacBanner()}|${deviceNotifyHostEvents().join()}`, []);
  const state = useSyncExternalStore(subscribeDeviceNotifyCapability, capability, () => 'unsupported|null|');
  const system = state.split('|')[0] as ReturnType<typeof deviceNotifySystem>;
  const macBanner = surface === 'mac' ? deviceNotifyMacBanner() : false;
  // The app's host tells about a question itself (also while the window is hidden): the line says so.
  const hostTells = surface === 'mac' && (state.split('|')[2] ?? '').split(',').includes('needs-answer');
  // Inside the iPhone app the web portal's lines (「이 브라우저·앱 화면」, 「iPhone 앱 푸시가 맡습니다」) named the wrong thing.
  const iosApp = surface === 'phone' && nativeApp;
  const [test, setTest] = useState(''), [testing, setTesting] = useState(false);
  const sources = DEVICE_NOTIFY_SOURCES[surface];
  const save = (next: Settings) => { writeDeviceNotifySettings(next); };
  const setClock = (edge: 'start' | 'end', value: string) => {
    const minutes = deviceNotifyMinutes(value);
    if (minutes !== null) save({...settings, quiet: {...settings.quiet, [edge]: minutes}});
  };
  const runTest = async () => {
    setTesting(true); setTest('');
    try { const result = await testDeviceNotify(); setTest(deviceNotifyTestNote(result.channel, result.failed)); }
    finally { setTesting(false); }
  };
  const sameClock = settings.quiet.start === settings.quiet.end;
  return <section className="device-notify" data-testid="device-notify-settings" data-surface={surface} aria-labelledby="device-notify-heading">
    <h3 id="device-notify-heading">{DEVICE_NOTIFY_COPY.title}</h3>
    <p className="device-notify-note">{DEVICE_NOTIFY_COPY.lead[surface]}</p>
    <label className="device-notify-row device-notify-main"><input type="checkbox" data-testid="device-notify-enabled" checked={settings.enabled}
      onChange={event => save({...settings, enabled: event.target.checked})}/><span>{DEVICE_NOTIFY_COPY.enable}</span></label>
    {!deviceNotifySettingsStored() && <p className="device-notify-error" role="alert">이 브라우저가 저장을 막아, 이 선택은 화면을 닫으면 사라집니다.</p>}
    <fieldset className="device-notify-group" data-testid="device-notify-events" disabled={!settings.enabled}><legend>{DEVICE_NOTIFY_COPY.events}</legend>
      {DEVICE_NOTIFY_EVENTS.map(event => {
        const sourced = sources.includes(event);
        return <div key={event} className="device-notify-event">
          <label className="device-notify-row"><input type="checkbox" data-testid={`device-notify-event-${event}`} data-event={event} checked={sourced && settings.events[event]} disabled={!sourced}
            aria-describedby={sourced ? undefined : `device-notify-nosource-${event}`}
            onChange={change => save({...settings, events: {...settings.events, [event]: change.target.checked}})}/><span>{DEVICE_NOTIFY_EVENT_LABELS[event]}</span></label>
          {!sourced && <p className="device-notify-note" id={`device-notify-nosource-${event}`} data-testid={`device-notify-nosource-${event}`}>{DEVICE_NOTIFY_COPY.noSource[event]}</p>}
        </div>;
      })}
    </fieldset>
    <fieldset className="device-notify-group" data-testid="device-notify-quiet" disabled={!settings.enabled}><legend>{DEVICE_NOTIFY_COPY.quiet}</legend>
      <label className="device-notify-row"><input type="checkbox" data-testid="device-notify-quiet-enabled" checked={settings.quiet.enabled}
        onChange={event => save({...settings, quiet: {...settings.quiet, enabled: event.target.checked}})}/><span>{DEVICE_NOTIFY_COPY.quiet} 쓰기</span></label>
      <div className="device-notify-clocks">
        <label>{DEVICE_NOTIFY_COPY.quietFrom}<input type="time" data-testid="device-notify-quiet-start" value={deviceNotifyClock(settings.quiet.start)} onChange={event => setClock('start', event.target.value)}/></label>
        <label>{DEVICE_NOTIFY_COPY.quietTo}<input type="time" data-testid="device-notify-quiet-end" value={deviceNotifyClock(settings.quiet.end)} onChange={event => setClock('end', event.target.value)}/></label>
      </div>
      <p className="device-notify-note">{sameClock ? '시작과 끝이 같으면 방해 금지 시간이 없는 것으로 봅니다.' : DEVICE_NOTIFY_COPY.quietHint}</p>
    </fieldset>
    <div className="device-notify-group" data-testid="device-notify-channel">
      <p className="device-notify-note" data-testid="device-notify-system" data-system={system} data-mac-banner={String(macBanner)} role="status">{deviceNotifySystemNote(system, surface, macBanner, iosApp)}</p>
      {system === 'default' && <button type="button" className="device-notify-button" data-testid="device-notify-allow" onClick={() => void requestDeviceNotifySystem()}>시스템 알림 허용하기</button>}
      <p className="device-notify-note" data-testid="device-notify-alive">{hostTells ? DEVICE_NOTIFY_COPY.alive.macHost : iosApp ? DEVICE_NOTIFY_COPY.alive.iosApp : DEVICE_NOTIFY_COPY.alive[surface]}</p>
      <button type="button" className="device-notify-button" data-testid="device-notify-test" disabled={testing} onClick={() => void runTest()}>{DEVICE_NOTIFY_COPY.test}</button>
      {test && <p className="device-notify-note" data-testid="device-notify-test-result" role="status">{test}</p>}
    </div>
    {surface === 'mac' && local && <MacPush local={local} settings={settings}/>}
    {surface === 'mac' && !local && <section className="device-notify-push" data-testid="device-notify-push" data-state="unsupported"><h4>{DEVICE_NOTIFY_PUSH_COPY.title}</h4>
      <p className="device-notify-note">{DEVICE_NOTIFY_PUSH_COPY.unsupported}</p></section>}
    {surface === 'phone' && <section className="device-notify-push" data-testid="device-notify-push" data-state={nativeApp ? 'native' : 'web'}>
      <h4>휴대폰 푸시</h4><p className="device-notify-note" data-testid="device-notify-phone-push">{deviceNotifyPhonePushNote(nativeApp)}</p></section>}
  </section>;
}
