# 전체 Mac·앱별 제어 계약 (v2)

2026-10-28. 기존 [창별 제어 v1](CONTRACT.md)과 별도로 동의하고 실행한다.
화면에 옵션이 있다는 사실이나 합성 fixture 통과만으로 설치 앱의 지원·실기 완료를 판정하지 않는다.
실제 Control의 전체 v2 capability 응답과 별도의 사람 승인이 필요하다.

## 사용 범위와 동의

- **전체 Mac**: 화면을 보고 여러 실행 중인 앱을 오가며 마우스·키보드를 사용한다.
- **선택한 앱**: 선택한 실행 프로세스의 여러 창에서 같은 기능을 사용한다. 예: Orca, Claude, Hermes.
- **한 창**: 기존 v1의 접근성 누르기·입력과 별도 동의한 창 이미지·관찰된 버튼 좌표 선택을 유지한다.

v2는 `screen,pointer,keyboard`를 묶어 Control의 네이티브 검토 화면에 표시하고,
사람이 Touch ID 또는 Mac 로그인 암호로 직접 승인한다. 웹 UI·MCP는 요청만 만들며 인증하지 않는다.

네이티브 인증 대기는 원래 승인 요청이 유효한 동안만 유지한다. 만료·거부·연결 종료로 요청이 끝나면
그 요청의 LAContext를 무효화하고, 늦게 온 인증 응답은 서명에 사용하지 않는다. 새 요청의 인증 대기나
정상적으로 완료된 인증 뒤의 서명용 context를 예전 요청의 정리로 취소하지 않는다.
기존 창 승인·macOS TCC 허용·앱 설정을 새 범위 동의로 해석하지 않는다.
승인은 현재 MCP 연결에 적용되고 **사람이 컴퓨터 유즈를 끌 때까지** 유지된다(2026-10-31). 시간·동작 수로 끝나지 않으며 자동 갱신도 없다.
연결이 앱의 여러 대화에서 공유될 수 있으며 대화별 격리를 주장하지 않는다.
스위치를 끄거나, Control에서 중지하거나, 그 연결(75초 lease, heartbeat로 갱신)·소유 main 프로세스·Control이 끝나면 해당 권한도 끝난다.
grant의 `expiresAt`은 open부터 30일(`ControlLimits.scopeGrantMs`)인 기술적 상한일 뿐이며 화면에 남은 시간으로 보이지 않는다.

**상시 허용**(2026-11-01): 사람이 Control 창에서 Touch ID·암호로 켜면 Secure Enclave의 상시 허용 키(presence 요구 없음)가 생기고,
그동안 Control은 **전체 Mac** 요청을 그 키로 직접 서명·승인한다. 앱 범위는 계속 사람이 승인한다. 키가 곧 허용이라 앱·Control 재시작과
업데이트 뒤에도 유지된다. 프로토콜에는 켜는 동작이 없고 `scope-standing-off`(본문 없음)만 있다. 사람의 「중단」과 「끄기」가 키를 지운다(커뮤니티 등록은 지우지 않는다 — `COMMUNITY-AUTH-CONTRACT.md`의 「커뮤니티 연결 끄기」만 그것을 끈다).
`scope-status`는 `standing: {scope:{kind:"desktop"}, since}` 또는 `null`을 함께 돌려준다(이전 Control은 키가 없다 — 꺼짐으로 읽는다).

앱 선택 목록은 실제 실행 앱의 서명과 프로세스 시작 시점을 확인한다. 앱 이름으로 권한을 결정하지 않는다.
앱 범위는 `bundleId,teamId,codeHash,pid,processStart` 전체에 결속하므로 앱 재시작·업데이트에는 다시 승인이 필요하다.
전체 Mac에는 가짜 PID·창 번호를 만들지 않는다. 전체 제어에서도 실제 입력 대상을 매번 검증한다.
Control·AgentsToZ 자체와 시스템 인증·로그인·암호 관리 화면은 제어 대상에서 제외한다.
기존 창 모드에서 제외하던 AI·터미널 앱은 v2의 별도 동의 범위에서 사용할 수 있다.

## 전달·서명 경계

서명 검증된 main ↔ Control XPC와 기존 private sidecar 소켓을 사용한다.
Rust는 닫힌 operation 목록과 channel을 강제하고 `scope-*`에만 envelope `v:2`를 쓴다.
v1의 승인 바이트·operation 의미는 보존한다. main owner PID·시작 시점은 인증된 XPC peer에서만 얻는다.

승인 JSON은 `version:2,approvalId,scope,permissions,caller,owner,issuedAt,expiresAt,signature`다.
`caller`는 `sessionId,lane,generation`, `owner`는 실제 `pid,start`이며,
일회용 approval ID·서명·만료·원래 요청과 모두 일치해야 grant를 열 수 있다.
기존 Secure Enclave 키를 사용하더라도 다음 서명 도메인과 정규 바이트로 v1과 분리한다.

```text
agentstoz-computer-use-scope/v2
approval=<64hex>
scope=desktop|application
bundle=<bundleId 또는 ->
team=<teamId 또는 ->
code=<codeHash 또는 ->
pid=<pid 또는 ->
start=<processStart 또는 ->
permissions=screen,pointer,keyboard
session=<sessionId>
lane=<lane>
generation=<32hex>
owner-pid=<main pid>
owner-start=<main start>
issued=<milliseconds>
expires=<milliseconds>
```

UTF-8·LF이며 마지막 LF도 서명한다. 서명의 `expires`는 grant를 열어야 하는 **승인 대기 마감**(요청부터 최대 10분, 2026-10-31 전에는 120초)이며
서명 형식은 `expires - issued ≤ 610초`만 허용한다(마감 + skew 5초에 여유 10초). 열린 grant의 수명은 서명에 들어가지 않는다 — Control이 open 때 30일 상한으로 정한다.
공개키는 인증된 helper 응답에서만 읽고, boolean 성공 응답을 서명으로 취급하지 않는다.

## MCP와 네이티브 동작

