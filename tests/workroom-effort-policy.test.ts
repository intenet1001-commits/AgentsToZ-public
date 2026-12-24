/**
 * Workroom 「에포트 자동」 (w16, 2026-10-16): the deterministic, local decision of which reasoning effort a request
 * needs. The golden table is shared with docs; the policy module is its only implementation.
 */
import {GENERIC_AGENT_CLI_IDS} from '../src/genericAgentCli';
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {AI_TERMINAL_AGENTS} from '../src/aiTerminalProtocol';
import {
  WORKROOM_EFFORT_AUTO_LEVELS,
  WORKROOM_EFFORT_LOW_MAX_CHARS,
  WORKROOM_EFFORT_SUPPORT,
  WORKROOM_EFFORT_TEXT_MAX_CHARS,
  classifyWorkroomEffort,
  workroomEffortBoost,
  workroomEffortLevel,
  workroomEffortRequestText,
} from '../src/workroomEffortPolicy';
import {claudeThinkingAlwaysOn, claudeThinkingDisabledByEnv, resolveWorkroomEffortRaise, workroomEffortRaisedLevel} from '../src/workroomEffortRaise';

const golden = JSON.parse(readFileSync(new URL('./fixtures/workroom-effort-golden.json', import.meta.url), 'utf8')) as {
  classify: {text: string; expect: {tier: string; reason: string} | null}[];
  levels: {agent: (typeof AI_TERMINAL_AGENTS)[number]; tier: 'low' | 'medium' | 'high'; level: string | null}[];
  boost: {text: string; expect: {level: 'xhigh' | 'max'; reasons: string[]} | null}[];
  ladder: {agent: (typeof AI_TERMINAL_AGENTS)[number]; want: 'xhigh' | 'max'; offered?: string[] | null; claude?: {model?: string; thinkingOff: boolean};
    expect: {level: string; held?: string}}[];
};

describe('golden table', () => {
  for (const row of golden.classify) {
    test(`classify ${JSON.stringify(row.text)}`, () => {
      expect(classifyWorkroomEffort(row.text)).toEqual(row.expect as never);
    });
  }
  for (const row of golden.levels) {
    test(`${row.agent} × ${row.tier} → ${row.level}`, () => {
      expect(workroomEffortLevel(row.agent, row.tier)).toBe(row.level as never);
    });
  }
});

test('the tier itself is never above high — only 「더 올리기」 goes higher, through its own ladder (ultra never)', () => {
  expect([...WORKROOM_EFFORT_AUTO_LEVELS]).toEqual(['low', 'medium', 'high']);
  const samples = [...golden.classify.map(row => row.text), 'x'.repeat(10_000), '데드락 '.repeat(2_000), 'ultra max xhigh effort please'];
  for (const text of samples) {
    const decision = classifyWorkroomEffort(text);
    if (!decision) continue;
    for (const agent of AI_TERMINAL_AGENTS) {
      const level = workroomEffortLevel(agent, decision.tier);
      expect(level === null || ['low', 'medium', 'high'].includes(level)).toBe(true);
    }
  }
});

