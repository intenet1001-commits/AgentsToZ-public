import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// iPhone 13 (TestFlight 4741, 기록 tab): 「…확인할 수 있습니 / 다.」 — the phone portal broke Korean sentences inside a word.
// Paragraphs break between words; row names (a long word beside a status dot) are left alone, which the phone layout
// e2e's inbox-first check pins at 320px.
test('phone portal paragraphs break Korean between words without changing min-content widths', () => {
  const css = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
  expect(css).toMatch(/\np \{ word-break: keep-all; overflow-wrap: break-word; \}/);
  expect(css).not.toMatch(/body \{[^}]*word-break: keep-all/);
});

// iPhone 13 (TestFlight 4742): the 「알림 · 이 기기」 group began flush under the previous setting's text.
test('the phone settings set the notification group apart from the setting above it', () => {
  const css = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
  expect(css).toContain('.workspace-settings .device-notify { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }');
});
