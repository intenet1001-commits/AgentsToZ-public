import {afterEach, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {AiTerminalServerResponseError} from '../src/aiTerminalClient';
import {quickBranchName, quickBranchPending, quickCreateBlock, quickCreateFailure, quickFlyingText, quickOptionsNotGit, quickStartWorktrees, quickUnknownLateText, quickUnknownText} from '../src/workroomQuickBranch';
import {normalizeWorkroomBranchName, workroomWorktreeDirName, type WorkroomStartFromWorktree} from '../src/workroomStartFrom';
import {splitWorkroomLaunchChoices, WORKROOM_LAUNCH_ALL_HIDDEN_TEXT} from '../src/workroomDefaultAgent';
import {WORKROOM_LAUNCH_CHOICES} from '../src/hermesVariants';

afterEach(() => quickBranchPending.clearForTests());

test('the made branch name is az/MMDD-HHmm-xxxx and passes both name checks', () => {
  const name = quickBranchName(new Date(2026, 11, 5, 9, 7), () => 0.5);
  expect(name).toBe('az/1205-0907-iiii');
  expect(normalizeWorkroomBranchName(name)).toBe(name);
  expect(() => workroomWorktreeDirName(name)).not.toThrow();
  const names = new Set(Array.from({length: 50}, () => quickBranchName()));
  for (const value of names) expect(value).toMatch(/^az\/\d{4}-\d{4}-[0-9a-z]{4}$/);
  expect(names.size).toBeGreaterThan(40);
  // Edge of the random range stays inside the alphabet.
  expect(quickBranchName(new Date(2026, 0, 1, 0, 0), () => 0.999999)).toBe('az/0101-0000-zzzz');
});

test('an unanswered name is kept per project until success or 「새 이름」', () => {
  expect(quickBranchPending.get('p1')).toBeNull();
  quickBranchPending.remember('p1', 'az/1205-0907-abcd');
  expect(quickBranchPending.get('p1')).toBe('az/1205-0907-abcd');
  expect(quickBranchPending.get('p2')).toBeNull();
  quickBranchPending.forget('p1');
  expect(quickBranchPending.get('p1')).toBeNull();
});

// Review 2026-12-05: a popover reopened while its create is still out said 'result unknown' for a request only in flight.
test('the kept name says whether its request is still out, unanswered or made-but-unlisted, and tells listeners', () => {
  let heard = 0;
  const off = quickBranchPending.subscribe(() => heard++);
  try {
    const before = quickBranchPending.version();
    quickBranchPending.remember('p1', 'az/1205-0907-abcd');
    expect(quickBranchPending.state('p1')).toBe('flying');
    quickBranchPending.settle('p1', 'unknown');
    expect([quickBranchPending.get('p1'), quickBranchPending.state('p1')]).toEqual(['az/1205-0907-abcd', 'unknown']);
    quickBranchPending.settle('p1', 'made');
    expect(quickBranchPending.state('p1')).toBe('made');
    // Settling a name nobody kept does nothing (a 「새 이름」 pressed meanwhile wins).
    quickBranchPending.settle('p2', 'unknown');
    expect(quickBranchPending.state('p2')).toBeNull();
    quickBranchPending.forget('p1');
    quickBranchPending.forget('p1');
    expect(quickBranchPending.state('p1')).toBeNull();
    expect(heard).toBe(4);
    expect(quickBranchPending.version()).toBe(before + 4);
  } finally { off(); }
  quickBranchPending.remember('p3', 'az/x');
  expect(heard).toBe(4);
});

// Review 2026-12-05: every failure read 'result unknown', a definite host refusal included.
test('a failed create: a refusal the host sends before any change, made-but-unlisted, or unknown', () => {
  const host = (code: string | undefined, message = 'host sentence') => { const error = new AiTerminalServerResponseError(message); if (code) error.code = code; return error; };
  for (const code of ['WORKROOM_START_FROM_INVALID', 'WORKROOM_START_FROM_WORKTREE_LIMIT', 'WORKROOM_START_FROM_PATH_TAKEN', 'WORKROOM_START_FROM_GIT_UNREADABLE',
    'WORKSPACE_LEASE_BUSY', 'WORKSPACE_LEASE_RECOVERY_REQUIRED']) expect(quickCreateFailure(host(code)), code).toBe('refused');
  for (const code of ['WORKROOM_START_FROM_CREATED_UNLISTED', 'WORKROOM_START_FROM_EXISTING_UNLISTED']) expect(quickCreateFailure(host(code)), code).toBe('made');
  // A timeout, a failed git step, an unknown code, a host answer without a code, a lost answer, a network error: unknown.
  for (const code of ['WORKROOM_START_FROM_TIMEOUT', 'WORKROOM_START_FROM_GIT_FAILED', 'AGENT_RUNTIME_TARGET_NOT_FOUND', 'SOMETHING_NEW', undefined])
    expect(quickCreateFailure(host(code)), String(code)).toBe('unknown');
  expect(quickCreateFailure(new Error('응답 형식이 올바르지 않습니다'))).toBe('unknown');
  expect(quickCreateFailure(new TypeError('Failed to fetch'))).toBe('unknown');
  expect(quickCreateFailure(Object.assign(new Error('x'), {code: 'WORKROOM_START_FROM_WORKTREE_LIMIT'}))).toBe('unknown');
  expect(quickCreateFailure(null)).toBe('unknown');
  // The options read: only a folder that is not a Git repository turns creating off.
  expect(quickOptionsNotGit(host('WORKROOM_START_FROM_GIT_UNREADABLE'))).toBe(true);
  expect(quickOptionsNotGit(host('WORKROOM_START_FROM_TIMEOUT'))).toBe(false);
  expect(quickOptionsNotGit(new Error('WORKROOM_START_FROM_GIT_UNREADABLE'))).toBe(false);
  // An unknown result that arrives after the popover closed names the same reuse path as the popover's note.
  expect(quickUnknownLateText('az/1205-0907-abcd')).toContain('「az/1205-0907-abcd」');
  expect(quickUnknownLateText('az/1205-0907-abcd')).toContain('같은 이름으로 다시 누르면');
  expect(quickUnknownLateText('az/1205-0907-abcd')).not.toContain('다시 만들지 말고');
});

test('existing worktrees offer the quick-start ones first, newest name first, at most six', () => {
  const item = (branch: string | null): WorkroomStartFromWorktree => ({targetId: `t-${branch}`, label: branch ?? 'detached', branch, locked: false});
  const list = [item('feature/x'), item('az/1201-1000-aaaa'), item(null), item('az/1205-0900-bbbb'), item('main-fix')];
  expect(quickStartWorktrees(list).map(entry => entry.branch)).toEqual(['az/1205-0900-bbbb', 'az/1201-1000-aaaa', 'main-fix', 'feature/x', null]);
  expect(quickStartWorktrees(Array.from({length: 9}, (_, i) => item(`b${i}`)))).toHaveLength(6);
});

test('one-click AI buttons: default first, three shown, the rest behind 「⋯」, hidden AIs dropped', () => {
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, null)).toEqual({front: ['codex', 'claude', 'hermes'], rest: ['hermes:claude', 'hermes:codex', 'agy'], allHidden: false});
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'agy')).toEqual({front: ['agy', 'codex', 'claude'], rest: ['hermes', 'hermes:claude', 'hermes:codex'], allHidden: false});
  // A hidden default is not forced back.
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'claude', choice => !choice.startsWith('claude')).front).toEqual(['codex', 'hermes', 'hermes:claude']);
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'unknown').front[0]).toBe('codex');
});

