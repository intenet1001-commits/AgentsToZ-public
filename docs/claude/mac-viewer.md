# Mac Viewer와 Screen — 구현 및 출시 관문

Mac의 「아젠투지 호출」에서 「근무 모드」 옆 키보드 아이콘을 누르면, 현재 선택된 연결 또는 유일한
연결의 원격 키보드가 열린다. Jump Desktop만 보고 있어도 작성 칸이 먼저 열린다. Mac을 명시적으로 고르면
기존 Viewer 인증 경로로 연결하며, 조합을 마친 초안만 옮기고 전송은 사용자 동작을 기다린다. 「키 직접 보내기」는
입력창에 포커스가 있는 동안 일반 키·수정키를 기존 키 경로로 보낸다. macOS가 선점하는 ⌘Tab·Spotlight와 Spaces는
버튼으로 보낸다. Windows에서는 별도 지원 상태를 표시한다.

두 Mac이 서로의 화면을 열면 상대 영상을 다시 찍어 화면이 반복될 수 있다. Screen은 보내는 영상에서
AgentsToZ Viewer와 Jump Desktop의 Mac App Store·직접 다운로드 클라이언트 창을 제외한다.
이 창들은 해당 Mac에서 계속 사용할 수 있다. Jump Desktop Connect 호스트와 일반 앱 창은 제외하지 않는다.

Viewer 창을 외부 캡처 도구로 찍으면 빈 화면이 나올 수 있다. macOS 14.4 이상에서는 Viewer에서
「화면 함께 보기 → 화면 캡처…」를 눌러 표시 중인 원격 영상을 PNG로 저장한다. PNG에는 원격 영상만
담긴다. 저장하려면 대상 Mac이 잠금 해제 상태이고 영상이 표시되어야 한다.

기존 직접 등록의 설계는 [Mac 간 화면 제어 v2.1](../design/mac-to-mac-2026-11-01/DESIGN.md)이며, 11-03 사용자가 선택한 [명시적 공통 기기 신뢰](../design/community-desktop-trust-2026-11-03.md)가 별도 권한 모드를 추가한다. 기존 사람 전용 경로의 SR-23은 유지한다. 새 모드는 현재 등록 기기 키·선택 권한을 신뢰하며 물리 사람의 매 클릭을 증명하지 않는다. Viewer와 Screen은 별도 앱이며 실제 화면·입력 성공은 기기에서 확인해야 한다.

## Windows Viewer·Screen (2026-11-08 설계·1단계)

Windows에서도 Viewer(먼저)와 Screen을 쓰게 한다 — [설계](../design/windows-screen-2026-11-08/DESIGN.md). 키는 TPM P-256 + Windows Hello, 조작은 양쪽 `screen.desktop-trust`일 때만, Worker의 Windows 등록 변경은 배포 직전 사용자 확인. 플랫폼 무관 v6 코어는 `src-tauri/screen-community/`(별도 크레이트, `bun run test:screen-community`). 고정 벡터 `Tests/Fixtures/community-screen-v6-vector.json`은 Rust가 만들고 WebCrypto(`tests/community-screen-v6-vector.test.ts`)와 Swift(`CommunityScreenV6VectorChecks.swift`)가 다시 계산한다. ⚠️ Swift 검사는 Mac에서 돌려야 통과로 친다. v6 바이트 형식을 바꾸면 세 곳을 함께 고친다.

## 명시적 데스크톱 기기 신뢰 (2026-11-03 구현 중)

3호 실측에서 사람 라벨의 물리 입력과 iPad Screen 주입이 같은 PID/state/type으로 나타났다. 원본 보고서는 `ambiguous`, `certifiesCalibration:false`이며 기존 S-M3·legacy 조작 관문을 통과로 바꾸지 않는다. 사용자는 이 한계를 설명받고 **「기기 신뢰로 변경 · Mac 재인증 최소화」**를 선택했다.

새 `screen.desktop-trust`는 데스크톱 전용 동의다. 처음(11-03)에는 기본값·전체 선택에서 빠진 추가 선택이었지만, Revision 5(11-07)부터 한 번의 등록 요청(「모든 기능으로 등록 요청」)에 들어가고 Revision 9(11-14)부터는 「자세히」 목록도 처음부터 이것까지 모두 선택된 채 열린다(`ViewerFeatureSelection.everything`, 검사 `UnifiedEnrollmentChecks`·`ViewerCommunitySummaryChecks`). 빼려면 「자세히」에서 선택을 끈다. 기존 등록과 키를 유지한 승인 갱신도 지원하며, 양쪽 Mac의 현재 서명된 권한에 이 항목과 실제 화면 권한이 함께 있어야 신뢰 모드를 사용한다. 한 번 승인한 뒤에는 연결마다 생체 인증을 반복하지 않는다. OS/기존 Computer Use 동의 범위의 프로그램이 연결 UI를 이용할 수 있으며, 이것이 프로그램별 코드 서명 인증이나 임의 시작 API의 추가를 뜻하지는 않는다.

모바일 사용 인증 1회·실사용 유휴 60분(Revision 9 D4가 후속 단계에서 유휴 만료를 없앤다 — 그 전까지 현행), Screen OFF·철회·수신 중지·입력 보류·잠금·OS 권한은 유지한다. 수신 중지는 연결을 닫고 「보기만」 입력 보류는 영상은 유지한다. 기기 신뢰 권한으로 보류를 해제하지 않는다. 신뢰 모드에서 사람이 그 Mac에서 누른 「직접 하기」·「보기만」 보류의 「다시 넘기기」에는 드문 복구 동작으로서 현재 연결·보류 세대에 결속한 새 macOS 계정 소유자 확인을 사용하며, 일반 연결 인증과 구분한다. **최초 이행·비정상 종료는 보류하지 않는다**(2026-11-12 사용자 규칙 「각 데스크탑에서 모바일로 큐알인증하면 다 승인」 — QR 공통 등록이 곧 승인이다. 기록 v3, 옛 v1·v2 보류는 한 번 풀린다. [설계 Revision 8](../design/community-desktop-trust-2026-11-03.md)). 이 복구만 Touch ID·Apple Watch 또는 본인이 OS 창에 입력하는 계정 암호를 허용한다. 앱이 암호를 수집하거나 AI가 OS 확인을 대신하지 않는다. 이는 물리적 현장·생체 키 서명의 증명이 아니며, 기존 직접 등록·관리·모바일 인증은 그대로다. 사람의 보류는 기존 보호 저장소에 지속한다(재시작 후에도 유지). 읽을 수 없거나 해석되지 않는 저장 상태에서는 영상만 허용한다. 보류 쓰기가 실패하면 그 프로세스는 계속 막고 정상 종료 때 다시 쓴다 — 그때도 실패하면 다음 시작에는 보류가 남지 않는다. 자동 ON·재시작 후 켜 두기는 이 변경의 범위가 아니다.

이 절은 구현 계약이며 설치·실기 통과 기록이 아니다. 정확한 키 보존·업데이트·lease·검증 경계는 위 계약을 따른다.

## 공통 등록·인증 후속 (2026-11-03 소스)

Main의 커뮤니티 화면에서 「기기 등록·기능 승인」을 열어 한 번의 검토로 기능을 선택하는 경로를 제공한다. 등록된 데스크톱은 평상시 연결마다 앱 생체 인증을 반복하지 않고, 모바일은 한 번의 사용 인증으로 허용된 여러 Mac과 기능을 사용한다. 모바일의 마지막 실제 사용 후 60분 유휴 제한은 heartbeat·영상 수신으로 연장하지 않는다. 일반 기능 전체 선택은 관리 역할을 추가하지 않는다. 새 기기 승인과 관리 역할 변경은 별도 관리 행위이며 현재 정책·키·revision에 결속한다.

공통 화면 경로는 outbound Cloudflare WSS와 protocol 6을 사용하며 One Agent·수동 IP 설정에 의존하지 않는다. 기존 QR/직접 등록과 별개의 신뢰다. 공통 등록만 한 기기에 legacy 폰 행을 만들어 안전 관문을 통과시키지 않는다. 현재 관리 모바일의 native 알림 구독과 실제 수신 Mac의 서명된 원격 중단 poll을 검증하며, poll 실패·만료·철회는 해당 공통 연결을 닫는다. 알림 구독은 승인된 operation key를 사용하고, 원격 중단은 현재 모바일 RAM 사용 키, 수신 poll·결과는 해당 Mac host key를 사용한다. [공통 Screen 안전 계약](../design/community-screen-safety-2026-11-03.md)에 wire·원본 결과 복구·기한·예산을 정리했다. 실제 APNs 전달 ACK를 보장하는 방식은 아니다. S-M3·Screen OFF·사람의 보류·OS 권한·D2는 별도 관문이다.

첫 영상은 원래 Viewer 연결에서 20초 안에 유효한 sample을 준비해야 한다. 안내·빈 영상·delta만으로 deadline을 해제하지 않으며, 취소된 이전 timer가 새 연결을 닫지 않는다. 실패 후 자동 재연결·추가 생체 인증은 없다.

후속 소스와 설치된 2124는 구분한다. 11-03 Appium 운영 점검으로 iPad의 오래된 사설망 주소와 One Agent 경로 캐시를 갱신한 뒤, 사용자가 기존 QR 경로의 5G 화면·클릭·스크롤을 확인했다. 공통 인증 후속의 통합 검증·출시·실기는 별도다. [최신 통합 범위와 남은 관문](../handoff/2026-11-01-codex/COMPLETION-CONTINUATION-2026-11-03.md)을 먼저 확인한다.

## 최초 키 준비와 등록 결과 표시 (2026-11-03 후속 소스)

실기 2250의 1호에서는 Screen을 열지 않은 등록 요청의 오류가 긴 시트 상단에만 나타났으며, Screen 실행 후 실제 새 요청은 `protectedKeyCreate / com.apple.LocalAuthentication -1000`에서 실패했다. 새 서버 등록 요청은 전송하지 않았다. 같은 2250 바이너리를 실행해도 OS 외관과 등록 상태에 따라 두 Mac의 표시가 다를 수 있다. 색상만으로 버전을 판정하지 않는다.

공통 등록의 새 보호키 생성은 명시 요청에서만 같은 ACL을 `LAContext.evaluateAccessControl(.createKey)`로 평가하고, 그 동일한 새 context를 CryptoKit 생성에 전달한다. `biometryCurrentSet OR companion`, `privateKeyUsage`, `WhenUnlockedThisDeviceOnly`는 유지한다. 이 준비는 관리자 서명·등록 승인·계정 암호를 통한 생체 키 대체가 아니다. Task 취소 시 context를 무효화하며 이미 완성된 후보는 같은 RAM 후보와 쓰기 전 원문 대조·쓰기 후 검증으로 재사용한다. 시트 닫기 자체는 진행 중인 요청 Task를 취소하지 않는다. 기존 키를 바꾸거나 조회·폴링 중 새 키를 만들지 않는다.

소프트웨어의 context/취소/저장 회귀와 실제 macOS 인증 성공은 별개다. `-1000`만으로 원격 입력 금지나 생체 미등록을 단정하지 않으며, 수정 후 1호 인증·등록과 Mac 간 제어는 서명된 설치본에서 다시 확인해야 한다.

### Mac 등록과 기존 등록의 로컬 설정 승인

새 BIO 키로 자동 등록을 요청할 때 Viewer는 이 Mac의 실제 입력으로 등록 동작을 시작한다. 키를 생성한
컨텍스트는 같은 Mac과 프로필의 자동 등록 요청 한 건에 한해 최대 45초 동안 쓴다. 소유자 서명 순간에는
추가 입력을 금지한다. OS가 같은 컨텍스트에서 서명할 수 없거나 티켓 발급이 거절되면 기존 관리 기기 승인
경로를 쓰며, 취소한 인증은 등록 요청을 보내지 않는다. 두 동작이 실제 Touch ID 또는 Watch 한 번으로
되는지는 서명된 설치본에서 확인해야 한다.

이미 등록된 Mac에서는 Viewer의 「이 Mac 설정 한 번에 승인」에서 Screen 수신, 공통 AI 지침과 에이전트별
MCP 연결을 고를 수 있다. 모든 선택은 빈 상태로 시작한다. 공통 AI 지침을 선택하면 영어 번역 선택 여부도
같이 반영한다. Viewer는 현재 권한을 새로 확인하고 스크린과 Main에서 필요한 검토 ID를 받은 뒤, 고른 목록
전체에 대해 로컬 영수증 한 장에 서명한다. Screen은 자신의 등록 권한과 입력 보류·수신 보류를 따로 확인한다.
수신 동의와 사용된 영수증은 같은 Keychain 쓰기로 기록하고, 같은 영수증을 다시 받아도 끄기 이후 수신을
켜지 않는다. 등록 정책이 바뀌면 이전 영수증의 수신 동의도 종료한다.

이미 등록된 생체 인증 관리 Mac은 같은 화면에서 일반 휴대폰 QR도 선택할 수 있다. Viewer는 인증을 시작하기
전에 현재 등록에 결속한 두 서명 원문을 만들고, 검토당 한 번의 키 확인 뒤 각각에 서명한다. QR은 발급자가
승인한 뒤에 표시되고, 휴대폰에서 별도로 Face ID와 기기 검증을 끝내야 한다. 첫 관리 휴대폰 지정은 별도
QR 버튼으로 검토한다. 새 Mac 첫 등록과 로컬 설정 선택은 별도 단계다. 서명 설치본에서 macOS 인증 횟수와
연결된 iPhone의 QR·Face ID 여정을 실측해야 한다.

## 커뮤니티 등록으로 Mac 간 연결 알림 받기

커뮤니티에서 이미 화면 보기 권한을 받은 iPhone은 「Mac 화면」의 「Mac 화면 연결 알림 받기」 한 번으로 같은 커뮤니티의 수신 Mac을 감시한다. 연결을 받는 Mac의 Screen은 공통 안전 감시가 유효할 때 기존 화면 수신 권한으로 연결을 받는다. 일반 회원은 연결 알림과 현재 세션 종료만 사용할 수 있으며 등록 승인·해지, 화면 수신 끄기 및 보안 알림은 관리자 범위다. 기존 QR 직접 등록의 알림 경로도 유지한다.

배포는 일반 회원 감시를 이해하는 Worker부터 진행한다. 구형 Mac은 기존 관리자 감시자만 받으며, 새 Mac은 서명된 poll로 일반 회원 감시 지원을 알린다. Mac 두 대와 iPhone을 갱신한 뒤 서로 다른 네트워크에서 양방향 접속, 입력, 알림 수신과 휴대폰 종료를 실기로 검증한다.

TestFlight 알림은 운영 APNs로 보낸다. 커뮤니티 Worker에서 개발용 키와 운영용 키를 분리할 때는 `APNS_PRODUCTION_KEY_ID`와 `APNS_PRODUCTION_KEY_P8`를 함께 넣는다. 두 값이 없으면 기존 양쪽 환경 공용 키를 사용한다. Apple의 `BadEnvironmentKeyInToken` 응답과 앱의 실제 알림 수신 여부를 따로 확인한다.

## 기존 직접 등록과 연결

- A와 B를 직접 등록한다(D-1). 등록 시 두 Mac에서 6자리 코드를 확인하고 B에서 하드웨어 입력과 생체 인증으로 권한을 정한다. 이 기존 직접 등록 경로의 Viewer는 A에서 연결마다 생체 인증을 거친다. 위의 공통 등록 방식과 구분한다.
- B의 `ScreenControllers` 저장소는 컨트롤러별 키·이름·권한·등록과 만료를 관리한다. 폰 등록부와 구분하며 한 키를 양쪽에서 동시에 허용하지 않는다. 보기·조작 권한을 B에서 정하고 하향·해제는 해당 세션을 끝낸다.
- 사람의 화면 세션은 Mac 간 프로토콜 5를 사용한다. 폰은 4에 고정하며 기존 골든 벡터를 보존한다(SR-36). 중계 리스너는 폰만 수락한다. 등록 전 안내는 인증된 세션의 권한을 주지 않는다.
- 보기 세션의 한도는 60분, 조작 세션은 입력 유휴 60분·최대 8시간이다. 자동 재연결은 없다. 실제 경로 및 상태는 `ScreenSessionRules.swift`, `ScreenControllers.swift`, `ScreenTargetRoute.swift`와 테스트로 확인한다.

## 조작·켜 두기와 잠금

로그인된 Mac이 화면 잠금 상태일 때 이미 등록한 기기는 기존 키 인증으로 Viewer 연결을 열 수 있다.
호스트는 인증된 채널에서 잠금 상태를 먼저 알리고, macOS가 잠금 해제를 확인한 다음 첫 캡처를 시작한다.
그전에는 원격 입력을 적용하지 않으며 대기는 한 번, 최대 3분이다. 제어 권한과 화면 기록 권한이 있는 연결은
로그인된 호스트의 주 디스플레이가 절전 중이면 macOS 전원 관리에 원격 사용자 활동을 한 번 알린다. 이 요청은
연결 종료 때 해제되며 계정 잠금 해제나 Mac 전체의 절전 정책 변경은 수행하지 않는다.
데스크톱 Viewer의 「macOS 화면 공유 열기」는
Apple의 기본 앱을 열며, 대상 Mac에 화면 공유와 허용 계정이 설정돼 있어야 한다. 사용자 인증은 macOS가 수행한다.
iPhone은 잠금 상태를 보여주며 Mac의 잠금 해제를 기다린다. FileVault 재부팅 전 화면에는 이 로그인 세션의 호스트가 없다.

- Viewer의 「텍스트 입력」은 이 Mac에서 한글을 조합하고, 「보내기」나 Return을 누르면 선택한 원격 Mac에 완성된 글자를 보낸다. 「입력창만」으로 바꾸면 Jump Desktop 등에서 같은 Mac을 보면서 Viewer의 입력창을 옆에 둘 수 있다. 원격 Mac이 확인해 준 한/영과 Caps Lock 상태를 표시하며, 변경 응답을 기다리는 동안 입력을 멈춘다. 보기를 위한 연결이나 잠긴 Mac에는 일반 입력창으로 글자를 보내지 않는다.

- 조작은 S-M3 실측을 통과한 보정과 빌드 플래그, `pushLive` 관문이 모두 필요하다. 현 소스의 보정은 미측정이므로 Mac 컨트롤러 조작은 기본적으로 닫혀 있다. 푸시 연결·원격 차단이 확인되지 않은 비결속 등록도 허용하지 않는다.
- 재시작 후 켜 두기는 기본 꺼짐이며 B에서 인증해 승인한 네트워크와 푸시 관문에 묶인다(D-2). 잠긴 B의 입력은 조작 권한과 별도 플래그 등 조건이 맞을 때만 열 수 있다(D-3). 설정이나 코드가 있다는 사실만으로 운영 배포 또는 실기 검증이 끝났다고 말하지 않는다.

