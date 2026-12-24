# MCP 런처 · 채널 연동 · OPS 폴더 · 워크룸 오케스트레이션

## 계정 금고 요청 (구현 중, 2026-11-17)

- `agentstoz_use_account_vault`의 `request-entry`와 `status`는 이 Mac의 워크룸에 네이티브 입력 요청을 표시하는 경로다. MCP와 카드에는 주소·계정 ID 등 비밀이 아닌 정보만 오며 암호를 받지 않는다. 결과 불명은 재전송하지 않는다.
- `request-login`, `credential-fill`, `mail-code`는 같은 로컬 워크룸의 네이티브 승인과 1회용 메모리 grant를 사용한다. 비밀번호·메일 본문·인증 코드는 MCP에 반환하지 않는다. 계약 버전은 1.101.0이며 기존 MCP 세션은 다시 시작해야 새 도구가 보인다.
- 비밀번호와 숫자 코드는 포커스·정확한 origin을 다시 확인한 네이티브 CEF에서 입력한다. 메일은 Naver·Daum·iCloud·Gmail IMAP을 지원한다. Gmail은 Google 일반 비밀번호가 아닌 2단계 인증의 앱 비밀번호가 필요하다. 링크만 있으면 모호하지 않은 정확한 승인 origin의 HTTPS 링크를 보호된 브라우저에서 한 번 열고, 다른 origin으로의 서버 리디렉션은 차단한다. 결과 `link-opened`는 열기 요청을 보냈다는 뜻이며 로그인 성공을 보장하지 않는다. Gmail/Microsoft OAuth와 실제 제공자 로그인은 별도 검증이 필요하다.

## 아젠투지봇 1a — 봇 목록·봇 전용 MCP·「알아서」 (2026-11-07)

계획은 `docs/plans/agentstoz-bot-2026-11-07/PLAN.md`. 1a에서 들어간 것: 봇 목록(`src/agentstozBots.ts`, 앱 데이터 `bots/bots.v1.json`),
계약·검사(`src/agentstozBotContract.ts` — MCP와 호스트가 함께 쓴다), 호스트(`src/agentstozBotHost.ts`), 화면(`src/AgentsToZBotsPanel.tsx`,
아젠투지 설정의 접힌 「아젠투지봇」 구역, 지연 로딩). 이 단계에서 열리는 묶음은 `read`(Claude만)와 `general`(네 AI)뿐이다.
- **`read` 봇의 경계는 셸이 없는 것 그 자체다.** Claude를 `--restricted --tools ""` + `--strict-mcp-config` + `dontAsk`로 띄우고, MCP는
  봇 전용 설정 파일(`bots/agent-mcp-<botId>.json`, 0600) 하나다. 그 MCP는 환경 변수(`AGENTSTOZ_BOT_*`)로 **봇 모드**가 되어 봇 도구만
  나열하고, 프로필 토큰 대신 `X-AgentsToZ-Bot`(실행마다 새 무작위 토큰)과 호출 세션을 보낸다.
- ⚠️ **봇 설정이 일부만 있거나 깨졌으면 MCP는 아무 도구도 나열하지 않는다** — 일반 MCP로 떨어지면 프로필 토큰으로 OPS 전체가 열린다.
- ⚠️ **옛 MCP 바이너리는 봇 설정을 모른 채 일반 MCP로 돈다.** 그래서 `read` 봇을 열기 전에 `probeBotMcp`가 그 명령을 봇 환경(가짜 토큰)으로
  한 번 띄워 `tools/list`가 봇 도구와 정확히 같은지 본다. 다르면 열지 않는다(「아젠투지를 업데이트한 뒤 다시 여세요」). Claude의
  `--allowedTools`가 세 번째 겹이지만 프로젝트 범위는 지키지 못한다.
- 호스트 검사(`authorizeBotCall`)는 **호출마다** 한다: 프로필 토큰과 같이 오면 거절, 원격 origin 거절, 토큰을 연 세션(프로세스 계보)이 아니면
  거절, 봇이 꺼졌거나 revision이 바뀌었으면 거절, 묶음·범위 밖이면 거절. 토큰은 메모리에만 있어 앱이 다시 시작하면 열린 봇 세션은 거절되고
  화면에서 다시 연다(결과 모르는 재전송 없음).
- 봇을 고치면 살아 있는 세션은 **닫지 않는다**. 다시 열면 새 세션을 열고 옛 토큰을 버린다(경고 한 줄).
- 봇은 **범용이 기본**이다(만들기 기본값: 범용 범위·범용 묶음·Claude·「알아서」 — 사람의 결정). 범용 봇은 첫 안내대로 다른 Mac의 프로젝트를
  커뮤니티 OPS 요청으로 **그 Mac의 OPS에** 맡긴다(그 Mac의 권한·설정). `read` 봇은 이 Mac만 읽는다(다른 Mac 읽기는 3단계).
- `general`은 보통 OPS 워크룸이라 **범위가 보안 경계가 아니다**(셸이 있다) — 화면이 그렇게 말한다. 승인 방식: 「알아서」는 호스트 전용
  `launchApproval:'auto'`(Claude `--permission-mode auto`, Codex `--sandbox workspace-write --ask-for-approval never`, 다시 시작이 이어받는다),
  Hermes·agy는 안전장치가 없어 우회와 같다. 「전부 허용」은 기존 우회, 「매번 묻기」는 보통 워크룸. Claude `auto`가 실제로 무엇을 막는지는 실기 전이다.
- 공개 MCP 도구는 늘리지 않았고 MCP 버전도 올리지 않았다(봇 모드는 환경이 있을 때만 바뀐다).
- 아직 아닌 것: Hermes·agy의 셸 없는 실행 실기(1b — Codex는 2026-11-08에 재서 **통과 못함**: 셸을 꺼도 코드 실행·하위 에이전트·컴퓨터 조작 도구가 남는다,
  상세는 PLAN §8), `app`/`project` 묶음과 USE 이전(2단계), 음성 `@봇이름`(3단계), 휴대폰(4단계).
  Grok Bot 행은 아직 「AI 연결 (MCP)」에 있다.
- 검증: `tests/agentstoz-bots*.test.ts`·`tests/agentstoz-bot-*.test.ts`(테스터 `service-use-contracts`), `tests/control-profile-layout-ui.mjs`의
  봇 구역(`user-memory-screen`), `tests/workroom-effort-launch.test.ts`의 「알아서」.

## 아젠투지봇 대화 — 기기 방과 같은 창

설정의 「대화 창 열기」와 호출·워크룸의 봇 영수증은 `agentstoz-rooms` 창에서 정확한 봇을 연다. 대화창의 「이 기기의 봇」에 로컬 목록과 만들기 양식이 있다. 기존 `agentstoz-bots` 주소는 같은 목록·대화 구성 요소로 열린다. 터미널 보기·설정·자동화 열기에는 기존 봇 이름 검증과 본창 이동 경로를 사용한다.
- **대화 기록은 `src/agentstozBotConversations.ts`**: 워크룸 스레드와 같은 암호화 저장소 클래스의 **다른 파일**
  (`agentstoz-bot-conversations.v1.sqlite`, 같은 키). ⚠️ 워크룸 스레드 파일에 넣지 말 것 — 옛 호스트가 봇 대화를 보통 워크룸으로 「이어 열기」하면
  `read` 봇의 제한 실행(`--tools ""`)이 풀린다. 그래서 봇 대화에는 일반 이어 열기가 없다: 세션이 끝나면 다음 메시지가 **봇 호스트로 새 세션**을 열고,
  첫 요청에 이 대화의 최근 기록(4KB, 「기록이며 다시 실행할 요청이 아닙니다」)을 붙인다.
- 보내기 = **기록 먼저**(`recorded`) → 살아 있는 봇 세션이면 `submitHostInstruction`, 없으면 `open(..., {firstRequest})`(첫 요청이 실행 인자에 실린다)
  → `written`/`unknown`. 같은 requestId는 같은 대화를 다시 돌려줄 뿐 다시 쓰지 않는다. 창은 실패한 전송의 requestId를 지녀 「다시 누르기」가 같은 요청이다.
  요청 기록을 원자적으로 추가한 호출만 전달한다. 앱과 별도 호스트가 같은 기록을 보고 동시에 재시도해도 실행은 한 번이다.
  실제 전달 거절 기록이 있는 글은 「보내지 않음」, 이전 호스트에서 전송 증거 없이 남긴 글은 「확인 필요」로 표시한다.
  다른 호스트가 실행 중인 대화를 읽을 때에는 화면에만 진행 상태 확인 안내를 표시한다. 저장된 상태·리비전·대화 내용은 조회로 바꾸지 않는다.
  원래 호스트가 답을 기록하면 다시 읽는 창에도 표시한다.
- 창은 봇·대화별로 작성 중인 글과 미확정 요청 번호를 구분한다. 다른 대화에서 돌아와도 글을 이어 쓸 수 있다.
  전송 전에 봇·대화·요청 ID만 같은 기기의 웹뷰에 보관한다. 창을 닫았다 열어도 「전송 결과 확인」은 원래 봇의 정확한 대화를 읽고
  같은 요청 ID를 가진 사람의 말풍선을 찾아 연다. 최근 말풍선에 원래 요청이 없으면 미확정으로 둔다. 같은 대화에서 미확정 요청을 새 번호로
  덮어쓰지 않는다. 봇 본문은 웹뷰 영수증과 별개인 기존 암호화 기록에 둔다.
  보내기, 대화 목록, 말풍선 조회가 늦게 끝났을 때 표시 대상은 원래 봇·대화다. 이미 본 더 최신 말풍선과 선택을 덮어쓰지 않는다.
- 답은 **턴 끝 기록 증거**(`threadCompleted` 훅, Claude·Codex)만 말풍선으로 적는다. Hermes·agy는 그 증거가 없어 창이 「답은 터미널에」를 말한다.
  CLI 승인 화면은 질문 카드(`threadQuestion`)로 보이고 답은 터미널에서 한다(자동 승인 없음). 네 훅은 워크룸 스레드에 연결되지 않은 세션일 때만
  봇 대화로 간다(`api-server.ts`의 `threadInput`·`threadQuestion`·`threadCompleted`·`threadEnded`).
- 한 봇의 세션은 하나다. 다른 대화에서 보내면 같은 세션에 「다른 대화로 바뀜」 머리말과 그 대화의 요약을 붙인다.
  Claude·Codex가 앞 턴을 처리하고 있으면 에포트 설정과 별개로 다음 봇 요청을 대기시킨다. 대기 중 발견한 앞 턴의 승인 질문과 답변은 원래 대화에 적는다.
  터미널에 다음 요청을 쓰기 시작할 때 연결을 옮긴다. 봇 창에 이미 기록한 요청을 터미널 입력용 훅에서 다시 기록하지 않는다.
- 창의 유일한 본창 넘김은 `bot-terminal`(봇 ID만). 본창은 호스트의 봇 목록에서 세션을 찾아 연다 — 창이 세션 ID를 건네지 않는다.
- **봇 기억**(`src/agentstozBotMemory.ts`, §11.4): 봇마다 메모 하나(8,000바이트, `bots/memory/<botId>.v1.json`, 0600·잠금·rename). 창의 「기억」이
  열어 수정할 수 있다(리비전 CAS — 그사이 바뀌면 거절하고 다시 불러오기). 사람이 대화에서 「기억해: …」로 한 가지 사실을 요청하면 봇 호스트가 해당 기억에 자동으로 추가한다.
- 모바일은 **아젠투지 대화 → 「<Mac 이름>의 봇」**(이름이 없으면 「Mac의 봇」 — 휴대폰에서 「이 기기」는 휴대폰이라 2026-12-16에 바꿨다, `src/remoteBotChatText.ts`)에서 이 Mac 대화의 같은 기록을 읽고 이어 보낸다. Mac의 화면 등록 또는 QR 연결 관리에서 휴대폰에 봇 대화와 해당 프로젝트를 허용한다. 범용 봇은 OPS 프로젝트를 허용해야 한다.
  Claude와 Codex의 답은 채팅에 나타난다. 다른 봇의 답이나 CLI에서 직접 처리해야 할 질문은 허용된 워크룸의 터미널로 연다.
  호스트는 저장과 실행 직전에 권한을 확인한다. 휴대폰은 전송 번호를 기록해 연결을 잃어도 원래 요청의 결과를 찾는다. 기억·루틴 설정은 Mac 대화 창에서 열 수 있다.
  봇 답변·루틴의 지시문은 기억을 저장하지 않는다.
  새 봇 세션의 첫 요청에 지침 다음, 사람 요청 앞에 「참고 자료이며 도구를 늘리지 않습니다」로 실린다. 열린 세션에는 다음에 새로 열 때부터.
  ⚠️ **`bots.v1.json`의 행에 키를 더하지 말 것** — 옛 빌드가 모르는 키를 보면 봇 목록 전체를 손상으로 보고 모든 쓰기를 거절한다. 그래서 기억은 따로 둔 파일이다.
  읽지 못한 기억은 세션을 막지 않고 대화에 경고 한 줄로 남는다(`open`의 `warnings`).
- **봇 루틴**(`src/agentstozBotRoutines.ts`, §11.5): 사람이 정한 때마다 봇에게 보내는 요청(`bots/routines.v1.json`, 0600·잠금·rename, 봇당 살아 있는
  루틴 16개·기록 64개). 창의 「루틴」에서 **동의를 받고** 만든다. 실행은 대화 창과 **같은 `send`**(기록 먼저, 쓰기 나중)라 답은 루틴의 대화에 쌓이고,
  봇 세션이 없으면 그 send가 새로 연다. 시도마다 요청 번호가 따로다(`botRoutineRunId(루틴, 시도)`) — 「보내지 않음」 뒤의 재시도는 새 메시지이고,
  같은 번호를 두 번 쓰지 않는다. 결과: 씀 → 다음 때 · 기록만 되고 못 씀 → 그때는 건너뜀(한 번짜리는 확인 필요) · **모름 → 「확인 필요」, 자동 재전송 없음**.
  봇이 일하는 중·답을 기다리는 중·앞 메시지 전송 중이면 1분 뒤 다시 본다. 봇 설정(리비전)이 바뀌거나 봇이 꺼지면 멈추고, 다시 켜기는 사람의 동의로
  지금 설정에 다시 묶는다. 시도는 잡은 호스트만 결과를 읽는다(10분이 지나도 미정이면 모름) — dev 서버와 앱이 같은 app data를 봐도 두 번 보내지 않는다.
  앱이 꺼져 있던 동안 지난 때는 메우지 않고 건너뛴다. 「지금 실행」은 예약 시각을 옮기지 않는다. 루틴 파일이 생긴 뒤에만 15초 유지보수 틱이 돈다.
  ⚠️ **틱은 예약 시각이 된 루틴만 본다** — 그래서 「다시 확인」 약속(`retryAt`)은 예약 시각이 지난 때에만 한다. 「지금 실행」은 숨은 대기를
  남기지 않는다: 봇이 바쁘면 **아무것도 바꾸지 않고** 409로 까닭을 알리고(「지금은 보내지 않았습니다…다시 누르세요」), 앞 메시지 전송 중이면
  그 시도를 「보내지 않음」으로 적고 다시 누르라고 말하며, 루틴 대화가 닫혔으면 새 대화로 **한 번만** 바로 다시 보낸다. 실기(2026-11-08, 2484)에서
  바쁜 봇에 누른 「지금 실행」이 「1분 안에 이어 보냅니다」라고 한 채 예약 시각까지 돌지 않았다. 패널은 변경 거절 문구를 목록 다시 읽기가 지우지 않게
  따로 둔다(`bot-chat-routine-change-problem`).
- ⚠️ **실기에서 찾은 결함(2026-11-08, 3호)**: 새 Claude CLI가 한 답을 생각 줄·글 줄로 나눠 써서 답이 창에 오지 않았다 — `docs/claude/workroom.md`
  「Claude는 한 답을 블록마다 한 줄로 쓴다」. 고친 2477에서 앱 재시작 → 새 세션 + 대화 요약 이어받기 → 말풍선 답까지 실기로 확인했다.
- 검증: `tests/agentstoz-bot-conversations.test.ts`·`tests/agentstoz-bots-window.test.ts`(`service-use-contracts`), Rust `bots_window` 골든
  (`tests/fixtures/agentstoz-bots-window-golden.json`), `tests/bot-chat-window-ui.mjs`(`user-memory-screen`, Chromium·WebKit·390px).

## 한 번 부르는 명령 다리와 Grok Bot — URL을 물어도 줄 주소는 없다 (2026-11-07)

Grok Bot의 봇은 Cursor 클라우드에서 돌고, MCP 목록은 공개 URL(Cursor 서버가 붙음, OAuth)이나 **봇 클라우드 컴퓨터의** 명령만 받는다.
이 Mac의 stdio MCP는 거기에 못 올린다. 봇이 이 Mac에서 할 수 있는 것은 「이 컴퓨터에서 실행」뿐이라, 고정 런처에 한 번 부르고 끝나는
명령을 더했다: `call [--client <이름>] <도구> [JSON|-]`·`tools`·`instructions`·`skill`(`src/agentstozUseCallCommand.ts`, 처리기는 MCP와 같다 —
새 권한 없음). 아젠투지 설정 → 「AI 연결 (MCP)」의 Grok Bot 한 줄이 연결 글을 복사하고 앱을 연다(`src/grokBotConnection.ts`).
- **Grok Bot 설정 파일(`~/.grokbot/settings.json`)을 쓰지 않는다**(공개 계약 없음). 승인 단계도 바꾸지 않는다 — 「매번 묻기」를 권한다.
- 「확인됨」은 `call --client grok-bot`의 영수증(`agentstoz-call-receipts.json`, 표시용)에서만 나온다. 복사·열기는 연결의 증거가 아니다.
- 「이 기기」와 「아젠투지 CEO」의 「이 기기에서 지원하는 작업」은 고정 런처의 읽기 전용 목록 한 번으로 등록 프로젝트와 세션 조회, 기존 워크룸 지시, 기존 외부 앱 지시, Teams 공유 프로젝트 조회 및 다른 기기 OPS 왕복에 필요한 도구가 모두 있는지 표시한다. 연결 영수증, 대상의 연결과 제어 승인, 실제 전송 완료는 각각 별도 증거를 사용한다.
- **Mac마다 스킬 이름이 다르다**(`AgentsToZ · <기기 이름>`) — Grok Bot 개인 스킬은 모든 봇이 공유하는 한 서고다. 기기 위치를 묻거나 이 Mac에서 프로젝트를 찾지 못하면 `team_remote_devices`와 `team_remote_projects`로 사용자가 Teams에 공유한 등록 프로젝트를 찾는다. 이 조회는 AI를 시작하지 않으며 세션 실행 상태를 증명하지 않는다. 여러 기기가 일치하면 어떤 기기의 세션을 제어할지 확인한다.
- 특정 이름의 기기별 등록 여부는 `agentstoz_use_find_project_devices` 한 번으로 조회한다. 같은 이름은 모두 반환하며 조회되지 않은 기기는 `allChecked=false`와 함께 표시한다. 프로젝트를 찾은 기기에서 OPS와 원래 대화는 별도로 확인한다.
- 프로젝트 이름 없이 목록을 요청하면 `list_projects`로 이 기기의 등록 이름을 읽는다. 여러 기기를 요청하면 연결된 기기의 Teams 공유 목록을 기기별로 표시하고, 조회가 막힌 기기와 이유를 함께 표시한다. `managed_sessions.truncated`는 확인된 일부 세션으로 표시한다.
- 원격 동작은 `list_ops_devices`→`submit_ops_request`→`wait_ops_request`로 확인된 기기에만 요청한다. Teams와 OPS의 endpoint를 섞거나 발신 기기의 프로젝트·세션 번호를 대상 기기에 넘기지 않는다. 대상 OPS가 프로젝트 이름과 원래 세션을 현지에서 확인하고 그 답변을 돌려준다.
- ⚠️ 옛 서버는 `skill`을 모르는 인자로 보고 stdio 서버를 띄운 뒤 빈 stdin에서 **종료 0·빈 출력**으로 끝난다(실측) — 판정은 종료 코드가 아니라 출력의 지침 표식으로 한다.
- ⚠️ **연결 글은 UTF-8로 복사한다** — Dock에서 연 앱에는 LANG/LC_*가 없어 `pbcopy`가 Mac Roman으로 읽고 한글이 전부 깨져 Grok Bot에
  들어갔다(2026-11-07 실측). `CLIPBOARD_COPY_ARGV`가 `LC_ALL=en_US.UTF-8`로 부른다. 검사는 실제 클립보드가 아니라 `locale`로 한다.
- **「Orca에 열려 있니?」에 답한다** — 처음에 Grok은 워크룸 세션만 볼 수 있어 「확인 못 함」이라 답했다. 1.89.0부터 `project_status`의
  `openSessions`가 「열린 AI 세션」과 같은 행(`readContextUsageSnapshot`)을 패널과 같은 규칙으로 걸러 그 프로젝트·링크된 워크트리
  (`git worktree list`) 것만 준다(`src/projectOpenSessions.ts`). 소속은 패널처럼 처음 연 폴더로, 워크트리 이름은 지금 cwd로 정한다.
  제목·경로·내용은 싣지 않는다(부르는 AI가 클라우드일 수 있다). `live`는 호스트가 창을 지금 봤다는 뜻, `recent`는 최근 활동만 있고 창은
  확인할 수 없다는 뜻(데스크톱 앱·일반 터미널)이다.
- 인증된 로컬 명령에서도 `managed_sessions`로 등록 프로젝트의 번호와 경로를 조회한다. 워크룸 밖에서 확인한 Claude·Codex 등과 같은 Orca 런타임에서 확인한 구조화 대화가 포함된다. 워크룸으로 확인된 번호는 같은 프로젝트의 기존 워크룸 도구에서 사용한다. MCP 연결 전용 받은 메시지함은 지속 연결에서 사용한다.
- 등록 프로젝트의 `canFollowUp: true` 세션은 `agentstoz_use_managed_session_followup`으로 이어서 지시할 수 있다. 현재 Mac의 Codex, Claude Code 데스크톱, Hermes, Paseo 작성창과 영수증을 지원하는 Orca 구조화 채팅에서 앱 전용 Control 연결과 정확한 세션 결속을 확인한다. 자신의 앱, 사람의 초안, 승인 창, 등록이 바뀐 폴더에는 입력하지 않는다. 모델·에포트 설정은 그대로 사용한다.
- Orca는 원래 작업공간을 다시 확인하고 기본 대기열에 넣는다. 채팅에 붙는 요청 표식과 동일 Orca 영수증으로 해당 요청의 단독 턴에 기록된 답을 찾는다. 다른 메시지와 합쳐진 턴, 변경된 대화, 일부 답변은 완료로 표시하지 않는다. Orca 터미널의 관측 기록에는 이 경로가 없다.
- `send`의 `requestId`와 `sessionNumber`를 같은 기기와 프로젝트의 `result`에 그대로 넘긴다. `accepted`는 원래 대화가 입력을 기록한 상태이고 `completed`에 원래 대화의 답변이 실린다. 완료 답변은 이 기기에 암호화해 최대 15분 보존하고 같은 프로필과 프로젝트로 재시작 뒤 조회할 수 있다. 전송 영수증과 재전송 차단은 답변 보존 기간 뒤에도 유지된다. 미완료 관찰을 잃었거나 Control 대상 확인에 실패하면 원래 화면에서 결과를 확인한다.
- 공개 URL(HTTP 전송·터널·OAuth·좁힌 도구)은 만들지 않았다 — 인터넷에서 이 Mac을 조작하는 새 경계다. 필요한 것은 `docs/plans/grok-partner-2026-11-06/PLAN.md` 3.3.
- **2026-11-08 — 화면 흐름 고침(빌드·설치 전, 상세는 PLAN 8.3).** 설치본 2525 런처는 `call`·`tools`(125줄)·`skill`(2,849바이트)을 안다(읽기 전용 실측).
  Grok Bot이 다리를 실제로 돌린 증거는 여전히 표시용 영수증(11-07 `computer_session`)뿐이다 — **실기 확인 아님**.
  - 「다시 연결」은 누른 시각을 기억하고, 그 시각 **이후의** 성공 호출이 보일 때까지 버튼을 「연결 확인」으로 둔다(예전엔 연결 전 상태를 받아 다시 복사만 했다).
    펼쳐져 있는 동안 5초마다 최대 3분 스스로 다시 읽는다 — 읽기마다 호스트가 런처 `skill`을 한 번 돌리므로 상한을 늘리지 말 것.
  - ⚠️ **실패는 성공 영수증을 덮어쓰지 않는다** — `agentstoz-call-receipts.json`의 최상위 `failures`에 마지막 성공보다 새 실패를 따로 두고
    (`clients`의 키 3개 형식은 그대로라 옛 앱도 읽는다), 줄 아래 별도 줄로 보인다. 실패만 있으면 「불렀지만 아직 성공하지 못했습니다」 —
    「호출이 없습니다」라고 하지 않는다.
  - 연결 글은 `profile.state`를 묻는다(`get_control_profile`에 최상위 `state`는 없다). AI 연결 목록 읽기가 실패·빈 목록이어도 Grok Bot 줄을 그린다.
  - `skill --client <이름>`을 받는다. ⚠️ 앱의 업데이트 판정은 **인자 없는 `skill`** 그대로 — 2525 런처는 `skill --client`에 종료 2를 낸다.
    ⚠️ 그 출력에는 Mac 이름이 없다(런처는 기기 이름을 모른다) — Mac 이름이 든 연결 글의 스킬은 그것을 「같은 지침」이라 하지 않고 덮어쓰지 말라고 적는다(리뷰 고침).
  - 연결 뒤의 새 호출이 실패면 「연결 확인」은 그대로지만 「아직 새 호출이 없습니다」는 띄우지 않는다(`grokBotCallSeenSince`, 리뷰 고침).
  - **2026-11-09** — 확인(사람의 「연결 확인」, 또는 3분 자동 다시 읽기가 새 성공 없이 끝남)에 새 성공이 없으면 줄에 보조 버튼 「연결 글 다시 복사」가
    나온다(`grokBotCheckingExtras`). 같은 connect 요청이고 「확인됨」은 그대로, 그 누른 시각부터 다시 기다린다. 예전엔 칸을 접어야(목록 읽기가 실패면
    설정을 닫아야) 다시 복사할 수 있었다. 접어서 멈춘 자동 다시 읽기는 「끝남」이 아니다. 화면 검사: `tests/control-profile-layout-ui.mjs`의 Grok 두 장면.
    마지막 읽기가 실패한 채 끝난 자동 다시 읽기도 「끝남」이 아니다 — 실패한 「연결 확인」처럼 「아직 새 호출이 없습니다」를 말하지 않는다(`grokBotRecheckStalled`, 리뷰 고침).
    ⚠️ AI 연결 목록이 비거나 실패하면 Grok 줄이 그려져 `grok-bot`을 읽는다 — 그런 픽스처(`tests/user-memory-ui.mjs`의 `connections: []`)는 `grok-bot`도 흉내 내야 한다.
  - MCP 도구 스키마·지침은 바뀌지 않았다 — MCP 계약 버전을 올리지 않았다.
  - 검증: `tests/grok-bot-connection.test.ts`, `tests/agentstoz-use-call-command.test.ts`, `tests/grok-bot-connection-bridge.test.ts`(이 체크아웃의 실제 API를
    임시 HOME·`APP_DATA_DIR`로 띄우고 연결 글의 확인 명령을 `sh`로 돌린다 — Grok Bot·클립보드·실제 영수증 파일은 건드리지 않는다).

