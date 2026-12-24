# L5 — Surface minimization: every entry point for data sync, device setup and device management

Lane: L5-surface-minimization · Snapshot: `origin/main` @ `b0158ceea759740b389b070f590560e33df921e6` (read-only export
`/Users/gwanli/.hermes/cache/scratch/datasync-review/src-origin-main`; all `file:line` below are relative to it) ·
Git history via `git -C /Users/gwanli/product_2026/AgentsToZ_byCS log origin/main` · Written 2026-12-18.

**Legend.** `[V]` = VERIFIED (I read the line or ran a read-only command). `[H]` = HYPOTHESIS (inferred; how to measure is given).
Click counts are counted from rendered JSX for the stated state (fresh/registered, Mac/Windows, window ≥768 px) — [V] as a
reading of the code, not a run. Nothing was executed against the app, sidecar, Supabase, GitHub or Vercel.

**Prior work this builds on (not repeated).** `docs/handoffs/2026-12-12-claude-night/diagnosis/diagnosis-devices.md` (on build
4185/4223) already found: device work scattered over four tool groups (its §3 #12), three mutually unaware add-device guides (#13),
「내 기기와 연결」 opening an install wizard (#10), no close X in the wizard on desktop (#11), 75 s backup preview that ends at
"0개" (#1). This lane adds: the App Settings path, dead/unreachable code, the packaged-app relative-fetch risk, the helpdesk
cloud path, the migration-gap between the two halves, test/copy contracts, and bundle facts.

Artifacts: full contract grep (101 strings × tests/docs/.agentstoz) →
`/Users/gwanli/.hermes/cache/scratch/datasync-review/lanes/_L5_contract_grep.json`.

---

## 0. Summary (what matters most)

1. **The App Settings path is a double hop to the wrong place for 2 of 3 journeys.** 앱 설정 → 데이터 동기화 shows a static card
   (no status) whose button opens 「내 기기와 연결」, which renders **the same card again**; its button sends a fresh device to the
   **first-device** wizard even when the person wants to add a second desktop (`SetupWizard.tsx:2867`). Migration is not
   reachable from this area at all. [V]
2. **Four live first-device flows + one manual form + one dead guide.** The only flow with no SQL and no key copying (Helpdesk →
   서비스 계정 → Supabase → 「아젠투지 저장소 자동 준비」, `OnboardingCloudPanel.tsx:35`) is Mac-only and not reachable from App
   Settings; App Settings leads to the SQL-Editor wizard. [V]
3. **"Move a desktop" is split across ≥6 surfaces and the two halves don't reference each other.** 「새 기기 복원」 never says
   "connect the new device to sync first" (`DeviceRestoreSection.tsx:14-43`); the sync wizard never mentions 백업·이식. [V]
4. **Dead/legacy code inside the area:** `SetupGuide` (229 lines, unrendered since 2026-04-16 yet documented as live),
   `onChangeDevice`/「기기 변경」 and `onManageDevices` (no caller since 2026-09-11), `windows_env`/`mac_env` direct modes,
   Vercel `/setup` page, "desktop legacy browsing" device switch, URL-format "새 기기 등록 링크" that the app's paste parser rejects. [V]
5. **Packaged-app risk:** `OneClickWizard` (shown in 고급 on fresh devices), dev-env checks and `CliAutoFill` (no account) call
   relative `/api/...`; the packaged webview is not served by the sidecar. Likely non-functional outside `tauri dev`. [H]
6. **Perf:** SetupWizard is lazy (good), but its exclusive closure is 792 KiB of source (46 files), 449 KiB (57%) of it SQL text in 24
   modules. HelpdeskPanel is **eager** and pulls 593 KiB of source (37 files, incl. `OwnedWorkroomBrowser`) into the App chunk —
   9% of the App static closure (6,491 KiB). [V source bytes / H runtime cost]
7. **Proposal:** one place 「기기·동기화」 (the App Settings tab itself, also opened by the renamed tools button) = status line +
   3 state-aware actions (첫 기기 / 기기 추가 / 기기 옮기기) + collapsed 「고급」. ~14 openers collapse to 2; 7 items deleted. §5.

---

## 1. Entry-point table (Deliverable 1)

LOC = `wc -l` of the component file or the cited line span. Tests = files under `tests/` that reference the testid / exact
name / text (grep, [V]). Last change = `git log -1 --format='%cd %h' --date=short origin/main -- <file>` [V].

### 1a. Desktop app — data sync / device setup / device management

| # | Korean label (as shown) | Location (screen → file:line) | What it does | Journey | LOC | Tests pinning it | Last change | Duplicates |
|---|---|---|---|---|---|---|---|---|
| E1 | 「앱 설정」→「데이터 동기화」 tab → card 「아젠투지 앱 데이터 저장·기기 동기화」 → button 「앱 데이터 저장소·기기 동기화 설정」 | sidebar footer `AppearanceSettings.tsx:179` (opener), `:193-196` (tabs), `:245-247` (panel) → `OnboardingAppDataSection.tsx:4-8` → `App.tsx:15932` | Static copy, no status; button closes settings and opens SetupWizard(`infrastructure`) | entry for first / additional / maintenance | 252 + 10 | `appearance-settings-ui.mjs:405-410`; `projects-tab-ui.e2e.mjs:418-425`; `mac-setup-ui.mjs:62`; `click-sweep/desktop.json` (3) | AppearanceSettings 2026-12-17 `33f4da65f`; OnboardingAppDataSection 2026-10-24 `3efe32706` | Same target as E2; the same card is re-rendered inside E3 (`OnboardingInfrastructureCenter.tsx:237`) |
| E2 | 「도구 및 설정」→「내 기기와 연결」 (quick row) | `App.tsx:15485-15492` (`data-help-key="btn-setup-wizard"`, `aria-label=t('deviceConnections')`) | Opens SetupWizard(`infrastructure`) | same as E1 | (App.tsx) | `onboarding-first-project-app-ui.mjs:233-234`; `fixtures/workspace-tools.tsx:34`; `onboarding-infrastructure.test.ts:191` (public guide text); click-sweep | App.tsx 2026-12-17 `7728f297d` | = E1 |
| E3 | 「내 기기와 연결」 screen (설치·연결 현황판) | SetupWizard mode `infrastructure` `SetupWizard.tsx:2864-2872` → `OnboardingInfrastructureCenter.tsx:193-405` | Install/CLI status board: MacSetupPanel or OnboardingInstallAll, service accounts, **the E1 card again** (`:237`), 「기기·동기화 설정 열기」 (`:245`, same handler), 「웹앱으로도 쓰기 (선택) · 개인 웹 포털」 (`:246`), iPhone steps, 「자세히 보기」 with a second situation picker 로컬만/첫 기기/추가 PC/AWS (`:263-276`) | first/additional (status), advanced | 408 (+MacSetupPanel 151, OnboardingInstallAll 126, OnboardingPreparation 120, PlatformCliSettings 144) | `onboarding-infrastructure.test.ts`; `onboarding-install-all.test.ts`; `onboarding-app-first-structure.test.ts`; click-sweep (23 elements) | 2026-11-15 `af02b3cb7` | Card = E1; scenario picker duplicates E5 cards but only filters a checklist |
| E4 | 「시작 경로」 rail: 1 내 기기와 연결 · 2 로컬로 바로 시작/기존 환경 이어쓰기 · 3 첫 기기 · 동기화 설정/현재 연결 점검/중단된 등록 이어가기 · 4 두 번째·추가 기기 연결/다른 PC 연결 정보 만들기 · 5 웹앱으로도 쓰기 (선택) · 고급 설정 | `SetupWizard.tsx:2622-2636`, `:2653-2676` (hidden below 768 px) | Switches wizard modes; item 5 goes to the start page, not to advanced (`:2635`) | all | part of shell (324 lines) | click-sweep (6 `# …` entries) | SetupWizard 2026-12-12 `d3ad65ae9` | Duplicates E5 cards; on registered devices items 1 and 3 open the same screen |
| E5 | 「초기 설정」 start page: 「내 첫 작업 시작하기」, 3 cards 로컬로 바로 시작 / 첫 기기 · 동기화 설정 / 두 번째·추가 기기 연결, 「설치·연결 현황판」 (현황판 열기 · AI 전체 과정 프롬프트 복사), 「웹앱으로도 쓰기 (선택) · 개인 웹 포털과 고급 설정」, 헬프데스크 | `SetupWizard.tsx:2697-2835`; `OnboardingFirstProject.tsx:12-45` | First-run on Windows/web (`App.tsx:4292`); hub of all modes | first / additional / advanced | shell 324 + 46 | `e2e/onboarding-1st.spec.ts` (**stale**, see F9); `onboarding-first-run-clarity.regression.test.ts`; `public-guide-*.test.ts`; `onboarding-first-project-*.mjs`; click-sweep | 2026-12-12 | Advanced card 「설치·연결 현황판」 (`:2825`) duplicates the card above it (`:2772-2796`) |
| E6 | 「기존 환경 이어쓰기」 (`existing`) | `SetupWizard.tsx:2836-2863` | Status (이 기기 · Supabase 연결 · 로컬 연결 정보 · 마지막 동기화) + 「다른 PC 연결 정보 만들기」 | maintenance / additional (old PC) | 28 | none (`onboarding-existing-device`: 0 hits) | 2026-12-12 | Overlaps E3 status block (`OnboardingInfrastructureCenter.tsx:315-332`) |
| E7 | 「첫 기기 · 동기화 설정」 (`first`, 4 steps) | `SetupWizard.tsx:942-1148` | Supabase Dashboard → SQL Editor → anon key → CLI local admin → name | first | 208 | `onboarding-app-first-structure.test.ts`; `fixtures/platform-cli-ui.tsx` | 2026-12-12 | E8, E9, E20, E14 |
| E8 | 「CLI로 프로젝트 생성부터 진행」 (`first_cli`, 8 steps) | footer link `SetupWizard.tsx:1143` → `:472-941` | CLI project creation + migration commands | first (advanced) | 470 | `onboarding-entry-policy.test.ts` (mode only) | 2026-12-12 | E7, E9, E20 |
| E9 | 「기존 Supabase CLI 빠른 연결」 (`one_click`, 7 steps) | `SetupWizard.tsx:2824` (fresh devices only) → `:2969-3440` | CLI login → project → keys → tables → GitHub/Vercel (opt.) → finish, all via relative `/api/...` | first (advanced) | 547 | `onboarding-entry-policy.test.ts` (mode only); **no UI test** | 2026-12-12 | E7, E8, E20 |
| E10 | 「두 번째·추가 기기 연결」 (`additional`, 3 steps) | card `SetupWizard.tsx:2757-2769`, rail → `:1152-1434` | Paste v3 invite, RLS test, CLI local admin, new UUID with pending-ID reuse (`:1168-1170`) | additional; migration (new PC) | 283 | `platform-cli-setup.test.ts`; click-sweep | 2026-12-12 | E14 manual form; dead SetupGuide text |
| E11 | 「다른 PC 연결 정보 만들기」 (`pair_device`) | card/rail/E6 → `SetupWizard.tsx:1438-1566` | Copies v3 JSON invite (URL + publishable key + suggested name) | additional; migration (old PC) | 129 | `desktop-device-pairing.test.ts`; `device-name.test.ts`; `onboarding-entry-policy.test.ts` | 2026-12-12 | W1 「+ 연결 정보 만들기」; E14 「새 기기 등록 링크 복사」 (different format) |
| E12 | 「웹앱으로도 쓰기 (선택) · 개인 웹 포털」 (`portal`, 5 steps) | `SetupWizard.tsx:2808-2823`, `OnboardingInfrastructureCenter.tsx:246` → `:1958-2473` | Vercel + Google OAuth personal portal | advanced | 516 | `onboarding-first-run-clarity.regression.test.ts`; `public-guide-vercel-primary-path.regression-1.test.ts`; click-sweep | 2026-12-12 | Helpdesk 「Vercel 웹앱 Google 로그인 · 선택」 (`HelpdeskPanel.tsx:226`) |
| E13 | 「개발 환경 설정」 (`dev_env` → Windows/Mac env), 「터미널 도구 가이드」 (`terminal_tools`), direct `windows_env`/`mac_env` | `SetupWizard.tsx:2826-2827` → `:1941-1957`, `:1618-1940`, `:3441-3613`; direct branches `:2881-2883` | Developer tool guides (Bun, Rust, tmux…) — not data sync | advanced (off-topic) | 17+165+147+173 | `e2e/onboarding-1st.spec.ts:63` only | 2026-12-12 | Helpdesk 「프로그램」 (MacSetupPanel); direct modes unreachable |
| E14 | 「연결 설정」 (도구 및 설정 → 프로젝트 데이터; **only** while the 프로젝트·폴더 or 장기기억 top tab is active) | `App.tsx:15641-15647` (`btn-settings`), `:15651-15657` (`btn-memory-settings`) → PortalManager 「설정」 modal `PortalManager.tsx:2265-2600` | Device name, Device ID, Project URL, Anon Key, service_role key (+CLI import), **공개 VOC 수집 관리**, Vercel 포털 열기, 새 기기 등록 링크, 고급 (Device ID, 핸드오프 메모, 다른 기기 데이터 보기) | maintenance / advanced (+ an unguided manual first/additional path) | modal ≈336 + AdvancedSettings 112 (+229 dead SetupGuide) of 2741 | `projects-tab-ui.e2e.mjs:1531-1557`; `windows-e2e.spec.ts:458`; `native-supabase-auth.test.ts`; `browser-profile-integration.test.ts`; click-sweep (6) | PortalManager 2026-12-12 `d3ad65ae9` | E15, E16 open the same modal |
| E15 | 북마크 header ⚙ 「Supabase / 기기 설정」 (+ 올리기 (Push) / 받기 (Pull) / 히스토리 / 내보내기 / 불러오기) | `App.tsx:15992-16042` | Same modal as E14; bookmark push/pull | maintenance | (App.tsx) | click-sweep | 2026-12-17 | = E14 |
| E16 | 장기기억 「Supabase·기기 설정 열기」 (only when not connected) | `App.tsx:16140-16151` | Same modal as E14 (manual URL/key form) | first (sends a novice to the manual form) | (App.tsx) | `project-tester-memory-ui.mjs`; click-sweep | 2026-12-17 | = E14 |
| E17 | 「클라우드에 올리기 (Push)」 / 「클라우드에서 받기 (Pull)」 / 「올리기 기록」 (프로젝트·폴더 tab only) | `App.tsx:15624-15640` | Manual project sync while auto-upload runs (`App.tsx:6989-6990` "포트 자동 업로드 켜짐 · 변경 후 3초") | maintenance | (App.tsx) | `workspace-tools-groups.test.tsx:40,45`; `project-toolbar-supabase.test.ts`; `port-auto-upload-smoke.mjs`; `voc-2026-08-28-setup-placement.test.ts`; click-sweep | 2026-12-17 | E15 bookmark Push/Pull |
| E18 | 「기기 백업·이식」 | `App.tsx:15667-15674` → `DeviceBackupDialog.tsx` → lazy `DeviceBackupPanel.tsx` tabs 반납 점검 / 인증키 파일 / 백업 / 이식 (disabled) / 새 기기 복원 (`:114`) | Migration tools | migration | 394 + 26 + sections 901 | `device-backup-panel.test.tsx`; `device-migration-panel.test.tsx`; `device-transplant-panel.test.tsx`; `device-backup-routes.test.ts`; `app-integration-wiring.test.tsx`; `workspace-tools-groups.test.tsx`; click-sweep | Panel 2026-12-12 `a2e28dcb1` | none — and nothing else links to it |
| E19 | 장기기억 「클라우드 기기」; device rows 「중복 기기 정리」 · 「확인 대상에서 제외/다시 확인」; current-device name editor | `PortalMemoryDirectory.tsx:1213-1216`, `:1783-1800`, `:1251-1256`, modal `:2032-2120` | AWS/Linux host registration (RemoteDeviceManager 819 + `public/agentstoz-remote-device.sh` 844); dedupe; retire; rename | advanced / maintenance | ≈300 of 2410 | `remote-device-revoke-ux.test.ts`; `project-memory-directory.test.ts` | 2026-12-12; RDM 2026-10-11 `ba608e1c7`; script 2026-08-29 `02d4d7c17` | W1 「클라우드·서버」 |
| E20 | 아젠투지 헬프데스크 (Mac only) → 「서비스 계정」 → Supabase → 「아젠투지 저장소 자동 준비」 | opener `App.tsx:15509`; first run `App.tsx:4291`; `HelpdeskPanel.tsx:217-236` → `ServiceAccountOnboarding.tsx:39` → `OnboardingCloudPanel.tsx:34-47` | Auto-creates the Supabase project, applies schema, verifies, saves `portal.json` and registers the device (`onboardingCloudConfiguration.ts:21-26`) | first | 299 + 43 + 48 (+host 116/105/28) | `helpdesk-ui.mjs`; `onboarding-cloud*.test.ts` | HelpdeskPanel 2026-12-11 `1c49373e4`; OnboardingCloudPanel 2026-10-22 `b68add154` | E7, E8, E9 |
| E21 | 헬프데스크 「여러 기기」 step / chat chip 「여러 Mac·Windows 연결」 / FAQ `devices` | `HelpdeskPanel.tsx:37`, `:240`, `:280`; `HelpdeskDevicesSetup.tsx:86-137`; `helpdeskKnowledge.ts:49` | Tailscale status + community test message; **no link to E10/E11** | additional (network layer only) | 138 + 78 | `helpdesk-ui.mjs`; `helpdesk-devices.test.ts` | 2026-12-09 `dbd09c6d0` | Tailscale also in E3 (Windows only, `OnboardingInfrastructureCenter.tsx:238-243`) |
| E22 | 「아젠투지 대화」 window 「+ 기기 추가」 | `AgentsToZRoomsApp.tsx:404-405` → `AddDevicePane` `:503-514` | Community-join instructions; no sync step | additional (community layer) | 12 | none | 2026-12-17 `699da1038` | E21, E10/E11 (no cross-links) |
| E23 | 「다른 Mac의 아젠투지 복원」 (OPS folder) — 5 openers | `OnboardingFirstProject.tsx:40`; `App.tsx:15923` (문제 해결·고급 도구 → OPS 운영 폴더); `:13562`; `:17345`; `:17163` | Restore OPS repo on a new Mac | migration (adjacent) | — | `onboarding-first-project-*.mjs`; `control-profile-restore-button.test.tsx`; `control-profile-layout-ui.mjs` | — | Not mentioned by E18 restore list |
| E24 | 찾기 (⌘K) → 「앱 설정」 | `commandPaletteModel.ts:74`; `App.tsx:11475` | Clicks the App Settings opener → opens on 일반, not 데이터 (`AppearanceSettings.tsx:138-143`) | entry | 245 | `command-palette-model.test.ts` | 2026-12-14 `45bfddb51` | E1 (+1 click) |

### 1b. Web portal and server

| # | Label | Location | What it does | Journey | LOC | Tests | Last change | Duplicates |
|---|---|---|---|---|---|---|---|---|
| W1 | 「기기 관리」 modal — **5 openers** (「AWS 프로젝트 추가·관리」, 「기기 관리에서 프로젝트 추가」, 「+ 기기 관리 · Mac/Windows/AWS」, 「Mac·Windows·AWS 기기 관리」, toolbar 「기기 관리」) | `portal-main.tsx:1071`, `:1087`, `:1808-1810`, `:1915`, `:1958` → `DeviceManagerModal` `:1232-1395` | Device list + rename (`portmgr_devices` upsert `:1262`), 「Mac·Windows 연결」 「+ 연결 정보 만들기」 (v3 invite `:1277-1296`), RemoteDeviceManager 「클라우드·서버」 「+ 클라우드 등록」 | additional / maintenance / advanced | 164 (+819) | `e2e/onboarding-2nd-handoff.spec.ts`; `desktop-device-pairing.test.ts`; `portal-device-inventory.test.ts` | portal-main 2026-12-16 `101ccd9ba` | E11 (invite), E19 (cloud) |
| W2 | Deployed 「설정」 modal | `PortalManager.tsx:2285-2348` | Shared-bookmark sync only; no identity | maintenance | — | — | 2026-12-12 | — |
| W3 | Vercel `/setup` → `setup.html` → `setup-main.tsx` | `vercel.json` rewrite `/setup`; `vite.portal.config.ts` input `setup`; `src/setup-main.tsx:8-11` | Full SetupWizard with `onComplete={() => {}}` — completing does nothing; no in-repo link found | none (URL-only) | 12 + wizard | `guide-deployment.test.ts`; `remote-control-internet-hosting.test.ts`; `vite-dependency-scan.test.ts`; `ui-zoom.test.ts`; `community-trust-anchor.test.ts` | setup-main 2026-09-11 `8f4957a77` | E5 |
| W4 | `public/agentstoz-remote-device.sh` | used by RemoteDeviceManager enrollment command | AWS/Linux host enrollment | advanced | 844 | (via remote-device tests) | 2026-08-29 | — |

### 1c. Count [V]

- Distinct openers into the area on the desktop: **SetupWizard** from E1, E2, first-run, and helpdesk `onAction('setup')` callers
  (`ServiceAccountOnboarding` `onOpenSync`, `OnboardingCloudPanel` `onOpenExisting`, guide actions `start` and the bookmark guide
  `helpdeskDevGuides.ts:87-88`); **PortalManager 「설정」** from E14 (×2), E15, E16; **migration** from E18 only; **cloud devices**
  from E19; **helpdesk devices** from 2 controls; **rooms add** 1; **OPS restore** 5. That is ~14 user-visible openers for one
  concern, under ≥8 different names.
- On a registered device, **5 controls on the wizard's start page lead to the same `infrastructure` screen** (rail 1, rail 3
  「현재 연결 점검」 `SetupWizard.tsx:2627`, card 2 `:2749`, 「현황판 열기」 `:2778`, advanced 「설치·연결 현황판」 `:2825`).
- Fresh Mac, ≥768 px: the start page shows **18 top-level controls** (rail 5 + 건너뛰기; 4 project buttons; OPS summary; 3 cards;
  2 현황판 buttons; advanced summary; helpdesk) + 7 inside collapsed sections (OPS 2, advanced 5). Counted from
  `SetupWizard.tsx:2624-2635`, `:2681`, `:2740-2830` and `OnboardingFirstProject.tsx:24-40`; `onOpenProjects` is always passed
  (`App.tsx:17209`), so all 4 project buttons render.

---

## 2. Journey / coverage map (contract §1)

Clicks counted from the first click in the app; external = outside the app. Waits marked [H] unless measured.

### J1 — First desktop (fresh install, AI novice)

**J1-A (Mac default, first-run)** [V]: app start → Helpdesk auto-opens on 「AI 연결」 (`App.tsx:4290-4291`, `HelpdeskPanel.tsx:54`);
sync is not mentioned there. 「서비스 계정」 (1) → Supabase card (2) → 「이 서비스의 프로그램 준비」 (3, installs CLI; macOS
password only in macOS dialogs) → browser sign-in (4, **external**: Supabase sign-up/in) → 「가입·설치·인증 다시 확인」 (5) →
account (auto if one) → free org (auto if one) → 「이 계정에 무료 전용 저장소 만들기」 (6) → 6-stage progress
(`OnboardingCloudPanel.tsx:8`). ≈6–8 clicks, 1 external sign-in. Novice words: Supabase, CLI, 조직, 리전. Waits: project
provisioning [H: minutes]. Fail points: CLI install, no free org (`:39`), quota (`:41`). **No SQL, no keys.**

**J1-B (App Settings path, any OS)** [V]: 앱 설정 (1) → 데이터 동기화 (2) → 「앱 데이터 저장소·기기 동기화 설정」 (3) →
`infrastructure` screen (≥4 status reads fire, see F11) → scroll past program/service panels → same button again or
「기기·동기화 설정 열기」 (4) → FirstSetupWizard: 「Supabase Dashboard 열기」 (**external** sign-in + project creation) → allowed
email → 다음 (5) → copy SQL; **external** "Dashboard → SQL Editor → New query" run (`SetupWizard.tsx:1040`); tick (6) → 다음 (7) →
copy Project URL + anon key from **external** "Project Settings → API" (`:1055`) or CLI auto-fill → 「연결과 보안 테스트」 (8) →
「Supabase CLI에서 자동 연결」 (9; needs `supabase login` in Terminal if no account picked, `:1098`) → 다음 (10) → name (11) →
「완료 및 동기화」 (12). ≈12 clicks + 3 external screens + 1 terminal command. Novice words on the path: Supabase Dashboard,
SQL Editor, New query, SQL, RLS, authenticated, anon/public key, Project URL, CLI, service_role, 0600, `supabase login`,
"익명 SELECT", canonical SQL (`:1024-1105`). Fail points: SQL not run, anonymous SELECT allowed (`:1086`), CLI missing.

**J1-C (Windows first run)** [V]: no Helpdesk (`helpdeskKnowledge.ts:6` Mac only) → SetupWizard start page (`App.tsx:4292`) →
J1-B from step 4. The automated path is not offered.

### J2 — Additional desktop

**Old (registered) PC** [V]: 도구 및 설정 (1) → 내 기기와 연결 (2) → rail 「다른 PC 연결 정보 만들기」 (3, ≥768 px only) → new-PC
name (4) → 「연결 정보 복사」 (5) → move the JSON text to the new PC (**external**: messenger/e-mail/USB). Via App Settings: 앱 설정 →
데이터 동기화 → button → button again → `existing` → 「다른 PC 연결 정보 만들기」 → name → copy = 7.

**New (fresh) PC** [V]: Mac first run opens Helpdesk, which has no "join existing sync" entry (HelpdeskPanel has no `additional`
action); close it → 도구 및 설정 (1) → 내 기기와 연결 (2) → rail 「두 번째·추가 기기 연결」 (3) → step 「보안 준비」 shows
`brew install supabase/tap/supabase` + `supabase login` (Mac, `SetupWizard.tsx:1262-1266`) or `scoop bucket add supabase … ;
scoop install supabase` (Windows, `:1264`) → 다음 (4) → 「클립보드에서 붙여넣기」 (5) → auto RLS test → 다음 (6) → OS + name (7) →
「Supabase CLI에서 자동 연결」 (8) → 「완료 및 동기화」 (9). **Via App Settings the fresh PC lands in the first-device wizard**
(F1) and must back out (+2). Novice words: Supabase CLI, brew, scoop, PowerShell, Project URL, Anon Key, RLS, UUID,
service_role, "localhost sidecar" (`:1561`), 0600. Fail points: clipboard empty/not JSON (`onboardingHandoff.ts:59-75`), CLI
not logged in, wrong account.

### J3 — Move desktop A → B (the owner's "이전/이관")

[V] unless noted. **A (old):** 도구 및 설정 (1) → 「프로젝트 데이터」 (2; hint says "목록 내보내기, 클라우드 동기화, 기억 아카이브",
`i18n.ts:38`, no mention of backup) → 「기기 백업·이식」 (3) → default tab 반납 점검 runs a full scan [prior diagnosis: ~25 s] →
「인증키 파일」 (4) → passphrase ×2 + Touch ID → save file → move file (**external**). The invite for B (J2 old-PC, +5) is **not
mentioned** in this panel (grep of `DeviceBackupPanel.tsx`, `DeviceRestoreSection.tsx`, `DeviceReturnCheckSection.tsx`,
`DeviceKeyBackupSection.tsx`, `deviceKeyBackupCatalog.ts` for 연결 정보|추가 기기|동기화|Supabase|초기 설정|내 기기와 연결 → 0 hits).

**B (new):** J2 new-PC flow (9 clicks + CLI) — **not listed** in 「새 기기 복원」 → 도구 및 설정 → 프로젝트 데이터 → 기기 백업·이식 →
「새 기기 복원」 (5th tab) → 「장기기억에서 가져오기 열기」 (opens 새 프로젝트 modal) [H: its list needs B already connected to
sync] → back → 「인증키 파일 열기」 → import (Mac only; "Windows는 아직 안 됨", `DeviceRestoreSection.tsx:23`) → re-login list →
자리 지정 in 「아젠투지 대화 → 자리·선임」 (Mac Touch ID only, `:40`) → OPS: 도구 및 설정 → 문제 해결·고급 도구 → OPS 운영 폴더 →
「다른 Mac의 아젠투지 복원」 (E23). Surfaces touched: wizard (2 PCs), backup dialog (2 PCs), new-project modal, rooms window,
OPS folder section, 장기기억 device rows (optional retire) → **≥6 surfaces, ≥25 clicks, 2 external transfers (invite, key file)**.
이식 tab disabled by the gate (`deviceBackupGate.ts`; brief §4).

### J4 — Maintenance (status, rename, manual sync)

Status lives in 4 places with different fields: E6 (`existing`), E3 device block, E14 modal (name/ID/URL), PortalMemoryDirectory
current-device line. Rename lives in 4 places: E14 (`PortalManager.tsx:2308-2315`), 장기기억 (`PortalMemoryDirectory.tsx:1251-1256`),
커뮤니티 (`App.tsx:17153` `onRenameDevice`), portal W1 (`portal-main.tsx:1255-1275`). [V]

---

## 3. Findings ordered by user impact (contract §2)

### P1

**L5-F1 · App Settings → 데이터 동기화 has no status, hops twice, and sends a fresh PC to the first-device wizard** — VERIFIED
- `OnboardingAppDataSection.tsx:8` (static card; no status) → `App.tsx:15932` `onOpenData={()=>{setSetupInitialPage('infrastructure');setShowSetupWizard(true);}}`
  → `OnboardingInfrastructureCenter.tsx:237` `<OnboardingAppDataSection onOpen={onOpenDeviceSetup}/>` (same card again) →
  `SetupWizard.tsx:2867` `onOpenDeviceSetup={() => setMode(isRegisteredDevice ? 'existing' : isPendingAdditionalDevice ? 'additional' : 'first')}`.
  The card copy itself says `i18n.ts:265` "이미 다른 PC에서 동기화 중이면 그 PC의 연결 정보를 받아 추가 기기로 연결하세요" — but no
  button does that.
- Impact: the person cannot tell whether sync is on without clicking in; clicks the same label twice; a second desktop is routed
  into "create a Supabase project + run SQL". [H] A novice who follows it may create a **second** Supabase project → two devices
  that never see each other (silent split). Measure on Tart: drive "add a device" from App Settings, record landing screen.
- Change: render the hub (status + 3 actions) **inside** the tab; no second card; the 기기 추가 action asks "이 기기가 새 기기예요 /
  다른 기기를 추가할게요" when the device is fresh.
- Risk/principles: keep `onboardingEntryPolicy` guards (identity never overwritten); device name ≠ identity.
- Metric (Tart, fresh VM): clicks from 앱 설정 to the correct additional-device flow ≤3 (today 6: 3 + 2 + 1 back-out); screens visited ≤2;
  "is sync on?" answerable with 2 clicks (today: not answerable without the wizard).
- Effort: S (mapping) / M (hub).

**L5-F2 · Four first-device flows; the only no-SQL flow is Mac-only and hidden in the Helpdesk** — VERIFIED
- `OnboardingCloudPanel.tsx:35` "아젠투지 저장소 자동 준비 … 비밀번호와 키를 복사하거나 SQL을 입력할 필요가 없습니다." reachable only via
  `ServiceAccountOnboarding.tsx:39` inside HelpdeskPanel, gated by `helpdeskKnowledge.ts:6`
  `isMacHelpdeskSurface=(native,platform)=>native&&/^Mac/.test(platform)`. Meanwhile App Settings leads to `SetupWizard.tsx:1040`
  "Dashboard → SQL Editor → New query에서 아래 SQL 전체를 실행합니다." Other flows: `first_cli` (`:472`), `one_click` (`:2969`),
  manual URL/key form (E14).
- Impact: the novice path that exists is not the one the settings screen offers; Windows never sees it.
- Change: make automated provisioning the hub's 「첫 기기」 default (one implementation, used by Helpdesk and hub); manual SQL/CLI →
  고급; delete `one_click` (F5).
- Risk: provisioning writes `portal.json`/service key (`onboardingCloudConfiguration.ts:21-26`) — keep its consent, same-request
  `cloud-continue` (no auto re-send, MUST), and the `guardPortalDeviceIdentity` guard (`api-server.ts:10626-10636`). The sidecar
  route has no platform check (`api-server.ts:21677`), but Windows UI/bridge support is [H] → verify on 2호, not Tart.
- Metric (Tart): fresh VM to "registered + first auto-upload" clicks ≤6 + 1 external sign-in; jargon regex
  (`SQL|RLS|anon|service_role|UUID|ref|localhost|sidecar|0600|CLI`) hits on primary-path screens = 0.
- Effort: M.

**L5-F3 · "Move a desktop" has no flow; its two halves don't reference each other** — VERIFIED
- `DeviceRestoreSection.tsx:14` "새 기기에서 아래 순서대로 하세요. 각 단계는 이미 있는 화면을 엽니다 — 여기서 저절로 실행하는 것은 없습니다."
  Steps (`:15-42`): 장기기억 가져오기, 인증키 파일, 이식, 다시 로그인, 자리 — **no "connect this PC to sync"** step. The entry is
  `App.tsx:15667-15674` inside 「프로젝트 데이터」 whose hint (`i18n.ts:38`) does not mention backup; SetupWizard/Infrastructure/
  Helpdesk have 0 references to 백업/이식/복원(device) (grep). OPS restore (E23) and seat (rooms) are separate.
- Impact: the owner's journey (3) requires knowing 6 places in the right order; the first step the new PC needs is absent.
- Change: hub action 「기기 옮기기」 = one ordered checklist per side, reusing existing sections (반납 점검 → 인증키 파일 → 연결 코드 on A;
  연결 코드 붙여넣기 → 인증키 → 장기기억 → 다시 로그인 → 자리 → OPS on B), each row a computed state, transplant row hidden while
  `DEVICE_TRANSPLANT_OPEN=false`.
- Risk: no new writes; keep Touch ID for seats/keys; cleanup order archive → remote delete → local delete if a "retire old PC" step is
  added.
- Metric (two Tart VMs A/B): screens visited ≤2 per side; clicks per side ≤12 excluding passphrase/Touch ID; checklist reaches
  "done" with an itemized moved / re-login / not-moved list.
- Effort: M–L.

**L5-F4 · Helpdesk answers "여러 Mac·Windows" with Tailscale only** — VERIFIED
- `helpdeskKnowledge.ts:49` `{id:'devices',question:'Mac·Windows 여러 대를 함께 쓰려면?',… text:'여러 기기를 쓰면 헬프데스크의 「여러 기기」에서 Tailscale 연결을 단계별로 확인합니다…`;
  `HelpdeskDevicesSetup.tsx:88` (Tailscale + community only; `onAction` used only for `'dialogue'`, `:127`). `helpdeskDevGuides.ts`
  has 0 hits for 옮기|반납|새 PC|새 컴퓨터|기기 백업|다른 PC 연결 정보.
- Impact: the Mac novice's help channel never routes to data sync or migration.
- Change: first card in 「여러 기기」 = "데이터를 다른 기기와 연결 / 새 컴퓨터로 옮기기 → 기기·동기화"; add two FAQ entries with
  `action` to the hub. Tailscale stays optional below.
- Metric: `matchHelpdeskDevGuide('새 컴퓨터로 옮기려면')` returns a guide whose action opens the hub (unit); Tart UI click.
- Effort: S.

**L5-F5 · Packaged-app risk: relative `/api` calls in visible advanced flows** — HYPOTHESIS (code facts VERIFIED)
- `SetupWizard.tsx:3050` `fetch('/api/portal').then(r => r.json())…`, `:3081` `await fetch('/api/supabase-cli/status')`, all of
  OneClickWizard; dev-env checks `:1629-1646`, `:1801-1802`; `CliAutoFill` without account `:204`, `:227` (always so in
  AdditionalDeviceWizard `:1315`). Contrast: `:112-114` uses `http://127.0.0.1:3001` when `isTauri()`, and
  `DeviceBackupPanel.tsx:18,102` "`tauri dev` and the browser use the same-origin proxy" / `if(isTauri()&&String(import.meta.env.DEV)!=='true')`.
  The packaged webview loads `frontendDist` (`tauri.conf.json` `"frontendDist": "../dist"`), and no `/api` URI-scheme proxy exists in
  `src-tauri/src` (grep).
- Impact [H]: 「기존 Supabase CLI 빠른 연결」 (shown to every fresh device in 고급) fails in the installed app, while working in
  `tauri dev`, which explains why it was not noticed.
- Change: delete OneClickWizard (superseded by F2) and the dev-env checks from the data-sync surface; give `CliAutoFill` the
  absolute base.
- Metric (Tart, packaged build): open the flow, record whether any request reaches `127.0.0.1:3001`, and the visible error.
- Effort: S.

**L5-F6 · Windows parity: no automated path; adding a PC needs scoop + Supabase CLI** — VERIFIED (code) / HYPOTHESIS (novice difficulty)
- `SetupWizard.tsx:1264` `code={`scoop bucket add supabase https://github.com/supabase/scoop-bucket.git\nscoop install supabase`}`;
  `App.tsx:4291-4292` Mac → Helpdesk, else SetupWizard.
- Impact: the owner's new Windows desktop gets the hardest path for journeys 1–3.
- Change: same hub on Windows; offer automated provisioning if the sidecar route works there; otherwise state the CLI step plainly.
- Metric: on the real Windows PC (2호), not Tart (MUST): clicks + commands to registered.
- Effort: M–L.

### P2

**L5-F7 · Name sprawl and destination collisions** — VERIFIED
- The same PortalManager modal is called 「연결 설정」 (`App.tsx:15646`, `:15656`), 「Supabase / 기기 설정」 (`:16038`), 「Supabase·기기
  설정 열기」 (`:16149`); the wizard is 「내 기기와 연결」 (`i18n.ts:234`) / 「앱 데이터 저장소·기기 동기화 설정」 (`:266`) /
  「기기·동기화 설정 열기」 (`OnboardingInfrastructureCenter.tsx:245`); a different feature is 「이 기기 연결 설정」 (Hermes/Telegram,
  `PortalMemoryDirectory.tsx:1832`). 「연결 설정」 only renders while the 프로젝트·폴더 or 장기기억 top tab is active
  (`App.tsx:15561`, `:15650`). Rail item `SetupWizard.tsx:2635` `label: `${WEB_APP_OPTIONAL_TITLE} · 고급 설정`… onSelect: () => setMode('choose')`
  is labeled "advanced" but opens the start page. Guide mode text `guideContent.ts:134-136` calls the 「내 기기와 연결」 button
  "초기 설정 마법사 … Supabase URL/Key".
- Change: one name 「기기·동기화」 for the hub; all other openers redirect to it; drop the tab-dependent rendering.
- Metric: count of distinct labels for the area on Tart click-sweep inventory (today ≥8 → target 2: 「기기·동기화」 and 「고급」).
- Effort: M (copy in 7 languages + tests).

**L5-F8 · Operator and legacy controls inside the user's sync settings** — VERIFIED
- `PortalManager.tsx:2450` "공개 VOC 수집 관리" with `:2497-2498` "VOC 전송만 차단" / "앱 사용 차단" (an operator tool for the public
  build) inside the user's 「설정」. `:1759` "// Only desktop legacy browsing uses a selected device." — the 「다른 기기 데이터 보기」
  switch (`:458-513`, "⚠ 받기(Pull)하면 선택한 기기 데이터가 적용됩니다"). `:2544-2563` 「📋 새 기기 등록 링크 복사」 builds a URL
  with `url`/`key` query params, but the app's paste accepts only JSON v1–v3 (`onboardingHandoff.ts:62-75`) — a third invite format
  that the desktop rejects.
- Change: VOC admin → 문제 해결·고급 도구 (operator only); delete the legacy device-view switch and the URL link (owner decision).
- Effort: S.

**L5-F9 · Dead code and stale contracts** — VERIFIED
- `PortalManager.tsx:520-748` `function SetupGuide()` — no `<SetupGuide` anywhere; last render removed in `5399547d1` (2026-04-16).
  Its text (`:539-584`: "bun run start", "Redirect URL에 http://127.0.0.1:9000/", "Google 로그인 후 Pull") contradicts today's
  flow, yet `docs/claude/ui-ux.md:434-437`, `docs/claude/supabase-sync.md:90`, `docs/user-guide/feature-inventory.md:34,446`,
  `docs/user-guide/guide-structure.md:168` describe it as present.
- `PortalManager.tsx:2318` `{onChangeDevice && (` 「기기 변경」 and `onManageDevices` (`:362`, `:750`, never used) — no caller passes
  them since `2bc4a1e21` (2026-09-11).
- `SetupWizard.tsx:2881-2883` "Legacy direct entry (kept for backward compat)" — `windows_env`/`mac_env` are never `setMode`d and
  `initialPage` allows only `'choose'|'infrastructure'|'portal'` (`:49`).
- `src/setup-main.tsx:8-11` `onComplete={() => {}}` served at `/setup`; the public guide is tested **not** to link it
  (`tests/onboarding-infrastructure.test.ts:187-191`).
- `tests/e2e/onboarding-1st.spec.ts:68-69` asserts '필요한 것은 Supabase 프로젝트 1개뿐입니다' and '1 / 3'; current code has
  '…1개와 로그인 허용 이메일뿐입니다' and 4 steps (`SetupWizard.tsx:1014-1024`). `:64` asserts '선택 기능 · 개인 웹 포털과 고급 설정';
  current text is '웹앱으로도 쓰기 (선택) · 개인 웹 포털과 고급 설정' (`SetupWizard.tsx:2806`, `appFirstOnboarding.ts:57`).
  '어떤 상황인가요' (`:51`) exists nowhere in `src`. No `package.json` script runs Playwright and `playwright.config.ts` sets only
  `testDir: './tests'`, so the spec is not part of any routine run.
- Change: delete; update the four docs; fix or delete the stale manual spec. Effort: S.

**L5-F10 · Manual Push/Pull exposed twice while auto-sync runs** — VERIFIED
- `App.tsx:15625-15632` (프로젝트), `:15992-16009` (북마크) vs `:6989-6990` auto-upload status "포트 자동 업로드 켜짐 · 변경 후 3초",
  auto-pull handling (`:6800-6944`) and the startup Pull (`:4146-4147`).
- Change: hub status line shows auto state + last upload; manual Push/Pull/기록 → 고급. Effort: S.

**L5-F11 · Load cost on and before opening the area** — VERIFIED (bytes, request list) / HYPOTHESIS (time)
- See §7. Duplicate `/api/onboarding/status` on open: `SetupWizard.tsx:2593` and `onboardingDashboardClient.ts:25` via
  `OnboardingInfrastructureCenter.tsx:131`, plus `/api/onboarding/tools` (`onboardingDashboardClient.ts:13`), MacSetupPanel and
  PlatformCliSettings reads.
- Metric (Tart): requests on hub open (target 1 status read); click→first paint p50/p95/max over ≥20 samples (gate p95 ≤200 ms);
  cold start first valid screen ≤2.5 s.
- Effort: S–M.

**L5-F12 · ⌘K cannot find device tasks** — VERIFIED
- `commandPaletteModel.ts:74` keywords `['설정', '테마', '언어']`; `App.tsx:11475` clicks the opener, which resets to 일반
  (`AppearanceSettings.tsx:139-142`). "기기"/"백업"/"옮기기"/"새 컴퓨터" match nothing relevant.
- Change: add a `devices-sync` action → hub. Effort: S.

**L5-F13 · Copy promises an allowed-email manager that I could not find** — HYPOTHESIS
- `i18n.ts:265` "iPhone·웹 로그인 허용 이메일은 동기화 설정 안에서 따로 관리합니다." Grep of `src/*.tsx` for allowed-member UI finds
  only setup-time fields (`SetupWizard.tsx:392`, OneClick). Change: either add the 고급 item or fix the sentence (7 languages). Effort: S.

**L5-F14 · Choice overload on the start page** — VERIFIED (count)
- 18 top-level controls on a fresh Mac (§1c), three of which (rail, cards, 현황판) express the same 3 choices twice; a second
  situation picker hides in E3 `:263-276`. Change: hub with ≤3 primary actions. Effort: part of M.

---

## 4. Duplicate / legacy / unreachable list (Deliverable 2) and remove · merge · hide candidates (contract §3)

| Item | Evidence | Class | Proposal |
|---|---|---|---|
| `SetupGuide` (229 lines) | `PortalManager.tsx:520-748`; no `<SetupGuide`; removed `5399547d1` 2026-04-16 | unreachable | **Delete** + 4 docs |
| 「기기 변경」 link, `onChangeDevice`, `onManageDevices` | `PortalManager.tsx:355-362`, `:750`, `:2318-2325`; callers removed `2bc4a1e21` | unreachable | **Delete** |
| `windows_env` / `mac_env` direct modes | `SetupWizard.tsx:2623`, `:2881-2883`; `onboardingEntryPolicy.ts:4-6` | unreachable branch | **Delete** branches + Mode members (components stay via `dev_env` or move) |
| Vercel `/setup` | `vercel.json`; `vite.portal.config.ts`; `setup-main.tsx:8-11` no-op `onComplete` | legacy | **Delete** (owner Q2) |
| `one_click` OneClickWizard (547) | relative fetch (F5); no UI test | legacy / likely broken | **Delete** after Tart confirms |
| `first_cli` (470) | footer link `:1143` | duplicate first-device | **Hide in 고급** (or delete, owner Q3) |
| `first` FirstSetupWizard (208) | manual SQL | duplicate of E20 | **Hide in 고급** "직접 설정" |
| E20 auto provisioning | Helpdesk only | best path, hidden | **Promote** to hub 「첫 기기」 |
| 2 invite creators + URL link | E11, W1, `PortalManager.tsx:2542-2564` | duplicate (3 formats) | **Keep** E11 + W1 (same v3 JSON); **delete** URL link |
| Card in E3 + 「기기·동기화 설정 열기」 | `OnboardingInfrastructureCenter.tsx:237`, `:245` | duplicate | **Delete** both (hub replaces) |
| 「설치·연결 현황판」 twice on start page | `SetupWizard.tsx:2772-2796`, `:2825` | duplicate | **Delete** start page (hub) |
| Rail + cards + situation picker | `:2622-2636`, `:2739-2770`, `OnboardingInfrastructureCenter.tsx:263-276` | duplicate | **Merge** into 3 hub actions |
| `existing` view | `SetupWizard.tsx:2836-2863` | duplicate status | **Merge** into hub status line |
| 「연결 설정」 ×2, 「Supabase / 기기 설정」, 「Supabase·기기 설정 열기」 | `App.tsx:15641-15657`, `:16036-16042`, `:16144-16150` | duplicate openers | **Redirect** to hub (고급 → 연결 정보) |
| PortalManager 「설정」 fields | `PortalManager.tsx:2265-2600` | mixed | name → hub status; URL/keys → hub 고급 (small lazy component; PortalManager stays lazy, MUST); VOC → 문제 해결·고급 도구; 핸드오프 메모 → 고급 or delete; 다른 기기 데이터 보기 → **delete** (code says legacy) |
| Manual Push/Pull/기록 | `App.tsx:15624-15640`, `:15992-16018` | maintenance | **Hide in 고급** (bookmark header: owner Q6) |
| 「기기 백업·이식」 | `App.tsx:15667-15674` | misplaced | **Redirect** to hub 「기기 옮기기」 |
| `dev_env`, `terminal_tools` | `SetupWizard.tsx:2826-2827` | off-topic | **Move** to 문제 해결·고급 도구 / Helpdesk 프로그램 |
| `infrastructure` screen | E3 | install board, not sync | **Move** to hub 고급 "설치 도구 현황판" (Mac: Helpdesk 프로그램 covers it) |
| Portal 「기기 관리」 5 openers | `portal-main.tsx:1071,1087,1808,1915,1958` | duplicate openers | **Keep** toolbar + project-context buttons; drop the picker duplicate |
| Helpdesk 「여러 기기」, rooms 「+ 기기 추가」 | E21, E22 | adjacent layers | **Keep**, add a first link to hub 「기기 추가」 |

---

## 5. Minimal information architecture for an AI novice (Deliverable 3)

### 5.1 One place: 「기기·동기화」

- **Where:** the App Settings tab (keep tab id `data`, testid `app-settings-tab-data`; label 「데이터 동기화」 → 「기기·동기화」). The tab
  renders the hub directly (0 extra hops). 「도구 및 설정 → 내 기기와 연결」 is renamed 「기기·동기화」 and opens App Settings on this
  tab (needs an `initialSection` prop on `AppearanceSettings`). ⌘K gets a `devices-sync` action.
- **Status line (read-only, one request):** "이 기기: 회사맥북 [이름 바꾸기] · 동기화 켜짐 · 마지막 올림 오후 3:12 · 연결된 기기 3대
  [보기]" — or "아직 이 기기만 쓰고 있어요". Source: `/api/onboarding/status` (+ the existing auto-upload status). No secrets, no
  IDs on screen (IDs only in 고급 → 문제 신고용).
- **Three primary actions (state-aware; never more than three):**

| Device state (`onboardingEntryState`) | Action 1 | Action 2 | Action 3 |
|---|---|---|---|
| fresh / configured-unregistered | 「첫 기기로 동기화 시작」 → automated provisioning (E20 engine) | 「다른 기기와 연결 (코드 붙여넣기)」 → E10 engine | 「쓰던 기기에서 옮겨오기」 → E10 + restore checklist |
| registered | (hidden; status shows "켜짐") | 「기기 추가 (연결 코드 만들기)」 → E11 engine | 「이 기기를 새 기기로 옮기기」 → return check + key file + code |
| additional-pending | 「중단된 등록 이어가기」 (only action) | — | — |
| checking / unavailable | status "확인 중 / 확인하지 못함 [다시 확인]"; actions disabled with the reason | | |

- **「고급」 (collapsed):** 연결 정보 보기·바꾸기 (URL, masked key, service_role from CLI) · 수동 올리기/받기 · 올리기 기록 · 직접 설정
  (SQL / CLI) · 개인 웹 포털 · 클라우드·서버 기기 · 중복 기기 정리 (link to 장기기억 rows) · 설치 도구 현황판 · Tailscale (선택).
- **Removed from the area:** 개발 환경 설정, 터미널 도구 가이드, 공개 VOC 수집 관리, iPhone steps (stay in Helpdesk 모바일 연결).

### 5.2 What each existing entry becomes

| Existing entry | Becomes | Type |
|---|---|---|
| E1 card + button | the hub itself | replace |
| E2 「내 기기와 연결」 | 「기기·동기화」 → App Settings tab | rename + redirect |
| E3 `infrastructure` | 고급 → 설치 도구 현황판 | demote |
| E4 rail, E5 start page, E6 `existing` | hub actions/status; Windows first run shows the hub + 「이 기기만 쓰기」 | delete (owner Q1 for the project-start card) |
| E7 `first`, E8 `first_cli` | 고급 → 직접 설정 | hide |
| E9 `one_click` | — | delete |
| E10 `additional`, E11 `pair_device` | engines of action 2/3 (copy cleaned of developer words) | keep |
| E12 `portal` | 고급 → 개인 웹 포털 | hide |
| E13 `dev_env`, `terminal_tools`, direct env modes | 문제 해결·고급 도구 / delete direct modes | move / delete |
| E14–E16 settings openers | redirect to hub 고급 → 연결 정보 | redirect (one release), then delete |
| E17 manual Push/Pull | 고급 | hide |
| E18 기기 백업·이식 | hub action 3 (existing lazy panel sections inside) | redirect |
| E19 클라우드 기기 / 중복 정리 / 제외 | keep in 장기기억; link from hub 고급 | keep + link |
| E20 Helpdesk cloud panel | Helpdesk links to hub action 1 (one implementation) | merge |
| E21, E22 | keep; add a first card linking to hub action 2 | keep + link |
| E23 OPS restore | step inside action 3 (new device) | keep + reference |
| E24 ⌘K 「앱 설정」 | unchanged + new `devices-sync` action | add |
| W1 portal 기기 관리 | keep; 「+ 연결 정보 만들기」 stays (same v3 format) | keep |
| W3 `/setup`, SetupGuide, 기기 변경, URL link, legacy device view | — | delete |

### 5.3 Target click budgets (Tart-measurable)

First device ≤6 clicks + 1 external sign-in; add device ≤5 clicks on the old PC and ≤6 on the new PC (+ CLI login while required);
move device: one checklist per side, ≤12 clicks per side excluding passphrase/Touch ID; 0 jargon hits outside 「고급」.

---

## 6. Contracts the change would touch (Deliverable 4)

Project memory `.agent-memory/notes/05-ops.md:16-20`: button names and aria-labels are e2e selectors — change the test in the same
commit. [V]

**6.1 Structural / source tests** [V]
- `tests/workspace-tools-groups.test.tsx:38-45` pins the **exact testid set** of each tools group (data: `ports-supabase-push`,
  `ports-supabase-pull`, `device-backup-open`, `memory-archive-toggle`, …) and handler strings (`setShowDeviceBackup(true)`,
  `setShowHelpdesk(true)`). Moving Push/Pull or the backup opener breaks it.
- `tests/lazy-panel-loading.test.ts` (PortalManager lazy; `openPortalSettings` strings); `tests/app-integration-wiring.test.tsx:18`
  (DeviceBackupPanel lazy string).
- `tests/onboarding-entry-policy.test.ts` (mode names `first_cli`, `one_click`, `pair_device`).
- `tests/command-palette-model.test.ts` (`'app-settings'`); `tests/feature-copy-language.test.ts` (CopyShape).
- `tests/onboarding-infrastructure.test.ts:132,187-191,260,291` (「전체 설치·연결 현황판」, public guide text "도구 및 설정 → 내 기기와 연결",
  no `href="/setup"`, `onboarding-tailscale-optional`, `onboarding-device-connection-status`).
- `/setup` removal: `guide-deployment.test.ts:14`, `remote-control-internet-hosting.test.ts:36`, `vite-dependency-scan.test.ts:24`,
  `ui-zoom.test.ts:149`, `community-trust-anchor.test.ts:181`.

**6.2 Role/name selectors in UI tests** [V]
- 「앱 데이터 저장소·기기 동기화 설정」 exact: `projects-tab-ui.e2e.mjs:420`, `mac-setup-ui.mjs:62`; `app-data-connection`:
  `appearance-settings-ui.mjs:407`. Dialog name 「초기 설정」 + 「건너뛰기」: `projects-tab-ui.e2e.mjs:421-425`.
- Heading 「내 기기와 연결」: `onboarding-first-project-app-ui.mjs:233-234`; `[data-help-key="btn-setup-wizard"]` same file.
- `[data-help-key="btn-settings"]`: `projects-tab-ui.e2e.mjs:1531-1557`, `windows-e2e.spec.ts:458`.
- 「두 번째·추가 기기 연결」 (also `aria-label` `SetupWizard.tsx:2760`): `platform-cli-setup.test.ts`, click-sweep; 「다른 PC 연결 정보
  만들기」: `desktop-device-pairing.test.ts`; 「+ 연결 정보 만들기」: `e2e/onboarding-2nd-handoff.spec.ts`; 「Mac·Windows 연결」:
  `desktop-device-pairing.test.ts`, `helpdesk-ui.mjs`; 「기기 백업·이식」: 5 test files; Helpdesk 「여러 기기」/「여러 기기 연결 안내」/
  「아젠투지 클라우드 자동 준비」/「이 계정에 무료 전용 저장소 만들기」: `helpdesk-ui.mjs`; 「클라우드 기기」: `remote-device-revoke-ux.test.ts`;
  `portal-memory-retire-device`: `project-memory-directory.test.ts`; `onboarding-invite-name-clash`: `device-name.test.ts`.
- Untested today (safe to change, but add coverage): `onboarding-existing-device`, `rooms-add-device`, 「기존 Supabase CLI 빠른 연결」,
  「터미널 도구 가이드」, `btn-memory-settings`, `btn-portal-settings`, `settings-service-role-key`, `voc-admin-settings`.

**6.3 Click-sweep** [V] — `tests/click-sweep/desktop.json` (web fixture surface `desktop`, 517 elements) has 51 elements in touched
surfaces: App Settings data tab 3, `dialog(초기 설정)` 11 + infrastructure center 23 (29 distinct), tools 「프로젝트 데이터」 13, PortalManager
`dialog(설정)` / 「Supabase / 기기 설정」 6, memory needs-connection 1 — 51 distinct (substring match on key, `via` and name). Per `docs/click-sweep-targets.md:37,63,88`, regenerate only with an explicit
`sweep run --surface desktop --update`; the `native-app` surface is manual (`report` exits 3).

**6.4 Seven-language copy** [V] — `CopyShape<T>` (`i18n.ts:1985`, memory note `09-3.md` "새 기능 문구 묶음은 CopyShape로 7개 언어").
Existing keys to change × 7 languages: `appDataStorage`, `appDataStorageHelp`, `appDataInviteHelp`, `openAppDataStorage`,
`appDataContinueHelp` (`i18n.ts:263-267` and the en/ja/zh-CN/es/fr/de blocks), `APP_SETTINGS_COPY.data` (「데이터 동기화」),
`deviceConnections`/`deviceConnectionsHelp` (`:234-235`), `WORKSPACE_TOOLS_COPY.data/dataHint` (`:38`). The hub's new copy must be a
`Record<Lang,CopyShape<typeof ko>>` block; do **not** inherit the Korean-only literals of SetupWizard / OnboardingInfrastructureCenter
/ PortalManager / HelpdeskPanel (source-grep tests that pin Korean text must switch to `t(lang,key)` + catalog check, per `09-3.md`).

**6.5 Guides and docs** [V]
- Guide mode `src/guide/guideContent.ts`: keys `btn-setup-wizard` (`:134`), `btn-settings` (`:126`), `btn-memory-settings` (`:43`),
  `btn-supabase-push/pull` (`:113-121`), `btn-history` (`:122`), `btn-portal-*` (`:85-112`) — Korean-only.
- Helpdesk: `helpdeskKnowledge.ts:14` (「내 기기와 연결에서 …」), `:36` (`action:'setup',label:'내 기기와 연결'`), `:49` (devices →
  Tailscale); `helpdeskDevGuides.ts:87-88` (`action: 'setup'`, 「Supabase 동기화 설정 열기」). No guide mentions 기기 백업·이식 today.
- Public guide `src/onboarding-guide-main.tsx` ("도구 및 설정 → 내 기기와 연결", pinned by test).
- User docs: `README.md:99,101,109,110,255,263,687,692,718,822`; `docs/user-guide/GUIDE.md:79,250,265,277`;
  `HELPDESK.md:168`; `MAC-INSTALL.md:19,22`; dev docs `docs/claude/ui-ux.md:434-437`, `docs/claude/supabase-sync.md:90`,
  `docs/user-guide/feature-inventory.md:34,446`, `guide-structure.md:168`. README already disagrees with itself: 「기기 연결 →
  클라우드·서버」 (`:110`, GUIDE `:277`) vs 「기기 관리 → 클라우드·서버」 (`:822`, the actual portal label).

---

## 7. Bundle / performance (Deliverable 5)

Method: static-import closure computed by a read-only Python script over `src/` (relative value imports and `export … from`;
`import type` skipped; dynamic `import()` treated as a chunk boundary). "Exclusive" = files reachable from the module but not from
`main.tsx` + `App.tsx` without it. Sizes are **source** bytes in KiB (÷1024) [V]. Minified chunk sizes and timings are [H] until a
`vite build` / Tart measurement. The App static closure is 566 files, 6,491 KiB of source [V].

| Module | Loaded | Exclusive source closure | Note |
|---|---|---|---|
| `SetupWizard` | lazy (`App.tsx:170`); not in startup [V] | 46 files, 792 KiB | **24 SQL modules, 449 KiB (57%)**, pulled in by `SetupWizard.tsx:14` `import { SCHEMA_TABLE_COUNT, migrationSqlForAllowedEmails, portalSqlForAllowedEmails } from './schemaSql';` [V]. String literals do not minify, so the SQL share of the minified chunk is likely higher [H]. |
| `HelpdeskPanel` | **eager** (`App.tsx:13` `import {HelpdeskPanel} from './HelpdeskPanel';`) [V] | 37 files, 593 KiB (9% of the App closure) | Path `App → HelpdeskPanel → HelpdeskBrowserAssist → OwnedWorkroomBrowser` [V]. `OwnedWorkroomBrowser` (64 KiB) + 18 more `workroomBrowser*` modules = 19 files, 382 KiB, all reachable only through HelpdeskPanel [V]. This defeats the dynamic import at `App.tsx:2828` `const {browserSessionHeld} = await import('./OwnedWorkroomBrowser');` [V]. `helpdeskDevGuides.ts` (85 KiB) stays either way: `App.tsx` imports `helpdeskKnowledge`, which imports it [V]. |
| `AppearanceSettings` | eager | 8 files, 58 KiB | Not worth changing. |
| `PortalManager` | lazy + idle preload (`App.tsx:173-180`, `:2712`) | 32 files, 629 KiB | 「연결 설정」 mounts the whole PortalManager to show one modal (`App.tsx:16046-16052`); a small connection component in the hub avoids that mount [H: time]. Must stay lazy (MUST). |
| `PortalMemoryDirectory` (+RemoteDeviceManager) | lazy + idle preload | 28 files, 425 KiB | — |
| `DeviceBackupPanel` | lazy (`App.tsx:187`) | 11 files, 164 KiB | fine |
| `setup-main.tsx` → SetupWizard | portal build only (`vite.portal.config.ts:47` `setup: 'setup.html'`) | — | Not a desktop build input; `vite.config.ts:22` lists `setup.html` only in the dev dependency-scan `entries` (pinned by `tests/vite-dependency-scan.test.ts:24`) [V]. |

Recommendations (impact [H] until measured):
1. Make `HelpdeskPanel` lazy like `DeviceBackupPanel` (it opens on demand; first run can `preload()`). That moves ≈593 KiB of source
   out of the App chunk on every start. Pin it with a `lazy-panel-loading.test.ts` assertion.
2. The hub chunk must not import `schemaSql`. Automated provisioning already builds its SQL in the sidecar
   (`onboardingCloudHost.ts:6` imports `migrationSqlForAllowedEmails`; used at `:107`) [V]; the 고급 manual-SQL screen can
   `import('./schemaSql')` on demand. `schemaSql.ts` stays the only DDL source (MUST).
3. Opening the hub = one `/api/onboarding/status` read; defer `/api/onboarding/tools`, MacSetupPanel and PlatformCliSettings reads
   to 고급.
4. Deleting dead code (SetupGuide 229 lines, OneClick 547, direct env modes) only shrinks lazy chunks; no startup effect
   [V: none of them is in the App static closure].

Measurement plan: `vite build` before/after → `ls -l dist/assets/{App,SetupWizard,HelpdeskPanel}-*.js`; Tart: cold start to first
valid screen (≥20 runs, p50/p95/max, gate ≤2.5 s), click→hub paint (≥20 samples, gate p95 ≤200 ms), request count on hub open.

---

## 8. Looks fine (do not spend effort) — VERIFIED

- Identity guards: `onboardingEntryPolicy.ts:10-53` (no first-run writer on registered/pending/unknown; completion re-check), with
  `tests/onboarding-entry-policy.test.ts`.
- Additional device never reuses another PC's ID; pending ID kept across retries (`SetupWizard.tsx:1168-1170`); invite carries only
  URL + publishable key + suggested name (`onboardingHandoff.ts:38-56`); v3 marks `freshDeviceRequired`.
- Name clashes warn and never merge (`SetupWizard.tsx:1476-1480`, `portal-main.tsx:1250-1253`, twin label `:1337`) — matches the
  device-name MUST.
- Automated provisioning: explicit consent, request ID, `cloud-continue` with the same job, "새로 만들지 말고 같은 준비 결과부터 확인하세요"
  (`OnboardingCloudPanel.tsx:28-30`) — matches "no automatic re-send".
- Lazy loading of SetupWizard, PortalManager, DeviceBackupPanel, with source tests.
- App Settings tabs: roving tabindex, panels mounted on first visit (`AppearanceSettings.tsx:160-176`, `:227-247`).
- Transplant gate shown honestly when closed (`DeviceBackupPanel.tsx:253`).
- Helpdesk 「여러 기기」 is read-only for Tailscale and keeps request IDs for its one write (`HelpdeskDevicesSetup.tsx:39-41`, `:66-83`).
- `OnboardingAppDataSection` copy exists in all 7 languages (`i18n.ts:263-267`, `533-537`, …).

---

## 9. Open product questions for the owner

1. May the wizard start page (rail + 3 cards + project-start block) be removed in favor of the hub, with the project-start block moving
   to the empty project list? (affects first run on Windows/web)
2. Delete the Vercel `/setup` page? (public guide already avoids it; 5 tests reference it)
3. Keep the manual SQL (`first`) and CLI (`first_cli`) first-device paths under 「고급」, or delete one/both?
4. After a Tart run confirms F5, delete OneClickWizard?
5. Delete 「다른 기기 데이터 보기」 (code: "desktop legacy browsing") and 「새 기기 등록 링크 복사」?
6. Should bookmark Push/Pull stay in the bookmark header, or move to the hub's 고급 with project Push/Pull?
7. Move 「공개 VOC 수집 관리」 to 문제 해결·고급 도구 and show it only to the operator?
8. Name: 「기기·동기화」 vs 「내 기기」 vs 「기기 연결」; live in App Settings (proposed) or as its own sidebar item?
9. Invite transport: keep copy/paste JSON, or add a QR / short code (a community join-ticket mechanism already exists in the schema)?
10. Should 「기기 옮기기」 end with retiring the old PC from sync lists (with confirmation, archive → remote delete → local delete)?
11. Should automated provisioning be offered on Windows (sidecar route has no platform check; UI/bridge unverified)?
12. Tart capacity: journeys J2/J3 need two macOS VMs at once; with 47 GiB free, is one base image + APFS clone, deleted after the run,
    acceptable?