### 잠긴 Mac 잠금 해제 — Jump처럼 인증해서 풀고 바로 조작 (2026-11-19)

예전에는 잠긴 Mac에 암호가 **항상** 거절됐다. 원인 세 겹: ① 잠금 화면이 스스로 Secure Event Input을 잡아 `InputReceiver`가
「보안 입력 중」으로 멈춤 → `textAndReturn`·키 모두 버림, ② `injectTextAndReturn`이 `secureInput`이면 `.blocked`, ③ 글자를 유니코드
문자열 이벤트(virtualKey 0)로 보내 잠금 화면이 받는지 불확실. 데스크탑은 여기에 더해 `allowsLockedEntry`가 미보정 빌드 값만 보고
커뮤니티 신뢰(`desktopTrust`)를 무시했고, `AgentsToZScreenLockedInput` 플래그는 어떤 빌드에도 없어 B가 컨트롤러의 잠금 입력을 막았다.
- **예외는 하나**(`LockScreenEntry.opens`): 로그인 세션이 잠겼다고 말하고(`ScreenLock.isLocked == true`) 멈춤의 이유가 Secure Event Input
  **뿐**일 때. Mac에서 보류(heldAtMac)·로컬 사용·모니터 없음은 그대로 막는다. 잠기지 않은 Mac의 다른 앱 보안 입력칸에는 여전히 거절.
- 잠금 화면 입력(`injectLockScreenPassword`): `IOPMAssertionDeclareUserActivity`로 디스플레이를 깨우고 Shift 한 번으로 암호칸을 띄운 뒤,
  ASCII 가능 자판(`TISCopyCurrentASCIICapableKeyboardLayoutInputSource` + `UCKeyTranslate`, 없으면 US ANSI)의 **키 코드**로 친다.
- 데스크탑: 커뮤니티 신뢰로 조작이 허용된 컨트롤러는 잠금 입력도 열린다(`ReleaseGate.lockedInputOpen(desktopTrust:)`).
- 성공 판정은 화면이 아니라 B의 인증된 `macUnlocked` 신호뿐이다. 그때만 암호를 저장한다.
  - 폰: `ScreenMacPasswordVault`(Mac 지문별, `biometryCurrentSet`, `WhenPasscodeSetThisDeviceOnly`, 기기 암호 대체 없음). 잠긴 Mac에
    연결되면 저장된 암호로 Face ID 1회 → 자동 해제(연결당 한 번). 카드에 「Face ID로 잠금 해제」·직접 입력·「저장된 암호 지우기」.
  - Viewer: `ViewerMacPasswordVault`(Viewer 접근 그룹 data-protection 키체인, `biometryCurrentSet`, 대체 없음). 「Touch ID로 잠금 해제」는
    HumanButton 증명 + Touch ID. Viewer 소스 계약의 「하드웨어 키만 버퍼를 채운다」에 이 한 경로만 예외로 넣었다(검사가 함수·볼트 ACL을 확인).
  - Viewer는 기본값(UserDefaults)을 읽지 않는 계약이라 「다음에 Touch ID로 해제」 선택은 실행 중에만 기억한다.
- 실측(2026-11-19, 1호 macOS 26.7, 잠금 즉시): 사용자 세션 프로세스가 `pmset displaysleepnow`로 잠긴 화면을 깨우고 키 코드 3개를 쳐
  암호칸에 `•••`가 찍혔고 Delete로 지워졌다(Accessibility 권한 있는 프로세스). 앱 경유 종단 간(폰·Viewer → 해제 → `macUnlocked`)은
  아래 실기 기록을 본다. 로그인 창·재시작 직후·FileVault 해제 전은 여전히 범위 밖(root 구성요소 없음).
- Viewer는 실행 중인 세션 동안 A를 깨워 둔다. 보기의 최대 60분 또는 조작의 유휴 60분·최대 8시간 동안 자리를 비운 A가 자동 잠기지 않을 수 있다. 실제 절전·화면 보호기 동작은 실기 확인이 남았다.

## 대상 Mac의 세션 바

폰과 Mac 세션은 같은 `ScreenMacHold`를 쓴다. 대상 Mac에서 「원격 입력 멈추기」나 「보기만」을 누르면 이후 다른 기기가 다시 연결해도 원격 입력이 일시 정지된다. 「보기만」은 현재 세션의 권한을 낮춘다. 보류 해제는 대상 Mac에서 인증해 다시 켜거나, 해당 버튼 안의 새로운 단일 하드웨어 클릭으로 「다시 넘기기」를 누를 때만 가능하다. 접근성 누르기·원격에서 주입한 클릭·다른 프로세스의 클릭은 거절한다. pid 0 규칙의 가상 HID 판별은 S-M3 실측 전 가정이다.

Screen 막대의 예전 「직접 하기」는 「원격 입력 멈추기」로 표시한다. Viewer 창은 현재 입력을 보낼 수 있을 때
원격 화면에서 바로 클릭하거나 입력할 수 있다고 안내한다. Screen의 자체 원격 주입 표시가 있는 클릭으로
대상 Mac의 「원격 입력 멈추기」를 누르면 막대에 4초 동안 「이 Mac 앞에서 누르는 버튼입니다 · 원격 조작은
연결한 화면에서 합니다」를 띄운다. 2026-11-10 3호 Viewer → 1호에서 종전 버튼을 네 번 눌렀을 때 1호
Screen 로그에 `take-over ignored from remote Screen input`이 남았다. AI 컴퓨터 유즈 막대의 「직접 하기」는
사람에게 AI의 제어를 돌려주는 별도 동작이다.

### 원격 끌기 — 누름 번호·클릭 수·이동량 (2026-11-14)

1호 Viewer → 3호(macOS 26.5, Screen 2735)에서 클릭은 되는데 창 제목 막대를 끌어도 창이 움직이지 않았다. 주입기
(`InputInjector`)는 누른 채 움직이면 `leftMouseDragged`를 제대로 만들었지만, `CGEvent(mouseEventSource:…)`가 비워 두는
필드를 채우지 않아 모든 주입 이벤트가 **mouse event number 0·delta 0**이었다(만들기만 하고 보내지 않는 프로브로 확인).
하드웨어는 누름마다 새 번호를 주고 그 누름의 끌기·놓기가 같은 번호를 단다. Chromium Mac 호스트도 같은 이유로 누름·끌기·놓기에
자기 번호를 달고 끌기에 클릭 수를 싣는다(macOS 27은 번호가 누름과 다른 끌기를 무시해 제목 막대 이동만 실패했다 — Apple 포럼
834488). 이제 `InjectedMouseFields`가 누름 번호(누름·그 누름의 끌기·놓기), 끌기의 클릭 수, 모든 움직임의 정수 이동량
(반올림, 나머지 이월 — 버림은 부동소수 잡음으로 한 점씩 잃었다)을 채운다. ⚠️ macOS 26에서 이것이 원인이었는지는 **새 Screen을
대상 Mac에 깔고 끌어 봐야 확정**이다 — 단위 검사는 필드 값만 증명한다. 고친 쪽은 **조작당하는 Mac(Screen)** 이다.

Viewer는 입력을 보류한 Mac의 이름과 그 Mac에서 열어야 할 「Mac 연결」을 표시한다. 생체 승인 기기에서는
현재 세션의 Mac에 대한 기존 위임 상태와 해제 요청을 세션 창에서 확인할 수 있다. 보류 중에도 작성 칸에서
텍스트를 조합할 수 있으며, 해제된 뒤 「보내기」를 눌러 전송한다.

## 검증과 남은 사람 단계

### Screen 시작 시 SwiftUI 측정 재진입 (2026-11-04 수정 소스)

2320 설치본은 두 Mac에서 상태 창을 처음 배치할 때 AttributeGraph `value_set`의 precondition으로
SIGABRT 종료했다. `ScreenMacConnectionHub.sizeThatFits`가 호출한 `fittingHeight` 안에서
`layoutSubtreeIfNeeded`를 강제해, 제약을 측정 중인 상위 NSHostingView의 렌더 트랜잭션에 재진입했다.
폭에 따른 줄바꿈 측정은 필요하므로, SwiftUI coordinator가 재사용하는 분리된 동일 허브 하나에서만 레이아웃과
`fittingSize`를 계산한다. 측정 허브는 창에 붙이지 않고 실제 동작도 연결하지 않아 상위 hosting 렌더에 재진입하지 않는다.
등록·인증·수신 권한은 바꾸지 않는다.

기존 순수 AppKit 허브의 8개 밝은/어두운 렌더만으로는 이 충돌을 잡지 못했다. 같은 공통 검사에 연결된
`ScreenConnectionHubRender`는 production SwiftUI representable을 GroupBox·ScrollView에 넣고,
화면에 띄우지 않는 NSWindow에서 실제 hosting 측정·목록 상태 변경·텍스트 배치도 검사한다. 서비스·키·TCC·
네트워크·입력·실제 화면 캡처를 사용하지 않는다. 수정 소스의 이 회귀 통과와 서명된 설치본의 시작·상호 제어 실기는 구분한다.

`bun run test:screen-control`은 프로토콜·호스트·세션 바 모델과 오프스크린 렌더를 검증하며 `bun run test:ios`는 폰 경로를 별도로 검사한다. 실제 창의 레벨·끌기·하드웨어 입력, 등록 시트, 두 Mac 간 연결 및 잠금 화면은 이들 검사만으로 증명되지 않는다. S-M3, Mac App Attest(S-K2), WARP 간 경로(S-N2), screen-push 배포(H10), 두 Mac 실기 점검 및 생체·SAS 승인은 사람이 수행한다. H1 전용 프로필 발급과 로컬 QA 서명은 2026-11-02 확인했으며, 공증·설치와 운영 배포는 각각의 승인과 결과 확인이 필요하다.

S-M3의 사람 실행용 `AgentsToZInputProbe`는 자기 창의 시험 영역에서 PID·키보드 타입·소스 상태만 제한된 크기로 집계한다.
컴파일만으로 창을 열지 않고, 진단기는 원격 세션·입력 주입·TCC 요청·키체인 접근을 하지 않는다.
출처 라벨은 사람의 주장이고 보고서는 `certifiesCalibration:false`다. 누락·충돌·초과를 판독하는 [실측 절차](../design/mac-to-mac-2026-11-01/SPIKES.md)를 따른다.
이 실행 대상은 배포 번들에 넣지 않으며 `ScreenInputCalibration.current`나 조작 관문을 변경하지 않는다.

## Viewer 포장 경로 (2026-11-02)

`bun scripts/build-viewer-app.ts --sign <Developer-ID-지문> --bundle-version 1.2.3 --output /절대경로/AgentsToZViewer.app`
은 독립 Viewer 앱을 만든다. 기존 출력은 덮어쓰지 않는다. 기본 프로필은
`native/screen-control/App/AgentsToZ_Viewer_Developer_ID.provisionprofile`이며 `--profile`로 명시할 수도 있다.
컴파일 전에 전용 App ID·팀·배포 프로필·만료·공개 인증서 지문 소속을 확인한다. H1 프로필이 없으면 즉시 실패하며
Screen 프로필·ad-hoc 서명으로 대체하거나 프로필을 생성하지 않는다. secure timestamp가 필수다.

메인 앱 빌드의 `--developer-id --with-viewer`는 같은 버전의 Viewer를 `Contents/Helpers/AgentsToZ Viewer.app`에 넣는다.
이 이름은 Rust 설치·상태 조회의 `app_name`과 같아야 한다. 이름이 다르면 `bundled:false`가 되어 버튼도 숨겨진다.
이름 일치 회귀는 `tests/viewer-bundle.test.ts`가 확인한다. 독립 QA 빌더의 출력명 `AgentsToZViewer.app`과 배포 payload 이름은 구분한다.
`--with-viewer` 없는 기존 빌드 동작은 유지한다. GUI 서명 파이프라인은 Viewer의 독립 서명과 정확한 키체인 그룹을 검증·보존하고,
외부 번들 공증 후 Viewer 자체에도 티켓을 스테이플한다. 기존 Rust 설치 경로가 이 고정 경로의 앱을 독립 설치한다.
빌더는 세션 시작·앱 실행·설치를 하지 않는다. 2026-11-02 전용 Viewer 프로필로 `0.0.0` 로컬 QA 서명·secure timestamp·strict 검증을 통과했다.
프로필과 QA 앱은 원본 저장소의 gitignored 검증 산출물에 보존했다. 기본 프로필 경로도 기기별 빌드 입력으로 Git에서 제외한다.
발급된 프로필에는 App Attest entitlement가 없다. Apple 공식 `isSupported` 문서와 설치 SDK는 Mac에서 false라고 명시한다.
S-K2는 문서상 미지원이며 런타임 실측·PASS가 아니다. 미결속 등록의 푸시 관문을 유지한다.
후속 QA Viewer 0.0.2의 공증·양쪽 Gatekeeper는 통과했으며, 메인 설치본 갱신과 두 Mac 실제 세션은 미완료다.
최신 범위는 [커뮤니티 Viewer 기록](../handoff/2026-11-01-codex/COMMUNITY-VIEWER-2026-11-02.md)을 따른다.
[상세 영수증과 검증 범위](../handoff/2026-11-01-codex/VIEWER-READINESS-2026-11-02.md)를 따른다.
후속 포장 이름 수정·설치본 진단·최신 verify 실패는 [버튼 점검 기록](../handoff/2026-11-01-codex/VIEWER-BUTTON-2026-11-02.md)을 먼저 확인한다.

Viewer와 모바일은 생체 승인, 근거리/사설망/중계 경로 열기, Mac 인증, 첫 화면을 구분한다.
Viewer에서 취소된 연결은 다른 경로를 시도하거나 인증 메시지를 보내지 않는다. 모바일도 사라진 시도의 키 교환을 시작하지 않는다.
승인 후 인증 실패에 따른 다른 경로 재시도나 자동 재연결은 추가하지 않았다.

## 커뮤니티 발견과 추가 안내 (2026-11-02)

사용자가 Jump Desktop에서 「Mac 추가…」가 반응하지 않는다고 보고했다. 안내를 여는 동작까지 물리 입력으로
제한했던 것을 분리해, 목록 새로 고침과 등록 안내를 일반 AppKit 버튼으로 연다. 안내 닫기·취소·다시 찾기도
같은 경로로 처리해 원격에서 연 안내를 원격에서 닫을 수 있다. 이 처리기는 `HumanProof`를
만들지 않는다. 등록 상대 선택·키 생성·코드·등록 저장·연결 시작과 생체 인증은 기존 관문을 그대로 사용한다.

사이드카의 기존 community-status 결과를 재사용해 `viewer-community.json`에 발견용 정보만 원자적으로 쓴다.
`AgentDialogueHostDependencies.communityDirectory` 콜백은 선택적이며 실패가 우편함을 중단하지 않는다.
계정 전환·회원 캐시 무효화는 목록을 지우고 이전 계정의 늦은 응답은 내보내지 않는다. 새 RPC·타이머는 없다.
Viewer는 소유자 전용 정규 파일·최대 32KiB·최대 64기기·90초 유효기간·엄격한 형식을 확인한다.
기기 이름·불투명 참조·최근 응답 시각만 전달하며 주소·키·권한·명령·credential은 금지한다.

목록의 「화면 등록 안내…」는 해당 이름을 참고 문구로만 보여 준다. 같은 이름으로 기존 Mac 키에 결속하지 않고
기존 등록부를 수정하지 않는다. 가입은 화면 제어 승인이 아니며 최근 응답은 현재 연결 가능성의 증명이 아니다.
최초 등록은 아직 Bonjour/AWDL 근거리 방식이고, 인터넷 최초 등록·Mac 조작 관문·상호 실기 확인은 별도 미완료다.
이 변경을 설치하지 않은 기존 메인 앱은 힌트 파일을 만들지 않으므로 Viewer만 갱신하면 목록 안내가 표시된다.

사용자 실기 스크린샷에서 목록과 선택한 기기의 등록 안내 표시를 확인했다. 0.0.3 QA에서는 안내를 열자마자
검색하지 않고, 상대 Screen 준비 → 명시적인 「등록 창 찾기」 → 최대12초 검색 → 결과/복구 안내로 진행한다.
끝나거나 닫힌 검색은 브라우저와 마감 작업을 취소하고 이전 검색의 늦은 결과를 버린다. 인터넷 최초 등록
미지원과 상대 Screen 업데이트 필요를 안내에 표시한다. 제품 문구의 A/B 표현을 상대 Mac으로 바꾸고,
발견 목록의 OPS 접미사와 날짜 표시는 표시용으로만 정리한다. 원래 이름과 등록 키는 바꾸지 않는다.

## Viewer가 미룬 업데이트를 스스로 말한다 (2026-11-06)

메인 앱은 실행 중인 Viewer를 멈추지 않는다(SR-35). 그래서 교체는 Viewer가 닫힌 뒤로 미뤄진다. 그런데 미룬 교체를 **10분마다만**
다시 봤고, 안내도 메인 앱 패널에만 있었다. 실측(1호): 19:21에 2366 앱으로 바뀔 때 2320 Viewer가 열려 있었다. 사람이 닫았지만,
19:23에 Dock에서 다시 열자 옛 2320이 다시 떴다. 결국 사람은 계속 옛 커뮤니티 화면을 봤다.
- **메인 앱**(`screen_helper.rs`): 미룬 업데이트가 있으면 5초마다(`DEFERRED_POLL`) `pgrep`으로 닫혔는지만 본다.
  닫혔을 때만 서명 검사가 있는 전체 설치를 한다(`pass_due`). 남겨 둔 백업과 아직 열린 helper는 그대로 10분 주기다.
  매 5초 서명 검사를 돌리지 않는 이유는 한 번의 시도가 `codesign`을 네 번 부르기 때문이다.
- **Viewer**(`ViewerUpdateNotice.swift`): 실행 중인 메인 앱이 더 높은 CFBundleVersion의 Viewer를 품고 있으면 메인 창 맨 위에
  「새 Viewer N 준비됨 · 지금 M」 한 줄과 「업데이트하고 다시 열기」 버튼 하나를 보인다. 1분마다 다시 읽는다.
  버튼은 `~/Library/Application Support/AgentsToZ Viewer/update-reopen-request`를 남기고 종료한다.
  메인 앱은 미룬 설치를 끝낸 직후 이 파일이 있으면 새 Viewer를 **한 번** 연다. 파일은 120초 안에 쓴 256바이트 이하 일반 파일이어야
  하며, 링크는 따라가지 않고, 판정 결과와 상관없이 지운다(`take_reopen_request`).
