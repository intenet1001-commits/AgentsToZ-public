/**
 * The Mac's LAN identity key on disk (src/remoteControlLanHostIdentity.ts).
 *
 * Phones pin the public half when they pair, so the questions here are the ones that decide whether a paired phone
 * still recognises its Mac tomorrow: is it the same key after a restart, is it private, and what happens when the
 * file cannot be used. Every directory is a temp directory; nothing here touches the app's real data.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REMOTE_CONTROL_LAN_IDENTITY_FILENAME,
  RemoteControlLanIdentityUnavailableError,
  createRemoteControlLanEphemeralKey,
  loadOrCreateRemoteControlLanHostIdentity,
  remoteControlLanIdentityPath,
} from '../src/remoteControlLanHostIdentity';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function appData(): string {
  const directory = mkdtempSync(join(tmpdir(), 'agentstoz-lan-identity-'));
  directories.push(directory);
  return directory;
}
const hex = (bytes: Uint8Array | null) => bytes ? Buffer.from(bytes).toString('hex') : null;

describe('the LAN identity key', () => {
  test('is made once, kept private, and is the same key after a restart', () => {
    const directory = appData();
    const replaced: string[] = [];
    const first = loadOrCreateRemoteControlLanHostIdentity(directory, reason => replaced.push(reason));
    const path = remoteControlLanIdentityPath(directory);
    expect(path).toBe(join(directory, REMOTE_CONTROL_LAN_IDENTITY_FILENAME));
    expect(first.publicKey.byteLength).toBe(32);
    expect(first.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    // A first start is not a replacement.
    expect(replaced).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual(['createdAt', 'privateKey', 'publicKey', 'schemaVersion']);
    expect(stored.schemaVersion).toBe(1);
    expect(Buffer.from(String(stored.publicKey), 'base64url').toString('hex')).toBe(hex(first.publicKey)!);

    const second = loadOrCreateRemoteControlLanHostIdentity(directory, reason => replaced.push(reason));
    expect(hex(second.publicKey)).toBe(hex(first.publicKey));
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(replaced).toEqual([]);
    // The same private half, not merely the same public bytes: both agree with a peer on one secret.
    const peer = createRemoteControlLanEphemeralKey();
    expect(hex(second.agree(peer.publicKey))).toBe(hex(first.agree(peer.publicKey)));
    expect(hex(first.agree(peer.publicKey))).toBe(hex(peer.agree(first.publicKey)));
    // Nothing else was left in the directory (the atomic writer's temporary file is gone).
    expect(existsSync(path)).toBe(true);
  });

  test('two Macs do not share a key', () => {
    const one = loadOrCreateRemoteControlLanHostIdentity(appData());
    const other = loadOrCreateRemoteControlLanHostIdentity(appData());
    expect(hex(one.publicKey)).not.toBe(hex(other.publicKey));
  });

  test('a file that was read and is not an identity is replaced, kept aside, and the caller is told', () => {
    const cases: [string, (path: string, directory: string) => void][] = [
      ['not JSON', path => writeFileSync(path, 'not json', { mode: 0o600 })],
      ['empty', path => writeFileSync(path, '', { mode: 0o600 })],
      ['another schema', path => writeFileSync(path, JSON.stringify({ schemaVersion: 2, privateKey: 'A'.repeat(43), publicKey: 'A'.repeat(43) }), { mode: 0o600 })],
      ['a key of the wrong length', path => writeFileSync(path, JSON.stringify({ schemaVersion: 1, privateKey: 'A'.repeat(42), publicKey: 'A'.repeat(43) }), { mode: 0o600 })],
      ['a public half that is not this private half', (path, directory) => {
        loadOrCreateRemoteControlLanHostIdentity(directory);
        const stored = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        const foreign = createRemoteControlLanEphemeralKey();
        writeFileSync(path, JSON.stringify({ ...stored, publicKey: Buffer.from(foreign.publicKey).toString('base64url') }), { mode: 0o600 });
      }],
    ];
    for (const [name, arrange] of cases) {
      const directory = appData();
      const path = remoteControlLanIdentityPath(directory);
      arrange(path, directory);
      const before = readFileSync(path, 'utf8');
      const replaced: { reason: string; keptAs: string }[] = [];
      const identity = loadOrCreateRemoteControlLanHostIdentity(directory, (reason, keptAs) => replaced.push({ reason, keptAs }));
      expect({ name, replaced: replaced.map(entry => entry.reason) }).toEqual({ name, replaced: ['invalid'] });
      // Not overwritten: what was there is beside the new file, byte for byte, under a name that says what it is.
      expect(replaced[0]!.keptAs).toMatch(/^remote-control-lan-identity\.json\.replaced-\d{17}-\d+$/);
      expect({ name, kept: readFileSync(join(directory, replaced[0]!.keptAs), 'utf8') }).toEqual({ name, kept: before });
      expect(readdirSync(directory).sort()).toEqual([REMOTE_CONTROL_LAN_IDENTITY_FILENAME, replaced[0]!.keptAs].sort());
      // What is there now is a usable private file holding the key that was returned, and it stays.
      if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
      const again = loadOrCreateRemoteControlLanHostIdentity(directory, (reason, keptAs) => replaced.push({ reason, keptAs }));
      expect({ name, key: hex(again.publicKey) }).toEqual({ name, key: hex(identity.publicKey) });
      expect(replaced).toHaveLength(1);
    }
  });

  // A new key orphans every phone that pinned the old one, for good. So a file that is there and could not be read is
  // never taken for a first start: nothing is written, the caller keeps LAN remote off, and the key is still the Mac's
  // when the read works again.
  test('a file that is there but cannot be read is never replaced, and the same key is back afterwards', () => {
    if (process.platform === 'win32') return;
    const root = typeof process.getuid === 'function' && process.getuid() === 0;
    const cases: [string, RegExp, (path: string) => () => void][] = [
      ['readable by others', /^permissions$/, path => { chmodSync(path, 0o644); return () => chmodSync(path, 0o600); }],
      ['a second hard link', /^shared-link$/, path => { linkSync(path, `${path}.other`); return () => rmSync(`${path}.other`); }],
      ...(root ? [] : [['no permission to read', /^EACCES$/, (path: string) => { chmodSync(path, 0o000); return () => chmodSync(path, 0o600); }] as [string, RegExp, (path: string) => () => void]]),
    ];
    for (const [name, reason, breakIt] of cases) {
      const directory = appData();
      const path = remoteControlLanIdentityPath(directory);
      const original = loadOrCreateRemoteControlLanHostIdentity(directory);
      const mend = breakIt(path);
      const listing = readdirSync(directory).sort();
      const replaced: string[] = [];
      let thrown: unknown = null;
      try { loadOrCreateRemoteControlLanHostIdentity(directory, reason => replaced.push(reason)); } catch (error) { thrown = error; }
      expect({ name, refused: thrown instanceof RemoteControlLanIdentityUnavailableError }).toEqual({ name, refused: true });
      expect((thrown as RemoteControlLanIdentityUnavailableError).reason).toMatch(reason);
      // Nothing written, nothing moved, nobody told a replacement happened.
      expect({ name, listing: readdirSync(directory).sort() }).toEqual({ name, listing });
      expect(replaced).toEqual([]);
      mend();
      const back = loadOrCreateRemoteControlLanHostIdentity(directory, reason => replaced.push(reason));
      expect({ name, key: hex(back.publicKey) }).toEqual({ name, key: hex(original.publicKey) });
      expect(replaced).toEqual([]);
    }
  });

  test('something at the path that is not a file is left alone: a link, a link to nothing, a directory', () => {
    if (process.platform === 'win32') return;
    const elsewhere = appData();
    const target = join(elsewhere, 'bystander.json');
    writeFileSync(target, 'bystander', { mode: 0o600 });
    const cases: [string, (path: string) => void][] = [
      ['a link to another file', path => symlinkSync(target, path)],
      ['a link to another identity', path => { loadOrCreateRemoteControlLanHostIdentity(elsewhere); symlinkSync(remoteControlLanIdentityPath(elsewhere), path); }],
      ['a link to nothing', path => symlinkSync(join(elsewhere, 'missing.json'), path)],
      ['a directory', path => mkdirSync(path)],
    ];
    for (const [name, arrange] of cases) {
      const directory = appData();
      const path = remoteControlLanIdentityPath(directory);
      arrange(path);
      const before = lstatSync(path);
      let thrown: unknown = null;
      try { loadOrCreateRemoteControlLanHostIdentity(directory); } catch (error) { thrown = error; }
      expect({ name, refused: thrown instanceof RemoteControlLanIdentityUnavailableError }).toEqual({ name, refused: true });
      const after = lstatSync(path);
      expect({ name, link: after.isSymbolicLink(), directory: after.isDirectory(), inode: after.ino })
        .toEqual({ name, link: before.isSymbolicLink(), directory: before.isDirectory(), inode: before.ino });
      expect(readdirSync(directory)).toEqual([REMOTE_CONTROL_LAN_IDENTITY_FILENAME]);
      // Not written through either.
      expect(readFileSync(target, 'utf8')).toBe('bystander');
      expect(existsSync(join(elsewhere, 'missing.json'))).toBe(false);
    }
  });

  test('an identity another process made between the look and the write is the one used, and is not overwritten', () => {
    const directory = appData();
    let theirs: ReturnType<typeof loadOrCreateRemoteControlLanHostIdentity> | null = null;
    const mine = loadOrCreateRemoteControlLanHostIdentity(directory, undefined, {
      beforeCreate: () => { theirs = loadOrCreateRemoteControlLanHostIdentity(directory); },
    });
    expect(hex(mine.publicKey)).toBe(hex(theirs!.publicKey));
    expect(hex(loadOrCreateRemoteControlLanHostIdentity(directory).publicKey)).toBe(hex(mine.publicKey));
    expect(readdirSync(directory)).toEqual([REMOTE_CONTROL_LAN_IDENTITY_FILENAME]);

    // And when what appeared cannot be used, it is still not this call's to replace.
    const other = appData();
    const path = remoteControlLanIdentityPath(other);
    let thrown: unknown = null;
    try {
      loadOrCreateRemoteControlLanHostIdentity(other, undefined, { beforeCreate: () => writeFileSync(path, 'half written', { mode: 0o600 }) });
    } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(RemoteControlLanIdentityUnavailableError);
    expect((thrown as RemoteControlLanIdentityUnavailableError).reason).toBe('appeared-unusable');
    expect(readFileSync(path, 'utf8')).toBe('half written');
  });

  test('a missing directory is a first start; the error names no key', () => {
    const directory = join(appData(), 'not', 'yet');
    const identity = loadOrCreateRemoteControlLanHostIdentity(directory);
    expect(hex(loadOrCreateRemoteControlLanHostIdentity(directory).publicKey)).toBe(hex(identity.publicKey));
    const refusal = new RemoteControlLanIdentityUnavailableError('EIO');
    expect(refusal.message).toBe('REMOTE_CONTROL_LAN_IDENTITY_UNAVAILABLE');
    expect(JSON.stringify({ ...refusal, message: refusal.message })).not.toContain(Buffer.from(identity.publicKey).toString('base64url'));
  });
});
