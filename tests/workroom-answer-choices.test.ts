import {expect, test} from 'bun:test';
import {answerChoiceTone, parseWorkroomAnswerChoices, workroomAnswerCardTakesFocus, workroomAnswerContext, workroomAnswerStillAnswered, WORKROOM_ANSWER_SETTLE_MS} from '../src/workroomAnswerChoices';
import {readFileSync} from 'node:fs';

const ESC = '\x1b[';

test('one line of options under a question (the rail fixture prompt)', () => {
  const screen = [
    `${ESC}32m●${ESC}0m Update src/AiTerminalPanel.css`,
    '',
    `${ESC}33m?${ESC}0m ${ESC}1m이 변경을 적용할까요?${ESC}0m`,
    `  ${ESC}7m 1. 예 ${ESC}0m   2. 예, 이 세션 동안 묻지 않기   3. 아니요`,
    '',
  ].join('\r\n');
  const parsed = parseWorkroomAnswerChoices(screen);
  expect(parsed).not.toBeNull();
  expect(parsed!.question).toBe('이 변경을 적용할까요?');
  expect(parsed!.choices).toEqual([
    {key: '1', label: '예', tone: 'primary'},
    {key: '2', label: '예, 이 세션 동안 묻지 않기', tone: 'secondary'},
    {key: '3', label: '아니요', tone: 'plain'},
  ]);
});

test('one option per line with a cursor, a box and a hint under the list', () => {
  const parsed = parseWorkroomAnswerChoices([
    '╭──────────────────────────────╮',
    '│ Do you want to make this edit to App.tsx?',
    '│ ❯ 1. Yes',
    "│   2. Yes, and don't ask again this session (shift+tab)",
    '│   3. No, and tell Claude what to do differently (esc)',
    '╰──────────────────────────────╯',
    '  Esc to cancel',
  ]);
  expect(parsed!.question).toBe('Do you want to make this edit to App.tsx?');
  expect(parsed!.choices.map(c => [c.key, c.tone])).toEqual([['1', 'primary'], ['2', 'secondary'], ['3', 'plain']]);
  expect(parsed!.choices[0]!.label).toBe('Yes');
});

test('no list: plain output, a single option or a list that does not start at 1', () => {
  expect(parseWorkroomAnswerChoices('작업을 마쳤습니다.\n다음 요청을 기다립니다.')).toBeNull();
  expect(parseWorkroomAnswerChoices('Continue?\n 1. Yes')).toBeNull();
  expect(parseWorkroomAnswerChoices('Pick\n 2. A\n 3. B')).toBeNull();
  expect(parseWorkroomAnswerChoices('Pick\n 1. A\n 3. B')).toBeNull();
  expect(parseWorkroomAnswerChoices('')).toBeNull();
});

test('noisy screen: a numbered list in the AI output above is not the question', () => {
  const output = [
    '계획:',
    ' 1. 파일을 읽습니다',
    ' 2. 테스트를 고칩니다',
    ' 3. 문서를 적습니다',
    '',
    ...Array.from({length: 8}, (_, i) => `● Read src/file${i}.ts`),
    '> 진행 중…',
  ];
  expect(parseWorkroomAnswerChoices(output)).toBeNull();
  // The question at the bottom wins over the list higher up.
  const parsed = parseWorkroomAnswerChoices([...output, '', '계속할까요?', ' 1. 예', ' 2. 아니요']);
  expect(parsed!.choices.map(c => c.label)).toEqual(['예', '아니요']);
  expect(parsed!.question).toBe('계속할까요?');
});

test('the tone of an option', () => {
  expect(answerChoiceTone('1', 'Yes')).toBe('primary');
  expect(answerChoiceTone('2', 'Yes, always allow')).toBe('secondary');
  expect(answerChoiceTone('2', '항상 허용')).toBe('secondary');
  expect(answerChoiceTone('3', 'No')).toBe('plain');
});

test('a numbered list in the AI output followed by a different question is not a menu', () => {
  expect(parseWorkroomAnswerChoices(['Plan:', '1. Add the parser', '2. Wire the card', '3. Write tests', '', 'Proceed with this plan? (y/n)'])).toBeNull();
  expect(parseWorkroomAnswerChoices(['Plan:', ' 1. Add the parser', ' 2. Wire the card', '', 'Continue? [y/N]'])).toBeNull();
  expect(parseWorkroomAnswerChoices(['계획:', ' 1. 파일 읽기', ' 2. 테스트 고치기', '', '이대로 진행할까요?'])).toBeNull();
  // A list with no question and no cursor, followed only by blank space, is prose too.
  expect(parseWorkroomAnswerChoices(['Plan:', ' 1. Add the parser', ' 2. Wire the card', ''])).toBeNull();
  // Any other output line under the list.
  expect(parseWorkroomAnswerChoices(['Which one?', ' 1. A', ' 2. B', '● Read src/a.ts'])).toBeNull();
});

