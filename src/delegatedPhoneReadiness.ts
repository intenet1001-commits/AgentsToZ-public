import type {PhonePilotStatus} from './delegatedPhonePilotProtocol';

/**
 * 「발신 전 점검」: the readiness items a first-time USB call runs into, each with a name and a fixed fix.
 * `ok` was read on this Mac, `fix` needs the person, `later` cannot be read before the call (macOS asks, or the
 * Phone app's own menu decides) and is said up front so it is not a surprise.
 */
export type PhoneReadinessState = 'ok' | 'fix' | 'later';
export interface PhoneReadinessItem {
  id: 'helper' | 'phone-app' | 'iphone' | 'blackhole' | 'default-devices' | 'output' | 'korean-voice' | 'gemini-key' | 'gemini-live' | 'audio-permission' | 'call-route';
  label: string;
  state: PhoneReadinessState;
  fix?: string;
}
/** Result of the explicit 「Gemini 키 확인」 (a Live probe that writes nothing). */
export interface PhoneGeminiCheck {ok: boolean; message?: string}

export const BLACKHOLE_INSTALL = '터미널에서 brew install --cask blackhole-2ch로 설치한 뒤 Mac을 재시동하세요.';
export const PHONE_OUTPUT_FIX = '시스템 설정 → 사운드 → 출력에서 Mac 내장 스피커를 선택하세요. 상대 목소리를 내장 스피커에서 받아 AI에 보냅니다. AirPods·블루투스·모니터 스피커와 덮개를 닫은 MacBook은 지원하지 않습니다.';
/** ✓ wording: the system default output is a built-in device (speaker — or the wired headphone jack, which reads the same). */
export const PHONE_OUTPUT_BUILTIN = '시스템 기본 출력 = Mac 내장 장치';
export const PHONE_AUDIO_PERMISSION = '첫 통화에서 「연결·동의 확인, AI 시작」을 누르면 macOS가 시스템 오디오 녹음 권한을 묻습니다. 허용하세요. 거절했다면 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 아젠투지를 허용하세요.';
export const PHONE_CALL_ROUTE = '상대가 받으면 전화 앱 메뉴 막대의 비디오 → 마이크를 BlackHole 2ch, 출력을 Mac 내장 스피커로 고르세요. 「연결·동의 확인」 때 확인합니다.';
export const PHONE_GEMINI_KEY_FIX = 'Mac 앱 설정에서 Gemini Live를 연결하고 API 키를 저장하세요.';

