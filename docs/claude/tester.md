# 버전 일괄 갱신 · 프로젝트 테스터 · 페르소나

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 화면 검사 서버 종료

`scripts/check-maintainer-web.ts`의 브라우저 검사는 고정 소스를 사용하므로 `vite.config.ts`의
`maintainer-test` 모드에서 파일 감시를 끈다. Vite가 인라인 옵션의 `watch: null`을 구성과 병합할 때
건너뛰므로 러너는 서버를 열기 전에 최종 구성에서 감시가 꺼졌는지 확인한다. macOS에서 감시가 켜지면
모든 화면 검사가 통과해도 종료 시 FSEvents 정리를 기다리다가 검사 시간이 초과될 수 있다.
일반 개발 모드의 감시는 개발 서버 설정을 그대로 따른다.

## 휴대폰 화면 검사의 시간 예산 — 나란히 돌린다 (2026-12-06)

`web-mobile` 묶음(매니페스트 한도 1500초)이 main에서 시간 안에 끝나지 않았다. J5-0 실측(f02837a40)에서 하위 실행
`remote-phone-recovery`가 자기 한도 900초에 걸려 188회 중 149회(전부 통과)에서 끊겼고, 묶음은 1645초였다. 실패가 아니라 시간
문제다 — M3(12-05)가 `tests/remote-phone-layout.e2e.mjs`에 검토 사례 17곳(+570줄)을 더했고, 그중 진행 띠(`tp-`) 사례만
따로 돌려도 50회·227초였다.

- **고친 방법**: `scripts/check-maintainer-web.ts`의 `runSideBySide`가 휴대폰 매트릭스(`remote-phone-layout`)와 엔진별 복구
  여정(`remote-phone-recovery-webkit`·`-chromium`)을 **동시에** 돌린다. 셋은 브라우저·요청 가로채기(Playwright route라 고정
  포트가 없다)·증거 폴더·시간 한도를 하나도 나누지 않는다. 결과는 여전히 실행마다 한 줄이고, 함께 도는 실행의 출력은 줄마다
  `[id]`가 붙는다. 나머지 하위 실행은 예전처럼 하나씩 돈다.
- **약하게 만든 것은 없다**: 사례·단언·한도(각 900초)가 그대로이고, 모든 사례가 WebKit과 Chromium 둘 다에서 돈다. 예전
  `remote-phone-recovery` 한 줄이 엔진별 두 줄로 나뉘었을 뿐이다.
- **실측(j51, 같은 커밋 + 이 변경, 2026-12-06)**: 묶음 **1063초**. 매트릭스 254초, 복구 WebKit 567초(94회)·Chromium
  478초(94회), 전부 통과, 키체인 창 0회. 하위 실행 시간의 합은 1777초다 — 나란히 도는 셋의 벽시계는 가장 느린 WebKit 복구
  하나만큼 든다.
- **사례를 더할 때**: 결과 JSON의 엔진별 `durationSeconds`를 본다. 한 엔진이 900초에 가까워지면 한도를 올리기 전에 사례를
  기존 여정에 접어 넣고, 묶음 합계가 1500초 안인지도 본다. 검사 목록은 96칸으로 꽉 차 있어 새 검사 ID를 더할 수 없다.
- `tests/workroom-turn-progress.e2e.mjs`(`tp-`)·`workroom-phone-answer.e2e.mjs`(`pa-`)·`workroom-last-reply.e2e.mjs`(`lr-`)는
  개발자가 한 무리만 빨리 돌리는 포장이다. 그 사례들은 복구 실행(`PHONE_LAYOUT_REVIEW=''`는 전부) 안에서 이미 돈다 — 검사
  목록에 따로 넣지 않는다.

### WebKit 새로고침은 `reloadPage`로 (2026-12-06)

WebKit은 새로고침 순간 옛 문서가 기다리던 fixture RPC를 페이지 오류
(`/fixture-offline.supabase.co/rest/v1/rpc/portmgr_remote_control_controller_… due to access control checks.`)로 보고한다.
릴레이가 약 1초마다 읽어서 어느 새로고침이든 걸릴 수 있다 — `rooms-original-question-after-reload`가 고치기 전 WebKit 12회 중
1회, j51 묶음에서 1회 이것 하나로 실패했다. 고친 뒤 WebKit 30회·Chromium 3회 모두 통과했고, 같은 도우미를 쓰는
`records-checking`·`workroom-vault-recovery`도 두 엔진에서 각 3회 통과했다. `tests/remote-copy-states.e2e.mjs`의 새로고침은 `reloadPage(page, errors, options)`로만
한다. 새로고침 전 오류는 그대로 실패이고, 새로고침 사이에는 **WebKit에서 정확히 그 문구만** 빼 두며, 다른 오류는 여전히
실패다. 새 시나리오에서 `page.reload()`를 직접 부르지 말 것.

### 2026-12-06 App 통합의 검사 접어 넣기 — 새 ID 없이 (2026-12-07)

검사 목록이 96칸으로 꽉 차 있어 통합 패키지(세션 팔레트·자동화·워크트리 정리 검토·기기 백업·커뮤니티 진단·휴대폰 직접 안내)의 테스트를
**기존 검사에 접어 넣었다**: `dock-notices-sessions-contracts`(통합 배선·팔레트 세션·호버 카드·이음매·열기 요청), `phone-workroom-history-contracts`
(시간순 모델), `community-threads`(자동화 모델), `platform-recovery-contracts`(워크트리 정리 검토), `platform-cli-contracts`(기기 백업 여섯 개),
`essential-contracts`(커뮤니티 휴대폰 진단), `ops-requests`(휴대폰 직접 안내). 화면 검사 둘(`tests/automations-panel.e2e.mjs`,
`tests/worktree-cleanup-review.e2e.mjs`)은 quick의 `workroom-effort-screen`이 돌리는 `tests/desktop-effort-phase-ui.mjs`에 붙이고(한도 300초),
`scripts/check-maintainer-web.ts`의 `computer-use` 묶음에도 넣었다. `remote-copy-states`의 `workroom-community-only` 시나리오도 `web-mobile`에 넣었다.
- 경로 칸이 32로 찬 검사(`dock-notices-sessions-contracts`)에는 경로를 더하지 않고, 같은 파일을 보는 `web-workroom`에 넣었다. 팔레트 파일 넷은
  `src/*ommandPalette*` 하나로 묶었다(`fnmatchcase`라 대소문자를 가린다 — `CommandPalette`·`commandPalette`·`useCommandPalette` 모두 맞는다).
- **함정 — 우산 러너는 `port:0`인데 Vite는 0을 5173으로 바꾼다**(`vite.config.ts` 주석). 두 e2e가 `5173`을 거절하고 있어 우산에 넣으면
  「Owned fixture origin required」로 실패했다. 지금은 형제 스크립트처럼 `3001`과 사람의 고정 개발 서버 `9000`만 거절한다 — 5173에서 뜬 서버는
  우산이 직접 연 것이다(5173이 이미 쓰이면 Vite가 다음 포트로 간다).
