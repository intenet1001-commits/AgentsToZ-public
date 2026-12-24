# L3-migration: moving one desktop to another (old Mac → new Mac, Mac → Windows)

- **Lane type:** read-only review.
- **Code:** `src-origin-main` export of origin/main at `b0158ceea` (2026-12-18 08:17 KST).
- **Git history:** `git -C /Users/gwanli/product_2026/AgentsToZ_byCS log origin/main` (read-only).
- **Raw evidence:** every quoted line and grep result is collected in `lanes/L3-migration.evidence.md`.
- **Labels:** VERIFIED means I read the line or ran the read-only command. HYPOTHESIS means it is inferred and not measured.
- **Not done:** no builds, tests, app requests, Supabase/GitHub calls or Tart runs. The 353 device test cases were counted, not run.

## 0. Verdict

**Old Mac → new Mac**
- There is no single guided flow. The pieces exist, but they are split across four surfaces that do not hand off to each other:
  - 「도구 및 설정 → 기기 백업·이식」 (the 반납 점검, 인증키 파일 and 새 기기 복원 tabs)
  - the 새 프로젝트 modal (장기기억에서 가져오기)
  - the separate 아젠투지 대화 window (자리·선임)
  - the 장기기억 directory (per-memory 확인 대상에서 제외)
- Neither Settings › 데이터 nor the new-device onboarding links to any of them.
- 새 기기 복원 is by its own words a list of links ("여기서 저절로 실행하는 것은 없습니다", `DeviceRestoreSection.tsx:14`).

**Mac → Windows**
- Not supported beyond projects and memories. The key file cannot be imported on Windows (`device_key_backup.rs:93-94`).
- Tavily/Jev keys cannot even be entered on Windows (`src/external-ai/ownerKey.ts:15`).
- Seats can only be changed from a Mac (`community_seat_write.rs:103-104`).

**Windows as the old device**
- The 반납 점검 can never reach 「반납 준비 완료」 if any movable key exists (`deviceReturnCheck.ts:259,281`).

**What blocks it, ranked**
1. No orchestration. The restore order is also wrong: the GitHub clone runs before the GitHub login step.
2. The transplant gate is closed: `DEVICE_TRANSPLANT_OPEN=false`.
3. Windows key store, Windows Hello and seat writes are missing.
4. There is no old-device retirement or local wipe.

**"Touch ID only" is inaccurate.** Both owner checks use `LAPolicyDeviceOwnerAuthentication`, which accepts the Mac password (`OwnerAuthBridge.m:5,39-40`). These steps should therefore run on a Mac mini and in a Tart VM (HYPOTHESIS until a Tart run confirms it).

---

## 1. Journey / coverage map

### 1a. Old Mac ("leave this computer")

Clicks are counted from code (HYPOTHESIS, not measured). OS sheets and typing are listed separately.

| # | Screen (file:line) | Actions | Novice words | Where it can fail |
|---|---|---|---|---|
| 1 | Workspace tools menu → 「기기 백업·이식」 (`App.tsx:15668-15673`; path wording 「도구 및 설정 → 프로젝트 데이터」, `App.tsx:127,131`) | 2 clicks (menu, button). It is not in Settings › 데이터 (`OnboardingAppDataSection.tsx` has one button, to infrastructure only). | 이식, 백업 | Hard to find. It is hidden on deployed web (`!isDeployedWeb()`). |
| 2 | 반납 점검 tab, the default (`DeviceBackupPanel.tsx:118`) | 0 clicks. It scans every registered project (`DeviceBackupPanel.tsx:17`). | 원격, 브랜치, 워크트리, 분리된 HEAD (`deviceReturnCheck.ts:135-139`) | **No in-app fix for ⚠️ work.** Uncommitted or unpushed work must be committed and pushed by hand. The 백업 tab sends only file:// remotes (`deviceBackupGate.ts:7-10`, `DeviceBackupPanel.tsx:242`). Non-git folders: "직접 옮기거나 저장소로 만드세요" (`:132`). |
| 3 | Memory section | Leave the dialog → 장기기억 panel → Push for each memory that is not cloud-backed (`deviceReturnCheck.ts:153` "장기기억 패널에서 Push"). No button. | Push, 클라우드 백업 | A memory without a GitHub URL cannot be imported on the new device (`:154`). |
| 4 | 「인증키 파일 만들기」 → 인증키 파일 tab (`DeviceReturnCheckSection.tsx:150`, `DeviceKeyBackupSection.tsx:200-211`) | 1 click + 2 passphrase fields (≥10 chars) + 「Touch ID로 확인하고 파일 만들기」 + owner sheet + Save dialog ≈ 4 clicks + 2 typed. If unsaved: 「저장했음 — 반납 점검에 반영」. | 인증키, 암호, Touch ID | Mac only (`:209-211`). "암호를 잊으면 이 파일은 아무도 열 수 없습니다" (`:206`). |
| 5 | 「decide」 row (`agentstoz-api`, `deviceKeyBackupCatalog.ts:91`) | 1 tick per row. | 용도 확인 | Owner decision D-3 is still open. |
| 6 | Seat: separate 아젠투지 대화 window → 자리·선임 → 「비우기」 (`deviceReturnCheck.ts:271`, `CommunitySeatsPane.tsx:95`, mounted in `AgentsToZRoomsApp.tsx:414`) | ≈4 clicks + owner sheet. | 자리, 선임 후보, 커뮤니티 | Mac only. A device outside the community needs a manual tick (`:273-277`). |
| 7 | Back to 반납 점검 → 「다시 확인」 | ≈3 clicks. | — | Shows ✅ only if every non-browser section is ✅ (`:281`). |
| 8 | Move the file (USB, drive or messenger) | Outside the app. | — | — |
| 9 | Wipe / retire | **Not implemented**: no wipe code (grep empty). Retiring is per memory, 2 clicks × N memories (`PortalMemoryDirectory.tsx:1792-1799, 2086-2114`). | 확인 대상에서 제외 | The old device stays listed forever (no `portmgr_devices` delete/hide UI). |

