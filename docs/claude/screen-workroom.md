# 화면 등록 워크룸 — Screen 등록으로 여는 이 Mac의 워크룸

> 2026-12-07 소유자 승인으로 새로 만든 주제 파일이다. 설계 원문은 「화면 등록으로 여는 워크룸 — 최종 설계」(2026-12-07,
> 1–8절)이고, 아래 「소유자 결정」이 설계와 다른 곳에서는 **결정이 이긴다**. 이 영역의 코드를 고치기 전에 이 파일을 먼저 읽는다.
> 새 결정·함정은 여기에 적고, CLAUDE.md에는 색인 한 줄과 절대 규칙 한 줄만 둔다.

## 무엇을 정했나

소유자 요청: 「맥화면 조작이나 권한이 같은데 같이쓰게만들어」. 같은 사람·같은 Mac인데 휴대폰에는 권한 경로가 둘이었다 —
「Mac 화면」 줄은 Screen 등록이 살아 있어 바로 열리고, 번들 포털의 워크룸 탭은 「이 작업 공간에 직접 연결된 Mac이 없습니다」였다.

- AgentsToZ Screen 등록을 워크룸 연결의 **유일한 신분**으로 쓰는 「화면 등록 워크룸(Screen-authorized direct Workroom)」을 만든다.
- 권한의 정본은 **Screen 키체인**이고, Mac 사이드카는 요청마다 codesign 확인된 Screen CLI에서 살아 있는 판정을 받는다(판정자, oracle).
- 화면은 새로 만들지 않는다 — 소유자가 본 **번들 포털의 워크룸 탭**이 그대로 화면이고, 포털의 기존 `RemoteControlRelayController`에
  **전송(transport)만** 네이티브 채널로 바꿔 끼운다. 포털 입장에서는 「릴레이 대신 네이티브가 실어 나르는 릴레이」다.
- 휴대폰에는 새 장기 비밀(bearer)을 두지 않는다. 연결은 이미 있는 Secure Enclave 기기 키의 Face ID(생체 전용) 서명으로 연다.
- Screen 해지·원격 차단·화면 제어 끄기는 epoch 상승으로 워크룸 세션도 끝낸다.
- 바뀌지 않는 것: Screen 휴대폰 프로토콜 v4·골든 벡터, `REMOTE_CONTROL_PROTOCOL_VERSION`(`agentstoz-local-v9`), 원격 DTO·`AiTerminalSummary`의
  키 집합, Supabase(스키마·Edge·RPC 전부), 릴레이 순번 규칙. 백그라운드 릴레이 읽기도 새로 생기지 않는다.
- 1단계(같은 Wi‑Fi, 사설 IPv4)만 만든다. 밖에서 쓰기(2a 사설망·2b 릴레이)는 1단계 실기 뒤 소유자가 다시 정한다.

이 결정으로 `docs/claude/remote-control.md`의 옛 금지(「Screen 등록으로 워크룸 권한을 만들지 않는다」)를 뒤집었다. 그 줄은 이제 이 파일을 가리킨다.

## 소유자 결정 (2026-12-07, 최종 — 설계와 다르면 이것이 이긴다)

1. 승인: `docs/claude/remote-control.md:171`을 뒤집는다. 새 규칙: Screen에 등록된 휴대폰은 **Screen 판정자 아래서만** 이 Mac의 워크룸을 열 수 있고,
   **그 Screen 등록보다 넓어지지 않는다**.
2. **설계에서 바뀜 — 자동 켬**: AgentsToZ Screen에 등록된 모든 휴대폰 행(이미 등록된 3대와 앞으로의 모든 등록)은 워크룸 접근이 **기본으로 켜져 있다**.
   켜기 위한 Mac 쪽 단계는 없다. 기기별 스위치는 **끄기 방식(opt-out)** 으로 만든다: 키체인 항목이 **꺼진 기기**를 기록한다
   (`workroom-devices-v1` = `{v:1, disabled:{<fp>:{disabledAt}}}` — 여기에 없는 기기는 켜짐). 끄기는 아무것도 묻지 않는다(쓰기에 실패하면 닫힌 쪽으로).
   끈 뒤 **다시 켜기**는 `ScreenAuthentication.raising`(생체 또는 Watch, 암호 불가) + `ScreenInputOrigin` 물리 클릭 게이트가 필요하다(설계의 「켜기」 조건 그대로).
   §4.1-7의 승인 창 문구는 「이 기기는 Face ID로 이 Mac의 워크룸(AI 작업)도 열 수 있습니다. Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 끌 수 있습니다」로 바꾼다
   (스위치가 실제로 있는 곳 — 아래 「설계에서 달라진 것(C2)」 ③).
   흐름 (가)에는 Mac 단계가 없다 — 휴대폰이 Face ID로 바로 워크룸을 연다. 흐름 (나): 새 등록은 켜진 채로 시작한다.
   `--workroom-host-statement`의 「켬 기기 0대」 거절은 「**켜진 휴대폰 행 = 0**」이 된다. 리스너는 켜진 휴대폰 행이 1개 이상일 때 돈다.
   휴대폰의 `not-enabled` 사유는 이제 **소유자가 끈 기기에만** 나오며, 문구는
   「Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다」다.
3. 범위는 기기별이다. 기본값 = 기존 SAS 승인 화면의 기본 범위. Mac 대화상자에서 넓힐 때 Touch ID(결정 12).
4. 세션: 유휴 60분, 절대 12시간. 휴대폰은 앱을 다시 실행한 뒤, 또는 백그라운드에 10분 이상 있었으면 Face ID를 다시 묻는다.
   - **한 번 인증으로 묶기(소유자 결정 2026-12-19, iPhone 13 Pro Max 실기)**: 같은 Mac에 Face ID를 한 번 하면 그 뒤 5분 동안
     그 Mac의 워크룸 열기와 「화면 보기」 연결은 다시 묻지 않는다(`FaceIDApprovalWindow.shared`). 경계: Face ID 시점부터 5분(사용해도
     늘지 않음), 같은 기기 키(= 같은 Mac 등록)만, 생체 승인만(암호로 연 승인은 담지 않음), 앱이 백그라운드로 가거나 폰이 잠기면 즉시 끝.
     재사용 전 로컬 탐침 서명으로 키가 아직 열리는지 확인하고, 실패하면 창을 닫고 Face ID를 다시 묻는다. 다른 Face ID(알림 등록·원격
     차단·커뮤니티·다른 기기 승인 준비)는 이 창을 쓰지 않는다. 검사: `tests/screen-workroom-ios-connector.test.ts`.
5. 휴대폰의 워크룸 Face ID는 **생체 전용**이다(기기 암호로 대신하지 않는다).
   - 예외(소유자 결정 2026-12-20): 사람이 홈 「기기 암호도 허용」을 Face ID로 켰고 그 Mac 등록이 「기기 암호 또는 생체 인증」(`userPresence`)이면
     워크룸 열기도 기기 암호를 받는다. 기본은 꺼짐이고 꺼짐은 이전과 똑같다(스위치는 넓히기만 한다). 「다른 기기 승인 준비」는 계속 생체 전용. 규칙: `docs/claude/remote-control.md` 「휴대폰 인증 방식」.
6. §4.4 멈춤/끝 표는 설계대로다. hold(입력 막기) = 읽기만. Mac 화면 잠금은 문(gate)으로 쓰지 않는다.
7. 해지된 기기가 시작한 터미널을 닫는다.
8. `pushReady`를 요구한다 = Screen을 켠 뒤 **원격 차단 폴링이 한 번 성공**했을 것(푸시 토큰이 있다는 것만으로는 아니다).
9. v1 제외: 화면 등록 세션에서 다른 Mac으로의 `terminal.device` 전달은 거절한다. OPS 기억 검토는 SAS 전용으로 남는다.
10. 1단계만(같은 Wi‑Fi, 사설 주소). 2a(사설망)는 1단계 실기 확인 뒤에 한다 — **지금 만들지 않는다**.
11. 우회 스위치는 두지 않는다.
12. Mac 대화상자에서 범위를 넓힐 때 Touch ID를 요구한다.
13. 커뮤니티로만 묶인 휴대폰(Screen 등록 없음)은 대상이 아니다.
14. Supabase 변경은 어떤 종류도 하지 않는다.

## 위협 모델

| 항목 | Screen 등록 | 워크룸 LAN(QR) | 워크룸 릴레이 | 화면 등록 워크룸 |
|---|---|---|---|---|
| 처음 등록 증거 | QR 120초 1회 + App Attest + SAS + Mac Touch ID/암호 | QR 1회 토큰 | 회원 로그인 + Mac에서 SAS | Screen 등록 그 자체(결정 2 — 기본 켜짐) |
| 연결마다 사람 확인 | Face ID(SE 키 1회 서명) | 없음 | 없음 | Face ID(생체 전용), 앱 재실행·백그라운드 10분 이상마다 |
| 휴대폰의 장기 비밀 | SE 기기 키(내보낼 수 없음) | 세션 토큰·증명 | 릴레이 세션 키 | **없음**(SE 기기 키 재사용, resumeToken은 네이티브 메모리만 — 1회용, 이어 열기마다 교체) |
| Mac의 이어 열기 상태 | — | — | — | `screen-workroom-resume.json`(0600, 살아 있는 세션이 있을 때만): resumeToken의 **SHA-256만**, 호스트 키·세션 카운터. 아래 「업데이트·재시작 뒤 이어 열기」 |
| 수명 | 무기한 | 유휴·절대 30일 | ≤30일(DB CHECK) | Mac 세션 유휴 60분·절대 12시간 |
| 권한 범위 | 화면 보기·조작 = Mac 사용자 전체 | grant 범위 | grant 범위 | grant 범위(기존 금지 범위 유지) |

- Screen 쪽 권한이 더 크다(화면 조작 = Mac 사용자 전체). 그래서 Screen 등록에서 워크룸 권한을 끌어내는 것은 **권한 상승이 아니다**.
  다만 Screen은 「사람이 볼 수 있는」 조건에서 쓰이고 워크룸 작업은 눈에 덜 띈다 — 아래 불변식이 그 차이를 메운다.
- **자동 켬(결정 2)의 대가**: Mac 암호로 승인된 등록(`approvePending`은 암호 허용)도 곧바로 워크룸 대상이다. 설계의 「기본 꺼짐」이 막던
  「소급 권한」을 소유자가 받아들였다. 남는 사람 확인은 휴대폰의 **생체 전용** Face ID(결정 5)와 Mac 쪽 표시(알림·대화상자 절·다른 휴대폰 알림)다.
  끈 기기를 **다시 켤 때만** Mac 앞의 생체/Watch + 물리 클릭이 필요하다 — Screen 원격 조작 중인 휴대폰이 스스로 켜지 못한다.
- 같은 Wi‑Fi의 다른 기기(중간자): `hostEph`가 Screen 서명 진술에 묶여 있어 사이에 끼어도 암호문만 나른다. Face ID 서명은 transcript에 묶여
  다른 연결에 재사용되지 않는다.
- 같은 사용자 권한의 Mac 악성코드: Screen CLI를 직접 불러 호스트 진술을 받을 수 있다. 그래도 휴대폰의 Face ID 서명 없이는 세션을 못 연다.
  사이드카 메모리를 읽는 수준의 침해는 범위 밖(이미 Mac 전체가 넘어간 상태)이며, Mac 밖으로 나가는 지속 권한은 새로 만들지 않는다.
- codesign 확인과 실행 사이(TOCTOU)는 `src/workroomViewerScreenIdentity.ts`와 같은 수준으로 받아들인다.
- **끄기 목록은 지우면 다시 켜진다(결정 2의 대가)**: `workroom-devices-v1`은 꺼진 기기만 적으므로, 항목이 지워지면(키체인 초기화, 같은 접근 그룹을 가진
  프로세스) 소유자가 끈 휴대폰이 모두 다시 켜진다. 그래서 세 항목(`workroom-devices-v1`·`workroom-epoch-v1`·`workroom-live-v1`)은 **Screen 앱의
  접근 그룹만** 쓸 수 있게 만들고, 읽기는 닫힌 쪽으로 실패한다(아래 「계약 (a)」 — 「없음」이 확인될 때만 「꺼진 기기 없음」). 그 접근 그룹으로 쓰는
  코드는 이미 Screen 자신이므로 범위 밖이다.
- **Mac이 보여 주는 기기 이름은 판정의 `name`뿐**이다(Screen 등록부의 표시 이름). claim의 `controllerName`은 휴대폰·포털이 스스로 붙인 말이라
  Mac 알림·대화상자에 쓰지 않는다 — 등록된 기기가 다른 기기 이름을 사칭하지 못한다.

## 불변식 (설계 §3.2, 결정 반영)

- **I1 상한**: 휴대폰이 받는 워크룸 권한 ⊆ 그 Mac의 Screen 등록이 **지금** 허락하는 것. Screen이 보기만(hold·`canControl=false`)이면 워크룸은 읽기만,
  Screen이 꺼짐·대기·시작 중·미실행이면 멈춤.
- **I2 끝**: Screen 해지·원격 차단(네 동작)·화면 제어 끄기·「워크룸에도 쓰기」 끄기는 워크룸 접근도 끝낸다(지연 상한은 아래 표).
- **I3 새 bearer 없음**: 휴대폰 디스크·포털 저장소에 워크룸 **연결을 여는** 장기 비밀을 두지 않는다. 포털의 화면 등록 봉인 저장소(`sealed-screen-direct`)는
  릴레이 금고와 같은 스냅샷을 둔다 — claim(sessionId·hostId·controllerId·호스트 공개키), 방향별 세션 키(내보낼 수 없는 CryptoKey), sessionToken,
  순번·영수증·보낼 대기열. 앱을 다시 실행한 뒤 rebind로 같은 세션을 잇는 데 필요하다. 그래도 이것만으로는 연결이 열리지 않는다: 채널은 Face ID 서명
  (`authorize`) 또는 네이티브 **메모리**의 resumeToken(`resume`)이 있어야 열리고, resumeToken은 포털에 건네지 않는다.
  워크룸을 열 때는 네이티브 생체 인증을 요청하기 전에 이 저장소가 내보낼 수 없는 AES-GCM 키를 받을 수 있는지 확인한다. 확인용 키는 한 트랜잭션 안에서 쓰고 지운다.
  브라우저가 키 저장을 거부하거나 2초 안에 완료를 확인할 수 없으면 기기의 저장 문제를 Mac 카드에 표시한다. 다음 탭에서 다시 확인한다.
- 등록한 휴대폰의 워크룸 설정에 재인증이 필요하면 해당 Mac의 「생체 인증으로 다시 확인」을 표시한다. 인증을 기다리는 동안 설정 읽기를 쉬고, 같은 Mac에서 인증을 마치면 현재 설정을 다시 읽는다.
- **I4 사람 확인은 사람만**: SAS·Touch ID·Face ID·동의를 에이전트·MCP·HTTP 경로가 대신하지 못한다. 자동 승인(`screen-bound`)은 Face ID로 서명된
  `H(controllerKey)`와 claim 키가 같을 때만이고, 그 코드 경로는 HTTP·MCP 라우트에서 닿지 않는다(정적 검사로 고정).
- **I5 기존 계약**: Screen v4·골든 벡터 무변경, `REMOTE_CONTROL_PROTOCOL_VERSION` 무변경, `AiTerminalSummary` 키 추가 없음, 릴레이 순번 재사용 없음,
  닫기 코드 1000/1001 = 세션 유지·1008 = 종료·1012 = 재시작(**세션 소멸** — LAN의 1012 「보존 종료」와 다르다, 다음 연결에 Face ID 한 번)·
  4012 = 재시작(**세션 보존** — 이어 열기 파일에 세션을 남긴 재시작, 다음 요청은 Face ID 없이 이어 열기. 2026-12-17).
- **I6 모르는 결과는 다시 보내지 않는다**: 새 전송은 기존 RPC 클라이언트와 **같은 모호 오류 형태**(`RELAY_CONNECTION_FAILED`·`RELAY_REQUEST_FAILED`)로
  실패를 올려서 컨트롤러의 「재전송 금지·영수증 조회」 경로를 그대로 탄다.
- **I7 호환**: 옛 휴대폰·옛 Mac·웹 포털의 기존 흐름은 한 줄도 달라지지 않는다. 새 기능은 휴대폰·AgentsToZ 앱·Screen 앱이 모두 새 버전일 때만 나타난다.
- **I8 OPS 기억 검토는 SAS 경로만**: 권한 `screen:`은 `startsWith('internet:')`를 통과하지 못해 `OPS_REVIEW_SAS_REQUIRED`로 남는다(코드 변경 없음, 검사로 고정).
- **I9 대상**: Screen 등록부의 휴대폰 행만. 커뮤니티 전용·Mac 컨트롤러는 제외(결정 13).
- **I10 판정의 정본**: Screen 키체인 + codesign 확인된 Screen 바이너리의 출력. `status.json`은 판단에 쓰지 않는다(`ScreenStatusFile.swift` 계약 유지).
  상태를 바꾸는 HTTP 라우트는 만들지 않는다.

## 멈춤·끝 표

판정 → 처분(설계 §4.4, 결정 6·7):

