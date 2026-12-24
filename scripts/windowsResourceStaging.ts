import { Glob } from 'bun';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type BundleResources = string[] | Record<string, string>;
export interface BundleResourceFile { source: string; destination: string }

const object = (value: Json): value is { [key: string]: Json } => value !== null && typeof value === 'object' && !Array.isArray(value);
// Tauri's read_from/load_config use RFC 7396: platform arrays replace base arrays.
export function mergeTauriConfig(base: Json, patch: Json): Json {
  if (!object(patch)) return structuredClone(patch);
  const result: { [key: string]: Json } = object(base) ? structuredClone(base) : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete result[key];
    else Object.defineProperty(result, key, { value: mergeTauriConfig(result[key] ?? null, value), enumerable: true, writable: true, configurable: true });
  }
  return result;
}

export function windowsBundleResources(base: Json, windows: Json): BundleResources {
  const config = mergeTauriConfig(base, windows);
  const resources = object(config) && config.bundle && object(config.bundle) ? config.bundle.resources : undefined;
  if (resources === undefined || resources === null) return [];
  if (Array.isArray(resources) ? resources.every(item => typeof item === 'string')
    : object(resources) && Object.values(resources).every(item => typeof item === 'string')) return resources as BundleResources;
  throw Error('Invalid Windows bundle.resources');
}

function relativeResource(value: string, allowEmpty = false): string {
  const path = value.replace(/\\/gu, '/');
  if (isAbsolute(value) || /^[A-Za-z]:/u.test(path) || path.startsWith('/') || path.includes('\0') || path.split('/').includes('..')) throw Error('Resource path must stay inside its root');
  const normalized = path.split('/').filter(part => part !== '' && part !== '.').join('/');
  if ((!normalized && !allowEmpty) || /[:?\[\]{}!]/u.test(normalized)) throw Error('Unsupported resource path');
  return normalized;
}

function checkedPath(root: string, path: string): Stats {
  const parts = relative(root, path).split(/[\\/]/u);
  if (parts.includes('..') || isAbsolute(relative(root, path))) throw Error('Resource escapes project root');
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (lstatSync(current).isSymbolicLink()) throw Error('Linked resource paths cannot be staged');
  }
  const resolved = relative(realpathSync(root), realpathSync(path));
  if (resolved.split(/[\\/]/u).includes('..') || isAbsolute(resolved)) throw Error('Resource resolves outside project root');
  return lstatSync(path);
}

/** Mirrors Tauri ResourcePaths for project-local files/directories and * / ** globs. */
export function windowsResourceInventory(tauriDir: string, resources: BundleResources): BundleResourceFile[] {
  const root = resolve(tauriDir), files = new Map<string, BundleResourceFile>();
  const add = (source: string, destination: string) => {
    if (!checkedPath(root, source).isFile()) throw Error('Bundle resource is not a regular file');
    const target = relativeResource(destination);
    if (target.includes('*')) throw Error('Resource destination cannot be a glob');
    const prior = files.get(target.toLowerCase());
    if (prior && prior.source.toLowerCase() !== source.toLowerCase()) throw Error('Conflicting Windows resource destination');
    files.set(target.toLowerCase(), { source, destination: target });
  };
  const entries = Array.isArray(resources) ? resources.map(source => [source, undefined] as const) : Object.entries(resources);
  for (const [entry, mapped] of entries) {
    const pattern = relativeResource(entry), destination = mapped === undefined ? undefined : relativeResource(mapped, true);
    if (pattern.includes('*')) {
      // Reject a linked fixed prefix before Glob can descend into it. Glob never follows links.
      const prefix = pattern.split('/').slice(0, pattern.split('/').findIndex(part => part.includes('*'))).join('/');
      if (prefix) checkedPath(root, join(root, prefix));
      let matched = 0;
      for (const match of new Glob(pattern).scanSync({ cwd: root, onlyFiles: false, dot: true, followSymlinks: false })) {
        const source = join(root, match), info = checkedPath(root, source);
        if (info.isDirectory()) continue;
        add(source, destination === undefined ? match : join(destination, basename(match))); matched++;
      }
      if (!matched) throw Error(`Resource glob has no files: ${entry}`);
    } else {
      const source = join(root, pattern), info = checkedPath(root, source);
      if (info.isDirectory()) {
        const walk = (directory: string) => {
          for (const child of readdirSync(directory)) {
            const path = join(directory, child), childInfo = checkedPath(root, path);
            if (childInfo.isDirectory()) walk(path);
            else add(path, destination === undefined ? relative(root, path) : join(destination, relative(source, path)));
          }
        };
        walk(source);
      } else add(source, destination ?? pattern);
    }
  }
  return [...files.values()].sort((a, b) => a.destination.localeCompare(b.destination));
}

/** Only copies into a newly owned directory; never modifies either Tauri source config. */
export function stageWindowsBundleResources(tauriDir: string, resources: BundleResources, stagingParent: string, config: { bundle?: { windows?: Json } } = {}) {
  const files = windowsResourceInventory(tauriDir, resources), parent = resolve(stagingParent);
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'portmanager-resources-')), mirror = join(directory, 'mirror');
  const dispose = () => {
    if (dirname(resolve(directory)) !== parent || !basename(directory).startsWith('portmanager-resources-')) throw Error('Invalid owned staging directory');
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    mkdirSync(mirror);
    // Map patches merge in RFC 7396: explicitly remove old source keys before adding staged ones.
    const replacement: Record<string, string | null> = Object.fromEntries(Array.isArray(resources) ? [] : Object.keys(resources).map(key => [key, null]));
    for (const file of files) {
      const target = join(mirror, file.destination), sourceKey = relative(resolve(tauriDir), target).replace(/\\/gu, '/');
      if (isAbsolute(sourceKey) || /^[A-Za-z]:/u.test(sourceKey)) throw Error('Windows resource staging must use the project volume');
      checkedPath(resolve(tauriDir), file.source);
      mkdirSync(dirname(target), { recursive: true }); copyFileSync(file.source, target);
      replacement[sourceKey] = file.destination;
    }
    const configPath = join(directory, 'tauri-staging.json');
    writeFileSync(configPath, JSON.stringify({ bundle: { ...config.bundle, resources: replacement } }), { flag: 'wx' });
    return { directory, mirror, configPath, files, dispose };
  } catch (error) { dispose(); throw error; }
}
