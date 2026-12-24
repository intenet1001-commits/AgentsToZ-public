# Hermes 봇 연결 — Grok Bot처럼 쉽게, 그 봇과 스레드에서 아젠투지 제어 (2026-12-21)

목표: 「AI 연결 (MCP)」에서 Hermes 봇(= Hermes 프로필, omher의 bot)을 Grok Bot만큼 쉽게 연결한다. 그 봇의 스레드(omher
work thread = cwd가 있는 Hermes 세션, gateway 토픽 `platform:chat_id[:thread_id]`)에서 아젠투지 프로젝트·워크룸·OPS를 부르고,
결과는 같은 스레드로 돌아오게 한다.

## 1. 현재 상태 (코드 근거)

| 영역 | 현재 | 근거 |
|---|---|---|
| Grok Bot 행 | 설정 글 1개 복사(`CLIPBOARD_COPY_ARGV`) → `open -b` → 「확인됨」은 one-shot 영수증만 | `src/grokBotConnection.ts:79-123,205-229`, `src/GrokBotConnectionRow.tsx:116-202` |
| 호출 영수증 | `call --client <label>` one-shot 경로에서만 기록 | `agentstoz-use-mcp-server.ts:2138-2142`, `src/agentstozUseCallCommand.ts:201-228` |
| stdio MCP | `main()`은 영수증을 남기지 않는다. `initialize`의 clientInfo는 대화 상대 이름에만 쓴다 | `agentstoz-use-mcp-server.ts:1698-1715,1924-2088` |
| Hermes MCP 등록(기존) | 「AI 연결 (MCP)」 hermes 행이 **모든 프로필의 config.yaml을 앱이 직접 다시 쓴다** | `src/controlProfileConnections.ts:61-75,142-144` |
| Hermes 항목 판정 | `command == 고정 런처 && args 비어 있음`만 우리 것 | `src/controlProfileConnections.ts:51` |
| Hermes 프로필 목록 | `~/.hermes` + `~/.hermes/profiles/*`(config.yaml 있는 것) | `src/agentstozInvocationInstaller.ts:434-446`, `api-server.ts:6190-6208` |
| 스레드 결속(gateway 토픽) | `/memory_link` → `/api/project-memory/thread/start`가 `platform:chatId:threadId` → 프로젝트 ID를 저장 | `api-server.ts:24285-24343`, `src/projectMemoryThreadBindings.ts:16-63,131-136` |
| 대상 해석 | `resolve_target`은 `targetAlias`(이름)만 받는다. 이름 없이 부르면 해석할 길이 없다 | `agentstoz-use-mcp-server.ts:236,922`, `src/agentstozUseControl.ts:551-554`, `api-server.ts:25415-25446` |
| omher 딥링크 | 바깥에서 들어오는 링크는 `omher://terminal/<id>`뿐. bot/thread 딥링크는 없다 | omher `src-tauri/src/term_link.rs:1-26`, `src-tauri/src/lib.rs:1948` |
| omher 스레드 | `ReplyRef.target`은 Hermes의 `platform:chat_id[:thread_id]` | omher `src/lib/protocol.ts:300-304` |

Hermes 쪽(읽기 전용 확인, hermes-agent v1.0.7):
- stdio MCP 자식 환경에는 항상 `HERMES_HOME=<그 프로필의 홈>`이 들어간다: `tools/mcp/transport.py:949-971`.
- 런타임의 `initialize` clientInfo 이름은 `hermes-agent`, 등록 때의 확인(probe)은 `hermes-probe`: `tools/mcp/connection.py:1029`, `tools/mcp/transport.py:58`.
- `hermes -p <profile> mcp add <name> --command <cmd>`는 서버를 한 번 띄워 도구 목록을 확인한 뒤 「Enable all tools? [Y/n/select]」를 묻고 저장한다.
  표준 입력이 빈 줄이면 기본값(전부 사용)으로 저장하고, 확인이 실패하면 기본값(저장 안 함)으로 끝난다. 같은 이름이 있으면 덮어쓸지 묻고 기본값은 「아니오」다: `hermes_cli/mcp_config.py:970-1063,188-193,904-930`.
- MCP 서버 프로세스는 프로필마다 하나(`MCPManager`가 HERMES_HOME별)라 세션(스레드)마다 cwd가 다르지 않다. 그래서 서버가 스레드의 cwd를 스스로 알 수 없다.

## 2. Grok과의 차이

