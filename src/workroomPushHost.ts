import {execFile} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityPage} from './aiTerminalActivity';
import {readLocalMetadataFile} from './localMetadataFile';
import {durableWrite, ownedDirectory, readScreenPushStatus} from './weeklyUsagePushHost';
import {initialWorkroomNotifyMemory, stepWorkroomNotify, type WorkroomNotification, type WorkroomNotifyMemory} from './workroomNotifyPolicy';
import {WORKROOM_PUSH_CHOICES, WORKROOM_PUSH_SESSION_DOMAIN, normalizeWorkroomPushChoices, normalizeWorkroomPushQuiet, workroomPushChoiceOf, workroomPushLabel, workroomPushQuietHolds, type WorkroomPushChoice, type WorkroomPushHandoff, type WorkroomPushKind, type WorkroomPushQuiet, type WorkroomPushSettings} from './workroomPush';

/** `<appData>/workroom-push/push.json`: `{version: 1, enabled, sent, kinds?}` — the per-Mac switch, the (session, turn, kind) keys handed
 * over, and which notices (absent = all three; an older build reads a file with `kinds` as damaged = OFF, never as more notices). */
export const WORKROOM_PUSH_FILE = 'push.json';
/** `<appData>/workroom-push/push-outbox/`: one file per notice for AgentsToZ Screen (WorkroomActivityOutbox in ScreenPush.swift). */
export const WORKROOM_PUSH_OUTBOX = 'push-outbox';
/** Hand-offs left waiting at most, the same cap as the weekly outbox. */
export const WORKROOM_PUSH_OUTBOX_LIMIT = 16;
/** The same age as Swift's `WorkroomActivityHandoff.maxAge` and the relay's `WORKROOM_MAX_AGE_MS`. */
export const WORKROOM_PUSH_MAX_AGE_MS = 2 * 3600_000;
/** Keys remembered across restarts; a session's turn never comes back, so old ones fall off. */
export const WORKROOM_PUSH_SENT_KEYS = 512;
/** How often the activity log is read while the switch is on. The log itself is in memory; off costs one boolean. */
export const WORKROOM_PUSH_TICK_MS = 1_000;

/**
 * 「앞에 있으면 휴대폰을 울리지 않는다」 (wr-paseo-gap, 2026-11-30 — Paseo 0.18.2 stops pushing the chat you are viewing, counting
 * touches and typing as presence). A 응답 필요 or 작업 끝 notice waits this long first. Only real signals suppress it — every
 * other change in the grace (a screen redraw, a heuristic flap back to working) leaves it held and it goes as it would without
 * presence:
 * - a question is dropped only when input was written to the session (its turn moved on: answered here, or from the phone);
 * - a finished turn is dropped only when it was shown in a focused Workroom window (`seen`: exact idle, same turn) or input was
 *   written (a new turn), **and** the Mac had keyboard or mouse input within `WORKROOM_PUSH_PRESENCE_IDLE_S` — a focused window
 *   on a Mac nobody is at still pushes;
 * - an exit drops a held question, and drops a held finished turn only when exits are among the chosen notices (that notice
 *   tells the person instead). Exits are never held. Off where no presence reader is given (the default in tests).
 */
export const WORKROOM_PUSH_PRESENCE_GRACE_MS = 6_000;
export const WORKROOM_PUSH_PRESENCE_IDLE_S = 60;

/** Seconds since the last keyboard or mouse input on this Mac (IOHIDSystem HIDIdleTime), or null when it cannot be read. */
export function macHumanIdleSeconds(): Promise<number | null> {
  return new Promise(resolve => {
    execFile('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'], {timeout: 2_000, maxBuffer: 4 * 1024 * 1024}, (error, stdout) => {
      if (error) { resolve(null); return; }
      const match = /"HIDIdleTime" = (\d+)/.exec(String(stdout));
      resolve(match ? Number(match[1]) / 1e9 : null);
    });
  });
}

