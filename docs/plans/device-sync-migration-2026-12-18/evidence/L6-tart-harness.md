# L6 — Tart macOS-VM harness for the three Data-Sync journeys (DESIGN ONLY — nothing was executed)

- Lane: L6-tart-harness · Snapshot: `origin/main @ b0158ceea759740b389b070f590560e33df921e6` (read-only export) · Written 2026-12-18 KST
- Agent/model: Hermes subagent (Claude Code persona), model `claude-opus-5-5` per runtime metadata; reasoning effort **unconfirmed**.
- Scope: design a Tart harness that verifies **J1 first desktop**, **J2 additional desktop**, **J3 migrate desktop A(old) → B(new)**
  on this host (Apple M4 Pro, 24 GiB, macOS 26.7, ~46 GiB free) with exact commands, budgets, automation approach,
  measurements and cleanup. No Tart install, no pull, no VM, no change to the host.
- Labels: **VERIFIED** = I read the line / ran a read-only command / read the official source today. **HYPOTHESIS** = inferred,
  third-party-only, or needs a probe (§3.10 lists the probes that settle each one).

### Method and deviations (honest disclosure)
- Read: the snapshot files named in the brief, plus the code paths the harness must drive or read (file:line below).
- Host facts re-read with read-only commands: `df -h` (Data volume 926 GiB, **46 GiB available, 95 %**), `diskutil list external physical`
  (**no external disk attached**), `~/.tart` (only empty `cache/`, `tmp/` dated Dec 8), `tart` not in PATH, Homebrew present,
  `sysctl` → 14 cores (10P+4E), 24 GiB RAM; `/System/Volumes/VM` holds 10 GiB (swap/sleep image — HYPOTHESIS which).
- Official docs: `web_extract` is unavailable in this runtime (search-only backend), so I used `web_search` snippets of tart.run,
  v2.tauri.app, supabase.com, support.apple.com, and **anonymous read-only `curl` of public files on raw.githubusercontent.com**
  (Tart `Run/Clone/Stop/IP/Set/List/Delete/Prune/Get/Exec.swift`; cirruslabs `templates/vanilla-tahoe.pkr.hcl`, `templates/base.pkr.hcl`,
  `scripts/update-tcc-database.sh`, `scripts/automationmodetool.expect`, `data/tart-guest-agent.plist`).
- **Deviation:** one command accidentally issued an anonymous GET to `api.github.com/repos/cirruslabs/macos-image-templates/contents/templates`
  (public listing, no credentials, output discarded). That breaks the letter of "no GitHub API calls"; nothing was written anywhere.
- Not done (lane rules): no AgentsToZ MCP profile reads, no `/api/project-tester/ensure`, nothing against 127.0.0.1:3001.

---

## 0. Executive summary

1. **Stock cirruslabs macOS images turn Gatekeeper OFF** (official template, VERIFIED). Any "clean Tart install" on a stock image
   never exercises notarization/quarantine. The harness's first golden must turn Gatekeeper back on and prove it with an
   ad-hoc canary that must be *rejected*. Nothing records how the 12-08 "notarized 4085 passed clean Tart install" was run (HYPOTHESIS: Gatekeeper was off then too).
2. **Only the public DMG variant may enter a VM.** The owner's installable build bakes the owner's community/relay settings.
   It may also bake `VITE_SUPABASE_*`, which wins over `portal.json`, so a VM run could write test data into production (VERIFIED build doc).
3. **Image: macOS 26 Tahoe *vanilla*** (realistic novice Mac: no Homebrew/git/node/gh). Prepare it once: Gatekeeper ON,
   rpc-only Tart Guest Agent, TCC grants for the *driver only*, Korean locale. Pin it by digest.
4. **Disk is the binding constraint.** The base image alone takes ~22–25 GiB (third-party measurements). Three goldens plus two run clones need ~30–37 GiB,
   on top of a 15 GiB host reserve. That does **not** fit in 46 GiB. Require ≥ 75 GiB free on the `TART_HOME` volume for J2/J3 (≥ 60 GiB for J1 alone),
   or put `TART_HOME` on an external APFS SSD. Set `TART_NO_AUTO_PRUNE` and guard free space yourself. Without it, Tart's post-clone auto-prune can evict the cached base image.
5. **Drive the UI with macOS Accessibility (by accessible name) and read state with HTTP/file oracles inside the guest.** Fall back to on-device OCR.
   tauri-driver does not support macOS (official). A browser/Playwright copy cannot reach the packaged-only routes (key backup, device backup).
6. **Touch ID does not exist in a VM.** The app's owner check uses `LAPolicyDeviceOwnerAuthentication`, so the VM shows a *password* sheet.
   That sheet is automatable with the VM's public throwaway password **only if the owner allows it** (Q1). Biometric-only flows are impossible in a VM.
7. **External accounts:** use a dedicated test Supabase account and org (its own 2-free-project quota). Use a scoped PAT for host-side
   create/reset/delete. For the transplant-gate measurement, use a disposable PRIVATE GitHub repo with a fine-grained single-repo PAT. Never use production data.
8. **Throughput (HYPOTHESIS until probe P8):** J1 6–11 min/run, J2 5–8.5, J3 8–12.5. That is about 9.5–16 h unattended for 30 runs of each journey,
   plus about 2.5–3.5 h of owner time for the 9 attended runs.
9. **Existing test tooling** has silent-pass skips (`tests/e2e/onboarding-1st.spec.ts:51-56`; Scenario C of the 2nd spec prints PASS).
   No Tart harness is in the repo, the earlier Tart evidence cannot be reproduced, and the desktop data-sync screens have no in-app perf marks.
   As a result the ≤2.5 s / p95 ≤200 ms bar cannot be graded today (`docs/quality-gate-90.md:26`).

---

## 1. Journey / coverage map (what the harness drives, where it can fail, what it reads)

Common prefix for every journey (**install like a real user**, §3.3):
1. DMG on disk with quarantine ON → **Gatekeeper assessment** → mount → copy to /Applications → first open →
   system sheet "downloaded from the Internet… 열기/Open" (1 decision, external to the app).
2. App opens in Korean regardless of the OS locale: `readAppLanguage()` defaults to `'ko'` (VERIFIED `src/i18n.ts:10-13`), so accessible names are stable.

Waits that can break "first valid screen":
- `/api/onboarding/status` awaits `readOnboardingSyncEvidence`, which reads `portmgr_devices` with a **2.5 s abort** on **every** call once the device has an ID
  and a service key. No cache (VERIFIED `api-server.ts:33092`, `:14653-14661`).
- The dashboard waits for that call **and** `/api/onboarding/tools`. That one is uncached on the first call after launch (TTL cache otherwise, `api-server.ts:7334-7355`;
  `src/onboardingDashboardClient.ts:25-36`).
- Arithmetic: a slow or **paused** free Supabase project (free projects pause after 7 idle days) ⇒ ≥ 2.5 s + render, which breaches the 2.5 s bar.
  Tart can measure this with a paused-project variant (HYPOTHESIS on user-visible impact).

### J1 — first desktop (VM-A from golden g0, i.e. app not installed)
| # | Screen (source) | Action (AX target) | External / jargon | Oracle |
|---|---|---|---|---|
| 1 | Gatekeeper sheet (CoreServicesUIAgent) | press 「열기」 | — | quarantine xattr present before; `spctl -a -t exec` = `source=Notarized Developer ID` |
| 2 | 「어떤 상황인가요」 choose (`tests/e2e/onboarding-1st.spec.ts:51`) | wait (first valid screen, cold) | — | `GET /api/onboarding/status` → `stage:'fresh'` (stages: `src/onboardingDashboardClient.ts:26`) |
| 2' | Alt entry: App Settings → 데이터 → 「앱 데이터 저장소·기기 동기화 설정」 (`src/OnboardingAppDataSection.tsx:8`) → `SetupWizard` infrastructure (「설치·연결 현황판」) | press | — | time click→stage resolved (≤2.5 s bar) |
| 3 | 「첫 기기 · 동기화 설정」 (`onboarding-1st.spec.ts:60,67`) → 「필요한 것은 Supabase 프로젝트 1개뿐입니다」 「1 / 3」 (`:68-69`) | press | — | — |
| 4 | Supabase Dashboard: create project, copy URL + anon/public key, SQL Editor → run SQL, allowed login email (`SetupWizard.tsx` FirstSetupWizard L942-1151: "Dashboard에서 무료 프로젝트를 먼저 만드세요", "SQL Editor → New query…", "anon/public key를 복사") | browser in guest | **Supabase sign-in (external)**; jargon: *anon key, SQL, RLS, Dashboard* | — |
| 5 | Connection check → device name → **local admin** ("이 PC의 Supabase CLI가 … service_role", same range) | press / paste | **Supabase CLI login (external OAuth)**; jargon: *CLI, service_role* | `stage:'registered'`, `supabaseReachable:true`, `lastSuccessfulPushAt≠null` (`api-server.ts:33093-33097`, `:14649`) |
| 6 | Host-side checks | — | — | exactly 1 new `portmgr_devices` row; anon SELECT → 401 (RLS intact, `docs/claude/supabase-sync.md:47-60`) |
Where it can fail:
- Gatekeeper/XProtect delay on a large CEF app.
- External sign-ins.
- The SQL step for a novice.
- CLI download or login.
- The 2.5 s status read.

The one-click Helpdesk path (`OnboardingCloudHost`) instead creates a **new Supabase project per run** through the Management API (`docs/claude/supabase-sync.md:76-81`). §3.6 handles both modes.

