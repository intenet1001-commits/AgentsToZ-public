import { afterEach, describe, expect, test } from 'bun:test';
import { closeSync, constants, mkdtempSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { detectProjectMemoryIdentity } from '../project-memory-server';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const git = (root: string, ...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode) throw new Error(result.stderr.toString());
};
function memory(root: string, id: string) {
  mkdirSync(join(root, '.agent-memory'), { recursive: true });
  writeFileSync(join(root, '.agent-memory/config.json'), JSON.stringify({ schemaVersion: 1, memoryId: id, sourcePath: '.agent-memory/CORE.md', agent: 'codex', autoBackup: false }));
  writeFileSync(join(root, '.agent-memory/CORE.md'), '# memory');
}
describe('identity-only source enumeration', () => {
  test('reads a standalone initialized folder without requiring Git or activity', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-identity-')); roots.push(root);
    memory(root, 'standalone');
    const status = await detectProjectMemoryIdentity(root);
    expect(status.exists).toBe(true); expect(status.config?.memoryId).toBe('standalone');
    expect(Object.keys(status).sort()).toEqual(['config', 'exists', 'projectRoot']);
  });
  test('uses the primary worktree and never promotes a linked stale copy', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-identity-')); roots.push(root);
    const main = join(root, 'main'); const linked = join(root, 'linked'); mkdirSync(main);
    git(main, 'init'); git(main, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'init');
    git(main, 'worktree', 'add', '-b', 'linked', linked);
    memory(main, 'canonical'); memory(linked, 'stale');
    expect((await detectProjectMemoryIdentity(linked)).config?.memoryId).toBe('canonical');
    rmSync(join(main, '.agent-memory'), { recursive: true });
    expect((await detectProjectMemoryIdentity(linked)).config).toBeNull();
    expect((await detectProjectMemoryIdentity(linked)).exists).toBe(false);
  });
  test('does not block the event loop while Git resolves concurrent sources', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-identity-')); roots.push(root); git(root, 'init'); memory(root, 'one');
    let ticks = 0; const timer = setInterval(() => ticks++, 1);
    try { await Promise.all(Array.from({ length: 20 }, () => detectProjectMemoryIdentity(root))); }
    finally { clearInterval(timer); }
    expect(ticks).toBeGreaterThan(0);
  });
  test.skipIf(process.platform === 'win32')('a blocked configuration stream cannot freeze other identity reads', async () => {
    const root = mkdtempSync(join(tmpdir(), 'memory-identity-blocked-')); roots.push(root);
    const blocked = join(root, 'blocked');
    const healthy = join(root, 'healthy');
    mkdirSync(join(blocked, '.agent-memory'), { recursive: true });
    memory(healthy, 'healthy');
    const blockedConfig = join(blocked, '.agent-memory/config.json');
    expect(Bun.spawnSync(['mkfifo', blockedConfig]).exitCode).toBe(0);
    const writer = openSync(blockedConfig, constants.O_RDWR | constants.O_NONBLOCK);
    try {
      const server = new URL('../project-memory-server.ts', import.meta.url).href;
      const child = Bun.spawn([process.execPath, '-e', `
        import { detectProjectMemoryIdentity } from ${JSON.stringify(server)};
        const blocked = detectProjectMemoryIdentity(${JSON.stringify(blocked)}).then(
          () => 'unexpected-success', error => error.code,
        );
        const healthy = await detectProjectMemoryIdentity(${JSON.stringify(healthy)});
        console.log(JSON.stringify([healthy.config?.memoryId, await blocked]));
      `], { stdout: 'pipe', stderr: 'inherit' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 3500);
      try {
        const output = await new Response(child.stdout).text();
        expect(await child.exited).toBe(0);
        expect(JSON.parse(output)).toEqual(['healthy', 'PROJECT_MEMORY_IDENTITY_UNAVAILABLE']);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      closeSync(writer);
    }
  });
});
