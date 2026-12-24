import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RECEIVE_NOT_READY, deviceHealthSnapshot } from '../src/deviceHealth';
import {
  NOT_READY_EXIT, NOT_READY_REASONS, controlPendingWarning, installRemoteMac, maskAddresses, parseInstallArgs, readinessFrom,
  remoteInstallScript, remoteReadinessScript, remoteSessionProbeScript, validSshHost, type RemoteInstallDeps,
} from '../scripts/install-remote-mac';

function stub(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

function plist(entries: Record<string, string>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(entries).map(([key, value]) => `<key>${key}</key><string>${value}</string>`).join('\n')}
</dict></plist>`;
}

// 3호 used to rebuild the same commit itself (~10 min, node missing over SSH, its own version number).
describe('installing this Mac’s build on another Mac', () => {
  test('only a plain ssh host name reaches the command line', () => {
    expect(validSshHost('jumpremote')).toBe('jumpremote');
    expect(validSshHost('cs-work@10.0.0.5')).toBe('cs-work@10.0.0.5');
    for (const bad of [undefined, '', '-oProxyCommand=x', 'host;rm -rf /', 'a b']) expect(() => validSshHost(bad)).toThrow();
  });

  test('the other Mac is named by an operator label, 「대상」 by default', () => {
    expect(parseInstallArgs(['jumpremote'])).toEqual({ host: 'jumpremote', label: '대상', force: false, restartIfNotReady: false });
    expect(parseInstallArgs(['--label', '3호', 'cs-work@10.0.0.5', '--force', '--restart-if-not-ready']))
      .toEqual({ host: 'cs-work@10.0.0.5', label: '3호', force: true, restartIfNotReady: true });
    expect(parseInstallArgs(['jumpremote', '--label=2호']).label).toBe('2호');
    for (const bad of [[], ['--label', '3호'], ['a', 'b'], ['a', '--label'], ['a', '--label', 'jumpremote'], ['a', '--label=3호; rm'], ['a', '--rollback']]) {
      expect(() => parseInstallArgs(bad)).toThrow();
    }
  });

  test('the installed app is moved aside only after the new bundle unpacked and verified', () => {
    const script = remoteInstallScript('/tmp/agentstoz-install-627.0.0.zip');
    const verify = script.indexOf('codesign --verify');
    const bundleCheck = script.indexOf("grep -qx 'com.intenet.agentstozbycs'");
    const backup = script.indexOf('mv "$dest" "$backup"');
    expect(script.startsWith('set -eu')).toBe(true);
    expect(verify).toBeGreaterThan(-1);
    expect(bundleCheck).toBeGreaterThan(verify);
    expect(backup).toBeGreaterThan(bundleCheck);
    expect(script).not.toContain('rm -rf "$dest"');
    expect(script).toContain('kill -TERM');
    expect(() => remoteInstallScript('/tmp/x.zip; rm -rf ~')).toThrow();
    expect(() => remoteInstallScript('/tmp/agentstoz-install-1.zip', { applications: "/Applications'; rm -rf ~; '" })).toThrow();
    expect(() => remoteInstallScript('/tmp/agentstoz-install-1.zip', { healthUrl: 'http://evil.example/api/health' })).toThrow();
  });

  test('the relaunched app does not inherit this SSH session (Workroom agy lost its keychain login)', () => {
    for (const script of [remoteInstallScript('/tmp/agentstoz-install-627.0.0.zip'), remoteReadinessScript({}, { restartIfNotReady: true })]) {
      const launch = script.split('\n').find(line => line.includes('open -b'));
      expect(launch).toContain('env -u SSH_CLIENT -u SSH_CONNECTION -u SSH_TTY open -b');
    }
  });

  test('a Control older than the one the new app carries is called out by label, never by host', () => {
    const warning = controlPendingWarning('3호');
    expect(warning).toContain('3호의 AgentsToZ Control');
    expect(warning).toContain('「도우미 열기」');
  });

  test('every remote script is valid shell', () => {
    for (const script of [remoteSessionProbeScript(), remoteInstallScript('/tmp/agentstoz-install-627.0.0.zip'), remoteReadinessScript(),
      remoteReadinessScript({}, { restartIfNotReady: true })]) {
      expect(spawnSync('bash', ['-n'], { input: script }).status).toBe(0);
    }
  });

  test('the session probe counts Workroom processes under the sidecar so a live session is not killed', () => {
    const probe = remoteSessionProbeScript();
    expect(probe).toContain('pgrep -P "$sidecar"');
    expect(probe).toContain('"??") continue');
    expect(probe).toContain('echo "sessions=$n"');
  });

  test('ssh and scp errors are shown with the host and every address masked', () => {
    const host = 'cs-work@100.101.102.103';
    expect(maskAddresses('ssh: connect to host 100.101.102.103 port 22: Operation timed out', host))
      .toBe('ssh: connect to host «주소» port «번호»: Operation timed out');
    expect(maskAddresses('ssh: Could not resolve hostname jumpremote: nodename nor servname provided', 'jumpremote'))
      .toBe('ssh: Could not resolve hostname «주소»: nodename nor servname provided');
    const other = maskAddresses('via mac-mini.tail1234.ts.net [fd7a:115c:a1e0::1234]:22, ::1, admin@10.1.2.3, host.example.com', 'jumpremote');
    for (const leak of ['ts.net', 'fd7a', '::1', '@', '10.1.2.3', 'example.com']) expect(other).not.toContain(leak);
    // Not addresses: a process's elapsed time, a version, an app name.
    expect(maskAddresses('session: 4321 01:02:03 claude --resume', 'jumpremote')).toBe('session: 4321 01:02:03 claude --resume');
    expect(maskAddresses('installed=1676.0.0 AgentsToZ_byCS.app', 'jumpremote')).toBe('installed=1676.0.0 AgentsToZ_byCS.app');
  });

  // The script used to `rm -rf` the installed app before copying the new one: a failed copy or a new
  // app whose sidecar never answered left the other Mac without a working app and no way back.
  // ditto/plutil and the macOS shell contract are checked on the required Mac
  // CI job. Linux still runs all portable source/shell checks above.
  describe.skipIf(process.platform !== 'darwin')('running the install script against a scratch Applications folder', () => {
    const roots: string[] = [];
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

    function makeApp(parent: string, version: string, sourceStatus?: string) {
      const contents = join(parent, 'AgentsToZ_byCS.app', 'Contents');
      mkdirSync(join(contents, 'MacOS'), { recursive: true });
      writeFileSync(join(contents, 'Info.plist'), plist({
        CFBundleIdentifier: 'com.intenet.agentstozbycs', CFBundleShortVersionString: version,
        ...(sourceStatus === undefined ? {} : { AgentsToZReleaseSourceStatus: sourceStatus }),
      }));
      writeFileSync(join(contents, 'MacOS', 'app'), version);
    }

    /** `healthyVersion` is the installed version whose sidecar answers; any other version stays down. */
    function setup(opts: { oldVersion?: string; healthyVersion: string; signatureOk?: boolean; sourceStatus?: string }) {
      const root = mkdtempSync(join(tmpdir(), 'agentstoz-remote-install-test-'));
      roots.push(root);
      const apps = join(root, 'Applications');
      const bin = join(root, 'bin');
      const source = join(root, 'source');
      mkdirSync(apps); mkdirSync(bin); mkdirSync(source);
      if (opts.oldVersion) makeApp(apps, opts.oldVersion);
      makeApp(source, '2.0.0', opts.sourceStatus);
      const zip = `/tmp/agentstoz-install-test-${randomUUID().slice(0, 8)}.zip`;
      roots.push(zip);
      expect(spawnSync('ditto', ['-c', '-k', '--keepParent', join(source, 'AgentsToZ_byCS.app'), zip]).status).toBe(0);
      const opens = join(root, 'opens.log');
      stub(bin, 'codesign', opts.signatureOk === false ? 'exit 1' : 'exit 0');
      stub(bin, 'pgrep', 'exit 1');
      stub(bin, 'open', `echo "open ssh=\${SSH_CONNECTION:-none} $*" >> '${opens}'`);
      stub(bin, 'curl', `[ "$(cat '${join(apps, 'AgentsToZ_byCS.app', 'Contents', 'MacOS', 'app')}' 2>/dev/null)" = '${opts.healthyVersion}' ]`);
      const run = () => spawnSync('bash', ['-s'], {
        input: remoteInstallScript(zip, { applications: apps, healthWaitSeconds: 1 }),
        encoding: 'utf8',
        env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin`, SSH_CONNECTION: '10.0.0.9 5 10.0.0.1 22', HOME: root },
      });
      const installed = () => readFileSync(join(apps, 'AgentsToZ_byCS.app', 'Contents', 'MacOS', 'app'), 'utf8');
      const leftovers = () => readdirSync(apps).filter(name => name.startsWith('.AgentsToZ_byCS-incoming'));
      const backups = () => existsSync(join(apps, '.AgentsToZ_byCS-backups')) ? readdirSync(join(apps, '.AgentsToZ_byCS-backups')) : [];
      return { run, installed, leftovers, backups, zip, opens: () => existsSync(opens) ? readFileSync(opens, 'utf8') : '' };
    }

    // These exercise real ditto/PlistBuddy/process startup. The one-second simulated health
    // deadline and every rollback assertion stay fixed; OS setup is not a five-second latency benchmark.
    test('a healthy new app replaces the old one, which is kept as a backup', () => {
      const t = setup({ oldVersion: '1.0.0', healthyVersion: '2.0.0', sourceStatus: 'published' });
      const result = t.run();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('installed=2.0.0');
      expect(result.stdout).toContain('sidecar=up');
      expect(result.stdout).toContain('control=none');
      expect(t.installed()).toBe('2.0.0');
      expect(t.backups()).toHaveLength(1);
      expect(t.leftovers()).toEqual([]);
      expect(existsSync(t.zip)).toBe(false);
      expect(t.opens()).toBe('open ssh=none -b com.intenet.agentstozbycs\n');
    }, 20_000);

    test('a new app whose sidecar never answers is rolled back to the old one and relaunched', () => {
      const t = setup({ oldVersion: '1.0.0', healthyVersion: '1.0.0' });
      const result = t.run();
      expect(result.status).toBe(50);
      expect(result.stdout).toContain('sidecar=down');
      expect(result.stdout).toContain('rollback=restored');
      expect(result.stdout).toContain('previous=up');
      expect(result.stdout).not.toContain('installed=');
      expect(t.installed()).toBe('1.0.0');
      expect(t.backups()).toEqual([]);
      expect(t.leftovers()).toEqual([]);
      expect(t.opens().trim().split('\n')).toHaveLength(2);
    }, 20_000);

    test('a bundle that fails its signature check never touches the installed app', () => {
      const t = setup({ oldVersion: '1.0.0', healthyVersion: '2.0.0', signatureOk: false });
      const result = t.run();
      expect(result.status).not.toBe(0);
      expect(t.installed()).toBe('1.0.0');
      expect(t.backups()).toEqual([]);
      expect(t.leftovers()).toEqual([]);
      expect(t.opens()).toBe('');
    }, 20_000);

    test('a signed QA bundle is refused before the destination app is changed', () => {
      const t = setup({ oldVersion: '1.0.0', healthyVersion: '2.0.0', sourceStatus: 'unpublished' });
      const result = t.run();
      expect(result.status).not.toBe(0);
      expect(t.installed()).toBe('1.0.0');
      expect(t.backups()).toEqual([]);
      expect(t.leftovers()).toEqual([]);
      expect(t.opens()).toBe('');
    }, 20_000);

    test('a first install with nothing to roll back to still reports the failed health check', () => {
      const t = setup({ healthyVersion: 'none' });
      const result = t.run();
      expect(result.status).toBe(50);
      expect(result.stdout).toContain('sidecar=down');
      expect(result.stdout).not.toContain('rollback=');
      expect(t.installed()).toBe('2.0.0');
    }, 20_000);
  });
});