### J2 — additional desktop (VM-A from g2 = registered; VM-B from g1 = app installed, unconfigured)
| # | Device · screen | Action | External / jargon | Oracle |
|---|---|---|---|---|
| 1 | A · pair_device / invite wizard (`SetupWizard.tsx` L1438) | create invite; 「연결 정보 복사」 | invite v3 carries URL + anon key (`onboarding-2nd-handoff.spec.ts:58-64`) | A clipboard non-empty (never logged) |
| 2 | host | messenger analogue: `tart exec A pbpaste \| tart exec -i B pbcopy` | — | — |
| 3 | B · 「추가 기기 연결」 → 「다음」 → 「클립보드에서 붙여넣기」 (`…handoff.spec.ts:70-72`) | press | **WKWebView paste permission** (`navigator.clipboard.readText()` at `SetupWizard.tsx:1191`) — may show a system 「붙여넣기」 callout or reject (HYPOTHESIS, probe P6) | URL field filled |
| 4 | B · 「URL/Key와 RLS 보호까지 정상입니다」 → 「다음」 → 「새 기기 ID를 자동 생성합니다」 (`:83-85`) | press | jargon: *URL/Key, RLS, ID* | — |
| 5 | B · name + local admin | press | **Supabase CLI login on B (external)** ("각 기기에서 CLI 로그인을 별도로 진행하세요", L1152-1437) | B `stage:'registered'` |
| 6 | host | — | — | 2 distinct device IDs; A's rows unchanged; **same-hostname variant**: names equal, IDs distinct (default name = `hostname()`, `api-server.ts:10631`) |
Where it can fail:
- Clipboard permission.
- B's CLI login.
- A wrongly-merged identity (MUST: name ≠ identity, `src/deviceNameKey.ts`).

### J3 — migrate A(old) → B(new) (VM-A from g2 + fixtures; VM-B from g1, every 5th run from g0)
| # | Device · screen | Action | External / owner | Oracle |
|---|---|---|---|---|
| 1 | A · 도구 및 설정 → 데이터 → 「기기 백업·이식」 → tab 「반납 점검」 (tab order `src/DeviceBackupPanel.tsx:114`) | wait verdict; tick `decide` / 「커뮤니티 밖」 rows (`docs/claude/project-lifecycle.md:360-370`) | — | `<appData>/device-backup/return-check.json` (`:362`) |
| 2 | A · 「인증키 파일」 → passphrase → 「Touch ID로 확인하고 파일 만들기」 (`src/DeviceKeyBackupSection.tsx:211`) | press | **owner sheet** (VM: password, §3.5) | save panel → handoff share |
| 3 | A · 「저장했음 — 반납 점검에 반영」 (`:212`) | press | — | `lastExport` recorded |
| 4 | A · 「백업」 → run | press | GitHub remotes skipped while the gate is closed (`src/deviceBackupGate.ts:10,17`; `project-lifecycle.md:187-197`) | manifest `<appData>/device-backup/manifests/<id>.json` (`:204`) |
| 5 | A · 「이식」 tab | assert **disabled** + one sentence (gate) | — | — |
| 6 | host | `tart stop A` before B restores (design says both devices need not be on, `docs/handoffs/2026-12-12-device-migration.md:15`) | — | — |
| 7 | B · J2 registration, then 「새 기기 복원」 → 「파일 고르기」 → passphrase → 「파일 열어 보기」 → 「Touch ID로 확인하고 가져오기」 (`DeviceKeyBackupSection.tsx:224-247`) | press / type | **owner sheet** | keys exist by name: `security find-generic-password -s <svc>`, attributes only, exit 44 = absent (`project-lifecycle.md:310-313`); dummy-value digests match |
| 8 | B · unknown result → 「결과 다시 읽기」 only (`:248`), never a new request | — | — | import record by the original requestId (`project-lifecycle.md:294-296`) |
Where it can fail:
- Return check can never reach ✅ (folder-less / no-remote projects, `project-lifecycle.md:385-387`).
- Owner sheet.
- File panels.
- Projects are **not** restored while the transplant gate is closed (expected; measured as `projectsRestored=0`).
- **Mac → Windows is out of Tart's reach**: key import is Mac-only (`project-lifecycle.md:298`), yet the owner's next machine is Windows (Q14).

---

## 2. Findings ordered by user impact

**F1 · P0 · Stock Tart images disable Gatekeeper, so "clean install" passes are not real-user evidence.**
- Where: cirruslabs `templates/vanilla-tahoe.pkr.hcl` — boot_command `"sudo spctl --global-disable"` plus Privacy & Security → "Anywhere"; provisioner asserts `"spctl --status | grep -q 'assessments disabled'"`. Base and xcode images build on vanilla (`base.pkr.hcl` adds tools, no re-enable). Snapshot side: `.agent-memory/notes/39-2026-12.md:41` "Notarized 4085 passed clean Tart install". No Tart script exists anywhere in the snapshot (grep `tart` → only docs).
- Impact: a notarization/quarantine/first-open defect (the exact thing a novice hits first) can ship while Tart says "pass".
- Change: golden g0 runs `sudo spctl --global-enable`, asserts `assessments enabled`, and proves enforcement: an ad-hoc canary app must be **rejected** (`spctl -a -t exec`). Every run asserts quarantine is present on the installed app before first launch, else the run is `blocked: not-a-real-user-install`.
- Metric: `install.gatekeeperGuest == "assessments enabled"`, `install.quarantineOnApp == true`, `canaryRejected == true` in 30/30 receipts.
- Effort: S. Status: VERIFIED (template); HYPOTHESIS that the 12-08 run used a stock image.

**F2 · P0 · The owner's installable DMG may reach production from inside a VM.**
- Where: `docs/claude/build-release.md:181-199` (installable owner build seals `AgentsToZCommunityConfigurationV1` + screen-push URL); `:212-221`: "`src/App.tsx`(와 `PortalManager.tsx`)는 빌드 때 구운 `VITE_SUPABASE_URL`·`VITE_SUPABASE_ANON_KEY`를 사용자의 `portal.json`보다 앞세운다" and the owner build "검사하지 않는다".
- Impact: J1 in the VM would talk to the owner's production project and community (MUST: never production data). It would also not test what a novice receives.
- Change: harness artifact gate. Accept only the public variant (`--developer-id --without-community --no-screen-push`, or `--runtime-community`; `:200-211`, `:227-238`). Refuse if Info.plist carries `AgentsToZCommunityConfigurationV1`. Add a runtime oracle: no TCP connection to `*.supabase.co` before the user configured a project (in-guest `lsof -nP -i` sampled during the first 60 s).
- Metric: `artifact.communityMode ∈ {none, runtime}`, `preConfigSupabaseConnections == 0`.
- Effort: S. Status: VERIFIED doc; HYPOTHESIS that the current owner DMG actually has baked values.

**F3 · P1 · No reproducible Tart harness; prior evidence is gone.**
- Where: grep of the snapshot finds no `tart` command; `docs/handoffs/2026-12-12-claude-night/unfinished/review.md:153` ("`~/.tart`가 지금 비어 있어 같은 VM으로 다시 볼 수 없다"), `:445` (VMs deleted, deleter unknown); `STATUS-AND-PLAN.md:279` still plans "one clean-surface run".
- Impact: the "first install works" claim for novices cannot be re-checked per build.
- Change: commit `scripts/tart/atz-tart.sh` + `scripts/tart/axdrive/` + journey step files. Receipts use the existing evidence contract (`scripts/emulator-e2e/evidence.ts:4-16`, pass/fail/blocked/skipped, exit 0/1/2/3/4).
- Metric: each build has 90 receipts + 9 attended receipts.
- Effort: M. Status: VERIFIED.

**F4 · P1 · Silent passes in the onboarding e2e specs.**
- Where: `tests/e2e/onboarding-1st.spec.ts:51-56`: `if (!wizardOpened) { console.log('⊝ … Test skip.'); await browser.close(); return; }` → exit 0. `tests/e2e/onboarding-2nd-handoff.spec.ts:115-118,127,134`: Scenario C returns early and `:161` prints `✅ … PASS`. Neither spec is referenced by any of the 96 checks in `.agentstoz/maintainer.json` (only `tests/windows-e2e-entrypoint.test.ts:5-6` reads their text). Both need the human's fixed dev server on 9000 (`:9`, `docs/onboarding-audit.md:28-29`).
- Impact: J1/J2 regressions can show as green.
- Change: skip ⇒ exit 4 "skipped (not pass)" per `scripts/emulator-e2e/evidence.ts:15-17`. Either wire them into a check with an owned fixture origin or retire them in favour of `platform-cli-onboarding-screen`, `first-project-app-screen` and Tart J1/J2.
- Metric: a run with the wizard hidden exits ≠ 0.
- Effort: S. Status: VERIFIED.

**F5 · P1 · Desktop data-sync screens have no in-app timing, so the perf bar cannot be graded.**
- Where: grep `performance.mark(` in `src/` → only `src/remoteColdStartMarks.ts` (phone). `docs/quality-gate-90.md:26`: "앱 내부 계측 또는 화면 기반 측정이 없으면 해당 성능 항목은 보류" and AX-snapshot time is a separate diagnostic.
- Impact: "first valid screen ≤2.5 s / p95 ≤200 ms" stays *withheld* for J1–J3.
- Change: add `atz:sync:<stage>` marks mirroring `remoteColdStartMarks.ts` (measurement only). In the VM, measure **screen-based** (ScreenCaptureKit frame diff at 60 fps after a CGEvent click, ±17 ms), labelled diagnostic. Take the official verdict on a real Mac (Q8).
- Metric: p50/p95/max over ≥20 samples per run.
- Effort: S (marks) / M (helper). Status: VERIFIED absence; HYPOTHESIS that ScreenCaptureKit runs at 60 fps in a guest (P9).

