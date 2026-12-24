# 근무 모드

본창의 AgentsToZ 이름 아래 또는 「아젠투지 호출」 창 상단의 커피 버튼에서 켭니다.
30분·1/2/4/8/24시간을 선택하거나 1–1440분을 직접 지정하고 **근무 시작**을 누릅니다.
**연중무휴**를 고르면 종료 시각 없이 **지금 퇴근**을 누를 때까지 유지합니다 — 앱 재시작·업데이트 뒤 다시 켜지고, Mac을 재시동하면 로그인할 때 앱이 자동으로 열려 다시 켜집니다
(연중무휴를 시작하면 앱을 로그인 항목에 넣습니다. 로그인 화면에서 멈춘 재시동은 사람이 로그인해야 합니다 — 아래 「연중무휴 기억」·「재시동 뒤 앱 자동으로 열기」).
현재 시점부터 시간을 다시 시작할 수 있으며 **지금 퇴근**은 즉시 해제합니다.
자동 잠자기만 막으며 **화면도 계속 켜 두기**를 선택하면 화면의 자동 꺼짐도 막습니다.
Mac에서는 **덮개를 닫아도 계속 근무**를 함께 고를 수 있습니다(아래 절) — 전원을 연결하지 않아도 됩니다.
설정 창의 **현재 적용 상태**는 유휴 잠자기 방지·화면 유지·덮개 닫힘 근무와 Mac에서는 「Mac을 다시 켜면 앱 자동으로 열기」(로그인 항목)를 각각 표시합니다.
선택 중인 체크박스와 적용된 설정은 구분되며, **근무 시작/다시 적용**을 눌러야 변경됩니다(「자동으로 열기 켜기·끄기」 버튼만 바로 적용되는 별도 설정).
연중무휴 선택만으로 화면 유지나 덮개 닫힘 근무가 켜지지 않습니다. 덮개 닫힘 근무를 처음 선택하면 별도 OS 허용이 필요합니다.
화면 잠금·잠금 해제는 운영체제 설정을 따릅니다. 이 표시는 앱이 적용한 근무 설정이며 OS 잠금 상태나 전원 요청의 실시간 건강 검사는 아닙니다.

두 창은 같은 컴퓨터의 모드 하나를 공유합니다. 창을 닫거나 숨겨도 타이머는 유지되고,
시간 만료·앱 완전 종료 시 해제됩니다. 시간을 정한 근무는 앱을 다시 열면 꺼져 있고, 연중무휴만 되살아납니다.
덮개 닫힘 근무를 고르지 않으면 노트북 덮개 닫기·사용자가 직접 선택한 잠자기·배터리 부족·운영체제 전원 정책을 우회하지 않습니다.
24시간은 반복 일정이나 AI 자동 실행이 아니라 한 번의 절전 방지 시간입니다.
기한이 없는 세션은 worker가 만료시키지 않습니다.

### 연중무휴 기억 (2026-11-20)

예전에는 연중무휴도 저장하지 않아, 앱 업데이트·재부팅 뒤 근무 모드가 꺼진 채 화면이 10분 뒤 꺼지고 바로 잠겼다(이 Mac `pmset -g log` 실측:
18:31 재부팅 → 19:32 화면 꺼짐·잠김). 그래서 **사람이 고른 연중무휴만** 앱 데이터 `work-mode-always-on.json`에
`{version:1, keepDisplayOn, closedLid, loginItem}`로 남긴다(`src-tauri/src/work_mode/always_on.rs`, 임시 파일+rename. `loginItem`은 아래 「재시동 뒤 앱 자동으로 열기」 단계를 마쳤다는 표식).
- **지우는 것은 사람의 선택뿐이다** — 「지금 퇴근」이나 시간 근무로 바꾸면 지운다. 앱 종료(`shutdown`)는 assertion·덮개 스위치를 놓지만 기억은 지우지 않는다.
- 시작 때 worker가 덮개 스위치 복구 뒤 같은 세션을 되살린다. 덮개 부분은 허용·배터리·온도 검사를 새로 시작할 때와 똑같이 거치고,
  못 잡으면 연중무휴만 켜고 이유를 `lid.error`로 보인다. 전원 요청 자체가 실패하면 켜지 않고 이유를 보이며 기억은 다음 시작까지 남긴다.