test('a single line of prose with numbers is not a menu; an inline question is', () => {
  expect(parseWorkroomAnswerChoices('Steps 1. build 2. test')).toBeNull();
  const parsed = parseWorkroomAnswerChoices('계속할까요? 1. 예 2. 아니요');
  expect(parsed!.question).toBe('계속할까요?');
  expect(parsed!.choices.map(c => c.label)).toEqual(['예', '아니요']);
});

test('a cursor on an option makes it a menu even without a question mark', () => {
  const parsed = parseWorkroomAnswerChoices(['Select a model', '❯ 1. Opus', '  2. Sonnet', '', '  Enter to confirm · Esc to exit']);
  expect(parsed!.choices.map(c => c.label)).toEqual(['Opus', 'Sonnet']);
});

test('an answered list above a working line, or above prose that only uses a hint verb, is not a live prompt', () => {
  expect(parseWorkroomAnswerChoices(' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n ✻ Working… (esc to interrupt)')).toBeNull();
  expect(parseWorkroomAnswerChoices(' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n I will now select the files and confirm.')).toBeNull();
  expect(parseWorkroomAnswerChoices(' 계속할까요?\n ❯ 1. 예\n   2. 아니요\n 작업 중… (중단하려면 Esc)')).toBeNull();
  // Real key-hint rows still count.
  expect(parseWorkroomAnswerChoices(' Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend')).not.toBeNull();
  expect(parseWorkroomAnswerChoices(' 계속할까요?\n ❯ 1. 예\n   2. 아니요\n ↑↓ 이동 · Enter 선택')).not.toBeNull();
});

test('the answer card takes focus only when the keyboard is not in use', () => {
  const free = {arrived: true, rawInput: false, draft: '', focusedTag: 'BODY', focusedEditable: false, focusedInTerminal: false};
  expect(workroomAnswerCardTakesFocus(free)).toBe(true);
  // The empty composer, the terminal's helper textarea, raw input, a draft, or the first look: never.
  expect(workroomAnswerCardTakesFocus({...free, focusedTag: 'TEXTAREA'})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, focusedTag: 'textarea', focusedInTerminal: true})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, focusedTag: 'DIV', focusedInTerminal: true})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, focusedTag: 'INPUT'})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, focusedTag: 'DIV', focusedEditable: true})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, rawInput: true})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, draft: 'no'})).toBe(false);
  expect(workroomAnswerCardTakesFocus({...free, arrived: false})).toBe(false);
});

test('a second question that parses the same as the answered one shows its card again', () => {
  const dialog = (command: string) => [`● Bash(${command})`, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'].join('\n');
  const first = dialog('rm a.txt'), second = dialog('rm b.txt');
  const key = JSON.stringify(parseWorkroomAnswerChoices(first));
  expect(JSON.stringify(parseWorkroomAnswerChoices(second))).toBe(key);
  const marker = {key, context: workroomAnswerContext(first), at: 10_000};
  // The same dialog still on screen: hidden, however long.
  expect(workroomAnswerStillAnswered(marker, key, workroomAnswerContext(first), 99_000)).toBe(true);
  // The next dialog, read after the erase and redraw happened inside one poll: hidden only while the key settles.
  expect(workroomAnswerStillAnswered(marker, key, workroomAnswerContext(second), 10_000 + WORKROOM_ANSWER_SETTLE_MS - 1)).toBe(true);
  expect(workroomAnswerStillAnswered(marker, key, workroomAnswerContext(second), 10_000 + WORKROOM_ANSWER_SETTLE_MS)).toBe(false);
  // Another prompt, or nothing answered: shown.
  expect(workroomAnswerStillAnswered(marker, key + 'x', workroomAnswerContext(first), 10_001)).toBe(false);
  expect(workroomAnswerStillAnswered(null, key, workroomAnswerContext(first), 10_001)).toBe(false);
  // Trailing blank rows and ANSI colour do not make a new question.
  expect(workroomAnswerContext(first + '\n\n   \n')).toBe(workroomAnswerContext(first.replace('Yes', '\x1b[1mYes\x1b[0m')));
});

test('M3 C6: a spinner change after 1.5 s no longer brings the same question\'s card back while the answer is unsettled', async () => {
  const {beginWorkroomAnswer, settleWorkroomAnswer, workroomAnswerHidesCard} = await import('../src/workroomAnswerSend');
  const key = 's|prompt', at = 1_800_000_000_000;
  const marker = {key, context: '⠋ Thinking\nDo you want to proceed?\n1. Yes\n2. No', at};
  const jittered = '⠙ Thinking\nDo you want to proceed?\n1. Yes\n2. No';
  // The marker alone lets the card back once the text around it differs and 1.5 s passed (the regression's shape)…
  expect(workroomAnswerStillAnswered(marker, key, jittered, at + WORKROOM_ANSWER_SETTLE_MS)).toBe(false);
  // …and the unsettled answer keeps it hidden, sent or unknown alike.
  for (const written of [true, false]) expect(workroomAnswerHidesCard(settleWorkroomAnswer(beginWorkroomAnswer('1', key, null, at), at, written))).toBe(true);
  const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
  expect(panel).toContain('&&!workroomAnswerHidesCard(answerSend);');
});