**F6 · P1 · The key-file flow says "Touch ID" on Macs that have none (and in every VM).**
- Where: `src/DeviceKeyBackupSection.tsx:211,247` (「Touch ID로 확인하고 파일 만들기」 / 「…가져오기」), while the policy is `LAPolicyDeviceOwnerAuthentication` (`src-tauri/native/owner-auth/OwnerAuthBridge.m:39-41`: Touch ID, Watch **or Mac password**). Same for seat writes (`src-tauri/src/community_seat_write.rs:2`). This also corrects the brief: "seat writes are Mac Touch ID only" really means Mac owner confirmation, and a password works.
- Impact: Mac mini/Studio users and anyone without Touch ID see a promise the sheet does not keep. A novice may stop.
- Change: label from `LAContext.biometryType`: 「Mac 암호 또는 Touch ID로 확인」.
- Metric: Tart J3 records the sheet type ("password") against the button label; mismatch count = 0.
- Effort: S. Status: VERIFIED code; HYPOTHESIS on user impact.

**F7 · P1 · The packaged-only routes rule out browser automation for J3.**
- Where: `src/deviceKeyBackupClient.ts:5-9` ("`tauri dev` and the browser use the same-origin proxy, where export and import are refused"); `src/deviceKeyBackupHost.ts:33` (app screen only, Touch-ID proof); `docs/claude/project-lifecycle.md:139-142` (device backup app-only); `docs/claude/supabase-sync.md:89` ("번들 사이드카는 여전히 loopback 웹을 전부 거절한다 — 풀지 말 것").
- Impact: a Playwright copy of the UI cannot cover migration. Only the installed app can.
- Change: AX driver (§3.4).
- Metric: J3 receipts show `driver: ax`.
- Effort: —. Status: VERIFIED.

**F8 · P1 · The repo's Supabase stand-in cannot carry these journeys; a hosted disposable project is required.**
- Where: `scripts/emulator-e2e/supabaseShim.ts:45` ("No … table (REST) routes"), while sync uses `.from('portmgr_*')` (172 matching lines in `src/` + `api-server.ts`). `src-tauri/tauri.conf.json:25` CSP `connect-src … https://*.supabase.co` means a local or self-hosted Supabase cannot be reached by the webview.
- Change: §3.6.
- Effort: M. Status: VERIFIED.

**F9 · P1 · WKWebView clipboard read in J2 is untested by current tests.**
- Where: `src/SetupWizard.tsx:1191` `await navigator.clipboard.readText()`. The Playwright spec grants Chromium `clipboard-read` (`onboarding-2nd-handoff.spec.ts:54`), which hides WebKit behaviour.
- Impact: in the real app a paste callout or NotAllowedError may add a click or fail.
- Metric: Tart J2 step J2-B3 records `systemPasteCallout: shown|absent`, `pasteResult: ok|denied`.
- Effort: S to measure. Status: HYPOTHESIS (P6).

**F10 · P2 · `install-remote-mac.ts` is not a real-user install.**
- Where: `scripts/install-remote-mac.ts:445-450` (`ditto -c -k` → `scp` → `ssh bash -s`): no quarantine, so no Gatekeeper. It is correct for the owner's devices.
- Change: keep it, but never cite it as first-install evidence. Reuse its readiness rule (two equal `/api/device-health` reads, `:17-21`) as a harness oracle.
- Effort: —. Status: VERIFIED.

**F11 · P2 · `verify-mac-fresh-profile.py` is explicitly not GUI evidence.**
- Where: `:9` "never a substitute for fresh macOS GUI installation testing"; `:33` `'freshOSUser':False,'guiTested':False`.
- Change: port its read-only oracles (`stage=='fresh'`, untrusted Origin → 403, `/api/ports` empty) to in-guest `curl` checks.
- Effort: S. Status: VERIFIED.

**F12 · P2 · Doc drift that would mislead a harness author.**
- Where: `docs/claude/build-release.md:92` says "Bundle identifier: `com.portmanager.portmanager`". The real ID is `com.intenet.agentstozbycs` (`src-tauri/tauri.conf.json:5`). The data dir stays `com.portmanager.portmanager` (`src-tauri/src/lib.rs:3520-3530`; sidecar log `…/logs/api-sidecar.log`, `lib.rs:2568-2570`).
- Change: fix the line. The harness uses `open -b com.intenet.agentstozbycs` and reads the data dir.
- Effort: S. Status: VERIFIED.

**F13 · P2 · Tart auto-prune can silently delete the cached base image on this disk.**
- Where: `openai/tart Sources/tart/Commands/Clone.swift` (fetched today): after a clone, `reclaimBytes = min(sizeBytes - allocatedSizeBytes, pruneLimit=100 GiB)` → `Prune.reclaimIfNeeded(...)`. FAQ: evicts least-recently-used OCI/IPSW cache entries when space is short; `TART_NO_AUTO_PRUNE` disables it.
- Impact: with ~20 GiB free after the pull, each clone's ~25 GB sparse remainder triggers reclaim. That forces a 20 GB re-download mid-campaign, or fails.
- Change: `export TART_NO_AUTO_PRUNE=` plus the harness's own free-space guard (§3.1).
- Effort: S. Status: VERIFIED code; HYPOTHESIS on exact trigger.

**F14 · P2 · Existing receipt contracts already fit; don't invent a third format.**
- Where: `scripts/emulator-e2e/evidence.ts:18-31` (`labels.real/standIn`, reasons required); `src/testerDesktopOperative.ts:4-9` (scope `mode:'isolated'`, application `infoSha256/cdHash`, actions with before/after/effect evidence); `docs/click-sweep-targets.md:92` (the `desktop/native/darwin` adapter is absent and `report` always exits 3).
- Change: Tart receipts embed both shapes. Optionally register a separate `tart-native` click-sweep surface (Q10) rather than reusing the CUA `native-app` surface.
- Effort: S. Status: VERIFIED.

---

## 3. Design deliverables

### 3.1 (a) Image choice, disk budget, minimum free space, TART_HOME

**Choice: `ghcr.io/cirruslabs/macos-tahoe-vanilla` pinned by digest + harness prep. Not `base`, and Sequoia only as an optional later pass.**

| Option | Download / on disk | Why / why not |
|---|---|---|
| **Tahoe vanilla** (chosen) | ~19.5–22 GB download / ~22–25 GiB on disk (HYPOTHESIS, third-party: Lume "19.5 GB compressed… du 24 GB"; Tart `tart list` SizeOnDisk 22 for 26.0) | Matches host 26.7 and new Macs a novice buys. No Homebrew/git/node/gh, so the app's own installers and the Xcode-CLT git stub path are real. Template: macOS **26.6.2 (25G83)**, 4 CPU, 8 GB, **50 GB disk**, Remote Login + Screen Sharing ON, passwordless sudo, auto-login, **Gatekeeper OFF** (VERIFIED template). |
| Tahoe base | 25 GB download (VERIFIED tart.run quick start) / ~30 GiB+ (HYPOTHESIS) | Has Guest Agent + TCC grants preinstalled (VERIFIED `base.pkr.hcl`, `update-tcc-database.sh`). But it adds Homebrew, git, gh, jq, node@24, awscli and Rosetta (VERIFIED), which masks the novice path ("partially prepared device"). Gatekeeper is still OFF. Use only for a "developer persona" variant. |
| Sequoia vanilla | similar (HYPOTHESIS) | Optional compatibility pass (J1 ×3) **after** the Tahoe campaign is deleted. Two OCI images do not fit at once. |
| macOS 27 "golden-gate" | 29.9 GB (third-party) | Newer than the host. Host ≥ guest is the safe assumption (HYPOTHESIS). Not needed. |

