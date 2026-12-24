import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {WorkroomTurnProgressTracker, WORKROOM_TURN_PROGRESS_FILES, WORKROOM_TURN_PROGRESS_SESSIONS, workroomNoteLine} from '../src/workroomTurnProgress';
import {workroomLiveWire, workroomConversationLiveWire, normalizeWorkroomConversation, workroomLiveRedact} from '../src/workroomPhoneTurnsProtocol';

const S = '11111111-1111-4111-8111-111111111111';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/workroom-activity/${name}`, import.meta.url), 'utf8');
const T0 = Date.parse('2026-12-05T10:00:00.000Z');

describe('M3 turn progress from the CLI transcript', () => {
  test('Claude: tools by kind, distinct files, failures, the task list, the interim note and the compaction', () => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.ingest(S, 'claude', fixture('claude-progress.jsonl'));
    const {progress, compaction} = tracker.snapshot(S);
    expect(progress).toEqual({note: '이제 테스트를 돌립니다', noteAt: T0 + 14_000, steps: {done: 1, total: 2, current: '테스트 돌리는 중'},
      tools: {commands: 2, edits: 3, reads: 2, other: 1, failed: 1}, files: 2, partial: false});
    expect(compaction).toEqual({at: T0 + 16_000, trigger: 'manual', beforeTokens: 152_000, afterTokens: 18_000});
  });

  test('Codex: commands with their failures, file changes, other tools, commentary, the plan and the compaction', () => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.ingest(S, 'codex', fixture('codex-progress.jsonl'));
    const {progress, compaction} = tracker.snapshot(S);
    expect(progress).toEqual({note: '테스트를 돌리겠습니다', noteAt: T0 + 3_000, steps: {done: 1, total: 3, current: '테스트 돌리기'},
      tools: {commands: 2, edits: 1, reads: 0, other: 1, failed: 1}, files: 2, partial: false});
    expect(compaction).toEqual({at: T0 + 9_000, trigger: null, beforeTokens: null, afterTokens: null});
  });

  test('nothing private reaches the result: no thinking, command, tool input or output, path or final answer', () => {
    for (const [agent, name] of [['claude', 'claude-progress.jsonl'], ['codex', 'codex-progress.jsonl']] as const) {
      const tracker = new WorkroomTurnProgressTracker();
      tracker.beginTurn(S, T0);
      tracker.ingest(S, agent, fixture(name));
      const {progress, compaction} = tracker.snapshot(S);
      const live = workroomLiveWire({state: 'working', since: T0, exact: true, lastOutputAt: T0 + 1, turn: {...progress!, index: 1}, compaction}, T0 + 60_000);
      const wire = JSON.stringify(workroomConversationLiveWire({turns: [{index: 1, request: '요청', startedAt: T0, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false}], earlier: 0}, T0 + 60_000, live));
      expect(wire).not.toContain('SECRET');
      expect(wire).not.toContain('/Users/');
      expect(normalizeWorkroomConversation(JSON.parse(wire), true, true, true, true).live!.turn!.tools.commands).toBe(2);
    }
  });

  test('the note is a message that also calls a tool, in either row order; a text-only message is not a note', () => {
    const row = (type: string, id: string, at: number, block: object) => JSON.stringify({type, timestamp: new Date(at).toISOString(), message: {id, content: [block]}});
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.ingest(S, 'claude', [
      row('assistant', 'm1', T0 + 1000, {type: 'tool_use', id: 't1', name: 'Bash', input: {command: 'ls'}}),
      row('assistant', 'm1', T0 + 1000, {type: 'text', text: '뒤에 온 설명'}),
      row('assistant', 'm2', T0 + 2000, {type: 'text', text: '마지막 답 같은 글'}),
    ].join('\n') + '\n');
    expect(tracker.snapshot(S).progress!.note).toBe('뒤에 온 설명');
    expect(workroomNoteLine('\n\n### 제목 줄\n본문')).toBe('제목 줄');
    expect(workroomNoteLine('**굵게** 쓴 줄')).toBe('굵게 쓴 줄');
  });

  test('a turn begins at zero; rows stamped before it do not count; the task list and the compaction stay', () => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.ingest(S, 'claude', fixture('claude-progress.jsonl'));
    tracker.beginTurn(S, T0 + 60_000);
    // Until the poller reads for the new turn its counts are unknown (re-review R7); a read with no new row gives zero.
    expect(tracker.snapshot(S).progress).toBeNull();
    tracker.ingest(S, 'claude', '');
    let {progress, compaction} = tracker.snapshot(S);
    expect(progress).toEqual({note: null, noteAt: null, steps: null, tools: {commands: 0, edits: 0, reads: 0, other: 0, failed: 0}, files: 0, partial: false});
    expect(compaction?.trigger).toBe('manual');
    // A late read of the earlier turn's rows changes nothing.
    tracker.ingest(S, 'claude', fixture('claude-progress.jsonl'));
    ({progress} = tracker.snapshot(S));
    expect(progress!.tools).toEqual({commands: 0, edits: 0, reads: 0, other: 0, failed: 0});
    // The list the earlier turn built is still the session's; this turn shows it once it touches it.
    tracker.ingest(S, 'claude', JSON.stringify({type: 'assistant', timestamp: new Date(T0 + 61_000).toISOString(), message: {id: 'mx', content: [{type: 'tool_use', id: 'u9', name: 'TaskUpdate', input: {taskId: '2', status: 'completed'}}]}}) + '\n');
    expect(tracker.snapshot(S).progress!.steps).toEqual({done: 2, total: 2, current: null});
  });

  test('the board: working from rest begins a turn, an answered question does not; a second signal soon after is the same turn', () => {
    const tracker = new WorkroomTurnProgressTracker();
    const bash = (at: number) => JSON.stringify({type: 'assistant', timestamp: new Date(at).toISOString(), message: {id: `m${at}`, content: [{type: 'tool_use', id: `t${at}`, name: 'Bash', input: {}}]}}) + '\n';
    tracker.boardTransition(S, 'idle', T0);
    tracker.beginTurn(S, T0 + 1_000);
    // The board's echo of the written request carries the request's own time.
    tracker.boardTransition(S, 'working', T0 + 1_000);
    tracker.ingest(S, 'claude', bash(T0 + 2_000));
    tracker.boardTransition(S, 'needs-answer', T0 + 3_000);
    tracker.boardTransition(S, 'working', T0 + 20_000);
    tracker.ingest(S, 'claude', bash(T0 + 21_000));
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(2);
    // Review M3-4: a screen-quiet pause (inferred finish) and inferred working again is the same turn reopening.
    tracker.boardTransition(S, 'turn-finished', T0 + 30_000, false);
    tracker.boardTransition(S, 'working', T0 + 33_000, false);
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(2);
    // A written request (exact working) after a finished turn begins a new one.
    tracker.boardTransition(S, 'turn-finished', T0 + 35_000, true);
    tracker.boardTransition(S, 'working', T0 + 40_000, true);
    tracker.ingest(S, 'claude', '');
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(0);
  });

  test('partial: a skipped window, or a turn never seen to begin; a new turn starts whole again', () => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.ingest(S, 'codex', fixture('codex-progress.jsonl'));
    expect(tracker.snapshot(S).progress!.partial).toBe(true);
    tracker.beginTurn(S, T0);
    tracker.ingest(S, 'codex', '');
    expect(tracker.snapshot(S).progress!.partial).toBe(false);
    tracker.ingest(S, 'codex', '', {skipped: true});
    expect(tracker.snapshot(S).progress!.partial).toBe(true);
    expect(new WorkroomTurnProgressTracker().snapshot(S)).toEqual({progress: null, compaction: null});
  });

  test('bounded: sessions, files (then partial) and the task list; unparseable lines are skipped', () => {
    const tracker = new WorkroomTurnProgressTracker();
    for (let i = 0; i <= WORKROOM_TURN_PROGRESS_SESSIONS; i++) tracker.beginTurn(`session-${i}`, T0);
    expect(tracker.snapshot('session-0').progress).toBeNull();
    tracker.ingest(`session-${WORKROOM_TURN_PROGRESS_SESSIONS}`, 'claude', '');
    expect(tracker.snapshot(`session-${WORKROOM_TURN_PROGRESS_SESSIONS}`).progress).not.toBeNull();
    tracker.beginTurn(S, T0);
    const edits = Array.from({length: 300}, (_, i) => JSON.stringify({type: 'assistant', timestamp: new Date(T0 + 1000).toISOString(),
      message: {id: `e${i}`, content: [{type: 'tool_use', id: `te${i}`, name: 'Write', input: {file_path: `/p/f${i}.ts`}}]}})).join('\n') + '\n';
    tracker.ingest(S, 'claude', edits + '{"type":"assistant","message":{"content":[{"type":"tool_use"\n not json "tool_use"\n');
    const {progress} = tracker.snapshot(S);
    expect(progress!.tools.edits).toBe(300);
    expect(progress!.files).toBe(WORKROOM_TURN_PROGRESS_FILES);
    expect(progress!.partial).toBe(true);
    const creates = Array.from({length: 80}, (_, i) => [
      JSON.stringify({type: 'assistant', timestamp: new Date(T0 + 2000).toISOString(), message: {id: `c${i}`, content: [{type: 'tool_use', id: `tc${i}`, name: 'TaskCreate', input: {subject: `일 ${i}`}}]}}),
      JSON.stringify({type: 'user', timestamp: new Date(T0 + 2000).toISOString(), message: {content: [{type: 'tool_result', tool_use_id: `tc${i}`, content: `Task #${i + 1} created successfully`}]}}),
    ].join('\n')).join('\n') + '\n';
    tracker.ingest(S, 'claude', creates);
    expect(tracker.snapshot(S).progress!.steps!.total).toBe(64);
  });
});