**Best case (everything already pushed and seated):** about 14 clicks, 2 typed passphrases, 2 OS sheets and 3 surfaces.

**Realistic case:** add hand git work for each ⚠️ project, and 2N clicks for retirement.

### 1b. New Mac ("bring my work here")

Prerequisite: the first-run or additional-device setup has been completed. That belongs to the other lanes and is not counted here.

| # | Screen | Actions | Novice words | Failure point |
|---|---|---|---|---|
| 1 | Tools menu → 「기기 백업·이식」 → 「새 기기 복원」 tab | 3 clicks. The dialog opens on 반납 점검, an old-device screen (`DeviceBackupPanel.tsx:118`). | 반납, 이식 | The new-device onboarding never points here (grep of SetupWizard, OnboardingInfrastructureCenter, Helpdesk* found nothing). |
| 2 | Step 1 「장기기억에서 가져오기 열기」 (`DeviceRestoreSection.tsx:16-19`) | 1 click. The dialog closes and the 새 프로젝트 modal opens on its `common` tab (`App.tsx:16827`). | 장기기억 | — |
| 3 | Choose 작업 루트 → 「GitHub 연결된 장기기억 모두 선택」 → 「추가 가능한 프로젝트 모두 가져오기」 (`CommonMemoryProjectsPanel.tsx:146,171,183`) | ≈3–4 clicks. | 작업 루트, Clone | **On a fresh machine:** "이 기기에 작업 루트를 먼저 등록하세요." with no button (`:172`). **Private repos fail:** the clone runs with `GIT_TERMINAL_PROMPT:'0'` and no managed token (`api-server.ts:5787`) → "GitHub 접근 권한·연결을 확인한 뒤…". **Large repos:** the clone is killed after 40 s. |
| 4 | Reopen tools → 기기 백업·이식 → 새 기기 복원 → 「인증키 파일 열기」 | 4 clicks. The dialog remounts on 반납 점검 (`App.tsx:16824` + `:118`). | — | The person loses their place in the restore steps. |
| 5 | Key import: 파일 고르기 → 파일 열어 보기 → passphrase → 「Touch ID로 확인하고 가져오기」 → owner sheet | ≈5 clicks + 1 typed field. Same-name conflicts are asked one by one. | 인증키 | Mac only (`device_key_backup.rs:93-94`). |
| 6 | Step 3 이식 | Closed. Shows `DEVICE_TRANSPLANT_CLOSED_TEXT` (`DeviceRestoreSection.tsx:32`). | 이식, 백업 기록 | — |
| 7 | Step 4 다시 로그인 (`:34-36`) | Text only, no buttons. Covers Claude, Codex, gh, other CLIs. | CLI, gh | These logins are a prerequisite of step 3 (private clone) but appear after it. |
| 8 | Step 5 자리 지정: 아젠투지 대화 → 자리·선임 → 「바꾸기」 | ≈4 clicks + owner sheet. | 자리 | Mac only. A Windows device has to be seated from another Mac (`:40`). |
| 9 | Not listed in 새 기기 복원 | Phone re-pair, OPS MCP reconnect, 「AI 공통 지침」 consent, Supabase check, personal data not moved. | — | These exist only in the gated transplant checklist (`deviceTransplantChecklist.ts:68,138-148`). |

**Best case:** about 21 clicks + 2N retirement clicks, 1 typed passphrase, 2 OS sheets, 5 external CLI logins and 4 surfaces.

**Projects that are not linked to a memory** have only one path: the legacy 「연결 설정 → 고급 설정 → 다른 기기 데이터 보기 → 받기(Pull)」 (`PortalManager.tsx:461-505`). It matches projects **by name** and creates rows with no path (`App.tsx:1982,2000`).

### 1c. Mac → Windows (new device is Windows)

- Steps 1–4 work the same way, with one difference: the clone uses `GIT_PATH` on Windows (HYPOTHESIS that this works; not checked here).
- **Key import:** blocked with a message (`device_key_backup.rs:94`). The person must retype every key.
- **Tavily/Jev:** the input does not open on Windows at all (`ownerKey.ts:15` `if(o.platform!=='darwin'||!o.bundled||!link)return null;`).
- **Seat:** must be done from another Mac. Windows cannot be a senior candidate (`CommunitySeatsPane.tsx:134`).
- **OPS receive approval:** needed before a seat move (`deviceTransplantChecklist.ts:146`). The person never sees this, because the checklist is gated.

### 1d. Windows → anything (old device is Windows)

- The 반납 점검 runs, but the credential section can never be ✅ when movable keys exist:
  - `deviceReturnCheck.ts:258` appends `WINDOWS_KEY_FILE_TEXT`.
  - `:259` `const keyOk=!!c&&!unread&&!c.needsFile&&!undecided;`
  - `:281` `const ready=sections.filter(s=>s.id!=='browser').every(s=>s.ok===true);`
- As a result, 「반납 준비 완료」 is unreachable. VERIFIED from code; actual key presence on 2호 is a HYPOTHESIS.

---

## 2. Findings, ordered by user impact (AI novice)

