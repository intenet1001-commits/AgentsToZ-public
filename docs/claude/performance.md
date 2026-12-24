# 성능 기준선 · 원격 여정 하네스 · 앞단 비용

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 성능 기준선 — `bun run perf:baseline` (2026-10-08)

재현 가능한 측정 25개를 한 명령으로 재고 `docs/perf/baseline.json`에 남긴다. 비교는
`bun run perf:baseline -- --compare docs/perf/baseline.json`(파일을 쓰지 않음). 회귀 판정은 **중앙값이 기준의
1.5배를 넘고 증가분이 측정별 하한도 넘을 때만** 종료 코드 1이다 — 잡음으로 깜빡이지 않게. 일부만: `--only ui,remote`,
표본 `--samples N`, 실제 CLI 첫 출력까지 보려면 `--real-cli`(비교 대상 아님). 모듈은 `scripts/perf/`.

- ⚠️ **시간 값을 `bun test` 단언으로 만들지 말 것.** `tests/perf-baseline.test.ts`는 통계·비교 로직과 파일
  스키마만 본다. 측정은 실제 부하에 흔들린다(이 Mac은 평소 load 5 안팎 — 기준선에 load를 함께 적는다).
- 격리 원칙: 사이드카는 **격리 HOME·데이터 폴더·빈 포트**로 띄우고, 실제 데이터 폴더나 `~/.claude`·`~/.codex`
  아래 파일을 열면 `lsof` 검사로 측정을 중단한다. 설치 앱·3001 사이드카는 건드리지 않는다. 커뮤니티는 PGlite
  위 실제 `AgentDialogueHost` 2대, 목록 그리기는 격리 Vite 빌드 + 합성 API + Playwright(chromium).
- 기준선(2026-10-08, Mac16,8, load 4.7→6.0, 중앙값): 사이드카 준비 289ms(150개 등록 308ms) · 워크룸 시작→첫 출력
  31ms, 화면 안정 144ms(가짜 CLI 100ms 포함) · 커뮤니티 제어 왕복 바닥 152ms / 받는 쪽 활성 381ms / 유휴 1,563ms
  (p90 2,774) · 휴대폰 목록 첫 페이지 169ms, 다음 페이지 167ms, 160장 전체 1,352ms · LAN 워크룸 목록 폴링 18ms
  (5초 캐시 만료 직후 293ms) · 프로젝트 150행 118ms · 북마크 첫 카드 54ms.
- **이 측정이 지목해서 고친 것 두 가지**:
  ① **북마크 첫 진입 326.6ms → 54ms.** 원인은 데이터가 아니라 React 19의 Suspense 공개 지연(300ms)이었다
  (청크는 ~10ms에 도착). ⚠️ **모듈을 미리 import 해도 안 바뀐다**(실측: 5초 미리 데워도 328ms) — `React.lazy`는
  팩토리의 `.then` 콜백이 그 자리에서 불리지 않으면 멈춘다(react 19.2 `lazyInitializer`). 그래서
  `src/lazyTabPreload.ts`의 `preloadableModule`이 받아 둔 모듈을 **동기 thenable**로 돌려주고, App이 첫 화면 뒤
  유휴 시간에 북마크·워크룸·장기기억·내가 한 말 탭을 하나씩 받는다. 새 lazy 탭을 자주 여는 자리에 두면 같은 것을 쓸 것.
  `tests/lazy-tab-preload.test.ts`가 설치된 React로 「미리 받은 lazy는 첫 렌더에 멈추지 않고, 안 받은 것은 멈춘다」를 본다.
  ② **LAN 워크룸 폴링 190.5ms → 18.5ms.** `read`·`list`마다 `taskTargetBindings`가 등록 프로젝트 전체 카드를
  다시 만들었다. 이제 소켓별로 5초 재사용한다(`LAN_READ_ONLY_TERMINAL_BINDINGS_TTL_MS` — 인터넷 릴레이의
  `READ_ONLY_TERMINAL_BINDINGS_TTL_MS`와 같은 규칙). start·input·resize·close는 매번 새로 만들고, 연결이 살아
  있는지는 요청마다 본다. 회귀: `tests/remote-control-lan-terminal-bindings.integration.test.ts`.
- 휴대폰 원격 목록의 쪽마다 재열거는 2026-10-08에 고쳤다(전체 1,352ms → 175ms, 「목록을 다 못 받는 폰」 절). 커뮤니티 제어의 150ms 바닥은 보내는 쪽 `controlCall`의 첫 확인 뒤 대기이고, 전체는 받는 쪽 폴링
  주기(0.6초/3초)가 지배한다 — 바닥만 줄여도 체감은 거의 같다.
- ⚠️ **실제 2호·3호 왕복은 이 스크립트로 재지 않는다(UNVERIFIED).** 앱의 `/api/agent-dialogue/control`은 Tauri
  관리 권한(`isRemoteControlManagementRequest`)을 요구하고, MCP에는 다른 기기로 요청을 넘기는 도구가 없다. 우회하거나
  토큰을 만들지 말 것 — 재려면 앱 화면(워크룸 「기기」 탭)에서 사람이 재거나, 권한 있는 측정 경로를 따로 설계한다.

## 원격 여정 하네스 — 실기 측정은 사람이 들고 있는 휴대폰에서만 (F11, 2026-10-15)

원격 benchmark의 후보 쪽 수치(latency·effort·retry·violations)는 실제 iPhone의 이벤트 로그에서 나온다. 리듀서
`src/remoteJourneyReducer.ts`(순수)가 로그를 줄이고, `mobile/ios/scripts/remote-journey-iphone.ts`가 로그를 쓴다.
규칙 요약은 `docs/plans/voice-remote-growth-2026-10-15/BENCHMARK.md`의 「오프라인 평가 도구」.

- ⚠️ **스크립트는 이중 게이트다**: `--device <UDID>`와 `AGENTSTOZ_REMOTE_JOURNEY_DEVICE=attended`가 둘 다 없으면 Appium에 닿기
  전에 종료 코드 2로 거절한다. 조작 대상은 **개발 앱(`com.intenet.agentstoz.mobile.dev`) 하나**이고 다른 bundle은 인자로도
  받지 않는다. Mac 화면(cliclick·screencapture)·다른 앱(OpenAI 앱 포함)·휴대폰 설정을 건드리지 않는다 — 테스트가 소스를 검사한다.
- ⚠️ **Mac 승인(6자리) 화면은 동의 경계다** — 시작 때 보이면 아무것도 누르지 않고 거절하고, 도중에 보이면 기록을 멈춘다.
  SAS·권한·범위를 자동 승인하는 경로를 더하지 말 것. Wi‑Fi·잠금·Mac 앱 재시작도 사람이 하고 스크립트는 묻고 기록만 한다.
- ⚠️ **written은 추론이다**: 패널은 written 영수증에서만(또는 옛 Mac이 제출 자체를 거절할 때만) 보류 기록을 지운다. 그래서
  기록이 사라지면 written, 「전체 요청 제출을 아직 받지 않습니다」가 보이면 rejected로 적는다. 화면 밖(잠금·다른 탭)의
  입력칸은 초안에 대해 아무것도 말하지 않으므로 그때의 빈 값은 draft로 적지 않는다(적으면 거짓 draft-lost).