- 시간 근무는 저장하지 않는다(종료 시각을 재시작 너머로 끌고 가지 않는다). 검증: `cargo test --lib work_mode`.
- 이것이 막지 못하는 것: **덮개 닫기**. 「화면도 계속 켜 두기」는 유휴 타이머만 막으므로 덮개를 닫으면 `Clamshell Sleep`으로 잠든다 —
  덮개 닫힘 근무(아래)를 함께 켜야 한다.

### 재시동 뒤 앱 자동으로 열기 (2026-11-22)

기억은 **앱이 시작될 때** 되살아나는데, 본 앱(`com.intenet.agentstozbycs`)은 로그인 항목이 아니었다. 이 Mac 실측(2026-11-22): 「다시 로그인할 때
창 다시 열기」를 끈 채 재시동하자 로그인 항목인 Orca·Plaud와 `SMAppService.mainApp`으로 스스로 등록한 AgentsToZ Screen은 돌아왔지만
AgentsToZ_byCS는 돌아오지 않아, 누가 앱을 열 때까지 근무 모드 assertion이 없었다. 앱이 떠 있던 밤에는 「AgentsToZ Work Mode」
`PreventUserIdleDisplaySleep`이 20분마다 화면 보호기를 막은 기록이 있다 — 빈틈은 재시동 뒤 앱이 시작되지 않는 것 하나였다.
- **연중무휴를 새로 시작할 때** 로그인 항목(「로그인할 때 자동으로 열기」, `SMAppService.mainApp`, macOS 13+)이 꺼져 있으면 켠다
  (`src-tauri/src/work_mode/login_item.rs`, ObjC 다리 `src-tauri/native/login-item/LoginItemBridge.m`). 연중무휴의 약속이 「재시동해도 이어진다」이고
  그 약속은 앱이 열려야 지켜지기 때문이다. 그래서 숨기지 않는다 — 연중무휴를 고르면 보이는 안내(`alwaysHint`)가 시작 전에 이것을 말한다.
- **별도 설정이다.** 현재 적용 상태의 「Mac을 다시 켜면 앱 자동으로 열기」 줄과 「자동으로 열기 켜기·끄기」 버튼으로 사람이 언제든 바꾼다(바로 적용 —
  근무 시작을 누를 필요 없음). 「지금 퇴근」·시간 근무·실행 중인 연중무휴 다시 적용·앱 재시작은 이것을 바꾸지 않는다 — 한 동작이 다른 기능을
  몰래 바꾸지 않게, 그리고 사람이 끈 것을 되돌리지 않게. 다시 켜는 것은 연중무휴를 **새로** 시작할 때뿐이다.
- 이 기능 전에 저장된 연중무휴(파일에 `loginItem` 표식이 없음)는 업데이트 뒤 첫 시작에서 같은 단계를 **한 번** 거치고 표식을 남긴다 — 이미 연중무휴인
  Mac이 다시 누르지 않아도 되게. 그 뒤 사람이 끄면 재시작해도 그대로다.
- macOS가 승인을 기다리면(`requiresApproval` — 예전에 시스템 설정에서 끈 적이 있을 때) 다시 등록하지 않고 「시스템 설정에서 허용 필요」와
  「로그인 항목 허용하기…」(`SMAppService.openSystemSettingsLoginItems()`)를 보인다. 열렸는지는 macOS가 알려 주지 않으므로 「요청했어요」라고만 말하고,
  창에 다시 포커스가 오면 상태를 다시 읽는다. 읽기는 등록하지 않는다.
- 등록이 실패해도 연중무휴는 켜진 채 이유만 보인다(근무 시작을 실패로 만들지 않는다). 설치된 `.app`이 아닌 실행(`tauri dev`·`cargo test`)과
  Windows·Linux는 `unsupported`로 줄을 숨긴다 — 개발 실행 파일이 사람의 로그인 항목에 들어가지 않게.
- **아직 못 하는 것**: 재시동이 FileVault·로그인 화면에서 멈추면 사람이 로그인해야 한다 — 로그인 항목은 로그인 뒤에야 열린다(정전·OS 업데이트 뒤
  무인 복구는 자동 로그인 설정에 달려 있다). 로그인 때는 본창이 평소처럼 뜬다 — Screen처럼 로그인 실행을 알아보고 조용히 시작하는 경로는 본 앱에 아직 없다.