| 판정 | 처분 |
|---|---|
| `epoch` 변경 | **끝**: 모든 화면 등록 세션 종료(1008) |
| 그 기기 행 없음(해지) | **끝**: 그 기기 세션 종료 + grant 행 삭제 + 그 기기 세션이 시작한 터미널 닫기 |
| 그 기기 `workroom:false`(소유자가 끔) | **끝**: 그 기기 세션 종료(grant 행은 남김 — 다시 켜면 같은 범위) |
| `power` ≠ on(꺼짐·대기·시작 중), `screenRunning=false`, `pushReady=false`, CLI 실패·시간 초과 | **멈춤**: 세션 유지, 모든 요청을 `SCREEN_WORKROOM_PAUSED`로 거절, 포털은 사유 문구 |
| `held` 또는 `canControl=false` | **읽기만**: 목록·화면 읽기는 허용, 실행·입력·자동화는 거절 |

원격 차단·해지(설계 §4.6 (다)):

| 동작(어디서든) | Screen | 워크룸 | 상한 |
|---|---|---|---|
| 지금 끊기(endSession) | 세션 종료, epoch↑ (보는 세션이 없으면 우편함 알림의 대체 보유자로 처리 — 계약 (f)) | 모든 화면 등록 세션 끝 | Screen 30초 폴링 + 사이드카 15초 폴링 ≈ 45~50초. 실행 요청은 Screen 반영 뒤 ≤5초 캐시 |
| 이 기기 해지(revokeDevice·Mac에서 해지) | 행 삭제, epoch↑ | 끝 + grant 행 삭제 + 그 기기가 시작한 터미널 닫기 | 같음 |
| revokeConnected | 보유자 해지(없으면 대체 보유자) | 위와 같음 | 같음 |
| 화면 제어 전체 끄기(turnOff) | 꺼짐, epoch↑ | 끝 | 같음 |
| 「워크룸에도 쓰기」 끄기 | 변화 없음, epoch↑ | 모든 화면 등록 세션 끝(epoch), 그 기기 grant 행은 남김 | 같음 |
| Mac 앱 대화상자 「끊기」 | 변화 없음 | 그 세션 끝 | 즉시 |

- 해지된 기기의 뒷정리(grant 행 삭제·터미널 닫기)는 세션 처분과 **따로** 판정마다 돈다(`screenWorkroomRevokedDevices`). 해지는 epoch도 올리므로
  세션 처분만 보면 「epoch 변경 → 모두 끝」에서 멈춰 뒷정리가 영영 안 된다 — 그래서 뒷정리는 살아 있는 세션이 있든 없든(유휴·절대 만료로 이미 끝난
  세션이 연 터미널도) grant 행이나 터미널이 남은 기기 가운데 판정의 `devices`에 없는 기기마다 한다.
- 사람이 끈 것(turnOff·keepOn 해제)은 epoch가 올라 **끝**. 꺼진 상태 자체(재부팅·잠자기·Screen 종료·크래시)는 epoch가 그대로라 **멈춤** —
  Screen이 다시 켜져 원격 차단 확인을 한 번 마치면(`pushReady`) 풀리고, 그 사이 쌓인 해지가 먼저 적용된다.
- epoch는 Mac 전체 값이다 — Mac에서 화면 보기 세션을 끊어도 모든 휴대폰의 워크룸이 끝난다(보수적 선택, 기기별 epoch는 후속).
- 30일 만료는 없다. Screen 등록은 무기한, 「워크룸에도 쓰기」도 끌 때까지. 세션만 유휴 60분·절대 12시간에 끝나고 다음 연결은 Face ID 한 번.
- AgentsToZ 앱만 재설치·업데이트(사이드카 재시작, 소유자 결정 2026-12-17): 살아 있는 세션은 **유지**된다(닫기 4012) — 휴대폰의 다음 요청이 메모리에 든
  resumeToken으로 새 사이드카에 이어 열기하고 Face ID를 묻지 않는다. 세션 한도(유휴 60분·절대 12시간 — 첫 authorize 기준, 재시작이 늘리지 않음)와
  휴대폰 규칙(앱 재실행·백그라운드 10분 뒤 Face ID)은 그대로다. 이어 열기 상태를 쓰지 못했거나 읽지 못하면 예전대로 세션 소멸(닫기 1012) → 다음 요청에
  Face ID 한 번. Screen 신분이 같아 `hostId`·포털 금고·grant 행은 어느 쪽이든 유지.
- **휴대폰이 말하는 것**(포털, C8·C9 검토 뒤 2026-12-07, `screenWorkroomSessionNotice`): 멈춤(`REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED`)은
  「Mac의 화면 제어가 꺼져 있거나 원격 차단 확인 중이라 워크룸이 잠시 멈췄습니다」, 네이티브가 Mac에 닿지 못함(`RELAY_CONNECTION_FAILED`)은
  「지금 이 Mac에 닿지 않습니다. 워크룸은 Mac과 같은 Wi‑Fi에서만 열립니다」 — 그 Mac이 다시 답하면 배너가 사라진다. 생체 인증 다시 확인·Mac 재시작·끝은
  카드가 말하고 배너를 띄우지 않는다. 릴레이의 「Mac과 인터넷 상태」 문구는 이 연결에 쓰지 않는다. 문구는 Face ID만·iPhone만 지목하지 않는다(아이패드 mini는 Touch ID).
- **다른 Mac이 연결돼 있을 때의 카드(4048 감사 D17, 2026-12-08, `screenWorkroomNoticePlace`)**: Mac 재시작·끝·열기 실패 문구(`screenNotice`)를 그리던 곳은
  직접 연결이 하나도 없을 때의 안내 카드와, 선택된 Mac의 생체 인증 카드 둘뿐이었다. QR로 연결한 Mac이 함께 있으면 둘 다 화면에 없어, 재시작된 Mac의
  워크룸이 말없이 다른 Mac의 워크룸으로 바뀌고 다시 열 버튼도 없었다(앱의 「Mac 화면」 줄에서만 가능). 지금은 그 경우(`'own'`) 워크룸 탭이 그 Mac의
  카드를 따로 그린다(`remote-screen-workroom-notice-card`) — Mac 이름 · 문구, 같은 「워크룸 열기」 버튼(Face ID는 여전히 사람의 탭만), 「닫기」.
  배너는 여전히 띄우지 않는다. 한 번도 열지 않은 화면 등록 Mac은 다른 연결이 있으면 지금도 페이지에 카드가 없다(안내 카드를 대신하는 설계 그대로 —
  앱의 「워크룸」 줄로 연다). 검증: `tests/remote-control-screen-direct.test.ts`, `tests/remote-copy-states.e2e.mjs`의 `screen-workroom-states`(Mac 두 대).
- **컨트롤러의 대체 문구(검토 B3, 2026-12-07, `screenDirectStatusError`)**: 컨트롤러는 다리의 `RELAY_*` 코드를 버리고 상태에 「외부 원격제어 연결을
  처리하지 못했습니다.」만 남긴다. 열리기 전의 claim·첫 폴링이 실패하면 컨트롤러가 **스스로 `error`로** 옮기므로, 상태 이름(idle·claiming·…)으로 거르면
  그 줄이 페이지 오류를 ✕로 닫거나 탭을 바꾼 뒤에 다시 보였다. 지금은 **그 세션이 한 번이라도 열렸는지**(`state==='online'` 또는 `projectListReceived` —
  인증된 프로젝트 목록이 왔을 때 컨트롤러가 `online`과 함께 켜고 재설정 전까지 유지)로 가른다. 열리기 전이면 상태와 무관하게 그 줄을 쓰지 않는다 —
  여는 중 화면이나 「Mac 연결을 확인하지 못했습니다」가 대신 말한다. 휴대폰 DTO·상태에 키를 더하지 않았다(이미 있는 로컬 상태 필드만 읽는다).
  **남은 한계**: ① 한 번 열린 뒤(시퀀스 복구로 `connecting`→`error`가 되는 경우 포함) 다리 실패는 여전히 그 대체 문구가 상태 줄에 서 있을 수 있다 — 페이지
  자신의 오류(다음 폴링이 다시 보고, 휴대폰 말로)가 덮지만 ✕로 닫은 사이에는 보인다. ② 그 줄이 어느 `RELAY_*`였는지(닿지 못함·응답 이상·결과 모름)는
  컨트롤러가 코드를 버려서 모른다 — 그래서 「닿지 않습니다」로 바꾸지 않고 빼기만 한다. 근본 해결은 컨트롤러가 다리 코드를 상태에 남기는 것(로컬 상태
  변경, 후속). 고정: `tests/remote-control-screen-direct.test.ts`(실제 컨트롤러로 claim → status `RELAY_CONNECTION_FAILED` → refresh),
  `tests/remote-copy-states.e2e.mjs` `screen-workroom-states`(페이지 오류를 ✕로 닫은 뒤에도 대체 문구가 나오지 않음, 두 엔진).
- 로그인하지 않은(거절·재확인 중 포함) 포털의 1초 폴링은 화면 등록 Mac만 돈다(`screenDirectPollTargets`) — 로그아웃 뒤에도 남는 릴레이 컨트롤러가
  Supabase를 읽지 않게. OAuth 왕복에 봉인하는 QR도 릴레이 것만이다(`relayBootstrapsToSeal`): 화면 등록 페어링이 릴레이 페어링으로 되살아나 claim되지 않게.

## 업데이트·재시작 뒤 이어 열기 (소유자 결정 2026-12-17, 코드·테스트로 확인, 실기 미확인)

Face ID로 연 화면 등록 워크룸은 AgentsToZ 앱 업데이트·재시작(사이드카 재시작) 뒤에도 **Face ID 없이** 이어 열린다 — 그 세션의 한도가 아직 남아 있는 동안만.
정본은 `src/screenWorkroomResumeStore.ts`(저장소), `src/screenDirectRelayTransport.ts`(`snapshot`·`restoreSnapshot`·`onPersistable`),
`src/screenWorkroomListener.ts`(`bind`의 복원·`unbind`의 4012), 회귀 검사는 `tests/screen-workroom-restart-resume.test.ts`.

- **무엇을 어디에**: 앱 데이터 폴더의 `screen-workroom-resume.json` 하나(0600, 원자적 쓰기, 링크를 따라가지 않는 읽기 — `remote-control-host.json`과
  같은 보호). 화면 등록 에이전트의 호스트 레코드(릴레이 호스트 키·비밀, 세션별 순번·영수증 — 포털의 종단 간 세션 키가 그대로 맞도록)와 살아 있는 세션의
  sessionId·deviceFp·**그 세션을 연 macFp·epoch**·컨트롤러 키 해시·절대·유휴 기한·**이어 열기 검증값(resumeToken의 SHA-256)**. 살아 있는 세션이
  없으면 파일도 없다. 인터넷 원격의 금고·키체인과는 섞지 않는다(`onRecordChanged`는 화면 에이전트에 여전히 쓰이지 않고, 전용 `screenRecord`만 쓴다).
- **휴대폰에는 새 비밀이 없다**: resumeToken은 예전처럼 네이티브 메모리에만 있다(요구한 「내보낼 수 없는 저장소」보다 좁다 — 디스크·localStorage·포털
  어디에도 없음). 그래서 앱을 다시 실행하면 토큰이 사라지고 Face ID를 묻는 규칙이 그대로 지켜진다. Secure Enclave 기기 키 서명(Face ID)은 이어 열기에서
  부르지 않는다 — 연속성은 Face ID로 연 채널 안에서 받은 토큰으로, Mac 쪽은 같은 Screen 신분의 서명된 challenge(같은 `hostId`)로 증명한다.
- **1회용·교체**: Mac은 토큰을 받지 않고 검증값만 둔다. 이어 열기마다 새 토큰을 만들고 그 검증값을 `resumed`를 보내기 **전에** 파일에 쓴다 — 재시작한
  Mac이 휴대폰이 지금 쥔 토큰만 안다. 이미 쓴 토큰·위조 토큰은 `session-unknown`(다시 Face ID). 거절된 시도는 진짜 토큰을 쓰지 않는다.
- **한도는 원래 세션의 것**: 절대 12시간은 첫 authorize 기준, 유휴 60분은 재시작을 건너 이어진다(저장값은 분 단위 내림 — 최대 1분 일찍 끝날 뿐).
  재시작 사이에 넘었으면 복원 즉시 끝나고 파일에서 빠진다.
- **멈춤·끝 표는 모두 그대로**: 복원 직후 방금 읽은 판정을 바로 적용한다(`bind(macFp, outcome)` → `apply`). epoch 변경·기기 해지·`workroom:false`는 복원된
  세션도 끝낸다. 다른 Screen 신분(키 교체 — `macFp`·`hostId`가 다름)이면 파일을 통째로 지우고 아무것도 복원하지 않는다. Mac에서 끊은(endSession) 세션은
  그 순간 파일에서 빠진다. 재시작 중에도 Screen은 그 세션을 우편함 보유자 창 동안 계속 센다(재시작에서는 `workroom-closed` 알림을 쓰지 않는다).
- **닫기 코드**: 세션을 파일에 남긴 재시작은 **4012**(`restartKept`, 유지) — 휴대폰은 다음 요청에서 Bonjour로 새 포트를 찾아 이어 열기를 보낸다.
  남기지 못한 재시작(쓰기 실패·저장소 없음·살아 있는 세션 없음)은 예전 그대로 **1012**(소멸). LAN의 1012 의미는 바꾸지 않았다.
- **실패는 예전 동작으로(Face ID)**: 파일을 읽지 못하거나 모양이 다르거나 다른 신분의 것이면 지우고 새로 시작한다. 쓰기가 한 번이라도 실패하면 파일을
  지우고 그 프로세스 동안 더 쓰지 않는다(옛 검증값·재사용될 순번을 남기느니 없는 편이 낫다).
- **릴레이 순번**: 1024개 단위로 미리 예약하고 그 예약을 먼저 쓴다 — 복원된 릴레이는 쓰였을 수 있는 모든 번호 다음에서 시작한다. 대기 중 봉투(종단 간
  봉인)는 합계 1 MiB까지만 저장하고, 넘으면 빼고 저장한다(결과 모름 — 자동으로 다시 보내지 않는다).
- **위협 모델 메모**: 이 파일은 Mac 사용자 계정 권한으로 읽힌다(인터넷 원격 호스트 레코드와 같은 선택). 읽은 쪽이 얻는 것은 호스트 키와 검증값뿐이다 —
  검증값으로는 토큰을 만들 수 없고, 이어 열기는 같은 LAN에서 Screen이 서명한 challenge를 거친 채널 안에서만 받으며, 세션은 원래 한도와 판정에 묶여 있다.
  Mac 계정을 이미 가진 공격자는 Screen 등록 자체로 더 많은 것을 할 수 있으므로 새 권한은 아니다.
- **옛 버전과 섞일 때**: 옛 휴대폰은 4012를 「유지」로 읽어 같게 이어 열기를 시도한다. 옛 Mac(저장소 없음)은 예전처럼 1012. 포털 DTO는 바뀌지 않아
  `REMOTE_CONTROL_PROTOCOL_VERSION`은 그대로다.
- **확인 범위**: TS 회귀(재시작 뒤 이어 열기 성공, 절대·유휴 만료, `workroom:false`, 해지, epoch, 재사용·위조 토큰, 다른 신분·다른 hostId, 쓰기 실패·
  깨진 파일, 저장소 없음)와 TS·Swift 공용 벡터의 `close` 표. 실제 휴대폰·설치 앱의 업데이트로는 확인하지 않았다.

## 다른 기기에서 승인 (소유자 결정 2026-12-17, 코드·테스트로 확인, 실기 미확인)

소유자: 「Face ID가 필요할 때마다 다른 기기에서 할 수 있게 — 어차피 같은 사람의 얼굴이다.」 화면 등록 워크룸을 여는(다시 여는)
Face ID를 요청한 iPhone 대신 **소유자가 지정한 승인 기기**(iPhone 앱 또는 Mac Viewer)의 생체 인증으로 대신할 수 있다.

**위협 모델.** 요청 iPhone의 Screen 기기 키는 SE 생체 전용이라 Face ID 없이는 서명할 수 없다. 그래서 Mac이 받는 대안은 두 겹이다.
① **소지 증명**: 등록된 그 휴대폰만 가진 두 번째 SE 키(`.privateKeyUsage`만, `WhenUnlockedThisDeviceOnly`, 생체 없음)의 서명.
② **사람의 승인**: 지정 승인 기기의 새 생체 서명(기존 `workroomPeerApproval*` 장부, 90초·한 번 쓰는 challenge, nonce는 세션을 만드는 같은 임계 구역에서 한 번만 소비).
소지 키는 혼자서는 아무것도 열지 못하고, 승인도 등록 휴대폰의 소지 증명 없이는 아무것도 열지 못한다.

**한 번의 Face ID는 피할 수 없다(「다른 기기 승인 준비」).** 소지 키를 그 휴대폰의 Screen 등록에 묶는 것은 기존 기기 키의 Face ID 서명 하나뿐이다.
이것을 빼면 앱을 가진 누구나 아무 키나 「내 휴대폰의 소지 키」라고 내밀 수 있다(등록 휴대폰 사칭). 그래서 처음 한 번은 그 휴대폰에서 Face ID를 한다.

**메시지(봉인 채널, 사전 점검 통과 뒤에만).** 옛 Mac은 모르는 메시지에 1002로 닫는다 → 휴대폰은 「지원 안 함」(`peer-unsupported`)으로 읽고 카드는 예전 그대로다.