describe('「더 올리기」 (owner decision 2026-12-12): what a high request wants above high', () => {
  for (const row of golden.boost) {
    test(`boost ${JSON.stringify(row.text)} → ${row.expect ? row.expect.level : 'stays at high or below'}`, () => {
      const boost = workroomEffortBoost(row.text);
      expect(boost && {level: boost.level, reasons: boost.reasons}).toEqual(row.expect as never);
    });
  }
  test('each branch of the rule has a golden row', () => {
    const rows = golden.boost.map(row => ({...row, got: workroomEffortBoost(row.text)}));
    // xhigh by two categories alone, xhigh by one category and a depth cue
    expect(rows.some(r => r.got?.level === 'xhigh' && r.got.reasons.length >= 2 && !r.got.depth)).toBe(true);
    expect(rows.some(r => r.got?.level === 'xhigh' && r.got.reasons.length === 1 && r.got.depth)).toBe(true);
    // max by three categories and a depth cue, max by an explicit request with one category
    expect(rows.some(r => r.got?.level === 'max' && r.got.reasons.length >= 3 && r.got.depth && !r.got.maximum)).toBe(true);
    expect(rows.some(r => r.got?.level === 'max' && r.got.reasons.length === 1 && r.got.maximum)).toBe(true);
    // three categories without a depth cue stay xhigh
    expect(rows.some(r => r.got?.level === 'xhigh' && r.got.reasons.length >= 3 && !r.got.depth)).toBe(true);
  });
  test('a boost exists only for a request the tier already calls high, and its first reason is the tier’s reason', () => {
    const samples = [...golden.classify.map(row => row.text), ...golden.boost.map(row => row.text), '꼼꼼히 '.repeat(500), 'ultrathink max effort xhigh', '', '   '];
    for (const text of samples) {
      const boost = workroomEffortBoost(text), decision = classifyWorkroomEffort(text);
      if (!boost) continue;
      expect(decision).toEqual({tier: 'high', reason: boost.reasons[0]!});
      expect(new Set(boost.reasons).size).toBe(boost.reasons.length);
      expect(['xhigh', 'max']).toContain(boost.level);
    }
    // Every low and medium golden row stays where it was, depth cue or not.
    for (const row of golden.classify) if (row.expect?.tier !== 'high') expect(workroomEffortBoost(row.text)).toBeNull();
    for (const row of golden.classify) if (row.expect?.tier !== 'high') expect(workroomEffortBoost(row.text + ' 최대한 깊게 꼼꼼히 thoroughly ultrathink')).toBeNull();
  });
  test('the classifier is untouched: every classify row answers the same with a depth or max cue appended to a high request', () => {
    for (const row of golden.classify) if (row.expect?.tier === 'high')
      expect(classifyWorkroomEffort(row.text + ' 철저히')).toEqual(row.expect as never);
  });
  test('only the first 4,000 characters are read, and the attachment block is not part of the request', () => {
    expect(workroomEffortBoost('a'.repeat(WORKROOM_EFFORT_TEXT_MAX_CHARS + 10) + ' 데드락을 꼼꼼히')).toBeNull();
    const withImage = '이 데드락을 봐줘\n\n[첨부 이미지 1개 — 각 파일을 열어 확인하세요]\n/Users/x/thoroughly-security-migration.png';
    expect(workroomEffortBoost(workroomEffortRequestText(withImage))).toBeNull();
  });
});

