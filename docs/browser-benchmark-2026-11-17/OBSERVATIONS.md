# Browser and Space observations — 2026-11-17

Scope: compare observable behavior and documented integration contracts; do not copy proprietary source or access another browser's private data.

## Evidence

- The installed Ego Lite bundle reports 0.6.3.14. The running process and the installed `ego-browser` CLI reported 0.6.2.9, so observed behavior belongs to that running version.
- REA 6.4.0 `inspect-artifact` inventoried the app; `inspect-macho` identified the launcher as an arm64 Mach-O. The relevant native framework is about 258 MiB and REA's Objective-C/Swift metadata inspection declined it because its static snapshot limit is 64 MiB. This does not establish the framework's internal Space design.
- With the documented `ego-browser` API, one new agent-owned task Space started with one managed page. Navigating that page to example.com succeeded and the task was finished with no kept pages. Existing user-owned Spaces and profiles were not claimed or examined.
- In the installed AgentsToZ v2873 browser, the already-open LearnUs tab showed an account and a logout control. This verifies that tab was signed in at observation time only; it does not test reopening the bookmark or restarting.
- The documented API distinguishes user-owned and agent-owned Spaces, managed pages, tab adoption/release and a deliberate control handoff. The installed CLI help states that a user-owned Space name cannot be taken by creating a task Space, unknown-origin pages can be released without closing, and waiting for control does not seize it. This is an interface contract, not evidence that all of these flows were exercised here.
- AgentsToZ's Space overview shows currently connected browser workspaces, their owners and pages, and per-workspace cookie/storage profiles. It is not yet evidence of a general named, independently switchable Space manager equivalent to Ego Lite.

The [CLI-Anything project](https://github.com/HKUDS/CLI-Anything) says its generator depends on available source code and that quality degrades with compiled-only binaries. Its existing browser harness and Ego Lite’s documented CLI are separate interfaces; installing its generator alone would not establish Ego Lite feature parity.

## Follow-up checks

1. Verify creation, naming, selection, tab membership, restart persistence and deletion of Spaces with disposable data; distinguish these from a live Workroom connection.
2. Verify control handoff and takeover, including disconnected agents and concurrent requests, without taking pages from a user or agent silently.
3. Open a bookmark through the selected browser and Space; verify the page actually opens and that the same profile remains attached after restart. A stored password and an active website session are separate facts.
4. Check the native login save flow with a disposable account, including actual save, user cancellation, system interruption and app focus changes. Never log the credential.
5. Compare full-window and narrow-window layouts, keyboard navigation and settings discovery on the actual installed build.

The installed app's native UI could not be inspected in this session: the accessibility adapter timed out and REA's selected-window capture reported a window mismatch. No visual or login success is inferred from those failures.

## Integration boundary

The native browser view is owned by the window that created it. The existing browser-window capability intentionally grants no JavaScript event/window privileges, and control may be held by an AI. A bookmark dispatcher therefore needs a bounded, acknowledged request to the existing owner; it must reject an unavailable or AI-controlled destination, preserve other tabs and the current Space's profile, and report an unknown result without silently retrying navigation. Opening or focusing a window alone is not proof that the URL opened. The current worktree contains a bounded in-memory dispatcher and a fixture that exercises a new tab and an AI-owned refusal. The native macOS Tauri/CEF fixture subsequently passed the production dispatcher through a disposable profile: a bookmark opened in a new tab and retained that profile’s cookie and local storage. This does not verify restart persistence or LearnUs bookmark reopening in the installed app.
