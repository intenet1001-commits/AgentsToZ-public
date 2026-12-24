import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { macosAppInstallHelperEnv } from '../src/macosAppInstallEnv';

const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const rustSource = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');

describe('macOS app installation safety', () => {
  test('stages and verifies the new bundle before preserving the old app as a backup', () => {
    expect(apiSource).toContain("'/usr/bin/ditto', sourcePath, stagedPath");
    expect(apiSource).toContain("'/usr/bin/codesign', '--verify', '--deep', '--strict', stagedPath");
    expect(apiSource).toContain('/bin/mv "$destination_path" "$backup_path"');
    expect(apiSource).toContain('/bin/mv "$staged_path" "$destination_path"');
    expect(apiSource).toContain('Rollback complete.');
    expect(apiSource).not.toContain('cmd: ["rm", "-rf", destPath]');
  });

  test('the relaunched app gets a Dock-like environment, not the sidecar capability tokens or an agent session', async () => {
    // `open -n` hands the helper's environment to the new GUI; 3호 measured 26 PORTMGR_* names there (2026-11-06).
    const source = {
      HOME: '/Users/someone', USER: 'someone', LOGNAME: 'someone', TMPDIR: '/var/folders/x/T/', LANG: 'ko_KR.UTF-8',
      PATH: '/opt/agent/shims:/usr/bin', PORTMGR_REMOTE_CONTROL_CAPABILITY: 'secret', PORTMGR_BUNDLED_SIDECAR: '1',
      PORTMGR_COMPUTER_USE_FD: '51', CLAUDECODE: '1', CODEX_HOME: '/Users/someone/.orca/codex', ORCA_TERMINAL: 'x',
    };
    const env = macosAppInstallHelperEnv(source);
    expect(env).toEqual({
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/Users/someone', USER: 'someone', LOGNAME: 'someone',
      TMPDIR: '/var/folders/x/T/', LANG: 'ko_KR.UTF-8',
    });
    expect(macosAppInstallHelperEnv({})).toEqual({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' });
    // Bun replaces the child environment with `env`; a merge would put the tokens back.
    const child = Bun.spawn({ cmd: ['/usr/bin/env'], env, stdout: 'pipe' });
    const printed = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(printed).not.toContain('PORTMGR_');
    expect(printed).not.toContain('CLAUDECODE');
    expect(printed).not.toContain('CODEX_HOME');
    expect(printed).toContain('HOME=/Users/someone');
    expect(apiSource).toContain('env: macosAppInstallHelperEnv(process.env),');
  });

  test('uses one detached sidecar installer instead of an obsolete in-process Rust copy', () => {
    expect(appSource).toContain("const baseUrl = isTauri() ? 'http://localhost:3001' : ''");
    expect(appSource).toContain('`${baseUrl}/api/install-app`');
    expect(apiSource).toContain('detached: true');
    expect(apiSource).toContain('AGENTSTOZ_APP_EXECUTABLE_SUFFIX');
    expect(rustSource).not.toContain('install_app_to_applications');
    expect(rustSource).not.toContain('CS_Manager.app');
  });
});