- **전수 클릭 기준선을 통합 브랜치에서 다시 썼다(2026-12-07).** 옛 기준선으로 돌리면 새 대상 15개(보고만)와 **사라짐 3개(실패, exit 1)**였다.
  사라짐 셋을 하나씩 확인한 뒤에 `click-sweep --update`를 했다 — 셋 다 기능이 없어진 것이 아니다:
  ① `dialog(찾기)/#_r_o_-list>#command-palette-row` → `#_r_p_-list` — 팔레트 목록 id가 React `useId`라 트리에 훅 하나가 늘면 글자가 밀린다.
  ② `session-directory/session-directory-device>button:다시 확인` → `#session-directory-view-panel/…` — 「기기별 | 시간순」 탭 패널이 감쌌다.
  ③ `workspace-tools-collaboration>#pinned-commands-manage` — 버튼은 그대로 있다. 「자동화」가 한 줄을 더해 규격 명령 줄이 내려갔고, 검사 중
  포인터가 규격 명령 위에 머물러 뜬 미리보기 팝오버(`prompt-preview`)가 줄바꿈된 「명령 관리」의 가운데를 덮는다(Chromium 1440×900 탐침으로
  확인 — `elementFromPoint`가 팝오버 문단). 엔진은 가려진 것을 대상으로 세지 않으므로 **이 버튼은 지금 전수 클릭이 누르지 않는다** — 커버리지
  손실이다. 사람은 포인터를 옮기면 팝오버가 닫혀 누를 수 있다. 되찾으려면 엔진이 대상 열거 전에 포인터를 치우거나, 미리보기가 줄바꿈된 형제를
  덮지 않게 해야 한다(따로 할 일).
  main이 이 브랜치보다 앞서 화면을 바꾸면 합친 뒤 main에서 한 번 더 `--update`한다.
- **RC(`claude/integration-20261206`)에서 Windows OPS 수신 브랜치까지 합친 뒤(2026-12-07)** 그 브랜치의 새 테스트 셋도 새 ID 없이 접었다:
  `ops-requests`에 `windows-ops-receiver`·`main-link-restart-notice`, `community-threads`에 `hall-report-supersede`(같은 검사의
  `hall-report.test.ts` 옆). 패키지들이 고쳤지만 어느 검사에도 없던 테스트도 함께 넣었다 — `remote-portal-home`·`remote-control-internet-hosting`
  (`ops-requests`), `orca-worktree-removal-safety`·`worktree-api-isolation`(`platform-recovery-contracts` — 패키지 C 노트는 「이미 들어 있다」고
  했지만 실제로는 없었다), `codex-auto-remember-api-wiring`(`essential-contracts`), `windows-authenticode-build`(`macos-distribution-contracts`,
  이름과 달리 배포 빌드 계약 묶음이다).
  - `ops-requests`의 경로 칸이 32로 차 있어 같은 파일만 맞는 글롭 둘로 줄였다: `src/opsRequest*`+`src/OpsRequest*` → `src/[Oo]psRequest*`,
    `src/agentstozRooms*`+`src/agentstozRoomRouter.ts` → `src/agentstozRoom*`(맞는 파일 집합이 바뀌지 않는 것을 `git ls-files`로 확인).
    빈 두 칸에 `src/[Ww]indowsOps*`·`src/*ainLinkRestart*`(`mainLinkRestartNotice.ts`·`useMainLinkRestart.ts` 둘 다)를 넣었다.
  - **함정 — 경로 앞의 `./`는 영원히 맞지 않는다.** 러너는 `fnmatchcase(바뀐 경로, 패턴)`이고 바뀐 경로는 `tests/…`로 온다. `community-threads`의
    `./tests/hall-report.test.ts`가 그래서 한 번도 그 검사를 고르지 못했다 — `tests/hall-report*.test.ts`로 고쳤다. argv의 `./tests/…`는 문제없다.
  - 전수 클릭: 합친 RC로 기존 기준선과 비교하면 518개 대상·470회 클릭, 새 오류·반응 상실·사라짐 0, 새 대상도 0이었다(Windows 브랜치는
    데스크톱 웹 화면에 보이는 것을 더하지 않는다 — 수신 안내는 Windows 설치본, 도크 배너는 Mac 앱에서만 뜬다). `--update`로 다시 쓴 기준선은
    대상 키 518개가 같고 강한 반응도 같으며, 바뀐 것은 배경 요청 목록과 약한 `network` 반응뿐(실행마다 오가는 값)이다.
- **휴대폰 A·B 브랜치를 합친 뒤(2026-12-07)** origin/main 대비 RC가 더한 테스트를 전부 대조해 어느 검사에도 없던 것을 새 ID 없이 접었다:
  `phone-workroom-history-contracts`에 `remote-history-groups`·`remote-last-session-return`과 A가 고친 `remote-agents-activity`·
  `remote-fleet-activity`(전부터 어느 검사에도 없었다), `community-threads`에 M6 여정 하네스의 순수 부분 `perf-journey-steps`·`-desktop`·`-phone`
  (그 옆의 콜드 패스 성능 계약과 함께). 여정 ④ 탭 화면 `tests/remote-workroom-push-tap.e2e.mjs`는 `web-mobile` 묶음이 이미 만드는 릴레이 포털로
  **Chromium에서** 돈다(약 30초). WebKit 쪽은 로그인 키체인의 WebCrypto 마스터 키가 필요해 여전히 손으로 돌린다(`limits`).
  - 경로 칸: `community-threads`는 `src/communitySeatP*`·`src/[Mm]obileWorkspace*`, `web-mobile`은 `tests/remote-fleet-*.e2e.mjs`·
    `src/RemoteFleet*.tsx`·`src/RemoteAgent*`·`tests/remote-workroom-[ip]*.e2e.mjs`로 합쳤다(맞는 파일 집합이 같은 것을 `git ls-files`로 확인).
    `tests/remote-workroom-restart.e2e.mjs`는 M5-11 테스트가 글자 그대로 고정하므로 글롭에 넣지 않았다. 새 칸에는 `tests/fixtures/remote-phone/*`
    (휴대폰 가짜들 — e2e와 `perf-journey-phone`이 가져온다), `scripts/perf/journeys/*`·`tests/perf-journey-*` 등을 넣었다.
  - `tests/workroom-history-turns-remote.test.ts`의 「RC 2026-12-07 tester coverage」가 이 배치를 fnmatchcase와 같은 규칙으로 지킨다.

## 실패 요약 — AI에게는 실패한 검사와 이유만, 전체 출력은 보고서에 (2026-12-19, 러너 1.11.0)

실제 실패 8건을 보니 MCP가 주던 출력 앞 2,000자에 원인이 있던 것은 3건, 인계문의 뒤 3,000자에 있던 것은 5건이었다.
- **만드는 곳은 러너 하나다**: `failure_digest(output, limit=2000)`가 실패한 이름·이유·diff·프로젝트 파일 위치를 먼저 담고, 남은 분량을
  그 주변 줄로 채운다. 보고서의 `failure` 칸에 들어가고 터미널·인계문·MCP·분할 실행이 같은 값을 쓴다. 원래 출력 `output`은 그대로 남는다.
