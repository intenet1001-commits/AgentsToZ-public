# 프로세스 관리 · 런타임 가드 · 터미널·tmux·Orca·Herdr·AI 실행

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 프로세스 관리 시스템

### 실행 상태 추적
- **HashMap 기반**: 앱에서 직접 실행한 프로세스는 `HashMap<String, u32>` (portId → PID)에 저장
- **lsof 기반**: 앱 재시작 후 기존 프로세스는 `lsof -ti:포트번호`로 PID 검색
- **상태 확인**: "새로고침" 버튼으로 모든 포트의 실제 실행 여부를 확인
- **10초 자동 폴링**: 앱 실행 중 포트 상태를 10초 간격으로 자동 갱신 — 외부에서 켠 서버도 자동 감지
  - `portsRef` 패턴: `useRef<PortInfo[]>`로 최신 ports 참조 → `useEffect` dependency에 `ports` 불필요 (무한 루프 방지)
  - 폴링 `useEffect`의 dependency array는 반드시 `[]` — `ports` 넣으면 interval이 상태 변경마다 재생성됨
  - 구현 위치: `App.tsx` — `portsRef` + `setInterval(10000)`, cleanup on unmount

### 중지 로직 (개선됨)
- **모든 PID 검색**: `lsof -ti :포트`로 포트를 사용하는 모든 프로세스 찾기
- **각 PID마다**:
  1. SIGTERM(-15) 전송
  2. 200ms 대기
  3. `kill -0` 명령으로 프로세스 생존 확인
  4. 살아있으면 SIGKILL(-9)로 강제 종료
- **HashMap 정리**: 내부 추적 맵에서도 제거
- **안전한 에러 처리**: 프로세스가 없어도 정상적으로 처리

### 강제 재실행 로직
- **1단계 - 강제 종료**:
  - HashMap에서 먼저 제거해 그 PID를 종료 대상에 **포함**시킨다 (`stop_targets()` — 중지 경로와 공용)
  - 그 합집합의 모든 PID를 SIGKILL(-9)로 즉시 종료. SIGTERM 유예를 두지 않는 이유는
    500ms 뒤 같은 포트에 새 프로세스를 띄우기 때문이다 (`force_kill_pid`)
  - 500ms 대기 (프로세스 완전 종료 시간)
- **2단계 - 재실행**:
  - .command 파일 존재 확인
  - 새 프로세스 실행 (로그 파일로 리다이렉트)
  - 새 PID를 HashMap에 등록
- **사용 시나리오**:
  - 정지가 안 되는 프로세스 강제 종료
  - 빠른 재시작 (중지 + 실행을 한 번에)
  - 좀비 프로세스 처리

### 로그 시스템
- **로그 파일 위치**: `~/Library/Application Support/com.portmanager.portmanager/logs/{portId}.log`
- **자동 리다이렉트**: 프로세스 실행 시 stdout/stderr를 로그 파일로 자동 저장
- **실시간 보기**: 앱 내 로그 모달에서 1초 폴링으로 실시간 표시 (외부 iTerm 버튼 없음)
  - **파일 재생성 감지**: `newData.size < offset` 시 offset 0 리셋 → 서버 재시작 후 자동 복구
  - **슬라이딩 윈도우**: 최근 500줄만 유지 (`slice(-500)`) — 렌더 성능 보호
- **사용 방법**: "로그" 버튼 클릭 → 앱 내 모달 팝업

### 에이전트 런타임 가드 — 프로젝트 `.env`는 프로바이더에 닿으면 안 된다

가드(`agent-runtime-process-guard.ts`)는 프로바이더(Codex·Claude Remote)를 띄우기 전에
환경을 정한다. 대상 프로젝트 폴더는 **신뢰할 수 없는 입력**이다 — 거기 있는 `.env` 하나로
`CODEX_HOME`(샌드박스 정책·승인 모드·MCP 서버 정의)이나 Claude의 `ANTHROPIC_BASE_URL`을
바꿀 수 있기 때문이다. 실제로 이 저장소 루트에도 텔레그램 토큰이 든 `.env`가 있다.

방어는 **두 겹이고 둘 다 필요하다**:

| 방어 | 어디 | 왜 |
|---|---|---|
| `--env-file=/dev/null` | `resolveAgentRuntimeGuardCommand()` (`src/agentRuntimeGuardLauncher.ts`) | 소스 모드에서 가드 자신의 dotenv 자동 로드를 끈다 |
| 중립 cwd `/` + 워크스페이스를 argv로 | 두 spawn 경로 모두 | **패키징(컴파일) 가드**에는 CLI 플래그를 줄 수 없다 |

- ⚠️ **`--no-env-file`은 Bun에 존재하지 않는 플래그다.** `bun --help`에 없고, 1.3.1은 이걸
  조용히 무시한다 — 즉 **아무 것도 막지 않는다.** 2026-09-05 머지가 동작하던
  `--env-file=/dev/null`을 이 무효 플래그로 되돌려 구멍이 다시 열렸다. 되돌리지 말 것.
- ⚠️ **`--no-compile-autoload-dotenv`가 패키징 빌드를 지켜준다는 말은 틀렸다.** 실측(2026-09-05):
  이 플래그로 컴파일한 바이너리도 실행 시 cwd의 `.env`를 읽었고, `bun build`는 존재하지 않는
  `--no-compile-autoload-*` 플래그도 오류 없이 받아들인다. 컴파일된 가드에는 `--env-file`을
  줄 방법이 없으므로 **중립 cwd가 유일한 방어다.**
- 그래서 가드는 `GUARD_NEUTRAL_CWD`(`/`)에서 돌고 워크스페이스는 argv로 받는다. 프로토콜은
  `agentstoz-provider-argv-v4` / `agentstoz-claude-remote-argv-v3`이며 **argv[1]이 워크스페이스,
  argv[2]부터가 provider argv**다. 프로토콜을 바꾸면 런처·가드·`tests/fixtures/`를 함께 고칠 것.
- `env -i`는 이 구멍을 못 막는다 — 상속 env는 지우지만, 가드가 **이미 흡수한** 값을 그대로
  전달한다. codex 경로는 `PROVIDER_ENV_ALLOWLIST`가 이름을 줄여주지만 `CODEX_HOME`은
  allowlist에 있고, **claude-remote 경로는 allowlist 없이 env 전체를 넘긴다.**
- ⚠️ **두 방어가 서로를 가려서 행위 테스트만으로는 회귀를 못 잡는다** — 하나만 되돌려도
  프로바이더 env는 여전히 깨끗하다. 그래서 `tests/agent-runtime-process-guard.test.ts`에
  ① 플래그 없이 가드를 직접 띄우는 행위 테스트와 ② **두 spawn 경로의 cwd·argv를 직접 보는
  계약 테스트**를 함께 둔다. 새 spawn 경로를 추가하면 계약 테스트에도 넣을 것.
- 중립 cwd 때문에 `Bun.spawn`이 더는 없는 폴더에 ENOENT를 내지 않으므로(`/`는 항상 있다)
  `assertWorkspaceDirectory()`가 **예약 전에** 대신 막는다. 없으면 durable 예약이 `active`로
  커밋된 뒤 `/usr/bin/env`를 가리키는 엉뚱한 메시지로 죽는다.
- **감독 잠금이 남으면 Agent Runtime은 그 기기에서 계속 꺼져 있다 — 복구는 「작업공간 잠금 복구」의 「에이전트 런타임」 행이고, 그 뒤 앱을 다시 열어야 한다.**
  `agent-runtime/supervisor-v1.lock`은 `manual` 회수 등급이라(`src/agentRuntimeSupervisor.ts` — 등록된 PGID가 없다고
  탈출한 자손이 없다는 증거가 아니다) 주인이 죽어도 자동으로 풀리지 않는다. 그 잠금은 be91d8d7(2026-10-04)부터
  `src/workspaceLeaseRecovery.ts`의 `NAMED_LOCKS`로 복구 화면에 나온다. 3호에서는 2026-09-22에 죽은 PID의 잠금이
  6주 남아, 시작 314번 중 140번 사이드카 로그에 `[AgentRuntime] local runtime initialization failed: … 저장 잠금을
  3000ms 안에 획득하지 못했습니다`가 찍혔다. 관리 실행은 꺼져 있어(`AGENT_RUNTIME_MANAGED_EXECUTION_ENABLED=false`)
  막히는 것은 작업 목록·이벤트·대화 기록 읽기다. 길이 끊긴 곳은 문구였다 — 오류(`AGENT_RUNTIME_SUPERVISOR_RECOVERY_REQUIRED`)와
  준비 상태 문구가 복구 위치를 말하지 않았고, 복구 화면은 그 행을 「알 수 없는 작업공간」으로, 완료 안내를 「실패했던 작업을 다시
  실행하세요」로 보였다. 런타임은 **앱이 시작할 때 한 번만** 초기화되므로 다시 실행해도 계속 실패한다. 이제 두 문구는
  `src/agentRuntimeRecoveryText.ts` 하나를 쓰고, 행 이름은 「에이전트 런타임」, 완료 안내는 「AgentsToZ를 다시 열어야」다
  (`tests/workspace-lease-recovery-dialog.test.tsx`). 자동 회수로 바꾸지 말 것.
- **그 잠금이 남는 길 하나 — 종료 신호를 `process.once`로 잡았다(2026-11-08 실측·수정).** 사이드카 종료는 비동기라
  자식 정리·저널 닫기를 마친 **뒤에야** supervisor 잠금을 푼다. Bun은 `once` 리스너가 한 번 돈 뒤 그 신호를 기본 동작으로
  되돌리므로, 정리 도중 두 번째 SIGTERM/SIGINT가 오면 그 자리에서 죽었다. SIGHUP은 아예 잡지 않아 같은 결과였다. 둘 다
  로그가 남지 않고, 죽은 PID의 `manual` 잠금만 남는다. 실측: 2초짜리 `once` 처리 중 300ms 뒤 두 번째 SIGTERM → 신호 SIGTERM으로
  종료. 리스너 없는 SIGHUP → 신호 SIGHUP으로 종료. `process.on`이면 두 번째 신호를 흡수하고 정리를 끝낸다. 3호 로그에서는
  `[Sidecar] parent N exited` 8번 중 1번 뒤에 잠금이 남았고, 그 뒤 시작 154번이 실패했다. 그때 두 번째 신호를 누가 보냈는지는
  **확인하지 못했다** — 고친 것은 「어떤 반복 신호도 정리를 끊지 못한다」는 성질이다.
  이제 `src/localApiShutdownSignals.ts`가 INT·TERM·HUP(Windows는 INT·TERM)을 계속 잡고, 반복 신호는
  `[Sidecar] SIGTERM again while shutting down …` 한 줄만 남긴다. 종료는 `[Sidecar] shutdown started (<이유>)`로 시작해
  `[Sidecar] shutdown finished in Nms · agent runtime supervisor lease released|kept|not held|not owned at release`로 끝난다.
  **시작 줄만 있고 끝 줄이 없으면 정리 도중 죽은 것이다**(SIGKILL·충돌). 정리 시간은 여전히 24초 상한 안에서 끝나고
  native 쪽 마지막 SIGKILL은 막을 수 없다. 회귀: `tests/local-api-shutdown-signals.test.ts`(실제 프로세스에 SIGTERM 두 번 + SIGHUP).

### 터미널 실행 결과 계약 (iTerm / Terminal.app)

`create window ... command` / `do script` AppleEvent는 터미널 앱의 main run loop가 막히면
수십 초 이상 반환되지 않는다(실측: 같은 앱이 `get version`은 0.05s인데 `count windows`는 25s+ 무응답).
따라서 실행 결과는 **3-상태**로 다룬다.

| 상태 | 조건 | 응답 |
|---|---|---|
| 확인됨 | deadline(4초) 안에 osascript exit 0 | `{success:true, verified:true}` |
| 실패 | deadline 안에 exit≠0 (권한 거부 -1743 등) | `{success:false, error}` |
| **미확인** | deadline 초과 | `{success:true, verified:false, warning}` — 창이 열릴 수도 있으므로 실패로 단정하지 않는다 |

- deadline을 넘겨도 **osascript를 죽이지 않는다.** 전달 중인 AppleEvent가 창을 열 수 있다.
  좀비 누적 방지를 위한 backstop(120초) 이후에만 SIGKILL.
- Tauri 쪽 터미널 커맨드는 반드시 `#[tauri::command(async)]` — sync면 osascript 대기가
  IPC/메인 스레드를 막아 앱 창 전체가 얼어붙는다.
- **같은 규칙이 프로세스를 spawn하는 모든 커맨드에 적용된다.** `git_*`·`list_git_worktrees`가
  sync였던 동안 앱에서만 커밋·머지 후 목록이 수 초간 멈췄고, 그 정지가 "버튼이 안 눌렸다"로
  읽혔다. 새 커맨드가 외부 프로세스를 부르면 async로 둘 것.
- ⚠️ 새 터미널 실행 엔드포인트를 추가할 때 fire-and-forget `spawn(osascript)` + 무조건
  `success:true` 패턴을 다시 쓰지 말 것 (가짜 성공).
- **브라우저 열기도 같은 계약이다 (2026-10-06).** `/api/open-in-chrome`이 바로 그 패턴이었고 —
  spawn 뒤 무조건 `{success:true}` — 휴대폰의 「localhost 열기」가 Chrome 없는 Mac에서도
  「열었습니다」를 돌려줬다. 판정은 `src/browserLaunchVerification.ts`의 `classifyBrowserLaunch`
  한 곳이고 **종류가 둘**이다: `helper`(`open -a`·`rundll32`)는 URL을 넘기고 바로 끝나므로 **종료
  코드가 곧 답**이고 침묵(5초)은 `BROWSER_LAUNCH_NOT_VERIFIED`, `executable`(브라우저 바이너리
  직접 실행 — 배포 프로필 경로)은 **성공하면 계속 떠 있으므로** 마감(1.2초) 뒤 살아 있는 것이
  정상이고 **이른 비정상 종료만** 실패다. 두 종류를 한 규칙으로 덮으면 한쪽이 반드시 거짓말한다.
  프로세스는 죽이지 않는다(살아 있는 그것이 브라우저다). 실패 코드는 `remoteControlActionFailure`가
  **문구째** 통과시킨다 — 일반 「프로젝트 제어를 완료하지 못했습니다」로 떨어지면 정작 사용자가
  할 수 있는 일(그 브라우저가 이 Mac에 없다)이 가려진다.

### tmux 모드 (헤더 `tmux` 토글)

tmux를 쓰는 이유는 하나다: **터미널 창을 닫아도 AI 세션이 죽지 않는다.**
tmux 없이 열면 창을 닫는 순간 Claude/Codex가 작업 중이라도 함께 종료된다.

**토글이 실제로 미치는 범위** — 판정은 `src/terminalDefaults.ts`의 `tmuxReach()` 한 곳만 쓴다.

| 조건 | Claude | Codex / agy |
|---|---|---|
| iterm·terminal·cmux + **bg ON** (기본값) | ❌ `--bg`(Agent View)로 조기 반환 — tmux 경로 미도달 | ✅ tmux |
| iterm·terminal·cmux + **bg OFF** | ✅ tmux | ✅ tmux |
| wsl + **bg ON** (기본값) | ❌ `--bg`로 조기 반환 — tmux 경로 미도달 | ✅ tmux |
| wsl + **bg OFF** | ✅ tmux | ✅ tmux |
| orca / powershell | tmux 경로 없음 (버튼도 숨김) | — |

- 기본값이 `bgMode:true`+`tmuxMode:true`라 **Claude만 쓰는 사용자에게는 토글이 아무 일도 안 한다.**
  이 상태를 헤더에서 점선 테두리 + `tmux (codex·agy)` 라벨로 드러낸다(`data-tmux-reach` 속성으로 검증 가능).
  Claude도 tmux로 띄우려면 `Claude bg`를 꺼야 한다.
- 세션명 = `aiName || name` 을 sanitize 후 30자 컷(`getSessionName`, App.tsx). bypass ⚡ 는
  `<세션명>-bypass` 로 **별도 세션**이 된다.
- **"실행" = 재사용**(`new-session -d` 실패 무시 → `attach-session`), **"새 창" = 파괴 후 재생성**
  (`kill-session` 선행). 복귀 목적으로 "새 창"을 누르면 실행 중이던 세션이 날아간다.
- ⚠️ **세션명 규칙의 정본은 `src/tmuxSessionName.ts` 한 곳이다.** 두 버튼이 같은 세션을 가리켜야
  쌍이 성립한다 — 예전에는 재사용 경로만 워크트리 접미사를, 서버만 `-bypass`를 붙여서 "새 창"이
  아무도 붙어있지 않은 세션을 지웠다. 웹 API·Rust 양쪽 모두 이 규칙을 적용해야 한다.
  **Claude·Codex·agy 모두 같은 규칙을 쓴다** — Codex/agy의 `fresh` 플래그가
  `/api/open-tmux-{codex,agy}`와 Tauri `open_tmux_{codex,agy}` 양쪽에 있어야 앱과 웹이 같게
  동작한다. 한동안 워크트리·bypass 접미사가 Claude 경로에만 있어서 이 문장이 실제로는 거짓이었다.
- ⚠️ **패리티는 소스 grep이 아니라 골든 표로 고정한다.** 구현이 TS와 Rust 두 벌이므로,
  `tests/fixtures/tmux-session-golden.json`을 TS 테스트와 Rust `include_str!` 테스트가 **함께**
  읽어 같은 입력이 같은 세션명을 내는지 검사한다. 새 에이전트나 새 플랫폼 분기를 추가하면
  **그 케이스를 이 골든 표에 함께 추가해야 한다** — 표에 없는 조합은 검사되지 않는다.
  정규식으로 리터럴 개수만 세는 테스트는 두 구현이 서로 어긋나는 것을 잡지 못한다.
- 사용자 조작: `Ctrl-b d`(detach·세션 유지) / `tmux ls` / `tmux attach -t <세션명>`
  (`-d` 추가 시 다른 클라이언트 강제 분리) / `tmux kill-session -t <세션명>`.
- `/api/send-tmux-keys`는 프론트 호출부가 없는 미사용 경로다. 수동으로는
  `tmux send-keys -t <세션> '<text>' Enter`.

### Claude bg ON(기본) — `--bg` 시작과 Agent View, 그리고 에포트 자동 (2026-12-12)

macOS 기본 「Claude 실행」은 `claude --bg '<이름> 작업 시작'`으로 백그라운드 세션 하나를 만든 뒤 고른 터미널에 **Agent View**(`claude agents`)를
연다(App `openClaudeBg` → `openClaudeBgAgentView`: cmux는 `open_cmux_project_agents`, Orca는 `agents`, iTerm·Terminal은 `open_terminal_agent_view`;
헤더의 Agent View 버튼은 cmux에서 `open_cmux_agent_view`). 사람이 일을 맡기는 곳은 Agent View의 작성칸이다.
- **Agent View는 이제 모든 macOS 경로에서 에포트 래퍼(`--agentstoz-effort-cli`) 안에서 뜬다.** 앱(Rust): `open_terminal_agent_view`(macOS 블록,
  `native_terminal_agent_command`)·`open_cmux_agent_view`·`open_cmux_project_agents`(`external_effort_command` + `cmux_agent_command`)·Orca `agents`
  (`orca_agent_command`, 원래 감싸져 있었다). 웹(api-server): `/api/open-terminal-agent-view`(`terminalAgentCli`, 원래)·`/api/open-cmux-agent-view`·
  `/api/open-cmux-project-agents`(`agentCli`). ` agents`는 래퍼의 꼬리 인자로 붙는다. cmux 두 경로는 Claude 실행 파일을 못 찾으면 이제 cmux를
  열기 전에 「Claude CLI 실행 파일을 찾을 수 없습니다」로 멈춘다(`open_cmux_claude`와 같다).
- **`claude --bg '<이름> 작업 시작'`은 그대로 둔다** — 사람의 요청이 아니라 자리표시 문장이라 판정할 것이 없고, Claude 기본 단계로 시작한다.
- 호스트가 Agent View에서 하는 일·하지 않는 일과 실측은 `docs/claude/workroom.md` 「Claude Agent View(`claude agents`)」. 요점: 머리말
  「New sessions: … · <level> effort」과 작성칸을 화면에서 읽고, 다른 단계가 필요하면 Agent View 자신의 `/effort` 상자(이 창에만, 저장 안 됨)로
  바꾼 뒤 사람의 Enter를 넘긴다. **Agent View에서 Ctrl+S는 보기 전환이라 절대 누르지 않는다.**