- Viewer는 설치·검증을 하지 않는다. 표시만 한다. 사람이 그냥 종료한 Viewer는 다시 열지 않는다(요청 파일이 없으면 열지 않는다).
- 검증: `cargo test --lib screen_helper`(`a_waiting_update_is_tried_once_the_helper_closes`, `a_reopen_request_is_fresh_plain_and_used_once`),
  `swift test --filter ViewerUpdateNoticeChecks`(두 쪽이 같은 경로 문자열을 쓰는지도 본다).

## Screen도 미룬 업데이트를 버튼 하나로 적용한다 (2026-11-08)

Screen도 실행 중이면 교체가 미뤄진다(`defer_while_running`). 그동안 안내는 「현재 연결을 마친 뒤 앱을 완전히 종료하고 여기서 다시
여세요」뿐이었다. 실측(3호·1호, 2486): 앱 안 Helpers 사본을 손으로 열면, 같은 번들 ID라 설치본 교체가 계속 미뤄졌다.
1호에는 Screen이 두 개 떠 있었다. 사람에게 「완전히 종료」를 맡기면 이렇게 끊긴다.
- **버튼**: 「새 버전으로 다시 열기」(`restart_screen_helper`). 세 표면에 같은 버튼 하나다: 근무 모드 패널, 작업 공간 「Mac 연결」, QR 원격 대화상자.
  표시 조건(`screenHelperLines().restart`)은 셋이 모두 맞을 때다. 미룬 업데이트가 있고, 이 설치본만 실행 중이며, 그 상태 파일을 읽었다.
  누군가 이 Mac 화면을 보고 있으면(`viewing`) 버튼은 보이되 꺼진다. 버튼이 없을 때(다른 경로 사본·상태를 못 읽음)는
  예전 손 안내(`screenUpdatePendingQuit`)를 그대로 보인다.
- **네이티브**(`restart_with`): 화면 조건을 다시 확인한다. 미룬 업데이트가 없거나, 다른 사본이 있거나, 상태를 못 읽었거나, 보고 있는 연결이 있으면
  거절하고 이유를 말한다. 조용할 때만 그 설치본의 예상 프로세스를 멈춘다. 그다음 「열기」와 같은 서명 검사 설치(`ensure_independent_install`)를 하고
  여는 경로(`open_with`)를 탄다. 멈춘 뒤 설치가 실패하면 열기 경로의 오류를 그대로 보인다.
- 검증: `cargo test --lib screen_helper`(`restart_stops_a_quiet_waiting_screen_then_installs_and_opens_the_new_one_and_refuses_otherwise`),
  `tests/work-mode-screen-helper.test.ts`, `tests/work-mode-ui.mjs`(패널·QR, 그리고 import된 `workspace-tools-ui.mjs`).

## 휴대폰·iPad의 「화면 연결 경로」는 그 경로가 있는 Mac에만 적용된다 (2026-11-08)

1호 시험(2026-11-07): iPad에 「사설망 · Cloudflare」가 저장돼 있으니 같은 Wi‑Fi의 Mac도 시도조차 하지 않고 「이 Mac의 사설망 경로가 없습니다…
Cloudflare One Agent에 등록」으로 막혔고, 사람은 선택기를 「자동」으로 바꾼 뒤에야 연결했다. 경로 선택은 기기 하나에 한 값인데 사설망·자체 중계 경로는
**Mac마다** 저장된다. 이제 `ScreenConnectionRoute.resolved(hasPrivateNetwork:hasRelay:)`(ScreenControlCore)가 그 Mac에 없는 경로를 `automatic`으로
바꾸고, 있는 경로는 고른 그대로 쓴다. `automatic`은 여전히 사설망에 닿지 않는다. 연결 화면의 「경로」 표시는 실제로 쓴 경로다.
- 사설망 경로가 있는데 전송이 실패한 경우는 자동으로 다른 길로 넘어가지 않는다(명시한 선택을 지킨다) — 실패 문구가 「같은 Wi‑Fi면 ‘자동’으로」를 알린다.
  인증 실패 뒤에는 어떤 경로로도 넘어가지 않는다(기존 규칙).
- 검증: core 검사 「a route the Mac lacks connects automatically」, `tests/ios-screen-route.test.ts`(앱이 연결 전에 `resolved`를 쓰고 거절 문구가 없다),
  iOS 시뮬레이터 빌드. TestFlight 배포는 별도다(3호에는 ASC issuerId가 없다).

## 「연결할 다른 Mac N대」는 목록과 같은 순간에 센다 (2026-11-08)

3호 실기: 본창에는 1호가 공통 등록 행(「기기 신뢰로 연결」)으로 보이는데 시트의 「현재 등록 동작」은 「연결할 다른 Mac 0대」였다.
- **원인(증상)**: 그 숫자는 커뮤니티 새로 고침이 끝날 때 `message` 문장에 박혔다. 그 뒤에도 공통 목록(`unified.targets`)은 바뀐다 — 연결·데스크톱 전환의
  `currentAuthorization()`이 다시 조회하고(문장은 다시 쓰지 않는다), 90초 임대가 끝나면 비워진다. 이제 `ViewerCommunityAccount.registeredStatus`는
  숫자를 쓰지 않고, 숫자는 시트를 그릴 때마다 목록에서 세는 요약 줄(`ViewerCommunitySummary`) 하나뿐이다. **상태 문장에 개수를 다시 넣지 말 것.**
- **같은 Mac의 Viewer 두 개**: 1호·3호 모두 2504 Viewer가 둘(`~/Applications`와 앱 안 `Helpers`) 떠 있었다. 같은 번들 ID·키체인 그룹이라 공통 등록 저장소를
  함께 쓰는데, `hasEnrollmentPlan`은 시작할 때만 읽었다 — 먼저 뜬 쪽은 다른 쪽이 만든 계획을 모른 채 공통 행을 보여 주며 옛 커뮤니티로 세고 옛 경로 행도
  남겼다. 이제 새로 고침마다 저장소를 읽어 **올리기만** 한다(내리지 않는다 — 읽지 못한 저장소를 약한 경로로 보지 않는 기존 규칙과 같다). 이번 3호 증상의
  원인은 아니었다(3호 Screen은 14:07부터 등록 상태였다) — 코드로 재현한 같은 부류의 결함이다.
- **1호의 「QA 0.0.9」 Viewer**(`~/Applications/AgentsToZ Community QA 0.0.9/`)에는 커뮤니티 설정(`AgentsToZCommunityConfigurationV1`)이 없다. 공통 등록 경로가
  아예 없어서 옛 커뮤니티만 세고(다른 Mac 0대) 3호는 발견 안내로만 보인다. 결함이 아니라 오래된 사본이다 — 같은 Mac의 2504 Viewer를 볼 것.
- **3호→1호 `answer.peer-closed`**: 1호 Screen 로그가 `incoming refused before handshake reason=safety-not-ready`(17:07·17:33)였다. 1호·3호 Screen 모두
  `safety poll failed code=community.service.SAFETY_NO_WATCHER` — 관리 휴대폰 감시가 서버에 없다. 의도된 안전 관문이며 그대로 둔다. 풀리는 길은 관리 휴대폰
  AgentsToZ 앱 → 아젠투지 커뮤니티 → 「공통 알림 허용·상태 반영」이다. 진단: `log show --predicate 'subsystem == "com.intenet.agentstozbycs.screen-community"'`.
- 검증: `ViewerSharedStoreChecks`(다른 프로세스가 만든 계획을 다음 새로 고침에 본다 — 수정 전 실패 확인 · 계획 없는 키는 세지 않고 한 번 올린 값은 내리지 않는다 ·
  상태 문장에 개수가 없다).

## Cloudflare 화면 연결의 안전 감시는 그 Mac에 QR로 등록한 휴대폰이 맡는다 (2026-11-08)

증상: 휴대폰 → Mac 화면은 **근거리에서는 되고 Cloudflare(커뮤니티)에서는 안 됐다.** Mac → Mac도 같았다. Appium으로 iPhone 17 Pro(TestFlight
2505)를 직접 조작해 확인한 원인은 하나였다.
- 받는 Mac의 Screen은 서버의 안전 라운드에 감시 휴대폰이 0대면(`SAFETY_NO_WATCHER`) 커뮤니티로 오는 모든 프로토콜 6 연결을 핸드셰이크
  전에 닫는다(`incoming refused before handshake reason=safety-not-ready`). 휴대폰 자신의 Cloudflare 연결도 마찬가지다. 근거리(QR 등록)
  경로는 이 관문을 지나지 않아서 동작했다.
- 서버의 감시 휴대폰 조건은 `admin` 회원 + `screen.view` + 유효한 안전 구독(`screenSafety.ts` `watchers()`)이다. 그 휴대폰은 3호가
  관리 역할 변경 없이(기본값) 승인해서 `admin=false`였다. 관리 역할을 받는 승인 요청은 Mac 창에 아무것도 띄우지 않았다(Viewer 본창
  배너와 Dock 배지에만 나타남).
- 휴대폰은 이 거절을 「연결이 끊겼습니다」로만 보였다. `transportFailure`는 `TransportError`만 다루기 때문이다.

**사람의 결정(같은 날):** 「QR로 등록한 데스크탑들은 데스크탑 간 제어도 되게 — 보안도 지키고 기능도 하나로」. QR 승인 창의 동의는
기본으로 켜 두고, 근거리와 인터넷을 처음부터 함께 연다.

구현(관문은 그대로이고, 감시자가 될 수 있는 기기만 넓혔다):
- 받는 Mac은 다음 둘 중 하나가 있을 때 프로토콜 6 연결을 받는다(`ScreenService.unifiedWatched`).
  - 커뮤니티 감시자(`safetyPoller.isReady`)
  - **이 Mac에 QR로 등록해 「알림 받기」를 켠 휴대폰**(`ScreenPeerKeys.phoneWatchOpen`). 조건: 등록이 남아 있고, 알림·원격 중지
    라운드가 **90초 안에** 중계에 닿았으며, 중계가 그 라운드의 휴대폰 중 **그 Mac 알림 토큰을 가진 기기가 1대 이상**이라고 답했을 것
    (`fetch` 응답의 `watching`, `PushLiveness.isWatching`). 커뮤니티 감시자의 증거 시한(≤90초)과 같은 길이다. 옛 경로들의
    30분 관문(`pushGateOpen`)은 그대로다(등록된 휴대폰 수만 본다).
  - ⚠️ **v2522(2a168d6e)에는 `watching` 조건이 없었다** — QR 등록만 있고 「알림 받기」를 켜지 않은 휴대폰도 감시자로 셌다. 그러면 연결
    알림도 원격 해지도 그 휴대폰에 닿지 않는다. 그래서 v2522는 설치하지 않았다(사람의 결정). `watching`은 서명되지 않은 중계의 말이다 —
    옛 30분 관문이 「중계가 답했다」를 믿는 것과 같은 수준의 신뢰다. 중계가 이 필드를 모르면(옛 함수) nil → 0으로 보고 감시창을 열지
    않는다(닫힌 쪽으로 실패). 그래서 **함수 `screen-push`를 먼저 배포한 뒤** Mac 앱을 설치한다. 숫자가 이상하면(음수·문자) 감시만 없다고
    보고 그 라운드의 원격 중지 명령은 그대로 처리한다.
- 연결된 동안 두 감시자가 모두 사라지면 그 연결을 끝낸다(`pushLivenessChanged`, 10초 상태 타이머와 매 라운드에서 확인).
- 이 경로로 연결을 받으면 QR 휴대폰에 알림을 보낸다. 쓰는 이벤트는 기존 H10 `ScreenEvent`의 종류 1·3이다(`ScreenPush.notify(admission)`
  — 이미 있었지만 호출되지 않던 함수). 중계는 `fetch` 응답에 `watching` 하나만 더했다(위).
- 휴대폰의 「이 기기 해지」(알림의 행위자 또는 지금 연결된 기기)가 이 연결에도 닿는다. 연결을 끝내고, 이 Mac에서 원격 허용을 끌 때까지
  그 커뮤니티 기기를 받지 않는다(`refuseCommunitySession`). 커뮤니티 등록은 발급자의 것이라 지우지 않는다. 커뮤니티 감시자의 revoke와
  같은 범위다. 연결이 시작되기 전에 보낸 명령은 닿지 않는다(`registeredAt` = 연결 시작).
- 「지금 끊기」·「화면 제어 전체 끄기」는 원래부터 이 연결을 끝냈다.
- QR 승인 창(커뮤니티에 들어간 Mac)에 `CommunityApprovalGuide.qrWatcherConsent`가 보인다. 끄는 스위치는 Mac의 원격 허용이며, 이것이
  원래부터 수신 동의다. 휴대폰은 그 동의에 필요한 감시를 채울 뿐이다.
- 안내 문구는 모두 「받는 Mac마다 휴대폰을 QR로 한 번 등록하고, 휴대폰에서 그 Mac의 「알림 받기」를 켠다」로 바뀌었다(`watcherSteps`,
  `CommunityApprovalGuide.phoneAlertAction`, 거절 문구, Screen 창, 휴대폰의 `notWatcher`). 관리 역할은 다른 기기의 등록 요청을 승인할 때만 필요하다.
- 휴대폰: QR 등록이 끝난 화면에 그 Mac의 「알림 받기 · Face ID」 버튼이 바로 나온다(`ScreenRegistrationSheet`, 「등록했습니다」 아래).
  Mac 목록에서 알림이 꺼진 Mac은 「화면 보기 · 조작 · 안전 알림 꺼짐」으로 보인다(`ScreenMacsSection.alertsOff`). 예전에는 이 스위치가
  Mac 줄의 ⋯ 메뉴 안에만 있었다.

남은 것: 실제 기기에서 확인해야 한다. 3호·1호에 휴대폰을 QR로 등록하고, 등록 화면에서 그 Mac의 「알림 받기」를 켠 뒤, Mac ↔ Mac과
휴대폰 → Mac Cloudflare 연결이 열리는지, 연결 알림이 휴대폰에 오는지, 휴대폰의 해지로 끊기는지를 본다. 2호처럼 아직 커뮤니티에 들어가지
않은 Mac은 Viewer의 커뮤니티 입장(그 Mac에서 Touch ID)이 먼저다. 2호는 Windows라 이 Mac Screen 경로가 없다.
검증(소스): `test:screen-control` 통과, `UnifiedControllerSessionTests`(해지가 열린 연결에 닿음),
`testPhoneWatchNeedsAPhoneInUseAndARoundWithinNinetySeconds`(「알림 받기」 없이는 열리지 않음), PushChecks
「poller reads how many named phones watch this Mac」, `tests/screen-push-protocol.test.ts`(`watching` 단위·PostgreSQL e2e 0→2),
`tests/ios-screen-route.test.ts`(휴대폰 버튼·표시).

### 받은 연결을 유지하는 조건도 같게, 중계 없는 빌드는 그렇게 말한다 (2026-11-08 후속)

감사(소스 읽기)에서 두 가지가 더 나왔다. 둘 다 실기로 재현하지는 않았다 — 3호는 아래 ① 때문에 연결이 한 번도 들어오지 않았다.
- **① 3호에 설치한 Screen 2525에는 알림 중계 주소가 없었다.** 두 Screen 사본 모두 Info.plist에 `AgentsToZScreenPushURL`이 없어서(PlistBuddy로 확인)
  `ScreenPush.fromBundle`이 nil이었다. 그러면 중계 라운드가 돌지 않아 `PushLiveness.isWatching`이 늘 false다. 위의 QR 휴대폰 감시는 그 빌드에서 열릴 수 없었다.
  로그는 30초마다 `SAFETY_NO_WATCHER`뿐이라 이 원인을 로그로 가를 수 없었다. 빌드 관문은 `docs/claude/build-release.md`(「Screen 동봉과 독립 설치」)에 있다.
- **② 갱신 루프가 관리 휴대폰 감시자만 인정했다.** 받기(`receiveUnified`·`accept`)는 `unifiedWatched`(관리 감시자 또는 QR 휴대폰)를 보지만,
  20초마다 도는 `watchUnifiedSession`의 갱신은 `safetyPoller?.isReady == true`를 요구했다. 그래서 QR 휴대폰 감시로 들어온 연결은 첫 갱신(약 20초)에서
  「해지」로 끝났을 것이다. 끝나면서 `safetyPoller.invalidate`가 관리 감시자 상태 문장도 틀린 이유로 덮어썼다.
  - 고침: 갱신 판정을 순수 함수 `ScreenUnifiedRenewal.decide`(`ScreenSessionRules.swift`)로 뺐다. 받을 때와 같은 두 감시자를 본다.
    등록이 그대로인지 보는 항목은 예전 guard와 같다(이 Mac 등록의 ID·revision·host 키, 상대 revision, 휴대폰 사용 세션 ID·키). 감시자가 둘 다 없거나 등록이 바뀌면 끝낸다.
  - 관리 감시자의 증거(`invalidate`)는 그 감시자가 준비돼 있었을 때만 함께 무효로 한다. 준비 안 된 감시자의 문장(왜 준비 안 됐는지)은 그대로 둔다.
  - 관문 강도는 같다. 받는 조건과 유지 조건이 같아졌을 뿐이다. 감시자가 모두 사라지면 끊는 일은 원래대로 `pushLivenessChanged`와 감시자 콜백이 맡는다.
- **③ 진단 로그**(공개 Bool·숫자·코드만, 주소·키·ID 없음): 시작할 때 `push relay configured=<bool>` 한 번, QR 휴대폰 감시가 바뀔 때 `phone watching=<bool>`,
  중계가 답한 라운드의 `push round phones=<n> watching=<n>`, 실패한 라운드는 `push round failed code=<code>`, 갱신으로 끝난 연결은
  `community session renewal ended code=… community=<bool> phone=<bool>`.
  - **2026-11-09**: `push round phones=…` 줄은 숫자가 바뀔 때, 켠 뒤 첫 라운드, 실패 다음에 다시 답한 라운드에만 남긴다(30초마다 쌓이던 notice,
    `CommunityScreenDiagnostics.PushRoundLog`). 실패 줄은 매번 남긴다. 그래서 숫자가 그대로인 동안 줄이 없는 것은 정상이다 — 지금 값은 마지막 줄이다.
    검증: `CommunityScreenDiagnosticsChecks`의 `testTheRelayRoundLineIsLoggedOnlyWhenItsCountsChange`와 소스 검사(옛 코드에서 실패 확인).
