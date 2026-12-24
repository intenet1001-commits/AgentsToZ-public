import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { installLocalApiShutdownSignals, watchLocalApiOwnerPipe } from '../src/localApiShutdownSignals';

const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const moduleUrl = new URL('../src/localApiShutdownSignals.ts', import.meta.url).pathname;

function fakeInstall(platform: NodeJS.Platform) {
  const listeners = new Map<NodeJS.Signals, () => void>();
  const shutdowns: [number, string][] = [];
  const logs: string[] = [];
  let shuttingDown = false;
  const installed = installLocalApiShutdownSignals({
    platform,
    on: (signal, listener) => { listeners.set(signal, listener); },
    isShuttingDown: () => shuttingDown,
    shutdown: (exitCode, reason) => { shuttingDown = true; shutdowns.push([exitCode, reason]); },
    log: line => logs.push(line),
  });
  return { installed, listeners, shutdowns, logs };
}

describe('local API shutdown signals', () => {
  test('the Windows owner pipe initiates shutdown exactly once on EOF', async () => {
    const input = new PassThrough();
    const closed = new Promise<void>(resolve => input.once('close', resolve));
    const shutdown = {count: 0};
    watchLocalApiOwnerPipe(input, () => { shutdown.count += 1; });
    input.write('This pipe does not carry commands.');
    expect(shutdown.count).toBe(0);
    input.end();
    await closed;
    expect(shutdown.count).toBe(1);
    expect(api).toContain('watchLocalApiOwnerPipe(process.stdin');
    expect(api).toContain('delete process.env.PORTMGR_WINDOWS_OWNER_PIPE');
  });
  test('one signal starts the shutdown and a repeat is logged instead of starting another', () => {
    const { installed, listeners, shutdowns, logs } = fakeInstall('darwin');
    expect(installed).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
    listeners.get('SIGTERM')!();
    listeners.get('SIGTERM')!();
    listeners.get('SIGHUP')!();
    expect(shutdowns).toEqual([[143, 'SIGTERM']]);
    expect(logs).toEqual([
      '[Sidecar] SIGTERM again while shutting down — finishing the orderly shutdown',
      '[Sidecar] SIGHUP again while shutting down — finishing the orderly shutdown',
    ]);
  });

  test('each signal keeps its conventional exit code, and Windows keeps only INT/TERM', () => {
    for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
      const { listeners, shutdowns } = fakeInstall('linux');
      listeners.get(signal)!();
      expect(shutdowns).toEqual([[exitCode, signal]]);
    }
    expect(fakeInstall('win32').installed).toEqual(['SIGINT', 'SIGTERM']);
  });

  // Regression (2026-11-08): with `process.once`, a second SIGTERM — or any SIGHUP — ended the sidecar before its
  // async shutdown released the agent-runtime supervisor lock, leaving a manual lock behind (3호: 154 starts).
  test.skipIf(process.platform === 'win32')('a real process finishes its slow shutdown through a repeated SIGTERM and a SIGHUP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atz-shutdown-signals-'));
    try {
      const script = join(dir, 'child.ts');
      writeFileSync(script, `
        const { installLocalApiShutdownSignals } = await import(${JSON.stringify(moduleUrl)});
        let shutdown = null;
        installLocalApiShutdownSignals({
          isShuttingDown: () => shutdown !== null,
          log: line => console.log(line),
          shutdown: (exitCode, reason) => {
            console.log('started ' + reason);
            shutdown = setTimeout(() => { console.log('finished'); process.exit(exitCode); }, 1200);
          },
        });
        setInterval(() => {}, 1000);
        console.log('ready');
      `);
      const child = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
      const reader = child.stdout.getReader();
      let output = '';
      while (!output.includes('ready')) {
        const chunk = await reader.read();
        if (chunk.done) break;
        output += new TextDecoder().decode(chunk.value);
      }
      expect(output).toContain('ready');
      child.kill('SIGTERM');
      await Bun.sleep(250);
      child.kill('SIGTERM');
      await Bun.sleep(150);
      child.kill('SIGHUP');
      const guard = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await child.exited;
      clearTimeout(guard);
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        output += new TextDecoder().decode(chunk.value);
      }
      expect(child.signalCode).toBeNull();
      expect(child.exitCode).toBe(143);
      expect(output).toContain('started SIGTERM');
      expect(output).toContain('SIGTERM again while shutting down');
      expect(output).toContain('SIGHUP again while shutting down');
      expect(output).toContain('finished');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test('the API server owns its signals persistently and logs where its shutdown started and ended', () => {
    expect(api).not.toContain("process.once('SIGTERM'");
    expect(api).not.toContain("process.once('SIGINT'");
    expect(api).toContain('installLocalApiShutdownSignals({');
    expect(api).toContain('isShuttingDown: () => remoteControlApiShutdown !== null,');
    const start = api.indexOf('function shutdownRemoteControlApi(exitCode: number, reason: string): Promise<void> {');
    const end = api.indexOf('installLocalApiShutdownSignals({', start);
    expect(start).toBeGreaterThanOrEqual(0);
    const shutdown = api.slice(start, end);
    const started = shutdown.indexOf('console.log(`[Sidecar] shutdown started (${reason})`);');
    expect(started).toBeGreaterThan(shutdown.indexOf('remoteControlApiShutdown = (async () => {'));
    expect(started).toBeLessThan(shutdown.indexOf('settleLocalApiShutdown('));
    const finished = shutdown.indexOf('[Sidecar] shutdown finished in');
    expect(finished).toBeGreaterThan(shutdown.indexOf('waitForHeldWorkspaceLeases('));
    expect(finished).toBeLessThan(shutdown.lastIndexOf('process.exit(exitCode);'));
    expect(shutdown).toContain("supervisorLease = 'released';");
    expect(api).toContain("void shutdownRemoteControlApi(0, 'parent exit');");
  });
});
