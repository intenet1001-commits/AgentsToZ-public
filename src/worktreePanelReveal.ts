/**
 * Opening a project's 「워크트리 N」 brings its first linked worktree row into view (desk review 3921 ⑤b: the panel opened
 * at the bottom edge with that row below the fold, so a scroll came before the row's 「워크룸 · …」). The panel itself when
 * the project has only its main checkout. Only a panel on screen counts; null when none is. The project id is compared
 * with the attribute, never put into a selector.
 */
export function worktreePanelRevealTarget(root: ParentNode, projectId: string): HTMLElement | null {
  const panel = Array.from(root.querySelectorAll<HTMLElement>('[data-worktree-panel]'))
    .find(element => element.dataset.worktreePanel === projectId && element.getClientRects().length > 0);
  if (!panel) return null;
  return panel.querySelector<HTMLElement>('[data-worktree-kind="branch"]') ?? panel;
}