- **판정은 바꾸지 않는다.** 통과·실패는 종료 코드뿐이고, 요약은 비밀 지우기 뒤에 만든다. 알아볼 실패 줄이 없으면 출력의 끝을 준다.
- **에이전트용 보기**: MCP `get_tester` 답은 `src/testerAgentView.ts`를 거친다 — 통과한 검사는 개수만, 실행되지 않은 검사는 원인별 한 줄,
  `latest`와 `latestRun`이 같은 실행이면 한 번만 싣는다. 데스크톱 화면과 휴대폰이 읽는 답은 그대로다.
- ⚠️ **형식별 정규식을 더해 점수를 올리지 말 것.** 처음 구현은 자기가 본 사례에서 28/28이었지만 새로 만든 묶음에서는 11/16이었다.
  올린 것은 규칙이 아니라 남은 분량을 실패 주변으로 채운 것이었다. 고치면 **구현을 보지 않은 작성자가 만든 새 묶음**으로 다시 잰다.
- 같은 검사가 세 번 고쳐도 실패하면 멈추고 사람에게 알린다 — 러너의 `TESTER_INSTRUCTIONS`가 모든 AI에 같은 문장을 준다.
- 검증: `tests/maintainer/test_maintainer.py`의 `failure_digest`·`handoff` 검사, `tests/tester-agent-host.test.ts`의 에이전트용 보기 검사.

## 버전 붙은 기능의 일괄 갱신

장기기억 에이전트(`CURRENT_MEMORY_AGENT_VERSION`)와 저장소 워크플로
(`CURRENT_REPOSITORY_WORKFLOW_VERSION`) 둘 다 installed/current 버전을 갖는다.
**버전을 올리면 이미 설치된 프로젝트가 한꺼번에 뒤처진다** — 실측으로 기억 30/31,
워크플로 36/49가 구버전이 됐고, 갱신 버튼은 프로젝트 패널 안에만 있어 66번 열어야 했다.

- 헤더의 `업데이트 N` 배지(`src/components/BulkUpgradeButton.tsx`)가 백로그가 있을 때만 뜬다.
- `POST /api/upgrade-status` — 전체 폴더를 **서버에서 1회 스윕**. 프로젝트당 왕복 금지.
- `POST /api/upgrade-batch` — `target`('memory'|'workflow') 직렬 실행, **프로젝트별 성공/실패**
  개별 반환. 부분 실패는 부분 실패로 보고한다.
- 스캔은 **폴링하지 않는다.** 백로그는 앱을 새로 깔 때만 바뀌는데 파일시스템 작업은 매번 든다.
- 집계 대상은 활성 섹션이 아니라 **전체 프로젝트 목록**이다.
- ⚠️ 새로 버전을 붙이는 기능을 만들면 이 두 엔드포인트에 함께 등록할 것.
- **프로젝트 테스터도 이 백로그에 든다**(target `tester`). 상태 스윕은 `.agentstoz/tester-agent.json`의
  `templateVersion`만 읽고(프로젝트마다 Python을 띄우지 않는다), 갱신은 `TesterAgentHost.ensure()`가 한다 —
  ensure가 자기 워크스페이스 lease를 잡으므로 batch의 공용 `withManagedWorkspaceLease`로 감싸지 않는다(자기 자신을 막는다).
  테스터가 **없는** 프로젝트는 백로그가 아니다(그러면 배지가 130개가 된다) — 설치는 아래 자연어 경로가 맡는다.

### 페르소나 검사 — 공통 러너의 `personas` 동작 (러너 1.5.0, 2026-10-08)

사용자 목표(페르소나)를 실제 테스트에 묶는 검사가 **공통 러너에 들어갔다** — 예전에는 이 저장소의
`scripts/persona-tests.py`에만 있어 다른 프로젝트는 쓸 수 없었다. 이제 어느 프로젝트든 자기 카탈로그로 쓴다.
**판정은 테스트의 종료 코드뿐이고 러너는 AI를 부르지 않는다.**

- **카탈로그**: 프로젝트 계층 `.agentstoz/personas.json`(그 프로젝트 Git 소유). 이 저장소는 옛
  `tests/personas/catalog.json`을 그대로 읽고, 둘 다 있으면 거절한다. `schemaVersion:1`, 페르소나마다
  `{id, goal, tests[], explore?}`이고 모르는 키는 거절한다.
- **근거 항목 세 가지**(언어·도구 중립): `{"check":"<maintainer.json 검사 id>"}`(kind 기본 contract — 화면 근거로
  부풀리지 않는다), `{"argv":[...],"kind":"contract|screen",…}`(kind 필수, `{python}`·`{root}`·`{env:X}` 자리표시자),
  그리고 옛 단축형(`*.test.ts` → `bun test`, `*.mjs` → 화면 스크립트).
- 옛 규칙은 그대로 옮겼다: **빈 `tests`는 거절**(`all([])`이 True라 이름만 추가한 페르소나가 0회 실행으로
  통과했다), id 중복·경로 탈출·심링크 거절, 종류별 제한 시간, 같은 명령은 한 번 실행해 나눠 붙임, 화면 근거가
  없으면 「source contracts only, no rendered screen」.
- 명령: `personas list|run|brief <id>|observe <id> --findings <파일>`. 카탈로그가 없으면 `run`은 **종료 코드 78**
  (「통과도 실패도 아님」 — 깨진 것과 구분). 결과는 일반 실행 보고서·이력에 프로필 `personas`로 남고, `inspect`·
  `capabilities`가 페르소나 지원을 알린다. 이 저장소의 `persona-tests.py`는 러너를 부르는 얇은 래퍼다.
- **AI 탐색은 초안으로만 넘어간다(3단계).** `personas brief`가 목표·`explore.successCriteria`·`forbidden`·기존 근거·
  보고 형식을 담은 브리프를 만들고, 앱(ProjectTesterPanel 「AI 탐색 초안」)과 MCP(`prepare_tester_handoff`의
  `mode:'explore'`+`personaId`)가 그것을 **워크룸 초안**으로 넣는다 — 보내지 않고 저장하지 않는다(16,000바이트·safeText).
  브리프는 AI에게 ① 실제 화면을 조작하고 ② 결함마다 근거를 남기고 ③ 확인된 결함을 **결정적 회귀 테스트로 만들어
  그 페르소나의 `tests`에 추가**하고 ④ 탐색 자체를 PASS/FAIL로 보고하지 말라고 한다.
- ⚠️ **탐색 결과는 판정에 들어가지 않는다.** `observe`는 `.agentstoz/maintainer/exploration/<id>/`에
  `exploratory/observed`로만 쓰고 실행 보고서·이력·통계에 넣지 않는다. 판정처럼 보이는 키(verdict·pass·fail…)가
  든 기록은 거절한다. `persona_verdicts`는 결정적 검사 상태만 읽는다. 비결정적인 AI 관찰이 통과율을 바꾸면
  그 숫자는 그날 AI의 기분이 된다.
