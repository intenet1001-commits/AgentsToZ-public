# L2 — Adding a 2nd/3rd desktop (Mac or Windows) to an existing AgentsToZ sync setup

Snapshot: `origin/main` @ `b0158ceea759740b389b070f590560e33df921e6` (read-only export `src-origin-main/`).
Method: code reading + read-only `git log` on the real repo. Nothing was run against the app, Supabase,
GitHub or Vercel, and no build or test was executed. Tags: **[V]** = VERIFIED (I read the line or ran the read-only
command). **[H]** = HYPOTHESIS (inferred, needs a Tart or 2호 measurement). Paths are relative to `src-origin-main/`.

---

## 0. One-paragraph answer

Adding a desktop is **safe but not simple**. The invite is clean: URL, publishable/anon key and a suggested name. It
carries no old device ID, no service_role and no token. Retrying an interrupted registration reuses one UUID. After
that the path breaks down for an AI novice.

- **A terminal is required.** The new machine needs a Supabase CLI installed from a terminal plus a manual
  `supabase login`. The wizard skips the package-manager step (Homebrew/scoop) and shows macOS commands by default
  even on Windows. The first-device wizard already has an in-app Supabase sign-in, but the additional-device wizard
  never received it.
- **The invite is moved by hand.** It is a ~350-character JSON string copied to the clipboard. There is no QR code
  and no short code.
- **The new desktop starts empty.** It gets the shared bookmarks only. Other devices' ~99 projects appear only after
  a hidden 「고급 설정 → 기기 조회」 step and a manual Pull. Each project then needs a folder path re-entered by hand,
  and the folder button in that dialog probably does nothing in the packaged app. Imported projects are never uploaded
  as the new device's own.
- **Several novice entry points lead to the wrong flow.** These are the Mac Helpdesk, the Helpdesk 「여러 Mac·Windows
  연결」 entry and the Settings → Data button on a fresh device. They send the person into creating a **second** cloud
  or into Tailscale, not into "join".
- **Nothing tests the journey end to end.** The only E2E spec has been dead since ~2026-09-11.

---

## 1. Journey / coverage map

### 1A. Old (registered) device — create the invite

| # | Screen / action | Clicks | Decision | Notes / failure | Evidence |
|---|---|---|---|---|---|
| 1 | Open App Settings (gear) → **데이터** tab | 2 | – | The card text promises 「프로젝트 목록·설정·장기기억을 다른 기기와 동기화」. With per-device isolation that is not what a new device gets (finding F3). | [V] `src/i18n.ts:263-266`, `src/OnboardingAppDataSection.tsx` |
| 2 | 「앱 데이터 저장소·기기 동기화 설정」 | 1 | – | Opens SetupWizard on **infrastructure** (설치·연결 현황판), a heavy tool-status page. There is no deep link to `pair_device`; `initialPage` only allows `choose\|infrastructure\|portal`. | [V] `src/App.tsx:15932`, `src/SetupWizard.tsx:49`, `:2864-2871` |
| 3 | Left rail 「4 다른 PC 연결 정보 만들기」 (≥768 px), or the 「앱 데이터 저장소…」 card → 기존 환경 이어쓰기 → 「다른 PC 연결 정보 만들기」 | 1–2 | which button | The rail is hidden on narrow windows (`md:flex`). | [V] `src/SetupWizard.tsx:2628-2634`, `:2653`, `:2861`, `:2867` |
| 4 | 「다른 PC 연결 정보 만들기」: wait for the local config read (no network) | 0 | – | Allowed only when this device has a confirmed ID and a Supabase URL/key. A device that is still pending cannot issue invites. | [V] `:1447-1472`, `:1482-1484` |
| 5 | Type the new PC's name → 「연결 정보 복사」 (Enter also works) | 1 + typing | name | The clash warning compares **only against this device's own name**, not the other registered devices (the portal compares all of them). | [V] `:1476`, `:1535-1538` vs `src/portal-main.tsx:1250-1252` |
| 6 | Clipboard write. On failure a manual-copy textarea appears. | 0 | – | Good fallback. | [V] `:1490-1492`, `:1550-1552`, `src/onboardingClipboard.ts` |

Total on the old device: **5–7 clicks, 1 text entry, about 1–2 min** [H for time]. The old device does not need to
stay on afterwards: the invite is static and the join talks only to Supabase [V by flow].

Alternative: the deployed web portal 「Mac·Windows·AWS 기기 관리」 → 「+ 연결 정보 만들기」 → name → copy. It needs a
Google login to the portal, its clipboard write has **no manual-copy fallback**, and a clash prompts `window.confirm`.
[V] `src/portal-main.tsx:1277-1296`, `:1348-1375`, `:1915`

### 1B. Transfer

- Format: one-line JSON `{"v":3,"type":"portmgr-device-invite","url":…,"key":…,"deviceName":…}` [V]
  `src/onboardingHandoff.ts:49-55`. Roughly 330–360 characters with a legacy anon JWT [H: JWT length].
- Transport: **clipboard only.** There is no QR code, file, link or short code. The only producers are SetupWizard and
  portal-main [V]: grep shows `createDesktopDeviceInvite` used at `SetupWizard.tsx:1485` and `portal-main.tsx:1282`
  only. The UI never tells a novice *how* to get text from one PC to another. Mac→Mac Universal Clipboard may work
  [H]; Mac→Windows needs a messenger or email to self.