## `read_project_git` — OPS 워커의 유일한 git (1.83.0, 2026-11-05)

OPS 워커는 셸 명령마다 승인을 묻는다. 그래서 다른 기기의 질문에 git으로 답하려면 이 읽기 전용 도구가 필요하다.
사전 승인 도구는 16개가 됐다. 도구는 `MCP_CONCURRENT_READ_TOOLS`에도 들어 있다.
- 고정 argv를 쓰고, fetch·쓰기·훅·fsmonitor·외부 diff·textconv를 막는다. 내용 필터가 있으면 status를 건너뛴다.
- diff 본문, remote URL, 작성자, 절대 경로는 내보내지 않는다.
- 경로는 등록 목록의 `canonicalPath`만 쓴다.

상세는 `docs/cross-device-ops.md`에 있다.
- ⚠️ 새 보기를 더할 때 `-p`·`--stat`·`--output`·`fetch` 계열을 넣지 말 것. `tests/project-git-read.test.ts`의 argv 검사가 막는다.
- 같은 1.83.0의 `ask_community_ops`·`wait_community_ops`는 워커 사전 승인에 넣지 **않는다**. 다른 기기가 맡긴 작업 안의 ask는 한 홉 가드가 거절한다. 설치 블록은 `AGENTSTOZ_INVOCATION_VERSION` 11이다.

## 워크트리 수명 — 만들기 전에 세고, 끝내고, 지운다 (1.123.0, 2026-11-30)

이 저장소에 연결 워크트리 139개가 쌓였다(대부분 며칠~몇 주 방치, 빌드 산출물만 약 70 GB, 상당수는 병합되지 않은 채
끝남). 에이전트마다 워크트리를 자유롭게 만들었고, 끝내라고 요구하는 곳이 없었다. 정본은 `src/worktreeHygiene.ts`의 상수다.

- **권장 5개, 10개부터 새로 만들지 않음, 3일 무변화 검토, 7일 무변화 결정.** 근거: 병렬 에이전트 작업의 실제 한계는 사람의
  검토·병합 용량(실무 보고에서 동시 3~5개)이고, 트렁크 기반 개발(DORA)은 브랜치를 수 시간~하루 이틀 안에 합친다.
  git 자체에는 상한이 없다. 숫자를 바꾸면 지침·두 스킬·도구 설명이 같은 상수를 따라간다.
- **기계 점검**: `agentstoz_use_read_project_git` `view: "worktrees"`(다른 인수 없음). 워크트리별 폴더 이름(절대 경로는 이 Mac
  밖으로 나가지 않음)·브랜치·기본 브랜치에 없는 커밋 수·dirty·무변화 일수·권고(`remove-merged`·`prune-missing`·`locked`·
  `decide-stale`·`review-idle`·`active`·`unknown`)와 `state`·`mayCreateNew`를 준다. 아무것도 지우거나 prune하지 않는다.
  `merged`는 `origin/HEAD`가 있을 때만 주장한다. 폴더가 없는 등록은 상한에 세지 않는다(prune 대상일 뿐).
  마지막 활동 = HEAD 커밋 시각·인덱스 변경 시각·**스테이징하지 않은 변경 파일의 수정 시각** 중 최신 — 커밋·스테이징 없이
  고치는 중인 워크트리를 오래됨으로 판정하지 않으려는 것이다. 30초·120개 안에서 읽고, 다 못 보면 `inspectedAll:false`.
- **지침**: `WORKTREE_LIFECYCLE_POLICY`(`src/worktreeLifecyclePolicy.ts`)를 공통 블록의 통합(integration) 조각에 실었다 —
  동의한 사람의 전역 설정과 프로젝트 지침 파일에만 들어간다(v48). 병합·push·배포는 여전히 프로젝트 규칙과 사람의 승인을 따른다.
- **스킬**: `agentstoz-team`은 팀을 만들기 전에 같은 보기를 읽고 열린 워크트리 + 새 팀원이 상한에 닿으면 만들지 않는다.
  `agentstoz-unfinished-work` v9는 1.5단계를 이 보기로 시작하고, 개선 지시에 워크트리 마무리·정리 초안을 넣는다.
  ⚠️ 1.5단계(워크트리 점검)는 원래 main에 병합되지 않은 브랜치(`7d7ba301a`, 폐기된 JEV 계열)에만 있었는데, 그 빌드가 이 Mac에
  v8을 깔아 둔 탓에 main에도 있는 기능처럼 보였다. v9가 main에서 그 단계를 다시 담는다.

- **데스크톱 「워크트리 정리 검토」(2026-12-06)**가 같은 관찰을 쓴다 — `collectWorktreeObservations`로 수집만 떼어 냈고 이 MCP
  보기의 출력(이름만)은 그대로다. 화면·삭제 규칙은 `docs/claude/project-lifecycle.md`의 「워크트리 정리 검토」.

## 자동화 한 목록 · 15초 정비 틱 격리 (2026-12-06)

소유자 VOC「자동화 기능도 작동 안 하는 거 같고」의 **실제 원인 두 가지**를 고치고, 데스크톱에 한 목록을 만들었다.

- **원인 1 — 정비 틱이 한 줄로 묶여 있었다.** `tickWorkroomMemory`(15초)가 예약 → 스레드 체크포인트 → Codex 자동 기억 →
  봇 루틴을 `.then` 사슬로 불러, 예약 저장소가 한 번 던지면 **뒤의 셋이 매 틱 건너뛰어졌고 화면에는 아무것도 없었다.**
  이제 `runAutomationTickSteps`(`src/desktopAutomations.ts`)가 단계마다 따로 잡는다. 실패는 `AutomationTickHealth`에 남고
  (메시지가 바뀌거나 처음일 때만 로그 한 줄), 목록 위에 「… 자동 실행이 {시각}부터 멈춰 있습니다」로 보인다. 경로·스택이 섞인
  메시지는 일반 문구로 바꾼다(`automationTickMessage`). ⚠️ 새 정비 단계를 넣을 때 다시 사슬로 잇지 말 것 — 단계 배열에 넣는다.
- **원인 2 — 세션이 끝난 예약이 데스크톱에서 보이지 않았다.** 「예약 관리」 카드는 **현재 세션 id**로만 목록을 읽는데, 앱 업데이트
  마다 세션이 바뀌므로 그 전 세션에 묶인 예약은 어디에도 안 보였다. 목록은 `currentSessionId ?? binding.sessionId`를 들고 오고,
  삭제는 그 저장된 세션 id로 보낸다(저장소의 `remove`가 둘 중 하나와 같아야 받는다).
- **남은 것(이번에 고치지 않음)**: `autoRestore`가 아닌 예약은 세션이 끝나면 다음 실행 때 「확인 필요」로 멈춘다(원래 계약). 목록이
  그 이유 「연결된 세션이 끝나 다음 실행 때 멈춥니다 — 세션을 다시 열어 두세요」를 미리 보여 줄 뿐이다.
- **목록**: `POST /api/agent-runtime/automations`(`{operation:'list'}` 또는 `{operation:'runs',kind,id,limit≤50}`, 정확한 모양만) —
  관리 경로라 Rust 프록시만 붙이는 capability 헤더가 있어야 하고(`isAgentRuntimeManagementRequest`), Tauri 허용 목록에 요청 1 KB·
  응답 256 KB로 올렸다. **음성 도크·브라우저 창에서는 막힌다**(`voice_popout::allows_runtime`, Rust 테스트
  `desktop_automation_list_stays_off_the_voice_window`). 워크룸 예약·아젠투지봇 루틴·전체방 정기 업무보고를 한 모양으로 싣고
  **프롬프트 본문은 싣지 않는다.** 휴대폰 `AutomationRow`(11키)와 원격 DTO는 그대로다.
- **변경은 각자 원래 경로로**: 예약은 `requestWorkroomSchedule`(pause·resume(동의)·stop·remove(확인)·run-now·run-status·review),
  봇은 봇 창의 `routine-change`(409 `AGENTSTOZ_BOT_ROUTINE_CHANGED`면 새로 읽고 「다른 곳에서 바뀌어 목록을 새로 읽었습니다」).
  봇 루틴에는 삭제가 없다(끝내기만). 전체방 행은 선임 자리를 따르므로 버튼이 없다.
- **「지금 실행」 영수증**: 보내기 **전에** requestId를 `saveManualScheduleRun`(세션 카드와 같은 키)에 저장하고, 답에 실행이 없으면
  영수증을 남긴다. 그 뒤로는 `run-status`만 묻고 새 run-now를 보내지 않는다 — 「같은 실행 다시 요청」만 원래 requestId로 보낸다
  (호스트가 requestId에서 실행 id를 만들어 멱등). 다시 요청하면 「실행되지 않았습니다」 표시를 먼저 지우고(답을 잃어도 「확인 중」),
  「확인 닫기」는 **같은 실행을 다시 요청할 수 없을 때만** 보인다(세션 카드와 같다) — 닫으면 「지금 실행」이 새 requestId를 보낼 수 있어서다.
- **「편집」**은 그 세션의 「예약 관리」 카드를 연다(`onEditWorkroom({sessionId,targetId,scheduleId})`) — 세션이 살아 있을 때만.
  카드와 봇 루틴 패널에는 「모든 자동화」(`onShowAll`) 버튼이 있다.
- **App 연결(2026-12-06 통합)**: `AutomationsPanel`은 App의 `lazy()` 청크다(App·main·AiTerminalPanel 어디서도 값으로 import하지 않는다 —
  `tests/app-integration-wiring.test.tsx`). 여는 길은 넷: 「도구 및 설정 → 협업」의 「자동화」(`automations-open`, 배포 웹에는 없음), 「찾기」의
  「자동화」 동작, 세션 예약 카드의 「모든 자동화」(메인 창만, `agentstoz:automations-open` 이벤트), 아젠투지봇 창의 루틴 패널.
  봇 창은 App이 없는 별도 창이라 `requestAgentstozBotsAction({kind:'automations',bot:'none'})` → Rust `agentstoz_bots_action`
  (`bots_window::action_allowed`에 `"automations" => bot == "none"`) → 메인 창 리스너가 패널을 연다. ⚠️ 새 손넘김 kind는 TS 파서와 Rust
  허용 표를 **함께** 고친다(한쪽만 고치면 조용히 버려진다). 「편집」의 봇 행은 `openAgentstozBotsWindow(botId)`로 그 봇 창을 연다.
- **검증**: `tests/desktop-automations.test.ts`(틱 격리·끝난 세션 예약·목록 모양·영수증), `tests/automations-panel.e2e.mjs`(소유
  Vite 출처 + 합성 요청자, Chromium·WebKit × 1100·390). ⚠️ 링크된 워크트리의 Vite는 `worktrees/` 변경을 감시하지 않는다 —
  컴포넌트를 고친 뒤 e2e가 옛 모듈을 받으면 Vite를 다시 띄운다(실제로 Escape 수정이 반영 안 된 채 실패했다).

## 커뮤니티 공통 인증을 사용하는 원격 Teams (2026-11-02)

- `team_remote_devices`는 현재 커뮤니티 라우팅과 Native Teams issuer directory를 함께 확인해 실제 deviceId/endpointId 쌍을 돌려준다. OPS 라우팅 끝점을 커뮤니티 끝점으로 추정하지 않는다. `team_remote_projects`는 기본값으로 이 쌍의 허용 프로젝트 목록을 요청한다. 양쪽의 현재 Native `teams.run` 인증과 실제 Main portal deviceId 결속을 확인하며 AI를 시작하지 않는다.
- `create_team` 멤버의 `remote:{deviceId,endpointId,projectId}`는 받는 기기에서 사용자가 허용한 실제 등록 프로젝트를 뜻한다. 실행 위치는 명시한 `internal`만 지원한다. 계정·bypass·외부 앱·이미 열린 세션·원격 재위임·임의 경로를 받지 않는다. 받는 쪽에서 기존 TeamService가 새 Workroom과 워크트리를 만든다.
- 같은 MCP 조회에 `compareSource: {projectId, baseCommit}`를 주면 허용된 프로젝트와 리더 커밋의 일치 여부와 Teams 시작 기준의 tracked 변경 상태를 읽는다. 응답의 `baseMatches`와 `clean`은 그 시점의 결과다. 구버전 수신기나 인증 연결 오류는 미확인으로 처리한다. 워크룸 생성은 실행 직전 다시 검사한다. 수신 기기의 내용 필터나 submodule 등 읽기 전용으로 확인하기 어려운 저장소는 미확인으로 둔다.
- 새 리더는 읽기 전용 허용 목록에서 받는 기기의 기준 커밋 확인 지원을 먼저 확인한다. 지원 응답과 대상 프로젝트가 확인되면 같은 팀 요청에 리더 체크아웃의 전체 Git 커밋 ID를 보낸다. 받는 기기는 실제로 허용한 프로젝트에서 읽은 HEAD와 비교하며, 다르거나 추적 파일이 변경돼 있으면 워크트리·PTY 생성 전에 거절하고 영수증에 사유를 남긴다. 리더는 원격 작업 전 로컬 팀 장부에 실행 참조를 기록하고, 원격 기기의 응답을 기다리는 동안 로컬 팀원을 시작한다. 재조회는 같은 영수증으로 응답한다. 기존 피어의 읽기 요청과 이전 실행의 영수증은 기존 형식을 유지한다.
- Main 관리 전용 `/api/agent-runtime/remote-teams`에서 프로젝트를 선택한다. 기본은 빈 목록이며 저장은 revision CAS, 현재 공통 Teams 동의, 실제 등록 inode를 다시 확인한다. 다른 커뮤니티·enrollment·Control key로 바뀌면 이전 허용을 승계하지 않는다. AI/MCP와 원격 dispatcher에 허용 목록 쓰기 경로를 열지 않는다.
- 소스의 실행 참조는 opaque proxy UUID·수신 device/endpoint·generation·stable projectId다. 실제 팀·세션·체크아웃 경로는 수신 기록에만 남는다. 상대의 브랜치는 소스 저장소에서 자동 병합하지 않는다.
- 양쪽 SQLite 장부는 전송·부작용 전에 원래 requestId를 기록한다. 미확정 시작·입력은 자동 재전송하지 않고 원래 영수증을 조회한다. 종료는 그 요청이 만든 PTY만 닫고 작업 폴더와 브랜치를 보존한다. 최대 4,096개 장부 뒤에는 새 실행을 거절한다.
- 리더와 수신기는 같은 기기의 시작·입력·종료 순서를 보존한다. 시작 응답이 유실된 실행도 다른 시작을 기다리지 않고 원래 ID의 영수증과 현재 상태를 이어 읽는다. 먼저 검증한 실행 세대는 뒤늦게 도착한 응답이 바꿀 수 없다. 수신기에서는 인증된 Teams 변경 요청을 일반 수신 큐에서 분리하고, 동시에 처리 대기 중인 요청을 8개로 제한한다. 조회는 기존 인증과 프로젝트 확인을 거친다. 새 실행을 기록하기 직전에 공통 장부 한도를 다시 확인한다.
- 송신은 선택한 기기 ID와 공동체에서 인증한 endpoint의 기기 ID가 맞을 때만 제어 요청을 만들고 전달한다. 로컬 Teams 장부는 확인한 수신 기기를 같이 기록한다. 이전 장부나 수신 기기를 확인할 수 없었던 건은 원래 기기에 같은 번호의 영수증을 읽어 확인하며, 실행 요청을 다시 보내지 않는다.
- **거절한 관문의 이름 (2026-11-06)**: Teams가 Native 인증·directory를 읽는 곳(`remoteTeamsScope`·`remoteTeamsDevices`)은 `remoteTeamsCommunityStep`(`src/remoteTeamsCommunityGate.ts`)만 지난다. 실패하면 OPS 요청과 같은 `COMMUNITY_*` 코드와 문장(「Teams 작업」)을 돌려준다. 예전에는 커뮤니티 연결이 꺼진 Mac에서 MCP·설정 패널이 Native 내부 문구 `invalid component context`만 보였다. MCP 경로는 `RemoteTeamError`를 코드 그대로 409로 넘긴다. 설정 패널은 거절(미등록·Teams 미승인·승인 불일치·이 기기에서 꺼짐)을 `consent:'missing'`(등록 단계 표시)으로, 읽지 못함(Control·네트워크·directory)을 `unknown`으로 나눈다. 꺼짐은 예전에 `unknown`이었다.
- Git 대기 중 허용이 철회되면 다음 단계가 멈추며, 실제 spawn/input 직전에도 Native 동의와 등록 프로젝트를 확인한다. 이 경로는 Screen 입력이나 macOS 권한을 부여하지 않는다. `tests/remote-teams.test.ts`는 실제 AI·키체인·OS 승인을 사용하지 않는 fixture 검사다.

## OPS 운영 기억 충돌 비교 (2026-10-28)

아젠투지 설정의 동기화 경고에서 전용 비교 화면을 연다. `control-profile-server.ts`는 연결된 profile/memory/root를 검증하고,
읽기 비교와 사람의 적용 요청을 분리한다. OPS 해결은 기존 `resolveProjectMemoryConflict`의 strict `expectedMemoryId` 경로로
claim·schema repair 없이 읽기 확인/CAS/로컬 백업을 재사용한다. `previewProjectMemoryConflict`도 읽기 전용이다.
실제 충돌에서 AI가 로컬/원격 어느 쪽을 자동 선택하지 않는다. 상세 전송·승인 경계는 `docs/control-profile.md`를 따른다.

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## MCP 명령은 앱 번들을 직접 가리키지 않는다 — 고정 런처 (2026-10-06)

네 AI 설정에 적히던 `agentstoz_use` 명령은 **앱 번들 안**(`…/AgentsToZ_byCS.app/Contents/Resources/
resources/agentstoz-use-mcp`)이었다. 그런데 앱 업데이트는 그 번들을 **통째로 지웠다 복사한다**(DMG를
끌어다 놓는 보통의 설치도 같다). 그 창에 시작한 CLI 세션은 서버를 **아예 띄우지 못하고**, 그 세션이
끝날 때까지 `agentstoz_use` 도구가 **하나도 없는 채로** 돈다.

실측(2026-10-06): 맥의 Codex 세션이 13:33에 「스킬은 `agentstoz_use_create_project`를 쓰라는데 그 도구를
사용할 수 없다」고 보고했고, 그때 설치된 앱 바이너리의 mtime 이 **13:34**였다. 같은 시각 직접 핸드셰이크한
서버는 정상이었다(v1.28.0, 도구 55개, `create_project` 포함) — 즉 서버가 아니라 **그 세션의 기동**이 깨졌다.

- 설정에는 이제 **`~/.agentstoz/bin/agentstoz-use-mcp`** 를 적는다(`src/agentsToZUseMcpLauncher.ts`).
  런처는 실행 시점에 ① `AGENTSTOZ_USE_MCP_PATH` ② 앱이 적어 둔 번들 경로 ③ 개발 소스 순으로 찾고,
  **없으면 최대 20초(0.5초×40) 기다렸다가** 실행한다 — 기다리는 쪽이 「도구 없음」보다 언제나 낫다.
  인자와 stdio 는 그대로 넘기고 권한은 늘리지 않는다.
  작업 폴더가 사라지거나 접근할 수 없으면 기다리기 전에 오류를 반환한다. 교체를 기다리는 중에도 0.5초 간격으로 폴더를 다시 확인한다.
- ⚠️ **두 설치기가 같은 답을 써야 한다.** OPS 프로필 연결과 Buzz 부트스트랩이 서로 다른 명령을 기대하면
  상대가 쓴 항목을 「충돌」로 판정해 사용자에게 고치라고 한다(이 저장소가 이미 한 번 겪었다). 판정은
  `agentsToZUseMcpConfiguredCommand` 한 곳 — 런처가 있으면 런처, 없으면 번들.
- **우리가 적은 옛 모양은 충돌이 아니라 `outdated`** 다. 조용히 런처로 다시 적는다. 남이 만든 연결
  (`npx`, 다른 실행 파일)은 **여전히 충돌**로 보고하고 손대지 않는다.
- Windows 는 셸 런처를 쓰지 않는다(번들 경로 그대로).
- ⚠️ 셸 스크립트를 만들 때 **따옴표를 `파라미터 확장`의 기본값 안에 넣지 말 것** — 리터럴이 되어 경로가
  깨진다(실측). 기본값은 따로 대입한다. 템플릿 리터럴 안의 주석에 `${…}` 를 쓰면 TS 가 보간한다.
- 검증: `tests/agentstoz-use-mcp-launcher.test.ts`(실제 셸로 실행·인자·종료 코드 전달, **바이너리가 늦게
  생겨도 기다렸다 실행**, 따옴표 있는 경로), `tests/agentstoz-use-codex-mcp-entry.test.ts`(옛 모양 = outdated,
  남의 연결 = conflict, 두 설치기의 기대값 일치).
- ⚠️ **고치는 코드가 있어도 그것을 돌리는 경로가 없으면 없는 것이다 (2026-10-06, 같은 날 재발).**
  위 런처를 넣었는데도 다음 날 워크룸의 AI가 「현재 작업에 AgentsToZ 연결 도구가 제공되지 않습니다」라고
  답했다. 실측: `~/.agentstoz/bin/agentstoz-use-mcp`가 **아예 없었고** codex·claude 설정 모두 여전히 번들
  경로였다. 다시 적는 코드는 **사용자가 앱에서 「연결」을 누를 때만**(`POST /api/control-profile/connections`)
  돌았고, 그 화면은 「연결돼 있습니다」로 보이니 누를 이유가 없었다. 이제 **시작할 때 스스로 맞춘다**
  (`AGENTSTOZ_SKIP_MCP_CONNECTION_SYNC=1`로 끌 수 있다) — Hermes 어댑터 자동 맞춤과 같은 이유다.
  바꾸는 것은 `upgradable`(우리가 적은 옛 모양)뿐이고 남의 연결은 그대로 둔다.
- ⚠️ **자동 보정은 루프가 되지 않아야 한다.** 올린 뒤에도 `upgradable`이면 부팅마다 사용자의 AI 설정을
  덮어쓴다. `compatible()`은 `command`·`args`·`disabled`만 보고 **`env`는 보지 않으므로**, OPS 설치기가
  적은 `AGENTSTOZ_CONTROLLER_PORT_ID` 고정이 남아 있어도 다시 쓰지 않는다(두 설치기가 번갈아 쓰지 않는다).
  실측으로 확인했다: 네 AI 모두 보정 뒤 `upgradable:false`. 회귀는
  `tests/control-profile-connections.test.ts`의 두 테스트가 잡는다.
- ⚠️ **실행 중인 CLI 세션은 보정해도 도구가 생기지 않는다** — MCP 도구 목록은 **세션 시작 때 고정**된다.
  설정을 고친 뒤에는 그 워크룸/CLI를 **다시 시작**해야 한다. 이것을 안내하지 않으면 「고쳤다는데 그대로」가 된다.

- Buzz USE 설정은 Hermes CLI 설치 감지와 기본 모델 조회를 구분한다. 조회가 지연되거나 실패하면 「모델 상태 미확인」을 표시하며, 같은 프로젝트에서 「다시 확인」으로 새 조회를 시작한다.

## 회상 확장 1.76.0 — 원본과 사람 선호의 경계를 유지한다

- `recall_control_context`·OPS/DEV `read_reference`는 `includeRelations:true`에서만 현재 기억의 한 단계 관계를 추가한다. USE에는 이 옵션이 없다.
  `recall_user_profile`은 `includeExplanation:true`에서만 선택 이유·반환 항목 사이의 같은 제목/다른 본문 쌍을 추가한다. 다른 프로젝트·비활성 항목은 설명에서도 제외한다.
- 기존 기본 키·검색 결과를 유지하며, 사용자 프로필은 설명까지 전체8,000 bytes, 관계는 별도8,000 bytes다. 새 관계는 실행 승인·의미상 모순·완료 판정이 아니다.
- 두 입력 경계(MCP/sidecar)에서 boolean과 역할을 검증한다. 프로젝트 관계는 조회 전후 등록을 재확인하고 OPS 관계는 바인딩·리비전을 재확인한다.
  `src/agentstozUseMcpVersion.ts`가 계약1.76.0을 알리며, 이미 실행 중인 MCP는 새 도구 설명을 받으려면 재연결해야 한다.

## 채널 연동 상태 — 설정은 연결이 아니다

「도구 및 설정 → 채널 연동 상태」(`btn-channel-health`)가 AI별 `agentstoz_use` MCP와 Hermes 프로필별
텔레그램 봇을 **다섯 상태**로 보여준다: 연결됨·확인됨 / 설정됨·아직 확인 안 됨 / 설정됨·응답 없음 /
설치 안 됨 / 확인할 수 없음. 판정은 `src/channelHealth.ts`의 `classifyChannelHealth` 한 곳이다.

