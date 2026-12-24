# Lane L1: first device (fresh Mac, packaged app) to app-data sync ready

- Snapshot: `origin/main` @ `b0158ceea759740b389b070f590560e33df921e6` (read-only export `src-origin-main`). All `file:line` refer to that tree.
- Method: I read the code and docs and ran read-only `grep`/`git log` commands. I ran one read-only `bun -e` that imports `src/schemaSql.ts` to measure the SQL size. I made no app, API, Supabase, GitHub or Vercel calls. Two web lookups checked Supabase's public billing docs and region list.
- Labels: **VERIFIED** means I read the line or ran the command. **HYPOTHESIS** means inferred; each one names a Tart metric that would settle it.

---

## 0. Direct answers to the six lane questions

**Q1. Where does a new person land, and what is the recommended path to "sync ready"?**
- On a Mac, the first launch opens the **Helpdesk** (헬프데스크) on its **「AI 연결」** (AI connection) step, not the setup wizard. VERIFIED: `src/App.tsx:4290-4292`:
  - `if (ports.length === 0 && !hasSupabaseConfig) {`
  - `if(isMacHelpdeskSurface(isTauri(),navigator.platform)){setHelpdeskFirstRun(true);setShowHelpdesk(true);}`
  - `else setShowSetupWizard(true);`
  - and `src/HelpdeskPanel.tsx:54`: `firstRun||initialStage==='auth'?'auth':'chat'`.
- On Windows (no Helpdesk), the first launch opens the SetupWizard 「내 첫 작업 시작하기」 (start your first task) page. Its **「권장」** (recommended) badge is on 「로컬로 바로 시작」 (start locally now), not on sync (`SetupWizard.tsx:2740-2746`).
- The canonical path in the docs is the Helpdesk: 「서비스 계정」 (service accounts) tab → Supabase → install the CLI → browser sign-in → 「이 계정에 무료 전용 저장소 만들기」 (create a free dedicated storage in this account), handled by `OnboardingCloudHost`. Sources: `docs/design/helpdesk-onboarding.md:5`, `docs/user-guide/MAC-NEWCOMER.md:14`, `docs/user-guide/HELPDESK.md:164`.
- The first screen never mentions sync. The sync path is one tab away and is not suggested.

**Q2. How many first-device implementations exist, and do they converge?**
There are 4 distinct ways to create a first device, plus a 5th manual URL/key form:
1. Helpdesk `OnboardingCloudPanel` + server `OnboardingCloudHost`.
2. `FirstSetupWizard` (manual Supabase Dashboard + SQL Editor).
3. `AdvancedFirstSetupWizard` (terminal CLI).
4. `OneClickWizard` (existing project via CLI).
5. The `PortalManager` settings form (`PortalManager.tsx:2350-2367`, Project URL + Anon Key fields), plus a dead `SetupGuide`.

They do **not** converge (see the table in §1.8). Differences:
- Who chooses the allowed email.
- When the `portmgr_devices` row is written.
- How thoroughly the schema is checked.
- Which public key type is stored.
- Whether `allowedEmails` and `deviceRegisteredAt` land in `portal.json`.
- Whether the device name is chosen or is the hostname.

Which one is canonical:
- Path 1 per the docs (`helpdesk-onboarding.md:5`: 「기존 수동 설정은 추가 기기·고급 설정에 유지한다」, i.e. "the old manual setup stays for additional devices and advanced settings").
- But `docs/onboarding-audit.md:9` still names the manual 「첫 단말 · 동기화 설정」 wizard as canonical. The docs conflict.
- Paths 3 and 4 are legacy. Path 2 is legacy, yet it is the default target of App Settings → Data.

**Q3. Cost of the canonical path; is GitHub required; how is the free-plan limit handled?**
- Cost: about 8–11 in-app clicks and 3–5 decisions. One Supabase sign-up or sign-in plus a CLI-authorization approval, with one verification code copied from the browser. One install (the Supabase CLI; AI tools are preselected too, so a Mac password prompt is possible). Waits: install (unmeasured), sign-in (10-minute TTL), storage creation (15-minute cap, of which up to about 400 s is the database wait).
- GitHub: **not required** for data sync. The code requires only a Supabase account (`ServiceAccountOnboarding.tsx:39`). The docs and checks still say "GitHub·Supabase 필수" (GitHub and Supabase required).
- Free-plan limit:
  - The app does **no pre-check** of the limit.
  - It only filters out paid organizations.
  - Rejections with HTTP 400/401/403/404/422/429 count as "rejected". Other status codes count as "unknown" and can dead-end (F-03).
  - The brief's premise needs correcting. Supabase counts **2 active free projects per Owner/Admin across all organizations**, and paused projects don't count. So 「무료 조직 준비」 (prepare a free organization) does not help a person who already runs 2 projects.

**Q4. Interruption and recovery.** The Helpdesk path is durable and never re-sends a create on its own (good). There are two holes:
- After a create whose result is unknown, if no project is ever found, the record becomes a **permanent dead end** with no escape in the UI (F-03).
- A leftover admin key from an abandoned manual or additional-device attempt **blocks** the automatic path (F-04).

The wizard paths keep everything in React state, so closing the app loses all inputs (§1.9).