const HANDOFF_NAME = /^(\d{13})-(?:needs-answer|turn-finished|turn-stalled|exited)-[0-9a-f]{8}\.json$/;
const SENT_KEY = /^[0-9a-f]{32}\|\d{1,16}\|(?:needs-answer|turn-finished|turn-stalled|exited)$/;
const REFUSAL = '워크룸 알림 폴더의 안전성을 확인하지 못했습니다.';

/** `quiet` (r8-wr-notify): quiet hours on this Mac's clock, written only when set — like `kinds`, an older build reads a file that
 * has it as damaged = OFF (fewer notices, never more). */
interface Stored {version: 1; enabled: boolean; sent: string[]; kinds?: WorkroomPushChoice[]; quiet?: WorkroomPushQuiet}

/** The hashed session ID the notice carries and the phone matches (16 bytes of SHA-256, hex). */
export function workroomPushSession(sessionId: string): string {
  return createHash('sha256').update(WORKROOM_PUSH_SESSION_DOMAIN + sessionId, 'utf8').digest('hex').slice(0, 32);
}

/** The policy's notification → the wire kind: an exact turn end says done; a screen-heuristic one never does. */
export function workroomPushKind(notification: Pick<WorkroomNotification, 'kind' | 'exact' | 'reason'>): WorkroomPushKind {
  // A turn that ended on an error (a usage limit, a sign-in) stopped; the phone's banner must not say it finished.
  if (notification.kind === 'turn-finished') return notification.exact && !notification.reason ? 'turn-finished' : 'turn-stalled';
  return notification.kind;
}

export interface WorkroomPushActivitySource {activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage}

/**
 * The Mac side of Workroom push (docs/claude/workroom.md 「워크룸 푸시」). Per Mac and OFF by default.
 *
 * While on, the activity log goes through the one notify policy (src/workroomNotifyPolicy.ts) — never from a reset or a
 * snapshot. Each notification becomes at most one outbox file per (session, turn, kind), also across restarts: the key is
 * stored durably **before** the file is written, a failed store writes no file, and a failed file is never written again.
 * AgentsToZ Screen reads, removes, signs and sends each file (kind `workroom-activity`); this app holds no key.
 */
export class WorkroomPushHost {
  readonly root: string;
  readonly outbox: string;
  private queue: Promise<unknown> = Promise.resolve();
  private memory: WorkroomNotifyMemory = initialWorkroomNotifyMemory();
  private cursor: WorkroomActivityCursor | undefined;
  private enabledCache: boolean | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  /** Notices waiting out the presence grace, by (session, turn, kind) — a later notice of the same session never replaces an
   * earlier one. `moved` once a finished turn was seen or got new input meanwhile. */
  private held = new Map<string, {notification: WorkroomNotification; targetId: string | null; dueAt: number; moved: boolean}>();

  constructor(private readonly deps: {
    /** `<appData>/workroom-push`. */
    root: string;
    screenStatusPath?: string;
    now?: () => number;
    /** The short project label for a target; null or a throw means none. */
    label?: (targetId: string) => string | null | Promise<string | null>;
    /** Hands one notice over. The default writes the outbox file; a test stands in here. Called after the key is stored. */
    deliver?: (handoff: WorkroomPushHandoff) => void;
    log?: (message: string) => void;
    /** Presence (see WORKROOM_PUSH_PRESENCE_GRACE_MS). Absent: every notice goes at once, as before. */
    presence?: {graceMs: number; idleLimitSeconds: number; humanIdleSeconds: () => Promise<number | null>};
  }) {
    this.root = deps.root;
    this.outbox = join(deps.root, WORKROOM_PUSH_OUTBOX);
  }

  private now() { return this.deps.now?.() ?? Date.now(); }

  private serial<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private ensureRoot(): void {
    if (!existsSync(this.root)) mkdirSync(this.root, {mode: 0o700});
    ownedDirectory(this.root, REFUSAL);
  }