### F1 (P1): No single guided "move this computer" flow, and new-device onboarding does not lead to it

**Evidence:**
- `DeviceRestoreSection.tsx:14`: "새 기기에서 아래 순서대로 하세요. 각 단계는 이미 있는 화면을 엽니다 — 여기서 저절로 실행하는 것은 없습니다."
- The entry point is a tools-menu button only (`App.tsx:15668-15673`).
- `OnboardingAppDataSection.tsx` (Settings › 데이터) links only to the infrastructure center.
- Grepping onboarding files for 교체/쓰던/반납/새 기기 복원/DeviceBackup finds nothing.
- Step 1 closes the dialog (`App.tsx:16827`). Reopening lands on 반납 점검 (`DeviceBackupPanel.tsx:118` `useState<PanelTab>('return')`).

**User impact:**
- A novice who just finished "추가 기기" setup is never told that 새 기기 복원 exists.
- Inside it, they bounce between 4 surfaces (about 21 clicks) and lose their place after step 1.

**Design change:** turn 「기기 백업·이식」 into a two-mode stepper, 「이 컴퓨터 떠나기」 and 「새 컴퓨터로 옮겨 오기」. Each step shows a ✅/⚠️ status and an inline action.
- Open it from three places: Settings › 데이터 (one card), the last screen of `AdditionalDeviceWizard`, and the existing tools button.
- Default to the restore mode on a device with 0 registered projects.
- Remember the last step after the modal closes.

**Risk / principle:** UI composition of existing routes only. No DDL, no gate change, and no automatic resend of unknown results (each step keeps its own requestId).

**Verification metric (Tart):** two macOS VMs (old/new) from one `tart clone` base.
- Count clicks from "app open" to "projects + keys restored". Target: ≤12 clicks excluding OS sheets and typing.
- Exactly 1 entry from onboarding.
- 0 instances of these words without an explanation: 반납, 이식, ref, CLI, Push, 작업 루트.

**Effort:** M. VERIFIED.

### F2 (P1): Restore order is wrong for private repositories, because the clone runs without credentials before the login step

**Evidence:**
- `api-server.ts:5787`: `Bun.spawn([GIT_PATH,'clone','--',url,path],{…env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'',SSH_ASKPASS:''}})`
- On failure: `'GitHub 접근 권한·연결을 확인한 뒤 같은 추가 요청으로 다시 시도하세요.'`
- `DeviceRestoreSection.tsx:16-19` puts memory import as step 1. Re-login is step 4 (`:34-36`), text only.
- The managed GitHub token moved by the key file (`deviceKeyBackupCatalog.ts:78`) is not used by this clone.
- The checklist that has `gh auth login` (`deviceTransplantChecklist.ts:71`) is gated.

**User impact:**
- On a fresh Mac with no git credential helper, every private project fails in step 1.
- The message does not say "log in to GitHub first" or where to do it. This is a HYPOTHESIS that a fresh Mac has no helper; it is very likely.

**Design change:**
- **Smallest:** reorder to key file → GitHub sign-in check (show the 「이 Mac 로그인」/gh status with a button) → memory import. Map `COMMON_MEMORY_CLONE_FAILED` to "GitHub에 로그인하지 않았거나 이 저장소 권한이 없습니다 → [GitHub 로그인]".
- **Better:** pass the restored AgentsToZ-managed GitHub token to `git clone` through a sidecar askpass helper.

**Risk / principle:**
- The token must never appear in argv, a URL, logs or MCP output (secrets rule).
- Askpass must be scoped to github.com and to this one clone.

**Verification metric (Tart):** new-Mac VM, 3 memories linked to a disposable private repo. First-try success 3/3, and `COMMON_MEMORY_CLONE_FAILED`=0. The repo itself must be owner-approved, because it is an external action.

**Effort:** S (reorder + message) / M (askpass). Code is VERIFIED; failure on a fresh Mac is a HYPOTHESIS.

### F3 (P1): Mac → Windows and Windows → anything cannot complete keys or seats, and the Windows return check can never be "ready"

**Evidence:**
- `device_key_backup.rs:93-94`: `#[cfg(not(target_os = "macos"))] … Err("인증키 백업 파일은 지금은 Mac의 AgentsToZ 앱에서만 Touch ID로 만들고 가져올 수 있습니다 — Windows Hello 확인은 아직 없습니다.")`
- `community_seat_write.rs:103-104`: `Err("자리는 Mac의 AgentsToZ 앱에서 Touch ID로만 바꿀 수 있습니다.")`
- `deviceReturnCheck.ts:259,281` (quoted in 1d).
- `ownerKey.ts:15` (quoted in 1c).
- No Windows Hello commit exists on origin/main (`git log --grep` returns only Viewer commits).

**User impact:**
- The owner's next device is a Windows PC (handoff `:8`). Every API key must be retyped.
- Tavily/Jev cannot be typed on Windows at all.
- Seating needs a Mac.
- 2호, the Windows PC, can never show 「반납 준비 완료」.

**Design change:**
- **Now (S):** on Windows, let a tick "이 키들은 새 기기에서 직접 다시 넣겠습니다" satisfy `keyOk`, the same as the existing decide-row acknowledgement. On a Windows target, 새 기기 복원 lists the keys to re-enter by name.
- **Later (L):** Windows key file and seats using DPAPI/Credential Manager + Windows Hello (`UserConsentVerifier`), as handoff §4-6 asks.

**Risk / principle:**
- Owner confirmation stays OS-native: the Mac password only in macOS sheets, Hello only in the Windows sheet.
- Windows verification belongs on the real 2호 PC, not in Tart (Tart runs macOS/Linux guests only).

