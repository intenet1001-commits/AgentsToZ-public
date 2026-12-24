import {PLATFORM_CLI_LABELS,PLATFORM_CLI_PROVIDERS} from './platformCliProtocol';

/**
 * The credentials that live only on this device, and what 기기 이전 does with each (docs/handoffs/2026-12-12-device-migration.md
 * §3, owner decision 2026-12-12). No Node imports: the screen and the sidecar read the same table.
 *
 * - `file`: goes into the passphrase-encrypted 인증키 백업 파일 (src/deviceKeyBackupCrypto.ts).
 * - `relogin`: never copied — the new device logs in again (Claude·Codex logins, other CLI accounts).
 * - `excluded`: meaningless without the data it encrypts; listed, not moved in v1.
 * - `never`: device identity; the new device registers its own.
 * - `decide`: what it is for still needs checking — not moved until the owner decides.
 * Browser profile logins (AgentsToZ Browser keychain, per profile) are their own row on the 반납 점검 screen: they stay on this
 * device and are not in this file (v1 keeps a reserved, versioned section for them — adding them is the owner's decision).
 * Only names and present/absent ever leave the sidecar. Never a value, a length or a hash.
 * The only import is platformCliProtocol (browser-safe, no Node): the 「다른 CLI 계정」 label lists the providers it counts.
 */
export const DEVICE_KEY_BACKUP_SOURCE_IDS=['ext-ai.tavily','ext-ai.jev','voice.openai','voice.gemini','call.kat','platform-cli.github'] as const;
export type DeviceKeyBackupSourceId=typeof DEVICE_KEY_BACKUP_SOURCE_IDS[number];
/**
 * The sources a payload v1 file may hold. `voice.gemini` was added on 2026-12-12: a file that carries it is written as payload
 * v2, so an older app says 「모르는 버전 — 업데이트」 instead of 「인증키 백업 파일이 아닙니다」. v1 files are still read.
 */
export const DEVICE_KEY_BACKUP_V1_SOURCE_IDS:readonly DeviceKeyBackupSourceId[]=['ext-ai.tavily','ext-ai.jev','voice.openai','call.kat','platform-cli.github'];
/** The non-GitHub project CLI providers 반납 점검 counts (platform-cli.other), from the store's own provider list. */
export const DEVICE_OTHER_CLI_PROVIDER_LABELS=PLATFORM_CLI_PROVIDERS.filter(p=>p!=='github').map(p=>PLATFORM_CLI_LABELS[p]);

/**
 * Every local data encryption key in the code (B-7, S4 2026-12-12): each `createProductionPromptGuideKeyProvider` namespace and
 * key-provider service under src/ and api-server.ts, except the community master key (`agent-dialogue.v1`, the 기기 신원 row) and
 * the moved keys. tests/device-return-check.test.ts reads the source and fails when a new one is not listed here.
 * None of them is moved: the data each one locks stays on this device, so the key alone opens nothing elsewhere.
 */
