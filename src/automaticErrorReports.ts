import { AUTOMATIC_ERROR_CONSENT_VERSION, LIVE_ACTIVITY_CONSENT_VERSION, LIVE_ACTIVITY_STAGES, VOICE_FAILURE_AREAS, parseAutomaticErrorEvent,
  parseLiveActivityEvent, type AutomaticErrorEvent, type LiveActivityEvent } from './automaticErrorReport';
import { buildDiagnosticBundle, type DiagnosticBundle, type DiagnosticPlatform } from './diagnosticLogBundle';
import type { DiagnosticDelivery } from './diagnosticLogsContract';

const DAILY_LIMIT = 3;
const DAY_MS = 86_400_000;
const SHARED_SEND_LEASE_MS = 31_000;

type Attempt = { key: string; at: number };
type ReportEvent = AutomaticErrorEvent | LiveActivityEvent;
type ReportState = {
  version: number;
  enabled: boolean;
  attempts: Attempt[];
  lastDelivery: DiagnosticDelivery['status'] | 'sending' | null;
};

type ReportEffects = {
  read: () => string | null;
  write: (content: string) => void;
  shared?: boolean;
  liveActivity?: true;
  platform: DiagnosticPlatform;
  configured: () => boolean;
  send: (bundle: DiagnosticBundle, signal: AbortSignal) => Promise<DiagnosticDelivery>;
  save?: (bundle: DiagnosticBundle, delivery: DiagnosticDelivery) => void;
  now?: () => number;
  reserveDeferred?: (reserve: () => void) => void;
};