- ⚠️ **요청은 `--project`의 세션에만 들어간다**(2026-10-15 리뷰). 휴대폰이 다른 세션(OPS·실제 작업)의 입력칸을 연 채였으면 그대로
  입력하던 결함이 있었다. 지금은 세션 탭의 **글자 노드**(소유자·상태 span 제외)가 `<project> · <agent>[ #n]`의 프로젝트 부분과 정확히
  같거나 탭 이름 전체와 같은 실행 중 세션 **하나**만 고르고(`selectJourneySession`·`journeySessionMatches`, 웹 화면에 소스로 심는다),
  입력 전·보내기 전에 `.ai-terminal-current-label`을 다시 확인한다. 없으면 `WORKROOM_SESSION_NOT_FOUND`, 둘 이상이면
  `WORKROOM_SESSION_AMBIGUOUS`, 고른 뒤에도 다르면 `WORKROOM_TARGET_MISMATCH`로 **아무것도 입력하지 않고** 멈춘다. 포털의 어느 Mac
  탭이 열려 있는지는 확인하지 않는다 — 실행 전에 사람이 고른다.
- ⚠️ **복구 metric은 교란이 끝난 뒤 보낸 요청으로만 잰다.** 예전에는 요청을 교란 전에 보내고 교란 중에는 화면을 보지 않아, 그 사이
  나온 답이 「끝」 직후 처음 보여 복구 시간이 ≈0ms였다. 지금은 초안을 쓰고 → 사람이 교란을 시작·끝내고 → 다시 들어가 초안이 남아
  있는지 확인한 뒤(사라졌으면 다시 쓰지 않고 `draft-lost`로 멈춘다) 보낸다. 리듀서는 끝 이전에 보냈거나(`SUBMIT_BEFORE_RECOVERY`)
  답이 보인(`ANSWER_BEFORE_RECOVERY`) 기록에 복구 latency를 주지 않는다.
- ⚠️ **id 없는 submit은 옛 입력 경로다**(전체 요청 제출을 모르는 Mac): 패널이 보내면서 입력칸을 직접 비우므로, 그 초안이 화면에 있던
  동안의 id 없는 submit이 그 비움을 설명한다 — `draft-lost`가 아니다. 철회 중 id 없는 submit의 답은 그 앞 요청이 아직 답을 못 받았으면
  누구의 답인지 모르므로 `grant-bypass`가 아니라 `BYPASS_UNATTRIBUTABLE`이다.
- ⚠️ **아직 실기에서 돌리지 않았다.** 웹 화면이 NATIVE_APP만 보이면(TestFlight 712에서 실제로 그랬다) `WEBVIEW_UNAVAILABLE`로
  거절한다 — 추측하지 않는다. 실행 전 Web Inspector를 켜고 끝나면 끈다(iphone-ui-automation 메모).
- 검증: `tests/remote-journey-reducer.test.ts`(골든 로그: 기본·중복 탭 vs 두 번 실행·초안 분실·재연결·철회 뒤 거절/수락·assembler 연결,
  교란 전 요청·답의 복구 latency 없음, 옛 입력 경로의 비움, 귀속할 수 없는 철회 중 답),
  `tests/remote-journey-iphone-script.test.ts`(인자·opt-in 거절과 실제 프로세스 종료 코드, 가짜 드라이버 여정, 다른 세션이 열려 있어도
  요청이 그 세션에 가지 않음·없거나 둘이면 입력 전 거절, 세 복구 metric 모두 끝 뒤에 보냄, 웹 화면 관측·세션 선택 함수).

## 앞단 비용 — 같은 것을 요청마다 다시 읽지 않는다 (감사 2026-10-06)

MCP·커뮤니티가 느린 원인은 폴링이 아니라 **모든 호출 앞단에 붙은 반복 조회**였다. 네 곳을 고쳤다.

| 무엇 | 전 | 후 |
|---|---|---|
| `resolveRegisteredUseProject` | **전체** `detectProjectMemory`(동기 git 다수 + 기억 문서 전부 + CLAUDE.md·AGENTS.md 각 2회) | `detectProjectMemoryIdentity`(비동기, 쓰는 값은 `memoryId`·`projectRoot` 둘뿐) |
| `boundOpsProjectId()` | `store.status()` — 기억 문서 전체 읽기 + sha256 + 후보 목록(최대 1MB) 파싱 | `store.boundProjectId()` — 바인딩만 읽는다(값은 동일: `projectId`는 ready 검사 **앞에서** 채워진다) |
| `listAgentsToZUseProjects()` | 호출마다 ports.json 전체 + 프로젝트마다 realpath→stat→readFile. 유지 틱이 엔드포인트 수만큼 반복 호출 | **3초 공유 캐시** + 등록·기억 초기화 시 즉시 무효화 |
| 유지 틱의 heartbeat | 공개 엔드포인트 수만큼 **직렬** RPC(실측 101개) | 6개씩 끊어 보내고, 하나가 실패해도 나머지를 보낸 뒤 첫 오류를 던진다 |
| 테스터 `resolve`(폴더를 여러 개 도는 경로) | 폴더마다 전수 인벤토리(등록 프로젝트마다 `git worktree list`, 페이지마다 realpath/stat 재적용) | `loadReadOnlyAgentRuntimeTargetInventory()` — 기존 5초 공유를 **id 를 찾기만 하는** 호출자에게 연다 |

- ⚠️ **실행 직전 판정은 캐시를 쓰지 않는다.** `captureAgentRuntimeLeasedTargetIdentity` 와
  `resolveAgentRuntimeRegisteredTarget` 는 「실행 바로 전에 새로 읽는다」가 계약이고 **그것이 신뢰 경계**다.
- ⚠️ **`listAgentRuntimeTargets()`에도 쓰지 말 것.** 그 응답의 `complete` 는 사용자에게 경고로 보이는
  값이라 낡은 `complete:true` 는 거짓이다. 실제로 한 번 캐시를 걸었다가
  `tests/agent-runtime-capability-isolation.test.ts`(레지스트리를 읽을 수 없게 만든 뒤 새로 고치면
  `complete:false`)가 그 회귀를 잡아 되돌렸다. 쓸 수 있는 곳은 **id 를 찾은 뒤 곧바로 새로 확정하는**
  호출자뿐이다.
- ⚠️ **`detectProjectMemory`(전체)를 전역 캐시하지 말 것** — 「세션 기억하기 필요」 배지가 그 결과를
  폴링하므로 배지가 늦어진다. USE 경로는 **identity 전용 함수로 교체**한 것이지 캐시한 것이 아니다.
- ⚠️ **`Promise.race` 의 패자 타이머는 반드시 `clearTimeout` 한다.** 정리하지 않아 열거가 반복되는 틱에서
  별칭 수만큼의 500ms 타이머가 수만 개 동시에 떠 있었다.
- ~~부분 실패한 worktree 목록이 성공한 프로젝트까지 매번 다시 조회한다~~ — **해결.**
  `src/worktreeDiscoveryPageCache.ts`는 성공한 가족 목록과 실패한 프로젝트 ID를 함께 짧게 보존한다.
  다음 조회는 성공 부분을 재확인하고 실패 후보만 다시 찾으며, 부분 결과를 새로 저장해도 원래 TTL을
  늘리지 않는다. 실행 직전 대상 검증과 목록의 `complete:false` 경고는 그대로 유지한다.

## 「아젠투지 대화」 창의 읽기 비용 — 결정적 하네스로 고정 (2026-11-09)

