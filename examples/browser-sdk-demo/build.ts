#!/usr/bin/env bun
// Builds the demo .app: web bundle → helper → Tauri app (plugin feature `embedded`) → stage Chromium → sign.
//   CEF_PATH=… bun examples/browser-sdk-demo/build.ts [--sign "<Developer ID Application: …>" | --sign -]
import {cpSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {stageBrowser} from '../../packages/browser-sdk/stage';

const demo = import.meta.dir, root = resolve(demo, '../..');
const target = process.env.CARGO_TARGET_DIR ?? join(homedir(), 'cargo-targets/browser-sdk');
const cef = process.env.CEF_PATH; if (!cef) throw Error('Set CEF_PATH (the folder holding 156.0.31/cef_macos_aarch64).');
const signIndex = process.argv.indexOf('--sign'), signer = signIndex > 0 ? process.argv[signIndex + 1] : '-';
const env = {...process.env, CARGO_TARGET_DIR: target};
function step(argv: string[], cwd = root) {
  console.log('$', argv.join(' '));
  const r = Bun.spawnSync(argv, {cwd, env, stdout: 'inherit', stderr: 'inherit'});
  if (r.exitCode !== 0) throw Error(`failed: ${argv[0]}`);
}
mkdirSync(join(demo, 'web'), {recursive: true});
step(['bun', 'build', join(demo, 'main.ts'), '--target=browser', '--outfile', join(demo, 'web/main.js')]);
cpSync(join(demo, 'index.html'), join(demo, 'web/index.html'));
step(['cargo', 'build', '--release', '--manifest-path', join(root, 'native/workroom-browser/Cargo.toml'), '--bin', 'agentstoz-browser-helper']);
step([join(root, 'node_modules/.bin/tauri'), 'build', '--bundles', 'app'], join(demo, 'src-tauri'));
const app = join(target, 'release/bundle/macos/Browser SDK Demo.app');
const result = stageBrowser({app, cef, helper: join(target, 'release/agentstoz-browser-helper'), sign: signer});
console.log(`Demo ready: ${app} (${result.identity.bundleId})`);
