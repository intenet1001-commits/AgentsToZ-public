# Gemini 음성 연결 실패 조사와 수정

작성일: 2026-11-03 · 기준 HEAD: `cb10550e11fa81243614ce5b555b0cee66017065`

사용자 요청은 아젠투지 삐삐·콜 개선에 앞서 기존 아젠투지 호출의 Gemini 고장도 함께 고치는 것이다. 작업 브랜치는 `codex/gemini-live-recovery-20261103`이며, 삐삐·콜의 신규 구현과 분리했다.

## 확인한 실제 원인

첨부 화면은 텍스트 전용·발언 0개에서 `Gemini Live 연결이 끊겼습니다`로 종료된 상태다. 텍스트 전용도 Gemini Live 연결을 만들지만 마이크·PCM 캡처는 시작하지 않는다.

기존 저장소의 정상 읽기 경로로 해당 기기의 저장 설정을 읽고, 키를 외부 출력·argv·환경변수·임시 파일에 기록하지 않은 채 최소 연결을 검사했다. 사용자 발언·프로젝트 내용·실제 업무를 보내지 않았다.

| 요청 | 모델 | setupComplete | Google 결과 |
|---|---|---|---|
| 최소 AUDIO setup | `gemini-3.8-live` | 없음 | WebSocket 1007, API key not valid |
| 실제 OPS tools의 setup | 동일 | 없음 | 같은 인증 거절 |
| product tools를 포함한 setup | 동일 | 없음 | 같은 인증 거절 |

따라서 이 관측의 직접 원인은 저장된 키에 대한 제공자의 인증 거절이다. 모델·마이크 문제로 단정하거나 새 모델·계정으로 자동 대체하지 않았다. 첫 조사 시 설정의 checkedAt/checkedModel은 null이었다. 코드에서 원본 키와 암호화 설정을 변경하지 않았다.

## 함께 수정한 코드 결함

1. 초기 setup 거절에도 runtime disconnect를 호출해 원래 오류가 일반 ‘연결 끊김’으로 가려졌다. 초기 실패와 연결 후 종료를 분리했다.
2. close 코드·이유를 버리고 error 이벤트가 후속 close를 가릴 수 있었다. 이유를 내부 분류에만 사용하고 안전한 고정 문구로 전달한다.
3. 종료·overflow·abort 경합을 단일 종료로 정리하고, 종료 후 늦은 도구·media를 처리하지 않는다.
4. 연결 생성 예외가 credential URL을 포함할 수 있어 고정 네트워크 안내로 바꿨다.
5. 실패한 host media 요청과 client 상태 재조회가 원래 notice를 잃었다. owner·binding·현재 권한을 검증한 상태에서 실패 notice와 빈 media만 반환한다.
6. 설정의 명시적 연결 검사도 같은 안전한 오류 분류를 사용한다. 인증 실패를 Keychain 실패로 바꾸거나 설정 검증 완료로 기록하지 않는다.

자동 재연결, 입력·업무 재전송, 모델/계정 대체, 원격 권한 변경은 추가하지 않았다. 기존 provider setup·AUDIO modality·도구·미디어 한도는 유지했다.

## 검증

- 새 host/client 회귀는 수정 전 2 fail로 재현했고 수정 후 통과했다.
- 새 설정 검사 회귀는 수정 전 일반 연결 종료 안내 때문에 실패했고 수정 후 통과했다. 실패 뒤 암호화 파일·검증 시각이 그대로임을 확인했다.
- provider 회귀는 setup 전 거절, error→close, 준비 직후 종료, abort·overflow·중복 close, credential 예외 비노출을 포함한다.
- 프로젝트 tester ensure는 세션당 한 번 수행했고 `ready`, canonical root를 확인했다.
- 최종 소스의 `bun run typecheck`: 오류 0.
- configured quick의 `voice-regression`: **163 pass / 0 fail**, run `20261103T141150Z-e7ddbd58`.
- configured quick의 `voice-text-only-screen`: 통과, run `20261103T141236Z-5c225941`. Chromium/WebKit 각각 1280·390·320 폭에서 텍스트 시작·동의·IME·답변·대상 전환·마이크 거절 여정을 확인했다.
- 구성된 전체 페르소나 run `20261103T141258Z-93b8f608`: 중복 제거한 **75개 세부 검사 모두 passed, 실패 0**. 다만 실행 중 이 기록 문서를 갱신해 `source-changed-during-run`으로 전체 판정과 16개 목표의 verdict는 **BLOCKED**다. 전체 persona PASS로 보고하지 않는다.
- 문서·소스를 동결한 뒤 직접 관련된 `hands-free-operator`를 재실행했다. run `20261103T143541Z-936d62c1`: **PASS**, 계약 7개·화면 1개, `sourceUnchanged: true`, 8 passed / 0 failed / 0 blocked.
- 처음 시작한 전체 quick run `20261103T140402Z-359332a4`는 범위를 줄여 중단했으므로 전체 통과로 보고하지 않는다. 이 실행에서 분리 worktree의 `cloud/screen-community/node_modules` 미연결 때문에 worker 검사 4개가 실패했다. 이미 설치된 의존성을 연결한 뒤 해당 4개를 재실행해 **4 pass / 0 fail**을 확인했다. 의존성을 새로 설치하거나 검사·assertion을 완화하지 않았다.
- 독립 코드 검토에서 추가 차단 사항은 발견하지 못했다. 이는 아래 실제 마이크·설치본 검증을 대신하지 않는다.

