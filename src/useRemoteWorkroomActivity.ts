import {useCallback, useEffect, useRef, useState} from 'react';
import {AI_TERMINAL_ACTIVITY_FEATURE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, type AiTerminalActivityEntry, type AiTerminalRequest, type AiTerminalResponse, type AiTerminalSummary} from './aiTerminalProtocol';
import {feedSelectedMacActivity} from './deviceNotifyFeeds';
import {REMOTE_ACTIVITY_ACK_KEY, REMOTE_ACTIVITY_HOT_MS, REMOTE_ACTIVITY_IDLE_MS, acknowledgeRemoteActivity, readRemoteActivityAcks, remoteActivityHot, subscribeRemoteActivityAcks, type RemoteActivityAcks} from './remoteWorkroomActivity';

/**
 * This phone's acknowledgments for one Mac, shared by every surface of the page: the home feed and the Workroom overview
 * (which stays mounted, hidden, after its first visit) read the same set the moment either acknowledges, and another tab
 * of this phone follows through the `storage` event. Never sent to the Mac.
 */
export function useRemoteActivityAcks(host: string): RemoteActivityAcks {
  const [state, setState] = useState(() => ({host, acks: readRemoteActivityAcks(host)}));
  useEffect(() => {
    setState({host, acks: readRemoteActivityAcks(host)});
    const off = subscribeRemoteActivityAcks((changed, acks) => { if (changed === host) setState({host, acks}); });
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === REMOTE_ACTIVITY_ACK_KEY) setState({host, acks: readRemoteActivityAcks(host)}); };
    window.addEventListener('storage', onStorage);
    return () => { off(); window.removeEventListener('storage', onStorage); };
  }, [host]);
  return state.host === host ? state.acks : readRemoteActivityAcks(host);
}

export interface RemoteWorkroomActivityState {
  /** null: not read yet, the Mac lacks terminal-activity-v1, or it refused the look (rows then read 실행 중). */
  entries: ReadonlyMap<string, AiTerminalActivityEntry> | null;
  acks: RemoteActivityAcks;
  /** Acknowledges a finished turn on this phone only (never sent). */
  acknowledge: (session: Pick<AiTerminalSummary, 'id'>) => void;
  /** When the states shown were read (null before the first answer). */
  at: number | null;
  /** The last look failed (not a refusal): the states shown are the ones read at `at`. */
  failed: boolean;
}

/**
 * The phone Workroom's session picker states (terminal-activity-v1). Looks only while `enabled` (a remote Mac that
 * advertised the feature, never a community device) and `looking` (the overview is on screen): every 5 s while a question
 * waits or the AI works, else every 30 s, never while the page is hidden. One request at a time; a Mac that stops knowing
 * the operation ends the looks for this host. A failed look keeps the last states (the panel's list says when the
 * connection is in trouble).
 */