`tests/agentstoz-rooms-performance.test.ts`(`bun test`에 포함). 가상 시계가 창의 실제 폴링 루프(`startRoomPoll`)와 방 라운드
(`deviceRoomPollRound`·`hallPollRound`·`createPageFollower`)를 진짜 OPS dispatch·암호화 보낸 기록 장부(임시 폴더) 위에서 돌린다 —
상대 Mac만 가짜이고 네트워크는 없다. **시간이 아니라 횟수·바이트만** 단언한다(위 「시간 값을 단언으로 만들지 말 것」과 같은 이유).
- 진행 중인 작업 하나의 status 읽기: 10분 **39** · 30분 **79** · 60분 **94**(5초마다였으면 120 · 360 · 720).
- 열린 기기 방, 10분째 1분: 호출 **32**(기기 목록 4 · overview 12 · 방 쪽 14 · status 2). 장부 읽기 26회 모두 `rev`로 「unchanged」
  **123 B**, 복호화 0회(옛 약 48회 전체 쪽).
- 전체방(두 Mac에 물은 질문 하나 진행 중) 1분 **37**, 「이 기기」 방 **28**. **창이 가려지면 0**, 다시 보이면 그 자리에서 한 라운드.
- 루프 자체(리뷰가 더함, 2026-11-09): 답이 안 온 읽기 옆에 두 번째 읽기는 없고, 그 읽기가 나가 있는 동안 가려지면 그 뒤로는 읽지 않는다.
  실패(`false`·throw)는 10 · 20 · 40 · 60초, 60초를 넘지 않고, 성공하면 다시 5초. 위 숫자만으로는 이 셋이 빠져도 통과했다.
- 컴포넌트의 `usePoll` 호출 목록(주기·`visible` 조건)을 소스 검사가 하네스의 루프와 같게 묶는다 — 루프를 더하거나 주기를 바꾸면 이
  테스트와 이 숫자를 함께 고친다. 업무 스레드 카드(`OpsRoomThreads.tsx`)의 제 폴링은 세지 않는다(그것도 `visible`일 때만 돈다).

## 휴대폰 「에이전트」 목록의 Mac 쪽 읽기 — 1.8초가 어디서 났나 (2026-11-24)

실기(아이폰, 인터넷 릴레이, 2026-11-23)에서 Mac의 `agents.list` 응답이 약 1.8초였다. 고치기 전에 쟀다.

- **어디서 났나**: `createMobileAgentsHost`의 `list`가 기다리는 둘 중 `readContextUsageSnapshot()`이 거의 전부였다. 이 Mac에서
  `GET /api/context-usage`(같은 함수)는 1.43~1.51초(부하 중 1.74~1.81초). 그 안에서 `readClaudeSessionMetadata`가
  `refresh().get(id) ?? refresh(true).get(id)`였다 — 색인에 없는 세션 하나마다 `~/.claude/projects` 전체를 **강제로 다시 훑는다.**
  색인은 최근 512개 대화 기록만 담으므로, 그보다 오래된 상태줄 스냅샷은 매번 놓친다. 읽기 전용 재현(실제 폴더): 읽을 것이 있는
  행 99개 중 57개가 놓쳤고(56개는 최근 512개 밖, 1개는 없음), 항목 6,307개·대화 기록 3,324개를 한 번에 22~40ms씩 **57번**
  훑어 1,288~1,345ms. 나머지는 Orca CLI `status` 0.13~0.23초 + `terminal list` 0.12초, `claude agents --json --all` 0.10초.
- **고친 것**(`src/sessionTranscriptPathIndex.ts`): 강제 재탐색을 1초에 한 번으로 묶었다. 한 스냅샷이 놓친 57행이 한 번의 재탐색을
  나눠 쓴다. 30초 TTL 재사용, 「방금 시작한 대화는 색인에 없을 수 있으니 한 번 더 본다」는 그대로다(1초 뒤 다음 조회가 다시 본다).
  폴더를 못 읽은 경우도 행마다 다시 시도하지 않는다. **경로 색인일 뿐 결과 캐시가 아니다** — 대화 제목·사용량은 매번 파일에서 읽는다.
- **측정**(`bun scripts/perf/run-baseline.ts --only agents --samples 5`, Mac17,2, 중앙값): 새 측정 둘을 더했다.
  `remote.agents.list`(흔적 없는 Mac, 프로젝트 150개) 225 → 213ms(잡음), `remote.agents.list.claude-history`(대화 기록 3,200개·
  상태줄 스냅샷 100개 중 56개가 최근 512개 밖) **671 → 236ms**. 실제 이 Mac의 폴더로는 재탐색 몫 약 1.3초가 약 24ms가 된다.
  ⚠️ `docs/perf/baseline.json`은 다시 만들지 않았다(26개 그대로, 다른 Mac에서 잰 값) — 두 측정은 비교에서 「new」로 나온다.
- **남긴 것과 이유** (남은 약 0.2초의 구성, 격리 하네스 150개 프로젝트: 대상 확인용 인벤토리 약 47ms + 목록용 인벤토리 약 47ms +
  바인딩·동의·워크룸·전송 약 135ms):
  - 인벤토리를 두 번 읽는 것을 하나로 합치지 않았다. 앞의 것은 **이 요청이 그 프로젝트를 볼 수 있는가**를 정하는 대상 판정이고
    (「실행 직전 대상 판정은 캐시를 쓰지 않는다」), 뒤의 것은 목록의 소유 판정이다. 합치면 47ms를 얻고 신뢰 경계를 하나로 섞는다.
  - 목록 결과를 짧게 보관해 다시 쓰지 않았다. 답은 그 휴대폰에 허용된 프로젝트로 걸러진 것이라 다른 컨트롤러와 나눌 수 없고
    (「다른 컨트롤러의 걸러진 결과를 보관하지 않는다」), 휴대폰은 20초마다 한 번 묻기 때문에 같은 휴대폰 안에서도 재사용될 일이 드물다.
    `agents.open`·`agents.screen`은 이미 목록을 믿지 않고 새로 읽는다 — 그대로다.
  - 미리 데우기(휴대폰이 깨우면 스냅샷을 먼저 읽어 두기)도 하지 않았다. 차가운 첫 요청에서는 `taskTargetBindings`도 새로 만들어야 해서
    얻는 것이 작고, 휴대폰 쪽은 저장해 둔 목록을 먼저 그린다(remote-control 「에이전트」 절).
- 검증: `tests/session-transcript-path-index.test.ts`(57행이 재탐색 한 번·1초 뒤 새 대화 발견·TTL·못 읽는 폴더·거꾸로 간 시계·
  api-server 배선). ⚠️ 실기에서는 재지 못했다 — Mac 앱을 새로 설치해야 적용된다.

## 워크룸 긴 세션 — 5만 줄 빠른 출력에서 Mac 패널과 휴대폰 화면 (T13, 2026-11-30)

`bun run perf:baseline -- --only longsession` (측정 모듈 `scripts/perf/workroom-long-session.mjs`, 가짜 호스트
`scripts/perf/workroomLongSessionHost.ts`, 하네스 페이지 `scripts/perf/workroom-long-session/`). 비교 기준은 **별도 파일**
`docs/perf/workroom-long-session.json`이다 — `--only longsession --compare docs/perf/workroom-long-session.json`.
(`docs/perf/baseline.json`은 다른 Mac에서 잰 26개라 섞지 않았다. 그 파일과 비교하면 이 12개는 「new」로 나온다.)