  /** Missing or unreadable is OFF with nothing remembered: a damaged file never turns notices on. */
  private read(): Stored {
    const off: Stored = {version: 1, enabled: false, sent: []};
    const text = readLocalMetadataFile(join(this.root, WORKROOM_PUSH_FILE), 65536);
    if (text === null) return off;
    try {
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || typeof value.enabled !== 'boolean'
        || !Array.isArray(value.sent)) return off;
      const keys = Object.keys(value).length;
      // `kinds` present: a valid choice or the whole file reads as damaged (OFF) — never as more notices than chosen.
      const kinds = Object.hasOwn(value, 'kinds') ? normalizeWorkroomPushChoices(value.kinds) : undefined;
      // `quiet` present: a valid span, or the file is damaged (OFF) — a broken span never sends in hours the person closed.
      const quiet = Object.hasOwn(value, 'quiet') ? normalizeWorkroomPushQuiet(value.quiet) : undefined;
      if (keys !== 3 + (kinds === undefined ? 0 : 1) + (quiet === undefined ? 0 : 1) || kinds === null || quiet === null) return off;
      return {version: 1, enabled: value.enabled, sent: value.sent.filter((k: unknown): k is string => typeof k === 'string' && SENT_KEY.test(k)).slice(-WORKROOM_PUSH_SENT_KEYS),
        ...(kinds ? {kinds} : {}), ...(quiet ? {quiet} : {})};
    } catch { return off; }
  }

  private write(stored: Stored): void {
    this.ensureRoot();
    // All three chosen is the default: stored without `kinds`, the file an older build of this app still reads.
    if (stored.kinds && stored.kinds.length === WORKROOM_PUSH_CHOICES.length) { const {kinds: _all, ...rest} = stored; stored = rest; }
    durableWrite(this.root, WORKROOM_PUSH_FILE, JSON.stringify(stored) + '\n');
  }

  private enabled(): boolean {
    if (this.enabledCache === null) this.enabledCache = this.read().enabled;
    return this.enabledCache;
  }

  async status(): Promise<WorkroomPushSettings> {
    return this.serial(() => { const stored = this.read(); return this.settings(stored.enabled, stored.kinds, stored.quiet); });
  }

  private settings(enabled: boolean, kinds: WorkroomPushChoice[] | undefined, quiet: WorkroomPushQuiet | undefined): WorkroomPushSettings {
    return {enabled, screen: readScreenPushStatus(this.deps.screenStatusPath), kinds: kinds ?? [...WORKROOM_PUSH_CHOICES], quiet: quiet ?? null};
  }

  /** Quiet hours (r8-wr-notify), kept with the switch; null removes them. Pending files stay (they were handed over outside the span). */
  async setQuiet(quiet: WorkroomPushQuiet | null): Promise<WorkroomPushSettings> {
    const span = quiet === null ? null : normalizeWorkroomPushQuiet(quiet);
    if (quiet !== null && !span) throw Error('방해 금지 시간의 시작과 끝을 다르게 고르세요.');
    return this.serial(() => {
      const {quiet: _prior, ...stored} = this.read();
      this.write(span ? {...stored, quiet: span} : stored);
      return this.settings(stored.enabled, stored.kinds, span ?? undefined);
    });
  }

  /** Which notices (wr-paseo-gap): kept with the switch; a kind left out is neither stored nor handed over. Pending files stay. */
  async setKinds(kinds: readonly WorkroomPushChoice[]): Promise<WorkroomPushSettings> {
    const chosen = normalizeWorkroomPushChoices(kinds);
    if (!chosen) throw Error('워크룸 알림 종류를 하나 이상 고르세요.');
    return this.serial(() => {
      const stored = this.read();
      this.write({...stored, kinds: chosen});
      return this.settings(stored.enabled, chosen, stored.quiet);
    });
  }

  /** On or off. Turning on starts from the next live event (the log cursor is dropped, so nothing older is announced);
   * turning off also drops hand-offs AgentsToZ Screen has not taken yet. The remembered keys stay either way. */
  async setEnabled(enabled: boolean): Promise<WorkroomPushSettings> {
    return this.serial(() => {
      const stored = this.read();
      this.write({...stored, enabled});
      this.enabledCache = enabled;
      this.cursor = undefined;
      this.memory = initialWorkroomNotifyMemory();
      this.held.clear();
      if (!enabled) this.clearOutbox();
      return this.settings(enabled, stored.kinds, stored.quiet);
    });
  }

  async perform(request: {enabled?: boolean; kinds?: readonly WorkroomPushChoice[]; quiet?: WorkroomPushQuiet | null}): Promise<WorkroomPushSettings> {
    if (request.quiet !== undefined) return this.setQuiet(request.quiet);
    if (request.kinds !== undefined) return this.setKinds(request.kinds);
    return request.enabled === undefined ? this.status() : this.setEnabled(request.enabled);
  }

  /**
   * One read of the activity log. Off: nothing is stepped and the cursor is dropped. A reset (no cursor, another boot, a
   * cursor older than the log) only resets the policy; live events step it, then a tick releases what is due.
   */
  poll(source: WorkroomPushActivitySource): Promise<WorkroomNotification[]> {
    return this.serial(async () => {
      if (!this.enabled()) { this.cursor = undefined; this.held.clear(); return []; }
      const now = this.now();
      const page = source.activityEvents(this.cursor);
      this.cursor = {bootId: page.bootId, seq: page.cursor};
      if (page.reset) {
        this.memory = stepWorkroomNotify(this.memory, {type: 'reset', now}).memory;
        this.held.clear();
        return [];
      }
      const presence = this.deps.presence;
      const released: WorkroomNotification[] = [];
      const targets = new Map<string, string>();
      const sessions = new Map(page.sessions.map(s => [s.sessionId, s.targetId]));
      const due: {notification: WorkroomNotification; targetId: string | null}[] = [];
      const take = (notifications: WorkroomNotification[]) => {
        for (const notification of notifications) {
          released.push(notification);
          const targetId = targets.get(notification.sessionId) ?? sessions.get(notification.sessionId) ?? null;
          // An exit goes at once and leaves a held notice alone: the exit event itself already decided about it.
          if (!presence || notification.kind === 'exited') due.push({notification, targetId});
          else this.held.set(`${notification.sessionId}|${notification.turn}|${notification.kind}`, {notification, targetId, dueAt: now + presence.graceMs, moved: false});
        }
      };
      let exitsChosen: boolean | null = null;
      for (const event of page.events) {
        targets.set(event.sessionId, event.targetId);
        for (const [heldKey, waiting] of [...this.held]) {
          const held = waiting.notification;
          if (held.sessionId !== event.sessionId) continue;
          // Every input bumps the session's input revision, so a later turn means something was typed or sent.
          const input = event.turn > held.turn;
          if (event.state === 'exited') {
            exitsChosen ??= (this.read().kinds ?? WORKROOM_PUSH_CHOICES).includes('exited');
            if (held.kind === 'needs-answer' || exitsChosen) this.held.delete(heldKey);
          } else if (held.kind === 'needs-answer') {
            // Answered. A redraw that hid the question without input is not an answer: the notice stays held.
            if (input) this.held.delete(heldKey);
          } else if (input || (event.state === 'idle' && event.exact && event.source === 'screen')) {
            // Seen in a focused Workroom window or a new request: suppressed only if someone is at this Mac.
            waiting.moved = true;
          }
        }
        const step = stepWorkroomNotify(this.memory, {type: 'event', now, event});
        this.memory = step.memory;
        take(step.notifications);
      }
      const tick = stepWorkroomNotify(this.memory, {type: 'tick', now});
      this.memory = tick.memory;
      take(tick.notifications);
      for (const [heldKey, waiting] of [...this.held]) {
        if (waiting.dueAt > now) continue;
        this.held.delete(heldKey);
        if (waiting.moved && presence) {
          let idle: number | null = null;
          try { idle = await presence.humanIdleSeconds(); } catch { idle = null; }
          // Someone is at this Mac and already looked or went on: the phone stays quiet. Unknown presence sends.
          if (idle !== null && idle <= presence.idleLimitSeconds) continue;
        }
        due.push(waiting);
      }
      for (const {notification, targetId} of due) await this.handle(notification, targetId);
      return released;
    });
  }

  /** One policy notification: remembered key → nothing; store the key durably; then hand over once. */
  private async handle(notification: WorkroomNotification, targetId: string | null): Promise<void> {
    const kind = workroomPushKind(notification);
    const session = workroomPushSession(notification.sessionId);
    const key = `${session}|${notification.turn}|${kind}`;
    if (!SENT_KEY.test(key)) return;
    const stored = this.read();
    if (!stored.enabled || stored.sent.includes(key)) return;
    // A kind the person did not choose: nothing stored, nothing handed over.
    if (stored.kinds && !stored.kinds.includes(workroomPushChoiceOf(kind))) return;
    // Quiet hours on this Mac's clock: nothing stored, nothing handed over, and nothing sent when they end.
    if (workroomPushQuietHolds(stored.quiet, new Date(this.now()))) return;
    try {
      this.write({...stored, enabled: true, sent: [...stored.sent, key].slice(-WORKROOM_PUSH_SENT_KEYS)});
    } catch (error) {
      // Not stored, so not handed over: a notice is never sent without its key on disk first.
      this.deps.log?.(`[workroom-push] not stored: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let label = '';
    if (targetId && this.deps.label) {
      try { label = workroomPushLabel(await this.deps.label(targetId)); } catch { label = ''; }
    }
    const handoff: WorkroomPushHandoff = {version: 1, kind, session, turn: notification.turn, label, observedAt: notification.at};
    try { (this.deps.deliver ?? this.handOff.bind(this))(handoff); }
    catch (error) { this.deps.log?.(`[workroom-push] not handed over: ${error instanceof Error ? error.message : String(error)}`); }
  }

  /** The default hand-off: a small file AgentsToZ Screen reads. Old leftovers go first; a full outbox drops the notice. */
  handOff(handoff: WorkroomPushHandoff): void {
    this.ensureRoot();
    if (!existsSync(this.outbox)) mkdirSync(this.outbox, {mode: 0o700});
    ownedDirectory(this.outbox, REFUSAL);
    if (this.pending(true) >= WORKROOM_PUSH_OUTBOX_LIMIT) throw Error('AgentsToZ Screen이 워크룸 알림을 가져가지 않고 있습니다.');
    durableWrite(this.outbox, `${String(handoff.observedAt).padStart(13, '0')}-${handoff.kind}-${randomBytes(4).toString('hex')}.json`, JSON.stringify(handoff));
  }

  private pending(prune: boolean): number {
    let count = 0;
    for (const name of readdirSync(this.outbox)) {
      const match = HANDOFF_NAME.exec(name);
      if (!match) continue;
      if (prune && this.now() - Number(match[1]) > WORKROOM_PUSH_MAX_AGE_MS) {
        try { unlinkSync(join(this.outbox, name)); } catch { /* Taken meanwhile. */ }
        continue;
      }
      count++;
    }
    return count;
  }

  private clearOutbox(): void {
    if (!existsSync(this.outbox)) return;
    ownedDirectory(this.outbox, REFUSAL);
    for (const name of readdirSync(this.outbox)) {
      if (HANDOFF_NAME.test(name)) try { unlinkSync(join(this.outbox, name)); } catch { /* Already taken. */ }
    }
  }

  /** Reads the log every `WORKROOM_PUSH_TICK_MS`. Off costs a cached boolean per tick. */
  start(source: WorkroomPushActivitySource): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.ticking) return;
      this.ticking = true;
      void this.poll(source).catch(() => []).finally(() => { this.ticking = false; });
    }, WORKROOM_PUSH_TICK_MS);
    (this.timer as {unref?: () => void}).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
