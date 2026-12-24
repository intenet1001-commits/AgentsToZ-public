import {afterEach, describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyAgentInstructionsChoice, syncAgentInstructions} from '../src/agentInstructionsConsent';
import {installAgentsToZInvocation, removeAgentsToZInvocation} from '../src/agentstozInvocationInstaller';
import {AZ_BROWSER_GUIDE_END, AZ_BROWSER_GUIDE_TOOL_NAME} from '../src/azBrowserGuide';
import {
  AZ_BROWSER_SKILL,
  AZ_BROWSER_SKILL_FILES,
  AZ_BROWSER_SKILL_MARKER,
  AZ_BROWSER_SKILL_NAME,
  AZ_BROWSER_SKILL_TROUBLESHOOTING,
  AZ_BROWSER_SKILL_VERSION,
} from '../src/azBrowserSkill';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });

/** A disposable person: a temp HOME with a Hermes home and their own notes. Never the real home. */
function person(options: {agy?: boolean} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'az-browser-skill-'));
  roots.push(root);
  const home = join(root, 'home'), appData = join(root, 'app-data'), hermesHome = join(home, '.hermes');
  mkdirSync(home, {recursive: true});
  if (options.agy) mkdirSync(join(home, '.gemini', 'config'), {recursive: true});
  return {root, home, appData, hermesHome, homes: {home, hermesHome, hermesHomes: [hermesHome]}};
}
const skillDirs = (p: {home: string; hermesHome: string}) => [
  join(p.home, '.claude', 'skills'), join(p.home, '.codex', 'skills'), join(p.home, '.gemini', 'skills'), join(p.hermesHome, 'skills'),
];
/** Every file under a folder, relative, sorted. */
function tree(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry =>
    entry.isDirectory() ? tree(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]).sort();
}

describe('agentstoz-browser skill: text', () => {
  test('is a short bootstrap that sends the agent to the version-matched guide instead of embedding it', () => {
    expect(AZ_BROWSER_SKILL.startsWith(`---\nname: ${AZ_BROWSER_SKILL_NAME}\ndescription: "`)).toBe(true);
    expect(AZ_BROWSER_SKILL).toContain(AZ_BROWSER_GUIDE_TOOL_NAME);
    expect(AZ_BROWSER_SKILL).toContain(AZ_BROWSER_GUIDE_END);
    expect(AZ_BROWSER_SKILL).toContain('truncated');
    // The description is what an agent matches on: the tool, the handoff block and the product's names.
    const description = /\ndescription: "([^"\n]+)"\n/.exec(AZ_BROWSER_SKILL)![1]!;
    for (const word of ['agentstoz_use_workroom_browser', '[Workroom browser access', 'AZ browser', '아젠투지 브라우저', 'Not for other browsers']) expect(description).toContain(word);
    expect(description.length).toBeLessThanOrEqual(1024);
    // No operation manual in the skill: that is the guide's job, so the two cannot disagree.
    expect(AZ_BROWSER_SKILL.length).toBeLessThan(3500);
    for (const operation of ['operation=', 'observationId', 'requestId', 'switch-tab']) expect(AZ_BROWSER_SKILL).not.toContain(operation);
    expect(AZ_BROWSER_SKILL).toContain('references/troubleshooting.md');
    expect(AZ_BROWSER_SKILL_FILES.map(([path]) => path)).toEqual(['SKILL.md', 'references/troubleshooting.md']);
    for (const [, content] of AZ_BROWSER_SKILL_FILES) {
      expect(content).toContain(AZ_BROWSER_SKILL_MARKER);
      expect(content).toContain(`skill-version:${AZ_BROWSER_SKILL_VERSION} -->`);
    }
    expect(AZ_BROWSER_SKILL_TROUBLESHOOTING).toContain('fixed when its session starts');
  });
});

