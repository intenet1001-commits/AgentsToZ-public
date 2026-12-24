import {expect,test} from 'bun:test';
import {BOT_SEND_MISSING_TEXT,BOT_SEND_UNKNOWN_TEXT,remoteBotsEmptyText,remoteBotsHostLine,remoteBotsLabel} from '../src/remoteBotChatText';
import {communityDeviceRows} from '../src/communityDeviceRef';

test('the phone names the Mac the bots run on, never 「이 기기」', () => {
  expect(remoteBotsLabel('아젠투지1호')).toBe('아젠투지1호의 봇');
  expect(remoteBotsLabel('  1호  Mac ')).toBe('1호 Mac의 봇');
  for (const missing of [undefined, null, '', '   ']) expect(remoteBotsLabel(missing)).toBe('Mac의 봇');
  expect(remoteBotsHostLine('1호')).toBe('이 봇들은 「1호」에서 실행됩니다.');
  expect(remoteBotsHostLine(null)).toBe('이 봇들은 「Mac」에서 실행됩니다.');
});

test('the empty bot list gives the Mac-side next step, including the OPS rule for general bots', () => {
  const empty = remoteBotsEmptyText('1호');
  expect(empty).toStartWith('1호에서 이 휴대폰에 허용된 봇이 없습니다.');
  expect(empty).toContain('「화면 등록」 또는 「QR 연결 관리」');
  expect(empty).toContain('아젠투지봇 대화 권한과 봇의 프로젝트');
  expect(empty).toContain('범용 봇은 OPS 프로젝트를 허용해야');
  expect(empty).not.toContain('이 기기');
  expect(remoteBotsEmptyText(undefined)).toStartWith('Mac에서 이 휴대폰에');
});

test('an unknown send says check first; only a missing receipt explains the same-ID resend', () => {
  expect(BOT_SEND_UNKNOWN_TEXT).toContain('다시 보내지 말고');
  expect(BOT_SEND_UNKNOWN_TEXT).toContain('「전송 결과 확인」');
  expect(BOT_SEND_UNKNOWN_TEXT).not.toContain('같은 요청 다시 보내기');
  expect(BOT_SEND_MISSING_TEXT).toContain('「같은 요청 다시 보내기」');
  expect(BOT_SEND_MISSING_TEXT).toContain('같은 요청 번호');
});

test('the Mac lists a device with both an OPS and a project endpoint once (no false twin on the phone)', () => {
  const rows = communityDeviceRows([
    {endpointId: 'ep-project', deviceId: 'dev-3', displayName: '아젠투지3호-회사 / blog', kind: 'project', lastSeenAt: null},
    {endpointId: 'ep-ops', deviceId: 'dev-3', displayName: '아젠투지3호-회사 / 아젠투지(OPS)', kind: 'ops', lastSeenAt: null},
    {endpointId: 'ep-two', deviceId: 'dev-2', displayName: '아젠투지2호 / 아젠투지(OPS)', kind: 'ops', lastSeenAt: null},
  ], 'self');
  expect(rows.map(row => [row.deviceId, row.endpointId, row.kind])).toEqual([['dev-2', 'ep-two', 'ops'], ['dev-3', 'ep-ops', 'ops']]);
});