**Q5. What does the App Settings → Data button show?**
- **Both** an unregistered and a registered device land on 「내 기기와 연결」 (my devices and connections). That page shows, in order:
  1. 「1. 이 Mac의 프로그램 준비」 (prepare this Mac's programs), a 14-program installer with every item pre-ticked.
  2. 「2. 프로젝트 작업용 서비스 계정」 (service accounts for project work).
  3. The **same** data card and button again.
- Pressing it again opens:
  - for an unregistered device, the manual SQL wizard (`FirstSetupWizard`);
  - for a registered device, the 「기존 환경 이어쓰기」 (continue existing setup) summary.
- `initialScenario="first"` affects only the collapsed details section and the copied AI prompt. A registered device gets a "first device + sync" prompt.
- The landing does **not** match the label (F-01).

**Q6. Technical terms shown to the user.**
- Canonical path: CLI, 관리 토큰 (management token), 전역 활성 로그인 (global active login), 조직 (organization), 리전 (region), 무료 한도 (free quota), 확인 코드 (verification code), the 16-hex project name, SQL (mentioned only to say it isn't needed).
- The App Settings route adds: Dashboard, SQL Editor, RLS, anon/public key, "eyJ…", Project URL, Project Settings → API, service_role, 0600, WebView, `supabase login`, UUID, Push, Authentication → Users → Auto Confirm User, Redirect URL, Google OAuth, SMTP, and `http://127.0.0.1:3001/api/auth/native/callback/*`.
- Full list with lines in §1.10.

---

## 1. Journey and coverage map

### 1.1 Boot logic (VERIFIED)
- `App.tsx:4283-4297`: a one-time first-run check. It runs only if `localStorage['portmanager-setup-wizard-seen-v1']` is absent (`App.tsx:433`), there are no ports, and there is no Supabase config. Then:
  - Mac: `setHelpdeskFirstRun(true);setShowHelpdesk(true)`
  - other platforms: `setShowSetupWizard(true)`
- The Helpdesk exists only on a Mac. `isMacHelpdeskSurface=(native,platform)=>native&&/^Mac/.test(platform)` (`helpdeskKnowledge.ts:6`) gates every opener: `App.tsx:3035`, `:3038`, `:4291`, `:15509`.
- Closing the first-run Helpdesk sets the "seen" key (`App.tsx:3042`). It never auto-opens again.

### 1.2 Path A: the documented canonical path (Helpdesk automatic storage, Mac only)

| # | Screen / control (file:line) | Clicks | Decision | External | Wait | Can fail |
|---|---|---|---|---|---|---|
| 0 | Helpdesk opens on 「AI 연결」: "사용할 AI 하나만 연결하면 돼요." (`HelpdeskPanel.tsx:242`) | 0 | none yet; sync is not mentioned | – | – | – |
| 1 | Tab 「서비스 계정」 (`HelpdeskPanel.tsx:37`, `:203`) | 1 | must guess the tab (its label doesn't say sync) | – | – | – |
| 2 | GitHub is **preselected** (`HelpdeskPanel.tsx:95` `useState<PlatformCliProvider>('github')`). Click the Supabase card (`ServiceAccountOnboarding.tsx:36`) | 1 | 4 services plus a second row of 6 assist buttons (`HelpdeskPanel.tsx:218-228`) | – | – | picking the wrong Supabase button opens browser assist, not storage creation |
| 3 | Sign-in is disabled until the CLI is installed (`PlatformCliSettings.tsx:79` `disabled={installed!==true}`). Click 「이 서비스의 프로그램 준비」 (prepare this service's program) (`ServiceAccountOnboarding.tsx:37`) | 1 | – | – | – | – |
| 4 | Jumps to the 「프로그램」 tab. Selection = `[AI provider, 'supabase']` (`HelpdeskPanel.tsx:232`), so Codex/Claude CLI + Node are preselected. Click 「선택한 프로그램 준비」 (prepare selected programs) (`MacSetupPanel.tsx:134`) | 1–2 | untick the AI tool? | Supabase CLI download from GitHub releases (`macSetupEffects.ts:309`) | install (unmeasured); polled every 2 s (`MacSetupPanel.tsx:68`) | a Mac password prompt if Node/Codex are missing (`macSetupCatalog.ts:53`) |
| 5 | Click back to 「서비스 계정」 (nothing navigates back automatically; no `onPrepared` passed at `HelpdeskPanel.tsx:210`) | 1 | – | – | – | – |
| 6 | No account yet: 「Supabase 회원가입」 (Supabase sign-up) (`PlatformCliLoginPanel.tsx:90`) | 1 | – | Supabase sign-up + email confirmation | – | – |
| 7 | 「공식 화면에서 로그인·인증」 (sign in on the official page) (`PlatformCliLoginPanel.tsx:112`). The browser opens Supabase CLI authorization; the person pastes 「Supabase 확인 코드」 (verification code) and submits (`:122`; `platformCliLogin.ts:132`) | 2 + typing | browser profile (optional) | Supabase sign-in + "Authorize" | TTL 10 min (`platformCliLogin.ts:33`); polled every 2 s (`PlatformCliLoginPanel.tsx:41-53`) | the code can be sent only once (`platformCliLogin.ts:144`) |
| 8 | Cloud panel appears. The account is auto-picked when there is one; the free organization is auto-picked when there is exactly one (`OnboardingCloudPanel.tsx:13`, `:21`) | 0–1 | organization | create a Free organization if none (`:39`) | – | quota not checked (F-02) |
| 9 | 「이 계정에 무료 전용 저장소 만들기」 (`OnboardingCloudPanel.tsx:42`) | 1 | – | – | job cap 15 min (`onboardingCloudHost.ts:85`); database wait 80 × 5 s (`onboardingCloudEffects.ts:81-85`); polled every 2 s (`OnboardingCloudPanel.tsx:22`) | rejection / unknown result (F-03) |
| 10 | 「전용 저장소와 이 Mac의 연결을 확인했습니다.」 (dedicated storage and this Mac's connection confirmed) (`onboardingCloudHost.ts:111`). No next-step guidance | 0 | – | – | – | – |

**Totals (VERIFIED from code; times are HYPOTHESIS):** 8–11 in-app clicks, 3–5 decisions. Sign-ins: Supabase (web) plus CLI authorization with a code. **No GitHub, Google or Vercel.** One install, plus AI tools unless unticked. Pastes: 1 verification code; 0 SQL; 0 keys.

### 1.3 Path B: App Settings → Data (the button the brief asks about)

| # | Screen (file:line) | What the person sees |
|---|---|---|
| 1 | App Settings → Data tab: `OnboardingAppDataSection` (`AppearanceSettings.tsx:245`). Card 「아젠투지 앱 데이터 저장·기기 동기화」 (AgentsToZ app data storage and device sync), button 「앱 데이터 저장소·기기 동기화 설정」 (`i18n.ts:263-266`) | promises "choose your Supabase account and a dedicated project" (`i18n.ts:264`) |
| 2 | Click: `App.tsx:15932` `setSetupInitialPage('infrastructure');setShowSetupWizard(true)` → `SetupWizard.tsx:2864-2871` → `OnboardingInfrastructureCenter` 「내 기기와 연결」 | the first section is `{isTauri() && platform==='mac' && <MacSetupPanel/>}` (`OnboardingInfrastructureCenter.tsx:217`), headed 「1. 이 Mac의 프로그램 준비」 (`MacSetupPanel.tsx:108`) with **all 14 tools pre-ticked**: `[...new Set(initialSelected??MAC_SETUP_TOOLS.map(t=>t.id))]` (`MacSetupPanel.tsx:29`) |
| 3 | Scroll | 「2. 프로젝트 작업용 서비스 계정」, the project CLI settings, explicitly *not* app data (`OnboardingInfrastructureCenter.tsx:232-236`) |
| 4 | Scroll | **the same card and the same button again** (`OnboardingInfrastructureCenter.tsx:237` `<OnboardingAppDataSection onOpen={onOpenDeviceSetup}/>`), plus 「기기·동기화 설정 열기」 (open device/sync settings) (`:245`) |
| 5a | Unregistered: click → `setMode(... : 'first')` (`SetupWizard.tsx:2867`) | **`FirstSetupWizard`, the manual Dashboard + SQL path (Path C)**, not the automatic Path A |
| 5b | Registered: click → `'existing'` (`SetupWizard.tsx:2867`, `:2836-2862`) | a summary; its 「현재 연결 점검」 (check current connection) goes back to step 2, a loop (`:2859`) |
| – | The actual sync status (`localConnection`) lives in the **collapsed** 「자세히 보기」 (details) section; it is closed by default in the app: `useState(!isTauri())` (`OnboardingInfrastructureCenter.tsx:116`, `:255-332`) | – |

Clicks to reach any data-sync control: Settings (1) + Data tab (1) + button (1) + scroll + same button (1) = **4**. For a fresh device they still lead to the manual path.

### 1.4 Path C: `FirstSetupWizard` (4 steps, `SetupWizard.tsx:942-1148`)
1. 「Supabase 프로젝트·로그인 이메일」 (Supabase project and sign-in email):
   - The person creates a project themselves in the Dashboard (`:1025`). The link is a plain `<a target="_blank">` (`:1027-1034`); see F-11.
   - Optional account picker (`:1035`).
   - Allowed sign-in email (`:1036`).
   - An "add a user in Dashboard → Authentication → Users" card (`:1037`; `appFirstOnboarding.ts:30-34`).
2. 「SQL·RLS 적용」 (apply SQL and RLS):
   - "Dashboard → SQL Editor → New query에서 아래 SQL 전체를 실행합니다" ("run all of the SQL below in Dashboard → SQL Editor → New query") (`:1040`).
   - The SQL is **451,881 chars / 8,991 lines / 455,590 bytes for 60 tables** (VERIFIED by `bun -e` on `migrationSqlForAllowedEmails`).
   - The person then ticks 「SQL 실행을 완료했습니다」 ("I ran the SQL") (`:1050`).
3. 「안전한 연결 확인」 (secure connection check):
   - Copy the Project URL and anon key from Dashboard → Project Settings → API (`:1055`), or use the CLI auto-fill.
   - A test checks one table only (`:985`).
   - 「Supabase CLI에서 자동 연결」 (connect automatically from the Supabase CLI) (`:1100-1102`) requires the Supabase CLI, with no installer inside this wizard (the server returns `SUPABASE_CLI_NOT_FOUND` even with an account, `api-server.ts:26932-26938`).
4. 「이 기기 이름」 (this device's name) → 「완료 및 동기화」 (finish and sync) (`:2550`).

About 13–16 in-app clicks, 10 or more external clicks, typed email/device name (plus URL and key when manual), one 452 KB paste, two sign-ins (Dashboard and CLI).

### 1.5 Path D: `AdvancedFirstSetupWizard` (8 steps, `SetupWizard.tsx:472-933`)
Reached from Path C's footer 「CLI로 프로젝트 생성부터 진행」 (start by creating the project with the CLI) (`:1143`). Everything happens in a terminal: brew/scoop, `supabase login`, `orgs list`, `projects create … --db-password "<pw>"` (`:663`), `link`, `migration new`, `db push`, `api-keys`.

### 1.6 Path E: `OneClickWizard` (7 steps, `SetupWizard.tsx:2969-3440`)
- Reached via the choose page → 「웹앱으로도 쓰기 (선택) · 개인 웹 포털과 고급 설정」 (also use as a web app, optional; personal web portal and advanced settings) → 「기존 Supabase CLI 빠른 연결」 (quick connect with an existing Supabase CLI) (`:2824`).
- Every call uses a **relative** `/api/...` URL (`:3050`, `:3081`, `:3093`, `:3102`, `:3124`, `:3130-3136`, `:3150`, `:3159`, `:3170-3195`, `:3213`, `:3220`, `:3283`). See F-05.

### 1.7 Windows first device (cross-lane note)
- There is no Helpdesk, so Path A is unreachable on Windows (VERIFIED, §1.1).
- The Windows "install everything" covers only Codex and the GitHub CLI (`onboardingInstallAllPlan.ts:22-24`). It does not install the Supabase CLI, which Path C's admin step requires.
- The only CLI install route is the copyable scoop command in the collapsed details (`onboardingInfrastructure.ts:138`). See F-08.

### 1.8 End-state comparison (VERIFIED unless noted)

| Item | A Helpdesk cloud | C FirstSetupWizard | D Advanced | E OneClick |
|---|---|---|---|---|
| Project | new `AgentsToZ-<16hex>`, free org, **ap-northeast-1** (`onboardingCloudEffects.ts:64`) | user-made, any name/region | CLI `portmanagement`, ap-northeast-1 (`SetupWizard.tsx:663`) | existing, chosen from CLI list |
| How the schema is applied | Management API `database/query` in one guarded transaction with a `NONEMPTY_ONBOARDING_TARGET` guard and a private receipt (`onboardingCloudEffects.ts:15-29`, `:89`) | paste in SQL Editor; self-attested checkbox | `supabase migration new` + `db push` | `supabase db query --linked --file /tmp/portmgr_schema.sql` (`api-server.ts:34358-34364`) |
| Schema check | receipt + all `PORTMGR_TABLES` count + RLS on all + write/read probe + anon 401/403 (`onboardingCloudEffects.ts:90-102`) | anon SELECT on `portmgr_ports` only (`SetupWizard.tsx:985`) | same as C | none (exit code only, `api-server.ts:34372-34375`) |
| Allowed member email | the **Supabase account email**, not chosen (`onboardingCloudHost.ts:107`) | typed by the user | typed | typed |
| Public key stored | `sb_publishable_…` preferred, legacy `anon` as fallback (`onboardingCloudEffects.ts:53`) | legacy `anon` only via auto-fill (`platformCliSetup.ts:77`) or a manual paste ("eyJ…") | anon | anon only (`api-server.ts:34292`) |
| `deviceId` | `current.deviceId ‖ hash(job.id)` (`onboardingCloudConfiguration.ts:19-21`) | `deviceId ‖ existing ‖ randomUUID` (`App.tsx:17230`) | same as C | random, written early via relative `/api/portal` (`SetupWizard.tsx:3217-3230`) |
| `deviceName` | `os.hostname()` (`api-server.ts:10631`) | user-chosen | user-chosen | user-typed |
| `allowedEmails` in `portal.json` | written (`onboardingCloudConfiguration.ts:21`); read nowhere else (grep) | no | no | no |
| `portmgr_devices` row | upserted at save, with `last_push_at: now` (`onboardingCloudConfiguration.ts:22`) | **not at completion** (only `additional` registers, `App.tsx:17250`); written fire-and-forget on the first push (`PortalManager.tsx:1704-1712`) | same as C | same as C |
| `pendingDeviceRegistration` / `deviceRegisteredAt` | false / set (`:26`) | not set | not set | not set |
| Admin (`service_role`) key file | from Management API keys (`:25`) | `/api/supabase-service-key/from-cli`, written immediately (`api-server.ts:26962-26967`) | from-cli, global login | from-cli, global login |

### 1.9 Interruption and recovery matrix

| Event | A Helpdesk cloud | C / D / E wizards |
|---|---|---|
| App closed mid-setup | The record survives (`cloud-setup.json`). On reopen: 「앱이 종료됐습니다… 자동으로 다시 생성하지 않습니다」 ("the app closed… nothing is recreated automatically") (`onboardingCloudHost.ts:52`) plus 「같은 저장소 준비 이어가기」 (continue the same storage setup) (`OnboardingCloudPanel.tsx:44`). VERIFIED | All inputs are lost (only `useState`). An admin key already written by from-cli stays behind and blocks Path A (F-04) |
| Network loss before create | The inventory read fails, `createRejected=true`, and a retry is allowed (`onboardingCloudHost.ts:95`) | n/a |
| Network loss or 5xx during create | Result unknown → reconcile → if nothing matches, a **permanent dead end** (F-03) | n/a |
| CLI sign-in abandoned | Server cancels after 10 min (`platformCliLogin.ts:33`, `:104`). 「같은 로그인 결과 확인」 (check the same sign-in result) re-reads by the same ID | Path C uses the same panel. Paths D/E use the terminal; no tracking |
| Unknown create result | Never re-sent: `find()` adopts only an exact-name ref absent from `priorRefs` (`onboardingCloudEffects.ts:71-79`). Complies with the MUST rule | n/a |
| Helpdesk closed during the job | The job keeps running server-side. To find it again: Helpdesk → 「서비스 계정」 → click Supabase (GitHub is the default). No global indicator (F-10) | – |

### 1.10 Technical terms a novice sees

- **Path A (canonical):**
  - "CLI 설치·계정 인증 확인 필요" (CLI install and account sign-in needed) (`ServiceAccountOnboarding.tsx:36`)
  - "선택한 CLI가 없습니다" (the selected CLI isn't installed) (`PlatformCliPreparation.tsx:25`)
  - "계정 전체의 CLI 관리 토큰을 만듭니다" (creates an account-wide CLI management token) (`PlatformCliLoginPanel.tsx:109`)
  - "전역 활성 로그인은 바꾸지 않습니다" (the global active login is not changed) (`:91`)
  - 「Supabase 무료 조직」 / "· Free" (`OnboardingCloudPanel.tsx:38`)
  - "일본 리전에 생성하며 무료 한도를 초과하면…" (created in the Japan region; stops if the free quota is exceeded) (`:41`)
  - "{email} · {org} · AgentsToZ-<16hex>" (`:44`)
  - "SQL을 입력할 필요가 없습니다" (no need to type SQL) (`:35`)
  - "무료 프로젝트 한도" (free project quota) (`onboardingCloudHost.ts:112`)
  - Helpdesk tab row also shows "Cloudflare 외부망 연결" (Cloudflare external network) and "Vercel 웹앱 Google 로그인" (Vercel web app Google sign-in) (`HelpdeskPanel.tsx:226-227`)
- **Paths B/C:**
  - "Dashboard에서 DB·로그인 이메일 준비 / 앱 연결은 이 PC의 CLI 인증 1회" (prepare the DB and sign-in email in the Dashboard; connecting the app needs one CLI sign-in on this PC) (`SetupWizard.tsx:2754`)
  - "같은 UUID로" (with the same UUID) (`:2730`), "자기 UUID로" (with its own UUID) (`:2767`)
  - "Supabase Dashboard에서 무료 프로젝트를 먼저 만드세요" (create a free project in the Supabase Dashboard first) (`:1025`)
  - "Dashboard → SQL Editor → New query" (`:1040`)
  - "테이블 60개 + authenticated 전용 RLS (정본)" (60 tables + RLS for authenticated users only (canonical)) (`:1041`)
  - "Project Settings → API에서 Project URL과 anon/public key" (`:1055`)
  - "Anon Key" with placeholder "eyJ..." (`:1067-1073`)
  - "익명 SELECT가 허용되어 있습니다. 위 canonical SQL을…" (anonymous SELECT is allowed; run the canonical SQL above…) (`:1086`)
  - "service_role 키를 … 로컬 0600 파일 … WebView" (`:1097`)
  - `supabase login` (`:1098`)
  - "서버(RLS)" (server (RLS)) (`appFirstOnboarding.ts:23-25`)
  - "Authentication → Users → Add user → Create new user / Auto Confirm User" (`appFirstOnboarding.ts:31-34`)
  - "별도 SMTP" (separate SMTP) (`:54-55`)
  - "Redirect URLs … http://127.0.0.1:3001/api/auth/native/callback/*" (`SetupWizard.tsx:437`)
  - "Push/Pull" (`appFirstOnboarding.ts:41-42`)
  - Dashboard details: Bun, node_modules, `localhost:3001`, `brew install …`, PowerShell/scoop (`onboardingInfrastructure.ts:110-140`)

---

## 2. Findings, ordered by impact on an AI novice

### F-01 · P0 · App Settings → Data lands on a program installer and routes a fresh device to the manual SQL wizard, not the documented automatic path

- **Evidence (VERIFIED):**
  - `App.tsx:15932` `onOpenData={()=>{setSetupInitialPage('infrastructure');setShowSetupWizard(true);}}`
  - `OnboardingInfrastructureCenter.tsx:217` `{isTauri() && platform==='mac' && <MacSetupPanel/>}`
  - `MacSetupPanel.tsx:29` `…[...new Set(initialSelected??MAC_SETUP_TOOLS.map(t=>t.id))]` (all 14 tools pre-ticked)
  - `OnboardingInfrastructureCenter.tsx:237` `<OnboardingAppDataSection onOpen={onOpenDeviceSetup}/>`
  - `SetupWizard.tsx:2867` `onOpenDeviceSetup={() => setMode(isRegisteredDevice ? 'existing' : isPendingAdditionalDevice ? 'additional' : 'first')}`
  - `SetupWizard.tsx:2873` `{mode === 'first' && <FirstSetupWizard …/>}`
  - Docs say the opposite: `docs/design/helpdesk-onboarding.md:5` 「기존 수동 설정은 추가 기기·고급 설정에 유지한다」.
- **User impact:**
  - The person asked for "storage and device sync". They get a 14-program installer whose primary button would install all 14 (with a Mac password prompt), then project CLI accounts, then the same card again.
  - Pressing it again opens a 4-step wizard that needs a hand-created Dashboard project, a 452 KB SQL paste, a key copy, and a Supabase CLI sign-in (`supabase login` in a terminal, or the in-app account picker) with a CLI this wizard can't install.
  - The one-click automatic storage (Path A) is not reachable from this entry at all. It exists only inside the Helpdesk 「서비스 계정」 tab.
- **Design change:**
  - Add a dedicated data-sync screen, a `SetupWizard` mode `data` or a component rendered directly in the Data tab. It shows the stage from `loadOnboardingStatus` and exactly one primary action:
    - fresh: the existing `OnboardingCloudPanel` flow (Supabase CLI install with `MacSetupPanel focusedTool="supabase"`, the newcomer `PlatformCliSettings` sign-in, then create);
    - registered: status (reachable, last real push) plus 「다른 PC 연결 정보 만들기」 (create connection info for another PC);
    - pending: resume.
  - Point `onOpenData`, the dashboard data card, the SetupWizard 「첫 기기」 (first device) card, and the Helpdesk 「서비스 계정 → Supabase」 at this one screen.
  - Keep `FirstSetupWizard` only behind 「이미 만든 Supabase 프로젝트 연결 (고급)」 (connect an existing Supabase project, advanced).
- **Risk / principles:** RLS and the DDL source are unchanged (same `migrationSqlForAllowedEmails` + guarded transaction). The never-auto-resend rule is kept (reuse `OnboardingCloudHost`). Lazy-load rules are unaffected. Windows parity: see F-08.
- **Tart metric:** On a fresh VM with the packaged app, from Settings → Data, count clicks until 「이 계정에 무료 전용 저장소 만들기」 is visible (target ≤ 1 after sign-in). The first heading after the click must say storage or sync (no program installer). Time to first valid screen ≤ 2.5 s, measured from the button click to a stable heading.
- **Effort:** M. **Label:** routing and landing content VERIFIED; the novice completion rate is a HYPOTHESIS (Tart owner-attended run).

### F-02 · P1 · The free-plan limit is neither pre-checked nor explained; the remedy offered doesn't help
- **Evidence:**
  - `OnboardingCloudPanel.tsx:38-41`: only free organizations are listed. When none exists: 「공식 Supabase 화면에서 무료 조직 준비를 마친 뒤 돌아오세요」 ("finish preparing a free organization on Supabase, then come back").
  - The create is sent without checking quota (`onboardingCloudHost.ts:98`).
  - Rejection text: 「무료 프로젝트 한도·조직·계정 권한을 확인한 뒤 같은 준비 이어가기를 누르세요」 ("check the free project quota, organization and account permissions, then press continue") (`onboardingCloudHost.ts:112`).
  - The organization is bound to the job; a new `cloud-start` is refused while any job exists (`onboardingCloudHost.ts:68` `if(d.job||this.effects.configured())throw Error('기존 저장소 또는 준비 기록을 유지합니다…')`).
  - Supabase billing docs (fetched 2026-12-18): "You are entitled to two active free projects. Paused projects do not count… we count the free project limits from all members that are either Owner or Admin". Also: "The project limit applies across all organizations where you are an Owner or Administrator." VERIFIED (external).
- **User impact:** Anyone who already uses Supabase (the owner certainly does) has a create rejected after the full sign-in flow. The guidance doesn't say "pause or delete one project". Creating a new free organization (the only remedy linked) does not raise a per-person limit. The person also can't switch account or organization without deleting a local file.
- **Design change:**
  - Before 「만들기」, run a read-only check with the same `/v1/projects` call `projectRefs()` already makes: count active projects in free organizations where the person is Owner or Admin.
  - At 2 or more, show "무료 프로젝트 2개를 이미 쓰고 있어요 — 하나를 일시정지하거나, 이미 있는 프로젝트에 연결하세요" ("you already use 2 free projects — pause one, or connect to an existing project"), with a link to `supabase.com/dashboard/projects`.
  - After a **definite** rejection, allow re-choosing the account and organization (archive the rejected job; don't delete it).
- **Risk:** None for RLS. The pre-check is read-only. Keep "never auto-resend".
- **Tart metric:** Use a disposable Supabase account with 2 active free projects. Expected: the warning appears before any `POST /v1/projects` (count = 0) and there are 0 dead ends. After pausing one project, the same session succeeds with ≤ 2 clicks.
- **Effort:** S–M. **Label:** missing pre-check and binding VERIFIED; per-person quota VERIFIED (Supabase docs); the HTTP status Supabase returns at quota is a HYPOTHESIS (see F-03).

### F-03 · P1 · After a create with an unknown result that never appears, the setup is a permanent dead end
- **Evidence (VERIFIED):**
  - Only some statuses count as definite rejections: `onboardingCloudEffects.ts:64` `/^SUPABASE_SETUP_HTTP_(400|401|403|404|422|429)$/ … throw new CloudCreateRejected`. Others (402, 5xx, network, 60 s timeout) are "unknown".
  - `onboardingCloudHost.ts:98-101`: `j.createRejected=false;this.save(d);try{j.ref=await this.effects.create(…)}` … `else j.ref=await this.effects.find(j,signal);` … `throw Error('생성 결과를 확정하지 못했습니다. 같은 결과만 확인하며 저장소를 다시 만들지 않습니다.')` ("could not confirm the result; only the same result is checked and the storage is not recreated").
  - There is no reset/abandon operation; the handler fields are only `cloud-status`, `cloud-options`, `cloud-start` and `cloud-continue` (`:56`).
  - The behavior is locked in by `tests/onboarding-cloud.test.ts:59-63` ("a missing reconciliation cannot create another project…", `rejects.toThrow('기존')`).
- **User impact:** If the request never reached Supabase (network cut right after the inventory, or a 5xx), every 「이어가기」 (continue) ends in the same message forever. Recovery means deleting `~/Library/Application Support/…/helpdesk/onboarding/cloud-setup.json` by hand, which an AI novice can't do.
- **Design change:**
  - Add an explicit, evidence-backed exit, available only when the job is inactive with `ref === null`:
    1. Re-read the project list now (read-only).
    2. Show "생성된 저장소가 없습니다" (no storage was created), or list any `AgentsToZ-*` candidate.
    3. On the person's confirmation, archive the job (rename to `cloud-setup.<id>.archived.json`; cleanup order archive → delete) and allow a new `cloud-start`.
  - Also classify any 4xx except 408/409 as a definite rejection (the server processed and refused it).
- **Principle:** "A request whose result is unknown is never re-sent automatically" is still met: the re-send is human-confirmed after fresh evidence.
- **Tart metric:** Fault injection: block `api.supabase.com` with `pfctl` after the inventory read and before `POST /v1/projects`. Expected: the panel offers the exit within 1 continue attempt; after confirmation exactly 1 project exists (project-list diff); 0 manual file edits.
- **Effort:** M. **Label:** dead end VERIFIED (code + test). Which status Supabase returns at the free quota (400 vs 402) is a HYPOTHESIS; measure it on a disposable account.

### F-04 · P1 · A leftover admin key from an abandoned manual or additional-device attempt silently blocks the automatic path, while the status says "fresh"
- **Evidence (VERIFIED):**
  - from-cli writes the key immediately, before the wizard completes (`api-server.ts:26962-26967`, `writeFileSync(tmp, … serviceRoleKey …) … renameSync(tmp, path)`).
  - `configured:()=>!!readPortalJson(PORTAL_DATA_FILE).supabaseUrl||!!loadServiceRoleKey(APP_DATA_DIR)` (`api-server.ts:10627`).
  - The cloud panel then shows 「이 Mac에는 저장소 설정이 있습니다…」 ("this Mac already has a storage setup") and only 「기존 저장소 연결 확인」 (check existing storage connection) (`OnboardingCloudPanel.tsx:36`), which loops to the dashboard (`HelpdeskPanel.tsx:235` → `App.tsx:17177-17179`).
  - Meanwhile `/api/onboarding/status` ignores `localAdminPresent` (`onboardingDiagnosis.ts:57-89`), so `SetupWizard` says 「아직 확정된 기기 신원이 없습니다」 ("no confirmed device identity yet").
- **User impact:** A person who started Path C (or the additional-device validation) and switched to the Helpdesk gets contradictory screens and no way forward.
- **Design change:**
  - Bind the key file to its project (store the `ref`). Make `configured()` true only when `portal.json` references that ref.
  - Have from-cli stage the key until completion, or offer 「이전 시도 정리」 (clean up previous attempt), archiving the orphan key file.
  - Report "key present, no project" as `configured-unregistered`.
- **Risk:** The secret file handling stays 0600; no key reaches the WebView.
- **Tart metric:** In Path C, run 「Supabase CLI에서 자동 연결」, close the wizard, then open Helpdesk → Supabase. Expected: create is offered (or a single clear cleanup choice); 0 contradictory stage labels.
- **Effort:** S–M. **Label:** mechanism VERIFIED; frequency is a HYPOTHESIS.

### F-05 · P1 · `OneClickWizard` (and two fetches in `CliAutoFill` and the Advanced wizard) call relative `/api/…` URLs, which don't reach the sidecar in the packaged app
- **Evidence:**
  - VERIFIED: `SetupWizard.tsx:3050` `fetch('/api/portal')`, `:3081` `fetch('/api/supabase-cli/status')`, `:3132` `POST /api/portal`, `:3159` `fetch('/api/supabase-cli/create-tables'…)`; also `:204` and `:227` (`CliAutoFill` without an account) and `:493` (Advanced wizard).
  - VERIFIED: the same file uses an explicit base when running in Tauri (`:112-114` `isTauri() ? 'http://127.0.0.1:3001/api/onboarding/status'`, `:445`).
  - VERIFIED: `tauri.conf.json:7` serves `frontendDist` from `../dist`. There is no `<base>`, no Vite `base`, and no `/api` proxy in `src-tauri`.
  - HYPOTHESIS: at runtime step ① fails with a JSON parse error or "Load failed".
- **User impact:** The 「기존 Supabase CLI 빠른 연결」 card (`:2824`, 2 clicks from the Windows first-run screen) breaks on its first step. The CLI auto-fill without an account always reports 「현재 Supabase 연결 상태를 확인하지 못했습니다」 ("couldn't check the current Supabase connection") (`:258-261`).
- **Design change:** Delete `OneClickWizard` (2026-05-16, `95bfbe121`) and its server routes (see §3). If `CliAutoFill` stays, route it through `terminalLocalRequest` only.
- **Tart metric:** In the packaged app, click 「기존 Supabase CLI 빠른 연결」 → ①. Record the error text. After removal, a static check finds 0 relative `fetch('/api/` calls in components reachable from Tauri.
- **Effort:** S (delete) / M (with test cleanup). **Label:** URLs VERIFIED; runtime failure HYPOTHESIS.

### F-06 · P1 · Four first-device implementations leave different end states, so later sync behaves differently depending on how a person started

- **Evidence:** table §1.8 (each cell cites `file:line`; VERIFIED).
- **User impact:**
  - On Paths C, D and E the device row appears only on the first push, fire-and-forget (`PortalManager.tsx:1704-1712`), so another device or the iPhone can't see the new Mac until then.
  - Paths C and E store the legacy anon key only. New projects that have only publishable/secret keys fail the auto-fill (`platformCliSetup.ts:77`: "프로젝트의 공개 연결 키를 확인하지 못했습니다", couldn't find the project's public key). The team's own test covers that case for the cloud path (`tests/onboarding-cloud-effects.test.ts:62`).
  - Path A silently uses the Supabase account email as the iPhone/web allowed email.
- **Design change:** One implementation (the `OnboardingCloudHost` effects) for the first device. For an advanced "existing project" path, reuse its `verify` and `save` (all-table RLS check, device-row upsert, publishable key) instead of `testConnection` + from-cli.
- **Tart metric:** After each path, diff `portal.json` keys, the `portmgr_devices` row presence, a 60/60 RLS check, and the key type. Target: identical.
- **Effort:** M. **Label:** VERIFIED (code); user-visible consequences partly HYPOTHESIS.

### F-07 · P1 · The canonical Helpdesk path is hard to find and drags in unrelated choices
- **Evidence (VERIFIED):**
  - The first screen is AI sign-in only (`HelpdeskPanel.tsx:242`).
  - No chat shortcut mentions sync or storage (`:280`).
  - GitHub is the default service (`:95`).
  - Supabase appears twice: the assist row (`:221-224`, recipe 「Supabase 계정 연결」 (connect a Supabase account), which creates no storage, `helpdeskAssistRecipes.ts:203`) and the service card (`ServiceAccountOnboarding.tsx:36`).
  - "Prepare this service's program" preselects the AI CLI too (`HelpdeskPanel.tsx:232`).
  - Nothing navigates back after the install (`:210`).
  - 「여러 Mac·Windows 연결」 (connect several Macs/Windows PCs) leads to Tailscale, not storage (`helpdeskKnowledge.ts:49`).
- **User impact:** A person who wants "same data on my two computers" will likely click 「여러 Mac·Windows 연결」 and get a VPN guide. Otherwise they need 5 navigation hops and must untick an AI tool to avoid a Mac password prompt.
- **Design change:**
  - Add a first-run choice 「다른 기기와 데이터 동기화」 (sync data with other devices) that opens the F-01 screen.
  - Use `MacSetupPanel focusedTool="supabase"`, as the Google Workspace step already does at `HelpdeskPanel.tsx:241`.
  - Return to the sign-in step automatically after install (`onPrepared`).
  - Drop the duplicate Supabase assist button.
  - Have the "devices" guide start with "first set up storage on one device".
- **Tart metric:** First-launch to storage-ready in-app clicks ≤ 6; 0 Mac password prompts on the sync-only path; 0 visits to the Tailscale page in a scripted novice run.
- **Effort:** S–M. **Label:** VERIFIED (code); the behavioral claim is a HYPOTHESIS (owner-attended run).

### F-08 · P1 (cross-lane with L2) · Windows has no automatic first-device path, and the manual path needs a Supabase CLI the app never installs
- **Evidence (VERIFIED):**
  - The Helpdesk is Mac-only (§1.1).
  - `onboardingInstallAllPlan.ts:22-24` lists only `codex` and `github`.
  - Even with an account, from-cli requires the CLI: `api-server.ts:26932-26938` `cli = resolveSupabaseCli(); … SUPABASE_CLI_NOT_FOUND`.
  - The only install hint is a scoop/PowerShell one-liner (`onboardingInfrastructure.ts:138`).
- **User impact:** A novice whose first device is a Windows PC must run PowerShell commands to sync.
- **Design change:** Make the F-01 screen platform-neutral. Add the Supabase CLI to the Windows installer, or drop the CLI from the cloud path (it is needed only to obtain the management token).
- **Tart metric:** Not measurable on Tart (Windows). Per project rule, verify on the real Windows PC (2호): 0 terminal commands to reach storage-ready.
- **Effort:** L. **Label:** VERIFIED (code); whether `PlatformCliHost` sign-in works on Windows is a HYPOTHESIS.

### F-09 · P2 · "Last push" shows the registration timestamp, so the status claims sync happened before any data moved
- **Evidence (VERIFIED):**
  - `onboardingCloudConfiguration.ts:22` `body:JSON.stringify({id:next.deviceId,name:next.deviceName,last_push_at:new Date().toISOString()})` (also `App.tsx:17257` for additional devices).
  - `api-server.ts:14661-14676` reads `last_push_at` as `lastSuccessfulPushAt`.
  - `onboardingConnectionView.ts:18-20` then shows 「연결 확인됨 · 현재 Supabase 응답과 이전 동기화 기록을 확인했습니다」 ("connected · Supabase response and previous sync record confirmed").
- **User impact:** The dashboard shows "connected" immediately; a missing first push isn't caught.
- **Design change:** Register with `last_push_at: null` (or keep the registration time in a separate field), and show 「첫 동기화 전」 (before first sync) until a real push. Check that the column is nullable in `schemaSql.ts` (HYPOTHESIS) and that the phone app tolerates null (protocol unaffected; no new key).
- **Tart metric:** Right after storage-ready, the dashboard must not say "이전 올리기(Push) 기록 있음" (previous push record exists) until a project push.
- **Effort:** S. **Label:** VERIFIED.

### F-10 · P2 · No global progress indicator and no next step after creation
- **Evidence (VERIFIED):** The job view lives only inside the Supabase card of the Helpdesk services tab (`ServiceAccountOnboarding.tsx:39`). Completion is a single status line (`onboardingCloudHost.ts:111`) with no "next: add a PC or iPhone".
- **Design change:** Show a status chip while the job is active (sidebar or Data tab). At completion, show a card with "이 Mac은 동기화 준비 완료" (this Mac is ready to sync) and 「다른 PC 연결 정보 만들기」 / 「iPhone 연결」 (connect iPhone).
- **Tart metric:** Close the Helpdesk mid-job: the indicator stays visible and is reachable in 1 click.
- **Effort:** S.

### F-11 · P2 (HYPOTHESIS) · Plain `target="_blank"` links in the setup screens probably don't open a browser in the packaged app
- **Evidence:**
  - `SetupWizard.tsx:1027-1031` `<a href="https://supabase.com/dashboard/projects" target="_blank" rel="noreferrer" …>Supabase Dashboard 열기` (no `onClick`). Same for `PlatformCliPreparation.tsx:26` (official install guide) and `OnboardingInfrastructureCenter.tsx:207`, `:372`.
  - No global anchor handler (grep), and Tauri 2.9.4 has no `on_new_window` handler (`src-tauri/Cargo.toml:45`, grep).
  - Commit `df4c1b396` (2026-12-10, "Open Vercel onboarding links in the system browser") fixed sibling links in the same file with `openPreferredBrowser`, which suggests these remain broken.
- **User impact:** If true, step 1 of Path C ("open the Dashboard") does nothing.
- **Design change:** Route every external link through `openPreferredBrowser(…,'system')` with a 3-state result.
- **Tart metric:** Click each link; record whether a browser window appears within 3 s.
- **Effort:** S.

### F-12 · P2 · Region hard-coded to Tokyo in a Korean-first app
- **Evidence:** VERIFIED: `onboardingCloudEffects.ts:64` `region:'ap-northeast-1'`; `OnboardingCloudPanel.tsx:41` 「일본 리전에 생성하며」 ("created in the Japan region"). VERIFIED (external): Supabase offers Seoul `ap-northeast-2`.
- **Design change:** Default to Seoul for a `ko` locale or the `Asia/Seoul` time zone; let the person choose, with the nearest region recommended.
- **Tart metric:** Median REST round trip from the host to a Tokyo vs. a Seoul project (20 samples).
- **Effort:** S. **Label:** latency gain is a HYPOTHESIS.

### F-13 · P2 · Test gap: the first-device end-to-end test passes without testing anything, and no test asserts where the Data button lands
- **Evidence (VERIFIED):**
  - `tests/e2e/onboarding-1st.spec.ts:51-56` waits for `text=어떤 상황인가요` ("what's your situation?"), which appears 0 times in `src`. On a miss it logs "Test skip." and returns success.
  - Its other strings are stale: `'1 / 3'` (the wizard has 4 steps), 「1개뿐입니다」 ("only one").
  - It is not wired into `.agentstoz/maintainer.json` (grep).
  - `tests/projects-tab-ui.e2e.mjs:419-425` checks only that the 「초기 설정」 (initial setup) dialog opens.
- **Design change:** Replace it with a journey check. Data button → storage screen heading; fresh → create button; registered → status. Plus the Tart metrics in §6.
- **Effort:** S.

### F-14 · P2 · Legacy wizards show wrong facts and put a database password into shell history
- **Evidence (VERIFIED):**
  - `SetupWizard.tsx:583` "Free tier: 500MB DB, 월 50,000 API 요청" (50,000 API requests per month). Supabase's free plan has unlimited API requests and 50,000 monthly active users.
  - `:672` "무료 계정은 프로젝트를 최대 2개까지" (a free account can have at most 2 projects). The real rule is 2 *active* projects per Owner/Admin; paused ones don't count.
  - `:691` "예: abcdefghijklmno (15자리)" (15 characters). Real refs are 20 characters (`onboardingCloudHost.ts:47` `/^[a-z0-9]{20}$/`).
  - `:663` `supabase projects create portmanagement --org-id ${orgId} --db-password "${dbPassword}" …` puts the password in a copyable command and the shell history.
- **Design change:** Remove `AdvancedFirstSetupWizard` (§3).
- **Effort:** S.

### F-15 · P2 · Another legacy endpoint reports `success:true` without confirmation (violates the 3-state rule)
- **Evidence (VERIFIED):** `api-server.ts:30815-30825` on Windows: `spawn({ cmd: ["powershell.exe", "-NoExit", "-Command", cmd], … })` … `return new Response(JSON.stringify({ success: true }), …)`. Used only by `OneClickWizard` (`SetupWizard.tsx:3093`) and the dead `SetupGuide` (`PortalManager.tsx:534`).
- **Design change:** Delete it with `OneClickWizard`.
- **Effort:** S.

### F-16 · P2 · The registered stage ignores whether the local admin key is present; the status contradicts itself
- **Evidence (VERIFIED):** `onboardingDiagnosis.ts:57-58` `if (hasSupabaseConfig && hasDeviceIdentity) { return { stage: 'registered', …` regardless of `localAdminPresent`. The dashboard adds 「관리자 연결 필요」 (admin connection needed) (`onboardingConnectionView.ts:23`), but the SetupWizard choose page says 「기존 기기 설정을 찾았습니다」 ("existing device setup found") and blocks `first` (`onboardingEntryPolicy.ts:27`).
- **Design change:** Add a stage such as `registered-needs-admin` with one action, 「관리자 연결 마무리」 (finish admin connection).
- **Effort:** S.

### F-17 · P2 · Hostname used as the device name; Korean-only setup flows
- **Evidence (VERIFIED):** `api-server.ts:10631` `deviceName:hostname()` (e.g., "…-MacBook-Pro.local"). The Helpdesk, SetupWizard and cloud panel strings are hard-coded Korean, while App Settings supports 7 languages (`i18n.ts:533-537` etc.).
- **Design change:** Use a friendly default (the model name) and allow renaming at completion. Localization is an owner decision (§5).
- **Effort:** S / L.

### F-18 · P2 (performance, HYPOTHESIS) · The setup bundle carries about 450 KB of SQL, and Path C renders all of it in the page
- **Evidence (VERIFIED):** `SetupWizard` is lazy-loaded (`App.tsx:170`) and imports `schemaSql` (`SetupWizard.tsx:14`; `*Sql.ts` sources total 476,976 bytes). Path C step 2 renders the full 451,881-character SQL in a `<pre>` (`:1041`). Building the string is cheap (0.013 ms per call, measured).
- **Design change:** Don't render the SQL. If Path C is kept as advanced, offer 「SQL 복사」 (copy SQL) only. Load `schemaSql` on demand.
- **Tart metric:** Data-button click to first valid screen ≤ 2.5 s; Path C step-2 render p95 ≤ 200 ms (20 samples).
- **Effort:** S.

---

## 3. Remove / merge / hide candidates

| Candidate | Where | Evidence | Action |
|---|---|---|---|
| `OneClickWizard` + `StepRow` + `InstallStep` | `SetupWizard.tsx:2892-3440` (~549 lines), entry `:2824`, `:2885` | legacy (2026-05-16 `95bfbe121`); relative fetches (F-05); dead `init_tables` branches `:3200`, `:3265` | **Remove** |
| `AdvancedFirstSetupWizard` | `SetupWizard.tsx:472-933` (~462 lines), entry `:1143`, `:2874` | terminal-only, wrong facts, password in a command (F-14); superseded by `OnboardingCloudHost` | **Remove** |
| `FirstSetupWizard` | `SetupWizard.tsx:942-1148` | currently the default from App Settings (F-01); duplicates Path A with weaker checks (F-06) | **Hide** behind 「이미 만든 프로젝트 연결 (고급)」; later rebuild on cloud effects |
| `CliAutoFill`, no-account branch | `SetupWizard.tsx:204`, `:227`, `:263-277` | relative fetch; the "not installed" branch shows `supabase login` as the fix (`:197`, `:263-267`) | **Remove** that branch (keep the account path, or drop it with C) |
| Server `/api/setup/init-tables` | `api-server.ts:34519-34564` | no callers in `src` (grep) | **Remove** |
| Server `/api/supabase-cli/link`, `/api/supabase-cli/create-tables` | `api-server.ts:34301-34376` | used only by `OneClickWizard`; writes SQL to a fixed `/tmp/portmgr_schema.sql` (`:34358-34361`) | **Remove** |
| Server `/api/supabase-login` | `api-server.ts:30808-30829` | `OneClickWizard` + dead `SetupGuide`; fire-and-forget (F-15) | **Remove** |
| Server `/api/supabase-cli/apikeys` | `api-server.ts:34244-34297` | `CliAutoFill` no-account + `OneClickWizard`; anon-only; reads the CLI Keychain item | **Remove** after the above (one test references it: `tests/emulator-sandbox.test.ts:616`) |
| `PortalManager` `SetupGuide` | `PortalManager.tsx:520-749` (~230 lines) | defined, never rendered (grep: only the definition); outdated (bun, Google sign-in, Redirect URL) | **Remove** |
| Modes `windows_env` / `mac_env` direct branches | `SetupWizard.tsx:2882-2883` | no `setMode('windows_env'|'mac_env')` anywhere; components stay reachable via `DevEnvWizard` (`:1952`) | **Remove** branches |
| `allowedEmails` in `portal.json` | `onboardingCloudConfiguration.ts:21` | written, never read (grep) | **Drop** or use it |
| Dashboard program installer on the data route | `OnboardingInfrastructureCenter.tsx:217` | wrong content for the data entry (F-01) | **Move** out of the data route |
| Duplicate Supabase assist button | `HelpdeskPanel.tsx:221-224` | a second Supabase entry with a different outcome (F-07) | **Hide** on the services tab |
| Stale e2e test | `tests/e2e/onboarding-1st.spec.ts` | passes without testing (F-13) | **Rewrite** or delete |

---

## 4. Looks fine (don't spend effort here)

- `OnboardingCloudHost` durability, VERIFIED (`onboardingCloudHost.ts`):
  - a strict record schema (`:45-47`);
  - an owner-PID crash check (`:52`, `:77`);
  - a file lock for admission (`:63`);
  - the pre-create inventory is written before the request (`:95-98`);
  - exact-name reconciliation, never by `created_at` (`onboardingCloudEffects.ts:71-79`);
  - an account-revision binding re-checked at every stage (`:87`);
  - a 15-minute cap (`:85`).
  - Tests cover restart, lost reply and rejection (`tests/onboarding-cloud.test.ts:23-93`).
- Schema safety in Path A, VERIFIED: one transaction with an advisory lock, an empty-target guard, and a private receipt schema with RLS (`onboardingCloudEffects.ts:15-29`). Verify covers all `PORTMGR_TABLES`, `relrowsecurity`, a write/read probe, and anon 401/403 (`:90-102`). DDL comes only from `schemaSql.ts` (`onboardingCloudHost.ts:6`, `:107`).
- Secret handling, VERIFIED: the service key is written only to a private file (`onboardingCloudConfiguration.ts:25`). Status strips `priorRefs` and `ownerPid` (`onboardingCloudHost.ts:53`). from-cli never returns the key (`api-server.ts:26968-26969`). An existing connection or key is never overwritten (`onboardingCloudConfiguration.ts:17-18`).
- Device identity is idempotent on retry: `deviceId` is derived from the job ID (`onboardingCloudConfiguration.ts:19-20`). The upsert uses `on_conflict=id`. A name is not used as identity. VERIFIED.
- Entry guards: `resolveOnboardingMode` keeps first-device writers away from registered or pending devices (`onboardingEntryPolicy.ts:22-37`), and the latest identity is re-checked before persisting (`App.tsx:17221-17224`). VERIFIED.
- The Mac Supabase CLI install: GitHub release, SHA-256 digest checked, no overwrite (`COPYFILE_EXCL`), no Homebrew or admin rights, installed tools skipped (`macSetupEffects.ts:306-323`). The `git` probe avoids the Command Line Tools popup (`:177`). VERIFIED.
- CLI sign-in: a durable receipt per request ID, a 10-minute server TTL, 「같은 로그인 결과 확인」, and a single code submission (`platformCliLogin.ts:33`, `:101-104`, `:144`). VERIFIED.
- Polling is cheap and pauses while the window is hidden (`OnboardingCloudPanel.tsx:22`, `PlatformCliLoginPanel.tsx:47`, `MacSetupPanel.tsx:68`, `HelpdeskPanel.tsx:152`). VERIFIED.
- Building `migrationSqlForAllowedEmails` costs 0.013 ms per call (measured), so re-renders aren't a cost.

---

## 5. Open product questions for the owner

1. **One first-device path.** Approve making Path A, generalized beyond the Helpdesk, the only novice path? Keep `FirstSetupWizard` only as "connect an existing Supabase project (advanced)", or drop it too? The owner's own devices already use an existing project.
2. **Windows first device.** Is a novice whose first device is Windows in scope now? That needs a Windows Supabase CLI install or a CLI-free way to get the management token.
3. **Region.** Seoul by default for Korean users? Should the person choose?
4. **Allowed email.** Path A silently uses the Supabase account email for iPhone/web sign-in. Ask instead? Also, nothing on this path creates the Supabase Auth user that email-code sign-in needs (`appFirstOnboarding.ts:30-34`). Which lane owns that?
5. **Paid organizations.** Pro users are refused ("유료 전환은 자동으로 하지 않습니다", paid upgrades are never automatic). Should a paid organization be selectable with explicit consent?
6. **Free-plan pausing.** Free projects pause after about a week of low activity (public Supabase docs). I found no sync-side detection or guidance (grep). Acceptable, or add a "paused project" check?
7. **Is GitHub required?** The docs and checks say 「GitHub·Supabase 필수」 (`docs/mac-onboarding.md:3`, maintainer check `helpdesk-contracts` covers). For sync it isn't needed. Is GitHub required for a later reason (backup or transplant), or should the docs drop "필수" (required)?
8. **Tart run approval.** Verifying Path A creates a real Supabase project, an external action. Owner approval needed:
   - a disposable Supabase account with a free slot (positive run);
   - a quota-exhausted account (negative run, F-02/F-03);
   - permission to block `api.supabase.com` inside the VM for fault injection.
   - Host disk is at 95% (47 GiB free), so budget one macOS VM at a time.
9. **Language.** The setup flows are Korean-only. Are non-Korean novices in scope?

---

## 6. Proposed Tart measurements for this lane (summary)

| ID | Scenario (fresh VM, packaged notarized build) | Pass threshold |
|---|---|---|
| T1 | First launch → storage ready via the canonical path | ≤ 8 in-app clicks (≤ 6 after F-07); 0 SQL/key pastes; 1 code paste; wall time and its p50 recorded over 3 owner-attended runs |
| T2 | Settings → Data button | first heading is storage/sync; ≤ 2.5 s to first valid screen; create button ≤ 1 click away (after F-01) |
| T3 | Kill the app at each cloud stage (creating / waiting / schema / verifying / saving), then reopen | resume with 1 click; exactly 1 project in the account (project-list diff); 0 duplicate device rows |
| T4 | Block Supabase after the inventory read (F-03) | an exit is offered; after confirmation, ≤ 1 project created; 0 manual file edits |
| T5 | Quota-exhausted account (F-02) | warning before any create POST; 0 dead ends |
| T6 | Abandon Path C after the admin step, then open Path A (F-04) | Path A not blocked |
| T7 | `OneClickWizard` step ①; Path C Dashboard link (F-05, F-11) | records whether each fails or opens a browser (evidence for removal) |
| T8 | End-state parity after each surviving path (F-06) | same `portal.json` keys, device row present, 60/60 tables with RLS, publishable key |
| T9 | Performance (F-18) | Data → first valid screen ≤ 2.5 s; repeated interaction p95 ≤ 200 ms (≥ 20 samples, p50/p95/max) |