## 키 교체 후 실제 연결 검증과 남은 범위

사용자가 앱 설정에 키를 다시 저장했다고 알린 뒤, 같은 저장소 읽기 경로로 다시 검사했다. 최소 setup·OPS tools·product tools의 세 연결이 모두 setupComplete를 반환했다. 이어 production `connectGeminiLive` 어댑터에 실제 업무와 무관한 짧은 한국어 테스트 문장만 보내 최종 텍스트와 **음성 패킷 19개** 수신을 확인했다. 도구 실행·업무 호출은 0건, 예기치 않은 연결 종료도 없었다.

첫 텍스트 왕복 시도에서는 15초 안에 최종 텍스트만 보이고 오디오 패킷은 보이지 않았다. 추가 형식 진단 시도에서는 기존 `audio/pcm;rate=24000` 형식과 정상 수신을 확인했다. 이 한 사례를 모델·파서 결함으로 단정하거나 setup을 변경하지 않았다. 실제 마이크 입력, 스피커 재생, 지속 대화와 설치 앱의 새 오류 안내는 별도 확인 대상이다.

키를 채팅으로 받거나 다른 계정의 키로 대체하지 않았다. 새 키 저장으로 실제 인증·provider 응답을 확인한 것과, 소스 수정의 설치 앱 반영은 구분한다. 새 앱 빌드·설치·배포는 수행하지 않았다.

