import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseExternalProviderApp, parseOmherAgent } from '../src/externalProviderApps';
import { latestOmherTerminal, launchExternalProviderApp, localOmherProfiles, omherProfileCommand, projectOmherProfile } from '../src/externalProviderAppsHost';

test('the external provider route accepts only catalog app IDs', () => {
  expect(parseExternalProviderApp('omher')).toBe('omher');
  for (const app of ['toString', '__proto__', '/Applications/omher.app', 'https://example.com', { argv: ['omher'] }]) expect(parseExternalProviderApp(app)).toBeNull();
});

test('requests the most recent live OMH terminal of the exact worktree', () => {
  const home = '/Users/example';
  const target = `${home}/project-wt`;
  const live = { folder: '~/project-wt', cli: 'omh', state: 'waiting', stale: false, written_at: 100 };
  const rows = [
    { ...live, id: 'aaaaaaaaaa' },
    { ...live, id: 'bbbbbbbbbb', written_at: 110, folder: '/tmp/project-alias' },
    { ...live, id: 'cccccccccc', written_at: 120, folder: '~/project' },
    { ...live, id: 'dddddddddd', written_at: 125, folder: '~/project-wt-other' },
    { ...live, id: 'eeeeeeeeee', written_at: 130, state: 'ended' },
    { ...live, id: 'ffffffffff', written_at: 140, stale: true },
    { ...live, id: 'gggggggggg', written_at: 150, cli: 'codex' },
    { ...live, id: 'h?query=1', written_at: 160 },
    { ...live, id: 'iiiiiiiiii', written_at: 170, folder: './/' },
  ];
  const canonical = (path: string) => path === '/tmp/project-alias' ? target : path;
  expect(latestOmherTerminal(rows, target, home, canonical)).toBe('bbbbbbbbbb');
  expect(latestOmherTerminal(rows, `${home}/unrelated`, home, canonical)).toBeNull();
});

test('without an OMH terminal, reopens the latest live Claude or Codex terminal of the exact folder', () => {
  const home = '/Users/example';
  const target = `${home}/project-wt`;
  const live = { folder: '~/project-wt', state: 'waiting', stale: false };
  const rows = [
    { ...live, id: 'aaaaaaaaaa', cli: 'claude', written_at: 100 },
    { ...live, id: 'bbbbbbbbbb', cli: 'codex', written_at: 120 },
    { ...live, id: 'cccccccccc', cli: 'codex', written_at: 130, state: 'ended' },
    { ...live, id: 'dddddddddd', cli: 'claude', written_at: 140, stale: true },
    { ...live, id: 'eeeeeeeeee', cli: 'claude', written_at: 150, folder: '~/project' },
    { ...live, id: 'ffffffffff', cli: 'bad cli\n', written_at: 160 },
  ];
  expect(latestOmherTerminal(rows, target, home, path => path)).toBe('bbbbbbbbbb');
  // An older OMH terminal still wins over a newer Claude or Codex one.
  expect(latestOmherTerminal([...rows, { ...live, id: 'gggggggggg', cli: 'omh', written_at: 90 }], target, home, path => path)).toBe('gggggggggg');
  expect(latestOmherTerminal(rows.slice(2), target, home, path => path)).toBeNull();
});

