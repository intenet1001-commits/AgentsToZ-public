/**
 * The sidecar's JavaScript thread must never wait for iCloud to download a file.
 *
 * 2026-12-14: registered projects under ~/Documents (iCloud Drive, "Optimize Mac Storage") had files
 * evicted to the cloud. Every synchronous read of one — `.agents/hooks.json` in project memory
 * detection, then `.git/agentstoz/repository-workflow.json` — blocked the Bun event loop until a download
 * iCloud never started: health, computer use and install all stopped answering at 0% CPU.
 *
 * `setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, …_OFF)` makes such a
 * read on this thread fail at once with EDEADLK (measured: 0 ms, the file stays in the cloud). It is
 * thread scope on purpose: process scope is inherited by children, and Workroom terminals, git and the
 * AI CLIs the sidecar starts must keep the normal behaviour of downloading what they open (measured: a
 * child spawned after the thread-scope call still waits for the download). Async fs work runs on Bun's
 * worker threads and is unaffected; it never blocks the event loop.
 *
 * A refused read surfaces as an ordinary read error. Writers that merge into an existing file already
 * stop when they cannot read it (project-memory-server.ts hook install), so nothing overwrites the
 * person's cloud copy.
 */

/** sys/resource.h */
export const IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES = 3;
export const IOPOL_SCOPE_THREAD = 1;
export const IOPOL_MATERIALIZE_DATALESS_FILES_OFF = 1;

export type DatalessPolicyResult =
  | { applied: true }
  | { applied: false; reason: "not-macos" | "unavailable" | `errno-${number}` };

type SetIoPolicy = (iotype: number, scope: number, policy: number) => number;

async function loadSetIoPolicy(): Promise<SetIoPolicy | null> {
  try {
    const { dlopen, FFIType } = await import("bun:ffi");
    const lib = dlopen("/usr/lib/libSystem.B.dylib", {
      setiopolicy_np: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    return (iotype, scope, policy) => lib.symbols.setiopolicy_np(iotype, scope, policy) as number;
  } catch {
    return null;
  }
}

/** Call on the JavaScript thread before anything reads project files. Never throws. */
export async function refuseDatalessReadsOnThisThread(
  platform: NodeJS.Platform = process.platform,
  load: () => Promise<SetIoPolicy | null> = loadSetIoPolicy,
): Promise<DatalessPolicyResult> {
  if (platform !== "darwin") return { applied: false, reason: "not-macos" };
  const setIoPolicy = await load();
  if (!setIoPolicy) return { applied: false, reason: "unavailable" };
  try {
    const status = setIoPolicy(
      IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES,
      IOPOL_SCOPE_THREAD,
      IOPOL_MATERIALIZE_DATALESS_FILES_OFF,
    );
    return status === 0 ? { applied: true } : { applied: false, reason: `errno-${status}` };
  } catch {
    return { applied: false, reason: "unavailable" };
  }
}