- 검증: `tests/claude-bg-terminal-integration.test.ts`(세 Rust 경로와 세 웹 경로가 래퍼를 거침), Rust
  `every_macos_claude_codex_and_hermes_launcher_goes_through_the_effort_wrapper`(세 Agent View 경로에서 래퍼를 정확히 한 번).
  ⚠️ 앱 버튼으로 실제 창을 열어 본 것은 아니다 — 래퍼 자체는 격리 tmux에서 실제 Claude 2.1.346로 돌렸다(workroom.md).

## 사이드카 관리 권한은 환경 변수가 아니라 물려준 디스크립터로 (2026-12-17)

원격 제어(`remote-control`)·Viewer 워크룸(`viewer-workroom`)·what-I-said·onboarding·agent-runtime 권한과 소유자 키(`seat-owner`, 2026-12-19)는 앱이 `PORTMGR_SIDECAR_SECRETS_FD` 하나로 넘긴다
(`SidecarSecretsHandoff` in `src-tauri/src/lib.rs`, 읽는 쪽 `src/sidecarInheritedSecrets.ts`). 사이드카가 `delete process.env.X`를 해도
**처음 받은 환경은 커널에 남아 같은 사용자의 아무 프로세스나 `ps -E`로 읽는다**(2026-12-17 실측). 내용은 `이름=<64 hex>` 줄이고,
앱이 spawn 전에 쓰고 쓰기 끝을 닫으므로 사이드카는 EOF까지 한 번 읽고 닫는다. close-on-exec는 그 exec 하나에서만 푼다.
디스크립터가 오면 환경 변수는 무시한다(남은 옛 값이 경쟁하지 않게). 환경 변수 경로는 앱 부모가 없는 dev 서버용으로만 남는다.
소유자 키는 Touch ID 확인을 증명하는 HMAC 키(자리·Screen 범위·결재할 휴대폰·인증키 백업)라 파일에도 없다 — 환경 변수에 있던 동안은 같은 사용자의 프로세스가 읽어 그 증명을 만들 수 있었다.
⚠️ 남은 것: Windows는 아직 환경 변수로 넘긴다. 원격 제어·what-I-said·onboarding·agent-runtime 권한은 앱 데이터의 0600 파일에도 저장돼 있어
같은 사용자는 거기서도 읽을 수 있다 — 메모리에만 있는 Viewer 권한과 소유자 키만 완전히 닫혔다.
검증: `tests/sidecar-inherited-secrets.test.ts`(실제 사이드카를 fd로 띄우고 `ps -E` 확인), cargo `sidecar_secrets_reach_only_the_configured_child_and_never_its_environment`.

## AI 실행 버튼 — 표시는 선택, 설치는 안내

두 가지를 섞지 말 것. **숨김은 사용자의 취향이고, 미설치는 눌렀을 때 알리는 사실이다.**

- **표시 설정**: 헤더 토글 줄의 `AI 표시` 드롭다운에서 claude·codex·agy·hermes를 개별로 끈다.
  판정은 `src/launchAgentVisibility.ts` 한 곳, 저장은 기기별 localStorage
  (`portmanager-hidden-agents`) — 기기마다 설치된 AI가 다르므로 동기화하지 않는다.
  끄면 그 AI의 CLI 버튼과 앱 버튼이 **네 표면 모두**(프로젝트 카드·워크트리 행·상세 패널·헤더)에서 사라진다.
  저장값이 깨졌거나 모르는 이름이면 **조용히 "다 보임"** 으로 떨어진다 — 파싱 실패로 버튼이
  사라지면 사용자는 설정이 아니라 앱이 고장 났다고 읽는다.
- ⚠️ **설치 여부로 버튼을 자동으로 숨기지 말 것.** 말없이 사라지는 버튼은 "이 앱엔 그 기능이
  없다"로 읽힌다. 한 번 그렇게 구현했다가 되돌렸다.
- **Hermes 미설치 판정**: `hermesPresent`는 `~/.hermes` 홈 **과** 실행 파일이 둘 다 있어야 참이다
  (`src/hermesCliPresence.ts`의 `hermesCliPathFromResolved`가 정본 —
  `resolveAgentBin`이 이름 그대로를 돌려주면 미설치). 홈 폴더만 보던 시절, **앱의 어댑터
  설치기가 만든 `~/.hermes`** 때문에 CLI 없는 기기가 "설치됨"으로 판정돼 실행 버튼이 떴고
  누르면 `Executable not found in $PATH`로 끝났다.
- 실행 경로는 spawn 전에 미설치를 판정해 **409 `HERMES_CLI_NOT_FOUND`** 를 돌려주고, 프론트는
  확인된 미설치일 때 요청 없이 바로 안내한다. **이미 떠 있는 Hermes 인스턴스가 있으면 막지
  않는다** — 그 경로는 실행 중인 프로세스의 실행 파일을 재사용하므로 CLI가 필요 없다.
- 앱 버튼과 CLI 버튼이 **같은 판정**을 거쳐야 한다. 앱 버튼만 막으면 터미널 버튼이 대신 죽는다.
- **실행 옵션의 권한 우회는 상세 패널 「Claude 앱에서 열기」에도 적용된다**(VOC 2026-09-11) —
  `/api/open-code-app`의 `bypass` → `claude remote-control --permission-mode bypassPermissions`.
  세션은 프로젝트당 하나라서 **다른 모드로 실행 중인 대화는 재사용하지 않고**
  `CLAUDE_REMOTE_SESSION_PERMISSION_MODE_MISMATCH`(409)로 이유를 말한다. 모드를 지정하지 않는 호출자
  (휴대폰)는 살아 있는 세션을 그대로 재사용한다. Codex·Hermes 앱은 외부에서 권한 모드를 받지 않으므로
  토스트로 「권한 우회는 적용되지 않습니다」라고 밝힌다 — 조용히 무시하지 말 것.
- **워크룸 실행 꼬리는 `src/projectTargetOpen.ts` 하나다(M4, 2026-12-05).** 대상이 정해진 뒤의 「시작(또는 재사용) → 워크룸 창 → 창이 안 열리면 같은 세션을 본창에서」는
  `openProjectTarget`이 한다. 프롬프트가 있으면 직접 시작 한 번(충돌 검토 등), 없으면 `ProjectWorkroomLauncher`(같은 대상·AI의 실행 중 세션 재사용, 불확실한 시작은 같은 requestId로만).
  launcher의 transport는 `localAiTerminalStart`다 — 「Hermes · Claude/Codex」 변형을 start 옆에 싣는다(2026-12-06 수정: 그 전에는 버려졌다, `docs/claude/workroom.md`).
  Hermes의 세 선택은 서로의 세션을 다시 쓰지 않는다 — 자기가 시작한 세션의 변형을 기억하고, 변형을 모르는 세션은 새로 시작한다(같은 문서).
  창이 실패해도 **두 번째 시작은 없다.** 대상 해석(등록 워크트리·`rwt_` 경로 결속 ID)은 그대로 App의 `openProjectTerminal`에 있다. 검증: `tests/project-target-open.test.ts`.
- **「+ 워크트리」 빠른 시작(M4 ⑤, 2026-12-05) — 새 워크트리와 세션이 두 번.** 사이드바 프로젝트 행의 `sidebar-quick-worktree`(가지+ 아이콘)가
  팝오버(`src/ProjectQuickWorktreeStart.tsx`)를 연다. 상세의 실행 줄에는 두지 않았다 — 한 칸이 늘면 줄이 접혀 1024×768 첫 화면의 Codex 버튼이
  음성 도크 아래로 밀린다(`tests/projects-tab-ui.e2e.mjs`가 잡았다). 브랜치 이름은 미리
  만들어져 있고(`az/MMDD-HHmm-xxxx`, `src/workroomQuickBranch.ts` — ASCII라 두 이름 검사를 모두 통과) AI 버튼 하나가 「시작 위치」 호스트
  (`requestWorkroomStartFromWorktree`, 잠금·한도·이름 검사·같은 브랜치 재사용 그대로)로 만들고 `openProjectTarget`으로 연다. 기존 워크트리를
  골라 시작할 수도 있다(세 번). 사이드바 행에 둔 이유: 실제 목록은 V4 사이드바이고 `renderV3Card`는 `false &&` 안의 죽은 코드다(설계 비평 B1).
  - **결과를 모르는 생성은 다시 보내지 않는다.** 묻기 **전에** 이름을 창 메모리에 남기고(프로젝트별), 답이 오면 지운다. 답을 못 받았으면
    같은 이름을 그대로 두고 「같은 이름으로 다시 누르면 이미 만들어졌을 때 그 워크트리를 다시 쓴다」고 말한다 — 호스트가 같은 브랜치의
    워크트리를 `created:false`로 재사용하므로 두 번째 워크트리가 생기지 않는다. 새 이름은 사람이 「새 이름」을 눌렀을 때만.
  - 한도(10개)면 AI 버튼을 끄고 호스트 문구를 보인다. 권장 초과(5개 넘음)는 경고만. 기본 AI(「워크룸 새 세션 AI」)가 첫 버튼, 숨긴 AI는 빠진다.
    **예외(재검토 보완, 2026-12-06)**: 이름 칸에 남긴 이름(답을 못 받은 「모름」, 만들었지만 목록에 없던 「made」)이 그대로 있으면 한도여도 끄지 않는다 —
    다시 누름은 재사용 요청이고 호스트가 한도 검사보다 같은 브랜치 찾기를 먼저 한다(`src/workroomStartFromHost.ts`의 `existingFor` → `refuseAtLimit`).
    그래서 모름 뒤 다시 읽은 목록이 10개를 세도(그 생성이 10번째를 만들었을 때) 안내한 길이 꺼지지 않는다. 그때 한도 문구는 경고색 없이 안내만,
    모름 문구는 「만들어지지 않았다면 한도 때문에 새로 만들지 않는다」로 바뀐다(`quickUnknownText(true)`). 판정은 `quickCreateBlock` 하나다.
  - **거절과 모름을 가른다(리뷰 보완, 2026-12-06).** `quickCreateFailure`가 답을 셋으로 나눈다. ① 호스트가 아무것도 바꾸기 전에 거절한 답
    (`INVALID`·`WORKTREE_LIMIT`·`PATH_TAKEN`·`GIT_UNREADABLE`·`WORKSPACE_LEASE_*`)은 호스트 문구를 보이고 남긴 이름을 지운다. ② `CREATED_UNLISTED`·
    `EXISTING_UNLISTED`는 만들어진 것으로 보고 이름을 남긴다. ③ 그 밖(시간 초과·`GIT_FAILED`·`AGENT_RUNTIME_TARGET_*`·연결 끊김)은 「모름」이다 —
    이름을 남기고 「시작 위치」 목록을 **다시 읽기만** 한다(다시 보내기 아님). Git 저장소가 아닌 폴더(옵션 읽기가 `GIT_UNREADABLE`)는 AI 버튼을 끈다
    — 버튼 자체는 아직 모든 폴더 행에 보인다(행마다 능력을 읽어야 숨길 수 있다). 다시 연 팝오버는 요청이 아직 가는 중이면 그렇게 말하고 **새로
    만드는** 버튼만 막는다 — 「기존 워크트리」를 고르면 바로 시작되고 그 안내(`quickFlyingText`)는 계속 보인다(재검토 보완, 2026-12-06: 전에는
    기존 워크트리까지 이유 없이 꺼졌다).
  - **메인 창의 ⌘N(Mac 밖은 Ctrl+N)이 이 팝오버를 연다**(데스크 리뷰 3921 ⑤a, 2026-12-07). 전에는 ⌘N이 워크룸 창 안에만 있어서 메인 창에서
    누르면 아무것도 일어나지 않았다. 선택한 프로젝트 행의 버튼 옆에, 없으면 화면에 보이는 첫 행의 버튼 옆에 연다(`quickWorktreeShortcutAnchor`).
    열기만 하고 닫지 않으며, 다른 대화상자 위·입력 조합 중에는 반응하지 않는다. Mac 밖에서는 터미널(`.xterm`)의 Ctrl+N을 건드리지 않는다
    (`isMainNewWorktreeKey`, `src/keyboardShortcuts.ts`). 버튼 설명과 「?」 단축키 시트가 이 키를 말한다. 워크룸 창 자체의 ⌘N은 그대로다.
    검증: `tests/keyboard-shortcuts.test.ts`, `tests/projects-tab-ui.e2e.mjs --quick-worktree-only`.
  - **「권한 우회」 표시**(데스크 리뷰 3921 ⑦, 2026-12-07, 코드·격리 빌드 e2e로 확인, 실기 미확인). 워크룸의 「승인 없이 실행」은 기본으로 켜져 있고
    (`terminalOptionDefaults('internal')`), 이 팝오버와 워크트리 행의 「앱 내부 AI」 버튼은 그 값(`bypassPermissions`)으로 AI를 여는데 그렇다는 말이 없었다.
    켜져 있는 동안만 AI 버튼 묶음 끝(`quick-worktree-bypass`)과 「앱 내부 AI」 라벨 옆(`worktree-internal-ai-bypass`)에 작은 「권한 우회」 표(`src/WorkroomBypassTag.tsx`,
    실행 도구 스위치와 같은 warn 토큰)가 붙고, 팝오버의 AI 버튼 설명 끝에 「 · 승인 없이 실행 (권한 우회)」가 붙는다. 스위치는 실행 도구에 그대로다.
    검증: `tests/workroom-bypass-tag.test.tsx`, `tests/projects-tab-ui.e2e.mjs --bypass-tag-only`(켜짐 → 두 자리에 표, 끄면 둘 다 없음).
  - **팝오버가 닫혀도 생성은 끝까지 간다.** Escape나 다른 프로젝트 때문에 닫혀도 요청은 계속되고, 성공하면 누른 AI의 작업 세션을 연다 — 그때 열려 있는
    다른 팝오버는 닫지 않는다. 닫힌 뒤 만난 실패는 본창 토스트(`onLateError`, 「<프로젝트> · <문구>」, 모름이면 `quickUnknownLateText`).
  - **키보드**: 팝오버가 자리를 잡은 뒤(`visibility:hidden` 동안은 초점을 못 받는다) **누를 수 있는** 첫 컨트롤에 초점이 가고, Escape는 연 버튼으로
    돌려준다 — 버튼에 닿기·Enter·Enter = 조작 3. 버튼 이름은 시작 전 「작업」, 실행 중 「작업 세션」이고 「세션」만 쓴 이름은 `tests/ui-glossary.test.ts`가 막는다.
    순서(재검토 보완, 2026-12-06): 기본 AI → 켜진 AI·「⋯」 → 첫 「기존 워크트리」 → 이름 칸 → 대화 상자 자체(`role="dialog"`·`tabIndex=-1`). 옵션이 늦게 와
    초점 둔 버튼이 꺼지면(한도·Git 아님) 다시 고른다. 전에는 꺼진 버튼의 초점이 `<body>`로 떨어졌고, 팝오버는 본문 끝에 포털로 붙어 Tab으로도
    다시 닿지 못했다. 「⋯」는 새로 만들 수 없을 때(한도·Git 아님·생성 중) 꺼지고, 누르면 드러난 AI 가운데 켜진 첫 버튼으로 초점을 넘긴다.
    **사람이 둔 초점은 그 사람 것이다(재검토 후속, 2026-12-06).** 옵션 읽기는 `gh auth status`를 기다려 몇 초 걸릴 수 있다. 그 사이 「⋯」로 드러낸
    AI에서 옵션 도착이 초점을 기본 AI로 되돌려 다음 Enter가 고르지 않은 AI로 새 워크트리를 만들었고, 생성 중 다시 연 팝오버의 이름 칸에서는 치던
    글자가 「기존 워크트리」로 넘어갔다. 이제 자동으로 옮기는 것은 둘뿐이다: 초점 둔 컨트롤이 꺼지거나 사라질 때(대화 상자 자체에 있을 때 포함),
    그리고 옵션이 처음 도착할 때 **한 번** — 아무 AI도 목록도 없어 대신 고른 이름 칸에서 목록의 워크트리로, 그 칸에 키·입력·클릭·다른 초점이 없었을
    때만. 팝오버 안의 키·입력·포인터·초점 이동(`personActed`)이 자동 선택을 끝내고, 「⋯」는 그 한 번을 없앤다.
  - 기존 워크트리 행에서 시작(⑤(b))은 프로젝트 행 → 워크트리 행까지 스크롤 → AI 버튼 = 조작 **3**(1440×900·1024×768 모두, Orca와 같음).
  - 테스터: `check-maintainer-web.ts first-project`(체크 `first-project-app-screen`, 상한 360초)가 이 e2e까지 돌면 `nice -n 10`·부하 평균 약 4에서
    **249초**였다(이 e2e 41.6초, 2026-12-06 1회 측정 — 부하에 따라 늘어난다). 재검토 보완과 후속으로 엔진마다 실행이 16→21개가 된 뒤
    테스터가 돌리는 Chromium 한 번은 56초였고, Hermes 변형 체크로 22개가 된 뒤 58초였다(같은 날 각 1회, 부하 평균 약 5).
  - 이 Mac 본창 전용 — 원격 DTO·휴대폰 경로 없음. 검증: `tests/workroom-quick-branch.test.ts`, `tests/project-workroom-start.e2e.mjs`(재검토 보완의
    Git 아님·한도·「⋯」·한도에 닿은 모름·생성 중 기존 워크트리 다섯 체크는 고치기 전 빌드에서 두 엔진 모두 실패했다. 후속의 두 체크 — 옵션 읽기를 붙든 채
    「⋯」 뒤 초점과 Enter, 생성 중 이름 칸에 친 글자 — 는 `44de4d3dd` 빌드에서 두 엔진 모두 실패했다. `holdOptions()`가 옵션 읽기를 붙든다.
    팝오버의 두 변형·워크트리 행·상세에서 프롬프트 없이 고른 「Hermes · Claude/Codex」가 start에 실리는지 보는 체크는 `c5ee7b30a` 빌드에서
    두 엔진 모두 네 시작 전부 변형 없이 나가 실패했다. 같은 체크에 더한 「Hermes · Claude」 뒤 평범한 「Hermes」 단계는 `25793036f` 빌드에서
    두 엔진 모두 새 세션 대신 Claude 세션을 다시 써 실패했다).
- **워크트리 행은 AI마다 버튼 하나(M4 ⑤, 2026-12-05).** `ProjectLaunchActions`에 `oneClick`을 주면 고르기+「워크룸에서 작업」 대신
  「워크룸 · <AI>」 버튼이 기본 AI부터 셋, 나머지는 「⋯」 뒤에 선다 — 한 번 누르면 그 AI 하나만 시작한다(외부 터미널 설정과 무관하게 워크룸).
  첫 버튼은 예전 `${testId}-workroom` test ID를 그대로 쓴다(클릭 전수 검사 기준선 `tests/click-sweep/desktop.json`이 「사라짐」으로 보지 않게),
  나머지는 `${testId}-workroom-<AI>`, 모두 `data-choice`를 싣는다. 상세 패널(`detail-project-launch`)은 고르기를 유지한다.
  두 모양 모두 처음 AI는 「워크룸 새 세션 AI」 설정이고, 여기서 직접 고르기 전까지 설정 변경을 따른다(설계 비평 minor 9).
  리뷰 보완(2026-12-06): 접근 이름은 보이는 글자 그대로(`aria-label` 없음 — 음성 제어가 「워크룸 · Codex CLI」로 부른다), 누른 버튼만 「연결 중…」·`aria-busy`,
  「⋯」는 드러난 AI 가운데 **켜진** 첫 버튼으로 초점을 넘긴다(없으면 켜진 첫 AI — 재검토 보완 2026-12-06: 자격 정보 없는 「Hermes · Claude」에
  넘기면 초점이 `<body>`로 떨어졌다). 자격 정보가 없는 Hermes 변형은 꺼지고 한 줄(`${testId}-hermes-variant`)로 이유를 말한다. AI를 모두 숨기면
  기본 AI 하나와 `WORKROOM_LAUNCH_ALL_HIDDEN_TEXT` 한 줄이 남는다(`splitWorkroomLaunchChoices`의 `allHidden`).
  검증: `tests/project-launch-actions.e2e.mjs [chromium|webkit]`(default-ai·pick-kept·one-click·more-skips-unavailable·more-fallback), 스모크의
  워크트리 실행은 `data-choice`로 누른다. WebKit은 375px 폭에서 네이티브 `<select>`를 min-height와 무관하게 23px로 그린다 — 그 높이만 44px 규칙에서
  빼고 결과 JSON에 적는다(버튼은 두 엔진 모두 44px). 이 스크립트를 WebKit에서 처음 돌린 2026-12-06에 드러난 기존 상태이고 고치지 않았다(Mac 앱도
  WebKit(WKWebView)이라 같게 보일 것으로 추정 — 앱에서 확인하지 않았다).

