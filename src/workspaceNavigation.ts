/** `usage`: the 사용량 tab (PLAN §11 M1) — every account's five-hour and seven-day window on the selected Mac. */
export type WorkspaceTab = 'home' | 'projects' | 'workroom' | 'bookmarks' | 'records' | 'usage';
export function initialWorkspaceTab(search: string): WorkspaceTab {
  const tab = new URLSearchParams(search).get('tab');
  if (tab === 'remote') return 'workroom';
  if (tab === 'ports' || tab === 'projects') return 'projects';
  if (tab === 'memories' || tab === 'said' || tab === 'records') return 'records';
  if (tab === 'bookmarks' || tab === 'workroom' || tab === 'usage') return tab;
  return 'home';
}
export function isWorkspaceTab(value: unknown): value is WorkspaceTab {
  return ['home', 'projects', 'workroom', 'bookmarks', 'records', 'usage'].includes(value as string);
}