// Review M3-0 (D10): the note and the current step title carry no command and no path to the phone.
describe('M3-0: commands and paths never reach the phone in the note or the step title', () => {
  const wireOf = (agent: 'claude' | 'codex', lines: string[]) => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.ingest(S, agent, lines.join('\n') + '\n');
    const {progress} = tracker.snapshot(S);
    const live = workroomLiveWire({state: 'working', since: T0, exact: true, lastOutputAt: T0 + 1, turn: {...progress!, index: 1}, compaction: null}, T0 + 60_000);
    const wire = JSON.stringify(workroomConversationLiveWire({turns: [{index: 1, request: '요청', startedAt: T0, endedAt: null, endExact: false, outcome: 'running', files: null, answer: null, answerTruncated: false}], earlier: 0}, T0 + 60_000, live));
    return {wire, turn: normalizeWorkroomConversation(JSON.parse(wire), true, true, true, true).live!.turn!};
  };
  const claude = (id: string, at: number, content: object[]) => JSON.stringify({type: 'assistant', timestamp: new Date(T0 + at).toISOString(), message: {id, content}});
  const codex = (at: number, payload: object) => JSON.stringify({timestamp: new Date(T0 + at).toISOString(), type: 'response_item', payload});
  const forbidden = ['bun test', 'rm -rf', '/Users/', 'gwanli', 'aiTerminalService', 'src/', 'build.sh', '.ts'];
  const clean = (wire: string) => { for (const text of forbidden) expect(wire).not.toContain(text); };

  test('a Claude text block in a tool-calling message: a backticked command and an absolute path', () => {
    const {wire, turn} = wireOf('claude', [claude('m1', 1000, [
      {type: 'text', text: '이제 `bun test /Users/gwanli/product_2026/AgentsToZ_byCS/tests/workroom-phone-turns.test.ts`로 확인하고 /Users/gwanli/product_2026/src/aiTerminalService.ts 도 봅니다'},
      {type: 'tool_use', id: 't1', name: 'Bash', input: {command: 'ls'}}])]);
    clean(wire);
    expect(turn.note).toBe('이제 «…»로 확인하고 «…» 도 봅니다');
  });
  test('a TaskCreate activeForm', () => {
    const {wire, turn} = wireOf('claude', [
      claude('m1', 1000, [{type: 'tool_use', id: 't1', name: 'TaskCreate', input: {subject: 'Edit', activeForm: 'Editing /Users/gwanli/product_2026/src/aiTerminalService.ts'}}]),
      JSON.stringify({type: 'user', timestamp: new Date(T0 + 1100).toISOString(), message: {role: 'user', content: [{type: 'tool_result', tool_use_id: 't1', content: 'Task #1 created'}]}, toolUseResult: {task: {id: '1', subject: 'Edit'}}}),
      claude('m2', 1200, [{type: 'tool_use', id: 't2', name: 'TaskUpdate', input: {taskId: '1', status: 'in_progress'}}])]);
    clean(wire);
    expect(turn.steps?.current).toBe('Editing «…»');
  });
  test('a TodoWrite item', () => {
    const {wire, turn} = wireOf('claude', [claude('m1', 1000, [{type: 'tool_use', id: 't1', name: 'TodoWrite', input: {todos: [
      {content: 'Run `rm -rf build && ./scripts/build.sh`', activeForm: 'Running `rm -rf build && ./scripts/build.sh`', status: 'in_progress'},
      {content: '정리', activeForm: '정리하는 중', status: 'pending'}]}}])]);
    clean(wire);
    expect(turn.steps).toEqual({done: 0, total: 2, current: 'Running «…»'});
  });
  test('a Codex plan step, and a step with nothing left is dropped', () => {
    const plan = (step: string) => wireOf('codex', [codex(1000, {type: 'function_call', name: 'update_plan', call_id: 'p1',
      arguments: JSON.stringify({plan: [{step, status: 'in_progress'}, {step: '정리', status: 'pending'}]})})]);
    const edited = plan('src/aiTerminalService.ts 수정');
    clean(edited.wire);
    expect(edited.turn.steps?.current).toBe('«…» 수정');
    const bare = plan('`bun test`');
    clean(bare.wire);
    expect(bare.turn.steps).toEqual({done: 0, total: 2, current: null});
  });
  test('the redactor itself: spans, fences, home, Windows and relative paths; ordinary words stay', () => {
    expect(workroomLiveRedact('```bash')).toBeNull();
    expect(workroomLiveRedact('`rm -rf build')).toBeNull();
    expect(workroomLiveRedact('~/Library/Logs 확인')).toBe('«…» 확인');
    expect(workroomLiveRedact('C:\\Users\\x\\a.txt 읽기')).toBe('«…» 읽기');
    expect(workroomLiveRedact('../lib/foo 정리')).toBe('«…» 정리');
    expect(workroomLiveRedact('테스트 돌리는 중')).toBe('테스트 돌리는 중');
    expect(workroomLiveRedact('읽기/쓰기와 3/7 단계, 버전 1.2.3')).toBe('읽기/쓰기와 3/7 단계, 버전 1.2.3');
  });
  // Re-review R1–R4 (2026-12-05): the inputs the re-review ran that came back unchanged or half-masked.
  const rows: [string, string | null][] = [
    // R1: relative paths with Hangul segments, Windows backslashes, and %VAR% / $VAR / ${VAR} starts.
    ['src/한글폴더/파일.ts 수정', '«…» 수정'],
    ['Desktop/포트관리기_2026.12.5_aarch64.dmg 복사', '«…» 복사'],
    ['Updating 3. 물어본거_정리된모음/Tech/질문.md', 'Updating 3. «…»'],
    ['Editing src-tauri\\src\\windows_job.rs', 'Editing «…»'],
    ['.\\scripts\\build.ps1 실행', '«…» 실행'],
    ['%USERPROFILE%\\cargo-targets\\portmanager 확인', '«…» 확인'],
    ['$CLAUDE_PROJECT_DIR/.env 확인', '«…» 확인'],
    ['${HOME}/notes 정리', '«…» 정리'],
    // R2: a path with spaces is masked whole, not up to its first space.
    ['Editing /Users/gwanli/CS볼트V5/00. Inbox/08. 퀵캡쳐/물어본거/SKILL.md', 'Editing «…»'],
    ['Checking ~/Library/Application Support/com.portmanager.portmanager', 'Checking «…»'],
    ['C:\\Program Files\\Git\\bin\\bash.exe 실행', '«…» 실행'],
    ['/Users/gwanli/한글 폴더/파일.ts 열기', '«…» 열기'],
    // R3: right after 「」, curly quotes, arrows or Hangul.
    ['홈 폴더 「/Users/gwanli」에서 찾습니다', '홈 폴더 「«…»」에서 찾습니다'],
    ['“/Users/gwanli”에서 찾습니다', '“«…»”에서 찾습니다'],
    ['「/private/tmp」를 정리합니다', '「«…»」를 정리합니다'],
    ['‘/tmp’ 아래를 정리합니다', '‘«…»’ 아래를 정리합니다'],
    ['결과 →~/cargo-targets/portmanager', '결과 →«…»'],
    ['결과는~/cargo-targets/portmanager 에 둡니다', '결과는«…» 에 둡니다'],
    ['“~/x” 확인', '“«…»” 확인'],
    // R4: double-backtick spans, and a span left open after a closed one.
    ['Use ``bun test`` here', 'Use «…» here'],
    ['먼저 `ls` 다음 ``rm -rf build', '먼저 «…» 다음 «…»'],
    // Prose stays.
    ['읽기와 쓰기 3/7 단계', '읽기와 쓰기 3/7 단계'],
    ['and/or 와 TCP/IP 설명', 'and/or 와 TCP/IP 설명'],
  ];
  // Round 3 S1: R3 and R2 over-redacted ordinary slash pairs. Each of these must come back unchanged.
  const prose = ['설정/Settings 화면', '설정/Settings 화면 수정', '휴대폰/Mac 및/또는 웹', '30%/50% 할인', '(웹/iOS) 공통',
    '아젠투지/Orca/Paseo 비교', '맥/iPhone 동기화 확인', '한국어/English 문구', '워크룸/Workroom 탭', '1.4.287', '3/5', '12/05', '및/또는',
    '설정/Settings 화면/탭 및/또는 3/5'];
  for (const input of prose) test(`round 3 S1: prose ${JSON.stringify(input)} stays`, () => {
    expect(workroomLiveRedact(input)).toBe(input);
  });
  // ...and prose after a real path is not swallowed by the space extension.
  for (const [input, expected] of [['~/x 3/5 완료', '«…» 3/5 완료'], ['/Users/x 및/또는 그 외', '«…» 및/또는 그 외'],
    ['Checking ~/Library/Logs 휴대폰/Mac 양쪽', 'Checking «…» 휴대폰/Mac 양쪽']] as const)
    test(`round 3 S1: ${JSON.stringify(input)}`, () => { expect(workroomLiveRedact(input)).toBe(expected); });
  // Round 3 S2: inline spans with three or more backticks; S3: PowerShell $env:NAME\ paths.
  for (const [input, expected] of [
    ['Use ```rm -rf build``` now', 'Use «…» now'],
    ['실행: ```git push --force``` 금지', '실행: «…» 금지'],
    ['Use ``` bun test ``` now', 'Use «…» now'],
    ['a ```` b ```` c', 'a «…» c'],
    ['```bash', null],
    ['예시:\n```bash\nrm -rf build\n```\n끝입니다', '예시:\n«…»\n끝입니다'],
    ['$env:USERPROFILE\\x 확인', '«…» 확인'],
    ['$env:USERPROFILE\\.codex\\config.toml 확인', '«…» 확인'],
    ['$env:APPDATA\\Code\\User\\settings.json 열기', '«…» 열기'],
  ] as const) test(`round 3 S2/S3: ${JSON.stringify(input)}`, () => { expect(workroomLiveRedact(input)).toBe(expected); });
  // Round 3 S4: a run of three or more backticks left open is masked the way a run of one or two is — to the end of the text —
  // also at the start of a line, where it opens a fence: the fence rule hid only the run and its first word, so `-rf build`,
  // the words after ``` and the fenced lines reached the phone. Each row: the two-backtick and three-backtick forms, one result.
  for (const [two, three, expected] of [
    ['``rm -rf build', '```rm -rf build', null],
    ['`` bun test', '``` bun test', null],
    ['``bash rm -rf build', '```bash rm -rf build', null],
    ['  ``sh git push --force', '  ```sh git push --force', null],
    ['예시:\n``\nrm -rf build', '예시:\n```\nrm -rf build', '예시:\n«…»'],
    ['예시:\n``bash\nrm -rf build', '예시:\n```bash\nrm -rf build', '예시:\n«…»'],
    ['Use ``rm -rf build now', 'Use ```rm -rf build now', 'Use «…»'],
    ['Use ``rm -rf build`` now', 'Use ```rm -rf build``` now', 'Use «…» now'],
  ] as const) test(`round 3 S4: ${JSON.stringify(two)} and ${JSON.stringify(three)} are masked alike`, () => {
    expect(workroomLiveRedact(two)).toBe(expected);
    expect(workroomLiveRedact(three)).toBe(expected);
  });
  // ...and a ~~~ fence at the start of a line hides its lines through the closing fence (or to the end); tildes elsewhere stay.
  for (const [input, expected] of [
    ['~~~\nrm -rf build\n~~~', null],
    ['~~~ rm -rf build', null],
    ['예시:\n~~~bash\nrm -rf build\n~~~\n끝입니다', '예시:\n«…»\n끝입니다'],
    ['예시:\n~~~~\nrm -rf build\n~~~\n끝입니다', '예시:\n«…»'],
    ['예시:\n~~~bash\nrm -rf build', '예시:\n«…»'],
    ['~~취소~~ 완료', '~~취소~~ 완료'],
    ['버전 1 ~~~ 2', '버전 1 ~~~ 2'],
  ] as const) test(`round 3 S4: ${JSON.stringify(input)}`, () => { expect(workroomLiveRedact(input)).toBe(expected); });
  // Round 3 S13: what D10 does not mask, as docs/claude/workroom.md lists it — change both together.
  for (const [input, expected] of [
    ['이제 bun test로 확인합니다', '이제 bun test로 확인합니다'],
    ['a.ts 수정', 'a.ts 수정'],
    ['읽기/write와 src/lib 확인', '읽기/write와 src/lib 확인'],
    ['/볼트/메모/할일 정리', '/볼트/메모/할일 정리'],
    ['문서/프로젝트/메모 정리', '문서/프로젝트/메모 정리'],
    ['Updating 문서\\프로젝트\\메모 정리', 'Updating 문서\\프로젝트\\메모 정리'],
    ['src/한글폴더/foo 정리', 'src/한글폴더/foo 정리'],
    ['/볼트/memo.txt 정리', '/«…» 정리'],
    ['/Users/gwanli/CS볼트V5/10. 업무(PARA)/00. Inbox/working 정리', '«…» 업무(PARA)«…» Inbox/working 정리'],
    ['/Users/gwanli/My Docs 열기', '«…» Docs 열기'],
  ] as const) test(`round 3 S13: the documented limit ${JSON.stringify(input)}`, () => { expect(workroomLiveRedact(input)).toBe(expected); });
  test('re-review R1–R4: a very long word is cut before the path patterns scan it', () => {
    const started = performance.now();
    for (const input of ['x'.repeat(50_000) + '/', '가/'.repeat(20_000) + '.ts']) workroomLiveRedact(input);
    expect(performance.now() - started).toBeLessThan(200);
  });
  for (const [input, expected] of rows) test(`re-review R1–R4: ${JSON.stringify(input)}`, () => {
    expect(workroomLiveRedact(input)).toBe(expected);
  });
});

