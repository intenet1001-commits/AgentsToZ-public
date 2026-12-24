# A. 사장님용 최종 설계: 「결재 요청」

## 한 줄 요약
다른 기기가 맡긴 일은 **착수할 때 휴대폰으로 한 번** 결재받습니다. 그 뒤로 일은 정해진 울타리 안에서만 멈추지 않고 진행됩니다. 되돌릴 수 없는 일(푸시·배포·삭제 등)만 **한 건씩 다시** 묻습니다. 사람이 볼 필요가 없는 화면은 휴대폰을 울리지 않고 기기가 알아서 정리합니다.

## 오늘 밤 같은 일은 어떻게 막나
- **원인(추정).** 3호의 "질문 전용" 작업자는 애초에 명령을 실행하거나 파일을 고칠 수 없게 띄웁니다 〔사실 src/aiTerminalLaunchArgs.ts:94-97〕. 그런데도 32초 만에 멈췄습니다. Codex 시작 시의 "업데이트 안내" 화면은 효과 도우미에게만 꺼져 있습니다 〔사실 :91-93〕. 화면을 못 읽어도 "답을 기다림"으로 칩니다 〔사실 api-server.ts:10881〕. 그래서 보안 질문이 아니라 업데이트 안내나 읽을 수 없는 화면에서 멈췄을 가능성이 큽니다 〔추정〕.
- **줄이 통째로 막힌 이유.** "답을 기다리는" 작업은 시간 제한 없이 줄을 잡고 있습니다 〔사실 src/opsRequestHost.ts:72, :301〕.
- **고치는 방법 〔제안〕:**
  - 모든 원격 작업자에서 업데이트 안내를 끕니다.
  - 질문 작업자는 절대 기다리지 않습니다. 2분 안에 "질문 실패: 업데이트 화면" 같은 이유를 1호에 돌려줍니다.
  - 휴대폰은 울리지 않습니다.

## 휴대폰에 오는 것과 오지 않는 것

| 상황 | 휴대폰 | 대신 하는 일 |
|---|---|---|
| 다른 기기가 내 기기에 **프로젝트 일**을 처음 맡김 | **착수 결재 1번** | — |
| 일하는 도중 되돌릴 수 없는 일(main 푸시, 배포, 삭제, 계정·로그인, 새 프로젝트, 운영 기억 변경, 제3 기기로 재위임) | **한 건씩 결재** | — |
| 업데이트·안내 화면 | 안 옴 | 기기가 알려진 화면만 "건너뛰기"로 닫고 기록 |
| 읽을 수 없거나 정체를 모르는 화면 | 안 울림. 앱을 열면 목록에 보임 | 아무 키도 누르지 않고 줄을 비움. 1호에 이유 전달 |
| 질문 전용 작업이 멈춤 | 안 옴 | 2분 뒤 실패 처리하고 이유 전달 |
| 규칙상 금지된 일(2단계 재위임, 위임장 밖 등) | 안 옴 | 자동 거절하고 보낸 기기에 이유 전달 |
| Mac 암호·키체인·화면 녹화 권한 같은 시스템 창 | 정보만 표시 | "그 기기에서 직접 하셔야 합니다" 안내 + 작업 멈추기 버튼 |

## 휴대폰 화면: 카드 3종, 버튼 2개
1. **허락할까요?**
   - 맨 위 한 문장은 기기가 직접 확인한 사실로만 만듭니다. 예: "3호가 **1호 부탁으로** ShadowLoop에서 `git push origin main` 하려 합니다 · 커밋 3개".
   - 아래에는 **허락**(누르면 바로 Face ID)과 **거절**이 있습니다.
   - AI나 보낸 기기가 쓴 설명은 「자세히」 안에 「AI가 쓴 설명 — 확인되지 않음」이라는 꼬리표를 달고 접어 둡니다.
2. **그 기기에서 직접 하셔야 합니다**: 시스템 창이거나, 명령 일부가 가려졌거나 잘린 경우입니다. 「작업 멈추기」만 있습니다.
3. **처리 결과**: "다른 휴대폰에서 이미 승인됨", "화면이 바뀌어 아무것도 누르지 않았어요", "결과 확인 중". 내부 용어는 보이지 않습니다.