- **설정 파일에 항목이 있다는 것은 「설정됨」까지다.** 「연결됨·확인됨」은 30분 안에 성공한 프로브만
  준다. `GET /api/channels/health`는 설정·게이트웨이 상태 파일·`ps`만 읽는다(읽기 전용).
  `POST /api/channels/health/probe`만 MCP를 실제로 띄우고, **읽기 전용 `agentstoz_use_list_projects` 하나만**
  부른다(`src/channelHealthProbe.ts`). 등록된 명령이 이 앱의 실행 파일과 같을 때만 돌리고(남의 설정에 적힌
  명령을 실행하지 않는다), 중립 cwd `/`에서 띄운 뒤 자기 자식만 끝낸다. 결과는 메모리에만 있어 재시작하면
  「아직 확인 안 됨」으로 돌아간다 — 그게 맞다.
- **AI가 띄운 MCP 프로세스는 절대 죽이지 않는다.** 실행 파일이 교체된 뒤에도 살아 있는 프로세스
  (`replaced-after-start`)나 다른 위치의 사본(`other-executable`)은 안내 문구로만 보여준다.
- MCP `serverInfo.version`은 `1.20.0+build.<build-number.json>`이다(`src/agentstozUseMcpVersion.ts`).
  예전 고정값 `1.20.0`으로는 옛 빌드의 프로세스가 현재 것과 구분되지 않았다. 도구 계약을 바꾸면
  `AGENTSTOZ_USE_MCP_CONTRACT_VERSION`을 올린다.
- **텔레그램 「연결됨」은 게이트웨이 PID가 살아 있을 때만이다.** `gateway_state.json`은 게이트웨이가
  죽어도 `connected`를 남기므로 `effectiveTelegramState`가 `gateway-stopped`로 낮춘다. 토큰 판정은
  `envDeclaresTelegramBotToken`(`src/hermesTelegramStatus.ts`) — `/api/hermes/profiles`의 인라인 정규식이
  이중 이스케이프(`/^\\s*TELEGRAM…/`)라 **모든 프로필이 `telegramConfigured:false`였다.**
- **Codex `agentstoz_use` 항목은 한 모양이다**(`src/agentstozUseCodexMcpEntry.ts`). OPS 프로필 설치기와
  Buzz 부트스트랩 설치기가 같은 argv 빌더와 같은 판정을 쓴다. `AGENTSTOZ_CONTROLLER_PORT_ID` env 고정은
  선택이다 — API가 읽을 수 있는 프로필 토큰을 먼저 인가하기 때문이다. 부트스트랩은 고정 없는 항목을
  프로필을 읽을 수 있을 때만 준비됨으로 본다. 예전에는 한쪽이 쓴 항목을 다른 쪽이 「충돌」로 판정했다.

## OPS 운영 폴더 이름 — `AgentsToZ-OPS` (예전 `AgentsToZ-Control`)

폴더와 GitHub 저장소 이름을 `AgentsToZ-OPS`로 바꿨다(저장소는 제자리 rename, 같은 node ID). 전체 계약은
`docs/control-profile.md`의 「폴더 이름 변경」이 정본이다.

- ⚠️ **이름 판정은 `isOpsFolderName`(`src/opsFolderName.ts`) 한 곳만 쓴다.** 다른 Mac·Supabase 행·기억 리비전이
  옛 이름을 영구히 들고 오므로 리터럴 `'agentstoz-control'` 비교를 다시 쓰지 말 것. 인정 범위는
  `tests/fixtures/ops-folder-names-golden.json`이 고정한다.
- 앱 시작 때 `src/opsFolderMigration.ts`(`runOpsFolderBoot`)가 조건이 다 맞을 때만 폴더를 옮긴다(프로필 준비 전).
  ⚠️ **설치된 앱의 사이드카에서만 돈다** — `bun api-server.ts`(스모크 절차)나 워크트리의 `API_PORT=…` 서버는 실제 앱 데이터를
  쓰므로 `AGENTSTOZ_OPS_FOLDER_MIGRATION=1` 없이는 옮기지 않는다(프로필 준비는 한다). 테스트 서버에서는 아예 안 돈다.
  조건이 안 맞으면 이유 코드로 건너뛰고 다음 시작에 다시 본다. 두 폴더가 다 있으면 **지우거나 합치지 않고** 멈춘다.
  기다리는 이유(폴더를 쓰는 프로세스 포함)는 「아젠투지 설정」에 한 줄로 보인다(`opsFolderMigration`, 원격 DTO는 그대로).
- ⚠️ **`git config --local agentstoz.repositoryKey`로 옛 저장소 키를 고정한다 — origin이 옛 URL이면 이름 변경 조건과
  상관없이 매 시작.** 기억 레지스트리가 `memory_id`(PK) ↔ 저장소 키(UNIQUE)라서, 고정 없이 origin만 바뀌면 push·claim이
  전부 충돌한다. origin이 **이미** 새 URL인데 고정이 없으면 claim이 레지스트리(`portmgr_project_memories`)에서 등록된 옛 키를
  찾아 고정한다 — 다른 Mac의 새 URL clone도 같은 계보에 붙는다.
- ⚠️ **복원 seed는 폴더 이름으로 고르지 않는다**(2026-10-05, 2호 실측). `control-profile-server.ts`의 `seed()`가
  디스크 basename이 `/^AgentsToZ_(?:byCS|public)$/i`인 등록 폴더만 봐서, 다른 이름으로 clone한 앱 소스
  (`AgentsToZ_byCS-win`, 워크트리 등)는 `.agentstoz-private/control-bootstrap.json`을 찾지 못하고 **조용히 새
  profileId**를 받았다 — 그 Mac은 자기만의 운영 프로필과 커뮤니티 방을 들고 고아가 된다(실측: 프로필
  `8f712828…`, 방 `1c9015e5…`, 메시지 0건. 2026-10-05에 그 다섯 행을 지웠고 정상 프로필 `51c574e8…`은
  endpoint 140개·커뮤니티 3대·메시지 9건으로 그대로다). 지금은 **내용**이 신뢰 경계다 —
  `isAgentsToZControlProject`가 package.json `name === "AgentsToZ_byCS"` + `api-server.ts` + `src/App.tsx`를
  함께 확인하므로 등록된 아무 폴더의 seed를 읽는 일은 없다. seed가 둘 이상이고 profileId가 다르면
  `CONTROL_PROFILE_SEED_AMBIGUOUS`로 멈추고 **새 프로필을 만들지 않는다**(그 판정이 이름 제한의 역할을 대신한다).
  `tests/control-profile-restore.test.ts`가 다른 이름의 clone·내용 검사 실패 폴더·모호한 두 seed를 함께 본다.
- origin은 **같은 저장소로 증명될 때만**(gh: 옛 이름 → 새 URL, 또는 같은 node ID / gh 없으면 두 URL의 `ls-remote`가 같음)
  프로필 준비 **뒤에** 바꾼다. 사용자의 `core.sshCommand`·`GIT_SSH_COMMAND`는 덮지 않는다.
- ⚠️ **이름 변경은 포트 자동 업로드의 「충돌」이 아니다**(2026-10-02). 충돌 판정(`findPortUploadMetadataConflicts`)은 기준값 없이
  양쪽 값을 비교하므로, 이 Mac의 마이그레이션이 바꾼 이름·폴더·GitHub 주소가 원격의 옛 값과 달라 **140개 전체의 자동 업로드가
  몇 주 멈춰** 있었다(휴대폰 「프로젝트」 탭이 9/12 스냅샷). 원격=옛 OPS 이름, 로컬=새 이름인 경우만 같은 값으로 보고 로컬을
  올린다(`sameAfterOpsRename`). 반대 방향(아직 옮기지 않은 기기가 옛 이름을 올리는 것)은 여전히 검토 대상이다.
  `normalizeOpsGithubUrl`은 `githubUrl`과 `githubUrls` **둘 다** 옮긴다 — 하나만 옮기던 동안 행이 두 값을 함께 들고 있었다.
  자동 업로드가 멈추면 프로젝트 헤더에 「자동 업로드 중단 · 확인」이 보인다(`ports-auto-upload-alert`).
- 바꾸지 않는 것: `.agentstoz-control-profile.json`, 복원 seed, `X-AgentsToZ-Control-Profile`, `AGENTSTOZ_CONTROLLER_PORT_ID`,
  `agentstoz_use_create_control_center`, `/api/control-profile/*`, `/api/control-center/create`, `CONTROL_PROFILE_*`, testid.
  `tests/ops-folder-name.test.ts`가 지킨다.
## 워크룸 오케스트레이션(agentstoz_use) — 어떤 AI든 어떤 AI의 워크룸이든 몬다

OPS 워크룸을 agy로 열었어도 거기서 Claude·Codex·Hermes 워크룸을 시작하고 몰 수 있다 — 도구는 모델을 가리지 않는다.
권장 순서는 **start → wait → read(view=tail) → send → wait → read → close**이고, 막힌 신뢰·승인·로그인 화면은
`send_workroom_keys`로 답한다. 계약 1.21.0(`AGENTSTOZ_USE_MCP_CONTRACT_VERSION`)에서 도구 3개와 옵션이 추가됐고,
1.22.0에서 `open_dashboard`의 `portId`·호출자 `self:true`·재시도 장부가 더해졌다(아래).

- **자연어 AI 실행은 선택부터 준비한다**(2026-10-25): `agentstoz_use_prepare_agent_launch`는 AI → 실행 위치 → Hermes 구성 순으로 **미정인 값만** 묻는 비실행 도구다.
  Codex·Claude·Hermes·agy 중 무엇인지, 워크룸/앱/외부 터미널 중 어디인지, Hermes라면 기본/Claude/Codex 중 무엇인지 구분한다. 「Claude」만 지정했다고 앱이나 워크룸으로 추정하지 않는다.
  도구가 반환한 `selectionRequired`의 question/choices는 연결 클라이언트가 사람에게 질문한다. 답 전에는 start/open/create_team을 호출하지 않는다.
  모두 정해진 prepare도 `performed:false`이며 설치·인증·실행 확인이 아니다. `executionRoutes`는 현재 가능한 MCP 실행 경로를 나타낸다.
  cmux·일반 터미널 등 팀 생성 경로만 있는 위치에서 단일 실행을 요청하면 그 제한과 대안을 묻고, 단일 요청을 팀으로 자동 대체하지 않는다.
  사용자가 말한 값, 실제 버튼 선택, 유효한 팀 selection block은 재질문 없이 보존한다. 현재 AI·저장 기본값·이전 start/open 도구 이름을 사람의 표면 선택 증거로 만들지 않는다.
  자율 선택은 사람이 명시적으로 위임한 범위에만 허용한다. MCP start/open은 선택한 `surface`를 명시해야 하며 워크룸도 `internal`을 보낸다. 도구 이름만으로 위치를 채우지 않는다.
  agent/surface 누락, create_team의 members/멤버 agent 누락, 새 팀원의 surface/Hermes 구성 누락은 실행 대신 선택을 요구한다. 잘못된 타입·모르는 agent는 기존처럼 거절한다.
  Hermes 기본과 Hermes · Claude/Codex는 서로 다르다. model/provider 고정 변형은 **워크룸과 Orca 터미널**(`orca-floating`·`orca-worktree`, open_code_app 한 번 실행)이 지원한다. Hermes 앱(`app`)과 그 밖의 위치는 불가 이유와 대안을 알리고 선택을 기다린다. `antigravity`는 네 번째 항목으로 보이지만 Hermes에 Antigravity provider가 없어 어디서나 `supported: false`다(MCP 1.163.0).
  단일 Workroom start는 `hermesVariant: default|claude|codex`를 명시해 host의 기존 preset에 매핑한다. default는 현재 CLI 설정을 따르며, 다른 변형 세션을 재사용하거나 같은 requestId의 모델 결속을 바꾸지 않는다.
  Hermes open_code_app은 `hermesVariant: default|claude|codex|antigravity`를 받는다(MCP 1.163.0). `default`는 어느 위치에서나 현재 앱/CLI 설정이고(호스트로 보내지 않는다),
  `claude`/`codex`는 Orca 터미널에서만 워크룸과 같은 `hermes chat -m <model> --provider <provider>`로 뜨며 답에 호스트 영수증의 `hermesVariant`·`launchModel`이 실린다
  (옛 호스트가 그 필드를 돌려주지 않으면 `unconfirmed`). `app`의 Claude/Codex와 `antigravity`는 이유와 함께 거절하며 다른 위치나 워크룸으로 자동 대체하지 않는다.
  기존 선택을 버리거나 워크룸으로 자동 전환하지 않는다. 원문은 `agentstozMcpAgentChoice.ts`의 공통 지침, `agentstozInvocationInstaller.ts`의 invocation 10,
  `agentstozMention.ts`의 mentions 2, `agentstozTeamSkill.ts`이며 홈 생성물을 직접 고치지 않는다.
- ⚠️ **Claude Code는 MCP instructions를 약 2,000자에서 자른다**(2026-09-29 실측: 설치본이 2,095자 근처에서 잘림).
  오케스트레이션 핵심은 `agentstoz-use-mcp-server.ts`의 `WORKROOM_ORCHESTRATION_BRIEF`에 모아 호출 규칙 바로 뒤에 둔다 —
  문장을 뒤에 덧붙이면 Claude Code 오케스트레이터에게는 도달하지 않는다. `tests/workroom-orchestration-guards.test.ts`가
  핵심 문구가 2,000자 안에서 끝나는지 본다.
- **「<프로젝트> 열어」는 앱에서 그 프로젝트를 보여 주기만 한다.** `open_dashboard`에 `portId`(target과 배타)를 주면
  `focusAgentsToZUseProject`가 등록 프로젝트를 확인하고 내비게이션 `{nonce, projectId}`를 건 뒤 앱을 앞으로 가져온다
  (실패하면 이전 내비게이션으로 되돌린다). OPS 음성의 `open_project`도 같은 함수다. 앱은
  `src/agentstozUseNavigation.ts`로 **보일 때 2초마다** 폴링한다 — 이미 포커스된 앱에는 focus 이벤트가 오지 않아
  폴링 없이는 요청을 놓쳤다. 기본 프로젝트는 전체 목록의 해당 행을 연다. 요청 ID가 등록된 워크트리라면 그 행을 워크트리
  목록에 함께 표시해 같은 ID의 상세를 연다. 「담당자 불러」는 여전히 `start_workroom_session(reuse:true)`/`connect_project_delegate`다.
- **호출한 AI 자신의 워크룸은 `self:true`**다(`src/workroomCaller.ts`). MCP 서버가 자기 프로세스 조상(pid·pgid, 최대 6단계,
  `ps`)과 `AGENTSTOZ_WORKROOM_SESSION_ID`/`_TARGET_ID`(워크룸 시작 때 CLI env에 넣는다)를 헤더로 보내고, 호스트가
  세션 CLI pid(프로세스 그룹 리더)와 대조한다. Codex는 MCP env를 걸러서 **pid 대조가 주 경로**다. 쓰임은 reuse에서 제외,
  목록 표시, 자기 세션에 대한 send·keys·close 거절(`AGENTSTOZ_USE_WORKROOM_SELF_TARGET`)뿐이고 **권한 판단에 쓰지 않는다.**
  예전에는 agy OPS가 `reuse:true`로 agy를 부르면 자기 입력창에 지시를 쳤고 close로 자기를 죽일 수 있었다.
- **장기기억은 Buzz만 요구한다.** 워크룸 도구·`open_code_app`·`project_status`는 `resolveRegisteredUseProject`,
  `open_buzz_dev`만 `buzzProjectFrom`을 거친다(등록 프로젝트의 절반이 기억 없이 막혀 있었다). OPS는 여전히
  `resolveOpsSurfaceProject`가 묶인 memoryId와 대조해 fail-closed다.
- **읽기 기본값은 `view=tail`**(after 생략 시): 최근 출력을 **버려지는 headless 터미널에 다시 그려서**
  (`src/terminalPlainText.ts`) 평문 8,000바이트까지 준다. 이스케이프를 정규식으로 지우면 TUI가 다시 그린
  프레임이 몇 번이고 겹쳐 보여 읽을 수 없다. `view=screen`은 현재 화면 행, cursor(`after`)를 주면 예전 raw `stream`이다.
- **`lastOutputAt`·tail·screen·입력 모드는 호스트 전용**이다(`AiTerminalService.inspectSession`/`outputTail`/
  `screenText`/`inputModes`). 원격 요약(`AiTerminalSummary`)에 필드를 더하지 말 것 — 휴대폰 정규화기가
  모르는 키를 통째로 거부한다.
- **여러 줄 지시는 한 번의 bracketed paste**다. CLI가 DECSET 2004를 켰을 때만, ESC가 없는 여러 줄 본문을
  `ESC[200~…ESC[201~`(줄바꿈은 터미널처럼 `\r`)로 감싸고 Enter를 따로 보낸다. 판정은 `AiTerminalService`
  입력 경로 한 곳이라 워크룸 UI·음성·MCP가 같이 쓴다. 한 글자 입력은 화면을 기다리지 않는다.
- **정확히 한 번**: `reuse=true`는 같은 AI의 실행 중 세션을 돌려주고(200, `reused:true`), 지시는 파생 입력 ID로
  한 번만 친다. 이미 쓴 start requestId는 reuse여도 그 start를 재생한다. 키는 키마다 파생 ID + 80ms 간격이고
  화살표는 CLI의 cursor-key 모드(DECCKM)를 따른다. 허용 키 밖(`ctrl-d`, 임의 문자열)은 양쪽에서 거절한다.
- ⚠️ **재시도는 첫 시도의 선택을 따른다 — 세션 집합으로 다시 고르지 말 것.** 파생 ID는 고른 세션에 매이고 세션이
  끝나면 잊히므로, 예전에는 같은 requestId 하나가 A에 치고, 새 세션 B가 생기자 B에 치고, 둘 다 닫히자 C를 새로 열어
  **세 번 전달**됐다(리뷰 재현). 이제 호스트 장부(`src/workroomRequestLedger.ts`, 4,096개·24시간)가 requestId →
  {세션, 지문}을 await 전에 잡아 두고 재시도는 그 세션에만 재생한다. 그 세션이 끝났으면
  `AGENTSTOZ_USE_WORKROOM_REUSE_OUTCOME_UNKNOWN`(409)이고 새 세션을 열지 않는다. 같은 ID에 다른 요청은
  `AGENTSTOZ_USE_WORKROOM_REQUEST_ID_CONFLICT`다. 키도 같은 장부로 **키 이름**을 지문으로 삼고 첫 바이트를 재생한다
  (그 사이 DECCKM이 바뀌어도 「다른 입력」 오류가 나지 않는다).
- **`send_workroom_instruction`도 장부에 적는다(`agentsToZUseSendLedger`, 2026-10-15).** 지시는 이제 호스트 전용
  전체 요청 제출(`src/agentstozUseWorkroomInstruction.ts`)로 가고 제출 id가 requestId+세션에서 파생되므로, 장부 없이는
  같은 requestId로 **다른 세션**을 고른 재시도나 start의 requestId를 쓴 지시가 새 제출로 한 번 더 입력됐다. 지금은
  requestId → {세션, 지시}를 await 전에 잡고, 다르면(또는 start·reuse가 쓴 ID면) `…_REQUEST_ID_CONFLICT`다(반대 방향도).
  쓰기 전에 거절된 지시는 `AGENTSTOZ_USE_WORKROOM_INSTRUCTION_NOT_SENT`(409) — 그 파생 요청 ID가 같은 거절을 계속
  돌려주므로 **새 requestId**로 보내라고 말한다. 지시는 받은 그대로 입력한다(`skipCorrections`) — 작성칸 제출에 붙는
  교정 문맥을 다른 AI의 지시·슬래시 명령 뒤에 붙이면 인자가 바뀌고, 교정 기록을 못 읽었다고 거절하지도 않는다.
- **권한을 올리는 입력은 막는다.** `shift-tab`은 허용 키에서 뺐다(Claude Code에서 권한 모드 순환). `!`로 시작하는
  instruction은 양쪽에서 `AGENTSTOZ_USE_WORKROOM_INSTRUCTION_SHELL_PREFIX`로 거절한다(Claude·Gemini 계열 셸 모드).
  `/`는 허용하되 설명에 「그 CLI의 슬래시 명령」이라고 적는다.
- **옛 AgentsToZ와 새 MCP 서버**: 앱은 떠 있는 사이드카를 채택하므로 새 옵션을 모르는 호스트가 조용히 무시할 수 있다.
  MCP 서버는 instruction(`delivered`)·reuse(`reused` boolean)·foreground·view·portId(`projectId`+`focusRequested`)의
  에코가 없으면 `AGENTSTOZ_USE_HOST_OUTDATED`로 실패시키고 호스트 결과를 `hostResult`에 싣는다.
- **wait의 조용함은 max(마지막 출력, wait 시작)부터 센다** — 지시 직후 wait가 CLI 반응 전에 끝나지 않게.
  **마감은 요청 도착 시각부터** 세고 렌더 여유(최대 1초, 짧은 wait는 1/4)를 뺀다(`workroomWaitBudgetMs`) — 앞단의
  프로필·기억·인벤토리 확인이 느려도 MCP 클라이언트(timeoutMs+5초, 최대 55초, Bun `idleTimeout` 90초 안쪽)보다 먼저 답한다.
- **잘린 세션도 답한다.** 세션이 24개를 넘으면 종료된 것부터 목록에서 빠지는데, 그 뒤의 read·wait는 404/500 대신
  `exited`와 마지막 출력(최근 48,000자, 최대 32개)을 준다(`AiTerminalService.retiredSession`). tail 창이 이스케이프
  중간에서 시작하면(청크는 1,024자마다 잘린다) 커서 읽기는 앞 청크의 미완 시퀀스를 붙여 고치고, 잘린 창은 첫 LF/ESC까지 버린다.
- `close_workroom_session`은 기본 `memoryPolicy:'skip'`이다. `saveMemory:true`만 일반 세션 종료 저장을 태운다.
- 검증: `tests/agentstoz-use-nested-orchestration.test.ts`(가짜 CLI 안에서 실제 MCP 서버를 stdio로 띄워
  4×4=16쌍을 몰고 닫는다), `tests/agentstoz-use-workroom-orchestration-api.test.ts`, `tests/workroom-orchestration.test.ts`,
  `tests/agentstoz-use-workroom-retry.test.ts`(재시도·키 재생·wait 마감·잘린 세션), `tests/agentstoz-use-workroom-caller.test.ts`
  (OPS agy가 같은 OPS의 agy를 몰 때 자기 세션 보호), `tests/agentstoz-use-open-project.test.ts`, `tests/voice-open-project.test.ts`,
  `tests/ai-terminal-tail-retired.test.ts`, `tests/workroom-orchestration-guards.test.ts`. `bun test` 밖의 served-surface 검사:
  `./node_modules/.bin/vite build --outDir <dir> && bun tests/agentstoz-use-open-project.e2e.mjs <dir>`(격리 빌드 + 합성 API —
  이미 포커스된 앱이 focus 이벤트 없이 프로젝트를 고르고, 같은 요청은 한 번만 따른다).

### 미처리 업무 조회 — `agentstoz_use_list_user_memory_history`·스킬 설치 (2026-10-28)

- 기간 기록 도구는 **이 기기에서 수집한** 그 프로젝트의 과거 지시만 읽는다(`deviceScope: local-device`, `historical: unknown`).
  순서는 저장 순서(seq 내림차순)이지 시간 순서가 아니다 — 기간 밖 행만 나온 빈 페이지 뒤에도 `nextCursor`로 이어 읽는다.
  `complete: true`는 저장소 끝까지 읽었고 마지막 수집 검사가 완전해 요청 종료 시각까지 확인됐으며 잘린 본문·범위 밖 기억이 없을 때만이다. 영수증의 `scannedThrough`가 종료보다 이르면 `collection-outdated`이고 종료 경계는 미확인이며, 실제 누락의 증거는 아니다. 조회 도중 행 삭제·purge와 보존 만료는 각각 revision 또는 `retention-expired`로 중단하며, 완료 범위는 마지막 확인 시점까지다.
- 한 페이지는 저장된 행 50개(`USER_MEMORY_HISTORY_PAGE_ROWS`)를 읽고, 기간 안 결과는 14,000 bytes까지 싣는다.
  예산이 차면 마지막으로 실은 행의 seq로 커서를 만들어 다음 행부터 잇는다(건너뛰거나 되풀이하는 행 없음).
  ⚠️ 예전 5행 페이지에서는 스킬의 첫 순회(10페이지)가 최신 50행만 봤다. 커서(`umh1_`)는 프로세스 메모리의 HMAC
  키로 묶여 호스트가 다시 시작하면 무효다.
- `agentstoz_use_recall_user_memory`의 최대 5건·16 KiB는 의도된 경계다(문자열 포함 검색 1회). 기간을 훑을 때는 기록 도구를 쓴다.
- 스킬 v6은 사용자가 7일 등 전체 기간 검토를 요청하면 12페이지 또는 15초 단위 배치를 다시 묻지 않고 이어 간다. 반복 커서·실제 시간/예산 한계·실패는 중단 사유와 남은 범위를 밝힌다. `human`에서 제외된 요청이 있으면 전체 검토·누락 방지 요청은 `all`도 검토하며, 확인하지 못한 범위는 `complete:true`만으로 완료라고 하지 않는다. 배포 요청은 구현·테스트·배포/설치·실사용 증거를 구분하며 TestFlight는 대상·버전·업로드/처리 상태가 필요하다.
- 스킬 `agentstoz-unfinished-work`는 사이드카 시작 때 `src/agentstozInvocationInstaller.ts`가 각 AI의 skills 폴더에 둔다.
  관리 표식이 있는 우리 파일만 갱신하고, 심볼릭 링크인 SKILL.md나 **폴더**, 폴더가 아닌 같은 이름, 남의 파일이 든 폴더는
  건너뛴다. 사람용 설명은 `docs/control-profile.md`.