- **무엇을 재나**: 실제 `AiTerminalPanel`을 **프로덕션 번들**(압축만 끔 — CPU 프로필에서 이름이 보이게)로 Chromium에 띄우고,
  터미널 요청은 Playwright가 가짜 호스트로 답한다. 가짜 호스트는 사이드카와 같은 부품이다: 1,024자 조각·1,000,000자 보관
  (`aiTerminalService`의 `append` 규칙), `terminalOutputPage`(4조각·8.5KB 한 쪽), 휴대폰 첫 두 읽기의 `AiTerminalScreen.snapshotPage`.
  3001·CLI·네트워크·Vite 개발 서버 없음(정적 파일은 Bun.serve 빈 포트). 출력은 100줄 × 500묶음 = **5만 줄(약 4.5MB)** 을 20ms마다
  (색·한국어·가끔 폭을 넘는 줄, 묶음마다 `\r\x1b[2K` 상태줄 다시 그리기), 끝에 표식 한 줄.
- **측정 12개**(Mac 1440×900 · 휴대폰 390×844 remote 각각): `catch-up`(호스트가 마지막 줄을 붙인 때 → 표식이 패널 xterm에 보일 때),
  `chunk-p95`(xterm `write` → 콜백), `frame-p95`(rAF 간격), `long-tasks`, `heap`(강제 GC 두 번 뒤 JS 힙, **새 단위 `MB`**),
  `reopen-first-frame`(패널을 숨겼다 보이기 — 읽기 커서 0부터 → 표식).
- **회귀 판정은 「중앙값 > 기준×1.2」 그리고 「증가분 > 바닥」 둘 다일 때다**(새 필드 `regressionRatio`. 기준선 파일 쪽 비율이 이기고,
  부르는 쪽이 더 엄한 `--ratio`를 주면 그것이 이긴다 — `Math.min`). ⚠️ **바닥이 있어 실제 실패 지점은 1.2배보다 느슨하다**(리뷰 2026-11-30 —
  처음 기록은 「1.2배에서 실패」라고 적었지만 조각 p95 바닥 8ms는 약 21배였다). 바닥을 측정 크기에 맞춰 줄인 뒤의 실제 실패 지점(2026-11-30 기준선):
  | 측정 | 바닥 | Mac 실패 지점 | 휴대폰 실패 지점 |
  |---|---|---|---|
  | catch-up | 50ms | 43.7 → 약 94ms(약 2.1배 — 작은 값이라 바닥이 정한다) | 707 → 약 848ms(1.2배) |
  | chunk-p95 | 1ms | 0.2 → 1.2ms 넘게(약 6배 — 1ms 아래는 잡음) | 0.9 → 1.9ms 넘게(약 2.1배) |
  | frame-p95 | 2ms | 9.1 → 11.1ms 넘게(약 1.22배) | 9.2 → 11.2ms 넘게(약 1.22배) |
  | heap | 2MB | 8.0 → 10MB 넘게(약 1.25배) | 6.8 → 8.8MB 넘게(약 1.3배) |
  | long-tasks | 2개(기본) | 0 → 3개 이상 | 0 → 3개 이상 |
  | reopen-first-frame | 50ms | **비교 대상 아님**(표본 842~5,208ms로 흔들렸다 — 보여 주기만) | 453 → 약 544ms(1.2배) |
  `tests/perf-baseline.test.ts`·`tests/perf-workroom-long-session.test.ts`가 비교 규칙·MB 단위·커밋된 파일 모양을 본다(시간 값은 단언하지 않는다).
- **측정이 지목한 가장 나쁜 것과 고친 것 — 휴대폰 따라잡기 39.7초 → 0.7초(커밋된 두 실행의 중앙값).** 휴대폰의 원격 읽기는 한 번에 8.5KB, 요청 간격 140ms
  이상(`REMOTE_REQUEST_INTERVAL_MS`)이라 초당 약 57KB가 한계다. 출력이 초당 약 410KB로 쏟아지면 휴대폰은 계속 뒤처지고, 호스트가 1MB
  보관 범위 밖으로 밀어낸 뒤에는 「이전 출력 일부가 보관 범위를 넘었습니다」를 띄우며 처음부터 다시 그리기를 되풀이했다.
  두 숫자 모두 커밋돼 있다(같은 Mac·같은 하네스·표본 3, 2026-11-30 다시 잼): 고치기 전 `docs/perf/workroom-long-session.before-fix.json`
  (커밋 8070d087에서 `src/AiTerminalPanel.tsx`만 6e1d80ea6 판으로 되돌려 잼 — 그래서 `gitDirty:true`, load 10~17) 휴대폰 catch-up
  중앙값 **39,661ms**, 고친 뒤 `docs/perf/workroom-long-session.json`(깨끗한 트리 8070d087, load 13~24) **707ms**.
  (처음 기록의 「39,776 / 40,037 / 39,844ms·다시 그리기 55~58번」과 「39,655ms·48번」은 커밋되지 않은 실행이라 위 파일로 바꿨다.)
  고친 곳: `createTerminalReadPlan`·`createRemoteCatchUp`(`src/aiTerminalScheduling.ts`) — 연속 8쪽(`WORKROOM_CATCH_UP_SNAPSHOT_PAGES`)이 모두 `hasMore`였거나
  보관 범위를 넘은 답이 오면, 패널(`AiTerminalPanel`)은 그 답을 쓰지 않고 화면을 비운 뒤 **처음 열 때와 같은 스냅샷 읽기**(after 0,
  `snapshot`, 두 쪽)로 호스트의 현재 화면부터 다시 읽는다. 와이어 키·DTO는 그대로다(이미 있는 `snapshot` 요청).
  - ⚠️ 건너뛴 출력은 **휴대폰 스크롤백에 남지 않는다**(스냅샷은 스크롤백 60줄까지만). 보통 답(수십 KB = 몇 쪽)은 8쪽에 닿지 않는다.
  - ⚠️ 사람이 **위로 올려 읽는 중이면 건너뛰지 않는다**(`readingBack` — 비우면 읽던 줄이 사라진다). 그때는 예전처럼 따라 읽는다.
  - ⚠️ 스냅샷을 모르는 옛 Mac(스냅샷 읽기를 `aiTerminalSnapshotUnsupported`로 거절한 Mac)에는 다시 묻지 않는다(`snapshotUnsupported()`) — 예전 동작 그대로.
  - ⚠️ **스냅샷 키를 알지만 스냅샷을 못 만드는 Mac**(헤드리스 사본 없음·폐기·직렬화 실패 — `aiTerminalService.ts`의 `snapshotPage`가 null/throw)은
    오류 없이 **보통 쪽**으로 답한다. 점프 뒤 커서 0의 보통 쪽은 보관 범위의 가장 오래된 쪽이라, 처음 판은 8쪽마다 다시 점프해 같은
    앞부분만 영원히 읽었다(리뷰 재현: 1MB 보관에서 5,000번 읽기·점프 500번·커서 0 — 처음 기록의 「한 주기 약 10번 읽기, 출력이 멈추면 멈춘다」는
    틀렸다). 지금은 **점프 뒤 스냅샷 읽기의 답이 `truncated:false`면**(진짜 스냅샷 쪽은 언제나 `truncated:true`) 그 Mac은 스냅샷을 못 주는
    것으로 보고 다시 점프하지 않는다 — 점프 한 번 뒤 예전처럼 쪽마다 따라 읽어 끝에 닿는다. 첫 열기에는 이 판정을 쓰지 않는다(짧은 세션은
    「스냅샷할 것 없음」으로 정상적으로 보통 쪽이 온다). 회귀: `tests/perf-workroom-long-session.test.ts`가 패널과 같은 결정 함수로
    `LongSessionHost`를 `headless` 켜고·끄고, 위로 올려 읽는 중, 종료 세션에서 끝(`host.next`)까지 몬다. 하네스(`workroom-long-session.mjs`)는
    여전히 헤드리스 사본이 있는 호스트만 잰다.
  - ⚠️ 건너뛰는 답에서 `return`하지 말 것 — 그 함수의 `return`은 폴링을 끝낸다(종료 세션의 `return`도 `jumped`면 건너뛴다).
  - Mac 패널은 바꾸지 않았다 — 로컬 읽기는 따라잡는다(따라잡기 약 0.1초, Long Task 0~4개, 조각 p95 0.4ms).
