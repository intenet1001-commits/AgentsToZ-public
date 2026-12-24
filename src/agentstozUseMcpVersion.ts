import buildInfo from '../build-number.json';

/**
 * The agentstoz_use MCP server's reported version. It used to be a hard-coded
 * "1.20.0" that never moved, so an AI still running an MCP process from an
 * older app build was indistinguishable from a current one. The tool contract
 * part stays semver; the build number (bumped on every release and embedded by
 * `bun build --compile`) goes in the build metadata.
 */
/**
 * 1.21.0: send_workroom_keys, wait_workroom_session, close_workroom_session; start instruction/foreground/reuse; read view.
 * 1.22.0: open_dashboard portId (focus a project); self:true for the calling Workroom; retry-safe reuse and keys;
 *         shift-tab left the key allow-list and a leading ! is refused in instructions.
 * 1.23.0: register_existing_project for a direct child of a registered workspace root.
 * 1.24.0: opt-in cross-device OPS/project dialogue peer, invitation, send and bounded wait tools.
 * 1.25.0: explicit local Workroom shared-shell command and bounded output read tools.
 * 1.26.0: 30-day mutual dialogue pairing — pair_dialogue_peer, list_dialogue_pairings,
 *         revoke_dialogue_pairing. A paired couple opens rooms without a per-room approval and its
 *         invitations are joined by the host; every pairing itself is approved in the app.
 * 1.27.0: the community — community_status and enter_community. One standing group room per Control
 *         profile: a device enters once in the app and then talks with every other member without
 *         invitations. Leaving or closing it is refused for AI connections.
 */
