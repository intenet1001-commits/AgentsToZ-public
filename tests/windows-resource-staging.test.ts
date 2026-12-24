import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { mergeTauriConfig, stageWindowsBundleResources, windowsBundleResources, windowsResourceInventory } from '../scripts/windowsResourceStaging';

const base = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
const windows = JSON.parse(readFileSync(new URL('../src-tauri/tauri.windows.conf.json', import.meta.url), 'utf8'));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-resource-test-')), tauri = join(root, 'project', 'src-tauri'), staging = join(root, 'staging');
  mkdirSync(tauri, { recursive: true });
  const add = (name: string, content = name) => { const path = join(tauri, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); return path; };
  return { root, tauri, staging, add, clean: () => rmSync(root, { recursive: true, force: true }) };
}
function listedFiles(directory: string): string[] {
  const walk = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(path, entry.name)) : [relative(directory, join(path, entry.name)).replace(/\\/gu, '/')]);
  return walk(directory).sort();
}

describe('Windows final resource manifest and isolated staging', () => {
  test('Windows arrays replace base arrays; object merge and deletion match RFC7396', () => {
    expect(windowsBundleResources(base, windows)).toEqual(windows.bundle.resources);
    expect(windowsBundleResources({ bundle: { resources: ['base-only'] } }, { bundle: { resources: ['windows-only'] } })).toEqual(['windows-only']);
    expect(windowsBundleResources({ bundle: { resources: { one: 'a', two: 'b' } } }, { bundle: { resources: { one: null, three: 'c' } } })).toEqual({ two: 'b', three: 'c' });
    expect(windowsBundleResources(base, { bundle: null })).toEqual([]);
  });

  test('all actual Windows manifest entries retain their complete paths and bytes after the final --config override', () => {
    const f = fixture();
    try {
      const names = ['agentstoz-api-sidecar.exe', 'agentstoz-api-sidecar-control-link.node', 'agentstoz-api-sidecar-control-link.LICENSE',
        'agentstoz-agent-runtime-guard.exe', 'agentstoz-community-authority.exe', 'agentstoz-windows-contain.exe', 'agentstoz-use-mcp.exe', 'agentstoz-kmsg.exe',
        'windows-process-supervisor.ps1', 'pty-runtime/conpty.node', 'pty-runtime/nested/winpty-agent.exe', 'templates/hello/template.txt', 'templates/.hidden'];
      names.forEach(name => f.add(`resources/${name}`));
      f.add('unlisted.txt');
      const resources = windowsBundleResources(base, windows), before = JSON.stringify({ base, windows });
      const signCommand = { cmd: 'C:\\SDK tools\\SignTool.exe', args: ['sign', '%1'] };
      const stage = stageWindowsBundleResources(f.tauri, resources, f.staging, { bundle: { windows: { signCommand } } });
      try {
        const expected = names.map(name => `resources/${name}`).sort();
        expect(listedFiles(stage.mirror)).toEqual(expected);
        expect(stage.files.map(file => file.destination).sort()).toEqual(expected);
        const override = JSON.parse(readFileSync(stage.configPath, 'utf8'));
        expect(override.bundle.windows.signCommand).toEqual(signCommand);
        const finalResources = windowsBundleResources(mergeTauriConfig(base, windows), override);
        expect(Array.isArray(finalResources)).toBe(false);
        expect(Object.values(finalResources).sort()).toEqual(expected);
        for (const [source, target] of Object.entries(finalResources)) {
          expect(source.startsWith('../')).toBe(true);
          expect(readFileSync(resolve(f.tauri, source), 'utf8')).toBe(target);
        }
        expect(JSON.stringify({ base, windows })).toBe(before);
      } finally { stage.dispose(); }
      expect(readdirSync(f.staging)).toEqual([]);
      expect(existsSync(join(f.tauri, 'resources/agentstoz-api-sidecar-control-link.node'))).toBe(true);
    } finally { f.clean(); }
  });

  test('map files keep exact targets, directories keep descendants, and map globs flatten names like Tauri', () => {
    const f = fixture();
    try {
      f.add('resources/a.txt'); f.add('resources/tree/nested/b.txt'); f.add('docs/nested/c.md');
      const resources = { 'resources/a.txt': 'renamed.txt', 'resources/tree/': 'trees/', 'docs/**/*.md': 'website/' };
      const stage = stageWindowsBundleResources(f.tauri, resources, f.staging);
      try {
        expect(listedFiles(stage.mirror)).toEqual(['renamed.txt', 'trees/nested/b.txt', 'website/c.md']);
        const override = JSON.parse(readFileSync(stage.configPath, 'utf8'));
        const merged = windowsBundleResources({ bundle: { resources } }, override);
        expect(Object.keys(merged).every(source => source.startsWith('../'))).toBe(true);
        expect(Object.values(merged).sort()).toEqual(['renamed.txt', 'trees/nested/b.txt', 'website/c.md']);
        expect(Object.keys(merged)).toHaveLength(3);
      } finally { stage.dispose(); }
    } finally { f.clean(); }
  });

  test.each(['../outside/*', '/absolute/*', 'C:/absolute/*', 'resources/../../outside', 'resources/[ab]*'])('rejects unsafe or unsupported source %s', source => {
    const f = fixture();
    try { expect(() => stageWindowsBundleResources(f.tauri, [source], f.staging)).toThrow(); expect(existsSync(f.staging)).toBe(false); }
    finally { f.clean(); }
  });

  test('missing globs, escaping targets and flattened Windows name collisions fail without staging partial output', () => {
    const f = fixture();
    try {
      f.add('resources/a/same.txt'); f.add('resources/b/same.txt');
      expect(() => windowsResourceInventory(f.tauri, ['resources/missing*'])).toThrow('no files');
      expect(() => windowsResourceInventory(f.tauri, { 'resources/a/': '../escape' })).toThrow('inside its root');
      expect(() => stageWindowsBundleResources(f.tauri, { 'resources/**/*.txt': 'flat/' }, f.staging)).toThrow('Conflicting');
      expect(existsSync(f.staging)).toBe(false);
    } finally { f.clean(); }
  });

  test('directory junctions/symlinks are rejected before walking project resources', () => {
    const f = fixture();
    try {
      const outside = join(f.root, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'secret.txt'), 'must not copy');
      symlinkSync(outside, join(f.tauri, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      expect(() => stageWindowsBundleResources(f.tauri, ['linked/'], f.staging)).toThrow('Linked');
      expect(() => stageWindowsBundleResources(f.tauri, ['linked/**/*'], f.staging)).toThrow('Linked');
      expect(existsSync(f.staging)).toBe(false);
    } finally { f.clean(); }
  });

  test('copy failure removes only the newly owned staging directory and preserves source and sibling files', () => {
    const f = fixture();
    try {
      f.add('first.txt'); f.add('second.txt'); mkdirSync(f.staging); writeFileSync(join(f.staging, 'unrelated.txt'), 'keep');
      // A destination cannot be both a file and the parent of another file.
      expect(() => stageWindowsBundleResources(f.tauri, { 'first.txt': 'target', 'second.txt': 'target/child' }, f.staging)).toThrow();
      expect(readdirSync(f.staging)).toEqual(['unrelated.txt']);
      expect(readFileSync(join(f.staging, 'unrelated.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(f.tauri, 'first.txt'), 'utf8')).toBe('first.txt');
    } finally { f.clean(); }
  });
});
