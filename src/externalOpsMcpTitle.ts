/**
 * The name an MCP client lists the external OPS connection under, with this Mac's seat — 「AgentsToZ OPS · 1호」 — so
 * the owner can tell which Mac answers (2026-12-06). The protocol `name` stays `agentstoz-ops`: Vooy called the tools
 * only once the server used it. No Node imports: the settings panel shows the same name.
 */
export function externalOpsServerTitle(label: string | null | undefined): string {
  const clean = (label ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return clean ? `AgentsToZ OPS · ${clean}` : 'AgentsToZ OPS';
}

type SettingsReply = {deviceLabel?: string; projects?: {id: string; name: string}[]};
/**
 * The settings panel's next state after one answer. Only `status` reads this Mac's seat and the project list; `issue` and
 * `revoke` answer without them, so they keep what the last status read showed (2026-12-06: after 「새로 발급」 the line
 * 「외부 앱에 보이는 이름 · AgentsToZ OPS · 1호 (이 Mac)」 lost 「· 1호」 until the panel was reopened). A status answer
 * without a seat means the seat is gone and clears it.
 */
export function nextExternalOpsSetup<T extends SettingsReply>(previous: T | undefined, next: T, operation: 'status' | 'issue' | 'revoke'): T {
  const deviceLabel = operation === 'status' ? next.deviceLabel : next.deviceLabel ?? previous?.deviceLabel;
  const {deviceLabel: _answered, ...rest} = next;
  return {...rest, projects: next.projects ?? previous?.projects, ...(deviceLabel ? {deviceLabel} : {})} as T;
}
