import {describe, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import type {ContextSession} from '../src/contextSessionMemoryPath';
import {parseWorktreeListPorcelain, readProjectWorktrees} from '../src/projectGitRead';
import {PROJECT_OPEN_SESSION_LIMIT, projectOpenSessions, projectWorktreeFolders} from '../src/projectOpenSessions';

const ROOT = '/Users/someone/forcs/AgentsToZ_byCS';
const ORCA = '/Users/someone/orca/workspaces/AgentsToZ_byCS/atz-team-m1';
const projects = [
  {id: 'atz', name: 'AgentsToZ_byCS', folderPath: ROOT},
  {id: 'other', name: 'Other', folderPath: '/Users/someone/forcs/Other'},
  {id: 'nested', name: 'Nested', folderPath: `${ROOT}/examples/nested`},
];

let next = 0;
function session(input: Partial<ContextSession> & {cwd: string}): ContextSession {
  return {
    sessionId: `s${next++}`, sourceAgent: 'claude', modelId: null, modelName: null, windowSize: null, usedPercent: null,
    remainingPercent: null, usedTokens: null, costUsd: null, ageMs: 60_000, state: 'active', clientLabel: 'Claude Code',
    surfaceKind: 'orca-worktree', surfaceLabel: 'Orca 워크트리', surfaceDetail: 'tab 3', surfacePresence: 'live',
    threadTitle: '비밀 대화 제목', ...input,
  };
}
const open = (sessions: ContextSession[], worktreePaths = [ORCA], limit?: number) =>
  projectOpenSessions({projectId: 'atz', sessions, projects, worktreePaths, captureInstalled: true, ...(limit ? {limit} : {})});

describe('open AI sessions of one project', () => {
  test('a live Orca tab in a linked worktree and a desktop app in the project folder are both reported, newest first', () => {
    const result = open([
      session({cwd: `${ORCA}/src`, ageMs: 5 * 60_000}),
      session({cwd: ROOT, sourceAgent: 'codex', surfaceKind: 'desktop-app', surfaceLabel: 'ChatGPT 데스크탑', surfacePresence: 'not-applicable', state: 'idle', ageMs: 30_000}),
    ]);
    expect(result).toEqual({total: 2, captureInstalled: true, sessions: [
      {agent: 'codex', where: 'ChatGPT 데스크탑', surfaceKind: 'desktop-app', presence: 'recent', state: 'idle', minutesSinceActivity: 0, worktree: null, inWorkroom: false},
      {agent: 'claude', where: 'Orca 워크트리', surfaceKind: 'orca-worktree', presence: 'live', state: 'active', minutesSinceActivity: 5, worktree: 'atz-team-m1', inWorkroom: false},
    ]});
  });

  test('stale, closed and unverifiable windows, internal workers and other projects are left out', () => {
    const result = open([
      session({cwd: ROOT, state: 'stale'}),
      session({cwd: ROOT, surfacePresence: 'gone'}),
      session({cwd: ROOT, surfacePresence: 'unverified'}),
      session({cwd: ROOT, threadSource: 'subagent'}),
      session({cwd: '/Users/someone/forcs/Other'}),
      session({cwd: `${ROOT}/examples/nested/src`}),
      session({cwd: '/Users/someone/forcs/AgentsToZ_byCS-old'}),
    ]);
    expect(result.sessions).toEqual([]);
    expect(result.total).toBe(0);
  });

  test('nothing about the conversation itself leaves: no title, path, detail or id', () => {
    const [row] = open([session({cwd: ROOT, workroomSessionId: 'w1'})]).sessions;
    expect(Object.keys(row!).sort()).toEqual(['agent', 'inWorkroom', 'minutesSinceActivity', 'presence', 'state', 'surfaceKind', 'where', 'worktree']);
    expect(row!.inWorkroom).toBe(true);
    expect(JSON.stringify(row)).not.toContain('비밀');
    expect(JSON.stringify(row)).not.toContain('/Users/');
  });

  test('the list is bounded and says how many there were', () => {
    const many = Array.from({length: PROJECT_OPEN_SESSION_LIMIT + 5}, (_, i) => session({cwd: ROOT, ageMs: i * 60_000}));
    const result = open(many);
    expect(result.sessions.length).toBe(PROJECT_OPEN_SESSION_LIMIT);
    expect(result.total).toBe(PROJECT_OPEN_SESSION_LIMIT + 5);
    expect(open(many, [ORCA], 3).sessions.map(s => s.minutesSinceActivity)).toEqual([0, 1, 2]);
  });

  test('a conversation opened for the project and moved into a linked worktree is reported in that worktree', () => {
    const [row] = open([session({cwd: `${ROOT}/.claude/worktrees/simple-community`, projectDir: ROOT})],
      [`${ROOT}/.claude/worktrees/simple-community`]).sessions;
    expect(row!.worktree).toBe('simple-community');
    const [home] = open([session({cwd: ROOT, projectDir: ROOT})]).sessions;
    expect(home!.worktree).toBeNull();
  });

  test('an Orca worktree git does not list is not claimed', () => {
    expect(open([session({cwd: ORCA})], []).sessions).toEqual([]);
  });

  test('linked worktrees map to the project folder inside them; the main one is the project row itself', () => {
    expect(projectWorktreeFolders(ROOT, [ROOT, ORCA])).toEqual([ORCA]);
    expect(projectWorktreeFolders('/r/repo/apps/web', ['/r/repo', '/w/wt1'])).toEqual(['/w/wt1/apps/web']);
    expect(projectWorktreeFolders('/elsewhere', ['/r/repo', '/w/wt1'])).toEqual([]);
    expect(projectWorktreeFolders(ROOT, [])).toEqual([]);
    expect(parseWorktreeListPorcelain(`worktree ${ROOT}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${ORCA}\nHEAD def\ndetached\n`)).toEqual([ROOT, ORCA]);
  });

  test('the real git worktree list of a repository with a linked worktree', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'open-sessions-')));
    try {
      const repo = join(base, 'repo'), linked = join(base, 'linked');
      const git = (...args: string[]) => {
        const run = Bun.spawnSync(['git', ...args], {cwd: base, env: {PATH: '/usr/bin:/bin', HOME: base, GIT_CONFIG_NOSYSTEM: '1'}});
        if (run.exitCode !== 0) throw Error(run.stderr.toString());
      };
      git('init', '-q', '-b', 'main', repo);
      writeFileSync(join(repo, 'a.txt'), 'a');
      git('-C', repo, 'add', 'a.txt');
      git('-C', repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'a');
      git('-C', repo, 'worktree', 'add', '-q', linked);
      expect(await readProjectWorktrees(repo)).toEqual([repo, linked]);
      expect(await readProjectWorktrees(base)).toEqual([]);
    } finally { rmSync(base, {recursive: true, force: true}); }
  });

  test('project_status tells the caller what openSessions means', () => {
    const description = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_project_status')!.description;
    for (const words of ['openSessions', 'Orca', 'live', 'recent', 'No titles, paths or content', 'captureInstalled false proves nothing']) {
      expect(description).toContain(words);
    }
  });
});
