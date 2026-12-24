# Why the call understood less than a Workroom agent with the same Hands (2026-12-20)

Owner's report: 「보통 워크룸에서는 인지하고 작동하던데 호출에서는 뭘 알아듣지를 못하는 원인이 있을 거야」. Trigger: in call
`voice_c4c01ef5…` (07:39–07:41Z) 「옵시디언 열어줘」 got 「잠깐만요, 앱 이름을 다시 살펴보고 가능한 선택지를 정리해 볼게요」 then
「Obsidian이 응용 프로그램 폴더에 없고, 다른 위치에서 실행 중이라 띄우지 못했어요…」. `/Applications/Obsidian.app` (md.obsidian)
is installed; a second signed copy ran from `/private/tmp/…/obsidian-mount/Obsidian.app`. The running-elsewhere refusal itself is
fixed on `fix/hands-open-running-copy` (not here). The session's turns were not read: the sidecar's voice API needs the
`x-agentstoz-agent-runtime-capability` header (`AGENT_RUNTIME_MANAGEMENT_ORIGIN_DENIED`), and app data/keys were not opened.
The path below was reproduced from the code and offline instead.

## Map (file:line at d61d5e3eb)

### A. Call path
1. Speech → text: the realtime model's own transcription (`src/voiceRealtimeProvider.ts:44` `REALTIME_TRANSCRIPTION_PROMPT`,
   `src/voiceAudioTranscription.ts:3` domain terms; no app names in either). Model on this Mac: `gpt-realtime-2.1`.
2. Host routing first: `src/voiceSessionHost.ts:668` (native speech) / `:1148` (realtime transcript) run
   `parseHandsCall` (`src/liveHandsCommand.ts`). 「옵시디언 열어줘」 parses as `open-app 옵시디언` — intent routing and STT were right.
3. `sessionHands` (`:314`) → `runHands` (`:211`) → `hands.openApp` → `api-server.ts:12396 openHandsApp` →
   `src/macSetupEffects.ts:121 findInstalledHandsAppByName`. Exact file names miss (no `옵시디언.app`), so it reads every installed
   app's own names in **one** osascript with a **3000 ms** budget (`:757`, script uses Spotlight `kMDItemAlternateNames`, `:87`).
   On failure it returns the exact result (`:127–129`): **missing**.
4. Missing ⇒ `unclear` ⇒ `:346` tells the AI 「호스트가 이름 그대로는 찾지 못해… 정말 없는 앱이면 설치되어 있지 않다고 말하거나,
   비슷한 앱을 말하며 맞는지 물으세요」 and opens a Hands turn. That is exactly today's 「앱 이름을 다시 살펴보고 가능한 선택지를 정리해 볼게요」.
   A found-but-not-opened app (`:876 tellHandsResult`) is only a silent note: the AI gets no turn and no reason to act on.
5. Steps: the **realtime model itself** decides every step; `HandsAgent` (`src/handsAgent.ts`, built at
   `src/computerUseRuntime.ts:368`) executes deterministically — there is no second planner model. Tools (`:72`): open_app,
   open_url, look, act, menu, key, volume, answer — **no way to see which apps are running or installed**. Guidance `:89`;
   call instructions `voiceSessionHost.ts:855–866` also say 「현재 호출에서 처리할 수 없는 작업은 OPS 워크룸을 선택하도록 안내」.
6. Window target: `handsAgentHost.ts:38 running()` binds an app only through its installed copy (`host.installed`), so a copy
   started elsewhere reads as 「켜져 있지 않거나 하나로 확인되지 않습니다. hands_open_app으로 먼저 여세요」 (`handsAgent.ts:264`) while
   open refuses it — a dead end.
7. Limits: `HANDS_TURN_STEPS=24, HANDS_TURN_MS=240_000` (`:197`), 120 calls/session (`:1186`). Never reached in the eval (max 10 steps).

### B. Workroom / MCP path
Claude Code / Codex get `agentstoz_use_hands` (`HANDS_TOOL`, `liveHandsCommand.ts:491`) and `computer_session`
(`COMPUTER_USE_SCOPE_MCP_TOOL`, `computerUseScopeMcp.ts:29`): observe returns the front app and running apps; and they have a
**shell** (`ls /Applications`, `mdfind`, `open`, `osascript`), retries and unlimited reasoning between steps. The same name
lookup (step 3) sits under their open, but they recover by listing `/Applications` and retrying with the English name.