- Expiry: none. That is acceptable, because the invite is **not a credential**. A desktop never uses the anon key
  for data access: the sidecar proxy injects service_role. [V] `src/lib/supabaseClient.ts:69-87`
  (`clientKey = proxy ? LOCAL_PROXY_PUBLIC_KEY : key`). Admin authority comes from the new PC's own Supabase CLI
  login. [V] `api-server.ts:26941`

### 1C. New device — install, join, register

Before the wizard opens, the first-run surface already differs by OS. On a **Mac the first screen is the
Helpdesk**; on Windows it is the SetupWizard. [V] `src/App.tsx:4283-4293`

| # | Screen / action | Clicks | Decision | External sign-in / install | Jargon | Failure | Evidence |
|---|---|---|---|---|---|---|---|
| 0 | Install the app (DMG / NSIS) | – | – | Gatekeeper / SmartScreen [H] | – | Windows `certificateThumbprint: null` → SmartScreen warning likely [H] | `src-tauri/tauri.conf.json` [V] |
| 1 | SetupWizard choose screen: diagnosis banner, then 3 cards. Card 1 「로컬로 바로 시작」 carries the **권장** badge. | 1 | **first or additional?** | – | 기기 신원 | A novice may pick 「권장」 or 「첫 기기」 and create a second cloud (F2) | [V] `src/SetupWizard.tsx:2710-2769` |
| 2 | Step 1/3 「보안 준비」: OS toggle **defaults to macOS on every machine**. Shows `brew install supabase/tap/supabase` or a scoop command (**without the scoop bootstrap**) and `supabase login`. 「다음」 is always enabled and nothing is checked here. | 1–2 | OS | **Terminal + Homebrew/scoop + Supabase CLI install + browser sign-in to supabase.com** (often via GitHub OAuth + 2FA) **+ verification code in the terminal** [H: code step per memory note] | CLI, brew, scoop, PowerShell, 토큰 | No Homebrew on a fresh Mac; `scoop` not recognized on a fresh Windows; Windows users copy the macOS command | [V] `:1154`, `:1255-1267`, `:1410`; scoop bootstrap present elsewhere `:607-614`, `src/onboardingInfrastructure.ts:138`; memory note `.agent-memory/notes/14-contested-entries-4-1.md:33` |
| 3 | Step 2/3 「연결 정보 확인」: 「클립보드에서 붙여넣기」 → parse → auto connection test | 1 (+1 paste callout/permission [H]) | – | – | Supabase URL + Anon Key, RLS 보호 | `navigator.clipboard.readText()` with no paste-box fallback. On a permission refusal the message says "copy again from the old PC" (wrong advice). The "CLI 자동 가져오기" card underneath probably shows an error in the packaged app (relative `fetch('/api/…')`). | [V] `:1188-1217`, `:1191`, `:1215`, `:1315`, `:204`; [H] runtime effect |
| 4 | 「다음」 (requires `testResult==='ok'`). Any 401/403 counts as "RLS OK", so a revoked or invalid key also passes. | 1 | – | – | – | Invalid keys go undetected | [V] `:1176-1185`, `src/lib/supabaseClient.ts:103-112` |
| 5 | Step 3/3 「이 기기 등록」: name (pre-filled from the invite if empty) or one of 6 chips. A second OS toggle appears just to switch the chips. | 0–1 | name | – | 새 기기 ID | No clash check against other devices; name not trimmed or validated | [V] `:1370-1391`, `:1424` |
| 6 | 「Supabase CLI에서 자동 연결」 → sidecar runs `supabase projects api-keys --project-ref <ref>`, writes service_role to a 0600 file and returns no key | 1 | – | Uses the global CLI login of whichever account is signed in | 로컬 관리자 연결, 0600, service_role | CLI missing → "…키를 직접 붙여넣으세요", **but this wizard offers no paste field**. Wrong account → 「이 계정으로는 프로젝트 키를 조회할 수 없습니다」 without naming the right account. | [V] `:1219-1232`, `:1398-1406`, `api-server.ts:26915-26973`, `:26936`, `src/supabaseServiceKeyCli.ts:57-66` |
| 7 | 「완료 및 동기화」 → `portal.json` saved with `pendingDeviceRegistration:true` → `portmgr_devices` upsert through the sidecar proxy (same UUID on retry) → `pending:false` | 1 | – | – | – | Upsert failure → error and a manual retry with the same UUID (good). The upsert stamps `last_push_at=now` with 0 projects. | [V] `src/App.tsx:17215-17268`, `:17257` |
| 8 | Toast 「설정 완료! 새 기기로 동기화를 시작합니다.」 → lands on the **북마크** tab | 0 | – | – | – | Auto-upload stays 「대기 · Supabase와 이 기기를 설정해 주세요」 until the app restarts: the startup Pull is not re-run | [V] `:17287-17289`; gate `:6985-6990`, `:7042-7074`, `:7655-7658` (no `setStartupPullRun` after completion); [H] runtime |

New device total, best case (CLI already installed and logged in): **6–9 clicks, 3–4 decisions, 2–3 min** [H].
Novice on a fresh machine: **+2–4 terminal commands, 1 browser sign-in, 1 verification code, 15–35 min** [H, §5].

### 1D. First sync — what actually arrives