**Verification metric:**
- On 2호: return check reaches ready with the acknowledgement.
- After Hello: key round trip, 6/6 keys present, 0 values in logs.

**Effort:** S / L. VERIFIED.

### F4 (P1): The old device's ⚠️ "work" has no in-app fix, because the backup path is gated to file:// remotes

**Evidence:**
- `deviceBackupGate.ts:10`: `export const DEVICE_BACKUP_GITHUB_REFS_MEASURED:boolean=false;` and `:17` `DEVICE_TRANSPLANT_OPEN … = DEVICE_BACKUP_GITHUB_REFS_MEASURED`.
- `DeviceBackupPanel.tsx:242`: "지금은 로컬 저장소 원격만 올립니다".
- `deviceReturnCheck.ts:135-139` reports dirty, unpushed, local-only and detached work. `:132` not-git → "직접 옮기거나 저장소로 만드세요".
- The return check has only 「인증키 파일 만들기」 and 「다시 확인」 buttons (`DeviceReturnCheckSection.tsx:150-155`).

**User impact:** the novice sees "원격에 안 올린 커밋이 있는 브랜치 2개 · 분리된 HEAD…" and has no button. This is the step most likely to stall a migration.

**Design change:** for each ⚠️ project, add 「AI에게 정리 맡기기」, which opens the existing Workroom/AI launch with a fixed prompt: commit and push on a new branch, never force-push or reset. Also add 「폴더 열기」.
- Opening the gate (one owner-approved measurement on a disposable private repo) is a separate decision. See Q3.

**Risk / principle:**
- The AI must not push to public repos uncommitted work the person did not choose.
- Results that come back unknown are not resent.

**Verification metric (Tart):** old-Mac VM seeded with 1 dirty + 1 unpushed repo. Time to 「반납 준비 완료」 ≤10 min, with no terminal use.

**Effort:** M. VERIFIED (code); impact is a HYPOTHESIS.

### F5 (P2): The old device identity is never retired, the alias is reinstall-only, and retirement costs 2 clicks per memory

**Evidence:**
- `PortalMemoryDirectory.tsx:948`: "서로 다른 실제 기기를 실수로 묶지 않도록 과거 항목은 절대 자동 선택하지 않는다."
- `:958`: "같은 컴퓨터의 과거 항목과 지금 사용하는 대표 항목을 모두 선택하세요".
- `PortalManager.tsx:436`: "다른 PC의 ID로 바꾸지 마세요. 같은 컴퓨터가 재설치 후 두 개로 보이면…".
- Retirement is per (memory, device): `:903` `rpc('portmgr_set_project_memory_device_retired',{p_memory_id,p_device_id,p_retired})`, a button at `:1799`, and a confirm dialog at `:2091`.
- Nothing deletes or hides a `portmgr_devices` row (grep returns nothing).
- `RemoteDeviceManager.revoke` (`:535-541`) covers only cloud/server hosts (`portmgr_remote_devices`).

**User impact:**
- After migrating, every memory keeps showing the returned Mac as "not in sync".
- Device pickers keep listing it.
- Cleaning up with 30 memories takes 60 clicks.

**Design change:** final step 「쓰던 컴퓨터 은퇴」.
- The person explicitly picks the old device by device_id with a confirmation; it is never auto-picked by name.
- One confirmed batch then calls the existing retirement RPC for every memory that lists that device. Show progress and stop at the first unknown result.
- A device-level "retired" flag for pickers would need DDL in `src/schemaSql.ts` only, with RLS on (M).

**Risk / principle:** device name ≠ identity. Do not auto-resend; RLS unchanged.

**Verification metric (Tart):** after migration, 0 stale-device warnings in 장기기억 with ≤3 clicks.

**Effort:** S (batch) / M (flag). VERIFIED.

### F6 (P2): The legacy "다른 기기 데이터 보기 → 받기(Pull)" path merges projects by name and creates pathless rows

**Evidence:**
- `App.tsx:1982`: `const key = r.name?.toLowerCase();`
- `:2000-2013`: new rows get `folderPath: undefined … commandPath: undefined` "(이 기기에서 직접 설정 필요)".
- An existing same-name project is overwritten with the remote `port`, `deployUrl`, GitHub fields and so on (`:1989-1997`).
- The new-device error toast sends people to this path using 8-character device IDs (`App.tsx:8797`): "기기 ID(…)로 저장된 포트가 없습니다 … 「…연결 설정 → 기기 조회」에서 기기를 고른 뒤 다시 시도하세요."

**User impact:**
- Pathless projects that a novice cannot repair.
- Silent metadata overwrite when two projects share a name.
- Jargon: 포트, 기기 ID, Pull.

**Design change:**
- Point that toast at 「새 컴퓨터로 옮겨 오기」.
- Keep 다른 기기 보기 read-only for novices, and move Pull-apply behind 고급 with an explicit per-project preview.

**Risk / principle:** keeps the spirit of "name is not identity".

**Verification metric (Tart):** new VM restore → 0 projects without `folderPath`.

**Effort:** S. VERIFIED (code); impact is a HYPOTHESIS.

### F7 (P2): Personal data silently stays behind, with no single "not moved" list on the new device