- 다른 프로젝트로 퍼지는 길은 공통 계층과 같다: **앱 빌드(번들 러너) → 일괄 갱신/`ensure`**. 실행(`start personas`)은
  그 프로젝트 러너가 1.5.0일 때만 되고, 상태·브리프는 번들 러너가 읽으므로 옛 러너에서도 보인다.
- 검증: `tests/maintainer/test_personas.py`(`ExplorationBoundaryTests` — 탐색 기록이 있어도 실패 테스트면 FAIL,
  판정 키 거절, 브리프는 파일을 쓰지 않음·최대 크기에서도 규칙이 남음), `tests/maintainer/test_persona_tests.py`,
  `tests/tester-personas.test.ts`, `tests/project-tester.e2e.mjs`의 `personas`·`personas-none` 시나리오.

### 공통 테스터 계층의 학습 루프 — 후보는 모으고, 퍼지는 것은 커밋뿐 (2026-10-06)

장기기억·프로젝트별 시나리오에서 배워 **공통 계층**을 올리는 길이 하나도 없었다(공통을 늘리는 유일한
수단이 러너 소스를 손으로 고쳐 앱을 배포하는 것이었고 `accept_scenario`는 `common.*`을 하드 거절한다).
이제 세 조각이 있다.

1. **러너 `scenarios promote`** (`scripts/agentstoz-maintainer.py`, `promotion_candidates`) — **읽기 전용**이다.
   프로젝트 계층 시나리오마다 증거(통계의 `passed/failed/blocked` 합, `flakyRate`, `lastState`,
   `averageSeconds`)와 **이식성**(argv 토큰이 이 프로젝트에만 있는 경로·스크립트를 가리키는지,
   `PORTABLE_ARGV`)을 적고 `blockers`로 이유를 나눈다. ⚠️ 「아직 증명되지 않았다(runs<3)」와
   「증명됐지만 이 프로젝트에 묶여 있다」는 **다른 답**이라 합치지 않는다. 후보 id 는 `candidate.*`이고
   **`common.*`을 만들지 않는다** — 이름과 승격 여부는 사람·AI가 정한다. `writes: []`가 계약이다.
2. **앱의 자리 = 헤더 「업데이트 N」 배지 팝오버의 행 하나**(`bulk-upgrade-row-promote`).
   사용자가 원한 「아젠투지를 업그레이드할 때 필요하면 작동」이 **그 배지의 정의 그 자체**다(러너 버전이
   오르면 설치된 전 프로젝트가 백로그가 되고 사용자가 여는 곳이 정확히 그 팝오버다). 후보 **수집은
   그 스윕에 얹혀 자동**(`.agentstoz/scenarios/project/`에 파일이 있는 폴더만 센다 — `readdir` 한 번,
   `tester-agent.json` 읽기와 같은 비용 등급)이고 **적용은 사람이 누른다**. ⚠️ 그 스윕은 **타이머로 돌지
   않는다**(기존 주석의 계약) — 승격도 같다. 항목이 0이면 행도 배지도 화면에 남지 않는다.
3. **`/api/upgrade-batch` `target:'promote'`** — 폴더마다 `promote`를 모아 앱 데이터
   `tester-promotion/<시각>.json`에 보고서 한 장만 남긴다(0600). 프로젝트는 **하나도 바뀌지 않는다**.

⚠️ **공통 계층이 전 프로젝트로 퍼지는 경로는 하나뿐이다: 이 저장소 커밋 + 러너 `VERSION` 상승 + 일괄
갱신.** 사용자 기기에서 번들 밖 공통 overlay에 직접 쓰는 설계를 고르지 말 것 — `RELEASED_RUNNERS`
해시 장부와 `inspect_project`의 해시 동일성 판정, `managedRunnerHash` conflict 판정이 전부 무의미해진다.
`setup_plan`의 `allowed`가 `COMMON_SCENARIOS`만 허용하므로 **승격 대기 중인 후보는 어떤 프로젝트에도
설치되지 않는다.**
- ⚠️ **러너 소스를 고치면 `VERSION`을 올리고 이전 버전의 해시를 `RELEASED_RUNNERS`에 남긴다.**
  남기지 않으면 그 버전을 들고 있는 프로젝트가 metadata 없이 「직접 고친 러너」(conflict)로 읽혀
  `ensure`가 거절한다. `tests/maintainer/test_maintainer.py`의 두 테스트가 이것을 강제한다.
- **`ensure`가 끝날 때 `scenarios discover`를 한 번 돈다**(`src/testerAgentHost.ts`). 자연어 경로의 유일한
  입구라서, 이것 하나로 프로젝트별 계층이 **자동으로 자란다**(그 전에는 이 저장소만 `project=15`,
  나머지 22개는 전부 `project=0`이었다). discover 는 제안만 쓰고 **아무 것도 실행하지 않으므로**
  「테스트를 돌리지 않는다·커밋하지 않는다」 계약을 깨지 않고, 제안은 gitignore 된
  `.agentstoz/maintainer/`에만 쓰인다. 실패해도 ensure 결과를 바꾸지 않는다.
- **변경 파일 짝짓기는 언어·모듈을 넘지 않는다 (러너 1.4.0, 2026-10-06).** `discovered:changed-test-file`이
  이름 조각만 맞춰 짝을 지어, 실측에서 통역사의 네 제안 중 **셋이 오탐**이었다 —
  `backend/tests/test_fanout_realtime.py` ← `ios/…/Fanout.swift`(Swift를 고치면 파이썬 테스트를 돌리라는 뜻),
  `test_quality_metrics.py` ← `scripts/eval/metrics.py`, `test_settings_keys.py` ← `frontend/…/settings.ts`.
  판정은 `covers_changed_source` 한 곳이고 두 조건을 함께 본다: ① **같은 언어 계열**(이 러너가 인식하는
  테스트는 Python과 JS/TS뿐이라 다른 생태계의 소스는 그 테스트가 덮을 수 있는 대상이 아니다),
  ② **같은 모듈 루트**(가장 가까운 매니페스트까지 올라가 비교 — 모노레포의 `backend/`와 `frontend/`는 다른
  프로그램이고, 한 모듈 안의 `tests/ ↔ src/`는 둘 다 같은 루트로 떨어져 그대로 짝이 된다).
  ⚠️ **「같은 top-level 디렉터리」로 구현하지 말 것** — 가장 흔한 `tests/ ↔ src/` 배치가 통째로 죽는다.
  적용 결과(실측): 통역사 4 → 1, 전체 `changed-test-file` 제안은 2건만 남았고 둘 다 같은 모듈·같은 언어의
  정당한 짝이었다(`tools/edgtts_csversion/`). 검증은 `tests/maintainer/test_maintainer.py`의
  `ChangedTestFileDiscoveryTests` — 그 세 짝이 거절되는지, 한 모듈의 `tests/ ↔ src/`가 web·python 둘 다
  남는지를 함께 본다.