| | Grok Bot | Hermes 봇 |
|---|---|---|
| 연결 방식 | URL 없는 클라우드 봇 → one-shot `call` 명령을 「이 컴퓨터에서 실행」 | 이 Mac의 프로필이 stdio MCP를 직접 붙인다 |
| 봇 수 | 앱 하나(기기·CEO 2대상) | 프로필마다 하나 → 봇 목록 |
| 등록 | 봇이 스킬로 저장(사람이 붙여 넣음) | **Hermes 자체 CLI**(`hermes -p <profile> mcp add`)로 그 봇에만 등록, 붙여 넣는 글은 확인용 |
| 영수증 라벨 | `--client grok-bot` | stdio에서 `clientInfo=hermes-agent` + `HERMES_HOME` → `hermes-bot-<profile>` |
| 앞으로 가져올 앱 | Grok Bot.app | omher(있으면) → 없으면 Hermes.app |

## 3. 선택한 구조와 이유

1. **영수증 라벨은 인자가 아니라 Hermes가 이미 주는 것에서 만든다.** `initialize`의 clientInfo가 `hermes-agent`이고 `HERMES_HOME`이
   `~/.hermes`(default) 또는 `~/.hermes/profiles/<name>`이면 라벨 `hermes-bot-<name>`. 이름이 라벨 규칙(`^[a-z][a-z0-9-]{0,39}$`)에 맞지 않으면
   `hermes-bot--<sha256 16자>`(프로필 이름은 `-`로 시작할 수 없으니 겹치지 않는다).
   이유: (a) 이미 `args: []`로 연결된 봇이 설정을 다시 쓰지 않아도 앱 업데이트만으로 영수증이 생긴다. (b) `--client` 인자를 넣으면 기존 판정
   (`controlProfileConnections.ts:51`)이 그 항목을 「다른 설정」으로 읽어 기존 hermes 행이 충돌로 바뀐다. (c) 영수증은 표시 전용이며 권한이 아니다.
   `hermes-probe`(등록 확인)와 다른 클라이언트는 기록하지 않는다. 기록은 `tools/call` 응답마다 한 번, 실패는 기록 실패를 삼킨다.
2. **연결 버튼은 누른 봇에만, Hermes CLI로만 등록한다.** 항목이 없으면 `hermes -p <profile> mcp add agentstoz_use --command <고정 런처>`(표준 입력 빈 줄).
   우리 옛 모양(앱 번들 경로)이면 같은 명령에 덮어쓰기 「y」를 준다. 다른 사람이 만든 항목·꺼 둔 항목은 건드리지 않고 이유를 보여 준다.
   이미 맞으면 아무것도 하지 않는다. 등록 뒤에는 config.yaml을 읽기 전용으로 다시 판정해 확인한다.
3. 그다음 **확인 글 1개를 복사**(`CLIPBOARD_COPY_ARGV`)하고 omher(`dev.ohmyhermes.omher`)를, 없으면 Hermes(`com.nousresearch.hermes`)를
   앞으로 가져온다. omher에는 bot/thread 딥링크가 없으므로 사람이 그 봇의 스레드를 골라 붙여 넣는다.
4. 「확인됨」은 그 봇 라벨의 **성공 영수증만**. 복사·앱 열기·설정 등록은 연결 증거가 아니다.
5. **공통 코어** `src/botConnectionCore.ts`: Mac 앱 찾기(plist의 번들 ID 확인), 복사 → 앱 열기 → 안내 문구를 Grok과 Hermes가 같이 쓴다.
   Grok의 동작·문구는 그대로다(기존 테스트 유지). 행의 재확인 루프·버튼 판정(`repeatGrokBotCheck`, `grokBotCalledSince`, …)은
   `GrokBotConnectionRow.tsx`의 것을 Hermes 행이 그대로 가져다 쓴다.

## 4. 스레드 결속 규칙

`agentstoz_use_resolve_target`에 선택 인자 `thread {cwd?, platform?, chatId?, threadId?}`를 더한다. `targetAlias`가 있으면 지금과 똑같이
이름으로 해석한다(스레드 정보는 쓰지 않는다). 이름 없이 부르면 스레드로 해석한다:

1. `platform`+`chatId`(+`threadId`)가 있고 `/memory_link` 결속이 있으면 그 **프로젝트 ID**(`projectMemoryThreadBindings`의 같은 키)를 쓴다.
   그 ID가 지금 등록 목록에 없으면 「연결된 프로젝트를 찾지 못함」(추측 없음).
2. 결속이 없으면 `cwd`로: 등록 프로젝트 중 폴더(`folderPath`, 워크트리면 `worktreePath`)가 cwd와 같거나 cwd를 포함하는 것 중 **가장 깊은 것**.
   같은 깊이에 둘 이상이면 모호 → 후보를 돌려주고 묻는다. 하나도 없으면 「등록 프로젝트가 아님」 → 이름을 묻는다.