공식 API 근거: [Google Live API WebSocket 계약](https://ai.google.dev/api/live), [Gemini 3.8 Live](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-live). 현재 모델과 AUDIO 출력·텍스트 입력을 바꿀 근거는 확인되지 않았다.

## 앱 반영 요청 후 전체 검증 (2026-11-04)

사용자가 수정본의 앱 반영·실제 마이크/스피커 확인과 삐삐·콜 개발 계속을 요청했다. 공식 빌드는 clean source와 원격 main의 일치가 필요하므로 Gemini 수정만 기존 origin/main에 반영·Push할지 확인을 요청했다. 승인 전에는 원격 쓰기·설치 앱 교체를 하지 않는다. 삐삐·콜의 독립 D0/B1 소스 개발과 검사는 별도 브랜치에서 진행한다.

처음 `bun run verify`는 `.codex/worktrees` 안에서 iOS 샌드박스 검사가 소스를 읽지 못했다. 같은 파일을 canonical root에서 재실행해31 pass /0 fail을 확인했고, 테스트 권한을 완화하지 않고 일반 작업 폴더로 worktree를 옮겼다. 초기 실행은 중단한 것이며 전체 통과로 보지 않는다.

`/Users/cs-work/forcs/AgentsToZ_gemini-live-recovery-20261104`에서 최종 `bun run verify`가 exit0으로 끝났다.

- Python maintainer:152 tests, OK.
- TypeScript:오류0.
- Bun:10,723 pass /12 skip /0 fail,1186 files.
- Rust:177 pass /1 ignored /0 fail.

원문 로그는 Git 제외 `.agentstoz/maintainer/manual/gemini-verify-20261104.log`에 보관한다. 앱 교체 전의 소스 검사이며 실제 설치·물리 마이크·스피커 성공을 의미하지 않는다. 사용자 저장 키의 실제 provider 인증·텍스트·오디오 데이터 수신은 앞 절의 증거와 같다.

## 승인 후 main 반영·공식 설치와 추가 실기 결함

사용자가 `main 반영·Push 후 앱 업데이트 진행`을 승인했다. Gemini 수정만 commit `d99db056`으로 main에 fast-forward하고 기존 origin/main에 Push 완료했다. 공식 clean-source guard와 원격 기본 브랜치 일치를 통과한 소스로 기존 Developer ID(team DA8QKAQ2C9)·공증 방식의 v2251을 빌드했다. 공증 submission `58d4141a-c50c-44d0-89be-5f6822890b59`는 Accepted, ticket stapling·codesign strict·Gatekeeper 검증을 통과했다. 기존 설치 API로 앱을 교체했고 화면의 v2251·d99db056과 API health를 확인했다. 연결 중인 Screen/Viewer의 독립 업데이트를 강제하지 않았다.

설치 앱의 Gemini 텍스트 왕복은 확인했으나 실제 마이크 연결 후 `음성 전송이 밀려…`로 종료되는 추가 결함이 두 번 재현됐다. 마이크 권한과 provider 연결이 열린 사실만으로 음성 인식·스피커 청취 성공을 주장하지 않는다. 재시작이 연결 대기에서 남는 현상도 관찰했고 정상 앱 재시작으로 복구했다.

추가 수정은 Gemini 브랜치에서 진행한다. 첫 프레임은 즉시 보내되 대기 중인 PCM을4,000 bytes까지 묶고 총 대기8,192 bytes를 넘으면 명시적으로 실패시킨다. 90ms 응답 fixture에서 기존 코드는 overflow 실패했고 새 코드는 모든 PCM byte를 보존한다. 16kHz 장치의 프레임 분할도 같은 한도를 지킨다. 끝나지 않는 AudioContext.resume fixture는 기존 코드에서5초 timeout으로 실패했고 close 취소 후 즉시 종료된다. resume 자체에도5초 상한을 둔다. 재연결·재전송·원격 권한 확대는 없다.

추가 수정 직후 PCM12개 회귀는12 pass /0 fail, 관련 client·수명 검사 포함52개 회귀도 실패0을 관찰했다(16kHz 검사는 그 뒤 추가됨). 최종 전체 검사와 정상 프로필·관련 persona는 소스 동결 후 별도 실행한다. 실제 새 설치본의 장시간 마이크·스피커 확인은 아직 미완료다.

## v2252 추가 검증·설치와 순간 지연 재현

`8aed26b1`은 전체 verify(Python152, TypeScript오류0, Bun10,726 pass/12 skip/0 fail, Rust177 pass/1 ignored/0 fail), normal voice-regression run `20261103T162936Z-ae0c21b0`, hands-free-operator run `20261103T163052Z-7794bf2b`의8개 검사(sourceUnchanged:true)를 통과했다. 사용자 승인 범위에서 main 반영·Push 후 동일 서명 방식으로 v2252를 빌드·공증·설치했다. 공증 `31865f11-1827-44c5-afde-5912b39dd746` Accepted, strict codesign·Gatekeeper·UI v2252/8aed26b1·API health를 확인했다.

그러나 마이크가 처음 연결되고 테스트 글을 보낸 뒤 장시간 관찰에서 같은 대기열 오류가 재현됐다. 짧은 연결 유지를 실기 완료로 보지 않는다. 실제 사용자의 발화 인식·청취는 확인하지 못했다.

지연 진단은 정상 로컬 읽기·보호된 voice API를 사용했다. capability는 기존0600 파일에서 프로세스 안에서만 읽고, 매 요청의 새 nonce/HMAC health proof를 같은 TCP peer에서 확인한 뒤 사용했다. 값·문서·사용자 음성은 출력·환경·argv·별도 파일로 내보내지 않았다. 별도 테스트 세션은 recordConsent 없이총3.375초 분량의 synthetic 무음 PCM만 보내고 종료했다. 현재 OPS store read12회15.99–26.19ms, 실제 append30회14.08–43.97ms였고 평균 처리 속도만으로 실패를 설명할 수 없었다.

설치 앱의 마이크 재현 중 public health를120회 측정해 중앙1.11ms·95분위22.55ms·최대412.11ms,15초 부근의 순간 정체를 관측했다. 이는 당시256ms 대기 한도보다 길다. 개별 주기 조회 하나가 원인이라고 단정하거나 권한 검증을 생략하지 않는다. 입력 대기만32,000 bytes(16kHz PCM16 최대1초)로 조정하고4,000-byte wire 상한·순차 전송을 유지한다.900ms 정체 fixture는 수정 전 overflow로 실패했고, 수정 후 모든 PCM byte를 보존한다. 지속 정체는 명시적으로 실패시킨다. 후속 전체 검사·공식 재설치·실기 판정은 별도 결과를 따른다.

## 사용자 실기 확인과 저전력 잠자기 뒤 검사 재실행

사용자는 v2252 마이크 시험에 실제 발화가 인식되고 응답 소리도 들렸다고 명시적으로 회신했다. 마이크를 끈 스피커 분리 시험의 응답도 실제로 들렸다고 별도 확인했다. 이 실기 확인을 기록하며, 이후1초 대기량 수정의 지속 안정성은 별도 판정한다.

첫1초 대기량 전체 verify는 Python152·TypeScript오류0, Bun10,726 pass/12 skip 뒤 기존 `identical creates sent at once…` 검사1건의 timeout과 후속 fixture 오류로 실패했다. 해당 검사의 경과 시간이9,632,644ms로 기록됐다. macOS 전원 로그는2026-11-04 02:30:53 배터리1%의 Low Power Sleep과05:11:15 AC 전원에서의 wake를 보였다. 이 실행을 전체 통과로 바꾸지 않는다.

전원 연결 뒤 같은 검사·같은 소스를 바꾸지 않고 재실행해10.706초에1 pass/0 fail을 확인했다. timeout·assertion을 완화하지 않았다. 이후 `caffeinate -i bun run verify`로 전체 gate를 재실행한다. 이는 명령 실행 중 idle sleep만 억제하며 저전력 종료를 우회하거나 영구 전원 설정을 변경하지 않는다.