export interface LocalDataKeySpec {service:string;protects:string}
export const LOCAL_DATA_KEY_GROUPS:readonly {title:string;keys:readonly LocalDataKeySpec[]}[]=[
  {title:'내 기록·설정',keys:[
    {service:'com.portmanager.portmanager.what-i-said.v1',protects:'「내가 한 말」 기록'},
    {service:'com.portmanager.portmanager.prompt-guides.v1',protects:'내가 쓴 프롬프트 가이드'},
    {service:'com.portmanager.portmanager.user-profile.v1',protects:'내 프로필(확인한 개인 선호)'},
    {service:'com.portmanager.portmanager.ceo-profile.v1',protects:'커뮤니티 밖에서 쓰는 이 기기의 선임 프로필'},
    {service:'com.portmanager.portmanager.work-packs.v1',protects:'작업 묶음'},
    {service:'com.portmanager.portmanager.memory-save-input.v1',protects:'세션 기억하기로 넘기는 입력'},
  ]},
  {title:'워크룸·미션',keys:[
    {service:'com.portmanager.portmanager.workroom-turns.v1',protects:'워크룸 지난 턴 기록(14일)'},
    {service:'com.portmanager.portmanager.workroom-threads.v1',protects:'워크룸 스레드 기록'},
    {service:'com.portmanager.portmanager.workroom-schedules.v1',protects:'워크룸 예약 작업의 내용'},
    {service:'com.portmanager.portmanager.orchestration-missions.v1',protects:'미션 기록'},
  ]},
  {title:'기기 간 요청·휴대폰',keys:[
    {service:'com.portmanager.portmanager.ops-requests.v1',protects:'다른 기기에서 받은 OPS 요청 장부'},
    {service:'com.portmanager.portmanager.ops-sent.v1',protects:'다른 기기로 보낸 OPS 요청 기록'},
    {service:'com.portmanager.portmanager.community-mobile-control-data.v1',protects:'커뮤니티 휴대폰 제어 기록'},
    {service:'com.portmanager.portmanager.ios-remote-switch.v1',protects:'「다른 Mac의 AI가 이 iPhone 조작」 스위치 봉인'},
  ]},
  {title:'음성·전화',keys:[
    {service:'com.portmanager.portmanager.gemini-voice.v1',protects:'저장한 Gemini 음성 키를 여는 키 (Gemini 키 자체는 인증키 파일로 옮김)'},
    {service:'com.agentstoz.voice.history.v1',protects:'음성 대화 기록'},
    {service:'com.agentstoz.delegated-phone-voice.v1',protects:'대신 전화의 내 목소리 설정'},
  ]},
];
export const LOCAL_DATA_KEY_COUNT=LOCAL_DATA_KEY_GROUPS.reduce((n,g)=>n+g.keys.length,0);
export const LOCAL_DATA_KEYS_NOT_MOVED_TEXT='모두 옮기지 않습니다 — 이 키로 잠근 기록은 이 기기에만 있어, 키만 새 기기로 가져가도 열 것이 없습니다.';

export type DeviceCredentialMove='file'|'relogin'|'excluded'|'never'|'decide';
/**
 * `ack` (decide rows only): the one sentence the person ticks on 반납 점검 — it names the row and says what happens to it.
 * Ticking it moves nothing; it only records (with the time) that the person read the row (S4, 2026-12-12).
 * `purpose`: what the code shows the row is for, in plain words (shown under the table).
 */
export interface DeviceCredentialRowSpec {id:string;label:string;move:DeviceCredentialMove;note:string;ack?:string;purpose?:string}