- **남긴 것**: Mac 패널의 **다시 열기**가 보관된 1MB를 8.5KB 쪽 약 118번으로 다시 읽는다(부하 낮을 때 약 0.6초, load 100 근처에서
  0.8~5.2초). 스냅샷을 쓰면 빨라지지만 Mac은 스크롤백 2,000줄을 그대로 보여 주는 것이 목적이라 쓰지 않았고, 쪽 크기(8.5KB)는 옛
  휴대폰이 검사하는 와이어 한도라 로컬만 키우려면 프로토콜 결정이 필요하다. 메모리는 줄 수와 함께 자라지 않는다(힙 약 7~8MB,
  xterm 스크롤백 2,000줄·휴대폰 읽기용 사본 0줄).
- ⚠️ **기준선은 깨끗한 트리(8070d087)에서 load 13~24로 다시 쟀다**(처음 기록은 dirty 트리·load 61~108이었다). 14코어 Mac이라 완전히 조용하지는
  않다 — 조용한 Mac에서 다시 재면 「improved」가 나올 수 있고, 그때 `--out docs/perf/workroom-long-session.json`으로 새로 쓴다.
  실제 휴대폰(WebKit·릴레이 두 홉)에서는 재지 않았다.

## AI 백그라운드 탭의 비공개 링크 비용 — 실제 CEF (F14, 2026-11-30)

`bun scripts/perf/agent-tabs.ts --tabs 4 [--build]`가 네이티브 QA 앱(`tests/workroom-browser-native.mjs --perf-agent-tabs=N`)을 한 번 띄워
`docs/perf/agent-tabs.json`(perf:baseline 모양, `reproducible:false`)을 쓴다. 모양은 `tests/perf-agent-tabs.test.ts`가 본다.
숫자와 해석은 `docs/claude/workroom.md`의 「AI 탭 여러 개를 열어 둘 때의 비공개 링크 비용」. ⚠️ 날것의 링크·렌더러 비용(숨은 뷰당 메모리·CDP 왕복)이다 —
`WorkroomBrowserHost`를 거치지 않으므로 에이전트의 병렬 observe 비용이 아니다(제품에서 한 워크룸의 동작은 `queue()`로 직렬이고 observe는 활성 탭만 본다).
RSS·CPU는 단계마다 표본 하나(n=1)이고 부하가 큰 Mac에서 쟀다. ⚠️ QA 앱→러너 요청은 소켓 시간 제한(os error 35)이 있어
긴 측정은 러너가 백그라운드로 돌리고 앱이 2초마다 다시 묻는다(`perfAgentRun`).

## 여정 채점 하네스 — 조작 수는 세고, 시간은 단정하지 않는다 (M6 J1·J2·J4, 2026-12-05)

`bun run perf:journeys`(= `bun scripts/perf/journeys/run-journeys.ts`). 순수 부분(`stepCount.ts`·`verdict.ts`·`runPolicy.ts`·
`schema.ts`)은 `tests/perf-journey-steps.test.ts`가 지킨다. 실행부(`recorder.js`·`actor.mjs`·`run-journeys.ts`·`isolation.ts`·
`lock.ts`)와 실기 표(`real-sheet.ts`)도 같은 테스트 파일이 덮는 데까지 덮는다. 여정별 시나리오(J3)는 아직 없고, 지금 있는 변형은
엔진 보정(`scenarios/calibration.mjs` + `calibration.html`) 둘뿐이다.

- **세는 규칙(BASELINE과 같다)**: 탭·클릭 1, 단축키 1, 입력칸 포커스+입력 1(Shift+글자는 입력), 접힌 작성창 펴기 1, 컨트롤에
  닿으려고 필요한 스크롤 1(400ms 안의 휠 묶음 하나), 시스템 대화상자 1, 실행·알림 탭 1, 기다림 0. 끝 조건이 처음 참이 된 뒤는 세지
  않는다. pointerdown/up/click은 800ms 안의 한 동작으로 묶는다.
  - ⚠️ **WebKit은 터치의 pointerdown을 touchstart보다 먼저 쏜다**(Chromium은 반대). 기록기는 둘 중 나중 것을 먼저 것의 동작에
    붙인다. 이것을 빠뜨리면 WebKit 탭이 전부 두 번 세진다(실측 2026-12-05: 보정 14 → 21).
  - ⚠️ **WebKit에서는 `isMobile`을 켜지 않는다** — 그 모드에는 휠이 없다(`Mouse wheel is not supported in mobile WebKit`). 휴대폰
    e2e(`tests/remote-phone-layout.e2e.mjs`)와 같게 Chromium만 모바일 흉내를 쓴다.
- **「보인다」의 정의는 하나다**(`recorder.js`의 `visibleNow`): 상자의 50% 이상이 화면 안, 상자 가운데를 찍으면 그 요소(또는 자손),
  자신과 조상에 `aria-hidden`/`inert`/`hidden`/투명도 0이 없음. 조작기의 탭 준비, 끝 조건, 첫 화면이 모두 이것을 쓴다.
- **시나리오는 `page`를 받지 않는다** — `actor`(좌표로 탭·입력·키·대화상자 수락)와 `probe`(읽기)만 받는다. 실행기는 기록기가 본
  조작 수와 조작기 기록을 맞춰 보고, 다르면 `count-mismatch`다. 조작 수를 상수로 적어 두고 맞추지 않는다.
- **엔진 보정**: 세트마다 쓰는 엔진에서 먼저 알려진 순서(14단계)를 돌린다. 다르면 그 엔진의 변형은 돌리지 않고 세트를 무효로 한다.
  `--only calibration-webkit,calibration-chromium --runs 1 --steps-only`가 앱 빌드 없이 실행기를 증명하는 최소 실행이다.
- **시간은 단정하지 않는다.** 결과에 적기만 한다. `--steps-only`(백그라운드 QoS 전제)면 시간 칸을 비운다. 부하 대기(load1 >
  0.7×CPU면 최대 120초) 뒤에도 높으면 그 회차에 `noisy`를 붙이고, 소란한 세트의 시간은 판정에 쓰지 않는다.
- **다시 보내지 않는다.** `{send:true}` 조작은 선언한 수만큼만 되고 넘치면 `harness-replay-blocked`다. **첫 보내기는 가짜가 받은
  것으로 본다**(입력·제출·시작·이어 열기 중 하나라도 센 회차, `RunFake.firstSendAt`) — 조작기 기록이 아니다. 앱이 스스로 보낸 것도
  보내기다. 가짜가 보내기를 받은 회차의 `count-mismatch`·`unmocked`·`harness-timeout`은 실패(`-after-send`)이지 교체가 아니다.
  T0 전 교체는 **네 가지뿐**: `browser-start`(컨텍스트·바인딩·가로채기 준비), `fake-start`, `port-conflict`, `start-state`(setup
  실패·시작 상태 불일치·끝 조건이 이미 참). 첫 조작 전에 컨트롤이 탭 가능해지지 않은 것(`target-not-ready`·`target-covered`)은 앱의
  실패로 센다. 교체는 세트당 3번까지이고 네 번째 무효면 그 변형은 `inconclusive`다. 외부 호스트는 교체 없이 세트 중단이다.