// Tailscale design C4 (DESIGN §4.5): health said the sidecar answers; this says whether the Mac takes requests.
describe('after the install: whether the other Mac can take requests', () => {
  type Snapshot = Parameters<typeof deviceHealthSnapshot>[0];
  const HEALTHY: Snapshot = {
    platform: 'darwin', bundled: true, uptimeSeconds: 42, shuttingDown: false, mainLink: { available: true, closeCode: null },
    reserve: 'dormant', inbox: { state: 'inside', via: 'relay', failed: [] }, loopDelay: { p95Ms: 1.2, maxMs: 3.4, windowSeconds: 30 },
  };
  // Exactly what `GET /api/device-health` writes (Response.json is JSON.stringify).
  const answer = (change: Partial<Snapshot> = {}) => JSON.stringify(deviceHealthSnapshot({ ...HEALTHY, ...change }));
  const READY = answer();
  const STARTING = answer({ inbox: { state: 'unknown', via: 'unknown', failed: [] } });
  const SHUTTING_DOWN = answer({ shuttingDown: true });
  const LINK_LOST = answer({ mainLink: { available: false, closeCode: 'transport-lost' } });
  const APP_UPDATED = answer({ mainLink: { available: false, closeCode: 'main-changed' } });
  const DATABASE_ONLY = answer({ inbox: { state: 'inside', via: 'database', failed: [] } });
  const OUTSIDE = answer({ inbox: { state: 'outside', via: 'unknown', failed: [] } });

  // One stub folder for the whole describe: macOS assesses a new executable the first time it runs (about a second each
  // here), so stubs written per test made every check slow. Each check passes its own state in RIG_* variables.
  // Fake pids above any real pid_max (macOS 99998, Linux at most 4194304): a stray kill reaches nothing.
  let shared = '';
  beforeAll(() => {
    shared = mkdtempSync(join(tmpdir(), 'agentstoz-readiness-bin-'));
    const bin = join(shared, 'bin');
    mkdirSync(bin);
    stub(bin, 'curl', [
      'case "$*" in *device-health*) ;; *) [ "${RIG_HEALTH:-1}" = 1 ] && exit 0; exit 7;; esac',
      'n=$(( $(cat "$RIG_STATE/reads" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$RIG_STATE/reads"',
      '[ -f "$RIG_STATE/body-$n" ] || exit 7',
      'cat "$RIG_STATE/body-$n"',
    ].join('\n'));
    stub(bin, 'sleep', 'echo "$1" >> "$RIG_STATE/sleeps"');
    stub(bin, 'pgrep', [
      'case "$*" in',
      '  "-f "*) [ "${RIG_APP_RUNNING:-1}" = 1 ] && echo 4242424 && exit 0; exit 1;;',
      '  "-P 4242424") echo 4242425;;',
      '  "-P 4242425") [ -n "${RIG_TTY:-}" ] && echo 4242426 && exit 0; exit 1;;',
      '  *) exit 1;;',
      'esac',
    ].join('\n'));
    stub(bin, 'ps', 'case "$*" in *tty=*) echo "${RIG_TTY:-??}";; *) echo "4242426 01:02:03 claude";; esac');
    stub(bin, 'open', 'echo "open ssh=${SSH_CONNECTION:-none} $*" >> "$RIG_STATE/opens"');
    stub(bin, 'sw_vers', 'echo "${RIG_MACOS:-15.1}"');
  });
  afterAll(() => { if (shared) rmSync(shared, { recursive: true, force: true }); });
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

  interface Rig {
    /** What each read of /api/device-health answers, in order; null or past the end is a failed request. */
    bodies: (string | null)[];
    restart?: boolean;
    healthAnswers?: boolean;
    appRunning?: boolean;
    /** The terminal of a Workroom CLI under the sidecar, if one runs. */
    workroomTty?: string;
    macos?: string;
    reads?: number;
    control?: { carried?: string; installed?: string };
  }

  function check(rig: Rig) {
    const root = mkdtempSync(join(tmpdir(), 'agentstoz-readiness-test-'));
    roots.push(root);
    const state = join(root, 'state');
    const apps = join(root, 'Applications');
    mkdirSync(state); mkdirSync(apps);
    rig.bodies.forEach((body, index) => { if (body !== null) writeFileSync(join(state, `body-${index + 1}`), body); });
    if (rig.control?.carried) {
      const contents = join(apps, 'AgentsToZ_byCS.app', 'Contents', 'Helpers', 'AgentsToZ Control.app', 'Contents');
      mkdirSync(contents, { recursive: true });
      writeFileSync(join(contents, 'Info.plist'), plist({ CFBundleVersion: rig.control.carried }));
    }
    if (rig.control?.installed) {
      const contents = join(apps, 'AgentsToZ Control.app', 'Contents');
      mkdirSync(contents, { recursive: true });
      writeFileSync(join(contents, 'Info.plist'), plist({ CFBundleVersion: rig.control.installed }));
    }
    const result = spawnSync('bash', ['-s'], {
      input: remoteReadinessScript({ applications: apps, healthWaitSeconds: 1, readinessReads: rig.reads ?? 5 }, { restartIfNotReady: rig.restart }),
      encoding: 'utf8',
      env: {
        PATH: `${join(shared, 'bin')}:/usr/bin:/bin:/usr/sbin`, HOME: root, SSH_CONNECTION: '10.0.0.9 5 10.0.0.1 22',
        RIG_STATE: state, RIG_HEALTH: rig.healthAnswers === false ? '0' : '1', RIG_APP_RUNNING: rig.appRunning === false ? '0' : '1',
        RIG_TTY: rig.workroomTty ?? '', RIG_MACOS: rig.macos ?? '15.1',
      },
    });
    const read = (name: string) => existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : '';
    return {
      status: result.status, stderr: result.stderr, lines: result.stdout.trim().split('\n'), opens: read('opens'),
      sleeps: read('sleeps').split('\n').filter(Boolean),
    };
  }

  test('the endpoint and the installer agree on the reasons, and the fixtures are what the endpoint says', () => {
    for (const reason of RECEIVE_NOT_READY) expect(NOT_READY_REASONS).toContain(reason);
    expect(JSON.parse(READY).receive).toEqual({ ready: true, reason: null });
    expect(JSON.parse(STARTING).receive).toEqual({ ready: false, reason: 'unknown' });
    expect(JSON.parse(SHUTTING_DOWN).receive).toEqual({ ready: false, reason: 'unknown' });
    expect(JSON.parse(LINK_LOST).receive).toEqual({ ready: false, reason: 'main-link-lost' });
    expect(JSON.parse(APP_UPDATED).receive).toEqual({ ready: false, reason: 'restart-needed' });
    expect(JSON.parse(DATABASE_ONLY).receive).toEqual({ ready: false, reason: 'database-only' });
    expect(JSON.parse(OUTSIDE).receive).toEqual({ ready: true, reason: null });
  });

  test('it reads only the loopback device-health path, through its own pattern', () => {
    expect(remoteReadinessScript()).toContain("'http://127.0.0.1:3001/api/device-health'");
    for (const layout of [{ deviceHealthUrl: 'http://127.0.0.1:3001/api/health' }, { deviceHealthUrl: 'http://100.101.102.103:3001/api/device-health' },
      { readinessIntervalSeconds: 0 }, { readinessIntervalSeconds: 121 }, { readinessReads: 1 }, { readinessReads: 11 }]) {
      expect(() => remoteReadinessScript(layout)).toThrow();
    }
  });

  test('two ready answers 30 seconds apart are ready=yes', () => {
    const r = check({ bodies: [READY, READY] });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.lines).toEqual(['check=1 receive=ready', 'check=2 receive=ready', 'control=none', 'ready=yes']);
    expect(r.sleeps).toEqual(['30']);
  }, 20_000);

  test('a Mac outside the community counts as ready', () => {
    expect(check({ bodies: [OUTSIDE, OUTSIDE] }).lines.at(-1)).toBe('ready=yes');
  }, 20_000);

  test('a sidecar still starting or on its way out never decides alone', () => {
    const starting = check({ bodies: [STARTING, READY, READY] });
    expect(starting.status).toBe(0);
    expect(starting.lines).toEqual(['check=1 receive=unknown', 'check=2 receive=ready', 'check=3 receive=ready', 'control=none', 'ready=yes']);
    expect(check({ bodies: [SHUTTING_DOWN, READY, READY] }).lines.at(-1)).toBe('ready=yes');
  }, 20_000);

  test('two equal not-ready answers are the reason, and exit 60 without a rollback', () => {
    for (const [body, reason] of [[LINK_LOST, 'main-link-lost'], [APP_UPDATED, 'restart-needed'], [DATABASE_ONLY, 'database-only'], [STARTING, 'unknown']] as const) {
      const r = check({ bodies: [body, body] });
      expect(r.status).toBe(NOT_READY_EXIT);
      expect(r.lines).toEqual([`check=1 receive=${reason}`, `check=2 receive=${reason}`, 'control=none', `ready=no reason=${reason}`]);
      expect(r.opens).toBe('');
    }
  }, 20_000);

  test('when the reads run out the last answer stands, and a ready nobody confirmed is unknown', () => {
    const lost = check({ bodies: [STARTING, LINK_LOST, STARTING, LINK_LOST], reads: 4 });
    expect(lost.lines.at(-1)).toBe('ready=no reason=main-link-lost');
    const flapping = check({ bodies: [STARTING, READY, STARTING, READY], reads: 4 });
    expect(flapping.status).toBe(NOT_READY_EXIT);
    expect(flapping.lines.filter(line => line.startsWith('check='))).toHaveLength(4);
    expect(flapping.lines.at(-1)).toBe('ready=no reason=unknown');
  }, 20_000);

  test('an answer off the strict pattern is unreadable, never a verdict', () => {
    const forged = [
      READY.replace('"version":1', '"version":2'),
      READY.replace(/}}$/, '},"extra":true}'),
      READY.replace('"ready":true,"reason":null', '"ready":true,"reason":"unknown"'),
      READY.replace('"ready":true,"reason":null', '"ready":false,"reason":"screen-locked"'),
      READY.replace('"receive"', '\n"receive"'),
      READY.replace('"platform"', `"pad":"${'x'.repeat(5000)}","platform"`),
      null,
    ];
    for (const body of forged) {
      const r = check({ bodies: [body, body] });
      expect(r.lines).toEqual(['check=1 receive=unreadable', 'check=2 receive=unreadable', 'control=none', 'ready=no reason=unknown']);
      expect(r.status).toBe(NOT_READY_EXIT);
    }
  }, 20_000);

  test('the app is never reopened unless the operator asks', () => {
    const r = check({ bodies: [LINK_LOST, LINK_LOST] });
    expect(r.lines).not.toContain('restart=done');
    expect(r.opens).toBe('');
  }, 20_000);

  test('asked to, it reopens the app once, outside this SSH session, when no Workroom runs, and checks again', () => {
    const r = check({ bodies: [LINK_LOST, LINK_LOST, READY, READY], restart: true });
    expect(r.status).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.lines).toEqual(['check=1 receive=main-link-lost', 'check=2 receive=main-link-lost', 'control=none', 'restart=done',
      'check=1 receive=ready', 'check=2 receive=ready', 'control=none', 'ready=yes']);
    expect(r.opens).toBe('open ssh=none -b com.intenet.agentstozbycs\n');
    const still = check({ bodies: [LINK_LOST, LINK_LOST, LINK_LOST, LINK_LOST, READY, READY], restart: true });
    expect(still.lines.at(-1)).toBe('ready=no reason=main-link-lost');
    expect(still.opens.trim().split('\n')).toHaveLength(1);
  }, 20_000);

  test('a running Workroom session keeps the app open even when asked to reopen it', () => {
    const r = check({ bodies: [LINK_LOST, LINK_LOST], restart: true, workroomTty: 'ttys003' });
    expect(r.lines.slice(-2)).toEqual(['restart=skipped reason=workroom-sessions-open', 'ready=no reason=main-link-lost']);
    expect(r.status).toBe(NOT_READY_EXIT);
    expect(r.opens).toBe('');
  }, 20_000);

  test('a reopened app whose sidecar never answers is reported, not checked as if it ran', () => {
    const r = check({ bodies: [LINK_LOST, LINK_LOST, READY, READY], restart: true, healthAnswers: false });
    expect(r.lines.slice(-2)).toEqual(['restart=failed', 'ready=no reason=unknown']);
    expect(r.opens.trim().split('\n')).toHaveLength(1);
  }, 20_000);

  // The main app carries Control and puts it in /Applications when it starts (src-tauri/src/screen_helper.rs); PlistBuddy is macOS-only.
  describe.skipIf(process.platform !== 'darwin')('AgentsToZ Control next to the new app', () => {
    test('an installed Control older than the carried one, or none at all, is control-update-pending', () => {
      const older = check({ bodies: [READY, READY], control: { carried: '1676.0.0', installed: '1650.0.0' } });
      expect(older.lines.slice(-2)).toEqual(['control=pending', 'ready=no reason=control-update-pending']);
      expect(older.status).toBe(NOT_READY_EXIT);
      expect(check({ bodies: [READY, READY], control: { carried: '1676.0.0' } }).lines.slice(-2))
        .toEqual(['control=pending', 'ready=no reason=control-update-pending']);
    }, 20_000);

    test('the same or a newer Control is current; one that cannot be ordered or run does not block', () => {
      for (const [control, macos, state] of [[{ carried: '1676.0.0', installed: '1676.0.0' }, '15.1', 'current'],
        [{ carried: '1676.0.0', installed: '1700' }, '15.1', 'current'], [{ carried: '1676.0.0', installed: 'next' }, '15.1', 'unknown'],
        [{ carried: '1676.0.0', installed: '1650.0.0' }, '13.6.1', 'unsupported']] as const) {
        const r = check({ bodies: [READY, READY], control, macos });
        expect(r.lines.slice(-2)).toEqual([`control=${state}`, 'ready=yes']);
      }
    }, 20_000);

    test('a receive problem outranks a pending Control', () => {
      const r = check({ bodies: [LINK_LOST, LINK_LOST], control: { carried: '1676.0.0', installed: '1650.0.0' } });
      expect(r.lines.slice(-2)).toEqual(['control=pending', 'ready=no reason=main-link-lost']);
    }, 20_000);
  });
});