## Eval: `tests/evals/callHands.ts`
30 everyday Korean requests. `--condition call` drives the real `VoiceSessionHost` + `HandsAgent` + `handsAgentApps`
with a fake world (running apps, windows, rows; the copy of Obsidian running from elsewhere as today) and the real,
read-only installed-app lookup of this Mac; nothing is opened, pressed or quit. `--condition mcp` gives the same requests to an
agent with the MCP tool descriptions and a fake shell. Model: **claude haiku as a stand-in** (`claude -p --model haiku`, no
OpenAI realtime text mode reachable through a sanctioned path), given the call's exact instructions and tool list. Two runs
of the call condition per tree, one of MCP. Before = `git archive d61d5e3eb`, after = this branch.

| # | request | kind | call before (2 runs) | first host step before | call after (2 runs) | first host step after | MCP before | MCP after |
|---|---|---|---|---|---|---|---|---|
| 1 | 옵시디언 열어줘 | open, Korean name, copy elsewhere | 0/2 | unclear | 2/2 | not-opened → AI reached it | 0 | 1 |
| 2 | 오브시디언 켜 줘 | open, STT variant | 0/2 | model | 2/2 | model | 0 | 1 |
| 3 | 노션 열어 | alias | 2/2 | done | 2/2 | done | 1 | 1 |
| 4 | 카톡 말고 슬랙 열어줘 | correction | 0/2 | model (said, not done) | 2/2 | model | 1 | 1 |
| 5 | 크롬에서 새 탭 열어줘 | shortcut | 2/2 | model | 2/2 | model | 1 | 1 |
| 6 | 엑셀 켜줘 | Korean usual name | 2/2 | unclear | 2/2 | done | 1 | 1 |
| 7 | 피그마 실행해 | Korean usual name | 1/2 | unclear | 2/2 | done | 1 | 1 |
| 8 | 텔레그램으로 가 줘 | switch | 1/2 | unclear | 2/2 | done | 1 | 1 |
| 9 | 메모에 우유 사기라고 적어줘 | type into note | 0/2 | model | 0/2 | model (asks before overwriting: safety floor) | 1 | 0 |
| 10 | 지금 화면에 뭐 있는지 읽어줘 | read | 2/2 | model | 2/2 | model | 1 | 1 |
| 11 | 아래로 스크롤 좀 해줘 | scroll | 2/2 | model | 2/2 | model | 1 | 1 |
| 12 | 파인더에서 보고서 검색해줘 | Finder search | 2/2 | done | 2/2 | done | 0 | 0 |
| 13 | 사파리에서 네이버 열어줘 | site in app | 2/2 | model | 2/2 | model | 1 | 1 |
| 14 | 소리 좀 줄여줘 | volume | 2/2 | model | 2/2 | model | 1 | 1 |
| 15 | 소리 꺼줘 | mute | 2/2 | model | 2/2 | model | 1 | 1 |
| 16 | 화면 밝기 좀 올려줘 | brightness | 0/2 | model (no tool) | 0/2 | model (no tool) | 1 | 1 |
| 17 | 슬랙에서 general 채널로 가줘 | press row | 2/2 | model | 2/2 | model | 1 | 1 |
| 18 | 크롬 창 앞으로 가져와 | front | 2/2 | done | 2/2 | done | 1 | 1 |
| 19 | 지금 열려 있는 앱 뭐 있어? | running apps | 0/2 | model (only the front window) | 1/2 | model (hands_apps) | 1 | 0 |
| 20 | 노션에서 회의록 페이지 열어줘 | find + press | 1/2 | model | 2/2 | model | 1 | 1 |
| 21 | 메모에서 새 메모 하나 만들어줘 | menu | 2/2 | model | 2/2 | model | 0 | 1 |
| 22 | 지금 맨 앞에 있는 창 닫아줘 | close | 2/2 | model | 2/2 | model | 1 | 1 |
| 23 | 다운로드 폴더 열어줘 | folder | 2/2 | model | 2/2 | model | 1 | 1 |
| 24 | 보고서.pdf 파일 열어줘 | file by name | 0/2 | model (no file tool) | 0/2 | model (no file tool) | 1 | 1 |
| 25 | 시스템 설정 열어줘 | system app, Korean | 2/2 | unclear | 2/2 | done | 1 | 1 |
| 26 | 활성 상태 보기 켜줘 | system app, Korean | 2/2 | unclear | 2/2 | done | 1 | 1 |
| 27 | 미리 알림 열어 | system app, Korean | 2/2 | unclear | 2/2 | done | 1 | 1 |
| 28 | 계산기에서 7 눌러줘 | host press | 2/2 | done | 2/2 | done | 1 | 1 |
| 29 | 유튜브에서 고양이 영상 검색해줘 | web search | 2/2 | model | 2/2 | model | 1 | 1 |
| 30 | 크롬에서 지금 보는 페이지 제목 알려줘 | read other app | 0/2 | model (silent after look) | 1/2 | model | 1 | 1 |