describe('「더 올리기」 ladder: max → xhigh → high, never a level the model is not proven to offer', () => {
  for (const row of golden.ladder) {
    const about = row.agent === 'claude' ? JSON.stringify(row.claude ?? null) : JSON.stringify(row.offered ?? null);
    test(`${row.agent} wants ${row.want} with ${about}${'refused' in row ? `, ${row.refused} refused` : ''} → ${row.expect.level}${row.expect.held ? ` (${row.expect.held})` : ''}`, () => {
      const got = resolveWorkroomEffortRaise({level: row.want, reasons: ['concurrency', 'security']},
        {agent: row.agent, ...('offered' in row ? {offered: row.offered} : {}), ...(row.claude ? {claude: row.claude} : {}), ...('refused' in row ? {refused: row.refused as 'xhigh' | 'max'} : {})});
      expect(got).toEqual({want: row.want, reasons: ['concurrency', 'security'], ...row.expect} as never);
    });
  }
  test('held ⇔ high, and the level is never below high, above what was wanted, or ultra', () => {
    const lists: (string[] | null | undefined)[] = [undefined, null, [], ['low'], ['xhigh'], ['max'], ['xhigh', 'max'], ['ultra'], ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']];
    for (const agent of AI_TERMINAL_AGENTS) for (const want of ['xhigh', 'max'] as const) for (const offered of lists)
      for (const claude of [undefined, {thinkingOff: false}, {model: 'claude-opus-5-5', thinkingOff: false}, {model: 'claude-opus-5-5', thinkingOff: true}]) {
        const got = resolveWorkroomEffortRaise({level: want, reasons: ['migration']}, {agent, offered, ...(claude ? {claude} : {})});
        expect(['high', 'xhigh', 'max']).toContain(got.level);
        expect(got.level === 'high').toBe(got.held !== undefined);
        if (want === 'xhigh') expect(got.level).not.toBe('max');
        if (got.level !== 'high' && agent !== 'claude') expect(offered).toContain(got.level);
        if (!['claude', 'codex', 'hermes', 'agy'].includes(agent)) expect(got.held).toBe('model-unknown');
      }
    expect(workroomEffortRaisedLevel('max', ['ultra'])).toBe('high');
  });
  test('Claude proof is the model’s identity: an alias, an older model or a look-alike id proves nothing', () => {
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5-20261101', 'claude-sonnet-5-5[1m]', 'Opus 5.5', 'sonnet 5.5', 'Opus 5.5 (1M context)'])
      expect(claudeThinkingAlwaysOn(model)).toBe(true);
    for (const model of [undefined, null, '', 'opus', 'sonnet', 'claude-opus-5', 'claude-opus-5-55', 'claude-opus-4-8', 'Opus 5', 'Opus 5.55', 'Opus 5.5.1', 'claude-haiku-5-5', 'Haiku 5.5', 'Fable 5.2', 'not claude-opus-5-5'])
      expect(claudeThinkingAlwaysOn(model)).toBe(false);
    expect(claudeThinkingDisabledByEnv({CLAUDE_CODE_DISABLE_THINKING: '1'})).toBe(true);
    expect(claudeThinkingDisabledByEnv({MAX_THINKING_TOKENS: '0'})).toBe(true);
    expect(claudeThinkingDisabledByEnv({CLAUDE_CODE_DISABLE_THINKING: '0', MAX_THINKING_TOKENS: '2048'})).toBe(false);
    expect(claudeThinkingDisabledByEnv({})).toBe(false);
  });
});

test('which CLIs auto can drive, and how', () => {
  const native = {claude: 'launch', codex: 'launch', hermes: 'launch', agy: 'launch'};
  // A generic agent CLI has no proven session-only effort path: 「에포트 자동 없음」 (src/genericAgentCli.ts).
  expect(WORKROOM_EFFORT_SUPPORT).toEqual({...native, ...Object.fromEntries(GENERIC_AGENT_CLI_IDS.map(id => [id, 'none']))} as typeof WORKROOM_EFFORT_SUPPORT);
});

test('a model that does not offer the level gets no flag (never a level the model may reject)', () => {
  expect(workroomEffortLevel('codex', 'high', ['low', 'medium'])).toBeNull();
  expect(workroomEffortLevel('codex', 'low', ['low', 'medium'])).toBe('low');
  expect(workroomEffortLevel('codex', 'medium', [])).toBeNull();
});

test('a routine cue in a long request is not «routine» (low only up to the limit)', () => {
  const long = '오타 ' + '설명 문장입니다. '.repeat(Math.ceil(WORKROOM_EFFORT_LOW_MAX_CHARS / 8));
  expect(long.length).toBeGreaterThan(WORKROOM_EFFORT_LOW_MAX_CHARS);
  expect(classifyWorkroomEffort(long)).toEqual({tier: 'medium', reason: 'standard'});
  expect(classifyWorkroomEffort('오타 수정')).toEqual({tier: 'low', reason: 'typo'});
});

test('only the first 4,000 characters are read', () => {
  const late = 'a'.repeat(WORKROOM_EFFORT_TEXT_MAX_CHARS + 10) + ' deadlock';
  expect(classifyWorkroomEffort(late)).toEqual({tier: 'medium', reason: 'standard'});
  const early = 'deadlock ' + 'a'.repeat(WORKROOM_EFFORT_TEXT_MAX_CHARS);
  expect(classifyWorkroomEffort(early)).toEqual({tier: 'high', reason: 'concurrency'});
});

test('request text: the final Enter and an attachment block are not part of what the person asked', () => {
  const message = '왜 자꾸 실패하지\n\n[첨부 이미지 1개 — 각 파일을 열어 확인하세요]\n/Users/x/Library/Application Support/com.portmanager.portmanager/workroom-images/2026-10-16/a.png';
  expect(workroomEffortRequestText('fix the typo\r')).toBe('fix the typo');
  const stripped = workroomEffortRequestText(message + '\r');
  expect(stripped).toBe(message.split('\n\n')[0]!);
});

test('English cues match whole words only', () => {
  expect(classifyWorkroomEffort('update the racetrack page')).toEqual({tier: 'medium', reason: 'standard'});
  expect(classifyWorkroomEffort('migrations folder cleanup')).toEqual({tier: 'high', reason: 'migration'});
  expect(classifyWorkroomEffort('typography tweaks')).toEqual({tier: 'medium', reason: 'standard'});
});

describe('ultrathink is always at least high (owner decision 2026-12-13)', () => {
  // Real run v4304: 「ultrathink: 분산 락에서 펜싱 토큰…」 classified medium and the host typed `/effort medium`.
  test('a request that asks for ultrathink is high even when nothing else in it is', () => {
    for (const text of [
      'ultrathink: 분산 락에서 펜싱 토큰이 왜 필요한지 설명해줘',
      'ultrathink 해서 이 함수 구조 정리해줘',
      '이 함수 구조 정리해줘. ultrathink',
      'ultrathink about how this cache should be laid out',
      'explain fencing tokens in distributed locks. ultrathink',
      // A routine cue does not pull it under high: the low floor is for requests that did not ask for more.
      'ultrathink: fix the typo in the README',
      '오타 고쳐줘. ultrathink',
    ]) expect(classifyWorkroomEffort(text)).toEqual({tier: 'high', reason: 'ultrathink'});
  });
  test('a high category keeps its own reason, and the boost is what it was', () => {
    expect(classifyWorkroomEffort('ultrathink about this race condition')).toEqual({tier: 'high', reason: 'concurrency'});
    expect(workroomEffortBoost('ultrathink about this race condition')).toMatchObject({level: 'max', reasons: ['concurrency']});
    expect(classifyWorkroomEffort('ultrathink 해서 데드락 고쳐줘')).toEqual({tier: 'high', reason: 'concurrency'});
    expect(workroomEffortBoost('ultrathink 해서 데드락 고쳐줘')).toMatchObject({level: 'max', reasons: ['concurrency']});
    // ultrathink alone is high, never more: a boost still needs a high category.
    expect(workroomEffortBoost('ultrathink: 분산 락에서 펜싱 토큰이 왜 필요한지 설명해줘')).toBeNull();
    expect(workroomEffortBoost('ultrathink')).toBeNull();
  });
  test('the word merely named, negated or refused does not count — the boost matcher decides, nothing looser', () => {
    const rows: [string, {tier: string; reason: string}][] = [
      ['what does ultrathink do?', {tier: 'medium', reason: 'standard'}],
      ['ultrathink 키워드를 감지하는 정규식 정리해줘', {tier: 'medium', reason: 'standard'}],
      ['"ultrathink" 문자열을 README에 추가해줘', {tier: 'medium', reason: 'standard'}],
      ['ultrathink 하지 말고 오타만 고쳐', {tier: 'low', reason: 'typo'}],
      ['fix the typo. no ultrathink', {tier: 'low', reason: 'typo'}],
      ['fix the typo. ultrathink? no', {tier: 'low', reason: 'typo'}],
      ['ultrathinking is a word', {tier: 'medium', reason: 'standard'}],
    ];
    for (const [text, want] of rows) expect(classifyWorkroomEffort(text)).toEqual(want as never);
  });
  test('a command, a skill or a shell escape is still not a request', () => {
    expect(classifyWorkroomEffort('/model ultrathink')).toBeNull();
    expect(classifyWorkroomEffort('$skill ultrathink')).toBeNull();
  });
});
