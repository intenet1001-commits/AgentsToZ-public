/** The cold-open stage marks (src/remoteColdStartMarks.ts): measurement only — once per page, never throwing. */
import {describe, expect, test} from 'bun:test';
import {markRemoteColdStage, REMOTE_COLD_MARK_PREFIX} from '../src/remoteColdStartMarks';

function surface() {
  const marks: string[] = [];
  return {marks, mark: (name: string) => { marks.push(name); return undefined as never; },
    getEntriesByName: (name: string) => marks.filter(mark => mark === name).map(name => ({name})) as never};
}

describe('cold-open stage marks', () => {
  test('a stage is marked the first time only', () => {
    const page = surface();
    expect(markRemoteColdStage('saved', page)).toBe(true);
    expect(markRemoteColdStage('saved', page)).toBe(false);
    expect(markRemoteColdStage('live', page)).toBe(true);
    expect(page.marks).toEqual([`${REMOTE_COLD_MARK_PREFIX}saved`, `${REMOTE_COLD_MARK_PREFIX}live`]);
  });

  test('a page without the API, or one whose mark throws, goes on without a mark', () => {
    expect(markRemoteColdStage('projects', null)).toBe(false);
    expect(markRemoteColdStage('projects', {mark: () => { throw new Error('quota'); }, getEntriesByName: () => []} as never)).toBe(false);
  });

  test('the real performance object takes the marks', () => {
    performance.clearMarks?.(`${REMOTE_COLD_MARK_PREFIX}workroom-list`);
    expect(markRemoteColdStage('workroom-list')).toBe(true);
    expect(performance.getEntriesByName(`${REMOTE_COLD_MARK_PREFIX}workroom-list`, 'mark').length).toBe(1);
  });
});