- 설치 앱 실기로 확인할 것: 연중무휴 시작 뒤 시스템 설정 › 일반 › 로그인 항목에 AgentsToZ_byCS가 보이는지, 재시동·로그인 뒤 앱이 열리고 근무 모드가
  연중무휴로 켜져 있는지(`pmset -g assertions`에 「AgentsToZ Work Mode」).
- 검증: `cargo test --lib work_mode`(Fake로 등록 규칙·승인 대기·실패·퇴근·시간 근무·옛 파일 1회 — 실제 SMAppService는 부르지 않는다),
  `bun test --cwd tests work-mode-login-item.test.ts`, `bun tests/work-mode-ui.mjs`.

Mac은 프로세스 소유 IOKit assertion, Windows는 Power Request handle을 사용합니다.
OS가 프로세스 종료 시 요청을 회수합니다. 덮개 닫힘 근무의 `SleepDisabled` 하나를 빼면 전역 전원 설정·보안 잠금·사용자 입력은 수정하지 않습니다.
웹 포털·iPhone에서 호스트 전원을 제어하지 않으며 Linux 데스크톱은 미지원으로 표시합니다.

타이머는 Rust 단일 worker가 소유하고 renderer와 독립적으로 만료됩니다. 유휴 worker는 condition
variable에서 대기하고, 실행 중 최대 30초 단위로 벽시계·monotonic deadline을 확인합니다.
화면은 이벤트·다시 포커스 시 조회와 실행 중 보이는 창의 30초 조회만 사용합니다.
요청 실패 시 기존 모드를 보존하며 결과 revision이 오래된 화면 응답은 버립니다.

