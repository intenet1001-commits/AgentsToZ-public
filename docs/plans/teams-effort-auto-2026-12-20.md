# 팀 작전 — 팀원 모델·에포트 자동 감사와 구현 (2026-12-20)

브랜치 `feat/teams-effort-auto` (기준 `origin/main` d95d8b16a, MCP 계약 1.159.0 → **1.160.0**). 줄 번호는 별도 표시가 없으면
`origin/main` 기준이다. 실측은 하지 않았다 — 맨 아래 「LIVE 확인」을 코디네이터가 설치 앱에서 실행한다.

## 1. 이미 있던 것 (재사용)

| 장치 | 위치 | 팀에 쓰이던 방식 |
|---|---|---|
| 팀원 에포트 기본 = 자동 | `src/workroomTeam.ts:1146` (`effort: member.effort ? {pinned} : {requestText: member.task}`), 호스트 계약 `:318` | 워크룸 팀원 시작 시 이 Mac의 에포트 자동이 **팀원 작업 문장**으로 시작 강도를 정한다(`planWorkroomEffort`, `src/workroomEffortSession.ts:137`). 고정(`pinned`)은 사람의 선택. |
| 요청마다 다시 판단 | `src/aiTerminalService.ts:1789` `#adjustEffort`, 호출 `:3388` (whole-submission 쓰기) | 리더의 `team_member send`(→ `submitHostInstruction` → 같은 쓰기 경로)도 매 요청 다시 판단·적용. 모델 자동 ON이면 형제 모델로도 옮긴다(`#automaticModelChoice` `:1695`). |
| 검증된 세션 한정 변경 | `src/workroomEffortChoice.ts` (뷰·바인딩·`team-pinned` 거절 `:155`), `src/aiTerminalService.ts:2137` `effortChoice`, `:2214` `#chooseEffort`, `:2237` `#applyEffortChoice` (바인딩 불일치 `:2243`, 유휴·빈 입력칸 아니면 `NOT_READY` `:2290`, 키 입력 후 미확인 `OUTCOME_UNKNOWN`) | `agentstoz_use_set_workroom_effort`(`src/agentstozUseWorkroomEffort.ts:58`)가 쓰는 제어. 영수증 `transition{previousEffort,effort,appliesFrom:'next-request',verification:'cli-screen'}`. 팀은 쓰지 않았다. |
| 모드 파일 | `workroom-effort-auto.json`(auto·recommend·off, `docs/workroom-effort-modes.md`), `workroom-model-auto.json`(기본 OFF, `src/workroomModelAutoSetting.ts:7`), `computer-use-effort.json`(데스크톱) | 팀원 시작 강도는 Mac 모드를 따른다. 모델 변경은 Mac의 「모델 자동」이 켜져 있을 때만(Codex 시작 쌍 `src/aiTerminalService.ts:3089`). |
| 설치 카탈로그 | Codex `models_cache.json` (`codexModelPair` `src/codexEffortModel.ts:106`, 설정 증명 `codexEffortModel` `:201`), Hermes `provider_models_cache.json` (`automaticHermesWorkroomModel`/`hermesCatalogOffers` `src/hermesEffortModel.ts:11,26`), Claude 패밀리 쌍 `automaticClaudeModelPair` (`src/workroomModelSelection.ts:22`), 팀 선택 목록 `TEAM_MODEL_CHOICES` (`src/workroomTeamInstruction.ts:24`), 고정 단계 표 `teamEffortLevels` (`src/teamEffortCatalog.ts:62`) | 고정 에포트 검증·빌더 목록·실행 중 형제 모델에만 쓰였다. |
| 단계 → 강도 규칙 | `src/computerUseEffort.ts:24` (비공개 `decide`: 작업 문장 우선, 없으면 planning high · implementation/verification medium · handoff low) | 데스크톱 에포트 도우미와 팀 앱 팀원(`src/teamDesktopEffort.ts`, implementation 1회 `:63`)만. |
| 외부 표면 첫 요청 | `src/teamEffortCatalog.ts:130` `teamExternalAutoEffort`, `src/teamRuntimeBridge.ts:78` | cmux·터미널 등에서 시작 인자로만 1회. |

## 2. 빠져 있던 것

1. **팀원 모델 자동이 없었다.** `model`은 이름 지정 또는 생략(CLI 기본)뿐이었다. `model: 'auto'`를 주면 파서는 모델 이름으로
   받아 `--model auto`가 될 수 있었다(`src/teamLaunchOptions.ts:306` → `launchModelError`는 글자 모양만 본다).
