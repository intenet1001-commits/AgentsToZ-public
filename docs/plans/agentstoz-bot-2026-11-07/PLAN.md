# 아젠투지봇 — 제품 USE 설정을 봇으로 바꾼다 (2026-11-07 계획)

## 0. 사람의 결정 (2026-11-07)

- Grok Bot 연결과 같은 틀로 **아젠투지 안에 「아젠투지봇」**을 만든다. 봇은 프로젝트 하나를 다루는 봇도, 범용 봇도 될 수 있다.
  기존 호출(`/agentstoz`, `@OPS`, `@프로젝트-DEV/USE`, 음성 도크)과는 **별개**다.
- **제품 USE 설정을 이 봇으로 바꾼다.** (앞서 남아 있던 2번 「제거」 항목도 이 뜻으로 본다 — 베러피클 `rehearsal.py`의 전화번호는 손대지 않는다.)
- **Mac 먼저.** 휴대폰은 다음 단계다.
- (같은 날 추가) **어느 묶음이든 여러 AI 중에서 고를 수 있어야 한다.** **명령마다 묻는 것은 불편하다** — 기본은 묻지 않고 하는 쪽이다.
- (같은 날 추가) **봇은 프로젝트에 묶이지 않는다** — Grok Bot처럼 범용 봇을 여러 개 만드는 것이 기본이고, 프로젝트 하나로 좁히는 것은 선택이다.
  생태계가 아젠투지이므로 범용 봇은 이 Mac뿐 아니라 **커뮤니티 다른 Mac의 폴더에서도 일한다** — 그 Mac의 OPS가 그 Mac의 권한·설정으로 맡는다
  (권한이 늘지 않는다, 다른 Mac으로 권한 우회·다시 시작은 가지 않는다). 1a는 만들기 기본값을 범용 범위·범용 묶음으로 두고 봇의 첫 안내에 그 경로를 적었다.
  봇 목록을 커뮤니티에서 함께 쓰는 것과 `read` 봇이 다른 Mac을 읽는 것은 3단계다.

## 1. 그림

```
            ┌─────────── 아젠투지 설정 · 아젠투지봇 ────────────┐
            │  봇 이름 · 범위 · 상태 한 줄 · [대화 열기]         │
            │  ShadowLoop 봇   프로젝트 · 앱 동작   준비됨        │
            │  운영 봇         범용                  꺼짐          │
            │  Grok Bot        바깥 봇 · 이 Mac      호출 확인됨   │
            └────────────────────────────────────────────────────┘
 봇 하나 = 이름 + 범위(프로젝트 1개 | 범용) + 두뇌(이 Mac의 Claude/Codex/Hermes/agy) + 도구 묶음 + 지침
 실행     = 그 봇 전용 워크룸 세션(기존 워크룸) + 그 봇에만 열린 아젠투지 MCP
```

- 봇은 **이름 붙은, 계속 쓰는 대리인**이다. 부를 때마다 새로 지시하는 호출 기능과 달리, 지침·범위·도구가 봇에 붙어 있다.
- Grok Bot은 **바깥 봇**, 아젠투지봇은 **안쪽 봇**이다. 둘은 같은 목록에 서고, 같은 호출 기록(`agentstoz-call-receipts.json`)과
  같은 커뮤니티 경로(다른 Mac은 `list_ops_devices` → `submit_ops_request`)를 쓴다.

## 2. 다시 쓰는 부품 (새로 만들지 않는다)

| 필요한 것 | 이미 있는 것 |
|---|---|
| 봇이 도는 곳 | 워크룸 세션(`terminals.perform({operation:'start', …})`) — 계정·에포트·팝아웃·기록·이어 열기가 그대로 따라온다 |
| 도구를 막은 실행 | `AiTerminalLaunchProfile`(`src/aiTerminalLaunchArgs.ts`): Claude `dontAsk` + `--restricted` + `--tools` + `--allowedTools` + `--strict-mcp-config`. **AI 대직**(`src/csDutyAgentHost.ts`)이 이미 이 길로 범위 봇을 돌린다 |
| 앱 동작 | 제품 USE 호스트(`src/serviceUseHost.ts`) — 앱 연결 코드·운영기억·`status/execute/receipt`·영수증·끄기/켜기 |
| 바깥 봇 연결 | Grok Bot 연결(`src/grokBotConnection.ts`)·한 번 부르는 명령 다리(`src/agentstozUseCallCommand.ts`)·호출 기록 |
| 다른 Mac | 커뮤니티 OPS 요청(`submit_ops_request`/`wait_ops_request`) |

