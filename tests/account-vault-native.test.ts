import {test, expect} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test.skipIf(process.platform!=='darwin')('the browser Keychain bridge compiles at the standard app deployment target', () => {
  const sdk = Bun.spawnSync(['/usr/bin/xcrun', '--sdk', 'macosx', '--show-sdk-path']);
  expect(sdk.exitCode, sdk.stderr.toString()).toBe(0);
  const source = join(import.meta.dir, '..', 'src-tauri', 'native', 'browser-keychain', 'BrowserKeychain.m');
  const build = Bun.spawnSync(['/usr/bin/clang', '-target', 'x86_64-apple-macos10.13', '-isysroot', sdk.stdout.toString().trim(),
    '-fobjc-arc', '-fmodules', '-Werror', '-fsyntax-only', source]);
  expect(build.exitCode, build.stderr.toString()).toBe(0);
}, 15000);

test.skipIf(process.platform!=='darwin')('native mail form fixes its address and a disposable Keychain stores and removes only its fixture entry', () => {
  const dir=mkdtempSync(join(tmpdir(),'atz-vault-appkit-'));
  try {
    const binary=join(dir,'fixture');
    const build=Bun.spawnSync(['/usr/bin/clang','-fobjc-arc','-fmodules','-Wall','-Wextra','-Werror',
      join(import.meta.dir,'fixtures','account-vault-native.m'),'-framework','AppKit','-framework','Security','-framework','LocalAuthentication','-o',binary]);
    expect(build.exitCode,build.stderr.toString()).toBe(0);
    const run=Bun.spawnSync([binary],{timeout:15000});
    expect(run.exitCode,run.stderr.toString()).toBe(0);
  } finally {rmSync(dir,{recursive:true,force:true});}
},30000);
