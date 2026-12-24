# UI/UX · 디자인 시스템 · 휴대폰 화면

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## UI/UX
- **휴대폰의 외부 AI 관측과 Mac 화면 (2026-11-16)**: 선택한 프로젝트의 Claude·Codex 일부 최근 관측만 별도 동의 후 조회한다. 모든 AI나 실제 작업 중인 상태가 아니며 출처 미확인 항목은 워크룸과 중복될 수 있다고 밝힌다. iOS 「Mac 화면 보기」는 기존 기기 선택기를 여는 고정 메시지만 허용한다. 기기 등록·화면 공유·인증은 기존 절차를 따르고 특정 AI 창을 자동 선택하지 않는다. 구현 범위와 제약은 `docs/research/orca-mobile-workroom-2026-11-16.md`를 따른다.
- **모바일 워크룸 진입과 사용량 (2026-11-16)**: 포털의 기존 `workroom` 탭 ID와 URL은 유지하고 한국어 화면의 탭·제목은 「워크룸」으로 표시한다. ~~세션 목록 아래 「주간 잔여」를 펼칠 때만 기존 읽기 전용 카드를 연다.~~ **워크룸 탭의 접힌 「주간 잔여」는 2026-11-24에 뺐다** — 같은 Mac의 같은 카드가 한 탭 옆 홈에 있어 중복으로 보였고, 사용자가 빼기를 골랐다. 주간 잔여는 홈 한 곳에만 둔다(`tests/remote-portal-home.test.ts`가 카드 1개·워크룸 탭 0개를 지킨다). 구형 Mac이 조회를 거절했을 때의 안내 문구는 그 접힌 칸에만 있었고 함께 없어졌다(홈 카드는 그 경우 숨는다). 세션 전체 화면이나 터미널의 PTY 크기·전송 경로는 바꾸지 않는다. 이전 Orca 자료는 `1ab16c94`의 `docs/handoffs/2026-11-14-one-shot-consent/CODEX-FOLLOWUP.md`와 다섯 소스 보고서에 있으며, 실기 관찰과 소스 분석을 구분한다. 이번 변경 자체는 실제 iPhone 검증 전이다.
- **휴대폰 세션 찾기**: 워크룸 목록의 「세션 찾기」는 현재 기기에서 이미 받은 표시 가능 세션의 프로젝트·이름·에이전트·상태를 검색한다. 추가 원격 조회나 터미널 입력은 발생시키지 않는다. 현재 선택된 세션도 검색 결과에서 전체 화면으로 열 수 있다. 입력 16px·버튼 44px 및 키보드의 visual viewport 높이를 지킨다. 다른 기기나 숨긴 종료 세션까지 검색한다고 표시하지 않는다.
- **휴대폰 홈 작업 세션**: 선택한 Mac의 목록만 홈에서 보여 주고 30초 간격으로 갱신한다. 전체 프로젝트 목록 수신이 끝난 뒤에만 낮은 우선순위 `list`를 보내며, 숨긴 홈·오프라인·릴레이 장애에서는 보내지 않는다. 연결 식별자가 바뀌면 이전 응답을 버리고, 마지막 확인 시각을 항상 표시한다. `running`은 세션이 살아 있다는 뜻이지 AI가 응답 중이라는 뜻은 아니다. 행을 누를 때 이전 커뮤니티 기기 선택을 해제하고 해당 세션만 열며, 보기만으로 입력·PTY 크기 변경을 하지 않는다. 다른 Mac은 기존 「연결한 Mac」에서 선택한다.
- **화면 문구 용어집은 `docs/ui-glossary.md`가 정본이다** — 아젠투지(OPS 프로필·음성·호출) · 워크룸(Workroom 아님) ·
  기기(단말 아님) · 올리기/받기(Push/Pull은 괄호) · 프로젝트 코드(해시 아님). `tests/ui-glossary.test.ts`가 소스를 검사한다.
  test id·help key·와이어 형식(`[로컬프로젝트해시: …]`)은 바꾸지 않는다.
- **긴 목록은 한 페이지씩 그린다** — 북마크·내가 한 말·정리 검토·아카이브는 `src/incrementalList.ts` +
  `components/IncrementalListMore.tsx`(관찰 센티널 + 「더 보기」 버튼)를 거친다. 새 긴 목록도 같은 것을 쓸 것.