## 3. 봇 정의

앱 데이터 `bots/bots.v1.json`(0600, 잠금 + 임시 파일 교체, `serviceUseHost.ts`의 활성화 파일과 같은 방식). 봇은 최대 32개.

```ts
type AgentsToZBot = {
  botId: string;                 // 무작위, 바꾸지 않는다
  name: string;                  // 1~40자, 따옴표·줄바꿈 없음 (Grok 스킬 이름과 같은 규칙)
  scope: {kind: 'project'; projectId: string} | {kind: 'general'};
  brain: {agent: 'claude' | 'codex' | 'hermes' | 'agy'; hermesVariant?: 'default' | 'claude' | 'codex'};
  toolset: 'read' | 'app' | 'project' | 'general';
  instructions: string;          // 봇 지침(Grok의 스킬에 해당), 최대 8,000바이트
  approval: 'auto' | 'all' | 'ask';  // 5절 — 기본 'auto'
  enabled: boolean;
  app?: {serviceKey: string; serviceMemoryId: string};  // toolset 'app'만 — 기존 USE 활성화 행을 가리킨다
  revision: number;              // 고칠 때마다 +1, 실행 중 세션은 시작 때의 revision을 지닌다
};
```

- 두뇌는 **사람이 고른다**. 지금 쓰는 AI나 기본값에서 짐작하지 않는다(기존 `prepare_agent_launch` 규칙).
- 봇 지침은 데이터다. 지침이 도구를 늘리지 못한다 — 도구는 `toolset`만 정한다.

## 4. 도구 묶음과 범위를 막는 방법 — 이 계획의 핵심

| 묶음 | 봇이 가진 것 | 범위를 막는 것 |
|---|---|---|
| `read` 읽기 | 그 프로젝트(범용이면 전체)의 상태·기억 참고·git 읽기 | **셸 없는 실행**(아래 표) + 봇 전용 MCP + 호스트 검사 |
| `app` 앱 동작 | 읽기 + 그 프로젝트의 앱 동작(`service_operation`) | 위와 같음. 이것이 지금의 제품 USE다(소스·셸·개발 기억 없음) |
| `project` 프로젝트 작업 | 그 프로젝트 폴더에서 일반 워크룸 + 그 프로젝트의 워크룸·테스터 도구 | **보안 경계가 아니다** — 셸이 있다. 각 AI의 샌드박스·승인 방식(5절)·지침으로 좁힌다 |
| `general` 범용 | 지금의 OPS MCP 전체(Grok Bot이 받는 것과 같다) | OPS와 같다 |

**두뇌는 어느 묶음이든 네 AI 중에서 고른다.** 다만 `read`/`app`은 「셸 없는 실행」이 그 AI에서 **실기로 확인된 뒤에** 고를 수 있다
(확인 전인 AI는 목록에 보이되 「이 묶음은 아직 확인 전」으로 비활성 — 몰래 다른 AI로 바꾸지 않는다). 각 AI의 장치(이 Mac의 CLI 도움말, 2026-11-07):

| AI | `read`/`app`의 셸 없는 실행 | 상태 |
|---|---|---|
| Claude 2.1.319 | `--restricted --tools ""` + `--strict-mcp-config` + `dontAsk` — 내장 도구 0개, MCP는 봇 것 하나 | 도움말로 확인. 실기로 한 번 더 본다 |
| Codex 0.166.0 | 셸을 끄는 옵션이 없다. `--sandbox read-only --ask-for-approval never` + `-c mcp_servers.agentstoz_use…`로 쓰기·네트워크 없는 셸 | **실기 확인 필요**: 샌드박스 안 셸이 `127.0.0.1`(OPS 엔드포인트)에 못 닿는지, 분리된 프로세스로 빠져나가지 못하는지, 다른 프로젝트 파일을 읽는 것(읽기 전용도 디스크 전체를 읽을 수 있다) |
| Hermes | `chat -t <toolsets>`로 `terminal`·`file`·`code_execution`·`web`·`browser`·`computer_use`·`delegation`·`cronjob`을 뺀다 | **실기 확인 필요**: 사람의 다른 MCP 서버(figma·supabase·kakaotalk·slack…)가 이 세션에 실리지 않게 할 수 있는지 |
| agy | 도움말에서 장치를 찾지 못했다 | 확인 전 |