- **제안 사슬을 끝까지 돌린 실측 (2026-10-06).** 러너 1.4.0을 번들에 넣어(v622) 일괄 갱신 26개 프로젝트
  성공 → 각 `ensure`가 `discover`를 다시 돌려 제안이 새 규칙으로 재생성 → 28건 전부 `scenarios accept`.
  프로젝트 계층 시나리오가 **15 → 43**, 시나리오를 가진 프로젝트가 1 → **14개**가 됐다(그 전에는 이
  저장소만 사슬이 끝까지 돌았다). `freeparking-1`에서 quick 프로필이 실제로 통과하는 것까지 확인했다.
  ⚠️ **수락은 파일만 쓰고 커밋하지 않는다** — 14개 프로젝트에 미커밋 변경이 남아 있고, 각 프로젝트의
  Git에 넣는 것은 그 프로젝트에서 승인받아 할 일이다. 이 저장소에서 대신 커밋하지 말 것.
- ⚠️ **러너의 하위 동작과 그 대상(`scenarios accept <id>`)은 플래그보다 앞에 와야 한다** — argparse 가
  `nargs='?'` 위치 인자를 옵션 뒤에서 받지 못해 `unrecognized arguments`로 죽는다(실측 두 번: 동작에서
  한 번, 대상에서 또 한 번). `python()`의 `leading` 인자가 그 위치 인자들이고 `args` 가 플래그다.
- **발견된 제안을 읽고 받아들이는 길**(`proposals`·`accept`, MCP `agentstoz_use_list_tester_proposals`·
  `agentstoz_use_accept_tester_scenario`). 이것이 없던 동안 `discover` 가 제안을 만들어도 **와이어에
  읽을 방법이 아예 없어** 사슬이 제안 단계에서 끊겼다 — 실측(2026-10-06): 러너를 23개 프로젝트에 퍼뜨린
  직후 **12개에 제안이 쌓였는데 시나리오가 된 프로젝트는 하나뿐**이었다. `accept` 는 쓰기라 원격 차단
  목록(status·start·read·cancel)에 걸려 휴대폰에서는 쓸 수 없고, 러너가 `project.<name>` 만 받으므로
  이 길로 **공통 계층은 바뀌지 않는다**.
  ⚠️ 테스트는 제안을 **직접 심어** 검사한다 — 최소 픽스처에서는 `discover` 가 아무 것도 제안하지 않아
  (실측 0건) 그대로 두면 사슬 테스트가 조용히 통과한다.
- **러너는 AI를 부르지 않는다**(선언이자 코드의 사실). 「어느 후보를 공통으로 올릴까」는 LLM 판단이므로
  러너가 하지 않고 보고서를 읽는 사람·워크룸 AI가 고른다.
- 검증: `tests/maintainer/test_maintainer.py`의 `PromotionCandidateTests`(아무 파일도 쓰지 않음 ·
  `candidate.*`만 · 두 blocker 를 구분), `tests/bulk-upgrade.test.ts`의 승격 행 묶음.

### 전수 클릭 검사 — 버튼을 하나씩 다 눌러 보고 목록을 이력으로 남긴다 (2026-11-01)

일반 세트(계약·화면 fixture)와 페르소나 세트(사용자 목표 ↔ 검사)에 이어 **세 번째 공통 세트**다. 이 저장소에서는
프로젝트 계층 검사(`click-sweep-screen`, 프로필 `web`·`full`)로도 돌고, 다른 등록 프로젝트에는 공통 러너가 엔진을 깔아 준다
(아래 「공통 세트」).

- **실행**: `bun scripts/check-maintainer-web.ts click-sweep`(격리 Vite 빌드부터 해 준다) → `tests/click-sweep.e2e.mjs <dist>`.
  합성 API만 쓰고 3001·Supabase·외부 사이트에 닿지 않는다. 고정 응답이 없는 요청은 전부 503으로 답하고 보고서에
  `unmockedGet`·`interceptedWrites`로 남는다 — **쓰기 요청이 실제로 실행되지 않으므로 삭제·Push·빌드 버튼도 누른다.**
- **대상**: 보이고 맨 위에 있는(모달 뒤에 가려지지 않은) `button`·링크·탭·메뉴·스위치·`summary`와, 시맨틱 요소가 아니어도
  React가 `onClick`을 단 요소(프로젝트 목록의 `div` 행 등 — `__reactProps$`로 읽는다, 전파만 막는 처리기는 제외).
  같은 testid가 반복되는 목록은 **첫 항목 안쪽만** 본다(행마다 다른 이름·로딩 글자가 키를 흔들지 않게).
- **키**: `<가장 가까운 testid·id·대화상자 이름 두 단계>><testid 또는 role:이름>`, 숫자는 `#`로 접는다. 이름도 testid도 없는
  대상은 `(unnamed N)` — 스크린리더에도 이름이 없다는 뜻이라 접근성 결함 후보다(`summary.unnamed`).
- **탐색**: 첫 화면(깊이 0)의 대상을 다 누르고, 누른 뒤 새 대상이 생기면 그 경로를 큐에 넣는다(기본 깊이 2). 같은 키는 한 번만
  누른다. 화면이 바뀌면 Escape로 되돌려 보고 안 되면 처음부터 경로를 재생한다. 매 로드마다 저장소를 비우고 같은 값만 넣는다.
- **반응 판정**: `crash`(앱 오류 화면) · `navigation` · `popup` · `native-dialog` · `file-chooser` · `download` · `dialog` · `ui`
  (보이는 대상 목록·선택/펼침 상태·알림 글자·주소가 바뀜) · `network` · `clipboard` · `dom`(클릭 전 같은 시간의 자연 변화의 3배를
  넘는 DOM 변화) · `none`. 이미 선택된 탭처럼 정당한 `none`도 있으므로 `none` 자체는 실패가 아니다.
  `network`·`dom`은 **약한 반응**이다 — 배경 요청·DOM 흔들림만 사라진 것은 보고(`약한 반응만 사라짐`)이고, 강한 반응
  (`ui`·`dialog`·`clipboard` 등)을 잃어야 실패다. 같은 트리를 두 번 돌려도 약한 반응은 오갔다(실측).
- **판정**(`compareSweep` — 공통 엔진 `scripts/agentstoz-click-sweep.mjs` 안, 단위 테스트 `tests/click-sweep-compare.test.ts`): 새 오류(처리되지 않은 예외·
  앱 오류 화면·503 외의 console.error) · 반응 상실(반응하던 대상이 `none`/`not-clickable`/`disabled`) · 사라짐 · 예산 초과 ·
  깊이/화면 크기 불일치 · 기준선 없음은 **실패**, 새 대상·새 반응·고쳐진 오류는 **보고만**. 새 대상을 실패로 두지 않는 이유는
  기능이 늘 때마다 깨지면 기준선 갱신이 습관이 되고, 그러면 정말 사라진 기능도 같은 손놀림에 묻히기 때문이다.
