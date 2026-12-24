import {useEffect, useMemo, useRef, useState} from 'react';
import {RemoteCheckedTime, phoneCheckedAtWords} from './RemoteCheckedTime';
import type {AiTerminalRequest, AiTerminalResponse} from './aiTerminalProtocol';
import {HostGlyphIcon, HostLinkChip} from './RemoteHostGlyph';
import type {HostGlyph, HostLinkView} from './remoteHostLink';
import {remoteActivitySupportCache} from './useRemoteWorkroomActivity';
import {createFleetActivityReader, fleetWaitingSummary, type FleetActivityState, type FleetWaitingRow, type FleetWaitingSummary} from './remoteFleetActivity';
import {REMOTE_ACTIVITY_ACK_KEY, readRemoteActivityAcks, remoteActivityRowName, subscribeRemoteActivityAcks} from './remoteWorkroomActivity';

/** How often the reader is asked whether a read is due (each Mac keeps its own 15 s / 30 s pace). */
const FLEET_TICK_MS = 5_000;

export interface FleetReadyMac {hostId: string; name: string; projects: readonly {controlId: string; name: string}[]}

/** One of the selected Mac's own rows that waits for an answer (from its 에이전트 list, already read — nothing new asked). */
export interface LocalWaitingRow {ref: string; label: string; state: string}

/**
 * The other Macs' Workroom states for this page (src/remoteFleetActivity.ts). Called once in the portal; its summary feeds
 * the Home strip, the Workroom strip and the Mac tabs' badges. `ready` is the other Macs that may be asked now (built each
 * render — the effects key on its host-id string, never on the array: the `list` storm, docs/claude/workroom.md).
 */