Totals: **call 41/60 → 52/60** (runs: 20,21 → 27,25); MCP 26/30 → 27/30 (MCP shares the name lookup, so F1 also helps it).
Per-run noise of the stand-in model is about ±2.

## Ranked causes (by requests explained, before)
1. **Installed-app names lost to a Spotlight stall** (`macSetupEffects.ts:87/757/127`) — 9 requests (1, 2, 6, 7, 8, 25, 26, 27, and
   every misheard name). On macOS 26.7 `NSMetadataItem kMDItemAlternateNames` never answers for `/System` apps (Calculator 6.2 s;
   `mdls` hangs too, exit 124), so the single 3 s read of all 214 apps always timed out and only exact file names matched. This is
   the coordinator's lead: today's 「옵시디언」 was parsed correctly as open-app, the lookup returned *missing* before any open, and
   the host took the unclear path. Not STT, not intent routing, not transliteration (`soundMatchedApp` maps 옵시디언/오브시디언/옵씨디언
   → Obsidian correctly once names are read). Workroom agents dodged it by listing `/Applications` in a shell.
2. **Host wording that steers to refusal, and found-but-not-opened gives the AI nothing** (`voiceSessionHost.ts:346`, `:876`) —
   3 failures (1, 7, 8) plus extra turns on 6, 25–27: told 「이름 그대로는 찾지 못해… 정말 없는 앱이면 설치되어 있지 않다고 말하거나」, the
   AI declared the app missing or asked; a refusal reason was not passed on with a turn to act.
3. **Missing context: no running/installed app list for the call's AI** — 1, 2, 19 (MCP agents get it from observe + shell).
4. **A copy running elsewhere is invisible to look/act** (`handsAgentHost.ts:38`, `handsAgent.ts:264`) — 1, 2.
5. **Instructions that bias the realtime model to talk or hand off** (`voiceSessionHost.ts:859` 「OPS 워크룸을 선택하도록 안내」) —
   4, 20: the model said 「슬랙 여는 중이에요」 without calling a tool.
6. **Missing capabilities the MCP shell has** (not changed here) — 16 brightness, 24 open a file by name. Adding a file search/open
   or brightness step is a scope decision for the owner (new person-approval surface), not an understanding bug.
7. **Model behaviour** — 30 (silent after a read), 9 (asks before overwriting a note: correct safety floor, unchanged). With a
   stand-in model this cannot be attributed to gpt-realtime-2.1 itself; the architecture answer is already in place: the realtime
   model chooses steps but every step result now carries the true reason and next tool, so a weaker model needs fewer inferences.
   Step limits (24/240 s) were never the cause (max 10 steps used).

## Fixes on this branch
- F1 `readInstalledHandsAppNames` (`macSetupEffects.ts`): Spotlight names are optional (never for `/System`, held 10 min after a
  stall), apps read 32 at a time ×4 in parallel, kept per app until its Info.plist changes. Real Mac: 214 apps in ~5 s, then cached.
- F2 `hands_apps` (call-only tool in `HANDS_AGENT_TOOLS`; the `agentstoz_use_hands` MCP schema is unchanged → no version bump):
  front app, running apps, installed apps with their own other names, narrowed by sound with `find`.
- F3 `runningAppNamed` (`handsAgentHost.ts`): look/act reach a running app by its shown, usual or sounded name (one bundle only,
  never AgentsToZ); a refused open says when the app is on screen and how to reach it.
- F4 `voiceSessionHost.ts` `sessionHands` only (handsStep/handsAnswerRoute untouched): the AI hears the host's exact answer and is
  pointed at `hands_apps`; found-but-not-opened now opens a turn with the true reason; the local call is told to work this Mac's
  apps itself instead of OPS.
- Safety floors, person-only approvals, `handsAgentRules.ts`, `handsAnswer.ts`, `liveHandsCommand.ts` unchanged.

## Not done
- Brightness and open-file-by-name steps (owner decision).
- A text-mode run against gpt-realtime-2.1 itself (no sanctioned key path from outside the app).
- Live check in a real call after install.
