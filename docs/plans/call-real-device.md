# Call (호출) real-device test

The owner typed 「파세오 닫아」 into the text-only Call box and got 「핸즈 · 이 이름으로 실행 중인 앱 하나를 확인하지 못했습니다.」
twice (AI line + status line) while Paseo was running from /Applications. The suspected cause (installed-app name read
stalling on Spotlight, `resolveInstalledHandsApp` in `src/liveHands.ts`) is fixed on `fix/call-hands-understanding`.
This runner proves it — and the everyday commands around it — on the installed app, the way a person uses the Call.

## Drive path (feasibility, probed read-only 2026-12-20)

- **Local API: not usable.** The dock sends a typed line as `{action:'say',sessionId,text}` to
  `POST /api/agent-runtime/voice` (`src/voiceMediaClient.ts` `sendText` → `localVoiceTransport` →
  `invoke('agent_runtime_request')`). The sidecar accepts that route only with
  `x-agentstoz-agent-runtime-capability`, a per-launch secret the Tauri shell inherits (`isAgentRuntimeManagementRequest`
  in `api-server.ts`). No outside owner tool is given it, and reading it from the process would be a bypass. The
  AgentsToZ MCP has no "say to the call" tool.
- **Accessibility: works.** The installed app (`com.intenet.agentstozbycs`, /Applications/AgentsToZ_byCS.app) has a
  window titled 「아젠투지 호출」. Read-only AX probe from the terminal (Accessibility trusted) found:
  - `AXTextField` desc 「아젠투지에게 입력」, placeholder 「아젠투지에게 입력 · @ 호출 · # 언급」, value settable;
  - `AXButton` desc 「입력한 글 보내기」 (disabled while the box is empty — so "enabled after AXValue" proves the page took
    the value);
  - dock button class `az-voice-dock__call` whose description carries the status (「아젠투지 호출 · 텍스트 시작」 idle,
    「아젠투지 · 텍스트로만 · … · 대화 창 열기」 active);
  - WebKit exposes `AXDOMClassList`, so reply rows are read by class: `az-voice-dock__said` (caption row: 「나」/「아젠투지」
    + text), `az-voice-dock__notice` (status lines incl. 「핸즈 · …」 and 「핸즈 실행 중」), `az-voice-dock__error`.
- The runner therefore sets the box with AXValue, presses send with AXPress, and reads rows by class. It posts no keys
  and never moves the pointer, so any HID activity is the person's. `--keyboard-fallback` (focus the call, paste,
  AXPress) exists only for a page that ignores AXValue; it resets HID idle and makes AgentsToZ the front app.

## Files