export function useRemoteFleetActivity({ready, send}: {
  ready: readonly FleetReadyMac[];
  send: (hostId: string, request: AiTerminalRequest) => Promise<AiTerminalResponse>;
}): FleetWaitingSummary {
  const [state, setState] = useState<FleetActivityState>({});
  const [acksVersion, setAcksVersion] = useState(0);
  const sendRef = useRef(send); sendRef.current = send;
  const readyRef = useRef(ready); readyRef.current = ready;
  const readyKey = ready.map(mac => mac.hostId).join(',');
  const reader = useMemo(() => createFleetActivityReader({send: (hostId, request) => Promise.resolve().then(() => sendRef.current(hostId, request)), support: remoteActivitySupportCache}, setState), []);
  useEffect(() => () => reader.dispose(), [reader]);
  useEffect(() => {
    const tick = () => reader.tick(readyRef.current.map(mac => mac.hostId), document.visibilityState !== 'hidden');
    tick();
    const timer = setInterval(tick, FLEET_TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [reader, readyKey]);
  // This phone's acknowledgments of every Mac (the same store the selected Mac's surfaces write).
  useEffect(() => {
    const off = subscribeRemoteActivityAcks(() => setAcksVersion(value => value + 1));
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === REMOTE_ACTIVITY_ACK_KEY) setAcksVersion(value => value + 1); };
    window.addEventListener('storage', onStorage);
    return () => { off(); window.removeEventListener('storage', onStorage); };
  }, []);
  const projectsKey = JSON.stringify(ready.map(mac => [mac.hostId, mac.name, mac.projects.map(p => [p.controlId, p.name])]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => fleetWaitingSummary(readyRef.current, state, readRemoteActivityAcks), [state, projectsKey, acksVersion]);
}

/**
 * 「다른 Mac에서 기다리는 작업」: questions and finished turns on the Macs this phone is not looking at, one tap to that
 * Mac's session (a question lands on the answer keys). Also shows when a Mac's status could not be read.
 */
export function RemoteFleetWaiting({summary, onOpen, place, links = {}, local}: {
  summary: FleetWaitingSummary;
  /** Each Mac's glyph and measured link (src/remoteHostLink.ts), by host id; nothing is asked for it. */
  links?: Readonly<Record<string, {glyph: HostGlyph; link: HostLinkView}>>;
  onOpen: (row: FleetWaitingRow) => void;
  /** Which page shows it (its test id): Home or the Workroom tab. */
  place: 'home' | 'workroom';
  /** Home only (uxp-pb, 2026-12-01): the selected Mac's own 답 필요 rows, listed first; the block is then 「기다리는 작업」. */
  local?: {hostName: string; rows: readonly LocalWaitingRow[]; onOpen: (row: LocalWaitingRow) => void};
}) {
  const working = summary.macs.filter(mac => mac.working > 0);
  const failed = summary.macs.filter(mac => mac.failed);
  const localRows = local?.rows ?? [];
  const waiting = localRows.length + summary.rows.length + summary.more;
  if (waiting === 0 && working.length === 0 && failed.length === 0) return null;
  const title = local ? '기다리는 작업' : '다른 Mac에서 기다리는 작업';
  return <section className="workspace-workroom-feed workspace-fleet-waiting" aria-label={title} data-testid={`remote-fleet-waiting-${place}`}>
    <div className="workspace-workroom-feed__head"><div><h2>{title} <span>{waiting || ''}</span></h2>
      <small className="workspace-fleet-waiting-macs">{summary.macs.map((mac, index) => <span key={mac.hostId} className="workspace-fleet-waiting-mac" data-testid="remote-fleet-waiting-mac" data-host={mac.hostId}>
        {index > 0 && <span aria-hidden="true"> / </span>}{links[mac.hostId] && <HostGlyphIcon glyph={links[mac.hostId]!.glyph}/>}{mac.hostName}
        {links[mac.hostId] && <HostLinkChip view={links[mac.hostId]!.link} testId="remote-fleet-waiting-link" compact/>}
        {mac.readAt ? <> · <RemoteCheckedTime at={mac.readAt}/></> : ''}</span>)}</small></div></div>
    {failed.map(mac => <p key={mac.hostId} role="status" className="workspace-workroom-feed__status" data-testid="remote-fleet-waiting-stale" data-host={mac.hostId}>
      {mac.hostName}의 워크룸 상태를 확인하지 못했습니다.{mac.readAt ? ` ${phoneCheckedAtWords(mac.readAt)}에 확인한 상태입니다.` : ''}</p>)}
    {localRows.map(row => <button type="button" className="workspace-workroom-feed__row" key={`local:${row.ref}`} data-testid="remote-home-waiting-local-row"
      data-session-id={row.ref} data-tone="needs-answer" onClick={() => local!.onOpen(row)} aria-label={remoteActivityRowName(`${local!.hostName} · ${row.label}`, row.state, '')}>
      <span className="workspace-workroom-feed__dot" data-tone="needs-answer" aria-hidden="true"/>
      <span><strong>{row.label}</strong><small>{row.state} · {local!.hostName}</small></span><span aria-hidden="true">›</span>
    </button>)}
    {summary.rows.map(row => {
      const state = row.presentation.label;
      return <button type="button" className="workspace-workroom-feed__row" key={`${row.hostId}:${row.session.id}`} data-testid="remote-fleet-waiting-row"
        data-host={row.hostId} data-session-id={row.session.id} data-tone={row.presentation.tone} onClick={() => onOpen(row)}
        aria-label={remoteActivityRowName(`${row.hostName} · ${row.label}`, state, '')}>
        <span className="workspace-workroom-feed__dot" data-tone={row.presentation.tone} aria-hidden="true"/>
        <span><strong>{row.label}</strong><small>{state} · {links[row.hostId] && <HostGlyphIcon glyph={links[row.hostId]!.glyph}/>}{row.hostName}</small></span><span aria-hidden="true">›</span>
      </button>;
    })}
    {summary.more > 0 && <p className="workspace-workroom-feed__note">그 밖에 {summary.more}개 — 그 Mac의 워크룸에서 확인하세요.</p>}
    {working.length > 0 && <p className="workspace-workroom-feed__note" data-testid="remote-fleet-waiting-working">
      작업 중 · {working.map(mac => `${mac.hostName} ${mac.working}개`).join(' · ')}</p>}
  </section>;
}
