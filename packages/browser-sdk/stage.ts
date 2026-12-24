#!/usr/bin/env bun
/**
 * Puts Chromium (CEF 156.0.31) into an already-built Tauri .app so `tauri-plugin-agentstoz-browser` (feature `embedded`)
 * can start it, and optionally signs what it added.
 *
 *   bun stage.ts --app <My.app> --cef <CEF_PATH> --helper <agentstoz-browser-helper> [--sign "<Developer ID Application: …>"]
 *
 * --cef is the folder holding `156.0.31/cef_macos_aarch64` (the same layout `cef-dll-sys` downloads into CEF_PATH).
 * --helper is the `agentstoz-browser-helper` binary built from native/workroom-browser in release mode.
 * The app's executable name and bundle id come from its Info.plist: helpers are named `<executable> Helper*.app`, which is
 * where the engine looks for them. Requirements: Apple Silicon, LSMinimumSystemVersion ≥ 13.0.
 *
 * --sign re-signs inside-out with the hardened runtime: framework dylibs and framework, the five helpers (the base,
 * Renderer and GPU helpers with `com.apple.security.cs.allow-jit` — without it every page renderer crashes under the
 * hardened runtime), then the app itself, keeping its own entitlements. Notarize the app afterwards as usual.
 */
import {chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';

export const CEF_VERSION = '156.0.31';
const FRAMEWORK = 'Chromium Embedded Framework.framework';
export const HELPER_VARIANTS = ['', ' (GPU)', ' (Renderer)', ' (Plugin)', ' (Alerts)'] as const;
const JIT = new Set(['', ' (GPU)', ' (Renderer)']);

export interface AppIdentity { executable: string; bundleId: string; minimumSystem: string }

function plistString(xml: string, key: string): string | undefined {
  return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)?.[1];
}
export function readAppIdentity(infoPlistXml: string): AppIdentity {
  const executable = plistString(infoPlistXml, 'CFBundleExecutable'), bundleId = plistString(infoPlistXml, 'CFBundleIdentifier');
  const minimumSystem = plistString(infoPlistXml, 'LSMinimumSystemVersion') ?? '';
  if (!executable || !/^[A-Za-z0-9 ._-]{1,64}$/.test(executable)) throw Error('The app has no usable CFBundleExecutable.');
  if (!bundleId || !/^[A-Za-z0-9.-]{3,155}$/.test(bundleId)) throw Error('The app has no usable CFBundleIdentifier.');
  const [major = 0, minor = 0] = minimumSystem.split('.').map(Number);
  if (!(major > 13 || (major === 13 && minor >= 0))) throw Error('Embedded Chromium needs LSMinimumSystemVersion 13.0 or later (set bundle.macOS.minimumSystemVersion).');
  return {executable, bundleId, minimumSystem};
}

