import {expect, test} from 'bun:test';
import {join} from 'node:path';

test('opening SQLite waits for a bounded ACL verdict while the event loop stays responsive', async () => {
  // Only the child sees the fake verifier and SystemRoot.
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'fixtures/windowsPrivateSqliteAcl.ts')], {
    stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', timeout: 5_000,
  });
  const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({code, error}).toEqual({code: 0, error: ''});
});
