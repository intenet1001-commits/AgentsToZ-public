import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {bakedPortalValues, builderPortalSettings, localPortalEnvFiles, nativeDeveloperVocEndpoint, portalBuildEnvironment, unintendedBundledPortalSettings} from '../mobile/ios/scripts/portalBuildEnvironment';

const root = resolve(import.meta.dir, '..');
const owner = 'owner-fixture@example.invalid', project = 'https://fixture-builder.supabase.co';

test('the bundled portal inherits no VITE_* and empties every key a local env file names', () => {
  const files = [{path: '/r/.env', text: [
    `VITE_ALLOWED_EMAIL=${owner}`, 'export VITE_VOC_ENDPOINT="https://voc.example.invalid/x" # note',
    'VITE_EMPTY=', '# VITE_COMMENTED=nope', 'OTHER=1'].join('\n')}];
  const env = portalBuildEnvironment({PATH: '/bin', HOME: '/h', VITE_SUPABASE_URL: project, VITE_INHERITED_ONLY: 'abcdefghij'}, files);
  expect(env.PATH).toBe('/bin');
  expect(env.HOME).toBe('/h');
  expect(env.OTHER).toBeUndefined();
  // A process value wins over Vite's env files, so an empty one blanks the file's value.
  for (const key of ['VITE_ALLOWED_EMAIL', 'VITE_VOC_ENDPOINT', 'VITE_EMPTY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY',
    'VITE_PORTAL_URL', 'VITE_REPO_URL', 'VITE_ONBOARDING_GUIDE_URL']) expect(env[key]).toBe('');
  expect(Object.hasOwn(env, 'VITE_INHERITED_ONLY')).toBe(false);
  expect(Object.hasOwn(env, 'VITE_COMMENTED')).toBe(false);
});

test('the native bundle accepts only its explicit public developer receiver', () => {
  const receiver = 'https://developer-voc.supabase.co/functions/v1/submit-voc';
  const runtime = {AGENTSTOZ_VOC_ENDPOINT: ` ${receiver}/ `, VITE_VOC_ENDPOINT: receiver,
    VITE_SUPABASE_URL: project, VITE_ALLOWED_EMAIL: owner};
  expect(nativeDeveloperVocEndpoint(runtime)).toBe(receiver);
  expect(unintendedBundledPortalSettings(runtime, []).map(setting => setting.key)).toEqual([
    'VITE_ALLOWED_EMAIL', 'VITE_SUPABASE_URL',
  ]);
  expect(nativeDeveloperVocEndpoint({VITE_VOC_ENDPOINT: receiver})).toBeNull();
  expect(nativeDeveloperVocEndpoint({AGENTSTOZ_VOC_ENDPOINT: 'off'})).toBeNull();
  expect(nativeDeveloperVocEndpoint({AGENTSTOZ_VOC_ENDPOINT: `${receiver}?secret=hidden`})).toBeNull();
  expect(unintendedBundledPortalSettings({AGENTSTOZ_VOC_ENDPOINT: 'off', VITE_VOC_ENDPOINT: receiver}, []))
    .toEqual([{key: 'VITE_VOC_ENDPOINT', value: receiver, from: 'environment'}]);
});

test('the blank bundled guide URL still lets the portal import remote device setup', () => {
  const result = Bun.spawnSync([
    process.execPath, '-e',
    "import { DEFAULT_REMOTE_DEVICE_SCRIPT_URL } from './src/remoteDeviceEnrollment'; console.log(DEFAULT_REMOTE_DEVICE_SCRIPT_URL);",
  ], {cwd: root, env: portalBuildEnvironment({PATH: process.env.PATH}, [])});
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe('https://agentstoz-guide.vercel.app/agentstoz-remote-device.sh');
});

test('builder settings come from the environment and local env files, with dotenv quoting and comments', () => {
  const found = builderPortalSettings({VITE_SUPABASE_URL: project, VITE_BLANK: '', PATH: '/bin'}, [{path: '/r/.env.local', text:
    `VITE_ALLOWED_EMAIL='${owner}'\nVITE_VOC_ENDPOINT=https://voc.example.invalid/x # trailing\nVITE_NONE=\n`}]);
  expect(found).toEqual([
    {key: 'VITE_SUPABASE_URL', value: project, from: 'environment'},
    {key: 'VITE_ALLOWED_EMAIL', value: owner, from: '/r/.env.local'},
    {key: 'VITE_VOC_ENDPOINT', value: 'https://voc.example.invalid/x', from: '/r/.env.local'},
  ]);
});

test('a built file that still holds a builder value is named by key and path, never by value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-portal-baked-'));
  try {
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets/setup.js'), `const e={"VITE_ALLOWED_EMAIL":"${owner}"};`);
    writeFileSync(join(dir, 'remote.html'), '<p>ok</p>');
    const outside = mkdtempSync(join(tmpdir(), 'agentstoz-portal-outside-'));
    writeFileSync(join(outside, 'x.js'), project);
    symlinkSync(outside, join(dir, 'linked'));
    const report = bakedPortalValues(dir, [{key: 'VITE_ALLOWED_EMAIL', value: owner}, {key: 'VITE_SUPABASE_URL', value: project},
      {key: 'VITE_SHORT', value: 'ok'}]);
    expect(report).toEqual(['VITE_ALLOWED_EMAIL in assets/setup.js']);
    expect(report.join()).not.toContain(owner);
    rmSync(outside, {recursive: true, force: true});
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('local env files are the ones Vite and Bun load, never .env.example', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-portal-envfiles-'));
  try {
    for (const name of ['.env', '.env.local', '.env.production', '.env.example', 'env']) writeFileSync(join(dir, name), 'VITE_X=1\n');
    mkdirSync(join(dir, '.env.d'));
    expect(localPortalEnvFiles(dir).map(f => f.path.slice(dir.length + 1))).toEqual(['.env', '.env.local', '.env.production']);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the portal build uses the scrubbed environment and refuses a baked output', () => {
  const source = readFileSync(join(root, 'mobile/ios/scripts/build-portal-web.ts'), 'utf8');
  expect(source).toContain('portalBuildEnvironment(process.env, files)');
  expect(source).toContain('bakedPortalValues(out, unintendedBundledPortalSettings(process.env, files))');
  expect(source).not.toMatch(/\.\.\.process\.env/);
});