## 안전 원칙 (사장님이 기억할 다섯 가지)
1. **자동 승인은 없습니다.** 시간이 지나면 "거절"이 되거나 "아무것도 안 누름"이 됩니다.
2. **휴대폰 승인 한 번은 결정 하나에만 쓰입니다.** 같은 승인은 두 번 쓰이지 않습니다. 앱이 재시작되면 승인은 무효가 됩니다.
3. **누를 키는 기기가 정합니다.** 승인 직전에 화면을 다시 읽습니다. 화면이 바뀌었거나 사람이 먼저 답했으면 아무것도 누르지 않습니다.
4. **보낸 기기의 이름이나 AI의 말은 믿지 않습니다.** 기기 이름은 휴대폰 자기 목록과 서명 키에서 가져옵니다.
5. **사람이 시작하지 않은 일은 휴대폰에서 되돌릴 수 없는 일을 승인할 수 없습니다.** 예: 1호 AI가 스스로 만든 요청. 이때는 "그 기기에서"만 가능합니다.

## 휴대폰이 꺼져 있거나 알림이 안 올 때
- 결재 대기는 세 곳에 보입니다: 받는 기기의 워크룸 띠, 받는 기기의 OPS 목록, 보낸 기기의 영수증.
- 앱을 열면 각 기기의 결재함을 직접 가져오므로 알림이 없어도 됩니다.
- 받는 기기 앞에 있다면 Mac은 Touch ID, 2호는 Windows Hello로 그 자리에서 결재합니다.
- 기본 만료는 10분, 되돌릴 수 없는 일은 30분입니다. 만료되면 줄을 비웁니다. 밤사이 만료된 건은 아침에 한 줄로 알려 드리고("밤사이 만료 3건 — 다시 맡기기?"), 다시 맡기기는 사장님이 직접 누를 때만 일어납니다.

## 2호(Windows)
- **받는 기기로서:** OPS 수신이 열리면 결재 판단·기록·키 입력이 모두 공용 코드라서 그대로 동작합니다 〔추정〕. 결재 기록 장부는 이미 Windows 전용 보안 파일을 지원합니다 〔사실 src/communityMobileControlLedger.ts:8〕.
- **알림:** 2호에는 아직 푸시 발신 경로가 없습니다. 일을 맡긴 쪽 Mac이 대신 깨우기 알림만 보냅니다(내용 없음). 휴대폰은 2호에서 직접 서명된 결재 요청을 가져와 확인합니다. 보낸 Mac은 결재를 위조할 수 없습니다.
- **현장 결재:** Windows Hello 창.

## 사장님이 정하실 것 (제 권고)
1. **착수 결재를 기본 첫 카드로 할까요?** → 예. 한 건씩 묻는 방식은 작업 하나에 수십 번 울립니다.
2. **휴대폰에서 되돌릴 수 없는 일(J 항목)을 승인해도 될까요?** 지금 운영 설계는 "실행하는 기기에서 결재"입니다 〔사실 docs/plans/cross-device-governance-2026-12-11.md:43〕. → 위 원칙 5의 세 조건(사람이 시작, 기기가 계산한 사실, 가려진 부분 없음)을 모두 갖춘 경우에만 휴대폰을 허용하고, 그 문서 문구를 고칩니다.
3. **조용한 시간(예: 23–07시)을 둘까요?** → 착수 결재는 보류합니다. 되돌릴 수 없는 일은 일반 알림(진동 약하게)으로 보냅니다.
4. **결재자 등록을 기기마다 따로 할까요?** → 예. 1·2·3호에서 각각 한 번, 그 기기 화면에서 Touch ID/Windows Hello로 등록합니다. 원격 등록을 허용하면 뚫린 기기가 자기 키를 결재자로 넣을 수 있습니다.
5. **"이 프로젝트 N시간 허용"은 빼겠습니까?** → 뺍니다. 휴대폰은 좁히기(오늘 이 기기 요청 그만, 이 프로젝트는 묻지 말고 거절)만 하고, 넓히기는 기기 화면에서만 합니다.

---

# B. 구현 계획

## B-1. 바탕이 되는 사실

