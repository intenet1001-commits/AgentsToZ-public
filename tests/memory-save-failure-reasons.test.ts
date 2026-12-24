import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractProjectMemorySection, runWithTimeout, validatePreparedProjectMemoryUpdate } from '../project-memory-server';
import { MEMORY_SAVE_PROBLEM_TEXT, MEMORY_SAVE_PROBLEMS, memorySaveErrorCode, memorySaveFailureLogLine, memorySaveProblem,
  memorySaveProblemText } from '../src/memorySaveProblem';
import { memorySaveRecoveryPrompt } from '../src/memorySaveNoticeRecovery';
import { performMemorySaveNoticeRecovery } from '../src/memorySaveNoticeRecoveryRoute';

// 2026-11-07: a 「세션 기억하기」 for Test1111111111 ended as 「기억 저장 상태에 확인이 필요합니다. 워크룸에서 원인을 확인하세요」.
// Every failure but an AI process exit was that one sentence, the server logged nothing, and the Workroom it pointed to
// had nothing to read. A timeout, a rejected AI answer and a busy lock now say what happened and what to do next.
const root = join(import.meta.dir, '..');
const scratch: string[] = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('a failed memory save names its kind', () => {
  test('known server codes map to their own kind; anything else stays unexplained, never guessed', () => {
    const cases: [string, string][] = [
      ['PROJECT_MEMORY_AGENT_FAILED', 'agent'], ['PROJECT_MEMORY_COMMAND_TIMEOUT', 'timeout'],
      ['PROJECT_MEMORY_AGENT_OUTPUT_INVALID', 'output'], ['PROJECT_MEMORY_UNSAFE_AGENT_OUTPUT', 'output'],
      ['PROJECT_MEMORY_TOO_LARGE', 'output'], ['PROJECT_MEMORY_TRANSCRIPT_INCOMPLETE', 'transcript'],
      ['PROJECT_MEMORY_LOCAL_CHANGED', 'changed'], ['WORKSPACE_LEASE_BUSY', 'busy'],
      ['WORKSPACE_LEASE_RECOVERY_REQUIRED', 'lock'], ['PROJECT_MEMORY_SESSION_RECOVERY_REQUIRED', 'recovery'],
      ['PROJECT_MEMORY_DOCUMENT_RECOVERY_REQUIRED', 'recovery'],
    ];
    for (const [code, problem] of cases) expect(memorySaveProblem({ code })).toBe(problem as never);
    expect(memorySaveProblem({ code: 'PROJECT_MEMORY_AGENT_FAILED', preflightConflict: true })).toBe('conflict');
    for (const code of [undefined, 'SOMETHING_NEW', 'toString', '__proto__', 'constructor', 42, 'a b'])
      expect(memorySaveProblem({ code })).toBe('state');
  });

  test('every kind has fixed text, and only an unexplained failure shows its code', () => {
    expect([...MEMORY_SAVE_PROBLEMS].sort() as string[]).toEqual(Object.keys(MEMORY_SAVE_PROBLEM_TEXT).sort());
    for (const problem of MEMORY_SAVE_PROBLEMS) expect(MEMORY_SAVE_PROBLEM_TEXT[problem].length).toBeGreaterThan(10);
    expect(memorySaveProblemText('state', 'SOMETHING_NEW')).toBe(`${MEMORY_SAVE_PROBLEM_TEXT.state} (코드 SOMETHING_NEW)`);
    expect(memorySaveProblemText('timeout', 'PROJECT_MEMORY_COMMAND_TIMEOUT')).toBe(MEMORY_SAVE_PROBLEM_TEXT.timeout);
    // A message is never shown as a code.
    for (const bad of ['장기기억이 바뀌었습니다', 'A', 'lower_case', 'X'.repeat(70), 'CODE\nINJECT'])
      expect(memorySaveProblemText('state', bad)).toBe(MEMORY_SAVE_PROBLEM_TEXT.state);
    expect(memorySaveErrorCode('PROJECT_MEMORY_LOCAL_CHANGED')).toBe('PROJECT_MEMORY_LOCAL_CHANGED');
    // The old catch-all no longer sends people to a Workroom with nothing to read.
    expect(MEMORY_SAVE_PROBLEM_TEXT.state).not.toContain('워크룸에서 원인을 확인하세요');
  });

  test('the dock and the save keep the code, and the dock shows the code-aware text', () => {
    const unsaved = readFileSync(join(root, 'src/unsavedSessionMemory.ts'), 'utf8');
    expect(unsaved).toContain('code=memorySaveFailureCode(data)');
    expect(unsaved).toContain("code:'MEMORY_STATUS_UNREADABLE'");
    expect(unsaved.match(/return failedSave\(data\)/g)?.length).toBe(2);
    const notice = readFileSync(join(root, 'src/AutomaticSaveNotice.tsx'), 'utf8');
    expect(notice).toContain('memorySaveProblemText(i.problem??');
    expect(notice).not.toContain('MEMORY_SAVE_PROBLEM_TEXT[');
  });
});

