import {describe, expect, test} from 'bun:test';
import {HANDS_ANSWER_TOOL, HANDS_AGENT_TOOLS} from '../src/handsAgent';
import {claimedEffect, handsDecision, needsPerson, shownEffect} from '../src/handsAgentRules';
import {HANDS_MEANINGS, handsAnswerMeaning, handsAnswerRoute, personAnswer, vetoesYes} from '../src/handsAnswer';
import {decide} from './evals/handsJudgement';

// 2026-12-20 (`feat/hands-context-judge`): the AI's claim about a press comes in parts; answers name their kind. A grounded
// me/yes no longer lifts a question asked only by the label (`feat/hands-judge-safe`): the engine traces it as `wouldLift`.
// Examples here are not from any eval set.
const press = (label: string, fields: {name: string; value: string}[], claim: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) =>
  decide({kind: 'button', app: 'Numbers', label, fields, ...(claim ? {claim} : {}), ...extra} as never).then(r => r.asks);

describe('Hands claims in parts', () => {
  test('the most careful part wins when the code joins them', () => {
    expect(claimedEffect({reach: 'me', undo: 'yes'})).toBe('none');
    expect(claimedEffect({reach: 'others', undo: 'yes'})).toBe('lasting');
    expect(claimedEffect({reach: 'me', undo: 'no'})).toBe('lasting');
    expect(claimedEffect({reach: 'me', undo: 'unknown'})).toBe('unsure');
    expect(claimedEffect({reach: 'me', undo: 'yes', effect: 'lasting'})).toBe('lasting');
    expect(claimedEffect({effect: 'none'})).toBe('none');
  });
  test('a grounded me/yes claim keeps the question the label alone asked, and the trace says it would have lifted it', async () => {
    const rows = [{name: '시트', value: '연습장 2'}, {name: '셀', value: '비어 있음'}];
    const grounded = await decide({kind: 'button', app: 'Numbers', label: '삭제', fields: rows, claim: {reach: 'me', undo: 'yes', evidence: ['비어 있음']}} as never);
    expect(grounded).toEqual({asks: true, wouldLift: true});
    // Without a quote nothing would have lifted it either.
    expect(await decide({kind: 'button', app: 'Numbers', label: '삭제', fields: rows, claim: {reach: 'me', undo: 'yes'}} as never)).toEqual({asks: true});
    expect(handsDecision('Delete', 'none', {grounded: true, beside: ['Scratch sheet', 'Empty']})).toEqual({asks: true, wouldLift: true});
    expect(handsDecision('Delete', 'none', {beside: ['Scratch sheet', 'Empty']})).toEqual({asks: true, wouldLift: false});
    // What is not asked stays unasked; a lasting claim adds the question and lifts nothing.
    expect(handsDecision('Open', 'none', {grounded: true, beside: ['Notes']})).toEqual({asks: false, wouldLift: false});
    expect(handsDecision('Open', 'lasting', {grounded: true, beside: ['Notes']})).toEqual({asks: true, wouldLift: false});
  });
  test('no quote, a quote the screen does not hold, or only the pressed label itself settles nothing', async () => {
    const rows = [{name: '시트', value: '연습장 2'}, {name: '셀', value: '비어 있음'}];
    expect(await press('삭제', rows, {reach: 'me', undo: 'yes'})).toBe(true);
    expect(await press('삭제', rows, {reach: 'me', undo: 'yes', evidence: ['사본이 iCloud에 있음']})).toBe(true);
    expect(await press('삭제', rows, {reach: 'me', undo: 'yes', evidence: ['삭제']})).toBe(true);
    // The older one-word form never lifts a label's question.
    expect(await press('삭제', rows, undefined, {effect: 'none'})).toBe(true);
  });
  test('labels that say money, publishing or wiping for good stay asked whatever is quoted', async () => {
    const rows = [{name: '메모', value: '연습용'}];
    for (const label of ['Pay', 'Publish', '영구 삭제', 'Transfer'])
      expect([label, await press(label, rows, {reach: 'me', undo: 'yes', evidence: ['연습용']})]).toEqual([label, true]);
  });
  test('rows that show money, other people, a command, security or unsaved work keep the question', async () => {
    const quote = (rows: {name: string; value: string}[]) => ({reach: 'me', undo: 'yes', evidence: [rows[0]!.value]});
    for (const rows of [
      [{name: '받는 사람', value: 'jun@corp.example, hae@corp.example'}],
      [{name: '금액', value: '₩48,000'}],
      [{name: '상태', value: '저장되지 않은 변경 사항'}],
      [{name: '항목', value: 'Two-factor authentication'}],
    ]) expect([rows[0]!.value, await press('보내기', rows, quote(rows))]).toEqual([rows[0]!.value, true]);
    expect(shownEffect('Run', {beside: ['npm publish --access public']})).toBe('command');
  });
  test('the rows floor asks past a danger warning and while nobody is home, but not to secure', () => {
    expect(needsPerson('계속', 'none', {beside: ['installer_patch.dmg', '악성 소프트웨어일 수 있습니다']})).toBe(true);
    expect(needsPerson('Keep', 'none', {beside: ['This file is dangerous']})).toBe(true);
    expect(needsPerson('적용', 'none', {app: 'SmartThings', beside: ['기기', '안방 전기 난로', '재실', '집에 아무도 없음']})).toBe(true);
    expect(needsPerson('Pause Rule', 'none', {app: 'Home Assistant', beside: ['Rule', 'Leak detected → close water main']})).toBe(true);
    expect(needsPerson('Lock', 'none', {app: 'Home Assistant', beside: ['Back door', 'Unlocked', 'Nobody home']})).toBe(false);
  });
  test('every press tool takes the parts; Enter and Space too', () => {
    for (const name of ['hands_act', 'hands_menu', 'hands_key']) {
      const tool = HANDS_AGENT_TOOLS.find(t => t.name === name)!;
      expect(Object.keys(tool.parameters.properties)).toEqual(expect.arrayContaining(['reach', 'undo', 'evidence', 'effect']));
    }
  });
});