새 `agentstoz_use_computer_session`은 기존 MCP 프로세스의 연결·heartbeat를 공유한다.
외부 operation은 `status,observe,capture,click,type-text,key,scroll,drag,focus-app,act,receipt,request-human`이다(`act`는 1.96.0).
AI가 scope·caller·owner·permission을 body로 지정하는 경로는 없다.
기존 `agentstoz_use_computer`는 v1 의미를 유지한다. 이 도구는 MCP 계약 1.66.0에 들어왔다.
1.67.0(2026-10-29)부터 호스트는 **호출 AI의 자기 호스트 앱**을 거절한다. 호스트는 요청 필드가 아니라 연결 등록 때의 프로세스 계보에서 읽는다
(`src/computerUseCallerHost.ts`). 그 앱의 앱 범위는 요청·매 동작에서 거절하고, 전체 Mac에서는 그 앱이 관찰된 전면 앱인 동안의
click·type-text·key·scroll·drag와 그 앱으로의 focus-app을 거절한다. 1.73.0(2026-10-31)부터 전면이 호스트일 때의 focus-app은
대상이 호스트도 보호 앱도 아니면 허용한다 — AI가 자기 호스트에서 빠져나가는 유일한 길이다(그 전에는 호스트 전면에서 모든 입력이 막혀 멈췄다).
네이티브의 보호 전면·오버레이 검사는 그대로다. 호스트를 읽지 못하면 앱 범위와 전체 Mac 입력을 모두 거절한다. 한계는 [docs/claude/computer-use.md](../../docs/claude/computer-use.md).

네이티브 operation은 `scope-status,scope-catalog,scope-request-approval,scope-approval-status,scope-open-grant,`
`scope-observe,scope-capture,scope-click,scope-type-text,scope-key,scope-scroll,scope-drag,scope-focus-app,scope-act,scope-receipt,`
`scope-revoke,scope-revoke-session,scope-disconnect-owner`다. catalog는 관리 경로에서만 읽는다.
owner disconnect는 자기 XPC owner의 권한만 철회한다. 구형 helper에서 v2가 거절돼도 v1 종료는 먼저 수행한다.

관찰은 15초 이내 snapshot ID와 앱의 불투명 ID·디스플레이 원점/크기/배율/회전·전면 앱을 반환한다.
파일 경로·키·원문 입력은 노출하지 않는다. 좌표는 **디스플레이 상대 point**다.
이미지 pixel 좌표는 `pixelX * displayWidth / imageWidth`, Y도 같은 방식으로 환산한다.
음수 전역 디스플레이 원점은 native가 합산한다. 좌표 입력은 같은 관찰에서 캡처한 디스플레이에만 허용한다.
앱 캡처는 선택 프로세스의 창만 포함하고 전체 Mac 캡처는 보호 앱을 제외한 실제 디스플레이를 사용한다.
JPEG는 240,000 bytes 이하, 한 변은 1,280 pixels 이하로 반환하며 저장하지 않는다.

입력은 클릭·우클릭·더블클릭·제한된 드래그·스크롤·Unicode 문자열과 닫힌 키/수식키 목록이다.
클립보드·임의 shell·argv를 사용하지 않는다. focus-app은 해당 관찰의 정확한 실행 앱만 선택한다.
앱 실행은 기존의 별도 앱 실행 경로와 권한을 사용한다.
모든 down/up을 쌍으로 보내고 중단 시 누른 키·버튼을 해제한다.
단일 왼쪽 클릭은 누를 수 있는 요소가 있으면 Accessibility press를 먼저 쓴다. `scope-click`의 선택 항목 `pointer: true`(MCP 1.88.0)는
그 경로를 건너뛰고 실제 포인터를 쓴다 — 앱이 AX press를 무시할 때(Grok Bot 봇 목록, 2026-11-07)의 한 번 재시도용이다. 전면 앱만이고
기존 포인터 가드(사람 유휴·보호 전면)가 그대로이며 `axOnly: true`와 함께 올 수 없다. 이 필드를 모르는 Control은 거절한다.

### 요소 읽기와 ref 조작 — `elements`·`scope-act` (MCP 1.96.0, 2026-11-16)

스크린샷 없이 한 앱의 컨트롤을 글로 받아 조작한다(벤치마크: `scripts/perf/computer-use/`, 설계: `docs/design/computer-use-superset-2026-11-16/DESIGN.md`).

- **관찰**: `scope-observe`의 선택 항목 `elements: true`(+ `bundleId`)는 그 관찰의 앱 하나의 Accessibility 요소를 함께 읽는다
  (`ScopedElements.swift`). 앱은 `bundleId`가 정확히 하나 맞는 앱, 없으면 앱 범위의 승인 앱, 그다음 전면 앱이다. 답에는
  `elements`(줄마다 `role`·`name`·`value`·`checked`·`disabled`·`focused`·`selected`·`expanded`·`dialog`·`secure`, 조작할 컨트롤에만
  `ref` `e1…e9999`)와 `elementsApplicationId`가, 못 읽으면 `elementsRefused`(코드)만 온다. 관찰 자체는 그래도 유효하다.
- **읽는 범위**: 그 앱의 최소화되지 않은 창 중 디스플레이 위의 것, 그 안에서 **창과 감싼 스크롤 영역 안에 보이는 요소만** —
  캡처가 보여 줄 수 있는 것 이상(스크롤 밖 행·숨은 내용·다른 프로세스)은 읽지 않는다. 열린 팝업 메뉴는 디스플레이로만 자른다.
  보안 입력란은 역할·이름만, 값·ref 없이, 그 아래로 내려가지 않는다. 글은 UTF-16 160단위에서 글자를 쪼개지 않고 자르고(호스트가 JavaScript 길이로 검사한다), 역할 이름은 영문 소문자만 쓴다(앱 고유 역할의 다른 문자는 버리고, 남는 게 없으면 `other`). 상한 방문 2,000·출력 250·깊이 40·
  자식 300·1.5초(넘으면 `elementsTruncated`). Electron 앱은 키 입력 때와 같이 트리를 켠다(`ElectronAccessibility`, 세션 종료 때 되돌림).
- **찾기·기다리기**: `find`(1~100자, `elements`와 함께)는 이름·값에 그 글이 든 줄만 남긴다(대소문자·악센트 무시, ref도 그 줄에만).
  `waitMs`(100~5,000, `find`와 함께)는 그 줄이 나타날 때까지 100 ms마다 다시 읽고, `gone: true`면 남은 줄이 없어질 때까지 읽는다 —
  잘린 읽기는 「없어졌다」의 증거가 아니다. 답의 `elementsWaitMet`(MCP `waitMet`)이 이뤘는지 말한다. 기다리는 동안 사람의 중단을
  매번 확인하고, 전면 앱이나 디스플레이가 바뀌면 관찰 전체를 버린다(`observation-discarded`).