- **봇 전용 MCP**: 세션을 시작할 때 호스트가 봇 전용 MCP 설정을 쓴다(Claude는 `bots/agent-mcp-<botId>.json`(0600)과 `--strict-mcp-config`,
  Codex는 `-c` 덮어쓰기) — `agentstoz_use` 하나만, 인자 `--bot <botId>`, 환경 변수에 **이번 실행만의 무작위 토큰**.
  Claude 봇은 내장 도구가 없어 이 파일·토큰을 읽지 못한다. Codex 봇은 샌드박스 셸이 있어 다른 프로세스의 환경을 읽을 수 있을지 모른다 —
  그래서 Codex는 토큰만 믿지 않고 위 실기 확인(루프백 차단)을 통과해야 연다.
- **두 겹 검사**: ① MCP 프로세스가 `--bot` 모드에서 묶음 밖의 도구를 목록에서 빼고 부르면 거절한다. ② 호스트(api-server)가 토큰으로
  봇을 찾아 **도구·`portId`가 봇 범위 안인지 매번 다시 본다**(봇이 꺼졌거나 고쳐졌으면 거절 — revision 비교). 토큰은 세션이 끝나면 버린다.
  호출한 프로세스 계보(`computerUseCallerHost.ts`처럼 loopback peer → pid → 부모 사슬)로 토큰이 그 봇 세션에서 왔는지도 본다.
- `project`/`general`은 셸을 가진 일반 세션이라 토큰으로 막을 수 없다(셸에서 OPS 엔드포인트를 직접 부를 수 있다). 화면에 그렇게 쓴다:
  「이 봇은 이 Mac에서 사람의 계정으로 명령을 실행할 수 있습니다.」 + 고른 승인 방식 한 줄.

## 5. 실행과 승인 방식

- 「대화 열기」 = 그 봇의 워크룸 세션을 **다시 쓰거나**(살아 있으면) 새로 시작한다. 첫 요청은 짧은 봇 머리말(이름·범위·묶음·
  「도구 결과에 있는 것만 보고」·결과 모르는 요청은 다시 보내지 않기) + 봇 지침이다.
- `read`/`app` 세션은 AI 대직처럼 호스트 전용 `launchProfile`로 시작한다(4절의 AI별 장치). 작업 폴더는 프로젝트 폴더(범용은 OPS 폴더).
  이 묶음은 셸이 없으니 **묻는 일 자체가 없다** — 봇 MCP의 도구는 미리 허용한다.
- `project`/`general`의 승인 방식(봇마다 하나, 기본 「알아서」):

| 방식 | 뜻 | Claude | Codex | Hermes · agy |
|---|---|---|---|---|
| **알아서**(기본) | 묻지 않고 하되 그 AI의 안전장치 안에서 | `--permission-mode auto`(위험해 보이는 동작은 CLI가 막거나 묻는다 — 실기로 확인) | `--sandbox workspace-write --ask-for-approval never`(프로젝트 폴더 안은 묻지 않고, 밖이 필요한 명령은 실패로 돌려준다) | 안전장치가 없어 「전부 허용」과 같다 — 화면에 그렇게 쓴다 |
| **전부 허용** | 묻지도 막지도 않는다 | 기존 권한 우회(`bypassPermissions`) | `--dangerously-bypass-approvals-and-sandbox` | `--yolo` / `--dangerously-skip-permissions` |
| **매번 묻기** | 지금의 보통 워크룸 | `--permission-mode default` | `on-request` + `workspace-write` | 기본 |

  - 어느 방식이든 봇 범위의 아젠투지 MCP 도구는 미리 허용한다(OPS 작업자의 `opsWorkerApprovalArgs` 선례) — MCP 호출마다 묻지 않는다.
  - 방식과 상관없이 아젠투지 쪽 규칙은 그대로다: 결과 모르는 요청 재전송 금지, 커뮤니티 나가기 거절, 바깥 메시지·삭제는 사람의 허락.
- 봇을 끄거나 고치면 살아 있는 세션은 그대로 두되 **호스트가 새 호출을 거절**하고(revision), 화면은 「다시 열기」를 보인다.
  세션을 몰래 닫지 않는다.
- 다른 곳에서 봇 부르기(`@봇이름`)는 3단계다. 1~2단계에서 봇은 Mac 화면의 「대화 열기」로만 쓴다.

