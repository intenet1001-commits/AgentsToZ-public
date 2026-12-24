import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// iPhone 13 (TestFlight 4742): 북마크 추가's 카테고리 select was 30pt tall beside 45pt text fields.
test('a dialog select on a touch screen is as tall as its text fields and does not zoom on focus', () => {
  const css = readFileSync(join(import.meta.dir, '..', 'src', 'index.css'), 'utf8');
  expect(css).toContain('@media (pointer: coarse) { .portal-modal-panel select { height: 44px; min-height: 44px; font-size: 16px; } }');
});
