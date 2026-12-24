import {randomUUID} from 'node:crypto';

/**
 * One id per sidecar run, so the lines in `logs/api-sidecar.log` can be tied to the run that wrote them (Tailscale
 * design C2). That file outlives restarts, and Main appends its own link lines to it
 * (`[ComputerUseMainLink] <time> main link=primary sidecar=<pid> ended <reason> after N replies`).
 * Random: it names a run, never a device, an account or an address.
 */
export const SIDECAR_BOOT_ID = randomUUID();

export interface SidecarRun {
  pid: number;
  /** The app build that started this sidecar (`PORTMGR_APP_BUILD`), 0 when unknown. */
  build: number;
  /** The app process that owns this sidecar, or null when it has none (a development server). */
  parentPid: number | null;
  /** The private links to the signed app this run inherited: `primary`, `reserve`, `windows-pipe`. */
  mainLinks: readonly string[];
}

/** The run's first line: `[Sidecar] <time> boot=<id> pid=<pid> build=<n> parentPid=<pid|none> mainLink=<names|none>`. */
export function sidecarBootLine(now: Date, run: SidecarRun): string {
  const links = run.mainLinks.length ? run.mainLinks.join(',') : 'none';
  return `[Sidecar] ${now.toISOString()} boot=${SIDECAR_BOOT_ID} pid=${run.pid} build=${run.build} parentPid=${run.parentPid ?? 'none'} mainLink=${links}`;
}
