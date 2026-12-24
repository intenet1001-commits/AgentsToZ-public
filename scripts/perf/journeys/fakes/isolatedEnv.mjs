/**
 * Journey scoring (M6-DESIGN §3.4) — the environment every child process of a desktop journey gets: HOME, TMPDIR and
 * XDG_* inside a fresh mkdtemp, a fixed PATH, and nothing inherited except the names listed here. A child never sees the
 * real home, app data, CLI configs or the login keychain path through its environment.
 */
import {mkdirSync, mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {forbiddenHits, isolationRoots} from '../isolation.ts';

export const ISOLATED_DIRS = Object.freeze({HOME: 'home', TMPDIR: 'tmp', XDG_CONFIG_HOME: 'config', XDG_CACHE_HOME: 'cache', XDG_DATA_HOME: 'data', XDG_STATE_HOME: 'state'});
const BASE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/**
 * The environment for a child under `base` (created when missing). The child is spawned by absolute path, so PATH is
 * only the system directories; `extra` adds named values (never a HOME-like key — those are always the isolated ones).
 */
export function isolatedChildEnv(base, {extra = {}} = {}) {
  const env = {PATH: BASE_PATH, LANG: 'en_US.UTF-8'};
  for (const [key, value] of Object.entries(extra)) {
    if (key in ISOLATED_DIRS || key === 'PATH') throw new Error(`isolatedChildEnv: ${key} cannot be overridden`);
    env[key] = String(value);
  }
  for (const [key, name] of Object.entries(ISOLATED_DIRS)) {
    const dir = join(base, name);
    mkdirSync(dir, {recursive: true});
    env[key] = key === 'TMPDIR' ? `${dir}/` : dir;
  }
  return env;
}

/** A fresh mkdtemp base for one child (outside the repo, under the runner's TMPDIR). */
export function freshIsolationBase(prefix = 'agentstoz-journeys-child-') {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

/** True when no value of `env` points into `home` (the real home) — a cheap self-check before spawning. */
export function envAvoidsHome(env, home) {
  const root = home.endsWith('/') ? home : `${home}/`;
  return Object.values(env).every(value => typeof value !== 'string' || (value !== home && !value.split(':').some(part => part === home || part.startsWith(root))));
}

/**
 * The check before any harness child is spawned (fail closed): the binary is an absolute path that, links followed, lies
 * under none of the protected roots (app data, ~/.claude, ~/.codex, ~/.gemini, ~/.hermes, the login keychain), and no
 * environment value points into the real home. Throws with the reason; returns the resolved binary.
 * @param {string} binary
 * @param {Record<string, string>} env
 * @param {string} home
 * @param {{resolve?: (path: string) => string}} [options] `resolve` follows links (realpathSync; injected by tests)
 * @returns {string}
 */
export function assertChildLaunchIsolated(binary, env, home, {resolve = realpathSync} = {}) {
  if (typeof binary !== 'string' || !isAbsolute(binary)) throw new Error(`child launch refused: the binary must be an absolute path (${binary})`);
  let real;
  try { real = resolve(binary); } catch (error) { throw new Error(`child launch refused: cannot resolve ${binary} (${error?.code ?? error})`); }
  const roots = Object.values(isolationRoots(home));
  const hits = forbiddenHits([binary, real], roots);
  if (hits.length) throw new Error(`child launch refused: ${binary} resolves into a protected folder (${real})`);
  if (!envAvoidsHome(env, home)) throw new Error('child launch refused: an environment value points into the real home');
  return real;
}
