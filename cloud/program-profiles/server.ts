import {Database} from 'bun:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {PROFILE_INVITE_MS, PROFILE_LIMIT, PROFILE_REQUEST_BYTES, PROGRAM_PROFILE_SYNC_PATH, ProfileFault, profileEnvelope,
  profileId, profileRecord, profileRevision, profileSecret, type ProfileRole} from '../../src/programProfileProtocol';
import {createProfileSecret} from '../../src/programProfileCrypto';

type Member = {device: string; login: string; role: ProfileRole};
type Row = {revision: number; envelope: string};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const denied = () => new ProfileFault(403, 'DENIED', '이 기기에 프로그램 프로필 접근 권한이 없습니다.');
const conflict = () => new ProfileFault(409, 'CONFLICT', '다른 기기가 프로필을 바꿨습니다. 최신 설정을 확인하세요.');

export function createProgramProfileSyncHandler(db: Database, allowedLogins: ReadonlySet<string>, now = Date.now) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, envelope TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members(profile_id TEXT NOT NULL REFERENCES profiles(id), device TEXT NOT NULL,
      login TEXT NOT NULL, role TEXT NOT NULL, capability TEXT NOT NULL UNIQUE, PRIMARY KEY(profile_id,device));
    CREATE TABLE IF NOT EXISTS invites(token TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id),
      login TEXT NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL);
  `);
  const get = db.query<Row, [string]>('SELECT revision,envelope FROM profiles WHERE id=?');
  const member = db.query<Member, [string, string, string, string]>('SELECT device,login,role FROM members WHERE profile_id=? AND device=? AND login=? AND capability=?');
  const members = db.query<{device: string; role: ProfileRole}, [string]>('SELECT device,role FROM members WHERE profile_id=? ORDER BY role,device');
  const insertMember = db.query('INSERT INTO members VALUES(?,?,?,?,?)');
  const invite = db.query<{role: ProfileRole}, [string, string, string, number]>('SELECT role FROM invites WHERE token=? AND profile_id=? AND login=? AND expires>?');
  const removeExpired = db.query('DELETE FROM invites WHERE expires<=?');
  const snapshot = (id: string) => {
    const row = get.get(id);
    if (!row) throw denied();
    return {id, envelope: profileEnvelope(JSON.parse(row.envelope))};
  };
  const apply = db.transaction((input: unknown, login: string, credential: string) => {
    const body = profileRecord(input, ['operation', 'id', 'device', 'expectedRevision', 'envelope', 'invitation', 'role', 'revokeDevice']);
    const id = body.operation === 'create' && body.id === undefined ? randomUUID() : profileId(body.id);
    const device = profileId(body.device);
    const tokenHash = digest(profileSecret(credential));
    const currentMember = member.get(id, device, login, tokenHash);
    if (body.operation === 'create') {
      const envelope = profileEnvelope(body.envelope);
      if (envelope.revision !== 1 || body.id !== id) throw conflict();
      if (currentMember?.role === 'owner') return {...snapshot(id), role: 'owner'};
      const owned = db.query<{count: number}, [string]>(`SELECT count(*) AS count FROM members WHERE login=? AND role='owner'`).get(login);
      if ((owned?.count ?? 0) >= PROFILE_LIMIT) throw new ProfileFault(409, 'LIMIT', '프로필 개수 한도에 도달했습니다.');
      if (get.get(id)) throw conflict();
      db.query('INSERT INTO profiles VALUES(?,?,?)').run(id, 1, JSON.stringify(envelope));
      insertMember.run(id, device, login, 'owner', tokenHash);
      return {...snapshot(id), role: 'owner'};
    }
    if (body.operation === 'join' || body.operation === 'preview-join') {
      if (currentMember) return {...snapshot(id), role: currentMember.role};
      const invitation = digest(profileSecret(body.invitation));
      const grant = invite.get(invitation, id, login, now());
      if (!grant || members.all(id).length >= PROFILE_LIMIT) throw denied();
      if (db.query('SELECT 1 FROM members WHERE profile_id=? AND device=?').get(id, device)) throw conflict();
      if(body.operation==='preview-join')return {...snapshot(id),role:grant.role};
      insertMember.run(id, device, login, grant.role, tokenHash);
      db.query('DELETE FROM invites WHERE token=?').run(invitation);
      return {...snapshot(id), role: grant.role};
    }
    if (!currentMember) throw denied();
    if (body.operation === 'read') return {...snapshot(id), role: currentMember.role};
    if (body.operation === 'write') {
      if (currentMember.role === 'reader') throw denied();
      const expected = profileRevision(body.expectedRevision);
      const upload = profileEnvelope(body.envelope);
      if (upload.revision !== expected + 1) throw conflict();
      const changes = db.query('UPDATE profiles SET revision=?,envelope=? WHERE id=? AND revision=?')
        .run(upload.revision, JSON.stringify(upload), id, expected).changes;
      if (changes !== 1) throw conflict();
      return {...snapshot(id), role: currentMember.role};
    }
    if (currentMember.role !== 'owner') throw denied();
    if (body.operation === 'invite') {
      if (body.role !== 'reader' && body.role !== 'editor') throw denied();
      removeExpired.run(now());
      const active = db.query<{count: number}, [string]>('SELECT count(*) AS count FROM invites WHERE profile_id=?').get(id);
      if ((active?.count ?? 0) >= PROFILE_LIMIT) throw new ProfileFault(409, 'LIMIT', '사용할 수 있는 초대 개수 한도에 도달했습니다.');
      const token = createProfileSecret();
      const expiresAt = now() + PROFILE_INVITE_MS;
      db.query('INSERT INTO invites VALUES(?,?,?,?,?)').run(digest(token), id, login, body.role, expiresAt);
      return {invitation: token, expiresAt};
    }
    if (body.operation === 'members') return {members: members.all(id)};
    if (body.operation === 'revoke') {
      const target = profileId(body.revokeDevice);
      if (target === device) throw denied();
      db.query(`DELETE FROM members WHERE profile_id=? AND device=? AND role<>'owner'`).run(id, target);
      db.query('DELETE FROM invites WHERE profile_id=?').run(id);
      return {members: members.all(id)};
    }
    throw new ProfileFault(400, 'INVALID', '프로필 동기화 동작을 확인하세요.');
  });

  const json = (body: unknown, status = 200) => Response.json(body, {status, headers: {'Cache-Control': 'no-store'}});
  return async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname !== PROGRAM_PROFILE_SYNC_PATH || url.search || request.method !== 'POST') return json({code: 'NOT_FOUND'}, 404);
    try {
      // Tailscale Serve strips client-supplied identity headers. This backend is bound to loopback.
      const login = request.headers.get('tailscale-user-login')?.trim().toLowerCase() ?? '';
      if (!allowedLogins.has(login) || request.headers.has('origin')) throw denied();
      const authorization = request.headers.get('authorization') ?? '';
      if (!authorization.startsWith('Bearer ')) throw denied();
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new ProfileFault(400, 'INVALID', 'JSON 요청이 필요합니다.');
      const text = await request.text();
      if (Buffer.byteLength(text) > PROFILE_REQUEST_BYTES) throw new ProfileFault(413, 'SIZE', '프로필 요청이 너무 큽니다.');
      let body: unknown;
      try { body = JSON.parse(text); } catch { throw new ProfileFault(400, 'INVALID', '프로필 요청을 읽지 못했습니다.'); }
      return json(apply.immediate(body, login, authorization.slice(7)));
    } catch (error) {
      if (error instanceof ProfileFault) return json({code: error.code, error: error.message}, error.status);
      return json({code: 'UNAVAILABLE', error: '프로필 서버에서 요청을 처리하지 못했습니다.'}, 500);
    }
  };
}

if (import.meta.main) {
  const logins = new Set((process.env.AGENTSTOZ_PROFILE_TAILSCALE_LOGINS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean));
  const location = process.env.AGENTSTOZ_PROFILE_DATABASE;
  const port = Number(process.env.AGENTSTOZ_PROFILE_PORT ?? 4318);
  if (!location || !logins.size || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('프로필 DB 경로, Tailscale 로그인 허용 목록, 포트를 설정하세요.');
  }
  process.umask(0o077);
  const db = new Database(location, {strict: true});
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2500');
  Bun.serve({hostname: '127.0.0.1', port, maxRequestBodySize: PROFILE_REQUEST_BYTES, fetch: createProgramProfileSyncHandler(db, logins)});
  console.log(`프로그램 프로필 서버가 127.0.0.1:${port}에서 준비됐습니다.`);
}
