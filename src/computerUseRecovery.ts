import {Database} from 'bun:sqlite';
import {randomUUID} from 'node:crypto';
import {chmodSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {parseComputerUseScope,type ComputerUseScope} from './computerUseScopeProtocol';

export interface ComputerUseRecoveryEntry {
  bundleId: string; windowId: number; operation: 'press' | 'set-value' | 'click'; requestId: string; sessionId: string; lane: string;
}
export interface ComputerUseRecoveryRecord extends ComputerUseRecoveryEntry {
  id: string; state: 'unknown' | 'reviewed'; createdAt: number; reviewedAt: number | null;
}
/** What the host needs from the ledger. `exclude`: rows the calling host itself has in flight (see `begin`). */
export interface ComputerUseRecoveryStore {
  begin(entry: ComputerUseRecoveryEntry, exclude?: Iterable<string>): string;
  settle(id: string): void;
  unresolved(bundleId: string): ComputerUseRecoveryRecord[];
  blockedByScope?(bundleId:string):boolean;
}
/** Every v2 input recorded before it is sent. scope-act joined 2026-11-16: an older ledger's CHECK is rebuilt to take it. */
export const SCOPED_RECOVERY_OPERATIONS=['scope-click','scope-type-text','scope-key','scope-scroll','scope-drag','scope-focus-app','scope-act'] as const;
export type ScopedRecoveryOperation=typeof SCOPED_RECOVERY_OPERATIONS[number];
const SCOPE_OPERATIONS_SQL=SCOPED_RECOVERY_OPERATIONS.map(op=>`'${op}'`).join(',');
/** The scope table's CHECK before scope-act (2026-11-16), as every earlier version wrote it. */
const PRIOR_SCOPE_CHECK=/CHECK\s*\(\s*operation\s+IN\s*\(\s*'scope-click'\s*,\s*'scope-type-text'\s*,\s*'scope-key'\s*,\s*'scope-scroll'\s*,\s*'scope-drag'\s*,\s*'scope-focus-app'\s*\)\s*\)/i;
const CURRENT_SCOPE_CHECK=new RegExp(`CHECK\\s*\\(\\s*operation\\s+IN\\s*\\(\\s*${SCOPED_RECOVERY_OPERATIONS.map(op=>`'${op}'`).join('\\s*,\\s*')}\\s*\\)\\s*\\)`,'i');
/**
 * `target` (desktop grants only): the one app an aimed action went to — act, focus-app, or an input with applicationId,
 * which Control lands only in that app. Its unknown result then holds that app, not the whole Mac (2026-11-18): one lost
 * answer in Slack used to stop every app until a person reached the Mac's settings.
 */
export interface ScopedRecoveryEntry {scope:ComputerUseScope;operation:ScopedRecoveryOperation;requestId:string;sessionId:string;lane:string;target?:string}
export interface ScopedRecoveryRecord {id:string;scopeKind:'desktop'|'application';bundleId:string|null;operation:ScopedRecoveryOperation;requestId:string;sessionId:string;lane:string;state:'unknown'|'reviewed';createdAt:number;reviewedAt:number|null}
export interface ComputerUseApplicationClaim {
  id:string;bundleId:string;ownerKey:string;label:string;source:'live'|'use';person:0|1;
}
export const COMPUTER_USE_APPLICATION_CLAIM_LIMIT=64;
export const COMPUTER_USE_RECOVERY_LIMITS = {rows: 128, reviewedRetentionMs: 30 * 86_400_000} as const;
const L = COMPUTER_USE_RECOVERY_LIMITS;
const token = (v: unknown, max: number) => typeof v === 'string' && v.length <= max && /^[A-Za-z0-9_.-]+$/.test(v);
const COLUMNS = 'id,bundleId,windowId,operation,requestId,sessionId,lane,state,createdAt,reviewedAt';
/**
 * Durable ledger of native actions whose result nobody knows. A row is written `unknown` (FULL sync) before the
 * action is sent and deleted once the worker answers definitely, so only a lost answer, a crash or a restart leaves
 * one. While any unknown row names an app, nobody gets a new grant for it or sends it another action until a person
 * reviews the row. Local metadata only: no typed values, labels, element text, window titles, secrets or approvals.
 * Reviewed rows stay 30 days as the person's history. Unknown rows never expire by themselves: a full ledger refuses
 * new actions instead of evicting them.
 */
export class ComputerUseRecovery implements ComputerUseRecoveryStore {
  private db: Database;
  constructor(path: string, private readonly options: {now?: () => number} = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    this.db = new Database(path, {create: true});
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;`);
    try { this.db.transaction(() => {
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS computer_use_actions(id TEXT PRIMARY KEY, bundleId TEXT NOT NULL, windowId INTEGER NOT NULL,
        operation TEXT NOT NULL CHECK(operation IN ('press','set-value','click')), requestId TEXT NOT NULL, sessionId TEXT NOT NULL,
        lane TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('unknown','reviewed')), createdAt INTEGER NOT NULL, reviewedAt INTEGER);`);
      const table = this.db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='computer_use_actions'").get() as {sql: string};
      const legacy = /CHECK\s*\(\s*operation\s+IN\s*\(\s*'press'\s*,\s*'set-value'\s*\)\s*\)/i;
      const current = /CHECK\s*\(\s*operation\s+IN\s*\(\s*'press'\s*,\s*'set-value'\s*,\s*'click'\s*\)\s*\)/i;
      if (legacy.test(table.sql)) {
        const columns = this.db.query('PRAGMA table_info(computer_use_actions)').all() as {name:string}[];
        const expected = COLUMNS.split(',');
        if (columns.length !== expected.length || columns.some((column, i) => column.name !== expected[i])) {
          throw Error('알 수 없는 복구 기록 열이 있어 안전하게 갱신할 수 없습니다.');
        }
        const renamed = table.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?computer_use_actions["`\]]?/i,
          'CREATE TABLE computer_use_actions_migrating').replace(legacy, "CHECK(operation IN ('press','set-value','click'))");
        if (renamed === table.sql || !renamed.startsWith('CREATE TABLE computer_use_actions_migrating')) throw Error('복구 기록 스키마를 안전하게 갱신할 수 없습니다.');
        const dependent = this.db.query("SELECT sql FROM sqlite_master WHERE tbl_name='computer_use_actions' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type, name").all() as {sql:string}[];
        this.db.exec(renamed);
        this.db.exec(`INSERT INTO computer_use_actions_migrating(${COLUMNS}) SELECT ${COLUMNS} FROM computer_use_actions;
          DROP TABLE computer_use_actions; ALTER TABLE computer_use_actions_migrating RENAME TO computer_use_actions;`);
        for (const row of dependent) this.db.exec(row.sql);
      } else if (!current.test(table.sql)) throw Error('알 수 없는 복구 기록 스키마입니다.');
      this.db.exec('CREATE INDEX IF NOT EXISTS computer_use_actions_app ON computer_use_actions(bundleId, state)');
      this.db.exec(`CREATE TABLE IF NOT EXISTS computer_use_scope_actions(id TEXT PRIMARY KEY,scopeKind TEXT NOT NULL CHECK(scopeKind IN ('desktop','application')),bundleId TEXT,
        operation TEXT NOT NULL CHECK(operation IN (${SCOPE_OPERATIONS_SQL})),
        requestId TEXT NOT NULL,sessionId TEXT NOT NULL,lane TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('unknown','reviewed')),createdAt INTEGER NOT NULL,reviewedAt INTEGER,
        CHECK((scopeKind='desktop' AND bundleId IS NULL) OR (scopeKind='application' AND bundleId IS NOT NULL)));
        CREATE INDEX IF NOT EXISTS computer_use_scope_actions_overlap ON computer_use_scope_actions(scopeKind,bundleId,state);`);
      const scopeColumns=this.db.query('PRAGMA table_info(computer_use_scope_actions)').all() as {name:string}[];
      const expectedScope=['id','scopeKind','bundleId','operation','requestId','sessionId','lane','state','createdAt','reviewedAt'];
      if(scopeColumns.length!==expectedScope.length||scopeColumns.some((column,index)=>column.name!==expectedScope[index]))throw Error('알 수 없는 범위 복구 기록 열이 있어 안전하게 열 수 없습니다.');
      // A ledger from before scope-act keeps every row (unknown ones above all) in a table rebuilt with the wider CHECK.
      const scopeTable=this.db.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='computer_use_scope_actions'").get() as {sql:string};
      if(PRIOR_SCOPE_CHECK.test(scopeTable.sql)){
        const rebuilt=scopeTable.sql.replace(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?computer_use_scope_actions["`\]]?/i,'CREATE TABLE computer_use_scope_actions_migrating')
          .replace(PRIOR_SCOPE_CHECK,`CHECK(operation IN (${SCOPE_OPERATIONS_SQL}))`);
        if(rebuilt===scopeTable.sql||!rebuilt.startsWith('CREATE TABLE computer_use_scope_actions_migrating')||!CURRENT_SCOPE_CHECK.test(rebuilt))throw Error('범위 복구 기록 스키마를 안전하게 갱신할 수 없습니다.');
        const cols=expectedScope.join(',');
        this.db.exec(rebuilt);
        this.db.exec(`INSERT INTO computer_use_scope_actions_migrating(${cols}) SELECT ${cols} FROM computer_use_scope_actions;
          DROP TABLE computer_use_scope_actions; ALTER TABLE computer_use_scope_actions_migrating RENAME TO computer_use_scope_actions;
          CREATE INDEX IF NOT EXISTS computer_use_scope_actions_overlap ON computer_use_scope_actions(scopeKind,bundleId,state);`);
      }else if(!CURRENT_SCOPE_CHECK.test(scopeTable.sql))throw Error('알 수 없는 범위 복구 기록 스키마입니다.');
      this.db.exec(`CREATE TABLE IF NOT EXISTS computer_use_receive_restrictions (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), version TEXT NOT NULL, settings TEXT NOT NULL);`);
      this.db.exec(`CREATE TABLE IF NOT EXISTS computer_use_application_claims (
        bundleId TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, ownerKey TEXT NOT NULL, label TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('live','use')), person INTEGER NOT NULL CHECK(person IN (0,1)));`);
    }).immediate(); } catch (error) { this.db.close(); throw error; }
  }
  private now() {return (this.options.now ?? Date.now)();}
  private count() {return (this.db.query('SELECT COUNT(*) AS n FROM computer_use_actions').get() as {n: number}).n;}
  /**
   * Records an action as unknown before it is sent. Throws, and nothing may be sent, when it cannot.
   *
   * Admission is atomic per app: the check for another unknown row of the same app and the insert run in one
   * `BEGIN IMMEDIATE` writer transaction, so two hosts (or processes) sharing this ledger that both pre-checked an
   * empty app cannot both admit an action for it. The refusal carries `code: 'unresolved'`. Apps stay independent.
   * `exclude` lists only rows the calling host is itself sending right now (it serializes its own work per process);
   * another host cannot tell such a row from an abandoned one and is refused.
   */
  begin(entry: ComputerUseRecoveryEntry, exclude: Iterable<string> = []): string {
    if (!token(entry?.bundleId, 200) || !Number.isSafeInteger(entry.windowId) || entry.windowId <= 0
      || !['press', 'set-value', 'click'].includes(entry.operation) || !token(entry.requestId, 128)
      || !token(entry.sessionId, 160) || !token(entry.lane, 64)) throw Error('복구 기록 항목이 올바르지 않습니다.');
    const own = [...exclude];
    if (own.length > 64 || own.some(v => typeof v !== 'string' || !/^[a-f0-9-]{36}$/.test(v))) throw Error('복구 기록 항목이 올바르지 않습니다.');
    const id = randomUUID(), now = this.now(), bundle = entry.bundleId.toLowerCase();
    this.db.transaction(() => {
      this.db.query(`DELETE FROM computer_use_actions WHERE state='reviewed' AND reviewedAt<=?`).run(now - L.reviewedRetentionMs);
      const open = (this.db.query(`SELECT COUNT(*) AS n FROM computer_use_actions WHERE bundleId=? AND state='unknown'
        ${own.length ? `AND id NOT IN (${own.map(() => '?').join(',')})` : ''}`).get(bundle, ...own) as {n: number}).n;
      if (open > 0 || this.blockedByScope(bundle)) throw Object.assign(Error('이 앱에 결과를 모르는 작업이 이미 있어 기록하지 않았습니다.'), {code: 'unresolved'});
      const excess = this.count() - L.rows + 1;
      if (excess > 0) this.db.query(`DELETE FROM computer_use_actions WHERE id IN (SELECT id FROM computer_use_actions
        WHERE state='reviewed' ORDER BY reviewedAt LIMIT ?)`).run(excess);
      if (this.count() >= L.rows) throw Error('결과를 확인하지 못한 컴퓨터 제어 작업이 너무 많습니다. 사람이 먼저 확인해야 합니다.');
      this.db.query(`INSERT INTO computer_use_actions(${COLUMNS}) VALUES(?,?,?,?,?,?,?,'unknown',?,NULL)`)
        .run(id, bundle, entry.windowId, entry.operation, entry.requestId, entry.sessionId, entry.lane, now);
    }).immediate();
    return id;
  }
  /** The worker answered definitely (done, refused or delivered): nothing is left to review. */
  settle(id: string) {this.db.query(`DELETE FROM computer_use_actions WHERE id=? AND state='unknown'`).run(id);}
  unresolved(bundleId: string): ComputerUseRecoveryRecord[] {
    return this.db.query(`SELECT ${COLUMNS} FROM computer_use_actions WHERE bundleId=? AND state='unknown' ORDER BY createdAt LIMIT 32`)
      .all(String(bundleId).toLowerCase()) as ComputerUseRecoveryRecord[];
  }
  /** A broad unknown action blocks a legacy action for every overlapping app, including after restart. */
  blockedByScope(bundleId:string):boolean {
    return !!this.db.query("SELECT 1 FROM computer_use_scope_actions WHERE state='unknown' AND (scopeKind='desktop' OR bundleId=?) LIMIT 1").get(String(bundleId).toLowerCase());
  }
  /** Whether an earlier unknown v1 or v2 action overlaps an action reaching one app (`bundle`) or anywhere (`null`). */
  private unresolvedReach(bundle:string|null):boolean {
    const legacy=bundle===null?this.db.query("SELECT 1 FROM computer_use_actions WHERE state='unknown' LIMIT 1").get():this.db.query("SELECT 1 FROM computer_use_actions WHERE state='unknown' AND bundleId=? LIMIT 1").get(bundle);
    if(legacy)return true;
    return !!(bundle===null?this.db.query("SELECT 1 FROM computer_use_scope_actions WHERE state='unknown' LIMIT 1").get():this.db.query("SELECT 1 FROM computer_use_scope_actions WHERE state='unknown' AND (scopeKind='desktop' OR bundleId=?) LIMIT 1").get(bundle));
  }
  /** Whether an earlier unknown v1 or v2 action overlaps an action of this scope (a desktop action may reach any app). */
  unresolvedScope(value:ComputerUseScope):boolean {
    const scope=parseComputerUseScope(value);
    return this.unresolvedReach(scope.kind==='desktop'?null:scope.application.bundleId.toLowerCase());
  }
  /**
   * A fresh observation under a live grant settles the scoped unknowns it overlaps (2026-11-18, the person's decision:
   * 「애초에 컴퓨터유즈 동의를 받았으니 컴퓨터유즈가 작동을 했어야」). The person consented when the grant opened, so
   * the AI looks again instead of waiting for a review. Nothing is resent: the unknown request ID stays spent, and the
   * next action is a new one decided on this observation. A whole-Mac grant settles every scoped row, an app grant the
   * whole-Mac rows and its own app's. The rows are kept as reviewed (the review screen's metadata, no schema change);
   * legacy v1 rows are not touched — their host has its own in-flight rows in that table.
   */
  settleObservedScope(value:ComputerUseScope):ScopedRecoveryRecord[] {
    const scope=parseComputerUseScope(value),now=this.now();
    return this.db.transaction(()=>{
      const rows=(scope.kind==='desktop'
        ?this.db.query(`SELECT id,scopeKind,bundleId,operation,requestId,sessionId,lane,state,createdAt,reviewedAt FROM computer_use_scope_actions WHERE state='unknown' AND createdAt<=?`).all(now)
        :this.db.query(`SELECT id,scopeKind,bundleId,operation,requestId,sessionId,lane,state,createdAt,reviewedAt FROM computer_use_scope_actions WHERE state='unknown' AND createdAt<=? AND (scopeKind='desktop' OR bundleId=?)`).all(now,scope.application.bundleId.toLowerCase())) as ScopedRecoveryRecord[];
      for(const row of rows)this.db.query("UPDATE computer_use_scope_actions SET state='reviewed',reviewedAt=? WHERE id=? AND state='unknown'").run(now,row.id);
      return rows;
    }).immediate();
  }
  /** One immediate transaction checks both v1 and v2 ledgers before recording the scoped dispatch. */
  beginScope(entry:ScopedRecoveryEntry):string {
    const scope=parseComputerUseScope(entry?.scope);
    if(!(SCOPED_RECOVERY_OPERATIONS as readonly string[]).includes(entry?.operation)||!token(entry.requestId,128)||!token(entry.sessionId,160)||!token(entry.lane,64))throw Error('복구 기록 항목이 올바르지 않습니다.');
    if(entry.target!==undefined&&(scope.kind!=='desktop'||!token(entry.target,200)))throw Error('복구 기록 항목이 올바르지 않습니다.');
    const id=randomUUID(),now=this.now(),bundle=scope.kind==='application'?scope.application.bundleId.toLowerCase():entry.target?.toLowerCase()??null;
    this.db.transaction(()=>{
      this.db.query("DELETE FROM computer_use_scope_actions WHERE state='reviewed' AND reviewedAt<=?").run(now-L.reviewedRetentionMs);
      if(this.unresolvedReach(bundle))throw Object.assign(Error('이 범위에 결과를 모르는 작업이 이미 있습니다.'),{code:'unresolved'});
      // A request ID once sent with an unknown outcome is never sent again, also under a later grant (whose own receipts
      // start empty): its row stays, unknown or settled by an observe, for the review retention. A new action takes a new ID.
      if(this.db.query("SELECT 1 FROM computer_use_scope_actions WHERE requestId=? AND sessionId=? LIMIT 1").get(entry.requestId,entry.sessionId))
        throw Object.assign(Error('결과를 모른 채 이미 보낸 requestId입니다. 다시 보내지 말고 새 requestId를 쓰세요.'),{code:'request-spent'});
      const count=()=>Number((this.db.query('SELECT COUNT(*) AS n FROM computer_use_scope_actions').get() as {n:number}).n);
      const excess=count()-L.rows+1;if(excess>0)this.db.query("DELETE FROM computer_use_scope_actions WHERE id IN (SELECT id FROM computer_use_scope_actions WHERE state='reviewed' ORDER BY reviewedAt LIMIT ?)").run(excess);
      if(count()>=L.rows)throw Error('결과를 확인하지 못한 컴퓨터 제어 작업이 너무 많습니다.');
      this.db.query("INSERT INTO computer_use_scope_actions(id,scopeKind,bundleId,operation,requestId,sessionId,lane,state,createdAt,reviewedAt) VALUES(?,?,?,?,?,?,?,'unknown',?,NULL)")
        .run(id,bundle===null?'desktop':'application',bundle,entry.operation,entry.requestId,entry.sessionId,entry.lane,now);
    }).immediate();return id;
  }
  settleScope(id:string){this.db.query("DELETE FROM computer_use_scope_actions WHERE id=? AND state='unknown'").run(id);}
  pendingScope():ScopedRecoveryRecord[]{return this.db.query(`SELECT id,scopeKind,bundleId,operation,requestId,sessionId,lane,state,createdAt,reviewedAt FROM computer_use_scope_actions WHERE state='unknown' ORDER BY createdAt LIMIT ${L.rows}`).all() as ScopedRecoveryRecord[];}
  reviewScope(id:string){return this.db.query("UPDATE computer_use_scope_actions SET state='reviewed',reviewedAt=? WHERE id=? AND state='unknown'").run(this.now(),id).changes===1;}
  /** For the person's review screen: every action whose result is unknown, oldest first. */
  pending(): ComputerUseRecoveryRecord[] {
    return this.db.query(`SELECT ${COLUMNS} FROM computer_use_actions WHERE state='unknown' ORDER BY createdAt LIMIT ${L.rows}`).all() as ComputerUseRecoveryRecord[];
  }
  /** A person checked the app and accepts its current state. Only a human-facing management path may call this. */
  review(id: string) {
    return this.db.query(`UPDATE computer_use_actions SET state='reviewed', reviewedAt=? WHERE id=? AND state='unknown'`)
      .run(this.now(), id).changes === 1;
  }
  /** The sidecar's restrictive overlay. The existing FULL-sync writer transaction also serializes separate runtimes. */
  receiveRestrictions(): {version:string;settings:string}|null {
    return this.db.query('SELECT version, settings FROM computer_use_receive_restrictions WHERE singleton=1').get() as {version:string;settings:string}|null;
  }
  changeReceiveRestrictions(update:(current:{version:string;settings:string}|null)=>string|null):boolean {
    return this.db.transaction(() => {
      const settings=update(this.receiveRestrictions());
      if(settings===null)return false;
      this.db.query(`INSERT INTO computer_use_receive_restrictions(singleton,version,settings) VALUES(1,?,?)
        ON CONFLICT(singleton) DO UPDATE SET version=excluded.version, settings=excluded.settings`).run(randomUUID(),settings);
      return true;
    }).immediate();
  }
  // This local table stores ownership metadata only. App input always requires a new native grant after restart.
  applicationClaim(bundleId:string):ComputerUseApplicationClaim|null{
    return this.db.query<ComputerUseApplicationClaim,[string]>('SELECT * FROM computer_use_application_claims WHERE bundleId=?').get(bundleId);
  }
  applicationClaims():ComputerUseApplicationClaim[]{
    return this.db.query<ComputerUseApplicationClaim,[]>('SELECT * FROM computer_use_application_claims ORDER BY rowid').all();
  }
  applicationClaimCount(){
    return this.db.query<{count:number},[]>('SELECT COUNT(*) AS count FROM computer_use_application_claims').get()!.count;
  }
  claimApplication(claim:ComputerUseApplicationClaim){
    return this.db.transaction(()=>{
      const current=this.applicationClaim(claim.bundleId);
      if(current)return current.ownerKey===claim.ownerKey&&current.person===0;
      if(this.applicationClaimCount()>=COMPUTER_USE_APPLICATION_CLAIM_LIMIT)return false;
      this.db.query('INSERT INTO computer_use_application_claims(bundleId,id,ownerKey,label,source,person) VALUES(?,?,?,?,?,0)')
        .run(claim.bundleId,claim.id,claim.ownerKey,claim.label,claim.source);
      return true;
    }).immediate();
  }
  markApplicationClaimTakenBack(id:string){
    this.db.query('UPDATE computer_use_application_claims SET person=1 WHERE id=?').run(id);
  }
  releaseApplicationClaim(id:string){
    this.db.query('DELETE FROM computer_use_application_claims WHERE id=?').run(id);
  }
  clearApplicationClaims(){this.db.exec('DELETE FROM computer_use_application_claims');}
  close() {this.db.close();}
}