| 휴대폰 → Mac | Mac → 휴대폰 | 뜻 |
|---|---|---|
| `peer.query {possessionKeyHash\|null}` | `peer.info {approvers, enrolled}` 후 1000 | Face ID 없음. 버튼을 보일지 정한다 |
| `peer.enroll {deviceKey, possessionKey, sig}` | `peer.enrolled` 후 1000 | 기기 키가 `LP(peer enroll, screenFp, transcriptHash, hostId, SHA256(hostKey), deviceFp, SHA256(possessionKey))`에 서명. Screen 판정을 새로 읽은 뒤 저장 |
| `peer.authorize {possessionKey, controllerKey, mode, sessionId, sig}` | `peer.pending {expiresAt, approvers}` → `authorized` / `refused` | 소지 키가 `LP(peer authority, …, SHA256(controllerKey), mode, sessionId\|"")`에 서명. 승인 뒤 판정을 다시 읽고 소비하고 연다 |

거절 이유 추가: `peer-not-enrolled`·`peer-unavailable`(승인 기기 없음·인터넷 원격 꺼짐)·`peer-expired`. 브리지 실패 추가: `peer-cancelled`·`peer-unsupported`.
승인 기기의 challenge(`purpose: screen-workroom-open`, 도메인 `AgentsToZ Screen workroom open via peer v1`/`… approval v1`)는
Mac hostId·`controllerSessionId=`Screen hostId·`requesterDeviceId=`기기 지문·`requesterKeyFingerprint=`SHA256(소지 키)·
`workroomSessionId=`open id(`SHA256(LP(peer open id, hostId, runId, transcriptHash, mode, sessionId|""))` 앞 16바이트 UUID v8 — 리스너 실행마다 runId가 바뀌어 재시작이 대기 중 승인을 무효로 한다)·
승인 키 지문·권한 revision·nonce·만료·라벨 `화면 등록 워크룸 열기 · <기기 이름>`을 묶는다. 공용 벡터: `tests/fixtures/screen-workroom-direct-vectors.json`의 `peer`, `tests/fixtures/screen-workroom-peer-open-v1.json`.

**불변식.** 승인은 사람의 생체 서명만(I4 — 에이전트·MCP·HTTP 경로로 승인할 수 없다). 소지 키는 Mac 앱 데이터 `screen-workroom-possession.json`(Mac 신원별, 최대 16, Screen이 더 이상 나열하지 않는 기기는 판정마다 지운다).
기다리는 연결이 끝나면(닫힘·취소) challenge를 철회한다 — 레지스트리에 라벨이 없으면 장부 binding이 실패한다. 세션 한도(유휴 60분·절대 12시간)·폐기는 그대로.
승인 기기 목록(`screenApprovers`)은 인터넷 QR 원격의 `workroom-peer-approval.json`에 있으므로 **인터넷 원격이 켜져 있을 때만** 동작한다(꺼져 있으면 `approvers: false` — 버튼이 보이지 않는다).
기다리는 연결은 사전 인증 슬롯(최대 4) 하나를 90초 동안 쓴다.

**승인 앱의 능력 게이트·깨우기(리뷰 수정 2026-12-17).** 옛 승인 앱의 받은 편지함 파서는 모르는 purpose 행 하나에 편지함 전체를 거절했다
(재인증·에이전트 확인까지 막힘). 그래서 ① 평범한 `inbox`(릴레이 op·proxy·Mac 사이 forward)는 Screen 열기 challenge를 **싣지 않는다**.
새 앱은 Mac이 기능 `workroom-peer-approval-screen-v1`을 알릴 때 `inbox-screen`을 읽고(Mac Viewer는 먼저 `inbox-screen`, 거절되면 `inbox`),
그 읽기가 승인 키 지문을 `screenCapable`(최대 64, `workroom-peer-approval.json`)에 남긴다. 다이얼로그의 후보는 `screenEligible`만 보이고,
`updateScreenApprovers`는 능력 없는 지문을 거절하며, `screenOpen`·승인 기기 수도 능력 있는 기기만 센다. ② 새 파서는 모르는 purpose 행을
**건너뛰고**, 아는 purpose의 잘못된 행은 여전히 편지함 전체를 거절한다(`unknownPurposeRow`). ③ 승인되면 그룹의 **모든** nonce를 깨운다 —
리스너는 `signedGroup`이 돌려준 nonce를 들고 있다. ④ 리스너는 만료 2초 **전**(`SCREEN_WORKROOM_PEER_LATE_CHECK_MS`)에 한 번 더 상태를 보고,
그때도 승인이 아니면 만료 뒤에 최종 확인 후 `peer-expired`로 끝낸다. 휴대폰의 `openPeer`도 `peerEnroll`처럼 앱이 앞에 있을 때만 시작한다.

**화면.** 소유자는 인터넷 원격 다이얼로그의 「화면 제어로 등록한 기기의 워크룸 열기」에서 승인 기기를 고른다. 휴대폰 카드: 등록됨+승인 기기 있음 → 「다른 기기에서 승인」,
미등록 → 「다른 기기 승인 준비」(한 번의 Face ID), 기다리는 동안 「승인 요청 취소」. 만료·취소면 보통 카드로 돌아간다.
**실기 미확인**: 실제 iPhone에서 소지 키 생성·Keychain 저장·90초 대기 중 소켓 유지, 승인 기기(iPhone·Mac Viewer)의 실제 승인 흐름.

## 웹 포털 작업 공간에서 워크룸으로 가는 길 (2026-12-17, iPhone 17 Pro TestFlight 4583 실기 발견, 코드·테스트로 확인, 실기 미확인)

화면 등록 워크룸 브리지는 번들 페이지에만 깔린다(설계 §4.5). 현재 작업 공간이 https 웹 포털인 휴대폰은 Screen에 등록돼 있어도
「워크룸 열기」 카드가 없고 「직접 연결을 찾지 못했습니다」만 보였다. 이제 앱은 **https 웹 포털에만** `agentstozScreenAppWorkspace`
(`ScreenWorkroomAppWorkspace`)를 깐다: `available` → **불리언 하나**(커넥터의 `registered()`와 같은 필터 `isDirect` — 커뮤니티 임대 아님·
키가 그 Mac·기기 id 있음; Mac 이름·키·지문은 그 origin으로 나가지 않는다), `open` → 앱이 앞에 있을 때 **네이티브 알림 「앱 작업 공간으로 전환」**을
띄우고(요청한 페이지의 호스트와 열릴 앱 작업 공간의 포털·Supabase 호스트를 적는다), 사람이 「전환」을 눌러야 연결 설정의 「앱 작업 공간 열기」와 같은 전환
(`onOpenSaved(.bundled)`)을 한다. 문구는 `SCREEN_WORKROOM_APP_WORKSPACE_TEXT`(페이지)와 `ScreenWorkroomAppWorkspace.confirm*`(알림).

같은 길이 「Mac 화면」 시트에도 있다: 웹 포털이 작업 공간인 휴대폰에서 **QR로 등록한 Mac 행의 「워크룸」**(`webPortalScreenWorkroomOpener`)은 시트를
닫고 같은 확인 알림을 띄운다 — 페이지를 거치지 않고 지문도 넘기지 않는다.

**리뷰 수정(2026-12-17)**: ① 페이지 스크립트는 탭 없이도 `open`을 보낼 수 있으므로 `open`은 알림만 띄운다 — 전환은 사람의 「전환」뿐이다.
② 전환 대상은 **이 휴대폰에 이미 저장된 앱 작업 공간뿐**이다(`target(saved:)` — 사람이 받아들인 QR·링크로 생긴 것). 페이지는 백엔드를 고르지 못한다:
예전 `{action:'open', supabaseUrl, supabaseAnonKey}`는 거절되고 `open`은 문자열 하나다. 저장된 것이 없으면 「저장된 앱 작업 공간이 없습니다」로
Mac의 휴대폰 연결 QR을 「다른 연결 QR 스캔」으로 찍으라고 말한다(앱에 컴파일된 기본 Supabase 설정은 없다 — 번들 페이지의 설정은 QR이 준다).
연결도 Face ID도 자동으로 열지 않는다. 화면 등록 워크룸 브리지 자체는 여전히 번들 전용이다. 검사: `tests/screen-workroom-ios-connector.test.ts`
「the https web portal is shown the way…」, Swift `testTheWebPortalIsToldOneBooleanAndSwitchesToTheAppWorkspace`.

## 등록된 Mac에서 앱 작업 공간 받기 (소유자 목표 2026-12-17, 코드·테스트로 확인, 실기 미확인)

소유자: 「다른 등록 기기가 이미 있으면 휴대폰 연결 설정 때문에 Mac 앞에 가서 QR을 찍지 않게.」 실제 경우: 1호에 Screen 등록(워크룸 켜짐)된
iPhone 17 Pro(TestFlight 4583)가 https 웹 포털 작업 공간만 갖고 앱 작업 공간이 저장되지 않아, 위 절의 확인창이 「저장된 앱 작업 공간이 없습니다 →
Mac의 QR을 찍으세요」에서 멈췄다. 이제 그 알림에 **「등록된 Mac에서 설정 받기」** 버튼이 있다.

**고른 설계 — (a) Screen 등록이 신뢰 기준, 이 워크룸 채널로 받는다.** 앱 작업 공간에 필요한 것은 `BundledPortalConfig` 세 값(포털 origin·Supabase URL·
공개 anon/publishable 키)뿐이고 **모두 공개값**이다(휴대폰 연결 QR·「폰 연결 링크」와 같은 값, `pairingSupabaseConfig` 가드). 그래서 필요한 것은 비밀 보호가
아니라 **출처의 무결성**이다 — 페이지가 백엔드를 고르지 못하게. 화면 등록 워크룸 채널은 이미 휴대폰이 **자기 Screen 등록에 고정한 Mac 키**로 challenge를
검증한 뒤 그 transcript에서 채널 키를 뽑는다(`verifyChallenge` — Mac 공개 키는 네트워크에서 받지 않는다). 그 채널 안의 봉인 메시지는 그 Mac의 사이드카만
만들 수 있으므로 새 서명·새 키가 필요 없다. 페이지는 이 흐름을 시작하지 못하고(페이지의 `open`은 알림만 띄운다), 값을 주지도 받지도 않는다.

| 휴대폰 → Mac | Mac → 휴대폰 | 뜻 |
|---|---|---|
| `workspace.query {}` (precheck 통과 뒤 한 번, `peer.*`처럼 그 연결의 한 요청) | `workspace.info {workspace: {portalOrigin, supabaseUrl, anonKey} \| null}` 후 1000 | Face ID·서명·세션·페어링 없음 |

- **Mac**: `ScreenWorkroomHostOptions.appWorkspace` = api-server의 `screenWorkroomAppWorkspaceConfig()` — `desktopPairingSupabaseConfig()`(QR과 같은
  공개 키 가드)와 포털 origin(인터넷 호스트 레코드의 `controllerOrigin` → `suggestedInternetControllerOrigin()` → 공개 기본값). 리스너는 보내기 전에
  `parseScreenWorkroomAppWorkspace`로 한 번 더 거른다 — https·경로 없음, 키 20–1024자·`sb_publishable_` 또는 `role: anon` JWT(service_role·`sb_secret_`는
  보내지 않고 `null`). 읽기 실패·없음도 `null`. 연결 순서는 `prechecked → answering`(계약 `screenWorkroomConnectionNext`), precheck 전의 query는 1002.
- **휴대폰**: `ScreenWorkroomConnector.appWorkspace(preferring:)` — 등록된 Mac마다(누른 Mac 줄이 먼저) `prechecked` → query → info. 결과
  (`ScreenWorkroomAppWorkspace.FromMac`)는 첫 `found`가 이기고, 아니면 답한 Mac의 말(`none`·`unsupported`·`refused`)이 `unreachable`보다 앞선다.
  Swift 파서도 `BundledPortalConfig` 규칙 + JWT `role: anon`을 다시 본다. 받은 값은 **같은 확인창**(「앱 작업 공간으로 전환」, 이번에는 보낸 Mac 이름·포털·
  Supabase 호스트)으로 가고, 저장은 사람이 「전환」을 누른 뒤 그 페이지가 처음 열릴 때(`savedWorkspaces.commit`, QR과 같은 곳)다.
- **Face ID·「다른 기기에서 승인」을 넣지 않은 이유**: 이 흐름은 비밀을 옮기지 않고 아무 권한도 만들지 않는다 — 앱 작업 공간은 QR 없이도 누구나 같은
  공개값으로 만들 수 있는 「어느 Supabase 프로젝트를 볼지」일 뿐이고, 로그인·페어링·워크룸 열기는 각자의 기존 관문(로그인, SAS, Face ID/다른 기기 승인)을
  그대로 거친다. 생체 확인을 더해도 막는 공격이 없어 사람 확인은 **두 번의 탭**(가져오기·전환)이다. 인터넷 릴레이 페어링 등 비밀이 드는 연결은 이 흐름에
  **없다** — 필요하면 지금처럼 Mac의 QR+SAS(I4)다. 화면 등록 워크룸 자체는 로그인 없이 브리지로 열린다(위 「로그인하지 않은 포털의 1초 폴링」).
- **같은 Wi‑Fi 먼저, 밖에서는 웹 포털이 Screen 서명 진술을 운반 (2026-12-17 후속, 코드·테스트로 확인, 실기 미확인).** 소유자 답: 3호의 iPhone 17 Pro와
  1호는 **다른 네트워크**다. 그래서 버튼은 위 채널(같은 Wi‑Fi)을 먼저 시도하고, 등록된 Mac에 닿지 못하면(`unreachable`) 자동으로 원격 경로로 넘어간다.
  - **운반**: https 웹 포털 페이지가 이미 갖고 있는 **인증된 릴레이 세션**(그 페이지가 페어링한 Mac). 앱이 `callAsyncJavaScript`(page world, 25초)로
    `window.__agentstozScreenAppWorkspaceStatements(nonce)`를 부르면(`src/screenAppWorkspacePage.ts`, 앱 플래그가 있는 https 웹 포털에만 설치),
    페이지는 준비된 Mac마다(최대 8) 새 모바일 작업 `app-workspace.statement {nonce}`를 보내고 답을 JSON으로 돌려준다. **페이지·릴레이는 신뢰하지 않는다** —
    값을 고르거나 고칠 수 없다.
  - **서명**: Mac 사이드카(`src/screenAppWorkspaceHost.ts`)가 QR과 같은 공개값(`screenWorkroomAppWorkspaceConfig`)과 휴대폰 nonce를 codesign 확인된 Screen
    CLI `--workspace-statement`에 넘기고, Screen 신분(Secure Enclave)이 `LP("AgentsToZ Workroom app workspace statement v1", macFp, nonce, portalOrigin,
    supabaseUrl, anonKey, u64 issuedAt, u64 expiresAt)`에 서명한다(수명 ≤5분, issuedAt ±15초 — 연결에 묶이지 않고 nonce가 신선도를 정하므로 호스트 진술의 5초보다 넓다, 워크룸 켜진 휴대폰 행이 하나라도 있어야 함, 키는
    `sb_publishable_`·`role: anon` JWT만 — `sb_secret_`·service_role은 `malformed`로 거절). 답은 `{v:1, macFp, nonce, portalOrigin, supabaseUrl, anonKey,
    issuedAt, expiresAt, sig}` 또는 `{v:1, unavailable: no-workspace|no-enabled-phone|screen-outdated|screen-unavailable}`.
  - **검증(휴대폰 네이티브)**: `ScreenAppWorkspaceStatement.verify` — macFp가 **QR로 등록한 Mac**(`pinnedMacs()`)이고 그 고정 키의 지문과 같을 것, nonce가 이번
    탭의 32바이트 난수일 것(재생 불가), 시각이 ±30초 안, 값이 `BundledPortalConfig`+공개 키 규칙, P-256 서명이 고정 키로 맞을 것. 통과한 것만 **같은 「전환」
    확인창**(보낸 Mac 이름)으로 간다. 서명이 안 맞으면 「확인하지 못해 받지 않았습니다」(`unverified`).
  - **옛 버전**: 옛 Mac은 모르는 action을 엄격 검사로 거절(「모바일 작업 요청 형식이 올바르지 않습니다.」 → `olderHostRefused` → `older`), Screen에
    Info.plist 키 `AgentsToZWorkspaceStatement`(=1, `scripts/build-screen-app.ts`)가 없으면 **실행하지 않는다**(옛 Screen은 모르는 플래그에 메뉴 앱을 띄운다)
    → `screen-outdated`. 옛 웹 포털은 함수가 없어 `noAnswer`. 커뮤니티 기기 경유는 거절(`SCREEN_APP_WORKSPACE_COMMUNITY_REFUSAL` — 다른 Mac이 대신 답하게
    두지 않는다). 휴대폰 DTO·`REMOTE_CONTROL_PROTOCOL_VERSION`(v9)·Screen v4·Supabase는 바뀌지 않았다 — 새 것은 모바일 작업 action 이름 하나와 그 요청
    필드 `nonce`·결과 키 `appWorkspace`(push.identity와 같은 방식).
  - **사이드카 한도**(`ScreenAppWorkspaceHost`): Screen codesign·Info.plist 확인은 60초 재사용, 서명은 한 번에 하나·분당 6회 — 넘으면 `screen-unavailable`
    (대기·재시도 없음). 포털은 이 요청을 「누른 동작」(`pressed`)으로 보내지 않는다(페이지가 부를 수 있는 함수라서). 휴대폰이 특정 Mac 줄·카드를 눌러 시작했으면
    **그 Mac의 진술만** 받고(`acceptedMacs`), 누른 Mac이 없을 때만 QR로 등록한 아무 Mac이나 받는다.
  - **위협 모델 밖**: Screen CLI `--workspace-statement`는 같은 사용자로 도는 **어느 로컬 프로세스**에게나 서명한다(다른 CLI 항목과 같다) — 이 Mac의 사용자
    계정을 이미 가진 프로세스는 위협 모델 밖이고, 서명 대상은 공개값뿐이다.
  - **알림 문구**: 같은 Wi‑Fi에서 등록된 Mac이 직접 답한 것(`refused`·`unsupported`·`none`)이 페이지 답보다 앞선다(`fromMacFailureMessage(lan:remote:)`).
    QR 안내는 언제나 남는다.
  - **남는 것**: 웹 포털이 그 Mac과 페어링돼 있어야 한다(페어링 자체는 기존 SAS — 이 흐름은 비밀을 옮기지 않는다). 서명은 「그 Mac이 이 값을 말했다」만
    증명한다 — 사이드카가 고른 포털 origin을 Screen이 따로 확인하지는 않는다(공개값, 로그인·페어링 관문은 그대로).