- **이력**: 기준선 `tests/click-sweep/desktop.json`이 커밋 대상이다. 의도한 변경이면
  `bun scripts/check-maintainer-web.ts click-sweep --update`로 다시 쓰고 **그 diff를 커밋한다 — 그 커밋 이력이 버튼 목록의
  이력이다.** 예산에 걸린(전수가 아닌) 실행은 기준선이 될 수 없다. 실행마다 요약은 `.agentstoz/maintainer/click-sweep/history.jsonl`,
  전체 결과는 `latest.json`(gitignore).
- ⚠️ 매니페스트가 검사 96칸으로 꽉 차 있어 단일 파일 검사 `voice-remote-benchmark`를 같은 quick 전용·음성 도크 계약 묶음
  `dock-notices-sessions-contracts`에 합쳐 자리를 만들었다(프로필 소속이 같아 검증 범위는 그대로).
- **공통 세트(러너 1.8.0)**: 엔진은 Node/Bun 중립 단일 파일 `scripts/agentstoz-click-sweep.mjs`이고, 러너가
  `CLICK_SWEEP_ENGINE` 문자열로 **바이트 그대로** 싣는다(마커 사이 블록 — `bun scripts/embed-click-sweep-engine.ts`가 다시 쓰고
  `--check`가 어긋남을 잡는다. 러너 안의 사본을 손으로 고치지 말 것). 엔진을 고치면 다시 싣고 러너 `VERSION`을 올린다.
  - 설정은 프로젝트의 `.agentstoz/click-sweep.json`(`schemaVersion: 1`, 화면 1~8개). 화면은 둘 중 하나다:
    `command`(프로젝트가 자기 하네스를 돌린다 — 이 저장소의 웹 크기 id `desktop`, `updateArgs` 기본 `["--update"]`) 또는
    `url`(엔진이 직접 Playwright로 연다 — **loopback 주소만**, 선택 `serve.command`로 개발 서버를 띄웠다 끈다, `ready`는 CSS 선택자).
    기준선 기본값은 `.agentstoz/click-sweep/<id>.json`이고 `..`·절대경로는 거절한다.
  - `url` 화면의 요청 정책: **쓰기 요청과 다른 origin 요청은 503으로 막고 기록**, 같은 origin의 GET/HEAD만 통과시킨다 —
    프로젝트 개발 서버에 쓰기가 닿지 않는다(엔진 테스트가 서버 측 카운터로 확인). 하네스는 `mock` 콜백으로 덮어쓸 수 있다.
  - 러너: `sweep status`(구성·엔진·화면별 최근 요약) · `sweep install`(엔진 파일을 깐다 — **로컬에서 고친 엔진은 덮어쓰지 않고
    거절**) · `sweep run [--surface id] [--update]`. 종료 코드 0 통과 · 1 실패 · 2 구성 없음/설정 오류 · 3 실행 불가
    (Playwright 없음 등) — **2와 3은 통과가 아니다.** `capabilities`에 `clickSweep: 1`과 엔진 버전이 실린다.
  - Playwright는 **디스크에 설치된 것만** 쓴다(프로젝트 → 엔진 위치 순으로 `node_modules/playwright`를 찾는다). 못 찾으면
    3으로 끝낸다 — Bun이 import 시점에 최신 playwright를 자동 설치해 깔리지 않은 Chromium을 찾다 죽은 실측이 있다.
  - 증거: 화면마다 `.agentstoz/maintainer/click-sweep/<id>/latest.json`(전체)·`summary.json`(작은 요약), 이력은
    `.agentstoz/maintainer/click-sweep/history.jsonl`. 앱의 프로젝트 테스트 세트 화면은 `summary.json`과 기준선 **존재**만 읽어
    세 번째 카드 「전수 클릭 세트」(`tester-click-sweep-set`)를 그린다(`src/testerSetsReader.ts`, 옛 호스트는 카드를 숨김).
  - **앱에서 켜기(2026-11-01)**: 공통 계층은 설정을 만들지 않는다 — 어느 주소를 누를지는 프로젝트마다 다르다. 그래서 다른
    프로젝트는 전부 「구성 전」에 머물렀다(사람이 JSON을 직접 써야 했다). 이제 `sets`가 구성 전 프로젝트에
    `enableUrl`(ports.json의 등록 포트 → `http://127.0.0.1:<port>/`, 워크트리 대상은 null)을 싣는다.
    문자열이면 카드에 「켜기 · 127.0.0.1:<port>」, null이면 웹 주소 미등록이며 **데스크톱 프로젝트 command 하네스를 별도로 구성할 수 있음**으로 표시하고,
    칸이 없으면 옛 호스트라 버튼이 없다. 켜기(`sweep-enable`)는 리스 안에서 `sweep install`로 엔진을 깔고
    설정을 `wx`로 **없을 때만** 쓴다(손으로 고친 설정·엔진은 덮어쓰지 않는다). 「기준선 만들기」(`sweep-baseline`)는
    기준선이 없는 화면이 있을 때만 보이고 `sweep run --update`를 리스를 잡은 채 백그라운드로 한 번 돌린다.
    상태(`job`)는 메모리에만 있고 도는 동안만 카드가 4초마다 다시 읽는다. 종료 코드 3(서버 안 뜸·Playwright 없음)은
    「실행하지 못했습니다(통과 아님)」로 보인다. 둘 다 커밋하지 않고, MCP 도구·휴대폰에는 열지 않았다(앱 화면 전용).
    검증: `tests/tester-click-sweep-enable.test.ts`(실제 러너로 설정·엔진·덮어쓰기 거절·실행 불가),
    `tests/project-tester-sets-ui.mjs`(1440 켜기→기준선, 390 포트 없는 데스크톱 구성 안내).
  - ⚠️ 앱은 등록 폴더(주 체크아웃)의 **작업 트리**를 읽는다. 2026-11-01 아젠투지 카드가 「구성 전」이던 원인은 주 체크아웃이
    다른 세션의 옛 브랜치(main보다 95커밋 뒤)에 머물러 설정 파일이 없던 것이었다 — 카드를 고치기 전에 그 폴더의 HEAD부터 본다.
  - 검증: `tests/click-sweep-engine.test.ts`(AgentsToZ가 아닌 작은 정적 페이지에 CLI로 — 기준선 없음 실패 → `--update` →
    통과 → 버튼이 사라지면 실패, 쓰기 요청이 서버에 닿지 않음, loopback 외 거절, 구성 없음 2),
    `tests/maintainer/test_click_sweep.py`(사본 일치·구성 없음은 통과 아님·설치가 로컬 편집을 지킴·command 화면 판정),
    `tests/tester-sets.test.ts`(세 번째 카드 읽기).
- ⚠️ 이것은 **격리 빌드의 증거**다 — 설치 앱·TCC·실제 CLI는 증명하지 않는다. 그쪽은 실기 세트(설치 앱에서 기록한 단계를
  재생, 컴퓨터 유즈 지속 승인과 아젠투지 자기 대상 허용이 정해진 뒤)의 몫이다.

#### 대상 범위 분리 — 러너 1.9.0 / 엔진 1.1.0

