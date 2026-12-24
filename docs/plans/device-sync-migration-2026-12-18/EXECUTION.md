# Execution ledger — Phase A: 「기기·동기화」 hub, automatic connect, migration polish, Tart harness

Owner instruction (2026-12-18, accepted plan `PLAN.md` with all recommended decisions, D1 changed to internal cleanup):
「불필요한 임시파일 지우고 진행하자. 아무것도 몰라도 클릭클릭 또는 CLI 연동 이후 자동으로 처리되게 하는 구조로」.

**Structure principle (binding for every lane):** a person who knows nothing about AI, databases or terminals only ever
(a) clicks a big plainly-labelled button, or (b) signs in once in the browser to link a service account (Supabase, later GitHub).
Everything after that — finding existing storage, creating it, applying structure, verifying security, saving keys, registering
this computer, starting sync — happens automatically, with visible progress. No copying keys, codes, SQL or terminal commands
outside 「고급」. No jargon (anon key, service_role, SQL, CLI, UUID, ref, RLS) outside 「고급」.

**Key insight driving Phase A (verified in code):** a second computer connected by invite code receives only the public key; the
desktop app's data proxy needs the admin key, which the new computer can only obtain after its own Supabase sign-in. So the sign-in
is unavoidable — and once it exists, the app can *discover* the account's existing AgentsToZ storage and *join* it. First and
additional computers therefore share ONE flow: 「동기화 시작」 → Supabase sign-in → automatic (join if found, create if not).