- **옛 버전**: 옛 Mac은 모르는 메시지에 1002 → 휴대폰은 「오래된 버전」 안내와 QR. 옛 휴대폰은 query를 보내지 않는다. 같은 Wi‑Fi 경로는 휴대폰 DTO·
  `REMOTE_CONTROL_PROTOCOL_VERSION`·Screen v4·Supabase를 바꾸지 않았다(페이지 브리지에도 새 op 없음 — 네이티브 전용). 원격 경로는 위 항목.
- **검사**: `tests/screen-workroom-peer.test.ts` 「the app workspace from a registered Mac」(공용 벡터 직렬화, 공개값만 파싱, 연결 표, 실제 리스너로 query →
  info → 1000·세션 없음, 없음·의심 키·읽기 실패는 null, precheck 전은 1002), `tests/screen-workroom-ios-connector.test.ts`(버튼만 가져오고 페이지 처리기는
  못 함, 확인창을 거침, 커넥터에 생체·서명 없음), Swift `testWorkspaceMessages`·`testTheMissingWorkspaceCanComeFromTheRegisteredMac`.
  공용 벡터 `tests/fixtures/screen-workroom-direct-vectors.json`의 `workspace`(서명 없는 JSON). 원격 경로: `tests/screen-app-workspace-remote.test.ts`
  (공용 벡터 `workspace.statement*` — 테스트 키 0101…01로 서명, 값·nonce·시각·키 변조 거절, 사이드카의 capability 관문·거절 사유, action 정규화·커뮤니티
  거절·옛 Mac, 페이지 운반), Screen XCTest `testWorkspaceStatement*`(같은 벡터 바이트·서명, 공개값만·워크룸 켜진 휴대폰), Swift
  `testWorkspaceStatementOffTheMacsWiFi`·`testTheWorkspaceComesThroughThePageOffTheMacsWiFi`. 실기 절차: `mobile/ios/DEVICE-CHECKLIST.md`.

## 남는 위험과 미룬 것 (설계 §8)

- 해지 지연 최악 약 45~50초(Screen 30초 + 사이드카 15초 + 캐시 5초). 단축은 Screen→사이드카 직접 신호(후속).
- 원격 차단은 Screen이 켜짐/대기일 때만 적용된다(`ScreenPush.apply`) — 켜는 순간에는 `pushReady` 전까지 멈춘다(몇 초~30초).
- 1호의 원격 차단 준비 상태(푸시)는 확인되지 않았다 — 안 돼 있으면 워크룸이 계속 멈춘다(결정 8의 비용).
- 아이패드 mini가 Screen 등록부에서 휴대폰 행으로 잡히는지는 실기에서 확인해야 한다.
- 미룬 것: 2a·2b, 릴레이 30일 초과(스키마 변경), 커뮤니티 전용 휴대폰, 다른 Mac으로 터미널 전달, OPS 기억 검토의 Face ID 경로, 기기별 epoch,
  Screen→사이드카 즉시 신호, Windows(Screen 없음).

## 공용 프로토콜 (C3)

정본은 `src/screenWorkroomDirectProtocol.ts`(Mac·포털, WebCrypto)와 `mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomDirect.swift`
(휴대폰, CryptoKit)이고, 둘이 내야 하는 바이트는 `tests/fixtures/screen-workroom-direct-vectors.json`에 있다. 벡터는 **제3의 독립 구현**(node:crypto)으로
한 번 만들었고 저장소에 생성기를 두지 않는다 — **한쪽을 통과시키려고 벡터를 다시 만들지 않는다.** 라벨·필드·순서·인코딩을 바꾸면 TS·Swift·벡터를 함께 바꾸고
라벨의 `v1`을 올린다. 검사: `bun test tests/screen-workroom-direct-protocol.test.ts`, Swift는 `bun run test:ios`(`ScreenWorkroomDirectChecks`).
Screen 쪽(`native/screen-control`)은 AgentsToZCore를 가져오지 않으므로 서명 문자열을 **직접** 만들어야 한다 — 벡터의 `handshake.hostStatementBytes`·
`handshake.hostSig`·`cli.*`로 자기 테스트를 건다.

**인코딩**: 지문 = 64자 소문자 hex(65바이트 X9.63 점의 SHA-256, 점이 아니면 없음 — 푸시 골든 `256b1be3…`과 같은 함수). X25519 키·nonce·resumeToken·
pairingSecret = base64url 43자(32바이트). P-256 키 = base64url 87자(X9.63). 서명 = raw r‖s base64url 86자. base64url은 패딩 없는 정규형만.
시각 = 정수 밀리초. origin = `ws://<사설 IPv4>:<1024–65535>`(경로·이름·IPv6·TLS 없음). WebSocket 경로는 `/screen-workroom/v1` 하나.
LP(…) = 필드마다 `u32be(길이) ‖ 바이트`, 라벨이 첫 필드(Screen의 `LengthPrefixed`와 같은 모양).

| 이름 | 바이트 |
|---|---|
| hostId | SHA-256(LP(`AgentsToZ Workroom direct host id v1`, macFp 32바이트))의 앞 16바이트, `b[6]=(b[6]&0x0f)\|0x80`, `b[8]=(b[8]&0x3f)\|0x80`, UUID 표기(버전 8) |
| 호스트 서술(Screen 신분이 서명) | LP(`AgentsToZ Workroom direct host v1`, clientEph, nonce, hostEph, utf8(hostId), SHA-256(hostKey X9.63), utf8(origin), u64be(issuedAt), u64be(expiresAt)) |
| 대화 해시 | SHA-256(LP(`AgentsToZ Workroom direct transcript v1`, screenFp 32바이트, clientEph, nonce, hostEph, utf8(hostId), hostKey 65바이트, utf8(origin), u64be(issuedAt), u64be(expiresAt), sig 64바이트)) |
| 채널 키 | X25519 공유값(전부 0이면 거절) → HKDF-SHA256(salt = nonce, info = LP(`AgentsToZ Workroom direct channel v1`, 대화 해시), 64바이트): 앞 32 = 휴대폰→Mac, 뒤 32 = Mac→휴대폰 |
| 권한(휴대폰 Face ID 키가 서명) | LP(`AgentsToZ Workroom direct authority v1`, screenFp, 대화 해시, utf8(hostId), SHA-256(hostKey), SHA-256(controllerKey), utf8(mode), utf8(sessionId 또는 "")) |
| 프레임 | u64be(counter) ‖ AES-256-GCM(평문) ‖ 태그 16. nonce = 0x00000000 ‖ u64be(counter), AAD = 8바이트 머리. 방향마다 0부터, 받는 쪽은 **바로 다음 counter만** 받는다 — 재사용·되감기·건너뛰기·태그 불일치·크기 초과는 채널을 영구히 닫는다. 마지막 counter는 0xFFFFFFFF, 평문 최대 2 MiB |

서명은 모두 ECDSA P-256/SHA-256, raw r‖s. Swift 채널은 **클래스**다(값 복사가 보내기 counter를 복사해 같은 nonce로 두 번 봉인하는 것을 막는다).

**메시지**(키 집합은 정확히 이것, 모르는 키는 거절. 순서는 직렬화의 정본 순서):

- 평문 — `hello` {type, v:1, screenFp, clientEph, nonce} 휴대폰→Mac · `challenge` {type, v:1, hostEph, hostId, hostKey, origin, issuedAt, expiresAt, sig}
  Mac→휴대폰 · `unavailable` {type, v:1, reason ∈ screen-outdated·screen-not-running·busy} — 서명 없는 힌트라 휴대폰은 Mac의 말로 보이지 않는다.
- 봉인 — `precheck` {type, deviceFp} · `precheck.result` {type, ok, reason}(ok면 null 또는 held, 아니면 held를 뺀 9개) ·
  `authorize` {type, deviceKey, controllerKey, mode, sessionId, sig}(new면 sessionId null, rebind면 UUID) ·
  `authorized` {type, mode, pairing, sessionId, resumeToken, policy}(new: pairing {hostId, pairingId, pairingSecret, hostPublicKey, expiresAt(정규 UTC ISO)}·sessionId null,
  rebind: pairing null·sessionId) · `resume` {type, deviceFp, sessionId, resumeToken} · `resumed` {type, sessionId, resumeToken, policy} ·
  `refused` {type, reason ∈ precheck 거절 9개 + authority-invalid·session-unknown} · `ended` {type, reason ∈ epoch-changed·not-registered·not-enabled·
  idle-expired·absolute-expired·ended-at-mac·replaced} · `rpc` {type, id(1–2^53−1), method ∈ claim·status·send·receive·ack·revoke, params} ·
  `rpc.result` {type, id, ok, result} 또는 {type, id, ok:false, error:{code}}(code는 `REMOTE_CONTROL_*`·`RELAY_*`만).
  2026-12-17 추가: `workspace.query` {type} 휴대폰→Mac(precheck 뒤) · `workspace.info` {type, workspace: {portalOrigin, supabaseUrl, anonKey} 또는 null}
  Mac→휴대폰 후 1000(위 「등록된 Mac에서 앱 작업 공간 받기」).
- policy = {readOnly, idleMs(1–3600000), absoluteMs(1–43200000)}. type 문자열은 모두 `screen-workroom.` 접두(`screen-workroom.precheck.result` 등).

**양쪽의 검사**: 휴대폰은 Face ID 전에 `verifyChallenge` — Mac 공개 키는 **자기 Screen 등록 기록에서만**(네트워크에서 받지 않는다), 지문 = hello의 screenFp,
origin = 자기가 건 주소, hostId = 그 Mac의 값, 시각은 ±30초 여유 안, 서명은 이 연결의 nonce·임시 키 위. Mac은 `verifyAuthorize` — 장치 키의 지문 =
precheck의 deviceFp(상수 시간 비교), 컨트롤러 키가 올바른 점, 권한 서명 검증. 판정자의 행 조회(`workroom:true`)는 그 뒤 호출자 몫이다.

**닫기 코드**: 1000·1001과 그 밖 = 유지(다시 붙기), 1008 = 끝, 1012 = 재시작(세션 소멸, 다음에 Face ID 한 번), 4012 = 재시작(세션 보존, 다음 요청은
Face ID 없이 이어 열기 — `SCREEN_WORKROOM_DIRECT_CLOSE.restartKept`·Swift `Close.restartKept`, 공용 벡터 `close` 표). 옛 휴대폰은 1008·1012가 아닌
코드를 모두 「유지」로 읽으므로 4012에서도 같게 이어 열기를 시도한다. `authorized`·`resumed` 전의 닫기는 「세션이
만들어지지 않았다」는 뜻뿐이다. Mac은 `ended`(`replaced` 포함 — 옛 세션은 끝났다)를 보낸 뒤 언제나 **1008**로 닫는다. 휴대폰은 봉인된 `ended`를 받았으면
닫기 코드와 상관없이 그 세션을 끝으로 본다(`screenWorkroomDirectSessionFate`·Swift `sessionFate(ended:closeCode:)`).

**한도**: 서술 수명 ≤60초, Screen CLI의 issuedAt 허용 ±5초, 휴대폰 시계 여유 30초, 페어링 2분·1회, 유휴 60분·절대 12시간(사이드카 재시작을 건너도 같은
시계 — 저장된 유휴 기한은 분 단위로 내림해 최대 1분 일찍 끝날 뿐 늦게 끝나지 않는다), 백그라운드 10분 뒤 Face ID, 이어 열기 파일의 세션 ≤16·방향별 대기 봉투 ≤256(합계
1 MiB 넘으면 봉투는 빼고 저장), 릴레이 순번 1024개 단위 선예약,
인증 전 연결 45초·동시 4개·출처당 분당 10회, 평문 핸드셰이크 4096바이트, `receive` 최대 100행.

**Face ID보다 늦은 인증 전 연결 (2026-12-08)**: Face ID 창이 떠 있는 동안 휴대폰은 소켓을 읽지 않으므로 Mac의 45초 닫기를 볼 수 없다(`socket.closed`는
휴대폰 자신의 close만 세운다). 그래서 휴대폰은 **연결의 나이**(`task.resume()` 직전부터)로 판단한다: 30초 미만이면 그 연결에 서명하고, 아니면 승인을 쓰지
않은 채 **한 번** 같은 주소로 다시 건다(`ScreenWorkroomConnector.signable`, 규칙은 AgentsToZCore `ScreenWorkroomBridge.ApprovedOpen`). 새 연결은 고정된
Mac 키로 challenge를 다시 검증하고, **같은 hostId·hostKey**(같은 사이드카 실행 — 재시작이면 Face ID 다시)여야 하며, precheck를 새로 통과해야 한다
(Mac의 답 `not-enabled` 등은 그대로 보여 준다). 서명은 Face ID 통과 뒤 30초 안에 새 transcript 위에 **한 번**만 만든다 — `FaceIDApprovedSigner`는 바꾸지
않았다(한 승인 = 한 서명). 백그라운드로 가면 버린다 — 곧바로 돌아와도 마찬가지다(진입 횟수를 알림을 받는 즉시 세고, 승인 때의 값과 다르면 서명하지 않으며, 그 사이 실패한 재연결도 「취소」로 말한다). authorize를 보낸 뒤에는 다시 걸거나 다시 보내지 않는다. Mac·45초·프로토콜·OpenFailure 집합은 그대로다.
Mac의 인증 전 타이머는 같은 연결의 요청 대기열에서 상태를 확인한다. 만료 전에 도착한 인증이 먼저 완료됐으면 열린 연결로 계속 진행한다.
만료 뒤 도착한 인증 요청은 연결 종료 뒤 처리되므로 기기 권한을 만들지 않는다.

## 계약 (스트림 사이, `src/screenWorkroomDirectContracts.ts`)

**(a) Screen CLI** — codesign 확인된 Screen 바이너리를 1.5초 제한·출력 64 KiB로 부른다. capability: Info.plist `AgentsToZWorkroomDirect` = 정수 `1`
(`plutil -extract … raw`가 `1`). 없거나 더 크면 판정 없음(`screen-outdated`).

- `--workroom-verdict`: stdin 정확히 `{"v":1}` → stdout `{v:1, macFp, epoch, screenRunning, power ∈ on·waiting·starting·off, pushReady, held, canControl,
  devices:[{fp, workroom, name}]}`. devices는 **휴대폰 행만**(Mac 컨트롤러·커뮤니티 전용 제외), 최대 64, 중복 없음. `workroom`은 `workroom-devices-v1`의
  `disabled`에 없으면 true. `screenRunning`은 `workroom-live-v1`의 pid가 같은 시작 시각·부팅 id로 살아 있을 때만. 비밀·주소는 싣지 않는다.
  `name`은 Mac이 그 행에 보여 주는 이름(`RegisteredDevice.displayName` — 별명, 없으면 등록 이름, `alias(from:)`처럼 공백 정리)이고, Screen의 표시 규칙
  (`RegistrationInvite.isShowableName`: NFC·64바이트·32자, 제어·서식(방향·폭 없음)·사용자 정의·구분 문자 없음)을 못 지나면 「등록된 기기」. 파서도 같은
  규칙을 본다(배정 안 된 코드 포인트만 통과시켜, Screen 쪽 유니코드가 더 새것이어도 판정 전체가 깨지지 않게). 사이드카가 Screen 등록 기기 이름을
  보여 줄 곳(알림·대화상자 절)은 **이 값만** 쓴다 — claim의 `controllerName`은 쓰지 않는다.
- **항목 읽기는 닫힌 쪽으로 실패한다**: `workroom-devices-v1`에서 「꺼진 기기 없음」은 errSecItemNotFound일 때**만**이다. `workroom-epoch-v1`의 없음 = epoch 0,
  `workroom-live-v1`의 없음 = `screenRunning:false`. 그 밖의 키체인 오류, 해독 실패, 모르는 `v`·키, 등록부를 읽지 못함은 모두 **판정 없이 0 아닌 종료**
  (판정자의 `exit` → 세션 멈춤, precheck `busy`). 읽지 못한 목록 대신 비거나 일부인 `devices`를 내지 않는다 — 빈 목록은 모든 기기를 해지한 것이 된다.
  `no-enabled-phone`도 같은 읽기로 센다.