**Evidence:**
- `deviceKeyBackupCatalog.ts:38`: `user-profile.v1` "내 프로필(확인한 개인 선호)".
- `:36-58` lists 17 local data key services: What I Said, prompt guides, workroom turns/threads/schedules, missions, OPS request ledgers, voice history and others.
- `:62`: "모두 옮기지 않습니다 — 이 키로 잠근 기록은 이 기기에만 있어…".
- `userProfileStore.ts:15-21`: `user-profile.v1.enc` + keychain/DPAPI key. No export route was found.
- The new-device notice "사용자 프로필과 「내가 한 말」은 옮기지 않았습니다" (`deviceTransplantChecklist.ts:148`) is unreachable while the gate is closed.

**User impact:** the person's AIs forget confirmed preferences, and Workroom history disappears on the new machine, without warning on the new device. The old-device end box does list "not moved".

**Design change:**
- **S:** show the not-moved list (reuse `deviceReturnEndState().notMoved`) in the new-device stepper.
- **Owner decision Q5:** carry the encrypted user profile inside the key file.

**Risk / principle:** the user-profile store must not be hand-written; it goes through its store API.

**Verification metric:** new VM shows the list. If included, profile entries round-trip at 100%.

**Effort:** S / M. VERIFIED.

### F8 (P2): The best new-device to-do list exists but is locked behind the transplant gate

**Evidence:**
- `deviceTransplantChecklist.ts:68` `GLOBAL_KINDS` covers cli-login, supabase, agent-instructions, phone, ops-mcp, windows-build, windows-ops and personal-data. None of these need a backup manifest.
- `:70-76` lists CLI logins for gh, Claude, Codex, Hermes and agy, with commands where they exist.
- `:143-147` adds Windows-target items.
- `DeviceRestoreSection` hard-codes a shorter list that omits phone re-pair, OPS MCP, AI 공통 지침 and Supabase check.

**User impact:** the new device misses its phone pairing and OPS MCP reconnection until something breaks.

**Design change:** render `buildTransplantChecklist({items:[],sourcePlatform,targetPlatform})` global entries inside 새 기기 복원, and delete the hard-coded duplicate.

**Risk / principle:** none (pure UI).

**Verification metric:** unit snapshot shows the same entries for darwin/win32, and the Tart VM shows the items.

**Effort:** S. VERIFIED.

### F9 (P2): "Touch ID 전용" wording is wrong and scares owners of Macs without Touch ID

**Evidence:**
- `OwnerAuthBridge.m:5`: "(Touch ID, Watch or the Mac password)".
- `:39-40`: `LAPolicyDeviceOwnerAuthentication`.
- `community_seat_write.rs:65`: "소유자 확인(Touch ID·암호)".
- The UI says "Touch ID 전용" (`DeviceRestoreSection.tsx:40`, `deviceReturnCheck.ts:183`, `CommunitySeatsPane.tsx:95,99`).

**User impact:** a Mac mini owner believes they cannot do it. The same assumption led the plan to call these steps untestable in VMs.

**Design change:** wording "Mac 잠금 암호 또는 Touch ID로 확인".

**Verification metric (Tart):** the owner sheet accepts the VM password and returns `OwnerAuthOk`. This also unblocks Tart coverage of key-file and seat steps.

**Effort:** S. VERIFIED (code); VM behaviour is a HYPOTHESIS.

### F10 (P2): The fresh-device restore has two dead ends: no 작업 루트 and a 40-second clone cap

**Evidence:**
- `CommonMemoryProjectsPanel.tsx:172`: `{!roots.length&&<p role="status">이 기기에 작업 루트를 먼저 등록하세요.</p>}` with no action. A grep for default-root creation found nothing.
- `api-server.ts:5787`: `setTimeout(()=>proc.kill('SIGKILL'),40_000)`.

**User impact:**
- A dead end on a new machine.
- Large repositories fail. HYPOTHESIS arithmetic: a 500 MB repo at 50 Mbit/s is 4,000 Mbit ÷ 50 = 80 s, which is more than 40 s, so it is killed.

**Design change:**
- An inline 「기본 작업 루트 만들기」 (`~/AgentsToZ Projects`, editable).
- A clone timeout based on progress (no output for 60 s), with a size hint.

**Verification metric (Tart):** a fresh VM restores a ≥300 MB repo on the first try.

**Effort:** S. VERIFIED (code); impact is a HYPOTHESIS.

---

## 3. Remove / merge / hide candidates

| Candidate | Evidence | Action |
|---|---|---|
| `src/browserDeviceTransfer.ts`, `browserDeviceTransferClient.ts`, `browserDeviceMerge.ts`, `tools/browser-device-relay/`, 13 tests | **Unreachable.** No importer outside the trio and their tests (VERIFIED grep). Moves only Browser Hub profile and space *names* (`browserDeviceMerge.ts:56`). Requires two live peers (`browserDeviceTransferClient.ts:109`), which conflicts with the human decision "두 기기가 동시에 켜져 있을 필요가 없다" (handoff `:15`). Added 41f9e2779 (2026-11-26), last touched 248707af2 (2026-12-12). | **Remove.** If the profile list should move, put the names into the key file payload instead. |
| 「이식」 tab, disabled, plus its closed sentence (`DeviceBackupPanel.tsx:248-253`) | Gated since 0f375b009 (2026-12-07) and never opened. Shows a disabled control and an extra sentence to every user. | **Hide** until the gate opens. Keep one line in the new-device steps. |
| 「백업」 tab | Pushes only file:// remotes while gated (`deviceBackupGate.ts:7-10`). For typical GitHub projects it does nothing useful. Advanced jargon: hidden ref, WIP, plan hash. | **Hide** for novices, or move under 고급, until the gate opens. |
| Hard-coded restore list vs `buildTransplantChecklist` global kinds | Duplicate content that drifts (F8). | **Merge** into one source. |
| 「다른 기기 데이터 보기 → 받기(Pull)」 (`PortalManager.tsx:461-505`, `App.tsx:1965-2028`) | Legacy name-matching import (F6). Duplicates memory import. | **Hide** apply-Pull behind 고급. Keep read-only viewing. |
| Three entry points (Settings › 데이터 card, tools button, onboarding) | None of them link to migration (F1). | **Merge** into one 「컴퓨터 옮기기」 entry shown in all three. |
| Tab names 반납 점검 / 인증키 파일 / 이식 | Jargon for novices. | **Rename** to 「이 컴퓨터 떠나기 준비」 / 「키 옮기기 파일」 and hide 이식. |