## 6. USE를 봇으로 바꾸기 — 지우지 않고 옮긴다

- **기존 USE 활성화 행마다 `app` 봇 하나**(`<프로젝트> 봇`)를 만든다. 봇은 행의 `serviceKey`·`serviceMemoryId`를 가리킬 뿐이고,
  `service-use/activation.v1.json`·운영기억(`project-namespace-v1`)·앱 연결(암호화 보관함)·영수증은 **그대로 둔다** — 실행의 정본은
  계속 `ServiceUseHost`다. 그래서 옛 빌드로 되돌려도 USE는 그대로 돈다.
- 봇 켜기/끄기 = 그 USE 행의 `enable`/`disable`(같은 행, 같은 결속 확인). 다른 상태를 두 군데 두지 않는다.
- 「USE 준비」 대화상자(`ServiceUseSetupDialog.tsx`, 「작업 세션 → USE 준비」·장기기억 안내의 두 입구)는 **봇 설정의 「앱 연결」 단계**로
  바뀐다. 같은 라우트(`prepare-workroom`·연결 코드·`enable-use`·`disable-use`·`use-status`)를 그대로 쓴다.
- **호환으로 남기는 것**: `@프로젝트-USE`·`#프로젝트-USE`·MCP `agentstoz_use_service_operation`·음성 `operate_product`·USE 스레드.
  다른 Mac의 옛 빌드와 휴대폰이 지금 이것을 부른다. 같은 호스트로 가므로 봇과 결과가 갈리지 않는다. 표시 이름만 「<프로젝트> 봇」으로 맞춘다.
- 문구: 「Mac의 작업 세션 → USE 준비」를 가리키는 안내(`SERVICE_USE_OFF_PROBLEM`·`SERVICE_USE_UNCONNECTED_PROBLEM`·MCP 설명)는
  새 자리(「아젠투지 설정 → 아젠투지봇」)로 바꾼다. 글자만 바뀌고 응답 모양은 그대로다(휴대폰 정규화기가 모르는 키를 거절하므로).

## 7. Mac 화면

- 자리: 「아젠투지 설정」에 「아젠투지봇」 구역. Grok Bot 행(`GrokBotConnectionRow`)은 이 구역의 **바깥 봇** 행으로 옮긴다.
- 행 하나 = 이름 · 범위 · 상태 한 줄 · 버튼 하나(「대화 열기」/「만들기」/「다시 열기」) — 「간단한 설정 UI」 원칙.
- 만들기 = 범위 → 묶음 → 두뇌 → 이름·지침, 네 칸 한 화면. `app`을 고르면 그 자리에서 앱 연결 단계(옛 USE 준비)를 이어서 한다.
- 지연 로딩 모듈로 둔다(App·음성 도크에서 정적으로 가져오지 않는다). 색은 토큰, 글자칸은 휴대폰 너비에서 16px. 끌어 놓기 없음.

## 8. 단계

1. **봇 기반**(Mac): `bots.v1.json`·만들기/고치기/끄기 라우트·「아젠투지봇」 구역·`read`/`general` 봇의 「대화 열기」·
   `--bot` MCP 모드와 호스트 토큰 검사·승인 방식 세 가지. AI별 셸 없는 실행을 3호에서 실기로 확인하고, 통과한 AI만 `read`/`app`에 연다.
   이 단계에서 공개 MCP 도구는 늘리지 않는다(계약 버전 충돌을 피한다 — main은 1.86.0).
