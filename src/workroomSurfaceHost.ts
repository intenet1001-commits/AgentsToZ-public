import { createHash, randomBytes } from 'node:crypto';
import { parseSurfaceMessages, resolveSurfacePress } from './workroomSurfaceCatalog';
import { workroomSurfaceLine } from './workroomSurfaceLine';
import {
  normalizeSurfaceAction, surfaceActionId, surfaceNonce,
  type SurfaceCard, type SurfaceReceipt, type SurfaceSource,
} from './workroomSurfaceProtocol';

const SEND_INTERVAL_MS = 2000;
const HOUR_MS = 60 * 60 * 1000;
const RECEIPTS_PER_SESSION = 64;
const CLOSED_PER_SESSION = 4;

type CloseReason = 'deleted' | 'replaced' | 'superseded' | 'conversation-changed' | 'dismissed' | 'muted';
type OpenCard = {
  card: SurfaceCard;
  instance: string;
  state: 'open' | 'in-flight' | 'answered' | 'unknown';
  selected?: { label: string; by: SurfaceSource; at: number };
};
type ClosedCard = { instance: string; state: 'answered' | 'closed'; reason: CloseReason };
type SendResult =
  | { ok: true; boot: string; instance: string; effect: 'created' | 'replaced' | 'deleted' }
  | { ok: false; reason: 'invalid' | 'muted' | 'busy' | 'budget' | 'integrity' | 'no-card' };
type Session = {
  card: OpenCard | null;
  closed: ClosedCard[];
  muted: boolean;
  quiet: boolean;
  lastSend: number;
  createdThisTurn: number;
  createdAt: number[];
  receipts: Map<string, SurfaceReceipt>;
  sends: Map<string, { hash: string; result: SendResult }>;
};

type WriteResult = 'written' | 'unwritten' | 'unknown';
type PressAccess = {
  by: SurfaceSource;
  /** Recheck foreground authorization, session state and pending prompts. A false result prevents writing. */
  ready: () => boolean;
  /** Check canWrite before every PTY write, including Enter. Report unwritten only when no bytes were sent. */
  write: (line: string, actionId: string, canWrite: () => boolean) => Promise<WriteResult>;
};

function retain<T>(map: Map<string, T>, id: string, value: T) {
  map.set(id, value);
  if (map.size > RECEIPTS_PER_SESSION) map.delete(map.keys().next().value!);
}