## 4. Looks fine (do not spend effort here)

- **Key file cryptography** (VERIFIED, `deviceKeyBackupCrypto.ts`):
  - scrypt N=2^17, r=8, p=1 (`:26`) with a memory cap of 256 MB (`:34`).
  - AES-256-GCM with AAD over the header (`:131-139`).
  - Limits of 1 MB and 128 entries (`:28-29`).
  - A wrong passphrase and a tampered file give the same error (`:12,60`).
- **Return check honesty** (VERIFIED):
  - It is read-only (`DeviceReturnCheckSection.tsx:9-24,101`).
  - It shows ✅ only when every section passes (`deviceReturnCheck.ts:281`).
  - Failures show ⚠️ 「확인하지 못함」.
  - Credential rows show only names and present/absent.
- **Owner confirmation and screen-only execution** (VERIFIED): the key file and seat writes need an OS owner sheet. Non-macOS returns an explicit error (no fire-and-forget).
- **Identity alias guards** (VERIFIED):
  - member-only, self/cycle/depth checks (`remoteDeviceSql.ts:416-443`);
  - never auto-selected (`PortalMemoryDirectory.tsx:948`).
- **Several memories imported at once:** merged as 82774f512 (2026-12-12) and stops at unfinished items (VERIFIED). This is handoff §1.
- **Transplant checklist:** OS-aware shell quoting (`deviceTransplantChecklist.ts:2,87-93`). Ready for Windows once reachable.
- **Tests:** 353 test cases across 27 `tests/device-*` and `tests/browser-device-*` files (count VERIFIED; not run). Some of these files, such as device-name, device-notify and device-health, are unrelated to migration.

## 5. Deliverable 1: per-device data inventory

Legend for "how it moves today": **auto** (Supabase sync), **memory** (memory import / clone), **file** (key backup file), **transplant** (gated, closed), **manual**, **not moved**.

