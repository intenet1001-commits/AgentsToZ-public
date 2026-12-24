/**
 * The install helper relaunches the new GUI with `/usr/bin/open -n`, and `open` hands its own environment to the
 * app it starts. Spawned with the sidecar's environment, the relaunched GUI (and every child it starts) carried
 * the old sidecar's PORTMGR_* capability tokens — 26 names measured on 3호, 2026-11-06 — and, when an agent asked
 * for the install, that agent's CLAUDE* and CODEX_HOME. Give the helper only what a Dock launch would have.
 */
export const MACOS_INSTALL_HELPER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const KEPT = ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG'] as const;

export function macosAppInstallHelperEnv(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = { PATH: MACOS_INSTALL_HELPER_PATH };
  for (const key of KEPT) {
    const value = source[key];
    if (typeof value === 'string' && value !== '') env[key] = value;
  }
  return env;
}