| # | 사실 | 근거 |
|---|---|---|
| F1 | 업데이트 안내 끄기는 effort-helper에만 적용 | src/aiTerminalLaunchArgs.ts:91-93 |
| F2 | 질문 작업자 Codex = `never` + `read-only`, Claude = `--restricted --tools '' dontAsk` | :94-97 |
| F3 | 「알아서」 모드가 이미 있음: Claude `--permission-mode auto`, Codex `workspace-write` + `never`, Claude·Codex 보통 실행에만 | :66-72, :104-105 |
| F4 | 화면이 없어도 awaitingAnswer=true | api-server.ts:10879-10881 |
| F5 | awaitingAnswer면 needs-attention, 제한 없음 / 60분 무출력 abandoned 경로 / 재시작 시 unknown | src/opsRequestHost.ts:301, :303-306, :257 |
| F6 | 원격 작업자에게 `create_project` 사전 허용 | src/opsWorkerToolApproval.ts:44 |
| F7 | 프로젝트 일은 업무 스레드 워크룸으로 감 | api-server.ts:10884-10890 |
| F8 | 휴대폰↔기기 채널 목적 4개가 여러 계층에 박혀 있음 | src/communityMobileControlProtocol.ts:33, cloud/screen-community/src/accessProtocol.ts:25,98, src-tauri/screen-community/src/component_proof.rs:170, src/communityMobileControlHost.ts:19 |
| F9 | **"AI가 멈춘 동작을 휴대폰에서 허용" 선례 (F12 브라우저)**: `waiting`(조회) / `approve`(실행, 대상·epoch·관찰ID에 묶인 토큰) / `take`(AI 멈춤). 구버전 폰은 목록만 보고 호출하지 않음 | src/communityMobileConsumers.ts:47-50, :306-328 |
| F10 | mobile-agent의 op은 `targets`/`submit`/`status`/`read`뿐 | src/communityMobileAgent.ts:102 |
| F11 | 기록 장부: pending/unknown/done, 30초 넘은 operationId 거절 | src/communityMobileControlLedger.ts:11-14 |
| F12 | 폰: 보내기 전에 기록하고, 결과를 모르면 다시 보내지 않음 | mobile/ios/App/CommunityActions.swift:625-640 |
| F13 | 생체 전용 서명기 | native/screen-control/Sources/ScreenControlCore/Viewer.swift:699-741 |
| F13 | 커뮤니티 생체 키를 권한서의 biometricPublicKey와 대조 | mobile/ios/App/ScreenCommunityUseSession.swift:115-117 |
| F14 | 피어 승인: 90초 TTL, 메모리 Map, bootId, `beginMany`, 한 번만 `consume` | src/workroomPeerApprovalProtocol.ts:3, src/workroomPeerApprovalHost.ts:53-61, :106, :246-254 |
| F14 | 라벨의 제어·서식 문자 거절 | src/workroomPeerApprovalProtocol.ts:12 |
| F15 | 내용 없는 "모바일 확인" 도구가 이미 있음(권한은 주지 않음) | src/agentMobileConfirmation.ts:9-12 |
| F16 | 화면 판정, 8×96 발췌, "No, exit" 방지, 번호 옵션 파싱 | src/workroomRouteDelivery.ts:40, :97, :102 / src/workroomOrchestration.ts:21-42 |
| F17 | 워크룸 푸시: Mac마다 따로, 기본 꺼짐, macOS 전용, needs-answer 포함, OPS 세션 제외 필터 없음 | src/workroomPush.ts:6, :21; src/workroomPushHost.ts:51 |
| F17 | 커뮤니티 푸시 op이 있고 Mac Screen 브로커가 발행 | cloud/screen-community/src/workroomPush.ts:8-9; native/.../ScreenCommunityBroker.swift:488 |
| F18 | 출처에는 에이전트 필드가 없음 | src/opsRequestStore.ts:8 |
| F19 | iOS에 알림 액션 버튼(UNNotificationCategory)이 없음 | grep 결과 0건 |
| F20 | CLI PreToolUse 훅은 아직 쓰지 않음. Codex 훅 신뢰 플래그만 있음 | src/codexHookTrust.ts:19 |

## B-2. Codex 브랜치에서 무엇을 재사용하나

