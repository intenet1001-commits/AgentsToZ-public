/**
 * Desk review 3921 ⑥a: a turn's file list counted a plugin hook's cache (graft/.cache/…) beside the real edits, and the
 * right-to-left ellipsis hid which folder a long path was in. Files git ignores now sit in a folded, dim 「무시된 파일 N개」
 * group outside 「파일 N개」, and long paths keep their first folder and their file name (WorkroomPathText).
 * The host side (which files are ignored) is in tests/workroom-turn-changes.test.ts.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {WorkroomPathText, workroomPathParts} from '../src/WorkroomPathText';
import {WorkroomTurnFiles} from '../src/WorkroomTurnTimeline';
import {workroomTurnEndStrip} from '../src/workroomTurnEndStripModel';
import type {WorkroomTurnChangeSummary} from '../src/workroomTurnChangesProtocol';
import type {WorkroomTurn} from '../src/workroomTurnModel';

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const T = Date.UTC(2026, 11, 7, 1, 0, 0);
const turn: WorkroomTurn = {key: `${T}:3`, index: 3, request: '수학 함수 고치기', startedAt: T, endedAt: T + 60_000, endExact: true, outcome: 'finished', laterSameRequest: 0, changes: null};
const summary: WorkroomTurnChangeSummary = {startedAt: T, at: T + 60_100, files: 3, added: 9, deleted: 2, exactLines: true, committed: false, ignored: 3, list: [
  {path: 'src/math.ts', added: 5, deleted: 2}, {path: 'tests/math.test.ts', added: 4, deleted: 0}, {path: 'README.md', added: 0, deleted: 0},
  {path: 'graft/.cache/session/91933b87-2743-4c1e-9d0a-5f1b2c3d4e5f.json', added: 1, deleted: 0, note: 'new', ignored: true},
  {path: 'graft/.cache/stats.json', added: 1, deleted: 0, note: 'new', ignored: true},
  {path: 'graft/.cache/.sync.lock', added: 0, deleted: 0, note: 'new', ignored: true},
]};

describe('the middle of a long path folds, never its first folder or its file name', () => {
  test('parts: first folder, the folders between, the file name', () => {
    expect(workroomPathParts('graft/.cache/session/91933b87.json')).toEqual({head: 'graft/', middle: '.cache/session/', tail: '91933b87.json'});
    expect(workroomPathParts('src/math.ts')).toEqual({head: 'src/', middle: '', tail: 'math.ts'});
    expect(workroomPathParts('README.md')).toEqual({head: '', middle: '', tail: 'README.md'});
  });
  test('the whole path stays readable: as its title and as one string to a screen reader', () => {
    const html = renderToStaticMarkup(<WorkroomPathText path="graft/.cache/session/91933b87.json"/>);
    expect(html).toContain('title="graft/.cache/session/91933b87.json"');
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('<span class="workroom-path-head" aria-hidden="true" data-text="graft/"></span><span class="workroom-path-middle" aria-hidden="true" data-text=".cache/session/"></span><span class="workroom-path-tail" aria-hidden="true" data-text="91933b87.json"></span>');
    expect(html).toContain('<span class="workroom-path-sr">graft/.cache/session/91933b87.json</span>');
  });
  test('the middle gives way first; no right-to-left ellipsis is left on the file lists', () => {
    const css = source('WorkroomPathText.css');
    // The parts are drawn, not text: innerText and a copy hold the path once (the e2e rows read it exactly).
    expect(css).toContain('.workroom-path-head::before, .workroom-path-middle::before, .workroom-path-tail::before { content:attr(data-text); }');
    expect(css).toMatch(/\.workroom-path-middle \{[^}]*flex:0 1000 auto;[^}]*text-overflow:ellipsis;/);
    expect(css).toMatch(/\.workroom-path-head \{[^}]*flex:0 0 auto;[^}]*max-width:40%;/);
    expect(css).toMatch(/\.workroom-path-tail \{[^}]*flex:0 1 auto;/);
    for (const [file, selector] of [['WorkroomTurnTimeline.css', '.workroom-turn-file-path'], ['WorkroomGitReview.css', '.workroom-git-file-path'], ['WorkroomTurnEndStrip.css', '.workroom-turn-end-strip-file']] as const) {
      const css = source(file), rule = css.slice(css.indexOf(`${selector} {`), css.indexOf('}', css.indexOf(`${selector} {`)));
      expect(rule).not.toContain('direction:rtl');
    }
    for (const file of ['WorkroomTurnTimeline.tsx', 'WorkroomGitReview.tsx', 'WorkroomTurnEndStrip.tsx']) expect(source(file)).not.toContain('<bdi>{file.path}</bdi>');
  });
});

describe('「무시된 파일 N개」', () => {
  test('the files git ignores are folded under their own dim group and are not the turn\'s 「파일 N개」', () => {
    const html = renderToStaticMarkup(<WorkroomTurnFiles turn={turn} list={{state: 'ready', summary}} testId="workroom-turns" onOpen={() => {}}/>);
    const group = html.indexOf('data-testid="workroom-turns-files-ignored"');
    expect(group).toBeGreaterThan(-1);
    expect(html.slice(group - 200, group)).toContain('<details class="workroom-turn-files-ignored"');
    expect(html).not.toContain('<details class="workroom-turn-files-ignored" open');
    expect(html).toContain('<summary>무시된 파일 3개</summary>');
    const main = html.slice(0, group), folded = html.slice(group);
    expect(main.match(/data-testid="workroom-turn-file"/g)).toHaveLength(3);
    expect(folded.match(/data-testid="workroom-turn-file-ignored"/g)).toHaveLength(3);
    expect(main).not.toContain('graft/');
    expect(folded).toContain('git이 무시하는 파일');
  });
  test('without ignored files there is no group; only ignored files still say none of the turn\'s own changed', () => {
    const plain = {...summary, ignored: undefined, list: summary.list!.filter(file => !file.ignored)};
    expect(renderToStaticMarkup(<WorkroomTurnFiles turn={turn} list={{state: 'ready', summary: plain}} testId="workroom-turns"/>)).not.toContain('workroom-turns-files-ignored');
    const only = {...summary, files: 0, added: 0, deleted: 0, list: summary.list!.filter(file => file.ignored)};
    const html = renderToStaticMarkup(<WorkroomTurnFiles turn={turn} list={{state: 'ready', summary: only}} testId="workroom-turns"/>);
    expect(html).toContain('바뀐 파일이 없습니다.');
    expect(html).toContain('<summary>무시된 파일 3개</summary>');
  });
  test('the 「이번 턴 변경」 strip lists only the turn\'s own files', () => {
    const strip = workroomTurnEndStrip('session-ignored-0001', [turn], [summary]);
    expect(strip?.kind === 'files' && strip.shown.map(file => file.path)).toEqual(['src/math.ts', 'tests/math.test.ts', 'README.md']);
    expect(strip?.kind === 'files' && [strip.label, strip.more]).toEqual(['파일 3개 · +9 −2', 0]);
  });
});
