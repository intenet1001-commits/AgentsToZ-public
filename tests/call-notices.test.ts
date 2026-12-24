import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {CALL_ENDED_LABELS, callEndedEdge} from '../src/useDeviceNotifyCallEnded';
import {KAT_STATUS_POLL_LIMIT_MS, KAT_STATUS_SLOW_POLL_LIMIT_MS, KAT_STATUS_SLOW_POLL_MS, claimKatUnknownDialHere, forgetKatDialedHere, katCallPhase,
  katStatusPollDelay, katWasDialedHere, markKatDialedHere, setKatUnknownDialHere} from '../src/delegatedPhonePilotProtocol';
import {PHONE_NOTICE_AI_SILENT, PHONE_NOTICE_PEER_SILENT, PHONE_NOTICE_WINDOWS_MS} from '../src/delegatedPhoneGemini';
import {deviceNotice} from '../src/deviceNotify';

// r9-call-notices (2026-12-01): 「통화가 끝났을 때」 in every call variant, pop-out card regions, and the silence-hint windows.
const source = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');

test('a call-ended notice needs a live call reaching ended', () => {
  for (const live of ['dial-requested', 'awaiting-connection', 'starting-ai', 'ai', 'taking-over', 'handoff-unconfirmed', 'human', 'ending'])
    expect(callEndedEdge(live, 'ended')).toBe(true);
  expect(callEndedEdge(undefined, 'ended')).toBe(false); // a first look at an ended call
  expect(callEndedEdge('review', 'ended')).toBe(false);
  expect(callEndedEdge('ended', 'ended')).toBe(false);
  expect(callEndedEdge('ai', 'failed')).toBe(false);
  expect(callEndedEdge('ai', 'unknown')).toBe(false);
  expect(callEndedEdge('ai', undefined)).toBe(false);
});

test('KAT statuses as call phases: only a call that took place ends; a restored request has no phase until read', () => {
  expect(katCallPhase(null, true)).toBe('dial-requested');
  expect(katCallPhase(null, false)).toBeUndefined();
  for (const status of ['RINGING', 'CONNECTED', 'IN_PROGRESS', 'queued', 'SOMETHING_NEW']) expect(katCallPhase(status, false)).toBe('ai');
  for (const status of ['COMPLETED', 'ended', 'DONE', 'SUCCESS']) expect(katCallPhase(status, false)).toBe('ended');
  for (const status of ['NO_ANSWER', 'BUSY', 'REJECTED', 'FAILED', 'CANCELED']) expect(katCallPhase(status, true)).toBe('failed');
  // Dialed here and KAT's first answer is already the end: still an edge (dial-requested → ended).
  expect(callEndedEdge(katCallPhase(null, true), katCallPhase('COMPLETED', true))).toBe(true);
  // Restored from before and first read COMPLETED: no edge.
  expect(callEndedEdge(katCallPhase(null, false), katCallPhase('COMPLETED', false))).toBe(false);
});

test('each variant has a fixed short label, and the notice never carries who was called', () => {
  expect(CALL_ENDED_LABELS).toEqual({usb: 'iPhone 회선', kakao: '카카오 보이스톡', kat: 'KAT Cloud', practice: '연습 통화'});
  for (const label of Object.values(CALL_ENDED_LABELS)) {
    expect(label.length).toBeLessThanOrEqual(40);
    expect(deviceNotice('call-ended', {label}).body).toBe(`${label} · 통화 기록을 확인하세요.`);
  }
});

test('every call UI feeds the notice with its variant', () => {
  expect(source('src/components/DockDelegatedPhoneKat.tsx')).toContain("useDeviceNotifyCallEnded(receipt?.phase==='accepted'?katCallPhase(status??null,dialedHere):undefined,'kat')");
  expect(source('src/components/DockDelegatedPhoneKat.tsx')).toContain('const dialedHere=katWasDialedHere(receipt?.requestId);');
  expect(source('src/components/DockDelegatedPhonePilot.tsx')).toContain("useDeviceNotifyCallEnded(phase,kakaoCall?'kakao':'usb')");
  expect(source('src/components/DockDelegatedPhone.tsx')).toContain("useDeviceNotifyCallEnded(state.phase,'practice')");
  // The KakaoTalk panel only finds the friend; the call it starts lives in the pilot's state (channel 'kakao').
  expect(source('src/components/DockDelegatedPhoneKakao.tsx')).toContain('start(target.token)');
});

