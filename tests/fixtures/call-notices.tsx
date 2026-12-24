import React from 'react';
import {createRoot} from 'react-dom/client';
import {DeviceNotifyCards, useDeviceNotifySurface} from '../../src/DeviceNotifySettings';
import {DockDelegatedPhoneKat} from '../../src/components/DockDelegatedPhoneKat';
import {DockDelegatedPhonePilot} from '../../src/components/DockDelegatedPhonePilot';
import * as runtime from '../../src/deviceNotifyRuntime';
import '../../src/index.css';
import '../../src/VoicePopoutApp.css';

/**
 * Fixture of tests/call-notices-ui.mjs: the real KAT panel and the real pilot panel (Phone-app line or KakaoTalk voice talk)
 * inside the voice pop-out's markup, with the pop-out card region as VoicePopoutApp mounts it. Only the hosts are synthetic:
 * KAT answers from `window.__kat` in the page, the pilot route is answered by the harness (page.route).
 */
const params = new URLSearchParams(location.search);
const kase = params.get('case') ?? 'kat';
type KatScript = {receipt: unknown; dial: unknown; statuses: string[]; reads: number; actions: string[]};
// `receipt=<id>`: an accepted request restored from before; `statuses=A,B`: KAT's answers to the status reads in order.
const restored = params.get('receipt');
const kat: KatScript = {receipt: restored ? {phase: 'accepted', requestId: restored} : null, dial: {phase: 'accepted', requestId: 'kat-req-1'},
  statuses: (params.get('statuses') ?? 'COMPLETED').split(','), reads: 0, actions: []};
Object.assign(window, {__kat: kat, deviceNotify: runtime});
const katRequest = async (body: Record<string, unknown>) => {
  const action = String(body.action);
  kat.actions.push(action);
  if (action === 'kat.status') return {configured: true};
  if (action === 'kat.call-receipt') return {receipt: kat.receipt};
  if (action === 'kat.dial-form') return {token: 'form-1', groups: [1], agents: [], fields: [{name: 'phone', title: '받는 번호', type: 'string', required: true}]};
  // KAT keeps the accepted request (the receipt a remount reads). `dial=lost`: KAT accepted it but the answer never arrived.
  if (action === 'kat.dial') { kat.receipt = kat.dial; if (params.get('dial') === 'lost') throw Error('fixture: answer lost'); return kat.dial; }
  if (action === 'kat.call-status') { const status = kat.statuses[Math.min(kat.reads, kat.statuses.length - 1)]; kat.reads++; return {status}; }
  throw Error('fixture: ' + action);
};

function Root() {
  // As VoicePopoutApp: this page is the Mac surface with no local banner route; its own card region shows the notices.
  useDeviceNotifySurface('mac');
  // As the pilot's connection tabs: another tab unmounts the KAT panel, coming back mounts a new one.
  const [katShown, setKatShown] = React.useState(true);
  return <main className="voice-popout"><div className="voice-popout__content">
    {kase === 'kat' ? <>
        <button type="button" onClick={() => setKatShown(shown => !shown)}>{katShown ? '다른 탭' : 'KAT 탭'}</button>
        {katShown && <DockDelegatedPhoneKat request={katRequest}/>}
      </>
      : <DockDelegatedPhonePilot initial={{name: '', number: '', purpose: ''}} voiceBusy={false} close={() => {}}/>}
    <DeviceNotifyCards placement="popout"/>
  </div></main>;
}
createRoot(document.getElementById('root')!).render(<Root/>);