// Review 2026-12-05: hiding every AI left a worktree row with no Workroom button and the popover with an empty group.
test('with every AI hidden, the default (or Codex) stays as the one button and says so', () => {
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'claude', () => false)).toEqual({front: ['claude'], rest: [], allHidden: true});
  expect(splitWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, null, () => false)).toEqual({front: ['codex'], rest: [], allHidden: true});
  expect(splitWorkroomLaunchChoices([] as string[], null, () => false)).toEqual({front: [], rest: [], allHidden: false});
  expect(WORKROOM_LAUNCH_ALL_HIDDEN_TEXT).toContain('「표시할 AI 고르기」');
  for (const file of ['../src/ProjectQuickWorktreeStart.tsx', '../src/ProjectLaunchActions.tsx'])
    expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).toContain('{WORKROOM_LAUNCH_ALL_HIDDEN_TEXT}');
});

test('the popover never resends an unanswered create and keeps one start per press (source shape)', () => {
  const source = readFileSync(new URL('../src/ProjectQuickWorktreeStart.tsx', import.meta.url), 'utf8');
  // The name is remembered before asking, forgotten only after a confirmed answer.
  expect(source.indexOf('quickBranchPending.remember(project.id, name)')).toBeLessThan(source.indexOf('requestWorkroomStartFromWorktree({targetId: project.id, branch: name})'));
  expect(source.indexOf('requestWorkroomStartFromWorktree({targetId: project.id, branch: name})')).toBeLessThan(source.indexOf('quickBranchPending.forget(project.id);\n'));
  expect(source).not.toMatch(/setTimeout|setInterval/);
  // One request per press, and no new worktree while this project's earlier create is still out (a reopened popover).
  expect(source).toContain('if (busy || block) return;');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain('await openProjectTarget({targetId, label, agent, variant, bypassPermissions}, projectTargetOpenDeps);');
  expect(app).toContain('data-testid="sidebar-quick-worktree"');
});

// Review 2026-12-05: a start finishing after its popover closed closed whichever popover was open then (another project's),
// and a failure it met then was lost. It still opens what was pressed; the window says a late failure.
test('a create that outlives its popover never closes another one, still opens, and says a late failure (source shape)', () => {
  const source = readFileSync(new URL('../src/ProjectQuickWorktreeStart.tsx', import.meta.url), 'utf8');
  expect(source).toContain('const close = () => { if (mounted.current) onClose(); };');
  // Every close after an await goes through the mounted check.
  expect(source.match(/onOpen\([^;]*\); close\(\); \}/g)?.length).toBe(2);
  expect(source).not.toMatch(/onOpen\([^;]*\); onClose\(\)/);
  expect(source).not.toContain('if (!mounted.current) return;');
  expect(source).toContain("else onLateError?.(`${project.name} · ${text}`)");
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  expect(app).toContain("onClose={closeQuickWorktree} onLateError={message => showToast(message, 'error')}");
});

