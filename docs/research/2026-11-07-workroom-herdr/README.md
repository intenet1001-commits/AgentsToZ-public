# 워크룸 전용 창 — Herdr식 왼쪽 레일 (2026-11-07)

요청: 「아젠투지의 워룸이 herdr 앱처럼 좀 세련되게 개선」, 범위 「사이드바·상태 다듬기」, 그리고
「버튼들도 다양한 기능은 제공하되 지저분한 레이아웃을 철저히 개선하고 허더보다 훨씬 고급진 터미널」.
원칙은 [`2026-11-06-herdr-design-study.md`](../2026-11-06-herdr-design-study.md)의 여덟 가지를 그대로 쓴다.
**덧칠 hover, 강조색은 선택에만, 상태는 모양으로, 시끄러운 것은 하나만, 글자 세 단계, 파괴적 동작은 조용히.**

## 1. 무엇이 바뀌었나

넓은 전용 창(팝아웃·대화 세션 창, 패널 폭 880px 이상, 세션을 보는 중)에서만 바뀐다. 그보다 좁은 창, 메인 창의
워크룸 탭, 휴대폰·원격 화면은 그대로다.

- **세션은 왼쪽 레일로.** 프로젝트별로 묶고, 묶음 제목이 프로젝트 이름이다. 행에는 에이전트 이름만 남는다
  (`AgentsToZ_byCS · codex #2` → 제목 `AgentsToZ_byCS`, 행 `codex #2`). 화면 읽기 프로그램에는 전체 이름이 그대로 읽힌다.
- **상태는 모양으로.** 도는 링 = 작업 중, 빈 링 = 대기, 점 = 완료, 따뜻한 점 + 「응답 필요」 알약 = 사람이 필요함.
  낱말을 보이는 것은 「응답 필요」와 종료된 행뿐이다.
- **사람이 필요한 것만 시끄럽다.** 레일 맨 위의 알약 하나가 「응답 필요 N」을 세고, 누르면 다음 그 세션으로 간다.
- **키보드.** macOS에서 ⌘1–9는 n번째 행, ⌘J는 다음 「응답 필요」다.
- **머리글은 한 줄.** 새 작업 버튼 묶음(「작업 하나 더 · 새 창」·AI 고르기·「프로젝트·요청 고르기」·새 작업 계정)은
  레일 아래 「새 작업」 칸으로 옮겼다. 버튼은 하나도 빼지 않았다.
- **본문은 터미널이 주인.** 현재 세션 줄 44px, 슬래시 명령과 키 줄은 한 줄 도구 띠(옆으로 넘기기, 오른쪽 끝 흐림),
  입력창은 테두리 없는 칸 하나, 아래 줄은 한 줄 바닥글. 「세션 종료」는 평소 회색이고 hover 때만 빨갛다.
- 전부 기존 토큰(`--hover`·`--selected`·`--sunken`·`--fs-*`·`--warn-rgb`)만 쓴다. 색 리터럴은 없다(단위 테스트가 지킨다).

## 2. 전후 수치

격리된 Vite 빌드 + 합성 API(`tests/fixtures/workroom-rail-fixture.mjs`)로 찍었다. 실사용 사이드카(3001)·Supabase·CLI에는
닿지 않는다. 세션 5개(응답 필요·작업 중·완료·대기·종료 각 1)를 띄운 팝아웃 창이다. 라이트·다크 수치는 같다.

| 측정 (팝아웃) | 전 | 후 |
|---|---|---|
| 1280×820 터미널 높이 / 창 면적 비율 | 219px / 25% | 395px / 36% |
| 900×760 터미널 높이 / 창 면적 비율 | 202px / 25% | 283px / 26% (레일이 폭을 가져가 면적은 거의 같다) |
| 패널 안에서 넘치는 높이(스크롤해야 보이는 양) | 1280: 177px · 900: 301px | 0 · 0 |
| 글자 크기 가짓수 | 6 (10 · 11 · 11.5 · 12 · 13 · 15) | 5 (10 · 10.5 · 11.5 · 12 · 13) |
| 보이는 버튼 수 | 54 | 55 (「응답 필요」 알약 1개가 늘었다. 나머지 버튼은 그대로) |
| 가로 넘침(`scrollWidth`) | 없음 | 없음 |

수치는 [`metrics-before.json`](metrics-before.json) · [`metrics-after.json`](metrics-after.json)에 있다(라이트·다크 같음).
대화 세션 목록 화면(1440, 레일 없음)의 행 높이·위치는 전후가 같다 — 이번 변경은 그 화면에 닿지 않는다.

