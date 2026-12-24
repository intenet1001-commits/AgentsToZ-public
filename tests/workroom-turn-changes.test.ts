/**
 * Files changed per Workroom turn (mission 8, 2026-12-01): the host's read-only git comparison at the turn boundaries
 * (src/workroomTurnChanges.ts), its wire shape, what this Mac keeps of it (counts, never paths) and the timeline row.
 * Real repositories in a temp folder, the real git binary; nothing outside them is read or written.
 */
import {afterAll, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {askWorkroomTurnChanges, setWorkroomTurnChangesTransportForTests, WORKROOM_TURN_CHANGE_RETRY_MS} from '../src/workroomTurnChangesClient';
import {createWorkroomTurnGlobalExcludes, type WorkroomTurnGlobalExcludes} from '../src/workroomTurnChanges';
import {WorkroomTurnChanges, compareWorkroomTurnPictures, createWorkroomTurnGitRunner, parseWorkroomTurnNumstat, workroomTurnGitExecutable,
  WORKROOM_TURN_CHANGE_COMPARE_LIMIT, WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS, type WorkroomTurnGitRunner} from '../src/workroomTurnChanges';
import {normalizeWorkroomTurnChangesRequest, normalizeWorkroomTurnChangesResponse, workroomTurnChangeLabel, isWorkroomTurnChangesOperation,
  WORKROOM_TURN_CHANGE_LIST_LIMIT, WORKROOM_TURN_CHANGE_TURNS} from '../src/workroomTurnChangesProtocol';
import {WorkroomActivityBoard} from '../src/aiTerminalActivity';
import {AiTerminalService} from '../src/aiTerminalService';
import {recordWorkroomTurnActivity, recordWorkroomTurnChanges, workroomTurnLog, WORKROOM_TURN_LOG_KEY, WORKROOM_TURN_LOG_MAX_AGE_MS} from '../src/workroomTurnLog';
import {buildWorkroomTurnTimeline, workroomTurnChangeText, workroomTurnSummary} from '../src/workroomTurnModel';

const git = workroomTurnGitExecutable();
const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });

