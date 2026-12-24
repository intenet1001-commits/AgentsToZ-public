import {afterEach, describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// scripts/check-maintainer-web.ts starts its owned Vite dev server (NODE_ENV=development, process-wide) before several builds.
// A build() after it is React's development bundle — StrictMode runs effects twice — while every check given a build directory
// is written against a plain `vite build` (production). Measured 2026-12-06 (Vite 7.3.6, React 19.2): after the dev server a
// plain build() of vite.config.ts carried 14221 `jsxDEV` and no `Minified React error`; through shippedAppBuild, 0 and 2 — the
// same as a build with no dev server. The portal config gave 8837 → 0.
const source = readFileSync(join(import.meta.dir, '..', 'scripts', 'check-maintainer-web.ts'), 'utf8');
const lines = source.split('\n');

function helperSource() {
  const match = source.match(/^async function shippedAppBuild\([\s\S]*?^\}/m);
  if (!match) throw new Error('shippedAppBuild is missing from check-maintainer-web.ts');
  return match[0];
}

describe('check-maintainer-web builds the shipped bundle', () => {
  test('every vite build() goes through shippedAppBuild unless marked as a development build on purpose', () => {
    const helper = helperSource();
    const helperStart = source.indexOf(helper);
    const helperEnd = helperStart + helper.length;
    const bare: string[] = [];
    for (const match of source.matchAll(/(?<![\w.])build\(/g)) {
      const at = match.index!;
      if (at > helperStart && at < helperEnd) continue;
      const line = source.slice(0, at).split('\n').length;
      if (lines[line - 1]!.slice(0, at - source.lastIndexOf('\n', at - 1) - 1).includes('//')) continue; // prose in a comment
      if (/development build on purpose:/.test(lines[line - 2] ?? '')) continue;
      bare.push(`${line}: ${lines[line - 1]!.trim()}`);
    }
    expect(bare).toEqual([]);
    // The rule matters because the dev server exists and later suites build after it.
    expect(source).toContain('async function ownedViteOrigin()');
    expect(source.match(/shippedAppBuild\(\{configFile/g)?.length).toBeGreaterThanOrEqual(6);
    expect(source).toMatch(/async function portalBuild\(\) \{[\s\S]*?await shippedAppBuild\(\{configFile:join\(root,'vite\.portal\.config\.ts'\)/);
  });

  describe('shippedAppBuild NODE_ENV handling', () => {
    const original = process.env.NODE_ENV;
    afterEach(() => { if (original === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = original; });

    function load(build: (options: unknown) => Promise<void>) {
      // Bun's transpiler inlines `process.env.NODE_ENV` reads as "test" by default; keep them live reads.
      const js = new Bun.Transpiler({loader: 'ts', define: {'process.env.NODE_ENV': 'process.env.NODE_ENV'}}).transformSync(helperSource());
      return new Function('build', `${js}\nreturn shippedAppBuild;`)(build) as (options: unknown) => Promise<void>;
    }

    test('builds as production after the dev server and puts development back', async () => {
      const seen: (string | undefined)[] = [];
      const shippedAppBuild = load(async () => { seen.push(process.env.NODE_ENV); });
      process.env.NODE_ENV = 'development';
      await shippedAppBuild({});
      expect(seen).toEqual(['production']);
      expect(process.env.NODE_ENV).toBe('development');
    });

    test('with no dev server yet it leaves what a plain build leaves', async () => {
      const shippedAppBuild = load(async () => {});
      delete process.env.NODE_ENV;
      await shippedAppBuild({});
      expect(process.env.NODE_ENV as string | undefined).toBe('production'); // `delete` narrowed it to undefined
    });

    test('a failed build still restores the dev server value', async () => {
      const shippedAppBuild = load(async () => { throw new Error('build failed'); });
      process.env.NODE_ENV = 'development';
      await expect(shippedAppBuild({})).rejects.toThrow('build failed');
      expect(process.env.NODE_ENV).toBe('development');
    });
  });
});
