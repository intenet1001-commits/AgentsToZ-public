import {afterEach, expect, test} from 'bun:test';
import {chmodSync, lstatSync, mkdtempSync, readFileSync, renameSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliAccountStore, sameAccountDirectory} from '../src/cliAccountStore';
import {CLI_ACCOUNT_DIRECTORY_CHANGED} from '../src/cliAccountProtocol';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
const appData = () => { const dir = mkdtempSync(join(tmpdir(), 'atz-acct-id-')); chmodSync(dir, 0o700); dirs.push(dir); return dir; };

test('the inode decides; a device number the OS renumbered does not', () => {
  expect(sameAccountDirectory('16777231:3412', '16777234:3412', '16777234:10')).toBe(true);
  expect(sameAccountDirectory('16777231:3412', '16777234:3413', '16777234:10')).toBe(false);
  // A folder on another volume than cli-accounts-v1 (mounted in) is still refused.
  expect(sameAccountDirectory('16777231:3412', '16777240:3412', '16777234:10')).toBe(false);
  expect(sameAccountDirectory('bad', '16777234:3412', '16777234:10')).toBe(false);
});

test('an account recorded under an old device number still opens after a restart', async () => {
  const data = appData();
  const store = new CliAccountStore(data);
  const account = await store.create('codex', '업무', 'req-create-1');
  const registryPath = join(data, 'cli-accounts-v1', 'registry.json');
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
  const ino = lstatSync(join(data, 'cli-accounts-v1', account.id)).ino;
  registry.profiles[0].directoryIdentity = `999999:${ino}`;
  writeFileSync(registryPath, JSON.stringify(registry), {mode: 0o600});
  expect(store.directory(account.id)).toBe(join(data, 'cli-accounts-v1', account.id));

  // A folder swapped for a new one is still refused.
  const folder = join(data, 'cli-accounts-v1', account.id);
  renameSync(folder, folder + '.original');
  mkdirSync(folder, {mode: 0o700});
  expect(() => store.directory(account.id)).toThrow(CLI_ACCOUNT_DIRECTORY_CHANGED);
});
