import {afterEach, describe, expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {detectHermesProjectMemoryAdapter, installHermesProjectMemoryAdapter} from '../project-memory-server';
import {existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {
  AGENTSTOZ_OUTPUT_STYLE_END,
  AGENTSTOZ_OUTPUT_STYLE_START,
  NO_SHARED_OUTPUT_STYLE_SECTIONS,
  SHARED_OUTPUT_STYLE_PROMPT,
  cutManagedBlock,
  hasCurrentSharedOutputStyle,
  sharedOutputStyleBlock,
  withSharedOutputStyle,
} from '../src/agentOutputStyle';
import {installDeviceSharedOutputStyle} from '../src/agentOutputStyleInstaller';
import {AGENT_PLANNING_POLICY} from '../src/agentPlanningPolicy';
import {installAgentsToZInvocation, removeAgentsToZInvocation} from '../src/agentstozInvocationInstaller';
import {
  AGENT_INSTRUCTIONS_CONSENT_FILE,
  AgentInstructionsError,
  agentInstructionsStatus,
  applyAgentInstructionsChoice,
  handleAgentInstructionsRequest,
  readAgentInstructionsConsent,
  syncAgentInstructions,
} from '../src/agentInstructionsConsent';
import {agentInstructionsDraftFrom, agentInstructionsNextStep, agentInstructionsStatusLine, type AgentInstructionsView} from '../src/agentInstructionsProtocol';
import {AgentInstructionsConsentView} from '../src/AgentInstructionsConsentCard';
import {createControlProfileConnections} from '../src/controlProfileConnections';
import {memoryAgentVersionMarker} from '../src/projectMemoryVersion';
import {MODEL_EFFORT_ADVICE_POLICY} from '../src/modelEffortAdvicePolicy';
import {USER_PROFILE_ADVICE_POLICY} from '../src/userProfileAdvicePolicy';
import {PROJECT_TESTER_AUTO_SETUP_POLICY} from '../src/projectTesterAutoSetupPolicy';
import {WORKTREE_LIFECYCLE_POLICY} from '../src/worktreeLifecyclePolicy';
import {MODEL_PROMPTING_DOCS_REVIEWED_AT} from '../src/modelPromptingDocs';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-agent-instructions-'));
  roots.push(root);
  const home = join(root, 'home'), appData = join(root, 'app-data'), hermesHome = join(home, '.hermes');
  mkdirSync(home);
  return {root, home, appData, hermesHome, homes: {home, hermesHome, hermesHomes: [hermesHome], existingHermesHomes: [hermesHome]}};
}
/** Every file, folder and link under a root, with the exact bytes of each file. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), key = relative(root, path), info = lstatSync(path);
      if (info.isSymbolicLink()) out[key] = `link:${readlinkSync(path)}`;
      else if (info.isDirectory()) { out[key] = 'dir'; walk(path); }
      else out[key] = readFileSync(path, 'latin1');
    }
  };
  walk(root);
  return out;
}
const read = (path: string) => readFileSync(path, 'utf8');
const INSTRUCTION_FILES = (home: string) => [join(home, '.claude', 'CLAUDE.md'), join(home, '.codex', 'AGENTS.md'), join(home, '.gemini', 'GEMINI.md'), join(home, '.gemini', 'config', 'GEMINI.md'), join(home, '.hermes', 'SOUL.md')];
/** What every sidecar start wrote before the consent existed — the owner's Macs today. */
function installLikeBefore(home: string, hermesHome: string) {
  installDeviceSharedOutputStyle({home, hermesHome});
  installAgentsToZInvocation({home, hermesHomes: [hermesHome]});
}
/** A person's own AI setup: their instructions, their own skill, agy and Hermes present. */
function personalSetup(home: string, hermesHome: string): Record<string, string> {
  const own: Record<string, string> = {
    [join(home, '.claude', 'CLAUDE.md')]: '# My Claude rules\n\nAnswer briefly.\n',
    [join(home, '.codex', 'AGENTS.md')]: '---\nname: mine\n---\nCodex: run tests first.\r\nKeep CRLF here.\r\n',
    [join(home, '.gemini', 'GEMINI.md')]: 'Gemini rule without a final newline',
    [join(home, '.gemini', 'config', 'GEMINI.md')]: '# agy\n\nUse short answers.\n',
    [join(hermesHome, 'SOUL.md')]: 'My persona\n',
    [join(home, '.claude', 'skills', 'my-own', 'SKILL.md')]: '---\nname: my-own\n---\nMine.\n',
  };
  for (const [path, text] of Object.entries(own)) { mkdirSync(join(path, '..'), {recursive: true}); writeFileSync(path, text); }
  writeFileSync(join(hermesHome, 'config.yaml'), 'model: keep-my-model\n');
  return own;
}

describe('the shared block is split without changing the owner text', () => {
  test('the planning default adds one paragraph and preserves the existing consent blocks', () => {
    const before = `${AGENTSTOZ_OUTPUT_STYLE_START}\n${memoryAgentVersionMarker()}\n${SHARED_OUTPUT_STYLE_PROMPT}\n\n${MODEL_EFFORT_ADVICE_POLICY.trimEnd()}\n\n${USER_PROFILE_ADVICE_POLICY}\n\n${PROJECT_TESTER_AUTO_SETUP_POLICY}\n\n${WORKTREE_LIFECYCLE_POLICY}\n${AGENTSTOZ_OUTPUT_STYLE_END}`;
    expect(sharedOutputStyleBlock().replace(`\n\n${AGENT_PLANNING_POLICY}`, '')).toBe(before);
    const integration = sharedOutputStyleBlock({englishTranslation: false, integration: true, promptClarity: false});
    expect(integration).not.toContain('English translation:');
    expect(integration).toContain(AGENT_PLANNING_POLICY);
    expect(integration).toContain(MODEL_EFFORT_ADVICE_POLICY.trimEnd());
    expect(integration).toContain(USER_PROFILE_ADVICE_POLICY);
    expect(integration).toContain(PROJECT_TESTER_AUTO_SETUP_POLICY);
    // 2026-11-30: the worktree lifecycle rule rides with the integration switch, never with the personal output style.
    expect(integration).toContain(WORKTREE_LIFECYCLE_POLICY);
    expect(sharedOutputStyleBlock({englishTranslation: true, integration: false, promptClarity: false})).not.toContain('Worktree lifecycle');
    expect(sharedOutputStyleBlock({englishTranslation: true, integration: false, promptClarity: false})).toBe(`${AGENTSTOZ_OUTPUT_STYLE_START}\n${memoryAgentVersionMarker()}\n${SHARED_OUTPUT_STYLE_PROMPT}\n${AGENTSTOZ_OUTPUT_STYLE_END}`);
    expect(sharedOutputStyleBlock(NO_SHARED_OUTPUT_STYLE_SECTIONS)).toBe('');
    // Project files keep the whole block: the default of every existing caller is unchanged.
    expect(hasCurrentSharedOutputStyle(withSharedOutputStyle('Project rule\n'))).toBe(true);
    expect(hasCurrentSharedOutputStyle('Project rule\n', NO_SHARED_OUTPUT_STYLE_SECTIONS)).toBe(true);
    expect(hasCurrentSharedOutputStyle(withSharedOutputStyle('x\n'), NO_SHARED_OUTPUT_STYLE_SECTIONS)).toBe(false);
  });

  test('cutting a block keeps every byte outside it and the separator its installer added', () => {
    const S = AGENTSTOZ_OUTPUT_STYLE_START, E = AGENTSTOZ_OUTPUT_STYLE_END, block = `${S}\nours\n${E}`;
    expect(cutManagedBlock(`${block}\n\nUser text\n`, S, E)).toBe('User text\n');
    expect(cutManagedBlock(`User text\n\n${block}\n`, S, E)).toBe('User text\n');
    expect(cutManagedBlock(`${block}\n`, S, E)).toBe('');
    expect(cutManagedBlock(`Above\r\n\r\n${block}\r\n\r\nBelow\r\n`, S, E)).toBe('Above\r\n\r\nBelow\r\n');
    // Text the person wrote right against the block, after it was installed, stays as written.
    expect(cutManagedBlock(`A  \n${block}\nB\t\n\n\nC`, S, E)).toBe('A  \nB\t\n\n\nC');
    expect(cutManagedBlock(`one${block}two`, S, E)).toBe('onetwo');
    // Without its end marker nobody can tell where our text stops: the file is left alone.
    expect(cutManagedBlock(`User\n${S}\nours\n`, S, E)).toBe(`User\n${S}\nours\n`);
    expect(cutManagedBlock(`a\n\n${block}\n\nb\n\n${block}\n`, S, E)).toBe('a\n\nb\n');
  });
});

describe('agent instructions are installed only with consent', () => {
  test('a fresh HOME gets nothing before a decision, and nothing is recorded', () => {
    const {home, appData, homes} = sandbox();
    mkdirSync(join(home, '.gemini', 'config'), {recursive: true});
    mkdirSync(join(home, '.hermes'), {recursive: true});
    const before = tree(home);
    const result = syncAgentInstructions(appData, homes);
    expect(result.consent).toBeNull();
    expect(result.outputStyle).toEqual([]);
    expect(result.invocation).toEqual([]);
    expect(tree(home)).toEqual(before);
    expect(existsSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);
    expect(agentInstructionsStatus(appData, homes)).toEqual({decided: false, integration: null, englishTranslation: null, promptClarity: null, source: null, installed: {integration: false, englishTranslation: false, promptClarity: false},
      modelDocs: {reviewedAt: MODEL_PROMPTING_DOCS_REVIEWED_AT, checkedAt: null, failing: [], unacknowledged: [], guidanceChanged: [], guidanceFailing: []}});
    expect(existsSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);
  });

  test('a HOME that already carries the blocks is grandfathered once and keeps every byte', () => {
    const {home, appData, hermesHome, homes} = sandbox();
    personalSetup(home, hermesHome);
    installLikeBefore(home, hermesHome);
    const before = tree(home);
    const first = syncAgentInstructions(appData, homes);
    expect(first.consent).toMatchObject({version: 1, mode: 'on', englishTranslation: 'on', source: 'grandfathered'});
    expect(first.outputStyle.every(result => !result.changed)).toBe(true);
    expect(first.invocation.every(result => !result.changed)).toBe(true);
    expect(tree(home)).toEqual(before);
    expect(readAgentInstructionsConsent(appData)).toMatchObject({mode: 'on', englishTranslation: 'on', source: 'grandfathered'});
    // The next start reads the record; the files still do not move.
    syncAgentInstructions(appData, homes);
    expect(tree(home)).toEqual(before);
    expect(agentInstructionsStatus(appData, homes).installed).toEqual({integration: true, englishTranslation: true, promptClarity: false});
  });

  test('consent installs the integration without the owner\'s translation rule unless it is switched on', () => {
    const {home, appData, hermesHome, homes} = sandbox();
    const own = personalSetup(home, hermesHome);
    const view = applyAgentInstructionsChoice(appData, homes, {integration: true, englishTranslation: false});
    expect(view).toMatchObject({decided: true, integration: 'on', englishTranslation: 'off', source: 'user', installed: {integration: true, englishTranslation: false}});
    for (const path of INSTRUCTION_FILES(home)) {
      const text = read(path);
      expect(text).toContain(MODEL_EFFORT_ADVICE_POLICY.trimEnd());
      expect(text).toContain('<!-- AgentsToZ invocation:start -->');
      expect(text).not.toContain('English translation:');
      expect(text).toContain(own[path]!.trim().split('\n').at(-1)!.trim());
    }
    for (const path of [join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md'), join(home, '.codex', 'skills', 'agentstoz', 'SKILL.md'), join(hermesHome, 'skills', 'agentstoz', 'SKILL.md')]) expect(existsSync(path)).toBe(true);
    // A restart keeps exactly this choice.
    const settled = tree(home);
    syncAgentInstructions(appData, homes);
    expect(tree(home)).toEqual(settled);

    applyAgentInstructionsChoice(appData, homes, {integration: true, englishTranslation: true});
    for (const path of INSTRUCTION_FILES(home)) expect(read(path)).toContain('English translation:');
    expect(readAgentInstructionsConsent(appData)).toMatchObject({mode: 'on', englishTranslation: 'on', source: 'user'});
  });

  test('off removes only what AgentsToZ wrote, byte for byte, and a restart after off stays off', () => {
    const {home, appData, hermesHome, homes} = sandbox();
    const own = personalSetup(home, hermesHome);
    const before = tree(home);
    applyAgentInstructionsChoice(appData, homes, {integration: true, englishTranslation: true});
    expect(tree(home)).not.toEqual(before);

    const view = handleAgentInstructionsRequest({operation: 'remove'}, {appDataDir: appData, homes: () => homes});
    expect(view).toMatchObject({decided: true, integration: 'off', englishTranslation: 'off', installed: {integration: false, englishTranslation: false}});
    // Ordinary files come back to their exact bytes.
    for (const path of [join(home, '.claude', 'CLAUDE.md'), join(home, '.gemini', 'config', 'GEMINI.md'), join(hermesHome, 'SOUL.md'), join(home, '.claude', 'skills', 'my-own', 'SKILL.md')]) expect(read(path)).toBe(own[path]!);
    // Two normalizations were the installers' own on the way in (a final newline after trimming the end,
    // a blank line under a frontmatter); every other byte, the inner CRLF included, is the person's.
    expect(read(join(home, '.gemini', 'GEMINI.md'))).toBe('Gemini rule without a final newline\n');
    expect(read(join(home, '.codex', 'AGENTS.md'))).toBe('---\nname: mine\n---\n\nCodex: run tests first.\r\nKeep CRLF here.\n');
    // Nothing of ours is left: only the empty folders that held our skills and commands.
    const after = tree(home);
    expect(Object.keys(before).filter(key => after[key] === undefined)).toEqual([]);
    const leftovers = Object.keys(after).filter(key => before[key] === undefined).sort();
    expect(leftovers).toEqual(['.claude/commands', '.codex/skills', '.gemini/config/skills', '.gemini/skills', '.hermes/skills']);
    for (const key of leftovers) expect(readdirSync(join(home, key))).toEqual([]);

    const off = tree(home);
    const restart = syncAgentInstructions(appData, homes);
    expect(restart.consent).toMatchObject({mode: 'off', englishTranslation: 'off', source: 'user'});
    expect(restart.outputStyle).toEqual([]);
    expect(restart.invocation).toEqual([]);
    expect(tree(home)).toEqual(off);
    // An earlier build writing its block again does not re-grandfather a device that decided «off».
    installLikeBefore(home, hermesHome);
    expect(syncAgentInstructions(appData, homes).consent?.mode).toBe('off');
  });

  test('a fresh install followed by remove leaves the HOME exactly as it was', () => {
    const {home, appData, hermesHome, homes} = sandbox();
    mkdirSync(join(home, '.gemini', 'config'), {recursive: true});
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), {recursive: true});
    mkdirSync(hermesHome, {recursive: true});
    writeFileSync(join(hermesHome, 'config.yaml'), 'model: x\n');
    for (const dir of ['.claude/skills', '.claude/commands', '.codex/skills', '.gemini/skills', '.gemini/config/skills', '.gemini/antigravity-cli/skills', '.hermes/skills']) mkdirSync(join(home, dir), {recursive: true});
    for (const file of INSTRUCTION_FILES(home)) writeFileSync(file, `own ${file.length}\n`);
    const before = tree(home);
    applyAgentInstructionsChoice(appData, homes, {integration: true, englishTranslation: true});
    handleAgentInstructionsRequest({operation: 'remove'}, {appDataDir: appData, homes: () => homes});
    expect(tree(home)).toEqual(before);
  });

  test('removal never follows a link or deletes a file it cannot recognise as its own', () => {
    const {root, home, hermesHome} = sandbox();
    installLikeBefore(home, hermesHome);
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'SKILL.md'), read(join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md')));
    rmSync(join(home, '.claude', 'skills', 'agentstoz'), {recursive: true});
    symlinkSync(elsewhere, join(home, '.claude', 'skills', 'agentstoz'));
    writeFileSync(join(home, '.codex', 'skills', 'agentstoz-team', 'SKILL.md'), 'my own team notes\n');
    const removed = removeAgentsToZInvocation({home, hermesHomes: [hermesHome]}).removed;
    expect(removed).not.toContain(join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md'));
    expect(read(join(elsewhere, 'SKILL.md'))).toContain('AgentsToZ conversational control');
    expect(read(join(home, '.codex', 'skills', 'agentstoz-team', 'SKILL.md'))).toBe('my own team notes\n');
    expect(read(join(home, '.claude', 'CLAUDE.md'))).not.toContain('AgentsToZ invocation');
  });

  test('requests: status by default, apply needs both switches, anything else is refused', () => {
    const {appData, homes} = sandbox();
    const context = {appDataDir: appData, homes: () => homes};
    expect(handleAgentInstructionsRequest({}, context).decided).toBe(false);
    expect(() => handleAgentInstructionsRequest({operation: 'apply', integration: true}, context)).toThrow(AgentInstructionsError);
    expect(() => handleAgentInstructionsRequest({operation: 'install'}, context)).toThrow(AgentInstructionsError);
    expect(() => handleAgentInstructionsRequest(null, context)).toThrow(AgentInstructionsError);
    expect(existsSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);
    // A damaged record reads as «not decided», which installs nothing.
    mkdirSync(appData, {recursive: true});
    writeFileSync(join(appData, AGENT_INSTRUCTIONS_CONSENT_FILE), '{"version":1,"mode":"maybe"}');
    expect(syncAgentInstructions(appData, homes).consent).toBeNull();
  });

  test('connecting an AI does not slip the skill in before consent', async () => {
    const {home, appData} = sandbox();
    const connect = (allowed: boolean) => createControlProfileConnections({home, appDataDir: appData, executable: '/fixture/agentstoz-use-mcp',
      agents: {claude: '/fixture/claude'}, run: async () => ({stdout: '', exitCode: 1}), invocationAllowed: () => allowed});
    expect((await connect(false).install('claude')).connection.state).toBe('configured');
    expect(existsSync(join(home, '.claude', 'skills', 'agentstoz'))).toBe(false);
    expect(existsSync(join(home, '.claude', 'CLAUDE.md'))).toBe(false);
    await connect(true).install('claude');
    expect(existsSync(join(home, '.claude', 'skills', 'agentstoz', 'SKILL.md'))).toBe(true);
  });
});

describe('the Hermes adapter writes the same choice into SOUL.md', () => {
  const withHermesHome = <T,>(hermesHome: string, run: () => T): T => {
    const previous = process.env.HERMES_HOME;
    process.env.HERMES_HOME = hermesHome;
    try { return run(); } finally { if (previous === undefined) delete process.env.HERMES_HOME; else process.env.HERMES_HOME = previous; }
  };

  test('status: no block is needed before consent, and the agreed copy counts as current', () => {
    const {hermesHome} = sandbox();
    mkdirSync(hermesHome, {recursive: true});
    withHermesHome(hermesHome, () => {
      expect(detectHermesProjectMemoryAdapter({outputStyle: NO_SHARED_OUTPUT_STYLE_SECTIONS}).outputStyleInstalled).toBe(true);
      expect(detectHermesProjectMemoryAdapter({}).outputStyleInstalled).toBe(false);
      const integration = {englishTranslation: false, integration: true, promptClarity: false};
      writeFileSync(join(hermesHome, 'SOUL.md'), withSharedOutputStyle('My persona\n', integration));
      expect(detectHermesProjectMemoryAdapter({outputStyle: integration}).outputStyleInstalled).toBe(true);
      expect(detectHermesProjectMemoryAdapter({}).outputStyleInstalled).toBe(false);
    });
  });

  test('install: preserve the persona and add only the selected integration after consent', () => {
    const {root, hermesHome} = sandbox();
    mkdirSync(hermesHome, {recursive: true});
    const soulPath = join(hermesHome, 'SOUL.md');
    const original = 'My Hermes persona\n';
    writeFileSync(soulPath, original);
    // The Telegram menu integration checks the installed Hermes CLI separately.
    const hermesCli = join(root, 'hermes');
    writeFileSync(hermesCli, `#!/bin/sh
case "$*" in
  'plugins enable agentstoz-memory-menu --no-allow-tool-override' | 'config set platforms.telegram.extra.command_menu.max_commands 100') exit 0 ;;
  *) exit 1 ;;
esac
`, {mode: 0o700});
    withHermesHome(hermesHome, () => {
      expect(installHermesProjectMemoryAdapter({hermesCliPath: hermesCli, outputStyle: NO_SHARED_OUTPUT_STYLE_SECTIONS}).outputStyleInstalled).toBe(true);
      expect(read(soulPath)).toBe(original);
      const status = installHermesProjectMemoryAdapter({hermesCliPath: hermesCli, outputStyle: {englishTranslation: false, integration: true, promptClarity: false}});
      expect(status.outputStyleInstalled).toBe(true);
      expect(read(soulPath)).toEndWith(original);
      expect(read(soulPath)).toContain(MODEL_EFFORT_ADVICE_POLICY.trimEnd());
      expect(read(soulPath)).not.toContain('English translation:');
    });
  });
});

describe('the consent card', () => {
  const view = (over: Partial<AgentInstructionsView>): AgentInstructionsView => ({decided: false, integration: null, englishTranslation: null, promptClarity: null, source: null, installed: {integration: false, englishTranslation: false, promptClarity: false}, modelDocs: null, ...over});

  test('before a decision: integration offered on, translation off, one button and one next step', () => {
    const undecided = view({});
    const draft = agentInstructionsDraftFrom(undecided);
    expect(draft).toEqual({integration: true, englishTranslation: false, promptClarity: false});
    const html = renderToStaticMarkup(<AgentInstructionsConsentView view={undecided} draft={draft} busy={false} error="" onChange={() => {}} onApply={() => {}}/>);
    expect(html).toContain('아직 고르지 않았어요 · AI 설정 파일에 아무것도 넣지 않았어요.');
    expect(html.match(/role="switch"/g)).toHaveLength(3);
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="아젠투지 연동"/);
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="영어 번역 먼저 보여주기"/);
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="프롬프트 자동 교정"/);
    expect(html.match(/data-testid="agent-instructions-apply"/g)).toHaveLength(1);
    expect(html).toContain(agentInstructionsNextStep(undecided, draft));
  });

  test('the status line and next step say what is on disk and what 적용 will do', () => {
    expect(agentInstructionsStatusLine(view({decided: true, integration: 'on', englishTranslation: 'on', source: 'grandfathered', installed: {integration: true, englishTranslation: true, promptClarity: false}})))
      .toBe('켜져 있어요 · 아젠투지 연동·영어 번역 먼저 (이 기기에 이미 있던 그대로)');
    expect(agentInstructionsStatusLine(view({decided: true, integration: 'off', englishTranslation: 'off'}))).toBe('꺼져 있어요 · AI 설정 파일에 아젠투지 지침이 없어요.');
    const on = view({decided: true, integration: 'on', englishTranslation: 'off', promptClarity: 'off', installed: {integration: true, englishTranslation: false, promptClarity: false}});
    expect(agentInstructionsNextStep(on, {integration: false, englishTranslation: false, promptClarity: false})).toContain('아젠투지가 넣은 부분만 지우고');
    expect(agentInstructionsNextStep(on, agentInstructionsDraftFrom(on))).toContain('새로 여는 AI 대화부터');
    const html = renderToStaticMarkup(<AgentInstructionsConsentView view={null} draft={agentInstructionsDraftFrom(null)} busy={false} error="" onChange={() => {}} onApply={() => {}}/>);
    expect(html).toContain('설치 상태를 확인하는 중이에요.');
    expect(html).toMatch(/data-testid="agent-instructions-apply"[^>]*disabled=""/);
  });
});