2. `effort: 'auto'`는 거절됐다(`src/teamLaunchOptions.ts:313`, 테스트 `tests/workroom-team.test.ts` 「확인된 에포트」). MCP enum에도 없었다(`agentstoz-use-mcp-server.ts:511`).
3. **리더의 단계 경계로 팀원 에포트를 옮기는 길이 없었다.** `team_member`는 read·send·reveal·keys뿐(`agentstoz-use-mcp-server.ts:557`,
   `src/workroomTeamMemberOperation.ts:29`). 리더는 `set_workroom_effort`를 직접 써야 했고, 그 결과는 팀 장부에 남지 않았다.
   워크룸 팀원의 단계 규칙은 데스크톱 경로에만 있었다(비공개 함수).
4. **read_team이 현재 모델·에포트·출처를 보이지 않았다.** `view`(`src/workroomTeam.ts:848`)는 생성 때의 `model`·`effort`(고정일 때만)만
   보였다 — 자동이 무엇을 골랐는지, 누가 바꿨는지, 언제부터 적용되는지 알 수 없었다.

## 3. 구현 (이 브랜치)

- `src/effortPhasePolicy.ts` (신규, 브라우저 안전): 단계 규칙 하나 — `phaseEffortTier(context, phase)`. `src/computerUseEffort.ts`의
  `decide`가 이것을 부른다(동작 동일). `src/modelEffortAdvicePolicy.ts`는 건드리지 않았다(문장 정책일 뿐 호출할 코드가 없다).
- `src/teamMemberEffort.ts` (신규, 브라우저 안전): 출처 기록(`TeamMember.effortSetting`), read_team 투영(`teamMemberSetting`),
  단계 전환(`teamPhaseEffortSwitch` — `effortChoice` → `teamPhaseLevel` → `chooseEffort`, `selection` 없음).
- `src/teamMemberAutoModel.ts` (신규, 서버 전용): 설치 카탈로그 선택 `teamAutoModel` — Codex 설정 모델의 Sol/Astra 쌍(시작 증명 재확인,
  등록 계정이면 읽지 않음), Claude 최신 세대 Sonnet/Opus, Hermes 공급자 안 형제(없으면 요청된 변형의 기본 모델+공급자), agy·일반 CLI는 자기 모델.
- `src/teamLaunchOptions.ts`: `model: 'auto'`(새 워크룸 팀원만, Hermes provider는 anthropic·openai-codex만), `effort: 'auto'`(=생략).
  `src/remoteTeamProtocol.ts`: 원격 팀원의 `model: 'auto'` 거절(구버전 수신기가 모델 이름으로 넘기지 않게).
- `src/workroomTeam.ts`: `effortSetting` 기록, 시작 직전 `#autoModel`(브리프가 모델을 말하기 전), `WorkroomTeamHost.autoModel`·`memberEffort`,
  `member` 연산 `phase` 파서, `recordEffortSwitch`, 뷰의 `setting`(read_team만 1.5초 한도로 CLI 화면을 읽음, 팀 현황 폴링은 안 읽음).
- `src/workroomTeamMemberOperation.ts`: `phase` — 같은 requestId 재생, 고정·합류·외부·미실행 거절, `team-phase:<team>:<member>:<id>` 네임스페이스.
- `src/workroomTeamHost.ts`·`api-server.ts`: 실제 연결(`autoModel: teamAutoModel`, `memberEffort` = `effortChoice` 읽기, `effort: aiTerminalService`).
- MCP: `create_team` model/effort 설명·enum(`auto`), `hermesVariant` + `model: 'auto'`(그 변형의 공급자 유지, `src/agentstozMcpAgentChoice.ts` 사전 검사 포함),
  `team_member` `phase`, `read_team` 설명. 계약 1.160.0(`src/agentstozUseMcpVersion.ts` + 테스트).
- 문서: `docs/claude/mcp-ops.md` 팀 작전 절 「팀원 모델·에포트 자동과 단계 전환」.

규칙 대응: 공급자·계정 불변(모델 선택은 같은 공급자 안, `phase`는 `selection`을 넘기지 않음) · 입력 중 전환 없음(기존 제어의 유휴·빈 입력칸·
바인딩 검사) · 실패 시 이전 설정 유지 + `receipt.code/note` · 사람의 고정은 `USER_PINNED`로 손대지 않음 · `OUTCOME_UNKNOWN`은 재전송 없음.