| Data | Arrives automatically? | How | Evidence |
|---|---|---|---|
| Shared web bookmarks + categories (`__shared__`) | **Yes**, when the bookmarks tab mounts with an empty local list | `pullFromSupabase({skipConfirm:true})` reads `device_id in (own, '__shared__')` | [V] `src/PortalManager.tsx:1212-1218`, `:1762-1770` |
| Other devices' projects (`portmgr_ports`) | **No** | The startup Pull filters `device_id = own UUID`, so a new UUID gets 0 rows | [V] `src/App.tsx:6841-6843` |
| Workspace roots | No (own only). A manual same-device Pull with zero own roots falls back to **all devices' roots** (contradicts isolation) | — | [V] `:6920-6940`, `:8930-8936`, `src/workroomProjects.ts:48-54` |
| Long-term memory | No. `.agent-memory/` is gitignored, so memory must be re-linked per project (`/api/project-memory/init` accepts a pasted `memoryId`) | — | [V] `.gitignore:60`, `api-server.ts` `/api/project-memory/init` handler; [H] per-project effort |
| OPS profile | No. A boot-time `prepare()` with no registered AgentsToZ source checkout and no OPS folder creates a **new app-data OPS profile with random IDs**. A 「다른 Mac에서 사용 중인 아젠투지(OPS)」 notice later offers a GitHub-based restore. | — | [V] `api-server.ts:35394-35402`, `control-profile-server.ts:43-61`, `src/controlProfileStore.ts:176-193`, `src/App.tsx:17128-17150`; [H] divergence in practice |
| Settings, AI logins (Claude/Codex), gh/GitHub, API keys (Tavily/Jev/voice/KAT) | No. Re-do by hand. The key-backup file import is **Mac Touch ID only**, so Windows retypes the keys. | — | [V] `docs/claude/project-lifecycle.md:289-298` |
| Community seat / device identity keys | No (per device; seat writes are Mac Touch ID only per the brief) | — | brief §4; [H] Windows impact |

### 1E. Getting other devices' projects (manual, hidden)

1. 장기기억 tab → 「연결 설정」 (or 도구 및 설정 → 프로젝트 데이터 → 연결 설정) → **「고급 설정」** disclosure → 「기기 조회」.
   The dropdown labels can be derived from folder paths, e.g. 「gwanli의 기기」. [V] `src/PortalManager.tsx:407-518`, `:1830-1904`
2. Choose the device → 「⚠ 받기(Pull)하면 선택한 기기 데이터가 적용됩니다」 → 「저장 후 동기화」. **This pulls that device's
   bookmarks, not its projects.** [V] `:2269-2279`, `:1761`
3. 프로젝트 tab → Pull. `viewingDeviceId` triggers `mergePortsFromOtherDevice`: name match, new IDs, **paths
   cleared**. [V] `src/App.tsx:8779-8780`, `:1968-2028`
4. Modal 「경로 설정 필요 — N개 프로젝트」: one text box per project (placeholder `/Users/me/...` even on Windows) plus a
   folder button that calls `fetch('/api/pick-folder')` **without the `isTauri()` branch every other picker uses**, and
   swallows errors. No auto-match by Git remote or by folder name, no bulk clone. [V] `:16180-16243`, `:16204`,
   `:16210-16213`; Tauri pickers `:9923-9926`, `:9940-9945`; [H] no-op in the packaged app
5. If the person tries a normal Pull first, they get the toast 「기기 ID(1a2b3c4d…)로 저장된 포트가 없습니다. 다른 기기(…)
   …「도구 및 설정 → 프로젝트 데이터 → 연결 설정 → 기기 조회」…」, which shows raw UUID prefixes. [V] `:8787-8798`
6. Imported clones keep `sourceDeviceId = <other device>`, so every push filter excludes them. The new device never
   uploads them as its own, even after a path is set. They are also hidden from the Helpdesk local projects and
   MemoryTesterUpgrade lists. [V] `:2003` (spread of `r`), `:8827`, `:7685`, `:9258`, `:16154`, `:17168`; [H] whether
   this is intended

---

## 2. Findings, ordered by user impact

### P0-1 · Joining hard-requires a terminal-installed Supabase CLI. The prerequisites are missing and the OS default is wrong. The in-app sign-in from the first-device wizard was never ported here.

- **Where:**
  - `src/SetupWizard.tsx:1154` `const [os, setOs] = useState<OS>('mac');` (the detected OS from `:2577-2581` is not passed in at `:2875`)
  - `:1262` `code="brew install supabase/tap/supabase"`
  - `:1264` ``code={`scoop bucket add supabase …\nscoop install supabase`}``: no `irm get.scoop.sh`, which **is** present in `:607-614` and `src/onboardingInfrastructure.ts:138`
  - `:1266` `code="supabase login"`
  - `:1224` `await configureLocalAdminFromCli(supabaseUrl);`: no `accountId`, so the in-app Supabase account picker that
    `FirstSetupWizard` has had since 2026-10-18 (`:1035`, commit `b0fb3f98f`) is absent
  - `:1429` `canComplete={… && localAdminReady}`
  - The Windows 「필요한 것 모두 설치」 installs only Codex + GitHub CLI [V] `src/onboardingInstallAllPlan.ts:22-24`
  - The error text 「…키를 직접 붙여넣으세요」 (`api-server.ts:26936`, `:26959`) points to a field this wizard does not have