- **워크룸 밖 트리거 (2026-10-29)**: 워크룸 버튼은 스킬 이름을 박은 요청을 프로젝트 폴더 세션에 채워서 동작했고, 밖에서는 아무것도
  스킬을 가리키지 않았다. 이제 경로가 셋이다 — ① 스킬 설명(따옴표 YAML·1,024자 이하, **AgentsToZ 등록 프로젝트로 범위를 묶은**
  미처리·미완료 업무/과제·후속 작업·백로그·장기기억 기반 진행 현황·개선 지시·unfinished/pending/outstanding; 일상어 「남은 일」 단독 금지),
  ② invocation 10의 항상 켜진 한 줄(전역 지침 5곳 + `/agentstoz` 스킬·명령), ③ 명시 명령 Claude·Hermes CLI `/agentstoz-unfinished-work`,
  Codex `$agentstoz-unfinished-work`와 워크룸 명령 모음 항목. ⚠️ Claude Code는 사용자 스킬 ~1,000개를 **이름만** 나열하므로 Claude에는
  ②·③만 닿는다. Codex는 큰 저장소의 프로젝트 `AGENTS.md`를 32 KiB에서 자르므로(이 저장소의 프로젝트 블록은 그 뒤) 프로젝트 블록 트리거는
  넣지 않았다 — 장기기억 버전(진행 중인 34) 충돌도 피했다. Hermes Telegram 메뉴·OPS 워크룸 버튼도 그대로다.
- **이름 지정 프로젝트·개선 지시**: 스킬 0단계는 `get_control_profile` → `resolve_target`(돌려받은 ID만, 모호하면 질문) → 현재 프로젝트가
  아니면 `read_reference(role=dev, portId)` 여러 짧은 질의 + 같은 ID의 `recall_user_memory`·`list_user_memory_history`. 한계를 밝힌다
  (질의당 5건 발췌, journal 제외, 이 기기 수집분만, 다른 기기 프로젝트는 명시 요청 때만 OPS 요청). 5단계는 번호 붙인 개선 지시 초안 →
  사람이 고른 뒤에만 같은 프로젝트는 그 세션에서, 다른 프로젝트는 `prepare_agent_launch` → 질문·대기 → 시작/전송, requestId 유지,
  불확실한 결과 자동 재전송 금지, `self:true` 존중.
- **되돌림 방지**: `withAgentsToZInvocation`과 `/agentstoz` 스킬·명령 파일은 `invocation-version`, 미처리 업무 스킬은
  `skill-version`(`UNFINISHED_WORK_SKILL_VERSION`) 표식이 **우리보다 높으면 그대로 둔다.** 예전에는 무조건 교체해서 옛 사이드카(백업 번들,
  옛 체크아웃의 dev api-server)가 새 블록을 v9로 되돌렸다. invocation 10 이전 빌드에는 이 검사가 없어 여전히 한 번 되돌리므로
  검증은 새 설치본으로 한다. **스킬 문구를 바꾸면 `UNFINISHED_WORK_SKILL_VERSION`을, BODY를 바꾸면 `AGENTSTOZ_INVOCATION_VERSION`을 올린다.**
  설치 뒤 세션을 새로 열어야 새 지침·도구가 보인다. 검증: `tests/agentstoz-invocation-installer.test.ts`, `tests/workroom-cli-commands.test.ts`.

## 등록 프로젝트의 외부 세션과 메시지

- Workroom, Codex 앱과 검증된 Paseo 번호를 유지한다. Orca 구조화 채팅은 같은 로컬 런타임이 보고한 워크스페이스와 등록 경로를 대조한다. 기타 관측된 앱·터미널 기록에는 관측 경로를 표시한다. 관측 기록은 라이브 입력 권한이 아니다.
- 설치된 AgentsToZ MCP를 쓰는 앱은 앱 이름과 무관하게 동일한 등록 경로로 들어온다. 로컬 프로필의 첫 조회에서 등록 경로를 확인해 MCP 연결에 번호를 발급하고, 목록에서 `selfSessionNumber`로 자신의 번호를 돌려준다. 앱이 작업 폴더를 넘기지 않으면 MCP의 `managed_session_message` 도구로 프로젝트를 명시적으로 확인한다. 가장 구체적인 등록이 우선하고, 동률 또는 변경된 결속은 추정하지 않는다.
- 앱이 네이티브 대화 키를 제공하지 않으면 번호는 해당 MCP 연결을 식별한다. 새 연결로 이전 받은 메시지를 옮기거나 관측된 행과 암묵적으로 합치지 않는다. 받는 MCP 연결에 메시지를 남길 수 있고, 대화 실행·입력 권한은 각 앱의 기존 경로가 소유한다.
- `managed_session_message`의 `send`는 프로젝트와 세션을 확인해 요청 ID로 중복을 막는다. 받는 MCP 연결만 `inbox`와 `ack`를 사용할 수 있다. 실행 중인 연결의 `wait`는 최대 12초 동안 같은 호출에서 새 메시지를 받는다. `queued`와 `acknowledged`를 구분한다. 앱 통지나 작업 완료를 뜻하지 않는다. 메시지는 승인된 로컬 MCP 프로필 범위에만 저장하고 7일 뒤 만료하며, 브라우저·봇·다른 프로젝트로 노출하지 않는다.
- 작업 폴더의 등록이 불확실하거나 다른 프로젝트로 바뀌면 기존 받은 메시지함을 사용할 수 없다. 메시지 대기가 끝날 때도 현재 연결과 프로젝트를 다시 확인한다. 새 런처는 인증된 일회성 조회에서 확장 목록을 요청한다. 구형 호출은 기존 Workroom·Codex·Paseo 목록을 받는다. 자기 연결 번호 발급과 메시지 작업에는 지속 MCP 연결이 필요하다.
- `managed_session_action`은 등록 프로젝트 ID와 원래 세션 번호를 받아 조회, 지시, 실행 중인 턴의 중단을 처리한다. Workroom PTY, 데스크톱 Control, Orca, Paseo에서 해당 동작을 확인할 수 있을 때만 전달한다. 관측 기록만으로 터미널에 입력하지 않는다. 변경 호출은 UUID로 식별하며 응답이 유실되면 같은 UUID로 영수증을 읽는다. Vooy의 `project_sessions`는 발급 화면에서 한 프로젝트를 명시한 토큰으로만 같은 동작을 제공한다.
  - **다른 앱에 들어가는 쓰기는 `managed_session_followup`과 같은 관문을 지난다(2026-12-05, `src/managedSessionExternalWrite.ts`)** — 로컬 호출과 Vooy 모두. ① 요청 소켓에서 추적한 호출자 앱(모르면 보내지 않음) ② 호출자가 실행 중인 그 앱에는 쓰지 않음 ③ `{configure:false}`(앱 설정을 바꾸지 않음) ④ Orca(채팅·터미널)에는 Control의 Orca 앱 승인(`authorizeLiveOrcaChat`). Vooy의 소켓 상대는 `externalOpsMcp`가 `peer`로 넘긴다. Workroom PTY 쓰기는 앱 입력이 아니라 이 관문 밖이다(기존 자기 세션 거절·준비 확인 그대로).
  - Orca 채팅 지시는 `sendManagedOrcaChat`(문서화된 `orca_session_id:<id>` 위치 인자)로 보내고, 기록을 남기는 런타임(`canFollowUp`)에서만 허용한다. ⚠️ `orca agent send --retry-request`는 Orca가 **이미 출력한** 요청 ID의 재생 전용이다 — 새 전송에 붙이면 아무것도 보내지 않는다(Orca CLI `specs/agent-conversations.js`·`agents/agent-send-wait.js`, 2026-12-05 확인).
- **한 AI 대화에는 번호가 둘이다 (1.135.0, 2026-12-06)** — ① **대화 번호**: 그 앱 대화 자체의 행(Workroom·Paseo·Orca·Codex 앱). 그 행의 `sendTool`로만
  입력한다(followup은 사람 지시·Control 승인, Paseo는 유휴일 때만). ② **AI 메시지함 번호**: 그 대화가 띄운 AgentsToZ MCP 연결의 `surface:"mcp"` 행이고
  `selfSessionNumber`가 이것이다. 메시지함으로 보낸 것은 큐에 쌓일 뿐 대화를 깨우지 않는다(받는 AI가 inbox를 볼 때 읽힌다). 둘을 잇는 정보는 없다 —
  MCP가 자기 대화 키를 보내 호스트가 검증하는 2단계는 미뤘다. 실측(2026-12-06): Paseo 대화가 자기 번호로 메시지함 번호를 알려 줘, 리더가 그 번호로
  대화에 일을 맡기려다 실패했다. 그래서 managed_sessions **목록에만** `selfSessionNumberNote`(영문, AI용)를 붙인다 — 메시지 bind·inbox·wait 응답에는
  붙이지 않는다(폴링마다 반복하지 않는다). 사람용 문구는 「대화 번호」·「AI 메시지함 번호」(헬프데스크 `dev-external-session-number`).
- **연결 식별 이전 MCP (`connection.identified:false`)** — 인스턴스 헤더(`X-AgentsToZ-Session-Instance`)도 discovery 헤더도 없는 로컬 프로필 호출은
  1.130.0 이전 MCP 바이너리다. 메시지함 행을 못 보고 `managed_session_message`도 없다. 그런 호출의 managed_sessions 목록과 NOT_FOUND에
  `connection:{identified:false, note}`를 붙여 새 대화나 AI 세션 다시 시작을 요청한다(MCP 도구 목록은 대화 시작 때 고정된다). 형식이 틀린 인스턴스 헤더는
  옛 클라이언트로 보지 않는다. ⚠️ `get_control_profile`의 `thisDevice.contract`는 **앱의** 계약이지 그 대화의 도구 목록 버전이 아니다(실측: 앱 1.130.0인데
  리더 MCP 프로세스는 1.126.0이었다).
- **NOT_FOUND가 메시지함 번호를 알려 준다** — 찾지 못한 번호가 살아 있는 MCP 연결의 메시지함이면(`ManagedMcpSessions.entries()` × `managedSessionNumber`)
  코드·상태(`AGENTSTOZ_MANAGED_SESSION_NOT_FOUND`/404)는 그대로 두고 `numberKind:'ai-tool-inbox'`·`inboxTitle`(클라이언트 이름, 없으면 프로젝트 이름),
  다른 프로젝트면 `inboxProjectId`·`inboxProjectName`을 싣는다. 옛 연결이면 문구는 「다시 시작」을 먼저 말한다. 런처 UUID·작업 폴더·홈 경로는 싣지 않는다.
  다른 프로젝트 이름을 알려 주는 것은 이 action이 로컬 프로필 호출 전용이라 둔 예외다. 번호는 권한이 아니다 — followup·action 같은 변경은 그대로 거절한다.
  메시지함 번호는 메모리에만 있다(24시간, 저장하지 않는다 — 소유자 결정).

## 팀 작전(workroom-team) — 어느 AI든 리더, 팀원은 각자 워크트리 (2026-10-25)

**2026-10-27 변경**: 팀원 고정 effort는 모델별 실제 선택값을 사용한다. 상세 범위와 agy 모델 변형의 일치 검증은 `docs/claude/workroom.md` 「팀원 고정 에포트 모델별 선택」이 아래 기존 설명보다 우선한다. 팀 자동 에포트는 이전처럼 high 상한이다(2026-12-12부터 워크룸 안 팀원은 이 Mac의 「더 올리기」를 따른다 — 바깥 팀원·원격 팀은 그대로 high 상한, `workroom.md` 「더 올리기」). Orca의 Claude에 한해 모델과 에포트를 실행 인자로 요청할 수 있으며 실제 적용은 별도 확인 전까지 미확인이다.
**2026-10-28 변경**: Codex 카탈로그를 Codex 모델 메타데이터로 다시 맞췄고(기본 모델 `gpt-6.1-terra` 포함), 카탈로그 밖 Codex 모델·Hermes·Haiku는 고정 단계를
내지 않으며 Hermes는 공급자별 단계를 쓴다(`workroom.md` 「증거 재동기화와 표면별 차이」). 아래 「xhigh/max는 받지 않는다」·「low/medium/high 에포트」 문장은 그 이전 기록이다.

한 작업을 여러 AI(Codex·Claude·Hermes·agy)에 나눠 맡기고 리더가 취합한다. 로컬 MCP에 연결된 AI가 같은 팀 엔진을 호출하며,
호출자 워크룸이 확인되면 그 세션을 리더로 결속한다. UI 입구는 둘: 워크룸 입력창 머리의 「팀 작전」(`WorkroomTeamBuilder`, Mac만)과 업무 스레드 새 작업의
「팀 작전」(그 스레드의 「작업 AI」가 리더). 둘 다 **지시문을 입력칸에 채우기만** 하고 보내지 않는다. 지시문 머리
`[AgentsToZ 팀 작전 · 리더]`와 `agentstoz-team` 스킬(`src/agentstozTeamSkill.ts`, 네 AI 전역 설치 — invocation 9부터)이 순서를 준다.

- **호스트가 맡는 것만 호스트에**(`src/workroomTeam.ts` 장부·규칙, `src/workroomTeamHost.ts` Git·PTY): 같은 기준 커밋 — **리더 워크룸이 같은 저장소의
  연결 워크트리에서 돌면 그 체크아웃의 HEAD**(예전처럼 주 HEAD로 잡으면 리더가 자기 브랜치에 커밋한 것을 팀원이 못 봤다). 워크룸 밖 리더는
  `baseCheckout` → MCP 연결의 시작 폴더 → 주 체크아웃 순서다(1.135.0, 아래 「리더의 기준 체크아웃과 질문 대기」).
  미커밋 검사도 그 기준 체크아웃에서 한다. 다른 저장소(OPS 등)의 리더 워크룸은 기준이 되지 않는다.
  ⚠️ **기준 체크아웃은 「병합했는가」의 기준이기도 하다**(1.55.0, 2026-10-25): `read_team`의 `git.merged`와 `close_team`의 `git branch -d`를
  주 체크아웃 HEAD로 판정하면, 연결 워크트리에서 일하는 리더가 **자기 체크아웃에 제대로 병합한 뒤에도** `merged:false`·`kept-unmerged`를 받아
  팀 브랜치가 계속 쌓였다(실측: 주 체크아웃에서 `merge-base --is-ancestor`=no, `git branch -d`=「not fully merged」). 두 질문 모두
  `TeamGitScope{primaryPath, baseCheckout}`를 받아 **기준 체크아웃에서** 묻는다(그 워크트리가 사라졌으면 주 체크아웃으로 폴백).
  워크트리 추가·제거는 그대로 주 체크아웃에서 한다.
  기본 팀원 워크트리는 `<주 워크트리>/worktrees/team-<6hex>-<이름>` + 브랜치 `team/<6hex>/<이름>`이다. `orca-worktree`는 아래 「팀 실행 위치·영수증」의
  Orca 관리 체크아웃 경로·브랜치를 기록한다. 내부 팀원은 호스트가 쓴 지시문으로 워크룸을 시작하고, 외부 팀원은 선택한 실행 위치를 유지한다.
  **병합은 리더가 셸로** 한다(충돌 해결은 AI가 버튼보다 낫다). 아무것도 push하지 않는다.
- **기본 도구**: `create_team`(1–6명, 팀원별 지원 옵션은 아래 공통 계약) · `read_team`(teamId 또는 portId 최근 10개) ·
  `wait_team`(until any/all, **`afterCursor`에는 마지막 응답의 `settledCursor`**를 그대로 전달한다. 다른 조회자가 같은 settled 수를
  받아도 내 커서가 이동하지 않으며, 앱 재시작 전 커서는 현재 뷰를 즉시 반환해 새 기준을 준다. 기존 `afterSettled`는 호환용이며
  여러 조회자의 같은 count를 구별하지 못한다. 둘 다 빼면 「지금부터」 기다린다) · `report_team_task`(팀원 전용) · `close_team`. 모두 action `workroom-team` 하나로
  간다(`team.op`). `team_member`(read/send/reveal)·`confirm_team_member`도 같은 엔진을 쓴다. 로컬 MCP 전용(`Origin`이 있으면 403).
  옛 앱은 이 action을 모른다 → MCP 서버가 `AGENTSTOZ_USE_HOST_OUTDATED`로 바꾼다.
- **정확히 한 번**: create requestId → 장부(`workroom-teams.v1.json`, 앱 데이터, 0600·원자적 쓰기, 닫힌 팀부터 40개 유지)가 같은 팀을
  재생하고 팀원을 다시 시작하지 않는다. 다른 요청에 같은 ID는 409. 팀은 **부작용 전에** 기록되고, 팀원마다 **체크아웃 생성 직후·시작 전에**
  워크트리 경로와 `targetId`가 한 번 더 기록된다(1.55.0) — 그 사이에 죽으면 디스크에는 워크트리가 있는데 장부에는 `targetId:null`만 남아
  정리가 그것을 `missing`으로 보고 영구히 남겼다(PTY는 `detached`라 팀원 CLI까지 살아남을 수 있다). 시작 실패한 팀원은 `failed`로 남고
  자동 재시도하지 않는다. 자리를 만들려고 **버린 닫힌 팀의 requestId는 묘비**(`retiredRequestIds`, 400개)로 남아 재시도가 두 번째 팀을
  만들지 못하게 `WORKROOM_TEAM_REQUEST_ID_RETIRED`로 거절된다(옛 빌드는 `teams`만 읽어 이 키를 무시한다).
- **커밋 안 된 추적 변경이 있으면 거절**(`WORKROOM_TEAM_SOURCE_DIRTY`) — 팀원이 리더의 미커밋 코드를 못 보는데도 본다고 착각하게
  하지 않는다. 미추적 파일은 허용하고 개수만 알린다(`untracked`). `worktrees/`·`.claude/worktrees/`는 변경으로 세지 않는다.
  AgentsToZ가 쓴 것으로 바이트가 증명되는 변경도 세지 않는다(1.135.0, 아래 「팀 작전 — 앱이 쓴 변경」).
- **팀원 상태는 볼 수 있는 것만 말한다**(1.55.0): `starting`·`working` 외에 `exited`(워크룸이 보고 없이 끝났다)와
  `unknown`(앱 재시작 등으로 **현재 실행을 관측할 수 없음** — 브랜치·워크트리로 확인할 것)이 있다. 예전에는 세션이 사라져도 `working`으로
  남아 있고 `wait(until:'all')`이 「전원 완료」를 즉시 돌려줘, 아무도 보고하지 않았는데 끝난 것처럼 보였다. 둘 다 settled로 센다.
  (팀 상태 패널을 그리는 쪽은 이 두 값을 함께 다룬다.)
- **보고는 장부 직렬화 뒤에 서지 않는다**(1.55.0): `report`는 읽기~쓰기 사이에 `await`가 없어 원자적이므로 `#serial` 밖에 둔다. 예전에는
  팀원 6명을 띄우는 `create`(최대 180초) 뒤에 큐에 서서, 먼저 끝난 팀원의 보고가 MCP 기본 20초 타임아웃에 끊기면서 호스트는 나중에 반영하는
  미확정 변경이 됐다. 보고 쪽 MCP 타임아웃도 60초로 둔다.
- **보고 권한은 힌트 기반**: 호출자 워크룸(`workroomCaller.ts`)이 **다른 팀원 세션**이면 `WORKROOM_TEAM_REPORT_DENIED`, 팀원 세션이
  `close_team`을 부르면 `WORKROOM_TEAM_CLOSE_DENIED`. 호출자를 모르면(외부 CLI) 허용 — 권한 판단이 아니라 실수 방지다.
  생성 시 실제 리더의 target이 주어지면 장부의 선택 필드 `leader.targetId`로 보존한다. 리더의 「다시 시작」도 그 target의 검증된
  `resumeFrom` 계보에서만 현재 sessionId로 갱신하며 팀 화면·팀원 조회/지시·수동 확인/보고가 이어진다. target 근거가 없는 옛 장부나
  앱 재시작 뒤 임의로 연 세션을 리더로 바꾸지 않는다. 이 추적은 기존 caller 힌트의 거절 경계를 유지하며 새 실행 권한을 부여하지 않는다.
- **내부 팀원 정리는 잃지 않는다**: 실행 중 팀원 워크룸 종료 → 깨끗한 워크트리만 `git worktree remove`(no `--force`, 잠금 아래) →
  `git branch -d`(**기준 체크아웃** HEAD에 병합된 것만). 미커밋 워크트리는 `kept-dirty`(그 브랜치도 유지), 미병합 브랜치는 `kept-unmerged`.
  정리는 **장부가 기억하는 것이 아니라 워크트리 실존**을 따른다(1.55.0): `targetId`가 없어도 `worktreePath`로 제거를 시도하고,
  장부에 기록된 세션과 검증된 `resumeFrom` 계보만 끝낸다. `sessionId`가 없거나, 같은 작업 폴더에 다른 실행 중 워크룸이 있으면
  그 세션·폴더·브랜치를 보존하고 팀을 `active`로 남긴다. 사람이 그 워크룸을 닫은 뒤 다시 정리한다. 같은 target만으로 팀 소유라 추정하지 않는다.
  계보는 프로세스 내에서만 유지하며 앱 재시작 뒤 임의로 다시 연 세션을 팀원에 결속하지 않는다.
  내부 `team_member read`의 출력 cursor는 세션에 결속된다. 받은 문자열을 그대로 다음 조회에 돌려주면 검증된 재개 계보에서만
  새 세션의 출력 처음부터 읽는다. 다른 세션의 cursor는 거절하며, 구형 숫자 cursor는 현재 세션 안에서만 셈한다.
  팀원별로 **예외를 가둔다**: 한 명의 `worktree remove` 실패(잠금·`index.lock`)가 나머지 정리를 취소하고 500으로 끝나던 것을 멈추고,
  그 팀원만 `worktree:'kept-error'`·`branch:'kept-error'`·`error`로 보고한 뒤 **팀은 `active`로 남겨** 다시 정리할 수 있게 한다.
  ⚠️ **호스트가 복사해 넣은 설정은 팀원의 작업이 아니다**(2026-10-24, 실제 에이전트 실측): `seedWorktreeLocalConfig`가 `.claude/`와
  루트 `.env*`를 새 워크트리에 복사하는데, 프로젝트가 그것을 무시하지 않으면 `?? .claude/`로 보여 **모든 팀원이 `kept-dirty`** 가 됐다.
  `removeWorktree`는 미추적 항목이 **전부** 그 복사 대상(`SEEDED`)이고 주 체크아웃과 **바이트 단위로 같을 때만**(`sameAsPrimary`,
  심볼릭 링크·새 파일·고친 파일이면 다름) 그것을 지우고 일반 `worktree remove`를 한다. 하나라도 다르면 통째로 `kept-dirty`.
- **내부 워크룸 모델 지정**(`aiTerminalLaunchArgs.ts` `launchModelArgs`): Claude `--model`, Codex `-m`, Hermes `chat -m`(+`--provider`), agy `--model`.
  호스트 전용 옵션(`perform(..., {launchModel})`)이라 원격 요청으로는 못 준다. 「다시 시작」은 같은 모델을 유지한다. Codex 에포트는
  **앱이 고른 `-m` 모델을 카탈로그로 증명한다**(`codexEffortModel({launchModel})` — config의 `model`은 그때 보지 않고, 공급자·프로필·
  카탈로그·base URL 검사는 그대로). 카탈로그 밖 모델은 증명 불가 → 에포트 플래그 없음. 사람이 친 다른 `-m` 실행 인자는 여전히 증명 불가다.
- **내부 워크룸 팀원 에포트**(2026-10-25 사용자 결정: 「세부모델을 선택할수있어야하고, 에포트도 선택할수있어야하고, 팀원들의 에포트 자동변경적용이
  디폴트이고 필요시 특정에포트 고정」): `effort` 없음 = **자동** — 이 Mac의 에포트 자동이 **팀원 자기 작업(task)** 으로 정한다. 팀원 지시문
  전체(brief)로 판정하면 공통 규칙에 든 「충돌」·「보안」 같은 말 때문에 모든 팀원이 high가 됐다(`launchEffort:{requestText}`).
  `low`/`medium`/`high` = **고정**(`launchEffort:{pinned}`): 이 Mac의 자동 설정이 꺼짐·권고만이어도 적용하고(사람이 명시한 선택), 실행 중 자동
  조정(`#adjustEffort`)·advice·「다시 시작」 재판정이 손대지 않는다(`previous.pinned`로 이어짐). ~~xhigh/max는 받지 않는다~~ — 2026-10-27부터 모델이
  제공하는 xhigh·max·ultra도 고정할 수 있다(자동만 high 상한, `teamEffortCatalog.ts` — 워크룸 안 팀원의 자동은 2026-12-12부터 「더 올리기」를 따른다).
  agy는 에포트가 모델 이름에 있어 `effort`를 거절한다. `pinned`는 **호스트 전용** — 기록(`workroomEffortRecord`)에서 빼고, 화면은 「tier 없는
  level」을 「에포트 고정 · 높음」으로 읽는다(휴대폰 정규화기가 모르는 키를 거절하므로 키를 더하지 않았다). `launchEffort`는 이 Mac의 새 시작에만
  (원격·`resumeFrom`·제한 실행·기록 재개면 거절).
- **구성기**(`WorkroomTeamBuilder`): 팀원마다 AI · 모델 목록(`TEAM_MODEL_CHOICES` — 설치된 CLI에서 읽은 2026-10-25 목록, 맨 앞 「기본 모델」,
  맨 뒤 「직접 입력…」이 이름·Hermes provider 칸을 연다) · 에포트(「에포트 자동」 기본, 「고정 · 낮음/보통/높음」, agy는 「모델에 포함」 비활성).
  AI를 바꾸면 그 AI의 기본값으로 돌아간다. 좁은 구성기(컨테이너 420px 이하)는 에포트를 AI 아래 줄로 내린다 — 한 줄에 셋을 두면 WebKit이
  모델 목록을 2px로 줄였다(실측).