/** Volatile card and receipt state. The route must bind sessionId and source independently of request data. */
export class WorkroomSurfaceHost {
  readonly boot: string;
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly clock = Date.now, private readonly nonce = () => randomBytes(12).toString('hex')) {
    this.boot = this.nonce();
    if (!surfaceNonce(this.boot)) throw new Error('Invalid Workroom card boot nonce');
  }

  private session(sessionId: string): Session {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const created: Session = {
      card: null, closed: [], muted: false, quiet: false, lastSend: -Infinity,
      createdThisTurn: 0, createdAt: [], receipts: new Map(), sends: new Map(),
    };
    this.sessions.set(sessionId, created);
    return created;
  }

  private closeCard(session: Session, reason: CloseReason) {
    const current = session.card;
    if (!current) return;
    session.closed.unshift({
      instance: current.instance, state: current.state === 'answered' ? 'answered' : 'closed', reason,
    });
    if (session.closed.length > CLOSED_PER_SESSION) session.closed.pop();
    session.card = null;
  }

  send(sessionId: string, requestId: string, messages: unknown): SendResult {
    const parsed = parseSurfaceMessages(messages);
    if (!surfaceActionId(requestId) || !parsed.ok) return { ok: false, reason: 'invalid' };
    const request = parsed.command;
    const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const session = this.session(sessionId);
    const prior = session.sends.get(requestId);
    if (prior) return prior.hash === hash ? { ...prior.result } : { ok: false, reason: 'integrity' };

    const now = this.clock();
    let result: SendResult;
    const current = session.card;
    if (session.muted) result = { ok: false, reason: 'muted' };
    else if (current?.state === 'in-flight') result = { ok: false, reason: 'busy' };
    else if (now - session.lastSend < SEND_INTERVAL_MS) result = { ok: false, reason: 'budget' };
    else {
      session.lastSend = now;
      if (request.op === 'delete') {
        if (current?.card.surfaceId !== request.surfaceId) result = { ok: false, reason: 'no-card' };
        else {
          this.closeCard(session, 'deleted');
          result = { ok: true, boot: this.boot, instance: current.instance, effect: 'deleted' };
        }
      } else {
        result = this.create(session, request.card, now);
      }
    }
    retain(session.sends, requestId, { hash, result });
    return { ...result };
  }

  private create(session: Session, card: SurfaceCard, now: number): SendResult {
    const current = session.card;
    if (current?.card.surfaceId === card.surfaceId) return { ok: false, reason: 'integrity' };
    session.createdAt = session.createdAt.filter(time => now - time < HOUR_MS);
    if (session.createdThisTurn >= 3 || session.createdAt.length >= 10) return { ok: false, reason: 'budget' };
    const instance = this.nonce();
    if (!surfaceNonce(instance) || instance === this.boot || instance === current?.instance ||
        session.closed.some(closed => closed.instance === instance)) throw new Error('Invalid Workroom card instance nonce');
    this.closeCard(session, 'replaced');
    session.card = { card, instance, state: 'open' };
    session.createdThisTurn++;
    session.createdAt.push(now);
    return { ok: true, boot: this.boot, instance, effect: current ? 'replaced' : 'created' };
  }

  read(sessionId: string) {
    const session = this.sessions.get(sessionId);
    return {
      boot: this.boot,
      muted: session?.muted ?? false,
      quiet: session?.quiet ?? false,
      current: session?.card ? structuredClone(session.card) : null,
    };
  }

  receipt(sessionId: string, actionId: string): SurfaceReceipt {
    const saved = this.sessions.get(sessionId)?.receipts.get(actionId);
    return saved ? { ...saved } : { boot: this.boot, actionId, state: 'not-found' };
  }

  startTurn(sessionId: string, fromCard = false) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.createdThisTurn = 0;
    if (!fromCard) this.closeCard(session, 'superseded');
  }

  changeConversation(sessionId: string) {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.createdThisTurn = 0;
    this.closeCard(session, 'conversation-changed');
  }

  endSession(sessionId: string) {
    this.sessions.delete(sessionId);
  }

  async act(sessionId: string, input: unknown, access: PressAccess | undefined): Promise<SurfaceReceipt | null> {
    const action = normalizeSurfaceAction(input);
    if (!action || !access) return null;
    const { actionId } = action;
    const session = this.session(sessionId);
    const prior = session.receipts.get(actionId);
    if (prior) return { ...prior };
    const record = (state: SurfaceReceipt['state'], extra?: Pick<SurfaceReceipt, 'by' | 'line' | 'reason'>) => {
      const receipt = { boot: this.boot, actionId, state, ...extra };
      retain(session.receipts, actionId, receipt);
      return { ...receipt };
    };

    if (action.op === 'mute') {
      if (!action.on && access.by !== 'mac') return record('rejected', { reason: 'mac-only' });
      session.muted = action.on;
      if (action.on) this.closeCard(session, 'muted');
      return record('closed');
    }
    const current = session.card;
    if (action.boot !== this.boot) return record('stale');
    if (!current || action.instance !== current.instance) {
      const closed = session.closed.find(card => card.instance === action.instance);
      return closed ? record(closed.state, { reason: closed.reason }) : record('stale');
    }
    if (current.state === 'in-flight') return record('rejected', { reason: 'busy' });
    if (current.state === 'answered' || current.state === 'unknown') return record(current.state);
    if (action.op === 'dismiss') {
      this.closeCard(session, 'dismissed');
      session.quiet = true;
      return record('closed', { reason: 'dismissed' });
    }
    if (!access.ready()) return record('rejected', { reason: 'not-ready' });
    const press = resolveSurfacePress(current.card, action.componentId, action.values);
    if (!press) return record('rejected', { reason: 'invalid-press' });
    const line = workroomSurfaceLine(press.label, press.input, access.by, actionId);

    current.state = 'in-flight';
    record('in-flight', { by: access.by });
    const canWrite = () => this.sessions.get(sessionId) === session && session.card === current &&
      !session.muted && current.state === 'in-flight' && access.ready();
    let result: WriteResult;
    try {
      result = await access.write(line, actionId, canWrite);
    } catch {
      result = 'unknown';
    }
    if (result === 'written') {
      current.state = 'answered';
      current.selected = { label: press.label, by: access.by, at: this.clock() };
      session.quiet = false;
      return record('written', { by: access.by, line });
    }
    if (result === 'unwritten') {
      current.state = 'open';
      return record('rejected', { reason: 'not-written' });
    }
    current.state = 'unknown';
    return record('unknown', { by: access.by });
  }
}
