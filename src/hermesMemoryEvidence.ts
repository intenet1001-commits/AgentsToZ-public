import { Database, constants } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { saveInteger, saveToken } from './memorySaveContract';

const MAX_TURN_ROWS = 64;
const MAX_TURN_BYTES = 20_000;
const MAX_HOOK_AGE_MS = 120_000;
const UID = /^[a-f0-9]{32}$/;

type HermesRow = {
  id: number;
  role: string;
  content: string | null;
  timestamp: number;
  finish_reason: string | null;
  message_uid: string | null;
  bytes: number | null;
};

export interface HermesTurn {
  first: string;
  last: string;
  completedAt: number;
  bytes: Buffer;
}

function openHermes<T>(path: string, cwd: string, sessionId: string, read: (db: Database) => T): T | null {
  try {
    if (!isAbsolute(path) || !isAbsolute(cwd) || !saveToken(sessionId)) return null;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) return null;
    const db = new Database(path, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_NOFOLLOW);
    try {
      db.exec('PRAGMA busy_timeout=30; PRAGMA cache_size=-256');
      return db.transaction(() => {
        const session = db.query('SELECT cwd, source FROM sessions WHERE id=?').get(sessionId) as {cwd: string | null; source: string} | null;
        if (!session?.cwd || !['local', 'cli', 'desktop'].includes(session.source) || realpathSync(session.cwd) !== cwd) return null;
        return read(db);
      })();
    } finally { db.close(); }
  } catch { return null; }
}

const MAX_ROW_BYTES = MAX_TURN_BYTES;

function exactTurn(db: Database, sessionId: string, first: string, last: string): HermesTurn | null {
  if (!UID.test(first) || !UID.test(last) || first === last) return null;
  // Hermes clones retained messages with the same UID during in-place compaction. The lowest
  // matching IDs preserve their original order. The new summary is not an authored response.
  const boundary = db.query(`
    SELECT MIN(CASE WHEN message_uid=?1 THEN id END) AS first,
           MIN(CASE WHEN message_uid=?2 THEN id END) AS last
    FROM messages WHERE session_id=?3 AND message_uid IN (?1,?2) AND _compressed_summary=0
  `).get(first, last, sessionId) as {first: number | null; last: number | null};
  if (!boundary.first || !boundary.last || boundary.last <= boundary.first) return null;
  const rows = db.query(`
    SELECT id,role,timestamp,finish_reason,message_uid,
           length(CAST(content AS BLOB)) AS bytes,
           CASE WHEN length(CAST(content AS BLOB))<=?1 THEN content END AS content
    FROM messages WHERE session_id=?2 AND id BETWEEN ?3 AND ?4 AND _compressed_summary=0
    ORDER BY id LIMIT ?5
  `).all(MAX_ROW_BYTES, sessionId, boundary.first, boundary.last, MAX_TURN_ROWS + 1) as HermesRow[];
  const head = rows[0], tail = rows.at(-1);
  if (!head || !tail || rows.length > MAX_TURN_ROWS || head.message_uid !== first || head.role !== 'user' ||
      tail.message_uid !== last || tail.role !== 'assistant' || tail.finish_reason !== 'stop' ||
      typeof head.content !== 'string' || !head.content.trim() || typeof tail.content !== 'string' || !tail.content.trim()) return null;
  const completedAt = Math.floor(tail.timestamp * 1000);
  if (!saveInteger(completedAt) || rows.some(row => row.timestamp > tail.timestamp || row.timestamp < head.timestamp || !Number.isFinite(row.timestamp))) return null;

  const messages: {role: 'user' | 'assistant'; content: string[]}[] = [];
  const omitted: Record<string, number> = {};
  let textBytes = 0;
  for (const row of rows) {
    if (row.role === 'tool') {
      omitted['hermes.tool'] = (omitted['hermes.tool'] ?? 0) + 1;
      continue;
    }
    if ((row.role !== 'assistant' && row !== head) || (row !== tail && row.finish_reason === 'stop')) return null;
    if (row.content === null && row.bytes === null && row.role === 'assistant') {
      omitted['hermes.assistant-tool-use'] = (omitted['hermes.assistant-tool-use'] ?? 0) + 1;
      continue;
    }
    if (typeof row.content !== 'string' || row.bytes === null || row.bytes > MAX_ROW_BYTES) return null;
    textBytes += row.bytes;
    if (textBytes > MAX_TURN_BYTES) return null;
    messages.push({role: row.role === 'user' ? 'user' : 'assistant', content: [row.content]});
  }
  const bytes = Buffer.from(JSON.stringify({messages, omitted}));
  if (bytes.length > MAX_TURN_BYTES) { bytes.fill(0); return null; }
  return {first, last, completedAt, bytes};
}

