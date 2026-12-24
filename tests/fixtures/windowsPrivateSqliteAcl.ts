import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withPrivateWindowsSqliteFile} from '../../src/windowsPrivateSqlite';

async function verifyAclLifecycle() {
  const root = mkdtempSync(join(tmpdir(), 'atz-acl-'));
  const dir = join(root, 'private');
  mkdirSync(dir);
  const file = join(dir, 'ledger.sqlite');
  writeFileSync(file, '');
  process.env.SystemRoot = root;
  let finish!: (code: number) => void;
  let opened = 0;
  const open = () => withPrivateWindowsSqliteFile(file, () => ++opened, () => {throw Error('unsafe');});
  try {
    // The fake child has only an exit status. It cannot inspect accounts or change access rules.
    Bun.spawn = ((...parameters: any[]) => {
      const [cmd, options] = parameters;
      assert.equal(cmd[0], join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
      assert.equal(options.env.AGENTSTOZ_SQLITE_ACL_FILE, file);
      assert.equal(options.timeout, 20_000);
      assert.equal(options.killSignal, 'SIGKILL');
      return {exited: new Promise<number>(resolve => {finish = resolve;}), signalCode: null} as any;
    }) as typeof Bun.spawn;
    let pending = open();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(opened, 0);
    finish(0);
    assert.equal(await pending, 1);
    pending = open();
    finish(1);
    await assert.rejects(pending, /unsafe/);
    pending = open();
    renameSync(file, file + '.old');
    writeFileSync(file, '');
    finish(0);
    await assert.rejects(pending, /unsafe/);
    pending = open();
    writeFileSync(file + '-wal', '');
    finish(0);
    await assert.rejects(pending, /unsafe/);
    assert.equal(opened, 1);
    Bun.spawn = (() => {throw Error('process unavailable');}) as typeof Bun.spawn;
    await assert.rejects(open(), /unsafe/);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

await verifyAclLifecycle();