3. 결속과 cwd가 **서로 다른 프로젝트**를 가리키면 모호 → 둘 다 후보로 돌려주고 묻는다(어느 쪽도 고르지 않는다).
4. 둘 다 없으면 `TARGET_ALIAS_PROJECT_REQUIRED`.
5. cwd는 절대 경로만, 실제 경로(realpath)로 비교. 등록 목록 밖을 훑지 않고, 비슷한 이름을 고르지 않는다. 결과는 기존 resolve와 같은 모양
   (`kind:'project', projectId, projectName, role`)에 `source:'thread-binding'|'thread-cwd'`를 더한다. 읽기 전용이다.

봇은 스레드 정보를 자기 환경에서 넘긴다: cwd는 그 스레드의 작업 폴더(터미널 `pwd`), 토픽은 `HERMES_SESSION_PLATFORM/CHAT_ID/THREAD_ID`
(`/memory_link`가 이미 쓰는 값). 확인 글이 이 규칙을 봇에 알려 준다. 다른 스레드의 값을 쓰지 말라는 문장도 들어 있다.

## 5. 결과가 같은 스레드로 돌아오는 경로

stdio MCP 호출은 그 스레드의 그 턴 안에서 끝난다. `send_workroom_instruction` → `wait_workroom_session`(같은 requestId)도 같은 턴에서 기다리고
답을 읽으므로, 결과는 Hermes가 그 세션의 응답으로 같은 스레드(gateway면 같은 `platform:chat_id:thread_id`)에 보낸다. 아젠투지가 스레드로
따로 메시지를 밀어 넣지는 않는다(외부 발송이 아니고, 새 권한도 없다). 끊겼으면 같은 requestId로 receipt/read를 다시 부른다.

## 6. 거절·실패 문구 (사람에게 보이는 것)

- Hermes 없음: 「이 기기에 Hermes가 없습니다. Hermes를 설치한 뒤 상태를 새로고침하세요.」
- 런처 없음: 「설치된 아젠투지 앱에서 연결을 확인하세요.」
- 다른 설정: 「이 봇의 agentstoz_use 연결이 다른 실행 파일을 씁니다. 그 설정은 바꾸지 않았습니다. Hermes에서 확인하세요.」
- 꺼 둠: 「이 봇에서 agentstoz_use 연결이 꺼져 있습니다. 켜는 것은 Hermes에서 하세요.」
- 등록 실패: 「Hermes가 아젠투지 연결을 저장하지 못했습니다. 아무것도 복사하지 않았습니다.」
- 복사 실패: 「봇에 붙여 넣을 글을 복사하지 못했습니다. 앱을 열지 않았습니다.」
- 마지막 호출 실패: 「마지막 호출은 실패했습니다 · <도구> · <시각> · 봇의 답에서 오류를 확인하세요.」
- 스레드 해석: 결속과 폴더가 다름/같은 폴더에 둘 이상 → `TARGET_ALIAS_AMBIGUOUS` + 후보, 폴더가 등록 프로젝트 아님 → `TARGET_ALIAS_NOT_FOUND`.

## 7. 실기 시나리오 (부모가 설치본에서)

1. 아젠투지 설정 → 「AI 연결 (MCP)」 펼침 → 「Hermes 봇」 줄에 이 Mac의 프로필 목록이 보인다. 관찰: 이미 연결된 봇은 「연결 준비됨 · 아직 호출 없음」,
   연결 안 된 봇은 「연결 전」, 다른 설정은 이유 문구. 증거: 화면 캡처.
2. 연결 안 된 봇 하나의 「이 봇에 연결」 → 그 프로필의 `config.yaml`에만 `mcp_servers.agentstoz_use: {command: ~/.agentstoz/bin/agentstoz-use-mcp, enabled: true}`가 생기고
   다른 프로필은 그대로. 증거: `hermes -p <profile> mcp list --json` 전후, 다른 프로필의 config.yaml 해시 전후.
3. omher(또는 Hermes)가 앞으로 온다. 그 봇의 스레드 하나에 붙여 넣고 보낸다. 관찰: 봇이 `agentstoz_use_get_control_profile`을 부르고 profile.state를 말한다.
   앱의 줄이 「확인됨 · <시각>」으로 바뀐다. 증거: 앱 데이터의 `agentstoz-call-receipts.json`에 `hermes-bot-<profile>` 항목.
4. 등록 프로젝트 폴더를 cwd로 둔 omher 스레드에서 「이 프로젝트 상태 알려줘」(이름 없이). 관찰: 봇이 `resolve_target {thread:{cwd}}`로
   그 프로젝트를 고르고 `project_status`를 답한다. 다른 폴더의 스레드에서는 다른 프로젝트, 등록 안 된 폴더에서는 이름을 묻는다.