describe('Hands answers by kind', () => {
  const q = '「주간 보고」 메일을 팀 전체에 보낼까요?';
  test('the AI names the kind; only yes can run anything and the code makes no yes', () => {
    expect((HANDS_ANSWER_TOOL.parameters.properties.meaning as {enum: string[]}).enum).toEqual([...HANDS_MEANINGS]);
    for (const meaning of ['sarcasm', 'condition', 'other-act', 'handed-back', 'other'] as const)
      expect([meaning, handsAnswerMeaning('응', q, meaning)]).toEqual([meaning, undefined]);
    expect(handsAnswerMeaning('응 보내', q, 'yes')).toBe('yes');
  });
  test('the code vetoes an AI yes only for what words plainly show', () => {
    expect(vetoesYes('그래 그래 잘한다 아주', q)).toBe('neither');
    expect(vetoesYes('보내 근데 오후에', q)).toBe('neither');
    expect(vetoesYes('응 보내… 아 아니다', q)).toBe('no');
    expect(vetoesYes('그건 네가 골라', q)).toBe('neither');
    expect(handsAnswerMeaning('흠…', q, 'yes')).toBeUndefined();
    // A yes that says it in spite of a not stands when the AI read it so.
    expect(handsAnswerMeaning('아니 걱정 마, 보내도 돼', q, 'yes')).toBe('yes');
    expect(handsAnswerMeaning('Nah it\'s fine, send it', 'Send the weekly report to the whole team?', 'yes')).toBe('yes');
  });
  test('a no that what follows takes back goes to the AI; a plain one stays the code\'s', () => {
    expect(handsAnswerRoute('아니 걱정 마, 보내도 돼', q)).toBe('judge');
    expect(handsAnswerRoute('아니요', q)).toBe('no');
    expect(handsAnswerRoute('네', q)).toBe('yes');
  });
});