정확한 schema2·하네스 결과·범위별 기본 경로는 [웹·데스크톱 대상 계약](../click-sweep-targets.md)을 따른다.
새 구성은 target(web/desktop)을 명시한다. desktop은 프로젝트 command와 native/fixture·platform을 요구하고 URL로 통과하지 않는다.
프로젝트 하네스가 없거나 현재 runId와 일치하는 완료 보고·기준선이 없거나 대상/클릭이 0이면 unavailable이다. 실제 네이티브 드라이버를 공통 테스터가 제공하지 않는다.
각 대상의 기준선·최근 결과·실행 환경을 따로 보여 주며 fixture는 실제 앱 미검증으로 표시한다. 하네스 보고를 OS 실행 attestation으로 말하지 않는다.
이전 v1 URL/웹 기준선과 결과는 보존한다. 무표기 command는 legacy/unknown이다. 포트 없음은 프로젝트가 대상이 아니라는 뜻이 아니다.
이 저장소의 desktop id/기준선은 웹 크기 fixture를 뜻하며 파일을 재생성하지 않고 target=web과 정확한 라벨을 붙였다.
공식 이전 엔진만 해시로 인식해 갱신하고 프로젝트 설정·기준선·결과·커스텀 엔진은 보존하는 업그레이드 회귀가 있다.
검증은 임시 fixture 하네스·브라우저이며 실제 데스크톱 앱 입력/캡처/TCC 검증은 별도다.

### 에이전트 중립 eval — 결정적 채점이 먼저, 모델 판정은 교체 가능한 judge (2026-12-11)

Claude만이 아니라 Codex·agy로도 일하므로 eval은 **어느 AI에서든 같은 명령·같은 판정**이어야 한다. 결론: eval마다 Teams로 Claude 팀원을 띄우지 않는다
(워크트리·TUI·승인 화면이 붙어 채점에는 무겁고 비결정적이다 — Teams는 「에이전트가 실제 작업을 끝내는가」 같은 행동 eval에만 남긴다). 대신
`bun scripts/agentstoz-eval.ts`(= `bun run eval`)가 프로젝트의 `.agentstoz/evals/<suite>.json`을 돌린다.
- **suite**(프로젝트 Git 소유, 모르는 키 거절 — `src/evalSuite.ts`): `subject.argv`(셸 없이, 사례 입력을 stdin JSON으로), 사례 ≤96, 사례당 채점기 ≤8 —
  `exit-code`·`equals`·`contains`·`not-contains`·`regex`·`json-field`(결정적)와 `judge`(루브릭 ≤2000자). `judge` 설정: `prefer`(기본 codex→claude),
  `repeat`(기본 3, 만장일치), `maxCalls`(기본 48), `callTimeoutSeconds`, `maxCostUsdPerCall`(Claude `--max-budget-usd`), `allowSameProvider`, `allowAgy`, `model`.
- **판정**: 결정적 채점기가 먼저고, 하나라도 실패하면 그 사례에는 judge를 부르지 않는다(아는 실패에 비용을 쓰지 않는다). judge 결과는 `evidence: model-judge`로 따로 표시한다.
  표가 갈리면 `judge-inconsistent`, 결과를 모르면(시간 초과·읽을 수 없는 답) `judge-result-unknown` — 둘 다 **blocked이고 통과가 아니다.** 모르는 회차는 다시 보내지 않는다
  (그 표본은 거기서 끝난다). judge가 없거나 `--judge none`이면 judge 사례만 blocked, 나머지는 그대로 채점. 종료 코드 0 통과·1 실패·2 blocked·78 suite 없음.
- **작성자 ≠ 채점자**: 호출한 AI가 `--author claude|codex|agy`로 자기를 밝히면 그 제공자는 judge에서 빠진다(Anthropic eval 가이드: 만든 모델과 다른 모델로 채점).
  남는 judge가 없으면 `judge-same-as-author`로 blocked, suite가 `allowSameProvider:true`일 때만 허용.
- **judge 호출**(`src/evalJudge.ts`): 도구 없는 한 턴, 프로젝트 밖의 빈 시스템 임시 폴더에서(채점자는 프롬프트에 실린 것만 본다). Claude는 cs-duty와 같은 `--safe-mode --tools '' --strict-mcp-config`
  계열 + `--json-schema`, Codex는 `exec --sandbox read-only --ephemeral --output-schema -o`, agy는 `--print --sandbox --mode plan --json-schema`(**도구를 끄는 플래그가 없어
  suite가 `allowAgy:true`일 때만**). `--help`에 안전 플래그가 하나라도 없으면 그 CLI는 쓰지 않는다. 각 CLI의 **자기 로그인**만 쓰고 토큰을 읽거나 환경 변수로 넘기지 않는다
  (`--bare`·API 키 경로 없음, 환경은 허용 목록). 채점 대상 출력은 신뢰하지 않는 데이터로 감싼다. 사람의 사용량을 쓰므로 quick 프로필·자동 실행에는 넣지 않는다.
- **실측(2026-12-11, 이 Mac)**: author claude → judge codex, author codex → judge claude 각각 1회로 통과($0.027), 14일 밖을 약속하는 답은 codex judge가 `incorrect`로 실패시켰다.
  agy judge는 실기로 돌리지 않았다(미확인). 러너(`scripts/agentstoz-maintainer.py`)는 고치지 않았다 — 「러너는 AI를 부르지 않는다」 그대로이고 `VERSION`도 그대로다.
- **공식 문서 팔로업**: 아래 「공식 문서 팔로업」 절 — `bun run eval doctor`, 실행 전 알림, 보고서의 `judgeCli`·`followUp`.
- **다음 단계(미구현)**: 러너의 `evals` 예약 프로필 + `start_tester profileId:"evals"`로 테스터 화면·MCP에서 같은 보고서를 읽게 하기(러너 버전 상승 필요),
  fresh-set 평가기와 judge 공유. 검증: `tests/eval-judge.test.ts`(argv 골든·금지 플래그·출력 파싱·작성자 제외·만장일치·실제 프로세스 시간 초과 1회).

### 공식 문서 팔로업 — 모델·프롬프팅·eval·judge CLI를 한 레지스트리로 (2026-12-11)

eval과 「프롬프트 자동 교정」은 둘 다 **공급사 공식 문서를 기준으로** 짠 코드라서, 문서가 바뀌면 코드가 조용히 낡는다. 따로따로 감시하면
감시 방법끼리 어긋나므로 **레지스트리 하나에 세 곳의 독자**를 둔다.
- **레지스트리** `src/officialGuidanceDocs.ts`: 페이지마다 사람용 `url`과 실제로 받는 `watchUrl`(공급사의 `.md` 판), 허용 호스트, 용도(`prompting`·`eval`·`judge-cli`),
  `reviewedAt`, **검토한 사본의 지문 `reviewedSha256`**, 그 문서를 기준으로 쓴 코드(`consumers`)를 적는다. 지문은 줄바꿈·BOM·끝 공백·빈 줄만 정규화한 본문의 sha256이다.
  실측 2026-12-11: 여섯 `.md` 판은 두 번 받아도 바이트가 같았다. Google HTML 판은 매번 달라서 `.md`만 쓴다.
