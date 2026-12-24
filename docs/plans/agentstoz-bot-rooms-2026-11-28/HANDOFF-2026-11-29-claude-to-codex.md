# Handoff 2026-11-29 · Claude → Codex (merge, then rebuild)

Short. Everything below was verified in the Claude session that wrote this; anything marked "not done" was not.

## Already in main
- `f72ad8e7` (#166) — 2호 (Windows) room shows as on, with why it takes no work (fixes 「준비중」).
- `c657fabc` (#167) — phone 현황 tab (사용량 · 자동화 · 통계) + 아젠투지 대화 「방 목록」 (Orca mobile benchmark, PLAN §11 M1–M4).
  - New workspace actions, all unadvertised (extended feature list is full; an older Mac refuses → phone shows an update note):
    `usage.limits`, `automation.list`, `automation.pause` (pause only; resume stays on the Mac), `stats.week`.
  - Docs: `docs/claude/remote-control.md` (사용량 tab, 현황 → 자동화, 현황 → 통계), `docs/claude/community.md` (방 목록), PLAN §11.
- Both are ancestors of current `origin/main` (Codex's #159 merge `e239f2ad` came after). A rebuild from main includes them.

## Verified before merge (on `e3866ef8`, tree identical to `c657fabc`)
- `bun run typecheck` 0 errors; full `bun test` 13,048 pass — the 7 failures were workerd tests that need
  `cloud/screen-community/node_modules` (missing in a fresh worktree); 18/18 pass with it linked.
- `bun tests/remote-copy-states.e2e.mjs <portal build> chromium|webkit` → 23/23 on both engines.
- Tester check `community-threads` passed (`.agentstoz/maintainer.json` now lists `remote-usage-tab`, `automation-list`, `workroom-stats` tests).
- GitHub CI on the PRs did not run (Actions billing block: every job 0 steps, same as recent main runs).

## Released from `c657fabc` (v3173) — superseded by your rebuild
- Web: Vercel production serves buildNumber 3173.
- TestFlight: v3173 VALID, in group 「개인 테스트」 (IPA: aps-environment production, community profileId, source commit c657fabc).
- Mac (this Mac, 1호): notarized v3173 installed (`/api/install-app`), Gatekeeper OK. The install slot
  `~/cargo-targets/portmanager/release/bundle/macos/AgentsToZ_byCS.app` currently holds that notarized v3173;
  the previous ad-hoc v3191 is beside it as `AgentsToZ_byCS-before-v3173-*.app`.
- Build note: the installed form (`--embedded-browser --developer-id …`) makes a notarized .app only — no DMG
  (build-macos refuses `--embedded-browser` with `--dmg`).

## Not done — please pick up
1. **3호 install**: not installed. 3호 runs 5 workroom sessions (one > 2 days); `scripts/install-remote-mac.ts jumpremote`
   refuses without `--force`. The person chose "install with the release, after the sessions finish" — no `--force` without asking.
   The retry loop was stopped for this handoff. After installing your rebuild: ask 3호 in 전체방 which seat it holds (expect 「3호-회사」).
2. **Real iPhone check**: not done. 13 Pro Max is on iOS 27.2; WDA rebuilt (`WebDriverAgentRunner_iphoneos27.2-arm64.xctestrun`)
   but Appium/tunnel never reached `/status`. Check by hand: TestFlight update → 현황 shows 사용량/자동화/통계; 아젠투지 대화 has 「방 목록」.
   Don't press 「일시 중지」 on a real automation just to test.
3. **18:00 hall report** went out (`[HallReport] 20261129-18 정기 업무보고를 물었습니다`, this Mac is 선임 epoch 1).

## Housekeeping
- Removed the merged worktrees `~/product_2026/atz-mobile-power` and `~/product_2026/atz-rooms-presence`.
  Local + remote branches `mobile-power` and `rooms-windows-presence` remain (squash-merged; safe to delete).
- The main checkout is on the stale branch `agentstoz-bot-rooms` (29 squash-merged commits, 68 behind main) with only
  generated instruction files modified (`.agents/*`, `AGENTS.md`, `CLAUDE.md`, `.agentstoz/tester-agent.json`) — never commit those.
- Nothing of this session is still running (3호 retry, Appium, WDA all stopped).