## 데스크톱 앱으로 보내기 — Antigravity 앱 · `@` 앱 받는 곳 · MCP `task` (2026-10-08)

AI 앱은 넷이다: Codex 앱(codex) · Claude 앱(claude — 기존 `claude remote-control` 경로, **`claude://` 폴더 링크를 쓰지 말 것**) ·
Hermes 앱(hermes) · **Antigravity 앱(agy, 새로 추가)**. 경로는 `/api/open-code-app` 하나이고 본체는 `openCodeAppResponse`(api-server.ts)다.

- **Antigravity 앱은 실행·앞으로 가져오기만 한다.** Antigravity.app 2.0(`com.google.antigravity`, `antigravity://`)은 에이전트 허브라
  asar 안에 폴더 인자 처리도, 바깥에서 받는 첫 요청 입력도 **없다**(asar로 확인). 그래서 응답은 언제나 `projectApplied:false`·
  `taskApplied:false`이고 화면은 「Antigravity 앱을 열었습니다 · 프로젝트는 앱에서 선택하세요」(확인 못 했으면 「실행을 요청했지만 확인하지
  못했습니다」)라고 말한다. 응답의 `projectNote`는 「프로젝트는 앱에서 선택하세요」뿐이다 — 열렸는지는 `launchVerified`가 말하고, OPS·MCP 결과는
  이 note를 `warnings`에 다시 넣지 않는다(`message`에 이미 있다). 판정은
  `src/antigravityAppLaunch.ts`: `/Applications`·`~/Applications` → `mdfind`(3초, **비동기** — `spawnSync`는 사이드카 전체를 멈춘다; 못 찾은 결과는
  30초 기억) 순으로 찾고, 없으면 409 `ANTIGRAVITY_APP_NOT_FOUND`
  (**버튼을 자동으로 숨기지 않는다** — 누를 때 알린다), `SSH_*`를 뺀 env로 `/usr/bin/open -b com.google.antigravity`를 10초까지 기다린다 —
  exit 0 = 확인됨, 그 밖 = 502 `ANTIGRAVITY_APP_LAUNCH_FAILED`, 시간 초과 = `launchVerified:false` 경고(죽이지 않는다). macOS 밖은 501
  `ANTIGRAVITY_APP_UNSUPPORTED_PLATFORM`.
- **작업 요청(`task`)은 Codex만 받는다.** `codex://threads/new?path=…&prompt=…`가 입력칸을 **채울 뿐 보내지 않는다** —
  `taskApplied:'prefilled'`·`selectionVerified:false` — **채우도록 요청했다**는 뜻이지 채웠다는 확인이 아니다(화면 문구도 「요청했습니다 · 앱에서
  확인한 뒤 보내기」). ⚠️ **채울지는 인코딩한 링크 길이로 정한다**(`codexTaskFitsDeepLink`): 4,000바이트 **그리고** 링크 8,192자
  (`CODEX_DEEP_LINK_MAX_CHARS`, `buildCodexDesktopDeepLinkCommand`의 한도). 한글 1바이트가 `%XX` 3자라 4,000바이트 한글은 ~12,000자다 —
  바이트만 보던 동안 2,700바이트(한글 900자) 작업이 「채울 수 있음」으로 판정돼 Codex가 아예 열리지 않고 코드 없는 500이 났다. 넘으면 프롬프트
  없이 열고 `taskApplied:false`·`taskReason:'too-large'`. 링크를 만들지 못하면 400 `CODEX_DESKTOP_DEEP_LINK_INVALID`(문구 있음)이다.
  `/api/open-code-app`의 사전 검사는 `checkOpenCodeAppRequest`(순수 함수, 테스트가 그것을 직접 부른다). Claude·Hermes·Antigravity 앱은 `taskApplied:false`·`'unsupported-app'`이고, 데스크톱 화면이
  **열기 전에 클립보드에 복사**하고 그렇게 말한다. 검사는 워크룸 지시와 같은 규칙(`src/codeAppTask.ts` — 제어 문자 거절·앞 `!` 거절).
  권한 우회는 Claude 앱만 받고 나머지는 경고한다.
- **이미 열린 대화의 아젠투지 세션 번호.** 로컬 프로필 MCP의 `agentstoz_use_managed_sessions`에 목적지 기기의
  `portId` 또는 `target: "ops"`를 넘긴다. `sessionNumber`를 생략하면 해당 등록의 현재 세션 번호를 열거하고,
  `atzs_…` 번호를 넘기면 그 대화만 최신 인벤토리에서 다시 찾는다. 공유 장기기억 ID는 여러 기기에서 같을 수 있고
  프로젝트 ID는 기기별 등록으로 해석한다. Workroom의 기록상 같은 대화를 재개하면 번호를 유지한다. 정확한 Codex 앱
  스레드와 확인된 Paseo 연결도 같은 형식으로 나온다. 다른 세션으로 자동 대체하지 않는다. 작업 전달에는 반환된
  실행 환경의 기존 권한과 연결이 필요하다. 이 조회 도구 자체는 세션을 열거나 지시를 보내지 않는다.
- **워크룸 `@` 받는 곳에 앱 네 개가 있다(Mac 화면 전용).** 「받는 곳」 선택에 `워크룸 CLI`/`앱` 묶음이 갈리고 앱 값은 `app:<agent>`
  (`src/workroomAppRoute.ts`). 보내면 같은 핸드오프 글을 만들어 **어느 앱이든 먼저 클립보드에 복사**하고(Codex 채우기의 백업), 새 경로
  `POST /api/agent-runtime/app-dispatch`(`{targetId, agent, task?, bypass?}`만)로 넘긴다. `task`는 **링크에 담기는 Codex일 때만** 싣는다 — 받지도
  않는 앱이 크기 검사(24,000바이트)에 걸려 열리지 않던 결함이 있었다. Codex는 작업이 없어도 `mode:'new'`(옛 대화를 다시 열지 않는다).
  화면은 폴더 경로를 모르므로 경로 몫 1,024자를 남겨 두고 판정하고, 서버가 실제 경로로 다시 판정한다. 버튼·확인창 첫 줄은 「보내기」가 아니라
  실제 동작(「Codex 앱 입력칸에 채우기」·「<앱> 열고 작업 복사」)을 말하고, `#` 언급이 앱에 가지 않는다는 것도 **확인 전에** 말한다.
  사이드카가 targetId를 **새로** 해석해 `openCodeAppResponse`를 프로세스 안에서 부르고(자기 HTTP 재호출 없음), 응답에서 로컬 경로를
  지운다. 에이전트 런타임 관리 권한이 있어야 하고 Rust `is_allowed_agent_runtime_route`가 이 경로만 POST 64KiB·응답 75초로 허용한다
  (Bun `idleTimeout` 90초 안쪽). 영수증(`workroom-app-route-receipt`)이 실제로 일어난 일(채우기 요청/복사/복사 실패/실행 미확인)을 말하고,
  초안은 **클립보드에 확실히 담겼을 때만** 비운다(Codex 채우기는 확인되지 않으므로 근거가 아니다). 실패 문구는 클립보드에 복사돼 있다는 사실도
  말한다. 64KiB를 넘는 요청과 Rust 프록시가 **보내기 전에** 거절한 오류(`WORKROOM_APP_DISPATCH_PRE_SEND_ERRORS`, 문장이 lib.rs에 있는지 테스트가
  지킨다)는 「결과를 받지 못했다」가 아니라 실패다 — 보낸 뒤 응답을 못 받은 경우만 「확인하지 못했다」.
- **MCP `agentstoz_use_open_code_app`(계약 1.31.0)**: agy는 앱 표면에서 Antigravity 앱을 띄운다. 선택 `task`(사이드카와 같은 24,000바이트,
  앞 `!` 거절)는 앱 표면에서는 Codex에만 채워지고(링크에 담기에 길면 `taskReason:'too-large'`), `mode=prepare|reopen`과는 함께 쓸 수 없다.
  **Orca 표면(계약 1.85.0, 2026-11-06)**: Claude·Codex·agy는 task를 받아 **새 탭**을 그 요청을 첫 메시지로 넣어 시작한다
  (`taskApplied:'initial-prompt'`) — 아래 「Orca 첫 요청」. Hermes만 거절한다(`chat -q`는 한 번 답하고 끝난다 → 워크룸을 쓴다).
  ⚠️ **Codex + task는 MCP가 `mode:'new'`를 명시해 보낸다** — 옛 호스트는 `new`를 파싱 단계에서 거절하므로, task를 버리고 옛 대화를 다시 여는
  부작용이 생기기 **전에** 멈춘다(echo 검사만으로는 부작용을 막지 못했다). 다른 MCP 도구에 `task`를 주면 거절한다(조용히 버리면 빈 워크룸이 성공으로 보고된다). **두 경계가 같은
  규칙을 쓴다** — `parseAgentsToZUseLaunchOptions`를 MCP 서버와 호스트 파서가 함께 부른다(`AGENTSTOZ_USE_CODE_APP_TASK_*`).
  호스트 응답은 `taskApplied`(+`taskReason`·`taskNote`)를 되돌려 주고, 받지 못한 task는 `warnings`에도 적는다. ⚠️ **MCP 서버는 task를 보냈는데
  `taskApplied`가 없으면 `AGENTSTOZ_USE_HOST_OUTDATED`로 실패시킨다**(옛 호스트는 task를 버리고 옛 대화를 다시 연다). `mode=new`에 `mode:"new"`가
  돌아오지 않을 때도 같다. 예전에는 prepare가 아닌 모든 Codex 결과를 `reopened`로 보고했다 — 이제 실제 mode를 그대로 넘긴다.
  지시문 첫 2,000자 안에 「‘<프로젝트>를 <CLI>로 워크룸에서 시작’ → start_workroom_session / ‘<프로젝트>를 <앱>에서 열어’ → open_code_app(…, task)」가 있다.
- **이번 범위 밖**: 휴대폰 포털·LAN QR 페이지·커뮤니티 다른 기기 경로에는 앱 받는 곳이 **없다**(패널이 `remote`이거나 기기 `@` 경로면 앱 선택지를
  숨긴다 — 그 앱은 사람이 보고 있는 Mac이 아니라 연결한 Mac에서 뜬다). 음성 도크의 AI 선택은 아직 아니다.
- 검증: `tests/antigravity-app-launch.test.ts`, `tests/workroom-app-route.test.ts`, `tests/agentstoz-use-ops-surface.test.ts`(두 경계가 같은 입력을
  거절), `tests/agentstoz-use-code-app-mode.test.ts`, `tests/control-profile-surface-api.test.ts`(전달 본문·echo), `tests/workroom-orchestration-guards.test.ts`
  (HOST_OUTDATED·2,000자), Rust `workroom_app_dispatch_uses_exact_post_route_with_bounded_size_and_wait`, `tests/workroom-usability.e2e.mjs`의 앱 시나리오.
  ⚠️ 실제 앱(Antigravity·Codex 프리필·WKWebView 클립보드)으로는 아직 확인하지 않았다. `/api/open-code-app`의 앱 실행 분기 자체(spawn)는
  여전히 테스트가 실행하지 않는다 — 실행 전 판정(`checkOpenCodeAppRequest`·`planCodeAppTask` + 실제 `buildCodexDesktopDeepLinkCommand`)과
  공개 본문(`workroomAppDispatchPublicBody`)만 함수로 직접 검사한다.

### 오래 켜진 데스크톱 앱 — 「새 버전이 아직 반영되지 않았다」 알림과 확인 뒤 다시 시작 (2026-11-10)

**실측(3호, 2026-11-10)**: Codex 앱(`/Applications/ChatGPT.app`, `com.openai.codex`, 빌드 24141)이 11월 4일부터 켜져 있었고, Sparkle이
11월 6일에 26.1029.61003(24614)을 이미 받아 `~/Library/Caches/com.openai.codex/org.sparkle-project.Sparkle/Installation/<id>/<id>/ChatGPT.app`에
풀어 두었다(설치는 앱이 종료될 때). 「Codex 앱에서 열기」는 딥 링크를 **그 옛 프로세스**에 넘기므로 사람은 옛 앱·옛 모델을 봤고, 새로 연
CLI 창(Orca)에는 새 모델이 보였다. 아무도 이유를 말해 주지 않았다. 판정·문구·다시 시작은 `src/desktopAppFreshness.ts` 한 곳(순수, 효과 주입),
실제 읽기는 `src/desktopAppFreshnessHost.ts`다.
- **신호 셋(전부 읽기 전용)**: ① `installed-newer` — `lsappinfo info -only CFBundleVersion <pid>`가 주는 **실행 당시** 빌드가 디스크의
  Info.plist보다 오래됨. lsappinfo 값이 실행 시점의 스냅샷인 것은 실행 중에 Info.plist를 바꾸고 `lsregister -f`까지 한 시험 앱으로 확인했다(100 그대로).
  ② `update-pending` — 앱의 업데이터가 **더 새로운** 번들을 받아 둠: Sparkle은 위 `Installation` 트리(깊이 3·디렉터리 32번 상한),
  Squirrel.Mac은 `~/Library/Caches/<id>.ShipIt/ShipItState.plist`(JSON)의 `updateBundleURL`. ⚠️ ShipIt 상태 파일은 설치가 끝난 뒤에도 **남는다**
  (Claude가 그렇다 — 지워진 `update.hbDCr5x`를 가리킴). 그래서 그 번들이 실제로 있고 대상 경로가 같고 버전이 **더 높을 때만** 센다.
  Squirrel 판정은 실제로 대기 중이던 VS Code(1.136.1 실행 · 1.145.2 대기)로 맞췄다. ③ `bundle-changed-after-launch` — 실행 당시 빌드를 못 읽을
  때만, Info.plist가 실행 후 1분보다 늦게 바뀜(약한 사실이라 「앱 파일이 바뀌었다」고만 말한다). **오래 켜져 있다는 것만으로는 알리지 않는다.**
  버전 비교는 점 구분 숫자만 — 숫자가 아니면 주장하지 않는다. 프로세스 목록을 못 읽으면 `unknown`(「안 켜져 있음」이 아니다).
- **문구**: 「Codex 앱이 11월 4일부터 켜져 있어 11월 6일에 받아 둔 새 버전(26.1029.61003)이 아직 적용되지 않았습니다. 앱을 다시 시작하기
  전에는 새 버전·새 모델이 보이지 않을 수 있습니다.」 — 새 모델이 **있다**고 단정하지 않는다(업데이트 내용은 모른다).
- **어디서 말하나**: `/api/code-app-launch-options`(Codex)와 `/api/open-code-app` 성공 응답(Codex 모든 모드·Claude·Antigravity)에 **낡았을 때만**
  `appFreshness`·`staleAppNotice`가 붙는다(링크를 넘기기 **전에** 읽기 시작 — 받는 프로세스에 대한 말이므로). 화면: 「이 프로젝트에서 작업」 칸,
  「Codex 앱에서 열기」 선택 창, 「다른 앱·새 대화 열기」의 열기 결과(토스트 + 알림 칸), 워크룸 `@` 앱 전달 영수증. MCP `open_code_app`은
  `warnings`에 문구를 싣는다. 읽기는 3초 기억(프로젝트를 넘겨 볼 때마다 ps·lsappinfo를 다시 돌리지 않게), 실측 약 100ms.
- **「<앱> 다시 시작」 — 확인 뒤에만, 자동으로는 절대 안 한다.** `POST /api/desktop-app/restart {agent, pid, confirm:true}`. `confirm !== true`면
  **아무것도 읽거나 잠그기 전에** 428로 거절하고, `pid`가 알림이 가리킨 그 프로세스가 아니거나(이미 다시 켜짐) 더는 낡지 않았거나 두 개가 켜져
  있으면 손대지 않는다. 종료는 ⌘Q와 같은 **AppleEvent**(`if application id … is running then tell … to quit` — `is running` 가드가 없으면
  이미 꺼진 앱을 띄웠다 끈다)이고 **어떤 신호도 보내지 않는다**(SIGKILL은 물론 SIGTERM도). 앱이 종료를 물으면 사람이 앱에서 답한다.
  osascript는 10초 넘게 답이 없어도 죽이지 않는다(120초 backstop은 osascript만). 그 프로세스(pid + 시작 시각 — pid 재사용 방지)가 사라지기를
  기다리고, 대기 업데이트가 있었으면 **설치기가 번들을 바꿀 때까지** 기다린 뒤에야 `open -b`로 연다(먼저 열면 옛 번들이 다시 뜬다). 결과는 3-상태:
  확인됨(새 프로세스가 새 버전으로 실행) / 실패(이유 — 자동화 권한 -1743이면 시스템 설정 위치와 ⌘Q 안내, -128 취소, `open` 실패) / 미확인
  (닫히지 않음 → **다시 열지 않음**, 업데이트 적용 미확인, 새 프로세스 미확인). 기다림은 모두 75초 예산 안이고, 종료·열기 명령의 10초 한도는
  그 밖이라 최악 약 80초다(Bun `idleTimeout` 90초 — 넘으면 화면은 「결과를 받지 못함」 미확인). 경로가 예외로 끝나면 종료 AppleEvent를 보내기 **전**이면
  실패(아무것도 종료하지 않음), 보낸 **뒤**면 미확인이다(`desktopAppRestartExceptionBody`) — 앱이 이미 닫혔을 수 있는데 「실패」라고 하지 않는다.
  Sparkle의 「N월 N일에 받아 둔」 날짜는 스테이징 폴더 mtime과 Info.plist mtime 중 늦은 쪽이다 — 전체 압축 업데이트는 파일에 빌드 날짜 mtime을 남긴다.
  Codex는 다른 데스크톱 Codex 자동화와 같은 전역 잠금(`codex-desktop-global-v2`) 안에서만 돌고, 도는 동안 그 앱의 `/api/open-code-app`은 409다.
  `open`·osascript는 Dock 같은 환경(`macosAppInstallHelperEnv`)으로 — 사이드카의 PORTMGR_* 토큰이 다시 뜬 앱에 넘어가지 않게.
  **MCP 도구·휴대폰 동작·워크룸 경로 어디에도 이 경로가 없다**(테스트가 지킨다) — 데스크톱 화면에서 사람이 누를 때만.
  첫 실행 때 macOS가 「AgentsToZ가 ChatGPT를 제어하려 합니다」 동의를 물을 수 있다 — 그 동안은 미확인으로 끝날 수 있다.
- **이어 열기 ↔ 새 대화를 정직하게**: 기본 의도(`prepare-or-reopen` — 확인된 최근 대화를 다시 연다)는 **바꾸지 않았다**. 결과가 `reopened`면
  「새 대화가 아니라 이 프로젝트의 기존 Codex 대화를 이어서 열도록 요청했습니다」(`codexDesktopLaunchNotice`·`projectCodexLaunchMessage`·MCP
  `codexOpenModeSummary`)라고 말한다 — 예전 「확인된 Codex 프로젝트 대화를 … 여는 요청」은 새 대화로 읽혔다. 「이 프로젝트에서 작업」 칸에
  최근 대화가 있으면 「Codex 앱에서 새 대화」(`mode:'new'`, 응답 mode가 `new`가 아니면 실패로 말한다)가 「이어 열기」 옆에 생긴다.
  선택 창의 「새 Codex 앱 대화 열기」도 그대로 `mode:'new'`다. ⚠️ 여기서 「새 대화」는 데스크톱 `mode:'new'`(새 입력칸 딥 링크)다 —
  휴대폰의 「새 대화」(`intent:'new'`, 고정 첫 메시지를 보내 대화를 만든다)와 다른 경로다.
- **Hermes는 빠졌다**: AgentsToZ가 프로젝트마다 자기 Hermes 프로세스(`--user-data-dir`)를 띄우므로 「그 Hermes 앱」 하나를 번들 ID로 종료할 수 없다
  (엉뚱한 프로젝트 창이 닫힌다). Claude 앱도 같은 판정을 받지만 Claude **대화의 모델**은 `claude remote-control` CLI 프로세스가 정한다 — 앱이 낡았다는
  알림은 앱 화면에 대한 말이다. Antigravity는 이 Mac에 없어 실측하지 못했다(같은 일반 규칙만 적용).