결정과 한계(정직하게):
- **생략한 model은 예전 그대로 CLI 기본 모델**이다(Mac의 「모델 자동」 기본 OFF는 소유자 결정 2026-12-01). 팀원별 `model: 'auto'`는 그
  팀원에 대한 명시적 opt-in이라 Mac 설정과 무관하게 고른다. 생략도 「자동」 쌍(CLI 기본 모델 + 작업 기반 에포트 자동)이며 `setting`이
  `modelSource: cli-default`, `effortSource: auto`로 보인다.
- 시작 에포트는 Mac의 에포트 모드를 따른다(OFF면 CLI 설정). `model: 'auto'`가 모드를 덮지 않는다.
- 단계 전환이 적용되면 기존 제어의 「선택 유지」라 그 팀원에서는 요청마다의 자동 판단이 멈춘다 — 다음 단계 경계가 다시 옮긴다.
- 단계 전환은 **워크룸 팀원만**. 데스크톱 앱 팀원은 기존 1회 implementation 경계(`teamDesktopEffort`) 그대로, Orca·터미널 팀원은 거절.
- Claude의 「설치 카탈로그」는 로컬 모델 목록 파일이 없어 번들 팀 목록(`TEAM_MODEL_CHOICES`)이다. agy는 계정 모델 목록을 시작 전에 읽을
  수 없어 자기 모델을 쓴다. 등록 계정 Codex는 그 계정 카탈로그를 읽지 않는다.

## 4. 테스트 (가짜 워크룸·카탈로그, AI·PTY·앱 없음)

`tests/team-effort-auto.test.ts` 10건. RED: `origin/main` 소스 + 새 순수 모듈 3개만 둔 복사본(`git archive`, 스크래치)에서 7 fail / 3 pass
(통과 3건은 새 모듈 자체 단위). GREEN: 이 브랜치 10 pass. 회귀: `workroom-team`(effort 'auto' 기대 갱신), `team-effort-gaps`,
`agentstoz-use-mcp-version`, `agentstoz-mcp-agent-choice`, `team-launch-options`, `remote-teams`, `workroom-team-*`, `team-member-surfaces`,
`team-question-integration`, `team-restart-read-only`, `computer-use-effort*`, `user-memory-recall`(브라우저 번들), `agentstoz-use-mcp-stdio`.

## 5. LIVE 확인 (코디네이터, 설치 앱 — 아직 실행 안 함)

`bun scripts/check-teams-effort-auto-live.ts --port <portId> [--agent codex] [--base <checkout>] --run` (생략하면 순서만 출력).
고정 런처 `~/.agentstoz/bin/agentstoz-use-mcp`로 설치된 MCP 서버(≥1.160.0)에 다음을 보낸다:

1. `initialize`/`tools/list` — 버전 ≥ 1.160.0, `team_member.operation`에 `phase`.
2. `agentstoz_use_create_team` — 팀원 1명 `{agent, surface:'internal', model:'auto', task:<읽기 전용 한 줄 보고>}` (Hermes면 `hermesVariant:'default'`).
   확인: `members[0].setting.modelSource == 'auto'`, `autoModel{tier,outcome,why}`, 시작 인자의 모델(`model`).
3. `agentstoz_use_read_team` 반복 — 실행 중이 되고 `setting.effortFrom`이 screen/last-observed가 될 때까지: 시작 모델·에포트(출처 auto, `appliesFrom: start`).
4. `agentstoz_use_wait_team {until:'all'}` — 보고 후 CLI가 유휴·빈 입력칸.
5. `agentstoz_use_team_member {operation:'phase', phase:'handoff', requestId:<새 ID>}` — `outcome applied|held`, `receipt{requested:'low',effort,previousEffort,
   appliesFrom:'next-request',verification:'cli-screen'}`; 거절이면 `code`와 「그대로 둡니다」.
6. `agentstoz_use_read_team` — `setting.effortSource == 'leader'`, `appliesFrom == 'next-request'`, `phase == 'handoff'`.
7. `agentstoz_use_close_team` — 항상 시도.

전제: 프로젝트에 추적 중인 미커밋 변경이 없을 것, 그 AI의 사용량이 조금 든다, 이 브랜치가 들어간 빌드가 설치돼 있을 것.