- **검토 담당**(1.56.0, 2026-10-25 — 사용자 요청 「바보도 쉽게 엄청난 기능을」): `create_team` 팀원의 `role:"reviewer"`(없으면 작업 팀원).
  검토 담당은 **읽기 전용**이다 — 호스트가 쓰는 지시문(`reviewerBrief`)이 파일 수정·커밋·병합·push를 금하고, 작업 팀원이 있으면
  `wait_team(afterCursor)`로 그 보고를 기다려 브랜치마다 `git log/diff <기준>...<브랜치>`로 읽게 한다(「보고는 증거가 아니다」 — 검사를 직접
  돌려 볼 때만 `git checkout --detach`, 끝나면 기준으로 돌아온다). 작업 팀원이 없으면 그 task가 정한 범위를 기준 커밋의 기록에서 읽는다.
  결과는 `report_team_task` 한 번(심각도 순 발견 사항·위치·근거·돌린 검사). 작업 팀원의 지시문에는 「검토 담당(m2)이 이 브랜치를 읽습니다」가
  붙고, 리더 지시문은 3단계에 role 넣는 법을, 5단계에 「검토 담당의 보고를 받은 뒤 병합」을 더한다. 역할은 요청의 일부라 재시도 지문에 든다.
  ⚠️ 읽기 전용은 **지시로 지키는 규칙**이다 — 워크트리는 다른 팀원과 같다(호스트가 쓰기를 막지 않는다). 정리 규칙도 같아서, 검토 담당이 실수로
  커밋했으면 `kept-unmerged`로 남는다. 구성기는 팀원 줄마다 「작업/검토」 선택과 **빠른 구성** 세 단추(나눠서 구현 · 구현 + 검토 · 교차 검토 —
  리더가 아닌 AI들로 채우고 작업은 비운다)를 둔다. 팀 현황은 검토 담당 이름 옆에 「검토」 꼬리표를 붙인다.
- **열린 세션 합류**(1.57.0 · 가드 보강 1.59.0, 2026-10-25 — 로드맵 ④): `create_team` 팀원의 `sessionId` = 이 Mac에서 이미 열린 워크룸. 새 워크트리·워크룸 없이
  호스트가 그 세션에 팀원 지시문을 **한 번** 입력한다(`instruct` = `submitHostInstruction`, 영수증 네임스페이스 `workroom-team`, 요청 ID
  `team-<teamId>-<memberId>`). `written`이 아니면 그 팀원은 `failed` + 「다시 입력하지 않습니다」 — 미확정 결과는 자동 재전송하지 않는다(절대 규칙).
  같은 create의 재시도는 장부를 재생할 뿐 다시 입력하지 않는다. **부작용 전에 전부 검사**(`attachable`, 실패는 `WORKROOM_TEAM_ATTACH_REFUSED`
  409 — 팀도 워크트리도 남지 않는다): 이 Mac에서 실행 중, agent 일치, 리더 자신 아님, **다른 진행 중 팀의 팀원 아님**(1.59.0 — 상태와
  무관하다. `blocked`는 그 리더의 답을 기다리는 중이고 `reported`도 아직 그 팀 것이니, 거절 메시지가 먼저 close할 팀 ID를 말한다),
  **같은 저장소**(그 세션 체크아웃의 주 워크트리 = 팀의 주 워크트리), 작업 팀원이면 **자기 연결 워크트리**(주 체크아웃·리더 체크아웃이면
  검토 담당만 — 그곳에 커밋하면 리더의 브랜치가 된다)이고 브랜치 위(detached 아님).
  ⚠️ 판정 기준은 **그 세션의 체크아웃 루트**(`rev-parse --show-toplevel`)다 — 등록 폴더가 아니다(1.59.0). 저장소 하위 폴더로 등록된
  프로젝트의 세션은 등록 폴더만 비교하면 「자기 워크트리」로 보여, 작업 팀원이 리더가 병합할 브랜치(main 등)에 직접 커밋할 수 있었다.
  `attachable`의 `cwd`도 그 루트이고, 팀원의 `worktreePath`·지시문도 루트를 가리킨다.
  ⚠️ **체크아웃 하나에 작업 팀원 하나**(1.59.0): 같은 워크트리의 세션 둘(워크룸 「새 작업」이 한 대상에 두 번째 세션을 연다)이 모두
  작업 팀원이 되면 한 작업 트리·한 브랜치에 두 AI가 커밋한다. 작업 팀원이 끼면 거절하고(검토 담당끼리는 같은 체크아웃을 공유해도 된다),
  팀원 둘이 같은 브랜치(또는 기준 브랜치)에 앉는 구성도 거절한다.
  ⚠️ **리더 워크룸에서만**(1.59.0): 호스트가 어느 워크룸이 리더인지 확인하지 못한 create(호출자 hint 없음)는 `sessionId` 합류를 거절한다 —
  그렇지 않으면 「리더 자신 아님」이 아무것도 막지 못해 리더가 자기 세션에 지시문을 넣을 수 있다. 새 워크룸만으로 만드는 팀은 그대로 된다.
  `sessionId` 형식은 터미널 자체의 규칙(`^[A-Za-z0-9_-]{8,160}$`, `TEAM_SESSION_ID` 한 곳)이라 제출 도중에 거절되지 않는다(팀 현황도 같은 규칙).
  작업 팀원은 그 워크트리의 브랜치에서 일하고, 브랜치가 기준 커밋을
  포함하지 않으면 지시문이 먼저 `git merge <기준>`을 시킨다(`behindBase`). 합류한 검토 담당은 브랜치가 없고(`branch:''`, git 요약 없음)
  지시문이 `git checkout`을 금한다 — 그 체크아웃은 사람(또는 리더)의 것이다. 장부의 `attached:true` 팀원은 `close_team`이 세션을 끝내지도,
  워크트리를 지우지도, 브랜치를 지우지도 않는다(outcome `kept`). 모델·에포트·계정·권한·실행 위치는 그 세션 그대로라 새 실행 옵션을 같이 주면 거절한다.
  구성기: AI 목록 아래 「열린 세션」 묶음(리더 프로젝트의 다른 실행 중 세션 — `projectTargetId`로 주 체크아웃과 워크트리를 한 프로젝트로 본다,
  워크트리 세션만 「작업」 가능). 팀 현황은 「열린 세션」 꼬리표와 「세션 설정 그대로」를 보인다.