- **User impact:** an AI novice on a fresh Windows PC (the owner's planned purchase) sees macOS commands. If they
  switch to Windows, they hit `scoop: not recognized`. On a fresh Mac, `brew: command not found` (installing Homebrew
  needs the Xcode CLT and an admin password). Then comes a terminal login with a verification code. The wizard cannot
  be completed without all of this: a journey blocker. [V code; H runtime]
- **Design change:** replace step 1 「보안 준비」 with the same in-app 「Supabase 관리 계정」 picker and login panel used by
  the first device (`SupabaseSetupAccountPicker` → `PlatformCliSettings purpose="app-sync-account"`). Pass `accountId`
  to `configureLocalAdminFromCli`. Default the OS from `detectedOs`. Then remove the code blocks, or keep them behind
  「터미널로 직접」. Longer term, bundle the Supabase CLI as a sidecar resource so no package manager is needed (owner
  question Q3).
- **Risk / principles:** service_role stays in the sidecar (unchanged). Credentials are typed only in official
  browser pages. No change to RLS or DDL.
- **Metric (Tart fresh macOS VM without Homebrew; Windows on 2호):** terminal commands needed = **0**; join completed
  ≤ **10 min** and ≤ **10 clicks** in 3/3 attended runs; ≥29/30 automated runs of the wizard with a stubbed account API.
- **Effort:** M. **[V]** code, **[H]** timings.

### P1-1 · Novice entry points send a new device into creating a second cloud instead of joining

- **Where:**
  - Mac first run opens the Helpdesk (`src/App.tsx:4291`).
  - Its Supabase step shows `OnboardingCloudPanel` 「이 계정에 무료 전용 저장소 만들기」 (`src/OnboardingCloudPanel.tsx:41-42`,
    `src/ServiceAccountOnboarding.tsx:39`). The only guard is "this Mac is already configured"
    (`src/onboardingCloudHost.ts:68` `if(d.job||this.effects.configured())throw Error('…추가 기기는 기존 저장소에 연결하세요.')`).
    There is no check for an existing `AgentsToZ-*` project in the signed-in account.
  - Settings → Data on a **fresh** device: the card text says "use the other PC's invite"
    (`src/i18n.ts:265`), but its button `onOpen` → `onOpenDeviceSetup` → `setMode(… : 'first')`
    (`src/SetupWizard.tsx:2867`), which is the **first-device** wizard.
- **User impact:** the person ends up with two clouds. The new Mac's projects and memories go to a different DB;
  the phone and the old PCs never see them; undoing it is manual. [V code; H outcome]
- **Design change:** at the cloud step, list the account's projects. If an `AgentsToZ-*` project exists, or one with
  `portmgr_devices` (probed in the sidecar), default to 「기존 저장소에 이 기기 추가」 and run the additional
  registration (new UUID). Creating a new store becomes the secondary action. Route the fresh-device Data button to
  `additional` when the person answers "already used on another PC".
- **Risk:** account project listing is read-only. Never create while the result is unknown (already honored).
- **Metric:** on a Tart VM signed into an account that already has an AgentsToZ project → **0** new Supabase projects
  created, and the join completes (3/3).
- **Effort:** M. **[V]/[H]** as noted.

### P1-2 · The new desktop starts with 0 projects. Import is hidden, and imported projects never become the device's own.

- **Where:**
  - `src/App.tsx:6842` `if (portalData.deviceId) portsQuery = portsQuery.eq('device_id', portalData.deviceId);`
  - The only import UI is the 「고급 설정 → 다른 기기 데이터 보기」 disclosure (`src/PortalManager.tsx:458-512`).
  - `mergePortsFromOtherDevice` keeps `...r` (with `sourceDeviceId` of the other device) (`src/App.tsx:2002-2021`).
  - Push filter `p => !p.sourceDeviceId || p.sourceDeviceId === deviceId` (`:7685`, `:9258`).
  - Copy promises otherwise: 「프로젝트 목록·설정·장기기억을 다른 기기와 동기화」 (`src/i18n.ts:264`), 「프로젝트 목록은 오지만」
    (`src/onboarding-guide-main.tsx:546`), and the user guide tells the new PC to *clone the GitHub repo and run from
    source* (`docs/user-guide/GUIDE.md:264`).
- **User impact:** the novice expects their ~99 projects and sees an empty list. Finding them needs 8–9 clicks
  through 「고급 설정」 and 「기기 조회」 with UUID-flavoured toasts. Afterwards, phones and other devices still show the
  new device with 0 projects. [V code; H intent]
- **Design change:** after registration, show one screen: 「다른 기기의 프로젝트 가져오기 (선택)」 with device names from
  `portmgr_devices`, project counts and a per-project checklist. Import as **this device's own rows** (new IDs, own
  `device_id`, `sourcePort*` kept for lineage). This needs an owner decision (Q1). Fix the copy in i18n, the guide and
  GUIDE.md.
- **Risk:** per-device isolation stays the default (import is opt-in and copies, never merges by name blindly). The
  name-based match in `mergePortsFromOtherDevice` should prefer the canonical GitHub key (`portCrossDeviceIdentity`
  already does lineage checks).
- **Metric:** from "registration done" to "N projects listed": ≤3 clicks, no 「고급 설정」; after a path is set and a
  push, the source count equals the new device's `portmgr_ports` count.
- **Effort:** M–L.

### P1-3 · Folder re-mapping is per project and manual, and its folder button probably fails in the packaged app

