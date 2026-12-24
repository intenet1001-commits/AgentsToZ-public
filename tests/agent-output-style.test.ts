import { expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGENTSTOZ_OUTPUT_STYLE_END,
  AGENTSTOZ_OUTPUT_STYLE_START,
  hasCurrentSharedOutputStyle,
  SHARED_OUTPUT_STYLE_PROMPT,
  withSharedOutputStyle,
} from '../src/agentOutputStyle';
import { installDeviceSharedOutputStyle } from '../src/agentOutputStyleInstaller';
import { MODEL_EFFORT_ADVICE_POLICY } from '../src/modelEffortAdvicePolicy';
import { AGENT_PLANNING_POLICY } from '../src/agentPlanningPolicy';

test('shared output prompt carries the exact cross-agent language contract', () => {
  expect(SHARED_OUTPUT_STYLE_PROMPT).toContain('English translation:');
  expect(SHARED_OUTPUT_STYLE_PROMPT).toContain("Write the actual response in the user's language");
  expect(SHARED_OUTPUT_STYLE_PROMPT).toContain('Do not translate code, file paths, URLs, proper nouns, or quoted text');
});

test('managed output block preserves user instructions and updates idempotently', () => {
  const original = '# User-owned instructions\n\nKeep this text.\n';
  const once = withSharedOutputStyle(original);
  const twice = withSharedOutputStyle(once);

  expect(once).toContain(original.trim());
  expect(once.match(new RegExp(AGENTSTOZ_OUTPUT_STYLE_START, 'g'))).toHaveLength(1);
  expect(once.match(new RegExp(AGENTSTOZ_OUTPUT_STYLE_END, 'g'))).toHaveLength(1);
  expect(twice).toBe(once);
  expect(hasCurrentSharedOutputStyle(once)).toBe(true);
});

test('managed output block replaces an older generated copy without duplication', () => {
  const old = `${AGENTSTOZ_OUTPUT_STYLE_START}\nold rule\n${AGENTSTOZ_OUTPUT_STYLE_END}\n\nUser text\n`;
  const updated = withSharedOutputStyle(old);

  expect(updated).not.toContain('old rule');
  expect(updated).toContain('User text');
  expect(updated.match(new RegExp(AGENTSTOZ_OUTPUT_STYLE_START, 'g'))).toHaveLength(1);
});

test('managed output block keeps YAML frontmatter as the first document section', () => {
  const original = '---\ndescription: Claude project rules\nalwaysApply: true\n---\n\n# Existing rules\n';
  const updated = withSharedOutputStyle(original);

  expect(updated.startsWith('---\ndescription: Claude project rules')).toBe(true);
  expect(updated.indexOf(AGENTSTOZ_OUTPUT_STYLE_START)).toBeGreaterThan(updated.indexOf('\n---', 4));
  expect(updated).toContain('# Existing rules');
  expect(withSharedOutputStyle(updated)).toBe(updated);
});

test('device installer writes every supported global surface and preserves existing text', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-output-style-'));
  const hermesHome = join(root, '.hermes');
  try {
    const claudePath = join(root, '.claude', 'CLAUDE.md');
    const first = installDeviceSharedOutputStyle({ home: root, hermesHome });
    expect(first.map(result => result.target)).toEqual(['claude', 'codex', 'antigravity', 'hermes']);
    expect(first.every(result => result.changed)).toBe(true);
    for (const result of first) {
      expect(readFileSync(result.path, 'utf8').split(MODEL_EFFORT_ADVICE_POLICY.trimEnd())).toHaveLength(2);
      const instructions=readFileSync(result.path,'utf8');
      expect(instructions.split(AGENT_PLANNING_POLICY)).toHaveLength(2);
      expect(instructions).toContain('then the configured persona set');
      expect(instructions).toContain('No separate');
      expect(instructions).toContain('personas propose');
      expect(instructions).toContain("already-active agent's context");
    }

    writeFileSync(claudePath, `${readFileSync(claudePath, 'utf8')}\nUser-owned Claude rule.\n`);
    const second = installDeviceSharedOutputStyle({ home: root, hermesHome });
    expect(readFileSync(claudePath, 'utf8')).toContain('User-owned Claude rule.');
    expect(readFileSync(join(root, '.codex', 'AGENTS.md'), 'utf8')).toContain('English translation:');
    expect(readFileSync(join(root, '.gemini', 'GEMINI.md'), 'utf8')).toContain('English translation:');
    expect(readFileSync(join(hermesHome, 'SOUL.md'), 'utf8')).toContain('English translation:');
    expect(second.find(result => result.target === 'claude')?.changed).toBe(false);
    expect(second.every(result => !result.changed)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Review L5 (2026-09-29): agy (Antigravity CLI) reads always-on global rules from its customization root
// ~/.gemini/config/ (rules/ or a standalone GEMINI.md there), not from ~/.gemini/GEMINI.md.
test('agy gets the block in ~/.gemini/config/GEMINI.md only when its config folder exists, keeping user rules', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-output-style-agy-'));
  try {
    const without = installDeviceSharedOutputStyle({ home: root });
    expect(without.map(result => result.target)).toEqual(['claude', 'codex', 'antigravity']);
    expect(existsSync(join(root, '.gemini', 'config'))).toBe(false);

    const rules = join(root, '.gemini', 'config', 'GEMINI.md');
    mkdirSync(join(root, '.gemini', 'config'), { recursive: true });
    writeFileSync(rules, '# My agy rules\n\nKeep answers short.\n');
    const withAgy = installDeviceSharedOutputStyle({ home: root });
    const agy = withAgy.find(result => result.target === 'agy')!;
    expect(agy).toEqual({ target: 'agy', path: rules, changed: true });
    const text = readFileSync(rules, 'utf8');
    expect(text).toContain('# My agy rules');
    expect(text).toContain('Keep answers short.');
    expect(text).toContain('English translation:');
    expect(text.match(new RegExp(AGENTSTOZ_OUTPUT_STYLE_START, 'g'))).toHaveLength(1);
    expect(installDeviceSharedOutputStyle({ home: root }).every(result => !result.changed)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('device installer updates a symlink target without replacing the link', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-output-style-link-'));
  try {
    const target = join(root, 'shared-codex.md');
    const link = join(root, '.codex', 'AGENTS.md');
    writeFileSync(target, 'Shared user rule.\n');
    installDeviceSharedOutputStyle({ home: root });
    rmSync(link);
    symlinkSync(target, link);

    installDeviceSharedOutputStyle({ home: root });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(link, 'utf8')).toContain('English translation:');
    expect(readFileSync(link, 'utf8')).toContain('Shared user rule.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('all supported global adapters receive projectless profile recall and conversational confirmation policy',()=>{const block=withSharedOutputStyle('Existing user instruction');expect(block).toContain('Confirmed personal preferences');expect(block).toContain('omit portId for global-only rules');expect(block).toContain('This-session exceptions never overwrite');expect(block).toContain('community sharing is not available');expect(block).toContain('Existing user instruction');});