| Category | Where stored (VERIFIED unless marked) | How it moves today | Gate / platform limit | Novice steps today |
|---|---|---|---|---|
| Registered projects (rows + absolute paths) | `APP_DATA_DIR/ports.json` (+.bak/.lock, ports-save-audit.jsonl); Supabase `portmgr_ports.device_id` (`schemaSql.ts:1509`) | **memory** for memory-linked GitHub projects (new path under a 작업 루트). Legacy Pull: name match, blank paths (`App.tsx:1982,2000`). Transplant closed. | Projects that are not memory-linked or not GitHub: manual. | 새 기기 복원 step 1 (needs 작업 루트 and GitHub login) |
| Project folders, git repos, uncommitted work, worktrees | Disk under the user's roots | Via the person's own GitHub remote only. Hidden-ref backup sends file:// only (`deviceBackupGate.ts:7-10`). Worktrees not recreated by memory import (HYPOTHESIS). | Gate closed. Non-git folders manual (`deviceReturnCheck.ts:132`). | Commit and push every ⚠️ project by hand |
| `.agent-memory` files | In each project folder; Supabase `portmgr_project_memory_revisions/heads/journal…` | **auto** (Push) + **memory** (`pullProjectMemory`, `api-server.ts:5793`) | Needs a GitHub URL in the cloud record (`deviceReturnCheck.ts:154`) | Push in the memory panel; import on the new device |
| OPS control folder / profile | Registered OPS folder (git) + `APP_DATA_DIR/control-profile/binding.json` (`control-profile-server.ts:65`) | Restore offer (`ControlProfilePanel.tsx:213`). Seed read only from a registered AgentsToZ_byCS source folder (`control-profile-server.ts:51-60`), or an OPS-named registered folder (`:66-71`). | Developer-only seed path. Needs GitHub access (`:40`). | Unclear for non-developers (HYPOTHESIS) |
| What I Said | `APP_DATA_DIR/what-i-said` (encrypted, key `what-i-said.v1`); optional `portmgr_what_i_said_prompts` | **auto** when remote upload is consented (`whatISaidRemotePolicy.ts:8,16-17`). The local copy is **not moved** (`deviceKeyBackupCatalog.ts:36,62`). | — | None |
| User profile (confirmed preferences) | `user-profile.v1.enc` + keychain/DPAPI key (`userProfileStore.ts:15-21`) | **not moved** | — | None (F7) |
| Workroom turns/threads/schedules, missions, work packs | Encrypted local stores (`deviceKeyBackupCatalog.ts:40-47`) | **not moved** | — | None |
| Prompt guides | Local encrypted (`prompt-guides.v1`) + Supabase `portmgr_prompt_guides` | Published or shared guides: **auto**. Local-only guides: **not moved**. The desktop bar can import local → shared (`SharedPromptGuideBar.tsx:8,22`). | — | Import local guides before leaving (not prompted) |
| Bookmarks / portal items | `APP_DATA_DIR/portal.json`; Supabase `portmgr_portal_items` (device_id index, `schemaSql.ts:3207`) | Per device. Moves only through legacy Pull (HYPOTHESIS). | — | Unclear (HYPOTHESIS) |
| AgentsToZ Browser profiles + saved site logins | Profile list file (`browserHubProfileStore.ts`, `browserHubProfileSync.ts:16-19`); logins in keychain | **not moved** ("새 기기의 각 프로필에서 다시 입력하세요", `DeviceRestoreSection.tsx:24`). The P2P transfer is unwired. | — | Recreate profiles; log in again |
| API keys: Tavily, Jev, voice OpenAI/Gemini, KAT | Keychain (handoff §3; catalog `:73-77`) | **file** | Mac only (`device_key_backup.rs:93-94`). Tavily/Jev can be entered only on Mac (`ownerKey.ts:15`). | Passphrase file → USB → import (owner sheet on both) |
| Project GitHub token (AgentsToZ-managed) | `com.agentstoz.platform-cli.v1` | **file** (catalog `:78`) | Mac only. Not used by the restore clone (`api-server.ts:5787`). | Same as above |
| CLI logins: gh, Claude, Codex, Hermes, agy, other platform-cli providers | Each CLI's own store | **not moved**; re-login (catalog `:80-82`, checklist `:70-76`) | The checklist is gated | Five external logins, no buttons |
| `agentstoz-api` keychain items | `service: 'agentstoz-api'` | **not moved**; "decide" (D-3) (catalog `:91`) | Owner decision pending | Tick an acknowledgement |
| Local data encryption keys (17 services) | Keychain / DPAPI | **not moved** by design (catalog `:62`) | — | — |
| Device identity keys (community anchor, Control XPC, agent-dialogue) | Keychain | **never**; the new device registers fresh (catalog `:85`) | — | Join the community; get approved |
| Community seat ("3호") | Supabase seat records | Label moves through 「비우기」 then 「바꾸기」 (`CommunitySeatsPane.tsx:95`) | Mac owner sheet only. Windows cannot write seats or be a candidate (`:134`). | ≈8 clicks across both devices |
| Remote-control pairings (iPhone, QR, relay) | Supabase `portmgr_remote_control_pairings/hosts`; local keys `community-mobile-control-data.v1`, `ios-remote-switch.v1` | **not moved**; re-pair (`deviceTransplantChecklist.ts:141`, gated) | — | Not told (F8) |
| OPS MCP connections in external apps | Each app's config | **not moved**; reconnect (`:142`, gated) | — | Not told (F8) |
| Screen registration | Per device (Screen helper, `screen-workroom-bonjour.pid`) | **not moved** (HYPOTHESIS) | Mac only | Re-register (HYPOTHESIS) |
| Notification settings | `APP_DATA_DIR/device-notify` | **not moved** | — | Set again |
| App settings: theme, language, default AI | WebView localStorage: `agentstoz-appearance-theme` (`appAppearance.ts:2`), `portmanager-lang` (`i18n.ts:5`), `agentstoz-workroom-default-agent` (`workroomDefaultAgent.ts:12`); `computer-use-effort*.json` | **not moved** | — | Set again |
| Workspace roots | `APP_DATA_DIR/workspace-roots.json` (`api-server.ts:5768`); Supabase `portmgr_workspace_roots` | **not moved**; must be registered first (`CommonMemoryProjectsPanel.tsx:172`) | — | Dead end without a button (F10) |
| Supabase connection and device_id | `portal.json` (`deviceId`) | New device runs onboarding and gets a new id | — | Other lanes (L1/L2) |
| Tailscale | System Tailscale login (`src-tauri/src/tailscale_connection.rs`) | **not moved** (HYPOTHESIS) | — | Log in again |
| LaunchAgents | `~/Library/LaunchAgents` (`scripts/install-api-launch-agent.sh`, `src-tauri/src/work_mode/lid.rs`) | Per device; recreated by the features that install them (HYPOTHESIS) | Mac only | — |

## 6. Deliverable 2: is there one guided flow?

**No** (VERIFIED, F1).

| Device | Clicks (code-derived HYPOTHESIS; §1) | Also needed | Surfaces |
|---|---|---|---|
| Old Mac | ≈14 | 2 typed fields, 2 OS sheets, hand git work, 2N retirement clicks | 3 |
| New Mac | ≈21 | 1 typed field, 2 OS sheets, 5 external logins | 4 |

**Blockers:**
- `DEVICE_TRANSPLANT_OPEN=false` (`deviceBackupGate.ts:17`).
- Restore is only a list of links (`DeviceRestoreSection.tsx:14`).
- Wrong credential order (F2).
- Windows has no key file or seat path (F3).
- Local wipe is not implemented (grep returns nothing).
- No old-device retirement (F5).

**Tart assumption to correct:** the owner-auth steps are probably runnable in a Tart VM with the VM password (F9; HYPOTHESIS to verify first). Windows parity cannot be verified in Tart; use 2호.

## 7. Deliverable 3: what happens to the old device identity

| Item | What happens | Evidence |
|---|---|---|
| Retire | Nothing automatic. Per-memory 「확인 대상에서 제외」 only (2 clicks × N). | `PortalMemoryDirectory.tsx:899-911,1792-1799` |
| Alias old→new | Not used for migration. The alias is explicitly for the **same computer reinstalled**, and the UI forbids auto-selection. It is also read for remote-control metadata. | `PortalMemoryDirectory.tsx:948,958,974`; `PortalManager.tsx:436`; `api-server.ts:18811-18860` |
| Seat | Manual 「비우기」 on a Mac. The label "3호" survives for 「바꾸기」. | `deviceReturnCheck.ts:271`; `CommunitySeatsPane.tsx:95` |
| Remote-control / pairings revocation | No desktop revoke. `RemoteDeviceManager.revoke` covers only cloud/server hosts. | `RemoteDeviceManager.tsx:535-541` |
| Supabase rows | `portmgr_devices`, `portmgr_ports` (that device_id), memory-device rows and community membership all remain. No UI deletes or hides them. | grep returned nothing |
| Local data on the old disk | Remains. Wipe not implemented. | grep returned nothing |