- **④ 중계 없는 빌드의 문구**: `ScreenService.phoneWatchAvailable`(= push 있음). 없으면 Screen 창이 감시자 없음 안내(끝이 「알림 받기」) 대신
  `CommunityApprovalGuide.noPhoneRelayLine`을 보인다. 「이 Screen 빌드에는 휴대폰 알림 중계가 없어 QR로 등록한 휴대폰이 이 Mac을 지켜볼 수 없습니다. 알림 중계가 들어간
  AgentsToZ로 업데이트하세요」. QR 승인 창도 `qrNoRelayConsent`로 바뀐다(근거리 연결은 그대로). 보내는 쪽의 거절 문구(`.refused`)는 받는 Mac의 빌드를 알 수 없다.
  그래서 끝에 「휴대폰 알림 중계가 없는 Screen이면 그 창이 그렇게 알려 줍니다」를 더해 그 창으로 보낸다.
  - **2026-11-09**: 이 줄을 고르는 조건이 감시자 문장과 `noWatcherNotice`의 문자열 비교였다 — 문장을 고치면 조용히 옛 안내(「알림 받기」)로 돌아갔다.
    이제 실패한 안전 폴링의 오류에서 정한 `ReceivingSafetyReason`(`SAFETY_NO_WATCHER` → `.noWatcher`)을 본다(`ScreenService.noteSafetyPoll`,
    `safetyWatcherChanged`). 다음 문장(중지·만료·갱신)이나 더 이상 보고되지 않는 옛 폴링은 그 이유를 물려받지 않는다. 폴러 파일은 이 레인 소유가 아니라
    폴러 콜백은 그대로 문장만 넘기고, 이유는 ScreenService가 넘긴 poll 클로저에서 기록한다.
    검증: `testTheNoRelayLineFollowsTheFailedPollsTypedReasonNotItsSentence`(실제 폴러 경유, 바뀐 문장에서도 중계 없음 줄 — 옛 비교로 되돌리면 실패 확인).
    옛 폴링을 버리는 근거는 중지·새 binding 때 run을 올리는 두 줄뿐인데, 둘을 빼도 위 검사는 통과했다(2026-11-09 검토) —
    `testStoppingOrRebindingTheSafetyPollerLeavesAnOlderPollsReasonBehind`가 실제 중지 경로와 binding 순서를 붙잡는다(빼면 실패 확인).
- 검증(소스·단위): `UnifiedControllerSessionTests`의 `testTheRenewalKeepsAConnectionOnTheWatcherThatAdmittedItAndEndsItWithoutOne`
  (관리 감시자 미준비 + QR 휴대폰 감시 → 유지, 둘 다 없음 → 종료·문장 유지, revision·키·세션 불일치 → 종료. 옛 조건으로 바꾸면 실패하는 것을 확인),
  `testTheRenewalLoopUsesTheAdmissionWatcherCondition`(루프 안에 관리 감시자 단독 조건이 다시 생기지 않음),
  `testABuildWithoutAPhoneAlertRelaySaysSoInsteadOfSendingThePersonToTurnOnAlerts`, `CommunityApprovalGuideChecks`·`CommunityScreenDiagnosticsChecks`(문구·로그 줄).
  남은 것: push 주소가 든 Screen을 3호에 설치한 뒤 휴대폰 「알림 받기」 → 로그 `phone watching=true` → 5G에서 커뮤니티 줄로 연결해 60초 넘게 유지되는지 실기로 본다.

## 가만히 있는 Screen의 통신량을 줄였다 (2026-11-08)

3호(Screen 2525)를 실측하니 아무 연결이 없는데도 Cloudflare(screen-community worker)로 **238초에 214건(초당 0.90건)**을 보냈고,
요청마다 새 TLS/QUIC 연결이었다. 그중 170건이 수신 상태+수신 디렉터리 쌍(새로 고침 85번, 2.8초에 한 번)이었다. 원인은 둘이었다.
- 위임 복구 틱(15초)이 한 번에 자격 확인 문맥을 세 번 읽었고, 읽을 때마다 강제 새로 고침(2건)을 했다 → 틱마다 7건. Viewer 두 개의
  30초 폴링(`.accessCommit`, `.ownerDelegationStatus`)도 각각 강제 새로 고침을 일으켰고, 동시에 와도 합치지 않았다.
- `CommunityAccessHTTP`·`ScreenCommunityHTTP`가 요청마다 `URLSession`을 만들고 `invalidateAndCancel`로 버렸다.

결정과 구현:
- **새로 고침 관문**(`CommunityAccessRefreshGate`, Core). 읽기 전용 폴링(30초 루프, 위임 틱, Viewer의 상태 조회와 같은 정책 재커밋,
  `receiverAuthorization`의 20초 미만 갱신)은 60초 안의 새로 고침을 다시 쓴다. 단, 저장된 수신 권한이 20초 이상 남아 있을 때만이다.
  동시에 온 호출은 진행 중인 새로 고침 하나에 합류한다. 실패하면 아무것도 남기지 않아서 다음 호출이 다시 묻는다.
- **강제 새로 고침은 그대로다**: 켜기, 연결 중 20초 갱신, 새 리비전·정책의 `accessCommit`, 위임 켜기(`commit`), 그리고 **위임이 입력
  보류를 실제로 해제하기 직전**이다. 해제 직전에는 발급자에게 새로 묻고, 정책 digest가 그대로인지와 수신 보류가 아닌지를 본 뒤 그
  권한으로 증명을 검증한다. 정책이 바뀌었으면 예약하기 전에 `OWNER_CONTEXT_CHANGED`로 멈춘다. 강제 호출은 자기가 요청한 뒤에 시작된
  새로 고침만 기다린다(그 전에 시작된 것은 끝나기를 기다렸다가 다시 묻는다). 판정은 시계가 아니라 시작 순번으로 한다 — 2026-11-08 검토에서
  시각 비교(`startedAt >= asked`)는 같은 시각을 읽거나 도중에 시계가 뒤로 가면 먼저 시작된 새로 고침에 합류하는 것을 확인하고 고쳤다.
- 위임 틱은 폴링에서 확인한 문맥을 그대로 쓴다. 폴링 뒤의 재확인은 저장된 권한을 같은 조건(유효·데스크톱 신뢰·수신 범위·digest 동일)으로
  다시 읽을 뿐 발급자에게 다시 묻지 않는다.
- 두 HTTP 클라이언트는 출처마다 세션 하나(`CommunityHTTPSession`)를 같이 쓴다. 설정은 그대로다: ephemeral, 쿠키·캐시·자격 저장 없음,
  리디렉션은 delegate가 거절, 12/15초 시한, 상태·형식·크기 검사, 응답 서명 검증. 거절한 응답의 전송은 취소하고, 호출 작업을 취소하면
  그 요청도 끝난다.

대가: 읽기 전용 폴링이 철회를 알아차리는 시간이 약 19초에서 최대 60~75초로 늘었다. 입력을 넘기거나 켜는 동작은 여전히 먼저 새로 묻는다.
데스크톱 상대의 새 연결 입장(`admitted`)도 저장된 디렉터리를 보므로(휴대폰은 세션을 새로 묻는다) 철회된 상대가 입장할 수 있는 창이 함께 길어졌다(위임 틱이 돌면 약 75초, 틱이
멈추면 30초 루프만 남아 약 90초) — 입장 뒤 첫 20초 강제 갱신이 그 세션을 끝낸다.
- **메뉴·창을 열면 목록이 따라잡는다(2026-11-09).** 같은 이유로 메뉴 막대의 「다른 Mac 열기」 목록도 75~90초 묵을 수 있었고, 30초 루프만 돌면 90초 권한이
  끝나는 순간 잠깐 빌 수 있었다(「목록 확인이 만료됐습니다」 — 코드로 센 경우이고 실기에서 본 것은 아니다). 이제 메뉴를 열 때(`NSMenu.didBeginTrackingNotification`)와 Screen 창이 앞으로 올 때
  `ScreenService.refreshCommunityDesktopsIfStale()`이 **같은 stale-OK 관문**(`refreshAccessIfStale` — 1분이 지났거나 20초 미만 남았을 때만 발급자에게 묻는다)을 부른다.
  강제 새로 고침은 쓰지 않으므로 다음 폴링의 새로 고침을 앞당길 뿐 더하지 않는다 — 위 유휴 통신량은 그대로다. 받지 않는 Mac(목록을 Viewer가 준다)은 건드리지 않는다.
  나이 표시는 넣지 않았다(줄 하나 더 — 처음 쓰는 사람에게는 소음). 검증: `ControllerSectionTests`의
  `testOpeningTheMenuOrTheWindowLetsTheOtherMacListCatchUpWithoutAForcedRefresh`(소스 배선 — 옛 코드에서 실패 확인). 실기로 재지 않았다.

코드로 센 유휴 정상 상태(Viewer 두 개, 연결 없음): 위임 폴링 분당 약 8건(틱 4 + Viewer 4), 수신 상태+디렉터리 60~75초에 2건,
v1 디렉터리 30초에 1건, 안전 폴링 30초에 1건, 중계 티켓 약 33초에 1건 → **분당 약 13~16건(초당 약 0.2~0.27건)**, 대부분 기존 연결 재사용.
연결 중에는 20초 갱신 2건이 더해진다. **이 수치는 코드에서 센 기대값이고 실기에서 다시 재지 않았다.**

검증(소스): `test:screen-control` — Core 검사 `community HTTP …` 4개(출처당 세션 하나와 설정, 요청 3건에 연결 1개, 리디렉션 대상은 요청조차
안 됨, 취소가 12초 시한보다 먼저 끝냄)와 `refresh gate: …` 5개(동시 2건 → 1회, 59초·31초 남음 → 0회, 60초 또는 20초 미만 → 1회, 강제
순서, 실패, 시계가 같거나 뒤로 가도 강제 호출이 먼저 시작된 것에 합류하지 않음), `CommunityOwnerRecoveryHostTests`의 유휴 틱(폴링 1건, 최근 문맥 1번 — 고치기 전 3번)과 해제 직전 발급자 확인. 옛 코드로
되돌린 변이에서 새 검사가 실패하는 것을 확인했다.

## 여러 Mac을 한 번에 — Viewer 창 최대 4개와 본 앱 「화면 보기」 (2026-11-08 소스)

사람의 요청: 「모바일로 큐알을 찍은 단말끼리는 특정데스크탑에서 다른데스크탑을 버튼을 누르면 창이 열리게 … 3호서는 1호 2호 등등을 복수로
여러게 띄울수있는방식」. 계약은 [Revision 7](../design/community-desktop-trust-2026-11-03.md)이고, Revision 5의 「다른 Mac을 고르면 바꾼다」만 대체한다.
권한·서명 도메인·프로토콜 버전·휴대폰 DTO·릴레이 필드는 그대로다.
- **Viewer**: 세션은 Mac별로 최대 4개(`ViewerSessionBook`, `ViewerSelectionSwitch.maximum`), 창 하나에 Mac 하나(탭으로 합치지 않음, 제목·도구 막대
  「입력 대상: <이름>」). 이미 열린 Mac은 앞으로만 온다. 연결은 한 번에 하나이고, 그동안 고른 기기 신뢰 Mac은 FIFO로 기다렸다가 `connectTrusted`를
  다시 지난다(그때 기기 신뢰를 다시 본다). Touch ID 행은 줄 세우지 않는다 — 나중에 저절로 Touch ID 창이 뜨면 안 된다. 다섯 번째는
  「한 번에 4대까지 열 수 있습니다. 창 하나를 닫은 뒤 다시 누르세요.」 잠금·잠자기·사용자 전환·종료는 열린 세션 전부와 대기열을 끝낸다.
- **입력**: 각 창의 forwarder는 자기 창이 키 창일 때만 보낸다(`ViewerInputRoute.forwards`). 다른 창을 앞으로 가져오기만 한 클릭은 누름·뗌 모두
  보내지 않는다. 기기 신뢰 경로는 매 이벤트 HumanProof가 없으므로 이 Mac의 Screen이 주입한 입력·Viewer 자신의 이벤트·CGEvent가 없는 이벤트(sourcePid −1)를
  버린다(`ViewerInputRoute.trustedAccepts`) — 다른 기기가 이 Mac을 조작하는 입력이 다음 Mac으로 이어지지 않는다. ⚠️ 하드웨어 입력만 받는 규칙은
  아니다: 기기 신뢰 계약대로 이 Mac의 다른 프로그램(컴퓨터 유즈·원격 데스크톱 등)이 만든 입력은 키 창의 Mac으로 간다. 하드웨어만 받는 것은 Touch ID(레거시)
  세션의 이벤트별 HumanProof다.
- **Screen 목록**: 브로커의 Viewer 인계가 한 칸에서 FIFO 4칸이 됐다(`ViewerTargetQueue`, Mac당 하나·30초·한 번에 하나씩 꺼냄). 소비 응답은 여전히
  값 하나라 옛 Viewer도 읽는다.
- **본 앱 「화면 보기」**: 「아젠투지 대화」의 기기 방 머리와 워크룸 기기 전환에 있다(`src/OpenMacScreenButton.tsx`). Windows PC는 비활성 버튼과
  「Windows 화면 보기는 준비 중」. Rust `open_viewer_for_mac`은 본창·「아젠투지 대화」에서만, 소문자 UUID 기기 id 하나만 받아 힌트로 두고(Mac당 하나·
  최대 4·30초·한 번 꺼냄) 설치본 Viewer를 「다른 Mac 화면 보기」와 같은 3-상태로 연다. Viewer가 열리지 않으면 힌트를 거둔다. 전달은 본 앱이
  여는 `~/Library/Application Support/AgentsToZ Enrollment/viewer-target.sock`이고, **양쪽이 커널 audit token으로 상대의 Developer ID 서명을 확인한다**
  (본 앱은 자신이 서명된 본 앱일 때만 소켓을 연다). Viewer는 그 id를 자기 발급자 서명 목록의 `agentDeviceId`로만 찾고, 현재 기기 신뢰가 있을 때
  목록 클릭과 같은 `connectTrusted`로만 연다. 모르는 id는 열지 않고 그렇게 말한다.
- **Viewer가 둘일 때**: 본 앱은 늘 설치본(`/Applications` 또는 `~/Applications`)을 연다. 앱 안 `Contents/Helpers` 사본의 처리와 현재 문구는
  아래 「Viewer는 설치본 하나」 절(2026-11-09)이 정본이다.
- ⚠️ 서명되지 않은 개발 빌드(`tauri:dev`)에서는 「화면 보기」가 소켓을 열지 않고 그렇게 말한다. 이 변경 이전 Viewer는 본 앱 힌트를 읽지 않는다 —
  Viewer는 열리지만 Mac은 고르지 않고, 힌트는 30초 뒤 사라진다. 본 앱과 Viewer를 함께 갱신해야 한다.
- 받는 Mac은 여전히 한 번에 컨트롤러 하나만 보인다(휴대폰이 Mac 컨트롤러를 넘겨받고 두 번째 Mac은 busy). 한 Mac에서 다른 여러 Mac을 여는 것이다.

검증(소스만, 실기 아님): `bun run test:screen-control`(코어 검사 168/168, 선택된 XCTest 397개 0 실패), `ViewerSelectionSwitchChecks`(두 번째 Mac은
첫 세션 옆에 열림·같은 Mac은 앞으로·잠금은 전부 끝냄·다섯 번째 거절·키 창에만 입력·주입 입력 버림·본 앱 답의 엄격한 형식·서명 목록에서만 찾기),
`DesktopTrustHostTests`의 `ViewerTargetQueue` 검사, `cargo test --lib screen_helper` 60 통과·1 무시(힌트 큐·창 허용 목록·서명 안 된 상대 거절·서명 안 된 앱은 소켓을 열지
않음·Helpers 사본 문구), `tests/open-mac-screen.test.ts`. 남은 사람 단계: 서명 빌드를 3호에 설치하고 1호·2호(Windows는 비활성 확인)의 「화면 보기」를
눌러 창 두 개가 동시에 열리는지, 각 창의 입력이 그 Mac으로만 가는지, 잠금 시 둘 다 끝나는지 본다.

리뷰 보완(2026-11-08, 소스만): Viewer는 한 번 당길 때(`pullSelections`) Screen의 선택과 본 앱의 선택을 차례로 최대 4개씩 읽는다. 울타리가 진행 중인 읽기
하나만 무효로 해서, 두 읽기 **사이**에 잠기면 다음 읽기가 새 울타리로 시작해 본 앱의 선택을 꺼내 잠긴 Mac에서 연결할 수 있었다. 이제 한 번 당기기는 시작할 때
`mark` 하나를 잡아 모든 읽기에 넘기므로, 잠금·잠자기·종료 뒤의 읽기는 아무것도 꺼내지 않고 멈춘다(꺼내지 않았으니 본 앱의 선택도 30초 동안 그대로 남는다).
잠금·종료 전에 요청된 다시 당기기(`pullAgain`)도 버린다. 검사: `ViewerSelectionSwitchChecks`의
`testALockBetweenTwoReadsOfOnePullStopsEveryLaterRead`·`testEveryReadOfAPullIsFencedFromThePullsStart`(배선 검사는 고치기 전 6건 실패를 확인).

## Viewer는 설치본 하나 · 열지 않은 Mac은 이름으로 말한다 (2026-11-09 소스)

3호에서 Viewer 두 개(설치본 2504와 `AgentsToZ_byCS.app/Contents/Helpers` 사본 2525)가 함께 돌았다. 본 앱이 여는 경로는 모두 설치본인데, 번들 id로
여는 쪽(AgentsToZ Control의 「AgentsToZ Viewer 열기」 — LaunchServices는 가장 새로 등록된 사본을 고르고, 설치본 갱신이 미뤄진 동안은 그게 Helpers
사본이다)·Finder·Dock·로그인 복원이 Helpers 사본을 띄웠다.
- **규칙**: 서명된 설치본(`/Applications` → `~/Applications` 순, 링크 아님, `ScreenViewerLauncher`와 같은 서명 요구)이 있으면 그것이 유일한 Viewer다.
  Helpers 사본은 계정·목록·키·세션을 만들기 전에 이를 확인하고(`ViewerInstallPlace`), 창 하나(「앱 안의 Viewer 사본이 열렸습니다 · 설치된 Viewer를
  씁니다」, 버튼 「설치된 Viewer 열기」)만 띄운다. 버튼은 본 앱의 다시 열기 요청을 남기고 끝나며, 본 앱의 5초 감시가 설치 대기와 상관없이 그 요청을
  받아 설치본을 연다(`screen_helper.rs` `take_handoff_request` — 다른 사본이 아직 돌면 요청을 남겨 두고, 오래되거나 이상한 요청은 지운다). 본 앱이
  꺼져 있으면 버튼은 「이 사본 닫기」다. 설치본이 아직 없으면 Helpers 사본이 예전처럼 돈다. Helpers 사본은 스스로 다른 앱을 열지 않는다.
  ⚠️ 설치본의 「업데이트하고 다시 열기」도 **같은 요청 파일**을 남긴다(2026-11-09 검토 수정). 요청에 적힌 pid가 아직 설치본으로 돌고 있으면(닫히는 중)
  인계 감시는 요청을 건드리지 않는다 — 가져가면 닫히는 옛 Viewer를 앞으로 불러 업데이트가 계속 미뤄지고, 사람이 요청한 다시 열기가 사라졌다.
  검사: `the_installed_viewers_update_request_waits_while_the_copy_that_wrote_it_closes`(고치기 전 실패 확인).