- **끄기 쓰기 실패는 CLI에 보이게 닫는다**: 「워크룸에도 쓰기」 끄기를 써서 다시 읽어 확인하지 못하면 스위치는 켜진 채 오류를 보이고(거짓 「꺼짐」 금지),
  Screen이 **화면 제어 전체를 끈다**(turnOff — epoch↑·live `power:'off'`, CLI에는 끝 + 멈춤). 그 쓰기도 실패하면 Screen 프로세스를 끝낸다(live의 pid가 죽어
  `screenRunning:false` → 멈춤). 어느 경우에도 CLI가 보는 그 기기는 「열림」이 아니다. 문구 예: 「‘워크룸에도 쓰기’를 끄지 못해 화면 제어를 껐습니다」.
- `--workroom-host-statement`: stdin `{v:1, clientEph, nonce, hostEph, hostId, hostKeyHash, origin, issuedAt, expiresAt}`(hostKeyHash = 릴레이 호스트 키
  X9.63의 SHA-256 base64url) → 종료 0 + `{v:1, macFp, sig}` 또는 종료 3 + `{v:1, refused}`(refused ∈ no-identity·clock·lifetime·origin-not-local·
  no-enabled-phone·malformed). 그 밖의 종료는 실패. 신분이 없으면 **만들지 않고** no-identity. origin의 주소가 이 Mac의 인터페이스에 없으면 origin-not-local.
  켜진 휴대폰 행이 0이면 no-enabled-phone(결정 2). 서명 출력의 `macFp`는 리스너가 묶인 Mac(판정의 `macFp`)과 같아야 한다 — 다르면 그 연결에 쓰지 않는다.

**(b) 번들 포털 브리지** `agentstozScreenWorkroom`(`WKScriptMessageHandlerWithReply`, 번들 origin `agentstoz-app://portal`에만). 문서 시작 스크립트가
`window.__agentstozScreenWorkroomV1 = true`를 둔다 — 옛 앱에는 둘 다 없다. 요청은 `{v:1, op}`:

- `list` → `{v:1, ok:true, macs:[{macFp, name, discovery ∈ workroom·screen-only·not-found}]}`(최대 16). 이름·지문은 이 경로로만 페이지에 간다.
- `open` {macFp, controllerKey(페이지가 WebCrypto로 만든 키의 공개 반쪽), mode, sessionId} → `{v:1, ok:true, connectionId, mode, pairing, sessionId, policy}`
  (`authorized`에서 **resumeToken을 뺀 것** — 토큰은 네이티브 메모리에만) 또는 `{v:1, ok:false, reason}`(reason = 거절 11개 + face-id-cancelled·
  face-id-unavailable·mac-unverified·not-advertised·mac-unavailable·unreachable). Face ID는 `open`에서만 뜬다.
- `rpc` {connectionId, id, method, params} → `{v:1, ok:true, result}` 또는 `{v:1, ok:false, error:{code}}`. 코드: `RELAY_CONNECTION_FAILED`(안 보냄, 다시
  보내도 됨) · `RELAY_REQUEST_FAILED`(보냈고 결과 모름 — **다시 보내지 않고** 영수증만) · `REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH`(안 보냄, Face ID가
  필요 — 포털은 rebind로 `open`을 부르는 버튼) · `REMOTE_CONTROL_SESSION_NOT_FOUND`(1012·session-unknown) · `REMOTE_CONTROL_SESSION_REVOKED`(1008·ended) ·
  `REMOTE_CONTROL_SCREEN_WORKROOM_BRIDGE_INVALID`(네이티브가 요청을 읽지 못함), 그 밖은 Mac의 `rpc.result` 코드 그대로.
- `close` {connectionId} → `{v:1, ok:true}`. connectionId는 `[A-Za-z0-9_-]{16,64}`.

**(c) 두 번째 에이전트** — `CreateRemoteControlInternetAgentOptions`에 `ownerPrefix`('internet'|'screen')·`approval`('sas'|'screen-bound')·`persist`(boolean)를
더한다. 생략하면 지금 그대로(`internet`·`sas`·`true`). 화면 등록 에이전트는 `{ownerPrefix:'screen', approval:'screen-bound', persist:false}`만:
터미널 소유자 `screen:<sessionId>`·권한 `screen:<deviceFp>`(OPS 기억 검토 문은 `internet:`만이라 SAS 전용 유지), `approveSession`(SAS)은 항상 거절하고
메모리 릴레이의 claim 안에서 컨트롤러 키 해시가 리스너가 묶은 `controllerKeyHash`와 같을 때만 승인(HTTP·MCP 경로 없음), 호스트 키는 메모리에만.

리스너 → 메모리 릴레이 묶음(`ScreenWorkroomSessionBinding`)은 두 갈래다:
- `new` `{pairingId, deviceFp, controllerKeyHash, expiresAt}` — 2분 안에 1회, 그 해시의 컨트롤러 키로만 claim(상수 시간 비교). claim이 세션을 만들고,
  claim 결과(`sessionId`)가 채널을 그대로 지나가므로 **휴대폰 네이티브는 거기서 sessionId를 배워** 나중에 resume·rebind한다. `authorized{new}`의
  resumeToken은 claim 순간부터 그 세션의 것이고, claim 전에는 아무 세션의 것도 아니다.
- `rebind` `{sessionId, deviceFp, controllerKeyHash}` — pairing·claim 없음. `screenWorkroomCheckRebind`가 통과하면 그 연결을 살아 있는 세션에 붙인다
  (포털은 릴레이 세션의 키·순번·영수증을 그대로 쓴다).
- 묶인 뒤(그리고 resume 뒤) 그 연결의 RPC는 묶인 `hostId`·`sessionId`만 부를 수 있다 — 다른 세션 id는 `REMOTE_CONTROL_SESSION_NOT_FOUND`.
  `claim`은 `new` 연결에서 한 번만.

**한 연결의 순서**(`screenWorkroomConnectionNext`·`…Answered`, Mac이 받는 메시지 기준): `hello` → (Mac이 `challenge`, 또는 `unavailable` 후 닫기) →
`precheck`(`authorize` 전에는 **필수**, `resume` 전에는 선택, 한 번만) → `authorize` 또는 `resume` **둘 중 하나를 한 번** → Mac이 `authorized`·`resumed`를
보내면 열림, `refused`면 닫힘 → 그 뒤 `rpc`만. 리스너는 `screenFp`가 자기가 묶인 Mac(판정의 `macFp`)이 아닌 `hello`를 **CLI를 부르기 전에** 버린다.
precheck 거절은 답한 뒤 닫는다. 표에 없는 메시지는 연결만 닫고(1002) 어느 세션도 건드리지 않는다(붙어 있던 세션은 resume을 위해 남는다).

**rebind·resume 받기**(`screenWorkroomCheckRebind`·`screenWorkroomCheckResume`, 리스너의 세션 기록 `ScreenWorkroomSessionRecord`):
- 둘 다 먼저 판정을 다시 본다(`screenWorkroomDisposition`) — 끝이면 세션을 끝내고 `ended` 후 1008. 멈춤이면 resume은 받고 RPC가 `SCREEN_WORKROOM_PAUSED`로
  거절된다(rebind는 앞선 precheck가 이미 거절한다).
- rebind(Face ID 서명됨): 세션이 살아 있고(끝나지 않음·유휴·절대 기한 안), **같은 기기**이며, 컨트롤러 키 해시가 그 세션이 **처음 claim한 키**와 상수 시간으로
  같을 때만. 아니면 모두 `session-unknown`(누구 세션인지 알려 주지 않는다 — 기기 A가 기기 B의 세션을 잇거나 그 대기열을 받지 못한다).
- resume(Face ID 없음): `deviceFp`·`sessionId`가 그 세션의 것이고 토큰이 **지금의** resumeToken과 상수 시간으로 같을 때만. 아니면 `session-unknown`.
- resumeToken은 1회용이다: `authorized`·`resumed`를 보내기 **전에** 새 값으로 바꾸고, 세션이 끝나면(어떤 `ended`·1008이든) 없앤다. 회전된 토큰을 못 받은
  휴대폰은 resume이 거절되고 Face ID rebind로 같은 세션을 잇는다.
- 절대 12시간은 **처음 authorize**부터 센다. rebind·resume은 늘리지 않는다 — 보내는 policy의 `absoluteMs`는 남은 시간이다(`screenWorkroomPolicyFor`).

**(d) 판정 → 처분** — 판정 결과는 `verdict` 또는 `unavailable`(not-installed·signature·capability-missing·capability-newer·timeout·exit·malformed).
순서는 계약 파일의 순수 함수에 **한 번만** 정의한다 — C4(판정자)와 C6(리스너)이 각자 다시 쓰지 않는다.
- **세션 처분**(`screenWorkroomDisposition`): unavailable → 멈춤(capability-missing·malformed는 `screen-outdated`, capability-newer는 `agentstoz-outdated`,
  나머지 `oracle-unavailable`) — **unavailable은 끝내지 않는다**. 판정이면 ⓪ `macFp`가 세션을 연 Mac과 다름(Screen 신분 교체) → 모두 끝 ① 그 기기 행 없음 →
  그 기기 끝 ② `workroom:false` → 그 기기 끝 ③ epoch가 다름 → 모두 끝(해지도 epoch를 올리므로 해지된 기기의 세션은 ①의 사유를 먼저 듣는다)
  ④ `screenRunning:false` → `screen-not-running`(낡은 live 항목도 power off라서 이것이 먼저), power → `screen-off`·`screen-waiting`·`screen-starting`,
  `pushReady:false` → `safety-not-ready` ⑤ `held`·`canControl:false` → 읽기만, 아니면 열림. 휴대폰이 듣는 `ended` 사유는 `screenWorkroomEndedReasonFor`
  (⓪은 `not-registered` — 새 신분에는 옛 등록이 없다).
- **해지 뒷정리**(`screenWorkroomRevokedDevices`, 결정 7): 판정마다(unavailable에는 하지 않는다) 「알려진 기기」 = grant 저장소의 기기 ∪ 리스너가 아직
  터미널을 추적하는 세션들의 기기 가운데 `devices`에 없는 것마다 grant 행을 지우고, 그 기기가 가졌던 **모든** 세션(살아 있든 끝났든)에 대해
  `closeStartedBy(screen:<sessionId>)`. 리스너는 `sessionId → deviceFp`를 그 세션의 터미널이 하나라도 열려 있는 동안 세션이 끝난 뒤에도 기억한다.
  꺼진 기기(`workroom:false`)는 해지가 아니다(grant 유지).
- **precheck 답**(`screenWorkroomPrecheckAnswer`): unavailable → screen-outdated(capability·malformed)·busy(timeout·exit)·screen-not-running(not-installed·signature)
  → 다른 Mac의 판정이거나 행 없음 → not-registered → 꺼짐 → not-enabled → `screenRunning:false` → screen-not-running → power → `pushReady:false` →
  safety-not-ready → 리스너가 가득 → busy → `held`·`canControl:false` → ok + held. (옛 `SCREEN_WORKROOM_PRECHECK_ORDER` 상수는 이 순서와 달라 없앴다.)
- `capability-newer`(Screen이 이 AgentsToZ보다 새것)도 휴대폰에는 닫힌 집합의 `screen-outdated`로 간다. 그래서 휴대폰의 `screen-outdated` 문구는 한 앱을
  지목하지 않는다(「Mac의 아젠투지와 화면 제어 앱 버전이 맞지 않습니다. Mac에서 두 앱을 모두 최신으로 업데이트해 주세요」). Mac 쪽 표시는 둘을 구분한다.

**(e) Bonjour** `_atzworkroom._tcp` `local.` — 인스턴스 `az-wr-` + macFp 앞 12자, TXT는 정확히 `{v:"1", a:"<사설 IPv4>[,…]", p:"<포트>"}`(주소 1–4개,
중복 없음). 리스너는 켜진 휴대폰 행이 1개 이상일 때만 광고한다. 광고는 힌트일 뿐 — 어느 Mac인지는 서명된 challenge가 증명한다.

**(f) Screen 우편함 — 세션 알림**(사이드카 C6이 쓰고 Screen의 `ScreenWorkroomNote`가 읽는다, 순수 함수 `screenWorkroomNoteDue`·
`serializeScreenWorkroomNote`·`screenWorkroomNoteFileName`). Screen은 이 알림이 말하는 세션을 원격 차단의 **대체 보유자**로 **메모리에만** 둔다 —
Screen이 「켜 둔 채 끝내기」·크래시·업데이트(devid 설치)로 다시 시작해도 사이드카와 워크룸 세션은 남아(멈춤 → `pushReady` 뒤 이어짐) 새 Screen은
아무것도 모른다. 그래서 사이드카가 **세션이 있는 동안 다시 알린다**:
- 내용은 정확히 `{"version":1,"kind":"workroom-opened","deviceFp":"<64 hex>","openedAt":<Unix ms>,"at":<Unix ms>}`, 끝나면 `kind`만 `workroom-closed`인
  같은 모양(256바이트 이하, 다른 키 없음, 0 < `openedAt` ≤ `at`). `openedAt` = 그 세션의 **처음 authorize**(`ScreenWorkroomSessionRecord.authorizedAt`) —
  기기와 함께 세션을 가리키고, 원격 명령은 이 시각과 비교한다(다시 알린 `at`이 아니다 — Screen이 꺼져 있는 동안 보낸 「지금 끊기」도 그 세션에 닿는다).
  `at` = 이 알림을 쓴 시각.
- `workroom-opened`를 쓰는 때: 모든 authorize(claim)·rebind·resume, 그 세션의 처분이 멈춤 ↔ 열림/읽기만으로 바뀔 때(Screen이 멈췄거나 새 프로세스로
  돌아옴 — 멈춘 동안 쓴 알림은 우편함에서 다음 Screen을 기다린다), 그리고 멈춤이든 아니든 **마지막 알림 뒤 10분**(`SCREEN_WORKROOM_NOTE_REFRESH_MS`)마다.
  `workroom-closed`는 세션이 끝날 때(어떤 `ended`·1008·유휴·절대 만료든) **한 번**. 끝내는 판정 자체는 따로 쓰지 않는다.
- 세션마다 **읽히지 않은 알림은 하나만**: 다음 알림을 쓰기 전에 그 세션의 앞 알림이 아직 있으면 지운다. 이름 `<13자리 at>-<kind>-<8hex>.json`, 임시 파일 → rename.
- Screen은 한 세션을 **마지막 알림 뒤 70분**(`SCREEN_WORKROOM_NOTE_HOLDER_WINDOW_MS` = 유휴 60분 + 여유 10분 — 놓친 다시 알림·잠자기)·**연 뒤 12시간** 안에서만
  센다(12시간이 아니다 — 사이드카가 더 말하지 않는 세션은 「지금 연결된 기기」가 아니다). `workroom-closed`를 받으면 바로 놓는다.

**설계에서 달라진 것(C3)**: challenge에 epoch를 싣지 않는다(평문이라 의미 없음 — epoch는 판정자만 본다). resume·resumed·refused·ended·unavailable 메시지를
더했다. CLI 거절은 종료 3 + `{v:1, refused}` 모양이고 capability 값은 정수 1이다. 출처당 제한은 분당 10회. 계약은 프로토콜 파일 옆의
`src/screenWorkroomDirectContracts.ts`에 둔다(포털이 (b)를 가져가도 프로토콜 파일이 커지지 않게).

**C3 검토 뒤 고친 것(2026-12-07)**: ① 해지 뒷정리를 세션 처분에서 떼어 판정마다 돌게 했다(옛 순서에서는 해지가 올린 epoch에 걸려 grant 삭제·터미널 닫기가
닿지 않았다). ② 끄기 목록·epoch·live 읽기를 닫힌 쪽 실패로 정했다(「없음」 확인만 기본값, 그 밖은 0 아닌 종료). 끄기 쓰기 실패는 화면 제어 끄기 → 프로세스 종료로
CLI에 보이게 닫는다. ③ rebind·resume 받기 규칙과 한 연결의 순서를 계약에 넣었다(같은 기기·처음 claim한 키·남은 절대 시간·1회용 토큰). ④ 판정의 기기 행에
Screen 등록 표시 이름 `name`을 더했다(설계는 「이름 없음」이었다 — Mac 표시에 믿을 수 있는 이름이 따로 없었다). 공용 벡터에서는 `cli.verdictOutput`만 바뀌었다
(암호 바이트는 그대로). ⑤ precheck 순서를 순수 함수로 한 번만 정의했다. ⑥ Screen 신분 교체(`macFp` 변경)를 처분 ⓪으로 넣었다. ⑦ `replaced`도 1008로 닫고,
받은 `ended`가 닫기 코드보다 앞선다.

## Screen 앱 쪽 (C2)

정본은 `native/screen-control/Sources/ScreenHost/ScreenWorkroom.swift`(항목·CLI·우편함 형식)와 `ScreenService.swift`의
「Screen-registered Workroom」 절(스위치·epoch·live·대체 보유자), `ScreenPush.swift`(pushReady·우편함 읽기·원격 차단)다. 우편함 알림의 형식·쓰는 때는 계약 (f).

