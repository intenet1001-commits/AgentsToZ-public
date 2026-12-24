import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ALL_SHARED_OUTPUT_STYLE_SECTIONS,
  NO_SHARED_OUTPUT_STYLE_SECTIONS,
  sharedOutputStyleSectionsIn,
  withSharedOutputStyle,
  type SharedOutputStyleSections,
} from './agentOutputStyle';

export type DeviceOutputStyleTarget = 'claude' | 'codex' | 'antigravity' | 'agy' | 'hermes';

/**
 * agy (Antigravity CLI) keeps its global customizations in ~/.gemini/config/; its bundled docs name
 * `rules/` or a standalone `GEMINI.md` there as always-on global rules. ~/.gemini/GEMINI.md is not
 * one of them. The folder is agy's own: when it is absent agy is not installed, and creating it
 * here would make an absent agy look installed.
 */
export function agyGlobalConfigDir(home: string): string | null {
  const path = join(home, '.gemini', 'config');
  try { return statSync(path).isDirectory() ? path : null; } catch { return null; }
}

export interface DeviceOutputStyleInstallResult {
  target: DeviceOutputStyleTarget;
  path: string;
  changed: boolean;
}

/**
 * Install the same machine-wide response contract into each supported agent's
 * official global instruction surface. Hermes is conditional because creating
 * ~/.hermes by itself would make an absent CLI look partially installed.
 */
export function installDeviceSharedOutputStyle(input: {
  home: string;
  hermesHome?: string | null;
  /** What the person agreed to (src/agentInstructionsConsent.ts); none removes the block. Default: everything. */
  sections?: SharedOutputStyleSections;
}): DeviceOutputStyleInstallResult[] {
  const sections = input.sections ?? ALL_SHARED_OUTPUT_STYLE_SECTIONS;
  return deviceOutputStyleTargets(input.home, input.hermesHome ? [input.hermesHome] : []).map(([target, path]) => {
    const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const next = withSharedOutputStyle(existing, sections);
    if (next !== existing) atomicWritePreservingSymlink(path, next);
    return { target, path, changed: next !== existing };
  });
}

/**
 * Bring only the blocks that already exist to `sections`; no file or folder is created. With no section
 * this is the undo: only the AgentsToZ shared-output-style block is cut out, every byte outside it kept.
 * Hermes homes are looked at whether or not the CLI is still there.
 */
export function reshapeDeviceSharedOutputStyle(input: {
  home: string;
  hermesHomes?: readonly string[];
  sections: SharedOutputStyleSections;
}): DeviceOutputStyleInstallResult[] {
  return deviceOutputStyleTargets(input.home, input.hermesHomes ?? []).map(([target, path]) => {
    const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const next = sharedOutputStyleSectionsIn(existing) ? withSharedOutputStyle(existing, input.sections) : existing;
    if (next !== existing) atomicWritePreservingSymlink(path, next);
    return { target, path, changed: next !== existing };
  });
}

export function removeDeviceSharedOutputStyle(input: { home: string; hermesHomes?: readonly string[] }): DeviceOutputStyleInstallResult[] {
  return reshapeDeviceSharedOutputStyle({ ...input, sections: NO_SHARED_OUTPUT_STYLE_SECTIONS });
}

/** Which sections any global file holds now (status for the consent card; no write). */
export function deviceSharedOutputStyleSections(input: { home: string; hermesHomes?: readonly string[] }): SharedOutputStyleSections {
  const found = { ...NO_SHARED_OUTPUT_STYLE_SECTIONS };
  for (const [, path] of deviceOutputStyleTargets(input.home, input.hermesHomes ?? [])) {
    let sections: SharedOutputStyleSections | null = null;
    try { sections = sharedOutputStyleSectionsIn(readFileSync(path, 'utf8')); } catch {}
    found.englishTranslation ||= !!sections?.englishTranslation;
    found.integration ||= !!sections?.integration;
    found.promptClarity ||= !!sections?.promptClarity;
  }
  return found;
}

function deviceOutputStyleTargets(home: string, hermesHomes: readonly string[]): Array<[DeviceOutputStyleTarget, string]> {
  const targets: Array<[DeviceOutputStyleTarget, string]> = [
    ['claude', join(home, '.claude', 'CLAUDE.md')],
    ['codex', join(home, '.codex', 'AGENTS.md')],
    ['antigravity', join(home, '.gemini', 'GEMINI.md')],
  ];
  const agyConfig = agyGlobalConfigDir(home);
  if (agyConfig) targets.push(['agy', join(agyConfig, 'GEMINI.md')]);
  for (const hermesHome of new Set(hermesHomes)) targets.push(['hermes', join(hermesHome, 'SOUL.md')]);
  return targets;
}

function atomicWritePreservingSymlink(path: string, content: string): void {
  const destination = existsSync(path) && lstatSync(path).isSymbolicLink()
    ? realpathSync(path)
    : path;
  mkdirSync(dirname(destination), { recursive: true });
  const temp = `${destination}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, destination);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}
