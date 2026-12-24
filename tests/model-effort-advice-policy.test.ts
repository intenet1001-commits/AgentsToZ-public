import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeProjectMemory, upgradeProjectMemoryAgent } from '../project-memory-server';
import { MODEL_EFFORT_ADVICE_POLICY, MODEL_EFFORT_CONTROL_PROCEDURE } from '../src/modelEffortAdvicePolicy';
import { AGENT_PLANNING_POLICY } from '../src/agentPlanningPolicy';
import { hasCurrentSharedOutputStyle, sharedOutputStyleBlock } from '../src/agentOutputStyle';
import { COMPUTER_USE_EFFORT_MCP_TOOL } from '../src/computerUseEffortMcp';
import { buildStandaloneInitPrompt } from '../src/externalMemorySetupPrompts';
import { CURRENT_PROJECT_MEMORY_VERSION } from '../src/projectMemoryVersion';

test('initialization and upgrade deliver one shared recommendation policy without replacing project instructions or memories', () => {
  const root = mkdtempSync(join(tmpdir(), 'model-effort-policy-'));
  try {
    writeFileSync(join(root, 'AGENTS.md'), 'Keep my project instruction.\n');
    initializeProjectMemory({ folderPath: root, projectName: 'advice', agent: 'codex', autoBackup: false });
    const memory = readFileSync(join(root, '.agent-memory/CORE.md'), 'utf8');
    for (let repeat = 0; repeat < 2; repeat++) {
      upgradeProjectMemoryAgent({ folderPath: root });
      for (const path of ['.agents/skills/project-memory/SKILL.md', '.claude/skills/project-memory/SKILL.md']) {
        const skill = readFileSync(join(root, path), 'utf8');
        // Read on demand: the procedure once, and not a second copy of what every session already reads.
        expect(skill.split(MODEL_EFFORT_CONTROL_PROCEDURE.trimEnd())).toHaveLength(2);
        expect(skill).not.toContain(MODEL_EFFORT_ADVICE_POLICY.trimEnd());
        expect(skill).toContain(`memory-agent-version:${CURRENT_PROJECT_MEMORY_VERSION}`);
      }
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain('Keep my project instruction.');
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toContain("connected project's auto/recommend/off mode");
      expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toContain('Recommend only;\n  never auto-switch');
      for (const path of ['AGENTS.md', 'CLAUDE.md', '.agents/rules/agentstoz-output-style.md']) {
        const instructions = readFileSync(join(root, path), 'utf8');
        expect(hasCurrentSharedOutputStyle(instructions)).toBe(true);
        expect(instructions.split(AGENT_PLANNING_POLICY)).toHaveLength(2);
        expect(instructions.split(MODEL_EFFORT_ADVICE_POLICY.trimEnd())).toHaveLength(2);
        expect(instructions).not.toContain('## Effort control procedure');
      }
      expect(readFileSync(join(root, '.agent-memory/CORE.md'), 'utf8')).toBe(memory);
    }
    expect(buildStandaloneInitPrompt()).toContain(MODEL_EFFORT_ADVICE_POLICY);
    expect(buildStandaloneInitPrompt()).toContain(AGENT_PLANNING_POLICY);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toContain('Preserve manual choices and never change models');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const flat = (text: string) => text.replace(/\s+/g, ' ');
const core = flat(MODEL_EFFORT_ADVICE_POLICY), procedure = flat(MODEL_EFFORT_CONTROL_PROCEDURE);

test('every session reads the rules that decide behaviour without opening a skill', () => {
  for (const rule of [
    'in the first work update', 'Use trusted current-turn runtime metadata first', 'Label an unknown setting as unconfirmed.',
    "A prior turn or a queued change cannot establish this turn's settings.", 'Report a verified change with its old and new values, timing and any later mismatch.', 'Do this even when effort advice is off.',
    'give one short recommendation', 'Repeat it only when new evidence changes it.',
    'unresolved concurrency, privilege isolation, destructive data migration design',
    'large token counter alone is not a reason to upgrade the model',
    'Workroom, external CLI and desktop app effort modes all default to Auto ON.',
    'Off stops automatic adjustments and advice for that surface.',
    'If it returns currentTurnRuntime, use that pair even in Recommend or Off.',
    "An AI never changes its own desktop app's effort; AgentsToZ delegates to a helper Workroom",
    'tell the person that sentence once, verbatim; send no boundary meanwhile and never resend that phase',
    'Keep the model, provider, account and other sessions unless the person authorized the change.',
    'Never interrupt a native picker or active input.', 'Use no extra AI calls or polling',
    'Do not attribute success to a model without evidence.',
    // Both were procedure-only at first; blind scenarios showed agents then sent a boundary without its target and never read the pair.
    'with the app bundleId and exact conversation name', 'with the current-turn-runtime subcommand and no arguments',
    'keep working without waiting for the result', 'a pending request has not changed anything yet',
  ]) expect(core).toContain(rule);
  const status = core.indexOf('read agentstoz_use_desktop_effort status once');
  expect(status).toBeGreaterThan(-1);
  expect(core.indexOf('send its planning boundary and one boundary for each subsequent work phase')).toBeGreaterThan(status);
  expect(core).toContain('"Effort control procedure" in the project-memory skill');
});

test('the control procedure keeps every detail that left the always-read block', () => {
  for (const rule of [
    'with the current-turn-runtime subcommand and no arguments', 'includeEffortAdvice: true', 'maximum 4096 bytes',
    'workroom-effort-auto.json (v2; legacy v1 auto boolean)', 'computer-use-effort.json (v2 mode; legacy v1 enabled boolean)',
    'CLI and desktop choices are independent', "Read the execution host's setting, never another device's.",
    'a valid Computer Use grant is still required to act', 'Pass the app bundleId and the exact conversation name when known.',
    'When the person authorizes task-aware model switching', 'send automaticModel: true with the app bundleId',
    'exact visible label and native catalog ID', 'Avoid changing the model for an unknown follow-up',
    'set_workroom_effort with its binding and selection', 'A replacement Codex Workroom ID continues the same native conversation.',
    'conversationStart', 'show the previous and selected values and their appliesFrom timing',
    'Surface a confirmed change in the same conversation', 'Do not poll or inject a verification turn.',
  ]) expect(procedure).toContain(rule);
});

test('a folder without the skill still gets the desktop procedure from the tool itself', () => {
  for (const rule of ['In Auto ON send one boundary with bundleId for each work phase', 'automaticModel=true', 'Never replay',
    'Repeat personLine verbatim once', 'previous and selected values and appliesFrom']) expect(COMPUTER_USE_EFFORT_MCP_TOOL.description).toContain(rule);
});

test('the block every session reads stays small', () => {
  // 14,921 bytes on 2026-12-19, half of it this policy. It is read by every agent in every session, in the global file and
  // again in each project: move detail to a skill or a tool description instead of raising this number.
  expect(Buffer.byteLength(sharedOutputStyleBlock())).toBeLessThanOrEqual(10_000);
  expect(Buffer.byteLength(MODEL_EFFORT_ADVICE_POLICY)).toBeLessThanOrEqual(2_900);
});