- **Where:**
  - `src/App.tsx:16210` `const res = await fetch('/api/pick-folder');` with `catch {}` and no `isTauri()` branch
    (compare `:9923-9926`, which uses `@tauri-apps/plugin-dialog`)
  - `:16204` `placeholder="/Users/me/..."`
  - `:8957` `merged.filter(p => !p.folderPath && !p.commandPath && !p.terminalCommand)`
  - No bulk clone, no matching by Git remote or folder name
- **User impact:** about 99 rows to fill by hand. The button silently does nothing [H], so paths must be typed, and
  Windows users see a Mac placeholder.
- **Design change:** add a 「프로젝트 폴더가 모여 있는 곳 선택」 step: pick one parent folder, then auto-match child Git
  repos by canonical remote URL, then by folder name. Show the matched/unmatched counts. Offer 「GitHub에서 한꺼번에
  받기」 (a queue, one request ID per clone, no auto re-send on an unknown result). Fix the picker with the Tauri dialog.
- **Metric:** 99-project fixture → ≥80 % auto-matched; folder button opens the native dialog 3/3 (Tart packaged);
  attended time ≤20 min for 99 projects.
- **Effort:** M. **[V]** code, **[H]** runtime.

### P1-4 · Auto-upload does not start after joining until the app restarts

- **Where:**
  - `src/App.tsx:6985-6990`: the gate is set only by the startup load
  - `:7053-7058`: re-runs only for 「자동 업로드 중단 · 네트워크…/로컬 API…」 (`src/portAutoUploadStatus.ts:93-96`)
  - `:7655-7657` `if (!autoPushInitialPullTarget.current || …) throw new Error('PORT_AUTO_UPLOAD_PULL_REQUIRED');`
  - The onComplete handler (`:17215-17294`) never calls `setStartupPullRun`
- **User impact:** the toast says 「동기화를 시작합니다」, but projects added right after joining are not uploaded; the
  chip still says 「Supabase와 이 기기를 설정해 주세요」. [V code; H runtime]
- **Design change:** call `setStartupPullRun(r => r + 1)` after a confirmed registration, which reuses the normal
  guarded Pull. This is not a re-send of an unknown request.
- **Metric:** chip shows 「켜짐」 ≤10 s after completion; a project added afterwards appears in `portmgr_ports` within
  ~3 s of the debounce (Tart, 3/3).
- **Effort:** S.

### P1-5 · Paste depends on `navigator.clipboard.readText()` alone; the error advice is wrong

- **Where:**
  - `src/SetupWizard.tsx:1191` `const raw = await navigator.clipboard.readText();`
  - `:1215` 「…다시 복사하세요」 for every error, permission refusals included
  - The code itself notes the OS paste popup (`:2583`)
  - The E2E grants `clipboard-read` (`tests/e2e/onboarding-2nd-handoff.spec.ts:54`), so it never exercises a WebView
- **User impact:** the single main entry may show a WebKit "Paste" callout or a WebView2 permission prompt. If it is
  missed, the person is told to copy again. [H]
- **Design change:** add a visible textarea 「여기에 붙여넣기 (⌘V / Ctrl+V)」 that parses on the `paste` event (no
  permission needed); keep the button as a shortcut. Map `NotAllowedError` to 「붙여넣기 허용을 누르거나 아래 칸에 붙여넣으세요」.
- **Metric:** paste succeeds 3/3 on Tart macOS (packaged) and 3/3 on 2호 Windows with zero permission dialogs.
- **Effort:** S.

### P1-6 · 「여러 Mac·Windows 연결」 means Tailscale, not joining sync

- **Where:**
  - Helpdesk greeting button 「여러 Mac·Windows 연결」 → `stage 'devices'` → `HelpdeskDevicesSetup` (Tailscale + a
    community test message only) (`src/HelpdeskPanel.tsx:280`, `:240`; `src/HelpdeskDevicesSetup.tsx:86-137`)
  - On Windows the infrastructure center shows 「여러 기기 연결 · Tailscale (선택)」
    (`src/OnboardingInfrastructureCenter.tsx:238-243`)
  - The knowledge entry also equates "multiple devices" with Tailscale (`src/helpdeskKnowledge.ts:49`)
  - grep finds no 연결 정보 / 추가 기기 / 동기화 in the Helpdesk device files [V]
- **User impact:** the most natural novice button leads to a VPN sign-up (Google/MS/GitHub/Apple) and a macOS VPN
  approval, and never to the join. [V]
- **Design change:** make the first item of that stage 「이 기기를 기존 동기화에 추가 / 다른 PC 연결 정보 만들기」 (by
  device stage) and move Tailscale under 「원격 네트워크 (선택)」.
- **Metric:** from the Helpdesk greeting, the join wizard is reachable in ≤2 clicks.
- **Effort:** S.

### P1-7 · The join journey has no living automated coverage

- **Where:**
  - `tests/e2e/onboarding-2nd-handoff.spec.ts:67`, `:99`: wait for heading 「어떤 상황인가요」, removed from
    `src/SetupWizard.tsx` by `8f4957a77` (2026-09-11) [V via `git log -S`]
  - `:62` `key: 'eyJhbG...test.sig'` fails `isPublicSupabaseClientKey` (5 dot-parts)
  - `:105` expects `p.text-red-400` (the current class is `text-[var(--danger)]`)
  - `:131` selector `button[title*="Mac·Windows 또는 Ubuntu 기기 연결"]` does not exist in `src/`, so scenario C
    "skips" silently
  - Not referenced by any `package.json` script [V]
  - `tests/desktop-device-pairing.test.ts` only string-matches source text
  - `docs/onboarding-audit.md:21-30` still lists the spec as the verification