- **문구**: 작업 모드 패널과 거절 문구가 어느 사본인지 말한다 — `embeddedInstanceRunning`(상태 DTO, 원격 DTO 아님)이 참이면 「앱 안의 AgentsToZ Viewer
  사본이 따로 실행 중이에요 · 연결을 마친 뒤 Viewer를 모두 ⌘Q로 끝내고 여기서 다시 여세요.」, 아니면 「설치본이 아닌 … 사본」(7개 언어). Screen은
  `workModeScreenHelper.ts`가 이 레인 밖이라 앱 안 사본을 포함하는 일반 문구로만 바꿨다.
- **열지 않은 Mac**: 기다리던 기기 신뢰 선택이 커뮤니티 목록 갱신에서 빠지면(등록 확인 만료·해제) 말없이 사라졌다. 이제 대기열이 보인 이름을 기억해
  「‘1호’ 화면은 커뮤니티 등록이 해제되었거나 확인이 만료되어 열지 않았습니다 · 「커뮤니티 목록 새로 고침」 뒤 목록에 있으면 다시 고르세요.」라고
  말한다(연결 중이던 것도 함께, 끝난 세션들의 문구 뒤에). 저절로 다시 연결하지 않는다.
- **`agentDeviceId` 없는 Mac**: 본 앱 「화면 보기」는 커뮤니티 기기 id로만 Mac을 가리키고, 에이전트 기능(에이전트 통신·Teams·에포트·브라우저) 없이
  등록한 Mac에는 그 id가 없어 절대 맞지 않는다. 예전에는 「목록을 갱신한 뒤…」라고만 했다(갱신해도 그대로). 이제 그런 행이 있으면 이름을 대고, 지금은
  목록에서 직접 연결하고, 그 Mac에서 AgentsToZ를 켠 채 Viewer의 「커뮤니티 기기 등록·승인…」 → 「전체 선택」 → 「선택한 기능 한 번에 등록 요청」을 하라고
  말한다. id 하나로는 어느 행인지 알 수 없어 후보를 이름으로만 말한다.

검증(소스만, 실기 아님): `bun run test:screen-control`(코어 177/177, XCTest 415개 0 실패 — `ViewerInstallPlaceChecks` 6, `ViewerSelectionSwitchChecks` 17),
`cargo test --lib screen_helper` 62 통과·1 무시, `tests/work-mode-screen-helper.test.ts`·`tests/community-device-registration.test.ts`. 배선 검사는
고치기 전 소스로 실패를 확인했다. 남은 일(이 레인 밖): Screen 쪽 앱 안 사본 문구(Control의 「AgentsToZ Viewer 열기」는 2026-11-09에 설치본 경로로 바꿨다 — computer-use.md).
남은 사람 단계: 서명 빌드를 3호에 설치해 Viewer를 모두 끝낸 뒤 Control로 열어 인계 창 → 설치본으로 넘어가는지 본다.

## 공유 문구는 읽는 화면에 있는 버튼만 말한다 · 미룬 Viewer·OS 확인 전 (2026-11-09 소스)

- **공유 문구**(`CommunityScreenConnectError.message`, 휴대폰과 Mac Viewer가 함께 읽는다): `not-listening`이 어느 화면에도 없는 「커뮤니티 기기
  원격 허용」을 가리켰다 → 「메뉴 막대 화면 아이콘 → 「Mac 연결 열기…」 → 「원격 허용 켜기」」. `verification`의 「양쪽에서 「커뮤니티 목록 새로
  고침」」은 휴대폰에 없는 버튼이었다 → 공유 문구는 버튼을 말하지 않고, Viewer만 `message(name:listRefresh:)`로 자기 버튼을 넣는다.
  `CommunityScreenDiagnosticsChecks`가 문구의 「…」마다 `ScreenApp.swift`·휴대폰 소스·`TargetList.swift`에 그 버튼이 그려지는지 본다.
- **기기 신뢰 없는 선택**: 「현재 기기 신뢰 권한을 확인한 뒤 다시 연결하세요.」 → 「‘2호’ 화면은 지금 이 Mac과 기기 신뢰가 없어 바로 열지 않았습니다 ·
  목록의 ‘2호’ 줄에서 「연결」을 이 Mac에서 직접 누르세요.」(그 행은 다시 그려 「연결」을 보인다; 저절로 열지 않는다). 목록에 없으면 목록 새로 고침을 말한다.
- **미룬 Viewer**: 갱신이 미뤄진(`Deferred`) 옛 Viewer를 「화면 보기」가 앞으로 부르면 `open_viewer_for_mac`이 `olderViewer`를 돌려주고 버튼이
  「…Viewer를 ⌘Q로 끝내고 「화면 보기」를 다시 누르면 새 버전으로 엽니다.」라고 한다. 힌트는 남기고, 아무것도 종료하지 않는다.
- **OS 확인 전** 기기: 버튼 없이 한 줄(「‘1호’ 기기가 아직 OS를 알려 주지 않아 「화면 보기」가 없습니다 · …」). 「이 기기」라고 쓰지 않는다 — 워크룸 「기기」 줄에서
  「이 기기」는 이 Mac 탭의 이름이다(같은 날 검토에서 고침). Linux는 여전히 아무것도 없다.
- **등록 유지(2026-11-14, D11)**: Mac Screen의 QR 기기와 Viewer 등록은 해지할 때까지 유지한다. 마지막 근거리 연결 시각은 알림 순서에만 쓴다.
  커뮤니티 세션은 QR 등록의 `lastConnectedAt`을 갱신하지 않는다. 휴대폰의 커뮤니티 키와 QR 기기 키가 별도이기 때문이다.
  QR 감시자는 계속 유효한 알림·원격 중지 라운드로 확인한다.
- 검증(소스만, 실기 아님): `bun run test:screen-control`, `cargo test --lib screen_helper`, `tests/open-mac-screen.test.ts`.

## 휴대폰 「Mac 화면」: Mac 하나에 한 줄, 근거리 먼저, 거절 화면의 「알림 받기」 (2026-11-08 소스)

같은 날 위 결정의 휴대폰 쪽 후속이다. 소스·시뮬레이터 빌드로만 확인했고 **실기기(iPhone 17 Pro)로는 아직 보지 않았다.**
- **한 줄**: QR로 등록한 Mac이 커뮤니티 Mac이기도 하면(같은 지문 — QR Mac id와 커뮤니티 대상 id는 같은 값) 커뮤니티 줄 하나만 그린다.
  부제에 「안전 알림 꺼짐」, ⋯·길게 누르기에 그 QR 등록의 `ScreenRemoteStopMenu`(「알림 받기」·연결 끊기·화면 제어 끄기)를 그대로 단다.
  승인·중지 바로가기(`ScreenApprovalShortcuts`)에도 들어간다. 합쳐진 줄은 늘 「자동」이고 「사설망 연결 설정…」은 QR 전용 줄에만 있다.
  커뮤니티 사용 전에 남아 있는 직접 등록은 「QR 직접 연결」로 표시한다. 사용 시작 뒤 같은 지문의 줄에는 「커뮤니티 Mac · QR 등록」을 표시한다.
  이름은 휴대폰에서 지정한 이름이 우선이고, 같은 지문의 QR 등록이 있으면 양쪽 상태에서 그 등록 이름을 기본으로 쓴다.
  휴대폰 이름 변경 뒤 같은 Mac을 다시 QR 등록한 경우에도 Mac 화면에는 최신 등록 한 줄만 그린다.
  기존 등록은 알림·승인 경로에 남고, 목록에서 지우기를 확인한 경우에만 그 순간 선택한 Mac의 로컬 등록을 지운다.
- **연결 순서**(`ScreenRowRoute`, AgentsToZCore): 합쳐진 줄은 QR(근거리·저장한 중계) 먼저. Cloudflare로 넘어가는 것은 **경로 열기
  (`openPath` — 서명하지 않는다)가 실패했을 때뿐**이다. 키 교환(`authenticate`)은 그 catch 밖이라 인증 실패·취소는 넘어가지 않는다. QR의 1회
  Face ID 서명자는 QR 블록 안에서만 살고 쓰이지 않은 채 버려진다 — 커뮤니티 경로는 자기 사용 세션 서명자를 쓴다. 사용 세션이 닫혀 있어 Face ID를
  한 번 더 묻는 경우는 묻기 **전에** 「근거리로 Mac에 닿지 않아 Cloudflare로 엽니다. Face ID를 한 번 더 확인합니다.」를 띄운다.
  ⚠️ 밖에서는 근거리 시도 시간만큼 늦게 열린다. 두 번째 Face ID는 사용 세션이 만료됐을 때만이다.
- **「Cloudflare로 열기」(2026-11-08 리뷰 수정)**: 키 교환 실패는 스스로 Cloudflare로 넘어가지 않으므로, Mac이 더는 받지 않는 QR 등록
  (Mac에서 해지·삭제, 구형 Mac에서는 90일 미사용도 포함)을 가진 합쳐진 줄은
  같은 Wi‑Fi에서 근거리 경로는 열리고 키 교환만 실패해 **어떤 경로로도 열 수 없었다**(QR 줄은 숨겨져 지울 수도 없다). 합쳐진 줄의 ⋯·길게
  누르기에 `ScreenRowRoute.communityOnlyAction`(「Cloudflare로 열기」)을 두어 QR 경로를 건너뛰고 커뮤니티 경로만 연다(`nearbyFirst: false` —
  `qrMac`은 거절 화면의 알림 버튼용으로 그대로 넘긴다). 합쳐진 줄의 QR 키 교환이 실패하면(취소 제외) 그 문구 끝에 「이 화면을 닫고 그 Mac 줄의 ⋯에서
  「Cloudflare로 열기」를 누르세요」를 붙인다(`ScreenRowRoute.afterQRKeyExchange`). 자동 재시도는 여전히 없다. 검증(소스): core 검사
  「Mac row route」 5개, `tests/ios-screen-route.test.ts` 「a merged row can open the community route alone…」(수정 전 실패 확인),
  시뮬레이터 빌드. 실기기 미확인.
- **거절 화면**(`ScreenCommunityRefusal`): 커뮤니티 연결이 `answer.peer-closed`(`.refused`)로 끝나면 이유 한 문장 + 그 화면에서 할 일 하나.
  이 휴대폰이 그 Mac을 QR로 등록했고 알림이 꺼져 있으면 「이 Mac의 알림 받기 · Face ID」(`ScreenPushCenter.subscribe`)를 그 자리에 둔다.
  연결을 다시 시도하지 않는다 — 닫고 다시 연다. 문장은 화면에 없는 컨트롤을 가리키지 않는다(목록의 버튼은 「이 화면을 닫은 뒤」로만 말한다).
- **근거리 실패 문구**: QR 전용 줄이 근거리에서 실패하면 「사설망 · Cloudflare」(One Agent 필요)가 아니라 커뮤니티 경로를 가리킨다 —
  이 휴대폰의 처지에 맞는 목록 컨트롤 하나(`ScreenRowRoute.nearbyFailure`: 미가입 → 「기능 한 번에 등록·공통 사용 인증…」, 사용 전 →
  「한 번 인증하고 사용 시작」, 목록에 없는 Mac → 그 Mac도 커뮤니티에 등록). 공용 `ScreenConnectionPhase.nearby` 문구도 같은 방향이다.
- **시트 순서**: Mac 줄 → 다음 할 일(「한 번 인증하고 사용 시작」 또는 「Mac 화면 등록 · QR 스캔」) → 커뮤니티 계정 → 「커뮤니티 기능」 → 승인 바로가기 →
  접힌 「고급」(경로 선택기, 「등록 기기 관리…」, 긴 설명). 사용 시작 이름은 `MobileScreenCommunity.startUseAction` 하나다.
- **TestFlight 알림 관문**: `bun mobile/ios/scripts/verify-archive.ts --testflight <서명된.xcarchive>`가 `aps-environment`·App Group·
  https `AgentsToZScreenPushURL`이 없는 archive를 종료 코드 1로 거절한다. 알림 없는 빌드는 어떤 Mac도 지켜볼 수 없다.
- 검증(소스): `tests/ios-screen-route.test.ts`, `tests/ios-testflight-archive-gate.test.ts`, core 검사 「community refusal screen」·
  「Mac row route」, `bun run test:screen-control`, iOS 시뮬레이터 빌드(`CODE_SIGNING_ALLOWED=NO`).
- 사람 단계: 실기기에서 같은 Wi‑Fi(근거리로 열림)·5G(Cloudflare로 넘어감, 안내 한 줄)·알림 꺼진 Mac의 거절 화면 버튼을 본다.

### 휴대폰 「Mac 화면」 후속: 관리 시트·거절 문구·「확인 중」·archive 관문 (2026-11-09 소스)

위 절의 리뷰가 남긴 낮은 등급 항목이다. 소스 검사와 시뮬레이터 빌드로만 확인했고 **실기기로는 보지 않았다.**
- **「등록 기기 관리」**: 줄이 `if center.registered`일 때만 그려져 「이 기기 커뮤니티 등록 해제」가 시트를 바로 닫았다. 이제 시트가 열린 동안 줄을
  남기고(`registered || managing`), 나간 뒤에는 무슨 일이 있었는지(`message`)와 다음 할 일 한 문장(닫고 「기능 한 번에 등록·공통 사용 인증…」에서
  새 승인 요청)만 보인다. 버튼은 도구 막대의 「닫기」 하나다.
- **거절 화면**: Mac은 새 감시자를 다음 알림 라운드(`RemoteStopPoller.interval`, 30초)에야 본다. 「알림 받기」 뒤 문장과 이미 지켜보는 휴대폰의 문장이
  「30초쯤 기다렸다가 다시 열라」고 말한다(숫자는 앱이 그 상수에서 읽는다). 알림 중계가 없는 빌드(`.pushUnavailable`)는 「Cloudflare 연결을 열 수
  없다」가 아니라 이 휴대폰이 못 하는 것과 두 길(관리 휴대폰의 공통 알림 · 중계가 든 앱으로 업데이트)을 말한다 — 관리 휴대폰의 「공통 알림 허용·상태
  반영」 구독은 `AgentsToZScreenPushURL` 없이도 감시자다. 리뷰(2026-11-09): 처음 문장은 「관리 기기에서 공통 안전 알림」이었다. 감시자는 관리 **모바일**만
  될 수 있어(`screenSafety.ts`) 관리 Mac에는 그런 스위치가 없고, 화면의 이름도 「공통 알림」이라 바꿨다.
- **근거리 실패의 「확인 중」**: 첫 새로 고침 전에는 등록된 휴대폰도 `authorization`이 nil이라 「등록하세요」를 들었다. `MobileUnifiedEnrollment.standingRead`
  (새로 고침이 답했거나 여기서 사용을 끝냄)를 두고 `ScreenRowRoute.standing`이 계획이 있고 아직 안 읽은 휴대폰을 `.checking`으로 본다. 계획이 없는
  휴대폰은 그대로 바로 「등록」이다. 같은 부류로 목록의 `noMacYet` 문장도 첫 새로 고침 전 잠깐 보일 수 있다 — 고치지 않았다.
- **합쳐진 줄의 QR Face ID는 그대로 둔다(판단).** 사용 세션이 열려 있고 Mac과 다른 Wi‑Fi면 QR Face ID를 건너뛰자는 안이 있었지만, 휴대폰 앱에는 「같은
  Wi‑Fi가 아님」을 알려 주는 기존 신호가 없다(경로 감시·Bonjour 탐색 없음 — 근거리 시도 자체가 유일한 신호다). 경로를 먼저 열고 Face ID를 나중에
  묻는 순서도 안 된다: Mac의 인증 전 마감이 5초라(`PreAuthGate`, SR-14) 사람이 Face ID를 하는 동안 끊긴다. 지금처럼 Face ID → 경로 → 키 교환이고,
  밖에서 빨리 열려면 ⋯의 「Cloudflare로 열기」다.
- **TestFlight archive 관문을 archive 안으로**: 서명 archive를 만드는 저장소 스크립트가 없어서 `verify-archive.ts --testflight`는 손 단계였다. 앱 target의 첫
  build phase 「TestFlight push gate」(`mobile/ios/scripts/testflight-push-gate.sh`)가 서명하는 Release iPhone archive(install·archive 동작)에서
  `com.intenet.agentstoz.mobile`·`.testflight` 번들에 `aps-environment`와 https `AGENTSTOZ_SCREEN_PUSH_URL`을 요구하고, 없으면 archive가 실패한다.
  시뮬레이터·Debug·`build`·무서명 리허설(`CODE_SIGNING_ALLOWED=NO`)·다른 번들은 그대로. 실제 서명 archive로는 돌려 보지 않았다.
  - 리뷰(2026-11-09): 관문은 build setting이 아니라 **archive에 실릴 Info.plist(`INFOPLIST_FILE`)의 `AgentsToZScreenPushURL`** 을 본다.
    커뮤니티 설정을 봉인한 `AGENTSTOZ_APP_INFO_PLIST` 사본(`prepareIOSCommunityInfoPlist`)은 값을 글자 그대로 담아서, setting만 보면 빈 봉인 값이
    통과하고 봉인한 URL은 setting이 없다고 실패했다. 자리표시자 `$(AGENTSTOZ_SCREEN_PUSH_URL)`일 때만 setting을 읽는다.
