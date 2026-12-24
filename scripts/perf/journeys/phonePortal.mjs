/**
 * Journey scoring (M6) — the phone portal the phone variants run against: an isolated production build of
 * vite.portal.config.ts with the fixture Supabase values (the same build scripts/check-maintainer-web.ts makes for the
 * phone e2e). The fake Mac answers that fixture host; nothing reaches a real Supabase or relay.
 *
 * - `preparePortal()`: builds this checkout's portal once per set into $TMPDIR/agentstoz-journeys/builds/.
 * - `prepareOldPortal(ref)`: `git archive <ref>` into a scratch folder (never a worktree), links this checkout's
 *   node_modules, and builds that old portal the same way (C-old-phone, M6-DESIGN §1.11). The ref comes only from
 *   AGENTSTOZ_JOURNEYS_OLD_REF — it is never guessed.
 *
 * Every build runs in a child process with a scratch HOME, TMPDIR and XDG_* and no VITE_* of this shell. The builds this
 * process made are removed when it exits; the old source tree is removed as soon as its build is done.
 */
import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '..', '..', '..');
export const FIXTURE_SUPABASE_URL = 'https://fixture-offline.supabase.co';
/** The jwt-shaped fixture key of scripts/check-maintainer-web.ts (relayFixtureEnvironment). */
export const FIXTURE_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6ImZpeHR1cmUiLCJpYXQiOjAsImV4cCI6OTk5OTk5OTk5OX0.fixture-signature';
export const OLD_REF_ENV = 'AGENTSTOZ_JOURNEYS_OLD_REF';

/**
 * Every scratch path a build sees is a real path. macOS's tmpdir() is /var/folders/…, a symlink to /private/var/folders/…,
 * and vite's html plugin names `remote/index.html` by its path relative to the resolved root: through a symlinked root that
 * is `../../…/private/…/remote/index.html`, which rollup refuses (「fileName … neither absolute nor relative paths」).
 */
export const realTmpdir = (base = tmpdir()) => realpathSync(base);
export const scratchDir = (prefix, base = tmpdir()) => realpathSync(mkdtempSync(join(realTmpdir(base), prefix)));
const buildsRoot = () => join(realTmpdir(), 'agentstoz-journeys', 'builds');

/** Builds this process made, removed when it exits (the runner serves them until then). */
const ownBuilds = new Set();
let exitHook = false;
function removeOnExit(dir) {
  ownBuilds.add(dir);
  if (exitHook) return;
  exitHook = true;
  process.on('exit', () => { for (const build of ownBuilds) { try { rmSync(build, {recursive: true, force: true}); } catch {} } });
}

/** A child's environment: PATH only from this shell, a scratch home, and the fixture VITE_* values. */
export function isolatedBuildEnv(scratch, path = process.env.PATH ?? '/usr/bin:/bin') {
  const env = {PATH: path, NODE_ENV: 'production', VITE_SUPABASE_URL: FIXTURE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: FIXTURE_SUPABASE_ANON_KEY};
  for (const [key, sub] of [['HOME', 'home'], ['TMPDIR', 'tmp'], ['XDG_CONFIG_HOME', 'config'], ['XDG_CACHE_HOME', 'cache'], ['XDG_DATA_HOME', 'data'], ['XDG_STATE_HOME', 'state']]) {
    const dir = join(scratch, sub);
    mkdirSync(dir, {recursive: true});
    env[key] = key === 'TMPDIR' ? `${dir}/` : dir;
  }
  return env;
}