test('a named agent opens only that agent\'s live terminal of the exact folder', () => {
  const home = '/Users/example';
  const target = `${home}/project-wt`;
  const live = { folder: '~/project-wt', state: 'waiting', stale: false };
  const rows = [
    { ...live, id: 'aaaaaaaaaa', cli: 'omh', written_at: 300 },
    { ...live, id: 'bbbbbbbbbb', cli: 'claude', written_at: 100 },
    { ...live, id: 'cccccccccc', cli: 'codex', written_at: 120 },
    { ...live, id: 'dddddddddd', cli: 'codex', written_at: 200, state: 'ended' },
    { ...live, id: 'eeeeeeeeee', cli: 'codex', written_at: 210, stale: true },
    { ...live, id: 'ffffffffff', cli: 'codex', written_at: 220, folder: '~/project' },
    { ...live, id: 'gggggggggg', cli: 'codex', written_at: 230, folder: '~/project-wt-other' },
    { ...live, id: 'hhhhhhhhhh', cli: 'claude', written_at: 150 },
    { ...live, id: 'iiiiiiiiii', cli: 'codexx', written_at: 400 },
  ];
  const same = (path: string) => path;
  // Without a name the OMH terminal still wins.
  expect(latestOmherTerminal(rows, target, home, same)).toBe('aaaaaaaaaa');
  expect(latestOmherTerminal(rows, target, home, same, { cli: 'omh' })).toBe('aaaaaaaaaa');
  expect(latestOmherTerminal(rows, target, home, same, { cli: 'codex' })).toBe('cccccccccc');
  expect(latestOmherTerminal(rows, target, home, same, { cli: 'claude' })).toBe('hhhhhhhhhh');
  // Ended, stale and other-folder Codex terminals never count, and nothing falls back to another agent.
  expect(latestOmherTerminal(rows.filter(row => row.id !== 'cccccccccc'), target, home, same, { cli: 'codex' })).toBeNull();
  expect(latestOmherTerminal(rows, `${home}/project`, home, same, { cli: 'codex' })).toBe('ffffffffff');
});

test('only Claude Code, Codex and oh-my-hermes are agent names, and a named agent needs a folder', async () => {
  expect(parseOmherAgent('claude')).toBe('claude');
  expect(parseOmherAgent('codex')).toBe('codex');
  expect(parseOmherAgent('omh')).toBe('omh');
  for (const value of ['oh-my-hermes', 'hermes', 'Claude', 'codex ', 'toString', '__proto__', '', null, 1, ['codex']]) expect(parseOmherAgent(value)).toBeNull();
  // Refused before omher is looked up or opened.
  await expect(launchExternalProviderApp('omher', '/nonexistent-home', undefined, { agent: 'omh' })).rejects.toThrow('AI');
  await expect(launchExternalProviderApp('omher', '/nonexistent-home', '/tmp', { agent: 'hermes' as never })).rejects.toThrow('AI');
});

test('registers an existing local bot per project and prepares a profile-scoped OMH command', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentstoz-omher-'));
  try {
    const home = join(root, "user's home");
    const hermes = join(home, '.hermes');
    const bots = join(hermes, 'profiles');
    const bot = join(bots, 'review-bot');
    mkdirSync(bot, { recursive: true });
    mkdirSync(join(bots, 'empty'));
    writeFileSync(join(hermes, 'config.yaml'), 'model: default');
    writeFileSync(join(bot, 'config.yaml'), 'model: separate');
    symlinkSync(bot, join(bots, 'alias'));

    expect(localOmherProfiles(home)).toEqual(['default', 'review-bot']);
    expect(projectOmherProfile(root, 'project1')).toBeNull();
    projectOmherProfile(root, 'project1', { profile: 'review-bot' });
    expect(projectOmherProfile(root, 'project1')).toBe('review-bot');
    expect(projectOmherProfile(root, 'project2')).toBeNull();

    const project = join(root, "team's project");
    const executable = join(root, 'fake omh');
    mkdirSync(project);
    writeFileSync(executable, '#!/bin/sh\npwd -P\nprintf "%s\\n" "$HERMES_HOME" "$@"\n', { mode: 0o700 });
    const command = omherProfileCommand(home, project, projectOmherProfile(root, 'project1'), executable);
    const run = Bun.spawnSync(['/bin/sh', '-c', command]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.toString().trim().split('\n')).toEqual([
      realpathSync(project), bot, '--hermes-home', bot,
    ]);
    expect(() => omherProfileCommand(home, project, 'alias', executable)).toThrow('프로필');
    rmSync(join(bot, 'config.yaml'));
    expect(() => omherProfileCommand(home, project, 'review-bot', executable)).toThrow('프로필');
    projectOmherProfile(root, 'project1', { profile: null });
    expect(projectOmherProfile(root, 'project1')).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