// 1.28.0: 테스터 제안 읽기(`list_tester_proposals`)와 받아들이기(`accept_tester_scenario`) 두 도구 추가.
// 1.29.0: OPS 워크룸 이름 작업 — `read_ai_label_job`·`submit_ai_labels` 두 도구 추가.
// 1.30.0: 페르소나 — `get_tester`가 페르소나 요약을 싣고, `start_tester`의 profileId "personas",
//         `prepare_tester_handoff`의 mode "explore"+personaId(탐색 **초안**, 판정 없음).
// 1.31.0: `open_code_app` — agy가 앱 표면에서 Antigravity 앱을 띄운다(실행만, projectApplied=false),
//         선택 `task`(4,000바이트, 앞 ! 거절): Codex는 새 대화 입력칸에 채우고 보내지 않는다(taskApplied=prefilled),
//         다른 앱·Orca는 받지 못한다. Codex mode `new` 추가. 호스트는 taskApplied를 되돌려 주고, 없으면 HOST_OUTDATED.
// 1.32.0: independent meta common memories, project assignments, candidate proposals and bounded recall.
// 1.33.0: goal-specific cloud memory, pinned project bindings and portable managed SDK projects.
// 1.34.0: cloud source catalog/full entry reads, per-device common-memory project plans and durable result checks.
// 1.35.0: unified cloud knowledge, guarded legacy migration and project memory links.
// 1.36.0: CLI account profiles/default selection and account-bound Workroom sessions.
// 1.37.0: shared-topic OPS draft preparation and read-only update advice in parity with the app.
// 1.38.0: cloud-only source entry reads and topic discovery; evidence-bound proposals and batch human review.
// 1.39.0: common memory is the knowledge linked to long-term memories by memoryId — recall_common_memory takes
//         {memoryId|portId, query} (echo mode "memory", else HOST_OUTDATED), inspect_project_memory_links takes memoryId;
//         the five meta tools and the migration preview/execute tools left tools/list (the host still accepts them);
//         the host refuses AI knowledge review/accept/save-entry/import; list and inspect read only the requested page.
//         Knowledge requests name the group groupId and a long-term memory memoryId (recall {memoryId}, propose-entry's
//         source); the original top-level memoryId-as-group form still parses. The goal/publication tools say they are legacy.
// 1.41.0: common persona templates and reviewed project journey/check extensions.
// 1.42.0: read-only project test-set composition and contextual actor/scenario proposals.
// 1.43.0: cross-device OPS task admission, receiver-side Workroom and explicit result receipts.
// 1.44.0: bound Workroom task-thread progress, questions and actual result publication.
// 1.45.0: project platform-CLI accounts and reviewed, retry-safe GitHub pushes.
// 1.46.0: authenticated project-local historical user-instruction recall, bounded and read-only.
// 1.47.0: cross-agent @/# guidance, bounded role-specific memory references and typed product USE calls.
// 1.48.0: project Workroom USE preparation and explicitly connected generic app action catalogs.
// 1.49.0: 팀 작전 — create/read/wait/report/close team tools: members in their own worktrees, optional per-member model,
//         a leader-merges ledger (src/workroomTeam.ts). A host without action workroom-team answers HOST_OUTDATED.
// 1.50.0: explicit Workroom page grants with bounded observe/click/fill and outcome receipts.
// 1.51.0: workroom_browser observes same/cross-origin frames and open shadow roots (closed ones reported), and adds
//         select (receipted), scroll, bounded wait and a returned-only screenshot (image content).
// 1.52.0: workroom_browser tabs (this Workroom's own tab set only) and switch-tab within that set.
// 1.53.0: workroom_browser wait selectors take only tag/#id/.class parts (no attribute or state test) and match displayed,
//         non-password/hidden/file elements; option lists report moreOptions and truncated options, selectable as shown.
// 1.54.0: create_team members take an optional effort (low/medium/high pins it; omitted = 에포트 자동 from the member's task).
// 1.55.0: team merge questions belong to the checkout the team was cut from (read_team `merged`, close_team's branch
//         deletion — a leader in a linked worktree merges there); read_team members also read `exited` and `unknown`;
//         close_team reports per-member `kept-error` with an `error` and keeps the team open; a retired create
//         requestId is refused (WORKROOM_TEAM_REQUEST_ID_RETIRED) instead of starting a second team.
// 1.56.0: create_team members take an optional role ('reviewer' = read-only member that reviews the workers' branches
//         and reports findings; default worker).
// 1.57.0: create_team members take an optional sessionId: an open Workroom joins (brief typed once, no new worktree,
//         never closed or removed by close_team, whose outcome says `kept`); refused before any side effect otherwise.
// 1.58.0: workroom_browser request-human records a bounded local waiting notice under the current grant/epoch,
//         with an optional HTTP(S) address for open-page; only the person may navigate there.
// 1.59.0: a joining sessionId is judged by that session's checkout root (not the folder it was registered in), one
//         checkout holds one worker, no two members share a branch (nor the base branch), a session on an open team
//         needs that team closed first whatever it waits for, and the request must come from the leading Workroom.
//         sessionId follows the terminal's own id rule (^[A-Za-z0-9_-]{8,160}$) so a brief is never refused mid-submission.
// 1.60.0: explicit project launch choices and live external team-member bindings.
// 1.61.0: read-only, project-scoped recall of locally confirmed personal preferences, separate from OPS and history.
//         Team views return settledCursor for per-reader wait(afterCursor), independent of the legacy settled count.
//         Internal team-member output cursors bind to a session and reset only through verified resumeFrom lineage.
//         Team leader targets are retained when supplied, so verified leader resumeFrom continuations keep their role.
// 1.62.0: native human-approved Mac window control, scoped to an MCP connection with no global pointer input.
// 1.63.0: bounded, project-scoped local user instruction history with dated paging.
// 1.64.0: model-specific explicit team effort choices, including agy model variants.
//         Restart read-only recovery output (EXTERNAL_HOST_RESTART_READ_ONLY) never authorizes send, reveal or close.
// 1.65.0: approved-window image capture and capture-bound AXPress click on agentstoz_use_computer. Control advertises
//         its operations; an older Control refuses capture/click with control-update-required. New refusal reasons
//         name screen consent, Screen Recording, image size and unobserved coordinates. History pages read 50 rows.
// 1.66.0: separate native v2 desktop/application consent and connection-scoped computer session tool.
//         Scope capability comes from the installed Control; old window grants remain v1 only.
// 1.67.0: team_member operation keys (leader only, managed orca-worktree members) and the per-app-member
//         computerUseApprovals opt-in on create_team. A computer session never acts on the caller's own host app.
// 1.68.0: dated history pages are dense, origin-filtered, traversal-aware and report incomplete reasons.
// 1.70.0: dated history separately verifies the requested end against the scan receipt.
// 1.71.0: computer-session action receipts may carry optional, bounded guardSamples (HID idle age, time since the action's
//         own event, counter changes; no input, screen or token content). Diagnostic only: parameters, permissions,
//         input meaning, states, halt and replay are unchanged, and no value proves who caused an input.
// 1.72.0: computer-session request-access (no fields) asks Control for the scope the person switched on in the app.
//         It is refused while the switch is off; the person still approves each request with Touch ID or password.
// 1.73.0: a refused computer-session receipt may carry guardReason, the Control guard check that refused it (a code,
//         beside the unchanged reason). From its own foreground host app an AI may focus-app to another app; every
//         other input into the host stays refused.
// 1.74.0: list_dialogue_pairings says waiting-me when only the peer accepted; send_dialogue_message's recipientCount
//         counts offline joined members; create_team still starts a Workroom member whose AI lacks agentstoz_use and
//         report_team_task manual: true lets the leader transcribe it ([리더 전사 · manual]), never over its own report.
// 1.75.0: platform_cli adds account switching for AI chats: native-status / native-switch / native-git-setup change this
//         Mac's own gh·supabase·vercel login, and login-start / login-add-start / login-status / login-code /
//         login-cancel / archive add and remove accounts through the person's browser sign-in (email, loginId, code);
//         login-add-start never changes this Mac's account. everywhere-set {enabled} turns project accounts on or off
//         outside Workrooms (every terminal and git on this Mac); native-status / project report it as everywhere.
// 1.76.0: agentstoz_use_computer_session reaches another community Mac without a Workroom: optional device (a community
//         deviceId; an endpointId from list_ops_devices is converted), operation devices, and observe capture (the same
//         observation captured in one round trip). Only that Mac's whole desktop under its person's standing allowance;
//         nobody there is asked. Remote right/double click, scroll and drag follow the local rules (D11). The tool text
//         stays under 2,000 characters with the remote rules first. A remote receipt reports an actual receipt or
//         not-run (reason stale|clock|busy|session-ended|receiver-off|blocked|unseen), in-progress, or unknown-final
//         (reason boot-changed|evicted|evicted-range|window-passed|not-this-connection) - the receiver's raw `unseen` and
//         `evicted` are judged by remoteReceiptVerdict and never shown as "not run" without same-connection,
//         same-boot, in-range evidence. Remote failures carry a code and an outcome (not-run | unknown | state-unknown |
//         read): REMOTE_DEVICE_UNKNOWN, REMOTE_SELF, REMOTE_PROFILE_REQUIRED, REMOTE_NOT_IN_COMMUNITY,
//         REMOTE_HOST_OUTDATED, REMOTE_UNSUPPORTED, REMOTE_SENDER_UNSUPPORTED, REMOTE_BLOCKED_BY_PERSON,
//         REMOTE_DEVICE_BLOCKED, REMOTE_NEEDS_STANDING, REMOTE_APP_SCOPE_ACTIVE, REMOTE_PEER_NOT_READY,
//         REMOTE_RECOVERY_REQUIRED, REMOTE_NO_ANSWER, REMOTE_BAD_ANSWER (an unreadable or mismatched answer to a read),
//         REMOTE_UNKNOWN_OUTCOME (an input: it blocks further input to that device, REMOTE_BLOCKED_BY_UNKNOWN, until its
//         receipt settles; never resent), REMOTE_STATE_UNKNOWN, REMOTE_ID_BOUND_ELSEWHERE (a grant or requestId claimed for
//         another device or this Mac; claiming alone does not prove dispatch), REMOTE_SESSION_RESTARTED, REMOTE_SESSION_MISSING, REMOTE_SESSION_PENDING,
//         REMOTE_NOT_RUN (a refusal the other Mac claimed without a code), REMOTE_BAD_REQUEST, REMOTE_PART_LOST,
//         REMOTE_LOOP_TARGET, REMOTE_DESKTOP_CLIENT, REMOTE_CHAIN_DENIED, REMOTE_RATE_LIMITED; and this MCP's own
//         AGENTSTOZ_USE_HOST_OUTDATED when this Mac's AgentsToZ predates the remote route (nothing then runs here
//         instead) and AGENTSTOZ_USE_HOST_UNAVAILABLE when it is not running (nothing sent). The MCP server instructions
//         are unchanged.
// 1.77.0: signed Control also refuses the known remote-desktop viewer list as a target and excludes it from scoped
//          captures. Returning input from its floating bar requires the button's own single hardware click; remote
//          desktop and accessibility presses cannot hand input back. Device names are display-only, not key proof.
//          Optional click axOnly and capture maxBytes fail closed on older Control; existing calls retain their behavior.
// 1.78.0: remote devices names an empty community list; a person-held scoped grant reports person-has-control to another AI,
//          and MCP guidance distinguishes a pre-approval busy refusal from an unknown outcome or a person's refusal.
// 1.79.0: common-authenticated remote Teams, receiver-selected project allowlist and opaque remote execution proxies.
// 1.80.0: combines remote Teams with the public release's opt-in one-hop OPS/DEV memory relations and
//          bounded personal-preference selection explanations; preserves both optional recall extensions.
// 1.81.0: set_workroom_effort — a person's session-only effort choice for another Workroom session of the same
//          project (never the caller's own): read returns choices and a binding, set applies the chosen level through
//          that CLI's runtime control and reads it back. ask=true lets this server show the choices to the person through
//          the client's MCP elicitation (form) and apply only their pick. A host without the action answers HOST_OUTDATED.
// 1.82.0: phase-driven desktop effort workflow over an existing, separately approved local Computer Use connection.
//          The person binds the app/conversation in Main; agent screen reports never claim effective wire effort.
// 1.83.0: community OPS answers from this Mac's own memory and git. read_project_git is a read-only local git view of
//          a registered project (fixed argv; no fetch, write, hooks, diff bodies, remote URLs or identities) and is
//          pre-approved for OPS workers. OPS tool failures carry outcome not-sent | answered | unknown, and a pre-send
//          community refusal names the gate (COMMUNITY_COMPONENT_* / COMMUNITY_ACCESS_* / COMMUNITY_RELAY_*).
// 1.84.0: remote tester shards — run_tester_shards splits a registered project's tester profile across community Macs
//          (community membership is the consent, like Workroom terminals) and wait_tester_shards reads each device's
//          per-check verdicts. Only a pushed commit is sent; each receiver matches the project by its own origin, runs
//          the manifest's checks in a disposable worktree with no AI, and an older Mac answers TESTER_SHARD_HOST_OUTDATED.
// 1.85.0: open_code_app task on an Orca surface — Claude, Codex and Antigravity start in a new Orca tab with the task as
//          their first message (taskApplied=initial-prompt; an existing tab is never typed into). Hermes on Orca still
//          refuses task. An older host refuses an Orca task (AGENTSTOZ_USE_CODE_APP_TASK_SURFACE_INVALID), never drops it.
//          computer_session with device: REMOTE_PEER_NOT_ENROLLED names a Mac listed by devices (the agent room) that never
//          registered for remote features in its Viewer; nothing is sent. A refusal of this Mac's own community gate is
//          REMOTE_NOT_IN_COMMUNITY with that gate's wording, no longer REMOTE_BAD_ANSWER.
// 1.86.0: desktop_effort boundary names its target app (bundleId) and conversation; the person's per-connection form
//         became one switch 「컴퓨터 유즈로 에포트 자동 조절」, and status says whether it is on.
// 1.87.0: computer_session click, key and type-text take an optional applicationId (from the same observation): the input
//         goes to that app in the background while the person keeps another in front, even the caller's own host. An aimed
//         click lands only on that app's control under the point (Electron's accessibility tree is turned on first) and never
//         by pointer while another app is in front (ax-target-unavailable). A coordinate without capture:true says so.
//         An older host refuses applicationId on these operations, never drops it.
// 1.88.0: computer_session click takes an optional pointer:true — the real pointer even on an accessible control, for a
//         left click that came back dispatched-unverified with no change on a fresh observation (Grok Bot ignored the
//         Accessibility press on its bot list, 2026-11-07). Front app only, under the existing pointer guards; never with
//         axOnly. An older host or Control refuses pointer, never drops it.
// 1.89.0: project_status adds openSessions — the AI conversations open on this Mac for the project and its linked worktrees,
//         from the same rows as 「열린 AI 세션」 (agent, where, live/recent, state, minutes, worktree; no titles, paths or content).
//         Grok Bot could list only Workroom sessions and answered that it could not tell whether DEV was open in Orca
//         (2026-11-07). An older host simply has no openSessions key.
// 1.90.0: list_ops_devices rows carry the device platform (darwin | win32 | linux | null); submit refuses a known
//         Windows PC or Linux receiver as not-sent (OPS_REQUEST_RECEIVER_NOT_MAC) and ask_community_ops skips it
//         (not-mac), instead of a transport failure that read «not approved».
// 1.91.0: get_control_profile adds thisDevice — the answering device's own AgentsToZ build, bundle version, platform and
//         MCP contract. 3호's OPS could not tell 1호 its app version (no tool read the installed app, 2026-11-07); an
//         older host simply has no thisDevice key.
// 1.92.0: start_ops_thread — a receiving OPS worker hands a task's project work to that project's 업무 스레드, owned by the
//         device that sent it (after create_project when the task asks for a new project; both now pre-approved for
//         workers). get_ops_request_threads reads those links for a task this Mac sent; an older receiver answers
//         supported:false. A room's instruction ran inside the OPS worker before, with no progress, questions or memory.
// 1.93.0: desktop_effort is on by default (a missing switch file means on; only the person's saved off, or an unreadable
//         file, is off). A person's own model/effort change stops that conversation for every AI connection, not only the
//         one that saw it. receipt with the original taskId settles an unknown or expired input once the native receipt shows
//         its result (the next boundary starts afresh, never a replay). A newer boundary replaces an abandoned observation at
//         once, and finished phases are pruned instead of ending a connection after 64. computer_session status names the
//         phase tool while the switch is on.
// 1.94.0: scope access can persist across restarts, and request-access respects Control's automatic-approval pause.
// 1.95.0: ceo_profile checks or recalls the user's shared community operating preferences.
// 1.96.0: computer_session observe takes elements (and bundleId): one app's visible Accessibility elements as text, with
//         refs, instead of the app list; act {ref, action[, text]} works one in the background (press, type, set-value,
//         clear, check…) and reads state back to confirm. This Mac only, and only with a Control that lists scope-act.
//         find keeps the lines holding a text and waitMs/gone waits for one to appear or go; choose picks a pop-up option by
//         title; a window ref takes raise, minimize and menu "File>Save" (walked by title, nothing read out).
// 1.97.0: computer_session act takes a window's geometry: move (x, y: new top-left in the displays' global points), resize
//         (width, height), maximize (the free part of its display) and restore (a minimized window); kept wholly on one display
//         and read back. A window line of an elements reading carries its frame; a minimized window is listed by title. Only
//         with a Control that announces elementFeatures ['windows']; an older one is neither asked nor sent any of it.
// 1.98.0: computer_session act takes observeAfter:true — the same app's elements read again right after the act (the same
//         find), returned as after {observationId, observation}: one call instead of act + observe. Only after a settled
//         receipt; a failed reading is afterError beside the receipt. The host's alone: Control is never sent it.
// 1.99.0: agentstoz_use_desktop_effort — an AI inside the target app (or with an unreadable host) sends boundary with that app's
//          bundleId (conversation optional) and gets helperJob: AgentsToZ hands it to an 에포트 도우미 Workroom (the other
//          vendor's CLI in OPS). New operation claim(jobId) for that helper; report/screen accept running (an unnamed
//          conversation must be visibly running). A helper never focuses the app; a target not in front is held. The own
//          app is set for its next request: planning high, implementation medium (or the task's words); verification,
//          handoff and a repeated level make no job.
// 1.100.0: account_vault request-entry/status route credential-free metadata to a local Workroom card.
//          This first version had native secure input only, before login and automatic filling were added.
// 1.101.0: account_vault adds native login approval and one-use password/mail-code requests.
// 1.102.0: community announcements add per-device acknowledgement.
// 1.103.0: personal-profile recall pagination and connection-bound conversational review/update.
// 1.104.0: ceo_profile recall adds ceoRole — the CEO's standing role as the person's one channel to every device.
// 1.105.0: open_code_app's prefilled Codex draft returns taskSubmission (awaiting-submit) with a statusCall. Local
//          computer_session status and request-access take an optional applicationBundleId that checks, or requires, the
//          person's exact app scope (never desktop) and grants nothing. Other scopes and remote calls are unchanged.
// 1.106.0: an unknown computer_session input no longer waits for a person's review (the person's decision: the grant is
//          the consent). A new observe settles it; request-access is never refused for it; an unknown receipt carries
//          guidance. The rule: never replay it unless a new observe shows it did not happen, then under a new requestId.
// 1.107.0: computer_session adds request-secret {requestId, purpose} (this Mac only): Control's own window takes the
//          person's password and types it into the focused secure field; the AI gets one result, never the value.
// 1.108.0: local Helpdesk tool setup opens a protected input window without exposing tool keys.
// 1.109.0: guided mailbox setup opens the app and returns a connection count without mailbox addresses.
// 1.110.0: Helpdesk can open GitHub home in the existing AgentsToZ Browser profile and return a navigation receipt.
// 1.111.0: agentstoz_use_ios_automation — status/start/stop of one kept-alive WebDriverAgent for a USB iPhone, so Appium
//          reuses it through appium:webDriverAgentUrl and iOS stops asking the passcode each session. start needs the
//          person to enter the passcode on the iPhone once. An older host answers the action as not allowed.
// 1.112.0: desktop_effort returns the originating conversation's latest screen-confirmed effort transition.
// 1.113.0: Desktop and Workroom tools accept conversation-scoped model and effort pairs; Codex desktop reads next-turn context.
// 1.114.0: desktop_effort reports the active Codex pair and checks next-turn runtime after automatic effort changes.
// 1.115.0: get_ops_request_result reads a received receipt locally by requestId and original sender deviceId.
// 1.116.0: launch an agent in an exact linked remote Paseo workspace and read its original receipt.
// 1.117.0: an authorized desktop_effort boundary can choose a catalog-backed Codex model and effort.
// 1.118.0: Claude Desktop supports the same delegated automatic model option with its transcript and session-only picker.
// 1.119.0: read the verified response to the original linked remote Paseo launch with operation=result.
// 1.120.0: resolve_target returns kind device for a community device name that is no OPS or project.
// 1.121.0: get_control_profile thisDevice adds seat — this device's own community seat (「3호-회사」) or null.
// 1.123.0: read_project_git view=worktrees — linked worktrees against the lifecycle limits (src/worktreeHygiene.ts).
// 1.124.0: agentstoz_use_workroom_browser_guide — the read-only, paged AZ browser usage guide and site notes of this build.
// 1.125.0: workroom_browser operation hover (a button-less pointer move over an observed element), role hoverable in
//          observations, and a stale-observation refusal that carries the current observation (workspace) in the failed answer.
// 1.126.0: workroom_browser operations download and upload (each file allowed by the person in the browser bar, path and
//          status in the receipt's file; several downloads a session, named by the server's Content-Disposition, and an upload
//          the person may point at a file they pick outside the project), observation.signIn and the signIn route of
//          request-human reason=login. Hover and stale recovery (1.125.0) and files arrive in one contract.
// 1.128.0: set_workroom_effort answers carry receipt — the Workroom panel's own effort receipt (Mac mode, Auto's decision for
//          the last request, last confirmed model/effort transition) — and the choice view's modelFrom last-observed.
// 1.128.0: start_workroom_session's agent also takes an agent CLI installed on this Mac (gemini, qwen, opencode, cursor, copilot,
//          amp, aider, goose, crush — src/genericAgentCli.ts): local only, no effort, model or account; one without a proven
//          launch-prompt form refuses an instruction at start. An older host answers AGENTSTOZ_USE_AGENT_INVALID.
// 1.128.0: request-human reason=login may answer signIn.route=saved-login (a Mac where the person allows filling a login they
//          saved, each fill approved with Touch ID in the bar; the AI's same grant works again only if the person chose so).
// 1.129.0: a host listing multiple browser tabs to its agent advertises textFilter on switch-tab.
// 1.130.0: the managed directory covers external observations and app-independent MCP inboxes.
// 1.131.0: app-scoped follow-up and response receipts for exact managed external sessions.
// 1.132.0: read-only registration lookup across the local device and authorized Teams peers.
// 1.133.0: project-scoped existing-session status, instruction, interrupt and retry receipts. Each session row names
// its one sendTool, and the follow-up and session action tools share one request-ID ledger.
// 1.134.0: desktop_effort reports take chatKind (Orca structured or terminal chat) and notice (a scope receipt shown on
// screen); an Orca structured chat's own pickers are allowed behind the scope fence, and conversationContext.launchDefault
// carries the one line about Orca's new-chat default that the AI repeats verbatim. An Orca boundary may name its chat
// (agentSession); the MCP server adds its own ORCA_AGENT_SESSION_ID and the host also requires an orca-provider-exec ancestor.
// 1.135.0: create_team takes baseCheckout and answers baseSource and base; wait_team takes afterQuestionCursor; a
// header-less managed_sessions caller gets connection {identified:false, note}, its listing selfSessionNumberNote, and
// a NOT_FOUND names an AI tool inbox number; create_team skips app-written files and answers appGeneratedChanges.
// 1.136.0: device_backup_preview, a read-only, device-wide preview of what a backup would carry (counts and ignored
// secret file names; no paths, URLs or SHAs). Planning and running a backup stay on the app screen.
// 1.137.0: mobile_confirmation requests, reads and cancels biometric confirmation for a connected MCP session.
// 1.138.0: web_search reads local Tavily status and searches approved public terms.
// 1.139.0: create_team members without bypassPermissions follow this Mac's 「AI가 여는 워크룸에도 적용」 for new Workroom
// members and the answer carries approval (each member's mode and source); start_workroom_session and
// send_workroom_instruction answer approval for the session they started or typed into. A running session is never switched.
// 1.140.0: submit_ops_request and ask_community_ops take mode=question (the receiver's restricted read-only question
// worker, refused rather than widened); OPS receipts that need attention answer attention (trust, approval, question,
// unreadable, quiet or unspecified), as do a question task failed on a stalled screen and a task given up after 30 minutes
// at an unanswered screen (unknown); wait_ops_request says the queue is held only that long.
// 1.141.0: platform_cli everywhere-set says it never routes AI CLIs typed in a terminal; the person turns automatic effort
//         for those on in the app (local-only everywhere-ai-effort-set), and native-status/project report it as everywhere.aiEffort.
// 1.142.0: desktop_effort status answers readiness (restartRequired, helper) and, when effort automation cannot act, a
// personLine; a refused call answers personLine and data {code, personLine, readiness}. The AI relays personLine once.
// 1.143.0: send_workroom_instruction (and start_workroom_session reuse + instruction) to a session whose screen shows a turn
// still running answers held-workroom-instruction (held.position, held.heldAt, held.until; instruction.held on a reuse): the
// host holds it, at most 30 minutes, and types it once that turn ends, sized on its own; the same requestId reads its outcome.
// 1.144.0: the same hold applies when the screen shows the CLI's own approval or selection prompt (D5): such an instruction
// answers held-workroom-instruction instead of NOT_SENT, and is typed only after the prompt is answered and the turn ends.
// 1.145.0: computer_session request-protected-approval (this Mac): after observe/capture is refused as protected-foreground
// or protected-overlay, Control reads the macOS consent prompt alone (image, text, buttons, dialogId); a press of one named
// button happens only after the person's own click in Control's window, never on a chat answer. Those refusals now say so.
// 1.146.0: desktop_effort action takes pointer:true on a left click (Control's real pointer, never with axOnly or on a live
// change); a click answered dispatched-unverified says to observe and, if nothing changed, try it once with pointer:true.
// Paseo's guidance asks for pointer:true on its composer pickers (they ignore an Accessibility press, v4391).
// 1.147.0: open_code_app adds Paseo and Orca native chat surfaces with a verified chat sessionId.
// 1.148.0: reopen_paseo_chat recovers a local chat from an unsuccessful desktop open receipt.
// 1.149.0: Live Hands adds signed, window-bound control of local ChatGPT toolbar buttons.
// 1.150.0: agentstoz_use_hands resolves one button inside an existing local grant.
// 1.151.0: desktop_effort returns the inline report when no input is sent and can recover a held picker from its receipt.
// 1.152.0: allowed local Paseo Claude boundaries use the native effort command with an original readback receipt.
// 1.153.0: the Paseo native boundary also binds Codex and reads the next request from its Codex rollout.
// 1.154.0: Hands resolves supported two-axis Korean directions locally by default and keeps explicit Jev routing.
// 1.155.0: ios_automation drives an iPhone on another of the owner's Macs (deviceEndpointId; screenshot/source/tap/swipe/type/home/launch/receipt).
// 1.156.0: agentstoz_use_hands opens apps and addresses, reads a window and works it step by step from any agent.
// 1.157.0: team_message (a member or leader messages another one mid-task; wait_team reason=message) and create_team role
// partner (an AI already open in an Orca terminal or a session number joins where it works); session_card (self/resolve).
// 1.158.0: register_existing_project answers changedFiles (the call-guidance files it added or updated, read back from disk)
// and its reply names them instead of claiming the folder was unchanged. team_message delivery adds `delivered` (Orca mail
// with Orca's message ID). team_message says send requires requestId (refused with what to pass, never invented) and read
// without messageId lists the recent messages. session_card resolve gives an Orca terminal's worktree as where.orcaWorktree, not
// where.cwd (Orca does not report the conversation's folder); a joined Orca member's worktreePath from it is worktreeFrom
// orca-worktree. A member the person's own team-builder request picked carries personAdded, and the team's brief and
// team_message to it add one host-written provenance line under the unchanged other-AI header.
// 1.159.0: team_message's schema states its requirements per operation (oneOf: send needs to, text and requestId; read only
// teamId) instead of claiming only teamId; requestId stays the caller's own (never generated). waiting ends in inbox. A partner
// conversation's worktreePath is the folder its connection named, or '' — never Orca's worktree (no worktreeFrom). close_team
// closes a team whose external member has no launch record (its outcome says what was kept); a member whose start failed
// before launch carries neverLaunched, and an orca-worktree checkout Orca refused fails with a person-readable reason.
// 1.160.0: 팀 작전 model/effort auto. create_team members take model 'auto' (fresh Workroom member; hermesVariant claude/codex
// keeps its provider) — the host picks a task-appropriate model from this Mac's installed catalog, never another provider or
// account — and effort 'auto' (= omitted). team_member operation phase (planning|implementation|verification|handoff,
// requestId) moves one Workroom member's effort through the verified session-only Workroom control with a receipt; a refusal
// keeps the old setting. read_team members carry setting (model/effort now, modelSource/effortSource, appliesFrom, autoModel,
// lastSwitch).
// 1.161.0: agentstoz_use_hands press reads a delivered press back (state verified with changes, or dispatched-unverified with
// verified:false and what to observe), names every miss (reason: app-not-running with next open, app-silent after re-reads,
// no-such-button with candidates, several-windows, dialog-open), presses Calculator's clear key under its current name, waits
// briefly past a transient refusal like a spoken press and gives its reason; every Hands answer is a result, never a tool error.
// computer_session request-access and release accept and ignore grant, epoch and requestId; elements lines lose invisible
// direction marks (exact text under raw) and find ignores them.
// 1.162.0: agentstoz_use_hands act/menu/key take the step's claim in parts (reach me|others, undo yes|no|unknown, evidence:
// up to three screen lines quoted word for word); the one-word effect is still accepted; the host joins the parts and the most
// careful one wins. A grounded me/yes claim no longer lifts a question asked because of a label (lifts are off; it is only
// traced as wouldLift). A rows floor asks whatever the claim says for large loss, part-table sorts, protection switched off
// and acts toward a person. Answers to an ask carry a kind (yes|no|sarcasm|condition|other-act|handed-back|other) and only a
// plain yes runs; a do-X-first answer is a condition, never a code yes.
// 1.163.0: Hermes variants on the external launches. agentstoz_use_open_code_app hermesVariant takes default|claude|codex|
// antigravity: claude/codex start the Workroom's own preset (hermes chat -m <model> --provider <provider>) on orca-floating/
// orca-worktree and the answer reports hermesVariant + launchModel from the host's receipt (an older host's silence is
// unconfirmed); the Hermes app (surface=app) takes no model at launch and Hermes has no Antigravity provider, so those are
// refused with the reason. prepare_agent_launch lists the four with supported/unsupportedReason and per-choice routes.
// 1.164.0: Hermes sign-in readiness. prepare_agent_launch asks the app (control action hermes-sign-in-status: provider names
// and status words of this Mac's `hermes auth list`, no secret) and reports a Hermes Claude/Codex choice whose provider has
// no usable login — none, every login signed out/auth failed, or every login waiting on its limit — as supported=false with
// unsupportedReason "needs Hermes sign-in: …" (a ready draft is refused the same way), credentials: hermes-sign-in-checked.
// start_workroom_session/open_code_app/create_team refuse the same launch before Hermes starts. No answer changes nothing.
// 1.165.0: Hermes 봇 threads (docs/plans/hermes-bot-connect-2026-12-21/PLAN.md). resolve_target takes an optional `thread`
// {cwd, platform, chatId, threadId} and needs no targetAlias with it: a /memory_link topic binding picks its project, else
// the registered project whose folder holds cwd (deepest); a conflict or two matches is TARGET_ALIAS_AMBIGUOUS. A name still
// decides as before. The stdio server keeps a call receipt for a Hermes bot's runtime (clientInfo hermes-agent + HERMES_HOME).
export const AGENTSTOZ_USE_MCP_CONTRACT_VERSION = '1.165.0';

export function agentsToZUseMcpServerVersion(buildNumber: number): string {
  return `${AGENTSTOZ_USE_MCP_CONTRACT_VERSION}+build.${buildNumber}`;
}

/** Build number from a reported version, or null when it predates build stamping or is malformed. */
export function parseAgentsToZUseMcpBuild(version: unknown): number | null {
  if (typeof version !== 'string') return null;
  const match = /\+build\.(\d{1,9})$/.exec(version);
  return match ? Number(match[1]) : null;
}

export const AGENTSTOZ_USE_MCP_BUILD_NUMBER: number = Number((buildInfo as { buildNumber?: unknown }).buildNumber) || 0;
export const AGENTSTOZ_USE_MCP_SERVER_VERSION = agentsToZUseMcpServerVersion(AGENTSTOZ_USE_MCP_BUILD_NUMBER);