| 브랜치 | 상태(사실) | 판단 |
|---|---|---|
| `codex/workroom-cross-device-approval-20261208` (4커밋) | 같은 파일이 main에 **더 진화한 형태로** 있음. 예: `workroomPeerApprovalHost.ts`는 HEAD가 88줄 더 많음. `git cherry` 기준 패치가 같지 않음 | **병합하지 말 것.** main의 `workroomPeerApproval*`(도메인 라벨, 길이 접두 바이트, `beginMany`, `consume`, 형제 취소)를 일반화해 씀. 설계 문서 `docs/design/workroom-cross-device-approval-2026-12-08.md`는 참고용 |
| `codex/workroom-push-delivery-20261208` (1커밋) | APNs 전달 영수증(`WorkroomPushReceipt`, sent/rejected/unconfirmed)이 이미 main에 있음 (PushRelay.swift:68, protocol.ts:425,512) | **병합 불필요.** P3에서 결재 알림의 전달 결과를 이 영수증으로 보고 |
| `origin/codex/windows-ops-approval-guidance-20261211`, `…tpm-diagnostics-20261211` | main보다 2커밋 앞섬. Windows OPS 등록 안내와 TPM 복구 | **P6(2호)의 전제.** 이 둘이 먼저 main에 들어가야 2호 실기가 가능함 |
| `codex/remote-permission-one-click` | 3635커밋 뒤처짐(10-03) | 재사용 없음 |

추가로 재사용할 main 코드: F9 브라우저 `waiting/approve/take` 패턴, F3 「알아서」 실행, F12 폰 기록 장부, F13 Face ID 서명기, F16 화면 도구, `OpsRequestStore` 암호화 SQLite.

## B-3. 원래 설계에서 바꾼 핵심 결정 〔제안〕
1. **결재 단위를 "프롬프트"에서 "착수"로 바꿉니다.**
   - 원격 업무 스레드(F7)를 만들기 직전에 착수 결재를 받습니다.
   - 승인되면 그 스레드 워크룸을 **「알아서」 모드(F3)** 로 띄웁니다. 범위는 CLI 자체 샌드박스가 지키므로 화면을 읽고 키를 대신 누를 필요가 없습니다. 보안 리뷰 S1·S6·S7의 대부분이 여기서 사라집니다.
   - 첫 릴리스에서 「알아서」 착수는 **Codex만** 허용합니다. Codex workspace-write 모드는 네트워크가 기본으로 막혀 있어 push·배포가 실패하고 끝납니다 〔추정, 실기 #3으로 확인〕. Claude의 auto 모드는 분류기에 맡기는 방식이라 J 차단을 보장하지 못합니다 〔추정〕. 그래서 Claude 스레드는 보통 모드로 두고 아래 3번으로 처리합니다.
2. **되돌릴 수 없는 일(J)은 화면이 아니라 실행 함수가 결재합니다.**
   - 새 MCP 도구 `agentstoz_use_request_owner_approval`을 만듭니다. 휴대폰에 보일 사실은 AgentsToZ 실행 함수가 정식 인자로 계산합니다. 예: git push라면 원격 URL, 브랜치, force 여부, 커밋 수와 제목.
   - 승인되면 AgentsToZ가 그 동작을 **직접 한 번** 실행합니다. AI의 말이 아니라 인자의 요약값(digest)에 서명합니다.
3. **화면 파싱 결재는 최후 수단입니다.**
   - 대상: 보통 모드 세션(OPS 작업자 자신, Claude 스레드)에서 **CLI 고유 대화창 구조에 정확히 맞는(golden) 경우만**.
   - "이번 한 번"만 가능합니다. 키는 숫자 한 개만 보내고 Enter는 보내지 않습니다. 지문은 대화창 영역만 기준으로 합니다.
   - 누른 뒤 입력창을 확인합니다. 숫자가 입력창에 들어갔으면 `unknown`으로 두고 세션을 잠급니다.
   - 대화창 구조에 맞지 않는 화면은 결재가 아니라 "확인 불가"로만 처리합니다.
4. **만료 처리.**
   - golden 대화창: 거절 키를 누릅니다(`workroomKeyChoosesExit`로 "종료" 옵션은 걸러 냄).
   - 그 외: **아무것도 누르지 않고** 기존 abandoned 경로(F5 :303-306)로 줄을 비웁니다.
   - `needs-attention`에도 상한(결재가 없으면 30분)을 둡니다.
5. **전송 경로: 새 목적(purpose)이 아니라 `mobile-agent`에 op을 추가합니다.**
   - 추가 op: `approvals`(조회), `decide`(실행), `stop`(실행). 새 목적을 만들면 클라우드, Rust 권한 증명, Swift 서명기까지 고쳐야 합니다(F8).
   - 권한은 채널이 아니라 **결정마다 Face ID로 서명한 값과 기기별 결재자 등록**에서 나옵니다. 구버전 폰은 F9 선례처럼 목록만 보고 호출하지 않습니다.