export class AutomaticErrorReports {
  private current: ReportState;
  private pending: AbortController | null = null;
  private deferred = new Map<string, ReportEvent>();
  private sharedWake: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly effects: ReportEffects) {
    this.current = this.read();
    if (this.current.lastDelivery === 'sending' && !effects.shared) this.current.lastDelivery = 'unknown';
  }

  private dailyLimit() {
    return this.effects.liveActivity ? LIVE_ACTIVITY_STAGES.length : DAILY_LIMIT;
  }

  private read(): ReportState {
    const version=this.effects.liveActivity?LIVE_ACTIVITY_CONSENT_VERSION:AUTOMATIC_ERROR_CONSENT_VERSION;
    const off = {version, enabled: false, attempts: [], lastDelivery: null};
    try {
      const raw = this.effects.read();
      if (!raw) return off;
      const saved = JSON.parse(raw) as ReportState;
      if (saved.version !== version || typeof saved.enabled !== 'boolean' ||
          !Array.isArray(saved.attempts) || saved.attempts.length > this.dailyLimit() ||
          !saved.attempts.every(item => typeof item?.key === 'string' && item.key.length <= 160 && Number.isFinite(item.at))) return off;
      return saved;
    } catch { return off; }
  }

  syncStoredState() {
    if (!this.effects.shared) return;
    this.current = this.read();
    if (!this.current.enabled) this.cancelPending();
  }

  observeSharedStorageChange(newValue: string | null) {
    if (!this.effects.shared) return;
    // A page may receive old storage events after resuming. Honor an intervening opt-out
    // even if a later opt-in is already the current stored value.
    let enabled = false;
    try { enabled = newValue !== null && JSON.parse(newValue)?.enabled === true; }
    catch { /* An unreadable preference does not authorize a queued report. */ }
    if (!enabled) this.cancelPending();
    this.resumeDeferred();
  }

  private cancelPending() {
    this.deferred.clear();
    this.clearSharedWake();
    const pending = this.pending;
    this.pending = null;
    pending?.abort();
  }

  private clearSharedWake() {
    if (!this.sharedWake) return;
    clearTimeout(this.sharedWake);
    this.sharedWake = null;
  }

  private sharedSendRemaining(now: number) {
    const latest = this.current.attempts.at(-1);
    return this.effects.shared && this.current.lastDelivery === 'sending' && latest
      ? Math.min(SHARED_SEND_LEASE_MS, Math.max(0, latest.at + SHARED_SEND_LEASE_MS - now))
      : 0;
  }

  private wakeAfterSharedSend(remaining: number) {
    if (this.sharedWake !== null) return;
    this.sharedWake = setTimeout(() => {
      this.sharedWake = null;
      this.resumeDeferred();
    }, remaining);
  }

  private resumeDeferred() {
    this.syncStoredState();
    if (this.pending || !this.deferred.size) {
      this.clearSharedWake();
      return;
    }
    const remaining = this.sharedSendRemaining((this.effects.now ?? Date.now)());
    this.clearSharedWake();
    if (remaining) this.wakeAfterSharedSend(remaining);
    else if (this.effects.reserveDeferred) this.effects.reserveDeferred(() => this.drainDeferred());
    else this.drainDeferred();
  }

  status() {
    this.syncStoredState();
    return {enabled: this.current.enabled, configured: this.effects.configured(), lastDelivery: this.current.lastDelivery};
  }

  setConsent(enabled: boolean) {
    this.syncStoredState();
    if (!enabled) this.cancelPending();
    if (enabled && !this.effects.configured()) throw new Error('개발자 수신함이 설정되어 있지 않습니다.');
    this.persist({...this.current, enabled,
      lastDelivery: !enabled && this.current.lastDelivery === 'sending' ? 'unknown' : this.current.lastDelivery});
    return this.status();
  }

  report(input: ReportEvent): boolean {
    const event = this.effects.liveActivity?parseLiveActivityEvent(input):parseAutomaticErrorEvent(input);
    if (!event) return false;
    this.syncStoredState();
    if (!this.current.enabled || !this.effects.configured()) return false;
    const now = (this.effects.now ?? Date.now)();
    const activity=event.source==='live-activity';
    const key = JSON.stringify(activity?[event.source,event.stage]:[event.source, event.errorClass, event.build, event.line, event.column, ...(event.area ? [event.area] : [])]);
    const attempts = this.current.attempts.filter(item => item.at > now - DAY_MS);
    if (attempts.some(item => item.key === key) || this.deferred.has(key)) return false;
    if (attempts.length + this.deferred.size >= this.dailyLimit()) return false;
    const sharedRemaining = this.sharedSendRemaining(now);
    if (this.pending || sharedRemaining) {
      if (!activity&&!VOICE_FAILURE_AREAS.some(area => area === event.area)) return false;
      this.deferred.set(key, event);
      // This event has no attempt reservation yet. A sibling finishing (or losing
      // its lease) can release it without retrying a possibly submitted report.
      if (!this.pending) this.wakeAfterSharedSend(sharedRemaining);
      return true;
    }
    this.persist({...this.current, attempts: [...attempts, {key, at: now}], lastDelivery: 'sending'});
    const controller = new AbortController();
    this.pending = controller;
    void this.deliver(event, {key, at: now}, controller);
    return true;
  }

  private persist(state: ReportState) {
    this.effects.write(JSON.stringify(state));
    this.current = state;
  }

  private async deliver(event: ReportEvent, attempt: Attempt, controller: AbortController) {
    try {
      const bundle = await buildDiagnosticBundle({
        platform: this.effects.platform,
        appVersion: event.build ? `v${event.build}` : 'unknown',
        osVersion: this.effects.platform,
        now: new Date(attempt.at),
        sources: [{
          name: event.source==='live-activity'?'라이브 동작 자동 보고':'앱 오류 자동 보고',
          maxChars: 512,
          read: () => event.source==='live-activity'?`event: ${event.source}\nstage: ${event.stage}`:[
            `event: ${event.source}`,
            `class: ${event.errorClass}`,
            ...(event.area ? [`area: ${event.area}`] : []),
            `location: ${event.line}:${event.column}`,
          ].join('\n'),
        }],
      });
      if (controller.signal.aborted || !this.ownsAttempt(attempt)) return;
      const delivery = await this.effects.send(bundle, controller.signal);
      if (controller.signal.aborted) return;
      this.effects.save?.(bundle, delivery);
      this.finish(attempt, delivery.status);
    } catch {
      if (!controller.signal.aborted) {
        try { this.finish(attempt, 'unknown'); } catch { /* Reporting cannot break the app. */ }
      }
    } finally {
      if (this.pending === controller) this.pending = null;
      if (!controller.signal.aborted) this.resumeDeferred();
    }
  }

  private drainDeferred() {
    if (this.pending) return;
    for (const [key, event] of this.deferred) {
      this.deferred.delete(key);
      try {
        if (this.report(event)) return;
      } catch { /* Reporting cannot break the app. */ }
    }
  }

  private ownsAttempt(attempt: Attempt): boolean {
    this.syncStoredState();
    const latest = this.current.attempts.at(-1);
    return this.current.enabled && latest?.key === attempt.key && latest.at === attempt.at;
  }

  private finish(attempt: Attempt, status: ReportState['lastDelivery']) {
    if (this.ownsAttempt(attempt)) this.persist({...this.current, lastDelivery: status});
  }
}