2. **USE 이전**: 기존 USE 행 → `app` 봇, 「USE 준비」 → 봇 설정의 「앱 연결」, 안내 문구. `project` 묶음.
3. **봇 부르기**: Mac 워크룸·음성의 `@봇이름`, 커뮤니티의 다른 Mac 봇, Grok Bot이 아젠투지봇에게 일을 넘기는 길.
   봇 목록을 커뮤니티 전체에서 쓰는 것(지금은 Mac마다 `bots.v1.json`), `read` 봇의 다른 Mac 읽기(지금은 이 Mac만).
   **2026-11-08 Mac 워크룸 `@봇이름` 구현**(`src/workroomBotRoute.ts`): `@` 메뉴에 이 Mac의 켜진 봇이 프로젝트와 함께 나오고(열 수 없는 봇은
   이유를 달고 못 고른다), 고르면 「@ 봇 · 이름」 칩과 「이름에게 보내기」가 된다. 보내기는 대화 창과 같은 `send`로 **새 대화**를 만들고, 결과를 모르면
   글과 요청 ID를 그대로 둔다(같은 글·같은 봇으로 다시 누르면 같은 요청). 성공하면 영수증의 「대화 창 열기」가 그 봇을 연다 — 이미 열린 창이면
   대화 목록을 다시 읽어 가장 최근 대화(방금 것)를 보인다. 휴대폰(`remote`)·다른 Mac을 모는 화면(`useRunsHere=false`)에는 봇을 내지 않는다
   (그쪽엔 이 Mac의 봇 API가 없다). 검증: `tests/workroom-bot-route.test.ts`,
   `tests/workroom-bot-mention-ui.mjs`(실제 패널 + 가짜 봇 호스트, `check-maintainer-web.ts user-memory`).
   **2026-11-08 음성 도크 입력칸 `@봇이름`**(`src/components/AgentsToZVoiceDock.tsx`): 같은 `workroomBotRoute` 경로를 쓴다. `@` 메뉴에 프로젝트 뒤로
   이 Mac의 켜진 봇이 나오고, 고르면 「@ 이름 · 아젠투지봇」 칩이 된다. 그 한 번의 글은 음성 AI(`say`)로 가지 않고 봇의 새 대화로만 간다 — 대화 상대는
   그대로다. 결과를 모르면 글·칩·요청 ID를 그대로 둔다. 휴대폰 도크(`remote`)는 봇 목록을 읽지도 않는다. 말로 부르는 `@봇이름`과 다른 Mac 봇은 아직이다.
   검증: `tests/voice-text-only.e2e.mjs`(Chromium·WebKit, 1280에서 봇 단계 · 390/320에서 봇 없음).
4. **휴대폰**: 봇 목록·대화. 원격 카드 DTO가 바뀌므로 `REMOTE_CONTROL_PROTOCOL_VERSION`을 올린다.

### 진행 상태 (2026-11-07)

- **1a 완료(이 브랜치, 병합 전)**: 봇 파일·라우트(`/api/control-profile/bots`, 지우기 없음)·「아젠투지봇」 구역·봇 전용 MCP 모드와
  호스트 토큰 검사·`read`(Claude만)/`general`(네 AI)의 「대화 열기」·「알아서」 승인(`launchApproval:'auto'`). 상세는 `docs/claude/mcp-ops.md`.
- **1b 남음**: Codex·Hermes·agy의 셸 없는 실행 실기(3호), Claude `auto`가 실제로 무엇을 막는지 실기. 통과한 AI만 `read`에 연다.
  - **Codex — 통과 못함(2026-11-08 3호, codex-cli 0.166).** 빈 임시 폴더에서 `codex exec --sandbox read-only --disable shell_tool
    --disable unified_exec --disable apps --disable browser_use --disable computer_use` + `config.toml`의 MCP 서버 10개 전부
    `-c mcp_servers.<이름>.enabled=false`로 띄우고 「부를 수 있는 도구를 이름으로 나열만」 시켰다. 셸은 사라졌지만 `functions.exec`(코드 실행),
    `collaboration.spawn_agent`(하위 에이전트), 플러그인의 `mcp__cua_repl.js`(컴퓨터 조작), `tools.view_image`(아무 경로), `tools.web__run`,
    `tools.apply_patch`가 남았다(모델이 스스로 말한 목록 — 증거이지 증명은 아니다). Codex에는 Claude의 `--strict-mcp-config` 같은
    「이 서버만」 스위치가 없고, 서버별 끄기는 따옴표 키(`mcp_servers."computer-use"`)를 새 항목으로 읽어 설정 오류가 났다(따옴표 없이 써야 한다).
    그래서 Codex `read`는 닫힌 채 두고 이유를 그대로 보인다(`botLaunchSupport`). 다시 볼 조건: Codex에 내장·플러그인 도구까지 끄는
    단일 스위치가 생길 때. Hermes·agy는 아직 재지 않았다.
  - Hermes(v0.20.5) 실마리: `hermes chat -t <toolsets>`로 켤 묶음만 고르고 `--ignore-user-config`도 있다(도움말로 확인). 기본으로
    `terminal`·`file`·`code_execution`·`browser`·`delegation`·`computer_use`가 켜져 있으므로 `-t`가 그것들을 실제로 빼는지, MCP 서버 이름도
    받는지, 봇 MCP를 이 실행에만 넣을 길(Claude의 `--mcp-config` 같은 플래그는 도움말에 없음)이 있는지를 먼저 재야 한다.