**세 항목**(Screen 접근 그룹, 쓰기는 모두 써서 다시 읽어 확인한다):
- `workroom-devices-v1` = `{"v":1,"disabled":{"<64 hex>":{"disabledAt":<Unix ms>}}}`(키 정렬, 최대 256행). 쓸 때마다 등록부에 없는 행은 지우고,
  해지하면 그 기기 행도 지운다 — 같은 휴대폰을 다시 등록하면 켜진 채 시작한다(결정 2). 해지 때 목록을 못 쓰면 행이 남아 다시 등록해도 꺼진 채다(닫힌 쪽).
  읽히지만 **해독되지 않는** 목록(손상, 더 새 Screen이 쓴 값 뒤의 되돌림 설치)은 스위치가 「확인하지 못함」이고, 그 끄기는 **등록된 모든 휴대폰을 끈 목록**으로
  바꿔 쓴다(닫힌 쪽, 「저장된 ‘워크룸에도 쓰기’ 목록을 읽을 수 없어 모든 기기의…껐습니다」 — 화면 제어는 켜진 채). 다시 켜기(생체·Watch 뒤)는 그 기기만 켜고
  나머지는 끈 목록으로 바꾼다. 키체인을 읽지 못하는 것(잠김 등)은 해독 실패가 아니다 — 그때 끄기는 전처럼 화면 제어를 끈다.
- `workroom-epoch-v1` = `{"v":1,"epoch":<0…2^53−1>}`. 읽지 못하는 값 위로 0부터 다시 세지 않는다. 읽히지만 해독되지 않는 값은 올릴 때 **지금의 Unix ms**로
  바꿔 쓴다 — 어떤 카운터나 앞선 바꿔 쓰기와도 다르므로 세션은 여전히 끝나고(사이드카는 같음만 비교한다) 화면 제어는 막히지 않는다(해독 못 하는 동안 CLI는
  0 아닌 종료라 워크룸은 이미 멈춰 있다). 키체인을 읽거나 쓰지 못할 때만 「먼저 올릴 것」으로 남는다.
- `workroom-live-v1` = `{"v":1,"bootId":"<kern.bootsessionuuid>","pid":<n>,"processStart":<µs, kinfo p_starttime>,"power":"on|waiting|starting|off",
  "pushReady":<bool>,"inputMonitor":"ready|held|unavailable"}`. `held` = Mac 앞의 「직접 하기」·「보기만」(ScreenMacHold, 세션을 넘어 유지) 또는 보호된
  입력 보류, `unavailable` = 이 Mac의 입력 보호를 돌릴 수 없음(손쉬운 사용·입력 모니터링 권한 없음) → 판정의 `held`/`canControl`이 여기서 나온다.
  CLI는 같은 부팅 id·pid·시작 시각의 프로세스가 살아 있을 때만 이 항목을 믿는다(좀비 제외). 앱 시작 때 꺼짐으로 한 번 쓰고, 바뀔 때마다,
  그리고 10초마다 저장된 값을 다시 읽어 다르면 다시 쓴다.

**epoch를 올리는 곳**: Mac의 「연결 끊기」(Screen 세션이 없어도), 화면 제어를 끄는 모든 길(`stop(releasingKeepOn: true)` — 메뉴의 끄기·「끄고 끝내기」·
휴대폰의 끄기·원격 전체 끄기·저장 실패로 인한 끄기), 해지, 적용된 원격 차단마다(`ScreenPush.apply`가 `applied`일 때), 「워크룸에도 쓰기」 끄기.
올리지 않는 곳: 켜기, 「켜 둔 채 끝내기」와 밖에서 온 종료(멈춤 — live의 pid가 죽는다), 휴대폰이 스스로 Screen 세션을 끝낼 때.
올리지 못하면 켜져 있던 화면 제어를 끄고(live `off` → 사이드카는 멈춤), 다음 켜기는 epoch부터 올린다 — 그것도 실패하면 켜지 않는다
(「워크룸 연결을 끝냈다는 기록을 저장하지 못했습니다…」). 이 「먼저 올릴 것」 표식은 메모리에만 있다(아래 남는 위험).

**live 쓰기 실패(계약 (a))**: 무언가를 빼앗는 변화(`on`에서 다른 값으로, `pushReady` true→false, `ready`에서 다른 값으로)를 쓰지 못하면
켜져 있을 때는 화면 제어를 끄고(「워크룸에 알릴 화면 제어 상태를 저장하지 못해…」), 꺼진 상태도 쓰지 못하면 Screen 프로세스를 끝낸다(`exit(1)` —
저장된 항목의 pid가 죽어 `screenRunning:false`). 넓히는 변화는 실패해도 그대로 둔다(저장된 쪽이 더 좁다).

**pushReady(결정 8)**: 이번에 켠 뒤의 원격 차단 폴링 라운드가 릴레이에서 답을 받았고 그 라운드에 휴대폰이 1대 이상일 때만 true. 실패한 라운드,
`waiting(noNetwork)`, 꺼짐이면 false가 되고 다음에 답을 받은 라운드에서 돌아온다. 앞선 켜기의 늦은 라운드는 세지 않는다. 푸시 엔드포인트가 없는 빌드
(`AgentsToZScreenPushURL` 없음)는 답을 묻지 않으므로 **언제나 false**다 — 그런 Screen에서는 워크룸이 계속 멈춘다.

**「워크룸에도 쓰기」 스위치**: 「Mac 연결」 창(상태 창) 「고급 › iPhone·iPad 직접 등록 · QR」의 기기 행마다(`WorkroomSwitchRow`). 끄기는 아무것도 묻지 않고(어디서
눌러도), 다시 켜기는 `HardwareButton`의 클릭 판정(`ScreenInputOrigin`, 원격 데스크톱·Screen 자신의 주입·접근성 동작 거절)을 먼저 보고 그다음
`ScreenAuthentication.raising`(생체 또는 Watch, 암호 없음)을 묻는다. 끄기를 써서 확인하지 못하면 스위치는 켜진 채 오류를 보이고 화면 제어를 끈다
(「‘워크룸에도 쓰기’를 끄지 못해 화면 제어를 껐습니다…」). 휴대폰 등록 승인 창(SAS)에는 결정 2의 문구가 늘 보인다.