- 검증: `tests/desktop-app-freshness.test.ts`(판정·사실 읽기 가짜 fs·확인 게이트·모의 시계 다시 시작·문구·워크룸 영수증),
  `tests/project-launch-actions.e2e.mjs`(진짜 React — 새 대화 버튼·이어 열기 문구·알림·거절하면 아무것도 안 보냄·수락하면 한 번·다른 프로젝트로
  결과가 넘어가지 않음, 375/1024·밝게/어둡게). ⚠️ **실제 앱을 종료·재시작해 보지는 않았다**(이 작업 중 사용자의 Codex 앱을 건드리지 않았다) —
  AppleEvent 종료·자동화 동의 창·Sparkle 설치 대기·`open -b` 재실행은 실기 미확인이다.

## 「내 기기와 연결」 — 필요한 것 모두 설치 (2026-10-08)

설정 화면 「내 기기와 연결」의 맨 위가 **「한 번에 설치하기」 카드 하나**다(`src/OnboardingInstallAll.tsx`, 판정은
`src/onboardingInstallAllPlan.ts`). NH 디자인 앱(nhdesign-usher)의 「필요한 것 모두 설치」를 옮긴 것이고, 예전의 단계별
준비 목록·상황 선택·도구 표·동행 프롬프트는 전부 「자세히 보기 · 하나씩 준비하기 · 직접 설치」(`onboarding-step-by-step`)
안으로 접었다(지운 것이 아니다 — 설치 앱이 아닌 웹에서는 펼친 채 열린다). 상태 확인 실패(`loadError`)는 접힌 칸 밖에 둔다.

- **버튼은 새 설치기를 만들지 않는다.** 이미 있는 검증된 설치 도우미 둘 — Codex(`onboardingCodexInstallHost`, Apple Silicon의
  고정 패키지 또는 winget)·GitHub CLI(`onboardingGithubHost`) — 를 같은 `onboarding_management_request` 경로로
  **status → review → install → 읽기**로 차례대로 돌린다. Rust·사이드카는 바꾸지 않았다. 리뷰 신선도(5분)·`expectedRevision`·
  다른 창에서 진행 중인 설치 기다리기·중단된 설치(`interrupted`)는 호스트 규칙 그대로다.
- ⚠️ **진단이 「없음」이라고 증명한 도구만 돌린다**(`installAllRunnable`). 있는 도구를 다시 돌리면, 로그인 확인이 애매한 기기
  (`CODEX_HOME`·`GH_TOKEN` 등)에서 호스트가 `needs-review`로 끝나 누를 때마다 「설치 실패」가 됐다(검토에서 재현). `unknown`은
  없는 것이 아니다.
- ⚠️ **저장된 「installed」 영수증만 보고 건너뛰지 않는다** — 그 뒤 지워졌을 수 있다. 호스트의 probe가 있는 것은 내려받지 않고 넘긴다.
- 한 도구가 실패해도 다음 도구는 돈다. 호스트가 「이 기기 지원 안 함」이라 답한 도구는 다시 제안하지 않고, 아무것도 설치하지
  못했으면 「모두 설치했습니다」라고 **말하지 않는다**(`installAllSummary`).
- 완료 문구는 「Codex·GitHub CLI 설치 완료」다 — 동기화·선택 도구까지 끝났다고 읽히는 「필요한 것 모두」로 쓰지 말 것.
- 로그인은 사람이 한다: 설치 뒤 진단이 **`needs-login`인 도구만** 그 자리에서 로그인 패널을 연다(Codex 로그인 도우미는 Mac 전용).
  「자세히 보기」의 준비 목록은 **펼쳤을 때만** 마운트한다 — 접힌 채 같은 패널이 하나 더 돌면 서로의 revision을 낡게 만든다.
- Mac의 프로그램 준비 화면을 열면 현재 설치된 앱과 CLI를 읽기 전용으로 확인한다(`MacSetupHost.inventory`).
  앱은 설치와 실행을 구분하고, CLI는 버전 명령이 성공했을 때 실행 확인으로 표시한다. 자동 확인은 설치·앱 실행을 시작하지
  않으며 기존 준비 작업의 결과와 요청 ID를 보존한다.
- 이 앱은 StrictMode로 돈다. 비동기 결과를 막는 `alive` 플래그는 **effect 안에서** true로 세울 것 — ref 초깃값으로 두면 StrictMode의
  첫 정리가 false로 만든 채 남아 진행 표시가 「준비 중…」에서 멈춘다(e2e가 실제로 잡았다).
- Claude Code·Antigravity·Hermes·Supabase CLI는 아직 자동 설치하지 않는다(검증된 설치 도우미가 없다). 「자세히 보기」의 명령 복사로 남는다.
- 검증: `tests/onboarding-install-all.test.ts`(실제 두 호스트 + 가짜 효과: 순서·재실행 무중복·지워진 도구 재설치·실패 격리·지원 안 함·
  옛 앱·다른 창 설치 기다리기·시간 초과·화면 구조), `bun tests/onboarding-install-all-ui.mjs`(실제 브라우저 390px: 진행 표시·완료·로그인
  패널·새로고침 무설치. `ONBOARDING_UI_CSS=<vite 빌드 css>`를 주면 두 테마 스크린샷). 실제 앱 설치 화면에서는 아직 눌러 보지 않았다.

## Mac 준비 — 「지금 할 일」 한 문장 · 동시 설치 · 암호 창 한 번 (2026-11-20)

헬프데스크 「프로그램」 단계와 「내 기기와 연결 → Mac 준비」가 쓰는 `MacSetupPanel`/`MacSetupHost`/`macSetupEffects`.
테스트폰 앱(`~/forcs/work/테스트끝판왕`, 1.0.10 `phone/onboard.py`)의 「한 번에 설치」를 벤치마크해 옮겼다. 목표는
「화면이 하라는 대로만 따라 하면 설치 성공」이다.

- **사람 차례는 한 문장.** 행에 `turn {where, what, detail, later}`가 붙는 동안만 카드 맨 위에 「Mac 화면 · 지금 할 일」로
  보인다. 문장은 `MAC_SETUP_TURNS`의 고정 문장뿐이다 — `read()`가 다른 값을 `MAC_SETUP_RECORD`로 거절한다(설치 출력·경로·
  비밀번호가 저장 파일에 들어갈 길이 없다). 큐가 끝나거나 앱이 재시작되면 `status()`가 turn을 지운다.
- **두 줄로 돈다.** 사람 줄(개발자 도구·Node.js 묶음 → Hermes 앱)은 한 번에 하나, AI 줄은 독립 설치를 먼저 최대 3개
  (`MAC_SETUP_PARALLEL`) 동시에. 앞 단계(`macSetupDependencies`: node → codex·claude·vercel·gws, git → hermes)가
  사람을 기다리다 끝나지 못하면 뒤 단계는 **시도하지 않고** `missing` + 「○○ 준비가 끝나면 설치해요」로 남는다.
  예전에는 첫 `needs-action`에서 큐 전체가 `break`해 GitHub·Supabase CLI까지 사람을 기다렸다.
- **암호 창 한 번.** `installSystem`이 Node.js pkg를 먼저 받아 digest·서명·Gatekeeper를 확인하고, `softwareupdate --list`로
  개발자 도구 라벨을 찾은 **뒤에** `osascript … with administrator privileges` 한 번으로 둘 다 설치한다(설치 창 클릭 없음).
  macOS가 암호 창을 그리고 암호를 가진다 — 앱·AI는 ok/cancelled/failed만 안다. 스크립트·안내문은 run-handler 인자로
  넘겨 AppleScript 소스에 끼우지 않고, 라벨(`commandLineToolsLabel`)·pkg 경로는 엄격한 정규식 통과 후 작은따옴표로만 넣는다
  (`macSetupAdminScript`). 결과는 창의 대답이 아니라 probe로 판정한다. 취소는 `MAC_SETUP_ADMIN_CANCELLED` → 다음 「이어하기」가
  다시 묻는다. `softwareupdate`에 라벨이 없거나 그 설치 뒤에도 Git이 없을 때만 예전 `xcode-select --install` 창(안내 문장을 창보다
  **먼저** 띄운다 · 「설치」→「동의」 · 나중에 하기 가능). Node 받기가 실패해도 개발자 도구는 진행한다(`allSettled`).
  ⚠️ 마커 `/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress`는 목록 조회부터 **관리자 설치가 끝날 때까지** 유지하고
  (지우면 root의 `softwareupdate --install`이 라벨을 못 찾을 수 있다), `O_EXCL`로 **우리가 만든 경우에만** 지운다.
- **「나중에 하기」**(`operation:'later'`)는 그 행의 기다림만 끊는다(행 전용 AbortController). 암호 창(`later:false`)은 앱에서
  건너뛰지 않는다 — 창의 「취소」가 그 역할이다. revision은 매 행 갱신마다 바뀌므로 cancel처럼 비교하지 않는다.
- 누르기 전 `macSetupPlanSummary`가 「빠진 프로그램 N개를 AI가 동시에 · 직접 할 일: Mac 암호 창 1번」을 보여 준다.
  진행 중 compact(헬프데스크)에는 GitHub·Supabase **가입 페이지 고정 링크**만 띄운다(미리 계정 만들기).
- ⚠️ **새 Mac에서 `/usr/bin/git`·`/usr/bin/python3` 등은 껍데기다** — `--version`만 실행해도 「명령어 라인 개발자 도구를
  설치하시겠습니까?」 창이 뜬다. 「내 기기와 연결」 진단이 화면을 여는 것만으로 이 창을 띄우고 있었다. 이제
  `macStubIsSafeToRun`(`src/macDeveloperToolsStub.ts`)이 `xcode-select -p`를 먼저 본다. 새 진단·probe도 이것을 거칠 것.
- **2026-12-11: 껍데기 가드를 진단 밖의 모든 경로로 넓혔다** (`src/macDeveloperToolsGuard.ts`). DMG만 받은 새 Mac(개발자 도구 없음)에서
  작업공간 잠금(git)·테스터 상태/ensure(python3)·Antigravity 워크룸 상태줄·주간 사용량 상태줄(python3)이 껍데기를 그대로 실행해
  설명 없는 설치 창을 띄웠다(잠금은 호출마다 다시). 판정은 `xcode-select -p`(진짜 바이너리, 창을 띄우지 않음)를 30초 캐시로 본다 —
  헬프데스크에서 도구를 설치하면 앱을 다시 열지 않아도 켜진다.
  - **`GIT_PATH`**: 도구가 있으면 예전 그대로 `/usr/bin/git`. 없으면 Homebrew git, 그것도 없으면 앱 데이터의
    `bin/git-developer-tools-guard.sh`(매 호출마다 `xcode-select -p` → 통과하면 `exec /usr/bin/git`, 아니면 쉬운 문장 + 127). 62곳의
    `GIT_PATH` 호출과 시작 때 경로를 받아 간 서비스가 모두 이 하나로 막힌다(경로를 바꾸지 않으므로 재시작 없이 도구 설치를 따라간다).
  - **잠금**: `gitExecutable:null`은 「git을 실행할 수 없음」이다 — 아무것도 실행하지 않고, `.git`이 없는 폴더는 폴더 잠금, Git
    체크아웃(하위 폴더 포함)은 `WORKSPACE_LEASE_GIT_UNAVAILABLE`(「헬프데스크 › 프로그램에서 Git 설치」)로 거절한다. ⚠️ 체크아웃을 폴더로
    취급하지 말 것 — 형제 워크트리가 동시에 쓰게 된다(기존 fail-closed 유지). 휴대폰에는 **코드를 늘리지 않고**
    `WORKSPACE_LEASE_IO` + 새 문장으로 보낸다(휴대폰 정규화기 규칙).
  - **python3**: 해석기 선택기가 껍데기를 건너뛰고 이유(`mac-developer-tools`)를 남긴다 → 테스터 문구가 「Git 설치하면 Python도
    함께」를 말한다. 주간 사용량은 `python`을 매번 묻는 함수로 받아 껍데기면 연결을 거절(상태줄을 쓰지 않음), Antigravity 상태줄은 생략.
    원격 테스터 분할 수신 Mac은 실행하지 않고 `missingTool`·`developer-tools-missing`으로 답한다.
  - 그 밖에 맨 `git`을 PATH로 부르던 곳(테스터 등록 조회·저장소 origin·what-I-said 수집·SDK 준비·프로젝트 디스패치·상태 묶음·
    `projectGitRead`)도 `macSafeGitCommand`를 거친다. 남긴 예외는 이 앱 자체 빌드 파이프라인(`macOS*Pipeline.ts`, 원래 도구 필요)뿐이고,
    `tests/mac-developer-tools-guard.test.ts`가 소스 전체에서 새 직접 호출을 막는다.
- **2026-12-19: 도구 없는 새 Mac(Tart VM)에서 처음 돌려 보고 빠진 곳을 막았다.** 「새 프로젝트」가 폴더만 만들고 장기기억은 영어
  원문 오류(`Command failed: git … xcode-select: note`)로 실패했으며 설치 창이 떴다. 위 검사가 `src/`와 `api-server.ts`만 봐서 저장소
  루트의 `project-memory-server.ts`·`repository-workflow-server.ts`와 Rust 앱(`lib.rs`)의 맨 `git`을 놓쳤다. 이제 루트 `.ts`도 검사하고,
  Rust는 `src-tauri/src/mac_git.rs`의 `runnable`을 거친다(순서·문구는 TS와 같고 시험이 비교한다).
  - **장기기억**: `.git`이 없는 폴더는 그 폴더가 기억 루트라 git 없이 만든다. 워크트리(`.git`이 파일)는 어느 체크아웃의 사본인지 git만
    알므로 거절하고, 체크아웃의 **새** 기억도 거절한다 — 신원은 origin에서 나오는데 git 없이 만들면 무작위 신원이 되어 다른 기기의 같은
    저장소 기억과 갈라진다. 이미 있는 기억과 「기존 기억에 합류」는 그대로 된다.
  - 「저장소 다시 만들기」는 `.git`을 지운 뒤 `git init`을 부르지만, 도구 없는 Mac에서는 그 전에 작업공간 잠금이
    `WORKSPACE_LEASE_GIT_UNAVAILABLE`로 거절해 이력이 남는다(VM에서 4651로 확인).
- **옮기지 않은 것:** 테스트폰의 접근성 대신 누르기(axauto)·화면 안내 카드·주황 화살표(axcoach)는 서명된 네이티브 도우미와
  컴퓨터 유즈 동의 계약이 필요해 이번에 넣지 않았다. 대신 클릭이 필요한 창 자체를 없앴다(개발자 도구는 softwareupdate,
  Node는 installer, 앱은 curl 설치라 격리 속성이 없어 「열기」 확인창이 없다).
- 검증: `tests/mac-setup.test.ts`(동시 진행·암호 창 묶음·나중에 하기·turn 정리·라벨/스크립트 검증, 실제 effects를 가짜
  softwareupdate·osascript로: 받기 → 묻기 순서·취소 ≠ 성공·이미 있으면 묻지 않음, 껍데기 판정), `bun tests/mac-setup-ui.mjs`
  (Chromium·WebKit × 390·1120: 미리보기 → 지금 할 일 → 나중에 하기 → 이어하기). 실제 새 Mac의 암호 창·softwareupdate 설치는
  아직 돌려 보지 않았다.

## Orca 실행 표면 (플로팅 / 워크트리 내부)

헤더의 선택(`orcaLaunchMode`)은 **AI 실행과 로컬 미리보기 둘 다**에 적용된다.
판정은 `src/orcaFloatingTerminal.ts`의 `shouldUseOrcaFloatingTerminal()` 한 곳만 쓴다.

| 모드 | AI(Claude/Codex/agy) | 로컬 미리보기(Orca 탭) |
|---|---|---|
| 플로팅 | Orca Floating Workspace 터미널 | `tab create --worktree id:global-floating-terminal` |
| 워크트리 내부 | 해당 Orca 프로젝트 안의 터미널 | `tab create --worktree path:<워크트리>` |

- 경로가 없는 전역 바로가기는 모드와 무관하게 항상 플로팅이다.
- 플로팅 탭은 저장소에 매이지 않으므로 `repo add`를 하지 않는다 → git이 아닌 폴더에서도 열린다.
- **`selector_not_found` 폴백**: Orca가 추적하지 않는 경로(등록 안 된 저장소·일반 폴더)는 워크트리
  셀렉터가 없어 `terminal create --worktree path:<경로>`가 실패한다. 이때 실행을 실패로 끝내지 않고
  저장소에 매이지 않는 Floating으로 열고, `fallbackNotice`로 표면이 바뀐 사실과 복구 방법을 알린다.
  폴백 경로도 플로팅 재사용 규칙을 그대로 거치므로 클릭할 때마다 탭이 늘지 않는다
  (`isOrcaWorktreeSelectorMissing`, `src/orcaWorktreeSupport.ts`).
- 숨김 경로(`.claude/worktrees/`) 경고는 **워크트리 내부 모드에서만** 낸다. 플로팅은 경로에
  매이지 않으므로, 워크트리가 Orca 사이드바에 안 보이는 저장소에서도 미리보기가 뜬다.
- ⚠️ **Orca CLI는 `{ok:false}`를 stdout에 내면서 종료 코드 1로도 끝난다(1.4.194 실측).** Rust `orca_run_json`이
  종료 코드만 보고 빈 stderr를 `unknown`으로 뭉개던 동안, 닫힌 플로팅 탭의 `terminal_handle_stale`이 stale로
  분류되지 않아 그 에이전트의 「실행」이 매번 「탭을 확인하지 못했습니다 (unknown)」로 막혔다(2026-09-12).
  이제 `orca_cli_failure_message`가 stdout의 JSON 오류를 먼저 읽고 `code`를 보존한다 — `selector_not_found`
  폴백이 코드에 기대므로 메시지만 남기지 말 것. TS는 macOS에서 osascript `exit 0`으로 같은 JSON을 읽어서
  이 결함이 앱(Rust)에만 있었다.