- 검증(소스): `tests/ios-screen-route.test.ts`(시트·문구·「확인 중」, 수정 전 실패 확인), `tests/ios-testflight-archive-gate.test.ts`(셸 관문을 환경별로
  실행·build phase 연결, 수정 전 실패 확인), core 검사 「community refusal screen」 5개·「Mac row route」 6개, `ConnectionPhaseChecks`의 근거리 문구,
  iOS 시뮬레이터 빌드. 사람 단계: 실기기에서 등록 해제 뒤 시트가 남는지, 거절 화면 「알림 받기」 30초 뒤 다시 열림, 첫 실행 직후 근거리 실패 문구.

### 휴대폰 「Mac 화면」 문구 정리와 거절 뒤 「다시 열기」 (2026-11-09 소스)

소스 검사·core 검사·iOS 시뮬레이터 SDK 타입 검사로만 확인했고 **실기기로는 보지 않았다.**
- **Mac QR 버튼 이름**: 휴대폰이 어느 Mac에도 없는 「기기 등록…」을 불렀다. 이제 한 문구 `ScreenMacsSection.macQRPlace`
  (「메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」」, 원격 허용이 켜져 있어야 눌림 — 2026-12-21 전에는 「고급」 › 「iPhone·iPad
  직접 등록 · QR…」 세 단계였고, 그 항목은 호환용으로 「고급」에 남는다)로 부르고, 등록 해지는 「Mac 연결」 창 › 「고급」에서
  한다고 쓴다. 등록 시트 끝 문장은 사설망 대신 커뮤니티(Cloudflare) 길과 등록 뒤의 「이 Mac의 알림 받기 · Face ID」를 말한다.
- **⋯ 메뉴**: 알림이 꺼져 있으면 「알림 받기」가 원격 차단 세 항목 **위**에 있다(`ScreenRemoteStopMenu.Part`). 같은 버튼을 두 번 그리지 않고, 차단은
  여전히 확인 창 → Face ID다.
- **승인 대기·첫 새로 고침**: 관리 기기 승인을 기다리는 휴대폰은 근거리 실패에서 「등록하세요」 대신 승인 대기라고 듣는다(`.waitingForApproval`).
  빈 목록의 「아직 … Mac이 없습니다」는 `ScreenRowRoute.saysNoMacYet`(계획이 없거나 새로 고침이 답한 뒤)일 때만 보인다 — 위 절의 「고치지 않았다」를 고쳤다.
- **거절 뒤 바로 다시 열기 금지**: 「알림 받기」 문장이 「누른 뒤 닫고 다시 여세요」였다. 앱은 이번 실행 동안 Mac마다 알림을 켠 시각
  (`ScreenPushCenter.turnedOnAt`)을 기억하고, 그 뒤 세 라운드(90초) 안의 거절은 「방금 켠 알림은 …에 30초쯤 뒤 반영됩니다」와 라운드 + 5초 뒤에
  눌리는 「다시 열기」를 보인다. 누르면 뷰어가 새 정체성(`ScreenViewerReopening`, `.id`)으로 다시 만들어져 새 Face ID부터 시작한다. 저절로 다시
  열지 않는다. 앱을 다시 켜면 그 시각을 잊어 예전 `.watching` 문장(「방금 켰다면 30초쯤…」)으로 돌아간다.
- **iPhone 워크룸 검사**: 포털이 테마를 접힌 「설정」(`[data-testid=remote-settings]`) 안에 두어 `WorkroomProbe.swift`가 그 묶음을 먼저 연다.
- 검증(소스): `tests/ios-screen-route.test.ts`·`tests/ios-workroom-probe-settings.test.ts`·`tests/phone-connect-link.test.ts`(각 수정 전 실패 확인),
  core 검사 「community refusal screen」 6개·「Mac row route」 8개. 사람 단계: 실기기에서 ⋯ 메뉴 순서(iOS 자동 정렬), 「다시 열기」가 30초쯤 뒤 켜지고
  새 Face ID로 열리는지, 홈 스캐너에서 Mac QR → 등록 시트(`remote-lan.md`).

## 덮개를 닫거나 외부 모니터를 분리할 때

근무 모드의 덮개 닫힘 옵션은 Mac의 절전을 막는다. 원격 영상은 macOS가 실제 캡처 화면을 제공해야 시작된다. 인증된 세션에서 화면
목록이나 캡처 원본이 잠깐 사라지면, 화면 기록 권한이 있고 잠금 해제 상태일 때만 Screen이 화면 목록부터 다시 읽는다. 대기는
150ms, 350ms, 750ms로 제한한다. 실행 중 ScreenCaptureKit이 캡처를 중단하면 Screen은 입력을 닫고 눌린 버튼과 키를 해제한 뒤
세션을 끝낸다. 다음 연결에서 현재 화면을 선택한다.


## 데스크탑 간 원격 지연 개선 (2026-11-19)

체감 지연의 가장 큰 원인은 커뮤니티(Cloudflare) 중계였다. 180KB 조각마다 중계의 `forwarded` 확인을 받은 뒤에야 다음 조각을
보냈고 프레임도 앞 프레임을 기다렸으므로, 영상과 입력이 모두 「중계 왕복 1회에 1건」(RTT 40ms면 초당 약 25건)으로 묶였다. 마우스는
초당 60~120건을 만들므로 대기열이 쌓여 움직일수록 늦어졌다.
- `CommunityRelayHubConnection`: 스트림의 **첫 프레임만** 확인을 기다린다(「상대가 듣지 않음」을 보낸 쪽 오류로 유지 — 소켓 검사가
  이를 요구한다). 이후 조각은 순서대로 소켓에 쓰고 확인은 뒤에서 받는다. 동시에 미확인 조각은 `ackWindow = 4`개까지다. 확인 거절·
  시간 초과는 전처럼 그 스트림을 끝낸다. DO 바이트 예산용 페이싱(2,000,000자/초)과 32개 상한은 그대로다.
- Viewer 송신기: 아직 나가지 않은 포인터 이동은 최신 위치 하나로 합친다. 버튼·키·제어 메시지를 넘어가지 않는다(그 뒤의 이동은 새
  자리에서 시작). 「모든 이동이 그대로 간다」던 검사는 순서·최종 위치·경계 보존 검사로 바꿨다.
- 커뮤니티 경로 연결 직후 `setVideoQuality(.balanced)`(폰의 인터넷 기본값과 같다). Viewer 세션 파일에서 보내면 「모든 송신에 사람
  증명」 소스 계약에 걸리므로 `CommunityScreenConnector`에서 보낸다.
- 인코더 힌트(최선 노력, 미지원이면 무시): `MaxFrameDelayCount 0`, 속도 우선, `DataRateLimits`(평균의 1.5배/초) — 키프레임
  폭주가 뒤 프레임을 오래 막지 않게.
- 호스트 입력마다 하던 TCC 권한 질의 두 개를 0.5초 캐시. 보안 입력·탭 상태는 계속 실시간으로 읽는다.
- 일부러 하지 않은 것: Viewer의 `screenPid()` 캐시(사람 입력/주입 입력 판별 보안 검사라 오래된 값 위험), 화면 표시를 메인 스레드
  밖으로(큰 리팩터), 호스트 응답 비대기(중계 변경 뒤 이득이 작다), 로컬 커서 오버레이(후속 후보).
- 실기 측정은 아직이다. 근거리 TCP 경로는 원래 대기가 없어 이번 변경의 효과가 작고, 효과는 커뮤니티 경로에서 기대한다.


## Mac 목록과 데스크톱 중계 우선 화질 (2026-11-20)

Mac 목록에서 이름을 누르면 기존 기기 신뢰 또는 직접 등록 경로로 연결한다. 직접 등록의 사람 입력 및 생체 인증은 유지하며,
라우트·주소·키 지문은 「이전 등록…」에 있다. 동시에 열어 둔 원격 세션은 Mac별로 유지된다.

데스크톱 커뮤니티 TCP 영상은 유효한 첫 영상 뒤 1600px·20fps·2Mbps 프로필을 요청한다. 연결 직후 요청하면 호스트의
`captureReady`가 거짓일 때 아무 응답 없이 버려져 기본 1920px·30fps·4Mbps로 계속 전송될 수 있었다. 작은 프로필은
Cloudflare 중계에서 전송할 영상량을 줄인다. 호스트가 적용한 프로필은 `video-profile` 로그에 해상도 상한·FPS·비트레이트만
기록한다. iPhone의 시작 프로필과 기존 근거리 연결은 동일하다.


첫 실기 비교에서 1280px·15fps·1Mbps 프로필은 Spotlight 닫기 중앙값을 줄이지 못했다. 같은 Jump Desktop 클릭을 두 창에
동시에 표시해 비교했을 때 Viewer 창은 235~264ms 뒤에 바뀌었다(3회, Viewer 창은 다른 Space에 열린 상태). 이 측정은
입력 전달과 독립적인 영상 경로의 지연을 보여 주며 캡처·중계·렌더링 시간을 개별적으로 재지는 않는다.

## 데스크톱 커뮤니티 화면의 UDP 직접 연결

새 Viewer와 Screen은 기존 서명된 교환의 nonce에 영상 경로 지원을 함께 증명한다. 기존 WebSocket에서 인증과 제어를 계속 처리하고,
영상도 UDP 연결을 확인하기 전에는 WebSocket으로 보낸다. libjuice가 같은 네트워크 또는 STUN을 통한 직접 UDP 경로를 찾으면
별도 키의 AES-GCM 데이터그램으로 키프레임부터 전송한다. 이 경로의 탐색 정보는 인증된 WebSocket에서만 교환한다.
송신 데이터그램은 1200바이트 이하이고 수신자는 완성되지 않은 영상 한 장만 보관한다. 손실된 델타 뒤에는 새 키프레임을 요청한다.

직접 UDP로 도착한 유효한 프레임부터 Viewer는 기존 `sharp` 프로필(1920px·30fps·4Mbps)을 요청한다. 이미 TCP 프로필을
요청했다면 호스트의 적용 확인 뒤 1초 동안 대기해 폴백용 품질 요청 한 건의 여유를 확보한다. UDP 응답이나 영상 확인이
멈추면 송신기는 TCP로 돌아가 새 키프레임을 보내고, Viewer는 그 첫 유효한 TCP 프레임 뒤 20fps 프로필을 다시 요청한다.
UDP 탐색 실패, 구버전 Screen·Viewer, iPhone과 iPad는 기존 호환 경로를 사용한다. TURN 계정과 유료 중계는 이 기능의 필수 조건이 아니다.
`video-path` 로그에서 직접 UDP 송수신 및 TCP 복귀를 확인할 수 있다. 같은 Mac의 실제 UDP 소켓 테스트에는 인터넷 STUN을
사용하지 않는다. 두 Mac의 NAT 환경과 클릭 반응 시간은 설치한 양쪽 빌드에서 별도로 확인한다.

### 입력 우선 보호가 끊겨도 연결 안에서 되살아난다 (2026-11-21 소스)
<!-- 2026-11-21 1호 실측: 부하 12에서 「B의 입력 우선 보호가 멈춰 입력을 보내지 않습니다」 -->
1호(부하 평균 12) 세션에서 Viewer가 「B의 입력 우선 보호가 멈춰 입력을 보내지 않습니다」로 바뀌고 다시 연결할 때까지
조작이 막혔다. 권한 문제가 아니었다. `LocalInputMonitor`의 수동 이벤트 탭은 콜백이 늦으면 macOS가
`tapDisabledByTimeout`으로 끈다. 원장은 그 순간 `available=false`가 되고 어떤 이벤트로도 돌아오지 않았다. Secure Event
Input이 끝난 뒤에도 같았다.
- 지금은 `snapshot()`이 탭이 꺼졌거나 원장이 `needsResync`이면, 보안 입력 밖이고 권한이 있을 때 최대 2초에 한 번 탭을
  다시 켠다. 그리고 **시스템의 현재 눌림 상태**(`CGEventSource.keyState/buttonState(.hidSystemState)`)로 원장을 다시
  만든다. 새 세션이 시작할 때 읽는 것과 같은 출처다. 놓친 이벤트로 추정하지 않는다. `lastEvent=now`로 평소의 조용한
  창을 다시 기다린다.
- 이벤트 하나만으로는 여전히 되살아나지 않는다(`resynced`만 되살린다). 탭이 꺼질 때 `local-input` 로그에
  `local input tap disabled (timeout|user input)`가, 되살아날 때 `local input protection resumed after a gap`이 남는다.
  원인을 로그로 가를 수 있다.
- 검증: `LocalInputMonitorTests.testResyncAfterAGapRestoresProtectionFromTheSystemsHeldState`. 실기에서는 부하가 높은
  1호에서 위 두 로그 줄과 Viewer 조작 복귀를 본다.

### 잠깐 끊긴 뒤 UDP로 돌아온다 — `videoResume` (2026-11-22 소스)

예전에는 피어 확인이 1.35초 끊기면 `fallBack()`이 ICE를 닫아, Wi-Fi가 한 번 흔들린 세션은 끝날 때까지 중계(WebSocket) 영상이었다.
이제 양쪽이 `videoResume`을 제안한 채널은 TCP로 내려가도 ICE와 300ms 확인 패킷을 유지하고, 확인이 **1.5초 연속**(사이 간격
900ms 미만) 들어오고 **물러남 시간**(2s → 4 → 8 → 16 → 30s, 내려갈 때마다 두 배)이 지나면 다음 키프레임부터 UDP로 돌아간다.
- **완전히 닫는 경우**: 확인이 30초 동안 없을 때(libjuice의 `CONSENT_TIMEOUT`과 같다 — 그보다 짧은 끊김은 같은 ICE 쌍이 살아 있다),
  처음 12초 안에 연결되지 않을 때, 탐색 정보 교환이 실패할 때, UDP→TCP가 8번째일 때.
- **협상**: 확장 플래그 `ScreenSessionExtensions.videoResume = 1 << 1`(커서 모양 옆, 도장 7·9 = 직접 영상이 있을 때만 읽는다).
  Viewer는 직접 영상을 켤 때 항상 제안하고, Screen은 직접 영상을 합의했고 Viewer가 제안했을 때만 답한다.
  ⚠️ **옛 Viewer와는 절대 복귀하지 않는다** — 옛 `ScreenVideoInbox`는 TCP로 돌아온 뒤의 UDP 영상을 모두 버리는데, 그 Viewer의 확인
  패킷은 마지막 해독 번호를 계속 보내므로 Screen은 전달이 되는 줄 알고 화면이 멈춘다. 그래서 새 능력 비트로만 켠다.
- **받는 쪽**(`ScreenVideoInbox(resumesUDP:)`): TCP 뒤에도 더 새로운 UDP 키프레임은 받는다. 폴백 전에 보낸 UDP 프레임과 복귀 전에 보낸
  TCP 델타는 타임스탬프가 더 오래돼 버려진다(한 프레임은 한 경로로만 가므로 경로 전환점 앞뒤로 시각이 갈린다).
- **늦은 확인 패킷**: TCP로 있는 동안 도착한 이전 프레임 확인이 `stillAwaiting`을 켜 두면 복귀 첫 프레임에서 바로 다시 내려갔다 —
  TCP 중에는 켜지 않는다.
- 로그(`video-path`): 「returned to TCP; direct UDP may resume in N s」 → 「back on direct UDP after N fallback(s)」, Viewer 쪽
  「received over direct UDP again」. 품질은 기존 규칙대로 TCP에서 `balanced`, 복귀 뒤 호스트 확인 1초 후 `sharp`.
- 검증: `ScreenDirectVideoTests.testUDPVideoReturnsAfterAShortOutage`(실제 소켓, 테스트 전용 `simulateOutage(until:)`로 Viewer가
  2.5초 듣지도 말하지도 않게 한 뒤 UDP 복귀까지), `testResumableInboxTakesUDPAgainOnlyFromANewerKeyframe`,
  `CommunityScreenHandshakeChecks.testVideoResumeNeedsBothEndsAndDirectVideo`(직접 영상 없으면 꺼짐·옛 nonce는 항상 꺼짐).
  두 Mac 실기 복귀는 설치본에서 따로 확인한다.

## Viewer → Screen 파일 보내기 (2026-11-21, SR-17은 파일에 한해 풀었다)

사람이 정했다: 파일만 보낸다. 클립보드·폴더 탐색은 아직 없다(반대 방향은 아래 「Screen → Viewer 가져오기」 절). Viewer 세션 창의 원격 화면에 파일을 끌어 놓거나
「파일 보내기…」로 고르면 대상 Mac의 `~/AgentsToZ 받은 파일/<보낸 Mac 이름>/`에 저장된다. `~/Downloads`가 아닌 이유:
앱이 처음 그 폴더에 쓸 때 macOS가 대상 Mac 앞의 사람에게 묻고(TCC), 원격 클릭으로는 답할 수 없어 무인 Mac이 아무것도 못 받는다.

- **협상은 키 교환 안에서 한다.** 세션 중 모르는 레코드 종류·제어 태그를 받으면 양쪽 다 세션을 끝내므로, 서명된 32바이트 nonce
  끝의 버전 도장으로 정한다(`ScreenSessionCapabilities`): 7 = 영상 UDP만(옛 뜻 그대로), 8 = 파일만, 9 = 둘 다. Screen은
  `acceptsFiles`이고 상대가 데스크톱이며 Viewer가 제안했을 때만 파일을 답한다. 양쪽이 합의해야 `SecureChannel.supportsFiles`가
  켜지고, 그 채널만 레코드 종류 `.file = 6`을 봉하고 연다. 휴대폰·LAN(v5) 세션은 이 길이 없다.
  ⚠️ **새 Viewer가 옛 Screen에 붙으면 도장 9를 몰라 UDP 직접 영상을 잃는다** — 그 Screen을 업데이트할 때까지는 WebSocket 영상이다.
- **와이어**(`ScreenFileTransfer.swift`): Viewer→Screen offer(id·크기·이름)/chunk(64 KiB)/finish(SHA-256)/cancel, Screen→Viewer
  accepted/received(받은 바이트)/saved(실제 이름)/refused(이유). 한 번에 4조각(256 KiB)까지 날아가 있다 — 입력·제어가 같은
  WebSocket을 쓰므로 파일이 입력을 밀어내지 않게 한 창이다. 영상은 UDP 직접 경로가 있으면 그쪽으로 가서 파일과 겹치지 않는다.
  한 파일 4 GiB, 이름 255바이트, 폴더는 거절. 해독은 제어 메시지처럼 엄격하다(남는 바이트·빈 조각·잘못된 UTF-8은 오류).
