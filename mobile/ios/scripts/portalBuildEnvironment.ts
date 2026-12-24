import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {vocLogEndpoint} from '../../../src/diagnosticLogBundle';

/**
 * The iPhone app's bundled portal carries no build-time setting of whoever built it (2026-11-15). The app injects the
 * person's own Supabase project at runtime (src/portalRuntimeConfig.ts), so one public build serves every person.
 *
 * Bun loads the build root's `.env*` into process.env, and Vite reads the same files again for anything not in it, so a
 * build from a checkout with the owner's `.env` would bake every statically read VITE_* key into the app. The build
 * therefore inherits no VITE_* and sets every key a local env file names to an empty string (a process value wins over
 * Vite's env files). Afterwards it refuses an output that still contains any of the builder's values, so a new static
 * read cannot slip in unnoticed.
 */

/** Vite and Bun load these from the build root; `.env.example` is documentation and is never loaded. */
export function localPortalEnvFiles(root: string): {path: string; text: string}[] {
  return readdirSync(root).filter(name => name.startsWith('.env') && name !== '.env.example').sort()
    .map(name => join(root, name)).filter(path => lstatSync(path).isFile())
    .map(path => ({path, text: readFileSync(path, 'utf8')}));
}

/** Always empty in the bundled portal, whether or not anything sets them. */
const RUNTIME_ONLY = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_PORTAL_URL', 'VITE_REPO_URL', 'VITE_ONBOARDING_GUIDE_URL'];
const VITE_LINE = /^[ \t]*(?:export[ \t]+)?(VITE_[A-Za-z0-9_]*)[ \t]*[=:](.*)$/gmu;

/** dotenv: a quoted value is taken whole, an unquoted one ends at `#`. */
function dotenvValue(raw: string): string {
  const value = raw.trim(), quoted = /^(['"`])(.*?)\1/u.exec(value);
  return quoted ? quoted[2]! : value.split('#')[0]!.trim();
}

/** Each VITE_* setting the build could see, with where it came from. Empty values bake nothing and are left out. */
export function builderPortalSettings(inherited: Readonly<Record<string, string | undefined>>,
                                      files: readonly {path: string; text: string}[]): {key: string; value: string; from: string}[] {
  const found: {key: string; value: string; from: string}[] = [];
  for (const key of Object.keys(inherited).sort()) {
    const value = inherited[key];
    if (key.startsWith('VITE_') && value) found.push({key, value, from: 'environment'});
  }
  for (const file of files) {
    for (const [, key, raw] of file.text.matchAll(VITE_LINE)) {
      const value = dotenvValue(raw!);
      if (value) found.push({key: key!, value, from: file.path});
    }
  }
  return found;
}

/** Only an explicitly configured public developer receiver is shared with the official web portal. */
export function nativeDeveloperVocEndpoint(env: Readonly<Record<string, string | undefined>>): string | null {
  const candidate = env.AGENTSTOZ_VOC_ENDPOINT?.trim();
  if (!candidate || !vocLogEndpoint(candidate)) return null;
  return new URL(candidate).origin + '/functions/v1/submit-voc';
}

/** An explicit developer receiver may coincide with a public VITE_VOC_ENDPOINT. Other owner values stay forbidden. */
export function unintendedBundledPortalSettings(inherited: Readonly<Record<string, string | undefined>>,
                                                files: readonly {path: string; text: string}[]) {
  const publicReceiver = vocLogEndpoint(nativeDeveloperVocEndpoint(inherited));
  return builderPortalSettings(inherited, files).filter(({key, value}) =>
    key !== 'VITE_VOC_ENDPOINT' || !publicReceiver || vocLogEndpoint(value) !== publicReceiver);
}

/** The bundled portal's Vite environment: everything but VITE_* is inherited; each known or named VITE_* key is empty. */
export function portalBuildEnvironment(inherited: Readonly<Record<string, string | undefined>>,
                                       files: readonly {path: string; text: string}[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(inherited)) if (!key.startsWith('VITE_') && value !== undefined) env[key] = value;
  const named = new Set(RUNTIME_ONLY);
  for (const file of files) for (const [, key] of file.text.matchAll(VITE_LINE)) named.add(key!);
  for (const key of named) env[key] = '';
  return env;
}

/** Shorter values (a flag, a port) are not distinctive enough to search for. */
export const BAKED_VALUE_MIN_LENGTH = 8;

/**
 * `KEY in relative/path` for every built file that still contains one of the builder's values. Never the value itself:
 * this goes into a build log. Symbolic links are not followed.
 */
export function bakedPortalValues(outDir: string, settings: readonly {key: string; value: string}[]): string[] {
  const needles = settings.filter(s => s.value.length >= BAKED_VALUE_MIN_LENGTH).map(s => ({key: s.key, bytes: Buffer.from(s.value)}));
  if (!needles.length) return [];
  const found = new Set<string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) {
        const bytes = readFileSync(path);
        for (const needle of needles) if (bytes.includes(needle.bytes)) found.add(`${needle.key} in ${relative(outDir, path)}`);
      }
    }
  };
  walk(outDir);
  return [...found].sort();
}