async function run(cmd, {cwd, env}) {
  const child = Bun.spawn(cmd, {cwd, env, stdout: 'pipe', stderr: 'pipe'});
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${cmd.slice(0, 3).join(' ')} exited ${code}: ${(err || out).trim().split('\n').slice(-5).join(' | ')}`);
  return out;
}

/** All of the build's script text, for the runner's test-id check (a path whose ids are not in it is blocked). */
export function bundleText(root) {
  const assets = join(root, 'assets');
  return existsSync(assets) ? readdirSync(assets).filter(name => name.endsWith('.js')).map(name => readFileSync(join(assets, name), 'utf8')).join('\n') : '';
}

/** Builds `source`'s portal into `out` and serves `/remote/` from the root too (the static server's fallback). */
export async function buildPortal(source, out) {
  const scratch = scratchDir('agentstoz-journeys-build-');
  try {
    source = realpathSync(source);
    mkdirSync(dirname(out), {recursive: true});
    out = join(realpathSync(dirname(out)), basename(out));
    await run([process.execPath, join(here, 'build-portal.mjs'), source, out], {cwd: source, env: isolatedBuildEnv(scratch)});
  } finally { rmSync(scratch, {recursive: true, force: true}); }
  const page = join(out, 'remote', 'index.html');
  if (!existsSync(page)) throw new Error(`the portal build has no remote/index.html (${out})`);
  cpSync(page, join(out, 'index.html'));
  return {root: out, files: 'all', bundleText: bundleText(out)};
}

/** `AGENTSTOZ_JOURNEYS_PORTAL`: an already built fixture portal of this checkout (repeated local runs); otherwise a fresh build. */
export const PREBUILT_PORTAL_ENV = 'AGENTSTOZ_JOURNEYS_PORTAL';
export async function preparePortal(prebuilt = process.env[PREBUILT_PORTAL_ENV]) {
  if (prebuilt) {
    const root = resolve(prebuilt), page = join(root, 'remote', 'index.html');
    if (!existsSync(page)) throw new Error(`${PREBUILT_PORTAL_ENV} has no remote/index.html: ${root}`);
    if (!existsSync(join(root, 'index.html'))) cpSync(page, join(root, 'index.html'));
    return {root, files: 'all', bundleText: bundleText(root)};
  }
  const out = join(buildsRoot(), `portal-${process.pid}-${Date.now()}`);
  removeOnExit(out);
  return buildPortal(REPO_ROOT, out);
}

/**
 * A ref as AGENTSTOZ_JOURNEYS_OLD_REF may name it: a hash or a plain ref name. Never one that starts with `-` (git would read
 * it as an option, e.g. `--remote=<url>`) and never `..` (a range). Anything else throws: that is a mistyped setting.
 */
export function checkOldRef(ref) {
  if (typeof ref !== 'string' || ref.startsWith('-') || ref.includes('..') || !/^[0-9a-f]{7,40}$|^[\w./-]+$/.test(ref)) throw new Error(`${OLD_REF_ENV} is not a git ref: ${ref}`);
  return ref;
}

/**
 * The old phone's portal. Without the ref the variant is blocked before this runs (its paths need the ref).
 * A ref that is not a commit here, or an old tree that does not build, is not an error of the set: the result carries
 * `failure` and no bundle, so the C-old-phone variants are blocked with that reason — inconclusive (M6-DESIGN §1.11) —
 * while every other variant of the set still runs. The scratch source tree is removed once the build is done.
 */
export async function prepareOldPortal(ref = process.env[OLD_REF_ENV]) {
  const none = failure => ({root: here, files: [], bundleText: '', ...(failure ? {failure} : {})});
  if (!ref) return none(null);
  checkOldRef(ref);
  const scratch = scratchDir('agentstoz-journeys-old-');
  const source = join(scratch, 'src-tree');
  const modules = join(source, 'node_modules');
  try {
    mkdirSync(source);
    const env = isolatedBuildEnv(join(scratch, 'env'));
    let commit;
    try { commit = (await run(['git', '-C', REPO_ROOT, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {cwd: REPO_ROOT, env})).trim(); }
    catch { return none(`${ref} is not a commit in this repository`); }
    try {
      const archive = join(scratch, 'old.tar');
      await run(['git', '-C', REPO_ROOT, 'archive', '--format=tar', '-o', archive, commit], {cwd: REPO_ROOT, env});
      await run(['tar', '-xf', archive, '-C', source], {cwd: scratch, env});
      rmSync(archive, {force: true});
      symlinkSync(join(REPO_ROOT, 'node_modules'), modules);
      const out = join(buildsRoot(), `portal-old-${commit.slice(0, 12)}-${process.pid}-${Date.now()}`);
      removeOnExit(out);
      return await buildPortal(source, out);
    } catch (error) {
      return none(`the old portal (${ref} = ${commit.slice(0, 12)}) did not build: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    }
  } finally {
    // The link first, on its own: removing the tree must never reach this checkout's node_modules.
    try { if (lstatSync(modules).isSymbolicLink()) unlinkSync(modules); } catch {}
    rmSync(scratch, {recursive: true, force: true});
  }
}