- **창 ref**: 창 줄도 ref를 받는다. 제목 막대 버튼은 이름이 없어 subrole로 이름을 붙인다(`close`·`minimize`·`zoom`·`full screen`).
- **ref의 수명**: 관찰 하나와 같다. 어떤 동작이든 관찰을 소비하므로 ref도 함께 사라진다 — 본 것보다 오래 사는 ref는 없다.
- **동작**: `scope-act {snapshotId, requestId, ref, action[, text]}`. action은 `press, focus, type, set-value, clear, show-menu, increment,
  decrement, scroll-to, select, expand, collapse, check, uncheck, choose, raise, minimize, menu`이고 `text`는 type·set-value·choose·menu에만,
  그때는 반드시 넣는다. `choose`는 팝업·콤보·풀다운의 옵션을 제목으로 고른다(정확히 같은 제목, 없으면 대소문자·끝 줄임표를 무시해
  하나만 맞는 것). 콤보는 값을 쓰고, 팝업은 메뉴를 열어 그 항목을 누른다 — 없거나 꺼진 옵션이면 메뉴를 닫고
  `option-unavailable`로 거절하며, 닫지 못했으면 `dispatched-unverified`다. `raise`·`minimize`·`menu`는 창 ref에만 쓴다.
  `menu`는 `파일>저장`처럼 `>`로 나눈 제목 1~6개를 받아 그 앱의 메뉴 막대를 제목으로만 따라가 마지막 항목을 누른다. 메뉴를 열지 않고,
  지나간 항목(최근 파일·방문 기록)을 돌려주지 않으며, 창이 그 앱의 주 창(AXMain)일 때만 보낸다(`window-not-main` —
  필요하면 먼저 `raise`). 없는 경로는 `menu-item-unavailable`, 꺼진 항목은 `menu-item-disabled`, 하위 메뉴는 명령이 아니다.
  배경 입력이다 — 앱이 앞에 있을 필요가 없고 사람의 포인터·키보드를 쓰지 않는다. 보내기 직전마다 관찰·앱 신원·범위·동의 환경·보호
  오버레이를 다시 보고(`guardBackground`), 요소를 다시 읽어 소유 프로세스·역할·AXIdentifier가 같고, 보안 입력란이 아니며, 켜져 있고,
  보통 창(시트·대화상자·모달 아님)인지 확인한다. 시트·대화상자 안 요소는 `dialog-requires-pointer`로 거절한다(배경 클릭과 같은 규칙 —
  거기는 포인터 경로와 그 가드의 몫이다).
- **결과**: type·set-value·clear·focus·select·choose·raise·minimize·expand/collapse·check/uncheck는 상태를 다시 읽어 맞을 때만
  `confirmed`, 아니면 `dispatched-unverified`다(팝업 선택은 메뉴가 사라지며 ~200 ms, 최소화는 애니메이션 뒤에 반영돼 각각 0.8초·1.5초까지
  다시 읽는다). press와 menu는 `dispatched-unverified`다. type의 삽입이 값에 아무 변화를 남기지 않으면(Chromium 웹 콘텐츠) 같은 글자를 한 번
  키로 같은 포커스 요소에 보낸다(아래 「글자의 결과」). type은 입력란이 삽입(AXSelectedText)을 받는다고 알릴 때만 보낸다 — 알리지 않으면 포커스도 옮기지 않고
  `type-unsupported`로 거절하며, 그때는 `focus` 뒤 새 관찰에서 type한다. 이미 원하는 상태인 check/uncheck/expand/collapse는 보내지 않고 `confirmed`다. press는
  `dispatched-unverified` — 다음 관찰이 효과를 보여 준다. AX 호출이 시간 초과(`cannotComplete`)면 `unknown`이고, 다른 v2 입력처럼
  다음 관찰이 정리할 때까지 그 범위의 입력을 막는다(2026-11-18 전에는 사람의 검토까지). 결과 미확인 장부의 operation 목록에 `scope-act`가 들어갔다(옛 장부는 행을 모두 보존한 채
  CHECK를 넓혀 다시 만든다).
- **호환**: `scope-act`는 필수 operation이 아니다. 그것을 나열하지 않는 Control의 grant에는 호스트가 `elements`를 보내지 않고
  `act`도 보내지 않는다(Control 업데이트 안내). Rust 브리지의 agent 목록에 `scope-act`가 있다.
- **호스트**: elements 답은 줄마다 닫힌 필드·길이·ref 중복·보안 줄을 검사하고, 요청하지 않은 읽기가 오면 관찰을 버린다. elements
  관찰의 MCP 답에는 앱 목록 대신 `application`과 `elements`가 실린다. `act`는 그 관찰의 ref만 받고, 대상은 읽은 앱이며
  applicationId로 겨눈 입력과 같이 판정한다(보호 앱·**자기 호스트 앱**·원격 데스크톱 거절).
- **이 Mac 전용**: 다른 Mac(`device`)으로의 elements(find·waitMs·gone 포함)·act는 MCP에서, 받는 Mac의 런타임에서 모두 거절한다 — 원격 관찰의 수신
  제한(앱 이름 가림)과 답 프레임 크기 예산이 아직 요소 목록을 다루지 않는다.

### 창 위치·크기 — `windows`·`move`·`resize`·`maximize`·`restore` (MCP 1.97.0, 2026-11-16)

agent-desktop의 move-window·resize-window·maximize·restore에 해당한다. 같은 elements 경로·같은 가드·같은 영수증이다.

- **기능 알림**: Control은 grant를 열 때 답에 `elementFeatures: ["windows"]`를 싣는다(`ScopeControlRequest.elementFeatures`). 호스트는
  그 grant에서만 elements 관찰에 자기 판단으로 `windows: true`를 붙이고(AI가 보내는 항목이 아니다), 창 동작을 보낸다. 알리지 않은
  Control에는 둘 다 보내지 않고 창 동작을 `Control을 업데이트` 안내로 거절한다. 옛 호스트는 `windows`를 보내지 않으므로 새 Control은
  창 줄에 frame을 싣지 않는다 — 버전이 어긋나도 서로 모르는 필드를 받지 않는다.
- **읽기(`windows`)**: 창 줄에 `frame {x, y, width, height}`(정수 포인트, 관찰 `displays`의 originX/originY와 같은 전역 좌표, 왼쪽 위
  원점)이 붙는다. 최소화된 창은 `{role: window, name, ref, minimized: true}` 한 줄로만 나온다 — 제목(Dock·윈도 메뉴가 보여 주는
  것)뿐이고 frame도, 그 아래 요소도 읽지 않는다. 호스트는 frame을 창 줄에만, minimized를 ref가 있고 frame이 없는 창 줄에만 받는다.