- `scripts/call-real-device.ts` — runner (catalog check, setup, send, wait, judge, report) + real Mac driver.
- `scripts/call-real-device-observe.swift` — AX observer, compiled on first run to
  `~/.hermes/cache/scratch/call-real-device/bin/observe`. Reads state (`state`, and the read-only `watch-call <ms>
  <interval>` that samples only the Call's reply rows); acts only to fill/send the Call box, close one exact test window,
  press 「저장 안 함」/「취소」 in a test-owned TextEdit. Each window carries subrole and AXSize (`width`/`height`).
- `tests/fixtures/call-real-device.json` — 55 cases (31 typed, 19 STT-style, 5 English) over Calculator, TextEdit,
  Preview, Chess, Stickies, Font Book, Dictionary, System Settings (navigate only), Finder scratch folder, Activity
  Monitor. Verbs: open, switch, close window, quit / 「닫아」 (the owner's verb), minimize, bring one of two forward, read
  the screen, type into TextEdit, Calculator keys + result, Dictionary/Finder search, open a dummy file, which apps are
  open, what is in front.
- `tests/call-real-device.test.ts` — dry run with a fake Mac (no UI).

## Judging

From system state after the turn, never the AI's words: front app (`NSWorkspace.frontmostApplication`), running test
apps, window counts / minimized / titles, TextEdit `AXTextArea` text, Calculator display static texts,
Dictionary search field. Questions are judged by whether the reply names what the runner set up, and that nothing
was opened or closed. Then the reply: a done step that says it failed is `untruthful-reply`; the same sentence as AI
line and status line (or twice) is `duplicated-narration`.

Counted windows (`countedWindow`): an open window counts when its subrole is `AXStandardWindow` and its size is
nonzero (or not reported); Chess lists an extra empty-titled helper window that comes and goes and is not counted. A
minimized window counts unless it is a dialog/floating helper: macOS does not report a minimized window as
`AXStandardWindow`, which is why the first live run read 「minimized 0→0」 for Calculator and Chess although both were
minimized. The observed snapshot in results now keeps each window's subrole, size and whether it was counted.

Expected refusal: System Settings is protected from Hands in the product (`src/handsAgent.ts`, 「이 앱은 보호되어 핸즈로
조작하지 않습니다.」). `settings-displays` therefore expects `protected-refusal`: pass only when System Settings and the
front app are unchanged and the reply says it is protected; changing it is `acted-on-protected`, a reply that does not
say so is `untruthful-reply`. `open-settings-ko` (opening it) is unchanged. No other judgment was loosened.

Failure categories: `name-not-understood`, `wrong-app`, `refused`, `no-action`, `wrong-text`,
`duplicated-narration`, `untruthful-reply`, `timeout`, `acted-on-protected`. Flags: `duplicated`,
`claims-success-without-state`, `claims-failure-but-done`, `no-reply`, `state-changed-on-a-question`,
`protected-app-changed`.

Reply capture: between two 500 ms polls the observer samples the dock's reply rows (25 ms apart plus a 50–75 ms AX read,
about 10 samples a second, measured on the idle dock on this Mac) and returns each distinct frame; the runner adds every row that appears, with `atMs`
after the send, and records `capture: {samples, frames}` per case. A row that only flickers away and back is kept
once; two identical rows at once stay two (doubled narration). The dock cannot be read further back: the folded dock
has no input box at all (so a run is never folded; the runner stops if it is), the unfolded dock renders only the last
two caption rows, and the full caption list exists only in the full-screen view, which the runner does not open. In
standby (call not started) a Hands reply is a single 「hands-notice」 row that each reply replaces.

A turn ends when a new reply/status row has appeared, 「핸즈 실행 중」 is gone and nothing changed for 5 s; hard cap 45 s
(+20 s on the first line, which also starts the text call).

## Safety

- Stops (exit 2, partial report kept) when: HID idle < 2 s before setup / before send / after the turn; the pointer moves
  during a turn while Hands is not shown running; the call shows person control (「직접 하기 중」「직접 조작 중」
  `person-has-control`); provider credential/consent panel; the call is in voice mode or full-screen captions; the
  Call box holds a draft.
- An app already running at the start is the person's: every case touching it is skipped (reported), it is never quit.
  After each case and at the end, the runner quits only test apps that were not running at the start (TextEdit with
  `quit saving no` — all its docs were test-created) and closes only Finder windows that appeared during the run with a
  scratch title. Owner apps (Paseo, Obsidian, Chrome, Slack, KakaoTalk, Terminal, Hermes, Codex, Claude, AgentsToZ) are
  never named or touched; the catalog check rejects them and any send/delete/toggle wording.
- The text call stays started at the end (the person can end it from the dock).
- A stop is never skipped or retried. It records the case in progress as `blocked`, lists the cases not run
  (`resume.remaining` in results.json, results.md) and prints the command that runs exactly them, e.g.
  `bun scripts/call-real-device.ts --run --skip 49` (keeps `--match`, shrinks `--limit`, repeats `--turn-timeout-s` /
  `--keyboard-fallback`). The pointer check counts Hands as running if any sample since the last poll showed
  「핸즈 실행 중」; person-control text in any sample also stops the run.
- Before the run it names the test apps already running and how many cases each skips (`quitForCoverage`,
  `summary.skippedByApp`); quitting them is the person's choice. `--dry-run` prints the same from the read-only
  process list.

## How to run

Prerequisites: the installed app with the fix; the 「아젠투지 호출」 window open in 텍스트로만 mode, box empty, not
full-screen; Accessibility allowed for the terminal; quit TextEdit, Dictionary and System Settings first if you want
their cases (they are skipped while running; `--dry-run` lists which are running now and how many cases each would
skip). Then hands off the Mac:

    bun scripts/call-real-device.ts --dry-run                      # check + plan, touches nothing
    bun scripts/call-real-device.ts --run --match close-preview    # one case first
    bun scripts/call-real-device.ts --run                          # all 55
    bun scripts/call-real-device.ts --run --skip 49                # after a stop: the command the run printed

Results: `~/.hermes/cache/scratch/call-real-device/runs/<time>/results.{json,md,jsonl}` (`--out dir` to change).
Duration: ~12–25 s per case (setup 2–4 s, turn 6–20 s, cleanup 1–3 s) → about 15–25 min for 55; worst case ≈ 50 min if
every turn hits the 45 s cap.

## Known from the first live run (2026-12-21, full-0946 + single-0945)

- AXValue entry works: `sendMethod: ax-value` succeeded in all 37 sent cases (36 in the full run + 1 single); WebKit
  takes the value, send turns enabled, AXPress sends. `--keyboard-fallback` was not needed.
- The full run stopped at `finder-search` (pointer moved while 「핸즈 실행 중」 was not seen in a 500 ms poll) after 49 of 55
  cases (24 pass, 12 fail, 13 skipped because TextEdit was already running); the 6 left resume with `--skip 49`. The minimize verdicts (0→0) and `settings-displays`
  (protected) were judge defects, fixed above. `close-chess-window-stt` was a real product result: Hands answered
  「열린 창이 여러 개입니다」 for Chess's game window plus its helper window.
- Calculator's display is read as one static text with bidi marks (「‎12‎+‎12」, 「‎7」); `calcValue` strips them.

## Not yet verified

- `watch-call` capture and the stop/resume path are covered by the fake-Mac tests and a read-only `watch-call` on the
  idle dock, not yet by a live turn.
- Whether macOS 26 reports a minimized window's subrole as `AXUnknown`, empty or something else is inferred (the
  standard-only filter dropped it); the next run's observed snapshots record it.
- Whether the `finder-search` stop was the person or a short Hands run between polls; the finer pending check should
  tell on the next run.
- Dictionary field AX shape on macOS 26 is read generically (all fields) and has not been checked on this Mac
  (`dictionary-lookup` timed out with no reply).
