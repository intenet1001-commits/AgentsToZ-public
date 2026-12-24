/**
 * Every icon the phone portal imports from lucide-react is drawn (2026-11-09: `X` had been imported and never used).
 * An unused name is dead weight in the import and makes a later reader look for a close button that is not there.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const PORTAL = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');

test('every lucide icon the portal imports is referenced after the import', () => {
  const block = PORTAL.match(/import \{([^}]*)\} from 'lucide-react';/);
  expect(block).not.toBeNull();
  const names = block![1]!.split(',').map(name => name.trim()).filter(Boolean).map(name => name.split(/\s+as\s+/).pop()!);
  expect(names.length).toBeGreaterThan(0);
  const rest = PORTAL.slice(block!.index! + block![0].length);
  expect(names.filter(name => !new RegExp(`(?<![\\w.])${name}(?!\\w)`).test(rest))).toEqual([]);
});