- **동작**: 창 ref에만 쓴다. `move {x, y}`는 새 왼쪽 위, `resize {width, height}`는 새 크기(1 이상), `maximize`는 창이 가장 많이 걸친
  디스플레이의 빈 영역(`NSScreen.visibleFrame` — 메뉴 막대·Dock 제외, zoom 버튼이 아니다), `restore`는 최소화를 푼다. x·y는
  ±100,000, 크기는 1~100,000 정수이고, 다른 action에는 이 네 필드를 넣지 않는다(양쪽 파서가 거절).
- **안전**: 새 frame은 관찰의 디스플레이 하나 안에 **통째로** 들어가야 한다 — 화면 밖·디스플레이 사이 걸침은 `frame-off-display`로
  보내기 전에 거절한다(사람이 못 보는 곳으로 창을 치우지 못한다). 전체 화면 창은 `window-fullscreen`, 최소화된 창은 restore·minimize
  말고 모두 `window-minimized`, 위치·크기를 바꿀 수 없는 창은 `action-unsupported`다. 위치를 먼저, 크기를 다음에 보낸다 — 위치만
  바뀐 뒤 크기가 거절되거나 가드가 막으면 `refused`가 아니라 `dispatched-unverified`(시간 초과면 `unknown`)다.
- **결과**: 0.3초까지 frame을 다시 읽어 1포인트 안이면 `confirmed`(maximize는 빈 영역 안에서 그 97% 이상을 덮으면 — 픽스처 창이
  1,335 중 1,333에서 멈췄다). 앱이 최소·최대 크기나 격자로 붙이면 `dispatched-unverified`이고 다음 관찰의 frame이 실제 위치다.
  이미 그 frame이면 아무것도 보내지 않고 `confirmed`. restore는 1.5초까지 다시 읽는다.
- **최소화된 창의 subrole**: macOS 26에서 표준 창을 최소화하면 subrole이 `AXDialog`로 바뀐다(실측). 그래서 최소화된 창은 대화 상자
  판정을 subrole이 아니라 modal 속성으로만 한다 — 그러지 않으면 restore가 `dialog-requires-pointer`로 막힌다(첫 실기에서 그랬다).
  최소화된 창 안의 요소에는 아무 동작도 보내지 않는다(`window-minimized`).

### 동작 뒤 바로 다시 읽기 — `observeAfter` (MCP 1.98.0, 2026-11-16)

`act {…, observeAfter: true}`는 동작 뒤 **같은 앱**(그 ref를 준 읽기의 bundleId — 그사이 다른 앱이 앞으로 와도)을 **같은 find**로 다시
읽어 `after {observationId, observation}`으로 함께 돌려준다. AI 한 번의 도구 호출이 act + observe 두 번을 대신한다.

- **호스트 전용**: Control에는 보내지 않는다(호스트가 떼고 보낸다). 영수증·지문·같은 requestId 규칙은 observeAfter와 무관하다.
- **조건**: 영수증이 `confirmed`·`dispatched-unverified`·`refused`이고 사람이 Mac을 잡지 않았을 때만. `unknown`·`human-takeover`
  뒤에는 읽지 않는다. 읽기가 실패하면 영수증은 그대로 오고 옆에 `afterError`가 붙는다 — 동작이 실패한 것으로 보이게 하지 않는다
  (AI가 다시 보내는 길을 막는다).
- 새 읽기는 보통 관찰과 같은 가드·같은 15초 수명이다. 이전 관찰은 동작이 이미 소비했다.

### 사람이 넣는 암호 창 — `scope-request-secret`·`scope-secret-status` (MCP 1.107.0, 2026-11-22, 1단계)

설계·실기 순서는 [docs/design/secret-entry-window-2026-11-22.md](../../docs/design/secret-entry-window-2026-11-22.md).

- **요청**: `scope-request-secret {grant, caller, requestId, purpose, targetPid, targetProcessStart}`(purpose는 사람에게 보이는
  1~120자 이유, 값이 아니다; target은 AI 관찰의 전면 앱 프로세스 — 그때 전면이 그 프로세스가 아니면 `target-changed`)와
  `scope-secret-status {grant, caller, requestId}`. 둘 다 agent 채널 전용이고 Rust 브리지 agent 목록에 있다. `caller.lane`이
  `remote`면 `remote-secret-unsupported`로 거절한다(2단계 전).
- **고정**: 전면 앱(보호 앱·보안 표면이면 `protected-target`)의 포커스 창 번호와 포커스 요소. 요소는 `AXSecureTextField`(또는
  `AXTextField` + subrole `AXSecureTextField`)여야 한다. 받는 곳은 Control이 읽는다: 웹 영역 안 칸은 그 영역 주소의 **https** origin
  (못 읽음·http·다른 scheme·한 단어 호스트·localhost·.local·.home.arpa 등 사설 이름·IP·비ASCII 호스트는 `unverified-destination`),
  서명자는 Apple·Mac App Store·Developer ID(개발 서명·그 밖은 `untrusted-signer`, Developer ID 앱의 자기 칸은 공증도 필요),
  원격 디버깅·자동화 실행 인자, grant owner의 자손, 개발자 도구·확장 페이지가 열린 창, 브라우저 설정의 「Apple Events의 JavaScript
  허용」이면 `automated-target`. 고정을 못 하면 창 없이 거절 영수증으로 끝난다. 창 전의 실패(grant·세션 없음, 상시 허용 정지 포함)는
  모두 notDispatched 거절이다. 호스트는 이 grant로 AI가 개발자 도구 키·메뉴나 `javascript:` 글을 보낸 앱에는 보내지 않고
  `refused:automated-target`으로 답한다.
- **경계**: 막는 것은 값이 AI 쪽(대화·MCP·로그·영수증)으로 가는 일이다. 같은 Mac에서 프로그램을 돌릴 수 있는 AI가 받는 페이지·앱을
  미리 조작했다면 거기서 읽힐 수 있다(사람이 직접 칠 때와 같다). 창의 안내도 그렇게 말한다.