describe('the server says which step failed', () => {
  test('an AI answer that is not a memory document is coded, not a bare Error', () => {
    const current = '# Project Core Memory\n\n## Decisions\n\n- kept\n';
    const prepared = { current, sessions: '', today: '2026-11-07', targetedTitle: null, targetedSection: null, previousIdentity: current };
    expect(() => validatePreparedProjectMemoryUpdate(prepared as never, 'I could not do that.'))
      .toThrow(expect.objectContaining({ code: 'PROJECT_MEMORY_AGENT_OUTPUT_INVALID' }));
    expect(() => extractProjectMemorySection('no heading here', 'Decisions'))
      .toThrow(expect.objectContaining({ code: 'PROJECT_MEMORY_AGENT_OUTPUT_INVALID' }));
    expect(() => extractProjectMemorySection('## Decisions\n- a\n\n## Other\n- b\n', 'Decisions'))
      .toThrow(expect.objectContaining({ code: 'PROJECT_MEMORY_AGENT_OUTPUT_INVALID' }));
  });

  test('a command that runs out of time is coded as a timeout and still reaped', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'memory-timeout-code-'));
    scratch.push(directory);
    const started = Date.now();
    const error = await runWithTimeout([process.execPath, '--no-env-file', '-e', 'setInterval(()=>{},1000)'], directory, 300)
      .then(() => null, (cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'PROJECT_MEMORY_COMMAND_TIMEOUT' });
    expect(memorySaveProblem(error as { code: string })).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test('each failed manual save leaves one bounded log line with its code', () => {
    const line = memorySaveFailureLogLine('manual session-end',
      Object.assign(new Error('AI 기억 업데이트가 300초를 초과했습니다.\n두 번째 줄'), { code: 'PROJECT_MEMORY_COMMAND_TIMEOUT', name: 'ProjectMemoryError' }));
    expect(line).toBe('[ProjectMemory] manual session-end save failed code=PROJECT_MEMORY_COMMAND_TIMEOUT ProjectMemoryError: AI 기억 업데이트가 300초를 초과했습니다. 두 번째 줄');
    expect(memorySaveFailureLogLine('manual session-end', new Error('x'.repeat(1000))).length).toBeLessThan(330);
    expect(memorySaveFailureLogLine('manual session-end', new Error('plain'))).toContain('code=uncoded Error: plain');
    expect(memorySaveFailureLogLine('manual session-end', Object.assign(new Error('fixed'), { code: 'PROJECT_MEMORY_AGENT_FAILED', exitCode: 1 })))
      .toContain('code=PROJECT_MEMORY_AGENT_FAILED exit=1 ');
    expect(memorySaveFailureLogLine('manual session-end', 'thrown text')).toContain('code=uncoded string: thrown text');
    const api = readFileSync(join(root, 'api-server.ts'), 'utf8');
    const route = api.slice(api.indexOf('if (url.pathname === "/api/project-memory/session-end"'), api.indexOf('if (url.pathname === "/api/detect-port"'));
    const log = route.indexOf("console.error(memorySaveFailureLogLine('manual session-end', error));");
    expect(log).toBeGreaterThan(route.indexOf('} catch (error: any) {'));
    expect(log).toBeLessThan(route.indexOf('workspaceLeaseHttpResponse(error, headers)'));
  });
});

describe('「확인·해결」 starts from the recorded cause', () => {
  test('the Workroom prompt carries the code and where its log line is', () => {
    const prompt = memorySaveRecoveryPrompt('state', 'SOMETHING_NEW');
    expect(prompt).toContain('실패 코드: SOMETHING_NEW');
    expect(prompt).toContain('logs/api-sidecar.log');
    expect(prompt).toContain('[ProjectMemory] … save failed code=');
    expect(memorySaveRecoveryPrompt('timeout')).toContain('메모리·스왑');
    expect(memorySaveRecoveryPrompt('state', 'not a code')).not.toContain('실패 코드: ');
  });

  test('the recovery route admits the new kinds and a code, and refuses anything shaped like a message', async () => {
    const prompts: string[] = [];
    const perform = async (request: { prompt?: string; targetId?: string; agent?: string }) => {
      prompts.push(request.prompt ?? '');
      return { session: { id: 's1', targetId: request.targetId, agent: request.agent } } as never;
    };
    const start = { operation: 'start', requestId: 'request-0001', targetId: 'target-0001', agent: 'claude' };
    for (const problem of MEMORY_SAVE_PROBLEMS) {
      if(problem!=='control-review')await performMemorySaveNoticeRecovery({ ...start, problem }, perform);
    }
    await performMemorySaveNoticeRecovery({ ...start, problem: 'state', code: 'SOMETHING_NEW' }, perform);
    expect(prompts.at(-1)).toContain('실패 코드: SOMETHING_NEW');
    for (const code of ['장기기억', 'lower', 'A', 1, null])
      await expect(performMemorySaveNoticeRecovery({ ...start, problem: 'state', code }, perform)).rejects.toMatchObject({ code: 'MEMORY_RECOVERY_INPUT_INVALID' });
    await expect(performMemorySaveNoticeRecovery({ ...start, problem: 'unheard-of' }, perform)).rejects.toMatchObject({ code: 'MEMORY_RECOVERY_INPUT_INVALID' });
    await expect(performMemorySaveNoticeRecovery({ operation: 'list', requestId: 'request-0002', targetId: 'target-0001', agent: 'claude', code: 'X_Y_Z' }, perform))
      .rejects.toMatchObject({ code: 'MEMORY_RECOVERY_INPUT_INVALID' });
  });

  test('a protected OPS review outcome cannot launch a diagnostic Workroom',async()=>{
    const start={operation:'start',requestId:'request-0001',targetId:'target-0001',agent:'claude'};
    const perform=async()=>{throw Error('Unexpected Workroom launch');};
    for(const failure of [{problem:'control-review'},{problem:'state',code:'CONTROL_PROFILE_REVIEW_REQUIRED'}]){
      await expect(performMemorySaveNoticeRecovery({...start,...failure},perform))
        .rejects.toMatchObject({code:'MEMORY_RECOVERY_INPUT_INVALID',status:400});
    }
  });
});