- **Windows Tauri도 Windows용 환경을 전달한다 (2026-11-07).** `orca_run_json`은 `src-tauri/src/orca_cli_env.rs`에서 환경을 비운 뒤 플랫폼별 허용 목록을 적용한다. macOS의 기존 7개 변수는 유지하고, Windows는 APPDATA·LOCALAPPDATA·USERPROFILE·시스템·임시 경로와 Windows PATH만 받는다. Windows에서 macOS 목록을 쓰면 `orca status`부터 `runtime_unavailable: APPDATA is not set`으로 실패한다. API의 Windows 경로는 이미 별도 허용 목록을 사용한다. Electron·에이전트 자격 환경은 양쪽 모두 전달하지 않는다. 모듈의 Rust 검사는 Windows 네이티브 자식의 APPDATA 전달과 불필요한 변수 제거를 확인한다.
- **Windows Orca 셸을 플로팅 여부로 추정하지 않는다 (2026-11-08).** 실제 Floating 터미널이 PowerShell인 기기에서 WSL용 `/mnt/` 명령이 실패했다. Windows는 네이티브 실행 파일과 실제 작업 경로를 PowerShell EncodedCommand로 전달해 cmd·PowerShell 양쪽에서 동작하게 한다. `\\?\` 드라이브 및 UNC 접두사는 Orca 경로 선택 전에 정규화하며, 작은따옴표·달러·공백·한글 경로를 실제 두 셸의 자식 프로세스로 검증한다. macOS 명령은 유지한다.

### Orca 첫 요청 — 붙여 넣기를 사람에게 넘기지 않는다 (2026-11-06)

계기: Orca에 Claude 세션을 열고 「지시문을 직접 붙여 넣어 달라」고 사람에게 넘겼다. 위임과 결과 확인이 함께 끊겼고,
디자인 연구는 시작되지 않았는데 아무도 알아차리지 못했다. 그래서 `/api/open-orca-agent`가 선택 `task`를 받는다.
- 정본은 `src/orcaAgentTask.ts`의 `orcaAgentTaskArgs`다. `normalizeCodeAppTask`로 앱과 같은 검사(24,000바이트, 앞 `!`, 제어 문자)를
  거친 뒤 `aiTerminalPromptArgs`의 인자 모양을 쓴다(claude/codex `-- <task>`, agy `-i <task>`). Hermes 같은 다른 에이전트는
  `CODE_APP_TASK_INVALID`로 거절한다.
- 인자는 명령 **끝**에 붙는다(`externalCliEffortCommand`의 `trailingArgs`). 에포트 PTY 래퍼를 거칠 때는 래퍼 argv 끝에서
  `externalCliCommandLine`이 다시 따옴표로 감싼다 — Codex는 `-c tui.status_line` 뒤에 프롬프트가 온다(`--` 뒤 옵션은 프롬프트가 된다).
- **task가 있으면 플로팅 탭을 재사용하지 않는다** — 열려 있던 탭은 요청을 받지 못한다. 두 재사용 지점(첫 시도·`selector_not_found` 폴백)이
  모두 `!taskArgs`를 본다. Windows는 `ORCA_TASK_UNSUPPORTED`로 거절한다(래퍼가 darwin 전용).
- Orca의 Codex에는 `mode:'new'`를 붙이지 않는다 — Orca는 옛 대화를 다시 열지 않으므로 echo할 mode가 없다.
- MCP echo 검사: `taskApplied:'initial-prompt'`는 **surface가 orca-floating·orca-worktree일 때만** 받아들인다. 앱 표면이 같은 값을 말하면
  `AGENTSTOZ_USE_HOST_OUTDATED`다(`agentsToZUseUnconfirmedOptions`).
- 「탭을 시작했다」는 완료가 아니다. 결과는 그 탭에서 확인한다(결과까지 읽어야 하면 `create_team` orca-worktree 팀원이 `terminal send`·읽기를 갖는다).
- 검증: `tests/orca-agent-task.test.ts`, `tests/agentstoz-use-ops-surface.test.ts`(두 경계), `tests/workroom-orchestration-guards.test.ts`(echo),
  `tests/orca-floating-reuse.test.ts`(task면 재사용 안 함), `tests/control-profile-surface-api.test.ts`.

## Herdr 실행 표면 (2026-11-06)

헤더의 터미널 선택에 `herdr`가 있다(macOS만 — Herdr의 Windows 빌드는 베타라 Windows 선택지에는 없다). Herdr(herdr.dev,
Apache-2.0)는 코딩 에이전트용 터미널 멀티플렉서다. 백그라운드 서버가 터미널을 들고 있고, 일반 터미널 앱에서 띄운 TUI 클라이언트가
거기에 붙는다. 사이드바가 판마다 에이전트 상태(working·blocked·idle)를 보여 준다. AI 버튼(Claude·Codex·agy·Hermes)·HOME 터미널·
「에이전트 보기」가 모두 사이드카 `POST /api/open-herdr-agent` **하나**로 간다. 앱도 이 경로를 `127.0.0.1:3001`로 직접 부르고
Rust 명령은 없다. 판정은 `src/herdrLaunch.ts`(순수, 효과 주입), 효과는 `src/herdrLaunchHost.ts`에 있다.

0.9.5 실측(격리 HOME, 3호):
- **CLI는 서버를 띄우지 않는다.** 서버가 없으면 모든 명령이 `server_not_running`이다. 첫 `herdr` 클라이언트가 `herdr server`를 자기
  자식으로 띄운다.
- **판의 셸은 호출한 CLI가 아니라 서버의 환경을 물려받는다**(호출자 env에 넣은 값이 판에 없음을 확인). 그래서 ⚠️ **사이드카가 서버를
  직접 띄우면 안 된다.** 그러면 PORTMGR_* 능력 토큰과 에이전트 세션 표식이 모든 판으로 샌다. 서버가 없으면 Terminal 창에서 `herdr`를
  실행해 터미널의 로그인 환경으로 띄운다. 그 osascript도 Dock과 같은 환경(`macosAppInstallHelperEnv`)으로 부른다 — Terminal이
  꺼져 있으면 osascript가 띄운 Terminal이 그 환경을 물려받는다.
- `workspace create --cwd … --label … --focus` → `.result.root_pane.pane_id`. `pane run`은 **성공하면 아무것도 출력하지 않는다**(종료 코드 0).
  실제 바이너리 통합 테스트가 이것을 잡았다. 그래서 `parseHerdrResponse`는 오류 본문 없는 exit 0을 빈 결과로 본다.
- 에이전트가 뜨면 1~2초 안에 `agent list`·`pane get`에 `agent:"claude"`와 `cwd`가 나온다(argv로 판정 — 이름이 `claude`인 스크립트도
  잡힌다). 오류는 `{error:{code,message}}` + exit 1이다. `status server`는 서버가 있든 없든 exit 0으로 `key: value` 줄을 낸다.

흐름(`launchInHerdr`): ① `status server`. `endpoint_compatible: no`(CLI 갱신 뒤 옛 서버)면 409로 멈춘다. ② `ps`로 로컬 클라이언트 창을
센다(하위 명령 없는 `herdr`, `--session`만 허용, `--remote`는 제외). 서버가 없거나 창이 0개면 Terminal 창을 **한 번** 열고, 서버와 그
클라이언트가 보일 때까지 15초 기다린다. 창이 있으면 그 창을 띄운 `.app`(부모를 거슬러 찾는다)을 앞으로 가져온다. `ps`를 못 읽으면 창을
열지도, 있다고 주장하지도 않고 경고만 한다. ③ **같은 폴더에서 같은 종류의 에이전트가 이미 있으면 `agent focus`만 한다.** 실행 중인
TUI에 명령을 다시 보내지 않는다. 「새 창」(`newWindow`)은 이 재사용을 건너뛴다. ④ 아니면 작업공간을 만들고 `pane run`으로 `agentCli()`
명령(절대경로 + 우회 플래그 + 에포트 래퍼, Hermes는 우회 플래그 없음)을 보낸 뒤, `pane get`으로 10초까지 감지를 기다린다. 감지되면
`launchVerified:true`, 아니면 실패가 아니라 `false` + 「시작을 확인하지 못했습니다」다(터미널 3-상태 계약). 요청은 `withHerdrLock`으로
한 번에 하나씩 처리해 더블클릭이 작업공간을 둘 만들지 않게 한다.

- Herdr가 없으면 400 `HERDR_NOT_INSTALLED`이고, 앱은 **사람이 확인한 뒤에만** 설치한다(아래 「앱 안 설치」). 실행만으로는 설치하지 않는다. 찾는 순서는 PATH → 설치 스크립트 기본값
  `~/.local/bin` → `/opt/homebrew/bin`·`/usr/local/bin`·`~/.cargo/bin`·mise shim이다(Dock에서 뜬 앱의 PATH에는 `~/.local/bin`이 없다).
- CLI 호출 env는 HOME·PATH·USER·LANG·TMPDIR·XDG_CONFIG_HOME만 쓴다(`herdrCliEnv`). Herdr 판 안에서 띄운 사이드카가 물려받은
  `HERDR_SESSION`·`HERDR_SOCKET_PATH`로 다른 세션을 건드리지 않게 하려는 것이다.
- `--bg`·tmux 토글은 Herdr에서 감춘다(`isClaudeBgAvailable`·`tmuxReach`). Herdr 사이드바가 이미 에이전트 보기다. 「에이전트 보기」 버튼은
  `client`(창만 앞으로)로 간다. 실행 정책은 `reuse-or-new`다(`agentLaunchPolicy`).
- **아직 아닌 것**: 팀 작전 팀원 표면(`teamLaunchSurfacesFor`가 Herdr를 내놓지 않는다), 휴대폰 원격 실행, 음성 도크의 AI 선택, Windows.
  클라이언트 수 판정은 세션을 가리지 않는다 — 다른 Herdr 세션의 창도 「창 있음」으로 센다.
- 검증: `tests/herdr-launch.test.ts`(파서·재사용·창 한 번·서버 미시작·자동화 거절·버전 불일치·감지 실패·ps 불가·판 명령 실패·env·
  AppleScript 인용), `tests/herdr-launch.integration.test.ts`(**실제 Herdr**, 격리 HOME + 비공개 tmux 클라이언트 + `claude` 이름의 가짜
  에이전트: 서버 시작 → 감지 → 두 번째 클릭 재사용, 작업공간 1개. `HERDR_TEST_BIN=<herdr 경로>`가 없으면 건너뛴다).
- **⚠️ Herdr 판에는 에포트 래퍼를 쓰지 않는다 — 에이전트 자체를 띄운다(`herdrAgentCommandLine`).** 2026-11-06 설치 앱으로 Test1111111111을
  열어 보니(실제 Terminal.app 창 + 사용자 HOME의 Herdr) Claude는 떴는데 `pane get`에 `agent`가 없고 `agent list`가 비어 「시작을 확인하지
  못했습니다」가 났다. `--agentstoz-effort-cli` 래퍼(`src/externalCliEffortHost.ts`)가 에이전트를 **자기 PTY 안에서** 돌려서, 판의 앞
  프로세스가 `agentstoz-api-sidecar`이기 때문이다(`pane process-info`로 확인). 그러면 확인·두 번째 클릭 재사용(`agent list`)·Herdr
  사이드바의 에이전트 상태가 **모두** 깨진다. 같은 `claude`를 그냥 띄우면 1초 안에 `claude`로 잡혔다. 그래서 Herdr **TUI** 판은
  절대경로 + 권한 우회 플래그만 쓰고, 자동 에포트는 TUI 판에 적용되지 않는다(권고만 — 손으로 친 CLI도 심이 `HERDR_PANE_ID`를 보고 붙인다).
  가짜 `claude` 바이너리로 한 통합 테스트는 래퍼를 거치지 않아 이것을 못 잡았다. 고친 뒤 같은 프로젝트로 실제 재확인: 첫 클릭
  `launchVerified:true`, 두 번째 클릭 `reused:true`(같은 판).
- **Herdr 앱은 다르다 — 2026-12-12부터 앱의 탭은 래퍼 안에서 돈다(`herdrAppAgentArgv`).** 위 측정은 TUI의 `pane get`·`agent list`였다.
  앱의 herdr-core는 판의 프로세스가 아니라 **프로그램이 스스로 알리는 상태(OSC 7501)** 로 에이전트를 안다(herdr-core 0.1.22 `hc --help`
  「Status comes from the program's OSC 7501」, 앱 0.1.18 `ls`의 `app` 칸 주석 「What the agent reported (OSC 7501 `app`)」; Claude Code
  2.1.x는 그 질의를 보낸다 — 바이너리 문자열로 확인). 호스트는 CLI의 출력과 사람의 입력을 바이트 그대로 넘기므로 질의·답·보고가 모두 통과한다
  (`tests/external-cli-effort.test.ts`의 OSC 7501 왕복 PTY 테스트). 그래서 앱의 `detected` 확인·사이드바·첫 `task`가 그대로일 것으로 **추정한다**.
  herdr-core가 치는 첫 `task`가 Enter에서 크기가 정해지는지는 **확인하지 않았다** — 글과 Enter가 한 덩어리로 오면 래퍼는 판정 없이 그대로
  통과시킨다(검토 2026-12-13). 실기에서 첫 요청을 넣어 열었을 때의 단계를 본다. ⚠️ 실제 Herdr 앱에서는 아직 돌려 보지 않았다 — 창에서 「시작을 확인하지 못했습니다」가 뜨면
  이 판단이 틀린 것이니 `herdrAppAgentArgv`의 `wrap`을 빼면 예전으로 돌아간다. `tests/herdr-app-launch.test.ts`가 TUI 경로는
  `herdrAgentCommandLine`만, 앱 경로는 `herdrAppAgentArgv` + `herdrAppEffortLine`을 쓰는지 본다.

### 앱 안 설치 — `herdr`가 없을 때 (2026-11-06)

사람이 「앱이 직접 설치」를 골랐다 — Homebrew가 없는 Mac에서 `brew install herdr` 안내는 그대로 실패했고(Test1111111111 오류 보고),
처음 쓰는 사람에게 터미널을 요구하지 않으려는 것이다. Herdr 실행이 `HERDR_NOT_INSTALLED`를 받으면 `HerdrInstallDialog`
(`src/HerdrDialogs.tsx`)가 `GET /api/herdr/install`로 **버전·출처·위치**를 보여 주고, 「설치하고 계속하기」가 `POST {expectedVersion}`을
보낸 뒤 **누른 그 실행을 다시 한다.** 규칙은 `src/herdrInstall.ts`(순수), 효과는 `herdrLaunchHost.ts`의 `fetchBytesBounded`·
`placeExecutableNoClobber`·`herdrBinaryVersion`.
- herdr.dev 자신의 `install.sh`가 하는 일을 **내려받은 스크립트를 실행하지 않고** 한다: `https://herdr.dev/latest.json`(공식 설치기와
  `herdr update`가 읽는 것)에서 이 Mac의 자산(`macos-aarch64`/`macos-x86_64`)을 골라, 그 매니페스트의 SHA-256과 맞을 때만
  `~/.local/bin/herdr`에 둔다. `curl | sh`는 쓰지 않는다.
- 자산 주소는 `https://github.com/herdrdev/herdr/releases/download/`로 시작해야 하고 `..`·공백·`?`·`#`가 없어야 한다. 버전·SHA-256 형식이
  틀리면 매니페스트 오류다(추측하지 않는다). 크기 상한 매니페스트 1MB·바이너리 200MB.
- 확인한 뒤 새 릴리스가 나왔으면 설치하지 않고 409 `HERDR_INSTALL_VERSION_CHANGED` — 사람에게 다시 묻는다.
- **덮어쓰지 않는다**: 임시 이름(`wx`, 0755)에 쓰고 `link`로 옮긴다. 그 사이 누가 `herdr`를 두었으면 `exists`로 그것을 남긴다(`already-there`).
  끝에 `--version`이 `herdr <버전>`을 답해야 성공이다. 요청은 `withHerdrLock` 안에서 하나씩.
- 검증: `tests/herdr-app-launch.test.ts`의 설치 묶음(대상·SHA 일치·주소 제한·버전 변경·체크섬 불일치 시 쓰지 않음·기존 파일 보존·
  `--version` 실패·실제 임시 폴더의 no-clobber). 실제 herdr.dev 매니페스트 + GitHub 자산으로 **임시 위치**에 설치·재설치(already-there)를
  확인했다(2026-11-06, 0.9.5). 이 Mac의 `~/.local/bin/herdr` 0.9.5는 같은 절차로 사람이 승인해 넣었다.

### Herdr 앱 (`dev.herdr.app`) — 「다른 앱·새 대화 열기」의 「Herdr 앱에서 열기」 (2026-11-06)

Herdr에는 TUI(`herdr`, 위)와 **별개 제품인 앱**이 있다(GPUI 창, `herdr-core`의 클라이언트). 사람은 「둘 다 있으면 둘 다 쓸거야」라고 했다 —
그래서 헤더의 실행 위치 Herdr는 TUI 그대로 두고, 앱은 프로젝트 상세의 「다른 앱·새 대화 열기」에 `detail-herdr-app`으로 더했다(macOS만).
누르면 `HerdrAppChoiceDialog`가 Claude/Codex/Antigravity/Hermes 새 탭(숨긴 에이전트는 빠진다)·「프로젝트 공간만 열기」·「새 공간으로」를
묻고 `POST /api/open-herdr-app`을 보낸다. 판정은 `src/herdrAppLaunch.ts`(`openInHerdrApp`, 효과 주입).
- **실측(Herdr 0.1.13)**: 앱 바이너리(`/Applications/Herdr.app/Contents/MacOS/Herdr`)가 곧 `herdr-app` CLI다. `ls`는 창의 공간 JSON,
  `do <명령> '<JSON 하나>'`는 창 명령이다. `space.new {name, folder, tab, argv, task, machine}`·`tab.new {name, space, folder, argv, task}`가
  `{space, tab, terminal}`을 답한다. **실패도 JSON(`{"error"}`)이고 exit 0일 때가 있다** — 그래서 판정은 종료 코드가 아니라 JSON이다.
  창이 없으면 모든 호출이 exit 2 `no Herdr window`. argv는 `zsh -lic '"$@"; exec "$0" -li'`로 돈다(로그인 셸 → 에이전트 → 셸).
  터미널 env는 호출자가 아니라 `herdr-core`의 것이다(프로브에서 `CLAUDECODE`·`PORTMGR_*`가 없었다). 앱은 그래도 맨 env로 연다.
- 흐름: `ls` → 창이 없으면 앱을 열고 500ms마다 최대 20초 기다린다(못 뜨면 504 `HERDR_APP_NOT_READY`) → 이 폴더의 로컬 공간
  (`machine` null, 폴더 또는 realpath 일치)이 있으면 **그 공간에 새 탭**, 없거나 「새 공간」이면 `space.new` → `space.select`·`tab.select`
  (실패는 경고) → 앱을 앞으로 → 다시 `ls`로 그 공간에 새 터미널이 있고, 에이전트를 띄웠으면 **Herdr가 그 터미널의 에이전트를 알아봤는지**
  (`app`, 실측 `claude-code` — 셸만 있는 터미널은 비어 있다) 최대 10초 확인한다. 못 보면 실패가 아니라 `launchVerified:false` + 경고다.
  실행할 것이 없고 공간이 있으면 그 공간만 보여 준다. 에이전트 명령은 TUI와 같은 `herdrAgentCommandLine`(권한 우회는 Hermes 제외)을
  **2026-12-12부터 에포트 래퍼 안에서**(`herdrAppAgentArgv` — 위 「Herdr 앱은 다르다」) 띄운다. 팀 작전의 Herdr 앱 팀원도 같은 함수다.
- 앱이 없으면 400 `HERDR_APP_NOT_INSTALLED` + herdr.dev 안내다. 앱은 설치하지 않는다(DMG — 사람이 응용 프로그램 폴더로 옮긴다).
- 검증: `tests/herdr-app-launch.test.ts`(창 없음 → 열고 기다림, 준비 안 됨, 공간 재사용 → 새 탭, 다른 기계 공간 제외, 실행 없음 → 선택만,
  새 공간 강제, exit 0 JSON 오류, 미확인, 읽을 수 없는 목록). **실제 Herdr 앱 창**에서 임시 폴더로 새 공간 → 두 번째는 같은 공간 새 탭
  (`reusedSpace:true`, 둘 다 `verified:true`) → `space.close`로 정리, 남은 공간 0을 확인했다(2026-11-06). 실제 프로젝트(Test1111111111)로
  Claude 새 공간 → 같은 공간 새 탭, 둘 다 `app: claude-code`·`verified:true`(라우트와 같은 의존성을 묶은 하네스). 앱 버튼 자체를 눌러 보지는 않았다.
- **아직 아닌 것**: 팀 작전·휴대폰·음성 도크에서 Herdr 앱, Windows. 같은 폴더 공간이 둘이면 첫 번째에 연다.

## 「다른 앱·새 대화 열기」의 에포트 자동 — 앱마다 AI가 어디서 돌고 무엇이 강도를 바꾸나 (2026-12-13)

소유자 요구(2026-12-12): 에포트 자동은 앱이 내놓는 모든 실행 표면에서 동작해야 한다. 이 행의 앱은 AI가 도는 곳이 제각각이라 쓰는 길도 다르다.
터미널 쪽(실행/새 창, iTerm·Terminal·tmux·cmux·Orca)은 위 「Orca 실행 표면」·「Herdr 실행 표면」과 `docs/claude/workroom.md`의 CLI 행이 정본이다.

| 버튼 | AI가 도는 곳 | 에포트를 바꾸는 길 | 상태 |
|---|---|---|---|
| Claude 앱 | 아젠투지가 파이프로 띄운 `claude remote-control --spawn=session`(`src/claudeRemoteConversation.ts`, PTY 호스트 밖) — 대화는 Claude 앱에서 한다 | 데스크톱 에포트(컴퓨터 유즈 선택창, 「대화 한정」 표시가 있을 때만) | 데스크톱 에포트 담당 영역 |
| Codex 앱 | Codex 앱 | 데스크톱 에포트(Codex 대화 기록으로 다음 턴 확인) | 데스크톱 에포트 담당 영역, 실기 1회(2026-11-23) |
| Hermes 앱 | Hermes 앱 | 데스크톱 에포트 — 보조 대화 탭의 기존 「모델·에포트 짝」만 고른다(에포트 메뉴로 공용 프리셋을 바꾸지 않음) | 제공자 비교 보강(아래), 실기 미확인, 울타리 원본 D6 |
| Antigravity 앱 | Antigravity 앱(에이전트 허브) | 데스크톱 에포트 — 「대화 한정」 표시가 있는 항목만 | 같음 |
| Herdr 앱 | Herdr 앱 탭 안의 CLI(아젠투지가 `herdrAppAgentArgv`로 띄움) | **CLI 에포트 호스트**(터미널과 같은 `--agentstoz-effort-cli`, 2026-12-12) | 실기 미확인 |
| Paseo 앱 | Paseo 데몬의 에이전트 | 데스크톱 에포트(컴포저 선택창) · Live 플러그인 | 데스크톱 에포트 담당 영역 |
| Aside에서 열기 | **없음** — 프로젝트 주소를 Aside 브라우저에 열 뿐이다 | 없음 | 적용 대상 아님(아래) |
| Buzz 채널로 열기 | Buzz 앱이 직접 돌리는 에이전트(`buzz-acp`) | 없음 | 적용 못 함 — 대화상자가 7개 언어로 말한다(아래) |