export function phoneReadinessChecklist(status: PhonePilotStatus, gemini?: PhoneGeminiCheck): PhoneReadinessItem[] {
  const items: PhoneReadinessItem[] = [];
  const helperOk = status.helper !== 'unresponsive';
  items.push(helperOk ? {id:'helper',label:'전화 도우미 응답',state:'ok'} :
    {id:'helper',label:'전화 도우미 응답',state:'fix',fix:'전화 도우미가 응답하지 않았습니다. 아젠투지를 다시 연 뒤 연결 다시 확인을 누르세요.'});
  // A silent helper proves nothing about macOS: the phone app item is left out until the helper answers.
  const phoneApp = status.helper !== 'unsupported-os' && status.supported && status.phone;
  if (helperOk) items.push(phoneApp ? {id:'phone-app',label:'macOS 26 전화 앱',state:'ok'} :
    {id:'phone-app',label:'macOS 26 전화 앱',state:'fix',fix:'이 Mac에서 전화 앱과 연결할 수 없습니다. macOS 26이 필요합니다.'});
  if (!status.supported) {
    // Nothing below can be read without the helper; say only what does not depend on it.
    items.push(geminiKeyItem(status), ...geminiLiveItems(status, gemini));
    return items;
  }
  items.push(status.usb ? {id:'iphone',label:'iPhone USB 연결',state:'ok'} :
    {id:'iphone',label:'iPhone USB 연결',state:'fix',fix:'발신할 iPhone을 USB로 연결하세요. USB는 iPhone이 옆에 있는지 확인하는 데만 씁니다.'});
  items.push(status.loopback ? {id:'blackhole',label:'BlackHole 2ch',state:'ok'} :
    {id:'blackhole',label:'BlackHole 2ch',state:'fix',fix:status.loopbackOther?.length
      ? `이 Mac에는 ${status.loopbackOther.join(', ')}만 있어 통화에 쓸 수 없습니다. ${BLACKHOLE_INSTALL}`
      : `Mac에 BlackHole 2ch가 필요합니다. ${BLACKHOLE_INSTALL}`});
  items.push(!status.defaultUsesLoopback ? {id:'default-devices',label:'기본 입력·출력(묶음 장치 아님)',state:'ok'} :
    {id:'default-devices',label:'기본 입력·출력(묶음 장치 아님)',state:'fix',fix:'BlackHole 2ch가 들어간 묶음(다중 출력·집합) 장치가 기본으로 선택돼 있습니다. 시스템 설정 → 사운드에서 내장 스피커·마이크를 선택하세요.'});
  // Only the system default output's transport is read. 「builtin」 also covers the wired headphone jack, and the Phone
  // app picks its own output in its menu (checked by route-status at 「연결·동의 확인」). So ✓ claims only the system
  // default, and anything else is a named warning said up front — never a 「고칠 것」 that the dial does not enforce.
  items.push(status.output === 'builtin' ? {id:'output',label:PHONE_OUTPUT_BUILTIN,state:'ok'} :
    status.output === undefined ? {id:'output',label:'소리 출력 = Mac 내장 스피커',state:'later',fix:PHONE_OUTPUT_FIX} :
    {id:'output',label:'소리 출력 = Mac 내장 스피커',state:'later',fix:(status.output === 'bluetooth' ? '지금 시스템 기본 출력이 블루투스 장치(AirPods 등)입니다. '
      : status.output === 'none' ? '시스템 기본 출력 장치를 찾지 못했습니다. '
      : status.output === 'virtual' ? '지금 시스템 기본 출력이 가상 장치나 묶음 장치(BlackHole·다중 출력 등)입니다. '
      : '지금 시스템 기본 출력이 외부 장치(모니터·USB·AirPlay)입니다. ')+PHONE_OUTPUT_FIX});
  if (status.koreanVoice !== undefined) items.push(status.koreanVoice ? {id:'korean-voice',label:'한국어 음성(AI 소개)',state:'ok'} :
    {id:'korean-voice',label:'한국어 음성(AI 소개)',state:'fix',fix:'시스템 설정 → 손쉬운 사용 → 읽기 및 말하기에서 한국어 음성(Yuna)을 추가하세요.'});
  items.push(geminiKeyItem(status), ...geminiLiveItems(status, gemini));
  items.push({id:'audio-permission',label:'시스템 오디오 녹음 권한',state:'later',fix:PHONE_AUDIO_PERMISSION});
  items.push({id:'call-route',label:'통화 중 전화 앱 마이크·출력',state:'later',fix:PHONE_CALL_ROUTE});
  return items;
}
function geminiKeyItem(status: PhonePilotStatus): PhoneReadinessItem {
  return status.gemini ? {id:'gemini-key',label:'Gemini API 키',state:'ok'} : {id:'gemini-key',label:'Gemini API 키',state:'fix',fix:PHONE_GEMINI_KEY_FIX};
}
function geminiLiveItems(status: PhonePilotStatus, check?: PhoneGeminiCheck): PhoneReadinessItem[] {
  if (!status.gemini) return [];
  if (!check) return [{id:'gemini-live',label:'Gemini Live 연결',state:'later',fix:'발신 직전에 자동으로 확인합니다. 지금 확인하려면 「Gemini 키 확인」을 누르세요.'}];
  return [check.ok ? {id:'gemini-live',label:'Gemini Live 연결',state:'ok'} :
    {id:'gemini-live',label:'Gemini Live 연결',state:'fix',fix:(check.message ? check.message+' ' : '')+'Mac 앱 설정에서 Gemini API 키와 모델을 확인하세요.'}];
}