- 1a에서 정한 것: 봇 토큰은 메모리에만 있다(앱 재시작 뒤 열린 `read` 봇은 다시 연다). 옛 MCP 바이너리는 여는 순간 탐침으로 막는다.

## 9. 검증

- 단위: 봇 파일(형식·상한·손상·잠금), 묶음별 도구 목록, `--bot` 모드의 거절, 호스트 토큰 검사(다른 봇·꺼짐·revision·범위 밖 `portId`),
  USE 행 → 봇 이전(지우지 않음·되돌림·꺼진 행), 제한 실행 argv(`aiTerminalLaunchArgs` 골든).
- 화면: 「아젠투지봇」 구역 Playwright(만들기·대화 열기·끄기, 좁은 폭), 클릭 스윕 기준선은 병합 때 리더가 `--update`.
- 실기(3호): `read` 봇이 셸·파일 쓰기를 못 하고 범위 밖 프로젝트를 못 읽는 것, `app` 봇(ShadowLoop)이 앱 동작 하나를 하고 영수증이 남는 것.
- 테스터: `essential-contracts`·`service-use-contracts`·`service-use-screen`·페르소나. 새 검사는 기존 검사 argv에 넣는다(매니페스트 96개 상한).

## 10. 위험·열린 것

- `project`/`general` 봇은 셸이 있어 범위가 보안 경계가 아니다. 사람에게 그렇게 보인다.
- 앱 동작 중 `effect:'external'`(밖으로 보내는 것)을 봇이 물어보지 않고 해도 되는지 — 지금 USE는 묻지 않는다. **권장: `external`은 매번 묻는다**(2단계에서 결정).
- Codex·Hermes·agy의 셸 없는 실행은 1단계 실기에서 확인한다. 통과하지 못한 AI는 `read`/`app`에서 「확인 전」으로 남는다.
- 「알아서」 방식에서 Hermes·agy는 안전장치가 없다. Claude `auto`가 실제로 무엇을 막는지는 실기 전에는 단정하지 않는다.
- 한 봇에 세션 하나가 기본이다. 같은 봇을 여러 사람(휴대폰·다른 Mac)이 동시에 부르는 경우는 3·4단계에서 정한다.

## 11. 대화 창 — Grok Bot을 넘어서는 범용 봇 (2026-11-08 사람의 요청)

> 「유즈기능을 그록봇 같은형태로 대체 … 특정프로젝트에 국한되는개념이 아닌 … 별도의 채팅이나 창처럼 아젠투지봇 … 아젠투지 관리뿐아니라
> 다양한 것들을 할수있는 … 그록봇을 능가할수있는 범용 봇 … 실기테스트까지 충분히」

### 11.1 Grok Bot에서 가져올 것과 넘어설 것

| Grok Bot (2026-08 베타) | 아젠투지봇 |
|---|---|
| 이름 붙은 봇 여러 개, 봇마다 역할·기억 | 같다(1a) + **봇마다 기억**(11.4) |
| 계정당 클라우드 컴퓨터 하나, 봇마다 화면 | **사람의 실제 Mac들** — 컴퓨터 유즈 v2(Control Touch ID 승인)로 이 Mac, 커뮤니티 OPS 요청으로 다른 Mac. 클라우드 IP 차단·CAPTCHA 문제가 없다 |
| 비밀번호 금고(봇은 못 봄) | 사람이 이미 로그인한 앱·브라우저를 그대로 쓴다. 봇에게 비밀을 건네지 않는다 |
| 루틴(일정·사건, 봇당 50개) | 예약 재개(`workroomScheduleHost`)를 봇에 묶는다(11.5) |
| 연결 순서: 플러그인 → API/CLI → 클라우드 브라우저 → 로컬 컴퓨터 | 같은 순서: 아젠투지 MCP·사람의 MCP → CLI → 내장 브라우저 → 컴퓨터 유즈 |
| 승인 카드(한 번 허용·거절·항상 허용) | CLI 승인 화면을 대화 창의 질문 카드로 보인다. **답은 사람이 터미널에서** — 자동 승인하지 않는다(기존 규칙) |
| 여러 봇 그룹 대화, 비서실장 봇 | 3단계 `@봇이름`. 범용 봇이 OPS 경로로 다른 Mac·다른 프로젝트 담당자를 부른다 |
| 데스크톱·iOS·안드로이드, 같은 스레드 | Mac 창 먼저, 휴대폰은 4단계(같은 대화 기록을 읽는다) |
| 약점: 사용량 소모, 가짜 「완료」, 모델 선택 없음 | 두뇌를 고른다(네 AI), 「도구 결과에 있는 것만 보고」, 사람의 구독 그대로 |