describe('M3-3: a transcript the tracker never read gives no counts', () => {
  test('begun and moved by the board but never fed (Hermes, agy, a restricted Claude): progress null, not exact zeros', () => {
    const tracker = new WorkroomTurnProgressTracker();
    tracker.beginTurn(S, T0);
    tracker.boardTransition(S, 'working', T0);
    expect(tracker.snapshot(S).progress).toBeNull();
    tracker.ingest(S, 'claude', '');
    expect(tracker.snapshot(S).progress).toMatchObject({tools: {commands: 0, edits: 0, reads: 0, other: 0, failed: 0}, partial: false});
  });
  test('re-review R7: fed in an earlier turn, then no line for the new one (/clear left the poller on the old transcript): progress null', () => {
    const tracker = new WorkroomTurnProgressTracker();
    const row = (at: number) => JSON.stringify({type: 'assistant', timestamp: new Date(at).toISOString(), message: {id: `m${at}`,
      content: [{type: 'tool_use', id: `t${at}`, name: 'Bash', input: {command: 'git status'}}]}}) + '\n';
    tracker.beginTurn(S, T0);
    tracker.boardTransition(S, 'working', T0);
    tracker.ingest(S, 'claude', row(T0 + 1_000));
    tracker.boardTransition(S, 'turn-finished', T0 + 3_000);
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(1);
    tracker.beginTurn(S, T0 + 60_000);
    tracker.boardTransition(S, 'working', T0 + 60_000);
    expect(tracker.snapshot(S).progress).toBeNull();
    // The new turn's own rows bring the counts back.
    tracker.ingest(S, 'claude', row(T0 + 61_000));
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(1);
  });
});

describe('M3-5: two real requests seconds apart are two turns', () => {
  test('a second request 7 s after the first starts its own counts and note', () => {
    const tracker = new WorkroomTurnProgressTracker();
    const row = (at: number) => JSON.stringify({type: 'assistant', timestamp: new Date(at).toISOString(), message: {id: `m${at}`,
      content: [{type: 'text', text: '브랜치를 봅니다'}, {type: 'tool_use', id: `t${at}`, name: 'Bash', input: {command: 'git branch'}}]}}) + '\n';
    tracker.beginTurn(S, T0);
    tracker.boardTransition(S, 'working', T0);
    tracker.ingest(S, 'claude', row(T0 + 1_000));
    tracker.boardTransition(S, 'turn-finished', T0 + 3_000);
    expect(tracker.snapshot(S).progress!.tools.commands).toBe(1);
    tracker.beginTurn(S, T0 + 7_000);
    tracker.boardTransition(S, 'working', T0 + 7_000);
    tracker.ingest(S, 'claude', '');
    expect(tracker.snapshot(S).progress).toMatchObject({note: null, tools: {commands: 0}});
  });
});
