/**
 * The local API's orderly shutdown is asynchronous: it settles child trees and journals first, and only then
 * releases the agent-runtime supervisor lease and drains workspace leases. Bun restores a signal's default action
 * once a `process.once` listener has run, so a repeated SIGTERM/SIGINT during that shutdown killed the process on
 * the spot. SIGHUP was never handled at all and did the same. Either way there was no release and no log, and the
 * manual supervisor lock kept the agent runtime off on every later start until a person recovered it.
 *
 * Measured 2026-11-08 (Bun, macOS): a second SIGTERM 300 ms into a 2 s `once` handler ends the process with
 * signal SIGTERM before the handler finishes, and a SIGHUP with no listener ends it with signal SIGHUP. A
 * persistent listener absorbs the repeat and the handler finishes. This keeps the shutdown bounded: the local
 * API's own hard ceiling still exits, and native shutdown still ends in SIGKILL, which no listener can absorb.
 */
export const LOCAL_API_SHUTDOWN_SIGNALS = [
  { signal: 'SIGINT', exitCode: 130 },
  { signal: 'SIGTERM', exitCode: 143 },
  { signal: 'SIGHUP', exitCode: 129 },
] as const satisfies readonly { signal: NodeJS.Signals; exitCode: number }[];

export interface LocalApiShutdownSignalInput {
  shutdown: (exitCode: number, reason: string) => void;
  isShuttingDown: () => boolean;
  log: (line: string) => void;
  platform?: NodeJS.Platform;
  on?: (signal: NodeJS.Signals, listener: () => void) => void;
}

/** Installs persistent listeners and returns the signals it owns on this platform. */
export function installLocalApiShutdownSignals(input: LocalApiShutdownSignalInput): NodeJS.Signals[] {
  const platform = input.platform ?? process.platform;
  const on = input.on ?? ((signal: NodeJS.Signals, listener: () => void) => { process.on(signal, listener); });
  const installed: NodeJS.Signals[] = [];
  for (const { signal, exitCode } of LOCAL_API_SHUTDOWN_SIGNALS) {
    // Windows has no SIGHUP. Its native owner also has an EOF-only pipe.
    if (signal === 'SIGHUP' && platform === 'win32') continue;
    on(signal, () => {
      if (input.isShuttingDown()) {
        input.log(`[Sidecar] ${signal} again while shutting down — finishing the orderly shutdown`);
        return;
      }
      input.shutdown(exitCode, signal);
    });
    installed.push(signal);
  }
  return installed;
}

/** Only the native owner's write handle keeps this stdin pipe open. */
export function watchLocalApiOwnerPipe(input: import('node:stream').Readable, shutdown: () => void): void {
  let closed = false;
  const ownerClosed = () => {
    if (closed) return;
    closed = true;
    shutdown();
  };
  input.once('end', ownerClosed);
  input.once('error', ownerClosed);
  input.once('close', ownerClosed);
  if (input.readableEnded || input.destroyed) ownerClosed();
  else input.resume();
}