test('both pop-out windows mount their own card region', () => {
  for (const path of ['src/VoicePopoutApp.tsx', 'src/WorkroomPopoutApp.tsx']) {
    const text = source(path);
    expect(text).toContain('<DeviceNotifyCards placement="popout"/>');
    expect(text).toContain("useDeviceNotifySurface('mac',deviceNotifyLocal)");
    expect(text).not.toContain('this window has no card region');
  }
  const css = source('src/DeviceNotifySettings.css');
  expect(css).toContain('.device-notify-cards--popout');
  expect(css.slice(css.indexOf('.device-notify-cards--popout'), css.indexOf('}', css.indexOf('.device-notify-cards--popout')))).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('the silence windows are one exported estimate, and the hints say so', () => {
  expect(PHONE_NOTICE_WINDOWS_MS).toEqual({peer: 10_000, ai: 7_000});
  expect(Object.isFrozen(PHONE_NOTICE_WINDOWS_MS)).toBe(true);
  expect(PHONE_NOTICE_PEER_SILENT).toContain('추정');
  expect(PHONE_NOTICE_AI_SILENT).toContain('추정');
  // Silence is what was measured; the hint must not claim the other side cannot hear.
  expect(PHONE_NOTICE_PEER_SILENT).not.toContain('듣지 못하는 것 같습니다');
  expect(PHONE_NOTICE_PEER_SILENT).toContain('수 있습니다');
  const relay = source('src/delegatedPhoneGemini.ts');
  expect(relay).toContain('options.noticeMs??PHONE_NOTICE_WINDOWS_MS');
  expect(relay).not.toMatch(/peer:10_000,ai:7_000/);
});

test('a KAT call longer than 10 minutes is still read (once a minute) so its end is said; reading stops at the slow limit', () => {
  expect(katStatusPollDelay(0, 0)).toBe(3_000);
  expect(katStatusPollDelay(9, 60_000)).toBe(10_000);
  expect(katStatusPollDelay(50, KAT_STATUS_POLL_LIMIT_MS)).toBe(KAT_STATUS_SLOW_POLL_MS);
  expect(katStatusPollDelay(50, 11.5 * 60_000)).toBe(60_000);
  expect(katStatusPollDelay(99, KAT_STATUS_SLOW_POLL_LIMIT_MS)).toBeUndefined();
  // The (a) scenario: IN_PROGRESS at 10:00, COMPLETED at 11:30 — a read still happens after 11:30, and the phase edge holds.
  let elapsed = 0, step = 0;
  const reads: number[] = [];
  while (elapsed < 12 * 60_000) { const delay = katStatusPollDelay(step++, elapsed)!; elapsed += delay; reads.push(elapsed); }
  expect(reads.some(at => at >= 11.5 * 60_000)).toBe(true);
  expect(callEndedEdge(katCallPhase('IN_PROGRESS', true), katCallPhase('COMPLETED', true))).toBe(true);
});

test('「this page dialed it」 survives a KAT panel remount and is forgotten once the end was seen', () => {
  expect(katWasDialedHere('kat-r1')).toBe(false);
  markKatDialedHere('kat-r1');
  // Remount: status unread again, the restored receipt has the same id → live, so a first COMPLETED read is an edge.
  expect(callEndedEdge(katCallPhase(null, katWasDialedHere('kat-r1')), katCallPhase('COMPLETED', katWasDialedHere('kat-r1')))).toBe(true);
  forgetKatDialedHere('kat-r1');
  expect(callEndedEdge(katCallPhase(null, katWasDialedHere('kat-r1')), katCallPhase('COMPLETED', false))).toBe(false);
  expect(katWasDialedHere(undefined)).toBe(false);
});

test('a dial whose outcome was unknown, re-checked as accepted, counts as placed here — only then', () => {
  setKatUnknownDialHere(true);
  claimKatUnknownDialHere({phase: 'unknown'}); // still unknown: keep waiting
  claimKatUnknownDialHere({phase: 'accepted', requestId: 'kat-u1'});
  expect(katWasDialedHere('kat-u1')).toBe(true);
  forgetKatDialedHere('kat-u1');
  // Without an unknown dial from this page, an accepted receipt is restored from before.
  claimKatUnknownDialHere({phase: 'accepted', requestId: 'kat-u2'});
  expect(katWasDialedHere('kat-u2')).toBe(false);
  setKatUnknownDialHere(true);
  claimKatUnknownDialHere({phase: 'rejected'});
  claimKatUnknownDialHere({phase: 'accepted', requestId: 'kat-u3'});
  expect(katWasDialedHere('kat-u3')).toBe(false);
});

test('pop-out cards start below the window\'s top row, and the design guide quotes the current silence wording', () => {
  const css = source('src/DeviceNotifySettings.css');
  const rule = css.slice(css.indexOf('.device-notify-cards--popout {'), css.indexOf('}', css.indexOf('.device-notify-cards--popout {')));
  expect(rule).toContain('var(--popout-titlebar-height, 40px)');
  const guide = source('docs/design/delegated-phone-2026-11-13/README.md');
  expect(guide).toContain(PHONE_NOTICE_PEER_SILENT.split('. ')[0]!);
  expect(guide).not.toContain('AI 음성을 듣지 못하는 것 같습니다');
});