플랫폼 계약: [Apple IOKit](https://developer.apple.com/documentation/iokit/kiopmassertiontypepreventuseridlesystemsleep),
[Windows PowerSetRequest](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest).

## 덮개를 닫아도 계속 근무 (Mac, 2026-10-24)

assertion(`PreventUserIdleSystemSleep`)은 유휴 타이머만 막고 덮개 스위치는 막지 못합니다 — Caffeine·KeepingYouAwake류가
모두 같은 한계입니다. Apple이 지원하는 덮개 닫힘 사용은 전원+외부 모니터+입력 장치(클램셸)뿐이고, 그 밖의 길은
문서에 없는 `pmset -a disablesleep 1`(커널 `SleepDisabled`) 하나입니다(`man pmset`에 없음, 이 Mac에서 확인).
Amphetamine(+Enhancer)·lidawake·Sleepless·Insomnia가 모두 이 스위치를 씁니다 — 차이는 **누가 root로 켜고, 앱이 죽으면 누가 끄느냐**입니다.

- **권한**: 처음 한 번 macOS 암호 창(`osascript … with administrator privileges`)으로 `/private/etc/sudoers.d/agentstoz-lid-awake`에
  `<사용자> ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1` **두 명령만** 둡니다(Sleepless 방식).
  root 셸이 규칙을 점(.)이 든 임시 이름으로 직접 쓰고 `visudo -c`로 검사한 뒤에만 제자리로 옮깁니다 — 사용자 쓰기 가능 파일을 root로 읽지 않습니다.
  lidawake식 SMAppService root 도우미는 Developer ID 서명이 필요한데 설치 앱이 ad-hoc 서명(Team ID 없음)이라 지금은 쓸 수 없습니다.
  「허용 지우기」가 규칙과 감시 항목을 지웁니다(덮개 닫힘 근무가 켜져 있으면 거절).
- **위험과 소유**: assertion과 달리 `SleepDisabled`는 앱이 죽어도, 재부팅해도 남습니다(가방 속 과열·방전). 그래서 앱은
  `<앱 데이터>/work-mode-closed-lid.owner` 표식(내용 = pid, 수정 시각 = 15초 심장박동)을 **먼저** 쓰고 스위치를 켠 뒤 다시 읽어 확인합니다.
  표식이 있을 때만 「우리가 켠 것」이고, 다른 앱이 이미 켜 둔 스위치(`external`)는 끄지 않습니다.
- **끄는 길**: 지금 퇴근·시간 만료·앱 정상 종료(worker) / 앱 크래시·멈춤·재부팅 — 사용자 LaunchAgent
  `com.intenet.agentstozbycs.lid-awake-guard`(로그인 시 + 30초마다)가 pid가 죽었거나 심장박동이 90초를 넘으면 `sudo -n pmset -a disablesleep 0`
  / 다음 앱 시작(남은 표식 복구). 끈 뒤 덮개가 닫혀 있고 Apple 정책상 잠들 상황(`AppleClamshellCausesSleep`)이면 `pmset sleepnow`.
- **안전 조건**(worker가 15초마다): 배터리로 도는 것 자체는 막지 않습니다(2026-10-24 결정 — 전원을 연결하지 않아도 계속 근무해야 한다).
  대신 **배터리가 5% 이하**(`pmset -g batt`, 전원일 때는 해당 없음)면 해제하고 `lowBattery`(세션은 계속, 충전하면 다시 켬) — 스위치가 켜진 동안에는
  macOS의 저전력 잠자기도 막히므로, 그대로 두면 0%에서 하드 종료되어 진행 중이던 작업이 사라집니다. 읽지 못하면 놓지 않습니다(열·감시 항목이 남아 있다). 열 압력 heavy 이상
  (`com.apple.system.thermalpressurelevel` ≥ 2 = `thermalState` serious)이면 해제하고 그 세션에서는 다시 켜지 않음(`hot`).
  해제가 실패하면 `active`와 오류를 그대로 보여 주고 다음 박동에 다시 시도합니다(표식이 남아 감시 항목도 재시도).
  박동마다 스위치를 다시 읽어, 감시 항목(멈춘 박동)이나 사람이 밖에서 끈 경우에는 다시 켜지 않고 오류로 알립니다 — 꺼진 스위치의 표식을 박동이 되살리지 않게.
- 덮개 닫힘 근무가 켜져 있는 동안에는 직접 잠자기(Apple 메뉴)도 되지 않습니다. 외부 모니터+전원이 있으면 macOS 자체 클램셸로 이미 깨어 있습니다.
- 휴대폰·웹·MCP에서는 여전히 켜고 끄지 않습니다. 덮개를 닫은 Mac은 기존 원격 제어(포털·LAN·릴레이)로 워크룸을 다룹니다 — 화면이 필요 없습니다.

### 검토: 덮개 닫힌 Mac을 아이폰·아이패드로 (블루투스)

- iOS 앱은 블루투스 HID(키보드·마우스)를 열 수 없습니다(CoreBluetooth가 HID 서비스를 막음) — 아이폰을 Mac 입력 장치로 쓰는 길은 없습니다.
- 블루투스로 화면 전송은 대역폭이 모자라 현실적이지 않습니다. BLE로 명령만 보내는 것은 가능하지만, 에이전트가 어차피 인터넷을 써야 하고
  인터넷이 되면 기존 원격 제어가 낫기 때문에 새 보안 면을 만들 이유가 없습니다.
- 화면이 꼭 필요하면 Jump Desktop·화면 공유를 Wi-Fi로 씁니다. 모니터 없이 덮개를 닫으면 검은 화면 보고가 많아(Jump도 공식 미지원)
  실측이 필요하고, 안 되면 가상 모니터(HDMI 더미 플러그 등)가 필요합니다. Sidecar가 덮개를 닫은 뒤에도 유지된다는 근거는 찾지 못했습니다.

참고: [Sleepless](https://github.com/Aboudjem/Sleepless) · [lidawake](https://github.com/zayco-it/lidawake) ·
[Insomnia 소개](https://www.bgr.com/2288592/insomnia-open-source-app-keep-mac-awake-with-lid-closed/) ·
[Jump Desktop 덮개 닫힘](https://support.jumpdesktop.com/hc/en-us/community/posts/4405077338381-Mac-Closed-Lid) ·
[iOS HID 제한](https://developer.apple.com/forums/thread/725238)

검사: `cargo test work_mode`(실제 Mac assertion 획득·해제, 덮개 규칙 — 전원·열·외부 소유·인계·실패 재시도 — 와 감시 스크립트의 판정,
`visudo -c`·`plutil -lint`·`sh -n`·`osacompile`로 생성물 검증 포함 — root와 실제 스위치는 건드리지 않음), `bun tests/work-mode-ui.mjs`
(Chromium/WebKit 화면·입력·실패·동기화·280px 배치·허용 취소/허용·덮개 상태). 실제 덮개를 닫는 확인은 설치 앱에서 사람이 합니다. Windows 실기 검증은 실제 Windows PC에서 수행합니다.