Host limits, VERIFIED:
- Apple allows **2 concurrent macOS VMs**. The error is "The number of VMs exceeds the system limit" (Apple SLA §2B(iii) as quoted by Tart users; Tart discussion #1054).
- `tart exec` needs host macOS ≥ 14 (`Exec.swift`).
- Nested virtualization is Linux-only (FAQ).
- VM sizing for this host: `--cpu 4 --memory 6144` each, so 12 GiB for two VMs out of 24 GiB, with ~10 GiB already on the VM volume. Gate each boot on `memory_pressure` free ≥ 25 %.
- Display `1470x956pt` (MacBook Air "looks like" size). The Tart default is 1024×768, which cannot fit the app's 1000×1050 window (`tauri.conf.json:16-21`).

**Disk budget** (TART_HOME on the internal Data volume, 46 GiB free today; all deltas HYPOTHESIS until P8):

| Item | Est. GiB | Free after (from 46) |
|---|---|---|
| OCI cache: Tahoe vanilla | 22–25 | 21–24 |
| g0 golden delta (agent, TCC, locale, canary) | 1–2 | 19–23 |
| g1 delta (app installed + first launch; CEF app) | 1–3 | 16–22 |
| g2 delta (J1 done + fixtures) | 0.5–2 | 14–21.5 |
| 2 run clones (J2/J3) | 2–8 | 6–19.5 |
| evidence (90 runs × 10–30 MB) | 1–3 | **3–18.5** |
| host reserve (swap, APFS snapshots, updates) | ≥15 | ✗ |

- **Minimum free before starting** (`TART_HOME` volume): **60 GiB** to pull and run J1 only; **75 GiB** for g0–g2 + 2 run clones + evidence.
  Keep **≥15 GiB** on the system volume at all times.
- **Hard stops:** < 25 GiB free before a single-VM clone, < 30 GiB before a two-VM run → `blocked` (exit 3). Never rely on Tart auto-prune.
- **Use `df`, not `du`:** `du` double-counts APFS clones (third-party note confirms `tart list` sizes don't add up).
- **External option (recommended now):** `export TART_HOME=/Volumes/<APFS-SSD>/tart` on ≥256 GB APFS (Thunderbolt/USB-C).
  The cache and VMs must share that one volume for copy-on-write clones (FAQ: storage under `TART_HOME`; `tart clone` = APFS CoW, `Clone.swift`).
  Receipts record `tartHome: external` because slower I/O taints perf numbers.

### 3.2 (b) Topology, goldens, runs per hour

```
OCI cache: macos-tahoe-vanilla@sha256:<pinned>
  └─ atz-g0-tahoe        fresh OS + Gatekeeper ON + rpc-only guest agent + driver TCC + ko_KR/Asia-Seoul + Spotlight/auto-update off
       ├─ atz-g1-<build>  + public notarized DMG installed like a user, opened once, quit (no Supabase config)
       │    └─ atz-g2-<build>  + J1 done on disposable project P1 (device A) + fixtures (project with file:// remote,
       │                        one no-remote project, uncommitted change, dummy keys entered through the UI) ; DB snapshot S2 on host
       └─ run clones (deleted after every run): atz-run-<runId>-A / -B
```

| Journey | VM-A | VM-B | Slots | DB start state |
|---|---|---|---|---|
| J1 | clone **g0** (install inside the run) | — | 1 (2 if two projects + disk) | empty project (provision: new project; reuse: reset) |
| J2 | clone **g2** | clone **g1** (`--random-mac`) | 2 | S2 |
| J3 | clone **g2** (+ rw `handoff`) | clone **g1**, every 5th run **g0** (full new-Mac path); `handoff` ro | 2, then 1 after `tart stop A` | S2 |

- **Identity rule:** g2 carries device A's `deviceId`. Never run two g2 clones at once. After each J2/J3 run, restore the DB to S2
  (delete rows whose `device_id ∉ S2`, re-upsert S2 rows). Do it host-side, DML only (MUST: DDL only from `src/schemaSql.ts`).
- **Names:** set `scutil --set ComputerName/LocalHostName/HostName atz-<run>-a|b`, except the **same-hostname variant** (every 3rd J2 run).
  That variant proves names never merge devices.
- **Golden invalidation:** g1/g2 are rebuilt for every new DMG (name binds the build number + DMG sha256). g0 is rebuilt for a new OCI digest.

**Time model** (HYPOTHESIS; P8 replaces it with measured phases):

| Phase | J1 | J2 | J3 |
|---|---|---|---|
| clone(s) | <5 s | <5 s | <5 s |
| boot → agent ready | 30–60 s | 30–60 s (parallel) | 30–60 s |
| install-like-user + cold launch | 1.5–3 min | — | (g0 variant +2–3 min) |
| journey steps | 2–5 min | 3–5 min | 5–8 min |
| perf sampling (3 warm launches, ≥20 interactions) | 1–1.5 min | 0.5–1 | 0.5–1 |
| oracles + evidence | 0.5–1 min | 0.5–1 | 1–1.5 |
| teardown + DB reset (+ project delete in provision mode: +1–2 min) | 0.5–1 min | 0.5 | 0.5 |
| **total / run** | **6–11 min** | **5–8.5 min** | **8–12.5 min** |
| runs per hour | 5–10 (one slot; up to ~2× with 2 slots, 2 projects, external disk) | 7–12 | 4–7 |

- 30 runs each ≈ J1 3–5.5 h (1.5–3 h with 2 slots), J2 2.5–4.3 h, J3 4–6.3 h, so **≈ 9.5–16 h unattended** (two nights).
- One-time setup ≈ 30–60 min after tart install: pull 4 min at 90 MB/s … 30 min at 100 Mbit/s; g0 ~10 min; g1 ~6–10 min; g2 ~10–12 min.

### 3.3 (c) Installing the notarized DMG like a real user; launching; reading guest state

**Host-side artifact gate** (before any VM sees the DMG):
- `<target>/release/developer-id/receipt.json` has `notarized:true` and a `dmgs[]` entry (`src/macOSDeveloperIdBuild.ts:423-431`).
- DMG path: `<target>/release/bundle/dmg/` (`:696`), target default `~/cargo-targets/portmanager-devid` (`:36`).
- `spctl -a -vvv -t open --context context:primary-signature <dmg>` → `source=Notarized Developer ID`; `xcrun stapler validate <dmg>`.
- Info.plist `CFBundleIdentifier == com.intenet.agentstozbycs`; no `AgentsToZCommunityConfigurationV1` (F2); record the sha256 of the DMG and app Info.plist plus the CDHash.

**In the guest** (via `tart exec`; DMG arrives through the read-only share `--dir=art:<host>:ro` → `/Volumes/My Shared Files/art`, VERIFIED quick start):
1. `ditto` the DMG to `~/Downloads` and verify sha256.
2. **Quarantine ON:** `xattr -w com.apple.quarantine "0083;<hex-epoch>;Safari;<uuid>"` (the same record shape a browser writes).
   Attended runs may instead download from the public guide page in Safari, which is the truest path.
3. `spctl` assess the DMG, then `hdiutil attach -nobrowse -noautoopen`.
4. Copy with **Finder** through AppleScript (`duplicate … to (path to applications folder)`), the drag equivalent, then `hdiutil detach`.
5. **Assert** `xattr -p com.apple.quarantine /Applications/AgentsToZ_byCS.app` exists, else the run is `blocked` (P5: propagation through a Finder copy is HYPOTHESIS).
   Then `spctl -a -t exec` → `Notarized Developer ID`.
6. Launch like the Dock: `env -i HOME=… PATH=/usr/bin:/bin:/usr/sbin:/sbin open -b com.intenet.agentstozbycs`.
   SSH/agent env otherwise leaks into the app (VERIFIED pitfall, `docs/claude/build-release.md:63-65`).
7. AX-press 「열기」/"Open" on the Gatekeeper sheet and time cold launch → 「어떤 상황인가요」.

**Reading state** (read-only, values redacted):
| Source | How | Notes |
|---|---|---|
| Sidecar | `tart exec A curl -fsS http://127.0.0.1:3001/api/health`, `/api/onboarding/status`, `/api/device-health`, `GET /api/ports` | curl with no Origin is accepted (`scripts/verify-mac-fresh-profile.py:111-113`); management routes need the app's capability and stay untouched |
| Files | `~/Library/Application Support/com.portmanager.portmanager/`: `portal.json` (deviceId → hashed; URL → compared to the allowlisted alias, never printed), `logs/api-sidecar.log` (count-only grep for `service_role`, `eyJ…\.`, `sbp_`), `device-backup/manifests/*.json`, `device-backup/return-check.json`, `device-transplant/…` | data dir `lib.rs:3520-3530` |
| Keychain | `security find-generic-password -s <service>` (no `-g`/`-w`): attributes only; dummy test values compared by in-guest sha256 | services list `docs/handoffs/2026-12-12-device-migration.md:61-69` |
| Host-side Supabase | row counts per `portmgr_*`; anon SELECT → 401 | keys from host Keychain, never echoed (§3.6) |
| Readiness | two equal `/api/device-health` reads 30 s apart | same rule as `install-remote-mac.ts:268-275` |

### 3.4 (d) Driving the UI — comparison and recommendation

| Approach | Covers J1/J2/J3 on the real notarized app? | Determinism / flakiness | Cost | Verdict |
|---|---|---|---|---|
| **(1) macOS Accessibility** via `tart exec` (or SSH): small Swift helper `atz-axdrive` (AXUIElement search by role + accessible name, AXPress, focus, paste via CGEvent ⌘V, system-dialog handling) | **Yes**: WKWebView exposes web content to AX (VoiceOver works in WKWebView). HYPOTHESIS for this app's tree (P2); WebKit may also expose `id` as `AXDOMIdentifier` (P2) | Moderate-low: wait on AX state, never sleep; lazy AX trees and off-screen elements need explicit waits | No AI calls; ~ms per query; doubles as an a11y check (unnamed controls fail, cf. 12-08 "two close buttons lacked names") | **PRIMARY**, combined with (3) |
| (2) Screenshot + vision over VNC | Yes | Non-deterministic; per-step model calls | Tokens; the runner must not call AI (`docs/claude/tester.md:117`, AI exploration is draft-only `:131-139`) | Rejected for verdicts; optional exploration lane only |
| **(3) App HTTP endpoints + files for state, UI only for clicks** | Yes (read side) | High: read-only GETs and files | Negligible | **PRIMARY oracle** (never used to *perform* journey writes) |
| (4) Same React UI in a guest browser with Playwright | **No for J3/J1**: packaged sidecar refuses loopback web origins (`supabase-sync.md:89`); key backup refuses outside Tauri (`deviceKeyBackupClient.ts:5-9`); not the installed app | High | Low | Rejected (keep Playwright for existing isolated checks on the host) |
| tauri-driver / WebDriver | **macOS unsupported**: "Driven directly, only Windows and Linux are supported on desktop, as macOS has no WKWebView driver tool available" (VERIFIED v2.tauri.app/develop/tests/webdriver). The WebdriverIO embedded provider needs `tauri-plugin-wdio-webdriver` compiled into the app. The release build has `tauri = { features = [] }` (no devtools, `src-tauri/Cargo.toml:45`) | — | Would ship an automation server in the release app | Rejected (security and feature minimization) |
| **Fallback: on-device OCR click** (Apple Vision in the same helper: screenshot → text box → CGEvent click) | Yes | Lower: Korean OCR accuracy, overlap, scrolling; ~0.2–0.5 s per lookup | No external AI | **FALLBACK**; each use is also recorded as an a11y defect ("no accessible name") |

Driver rules:
- Pure function of a committed step file (`journeys/j1.steps.json` …).
- Steps marked `"write": true` (submit, invite, export, import, backup run) are **never re-pressed**. If the expected effect is not seen within the timeout,
  the step is `unknown` and the run ends `fail: outcome-unknown`. Only read-only 「결과 다시 읽기」 may follow (MUST: no automatic resend).
- Infra failures (VM boot, agent) may be retried **once**, recorded.

**TCC grant inside the guest** (for the *driver*, never the app). Follow the official base-image method (VERIFIED `scripts/update-tcc-database.sh`):
- `sudo sqlite3` `INSERT OR REPLACE INTO access (service, client_type, client, auth_value, auth_reason, auth_version, indirect_object_identifier_type, indirect_object_identifier)`
  into **both** `/Library/Application Support/com.apple.TCC/TCC.db` and `~/Library/Application Support/com.apple.TCC/TCC.db`:
  - `kTCCServiceAccessibility`, `kTCCServicePostEvent`, `kTCCServiceScreenCapture` for `/usr/local/bin/tart-guest-agent` (commands via `tart exec` are attributed to it) and `/usr/libexec/sshd-keygen-wrapper` (SSH fallback);
  - `kTCCServiceAppleEvents` → `com.apple.finder` / `com.apple.systemevents` (Finder copy).
- Passwordless sudo already exists in vanilla (VERIFIED template). Verify with a functional probe (AX read of Finder's window list), not only the DB row.
- On macOS 27 the user DB moves (the official script handles this); irrelevant on 26.
- The app's own TCC prompts stay untouched, because they are part of the journey.

### 3.5 (e) Steps a VM cannot automate; owner-attended runs

| Step | In VM? | Automated runs | Attended runs |
|---|---|---|---|
| Owner check for key export/import and seat writes (`LAPolicyDeviceOwnerAuthentication`, `OwnerAuthBridge.m:39-41`; ops `device_key_backup.rs` `OWNER_OPERATIONS=["export","import"]`) | No Touch ID (HYPOTHESIS: no official statement; VZ exposes no biometric device). The sheet falls back to **account password** | If owner approves Q1: the helper verifies the sheet belongs to a system process and its reason text matches, then types the **VM's public default password** into the secure field. Never on the host, never logged. Labelled `standIn: vm-password-not-touch-id` | Owner types it |
| Biometric-only flows (`OwnerAuthBridge.m:46-50` → cross-device approver, Workroom scope widening) | **Impossible** (returns Unavailable) | out of scope for J1–J3 | real Mac only |
| Real Touch ID sheet | no | — | **1 run on real hardware** (3호 before return, or a scratch user on 1호) for key export + import |
| Supabase account sign-in (Dashboard, CLI OAuth) | yes but external | pre-provisioned or scoped PAT (§3.6), labelled `standIn` | real sign-in with the test account |
| GitHub sign-in (transplant, after the gate opens) | external | fine-grained single-repo PAT | real `gh auth login` once |
| Apple ID | possible on macOS 15+ host and guest (VERIFIED Apple support 120468) but **not needed; never sign in** | — | — |
| Email OTP | built-in mailer ~2/h and 429s (`supabase-sync.md:81-83`) | avoided | only if a journey needs it |
| Keychain ACL / TCC / Local Network prompts | automatable (AX) | counted as friction; **unexpected** ones fail the run with a screenshot | owner answers |

**3/3 owner-attended protocol** (per journey; ~15–25 min each; chain J1 → J2 → J3 in one sitting × 3 rounds ≈ 3 × 50–70 min):
- VMs run with a window (no `--no-graphics`), clipboard off.
- The harness shows one plain-Korean instruction per step in the host terminal and timestamps it. It captures before/after screenshots itself.
- The owner does the real external sign-ins, enters passphrases, moves the invite/key file like a user (messenger, USB), and answers system sheets.
- End-of-run: owner verdict (pass/fail) + three questions ("헷갈린 단어?", "도움이 필요했나?", "다시 하라면 할 수 있나?").
  Answers are stored locally; they are observations and never auto-merged into the pass rate.

### 3.6 (f) External accounts and isolation

**Supabase** (VERIFIED billing docs: free plan "two free projects … applies across all organizations where you are an Owner or Administrator"; paused projects don't count; free projects pause after a week of inactivity; a paid org gets $10 compute credits, additional projects ~$10/month billed hourly):

| Option | Cost | Risk | Recommendation |
|---|---|---|---|
| **A. Dedicated test Supabase account** (separate email) owning a new free org; owner's account **not** Owner/Admin there | $0 | its own 2-project quota; projects pause when idle (resume or recreate) | **Recommended** |
| B. Pause one of the owner's existing free projects | $0 | touching the owner's real projects | only if non-production |
| C. New project in the owner's paid org | ~$0.0137/h (~$10/mo) | production org | acceptable if A is refused |
| D. Branching | paid | complex | no |

- **Two modes for J1:**
  - `provision`: the app's one-click path creates a **new project per run**, and the host deletes it after the run. A pool sometimes returns a project that is already `ACTIVE_HEALTHY` (`supabase-sync.md:76-81`).
  - `reuse`: a pre-provisioned project per slot is reset host-side between runs.
  - The free quota of 2 means ≤2 parallel J1 slots.
- **Credentials:**
  - The test account's **scoped** PAT (org- or project-scoped, VERIFIED token scoping in Supabase docs) and the disposable project's service/anon keys live in the **host** Keychain, never in files or evidence.
  - The guest gets only what a user would type. If automated CLI login is approved, a 0600 token file arrives on a one-run ro share and is removed at teardown.
  - The app reads `SUPABASE_ACCESS_TOKEN` and `~/.supabase/access-token` (`src/platformCliHost.ts:166-169`, `src/platformCliLogin.ts:170`); whether a pre-login appears as "이 Mac 로그인" is probe P3.
- **Reset:** DML via Management API `POST /v1/projects/{ref}/database/query` (the app itself uses it, `supabase-sync.md:81`):
  - J1 reuse → `truncate` of `portmgr_*` (or delete and recreate the project);
  - J2/J3 → restore S2.
  - Never DDL by hand; schema comes only from the app or the `src/schemaSql.ts` export.
- **GitHub (transplant-gate measurement):**
  - Disposable **PRIVATE** repo (e.g. `atz-transplant-probe-2026-12`) plus a fine-grained PAT (Contents: read/write on that repo only).
  - The repo carries a probe workflow `on: [push, create]`.
  - Push exactly the app's argv (`push --porcelain --no-verify <url> <sha>:refs/agentstoz/backup/…`, `project-lifecycle.md:161`) from a VM.
  - Observe: `ls-remote` shows the ref; the ref is hidden from the branch list; **0 Actions runs**; no deploy. Then delete the ref and revoke the PAT.
  - Record date, repo, ruleset and results in the commit that flips `DEVICE_BACKUP_GITHUB_REFS_MEASURED` (`project-lifecycle.md:191-192`). Owner approval first.
- **Network:**
  - `tart run --net-softnet` blocks private ranges, so the app cannot reach the owner's LAN or tailnet.
  - Softnet needs a one-time host sudo (third-party), so the owner decides (Q6).
  - Use NAT only for the g0 SSH bootstrap.
  - Clipboard sharing is off (`--no-clipboard`, VERIFIED flag; and the agent runs rpc-only).
- **Isolation invariants per run:**
  - guest `portal.json` host ∈ allowlist;
  - no `*.supabase.co` connection before configuration (F2);
  - no secret patterns in logs (count-only);
  - screenshots mask `AXSecureTextField` and fields labelled URL/Key; AX dumps keep only the length of `AXValue`;
  - evidence stays local (0700/0600), never uploaded.

### 3.7 (g) Measurements, receipt, pass/fail

Per run, one `receipt.json` (`atz-tart-run/v1`) plus evidence files (step PNGs, masked AX dumps, oracle JSON, `harness.log`):

```json
{"schema":"atz-tart-run/v1","runId":"20261218-031500-a1b2c3","journey":"J2","mode":"automated",
 "variant":{"sameHostname":false,"supabaseMode":"reuse","bFrom":"g1"},
 "harness":{"commit":"<40hex>","axdriveSha256":"…","stepsSha256":"…"},
 "artifact":{"build":"4610","dmgSha256":"…","appInfoSha256":"…","cdHash":"…","notaryAppSubmissionId":"…",
   "communityMode":"none","preConfigSupabaseConnections":0},
 "vm":{"image":"ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:…","guestOS":"26.6.2 (25G83)","cpu":4,"memoryMB":6144,
   "display":"1470x956pt","net":"softnet","tartVersion":"…","tartHome":"external","goldens":["atz-g2-4610","atz-g1-4610"]},
 "host":{"ramGiB":24,"macOS":"26.7","freeGiBBefore":0,"freeGiBAfter":0,"vmsRunning":2},
 "install":{"gatekeeperGuest":"assessments enabled","canaryRejected":true,"quarantineOnApp":true,
   "spctlApp":"accepted source=Notarized Developer ID","gatekeeperSheet":"shown","coldLaunchMs":0},
 "steps":[{"id":"J2-B3","device":"B","screen":"SetupWizard:additional","action":"press",
   "target":{"role":"AXButton","name":"클립보드에서 붙여넣기"},"write":false,"tStartMs":0,"tEndMs":0,
   "outcome":"pass","effect":"ui-change","systemPasteCallout":"absent",
   "evidence":[{"path":"J2-B3.before.png","sha256":"…"},{"path":"J2-B3.after.png","sha256":"…"},{"path":"J2-B3.ax.json","sha256":"…"}]}],
 "oracles":{"stageA":"registered","stageB":"registered","supabaseReachable":true,"deviceRows":{"before":1,"after":2},
   "distinctDeviceIds":true,"anonSelect401":true,"secretPatternHits":0,"sidecarErrorLines":0,"unexpectedDialogs":[]},
 "metrics":{"clicks":0,"textEntries":0,"decisions":0,"externalSignIns":0,"durationMs":0,
   "jargonVisible":{"anon key":0,"service_role":0,"CLI":0,"SQL":0,"UUID":0,"ref":0,"RLS":0},
   "firstValidScreenMs":{"cold":0,"warm":[0,0,0],"dataTabToStageResolved":0},
   "interaction":{"samples":20,"p50":0,"p95":0,"max":0,"method":"screen-diff 60fps in VM (diagnostic)"}},
 "verdict":{"status":"pass","reason":null,
   "labels":{"real":["installed public notarized app","Gatekeeper+quarantine","hosted Supabase"],
             "standIn":["VM password instead of Touch ID","pre-provisioned project","host-mediated clipboard"]}}}
```

**Run PASS** only if all of these hold:
1. artifact gate;
2. install gate (Gatekeeper on, canary rejected, quarantine present, `Notarized Developer ID`);
3. every step `pass` with its expected effect;
4. journey oracles: J1 `registered` + 1 row + anon 401; J2 two distinct IDs + A unchanged; J3 return-check state + key names present on B + dummy digests equal + Supabase rows unchanged by the key-file step + 「이식」 disabled while the gate is closed;
5. invariants: no secrets in logs, no unexpected dialogs, no app error screen, no unknown-outcome write;
6. clean teardown.

Any `blocked`/`skipped` is not a pass (`evidence.ts:4-16`).

**Journey verdict:**
- **≥29/30 automated PASS**: one product failure allowed, and it must be triaged. Infra retries count as recorded attempts.
- **3/3 attended PASS.**

**Perf:**
- First valid screen: warm launch → choose screen, and Data tab → stage resolved. **VM-proxy p95 ≤ 2.5 s over 30 runs**; cold launch reported separately.
- Repeated interaction: ≥20 samples per run (e.g. the five 「기기 백업·이식」 tabs ×4, wizard 다음/뒤로). **p95 ≤ 200 ms**, p50/p95/max reported, method labelled.
- Per `quality-gate-90.md:26` VM numbers are *diagnostic*. The official perf verdict needs the same measurement on a real Mac (Q8).
- Novice metrics (clicks, text entries, decisions, external sign-ins, visible jargon from an AX text scan) give the other lanes a per-build trend line.

### 3.8 (h) Cleanup policy (step-by-step, as the owner asked about the 174 GB)

1. **After every run (automatic):**
   - `tart stop --timeout 60` + `tart delete` for `atz-run-*` only. The prefix guard refuses anything else.
   - Delete the run's disposable Supabase rows or project (archive receipt → remote delete → local delete, same order as the MUST cleanup rule).
   - Print `df` free before and after, plus `tart list -q`.
2. **Keep** at most: 1 OCI image + g0 + g1/g2 of the **current** build. When a new build's g1/g2 are made, the previous build's g1/g2 are deleted, with a prompt.
3. **Never auto-delete:** goldens, the OCI cache, signed artifacts (DMG, receipts), evidence. Note 39 says "Preserve signed artifacts and evidence when cleaning rebuildable Tart files" (`.agent-memory/notes/39-2026-12.md:41`).
4. **Campaign end (`cleanup` subcommand):** one prompt per item (`[y/N]`), each followed by a disk print. Order: run clones → old-build goldens → current g2/g1 → g0 → OCI cache (`tart prune --entries caches --older-than 0`).
   Default answer keeps g0 only if the owner wants faster next builds (Q12).
5. **Free-space guard** (§3.1) runs before every pull, clone and boot. Below threshold it finishes the current step, stops new runs, and asks.

### 3.9 (i) Bash skeleton (design; not executed)

```bash
#!/usr/bin/env bash
# scripts/tart/atz-tart.sh — Tart harness for the AgentsToZ data-sync journeys (J1 first, J2 additional, J3 migrate).
# DESIGN SKELETON. Exit codes as scripts/emulator-e2e/evidence.ts: 0 pass · 1 fail · 2 usage · 3 blocked · 4 skipped.
set -euo pipefail; umask 077
usage(){ echo "usage: $0 pull | golden g0|g1|g2 | run j1|j2|j3 [--attended] [--same-hostname] | campaign j1|j2|j3 N | status | cleanup" >&2; exit 2; }

# ---------- configuration (no secrets here; keys live in the host Keychain) ----------
export TART_HOME="${TART_HOME:-$HOME/.tart}"     # recommended: /Volumes/<APFS SSD>/tart (cache and VMs on one APFS volume)
export TART_NO_AUTO_PRUNE=""                     # forbid silent cache eviction; this script guards space
IMAGE="${ATZ_IMAGE:-ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:PIN_ME}"
BUILD="${ATZ_BUILD:-}"; DMG="${ATZ_DMG:-}"       # PUBLIC notarized DMG (never the owner's sealed community build)
G0=atz-g0-tahoe; G1="atz-g1-$BUILD"; G2="atz-g2-$BUILD"
CPU=4; MEM=6144; DISP=1470x956pt; BUNDLE=com.intenet.agentstozbycs
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
EVID_ROOT="${ATZ_EVIDENCE:-$ROOT/.agentstoz/maintainer/tart-evidence}"; ART="$EVID_ROOT/_artifacts"   # gitignored
COMMON=(--no-graphics --no-clipboard --no-audio); NET=(--net-softnet)
MIN_PULL=60; MIN_GOLDEN=30; MIN_RUN1=25; MIN_RUN2=30          # GiB free on the TART_HOME volume
EVID="$EVID_ROOT"; mkdir -p "$ART"

log(){ printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$EVID/harness.log" >&2; }
free_gib(){ df -g "$TART_HOME" | awk 'NR==2{print $4}'; }
disk(){ log "[disk:$1] free=$(free_gib)GiB (df; du double-counts APFS clones)"; tart list --source local -q 2>/dev/null | sed 's/^/[disk]   /' >&2 || true; }
need(){ local f; f=$(free_gib); (( f >= $1 )) || { log "BLOCKED: ${f}GiB free < $1GiB"; exit 3; }; }
running(){ local n=0 vm; for vm in $(tart list --source local -q); do [[ -S "$TART_HOME/vms/$vm/control.sock" ]] && n=$((n+1)); done; echo "$n"; }  # socket name: probe P11
g(){ local vm=$1; shift; tart exec "$vm" "$@"; }
gi(){ local vm=$1; shift; tart exec -i "$vm" "$@"; }
boot(){ local vm=$1; shift
  (( $(running) < 2 )) || { log "BLOCKED: Apple allows 2 macOS VMs at once"; exit 3; }
  nohup tart run "$vm" "${COMMON[@]}" "${NET[@]}" "$@" >"$EVID/$vm.run.log" 2>&1 &
  wait_agent "$vm"; }
wait_agent(){ local vm=$1 t=$SECONDS
  until g "$vm" /usr/bin/true 2>/dev/null; do (( SECONDS-t < 180 )) || { log "BLOCKED: $vm agent"; exit 3; }; sleep 2; done
  log "[$vm] agent ready $((SECONDS-t))s"; }
halt(){ tart stop "$1" --timeout 60 >/dev/null 2>&1 || true; }
drop(){ [[ $1 == atz-run-* ]] || { log "refuse to delete $1"; return 2; }; halt "$1"; tart delete "$1"; }
run_id(){ echo "$(date -u +%Y%m%d-%H%M%S)-$(openssl rand -hex 3)"; }

cmd_pull(){ disk pre-pull; need $MIN_PULL; tart pull "$IMAGE"; disk post-pull; }        # ~19.5–22 GB, 4–30 min

cmd_g0(){ need $MIN_GOLDEN; EVID="$EVID_ROOT/golden-g0"; mkdir -p "$EVID"           # ~10 min
  tart clone "$IMAGE" "$G0"; tart set "$G0" --cpu $CPU --memory $MEM --display $DISP
  NET=(); nohup tart run "$G0" "${COMMON[@]}" --dir="art:$ART:ro" >"$EVID/g0.run.log" 2>&1 &   # NAT: SSH bootstrap
  local ip; ip=$(tart ip "$G0" --wait 120)
  # one-time SSH with the image's PUBLIC default login (vanilla enables Remote Login); expect(1), nothing logged
  "$ROOT/scripts/tart/ssh-once.exp" "$ip" '/bin/bash "/Volumes/My Shared Files/art/guest/bootstrap-g0.sh"'   # ends with a guest reboot
  wait_agent "$G0"                                                                 # rpc-only agent answers after the reboot
  g "$G0" /usr/sbin/spctl --status | grep -qx 'assessments enabled' || { log "FAIL: Gatekeeper off"; exit 1; }
  if g "$G0" /usr/sbin/spctl -a -t exec "/Volumes/My Shared Files/art/canary-adhoc.app" 2>/dev/null; then log "FAIL: canary accepted"; exit 1; fi
  halt "$G0"; disk post-g0; }

gate_artifact(){ # host, read-only
  local rc="$(dirname "$DMG")/../../developer-id/receipt.json"
  grep -q '"notarized": true' "$rc" || { log "FAIL: not notarized"; exit 1; }
  spctl -a -vvv -t open --context context:primary-signature "$DMG" 2>&1 | grep -q 'source=Notarized Developer ID'
  xcrun stapler validate "$DMG" >/dev/null
  local m; m=$(hdiutil attach -nobrowse -noautoopen -readonly "$DMG" | awk -F'\t' '/\/Volumes\//{print $NF; exit}')
  local p="$m/AgentsToZ_byCS.app/Contents/Info.plist"
  [[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$p") == "$BUNDLE" ]] || { hdiutil detach "$m" -quiet; exit 1; }
  if /usr/libexec/PlistBuddy -c 'Print :AgentsToZCommunityConfigurationV1' "$p" >/dev/null 2>&1; then
    hdiutil detach "$m" -quiet; log "FAIL: owner-sealed build must not enter a VM"; exit 1; fi
  hdiutil detach "$m" -quiet
  ditto "$DMG" "$ART/AgentsToZ.dmg"; (cd "$ART" && shasum -a 256 AgentsToZ.dmg > AgentsToZ.dmg.sha256); }

install_like_user(){ local vm=$1                                               # ~1.5–3 min incl. Gatekeeper scan
  g "$vm" /bin/bash "/Volumes/My Shared Files/art/guest/install-like-user.sh"   # quarantine ON → spctl → Finder copy → assert xattr
  local t0; t0=$(g "$vm" /usr/local/bin/atz-axdrive now-ms)
  g "$vm" /usr/bin/env -i HOME=/Users/admin USER=admin LOGNAME=admin TMPDIR=/tmp PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/open -b "$BUNDLE"
  g "$vm" /usr/local/bin/atz-axdrive system-dialog --process CoreServicesUIAgent --press '열기|Open' --timeout 120
  g "$vm" /usr/local/bin/atz-axdrive wait --bundle "$BUNDLE" --role AXHeading --name '어떤 상황인가요' --since-ms "$t0" --json >"$EVID/$vm.cold-launch.json"; }

cmd_g1(){ [[ -n $BUILD && -f $DMG ]] || usage; need $MIN_GOLDEN; EVID="$EVID_ROOT/golden-g1-$BUILD"; mkdir -p "$EVID"
  gate_artifact; tart clone "$G0" "$G1"; boot "$G1" --dir="art:$ART:ro"
  install_like_user "$G1"; g "$G1" /usr/bin/osascript -e "tell application id \"$BUNDLE\" to quit"; halt "$G1"; disk post-g1; }

cmd_g2(){ need $MIN_GOLDEN; EVID="$EVID_ROOT/golden-g2-$BUILD"; mkdir -p "$EVID"
  supabase_slot up g2                                  # host: project P1 ready (provision or reset); alias only in evidence
  tart clone "$G1" "$G2"; boot "$G2" --dir="art:$ART:ro"; g "$G2" sudo scutil --set ComputerName atz-g2-a
  drive "$G2" "$ART/journeys/j1.steps.json"; drive "$G2" "$ART/journeys/fixtures-a.steps.json"   # dummy keys via UI (owner sheet: Q1)
  g "$G2" /usr/bin/osascript -e "tell application id \"$BUNDLE\" to quit"; halt "$G2"
  db_snapshot S2; disk post-g2; }

drive(){ g "$1" /usr/local/bin/atz-axdrive run --steps "/Volumes/My Shared Files/art/journeys/$(basename "$2")" \
          --evidence /Users/admin/atz-evidence --mask-secure --no-repress-writes ${ATTENDED:+--attended}; }
oracle(){ local vm=$1
  g "$vm" /usr/bin/curl -fsS --max-time 5  http://127.0.0.1:3001/api/health           >"$EVID/$vm.health.json"
  g "$vm" /usr/bin/curl -fsS --max-time 12 http://127.0.0.1:3001/api/onboarding/status >"$EVID/$vm.status.json"
  g "$vm" /bin/bash -c 'grep -cE "service_role|eyJ[A-Za-z0-9_-]{10,}\.|sbp_[A-Za-z0-9]{20,}" "$HOME/Library/Application Support/com.portmanager.portmanager/logs/api-sidecar.log" || true' >"$EVID/$vm.secret-hits"
  host_rows >"$EVID/rows.json"; }                                                 # host: counts + anon 401, keys never printed
pull_evidence(){ g "$1" /usr/bin/tar -C /Users/admin/atz-evidence -cf - . >"$EVID/$1.evidence.tar"; }   # no rw share needed

cmd_run(){ local j=$1 run A B; run=$(run_id); EVID="$EVID_ROOT/$run"; mkdir -p "$EVID"; A="atz-run-$run-A"; B="atz-run-$run-B"
  case $j in
  j1) need $MIN_RUN1; disk start; supabase_slot up "$run"
      tart clone "$G0" "$A"; tart set "$A" --random-mac --random-serial; boot "$A" --dir="art:$ART:ro"
      g "$A" sudo scutil --set ComputerName "atz-$run-a"
      install_like_user "$A"; drive "$A" "$ART/journeys/j1.steps.json"; oracle "$A"
      g "$A" /usr/local/bin/atz-axdrive perf --bundle "$BUNDLE" --warm-launches 3 --interactions 20 --json >"$EVID/perf.json"
      pull_evidence "$A"; drop "$A"; supabase_slot down "$run" ;;
  j2) need $MIN_RUN2; disk start
      tart clone "$G2" "$A"; tart clone "$G1" "$B"; tart set "$B" --random-mac --random-serial
      boot "$A" --dir="art:$ART:ro"; boot "$B" --dir="art:$ART:ro"
      [[ ${SAME_HOSTNAME:-0} == 1 ]] || g "$B" sudo scutil --set ComputerName "atz-$run-b"
      drive "$A" "$ART/journeys/j2-a-invite.steps.json"
      g "$A" /usr/bin/pbpaste | gi "$B" /usr/bin/pbcopy                            # messenger analogue; never touches disk/logs
      drive "$B" "$ART/journeys/j2-b-join.steps.json"; oracle "$A"; oracle "$B"
      pull_evidence "$A"; pull_evidence "$B"; drop "$A"; drop "$B"; db_restore S2 ;;
  j3) need $MIN_RUN2; disk start; local H="$EVID/handoff"; mkdir -m 700 "$H"
      tart clone "$G2" "$A"; tart clone "$G1" "$B"; tart set "$B" --random-mac --random-serial
      boot "$A" --dir="art:$ART:ro" --dir="handoff:$H"                              # old Mac writes the "USB stick"
      drive "$A" "$ART/journeys/j3-a-return-keys-backup.steps.json"; oracle "$A"; pull_evidence "$A"; halt "$A"   # A need not stay on
      boot "$B" --dir="art:$ART:ro" --dir="handoff:$H:ro"
      drive "$B" "$ART/journeys/j2-b-join.steps.json"; drive "$B" "$ART/journeys/j3-b-restore.steps.json"; oracle "$B"
      pull_evidence "$B"; drop "$A"; drop "$B"; rm -P "$H"/* 2>/dev/null || true; rmdir "$H"; db_restore S2 ;;
  *) usage ;; esac
  disk end; write_receipt "$run" "$j"; }                                          # python3 on host assembles receipt.json

cmd_campaign(){ local j=$1 n=$2 i pass=0 fail=0 blk=0 rc
  for ((i=1;i<=n;i++)); do
    if [[ $j == j2 ]] && (( i % 3 == 0 )); then export SAME_HOSTNAME=1; else export SAME_HOSTNAME=0; fi   # name-collision variant
    set +e; ( cmd_run "$j" ); rc=$?; set -e
    case $rc in 0) pass=$((pass+1));; 3) blk=$((blk+1)); log "blocked — stopping campaign"; break;; *) fail=$((fail+1));; esac
  done
  log "[$j] pass=$pass fail=$fail blocked=$blk of $n (bar: ≥29/30)"; (( pass >= n-1 && blk == 0 )); }

cmd_cleanup(){ disk pre-cleanup; local vm a
  for vm in $(tart list --source local -q); do [[ $vm == atz-run-* ]] && drop "$vm"; done
  for vm in $(tart list --source local -q); do [[ $vm == atz-g[0-2]-* ]] || continue
    read -r -p "delete golden $vm? [y/N] " a; [[ $a == y ]] && { tart delete "$vm"; disk "after-$vm"; }; done
  read -r -p "prune the Tart OCI cache (base image; ~20 GB re-download later)? [y/N] " a
  [[ $a == y ]] && tart prune --entries caches --older-than 0; disk post-cleanup; }

case "${1:-}" in pull) cmd_pull;; golden) case "${2:-}" in g0) cmd_g0;; g1) cmd_g1;; g2) cmd_g2;; *) usage;; esac;;
  run) [[ " $* " == *" --attended "* ]] && { ATTENDED=1; COMMON=(--no-clipboard --no-audio); }
       [[ " $* " == *" --same-hostname "* ]] && export SAME_HOSTNAME=1; cmd_run "${2:-}";;
  campaign) cmd_campaign "${2:-}" "${3:-30}";; status) disk status;; cleanup) cmd_cleanup;; *) usage;; esac
```

Companion pieces (all in-repo, small):
- `guest/bootstrap-g0.sh`:
  - install `tart-guest-agent` (darwin-arm64 binary from the official release, copied via the ro share) with a LaunchAgent running **`--run-rpc` only** (no vdagent, so no clipboard);
  - TCC rows per §3.4; `sudo spctl --global-enable`; `defaults write -g AppleLanguages -array ko-KR en-US`, `AppleLocale ko_KR`; `systemsetup -settimezone Asia/Seoul`;
  - `mdutil -a -i off`, `softwareupdate --schedule off`; reboot.
- `guest/install-like-user.sh`: the steps in §3.3.
- `axdrive/` (Swift, built on the host with `xcrun swiftc`, ad-hoc signed): `now-ms`, `wait`, `press`, `paste-text`, `system-dialog`, `owner-sheet` (Q1-gated), `screenshot --mask-secure`, `ax-dump --mask-values`, `perf`, `jargon-scan`, `run --steps`.
- `journeys/*.steps.json`: target role/name, expected effect, and a `write` flag per step.
- Host helpers `supabase_slot`, `db_snapshot`, `db_restore`, `host_rows`: Management API with Keychain-held keys, owner-approved.

**Time per invocation** (HYPOTHESIS → P8):

| Command | Time |
|---|---|
| `pull` | 4–30 min |
| `golden g0` | ~10 min |
| `golden g1` | 6–10 min |
| `golden g2` | 10–12 min |
| `run j1` | 6–11 min |
| `run j2` | 5–8.5 min |
| `run j3` | 8–12.5 min |
| `campaign j1 30` / `j2 30` / `j3 30` | 3–5.5 h / 2.5–4.3 h / 4–6.3 h |
| `cleanup` | <1 min + prompts |

### 3.10 Probes for the first (calibration) session — each settles a HYPOTHESIS above
| ID | Question | Pass condition |
|---|---|---|
| P1 | `--no-graphics` keeps a guest display (screencapture and AX see the app window) | PNG non-black; AX window frame on-screen |
| P2 | WKWebView AX exposes the app's buttons by accessible name; is `AXDOMIdentifier` present? | `axdrive ax-dump` lists 「첫 기기 · 동기화 설정」 |
| P3 | A pre-logged Supabase CLI (token) shows as "이 Mac 로그인" in the app | app selects it without browser OAuth |
| P4 | Owner sheet in VM = password field; owning process; typing the VM password returns OK to export/import | `export` answers a file + `exportId` |
| P5 | Quarantine survives DMG mount → Finder copy | `xattr -p com.apple.quarantine` on the app |
| P6 | `navigator.clipboard.readText()` in the app's WKWebView: callout or denial? | record behaviour; J2 step adapts |
| P7 | Softnet blocks LAN/tailnet, allows `*.supabase.co`; `tart exec` works under softnet | negative + positive probes |
| P8 | Real phase timings and disk deltas (pull, each golden, each run) | replaces §3.1/§3.2 estimates |
| P9 | ScreenCaptureKit ≥ 60 fps in guest; AX query overhead | sampling error ≤ 17 ms |
| P10 | `spctl --global-enable` enforces (ad-hoc canary rejected) without reboot or UI | `spctl -a` rejects canary |
| P11 | Agent `--run-rpc` alone works; `tart exec -i` pipes clipboard; control-socket name for `running()` | J2 transfer works |
| P12 | Korean system dialogs' button names (「열기」, LA sheet) | selector table filled |

---

## 4. Remove / merge / hide candidates (test-tooling minimization)

- **Do not build:**
  - a Playwright-in-guest lane (F7);
  - a WebDriver plugin in release builds (security; tauri-driver has no macOS support);
  - an AI-vision driver for verdicts (`tester.md:131-139`);
  - per-journey Tart scripts. One script with subcommands is enough.
- **Fix or retire** `tests/e2e/onboarding-1st.spec.ts` and `onboarding-2nd-handoff.spec.ts` (F4). They duplicate assertions already in `platform-cli-onboarding-screen` / `first-project-app-screen`, run against mocked status, need the human's port 9000, and pass when skipped.
- **Merge into the harness instead of duplicating:**
  - `verify-mac-fresh-profile.py` oracles (F11);
  - `install-remote-mac.ts` readiness rule (F10);
  - emulator `evidence.ts` statuses;
  - `testerDesktopOperative.ts` receipt shape (F14).
- **Hide nothing in the product for testing.** The only product additions proposed are `atz:sync:*` perf marks (measurement only, F5) and optional stable `id`s on journey controls if P2 finds `AXDOMIdentifier`.

## 5. Looks fine (no harness effort needed there)

- **Owner-auth bridge** falls back to the Mac password when biometry is absent (`OwnerAuthBridge.m:17-25,39-41`), so J3 is VM-testable apart from the real Touch ID sheet.
- **Key backup has no-resend semantics.** Same `requestId` replays, 「결과 다시 읽기」 exists, and slots are taken synchronously (`project-lifecycle.md:294-296,316-318`; `DeviceKeyBackupSection.tsx:248-249`). The harness can rely on read-back instead of retrying.
- **`/api/onboarding/status`** is a capability-free read-only GET with explicit stages (`api-server.ts:33079-33098`; stages at `onboardingDashboardClient.ts:26`). It is a clean oracle.
- **App language defaults to `ko`** independent of the OS (`i18n.ts:10-13`), so AX selectors are stable.
- **Device identity is a random UUID** in `portal.json`, not hardware-derived (grep: no `IOPlatformUUID` use). VM clones cannot collide on hardware IDs.
- **`install-remote-mac.ts`'s staged swap/rollback and two-equal-reads readiness** (`:181-256`, `:265-355`) is a sound pattern to copy.
- **Transplant gate is one constant** (`deviceBackupGate.ts:10,17`). Gate-closed and gate-open behaviour each need one build; no harness branching beyond the 「이식」 tab assertion.

## 6. Open questions for the owner

1. **VM password in owner sheets:** may the harness type the disposable VM's public default password into macOS owner/keychain sheets **inside VMs only** (never the host; never logged; labelled stand-in)?
   If not, key export/import becomes attended-only and J3 cannot reach 29/30 automated.
2. **Which DMG is "the" novice artifact:** public `--runtime-community` or `--without-community`? Confirm that the owner-sealed build never runs in VMs (F2).
3. **Disk:** attach an external APFS SSD for `TART_HOME`, or free ≥30 GiB internally first? Today's 46 GiB fits J1 only, with no reserve.
   iOS/watchOS simulator runtimes (17 + 8.5 GiB volumes) are mounted, but the iOS checks need them, so this is not my recommendation to delete.
4. **Supabase:** create a dedicated test account and free org and approve a scoped PAT for host-side create/reset/delete?
   Is J1 automated mode `provision` (one-click, new project per run) or `reuse` (pre-provisioned)?
5. **GitHub gate measurement:** approve a disposable PRIVATE repo + fine-grained single-repo PAT + probe workflow, measured from a VM? Who flips `DEVICE_BACKUP_GITHUB_REFS_MEASURED` afterwards?
6. **Host changes:** approve installing `tart` (`brew install openai/tools/tart`, VERIFIED official channel), Softnet (one-time sudo for SUID, third-party claim), the guest-agent binary for copying into VMs, and Xcode CLT for building `axdrive`.
7. **Network:** run the campaign under Softnet (no LAN/tailnet reach), or NAT?
8. **Perf verdict:** accept VM numbers as diagnostic and schedule the same measurement on a real Mac? Approve adding `atz:sync:*` marks?
9. **Real Touch ID run:** on 3호 before it is returned, or a scratch macOS user on 1호?
10. **Click-sweep surface:** register the Tart driver as a separate `tart-native` `desktop/native/darwin` surface (keeping the CUA `native-app` lane and its AgentsToZ-Main protection, `docs/click-sweep-targets.md:92`)?
11. **Attended runs:** owner availability for 3 sittings × ~50–70 min, with VM windows visible.
12. **After the campaign:** keep g0 (and the ~22–25 GiB cache) for the next build, or delete everything (re-pull ~20 GB next time)?
13. **Sequoia (macOS 15):** run a J1 ×3 compatibility pass after the Tahoe campaign?
14. **Windows:** Tart only covers Mac→Mac. Your next machine is Windows, and key import is Mac-only today (`project-lifecycle.md:298`; Tavily/Jev entry Mac-only, `docs/handoffs/2026-12-12-device-migration.md:71-72`). Should the Mac→Windows migration journey be scheduled on the real Windows PC (2호, per the MUST rule) as a separate lane?

---

### Sources (official unless noted; read 2026-12-18)
- tart.run quick start (install `brew install openai/tools/tart`, images, admin/admin, `--dir` → `/Volumes/My Shared Files`, default 2 CPU / 4 GB / 1024×768, "will download a 25 GB image").
- tart.run FAQ (`~/.tart`, `vms/`, `cache/OCIs/`, `TART_HOME`, auto-pruning + `TART_NO_AUTO_PRUNE` + 100 GB clone limit, Softnet blocks host access, nested virt Linux-only, `--stacked` macOS 27+).
- openai/tart `Sources/tart/Commands/{Run,Clone,Stop,IP,Set,List,Delete,Prune,Get,Exec}.swift` (flags quoted above).
- openai/tart-guest-agent README + Tart blog 2025-06-01 (`--run-rpc`, `--run-vdagent`, launchd agent vs daemon).
- cirruslabs/macos-image-templates `templates/vanilla-tahoe.pkr.hcl`, `templates/base.pkr.hcl`, `scripts/update-tcc-database.sh`, `scripts/automationmodetool.expect`, `data/tart-guest-agent.plist`.
- v2.tauri.app/develop/tests/webdriver (+ manual-setup): tauri-driver has no macOS support.
- supabase.com billing FAQ / about billing / free-project pausing KB.
- support.apple.com/en-us/120468 + Apple developer doc "Using iCloud with macOS virtual machines".
- Third-party, sizes/timings only: starryhope.com (Nov 2026), computingforgeeks.com (Lume / Tart), note.com/halqme, blog.gertjvr.com (2-VM limit quote, softnet/no-clipboard flags), eclecticlight.co (Touch ID in VMs).
