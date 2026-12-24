/**
 * Desk review 3921 item 7: 「승인 없이 실행」 (bypass) is on by default for the Workroom, yet the 「+ 워크트리」 popover and a
 * worktree row's 「앱 내부 AI」 buttons — both start a Workroom AI with it — did not say so. A small 「권한 우회」 tag now sits
 * beside those AI buttons while it is on. The browser check is tests/projects-tab-ui.e2e.mjs --bypass-tag-only.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {WORKROOM_BYPASS_TAG_TITLE, WorkroomBypassTag} from '../src/WorkroomBypassTag';

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

describe('「권한 우회」 beside the Workroom AI buttons', () => {
  test('the tag says it in two words and explains itself in its title', () => {
    expect(renderToStaticMarkup(<WorkroomBypassTag testId="quick-worktree-bypass"/>))
      .toBe(`<span class="workroom-bypass-tag" data-testid="quick-worktree-bypass" title="${WORKROOM_BYPASS_TAG_TITLE}">권한 우회</span>`);
    expect(WORKROOM_BYPASS_TAG_TITLE).toBe('승인 없이 실행(권한 우회) 켜짐 — 여기서 시작하는 AI는 파일 수정·명령을 묻지 않고 실행합니다');
  });
  test('its colors are tokens only', () => {
    const css = source('WorkroomBypassTag.css');
    expect(css).toContain('color:var(--warn);');
    expect(css).toContain('background:var(--warn-soft);');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(\s*\d/);
  });
  test('the 「+ 워크트리」 popover shows it in its AI group, and the AI buttons say it, only while bypass is on', () => {
    const popover = source('ProjectQuickWorktreeStart.tsx');
    expect(popover).toContain("{bypassPermissions && <WorkroomBypassTag testId=\"quick-worktree-bypass\"/>}\n    </div>");
    expect(popover).toContain("에서 ${label}로 작업을 시작합니다${bypassPermissions ? ' · 승인 없이 실행 (권한 우회)' : ''}`}");
    const app = source('App.tsx');
    expect(app).toContain('onClose={closeQuickWorktree} onLateError={message => showToast(message, \'error\')} bypassPermissions={bypassPermissions}/>');
  });
  test('a worktree row\'s 「앱 내부 AI」 group shows it beside its label', () => {
    expect(source('App.tsx')).toContain('<span className="worktree-action-label">앱 내부 AI{bypassPermissions && <WorkroomBypassTag testId="worktree-internal-ai-bypass"/>}</span>');
  });
});