6. **알림 경로.** 받는 Mac의 기존 커뮤니티 워크룸 푸시(F17)에 새 kind를 하나 더합니다. 알림 내용은 기기명, 프로젝트 라벨, 고정 문구뿐입니다. 탭하면 그 결재의 상세 화면으로 바로 들어가 다시 가져옵니다. 알림 버튼으로는 승인할 수 없습니다(F19 유지).

## B-4. 단계별 작업

| 단계 | 작업 | 파일 | 크기 |
|---|---|---|---|
| **P0 오늘 밤 같은 일 차단 (휴대폰 없음)** | ① 모든 OPS·원격 작업자에 `check_for_update_on_startup=false` ② 질문 작업자가 awaitingAnswer 상태로 2분 지나면 실패 처리하고 발췌·이유를 영수증에 남김 ③ 화면 없음(`!screen`)을 `screen-unknown`으로 분리 ④ 알려진 시작 화면을 Esc/건너뛰기로 자동 처리(첫 입력 전, golden만) ⑤ needs-attention 30분 상한 → abandoned(키 누르지 않음) ⑥ 원격 작업자에서 `create_project` 제거(거버넌스 2단계) | src/aiTerminalLaunchArgs.ts:91-97, api-server.ts:10879-10881, src/opsRequestHost.ts:299-310, src/opsRequestProtocol.ts(영수증 사유 필드), src/OpsRequestPanel.tsx, src/opsWorkerToolApproval.ts:44, 새 src/workroomStartupNotice.ts | S |
| **P1 결재 핵심** | 프로토콜(새 도메인 "AgentsToZ cross-device approval challenge/decision v1", 길이 접두 바이트, 형식은 피어 승인에서 일반화), 영속 장부(OpsRequestStore DB의 새 테이블, bootId, 재시작 시 pending→expired·approved→unknown), 위험 등급 분류기(허용 목록 방식: 모르면 위로 올림), 표시 문자열 정리(F14 라벨 규칙 + NFC 정규화), 결재 횟수 제한(출처·업무당 열린 결재 1건, 시간당 6건, 거절한 지문은 업무 끝까지 자동 거절, 3번 거절하면 업무 중지) | 새 src/crossDeviceApprovalProtocol.ts, src/crossDeviceApprovalStore.ts, src/crossDeviceApprovalHost.ts, src/approvalRiskTier.ts / 재사용 src/workroomPeerApprovalProtocol.ts, src/workroomPeerApprovalHost.ts, src/opsRequestStore.ts | M |
| **P2 착수 결재 + 「알아서」 스레드** | 업무 스레드 생성 전 관문: 위임장이 있으면 통과, 없으면 착수 결재. 승인 시 Codex 스레드를 `autoApproval`로 실행. 결재 대기 중인 업무는 줄을 잡지 않는 별도 상태로 둠. 루트 발신자(사람인지 AI인지)를 업무번호에 실음(거버넌스 4단계의 hop과 함께) | api-server.ts:10884-10890, src/workroomThreadService.ts, src/opsRequestHost.ts, src/opsRequestStore.ts, src/opsSentLedger.ts | M |
| **P3 휴대폰 채널·화면** | `mobile-agent` op 추가: `approvals`/`decide`/`stop`. 폰 결재함·상세·카드 3종. 결정마다 `FaceIDApprovedSigner.approve`. 보내기 전 기록하고 다시 보내지 않음. 다른 폰 카드 정리(결재함 새로고침 + 조용한 "처리됨" 알림). 기기 화면에서만 결재자 등록(로컬 생체 인증 + 양쪽 화면에 같은 코드) | src/communityMobileAgent.ts:102, src/communityMobileConsumers.ts(F9 패턴), 새 src/communityMobileApproval.ts; mobile/ios/App/CommunityActions.swift, 새 mobile/ios/App/CrossDeviceApproval.swift · ApprovalInboxView.swift; 등록 UI: src/WorkroomPeerApprovalPanel.tsx 확장 | M–L |
| **P4 알림** | 커뮤니티 워크룸 푸시에 `approval-request` kind 추가: 자기 서명 라벨, 고정 문구, 결재ID 해시. 업무당 대기 1건이면 1번만 울림. 전달 결과는 기존 영수증으로 확인. 조용한 시간 | supabase/functions/screen-push/protocol.ts:13-27, cloud/screen-community/src/workroomPush.ts, src/workroomPush.ts:21, src/workroomPushHost.ts, native/.../ScreenCommunityBroker.swift:488, mobile/ios/App/ScreenPushRegistration.swift, PushCommands.swift | M |
| **P5 J 결재 실행 함수** | `agentstoz_use_request_owner_approval`. 실행 함수: git push, 병합, 새 프로젝트, 운영 기억, 재위임. 인자 요약값(digest)에 서명하고 한 번만 사용. 루트가 AI면 휴대폰 승인 불가. F15 "모바일 확인" 영수증은 어떤 실행 함수도 받지 않음(테스트로 고정). Claude 스레드용 PreToolUse 훅 실험(훅 시간 제한 확인 후 결정) | src/agentstoz-use-mcp-server.ts, src/opsWorkerToolApproval.ts, 새 src/deviceReachPolicy.ts, 새 src/ownerApprovalExecutors.ts; docs/plans/cross-device-governance-2026-12-11.md:43 문구 | M |
| **P6 현장 결재와 표시** | 워크룸 띠, OPS 목록 행, 보낸 쪽 영수증의 `approvalId`·`expiresAt`, Mac Touch ID 창 재사용, 아침 요약 | src/AiTerminalPanel.tsx, src/OpsRequestPanel.tsx, src/opsRequestProtocol.ts, native/.../WorkroomMacPeerApprovalSheet.swift, src/workroomMacPeerApproval.ts | M |
| **P7 2호** | 전제: Windows OPS 브랜치 2개가 main에 들어가고 OPS 수신이 켜짐. Windows Hello 결재 창. 보낸 Mac이 대신 깨우기 알림을 보내는 경로 | Windows Viewer(src/ScreenViewerApp.tsx, src-tauri/src/screen_viewer_windows.rs), src/windowsOpsReceiver.ts, src/workroomPushHost.ts | M |