- **메인 창 「찾기」(⌘K) 팔레트 (2026-12-06, 데스크톱 #3)**: `src/commandPaletteModel.ts`(순수: 탭·행 순서·순위·비활성 사유)와
  지연 로딩 `src/CommandPalette.tsx`. 사이드바 탭 아래 「찾기」 버튼은 모든 플랫폼, ⌘K는 Mac만(v1, Windows Ctrl+K 없음 — 레일 단축키와 같은 원칙).
  판정은 `isCommandPaletteKey`(`src/keyboardShortcuts.ts`): `event.code==='KeyK'`(한글 입력기에서 K는 「ㅏ」), 다른 대화상자·`.xterm` 위에서는 열지 않는다
  (터미널의 ⌘K는 화면 지우기). App 핸들러는 **bubble** 단계다 — 워크룸 레일의 ⌘K(`WorkroomSessionTabs.tsx`, capture + stopPropagation)가 먼저 받는다.
  행을 실행하면 팔레트를 먼저 닫고 다음 틱에 실행한다(열리는 대화상자가 포커스를 받는다). 실행 없이 닫으면 포커스를 원래 자리로 돌린다.
  「앱 설정」은 마우스와 같은 `[data-testid="appearance-settings"]` 버튼을 누른다(prop을 늘리지 않는다).
  **통합 이음새**: App의 `paletteExtensions`(`CommandPaletteExtensions`, useMemo) — `sessions`(B0 세션 디렉터리 스냅숏 → 「세션」 탭, 열기는
  반드시 디렉터리 경로)와 `actions.history/automations/worktree-cleanup`(#4·#5·#7). 넘기지 않은 추가 동작은 **숨긴다**(고장 난 행으로 보이지 않게).
  세션 행(`PaletteSessionItem`)은 화면 문구와 불투명 키만 싣는다 — 기기·세션 ID는 출처 쪽에 둔다.
  **연결(2026-12-06 통합)**: 세션 출처는 `src/useCommandPaletteSessions.ts`(훅) + `src/commandPaletteSessions.ts`(순수).
  - 다른 기기 목록은 **디렉터리 미러(`readSessionDirectorySnapshots`)에서만** 온다 — 팔레트는 다른 기기에 묻지 않는다. 미러가 비었으면
    「다른 기기의 세션은 「대화 세션」 탭을 한 번 연 뒤부터 보입니다」, 1분 넘게 묵었으면 「다른 기기 목록은 N분 전 것입니다」.
  - 이 Mac은 미러에 없거나 15초(`PALETTE_LOCAL_FRESH_MS`)보다 오래됐을 때만 열 때 한 번 디렉터리 로더(`sessionDirectoryLoader`, 지연 import)로 읽는다.
    그 결과는 미러에 **발행하지 않는다**(발행은 디렉터리 몫). 읽기 실패면 미러의 마지막 목록과 「…마지막 목록을 보여 줍니다」.
  - 저장된 대화는 「세션」 탭이거나 두 글자 이상 입력했을 때만, 「저장된 대화」 패널의 15초 첫 페이지 캐시를 먼저 쓴다(없으면 `list` 한 번 + 발행).
  - Enter는 `requestWorkroomSessionOpen`(실행 중: `{deviceKey,deviceId,sessionId}`, 저장된 대화: `{conversationId}`) + 대화 세션 탭 전환.
    실제로 여는 것은 디렉터리이고, 그 기기를 다시 읽어 주인을 확인한 뒤에만 연다. `WorkroomDeviceSwitch`는 열기·「시간순」 요청을 받으면 허브를 닫는다.
  - 키(`s1`, `s2`…)는 **창 수명 동안 한 번 정한 것을 계속 쓴다** — 열 때마다 새로 매기면 고정된 강조가 다른 세션 행으로 옮겨 갈 수 있었다.
  - 세션 안내 줄은 「전체」·「세션」 탭에서만 보인다(「프로젝트」·「동작」 탭에서는 화면에 없는 행을 설명하게 된다).
  **강조 고정(옛 72행 결함)**: 예전에는 `rows.length`가 바뀔 때마다 강조를 0으로 되돌려, 세션 목록이 늦게 도착하면 보고 있던 행에서 강조가 튀었다.
  지금은 강조를 **행 키로 고정**한다(`paletteActiveIndex(keys, pinnedKey, fallbackIndex, shown)`) — 그 키가 보이는 범위에 남아 있으면 따라가고,
  사라졌을 때만 같은 자리(범위 안으로 자름)로 간다. 탭·검색어가 바뀌면(`resetKey`) 처음부터.
  **동작**: 「기록」은 `requestWorkroomDirectoryView('timeline')` + 대화 세션 탭, 「자동화」는 App의 자동화 패널, 「워크트리 정리 검토」는 연결된 워크트리가
  있는 등록 프로젝트 전체를 `WorktreeCleanupReview`에 넘긴다(없으면 행은 남기고 「연결된 워크트리가 있는 프로젝트를 찾지 못했습니다 — …」로 끈다).
  배포 웹에서는 셋 다 로컬 전용 사유로 꺼진다. 「세션」 탭도 배포 웹에서는 없다(`enabled:false` → `sessions` 미전달).
  검증: `tests/command-palette-model.test.ts`, `tests/command-palette-sessions.test.ts`, `tests/app-integration-wiring.test.tsx`, `tests/keyboard-shortcuts.test.ts`,
  `bun tests/projects-tab-ui.e2e.mjs <dist> --palette-only`(탭 넷·추가 동작 셋·「세션」 탭의 실패 안내까지 본다).
- **메인 창 주간 사용량 칩 (2026-12-06, 데스크톱 #6)**: 본문 맨 위 줄(「자주 쓰는 프롬프트」 오른쪽 끝, `.main-top-bar`) 흐름 안에 둔다.
  계획은 창 오른쪽 아래였지만 그 모서리에는 토스트·「아젠투지 호출 열기」·저장 알림·워크룸 바닥 「세션 종료」가 이미 있어 겹친다. 사이드바 바닥에
  두니 1440×900에서 태그·작업 루트를 펼친 목록이 191px로 하한(190px)에 걸렸다 — 그래서 위 줄로 옮겼다. 그 줄은 브라우저 탭에서 숨으므로
  칩도 거기서는 안 보인다. ⚠️ 그 줄의 바깥 `div`는 `hidden` 속성을 쓰므로 `flex` 클래스를 바깥에 붙이지 말 것(유틸리티가 `[hidden]`을 이긴다).
  읽기는 `src/weeklyUsageStatusClient.ts` 하나: `WEEKLY_USAGE_PATH {operation:'status'}`만, 칩이 화면에 있고 창이 보일 때만(첫 구독 1회·5분마다·
  다시 보일 때, 10초 안의 재방문은 건너뜀), 진행 중 요청 공유. ⚠️ status 읽기도 공짜가 아니다 — 호스트의 Codex 캐시는 30초뿐이라 그 뒤 읽기는
  `codex app-server --stdio`를 띄우고 계정 요청을 보낸다. 그래서 워크룸 바닥·휴대폰 알림 표본과 같은 5분 주기로 둔다(60초로 줄이지 말 것). ⚠️ `/api/ai-usage/claude`는 호출마다 Claude CLI `/usage`를 띄우므로 칩이 부르지 않는다
  (`tests/main-usage-chip.test.ts` 소스 검사). 문구·색은 `src/weeklyUsageChipModel.ts`: 리셋 지난 버킷은 수치로 쓰지 않고(도크와 같음),
  색 문턱은 워크룸 바닥 칩과 같다(남은 ≤10% danger, ≤30% warn). 누르면 지연 로딩 AI 사용량 패널. 배포 웹에는 그리지 않는다.
  도크·워크룸 칩을 같은 store로 합치는 일은 후속이다(그 파일들은 이번에 고치지 않았다).
  검증: `bun tests/projects-tab-ui.e2e.mjs <dist> --usage-chip-only`(숨김 중 0회·패널 chunk는 누를 때만).
- **북마크 탭 (2026-10-07)**: 앱 기본 창(1000px)에서 카테고리 칸이 접히면 대신 나오는 칩 줄이 가로 스크롤 상자라
  세로로 눌려(min-height 0) 칩이 전부 잘렸다 — `.portal-category-tabs`의 `flex-shrink:0`을 빼지 말 것. 열어본 횟수는 「N회」.
  마우스가 늘 머무는 큰 영역은 `data-help-passive`로 hover 설명을 끈다(가이드 모드에서만 설명) — `TitleTipHost`의 `TIP_ANCHOR`.
  ⚠️ 그 안의 자식에 `title`을 달면 hover 말풍선이 **자식의 가장 가까운 help key(= 행 전체의 설명)** 로 풀려 다음 행들을 덮는다 —
  북마크 행 안에는 `title`을 두지 않는다(설명은 행 둘째 줄에 주소 뒤로 붙인다).
- **북마크 페이지 개편 (2026-11-23, 사람의 선택 「별도 페이지 개편」)**: 카테고리 묶음 + 카드 격자를 **왼쪽 트리 + 오른쪽 목록**으로 바꿨다
  (`src/PortalBookmarkList.tsx`, 규칙은 `src/portalBookmarkListModel.ts`). 트리는 전체·★ 고정됨·각 카테고리·미분류와 개수,
  목록은 검색·정렬(최근 추가순 기본, 이름순·많이 연 순·최근 연 순 — 고정은 어느 정렬에서나 위, 선택은 `localStorage`
  `agentstoz.portal.bookmark-sort`)·체크박스·여러 개 한 번에 옮기기/고정/삭제(삭제는 한 번 묻는다). 마우스로 행을 트리의 카테고리·미분류에
  끌면 옮기고, 고정됨에 끌면 고정한다. 카테고리 행을 위아래로 끌면 순서가 바뀐다(Alt+↑↓도). 끌기는 포인터 이벤트, 마우스만(터치는 스크롤).
  - 「미분류」는 저장된 카테고리가 아니라 **지금 없는 카테고리 id(`''`·지워진 것)를 가진 북마크의 보기**다. 새 북마크는 보고 있는 카테고리,
    아니면 미분류(`categoryForNewBookmark`), 고정됨에서 더하면 고정된 채로 시작한다. 추가·수정 창에서도 미분류를 고를 수 있다.
  - ⚠️ **카테고리를 지우면 그 북마크는 미분류로 간다**(예전에는 함께 지웠다). 확인 문구·토스트도 그렇게 말한다.
  - 넓은 창은 행에 카테고리·횟수·마지막으로 연 때, 앱 좁은 창(컨테이너 ≤639px)은 시간을 접고 카테고리는 남기며, 휴대폰(≤640px)은 둘 다
    접는다. 터치는 체크박스·버튼 44px·글자 16px. 열거는 그대로 `useIncrementalRender`로 한 페이지씩.
    데스크톱 앱의 북마크 본문 전체 폭이 719px 이하이면 카테고리는 가로 탭으로 접힌다. 「카테고리 관리」를 열면 카테고리
    순서 변경·삭제·히스토리와 같은 원래 조작을 한 열로 쓸 수 있다. 목록의 검색과 추가 버튼은 빈 너비를 함께 쓴다.
    목록 본문이 540px 이하이면 횟수와 시간을 접고 카테고리 너비를 줄인다. 본문 360px 이하에서는
    카테고리를 접고 「⋯」를 눌렀을 때 고정·수정·삭제가 아래 줄에서 열려 이름과 주소를 읽을 수 있다.
    데스크톱 목록은 호출 패널 높이(`--voice-dock-offset`)만큼 아래 공간을 확보해 마지막 북마크와 작업 버튼을 패널 위로 올릴 수 있다.
  - 검증: `vite build --outDir <dir> && bun tests/portal-bookmarks-layout.e2e.mjs <dir>`(트리 개수·정렬 기억·여러 개 옮기기·끌어 옮기기/고정·
    카테고리 순서 끌기·카테고리 삭제 뒤 미분류·여러 개 삭제), `tests/portal-bookmark-list.test.ts`, 휴대폰은 `remote-phone-layout.e2e.mjs`의 북마크 단계.
  - **휴대폰(≤640px)의 행 (2026-11-23·24 아이폰 실기)**: 체크박스는 그린 상자(16px, 터치 기기 18px)이고 진짜 입력은 그 위 44px 투명 칸이다.
    **체크박스는 고를 때만 보인다** — 머리의 「선택」이 켜고 「완료」가 끄면서 고른 것을 비운다(사람: 「항상 노출될 필요는 없잖아」).
    넓은 화면은 늘 보인다(CSS만 가른다). 고정·수정·삭제는 행의 「⋯」 뒤에 있어 제목이 행을 쓴다. 검증: `portal-bookmarks-layout.e2e.mjs` 8번.
    그 e2e의 「sidebar nickname is readable」 검사는 개편 전부터 실패했다(1000×1050에서 별명 95px가 잘림, 11-23 실측). 11-15부터 마지막 실행
    시각과 실행 버튼 자리 30px가 같은 줄을 나눠 쓰면서 별명까지 줄어든 탓이다 — `src/workspaceDesign.css`의 `.workspace-project-row-meta`
    규칙이 별명 폭을 지키고 카테고리는 통째로 보이거나 아예 숨게 한다(카테고리만 줄이면 글자 하나가 남았다). 판정은 파일 끝에 그대로 있다.
  터치 화면(2026-11-10 실기 QA L5): 767px 넘는 `(pointer:coarse)`(가로 iPhone·iPad)에도 `.portal-shell` 안의 칸 행·「+」·검색칸·아이콘 버튼을
  44px로 준다 — 가로 330px 높이에서 「전체」가 18px까지 눌렸다(칸 행은 `flex-shrink:0`, 칸이 스크롤한다). 마우스 화면과 Mac 앱(`.portal-shell`
  없음)은 그대로다. Tailwind로 그린 작은 컨트롤은 `portal-touch-target`을 붙인다(프로젝트 목록의 새로고침·「목록에 등록」).
- **도움말(가이드) 모드는 VOC 모드처럼 세션 한정이다** — 저장하면 다음 실행에서 모든 클릭이 막힌다.
  정적 `data-help-key`는 전부 `GUIDE_CONTENT` 항목이 있어야 한다(`tests/guide-content-coverage.test.ts`).
- **「도구 및 설정」(`WorkspaceTools` 접이식 패널)은 그 위의 모달을 누른 것을 바깥 클릭으로 세지 않는다 (2026-10-31)** —
  패널에서 연 대화상자(앱 열기 단축키·채널 연동 상태·작업공간 잠금 복구·AI 사용량 등)는 패널 바깥에 그려진다.
  예전에는 그 안을 누르기만 해도 패널의 `pointerdown` 바깥 클릭 처리가 패널을 접어, 대화상자를 닫고 나면 패널을 다시 열어야 했다
  (v1601 Codex 클릭 QA: 단축키 입력칸 클릭 → Esc). 판정은 `isModalLayerTarget`(`src/dialogEscape.ts`)이다.
  `aria-modal="true"` 요소 안이거나 그것을 **직계 자식**으로 둔 바깥 막이면 모달 층으로 본다.
  ⚠️ 새 대화상자는 `aria-modal="true"`를 대화상자 자신이나 바깥 막의 직계 자식에 둘 것 — 더 깊이 두면 바깥 막 클릭이 패널을 접는다.
  검증: `tests/dialog-escape.test.ts`, `tests/projects-tab-ui.e2e.mjs --tools-dialog-only`.
  ⚠️ 포커스된 입력칸이 대화상자와 함께 지워지면 WebKit은 blur를 보내지 않는다 — `onBlur`로 푸는 상태(예: 단축키 「기록 중」)는
  대화상자 닫힘에서도 풀 것. Esc가 기록 칸에서 대화상자를 닫게 된 뒤(949ce0b5) 다시 열면 「키를 누르세요...」가 남았다(v1603 QA, 닫힘 effect로 해결).
- **도구 메뉴의 첫 동작은 목적별로 묶는다** — 내 기기와 연결, AI 사용량, 가이드, 헬프데스크를 먼저 보여 준다.
  나머지는 `화면 공유·원격 접속`, `AI 대화·도구`, `프로젝트 데이터`, `문제 해결·고급 도구`에서 펼친다.
  Screen과 Viewer를 별도 카드로 나열하지 않고 `Mac 연결 열기` 하나로 AgentsToZ Screen의 연결 허브를 연다.
  커뮤니티 등록·권한 확인, 등록된 다른 Mac의 `데스크톱 열기`, 이 Mac 화면 공유·모바일 QR은 그 허브에서 안내한다.
  Main 버튼은 상대 Mac을 고르거나 화면 세션을 시작하지 않는다. 기존 helper 열기 경로와 권한 검사를 유지한다.
  OPS 폴더 준비·복원은 고급 설정 안에 두며 기존 프로젝트 선택·데이터 작업도 유지한다.
  `WorkspaceScreenEntries`는 도구 메뉴와 `화면 공유·원격 접속`이 둘 다 열렸을 때만 Screen helper hook을 mount한다.
  닫힌 메뉴의 상태 조회 타이머를 새로 만들지 않는다. 실패·다른 위치 실행·업데이트 보류 안내는 기존 helper 판정을 재사용한다.
  업데이트 보류 안내는 한 번만 표시하고 좁은 폭에서 줄바꿈한다. 레거시 QR 등록 기기 수를 커뮤니티 등록 수로 표시하지 않는다.
  회귀: `tests/workspace-tools-groups.test.tsx`, `bun tests/workspace-tools-ui.mjs`
  (Chromium·WebKit, 1100/390px, synthetic IPC이며 실제 화면 연결·OS 권한은 시험하지 않는다).
- **앱 설정**은 `일반`, `기본 AI`, `계정`, `기기·동기화` 탭을 쓴다(Mac은 `알림`·`권한`도 있다). 다른 화면에서 한 탭을 바로 열 때는 App의 `revealSettings(section)`을 쓴다 — 헬프데스크 「기기·동기화 열기」, 기기 백업·이식의 GitHub 로그인. 계정 조회는 계정 탭을 열 때 시작하고,
  서비스 계정과 계정 세트 조회는 해당 항목을 펼칠 때 시작한다. 탭을 오가는 동안 입력을 유지하고 앱 설정을 닫으면 정리한다.
  네이티브 `<dialog>`는 `document.body`에 두고 설치 마법사(`기기·동기화` → 고급)를 열기 전에 닫는다.
  회귀: `bun scripts/check-maintainer-web.ts appearance-settings`와 `tests/projects-tab-ui.e2e.mjs --settings-only`.
- **디자인 시스템 (2026-09 리디자인)**: 정본은 Claude Design 프로젝트
  `https://claude.ai/design/p/ccba361f-f7c9-4c63-b089-dcbedf5a0f9b`의 `AgentsToZ Redesign.dc.html` ·
  `AgentsToZ Mobile.dc.html` · `Design Tokens & Components.dc.html` 세 파일이다.
  - **공통 토큰은 `src/appearanceTokens.css`**: 웜 스톤 중립 + 코퍼 액센트 하나. `:root`가 다크, `[data-app-theme="gray"]`가
    기본(라이트). 의미 토큰 `--bg --surface --raised --sunken --line --line-2 --ink --ink-2 --ink-3 --accent* --term --scrim --shadow*`
    와 **의미 고정 상태색** `--ok`(실행) `--danger`(중지·삭제) `--info`(동기화) `--violet`(AI·별명) `--warn`(오래됨).
    알파가 필요하면 `rgb(var(--accent-rgb) / .12)` 처럼 `*-rgb` 삼중값을 쓴다.
  - **데스크탑 팔레트**는 `src/desktopAppearance.css`에 있다. `index.html`의 `data-desktop-appearance`와 앱 설정 미리보기가
    같은 값을 사용한다. 라이트는 옅은 회색 사이드바와 흰 작업 영역, 다크는 차콜 사이드바와 밝은 차콜 작업 영역,
    포커스는 두 모드 모두 인디고다. `gray`와 `dark` 설정 값은 그대로 사용하며 포털은 공통 토큰을 읽는다.
  - **레거시 이름은 브릿지로 살아 있다**: `--bg-base/--bg-card/--text-primary/--border-subtle/--accent-amber(→accent)…`,
    Tailwind `zinc-*`·`text-<hue>-*`는 `--zinc-N`·`--ink-<hue>`를 거치고, 인라인 hex 색 `--ink-<hex>`는 전부 의미 토큰으로
    resolve 된다. 그래서 **새 색을 hex/rgba 리터럴로 쓰지 말 것** — teal(`#5eead4`/`rgba(94,234,212,…)`)은 옛 브랜드색이다.
  - **휴대폰 포털도 같은 토큰을 그대로 쓴다(2026-11-08)** — `src/remote-control-portal.css` 머리의 슬레이트·틸 덮어쓰기(`html:root{--accent:#63d4c0…}`)와
    `--mint`를 지웠다. 「연결됨」 점·글자는 `--ok`(틸 액센트가 초록처럼 보여 대신 쓰이던 자리 — 2026-11-09 검토에서 빠져 있던 「응답 중」 줄 `.remote-toolbar div`와 실행 중 프로젝트 `.remote-project-status--running`도 `--ok`로 맞췄다. 코퍼로 두면 경고처럼 읽혔다), 액센트 바탕의 글자는 `--on-accent`, 그림자·뒷막은
    `--shadow`·`--scrim`이다. `tests/remote-portal-colors.test.ts`가 재정의·리터럴을 막고 두 테마의 대비를 토큰 값으로 잰다. Claude Design `AgentsToZ Mobile.dc.html`이
    틸을 뜻했는지는 이 변경에서 확인하지 못했다(사람 확인). 아이폰 실기로 보지 않았다.
  - **같은 Wi‑Fi QR 페이지도 같은 토큰이다(2026-11-09)** — `src/remoteControlMobilePage.ts`(DMG와 함께 나간다)의 스타일은 원래 `appearanceTokens.css`
    그대로였지만, CSS 변수를 못 읽는 세 곳(브라우저 `theme-color`, 홈 화면 manifest, 아이콘 SVG)이 옛 남색·틸(`#07111f`·`#5eead4`)로 남아 있었다. 이제
    `LAN_PAGE_TOKEN_VALUES`(토큰 이름 그대로의 사본, 페이지가 그리는 라이트 테마 `gray` 값)에서 오고, `tests/remote-control-mobile-page-colors.test.ts`가
    토큰 파일을 읽어 값이 같은지·옛 색이 없는지·대비를 본다. 아이콘은 페이지의 브랜드 표시처럼 `--accent` 바탕에 `--on-accent`다. `--mint` 별칭을 지웠고,
    오류 아래 다음 할 일 문장은 포털처럼 `--ink-2`다. 홈 화면에 둔 사본의 상태 막대는 `default`다(`black-translucent`는 밝은 페이지 위에 흰 글자였다).
    남은 리터럴은 터미널 바탕 하나로, 데스크톱 워크룸 xterm 테마와 같은 값이다. 이 페이지는 아직 라이트 전용이다(포털은 기기 설정을 따른다). 아이폰 실기로 보지 않았다.
  - **휴대폰 포털의 브라우저 색·아이콘도 토큰 사본이다(2026-11-09)** — `remote/index.html`의 `theme-color`(옛 남색 `#07111f`),
    `public/favicon.svg`(검정 바탕·틸·하늘색), `public/site.webmanifest`(`#0a0a0b`)는 빌드 단계가 없는 정적 파일이라 CSS 변수를 못 읽는다.
    이제 같은 이름의 토큰 값을 그대로 쓴다: `theme-color`는 두 줄(`prefers-color-scheme` light → 라이트 `--bg`, dark → 다크 `--bg` —
    포털이 기본으로 기기 테마를 따르므로), manifest는 기본 테마인 라이트 `--bg`, 아이콘은 포털 머리의 `.remote-brand`처럼 라이트 `--accent`
    바탕에 `--on-accent`. `tests/portal-static-colors.test.ts`가 토큰 파일을 읽어 값·옛 색 없음·대비를 본다 — **토큰을 바꾸면 이 세 파일도
    함께 바꾼다.** 사람이 테마를 따로 고르면 브라우저 막대는 여전히 기기 테마를 따른다(런타임으로 meta를 바꾸지 않는다). `portal.html`
    (Vercel이 `/remote` 밖의 모든 경로에서 같은 포털 앱으로 띄운다)·`guide.html`의 `theme-color #0a0a0b`는 이 변경 밖이라 남아 있다.
    아이콘과 manifest는 `portal.html`도 함께 쓰고, 아이콘은 `guide.html`도 쓴다(둘 다 `appearanceTokens.css`를 가져오는 화면이다).
    apple-touch-icon은 없고 manifest 아이콘은 SVG 하나다 — 아이폰 홈 화면 아이콘이 무엇으로 그려지는지는 아이폰 실기로 보지 않았다.
  - **폰트**: `--font-sans`(Manrope Variable → Pretendard → 시스템 한글) · `--font-mono`(JetBrains Mono → 시스템).
    `@fontsource-variable/*` 로 **self-host** 한다 — Tauri CSP가 `font-src 'self'`라 Google Fonts CDN은 앱에서 막힌다.
  - **셸은 `src/workspaceDesign.css`**: 264px 사이드바(브랜드 → 탭 → 프로젝트 목록 → 작업 루트 → 화면 설정·「도구 및 설정」)
    + 56px 헤더(제목 15/700 · 카운트 mono · 「업데이트 N」 · 「실행 도구」 팝오버 · 「새 프로젝트」). 흩어져 있던 도구는
    두 팝오버로 묶는다 — **「도구 및 설정」= 데이터·연결**(내보내기/불러오기/클라우드에 올리기(Push)·받기(Pull)/QR/AI 사용량/마법사/작업공간 잠금 복구/채널 연동 상태),
    **「실행 도구」= 배율·터미널·AI 빠른 실행·Claude --bg/tmux/권한 우회·빌드**. 이동만 했지 testid·핸들러는 그대로다.
  - 위계는 색이 아니라 크기·굵기(제목 22/800 · 화면 제목 15/700 · 섹션 13/700 · 본문 13 · 보조 11.5 · 캡션 11), 테두리 우선,
    그림자는 떠 있는 것(팝오버·다이얼로그·토스트)에만. 터미널(`--term`)과 코드 블록은 두 테마 모두 어둡게 고정하고
    **xterm 내부(span·canvas·textarea·ANSI)는 전역 CSS로 덮어쓰지 않는다.**
  - 모바일(≤640px): 입력 16px, 버튼 44px 이상. 원격제어·포털 모바일 화면은 `AgentsToZ Mobile.dc.html`이 정본.
  - ⚠️ **iOS는 16px 미만 글자칸에 포커스하면 페이지를 16/글자크기 배로 확대하고 blur 뒤에도 그대로 둔다.** 워크룸 입력칸이
    13px라 휴대폰 포털이 1.23배로 확대돼 428pt 화면이 528pt 「페이지」가 됐다(TestFlight 712, 2026-10-09 — 「기록」 탭 365–468pt,
    종료 대화상자 왼쪽 잘림. CSS 폭은 그대로라 `scrollWidth`로는 안 보인다). `index.css`의 전역 16px 하한은 명시도 (0,0,1)이라
    `.ai-terminal-panel .ai-terminal-command textarea` 같은 컴포넌트 규칙에 **진다** — 글자 크기를 정하는 컴포넌트는 자기 모바일
    블록에서 16px를 다시 적고, iPhone 가로(640px 초과)·iPad도 확대하므로 `(max-width:640px), (pointer:coarse)`로 건다.
    `select`는 iOS가 메뉴로 열어 확대하지 않는다. 또 WebKit은 `appearance:none` select가 트랙 전체를 차지하는 grid 칸에 있으면
    선택된 긴 이름을 페이지 스크롤 폭에 더한다(428에서 692px) — `.ai-terminal-select`의 `overflow:hidden`을 빼지 말 것.
    검증: `tests/remote-workroom-ios-zoom.e2e.mjs`(Chromium·WebKit, 390/428/가로 926).
  - **휴대폰 레이아웃 감사(2026-10-16)**: 워크룸의 터치 크기(44px·select 16px)도 `(max-width:640px), (pointer:coarse)`에 건다 —
    iPhone 가로(926×428)가 데스크톱 밀도였다(키 30px·버튼 32px·기기 탭 28px·428pt 화면에 466px 터미널). 그 블록은
    `AiTerminalPanel.css` **맨 끝**에 둔다(같은 명시도의 세션 탭 36px 규칙을 이겨야 한다). 아이콘 버튼(「작업 세션 새로고침」)과 툴바 마지막 칸의
    44px도 `(pointer:coarse)`에서는 컨테이너 폭과 상관없이 준다 — ≤760px 컨테이너 안에만 두었더니 패널이 870px인 iPad 가로에서 32px로 남았다. 휴대폰 포털의 세션 목록은 160px 상자에
    가두지 않는다(두 번째 실행 중 세션이 숨은 안쪽 스크롤 뒤에 있었다). QR 스캐너 배경은 음성 도크(1000·전체 화면 1200)보다 위(1300)다.
    프로젝트 탭 「기기 선택」 팝오버는 하단 탭(z 40) 아래(39)이고 ≤430px에서는 도구 줄에 매단다. 검증: 포털 빌드 +
    `bun tests/remote-phone-layout.e2e.mjs <dir> [shots]`(WebKit·Chromium, 320/390/428·가로 926·iPad 가로 1180×820 — 문서 폭은 innerWidth가 아니라
    기기 폭과 비교, 44px, elementFromPoint로 겹침).
  - **휴대폰 화면 밀도(2026-10-02 아이폰 17 실기 점검)**: 내용 앞의 머리가 탭마다 ~200px였고 프로젝트 행 하나가 ~180px(버튼 5~6개), 북마크 카드가 ~200px였다.
    지금 ≤640px에서는 머리에 탭 이름만(`.remote-brand`·「내 작업 공간」 숨김), 자주 쓰는 프롬프트 줄은 홈·원격 작업에서만, 「QR 스캔」 큰 버튼은
    응답하는 Mac이 없을 때만(있으면 「연결 정보」 안 `remote-portal-scan-more`), 프로젝트 행은 「작업 · 더 보기」(`portal-project-row-more`),
    북마크는 11-23부터 카드가 아니라 한 줄 행(이름·주소 두 줄, 체크박스·고정·수정·삭제 44px), 도크는 대기 중 「눌러서 말하기」 줄을 숨긴다. 버튼을 지운 것이 아니라 접은 것이다.
    워크룸은 **실행 중인 세션이 있으면 빈 「새 작업」 칸을 접는다**(`workroom-composer-toggle`, 초안 진입은 연다) —
    2026-10-05부터 휴대폰만이 아니라 Mac도 그렇다(세션 2개가 도는데 그 위에 빈 칸과 `0/24,000바이트`가 먼저 보였다).
    지우는 것이 아니라 접는 것이다: 첫 요청을 담아 새 세션을 여는 유일한 길이기 때문이다. ⚠️ 머리에서 브랜드를 숨기면
    그리드 첫 칸이 제목이 되도록 열 정의도 바꿔야 한다 — 안 그러면 VOC 버튼·「연결됨」이 1fr 칸으로 밀려 가로로 늘어난다(v565 실기에서 났다).
  - **휴대폰 워크룸은 세션을 전체 화면으로 연다 (w7, 2026-10-16)**: 카드 안의 카드에 머리·Mac 탭·하단 탭·음성 도크가 화면을 먹어 터미널이
    1/3쯤이었다(VOC: 「클로드·코덱스 원격은 안 답답한데」). Mac이 워크룸을 늘 새 창으로 여는 것처럼, 휴대폰(≤640px 또는 coarse pointer —
    `useWorkroomSessionFullscreen`, `src/workroomSessionView.ts`)의 원격 작업은 **두 단계**다. 포털이 `AiTerminalPanel`에 `sessionFullscreen`을
    명시적으로 넘기고(이 Mac·커뮤니티 기기 패널 둘 다), 패널은 `remote`일 때만 따른다.
    - **목록**: 기기 탭·대화 기록·커뮤니티는 그대로이고(실행 칸은 w11부터 「새 작업」 시트에 있다), 세션은 행(이름·AI, 소유, 상태, 「HH:mm 시작」, 44px+)이다. **터미널도 세션 입력칸도
      없다** — 그래서 목록에서는 `read`를 보내지 않고 `list`(5초)만 돈다(`sessionShown`이 xterm·읽기 effect를 막는다).
    - **세션 화면**(`workroom-session-view`, `role=dialog aria-modal`): body에 portal한 층이라 포털 머리·Mac 탭·하단 탭(40)·음성 도크(1000)를 덮고
      (z 1100), 자막 전체 화면(1200)·QR 스캐너(1300) 아래다. 위 줄 「← 워크룸」·세션 이름·세션 바꾸기 select·원본/읽기·「⋯ 더 보기」(2026-11-30 T5부터 한 줄, A−/A+·설정 등은 메뉴 안), 가운데 터미널(남은 높이
      전부 — 2026-11-30 전에는 − 32px. 나머지는 한 번 내리면: 사용법·교정 안내·작성 내용 보관·슬래시 줄·세션 하단(종료)), 아래 고정 입력칸 + 키 줄. **visual viewport**를 덮는다
      (`--workroom-view-top/height`) — iOS 키보드가 올라오면 함께 줄어 입력칸이 키보드 위에 남는다. 열린 동안 `:root[data-workroom-session-view]`가 페이지 스크롤을 막는다.
      가로 iPhone(가로 방향·높이 ≤500px)에서는 입력칸과 키 줄이 **한 줄**이다 — 위아래로 쌓으면 터미널이 428 중 202px로 인라인 카드(248px)보다 작았다.
      높이 380px 이하의 짧은 가로 터치 화면에서는 스크롤 영역의 위아래 여백을 4px로 줄이고 터미널에 영역 전체를 준다. 다음 항목은 스크롤하면 보인다.
      832×330에서는 예전 32px 미리보기와 여백 때문에 터미널이 160px에 그쳤다. 같은 크기의 WebKit·Chromium 검사에서 기존 191px 기준,
      다음 항목 스크롤, 44px 터치, 모의 키보드와 키보드 없는 PTY 행 수를 함께 확인했다. 실기 키보드는 별도 확인이 필요하다.
      **v5 Mac의 진행 띠(M3, `WorkroomLiveStrip`)는 이 높이에서 가져간다**(2026-12-05 리뷰 M3-10) — 「남은 높이 전부」는 띠가 없을 때다.
      세로로 긴 화면(높이 >700px)은 띠가 터미널 위 한 칸을 차지한다(390×844에서 띠 119px, 터미널 555px ≥ 55%). 높이 700px 이하 세로(SE)는
      머리줄·메모를 한 줄씩으로 접어 「자세히」를 남긴다(320×568에서 띠 96px, 터미널 302px ≥ 50%). 키보드가 올라오면 머리줄 한 줄뿐이고,
      짧은 가로(높이 ≤500px)에서는 그 한 줄이 칸을 차지하지 않고 터미널 오른쪽 위에 겹친다(버튼 없음, 탭은 터미널로 통과, 「⋯」 메뉴 아래) —
      그래서 가로 터미널은 띠가 없을 때와 같다(926×428에서 262px). 검사: `tests/remote-phone-layout.e2e.mjs` 「tp-strip-layout」(WebKit·Chromium,
      모의 키보드에서 입력칸이 보이는 영역 안). ⚠️ 832×330은 띠와 무관하게 251caff69에서도 터미널 160px(<191px)이고 offsetTop 24 모의 키보드에서
      입력칸이 잘린다 — 위 「191px 기준」 문장과 어긋나는 별도 결함이다(2026-12-05 실측, 행렬 `PHONE_LAYOUT_SIZES=832x330`).
      포털의 오프라인 배너와 음성 도크를 덮으므로 둘 다 스스로 말한다: 오프라인이면 `workroom-session-view-offline`(닫지 않는다), 음성 대화가 이어지는
      중이면 `workroom-session-view-voice`(「음성 대화가 계속됩니다 · 누구」 + 「음성 창 보기」(= 「←」) · 「음성 종료」) — 음성 상대 전환이 바로 이 화면을 여는
      것 중 하나라서, 통화 중에 도크의 상태·종료가 가려졌다(w7 리뷰).
    - **여는 것**: 새로 고른 세션은 무엇이든 — 행 탭, 「작업 시작」, 대화 기록 이어 열기(keepDraft entry), 세션을 지목한 entry·`resumeLatest`(프로젝트
      「작업하기」, 음성 상대 전환), 「그 세션으로 이동」, 그리고 (w11) 새로고침 전에 열려 있던 세션(아래). 열면 초점이 대화상자로 간다 — 입력칸에 주지 않아
      키보드가 바로 올라오지 않는다.
    - **닫는 것**: 「←」, 하드웨어 Escape(입력칸·터미널·목록·select 안이 아닐 때 — 거기서는 CLI의 Esc다. 화면에서 연 대화상자(「세션 종료」) 안의
      Escape는 그 대화상자만 닫는다 — `sessionViewEscapeCloses`의 세 번째 인자가 세션 화면 자신이다), 웹 포털(Safari·Chrome)의 브라우저 뒤로. 세션은 계속 돈다.
      ⚠️ **iOS 앱(TestFlight)에는 뒤로 제스처가 없다** — WKWebView가 `allowsBackForwardNavigationGestures = false`이고(`LANWorkroomView.swift`)
      페이지 기록용 뒤로 버튼도 없다. 앱에서는 「←」와 하드웨어 Escape만 닫으며, 앱의 네이티브 머리(「내 작업 공간」)는 이 화면 위에 그대로 남는다.
      초점은 그 세션의 행으로 돌아간다. 열 때 history 항목 **하나**(`{...state, workroomSessionView: token}`)를 push하고, 이미 열린 채 다시 열면 push하지
      않으며, 안에서 닫으면 그 항목을 `history.back()`으로 뺀다. 「세션 종료」 뒤에는 다른 세션을 열지 않고 목록으로 돌아온다. 탭·pane 전환·Mac 전환
      (언마운트)·선택 해제·넓은 화면이 되면 닫는다. Tab 키 초점 가두기는 없다(`aria-modal`과 덮개뿐).
      언마운트·남은 항목 정리는 한 턴 뒤에 한다 — StrictMode의 흉내 언마운트가 entry가 막 연 화면을 닫지 않게, 앞 Mac 패널이 자기 항목을 먼저 빼게.
    - ⚠️ **「워크룸을 떠남」은 `visible`이 아니라 `onScreen`이다.** 포털은 Mac의 프로젝트를 더 받는 동안(자동 sweep 재시도, 약 5초 뒤) `visible`을
      내린다. 그것을 떠남으로 읽던 동안 열어 둔 세션이 사용자가 아무것도 누르지 않았는데 닫혔고 다시 열리지 않았다(w7 리뷰). 포털이 두 패널에
      `onScreen={visible}`(탭·pane, 그리고 그 Mac이 연결됨)을 따로 넘기고, 불러오는 동안 세션 화면은 열린 채 터미널만 비었다가 돌아온다. Mac 연결이
      `online`을 벗어나면(다시 페어링·해지) 그것은 연결이 바뀐 것이라 예전처럼 닫는다.
    - ⚠️ **빈 걸음을 남기지 않는다** — 화면에 아무 변화 없는 뒤로·앞으로는 고장으로 읽힌다(w7 리뷰). 「←」 뒤의 **앞으로**는 그 항목에서 세션 화면을
      다시 연다(보일 세션이 없으면 그 항목을 건너뛴다). **새로고침**(iOS가 회수한 WebContent를 다시 띄울 때도)이 남긴 항목은 한 걸음 뒤로 물러나 그
      앞의 목록 항목으로 간다 — 제자리에서 표지만 지우면 똑같은 목록 항목 둘이 남았다. 판정은 이 로드가 만든 token 집합(`newWorkroomSessionViewToken`·
      `isStaleWorkroomSessionViewState`)이다. 패널이 스스로 부른 `back()`은 `viewBacks`로 세는데, 화면이 넓어져 닫힐 때는 listener가 이미 떨어진 뒤라
      그 popstate를 아무도 못 들었다 — 그래서 listener를 다시 달 때 0으로 돌린다(안 그러면 다음 진짜 뒤로가 삼켜졌다).
    - **키보드가 올라와도 PTY는 키보드 없는 크기다.** 휴대폰은 입력 직전에만 크기를 주장하는데, 그 순간은 대개 키보드가 올라와 있다. 줄어든 화면으로
      주장하던 동안 Mac의 CLI가 ~12줄로 다시 그려진 채 남았고, 키보드를 내리면 읽기 보기가 전체 화면에 12줄만 보였다(w7 리뷰). 지금은 키보드가
      올라온 동안(`visualKeyboardOpen` — visual viewport가 layout보다 120px·15% 넘게 짧음) xterm이 **키보드 없을 때의 행 수**를 유지하고(`fitScreen`,
      폭·글자 크기가 같을 때만), 위 행을 잘라 **커서 행이 보이게** 스크립트로 스크롤한다. 주장도 그 크기다. 키보드 없는 크기를 아직 모르면 예전처럼 맞춘다.
      키보드가 올라온 동안 입력칸 아래 홈 인디케이터 여백(`env(safe-area-inset-bottom)`)은 뺀다.
    - `@`·`/` 후보 목록은 입력칸 위로 열리되 **위 줄과 입력칸 사이의 높이**(`--workroom-menu-room`)를 넘지 않는다 — 가로 + 키보드에서 화면 위로 넘어가
      첫 후보를 누를 수 없었다. 세션 화면의 버튼은 `touch-action: manipulation`이다(`.remote-shell button` 규칙이 body 층에 닿지 않아, 키를 빨리 두 번
      누르면 iOS가 두 번째를 확대로 읽을 수 있었다).
    - ⚠️ **포털의 `navigateWorkspace`는 세션 화면 항목을 replace한다**(`withoutWorkroomSessionView`). `{...history.state}`를 그대로 push하면 새 탭 항목이
      그 표지를 들고 가 패널이 자기 항목으로 읽고 `back()`해 탭 전환을 되돌린다.
    - ⚠️ **로그인 정리의 `replaceState(null, …)`가 탭을 지웠다** — 상태 없는 항목은 popstate에서 「홈」으로 읽혀, 세션 화면에서 뒤로 가면 홈에 떨어졌다
      (이번 e2e가 잡았다). 이제 `workspaceTab`을 남긴다.
    - ⚠️ **body 층이라 범위 규칙이 닿지 않는다**: 루트에 `.ai-terminal-panel`을 함께 달아 패널 토큰·공용 규칙은 받지만, `.remote-workroom-content …`
      (글자 14/13px)와 `.remote-shell textarea`(16px 하한)는 `.ai-terminal-session-view`로 다시 적었다 — 빠뜨리자 가로 iPhone에서 xterm 보조 textarea가
      14px라 iOS 확대 대상이 됐다(`remote-workroom-ios-zoom.e2e.mjs`의 세 번째 상태가 잡았다).
    - 목록은 터미널을 읽지 않으므로, 보관된 입력(`REQUEST_UNSENT`·`…_AHEAD`)과 오프라인 입력 오류는 **성공한 `list`**도 지운다 — 컨트롤러는 outbox에
      무엇이 남아 있으면 모든 터미널 요청을 거절하므로 `list`가 됐다면 보관된 요청은 이미 나갔다(읽기 성공과 같은 근거). 예전에는 그 오류가 다음 탭까지 목록에 남았다.
    - 바뀌지 않는 것: Mac 앱·팝아웃·Mac이 다른 기기를 모는 `WorkroomDeviceSwitch`·데스크톱 브라우저(fine pointer)는 예전처럼 인라인이다. 보기만으로 PTY
      크기를 바꾸지 않는 규칙(주장은 여전히 입력 직전에만 한다), `projects` 내용 고정, 읽기 박자·snapshot, 제출 영수증·작성 내용 보관·`@` 전달·launch 영수증은 그대로다.
      **같은 Wi‑Fi QR 페이지(`remoteControlMobilePage.ts`)에는 전체 화면 보기를 넣지 않는다(결정, w11·critique 36)** — 그 페이지는 터미널
      하나가 본문인 비상용 화면이고(세션 목록이 select 하나), React 패널이 아니라 `toString()`으로 심은 함수들이라 두 번째 구현을
      만들면 표면이 두 배가 된다. 휴대폰 작업의 주 화면은 포털이다. 대신 그 페이지의 「세션 종료」는 확인을 받고 키 줄에서 떨어져
      세션 줄(「세션 기억하기…」 옆)에 있고, 입력칸은 textarea다(Enter 전송·Shift+Enter 줄바꿈·IME 조합 중 Enter는 무시, 여러 줄은 한 번에).
    - 검증: 포털 빌드 + `bun tests/remote-phone-layout.e2e.mjs <dir> [shots]`(WebKit·Chromium, 320/390/428·가로 926·iPad 1180: 목록에 터미널 없음, 행 탭 =
      화면 전체 덮개·터미널 ≥55%(375pt 이상 세로)·머리/하단 탭/도크 덮임, 흉내 낸 키보드에서도 입력칸이 보이는 영역 안, 「←」·뒤로·Escape·초점 복귀·history
      push 1회·back 1회, 탭 전환이 항목을 replace, 「작업 시작」이 연다, 목록에서 read 0, 오프라인 안내, 데스크톱 1280 fine pointer는 인라인 그대로;
      w7 리뷰: 버튼의 touch-action, 가로 터미널 ≥ 인라인 카드, 키보드 위 입력의 주장 행 수 ≥ 키보드 없는 행 수·원본 터미널에서 커서 행이 보임, 가로·320pt +
      키보드에서 `@` 목록이 화면 안, 「세션 종료」 대화상자의 Escape, 「←」 뒤 앞으로, 그리고 따로 도는 세 경우 — 자동 sweep 재시도 중 열린 화면 유지,
      보관된 입력 오류가 `list`로 지워짐, 600px 데스크톱 창을 넓혔다 좁힌 뒤 뒤로 한 번에 닫힘),
      `tests/workroom-usability.e2e.mjs`의 `remote-fullscreen-*`(entry·이어 열기 keepDraft·resumeLatest·시작·「그 세션으로 이동」·세션 종료; 불러오는 동안
      유지·대화상자 Escape·음성 대화 줄·새로고침이 남긴 항목), `tests/remote-workroom-ios-zoom.e2e.mjs`, `tests/workroom-session-view.test.ts`.
      ⚠️ Playwright에는 화면 키보드가 없다 — 키보드는 visualViewport 값을 덮어써 흉내 냈을 뿐이고(세로 42%·SE 46%·가로 49%) 실기 iPhone 키보드로는 아직
      확인하지 않았다. 음성 대화 줄은 `voiceMediaClient`의 상태를 직접 넣어 확인했다(실제 통화로는 아니다).
  - **휴대폰 세션 화면의 입력 줄 (2026-11-30 화면 검토)**: 고정 입력칸의 전송 버튼은 휴대폰 세션 화면에서 한 줄 「전송」이다(접근 이름은 그대로
    「현재 세션에 전송」 — 테스트·보조기기가 같은 이름을 쓴다). 예전에는 96px 칸에서 「현재 세션 / 에 전송」 두 줄로 꺾였다. 키 줄은 원격(`mobile`)에서
    `1·2·3·더보기·Esc·Enter·↑·↓·직접 입력·Tab…` 순서다 — CLI 질문이 가장 자주 요구하는 키가 첫 화면에 있고, 예전에는 Enter가 가로 스크롤 끝에 있었다.
    「직접 입력」의 접근 이름은 「터미널 직접 입력」 그대로다. 글자 라벨 키(`ai-terminal-key--label`)는 sans 글꼴이다 — mono 글꼴이 한글을 넓은 칸으로 벌렸다.
    Mac·팝아웃의 키 줄과 문구는 그대로다. 검증: `remote-phone-layout.e2e.mjs`(WebKit·Chromium 320/390/926), `workroom-number-keys.e2e.mjs`, `workroom-usability.e2e.mjs` 104/104.
    ⚠️ 같은 실행에서 `sending-390x844`(답 유실 뒤 복구 배너)는 이 변경 전 main에서도 실패하고, `launch-unlisted-once`는 변경 전후 모두 6번 중 2번 흔들린다 — 따로 볼 일이다.
  - **데스크톱 워크룸 다듬기 (2026-11-30 실제 창 검토)**: ① 인라인 입력칸 아래 세 줄짜리 IME·키·첨부 안내는 「?」(`workroom-inline-command-help`) 뒤로
    갔다 — 휴대폰 세션 화면과 같다. 팝아웃의 한 줄 안내는 그대로 보인다. **이것은 데스크톱 인라인만이다** — 원격(휴대폰·브라우저) 인라인 입력칸은
    안내를 늘 보이고 인라인 「?」를 그리지 않는다(세션 화면의 「?」와 상태를 같이 써서 한쪽에서 연 것이 다른 쪽에 남았다, `src/workroomComposerHelp.ts`).
    26px 「?」는 `(min-width:641px) and (pointer:fine)`에서만 — 좁은 창·터치에서는 다른 아이콘 버튼처럼 44px다. ② 창·글꼴 크기 변화로 보낸 `resize`가 그사이 끝난 세션 때문에 거절되면
    빨간 「종료된 터미널입니다. 새 세션을 여세요.」를 띄우지 않는다(`isQuietEndedSessionResizeError`) — Codex가 죽은 팝아웃에서 터미널 아래 회색 종료
    안내와 같은 말이 빨간 오류로 겹쳐 있었다. 입력·제출 거절은 예전처럼 말한다.
    남은 것(실측): 1120×780 팝아웃에서 터미널이 ~230px — 기기 탭·「업데이트 전 실행 중이던 작업 세션 N개」 카드·세션 머리·보기 탭이 위를 먹는다.
    xterm 글꼴(`ui-monospace, SFMono-Regular, Menlo`)에 한글이 없어 대체 글꼴이 두 칸보다 좁아 「실 제 출 력」처럼 벌어진다(데스크톱·휴대폰 공통, 한글 코딩 글꼴 번들이 필요).
  - **워크룸 화면 배치 (2026-11-30, mission wr-layout)**:
    ① 데스크톱(인라인·팝아웃, rail 제외·원격 제외): 슬래시 칩 줄과 키 두 줄을 「키·명령」(`workroom-keys-toggle`) 하나 뒤로 접었다. 기본은 닫힘,
    브라우저별로 기억(`src/workroomKeysDisclosure.ts`, 저장소 실패는 닫힘), 「터미널 직접 입력」이 켜진 동안은 그 끄기 버튼이 접힌 키 안이라 펼친 채 둔다.
    키를 누르는 하네스(`workroom-number-keys`·`-input-lifecycle`·`-popout`·`-usability`·`-attachments-tauri`)는 setup에서 한 번 연다.
    인라인 터미널은 이제 진짜 55vh다 — `.ai-terminal-surface`가 `flex: 1 1 0%`라 `height`가 무시되고 열이 남긴 만큼(1000×1050에서 394px)만 받았다.
    `flex-basis:55vh`(`:where`로 기존 특이도 유지 — 원격·휴대폰·팝아웃·넓게 보기·나란히·세션 화면 규칙이 그대로 이긴다)로 호스트 450/480 → 679px, 24 → 36/33행
    (`workroom-rendering.e2e.mjs`가 ≥585px·≥30행·기본 닫힘·기억·접어도 resize 0을 검사). 지금 저장·세션 종료를 머리 메뉴로 옮기는 것은 하지 않았다.
    ② 휴대폰 세션 화면: 키 줄·도구 줄은 가로 스크롤이고 끝 키가 반쯤 잘린 채 아무 표시가 없었다 — 넘친 쪽 가장자리를 흐린다(`data-scroll-fade`,
    `src/workroomScrollFade.ts`, 토큰 색의 alpha만 쓰는 mask). ⚠️ mask는 그 줄이 연 팝오버(워크룸 설정)까지 잘라서, 열린 `[open]`이 있으면 mask를 뺀다.
    감시는 터미널 호스트(`.ai-terminal-screen`·`.ai-terminal-readable`) 안의 변화를 무시하고(xterm DOM 렌더러가 출력마다 줄을 바꾼다) 다시 찾기를 한 프레임에
    한 번으로 묶으며, 문서에서 빠진 줄은 리스너·ResizeObserver를 풀어 준다.
    머리 한 줄 + 「더 보기」 메뉴·키 줄 접기는 이 라운드에서 하지 않았고, **mission2(2026-11-30)에서 했다** — `docs/claude/workroom.md`의 「휴대폰 세션 화면 한 줄 머리」.
    휴대폰 세션 화면의 「터미널 집중」 버튼은 그때 없어졌다(데스크톱 전용 창에는 남음). 새 testid: `workroom-session-view-more-toggle`·`-tools`·`-below`·`workroom-keys-row-toggle`.
    ③ 연결한 Mac이 없는 휴대폰 워크룸: 연결 안내(`remote-view-only`)가 빈 세션 카드 **위**에 오고, 탭의 QR 버튼은 안내 안의 하나뿐이다(맨 위 `remote-portal-scan`을
    그 경우만 그리지 않는다). 세션 카드·「더 보기」·방 입구는 그대로 아래에 있다 — 통째로 숨기면 `list-loading`·`community-states`·`home-status`가 깨졌다.
    `remote-phone-layout`의 inbox-first는 390×844 첫 실행 행 < 300px와 페이지 끝에서 하단 탭 밑에 깔린 요소 0을 함께 본다(main에서도 통과 — 회귀 방지용).
    ④ **「도구」 하나 (mission2 T6, 2026-11-30)**: 휴대폰 개요의 접힌 「더 보기」가 「도구」가 됐고(testid `remote-workroom-more`·`-toggle` 그대로), 파일·변경
    (`RemoteWorkroomFilesEntry` — 포털이 `filesToolsSlot`으로 createPortal)과 업무 스레드(`remote-workroom-threads-entry`)가 그 안으로 들어갔다. 순서: 세션 목록 → 「도구」
    → 연결 정보. 넓은 화면(sessionFullscreen 아님)은 그대로 — 업무 스레드가 예전 자리에 있다. ⚠️ **대화 기록과 「세션 기억하기…/내가 한 말」은 옮기지 않았다** —
    대화 기록은 결과를 모르는 이어 열기 요청(`remote-workroom-history-pending`)을 보여 주므로 접힌 상자 안에 숨기면 안 되고, 기억 버튼은 패널 카드 안이다.
    `remote-phone-layout`의 `tools-accordion`이 닫힌 「도구」 밖에 업무 스레드가 없음과, 열면(1탭) 업무 스레드·파일·변경을 누를 수 있음(2탭)을 본다.
    `remote-copy-states`의 업무 스레드 두 시나리오는 「도구」를 먼저 연다.
    검증 실측: `remote-copy-states` webkit 22/24 — 실패 둘(`community-rooms-legacy-platform`·`dock-opens-native-fleet`)은 origin/main 빌드에서도 똑같이 실패.
    `remote-phone-layout` 리뷰 케이스의 `sending-390x844`는 위 기록대로 main에서도 실패. `workroom-attachments-tauri`는 origin/main에서도 「No unmocked request」로 전부 실패한다.
  - **휴대폰 워크룸 다듬기 (w11, 2026-10-16 — 계획 S4, critique 17·34·35·36)**:
    - **받은 편지함 먼저**: 휴대폰(`sessionFullscreen`)의 원격 작업은 머리·Mac 탭 바로 아래가 워크룸 카드이고, 카드 첫 줄이
      「작업 세션 N · ⟳ · 새 작업」(`workroom-new-task`) 한 줄, 그다음 기기 탭·세션 행·「종료된 세션 보기」·「세션 기억하기…/내가 한 말」,
      카드 뒤에 접힌 「더 보기」(`remote-workroom-more` / `-toggle`) — 프로젝트 관리·아젠투지 대화·대직 버튼과 자주 쓰는 프롬프트 줄이
      그 안에 있다(지운 것이 아니다, testid 그대로. 2026-11-08 감사로 「워크룸 이어가기」는 「대화 세션」, 「커뮤니티」는 「아젠투지 대화」가 됐고
      쌓인 VOC는 머리글 VOC 버튼으로 간다). 그중 한 칸을 고르면 「더 보기」는 열린 채 세션
      자리에 온다. 휴대폰은 원격 작업을 `workroom` 칸으로 열고, 커뮤니티·대직을 다시 누르면 `projects`가 아니라 세션으로 돌아간다.
      ⚠️ 프롬프트 줄은 **한 요소를 두 자리(맨 위·「더 보기」) 사이로 옮긴다**(`guideHost` + 포털) — 두 번 렌더하면 다시 마운트돼 불러온
      목록이 사라진다. 기기 탭은 휴대폰에서 한 줄 가로 스크롤이다. 첫 실행 중 행은 세로 모든 크기에서 253–372px, 가로 926×428·844×390에서
      263–328px이다(예전 390×844에서 1,273px).
      ⚠️ **「새 작업」을 목록 끝에 두지 말 것(리뷰)** — 쉬고 있는 화면에서 떠 있는 음성 도크가 그 자리(하단 탭 바로 위 띠)를 덮어, 390×844에서
      「새 작업」을 누르면 음성 패널이 열렸고 SE(375×667)에서는 첫 행까지 도크 아래였다. 그래서 머리 줄에 두고(Claude·Codex 앱도 「새」는 위에
      있다), 「기기」 라벨·소유 줄·「누르면 전체 화면」 안내는 화면 읽기용으로만 남기며(`ai-terminal-panel--overview`), 카드 가장자리를 줄이고
      (`remote-workroom-content--overview`), 넓은 칸(≥560px)에서는 행을 한 줄로 한다(이름은 말줄임). ⟳는 세션이 없어도 머리 줄에 있다 — 예전에는
      목록 머리에만 있어 빈 목록에서 「터미널 새로고침」이라는 안내가 없는 버튼을 가리켰다. 짧은 가로 화면에서는 도크가 첫 행의 오른쪽 끝(시작 시각·꺾쇠)
      위에 떴다 — 행 전체가 한 탭 대상이라 왼쪽·가운데가 비어 있으면 된다고 보았다. 2026-11-10 실기 QA(H2) 뒤로는 아래
      「짧은 가로 터치 화면」처럼 쉬는 도크가 페이지 끝에 들어가므로 `rest-<크기>`는 모든 크기에서 행 전체(왼쪽·가운데·오른쪽)를 본다.
    - **휴대폰의 프로젝트 목록은 「프로젝트·폴더」 탭 하나다 (2026-11-24, 사용자 결정 「프로젝트·폴더 탭 하나로」).** 예전에는 같은 프로젝트가
      두 곳에 있었다 — 탭의 저장된 목록(실기: 57개)과 「워크룸 → 더 보기 → 프로젝트 관리」의 Mac 실시간 목록(81개, 카드형).
      이제 `sessionFullscreen`에서 Mac이 연결돼 있으면 탭이 **그 Mac의 실시간 목록**을 그리고(`liveProjectsTab`), 탭 맨 위의
      `remote-project-source`(「<Mac 이름> 실시간 · 저장된 목록」)로 저장된 목록을 본다. 연결이 없으면 예전처럼 저장된 목록뿐이다.
      실시간 목록만 보면 저장 목록과 Supabase 조회를 시작하지 않는다. 저장 목록·북마크·장기기억을 처음 표시한 뒤에는 탭을 바꿔도 검색과 선택을 보존한다.
      「더 보기」에서는 「프로젝트 관리」가 빠졌고(요약 줄도 「아젠투지 대화 · 대직 · 자주 쓰는 프롬프트」), 눌러도 변화가 없던 「대화 세션」은
      다른 칸(아젠투지 대화·대직)에 있을 때만 돌아가는 길로 보인다. 휴대폰이 아닌 넓은 화면은 그대로다(「프로젝트 관리」 칸 유지).
      - 구현은 **옮기지 않고 같은 DOM을 보여 주는 것**이다: 실시간 목록 섹션은 `.workspace-host-content` 안에 그대로 있고, 탭에서는
        `<main>`의 `data-remote-pane`을 `projects`로, `data-live-projects="true"`를 달아 기존 CSS가 그 섹션을 그리게 한다
        (`remote-control-portal.css`의 「워크룸 탭이 아니면 숨김」 규칙에 `:not([data-live-projects="true"])`). 상태 `remotePane`은
        휴대폰에서 `projects`가 되지 않는다 — 그 칸을 여는 옛 경로(카드의 「기억·정리·테스트」, 세션의 「세션 기억하기」, 되살린 기록)는
        `showProjects()`와 가드 effect가 탭으로 보낸다. 「프로젝트 작업 마무리」 패널도 탭에서 열린다.
      - 실시간 목록에서는 머리글의 연결 상태 칩(`remote-connection-state`)도 보인다 — 「실시간」이라고 쓴 화면이 끊긴 것을 숨기면 안 된다.
      - ⚠️ 같은 컨테이너를 보여 주므로 **워크룸 자신의 항목이 탭에 새어 나온다** — 처음 구현에서 「업무 스레드」·「더 보기」·「연결 정보」가
        전환 단추와 목록 사이에 그려졌다(레이아웃 테스트 스크린샷으로 발견). 셋 다 `!liveProjectsTab`으로 막았고 `remote-work` 시나리오가
        세 선택자의 개수 0을 검사한다. 이 컨테이너에 워크룸 전용 블록을 더하면 같은 조건을 붙일 것. 연결 줄과 「새로고침」은 남긴다.
      - 프로젝트 이름 없이 부른 `openRemoteWork()`(저장된 목록의 「원격 작업으로 이동」)는 휴대폰에서 워크룸의 세션 화면을 연다 —
        눌렀던 목록으로 되돌아오면 버튼이 죽은 것처럼 보인다.
      - 검증: `tests/remote-copy-states.e2e.mjs`(remote-work: 탭이 실시간 목록으로 열리고 저장된 목록이 그 밑에 그려지지 않음, 전환 뒤
        반대도 같음)·`remote-phone-offline.e2e.mjs`·`remote-phone-layout.e2e.mjs`. ⚠️ `rooms-newest-line`은 이 변경 전 main에서도
        실패한다(방의 글 상자가 내용만큼 늘어나 「다섯 줄이 상자를 채운다」 전제가 깨짐) — 따로 볼 일이다.
    - **휴대폰의 알림은 하단 탭 막대 위에 떠 있고, 탭을 옮기면 지워진다 (2026-11-24 실기).** `.remote-notice`는 하단 막대 화면
      (`max-width:1099px`, 짧은 가로 레일 제외)에서 `position:fixed`로 막대(와 그 위 도크, `--voice-dock-offset`) 위에 뜬다. 예전처럼
      페이지 맨 위 흐름에 넣으면 (1) 목록을 내린 채 누른 동작의 결과가 화면 밖에 생기고 (2) 그 높이만큼 모든 버튼이 밀린다 — iOS에는
      scroll anchoring이 없어, 실기에서 방금 누른 「Finder」 자리에 「Mac의 Codex에서 새 대화 요청」이 왔다(96px). (3) 알림이 다음 동작
      전까지 남아 북마크·기록 탭까지 따라다녔다(10분 뒤에도). 그래서 탭 막대로 **다른 탭**에 가면 지우고(페이지가 스스로 옮기는 이동은
      자기 알림을 세우므로 지우지 않는다 — `navigateWorkspace`가 아니라 막대의 onClick에서만), 닫기 버튼(`remote-notice-close`)을 둔다.
      페이지 위에 겹치므로 배경은 불투명(`var(--surface)` 위에 강조색 층)이다. 짧은 가로 레일 화면은 「페이지 열 위에 고정된 것이 없다」는
      규칙대로 흐름 안에 둔다. ⚠️ 오류(`.remote-alert`)는 아직 맨 위 흐름이다 — 같은 밀림이 남아 있다(버튼이 여럿이라 따로 볼 일).
      검증: `remote-copy-states.e2e.mjs`의 `action-copy`(누른 버튼이 2px 안에 그대로·알림이 막대 위 화면 안·닫기·탭 이동 시 지움).
      Chromium은 scroll anchoring이 스크롤된 상태의 밀림을 가릴 수 있으니 두 엔진으로 돌린다.
    - **`.workspace-pane-extra`는 첫 번째만 줄 끝으로 민다.** 둘(아젠투지 대화·대직)에 각각 `margin-left:auto`를 주면 남는 폭이 둘로 나뉘어
      하나는 줄 가운데, 하나는 끝에 선다(실기 2026-11-24). 휴대폰 「더 보기」에서는 앞의 두 칸 버튼이 없으므로 줄 맨 앞에서 시작한다.
    - **「새 작업」 시트**(`workroom-new-task-sheet`, body 층 z 1100, visual viewport): 프로젝트·AI·권한 우회 칩·계정(**계정이 둘 이상일
      때만**, `CliAccountPicker onlyWhenChoice`)·첫 요청·**시작 버튼 하나**. 도움말은 「?」(`workroom-new-task-help` → `-hints`) 뒤에 있다.
      세션 화면의 @/#·IME 안내도 「?」(`workroom-command-help`) 뒤다. 요청 칸을 여는 모든 것(요청을 실은 entry, 세션 기억하기…, 기억 검토)은
      휴대폰에서 이 시트를 연다. 시작하면 새 세션이 전체 화면으로 열리며 시트는 닫힌다. 시트의 입력칸도 16px 하한을 다시 적었다.
      시트는 세션 화면처럼 **history 항목 하나**(`workroomNewTask` 표지)를 가진다 — 웹 포털의 뒤로(Safari 가장자리 밀기)는 시트만 닫고(초안 유지)
      원격 작업에 남는다, 앞으로는 다시 연다, 「닫기」·Escape·떠남은 그 항목을 한 턴 뒤에 뺀다, 시작하면 세션 화면 항목이 그 자리를 **대신한다**
      (새 세션에서 뒤로 가면 목록이지 시트가 아니다), 이전 로드가 남긴 항목은 한 걸음 물러난다. 포털 탭 이동은 그 항목을 view 항목처럼 replace한다.
      시트는 개요를 덮으므로 **결과 미확정 launch 배너와 「새 세션 시작 결과 확인」이 시트 안에도 나온다**(열려 있을 때는 시트에만) — 없던 동안 같은
      프로젝트·AI의 시작 버튼이 이유 없이 꺼졌다. 막힌 그 조합은 `workroom-new-task-blocked`가 말한다. 시트의 OPS 안내는 「이 창을 닫고」
      「아젠투지 호출」을 누르라고 한다(도크가 시트 아래다). 새로고침 뒤 첫 목록을 기다리는 「있던 곳으로」 복원은 그 사이 사용자가 시트나 요청 칸을
      열었으면 하지 않는다(예전엔 시트를 닫고 키보드를 내리고 세션을 열었다).
    - **읽기 보기는 아래에 붙는다**: 바닥에서 40px 안이면 새 출력을 따라가고, 위로 읽고 있으면 「새 출력 ↓」(`workroom-readable-new-output`).
    - **있던 곳으로**: 열린 세션은 Mac별(`sessionScope`)로 localStorage에 30분 TTL로 기억한다(`src/workroomSessionView.ts`의
      `rememberOpenWorkroomSession`, 숨겨질 때 그리고 보고 있는 동안 그 세션을 읽을 때마다 1분에 한 번 `refreshOpenWorkroomSession`으로 갱신 —
      TTL은 연 때가 아니라 마지막으로 본 때부터 센다(리뷰: 30분 넘게 앞에 둔 채 새로고침하면 목록에 떨어졌다)) — 새로고침·iOS가 회수한 WebContent의 재로드 뒤 첫 목록에서 그 세션이 **아직 실행 중이면**
      전체 화면으로 다시 연다(끝났으면 목록). 닫으면(「←」·뒤로·종료·떠남) 잊는다. 새로고침이 남긴 항목은 예전처럼 한 걸음 물러난 뒤 다시
      열므로 history 길이가 늘지 않는다. ⚠️ 이게 되려면 **`remote/index.html`의 인라인 부트스트랩이 `history.state`를 보존해야 한다** —
      예전에는 `replaceState(null,…)`로 지워 새로고침마다 홈에 떨어졌다(탭도 잃었다). 그 스크립트를 바꾸면 CSP 해시를 세 곳(`remote/index.html`·
      `vercel.json` 두 줄·`mobile/ios/App/PortalSchemeHandler.swift`) 함께 바꾼다. `?tab=workroom`은 패널까지 연다(`terminalOpen`).
    - **「앱을 열면 보던 세션으로」 (2026-12-07, 옵트인 — 코드·격리 e2e로 확인, 실기 미확인)**: 위 복원은 워크룸 탭이 화면에 있을 때만
      돈다 — 홈으로 열리는 휴대폰(앱을 새로 열 때의 기본)은 거기까지 가지 않았다. 「설정」의 체크(`remote-settings-return-last-session`,
      행 전체가 44px, `agentstoz:return-last-session:v1`='1', 이 휴대폰에만)를 켜면, 탭을 정하지 않은 열기(`history.state`의 탭도 `?tab=`도
      없음 — 새로고침은 그 항목의 탭을 지니므로 「정한 열기」다)가 홈에 떨어졌을 때 선택한 Mac의 기록이 신선하면 워크룸 탭으로 간다
      (`src/remoteLastSessionReturn.ts`). 세션을 여는 것은 위의 복원 그대로다 — 아직 실행 중이면 전체 화면, 끝났으면 목록. 판정은
      **페이지마다 한 번**, 처음 고른 Mac에서(결과와 무관하게 끝), `selectedHostId` 문자열에만 건 effect이고, 푸시 탭·entry·사람이 누른
      이동(`navigateWorkspace`·뒤로/앞으로)이 먼저 있었으면 하지 않는다. 푸시 탭은 **컨트롤러가 받은 순간**부터 센다 — 그 첫 알림
      (「알림의 작업 세션을 여는 중입니다.」)이 신원 확인·목록보다 먼저 오고 그 사이에 Mac이 골라지므로, entry가 생긴 뒤에만 세면 워크룸으로 가서
      기억한 세션을 먼저 열었다(검토 2026-12-07; `notice` 콜백이 `navigatedRef`를 켠다). 탭이 그 판정보다 **늦게** 넘어오면 판정은 이미
      끝났고, 탭의 세션이 나중에 열린다(남은 한계). 기록은 이 설정이 **읽기만 한다** — `hasFreshOpenWorkroomSession`은
      `openWorkroomSessionToRestore`와 같은 형식·1분 시계 오차·30분 TTL로 보되 지우지 않는다(지우는 것은 워크룸의 복원과, 대화 기록을 고른
      홈의 「지난 대화」뿐 — [remote-control](remote-control.md) 「홈 정리 2」; TTL은 늘리지 않았다).
      탭만 바꾸므로 보내는 것도, PTY 크기를 바꾸는 것도 없다. 검증: `tests/remote-last-session-return.test.ts`(같은 기록 11가지 모양에서
      복원과 판정 일치·지우지 않음·배선), `tests/remote-fleet-waiting.e2e.mjs` 마지막 단계(두 엔진 390·320: 끔이면 홈에 남고 기록 그대로,
      켜면 B의 세션이 전체 화면으로 열리고 resize 0, `?tab=home`이면 홈), `tests/remote-workroom-push-tap.e2e.mjs` 8단계(설정 켬·B1 기록·
      B의 신원 답이 3초 늦은 B2 탭으로 차갑게 열기: B2만 열리고 B1은 한 번도 보이지 않음).
    - **정직한 전송 상태**: 전체 요청 제출이 가는 중이면 「보내는 중…」(`workroom-submission-sending`)이고, 복구 배너(`workroom-submission-recovery`)는
      결과를 모를 때(답 유실·시간 초과·미확정 영수증·로드 때 남은 기록)만이다. 배너의 두 버튼은 `ai-terminal-btn`(휴대폰 44px).
      ⚠️ **휴대폰(`sessionFullscreen`)에서만이다** — Mac·팝아웃·데스크톱 브라우저는 예전처럼 보내는 동안에도 복구 배너(꾸밈 없는 버튼)와
      「요청 전송 확인 중」이다(리뷰: 이 변경이 모든 표면에 번졌었다).
    - **launch 영수증만 온 시작**: `refresh()`가 읽은 목록을 돌려준다 — 예전엔 렌더 뒤에야 바뀌는 `sessionsRef`를 읽어 새 세션을 못 찾고
      아무것도 하지 않았다. 세 번까지 목록을 읽어 고르고, 그래도 없으면 「새 세션이 열렸습니다 — 목록을 확인하세요」. 그동안 시작 버튼은 꺼져 있다.
    - **음성 도크가 가리지 않는다**: 포털의 `html { scroll-padding-bottom }`이 하단 탭 + `--voice-dock-offset`이라, 끝으로 스크롤되는
      대상(초점·scrollIntoView)이 탭과 도크 위에 선다.
    - **짧은 가로 터치 화면(2026-11-10 실기 QA H2)**: iPhone 앱의 웹 뷰는 가로 832×330(Safari 약 926×428)이다. 떠 있는 쉬는 도크(≈113px)와
      하단 탭(68px)이 화면의 절반 넘게 덮어 북마크 검색칸·기록 「발언 프로젝트」·홈 「자세히」 위에 놓였다. 위 둘은 모두 **웹**이다(네이티브는
      맨 위 「내 작업 공간」 막대뿐이고 입력칸을 덮지 않는다). 그래서 `(pointer:coarse) and (orientation:landscape) and (max-height:500px) and
      (min-width:560px)`에서 **쉬는 도크(`data-active="false"`)는 모든 탭에서 페이지 끝에 들어가고**, 바닥 여백·scroll-padding은 하단 탭만
      비워 둔다(`:has()`로 도크 몫을 뺀다). 대화가 시작되면 도크는 다시 뜬다(접기·최소화 그대로). min-width는 키보드로 높이가 줄어든 세로
      Android가 입력 중에 도크를 옮기지 않게 한다. 같은 조건에서 북마크 카테고리 칸은 sticky·뷰포트 높이 상한을 풀어 페이지와 함께 스크롤한다
      (330px에서 마지막 행이 하단 탭 밑에 갇혔다). 검증: `remote-phone-layout`의 `landscape-fixed-<크기>`(832×330·926×428, WebKit·Chromium
      — 고정 요소는 아래 4분의 1 안, 탭마다 목표 컨트롤이 첫 화면에서 덮이지 않고 세 점 탭이 닿음, 북마크 칸 44px, 프로젝트 새로고침 이름·44px).
      ⚠️ 측정 전에 저절로 사라지는 고정 알림(`role=status/alert`, 예: 「Supabase에서 3개 항목을 복원했습니다」 3초)을 기다린다.
      **같은 조건(폭 1099px 이하)에서 하단 탭은 왼쪽 세로 레일(96px + 왼쪽 safe-area)이 된다**(H2 나머지, 같은 QA). 바닥 여백·scroll-padding만
      늘린 하단 탭은 맨 위(scrollY 0)에서 첫 화면의 마지막 행을 여전히 덮었다 — 기록 검색칸 29304px²·「세션 기억하기」 4619px²·「내가 한 말」
      3352px²·홈 「열기」 2816px²·프로젝트 새로고침 1232px². 고정 막대가 페이지 위에 있는 한 여백으로는 못 막는다. 페이지는 레일 오른쪽에서
      최대 760px로 가운데 놓이고 오른쪽은 `max(24px, safe-area-right)`. 세로·1100px 이상(원래 왼쪽 레일)·키 큰 iPad 가로는 그대로다.
      검증: 같은 사례의 `sweep`(탭마다 스크롤 위치 다섯 곳에서 페이지의 어떤 컨트롤도 탭 막대와 겹치지 않음)과, QA가 짚은 다섯 컨트롤을 맨 위와
      화면 아래 끝까지 내렸을 때 덮이지 않고 세 점 탭이 닿는지 보는 `expectUncovered`.
    - 검증: 포털 빌드 + `bun tests/remote-phone-layout.e2e.mjs <dir> [shots]`의 `inbox-first`·`new-task`·`dock-clear`·`readable-bottom` 단계와
      `reload-`·`sending-`·`launch-` 검토 사례(WebKit·Chromium), `tests/workroom-open-session.test.ts`, `tests/remote-control-mobile-close-and-line.test.ts`,
      `tests/workroom-usability.e2e.mjs`의 `remote-fullscreen-reload-reopens-the-open-session`. 리뷰 수정: remote-phone-layout의 `rest-<크기>`
      (쉬는 개요를 320·375·390·393·428 세로와 926×428·844×390 가로에서 — 첫 행·「새 작업」이 하단 탭 위에서 도크에 덮이지 않음)·`new-task-back`·
      `new-task`의 OPS 문구, workroom-usability의 `mac-submission-in-flight-keeps-the-recovery-banner`·
      `remote-fullscreen-reload-restore-yields-to-an-open-new-task-sheet`·`remote-fullscreen-sheet-shows-the-unsettled-launch-that-blocks-its-start`·
      `remote-fullscreen-open-session-record-stays-fresh-while-watched`·`remote-fullscreen-empty-list-keeps-the-refresh` — 모두 수정 전 코드에서 실패한다
      (`session-start`의 「새 세션에서 뒤로 = 목록」 검사는 시트 항목을 넣으면서 같이 지키는 가드다). ⚠️ 실기 iPhone(WebContent 회수 재로드 자체·화면
      키보드)로는 아직 확인하지 않았다 — 재로드는 Playwright `page.reload()`로만 흉내 냈다.
- **자주 쓰는 프롬프트 — 간단 프롬프트 / 규격 명령 (2026-09-25)**: 한 저장본(`prompt-guides.v1.enc` · 공유 `portmgr_prompt_guides`)에
  두 종류가 섞여 있다. 판정은 `src/promptLibrary.ts` 한 곳(`promptKindOf`) — `kind`가 없으면 **간단 프롬프트**(그 전의 모든 항목),
  `kind:'command'`만 **규격 명령**이다. 간단 프롬프트는 5개 키 그대로 저장한다(옛 sidecar·옛 DB와 호환). 공유 DB가 규격 명령을
  받으려면 마이그레이션 `20260925040000_prompt_guide_kind.sql`이 필요하다(정본 `src/sharedPromptGuideSql.ts`).
  **라이브에 적용돼 있다(2026-10-06 실측)** — 이력에 기록돼 있고 `portmgr_prompt_guides_save` 본문이 `kind`를 다룬다.
  ⚠️ 이 마이그레이션은 **컬럼을 더하지 않는다**(함수만 교체, `kind`는 `entries` jsonb 안에 있다) — `portmgr_prompt_guides`에
  `kind` 컬럼이 있는지로 적용 여부를 판정하지 말 것(그렇게 보면 영원히 미적용으로 읽힌다).
  - 고정 위치가 종류로 갈린다: 고정한 간단 프롬프트 → 상단 막대 칩, 고정한 규격 명령 → 「도구 및 설정 → 도구·연결」 복사 버튼
    (`components/PinnedCommandButtons.tsx`). 도구 영역은 저장본을 따로 읽지 않고 막대가 `promptLibraryHub`로 알린 목록을 쓴다.
  - 예전 하드코딩 두 버튼(VOC 처리→…, 깃허브 최신화→…)은 **기본 규격 명령**(`builtin-voc-workflow`·`builtin-git-sync-workflow`)이다.
    사용자가 손대기 전엔 저장되지 않은 가상 항목이고 복사 시 현재 프로젝트 경로로 예전과 같은 문자열을 만든다. 고치거나 순서를
    바꾸거나 고정을 풀면 그때 사본이 저장된다. 삭제 대신 고정 해제만 준다. test id(`voc-workflow-prompt-copy` 등)는 그대로다.
  - 「AI로 규격 명령 만들기」는 고른 워크룸(기본 **OPS 운영 워크룸**, 없으면 DEV)에 요청문(`buildStandardCommandMetaPrompt`, 목적·전제·단계·확인 기준·
    금지 사항·보고 형식)을 **초안으로** 넣고 빈 규격 명령 초안을 준비할 뿐이다. ⚠️ AI 결과를 자동 저장하지 말 것 — 사용자가
    붙여 넣고 저장 버튼을 눌러야 저장된다. 워크룸이 없는 표면(포털)은 「요청문만 복사」.
  - 그 선택 칸은 **소유 프로젝트가 아니라 초안을 쓸 AI를 띄울 곳**이다 — 규격 명령은 어느 프로젝트에도 묶이지 않는다.
    라벨이 「프로젝트」였고 기본값이 DEV라서 "명령이 그 프로젝트 소속"으로 읽혔다(VOC 2026-09-25). 라벨·안내문을 되돌리지 말 것.
  - 프롬프트 버튼에는 `title`을 두지 않는다 — `usePromptPreview`(`components/PromptPreview.tsx`)가 마우스 오버·키보드 초점·
    길게 누르기(터치)로 처음 6줄 높이의 스크롤 미리보기를 그린다. 모달 `<dialog>` 안에서는 그 dialog에 포털한다(top layer).
  - ⚠️ `PromptGuideBar`·`DesktopPromptGuideBar`는 `memo`이고 App은 **모듈 수준/ref 고정 콜백**만 넘긴다. 인라인 람다를 넘기면
    App이 렌더될 때마다 대화상자 트리 전체가 다시 그려진다(실측: 호스트 50회 렌더에 75ms → 0ms, `tests/prompt-library.e2e.mjs`).
- **Toast 알림 시스템**: 서버 실행/중지 시 플로팅 배너 표시
  - 우측 하단 잉크색 알약(`.workspace-toast`) — 앞의 점 색으로 성공/경고/실패 구분(초록/앰버/빨강)
  - 3초 후 자동 제거 또는 수동 닫기 가능
  - Non-blocking UI로 사용자 작업 방해 없음
- **포트 정렬**: 3가지 옵션 + 오름차순/내림차순 토글 (최근 등록순, 이름순, 포트순)
- **고정 그룹 순서 변경(사이드바)**: 순서 계산은 `src/pinnedOrder.ts` 한 곳, 저장은 기기별
  localStorage(`portmanager-pinned-order`)다. ⚠️ **HTML5 드래그(`draggable`+`dragover`/`drop`)로
  구현하지 말 것 — 앱에서 동작하지 않는다.** Tauri 웹뷰의 파일 드롭 핸들러가 드래그를 전부
  가로채서(`tauri-runtime-wry`의 리스너가 항상 true를 반환 → wry가 WebKit 기본 동작을 호출하지
  않음) `dragstart`만 뜨고 `dragover`/`drop`이 도달하지 않는다. 웹에서는 잘 돼서 앱에서만 죽는
  형태다. 핸들러를 끄면 FolderDropZone의 절대경로 파일 드롭이 죽으므로, 순서 변경은
  포인터 이벤트(`pointerdown`/`move`/`up` + `setPointerCapture`)로 하고 네이티브 드래그
  세션을 시작하지 않는다. 드롭 위치는 좌표→행 매핑(`pinnedDropTargetAt`)으로 정하며,
  목록 위/아래로 벗어난 좌표는 첫/마지막 행으로 붙인다(끝으로 옮기는 길을 막지 않기 위해).
- **최적화된 창 크기**: MacBook 14인치 기준 세로 최대화 (1000x1050)
- **터미널 스플릿뷰 수정/삭제 컨트롤**: 헤더 우측 아이콘 버튼(`Pencil`/`Trash2`)으로 배치 (App.tsx:3935–3941) — 워크트리 패널 버튼과의 혼동 방지
- **Claude 버튼 레이블**: 이모지 없이 텍스트만 사용 (`Claude 열기` / `새창`) — 🤖 재추가 금지
- **프로젝트 상세 패널 AI 이름/카테고리**: `aiName`/`category`를 InlineUrlRow로 표시+클릭 수정, "AI 생성" 버튼(Sparkles 아이콘)으로 단일 프로젝트만 재생성 가능 (`handleAiSuggestSingle`, App.tsx) — 폴더 경로 없는 프로젝트는 버튼 비활성화
- **프로젝트 코드 복사**: 상세 패널 메타 정보 첫 줄 "코드" — `projectCode(sel.id)`(`src/projectCode.ts`, 기존 `id`의 UUID 첫 세그먼트 8자 대문자)를 표시하고 "코드 복사" 버튼으로 클립보드 복사. 이름은 바뀌지만 이 코드는 고정이라, 블로그 초안처럼 프로젝트 폴더 밖의 노트·대화에서 "이 내용이 어느 프로젝트에서 나왔는지"를 절대경로 없이 참조할 때 붙여넣는 용도. 새 필드나 데이터 마이그레이션 없이 기존 `id`에서 파생 — 표시 전용

### 좁은 창에서 버튼 글자가 단어 중간에서 꺾이지 않게 한다 (2026-11-07)

「작업 세션」 머리말의 「USE 준비」·「새 대화」가 좁은 창에서 「USE 준/비」·「새 대/화」로 꺾였다 — flex 안에서 버튼이 글보다 먼저 줄었다.
머리말의 글 칸이 줄어들고(`flex:1 1 auto; min-width:0`) 버튼은 줄지 않으며 한 줄로 둔다(`flex:0 0 auto; white-space:nowrap`). 760px 이하에서는
머리말이 줄바꿈되어 버튼이 다음 줄로 간다. 새 머리말·도구 줄을 만들 때도 같은 규칙을 따른다(버튼 라벨은 줄이지 말고 글 칸을 줄인다).
회귀: `tests/workroom-session-directory.e2e.mjs`가 1280·390px에서 머리말 버튼 글자의 줄 수를 잰다(고치기 전 390px에서 2줄로 실패 확인).

### 「워크트리 N」을 열면 첫 연결 워크트리 행이 화면 안으로 들어온다 (데스크 리뷰 3921 ⑤b, 2026-12-07)

상세의 「워크트리 N」으로 패널을 열면 목록(또는 그 오류)이 온 뒤 첫 연결 워크트리 행을 `scrollIntoView({block:'nearest'})`로 끌어온다
(연결 워크트리가 없으면 패널 자체). 전에는 패널이 화면 아래 끝에서 시작해 그 행의 「워크룸 · …」을 누르기 전에 스크롤이 한 번 더 필요했다.
`nearest`라 이미 보이는 패널은 움직이지 않고, 접으면 요청을 취소하며, 목록이 15초 안에 오지 않으면 기다리지 않는다. 대상 고르기는
`src/worktreePanelReveal.ts`(화면에 있는 `data-worktree-panel`만, id를 선택자에 넣지 않는다). 검증: `tests/worktree-panel-reveal.test.ts`,
`tests/projects-tab-ui.e2e.mjs --worktree-reveal-only`(1440×640: 고치기 전 행 위치 y=1348, 고친 뒤 화면 안).