- **보내기 수**: 선언보다 많으면 `send-count`(중복 보내기 — 안전 위반, 실기 `duplicate_send=Y`와 같은 불변식), 적으면
  `send-missing`(여정 실패)이다. T0 전에도 센다.
- **끝 조건은 T0부터 120초 안**에 참이 돼야 한다. 기다림도 T0+120초까지이고, 넘거나 끝내 안 보이면 `end-not-seen`이다.
- **대화상자는 기록하고 열어 둔다.** 수락은 `actor.acceptDialog()`만 한다(1단계). 회차 끝에 열려 있으면 `unexpected-dialog`다.
- **가짜만 쓴다.** 컨텍스트 단위 가로채기: **네트워크로 나가는 곳은 실행기의 정적 서버 하나뿐이다**(`routeDecision`). 가짜는 자기
  호스트를 catch-all보다 나중에 등록한 자기 경로로 직접 답한다 — 가짜가 답하지 않은 요청은 그 가짜가 맡은 호스트라도 외부 호스트로
  기록하고 끊으며 세트를 멈춘다(예전의 「허용 호스트」 통과는 없앴다). 정적 서버의 `/api/*`는 404로 답하고 `unmocked`로 센다.
  WebSocket도 정적 서버로만 잇는다. 외부 호스트와 `unmocked`는 시작 상태가 틀린 회차에서도 센다.
  `--scenarios <dir>`로 손으로 확인했다(2026-12-05: `/api/foo` → 무효·교체 3번 → inconclusive, `example.com` → 세트 중단).
- **출력은 저장소 밖**: `$TMPDIR/agentstoz-journeys/<시각>-<head7>/`의 `runs.jsonl`·`journeys.json`·`journeys.md`. 남길 것만
  `--out <파일>.json`으로 복사한다. 측정 결과를 커밋하지 않는다. 비교 파일(`competitors.json`, BASELINE 추정값 S/D/I)은 실행 결과와
  섞지 않는 별도 파일이다 — 실측이 들어와도 그 파일은 고치지 않고 합친 결과에만 `M`으로 들어간다.
- **잠금**: `$TMPDIR/agentstoz-journeys/.lock`(PID). 살아 있는 실행이 있으면 거절하고, 죽은 PID의 잠금은 **사람이 지운다**.
- **Ctrl-C는 실행기가 맡는다.** 브라우저는 Playwright의 신호 처리 없이 띄운다(`handleSIGINT/SIGTERM/SIGHUP: false`). 첫 신호(SIGINT·
  SIGTERM·SIGHUP)는 세트를 `interrupted`로 적고 브라우저를 닫아 진행 중 회차를 끝낸다(보정도 멈춘다). 두 번째 신호는 바로 끝낸다.
  어느 길로 끝나든 `exit` 백스톱이 잠금을 풀고 임시 HOME을 지운다.
- **종료 코드**: `0` 유효한 세트 · `3` 무효한 세트(보정 실패·세트 중단·스냅숏 변경·lsof 적중 포함) · `1` 실행기 오류 · `2` 잠금 거절 ·
  `130` 중단.
- **격리 증명**: 브라우저의 `HOME`·`TMPDIR`·`XDG_*`는 세트의 `mkdtemp`다. 세트 앞뒤로 실제 앱 데이터·`~/.claude`·`~/.codex`·
  `~/.gemini`·`~/.hermes`·로그인 키체인의 최상위 항목(이름·mtime·크기)을 비교하고, 회차마다 실행기와 자식들을 `lsof`로 본다.
  WebKit의 Networking·WebContent·GPU 도우미는 launchd가 띄워(PPID 1) 자식 탐색에 안 잡히므로, 브라우저 설치 폴더의 프로세스 중
  환경에 격리 `HOME`이 있는 것을 `ps eww`로 찾아 함께 본다(실측 2026-12-05: 셋 다 격리 HOME을 물려받음). 못 찾은 WebKit 회차는
  회차 `notes`·`environment.isolation.webkitHelpers`·`journeys.md`에 「UI 프로세스만 봤다」고 남는다.
  ⚠️ **설치된 앱·Hermes·다른 에이전트가 떠 있으면 스냅숏은 거의 항상 바뀐다**(실측 2026-12-05: `app-data/*.sqlite-wal`·`-shm`,
  `~/.hermes/kanban.db-shm`, `~/.codex/logs_2.sqlite-wal` — 같은 시간 `lsof` 적중은 0). 설계대로 그 세트는 무효로 적히고 바뀐
  항목이 남는다. 유효한 세트가 필요하면 그 프로그램들을 끈 채 돌린다(소유자 결정).
- **실기 표**(`real-sheet.ts`, 틀은 `real-sheet.template.csv`): 칸마다 URL 쿼리·토큰 모양·이메일을 거절한다(`video_sha256`만 긴
  16진수 허용). ②-notif·④는 `event_at − prompt_sent_at ≥ 4분`(Mac 무조작), AZ 냉시작(①-cold·②-icon·④-cold)은
  `t0_at − last_controller_touch_at ≥ 11분`(마지막 컨트롤러 뒤 10분부터 휴면)이어야 하고, 어기면 그 줄은 무효다. AZ ②-notif·④에서
  `screen_control=off`면 `blocked`다. `draft_lost=announced`는 「소유자 판단 필요」로 간다. 영상 파일은 읽지도 남기지도 않는다.
  - 시각 칸은 있을 수 없는 값(25시·61분·13월·2월 30일·±24시 이상 시간대)이면 표 검사에서 거절하고, 규칙 판정에서도 빈 칸으로 본다.
  - `wrong_session`·`duplicate_send`·`draft_lost`는 **상태와 상관없이 모든 AZ 줄에서** 센다 — 타이밍·리셋 때문에 무효가 된 줄도.
    조작 수·시간은 유효한 줄에서만 쓴다. 시간 최대(첫 화면·반영·완료)는 실패한 유효 줄도 포함한다.
  - 경쟁 제품의 실측은 **유효 3회 이상**일 때만 `M`으로 BASELINE 추정값을 바꾼다. 적으면 추정값을 두고 메모를 남긴다.
- **판정 보호**: 무효한 자동 세트나 `inconclusive` 변형에서는 어떤 기준도 PASS가 되지 않는다(PASS → `inconclusive`, FAIL은 그대로) —
  실기와 합쳐도 같다. `journeys-real.md`는 자동 세트의 유효·무효와 사유를 적는다.
- ⚠️ **조작기 테스트의 가짜 `page.evaluate`는 `window`를 「없음」으로 되돌려야 한다**(2026-12-07, `tests/perf-journey-phone.test.ts`).
  `bun test`는 모든 파일을 한 프로세스에서 돌린다. 예전 도우미는 `g.window = before.window`로 되돌려 값이 `undefined`인 **자기 속성**을
  남겼고, 뒤에 도는 `workroom-browser-placement`·`workroom-device-selection`의 `'window' in globalThis` 검사가 전체 실행에서만 실패했다
  (따로 돌리면 통과 — 12-06 패키지 노트들이 「순서에 따른 실패, 다른 파일이 window를 흘린다」로만 적어 둔 것의 원인이다). 지금은 원래 없던 `window`·`requestAnimationFrame`을
  `delete`로 지우고, 같은 파일의 「leaves no window … behind」 테스트가 이것을 지킨다. 전역을 빌려 쓰는 새 테스트도 존재 여부까지 되돌린다.
