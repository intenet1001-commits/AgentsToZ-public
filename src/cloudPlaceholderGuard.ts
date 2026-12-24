/**
 * A synchronous read of an iCloud Drive placeholder ("dataless" file — evicted to the cloud, only its
 * name and size left on disk) blocks the calling thread until macOS downloads it. In the sidecar that
 * thread is the whole event loop: on 2026-12-14 a registered project under ~/Documents had its
 * `.agents/hooks.json` evicted, `detectProjectMemory` read it, iCloud never fetched it, and every API
 * route — health, computer use, install — stopped answering at 0% CPU.
 *
 * These wrappers refuse such a file with an `EDATALESS` error instead of waiting. Callers already treat
 * a thrown read as "could not read"; the code is deliberately not ENOENT, so nothing decides the file
 * is absent and writes over the person's copy in the cloud. Downloading it stays the person's (or
 * Finder's) choice.
 */
import { openSync as rawOpenSync, readFileSync as rawReadFileSync, statSync } from "node:fs";

/** st_flags bit for a file whose data lives in a file provider (sys/stat.h SF_DATALESS). */
export const SF_DATALESS = 0x40000000;

export class CloudPlaceholderError extends Error {
  readonly code = "EDATALESS";
  constructor(readonly path: string) {
    super(`EDATALESS: iCloud placeholder not downloaded, refusing a blocking read: ${path}`);
  }
}

export type FlagsReader = (path: string) => number | null;

/** Reads st_flags without opening the file (`stat` never materializes a placeholder). */
function statFlags(path: string): number | null {
  try {
    const result = Bun.spawnSync(["/usr/bin/stat", "-f", "%f", path], { stdout: "pipe", stderr: "ignore" });
    if (result.exitCode !== 0) return null;
    const value = Number.parseInt(result.stdout.toString().trim(), 10);
    return Number.isSafeInteger(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * True only for a non-empty regular file with no allocated blocks whose flags carry SF_DATALESS.
 * The block check keeps the common case to one stat; the flag check tells a placeholder from a small
 * APFS-compressed file, which also has zero blocks and reads instantly.
 */
export type StatsReader = (path: string) => { isFile(): boolean; size: number; blocks: number };

export function isCloudPlaceholder(
  path: string,
  flags: FlagsReader = statFlags,
  platform: NodeJS.Platform = process.platform,
  statsOf: StatsReader = statSync,
): boolean {
  if (platform !== "darwin") return false;
  let stats;
  try {
    stats = statsOf(path);
  } catch {
    return false;
  }
  if (!stats.isFile() || stats.size === 0 || stats.blocks > 0) return false;
  const value = flags(path);
  return value !== null && (value & SF_DATALESS) !== 0;
}

function assertLocal(path: unknown): void {
  if (typeof path === "string" && isCloudPlaceholder(path)) throw new CloudPlaceholderError(path);
}

export const readFileSync = ((path: Parameters<typeof rawReadFileSync>[0], ...rest: unknown[]) => {
  assertLocal(path);
  return (rawReadFileSync as (...args: unknown[]) => unknown)(path, ...rest);
}) as typeof rawReadFileSync;

export const openSync = ((path: Parameters<typeof rawOpenSync>[0], ...rest: unknown[]) => {
  assertLocal(path);
  return (rawOpenSync as (...args: unknown[]) => unknown)(path, ...rest);
}) as typeof rawOpenSync;
