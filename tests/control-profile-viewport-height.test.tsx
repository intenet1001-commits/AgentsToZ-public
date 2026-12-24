import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ControlProfilePanel} from '../src/ControlProfilePanel';

// The browser build scales #root (125% by default, src/uiZoom.ts) and publishes the window's logical height as
// --ui-viewport-height. 아젠투지 설정 is a fixed surface inside #root, so a 90vh cap was 90% of the window *before*
// the scale: 112% of the window. Once the 아젠투지봇 section (d033042e) made the panel that tall, its title and 닫기
// sat above the window's top edge at 1440x900 (measured: panel top -56px, 닫기 centre -2px) and the click sweep
// lost the panel's reaction (2026-11-10).
const panelClass = () => {
  const html = renderToStaticMarkup(createElement(ControlProfilePanel, {onClose: () => {}, onOpenWork: () => {}}));
  const tag = html.match(/<section[^>]*data-testid="control-profile-panel"[^>]*>/)?.[0];
  expect(tag).toBeTruthy();
  return tag!.match(/class="([^"]*)"/)?.[1] ?? '';
};

describe('아젠투지 설정 fits the window in the scaled browser build', () => {
  test('the height cap is the logical window height, not raw vh', () => {
    const classes = panelClass().split(/\s+/);
    expect(classes).toContain('max-h-[calc(var(--ui-viewport-height,100dvh)*0.90)]');
    expect(classes.filter(c => /^max-h-\[\d+(\.\d+)?(d|s|l)?vh\]$/.test(c))).toEqual([]);
  });

  test('the panel still scrolls inside itself, so nothing below the cap is lost', () => {
    expect(panelClass().split(/\s+/)).toContain('overflow-y-auto');
  });
});