export function helperInfoPlist(identity: AppIdentity, variant: typeof HELPER_VARIANTS[number], version: string): string {
  const name = `${identity.executable} Helper${variant}`;
  const suffix = variant ? '.' + variant.replace(/[^A-Za-z]/g, '').toLowerCase() : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>${identity.bundleId}.helper${suffix}</string>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>LSMinimumSystemVersion</key><string>${identity.minimumSystem}</string>
<key>LSUIElement</key><true/>
<key>LSEnvironment</key><dict><key>MallocNanoZone</key><string>0</string></dict>
</dict></plist>`;
}

function run(argv: string[]) {
  const r = Bun.spawnSync(argv, {stdout: 'pipe', stderr: 'pipe'});
  if (r.exitCode !== 0) throw Error(`${argv[0]} failed: ${r.stderr.toString().trim().slice(0, 400)}`);
  return r.stdout.toString();
}

export function stageBrowser(o: {app: string; cef: string; helper: string; version?: string; sign?: string}) {
  const app = resolve(o.app), sdk = join(resolve(o.cef), CEF_VERSION, 'cef_macos_aarch64'), framework = join(sdk, FRAMEWORK);
  const info = join(app, 'Contents/Info.plist');
  for (const required of [info, join(framework, 'Chromium Embedded Framework'), join(framework, 'Resources/Info.plist'), join(sdk, 'CREDITS.html'), o.helper]) {
    if (!existsSync(required)) throw Error(`Missing: ${required}`);
  }
  if (!readFileSync(join(framework, 'Resources/Info.plist'), 'utf8').includes(`<string>${CEF_VERSION}.0</string>`)) throw Error(`The Chromium SDK is not ${CEF_VERSION}.`);
  const identity = readAppIdentity(readFileSync(info, 'utf8'));
  if (!existsSync(join(app, 'Contents/MacOS', identity.executable))) throw Error('The app executable named in Info.plist is missing.');
  const version = o.version ?? plistString(readFileSync(info, 'utf8'), 'CFBundleShortVersionString') ?? '1.0.0';
  if (!/^\d+(\.\d+){0,2}$/.test(version)) throw Error('Invalid version.');
  const dest = join(app, 'Contents/Frameworks'); mkdirSync(dest, {recursive: true});
  const staging = join(dest, `.agentstoz-browser-stage-${randomUUID()}`); mkdirSync(staging);
  const helperNames = HELPER_VARIANTS.map(v => `${identity.executable} Helper${v}`);
  try {
    cpSync(realpathSync(framework), join(staging, FRAMEWORK), {recursive: true, dereference: false, verbatimSymlinks: true});
    HELPER_VARIANTS.forEach((variant, i) => {
      const name = helperNames[i]!, contents = join(staging, `${name}.app/Contents`);
      mkdirSync(join(contents, 'MacOS'), {recursive: true});
      cpSync(o.helper, join(contents, 'MacOS', name)); chmodSync(join(contents, 'MacOS', name), 0o755);
      writeFileSync(join(contents, 'Info.plist'), helperInfoPlist(identity, variant, version));
    });
    for (const name of [FRAMEWORK, ...helperNames.map(n => `${n}.app`)]) { rmSync(join(dest, name), {recursive: true, force: true}); renameSync(join(staging, name), join(dest, name)); }
  } finally { rmSync(staging, {recursive: true, force: true}); }
  // Chromium's licence notices must ship with the app.
  cpSync(join(sdk, 'CREDITS.html'), join(app, 'Contents/Resources/Chromium-CREDITS.html'));
  if (o.sign) sign(app, helperNames, o.sign);
  return {identity, framework: join(dest, FRAMEWORK), helpers: helperNames.map(n => join(dest, `${n}.app`))};
}

function sign(app: string, helperNames: string[], signer: string) {
  // '-' is a local ad-hoc signature (no hardened runtime, not distributable); anything else is a Developer ID identity.
  const base = signer === '-' ? ['codesign', '--force', '--sign', '-'] : ['codesign', '--force', '--timestamp', '--options', 'runtime', '--sign', signer];
  const fw = join(app, 'Contents/Frameworks', FRAMEWORK), libs = join(fw, 'Libraries');
  if (existsSync(libs)) for (const lib of readdirSync(libs).filter(f => f.endsWith('.dylib'))) run([...base, join(libs, lib)]);
  run([...base, fw]);
  const dir = Bun.spawnSync(['mktemp', '-d', join(tmpdir(), 'agentstoz-browser-sign-XXXXXX')]).stdout.toString().trim();
  const jit = join(dir, 'jit.entitlements');
  writeFileSync(jit, '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>\n');
  try {
    HELPER_VARIANTS.forEach((variant, i) => {
      const helper = join(app, 'Contents/Frameworks', `${helperNames[i]}.app`);
      run([...base, ...(JIT.has(variant) ? ['--entitlements', jit] : []), helper]);
    });
  } finally { rmSync(dir, {recursive: true, force: true}); }
  run([...base, '--preserve-metadata=entitlements,requirements,flags', app]);
  run(['codesign', '--verify', '--deep', '--strict', app]);
}

if (import.meta.main) {
  const args = process.argv.slice(2), value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const app = value('--app'), cef = value('--cef') ?? process.env.CEF_PATH, helper = value('--helper');
  if (!app || !cef || !helper) { console.error('usage: agentstoz-browser-stage --app <My.app> --cef <CEF_PATH> --helper <agentstoz-browser-helper> [--sign <identity>] [--version x.y.z]'); process.exit(2); }
  const result = stageBrowser({app, cef, helper, sign: value('--sign'), version: value('--version')});
  console.log(`Staged Chromium ${CEF_VERSION} into ${app} (${result.identity.bundleId}; helpers: ${result.helpers.length})${value('--sign') ? ', signed' : ''}.`);
}
