/**
 * Journey scoring (M6, J3) — the desktop bundle the desktop variants share (one `prepareKey`, built once per set).
 *
 * - `AGENTSTOZ_JOURNEY_DESKTOP_DIST=<dir>` reuses a build already made the way the rail e2e expect
 *   (`./node_modules/.bin/vite build --outDir <dir>`, or check-maintainer-web's `railDist`).
 * - Otherwise it builds the shipped App bundle once into a fresh folder under the runner's TMPDIR (never the repo), in a
 *   child with an isolated HOME/TMPDIR/XDG_*, an empty envDir (the developer's .env is never compiled in) and fixture
 *   VITE_SUPABASE_* values whose host no journey reaches.
 * - `bundleText` is every built JS chunk, so a path's `requires.testIds` is checked against what ships.
 */
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {assertChildLaunchIsolated, freshIsolationBase, isolatedChildEnv} from './isolatedEnv.mjs';

const REPO = resolve(import.meta.dir, '..', '..', '..', '..');
/** The desktop build's Supabase stand-ins (scripts/check-maintainer-web.ts): a host no journey answers or reaches. */
export const DESKTOP_FIXTURE_VITE_ENV = Object.freeze({VITE_SUPABASE_URL: 'https://workspace-fixture.supabase.co', VITE_SUPABASE_ANON_KEY: 'fixture-anon-key'});

/** All built JS, concatenated — what `requires.testIds` is checked against. */
export function bundleTextOf(dist) {
  const assets = join(dist, 'assets');
  if (!existsSync(assets)) return '';
  return readdirSync(assets).filter(name => name.endsWith('.js')).sort().map(name => readFileSync(join(assets, name), 'utf8')).join('\n');
}

let building = null;

async function build() {
  const base = freshIsolationBase('agentstoz-journeys-desktop-build-');
  // The built App is served until the runner exits; then the whole build folder goes (it is ~7 MB per set).
  process.on('exit', () => { try { rmSync(base, {recursive: true, force: true}); } catch {} });
  const out = join(base, 'dist');
  const envDir = join(base, 'empty-env');
  mkdirSync(envDir, {recursive: true});
  const env = isolatedChildEnv(join(base, 'env'), {extra: {...DESKTOP_FIXTURE_VITE_ENV, NODE_ENV: 'production'}});
  // The runner's own Bun runs the build (vite under Bun), by absolute path: no PATH lookup can pick a binary that lives in
  // a protected folder (a `node` on the person's PATH may be a link into ~/.hermes). Refused before spawning otherwise.
  const argv = [process.execPath, join(import.meta.dir, 'build-desktop-child.mjs'), out, envDir];
  assertChildLaunchIsolated(argv[0], env, homedir());
  const child = Bun.spawn(argv, {cwd: REPO, env, stdout: 'pipe', stderr: 'pipe'});
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`desktop build failed (${code}): ${(stderr || stdout).trim().split('\n').slice(-8).join('\n')}`);
  return out;
}

/** The prepared bundle for the runner: the dist folder, every file servable, and its JS text. */
export async function prepareDesktopBundle() {
  const given = process.env.AGENTSTOZ_JOURNEY_DESKTOP_DIST;
  let dist;
  if (given) {
    dist = resolve(given);
    if (!existsSync(join(dist, 'index.html')) || !statSync(join(dist, 'assets')).isDirectory()) throw new Error(`AGENTSTOZ_JOURNEY_DESKTOP_DIST has no built App: ${dist}`);
  } else {
    building ??= build();
    dist = await building;
  }
  return {root: dist, files: 'all', bundleText: bundleTextOf(dist)};
}