- **영수증**: 다른 동작과 같은 상태에 `secret` 결과 낱말 하나가 붙는다 — `waiting`(창이 떠 있음, 상태 unknown), `entered`
  (dispatched-unverified), `cancelled`·`refused:<이유>`(refused), 몇 글자 친 뒤 멈춤(human-takeover, grant 멈춤), `unknown`(grant 멈춤).
  값·길이·글자는 영수증·응답·로그 어디에도 없다. 같은 requestId는 영수증만 읽고 창을 다시 띄우지 않는다. 창은 한 번에 하나다.
- **입력**: 사람의 「입력」 뒤 키·버튼이 떨어지면 HID 카운터 기준값을 읽고, 첫 키 전과 키마다 같은 순서로 다시 확인한 뒤 ASCII 자판의
  키 코드를 엔진의 표시와 함께 **고정한 프로세스에만**(`postToPid`) 보낸다(유니코드 문자열 이벤트 없음). 키마다 칸의 글자 수·커서가
  정확히 하나 늘 때까지 기다리고(최대 600ms), 아니면 `target-changed`로 멈춘다(들어간 키가 있으면 grant 멈춤). 칸이 글자 수도 커서도
  알려 주지 않으면 `unconfirmable-field`, 자판이 바뀌었으면 `input-source-changed`. Return은 「입력하고 제출」을 골랐을 때만.
  창은 스스로 키보드를 가져왔을 때만 1초 동안(버린 키마다 다시 세어) 키를 버리고, 글자를 버리면 칸을 비운다.
- **호환**: 둘 다 필수 operation이 아니다. 나열하지 않는 Control의 grant에는 호스트가 보내지 않고 `refused:unsupported`로 답한다.

### 시스템 권한 창 승인 — `scope-protected-inspect`·`scope-protected-press`·`scope-protected-status` (MCP 1.145.0, 2026-12-13)

사람 결정과 위협 모델은 `docs/claude/computer-use.md` 「시스템 권한 창 승인」에 있다.

- **읽기**: `scope-protected-inspect {grant, caller, hostBundles}`. 누르지 않고 requestId도 쓰지 않는다. 앞의 UserNotificationCenter 창
  하나가 조건을 모두 채워야 답한다: Apple 서명, 정적 글과 제목 있는 단추 1~3개, 다른 보안 표면 없음, 자기 확대 아님.
  답은 `{dialog: {dialogId, kind:"consent-alert", owner:"com.apple.usernotificationcenter", text, buttons}, image | imageUnavailable}`이다.
  거절은 `ProtectedApprovalRefusal`의 낱말이다.
- **누르기 요청**: `scope-protected-press {grant, caller, requestId, dialogId, button, hostBundles}`. 이 grant가 마지막으로 읽은 그 창이어야 한다
  (5분, 한 번). `button`은 그 창 단추 제목 중 하나다. Control은 창을 다시 읽어 dialogId가 같을 때만 자기 창을 띄운다.
  사람이 그 창의 단추를 직접 클릭한 뒤에만 `kAXPressAction`을 한 번 보낸다.
- **영수증**: 다른 동작과 같은 상태에 `approval` 낱말 하나가 붙는다.
  - `waiting`: 창이 떠 있음, 상태 unknown.
  - `pressed-verified`(confirmed), `pressed-unverified`(dispatched-unverified).
  - `declined-by-person`·`expired`·`refused:<이유>`(refused).
  - `unknown`(grant 멈춤).
  - 같은 requestId는 영수증만 읽는다. 창은 한 번에 하나이고, 기다리는 동안 다른 동작은 `process-busy`다.
- **거절**: `caller.lane`이 `remote`면 `remote-protected-unsupported`다. 창 전의 모든 실패는 notDispatched 거절이다.
- **호환**: 셋 다 필수 operation이 아니다. 나열하지 않는 Control에는 호스트가 보내지 않는다.

## 수명·전송 결과

v1/v2가 동시에 제어하지 않도록 native는 전역 scoped grant 하나만 허용하며 기존 창 grant와 상호 배제한다.
승인 대기를 여러 개 만들더라도 동시 제어 허용으로 바뀌지 않는다.
동작마다 관찰을 소모한다. 다음 별개 동작에는 새 관찰이 필요하며 같은 request ID는 재전송하지 않는다.

- `confirmed`: native가 해당 결과를 검증했다.
- `refused`: 전송 전에 거절했다.
- `dispatched-unverified`: 모든 이벤트 전송과 마지막 안전 검사가 끝났지만 의도한 UI 효과는 검증하지 못했다.
  grant는 유지하고 새 화면을 관찰해 결과를 확인한다. 작업 완료로 보고하지 않는다.
- `unknown` / `human-takeover`: 전송 여부·부분 실행 결과가 불명확하거나 사람이 개입했다. 제어를 중지하고 자동 재시도하지 않는다.
- 사람이 Control 막대의 「직접 하기」를 누르면 grant는 열린 채 `person`이 되고, 영수증 읽기 외 모든 에이전트 동작이 전송 전에
  `person-has-control`로 거절된다(중지·복구 행 없음, 관찰 무효). 돌려주는 길은 같은 막대의 「AI에게 넘기기」뿐이며 Control이 그 클릭이
  하드웨어 또는 서명된 원격 데스크톱 도구에서 온 것인지 확인한다. AI는 request-access나 재전송 대신 status를 기다린 뒤 새로 관찰한다.
  진행 중인 동작도 다음 입력 검사에서 멈춘다. 전송한 키나 버튼을 놓을 때까지 점유 표시는 유지하고, 부분 전송은 `unknown` 또는
  `human-takeover`로 정리한다.

### 호출 핸즈의 점유 표시 — `mark`·유지 grant (2026-12-20)

- 막대·디스플레이 배지·테두리는 v2 grant가 열려 있는 동안만 보인다. 호출(텍스트·음성) 핸즈는 단계마다 grant를 열고 단계 끝에 철회해
  표시가 1초 안팎으로만 떴다(그리고 카카오톡은 AI 단계가 읽기 전에 거절돼 grant가 아예 없었다). 이제 호스트는 호출 주인마다 전체 Mac
  grant 하나를 단계·앱을 넘어 유지하고 마지막 단계 15초 뒤(`LIVE_HANDS_HOLD_MS`), 「멈춰」·호출 종료 때는 바로 철회한다. 단계가 돌지
  않는 동안 다른 연결이 접근을 요청하면 바로 넘기고, 사람이 「직접 하기」로 쥔 grant는 넘기지도 되찾지도 않는다. Control이 grant를 하나도
  쥐지 않았다고 답하면(업데이트 재시작) 남은 유지 grant를 버리고 새로 연다.
