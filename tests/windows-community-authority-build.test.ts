import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertCommunityAuthorityInputs, windowsCargoEnv } from '../build-sidecar';

const PIN = Buffer.alloc(32, 9).toString('base64');
const CONFIG = '{"origin":"https://community.example","key":"k"}';

function binaryWith(...strings: string[]): Uint8Array {
  return new Uint8Array(Buffer.concat([Buffer.from('MZ\0\0'), ...strings.map(s => Buffer.from(`\0${s}\0`))]));
}

describe('Windows community authority build', () => {
  test('a value build-win.ts sets after Bun started reaches the cargo child', () => {
    const name = 'AGENTSTOZ_TEST_LIVE_CHILD_ENV';
    process.env[name] = 'set-after-start';
    try {
      const child = Bun.spawnSync([process.execPath, '-e', `process.stdout.write(process.env.${name} ?? "")`],
        { env: windowsCargoEnv(), stdout: 'pipe' });
      expect(child.stdout.toString()).toBe('set-after-start');
      const explicit = { ...process.env, [name]: 'explicit' };
      expect(windowsCargoEnv(explicit)).toBe(explicit);
    } finally {
      delete process.env[name];
    }
  });

  test('a compiled-in input that was set but is missing from the binary stops the build, naming only the variable', () => {
    const env = { AGENTSTOZ_WINDOWS_AUTHORITY_INSTALLER_PIN: PIN, AGENTSTOZ_COMMUNITY_CONFIG: CONFIG };
    expect(() => assertCommunityAuthorityInputs(binaryWith(PIN, CONFIG), env)).not.toThrow();
    expect(() => assertCommunityAuthorityInputs(binaryWith('nothing'), {})).not.toThrow();

    let pinMissing = '';
    try { assertCommunityAuthorityInputs(binaryWith(CONFIG), env); } catch (error) { pinMissing = String(error); }
    expect(pinMissing).toContain('AGENTSTOZ_WINDOWS_AUTHORITY_INSTALLER_PIN');
    expect(pinMissing).not.toContain(PIN);

    let configMissing = '';
    try { assertCommunityAuthorityInputs(binaryWith(PIN), env); } catch (error) { configMissing = String(error); }
    expect(configMissing).toContain('AGENTSTOZ_COMMUNITY_CONFIG');
    expect(configMissing).not.toContain(CONFIG);
  });

  test('both cargo calls use the live environment and the binary is checked before it is staged', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'build-sidecar.ts'), 'utf8');
    const start = source.indexOf('function buildWindowsCommunityAuthority(');
    const body = source.slice(start, source.indexOf('\n}\n', start));
    expect(start).toBeGreaterThan(0);
    expect(body).toContain('const childEnv = windowsCargoEnv(env);');
    expect(body.match(/env: childEnv/g)?.length).toBe(2);
    expect(body).not.toMatch(/[{,]\s*env\s*[,}]/);
    const check = body.indexOf('assertCommunityAuthorityInputs(readFileSync(bin), childEnv);');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(body.indexOf('cpSync(bin, staged)'));
  });
});