// Re-review 2026-12-06: the limit disabled the 「press again with the same name」 path the note pointed at, and a create
// still out held back a start in an existing worktree that it does not touch.
test('what holds the AI buttons back: a kept name still asks at the limit, an existing worktree starts during a create', () => {
  const base = {existing: false, notGit: false, flying: false, mayCreateNew: true as boolean | null, reuseKept: false};
  expect(quickCreateBlock(base)).toBeNull();
  expect(quickCreateBlock({...base, mayCreateNew: null})).toBeNull(); // not read yet: the host checks when asked
  expect(quickCreateBlock({...base, mayCreateNew: false})).toBe('limit');
  // The kept name of an unknown or made answer is a reuse ask, answered before the host's limit check.
  expect(quickCreateBlock({...base, mayCreateNew: false, reuseKept: true})).toBeNull();
  expect(quickCreateBlock({...base, notGit: true, reuseKept: true})).toBe('not-git');
  expect(quickCreateBlock({...base, flying: true})).toBe('flying');
  // An existing worktree makes nothing: neither the limit nor another create still out holds it back.
  expect(quickCreateBlock({...base, existing: true, flying: true, mayCreateNew: false})).toBeNull();
  // The unknown note never promises a new worktree at the limit, and the in-flight note says what still works.
  expect(quickUnknownText(false)).toContain('아니면 새로 만듭니다');
  expect(quickUnknownText(true)).not.toContain('아니면 새로 만듭니다');
  expect(quickUnknownText(true)).toContain('같은 이름으로 다시 누르면 이미 만들어진 워크트리를 다시 씁니다');
  expect(quickUnknownText(true)).toContain('워크트리 한도');
  expect(quickFlyingText('az/1205-0907-iiii', true)).toContain('「기존 워크트리」에서는 바로 시작할 수 있습니다');
  expect(quickFlyingText('az/1205-0907-iiii', false)).not.toContain('기존 워크트리');
  const source = readFileSync(new URL('../src/ProjectQuickWorktreeStart.tsx', import.meta.url), 'utf8');
  expect(source).toContain('disabled={!!busy || block !== null || unavailable(choice)}');
  expect(source).not.toContain('cannotCreate');
});

// Re-review 2026-12-06: focus went to a disabled primary AI (or a disabled first revealed AI) and so to <body>.
test('the keyboard lands on a control that can act, else on the dialog, and 「⋯」 skips a disabled AI (source shape)', () => {
  const popover = readFileSync(new URL('../src/ProjectQuickWorktreeStart.tsx', import.meta.url), 'utf8');
  expect(popover).toContain('role="dialog" tabIndex={-1}');
  expect(popover).toContain("usable('[data-quick-primary=\"true\"]') ?? usable('.quick-worktree-ais button')");
  expect(popover).toContain("?? usable('[data-testid=\"quick-worktree-existing\"]') ?? usable('[data-testid=\"quick-worktree-branch\"]') ?? node;");
  expect(popover).toContain("put(usable('[data-quick-revealed=\"true\"]') ?? best());");
  expect(popover).toContain('disabled={!!busy || block !== null} onClick={() => { revealing.current = true; setMoreOpen(true); }}');
  const row = readFileSync(new URL('../src/ProjectLaunchActions.tsx', import.meta.url), 'utf8');
  expect(row).toContain("(usable('[data-revealed=\"true\"]') ?? usable('[data-choice]') ?? usable('button'))?.focus({preventScroll: true});");
  expect(row).not.toContain('revealRef');
});

// Re-review follow-up 2026-12-06: the options settling moved the keyboard back to the default AI after 「⋯」 (the next Enter
// started an AI the person did not pick), and out of the name field mid-word. Behaviour: tests/project-workroom-start.e2e.mjs.
test('where the person puts the keyboard stays theirs: only an untouched name field moves once (source shape)', () => {
  const popover = readFileSync(new URL('../src/ProjectQuickWorktreeStart.tsx', import.meta.url), 'utf8');
  // 「⋯」 ends the one move from a stand-in, and that move leaves only the name field, never an AI.
  expect(popover).toContain("revealing.current = false; standInDone.current = true; put(usable('[data-quick-revealed=\"true\"]') ?? best());");
  expect(popover).toContain("active.matches('[data-testid=\"quick-worktree-branch\"]')");
  // A key, typing, a pointer press or another focus in the popover ends the automatic pick.
  expect(popover).toContain('onKeyDown={personActed} onInput={personActed} onFocus={event => { if (event.target !== autoFocus.current) personActed(); }}');
  expect(popover).toContain('onPointerDown={event => { event.stopPropagation(); personActed(); }}');
  expect(popover).not.toContain('settledPick');
});