**권한을 줄이는 버튼의 접근성 식별자(자동화 0단계, 2026-12-08)**: 에이전트가 버튼 순번이 아니라 이름으로 누르도록 줄이는 버튼에만
`accessibilityIdentifier`를 붙였다(4006의 행 버튼은 이름이 'missing value'라 순번밖에 없었다). 값은 `ScreenReducingControl`(ScreenHost)과
`ScreenSessionBarAction.reducingAccessibilityIdentifier`가 정본이다 — 메뉴·상태 창 「끄기」(`agentstoz.screen.reduce.menu.off`·`status.off`),
「연결 끊기」(`menu.disconnect`·`status.disconnect`, 휴대폰 세션), 「이전 직접 등록 관리」의 다른 Mac 세션 「끊기」(`menu.mac-disconnect`·
`status.mac-disconnect` — `button(_:)`을 타므로 `ControllerSectionAction.disconnect.raises`가 false여야 일반 버튼이다), 행의 「워크룸에도 쓰기」 끄기(`workroom-off.<판정 fp 앞 8자>`), 세션 바 「원격 입력 멈추기」·
「보기만」·「끊기」(`session-bar.hold`·`view-only`·`end`). **권한을 올리는 컨트롤(켜기·다시 켜기·다시 넘기기·QR·승인·켜 두기·네트워크 승인·중계·
커뮤니티 확인·등록·해지)에는 붙이지 않는다** — 게이트(`HardwareButton`·`ScreenInputOrigin`·OS 인증)는 그대로다. 위임 끄기·켜 두기 끄기·자체 중계 끄기·
네트워크 지우기·등록 해지(다른 Mac 「삭제」 포함)는 줄이는 쪽이어도 식별자가 없다(설계 3절이 1단계에서 뺀 동사). 승인 창의 「거절」(`ScreenApp.swift`의 등록
승인, `ControllerPairingWindow`)도 붙이지 않았다 — 설계 3절 REDUCE 표에 없고, 사람이 마주한 승인 창에 답하는 버튼이라 에이전트 몫이 아니다.
**0단계 「끄기」는 `turnOff`(→ `stop`)라 휴대폰이 「해제」로 걸어 둔 커뮤니티 기기 거절(`remotelyRefusedEnrollments`)도 지운다** — 그것을 남기는
변형은 1단계 `--local off`의 몫이다(설계 비평 #4). `tests/screen-workroom-reducing-ax-ids.test.ts`가
두 목록을 소스에 고정하고 `ScreenReducingControlTests`가 값을 고정한다(`bun run test:screen-control`·`test:ios`가 돌린다). 누르는 법은 `mobile/ios/DEVICE-CHECKLIST.md` 「Mac 화면 — 에이전트가
권한 줄이기를 누르는 법」. 메뉴 막대 항목의 식별자가 NSMenuItem까지 가는지는 실기 미확인이라 절차는 상태 창과 세션 바만 쓴다.

**「휴대폰 워크룸 세션」 우편함**(사이드카 C6이 쓴다, 형식·쓰는 때는 위 계약 (f)): 워크룸 알림과 **같은 폴더** `<appData>/workroom-push/push-outbox/`에
알림 하나씩(`deviceFp`는 판정의 `devices[].fp`). 이름 규칙은 기존 넘김 파일과 같다(`.json`, 점으로 시작하지 않음, 96바이트 이하). Screen은 켜져 있는 동안
30초 라운드마다, **원격 차단 폴링보다 먼저** 한 번에 두 종류를 읽는다(`WeeklyUsageOutbox.takeWorkroom`): 세션 알림(열림·닫힘)은 라운드당 16개, 워크룸 알림은
기존 예산만큼(나머지는 남겨 둔다), 둘 다 아니면 지운다. 쓰기 전에 지우고, 지우지 못한 파일은 쓰지 않는다. 한 번에 읽은 알림은 `at` 순서로, 같은 시각이면
열림을 닫힘보다 먼저 적용한다(`ScreenWorkroomNote.inOrder` — 두 라운드 사이에 열렸다 닫힌 세션이 남지 않게). 옛 Screen은 읽지 못해 지운다(무해).
- 받아들이는 것: 이 Mac에 등록돼 있고 「워크룸에도 쓰기」가 꺼지지 않은 휴대폰, `at`이 70분 안·2분 이내의 미래, `openedAt`이 12시간 안·마지막 epoch 상승 이후
  (epoch 전에 열린 세션은 그 뒤에 쓴 알림이어도 이미 끝났다).
- (a) **세션이 막 열렸을 때만**(`openedAt`이 120초 안) 다른 등록 휴대폰에 kind-1 `connected`로 알린다 — Screen 연결과 같은 합치기 키(`1:<기기>`)라 같은 기기는
  120초에 한 번. 다시 알림·resume·새 Screen 프로세스가 받은 알림은 새 연결이 아니다.
- (b) 원격 차단의 **대체 보유자**(`ScreenWorkroomHolders`, 메모리에만, 최대 32세션): (기기, `openedAt`)마다 마지막 알림의 `at`을 두고, 지금 셀 수 있는 세션 가운데
  **가장 나중에 열린 것**이 보유자다(다시 알림은 더 새 세션이 아니다). 기기가 등록에서 빠졌거나 꺼졌으면 세지 않는다. Screen 세션이 없을 때
  `RemoteStopDecision`의 세션 자리에 (기기, `openedAt`)이 들어가 `지금 끊기` → epoch↑, `revokeConnected` → 그 기기 해지(+epoch↑). 그 세션이 열리기 전에 보낸
  명령은 `superseded`. epoch가 오르면 모두 지운다.

**설계에서 달라진 것(C2)**: ① 우편함 파일은 기존 워크룸 알림 형식을 따라 `version` 키를 쓰고, 한 번의 읽기로 두 종류를 나눈다(서로의 파일을 지우지 않게).
② `--workroom-host-statement`는 입력의 `hostId`가 이 Mac 신분의 hostId와 다르면 `malformed`로 거절한다(다른 신분의 hostId에 서명하지 않는다).
③ 스위치는 상태 창의 「고급 › iPhone·iPad 직접 등록 · QR」 휴대폰 행에 있다. 결정 2의 처음 문구는 「화면 제어 › 컨트롤러」를 가리켰지만 그것은
소유자의 말이 아니라 설계 요약의 바꿔 쓴 말이었고, Screen 앱의 「컨트롤러」 절은 「이전 직접 등록 관리」 아래 **Mac 컨트롤러용**이라 문구를 따라간 사람은
끄거나 다시 켤 곳을 찾지 못했다. 2026-12-07 phone wave 2 후속에서 **문구를 실제 위치로 바꿨다**(승인 창 줄, 휴대폰의 `not-enabled` 사유, Mac 앱의
「화면 등록으로 연결된 기기」 절 — 셋 다 「…고급 › iPhone·iPad 직접 등록 · QR…」). `tests/screen-workroom-screen-app.test.ts`가 위치 이름과 문구를 함께 지킨다.
**검토 B1(2026-12-07)**: 그 경로는 아직 틀린 창으로 이끌었다. Screen에는 「화면 제어」라는 이름의 곳이 없고, 메뉴 막대에도 「고급 › iPhone·iPad 직접 등록 · QR…」
버튼이 있는데 그것은 스위치가 없는 QR 창(「Mac 화면 기기 등록」)을 연다. 스위치는 메뉴 「Mac 연결 열기…」가 여는 **「Mac 연결」 창**(`PanelWindows.showStatus`)의
접힌 「고급」 › 「iPhone·iPad 직접 등록 · QR」 휴대폰 행에 있다. 그래서 세 문구와 이 문서는 창부터 부르는 한 경로
「Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」」를 쓴다. 테스트는 창 제목(`show(id: "status", title: "Mac 연결")`)·두 DisclosureGroup·그 안의 `WorkroomSwitchRow`를 문구와 함께 고정한다.
**휴대폰 연결 한 단계(2026-12-21)**: 휴대폰·태블릿을 **연결(등록)**하는 QR은 이제 메뉴 막대 화면 아이콘의 첫 단계
「휴대폰·태블릿 연결 (QR)…」와 「Mac 연결」 창의 「고급」 위 같은 이름의 버튼이 연다(같은 `PanelWindows.showRegistration()`, 원격 허용이
켜져 있고 연결 중인 기기가 없을 때만 눌림). 메뉴의 「고급 › iPhone·iPad 직접 등록 · QR…」는 호환용으로 남는다. 휴대폰 문구가 QR을
가리킬 때는 `CommunityApprovalGuide.qrAction`·`ScreenCommunityRefusal.macQRPlace`(「메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」」)
한 문구를 쓴다. 위의 「워크룸에도 쓰기」 스위치·「등록 해지」 경로는 바뀌지 않았다(기기 행은 그대로 「고급」 안). `tests/ios-screen-route.test.ts`가 고정한다.

**C2 검토 뒤 고친 것(2026-12-07)**: ① 대체 보유자가 Screen 재시작에 사라지고(새 프로세스는 「아무것도 할 것 없음」) 세션이 끝난 뒤에도 12시간 남던 것을
계약 (f)로 고쳤다 — 사이드카가 세션이 있는 동안 다시 알리고(10분마다·멈춤↔열림·authorize·rebind·resume), 끝나면 `workroom-closed`, Screen은 마지막 알림
뒤 70분만 센다. 알림에 `openedAt`을 더해 다시 알림이 그 세션 시작 뒤에 보낸 명령을 `superseded`로 만들지 않는다. ② 해독되지 않는 epoch·끄기 목록이 화면
제어를 영영 막던 것을 고쳤다(위 「세 항목」 — 쓰기 실패와 해독 실패를 나눈다).

**남는 위험(C2)**: epoch를 올리지 못한 표식은 메모리에만 있어 Screen이 그 사이 죽으면 잊힌다(다시 켤 때 epoch가 그대로라 끝났어야 할 세션이 이어질 수 있다 —
키체인 쓰기가 실패하는 드문 경우). 대체 보유자도 메모리에만 있다 — 새 Screen 프로세스는 사이드카의 다음 알림(Screen이 멈춘 것을 본 순간, 늦어도 10분)까지
보유자가 없고, 그 사이 적용된 「지금 끊기」·「연결된 기기 해지」는 「아무것도 할 것 없음」이다(`revokeDevice`는 그대로 된다). 또 새 프로세스는 앞 프로세스가 epoch를
올린 시각을 모른다 — 그 전에 열린 세션의 읽히지 않은 알림은 사이드카의 `workroom-closed`(epoch를 본 사이드카가 세션을 끝낼 때)가 올 때까지 센다. 사이드카가
닫힘을 쓰지 못하고 죽으면 그 세션도 함께 사라지지만(호스트 키가 메모리 전용) Screen은 마지막 알림 뒤 70분까지 그 기기를 보유자로 볼 수 있다.
원격 차단 폴링은 휴대폰 16대까지만 묻는다(기존 상한).
검증: `bun run test:screen-control`(`ScreenWorkroomItemTests`·`ScreenWorkroomCLITests`·`ScreenWorkroomHostTests`, 공용 벡터의 `cli.*`·`handshake.*`),
`bun test tests/screen-workroom-screen-app.test.ts`(플래그·capability·문구·우편함 형식 정적 검사), `bun test tests/screen-workroom-mailbox.test.ts`(계약 (f)).

## 어디에 있나 (설계 커밋 순서)

| # | 내용 | 파일 |
|---|---|---|
| C1 | 이 결정 문서화 | 이 파일, `docs/claude/remote-control.md`(옛 금지 뒤집기), `CLAUDE.md`(색인·절대 규칙) |
| C2 | Screen: 키체인(`workroom-devices-v1`·`workroom-epoch-v1`·`workroom-live-v1`), 기기별 끄기 스위치, epoch·live 쓰기, `pushReady`, CLI 2개, capability `AgentsToZWorkroomDirect`, `workroom-opened` → kind-1 푸시·대체 보유자, 승인 창 문구 | `native/screen-control/Sources/ScreenHost/`, `AgentsToZScreen/main.swift`, `scripts/build-screen-app.ts` |
| C3 | 공용 프로토콜·암호(TS·Swift) + 공용 벡터 | `src/screenWorkroomDirectProtocol.ts`, `src/screenWorkroomDirectContracts.ts`, `mobile/ios/AgentsToZCore/Sources/AgentsToZCore/ScreenWorkroomDirect.swift`, `tests/fixtures/screen-workroom-direct-vectors.json` |
| C4 | 판정자(주입 실행기·가짜 CLI) | `src/screenWorkroomOracle.ts` |
| C5 | 에이전트 매개변수화(`ownerPrefix`·`approval`·`persist`) + 메모리 전송 | `src/remoteControlInternetAgent.ts`, `src/screenDirectRelayTransport.ts` |
| C6 | 리스너·발견, api-server의 `screen:` 분기·grant 저장소·자동화 문·해지 처리·터미널 닫기·전달 거절·우편함 쓰기(계약 (f) — 열림·다시 알림·닫힘)·Mac 로컬 라우트 | `src/screenWorkroomListener.ts`, `src/screenWorkroomGrantStore.ts`, `api-server.ts`, `src/aiTerminalService.ts`, `src-tauri/src/lib.rs` |
| C7 | Mac 대화상자 절(연결 기기·끊기·범위) + 알림 | `QrRemoteControlDialog` 계열 |
| C8 | 포털: 새 전송·키 주입·분리 금고·연결 분기·문구 | `src/remoteControlScreenDirectTransport.ts`, `src/remoteControlRelayController.ts`, `src/remoteControlScreenDirectVault.ts`, `src/remote-control-portal-main.tsx`, `src/remoteControlScreenText.ts` |
| C9 | iOS: Connector, 번들 전용 브리지, Mac 줄 「워크룸」 버튼, Bonjour 항목, 원격 차단 문구, `approve(policy:)` | `mobile/ios/App/ScreenWorkroomConnector.swift`, `LANWorkroomView.swift`, `ScreenMacsSection.swift`, `Info.plist`, `ScreenRemoteStopMenu.swift`, `Viewer.swift` |
| C10 | 테스터 장부(자리 있는 기존 검사에 접기)·페르소나 제안 | `.agentstoz/maintainer.json` |

실기(설계 §6.2, 아이폰 13 Pro Max 기준)는 `mobile/ios/DEVICE-CHECKLIST.md`의 새 절에 적는다. 끝나기 전에는 「실기 미확인」으로 보고한다.
결정 2에 맞춰 실기 1단계는 「3대 모두 Screen 등록 보임, 워크룸은 모두 켜짐 → 13이 Face ID로 바로 연다」로, 11단계는 「다시 등록 → 켜진 채로 시작」으로 읽는다.

## Mac 쪽 구현 메모 (C6·C7, 2026-12-07)

- **리스너는 꾸러미 앱에서만 돈다** — `IS_BUNDLED_API_SIDECAR` 또는 `AGENTSTOZ_SCREEN_WORKROOM=1`일 때만 판정자·감독(처음 5초, 그 뒤 2분)을 만든다.
  개발·테스트 서버가 Screen CLI·codesign을 띄우지 않게 하려는 것이다. 대화상자의 상태 읽기도 감독을 한 번 부른다(2초 경주).
- **화면 등록 에이전트는 `createScreenWorkroomAgent`의 옵션 객체로 만든다** — `new RemoteControlInternetAgent({…});` 리터럴로 쓰면
  `tests/remote-control-core.test.ts`의 「production host의 확장 목록」 검사(정확히 두 자리)가 세 번째 자리를 잡아 깨진다. 과제·대화 게이트웨이는 주지 않는다.
- **Mac 로컬 라우트는 셋** — 읽기(`status`), 「끊기」(`disconnect`, 그 세션만 1008로 끝; 등록·범위는 그대로), 범위 저장(`scope`). 경로 정본은
  `src/screenWorkroomScope.ts`의 `SCREEN_WORKROOM_PATHS`이고 `lib.rs` 허용 목록에 같은 문자열이 있다. Screen 쪽 상태를 켜는 라우트는 없다.
- **범위 넓히기 = Touch ID 또는 Apple Watch(암호 불가)** — Tauri 명령 `screen_workroom_scope_write`가 `agentstoz_owner_authenticate_biometric`으로
  묻고, 자리 쓰기와 같은 프로세스 소유자 키로 `screen-scope-v1\n<issuedAt>\n<nonce>\n<argsJson>`에 HMAC을 단다(자리 증명은 라벨이 달라 대신 쓰이지 않는다).
  사이드카는 넓히는 저장을 증명 없이 403으로 거절하고, 좁히기·끄기는 증명 없이 받는다. Touch ID도 Watch도 없는 Mac에서는 넓힐 수 없다(좁히기는 된다).
  ⚠️ `LAPolicyDeviceOwnerAuthenticationWithBiometricsOrWatch` 이름은 macOS 15 SDK에서 폐기 표시라 `-Werror` 빌드가 거절한다 — 같은 값의 매크로
  `kLAPolicyDeviceOwnerAuthenticationWithBiometricsOrWatch`(4)를 쓴다.
- **범위는 프로젝트 목록 + 일반 기능만** — 파일·예약·외부 AI 세션·OPS 음성 위임·대화 기록은 화면 등록 기기에 주지 않는다(v1). 처음 범위의 기본값은
  SAS 승인 카드가 기억한 마지막 승인(`internetApprovalPreset`), 없으면 아무것도 고르지 않은 상태. 인자는 4KiB 관리 요청 안에 들어가야 해서 3,000바이트까지 —
  등록 프로젝트가 아주 많으면 「전체」 대신 하나를 고르라고 말한다.
- **세션이 열리면 Mac 배너** — `src/screenWorkroomBanner.ts`(`osascript`, 고정 스크립트 + argv, 분당 6개). 「알림 · 이 기기」와 달리 끌 수 없다.

## C6·C7 검토 뒤 고친 것 (2026-12-07)

- **해지 뒷정리는 감독도 돌린다(결정 7)** — 판정자는 살아 있는 세션이 있을 때만 15초 폴링한다. 그래서 세션이 끝난(유휴·「끊기」·휴대폰 끊김) 기기를
  해지하면 그 기기가 연 터미널과 grant 행이 남았고, 해지로 켬 기기가 0대가 되면 리스너가 멈추며 뒷정리 없이 끝났다. 이제 감독(`ScreenWorkroomListener.refresh`,
  처음 5초·그 뒤 2분)이 읽은 판정을 **매번** `host.apply`에 넘긴 뒤에 멈출지·묶을지 정한다. 호스트는 마지막으로 묶었던 신분(`macFp`·`hostId`)을
  `unbind` 뒤에도 기억해, 리스너가 이미 멈춘 뒤의 해지도 그 신분으로 정리한다. 세션 없는 기기의 해지 지연 상한은 감독 주기(2분)다.
- **기기별 범위가 핵심 프로젝트 동작도 묶는다(결정 1·3)** — 예전에는 터미널·작업 공간 기능만 grant로 묶였고, 프로젝트 목록·시작·중지·재시작·열기·
  Codex 새 대화·워크트리·프로젝트 만들기·OPS는 Mac 전체의 멈춤·읽기만 문만 거쳤다(범위를 끈 기기도 모든 프로젝트를 다뤘다). 이제 코어가 화면 등록 세션을
  `screen:<deviceFp>` 권한으로 **짝지을 때 고정**하고(`RemoteControlCore.pair(token, authority)`, 요청이 바꾸지 못한다), 목록 게이트웨이
  (`listRegisteredProjects`·`listWorkspaceRoots`·`readOpsStatus`·`listOpsMemoryCandidates`)에 그 권한을 넘긴다. 화면 등록 에이전트의 게이트웨이
  (`src/screenWorkroomProjectGateway.ts`)는 그 기기 grant의 `targetIds`(워크룸 실행 대상 id)에 든 프로젝트만 내놓는다 — 코어는 목록이 준 제어 id에만,
  실행 직전에 다시 읽은 목록으로만 움직이므로 모든 프로젝트 동작이 같이 묶인다. grant가 없거나 꺼졌으면 빈 목록. 작업 폴더·새 프로젝트 만들기는 주지
  않는다(만든 프로젝트가 범위 밖이 된다). OPS 상태·기억 후보·열기는 OPS 프로젝트가 grant에 있을 때만, OPS 기억 검토는 SAS 전용(결정 9). LAN·QR 릴레이
  세션은 권한 없이 짝지어 예전과 같다.
- **새 기기는 SAS 승인 화면의 기본 범위로 시작한다(결정 2·3)** — 화면 등록이 켬 기기에는 Mac 단계가 없는데, 범위는 Mac 대화상자에서 Touch ID로만 생겨서
  첫 범위가 늘 Mac·Touch ID를 거쳤다. 기본 범위(마지막 SAS 워크룸 승인, `src/internetApprovalPreset.ts` — 앱의 브라우저 저장값)를 앱이 사이드카로
  비춘다(`POST /api/remote-control/screen-workroom/default-scope`, Mac 전용 관리 경로 — `lib.rs` 허용 목록에도 있다. 승인을 기억할 때마다
  `rememberAndMirrorInternetApproval`, 그리고 앱 시작 5초 뒤 한 번). 사이드카는 `screen-workroom-default-scope-v1.json`에 두고, 기기가 **새 세션을
  승인받을 때 grant 행이 아예 없으면** 그 기본값을 revision 1 행으로 쓴다(`materializeScreenWorkroomDefaultGrant`, `authorized` 답 전에 — 최대 5초,
  실패해도 세션은 열리고 범위만 없다). 「전체」는 그때 등록된 프로젝트(1~256개), 프로젝트 하나는 아직 등록돼 있을 때만, 폴더(`root:`)는 기본값이 되지
  않는다. 주인이 좁히거나 끈 행은 절대 바꾸지 않는다. 범위 저장의 「넓힘」 판정 기준은 기기의 행, 행이 아예 없을 때만 그 기본값이다 — 기본값보다 넓을
  때만 Touch ID. 대화상자 쪽은 행이 없으면 여전히 Touch ID를 묻는다(더 보수적, 서버와 어긋나도 거절은 없다).
- **작은 지적 넷(같은 검토)** — ① 실행은 5초 안의 판정으로: 동기 게이트는 판정자 폴링(최대 20초 묵음)을 그대로 썼다. 이제 휴대폰의 실행 요청(읽기가 아닌
  터미널·작업 공간 요청, 프로젝트 동작, OPS 열기)은 먼저 `ScreenWorkroomHost.freshen()`으로 판정자를 읽고(캐시 ≤5초, 넘으면 새로 읽음) 그 판정으로 정한다.
  읽기는 마지막 폴링 그대로(터미널 출력마다 Screen CLI를 띄우지 않는다). 동의 확인(`resolveMobileDeviceConsent` — 같은 요청의 테스터 시작도)과
  Mac 타이머로 도는 예약(`WorkroomScheduleHost`의 `refreshRemoteGrant` — 휴대폰 요청과 예약 실행 직전)도 먼저 `freshen()`한다(2026-12-07 phone wave 2 후속).
  단 **출처 컨트롤러가 `screen:`인 예약만** 그렇게 한다(B5, `screenScheduleGrantRefresh` + `scheduleRemoteOriginController`): 릴레이·LAN 출처의 관리 요청과
  예약 실행은 Screen CLI를 띄우지 않고 자기 grant 확인만 거친다 — 그 판정은 Screen 등록 행의 것이 아니기 때문이다.
  남은 20초 한도: 이미 돌고 있는 테스터의 권한 재확인 타이머(`executionAllowed`, 동기)만 — 시작은 5초 판정, 진행 중 해지는 판정자 폴링 한도 안에서 멈춘다.
  ② claim이 에이전트를 깨운다: 릴레이의 `onControllerActivity`를 묶을 때 에이전트 `pollNow`에 잇는다(claim·send 둘 다, 연결의 send 별도 깨우기는 뺐다).
  ③ 알림이 조용히 사라지지 않는다: 분당 6개를 넘은 알림은 세어 두었다가 분이 열리면 「워크룸 연결 알림이 많아 N건을 모아 알립니다」 한 번. 같은 세션을
  새 연결로 이어 열면 — 다시 인증(rebind)은 늘, 토큰 이어 열기는 직전 연결과 다른 출처 주소일 때만 — 「다시 인증해/다른 네트워크에서 워크룸 연결을 이어
  열었습니다」 배너(주소는 메모리에만, 보고하지 않는다). ④ Screen 신분이 바뀌면(다른 키가 서명) 감독이 곧바로 새 판정(캐시 건너뜀)을 읽어 다시 묶는다
  — 예전에는 로그만 남기고 다음 감독 주기(2분)까지 모든 휴대폰을 `busy`로 거절했다.

## 통합 (2026-12-07, 세 스트림 합친 뒤)

- **C6이 Screen 우편함에 계약 (f) 쪽지를 쓴다** — 합치기 전 C6은 옛 쪽지(`{version, kind:'workroom-opened', deviceFp, at}`)를 썼고 Screen의
  `ScreenWorkroomNote` 해석기는 그것을 거절했다(`openedAt` 없음). 이제 리스너 호스트가 세션마다 쪽지 상태를 들고(`openedAt` = 그 세션의
  `authorizedAt`) `screenWorkroomNoteDue`로 정한 때에만 호스트 옵션 `note`를 부른다 — 처음 열림(claim), 다시 인증(rebind)·토큰 이어 열기,
  10분마다 다시 알림, 판정 멈춤 → 다시 열림(`workroom-opened`), 멈춤·끝(`workroom-closed`, 세션마다 한 번). 사이드카가 멈추거나 리스너가 풀리면
  (`unbind`, 1012) 남은 세션마다 닫힘 쪽지를 쓴다 — Screen이 70분 보유자를 끌어안고 있지 않게(세션을 이어 열기 파일에 남긴 재시작 — 4012 — 은
  쓰지 않는다: 세션이 끝나지 않았다, 2026-12-17). 쓰기는 `ScreenWorkroomNoteMailbox`
  (`workroom-push/push-outbox`, 폴더 0700·소유 확인, 이름 `<13자리 at>-<kind>-<8hex>.json`): 세션마다 안 읽힌 이전 쪽지는 지우고 새로 쓰며,
  닫힘을 쓰면 그 세션을 잊고, 폴더가 32개를 넘으면 가장 오래된 쪽지부터 지운다. 배너(`sessionOpened`)는 Mac 알림만 맡는다.
- **끝에서 끝 검사** — `tests/screen-workroom-direct-e2e.test.ts`: ① 공용 벡터의 바이트를 진짜 리스너에 그대로 흘려 challenge·암호 프레임 0·1이
  바이트 단위로 같고, 판정자가 Screen CLI에 넣는 stdin이 벡터와 같으며, claim이 세션을 열고 계약 (f) 쪽지를 내는지 본다. ② 포털 전송
  (`RemoteControlScreenDirectTransport` → `RemoteControlRelayController`) → 계약 (b) 브리지 → 리스너 → 화면 등록 에이전트까지 한 번에 돌려
  RPC 이름(claim·status·send·receive·ack)과 `screen:<deviceFp>` 권한, 정책(유휴 60분·절대 12시간)을 확인한다. 벡터를 재현하려고 리스너 옵션에
  **테스트 전용** `random`(임시 키·이어 열기 토큰·uuid)을 두었다 — 운영 코드는 넘기지 않는다.
- **테스터 장부(C10)** — 검사 칸이 96으로 꽉 차 새 검사를 만들지 않고, 새 테스트 파일을 자리 있는 기존 검사에 접었다:
  Mac 쪽(프로토콜·판정자·에이전트·리스너·끝에서 끝·grant·범위·기본 범위·대화상자 절·배너·배선)은 `phone-workroom-grant-contracts`,
  휴대폰·Screen 쪽(포털 전송·iOS 연결기·우편함·Screen 앱)은 `ios-shell-contracts`, 해지 기기의 터미널 닫기(`ai-terminal-started-by`)는
  `platform-recovery-contracts`. `phone-workroom-grant-contracts`는 그동안 `workroom-improvement`에만 있어 `mobile-workroom` 프로필에도 넣었다.
  `ios-shell-contracts`의 경로 칸은 이것으로 32가 찼다 — 다음에는 글롭으로 묶거나 다른 검사를 찾을 것. Swift 쪽 벡터 검사는 원래대로
  `ios-core`(`bun run test:ios` → `test:screen-control`)가 돌린다. 「화면 등록 기기로 워크룸을 여는 소유자」 페르소나는 후보로만 제안했다
  (활성화는 앱의 검토, 후보는 gitignore된 `.agentstoz/maintainer/`에만 남는다).

## 10분 넘게 쉬고 돌아온 휴대폰이 「실행 중일 수 있으니」에 갇힘 (2026-12-07, 코드·테스트로 확인, 실기 미확인)

- **증상** — iPhone 13 Pro Max(TestFlight 4006)를 11분 넘게 백그라운드에 두었다 돌아오자, 생체 인증 카드 대신 「앞서 보낸 요청의 결과를
  Mac이 아직 보내지 않았습니다… 그 요청은 실행 중일 수 있으니…」 배너와 「Mac 응답 없음」이 떴고 「새로고침」은 아무것도 바꾸지 못했다.
- **원인** — 네이티브는 10분 규칙대로 모든 rpc를 `REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH`(안 보냄)로 거절했다. 컨트롤러는 첫 조회의 봉투를
  저장한 뒤 그 거절을 「전달됨·답 대기」로 두었다(`#outboundStalled`가 네트워크 실패만 셌다) → 이후 모든 요청이 배너로 거절되고, 상태 읽기도
  REAUTH라 다시 보낼 길이 없었다. 카드는 워크룸 내용 **뒤**에 그려져 전체 화면 세션(z-index 1100) 아래·목록 맨 아래에 숨었고, 머리 칩은
  얼어 붙은 last-seen으로 「Mac 응답 없음」을 말했다.
- **규칙** — Screen 브리지의 **REAUTH와 `RELAY_CONNECTION_FAILED`는 「안 보냄」이다 → 보관(held)이지 「답 대기」가 아니다**
  (`screenWorkroomBridgeUnsent`, `src/screenWorkroomDirectContracts.ts` — 브리지 오류에는 표식 `SCREEN_WORKROOM_BRIDGE_FAILURE`가 붙어 릴레이의
  같은 코드와 구별된다). 보관한 봉투는 **같은 바이트로만** 다시 간다(같은 messageId·sequence, 다시 암호화 없음). `RELAY_REQUEST_FAILED`(결과 모름)는
  여전히 보관이 아니다 — 다만 그것이 **조회**(list·read·activity·launch-choices·링크 탐침)면 「실행 중일 수 있으니」라고 말하지 않는다.
  - REAUTH로 보관된 요청의 거절은 생체 인증 문구·코드(`REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH`)다 — 「휴대폰 네트워크」 문장이 아니다.
    처음 보관한 요청은 「확인을 마치면 같은 요청을 한 번만 보냅니다 — 다시 보내지 마세요」를 덧붙인다.
  - Face ID가 필요하다고 안 뒤(`#reauthDue`)에는 새 요청을 **암호화하기 전에** 같은 코드로 거절한다(순번을 쓰지 않음, 「Mac이 응답하지 않습니다」가
    아님). 그동안 요청마다 상태를 다시 묻고(5초 생략 없음), 폴은 옛 상태로 보관 봉투를 다시 보내지 않는다. Face ID 뒤 첫 성공 호출이 풀고,
    그 다음 요청 앞에서 보관 봉투가 먼저 그대로 간다(`#sendHeldAfterReauth`).
  - 모든 전송이 브리지에 「안 보냄」으로 거절된 봉투가 10분을 넘기면 `#expiredOutbox = 'never-sent'` — 「Mac에 보내지 않았습니다…
    실행되지 않았으니」라고 말하고 「이미 전달됐을 수도」라고 하지 않는다. 결과 모름이 한 번이라도 섞였으면 예전 문구 그대로다.
- **워크룸 화면** — 카드(`screenReauthCard`)는 다음 두 위치에 그린다: 목록에서는 워크룸 내용 **앞**(흐름 안, 고정 위치·z-index 없음), 휴대폰의 열린
  세션 보기와 「새 작업」 시트에서는 `AiTerminalPanel`의 `sessionViewNotice`로 넘겨 **그 대화상자 안, 막대 아래**
  (`.ai-terminal-session-view-status` 첫 줄·`.ai-terminal-new-task-body` 맨 위). 그래서 「← 워크룸」·Mac 탭·머리 칩을 덮지 않고, aria-modal
  대화상자 안이라 VoiceOver가 닿는다. 열기가 실패하면(Face ID 취소·잠김, Mac의 Screen 꺼짐…) 그 Mac의 `screenNotice`를 카드 안에 쓰고, 여는 동안
  버튼이 돈다(`Loader2`, `aria-busy`). 머리 칩·기기 탭·기기 목록은 「다시 확인 필요」(`src/remoteConnectionState.ts`, 휴대폰 오프라인이 먼저),
  워크룸 도구줄(`remote-host-liveness`)은 자물쇠와 `SCREEN_REAUTH_HOST_LINE`, 홈 상태 줄은 「<Mac> 다시 확인 필요 · 워크룸에서 생체 인증으로…」
  + 「다시 확인」(`phoneHomeStatus({reauth})`), 홈 기기 목록 행은 `fleetMacReach` → `'reauth'`라 「5분 넘게 조용합니다」를 띄우지 않고 링크 칩은
  「다시 확인 필요」(`describeHostLink`). 「QR 다시 스캔」 안내는 그동안 숨긴다. 워크룸의 폴 오류 줄도 그 거절은 쓰지 않는다
  (`terminalPollFailure().faceIdDue`). Face ID는 여전히 카드 버튼·앱의 「워크룸」 줄만 띄운다(2026-12-12부터 탭 막대에서 「워크룸」으로 옮기는 사람의 클릭도 한 번 — `docs/claude/remote-control.md` 「휴대폰 워크룸이 「안 붙은 것」처럼 보이던 세 가지」). Mac은 10분 규칙을 집행하지 않는다.
- **잠긴 동안 누른 버튼은 같은 카드로 답한다(2026-12-12, iPhone 13 빌드 4194)** — 「+ 새 작업」·「지난 대화」·「워크룸 예약 관리」가 아무 말 없이
  죽어 있었고 「워크룸 설정」만 카드를 보였다. 이제 셋 다 **같은 `screenReauthCard`와 그 버튼 하나**로 답한다(다른 잠금 해제 길 없음, Face ID를 스스로
  띄우지 않음, 인증 전에는 Mac에 아무것도 보내지 않음).
  - 「+ 새 작업」: 잠금이 컨트롤러를 「연결됨」 밖(만료된 요청의 오류 상태)으로 밀어도 패널의 `onScreen`이 켜진 채다(`lockHold` — 잠긴 Mac이
    다시 답할 때까지, 세션을 닫거나 다른 Mac을 고르거나 다시 열기가 실패하면 즉시 끝). `visible`은 꺼진 채라 패널은 폴하지 않는다. 시트는
    `sessionViewNotice`의 카드를 맨 위에 그리고 초점을 카드 버튼에 둔다(요청 칸이 iOS 키보드를 띄우지 않게). 인증하면 카드만 사라지고 시트는 남는다.
  - 「지난 대화」: 요청(`pastConversationsWanted`)을 그대로 두고 목록 카드로 스크롤해 「인증하면 지난 대화를 바로 엽니다」(`SCREEN_LOCK_PAST_WAITING`)를
    덧붙인다. 인증 뒤 대화 기록이 저절로 열린다.
  - 「워크룸 예약 관리」: 잠긴 동안에도 켜져 있고(`lockPrompt`), 누르면 그 자리에 `screenReauthCard('schedule')`(`SCREEN_LOCK_NEEDS.schedule`).
    인증 뒤 Mac이 답하면 관리 화면이 같은 자리에 열린다 — 다시 누를 필요 없음. 현황 탭에 머문다(`stayOnTab`).
  - 검사: `tests/remote-workroom-push-tap.e2e.mjs` 사례 10(잠금이 진행 중 요청에 걸리고 11분 지나 컨트롤러가 오류 상태가 된, 실기와 같은 상태).
    ⚠️ 그 사례는 페이지 시계를 11분 앞당기므로 가짜 Mac의 `host_last_seen_at`도 같은 시계(`pageAhead`)로 찍는다 — 실제 시계로 찍던 첫 판은 인증 뒤
    「Mac 응답 없음」으로 읽혀 「지난 대화」가 숨고 사례가 시간 초과로 실패했다(앱 결함이 아니라 픽스처 결함). Chromium 세로·가로로 통과, WebKit은 이 Mac에서
    돌리지 않았다(그 다리는 로그인 키체인의 WebCrypto 키가 필요하다 — `.agentstoz/maintainer.json`의 메모).
- **리뷰 2026-12-08로 고친 것**
  - Face ID 뒤 보관 봉투의 flush(`#sendHeldAfterReauth`)도 `#busy` 아래에서 돈다 — 1초 폴이 같은 만료 봉투를 동시에 flush해 한 순번에 서로 다른
    체크포인트 둘을 보내던 경합(릴레이가 DEDUPE_MISMATCH로 거절 → 10분 잠김).
  - 「보내지 않았습니다…실행되지 않았으니」는 **사람의 요청 봉투**에만 쓴다. 휴대폰 스스로의 단계(페어링 체크포인트·영수증 조회, `ownStep`)는
    `#outboxAttempts='unknown'`으로 시작하고, 그것이 만료돼도 앞의 사유(`#expiredOutbox`)를 덮지 않는다 — 전달된 탭이 「실행되지 않았다」고 불리던 길.
  - 브리지 `RELAY_CONNECTION_FAILED`로 보관된 요청은 「휴대폰 네트워크」가 아니라 Screen 문장으로 말한다(`SCREEN_UNSENT_NOW_MESSAGE`,
    `screenUnsentBlockedMessage` — `SCREEN_WORKROOM_OUT_OF_REACH_BANNER` 기반, 코드는 그대로 `REMOTE_CONTROL_REQUEST_UNSENT`). 휴대폰이 정말
    오프라인이거나 릴레이에 닿지 않으면 그 문장이 먼저다. 인터넷 릴레이의 같은 코드(`RemoteControlRelayRpcError`, 표식 없음)는 여전히 결과 모름이다.
  - Face ID로 거절·보관된 입력 오류는 세 번째 종류 `'reauth'`(`terminalInputFailureKind`, `src/remoteTransientNetworkError.ts`)라 첫 성공 list·read
    폴에서 지운다. 긴 입력(`failGroup`)에서는 암호화 전 거절이면 아무것도 안 나갔으니 「일부만 전달」을 붙이지 않고(앞 조각이 나갔으면 마침표로
    나눈 문장), 가운데 조각이 보관되면 `FACE_ID_HELD_PART_NOTICE`(정리 안내라 자동으로 지우지 않음).
- **네이티브** — 백그라운드·포그라운드 관찰자는 이미 main 큐라 `Task` 없이 `MainActor.assumeIsolated`로 시각을 재고 규칙을 적용한다(정지 직전에
  hop이 밀려 규칙을 건너뛰던 틈, RCA S6). 단독 프로브와 픽스처 레시피(`workroomFixtureCompileCommands`, 시뮬레이터 대상)로 Swift 6 타입 검사만 확인했다.
- **지키는 검사** — `tests/remote-control-relay-controller.test.ts`(새 8건: 잠기지 않음·암호화 전 거절·rebind 뒤 같은 바이트 한 번·
  Face ID 뒤 첫 요청 앞 flush·10분 넘긴 조회·10.5/12분 탭 「보내지 않았습니다」·결과 모름 조회 문구; 리뷰 뒤: 보관 flush와 폴이 한 순번에 다른
  봉투를 내지 않음(40가지 끼어듦)·브리지 「안 보냄」은 Screen 문장으로 보관 뒤 같은 바이트 한 번·인터넷 릴레이의 같은 코드는 보관 아님·브리지가
  거절한 체크포인트가 탭을 「실행 안 됨」으로 만들지 않음), `tests/remote-control-action-receipt-phone.test.ts`(전달된 탭의 영수증 조회·체크포인트가
  브리지에 거절돼도 「실행되지 않았으니」 아님), `tests/remote-control-screen-direct.test.ts`(카드 두 자리·대화상자 안 막대 아래·고정 위치 없음·
  실패 문구·스피너·「다시 확인 필요」·`screenWorkroomBridgeUnsent`의 표식), `tests/workroom-ops-first-picker.test.tsx`(목록에는 그리지 않음),
  `tests/remote-portal-home.test.ts`(홈 줄·도구줄), `tests/remote-fleet-card.test.tsx`(`fleetMacReach`), `tests/remote-host-link.test.ts`,
  `tests/ai-terminal-scheduling.test.ts`(Face ID 조각 네 경우), `tests/screen-workroom-ios-connector.test.ts`(`assumeIsolated`, `Task` hop 없음),
  `tests/remote-transient-network-error.test.ts`(`faceIdDue`, `terminalInputFailureKind`).
- **남은 것** — 실기 재확인(같은 Wi‑Fi, 5분 대조 → 11분 → 카드가 세션 막대 아래에 보이고 「← 워크룸」이 눌리며 배너·「Mac 응답 없음」 없음 → 10분 안/넘어 탭, VoiceOver로 버튼 도달). 세션 보기를 연
  채 REAUTH를 넣는 끝에서 끝 검사(`tests/bundled-portal-linked.e2e.mjs`)는 session.ready를 답하는 픽스처 Mac이 없어 미뤘다.

### iPhone의 연결 저장 완료

화면 등록 워크룸의 암호화 스냅샷은 IndexedDB 쓰기가 완료된 시점에 저장 완료로 답한다. 오래된 Mac 기록을 정리하는 별도 IndexedDB 조회가 지연돼도 해당 스냅샷의 저장 결과는 이미 확정됐다. 정리는 한 번에 하나만 수행하고, 조회 도중 새 저장이 끝났으면 다음 조회에서 최근 기록을 다시 보고 정리한다. Mac별 봉인 키, 만료, 요청 순번 및 전송 전 저장 조건은 기존 테스트와 함께 검사한다. 저장 완료 후 조회를 멈춘 회귀 검사에서 다음 스냅샷까지 저장되고, 조회가 재개되면 최근 Mac이 보존되는 것을 확인한다.


### 현황에서 연결 복구

iPhone의 현황에서 사용량·자동화·통계를 보는 동안에도 선택한 Mac의 생체 재인증 상태를 사용한다. 재인증이 필요한 Mac 이름을 표시하고 휴대폰에서 직접 눌렀을 때만 기존 세션·컨트롤러 키로 다시 확인한다. 완료 후 현황에 머물며 다른 Mac이나 탭으로 바뀐 경우 예전 선택을 되살리지 않는다. Mac의 응답을 다시 확인할 수 있을 때는 기존 Mac에 「연결 다시 확인」을 제공한다. 휴대폰이 오프라인이면 네트워크 상태를 먼저 표시한다. 이전 조회값이 실제로 남아 있을 때만 마지막 값이라고 표시한다.

## 화면 등록 기기에 「Mac에서 허용하세요」라고 하지 않는다 (2026-12-12, iPhone 13 TestFlight 4187 실기, 코드·테스트로 확인)

화면 등록으로 연 Mac에서 휴대폰이 세 곳에서 **Mac에 허용할 곳이 없는 권한**을 허용하라고 했다 — 「파일·변경」(`files.read`),
「지난 대화」(`history.read`), 「업데이트 전 작업 세션」(대화 기록·이어 열기). 위 범위 절대로 이 기기에는 프로젝트별 권한과 대화 기록
권한을 v1에서 주지 않으므로, 소유자가 「QR 등록된 단말인데 왜 또 승인하라고 하느냐」고 물었다. 이제 포털이 선택한 연결이
`screenDirect`면 세 곳 모두 「화면 등록으로 연결한 Mac에서는 아직 … 없습니다」와 할 수 있는 길(Mac에서 직접 열기, 「워크룸 전용 QR로 연결」)만
말한다. 파일·변경은 요청을 보내지 않고(`availability:'screen'`), 지난 대화는 Mac의 거절 문구 대신 이 문장을 보이며 「권한 확인 후 다시 불러오기」를
그리지 않는다. Mac 쪽 거절 문구는 그대로다(옛 휴대폰·QR 연결용). **화면 등록 기기에 이 권한들을 주기로 하면** 세 문장을 거두고
`screenWorkroomScope.ts`의 `PER_PROJECT_CONSENTS`부터 바꾼다. 검증: `tests/mobile-workroom-files-screen.test.tsx`,
`tests/remote-workroom-restart-client.test.ts`(Screen 사례), `tests/remote-workroom-history-confirm.e2e.mjs`(`?screen=1` 단계).
같은 날 같은 기기에서: 화면 등록 연결의 「워크룸을 열 기기」 줄에서 다른 Mac(커뮤니티) 탭을 고르면, 이 연결이 전달을 거절하는데도
(`SCREEN_BOUND_FORWARD_REFUSED`) 그 Mac의 패널을 열어 빨간 오류 + VOC 버튼으로 보였다. 이제 목록을 읽지 않고 패널도 열지 않으며,
「화면 등록 연결로는 …의 워크룸을 열 수 없습니다」와 쓸 수 있는 길(「＋ 커뮤니티 Mac · Face ID」, 그 Mac을 직접 연결)을 차분히 말한다
(`screenBoundCommunityWorkroomText`, `tests/screen-bound-community-workroom.test.ts`).