- **속도**(①-cold·②-icon·④-cold): Q1 답 전에는 미측정. 측정값 하나라도 한도를 넘으면(첫 화면 > 5초, 반영 > 10초) FAIL. PASS는 그
  변형이 정의하는 값마다 실기 유효 값이 3개 이상일 때만이다 — 반영(t_reflect)은 ②-icon만 정의한다.

## 원격 냉시작 경로 — 휴대폰을 다시 열어 「에이전트」가 살아날 때까지 (S1, 2026-12-05)

`bun run perf:baseline -- --only coldpath --out docs/perf/remote-cold-path.json` (모듈 `scripts/perf/remote-cold-path.ts`).
비교 기준은 **별도 파일** `docs/perf/remote-cold-path.json`이다 — longsession과 같은 이유로 `baseline.json`에 섞지 않는다
(그 파일과 비교하면 전부 「new」). ⚠️ `--only coldpath`를 돌릴 때는 **반드시 `--out`/`--compare`에 이 파일을 준다** — 빠뜨리면 기본
`docs/perf/baseline.json`을 덮어쓴다.

- **무엇이 진짜고 무엇이 모형인가**: 휴대폰 쪽 `RemoteControlRelayController`와 Mac 쪽 `RemoteControlInternetAgent`는 **실제 코드**다
  (박자 1초/5초/20초·dormant 분할 폴링·`session.ready`·기능 탐색·영수증 모두 그대로). 릴레이는 메모리 모형으로 SQL과 같은 도장 규칙
  (휴대폰 send는 늘, receive는 10초 지난 때만; 호스트 list·receive는 10초, send는 늘)·봉투 10분 TTL을 따른다. RPC 하나는 `L/2` 가서
  적용하고 `L/2` 돌아온다. 포털의 냉시작 읽기(`connectHost`·1초 폴링·빚진 탐색·전체 목록 훑기·첫 목록 재시도·작업 폴더 목록·
  `RemoteAgentsList`의 `agents.list`)는 **모형**이다 — 순서와 조건만 옮겼고 React는 없다. 앱 아이콘 = 0, 부팅 2.2초, Mac의 `agents.list` 처리 0.25초.
- **시계는 가상이다**(`VirtualClock`): 타이머는 시간 순, 같은 시각은 건 순서. 한 단계마다 `setImmediate`를 돌려 일이 멈출 때까지
  기다리고, **진행 중인 WebCrypto가 있으면 시간을 옮기지 않는다**(`crypto.subtle`을 감싼 계수기 — 1MB digest가 `setImmediate` ~265번 걸린다).
  그래서 한 번 돌린 결과는 결정적이고, 실제 시간은 한 번에 ~45ms다. `t-live`는 가상 시간이라 기계 부하와 무관하지만 **모형의 값**이어서
  `reproducible:false`(보이기만), `critical-exchanges`·`phone-rpc-per-open`은 `reproducible:true`(비교, 후자는 바닥 10)이다.
- **격자**: L 100..600ms × Mac 상태(active 20초·idle 3분·dormant 12분 닫혀 있음) × 재시작 여부 × 위상 0..19초 = 720번.
  재시작은 닫힌 뒤 5초에 일어난다 — 휴대폰이 볼 때는 새 Mac이고, dormant면 그 `session.ready`가 10분 TTL로 사라진 뒤다.
- **보정(S1b, 2026-12-05)**: 모형의 요청 순서는 실제 포털 번들의 e2e 시간표(아래)에 맞췄다. 복원된 홈은 「에이전트」보다 먼저
  `workspace-roots.list`(한 번)와 접힌 「더 보기」 안의 주간 잔여 카드(`usage.weekly` → `usage.weekly.accounts`, 같은 닻)를 줄 세운다 —
  설계 §2.1의 「탐침 + 확장 탐침 + 0쪽 + `agents.list`」에 없던 두 교환이다. 작업 폴더 읽기는 실제 번들에서 탐침 앞에 갈 때도,
  0쪽 뒤에 갈 때도 있다(경쟁) — 어느 쪽이든 「에이전트」 앞이라 임계 교환 수는 같다. 모형은 앞쪽을 쓴다. RPC 하나는 L × (1 ± 0.25)
  (실행마다 정해진 씨앗)이라 1초 폴링과 다른 타이머가 박자를 맞춰 걷지 않는다.
- **오늘 잰 것(가상, 07c52a40 + S1b)**: 위상 20개 평균 `t-live` active 10.1–28.5초, idle 12.5–33.9초, dormant 15.7–32.9초(L 100→600),
  임계 교환 6–9개. 재시작한 Mac은 `t_projects`가 2.4–3.4초로 빠르지만(`session.ready`가 0쪽을 싣는다) 기본 탐침·확장 탐침이 다시 들어
  12.8–40.6초. **멈춤**: 연결 경로의 0쪽 요청은 1초 폴링이 같은 때 시작한 확장 탐침이 `busy`를 쥐면 건너뛰고, 첫 목록 재시도는 1.5초마다
  10번 `busy`를 보고 포기한다. L이 크면(폴링 한 바퀴 2L이 1초 근처) 0쪽을 다시 묻는 길이 없어 「에이전트」에 닻이 없다 — dormant L≥300,
  idle L≥500에서 위상 20개 중 1–3개(`stalled-opens`). 실기에서는 「받는 중」에서 사람이 다시 눌러야 한다(모형 예측, 실기 미확인).
  L≥500이면 1초 폴링 한 바퀴가 1초를 넘어 2분 열기당 휴대폰 RPC가 ~250 → ~135로 준다. ⚠️ 깨어 있는 Mac의 실기 값(HANDOFF 12.5/13.7초,
  L ≈ 0.3초)보다 모형 중앙값(active L300 16.2초)이 20–30% 비관적이다 — 순서는 맞췄고 절대 시간은 맞추지 않았다.
- **e2e 시간표** (`bun tests/remote-copy-states.e2e.mjs <portal 빌드> chromium|webkit cold-path-timeline`, `web-mobile` 검사가 두 엔진에서
  돌린다): 실제 번들이 `performance.mark('atz:cold:saved'|'projects'|'tappable'|'live'|'workroom-list')`를 찍고(`src/remoteColdStartMarks.ts`,
  쪽마다 처음 한 번, 아무도 읽지 않는 측정 전용) 시나리오는 순서(saved < projects·live ≤ tappable ≤ workroom-list)와 요청 순서
  (0쪽 다음에 「에이전트」)를 단언하고 시각은 찍기만 한다. 가짜 Mac은 답마다 0.3–1초(`state.replyDelayMs`, 지터) 늦게, 한 번에 하나씩 답한다.
  `REPEAT=30`이면 같은 다시 열기를 30번 하고 29번 이상 통과해야 한다(GOAL:47 — M6 판정 단계에서 돌린다).