export function useRemoteWorkroomActivity({enabled, looking, host, request, name}: {
  enabled: boolean; looking: boolean; host: string;
  /** The session's display name for 「알림 · 이 기기」 (src/deviceNotify.ts); the notice goes without one when absent. */
  name?: (sessionId: string) => string | undefined;
  request: (request: Omit<AiTerminalRequest, 'requestId'>) => Promise<AiTerminalResponse>;
}): RemoteWorkroomActivityState {
  const [entries, setEntries] = useState<Map<string, AiTerminalActivityEntry> | null>(null);
  const [read, setRead] = useState<{at: number | null; failed: boolean}>({at: null, failed: false});
  const acks = useRemoteActivityAcks(host);
  const acksRef = useRef(acks); acksRef.current = acks;
  const requestRef = useRef(request); requestRef.current = request;
  const nameRef = useRef(name); nameRef.current = name;
  const entriesRef = useRef(entries); entriesRef.current = entries;
  const inFlight = useRef(false), hot = useRef(false), lastAt = useRef(0), refused = useRef(false), generation = useRef(0), notified = useRef(false);
  useEffect(() => { setEntries(null); setRead({at: null, failed: false}); refused.current = false; lastAt.current = 0; hot.current = false; inFlight.current = false; generation.current++; notified.current = false; }, [host]);
  useEffect(() => {
    if (!enabled || !looking) return;
    const look = (force = false) => {
      if (inFlight.current || refused.current || document.hidden) return;
      if (!force && Date.now() - lastAt.current < (hot.current ? REMOTE_ACTIVITY_HOT_MS : REMOTE_ACTIVITY_IDLE_MS) - 250) return;
      const mine = generation.current; inFlight.current = true; lastAt.current = Date.now();
      requestRef.current({operation: 'activity', waitMs: 0}).then(result => {
        if (mine !== generation.current || !Array.isArray(result.activity)) return;
        hot.current = remoteActivityHot(result.activity);
        // This device's notices (edges only, this page only): the same read, no request of its own. The first read since this
        // Mac was selected is a baseline — the fleet strip fed the same Mac with fewer rows (src/deviceNotifyFeeds.ts).
        feedSelectedMacActivity({host, activity: result.activity, acks: acksRef.current, name: nameRef.current, first: !notified.current});
        notified.current = true;
        setEntries(new Map(result.activity.map(entry => [entry.sessionId, entry])));
        setRead({at: Date.now(), failed: false});
      }).catch(error => {
        if (mine !== generation.current) return;
        if (error instanceof Error && error.message === AI_TERMINAL_UNKNOWN_REQUEST_ERROR) { refused.current = true; hot.current = false; setEntries(null); setRead({at: null, failed: false}); }
        else setRead(prior => prior.failed ? prior : {...prior, failed: true});
      }).finally(() => { if (mine === generation.current) inFlight.current = false; });
    };
    look(true);
    const timer = setInterval(() => look(), REMOTE_ACTIVITY_HOT_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') look(true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
    // `host` too: another Mac that also has the feature gets its first look now, not on the next tick.
  }, [enabled, looking, host]);
  // Already acknowledged turns are not written again (the panel calls this whenever a session view shows).
  const acknowledge = useCallback((session: Pick<AiTerminalSummary, 'id'>) => {
    const entry = entriesRef.current?.get(session.id);
    if (entry?.state === 'turn-finished' && (acksRef.current[session.id] ?? -1) < entry.since) acknowledgeRemoteActivity(host, session.id, entry.since);
  }, [host]);
  return {entries: enabled ? entries : null, acks, acknowledge, at: enabled ? read.at : null, failed: enabled && read.failed};
}

/** Page-life memory of what each Mac said about terminal-activity-v1 (a reinstalled older Mac is caught by the look's refusal). */
const supportByHost = new Map<string, boolean>();
/** The same page-life answer for the other Macs' reader (src/remoteFleetActivity.ts), so one Mac is probed once per page. */
export const remoteActivitySupportCache = {
  get: (host: string): boolean | undefined => supportByHost.get(host),
  set: (host: string, supported: boolean): void => { supportByHost.set(host, supported); },
};

/**
 * Whether the selected Mac advertises terminal-activity-v1, asked once per host for this page's life with the terminal
 * `list` and `capabilities` (the probe the home Workroom feed makes; a Mac that predates `capabilities` refuses the key and
 * is not asked again). Asked only while `enabled`; `null` until known. The caller passes only the selected own Mac, never a
 * community device. Never sends `activity` itself.
 */
export function useRemoteActivitySupport({enabled, host, request}: {
  enabled: boolean; host: string;
  request: (request: Omit<AiTerminalRequest, 'requestId'>) => Promise<AiTerminalResponse>;
}): boolean | null {
  const [known, setKnown] = useState<{host: string; supported: boolean} | null>(() => supportByHost.has(host) ? {host, supported: supportByHost.get(host)!} : null);
  const requestRef = useRef(request); requestRef.current = request;
  const asking = useRef(''), mounted = useRef(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (supportByHost.has(host)) { setKnown({host, supported: supportByHost.get(host)!}); return; }
    if (!enabled || !host || asking.current === host) return;
    asking.current = host;
    requestRef.current({operation: 'list', capabilities: true} as Omit<AiTerminalRequest, 'requestId'>).then(result => {
      const supported = Array.isArray(result.features) && result.features.includes(AI_TERMINAL_ACTIVITY_FEATURE);
      supportByHost.set(host, supported);
      if (mounted.current) setKnown({host, supported});
    }).catch(error => {
      // A Mac that does not know `capabilities` is an older Mac: no states. Any other failure is asked again later.
      if (error instanceof Error && error.message === AI_TERMINAL_UNKNOWN_REQUEST_ERROR) { supportByHost.set(host, false); if (mounted.current) setKnown({host, supported: false}); }
      else setTimeout(() => { if (mounted.current) setAttempt(value => value + 1); }, REMOTE_ACTIVITY_IDLE_MS);
    }).finally(() => { if (asking.current === host) asking.current = ''; });
  }, [enabled, host, attempt]);
  return known?.host === host ? known.supported : null;
}