- **User impact:** regressions in the join (such as P1-4 and P1-5) are invisible. This misses the project bar
  (≥29/30 automated + 3/3 attended).
- **Design change:** rewrite as a Playwright journey against the packaged-UI build with stubbed `/api/*` and
  Supabase. Add a Tart script: fresh VM → install → join → assert one `portmgr_devices` row, pending false, auto-upload
  on.
- **Metric:** 29/30 green over 30 runs; 3/3 owner-attended on Tart and on 2호.
- **Effort:** M.

### P1-8 · The OPS profile can diverge on each added desktop

- **Where:**
  - Boot `controlProfileHost.prepare()` (`api-server.ts:35394-35402`)
  - `seed()` needs a *registered* AgentsToZ source checkout (`control-profile-server.ts:51-60`)
  - With no seed and no candidates, `prepare` writes an `app-data` binding with `randomUUID()` profile and memory IDs
    (`src/controlProfileStore.ts:176-193`)
  - The code comment records the same orphaning on 2호 (2026-10-05) (`control-profile-server.ts:43-46`)
  - A restore notice exists (`src/App.tsx:17128-17150`, text says 「다른 Mac」 even on Windows)
- **User impact:** a packaged-app desktop with zero projects starts its own "AgentsToZ (OPS)" memory and community
  room. The person must notice and restore via GitHub/gh. [V code; H whether the restore can rebind once an app-data
  binding exists: `:175` throws `CONTROL_PROFILE_ALREADY_BOUND` when projectIds differ]
- **Design change:** defer the boot-time `prepare()` on a device whose identity is pending or unregistered, or whose
  Supabase shows an existing OPS lineage. Offer 「기존 아젠투지 이어받기」 during the join. Owner decision Q6. Cross-lane
  with the OPS lane.
- **Metric:** after joining on Tart, OPS `profileId` equals 1호's, or the UI shows exactly one restore prompt;
  `app-data` profiles created = 0.
- **Effort:** M.

### P2 findings (shorter)

| ID | Where (quoted) | Impact | Change | Metric | Effort | Tag |
|---|---|---|---|---|---|---|
| P2-1 | `src/SetupWizard.tsx:204` `fetch('/api/supabase-cli/status')` (relative; in Tauri this resolves to the asset origin, not 3001; CSP `connect-src 'self'`) | A red 「현재 Supabase 연결 상태를 확인하지 못했습니다」 appears under a successful paste | Drop CliAutoFill from this wizard, or pass `accountId` (terminalLocalRequest) | No error card after paste (Tart) | S | V code / H runtime |
| P2-2 | `:1476` `deviceNameClash(deviceName, [portal.deviceName])`; new-device step has no clash check; `:1424` untrimmed `deviceName`; invite name only `.trim()` (`src/onboardingHandoff.ts:45`) | Two cards named 「회사 Windows」; names with spaces, >40 characters or control characters bypass `validateDeviceName` | Compare against `portmgr_devices` names (warn only, per `src/deviceNameKey.ts`); run `validateDeviceName` on invite and registration | Clash warning shown 3/3 for a duplicate | S | V |
| P2-3 | Resume: the wizard always mounts empty (`:1155-1157`), yet the banner says 「같은 UUID로 연결을 이어갑니다」 (`:2730`) | The person must still have the invite and redo every step | Prefill URL/name from `portal.json` when pending; skip to the local-admin step | Resume ≤3 clicks without the invite | S | V |
| P2-4 | `src/App.tsx:17250` `if (setupKind === 'additional' && isTauri() && finalDeviceId)`: the source-web mode never clears `pendingDeviceRegistration` | "macOS 공개 사용자" told to use source mode (`:1557`) stay 「중단된 등록」 forever and cannot issue invites | Run the same registration through the local-web proxy, or drop source-mode joins | stage = `registered` after a source-mode join | S | V code / H impact |
| P2-5 | `src/lib/supabaseClient.ts:110` `if (status === 401 \|\| status === 403) return true;` | Revoked or invalid anon keys pass 「RLS 보호까지 정상」 | Verify the key with a dedicated probe (e.g. `/rest/v1/` root, or the auth settings endpoint returning 200 for a valid key) before the RLS probe | Invalid-key fixture → fail | S | V code / H API behaviour |
| P2-6 | `src/App.tsx:17257` `last_push_at: new Date().toISOString()` | A new device looks "just synced" with 0 projects (phones use this date) | Send `null` | Row shows "no push yet" | S | V |
| P2-7 | `src/App.tsx:8933-8936`: fallback to **all** devices' `portmgr_workspace_roots`; `isUsableRootPath` accepts any `/…` | Phantom roots from another Mac (different username) | Remove the fallback | 0 foreign roots after Pull | S | V code / H impact |
| P2-8 | `api-server.ts:26962-26967` writes the service_role file at the local-admin step, before `portal.json` changes | Abandoning the wizard on a configured or pending machine leaves URL A + key B (the class of 「Invalid API key」 outage in `docs/claude/supabase-sync.md:11-12`) | Stage the key in a pending file; promote it together with `portal.json` at completion | Abandon test: proxy still works | M | V code / H |
| P2-9 | `src/portal-main.tsx:1287` `await navigator.clipboard.writeText(invite);` with no fallback | The portal copy fails on some browsers | Reuse `writeOnboardingClipboard` + textarea | Copy works 3/3 on iOS Safari | S | V |
| P2-10 | `src/PortalManager.tsx:1840-1894`: 4 full-table reads per 「기기 조회」; the device list is built from ports/roots/items, and names come from folder paths | Historical IDs and 「gwanli의 기기」 labels confuse; risk of the PostgREST 1000-row cap at ~99 projects × several IDs (+ worktrees) | Read `portmgr_devices` (+ aliases) only | ≤1 request; p95 ≤200 ms | S | V code / H scale |
| P2-11 | Windows extras: key-file import is Mac-only (`docs/claude/project-lifecycle.md:298`); OPS notice says 「다른 Mac」 (`src/App.tsx:15909`, `:17133`) | Keys retyped by hand on Windows; copy mismatch | Track as a known gap; fix the copy | – | S | V |