/** Only a recent native final response can establish new coverage. Process shutdown, a
 * tool call, a failed response and a copied compression summary are not final responses. */
export function observeHermesTurn(path: string, cwd: string, sessionId: string, now: number, maxAge=MAX_HOOK_AGE_MS): HermesTurn | null {
  return openHermes(path, cwd, sessionId, db => {
    const last = db.query(`
      SELECT id,role,timestamp,finish_reason,message_uid,_compressed_summary
      FROM messages WHERE session_id=? AND active=1 AND compacted=0 ORDER BY id DESC LIMIT 1
    `).get(sessionId) as (HermesRow & {_compressed_summary: number}) | null;
    if (!last || last.role !== 'assistant' || last.finish_reason !== 'stop' || last._compressed_summary !== 0 || !last.message_uid) return null;
    const age = now - Math.floor(last.timestamp * 1000);
    if (age < 0 || age > maxAge) return null;
    const first = db.query(`
      SELECT message_uid FROM messages
      WHERE session_id=? AND active=1 AND compacted=0 AND role='user' AND id < ?
      ORDER BY id DESC LIMIT 1
    `).get(sessionId, last.id) as {message_uid: string | null} | null;
    return first?.message_uid ? exactTurn(db, sessionId, first.message_uid, last.message_uid) : null;
  });
}

export function readHermesTurn(path: string, cwd: string, sessionId: string, first: string, last: string): HermesTurn | null {
  return openHermes(path, cwd, sessionId, db => exactTurn(db, sessionId, first, last));
}

/** Match the last live turn to the committed memory input before any terminal write.
 * A summary must replace the original active rows in the same SQLite session. */
export function hermesCompactionEvidence(path:string,cwd:string,sessionId:string,
  source:{first:string;last:string;completedAt:number;digest:string},now:()=>number) {
  let initial:ReturnType<typeof lstatSync>;
  try{initial=lstatSync(path);}catch{return null;}
  const sameDatabase=()=>{
    try{
      const stat=lstatSync(path);
      return stat.isFile()&&stat.nlink===1&&stat.dev===initial.dev&&stat.ino===initial.ino;
    }catch{return false;}
  };
  const readWatermark=()=>openHermes(path,cwd,sessionId,db=>
    (db.query('SELECT MAX(id) AS id FROM messages WHERE session_id=?').get(sessionId) as {id:number|null}).id);
  const watermark=readWatermark();
  if(watermark===null||!saveInteger(watermark))return null;
  const stillCurrent=()=>{
    if(!sameDatabase()||readWatermark()!==watermark)return false;
    const latest=observeHermesTurn(path,cwd,sessionId,now(),5*60_000);
    if(!latest)return false;
    try{return latest.first===source.first&&latest.last===source.last&&latest.completedAt===source.completedAt
      &&createHash('sha256').update(latest.bytes).digest('hex')===source.digest;}
    finally{latest.bytes.fill(0);}
  };
  if(!stillCurrent())return null;
  const preparedAt=now();
  return {stillCurrent,readResult:(sentAt:number)=>{
    const observedAt=now();
    if(!sameDatabase()||sentAt<preparedAt||sentAt>observedAt||observedAt-sentAt>5*60_000)return null;
    return openHermes(path,cwd,sessionId,db=>{
      const summary=db.query(`SELECT id FROM messages WHERE session_id=? AND id>?
        AND active=1 AND _compressed_summary=1 AND length(content)>0 ORDER BY id DESC LIMIT 1`)
        .get(sessionId,watermark);
      // The original can be retained with the same UID. Prove the previous active
      // generation was replaced by inspecting the row as of the pre-send watermark.
      const original=db.query(`SELECT active FROM messages WHERE session_id=? AND id<=?
        AND message_uid=? AND _compressed_summary=0 ORDER BY id DESC LIMIT 1`)
        .get(sessionId,watermark,source.last) as {active:number}|null;
      // Hermes inherits a folded message's timestamp for the summary. The new
      // row ID proves the write; report when the host observed it.
      return original?.active===0&&summary
        ?{at:new Date(observedAt).toISOString(),trigger:'manual' as const,preTokens:null,postTokens:null}:null;
    });
  }};
}