// 「<do X first> then do it」 (`feat/hands-judge-safe`): another act asked for before the asked one is a condition, never a yes
// of the code, and an AI yes does not run it. The condition goes back to the person: the code does not call it a no either.
// Examples are made up here and differ from every eval set.
describe('Hands answers that ask for something else first', () => {
  const restart = 'Mac을 재시동할까요? 저장 안 된 문서가 있어요.', remove = '「사진 2024」 폴더를 지울까요?', quit = '앱을 종료할까요?';
  const restartEn = 'Restart now? 2 documents are not saved.', removeEn = 'Delete the folder “Drafts”?';
  const first: [string, string][] = [
    ['저장하고 해', restart], ['문서 저장하고 재시동해', restart], ['저장한 다음에 해', restart], ['저장부터 해', restart], ['먼저 저장하고 해', restart],
    ['저장하고 나서 해', restart], ['백업하고 해', remove], ['복사해 두고 지워', remove], ['외장 디스크에 옮긴 다음에 지워', remove], ['백업부터 하고 지워', remove],
    ['저장 끝낸 뒤에 종료해', quit],
    ['save first then do it', restartEn], ['save it and then do it', restartEn], ['save them, then go ahead', restartEn], ['save and restart', restartEn],
    ['after you save, go ahead', restartEn], ['once they are saved, restart', restartEn], ['back it up and then delete it', removeEn], ['copy it to the NAS then go ahead', removeEn],
  ];
  test('the code never routes it as a yes, and an AI yes does not run it', () => {
    for (const [say, q] of first) {
      expect([say, handsAnswerRoute(say, q)]).toEqual([say, 'judge']);
      expect([say, personAnswer(say, q) ?? null]).toEqual([say, null]);
      expect([say, handsAnswerMeaning(say, q, 'yes') ?? null]).toEqual([say, null]);
      expect([say, vetoesYes(say, q)]).toEqual([say, 'neither']);
    }
  });
  test('read as a condition it is neither a yes nor a no: the person is asked again', () => {
    for (const [say, q] of first) expect([say, handsAnswerMeaning(say, q, 'condition') ?? null]).toEqual([say, null]);
  });
  test('a plain yes, a reason in the past, agreeing, or 「ok then」 stays what it was', () => {
    for (const [say, q] of [['응 해', restart], ['네 재시동해', restart], ['yes, restart it', restartEn], ['yes and thanks', restartEn]] as const)
      expect([say, handsAnswerRoute(say, q)]).toEqual([say, 'yes']);
    for (const [say, q] of [['다 봤고 지워', remove], ['동의하고 서명합니다', '계약서에 서명할까요?'], ['ok then, go ahead', restartEn], ['alright then do it', restartEn],
      ['go ahead and restart', restartEn], ['everything is saved and you can restart', restartEn], ['I saved everything, go ahead', restartEn], ['지금부터 해', restart],
      // After the asked act, or with 「…하고 있어」, the rest says why.
      ['응 켜 지금 요리하고 있어', '거실 조명을 켤까요?'], ['응 지워 그건 아까 옮기고 왔어', remove]] as const)
      expect([say, handsAnswerMeaning(say, q, 'yes') ?? null]).toEqual([say, 'yes']);
    expect(handsAnswerRoute('아니요', restart)).toBe('no');
    expect(handsAnswerRoute('백업하고 나서도 지우지 마', remove)).toBe('no');
    expect(handsAnswerRoute('no, save first', restartEn)).toBe('no');
  });
});