describe('the install as the command line runs it', () => {
  const HOST = 'cs-work@100.101.102.103';
  const READY_OUT = 'check=1 receive=ready\ncheck=2 receive=ready\ncontrol=current\nready=yes\n';

  function fake(opts: { sourceStatus?: unknown; readiness?: { out: string; code: number }; probe?: { out?: string; code?: number; err?: string }; scp?: { code: number; err: string };
    install?: { out: string; code: number; err?: string } } = {}) {
    const calls: { command: string; args: string[]; input?: string }[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const deps: RemoteInstallDeps = {
      run(command, args, input) {
        calls.push({ command, args, input });
        if (command === '/usr/bin/plutil') return { code: 0, err: '', out: JSON.stringify({
          CFBundleShortVersionString: '1676.0.0', AgentsToZReleaseSourceStatus: opts.sourceStatus,
        }) };
        if (command === 'uname') return { code: 0, out: 'arm64\n', err: '' };
        if (command === 'ditto') return { code: 0, out: '', err: '' };
        if (command === 'scp') return { code: opts.scp?.code ?? 0, out: '', err: opts.scp?.err ?? '' };
        if (command === 'ssh' && input?.includes('echo "arch=')) {
          return { code: opts.probe?.code ?? 0, out: opts.probe?.out ?? 'arch=arm64\napp=9\nsessions=0\n', err: opts.probe?.err ?? '' };
        }
        if (command === 'ssh' && input?.includes('ditto -x -k')) {
          return { code: opts.install?.code ?? 0, err: opts.install?.err ?? '',
            out: opts.install?.out ?? 'installed=1676.0.0\nsidecar=up\ncontrol=1650.0.0\nbackup=/Applications/.AgentsToZ_byCS-backups/AgentsToZ_byCS-remote-1-2.app\n' };
        }
        if (command === 'ssh' && input?.includes('/api/device-health')) return { code: opts.readiness?.code ?? 0, out: opts.readiness?.out ?? READY_OUT, err: '' };
        throw new Error(`unexpected ${command}`);
      },
      out: line => out.push(line),
      err: line => err.push(line),
      appPath: '/built/AgentsToZ_byCS.app',
      exists: () => true,
      makeWorkDir: () => '/work',
      removeWorkDir: () => {},
    };
    return { deps, calls, out, err };
  }

  test('a QA or malformed source never starts an SSH session or uploads an app', () => {
    for (const sourceStatus of ['unpublished', true, 'unknown']) {
      const t = fake({ sourceStatus });
      expect(installRemoteMac([HOST, '--force'], t.deps)).toBe(1);
      expect(t.calls.map(call => call.command)).toEqual(['/usr/bin/plutil']);
      expect(t.err[0]).toContain(sourceStatus === 'unpublished' ? '검증용' : '빌드 출처');
    }
  });

  function expectNoAddress(lines: string[]) {
    const text = lines.join('\n');
    expect(text).not.toContain('100.101.102.103');
    expect(text).not.toContain('cs-work');
    expect(text).not.toMatch(/\b\d{1,3}(?:\.\d{1,3}){3}\b/);
    expect(text).not.toMatch(/ts\.net|\.local\b|@|fd7a|port \d/i);
  }

  test('a ready Mac ends with ready=yes, named by its label only', () => {
    const t = fake();
    expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(0);
    expect(t.out[0]).toBe('[install-remote-mac] AgentsToZ_byCS.app v1676.0.0 (arm64) → 3호');
    expect(t.out).toContain('[install-remote-mac] ✅ 3호 now runs v1676.0.0');
    expect(t.out.slice(-4)).toEqual(['check=1 receive=ready', 'check=2 receive=ready', 'control=current', 'ready=yes']);
    expect(t.err).toEqual([]);
    expectNoAddress([...t.out, ...t.err]);
    const readiness = t.calls.find(call => call.input?.includes('/api/device-health'));
    expect(readiness?.args).toContain(HOST);
    expect(readiness?.input).toContain('\nrestart=0\n');
  });

  test('without a label the other Mac is 「대상」', () => {
    const t = fake();
    installRemoteMac([HOST], t.deps);
    expect(t.out[0]).toEndWith('→ 대상');
    expectNoAddress(t.out);
  });

  test('a Mac that cannot take requests ends with its reason and exit 60', () => {
    const t = fake({ readiness: { out: 'check=1 receive=main-link-lost\ncheck=2 receive=main-link-lost\ncontrol=current\nready=no reason=main-link-lost\n', code: 60 } });
    expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(NOT_READY_EXIT);
    expect(t.out.at(-1)).toBe('ready=no reason=main-link-lost');
  });

  test('a pending Control is warned about by label and is not ready', () => {
    const t = fake({ readiness: { out: 'check=1 receive=ready\ncheck=2 receive=ready\ncontrol=pending\nready=no reason=control-update-pending\n', code: 60 } });
    expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(NOT_READY_EXIT);
    expect(t.out.at(-1)).toBe('ready=no reason=control-update-pending');
    expect(t.err).toEqual([`[install-remote-mac] ${controlPendingWarning('3호')}`]);
    expectNoAddress([...t.out, ...t.err]);
  });

  test('a dropped check, a code that disagrees with its line or a forged line is unknown', () => {
    for (const readiness of [{ out: 'check=1 receive=ready\n', code: 255 }, { out: 'ready=yes\n', code: 60 }, { out: 'ready=no reason=database-only\n', code: 0 },
      { out: `host=${HOST}\ncheck=1 receive=ready ${HOST}\nready=no reason=screen-locked\n`, code: 60 }]) {
      const t = fake({ readiness });
      expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(NOT_READY_EXIT);
      expect(t.out.at(-1)).toBe('ready=no reason=unknown');
      expectNoAddress([...t.out, ...t.err]);
    }
    expect(readinessFrom(`host=${HOST}\ncheck=1 receive=ready x\nready=no reason=screen-locked\n`, 60))
      .toEqual({ ready: false, reason: 'unknown', control: 'unknown', lines: [] });
  });

  test('--restart-if-not-ready reaches the check; nothing else turns it on', () => {
    const t = fake();
    installRemoteMac([HOST, '--restart-if-not-ready'], t.deps);
    expect(t.calls.find(call => call.input?.includes('/api/device-health'))?.input).toContain('\nrestart=1\n');
  });

  test('an unreachable Mac is reported by label with its address masked, before anything is copied', () => {
    const t = fake({ probe: { code: 255, err: 'ssh: connect to host 100.101.102.103 port 22: Operation timed out\n' } });
    expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(1);
    expect(t.err).toEqual(['[install-remote-mac] Could not reach 3호: ssh: connect to host «주소» port «번호»: Operation timed out']);
    expect(t.calls.map(call => call.command)).not.toContain('scp');
    expectNoAddress([...t.out, ...t.err]);
  });

  test('running Workroom processes stop the install, listed without addresses; an unreadable count does too', () => {
    const t = fake({ probe: { out: 'arch=arm64\napp=9\nsession: 4321 01:02:03 ssh admin@mac-mini.tail1234.ts.net\nsessions=1\n' } });
    expect(installRemoteMac([HOST, '--label', '3호'], t.deps)).toBe(1);
    expect(t.err[0]).toBe('session: 4321 01:02:03 ssh «주소»');
    expect(t.err[1]).toContain('3호 has 1 running Workroom process(es)');
    expectNoAddress([...t.out, ...t.err]);
    const unread = fake({ probe: { out: 'arch=arm64\napp=9\nsessions=x\n' } });
    expect(installRemoteMac([HOST], unread.deps)).toBe(1);
    expect(unread.err.at(-1)).toContain('Could not count 대상');
    expect(installRemoteMac([HOST, '--force'], fake({ probe: { out: 'arch=arm64\napp=9\nsessions=x\n' } }).deps)).toBe(0);
  });

  test('copy and install failures keep the label and mask what ssh said', () => {
    const copy = fake({ scp: { code: 1, err: 'scp: 100.101.102.103: No route to host\n' } });
    expect(installRemoteMac([HOST, '--label', '3호'], copy.deps)).toBe(1);
    expect(copy.err.at(-1)).toBe('[install-remote-mac] scp failed: scp: «주소»: No route to host');
    const down = fake({ install: { out: 'sidecar=down\nrollback=restored\nprevious=up\n', code: 50, err: 'lost connection to 100.101.102.103\n' } });
    expect(installRemoteMac([HOST, '--label', '3호'], down.deps)).toBe(50);
    expect(down.out).toContain('rollback=restored');
    expect(down.err.at(-1)).toBe('[install-remote-mac] install failed on 3호: lost connection to «주소»');
    expect(down.calls.some(call => call.input?.includes('/api/device-health'))).toBe(false);
    expectNoAddress([...copy.out, ...copy.err, ...down.out, ...down.err]);
  });
});