- **Herdr 앱**: 탭 안 프로그램이 곧 아젠투지가 넘긴 CLI라 터미널과 같은 호스트가 첫 Enter마다 강도를 맞춘다(위 「Herdr 앱 (`dev.herdr.app`)」).
  Herdr TUI(`herdr`)는 여전히 호스트 밖이다 — TUI는 판의 맨 앞 프로세스로 에이전트를 알아본다(2026-11-06 실측).
- **Aside**: `openProjectInAside`(`src/openPreferredBrowser.ts`)는 `open_preferred_browser`로 프로젝트 주소(실행 중인 localhost 또는 배포 주소)만
  연다. 대화도 AI도 시작하지 않는다. 설치본(Aside 2.0.2650.118, `at.studio.AsideBrowser`)을 읽기만 해서 확인했다: Chromium 브라우저이고,
  `Info.plist`의 URL 형식은 `http`·`https`·`file`뿐이며, 스크립트 사전(`scripting.sdef`)은 Chromium 표준(창·탭·주소·JavaScript)이라 모델·에포트·
  대화 항목이 없다. Aside 안의 AI는 사람이 직접 여는 호스팅 채팅이고 아젠투지가 이름을 아는 대화가 아니다. 그래서 에포트 자동은 Aside에
  적용되지 않는다. 대상을 지어내지 않는다.
