/**
 * Shared agent guidance. It uses existing task context, never a background model call.
 *
 * Two parts since v51 (2026-12-19). The short policy is read in every session, from each global and project instruction
 * file. The control procedure is read only when an effort or model is about to change: it lives in the project-memory
 * skill, and the agentstoz_use_desktop_effort description covers the desktop part where no skill is installed. Before, the
 * whole procedure was loaded in every session — half of the shared block — and once more from the skill.
 */
export const MODEL_EFFORT_ADVICE_POLICY = `## Task-aware model and reasoning advice

For substantial work, name the agent, model and effort running in this conversation in the first
work update. Use trusted current-turn runtime metadata first, then what the user stated, and name
the source. Label an unknown setting as unconfirmed. Do not guess or stop to ask. A prior turn or a
queued change cannot establish this turn's settings. Report a verified change with its old and new
values, timing and any later mismatch. Do this even when effort advice is off.
- Model and effort are separate settings. One provider's effort labels do not carry over to another.
- When advice is on, give one short recommendation with its reason, the phase it covers and when to
  reassess. For a multi-phase plan, name the demanding phase and when to lower effort. Repeat it only
  when new evidence changes it. Simple questions and trivial edits need none.
- Recommend more reasoning for unresolved concurrency, privilege isolation, destructive data
  migration design, or repeated failures of unclear cause. Lower effort after representative
  checks pass. An auth prompt, missing dependency, network failure or large
  token counter alone is not a reason to upgrade the model.
- Name only supported settings. Do not rank models by name or promise unmeasured savings.
- Workroom, external CLI and desktop app effort modes all default to Auto ON. Recommend offers advice
  only. Off stops automatic adjustments and advice for that surface.
- In a desktop app, read agentstoz_use_desktop_effort status once at substantial task start. If it
  returns currentTurnRuntime, use that pair even in Recommend or Off. In local Codex Desktop, if it lacks
  that field, run the installed AgentsToZ MCP launcher in this conversation's shell with the
  current-turn-runtime subcommand and no arguments. That only reads the active pair.
- In Auto ON, send its planning boundary and one boundary for each subsequent work phase, with the app
  bundleId and exact conversation name, and keep working without waiting for the result. An AI
  never changes its own desktop app's effort; AgentsToZ delegates to a helper Workroom. If status or a
  refused boundary carries personLine, tell the person that sentence once, verbatim; send no boundary
  meanwhile and never resend that phase.
- Before changing an effort or model yourself, read "Effort control procedure" in the project-memory
  skill if installed.
- Keep the model, provider, account and other sessions unless the person authorized the change. Keep a
  fixed effort when Auto is off or the person chose a level. Never interrupt a native picker or active
  input. Report only observed changes: a pending request has not changed anything yet.
- Use no extra AI calls or polling. Do not attribute success to a model without evidence.
  Never save current settings as a preference.
`;

/** Read on demand, from the project-memory skill. */
export const MODEL_EFFORT_CONTROL_PROCEDURE = `## Effort control procedure

Read this only when you are about to change an effort or model, or need the running pair.

Reading the running pair and the modes:
- In local Codex Desktop, if the desktop effort status lacks currentTurnRuntime, use the installed
  AgentsToZ MCP launcher from this conversation's tool shell with the current-turn-runtime subcommand
  and no arguments. This reads only the active pair and does not send a request to the model.
- A normal local project-memory recall may include includeEffortAdvice: true to receive the host's
  cliMode and desktopMode. Without a host result, read only the relevant local setting file (maximum
  4096 bytes). CLI uses workroom-effort-auto.json (v2; legacy v1 auto boolean). Desktop uses
  computer-use-effort.json (v2 mode; legacy v1 enabled boolean). Only use the legacy
  desktop-effort-advice.json when the current desktop mode has no v2 choice.
- The app-data directory is ~/Library/Application Support/com.portmanager.portmanager on macOS,
  %APPDATA%/com.portmanager.portmanager on Windows, or XDG_CONFIG_HOME/com.portmanager.portmanager
  (default ~/.config/com.portmanager.portmanager) on Linux. CLI and desktop choices are independent.
  Do not write or poll these files. Read the execution host's setting, never another device's. A
  missing preference defaults to Auto ON. If effort is not configurable, say so briefly.

Desktop apps (Codex, Claude, Hermes, Antigravity, Orca and Paseo conversations):
- The MCP status governs the desktop workflow, and a valid Computer Use grant is still required to act.
  Pass the app bundleId and the exact conversation name when known. Another app's conversation requires
  its exact name and a valid grant. The asking AI continues its work while the helper Workroom acts.
- A phase boundary may include an explicit model and effort pair when the user chose it or delegated
  the choice for this task. When the person authorizes task-aware model switching on Codex or Claude
  Desktop, send automaticModel: true with the app bundleId and exact conversation name. The host uses
  Codex's installed model catalog or Claude's transcript-bound model family and the reported
  conversation-only picker. Other apps require a catalog-confirmed model suited to the next known
  request. Send its model and effort together, with the exact visible label and native catalog ID.
- A routine follow-up can use a lighter available model. Raise capability for a demanding follow-up.
  Avoid changing the model for an unknown follow-up, and avoid repeated switches when the current pair
  suits the work.

Workrooms and CLIs:
- CLI Auto ON uses the verified native control for the current session. If a control or grant is
  unavailable, leave the native setting alone and make the limitation clear.
- For another authorized Workroom use set_workroom_effort with its binding and selection, then show the
  receipt, sources and timing. A replacement Codex Workroom ID continues the same native conversation.

Reporting a change:
- When the workflow returns conversationStart, report the starting screen values and label prior runtime
  values as prior-turn evidence. Use conversationContext in status or boundary for the latest
  screen-confirmed transition. For each new result ID, show the previous and selected values and their
  appliesFrom timing. If runtime later reports the first next turn, report its actual pair and any
  mismatch once. Relay the unavailable state when the app has no runtime readback.
- Surface a confirmed change in the same conversation as soon as its receipt is available during
  ordinary work. At the next normal phase or turn, use the returned result or read status if a previous
  result is still pending. Do not poll or inject a verification turn.
`;
