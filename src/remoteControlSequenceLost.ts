/**
 * The Mac's answer to a phone message that arrives past a missing sequence (src/remoteControlInternetAgent.ts
 * `sequenceLostRefusal`): one of the phone's earlier messages expired at the relay (ten minutes) while the Mac could not
 * read it — asleep, off, or busy restarting. Nothing past the gap ran. Shared by the Mac (sends it) and the phone
 * controller (src/remoteControlRelayController.ts, which repairs the gap with a pairing checkpoint on seeing it), so the
 * phone bundle never imports the Mac host agent.
 */
export const REMOTE_CONTROL_SEQUENCE_LOST_CODE = 'REMOTE_CONTROL_SEQUENCE_LOST';
export const REMOTE_CONTROL_SEQUENCE_LOST_MESSAGE = 'Mac이 이 휴대폰이 보낸 요청 일부를 받지 못해(Mac이 오래 응답하지 않는 동안 만료) 이 연결을 안전하게 이어갈 수 없습니다. Mac의 외부 인터넷 QR 원격제어에서 새 QR을 스캔해 다시 연결하세요.';
