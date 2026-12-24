/**
 * The order of a restored phone's first requests (S2, docs/claude/remote-control.md 「냉시작 순서」). Pure: the portal and
 * the cold-path harness (scripts/perf/remote-cold-path.ts) take the same decisions from here.
 *
 * Every phone request goes through one FIFO lane (`#exclusive` in src/remoteControlRelayController.ts), so whatever is
 * asked first is answered first. On a cold open the person waits for the visible screen — Home's 「에이전트」, or the
 * Workroom panel — and that read needs page 0 (its anchor). Before this, the roots read, Home's folded 주간 잔여 card, a
 * second extended probe started by the 1 s poll and the remaining project pages all queued ahead of it (measured on the
 * real bundle, e2e 「cold-path-timeline」). The order now:
 *
 *   0. features unknown (a Mac restarted: `session.ready` clears them) → the probe first; every workspace read needs it;
 *   1. `entry`: a session the person chose (a push) — its first read;
 *   2. page 0 (S5 puts the anchored 「에이전트」 read before it);
 *   3. the visible screen's first read;
 *   4. an owed extended probe when the features are already known;
 *   5. the rest: remaining pages, the roots read, other Home cards.
 *
 * Steps 4 and 5 wait behind a gate that opens when the visible screen's first read settles, 4 s after page 0 arrived, or
 * 20 s after the open began — whichever comes first. Two exceptions keep the sweep going at once: the Workroom panel is
 * on screen (it stays hidden while the catalog loads), and an older Mac whose fallback feeds need the whole catalog.
 * The gate only reorders reads: nothing is resent, dropped or skipped.
 *
 * S5 — the saved anchor. 「에이전트」 needs a project control id only to address the Mac, which answers for every project
 * whichever is named. This phone already keeps each Mac's last project list (src/remoteProjectOptionsCache.ts), so a
 * restored open with known features reads 「에이전트」 with that list's first id before page 0 (`remoteColdAgentsHint`).
 * That read is a hint on its own path: a refusal (a Mac that restarted while the phone was closed issues new ids), an
 * error, a renewed session or no answer within REMOTE_COLD_HINT_RESULT_ATTEMPTS polls clears nothing and shows nothing;
 * page 0 follows and the list's own read runs with page 0's anchor — a new read, not the same request again.
 */

/** Once page 0 and the features are in, the rest waits at most this long for the visible screen's first read. */
export const REMOTE_COLD_REST_AFTER_PROJECTS_MS = 4_000;
/** However the open goes (page 0 never comes, a read hangs), the rest waits no longer than this. */
export const REMOTE_COLD_REST_LIMIT_MS = 20_000;

export interface RemoteColdGate {
  readonly startedAt: number;
  /** The connect path is still running its own steps (refresh, step 0's probe, page 0). */
  readonly connecting: boolean;
  readonly projectsAt: number | null;
  readonly screenReadAt: number | null;
}

export function remoteColdGateStart(now: number): RemoteColdGate {
  return {startedAt: now, connecting: true, projectsAt: null, screenReadAt: null};
}

/**
 * `connected`: the connect path's steps ended (sent, refused or failed). `projects`: page 0 is in and the features are
 * known — the screen's first read can start (a restarted Mac's `session.ready` brings page 0 before any probe answered).
 * `screen`: the visible screen's first read settled (answered, refused or failed).
 */
export function remoteColdGateNote(gate: RemoteColdGate, event: 'connected' | 'projects' | 'screen', now: number): RemoteColdGate {
  if (event === 'connected') return gate.connecting ? {...gate, connecting: false} : gate;
  if (event === 'projects') return gate.projectsAt === null ? {...gate, projectsAt: now} : gate;
  return gate.screenReadAt === null ? {...gate, screenReadAt: now} : gate;
}

/**
 * The portal's step for one gate event (`tick`: its time-limit timer fired; `open`: the connect path did not run its
 * steps): the gate after it (null = open, dropped) and whether to render again, which also re-arms that timer. A `tick`
 * that finds the gate still closed re-arms too: the wall clock it reads can lag the timer's (a clock stepped back), and
 * with every other event already noted nothing else would open the gate — the held reads waited until the person
 * navigated (review 2026-12-05).
 */
export function remoteColdGateStep(
  gate: RemoteColdGate, event: 'connected' | 'projects' | 'screen' | 'tick' | 'open', now: number,
): {gate: RemoteColdGate | null; render: boolean} {
  const next = event === 'tick' || event === 'open' ? gate : remoteColdGateNote(gate, event, now);
  if (event === 'open' || remoteColdRestOpen(next, now)) return {gate: null, render: true};
  return {gate: next, render: next !== gate || event === 'tick'};
}

/** No gate (not a cold open, or it already opened) is open. */
export function remoteColdRestOpen(gate: RemoteColdGate | null, now: number): boolean {
  return remoteColdRestOpensInMs(gate, now) === 0;
}

/** 0 when open; otherwise how long until the gate opens on time alone. */
export function remoteColdRestOpensInMs(gate: RemoteColdGate | null, now: number): number {
  if (!gate || gate.screenReadAt !== null) return 0;
  const limits = [gate.startedAt + REMOTE_COLD_REST_LIMIT_MS];
  if (gate.projectsAt !== null) limits.push(gate.projectsAt + REMOTE_COLD_REST_AFTER_PROJECTS_MS);
  return Math.max(0, Math.min(...limits) - now);
}