- **받는 길은 하나** `src/officialGuidanceFetch.ts`: 제품 user agent로 하는 GET 한 번이다. 리디렉트는 그 페이지의 호스트 안에서만 따르고, 4MB·10초 한도를 둔다.
  돌려주는 것은 **지문뿐이다** — 본문은 그 자리에서 버리므로 지침·보고서·카드로 흘러가지 않는다(프롬프트 주입 방지).
- **독자 ① 앱 감시기** `src/modelDocsWatch.ts`: 「프롬프트 자동 교정」을 켠 기기에서만, 모델 페이지와 같은 하루 한 번 주기로 **`prompting` 용도만** 읽는다.
  eval 문서는 그 동의 범위 밖이라 여기서 받지 않는다. 지문이 `reviewedSha256`과 다르면 카드에 「바뀐 프롬프팅 가이드」로 링크와 함께 보이고, 「확인했어요」는 그 지문만 확인한 것으로 남긴다.
  같은 페이지가 다시 바뀌면 또 보인다. 기준이 레지스트리 지문이라 **조용한 기준선이 없다.** `model-docs-watch.json`의 `guidance`는 version 1 안에 더한 칸이라,
  옛 파일은 「아직 확인 안 함」으로 읽힌다. 실패한 읽기는 마지막 지문을 지우지 않는다.
- **독자 ② `bun run eval doctor`** (`scripts/agentstoz-eval.ts`, 판정 규칙은 `src/evalFollowUp.ts`): 다음을 확인한다.
  - 설치된 judge CLI의 `--version`이 `EVAL_JUDGE_REVIEWED_VERSIONS`보다 새것인지, `--help`에 안전 플래그가 빠지지 않았는지.
  - `eval`·`judge-cli` 문서 지문이 검토본과 다른지.
  - 검토한 지 90일이 넘었는지.
  - suite가 고정한 `judge.model`이 검토된 모델 목록 밖인지, 앱이 본 새 모델이 있는지 — `model-docs-watch.json`을 읽기 전용으로 본다.
  - 종료 코드: 0 최신, 1 검토 필요, 2 확인 못 함(오프라인 등). **확인 못 함은 「최신」이 아니다.**
  - `--canary`는 judge마다 확실히 맞는 답 하나, 확실히 틀린 답 하나로 두 번 부른다(사람 사용량을 쓴다, 판정당 $0.05 한도). 읽지 못한 답은 다시 보내지 않고 undecided로 둔다.
- **독자 ③ `bun run eval run`의 실행 전 알림**: 같은 판정을 stderr 한 줄씩 먼저 보여 준다. 문서 지문은 **일주일에 한 번만** 다시 읽고,
  `.agentstoz/maintainer/evals/official-docs.json`(지문만 담김)에 둔다. 읽기에 실패하면 다음 실행에서 다시 읽는다. `--no-docs-check`를 주면 네트워크를 건너뛴다.
  알림은 **판정을 바꾸지 않는다.** 보고서에는 `judgeCli`(채점한 CLI 버전)와 `followUp`을 함께 남겨, 나중에 「검토 안 된 judge가 낸 판정」을 가려낼 수 있게 한다.
- **독자 ④ 유지보수 점검** `bun scripts/check-model-docs.ts`: 새 모델 id와 **모든** 가이드 문서의 지문을 함께 본다.
  바뀐 문서는 「EDITED — 무엇을 기준으로 다시 읽을지 + 새 지문」으로 출력된다. 사람이 그 문서를 `consumers` 코드와 대조해 필요한 만큼 고친 뒤 `reviewedSha256`·`reviewedAt`을 옮긴다.
  judge CLI 문서라면 `EVAL_JUDGE_REVIEWED_VERSIONS`·`EVAL_JUDGE_REVIEWED_AT`도 함께 옮긴다. **지문만 바꾸고 내용을 안 읽는 것은 검토가 아니다.**
- **실측(2026-12-11, 이 Mac)**:
  - `doctor`는 최신으로 나왔다(claude 2.1.341·codex 0.170.0·agy 1.5.27).
  - `doctor --canary`에서 claude·codex judge가 둘 다 맞게 채점했다.
  - `check-model-docs`에서 여섯 가이드 모두 검토본과 같았다.
  - agy는 공식 print 모드 문서를 찾지 못해 `--help` 확인만 한다.
- 검증: `tests/official-guidance-follow-up.test.ts`(레지스트리 불변식·받기 오류·지문 정규화·판정 규칙·`run --no-docs-check`/`doctor --offline` 실제 실행),
  `tests/prompt-clarity.test.tsx`(감시기의 가이드 변경·확인·재변경·실패 유지·카드).

### 프로젝트 테스터는 자연어로 시작된다 (`/api/project-tester/ensure`)

- 네 에이전트의 상시 지침(공유 출력 블록의 `PROJECT_TESTER_AUTO_SETUP_POLICY`)이 «이 프로젝트를 테스트해»류 요청에서
  `.agentstoz/maintainer.json`이 없으면 이 엔드포인트를 curl로 부르게 한다. 앱에서 설정 버튼을 누르지 않아도 된다.
- 서버가 안전을 판정한다: **등록된 프로젝트만**(폴더·연결 워크트리 → 주 체크아웃 → 등록 id), 설치 위치는 주 체크아웃,
  상태 `absent`/`partial`/`needs-update`만 쓰고 `conflict`(러너를 직접 고침)·`unsupported`·Python 없음은 `skipped`+이유.
  setup-plan이 직접 고친 러너·스킬을 거절하므로 덮어쓰지 않는다. **테스트를 돌리지 않고 커밋하지 않는다.**
- 문구를 바꾸면 `CURRENT_PROJECT_MEMORY_VERSION`을 올린다(v22에서 도입) — 공유 블록이 프로젝트 지침 파일에도 들어가기 때문이다.
- **장기기억 버전의 정본은 `src/projectMemoryVersion.ts`의 `CURRENT_PROJECT_MEMORY_VERSION`
  하나다.** `CURRENT_MEMORY_AGENT_VERSION`은 이 값의 별칭이고, 「앱 없는 PC용」 복사 프롬프트도
  같은 번호를 쓴다. 두 표면 중 **어느 쪽 문구를 고치든 이 상수를 올린다** — 표면마다 번호를 따로
  두면 한쪽만 개선하고 다른 쪽은 "이미 최신"으로 판정돼 개선분이 도달하지 않는다.
- 다만 복사 프롬프트로 설치된 PC는 위 두 엔드포인트의 스윕 대상이 **아니다**(그 파일시스템에
  접근할 수 없다). 그쪽의 갱신 경로는 사용자가 버튼을 다시 복사해 붙여넣는 것뿐이고, 받는 쪽은
  스킬 파일의 `<!-- project-memory:N -->` 마커로 자기 버전을 알아 필요한 만큼만 갱신한다.