5. `/memory_link`로 묶인 Telegram 토픽에서 이름 없이 부르기 → 결속된 프로젝트. 결속과 다른 폴더를 cwd로 주면 묻는다.
6. 워크룸 지시(`send_workroom_instruction` → `wait_workroom_session`)의 결과가 같은 스레드에 답으로 온다.
7. Grok Bot 줄이 전과 같다(문구·버튼·확인됨).

## 8. Grok Bot에서 찾은 것과 고친 것

- 묶은 것: 앱 찾기(`findMacApp`)와 「복사 → 열기 → 안내」(`copyAndBringForward`), `CLIPBOARD_COPY_ARGV`를 `src/botConnectionCore.ts`로
  옮겼다. `grokBotConnection.ts`는 같은 문구를 인자로 넘기고 `CLIPBOARD_COPY_ARGV`를 다시 내보낸다. 기존 Grok 테스트는 그대로 통과한다.
  `api-server.ts`의 `open -b` 실행도 `botAppLaunch` 하나로 두 줄이 같이 쓴다.
- 찾은 것 1 (고침): **CEO 줄의 「확인됨」이 다음 호출에 지워졌다.** CEO 스킬은 모든 도구를 같은 CEO 라벨로 부르는데(설정 글 4단계), 영수증은 라벨마다
  마지막 성공 하나만 남긴다. 그래서 `agentstoz_use_ceo_profile` 다음에 `list_ops_devices` 하나만 불러도 「확인됨」이 «ready»로 돌아갔다.
  고침: 영수증 파일에 `proofs`(라벨별 연결 증명 도구의 마지막 성공)를 더하고 `readAgentsToZCallSuccess`로 CEO 줄이 그것을 읽는다. 다른 도구만으로는
  여전히 «ready»다. 회귀 테스트: `grok-bot-connection.test.ts` 「the CEO line stays 「확인됨」…」(고치기 전 실패 확인).
- 찾은 것 2 (고침): **라벨 16개 한도.** Hermes 봇마다 라벨이 생기면 17번째부터 가장 오래된 라벨(Grok Bot일 수 있음)의 영수증이 밀려난다. 한도를 32로
  올리고, 파일을 들여쓰기 없이 쓰며, 읽는 쪽 한도(16KB)를 넘기지 않도록 오래된 라벨부터 덜어 낸다(넘으면 읽는 쪽이 파일 전체를 버리던 위험도 같이 막음).
  회귀 테스트: 「many Hermes bot labels do not push the Grok Bot receipt out…」와 기존 한도 테스트(16→32).

## 9. 범위 밖 / 남은 것

- omher bot/thread 딥링크가 없어 특정 스레드를 바로 열지 못한다(사람이 고른다).
- 공개 안내(`src/helpdeskDevGuides.ts`)는 실기 검증 뒤에 추가한다(AGENTS.md 규칙: 검증된 절차만). 이번 커밋에는 넣지 않았다.
- 아젠투지에서 스레드로 먼저 밀어 넣는 알림은 하지 않는다(외부 발송).
- 기존 「이 Mac의 AI」의 Hermes 행(`controlProfileConnections.ts`, config.yaml 직접 수정)은 그대로 두었다. 새 버튼만 CLI를 쓴다.

## 구현 기록

- 영수증: `src/hermesBotClient.ts`(라벨), `src/agentstozStdioCallReceipt.ts`(tools/call 응답마다 기록, 실패는 삼킴), `agentstoz-use-mcp-server.ts` stdio 루프 3곳.
  테스트 `tests/agentstoz-use-mcp-stdio-receipts.test.ts` — 기록 줄을 빼면 실패, 넣으면 통과.
- 봇 줄: `src/hermesBotConnection.ts`(상태·연결), `controlProfileConnections.ts`의 읽기 전용 `hermesAgentsToZEntryState`(Hermes의 `enabled:false`도 꺼짐으로 봄),
  `src/HermesBotConnectionRow.tsx`, `ControlProfilePanel.tsx` 한 줄, API `GET/POST /api/control-profile/hermes-bots`(POST 본문은 `{action:'connect', profile}`만).
  테스트 `tests/hermes-bot-connection.test.ts` — 가짜 HOME + 가짜 `hermes` 셸 스크립트.
- Hermes CLI는 거절을 출력하고도 0으로 끝나므로 종료 코드가 아니라 **저장된 항목을 다시 읽어** 성공을 판정한다.
- 스레드: `src/threadProjectTarget.ts`, `agentstozUseControl.ts` 파서, MCP 스키마(`targetAlias` 필수 해제), `api-server.ts` resolve-target 분기.
  계약 1.165.0. 테스트 `agentstoz-use-target-consistency.test.ts`(실제 API 경로), `agentstoz-use-control.test.ts`, `agentstoz-use-mcp-version.test.ts`.