---

## 3. Remove / merge / hide candidates

| Candidate | Evidence | Proposal |
|---|---|---|
| **Merge the clipboard invite into "sign in to your Supabase account in the app"** | Desktop data never uses the anon key (`src/lib/supabaseClient.ts:77`). The ref comes from the URL, and admin rights from the CLI account (`api-server.ts:26925-26941`). The in-app account login already exists (`src/SupabaseSetupAccountPicker.tsx`). | Join = sign in → pick the AgentsToZ project (auto if there is one) → name. Keep the invite only as an optional "which project" hint. Removes the transport step (§1B). |
| Remove `CliAutoFill` and the manual 「Project URL / Anon Key」 fields from the additional wizard (or move them behind 「고급」) | `src/SetupWizard.tsx:1310-1334`; broken in Tauri (P2-1); duplicates paste | Hide |
| Remove the second OS toggle in step 3 | `:1376` (the chips only need the detected OS, `:2577-2581`) | Remove |
| Remove dead `freshDeviceRequired` | Initialized true (`:1164`) and only ever set to `!== false` of a value the parser returns as `true` or `undefined` (`src/onboardingHandoff.ts:101`) | Remove |
| Drop v1/v2 invite parsing, or at least the `deviceId`/`pwHash` extraction | No producer since `01ec96659` (2026-08-23) [V grep]; `src/onboardingHandoff.ts:70-101` returns a `deviceId` nobody may use | Reject with 「예전 형식 — 기존 PC에서 새로 만드세요」 |
| Hide 「🛠 디버그 정보 복사」 | `src/SetupWizard.tsx:1348-1365` | Move into 「문제 해결」 |
| Merge the portal and app invite implementations | Different clash rules and clipboard fallbacks (`src/portal-main.tsx:1250-1296` vs `src/SetupWizard.tsx:1476-1499`) | One shared component/helper |
| Rename and move Helpdesk Tailscale | P1-6 | 「원격 네트워크 (선택)」 |
| Rewrite or delete the stale E2E | P1-7 | Rewrite |
| Remove the workspace-roots cross-device fallback | P2-7 | Remove |
| Stop "source mode" for macOS public additional devices, or fix it | P2-4; `src/SetupWizard.tsx:1557` | Decide (Q2) |

---

## 4. Looks fine (do not spend effort here)

- The invite carries only URL + publishable/anon key + name. `isPublicSupabaseClientKey` rejects service_role and
  secret keys (only `sb_publishable_` or `role:'anon'` HS256 JWTs pass). [V] `src/onboardingHandoff.ts:15-56`;
  `tests/onboarding-handoff.test.ts`
- A new identity is always created and an old ID is never adopted; the wizard ignores a parsed `deviceId`. [V]
  `src/SetupWizard.tsx:1195-1202`, `src/App.tsx:17228-17230`
- Idempotent registration: the same pending UUID is reused, and `pending:false` is written only after the upsert
  returns OK. [V] `src/App.tsx:17237-17267`; `tests/desktop-device-pairing.test.ts:58-67`
- The entry policy keeps an existing identity safe from being overwritten (pure, well tested). [V]
  `src/onboardingEntryPolicy.ts`, `tests/onboarding-entry-policy.test.ts`
- service_role never leaves the sidecar: 0600 file, no key in the response, and the desktop client uses the proxy
  key. [V] `api-server.ts:26962-26969`, `src/lib/supabaseClient.ts:69-87`