- **팀 현황**(2026-10-25, `WorkroomTeamStatus` · `src/workroomTeamPanel.ts`): 리더·팀원 워크룸의 터미널 위 띠. 팀원마다 AI · 모델 · 에포트,
  상태(시작 중/작업 중/보고함/막힘/시작 실패/정리됨/**끝남 · 보고 없음** — 장부의 `exited`, 보고 없이 세션이 끝난 팀원/
  **확인 불가 · 앱 재시작 전** — `unknown`), 마지막 출력, 보고 요약, 커밋·병합,
  「열기」(이 워크룸 목록에 있는 세션만). 팀원은 「나는 m2-…」와 「리더 열기」를 본다. 외부 팀원은 실행 위치·전달 상태·수동 확인 출처를 보이고,
  리더에게 지시문 복사·시작/전달 확인·옮긴 보고 동작을 제공한다. 이 동작은 실행·전송·종료를 대신하지 않는다. 병합·정리는 여전히 리더가 한다.
  경로 `POST /api/agent-runtime/workroom-teams`(`{sessionId, git?}`, 관리 경로 — Rust 허용 목록·TS 가드·capability 검사에 있다): 그 세션이
  리더거나 팀원인 팀을 진행 중 먼저·최근 순 3개, **로컬 경로(`primaryPath`·`worktreePath`·`baseCheckout`)·targetId 없이** 준다.
  ⚠️ **폴링은 Git을 돌리지 않는다**: `view(team, {git:false})`가 팀원당 git 4번을 건너뛴다. 화면은 진행 중 팀이 있으면 5초, 없으면 15초마다
  묻고(나중에 만든 팀도 나타나게), 상태·보고가 바뀐 그때와 열 때·새로 고침만 `git:true`로 다시 읽는다. 창이 숨으면 쉰다. 원격·다른 Mac
  세션은 이 Mac의 장부에 없으므로 띄우지 않는다. 검증: `tests/workroom-team-panel.test.ts`(요청 형식·역할·경로 제거·git 없는 폴링·순서·정규화),
  `bun tests/workroom-team-status-ui.mjs`(Chromium/WebKit, 구성기 검사가 함께 돈다 — 매니페스트가 96개 상한).
- **내부 팀원 워크룸은 워크트리 대상**(`rwt_` = `deriveAgentRuntimeWorktreeTargetId(projectId, realpath)`)이라 기존 list/read/send/wait/close가
  그대로 몬다(`projectTargetId` 필터). 의존성은 워크트리마다 따로다 — 지시문이 팀원에게 설치를 맡긴다(호스트는 설치하지 않는다).
- ⚠️ MCP instructions 2,000자 예산: `TEAM_BRIEF`(「팀 작전: create_team → wait_team → merge → close_team.」)가 1,940자에서 끝나고
  기존 별칭 문구가 1,986자다. 더 길게 쓰면 `아젠투지오피에스` 가드가 깨진다(실측). 자세한 순서는 스킬과 도구 설명에 둔다.
- 검증: `tests/workroom-team.test.ts`(요청·재생·거절·보고·대기 커서·정리 규칙·시작 전 장부 기록·정리 예외 격리·`exited`/`unknown`·
  create 중 보고·묘비, 가짜 호스트), `tests/workroom-team-host.test.ts`
  (실제 Git: 같은 기준 워크트리·**리더 워크트리에서 병합하면 `merged:true`이고 close가 그 브랜치를 지운다**·장부에 없는 워크트리와 워크룸 정리·
  병합 후 정리·미커밋 보존·더러운 주 트리 거절·MCP 매핑), `tests/workroom-team-e2e.test.ts`(실제 API·MCP 서버·PTY의
  가짜 CLI: 워크트리 cwd·모델 플래그·지시문·재생·커밋·다른 팀원 행세 거절·팀원 보고·대기·병합·정리), `bun tests/workroom-team-builder-ui.mjs`
  (Chromium/WebKit 구성기). 복사된 설정 정리는 `workroom-team-host.test.ts`가 실제처럼 `.claude/`·`.env`를 복사해 본다 — 예전 실제 Git
  검사는 `seedConfig`를 빈 함수로 둬서 위 결함을 놓쳤다.
- **실제 에이전트 실측**(2026-10-24, v1235, QA 프로젝트): Claude 리더 + Codex·Hermes 팀원으로 생성→대기→검토→병합→검사→정리가 끝까지 돌았다.
  리더는 보고하지 않은 팀원의 화면을 읽고 diff로 확인했고, 설정 안 된 테스터를 통과로 세지 않았다. 남은 마찰:
  ① **bypass 없이 연 워크룸은 승인을 묻는다** — 리더의 MCP 호출·셸마다, Codex 팀원(`--sandbox workspace-write`)은 `.git`이 보호돼
  **커밋마다**. 팀원 권한은 리더에게서 물려받지 않는다(호출자 힌트는 권한이 아니다). 당시 미구현이던 팀원별 bypass 선택은 아래 공통 계약에 추가됐다.
  ② **Hermes는 앱 업데이트 뒤 팀 도구를 못 본다** — `hermes chat`은 오래 사는 Hermes 데스크톱 백엔드의 MCP를 쓰므로, 그 백엔드를
  다시 시작하기 전까지 옛 도구 목록(팀 도구 없음)이다. 그 팀원은 보고 대신 화면에 결과를 적었다. 앱이 Hermes를 대신 재시작하지 않는다.

### 팀 작전 — 리더의 기준 체크아웃과 질문 대기 (1.135.0, 2026-12-06)

워크룸 밖 리더(Orca 채팅·Paseo·터미널 Claude Code 등)는 예전에 언제나 **주 체크아웃**에서 팀을 시작했다. 리더가 연결 워크트리에서 일하고 병합해도
미커밋 검사·팀원 기준 커밋·`merged`·`git branch -d`가 모두 주 체크아웃을 봤다. 실측(2026-12-06): 주 체크아웃이 9일 묵은 main이라 팀원이 옛 코드에서
시작할 뻔했고, 거기 남은 앱 생성 파일 변경 때문에 `WORKROOM_TEAM_SOURCE_DIRTY`로 거절됐다(리더 자신의 체크아웃은 깨끗했다).

- **기준 체크아웃 순서**(`WorkroomTeamHost.primary`): ① 호출자 워크룸의 체크아웃(같은 저장소일 때) ② `create_team`의 `baseCheckout` — 앞뒤 공백 없는
  절대 경로이고 `rev-parse --show-toplevel`의 주 체크아웃이 같은 저장소여야 한다(아니면 `WORKROOM_TEAM_BASE_CHECKOUT_INVALID`, `reason:'not-this-repository'`).
  워크룸 리더가 자기 체크아웃과 다른 값을 주면 같은 코드(`differs-from-workroom`)로 거절한다. 다른 저장소(OPS)의 워크룸은 검증된 `baseCheckout`을 받는다.
  ③ MCP 연결의 시작 폴더(`X-AgentsToZ-Session-Cwd` — MCP 프로세스의 `process.cwd()`라 **대화 중 `cd`·EnterWorktree를 따라가지 않는다**; 이 저장소의
  체크아웃이 아니면 조용히 다음으로) ④ 주 체크아웃.
- 응답 최상위의 `baseSource`(`workroom|explicit|connection|primary`)와 `base{checkout, branch, commit(12자)}`가 실제 기준을 말한다. Team/TeamView에는
  필드를 더하지 않았다(장부·휴대폰 DTO 불변). 같은 requestId 재생은 기준을 다시 읽어 `base`를 주고, 지금 기준이 장부와 같을 때만 `baseSource`를 붙인다.
  `baseCheckout`은 요청 지문에 들어간다(빠진 요청의 지문은 예전 그대로).
- 원격(Teams·guard) 생성은 이 순서를 쓰지 않는다: `baseCheckout`이 오면 거절하고, 응답에 `base`·`baseSource`를 싣지 않는다.
- 팀원 지시문의 「(리더의 <브랜치>)」는 장부에서 판단한다 — 외부 앱 리더가 주 체크아웃에서 시작했을 때만 「리더의」를 뗀다.
- 스킬: 워크룸 밖 리더는 병합할 체크아웃을 `baseCheckout`으로 넘긴다. 그 필드가 없는 옛 도구(1.130–1.134)도 시작 폴더는 보내므로 호스트는 ③을 쓴다 —
  그래서 비교 대상은 주 체크아웃이 아니라 **그 AI 앱을 시작한 폴더(이 저장소의 체크아웃일 때), 아니면 주 체크아웃**이다(1.130 이전 연결은 폴더를 보내지
  않아 늘 주 체크아웃). 그 브랜치·HEAD가 병합할 곳과 다르면 팀을 만들지 않거나, 병합할 체크아웃에서 리더 대화를 새로 연다(리뷰 TF3).
  만든 뒤 `base`가 병합할 곳이 아니면 즉시 `close_team`.
- **스킬 범위(호스트 변경 없음)**: orca-worktree 팀원의 `team_member keys`와 열린 세션(sessionId) 합류는 워크룸 리더만 된다 — 외부 앱 리더는 화면을
  설명하고 사람에게 묻는다. 워크룸 팀원의 승인 화면은 어느 리더든 `send_workroom_keys`로 답한다. 열린 Paseo·Orca·앱 대화는 팀원으로 넣지 않고,
  리더를 MCP 연결에 묶지도 않았다(소유자 결정). 워크트리 한도 문구(`linked + members >= limits.hardLimit`)는 그대로 둔다.
- 도구가 없으면: 그 대화가 그 도구보다 먼저 시작된 것이다(도구 목록은 대화 시작 때 고정) — 새 대화. `AGENTSTOZ_USE_HOST_OUTDATED`일 때만 앱 업데이트.
  셸·터미널 직접 입력·컴퓨터 유즈로 대신하지 않는다.
- **질문 대기**: `wait_team`은 열린 팀원 질문이 바뀌면 `reason:"question"`으로 깨어난다. 예전에는 `afterQuestionCursor` 없이 부르면 커서가 `''`이라 질문이
  열려 있는 동안 **매번 즉시** 돌아왔고, MCP 스키마에 그 필드가 없어 리더가 최대 30분 헛돌았다. 지금 기본값은
  `afterQuestionCursor ?? 그 팀의 마지막 wait 응답이 준 questionCursor ?? (열린 질문이 있으면 '' 아니면 현재 커서)`. 그 기억(`#questionHanded`)은
  **wait가 답할 때만** 바꾼다 — `read_team`(다른 클라이언트 포함)이 바꾸면 리더가 깨기 전에 새 질문을 삼킨다. 커서 없는 waiter 둘은 서로의 깨움을
  가져갈 수 있다(옛 `afterSettled`와 같은 한계). `wait_team` 스키마가 `afterQuestionCursor`(`^[0-9a-f]{64}$`)를 받는다.

### 팀 작전 — 앱이 쓴 변경 (1.135.0, 2026-12-06)

앱은 기준 체크아웃에 계속 파일을 다시 쓴다(공통 응답 규칙·장기기억 블록, 생성 스킬, 훅 행, 테스터 러너). 사람이 만든 변경이 아닌데도 팀이
`WORKROOM_TEAM_SOURCE_DIRTY`로 막혔다. 이제 **바이트로 증명되는 것만** 세지 않는다(`src/appGeneratedChanges.ts`, 순수 함수 — 호스트가 HEAD 블롭과
작업 사본을 읽어 넘긴다). 나머지는 그대로 거절한다(fail closed).

| 묶음 | 경로 | 앱 것으로 보는 조건 | 어긋났을 때 처방 |
|---|---|---|---|
| 통째로 쓰는 파일 | `.agents`·`.claude`의 `skills/{project-memory,remember-session,agentstoz-mentions}/SKILL.md`, `.agents/rules/agentstoz-output-style.md`, `.agent-memory/activity-hook.sh`·`.ps1`·`recovery-hook.py` | 작업 사본 = 이 빌드가 지금 쓰는 바이트(`generatedProjectAdapterFiles` — `ensureAdapters`가 같은 맵으로 쓴다) | 세션 기억하기 한 번 |
| 테스터 러너 | `scripts/agentstoz-maintainer.py` | 작업 사본 = **앱 번들의** 러너 바이트. dev 사이드카(번들 아님)는 러너를 면제하지 않는다 | 테스터 갱신 |
| 테스터 메타 | `.agentstoz/tester-agent.json` | `schemaVersion` 1이고 러너 관리 키(templateVersion·instructionVersion·minimumRunnerVersion·managedRunnerHash·scenarioPack·personaPack)만 다름 | 테스터 갱신 |
| 마커 블록 파일 | `CLAUDE.md`·`AGENTS.md`·`GEMINI.md`·`.agentstoz/MAINTAINER.md`·`.agent/rules/agentstoz-test.md`·`.agents`/`.claude`의 `skills/agentstoz-test/SKILL.md` | 양쪽 UTF-8·마커 정상이고, 다섯 가족(shared-output-style·project-memory·tester·mentions·common-memory) 블록을 모두 잘라낸 나머지가 같음 | 블록 밖 변경 → 사람에게 확인 |
| 훅 JSON | `.claude/settings.json`·`.codex/hooks.json`·`.agents/hooks.json` | HEAD에서는 마커가 있는 행을, 작업 사본에서는 이 빌드가 쓰는 정확한 행(`{hooks:[{type:'command',command,timeout}]}` 한 항목)만 지운 뒤 같음. agy PreInvocation 행은 작업 사본에서 지우지 않는다 | 행이 이 빌드와 다름 → 세션 기억하기, 다른 키 변경 → 사람 |

- **블록 안의 편집도 앱 것으로 센다**(소유자 결정 — 다음 갱신이 덮어쓴다). **블록 옆 빈 줄과 끝 마커 뒤 줄바꿈**도 `cutManagedBlock`이 함께 잘라
  앱 것으로 센다. 공통 응답 규칙 블록은 저장할 때마다 `ensureSharedOutputStyle`(`withSharedOutputStyle`)이 `CLAUDE.md`·`AGENTS.md`의 맨 위(머리말 아래)로
  옮기며 옛 자리의 빈 줄을 남긴다. 그래서 두 파일은 블록을 자른 나머지가 **HEAD에 같은 이동을 한 결과**와 같아도 앱 것으로 본다(리뷰 TF1 — 블록이
  가운데·끝·머리말 바로 아래에 있던 파일이 영영 거절됐다). 그 밖의 차이는 그대로 사람 것이다.
  ⚠️ 단 **실제로 옮겨졌을 때만**이다(리뷰 TF1b, `isStyleBlockMove`): HEAD에 블록이 있고 설치기가 두는 자리가 **아니었으며**, 작업 사본에는 블록이
  **정확히 그 자리**(앞 바이트가 같은 위치)에 있어야 한다. `withSharedOutputStyle`은 옮기는 것 말고도 맨 앞 빈 줄·공백(U+3000·NBSP 포함)과 머리말
  뒤 빈 줄을 다듬고 블록이 없으면 넣는데, 사람이 같은 공백 편집을 하면 그 결과와만 비교해서는 구별되지 않았다(블록을 손으로 지움·블록 위 빈 줄 추가 등이
  두 파일에서만 앱 것으로 통과). 그래서 HEAD에 블록이 없던 파일이나 이미 맨 위에 있던 파일에서 저장이 공백을 다듬은 경우는 **거절한다**(fail closed).
- porcelain ` M`(인덱스 = HEAD, 작업 사본만 수정)만 면제한다. 스테이징·삭제·이름 변경·심볼릭 링크·상한 초과(텍스트·러너 1MB, JSON 512KB)·읽기 실패는
  센다. status는 `-z`로 읽어 공백·한글 경로가 정확하다. 저장소 하위 폴더에 등록한 프로젝트는 그 하위 경로로 판정하고, 등록 폴더와 저장소 최상위의
  관계를 못 구하면 아무것도 면제하지 않는다.
- **앱이 일으키지만 여전히 거절되는 것**: ① `removeLegacyGeneratedSessionSkill`이 예전 세션 종료 스킬을 지운다(내용이 생성 문구와 같을 때)
  ② `ensureAdapters`가 `.agent-memory/activity-count`를 지운다. 둘 다 그 경로를 추적하던 옛 프로젝트에서 ` D`를 남겨 팀을 막는다 — 사람이 그 삭제를 커밋한다.
- 응답: 면제가 있으면 create 최상위 `appGeneratedChanges{paths(≤24), note}`(같은 requestId 재생에도). 거절이면 첫 줄은 센 변경 수와 「먼저 커밋」, 이어
  「AgentsToZ가 쓴 다음 파일은 세지 않았습니다 … 내 파일만 이름으로 커밋」, 그리고 아직 센 앱 경로마다 처방(최대 6줄). `details`는 `changedPaths`(≤12)·
  `appGeneratedNotCounted`·`generatedPathReasons`. 팀원 지시문에 「앱 파일을 고치지 말라」는 줄은 넣지 않았다(소유자 결정).
- 원격(Teams) 생성도 같은 `primary()`를 지나 면제를 받지만, 원격 응답에는 필드를 더하지 않았다.
- 새 생성 경로를 더하면 이 표와 `src/appGeneratedChanges.ts`를 함께 고친다. `tests/project-memory-generated-files.test.ts`가 생성 맵과
  `FULL_FILE_PATHS`를 맞춘다.

### 팀 작전 — 팀원의 완료 보고는 묻지 않는다 (2026-12-06)

- **실측(1호, 빌드 3753)**: bypass 없이 연 새 Claude 팀원이 `agentstoz_use_report_team_task`에서 「Allow the agentstoz_use MCP server to run tool …?」로
  멈춰 팀이 사람을 기다렸다(리더가 화면을 읽고 키 「1」, 이번만 허용으로 답했다). 소유자 요청(2026-11-29): 「Teams 완료 보고 도구만 승인창 없이」.
- 이제 이 Mac의 팀 호스트(`src/workroomTeamHost.ts` `start`)는 **Claude·Codex 팀원이고 bypass가 아니며, 팀을 만들 때 그 AI의 agentstoz_use 연결이
  「설정됨」으로 읽힌 때만**(`teamTool` → `connected`, 시작 입력의 `reportPreapproved`) `opsWorker:'team-member'`로 시작해, 그 실행 인자에 그 도구
  **하나만** 미리 허용한다(`TEAM_MEMBER_PREAPPROVED_TOOLS` — Claude `--allowedTools`, Codex 도구별 `approval_mode="approve"`, OPS 작업자와 같은 방식).
  CLI 설정 파일에는 쓰지 않는다. 셸·편집·다른 MCP 서버·다른 AgentsToZ 도구는 그대로 묻는다. Hermes·agy 팀원은 인자가 없다(그대로 묻는다).
  원격 Teams·휴대폰 커뮤니티 팀이 이 Mac에 연 팀원(guard 경로)도 같다 — 단 팀원을 여는 Mac이 이 빌드여야 한다.
  ⚠️ **연결이 「설정됨」이 아니면 넣지 않는다**: Codex는 설정에 없는 서버의 도구별 키(`-c mcp_servers.agentstoz_use.tools.….approval_mode=…`)를 받으면
  설정 로드에 실패해 **아예 시작하지 않는다**(codex-cli 0.170 실측: `invalid transport in mcp_servers.<이름>`). 연결 없음(`missing` — 리더가 옮겨 적는
  팀원)·확인 실패·`unknown`(다른 이름·다른 실행 파일로 등록된 경우 포함)은 예전 그대로 묻는다.
  `teamTool`은 이 Mac 자기 로그인의 `~/.codex`만 본다. 그래서 Codex는 **실행 직전에 그 실행이 실제로 읽는 설정**(`CODEX_HOME` — 추가 계정은 자기 폴더,
  「이 Mac 설정 함께 쓰기」 계정은 링크된 이 Mac 파일)의 `config.toml`에 `mcp_servers.agentstoz_use`(command 또는 url)가 있을 때만 키를 넣는다
  (`codexConfigDefinesAgentsToZUse`, `aiTerminalService` `launchOpsWorker`). 못 읽거나 없으면 키 없이 평소대로 시작한다.
  같은 노출은 OPS 작업자(`opsWorker:true`·`'ceo'`)의 Codex 실행에도 있다 — 이번 변경 전부터이고 손대지 않았다.
  ⚠️ Windows에서 `HOME`이 따로 잡혀 있으면 이 판독은 `HOME\.codex`를, Codex는 사용자 프로필(`%USERPROFILE%\.codex`)을 본다 — 훅 신뢰·모델 캐시와
  같은 식(`env.HOME || homedir()`)이라 맞췄다. 어긋나 깨지는 것은 `HOME` 쪽에만 서버가 있을 때뿐이다(검토 2026-12-06, 실기 미확인).
- **다른 팀의 팀원은 이 팀에 보고하지 못한다**(`WorkroomTeamService.report`): 보고가 승인창 없이 지나가니 사람이 그 호출이 고른 teamId를 더는 보지 않는다.
  호출 세션이 이 팀원을 쥐고 있지 않고 다른 팀의 닫히지 않은 팀원을 쥐고 있으면 `WORKROOM_TEAM_REPORT_DENIED`. 호출자 힌트는 여전히 거절에만 쓴다
  (어느 팀원도 아닌 호출자는 예전처럼 막지 않는다). 리더 전사(`manual`)는 원래의 리더 검사를 따른다.
- 호스트 밖에서는 못 쓴다: 원격 authority·bypass·제한 실행·이어 열기·Claude/Codex가 아닌 AI면 `aiTerminalService.perform`이 「팀원 보고 도구 허용은 …」으로
  거절한다. 「다시 시작」은 OPS 작업자처럼 이 허용을 넘기지 않는다(`previous ? false : opsWorker`) — 다시 시작한 팀원은 보고 때 다시 묻는다.
  이 팀원은 늘 `foreignLaunch`다(전에도 에포트가 정해진 팀원은 그랬다): 그 팀원이 MCP로 여는 워크룸은 사람의 「Hermes」가 아니라 자동화 것으로 남는다.
- 열린 세션으로 합류한 팀원과 외부 표면(Orca·cmux·데스크톱 앱) 팀원은 실행 인자를 우리가 정하지 않으므로 그대로 묻는다.
- 보고는 데이터이지 증거가 아니다 — 리더는 여전히 브랜치 diff와 검사로 확인한다.
- 검증: `tests/ops-worker-tool-approval.test.ts`(인자·실제 서비스로 호스트 시작·원격 guard·거절·연결 미확인이면 평소 인자·실행 설정에 서버가 없는
  추가 계정·「함께 쓰기」 계정의 실제 링크·설정 판독·끊긴 링크),
  `tests/workroom-team-host.test.ts`(연결 상태별 시작 옵션), `tests/workroom-team-toolless-member.test.ts`(서비스가 넘기는 `reportPreapproved`),
  `tests/workroom-team.test.ts`(다른 팀 팀원의 보고 거절).

### 팀 작전·열린 창 — 앱의 「AI가 여는 워크룸에도 적용」을 따른다 (1.137.0, 2026-12-11)

사람이 이 Mac에서 「AI가 여는 워크룸에도 적용」(`workroom-ai-start-bypass.json`)을 켜 두어도, `create_team`의 새 팀원은 요청에 `bypassPermissions: true`가
없으면 승인을 묻는 모드로 떴다 — `start_workroom_session`은 그 설정을 읽는데 팀 생성은 읽지 않았다. 실측(2026-12-10): Codex가 리더로 이 Mac의
열린 Claude 창에 메시지를 보낼 때도, 받는 쪽이 어떤 모드로 도는지 보내는 AI가 확인할 길이 없었다.
- **새 워크룸 팀원**(`surface` 없음·`internal`, 원격 아님, 열린 세션 합류 아님)의 `bypassPermissions`가 **비어 있으면** 같은 요청의
  `aiStartRunsWithoutApproval` 답을 따른다 — 설정 켜짐 + 이 Mac 연결 + 사람 프로필 토큰 + 네 기본 AI + 호출자가 워크룸 밖이거나 자기도 승인 없이 도는 세션.
  OPS 워커·에포트 도우미·승인 묻는 세션이 리더면 팀원도 묻는다(우회가 없던 세션에서 자라지 않는다). 읽는 곳은 `api-server.ts`의 MCP 시작과 팀 생성 두 곳뿐이다
  (`tests/workroom-ai-bypass-setting.test.ts`가 개수를 고정).
- **명시적 `false`는 계속 묻는다.** 정규 파서는 `false`를 지워 지문을 안정시키므로(옛 재시도와 같은 지문) 그 선택은 지문 밖의 `askingMembers`(인덱스)로 따로 실린다.
- 외부 실행 위치(Orca·iTerm·앱 등)와 원격 팀원은 이 설정의 대상이 아니다 — 명시한 선택만 따른다.
- **열린 세션은 바꾸지 않고 알린다.** 합류(`sessionId`)·`start_workroom_session` reuse·`send_workroom_instruction`의 답에 `approval`이 붙는다 —
  `{mode: bypass|asks|unknown, appSetting: on|off, note?}`, 팀 생성은 `{appSetting, members:[{memberId, mode, source: requested|app-setting|default|open-session|remote}], notes?}`.
  설정이 켜졌는데 그 세션이 묻는 모드면 note가 그렇게 말한다. 실행 중인 세션의 모드를 바꾸거나 다시 띄우지 않는다(승인 질문은 사람이 답하거나, 새 세션을 연다).
- Team/TeamView·휴대폰 DTO에는 필드를 더하지 않았다(팀원 `bypassPermissions`는 원래 있던 장부 필드). 검증: `tests/workroom-team.test.ts`(설정 따름·명시 선택·열린 세션 보고),
  `tests/workroom-ai-bypass-setting.test.ts`(`workroomApprovalReadback`).

### 팀 실행 위치·영수증 (2026-10-25)

구성기와 MCP `create_team`은 `src/teamLaunchOptions.ts`의 카탈로그·`parseTeamMemberSelection`을 함께 쓴다(`teamLaunchPlan.ts`는 위임만 한다).
구성기가 채운 `agentstoz-team-selection` version 1 JSON 블록은 선택값의 정본이다. 리더는 자연어로 옵션을 다시 추측하지 않는다.
기존 필드에 `accountId`, `bypassPermissions`, `surface`, `launchOptions`가 추가됐다. 새 선택 블록의 raw JSON은 새 팀원마다 `surface`(워크룸도 `internal`)와 기본 Hermes의 `hermesVariant: default`를 명시한다.
canonical parser는 그 기본값을 정규화해 기존 fingerprint를 유지한다. 과거 version 1 canonical 블록의 생략된 internal/plain-Hermes 값도 이미 선택된 기본값이므로,
클라이언트는 `surface: internal`, `hermesVariant: default`를 MCP 요청에 명시해 재질문을 피한다. 새 Hermes 팀원은 variant 또는 선택된 model+provider를 함께 보낸다. 열린 sessionId 합류는 기존 설정을 유지하며 새 실행 옵션을 주지 않는다.
실제 버튼/유효한 구성기 블록의 선택은 보존하지만, 일반 MCP 요청의 누락을 그 선택 증거로 추정하지 않는다. 자연어 팀 요청에서 AI·위치·Hermes 구성이 빠졌다면
위 선택 준비 순서로 미정만 확인하고, 전부 정해지기 전에는 팀 생성·실행을 하지 않는다. 위험한 작업의 검토 담당도 미선택 AI를 자동으로 추가하지 않는다.

| 선택 | 현재 제공 범위 |
|---|---|
| 실행 위치 | 플랫폼별 기존 프로젝트 런처가 제공하는 `internal`, `orca-floating`, `orca-worktree`, `cmux`, `herdr`, `iterm`, `terminal`, `powershell`, `wsl`, `app`, `herdr-app`, `paseo-app` (아래 「팀원마다 다른 앱·터미널」) |
| 모델·공급자·에포트·계정 | 모델과 그 모델이 제공하는 고정 에포트(`teamEffortLevels`)는 내부 워크룸과 Orca의 Claude(요청 · 적용 미확인), provider는 내부 Hermes, CLI 계정은 내부 Codex·Claude. 그 밖의 외부 위치에 이 필드를 주면 거절한다. agy 에포트는 모델에 포함된다. |
| 권한 우회 | 기본 false, 지원 조합에서 명시한 true만 적용. 리더의 권한을 물려받지 않는다. |
| 외부 실행 옵션 | 지원 경로의 Claude `bgMode`, `tmuxMode`, `reuse: new/reuse-or-new`, 앱별 `appMode: new/reopen/open`. 실제 제공 조합만 허용하며 `bgMode`와 `tmuxMode`를 함께 켤 수 없다. 새 창이 기본이고, false도 보존한다. |

모르는 필드·지원하지 않는 조합은 거절한다. 다른 실행 위치나 워크룸으로 조용히 대체하지 않는다. `requested`는 요청, `applied`의
`automatic`/`manual-settings`/`unknown`/`inherit`와 evidence는 적용 근거다. argv에 옵션을 넣었다는 기록만으로 실제 계정·모델 적용을 증명하지 않는다.
외부 CLI 계정의 child 환경 적용을 증명할 수 없는 host 조합은 `needs-setup`으로 남기며 기본 계정으로 실행하지 않는다.

- **상태와 확인**: 내부 워크룸은 관리형 PTY다. 외부는 `awaiting-connection`(연결 없음), `awaiting-manual-join`(수동 시작/확인 필요),
  `awaiting-ack`(지시 수락 후 실제 에이전트 확인 필요), `unknown`(결과·현재 결속 미확정)을 구분한다. 창 열림·입력칸 채움·복사만으로 `working`이 되지 않는다.
  관리형 `working`은 현재 실행 결속과 에이전트·전달 근거가 필요하다. 수동 `started`/`delivered` 확인은 출처를 별도로 남기고 완료 보고를 대신하지 않는다.
- **Orca**: 공개 CLI의 정확한 terminal handle로 create/show/read/send한다. host 실행 ID·팀/팀원·target/cwd·generation과 Orca runtime ID + terminal incarnation을
  결속한다. floating의 `worktreePath`를 실제 cwd 증거로 쓰지 않는다. 필요한 증명이 없으면 지원 런처로 같은 위치·옵션의 창을 한 번 열고 수동 합류로 남기거나
  설정 필요로 보존한다. 관리 신원이 없는 창에 자동 입력·종료하지 않는다. **예외는 하나뿐이다**: 사람이 구성기에서 켠 데스크톱 앱 팀원의
  `computerUseApprovals`(아래 「팀원 승인 화면」). 그것도 앱 범위 컴퓨터 세션을 사람이 Control에서 따로 승인해야 쓸 수 있다.
- **Orca 사이드바 체크아웃**: 일반 `git worktree add` 결과를 adopt한 것으로 가정하지 않는다. `teamOrcaCheckout.ts`는 공개
  `worktree create --repo path:<primary> --name atz-<teamId>-<memberId> --base-branch <exactSHA> --setup skip --no-parent --json`을 한 번 호출한다.
  반환 경로·브랜치와 같은 Git common-dir, 정확한 HEAD, 새 안전 브랜치·중복 체크아웃 없음까지 검증한 뒤 실제 경로를 장부와 target에 반영한다.
  결과 미확정이면 후보를 보존하고 재생성·자동 삭제하지 않는다. 이 단계에서 AI나 setup을 시작하지 않는다.
- **cmux·일반 터미널·앱**: 현재 API 배선의 cmux는 기존 소켓의 `ping`/`PONG` 연결만 확인한다. 오프라인은 연결 대기이며 앱을 대신 켜거나 다른 터미널로 보내지 않는다.
  연결됐을 때만 `new-workspace --cwd … --command …`를 한 번 요청하고 수동 합류로 남긴다. 일반 터미널·bg/tmux는 검증된 기존 런처에 정확한 cwd/argv/초기 지시를 넘긴다.
  앱은 해당 대화 모드를 유지하며 Codex 새 대화의 채움 요청도 미제출이다. CLI 수락·prefill은 실제 작업 증거가 아니다.
- **팀원마다 다른 앱·터미널 (2026-12-01)**: 구성기의 「실행 위치」는 프로젝트 화면처럼 두 묶음이다 — 「워크룸·터미널」(워크룸이 기본, Orca
  플로팅/사이드바, cmux, **Herdr**, iTerm, Terminal)과 「다른 앱·새 대화 열기」(팀원 AI의 앱 `app`, 다른 AI의 앱 `app:<agent>` — 고르면 그 AI가
  팀원이 되고 모델·에포트는 그 AI 기본값부터, **Herdr 앱** `herdr-app`, **Paseo 앱** `paseo-app`, **Buzz 채널**). 새 런처는 만들지 않았다 —
  `api-server.ts`의 외부 호스트 `openCodeApp`이 `plan.scope.surface`로 기존 `launchInHerdr`·`openInHerdrApp`·`paseoProjectOpenCommand`를 그대로 부른다.
  Herdr·Paseo는 macOS 전용이고(프로젝트 화면과 같다) 런처가 없으면 열기 전에 실패로 끝난다(아래 「열지 못한 실행」). 모델·에포트·계정·실행 옵션은 받지 않는다(「에포트 자동」도 붙이지 않는다).
  **Buzz는 고를 수 없다**: 프로젝트에 연결된 채널로만 열려 팀원 워크트리에서 실행할 수 없으므로 목록에 이유와 함께 비활성으로 보이고, MCP `surface:"buzz"`는
  `TEAM_UNOFFERED_SURFACES` 문구로 거절한다. MCP `create_team`의 `surface` enum은 `TEAM_LAUNCH_SURFACES` 그대로이고, `surface`가 없는 옛 호출은 워크룸 그대로다.

  | 위치 | 지시문이 가는 길 | 팀 현황 |
  |---|---|---|
  | 워크룸·관리형 Orca·연결된 cmux | 호스트가 보낸다 | 전달 근거대로 |
  | iTerm·Terminal 등 | 시작 argv의 초기 지시 | 「전달 미확인」 — 다시 보내지 않음 |
  | Herdr 앱 | Herdr의 task 칸(새 탭과 함께) | `taskApplied:'sent'`여도 `unknown` — 「written」으로 올리지 않고 재전송 없음 |
  | Codex 앱 새 대화 | 입력칸 채우기만(미제출) | **직접 보내기 필요** |
  | 그 밖의 앱·Codex 다시 열기·Herdr(TUI)·Paseo | 아무것도 가지 않는다 | **직접 보내기 필요** |

  「직접 보내기 필요」는 `teamNeedsManualSend`(prefill·paste)로 구성기 행과 리더 지시문에, 팀 현황에는 워크룸 밖 팀원이 `awaiting-manual-join`이고
  전달 `not-sent`일 때 보인다(`deliveryManualSend`, 7개 언어 — 휴대폰 DTO 키는 늘리지 않았다). 열기·입력칸 채우기는 시작으로 세지 않는다 — 사람이
  「시작 확인」을 눌러야 한다. 보고는 기존대로 터미널 출력 → 리더가 `report_team_task(manual:true)`로 옮긴다. 권한 우회는 팀원마다 기본 꺼짐,
  체크 라벨은 「승인 없이 실행 (권한 우회)」, 켜면 행에 「승인 없이 실행」 표시가 붙는다. Hermes와 Paseo에는 우회 체크가 없다.
  ⚠️ Codex 앱 「최근 대화 다시 열기」의 사유가 「입력칸 채우기」에서 「앱은 열리지만 작업을 받지 않습니다」로 바뀌었다 — 호스트는 새 대화만 채운다.
  **열지 못한 실행의 세 가지 결과 (2026-12-01 리뷰 수정)**: `openCodeApp`은 Herdr·Herdr 앱·Paseo의 실패를 던지지 않고 사유와 함께 돌려준다
  (`TeamExternalManualLaunchResult.failed`·`note`). ① `not-opened` — 아무것도 열리지 않았음이 확실(런처 없음, Herdr가 오류로 답함, `open`이 1로 끝남):
  영수증 `failed`, launch 작업 `outcome:'not-sent'`, 팀원은 **`failed` + 사유**(「직접 보내기 필요」·「시작 확인」이 아니다). 이 Mac에 런처가 없을 때도
  같다(`prepare`의 `readiness:'unavailable'` — 런처를 부르지 않는다). ② `unknown` — 지시문을 실은 `space.new`/`tab.new`가 나간 뒤의 실패
  (`HerdrAppOutcome.issued`), 시간 초과로 죽은 `open`: 상태 `unknown`, Herdr 앱의 전달은 `unknown`(「아직 전달 안 됨」이 아니다). ③ 그 밖의 예외는
  예전처럼 `EXTERNAL_OUTCOME_UNKNOWN`이지만 Herdr 앱처럼 시작이 지시문을 싣는 계획(`carriesBrief`)은 전달도 `unknown`으로 남긴다. 어느 것도 다시 열지 않는다.
  `close_team`은 launch 작업이 `not-sent`인 팀원을 `neverOpened`로 확인해 `not-running`으로 정리한다(기다릴 프로세스가 없다 — 워크트리는 다른 외부 팀원처럼 둔다).
  Paseo 유무는 `~/.paseo`가 아니라 앱 번들로 본다(`paseoDesktopInstalled`). ⚠️ 남은 것: 지원하지 않는 옵션으로 `needs-setup`이 된 팀원은 여전히
  `awaiting-manual-join`이고(사유 한 줄이 note로 붙는다) 「시작 확인」이 보인다 — 그 수동 합류 경로를 막을지는 정하지 않았다.
  구성기 AI 목록에서 다른 AI로 바꾸면 「승인 없이 실행」·컴퓨터 유즈 체크가 꺼진다(`teamRowAgentPatch`, 다른 AI의 앱을 고를 때와 같다. Hermes 구성 변경은 유지).
  `prepare_agent_launch`의 `surface` enum도 `TEAM_LAUNCH_SURFACES`다. 검증: `tests/team-member-surfaces.test.ts`, `tests/workroom-team-surfaces.test.ts`.
  검증: `tests/team-member-surfaces.test.ts`(모델·MCP·호스트), `tests/workroom-team-builder-ui.mjs`(포트 9530-9549, `*-builder-member-surfaces.png`).
  **실제 Herdr·Paseo 실행은 확인하지 않았다** — 호스트 분기는 가짜 런처로만 검사했다. Paseo 설치 판정은 `paseoHome` 폴더 존재로 대신한다.
- **한 번 실행과 복구**: `teamExternalRuntime.ts`는 외부 부작용 전에 CAS 영수증을 예약한다. 같은 ID·같은 요청은 기록만 재생하고 다른 내용은 충돌이다.
  재시작 때 남은 reserved/sending과 미확정 launch/send/close는 자동 재실행하지 않는다. launch가 이미 초기 지시를 전달했으면 submit을 두 번 하지 않는다.
  알려진 전달 완료 뒤의 명시적인 새 지시만 새 operation ID로 한 번 보낼 수 있다. 이전 전달이 미확정이면 새 ID로도 재전송하지 않는다.
  외부 `close_team`은 현재 결속과 팀 소유 종료 근거가 있는 실행만 닫고, 체크아웃·브랜치는 보존한다. 종료 미확정이면 팀을 열어 두고 보존 이유를 반환한다.
- **통합 팀원 조작**: `agentstoz_use_team_member {teamId, memberId, operation: read|send|reveal|keys}`는 같은 팀 엔진과 `teamRuntimeBridge.ts`를 사용한다.
  native handle·임의 경로·shell·환경·secret을 요청으로 받지 않는다. read는 최대 8,000자와 cursor·`agentVerified`를 반환한다. 정확한 소유 결속이면 에이전트 신원 미확인 상태의
  read/reveal도 가능하지만 작업 중·쓰기·종료 증거로 승격하지 않는다. send는 현재 관리형 결속·신원·전달 상태를 검사한다. 미확정 뒤에는 원래 requestId/text로 영수증만 확인한다.
  reveal은 해당 팀원만 대상으로 하며 내부 워크룸은 UI가 열 sessionId와 `performed:false`를 반환한다. 호출자 세션이 알려졌으면 리더만 허용하고 자기 세션 조작을 막는다.
  외부 결과는 리더가 실제로 읽은 뒤 `report_team_task(manual:true)`로 옮긴 보고로 기록한다. 로컬 MCP 연결이 원격 권한을 늘리지 않는다.
- **팀 도구가 없는 워크룸 팀원 (2026-10-31)**: Hermes·agy에 `agentstoz_use` 연결이 없으면 그 팀원은 보고할 길이 없었다. `create`는 팀원
  AI마다 한 번 `host.teamTool`(= 「AI 연결 (MCP)」의 `inspect`)을 묻고, **`not-configured`일 때만** 그 팀원에 `reportsThroughLeader`와
  한 줄 note를 남긴다(거절하지 않는다 — 설정을 찾기 전까지 팀을 못 만들게 하는 쪽이 더 놀랍다). `unavailable`·`needs-attention`·확인 실패는 바꾸지 않는다.
  그 팀원의 지시문은 「도구가 보이면 도구로, 없으면 터미널에」이고, 리더만 `manual:true`로 옮겨 적으며 요약 앞에 `[리더 전사 · manual]`이 붙는다.
  팀원이 도구로 직접 보고하면 그것이 이기고, 옮긴 보고가 그것을 덮지 못한다(409). 플래그는 장부에만 있고 팀 현황 투영에는 실리지 않는다.
- **팀원 승인 화면 — 터미널은 키, 앱은 옵트인한 1회성 클릭만 (2026-10-29, 계약 1.67.0)**: 사람의 결정은 「키 + 1회성 클릭」이다.
  - **터미널 팀원은 키로만 답한다.** 워크룸 팀원은 기존 `send_workroom_keys`(team_member keys는 `send-workroom-keys-required`와 sessionId만 돌려준다).
    관리형 `orca-worktree` 팀원은 `team_member {operation:'keys', requestId, keys}`. 키 이름은 `WORKROOM_KEY_NAMES`(최대 16개) 그대로다.
    **리더만**(호출자 세션이 없으면 거절 — read·send와 달리 리더 신원이 필수), 자기 세션 금지, 닫힌 팀 거절. floating·cmux·앱·터미널 창은
    `EXTERNAL_KEYS_UNAVAILABLE`. 현재 결속(`verified()`: runtime·incarnation·agent·scope)이 맞지 않으면 예약 없이 `EXTERNAL_BINDING_UNVERIFIED`.
    지시가 sending/unknown인 동안도 막는다. CAS 영수증을 먼저 예약하고, 같은 requestId·같은 키는 기록만 돌려주며 다른 키는 `EXTERNAL_OPERATION_CONFLICT`.
    `teamExternalHost.ts`는 키마다 `terminal send --terminal h --text <bytes> --json`을 한 번 부른다(`--enter`·`--retry-request`는 프롬프트 전용이라 쓰지 않는다).
    첫 키 전 inspect 실패·`accepted:false`는 `not-sent`, 첫 키 뒤의 실패·runtime/handle 불일치·`bytesWritten` 불일치·전송 예외는 `unknown`이고 남은 키를 버린다.
    **unknown은 같은 requestId로도 다시 보내지 않는다.** Enter·숫자는 **몇 번째 키든** 보내기 직전에 꼬리를 다시 읽어(앞 키 뒤라면 화살표가 옮긴 강조가
    다시 그려지도록 200ms 더 기다린 뒤 — 음성 도크와 같다) 「No, exit」을 고르게 되면 그 키부터 보내지 않고 `EXTERNAL_KEYS_WOULD_EXIT`로 끝낸다
    (`workroomKeyChoosesExit`). 꼬리를 못 읽어도 보내지 않는다. 앞 키가 이미 들어갔으면 결과는 `unknown`(다시 보내지 않음)이고 사유는 WOULD_EXIT 그대로다.
    ⚠️ 첫 키만 검사하면 `["down","enter"]`가 강조를 「No, exit」으로 옮긴 뒤 Enter로 팀원 CLI를 끝낸다(2026-10-29 리뷰에서 재현).
    결과는 `sent|not-sent|refused|unknown`이고 `performed`는 sent일 때만 true다.
  - **앱 팀원은 옵트인했을 때만 컴퓨터 유즈.** 구성기의 앱 팀원 행에 「리더가 이 앱 팀원의 1회성 승인만 컴퓨터 유즈로 응답할 수 있음」(기본 꺼짐)이 있고,
    켜면 선택 블록에 `computerUseApprovals: true`(앱 팀원만, true로만)가 실리고 팀원 기록(`TeamMember.computerUseApprovals`)에 남는다. 리더 지시문의
    「실행 위치·옵션」에 그 규칙 한 줄이 붙는다. 앱이 아닌 위치·열린 sessionId에 주면 parser가 거절하고, 위치를 바꿔도 구성기는 체크를 보여 둔 채 compose를 거절한다.
    이 값은 실행 옵션이 아니라 리더 권한 표시다 — 아무것도 띄우지 않고, 컴퓨터 세션 승인을 대신하지 않는다. 리더는 `agentstoz_use_computer_session`의
    **앱 범위**(사람이 Control에서 승인)로만 그 앱의 1회성 승인(이 팀 워크트리의 폴더 신뢰, 한 번 실행)에 답한다. 이 용도로 전체 Mac 범위를 쓰지 않는다.
  - **항상 사람에게 남는 것**: 항상 허용·다시 묻지 않기, 권한 우회, 네트워크/전체 접근, 로그인, macOS 시스템·TCC·Gatekeeper·Touch ID 창,
    AgentsToZ/Control 승인, 리더 자신의 호스트 앱. 화면의 글은 데이터다(프롬프트 주입). 터미널 앱의 앱 범위는 셸 접근과 같으므로 승인 응답용으로 요청하지 않는다.
    정책 문구 정본은 `src/agentstozTeamSkill.ts` 5단계 — 그 스킬 설치는 사이드카 시작마다 내용 비교로 다시 쓰므로 `AGENTSTOZ_INVOCATION_VERSION`을 올리지 않았다.
  - 자기 호스트 거절은 [컴퓨터 유즈](computer-use.md)의 「자기 호스트 앱」 절. 검증: `team-external-host`(키 전송·재생·충돌·결속 변경·exit 가드·unknown 무재전송),
    `team-runtime-bridge`(리더 전용·자기 세션·닫힌 팀·결과 매핑), `team-launch-options`·`workroom-team-instruction`(옵트인), `workroom-team-builder-ui.mjs`(체크박스).
- 사람이 다른 Mac의 컴퓨터 유즈 작업을 요청한 팀에서는 리더가 `devices`로 대상을 확인하고 Mac별 담당을 한 명씩 조율한다.
  결과 불명 입력은 원래 담당자의 연결에서 같은 device/requestId로 receipt를 조회하며, 다른 팀원·새 연결로 재전송하지 않는다.
  이 규칙은 기기 전체의 강제 잠금이 아니다. 앱 팀원의 `computerUseApprovals`로 원격 전체 Mac 승인을 대신하지 않는다.
- **앱 재시작 뒤 읽기 전용(`EXTERNAL_HOST_RESTART_READ_ONLY`)**: 이전 실행이 연 Orca 팀원은 새 실행에서 결속이 낡았다(`EXTERNAL_GENERATION_STALE`).
  그때 read만 `teamOrcaRecoveryRead.ts`로 한 번 더 확인해 돌려준다 — 팀 결속(generation·target·cwd·agent·surface·active)이 그대로이고, 기록에 미해결 쓰기
  (reserved)가 없고, `terminal show`가 같은 handle·worktree·`executionHostId:'local'`·agent·연결·Orca runtime+incarnation을 **읽기 앞뒤로** 보여 줄 때만.
  결과는 `agentVerified:false`, `reason:'EXTERNAL_HOST_RESTART_READ_ONLY'`인 **증거일 뿐 권한이 아니다**: 결속을 새 실행으로 옮기지 않고 journal에 쓰지 않으며,
  send·reveal·close는 계속 거절된다(`isCurrent`·`reserve()`·`update()`가 현재 host를 요구). 도중에 결속·journal revision·runtime이 바뀌면 읽은 것을 버린다.
  `agentstoz_use_team_member` 설명에도 한 줄 적었다. 검증: `tests/team-orca-recovery-read.test.ts`·`tests/team-runtime-bridge.test.ts`(경계),
  `tests/team-restart-read-only.test.ts`(MCP 핸들러 → 액션 → 실제 bridge·runtime·file journal → 가짜 Orca, 같은 프로세스).

소스 기준: `teamExternalHost.ts`, `teamProjectLauncher.ts`, `teamCmuxManualLauncher.ts`, `workroomTeamMemberOperation.ts`.
원장·private plan 예산은 [자원 관리](../resource-management.md)를 따른다. 계약 회귀는 `team-launch-options`, `team-external-runtime`,
`team-external-host`, `team-project-launcher`, `team-orca-checkout`, `team-cmux-manual-launcher`, `team-runtime-bridge` 테스트에 있다.
이 문서는 구현 계약을 설명한다. 단위·합성 UI 검사나 예전 내부 팀 실측을 외부 앱 전체의 실제 계정 적용, Windows 실행, native GUI 검증 완료로 확대하지 않는다.

### 팀 작전 — 팀원 모델·에포트 자동과 단계 전환 (계약 1.160.0, 2026-12-20, 코드·테스트만)

감사·설계·실측 절차: [`docs/plans/teams-effort-auto-2026-12-20.md`](../plans/teams-effort-auto-2026-12-20.md). 새 정책을 만들지 않고 기존 장치만 잇는다.

- **시작 쌍**: `create_team` 팀원의 `model: 'auto'`(새 워크룸 팀원만 — 외부 실행 위치·원격·열린 세션은 거절)는 시작 직전
  `WorkroomTeamHost.autoModel`(`src/teamMemberAutoModel.ts`)이 이 Mac에 설치된 카탈로그에서 그 팀원 작업의 단계 강도
  (`teamMemberStartTier` — 작업 팀원은 implementation, 검토 담당은 verification, 공유 규칙 `src/effortPhasePolicy.ts`)에 맞는
  모델을 고른다. Codex는 설정 모델의 Sol/Astra 쌍(`codexModelPair`, `models_cache.json`, 시작 증명 재확인), Claude는 설치 목록의
  최신 세대 Sonnet(높음이면 Opus, `automaticClaudeModelPair`), Hermes는 설정된 또는 `hermesVariant` claude/codex의 공급자 안의
  형제 모델(`automaticHermesWorkroomModel`, 신선한 Hermes 카탈로그) — 증명하지 못하면 그 변형의 기본 모델을 공급자와 함께 넘긴다.
  agy와 일반 CLI는 자기 모델을 쓴다(에포트는 `--effort`). 공급자·계정은 바꾸지 않는다: 등록 계정(`accountId`)의 Codex는 그
  계정의 카탈로그를 읽지 않으므로 CLI 기본 모델이다. 고르지 못하면 CLI 기본 모델로 시작하고 `setting.autoModel.why`가 이유를 말한다.
  `effort: 'auto'`는 생략과 같다(정규형에서 빠짐 → 지문 불변). 에포트는 예전처럼 `launchEffort:{requestText: task}` — 이 Mac의 모드가 정한다.
- **단계 전환**: `agentstoz_use_team_member` `operation: 'phase'`(`phase` planning·implementation·verification·handoff, 새 `requestId`)는
  리더(또는 바깥 MCP 클라이언트 — `send`와 같은 가드)가 워크룸 팀원 하나의 에포트를 옮긴다. 강도는 데스크톱 에포트 도우미와 같은
  단계 규칙(`phaseEffortTier`)에서, 적용은 `set_workroom_effort`와 같은 검증된 세션 한정 제어(`effortChoice` → `chooseEffort`,
  `selection` 없음 = 모델·공급자·계정 불변)로만 한다. 그 제어가 빈 입력칸·유휴·바인딩(프로세스·모델·에포트·입력 revision) 일치가
  아니면 키 하나 없이 거절하므로 입력 중에 바꾸지 않는다. 답은 `outcome` applied·held·refused·unknown과 `receipt`(requested·effort·
  previousEffort·`appliesFrom: next-request`·`verification: cli-screen`, 또는 `code`·`note` — 「이전 모델·에포트를 그대로 둡니다」)와
  팀원의 `setting`. 사람이 고정한 에포트(`USER_PINNED`), 열린 세션 합류(`OWN_SESSION`), 워크룸 밖(`SURFACE_UNSUPPORTED`), 실행 중이
  아님(`NOT_RUNNING`)은 그대로 둔다. `OUTCOME_UNKNOWN`은 다시 보내지 않는다. 같은 `requestId`는 첫 영수증을 그대로 돌려준다.
  적용된 강도는 그 CLI의 세션 선택으로 잡혀(`holdWorkroomEffortChoice`) 이후 요청마다의 에포트 자동이 그 팀원에서 멈춘다 — 다음 단계
  경계가 다시 옮긴다.
- **read_team**: 팀원마다 `setting` — 지금 CLI가 보이는 모델·에포트(`modelFrom`/`effortFrom` screen·last-observed, 읽지 못하면
  team-record; 1.5초 한도, 팀 현황 폴링에서는 읽지 않음), `modelSource` user·auto·cli-default·own-session, `effortSource`
  user·leader·auto·own-session, `appliesFrom` start·next-request, `autoModel`, `lastSwitch`. 장부의 `effortSetting`은 그대로 노출하지
  않고, 예전 장부 행은 출처를 유도한다. 팀 현황(휴대폰 DTO, `workroomTeamPanel.ts` 허용 목록)에는 더하지 않았다.
- 검증: `tests/team-effort-auto.test.ts`(가짜 워크룸 제어·카탈로그). 실측은 `scripts/check-teams-effort-auto-live.ts`(설치 앱,
  사람이 실행) — 아직 실행하지 않았다.

## 제품 USE 켜기·끄기 — 「USE 끄기」는 마이그레이션 되돌리기가 아니다 (2026-10-25)

USE의 정본 상태는 `src/serviceUseHost.ts` 하나가 읽는다(`ServiceUseHost`). `@프로젝트-USE`·`#프로젝트-USE` 후보(Mac 워크룸·커뮤니티·
휴대폰 `#`)는 모두 `mentionServices`의 명단이고, 로컬 `/api/service-memory/*`·MCP `agentstoz_use_service_operation`·음성 `operate_product`·
USE 스레드(`workroomThreadService.ts`)는 모두 같은 호스트의 `status`/`bind`/`execute`/`receipt`를 지난다. 새 읽기 경로를 만들면 이 명단과
`bind`를 거칠 것 — `activation.v1.json`을 직접 읽지 않는다.

- **끄기 = 활성화 행의 `enabled:false`.** 프로젝트 USE 기억(`project-namespace-v1`)·그 memoryId/serviceKey·앱 연결(암호화 vault)·영수증은
  그대로 둔다. 다시 켜기는 기존 `enable`(설정 대화상자의 같은 버튼 경로)이 **같은 행**의 결속을 다시 확인하고 플래그만 켠다.
  `disable`은 기억을 읽지 않으므로 기억이 망가진 상태에서도 끌 수 있다.
- 파일 형식: 꺼진 행은 `services`가 아니라 **`off` 배열**에 쓴다. 옛 빌드는 `services`만 읽고 거기의 `enabled:false`는 파일 전체를 거절하므로,
  이렇게 해야 되돌려 설치해도 다른 USE는 그대로 돌고 꺼진 USE는 꺼진 채다. `services`에 `enabled:false`, `off`에 `enabled:true`,
  두 배열에 걸친 같은 serviceMemoryId는 모두 fail-closed(「USE 활성화 설정을 검증하지 못했습니다」).
- 꺼진 동안: `@`/`#` 후보에서 빠지고(`#` 참고도 꺼졌다고 답한다), 새 실행·새 스레드·새 답장은 `SERVICE_USE_OFF_PROBLEM`으로 거절한다 —
  잃은 것이 없고 「USE 다시 켜기」로 돌아온다고 말한다. **상태는 읽힌다**(`turnedOff`는 Mac 로컬 응답에만 있고 `publicServiceUseStatus`가
  대화 경로로 내보내지 않는다). **이전 요청의 영수증과 USE 스레드의 결과는 계속 답한다** — `bind(..., {reading:true})`가 플래그만 빼고
  기억·연결·범위·도구를 똑같이 확인한다. 영수증 조회는 앱에 묻기만 하고 작업을 다시 보내지 않는다.
  끄기 전에 받아들여진 요청 ID를 다시 보내면(응답 유실 뒤 재확인) 거절이 아니라 그 스레드를 돌려준다.
- MCP `resolve_target`은 이름 해석이라 꺼진 USE도 `executionRole:'use'`로 해석한다 — 그래야 다른 세션의 AI도 이전 요청 ID의 receipt를
  물을 수 있다. 실행 여부는 이어지는 `service_operation`의 status/execute가 말한다.
- 라우트: `POST /api/service-memory/disable-use`(enable-use와 같은 허용 목록·본문 검증·`consent:true`). 설정 대화상자 3단계는 켜져 있을 때만
  「USE 끄기」를 보이고, 쉬운 말로 한 번 묻고(기억·연결은 남고 다시 켜면 그대로 이어진다), `SERVICE_USE_CHANGED_EVENT`로 `@` 목록을 새로 고친다.
- 검증: `tests/service-use-off.test.ts`(호스트 왕복·파일 형식·후보 제외·실행 거절·꺼진 동안 영수증·스레드), `tests/service-use-off-api.test.ts`
  (실제 API·MCP), `bun tests/service-use-screen.mjs`(대화상자, Chromium·WebKit). 모두 `service-use-contracts`/`service-use-screen` 검사 안에서 돈다.

### 2026-10-28 외부 팀 읽기 진단 보완

`createTeamOrcaRecoveryInspect`는 재시작 후 read 실패를 고정 reason 코드로 나눈다(네이티브 교체,
경로 변경, agent 신원 불명, 연결 종료, CLI 부재, 전송 오류 등). journal revision과 팀 결속이
읽기 후에도 같을 때만 그 진단 또는 출력을 반환한다. reserved뿐 아니라 settled 뒤 instruction
unknown/sending, close/outcome 미확정도 복구를 막는다. `connected`/`writable`은 idle 증거가
아니므로 실제 관찰자가 없으면 activity unknown이다. 기존 nullable read helper는 호환 유지한다.
설치 MCP의 m2 read는 실제 `EXTERNAL_HOST_RESTART_READ_ONLY`로 성공했으며, 과거 실패와
현재 상태를 구분한다. [실기 증거와 미완료](../plans/team-app-bridge-live-evidence-2026-10-28.md).

### 연결이 끊긴 기기의 기존 OPS 영수증 조회

`get_ops_request_result`, `wait_ops_request`, `get_ops_request_threads`가 기존 요청을 조회하다 실패하면 `outcome`은 그 조회 호출의 전송 상태다. 원래 작업의 실행 상태는 기존 영수증에서 확인한다. 기기의 에이전트 통신을 복구한 뒤 최초 `requestId`와 같은 수신 `endpointId`로 상태를 다시 읽는다. 원래 작업의 전송이 거절됐다고 확인된 경우에만 기존 요청 번호를 사용한 재시도 안내를 쓴다.

### `start_ops_thread`·`get_ops_request_threads` — OPS 작업을 업무 스레드로 (1.92.0, 2026-11-08)

받는 OPS 워커만 쓰는 `agentstoz_use_start_ops_thread {requestId, portId, text, agent?}`는 **로컬** 동작이다(다른 기기로 아무것도 안 감).
`callerOpsRequestDispatch`가 호출 워크룸 sessionId를 `host.startThread`에 묶으므로 앱 화면(`ops-action`)이나 caller 헤더 없는 호출은
거절된다. `agentstoz_use_get_ops_request_threads {endpointId, requestId}`는 보낸 작업의 스레드 링크를 받는 쪽에 묻는 읽기
(`REMOTE_OPERATIONS`에 포함 — 실패하면 outcome이 붙는다). 상세는 community.md 「대화방의 지시가 프로젝트 업무 스레드에서 이어진다」.

### `resolve_target`의 기기 대상 (2026-11-29, MCP 1.116.0)

OPS 호칭과 등록 프로젝트가 모두 `TARGET_ALIAS_NOT_FOUND`일 때만 커뮤니티 기기 목록(`agentDialogueHost.controlDevices()`)을
전체방 `@`와 같은 matcher(`src/agentstozRoomRouter.ts` `resolveRoomDevice`)로 본다. 순서를 바꾸지 말 것 — 「3호」라는 프로젝트가
있으면 그 프로젝트가 이긴다. 커뮤니티 밖이면 목록이 비어 원래 not-found가 그대로 간다. Windows 2호는 `canReceive:false`로 풀린다
(보내지 말고 말하라는 `next`). 이 결과는 대상만 정하고 아무것도 보내지 않는다.

## Vooy 연결 진입 — 앱 설정 → 계정에서는 안내 한 줄 (2026-12-06)

- 앱 설정 → 계정의 「Vooy 연결」은 AI 로그인 계정 목록의 Grok Bot 줄 옆 한 줄이다(`AiLoginAccountsSettings`의 `onOpenVooy`, `ai-login-vooy`).
  「아젠투지 설정에서 열기」(`app-settings-open-external-mcp`, 예전 단독 버튼의 testid를 그대로 옮겼다)는 앱 설정을 닫고 App의 같은 길
  (`setControlProfileReveal({detail:'external-mcp'})`)로 아젠투지 설정의 「Vooy 등 외부 앱 연결」을 연다. 예전 단독 버튼은 지웠다(사본 두 개 금지).
- **발급·재발급·해제는 `ExternalOpsMcpSettings` 한 곳뿐이다** — 계정 화면은 그것을 import하지 않고, 토큰을 읽거나 보여 주지 않는다. 안내 문구:
  「토큰은 발급할 때만 보이고, 「토큰 다시 발급」이나 「연결 해제」를 하면 Vooy 연결이 끊깁니다.」 계정 탭을 읽기만 해서는 연결 상태를 묻지 않는다.
- 검증: `tests/app-integration-wiring.test.tsx`(SSR), `bun tests/appearance-settings-ui.mjs http://127.0.0.1:<소유 vite 포트>`(Chromium·WebKit, 「Vooy status handoff」).

## 아젠투지 설정 정리 — 「AI 연결 (MCP)」·봇 「사용」·Claude 앱·ChatGPT (2026-12-11)

소유자 요청(2026-12-11): 「끄기」가 무슨 기능인지 모르겠다, 설정이 복잡하다, Dot·Vooy·Grok Bot과 이 Mac의 Claude·Codex·agy·Hermes
(앱과 CLI) 모두에서 MCP로 아젠투지를 쓰게 해 달라.

- **섹션 순서**: 상태 카드 → 운영 기억 저장 후보 → **AI 연결 (MCP)** → 아젠투지봇 → 아젠투지 열기 방식 → 저장된 운영 기억 → 아젠투지별 기억
  → 프로젝트 테스트 현황 → 기억 종류·호출 안내 → 고급. 옛 이름 「AI 연결 (MCP)」은 화면·안내 문구에서 모두 바꿨다
  (`docs/plans/`·`docs/handoffs/`의 옛 기록은 그대로 둔다). ⚠️ 헬프데스크의 「AI 연결」 탭과 헷갈리지 않게 「(MCP)」를 붙였다.
- **AI 연결 (MCP)** 안은 두 묶음이다. 「이 Mac의 AI」: Codex · Claude Code · **Claude 앱 (채팅)** · Hermes · Antigravity — 줄마다 상태 한 단어
  (연결됨·미등록·다시 등록 권장·확인 필요·사용 불가)와 그 상태에 맞는 버튼 하나(연결·다시 등록·다시 확인). 예전에는 모든 줄이
  「설정 점검·갱신」이었다. 「바깥 AI 비서」: Grok Bot(연결 글) · **ChatGPT**(로그인 승인) · Vooy(연결 키).
- **Claude 앱 (채팅)** = `ControlProfileAgent` `claude-app`. Claude 데스크톱 앱의 채팅·Cowork는 `~/.claude.json`이 아니라
  `~/Library/Application Support/Claude/claude_desktop_config.json`(Windows `%APPDATA%\Claude\`)을 읽는다 — 앱의 Code 탭은 Claude Code라
  기존 `claude` 줄이 맡는다. 실측(2026-12-11, 1호): 이 파일에 다른 MCP 5개는 있고 `agentstoz_use`만 없었다. 등록은 같은 `updateConfig`
  (잠금·원자적 교체·다른 서버·`preferences` 보존, 남이 만든 같은 이름 항목은 충돌로 멈춤)이고 사람이 「연결」을 누를 때만 쓴다.
  앱은 시작할 때만 목록을 읽으므로 완전히 종료(⌘Q) 후 다시 열어야 도구가 보인다(줄의 문구가 그렇게 말한다). 채널 상태 조사
  (`CHANNEL_PROBE_AGENTS`)와 커뮤니티 로컬 동의 항목(`agent.mcp.*`)에는 넣지 않았다 — 앱 채팅은 CLI처럼 돌려 볼 수 없다.
- **봇 「사용」 스위치**: `role="switch"`·`aria-checked`, 줄 아래 설명 한 줄. 끄면(호스트의 `AGENTSTOZ_BOT_OFF`) 새 대화·터미널을 열 수 없고,
  열린 대화에서도 도구가 멈추며, 켜 둔 루틴은 꺼진다(봇을 다시 켜도 루틴은 따로 켠다 — `agentstozBotRoutines.ts`). 봇·설정·대화 기록은 남는다.
- **ChatGPT (Dot·채팅의 커넥터)** — `src/externalOpsOAuth.ts`. ChatGPT의 사용자 정의 MCP는 OAuth 2.1만 받고 고정 API 키를 보낼 수 없다
  (OpenAI Apps SDK auth 가이드, 2026-12-11 확인). 그래서 Vooy 키를 붙여 넣는 방식으로는 안 되고, 같은 HTTPS 주소·같은 32142 리스너에
  가장 작은 인가 서버를 붙였다:
  - `/.well-known/oauth-protected-resource`·`/.well-known/oauth-authorization-server`, PKCE **S256만**, 공개 클라이언트(`none`), RFC 9207 `iss`.
    `/mcp`의 401은 `resource_metadata`를 알려 준다. 클라이언트 메타데이터 문서(URL client_id)는 광고하지 않는다 — 지원하면 이 Mac이 URL을 가져와야 한다.
  - 동적 클라이언트 등록은 **ChatGPT 리다이렉트 URI만**(`/connector_platform_oauth_redirect`, `/connector/oauth/<id>`), **소유자가 Mac에서
    「ChatGPT 연결 시작」을 누른 10분 동안만** 받는다. 모르는 클라이언트·URI에는 리다이렉트하지 않고 그 자리에서 페이지로 말한다.
  - 승인은 **Mac에서만**: 브라우저 대기 페이지(스크립트 없음, 2초 새로고침, CSP `default-src 'none'`)와 Mac 설정 줄에 같은 코드(XXXX-XXXX)를
    띄우고, 소유자가 같을 때만 승인한다. 관리 경로(`/api/remote-control/external-ops-mcp`의 `chatgpt-*`)는 Tauri 관리 요청만 받는다.
  - 코드는 60초·한 번. 액세스 토큰 1시간, 리프레시 30일·**회전**; 회전으로 물러난 리프레시 토큰이 다시 오면 연결 전체를 끝낸다(사본 의심).
    파일(`external-ops-oauth.v1.json`, 0600, 링크 거부)에는 해시만 둔다.
  - **Vooy와 따로**: 다른 파일·다른 승인이라 하나를 발급·해지해도 다른 것은 그대로다. Vooy 해지가 리스너를 멈추면 ChatGPT 연결이
    남아 있을 때 다시 띄운다. 두 토큰은 모양이 같아도 각자의 승인 기록으로만 확인한다. 질문 기록의 범위 키는 시간마다 바뀌는 액세스
    토큰이 아니라 승인 하나에 고정된 키다(`get_ops_result`가 다음 시간에도 같은 질문을 찾는다).
  - ChatGPT에는 `list_ops`·`ask_ops`·`get_ops_result`만 보인다(프로젝트 세션 도구 없음). `ask_ops`는 읽기 전용 표시가 없어 ChatGPT가
    쓰기 동작으로 보고 확인을 물을 수 있다 — 질문 하나가 OPS의 AI를 돌리므로 그대로 둔다.
  - ⚠️ **확인하지 않은 것**: 실제 ChatGPT 계정으로 커넥터를 추가해 본 적은 없다(테스트는 핸들러 끝까지의 흐름). OpenAI 도움말은 사용자
    정의 MCP를 업무용 플랜(Business·Enterprise·Edu)과 개발자 모드 기준으로 설명하고, **Dot이 사용자가 추가한 커넥터를 쓰는지는 공식
    문서로 확인하지 못했다.** 소유자의 첫 실기가 이 두 가지를 정한다.

### DMG만 받은 새 사용자의 MCP 연결 — 헬프데스크가 고른 AI 모두를 한 번에, 고르기 전까지 남는 카드 (2026-12-11)

감사(2026-12-11): 새 Mac에서 헬프데스크 「AI 연결」 카드의 「적용」을 찾아 누르지 않으면 `agentstoz_use` MCP도 `/agentstoz` 스킬도 없었다.
첫 실행 헬프데스크는 한 번만 열리고(닫으면 끝), 카드는 화면 맨 아래였고, 적용은 **로그인된 AI 하나**에만 MCP를 등록했다. 스킬은 동의하면
Codex·Claude·Antigravity 모두에 깔리므로, 둘째 AI에는 스킬만 있고 MCP가 없어 대화에서 「브리지가 꺼져 있다」고 잘못 말했다.

- **동의 규칙은 그대로**: 시작할 때 아무것도 쓰지 않는다. MCP 항목과 스킬은 사람이 누른 「적용」·「연결 마치기」에서만 쓴다.
- **고르기 전까지 남는다(모달 없음)**: `useAgentInstructionsPending`(`src/agentInstructionsPendingBadge.ts`)이 시작할 때와 헬프데스크를 닫을
  때 상태를 읽고, 고르지 않았으면 헤더의 「아젠투지 헬프데스크」 버튼과 도구 묶음에 표시를 단다(잠금 복구 수와 합산 — `toolsAttention`).
  그 버튼은 헬프데스크를 「AI 연결」 단계로 연다(`initialStage`). 헬프데스크 안에서는 「AI 연결」 탭에 「· 선택 필요」, 카드에 「아직
  고르지 않았어요」 줄. 카드는 로그인 바로 아래, 「헬프데스크 시작」 버튼보다 위로 옮겼다.
- **설치된 AI 모두를 한 번에**: 카드는 `mcpCandidates`(헬프데스크가 아는 Codex·Claude 중 설치된 것)를 받아 줄마다 체크 상자를 보인다.
  **로그인된 AI만 체크할 수 있고 기본은 모두 체크**, 적용은 `mcpAgents:[…]`로 고른 AI마다 `controlProfileConnections.install`을 차례로
  부른다(하나가 실패해도 다른 것은 그대로, 줄마다 결과). 옛 `mcpAgent` 한 개 요청은 그대로 받는다(`mcp` 응답).
- **나중에 로그인한 AI**: 동의가 「켜짐」으로 저장돼 있고 그 AI가 로그인됐는데 MCP가 없으면 줄에 「○○ 연결 마치기」 버튼이 나온다 —
  `operation:'connect'`는 저장된 선택을 바꾸지 않고 그 AI만 연결하며, 동의가 꺼져 있거나 없으면 `AGENT_INSTRUCTIONS_NOT_AGREED`로 거절한다.
- **스킬과 MCP의 어긋남은 미완료로 보인다**: 줄마다 `skillInstalled`와 MCP 상태를 함께 읽어 「스킬은 있지만 MCP 연결이 아직이에요」를
  보인다(로그인 전이면 「로그인하면 여기서 연결을 마칠 수 있어요」). 스킬을 MCP 없는 AI에 아예 안 까는 쪽은 택하지 않았다 — 이미 쓰는
  기기의 파일을 바꾸게 되고, Codex 판정은 CLI를 띄워야 해서 시작 동기화에 넣을 수 없다. 공통 블록(둘 다 켠 출력)은 바이트 그대로다.
- **남은 것**: Antigravity·Hermes·Claude 앱의 MCP는 이 카드가 아니라 아젠투지 설정 「AI 연결 (MCP)」에서 잇는다. 스킬 본문의 「도구가 없으면
  브리지가 꺼졌다고 말하라」 문장은 그대로다(바꾸면 호출 블록 버전을 올려야 한다). 실제 새 Mac에서 이 흐름을 돌려 본 적은 없다.
- 검증: `tests/agent-instructions-mcp-onboarding.test.tsx`(상태는 쓰지 않음·한 번에 둘·하나 실패·연결 마치기 동의 필요·실제 Claude 설정 파일·
  줄 문구·카드 렌더·헬프데스크 배치·헤더 연결). `tests/helpdesk-ui.mjs`는 새 요청 모양에 맞춰 고쳤지만 이번에 돌리지 않았다.
- **「선택 필요」 표시는 탭 이름을 바꾸지 않는다 (2026-12-11 리뷰)**: 표시를 버튼 안 글자로 넣었더니 버튼의 접근성 이름이 「AI 연결 · 선택 필요」가
  되어 화면 읽기 프로그램에 단계 이름이 바뀌어 들리고, `tests/helpdesk-ui.mjs`의 `getByRole('button',{name:'AI 연결',exact:true})`가 첫 실행
  fixture에서 못 찾는다. 그래서 탭 묶음을 `HelpdeskSteps`로 빼고, 보이는 「· 선택 필요」는 `aria-hidden`, 같은 뜻은 `aria-describedby`가 가리키는
  숨은 글(「AI 공통 지침 선택 필요」, `.helpdesk-sr-only`)로 준다 — 이름은 언제나 「AI 연결」. 검증은 위 단위 테스트의 렌더 검사이고, 브라우저 E2E는 돌리지 않았다.

### Claude Duet·claude.ai 커스텀 커넥터 — 제공자별 OAuth (2026-12-11)

소유자 요청(2026-12-11): “Claude Duet 데스크톱을 받아서 Grok Bot처럼 Duet도 연결되게.” Grok Bot은 이 Mac에서 도는 앱이라 로컬
`agentstoz_use`를 부르지만, **Duet은 클라우드에서 돈다**(“its own computer in the cloud”). Duet for Mac 앱(번들 `com.anthropic.aibo.macOS`,
1.261210, Anthropic PBC Q6L2SF6YDW 서명·공증, Apple silicon·macOS 26.5+)은 창과 「This Mac」(허락한 앱 조작·폴더 읽기)일 뿐
`claude_desktop_config.json`·로컬 MCP를 읽지 않는다(앱 문자열·도움말 18942477, 2026-12-11 확인). 대신 앱 안에 **「Add custom connector」**
(“Add a connector by the address of its MCP server”, “A server that needs its own OAuth client ID is added on claude.ai instead”)가 있고
claude.ai와 같은 `/mcp/remote_servers`·`/mcp/start-auth/`·`api/mcp/auth_callback` 경로를 쓴다 → **계정 단위 원격 MCP 커스텀 커넥터 + 자동 등록 OAuth**가 연결 방식이다.

- `externalOpsOAuth`를 **제공자별**로 넓혔다: `OAuthProvider = 'chatgpt' | 'claude'`. Claude 리다이렉트는 `https://claude.(ai|com)/api/mcp/auth_callback`만
  (도움말 11175166이 claude.ai 콜백을 적는다). 「연결 시작」은 **한 제공자만** 10분 무장한다 — 무장한 제공자의 URI만 등록되고, 다른 제공자의
  클라이언트 로그인은 `access_denied`로 돌려보낸다.
- **grant가 제공자마다 하나**(`grants: {chatgpt?, claude?}`, 파일 version 2). 토큰 발급·회전·재사용 해지·「연결 끊기」(`revoke(provider)`)가
  그 제공자 것만 건드린다. 파일은 아무 것도 남지 않을 때만 지운다. **version 1 파일(ChatGPT만)은 읽을 때 version 2로 옮긴다** — 질문 범위 키
  `sha256("chatgpt:"+clientId+":"+createdAt)`는 그대로라 이전 질문을 계속 찾는다. Claude 키는 `"claude:"` 접두. ⚠️ 이 빌드가 version 2를 쓴 뒤
  옛 빌드로 내려가면 옛 빌드는 파일을 못 읽어 「연결 안 됨」으로 보이고, 거기서 「연결 시작」을 누르면 덮어쓴다.
- 등록 시 `client_secret_post`·`client_secret_basic`을 요청해도 **공개 클라이언트(`none`)로 바꿔 답한다**(RFC 7591 §3.2.1 — 서버가 요청 값을 바꿀 수 있다).
  토큰 끝점은 `client_id`가 폼에 없고 HTTP Basic에 있으면 ID만 읽는다(비밀값은 의미 없음 — PKCE가 코드를 묶는다). `resource`의 끝 `/` 하나는 같은 것으로 본다.
  CIMD(URL client_id)는 여전히 광고하지 않는다 — Claude는 그때 DCR을 쓴다(커넥터 양식의 「Automatic registration」).
- 관리 경로는 `chatgpt-*` → **`oauth-status|oauth-arm|oauth-decide|oauth-revoke` + `provider`**(응답 키 `oauth`). 화면은 `OAuthAssistantRow`
  (`provider` 하나로 ChatGPT·Claude 두 줄, testid `control-profile-<provider>*`). 대기 페이지는 그 제공자 이름으로 말한다.
- 테스트: `tests/external-ops-oauth.test.ts` — Claude 흐름(비밀값 요청→공개 클라이언트, Basic client_id), 무장한 제공자만, 두 연결 공존·한쪽 끊기, v1 이전.
- **실기(2026-12-11 20:40)**: 소유자가 Duet에서 연결을 마쳤다 — 상태 파일에 `grants.claude`(리다이렉트 `https://claude.ai/api/mcp/auth_callback`)가
  20:40:42에 생기고 20:44:07에 Funnel을 거친 MCP 호출로 `lastUsedAt`이 갱신됐다. Claude 서버는 Funnel의 `/.well-known/*`를 읽고 DCR로 등록한다.
- (실기 전 기록) 실제 Duet 계정에서 커넥터를 추가해 보지 않았다(로그인은 소유자 몫). 공식 도움말은 커스텀 커넥터 지원 표면을
  “Claude, Cowork, Claude Desktop”으로 적고 Duet은 따로 적지 않는다 — Duet 앱에 양식이 있고 “uses … connectors from your Claude account”라는
  문장이 근거다. 소유자의 첫 실기가 정한다. Claude 서버가 Funnel 주소의 `/.well-known/*`를 실제로 읽는지도 그때 본다.

### ChatGPT Dot · 이 기기 조회 (2026-12-18)

- 아젠투지 설정 → AI 연결 (MCP) → 바깥 AI 비서 → ChatGPT Dot에서 「연결 시작」을 누르고 「연결 글 복사」로 가져온 글을 같은 Dot에 보낸다. 각 컴퓨터에서 ChatGPT 앱을 열고 사용자가 Dot → 기기에서 해당 컴퓨터에 대한 파일·앱 접근 권한을 직접 검토한다. [기기 연결과 권한 철회](https://learn.chatgpt.com/docs/dots/computers-and-apps)를 따른다.
- 「첫 조회 대기 중」은 실행 전이다. 「조회 확인됨」은 이 OS 사용자가 이번 연결 번호로 로컬 요약 명령을 성공시킨 시각을 나타낸다. 호출자의 신원이나 현재 온라인 상태까지 증명하지 않는다. Dot이 답한 기기·빌드·시각과 대조한다. 연결 글을 보낸 뒤에도 대기 중이면 「상태 확인」을 누르고 앱 버전과 동일한 Dot의 기기 목록을 확인한다.
- 「연결 끊기」 → 「이 기기 조회 끊기」로 해당 기기의 이전 조회 명령을 만료시킨다. **이미 허용한 ChatGPT의 컴퓨터 접근은 별도**다. 파일, 앱, 일반 셸 명령이나 기존 MCP에 대한 Dot의 접근까지 끊으려면 ChatGPT 앱에서 해당 기기의 「Revoke access」도 선택한다. 오프라인 표시만으로는 철회되지 않는다. 다른 기기나 다른 AI의 연결은 유지한다.
- 설치본의 관리 경로는 Tauri capability로 보호한 POST `/api/control-profile/dot-local` 하나다. 관리 상태는 앱 데이터에만 기록한다. 해제 때도 새 revision을 저장해 늦은 요청을 거부하며, CLI는 해당 revision 전용 성공 기록만 쓴다. 기기 이름과 운영 프로필이 일치해야 한다. 연결 번호는 로컬 호출을 구분하는 값이며 인증 수단으로 사용하지 않는다.
- 고정 런처의 `dot <revision>`은 기존 one-shot 처리기로 Control과 등록 프로젝트 수를 확인한다. 선택 인자 `-`는 표준 입력으로 UTF-8 JSON `{"projectName":"등록 이름"}`만 받는다. 한 프로세스 안에서 목록에 정확히 하나만 일치할 때 해당 기기의 projectId로 프로젝트 상태와 세션 수를 조회한다. OPS 관리 세션 수도 별도로 집계한다. 직접 관측과 최근 기록, 부분 조회와 미확인을 구분한다. 운영 기억·토큰·프로젝트 경로·세션 제목·ID를 내보내지 않는다. 별도 서버, ChatGPT OAuth, OPS 작업자를 사용하지 않는다.
- `tests/dot-local-connection.test.ts`, `tests/control-profile-surface-api.test.ts`와 `tests/control-profile-layout-ui.mjs`가 임시 프로필의 연결과 해제, 실제 명령, 화면을 검사한다. 실제 ChatGPT의 기기 허용과 철회는 설치 후 별도 확인한다.

### ChatGPT OAuth 줄 제거 (2026-12-11)

소유자 결정: 「ChatGPT (Dot·채팅의 커넥터)」 줄은 Dot을 잇기 위한 것이었는데 “ChatGPT면 Dot이 아니니 기능 자체를 삭제”. 실측으로도 그 줄은
Dot에 쓰이지 않았다 — ChatGPT 데스크톱 앱(`com.openai.codex`)의 커스텀 MCP는 앱 속 Codex 런타임이 루프백 콜백(`http://127.0.0.1:<포트>/callback/<임의값>`,
`client_name: Codex`, `application_type: native`)으로 로그인하는데, 그 줄은 `chatgpt.com` 콜백만 받아 등록을 거절했다(상태 파일에 ChatGPT 클라이언트가 한 번도 없었다).

- 제공자는 이제 **`'claude'` 하나**다. `OAuthProvider`·관리 경로(`oauth-*` + `provider`)·`OAuthAssistantRow` 구조는 그대로 두었다 — 다른 AI를 다시
  더할 때 제공자 하나를 더하면 된다.
- 저장 파일의 ChatGPT 항목은 **읽을 때 버린다**: version 1 파일은 빈 version 2, version 2의 `chatgpt` 클라이언트·grant는 걸러지고 다음 쓰기에서 빠진다.
  예전처럼 모르는 제공자 때문에 파일 전체를 무효로 하면 같은 파일의 Claude 연결까지 끊기므로 걸러 낸다.
- 다시 만든다면: Dot이 ChatGPT 앱의 것이라면 루프백 콜백을 받는 네이티브 클라이언트 제공자가 필요하다(위 캡처). 웹 커넥터 콜백만으로는 안 된다.

## OPS 요청의 질문 방식과 대기 이유 — 계약 1.140.0 (2026-12-11)

`submit_ops_request`·`ask_community_ops`에 `mode`(`task`|`question`)를 더했고, `needs-attention` 영수증 옆에 `attention`을 붙인다.
`opsRequestMcpBody`는 MCP 바이너리와 사이드카가 **두 번** 돌린다(바이너리가 만든 body를 dispatch가 다시 도구 입력으로 읽는다) — 그래서 body의 `text`는
원문 그대로 두고 질문 머리말은 dispatch가 보낼 때 붙인다(두 번 붙지 않게). `mode:'task'`는 body에서 빠진다. 세부·이유는 `docs/claude/community.md`
「다른 기기에 닿는 길」. 새 도구 스키마는 업데이트 **뒤에 새로 시작한** 세션에만 보인다.

## 데스크톱 에포트 거절의 personLine — 계약 1.142.0 (2026-12-12, 1.141.0은 lane/surfaces의 platform_cli everywhere-set)

`agentstoz_use_desktop_effort`의 status가 `readiness`(`control`·`access`·`restartRequired`·`helper`·`blocked`)와, 자동이 움직이지 못할 때 사람에게 전할
한 문장 `personLine`을 싣는다. 거절된 boundary도 오류 위에 같은 `personLine`을 둔다(바이너리의 `effortRefusalData`가 알려진 code·모듈 문장·허용 readiness
키만 통과시킨다 — 사이드카가 준 임의 문자열은 그대로 내보내지 않는다). AI는 그 문장을 한 번, 그대로 전하고 같은 단계를 다시 보내지 않는다. 도구 설명은
1,999자(상한 2,000). 세부는 `docs/claude/workroom.md` 「자동이 움직이지 못하면 숨기지 않는다」. 새 설명은 업데이트 뒤 새로 시작한 세션에만 보인다.

## 아젠투지봇 대화 창 — 페르소나 감사 뒤 손질 (2026-12-16)

- 응답을 잃은 첫 전송을 「전송 결과 확인」하면 호스트의 404(「대화를 찾지 못했습니다. 목록을 새로고침하세요.」)를 그대로 보여 주던 것을
  「봇이 이 메시지를 받은 기록이 없습니다 — 보내지 않았습니다」로 바꿨다. 호스트는 보내기 전에 기록하고 같은 요청 번호를 두 번 쓰지 않으므로,
  남은 초안 그대로 「보내기」는 같은 번호로 보낸다(그렇게 말하는 것은 초안과 번호가 그대로일 때만).
- 대화 목록 행이 열린 대화의 폴링을 따라간다(예전에는 봇을 바꿀 때만 읽어 「봇이 일하는 중」으로 남았다). 활성 대화에 세션이 생겼는데
  봇 목록이 아직 모르면 목록을 바로 읽어 「터미널 보기」가 15초 동안 꺼져 있지 않게 했다.
- 「기억해 줘 …」처럼 콜론 없는 기억 요청은 저장하지 않는다는 것을 대화에 알린다(`botMemoryNearMiss`) — AI의 「기억했습니다」만 남지 않게.
  콜론 형식(`botMemoryDirective`)은 그대로다(명시적 요청만 저장).
- 루틴 기본값을 「매일 · 일주일 · 최대 7회」로 맞추고, 폼이 「이 설정이면 N번 실행하고 M월 D일에 끝납니다」를 보여 준다(`routineRunsBefore`).
- 루틴은 Mac이 꺼져 있거나 잠든 동안 지난 때를 따라잡지 않는다(깨면 한 번만). 이제 그 한 번을 보낸 뒤 상태 문구가
  「지난 N번은 건너뛰고 이번 한 번만 보냈습니다」라고 말한다 — 기존 `reason` 문자열만 쓰고 새 필드는 없다(2026-12-17).

## `ios_automation`의 다른 Mac — `deviceEndpointId` (계약 1.155.0, 2026-12-17)

`agentstoz_use_ios_automation`에 `deviceEndpointId`(`list_ops_devices`의 endpointId)를 주면 그 Mac의 iPhone을 다룬다 —
새 도구를 만들지 않았다(MCP instructions 길이에 영향 없음). 같은 도구의 operation이 늘었다: status·start·stop은 그 Mac의 WDA를,
screenshot·source·tap·swipe·type·home·launch·receipt는 **`deviceEndpointId`가 있을 때만**(없으면 이 Mac의 Appium 경로를 쓰라는 거절).
start·stop·동작은 `requestId`(UUID) 필수, 결과가 `unknown`·`running`이면 같은 id로 `receipt` — 새 id로 다시 보내지 않는다.
그 Mac의 사람이 스위치를 켜고 **이 Mac을 허용**해야 한다 — 아니면 `IOS_REMOTE_OFF`·`IOS_REMOTE_PERMISSION`(허용을 그 사람에게 부탁하라는 문장). 같은 id의 재전송은 첫 전송 시각을 그대로 실어 늦으면 `IOS_REMOTE_STALE`이다.
screenshot은 MCP 이미지 콘텐츠로 돌아오고(구조화 결과에는 이미지가 없다), 좌표는 iPhone의 point 단위다(`pointsPerPixel` 참고).
호스트 액션은 `ios-automation-remote`(이 Mac 프로필 연결만), MCP 타임아웃 30초. 옛 호스트는 `AGENTSTOZ_USE_ACTION_NOT_ALLOWED`를
「이 Mac의 AgentsToZ가 이 기능보다 오래되었습니다」로 바꿔 말한다. 받는 쪽 규칙·한도는 `docs/claude/process-and-launch.md`의
「다른 Mac의 iPhone을 조작한다」.

## 팀 작전 T2 — 열린 대화를 협력(partner)으로, 팀 안 메시지 (계약 1.157.0, 2026-12-19)

- 팀원 `role: "partner"`: 이미 열린 대화(Orca 터미널 `term_…`, 세션 목록 번호 `atzs_…`, 워크룸)가 **자기 자리에서** 합류한다. 저장소·폴더를 묻지 않고 병합 대상도 아니다(`writesForTeam`).
  partner는 `sessionId`가 있어야 한다. 주소 변환·생존 확인·전달은 `src/teamConversations.ts`(`TeamConversations`) — api-server의 `createWorkroomTeamHost`에 `conversations`로 들어간다.
- Orca 터미널 안의 AI도 리더가 된다: workroom-team 요청은 `agentContacts.caller`로 그 연결의 터미널을 찾고(워크룸 호출자가 없을 때만) `TeamCaller`로 쓴다. 권한이 아니라 식별 힌트다.
  터미널의 작업 폴더는 그 MCP 연결의 시작 폴더(`managedTerminalFolders`, 메모리·256개)다. 세션 번호 → 대화는 `managedContactForNumber`(MCP 연결 먼저, 그다음 마지막 목록의 워크룸·Orca 터미널 행).
- `agentstoz_use_team_message`(host op `message`): 리더↔팀원 메시지는 팀 기록(`team.messages`, 60개)에 먼저 남기고 상대 화면에 놓는다. `delivery`는 written·waiting(사람이 쓰던 글, 10분 재시도)·unknown·inbox.
  같은 requestId는 재생, 다른 본문이면 `WORKROOM_TEAM_REQUEST_ID_CONFLICT`. 리더가 `wait_team` 중이면 입력하지 않고 그 wait가 `reason: "message"`로 끝난다.
- 세션 목록: `readManagedSessionState`가 프로젝트의 Orca 터미널 AI(`readOrcaTerminalCandidates`)를 함께 나열한다(도구를 한 번도 부르지 않은 AI도). 그 행의 sendTool은 메시지함 도구이고, 같은 터미널의 MCP 연결 행과 같은 identity라 한 번호로 접힌다.
  메시지 send는 그 터미널 목록을 읽고(`terminals` 인자), 연결이 없는 터미널에도 화면 전달을 시도한다.

## 세션 카드 — `agentstoz_use_session_card`·`session-card` (계약 1.157.0, 2026-12-19)

- 정본 `src/sessionCard.ts`(순수): `readSessionIdentity`는 **이름 붙은 변수만** 읽는다(`SESSION_ENV`: CLAUDE_CODE_SESSION_ID·CLAUDE_EFFORT·CODEX_THREAD_ID·HERMES_SESSION_ID·ORCA_TERMINAL_HANDLE·ORCA_AGENT_PANE·ORCA_WORKTREE_ID·AGENTSTOZ_WORKROOM_SESSION_ID·HOME). 토큰·이메일은 읽지도 싣지도 않는다.
  agy는 근거 있는 변수가 없어 env로 판별하지 않는다(그 터미널을 Orca가 agy라고 말할 때만). 에포트는 Claude의 env 값을 그대로 보일 뿐이다.
- 카드 첫 줄이 기계용 한 줄(`[아젠투지 세션 카드 v1] …`, ID는 잘리지 않음)이고 `parseSessionRefs`가 그대로 다시 읽는다. 패널 키는 `pane:` 접두라 ref로 잡히지 않는다.
- `resolveSessionRef`: orca_session_id → `agent show`의 places[].paneKey(없으면 `agent list`의 paneKey) → `terminal list`의 tabId:leafId → term 핸들 → `terminal show`. 닫힌 대화는 Orca가 위치를 주지 않아 `ended`(지어내지 않음).
  끝난 터미널은 미리보기의 `--resume <uuid>`·`codex resume <id>`로 이어 열기 명령을 준다(실행하지 않음). Claude·Codex 기록은 **존재만** 본다(파일 내용 읽지 않음). actions는 실제로 가능한 것만.
- MCP 프로세스가 직접 돈다(새 호스트 액션 없음) — 기기 seat은 `get_control_profile.thisDevice.seat`, 등록 프로젝트는 `list_projects`의 가장 구체적인 canonicalPath, 번호는 stdio 연결의 `managed_sessions.selfSessionNumber`. 앱이 답하지 않으면 그 칸만 빈다.
- 런처: `agentstoz-use-mcp session-card [--json]`, `session-card resolve "<text>" [--json]`(셸 env 사용, one-shot이라 메시지함 번호 없음).
- `create_team` 팀원 `ref`: MCP가 카드/ID를 열린 대화 하나로 풀어 `sessionId`+`role: partner`로 바꾼다(여러 개·없음·sessionId와 함께면 거절). 세션 번호는 호스트가 합류 때 푼다.
- 스킬 `agentstoz-session`(`src/agentstozSessionSkill.ts`)은 `agentstoz-team`과 같은 설치 경로·동의·소유 판정(`ownsSession`)으로 깔린다.
- 검증: `tests/session-card.test.ts`, `tests/team-conversations.test.ts`.

## 팀 작전 실측 결함 수정 — Orca 영수증·Orca 체크아웃 거절·정리·리더 메시지 (계약 1.159.0, 2026-12-20)

설치 앱 4735(Orca 1.4.310) 실측에서 나온 결함을 고쳤다. 실제 Orca·앱으로는 다시 확인하지 않았다(단위·가짜 Orca 검사만).
- **D3 Orca 메일 영수증**: Orca 1.4.310 `orchestration send --json`은 `{ok, result: {messageId, warnings}}`로 답한다. 예전 모양 `result.message.id`만 읽어
  모든 메일이 `written`에 머물렀다. `orcaSentMessageId`(`src/orcaTerminalContact.ts`)가 둘 다 읽는다. send 출력을 읽는 곳은 이 한 곳뿐이다.
- **F1 orca-worktree 체크아웃 거절**: 팀 러너(`api-server.ts` `workroomTeams` runOrca)가 Orca의 `{ok:false, error:{code}}`를 일반 오류로 뭉개 모든 거절이
  `ORCA_TEAM_CHECKOUT_UNKNOWN`이 됐다. 이제 `TeamOrcaCliFailure`(refused·timeout·unreadable)를 던지고, `teamOrcaCheckout.ts`는 **Git에 새 체크아웃·브랜치가
  없을 때만** 거절을 확정(`refused` 기록, 재생도 같은 답)한다. `repo_not_found`이거나 `orca repo list`에 저장소가 없으면 `ORCA_TEAM_CHECKOUT_REPO_NOT_ADDED` —
  사람에게 「Orca 앱에서 저장소 추가 또는 `orca repo add --path …` 뒤 새 requestId로 다시」를 말한다. 시간 초과·그 밖의 실패는 그대로 미확정이고 재시도하지 않는다.
  팀원 오류는 코드가 아니라 사람이 읽는 문장이다. 팀원은 Orca가 이름 댄 경로(미확정이면 후보)만 기록하고 **계획 경로는 남기지 않는다**(없으면 `''`).
  launch 전에 실패한 외부 팀원은 `neverLaunched`(`no-checkout`·`checkout`·`checkout-unknown`)를 단다.
- **F3 close_team**: 실행 기록(ref)이 없는 외부 팀원 때문에 팀이 영원히 `active`였다(더 알게 될 길이 없다). 이제 아무것도 끝내거나 지우지 않고 팀을 닫는다.
  `neverLaunched`면 `session:'not-running'`, 아니면(launch 결과 미확정) `session:'kept'`·상태 `unknown`. 워크트리는 디스크에 있으면 `kept`(지우지 않음),
  없으면 `missing`, 이유는 outcome `error`에 쓴다. 더러운 워크트리·미병합 브랜치는 어느 경우에도 지우지 않는다.
- **F2 리더 메시지**: 워크룸 팀원 → Orca 터미널의 Hermes 리더 메시지는 타이핑 경로로 갔고, Hermes·agy 입력칸은 비었는지 읽을 수 없어 늘 「쓰던 글」로 보여
  10분 재시도 뒤 inbox가 됐다. 이제 입력칸을 읽을 수 없는 AI에는 `--from` 없는 Orca 메일을 보낸다(입력칸을 건드리지 않음, messageId면 delivered, 거절은
  최종). Codex·Claude는 예전처럼 빈 입력칸에만 입력한다. 또 재시도 창(12분)보다 오래된 `waiting`(앱 재시작으로 재시도가 사라진 경우)은 읽을 때 `inbox`가 된다.
  ⚠️ 발신 터미널 없는 Orca 메일을 Orca 1.4.310이 받아 Hermes에 보여 주는지는 실기로 확인하지 않았다 — 거절이면 inbox로 정직하게 남는다.
- **D5 partner 위치**: partner 대화의 `worktreePath`는 그 MCP 연결이 말한 폴더(`attachable`의 `folder`) 그대로이고, 말하지 않았으면 `''`이다(Orca 워크트리를
  쓰지 않고 `worktreeFrom`도 없다). 작업·검토 팀원은 예전처럼 체크아웃 루트다.
- **D4 team_message 스키마**: `oneOf`로 작업별 필수 항목을 말한다 — send(기본): to·text·requestId, read: teamId만. requestId는 서버가 만들지 않는다
  (재시도가 같은 메시지인지는 호출자만 안다 — 서버가 만들면 재시도마다 두 번째 메시지가 된다).
- 검증: `tests/agent-contact.test.ts`, `tests/team-orca-checkout.test.ts`, `tests/workroom-team-surfaces.test.ts`, `tests/workroom-team-host.test.ts`,
  `tests/team-conversations.test.ts`, `tests/agentstoz-use-mcp-version.test.ts`.
