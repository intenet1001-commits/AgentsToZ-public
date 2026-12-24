import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Real-device QA 2026-12-20: the phone's default development install (….mobile.dev) scanned the Mac's direct-registration
// QR and was refused every time, because the Mac's App Attest allow-list never named that bundle.
const root = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('every iOS bundle the install script can put on a phone may register with the Mac directly', () => {
  const swift = read('native/screen-control/Sources/ScreenHost/ScreenService.swift');
  const list = swift.match(/static let attestationAppBundleIDs = \[([^\]]+)\]/)?.[1];
  expect(list).toBeDefined();
  const allowed = new Set([...list!.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? ''));

  const install = read('mobile/ios/scripts/install-development.ts');
  const defaultBundle = install.match(/:'(com\.intenet\.agentstoz\.mobile[^']*)';/)?.[1];
  const installable = install.match(/if\(!\[([^\]]+)\]\.includes\(bundleId/)?.[1];
  expect(defaultBundle).toBe('com.intenet.agentstoz.mobile.dev');
  for (const bundle of [defaultBundle!, ...[...installable!.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '')]) {
    expect(allowed.has(bundle)).toBe(true);
  }
  expect(allowed.has('com.intenet.agentstoz.mobile.testflight')).toBe(true);
  expect([...allowed].some((bundle) => bundle.endsWith('.uitesthost'))).toBe(false);
});