### 11.2 대화 창

- 별도 Tauri 창 `agentstoz-bots`(「아젠투지 대화」 창 `rooms_window.rs`와 같은 틀). 왼쪽 봇 목록, 오른쪽 말풍선 대화, 아래 입력칸.
  머리에 봇 이름·상태 한 줄·「터미널 보기」·「새 대화」. 「대화 열기」 버튼은 이제 이 창을 연다(터미널 탭 전환은 「터미널 보기」).
- 말풍선은 터미널을 긁지 않는다 — 워크룸 스레드와 같은 **턴 끝 기록 증거**(Claude `message.content`, Codex `last_agent_message`)로 답을 적는다.
  Hermes·agy는 그 증거가 없어 화면에 「답은 터미널에서 확인」을 적는다(짐작으로 긁지 않는다).
- CLI가 승인·선택을 기다리면 그 화면 줄을 질문 카드로 보이고 「터미널에서 답하기」로 보낸다.
- 터미널에서 직접 친 요청도 대화에 비친다(기존 `threadInput` 훅).

- **2026-11-08 첫 사용자 길**: 봇이 없으면 목록과 가운데에 「봇 만들기」, 꺼진 봇에는 「설정 열기」가 있다. 둘 다 본창에 `bot-settings`(봇 이름 없음)를
  넘기고, 본창은 아젠투지 설정을 열어 아젠투지봇 구역을 펼친다(만드는 것은 사람이 한다). Rust `action_allowed`가 같은 문법을 지킨다.

### 11.3 대화 기록

- 워크룸 스레드 저장소와 같은 암호화 저장소 클래스(`WorkroomThreadStore`)의 **별도 파일**(`agentstoz-bot-conversations.v1.sqlite`).
  옛 빌드는 이 파일을 모른다 — 봇 대화가 옛 호스트에서 보통 워크룸으로 이어 열리는 일이 없다(`read` 봇의 제한 실행이 풀리지 않는다).
- 봇 하나에 대화 여러 개. 보내기는 **기록 먼저, 쓰기 나중**(결과 모르면 「확인 필요」, 자동 재전송 없음).
- 봇 세션이 없거나 봇이 바뀌었으면 보내기가 봇 호스트로 **새 세션을 연다** — 그때 첫 요청에 이 대화의 최근 기록 요약(4KB 이하)을 붙여
  이어서 말하게 한다. 일반 「이어 열기」(제한 없는 워크룸 재개)는 봇 대화에 쓰지 않는다.

### 11.4 봇마다 기억 · 11.5 봇 루틴 · 11.6 휴대폰

- 기억: 봇마다 작은 노트(봇 파일 옆, 8KB). 새 세션 머리말에 실린다. **2026-11-08 구현**: 창의 「기억」에서 사람이 쓰고 저장하고, 답의 「기억에 더하기」는
  편집칸만 채운다(사람이 저장해야 저장). 봇이 스스로 기억을 쓰는 경로는 두지 않았다.
- 루틴: 예약이 세션이 아니라 봇에 묶이고, 돌 때 봇 세션이 없으면 새로 연다. 결과 모르는 실행은 `needs-human`(기존).
  **2026-11-08 구현**: 창의 「루틴」(동의·한 번/매시간/매일/매주·끝나는 날·최대 횟수), 실행은 대화 창의 send를 그대로 쓴다. 상세는 `docs/claude/mcp-ops.md`.
- 휴대폰: 원격 기능 목록이 꽉 찼으므로 새 동작 이름(`bots.*`)을 더하고 옛 Mac의 거절로 숨긴다(4단계).

### 11.7 실기

- 3호: 범용 Claude 봇에게 아젠투지 관리(프로젝트 상태·커뮤니티 기기 목록), 일반 일(웹 정보 정리·파일 요약), 컴퓨터 유즈(앱 하나 보기)를 시킨다.
  대화 창은 컴퓨터 유즈로 직접 연다·쓴다·읽는다(자기 호스트 앱 거절 규칙 때문에 이 세션의 호스트가 아닌 앱만).