- **받는 쪽**(`ScreenFileReceiver`): 한 번에 한 파일, 숨긴 `.atz-<UUID>.part`(O_EXCL|O_NOFOLLOW)에 순서대로 쓰고 해시가 맞을 때만
  `renamex_np(RENAME_EXCL)`로 제 이름에 놓는다 — 같은 이름은 「이름 2.확장자」, 덮어쓰지 않는다. 격리 표시(`com.apple.quarantine`)를
  붙여 받은 앱·스크립트는 처음 열 때 Gatekeeper가 확인한다. 폴더가 심볼릭 링크면 거절, 남는 공간이 크기+1 GiB보다 작으면 거절.
  거절·취소·세션 끝이면 조각 파일을 지운다. 이름은 NFC로 맞추고 `/ : \`는 `-`, 제어·서식 문자는 빼고, 앞의 점과 공백을 순서 상관없이
  뗀다 — ⚠️ 2026-11-22까지는 「. ..」를 「..」로 만들어 보낸 Mac 이름 하나로 받는 폴더가 `~`가 될 수 있었다(아래 가져오기 절의 「이름과
  폴더」, 받기도 같은 코드라 함께 고쳤다).
- **권한**: 조작이 허락된 세션이고(`receiver` 있음) 이 Mac에서 원격 입력을 멈추지 않았고 화면 캡처가 준비됐을 때만 받는다.
  세션 바 「원격 입력 멈추기」·「직접 하기」·「보기만」은 파일도 멈춘다(`InputReceiver.allowsFiles` — 「보기만」은 2026-11-22에 더했다,
  그 전에는 받기가 계속됐다). Viewer는 기기 신뢰 세션에서 살아 있는 리스가 조작을 허락할 때만 보낸다.
  파일 레코드도 입력처럼 유휴 타이머를 늦춘다.
- **Viewer 소스 계약**: `viewer.sendFiles(`는 `ViewerSession.sendFiles(_:)` 한 곳에서만, 끌어 놓기의 파일 URL만
  (`readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])`, `SessionWindow.swift` 한 곳) 읽는다.
  일반 클립보드(`NSPasteboard`)는 계속 금지다(`ViewerRouteChecks.swift`).
- **「상대 Mac에서 열기」**(Viewer, 보낸 뒤에 나타남): 방금 보낸 파일 하나는 상대 Mac에서 기본 앱으로 열고(`open(id)`), 여러 개면
  이번 세션에 받은 파일을 Finder에서 선택해 보여 준다(`reveal(id)`). 답은 `shown(id, opened)` 또는 `refused`(조작 불가·`notFound`).
  이번 세션이 저장한 id만 받고, 조작 허락·입력 멈춤 조건은 받기와 같다 — 원격에서 Finder로 더블클릭하는 것과 같은 권한이다.
  앱·스크립트·설치 파일·디스크 이미지·Terminal/Shortcuts 파일·프로필·링크·모르는 형식은 열지 않고 Finder에서만 보여 준다
  (`ScreenFileOpening.opensDirectly`). 세션 바 📁 알약은 원격 화면에서 눌러도 동작한다(원격 누름을 막는 것은 「원격 입력 멈추기」뿐).
- **세션 바**: 받은 파일이 생기면 「끊기」 앞에 폴더+개수 알약이 생기고, 누르면 이 세션에서 받은 파일만 Finder에서 선택해 보여 준다
  (열거나 실행하지 않는다). 알약 4개가 들어가도록 막대를 660→720pt로 넓혔다 — 렌더 검사 16·17번이 잘림을 지킨다.
- 검증: `ScreenFileTransferTests`(코덱·이름·채널 차단), `ScreenFileReceiverTests`(실제 임시 폴더 끝에서 끝, 격리 표시, 덮어쓰지 않음,
  거절 뒤 잔여 없음, 링크 폴더), `CommunityScreenHandshakeChecks.testFileCapabilityIsMutualAndKeepsDirectVideo`(4가지 조합·도장).
  두 Mac 실기와 속도(창 256 KiB라 왕복 지연이 속도를 정한다: 50 ms면 약 5 MB/s)는 설치본에서 따로 확인한다.
  ⚠️ 2026-11-21까지 이 두 파일 검사(`ScreenFileTransferTests`·`ScreenFileReceiverTests`)는 `test:screen-control`의 XCTest 필터에
  없어서 **돌지 않았다** — 커서 작업 때 필터에 넣었다(10개 통과). 새 XCTest 클래스를 만들면 필터에 함께 넣을 것.

## Screen → Viewer 가져오기 (2026-11-22)

사람이 요청했다: 보내기의 반대 방향. Viewer 세션 창의 「상대 Mac에서 가져오기…」를 누르면 대상 Mac(Screen)이 자기 화면에 파일 열기 창을
띄우고, 사람이 원격 화면으로 그 창에서 파일을 고르면 Screen이 고른 파일만 Viewer Mac의 `~/AgentsToZ 받은 파일/<원격 Mac 이름>/`으로
보낸다(원격 Mac 이름은 `target.displayName`). 가져온 파일은 열거나 실행하지 않는다 — 끝나면 상태 줄 아래 「Finder에서 보기」가 이번
세션에 가져온 파일만 Finder에서 선택해 보여 준다. 정본은 `ScreenControlCore/ScreenFilePull.swift`.

- **협상**: 새 도장을 쓰지 않는다. `ScreenSessionExtensions` 플래그 bit2(`filePull`)를 더했고, **파일과 함께일 때만**(도장 8·9) 읽는다.
  데스크톱 Viewer가 제안하고(`enableFilePull`: TargetList의 커뮤니티 연결이 `enableFiles`와 함께 켠다, 파일이 꺼지면 함께 꺼진다.
  버튼은 `ViewerSession.pullsFiles`가 기기 신뢰 세션에서만 보인다) Screen이
  `acceptsFiles`·`acceptsFilePull`이고 파일이 합의됐을 때만 답한다 → 양쪽 `SecureChannel.supportsFilePull`. 옛 피어는 모르는 플래그를
  무시하므로 파일·영상·커서 합의는 전과 같고 가져오기만 꺼진다(새 Viewer는 버튼을 안 보인다). 휴대폰·LAN(v5) 세션에는 없다.
- **와이어**(`ScreenFileTransfer.swift`): 새 레코드 종류 없이 `.file` 레코드에 새 태그를 쓴다. Viewer→Screen `pull(id)`=7,
  `pullAccepted(id,file)`·`pullReceived(id,file,bytes)`·`pullSaved(id,file)`·`pullRefused(id,file,이유)`·`pullCancel(id)`=12,
  Screen→Viewer `pullPicked(id,count,skipped)`=0x86·`pullOffer(id,file,size,name)`·`pullChunk(id,file,offset,data)`·
  `pullFinish(id,file,sha256)`·`pullEnded(id,이유)`=0x8A. 보내기 태그(1~6, 0x81~0x85)는 그대로다. id는 Viewer가 고른 0 아닌 난수,
  file은 1…32. **합의하지 않은 채널에서 이 태그를 받으면 양쪽 다 세션을 끝낸다**(모르는 태그와 같다: Viewer는 `pulls`가 없으면
  malformed, VideoPump는 `supportsFilePull`이 없으면 malformed). 해독은 보내기처럼 엄격하다(파일 번호 0·33, 개수 33, 아무것도 안 고른
  picked, 남는 바이트, 빈 조각, 잘못된 UTF-8은 오류). 보내는 쪽(Screen)이 한 번에 4조각(256 KiB)까지만 날려 보내 입력·제어가 같은
  WebSocket에서 밀리지 않는다. Viewer의 답 레코드도 보내기처럼 Screen의 유휴 타이머를 늦춘다.
- **Viewer(받는 쪽, `ScreenFilePullReceiver`)**: 이번 세션에 자기가 낸 요청 하나만 받는다 — 한 번에 하나, 난수 id, Screen이 끝내거나
  (`pullEnded`) 사람이 「가져오기 취소」를 누르거나 세션이 끝나거나 15분 동안 진행이 없으면 끝난다(만료·취소는 Screen에 `pullCancel`).
  모르는·끝난 id의 picked/offer에는 `pullCancel`로 답하고 아무것도 쓰지 않는다. 받아들인 offer 밖의 바이트도 쓰지 않는다. 순서가
  어긋나면(picked 전의 offer, 받지 않은 파일의 조각) 그 요청을 끝내고 더 아무것도 두지 않는다(세션은 계속 — 보내기의 `outOfOrder`와 같은 급).
  저장은 Screen의 받기와 **같은 코어 `ScreenFileInbox`**(ScreenControlCore, `ScreenFileReceiver`에서 옮겼고 `ScreenFileReceiver`는 이것을
  써서 동작이 그대로다): 숨긴 `.atz-<UUID>.part`(O_EXCL|O_NOFOLLOW), 순서대로 쓰기, SHA-256 일치 뒤 `renamex_np(RENAME_EXCL)`,
  「이름 2.확장자」, 격리 표시(에이전트 이름 「AgentsToZ Viewer」), NFC·정리된 이름, 링크 폴더 거절, 남는 공간 크기+1 GiB, 거절·취소·세션
  끝이면 조각 삭제. 진행 표시의 이름도 정리된 이름이다(Screen이 보낸 제어·방향 문자로 창 문구를 꾸밀 수 없다).
- **이름과 폴더 (2026-11-22 검토에서 고침 — 받기와 가져오기 양쪽)**: `ScreenFileName.sanitized`가 공백 → 점 → 공백 순서로 한 번씩만
  벗겨서 「. ..」가 「..」, 「. .zshenv」가 「.zshenv」가 됐다. 폴더 이름도 같은 함수라 이름이 「. ..」인 Mac(`isDisplaySafeName`은 점과
  공백을 허용한다)이면 받는 폴더가 `~/AgentsToZ 받은 파일/..` = `~`였고, 그 Mac이 보낸 「. .zshenv」가 `~/.zshenv`로 놓였다(검토자가
  실제로 재현 — `RENAME_EXCL`은 덮어쓰기만 막으므로 없던 점 파일은 만들 수 있다, 곧 지속 실행). 가져오기만이 아니라 Screen의 받기도
  같았다. 고친 것: (a) 앞의 점과 공백을 **스칼라 단위로 둘 다 없어질 때까지** 벗기고, 결과는 항상 `ScreenFileName.isSafeComponent`
  (비지 않음, 「.」·「..」 아님, `/`·NUL 없음, 점·공백으로 시작하지 않음, 255바이트 이하) — 아니면 nil(폴더는 「다른 Mac」).
  (b) `ScreenFileInbox`가 쓰기 전마다 폴더가 정확히 `<홈>/AgentsToZ 받은 파일/<안전한 이름 하나>`이고 경로 어디에도 `.`·`..`가 없는지
  (`isMacFolder`), 놓을 이름이 안전한 한 칸이고 그 부모가 그 폴더인지 다시 본다 — 이름 정리가 다시 틀려도 inbox 밖에는 쓰지 않는다.
  (c) 검사: 「. ..」「. .x」「 . .x」「..」「.」「a/../b」를 파일 이름과 보낸 Mac 이름으로, 받기(`ScreenFileReceiverTests`)와 가져오기
  (`ScreenFilePullTests`) 양쪽에서, 그리고 이름이 「. ..」인 Mac이 「. .zshenv」를 끝에서 끝까지 보내도 `다른 Mac/zshenv`에만 놓이는 것.
- **Screen(보내는 쪽, `ScreenFilePullHost` + `ScreenFilePullPanel`)**: 받기와 같은 조건에서만 창을 띄운다 — 조작이 허락된 세션(`receiver`
  있음), `InputReceiver.allowsFiles`(세션 바 「원격 입력 멈추기」·「직접 하기」·「보기만」이 아니고 입력 보호가 살아 있음 — 이 Mac의 마우스를
  잠깐 쓰는 것은 입력만 몇 초 멈추고 파일은 멈추지 않는다), 화면 캡처 준비. ⚠️ 처음 커밋(4e55828a)은 `heldAtMac`만 봐서 「보기만」이
  가져오기도 받기도 멈추지 않았다(2026-11-22 검토). `ScreenService`는 커뮤니티 Mac 컨트롤러이고 파일이 합의된 세션에만 붙인다.
  아니면 `pullEnded(notAllowed)`, 진행 중인 요청이 있으면 `busy`. 열기 창은 파일만·여러 개·폴더 불가·별칭 해석 안 함이고, 제목과 안내가
  받는 Mac 이름을 말한다(「「3호 Mac」에 파일 보내기」). 0.5초마다 조건을 다시 봐서 멈추거나 「보기만」이면 창을 닫고 멈추고, 보내는 중에도
  조각마다 본다. 고른 파일은 `lstat`로 일반 파일만 받고 `O_NOFOLLOW|O_NONBLOCK`로 한 번 열어 `fstat`의 장치·inode가 `lstat`와 같은지
  확인한 뒤 그 fd로만 읽는다. **보장하는 것은 정확히 이만큼이다**: `lstat`와 `open` 사이에 파일 자리가 다른 파일·링크로 바뀌면 거절하고,
  연 뒤로는 그 파일의 바이트만 간다. 사람이 고른 순간과 `lstat` 사이(창이 닫히자마자 바로 연다)의 바꿔치기와 위쪽 폴더의 바꿔치기
  (`O_NOFOLLOW`는 마지막 칸만 지킨다)는 알아채지 못한다. 창의 완료 처리에서 장치·inode를 먼저 잡는 안은 하지 않았다 — 그 처리가 메인
  스레드라 멈춘 공유 폴더의 `lstat`가 Screen의 화면 전체를 멈출 수 있고, 그 Mac에서 경로를 바꿀 수 있는 프로그램은 이미 그 파일을
  읽고 고칠 수 있다. 링크·폴더·파이프·4 GiB 초과·이름 255바이트 초과·33번째부터는 빼고 `skipped`로 센다.
  **열기·읽기는 그 가져오기 전용 직렬 큐에서**(`ScreenFilePullDisk`) 한다 — 처음 커밋은 호스트 actor 위에서 동기로 읽었고, VideoPump는
  입력·제어도 나르는 단 하나의 받기 루프에서 그 actor를 기다리므로 멈춘 네트워크 공유나 처음 읽을 때 내려받는 iCloud·File Provider 파일
  하나가 원격 입력과 세션 정리까지 멈출 수 있었다(2026-11-22 검토). 이제 기다리던 쪽은 취소되면 바로 손을 떼고(Viewer의 취소·세션 끝),
  멈춘 읽기는 나중에 혼자 끝나며 그 결과는 버린다. 읽는 동안 파일이 줄거나 늘면 `readFailed`로 멈춘다. Viewer가 30초(마지막 확인은 2분) 답하지 않으면 `noAnswer`.
- **UI**: 단축키 줄의 「파일 보내기…」 옆에 「상대 Mac에서 가져오기…」(진행 중에는 「가져오기 취소」). 상태 줄은 「상대 Mac 화면에 뜬 창에서
  가져올 파일을 고르세요.」 → 「가져오는 중 (1/3): 이름 40%」 → 「파일 N개를 가져왔습니다. 이 Mac의 「AgentsToZ 받은 파일」 폴더에
  있습니다.」+ 못 가져온 이유·빠진 개수·멈춘 이유. 「Finder에서 보기」는 단축키 줄이 아니라 상태 줄 아래에 둬서 줄 폭을 늘리지 않았다.
  Screen 세션 바는 건드리지 않았다(렌더 검사 16·17번 영향 없음).
- **Viewer 소스 계약**(`ViewerRouteChecks`): `viewer.pullFiles(`는 `ViewerSession.pullFiles()` 한 곳에서, 기기 신뢰 리스가 조작을 허락할 때만,
  고정 폴더(`pullFolder`)로만. `activateFileViewerSelecting`은 Viewer 전체에서 `revealPulledFiles()` 한 곳, 인자는 `pulledHere`(이번 세션
  가져오기가 저장한 것만 더해지는 목록)뿐. `ScreenFileInbox`를 아는 Viewer 소스는 ViewerSession뿐. 코어 계약: Viewer는
  `supportsFilePull` 채널에서만 `pulls`를 만들고, VideoPump는 합의 없는 pull 태그를 malformed로 끝내고, 받는 쪽 `receive`는 id와 지금
  받는 파일을 확인한 뒤에만 inbox를 부른다. `NSPasteboard`·`NSWorkspace.shared.open` 금지는 그대로다.
- 검증: `ScreenFileTransferTests`(새 코덱·엄격 해독·보내기 태그와 겹치지 않음·파일 없이는 꺼짐·점과 공백 이름 2000회 무작위), `ScreenFilePullTests`(18개 — 요청 없는
  offer 거절·쓰기 없음, 만료 뒤 거절, 취소·세션 끝 조각 삭제, 해시·순서·공간·링크 폴더 거절 뒤 나머지 도착, 한 번에 하나, 일반 파일만·32개
  상한, 고른 뒤 바뀐 경로, 멈춤으로 창 닫힘·파일 중간 정지, 답 없는 Viewer, 창 4조각, 실제 `VideoPump`+`ScreenViewer` 끝에서 끝·보기만
  연결·합의 없는 채널의 세션 종료, 이상한 이름·「. ..」 Mac 끝에서 끝, 실제 `VideoPump`에서 「보기만」이 창을 닫고 받기를 거절, 열기·읽기가
  멈춘 디스크에서도 취소·새 요청·세션 끝이 바로 처리됨), `CommunityScreenHandshakeChecks.testFilePullNeedsBothEndsAndFilesAndOlderPeersNeverSeeIt`(파일
  유무 × 제안 × 수락 8가지, 파일 안 받는 Screen, 휴대폰, 옛 nonce 256회), `ScreenFileReceiverTests`(옮긴 뒤 그대로 + 창 안내 문구 + 이상한
  이름이 받기에서도 inbox 밖에 못 놓임 + 세션 바의 「보기만」·「직접 하기」가 `allowsFiles`를 끔),
  `ViewerFullWidthColumnChecks`(가져오기 버튼이 1280pt 창 안), `ViewerPullTextChecks`. `ScreenFilePullTests`를 `test:screen-control`의
  XCTest 필터에 넣었다(`ViewerPullTextChecks`는 `ViewerUITests` 대상 이름으로 함께 돈다).
- ⚠️ **두 Mac 실기는 아직 하지 않았다** — 이 절은 소스와 검사까지다. 설치본에서 확인할 것: (1) macOS 26에서 Dock 아이콘 없는 Screen이 연
  열기 창이 원격 화면 맨 앞에 뜨는지(`NSApp.activate()` + `orderFrontRegardless()`), 원격 클릭·키 입력이 그 창에 가는지 (2) 데스크톱·
  문서·다운로드의 파일을 골라 보낼 때 Screen 쪽에 TCC 묻기가 뜨지 않는지(열기 창에서 고른 것은 사람의 의도로 허용될 것으로 **추정** — 확인
  필요) (3) 「원격 입력 멈추기」와 「보기만」을 누르면 창이 곧 닫히고 Viewer에 이유가 뜨는지 (4) 큰 파일을 가져오는 동안 입력이 밀리지 않는지와 속도
  (5) Viewer Mac에서 격리 표시와 「Finder에서 보기」 선택 (6) 옛 Screen + 새 Viewer, 옛 Viewer + 새 Screen이 전처럼 동작하는지(가져오기
  버튼만 없음).

## Viewer가 상대 Mac의 포인터를 직접 그린다 — 커서 모양 동기화 (2026-11-21 소스)

Jump Desktop·RustDesk처럼, 포인터가 원격 화면 위에 있고 입력이 B로 갈 때 **이 Mac이 B의 포인터 모양으로 포인터를 그리고 B는
화면에서 자기 포인터를 뺀다.** 예전에는 이 Mac 화살표가 바로 움직이고 B의 포인터가 한 왕복(입력 → B → 캡처 → 화면) 늦게 따라와
「움직여 보니 느리다」로 보였다. 포인터가 화면 밖·레터박스로 나가거나, 입력이 멈추거나(이 Mac 일시 정지·B에서 사람이 잡음·보기 전용),
창이 키를 잃으면 B의 포인터가 다시 화면에 나온다 — 지켜보는 사람이 B의 포인터 위치를 잃지 않게.

- **협상**: 새 nonce 도장을 쓰지 않는다. 도장 7/9는 그대로 두고, 서명된 nonce의 14..<22바이트(옛 피어에게는 그냥 난수)에
  `"AZExt1"` + UInt16 플래그를 적는다(`ScreenSessionExtensions`, bit0 = 커서 모양). 도장이 있을 때만 읽고 모르는 플래그는 무시한다.
  그래서 옛 Screen·Viewer와는 UDP 영상·파일 합의가 전과 똑같고 커서만 안 켜진다. 데스크톱 Viewer가 제안하고 Screen이
  `sendsCursorShapes`일 때만 `SecureChannel.supportsCursorShapes`가 켜진다.
- **와이어**: 레코드 종류 `.cursor = 7`, **Mac → Viewer 한 방향만**(Viewer는 봉할 수 없다). 버전(1) ‖ 폭·높이·핫스팟 x·y(UInt16, 포인트,
  1~256, 핫스팟은 크기 안) ‖ PNG(서명 확인, 64 KiB 이하). 해독이 실패하면 세션을 끝낸다(제어 메시지와 같다).
- **Screen**(`ScreenCursorWatcher`): 그런 세션이 있는 동안 메인 스레드에서 50 ms마다 `NSCursor.currentSystem`(실측 약 0.1 ms)을 읽어
  이미지·핫스팟이 바뀐 때만 보낸다(최신 하나만 버퍼). Apple이 「deprecated 예정」으로 표시한 API지만 다른 앱이 정한 포인터를 읽는
  공개 길은 이것뿐이다 — nil이면 아무것도 보내지 않고 Viewer는 화면 속 포인터를 그대로 쓴다.
- **Viewer**: `ViewerSession.pointer(overPicture:)`·`updateCursor()`가 정하고, B에는 기존 `hideCursor`/`showCursor`만 보낸다(입력 아님, 증명
  불필요). 소스 계약(`ViewerRouteChecks`)이 `viewer.setMacCursorHidden(`을 `updateCursor` 한 곳으로, 조건을
  `pointerOverPicture && model.sendsInput && controls`로 묶는다. `sendsInput`이 아니라 `model.sendsInput`인 이유: 키보드 상태 답을
  기다리는 짧은 순간에 포인터가 깜박이지 않게. `hideCursor`/`showCursor`는 B의 유휴 타이머를 늦춘다(포인터가 화면을 드나드는 것도
  사람 움직임이다).
- 검증: `CommunityScreenHandshakeChecks.testCursorShapeCapabilityIsMutualAndInvisibleToOlderPeers`(4가지 조합·옛 nonce 256회·방향),
  `ScreenCursorShapeTests`(코덱·협상된 채널만·잘못된 모양은 세션 종료), `ScreenCursorWatcherTests`(시스템 포인터 5종이 상한 안).
  **두 Mac 실기와 Jump 대비 체감은 설치본에서 따로 확인해야 한다** — 이 절은 소스와 검사까지다.

## 세션 창 줄이 창 밖으로 밀리던 문제 — `ViewerFullWidthColumn` (2026-11-21 실측·수정)

「파일 보내기… 메뉴가 사라졌다」의 원인은 배치였다. 세로 `NSStackView`의 `alignment = .width`는 **가로 제약을 하나도 만들지
않는다** — 줄마다 위치가 모호해서 AppKit이 아무 데나 놓았다. v2979 실기(3호 Viewer → 1호, 창 1280pt)에서 접근성으로 잰 값:
도구 줄은 505pt로 줄어 왼쪽, 안내·잠금 문구는 오른쪽, 단축키 줄은 1280pt 폭이지만 **493pt 오른쪽으로 밀려** 「다른 Mac 선택…」
「화면 캡처…」「파일 보내기…」가 창 오른쪽 끝(1361) 바깥 x=1536~1844에 그려졌다. 같은 구조의 프로브도 `hasAmbiguousLayout=true`.
- `ViewerFullWidthColumn`(세로 스택)이 줄마다 앞·뒤를 스택 가장자리(여백 포함)에 고정한다. 숨겨졌다 다시 붙는 줄은 `didAddSubview`에서
  다시 고정하고, `edgeInsets`를 바꾸면 고정값을 옮긴다(이 macOS에서는 숨긴 줄이 슈퍼뷰에 남아 고정도 남는다 — 둘 다 견딘다).
- 세션 창 열·원격 키보드(`RemoteKeyboardView`)·소유자 복구 시트 셋을 바꿨다. `ViewerFullWidthColumnChecks`가 줄 폭·숨김 뒤 재고정·
  여백 변경·「파일 보내기…」가 창 안에 있음을 보고, Viewer 소스에 `alignment = .width`가 다시 들어오지 않게 막는다.
- 잰 방법: 실행 중인 Viewer 창을 `AXUIElement`로 훑어 버튼 프레임을 읽었다(이 Mac 셸은 손쉬운 사용 권한이 있다). 화면 캡처만 보면
  「버튼이 없다」로 보이고, 실제로는 창 밖에 있었다.

## Viewer 연결 품질 표시와 「다시 연결」 (2026-11-22)

세션 창 영상 아래(키보드·간단 버튼 줄 다음, 안내 띠 위)에 **한 줄**이 생겼다: `경로 Cloudflare 중계 · 왕복 84ms`. 「자세히」를 누르면 몇 줄이
더 보이고, B가 응답하지 않는 동안에만 같은 줄 오른쪽에 「다시 연결」이 나온다. 세션 바 알약은 더하지 않았다(Screen 세션 바·렌더
검사 16·17번은 그대로). 정본은 `ScreenControlCore/ScreenLinkQuality.swift`(순수 모델·문구), 화면은 `AgentsToZViewer/ViewerLinkRow.swift`.

- **무엇을 어디서 읽나**
  - **실제 경로**: 선호가 아니라 연결된 `ScreenTargetPath`(근거리·사설망·커뮤니티). 커뮤니티는 마지막 화면이 온 길
    (`record.directVideo`)로 「영상 직접(UDP) · 입력 중계(Cloudflare)」와 「Cloudflare 중계」를 가른다 — 입력·제어는 언제나 중계다.
  - **왕복 지연**: 새 탐침. 영상 품질 요청은 1초 1개로 제한되고 활동으로 세며, 키프레임 요청은 인코딩을 거치고, UDP 증명에는 되돌림이
    없고, 릴레이 확인은 Cloudflare에서 멈춘다 — 그래서 끝에서 끝을 규칙적으로 재는 기존 트래픽이 없었다. Viewer가 2초마다
    `latencyProbe(id)`를 **입력과 같은 순서 큐 뒤에** 넣고(다음 키가 느낄 지연), Screen이 같은 id로 `latencyEcho`를 돌려준다. 보이는
    값은 최근 5개의 중앙값이다.
  - **정체**: 탐침이 **4초** 넘게 답이 없으면 「B가 N초째 응답하지 않습니다」. 화면 나이는 참고로만 보인다 — B는 화면이 바뀌지 않으면
    프레임을 보내지 않으므로 오래된 화면만으로는 정체라고 하지 않는다. 탐침을 안 보내는 세션(옛 Screen·근거리·사설망)은 정체를
    말하지 않고 「왕복 지연 측정 안 됨」과 이유를 쓴다.
  - **마지막 문제**: 정체가 있었으면 「B가 N초 동안 응답하지 않았습니다 · 지금은 다시 응답합니다」. 세션이 끊기면 그 이유가 목록 상태줄에
    남는다(`ScreenLinkText.dropped`: 시간 초과·끊김·네트워크 오류·읽을 수 없는 내용 — 오류 원문은 주소를 담을 수 있어 쓰지 않는다).
  - **연결 단계**: 목록 클릭부터 승인(Touch ID·커뮤니티 자격) → 경로 열기(커뮤니티는 릴레이 채널 열림 `routeOpened`, 이전 등록은 진행
    단계) → 인증(키 교환) → 첫 화면. 각 단계는 앞 단계 끝부터 센다(`ScreenConnectionTimeline`, 한 번만 기록). 「자세히」에
    `승인 1.2초 · 경로 300ms · 인증 300ms · 첫 화면 600ms`, 그리고 첫 화면 때 로그 한 줄:
    `com.intenet.agentstozbycs.viewer`/`connection` 「Connection timeline: route=community video=direct probe=true approval_ms=… route_ms=… auth_ms=… first_frame_ms=… total_ms=…」
    — 이름·키·주소 없음(소스 계약이 지킨다).
- **와이어 변경과 옛 피어**: `ControlMessage.latencyProbe`(태그 26, Viewer→Mac)·`latencyEcho`(27, Mac→Viewer), 5바이트(id≠0), 최소 버전 6.
  **두 끝이 합의한 채널에서만** 오간다: 서명된 nonce 확장 플래그 `ScreenSessionExtensions.latencyProbe = 1 << 3`(도장이 있을 때만 읽음,
  비디오·파일과 무관), 데스크톱 Viewer가 `enableLatencyProbe`로 제안하고 Screen이 `answersLatencyProbe`(브로커가 켬)일 때만
  `SecureChannel.supportsLatencyProbe`. 휴대폰은 제안하지 않는다. 옛 Screen·Viewer는 모르는 플래그를 무시하므로 합의가 안 되고, 그 피어에게는
  어느 태그도 보내지 않는다 — `SecureConnection.send`가 합의 없는 채널에서 `notNegotiated`로 막는다(모르는 태그는 상대 세션을 끝낸다).
  합의 없이 받은 탐침·답은 `malformed`로 세션을 끝낸다. Screen의 답은 **활동이 아니다**(유휴 한도가 늘지 않음) — 화면 준비도 필요 없다.
  답 한도는 초당 4·버스트 16: Viewer는 답 없는 탐침을 8개까지만 두므로(그 뒤엔 멈춤) 정직한 Viewer는 한도에 걸리지 않는다.
- **「다시 연결」 규칙(만든 그대로)**
  - 사람이 누를 때만. 자동 재연결은 없다. 목록의 상자(끊긴 Mac 이름·이유 + 버튼)와, 응답 없는 세션 창의 버튼 두 곳.
  - **보통 연결 길로만**: 기기 신뢰 Mac은 `connectTrusted(id)`(기기 신뢰를 다시 확인), 이전 등록은 `connect(id, proof)`(Touch ID 다시).
    새 `ViewerSession`·새 키 교환이라 B의 입력 보류도 새 세션에 다시 걸린다(ScreenMacHold). 세션 창의 버튼은 **먼저 그 세션을 끝내고**
    (「응답이 없어 다시 연결합니다」) 새로 연다 — 옛 세션의 보내지 못한 입력·초안은 함께 버려지고 다시 보내지 않는다.
  - **제공하지 않는 경우**(이유를 대신 보인다): B의 서명된 종료(B에서 끝냄·화면 제어 끔·승인 해제·한도·다른 기기), 이 Mac에서 끝냄,
    이 Mac 잠금·절전·기기 신뢰 만료, 그리고 끊기 전 B가 입력을 멈췄거나(`inputHeldAtMac` — 「원격 입력 멈추기」「직접 하기」) 보기만으로
    낮춘 경우(`inputAvailability == .monitorUnavailable` — 「보기만」은 이 Mac에 입력 보호 중단으로 온다; 진짜 감시 중단과 구별이
    안 되어 둘 다 막는다). 등록 자체가 보기 전용인 것은 B의 선택이 아니라서 막지 않는다. 결정은 `ScreenReconnect.decide`.
  - 목록의 상자는 다른 연결을 시작하거나, 그 Mac이 목록에서 빠지거나, 잠금·종료 때 걷힌다.
  - 「업데이트하고 다시 열기」는 그대로다(앱 갱신 경로, 세션 재연결과 별개).
- **검증**: `ScreenLinkQualityTests`(주입 시계로 중앙값·모르는 답·정체 4초·오래된 화면은 정체 아님·탐침 8개 상한·단계 시간·재연결 결정·
  문구·태그 엄격성·합의 없는 채널은 보내지도 받지도 않음·실제 `VideoPump`↔`ScreenViewer` 왕복과 유휴 한도 불변),
  `CommunityScreenHandshakeChecks.testLatencyProbesNeedBothEndsAndOlderPeersNeverSeeThem`(4조합 × 비디오·파일 3조합, 휴대폰, 옛 nonce 256회),
  `ViewerRouteChecks` 소스 계약(재연결은 connect/connectTrusted만·먼저 끝내고 다시 보내지 않음·`closed`에서만 제공·B의 종료 뒤 제공 안 함·
  NSPasteboard 없음·로그에 이름 없음), `ViewerFullWidthColumnChecks.testTheLinkRowSpansTheWindowAndKeepsReconnectInside`(1280·900pt에서
  줄이 열을 채우고 긴 문구가 잘려 「다시 연결」이 창 안). 새 XCTest 클래스는 `scripts/check-screen-control.ts` 필터에 넣었다.
- **설치본 실측 (2026-11-22 18:14, 두 Mac)**: 1호 Viewer 3000 → 3호 Screen 3001, 기기 신뢰 연결(Touch ID 없음). 1호의 AZ use가
  Viewer를 `focus-app`으로 앞에 두고 목록의 「아젠투지3호」를 눌러 시작했다(사람은 두 Mac 모두 앞에 없었다).
  - 누른 뒤 약 5초에 세션 창. 처음 줄은 「경로 Cloudflare 중계 · 왕복 지연 측정 안 됨」(첫 화면·첫 탐침 전), 첫 화면 뒤
    「경로 영상 직접(UDP) · 입력 중계(Cloudflare) · 왕복 390ms」, 30초 동안 324~403ms.
  - 「자세히」: 실제 경로 영상 직접(UDP)·입력/제어 Cloudflare 중계, 왕복 359ms, 응답 정상, 마지막 화면 방금,
    **연결 단계 승인 1.2초 · 경로 2.2초 · 인증 386ms · 첫 화면 1.6초**(합 약 5.4초), 마지막 문제 없음.
  - 첫 화면 전 잠깐 「B 앞에서 사람이 쓰고 있어 입력을 보내지 않습니다」가 보였다. 3호는 그때 23분 넘게 입력이 없었다. 첫 화면 뒤에는
    「원격 화면을 직접 조작할 수 있습니다」로 바뀌었다. 소스에서 `LocalInputMonitor`가 시작할 때 감시 이전의 입력 이력을 알 수 없어
    `lastEvent`를 현재 시각으로 잡는 것을 확인했다. 따라서 `LocalPriority`가 실제로 관찰한 입력 없이도 3초 동안 `.localActivity`로
    판단하며, `VideoPump`는 이 상태를 첫 화면 전에 알린다. Viewer 안내와 Screen 세션 바에는 입력 상태를 확인 중이라고 표시한다.
    이유 없이 일시 정지 신호만 받으면 원격 입력이 일시 정지됐다고 표시한다. 입력 우선 보호와 기존 버전의 메시지는 그대로다.
  - **왕복이 큰 이유는 입력 중계 경로다.** 같은 때 3호(172.30.1.x 망)→Cloudflare는 **SEA 에지**(TCP 연결 약 124ms), 1호→HKG(약 45ms),
    3호→1호 Tailscale 직접은 16ms였다. 영상은 직접 UDP로 가지만 입력·제어는 언제나 중계라서, 망에 따라 클릭 반영이 직접 경로보다
    수백 ms 늦을 수 있다. 같은 조건의 Jump 클릭 반영 시간은 아직 재지 않았다. 순서·재전송·중계 복귀는 [직접 입력 경로 설계안](../design/screen-control-direct-input-2026-11-22.md)에 정리했다.
  - AZ use로 Viewer 파일 보내기를 재려다 막혔다 — `docs/claude/computer-use.md` 「Viewer 파일 보내기와 앱 사이 끌기」.
- **실측 — 아직 안 함**: Wi‑Fi→5G 전환, 직접 경로(UDP) 불가, 호스트 절전, 수신 중지(Screen 끔)에서 문구·정체 표시까지 걸리는 시간·
  「다시 연결」 뒤 화면까지의 시간, 4초 문턱이 너무 이르거나 늦지 않은지, 옛 Screen(이 변경 전)에 새 Viewer가 붙어 「측정 안 됨」으로
  정상 동작하는지와 그 반대, 같은 조건의 Jump 클릭 반영 시간.

### 직접 입력 파일럿

서명된 두 Mac 세션의 기존 ICE 경로에서 포인터, 버튼, 스크롤, 키 입력을 직접 전달할 수 있다. 신뢰된 Mac의
「직접 입력 시험」을 사람이 누른 세션만 기능을 제안한다. 두 끝이 합의하고 Screen에서 입력을 받을 수 있을 때 전환한다.
「자세히」는 직접 입력 처리 왕복과 Cloudflare 제어 탐침을 따로 표시한다.

응답을 잃으면 누른 키와 버튼을 Screen에서 놓고 중계로 전환한다. 확인되지 않은 입력과 전환 중의 대기 입력은 폐기한다.
Viewer는 마지막 입력이 화면에 반영됐는지 확인하라고 알린다. 이 동작은 로컬 UDP 소켓에 응답 유실을 주입해 검사하며,
두 설치본의 네트워크·클릭 반영 비교는 별도 실측으로 기록한다. [구현과 실측 기준](../design/screen-control-direct-input-2026-11-22.md)