- Shared bookmarks and categories auto-arrive on the new device. [V] `src/PortalManager.tsx:1212-1218`
- The old device needs no network to make an invite and need not stay on during the join. [V] `src/SetupWizard.tsx:1449`
- Copy fallback with a manual textarea on the old device. [V] `:1490-1492`, `:1550-1552`
- Name twins are warned about, never merged (portal and rename). [V] `src/deviceName.ts:39-48`, `src/portal-main.tsx:1247-1253`
- The Helpdesk Tailscale code is read-only (no installs or sign-ins on the person's behalf). [V] `src/HelpdeskDevicesSetup.tsx:38-41`

---

## 5. Time-to-usable for the owner's size (~99 projects): HYPOTHESIS with arithmetic

Assumptions [H]: novice; fresh Windows PC (or a Mac without Homebrew); most of the 99 projects have GitHub remotes;
average clone 0.5 min; UI time per clone 1.5 min; typing one path 0.5 min.

**U1 "joined"** (registered, bookmarks in, own new work uploads):

| Step | Minutes |
|---|---|
| Install the app | 3–6 |
| Old-device invite | 1–2 |
| Transfer via messenger | 2–5 |
| CLI prerequisites: Mac CLT+Homebrew 8–20 + `brew install supabase` 1–3 → **9–23**; Windows scoop discovery + policy + install **5–20** (or stuck) | 5–23 |
| `supabase login` (browser sign-in + verification code) | 3–6 |
| Wizard steps 1–3 | 2–4 |
| Restart to enable auto-upload (P1-4) | 1 |
| **Total** | Windows **17–44**, Mac **21–47** (median ≈ 30) |

If the CLI is already installed and logged in: ≈ 8–12 min.

**U2 "parity with 1호"**:

| Step | Arithmetic | Hours |
|---|---|---|
| Find the hidden import + Pull | 3–10 min | ≈ 0.1 |
| Obtain 99 folders by cloning | 99 × (1.5 + 0.5) min = 198 min | ≈ 3.3 |
| Type 99 paths (the picker button is likely broken) | 99 × 0.5 min | ≈ 0.8 |
| Re-link memory per project (if ~0.5 min each) | 99 × 0.5 min | ≈ 0.8 |
| AI logins, gh, API keys (Windows by hand) | 10–25 min | 0.2–0.4 |
| **Total** | | **≈ 5.2 h (range 3–7 h)** of attended work |

Even after all that, phones and other devices still show the new device with 0 projects (P1-2).

**Target after the fixes:** U1 ≤10 min, 0 terminal commands, ≤10 clicks. U2 ≤30 min attended for 99 projects
(parent-folder auto-match ≥80 % + bulk clone queue running unattended).

---

## 6. Jargon exposure on this path (an AI novice would not know these)

- **Old device:** 확정된 기기 ID, Supabase 공개 연결 정보, 개인 Vercel 포털, GitHub clone·Git·Bun, 소스 웹 모드,
  `supabase login`, 새 UUID, service_role 키, 로그인 토큰, Project URL·anon/publishable key, 「Tauri 앱은 localhost
  sidecar의 로컬 service_role 연결」. [V] `src/SetupWizard.tsx:1507`, `:1512`, `:1557-1561`
- **New device:** 보안 준비, Supabase CLI, brew, scoop/PowerShell, 토큰, Supabase URL + Anon Key, CLI 자동 가져오기, ref,
  Project URL, Anon Key, RLS 보호, 익명 SELECT, canonical migration/RLS, 디버그 정보, 새 기기 ID, 로컬 관리자 연결, 관리자
  키, 0600, service_role, Push/Pull, 포트 자동 업로드. [V] `:1236-1406`, `:248-323`, `src/App.tsx:6989`
- **After join:** 고급 설정, Device ID, 기기 조회, 받기(Pull), 「기기 ID(1a2b3c4d…)」 toasts, `/Users/me/...`, What I said 공유
  (remap error). [V] `src/PortalManager.tsx:429-495`, `src/App.tsx:8797`, `:16204`, `:8997`
- **Helpdesk:** Tailscale, VPN 구성, tailnet, 커뮤니티 공지. [V] `src/HelpdeskDevicesSetup.tsx`

That is ≈ 30 distinct terms. With P0-1, P1-2, P1-3 and the merge proposal, the visible path shrinks to: 아젠투지 계정
(Supabase) 로그인 → 기기 이름 → 가져올 프로젝트 고르기 → 프로젝트 폴더 위치.

---

## 7. Open product questions for the owner

- **Q1. Import semantics.** Should a new desktop offer to *copy* other devices' projects as **its own rows**
  (pushed under its UUID), or stay view-only as today (`sourceDeviceId` excluded from push)?
- **Q2. What proves the right to join.** Accept "Supabase account sign-in in the app" as the join authority (the
  invite becomes optional)? Or keep the clipboard invite? Or build the heavier QR + SAS + gateway design proposed on
  2026-09-07 and still unimplemented (`docs/design/byos-auth-device-registration.md:156-200`,
  `docs/onboarding-qr-device-migration-plan.md:44-53`)? Also: keep supporting source-mode joins?
- **Q3. Ship the Supabase CLI.** Bundle it as a sidecar resource (size and licence to check) so Homebrew/scoop are
  never needed?
- **Q4. Device names.** Must they be unique? (`src/deviceName.ts:36` marks it as open decision D-9.) If not unique,
  should the clash warning at least cover all registered devices on both the old and the new device?
- **Q5. Mac Helpdesk.** Should it ask "이미 다른 PC에서 아젠투지를 쓰고 있나요?" before offering 「새 저장소 만들기」?
- **Q6. OPS on added desktops.** Auto-join the existing OPS lineage during the join (needs GitHub/gh on that device),
  or stay local until the person restores?
- **Q7. Windows parity.** Windows Hello for the key-file import and community seat: when? Until then, should the
  join wizard list "what you will re-enter by hand on Windows"?
- **Q8. Definition of done.** Is "added" = joined (U1) or parity with 1호 (U2)? The Tart acceptance metrics differ.

## 8. Notes on verification

- macOS runtime claims (paste callout, relative `fetch` in Tauri, folder picker no-op, auto-upload gate) need one
  fresh Tart VM with the **packaged** app and **no Homebrew**. Windows claims must be measured on 2호 (principle).
  Host free disk is 47 GiB, so use one VM and delete it afterwards.
- I did not read the AgentsToZ MCP profile: the lane rules forbid requests to the installed app.