스크린샷(1×): `before-popout-{gray,dark}-1280.png` → `after-popout-{gray,dark}-1280.png`, 900px은 `before-popout-gray-900.png` → `after-popout-gray-900.png`.
다시 찍는 법:

```bash
./node_modules/.bin/vite build --outDir <dir>
bun docs/research/2026-11-07-workroom-herdr/capture.mjs <dir> after <outDir>
```

## 3. 결정과 이유

- **880px 문턱(`WORKROOM_RAIL_MIN_WIDTH`).** 레일(208–248px)을 빼도 터미널 폭이 약 600px(13px 글꼴로 80열 안팎) 남는 폭이다
  (900px 창에서 실측 616px). 그보다 좁으면 레일이 터미널을 너무 깎는다. 800px 브라우저 분할 예산(`tests/workroom-browser-layout.mjs`)은 예전 가로 줄로 잰 값이라
  그 폭에서는 레이아웃을 바꾸지 않았다. 폭은 창이 아니라 **패널**을 ResizeObserver로 잰다(대화 세션 창 안에서도 맞게).
- **행을 다시 줄 세우지 않는다.** 「응답 필요」를 위로 올리는 정렬은 마우스 아래에서 행이 움직이게 한다(누르려던 행이
  바뀐다). 그래서 묶음은 처음 나타난 순서로 고정하고, 사람이 필요한 것은 알약 하나와 ⌘J로 찾게 했다.
- **⌘ 단축키는 macOS에서만, `event.code`로.** Ctrl 조합은 터미널 키라 건드리지 않는다. 한글 입력 상태에서 ⌘J의
  `key`는 「ㅓ」라서 물리 키(`KeyJ`·`Digit1`)를 읽는다. 보이는 전용 창에서만 듣는다.
- **넘치는 도구 줄은 왼쪽부터 쌓는다.** 900px에서 현재 세션 줄의 버튼이 폭을 넘자 「워크룸 설정」과 「A−」가 왼쪽 밖으로
  잘렸다. 오른쪽 정렬(`justify-content:flex-end`) 줄이 넘치면 왼쪽으로 넘친 부분은 어떤 스크롤로도 닿지 않는다. 레일에서는
  `flex-start` + `margin-left:auto`로 바꿔, 들어갈 때는 오른쪽에 붙고 넘칠 때는 옆으로 넘겨 끝까지 닿는다(e2e가 900px에서 지킨다).
- **활동 스냅샷은 레일 컴포넌트(`src/WorkroomSessionTabs.tsx`)만 구독한다.** 패널 전체(터미널 포함)가 활동 갱신마다
  다시 그려지지 않는다. 활동은 이 Mac 것만 쓰고, 다른 Mac·휴대폰 행은 실행 중/종료만 보인다. `AiTerminalSummary`에
  키를 더하지 않았다(휴대폰 정규화기 계약).
- **「총괄」 배지**는 호스트가 알려 준 OPS 프로젝트 ID에 달려 있다. 그 ID가 없으면 묶음 제목만 보인다.

## 4. 검증

- `tests/workroom-session-tabs.test.ts` — 묶기 순서, 모르는 프로젝트, 행 이름, ⌘J 순환, 단축키 조건, 레일 CSS 토큰만.
- `tests/workroom-rail.e2e.mjs <dist>` — 1280×820에서 묶음·모양·알약, ⌘2/⌘4/⌘9(무시)/⌘J·알약 클릭, 페이지 스크롤 없음·
  터미널 360px 이상, test id 24개 전부 보임, 「프로젝트·요청 고르기」 왕복, 900px에서 왼쪽으로 잘린 버튼 없음, 800px에서는 예전 줄 유지.
- 테스터 `web-workroom` 검사가 위 e2e를 함께 돌린다(`scripts/check-maintainer-web.ts`).

## 5. 출처 (Herdr)

Herdr의 이름·로고·외형은 가져오지 않았다. 원칙만 옮겼다.

- [Herdr — Run AI coding agents in a Linux terminal (Tecmint)](https://tecmint.com/herdr-run-ai-coding-agents-in-linux-terminal)
- [ttbug/herdr (GitHub)](https://github.com/ttbug/herdr)
- [Herdr (eesel.ai blog)](https://www.eesel.ai/blog/herdr)
- [herdr (docs.rs)](https://docs.rs/herdr)
- [Herdr (dsebastien.net)](https://www.dsebastien.net/herdr/)
- [Herdr (SourcePulse)](https://www.sourcepulse.org/projects/28273906)
