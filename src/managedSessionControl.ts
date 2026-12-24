import {createHash} from 'node:crypto';
import {closeSync,lstatSync,openSync} from 'node:fs';
import {Database} from 'bun:sqlite';
import {
  MANAGED_SESSION_ACTION_TOOL,managedSessionRequestIntent,
  type ManagedSessionAction,type ManagedSessionRequestClaim,type SessionEffect,
} from './managedSessionControlProtocol';

export type {SessionEffect} from './managedSessionControlProtocol';
type Mutation = Extract<ManagedSessionAction, {operation: 'instruct' | 'interrupt'}>;
export type ManagedSessionPublicRow = {
  sessionNumber: string; agent: string; title: string | null; surface: string;
  location?:string;
  state: 'working' | 'idle' | 'needs-attention' | 'unknown'; instruct: boolean; interrupt: boolean;
  /** The only tool that may send to this row, or null when none can. */
  sendTool: string | null;
};

export class ManagedSessionControlError extends Error {}

const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const CLAIM_LIMIT = 16384;
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const effectScope = (scope: string, projectId: string) => sha256([scope, projectId]);
const claimOwner = (scope: string) => sha256(['managed-session-request', scope]);

function openReceiptStore(file:string) {
  try {closeSync(openSync(file,'wx',0o600));}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||process.getuid&&(stat.uid!==process.getuid()||(stat.mode&0o077)!==0))
    throw new ManagedSessionControlError('The project session receipt store is unavailable.');
  const db=new Database(file,{readwrite:true});
  try {
    db.run('PRAGMA busy_timeout=2000');
    db.run(`CREATE TABLE IF NOT EXISTS effects (
      scope TEXT, id TEXT, intent TEXT, state TEXT, created INTEGER, PRIMARY KEY(scope,id)
    ) STRICT`);
    // One row per caller and request ID across both session tools and every project.
    db.run(`CREATE TABLE IF NOT EXISTS request_claims (
      owner TEXT, id TEXT, tool TEXT, original TEXT, project TEXT, session TEXT, intent TEXT, created INTEGER,
      PRIMARY KEY(owner,id)
    ) STRICT`);
  } catch (error) { db.close(); throw error; }
  return db;
}

function readClaim(db: Database, scope: string, requestId: string): ManagedSessionRequestClaim | null {
  const id = requestId.toLowerCase();
  const row = db.query<{tool: string; original: string; project: string; session: string; intent: string}, [string, string]>(
    'SELECT tool,original,project,session,intent FROM request_claims WHERE owner=? AND id=?').get(claimOwner(scope), id);
  if (!row) return null;
  const effect = row.tool === MANAGED_SESSION_ACTION_TOOL
    ? db.query<{state: SessionEffect}, [string, string]>('SELECT state FROM effects WHERE scope=? AND id=?')
      .get(effectScope(scope, row.project), id)?.state
    : undefined;
  return {tool: row.tool, requestId: row.original, projectId: row.project, sessionNumber: row.session, intent: row.intent,
    ...(effect ? {effect} : {})};
}

function insertClaim(db: Database, scope: string, claim: Omit<ManagedSessionRequestClaim, 'effect'>, now: number) {
  db.run('DELETE FROM request_claims WHERE created<?', [now - MAX_AGE]);
  const total = db.query<{n: number}, []>('SELECT count(*) AS n FROM request_claims').get()?.n ?? 0;
  if (total >= CLAIM_LIMIT) throw new ManagedSessionControlError('Session request limit reached. Nothing was sent.');
  db.run('INSERT INTO request_claims VALUES (?,?,?,?,?,?,?,?)', [claimOwner(scope), claim.requestId.toLowerCase(), claim.tool,
    claim.requestId, claim.projectId, claim.sessionNumber, claim.intent, now]);
}

/** The request IDs shared by the follow-up tool and the session action tool. `scope` names the caller. */
export function createManagedSessionRequestLedger(file: string) {
  const use = <T,>(work: (db: Database) => T): T => {
    const db = openReceiptStore(file);
    try { return work(db); } finally { db.close(); }
  };
  return {
    read: (scope: string, requestId: string) => use(db => readClaim(db, scope, requestId)),
    /** Claims an unused request ID. Returns the claim that already owns it instead. */
    claim: (scope: string, claim: Omit<ManagedSessionRequestClaim, 'effect'>) => use(db => db.transaction(() => {
      const previous = readClaim(db, scope, claim.requestId);
      if (previous) return previous;
      insertClaim(db, scope, claim, Date.now());
      return null;
    }).immediate()),
  };
}

