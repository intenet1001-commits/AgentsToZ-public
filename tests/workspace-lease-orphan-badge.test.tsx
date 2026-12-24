import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceTools } from '../src/components/WorkspaceTools';
import { orphanLockBadge } from '../src/workspaceLeaseOrphanBadge';

// 2026-11-06: 3호's Agent Runtime stayed off for six weeks behind a lock from a process that died on 2026-09-22. The
// recovery row existed, but nothing outside the folded 「도구 및 설정」 said there was anything to recover.
describe('orphan lock badge', () => {
  test('says nothing when there is nothing to recover, or before the first read', () => {
    for (const value of [null, []]) {
      const badge = orphanLockBadge(value);
      expect(badge.count).toBe(0);
      expect(badge.label).toBe('작업공간 잠금 복구');
      expect(badge.title).toBe('작업공간 잠금 복구 — 종료된 프로세스가 남긴 잠금 확인·복구');
    }
  });
  test('names the Agent Runtime and the reopen when its lock is among them', () => {
    const badge = orphanLockBadge([{ kind: 'agent-runtime' }]);
    expect(badge).toMatchObject({ count: 1, agentRuntime: true, label: '작업공간 잠금 복구 — 복구할 잠금 1개' });
    expect(badge.title).toContain('에이전트 런타임이 꺼져 있습니다');
    expect(badge.title).toContain('다시 여세요');
  });
  test('counts folder locks without claiming the runtime is off', () => {
    const badge = orphanLockBadge([{ kind: 'directory' }, { kind: 'git-family' }]);
    expect(badge).toMatchObject({ count: 2, agentRuntime: false });
    expect(badge.title).not.toContain('에이전트 런타임');
    expect(badge.title).toContain('관련 작업이 끝났는지 확인한 뒤 복구하세요');
  });
  test('the folded tools summary shows the count and its reason, and nothing when there is no attention', () => {
    const title = orphanLockBadge([{ kind: 'agent-runtime' }]).title;
    const folded = renderToStaticMarkup(<WorkspaceTools label="도구 및 설정" attention={{ count: 1, title }}><button type="button">x</button></WorkspaceTools>);
    const summary = folded.slice(folded.indexOf('<summary'), folded.indexOf('</summary>'));
    expect(summary).toContain('data-testid="workspace-tools-attention"');
    expect(summary).toContain('<span aria-hidden="true">1</span>');
    expect(summary).toContain(title);
    for (const attention of [undefined, { count: 0, title }]) {
      const plain = renderToStaticMarkup(<WorkspaceTools label="도구 및 설정" attention={attention}><button type="button">x</button></WorkspaceTools>);
      expect(plain).not.toContain('workspace-tools-attention');
    }
  });
});