**제약 (사실, CLAUDE.md 절대 규칙):**
- 휴대폰 DTO와 카드에 키를 추가하면 `REMOTE_CONTROL_PROTOCOL_VERSION`을 올려야 합니다. P3는 자기 op와 자기 타입만 쓰므로 이를 피합니다.
- 결과를 모르는 요청은 자동으로 다시 보내지 않습니다.
- api-server와 Swift를 바꾸면 실기 전에 devid 빌드와 TestFlight가 필요합니다.
- Windows 빌드는 2호에서 합니다. Actions는 쓰지 않습니다.

## B-5. 회귀 테스트 (모두 `bun test`, Swift 검사 별도)
- `tests/ops-request-host.test.ts` 확장:
  - 질문 작업자가 awaitingAnswer 상태로 2분 지나면 failed 처리되고 이유가 남음
  - needs-attention 30분 → abandoned, 키 입력 0회
  - `!screen`이면 screen-unknown
- `tests/ai-terminal-launch-args.test.ts`: 모든 opsWorker 실행에 업데이트 끄기 포함, 원격 작업자에는 `create_project` 없음
- `tests/cross-device-approval-protocol.test.ts`:
  - 골든 바이트
  - 다른 도메인의 서명(피어, 모바일 확인) 거절
  - 만료, nonce 재사용, bootId 불일치
- `tests/cross-device-approval-host.test.ts`:
  - 한 번만 사용, 형제 요청 취소
  - 재시작 시 pending→expired, approved→unknown
  - grantRevision이나 지문이 바뀌면 superseded
  - 사람이 입력해 inputRevision이 바뀌면 superseded
  - 키 입력 0회
- `tests/approval-prompt-parse.test.ts`:
  - CLI별 golden 표
  - 가짜 메뉴(AI가 출력한 "1. Yes")는 cli-prompt가 아님
  - Enter 키는 승인에 쓰이지 않음
  - "No, exit"는 걸러짐
- `tests/approval-risk-tier.test.ts`:
  - `g\it push`, `$(printf git) push`, `./ship.sh`, `npx vercel`, `npm test; id`는 모두 T2 이상
  - 96자에서 잘렸거나 일부가 `[redacted]`로 가려진 명령은 T3이고 휴대폰 승인 불가
- `tests/approval-rate-limit.test.ts`: 요청 20건 폭주, 거절 뒤 같은 지문 자동 거절, 3번 거절 시 업무 중지
- `tests/community-mobile-approval.test.ts`:
  - op 목록, 30초 넘은 operationId 거절
  - 결재자로 등록되지 않은 생체 키 거절
  - 서명자 ≠ 결재함을 가져온 기기이면 거절