export function createManagedSessionControl(file: string) {
  const changing=new Set<string>();
  return async function perform(request: ManagedSessionAction, context: {
    scope: string; projectId: string; projectName: string; active: () => boolean;
    inspect(sessionNumber?: string): Promise<{sessions: ManagedSessionPublicRow[]; truncated: boolean}>;
    apply(request: Mutation, active: () => boolean): Promise<SessionEffect>;
    /** The state of a request ID that another tool used first. It never sends. */
    foreign?(claim: ManagedSessionRequestClaim): Promise<SessionEffect>;
  }) {
    const {projectId, projectName, active} = context;
    const requireActive = () => {
      if (!active()) throw new ManagedSessionControlError('The project session connection has ended.');
    };
    const reply = {projectId, projectName};
    requireActive();
    if (request.operation === 'list' || request.operation === 'status') {
      const result = await context.inspect(request.operation === 'status' ? request.sessionNumber : undefined);
      requireActive();
      if (request.operation === 'status' && result.sessions.length !== 1)
        throw new ManagedSessionControlError(result.truncated ? 'The session could not be verified in the partial inventory.' : 'The session is unavailable in this project.');
      return {...reply, ...result};
    }
    const db = openReceiptStore(file);
    const scope = effectScope(context.scope, projectId);
    const id = request.requestId;
    const foreign = async (claim: ManagedSessionRequestClaim) => {
      let state: SessionEffect;
      try { state = await context.foreign?.(claim) ?? 'unknown'; } catch { state = 'unknown'; }
      requireActive();
      return {...reply, requestId: id, state, originalTool: claim.tool};
    };
    try {
      const read = () => db.query<{intent: string; state: SessionEffect}, [string, string]>(
        'SELECT intent,state FROM effects WHERE scope=? AND id=?').get(scope, id);
      if (request.operation === 'receipt') {
        const previous = read();
        if (previous) return {...reply, requestId: id, state: previous.state};
        const claim = readClaim(db, context.scope, id);
        if (claim && claim.tool !== MANAGED_SESSION_ACTION_TOOL && claim.projectId === projectId) return await foreign(claim);
        throw new ManagedSessionControlError('This connection has no receipt for that request ID.');
      }
      const mutation = request;
      const intent = createHash('sha256').update(JSON.stringify(mutation)).digest('hex');
      const requestIntent = managedSessionRequestIntent(mutation.sessionNumber,
        mutation.operation === 'instruct' ? mutation.instruction : undefined);
      const prior = db.transaction(() => {
        requireActive();
        const previous = read();
        if (previous) {
          if (previous.intent !== intent) throw new ManagedSessionControlError('This request ID already belongs to a different session operation.');
          return {own: previous};
        }
        // The ID is free only if no tool has used it in any project of this caller.
        const claim = readClaim(db, context.scope, id);
        if (claim) {
          if (claim.tool === MANAGED_SESSION_ACTION_TOOL || claim.projectId !== projectId
            || claim.sessionNumber !== mutation.sessionNumber || claim.intent !== requestIntent)
            throw new ManagedSessionControlError('This request ID already belongs to a different session operation.');
          return {foreign: claim};
        }
        const now = Date.now();
        db.run('DELETE FROM effects WHERE created<?', [now - MAX_AGE]);
        const total = db.query<{n: number}, []>('SELECT count(*) AS n FROM effects').get()?.n ?? 0;
        const recent = db.query<{n: number}, [string, number]>('SELECT count(*) AS n FROM effects WHERE scope=? AND created>=?').get(scope, now - 60_000)?.n ?? 0;
        if (total >= 8192 || recent >= 12) throw new ManagedSessionControlError('Session action limit reached. Nothing was sent.');
        db.run('INSERT INTO effects VALUES (?,?,?,?,?)', [scope, id, intent, 'unknown', now]);
        insertClaim(db, context.scope, {tool: MANAGED_SESSION_ACTION_TOOL, requestId: id, projectId,
          sessionNumber: mutation.sessionNumber, intent: requestIntent}, now);
        return null;
      }).immediate();
      if (prior?.foreign) return await foreign(prior.foreign);
      if (prior?.own) return {...reply, requestId: id, state: prior.own.state};
      const target=JSON.stringify([projectId,mutation.sessionNumber]);
      let state: SessionEffect;
      if(changing.has(target))state='not-sent';
      else{
        changing.add(target);
        try { state = active() ? await context.apply(mutation, active) : 'not-sent'; }
        catch (error) { state = error instanceof ManagedSessionControlError ? 'not-sent' : 'unknown'; }
        finally {changing.delete(target);}
      }
      db.run('UPDATE effects SET state=? WHERE scope=? AND id=?', [state, scope, id]);
      requireActive();
      return {...reply, requestId: id, state};
    } finally { db.close(); }
  };
}