function sh(cwd: string, ...args: string[]) {
  const done = Bun.spawnSync([git!, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
    {cwd, env: {PATH: '/usr/bin:/bin', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1'}, stdout: 'pipe', stderr: 'pipe'});
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`);
  return done.stdout.toString();
}
function repo(files: Record<string, string> = {'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'keep\n', 'src/c.ts': 'export const c = 1;\n'}) {
  const dir = mkdtempSync(join(tmpdir(), 'agentstoz-turn-changes-')); dirs.push(dir);
  sh(dir, 'init', '-q');
  for (const [path, text] of Object.entries(files)) { mkdirSync(join(dir, path, '..'), {recursive: true}); writeFileSync(join(dir, path), text); }
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}
const start = (at: number) => ({state: 'working', since: at, exact: true});
const end = (at: number, state = 'turn-finished') => ({state, since: at, exact: true});
/** A different modification time, whatever the file system's resolution. */
const touch = (path: string, seconds: number) => utimesSync(path, seconds, seconds);

const real = git ? describe : describe.skip;

real('WorkroomTurnChanges (real git)', () => {
  test('a file clean at the start is counted exactly; a new file is listed with its lines; an untouched file is not', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    changes.observe('session-0001', dir, start(1_000));
    expect(await changes.read('session-0001')).toEqual([]);
    writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\nfour\n');
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs/new.md'), '# new\n\nbody\n');
    changes.observe('session-0001', dir, end(9_000));
    const [turn] = await changes.read('session-0001');
    expect(turn).toMatchObject({startedAt: 1_000, files: 2, added: 5, deleted: 1, exactLines: true, committed: false});
    expect(turn!.list).toEqual([{path: 'a.txt', added: 2, deleted: 1}, {path: 'docs/new.md', added: 3, deleted: 0, note: 'new'}]);
    expect(turn!.skipped).toBeUndefined();
    expect(workroomTurnChangeLabel(turn as any)).toBe('파일 2개 · +5 −1');
  });

  test('a file already modified before the turn: unchanged → not listed; changed again → «carried», no lines, totals a lower bound', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nmine\n'); touch(join(dir, 'a.txt'), 1_700_000_000);
    writeFileSync(join(dir, 'b.txt'), 'keep\nmine too\n'); touch(join(dir, 'b.txt'), 1_700_000_000);
    writeFileSync(join(dir, 'note.txt'), 'untracked before\n'); touch(join(dir, 'note.txt'), 1_700_000_000);
    writeFileSync(join(dir, 'gone.txt'), 'untracked, removed in the turn\n');
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nmine\nand the AI\n'); touch(join(dir, 'a.txt'), 1_700_000_100);
    writeFileSync(join(dir, 'src/c.ts'), 'export const c = 2;\n');
    unlinkSync(join(dir, 'gone.txt'));
    changes.observe('session-0001', dir, end(9_000));
    const [turn] = await changes.read('session-0001');
    expect(turn!.list).toEqual([{path: 'a.txt', added: null, deleted: null, note: 'carried'}, {path: 'gone.txt', added: null, deleted: null, note: 'removed'}, {path: 'src/c.ts', added: 1, deleted: 1}]);
    expect(turn).toMatchObject({files: 3, added: 1, deleted: 1, exactLines: false});
    expect(workroomTurnChangeLabel(turn as any)).toBe('파일 3개 · +1 −1 이상');
  });

  test('a change the person had made is reverted in the turn → «reverted»; nothing changed → 변경 없음', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    writeFileSync(join(dir, 'b.txt'), 'keep\nmine\n');
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    changes.observe('session-0001', dir, end(2_000));
    expect((await changes.read('session-0001'))[0]).toMatchObject({files: 0, added: 0, deleted: 0, exactLines: true, list: []});
    expect(workroomTurnChangeLabel((await changes.read('session-0001'))[0] as any)).toBe('변경 없음');
    changes.observe('session-0001', dir, start(3_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'b.txt'), 'keep\n');
    changes.observe('session-0001', dir, end(4_000));
    const turns = await changes.read('session-0001');
    expect(turns.map(t => t.startedAt)).toEqual([1_000, 3_000]);
    expect(turns[1]!.list).toEqual([{path: 'b.txt', added: null, deleted: null, note: 'reverted'}]);
  });

  test('commits made in the turn are counted against the start commit; another branch is «switched», never a count', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n');
    sh(dir, 'commit', '-q', '-am', 'by the AI');
    writeFileSync(join(dir, 'b.txt'), 'keep\nafter the commit\n');
    changes.observe('session-0001', dir, end(5_000));
    const [committed] = await changes.read('session-0001');
    expect(committed).toMatchObject({files: 2, added: 3, deleted: 0, exactLines: true, committed: true});
    sh(dir, 'checkout', '-q', '--orphan', 'elsewhere'); sh(dir, 'commit', '-q', '-am', 'unrelated');
    sh(dir, 'checkout', '-q', 'main');
    changes.observe('session-0001', dir, start(6_000));
    await changes.read('session-0001');
    sh(dir, 'checkout', '-q', 'elsewhere');
    changes.observe('session-0001', dir, end(7_000));
    const turns = await changes.read('session-0001');
    expect(turns[1]).toEqual({startedAt: 6_000, at: expect.any(Number), skipped: 'switched'});
  });

  test('a folder that is not a git working tree says so and counts nothing; a repository with a content filter is not compared', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'agentstoz-turn-plain-')); dirs.push(plain);
    const changes = new WorkroomTurnChanges();
    changes.observe('session-plain', plain, start(1_000));
    writeFileSync(join(plain, 'x.txt'), 'x\n');
    changes.observe('session-plain', plain, end(2_000));
    expect(await changes.read('session-plain')).toEqual([{startedAt: 1_000, at: expect.any(Number), skipped: 'not-git'}]);
    const dir = repo();
    sh(dir, 'config', 'filter.secret.clean', 'cat');
    changes.observe('session-filter', dir, start(1_000));
    changes.observe('session-filter', dir, end(2_000));
    expect((await changes.read('session-filter'))[0]!.skipped).toBe('filter');
  });

  test('a turn that reopens and ends again replaces its count; an exit closes it; forget drops the session', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 2_000, exact: false});
    expect((await changes.read('session-0001'))[0]).toMatchObject({files: 1, deleted: 2});
    // Output resumed (a screen-only «working» is not a new request), more work, then the exact end.
    changes.observe('session-0001', dir, {state: 'working', since: 2_500, exact: false});
    writeFileSync(join(dir, 'b.txt'), 'keep\nmore\n');
    changes.observe('session-0001', dir, end(4_000));
    let turns = await changes.read('session-0001');
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({startedAt: 1_000, files: 2, added: 1, deleted: 2});
    changes.observe('session-0001', dir, end(5_000, 'exited'));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'src/c.ts'), 'late\n');
    changes.observe('session-0001', dir, end(6_000));
    turns = await changes.read('session-0001');
    expect(turns[0]!.files).toBe(2);
    // The repository itself was never written by the comparison: no lock, no index refresh.
    expect(() => statSync(join(dir, '.git/index.lock'))).toThrow();
    // A quiet-screen end long after the last one (the person typed in the terminal an hour later) is not this turn's.
    changes.observe('session-0001', dir, start(10_000));
    await changes.read('session-0001');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 11_000, exact: false});
    expect((await changes.read('session-0001'))[1]).toMatchObject({startedAt: 10_000, files: 0});
    writeFileSync(join(dir, 'a.txt'), 'much later\n');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 11_000 + 3_600_000, exact: false});
    expect((await changes.read('session-0001'))[1]).toMatchObject({startedAt: 10_000, files: 0});
    changes.forget('session-0001');
    expect(await changes.read('session-0001')).toEqual([]);
  });

  test('the comparison never touches the repository and the session folder limits what is compared', async () => {
    const dir = repo({'app/x.txt': 'x\n', 'other/y.txt': 'y\n'}), changes = new WorkroomTurnChanges();
    const index = readFileSync(join(dir, '.git/index')), mtime = statSync(join(dir, '.git/index')).mtimeMs;
    changes.observe('session-0001', join(dir, 'app'), start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'app/x.txt'), 'x\nmore\n');
    writeFileSync(join(dir, 'other/y.txt'), 'changed outside the project folder\n');
    changes.observe('session-0001', join(dir, 'app'), end(2_000));
    expect((await changes.read('session-0001'))[0]!.list).toEqual([{path: 'x.txt', added: 1, deleted: 0}]);
    expect(readFileSync(join(dir, '.git/index')).equals(index)).toBe(true);
    expect(statSync(join(dir, '.git/index')).mtimeMs).toBe(mtime);
  });

  test('the real runner kills a command at its deadline and reports it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentstoz-turn-slow-')); dirs.push(dir);
    writeFileSync(join(dir, 'slow'), '#!/bin/sh\nexec /bin/sleep 5\n', {mode: 0o755});
    const run = createWorkroomTurnGitRunner(() => join(dir, 'slow'));
    const started = Date.now();
    const result = await run(dir, ['status'], 80);
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await createWorkroomTurnGitRunner(() => null)(tmpdir(), ['status'], 80)).toMatchObject({failed: true});
  });
});

real('WorkroomTurnChanges: files git ignores when the window asks (desk review 3921 ⑥a)', () => {
  test('a hook\'s cache whose ignore rule arrives after the turn\'s end is set apart and not counted', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges();
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\n');
    mkdirSync(join(dir, 'graft/.cache/session'), {recursive: true});
    writeFileSync(join(dir, 'graft/.cache/session/91933b87-2743-4c1e.json'), '{}\n{}\n');
    writeFileSync(join(dir, 'graft/.cache/stats.json'), '{}\n');
    changes.observe('session-0001', dir, end(2_000));
    const before = (await changes.read('session-0001'))[0]!;
    expect(before).toMatchObject({files: 3, added: 4, deleted: 1});
    expect(before.ignored).toBeUndefined();
    // The plugin writes its own ignore entry, after the end picture was taken.
    writeFileSync(join(dir, '.gitignore'), 'graft/\n');
    const after = (await changes.read('session-0001'))[0]!;
    expect(after).toMatchObject({files: 1, added: 1, deleted: 1, exactLines: true, ignored: 2});
    expect(after.list).toEqual([{path: 'a.txt', added: 1, deleted: 1},
      {path: 'graft/.cache/session/91933b87-2743-4c1e.json', added: 2, deleted: 0, note: 'new', ignored: true},
      {path: 'graft/.cache/stats.json', added: 1, deleted: 0, note: 'new', ignored: true}]);
    expect(normalizeWorkroomTurnChangesResponse({turnChanges: {sessionId: 'session-0001', turns: [after]}}).turns[0]).toEqual(after);
    expect(workroomTurnChangeLabel(after as any)).toBe('파일 1개 · +1 −1');
  });

  test('an untracked file an ignore rule covered during the turn is not called deleted; tracked files are never «ignored»', async () => {
    const dir = repo();
    mkdirSync(join(dir, 'cache')); writeFileSync(join(dir, 'cache/tmp.log'), 'x\n');
    const changes = new WorkroomTurnChanges();
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, '.gitignore'), 'cache/\nb.txt\n');
    writeFileSync(join(dir, 'b.txt'), 'changed\n');
    changes.observe('session-0001', dir, end(2_000));
    const turn = (await changes.read('session-0001'))[0]!;
    expect(turn.ignored).toBe(1);
    expect(turn.list!.map(item => `${item.path}:${item.note ?? ''}:${item.ignored ? 'ignored' : ''}`)).toEqual(['.gitignore:new:', 'b.txt::', 'cache/tmp.log:removed:ignored']);
    expect(turn.files).toBe(2);
  });
});

describe('WorkroomTurnChanges (bounds, fake git)', () => {
  const HEAD = 'a'.repeat(40);
  const files = {signature: () => '1:1', size: () => 1_000, lines: () => 1};
  const answers = (extra: Partial<Record<string, {code: number | null; stdout: string; timedOut?: boolean; overflow?: boolean; failed?: boolean}>> = {}): WorkroomTurnGitRunner => async (_cwd, args) =>
    extra[args[0]!] ?? (args[0] === 'rev-parse' ? {code: 0, stdout: `/repo/.git\n${HEAD}\n`} : {code: args[0] === 'config' ? 1 : 0, stdout: ''});

  test('observe returns at once: nothing it does is awaited by the caller', async () => {
    let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const changes = new WorkroomTurnChanges({files, run: async (_cwd, args) => { calls++; await gate; return args[0] === 'rev-parse' ? {code: 0, stdout: `/repo/.git\n${HEAD}\n`} : {code: args[0] === 'config' ? 1 : 0, stdout: ''}; }});
    const before = Date.now();
    expect(changes.observe('session-0001', '/repo', start(1))).toBeUndefined();
    expect(changes.observe('session-0001', '/repo', end(2))).toBeUndefined();
    expect(Date.now() - before).toBeLessThan(50);
    await Promise.resolve();
    expect(calls).toBeLessThanOrEqual(1); // one command at a time, however many transitions arrived
    release();
    expect((await changes.read('session-0001'))[0]).toMatchObject({startedAt: 1, files: 0});
  });

  test('an ignore check that fails or times out leaves the answer unclassified; one that finds nothing marks nothing', async () => {
    const newFile = {...files, lines: () => 2};
    for (const answer of [{code: 128, stdout: 'fatal'}, {code: null, stdout: '', timedOut: true}, {code: 0, stdout: 'other.log\0'}]) {
      let seen: readonly string[] = [];
      const run: WorkroomTurnGitRunner = async (cwd, args) => {
        const command = args.find(arg => !arg.startsWith('-') && !arg.startsWith('core.'));
        if (command === 'ls-files' && args.includes('--ignored')) { seen = args; return answer; }
        if (command === 'ls-files') return {code: 0, stdout: calls++ ? 'tmp/new.log\0' : ''};
        return answers()(cwd, args, 1);
      };
      let calls = 0;
      const changes = new WorkroomTurnChanges({files: newFile, run});
      changes.observe('session-0001', '/repo', start(1)); changes.observe('session-0001', '/repo', end(2));
      const turn = (await changes.read('session-0001'))[0]!;
      expect(turn).toMatchObject({files: 1, added: 2});
      expect(turn.ignored).toBeUndefined();
      expect(turn.list).toEqual([{path: 'tmp/new.log', added: 2, deleted: 0, note: 'new'}]);
      expect(seen.slice(seen.indexOf('ls-files'))).toEqual(['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', 'tmp/new.log']);
    }
  });

  /**
   * `read` also backs the phone's 「대화」 and its live strip (polled every 1.2 s while output changes) and the M5 history: an
   * ignore check on every read started git on every poll, from every viewer (desk-fix review, 2026-12-07).
   */
  test('the ignore check is kept a while: repeated and concurrent reads of the same files start no new git; a changed ignore file, a file coming or going, or time asks again', async () => {
    let now = 10_000, ignoreRuns = 0, excludesRuns = 0, lsCalls = 0;
    const signatures = new Map<string, string>();
    const files = {signature: (path: string) => signatures.get(path) ?? (path.endsWith('.gitignore') || path.endsWith('exclude') ? 'gone' : '1:1'), size: () => 1_000, lines: () => 2};
    const run: WorkroomTurnGitRunner = async (cwd, args) => {
      const command = args.find(arg => !arg.startsWith('-') && !arg.startsWith('core.'));
      if (command === 'ls-files' && args.includes('--ignored')) { ignoreRuns++; await Bun.sleep(5); return {code: 0, stdout: 'tmp/new.log\0'}; }
      if (command === 'ls-files') return {code: 0, stdout: lsCalls++ ? 'tmp/new.log\0' : ''};
      return answers()(cwd, args, 1);
    };
    const changes = new WorkroomTurnChanges({files, run, now: () => now, globalExcludes: async () => { excludesRuns++; return '/home/me/.gitignore_global'; }});
    changes.observe('session-0001', '/repo', start(1)); changes.observe('session-0001', '/repo', end(2));
    const first = (await changes.read('session-0001'))[0]!;
    expect(first).toMatchObject({files: 0, ignored: 1});
    const asked = {ignoreRuns, excludesRuns};
    // Polls and several viewers at once: the same answer, no new git.
    const again = await Promise.all([changes.read('session-0001'), changes.read('session-0001'), changes.read('session-0001')]);
    for (const turns of again) expect(turns[0]).toEqual(first);
    expect({ignoreRuns, excludesRuns}).toEqual(asked);
    // An ignore file along the path changes: asked again.
    signatures.set('/repo/tmp/.gitignore', '12:1700000000000');
    await changes.read('session-0001');
    expect(ignoreRuns).toBe(asked.ignoreRuns + 1);
    // The global ignore file changes: asked again.
    signatures.set('/home/me/.gitignore_global', '30:1700000000000');
    await changes.read('session-0001');
    expect(ignoreRuns).toBe(asked.ignoreRuns + 2);
    // The listed file goes away (a gone file is never listed as ignored): asked again.
    signatures.set('/repo/tmp/new.log', 'gone');
    await changes.read('session-0001');
    expect(ignoreRuns).toBe(asked.ignoreRuns + 3);
    // Nothing changed, but the answer is old: asked again, global ignore path included.
    await changes.read('session-0001');
    expect(ignoreRuns).toBe(asked.ignoreRuns + 3);
    // Several viewers arriving together once it is old share one new check.
    now += WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS;
    await Promise.all([changes.read('session-0001'), changes.read('session-0001'), changes.read('session-0001')]);
    expect(ignoreRuns).toBe(asked.ignoreRuns + 4);
    expect(excludesRuns).toBe(asked.excludesRuns + 1);
  });

  test('a failed ignore check is not kept: the next read asks again', async () => {
    let ignoreRuns = 0, lsCalls = 0;
    const run: WorkroomTurnGitRunner = async (cwd, args) => {
      const command = args.find(arg => !arg.startsWith('-') && !arg.startsWith('core.'));
      if (command === 'ls-files' && args.includes('--ignored')) return ignoreRuns++ ? {code: 0, stdout: 'tmp/new.log\0'} : {code: null, stdout: '', timedOut: true};
      if (command === 'ls-files') return {code: 0, stdout: lsCalls++ ? 'tmp/new.log\0' : ''};
      return answers()(cwd, args, 1);
    };
    const changes = new WorkroomTurnChanges({files: {...files, lines: () => 2}, run});
    changes.observe('session-0001', '/repo', start(1)); changes.observe('session-0001', '/repo', end(2));
    expect((await changes.read('session-0001'))[0]!.ignored).toBeUndefined();
    expect((await changes.read('session-0001'))[0]).toMatchObject({files: 0, ignored: 1});
    expect(ignoreRuns).toBe(2);
  });

  test('a late, failing or oversized git says why instead of a number', async () => {
    for (const [answer, skipped] of [[{code: null, stdout: '', timedOut: true}, 'timeout'], [{code: null, stdout: '', failed: true}, 'unavailable'], [{code: null, stdout: '', overflow: true}, 'too-many']] as const) {
      const changes = new WorkroomTurnChanges({files, run: answers({diff: answer})});
      changes.observe('session-0001', '/repo', start(1)); changes.observe('session-0001', '/repo', end(2));
      expect(await changes.read('session-0001')).toEqual([{startedAt: 1, at: expect.any(Number), skipped}]);
    }
    const unborn = new WorkroomTurnChanges({files, run: answers({'rev-parse': {code: 128, stdout: '/repo/.git\nHEAD\n'}})});
    unborn.observe('session-0001', '/repo', start(1)); unborn.observe('session-0001', '/repo', end(2));
    expect((await unborn.read('session-0001'))[0]!.skipped).toBe('unavailable');
    const huge = new WorkroomTurnChanges({files: {...files, size: () => 64 * 1024 * 1024}, run: answers()});
    huge.observe('session-0001', '/repo', start(1)); huge.observe('session-0001', '/repo', end(2));
    expect((await huge.read('session-0001'))[0]!.skipped).toBe('huge');
    const many = Array.from({length: WORKROOM_TURN_CHANGE_COMPARE_LIMIT + 1}, (_, i) => `f${i}`).join('\0');
    const untracked = new WorkroomTurnChanges({files, run: answers({'ls-files': {code: 0, stdout: many}})});
    untracked.observe('session-0001', '/repo', start(1)); untracked.observe('session-0001', '/repo', end(2));
    expect((await untracked.read('session-0001'))[0]!.skipped).toBe('too-many');
  });

  test('a skipped start runs no end comparison; transitions that are not a boundary run nothing', async () => {
    let calls = 0;
    const changes = new WorkroomTurnChanges({files, run: async () => { calls++; return {code: 128, stdout: ''}; }});
    for (const state of ['starting', 'idle', 'needs-answer']) changes.observe('session-0001', '/plain', {state, since: 1, exact: true});
    changes.observe('session-0001', '/plain', {state: 'working', since: 2, exact: false});
    changes.observe('session-0001', '/plain', end(3));
    await changes.read('session-0001');
    expect(calls).toBe(0);
    changes.observe('session-0001', '/plain', start(4)); changes.observe('session-0001', '/plain', end(5));
    expect(await changes.read('session-0001')).toEqual([{startedAt: 4, at: expect.any(Number), skipped: 'not-git'}]);
    expect(calls).toBe(1);
  });

  test('the list is capped, the count is not; turns per session are capped; paths that could mislead are withheld', async () => {
    const dirty = (n: number) => new Map(Array.from({length: n}, (_, i) => [`src/f${String(i).padStart(3, '0')}.ts`, {added: 1, deleted: 0, sig: '1:1'}]));
    const summary = compareWorkroomTurnPictures({head: HEAD, dirty: new Map(), untracked: new Map()}, {head: HEAD, dirty: dirty(120), untracked: new Map()}, () => null);
    expect([summary.files, summary.added, summary.list!.length, summary.truncated]).toEqual([120, 120, WORKROOM_TURN_CHANGE_LIST_LIMIT, true]);
    const odd = compareWorkroomTurnPictures({head: HEAD, dirty: new Map(), untracked: new Map()},
      {head: HEAD, dirty: new Map([['../outside.txt', {added: 1, deleted: 0, sig: 's'}], ['a\nb.txt', {added: 1, deleted: 0, sig: 's'}], ['bin.dat', {added: null, deleted: null, sig: 's'}]]), untracked: new Map()}, () => null);
    expect(odd.list).toEqual([{path: 'a?b.txt', added: 1, deleted: 0}, {path: 'bin.dat', added: null, deleted: null, note: 'binary'}]);
    const changes = new WorkroomTurnChanges({files, run: answers()});
    for (let i = 0; i < WORKROOM_TURN_CHANGE_TURNS + 5; i++) { changes.observe('session-0001', '/repo', start(i * 10 + 1)); changes.observe('session-0001', '/repo', end(i * 10 + 2)); }
    const turns = await changes.read('session-0001');
    expect(turns).toHaveLength(WORKROOM_TURN_CHANGE_TURNS);
    expect(turns[0]!.startedAt).toBe(51);
    // What it answers passes the window's strict reader.
    expect(normalizeWorkroomTurnChangesResponse({turnChanges: {sessionId: 'session-0001', turns}}).turns).toHaveLength(WORKROOM_TURN_CHANGE_TURNS);
  });

  test('numstat -z: counts, binary dashes, paths with spaces and tabs', () => {
    expect(parseWorkroomTurnNumstat('3\t1\tsrc/a b.ts\0-\t-\timg/logo.png\x000\t7\tdir/with\ttab.txt\0')).toEqual([
      {path: 'src/a b.ts', added: 3, deleted: 1}, {path: 'img/logo.png', added: null, deleted: null}, {path: 'dir/with\ttab.txt', added: 0, deleted: 7}]);
  });
});

describe('turnChanges on the wire and in the host', () => {
  test('the request and the response are strict', () => {
    expect(isWorkroomTurnChangesOperation({operation: 'turnChanges'})).toBe(true);
    expect(isWorkroomTurnChangesOperation({operation: 'activity'})).toBe(false);
    expect(normalizeWorkroomTurnChangesRequest({operation: 'turnChanges', sessionId: 'session-0001'})).toEqual({sessionId: 'session-0001'});
    expect(() => normalizeWorkroomTurnChangesRequest({operation: 'turnChanges', sessionId: 'session-0001', path: '/etc'})).toThrow();
    expect(() => normalizeWorkroomTurnChangesRequest({operation: 'turnChanges', sessionId: '../x'})).toThrow();
    const ok = {startedAt: 1, at: 2, files: 1, added: 1, deleted: 0, exactLines: true, committed: false, list: [{path: 'a.txt', added: 1, deleted: 0}]};
    const wrap = (turn: unknown) => ({turnChanges: {sessionId: 'session-0001', turns: [turn]}});
    expect(normalizeWorkroomTurnChangesResponse(wrap(ok)).turns[0]).toEqual(ok);
    expect(normalizeWorkroomTurnChangesResponse(wrap({startedAt: 1, at: 2, skipped: 'huge'})).turns[0]).toEqual({startedAt: 1, at: 2, skipped: 'huge'});
    for (const bad of [{...ok, list: [{path: '/Users/me/a.txt', added: 1, deleted: 0}]}, {...ok, list: [{path: '../a.txt', added: 1, deleted: 0}]}, {...ok, body: 'diff text'},
      {...ok, list: [{path: 'a.txt', added: 1, deleted: 0, content: 'x'}]}, {...ok, files: 0}, {startedAt: 1, at: 2, skipped: 'because'}, {...ok, skipped: 'huge'}])
      expect(() => normalizeWorkroomTurnChangesResponse(wrap(bad))).toThrow();
    // Desk review 3921 ⑥a: files git ignores ride along marked, outside `files`; the mark and its count must agree.
    const withIgnored = {...ok, ignored: 1, list: [{path: 'a.txt', added: 1, deleted: 0}, {path: 'graft/.cache/stats.json', added: 2, deleted: 0, note: 'new', ignored: true}]};
    expect(normalizeWorkroomTurnChangesResponse(wrap(withIgnored)).turns[0] as unknown).toEqual(withIgnored);
    for (const bad of [{...withIgnored, ignored: 2}, {...withIgnored, ignored: 0}, {...ok, ignored: 1},
      {...withIgnored, list: [withIgnored.list[0], {...withIgnored.list[1], ignored: false}]}, {...withIgnored, ignored: undefined}])
      expect(() => normalizeWorkroomTurnChangesResponse(wrap(JSON.parse(JSON.stringify(bad))))).toThrow();
  });

  test('the board tells its observer of every transition, after logging it, and survives a throwing one', () => {
    const seen: string[] = [];
    const board = new WorkroomActivityBoard(() => 5_000, event => { seen.push(`${event.state}:${event.exact}`); throw new Error('observer'); });
    board.track('session-0001', {targetId: 'target-0001', agent: 'claude', lastOutputAt: () => null});
    expect(board.apply('session-0001', {type: 'submit', at: 5_100, turn: 1})).toBe(true);
    expect(seen).toEqual(['starting:true', 'working:true']);
    expect(board.events().sessions[0]!.state).toBe('working');
  });

  test('the service counts at its own boundaries, answers only this Mac, and runs nothing without the dependency', async () => {
    if (!git) return;
    const dir = repo();
    const targetId = 'target-turn-files-01';
    const make = (turnChanges?: WorkroomTurnChanges) => {
      let settle!: (code: number) => void;
      const exited = new Promise<number>(resolve => { settle = resolve; });
      const service = new AiTerminalService({
        resolveTarget: async () => ({cwd: dir}), executable: () => '/bin/sh', activitySampler: false,
        spawn: ((_args: string[], options: any) => ({pid: 4_200_001, exited, kill: () => { options.terminal.exit?.(); settle(143); }, terminal: {write: (data: string) => Buffer.byteLength(data), resize() {}, close() {}}})) as any,
        signalGroup: () => settle(143), ...(turnChanges ? {turnChanges} : {}),
      });
      return {service, stop: () => settle(0)};
    };
    const {service, stop} = make(new WorkroomTurnChanges());
    try {
      // A first request travels with the start: the turn begins there.
      const session = (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId, agent: 'codex', cols: 80, rows: 24, prompt: '파일을 고쳐 줘'})).session!;
      const startedAt = service.activitySnapshot().find(entry => entry.sessionId === session.id)!.since;
      expect(await service.performTurnChanges({operation: 'turnChanges', sessionId: session.id})).toEqual({turnChanges: {sessionId: session.id, turns: []}});
      writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\n');
      stop();
      for (const deadline = Date.now() + 3_000; Date.now() < deadline && service.activitySnapshot().find(entry => entry.sessionId === session.id)?.state !== 'exited'; await Bun.sleep(5));
      const answer = await service.performTurnChanges({operation: 'turnChanges', sessionId: session.id});
      expect(answer.turnChanges.turns).toEqual([{startedAt, at: expect.any(Number), files: 1, added: 1, deleted: 0, exactLines: true, committed: false, list: [{path: 'a.txt', added: 1, deleted: 0}]}]);
      const authority = {owner: 'internet:host:controller', targets: new Set([targetId])};
      await expect(service.performTurnChanges({operation: 'turnChanges', sessionId: session.id}, authority)).rejects.toThrow('이 Mac의 화면');
      await expect(service.performTurnChanges({operation: 'turnChanges', sessionId: session.id}, undefined, {receiptOwner: 'community:endpoint'})).rejects.toThrow('이 Mac의 화면');
      await expect(service.performTurnChanges({operation: 'turnChanges', sessionId: session.id, extra: 1})).rejects.toThrow();
    } finally { await service.shutdown(); }
    const bare = make();
    try {
      const session = (await bare.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId, agent: 'codex', cols: 80, rows: 24, prompt: '요청'})).session!;
      expect(await bare.service.performTurnChanges({operation: 'turnChanges', sessionId: session.id})).toEqual({turnChanges: {sessionId: session.id, turns: []}});
    } finally { bare.stop(); await bare.service.shutdown(); }
  });
});

class MemoryStorage {
  map = new Map<string, string>();
  get length() { return this.map.size; }
  clear() { this.map.clear(); }
  getItem(key: string) { return this.map.get(key) ?? null; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  removeItem(key: string) { this.map.delete(key); }
  setItem(key: string, value: string) { this.map.set(key, value); }
}

describe('what this Mac keeps and shows', () => {
  const T = Date.UTC(2026, 11, 1, 5, 0, 0);
  const SESSION = 'session-turn-files-01';
  const seed = (store: MemoryStorage) => recordWorkroomTurnActivity([
    {sessionId: SESSION, state: 'working', since: T + 1_000, turn: 1, exact: true}, {sessionId: SESSION, state: 'turn-finished', since: T + 60_000, turn: 1, exact: true},
    {sessionId: SESSION, state: 'working', since: T + 90_000, turn: 2, exact: true}], T + 90_000, store as unknown as Storage);
  const summary = {startedAt: T + 1_000, at: T + 60_100, files: 3, added: 12, deleted: 4, exactLines: false, committed: true,
    list: [{path: 'src/secret-plan.ts', added: 12, deleted: 4}, {path: 'b.ts', added: null, deleted: null, note: 'carried' as const}, {path: 'c.ts', added: null, deleted: null, note: 'binary' as const}]};

  test('only the numbers are stored — never a path — and only for a turn this Mac saw start', () => {
    const store = new MemoryStorage();
    seed(store);
    recordWorkroomTurnChanges(SESSION, [summary, {startedAt: T + 5, at: T + 6, files: 9, added: 9, deleted: 9, exactLines: true, committed: false, list: []}], T + 91_000, store as unknown as Storage);
    const raw = store.getItem(WORKROOM_TURN_LOG_KEY)!;
    expect(raw).not.toContain('secret-plan');
    expect(JSON.parse(raw)[SESSION].changes).toEqual([[T + 1_000, 3, 12, 4, 3, -1, T + 60_100]]);
    expect(workroomTurnLog(SESSION, store as unknown as Storage, T + 91_000).changes).toEqual([{startedAt: T + 1_000, at: T + 60_100, files: 3, added: 12, deleted: 4, exactLines: false, committed: true}]);
    // The same answer again writes nothing; a session this Mac has no record of is not created by a count.
    const writes = store.map.get(WORKROOM_TURN_LOG_KEY);
    let wrote = 0; const set = store.setItem.bind(store); store.setItem = (key, value) => { wrote++; set(key, value); };
    recordWorkroomTurnChanges(SESSION, [summary], T + 92_000, store as unknown as Storage);
    recordWorkroomTurnChanges('session-unknown-0001', [summary], T + 92_000, store as unknown as Storage);
    expect([wrote, store.map.get(WORKROOM_TURN_LOG_KEY)]).toEqual([0, writes]);
    // A later end of the same turn replaces its count; a skip is kept as a reason.
    recordWorkroomTurnChanges(SESSION, [{startedAt: T + 1_000, at: T + 70_000, skipped: 'timeout'}], T + 93_000, store as unknown as Storage);
    expect(workroomTurnLog(SESSION, store as unknown as Storage, T + 93_000).changes).toEqual([{startedAt: T + 1_000, at: T + 70_000, skipped: 'timeout'}]);
  });

  test('counts expire with the rest of the record (14 days) and malformed ones are dropped on read', () => {
    const store = new MemoryStorage();
    seed(store);
    recordWorkroomTurnChanges(SESSION, [summary], T + 91_000, store as unknown as Storage);
    expect(workroomTurnLog(SESSION, store as unknown as Storage, T + WORKROOM_TURN_LOG_MAX_AGE_MS + 100_000)).toEqual({events: [], requests: []});
    const raw = JSON.parse(store.getItem(WORKROOM_TURN_LOG_KEY)!);
    // An older build's six slots still read; a taken-at before the turn started, a non-number one or an eighth slot do not.
    raw[SESSION].changes = [[T + 1_000, 3, 12, 4, 3, -1], [T + 1_000, 'src/a.ts', 1, 1, 0, -1], [T + 1_000, 1, 1, 1, 0, 99], [T + 1_000, -1, 0, 0, 0, -1], 'x',
      [T + 1_000, 3, 12, 4, 3, -1, T + 500], [T + 1_000, 3, 12, 4, 3, -1, 'later'], [T + 1_000, 3, 12, 4, 3, -1, T + 60_100, 1]];
    store.setItem(WORKROOM_TURN_LOG_KEY, JSON.stringify(raw));
    expect(workroomTurnLog(SESSION, store as unknown as Storage, T + 91_000).changes).toEqual([{startedAt: T + 1_000, files: 3, added: 12, deleted: 4, exactLines: false, committed: true}]);
  });

  test('a row shows the count of exactly its turn, only once its end was seen', () => {
    const store = new MemoryStorage();
    seed(store);
    recordWorkroomTurnChanges(SESSION, [summary], T + 91_000, store as unknown as Storage);
    const log = workroomTurnLog(SESSION, store as unknown as Storage, T + 91_000);
    const turns = buildWorkroomTurnTimeline(log);
    expect(turns.map(turn => workroomTurnChangeText(turn.changes))).toEqual(['파일 3개 · +12 −4 이상', null]);
    expect(workroomTurnSummary(turns[0]!, T + 91_000)).toContain('완료 · 파일 3개 · +12 −4 이상');
    // The same start, but the turn is running again (output resumed after a quiet end): the earlier count is not shown.
    const reopened = buildWorkroomTurnTimeline({requests: [], changes: log.changes,
      events: [{state: 'working', since: T + 1_000, turn: 1, exact: true}, {state: 'turn-finished', since: T + 60_000, turn: 1, exact: false}, {state: 'working', since: T + 61_000, turn: 1, exact: false}]});
    expect(reopened[0]!.changes).toBeNull();
    // A request standing alone (no transition) at that very time carries no count.
    const alone = buildWorkroomTurnTimeline({events: [], requests: [{at: T + 1_000, line: '요청'}], changes: log.changes});
    expect(alone[0]!.changes).toBeNull();
    expect(workroomTurnChangeText({startedAt: 1, skipped: 'not-git'})).toBeNull();
    expect(workroomTurnChangeText({startedAt: 1, skipped: 'huge'})).toBe('변경 파일 미확인');
    expect(workroomTurnChangeText({startedAt: 1, files: 0, added: 0, deleted: 0, exactLines: true, committed: false})).toBe('변경 없음');
    expect(workroomTurnChangeLabel({files: 2, added: 0, deleted: 0, exactLines: false, committed: false})).toBe('파일 2개');
  });

  test('M5 review 4: the window keeps when a count was taken, so a quiet end\'s count never shows under the turn\'s later end', () => {
    const store = new MemoryStorage();
    // The turn ends quietly, the host counts 7 files, output resumes, and the turn then ends exactly at T + 120 s.
    recordWorkroomTurnActivity([
      {sessionId: SESSION, state: 'working', since: T + 1_000, turn: 1, exact: true},
      {sessionId: SESSION, state: 'turn-finished', since: T + 60_000, turn: 1, exact: false},
      {sessionId: SESSION, state: 'working', since: T + 61_000, turn: 1, exact: false},
      {sessionId: SESSION, state: 'turn-finished', since: T + 120_000, turn: 1, exact: true}], T + 120_000, store as unknown as Storage);
    const quiet = {startedAt: T + 1_000, at: T + 60_100, files: 7, added: 70, deleted: 0, exactLines: true, committed: false, list: []};
    const counted = {startedAt: T + 1_000, files: 7, added: 70, deleted: 0, exactLines: true, committed: false};
    const shown = () => buildWorkroomTurnTimeline(workroomTurnLog(SESSION, store as unknown as Storage, T + 150_000)).map(turn => [turn.endedAt, turn.changes]);
    // Both asks for the exact end got only the quiet end's count back (the exact end's comparison was still queued).
    recordWorkroomTurnChanges(SESSION, [quiet], T + 124_000, store as unknown as Storage);
    recordWorkroomTurnChanges(SESSION, [quiet], T + 134_000, store as unknown as Storage);
    expect(shown()).toEqual([[T + 120_000, null]]);
    // The exact end's own count, taken after it, shows — even with the same numbers as the quiet end's.
    recordWorkroomTurnChanges(SESSION, [{...quiet, at: T + 121_500}], T + 141_000, store as unknown as Storage);
    expect(shown()).toEqual([[T + 120_000, {...counted, at: T + 121_500}]]);
    // A log an older build wrote (no taken-at) attaches its count as before.
    const raw = JSON.parse(store.getItem(WORKROOM_TURN_LOG_KEY)!);
    raw[SESSION].changes = [[T + 1_000, 7, 70, 0, 0, -1]];
    store.setItem(WORKROOM_TURN_LOG_KEY, JSON.stringify(raw));
    expect(shown()).toEqual([[T + 120_000, counted]]);
    // Recording the same numbers over such an entry adds the taken-at.
    recordWorkroomTurnChanges(SESSION, [quiet], T + 142_000, store as unknown as Storage);
    expect(JSON.parse(store.getItem(WORKROOM_TURN_LOG_KEY)!)[SESSION].changes).toEqual([[T + 1_000, 7, 70, 0, 0, -1, T + 60_100]]);
    expect(shown()).toEqual([[T + 120_000, null]]);
  });
});

// Review fixes (2026-12-01): the host's reopen rule is the timeline's, an exit does not recount an ended turn, the
// person's global ignore file applies, and a count that came back late is asked for once more.
real('WorkroomTurnChanges (review fixes, real git)', () => {
  const MIN = 60_000;
  test('a quiet end that reopens within the limit takes a later end however long the turn then runs', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges({globalExcludes: null});
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000, exact: false});
    expect((await changes.read('session-0001'))[0]).toMatchObject({startedAt: 1_000, files: 0});
    // Output resumes one second later and the agent works for twelve minutes without a pause.
    changes.observe('session-0001', dir, {state: 'working', since: 5_000, exact: false});
    writeFileSync(join(dir, 'a.txt'), 'one\n'); writeFileSync(join(dir, 'b.txt'), 'keep\nmore\n');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000 + 12 * MIN, exact: false});
    expect(await changes.read('session-0001')).toEqual([expect.objectContaining({startedAt: 1_000, files: 2, added: 1, deleted: 2})]);
    // A question on screen reopens it too; the exact end closes it.
    changes.observe('session-0001', dir, {state: 'needs-answer', since: 5_000 + 12 * MIN, exact: false});
    writeFileSync(join(dir, 'src/c.ts'), 'answered\n');
    changes.observe('session-0001', dir, end(4_000 + 30 * MIN));
    expect((await changes.read('session-0001'))[0]).toMatchObject({startedAt: 1_000, files: 3});
  });

  test('output first seen again after the limit does not reopen the turn', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges({globalExcludes: null});
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000, exact: false});
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'typed in the terminal much later\n');
    changes.observe('session-0001', dir, {state: 'working', since: 4_000 + 11 * MIN, exact: false});
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000 + 12 * MIN, exact: false});
    expect(await changes.read('session-0001')).toEqual([expect.objectContaining({startedAt: 1_000, files: 0})]);
  });

  test('closing the Workroom after a quiet end keeps that count; a turn still running is counted at the exit', async () => {
    const dir = repo(), changes = new WorkroomTurnChanges({globalExcludes: null});
    changes.observe('session-0001', dir, start(1_000));
    await changes.read('session-0001');
    writeFileSync(join(dir, 'a.txt'), 'one\n');
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000, exact: false});
    expect((await changes.read('session-0001'))[0]).toMatchObject({files: 1});
    // The person edits by hand, then closes the Workroom four minutes later.
    writeFileSync(join(dir, 'b.txt'), 'by hand\n'); writeFileSync(join(dir, 'src/c.ts'), 'by hand\n');
    changes.observe('session-0001', dir, {state: 'exited', since: 4_000 + 4 * MIN, exact: true});
    expect(await changes.read('session-0001')).toEqual([expect.objectContaining({startedAt: 1_000, files: 1})]);
    // The exit closed it: nothing later is this turn's.
    changes.observe('session-0001', dir, {state: 'turn-finished', since: 4_000 + 5 * MIN, exact: false});
    expect((await changes.read('session-0001'))[0]).toMatchObject({files: 1});
    const other = repo();
    changes.observe('session-0002', other, start(1_000));
    await changes.read('session-0002');
    writeFileSync(join(other, 'new.txt'), 'x\n');
    changes.observe('session-0002', other, {state: 'exited', since: 2_000, exact: true});
    expect((await changes.read('session-0002'))[0]!.list).toEqual([{path: 'new.txt', added: 1, deleted: 0, note: 'new'}]);
  });

  test('a file the person ignores globally is not a new file: core.excludesFile, or the default ~/.config/git/ignore', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentstoz-turn-home-')); dirs.push(home);
    writeFileSync(join(home, '.gitconfig'), '[core]\n\texcludesFile = ~/.gitignore_global\n\tfsmonitor = touch pwned\n[alias]\n\tls-files = !touch pwned\n');
    writeFileSync(join(home, '.gitignore_global'), '.DS_Store\n.venv/\n');
    const configured = createWorkroomTurnGlobalExcludes({home, xdgConfigHome: null});
    expect(await configured(1_500)).toBe(join(home, '.gitignore_global'));
    const turn = async (globalExcludes: WorkroomTurnGlobalExcludes | null) => {
      const dir = repo(), changes = new WorkroomTurnChanges({globalExcludes});
      changes.observe('session-0001', dir, start(1_000));
      await changes.read('session-0001');
      writeFileSync(join(dir, '.DS_Store'), 'finder\n');
      mkdirSync(join(dir, '.venv/lib'), {recursive: true}); writeFileSync(join(dir, '.venv/lib/site.py'), 'x\n');
      writeFileSync(join(dir, 'new.txt'), 'x\n');
      changes.observe('session-0001', dir, end(2_000));
      const summary = (await changes.read('session-0001'))[0]!;
      expect(() => statSync(join(dir, 'pwned'))).toThrow(); // nothing else of the global config applies
      return summary.list!.map(item => item.path);
    };
    expect(await turn(configured)).toEqual(['new.txt']);
    expect(await turn(null)).toEqual(['.DS_Store', '.venv/lib/site.py', 'new.txt']);
    // No core.excludesFile: the default places.
    const plain = mkdtempSync(join(tmpdir(), 'agentstoz-turn-home-')); dirs.push(plain);
    mkdirSync(join(plain, '.config/git'), {recursive: true}); writeFileSync(join(plain, '.config/git/ignore'), '.DS_Store\n.venv/\n');
    const fallback = createWorkroomTurnGlobalExcludes({home: plain, xdgConfigHome: null});
    expect(await fallback(1_500)).toBe(join(plain, '.config/git/ignore'));
    expect(await turn(fallback)).toEqual(['new.txt']);
    expect(await createWorkroomTurnGlobalExcludes({home: plain, xdgConfigHome: '/xdg'})(1_500)).toBe('/xdg/git/ignore');
    // Unusable answers apply nothing rather than guess: no home, a relative path. No binary: the default place.
    expect(await createWorkroomTurnGlobalExcludes({home: null})(1_500)).toBeNull();
    expect(await createWorkroomTurnGlobalExcludes({home: plain, xdgConfigHome: null, executable: () => null})(1_500)).toBe(join(plain, '.config/git/ignore'));
    writeFileSync(join(plain, '.gitconfig'), '[core]\n\texcludesFile = relative/ignore\n');
    expect(await fallback(1_500)).toBeNull();
  });
});

describe('asking the host for a count (window)', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const answer = (...turns: {startedAt: number; at: number}[]) => ({turnChanges: {sessionId: 'session-ask-0001', turns: turns.map(turn => ({...turn, files: 1, added: 1, deleted: 0, exactLines: true, committed: false, list: []}))}});
  test('an end whose count is not in the answer is asked for once more, later, and never a third time', async () => {
    const replies: unknown[] = [answer(), answer({startedAt: 10, at: 25})], later: {work: () => void; ms: number}[] = [];
    let calls = 0;
    setWorkroomTurnChangesTransportForTests(async () => { calls++; return replies.shift() ?? answer(); });
    try {
      const ended = [{startedAt: 10, endedAt: 20}];
      askWorkroomTurnChanges('session-ask-0001', ended, (work, ms) => later.push({work, ms}));
      await settle();
      expect(calls).toBe(1);
      expect(later.map(item => item.ms)).toEqual([WORKROOM_TURN_CHANGE_RETRY_MS]);
      // The same end seen again on a re-render asks nothing.
      askWorkroomTurnChanges('session-ask-0001', ended, (work, ms) => later.push({work, ms}));
      await settle();
      expect([calls, later.length]).toEqual([1, 1]);
      later[0]!.work();
      await settle();
      expect([calls, later.length]).toEqual([2, 1]);
    } finally { setWorkroomTurnChangesTransportForTests(null); }
  });

  test('a complete answer asks once; a count taken before this end (a reopened turn) or a host that did not answer gets the one retry', async () => {
    const later: number[] = [];
    let calls = 0, reply: () => unknown = () => answer({startedAt: 10, at: 25});
    setWorkroomTurnChangesTransportForTests(async () => { calls++; return reply(); });
    try {
      askWorkroomTurnChanges('session-ask-0001', [{startedAt: 10, endedAt: 20}], (_work, ms) => later.push(ms));
      await settle();
      expect([calls, later.length]).toEqual([1, 0]);
      // The turn reopened and ended again at 900: the answer still holds the count taken at 25.
      askWorkroomTurnChanges('session-ask-0001', [{startedAt: 10, endedAt: 900}], (_work, ms) => later.push(ms));
      await settle();
      expect([calls, later.length]).toEqual([2, 1]);
      reply = () => { throw new Error('offline'); };
      askWorkroomTurnChanges('session-ask-0001', [{startedAt: 1_000, endedAt: 2_000}], (_work, ms) => later.push(ms));
      await settle();
      expect([calls, later.length]).toEqual([3, 2]);
    } finally { setWorkroomTurnChangesTransportForTests(null); }
  });
});
