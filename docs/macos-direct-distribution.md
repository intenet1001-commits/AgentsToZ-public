# Mac 앱 직접 배포

갱신: 2026-10-21. 현재 Mac 배포본은 **v1165.0.0 Apple Silicon 공증 DMG 사전 배포**다. [다운로드와 변경 내용](https://github.com/intenet1001-commits/AgentsToZ-public/releases/tag/v1165.0.0) · [처음 설치하는 사람에게 보낼 안내](user-guide/MAC-INSTALL.md). CLI·외부 앱 준비 등 데스크톱 기능을 유지하는 Developer ID 직접 배포이며, native Mac TestFlight 배포본이 아니다.

이 문서는 배포 담당자를 위한 소스 확인·서명·공증·설치 검증 절차다. 처음 설치하는 사용자는 위의 짧은 설치 안내를 따른다.

## 배포자와 사용자의 역할

GitHub Releases는 설치 파일과 버전별 변경 내용을 함께 제공할 수 있다. 사용자에게는 DMG 다운로드 → 앱 설치 → 로컬 사용 또는 본인의 Supabase 연결 순서로 안내한다. 다운로드만을 위해 사용자별 GitHub·Vercel 가입을 요구하지 않는다. GitHub 저장소 작업에 필요한 로그인은 앱의 해당 기능에서 별도로 다룬다. [GitHub Releases 문서](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)

공식 다운로드 페이지는 운영자가 관리하는 정적 웹 페이지로 충분하다. 처음에는 공개 저장소의 README에서 Releases로 연결해도 된다. 모바일 공통 웹앱과 단말 등록 중계는 별도의 운영 기능이며, DMG 다운로드 서버가 이를 대신하지 않는다. 사용자별 Vercel 배포를 없애는 모바일 구조는 [기존 단말·공통 모바일 계획](onboarding-qr-device-migration-plan.md)을 따른다.

## 출하 전 준비

Apple은 Mac App Store 밖의 배포에 Developer ID 서명과 공증 절차를 제공한다. 공증은 제출한 소프트웨어를 검사하고 티켓을 발급하는 절차이며, 앱의 기능 검증을 대신하지 않는다. 배포 시 Hardened Runtime과 필요한 entitlement를 확인하고 공증 티켓을 첨부한다. [Apple Developer ID 안내](https://developer.apple.com/developer-id/)

1. 개발 정본에서 변경을 검증하고 승인된 원격 반영을 마친다. 공식 빌드의 clean worktree·실제 원격 기본 브랜치 HEAD 검사와 출처 기록을 유지한다. `--allow-unpublished-source` 산출물은 설치·배포본으로 쓰지 않는다.
2. 아래 공식 `build:macos-direct-distribution` 명령으로 Developer ID 출시 모드를 사용한다. `tauri.conf.json`의 기본 ad-hoc 값이나 일반 개발 빌드 후처리를 공증 배포와 혼용하지 않는다. 공식 출시 경로는 내부 실행 파일·helper부터 앱까지 서명하며, 환경변수에 인증서만 지정한 일반 빌드로 대신하지 않는다.
3. 실제 앱의 번들 ID·Team ID, 서명 체인, Hardened Runtime과 entitlement를 검사한다. 잘못된 출하 서명은 빌드를 실패시킨다. 작은 canary 파일의 서명 성공은 앱 전체의 검증 증거가 아니다.
4. 앱/설치 패키지를 Apple `notarytool`로 공증하고 결과를 확인한 뒤 `stapler`로 티켓을 첨부·검증한다. 비밀키와 공증 인증 정보는 키체인 등 비밀 저장소에서만 사용한다. 명령 출력·저장소·DMG에 복사하지 않는다.
5. 최종 DMG를 새 환경에서 내려받아 Gatekeeper 검사, 설치·첫 실행·업데이트·제거를 확인한다. 설치와 업데이트가 기존 단말 ID, 프로젝트 경로, 로컬 기억, 북마크와 동기화 이력을 보존하는지 검증한다. AI 실행 helper의 권한 승인·종료·복구도 실제 서명본으로 확인한다.
6. 검증된 파일만 Releases에 첨부한다. 실제 지원 아키텍처·최소 macOS, 버전, 변경 내용, 알려진 제한, SHA-256과 검증한 소스 출처를 기록한다. 공증·티켓 첨부 뒤 최종 파일로 해시를 계산한다. 아직 검증하지 않은 Intel 지원을 표시하지 않는다.

이 저장소의 공개 스냅샷은 private 이력을 분리하는 orphan 방식이다. 공개 릴리스 태그와 검증한 공개 스냅샷의 관계를 확인하고, 배포 파일의 출처와 혼동하지 않게 기록한다. private 커밋 이력·설정 파일을 릴리스 자산이나 공개 메모에 포함하지 않는다.

## 업데이트

첫 배포에서는 새 DMG를 내려받아 설치하는 수동 업데이트 경로를 검증한다. 추후 앱 내 업데이트를 제공하려면 업데이트 메타데이터·패키지 서명, 버전 비교, 다운로드 검증, 작업 종료 대기와 교체 실패 복구를 별도로 구현해야 한다. Developer ID 서명만으로 자동 업데이트가 생기는 것은 아니다.

## 공증 인증 조회가 반복해서 실패할 때

빌드나 재등록 전에 기존 프로필을 읽기 전용으로 확인한다. 아래 명령은 Apple 앱 암호를 입력받거나 키체인 항목을 생성·삭제하지 않는다. 실제 `notarytool history`의 종료 코드와 JSON 응답까지 확인하므로 뒤에 실행한 다른 명령의 성공을 인증 성공으로 오인하지 않는다.

```bash
bun check-macos-notary.ts --profile YOUR_PROFILE
# 최초 저장할 때 --keychain을 지정했다면 같은 절대경로를 사용한다.
bun check-macos-notary.ts --profile YOUR_PROFILE --keychain /absolute/path/login.keychain-db
```

`--keychain`을 생략한 `notarytool`은 data protection keychain을 사용한다. 일반 `login.keychain-db`와 별개이므로 `security find-generic-password`에서 찾지 못했다고 기존 인증이 삭제됐다고 판단하지 않는다. 해당 저장소는 사용자 로그인 실행 환경에도 의존한다. [Apple TN3147](https://developer.apple.com/documentation/technotes/tn3147-migrating-to-the-latest-notarization-tool), [Apple TN3137](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)

- `ready`: 반환된 `authArgs`의 프로필과 저장소를 이후 `submit`, `wait`, `info`, `log`에도 그대로 사용한다. 저장소를 임의로 바꾸지 않는다.
- `session-locked-profile-unavailable`: 화면이 잠긴 상태에서 기존 프로필 조회가 실패했다. 잠금이 원인으로 확정됐다는 뜻은 아니다. 재등록 안내부터 띄우지 말고 사용자가 Mac을 정상적으로 잠금 해제한 뒤 같은 프로필을 재확인한다.
- `profile-unavailable`: 최초 저장 위치와 현재 로그인 실행 환경을 확인한다. 이 오류만으로 잘못된 Apple 암호나 자격 증명 삭제를 단정하지 않는다.
- `apple-auth-rejected`: Apple이 실제로 HTTP 401을 반환한 경우다. 로컬 항목 조회 실패와 분리하여 인증 정보를 점검한다.
- 그 외: 키체인 상호작용·도구 오류·시간 초과·네트워크를 먼저 확인한다. 자동 암호 재입력이나 무한 재시도는 하지 않는다.

반복 무인 빌드용으로 파일 기반 키체인을 선택한다면 최초 `store-credentials`와 모든 조회 명령에 동일한 `--keychain` 절대경로를 지정하고, 저장 직후 별도 프로세스에서 위 검사를 통과시킨다. 기존 data protection 항목이 파일 기반 키체인으로 자동 이전되는 것은 아니다. 실제 잠금 상태에서의 성공 여부도 별도로 검증한다. 화면 잠금이나 키체인 보호 설정을 해제해서 문제를 우회하지 않는다.

## 이전 v1157 배포와 검증 근거

- 버전 **1157.0.0**, 빌드에 사용한 공개 소스 `0b845dde9b7b10f6d6be7b50218588e31aad168a`, 파일 `AgentsToZ_byCS_1157_arm64.dmg`이다. 이후 설명서 갱신으로 공개 main의 스냅샷 번호가 달라져도 이 설치 파일의 출처는 바뀌지 않는다.
- Apple Silicon(arm64) 전용·최소 macOS 13이다. Developer ID 앱·내부 실행 파일 서명과 앱/DMG 각각 Apple 공증·티켓 첨부·Gatekeeper 검사를 마쳤다.
- macOS 26.7의 설치 Mac에서 서로 다른 원본 대화 10개의 첫 요청·실제 답변·종료·정확한 같은 대화 재개·문맥 회수를 확인했다. CLI 재시작의 미전송 초안 보존과 실행 중 앱 종료 뒤 대화 복구도 별도로 확인했다. 144개 등록 프로젝트를 보존했다.
- 확인 대화상자의 비동기 승인 처리와 별도 워크룸 창의 확인 권한을 수정했다. 실제 서명본에서 대기 중 기존 실행 유지, 취소 시 변경 없음, 승인 시 한 번 교체와 같은 대화·일반 작업 정책을 확인했다.
- 구성요소 검증은 Python 131개, TypeScript 오류 0, Bun 7,833개 통과·10개 건너뜀, Rust 95개 통과다. 최초 통합 명령의 Rust 허용목록 검사 2개 실패는 보존했고, 테스트 기대값 수정 뒤 Rust 전체를 다시 통과했다. 이를 최초 통합 명령 전체 성공으로 표현하지 않는다. 기존 16개 페르소나·58개 검사는 통과했다. GitHub 호스팅 CI는 결제·지출 한도로 작업이 시작되지 않았다.
- 새 macOS 사용자·별도 Mac 첫 설치, 하드웨어 한글 IME, 사람의 VoiceOver, 이번 빌드의 iPhone 반복·외부망·48시간 자원 검증과 설명 없는 첫 사용자 완료는 별도다. 이전 버전 결과를 이번 빌드의 통과로 합치지 않는다.

최종 DMG SHA-256:

```text
abfb125ec733b2ee4e5a61f67f831409a1c6210bf3e0be2d98ce133e95498639
```

업데이트는 새 DMG를 받아 수동 설치한다. 공개 소스·온라인 설명서·플랫폼별 설치 파일의 버전은 별도로 표시하며, 최신 소스의 기능을 이전 Windows 설치 파일에 모두 제공한다고 가정하지 않는다.

## 이전 v1134 배포와 검증 근거

- 버전 **1134.0.0**, 공개 소스 `f844a01bfe25d558c687aafe1672537e5ca649dd`, 파일 `AgentsToZ_byCS_1134_arm64.dmg`.
- Apple Silicon(arm64) 전용, 최소 macOS 13. 실제 검사 OS는 macOS 26.7이며 Intel·다른 OS 버전의 실기 검증은 포함하지 않는다.
- Developer ID 앱·내부 실행 파일 서명, 앱과 DMG 각각 Apple 공증 승인·티켓 첨부·Gatekeeper 통과.
- 로그인하지 않은 브라우저에서 실제 공개 다운로드 후 SHA-256과 내부 앱 서명·공증 티켓을 대조했다.
- 최종 DMG의 실제 컴파일된 사이드카를 빈 임시 HOME에서 실행해 첫 프로젝트 저장·실행·중지·재시작 보존 등 16개 검사를 통과했다. 16가지 사용자 관점의 검사 58개도 통과했다.
- 현재 Mac에 최종 DMG 앱을 설치하고 프로젝트 143개, 계정·기기 기본값·연결 설정의 보존을 확인했다. GitHub 계정 1개가 연결된 실제 설치 화면에서 선택지가 기기 기본값과 등록 계정의 2개로 표시되고, 같은 계정의 기존 로그인 항목은 중복되지 않는 것을 확인했다.
- 프로그램 14개 실행 점검, GitHub·Vercel·Supabase·Google 3개 계정의 실제 연결 검사와 저장 대화 24개 표시는 이전 v1132에서 확인한 결과이며, v1134에서 모두 재실행한 결과로 세지 않는다.
- 새 macOS 사용자·별도 Mac의 첫 설치 GUI, 개발 도구가 없는 Mac에서의 전체 설치·최초 로그인·권한 승인, 이번 버전의 새 사용자 기준 음성·iPhone 원격 연결은 별도 실기 검증 대상이다. 현재 결과를 이 항목들의 완료로 표현하지 않는다.
- GitHub 호스팅 CI의 통과 결과는 확보하지 못했다. 로컬 Python 128개·Bun 7,779개·Rust 94개 통과와 TypeScript 오류 0을 확인했으며, Bun 건너뜀 10개를 통과로 세지 않는다.

최종 DMG SHA-256:

```text
c88674b4206a84b3ed3addb3d511115a7155a240e095369ab8d91ef3a82a7f2b
```

릴리스의 `SHA256SUMS`와 `release-manifest.json`에 같은 파일 해시·버전·소스가 있다. 현재는 소수 사용자 테스트 배포이며, 새 Mac 첫 설치 결과를 확보한 뒤 일반 배포 범위를 확대한다. 업데이트는 새 DMG로 수동 설치한다.

## Developer ID 직접 배포 명령

공식 명령은 감사된 `AgentsToZ-public`의 유일한 `origin`이 가리키는 clean 기본 브랜치 HEAD에서만 실행한다.
먼저 기존 공증 프로필을 읽기 전용으로 확인한다.

```bash
bun check-macos-notary.ts --profile YOUR_PROFILE
# 별도 파일 키체인에 저장했다면 모든 단계에서 같은 절대경로를 사용한다.
bun check-macos-notary.ts --profile YOUR_PROFILE --keychain /absolute/path/release.keychain-db
```

검사가 `ready`일 때 같은 profile·keychain 인자로 다음 명령을 실행한다.

```bash
bun run build:macos-direct-distribution --profile YOUR_PROFILE
# 또는
bun run build:macos-direct-distribution --profile YOUR_PROFILE --keychain /absolute/path/release.keychain-db
```

모바일 알림과 외부 Screen 연결이 들어가는 배포본을 만들 때는 배포 담당자가 운영용 중계의 공개 HTTPS 주소를 지정합니다.

```bash
bun run build:macos-direct-distribution --profile YOUR_PROFILE --screen-push-url https://relay.example/functions/v1/screen-push
```

이 주소는 DMG에 동봉한 Screen에 설정됩니다. iPhone 배포본도 같은 중계와 APNs 권한을 사용하도록 빌드합니다. 설치 사용자는 중계 주소나 APNs 키를 입력할 필요가 없습니다. 배포 영수증의 `screenPushConfigured: true`로 동봉 여부를 확인하고, 새 Mac과 iPhone에서 기기 등록, 셀룰러 연결, 실제 푸시와 워크룸 열기를 확인하세요. 옵션을 생략하면 중계 없는 빌드를 만들고 영수증에 `screenPushConfigured: false`를 기록합니다.

이 명령은 다음 순서만 수행한다.

1. `developer-id-base`의 공개 소스·Developer ID canary·inside-out 앱 서명 검증
2. 앱 ZIP 제출→submission ID 저장→wait/info/log의 `Accepted` 확인→앱 ticket staple
3. stapled 앱으로 arm64 DMG 생성→Developer ID로 DMG 서명
4. DMG 제출→별도 submission ID 저장→`Accepted` 확인→DMG ticket staple
5. DMG를 읽기 전용으로 마운트해 내부 앱 코드서명, app/DMG ticket, Gatekeeper와 앱 CDHash를 재검증
6. 최종 DMG SHA-256과 로컬 receipt 생성

공증 wait가 시간 초과되거나 응답이 유실되면 같은 파일을 자동 재제출하지 않는다. 출력 폴더의
`*-notary-<submissionId>.submission.json`에 기록된 ID로 상태를 조회한 뒤 명시적으로 복구한다.
완료 receipt의 `notarized-dmg-awaiting-install-test`는 공증 산출물이 생겼다는 뜻이며 설치·공개 게시
완료가 아니다. 빌드 영수증의 `installed:false`, `published:false`, `ready:false`를 사후에 고쳐 완료처럼 만들지 않는다. 설치·게시는 별도 후속 영수증으로 기록하고, 현재 Mac 업데이트·격리 검사와 새 Mac 첫 설치 검증의 범위를 구분한다.

## 공개 스냅샷 버전과 기능 자원

공개 발행은 개발 저장소의 이력으로 빌드 번호를 한 번 계산하고, 별도 index의
`build-number.json`, Tauri·Cargo·iOS 버전만 같은 번호로 고정한다. 공개 orphan에는
개발 저장소의 기준 커밋이나 이력이 필요하지 않다. 원본 checkout과 index는 보존한다.
버전 필드가 사라지거나 개수가 달라지면 발행을 중단한다. 아이콘은 별도 빌드 폴더에서 같은 버전으로 생성한다.

Developer ID 번들은 API·MCP·프로세스 guard·Codex 접근성 helper·KakaoTalk helper를
각각 서명한 뒤 앱을 서명한다. KakaoTalk 라이선스와 프로젝트 테스터의 공통 실행기도
정확한 자원 목록에 포함한다. 아직 비활성화된 강화 runtime의 권한을 새로 켜지 않는다.

```bash
python3 scripts/agentstoz-maintainer.py run --root . --profile mac-distribution
python3 scripts/verify-mac-fresh-profile.py \
  --app /absolute/path/AgentsToZ_byCS.app --output /absolute/path/verification
```

두 번째 검사는 선택한 앱의 실제 컴파일된 사이드카를 빈 임시 HOME·앱 데이터와
임시 loopback 포트로 실행한다. 외부 네트워크를 차단한 상태에서 최초 진단, 관리 권한,
기존 계정 미승계, 첫 프로젝트 저장, 실제 명령 실행·중지, 재기동 후 보존을 확인한다.
오프라인 Claude 대역으로 명시적 동의 전 상태, 선택한 AI의 스킬과 로컬 MCP 설정 저장,
동봉 MCP 실행 파일을 통한 격리된 운영 프로필 조회, 재시작 후 설치 상태도 확인한다.
실제 서명본·DMG 내부 앱에도 같은 검사를 실행한다. OS 계정·개발자 도구·전역 앱은
그대로이므로 **새 macOS 사용자나 별도 Mac에서의 GUI 첫 설치 결과가 아니다**.
계정 인증·음성·원격 연결·업데이트는 설치본에서 별도로 검증한다.