export const DEVICE_CREDENTIAL_ROWS:readonly DeviceCredentialRowSpec[]=[
  {id:'ext-ai.tavily',label:'외부 AI · Tavily 키',move:'file',note:'인증키 백업 파일로 옮김'},
  {id:'ext-ai.jev',label:'외부 AI · Jev 키',move:'file',note:'인증키 백업 파일로 옮김'},
  {id:'voice.openai',label:'음성 · OpenAI 키',move:'file',note:'인증키 백업 파일로 옮김'},
  {id:'voice.gemini',label:'음성 · Gemini 키',move:'file',note:'인증키 백업 파일로 옮김'},
  {id:'call.kat',label:'전화 · KAT 키',move:'file',note:'인증키 백업 파일로 옮김'},
  {id:'platform-cli.github',label:'프로젝트 GitHub 계정 토큰 (AgentsToZ가 관리하는 계정만)',move:'file',
    note:'인증키 백업 파일로 옮김 — 프로젝트 연결은 새 기기에서 다시 고름. gh CLI 자체 로그인과 「이 Mac 로그인」 기본 계정은 옮기지 않음 — 새 기기에서 다시 로그인'},
  {id:'platform-cli.other',label:`프로젝트 CLI 계정 (${DEVICE_OTHER_CLI_PROVIDER_LABELS.join('·')})`,move:'relogin',note:'옮기지 않음 — 새 기기에서 다시 연결'},
  {id:'cli-login',label:'Claude·Codex 로그인',move:'relogin',note:'옮기지 않음 — 새 기기에서 다시 로그인'},
  {id:'gh-login',label:'gh CLI 로그인 · 「이 Mac 로그인」 기본 GitHub 계정',move:'relogin',note:'옮기지 않음 — 새 기기에서 gh로 다시 로그인'},
  {id:'local-data-keys',label:`로컬 데이터 암호화 키 ${LOCAL_DATA_KEY_COUNT}개 (내 기록·워크룸·기기 간 요청·음성 — 아래 목록)`,move:'excluded',
    note:'옮기지 않음 — 이 키로 잠근 데이터가 이 기기에만 있어서 키만 옮기면 쓸모없음. 그 데이터를 옮기는 것은 소유자 결정(D-8)'},
  {id:'device-identity',label:'기기 신원 키 (커뮤니티·Control·에이전트 대화)',move:'never',note:'옮기지 않음 — 새 기기는 새로 등록'},
  // Code search (2026-12-12, again for S4) finds 'agentstoz-api' only as this app's own local API name: the sidecar's health
  // reply `service` (api-server.ts, src-tauri/src/lib.rs, src/desktopSidecarStartup.ts, src/contextApiVersion.ts, the
  // project-memory bootstrap in project-memory-server.ts) and the sidecar executable `agentstoz-api-sidecar`
  // (build-sidecar.ts). No code writes a keychain item under that name. What the row is for stays the owner's call (D-3): the
  // row keeps `decide`, and 반납 점검 asks the person to acknowledge it (nothing moves) instead of blocking forever.
  {id:'agentstoz-api',label:'agentstoz-api 항목',move:'decide',note:'옮기지 않음 — 무엇으로 둘지는 소유자가 정함(D-3)',
    purpose:'코드에서 이 이름은 이 앱의 내부 API 이름으로만 쓰입니다(상태 응답의 service, 실행 파일 agentstoz-api-sidecar). 이 이름으로 키체인 항목을 만드는 코드는 찾지 못했습니다 — 이 기기 키체인에 그런 항목이 있다면 AgentsToZ가 만든 것이 아닙니다.',
    ack:'확인했습니다 — agentstoz-api 항목은 옮기지 않습니다. 새 기기에서는 앱을 설치하면 같은 이름의 내부 API가 다시 생깁니다.'},
];
/** The sentence a decide row's acknowledgement records; it always names the row and says that nothing is moved. */
export function deviceDecideAckText(spec:Pick<DeviceCredentialRowSpec,'label'|'ack'>):string{
  return spec.ack??`확인했습니다 — ${spec.label}은(는) 옮기지 않습니다.`;
}
export const DEVICE_CREDENTIAL_MOVE_LABELS:Record<DeviceCredentialMove,string>={
  file:'파일로 옮김',relogin:'다시 로그인',excluded:'옮기지 않음',never:'옮기지 않음',decide:'결정 필요',
};
/** The browser row's fixed words (owner decision 2026-12-12: the keychain belongs under a browser profile). */
export const BROWSER_PROFILE_LOGINS_LABEL='브라우저 프로필 로그인';
export const BROWSER_PROFILE_LOGINS_NOTE='이 기기에만 있음 — 이 파일로 옮기지 않음';

export const DEVICE_KEY_BACKUP_SOURCE_LABELS:Record<DeviceKeyBackupSourceId,string>=Object.fromEntries(
  DEVICE_KEY_BACKUP_SOURCE_IDS.map(id=>[id,DEVICE_CREDENTIAL_ROWS.find(r=>r.id===id)!.label])) as Record<DeviceKeyBackupSourceId,string>;

/**
 * How a key that already exists here under the same name may be handled. A one-key service (`single`) can be replaced;
 * a list (external AI keys, GitHub accounts) keeps the old one and adds the imported one beside it. Never silently.
 */
export type DeviceKeyImportDecision='skip'|'replace'|'keep-both';
export const DEVICE_KEY_BACKUP_SOURCE_KIND:Record<DeviceKeyBackupSourceId,'single'|'list'>={
  'ext-ai.tavily':'list','ext-ai.jev':'list','voice.openai':'single','voice.gemini':'single','call.kat':'single','platform-cli.github':'list',
};
export function deviceKeyImportChoices(source:DeviceKeyBackupSourceId):DeviceKeyImportDecision[]{
  return DEVICE_KEY_BACKUP_SOURCE_KIND[source]==='single'?['skip','replace']:['skip','keep-both'];
}
export const DEVICE_KEY_IMPORT_DECISION_LABELS:Record<DeviceKeyImportDecision,string>={skip:'가져오지 않음',replace:'이 기기 것을 바꿈',['keep-both']:'둘 다 둠'};