describe('agentstoz-browser skill: consent', () => {
  test('before a decision nothing is written anywhere', () => {
    const p = person({agy: true});
    const result = syncAgentInstructions(p.appData, p.homes);
    expect(result.consent).toBeNull();
    expect(tree(p.home)).toEqual([]);
    expect(existsSync(p.appData)).toBe(false);
  });

  test('a decided «off» writes nothing, and a restart keeps it that way', () => {
    const p = person({agy: true});
    applyAgentInstructionsChoice(p.appData, p.homes, {integration: false, englishTranslation: false});
    syncAgentInstructions(p.appData, p.homes);
    expect(tree(p.home)).toEqual([]);
  });

  test('on installs both marked files for every agent; off removes them and leaves every other byte', () => {
    const p = person({agy: true});
    // The person's own things, next to where ours will go.
    const ownSkill = join(p.home, '.claude', 'skills', 'my-notes', 'SKILL.md');
    mkdirSync(join(p.home, '.claude', 'skills', 'my-notes'), {recursive: true});
    writeFileSync(ownSkill, '---\nname: my-notes\n---\nmine\n');
    mkdirSync(join(p.home, '.codex'), {recursive: true});
    writeFileSync(join(p.home, '.codex', 'AGENTS.md'), '# My rules\n\nKeep this.\n');
    const before = tree(p.home);

    applyAgentInstructionsChoice(p.appData, p.homes, {integration: true, englishTranslation: false});
    for (const dir of [...skillDirs(p), join(p.home, '.gemini', 'config', 'skills')]) {
      expect(readFileSync(join(dir, AZ_BROWSER_SKILL_NAME, 'SKILL.md'), 'utf8')).toBe(AZ_BROWSER_SKILL);
      expect(readFileSync(join(dir, AZ_BROWSER_SKILL_NAME, 'references', 'troubleshooting.md'), 'utf8')).toBe(AZ_BROWSER_SKILL_TROUBLESHOOTING);
      expect(tree(join(dir, AZ_BROWSER_SKILL_NAME))).toEqual(['SKILL.md', 'references/troubleshooting.md']);
    }
    // A sidecar restart is idempotent.
    expect(syncAgentInstructions(p.appData, p.homes).invocation.every(result => !result.changed)).toBe(true);

    applyAgentInstructionsChoice(p.appData, p.homes, {integration: false, englishTranslation: false});
    for (const dir of [...skillDirs(p), join(p.home, '.gemini', 'config', 'skills')]) expect(existsSync(join(dir, AZ_BROWSER_SKILL_NAME))).toBe(false);
    expect(readFileSync(ownSkill, 'utf8')).toBe('---\nname: my-notes\n---\nmine\n');
    expect(readFileSync(join(p.home, '.codex', 'AGENTS.md'), 'utf8')).toBe('# My rules\n\nKeep this.\n');
    // Nothing of ours is left. (The instruction files the integration created stay as empty files — the block
    // installer's behaviour, not the skill's; no skill file or folder content remains.)
    const left = () => tree(p.home).filter(path => !before.includes(path));
    expect(left().filter(path => path.includes('skills/') || path.includes('commands/'))).toEqual([]);
    for (const path of left()) expect(readFileSync(join(p.home, path), 'utf8').trim()).toBe('');
    // Off stays off across a restart.
    const afterOff = left();
    syncAgentInstructions(p.appData, p.homes);
    expect(left()).toEqual(afterOff);
  });
});