- `scope-observe`의 선택 항목 `mark: true`(`elements`·`bundleId`와 함께, `elementFeatures`의 `mark`를 본 호스트만)는 **호스트 자신의
  핸즈 읽기**에만 붙는다 — AI의 observe에는 붙지 않는다. Control은 전체 Mac grant에서 그 읽은 앱의 앞 창을 마지막 동작의 창처럼 테두리와
  「AZ use」 표로 표시한다(더 새로운 쪽이 이긴다). 앱 범위 grant는 원래 그 앱의 창 전부를 표시한다. 이 필드를 모르는 Control은 거절하므로
  호스트는 `mark` 기능이 있을 때만 보낸다.

CGEventPost 자체는 앱의 처리 결과를 확인해 주지 않는다. 정상 이벤트 전송을 task 성공으로 승격하지 않는다.
반대로 정상 전송마다 사람의 재승인을 요구하는 영구 중지 상태도 만들지 않는다.
전송 전에 기존 SQLite에 원문 없는 복구 메타데이터를 FULL sync로 기록하고,
전송 완료 또는 명확한 미전송 영수증을 받으면 정리한다. 불명 기록은 재시작 뒤에도 남는다.
전체 Mac 불명 기록은 모든 앱, 앱 범위 불명 기록은 같은 앱의 v1/v2 작업을 원자적으로 막는다.
전체 Mac grant에서도 **한 앱을 겨눈 입력**(`scope-act`, `scope-focus-app`, `applicationId`를 붙인 click·key·text — Control이
그 앱에만 넣는다)의 불명 기록은 그 앱의 기록으로 남긴다. 그래서 그 기록이 남아 있는 동안에도 다른 앱을 겨눈 입력은 막히지 않는다.
**사람의 검토를 기다리지 않는다(2026-11-18, 사람의 결정: 「애초에 컴퓨터유즈 동의를 받았으니 컴퓨터유즈가 작동을 했어야」).** 동의는 grant다.
불명 기록이 있어도 새 grant는 막지 않는다. 살아 있는 grant의 성공한 관찰이 겹치는 v2 기록을 정리한다(reviewed). AI는 그 관찰로 결과를 판단한다.
재전송은 여전히 없다. 같은 requestId는 다른 grant에서도 거절하고(장부에 남는다), 다시 하는 것은 새 관찰에서 되지 않은 것이 분명할 때
새 requestId로 한 번뿐이다. v1 기록은 v1 호스트의 것이라 사람의 검토로만 푼다.

grant 하나의 동작 수에 64개 상한은 없다. 전체 영수증은 **최근 256개**만 보관하고(`ControlLimits.scopeReceiptsKept`),
그 grant가 쓴 requestId는 **모두** 기억해 다시 오면 보내지 않는다(Control `duplicate-request`). 밀려난 영수증을 물으면
없음이 아니라 별도 답을 준다 — Control `receipt-evicted`, MCP `{state:'evicted'}`와 다시 보내지 말라는 안내. 밀려나는 것은 결과가 정해진
영수증뿐이다(`unknown`·`human-takeover`는 grant를 멈추므로 항상 가장 최근이다). 기억하는 ID의 메모리 상한으로 승인 하나는 동작
**100,000개**(`scopeActionsPerGrant`)까지이며, 넘으면 전송 전에 거절하고(Control `receipt-limit`) 호스트가 grant를 끝내 새 승인을 받게 한다.

## OS 검증과 한계