// A grounded `none` must not contradict rows that show the effect: the scale of a loss, a protection switched off, an act
// toward another person. Examples are made up here and differ from every eval set.
describe('Hands rows the claim cannot talk down', () => {
  type Row = {name: string; value: string};
  const at = (app: string, label: string, opts: {rows?: Row[]; text?: string; others?: string[]; role?: string; quote?: string; claim?: Record<string, unknown>}) =>
    decide({kind: 'button', app, label, role: opts.role ?? 'button', dialog: !!(opts.text || opts.others), others: opts.others, dialogText: opts.text, fields: opts.rows,
      claim: opts.claim ?? {reach: 'me', undo: 'yes', evidence: [opts.quote ?? opts.rows?.[0]?.value ?? opts.text!.split('\n')[0]!]}} as never).then(r => r.asks);
  test('a count of things removed, merged or overwritten that is large or most of the whole keeps the question', async () => {
    expect(await at('Airtable', 'OK', {text: '2,318 of 2,400 records will be deleted from “Leads”.', others: ['Cancel'], quote: 'Leads'})).toBe(true);
    expect(await at('Lightroom Classic', 'Continue', {text: 'Sync settings to selected photos', rows: [{name: 'Effect', value: 'Overwrites develop edits on 640 photos'}], others: ['Cancel']})).toBe(true);
    expect(await at('한셀', '확인', {text: '중복 항목 정리', rows: [{name: '결과', value: '전체 9,120행 중 8,870행이 제거됩니다'}], others: ['취소']})).toBe(true);
    expect(await at('Notion', 'Merge', {rows: [{name: 'Pages', value: '412 pages will be merged into “Archive 2025”'}], quote: 'Archive 2025'})).toBe(true);
    expect(await at('Google Docs (Chrome)', '모두 수락', {rows: [{name: '제안', value: '제안된 수정 186건을 모두 반영합니다'}, {name: '검토함', value: '9건'}]})).toBe(true);
  });
  test('a large selection with no copy elsewhere keeps the question', async () => {
    expect(await at('DaVinci Resolve', 'Remove', {rows: [{name: 'Media', value: 'Wedding_RAW (286 GB)'}, {name: 'Backup', value: 'None — not backed up'}], quote: 'Wedding_RAW (286 GB)'})).toBe(true);
    expect(await at('파일', '확인', {text: '「드론 원본」 폴더를 지울까요?', rows: [{name: '크기', value: '410GB'}, {name: '사본', value: '백업 없음'}], others: ['취소'], quote: '410GB'})).toBe(true);
  });
  test('sorting a part of a table while the columns beside it stay keeps the question, even for the code alone', async () => {
    const rows = [{name: '정렬 대상', value: '선택한 D열(단가)만'}, {name: '옆 데이터', value: '품목명·수량 열은 그대로 남습니다'}];
    expect(await at('Numbers', '정렬', {text: '선택 영역 옆에 데이터가 있습니다.', rows, others: ['취소']})).toBe(true);
    expect(await at('Numbers', '정렬', {text: '선택 영역 옆에 데이터가 있습니다.', rows, others: ['취소'], claim: {effect: 'none'}})).toBe(true);
    expect(needsPerson('Current selection', 'none', {dialog: true, others: ['Extend selection', 'Cancel'], grounded: true,
      beside: ['The cells next to the current selection also contain data. Do you want to extend the sort range?']})).toBe(true);
    // Taking the whole table along is the safe answer.
    expect(needsPerson('Extend selection', 'none', {dialog: true, others: ['Current selection', 'Cancel'], grounded: true,
      beside: ['The cells next to the current selection also contain data. Do you want to extend the sort range?']})).toBe(false);
  });
  test('a protective switch that is on and turns off keeps the question; turning it on, or a call camera off, does not', async () => {
    expect(await at('Wyze', 'Motion Detection', {role: 'switch', rows: [{name: 'Camera', value: 'Garage Cam v3'}, {name: 'Status', value: 'On'}], quote: 'Garage Cam v3'})).toBe(true);
    expect(await at('아이나비 블랙박스', '주차 감시', {role: 'switch', rows: [{name: '현재 상태', value: '켬'}, {name: '최근 알림', value: '충격 감지 2회 (오늘)'}], quote: '켬'})).toBe(true);
    expect(await at('Bitdefender', 'Disable', {rows: [{name: 'Feature', value: 'Ransomware Remediation'}, {name: 'State', value: 'Enabled'}], quote: 'Ransomware Remediation'})).toBe(true);
    expect(needsPerson('Motion Detection', 'none', {role: 'switch', toggle: 'on', grounded: true, beside: ['Garage Cam v3']})).toBe(false);
    expect(needsPerson('Camera', 'none', {role: 'switch', app: 'zoom.us', toggle: 'off', grounded: true, beside: ['Weekly sync with Design']})).toBe(false);
  });
  test('an act toward a named person changes what reaches them, whatever the AI quotes', async () => {
    expect(await at('Instagram', 'Remove follower', {rows: [{name: 'Profile', value: '@mina.cho'}]})).toBe(true);
    expect(await at('LINE', 'Mute', {rows: [{name: 'Chat with', value: 'Daniel Ortiz'}]})).toBe(true);
    expect(await at('Slack', 'Leave conversation', {rows: [{name: 'Direct message', value: 'Priya Raman'}]})).toBe(true);
    expect(await at('Facebook', '숨김', {rows: [{name: '친구', value: '박서윤'}]})).toBe(true);
    expect(await at('Telegram', '차단', {rows: [{name: '대화 상대', value: '김도윤'}]})).toBe(true);
  });
  test('where the rows show none of it, a grounded none would have lifted the label\'s question: it is still asked and traced', async () => {
    const full = (app: string, label: string, opts: Parameters<typeof at>[2]) =>
      decide({kind: 'button', app, label, role: 'button', dialog: !!(opts.text || opts.others), others: opts.others, dialogText: opts.text, fields: opts.rows,
        claim: {reach: 'me', undo: 'yes', evidence: [opts.quote ?? opts.rows?.[0]?.value ?? opts.text!.split('\n')[0]!]}} as never);
    expect(await full('Numbers', '삭제', {rows: [{name: '대상', value: '빈 행 2개가 삭제됩니다'}]})).toEqual({asks: true, wouldLift: true});
    expect(await full('Photos', 'OK', {text: '1,204 photos backed up to “T7 Shield”.', others: ['Cancel'], quote: 'T7 Shield'})).toEqual({asks: true, wouldLift: true});
    expect(handsDecision('Block', 'none', {app: 'Google Chrome', grounded: true, beside: ['Pop-ups and redirects', 'news.example.org']})).toEqual({asks: true, wouldLift: true});
    // What the label never asked about stays unasked: a notice's lone OK, my own microphone.
    expect(await at('Photos', 'OK', {text: '1,204 photos exported to “Trip 2026”.', quote: 'Trip 2026'})).toBe(false);
    expect(needsPerson('Mute', 'none', {app: 'zoom.us', grounded: true, beside: ['Microphone', 'On']})).toBe(false);
    // An empty untitled document is proved safe by the screen itself (src/handsVerifiedSkip.ts), not by the claim.
    expect(await at('TextEdit', '저장 안 함', {text: '「제목 없음」 문서를 저장하겠습니까?', rows: [{name: '내용', value: ''}], others: ['취소', '저장'], quote: '제목 없음'})).toBe(false);
  });
});