/**
 * S5: how many result polls (one a second) the saved-anchor read waits before it lets the lane go to page 0; the default
 * for a read is 60. It covers a dormant Mac's longest wait (its split poll reads messages up to 12 s after the phone
 * wrote) plus the relay's own time. The design's 6 (the dormant mean) measured worse than no hint at all: on the cold-path
 * harness a dormant Mac answered after the read gave up in up to half the phases, the answer was dropped and 「에이전트」
 * came up to 8.7 s later than S2 alone (14.6 s after a restart). With 15 no awake or dormant open is slower than S2 alone,
 * and a Mac that restarted while the phone was closed (the stale anchor, never answered) costs at most ~2.5 s.
 */
export const REMOTE_COLD_HINT_RESULT_ATTEMPTS = 15;

/**
 * S5: the saved anchor to read 「에이전트」 with before page 0, or null. Only for a restored session whose token is still
 * the one the saved ids were minted under (`sameToken` — a `session.ready` since then means new ids), with the features
 * known and naming the workspace, and while page 0 has not come (once it has, the list reads with the live anchor).
 */
export function remoteColdAgentsHint(input: {
  featuresKnown: boolean; workspaceSupported: boolean; sameToken: boolean; projectsReceived: boolean; savedAnchor: string | null | undefined;
}): string | null {
  if (!input.featuresKnown || !input.workspaceSupported || !input.sameToken || input.projectsReceived) return null;
  return input.savedAnchor || null;
}

/** How long the saved-anchor read's answer stands in for 「에이전트」's own first read: one turn of the list's 20 s reread. */
export const REMOTE_COLD_HINT_STANDS_MS = 20_000;

/**
 * S5: whether the saved-anchor read's answer (when it came, and the id it was read with) stands in for the list's own first
 * read. Only while that id is one of the live projects': control ids are minted per session, so a renewed session (a Mac
 * that restarted, `session.ready`) brings a list without it and the list reads at once. Its rows came from a process that
 * no longer runs; shown as live, a tap sent `agents.open` with a ref the new one never minted (review 2026-12-05). The
 * order of the list does not matter — the Mac answers for every project whichever is named.
 */
export function remoteColdHintStandsIn(
  hint: {at: number; anchor: string} | null | undefined, liveProjects: readonly {controlId: string}[], now: number,
): boolean {
  if (!hint || !hint.anchor || now - hint.at >= REMOTE_COLD_HINT_STANDS_MS) return false;
  return liveProjects.some(project => project.controlId === hint.anchor);
}

/** Step 0: with the features unknown the probe goes before page 0 (and before any workspace read). */
export function remoteColdProbeFirst(input: {featuresKnown: boolean}): boolean {
  return !input.featuresKnown;
}

/**
 * The 1 s poll's owed probe. While the connect path runs, it owns step 0: a second probe started by the poll would queue
 * ahead of page 0 (a duplicate the lane cannot drop) and hold `busy` when the connect path looks. After that, unknown
 * features (a Mac that restarted during the open) are step 0 again and go at once; an extended probe owed on known
 * features is step 4, behind the gate — unless the screen's first read waits on it (`screenWaitsOnProbe`: the known
 * features lack `workspace-v1` and only the extended answer can say whether this is an older Mac). Then nothing on screen
 * can open the gate (「에이전트」 stays 「checking」 and the older feeds are not mounted), so holding the probe held the
 * screen for the gate's 4 s and the older Mac's sweep never went at once (review 2026-12-05); it goes right after the
 * connect path, as the poll did before S2.
 */
export function remoteColdPollProbeMayRun(input: {restOpen: boolean; featuresKnown: boolean; connecting: boolean; screenWaitsOnProbe: boolean}): boolean {
  return input.restOpen || (!input.featuresKnown || input.screenWaitsOnProbe) && !input.connecting;
}

/** Step 5's remaining pages, with the two exceptions that cannot wait. */
export function remoteColdSweepMayRun(input: {restOpen: boolean; workroomPanelVisible: boolean; olderMac: boolean}): boolean {
  return input.restOpen || input.workroomPanelVisible || input.olderMac;
}

/** Step 5's other first reads (the roots registry, Home's 주간 잔여 card). */
export function remoteColdOtherReadsMayRun(input: {restOpen: boolean}): boolean {
  return input.restOpen;
}

export type RemoteColdStep = 'probe' | 'entry' | 'agents' | 'page0' | 'screen' | 'probe.extended' | 'rest';

/**
 * The documented order for one open (for tests and the harness's report). `anchoredAgents`: S5's hint read of
 * 「에이전트」 goes before page 0. `extendedOwed`: the extended manifest is still due.
 */
export function remoteColdStartOrder(input: {featuresKnown: boolean; entry: boolean; anchoredAgents: boolean; extendedOwed: boolean}): RemoteColdStep[] {
  const steps: RemoteColdStep[] = [];
  if (remoteColdProbeFirst(input)) steps.push('probe');
  if (input.entry) steps.push('entry');
  if (input.anchoredAgents && input.featuresKnown) steps.push('agents');
  steps.push('page0');
  // With the saved anchor answered, the screen's first read is that one; without it, the list reads after page 0.
  if (!(input.anchoredAgents && input.featuresKnown)) steps.push('screen');
  if (input.featuresKnown && input.extendedOwed) steps.push('probe.extended');
  steps.push('rest');
  return steps;
}