## 8. Deliverable 4: handoff §4 status on origin/main

| §4 item | Status | Evidence |
|---|---|---|
| 1 반납 점검 | **Implemented on Mac**; on Windows it runs but cannot reach "ready" when keys exist | d3c0f0107, 7ce425f46 and follow-ups through a2e28dcb1 (all 2026-12-12); `deviceReturnCheck.ts:259,281` |
| 2 인증키 파일 | **Implemented on Mac**; Windows blocked (export and import) | d3c0f0107, 2c04a698d, e97282ff8, dafe98421, 25d6e00eb; `device_key_backup.rs:93-94` |
| 3 GitHub hidden-ref measurement | **Not done** | `deviceBackupGate.ts:10` still `false`; last changed 0f375b009 / 899918e1b (2026-12-07) |
| 4 새 기기 복원 screen | **Partial**: a "minimal" list of links (`DeviceRestoreSection.tsx:4-7`); several-memory import merged (82774f512) | — |
| 5 로컬 기기 삭제 | **Not implemented** | grep returned nothing |
| 6 Windows parity | **Not implemented**: no Hello/DPAPI key file, no Windows seat write | `community_seat_write.rs:103-104`; `device_key_backup.rs:93-94`; no commits |

Nothing in these files has changed since 2026-12-12 (VERIFIED from git log).

## 9. Deliverable 5: smallest change for one guided old→new Mac migration

**Scope:** UI orchestration only, over existing routes. No DDL, no opening of the gate, no new cloud store. Estimate (HYPOTHESIS): **20–27 h**. UI and tests can run in parallel with the Tart setup.

**1. Stepper in `DeviceBackupPanel`** (6–8 h)
- Two modes, 「이 컴퓨터 떠나기」 / 「새 컴퓨터로 옮겨 오기」, each listing its steps with status and an inline action.
- Remember the current step when the new-project modal closes.
- Default to restore mode when the device has 0 projects.

**2. Entry points** (1–2 h)
- One card in Settings › 데이터.
- A button on the last screen of `AdditionalDeviceWizard`.
- The existing tools button.
- The `App.tsx:8797` toast points here.

**3. Restore order** (1–3 h)
1. Key file import.
2. GitHub sign-in check with a button.
3. Create a default 작업 루트 if there is none.
4. Memory import, all GitHub-linked items preselected.
5. Global checklist items (F8): CLI logins, phone, OPS MCP, AI 공통 지침.
6. Seat 바꾸기, inline when on a Mac.
7. 「쓰던 컴퓨터 은퇴」 batch (F5).

**4. Old-device side** (3–4 h)
- Per-project 「AI에게 정리 맡기기」 and 「폴더 열기」 (F4).
- Inline 「지금 Push」 for not-backed memories.
- Inline seat 「비우기」.

**5. Wording** (1 h)
- "Mac 잠금 암호 또는 Touch ID" (F9).
- Plain-language step names.
- A "옮기지 않는 것" list (F7).

**6. Clone fixes** (1–2 h): a progress-based timeout and an actionable failure message (F2, F10).

**7. Tests + Tart run** (7–10 h)
- Unit and e2e for the stepper.
- Two macOS VMs from one `tart clone` base. Measure clicks, first-try restore success, time to "ready", and stale-device warnings = 0.

**Owner-attended (stays manual by design):**
- Every owner auth sheet.
- Choosing and remembering the passphrase.
- Physically moving the key file.
- External OAuth logins: GitHub, Claude, Codex, Hermes, agy.
- Choosing which old device to retire (explicit confirm).
- Approving the disposable private GitHub repo for any measurement or test.
- Any future local wipe (two confirmations, per handoff §4-5).

**Not covered (needs separate decisions):**
- Windows key/seat parity (L).
- Opening transplant (gate).
- Moving the user profile.

## 10. Open product questions (owner)

1. **Retire old device:** should the old device be retired automatically at the end of migration, for all memories in one confirmed step? Should it also be hidden from device pickers (needs DDL in `schemaSql.ts`)?
2. **Local wipe (§4-5):** is it still wanted? If yes, confirm the scope: app data, keychain items, CLI logins and community link; project folders kept.
3. **Transplant gate:** approve the one-time GitHub hidden-ref measurement to open transplant? Or retire transplant/backup and rely on "AI commits and pushes" plus memory import? The transplant code is large and has been closed since 12-07.
4. **Windows parity:** the next machine is a Windows PC. Do Windows Hello + DPAPI for the key file and seats now (L), or accept "retype keys" with an acknowledgement for now (S)?
5. **User profile:** should the confirmed personal profile (`user-profile.v1`) travel inside the encrypted key file? Phase 1 excluded local-data keys, but the profile is small and high-value for novices.
6. **`agentstoz-api` (D-3):** what are these items, and should they move?
7. **Tart capacity:** with 47 GiB free, is running two VMs from one base acceptable? `tart clone` is copy-on-write on APFS, but the base image itself is large (HYPOTHESIS; check before pulling).
8. **Browser transfer:** may the unwired browser device transfer and its relay be deleted?