describe('agentstoz-browser skill: installer ownership', () => {
  test('agy: ~/.gemini/config gets the skill only when agy made that folder; it is never created', () => {
    const without = person();
    installAgentsToZInvocation(without.homes);
    expect(existsSync(join(without.home, '.gemini', 'config'))).toBe(false);
    expect(existsSync(join(without.home, '.gemini', 'antigravity-cli'))).toBe(false);
    expect(existsSync(join(without.home, '.gemini', 'skills', AZ_BROWSER_SKILL_NAME, 'SKILL.md'))).toBe(true);

    const withAgy = person({agy: true});
    mkdirSync(join(withAgy.home, '.gemini', 'antigravity-cli'), {recursive: true});
    installAgentsToZInvocation(withAgy.homes);
    expect(readFileSync(join(withAgy.home, '.gemini', 'config', 'skills', AZ_BROWSER_SKILL_NAME, 'SKILL.md'), 'utf8')).toBe(AZ_BROWSER_SKILL);
    // The agy CLI skill home keeps taking only the backlog skill (an earlier decision this skill does not widen).
    expect(existsSync(join(withAgy.home, '.gemini', 'antigravity-cli', 'skills', AZ_BROWSER_SKILL_NAME))).toBe(false);
    removeAgentsToZInvocation({home: withAgy.home, hermesHomes: [withAgy.hermesHome]});
    expect(existsSync(join(withAgy.home, '.gemini', 'config', 'skills', AZ_BROWSER_SKILL_NAME))).toBe(false);
    expect(existsSync(join(withAgy.home, '.gemini', 'antigravity-cli', 'skills', AZ_BROWSER_SKILL_NAME))).toBe(false);

  });

  test('a same-named skill that is someone else\'s is neither overwritten nor removed', () => {
    const p = person();
    const folder = join(p.home, '.claude', 'skills', AZ_BROWSER_SKILL_NAME);
    mkdirSync(folder, {recursive: true});
    writeFileSync(join(folder, 'SKILL.md'), '---\nname: agentstoz-browser\n---\nmy own skill\n');
    // A folder without a SKILL.md that holds files is also theirs.
    const codex = join(p.home, '.codex', 'skills', AZ_BROWSER_SKILL_NAME);
    mkdirSync(codex, {recursive: true});
    writeFileSync(join(codex, 'notes.txt'), 'mine');
    installAgentsToZInvocation(p.homes);
    expect(tree(folder)).toEqual(['SKILL.md']);
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('---\nname: agentstoz-browser\n---\nmy own skill\n');
    expect(tree(codex)).toEqual(['notes.txt']);
    removeAgentsToZInvocation({home: p.home, hermesHomes: [p.hermesHome]});
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('---\nname: agentstoz-browser\n---\nmy own skill\n');
    expect(tree(codex)).toEqual(['notes.txt']);
  });

  test('nothing is written or deleted through a link, and a file the person added keeps its folder', () => {
    const p = person();
    const skills = join(p.home, '.claude', 'skills');
    const outside = join(p.root, 'outside');
    mkdirSync(outside); mkdirSync(skills, {recursive: true});
    symlinkSync(outside, join(skills, AZ_BROWSER_SKILL_NAME));
    installAgentsToZInvocation(p.homes);
    expect(tree(outside)).toEqual([]);

    // Our skill is installed in Codex; the person then links its references folder elsewhere and adds a note.
    const codex = join(p.home, '.codex', 'skills', AZ_BROWSER_SKILL_NAME);
    expect(tree(codex)).toEqual(['SKILL.md', 'references/troubleshooting.md']);
    const kept = join(p.root, 'kept');
    mkdirSync(kept);
    writeFileSync(join(kept, 'troubleshooting.md'), `${AZ_BROWSER_SKILL_MARKER}\nlooks like ours, reached through a link\n`);
    rmSync(join(codex, 'references'), {recursive: true});
    symlinkSync(kept, join(codex, 'references'));
    installAgentsToZInvocation(p.homes);
    expect(readFileSync(join(kept, 'troubleshooting.md'), 'utf8')).toContain('reached through a link');
    removeAgentsToZInvocation({home: p.home, hermesHomes: [p.hermesHome]});
    expect(readFileSync(join(kept, 'troubleshooting.md'), 'utf8')).toContain('reached through a link');
    expect(existsSync(join(codex, 'SKILL.md'))).toBe(false);

    // A note the person dropped into our folder survives removal with its folder.
    const gemini = join(p.home, '.gemini', 'skills', AZ_BROWSER_SKILL_NAME);
    installAgentsToZInvocation(p.homes);
    writeFileSync(join(gemini, 'references', 'my-site.md'), 'my own site notes');
    removeAgentsToZInvocation({home: p.home, hermesHomes: [p.hermesHome]});
    expect(tree(gemini)).toEqual(['references/my-site.md']);
  });

  test('never downgrades a newer managed copy; an older one is replaced; a person\'s edit without the marker is kept', () => {
    const p = person();
    installAgentsToZInvocation(p.homes);
    const folder = join(p.home, '.claude', 'skills', AZ_BROWSER_SKILL_NAME);
    const stamp = `skill-version:${AZ_BROWSER_SKILL_VERSION} -->`;
    const newer = AZ_BROWSER_SKILL.replace(stamp, `skill-version:${AZ_BROWSER_SKILL_VERSION + 1} -->`) + 'from a newer app\n';
    writeFileSync(join(folder, 'SKILL.md'), newer);
    writeFileSync(join(folder, 'references', 'troubleshooting.md'), `${AZ_BROWSER_SKILL_MARKER}\nold text without a stamp\n`);
    installAgentsToZInvocation(p.homes);
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe(newer);
    expect(readFileSync(join(folder, 'references', 'troubleshooting.md'), 'utf8')).toBe(AZ_BROWSER_SKILL_TROUBLESHOOTING);
    // A reference file the person rewrote as their own (no marker) is theirs now.
    writeFileSync(join(folder, 'references', 'troubleshooting.md'), 'my version\n');
    installAgentsToZInvocation(p.homes);
    expect(readFileSync(join(folder, 'references', 'troubleshooting.md'), 'utf8')).toBe('my version\n');
    removeAgentsToZInvocation({home: p.home, hermesHomes: [p.hermesHome]});
    expect(tree(folder)).toEqual(['references/troubleshooting.md']);
  });
});