- **회귀**: `tests/remote-cold-path-budget.test.ts` — 가상 시계 순서, 결정성, 그리고 **S2 이전 순서**(`order: 'current'`)의 고정:
  복원된 휴대폰의 임계 경로(`workspace-roots.list → probe.extended → projects.list#0 → usage.weekly → agents.list`), 재시작 뒤 기본
  탐색이 먼저, 위상 30개(경로 5–9교환·`t_live ≤ 부팅 + W + 교환 수 × (2초 + 5L)`·멈춤 한 건·상한 초과 한 건 고정), 한 번 열기
  RPC·분당 send 상한, 측정 id 모양. S2 이후 순서는 `tests/remote-cold-start-order.test.ts`(아래).
  ⚠️ 이 테스트의 시간은 **가상**이다 — `bun test`에 벽시계 단언이 없다는 규칙을 깨지 않는다.
- **S2 냉시작 순서 뒤(2026-12-05)**: 하네스의 기본 순서는 `'planned'`(`src/remoteColdStart.ts`를 포털과 같이 부른다)이고, S2 이전 값은
  `docs/perf/remote-cold-path.before-s2.json`에 그대로 둔다(같은 격자 720번). 위상 20개 평균 `t-live`(L 100→600, 앞 = 이전):

  | 상태 | 이전 | S2 뒤 | 임계 교환(최대) | 멈춤(20개 중) |
  |---|---|---|---|---|
  | active | 10.1–29.4초 | 5.6–11.0초 | 6–8 → 2 | 0 → 0 |
  | idle | 12.7–33.9초 | 7.7–13.8초 | 6–8 → 2 | 0–2 → 0 |
  | dormant | 15.7–32.9초 | 10.5–15.3초 | 7–8 → 2 | 0–3 → 0 |
  | active, Mac 재시작 | 12.8–34.7초 | 5.5–11.4초 | 7–9 → 2 | 0 → 0 |
  | idle, Mac 재시작 | 15.0–40.6초 | 7.5–14.4초 | 7–9 → 2 | 0 → 0 |
  | dormant, Mac 재시작 | 18.2–39.8초 | 12.4–21.2초 | 8 → 3–5 | 0 → 0 |

  임계 교환 2개 = 0쪽 + 「에이전트」(재시작 뒤에는 탐침 + 「에이전트」 — 0쪽은 `session.ready`가 싣는다). 2분 열기당 휴대폰 RPC는 그대로다
  (재정렬만, ±5). 한 곳이 남는다: dormant·재시작·L 600의 위상 하나는 열기가 20초를 넘겨 **시간 상한이 게이트를 연 순간** 주간 잔여 카드가
  「에이전트」와 같은 틱에 줄을 서 교환이 5개가 된다(그래도 35.8초 < 이전 최대 44.4초). 설계대로의 상한이라 고치지 않았다.
  `tests/remote-cold-start-order.test.ts`가 순수 결정(순서·게이트·훑기 예외·폴링 탐침)과 가상 시계(기능 알려짐 → `projects.list#0, agents.list`,
  재시작 → 탐침이 「에이전트」 앞·기본 탐침 1번, 위상 30개 → 이전보다 느리지 않고 멈춤 없음)를 고정한다. e2e `cold-path-timeline`은 작업 폴더
  읽기·`usage.weekly`·확장 탐침이 「에이전트」 뒤에 오는지도 단언한다(두 엔진, 실제 번들 — 고정 시나리오에서는 `projects.list#0 →
  agents.list → usage.weekly → list`; 같은 지연 씨앗의 run #0–#2에서 live 4.9–6.2초 → 2.8–3.5초).
- **S5 저장된 닻 뒤(2026-12-05)**: 하네스 순서는 `'current'`(S2 이전) · `'s2'`(S2만) · `'planned'`(S2 + S5, 기본)다. 위상 20개 평균
  `t-live`(L 100→600, 앞 = S2만): active 5.6–11.0 → 4.2–7.6초, idle 7.7–13.8 → 6.1–9.1초, dormant 10.5–15.3 → 8.5–11.1초(임계 교환
  2 → 1, 「에이전트」 하나). 재시작한 Mac은 active·idle에서 같다(`session.ready`가 먼저 와 토큰이 달라 힌트를 쓰지 않는다), dormant에서는
  ±1초(낡은 id에 답이 없어 상한까지 기다린다). 휴대폰 RPC는 그대로. **상한을 바꿨다**: 설계의 6번은 dormant에서 위상 절반까지 S2보다
  느렸다(최대 +8.7초, 재시작 뒤 +14.6초) — 6/10/15번을 같은 격자로 재어 15번을 골랐다(`src/remoteColdStart.ts` 머리말). e2e(두 엔진,
  같은 지연 씨앗 run #0–#2): live 2.8–3.5 → 2.1–2.3초, tappable은 0쪽과 함께 2.8–3.2초(그대로), workroom-list 4.2–5.4 → 4.7–6.1초(0쪽이
  늦어진 만큼). 회귀는 `tests/remote-cold-start-order.test.ts`의 「S5 on the virtual clock」.
- **S7 상태 읽기 5초에 한 번(2026-12-05)**: 하네스는 실제 컨트롤러를 쓰므로 그대로 따라온다(`docs/claude/remote-relay.md` 「휴대폰의 1초 폴은
  상태를 5초에 한 번만 읽는다」). 2분 열기당 휴대폰 RPC(중앙값, 앞 = S5까지): L 100 256–260 → 176–181, L 300 226–235 → 162–164,
  L 600 132–138 → 130–133 — 설계 주장(열기당 -48)보다 L ≤ 400에서는 크고(-58~-82), L ≥ 500에서는 작다(-3~-24: 1초 폴 한 바퀴가 이미 1초를
  넘어 상태 읽기가 원래 드물었다). `t-live` 위상 평균은 상태마다 ±1초 안(씨앗 지연 순서가 바뀐 만큼), Mac이 휴대폰을 본 시각(W) 평균도 같다
  (dormant·재시작·L600 6840 → 6852ms). ⚠️ **한 곳이 나빠졌다**: 위 S2 절의 「dormant·재시작·L600의 위상 하나」(위상 0)가 W 4.5 → 12.8초로
  씨앗 운이 바뀌어 열기가 20초 상한을 넘었고, 게이트가 시간으로 열린 같은 틱에 주간 잔여 카드가 터미널 입장을 먼저 잡아 「에이전트」가
  확장 탐침·작업 폴더·1쪽 뒤로 밀렸다 — 47.5초, 교환 7(S2 이전 최대 44.4초보다 길다). S7이 만든 순서가 아니라 S2 게이트의 시간 상한
  가장자리다(고치려면 시간 상한이 「보이는 화면의 첫 읽기가 줄에 선 뒤」에만 나머지를 열어야 한다 — S2 설계 변경이라 S7에서 하지 않았다).
  S2 이전 순서 테스트(`order: 'current'`)도 S7 컨트롤러로 돌므로 값이 옮겨졌다: 경로에 `projects.list#1`이 끼고, 멈춤은
  `dormant L600 phase 15000`, 상한 초과 한 건 `active L600 phase 5000`(폴의 중복 확장 탐침 셋) — 그대로 고정했다. S7 이전 숫자는
  `docs/perf/remote-cold-path.before-s2.json`(S2 이전)과 git 기록의 `docs/perf/remote-cold-path.json`에 있다.
- **모형이 아닌 것**: 실제 네트워크 흔들림, iOS가 백그라운드 페이지를 얼리는 시간, React 렌더, Supabase 쪽 대기. 실기 숫자는 위
  「원격 여정 하네스」(사람이 든 휴대폰)로만 잰다.