- Worktree: `/Users/gwanli/product_2026/AgentsToZ_devicesync`, branch `feat/device-sync-hub`, base `origin/main` `7380a7236`.
- Never touch `/Users/gwanli/product_2026/AgentsToZ_byCS` (main checkout; other sessions' uncommitted work; 1,444 commits behind).

## Phase A scope (this delivery) vs later

| In Phase A | Later (named, not dropped) |
|---|---|
| Lane C cloud discover/join/reset engine · Lane H hub + start flow + wiring · Lane M return-check noise, owner-auth wording, restore order, `initialTab` · Lane D dead-code removal · Lane T Tart harness + baseline | B: import other computers' projects (D9), GitHub-less projects (D10), copy detection J3b (D11), old-computer retirement (D12), transplant gate measurement (D4), perf P2 items · C: Windows parity (D13) |

## File ownership manifest (concurrent lanes MUST NOT edit outside their list)

| Lane | Owns (may edit/create) |
|---|---|
| **C** cloud engine | `src/onboardingCloudHost.ts`, `src/onboardingCloudEffects.ts`, `src/onboardingCloudConfiguration.ts`, `tests/onboarding-cloud.test.ts`, `tests/onboarding-cloud-effects.test.ts`, `tests/onboarding-cloud-configuration.test.ts`, new `tests/onboarding-cloud-join.test.ts`, `docs/design/helpdesk-onboarding.md` |
| **H** hub UI | new `src/DeviceSyncHub.tsx`, new `src/DeviceSyncStart.tsx` (+ optional new `src/deviceSyncHubState.ts`, new CSS), `src/AppearanceSettings.tsx`, `src/OnboardingAppDataSection.tsx`, `src/OnboardingCloudPanel.tsx`, `src/ServiceAccountOnboarding.tsx`, `src/App.tsx`, `src/i18n.ts`, `src/helpdeskDevGuides.ts`, `tests/appearance-settings-ui.mjs`, `tests/helpdesk-ui.mjs`, `tests/app-integration-wiring.test.tsx`, `tests/click-sweep/desktop.json`, `tests/e2e/onboarding-1st.spec.ts`, new `tests/device-sync-hub*.test.ts(x)`, `docs/claude/supabase-sync.md` |
| **M** migration polish | `src/deviceReturnCheck.ts`, `src/DeviceReturnCheckSection.tsx`, `src/DeviceBackupPanel.tsx`, `src/DeviceRestoreSection.tsx`, `src/DeviceKeyBackupSection.tsx`, `src/external-ai/ownerKey.ts`, `src/qrRemoteControlClient.ts`, `src/InternetQrRemoteControlDialog.tsx`, `src-tauri/src/community_seat_write.rs`, `src-tauri/src/device_key_backup.rs`, `src-tauri/src/screen_workroom_scope.rs`, `src-tauri/src/cross_device_approver.rs`, `tests/device-return-check.test.ts`, `tests/device-migration-panel.test.tsx`, other tests that assert the exact owner-auth strings it changes (only if no other lane owns them), `docs/claude/project-lifecycle.md` |
| **D** dead code | `src/SetupWizard.tsx`, `src/PortalManager.tsx`, `src/browserDeviceTransfer*.ts(x)`, `src/browserDeviceMerge*.ts(x)`, `setup.html` and its entry if dead, tests that exist only for removed code (not owned by another lane) |
| **T** Tart harness | new `scripts/tart/**`, new `docs/claude/tart-harness.md`, scratch `~/.hermes/cache/scratch/tart/**`, VMs named `atz-*` |
| integrator (Hermes) | `AGENTS.md`, `CLAUDE.md`, `.agentstoz/**`, `package.json`, `api-server.ts`, `docs/plans/device-sync-migration-2026-12-18/**`, any integration request |

Ordering edges: none between lanes during implementation (contracts below are fixed). Integration fan-in depends on all lanes.

## Contract 1 — cloud operations (Lane C implements, Lane H consumes)

Transport unchanged: `terminalLocalRequest(HELPDESK_PATH, body)`; `api-server.ts` already forwards every `cloud-*` operation to
`onboardingCloudHost.handle(body)` and responds `{setup: <result>}`. Existing `cloud-status|cloud-options|cloud-start|cloud-continue`
keep their exact behaviour and file compatibility (an existing `cloud-setup.json` without new fields must still parse).

```ts
// read-only; never creates, restores or modifies anything
{operation:'cloud-discover', accountId} -> {setup:{account:CloudAccount; candidates:CloudCandidate[]; unchecked:CloudUncheckedProject[]}}
interface CloudUncheckedProject {name:string; paused:boolean} // integration 2026-12-19: projects without the generated name that
// were paused, did not answer or were past the 20-project limit. Shown by name; never reported as "no storage here".
interface CloudCandidate {ref:string; name:string; region:string|null; status:'active'|'paused'|'other';
  createdAt:string|null; deviceCount:number|null; lastActivityAt:string|null;
  joinable:boolean; reason?:'paused'|'schema-incomplete'|'unreadable'}
// candidates: projects whose database has the AgentsToZ tables (joinable only when every PORTMGR_TABLES table exists with RLS on),
// plus paused projects named /^AgentsToZ-[a-f0-9]{16}$/ (joinable:false, reason:'paused'). Unrelated projects are omitted.
// Sorted joinable first, then deviceCount desc, then lastActivityAt desc.

{operation:'cloud-join', accountId, ref, requestId, expectedRevision, consent:true} -> {setup:CloudView}
// Durable job with mode:'join'; stages 'verifying' -> 'saving' -> 'ready'; poll cloud-status every 2 s while job.active.
// Refused when: this computer already has storage configured for a different project; a create job is active or unfinished;
// consent !== true; the project is not ACTIVE_HEALTHY, not in this account, or its tables/RLS are incomplete.
// Same ref already configured and connected -> returns status, no work.

{operation:'cloud-reset', requestId, expectedRevision} -> {setup:CloudView}
// Human-confirmed exit from a stuck unfinished job (E7). Allowed only when the job is inactive and not 'ready', and — for a
// create job — a fresh read-only project listing shows no project to adopt (none named job.name absent from priorRefs).
// Never deletes anything in Supabase. Afterwards job === null so discover/join/start can run.
```

`CloudView.job` gains `mode:'create'|'join'` (absent in old files ⇒ `'create'`). New free storage region becomes Seoul
`ap-northeast-2` (D15).

## Contract 2 — migration panel entry (Lane M implements, Lane H wires in App)

`DeviceBackupPanel` gets `initialTab?: DeviceBackupPanelTab` where
`export type DeviceBackupPanelTab='return'|'keys'|'backup'|'transplant'|'restore'` (default `'return'`, behaviour otherwise
unchanged). Hub: 「이 컴퓨터를 새 컴퓨터로 옮기기」 → `'return'`; 「쓰던 컴퓨터에서 옮겨오기」 → `'restore'`.

## Shared rules for every lane

- Read `CLAUDE.md` (absolute rules + `docs/claude/` index) and the topic note for your area before editing.
- Edit only your owned files. Need something else? Put the exact change in your report under **Integration requests**.
- Other lanes edit other files in this same worktree at the same time: never revert, reformat or "fix" their files; if
  `bun run typecheck` fails only in another lane's file, report it and judge your own files.
- No git writes: no add/commit/stash/checkout/reset/branch. Read-only git is fine. The integrator commits.
- Never print, log or write secrets/keys/tokens/emails into code, tests, docs or reports. Tests use fakes.
- Absolute rules that apply here: RLS is never disabled and no DDL outside `src/schemaSql.ts` (no schema change in Phase A);
  an unknown-outcome external request is never automatically re-sent; a device name is not identity; new UI uses existing
  classes/CSS variables, never hard-coded colours; keep `ProjectMemoryPanel`/`PortalManager`/`AiUsagePanel` lazy-loaded.
- Verification per lane: `bun run typecheck` (whole project, baseline 0 errors) and the targeted test files
  (`bun test ./tests/<file>`; `.mjs` screen tests per their header). Do NOT run maintainer profiles or the full `verify`
  (the integrator runs them once, with sources frozen).
- Final report (≤ 800 words, English): changed files; behaviour now; exact verification commands with pasted pass/fail tails;
  what you could not verify; integration requests; risks.

## Integration fan-in (integrator, after all lanes)

1. Apply integration requests. 2. `bun run typecheck` · `bun run test` · `bun run test:rust` (Rust strings changed) ·
maintainer `quick` + `mac-onboarding` profiles + personas, sources frozen. 3. Real surface: dev app screen check of the
settings 「기기·동기화」 states. 4. Commit per lane, PR, merge to `origin/main`. 5. Build + install on 1호, confirm build number.
6. Tart run of the new public build up to the Supabase sign-in (post-sign-in needs the test account, D3). 7. Session memory.

## Ledger (append-only)

- 2026-12-18 11:00 KST — temp cleanup: ≈23 GiB freed (61→69 GiB free); receipt `cleanup-receipt-2026-12-18.txt`.
  Four unique commits from deleted scratch clones preserved as `refs/archive/atz-work-1212/*` in the main repository.
- 11:14 — worktree `feat/device-sync-hub` at `7380a7236`; `bun install` 1.1 s.
- 11:20 — Tart moved to `openai/tart` (tap migration declared by `cirruslabs/homebrew-cli`); installing 2.43.0 from
  `openai/tools`; image `ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:eeec54bf…4640` (22.3 GiB compressed) pulling.
- 11:22 — Tart 2.43.0 installed (`brew trust --formula` for exactly `openai/tools/tart` + `openai/tools/softnet`; formula
  sha256 `5816bc7d…1411` equals the release checksum file). Image pull started 11:22:08.
- 11:40 — lane briefs `~/.hermes/cache/scratch/devicesync-lanes/{C,H,M,D,T}.md`; `omh handoff-risk-scan --strict`: all
  five `clear` (without `--repo`: with it the scan errors `metadata_oversized` on this repository; clear is advisory only).
- 11:41 — dispatched `deleg_5e3e1ec6` (Hermes-native subagents, model inherited from the parent — `omh_delegate_route`
  unavailable): C `sa-0-527e1352`, H `sa-1-b449e88b`, M `sa-2-a5a02a44`, D `sa-3-36c44221`, T `sa-4-578d7ef0`.
- 2026-12-19 — the Hermes lanes ended; a Claude Code session took over the integration at the person's request (through the PR; merge, 1호 install
  and a Tart run need a separate OK). Commits: `6ddbf6f43` shared proof, `a75816379` unread projects are named, `c22008842` integration requests
  3–14, `8d386f639` merge of main (#235), `75d58d7f7` one highlighted answer per step, `84e6d7dc0` click baseline, `f5b98268e` merge of main (#236).
- Found while integrating: discovery silently dropped projects it could not read (paused, unreachable, over the 20 limit) and then offered to create
  a second storage. Contract 1 now returns `unchecked`, the panel names them, highlights 「다시 찾기」 and never says "no storage" meanwhile.
- Checks: typecheck 0 errors (again after the #236 merge); Rust exit 0; unit suite in three shards 18,171 pass / 23 skip / 1 fail. The one failure,
  `memory-observation-status.test.ts`, is a 5 s limit passed on a busy Mac; its sources equal main and it passes alone.
  Screens: appearance settings, helpdesk, CLI setup and accounts, Mac setup, projects tab, `onboarding-1st`. Click sweep 528 targets, 0 dead.
- Maintainer (on `84e6d7dc0`, before the #236 merge): `quick` 54 of 57 passed. `developer-report-screen` fails the same way on main (the mobile VOC test reloads
  before the edited text is stored). `workroom-browser-native-screen` and `workroom-browser-package` did not run: the native browser build is not in this
  checkout. The 14 `mac-onboarding` checks outside `quick` all passed, run in a clone of the same commit.
- Not done: a real Supabase account, the installed app, two real computers, the new Tart click path J-4..J-6 (syntax only), Windows and web start.