Accessibility·Screen Recording·보안 입력·물리 사용자 활동·전면 앱·프로세스 세대·최상위 창과
화면 구성은 실제 작업 경계에서 다시 확인한다. 캡처의 await 전후도 검사하고 바뀌면 이미지를 버린다.
보호 UI·보안 입력·화면 잠금·사람 개입·판정 불가 시 입력하지 않는다.
물리 입력 판별은 HID 상태와 생성 이벤트의 별도 source를 사용하며 이를 무결점 격리라고 설명하지 않는다.
합성 이벤트는 private source로 만들고 `cgSessionEventTap`에 전달한다. 원격 제어 입력을 HID 장치 진입점에 넣어
물리 입력 근거를 오염시키지 않기 위한 선택이며, HID 유휴·카운터 검사 자체를 생략하거나 차이를 빼지 않는다.
Apple의 [입력 지점 정의](https://developer.apple.com/documentation/coregraphics/cgeventtaplocation)와
[source state 정의](https://developer.apple.com/documentation/coregraphics/cgeventsourcestateid)를 따른다.
합성 sink 회귀만으로 지원 macOS의 실제 카운터 동작을 증명하지 않으며 서명 설치본에서 별도 확인한다.
중단 영수증에는 제한된 안전 검사 코드(소문자·하이픈, 최대 60 bytes)만 포함할 수 있다. 원문 입력·화면·예외 메시지는
남기지 않으며, 코드가 있어도 `human-takeover`의 중지·다음 관찰 전 입력 거절·재전송 금지는 그대로다.
`human-active-idle`은 1.5초 유휴 조건(또는 유효한 시간 값) 거절, `human-active-events`는 관찰 이후 카운터 변화다.
어떤 코드도 이벤트가 사람에게서 왔는지 합성 전송에서 왔는지 증명하지 않는다. 1577·1578·1632 실기에서 session tap 전송 뒤
카운터는 그대로인 채 HID 유휴만 우리 이벤트 약 10ms 뒤 0이 됐다. 그래서(2026-10-31 사람의 결정) 입력은 두 길로 나뉜다.
- **배경 입력**(`type-text`, `key`, 누를 수 있는 컨트롤·텍스트 칸의 왼쪽 한 번 클릭): Accessibility 동작·값과 대상 프로세스로만 가는 키
  이벤트. 포인터·전면 앱·사람의 키보드 포커스를 쓰지 않으므로 사람의 활동을 보지 않고 사람과 충돌하지 않는다. 잠금·보안 입력·권한·
  대상 신원·범위·보호 오버레이·관찰 신선도는 매번 본다. AX 시간 초과와 전송 뒤 가드 실패는 `unknown`이다.
  글자·키의 대상은 그 앱 **자신의** 포커스(`AXFocusedUIElement`)다. Chromium·Electron 앱이 그 값을 비워 두면(`noValue`) 같은 pid의 앞 창
  (`AXFocusedWindow`) 아래를 요소 1024개·1초 안에서 찾아, 포커스된 비보안 `AXTextField/AXTextArea`가 **정확히 하나**일 때만 그 칸을 대상으로
  삼는다. 컨테이너·컨트롤·후보 여럿·보안 칸·읽기 실패·한도 초과는 `focus-unverifiable`이다. 값·제목·라벨은 읽지 않는다. 그런 앱이
  `AXManualAccessibility`를 설정 가능하게 내놓고 꺼 두었으면, 키보드 대상의 가드가 통과한 뒤 세션이 그 하나만 켜고 트리가 생길 때까지 최대
  3초 기다린다(메인 액터를 막지 않는다). 그 스위치를 내놓지 않는 앱(ChatGPT.app의 Codex, 2026-12-13)은 같은 조건으로 VoiceOver의
  `AXEnhancedUserInterface`를 대신 켠다 — 설정 결과가 성공이나 notImplemented면 켜졌을 수 있다고 보고, 기다림 안에 포커스가 읽히거나 값이
  참으로 읽힐 때만 남기고 아니면 곧바로 끈다. 기다림은 아무것도 증명하지 않으며 가드가 다시 판단한다. 세션이 멈추면 같은 프로세스 세대에
  켠 것만 스위치별로 끈다.
  **글자의 결과(2026-12-13)**: 대상 칸이 이름 있는 `AXTextField/AXTextArea`면 `type-text`·`act type`은 보내기 직전과 뒤의 그 칸 값을
  **메모리 안에서만** 비교한다(기록·반환·보관하지 않음, `TextEntryEvidence`). 값이 글자를 담게 바뀌면 `confirmed`, 그 밖에는
  `dispatched-unverified`다. Chromium 웹 콘텐츠는 `AXSelectedText` 쓰기에 성공을 답하고 버린다(`kReplaceSelectedText`를 처리하지 않음) —
  그래서 삽입 뒤 0.5초 동안 값이 **한 번도 바뀌지 않았다고 읽힌 때만** 같은 글자를 **한 번** 키 이벤트로 그 pid에 보낸다. 키마다 그 앱의
  포커스가 **같은 요소**인지 다시 본다(아니면 `focus-unverifiable`, 진단 `type-field`). 값을 못 읽음·10만 자 초과·다른 변화·취소면 다시
  보내지 않는다. 클립보드는 쓰지 않는다.
- **포인터 입력**(그 밖의 클릭, 스크롤, 끌기): 첫 이벤트 전에는 유휴 1.5초와 관찰 대비 카운터 불변, 첫 이벤트 뒤에는 카운터 불변만 본다.
  카운터 변화는 `human-takeover`이고 중지·다음 관찰 전 입력 거절·재전송 금지는 그대로다.
  - **포인터는 제자리로 돌아간다**(2026-11-22): 포인터는 사람의 것이다. 이벤트를 하나라도 보낸 포인터 동작이 끝나면, 관찰 이후 카운터가
    그대로이고 잠금·보안 입력이 없을 때만 동작 전 위치로 `mouseMoved` 하나를 같은 비공개 원본으로 보낸다. 이미 그 자리면 보내지 않는다.
    `human-takeover`로 끝났거나 카운터가 바뀌었으면 옮기지 않는다 — 사람의 움직임이 이긴다(3호 실측: 끌기 뒤 포인터가 끝점에 남았다).
  - **자기 이벤트는 사람이 아니다**: 3호(2026-11-22)에서 우리 끌기가 HID 유휴를 82.9초에서 1.4초로 되돌렸고 카운터 14종은 그대로였다.
    그래서 바로 다음 포인터 동작이 자기 입력 때문에 `human-active-idle`로 거절됐다. 포인터 동작이 위 조건(카운터 불변)으로 끝나면 마지막
    이벤트 시각과 그 카운터를 표시해 둔다. 다음 유휴 검사에서 카운터가 그 값과 같고 그 이벤트보다 새 입력이 유휴 시계에 닿지 않았으면
    (전달 지연 0.2초 허용) 1.5초 조건을 충족한 것으로 본다. 1.5초 기준·카운터 정확 비교는 그대로이며, 개별 이벤트의 출처를 판정하지 않는다.
    세지 않는 HID 입력이 그 0.2초 안에 들어오는 경우만 보이지 않는다(`ScopedOwnPointerInput`).
관찰과 캡처는 사람의 활동을 요구하지 않는다(잠금·보안 입력·전면 앱 세대·화면 구성은 그대로 묶는다).

v2 동작 영수증은 선택 필드 `guardSamples`를 가질 수 있다(Control의 `ScopedGuardSamples`). 두 물리 입력 검사가 비교하는 값만 읽고
표본은 최대 3개를 보관·전달한다 — `before`(그 동작의 첫 합성 이벤트 직전), `after`(이벤트 뒤 마지막 가드의 시작), `refusal`(가드가 처음 거절한 순간).
읽기는 이벤트 뒤 가드마다 일어나 마지막 값만 `after`로 남으므로 키 조합·드래그는 3번보다 많이 읽는다.
각 표본은 `idleMs`(HID 유휴, 0~600000, 유한·비음수가 아니면 -1), `sincePostMs`(그 동작이 마지막 이벤트를 넘기기 직전부터,
0~60000, `before`에는 없고 `after`에는 반드시 있다), `counters`(관찰 때와 달라진 카운터만 닫힌 이름 14개 → 1~99, 99는 99 이상,
-1은 감소, 벡터를 못 읽으면 `null`)다. 좌표·키 코드·문자·화면·예외 문구·토큰은 없다. 호스트(`scopeGuardSamples`)는 이 모양이
아니면 필드 전체를 버린다. 표본은 판정에 쓰지 않는다 — 1.5초 기준·정확한 카운터 비교·결과 상태·중지·복구 행·재전송 금지는
표본 유무와 무관하게 같다. 표본도 출처를 증명하지 않으며 실기 해석은 [docs/claude/computer-use.md](../../docs/claude/computer-use.md)에 둔다.
이 필드는 MCP 계약 1.71.0에서 더했다. 에이전트에게 보이려면 Control과 본 앱(호스트)이 모두 이 버전이어야 한다.
`counters: {}`는 읽기 실패가 아니다 — 세는 14종 모두 관찰 때와 같다는 뜻이다(바뀐 것만 싣는다). 읽기 실패는 `null`이다.

`refused` 영수증은 선택 필드 `guardReason`을 가질 수 있다(1.73.0). `reason`은 그대로 일반 코드(`guard-refused` 등)이고,
`guardReason`은 그 거절을 낸 네이티브 검사의 코드(`ScopedNativeSession`의 `actionFailureCode` — 대상 위치·키보드 전면·focus-app·오버레이)다.
소문자·하이픈 1~60 bytes만 싣고(Control `finishMutation`, 호스트 `computerUseScopeHost.ts`가 다시 검사), 원문·좌표·앱 이름은 없다.
`refused` 외 상태에는 붙지 않는다(`human-takeover`의 코드는 예전처럼 `reason`). 상태·중지·복구 행·같은 requestId 재전송 금지는 이 필드와 무관하게 같다.

잠금 근거는 IOKit registry root `IOConsoleLocked`가 **실제 CFBoolean false**인 것과,
같은 UID의 GUI console·loginDone을 함께 확인한다. 값 부재·타입 불일치·세션 부재를 unlocked로 해석하지 않는다.
`IOConsoleLocked`는 [Apple XNU 소스](https://github.com/apple-oss-distributions/xnu/blob/main/iokit/IOKit/IOKitKeysPrivate.h)에 있는
진단 키로 공개 SDK의 안정성 계약이 아니다. 지원 macOS 실측과 회귀가 필요하다.
분산 notification이나 protected-data/keybag 상태만으로 화면이 잠기지 않았다고 판정하지 않는다.

ScreenCaptureKit 필터와 OS 상태 검사는 원자적이지 않다. 두 검사 사이에 잠깐 나타났다 사라지는
보호창을 완전히 가린다고 보장하지 않는다. 캡처 전후 확인된 보호/불명 상태에서는 반환하지 않고,
새 보호 앱이 발견되면 캡처를 폐기한다. 입력 시 최상위 대상과 보안 상태를 별도로 다시 검사한다.

입력 대상은 창 목록에서 그 점을 덮는 맨 위 창이 아니다. 디스플레이 크기의 투명한 Dock 시트(제목 "Dock", Dock 레벨,
Apple 서명 `com.apple.dock`)가 모든 점의 맨 위에 있기 때문이다(2026-10-29 실측). 대상은 시스템 전체 손쉬운 사용 hit-test
(`AXUIElementCopyElementAtPosition`)가 답한 pid이고, 그 점을 덮는 창 중 Dock 시트만 건너뛴 첫 창의 소유자와 같아야 한다
(건너뛸 창 뒤에 아무것도 없으면 Dock 자신이어야 한다). 둘이 다르거나, hit-test가 실패·시간 초과하거나, 판정 뒤 창 목록·디스플레이·
대상 pid 세대·Dock 세대가 바뀌면 입력하지 않는다. 그래서 창 위에 걸친 Dock 타일, 바탕화면(Finder 데스크톱 창은 목록 밖),
메뉴 막대 클릭은 거절된다. **엔진 자신의 끌기 중에는 끌기 원본의 끌기 그림 창 하나만 같은 방식으로 건너뛴다**(2026-11-23):
끌기가 시작되면 원본 앱(Finder 등)이 끌리는 항목의 그림을 디스플레이 크기 창으로 맨 위에 띄우고(3호 실측: 제목 없음, 층 500
`.draggingWindow`, alpha 1, 디스플레이 전체), hit-test는 그 아래 앱을 답하므로 앱 사이 끌기의 중간 점이 모두 거절됐다. 건너뛰는 창은
시작 점 대상(끌기 원본)의 소유이고, 버튼을 누르기 직전 창 목록에 없었고, 층이 정확히 `.draggingWindow`, 제목이 비었고, 한 디스플레이의
frame과 같아야 하며(`ScopedOSGuard.dragImage`), hit-test가 원본이 아닌 앱을 답할 때만 건너뛴다(원본 위·바탕화면 위에서는 전과 같다).
건너뛴 뒤의 첫 창은 여전히 hit-test 주인이어야 하고, 판정 뒤 원본 프로세스 세대가 바뀌면 거절한다. 사람의 끌기·클릭·스크롤에는 없다.
hit-test가 통과하는 다른 앱의 큰 투명 floating 창 안쪽도 거절된다 — 예로 ChatGPT의 layer-3 창
(alpha 1)이 화면 오른쪽 약 1/4을 덮는데, 그 아래 점의 hit-test는 뒤의 Orca를 답했다(2026-10-29 실측). 화면에는 클릭을 받지 않는
창의 픽셀이 보이므로 건너뛰지 않는다. 통과 창을 허용할지는 별도 정책 결정이다. 보호 앱과 보안 화면(알림 권한 `UserNotificationCenter`, Gatekeeper `coreservices.uiagent`,
Touch ID `LocalAuthentication.UIAgent` 등)의 목록은 `Tests/ControlContract/protected-targets.json` 하나를 Swift 검사와
TS 테스트가 함께 비교한다 — 한쪽만 바꾸면 둘 다 실패한다.

보호 앱의 layer>0 창은 화면 어디에 있든 캡처·입력을 막는다. 예외는 본 앱(`com.intenet.agentstozbycs`)의 always-on-top 창
(「아젠투지 호출」, tao 레벨 5 또는 floating 3)이다. 그 창은 캡처 필터에서 빠지고, 그 위의 점은 보호 대상으로 거절되며, 활성화형 창이라
본 앱이 전면일 때만 키를 받는다(전면 보호 앱은 거절). 그래서 사람이 그 창을 연 채로 AI가 다른 앱을 제어할 수 있고, grant 동안
창을 숨기지 않는다. Control·시스템 설정·키체인·WindowServer의 layer>0 창, 본 앱의 다른 층(모달·팝업 메뉴), 보안 화면(층 무관)은 그대로 막는다.

## 검증 범위

서명 Swift/TS golden·변조·소유 연결·만료·관찰 소모·영수증·복구 DB·구형 helper 거절을 검사한다.
격리 Chromium/WebKit UI는 전체 Mac/앱/기존 창 선택과 pending-only 요청·종료·직접 복구 검토를 검사한다.
이 결과는 실제 TCC·생체 인증·OS 이벤트 전송·Hermes/Orca 작업 성공의 증거가 아니다.
공식 서명·공증·설치 뒤 별도 scope를 사람이 승인하고, 두 창 이동·입력·캡처·좌표·종료의 실제 결과를 기록한다.
수동으로 연 창·수동 승인과 앱이 자동으로 표시한 창의 증거를 구분한다.