- `tests/owner-approval-executors.test.ts`: 모바일 확인 영수증으로는 실행 불가, 루트가 AI면 휴대폰 승인 불가, 인자 요약값이 바뀌면 거절
- Swift `CrossDeviceApprovalChecks`: 챌린지 검증, 기기명은 폰 자기 목록에서 가져옴, 같은 이름의 기기가 둘이면 경고

## B-6. 실기 시험 (1호, 3호, iPhone 13 Pro와 17 Pro, 2호)
1. **오늘 밤 재현.** 1호→3호 읽기 전용 질문을 보냅니다. 업데이트 화면이 나오지 않아야 합니다. 업데이트 화면을 일부러 띄우면 자동으로 건너뛰어지고 휴대폰 알림은 0건이어야 합니다. 읽을 수 없는 화면을 만들면 2분 안에 1호 영수증에 이유가 와야 합니다.
2. **착수 결재.** 1호→3호 Codex 코딩 업무(셸 명령 약 10개): 알림 1번, Face ID 1번이어야 합니다. 17 Pro에 15초 안에 알림이 오고, 상세에 1호·3호·프로젝트·요청 원문이 보여야 합니다. 1호 영수증은 running → completed로 바뀌어야 합니다.
3. **샌드박스.** 같은 업무 안의 `curl`과 `git push`는 실패해야 하고 휴대폰은 울리지 않아야 합니다(Codex 네트워크 차단 추정 확인).
4. **J 결재.** 1호가 3호에 "main에 push"를 요청합니다. 기기가 계산한 원격·브랜치·커밋 수가 보여야 합니다. "이번 한 번"만 있고 만료는 30분이어야 합니다. 1호 AI가 스스로 만든 요청이면 "그 기기에서"만 표시되어야 합니다.
5. **거절.** golden 대화창이면 "No(종료 아님)" 키가 눌리고, 신뢰 화면에서 "No, exit"는 걸러져야 합니다.
6. **화면 변경.** 3호에서 사람이 먼저 답하면 휴대폰 결정은 "아무것도 안 눌렀어요"가 되고 입력은 0회여야 합니다.
7. **재사용 공격.** 같은 서명 결정을 다시 보내거나, 17 Pro 승인 뒤 13 Pro에서 승인하면 실제 사용은 1번이어야 하고 13 Pro 카드는 15초 안에 정리되어야 합니다.
8. **오프라인.** 비행기 모드에서는 3호와 1호 영수증에서 대기로 보여야 합니다. 10분 뒤 만료되고 줄이 비어야 합니다. 다시 연결하면 "만료"로 보이고 재전송은 0건이어야 합니다.
9. **재시작.** 승인과 실행 사이에 3호 앱을 재시작하면 `unknown`이 되고 실행되지 않아야 합니다.
10. **현장 결재.** 휴대폰 없이 3호 Touch ID로 승인한 뒤 폰 결재함에 "처리됨"으로 보여야 합니다.
11. **셀룰러와 잠금 화면.** LTE에서 두 폰 모두 확인합니다. 잠금 화면에서는 탭 → 잠금 해제 → Face ID 순서여야 하고, 알림 자체에서는 승인할 수 없어야 합니다.
12. **2호.** OPS 수신이 켜진 뒤 1호가 깨우기 알림을 보내고, 폰은 2호의 서명을 검증해야 합니다. Windows Hello 현장 결재도 확인합니다. 2호가 보낸 쪽일 때는 영수증만 보이고 승인은 거절되어야 합니다.
13. **감사.** 업무번호 하나로 1호 발송 장부, 3호 OPS 장부, 결재 장부 행, 폰 기록이 이어져야 합니다.

## B-7. 확인하지 못한 것 〔추정〕
- 오늘 밤 멈춘 화면이 정확히 무엇이었는지(3호 로그와 화면을 보지 않았음).
- Codex workspace-write 모드의 네트워크 기본 차단, Claude auto 모드의 J 차단 수준, Claude/Codex PreToolUse 훅의 시간 제한.
- 워크룸 푸시가 OPS 작업자 세션에서도 실제로 울리는지(필터가 없다는 것만 확인함).
- `mobile-agent` 채널 권한(`agent.communicate`)을 가진 폰이 사장님 폰뿐인지 여부. 그래서 결재자 등록을 따로 두는 것을 필수로 했습니다.