- **Aside가 닫혀 있을 때 프로젝트를 열기** (2026-12-13): 설치된 앱의 새 프로필에서 AppKit이 시작 완료를 보고한 뒤에도 일반 탭이
  생기기까지 시간이 걸렸다. 닫혀 있으면 Tauri의 `open_preferred_browser`가 Chromium의 `--new-window` 시작 인자로 주소를 한 번 전달한다.
  이미 실행된 앱은 기존 URL 열기 경로를 쓴다. 다른 곳에서 앱을 시작하고 있으면 준비를 기다린 뒤 주소를 전달한다.
  화면은 요청이 끝날 때까지 같은 주소의 열기 버튼을 잠근다. 처리 중인 요청을 포함해 최대 네 건을 접수한다. 앞선 요청이 끝나면 접수 순서대로 앱 상태를 확인하고 다음 주소를 전달한다.
  차례를 60초 안에 받지 못한 요청은 전송하지 않고 다시 여는 방법을 알린다. 「주소 열기를 요청했습니다」가 표시되면 Aside에서 실제 탭 주소를 확인한다.
  [Chromium의 시작 옵션](https://chromium.googlesource.com/chromium/src/+/a771c0b220a3c12454cd814f0033f249355793af/chrome/common/chrome_switches.cc)
- **macOS의 브라우저 열기 응답**: Aside와 선호 브라우저의 Tauri 열기, 로컬 `/api/open-browser`의 Launch Services 요청은 보조 명령의 응답을 최대 5초 기다린다.
  성공은 주소 전달 요청이 접수됐다는 뜻이다. 즉시 거절과 응답 미확인을 구분한다. 응답이 늦을 때는 앱을 종료하거나 주소를 자동으로 다시 보내지 않는다.
  Ego Lite를 선택하면 설치 앱의 번들 ID `com.citrolabs.ego.lite`로 주소를 전달한다.
  Ego Lite는 macOS의 **기본값**일 뿐이라 설치되지 않은 새 Mac에서는 어떤 링크도 열리지 않았다(2026-12-19, 새 Mac VM의 첫 가입·저장소 준비).
  사람이 브라우저를 고르지 않았고(`preferredBrowserWasChosen()`) Ego Lite가 **확실히 거절**했을 때만 시스템 기본 브라우저로 한 번 연다(`fallbackToSystem`).
  응답 미확인이면 대신 열지 않는다 — 같은 주소가 두 번 열린다. 고른 브라우저는 다른 것으로 바꾸지 않는다.
  설치형 Mac 앱은 진행 중인 열기를 포함해 네 건을 접수하고, 시작 중이면 AppKit 완료와 750ms의 이벤트 수신 준비 시간을 기다린 뒤 후속 주소를 한 건씩 전달한다.
  시작 확인은 최대 25초이고 대기 중인 요청은 60초 안에 차례를 받지 못하면 주소를 보내기 전에 만료한다.
  서명된 Ego Lite 0.6.4.33 사본의 격리 프로필에서 시작 중 요청한 네 주소를 각각 한 번씩 열었다.
  초기 설정을 거치지 않은 프로필에서는 macOS 응답과 브라우저 창이 있어도 안내 화면이 주소 열기를 넘겨받지 않았다.
  프로젝트 화면은 처음 주소 열기 응답이 오기 전에 요청한 각 주소와 실패한 주소에 「같은 주소 다시 열기」를 제공한다.
  버튼은 다른 프로젝트를 보고 있거나 브라우저 설정을 바꾼 뒤에도 원래 주소를 Ego Lite로 한 번 전달한다.
  재전송 여부는 사용자가 정하며 실제 탭은 Ego Lite에서 확인한다.
- **Buzz**: 「Buzz 채널로 열기」는 채널을 만들거나 잇고 Buzz 앱을 앞으로 가져올 뿐이다. 채널의 에이전트는 Buzz 앱이 `buzz-acp`(ACP 에이전트 풀)로
  직접 돌리고, 강도는 Buzz가 에이전트마다 저장한 값(`persist_agent_effort_level`)을 세션을 만들 때 한 번 ACP `session/set_config_option`
  (thought_level)으로 넣는다(Buzz.app 0.5.20 바이너리 문자열로 확인, 읽기 전용). 그래서 맞는 길이 없다: 아젠투지가 띄우는 CLI가 없어 호스트도
  시작 플래그도 없고, Buzz의 에이전트 설정을 바꾸면 그 에이전트의 모든 채널 기본값이 바뀌어 「이 대화만」 규칙에 어긋난다(게다가 이미 열린 세션에는
  닿지 않는다). 조용히 두지 않고 대화상자가 말한다: `BUZZ_EFFORT_NOTE`(`src/buzzProjectContract.ts`, 7개 언어, `buzz-effort-note`).
- **「승인 없이 실행 (권한 우회)」**: 우회는 CLI 명령줄에 그 CLI의 플래그(`AGENT_BYPASS_FLAG`, Hermes는 없음)를 더할 뿐이다. 호스트·에이전트·실행 파일은
  같고, 첫 요청 플래그 계획도 같다. 워크룸의 우회 시작도 같은 에포트 플래그를 받는다. 데스크톱 앱에서는 Claude 앱만 우회(권한 모드)를 받고
  나머지는 경고한다 — 데스크톱 에포트 경계에는 권한 칸이 없어 우회 여부와 무관하다.
  검증: `tests/external-cli-launch-effort.test.ts` 「승인 없이 실행 (권한 우회)」 묶음(네 에이전트의 래퍼 argv, 우회를 받는 모든 라우트, 손으로 친
  우회 CLI의 호스팅, 워크룸 우회 시작의 에포트 플래그). Rust 런처는 우회 변형까지 `every_macos_claude_codex_and_hermes_launcher_goes_through_the_effort_wrapper`가 본다.

## AI 사용량 패널 — 세션 표면 판정

스냅샷 신선도(`state`)와 **표면 존재 여부**(`surfacePresence`)는 별개다. 최근 기록이 있다는 사실은
창이 아직 열려 있다는 증거가 아니다. `gone`/`unverified` 행은 목록에서 감춘다
(`src/contextSessionVisibility.ts`).

| 세션 | 판정 근거 | 결과 |
|---|---|---|
| Orca 워크트리/플로팅 Claude | `orca status` + `orca-data.json` 바인딩 + `terminal list` | live / gone / unverified |
| cmux Claude | cmux 트리 조회 후 표면 확인 | live / gone / unverified |
| **Claude 백그라운드 에이전트** | `claude agents --json --all` (working·blocked=live, done·failed=gone) | live / gone |
| **Codex CLI(codex-tui)** | `ps` 목록에 Codex CLI 프로세스가 하나도 없으면 종료된 세션 | gone / unverified |
| ChatGPT 앱 Codex | 스레드는 앱 종료 후에도 남는다 → 표면 판정 안 함 | not-applicable |

- `claude --bg` 세션은 데몬이 실행하므로 statusLine 스냅샷의 `launchContext`가 **전부 null**이다.
  이 공백은 "터미널을 못 찾음"이 아니라 백그라운드 에이전트라는 증거다 — `src/claudeAgentInventory.ts`.
  전용 창이 없으므로 이동 버튼은 헤더에서 고른 터미널에 **Agent View**를 연다(`onOpenAgentView`).
- **Agent View에서 목록을 지우면** 그 세션은 `claude agents --all`에서도 사라진다. 이때 우리 캡처
  파일은 남으므로, 아무 조치가 없으면 "실행 위치 미확인 · 이동 미지원" 행으로 되살아난다.
  → 터미널 흔적이 하나도 없고(`hasTerminalLaunchEvidence` false) 읽을 수 있는 목록에도 없으면 `gone`.
  살아있는 bg 에이전트는 항상 목록에 있으므로 이 규칙에 숨겨지지 않는다.
- ⚠️ **`unverified`는 "판단 불가"가 아니다.** 패널이 숨기는 값이므로, 프로브가 확신 없이 이 값을 쓰면
  살아있는 세션이 사라진다. 근거가 없을 땐 `not-applicable`(=아무 주장 안 함)을 쓴다.
  - **이 규칙을 어기고 있던 곳이 하나 있었고 2026-10-06에 고쳤다.** Codex rollout이 Orca를 호스트로
    지목하지만 Orca의 pane/session 바인딩은 들고 있지 않다 — 그때 `unboundOrcaContextSurfacePresence`가
    `unverified`를 돌려줘서, **Orca가 떠 있는 동안 Orca로 분류된 Codex 행이 항상 숨겨졌다**(세션이
    살아 있을 가능성이 가장 큰 바로 그 상태에서). 지금은 `codexTuiSurfacePresence`와 같은 모양이다:
    Orca 런타임이 **확실히 멈췄을 때만** `gone`, 그 밖에는 `not-applicable`(아무 주장 안 함). 바인딩이
    없으므로 `live`도 주장하지 않는다. 회귀는 `tests/context-session-presence.test.ts`가
    `visibleContextSessions`로 **보이는지 여부까지** 확인한다 — 반환값만 비교하면 숨김 규칙이 바뀌었을 때 못 잡는다.
- Codex는 rollout 메타의 `source`로 실행 편집기를 알려준다(`vscode` → VS Code 계열).
  Orca 터미널은 `TERM_PROGRAM=Orca`이므로 `vscode`는 Orca가 아니다.
## 워크트리 소유권 판정

`src/worktreeSource.ts`의 `classifyWorktreeSource()` **한 곳**만 쓴다 (배지 표시 + 삭제 경로 공용).
- 경로가 Orca 목록보다 **우선**한다. Orca는 등록된 저장소 안의 일반 git 워크트리도 스캔해
  자기 목록에 넣으므로 "Orca 목록에 있음"은 소유권의 증거가 아니다.
- `<repo>/worktrees/` 및 `<repo>/.claude/worktrees/` → 앱 소유(`app`)
- `~/orca/workspaces/` 또는 (앱 소유가 아니면서) Orca 목록에 있음 → `orca`
- Orca 소유로 판정돼도 Orca CLI 삭제가 실패하면 일반 `git worktree remove`로 폴백한다 —
  Orca 미설치/미기동 때문에 사용자의 삭제 자체가 막히면 안 된다.

### 워크트리 카드의 실행 포트 — lsof의 종료 코드 1은 「없는 항목」이다 (2026-11-08)

`src/worktreePortDiscovery.ts`는 lsof를 두 번 부른다. 첫 번째로 LISTEN 중인 PID와 포트를 얻고, 두 번째로 그 PID들의 cwd를
`-p A,B -d cwd`로 묻는다. 그 사이에 듣던 프로세스 하나가 끝나면 lsof는 **종료 코드 1**로 끝난다. 이때 stdout에는 살아 있는
PID의 레코드가 그대로 나오고 stderr는 비어 있다(실측, macOS). 예전 규칙은 「종료 1이면 출력도 stderr도 비어야 정상」이었다.
그래서 개발 서버·테스트 서버 하나가 오가기만 해도 스냅샷 전체가 `WORKTREE_PORT_DISCOVERY_FAILED`였고, 모든 워크트리 카드가
포트를 잃었다(3호 로그 354회, 매번 스택 15줄). 이제는 **종료 1 + 빈 stderr**를 「요청한 항목 일부 없음」으로 받는다.
찍힌 레코드는 NUL 종료 검사를 그대로 거친다. stderr에 무엇이든 있거나 다른 종료 코드면 여전히 실패다. 실패 로그는 코드 한 줄이다.
회귀: `tests/worktree-port-discovery.test.ts`(실제 lsof에 죽은 PID를 섞어 묻는다).

### 워크트리 패널과 작업공간 잠금 — 잠금은 fetch에만 건다, 바쁘면 건너뛴다 (2026-12-06)

증상: 패널이 워크트리 목록 대신 「이 프로젝트에서는 다른 에이전트 또는 Git 작업이 실행 중입니다」만 보였다. 원격 새로고침
(`fetchRemote:true`)이면 `/api/list-git-worktrees`가 미들웨어 잠금 경로였고, 요청 전체(fetch 15초 + 목록 + 워크트리마다
status, 전부 전역 직렬 git 큐)를 잠금 아래에서 돌렸다. 그래서 앱의 다른 작업(장기기억 저장, AI 작업)이 잠금을 쥐고 있으면
목록 전체가 409였고, 패널은 목록을 오류 상자로 **바꿔** 버렸다. 터미널의 git이나 Claude Code 워크트리는 이 잠금을 쓰지 않는다 —
「다른 에이전트」라는 말도 틀렸다.

계약(정본 `api-server.ts`의 list 핸들러, `tests/workspace-lease-wiring.test.ts`가 지킨다):
- 목록 경로는 `WORKSPACE_MUTATION_PATH_FIELD`에 **없다.** 핸들러가 `git fetch --prune origin` **하나만** 잠금 안에서 돈다
  (`attempts:1, retryMs:0` 한 번 시도). 해제는 `finally` — 15초 시간 초과로 fetch가 죽어도 풀린다. fetch는 잠금 없이 돌지 않는다.
- 획득·fetch·해제는 전역 git 큐의 **한 차례**(`enqueueGitStatusTask`)다. 잠금을 먼저 잡고 fetch를 큐에 세우면 앞선 git 호출을
  기다리는 동안 잠금을 쥐었다(리뷰 L3). 큐 차례 안에서는 `spawnGitForStatus`로 바로 띄운다 — 거기서 `runGitForStatus`를 부르면
  자기 차례를 기다리며 멈춘다. 잠금 획득의 git 신원 확인은 자체 `spawnSync`(시간 제한 있음)라 큐를 쓰지 않는다.
- fetch는 `-c gc.auto=0 -c maintenance.auto=false`로 돈다(`PANEL_REMOTE_FETCH_ARGS`) — 잠금보다 오래 사는 분리된 자동 gc·maintenance를
  남기지 않는다. 2.29 미만 git은 모르는 키를 무시한다. `--no-auto-maintenance`는 그 git에서 fetch 자체를 거절시키므로 쓰지 않는다.
- 바쁘면(BUSY) fetch를 건너뛰고 로컬 목록을 그대로 준다: 행마다 `remoteRefreshState:'skipped'` + `remoteRefreshNote`(잠금을
  쥔 작업 문장). `skipped`는 새로고침으로 세지 않아 다음 30초 틱이 다시 시도한다. 수동 새로고침은 경고 토스트, 패널은 흐린 한 줄.
- RECOVERY_REQUIRED·UNSAFE·IO와, 한 번 시도에서 BUSY로 보이는 **죽은 manual 소유자**는 「바쁨」이 아니다 — `remoteRefreshError`
  + `remoteRefreshErrorCode`로 돌려주고 패널은 빨간 띠(`role=alert`)로 보인다. 잠금 복구는 여전히 사람이 한다(자동 회수 없음).
- 패널 안내(`worktreeRemoteNotices`)는 **원격** 새로고침 결과로만 바뀐다. 로컬 폴링 응답에는 원격 필드가 없어 지우면 깜박인다.
- 목록 읽기가 실패해도 이미 목록이 있으면 그 위에 띠 + 「다시 시도」(로컬 읽기)를 두고 목록을 남긴다. 목록이 아직 없을 때만
  오류 상자가 자리를 차지한다. 「+ 추가」는 요청 중 「기다리는 중…」으로 바뀌고 눌리지 않는다.
- `readGitWorktreeStatus`의 주기적 `git status`만 `GIT_OPTIONAL_LOCKS=0`이다(`runGitForStatus`의 다섯 번째 인자). 인덱스 새로고침이
  `.git/index.lock`을 잡아 사람의 `git commit`이 실패할 수 있었다. 쓰기 호출에는 절대 넘기지 않는다.

잠금을 쥔 작업 문장(`src/workspaceLeaseHolders.ts` + `src/workspaceLeaseMessage.ts`): 잠금 원시 구조(`v3:pid:token:class`)는
그대로 두고, 이 프로세스 안에서만 잠금 키 → {목적, 폴더, 시작 시각}을 기록한다(획득 때 기록, 해제 직전 삭제). 거절 시 요청 경로의
디렉터리·패밀리 키를 보고 「이 프로젝트에서 앱이 「장기기억 저장」 중입니다(12초째 · 워크트리 feature-a). …」를 만든다. 다른 프로세스는
PID와 생존 여부만, 종료 중이면 그 이유를 말한다. 표시 전용 — 잠금을 주거나 막거나 회수하지 않고, 토큰·절대 경로를 싣지 않는다.
알 수 없으면 「앱의 다른 작업(Git·장기기억 저장·AI 작업)… 터미널에서 직접 실행한 git은 이 잠금을 쓰지 않습니다」로 물러선다.
오류 코드·HTTP 상태는 그대로이고, RECOVERY_REQUIRED 문장은 바이트까지 같다. 휴대폰 원격의 BUSY 문구는 건드리지 않았다.
⚠️ **새 잠금 호출부는 목적을 넘긴다** — `withManagedWorkspaceLease(path, context, …)`의 context, 직접 획득은
`acquireManagedWorkspaceLease(path, 'manual', { purpose })`. 라벨은 `workspaceLeasePurposeLabel`의 규칙 순서로 정해지고(읽기는
「…확인」), 맞는 규칙이 없으면 「다른 작업」이다.

브랜치는 전체 이름(`%(refname)`·`%(upstream)`)만 읽고 보이는 이름은 `parseBranchRefs`가 만든다(로컬은 `refs/heads/`, 원격·upstream은
`refs/remotes/`를 떼어 `origin/x`). `:short`는 모호하면 바뀐다 — 같은 이름의 태그가 있으면 `heads/main`, 로컬 브랜치 `origin/main`이
있으면 `remotes/origin/main`이 되어 checkout 중인 기본 브랜치가 「병합 완료 · 지워도 됨」으로 보였다(리뷰 L1). `lstrip=2`는 Git 2.13
이상이라 쓰지 않는다 — 그보다 옛 Git에서는 두 목록이 모두 실패했다.
**목록을 못 읽으면 「모름」이다**(델타 리뷰 LN1): `for-each-ref`가 실패한 범위(잠금·깨진 ref·시간 초과·옛 Git)는 `listFailed`로
돌아오고 요약은 `unreadableScopes`를 싣는다. 카드는 「브랜치 목록을 읽지 못했습니다」·「로컬 미확인」·「목록 확인 실패」로 보이고,
한 범위라도 못 읽으면 어떤 브랜치도 「병합 완료 · 지워도 됨」으로 내놓지 않는다. 예전에는 0개 + 「브랜치 정리 상태 양호」였다.
origin/HEAD도 `--short` 없이 읽고, 가리키는 ref가 `rev-parse --verify --quiet <ref>^{commit}`로 확인될 때만 믿는다 — 원격이
master를 main으로 바꾼 뒤 남은 끊긴 origin/HEAD는 기준이 아니다. ahead-behind 목록이 실패했는데 기준 ref가 없으면 브랜치별 rev-list로
물러서지 않는다(예전에는 범위마다 실패하는 rev-list 200번 + 「200개씩 확인」, 리뷰 L4).
「AI에게 정리 맡기기」 요청문의 후보 줄은 UTF-8 12,000바이트까지만(로컬 먼저, 최근 바뀐 순) 싣고, 빠진 수(로컬·origin)와 실제 후보·브랜치
합계, 「직접 다시 계산하세요」를 적는다 — 워크룸 제출 한도는 요청문 전체 24,000바이트다(이 저장소에서 29,586바이트로 못 보냈다, 리뷰 L2).

브랜치 정리 카드의 숫자(`readGitBranchHygieneRefs`, `src/gitBranchHygiene.ts`): 범위마다 `for-each-ref` 한 번에
`%(ahead-behind:<기준>)`(git 2.41+)으로 모든 브랜치를 센다 — 예전에는 범위마다 최근 200개로 자르고 브랜치마다 rev-list(약 400회,
전역 git 큐)를 돌렸고, 합계도 잘린 200개에서 셌다(실제 493·279가 200·200으로 보였다). `refs/remotes/origin/HEAD`는 짧은 이름이
`origin`이라 이름 필터를 빠져나가 원격 하나로 세였다 — 이제 전체 refname과 `%(symref)`로 뺀다. origin/HEAD가 믿을 만하면 로컬
브랜치도 `origin/<기본>`과 비교한다(뒤처진 로컬 main과 비교하면 병합된 브랜치가 거의 다 「안 병합」이었다). 옛 git에서만 브랜치별
rev-list로 물러서며 그때만 최근 200개씩 보고 `truncated`가 서고, 카드는 「…개 이상 · 최근 바뀐 200개씩 확인」, AI 요청문은
비교 기준과 그 한도를 적는다. 자르지 않은 출력의 문구는 예전과 같다.

회귀: `tests/project-memory-thread-api.test.ts`(테스트가 쥔 잠금 → 200 + skipped, FETCH_HEAD·원격 ref 그대로, 쓰기는 409; 죽은
manual 소유자 → 복구 오류), `tests/workspace-lease-wiring.test.ts`, `tests/workspace-lease-message.test.ts`,
`tests/workspace-lease-holders.test.ts`, `tests/worktree-remote-refresh.test.ts`, `tests/git-branch-hygiene*.test.ts`(실제 symbolic
origin/HEAD, 200개 넘는 브랜치, origin/<기본> 기준, 같은 이름의 태그·로컬 `origin/main`, 끊긴 origin/HEAD, 후보 300개 요청문 한도,
목록 실패 → 모름, 전체 이름에서 보이는 이름 만들기),
`tests/projects-tab-ui.e2e.mjs --worktree-panel-only`. 테스터 검사 `platform-recovery-contracts`가 이 단위·API 테스트를 돌린다.
남은 것(사람 결정): 클릭 경로의 잠금 대기 연장, 90초 배경 새로고침 주기, 모델 호출 동안 잠금을 쥐는 장기기억 체크포인트.

## iPhone UI 자동화 유지 — WDA를 한 번 띄우고 계속 다시 쓴다 (2026-11-23)

「도구 및 설정 → 화면 공유·원격 접속 → iPhone UI 자동화」(`btn-ios-automation`, `src/components/IosAutomationDialog.tsx`)와
MCP `agentstoz_use_ios_automation`(status·start·stop, 계약 1.111.0)이 같은 호스트(`src/iosAutomationHost.ts`, 실제 부작용은
`src/iosAutomationEffects.ts`, 경로 `POST /api/ios-automation`)를 쓴다. macOS 전용 — 다른 플랫폼은 `{supported:false}`이고 버튼이 없다.

**왜**: XCTest가 UI 자동화를 켜면 iPhone에서 「Enable UI Automation」을 누르고, 암호를 요청하면 기기에서 입력한다.
WebDriverAgent(WDA)를 계속 실행하면 이후 Appium 세션은 `appium:webDriverAgentUrl`로 같은 러너를 재사용한다.
실기 여정 스크립트에는 화면에 표시된 WDA 주소를 `--wda-url`로 전달한다.

**실측 (3호, Xcode 26, iPhone 17 Pro iOS 26.6, 2026-11-23)**
- `xcrun devicectl device process launch`로 러너를 띄우면 "Failed to initiate daemon session … testmanagerd"로 죽는다 — XCTest 세션이
  없어서다. 되는 것은 `xcodebuild test-without-building -xctestrun <WebDriverAgentRunner_iphoneos*.xctestrun> -destination id=<UDID>
  -derivedDataPath <dir>` 뿐이고, 러너 앱의 `embedded.mobileprovision`에 그 iPhone UDID가 있어야 한다.
- 이 Mac의 Xcode에는 Apple 계정이 없어 WDA를 **여기서 빌드·서명할 수 없다.** 그래서 앱은 이미 서명된 빌드를 찾는다:
  `~/Library/Developer/AgentsToZ-WDA/Build/Products`(`mobile/ios/scripts/remote-journey-iphone.ts`의 기본 위치),
  `~/Library/Developer/Xcode/DerivedData/WebDriverAgent-*/Build/Products`, 등록 프로젝트 폴더(깊이 7·폴더 3,000개 상한 BFS),
  사람이 고른 폴더(`ios-automation/settings.json`). 프로필은 `security cms -D -i`로 풀어 UDID 포함·만료 여부를 본다.
- 로그의 `Running tests...`는 러너가 시작됐음을 뜻한다. Xcode 버전에 따라 러너 프로세스와 로그 분류가 같은 줄 앞에 붙는다.
  iPhone 승인 뒤 `ServerURLHere->http://127.0.0.1:8107<-ServerURLHere`가 나오면 해당 주소의 `/status`를 확인한다.
  `value.ready: true` 응답을 확인한 시점에 「실행 중」과 Appium 주소를 표시한다.
  약 60초 안에 승인이 끝나지 않으면 `Timed out while enabling automation mode.`와 함께 「UI 자동화 승인 시간 초과」를 표시한다.
- 새 러너를 시작하기 전에 같은 연결의 CoreDevice 잠금 상태를 확인한다. Xcode가 기기에서 최근 잠금 해제가 필요하다고 명시하면 러너를 열지 않고 해당 iPhone에서 잠금을 푼 뒤 다시 시작하도록 안내한다. 기존 러너 확인이 먼저이며 잠금 상태를 확인할 수 없는 Xcode에서는 기존 시작 절차를 사용한다.
- 포트는 xctestrun의 `USE_PORT`(그 빌드는 8107)와 로그의 ServerURLHere에서 읽는다 — **8100을 가정하지 않는다.**
- iOS 17+는 usbmux 포워더가 필요 없다. `xcrun devicectl list devices --json-output`의
  `result.devices[].connectionProperties.tunnelIPAddress`(예 `fdc2:21a:f448::1`, `tunnelState: connected`)로
  `http://[<tunnel>]:<port>/status`가 바로 응답한다. 그래서 WDA 주소는 IPv6를 대괄호로 감싼 그 URL이다.

**결정 — WDA는 사이드카보다 오래 산다.** 앱 업데이트·사이드카 재시작에 WDA가 같이 죽으면 암호를 또 묻는다(기능의 존재 이유가 사라진다).
- xcodebuild는 `detached`(자기 세션·프로세스 그룹)로 띄우고, 출력은 **로그 파일**로 보낸다(사이드카가 쥔 파이프는 사이드카가 죽으면 깨진다).
- pid·`ps lstart` 시작 시각·udid·xctestrun·derived data·로그 경로를 `<APP_DATA_DIR>/ios-automation/state.json`에 쓴다.
- 시작이 확인된 러너의 프로세스 정보가 잠깐 비어 있으면 100ms 뒤 한 번 더 확인한 후 종료 여부를 표시한다. 시작 시각과 프로세스 식별 조건이 일치해야 실행 중으로 본다.
- `settleLocalApiShutdown`은 이것을 **일부러 멈추지 않는다.** 새 사이드카는 status 때 다시 입양한다: pid가 살아 있고, 자기 그룹의 리더이며,
  `xcodebuild test-without-building`·같은 `id=<udid>`·우리 derived data 경로를 명령에 갖고, 기록한 시작 시각과 같아야 한다(`isOurXcodebuild`).
  pid 재사용이나 남의 xcodebuild는 입양도 신호도 하지 않는다. 멈추기는 그 확인을 통과한 그룹에만 SIGTERM → 5초 뒤 SIGKILL.
- **두 번째 러너를 띄우지 않는다**: 같은 UDID의 `xcodebuild test-without-building`이 이미 있거나 그 iPhone의 WDA가 이미 응답하면 start를 거절하고
  「다른 곳에서 시작됨」으로 그 주소를 보여 준다(멈추기는 제공하지 않는다). 새 러너는 기존 것을 끝내고 암호를 다시 묻게 한다.
- **스스로 다시 시작하지 않는다**: 다시 시작은 암호를 다시 요구하므로 언제나 사람의 선택이다. iPhone을 빼면 「실패」로 보이고 다시 시작을 권한다.
- 종료된 러너 기록을 보존하면서도 다른 iPhone과 WDA 빌드를 선택할 수 있다. Xcode 오류 원문은 「Xcode 오류 자세히」에 표시한다. 대상 기기 준비 실패는 USB와 기기의 컴퓨터 신뢰를 먼저 확인하고 다시 찾도록 안내한다.
- 검증: `tests/ios-automation.test.ts`(로그·프로필·xctestrun·devicectl 파싱, 상태 전이, 재시작 뒤 재입양, 남의 pid 거절, 외부 러너 거절, 경로·MCP 파서).


### 다른 Mac의 iPhone을 조작한다 — 커뮤니티 제어 행 `ios-automation-remote` (2026-12-17, 코드·테스트만, 실기 미확인)

1호의 AI가 3호에 USB로 연결된 iPhone을 보고 조작한다. 새 전송을 만들지 않았다: OPS 요청·테스터 분할과 같은
커뮤니티 기기 제어 행(`agentDialogueHost.controlCall`, 요청 64KB·응답 250KB)에 종류 하나를 더했다.
정본: 프로토콜 `src/iosAutomationRemoteProtocol.ts`(순수), 받는 쪽 `src/iosAutomationRemoteHost.ts`(+ 부작용 `iosAutomationRemoteEffects.ts`),
보내는 쪽 `src/iosAutomationRemoteSender.ts`, 이 Mac의 스위치 `src/iosAutomationRemoteManagement.ts`·`components/IosRemoteDriveControls.tsx`.

- **누가**: 같은 운영 프로필의 커뮤니티 기기만(받는 쪽이 매번 `controlPeerActive`로 다시 본다). 보내는 쪽은 MCP의 이 Mac 프로필 연결만
  (`requestOrigin===null && botToken===null && profileAuthorized` — 브라우저·봇은 읽기도 못 한다).
- **받는 Mac의 사람 스위치** 「다른 Mac의 AI가 이 iPhone 조작」: 기본 **꺼짐**. `<APP_DATA_DIR>/ios-automation/remote-settings.v2.json`(0600)에
  켜짐·허용한 Mac 목록을 두고, 키체인 열쇠(`com.portmanager.portmanager.ios-remote-switch.v1`, 사람이 처음 켤 때만 만든다)로 HMAC 봉인한다.
  봉인이 맞지 않거나(파일을 앱 밖에서 고침 — 「tampered」), 열쇠를 읽지 못하거나(「unavailable」), 옛 v1 파일이면 **꺼짐**으로 읽는다. 꺼진 파일은
  키체인을 건드리지 않고 읽는다. ⚠️ 같은 사용자로 `security`를 부를 수 있는 프로세스는 그 열쇠를 읽을 수 있다 — 봉인은 「파일만 고쳐서 켜기」를 막는 것이지 그 이상은 아니다.
- **같은 사람의 승인**: 커뮤니티 멤버라도 이 Mac의 사람이 그 Mac을 **허용**해야 한다(`deviceReachPolicy`의 I행 — 화면 조작은 주인의 승인).
  허용하지 않은 Mac의 요청은 `IOS_REMOTE_PERMISSION`으로 거절되고 창에 「요청했습니다 · 허용」으로 나타난다. 「빼기」는 즉시 효력이 있다.
- **넓히는 일은 앱만**: 관리 경로 `POST /api/remote-control/ios-automation-remote`(앱 capability, `lib.rs` 허용 목록에 미러)에서 켜기·허용은
  **모든 빌드에서** capability를 요구한다(개발·소스 서버의 Origin 검사만으로는 안 된다 — 같은 앱 데이터를 쓰므로). 읽기·끄기·빼기·멈추기는 좁히기라 요구하지 않는다.
  MCP·커뮤니티 행으로는 켤 수 없다. 받는 일은 설치된 앱의 사이드카(`OPS_REQUESTS_ENABLED`) + macOS일 때만이다.
- **표시와 멈추기**: 다른 Mac의 AI가 마지막 2분 안에 동작했으면 앱 오른쪽 아래에 「<기기>의 AI가 이 Mac의 iPhone을 조작 중입니다 · 멈추기」 배너
  (`IosRemoteDriveBanner`, 스위치가 꺼져 있으면 30초마다만 읽는다). 「멈추기」는 스위치를 끄고 세션을 끝내며, **이미 줄에 선 요청도 실행하지 않는다**
  (`IOS_REMOTE_STOPPED`로 기록). 세션 시작·사람의 멈추기는 커뮤니티 방에 내용 없는 알림으로 남는다.
- **동작**: status·start·stop(이 Mac의 기존 `iosAutomationHost`를 그대로 부른다)과 screenshot·source·tap·swipe·type·home·launch(이미 실행 중인 WDA에
  고정된 경로만 — `/screenshot`, `/source?format=xml`, `/wda/homescreen`, `/session/:id/actions`(W3C 터치), `/session/:id/wda/keys`,
  `/session/:id/wda/apps/launch`). 셸·임의 URL·임의 WDA 경로는 없다. WDA 세션이 만료되면(`invalid session id`) 새 세션 하나로 한 번만 다시 한다.
- **사람만 하는 일은 그대로 사람에게**: 「Enable UI Automation」·암호·Face ID는 넘기지 않는다. 받는 쪽은 `automation.phase`(awaiting-passcode 등)와
  `personAction` 한 문장을 돌려주고, 준비되지 않았으면 동작을 `IOS_REMOTE_NOT_READY`로 거절한다. 답에는 WDA 주소·터널 IP·경로를 싣지 않는다.
- **한도**: 보낸 기기마다 분당 동작 60·스크린샷 20·시작/멈춤 6·읽기(status·receipt) 30, 대기열 4. 멤버십 확인은 성공만 10초, 보내는 쪽 기기 목록은 5초 재사용.
  스크린샷은 `sips`로 iPhone의 point 폭(픽셀=포인트)으로 줄이고 그래도 150KB를 넘으면 절반으로 한 번 더, 그 뒤에도 넘으면
  `IOS_REMOTE_SCREENSHOT_TOO_LARGE`. source는 **JSON 텍스트 UTF-8 10만 바이트**에서 글자 경계로 자르고 `truncated`(한글·따옴표가 많아도 응답이
  25만 바이트 상한 아래에 남는다). 글자 입력 200자(제어 문자 금지), 좌표 0–4000, 스와이프 50–3000ms.
- **결과를 모르는 요청은 다시 보내지 않는다**: start·stop·동작은 `requestId`(UUID)가 필수다. 받는 쪽 장부(`remote-ledger.v1.json`, 0600)는
  (보낸 기기, requestId, 내용 해시)로 한 번만 실행하고, 같은 내용의 반복은 기록을 답하며, 다른 내용은 `IOS_REMOTE_REUSED`다.
  장부 행은 **나이로만**(1시간) 지운다 — 한 시간 안에 4096행이 차면 오래된 행을 버리는 대신 새 요청을 `IOS_REMOTE_BUSY`로 거절한다.
  장부를 읽지 못하면(손상) 새 요청과 receipt를 `IOS_REMOTE_LEDGER`로 거절하고 **파일을 덮어쓰지 않는다**(사람이 본다).
  14초 안에 끝나지 않으면 `running`, 사이드카가 그 사이 죽었으면 다음 시작 때 `unknown`(`IOS_REMOTE_INTERRUPTED`). 15초보다 늦게 도착한
  상태 변경은 시작하지 않고(`IOS_REMOTE_STALE`, 보낸 쪽 시계가 5초 이상 앞서면 `IOS_REMOTE_CLOCK`), **줄에서 기다리다 차례가 왔을 때도 다시 본다**
  (스위치·허용·멈추기·신선도). 보내는 쪽은 requestId별 **첫 전송 시각을 파일**(`remote-sent.v1.json`, 0600, 나이로만 1시간)에 남기고 같은 id를 다시 보낼 때
  그 시각을 그대로 싣는다 — 늦은 재전송은 받는 쪽에서 신선도 검사에 걸린다. 그 기록을 읽거나 쓰지 못하면 보내지 않는다.
  결과를 모르면 `unknown` + 「같은 requestId로 receipt」 안내만 하고 자동 재시도는 없다. 거절·한도는 장부에 남기지 않으므로 같은 id로 다시 보내도 된다.
- **옛 Mac**: 모르는 종류에 대한 표준 거절(`COMMUNITY_CONTROL_UNKNOWN_KIND_ERROR`)과 「이 Mac은 다른 Mac의 iPhone 자동화 요청을 받지 않습니다」(개발 서버·Windows)는
  `outcome:'refused', code:'IOS_REMOTE_UNSUPPORTED'`로 답한다. Windows 기기는 보내기 전에 거절한다.
- **기기 접근 정책(`deviceReachPolicy`)의 표는 바꾸지 않았다**: 화면 제어 행(I)은 주인 승인 행이고, 이 기능에서는 받는 Mac 사람의 스위치와
  보낸 Mac별 허용이 그 승인이다. 휴대폰 DTO에는 키를 더하지 않았다(휴대폰 표면은 이 기능을 모른다).
- **실기로 확인하지 않은 것**: iOS 26 WDA 빌드에서 각 경로의 실제 응답(특히 `/wda/apps/launch`·`/wda/keys`의 한글), `sips` 축소 뒤 실제 PNG 크기
  (iPhone 17 Pro 402pt 폭 기준), 150KB급 응답이 실제 커뮤니티 릴레이를 지나는지, 3호가 받는 경로 전체(설치 앱 사이드카), 배너 표시와 멈추기.
- 검증: `tests/ios-automation-remote.test.ts`(가짜 WDA·가짜 자동화 호스트·가짜 키체인·가짜 전송 — 게이트, 봉인, 허용, 멈추기 뒤 대기열, 장부 나이·가득·손상, 줄 안 신선도, 첫 전송 시각 보존, 읽기 한도·캐시, source 바이트 상한, 스크린샷 축소, 세션 재생성, 옛 Mac, 시간 초과).

## 외부 터미널·외부 공급자 앱의 Hermes 실행 종류 — 기본·Claude·Codex·Antigravity (2026-12-20, `feat/hermes-external-variants`, MCP 1.163.0)

요청: 「외부 터미널이나 외부앱을 열때 헤르메스는 클로드코드,코덱스,안티그래비티 를 선택할수있는 기능을 넣어줘」. 워크룸에만 있던
「Hermes · Claude/Codex」를 프로젝트 카드와 워크트리 행의 외부 터미널, Hermes 앱 대화 선택창의 CLI 메뉴에서 고를 수 있다.

- 정본: `src/hermesExternalVariants.ts`(항목·판정·기억), `src/hermesExternalLaunch.ts`(호스트 전용 argv), `src/HermesVariantSplit.tsx`(버튼 옆 ▾).
  항목은 「Hermes · 기본 / Hermes · Claude / Hermes · Codex / Hermes · Antigravity」. Claude/Codex의 모델·provider는 워크룸과 같은
  `hermesVariantModel`이고, 자격 판정도 같은 `HermesProviderCredentials`(provider 이름만)다.
- ▾에서 고르면 해당 항목을 바로 실행하고 CLI의 다음 선택으로 기억한다. 기본이 아니면 버튼에 「Hermes · Claude」처럼 이름을 단다.
  기억은 localStorage(`agentstoz-hermes-external-variant:terminal`)에 저장된다. 저장된 모델의 로그인이 풀리면 다시 로그인할 위치를 안내한다.
- 외부 터미널: iTerm·Terminal·cmux·Herdr·Orca 모두 사이드카 경로가 `hermes … chat -m <model> --provider <provider>`를 붙인다 —
  워크룸 start의 `aiTerminalLaunchArgs`와 바이트까지 같다. 네이티브(Tauri) 명령은 변형을 모르므로 고정 변형은 항상 사이드카 경로로 간다.
  Orca의 고정 탭은 재사용 대상도, 「이 프로젝트의 Hermes 탭」 기억도 되지 않는다(제목 표식 `hermes-claude` 등). Herdr는 늘 새 판.
  워크룸(terminalApp=internal)은 워크룸 변형을 그대로 받는다. Windows 외부 터미널은 아직 변형을 받지 않는다(이유 표시).
- 「Hermes 앱」은 프로젝트 전용 Desktop 창과 최근 대화 선택을 연다. Desktop 모델은 앱에서 바꾼다.
  같은 선택창의 「Hermes CLI」에서 Claude 또는 Codex를 고르면 표시된 프로젝트 또는 워크트리에서 그 사전 설정으로 CLI가 열린다.
- Antigravity: 설치된 Hermes CLI(v1.0.7)에는 Antigravity(Google) 계정이나 모델을 쓰는 provider가 없다(`hermes auth add` 목록, 이 Mac의
  `hermes auth list`는 anthropic·openai-codex뿐, Google model-provider 플러그인 없음). 항목은 보이되 어디서나 꺼져 있고 이유를 적는다.
  Antigravity 자체는 agy 버튼·Antigravity 앱으로 연다. Hermes가 provider를 내면 `hermesExternalVariantItems`의 한 줄을 바꾼다.
- MCP: open_code_app은 Orca 터미널에서 claude/codex를 받고 호스트 영수증(`hermesVariant`·`launchModel`)을 돌려준다. prepare_agent_launch는
  네 항목을 `supported`/`unsupportedReason`/항목별 `executionRoutes`로 보인다. 호스트 파서(`agentstozUseControl`)·사이드카도 같은 판정을 다시 한다.
- 증명: `tests/hermes-external-variants.test.ts`(argv를 실제 셸로 실행해 워크룸 argv와 비교, 피커 렌더, MCP 검증). 실기 실행은 하지 않았다.

## 에러 처리
- **중지 실패 시**: 프로세스가 없어도 에러 대신 "already stopped" 메시지 표시
- **Chrome 열기 실패 시**: Toast 알림으로 에러 표시
- **로그 파일 없음**: 자동으로 빈 로그 파일 생성
- **파일 없음**: .command 파일이 없으면 명확한 에러 메시지 표시
- **워크트리 실행 시 의존성 self-heal**: `execute_command` 직전 `ensure_dependencies_sync()`가 node_modules/.venv 없으면 동기 설치 후 서버 기동 (GUI PATH desert 대응 — bare `Command::new("bun")` 금지, `resolve_bin()`+`build_path_env()` 필수)

## open_code_app 실기 실패 원인 (2026-12-01, 설치 3414)

- **Codex: 우리가 만든 프로젝트 + 앱이 만든 프로젝트 = 중복.** 앱 서버 프로젝트로 옮긴 Codex Desktop
  (`electron-owner-value:app-server-projects-migration-by-host:*`의 `local:*`.`projectsMigrated:true`)은 새 폴더를 더 이상
  `local-projects`에 쓰지 않는다 — 그래서 `local-projects`를 20초 기다리면 언제나 `CODEX_DESKTOP_PROJECT_CATALOG_PENDING`이었다.
  게다가 우리가 `project/create`한 1.1초 뒤 `open -b com.openai.codex <폴더>`를 받은 앱이 **자기 프로젝트를 하나 더** 만들었다
  (`state_5.sqlite`에 같은 루트 두 행, 멱등 키가 다름). 두 번째 호출은 `Ambiguous project roots`로 실패했는데 그것이
  `CODEX_PROJECT_API_UNAVAILABLE`로 뭉개져 있었다. 이제 이관된 앱이면 **만들지 않는다**: `project/list`(목록만)로 정확히 하나면 그것을
  쓰고, 없으면 폴더 열기만 요청한 뒤 앱이 만든 하나가 목록에 나타나기를 기다린다. 둘 이상이면 `CODEX_PROJECT_AMBIGUOUS`로 이유를 말하고
  고르지 않는다(이관 전 앱에서도 같은 코드). ⚠️ 이 Mac에는 그 중복 두 행이 남아 있다 — 사람이 Codex 사이드바에서 하나를 지워야 한다.
  ⚠️ **남은 일**: 새 대화 준비 판정(`waitForChatGptProjectReady`·`verifyCodexDesktopThreadBinding`)도 옛 `selected-project`·
  `thread-project-assignments`를 본다. 이관된 앱이 그것을 쓰는지는 실기로 확인하지 않았다(이번 새 스레드에는 배정 행이 없었다).
- **Codex 상태는 이제 SQLite에 있다 (2026-12-13, ChatGPT.app 안의 Codex Framework 159 실측).** 앱은
  `~/.codex/.codex-global-state.json`을 11-24 이후 쓰지 않고 `~/.codex/.codex-global-state.sqlite`의
  `settings(scope, key, value)`(값은 JSON 텍스트)에 쓴다. JSON만 읽던 탓에 새 스레드도 선택도 보이지 않아
  `open_code_app`(codex·app·new)이 `CODEX_PROJECT_SELECTION_TIMEOUT`이었다. 이제 `src/codexDesktopGlobalState.ts`가 읽는다.
  - scope `global` = 옛 최상위 키, `atom` = 옛 `electron-persisted-atom-state` 안, `electron-owner-atoms:<owner>` = 옛 같은 이름
    최상위 객체(global 행의 두 키는 `{}` 자리표시자). 이 모양 그대로 되살려 기존 파서를 쓴다.
  - 선택 프로젝트와 스레드 작업공간 상태는 **소유자별**이다 — `electron-owner-value:selected-project:<owner>`,
    `electron-owner-atoms:<owner>`의 `thread-workspace-state-v1:*`. 11-24의 JSON도 이미 이 모양이라 옛 키(`selected-project`,
    `electron-persisted-atom-state`의 작업공간 상태)를 보던 판정은 그때부터 비어 있었다. 지금 렌더러 소유자
    (`electron-renderer-content-owner`, 없으면 디스크에 유일한 소유자)의 값만 옛 이름으로 보여준다 — 다른 소유자의 선택은 쓰지 않는다.
  - SQLite 파일이 있으면 그것이 정본이다. 열 수 없거나(쓰는 중·표 없음·손상) 너무 크면 `null`이고, **오래된 JSON으로 물러나지 않는다.**
    JSON은 SQLite 파일이 없을 때만 읽는다. 연결은 `readonly` + `query_only`, busy 100ms, 값 4MB·합계 16MB·2만 행 상한,
    아톰은 `thread-workspace-state-v1:*`만 읽는다(프롬프트 기록·초안은 읽지 않는다). 깨진 행은 건너뛴다 — `local-projects`가 깨지면 등록은 `unavailable`.
  - 캐시 열쇠는 `.sqlite`와 `-wal`의 (mtime, size)다. WAL에만 쓴 커밋도 캐시를 무효로 만든다. 같은 열쇠일 때만 캐시를 쓴다.
  - 실측: 이 Mac에서 36ms에 읽혔고 소유자 작업공간 상태 8개, 프로젝트에 묶였다고 확인되는 스레드 3개가 보였다(이전 0).
    `open_code_app` 끝까지의 실기는 아직 돌리지 않았다. 검증은 `tests/codex-desktop-global-state.test.ts`.
- **Hermes: 게이트웨이에 붙는 Hermes Desktop은 준비 영수증을 쓰지 않는다.** 확인은 `HERMES_DESKTOP_READY_FILE`의 `{port}`를 기다리는데,
  이 영수증은 Desktop이 띄운 `hermes serve`만 쓴다. 이번 앱은 이미 떠 있는 게이트웨이에 붙었다(`desktop.log`: 「Hermes gateway is
  ready」, serve 자식 없음) — 프로젝트 창은 맞게 열렸는데 30초 뒤 `HERMES_DESKTOP_LAUNCH_UNVERIFIED`였다. 이제 그 프로젝트 전용
  user-data 디렉터리의 Desktop이 20초 살아 있으면 성공 + `launchVerified:false` + 경고로 답한다(확인됨이라고는 하지 않는다).
  판정은 `waitForHermesDesktopLaunch`(`src/hermesDesktopReadyReceipt.ts`).
- **Claude: 「Remote Control · 오프라인」은 설계 경로다.** Claude 앱 열기는 일부러 `claude remote-control --spawn=session` 자식을 띄우고
  그 세션 URL(`claude://claude.ai/code/session_…`)을 연다 — Claude 앱에는 폴더로 로컬 Code 세션을 여는 공개 링크가 없다(위 「claude://
  폴더 링크를 쓰지 말 것」). 실기 때 그 자식(pid 61278)은 계속 살아 있었으므로 「오프라인」 표시는 Claude 앱 쪽 상태다. 코드는 바꾸지 않았다.

## 「Paseo에서 열기」 — 최근/새 대화를 고르고, `--open-project`에 기대지 않는다 (2026-12-05, Paseo 0.16.2·0.19.1 실측)

`src/paseoProjectOpen.ts` + `src/PaseoOpenDialog.tsx`. 프로젝트 화면의 버튼은 Codex·Hermes처럼 먼저 묻는다:
「최근 Paseo 대화 열기」(그 폴더의 대화가 있을 때) / 「새 Paseo 대화」(AI 선택 + 첫 메시지). `/api/paseo-project-options`가
최근 대화 유무와 Paseo가 `available`이라고 답한 AI를 준다. `/api/open-paseo-project`는 `choice`가 없으면(팀원 `paseo-app`) 예전처럼
최근 대화 → 없으면 작업공간 등록 + 앱 앞으로.
- **왜 `--open-project`가 안 되나**: 창이 경로를 시작 ~0.6초 뒤에 가져가는데 그때 데몬 연결이 없으면 `openProjectDirectly`가
  `!isConnected`로 바로 실패하고 아무 말 없이 버린다(`~/Library/Logs/Paseo/main.log`의 `[open-project]` 뒤 `[desktop daemon] initial
  status check`). 성공해도 **사이드바에 프로젝트를 더할 뿐 화면을 옮기지 않는다.** 앱이 켜진 채 `open -n`을 할 때마다 창이 하나씩 더 생긴다
  (실측: 클릭 4번에 창 4개, 프로젝트는 안 열림). 0.19.1도 같은 코드다.
- **대화 화면은 에이전트 딥링크**(`paseo://h/<server>/agent/<id>`)로 연다. 프로젝트 화면에서 메시지와 함께 새 대화를 만들 때는 사용자가
  입력한 메시지를 보낸다. 메시지 없이 채팅을 여는 MCP 요청은 호환되는 로컬 데몬에서 빈 대화를 만들 수 있다.
- **작업공간 등록과 동시 열기 (2026-12-13).** 기존 로컬 작업공간이 없고 같은 루프백 데몬이 확인되면 디렉터리 열기 RPC가
  그 폴더의 작업공간을 재사용하거나 만든다. 같은 AgentsToZ 사이드카의 동시 요청은 그 준비를 공유하고 각자의 첫 메시지를
  별도 대화에 한 번 보낸다. RPC 응답이 끊기면 정확히 일치하는 보이는 작업공간이 하나일 때만 같은 데몬에서 읽어 복구한다.
  루프백을 보고하지 않는 이전 데몬은 같은 폴더의 CLI 등록만 합쳐 진행한다.
- **새 대화**: `ensurePaseoWorkspace`가 정확한 등록 폴더의 작업공간을 확인한다. Paseo 0.20.3은 존재하는 작업공간 ID도
  `run --workspace`의 검색 결과에서 찾지 못할 수 있다. 같은 로컬 데몬의 서버 ID를 대조하고 SDK로 작업공간 ID를 직접 조회한다.
  서버·폴더·작업공간이 맞으면 첫 메시지를 한 번 보낸다. 응답의 대화 ID·제공자·폴더까지 확인한 뒤 그 대화 링크를 연다.
  루프백을 보고하지 않는 이전 데몬에서는 `run --no-wait -q --workspace`를 유지한다. 메시지는 `--` 뒤의 한 인자이며,
  그 CLI의 출력은 UUID 하나만 받는다. 사이드카가 다른 Paseo 세션의 `PASEO_*` 환경을 물려받아도 의도한 로컬 연결만 사용한다.
  제공자가 첫 메시지를 거절해도 대화 ID는 생길 수 있다. 현대 데몬의 `prompt_started`로 접수를 확인한다. 그 응답이 끊기면
  같은 로컬 데몬에서 원래 대화를 읽고, 고유 메시지 ID와 제공자 턴 ID가 일치하는 기록만 접수로 인정한다.
  대화만 확인된 경우 같은 창을 열고 첫 메시지 접수를 확인하라는 안내를 표시한다. 복구는 읽기만 사용한다.
- 앱이 꺼져 있으면 켜고 20초까지 데몬을 기다린다. CLI가 없는 옛 앱만 예전 `--open-project` 실행이다.
- 선택창에서 공급자 조회가 실패하면 「Paseo 연결」이 보인다. 누르면 Paseo를 뒤에서 열고 데몬 연결을 확인한
  뒤 공급자의 `loading` 상태를 잠시 더 읽는다. 이 단계에서 새 작업공간이나 대화는 생기지 않는다.
- 최근 대화는 [Paseo의 로컬 저장 구조](https://github.com/getpaseo/paseo/blob/main/docs/data-model.md)에 따라 등록 폴더의
  실제 경로에 해당하는 기록 디렉터리부터 읽는다. 그 안에 512개보다 많은 기록이 있으면 최대 4,096개의 디렉터리 항목에서 파일 수정 시각으로
  읽을 후보를 고른다. 기록 내용은 총 512항목 예산 안에서 확인하고, 실제 작업 경로·요청한 공급자가 일치하는 대화를 기록된 활동 시각으로 정렬한다.
  남은 예산으로 이전 저장 위치도 찾는다.
- 512항목의 읽기 예산이나 4,096항목의 디렉터리 검사 한도로 해당 폴더의 기록을 일부만 읽었으면 로컬 Paseo 데몬의 목록을 최신순으로 조회한다. 복사·복원 뒤에는 파일 수정 시각이 실제 대화 시각과 달라질 수 있다.
  작업공간에서 읽은 프로젝트 키로 조회 범위를 좁히고, 반환된 대화의 실제 경로와 선택한 공급자를 확인한다.
  프로젝트 키를 읽을 수 없으면 같은 데몬의 목록에서 실제 경로를 대조한다. 최대 8페이지 또는 5초 안에
  확인할 수 없으면 선택창에서 최근 대화 확인을 다시 시도할 수 있다. 명시적인 열기에서 로컬 데몬이 종료된 것으로 확인되면
  Paseo 앱을 뒤에서 한 번 시작한다. 같은 데몬과 작업 경로를 확인한 뒤 채팅으로 열며, 선택지 조회만으로는 앱을 시작하지 않는다.
  이 조회에서는 작업공간을 만들거나 메시지를 보내지 않는다.

기존 또는 새 대화의 ID를 확인한 뒤 macOS 창 열기가 실패하면 선택창의 「같은 Paseo 대화 열기」에서 다시 연다.
현재 데몬과 등록 폴더에 같은 채팅이 있는지 확인하고 그 채팅으로 열린다. 여러 번 창 열기를 시도해도 같은 대화 ID를 사용한다.
새 대화에 요청한 첫 메시지의 접수는 해당 채팅에서 확인한다.
아직 생성 결과도 모르면 초안을 보존하고 같은 선택창에서 새 전송을 잠근다. 성공 안내는 Paseo에 열기를 요청했음을 표시한다.

### Paseo와 Orca 채팅을 MCP에서 열기 (2026-12-13)

설치 시 갱신되는 AgentsToZ 호출 안내에서도 사용자가 선택한 로컬 Paseo 앱은 `paseo-app`, Orca 앱은 `orca-chat`으로 연결한다.
`open_code_app`에서 위치를 물을 때는 해당 도구에서 열 수 있는 선택지만 표시하며 채팅을 먼저 보여 준다.
Orca 채팅을 먼저 골랐으면 지원하는 Codex와 Claude Code 중에서 AI를 선택한다. 팀의 실행 위치는 팀에서 따로 선택한다.

`agentstoz_use_open_code_app`의 `paseo-app`은 등록 폴더에서 선택한 AI의 최근 대화를 딥링크로 연다. 해당 AI의 최근 대화가 없으면
로컬 Paseo 데몬에서 빈 채팅을 만들고 같은 채팅으로 연다. 첫 메시지를 함께 입력한 요청은 새 채팅에 그 메시지를 전한다.
대화를 확인한 뒤 창 열기가 실패하면 `data.retryChat`에 `{serverId, agentId}`가 담긴다. `agentstoz_use_reopen_paseo_chat`에
같은 등록 `portId` 또는 `target: "ops"`와 그 영수증을 전달한다. 현재 로컬 서버, 대화와 등록 작업공간 경로를 다시 확인하고
기존 Paseo 채팅 열기를 요청한다. Claude Code가 읽는 MCP 시작 안내의 앞 2,000자에는 복구 도구 이름만 담는다. 같은 프로젝트와 원래 영수증을 요구하는 자세한 절차는 도구 설명에도 있다. 이 호출은 대화 생성과 메시지 전송을 하지 않는다. 성공하면 같은 대화 ID와 영수증을 반환하며,
실제 창 표시와 원래 메시지의 접수 여부는 Paseo에서 확인한다.
「Paseo에 Hermes 추가」를 선택하면 번들에 Hermes 제공자가 있는지 확인하고
`agents.providers.hermes`만 갱신한다. 기존 Hermes 실행 명령이 있으면 유지한다. 설정을 저장했지만 데몬에 반영하지 못했으면
「Hermes 다시 확인」에서 같은 파일을 유지한 채 데몬 다시 읽기를 재시도한다. 데몬 목록에 등록되면 제공자 상태를 확인한다.
Paseo 0.20.3에서 첫 `provider diagnostic hermes` 응답 이후에도 제공자 목록에 `error`가 남으면 진단을 한 번 더 요청한다.
창에 「Hermes 연결 확인 중…」이 표시된다. 이후 최대 30초 동안 제공자 목록을 읽고 `available`을 확인하면 Hermes를 선택지에 표시한다.

`orca-chat`은 Orca에 같은 로컬 경로로 등록된 작업공간을 열고 Claude Code나 Codex의 채팅 탭을 요청한다.
Orca가 꺼져 있으면 공식 `orca open` 경로로 창을 준비한다. Orca에 처음 여는 경로는 폴더를 한 번 등록한다.
등록 응답이 끊겨도 처음 확인한 로컬 런타임에 같은 경로의 작업공간을 조회해 등록을 확인한다.
Orca의 응답이 그 작업공간의
구조화 채팅으로 확인된 뒤 첫 메시지를 그 채팅 ID로 보낸다. 새 채팅의 상태 조회가 일시적으로 실패하면 기존 채팅 ID를 한 번 더 읽는다.
새 채팅의 `agent show`가 빈 위치 목록을 반환하면,
실행 응답의 작업공간 ID와 같은 런타임에서 다시 읽은 채팅 ID를 확인한다. Orca가 터미널로 전환하면 이 실행에서 받은 핸들의 런타임과
작업공간을 다시 확인하고 그 터미널 하나를 닫는다. 종료를 확인하지 못하면 해당 Orca 창을 확인하라고 안내한다.
Orca 1.4.287이 응답 유실과 함께 실행 ID 또는 메시지 요청 ID를 반환하면, 기존 로컬 런타임과 작업공간 또는 채팅을 다시 확인한 뒤
같은 명령에 `--retry-launch` 또는 `--retry-request`를 붙여 한 번만 조회한다. 같은 ID의 영수증을 확인한 경우에만 접수를 보고한다.
`orca-floating`과 `orca-worktree`는 사용자가 직접 고르는 터미널 경로다.
